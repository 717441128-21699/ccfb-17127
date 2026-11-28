// 成片导出：按全局时间线与切换点，从各机位 WebCodecs 解码视频帧并重新编码，
// 音频统一使用选定的一台机子的声音，webm-muxer 封装为 WebM。

import { globalToLocal } from '../core/graph.js';
import type { ClipMeta, CutPoint, ExportSettings, PlacementView } from '../types.js';

export interface ExportProgress {
  phase: 'decode' | 'encode' | 'mux';
  done: number;
  total: number;
}

/**
 * 基于 <video> 元素抽帧的导出实现（无需第三方解封装器，浏览器原生解码 WebM/MP4）。
 * 对每个输出帧时刻，选择当前应在线的机位并 seek 抽帧，再编码。
 */
export async function exportProgram(opts: {
  clips: ClipMeta[];
  placements: Map<string, PlacementView>;
  cuts: CutPoint[];
  settings: ExportSettings;
  blobs: Map<string, Blob>;
  onProgress?: (p: ExportProgress) => void;
}): Promise<Blob> {
  const { clips, placements, cuts, settings, blobs, onProgress } = opts;
  const { Muxer, ArrayBufferTarget } = await import('webm-muxer');
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'V_VP8', width: settings.width, height: settings.height, frameRate: settings.fps },
    audio: { codec: 'A_OPUS', numberOfChannels: 1, sampleRate: settings.audioSampleRate },
  });

  // 为每个在线机位准备一个隐藏 video 元素
  const videos = new Map<string, HTMLVideoElement>();
  for (const clip of clips) {
    const blob = blobs.get(clip.id);
    if (!blob || !clip.hasVideo) continue;
    const video = document.createElement('video');
    video.src = URL.createObjectURL(blob);
    video.muted = true;
    video.playsInline = true;
    await new Promise<void>((res, rej) => {
      video.onloadedmetadata = () => res();
      video.onerror = () => rej(new Error(`素材 ${clip.fileName} 视频加载失败`));
    });
    videos.set(clip.id, video);
  }

  const seekTo = (video: HTMLVideoElement, time: number): Promise<void> =>
    new Promise((res) => {
      const onSeeked = () => {
        video.removeEventListener('seeked', onSeeked);
        res();
      };
      video.addEventListener('seeked', onSeeked);
      video.currentTime = Math.min(time, Math.max(0, video.duration - 0.001));
    });

  // 计算时间线范围
  const globalStart = Math.min(...[...placements.values()].map((p) => p.offset));
  const globalEnd = Math.max(...[...placements.values()].map((p) => p.offset + (1 + p.rate) * (clips.find((c) => c.id === p.clipId)?.duration ?? 0)));

  // 输出画布
  const canvas = document.createElement('canvas');
  canvas.width = settings.width;
  canvas.height = settings.height;
  const ctx2d = canvas.getContext('2d')!;

  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => {
      throw e;
    },
  });
  encoder.configure({ codec: 'vp8', width: settings.width, height: settings.height, framerate: settings.fps, bitrate: settings.videoBitrate });

  // 给定全局时间，找到应显示的机位（cuts 已按时间排序）
  const clipAt = (globalSec: number): string => {
    let active = cuts[0]?.toClipId ?? clips[0].id;
    for (const cut of cuts) {
      if (cut.time <= globalSec) active = cut.toClipId;
      else break;
    }
    return active;
  };

  const totalFrames = Math.floor((globalEnd - globalStart) * settings.fps);
  let lastClipId = '';
  for (let f = 0; f < totalFrames; f++) {
    const globalSec = globalStart + f / settings.fps;
    const clipId = clipAt(globalSec);
    const placement = placements.get(clipId);
    const video = videos.get(clipId);
    ctx2d.fillStyle = '#000';
    ctx2d.fillRect(0, 0, settings.width, settings.height);
    if (placement && video) {
      const localSec = globalToLocal(placement, globalSec);
      if (localSec >= 0 && localSec <= (clips.find((c) => c.id === clipId)?.duration ?? 0)) {
        if (clipId !== lastClipId || Math.abs(video.currentTime - localSec) > 0.05) {
          await seekTo(video, localSec);
        }
        ctx2d.drawImage(video, 0, 0, settings.width, settings.height);
        lastClipId = clipId;
      }
    }
    const frame = new VideoFrame(canvas, { timestamp: Math.round((f / settings.fps) * 1e6), duration: Math.round(1e6 / settings.fps) });
    encoder.encode(frame);
    frame.close();
    if ((f & 15) === 0) {
      onProgress?.({ phase: 'encode', done: f, total: totalFrames });
      if (encoder.encodeQueueSize > 16) await encoder.flush();
    }
  }
  await encoder.flush();
  encoder.close();

  // 音频：统一使用选定机位的声音，按其 placement 铺到全局时间线
  await muxUnifiedAudio(muxer, clips, placements, settings, globalStart, globalEnd);

  for (const v of videos.values()) URL.revokeObjectURL(v.src);
  muxer.finalize();
  const { buffer } = target;
  onProgress?.({ phase: 'mux', done: 1, total: 1 });
  return new Blob([buffer], { type: 'video/webm' });
}

/** 把选定机位的音频按全局时间线编码进 muxer（统一声音来源）。 */
async function muxUnifiedAudio(
  muxer: { addAudioChunk: (chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata) => void },
  clips: ClipMeta[],
  placements: Map<string, PlacementView>,
  settings: ExportSettings,
  globalStart: number,
  globalEnd: number,
): Promise<void> {
  const src = clips.find((c) => c.id === settings.audioClipId);
  if (!src?.exportWave || !src.exportSampleRate) return;
  const placement = placements.get(src.id);
  if (!placement) return;

  const targetRate = settings.audioSampleRate;
  // 重采样导出音频到目标采样率
  const wave = resampleTo(src.exportWave, src.exportSampleRate, targetRate);
  const audioEncoder = new AudioEncoder({
    output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
    error: (e) => {
      throw e;
    },
  });
  audioEncoder.configure({ codec: 'opus', sampleRate: targetRate, numberOfChannels: 1, bitrate: settings.audioBitrate });

  // 全局时间段对应的源本地时间区间
  const localStart = Math.max(0, globalToLocal(placement, globalStart));
  const localEnd = Math.min(src.duration, globalToLocal(placement, globalEnd));
  const startSample = Math.floor(localStart * targetRate);
  const endSample = Math.floor(localEnd * targetRate);

  const frameDur = 0.02;
  const frameSamples = Math.floor(targetRate * frameDur);
  let offset = startSample;
  let pts = 0;
  while (offset < endSample) {
    const slice = wave.subarray(offset, Math.min(offset + frameSamples, endSample));
    const buf = slice.length === frameSamples ? slice : padTo(slice, frameSamples);
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate: targetRate,
      numberOfFrames: buf.length,
      numberOfChannels: 1,
      timestamp: pts,
      data: buf as unknown as BufferSource,
    });
    audioEncoder.encode(audioData);
    audioData.close();
    offset += frameSamples;
    pts += Math.round(frameDur * 1e6);
  }
  await audioEncoder.flush();
  audioEncoder.close();
}

function resampleTo(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input.slice();
  const ratio = fromRate / toRate;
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

function padTo(slice: Float32Array, len: number): Float32Array {
  const out = new Float32Array(len);
  out.set(slice);
  return out;
}
