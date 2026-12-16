import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  capSurfaceSheet,
  checkBrep,
  evaluateCadPart,
  offsetSurfaceSheet,
  outputOf,
} from '../dist/index.js';

test('#4565: offsetSurfaceSheet on 360-deg closed torus preserves analytic torus seams into 1 closed solid shell with exact volume', () => {
  const rTorus = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] },
        profile: 'circle',
        center: [30, 0],
        radius: 10,
      },
      { id: 'rv', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    ],
  });
  const torus = outputOf(rTorus, 'rv').brep;
  const off = offsetSurfaceSheet({ brep: torus, faces: torus.faces.map(f => f.id), distance: 2 });
  const chk = checkBrep(off.brep, { strict: true });
  assert.equal(chk.valid, true, `offset torus strict check failed: ${chk.issues.join('; ')}`);
  assert.equal(off.brep.shells.length, 1, 'offset torus must remain 1 connected shell');
  assert.equal(off.brep.shells[0].closed, true, 'offset torus shell must remain closed');
  assert.equal(off.brep.bodies[0].kind, 'solid');

  const vol = brepMassProperties(off.brep, 1).volume;
  const expectedVol = 2 * Math.PI * Math.PI * 30 * 12 * 12;
  assert.ok(
    Math.abs(vol - expectedVol) / expectedVol < 1e-4,
    `expected volume ~${expectedVol.toFixed(1)}, got ${vol.toFixed(1)}`,
  );
});

test('#4565: offsetSurfaceSheet on drafted conical frustum merges G1 seams into 1 shell and caps into strict solid', () => {
  const XY = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const rCone = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', plane: XY, profile: 'circle', center: [0, 0], radius: 20 },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 30, draft: -10 },
    ],
  });
  const cone = outputOf(rCone, 'ex').brep;
  const coneSideIds = cone.faces.filter(f => f.analytic?.kind === 'cone').map(f => f.id);
  assert.ok(coneSideIds.length >= 2);

  const off = offsetSurfaceSheet({ brep: cone, faces: coneSideIds, distance: 2 });
  const chk = checkBrep(off.brep, { strict: true });
  assert.equal(chk.valid, true, `offset cone strict check failed: ${chk.issues.join('; ')}`);
  assert.equal(off.brep.shells.length, 1, 'G1 conical frustum side faces must stitch into 1 shell');

  const capped = capSurfaceSheet({ brep: off.brep, mode: 'solid' });
  const capChk = checkBrep(capped.brep, { strict: true });
  assert.equal(capChk.valid, true, `capped offset cone strict check failed: ${capChk.issues.join('; ')}`);
  assert.equal(capped.brep.shells.length, 1);
  assert.equal(capped.brep.shells[0].closed, true);
});
