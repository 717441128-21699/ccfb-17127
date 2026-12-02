import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readWav } from './wav-io';
import { extractFeatures } from '../src/core/audio/features';
import { clusterDevices } from '../src/core/align/graph';
import type { GroundTruth, ClipFeatures } from '../src/core/types';

const dir = resolve('dataset/winter-fishing');
const gt: GroundTruth = JSON.parse(readFileSync(resolve(dir, 'ground-truth.json'), 'utf8'));
const camOf = new Map(gt.segments.map((s) => [s.id, s.cameraId]));
const allIds = [...gt.segments.map((s) => s.id), ...gt.orphans.map((o) => o.id)];
const feats: ClipFeatures[] = [];
for (const id of allIds) {
  const w = readWav(resolve(dir, 'clips', `${id}.wav`));
  feats.push(extractFeatures({ id, name: id, samples: w.samples, sampleRate: w.sampleRate }));
}
const sim = (p: Float32Array, q: Float32Array) => {
  let dot = 0, sp = 0, sq = 0;
  for (let i = 0; i < p.length; i++) { dot += p[i] * q[i]; sp += p[i] * p[i]; sq += q[i] * q[i]; }
  return dot / (Math.sqrt(sp) * Math.sqrt(sq) + 1e-12);
};
// 组内/组间相似度
let same: number[] = [], diff: number[] = [];
for (let i = 0; i < feats.length; i++) for (let j = i + 1; j < feats.length; j++) {
  const s = sim(feats[i].deviceProfile, feats[j].deviceProfile);
  const ci = camOf.get(feats[i].id), cj = camOf.get(feats[j].id);
  if (ci && cj) (ci === cj ? same : diff).push(s);
}
const stat = (a: number[]) => `min=${Math.min(...a).toFixed(3)} p50=${a.sort((x,y)=>x-y)[Math.floor(a.length/2)].toFixed(3)} max=${Math.max(...a).toFixed(3)}`;
console.log('同机位段对余弦:', stat(same));
console.log('异机位段对余弦:', stat(diff));

for (const th of [0.90, 0.93, 0.95, 0.97, 0.985]) {
  const groups = clusterDevices(feats, th);
  console.log(`\n--- 阈值 ${th} -> ${groups.length} 组 ---`);
  for (const g of groups) {
    const cams = [...new Set(g.clipIds.map((id) => camOf.get(id) ?? 'ORPHAN'))];
    console.log(`  ${g.groupId}: [${g.clipIds.join(', ')}] 真值机位={${cams.join(',')}}`);
  }
}
