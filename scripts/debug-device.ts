import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readWav } from './wav-io';
import { extractFeatures } from '../src/core/audio/features';
import type { GroundTruth, ClipFeatures } from '../src/core/types';

const dir = resolve('dataset/winter-fishing');
const gt: GroundTruth = JSON.parse(readFileSync(resolve(dir, 'ground-truth.json'), 'utf8'));
const camOf = new Map(gt.segments.map((s) => [s.id, s.cameraId]));
const ids = gt.segments.map((s) => s.id);
const feats = new Map<string, ClipFeatures>();
for (const id of ids) {
  const w = readWav(resolve(dir, 'clips', `${id}.wav`));
  feats.set(id, extractFeatures({ id, name: id, samples: w.samples, sampleRate: w.sampleRate }));
}

// 用 bandEnergy 构造多种设备签名
function signatures(f: ClipFeatures): Record<string, Float32Array> {
  const B = f.bands;
  const mean = new Float32Array(B);
  for (let b = 0; b < B; b++) { let s = 0; for (let t = 0; t < f.frames; t++) s += f.bandEnergy[t * B + b]; mean[b] = s / f.frames; }
  // 1) 原始均值谱去均值
  const dc = mean.map((v) => v - mean.reduce((a, b) => a + b, 0) / B);
  // 2) z-score
  const m = dc.reduce((a, b) => a + b, 0) / B;
  const sd = Math.sqrt(dc.reduce((a, b) => a + (b - m) ** 2, 0) / B) || 1;
  const z = dc.map((v) => v / sd);
  // 3) 高频聚焦：只取 b>=8（约 >900Hz），去均值
  const hi = mean.slice(8);
  const him = hi.reduce((a, b) => a + b, 0) / hi.length;
  const hiDc = hi.map((v) => v - him);
  // 4) 滚降标量 + 高频能量比
  const hf = mean.slice(10).reduce((a, b) => a + b, 0) / (B - 10);
  const lf = mean.slice(0, 4).reduce((a, b) => a + b, 0) / 4;
  const roll = new Float32Array([hf - lf, mean[12] - mean[2], mean[13] - mean[1]]);
  return { dc: Float32Array.from(dc), z: Float32Array.from(z), hi: Float32Array.from(hiDc), roll };
}
const sigs = new Map<string, Record<string, Float32Array>>();
for (const id of ids) sigs.set(id, signatures(feats.get(id)!));

function cos(a: Float32Array, b: Float32Array) {
  let d = 0, sa = 0, sb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; sa += a[i] * a[i]; sb += b[i] * b[i]; }
  return d / (Math.sqrt(sa * sb) + 1e-12);
}
for (const kind of ['dc', 'z', 'hi', 'roll']) {
  const same: number[] = [], diff: number[] = [];
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    const s = cos(sigs.get(ids[i])![kind], sigs.get(ids[j])![kind]);
    const ci = camOf.get(ids[i])!, cj = camOf.get(ids[j])!;
    (ci === cj ? same : diff).push(s);
  }
  const st = (a: number[]) => `[${Math.min(...a).toFixed(3)} .. ${Math.max(...a).toFixed(3)}]`;
  console.log(`${kind}: 同机 ${st(same)}  异机 ${st(diff)}`);
}
// 打印 roll 标量按机位
console.log('\nroll 签名（按段）:');
for (const id of ids) console.log(`  ${id} ${camOf.get(id)} roll=${Array.from(sigs.get(id)!.roll).map((v) => v.toFixed(2)).join(',')}`);
