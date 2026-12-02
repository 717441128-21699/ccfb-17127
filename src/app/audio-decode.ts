// 浏览器音频解码与特征采样率准备：
// 使用 Web Audio API（AudioContext.decodeAudioData 解码 + OfflineAudioContext 重采样/下混到 8kHz 单声道），
// 之后的特征提取与对齐计算由与 Node 验证脚本共用的纯 TS 核心完成。

import { FEATURE_SR } from '../core/audio/features';

export interface DecodedPcm {
  sampleRate: number; // 输出 samples 的采样率（固定 8000，已重采样/下混）
  samples: Float32Array; // 8kHz 单声道
  durationSec: number;
  sourceSampleRate: number; // 源 AudioBuffer 原始采样率（诊断用）
}

/** 把任意音频/视频文件的音轨解码并转为 8kHz 单声道 PCM（特征输入） */
export async function decodeFileToFeaturePcm(file: File | Blob): Promise<DecodedPcm> {
  const raw = await file.arrayBuffer();
  const AC: typeof AudioContext =
    window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AC();
  let audioBuf: AudioBuffer;
  try {
    // decodeAudioData 会 detach 传入的 buffer，传副本
    audioBuf = await ctx.decodeAudioData(raw.slice(0));
  } finally {
    // 立即关闭实时上下文（解码用），离线渲染另建 OfflineAudioContext
    void ctx.close().catch(() => undefined);
  }
  const targetLen = Math.max(1, Math.ceil(audioBuf.duration * FEATURE_SR));
  const off = new OfflineAudioContext(1, targetLen, FEATURE_SR);
  const src = off.createBufferSource();
  src.buffer = audioBuf; // 多声道 -> 单声道目标由 Web Audio 下混
  src.connect(off.destination);
  src.start(0);
  const rendered = await off.startRendering();
  return {
    sampleRate: FEATURE_SR,
    samples: rendered.getChannelData(0).slice(),
    durationSec: rendered.duration,
    sourceSampleRate: audioBuf.sampleRate,
  };
}

/** 用 <video>/<audio> 元素读取媒体元数据与缩略图（不涉及解码计算） */
export function probeMedia(file: File, objectUrl: string): Promise<{ durationSec: number; width?: number; height?: number; thumbUrl?: string }> {
  return new Promise((resolve) => {
    const isVideo = file.type.startsWith('video/') || /\.(mp4|mov|mkv|webm|m4v)$/i.test(file.name);
    if (!isVideo) {
      const a = document.createElement('audio');
      a.preload = 'metadata';
      a.src = objectUrl;
      a.onloadedmetadata = () => resolve({ durationSec: a.duration || 0 });
      a.onerror = () => resolve({ durationSec: 0 });
      return;
    }
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    v.src = objectUrl;
    const done = (extra: Record<string, unknown> = {}) => resolve({ durationSec: v.duration || 0, width: v.videoWidth, height: v.videoHeight, ...extra });
    v.onloadedmetadata = () => {
      // 尝试抓一帧缩略图
      const seekTo = Math.min(2, Math.max(0.1, (v.duration || 2) * 0.1));
      const onSeeked = () => {
        try {
          const canvas = document.createElement('canvas');
          const tw = 320;
          const scale = tw / (v.videoWidth || 640);
          canvas.width = tw;
          canvas.height = Math.max(2, Math.round((v.videoHeight || 360) * scale));
          const c2d = canvas.getContext('2d');
          if (c2d) {
            c2d.drawImage(v, 0, 0, canvas.width, canvas.height);
            done({ thumbUrl: canvas.toDataURL('image/jpeg', 0.7) });
            return;
          }
        } catch { /* 跨域/解码失败则无缩略图 */ }
        done();
      };
      v.addEventListener('seeked', onSeeked, { once: true });
      try { v.currentTime = seekTo; } catch { done(); }
      setTimeout(() => done(), 4000); // 缩略图超时兜底
    };
    v.onerror = () => resolve({ durationSec: 0 });
  });
}
