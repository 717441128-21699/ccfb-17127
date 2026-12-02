import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readWav } from './wav-io';
import { extractFeatures } from '../src/core/audio/features';
import { voteLandmarks } from '../src/core/audio/fingerprint';
import type { GroundTruth } from '../src/core/types';

const dir = resolve('dataset/winter-fishing');
const gt: GroundTruth = JSON.parse(readFileSync(resolve(dir, 'ground-truth.json'), 'utf8'));
const tById = new Map(gt.segments.map((s) => [s.id, s]));
const featCache = new Map<string, ReturnType<typeof extractFeatures>>();
function feat(id: string) {
  let f = featCache.get(id);
  if (!f) {
    const w = readWav(resolve(dir, 'clips', `${id}.wav`));
    f = extractFeatures({ id, name: id, samples: w.samples, sampleRate: w.sampleRate });
    featCache.set(id, f);
  }
  return f;
}

const pairs = process.argv.slice(2);
for (const pair of pairs) {
  const [a, b] = pair.split('+');
  const fa = feat(a), fb = feat(b);
  const v = voteLandmarks(fa, fb);
  const sa = tById.get(a), sb = tById.get(b);
  let truthLagSec: number | null = null;
  if (sa && sb) {
    // 取重叠中点附近的典型滞后（帧）：用世界重叠中点
    const wLo = Math.max(sa.worldStart, sb.worldStart);
    const wHi = Math.min(sa.worldEnd, sb.worldEnd);
    if (wHi > wLo) {
      const wMid = (wLo + wHi) / 2;
      const ma = (wMid - sa.worldStart) / sa.rate;
      const mb = (wMid - sb.worldStart) / sb.rate;
      truthLagSec = mb - ma;
    }
  }
  const dt = fa.hopSec;
  console.log(
    `${a}->${b} 地标${fa.fingerprint.landmarkCount}/${fb.fingerprint.landmarkCount} 哈希${fa.fingerprint.hashes.length}/${fb.fingerprint.hashes.length} ` +
    `匹配对=${v.totalPairs} 真值滞后=${truthLagSec === null ? '无重叠' : truthLagSec.toFixed(2) + 's'}`,
  );
  for (const t of v.top) {
    const lagSec = t.lag * dt;
    const err = truthLagSec !== null ? Math.abs(lagSec - truthLagSec) : null;
    console.log(`    vote lag=${String(t.lag).padStart(7)} (${lagSec.toFixed(2)}s) votes=${t.votes}${err !== null ? ` 距真值=${err.toFixed(2)}s` : ''}`);
  }
}
