// 浏览器端多机位合成器：生成带真值的冬捕场景素材。
// 音频事件模型复用 test/synth-signals 的思路（这里独立实现以便浏览器打包），
// 视频用 WebCodecs VP8 编码、音频用 Opus 编码，webm-muxer 封装成可下载/可重新导入的 WebM。

import { ANALYSIS_RATE } from '../core/features.js';
import { makeRng, type SynthEvent, generateEventTimeline, renderClip } from './synth-web.js';

export interface SynthPhoneSpec {
  name: string;
  /** 覆盖的全局时间区间（秒） */
  globalStart: number;
  globalEnd: number;
  /** 时钟速率 1+漂移 */
  rate: number;
  /** 机位距离增益 */
  distanceGain: number;
  windLevel: number;
  chatterLevel: number;
  seed: number;
  /** 画面主色调，便于多机位肉眼区分 */
  hue: number;
}

export interface SynthResultSet {
  phones: Array<{ spec: SynthPhoneSpec; blob: Blob; groundTruth: { globalStart: number; globalEnd: number; rate: number; distanceGain: number; windLevel: number } }>;
  events: SynthEvent[];
  fps: number;
}

// 合成视频用较低分辨率与帧率，控制 WebCodecs 编码耗时
const VIDEO_W = 320;
const VIDEO_H = 180;
const FPS = 30;
const AUDIO_RATE = 48000;

/** 把 8kHz 合成波形上采样到导出采样率（线性）。 */
function upsample(input: Float32Array, toRate: number): Float32Array {
  if (toRate === ANALYSIS_RATE) return input.slice();
  const ratio = ANALYSIS_RATE / toRate;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const v0 = input[i0] ?? 0;
    const v1 = input[i0 + 1] ?? v0;
    out[i] = v0 + (v1 - v0) * frac;
  }
  return out;
}

/** 渲染一个机位的视频帧画布内容（彩色背景 + 时间码 + 事件闪烁）。 */
function drawFrame(ctx: CanvasRenderingContext2D, hue: number, globalSec: number, events: SynthEvent[]): void {
  ctx.fillStyle = `hsl(${hue}, 45%, ${18 + 8 * Math.sin(globalSec * 2)}%)`;
  ctx.fillRect(0, 0, VIDEO_W, VIDEO_H);
  // 事件闪烁：当前时刻附近有事件则提亮
  const active = events.find((e) => globalSec >= e.time && globalSec <= e.time + e.duration);
  if (active) {
    ctx.fillStyle = `hsla(${{ drum: 20, chant: 200, horse: 90, crowd: 50 }[active.kind]}, 80%, 60%, 0.35)`;
    ctx.fillRect(0, 0, VIDEO_W, VIDEO_H);
  }
  ctx.fillStyle = '#fff';
  ctx.font = '16px monospace';
  ctx.fillText(`t=${globalSec.toFixed(2)}s`, 8, 24);
  ctx.font = '12px monospace';
  ctx.fillText(active ? active.kind : 'idle', 8, VIDEO_H - 12);
}

/** 合成整套多机位素材（全部在内存，返回 Blob 与真值）。 */
export async function synthesizeMulticam(opts: {
  durationSeconds: number;
  phoneCount: number;
  includeRestart: boolean;
  includeUnrelated: boolean;
  windSeed: number;
  onProgress?: (msg: string) => void;
}): Promise<SynthResultSet> {
  const rng = makeRng(opts.windSeed);
  const events = generateEventTimeline(opts.durationSeconds, rng);
  const specs: SynthPhoneSpec[] = [];
  // 主机位：不同远近（增益）与风噪
  const gains = [1.0, 0.65, 0.4, 0.85, 0.5];
  const winds = [0.05, 0.12, 0.22, 0.08, 0.16];
  for (let i = 0; i < opts.phoneCount; i++) {
    const start = (i * 70) % Math.max(1, Math.floor(opts.durationSeconds * 0.3));
    const end = Math.min(opts.durationSeconds, opts.durationSeconds - ((i * 53) % 60));
    specs.push({
      name: `机位${i + 1}`,
      globalStart: start,
      globalEnd: end,
      rate: 1 + ((i % 5) - 2) * 0.7e-4,
      distanceGain: gains[i % gains.length],
      windLevel: winds[i % winds.length],
      chatterLevel: 0.03 + (i % 3) * 0.02,
      seed: 1000 + i * 37,
      hue: (i * 67) % 360,
    });
  }
  // 重启段：复制机位 0 的时钟参数，取中间一段
  if (opts.includeRestart && specs.length > 0) {
    const p0 = specs[0];
    const mid = (p0.globalStart + p0.globalEnd) / 2;
    specs.push({
      name: `${p0.name}-重启段`,
      globalStart: mid,
      globalEnd: Math.min(p0.globalEnd, mid + (p0.globalEnd - p0.globalStart) * 0.4),
      rate: p0.rate,
      distanceGain: p0.distanceGain,
      windLevel: p0.windLevel,
      chatterLevel: p0.chatterLevel,
      seed: p0.seed + 1,
      hue: p0.hue,
    });
  }

  const out: SynthResultSet['phones'] = [];
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    opts.onProgress?.(`编码 ${spec.name}（${i + 1}/${specs.length}）`);
    const blob = await encodePhone(spec, events);
    out.push({
      spec,
      blob,
      groundTruth: {
        globalStart: spec.globalStart,
        globalEnd: spec.globalEnd,
        rate: spec.rate,
        distanceGain: spec.distanceGain,
        windLevel: spec.windLevel,
      },
    });
  }

  // 无关素材：独立事件流
  if (opts.includeUnrelated) {
    opts.onProgress?.('编码无关素材');
    const unrelatedEvents = generateEventTimeline(60, makeRng(opts.windSeed + 9999));
    const spec: SynthPhoneSpec = {
      name: '无关素材',
      globalStart: 0,
      globalEnd: 60,
      rate: 1 + 0.7e-4,
      distanceGain: 0.8,
      windLevel: 0.1,
      chatterLevel: 0.04,
      seed: 7777,
      hue: 300,
    };
    const blob = await encodePhone(spec, unrelatedEvents);
    out.push({ spec, blob, groundTruth: { globalStart: 0, globalEnd: 60, rate: spec.rate, distanceGain: 0.8, windLevel: 0.1 } });
  }

  return { phones: out, events, fps: FPS };
}

/** 编码单个机位：8kHz 合成音频 -> 上采样 48k Opus；画布帧 -> VP8；封装 WebM。 */
async function encodePhone(spec: SynthPhoneSpec, events: SynthEvent[]): Promise<Blob> {
  // 1) 音频：8kHz 渲染 -> 按时钟速率 -> 上采样 48k
  const wave8k = renderClip(
    {
      events,
      globalStart: spec.globalStart,
      globalEnd: spec.globalEnd,
      rate: spec.rate,
      distanceGain: spec.distanceGain,
      windLevel: spec.windLevel,
      chatterLevel: spec.chatterLevel,
      seed: spec.seed,
    },
    ANALYSIS_RATE,
  );
  const audio48 = upsample(wave8k, AUDIO_RATE);
  const localDur = audio48.length / AUDIO_RATE;

  // 2) webm-muxer 封装
  const { Muxer, ArrayBufferTarget } = await import('webm-muxer');
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'V_VP8', width: VIDEO_W, height: VIDEO_H, frameRate: FPS },
    audio: { codec: 'A_OPUS', numberOfChannels: 1, sampleRate: AUDIO_RATE },
  });

  // 3) 视频编码
  const canvas = document.createElement('canvas');
  canvas.width = VIDEO_W;
  canvas.height = VIDEO_H;
  const ctx2d = canvas.getContext('2d')!;
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => {
      throw e;
    },
  });
  videoEncoder.configure({ codec: 'vp8', width: VIDEO_W, height: VIDEO_H, framerate: FPS, bitrate: 200_000 });
  const frameCount = Math.floor(localDur * FPS);
  for (let f = 0; f < frameCount; f++) {
    const localSec = f / FPS;
    const globalSec = spec.globalStart + localSec * spec.rate;
    drawFrame(ctx2d, spec.hue, globalSec, events);
    const frame = new VideoFrame(canvas, { timestamp: Math.round(localSec * 1e6), duration: Math.round(1e6 / FPS) });
    videoEncoder.encode(frame);
    frame.close();
    if ((f & 31) === 0 && videoEncoder.encodeQueueSize > 8) await videoEncoder.flush();
  }
  await videoEncoder.flush();
  videoEncoder.close();

  // 4) 音频编码（Opus，20ms 帧）
  const audioEncoder = new AudioEncoder({
    output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
    error: (e) => {
      throw e;
    },
  });
  audioEncoder.configure({ codec: 'opus', sampleRate: AUDIO_RATE, numberOfChannels: 1, bitrate: 64_000 });
  const frameDur = 0.02;
  const frameSamples = Math.floor(AUDIO_RATE * frameDur);
  let offset = 0;
  let pts = 0;
  while (offset < audio48.length) {
    const slice = audio48.subarray(offset, offset + frameSamples);
    const buf = slice.length === frameSamples ? slice : copyPadded(slice, frameSamples);
    const data = new Float32Array(buf.buffer, buf.byteOffset, buf.length);
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate: AUDIO_RATE,
      numberOfFrames: data.length,
      numberOfChannels: 1,
      timestamp: pts,
      data: data as unknown as BufferSource,
    });
    audioEncoder.encode(audioData);
    audioData.close();
    offset += frameSamples;
    pts += Math.round(frameDur * 1e6);
  }
  await audioEncoder.flush();
  audioEncoder.close();

  muxer.finalize();
  const { buffer } = target;
  return new Blob([buffer], { type: 'video/webm' });
}

function copyPadded(slice: Float32Array, len: number): Float32Array {
  const out = new Float32Array(len);
  out.set(slice);
  return out;
}
