// 对齐编排：特征提取 -> 两两多假设匹配（取最佳边）-> 关系网稳健求解 -> 设备聚类
// 浏览器 Worker 与 Node 验证脚本共用本入口。

import { extractFeatures, envelopeToPeaks } from '../audio/features';
import type { AlignProgress, AlignResult, ClipFeatures, PcmClip, PairEdge } from '../types';
import { alignPairHypotheses } from './pairwise';
import { clusterDevices, solveGraph } from './graph';

function now(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

export async function alignClips(clips: PcmClip[], onProgress?: (p: AlignProgress) => void): Promise<AlignResult> {
  const tStart = now();
  const report = (p: AlignProgress) => { try { onProgress?.(p); } catch { /* 进度回调失败不影响对齐 */ } };

  // 1) 特征提取（含起音包络、多频段能量、设备轮廓、谱峰指纹）
  report({ stage: 'features', done: 0, total: clips.length, message: `提取声音特征 0/${clips.length}` });
  const featById = new Map<string, ClipFeatures>();
  let featureMs = 0;
  for (let i = 0; i < clips.length; i++) {
    const f = extractFeatures(clips[i]);
    featById.set(f.id, f);
    featureMs += f.extractMs;
    report({ stage: 'features', done: i + 1, total: clips.length, message: `提取声音特征 ${i + 1}/${clips.length}` });
    if (typeof setTimeout !== 'undefined' && i % 4 === 3) await new Promise((r) => setTimeout(r, 0));
  }

  // 2) 两两多假设匹配；每对保留最佳边作为对齐结果，候选假设内部用于抗别名
  const ids = clips.map((c) => c.id);
  const edges: PairEdge[] = [];
  const pairTotal = (ids.length * (ids.length - 1)) / 2;
  let pairDone = 0;
  const tPair = now();
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const fi = featById.get(ids[i])!;
      const fj = featById.get(ids[j])!;
      const hyps = alignPairHypotheses(fi, fj);
      if (hyps.length > 0) edges.push(hyps[0]);
      pairDone++;
      if (pairDone % 5 === 0 || pairDone === pairTotal) {
        report({
          stage: 'pairs', done: pairDone, total: pairTotal,
          message: `两两声音对齐 ${pairDone}/${pairTotal}（达阈值边 ${edges.filter((e) => e.accepted).length}）`,
        });
        if (typeof setTimeout !== 'undefined') await new Promise((r) => setTimeout(r, 0));
      }
    }
  }
  const pairMs = now() - tPair;

  // 3) 关系网稳健求解：生成树初解 + 一致性剔边 + 加权 LS 漂移校正
  report({ stage: 'graph', done: 0, total: 1, message: '求解素材关系网、校正时钟漂移…' });
  const tGraph = now();
  const graph = solveGraph(ids, edges, featById);
  const graphMs = now() - tGraph;

  const mainIds = new Set(graph.components.find((c) => c.id === graph.mainComponentId)?.clipIds ?? []);
  const unmatched = graph.unmatched;

  // 4) 设备/机位音色聚类（冻关机重启的分段归回同一台手机）
  report({ stage: 'devices', done: 0, total: 1, message: '聚类手机设备音色…' });
  const deviceGroups = clusterDevices(ids.map((id) => featById.get(id)!));

  const placements = graph.placements;
  let minStart = Infinity, maxEnd = -Infinity;
  for (const id of mainIds) {
    const p = placements[id];
    if (!p) continue;
    minStart = Math.min(minStart, p.startGlobal);
    maxEnd = Math.max(maxEnd, p.endGlobal);
  }
  const span = Number.isFinite(minStart) ? maxEnd - minStart : 0;

  const totalMs = now() - tStart;
  const waves: Record<string, number[]> = {};
  for (const id of ids) {
    const f = featById.get(id);
    if (f) waves[id] = envelopeToPeaks(f.onset, 220);
  }
  report({ stage: 'done', done: 1, total: 1, message: `对齐完成：${mainIds.size} 段入网，${unmatched.length} 段未匹配，耗时 ${(totalMs / 1000).toFixed(1)}s` });

  return {
    placements,
    edges,
    unmatched,
    deviceGroups,
    timelineSpan: span,
    waves,
    diagnostics: {
      totalClips: clips.length,
      featureMs,
      pairMs,
      graphMs,
      totalMs,
      pairCount: pairTotal,
      acceptedEdgeCount: edges.filter((e) => e.accepted).length,
      droppedEdges: graph.droppedEdges,
      components: graph.components,
      thresholds: { minChunkNcc: 0.3, minConfidence: 0 },
    },
  };
}

export { extractFeatures } from '../audio/features';
export type { AlignResult };
