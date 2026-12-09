import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, emptyCadPart, evaluateCadPart } from '../dist/index.js';

function evalPart(features) {
  return evaluateCadPart({ ...emptyCadPart(), features }).outputs;
}

test('surface-loft builds strict sheet B-reps for square-to-circle, 3-section smooth open ribbon, closed 4-section ring, and thicken (#2379)', () => {
  // 1. Mixed topology: square at z=0 to circle at z=35 (classic HVAC duct transition)
  const [ductOut] = evalPart([
    { id: 's0', kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] },
    { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12, plane: { origin: [0, 0, 35], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'duct', kind: 'surface-loft', sections: ['s0', 's1'] },
  ]);
  assert.equal(checkBrep(ductOut.brep, { strict: true }).valid, true);
  assert.equal(ductOut.brep.bodies[0].kind, 'sheet');
  assert.equal(ductOut.brep.faces.length, 4);
  assert.equal(ductOut.surfaceLoft?.closedSections, true);

  // 2. 3-section smooth open airfoil/hull ribbon (open arcs at z=0, 20, 40)
  const [wingOut] = evalPart([
    { id: 's0', kind: 'sketch', profile: 'polygon', closed: false, points: [[-20, 0], [0, 6], [20, 0]] },
    { id: 's1', kind: 'sketch', profile: 'polygon', closed: false, points: [[-16, 2], [0, 10], [16, 2]], plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 's2', kind: 'sketch', profile: 'polygon', closed: false, points: [[-10, 1], [0, 5], [10, 1]], plane: { origin: [0, 0, 40], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'wing', kind: 'surface-loft', sections: ['s0', 's1', 's2'], smooth: true },
  ]);
  assert.equal(checkBrep(wingOut.brep, { strict: true }).valid, true);
  assert.equal(wingOut.brep.bodies[0].kind, 'sheet');
  assert.equal(wingOut.brep.faces.length, 1);
  assert.equal(wingOut.surfaceLoft?.closedSections, false);
  assert.equal(wingOut.surfaceLoft?.smooth, true);

  // 3. Closed periodic loft through 4 open circles arranged around a torus loop (radius 30, tube radius 8)
  const ringPlanes = [0, 90, 180, 270].map((deg, idx) => {
    const th = (deg * Math.PI) / 180;
    const c = Math.cos(th), s = Math.sin(th);
    return {
      id: `r${idx}`,
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 8,
      plane: { origin: [30 * c, 30 * s, 0], normal: [-s, c, 0], xAxis: [c, s, 0] },
    };
  });
  const [ringOut] = evalPart([
    ...ringPlanes,
    { id: 'ring', kind: 'surface-loft', sections: ['r0', 'r1', 'r2', 'r3'], smooth: true, closed: true },
  ]);
  assert.equal(checkBrep(ringOut.brep, { strict: true }).valid, true);
  assert.equal(ringOut.surfaceLoft?.closedLoft, true);

  // 4. Square-to-circle loft composes cleanly with Thicken into a watertight solid duct
  const [thickOut] = evalPart([
    { id: 's0', kind: 'sketch', profile: 'rectangle', min: [-18, -18], max: [18, 18] },
    { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12, plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'duct', kind: 'surface-loft', sections: ['s0', 's1'] },
    { id: 'th', kind: 'thicken', target: 'duct', thickness: 2 },
  ]);
  assert.equal(checkBrep(thickOut.brep, { strict: true }).valid, true);
  assert.equal(thickOut.brep.bodies[0].kind, 'solid');
});
