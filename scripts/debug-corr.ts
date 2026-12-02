import { resolve } from 'node:path';
import { readWav } from './wav-io';
import { extractFeatures } from '../src/core/audio/features';
import { normalizedCrossCorrelation } from '../src/core/dsp/fft';

const dir = resolve('dataset/winter-fishing/clips');
const [idA, idB] = process.argv.slice(2);
const wa = readWav(resolve(dir, `${idA ?? 'seg_01'}.wav`));
const wb = readWav(resolve(dir, `${idB ?? 'seg_07'}.wav`));
const fa = extractFeatures({ id: 'A', name: 'A', samples: wa.samples, sampleRate: wa.sampleRate });
const fb = extractFeatures({ id: 'B', name: 'B', samples: wb.samples, sampleRate: wb.sampleRate });
const x = normalizedCrossCorrelation(fa.onset, fb.onset);

console.log(`corrAt(0)=${x.corrAt(0).toFixed(4)}  corrAt(-625)=${x.corrAt(-625).toFixed(4)}  corrAt(625)=${x.corrAt(625).toFixed(4)}`);

// 全局 raw top 20 滞后
const all: { k: number; v: number }[] = [];
for (let k = -(fa.frames - 1); k <= fb.frames - 1; k++) all.push({ k, v: x.corrAt(k) });
all.sort((p, q) => q.v - p.v);
console.log('raw top 20 lags:');
for (const p of all.slice(0, 20)) console.log(`  k=${String(p.k).padStart(7)} (${(p.k * fa.hopSec).toFixed(2)}s) ncc=${p.v.toFixed(4)}`);

// k=0 附近 ±200 帧的峰
let best = { k: 0, v: -1 };
for (let k = -300; k <= 300; k++) { const v = x.corrAt(k); if (v > best.v) best = { k, v }; }
console.log(`k∈[-300,300] best: k=${best.k} (${(best.k * fa.hopSec).toFixed(3)}s) ncc=${best.v.toFixed(4)}`);

// A 包络自相关（找周期）
const a = fa.onset;
let mean = 0; for (const v of a) mean += v; mean /= a.length;
let varA = 0; for (const v of a) varA += (v - mean) ** 2;
const ac: { lag: number; v: number }[] = [];
for (let lag = 1; lag <= 625 * 3; lag++) {
  let dot = 0;
  for (let i = 0; i + lag < a.length; i++) dot += (a[i] - mean) * (a[i + lag] - mean);
  ac.push({ lag, v: dot / varA });
}
ac.sort((p, q) => q.v - p.v);
console.log('A 自相关 top 10 滞后(帧/秒):');
for (const p of ac.slice(0, 10)) console.log(`  lag=${p.lag} (${(p.lag * fa.hopSec).toFixed(3)}s) ac=${p.v.toFixed(3)}`);
