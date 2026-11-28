// 关系网求解：把成对匹配（边）拼成全局时间线。
// 每个素材 i 在全局时间线上的模型：t_global = offset_i + (1+rate_i) * t_local_i
//   offset_i：素材本地零点在全局时间线上的位置（秒）
//   rate_i  ：相对参考机的时钟漂移率（1 小时差 1~2 帧 ≈ 1e-4 量级）
// 每条边给出两个线性约束（锚点滞后 + 斜率），加权最小二乘求解；
// 边按匹配置信度加权。互不连通的素材作为孤立项单独列出，绝不硬塞进时间线。

import type { PairMatch } from './matching.js';

export interface ClipPlacement {
  clipId: string;
  /** 本地 0 时刻对应的全局时间（秒） */
  offset: number;
  /** 相对时钟漂移率 */
  rate: number;
  /** 所属连通分量 id（从 0 起）；孤立素材为 -1 */
  componentId: number;
  /** 求解不确定度（偏移标准差估计，秒） */
  offsetStd: number;
}

export interface EdgeResidual {
  aId: string;
  bId: string;
  /** 锚点滞后残差（秒） */
  lagResidual: number;
  /** 斜率残差（无量纲） */
  slopeResidual: number;
  confidence: number;
}

export interface SyncSolution {
  placements: Map<string, ClipPlacement>;
  /** 每个连通分量包含的 clipId（分量 0 为主分量，即素材数最多的） */
  components: string[][];
  /** 与任何素材都对不上的 clipId */
  isolated: string[];
  edgeResiduals: EdgeResidual[];
  /** 全局时间线覆盖范围（秒） */
  globalStart: number;
  globalEnd: number;
}

/** 高斯消元（部分选主元）解稠密线性方程组 Ax=b，A 会被破坏。 */
function gaussianSolve(A: Float64Array, n: number, b: Float64Array): Float64Array | null {
  for (let col = 0; col < n; col++) {
    let piv = col;
    let pivVal = Math.abs(A[col * n + col]);
    for (let row = col + 1; row < n; row++) {
      const v = Math.abs(A[row * n + col]);
      if (v > pivVal) {
        pivVal = v;
        piv = row;
      }
    }
    if (pivVal < 1e-14) return null; // 奇异矩阵
    if (piv !== col) {
      for (let k = 0; k < n; k++) {
        const tmp = A[col * n + k];
        A[col * n + k] = A[piv * n + k];
        A[piv * n + k] = tmp;
      }
      const tb = b[col];
      b[col] = b[piv];
      b[piv] = tb;
    }
    const pivInv = 1 / A[col * n + col];
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = A[row * n + col] * pivInv;
      if (factor === 0) continue;
      for (let k = col; k < n; k++) A[row * n + k] -= factor * A[col * n + k];
      b[row] -= factor * b[col];
    }
  }
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = b[i] / A[i * n + i];
  return x;
}

/** 连通分量（BFS）。 */
function findComponents(clipIds: string[], edges: PairMatch[]): Map<string, number> {
  const adj = new Map<string, string[]>();
  for (const id of clipIds) adj.set(id, []);
  for (const e of edges) {
    adj.get(e.aId)!.push(e.bId);
    adj.get(e.bId)!.push(e.aId);
  }
  const comp = new Map<string, number>();
  let cid = 0;
  for (const start of clipIds) {
    if (comp.has(start)) continue;
    const queue = [start];
    comp.set(start, cid);
    while (queue.length) {
      const cur = queue.shift()!;
      for (const nb of adj.get(cur)!) {
        if (!comp.has(nb)) {
          comp.set(nb, cid);
          queue.push(nb);
        }
      }
    }
    cid++;
  }
  return comp;
}

export function solveTimeline(
  clipIds: string[],
  allEdges: PairMatch[],
  durations: Map<string, number>,
): SyncSolution {
  const edges = allEdges.filter((e) => e.accepted);
  const compOf = findComponents(clipIds, edges);
  const compLists = new Map<number, string[]>();
  for (const id of clipIds) {
    const c = compOf.get(id)!;
    if (!compLists.has(c)) compLists.set(c, []);
    compLists.get(c)!.push(id);
  }
  const orderedComponents = [...compLists.values()].sort((x, y) => y.length - x.length);
  // 重新编号：最大的为主分量 0
  const remap = new Map<number, number>();
  orderedComponents.forEach((list, idx) => remap.set(compOf.get(list[0])!, idx));

  const placements = new Map<string, ClipPlacement>();
  const edgeResiduals: EdgeResidual[] = [];
  const isolated: string[] = [];

  for (const component of orderedComponents) {
    const componentId = remap.get(compOf.get(component[0])!)!;
    if (component.length === 1 || edges.filter((e) => component.includes(e.aId)).length === 0) {
      // 没有任何被接受边的素材：孤立，不参与求解
      for (const id of component) {
        isolated.push(id);
        placements.set(id, { clipId: id, offset: 0, rate: 0, componentId: -1, offsetStd: Infinity });
      }
      continue;
    }

    const idx = new Map<string, number>();
    component.forEach((id, i) => idx.set(id, i));
    const n = component.length;
    const refId = component[0];
    const refIdx = idx.get(refId)!;
    const compEdges = edges.filter((e) => component.includes(e.aId));

    // 时间中心化：取所有边锚点的中心作为 t0，改善数值条件
    let anchorSum = 0;
    for (const e of compEdges) anchorSum += e.anchorA;
    const t0 = compEdges.length ? anchorSum / compEdges.length : 0;

    // —— 阶段 1：仅用斜率约束 WLS 求各素材相对速率 rate_i（量纲统一为 1）——
    // 方程：rate_a - rate_b = slope，权重按置信度；参考机钉 rate_ref=0
    const R = new Float64Array(n * n);
    const rRhs = new Float64Array(n);
    for (const e of compEdges) {
      const ia = idx.get(e.aId)!;
      const ib = idx.get(e.bId)!;
      const w = e.confidence ** 4;
      const row: Array<[number, number]> = [[ia, 1], [ib, -1]];
      for (const [ci, vi] of row) {
        for (const [cj, vj] of row) R[ci * n + cj] += w * vi * vj;
        rRhs[ci] += w * vi * e.slope;
      }
    }
    R[refIdx * n + refIdx] += 1e10;
    const rateSol = gaussianSolve(R, n, rRhs);
    if (!rateSol) {
      for (const id of component) {
        isolated.push(id);
        placements.set(id, { clipId: id, offset: 0, rate: 0, componentId: -1, offsetStd: Infinity });
      }
      continue;
    }
    const rates = rateSol;

    // —— 阶段 2：速率固定，仅用锚点观测 WLS 求中心化截距 O_i（量纲统一为秒）——
    // 方程：O_b - O_a = (u_a - u_b) + ua*rate_a - ub*rate_b
    const O = new Float64Array(n * n);
    const oRhs = new Float64Array(n);
    let residualSumSq = 0;
    let residualCount = 0;
    for (const e of compEdges) {
      const ia = idx.get(e.aId)!;
      const ib = idx.get(e.bId)!;
      const w = e.confidence ** 4;
      const ua = e.anchorA - t0;
      const ub = e.anchorA - e.anchorLag - t0;
      const ra = rates[ia];
      const rb = rates[ib];
      const target = ua - ub + ua * ra - ub * rb;
      const row: Array<[number, number]> = [[ib, 1], [ia, -1]];
      for (const [ci, vi] of row) {
        for (const [cj, vj] of row) O[ci * n + cj] += w * vi * vj;
        oRhs[ci] += w * vi * target;
      }
      residualCount++;
    }
    O[refIdx * n + refIdx] += 1e10; // 参考机中心化截距钉 0
    const offSol = gaussianSolve(O, n, oRhs);
    if (!offSol) {
      for (const id of component) {
        isolated.push(id);
        placements.set(id, { clipId: id, offset: 0, rate: 0, componentId: -1, offsetStd: Infinity });
      }
      continue;
    }

    // 残差与不确定度
    for (const e of compEdges) {
      const ia = idx.get(e.aId)!;
      const ib = idx.get(e.bId)!;
      const ua = e.anchorA - t0;
      const ub = e.anchorA - e.anchorLag - t0;
      const lhs = offSol[ib] - offSol[ia] + ub * rates[ib] - ua * rates[ia];
      const lagResidual = lhs - (ua - ub);
      const slopeResidual = rates[ia] - rates[ib] - e.slope;
      residualSumSq += lagResidual * lagResidual;
      edgeResiduals.push({ aId: e.aId, bId: e.bId, lagResidual, slopeResidual, confidence: e.confidence });
    }
    const sigma2 = residualCount > 0 ? residualSumSq / residualCount : 0;

    // 中心化截距换回本地零点截距，再整体平移使参考机 offset=0
    const rawOffset = new Map<string, number>();
    for (const id of component) {
      const i = idx.get(id)!;
      rawOffset.set(id, offSol[i] - (1 + rates[i]) * t0);
    }
    const refOffset = rawOffset.get(refId)!;
    for (const id of component) {
      const i = idx.get(id)!;
      placements.set(id, {
        clipId: id,
        offset: rawOffset.get(id)! - refOffset,
        rate: rates[i],
        componentId,
        offsetStd: Math.sqrt(sigma2),
      });
    }
  }

  let globalStart = Infinity;
  let globalEnd = -Infinity;
  for (const [id, p] of placements) {
    if (p.componentId < 0) continue;
    const dur = durations.get(id) ?? 0;
    const start = p.offset;
    const end = p.offset + (1 + p.rate) * dur;
    if (start < globalStart) globalStart = start;
    if (end > globalEnd) globalEnd = end;
  }
  if (!Number.isFinite(globalStart)) {
    globalStart = 0;
    globalEnd = 0;
  }

  return { placements, components: orderedComponents, isolated, edgeResiduals, globalStart, globalEnd };
}

/** 时间映射所需的最小结构（offset + rate），ClipPlacement 与 PlacementView 都满足 */
export interface TimeMapping {
  offset: number;
  rate: number;
}

/** 素材本地时间 -> 全局时间。 */
export function localToGlobal(p: TimeMapping, localSeconds: number): number {
  return p.offset + (1 + p.rate) * localSeconds;
}

/** 全局时间 -> 素材本地时间（用于导出时取帧/取声）。 */
export function globalToLocal(p: TimeMapping, globalSeconds: number): number {
  return (globalSeconds - p.offset) / (1 + p.rate);
}
