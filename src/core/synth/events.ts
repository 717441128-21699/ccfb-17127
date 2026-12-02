// 冬捕现场声音事件调度 + 确定性单音合成库
// 所有 20 段素材共享同一份世界时间事件表（锣鼓/大锣/号子/马嘶/欢呼/绞盘吱呀），
// 各机位再经不同的频响染色、距离增益、风声与身边说话声 —— 模拟“同一现场、不同手机”。

import { SYNTH_SR } from './dataset-spec';

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 简易确定性噪声（LCG），返回 [-1,1] */
export class Noise {
  private state: number;
  constructor(seed: number) { this.state = seed >>> 0 || 1; }
  next(): number {
    // LCG (Numerical Recipes 参数)
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return (this.state / 4294967296) * 2 - 1;
  }
}

export interface SchedEvent {
  t: number; // 世界时间（秒）
  shot: string; // 单音库 key
  gain: number;
}

/** 构建整场 2 小时的事件表（固定种子，所有机位共享） */
export function buildEventSchedule(): SchedEvent[] {
  const ev: SchedEvent[] = [];
  // 人味时序：真实锣鼓不是节拍器，每击带确定性微抖动，乐句间隔也有起伏
  const human = mulberry32(20261203);
  const add = (t: number, shot: string, gain = 1) => { if (t >= 0 && t <= 7200) ev.push({ t, shot, gain }); };
  const beat = (bpm: number) => 60 / bpm;
  let drumVariant = 0;

  const drumPattern = (t0: number, t1: number, bpm: number, accentPattern: number[], offbeat = false) => {
    const b = beat(bpm);
    let k = 0;
    for (let t = t0; t < t1; t += b, k++) {
      const acc = accentPattern[k % accentPattern.length];
      const v = drumVariant++ % 8;
      // ±55ms 人手击点抖动（打破精确周期网格，更接近现场）
      const jt = t + (human() * 2 - 1) * 0.055;
      add(jt, `drum:${v}`, 0.55 + 0.45 * acc);
      if (offbeat) add(t + b / 2 + (human() * 2 - 1) * 0.04, `drum:${(v + 3) % 8}`, 0.3 + 0.25 * acc);
    }
  };

  // —— 阶段 A [0,900]：祭湖醒网，慢速 ceremonial 锣鼓 + 大锣 + 祭词号子 ——
  drumPattern(0, 900, 54, [1, 0.55, 0.7, 0.55]);
  for (const t of [120, 470, 830]) add(t, `gong:${Math.floor(t) % 4}`, 1.0);
  for (const t of [90, 360, 660]) {
    add(t, `lead:${Math.floor(t / 100) % 6}`, 0.9);
    add(t + 1.5, `syl:0`, 0.85);
    add(t + 2.1, `syl:2`, 0.9);
    add(t + 2.7, `syl:4`, 0.8);
  }

  // —— 阶段 B [900,2400]：打鼓喊号子，中速 ——
  drumPattern(900, 2400, 84, [1, 0.6, 0.85, 0.6, 0.9, 0.6, 0.8, 0.6]);
  for (let t = 960; t < 2380; t += 22 + human() * 8) {
    add(t, `lead:${(t >> 3) % 6}`, 0.85);
    add(t + 1.3, `syl:${(t % 7) | 0}`, 0.95);
    add(t + 1.95, `syl:${((t + 2) % 7) | 0}`, 1.0);
  }
  for (const t of [1100, 1700, 2250]) add(t, `gong:${(t % 4)}`, 0.9);

  // —— 阶段 C [2400,5400]：马拉绞盘出网，快速密集锣鼓 + 号子 + 马嘶 + 绞盘吱呀 + 人群欢呼 ——
  drumPattern(2400, 5400, 104, [1, 0.65, 0.9, 0.6, 1, 0.65, 0.85, 0.7], true);
  for (let t = 2450; t < 5360; t += 15 + human() * 7) {
    add(t, `lead:${(t >> 2) % 6}`, 0.9);
    add(t + 1.05, `syl:${(t % 7) | 0}`, 1.0);
    add(t + 1.6, `syl:${((t + 3) % 7) | 0}`, 1.05);
  }
  for (const t of [2520, 2870, 3180, 3560, 3990, 4330, 4710, 5080]) add(t, `neigh:${(t % 4)}`, 0.9);
  for (let t = 2450; t < 5400; t += 70) add(t + (t % 13), `creak:${(t % 4)}`, 0.5);
  for (const t of [2600, 3050, 3480, 4100, 4550, 4980, 5300]) add(t, `cheer:${(t % 5)}`, 0.85);
  for (const t of [2400, 3600, 4800]) add(t, `gong:${(t % 4)}`, 1.0);

  // —— 阶段 D [5400,7200]：万斤鱼出网，最快锣鼓 + 大锣齐鸣 + 持续欢呼 ——
  drumPattern(5400, 7200, 120, [1, 0.7, 0.95, 0.7, 1, 0.7, 0.9, 0.75], true);
  for (const t of [5520, 6000, 6500, 7000]) add(t, `gong:${(t % 4)}`, 1.05);
  for (const t of [5450, 5900, 6400, 6900]) add(t, `cheer:${(t % 5)}`, 1.0);
  for (let t = 5450; t < 7150; t += 13 + human() * 6) {
    add(t, `lead:${(t >> 2) % 6}`, 0.95);
    add(t + 1.0, `syl:${(t % 7) | 0}`, 1.0);
    add(t + 1.55, `syl:${((t + 4) % 7) | 0}`, 1.05);
  }

  ev.sort((a, b) => a.t - b.t);
  return ev;
}

// —— 单音合成（确定性，按 key 缓存） ——

function softClip(x: number): number { return x / (1 + Math.abs(x)); }

function synthDrum(v: number): Float32Array {
  const sr = SYNTH_SR;
  const n = Math.floor(0.34 * sr);
  const out = new Float32Array(n);
  const nz = new Noise(1000 + v * 77);
  const f0 = 118 + v * 13;
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const pitch = 46 + f0 * Math.exp(-t * 15);
    phase += (2 * Math.PI * pitch) / sr;
    const body = Math.sin(phase) * Math.exp(-t * 8.5);
    const click = nz.next() * Math.exp(-t * 130) * 0.9;
    out[i] = softClip(body * 0.95 + click * 0.55);
  }
  return out;
}

function synthGong(v: number): Float32Array {
  const sr = SYNTH_SR;
  const dur = 2.9;
  const n = Math.floor(dur * sr);
  const out = new Float32Array(n);
  const partials = [196, 277.2, 349.2, 466.2, 587.3, 739.99, 932.3, 1174.7];
  const decays = [1.1, 1.5, 1.9, 2.2, 2.6, 3.0, 3.6, 4.2];
  const phases = new Float64Array(partials.length);
  const nz = new Noise(2000 + v * 131);
  const detune = 1 + v * 0.013;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let s = 0;
    for (let p = 0; p < partials.length; p++) {
      const f = partials[p] * detune * (1 + 0.002 * Math.sin(2 * Math.PI * 3.7 * t + p));
      phases[p] += (2 * Math.PI * f) / sr;
      s += Math.sin(phases[p]) * Math.exp(-t * decays[p]) * (0.5 / (1 + p * 0.35));
    }
    const strike = nz.next() * Math.exp(-t * 22) * 0.7;
    out[i] = softClip(s * 1.1 + strike);
  }
  return out;
}

interface VoiceParams { f0: number; fEnd: number; dur: number; vibrato: number; tremolo: number; harmonics: number; }

function synthVoice(p: VoiceParams, seed: number): Float32Array {
  const sr = SYNTH_SR;
  const n = Math.floor(p.dur * sr);
  const out = new Float32Array(n);
  const phases = new Float64Array(p.harmonics + 2);
  const nz = new Noise(seed);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const u = t / p.dur;
    // 音高轮廓：起音高、收尾低，带颤动
    const contour = p.f0 + (p.fEnd - p.f0) * Math.min(1, u * 1.4);
    const vib = 1 + (p.vibrato / p.f0) * Math.sin(2 * Math.PI * 5.5 * t);
    const f = contour * vib;
    let s = 0;
    for (let h = 1; h <= p.harmonics; h++) {
      phases[h] += (2 * Math.PI * f * h) / sr;
      s += Math.sin(phases[h]) / Math.pow(h, 1.15);
    }
    // 振幅包络 + 音节颤动
    const attack = Math.min(1, t / 0.03);
    const release = Math.min(1, (p.dur - t) / 0.12);
    const env = attack * release;
    const trem = 1 - p.tremolo * 0.5 + p.tremolo * 0.5 * Math.sin(2 * Math.PI * 6.5 * t);
    const breath = nz.next() * 0.05 * env;
    out[i] = softClip((s * 0.5 + breath) * env * trem * 1.4);
  }
  return out;
}

function synthNeigh(v: number): Float32Array {
  const sr = SYNTH_SR;
  const dur = 1.45;
  const n = Math.floor(dur * sr);
  const out = new Float32Array(n);
  const phases = new Float64Array(9);
  const nz = new Noise(3000 + v * 97);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const u = t / dur;
    // 马嘶特征：先扬后抑的大幅音高滑变 + 强颤音
    let f: number;
    if (u < 0.35) f = 480 + (860 - 480) * (u / 0.35);
    else f = 860 - (860 - 340) * ((u - 0.35) / 0.65);
    f *= 1 + 0.06 * Math.sin(2 * Math.PI * 12 * t + v);
    let s = 0;
    for (let h = 1; h <= 8; h++) {
      phases[h] += (2 * Math.PI * f * h) / sr;
      s += Math.sin(phases[h]) / Math.pow(h, 1.3);
    }
    const am = 0.55 + 0.45 * Math.sin(2 * Math.PI * 10.5 * t + v * 2); // 嘶鸣抖嗓
    const env = Math.min(1, t / 0.05) * Math.min(1, (dur - t) / 0.18);
    out[i] = softClip((s * 0.42 + nz.next() * 0.12) * am * env * 1.5);
  }
  return out;
}

function synthCheer(v: number): Float32Array {
  const sr = SYNTH_SR;
  const dur = 2.4;
  const n = Math.floor(dur * sr);
  const out = new Float32Array(n);
  const nz = new Noise(4000 + v * 173);
  let lp = 0;
  const voices: { f0: number; ph: Float64Array }[] = [];
  const rnd = mulberry32(500 + v);
  for (let k = 0; k < 4; k++) voices.push({ f0: 160 + rnd() * 120, ph: new Float64Array(6) });
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const u = t / dur;
    const env = Math.min(1, t / 0.18) * Math.min(1, (dur - t) / 0.6);
    const cutoff = 900 + 500 * Math.sin(2 * Math.PI * 0.8 * t + v);
    const alpha = (2 * Math.PI * cutoff) / (sr + 2 * Math.PI * cutoff);
    lp += alpha * (nz.next() - lp);
    let s = lp * 0.9;
    for (const vc of voices) {
      const f = vc.f0 * (1 + 0.1 * Math.sin(2 * Math.PI * 3 * t));
      for (let h = 1; h <= 5; h++) {
        vc.ph[h] += (2 * Math.PI * f * h) / sr;
        s += Math.sin(vc.ph[h]) / (h * 6);
      }
    }
    out[i] = softClip(s * env * 0.8);
  }
  return out;
}

function synthCreak(v: number): Float32Array {
  const sr = SYNTH_SR;
  const dur = 1.1;
  const n = Math.floor(dur * sr);
  const out = new Float32Array(n);
  const phases = new Float64Array(5);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = 62 + 40 * Math.sin(2 * Math.PI * 0.9 * t + v * 1.7) + 12 * Math.sin(2 * Math.PI * 7.3 * t);
    let s = 0;
    for (let h = 1; h <= 4; h++) {
      phases[h] += (2 * Math.PI * f * h) / sr;
      s += Math.sin(phases[h]) / h;
    }
    const creakAm = 0.4 + 0.6 * Math.abs(Math.sin(2 * Math.PI * 5.2 * t + v));
    const env = Math.min(1, t / 0.08) * Math.min(1, (dur - t) / 0.2);
    out[i] = softClip(s * creakAm * env * 0.5);
  }
  return out;
}

/** 单音缓存库 */
export class ShotLibrary {
  private cache = new Map<string, Float32Array>();
  get(key: string): Float32Array {
    const hit = this.cache.get(key);
    if (hit) return hit;
    const [kind, vs] = key.split(':');
    const v = parseInt(vs ?? '0', 10) || 0;
    let shot: Float32Array;
    switch (kind) {
      case 'drum': shot = synthDrum(v); break;
      case 'gong': shot = synthGong(v); break;
      case 'neigh': shot = synthNeigh(v); break;
      case 'cheer': shot = synthCheer(v); break;
      case 'creak': shot = synthCreak(v); break;
      case 'lead':
        shot = synthVoice(
          { f0: 210 + (v % 3) * 22, fEnd: 130 + (v % 2) * 18, dur: 1.05 + (v % 2) * 0.15, vibrato: 14, tremolo: 0.35, harmonics: 10 },
          7000 + v * 31,
        );
        break;
      case 'syl':
        shot = synthVoice(
          { f0: 175 + (v % 4) * 18, fEnd: 120 + (v % 3) * 14, dur: 0.42 + (v % 3) * 0.08, vibrato: 8, tremolo: 0.5, harmonics: 9 },
          8000 + v * 43,
        );
        break;
      default: shot = new Float32Array(1);
    }
    this.cache.set(key, shot);
    return shot;
  }
}

/** 把一个单音以增益加到缓冲的指定媒体样本位置（越界自动裁剪） */
export function addShot(buf: Float32Array, shot: Float32Array, startSample: number, gain: number): void {
  const s0 = Math.max(0, Math.floor(startSample));
  const end = Math.min(buf.length, s0 + shot.length);
  for (let i = s0; i < end; i++) {
    buf[i] += shot[i - s0] * gain;
  }
}
