import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  assertValidBrep,
  checkBrep,
  splitFaceAlongIsocline,
  booleanAnalytic,
  brepMassProperties,
  fullRoundFillet,
  coTessellateBrepWatertight,
  verifyWatertightCoTessellation,
} from '../dist/index.js';
import { part, Location } from '../dist/api/index.js';

function evalTree(features) {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features,
  });
  return res.outputs[res.outputs.length - 1].brep;
}

test('#4465: splitFaceAlongIsocline on pre-numbered cylinder face (#1/#2) produces flat unique names and succeeds in subsequent booleanAnalytic difference', () => {
  const [cyl] = evaluateCadPart(part().cylinder({ r: 15, h: 30 }).doc).outputs;
  const [box] = evaluateCadPart(
    part().box({ w: 10, d: 10, h: 10 }).moved(Location.at([5, 5, 5])).doc,
  ).outputs;

  const sp = splitFaceAlongIsocline(cyl.brep, 'extrude1.side0#1', [1, 0, 0]);
  assertValidBrep(sp.brep, { strict: true });

  // No double #N#M suffix should be generated.
  for (const f of sp.brep.faces) {
    assert.ok(
      !f.name || !/#\d+#\d+/.test(f.name),
      `expected flat piece name without double suffix, got ${f.name}`,
    );
  }
  const names = sp.brep.faces.map(f => f.name).filter(Boolean);
  assert.equal(new Set(names).size, names.length, 'split face names must be unique');

  // Subsequent boolean difference must succeed cleanly without name-collision rejection.
  const diff = booleanAnalytic(sp.brep, box.brep, 'difference', { id: 'sub1' });
  assertValidBrep(diff, { strict: true });
  const volCyl = brepMassProperties(cyl.brep, 1).volume;
  const volDiff = brepMassProperties(diff, 1).volume;
  assert.ok(volDiff < volCyl - 500 && volDiff > volCyl - 1100, `unexpected cut volume ${volDiff} vs ${volCyl}`);

  // Even a second nested split on the newly created piece must also stay flat and boolean-safe.
  const sp2 = splitFaceAlongIsocline(sp.brep, sp.pieces[0].name, [1, 1, 0]);
  assertValidBrep(sp2.brep, { strict: true });
  for (const f of sp2.brep.faces) {
    assert.ok(!f.name || !/#\d+#\d+/.test(f.name), `nested split produced double suffix: ${f.name}`);
  }
  const diff2 = booleanAnalytic(sp2.brep, box.brep, 'difference', { id: 'sub2' });
  assertValidBrep(diff2, { strict: true });
});

test('#4466: variable-radius fillet at far coordinates ([9920], [9940], [9950]) clamps chainPath parameters cleanly without knot-domain crash', () => {
  for (const coord of [9920, 9940, 9950]) {
    const p = part()
      .box({ w: 40, d: 30, h: 20 })
      .moved(Location.at([coord, coord, coord]))
      .fillet(b => b.edges().atZ(coord + 20).first(), { radius: 2, endRadius: 5 });

    const res = evaluateCadPart(p.doc);
    const brep = res.outputs[0].brep;
    const report = checkBrep(brep, { strict: true });
    assert.equal(report.valid, true, `far-coord [${coord}] variable fillet check failed: ${report.issues.join('; ')}`);
    const vol = brepMassProperties(brep, 1).volume;
    assert.ok(vol > 23000 && vol < 24000, `unexpected volume at [${coord}]: ${vol}`);
  }
});

test('#4467: fullRoundFillet on drafted (5 deg) rectangular tab handles C0 interior knots safely without unhandled KernelError', () => {
  const body = evalTree([
    { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] },
    { id: 'e1', kind: 'extrude', sketch: 's1', height: 30, draft: 5 },
  ]);
  assertValidBrep(body, { strict: true });

  const sideX = body.faces.find(f => f.analytic?.kind === 'plane' && f.analytic.normal[0] > 0.8);
  const sideYp = body.faces.find(f => f.analytic?.kind === 'plane' && f.analytic.normal[1] > 0.8);
  const sideYm = body.faces.find(f => f.analytic?.kind === 'plane' && f.analytic.normal[1] < -0.8);
  assert.ok(sideX && sideYp && sideYm);

  const out = fullRoundFillet(body, {
    centerFace: sideX.name,
    sideFaceA: sideYp.name,
    sideFaceB: sideYm.name,
  });
  assertValidBrep(out.brep, { strict: true });
  assert.ok(out.brep.faces.length >= 6);
  const cot = coTessellateBrepWatertight(out.brep);
  assert.equal(cot.verification.isWatertight, true);
  assert.equal(cot.verification.tJunctionCount, 0);
});

test('#4468: point-tangent orthogonal tori union preserves disjoint shell topology and watertight zero-T-junction co-tessellation', () => {
  const t1 = evalTree([
    { id: 's1', kind: 'sketch', profile: 'circle', center: [35, 0], radius: 10, plane: { origin: [0, 0, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] } },
    { id: 'tor1', kind: 'revolve', sketch: 's1', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ]);
  const t2 = evalTree([
    { id: 's2', kind: 'sketch', profile: 'circle', center: [35, 0], radius: 10, plane: { origin: [20, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'tor2', kind: 'revolve', sketch: 's2', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ]);

  const u = booleanAnalytic(t1, t2, 'union');
  assertValidBrep(u, { strict: true });
  assert.equal(u.shells.length, 2);

  const cot = coTessellateBrepWatertight(u);
  assert.equal(cot.verification.isWatertight, true);
  assert.equal(cot.verification.isManifold, true);
  assert.equal(cot.verification.tJunctionCount, 0);
  assert.equal(cot.verification.openBoundaryEdgeCount, 0);
  // Two disjoint genus-1 tori: Euler characteristic = 0 + 0 = 0 (no cross-shell pinch weld).
  assert.equal(cot.verification.eulerCharacteristic, 0);

  // Standalone re-verification on the returned mesh must also preserve shell separation.
  const recheck = verifyWatertightCoTessellation(cot.mesh);
  assert.equal(recheck.isWatertight, true);
  assert.equal(recheck.tJunctionCount, 0);
  assert.equal(recheck.eulerCharacteristic, 0);

  // Real T-junction on an open/cracked mesh is still strictly detected.
  const crackedPositions = new Float64Array([
    0, 0, 0,   // 0
    2, 0, 0,   // 1
    1, 0, 0,   // 2 (midpoint T-junction vertex on edge 0-1)
    1, 2, 0,   // 3
    1, -2, 0,  // 4
  ]);
  const crackedIndices = new Uint32Array([
    0, 1, 3,   // unsplit top triangle (edge 0-1)
    0, 4, 2,   // split bottom-left triangle
    2, 4, 1,   // split bottom-right triangle
  ]);
  const crackedReport = verifyWatertightCoTessellation({
    positions: crackedPositions,
    normals: new Float64Array(crackedPositions.length),
    indices: crackedIndices,
    triangleFaceIds: ['f0', 'f1', 'f1'],
    faces: [],
    edges: [],
  });
  assert.equal(crackedReport.isWatertight, false);
  assert.ok(crackedReport.tJunctionCount >= 1, `expected T-junction detection, got ${crackedReport.tJunctionCount}`);
});
