// 对齐 Web Worker：在后台线程运行与 Node 验证完全相同的 alignClips 核心，
// 通过进度消息驱动 UI；PCM 缓冲以 Transferable 移交，避免 6 小时素材的双倍内存拷贝。
import { alignClips } from '../core/align/index';
import type { AlignProgress, AlignResult, PcmClip } from '../core/types';

export interface WorkerRequest {
  type: 'align';
  clips: PcmClip[];
  transfer?: ArrayBuffer[];
}
export interface WorkerProgressMsg { type: 'progress'; p: AlignProgress }
export interface WorkerDoneMsg { type: 'done'; result: AlignResult }
export interface WorkerErrorMsg { type: 'error'; message: string }

const ctx = self as unknown as Worker;

ctx.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  if (req.type !== 'align') return;
  try {
    const result = await alignClips(req.clips, (p) => {
      (ctx as Worker).postMessage({ type: 'progress', p } satisfies WorkerProgressMsg);
    });
    (ctx as Worker).postMessage({ type: 'done', result } satisfies WorkerDoneMsg);
  } catch (e) {
    (ctx as Worker).postMessage({ type: 'error', message: e instanceof Error ? e.stack || e.message : String(e) } satisfies WorkerErrorMsg);
  }
};
