// 冬捕多机位对齐 —— 核心类型定义（环境无关：Node 验证脚本与浏览器 Worker 共用）

/** 一帧已解码的单声道 PCM 素材（特征提取的输入） */
export interface PcmClip {
  id: string;
  name: string;
  /** 单声道浮点 PCM，范围 [-1,1] */
  samples: Float32Array;
  /** 采样率（对齐引擎内部会统一到 FEATURE_SR） */
  sampleRate: number;
  /** 来源机位/设备分组提示（用户可在导入页修改；合成数据带真值 cameraId） */
  cameraId?: string;
  /** 文件时长（秒），默认由 samples/sampleRate 推算 */
  durationSec?: number;
  /** 是否为合成真值数据集里的网络素材（孤儿素材为 false） */
  network?: boolean;
}

/** 谱峰地标指纹（Shazam 式频率对哈希），用于抗节奏周期别名的粗对齐与真重叠验证 */
export interface FingerprintData {
  /** 每个哈希出现的 hash key（与 anchors 平行） */
  hashes: Uint32Array;
  /** 每个哈希锚点峰所在的特征帧 */
  anchors: Uint32Array;
  /** 地标峰总数 */
  landmarkCount: number;
}

/** 多频段起音特征包络 */
export interface ClipFeatures {
  id: string;
  /** 特征帧步长（秒） */
  hopSec: number;
  /** 特征帧数量 */
  frames: number;
  /** 主对齐信号：谱通量起音包络（已做稳健归一化，非负） */
  onset: Float64Array;
  /** 每个频段的对数能量序列，形状 frames*bands（行主序），用于细化相关 */
  bandEnergy: Float32Array;
  bands: number;
  /** 设备音色指纹：归一化频段均值轮廓（用于重启段同机聚类） */
  deviceProfile: Float32Array;
  /** 谱峰星座指纹 */
  fingerprint: FingerprintData;
  /** 原始 PCM 时长（秒） */
  durationSec: number;
  /** 提取耗时 ms */
  extractMs: number;
}

/** 两两素材之间测得的仿射关系：m_b = alpha + beta * m_a（媒体时间，秒） */
export interface PairEdge {
  aId: string;
  bId: string;
  /** 截距（秒）：m_a=0 时 m_b 的对应时间 */
  alpha: number;
  /** 斜率：两台手机时钟速率比 r_a / r_b 相关，接近 1 */
  beta: number;
  /** 粗对齐候选的全局 NCC 峰值 */
  coarseNcc: number;
  /** 分块细化的中位 NCC */
  medianChunkNcc: number;
  /** 参与漂移拟合的块数 */
  chunks: number;
  /** 重叠时长（秒，按候选映射估算） */
  overlapSec: number;
  /** 拟合残差 RMS（秒） */
  residRms: number;
  /** 综合置信度 [0,1] */
  confidence: number;
  /** 候选融合排序分（多假设 reconciliation 用，可选） */
  rank?: number;
  /** 该仿射映射下一致的谱峰指纹匹配数（真重叠证据） */
  landmarkSupport?: number;
  /** 该边是否通过阈值并被图求解采用 */
  accepted: boolean;
  /** 被全局一致性剔除的原因（如有） */
  droppedReason?: string;
}

/** 全局时间线上的素材放置：G(m) = origin + rate * m 把媒体时间映射到主时间轴（秒） */
export interface Placement {
  clipId: string;
  /** G(0)，素材首样本在主时间轴上的位置 */
  origin: number;
  /** 时钟速率（相对求解坐标根素材），约 1 */
  rate: number;
  /** 主时间轴上的起点/终点 */
  startGlobal: number;
  endGlobal: number;
  /** 估计漂移 ppm（相对根时钟），(rate-1)*1e6 */
  driftPpm: number;
  /** 所属连通分量 id（'main' 或分量序号） */
  component: string;
}

/** 设备/机位聚类结果 */
export interface DeviceGroup {
  groupId: string;
  label: string;
  clipIds: string[];
  /** 组内平均音色轮廓 */
  profile: Float32Array;
}

export interface AlignDiagnostics {
  totalClips: number;
  featureMs: number;
  pairMs: number;
  graphMs: number;
  totalMs: number;
  pairCount: number;
  acceptedEdgeCount: number;
  droppedEdges: PairEdge[];
  components: { id: string; clipIds: string[] }[];
  thresholds: { minChunkNcc: number; minConfidence: number };
}

export interface AlignResult {
  placements: Record<string, Placement>;
  edges: PairEdge[];
  /** 未能并入主时间线的素材 id（和谁都对不上） */
  unmatched: string[];
  deviceGroups: DeviceGroup[];
  diagnostics: AlignDiagnostics;
  /** 主时间轴总跨度（秒） */
  timelineSpan: number;
  /** 每段的起音包络降采样峰值（供时间线波形绘制，约 240 桶，归一化 0..1） */
  waves?: Record<string, number[]>;
}

/** 对齐进度回调 */
export interface AlignProgress {
  stage: 'features' | 'pairs' | 'graph' | 'devices' | 'done';
  done: number;
  total: number;
  message: string;
}

export type ProgressFn = (p: AlignProgress) => void;

/** 真值清单（合成数据集 ground-truth.json 的单段） */
export interface GroundTruthSegment {
  id: string;
  file: string;
  cameraId: string;
  cameraLabel: string;
  position: string;
  distance: '近' | '中' | '远' | '极远';
  windLevel: number;
  micCutoffHz: number;
  /** 世界事件时间窗 [w0,w1]（秒） */
  worldStart: number;
  worldEnd: number;
  /** W = worldStart + rate * mediaTime */
  rate: number;
  driftPpm: number;
  mediaDurationSec: number;
  network: boolean;
  note?: string;
}

export interface GroundTruth {
  title: string;
  frameRate: number;
  eventDurationSec: number;
  featureSr: number;
  segments: GroundTruthSegment[];
  orphans: { id: string; file: string; kind: string; durationSec: number }[];
}
