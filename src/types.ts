// 应用共享类型定义

export type ClipStatus = 'pending' | 'decoding' | 'features' | 'ready' | 'error';

export interface ClipMeta {
  id: string;
  fileName: string;
  /** 原始时长（秒） */
  duration: number;
  /** 原始采样率 */
  sampleRate: number;
  /** 视频轨（若有） */
  hasVideo: boolean;
  width?: number;
  height?: number;
  /** 字节大小 */
  size: number;
  status: ClipStatus;
  statusText?: string;
  /** 分析用 8kHz 单声道波形（解码/重采样后填充） */
  analysisWave?: Float32Array;
  /** 原始解码音频（用于导出混音，保留原始采样率的单声道） */
  exportWave?: Float32Array;
  exportSampleRate?: number;
  /** 视频解码配置（导出/预览用） */
  videoConfig?: VideoDecoderConfig;
  /** 该素材所属“手机”（同机重启段共享，可由用户手动归组） */
  deviceId?: string;
  /** 合成素材的真值（仅合成数据存在，用于验证页核对） */
  groundTruth?: ClipGroundTruth;
}

export interface ClipGroundTruth {
  globalStart: number;
  globalEnd: number;
  rate: number;
  distanceGain: number;
  windLevel: number;
}

export interface SyncProject {
  clips: ClipMeta[];
  edges: PairEdgeView[];
  placements: PlacementView[];
  isolated: string[];
  globalStart: number;
  globalEnd: number;
  fps: number;
}

export interface PairEdgeView {
  aId: string;
  bId: string;
  accepted: boolean;
  confidence: number;
  slope: number;
  anchorLag: number;
  inlierRatio: number;
  goodSegments: number;
  rejectReason?: string;
}

export interface PlacementView {
  clipId: string;
  offset: number;
  rate: number;
  componentId: number;
}

export interface CutPoint {
  id: string;
  /** 全局时间（秒） */
  time: number;
  /** 切换到的素材 id */
  toClipId: string;
  /** 热闹程度评分（0..1） */
  energy: number;
  /** 是否为自动建议（用户可改） */
  auto: boolean;
}

export interface ExportSettings {
  /** 统一使用其声音的素材 id */
  audioClipId: string;
  width: number;
  height: number;
  fps: number;
  videoBitrate: number;
  audioBitrate: number;
  audioSampleRate: number;
}
