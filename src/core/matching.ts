// 成对素材匹配：
//   1) mel 频谱图 FFT 互相关做粗对齐（全滞后范围，取若干候选，含候选间隔 margin）
//   2) 每个候选在重叠区内分多个小窗做波形 GCC-PHAT，得到亚采样级局部时间差
//   3) 对“位置-滞后”测量点做加权稳健直线拟合：截距=起点差，斜率=两台机子的相对时钟漂移
//   4) 多维硬门限（粗对齐唯一性、PHAT 峰值、锐度、窗间一致性、内点比例）共同决定接受与否
// 时间单位：秒。lag 约定：lag>0 表示 b 的内容在 a 之前出现（b 领先），b(t)=a(t+lag)。

import { gccPhat, parabolicInterp } from './fft.js';
import {
  ANALYSIS_RATE,
  frameToSeconds,
  spectrogramCrossCorrelate,
  sliceFeatures,
  type AudioFeatures,
  type CoarseCandidate,
} from './features.js';

export interface MatchConfig {
  /** 粗对齐候选数 */
  coarseTopK: number;
  /** 精对齐窗目标长度（秒） */
  windowSeconds: number;
  /** 窗移（秒） */
  windowHopSeconds: number;
  /** 精对齐窗最小长度（秒） */
  minWindowSeconds: number;
  /** 单窗 PHAT 局部搜索窗口（秒），覆盖粗对齐残差+漂移 */
  localSearchSeconds: number;
  /** 分段 RMS 低于该值视为静音/风噪窗，跳过 */
  silenceRms: number;
  /** 粗对齐归一化相关分最低门限 */
  minCoarseScore: number;
  /** 粗对齐相对间隔门限（margin/bestScore，自适应重叠长度） */
  minCoarseRelativeMargin: number;
  /** PHAT 中位峰值门限 */
  minMedianPeak: number;
  /** 中位锐度门限 */
  minMedianSharpness: number;
  /** 直线拟合内点阈值（秒） */
  inlierThresholdSeconds: number;
  /** 单个测量窗相对拟合直线的最大允许偏离（秒），超过即视为误锁，不参与拟合 */
  maxWindowResidualSeconds: number;
  /** 最低内点比例 */
  minInlierRatio: number;
  /** 最少有效窗数 */
  minGoodWindows: number;
}

export const DEFAULT_MATCH_CONFIG: MatchConfig = {
  coarseTopK: 4,
  windowSeconds: 3,
  windowHopSeconds: 2,
  minWindowSeconds: 1.5,
  localSearchSeconds: 0.08,
  silenceRms: 0.004,
  minCoarseScore: 0.04,
  // 短重叠的粗峰天然不锐，门限放宽；无关对的 relMargin 实测 <0.05，仍有充足间隔，
  // 最终正确性由分段 PHAT 的峰值/锐度/一致性门限保证
  minCoarseRelativeMargin: 0.12,
  // 8kHz、三秒窗、PHAT 白化后的经验门限（合成数据上真假匹配之间有明显间隔）
  minMedianPeak: 0.02,
  minMedianSharpness: 2.5,
  inlierThresholdSeconds: 0.025,
  maxWindowResidualSeconds: 0.06,
  // 稀疏验证窗下内点率统计有波动，门限取 0.5；同时要求 >=3 个有效窗，
  // 短-短偶然粗峰通常只有 1~2 窗，会被 minGoodWindows 挡住
  minInlierRatio: 0.5,
  minGoodWindows: 3,
};

export interface SegmentMeasurement {
  /** 窗中心在 a 本地时间上的位置（秒） */
  positionA: number;
  /** 测得的 b-a 滞后（秒，亚采样精度） */
  lagSeconds: number;
  /** PHAT 峰值 */
  peak: number;
  /** 峰值锐度 */
  sharpness: number;
  /** 是否为直线拟合内点 */
  inlier: boolean;
}

export interface PairMatch {
  aId: string;
  bId: string;
  /** lag 随 a 本地时间的变化率（相对时钟漂移量级） */
  slope: number;
  /** lag 直线外推到 t_a=0 的截距（秒） */
  intercept: number;
  /** 参考点（a 本地时间，秒）与其上的滞后，供图求解器使用 */
  anchorA: number;
  anchorLag: number;
  /** 重叠区在 a / b 本地时间轴上的范围（秒） */
  overlapA: [number, number];
  overlapB: [number, number];
  confidence: number;
  coarseScore: number;
  coarseRelativeMargin: number;
  medianPeak: number;
  medianSharpness: number;
  inlierRatio: number;
  goodSegments: number;
  segments: SegmentMeasurement[];
  accepted: boolean;
  rejectReason?: string;
}

export interface ClipInput {
  id: string;
  features: AudioFeatures;
  /** 分析采样率下的波形（已高通） */
  wave: Float32Array;
  durationSeconds: number;
}

function rmsOf(buf: Float32Array, start: number, len: number): number {
  let e = 0;
  const end = Math.min(buf.length, start + len);
  let n = 0;
  for (let i = start; i < end; i++) {
    e += buf[i] * buf[i];
    n++;
  }
  return n > 0 ? Math.sqrt(e / n) : 0;
}

function median(sorted: number[]): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.floor(sorted.length / 2)];
}

interface FineResult {
  slope: number;
  intercept: number;
  anchorA: number;
  anchorLag: number;
  segments: SegmentMeasurement[];
  medianPeak: number;
  medianSharpness: number;
  inlierRatio: number;
  goodSegments: number;
  overlapA: [number, number];
  overlapB: [number, number];
}

/**
 * 基于分块频谱图粗相关的漂移斜率估计（抗风噪、无逐窗回归衰减）。
 * 把重叠区沿 a 本地时间切成若干大块，每块在 b 的预期位置附近做小窗口频谱图相关，
 * 得到该块中心的绝对滞后；再用首尾块质心估计斜率。
 * 返回 null 表示块数不足（交给调用方回退到逐窗法）。
 */
function estimateSlopeByBlocks(
  a: ClipInput,
  b: ClipInput,
  overlapA: [number, number],
  coarseLagSeconds: number,
): { slope: number; points: Array<{ positionA: number; lagSeconds: number }> } | null {
  const cfg = a.features.config;
  const frameDur = cfg.hopSize / a.features.sampleRate;
  const [ovStart, ovEnd] = overlapA;
  const span = ovEnd - ovStart;
  // 块长：长重叠取大块（最多约 5 块），短重叠取跨度的 1/3，保证至少 3 块
  const blockLen = Math.min(180, Math.max(8, span / 5));
  const blockFrames = Math.floor(blockLen / frameDur);
  if (a.features.frames < blockFrames || b.features.frames < blockFrames) return null;
  const hopLen = blockLen * 0.5;
  const localWindowFrames = Math.ceil(0.3 / frameDur); // 块内残差搜索 ±0.3s

  const points: Array<{ positionA: number; lagSeconds: number }> = [];
  let pos = ovStart;
  while (pos + blockLen <= ovEnd + 1e-9) {
    const aStartFrame = Math.floor(pos / frameDur);
    const bStartSec = pos - coarseLagSeconds;
    const bStartFrame = Math.floor(bStartSec / frameDur);
    if (
      aStartFrame + blockFrames <= a.features.frames &&
      bStartFrame >= 0 &&
      bStartFrame + blockFrames <= b.features.frames
    ) {
      const fa = sliceFeatures(a.features, aStartFrame, aStartFrame + blockFrames);
      const fb = sliceFeatures(b.features, bStartFrame, bStartFrame + blockFrames);
      const r = spectrogramCrossCorrelate(fa, fb, localWindowFrames, 3);
      if (r.candidates.length > 0 && r.bestScore > 0.03) {
        // b 块起点已按粗滞后对齐，块内相关峰给出的是“实际滞后相对粗滞后的修正量”，方向相反
        const localLag = -frameToSeconds(r.candidates[0].lagFrames, cfg, a.features.sampleRate);
        points.push({
          positionA: pos + blockLen / 2,
          lagSeconds: coarseLagSeconds + localLag,
        });
      }
    }
    pos += hopLen;
  }
  if (points.length < 2) return null;
  points.sort((x, y) => x.positionA - y.positionA);
  // 峰值加权首尾质心（这里等权，块级相关已足够稳）
  const first = points[0];
  const last = points[points.length - 1];
  const dx = last.positionA - first.positionA;
  if (Math.abs(dx) < 1) return null;
  return { slope: (last.lagSeconds - first.lagSeconds) / dx, points };
}

/** 在给定粗滞后（秒）附近分窗精对齐并拟合漂移直线。 */
function refineAtLag(a: ClipInput, b: ClipInput, coarseLagSeconds: number, cfg: MatchConfig): FineResult | null {
  const sr = ANALYSIS_RATE;
  const durA = a.durationSeconds;
  const durB = b.durationSeconds;
  const lag0 = coarseLagSeconds;
  // b-local = a-local - lag（lag>0 表示 b 领先）
  const ovAStart = Math.max(0, lag0);
  const ovAEnd = Math.min(durA, durB + lag0);
  const overlapLen = ovAEnd - ovAStart;
  if (overlapLen < cfg.minWindowSeconds) return null;

  // 重叠区很短时缩小窗长，保证至少能切出 2 个窗做一致性验证
  const winLen = Math.min(cfg.windowSeconds, Math.max(cfg.minWindowSeconds, overlapLen / 2));
  // 自适应窗移：长重叠稀疏采样（目标 ~24 个验证窗），避免逐窗 GCC 的 O(n) 次 FFT；
  // 斜率已由分块频谱图相关负责，逐窗 GCC 只做一致性/门限验证。
  const maxWindows = 24;
  const hop = Math.max(cfg.windowHopSeconds, overlapLen / maxWindows);
  const winSamples = Math.floor(winLen * sr);
  const localSearchSamples = Math.ceil(cfg.localSearchSeconds * sr);
  const measurements: SegmentMeasurement[] = [];

  let pos = ovAStart;
  while (pos + winLen <= ovAEnd + 1e-9) {
    const aStart = Math.floor(pos * sr);
    const expectedBStart = Math.floor((pos - lag0) * sr);
    if (aStart + winSamples > a.wave.length || expectedBStart + winSamples > b.wave.length || expectedBStart < 0) break;
    const rmsA = rmsOf(a.wave, aStart, winSamples);
    const rmsB = rmsOf(b.wave, expectedBStart, winSamples);
    if (rmsA >= cfg.silenceRms && rmsB >= cfg.silenceRms) {
      const wa = a.wave.subarray(aStart, aStart + winSamples);
      const wb = b.wave.subarray(expectedBStart, expectedBStart + winSamples);
      const corr = gccPhat(wa, wb, localSearchSamples);
      const frac = parabolicInterp(corr.corr, corr.lag - corr.minLag);
      // GCC 的 lag 约定：b(t)=a(t+lag_gcc)；本模块的 lag 定义为“b 领先量”，即其相反数
      const lagSamples = -(corr.lag + frac);
      measurements.push({
        positionA: pos + winLen / 2,
        lagSeconds: lag0 + lagSamples / sr,
        peak: corr.peak,
        sharpness: corr.sharpness,
        inlier: false,
      });
    }
    pos += hop;
  }

  if (measurements.length < cfg.minGoodWindows) return null;
  const fit = robustLineFit(measurements, cfg.inlierThresholdSeconds);
  if (!fit) return null;
  for (const m of measurements) {
    const pred = fit.slope * m.positionA + fit.intercept;
    m.inlier = Math.abs(m.lagSeconds - pred) <= cfg.inlierThresholdSeconds;
  }
  const inliers = measurements.filter((m) => m.inlier);
  if (inliers.length < cfg.minGoodWindows) return null;

  // 漂移斜率优先用“分块频谱图粗相关”估计：抗风噪、无逐窗回归衰减；
  // 块数不足（极短重叠）时回退到逐窗 GCC 端点法。
  let slopeEstimate: number;
  const blockEst = estimateSlopeByBlocks(a, b, [ovAStart, ovAEnd], lag0);
  if (blockEst) {
    slopeEstimate = blockEst.slope;
  } else {
    // 回退：逐窗内点的峰值加权首尾质心
    slopeEstimate = fit.slope;
    if (inliers.length >= 2) {
      const pts = [...inliers].sort((x, y) => x.positionA - y.positionA);
      const totalSpan = pts[pts.length - 1].positionA - pts[0].positionA;
      if (totalSpan >= 1) {
        const groupSize = Math.max(1, Math.floor(pts.length / 4));
        const left = pts.slice(0, groupSize);
        const right = pts.slice(pts.length - groupSize);
        const centroid = (grp: SegmentMeasurement[]): [number, number] => {
          let sw = 0;
          let sp = 0;
          let sl = 0;
          for (const m of grp) {
            const w = Math.max(1e-6, m.peak * m.peak);
            sw += w;
            sp += w * m.positionA;
            sl += w * m.lagSeconds;
          }
          return [sp / sw, sl / sw];
        };
        const [lp, ll] = centroid(left);
        const [rp, rl] = centroid(right);
        const dx = rp - lp;
        if (Math.abs(dx) > 1) {
          const shrink = clamp01(totalSpan / 120);
          slopeEstimate = ((rl - ll) / dx) * shrink;
        }
      }
    }
  }
  // 用稳健斜率重算截距（过内点均值点），保证锚点滞后与斜率自洽
  const meanPos = inliers.reduce((s, m) => s + m.positionA, 0) / inliers.length;
  const meanLag = inliers.reduce((s, m) => s + m.lagSeconds, 0) / inliers.length;
  const interceptEstimate = meanLag - slopeEstimate * meanPos;
  fit.slope = slopeEstimate;
  fit.intercept = interceptEstimate;

  const peaks = inliers.map((m) => m.peak).sort((x, y) => x - y);
  const sharps = inliers.map((m) => m.sharpness).sort((x, y) => x - y);
  const medianPeak = median(peaks);
  const medianSharpness = median(sharps);
  const inlierRatio = inliers.length / measurements.length;

  // 锚点取内点的峰值加权中心，斜率/截距沿用上面的稳健估计
  let wsum = 0;
  let wpos = 0;
  for (const m of inliers) {
    const w = Math.max(1e-6, m.peak * m.peak);
    wsum += w;
    wpos += w * m.positionA;
  }
  const anchorA = wpos / wsum;
  const anchorLag = fit.slope * anchorA + fit.intercept;
  const overlapB: [number, number] = [ovAStart - anchorLag, ovAEnd - (fit.slope * ovAEnd + fit.intercept)];

  return {
    slope: fit.slope,
    intercept: fit.intercept,
    anchorA,
    anchorLag,
    segments: measurements,
    medianPeak,
    medianSharpness,
    inlierRatio,
    goodSegments: inliers.length,
    overlapA: [ovAStart, ovAEnd],
    overlapB,
  };
}

/** 迭代稳健直线拟合（先 OLS，按残差取内点，再按峰值加权）。 */
function robustLineFit(
  points: SegmentMeasurement[],
  inlierThreshold: number,
): { slope: number; intercept: number } | null {
  if (points.length === 1) return { slope: 0, intercept: points[0].lagSeconds };
  const first = weightedLineFit(points);
  const inliers = points.filter(
    (p) => Math.abs(p.lagSeconds - (first.slope * p.positionA + first.intercept)) <= inlierThreshold,
  );
  if (inliers.length === 0) return null;
  if (inliers.length === 1) return { slope: 0, intercept: inliers[0].lagSeconds };
  return weightedLineFit(inliers);
}

function weightedLineFit(points: SegmentMeasurement[]): { slope: number; intercept: number } {
  if (points.length === 1) return { slope: 0, intercept: points[0].lagSeconds };
  let sw = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (const p of points) {
    const w = Math.max(1e-6, p.peak * p.peak);
    sw += w;
    sx += w * p.positionA;
    sy += w * p.lagSeconds;
    sxx += w * p.positionA * p.positionA;
    sxy += w * p.positionA * p.lagSeconds;
  }
  const denom = sw * sxx - sx * sx;
  if (Math.abs(denom) < 1e-15) {
    return { slope: 0, intercept: sy / sw };
  }
  const slope = (sw * sxy - sx * sy) / denom;
  const intercept = (sy - slope * sx) / sw;
  return { slope, intercept };
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

/** 0..1 综合置信度（仅用于排序/展示，接受与否由硬门限决定）。 */
function scoreConfidence(fine: FineResult, coarseScore: number, relativeMargin: number): number {
  const peakScore = clamp01((fine.medianPeak - 0.01) / 0.08);
  const inlierScore = clamp01((fine.inlierRatio - 0.4) / 0.6);
  const sharpScore = clamp01((fine.medianSharpness - 2) / 8);
  const coarse = clamp01((coarseScore - 0.03) / 0.3);
  const marginScore = clamp01((relativeMargin - 0.1) / 0.5);
  return clamp01(0.35 * peakScore + 0.2 * inlierScore + 0.15 * sharpScore + 0.2 * coarse + 0.1 * marginScore);
}

interface CandidateEval {
  coarse: CoarseCandidate;
  fine: FineResult;
  confidence: number;
}

/** 两段素材的完整匹配流程；对不上时返回 accepted=false 并附原因。 */
export function matchPair(a: ClipInput, b: ClipInput, cfg: MatchConfig = DEFAULT_MATCH_CONFIG): PairMatch {
  const base = { aId: a.id, bId: b.id };
  const empty = (reason: string): PairMatch => ({
    ...base,
    slope: 0,
    intercept: 0,
    anchorA: 0,
    anchorLag: 0,
    overlapA: [0, 0],
    overlapB: [0, 0],
    confidence: 0,
    coarseScore: 0,
    coarseRelativeMargin: 0,
    medianPeak: 0,
    medianSharpness: 0,
    inlierRatio: 0,
    goodSegments: 0,
    segments: [],
    accepted: false,
    rejectReason: reason,
  });

  const maxLagFrames = Math.max(a.features.frames, b.features.frames);
  let coarse;
  try {
    coarse = spectrogramCrossCorrelate(a.features, b.features, maxLagFrames, cfg.coarseTopK);
  } catch (err) {
    return empty(`粗对齐失败: ${(err as Error).message}`);
  }
  if (coarse.candidates.length === 0) return empty('没有足够重叠的粗对齐候选');

  // 粗对齐唯一性门限：真匹配的最佳峰应明显压过次峰（用相对间隔，短重叠也公平）
  const coarseGateFailed =
    coarse.bestScore < cfg.minCoarseScore || coarse.relativeMargin < cfg.minCoarseRelativeMargin;

  // 快速拒绝：粗对齐明显不唯一（远低于门限）时直接判定无关，跳过昂贵的逐窗精对齐。
  // 仅在“强否定”时短路；临界情况仍进入精对齐用 PHAT 复核，避免漏判。
  if (
    coarse.bestScore < cfg.minCoarseScore * 0.8 ||
    coarse.relativeMargin < cfg.minCoarseRelativeMargin * 0.5
  ) {
    return empty(`粗对齐强否定(score=${coarse.bestScore.toFixed(3)},relMargin=${coarse.relativeMargin.toFixed(3)})`);
  }

  const evals: CandidateEval[] = [];
  for (const cand of coarse.candidates) {
    const lagSeconds = frameToSeconds(cand.lagFrames, a.features.config, a.features.sampleRate);
    const fine = refineAtLag(a, b, lagSeconds, cfg);
    if (!fine) continue;
    const confidence = scoreConfidence(fine, cand.score, coarse.relativeMargin);
    evals.push({ coarse: cand, fine, confidence });
    // 最强候选已高置信命中即停，避免对剩余候选重复昂贵的精对齐
    if (confidence >= 0.6) break;
  }
  if (evals.length === 0) return empty('粗对齐候选均未通过分窗 PHAT 验证');
  evals.sort((x, y) => y.confidence - x.confidence);
  const best = evals[0];
  const { fine } = best;
  const confidence = best.confidence;

  const reasons: string[] = [];
  if (coarseGateFailed) reasons.push(`粗对齐不唯一(score=${coarse.bestScore.toFixed(3)},relMargin=${coarse.relativeMargin.toFixed(3)})`);
  if (fine.medianPeak < cfg.minMedianPeak) reasons.push(`PHAT 峰值不足(${fine.medianPeak.toFixed(3)})`);
  if (fine.medianSharpness < cfg.minMedianSharpness) reasons.push(`峰值锐度不足(${fine.medianSharpness.toFixed(2)})`);
  // 窗数少（短重叠）时统计样本少，要求更高内点率以防偶然粗峰误配；窗数多则用常规门限
  const effectiveMinInlier = fine.segments.length < 8 ? 0.8 : cfg.minInlierRatio;
  if (fine.inlierRatio < effectiveMinInlier) reasons.push(`内点比例不足(${(fine.inlierRatio * 100) | 0}%)`);

  const accepted = reasons.length === 0;
  return {
    ...base,
    slope: fine.slope,
    intercept: fine.intercept,
    anchorA: fine.anchorA,
    anchorLag: fine.anchorLag,
    overlapA: fine.overlapA,
    overlapB: fine.overlapB,
    confidence,
    coarseScore: coarse.bestScore,
    coarseRelativeMargin: coarse.relativeMargin,
    medianPeak: fine.medianPeak,
    medianSharpness: fine.medianSharpness,
    inlierRatio: fine.inlierRatio,
    goodSegments: fine.goodSegments,
    segments: fine.segments,
    accepted,
    rejectReason: accepted ? undefined : reasons.join('；'),
  };
}
