// 测试用合成信号：在 Node 中生成“冬捕现场”的共享事件流 + 各机位独立噪声，
// 与浏览器端合成器（synth.ts）共用同一套信号模型，保证测试覆盖真实链路。

export interface SynthEvent {
  /** 全局时间（秒） */
  time: number;
  kind: 'drum' | 'chant' | 'horse' | 'crowd';
  /** 事件长度（秒） */
  duration: number;
}

/** 可复现的确定性伪随机数（mulberry32）。 */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 生成共享事件时间线：密集锣鼓点 + 间歇号子/马嘶/人群。 */
export function generateEventTimeline(durationSeconds: number, rng: () => number): SynthEvent[] {
  const events: SynthEvent[] = [];
  let t = 0.5;
  while (t < durationSeconds - 0.5) {
    // 锣鼓：节奏型，间隔 0.4~1.2s
    events.push({ time: t, kind: 'drum', duration: 0.18 + rng() * 0.12 });
    t += 0.4 + rng() * 0.8;
  }
  for (t = 3; t < durationSeconds - 5; t += 12 + rng() * 10) {
    const r = rng();
    const kind: SynthEvent['kind'] = r < 0.45 ? 'chant' : r < 0.7 ? 'crowd' : 'horse';
    events.push({ time: t, kind, duration: kind === 'chant' ? 1.5 + rng() : 0.8 + rng() * 0.8 });
  }
  events.sort((a, b) => a.time - b.time);
  return events;
}

/** 单个事件渲染到缓冲（事件在不同机位只改变幅度与轻微滤波，波形结构保持一致）。 */
function renderEvent(buf: Float32Array, startSample: number, ev: SynthEvent, gain: number, sr: number, rng: () => number): void {
  const len = Math.floor(ev.duration * sr);
  const baseFreq = ev.kind === 'drum' ? 90 + rng() * 40 : ev.kind === 'horse' ? 650 + rng() * 200 : ev.kind === 'chant' ? 180 + rng() * 60 : 300 + rng() * 120;
  for (let i = 0; i < len; i++) {
    const idx = startSample + i;
    if (idx < 0 || idx >= buf.length) continue;
    const p = i / len;
    const env = Math.sin(Math.PI * p) ** 2;
    let s = 0;
    if (ev.kind === 'drum') {
      // 鼓：低频正弦 + 点击噪声，快速衰减
      const decay = Math.exp(-p * 9);
      s = decay * (Math.sin(2 * Math.PI * baseFreq * (i / sr)) * 0.8 + (rng() - 0.5) * 0.5);
    } else if (ev.kind === 'horse') {
      s = env * (Math.sin(2 * Math.PI * baseFreq * (i / sr)) * 0.6 + Math.sin(2 * Math.PI * baseFreq * 1.7 * (i / sr)) * 0.3);
    } else {
      // 号子/人群：基频 + 谐波 + 抖动
      const vibrato = 1 + 0.02 * Math.sin(2 * Math.PI * 5 * (i / sr));
      s =
        env *
        (Math.sin(2 * Math.PI * baseFreq * vibrato * (i / sr)) * 0.5 +
          Math.sin(2 * Math.PI * baseFreq * 2 * vibrato * (i / sr)) * 0.25 +
          (rng() - 0.5) * 0.15);
    }
    buf[idx] += gain * env * s + gain * s * (1 - env) * 0.3;
  }
}

export interface RenderClipOptions {
  /** 全局事件流 */
  events: SynthEvent[];
  /** 该片段覆盖的全局时间区间（秒） */
  globalStart: number;
  globalEnd: number;
  /** 时钟速率（1+漂移） */
  rate: number;
  /** 机位距离：事件整体增益 */
  distanceGain: number;
  /** 风噪强度 */
  windLevel: number;
  /** 身边说话声强度（独立干扰） */
  chatterLevel: number;
  seed: number;
}

/** 渲染一个机位片段的 8kHz 单声道波形。 */
export function renderClip(opts: RenderClipOptions, sr = 8000): Float32Array {
  const rng = makeRng(opts.seed);
  const localDur = (opts.globalEnd - opts.globalStart) / opts.rate;
  const n = Math.floor(localDur * sr);
  const buf = new Float32Array(n);

  // 共享事件（按各自时钟速率采样：全局时刻 g -> 本地采样 (g-start)/rate*sr）
  for (const ev of opts.events) {
    if (ev.time + ev.duration < opts.globalStart || ev.time > opts.globalEnd) continue;
    const localStart = (ev.time - opts.globalStart) / opts.rate;
    const startSample = Math.floor(localStart * sr);
    // 距离带来的幅度衰减 + 轻微随机波动
    const gain = opts.distanceGain * (0.85 + rng() * 0.3);
    renderEvent(buf, startSample, ev, gain, sr, rng);
  }

  // 风噪：低频主导的滤波噪声（用慢变化包络调制白噪声）
  if (opts.windLevel > 0) {
    let lp = 0;
    let gust = 0;
    for (let i = 0; i < n; i++) {
      const white = rng() - 0.5;
      lp += 0.02 * (white - lp); // 低通风
      gust = 0.995 * gust + 0.005 * (rng() - 0.5); // 阵风慢包络
      buf[i] += opts.windLevel * (lp * 6 + gust * 2);
    }
  }

  // 身边说话声：独立的随机谐波片段，别的机位听不到
  if (opts.chatterLevel > 0) {
    let t = rng() * 2;
    while (t < localDur) {
      const segLen = 0.4 + rng() * 1.2;
      const f0 = 120 + rng() * 100;
      const startSample = Math.floor(t * sr);
      const len = Math.floor(segLen * sr);
      for (let i = 0; i < len && startSample + i < n; i++) {
        const p = i / len;
        const env = Math.sin(Math.PI * p);
        buf[startSample + i] += opts.chatterLevel * env * Math.sin(2 * Math.PI * f0 * (i / sr)) * (0.7 + 0.3 * Math.sin(2 * Math.PI * 3 * (i / sr)));
      }
      t += segLen + 1 + rng() * 4;
    }
  }

  // 软限幅，避免爆音
  for (let i = 0; i < n; i++) {
    const x = buf[i];
    buf[i] = Math.tanh(x * 1.5) / 1.5;
  }
  return buf;
}
