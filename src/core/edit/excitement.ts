// 多机位热闹度分析与切换点建议：
// 把每段的起音包络峰值按对齐放置映射到主时间轴，合成全局“热闹度”曲线
// （锣鼓/号子/欢呼越密越强），在局部峰值处给出建议切换点，并为每个时刻选择
// 画面/声音最热闹的机位。剪辑师可在时间线手动增删改。

import type { AlignResult } from '../types';

/** 建议切换点（核心层数据结构；页面可映射为会话 CutPoint） */
export interface CutSuggestion {
  id: string;
  time: number;
  /** 建议来源片段 id（页面据此映射机位组） */
  clipId: string | null;
  score: number;
  auto: boolean;
}

export interface ExcitementCurve {
  binSec: number;
  bins: Float32Array; // 归一化 0..1
  /** 每个 bin 最热闹的机位组 */
  bestGroup: string[];
  /** 每个 bin 最热闹的片段 id */
  bestClip: (string | null)[];
}

export function buildExcitement(result: AlignResult, binSec = 0.5): ExcitementCurve {
  const { placements, waves } = result;
  let minT = Infinity, maxT = -Infinity;
  for (const id of Object.keys(placements)) {
    const p = placements[id];
    if (!p) continue;
    minT = Math.min(minT, p.startGlobal, p.origin);
    maxT = Math.max(maxT, p.endGlobal);
  }
  if (!Number.isFinite(minT)) {
    return { binSec, bins: new Float32Array(1), bestGroup: [''], bestClip: [null] };
  }
  const span = Math.max(1, maxT - minT);
  const nBins = Math.ceil(span / binSec) + 1;
  const bins = new Float32Array(nBins);
  const bestVal = new Float32Array(nBins);
  const bestGroup: string[] = new Array(nBins).fill('');
  const bestClip: (string | null)[] = new Array(nBins).fill(null);

  for (const [clipId, wave] of Object.entries(waves ?? {})) {
    // 未匹配孤儿不参与热闹度/切换建议（它们不在主时间线）
    if (result.unmatched.includes(clipId)) continue;
    const p = placements[clipId];
    if (!p || !wave || wave.length === 0) continue;
    const dur = p.endGlobal - p.origin; // rate*mediaDur
    for (let b = 0; b < wave.length; b++) {
      // 该波桶对应的媒体时间 -> 全局时间
      const mediaT = (b / (wave.length - 1)) * (dur / p.rate);
      const gT = p.origin + p.rate * mediaT;
      const bi = Math.floor((gT - minT) / binSec);
      if (bi < 0 || bi >= nBins) continue;
      const v = wave[b];
      bins[bi] += v; // 多机位同刻叠加（热闹度）
      if (v > bestVal[bi]) { bestVal[bi] = v; bestGroup[bi] = clipId; bestClip[bi] = clipId; }
    }
  }
  // 归一化 + 轻度平滑
  let mx = 1e-6;
  for (let i = 0; i < nBins; i++) mx = Math.max(mx, bins[i]);
  for (let i = 0; i < nBins; i++) bins[i] /= mx;
  const smoothed = new Float32Array(nBins);
  for (let i = 0; i < nBins; i++) {
    let s = 0, c = 0;
    for (let d = -2; d <= 2; d++) { const j = i + d; if (j >= 0 && j < nBins) { s += bins[j]; c++; } }
    smoothed[i] = s / c;
  }
  return { binSec, bins: smoothed, bestGroup, bestClip };
}

/** 依据热闹度曲线生成建议切换点（局部峰 + 最小间隔 + 数量上限） */
export function suggestCuts(result: AlignResult, opts: { maxCuts?: number; minGapSec?: number; threshold?: number } = {}): CutSuggestion[] {
  const maxCuts = opts.maxCuts ?? 14;
  const minGap = opts.minGapSec ?? 4;
  const threshold = opts.threshold ?? 0.32;
  const curve = buildExcitement(result);
  const { bins, binSec, bestClip } = curve;
  const minT = timelineMin(result);
  const peaks: { time: number; score: number; clipId: string | null }[] = [];
  for (let i = 2; i < bins.length - 2; i++) {
    if (bins[i] < threshold) continue;
    if (bins[i] >= bins[i - 1] && bins[i] >= bins[i + 1] && bins[i] >= bins[i - 2] && bins[i] >= bins[i + 2]) {
      peaks.push({ time: minT + i * binSec, score: bins[i], clipId: bestClip[i] });
    }
  }
  peaks.sort((a, b) => b.score - a.score);
  const chosen: CutSuggestion[] = [];
  for (const pk of peaks) {
    if (chosen.some((c) => Math.abs(c.time - pk.time) < minGap)) continue;
    chosen.push({
      id: `cut_${Math.round(pk.time * 1000)}`,
      time: pk.time,
      clipId: pk.clipId,
      score: pk.score,
      auto: true,
    });
    if (chosen.length >= maxCuts) break;
  }
  chosen.sort((a, b) => a.time - b.time);
  return chosen;
}

export function timelineMin(result: AlignResult): number {
  let m = Infinity;
  for (const p of Object.values(result.placements)) if (p) m = Math.min(m, p.startGlobal);
  return Number.isFinite(m) ? m : 0;
}

export function timelineMax(result: AlignResult): number {
  let m = -Infinity;
  for (const p of Object.values(result.placements)) if (p) m = Math.max(m, p.endGlobal);
  return Number.isFinite(m) ? m : 0;
}
