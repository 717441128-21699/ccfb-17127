// 热闹程度分析与多机位切换点建议。
// 热闹程度 = 短时能量（RMS）+ 频谱通量（事件密度）+ 过零率（人声/打击活跃度）的归一化融合。
// 切换点：在全局时间线上找各机位“热闹度领先”且发生显著变化的时刻，避开过于频繁的切换。

import type { AudioFeatures } from '../core/features.js';
import type { ClipMeta, CutPoint, PlacementView } from '../types.js';
import { globalToLocal } from '../core/graph.js';

export interface EnergyCurve {
  clipId: string;
  /** 全局时间采样点（秒） */
  times: number[];
  /** 与 times 对齐的热闹度 0..1 */
  energy: number[];
}

function normalize(arr: Float32Array | number[]): number[] {
  let max = 1e-9;
  for (const v of arr) if (v > max) max = v;
  return Array.from(arr, (v) => v / max);
}

/** 计算单素材在其本地时间上的热闹度曲线（按帧），再重采样到固定秒级网格。 */
export function computeEnergyCurve(
  meta: ClipMeta,
  placement: PlacementView,
  gridSeconds = 0.5,
): EnergyCurve {
  const features = meta.analysisWave ? extractFeaturesFromMeta(meta) : null;
  const times: number[] = [];
  const energy: number[] = [];
  if (!features) return { clipId: meta.id, times, energy };

  const rmsN = normalize(features.rms);
  // 频谱通量：相邻帧频谱变化量，反映事件密度
  const flux = new Float32Array(features.frames);
  const mb = features.config.melBins;
  for (let f = 1; f < features.frames; f++) {
    let d = 0;
    for (let m = 0; m < mb; m++) {
      const diff = features.spectrogram[f * mb + m] - features.spectrogram[(f - 1) * mb + m];
      if (diff > 0) d += diff;
    }
    flux[f] = d;
  }
  const fluxN = normalize(flux);
  const zcrN = normalize(features.zcr);

  const startGlobal = placement.offset;
  const endGlobal = placement.offset + (1 + placement.rate) * meta.duration;
  for (let g = startGlobal; g <= endGlobal; g += gridSeconds) {
    const local = globalToLocal(placement, g);
    const frame = Math.floor(local / (features.config.hopSize / features.sampleRate));
    if (frame < 0 || frame >= features.frames) continue;
    // 融合权重：能量为主，事件密度次之，过零率为辅
    const e = 0.6 * rmsN[frame] + 0.3 * fluxN[frame] + 0.1 * zcrN[frame];
    times.push(g);
    energy.push(Math.max(0, Math.min(1, e)));
  }
  return { clipId: meta.id, times, energy };
}

function extractFeaturesFromMeta(meta: ClipMeta): AudioFeatures {
  // 特征在导入阶段已计算并缓存于 meta（通过闭包外的注册表）；这里延迟导入避免重复计算。
  // 实际特征对象由 featureStore 提供。
  const store = featureRegistry.get(meta.id);
  if (!store) throw new Error(`素材 ${meta.id} 的特征未注册`);
  return store;
}

const featureRegistry = new Map<string, AudioFeatures>();
export function registerFeatures(clipId: string, f: AudioFeatures): void {
  featureRegistry.set(clipId, f);
}
export function getRegisteredFeatures(clipId: string): AudioFeatures | undefined {
  return featureRegistry.get(clipId);
}
export function clearFeatureRegistry(): void {
  featureRegistry.clear();
}

/**
 * 在全局时间线上建议切换点。
 * 策略：按时间网格选取当前“最热闹机位”，当领先机位变化且稳定超过 minHoldSeconds 时产生切换点。
 */
export function suggestCutPoints(
  curves: EnergyCurve[],
  minHoldSeconds = 4,
): CutPoint[] {
  if (curves.length === 0) return [];
  // 汇总所有时间点并对齐到统一网格
  const grid = new Set<number>();
  for (const c of curves) for (const t of c.times) grid.add(Math.round(t * 2) / 2);
  const sortedTimes = [...grid].sort((a, b) => a - b);
  const lookup = new Map(curves.map((c) => [c.clipId, c]));

  const valueAt = (clipId: string, t: number): number => {
    const c = lookup.get(clipId)!;
    // 二分找最近采样点
    let lo = 0;
    let hi = c.times.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (c.times[mid] < t) lo = mid + 1;
      else hi = mid;
    }
    const idx = lo;
    if (Math.abs(c.times[idx] - t) > 1) return -1; // 该素材在此刻不在线
    return c.energy[idx];
  };

  const cuts: CutPoint[] = [];
  let currentBest = '';
  let lastCutTime = -Infinity;
  let cutCounter = 0;
  for (const t of sortedTimes) {
    let bestId = '';
    let bestVal = -1;
    for (const c of curves) {
      const v = valueAt(c.clipId, t);
      if (v > bestVal) {
        bestVal = v;
        bestId = c.clipId;
      }
    }
    if (!bestId) continue;
    if (bestId !== currentBest && t - lastCutTime >= minHoldSeconds) {
      cuts.push({
        id: `cut-${cutCounter++}`,
        time: t,
        toClipId: bestId,
        energy: bestVal,
        auto: true,
      });
      currentBest = bestId;
      lastCutTime = t;
    }
  }
  return cuts;
}
