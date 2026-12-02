/** 纯两两配对记分：对所有真值重叠对运行 alignPairHypotheses，
 *  报告 hyps[0] 误差、列表内最优假设误差及其排名、指纹支持数（不经过图调和）。 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readWav } from './wav-io';
import { extractFeatures } from '../src/core/audio/features';
import { alignPairHypotheses } from '../src/core/align/pairwise';
import type { GroundTruth, GroundTruthSegment, ClipFeatures } from '../src/core/types';

const dir = resolve('dataset/winter-fishing');
const gt: GroundTruth = JSON.parse(readFileSync(resolve(dir, 'ground-truth.json'), 'utf8'));

const feats = new Map<string, ClipFeatures>();
for (const s of gt.segments) {
  const w = readWav(resolve(dir, 'clips', s.file));
  feats.set(s.id, extractFeatures({ id: s.id, name: s.file, samples: w.samples, sampleRate: w.sampleRate }));
}

function errOf(h: { alpha: number; beta: number }, si: GroundTruthSegment, sj: GroundTruthSegment, wLo: number, wHi: number): number {
  const betaT = si.rate / sj.rate;
  const mLo = (wLo - si.worldStart) / si.rate;
  const mHi = (wHi - si.worldStart) / si.rate;
  let maxE = 0;
  for (let k = 0; k < 41; k++) {
    const m = mLo + ((mHi - mLo) * k) / 40;
    const mJT = (si.worldStart - sj.worldStart) / sj.rate + betaT * m;
    maxE = Math.max(maxE, Math.abs(h.alpha + h.beta * m - mJT));
  }
  return maxE * 1000;
}

let top0Pass = 0, bestInListPass = 0, total = 0;
const rows: string[] = [];
for (let i = 0; i < gt.segments.length; i++) {
  for (let j = i + 1; j < gt.segments.length; j++) {
    const si = gt.segments[i], sj = gt.segments[j];
    const wLo = Math.max(si.worldStart, sj.worldStart);
    const wHi = Math.min(si.worldEnd, sj.worldEnd);
    if (wHi <= wLo) continue;
    total++;
    // 注意：alignPairHypotheses(fa=si, fb=sj) 方向 si->sj
    const hyps = alignPairHypotheses(feats.get(si.id)!, feats.get(sj.id)!);
    if (hyps.length === 0) { rows.push(`${si.id}->${sj.id} 无候选`); continue; }
    const e0 = errOf(hyps[0], si, sj, wLo, wHi);
    let bestIdx = -1, bestErr = Infinity;
    hyps.forEach((h, idx) => { const e = errOf(h, si, sj, wLo, wHi); if (e < bestErr) { bestErr = e; bestIdx = idx; } });
    const pass0 = e0 <= 33.3;
    const passBest = bestErr <= 33.3;
    if (pass0) top0Pass++;
    if (passBest) bestInListPass++;
    const mark = pass0 ? '✓' : '✗';
    rows.push(
      `${mark} ${si.id}->${sj.id} ov=${(wHi - wLo).toString().padStart(5)}s top0=${e0.toFixed(1)}ms lm=${hyps[0].landmarkSupport ?? '-'} rank0=${(hyps[0].rank ?? 0).toFixed(2)} | ` +
      `listBest=#${bestIdx} ${bestErr.toFixed(1)}ms (${hyps.length} hyps)${!pass0 ? `  [top候选 α=${hyps[0].alpha.toFixed(0)} β=${hyps[0].beta.toFixed(6)}]` : ''}`,
    );
  }
}
console.log(rows.join('\n'));
console.log(`\nhyps[0] ≤1帧: ${top0Pass}/${total}; 列表内含真解 ≤1帧: ${bestInListPass}/${total}`);
