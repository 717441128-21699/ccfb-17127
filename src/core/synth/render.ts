// 把一个素材规格渲染成单声道 PCM：共享事件按真值仿射定位 -> 机位专属床声 -> 手机染色链
// Node 数据集脚本与浏览器内置演示共用。

import { SYNTH_SR, type CameraSpec, type SegmentSpec, segmentRate, segmentMediaDuration } from './dataset-spec';
import { Noise, ShotLibrary, addShot, mulberry32, type SchedEvent } from './events';

/** 便宜的软限幅 */
function clip(x: number): number { return x / (1 + Math.abs(x)); }

/** 机位染色链：增益 + 单极低通（麦克风/编码频响）+ 轻微本底噪声 + 软限幅，原地处理 */
function applyCameraChain(buf: Float32Array, cam: CameraSpec, seed: number): void {
  const sr = SYNTH_SR;
  const alpha = (2 * Math.PI * cam.cutoffHz) / (sr + 2 * Math.PI * cam.cutoffHz);
  const nz = new Noise(seed * 7919 + 17);
  let lp = 0;
  const floor = 0.0006; // 约 -64dB 本底
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i];
    lp += alpha * (x - lp);
    const n = nz.next() * floor;
    buf[i] = clip((lp + n) * cam.gain * 1.05);
  }
}

/** 生成并混入机位专属环境床：风声（缓变阵风）+ 人群嘈杂 + 少量设备噪声 */
function addCameraBeds(buf: Float32Array, cam: CameraSpec, segId: string): void {
  const sr = SYNTH_SR;
  const dur = buf.length / sr;
  const seedBase = hashString(segId) + cam.colorSeed * 1000;
  const windNz = new Noise(seedBase + 1);
  const crowdNz = new Noise(seedBase + 2);
  const windAlpha = (2 * Math.PI * cam.windCutoffHz) / (sr + 2 * Math.PI * cam.windCutoffHz);
  const crowdAlpha = (2 * Math.PI * 850) / (sr + 2 * Math.PI * 850);
  let wlp = 0, clp = 0;
  const p1 = (seedBase % 100) / 10;
  const p2 = (seedBase % 70) / 7;
  for (let i = 0; i < buf.length; i++) {
    const t = i / sr;
    const wn = windNz.next();
    wlp += windAlpha * (wn - wlp);
    // 阵风：两个慢正弦叠加 + 随机缓变
    const gust = 0.45 + 0.32 * Math.sin(2 * Math.PI * 0.07 * t + p1) + 0.23 * Math.sin(2 * Math.PI * 0.023 * t + p2);
    buf[i] += wlp * cam.windLevel * 0.55 * Math.max(0.05, gust);

    const cn = crowdNz.next();
    clp += crowdAlpha * (cn - clp);
    const murmur = 0.55 + 0.45 * Math.sin(2 * Math.PI * 0.11 * t + p2) * Math.sin(2 * Math.PI * 0.037 * t + p1);
    buf[i] += clp * cam.crowdLevel * 0.5 * Math.max(0.1, murmur);
  }

  // 机位身边说话/操作声（该机位独有，不与其它手机共享 -> 干扰项）
  if (cam.speechLevel > 0.02) {
    const rng = mulberry32(seedBase + 99);
    const bursts = 2 + Math.floor(rng() * 5 + cam.speechLevel * 6);
    for (let b = 0; b < bursts; b++) {
      const startSec = 1 + rng() * Math.max(1, dur - 6);
      const syllables = 2 + Math.floor(rng() * 4);
      for (let s = 0; s < syllables; s++) {
        const key = `syl:${Math.floor(rng() * 7)}`;
        const shot = new ShotLibrary().get(key); // 复用合成器（key 缓存独立实例也可）
        const st = startSec + s * (0.32 + rng() * 0.18);
        addShot(buf, shot, st * sr, cam.speechLevel * (0.5 + rng() * 0.5));
      }
    }
  }
}

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/**
 * 渲染一个网络素材段。
 * @param spec 段真值规格
 * @param cam 机位配置
 * @param schedule 共享世界事件表
 * @param lib 单音库（跨段共享缓存）
 */
export function renderSegmentPcm(spec: SegmentSpec, cam: CameraSpec, schedule: SchedEvent[], lib: ShotLibrary): Float32Array {
  const r = segmentRate(spec);
  const mediaDur = segmentMediaDuration(spec);
  const n = Math.max(1, Math.round(mediaDur * SYNTH_SR));
  const buf = new Float32Array(n);

  // 1) 共享事件：世界时间 -> 该段媒体时间 m = (W - w0)/r
  for (const ev of schedule) {
    // 快速窗口过滤（含长衰减余量）
    if (ev.t < spec.worldStart - 3 || ev.t > spec.worldEnd + 3) continue;
    const mSec = (ev.t - spec.worldStart) / r;
    if (mSec < -3 || mSec > mediaDur + 3) continue;
    const shot = lib.get(ev.shot);
    addShot(buf, shot, mSec * SYNTH_SR, ev.gain);
  }

  // 2) 机位专属床声 + 身边说话
  addCameraBeds(buf, cam, spec.id);

  // 3) 手机通道染色
  applyCameraChain(buf, cam, cam.colorSeed + hashString(spec.id) % 1000);
  return buf;
}

/** 渲染孤儿素材（与冬捕现场无关的声音场景） */
export function renderOrphanPcm(kind: 'office' | 'road', durationSec: number, seed: number): Float32Array {
  const sr = SYNTH_SR;
  const n = Math.round(durationSec * sr);
  const buf = new Float32Array(n);
  const nz = new Noise(seed);
  const rng = mulberry32(seed ^ 0x9e3779b9);

  if (kind === 'office') {
    // 空调/市电 hum：50Hz + 100Hz
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      buf[i] = 0.05 * Math.sin(2 * Math.PI * 50 * t) + 0.02 * Math.sin(2 * Math.PI * 100 * t + 1.3);
    }
    // 房间噪声
    let lp = 0;
    const a = (2 * Math.PI * 500) / (sr + 2 * Math.PI * 500);
    for (let i = 0; i < n; i++) { lp += a * (nz.next() - lp); buf[i] += lp * 0.12; }
    // 键盘敲击（随机短促咔哒）
    const clicks = 46;
    for (let k = 0; k < clicks; k++) {
      const t0 = rng() * durationSec;
      const cn = new Noise(seed + k * 31);
      const len = Math.floor(0.02 * sr);
      const s0 = Math.floor(t0 * sr);
      for (let i = 0; i < len && s0 + i < n; i++) {
        const env = Math.exp(-i / (0.004 * sr));
        buf[s0 + i] += cn.next() * env * 0.5 + Math.sin(2 * Math.PI * 2400 * (i / sr)) * env * 0.15;
      }
    }
    // 远处模糊谈话（几段语音，重低通）
    const lib = new ShotLibrary();
    for (let k = 0; k < 5; k++) {
      const shot = lib.get(`syl:${Math.floor(rng() * 7)}`);
      const t0 = 5 + rng() * (durationSec - 12);
      addShot(buf, shot, t0 * sr, 0.22);
      addShot(buf, lib.get(`syl:${Math.floor(rng() * 7)}`), (t0 + 0.5) * sr, 0.18);
    }
    for (let i = 0; i < n; i++) buf[i] = clip(buf[i] * 0.9);
  } else {
    // 马路：低频车流轰鸣 + 阵风 + 经过车辆的呼啸（扫频噪声）
    let lp = 0;
    const a = (2 * Math.PI * 170) / (sr + 2 * Math.PI * 170);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      lp += a * (nz.next() - lp);
      const swell = 0.6 + 0.4 * Math.sin(2 * Math.PI * 0.18 * t + seed);
      buf[i] += lp * 0.5 * swell;
      buf[i] += nz.next() * 0.02;
    }
    // 3 辆经过的车
    for (let k = 0; k < 4; k++) {
      const t0 = 3 + rng() * (durationSec - 10);
      const dur = 3.5 + rng() * 2;
      const cn = new Noise(seed + k * 57);
      let blp = 0;
      const s0 = Math.floor(t0 * sr);
      const len = Math.floor(dur * sr);
      for (let i = 0; i < len && s0 + i < n; i++) {
        const u = i / len;
        const cutoff = 250 + 1100 * Math.sin(Math.PI * u); // 接近时变亮、远离变暗
        const aa = (2 * Math.PI * cutoff) / (sr + 2 * Math.PI * cutoff);
        blp += aa * (cn.next() - blp);
        const env = Math.sin(Math.PI * u) ** 1.5;
        buf[s0 + i] += blp * env * 0.8;
      }
    }
    for (let i = 0; i < n; i++) buf[i] = clip(buf[i]);
  }
  return buf;
}
