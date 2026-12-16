import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applySplitLine,
  booleanAnalytic,
  booleanTolerant,
  BrepError,
  brepMassProperties,
  buildTwistLawSweepSolid,
  capSurfaceSheet,
  CapSurfaceError,
  checkBrep,
  evaluateCadPart,
  lineCurve,
  measureMinClearance,
  offsetSurfaceSheet,
  ruledSurface,
} from '../dist/index.js';
import { createBoxBrep, createCylinderBrep, part, selectFaces } from '../dist/api/index.js';
import * as asm from '../dist/assembly/index.js';

test('#4343: twisted bilinear (degree 1x1) patches route to NURBS boolean instead of misclassifying as plane', () => {
  const line = lineCurve('l', [0, 0, 0], [30, 0, 0]);
  const tw = buildTwistLawSweepSolid({
    id: 'tw',
    spineCurve: line,
    profile: { kind: 'rectangle', widthMM: 6, heightMM: 4 },
    twistLaw: { kind: 'linear', startAngleDeg: 0, endAngleDeg: 90 },
    startScale: 1,
    endScale: 1,
    stationCount: 6,
    capped: true,
  }).brep;
  assert.equal(checkBrep(tw, { strict: true }).valid, true);

  const box = createBoxBrep(10, 10, 10, { origin: [10, -5, -5] });
  const uni = booleanAnalytic(tw, box, 'union', 'tw_uni');
  assert.equal(checkBrep(uni, { strict: true }).valid, true);
  assert.ok(brepMassProperties(uni, 1).volume > brepMassProperties(box, 1).volume);

  const diff = booleanTolerant(tw, box, 'difference', 'tw_diff');
  assert.equal(checkBrep(diff.brep, { strict: true }).valid, true);
  assert.ok(brepMassProperties(diff.brep, 1).volume > 100);
});

test('#4353: applySplitLine across multiple faces succeeds even after ID regeneration on first face', () => {
  const cyl = createCylinderBrep(15, 40, { id: 'cyl' });
  const sideFaces = cyl.faces.filter(f => f.surface?.degreeU === 2).map(f => f.id);
  assert.ok(sideFaces.length >= 2, 'expected >= 2 cylindrical side faces');

  const res = applySplitLine(cyl, {
    mode: 'intersection',
    faces: sideFaces,
    plane: { origin: [0, 0, 20], normal: [0, 0, 1] },
  });
  assert.equal(res.valid, true);
  assert.equal(res.splitFaceCount, sideFaces.length);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(res.volumeAfter - res.volumeBefore) / res.volumeBefore < 1e-6);
});

test('#4326: capSurfaceSheet mode=solid refuses coplanar zero-volume annular sheet instead of promoting to degenerate solid', () => {
  const box = createBoxBrep(30, 20, 10);
  const topSheet = offsetSurfaceSheet({
    brep: box,
    faces: selectFaces(box).top().names(),
    distance: 0,
  }).brep;
  const rs = ruledSurface({
    chain: { brep: topSheet, edges: topSheet.edges.map(e => e.name ?? e.id) },
    directionMode: 'tangent',
    length: 12,
    draftAngle: 0,
    cornerMode: 'miter',
  });
  assert.throws(
    () => capSurfaceSheet({ brep: rs.brep, mode: 'solid' }),
    err => err instanceof CapSurfaceError && err.code === 'GEOMETRY' && /zero volume/i.test(err.message),
  );
});

test('#4323: measureMinClearance throws structured BrepError(INPUT) on null or empty B-rep inputs', () => {
  const box = createBoxBrep(10, 10, 10);
  for (const [a, b] of [
    [null, box],
    [box, null],
    [{}, box],
    [box, {}],
    [{ faces: [], vertices: [] }, box],
  ]) {
    assert.throws(
      () => measureMinClearance(a, b),
      err => err instanceof BrepError && err.code === 'INPUT',
    );
    assert.throws(
      () => asm.measureMinClearance(a, b),
      err => err instanceof BrepError && err.code === 'INPUT',
    );
  }
});

test('#4319: flattenAssembly does not leak subassembly-local fixed:true as world-fixed when mounted fixed:false', () => {
  const sub = asm.createAssembly('CarriageGrounded')
    .addPart('carriage', createBoxBrep(15, 10, 10), { fixed: true })
    .addPart('finger', createCylinderBrep(3, 18), { transform: { position: [7.5, 5, 10] } });

  const root = asm.createAssembly('StageB')
    .addPart('rail', createBoxBrep(70, 20, 10), { fixed: true })
    .addSubassembly('head', sub, { fixed: false, transform: { position: [0, 5, 12] } })
    .addMate({
      id: 'sl',
      kind: 'slider',
      targetA: { part: 'rail', origin: [0, 10, 12], axis: [1, 0, 0] },
      targetB: { part: 'head/carriage', origin: [0, 5, 0], axis: [1, 0, 0] },
      travelMm: 20,
    });

  const solved = asm.solveAssembly(root);
  assert.equal(solved.ok, true, `expected ok:true, got status=${solved.status} residual=${solved.residualMm}`);
  assert.ok(solved.residualMm < 1e-3);
  const carriagePose = solved.poses['head/carriage'];
  const fingerPose = solved.poses['head/finger'];
  assert.ok(carriagePose && fingerPose);
  assert.ok(Math.abs(carriagePose.position[0] - 20) < 0.05, `carriage x=${carriagePose.position[0]} expected ~20`);
  assert.ok(Math.abs(fingerPose.position[0] - 27.5) < 0.05, `finger must rigidly follow carriage (x=${fingerPose.position[0]})`);
});

test('#4349: Part.offsetFace offsets planar top face on a vertically filleted box cleanly', () => {
  const res = part('repro_offset')
    .box({ w: 50, d: 40, h: 20 })
    .fillet(b => b.edges().vertical(), { radius: 3 })
    .offsetFace(b => b.faces().top(), { distance: 5 });

  const brep = evaluateCadPart(res.doc).outputs[0].brep;
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `offsetFace failed strict check: ${chk.issues.map(i => i.message).join('; ')}`);
  const zMax = Math.max(...brep.vertices.map(v => v.point[2]));
  assert.ok(Math.abs(zMax - 25) < 1e-4, `expected zMax=25, got ${zMax}`);
  const expectedVol = (50 * 40 - (4 - Math.PI) * 3 * 3) * 25;
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(vol - expectedVol) / expectedVol < 1e-5, `vol=${vol} vs expected=${expectedVol}`);
});
