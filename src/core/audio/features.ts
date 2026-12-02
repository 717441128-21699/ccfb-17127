// 声音特征提取：重采样到统一特征采样率 -> 多频段对数能量 -> 谱通量起音包络 + 设备音色轮廓
// 浏览器侧由 Web Audio (decodeAudioData / OfflineAudioContext) 完成解码与重采样后传入 PCM；
// 本模块是环境无关的 TS DSP，Node 验证脚本与浏览器 Worker 共用同一份对齐逻辑。

import { FFT } from '../dsp/fft';
import type { ClipFeatures, PcmClip } from '../types';

/** 对齐用统一采样率（8kHz 足以覆盖锣鼓/号子/马嘶的主要能量与谱特征，且计算快） */
export const FEATURE_SR = 8000;
/** 分析窗长（样本），64ms */
export const WIN_N = 512;
/** 帧移（样本），16ms —— 远小于一帧（30fps≈33ms），保证细化精度 */
export const HOP_N = 128;
/** 频段数（对数间隔，覆盖 70Hz–3700Hz） */
export const BANDS = 14;
export const BAND_FMIN = 70;
export const BAND_FMAX = 3700;

/** 线性重采样（质量足够用于特征；浏览器路径走 Web Audio 重采样） */
export function resampleLinear(input: Float32Array, inSr: number, outSr: number): Float32Array {
  if (inSr === outSr) return input;
  const ratio = inSr / outSr;
  const outLen = Math.round(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const a = input[i0] ?? 0;
    const b = input[i0 + 1] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

function bandEdges(): number[] {
  const edges: number[] = [];
  for (let b = 0; b <= BANDS; b++) {
    edges.push(BAND_FMIN * Math.pow(BAND_FMAX / BAND_FMIN, b / BANDS));
  }
  return edges;
}

export function hopSec(): number {
  return HOP_N / FEATURE_SR;
}

/**
 * 提取特征。返回的 onset 包络已做稳健归一化（中位数 + 百分位尺度），
 * 对机位远近（增益）、频响染色（低通）和风声噪声具有鲁棒性。
 */
export function extractFeatures(clip: PcmClip): ClipFeatures {
  const t0 = performanceNow();
  const pcm = resampleLinear(clip.samples, clip.sampleRate, FEATURE_SR);
  const durSec = pcm.length / FEATURE_SR;
  const edges = bandEdges();
  const binHz = FEATURE_SR / WIN_N;
  // 每个频段对应的 FFT bin 区间
  const binRanges: [number, number][] = [];
  for (let b = 0; b < BANDS; b++) {
    const lo = Math.max(1, Math.floor(edges[b] / binHz));
    const hi = Math.min(WIN_N >> 1, Math.max(lo + 1, Math.ceil(edges[b + 1] / binHz)));
    binRanges.push([lo, hi]);
  }

  const frames = Math.max(1, Math.floor((pcm.length - WIN_N) / HOP_N) + 1);
  const bandEnergy = new Float32Array(frames * BANDS);
  const fft = new FFT(WIN_N);
  const re = new Float64Array(WIN_N);
  const im = new Float64Array(WIN_N);
  // Hann 窗
  const win = new Float64Array(WIN_N);
  for (let n = 0; n < WIN_N; n++) win[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (WIN_N - 1));

  const logE = new Float32Array(BANDS);
  const prevLog = new Float32Array(BANDS);
  const onsetRaw = new Float64Array(frames);
  const mag = new Float64Array(WIN_N >> 1);
  const topK = new Int32Array(5);
  const topM = new Float64Array(5);
  // 地标峰收集（按帧顺序）
  const lpFrame: number[] = [];
  const lpQ: number[] = [];
  const perFramePeaks = new Uint16Array(frames);
  const FP_QBINS = 32;
  const fpQ = (freq: number): number => {
    const q = Math.floor((FP_QBINS * Math.log(Math.max(80, freq) / 80)) / Math.log(BAND_FMAX / 80));
    return Math.max(0, Math.min(FP_QBINS - 1, q));
  };

  for (let f = 0; f < frames; f++) {
    const start = f * HOP_N;
    for (let n = 0; n < WIN_N; n++) {
      re[n] = pcm[start + n] * win[n];
      im[n] = 0;
    }
    fft.transform(re, im, false);
    let frameMax = 0;
    for (let k = 0; k < WIN_N >> 1; k++) {
      mag[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      if (mag[k] > frameMax) frameMax = mag[k];
    }
    for (let b = 0; b < BANDS; b++) {
      const [lo, hi] = binRanges[b];
      let e = 0;
      for (let k = lo; k < hi; k++) e += mag[k] * mag[k];
      const le = Math.log(1 + e / (WIN_N * WIN_N));
      logE[b] = le;
      bandEnergy[f * BANDS + b] = le;
      const d = le - prevLog[b];
      if (d > 0) onsetRaw[f] += d; // 谱通量（正变化）
    }
    for (let b = 0; b < BANDS; b++) prevLog[b] = logE[b];

    // 谱峰地标：局部极大 + 自适应阈值，线性维护最强 5 个（避免逐帧分配/排序）
    const floor = frameMax * 0.08;
    const kHi = Math.min((WIN_N >> 1) - 2, Math.floor(BAND_FMAX / binHz));
    topM.fill(-1);
    for (let k = 2; k <= kHi; k++) {
      if (mag[k] < floor || mag[k] <= mag[k - 1] || mag[k] < mag[k + 1]) continue;
      // 插入 Top5
      let worst = 0;
      for (let t = 1; t < 5; t++) if (topM[t] < topM[worst]) worst = t;
      if (mag[k] > topM[worst]) { topM[worst] = mag[k]; topK[worst] = k; }
    }
    let peakCount = 0;
    for (let t = 0; t < 5; t++) {
      if (topM[t] > 0) { lpFrame.push(f); lpQ.push(fpQ(topK[t] * binHz)); peakCount++; }
    }
    perFramePeaks[f] = peakCount;
  }

  // 构建频率对哈希（锚点峰 + 后续 0.64s 内的峰，每锚点至多 2 个伙伴）
  const frameStart = new Int32Array(frames + 1);
  for (let f = 0; f < frames; f++) frameStart[f + 1] = frameStart[f] + perFramePeaks[f];
  const FP_WINDOW = 40; // 帧（16ms -> 0.64s）
  const hashList: number[] = [];
  const anchorList: number[] = [];
  const P = lpFrame.length;
  for (let p = 0; p < P; p++) {
    const fa = lpFrame[p];
    const qA = lpQ[p];
    let partners = 0;
    for (let ff = fa + 1; ff < frames && ff <= fa + FP_WINDOW && partners < 2; ff++) {
      const s0 = frameStart[ff];
      const s1 = frameStart[ff + 1];
      for (let pp = s0; pp < s1 && partners < 2; pp++) {
        const qB = lpQ[pp];
        const dt = lpFrame[pp] - fa;
        const hash = ((qA & 31) << 12) | ((qB & 31) << 6) | (dt & 63);
        hashList.push(hash >>> 0);
        anchorList.push(fa);
        partners++;
      }
    }
  }
  const fingerprint = {
    hashes: Uint32Array.from(hashList),
    anchors: Uint32Array.from(anchorList),
    landmarkCount: P,
  };

  // 稳健归一化起音包络：用中位数与 90 分位做尺度，抑制个别极端值
  const sorted = Float64Array.from(onsetRaw).sort();
  const median = quantileSorted(sorted, 0.5);
  const p90 = quantileSorted(sorted, 0.9);
  const scale = Math.max(1e-6, p90 - median);
  const onset = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    const v = (onsetRaw[f] - median) / scale;
    onset[f] = v > 0 ? v : 0;
  }

  // 设备音色轮廓：跨帧平均对数频段能量（长时谱，反映手机麦克风+编码通道的频响/低通）。
  // 只去除整体响度直流（减均值），不做方差归一化 —— 保留高频滚降斜率这一强设备特征。
  const profile = new Float32Array(BANDS + 1);
  for (let b = 0; b < BANDS; b++) {
    let sum = 0;
    for (let f = 0; f < frames; f++) sum += bandEnergy[f * BANDS + b];
    profile[b] = sum / frames;
  }
  let pm = 0;
  for (let b = 0; b < BANDS; b++) pm += profile[b];
  pm /= BANDS;
  for (let b = 0; b < BANDS; b++) profile[b] -= pm;
  // 追加高频滚降标量（高频带 vs 低频带平均对数能量差），放大截止频率差异
  let hf = 0, hn = 0, lf = 0, ln = 0;
  for (let b = 0; b < BANDS; b++) {
    if (b >= 11) { hf += profile[b]; hn++; }
    if (b <= 3) { lf += profile[b]; ln++; }
  }
  profile[BANDS] = (hf / Math.max(1, hn)) - (lf / Math.max(1, ln));

  return {
    id: clip.id,
    hopSec: hopSec(),
    frames,
    onset,
    bandEnergy,
    bands: BANDS,
    deviceProfile: profile,
    fingerprint,
    durationSec: durSec,
    extractMs: performanceNow() - t0,
  };
}

function quantileSorted(sorted: ArrayLike<number>, q: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const pos = q * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] * (hi - pos) + sorted[hi] * (pos - lo);
}

/** 供 UI 使用：把起音包络降采样为波形/热度曲线（每桶最大值或均值） */
export function envelopeToPeaks(env: Float64Array, buckets: number): number[] {
  const out = new Array<number>(buckets).fill(0);
  const per = env.length / buckets;
  for (let b = 0; b < buckets; b++) {
    const s = Math.floor(b * per);
    const e = Math.max(s + 1, Math.floor((b + 1) * per));
    let m = 0;
    for (let i = s; i < e && i < env.length; i++) if (env[i] > m) m = env[i];
    out[b] = m;
  }
  const mx = Math.max(1e-6, ...out);
  return out.map((v) => v / mx);
}

/** 跨环境获取高精度时间（Node performance 与浏览器均有） */
function performanceNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now();
  return Date.now();
}
