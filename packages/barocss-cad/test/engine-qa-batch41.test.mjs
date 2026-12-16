import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  brepSurfaceArea,
  capSurfaceSheet,
  checkBrep,
  exportIGES,
  importGeneralIGESAsBrep,
  offsetSurfaceSheet,
  revolveSurfaceSheet,
} from '../dist/index.js';
import {
  createBoxBrep,
  createCylinderBrep,
} from '../dist/api/index.js';

test('#4318: offsetSurfaceSheet on G1-adjacent cylinder walls merges into 1 shell and caps into exact solid', () => {
  const cyl = createCylinderBrep(20, 40);
  const cylFaceIds = cyl.faces
    .filter(f => f.surface.degreeU > 1 || f.surface.degreeV > 1)
    .map(f => f.id);
  assert.equal(cylFaceIds.length, 2, 'cylinder should have 2 half-cylinder side faces');

  const off = offsetSurfaceSheet({ brep: cyl, faces: cylFaceIds, distance: 3.0 });
  const offCheck = checkBrep(off.brep, { strict: true });
  assert.equal(offCheck.valid, true, `offset sheet strict check failed: ${offCheck.issues.join('; ')}`);
  assert.equal(off.brep.shells.length, 1, 'G1 tangent half-cylinder offset faces must share seam edges in 1 shell');
  assert.equal(off.brep.edges.length, 6, '2 half-cylinders stitched along 2 vertical seams have 6 edges');

  const capped = capSurfaceSheet({ brep: off.brep, mode: 'solid' });
  const capCheck = checkBrep(capped.brep, { strict: true });
  assert.equal(capCheck.valid, true, `capped offset cylinder strict check failed: ${capCheck.issues.join('; ')}`);
  assert.equal(capped.brep.shells.length, 1);
  assert.equal(capped.brep.shells[0].closed, true);

  const mass = brepMassProperties(capped.brep, 1);
  const expectedVol = Math.PI * 23 * 23 * 40;
  assert.ok(
    Math.abs(mass.volume - expectedVol) / expectedVol < 1e-4,
    `expected volume ~${expectedVol.toFixed(2)}, got ${mass.volume.toFixed(2)}`,
  );
});

test('#4318: offsetSurfaceSheet on sharp orthogonal box faces keeps diverging shells separate and valid', () => {
  const box = createBoxBrep(20, 20, 20);
  const f0 = box.faces[0].id;
  const f2 = box.faces[2].id;
  const off = offsetSurfaceSheet({ brep: box, faces: [f0, f2], distance: 3.0 });
  const chk = checkBrep(off.brep, { strict: true });
  assert.equal(chk.valid, true, `sharp box offset strict check failed: ${chk.issues.join('; ')}`);
  assert.equal(off.brep.faces.length, 2);
  assert.equal(off.brep.shells.length, 2, 'diverging sharp offset faces must not be falsely merged');
});

test('#4329: importGeneralIGESAsBrep uses exact iso-parametric NURBS boundaries for single curved Type 128 face', () => {
  const cyl = createCylinderBrep(10, 20);
  const halfSurf = { ...cyl.faces[2].surface, id: 'half_cyl' };
  const { iges } = exportIGES(
    { version: 0, name: 'half_cyl', lengthUnit: 'mm', objects: [halfSurf] },
    ['half_cyl'],
  );
  const rt = importGeneralIGESAsBrep(iges, { idPrefix: 'rt' });
  const chk = checkBrep(rt.brep, { strict: true });
  assert.equal(chk.valid, true, `half_cyl strict check failed: ${chk.issues.join('; ')}`);
  assert.equal(rt.brep.faces.length, 1);
  assert.equal(rt.brep.shells.length, 1);

  const area = brepSurfaceArea(rt.brep);
  const expectedArea = Math.PI * 10 * 20;
  assert.ok(
    Math.abs(area - expectedArea) / expectedArea < 1e-4,
    `expected half-cyl area ~${expectedArea.toFixed(2)}, got ${area.toFixed(2)}`,
  );
});

test('#4329: importGeneralIGESAsBrep sews curved multi-face cylinder and 360-deg revolved vase with exact area', () => {
  const cyl = createCylinderBrep(10, 20);
  const sideSurfs = cyl.faces
    .filter(f => f.surface.degreeU > 1 || f.surface.degreeV > 1)
    .map((f, i) => ({ ...f.surface, id: `side_${i}` }));
  const { iges: igesSide } = exportIGES(
    { version: 0, name: 'cyl_side', lengthUnit: 'mm', objects: sideSurfs },
    sideSurfs.map(s => s.id),
  );
  const rtSide = importGeneralIGESAsBrep(igesSide, { idPrefix: 'side' });
  const chkSide = checkBrep(rtSide.brep, { strict: true });
  assert.equal(chkSide.valid, true, `cyl side strict check failed: ${chkSide.issues.join('; ')}`);
  assert.equal(rtSide.brep.shells.length, 1);
  assert.equal(rtSide.sewnEdgeCount, 2);
  const expectedCylSideArea = 2 * Math.PI * 10 * 20;
  assert.ok(Math.abs(brepSurfaceArea(rtSide.brep) - expectedCylSideArea) / expectedCylSideArea < 1e-4);

  const profileCurve = {
    kind: 'curve',
    id: 'prof',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[10, 0, 0], [16, 0, 10], [10, 0, 20]],
    weights: [1, 1, 1],
  };
  const rev = revolveSurfaceSheet({
    curves: [profileCurve],
    axisOrigin: [0, 0, 0],
    axisDirection: [0, 0, 1],
    angleDeg: 360,
  });
  const revSurfs = rev.brep.faces.map((f, i) => ({ ...f.surface, id: `rv_${i}` }));
  const { iges: igesRev } = exportIGES(
    { version: 0, name: 'rev_vase', lengthUnit: 'mm', objects: revSurfs },
    revSurfs.map(s => s.id),
  );
  const rtRev = importGeneralIGESAsBrep(igesRev, { idPrefix: 'rev' });
  const chkRev = checkBrep(rtRev.brep, { strict: true });
  assert.equal(chkRev.valid, true, `revolved vase strict check failed: ${chkRev.issues.join('; ')}`);
  assert.equal(rtRev.brep.shells.length, 1);
  assert.equal(rtRev.sewnEdgeCount, 2);
  const expRevArea = brepSurfaceArea(rev.brep);
  assert.ok(Math.abs(brepSurfaceArea(rtRev.brep) - expRevArea) / expRevArea < 1e-4);
});

test('#4329: importGeneralIGESAsBrep partitions disconnected components into separate strict-valid shells', () => {
  const cyl = createCylinderBrep(10, 20);
  const allSurfs = cyl.faces.map((f, i) => ({ ...f.surface, id: `f_${i}` }));
  const { iges } = exportIGES(
    { version: 0, name: 'cyl_untrimmed', lengthUnit: 'mm', objects: allSurfs },
    allSurfs.map(s => s.id),
  );
  const rt = importGeneralIGESAsBrep(iges, { idPrefix: 'cyl' });
  const chk = checkBrep(rt.brep, { strict: true });
  assert.equal(chk.valid, true, `disconnected untrimmed IGES strict check failed: ${chk.issues.join('; ')}`);
  assert.equal(rt.brep.faces.length, 4);
  assert.equal(rt.brep.shells.length, 3, 'top cap, bottom cap, and sewn cylinder wall should be 3 separate connected shells');
});
