import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  emptyCadPart,
  evaluateCadPart,
} from '../dist/index.js';

function evalPart(features) {
  return evaluateCadPart({ ...emptyCadPart(), features }).outputs;
}

test('difference and intersect with keepTool: true preserve the tool body alongside the result (#2489)', () => {
  const base = [
    { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'block', kind: 'extrude', sketch: 's1', height: 20 },
    { id: 's2', kind: 'sketch', profile: 'rectangle', min: [10, 10], max: [30, 30] },
    { id: 'pin', kind: 'extrude', sketch: 's2', height: 25 },
  ];

  // Default difference consumes tool -> 1 output
  const consumed = evalPart([...base, { id: 'cut', kind: 'difference', target: 'block', tool: 'pin' }]);
  assert.equal(consumed.length, 1);

  // keepTool: true keeps the pin intact alongside the cut block -> 2 outputs!
  const kept = evalPart([...base, { id: 'cut', kind: 'difference', target: 'block', tool: 'pin', keepTool: true }]);
  assert.equal(kept.length, 2);
  for (const out of kept) {
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  }
  const vols = kept.map(o => Math.round(brepMassProperties(o.brep, 1).volume)).sort((a, b) => a - b);
  // Pin = 20*20*25 = 10000 mm³, cut block = 40*40*20 - 20*20*20 = 24000 mm³
  assert.deepEqual(vols, [10000, 24000]);

  // Intersect with keepTool: true keeps tool alongside overlap
  const keptInt = evalPart([...base, { id: 'ov', kind: 'intersect', target: 'block', tool: 'pin', keepTool: true }]);
  assert.equal(keptInt.length, 2);
  const intVols = keptInt.map(o => Math.round(brepMassProperties(o.brep, 1).volume)).sort((a, b) => a - b);
  // Overlap = 20*20*20 = 8000 mm³, pin = 10000 mm³
  assert.deepEqual(intVols, [8000, 10000]);
});
