// 应用内真值对照：用 ground-truth.json 复核对齐结果的两两帧级误差（与 scripts/verify 同口径）
import type { AlignResult, GroundTruth, GroundTruthSegment, PairEdge } from '../core/types';

export interface TruthPairCheck {
  a: string; b: string; overlapSec: number;
  maxErrMs: number; maxFrames: number; hasEdge: boolean;
  note?: string;
}
export interface TruthCheckReport {
  pairCount: number; passed: number; maxErrMs: number; maxFrames: number;
  orphanOk: boolean; restartOk: boolean;
  pairs: TruthPairCheck[];
}

function orientEdge(e: PairEdge, a: string, b: string): { alpha: number; beta: number } {
  if (e.aId === a && e.bId === b) return { alpha: e.alpha, beta: e.beta };
  return { alpha: -e.alpha / e.beta, beta: 1 / e.beta };
}

export function checkAgainstTruth(result: AlignResult, gt: GroundTruth, frameSec = 1 / 30): TruthCheckReport {
  const byId = new Map(gt.segments.map((s) => [s.id, s]));
  const pairs: TruthPairCheck[] = [];
  for (let i = 0; i < gt.segments.length; i++) {
    for (let j = i + 1; j < gt.segments.length; j++) {
      const si = gt.segments[i], sj = gt.segments[j];
      const wLo = Math.max(si.worldStart, sj.worldStart);
      const wHi = Math.min(si.worldEnd, sj.worldEnd);
      if (wHi <= wLo) continue;
      const edge = result.edges.find((e) => (e.aId === si.id && e.bId === sj.id) || (e.aId === sj.id && e.bId === si.id));
      const check: TruthPairCheck = { a: si.id, b: sj.id, overlapSec: wHi - wLo, maxErrMs: Infinity, maxFrames: Infinity, hasEdge: !!edge };
      if (si.id === 'seg_19' || sj.id === 'seg_19') check.note = '10秒短段';
      if (edge) {
        const ori = orientEdge(edge, si.id, sj.id);
        const betaT = si.rate / sj.rate;
        const mLo = (wLo - si.worldStart) / si.rate;
        const mHi = (wHi - si.worldStart) / si.rate;
        let maxE = 0;
        for (let k = 0; k < 61; k++) {
          const m = mLo + ((mHi - mLo) * k) / 60;
          const mJTrue = (si.worldStart - sj.worldStart) / sj.rate + betaT * m;
          maxE = Math.max(maxE, Math.abs(ori.alpha + ori.beta * m - mJTrue));
        }
        check.maxErrMs = maxE * 1000;
        check.maxFrames = check.maxErrMs / 1000 / frameSec;
      }
      pairs.push(check);
    }
  }
  const valid = pairs.filter((p) => Number.isFinite(p.maxErrMs));
  const maxErrMs = valid.reduce((m, p) => Math.max(m, p.maxErrMs), 0);
  const passed = pairs.filter((p) => p.hasEdge && p.maxErrMs <= frameSec * 1000).length;
  const orphanOk = gt.orphans.every((o) => result.unmatched.includes(o.id));
  const restartIds = ['seg_02', 'seg_03', 'seg_08', 'seg_12'];
  const restartOk = restartIds.every((rid) => {
    const rc = pairs.filter((p) => p.a === rid || p.b === rid);
    return rc.length > 0 && rc.every((p) => p.maxErrMs <= frameSec * 1000);
  });
  return {
    pairCount: pairs.length, passed, maxErrMs, maxFrames: maxErrMs / 1000 / frameSec,
    orphanOk, restartOk,
    pairs: pairs.sort((a, b) => b.maxErrMs - a.maxErrMs),
  };
}

export function truthCameraOf(gt: GroundTruth | null, id: string): GroundTruthSegment | undefined {
  return gt?.segments.find((s) => s.id === id);
}
