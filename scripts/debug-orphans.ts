import { resolve } from 'node:path';
import { readWav } from './wav-io';
import { extractFeatures } from '../src/core/audio/features';
import { alignPairHypotheses } from '../src/core/align/pairwise';
import type { ClipFeatures } from '../src/core/types';

const dir = resolve('dataset/winter-fishing/clips');
const ids = ['seg_01','seg_02','seg_03','seg_04','seg_05','seg_06','seg_07','seg_08','seg_09','seg_10',
  'seg_11','seg_12','seg_13','seg_14','seg_15','seg_16','seg_17','seg_18','seg_19','seg_20',
  'orphan_office','orphan_road'];
const feats = new Map<string, ClipFeatures>();
for (const id of ids) {
  const w = readWav(resolve(dir, `${id}.wav`));
  feats.set(id, extractFeatures({ id, name: id, samples: w.samples, sampleRate: w.sampleRate }));
}
for (const orphan of ['orphan_office', 'orphan_road']) {
  console.log(`\n=== ${orphan} 与各网络段的最佳候选 ===`);
  const rows: { other: string; ncc: number; lm: number; rank: number; ov: number; chunks: number; acc: boolean }[] = [];
  for (const net of ids.slice(0, 20)) {
    const hyps = alignPairHypotheses(feats.get(orphan)!, feats.get(net)!);
    const h = hyps[0];
    if (h) rows.push({ other: net, ncc: h.medianChunkNcc, lm: h.landmarkSupport ?? -1, rank: h.rank ?? 0, ov: h.overlapSec, chunks: h.chunks, acc: h.accepted });
  }
  rows.sort((a, b) => b.ncc - a.ncc);
  for (const r of rows.slice(0, 10)) {
    console.log(`  vs ${r.other}: ncc=${r.ncc.toFixed(3)} lm=${String(r.lm).padStart(5)} rank=${r.rank.toFixed(3)} ov=${r.ov.toFixed(0)}s chunks=${r.chunks} accepted=${r.acc}`);
  }
}
// 对照：几个已知真对的指标
console.log('\n=== 真对对照 ===');
for (const [a, b] of [['seg_02','seg_04'], ['seg_09','seg_11'], ['seg_03','seg_19'], ['seg_08','seg_19'], ['seg_13','seg_17']]) {
  const h = alignPairHypotheses(feats.get(a)!, feats.get(b)!)[0];
  console.log(`  ${a}->${b}: ncc=${h.medianChunkNcc.toFixed(3)} lm=${h.landmarkSupport ?? -1} rank=${(h.rank??0).toFixed(3)} ov=${h.overlapSec.toFixed(0)} accepted=${h.accepted}`);
}
