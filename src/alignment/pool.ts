// Worker 池：把所有配对任务分派给固定数量的对齐 Worker，收集结果并汇报进度。
import type { PairMatch } from '../core/matching.js';
import type { AlignmentInput } from './orchestrate.js';
import type { WorkerRequest, WorkerResponse } from './align.worker.js';

export interface PairJob {
  a: AlignmentInput;
  b: AlignmentInput;
}

export interface PoolProgress {
  done: number;
  total: number;
}

export class AlignmentPool {
  private workers: Worker[] = [];
  private queue: Array<{ job: PairJob; jobId: number }> = [];
  private pending = new Map<number, (edge: PairMatch) => void>();
  private nextJobId = 0;
  private onProgress?: (p: PoolProgress) => void;
  private doneCount = 0;
  private totalCount = 0;

  constructor(size = Math.max(2, (globalThis.navigator?.hardwareConcurrency ?? 4) - 1)) {
    for (let i = 0; i < size; i++) {
      const worker = new Worker(new URL('./align.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
        const { jobId, edge } = ev.data;
        const resolve = this.pending.get(jobId);
        this.pending.delete(jobId);
        this.doneCount++;
        this.onProgress?.({ done: this.doneCount, total: this.totalCount });
        resolve?.(edge);
        this.dispatchNext(worker);
      };
      this.workers.push(worker);
    }
  }

  setProgressHandler(fn: (p: PoolProgress) => void): void {
    this.onProgress = fn;
  }

  private dispatchNext(worker: Worker): void {
    const item = this.queue.shift();
    if (!item) return;
    const req: WorkerRequest = { type: 'pair', jobId: item.jobId, a: item.job.a, b: item.job.b };
    // 转移波形缓冲（特征频谱图保留在主线程复用，这里波形是每对独占的切片则转移；
    // 为安全起见用结构化克隆，8kHz 波形量级可接受）
    worker.postMessage(req);
  }

  /** 跑完全部配对，返回与输入同序的边数组。 */
  async run(jobs: PairJob[]): Promise<PairMatch[]> {
    this.totalCount = jobs.length;
    this.doneCount = 0;
    const results = new Array<PairMatch | null>(jobs.length);
    const promises = jobs.map((job, index) => {
      const jobId = this.nextJobId++;
      return new Promise<PairMatch>((resolve) => {
        this.pending.set(jobId, (edge) => {
          results[index] = edge;
          resolve(edge);
        });
        this.queue.push({ job, jobId });
      });
    });
    // 初始分派：每个 worker 一个任务
    for (let i = 0; i < this.workers.length && this.queue.length > 0; i++) {
      this.dispatchNext(this.workers[i]);
    }
    await Promise.all(promises);
    return results as PairMatch[];
  }

  dispose(): void {
    for (const w of this.workers) w.terminate();
    this.workers = [];
  }
}
