// 素材入库：File 列表 -> ClipRow（解码 8k PCM、探测元数据/缩略图、识别 ground-truth 机位）
import { store, uid, type ClipRow } from './state';
import { decodeFileToFeaturePcm, probeMedia } from './audio-decode';
import type { GroundTruth } from '../core/types';
import { pickDatasetFiles } from './run-alignment';

const MEDIA_RE = /\.(wav|mp4|m4a|aac|mov|mkv|webm|mp3|flac|ogg)$/i;

export async function ingestFiles(fileList: File[] | FileList, onStatus?: (msg: string) => void): Promise<void> {
  const files = Array.from(fileList).filter((f) => MEDIA_RE.test(f.name));
  const { truthFile, media } = pickDatasetFiles(fileList);
  let truth: GroundTruth | null = store.get().truth;
  if (truthFile) {
    try {
      truth = JSON.parse(await truthFile.text()) as GroundTruth;
      store.set({ truth });
    } catch { /* 真值解析失败忽略 */ }
  }
  // 同茎名优先视频（mp4），跳过重复 wav
  const byStem = new Map<string, File>();
  for (const f of media.length ? media : files) {
    const stem = f.name.replace(/\.[^.]+$/, '');
    const prev = byStem.get(stem);
    const preferVideo = /\.(mp4|mov|mkv|webm|m4v)$/i.test(f.name);
    if (!prev || (preferVideo && !/\.(mp4|mov|mkv|webm|m4v)$/i.test(prev.name))) byStem.set(stem, f);
  }
  const chosen = Array.from(byStem.values()).sort((a, b) => a.name.localeCompare(b.name));

  // 真值映射：stem(seg_01) -> 机位
  const truthByStem = new Map<string, { cameraId: string; cameraLabel: string; truthId: string; network: boolean }>();
  if (truth) {
    for (const s of truth.segments) {
      truthByStem.set(s.id, { cameraId: s.cameraId, cameraLabel: s.cameraLabel, truthId: s.id, network: true });
      truthByStem.set(s.file.replace(/\.[^.]+$/, ''), { cameraId: s.cameraId, cameraLabel: s.cameraLabel, truthId: s.id, network: true });
    }
    for (const o of truth.orphans) {
      truthByStem.set(o.id, { cameraId: 'ORPHAN', cameraLabel: o.kind, truthId: o.id, network: false });
      truthByStem.set(o.file.replace(/\.[^.]+$/, ''), { cameraId: 'ORPHAN', cameraLabel: o.kind, truthId: o.id, network: false });
    }
  }

  const existing = new Set(store.get().clips.map((c) => c.name));
  let camSeq = store.get().clips.length;
  const newRows: ClipRow[] = [];
  for (let i = 0; i < chosen.length; i++) {
    const file = chosen[i];
    if (existing.has(file.name)) continue;
    const stem = file.name.replace(/\.[^.]+$/, '');
    const t = truthByStem.get(stem);
    camSeq += 1;
    const isVideoFile = /\.(mp4|mov|mkv|webm|m4v)$/i.test(file.name) || file.type.startsWith('video/');
    const row: ClipRow = {
      id: t?.truthId ?? uid('clip'),
      name: file.name,
      file,
      objectUrl: URL.createObjectURL(file),
      sampleRate: 8000,
      durationSec: 0,
      cameraGroup: t?.cameraId ?? `机位 ${camSeq}`,
      cameraLabel: t?.cameraLabel ?? file.name,
      kind: isVideoFile ? 'video' : 'audio',
      decodeState: 'decoding',
      truthId: t?.truthId,
    };
    newRows.push(row);
    store.set({ clips: [...store.get().clips, row] });
    onStatus?.(`解码 ${file.name}（${i + 1}/${chosen.length}）…`);
    try {
      const [pcm, meta] = await Promise.all([
        decodeFileToFeaturePcm(file),
        probeMedia(file, row.objectUrl!).catch(() => ({ durationSec: 0 })),
      ]);
      store.updateClip(row.id, {
        pcm: pcm.samples,
        sampleRate: pcm.sampleRate,
        durationSec: meta.durationSec || pcm.durationSec,
        width: (meta as { width?: number }).width,
        height: (meta as { height?: number }).height,
        thumbUrl: (meta as { thumbUrl?: string }).thumbUrl,
        decodeState: 'ready',
      });
    } catch (e) {
      store.updateClip(row.id, { decodeState: 'error', error: e instanceof Error ? e.message : String(e) });
    }
  }
  onStatus?.(`入库完成：${newRows.length} 段`);
}

/** 把浏览器内置演示 PCM 转为 ClipRow 并入队 */
export async function ingestDemo(): Promise<void> {
  const { generateBrowserDemo } = await import('../core/synth/browser-demo');
  const demo = await generateBrowserDemo((m) => store.set({ notice: m }));
  const rows: ClipRow[] = demo.map((d) => ({
    id: d.id,
    name: d.name,
    pcm: d.samples,
    sampleRate: d.sampleRate,
    durationSec: d.durationSec,
    cameraGroup: d.cameraGroup,
    cameraLabel: d.cameraLabel,
    kind: 'demo',
    decodeState: 'ready',
  }));
  store.set({ clips: rows, truth: null, notice: `已生成内置演示素材 ${rows.length} 段（含重启/10秒短段/孤儿）` });
}
