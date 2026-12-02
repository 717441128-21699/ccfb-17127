import { solveGraph } from '../src/core/align/graph';
import type { PairEdge } from '../src/core/types';

function mkEdge(aId: string, bId: string, alpha: number, beta: number, conf = 0.9): PairEdge {
  return {
    aId, bId, alpha, beta, coarseNcc: 0.9, medianChunkNcc: 0.9, chunks: 10,
    overlapSec: 1000, residRms: 0.001, confidence: conf, accepted: true,
  };
}

const edges = [
  mkEdge('A', 'B', 100, 1.00001),
  mkEdge('B', 'C', 200, 0.99999),
];
const res = solveGraph(['A', 'B', 'C'], edges, new Map());
console.log('components', res.components);
console.log('main', res.mainComponentId);
for (const [id, p] of Object.entries(res.placements)) {
  console.log(id, 'origin=', p.origin.toFixed(4), 'rate=', p.rate.toFixed(7), 'driftPpm=', p.driftPpm.toFixed(2));
}
console.log('dropped', res.droppedEdges.map((e) => `${e.aId}->${e.bId}: ${e.droppedReason}`));
