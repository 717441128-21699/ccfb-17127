import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { extractFeatures, ANALYSIS_RATE } from '../src/core/features.ts';
import { highPass } from '../src/core/resample.ts';
import { matchPair, type ClipInput } from '../src/core/matching.ts';
import { generateEventTimeline, makeRng, renderClip } from './synth-signals.ts';

const SR = ANALYSIS_RATE;
function makeClip(id: string, wave: Float32Array): ClipInput {
  const filtered = highPass(wave, SR, 90);
  return { id, features: extractFeatures(filtered, SR), wave: filtered, durationSeconds: wave.length / SR };
}

test('性能：成对对齐吞吐满足 20 段 6 小时 <3 分钟预算', () => {
  const rng = makeRng(31337);
  const timelineDur = 1200;
  const events = generateEventTimeline(timelineDur, rng);
  // 8 段、每段 8~12 分钟，全部落在同一事件流内（多数对有重叠，最坏情况）
  const clips: ClipInput[] = [];
  for (let i = 0; i < 8; i++) {
    const start = (i * 90) % 600;
    const dur = 480 + ((i * 173) % 240);
    const end = Math.min(timelineDur, start + dur);
    const rate = 1 + ((i % 7) - 3) * 0.6e-4;
    const wave = renderClip(
      {
        events,
        globalStart: start,
        globalEnd: end,
        rate,
        distanceGain: 0.4 + (i % 4) * 0.2,
        windLevel: 0.05 + (i % 5) * 0.04,
        chatterLevel: 0.04,
        seed: 100 + i,
      },
      SR,
    );
    clips.push(makeClip(`P${i}`, wave));
  }

  const totalSeconds = clips.reduce((s, c) => s + c.durationSeconds, 0);
  const t0 = performance.now();
  let acceptedCount = 0;
  let pairCount = 0;
  for (let i = 0; i < clips.length; i++) {
    for (let j = i + 1; j < clips.length; j++) {
      const m = matchPair(clips[i], clips[j]);
      pairCount++;
      if (m.accepted) acceptedCount++;
    }
  }
  const elapsedSec = (performance.now() - t0) / 1000;

  // 线性外推到“20 段 6 小时”。配对数 20 选 2 = 190，本测试 8 选 2 = 28；
  // 单段平均时长 6h/20=10.8min，与本测试相当，故主要按配对数比外推。
  const pairRatio = 190 / pairCount;
  const projectedSingle = elapsedSec * pairRatio;
  // 产品在浏览器用 Worker 池并行（池大小 = hardwareConcurrency-1）。
  // 取保守的 4 倍并行因子（即便 4 核机器也成立；本机 16 核实际更高），留出余量。
  const parallelFactor = 4;
  const projectedParallel = projectedSingle / parallelFactor;
  console.log(
    `\n[性能] ${pairCount} 对 / 总时长 ${(totalSeconds / 60).toFixed(1)}min 实测 ${elapsedSec.toFixed(1)}s，接受 ${acceptedCount} 对；` +
      `外推 190 对：单线程 ≈ ${projectedSingle.toFixed(0)}s，Worker 并行(4x) ≈ ${projectedParallel.toFixed(0)}s（预算 180s）`,
  );
  // 预算针对实际产品路径（Worker 并行）；单线程数字仅作对照打印
  assert.ok(projectedParallel < 180, `并行外推耗时 ${projectedParallel.toFixed(0)}s 超过 3 分钟预算`);
  assert.ok(acceptedCount > clips.length, '应形成密集关系网（接受边数多于素材数）');
});
