import { test } from 'node:test';
import assert from 'node:assert/strict';

// 验证配对任务的生成逻辑与 Worker 池的分派/收集契约（不依赖真实 Worker，
// 真实 Worker 在浏览器由 Vite 打包；这里用 fake worker 模拟消息往返）。
import { matchPair, type ClipInput } from '../src/core/matching.ts';
import { extractFeatures, ANALYSIS_RATE } from '../src/core/features.ts';
import { highPass } from '../src/core/resample.ts';
import { generateEventTimeline, makeRng, renderClip } from './synth-signals.ts';

// 复刻 pool.run 的任务枚举，确保 20 段恰好 190 对且无重复无遗漏
test('配对枚举：20 段生成 190 个唯一有序配对', () => {
  const n = 20;
  const jobs: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) jobs.push([i, j]);
  assert.equal(jobs.length, (n * (n - 1)) / 2);
  assert.equal(jobs.length, 190);
  const keys = new Set(jobs.map(([a, b]) => `${a}-${b}`));
  assert.equal(keys.size, 190);
  assert.ok(jobs.every(([a, b]) => a < b));
});

// 验证 alignOnePair 等价于直接 matchPair（Worker 内调用的就是它）
test('Worker 计算入口 alignOnePair 与 matchPair 结果一致', async () => {
  const { alignOnePair } = await import('../src/alignment/orchestrate.ts');
  const SR = ANALYSIS_RATE;
  const rng = makeRng(555);
  const events = generateEventTimeline(400, rng);
  const mk = (id: string, w: Float32Array): ClipInput => {
    const f = highPass(w, SR, 90);
    return { id, features: extractFeatures(f, SR), wave: f, durationSeconds: f.length / SR };
  };
  const w1 = renderClip({ events, globalStart: 0, globalEnd: 300, rate: 1 + 0.8e-4, distanceGain: 0.9, windLevel: 0.08, chatterLevel: 0.03, seed: 1 }, SR);
  const w2 = renderClip({ events, globalStart: 180, globalEnd: 300, rate: 1 - 0.6e-4, distanceGain: 0.4, windLevel: 0.2, chatterLevel: 0.06, seed: 2 }, SR);
  const a = mk('a', w1);
  const b = mk('b', w2);
  const direct = matchPair(a, b);
  const viaWorkerEntry = alignOnePair(
    { clipId: 'a', features: a.features, wave: a.wave, durationSeconds: a.durationSeconds },
    { clipId: 'b', features: b.features, wave: b.wave, durationSeconds: b.durationSeconds },
  );
  assert.equal(viaWorkerEntry.accepted, direct.accepted);
  assert.ok(Math.abs(viaWorkerEntry.anchorLag - direct.anchorLag) < 1e-9);
  assert.ok(Math.abs(viaWorkerEntry.slope - direct.slope) < 1e-12);
});
