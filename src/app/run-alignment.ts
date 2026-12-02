// 对齐运行器：创建 Worker、移交 PCM、回传进度与结果
import type { AlignProgress, AlignResult, PcmClip } from '../core/types';
import type { ClipRow } from './state';
import WorkerCtor from '../workers/align.worker?worker';
import type { WorkerDoneMsg, WorkerErrorMsg, WorkerProgressMsg } from '../workers/align.worker';

export function runAlignment(
  rows: ClipRow[],
  onProgress: (p: AlignProgress) => void,
): Promise<AlignResult> {
  return new Promise((resolve, reject) => {
    const worker = new WorkerCtor();
    // 结构化克隆把 PCM 复制进 Worker：主线程保留 row.pcm，使“重新对齐”可直接重跑
    // （6 小时 8kHz PCM 约 700MB，克隆开销秒级，可接受；本地工具无上传）。
    const clips: PcmClip[] = rows.map((r) => ({
      id: r.id,
      name: r.name,
      samples: r.pcm ?? new Float32Array(0),
      sampleRate: r.sampleRate || 8000,
      cameraId: r.cameraGroup,
      durationSec: r.durationSec,
      network: true,
    }));

    worker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as WorkerProgressMsg | WorkerDoneMsg | WorkerErrorMsg;
      if (msg.type === 'progress') onProgress(msg.p);
      else if (msg.type === 'done') { worker.terminate(); resolve(msg.result); }
      else if (msg.type === 'error') { worker.terminate(); reject(new Error(msg.message)); }
    };
    worker.onerror = (e) => { worker.terminate(); reject(new Error(e.message || 'Worker 运行失败')); };
    worker.postMessage({ type: 'align', clips });
  });
}

/** 从文件夹选择结果中找出 ground-truth.json 与 clips 媒体文件 */
export interface DatasetFiles {
  truthFile?: File;
  media: File[];
}
export function pickDatasetFiles(files: FileList | File[]): DatasetFiles {
  const arr = Array.from(files);
  const truthFile = arr.find((f) => f.name === 'ground-truth.json');
  const media = arr.filter((f) => /\.(wav|mp4|m4a|aac|mov|mkv|webm)$/i.test(f.name) && !f.name.includes('ground-truth'));
  return { truthFile, media };
}
