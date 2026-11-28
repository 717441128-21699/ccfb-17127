// 核心 DSP 原语：复数 FFT（radix-2 迭代）、实数 FFT 包装、互相关、GCC-PHAT
// 纯函数、无 DOM 依赖，可在 Node 与 Worker 中使用。

export interface ComplexArray {
  re: Float32Array;
  im: Float32Array;
}

/** 就地 radix-2 Cooley–Tukey FFT。n 必须为 2 的幂。inverse=true 时做 IFFT（不做 1/n 缩放由调用方处理）。 */
export function fft(re: Float32Array, im: Float32Array, inverse: boolean): void {
  const n = re.length;
  if (im.length !== n) throw new Error('fft: 实部虚部长度不一致');
  if ((n & (n - 1)) !== 0 || n < 2) throw new Error(`fft: 长度 ${n} 不是 2 的幂`);

  // 位逆序置换
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }

  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (sign * 2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let curR = 1;
      let curI = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k;
        const b = a + half;
        const tr = curR * re[b] - curI * im[b];
        const ti = curR * im[b] + curI * re[b];
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const nr = curR * wr - curI * wi;
        curI = curR * wi + curI * wr;
        curR = nr;
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

export function newComplex(n: number): ComplexArray {
  return { re: new Float32Array(n), im: new Float32Array(n) };
}

export function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

export interface RealFFTPlan {
  n: number;
  re: Float32Array;
  im: Float32Array;
  /** 输出频谱长度 n/2+1（直流到奈奎斯特） */
  spectrumLen: number;
}

/** 实数序列 -> 半谱（幅度/相位由 re/im 的前 n/2+1 项给出）。返回的缓冲为计划内部缓冲，勿长期持有。 */
export function realFFTPlan(n: number): RealFFTPlan {
  return { n, re: new Float32Array(n), im: new Float32Array(n), spectrumLen: (n >> 1) + 1 };
}

export function realFFT(plan: RealFFTPlan, samples: Float32Array): ComplexArray {
  const { n, re, im } = plan;
  if (samples.length > n) throw new Error('realFFT: 输入超过计划长度');
  re.set(samples);
  re.fill(0, samples.length, n);
  im.fill(0);
  fft(re, im, false);
  return { re, im };
}

export interface CorrelationResult {
  /** 峰值所在的滞后（采样点，正数表示 b 相对 a 延后） */
  lag: number;
  /** 峰值（相关系数量纲，PHAT 归一化后为 0..1） */
  peak: number;
  /** 峰值的锐度：峰值 / 次高峰均值，越大越可信 */
  sharpness: number;
  /** 完整互相关序列，索引 lagToIndex 映射 */
  corr: Float32Array;
  minLag: number;
}

/**
 * 广义互相关 GCC-PHAT（在给定滞后窗口内）。
 * PHAT 白化只保留相位信息，对远近不同导致的响度/音色差异、卷积性失真更稳健。
 *
 * @param maxAbsLag 允许的最大绝对滞后（采样点）
 * @returns lag 的约定：若 b(t) = a(t+lag)，则 lag>0 表示 b 的内容在 a 之前出现（b 领先）
 */
export function gccPhat(
  a: Float32Array,
  b: Float32Array,
  maxAbsLag: number,
  epsilon = 1e-9,
): CorrelationResult {
  const n = nextPow2(a.length + b.length - 1);
  const ar = new Float32Array(n);
  const ai = new Float32Array(n);
  const br = new Float32Array(n);
  const bi = new Float32Array(n);
  ar.set(a);
  br.set(b);
  fft(ar, ai, false);
  fft(br, bi, false);

  // R = A * conj(B)，再除以幅度做 PHAT 白化
  for (let k = 0; k < n; k++) {
    const rr = ar[k] * br[k] + ai[k] * bi[k];
    const ri = ai[k] * br[k] - ar[k] * bi[k];
    const mag = Math.hypot(rr, ri) + epsilon;
    ar[k] = rr / mag;
    ai[k] = ri / mag;
  }
  fft(ar, ai, true);

  const minLag = -Math.min(maxAbsLag, b.length - 1);
  const maxLag = Math.min(maxAbsLag, a.length - 1);
  const corr = new Float32Array(maxLag - minLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    const idx = lag < 0 ? n + lag : lag;
    corr[lag - minLag] = ar[idx];
  }
  return peakStats(corr, minLag);
}

/** 普通互相关（不做白化），用于包络/特征级粗匹配。 */
export function crossCorrelate(a: Float32Array, b: Float32Array, maxAbsLag: number): CorrelationResult {
  const n = nextPow2(a.length + b.length - 1);
  const ar = new Float32Array(n);
  const ai = new Float32Array(n);
  const br = new Float32Array(n);
  const bi = new Float32Array(n);
  ar.set(a);
  br.set(b);
  fft(ar, ai, false);
  fft(br, bi, false);
  for (let k = 0; k < n; k++) {
    const rr = ar[k] * br[k] + ai[k] * bi[k];
    const ri = ai[k] * br[k] - ar[k] * bi[k];
    ar[k] = rr;
    ai[k] = ri;
  }
  fft(ar, ai, true);

  const minLag = -Math.min(maxAbsLag, b.length - 1);
  const maxLag = Math.min(maxAbsLag, a.length - 1);
  const corr = new Float32Array(maxLag - minLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    const idx = lag < 0 ? n + lag : lag;
    corr[lag - minLag] = ar[idx];
  }
  return peakStats(corr, minLag);
}

function peakStats(corr: Float32Array, minLag: number): CorrelationResult {
  let peakIdx = 0;
  let peak = -Infinity;
  for (let i = 0; i < corr.length; i++) {
    if (corr[i] > peak) {
      peak = corr[i];
      peakIdx = i;
    }
  }
  // 锐度：排除峰值邻域 ±3 点后的平均
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < corr.length; i++) {
    if (Math.abs(i - peakIdx) > 3) {
      sum += corr[i];
      cnt++;
    }
  }
  const mean = cnt > 0 ? sum / cnt : 0;
  const sharpness = mean > 0 ? peak / mean : 1000;
  return { lag: peakIdx + minLag, peak, sharpness, corr, minLag };
}

/** 峰值附近抛物线插值，得到亚采样级滞后修正。返回修正量（采样点，分数）。 */
export function parabolicInterp(corr: Float32Array, peakIdx: number): number {
  if (peakIdx <= 0 || peakIdx >= corr.length - 1) return 0;
  const y0 = corr[peakIdx - 1];
  const y1 = corr[peakIdx];
  const y2 = corr[peakIdx + 1];
  const denom = y0 - 2 * y1 + y2;
  if (Math.abs(denom) < 1e-12) return 0;
  return 0.5 * (y0 - y2) / denom;
}

/** 加 Hann 窗。 */
export function hannWindow(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return w;
}
