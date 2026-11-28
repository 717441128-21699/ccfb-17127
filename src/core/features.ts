// 音频特征：两层表示
//  1) 粗对齐用 —— 频谱图（log-mel 能量帧序列），对响度/音色差异稳健，用 FFT 互相关找候选偏移
//  2) 精对齐用 —— 高通后的波形分窗，GCC-PHAT 取亚采样级时间差
// 另提供能量/RMS 曲线，供时间线页评估“热闹程度”和建议切换点。

import { fft, hannWindow, nextPow2, realFFTPlan, realFFT } from './fft.js';

export const ANALYSIS_RATE = 8000; // 统一分析采样率

export interface FeatureConfig {
  frameSize: number;   // 频谱帧长（采样点，8kHz 下 1024 = 128ms）
  hopSize: number;     // 帧移（8kHz 下 256 = 32ms）
  melBins: number;     // mel 频带数
  minHz: number;
  maxHz: number;
}

export const DEFAULT_FEATURE_CONFIG: FeatureConfig = {
  frameSize: 1024,
  hopSize: 256,
  melBins: 26,
  minHz: 80,
  maxHz: 3600,
};

export interface AudioFeatures {
  /** 帧数 x melBins 的 log-mel 频谱图（行主序） */
  spectrogram: Float32Array;
  frames: number;
  config: FeatureConfig;
  sampleRate: number;
  /** 每帧 RMS（线性），与频谱图同帧数 */
  rms: Float32Array;
  /** 每帧过零率 */
  zcr: Float32Array;
  /** 每帧起始时间（秒，素材本地时间） */
  frameTimes: Float32Array;
}

function hzToMel(hz: number): number {
  return 2595 * Math.log10(1 + hz / 700);
}
function melToHz(mel: number): number {
  return 700 * (10 ** (mel / 2595) - 1);
}

/** 构造 mel 三角滤波器组（每条滤波器长度 frameSize/2+1）。 */
export function melFilterBank(cfg: FeatureConfig, sampleRate: number): Float32Array[] {
  const { frameSize, melBins, minHz, maxHz } = cfg;
  const bins = frameSize / 2 + 1;
  const minMel = hzToMel(minHz);
  const maxMel = hzToMel(maxHz);
  const bank: Float32Array[] = [];
  for (let m = 0; m < melBins; m++) {
    const melL = minMel + ((maxMel - minMel) * m) / (melBins + 1);
    const melC = minMel + ((maxMel - minMel) * (m + 1)) / (melBins + 1);
    const melR = minMel + ((maxMel - minMel) * (m + 2)) / (melBins + 1);
    const hzL = melToHz(melL);
    const hzC = melToHz(melC);
    const hzR = melToHz(melR);
    const filt = new Float32Array(bins);
    for (let k = 0; k < bins; k++) {
      const hz = (k * sampleRate) / frameSize;
      if (hz > hzL && hz < hzR) {
        if (hz <= hzC) filt[k] = (hz - hzL) / (hzC - hzL);
        else filt[k] = (hzR - hz) / (hzR - hzC);
      }
    }
    bank.push(filt);
  }
  return bank;
}

/** 从（已重采样到 ANALYSIS_RATE、已高通、单声道）波形提取特征。 */
export function extractFeatures(
  samplesIn: Float32Array,
  sampleRate: number,
  cfg: FeatureConfig = DEFAULT_FEATURE_CONFIG,
): AudioFeatures {
  const { frameSize, hopSize, melBins } = cfg;
  // 短于一帧的素材（如十几秒的片段在大帧长下）补零到至少一帧，保证特征非空
  const samples =
    samplesIn.length >= frameSize
      ? samplesIn
      : (() => {
          const padded = new Float32Array(frameSize);
          padded.set(samplesIn);
          return padded;
        })();
  const frames = Math.max(1, Math.floor((samples.length - frameSize) / hopSize) + 1);
  const spectrogram = new Float32Array(frames * melBins);
  const rms = new Float32Array(frames);
  const zcr = new Float32Array(frames);
  const frameTimes = new Float32Array(frames);

  const bank = melFilterBank(cfg, sampleRate);
  const win = hannWindow(frameSize);
  const plan = realFFTPlan(frameSize);
  const frame = new Float32Array(frameSize);

  for (let f = 0; f < frames; f++) {
    const start = f * hopSize;
    let energy = 0;
    let crossings = 0;
    let prev = 0;
    for (let i = 0; i < frameSize; i++) {
      const x = samples[start + i] || 0;
      frame[i] = x * win[i];
      energy += x * x;
      if (i > 0 && (prev >= 0) !== (x >= 0)) crossings++;
      prev = x;
    }
    const { re } = realFFT(plan, frame);
    const bins = frameSize / 2 + 1;
    const mag = new Float32Array(bins);
    for (let k = 0; k < bins; k++) mag[k] = Math.hypot(re[k], plan.im[k]);

    for (let m = 0; m < melBins; m++) {
      const filt = bank[m];
      let e = 0;
      for (let k = 0; k < bins; k++) e += mag[k] * filt[k];
      spectrogram[f * melBins + m] = Math.log(1 + 10 * e);
    }
    rms[f] = Math.sqrt(energy / frameSize);
    zcr[f] = crossings / frameSize;
    frameTimes[f] = start / sampleRate;
  }
  return { spectrogram, frames, config: cfg, sampleRate, rms, zcr, frameTimes };
}

/**
 * 频谱图级互相关（粗对齐）。把每条 mel 频带当作一条序列做归一化互相关并求和，
 * 在帧网格上找出 bestLag（帧）以及若干候选。
 * 返回的 lag 单位为帧；换算秒需乘 hopSize/sampleRate。
 */
export interface CoarseCandidate {
  lagFrames: number;
  score: number;
}

export interface CoarseResult {
  candidates: CoarseCandidate[];
  /** 最佳候选与次佳（NMS 后）的间隔，越大越唯一可信 */
  margin: number;
  /** 相对间隔：margin / bestScore */
  relativeMargin: number;
  bestScore: number;
}

/** 把 NMS 后相距很近（±clusterTol 帧）的候选视为同一个峰簇，合并为峰值。 */
function clusterCandidates(cands: CoarseCandidate[], clusterTol: number): CoarseCandidate[] {
  const clusters: CoarseCandidate[] = [];
  for (const c of cands) {
    const near = clusters.find((cl) => Math.abs(cl.lagFrames - c.lagFrames) <= clusterTol);
    if (!near) clusters.push({ ...c });
    else if (c.score > near.score) {
      near.score = c.score;
      near.lagFrames = c.lagFrames;
    }
  }
  return clusters.sort((x, y) => y.score - x.score);
}

export function spectrogramCrossCorrelate(
  a: AudioFeatures,
  b: AudioFeatures,
  maxLagFrames: number,
  topK = 8,
): CoarseResult {
  const mb = a.config.melBins;
  if (b.config.melBins !== mb) throw new Error('melBins 不一致');
  const nA = a.frames;
  const nB = b.frames;
  // 用 FFT 在全滞后范围上算每条频带的互相关，再按有效重叠长度归一化
  const n = nextPow2(nA + nB - 1);
  const acc = new Float64Array(n);
  let bandCount = 0;

  for (let m = 0; m < mb; m++) {
    const ar = new Float32Array(n);
    const ai = new Float32Array(n);
    const br = new Float32Array(n);
    const bi = new Float32Array(n);
    let meanA = 0;
    let meanB = 0;
    for (let f = 0; f < nA; f++) meanA += a.spectrogram[f * mb + m];
    for (let f = 0; f < nB; f++) meanB += b.spectrogram[f * mb + m];
    meanA /= nA;
    meanB /= nB;
    let va = 0;
    let vb = 0;
    for (let f = 0; f < nA; f++) {
      const v = a.spectrogram[f * mb + m] - meanA;
      ar[f] = v;
      va += v * v;
    }
    for (let f = 0; f < nB; f++) {
      const v = b.spectrogram[f * mb + m] - meanB;
      br[f] = v;
      vb += v * v;
    }
    if (va < 1e-9 || vb < 1e-9) continue;
    bandCount++;
    fft(ar, ai, false);
    fft(br, bi, false);
    for (let k = 0; k < n; k++) {
      const rr = ar[k] * br[k] + ai[k] * bi[k];
      const ri = ai[k] * br[k] - ar[k] * bi[k];
      ar[k] = rr;
      ai[k] = ri;
    }
    fft(ar, ai, true);
    // IFFT 含 1/n 缩放，除以 sqrt(va*vb) 后该 lag 处即“重叠帧平均相关系数”
    // （因为 va/vb 是整条序列的平方和，与重叠长度同量纲）
    const inv = 1 / Math.sqrt(va * vb);
    for (let k = 0; k < n; k++) acc[k] += ar[k] * inv;
  }
  const bands = bandCount || 1;

  // lag 约定与波形级一致（FFT 索引相同）：b 相对 a 的延迟，lag>0 表示 b 领先
  // 即 corr[lag] = sum_f a[f] * b[f+lag]，峰值处 b(t)=a(t+lag)
  // 物理可行的全滞后范围 [-nB+1, nA-1]，再与调用方限制取交集
  const minLag = Math.max(-(nB - 1), -maxLagFrames);
  const maxLag = Math.min(nA - 1, maxLagFrames);
  const scored: CoarseCandidate[] = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    const idx = lag < 0 ? n + lag : lag;
    if (overlapFrames(nA, nB, lag) < 20) continue; // 至少 ~0.64s 重叠才计分
    // 跨频带平均，量纲为归一化相关系数
    scored.push({ lagFrames: lag, score: acc[idx] / bands });
  }
  scored.sort((x, y) => y.score - x.score);
  // 非极大值抑制：相邻 ±3 帧只保留最高分
  const picked: CoarseCandidate[] = [];
  for (const c of scored) {
    if (picked.every((p) => Math.abs(p.lagFrames - c.lagFrames) > 3)) picked.push(c);
    if (picked.length >= topK * 4) break;
  }
  // 漂移会把真实峰展宽成一簇，先聚合再比较峰间间隔
  const clustered = clusterCandidates(picked, 12).slice(0, topK);
  const bestScore = clustered.length ? clustered[0].score : 0;
  const secondScore = clustered.length > 1 ? clustered[1].score : 0;
  const margin = bestScore - secondScore;
  return { candidates: clustered, margin, relativeMargin: bestScore > 0 ? margin / bestScore : 0, bestScore };
}

/** 截取特征的帧区间 [startFrame, endFrame)，返回新的 AudioFeatures（频谱图与逐帧统计同步切片）。 */
export function sliceFeatures(f: AudioFeatures, startFrame: number, endFrame: number): AudioFeatures {
  const s = Math.max(0, startFrame);
  const e = Math.min(f.frames, endFrame);
  const frames = Math.max(0, e - s);
  const mb = f.config.melBins;
  const spectrogram = new Float32Array(frames * mb);
  const rms = new Float32Array(frames);
  const zcr = new Float32Array(frames);
  const frameTimes = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    spectrogram.set(f.spectrogram.subarray((s + i) * mb, (s + i + 1) * mb), i * mb);
    rms[i] = f.rms[s + i];
    zcr[i] = f.zcr[s + i];
    frameTimes[i] = f.frameTimes[s + i];
  }
  return { spectrogram, frames, config: f.config, sampleRate: f.sampleRate, rms, zcr, frameTimes };
}

function overlapFrames(nA: number, nB: number, lag: number): number {  // a 的帧 f 与 b 的帧 f-lag 对齐；要求 0<=f<nA 且 0<=f-lag<nB
  const lo = Math.max(0, lag);
  const hi = Math.min(nA - 1, nB - 1 + lag);
  return Math.max(0, hi - lo + 1);
}

/** 帧索引 -> 秒 */
export function frameToSeconds(lagFrames: number, cfg: FeatureConfig, sampleRate: number): number {
  return (lagFrames * cfg.hopSize) / sampleRate;
}
