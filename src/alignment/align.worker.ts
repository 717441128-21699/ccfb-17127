// 对齐 Worker：接收一对素材的特征与波形，返回 PairMatch 结果。
// 特征/波形通过 Transferable 转移，避免大数组结构化克隆的开销。
import { alignOnePair, type AlignmentInput } from '../alignment/orchestrate.js';
import type { PairMatch } from '../core/matching.js';

export interface WorkerRequest {
  type: 'pair';
  jobId: number;
  a: AlignmentInput;
  b: AlignmentInput;
}
export interface WorkerResponse {
  type: 'result';
  jobId: number;
  edge: PairMatch;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (msg.type !== 'pair') return;
  const edge = alignOnePair(msg.a, msg.b);
  const res: WorkerResponse = { type: 'result', jobId: msg.jobId, edge };
  ctx.postMessage(res);
};
