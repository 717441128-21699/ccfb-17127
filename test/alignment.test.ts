import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractFeatures, ANALYSIS_RATE } from '../src/core/features.ts';
import { highPass } from '../src/core/resample.ts';
import { matchPair, type ClipInput } from '../src/core/matching.ts';
import { solveTimeline, localToGlobal } from '../src/core/graph.ts';
import { generateEventTimeline, makeRng, renderClip } from './synth-signals.ts';

const SR = ANALYSIS_RATE;
const FRAME = 1 / 30; // 30fps 一帧的时长（秒）

function makeClip(id: string, wave: Float32Array): ClipInput {
  const filtered = highPass(wave, SR, 90);
  const features = extractFeatures(filtered, SR);
  return { id, features, wave: filtered, durationSeconds: wave.length / SR };
}

interface TrueClip {
  id: string;
  globalStart: number;
  globalEnd: number;
  rate: number;
  wave: Float32Array;
}

/** 真值：本地时间 t 对应的全局时刻 */
function trueGlobal(c: TrueClip, local: number): number {
  return c.globalStart + c.rate * local;
}

test('端到端：6 机位（含漂移/重启/短段/无关素材）对齐误差小于一帧', () => {
  const rng = makeRng(20261129);
  const timelineDur = 1800; // 30 分钟事件流
  const events = generateEventTimeline(timelineDur, rng);

  const trueClips: TrueClip[] = [];
  // 三台主机构长片段，漂移 ±1.5e-4（1 小时约差 2~3 帧量级）
  const phones = [
    { id: 'A1', start: 0, end: 1750, rate: 1 + 1.2e-4, gain: 1.0, wind: 0.05, chatter: 0.03, seed: 11 },
    { id: 'B1', start: 120, end: 1700, rate: 1 - 0.9e-4, gain: 0.6, wind: 0.12, chatter: 0.06, seed: 22 },
    { id: 'C1', start: 400, end: 1780, rate: 1 + 0.4e-4, gain: 0.35, wind: 0.2, chatter: 0.02, seed: 33 },
  ];
  for (const p of phones) {
    const wave = renderClip({ events, globalStart: p.start, globalEnd: p.end, rate: p.rate, distanceGain: p.gain, windLevel: p.wind, chatterLevel: p.chatter, seed: p.seed }, SR);
    trueClips.push({ id: p.id, globalStart: p.start, globalEnd: p.end, rate: p.rate, wave });
  }
  // A 机冻关机重启后续拍段：与 A1 不连续，但共享同一时钟速率
  const restart = { globalStart: 900, globalEnd: 1500, rate: 1 + 1.2e-4, distanceGain: 1.0, windLevel: 0.05, chatterLevel: 0.03, seed: 44 };
  trueClips.push({ id: 'A2', globalStart: restart.globalStart, globalEnd: restart.globalEnd, rate: restart.rate, wave: renderClip({ ...restart, events }, SR) });

  // 只与 B 机重叠约 12 秒的短段
  const shortStart = 1500;
  const short = { globalStart: shortStart, globalEnd: shortStart + 12, rate: 1 - 0.5e-4, distanceGain: 0.5, windLevel: 0.15, chatterLevel: 0.05, seed: 55 };
  trueClips.push({ id: 'D1', globalStart: short.globalStart, globalEnd: short.globalEnd, rate: short.rate, wave: renderClip({ ...short, events }, SR) });

  // 完全无关素材（不同事件流）：应被判为孤立
  const unrelatedEvents = generateEventTimeline(60, makeRng(999));
  const unrelatedWave = renderClip({ events: unrelatedEvents, globalStart: 0, globalEnd: 60, rate: 1 + 0.7e-4, distanceGain: 0.8, windLevel: 0.1, chatterLevel: 0.04, seed: 66 }, SR);

  const clips = new Map(trueClips.map((c) => [c.id, makeClip(c.id, c.wave)]));
  clips.set('X1', makeClip('X1', unrelatedWave));

  // 两两匹配
  const ids = [...clips.keys()];
  const edges = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      edges.push(matchPair(clips.get(ids[i])!, clips.get(ids[j])!));
    }
  }
  const accepted = edges.filter((e) => e.accepted);
  const rejectedPairs = edges.filter((e) => !e.accepted).map((e) => `${e.aId}-${e.bId}`);

  // 无关素材必须拒绝所有配对
  assert.ok(
    rejectedPairs.some((p) => p.includes('X1')),
    '无关素材 X1 应至少被一次配对拒绝',
  );
  assert.ok(
    !accepted.some((e) => e.aId === 'X1' || e.bId === 'X1'),
    '无关素材 X1 不应进入任何接受边',
  );
  // 短段必须与 B1 对上
  assert.ok(
    accepted.some((e) => new Set([e.aId, e.bId]).has('D1') && new Set([e.aId, e.bId]).has('B1')),
    '12 秒短段 D1 应与 B1 匹配成功',
  );

  const durations = new Map([...clips].map(([id, c]) => [id, c.durationSeconds]));
  const solution = solveTimeline(ids, edges, durations);

  assert.deepEqual(solution.isolated.sort(), ['X1']);
  assert.equal(solution.components.length, 2); // 主分量 + 孤立分量
  const main = solution.components[0];
  assert.ok(main.includes('A1') && main.includes('A2') && main.includes('D1'));

  // 求解器只能确定“相对”时钟（参考机率被钉为 rate=0），因此逐素材的绝对真值
  // 需先扣除参考机 A1 的时钟基准，换算到求解器的全局坐标系再比对。
  const a1True = trueClips.find((c) => c.id === 'A1')!;
  const refRate = a1True.rate - 1; // A1 的真实漂移率
  // 参考系变换：真实全局 g 在求解器坐标系里记为 g' = (g - g_A1(0)) / (1+refRate)
  // 素材 i 的真实本地 t 对应 g = start_i + rate_i*t，换算后与 placement 比较。
  for (const tc of trueClips) {
    const placement = solution.placements.get(tc.id)!;
    assert.ok(placement.componentId >= 0, `${tc.id} 应在主时间线上`);
    const dur = tc.wave.length / SR;
    // 期望的相对漂移率（扣除参考基准）
    const wantRelRate = (tc.rate - 1) - refRate;
    // 漂移率可辨识性取决于重叠跨度：短片段（<30s）物理上无法精确估速率，放宽容差；
    // 无论速率估计如何，下面的帧级映射核对（亚帧级）对所有素材都严格执行。
    const rateTol = dur < 30 ? 2e-4 : 8e-5;
    assert.ok(
      Math.abs(placement.rate - wantRelRate) < rateTol,
      `${tc.id} 相对漂移率估计 ${placement.rate.toExponential(2)} 与真值 ${wantRelRate.toExponential(2)} 偏差过大`,
    );
    for (const local of [0, dur * 0.25, dur * 0.5, dur * 0.95]) {
      const got = localToGlobal(placement, local);
      const trueGlobalAbs = trueGlobal(tc, local);
      // 换到以 A1 为基准的求解器全局坐标：A1 本地 0 在真实全局 0
      const want = trueGlobalAbs / (1 + refRate);
      const err = Math.abs(got - want);
      assert.ok(err < FRAME, `${tc.id} local=${local.toFixed(1)} 对齐误差 ${err.toFixed(4)}s 超过一帧 ${FRAME}s`);
    }
  }

  // 重启段 A2 必须挂回 A 机自己的时间线：与 A1 的相对时钟速率一致
  const a1 = solution.placements.get('A1')!;
  const a2 = solution.placements.get('A2')!;
  // 重启段速率与同机片段一致（亚帧级容差：2.5e-5 在 600s 上累积仅 0.015s）
  assert.ok(Math.abs(a2.rate - a1.rate) < 2.5e-5, '重启段时钟速率应与同机片段一致');
  // 重启段起点在求解器全局坐标上的位置（A1 基准）
  const a2GlobalAtZero = localToGlobal(a2, 0);
  const wantA2Start = restart.globalStart / (1 + refRate);
  assert.ok(Math.abs(a2GlobalAtZero - wantA2Start) < FRAME, '重启段起点应回到原机时间线');
});

test('短重叠（10 秒级）在大风噪下仍能对齐', () => {
  const rng = makeRng(4242);
  const events = generateEventTimeline(400, rng);
  const w1 = renderClip({ events, globalStart: 0, globalEnd: 300, rate: 1 + 0.8e-4, distanceGain: 0.9, windLevel: 0.08, chatterLevel: 0.03, seed: 1 }, SR);
  const w2 = renderClip({ events, globalStart: 180, globalEnd: 192, rate: 1 - 0.6e-4, distanceGain: 0.4, windLevel: 0.28, chatterLevel: 0.08, seed: 2 }, SR);
  const c1 = makeClip('L1', w1);
  const c2 = makeClip('L2', w2);
  const m = matchPair(c1, c2);
  assert.ok(m.accepted, `短重叠匹配应成功：${m.rejectReason}`);
  // 真值 lag：b 本地 0 对应全局 180，a 本地 180 对应全局 (180*rate_a)≈180.014
  const wantLagAtAnchor = 180 / (1 + 0.8e-4) * (1 + 0.8e-4) - 180; // 演示用；以下用全局映射校验
  void wantLagAtAnchor;
  const sol = solveTimeline(['L1', 'L2'], [m], new Map([['L1', c1.durationSeconds], ['L2', c2.durationSeconds]]));
  const p2 = sol.placements.get('L2')!;
  const err = Math.abs(localToGlobal(p2, 0) - 180);
  assert.ok(err < FRAME, `短段起点误差 ${err.toFixed(4)}s 超过一帧`);
});
