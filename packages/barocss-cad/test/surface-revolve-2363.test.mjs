import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, emptyCadPart, evaluateCadPart } from '../dist/index.js';

function evalPart(features) {
  return evaluateCadPart({ ...emptyCadPart(), features }).outputs;
}

test('surface-revolve builds strict open & closed revolved sheet B-reps for vases, scoops, symmetric, two-sided, poles, torus, and thicken (#2363)', () => {
  // 1. Open polyline funnel/vase revolved 360° around Sketch Y
  const [vaseOut] = evalPart([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'polygon',
      closed: false,
      points: [[8, 0], [16, 15], [12, 30]],
    },
    { id: 'vase', kind: 'surface-revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ]);
  assert.equal(checkBrep(vaseOut.brep, { strict: true }).valid, true);
  assert.equal(vaseOut.brep.bodies[0].kind, 'sheet');
  assert.equal(vaseOut.surfaceRevolve?.fullRevolution, true);
  assert.equal(vaseOut.brep.faces.length, 4); // 2 segments * 2 180° sectors

  // 2. Partial 180° open scoop (arc + line)
  const [scoopOut] = evalPart([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'loop',
      closed: false,
      segments: [
        { kind: 'line', start: [10, 0], end: [10, 10] },
        { kind: 'arc', start: [10, 10], end: [20, 20], center: [20, 10], direction: 'cw' },
      ],
    },
    { id: 'scoop', kind: 'surface-revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 180 },
  ]);
  assert.equal(checkBrep(scoopOut.brep, { strict: true }).valid, true);
  assert.equal(scoopOut.surfaceRevolve?.fullRevolution, false);
  assert.equal(scoopOut.brep.faces.length, 2);

  // 3. Symmetric 120° and Two-sided 90° + 60°
  const [symOut] = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'polygon', closed: false, points: [[12, 0], [12, 20]] },
    { id: 'sr', kind: 'surface-revolve', sketch: 'sk', angle: 120, direction: 'symmetric' },
  ]);
  assert.equal(checkBrep(symOut.brep, { strict: true }).valid, true);

  const [twoOut] = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'polygon', closed: false, points: [[12, 0], [12, 20]] },
    { id: 'sr', kind: 'surface-revolve', sketch: 'sk', angle: 90, direction: 'two', angle2: 60 },
  ]);
  assert.equal(checkBrep(twoOut.brep, { strict: true }).valid, true);

  // 4. Cone/dome with apex pole directly on the revolve axis (r = 0 at top vertex)
  const [coneOut] = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'polygon', closed: false, points: [[15, 0], [0, 25]] },
    { id: 'cone', kind: 'surface-revolve', sketch: 'sk', angle: 360 },
  ]);
  assert.equal(checkBrep(coneOut.brep, { strict: true }).valid, true);

  // 5. Closed circle sketch revolved 360° around Sketch Y -> closed hollow torus sheet
  const [torusOut] = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [25, 0], radius: 8 },
    { id: 'torus', kind: 'surface-revolve', sketch: 'sk', angle: 360 },
  ]);
  assert.equal(checkBrep(torusOut.brep, { strict: true }).valid, true);
  assert.equal(torusOut.surfaceRevolve?.closedProfile, true);

  // 6. Composes with Thicken into a watertight solid
  const [thickOut] = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'polygon', closed: false, points: [[10, 0], [15, 20]] },
    { id: 'sr', kind: 'surface-revolve', sketch: 'sk', angle: 180 },
    { id: 'th', kind: 'thicken', target: 'sr', thickness: 2 },
  ]);
  assert.equal(checkBrep(thickOut.brep, { strict: true }).valid, true);
  assert.equal(thickOut.brep.bodies[0].kind, 'solid');
});
