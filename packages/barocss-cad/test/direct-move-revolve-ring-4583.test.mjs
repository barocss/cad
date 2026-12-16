import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  checkBrep,
  directMoveFaces,
  brepMassProperties,
} from '../dist/index.js';
import { part, sketch, Plane } from '../dist/api/index.js';

test('#4583: directMoveFaces/resizeCylindricalFeature updates adjacent annular cap split edges on revolved ring', () => {
  const sk = sketch(Plane.XZ).polygon([[10, 0], [20, 0], [20, 15], [10, 15]]);
  const ring = Object.values(
    evaluateCadPart(part().revolve(sk, { axis: 'y', angle: 360 }).document).outputs,
  )[0].brep;

  assert.equal(checkBrep(ring, { strict: true }).valid, true);
  const vol0 = brepMassProperties(ring, 1).volume;
  assert.ok(Math.abs(vol0 - Math.PI * (20 * 20 - 10 * 10) * 15) < 1e-2);

  // Expand outer cylindrical wall by +2 mm (r=20 -> r=22)
  const expanded = directMoveFaces(ring, {
    faces: ['revolve1.side[e2]#1'],
    mode: 'offset',
    distanceMM: 2,
  });
  assert.equal(checkBrep(expanded.brep, { strict: true }).valid, true);
  const volExp = brepMassProperties(expanded.brep, 1).volume;
  const expectedExp = Math.PI * (22 * 22 - 10 * 10) * 15;
  assert.ok(Math.abs(volExp - expectedExp) < 1e-1, `expanded vol ${volExp} vs ${expectedExp}`);

  // Also resize inner cylindrical bore (r=10 -> r=11, outward normal of bore is inward so distanceMM=-1)
  const boreFace = expanded.brep.faces.find(
    (f) => f.analytic?.kind === 'cylinder' && Math.abs(f.analytic.radius - 10) < 0.1,
  );
  assert.ok(boreFace, 'expected inner cylindrical bore face');
  const resizedBore = directMoveFaces(expanded.brep, {
    faces: [boreFace.name],
    mode: 'offset',
    distanceMM: -1,
  });
  assert.equal(checkBrep(resizedBore.brep, { strict: true }).valid, true);
  const volBore = brepMassProperties(resizedBore.brep, 1).volume;
  const expectedBore = Math.PI * (22 * 22 - 11 * 11) * 15;
  assert.ok(Math.abs(volBore - expectedBore) < 1e-1, `bore vol ${volBore} vs ${expectedBore}`);
});
