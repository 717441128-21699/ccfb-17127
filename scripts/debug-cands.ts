import { resolve } from 'node:path';
import { readWav } from './wav-io';
import { extractFeatures } from '../src/core/audio/features';
import { findTopPeaks, normalizedCrossCorrelation } from '../src/core/dsp/fft';
import { voteLandmarks } from '../src/core/audio/fingerprint';

const dir = resolve('dataset/winter-fishing/clips');
const [idA, idB] = process.argv.slice(2);
const wa = readWav(resolve(dir, `${idA}.wav`));
const wb = readWav(resolve(dir, `${idB}.wav`));
const fa = extractFeatures({ id: idA, name: idA, samples: wa.samples, sampleRate: wa.sampleRate });
const fb = extractFeatures({ id: idB, name: idB, samples: wb.samples, sampleRate: wb.sampleRate });
const dt = fa.hopSec;
const minOv = Math.round(6 / dt);
console.log(`hop=${dt} minOverlapFrames=${minOv} A frames=${fa.frames} B frames=${fb.frames}`);

const x = normalizedCrossCorrelation(fa.onset, fb.onset, minOv);
const peaks = findTopPeaks(x, 14, 24, 0.08);
console.log('FFT peaks after min-overlap filter:');
for (const p of peaks) console.log(`  k=${String(p.lag).padStart(7)} (${(p.lag * dt).toFixed(2)}s) ncc=${p.ncc.toFixed(3)}`);

const fp = voteLandmarks(fa, fb);
console.log('FP vote clusters:');
for (const t of fp.top) console.log(`  k=${String(t.lag).padStart(7)} (${(t.lag * dt).toFixed(2)}s) votes=${t.votes}`);

// 真值附近曲线值（从命令行第 3 个参数给真值秒）
const truthSec = parseFloat(process.argv[3] ?? 'NaN');
if (Number.isFinite(truthSec)) {
  const k = Math.round(truthSec / dt);
  for (let d = -3; d <= 3; d++) console.log(`  truth vicinity k=${k + d} (${((k + d) * dt).toFixed(2)}s) ncc=${x.corrAt(k + d).toFixed(3)}`);
}
