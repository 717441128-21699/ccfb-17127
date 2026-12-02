import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readWav } from './wav-io';
import { extractFeatures } from '../src/core/audio/features';
import { alignPairHypotheses } from '../src/core/align/pairwise';
import type { GroundTruth } from '../src/core/types';

const dir = resolve('dataset/winter-fishing');
const gt: GroundTruth = JSON.parse(readFileSync(resolve(dir, 'ground-truth.json'), 'utf8'));
const tById = new Map(gt.segments.map((s) => [s.id, s]));

const [idA, idB] = process.argv.slice(2);
const sa = tById.get(idA!)!, sb = tById.get(idB!)!;
const wa = readWav(resolve(dir, 'clips', `${idA}.wav`));
const wb = readWav(resolve(dir, 'clips', `${idB}.wav`));
const fa = extractFeatures({ id: idA, name: idA, samples: wa.samples, sampleRate: wa.sampleRate });
const fb = extractFeatures({ id: idB, name: idB, samples: wb.samples, sampleRate: wb.sampleRate });

// 真值 a->b 仿射：m_b = αT + βT m_a
const alphaT = (sa.worldStart - sb.worldStart) / sb.rate;
const betaT = sa.rate / sb.rate;
console.log(`${idA} -> ${idB} 真值 alpha=${alphaT.toFixed(3)} beta=${betaT.toFixed(7)} (βppm=${((betaT - 1) * 1e6).toFixed(1)})`);
const hyps = alignPairHypotheses(fa, fb);
console.log(`候选 ${hyps.length} 个:`);
hyps.forEach((h, i) => {
  // 在 a 媒体中点附近算映射误差
  const m = fa.durationSec * 0.5;
  const errSec = Math.abs(h.alpha + h.beta * m - (alphaT + betaT * m));
  // 系数级误差
  const aErr = Math.abs(h.alpha - alphaT);
  const bErrPpm = Math.abs(h.beta - betaT) * 1e6;
  console.log(
    `  [#${i}] rank=${(h.rank ?? 0).toFixed(3)} acc=${h.accepted ? 1 : 0} coarse=${h.coarseNcc.toFixed(3)} chunk=${h.medianChunkNcc.toFixed(3)} ` +
    `alpha=${h.alpha.toFixed(2)} beta=${h.beta.toFixed(6)} 中点误差=${(errSec * 1000).toFixed(1)}ms α差=${aErr.toFixed(2)}s β差=${bErrPpm.toFixed(1)}ppm resid=${h.residRms.toFixed(4)}`,
  );
});
