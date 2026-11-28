// 对齐编排：把 ClipMeta + 特征组合成匹配输入，跑两两匹配，再解全局时间线。
// 纯计算、无 DOM 依赖，可在 Worker 与主线程复用。

import { matchPair, type ClipInput, type PairMatch, DEFAULT_MATCH_CONFIG, type MatchConfig } from '../core/matching.js';
import { solveTimeline, type SyncSolution } from '../core/graph.js';
import type { AudioFeatures } from '../core/features.js';
import type { PairEdgeView, PlacementView } from '../types.js';

export interface AlignmentInput {
  clipId: string;
  features: AudioFeatures;
  wave: Float32Array;
  durationSeconds: number;
}

export interface AlignmentResult {
  edges: PairMatch[];
  solution: SyncSolution;
}

function toClipInput(input: AlignmentInput): ClipInput {
  return { id: input.clipId, features: input.features, wave: input.wave, durationSeconds: input.durationSeconds };
}

/** 单个配对的匹配（Worker 粒度）。 */
export function alignOnePair(a: AlignmentInput, b: AlignmentInput, cfg?: MatchConfig): PairMatch {
  return matchPair(toClipInput(a), toClipInput(b), cfg ?? DEFAULT_MATCH_CONFIG);
}

/** 全部配对 + 全局求解（主线程汇总用，或小数据量直接调用）。 */
export function alignAll(inputs: AlignmentInput[], cfg?: MatchConfig): AlignmentResult {
  const clips = new Map(inputs.map((i) => [i.clipId, toClipInput(i)]));
  const ids = inputs.map((i) => i.clipId);
  const edges: PairMatch[] = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      edges.push(matchPair(clips.get(ids[i])!, clips.get(ids[j])!, cfg ?? DEFAULT_MATCH_CONFIG));
    }
  }
  const durations = new Map(inputs.map((i) => [i.clipId, i.durationSeconds]));
  const solution = solveTimeline(ids, edges, durations);
  return { edges, solution };
}

export function toEdgeView(e: PairMatch): PairEdgeView {
  return {
    aId: e.aId,
    bId: e.bId,
    accepted: e.accepted,
    confidence: e.confidence,
    slope: e.slope,
    anchorLag: e.anchorLag,
    inlierRatio: e.inlierRatio,
    goodSegments: e.goodSegments,
    rejectReason: e.rejectReason,
  };
}

export function toPlacementView(solution: SyncSolution): PlacementView[] {
  return [...solution.placements.values()]
    .filter((p) => p.componentId >= 0)
    .map((p) => ({ clipId: p.clipId, offset: p.offset, rate: p.rate, componentId: p.componentId }));
}
