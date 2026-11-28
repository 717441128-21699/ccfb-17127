// 音频解码与分析管线：Web Audio 解码 -> 混流 -> 重采样到 8kHz -> 高通 -> 特征提取
import { ANALYSIS_RATE, extractFeatures, type AudioFeatures } from '../core/features.js';
import { downmixToMono, highPass, resampleLinear } from '../core/resample.js';
import type { ClipMeta } from '../types.js';

export interface DecodedAudio {
  /** 原始采样率单声道（导出用） */
  exportWave: Float32Array;
  exportSampleRate: number;
  /** 8kHz 分析波形（已高通） */
  analysisWave: Float32Array;
  features: AudioFeatures;
  duration: number;
}

/** 用 Web Audio API 解码音频/视频文件里的音轨。 */
export async function decodeAudioData(file: File | Blob): Promise<AudioBuffer> {
  const ctx = new (globalThis.AudioContext || (globalThis as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
  try {
    const arr = await file.arrayBuffer();
    return await ctx.decodeAudioData(arr.slice(0));
  } finally {
    void ctx.close();
  }
}

/** 从解码后的 AudioBuffer 构建分析所需的全部音频表示。 */
export function buildDecodedAudio(buffer: AudioBuffer): DecodedAudio {
  const channels: Float32Array[] = [];
  for (let i = 0; i < buffer.numberOfChannels; i++) channels.push(buffer.getChannelData(i));
  const mono = downmixToMono(channels);
  const exportSampleRate = buffer.sampleRate;
  // 分析链路：重采样到 8kHz -> 高通去风噪
  const raw8k = resampleLinear(mono, exportSampleRate, ANALYSIS_RATE);
  const analysisWave = highPass(raw8k, ANALYSIS_RATE, 90);
  const features = extractFeatures(analysisWave, ANALYSIS_RATE);
  return {
    exportWave: mono,
    exportSampleRate,
    analysisWave,
    features,
    duration: buffer.duration,
  };
}

/** 把解码结果写回 ClipMeta。 */
export function attachDecoded(meta: ClipMeta, decoded: DecodedAudio): ClipMeta {
  return {
    ...meta,
    duration: decoded.duration,
    sampleRate: decoded.exportSampleRate,
    status: 'ready',
    statusText: '就绪',
    analysisWave: decoded.analysisWave,
    exportWave: decoded.exportWave,
    exportSampleRate: decoded.exportSampleRate,
  };
}
