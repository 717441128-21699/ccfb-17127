import { resolve } from 'node:path';
import { readWav } from './wav-io';
import { extractFeatures } from '../src/core/audio/features';
import { findTopPeaks, normalizedCrossCorrelation } from '../src/core/dsp/fft';
import { evaluateCandidate } from '../src/core/align/pairwise';

const dir = resolve('dataset/winter-fishing/clips');
const ids = process.argv.slice(2);
const [idA, idB] = ids.length >= 2 ? ids : ['seg_01', 'seg_07'];

const wa = readWav(resolve(dir, `${idA}.wav`));
const wb = readWav(resolve(dir, `${idB}.wav`));
const fa = extractFeatures({ id: idA, name: idA, samples: wa.samples, sampleRate: wa.sampleRate });
const fb = extractFeatures({ id: idB, name: idB, samples: wb.samples, sampleRate: wb.sampleRate });
console.log(`${idA} frames=${fa.frames} dur=${fa.durationSec.toFixed(1)}s hop=${fa.hopSec} | ${idB} frames=${fb.frames} dur=${fb.durationSec.toFixed(1)}s`);

const x = normalizedCrossCorrelation(fa.onset, fb.onset);
const peaks = findTopPeaks(x, 12, 24, 0.05);
console.log('top peaks (lagFrames -> lagSec, ncc):');
for (const p of peaks) {
  const lagSec = p.lag * fa.hopSec;
  const full = evaluateCandidate(fa, fb, p.lag, { finePass: true });
  const q = full.edge;
  console.log(
    `  k=${String(p.lag).padStart(7)} (${lagSec.toFixed(2)}s) coarseNcc=${p.ncc.toFixed(3)} -> ` +
    (q ? `medianChunkNcc=${q.medianChunkNcc.toFixed(3)} chunks=${q.chunks} overlap=${q.overlapSec.toFixed(0)}s ` +
      `alpha=${q.alpha.toFixed(3)} beta=${q.beta.toFixed(6)} resid=${q.residRms.toFixed(4)}` : 'null'),
  );
}
