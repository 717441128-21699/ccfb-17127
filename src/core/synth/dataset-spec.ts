// 合成冬捕真值数据集规格：6 类机位（远近/频响/风声各不相同）+ 20 段网络素材（总长约 6.2h）
// 另加 2 段与冬捕现场完全无关的孤儿素材，用于验证“对不上的单独列出”。
// 所有时间均为“世界事件时间”（冬捕现场统一时钟，0..EVENT_DURATION_SEC）。

import type { GroundTruthSegment } from '../types';

export const SYNTH_SR = 8000;
export const EVENT_DURATION_SEC = 7200; // 整场活动 2 小时

export interface CameraSpec {
  cameraId: string;
  label: string;
  position: string;
  distance: '近' | '中' | '远' | '极远';
  /** 混音增益（机位距离/手机麦克风灵敏度） */
  gain: number;
  /** 手机麦克风+AAC 通道的低通截止 Hz（音色染色） */
  cutoffHz: number;
  /** 身边风声强度 0..1 */
  windLevel: number;
  /** 风层低通截止 */
  windCutoffHz: number;
  /** 人群嘈杂床电平 */
  crowdLevel: number;
  /** 身边说话/操作声电平（手持机尤其大） */
  speechLevel: number;
  /** 设备音色随机种子（同一台手机重启后的分段保持一致） */
  colorSeed: number;
}

export const CAMERAS: Record<string, CameraSpec> = {
  CAM1: {
    cameraId: 'CAM1', label: '宣传部主机位·近景', position: '绞盘正前方三脚架', distance: '近',
    gain: 1.0, cutoffHz: 3800, windLevel: 0.06, windCutoffHz: 500, crowdLevel: 0.10, speechLevel: 0.10, colorSeed: 101,
  },
  CAM2: {
    cameraId: 'CAM2', label: '侧方中景手机', position: '冰孔侧 15 米', distance: '中',
    gain: 0.82, cutoffHz: 2600, windLevel: 0.18, windCutoffHz: 420, crowdLevel: 0.12, speechLevel: 0.06, colorSeed: 202,
  },
  CAM3: {
    cameraId: 'CAM3', label: '湖岸远景手机', position: '湖岸对面 200 米', distance: '远',
    gain: 0.34, cutoffHz: 1150, windLevel: 0.55, windCutoffHz: 300, crowdLevel: 0.09, speechLevel: 0.0, colorSeed: 303,
  },
  CAM4: {
    cameraId: 'CAM4', label: '远处高处机位', position: '湖岸高坡树杈', distance: '极远',
    gain: 0.24, cutoffHz: 850, windLevel: 0.85, windCutoffHz: 240, crowdLevel: 0.07, speechLevel: 0.0, colorSeed: 404,
  },
  CAM5: {
    cameraId: 'CAM5', label: '人群中手持手机', position: '围观人群前排', distance: '近',
    gain: 0.72, cutoffHz: 3200, windLevel: 0.22, windCutoffHz: 380, crowdLevel: 0.30, speechLevel: 0.5, colorSeed: 505,
  },
  CAM6: {
    cameraId: 'CAM6', label: '冰孔边近机位', position: '出网冰孔 3 米', distance: '近',
    gain: 0.95, cutoffHz: 3000, windLevel: 0.12, windCutoffHz: 460, crowdLevel: 0.14, speechLevel: 0.08, colorSeed: 606,
  },
  CAM7: {
    cameraId: 'CAM7', label: '干部随拍备用手机', position: '流动跟拍', distance: '中',
    gain: 0.6, cutoffHz: 2300, windLevel: 0.34, windCutoffHz: 350, crowdLevel: 0.12, speechLevel: 0.15, colorSeed: 707,
  },
};

export interface SegmentSpec {
  id: string;
  cameraId: string;
  /** 世界时间窗起点（秒） */
  worldStart: number;
  /** 世界时间窗终点（秒） */
  worldEnd: number;
  /** 手机时钟漂移 ppm：W = worldStart + (1+driftPpm/1e6) * mediaTime */
  driftPpm: number;
  note?: string;
}

/** 20 段网络素材；总世界时长 22290s ≈ 6.19h */
export const SEGMENTS: SegmentSpec[] = [
  // CAM1 主机：冻关机重启 + 中途停开，三段（S01/S02/S03 之间有真实缺口）
  { id: 'seg_01', cameraId: 'CAM1', worldStart: 0, worldEnd: 1200, driftPpm: 12, note: '祭湖醒网全程' },
  { id: 'seg_02', cameraId: 'CAM1', worldStart: 1400, worldEnd: 2700, driftPpm: -16, note: '零下三十度冻关机，重启后续拍（缺口200s）' },
  { id: 'seg_03', cameraId: 'CAM1', worldStart: 2950, worldEnd: 4000, driftPpm: 9, note: '再次中途停拍后开启（缺口250s）' },
  // CAM2 侧中景：三段
  { id: 'seg_04', cameraId: 'CAM2', worldStart: 200, worldEnd: 1500, driftPpm: 20 },
  { id: 'seg_05', cameraId: 'CAM2', worldStart: 1600, worldEnd: 2900, driftPpm: -10 },
  { id: 'seg_06', cameraId: 'CAM2', worldStart: 5700, worldEnd: 6800, driftPpm: 17, note: '下午收尾段' },
  // CAM3 远景：一小时长素材（漂移头尾约 72ms≈2.2 帧@30fps）+ 重启段，关系网骨干
  { id: 'seg_07', cameraId: 'CAM3', worldStart: 0, worldEnd: 3600, driftPpm: 20, note: '连续一小时长素材，用于漂移估计' },
  { id: 'seg_08', cameraId: 'CAM3', worldStart: 3750, worldEnd: 5300, driftPpm: -15, note: '冻关机重启（缺口150s）' },
  // CAM4 高处远机：两段，风声最大、频响最暗
  { id: 'seg_09', cameraId: 'CAM4', worldStart: 500, worldEnd: 1900, driftPpm: -14 },
  { id: 'seg_10', cameraId: 'CAM4', worldStart: 2000, worldEnd: 3300, driftPpm: 13 },
  // CAM5 人群手持：四段，身边说话声最杂
  { id: 'seg_11', cameraId: 'CAM5', worldStart: 0, worldEnd: 700, driftPpm: 25 },
  { id: 'seg_12', cameraId: 'CAM5', worldStart: 760, worldEnd: 1400, driftPpm: -21, note: '停了又开（缺口60s）' },
  { id: 'seg_13', cameraId: 'CAM5', worldStart: 4800, worldEnd: 5500, driftPpm: 11 },
  { id: 'seg_14', cameraId: 'CAM5', worldStart: 5660, worldEnd: 6600, driftPpm: -18 },
  // CAM6 冰孔边近机：三段，马嘶/绞盘声最清楚
  { id: 'seg_15', cameraId: 'CAM6', worldStart: 1500, worldEnd: 2600, driftPpm: -12 },
  { id: 'seg_16', cameraId: 'CAM6', worldStart: 2700, worldEnd: 3700, driftPpm: 16 },
  { id: 'seg_17', cameraId: 'CAM6', worldStart: 5400, worldEnd: 6200, driftPpm: -7 },
  // CAM7 备用随拍：长段 + 10 秒短段 + 尾段
  { id: 'seg_18', cameraId: 'CAM7', worldStart: 2400, worldEnd: 3400, driftPpm: 30, note: '廉价手机时钟偏快' },
  { id: 'seg_19', cameraId: 'CAM7', worldStart: 3990, worldEnd: 4000, driftPpm: 0, note: '仅10秒的短段，与 seg_03/seg_08 各重叠恰好10秒' },
  { id: 'seg_20', cameraId: 'CAM7', worldStart: 6700, worldEnd: 7000, driftPpm: -25, note: '结尾随拍' },
];

/** 孤儿素材：与冬捕现场没有任何共同声音事件，必须被单独列出 */
export const ORPHANS = [
  { id: 'orphan_office', file: 'orphan_office.wav', kind: '县委办公室室内（键盘/谈话/空调）', durationSec: 60, seed: 9001 },
  { id: 'orphan_road', file: 'orphan_road.wav', kind: '县城马路行车（风声/车流）', durationSec: 45, seed: 9002 },
] as const;

export function segmentRate(s: SegmentSpec): number {
  return 1 + s.driftPpm / 1e6;
}

/** 媒体时长（秒）：世界窗长 / 速率 */
export function segmentMediaDuration(s: SegmentSpec): number {
  return (s.worldEnd - s.worldStart) / segmentRate(s);
}

export function buildGroundTruth(): GroundTruthSegment[] {
  return SEGMENTS.map((s) => {
    const cam = CAMERAS[s.cameraId];
    return {
      id: s.id,
      file: `${s.id}.wav`,
      cameraId: s.cameraId,
      cameraLabel: cam.label,
      position: cam.position,
      distance: cam.distance,
      windLevel: cam.windLevel,
      micCutoffHz: cam.cutoffHz,
      worldStart: s.worldStart,
      worldEnd: s.worldEnd,
      rate: segmentRate(s),
      driftPpm: s.driftPpm,
      mediaDurationSec: segmentMediaDuration(s),
      network: true,
      note: s.note,
    };
  });
}
