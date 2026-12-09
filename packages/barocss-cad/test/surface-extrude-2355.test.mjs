import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, emptyCadPart, evaluateCadPart } from '../dist/index.js';

function evalPart(features) {
  return evaluateCadPart({ ...emptyCadPart(), features }).outputs;
}

function zBounds(brep) {
  let minZ = Infinity, maxZ = -Infinity;
  for (const v of brep.vertices) {
    if (v.point[2] < minZ) minZ = v.point[2];
    if (v.point[2] > maxZ) maxZ = v.point[2];
  }
  return { minZ, maxZ };
}

test('surface-extrude builds strict open sheet B-reps for rectangle, circle, open chain, symmetric, two-sided, and draft taper (#2355)', () => {
  // 1. Closed rectangle sketch -> 4-face open box shroud (no top/bottom caps)
  const [rectOut] = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 20 },
  ]);
  assert.equal(checkBrep(rectOut.brep, { strict: true }).valid, true);
  assert.equal(rectOut.brep.bodies[0].kind, 'sheet');
  assert.equal(rectOut.brep.faces.length, 4);
  assert.equal(rectOut.surfaceExtrude?.closedLoop, true);
  const rz = zBounds(rectOut.brep);
  assert.ok(Math.abs(rz.minZ) < 1e-6 && Math.abs(rz.maxZ - 20) < 1e-6);

  // 2. Closed circle sketch -> 2-face smooth open cylinder shroud + symmetric Z extent
  const [circOut] = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
    { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 30, direction: 'symmetric' },
  ]);
  assert.equal(checkBrep(circOut.brep, { strict: true }).valid, true);
  assert.equal(circOut.brep.bodies[0].kind, 'sheet');
  assert.equal(circOut.brep.faces.length, 2);
  const cz = zBounds(circOut.brep);
  assert.ok(Math.abs(cz.minZ - -15) < 1e-6 && Math.abs(cz.maxZ - 15) < 1e-6);

  // 3. Open polyline + arc chain -> open sheet ribbon with two-sided depth
  const [openOut] = evalPart([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'loop',
      closed: false,
      segments: [
        { kind: 'line', start: [0, 0], end: [20, 0] },
        { kind: 'arc', start: [20, 0], end: [30, 10], center: [20, 10], direction: 'ccw' },
      ],
    },
    { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 12, direction: 'two', distance2: 6 },
  ]);
  assert.equal(checkBrep(openOut.brep, { strict: true }).valid, true);
  assert.equal(openOut.brep.bodies[0].kind, 'sheet');
  assert.equal(openOut.surfaceExtrude?.closedLoop, false);
  const oz = zBounds(openOut.brep);
  assert.ok(Math.abs(oz.minZ - -6) < 1e-6 && Math.abs(oz.maxZ - 12) < 1e-6);

  // 4. Draft taper (10°) + flip on rectangle -> strict sheet B-rep extending below z=0
  const [draftOut] = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] },
    { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 15, draftAngle: 10, flip: true },
  ]);
  assert.equal(checkBrep(draftOut.brep, { strict: true }).valid, true);
  const dz = zBounds(draftOut.brep);
  assert.ok(dz.minZ < -14.5 && Math.abs(dz.maxZ) < 1e-6);

  // 5. Composes cleanly with Thicken into a watertight solid
  const [thickOut] = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] },
    { id: 'se', kind: 'surface-extrude', sketch: 'sk', distance: 16 },
    { id: 'th', kind: 'thicken', target: 'se', thickness: 2 },
  ]);
  assert.equal(checkBrep(thickOut.brep, { strict: true }).valid, true);
  assert.equal(thickOut.brep.bodies[0].kind, 'solid');
});
