import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, emptyCadPart, evaluateCadPart } from '@barocss/cad';
import { bendAllowance, flatPatternOf, registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

function part(features) {
  return { ...emptyCadPart(), features };
}

test('Sheet Metal Jog (90° Z-bend and 45° sloped jog) builds strict B-rep and unfolds both bends accurately (#2332)', () => {
  // 1. 90° Z-bend jog: plate 80 x 50 x 1.5, R=2, K=0.5, offset=10, length=15
  const res90 = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
    { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.5 },
    { id: 'jog', kind: 'sheet-jog', target: 'plate', edge: 'plate.side0|plate.top', offset: 10, length: 15, angle: 90 },
  ]));
  const out90 = res90.outputs[0];
  assert.equal(checkBrep(out90.brep, { strict: true }).valid, true);
  assert.equal(out90.sheet?.bends.length, 2, '90° jog must record 2 bends');

  const flat90 = flatPatternOf(out90);
  assert.equal(flat90.bends.length, 2);
  const dirs90 = flat90.bends.map(b => b.direction).sort();
  assert.deepEqual(dirs90, ['down', 'up'], 'Z-bend must have one UP bend and one DOWN bend');
  // Exact developed length: 50 (plate) + 2 * BA(90°, R=2, T=1.5, K=0.5) + riser(10 - (4 + 1.5) = 4.5) + 15 (return leg)
  const ba90 = bendAllowance(Math.PI / 2, 2, 1.5, 0.5);
  const expectedDepth90 = 50 + 2 * ba90 + 4.5 + 15;
  const flatDepth90 = flat90.box.max[1] - flat90.box.min[1];
  assert.ok(Math.abs(flatDepth90 - expectedDepth90) < 1e-4, `expected flat depth ${expectedDepth90}, got ${flatDepth90}`);

  // 2. 45° sloped ramp jog: offset=8, length=12, angle=45°
  const res45 = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
    { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
    { id: 'jog45', kind: 'sheet-jog', target: 'plate', edge: 'plate.side0|plate.top', offset: 8, length: 12, angle: 45 },
  ]));
  const out45 = res45.outputs[0];
  assert.equal(checkBrep(out45.brep, { strict: true }).valid, true);
  assert.equal(out45.sheet?.bends.length, 2);
  const flat45 = flatPatternOf(out45);
  assert.equal(flat45.bends.length, 2);
  for (const b of flat45.bends) assert.ok(Math.abs(b.angle - 45) < 1e-4);

  // 3. Partial-width tab jog with start/end offsets
  const resTab = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
    { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.5 },
    { id: 'tab', kind: 'sheet-jog', target: 'plate', edge: 'plate.side0|plate.top', offset: 10, length: 12, angle: 90, offsets: [15, 15] },
  ]));
  assert.equal(checkBrep(resTab.outputs[0].brep, { strict: true }).valid, true);

  // 4. Too-small offset refuses cleanly with BEND_DOES_NOT_FIT
  assert.throws(
    () => evaluateCadPart(part([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
      { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.5 },
      { id: 'bad', kind: 'sheet-jog', target: 'plate', edge: 'plate.side0|plate.top', offset: 3, length: 12, angle: 90 },
    ])),
    /BEND_DOES_NOT_FIT/,
  );
});
