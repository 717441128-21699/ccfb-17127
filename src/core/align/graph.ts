// 关系网求解（稳定版）：
// 1) 用高权重边构造 Prim 生成树并沿树传播仿射，得到无需求解大型方程组的初始放置；
// 2) 按初始放置计算每条边的一致性残差，剔除节奏别名/幻影边（残差远超帧级）；
// 3) 对共识边做加权最小二乘全局精解（rate/origin 线性约束 + 根量纲固定）；
// 4) 再按 LS 解残差过滤、重解两轮；最后由存活边重建分量，确定主时间线与未匹配素材。

import type { DeviceGroup, PairEdge, Placement, ClipFeatures } from '../types';

export interface GraphResult {
  placements: Record<string, Placement>;
  components: { id: string; clipIds: string[] }[];
  droppedEdges: PairEdge[];
  mainComponentId: string;
  unmatched: string[];
  consistentKeys: Set<string>;
}

export function edgeKey(e: PairEdge): string { return `${e.aId}->${e.bId}`; }

function gaussianSolve(A: Float64Array, b: Float64Array, n: number): Float64Array {
  const M = new Float64Array(n * (n + 1));
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) M[r * (n + 1) + c] = A[r * n + c];
    M[r * (n + 1) + n] = b[r];
  }
  for (let col = 0; col < n; col++) {
    let piv = col;
    let best = Math.abs(M[col * (n + 1) + col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r * (n + 1) + col]);
      if (v > best) { best = v; piv = r; }
    }
    if (best < 1e-11) continue;
    if (piv !== col) {
      for (let c = col; c <= n; c++) {
        const tmp = M[col * (n + 1) + c];
        M[col * (n + 1) + c] = M[piv * (n + 1) + c];
        M[piv * (n + 1) + c] = tmp;
      }
    }
    const diag = M[col * (n + 1) + col];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r * (n + 1) + col] / diag;
      if (Math.abs(factor) < 1e-14) continue;
      for (let c = col; c <= n; c++) M[r * (n + 1) + c] -= factor * M[col * (n + 1) + c];
    }
  }
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const diag = M[i * (n + 1) + i];
    x[i] = Math.abs(diag) > 1e-11 ? M[i * (n + 1) + n] / diag : 0;
  }
  return x;
}

function edgeWeight(e: PairEdge): number {
  const rank = e.rank ?? e.confidence;
  return Math.max(0.05, rank) * (1 + Math.log10(1 + e.overlapSec / 10));
}

/** 边仿射与放置隐含仿射在多个媒体时间点上的最大不一致（秒） */
export function edgeResidual(e: PairEdge, p: Record<string, Placement>, featById: Map<string, ClipFeatures>): number {
  const pa = p[e.aId];
  const pb = p[e.bId];
  if (!pa || !pb) return Infinity;
  const aHat = (pa.origin - pb.origin) / pb.rate;
  const bHat = pa.rate / pb.rate;
  const durA = featById.get(e.aId)?.durationSec ?? 1;
  let maxRes = 0;
  for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
    const m = durA * frac;
    maxRes = Math.max(maxRes, Math.abs(e.alpha + e.beta * m - (aHat + bHat * m)));
  }
  return maxRes;
}

/** 加权 LS 求解分量放置（root 固定 origin=0,rate=1） */
function solveLs(
  nodeIds: string[], edges: PairEdge[], featById: Map<string, ClipFeatures>,
  rootId: string, compId: string,
): Record<string, Placement> {
  const idx = new Map<string, number>();
  nodeIds.forEach((id, k) => idx.set(id, k));
  const n = nodeIds.length;
  const nv = 2 * n;
  const H = new Float64Array(nv * nv);
  const g = new Float64Array(nv);
  const addRow = (coeffs: [number, number][], rhs: number, w: number) => {
    for (let i = 0; i < coeffs.length; i++) {
      const [vi, ci] = coeffs[i];
      g[vi] += w * ci * rhs;
      for (let j = 0; j < coeffs.length; j++) {
        const [vj, cj] = coeffs[j];
        H[vi * nv + vj] += w * ci * cj;
      }
    }
  };
  for (const e of edges) {
    const ia = idx.get(e.aId);
    const ib = idx.get(e.bId);
    if (ia === undefined || ib === undefined) continue;
    const w = edgeWeight(e);
    const oa = 2 * ia, ra = 2 * ia + 1;
    const ob = 2 * ib, rb = 2 * ib + 1;
    addRow([[ra, 1], [rb, -e.beta]], 0, w);
    addRow([[oa, 1], [ob, -1], [rb, -e.alpha]], 0, w);
  }
  const rootK = idx.get(rootId)!;
  addRow([[2 * rootK, 1]], 0, 1e6);
  addRow([[2 * rootK + 1, 1]], 1, 1e6);
  const x = gaussianSolve(H, g, nv);
  const out: Record<string, Placement> = {};
  for (let k = 0; k < n; k++) {
    const id = nodeIds[k];
    const origin = x[2 * k];
    const rate = x[2 * k + 1];
    const dur = featById.get(id)?.durationSec ?? 0;
    out[id] = {
      clipId: id, origin, rate,
      startGlobal: origin, endGlobal: origin + rate * dur,
      driftPpm: (rate - 1) * 1e6, component: compId,
    };
  }
  return out;
}

/** 沿生成树传播仿射，得到初始放置 */
function treeInit(
  compIds: string[], edges: PairEdge[], root: string,
): Record<string, Placement> {
  const adj = new Map<string, { e: PairEdge; other: string }[]>();
  for (const id of compIds) adj.set(id, []);
  for (const e of edges) {
    adj.get(e.aId)?.push({ e, other: e.bId });
    adj.get(e.bId)?.push({ e, other: e.aId });
  }
  const p: Record<string, Placement> = {
    [root]: { clipId: root, origin: 0, rate: 1, startGlobal: 0, endGlobal: 0, driftPpm: 0, component: '' },
  };
  const done = new Set([root]);
  // Prim 式：每次选已放置集合到未放置节点的最高权边
  while (done.size < compIds.length) {
    let best: { e: PairEdge; from: string; to: string; w: number } | null = null;
    for (const from of done) {
      for (const { e, other } of adj.get(from) ?? []) {
        if (done.has(other)) continue;
        const w = edgeWeight(e);
        if (!best || w > best.w) best = { e, from, to: other, w };
      }
    }
    if (!best) break; // 图不连通
    const { e, from, to } = best;
    const pf = p[from];
    let oTo: number, rTo: number;
    if (e.aId === from && e.bId === to) {
      // e: from(a) -> to(b): m_to = α + β m_from
      rTo = pf.rate / e.beta;
      oTo = pf.origin - (pf.rate * e.alpha) / e.beta;
    } else {
      // e 存的是 to(a) -> from(b)：m_from = α + β m_to，已知 from=b
      // r_from = r_to * β ; o_from = o_to + r_to * α  => 反解 to
      rTo = pf.rate * e.beta;
      oTo = pf.origin + pf.rate * e.alpha;
    }
    p[to] = { clipId: to, origin: oTo, rate: rTo, startGlobal: oTo, endGlobal: 0, driftPpm: (rTo - 1) * 1e6, component: '' };
    done.add(to);
  }
  return p;
}

function componentsOf(clipIds: string[], edges: PairEdge[]): { id: string; clipIds: string[] }[] {
  const adj = new Map<string, string[]>();
  for (const id of clipIds) adj.set(id, []);
  for (const e of edges) {
    adj.get(e.aId)?.push(e.bId);
    adj.get(e.bId)?.push(e.aId);
  }
  const seen = new Set<string>();
  const comps: { id: string; clipIds: string[] }[] = [];
  for (const id of clipIds) {
    if (seen.has(id)) continue;
    const comp: string[] = [];
    const stack = [id];
    seen.add(id);
    while (stack.length) {
      const cur = stack.pop()!;
      comp.push(cur);
      for (const nb of adj.get(cur) ?? []) if (!seen.has(nb)) { seen.add(nb); stack.push(nb); }
    }
    comp.sort();
    comps.push({ id: `comp-${comps.length + 1}`, clipIds: comp });
  }
  return comps;
}

export function solveGraph(
  clipIds: string[],
  edges: PairEdge[],
  featById: Map<string, ClipFeatures>,
): GraphResult {
  const accepted = edges.filter((e) => e.accepted);
  const comps0 = componentsOf(clipIds, accepted);
  let mainIdx = 0;
  comps0.forEach((c, i) => { if (c.clipIds.length > comps0[mainIdx].clipIds.length) mainIdx = i; });

  const placements: Record<string, Placement> = {};
  const droppedEdges: PairEdge[] = [];
  const consistentKeys = new Set<string>();
  const finalConsistent: PairEdge[] = [];

  for (let ci = 0; ci < comps0.length; ci++) {
    const comp = comps0[ci];
    const compId = comp.id;
    const compEdges = accepted.filter((e) => comp.clipIds.includes(e.aId) && comp.clipIds.includes(e.bId));

    if (comp.clipIds.length === 1 || compEdges.length === 0) {
      const id = comp.clipIds[0];
      const dur = featById.get(id)?.durationSec ?? 0;
      placements[id] = { clipId: id, origin: 0, rate: 1, startGlobal: 0, endGlobal: dur, driftPpm: 0, component: compId };
      continue;
    }

    // 根：加权度 + 时长
    const degW = new Map<string, number>();
    for (const e of compEdges) {
      const w = edgeWeight(e);
      degW.set(e.aId, (degW.get(e.aId) ?? 0) + w);
      degW.set(e.bId, (degW.get(e.bId) ?? 0) + w);
    }
    let root = comp.clipIds[0];
    let rootBest = -1;
    for (const id of comp.clipIds) {
      const score = (degW.get(id) ?? 0) + (featById.get(id)?.durationSec ?? 0) / 3600;
      if (score > rootBest) { rootBest = score; root = id; }
    }

    // 树初始化
    let p = treeInit(comp.clipIds, compEdges, root);
    // 第一轮：按树残差过滤共识边
    let consensus = compEdges.filter((e) => edgeResidual(e, p, featById) <= 0.10);
    if (consensus.length < comp.clipIds.length - 1) consensus = compEdges; // 过滤过度则全用
    p = solveLs(comp.clipIds, consensus, featById, root, compId);

    // 迭代 LS + 残差剔边
    let alive = consensus;
    for (let iter = 0; iter < 3; iter++) {
      const bad = alive.filter((e) => edgeResidual(e, p, featById) > 0.08);
      if (bad.length === 0) break;
      const badKeys = new Set(bad.map(edgeKey));
      for (const b of bad) {
        b.droppedReason = `全局一致性残差 ${edgeResidual(b, p, featById).toFixed(3)}s 超限，未纳入时间线求解`;
        droppedEdges.push(b);
      }
      alive = alive.filter((e) => !badKeys.has(edgeKey(e)));
      if (alive.length < comp.clipIds.length - 1) break;
      p = solveLs(comp.clipIds, alive, featById, root, compId);
    }
    // 最终残差标记
    for (const e of alive) {
      const r = edgeResidual(e, p, featById);
      if (r <= 0.08) { consistentKeys.add(edgeKey(e)); finalConsistent.push(e); }
      else {
        e.droppedReason = `全局一致性残差 ${r.toFixed(3)}s 超限，未纳入时间线求解`;
        droppedEdges.push(e);
      }
    }
    for (const id of comp.clipIds) if (p[id]) placements[id] = p[id];
  }

  // 用最终共识边重建分量
  const finalComps = componentsOf(clipIds, finalConsistent);
  let fMain = 0;
  finalComps.forEach((c, i) => { if (c.clipIds.length > finalComps[fMain].clipIds.length) fMain = i; });
  const mainComp = finalComps[fMain];
  const mainIds = new Set(mainComp.clipIds);
  const unmatched = clipIds.filter((id) => !mainIds.has(id));

  return {
    placements,
    components: finalComps,
    droppedEdges,
    mainComponentId: mainComp.id,
    unmatched,
    consistentKeys,
  };
}

/** 设备/机位音色聚类：对设备轮廓做凝聚式层次聚类（平均链接 + 余弦相似度阈值） */
export function clusterDevices(features: ClipFeatures[], threshold = 0.80): DeviceGroup[] {
  const n = features.length;
  const sim = (p: Float32Array, q: Float32Array): number => {
    let dot = 0, sp = 0, sq = 0;
    for (let i = 0; i < p.length; i++) { dot += p[i] * q[i]; sp += p[i] * p[i]; sq += q[i] * q[i]; }
    return dot / (Math.sqrt(sp) * Math.sqrt(sq) + 1e-12);
  };
  let clusters: number[][] = features.map((_, i) => [i]);
  const profileOf = (members: number[]): Float32Array => {
    const acc = new Float32Array(features[0].deviceProfile.length);
    for (const m of members) for (let b = 0; b < acc.length; b++) acc[b] += features[m].deviceProfile[b];
    for (let b = 0; b < acc.length; b++) acc[b] /= members.length;
    return acc;
  };
  while (clusters.length > 1) {
    let bestI = -1, bestJ = -1, bestSim = threshold;
    for (let i = 0; i < clusters.length; i++) {
      const pi = profileOf(clusters[i]);
      for (let j = i + 1; j < clusters.length; j++) {
        const pj = profileOf(clusters[j]);
        const s = sim(pi, pj);
        if (s > bestSim) { bestSim = s; bestI = i; bestJ = j; }
      }
    }
    if (bestI < 0) break;
    clusters[bestI] = [...clusters[bestI], ...clusters[bestJ]];
    clusters.splice(bestJ, 1);
  }
  return clusters.map((members, gi) => ({
    groupId: `DEV-${String(gi + 1).padStart(2, '0')}`,
    label: `机位 ${gi + 1}`,
    clipIds: members.map((m) => features[m].id),
    profile: profileOf(members),
  }));
}
