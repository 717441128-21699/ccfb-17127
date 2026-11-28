// 采样率转换与时钟漂移模拟。
// 对齐分析统一重采样到 8kHz 单声道：锣鼓/号子/人声的可辨识能量基本在 4kHz 以内，
// 数据量和 FFT 规模都更小，6 小时素材也能在分钟级完成。

/** 线性插值重采样到目标采样率。 */
export function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input.slice();
  const ratio = fromRate / toRate;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const v0 = input[i0];
    const v1 = i0 + 1 < input.length ? input[i0 + 1] : v0;
    out[i] = v0 + (v1 - v0) * frac;
  }
  return out;
}

/**
 * 按速率（rate = 重放采样率/标称采样率，1+drift）重采样，用于合成器模拟手机时钟漂移。
 * rate>1 表示时钟偏快：同样的真实时间里录到更多采样点。
 */
export function resampleByRate(input: Float32Array, rate: number): Float32Array {
  if (rate === 1) return input.slice();
  const outLen = Math.floor(input.length / rate);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * rate;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const v0 = input[i0];
    const v1 = i0 + 1 < input.length ? input[i0 + 1] : v0;
    out[i] = v0 + (v1 - v0) * frac;
  }
  return out;
}

/** 多声道混缩为单声道。 */
export function downmixToMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0].slice();
  const n = channels[0].length;
  const out = new Float32Array(n);
  const scale = 1 / channels.length;
  for (const ch of channels) {
    for (let i = 0; i < n; i++) out[i] += ch[i] * scale;
  }
  return out;
}

/** 一阶高通（约 100Hz），压制风声低频轰鸣与手持噪声。 */
export function highPass(input: Float32Array, sampleRate: number, cutoffHz = 100): Float32Array {
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const dt = 1 / sampleRate;
  const alpha = rc / (rc + dt);
  const out = new Float32Array(input.length);
  let prevIn = input[0];
  let prevOut = 0;
  out[0] = prevIn;
  for (let i = 1; i < input.length; i++) {
    const x = input[i];
    const y = alpha * (prevOut + x - prevIn);
    out[i] = y;
    prevIn = x;
    prevOut = y;
  }
  return out;
}
