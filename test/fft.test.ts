import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fft, gccPhat, crossCorrelate, parabolicInterp, nextPow2 } from '../src/core/fft.ts';

test('FFT 在正弦信号上找到正确频率 bin', () => {
  const n = 1024;
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  const k0 = 17;
  for (let i = 0; i < n; i++) re[i] = Math.sin((2 * Math.PI * k0 * i) / n);
  fft(re, im, false);
  let best = 0;
  let bestMag = -1;
  for (let k = 1; k < n / 2; k++) {
    const mag = re[k] * re[k] + im[k] * im[k];
    if (mag > bestMag) {
      bestMag = mag;
      best = k;
    }
  }
  assert.equal(best, k0);
});

test('IFFT 还原原信号', () => {
  const n = 256;
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  const orig = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    orig[i] = Math.sin(i * 0.1) + 0.3 * Math.cos(i * 0.03);
    re[i] = orig[i];
  }
  fft(re, im, false);
  fft(re, im, true);
  let err = 0;
  for (let i = 0; i < n; i++) err = Math.max(err, Math.abs(re[i] - orig[i]));
  assert.ok(err < 1e-5, `IFFT 误差 ${err}`);
});

test('GCC-PHAT 在噪声下恢复已知滞后', () => {
  const n = 4096;
  const lag = 137;
  // 非周期宽带信号（衰减随机脉冲串，接近真实鼓声瞬态），避免周期信号的多峰歧义
  const base = new Float32Array(n);
  let s = 12345;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff - 0.5;
  };
  for (let i = 0; i < n; i++) {
    base[i] = rand() * Math.exp(-(i % 97) / 30) + 0.4 * Math.sin(i * 0.071 + Math.sin(i * 0.013));
  }
  // 约定：b 落后 lag，即 b(t)=a(t-lag)，实现返回 -lag
  const a = base.subarray(0, n - lag);
  const b = new Float32Array(n - lag);
  b.set(base.subarray(lag));
  for (let i = 0; i < b.length; i++) b[i] = b[i] * 0.4 + 0.05 * rand();
  const res = gccPhat(a, b, 500);
  const frac = parabolicInterp(res.corr, res.lag - res.minLag);
  assert.ok(Math.abs(res.lag + frac - lag) < 1, `滞后估计 ${res.lag + frac} ≠ ${lag}（b 领先）`);
});

test('普通互相关恢复整数滞后', () => {
  const n = 2048;
  const a = new Float32Array(n);
  for (let i = 0; i < n; i++) a[i] = Math.sin(i * 0.2) * Math.exp(-i / 1500);
  const shift = 250;
  const b = new Float32Array(n).fill(0);
  b.set(a.subarray(0, n - shift), shift); // b 相对 a 延迟 shift -> 实现返回 -shift
  const res = crossCorrelate(a, b, 800);
  assert.equal(res.lag, -shift);
});

test('nextPow2 边界', () => {
  assert.equal(nextPow2(1), 1);
  assert.equal(nextPow2(1023), 1024);
  assert.equal(nextPow2(1024), 1024);
  assert.equal(nextPow2(1025), 2048);
});
