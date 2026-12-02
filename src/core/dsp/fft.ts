// 轻量 radix-2 FFT 与基于 FFT 的归一化互相关（环境无关纯 TS）

/** 原位迭代 radix-2 FFT。长度必须是 2 的幂。 */
export class FFT {
  readonly n: number;
  private readonly rev: Uint32Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;

  constructor(n: number) {
    if ((n & (n - 1)) !== 0) throw new Error(`FFT size must be power of 2, got ${n}`);
    this.n = n;
    const logN = Math.round(Math.log2(n));
    // 位反转表
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < logN; b++) r = (r << 1) | ((i >> b) & 1);
      this.rev[i] = r;
    }
    // 旋转因子表（按蝶形 stage 复用）
    this.cos = new Float64Array(n >> 1);
    this.sin = new Float64Array(n >> 1);
    for (let i = 0; i < (n >> 1); i++) {
      const ang = (-2 * Math.PI * i) / n;
      this.cos[i] = Math.cos(ang);
      this.sin[i] = Math.sin(ang);
    }
  }

  /** 复数 FFT；invert=true 时为逆变换（结果未除以 n，调用方处理） */
  transform(re: Float64Array, im: Float64Array, invert: boolean): void {
    const n = this.n;
    const rev = this.rev;
    // 位反转重排
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        const tr = re[i]; re[i] = re[j]; re[j] = tr;
        const ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    const cosT = this.cos;
    const sinT = this.sin;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size; // 旋转因子索引步进
      for (let i = 0; i < n; i += size) {
        for (let j = 0; j < half; j++) {
          const k = j * step;
          const wr = cosT[k];
          const wi = invert ? -sinT[k] : sinT[k];
          const a = i + j;
          const b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr;
          im[b] = im[a] - xi;
          re[a] += xr;
          im[a] += xi;
        }
      }
    }
    if (invert) {
      const inv = 1 / n;
      for (let i = 0; i < n; i++) { re[i] *= inv; im[i] *= inv; }
    }
  }
}

export function nextPow2(v: number): number {
  let p = 1;
  while (p < v) p <<= 1;
  return p;
}

export interface XCorrResult {
  /**
   * 归一化互相关曲线，长度 na+nb-1，按滞后 k 稠密存储。
   * 契约：滞后 k 表示 A 的第 n 帧与 B 的第 n+k 帧对齐（tB = tA + k*dt，速率≈1）。
   * k 范围 [-(na-1), nb-1]；用 corrAt(x, k) 取值。
   * 值为按重叠段去均值能量归一化后的相关系数 [-1,1]。
   */
  curve: Float64Array;
  /** curve[k + offset] */
  offset: number;
  nFft: number;
  lenA: number;
  lenB: number;
  /** 取滞后 k 的 NCC */
  corrAt: (k: number) => number;
}

/**
 * 计算两个一维信号的全滞后归一化互相关（去均值）。
 * FFT 求点积，前缀平方和求每滞后重叠段的归一化分母。
 * FFT 逆变换输出 z[l]=Σ_n A[n]B[n-l]；本函数按 D(k)=Σ_n A[n]B[n+k] 的契约重排。
 */
export function normalizedCrossCorrelation(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  minOverlapFrames = 0,
): XCorrResult {
  const na = a.length;
  const nb = b.length;
  const nFft = nextPow2(na + nb - 1);
  const fft = new FFT(nFft);

  // 去均值
  let meanA = 0, meanB = 0;
  for (let i = 0; i < na; i++) meanA += a[i];
  for (let i = 0; i < nb; i++) meanB += b[i];
  meanA /= na; meanB /= nb;

  const reA = new Float64Array(nFft);
  const imA = new Float64Array(nFft);
  const reB = new Float64Array(nFft);
  const imB = new Float64Array(nFft);
  const sqA = new Float64Array(na + 1); // 前缀平方和（去均值后）
  const sqB = new Float64Array(nb + 1);
  for (let i = 0; i < na; i++) {
    const v = a[i] - meanA;
    reA[i] = v;
    sqA[i + 1] = sqA[i] + v * v;
  }
  for (let i = 0; i < nb; i++) {
    const v = b[i] - meanB;
    reB[i] = v;
    sqB[i + 1] = sqB[i] + v * v;
  }

  fft.transform(reA, imA, false);
  fft.transform(reB, imB, false);
  // cross = FFT(A) * conj(FFT(B))，逆变换得 z[l] = Σ A[n] B[n-l]
  for (let i = 0; i < nFft; i++) {
    const cr = reA[i] * reB[i] + imA[i] * imB[i];
    const ci = imA[i] * reB[i] - reA[i] * imB[i];
    reA[i] = cr;
    imA[i] = ci;
  }
  fft.transform(reA, imA, true);

  const kMin = -(na - 1);
  const kMax = nb - 1;
  const offset = na - 1;
  const curve = new Float64Array(na + nb - 1);
  const eps = 1e-12;
  for (let k = kMin; k <= kMax; k++) {
    // D(k)=Σ_n A[n] B[n+k] 对应 FFT 输出 bin l=-k（k=0 即 bin 0；k>0 映射到 N-k）
    const bin = k > 0 ? nFft - k : -k;
    const dot = reA[bin];
    // 重叠区间：n ∈ [max(0,-k), min(na, nb-k))；B 索引 n+k
    const nLo = Math.max(0, -k);
    const nHi = Math.min(na, nb - k);
    const len = nHi - nLo;
    let val = 0;
    if (len > 0 && len >= minOverlapFrames) {
      const aLo = nLo, aHi = nHi;
      const bLo = nLo + k, bHi = nHi + k;
      const sa = sqA[aHi] - sqA[aLo];
      const sb = sqB[bHi] - sqB[bLo];
      const denom = Math.sqrt(sa * sb);
      val = denom > eps ? Math.max(-1, Math.min(1, dot / denom)) : 0;
    }
    curve[k + offset] = val;
  }
  return {
    curve, offset, nFft, lenA: na, lenB: nb,
    corrAt: (k: number) => (k < kMin || k > kMax ? 0 : curve[k + offset]),
  };
}

/** 在 NCC 曲线上找按峰高排序的若干局部峰（带最小间距）。lag 契约同 XCorrResult。 */
export function findTopPeaks(
  x: XCorrResult,
  count: number,
  minSpacingFrames: number,
  threshold: number,
): { lag: number; ncc: number }[] {
  const peaks: { lag: number; ncc: number }[] = [];
  const kMin = -(x.lenA - 1);
  const kMax = x.lenB - 1;
  const candidates: { lag: number; ncc: number }[] = [];
  for (let k = kMin; k <= kMax; k++) {
    const v = x.corrAt(k);
    if (v < threshold) continue;
    const vp = x.corrAt(k - 1);
    const vn = x.corrAt(k + 1);
    if (v >= vp && v >= vn) candidates.push({ lag: k, ncc: v });
  }
  candidates.sort((p, q) => q.ncc - p.ncc);
  for (const c of candidates) {
    if (peaks.every((p) => Math.abs(p.lag - c.lag) >= minSpacingFrames)) {
      peaks.push(c);
      if (peaks.length >= count) break;
    }
  }
  return peaks;
}

/**
 * 在给定滞后附近做直接（非 FFT）归一化互相关，返回整数峰位与抛物线插值的亚帧偏移。
 * 用于分块精细对齐。滞后契约：B 帧 = A 帧 + k。
 */
export function localBlockCorrelate(
  ea: ArrayLike<number>,
  eb: ArrayLike<number>,
  a0: number,
  len: number,
  kCenter: number,
  radius: number,
): { kInt: number; kSub: number; ncc: number } {
  let bestK = kCenter;
  let bestVal = -Infinity;
  const vals: number[] = [];
  for (let d = -radius; d <= radius; d++) {
    const k = kCenter + d;
    const b0 = a0 + k;
    if (b0 < 0 || b0 + len > eb.length) { vals.push(-2); continue; }
    // 去均值 + NCC
    let ma = 0, mb = 0;
    for (let i = 0; i < len; i++) { ma += ea[a0 + i]; mb += eb[b0 + i]; }
    ma /= len; mb /= len;
    let dot = 0, sa = 0, sb = 0;
    for (let i = 0; i < len; i++) {
      const va = ea[a0 + i] - ma;
      const vb = eb[b0 + i] - mb;
      dot += va * vb; sa += va * va; sb += vb * vb;
    }
    const v = sa > 1e-12 && sb > 1e-12 ? dot / Math.sqrt(sa * sb) : 0;
    vals.push(v);
    if (v > bestVal) { bestVal = v; bestK = k; }
  }
  // 抛物线插值（用 bestK 相邻三个整数滞后的 NCC）
  let kSub = 0;
  const bi = bestK - (kCenter - radius); // 在 vals 中的下标
  if (bi > 0 && bi < vals.length - 1) {
    const y0 = vals[bi - 1], y1 = vals[bi], y2 = vals[bi + 1];
    const denom = y0 - 2 * y1 + y2;
    if (Math.abs(denom) > 1e-9) {
      const delta = 0.5 * (y0 - y2) / denom; // ∈ [-1,1]
      if (Number.isFinite(delta) && Math.abs(delta) <= 1) kSub = delta;
    }
  }
  return { kInt: bestK, kSub, ncc: bestVal === -Infinity ? 0 : bestVal };
}
