import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nestSheetParts2D } from '../src/index.ts';

test('#4564: nestSheetParts2D bounds per-axis grid sampling on huge strips and explicit small gridStepMM without OOM', () => {
  const part = { id: 'p1', outer: [[0, 0], [20, 0], [20, 20], [0, 20]], quantity: 1 };

  const t0 = performance.now();
  // Case A: default gridStepMM omitted on long coil strip (1e8 x 100)
  const resA = nestSheetParts2D([part], { widthMM: 1e8, heightMM: 100 });
  // Case B: explicit gridStepMM=1 on massive 1e7 x 1e7 sheet
  const resB = nestSheetParts2D([part], { widthMM: 1e7, heightMM: 1e7, gridStepMM: 1 });
  const elapsed = performance.now() - t0;

  assert.ok(elapsed < 1000, `nesting should complete quickly without OOM (took ${elapsed.toFixed(1)} ms)`);
  assert.equal(resA.sheets[0].placements.length, 1);
  assert.equal(resB.sheets[0].placements.length, 1);
  assert.deepEqual(resA.unplacedPartIds, []);
  assert.deepEqual(resB.unplacedPartIds, []);
});
