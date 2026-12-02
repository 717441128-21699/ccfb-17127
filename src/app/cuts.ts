// 由对齐结果 + 素材行生成会话切换点（热闹度建议 → 映射机位组）
import { store, uid, type CutPoint, type ClipRow } from './state';
import { suggestCuts } from '../core/edit/excitement';
import type { AlignResult } from '../core/types';

export function generateCutsFromResult(result: AlignResult, rows: ClipRow[], maxCuts = 16): CutPoint[] {
  const sug = suggestCuts(result, { maxCuts, minGapSec: 3 });
  const groupOf = new Map(rows.map((r) => [r.id, r.cameraGroup]));
  const groups = [...new Set(rows.map((r) => r.cameraGroup))];
  return sug.map((c) => ({
    id: uid('cut'),
    time: c.time,
    cameraGroup: (c.clipId && groupOf.get(c.clipId)) || groups[0] || '',
    clipId: c.clipId ?? undefined,
    score: c.score,
    auto: true,
  }));
}

/** 若当前没有切换点则生成建议并写入 store，返回最终 cuts */
export function ensureCuts(): CutPoint[] {
  const s = store.get();
  if (s.cuts.length > 0) return s.cuts;
  if (!s.result) return [];
  const cuts = generateCutsFromResult(s.result, s.clips);
  store.set({ cuts });
  return cuts;
}
