// 谱峰指纹投票：用频率对哈希的一致时间差为两两对齐提供抗周期别名的粗滞后与真重叠证据。
// 地标帧与起音包络同帧网格（hop=16ms）。

import type { ClipFeatures } from '../types';

export interface LandmarkVote {
  /** 簇中心滞后（特征帧，契约同互相关：B 帧 = A 帧 + lag） */
  lag: number;
  /** 该簇累计哈希投票数 */
  votes: number;
}

export interface VoteResult {
  top: LandmarkVote[];
  /** 所有哈希匹配对总数 */
  totalPairs: number;
  bestVotes: number;
}

/** 同一哈希保留的最多锚点帧（重复节奏哈希碰撞很多，截断以保证投票有界） */
const MAX_COLLIDE = 8;

/** 为 B 的哈希建立 hash -> 锚点帧列表 索引（碰撞列表截断） */
export function buildHashIndex(fb: ClipFeatures): Map<number, number[]> {
  const index = new Map<number, number[]>();
  const h = fb.fingerprint.hashes;
  const an = fb.fingerprint.anchors;
  for (let i = 0; i < h.length; i++) {
    const key = h[i];
    let arr = index.get(key);
    if (!arr) { arr = []; index.set(key, arr); }
    if (arr.length < MAX_COLLIDE) arr.push(an[i]);
  }
  return index;
}

export function voteLandmarks(fa: ClipFeatures, fb: ClipFeatures): VoteResult {
  const index = buildHashIndex(fb);
  const ha = fa.fingerprint.hashes;
  const aa = fa.fingerprint.anchors;
  const rawVotes = new Map<number, number>();
  let totalPairs = 0;
  for (let i = 0; i < ha.length; i++) {
    const arr = index.get(ha[i]);
    if (!arr) continue;
    const fa0 = aa[i];
    for (let j = 0; j < arr.length; j++) {
      const k = arr[j] - fa0;
      rawVotes.set(k, (rawVotes.get(k) ?? 0) + 1);
      totalPairs++;
    }
  }
  // 按票数降序贪心聚簇（漂移使同一真实滞后在 ±~6 帧内散开）
  const sorted = [...rawVotes.entries()].sort((p, q) => q[1] - p[1]);
  interface Cluster { center: number; votes: number; sumK: number; weight: number }
  const clusters: Cluster[] = [];
  for (const [k, v] of sorted) {
    let c: Cluster | undefined;
    for (const cl of clusters) {
      if (Math.abs(cl.center - k) <= 6) { c = cl; break; }
    }
    if (c) {
      c.votes += v;
      c.sumK += k * v;
      c.weight += v;
      c.center = c.sumK / c.weight;
    } else {
      clusters.push({ center: k, votes: v, sumK: k * v, weight: v });
    }
    if (clusters.length >= 30) break;
  }
  clusters.sort((a, b) => b.votes - a.votes);
  const top: LandmarkVote[] = clusters.slice(0, 4).map((c) => ({ lag: Math.round(c.center), votes: c.votes }));
  return { top, totalPairs, bestVotes: top[0]?.votes ?? 0 };
}

/**
 * 统计给定仿射边 a->b 下，与映射位置一致的指纹匹配数（重叠区真重叠证据）。
 * 对 A 的每个哈希条目，要求 B 中同哈希锚点帧落在预测帧 ±tol 内。
 */
export function countConsistentSupport(
  fa: ClipFeatures,
  fbIndex: Map<number, number[]>,
  edge: { alpha: number; beta: number },
  tolFrames = 5,
): number {
  const dt = fa.hopSec;
  const ha = fa.fingerprint.hashes;
  const aa = fa.fingerprint.anchors;
  const alphaFrames = edge.alpha / dt;
  let support = 0;
  for (let i = 0; i < ha.length; i++) {
    const arr = fbIndex.get(ha[i]);
    if (!arr || arr.length === 0) continue;
    const fa0 = aa[i];
    const fbPred = alphaFrames + edge.beta * fa0;
    for (let j = 0; j < arr.length; j++) {
      if (Math.abs(arr[j] - fbPred) <= tolFrames) { support++; break; }
    }
  }
  return support;
}

export function landmarkSupportForEdge(
  fa: ClipFeatures,
  fb: ClipFeatures,
  edge: { alpha: number; beta: number },
  tolFrames = 5,
): number {
  return countConsistentSupport(fa, buildHashIndex(fb), edge, tolFrames);
}
