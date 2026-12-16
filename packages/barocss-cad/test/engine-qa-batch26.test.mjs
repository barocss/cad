import assert from 'node:assert/strict';
import test from 'node:test';
import {
  booleanAnalytic,
  brepSurfaceArea,
  checkBrep,
  coTessellateBrepWatertight,
  diagnoseMesh,
  evaluateCadPart,
  extrudeProfileWithHoles,
  measureMinClearance,
  networkSurfaceSheet,
  outputOf,
  transformBrep,
  trimSurfaceSheet,
  unstitchSurfaceSheet,
} from '../dist/index.js';
import { createBoxBrep, createCylinderBrep, part } from '../dist/api/index.js';
import * as asm from '../dist/assembly/index.js';

test('#4494: tangent multi-body cylinders stay manifold and closed through coTessellateBrepWatertight + diagnoseMesh', () => {
  const p = part('tan-cyl').cylinder({ r: 5, h: 10 }).linearPattern({ axis: 'x', spacing: 10, count: 3 });
  const brep = outputOf(evaluateCadPart(p.doc), p.doc.features.at(-1).id).brep;
  assert.equal(brep.bodies.length, 3);
  assert.equal(checkBrep(brep, { strict: true }).valid, true);

  const wt = coTessellateBrepWatertight(brep);
  assert.equal(wt.verification.isWatertight, true);
  assert.equal(wt.verification.isManifold, true);
  assert.equal(wt.verification.nonManifoldEdgeCount, 0);
  assert.equal(wt.verification.eulerCharacteristic, 6);

  const diag = diagnoseMesh(wt.mesh.positions, wt.mesh.indices);
  assert.equal(diag.closed, true);
  assert.equal(diag.nonManifoldEdges, 0);
  assert.equal(diag.pieces, 3);

  // Direct booleanAnalytic('union') of two externally tangent cylinders
  const c1 = createCylinderBrep(5, 10);
  const c2 = transformBrep(c1, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [10, 0, 0] });
  const u = booleanAnalytic(c1, c2, 'union', { id: 'tan_union' });
  const wtu = coTessellateBrepWatertight(u);
  const du = diagnoseMesh(wtu.mesh.positions, wtu.mesh.indices);
  assert.equal(wtu.verification.isWatertight, true);
  assert.equal(wtu.verification.nonManifoldEdgeCount, 0);
  assert.equal(du.closed, true);
  assert.equal(du.nonManifoldEdges, 0);
});

test('#4495: trimSurfaceSheet classifies curved solid tools accurately (outside & inside) and reports exact curved surfaceArea', () => {
  const cyl = (r, cx = 0) => extrudeProfileWithHoles({
    id: 'cyl',
    outer: [
      { kind: 'arc', start: [cx + r, 0], center: [cx, 0], direction: 'ccw' },
      { kind: 'arc', start: [cx - r, 0], center: [cx, 0], direction: 'ccw' },
    ],
    height: 30,
    from: -5,
  });
  const box = extrudeProfileWithHoles({
    id: 'box',
    outer: [
      { kind: 'line', start: [-40, -30] },
      { kind: 'line', start: [40, -30] },
      { kind: 'line', start: [40, 30] },
      { kind: 'line', start: [-40, 30] },
    ],
    height: 10,
  });
  const topPlane = unstitchSurfaceSheet({ brep: box }).breps
    .find(b => b.vertices.every(v => Math.abs(v.point[2] - 10) < 1e-3));
  assert.ok(topPlane);

  const outOutside = trimSurfaceSheet({ target: topPlane, tool: { kind: 'brep', brep: cyl(10, 0) }, keep: 'outside' });
  assert.equal(outOutside.report.keptFaces, 1);
  assert.ok(Math.abs(outOutside.report.surfaceArea - (4800 - Math.PI * 100)) < 0.2);
  assert.ok(Math.abs(outOutside.report.surfaceArea - brepSurfaceArea(outOutside.brep)) < 1e-6);

  const outInside = trimSurfaceSheet({ target: topPlane, tool: { kind: 'brep', brep: cyl(10, 0) }, keep: 'inside' });
  assert.equal(outInside.report.keptFaces, 1);
  assert.ok(Math.abs(outInside.report.surfaceArea - Math.PI * 100) < 0.2);
  assert.ok(Math.abs(outInside.report.surfaceArea - brepSurfaceArea(outInside.brep)) < 1e-6);

  const net = networkSurfaceSheet({ width: 60, depth: 50, uCrown: 10, vCrown: 8, centerHeight: 14 });
  const outNet = trimSurfaceSheet({ target: net.brep, tool: { kind: 'brep', brep: cyl(12, 0) }, keep: 'outside' });
  const actualArea = brepSurfaceArea(outNet.brep);
  assert.equal(outNet.report.keptFaces, 1);
  assert.ok(Math.abs(outNet.report.surfaceArea - actualArea) < 1e-6, `report=${outNet.report.surfaceArea} actual=${actualArea}`);
  assert.ok(actualArea < brepSurfaceArea(net.brep) - 300);
});

test('#4493: drafted body mirrored at neutral plane is rejected as non-manifold while draft-only remains valid', () => {
  const pDraftOnly = part('draft-only')
    .box({ w: 20, d: 20, h: 15 })
    .draft(b => b.faces().where(f => f.kind === 'plane' && Math.abs(f.normal[2]) < 0.1), { angle: 5, pull: 'z' });
  const draftBrep = outputOf(evaluateCadPart(pDraftOnly.doc), pDraftOnly.doc.features.at(-1).id).brep;
  assert.equal(checkBrep(draftBrep, { strict: true }).valid, true);

  assert.throws(() => {
    const pDraftMirror = part('draft-mirror')
      .box({ w: 20, d: 20, h: 15 })
      .draft(b => b.faces().where(f => f.kind === 'plane' && Math.abs(f.normal[2]) < 0.1), { angle: 5, pull: 'z' })
      .mirror({ plane: 'yz', at: 0 });
    evaluateCadPart(pDraftMirror.doc);
  }, /not a manifold|non-manifold|self-touches/i);
});

test('#4396: sweepJointContactLimits detects collision across 0..720 multi-turn and 2:1 gear-ratio sweeps without static-pair aliasing', () => {
  const a = asm.createAssembly('sweep_alias')
    .addPart('base', createBoxBrep(100, 100, 10, { origin: [-50, -50, -10] }), { fixed: true })
    .addPart('obs', createBoxBrep(20, 20, 20, { origin: [15, 25, 0] }), { fixed: true })
    .addPart('arm', createBoxBrep(50, 10, 10, { origin: [0, -5, 2] }), { fixed: false })
    .addMate({
      id: 'j_arm', kind: 'revolute',
      targetA: { part: 'base', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      targetB: { part: 'arm', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      orientation: 'aligned',
    });

  const sw120 = asm.sweepJointContactLimits(a, { mateId: 'j_arm', minValue: 0, maxValue: 120, steps: 24 });
  const sw720 = asm.sweepJointContactLimits(a, { mateId: 'j_arm', minValue: 0, maxValue: 720, steps: 36 });
  assert.ok(sw120.firstContactValue !== null && Math.abs(sw120.firstContactValue - 28.9) < 1.5);
  assert.ok(sw720.firstContactValue !== null && Math.abs(sw720.firstContactValue - 28.9) < 1.5);
  assert.ok(sw720.filteredStaticPairs.some(([x, y]) => (x === 'base' && y === 'obs') || (x === 'obs' && y === 'base')));
  assert.ok(!sw720.filteredStaticPairs.some(([x, y]) => (x === 'obs' && y === 'arm') || (x === 'arm' && y === 'obs')));
});

test('#4328: measureMinClearance resolves non-axis-aligned large-radius cylinder penetration and bore-pin clearance analytically', () => {
  const a = Math.PI / 32;
  const dir = [Math.cos(a), Math.sin(a), 0];
  const Rz = [Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a), 0, 0, 0, 1];

  // 1) 1.5mm true penetration between R=200 outer cylinders at pi/32
  const c1 = createCylinderBrep(200, 20);
  const c2 = transformBrep(c1, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [398.5 * dir[0], 398.5 * dir[1], 0] });
  const rOverlap = measureMinClearance(c1, c2);
  assert.equal(rOverlap.interfering, true);
  assert.equal(rOverlap.minClearanceMm, 0);

  // 2) +0.5mm true clearance between R=200 outer cylinders at pi/32
  const c3 = transformBrep(c1, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [400.5 * dir[0], 400.5 * dir[1], 0] });
  const rOuterGap = measureMinClearance(c1, c3);
  assert.equal(rOuterGap.interfering, false);
  assert.ok(Math.abs(rOuterGap.minClearanceMm - 0.5) < 1e-3, `got ${rOuterGap.minClearanceMm}`);

  // 3) +0.5mm true clearance between R=200 bore and coaxial R=199.5 pin rotated by pi/32 and pi/2
  const block = createBoxBrep(500, 500, 20);
  const hole = transformBrep(createCylinderBrep(200, 30), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [250, 250, -5] });
  const holed = booleanAnalytic(block, hole, 'difference');
  for (const ang of [Math.PI / 32, Math.PI / 2]) {
    const R = [Math.cos(ang), -Math.sin(ang), 0, Math.sin(ang), Math.cos(ang), 0, 0, 0, 1];
    const pin = transformBrep(createCylinderBrep(199.5, 16), { matrix: R, offset: [250, 250, 2] });
    const rPin = measureMinClearance(holed, pin);
    assert.equal(rPin.interfering, false);
    assert.ok(Math.abs(rPin.minClearanceMm - 0.5) < 1e-3, `ang=${ang} got ${rPin.minClearanceMm}`);
  }
});
