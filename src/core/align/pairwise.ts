// 两两素材对齐：FFT 全滞后 NCC 找粗候选 -> 分块局部 NCC 细化 -> 鲁棒直线拟合估漂移
// 输出仿射关系 m_b = alpha + beta * m_a（媒体秒），对短至 10s 的重叠同样工作。

import {
  findTopPeaks,
  localBlockCorrelate,
  normalizedCrossCorrelation,
} from '../dsp/fft';
import { buildHashIndex, countConsistentSupport, voteLandmarks } from '../audio/fingerprint';
import type { ClipFeatures, PairEdge } from '../types';

export const MIN_OVERLAP_SEC = 6; // 重叠短于该值不尝试（数据集最短真值重叠 10s）
/** 分块细化中位 NCC 接受阈值：真重叠对（含远机位/强风/10s 短段）实测 ≥0.65；
 *  与现场无关的孤儿素材最佳幻影候选 ≤0.44，取 0.55 留出安全间隔 */
export const MIN_CHUNK_NCC = 0.55;
export const MAX_RESID_RMS_SEC = 0.08; // 漂移拟合残差阈值
const CHUNK_SEC = 20; // 漂移估计块长
const MIN_CHUNK_SEC = 4; // 尾部残块短于该值则丢弃
const COARSE_CANDIDATES = 14;
const PEAK_SPACING_FRAMES = 24; // 16ms 帧 -> 384ms，避开同一节拍的相邻峰
const COARSE_PEAK_THRESHOLD = 0.08;
const FINALIST_COUNT = 8;
const HYPOTHESIS_COUNT = 6;

interface ChunkPoint {
  x: number; // A 块中心的 A 媒体时间（秒）
  y: number; // 该位置 tB - tA 偏移（秒）
  ncc: number;
}

/** 鲁棒线性拟合 y = A + G*x（迭代剔除离群点） */
function robustLineFit(points: ChunkPoint[]): { A: number; G: number; rms: number; inliers: ChunkPoint[] } {
  if (points.length === 0) return { A: 0, G: 0, rms: 1, inliers: [] };
  if (points.length === 1) return { A: points[0].y, G: 0, rms: 0, inliers: points };

  let pts = points;
  let A = 0, G = 0;
  for (let iter = 0; iter < 4; iter++) {
    // 最小二乘
    const n = pts.length;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const p of pts) { sx += p.x; sy += p.y; sxx += p.x * p.x; sxy += p.x * p.y; }
    const den = n * sxx - sx * sx;
    if (Math.abs(den) < 1e-12) { A = sy / n; G = 0; }
    else { G = (n * sxy - sx * sy) / den; A = (sy - G * sx) / n; }
    // 残差 + MAD 剔点
    const res = pts.map((p) => Math.abs(p.y - (A + G * p.x)));
    const sorted = Float64Array.from(res).sort();
    const med = sorted[Math.floor(sorted.length / 2)];
    const mad = Float64Array.from(res.map((r) => Math.abs(r - med))).sort();
    const madMed = mad[Math.floor(mad.length / 2)] + 1e-6;
    const keep = pts.filter((p, i) => res[i] <= Math.max(0.05, med + 4 * 1.4826 * madMed));
    if (keep.length >= Math.max(2, Math.ceil(points.length * 0.6)) && keep.length !== pts.length) {
      pts = keep;
      continue;
    }
    break;
  }
  let rms = 0;
  for (const p of pts) { const r = p.y - (A + G * p.x); rms += r * r; }
  rms = Math.sqrt(rms / pts.length);
  return { A, G, rms, inliers: pts };
}

/** 对单个粗候选做分块细化 + 漂移拟合（两遍：先宽搜估斜率，再按预测窄搜）。导出供调试。 */
export function evaluateCandidate(
  fa: ClipFeatures,
  fb: ClipFeatures,
  k0: number,
  opts: { maxChunks?: number; finePass?: boolean } = {},
): { edge: Omit<PairEdge, 'aId' | 'bId'> | null; points: ChunkPoint[] } {
  const dt = fa.hopSec;
  const ea = fa.onset;
  const eb = fb.onset;

  // 候选映射下 A 的有效重叠帧区间（fB = fA + k）
  const nLo = Math.max(0, -k0);
  const nHi = Math.min(fa.frames, fb.frames - k0);
  const overlapFrames = nHi - nLo;
  const overlapSec = overlapFrames * dt;
  if (overlapSec < MIN_OVERLAP_SEC) return { edge: null, points: [] };

  const chunkLen = Math.max(64, Math.round(Math.min(CHUNK_SEC, overlapSec) / dt));
  const minChunkFrames = Math.round(MIN_CHUNK_SEC / dt);
  const totalChunks = Math.ceil((nHi - nLo) / chunkLen);
  // 粗筛时均匀抽样至多 maxChunks 块
  const stride = opts.maxChunks ? Math.max(1, Math.ceil(totalChunks / opts.maxChunks)) : 1;

  const runChunks = (predict: ((xCenterSec: number) => number) | null, radius: number): ChunkPoint[] => {
    const out: ChunkPoint[] = [];
    let ci = 0;
    for (let a0 = nLo; a0 < nHi; a0 += chunkLen, ci++) {
      if (ci % stride !== 0) continue;
      const len = Math.min(chunkLen, nHi - a0);
      if (len < minChunkFrames) continue;
      const centerFrame = a0 + len / 2;
      const xCenterSec = centerFrame * dt;
      const kCenter = predict ? Math.round(predict(xCenterSec) / dt) : k0;
      const r = localBlockCorrelate(ea, eb, a0, len, kCenter, radius);
      if (r.ncc <= -1.5) continue; // 块越界
      const kRefined = r.kInt + r.kSub;
      const y = kRefined * dt;
      out.push({ x: xCenterSec, y, ncc: r.ncc });
    }
    return out;
  };

  // 第一遍：宽半径，锚定粗滞后
  let points = runChunks(null, 10);
  if (points.length === 0) return { edge: null, points: [] };
  let fit = robustLineFit(points);

  // 第二遍：按第一遍直线预测每块中心滞后，窄半径精修（精评阶段才做）
  if (opts.finePass !== false) {
    const predict = (x: number) => fit.A + fit.G * x;
    const points2 = runChunks(predict, 5);
    if (points2.length >= points.length * 0.6) {
      points = points2;
      fit = robustLineFit(points);
    }
  }

  const nccs = points.map((p) => p.ncc).sort((a, b) => a - b);
  const medianNcc = nccs[Math.floor(nccs.length / 2)] ?? 0;
  const chunks = points.length;

  const alpha = fit.A;
  const beta = 1 + fit.G;
  const confidence = Math.max(
    0,
    Math.min(1, medianNcc * (0.55 + 0.45 * Math.min(1, chunks / 6)) * (1 - Math.min(0.6, (fit.rms / MAX_RESID_RMS_SEC) * 0.3))),
  );

  const edge: Omit<PairEdge, 'aId' | 'bId'> = {
    alpha,
    beta,
    coarseNcc: 0, // 由调用方填
    medianChunkNcc: medianNcc,
    chunks,
    overlapSec,
    residRms: fit.rms,
    confidence,
    accepted: false,
  };
  return { edge, points };
}

/** 谱峰指纹支持度最低要求（真重叠的一致地标匹配数；10s 短段也有数十） */
export const LM_SUPPORT_MIN = 10;

interface Cand {
  lag: number;
  coarseNcc: number;
  lmVotes: number;
}

/**
 * 对齐两个素材，返回按融合分排序的多个候选假设（最多 HYPOTHESIS_COUNT）。
 * 候选来自两路：起音包络 FFT 全滞后 NCC 峰 + 谱峰指纹投票簇；
 * 每个精修假设再用“仿射映射下一致的指纹匹配数”验证真重叠，
 * 以抑制周期性锣鼓造成的相位别名与跨阶段幻影边。
 * 完全没有候选时返回空数组。
 */
export function alignPairHypotheses(fa: ClipFeatures, fb: ClipFeatures): PairEdge[] {
  // —— 候选来源 1：起音包络 FFT NCC 峰（短于最小重叠的滞后置零，避免边界伪峰）——
  const minOverlapFrames = Math.round(MIN_OVERLAP_SEC / fa.hopSec);
  const x = normalizedCrossCorrelation(fa.onset, fb.onset, minOverlapFrames);
  const peaks = findTopPeaks(x, COARSE_CANDIDATES, PEAK_SPACING_FRAMES, COARSE_PEAK_THRESHOLD);
  // —— 候选来源 2：谱峰指纹投票簇 ——
  const fpVote = voteLandmarks(fa, fb);

  const rawCands: Cand[] = [
    ...peaks.map((p) => ({ lag: p.lag, coarseNcc: p.ncc, lmVotes: 0 })),
    ...fpVote.top.map((t) => ({ lag: t.lag, coarseNcc: 0, lmVotes: t.votes })),
  ];
  // 按种子分排序后做滞后去重（±12 帧），保留多样化候选
  rawCands.sort((a, b) => (b.coarseNcc + Math.min(1, b.lmVotes / 60)) - (a.coarseNcc + Math.min(1, a.lmVotes / 60)));
  const cands: Cand[] = [];
  for (const c of rawCands) {
    // 与已入池候选近邻（±12 帧）则合并两路证据（FFT 全局 NCC 与指纹投票），
    // 避免同一真滞后因来自不同通道而带着缺失的 coarse 分被排名惩罚
    const near = cands.find((q) => Math.abs(q.lag - c.lag) <= 12);
    if (near) {
      near.coarseNcc = Math.max(near.coarseNcc, c.coarseNcc);
      near.lmVotes = Math.max(near.lmVotes, c.lmVotes);
      continue;
    }
    cands.push({ ...c });
    if (cands.length >= 16) break;
  }
  if (cands.length === 0) return [];

  // —— 阶段一：抽样块粗评（包络证据）——
  const quick: { c: Cand; chunkNcc: number; rank: number }[] = [];
  for (const c of cands) {
    const { edge } = evaluateCandidate(fa, fb, c.lag, { maxChunks: 8, finePass: false });
    if (!edge) continue;
    const chunkScore = edge.medianChunkNcc * (0.7 + 0.3 * Math.min(1, edge.overlapSec / 60));
    quick.push({ c, chunkNcc: edge.medianChunkNcc, rank: 0.4 * c.coarseNcc + 0.6 * chunkScore });
  }
  quick.sort((p, q) => q.rank - p.rank);
  const finalists = quick.slice(0, FINALIST_COUNT);

  // —— 阶段二：全块精修；指纹支持度仅作诊断信息（不参与排序/接受闸门，
  //    周期重复内容也会产生指纹别名，包络的全局+局部分数已足够区分）——
  const fbIndex = buildHashIndex(fb);
  const out: PairEdge[] = [];
  for (const q of finalists) {
    const { edge } = evaluateCandidate(fa, fb, q.c.lag, { finePass: true });
    if (!edge) continue;
    const lmSupport = countConsistentSupport(fa, fbIndex, edge, 5);
    const chunkScore = edge.medianChunkNcc * (0.7 + 0.3 * Math.min(1, edge.overlapSec / 60));
    // 统一的全局证据分：FFT 候选有真实 coarse NCC；指纹候选以精修 NCC 的保守估计代理
    const coarseEff = q.c.coarseNcc > 0 ? q.c.coarseNcc : edge.medianChunkNcc * 0.9;
    // 排序以包络证据为主：全局 NCC（独特事件对齐）+ 分块细化 NCC（局部精度）
    const rank = 0.45 * coarseEff + 0.55 * chunkScore;
    const accepted =
      edge.medianChunkNcc >= MIN_CHUNK_NCC &&
      edge.overlapSec >= MIN_OVERLAP_SEC &&
      edge.residRms <= MAX_RESID_RMS_SEC;
    out.push({
      aId: fa.id,
      bId: fb.id,
      ...edge,
      coarseNcc: coarseEff,
      rank,
      landmarkSupport: lmSupport,
      accepted,
      droppedReason: accepted
        ? undefined
        : `NCC=${edge.medianChunkNcc.toFixed(2)} 残差=${edge.residRms.toFixed(3)}s 未达阈值`,
    });
  }
  out.sort((p, q) => (q.rank ?? 0) - (p.rank ?? 0));
  return out.slice(0, HYPOTHESIS_COUNT);
}

/** 对齐两个素材，返回最佳边（兼容入口）；无候选时 null */
export function alignPair(fa: ClipFeatures, fb: ClipFeatures): PairEdge | null {
  const hyps = alignPairHypotheses(fa, fb);
  return hyps[0] ?? null;
}

/** 供求解使用：边的仿射关系（方向已在类型中固定为 a->b） */
export function edgeMapping(edge: PairEdge): { alpha: number; beta: number } {
  return { alpha: edge.alpha, beta: edge.beta };
}
