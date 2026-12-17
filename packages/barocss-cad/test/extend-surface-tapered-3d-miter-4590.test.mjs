import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TrimExtendError,
  booleanAnalytic,
  brepMassProperties,
  capSurfaceSheet,
  checkBrep,
  curveDomain,
  encodeBinaryStl,
  evaluateCurve,
  exportStep,
  extendSurfaceSheet,
  importStep,
  loftSurfaceSheet,
  validateBinaryStlMesh,
  sweepSurfaceSheet,
  tessellateBrep,
  validateExportMesh,
} from '../dist/index.js';
import { createBoxBrep, createCylinderBrep } from '../dist/api/index.js';
import { makeTwoDisjointOpenCups } from './helpers/adversarial-fixtures.mjs';

const mkLine = (p0, p1, id) => ({
  kind: 'curve',
  id,
  degree: 1,
  knots: [0, 0, 1, 1],
  controlPoints: [p0, p1],
  weights: [1, 1],
});

test('#4590: extendSurfaceSheet linear 3D corner miter stays exact on tapered tangent planes for solid capping and Boolean difference', () => {
  const profile = [
    mkLine([-10, -10, 0], [10, -10, 0], 'p0'),
    mkLine([10, -10, 0], [10, 10, 0], 'p1'),
    mkLine([10, 10, 0], [-10, 10, 0], 'p2'),
    mkLine([-10, 10, 0], [-10, -10, 0], 'p3'),
  ];
  const path = [mkLine([0, 0, 0], [0, 0, 30], 'sp')];

  const sw = sweepSurfaceSheet({ id: 'sw5', profile, path, endScale: 0.75 });
  const baseEdges = sw.brep.edges
    .filter((e) => e.curve.controlPoints.every((p) => Math.abs(p[2]) < 1e-2))
    .map((e) => e.id);
  assert.equal(baseEdges.length, 4);

  const distance = 8;
  const ext = extendSurfaceSheet({ id: 'sw5_e', brep: sw.brep, edges: baseEdges, distance, mode: 'linear' });

  // Exact analytic extended Z plane for taper slope alpha = atan(2.5 / 30):
  const expectedZ = -distance * Math.cos(Math.atan(2.5 / 30));
  const bottomOuterEdges = ext.brep.edges.filter((e) => {
    const [t0, t1] = curveDomain(e.curve);
    const pMid = evaluateCurve(e.curve, 0.5 * (t0 + t1));
    return pMid[2] < -5;
  });
  assert.equal(bottomOuterEdges.length, 4);
  for (const e of bottomOuterEdges) {
    const [t0, t1] = curveDomain(e.curve);
    for (let i = 0; i <= 8; i++) {
      const pt = evaluateCurve(e.curve, t0 + ((t1 - t0) * i) / 8);
      assert.ok(
        Math.abs(pt[2] - expectedZ) < 1e-6,
        `expected flat extended Z=${expectedZ}, got ${pt[2]} on edge ${e.id}`,
      );
    }
  }

  const cap = capSurfaceSheet({ id: 'sw5_c', brep: ext.brep, mode: 'solid' });
  assert.equal(cap.report.skippedNonPlanarLoops, 0);
  assert.equal(cap.report.closed, true);
  assert.equal(cap.report.solid, true);
  assert.equal(cap.report.faceCount, 10);
  assert.equal(checkBrep(cap.brep, { strict: true }).valid, true);

  const diff = booleanAnalytic(cap.brep, createCylinderBrep(5, 60, { origin: [0, 0, -15] }), 'difference');
  const diffCheck = checkBrep(diff, { strict: true });
  assert.equal(diffCheck.valid, true, JSON.stringify(diffCheck.issues));
  assert.ok(brepMassProperties(diff, 1).volume > 10000);
});

const mkRectLoop = (half, z, prefix) => [
  mkLine([-half, -half, z], [half, -half, z], `${prefix}_0`),
  mkLine([half, -half, z], [half, half, z], `${prefix}_1`),
  mkLine([half, half, z], [-half, half, z], `${prefix}_2`),
  mkLine([-half, half, z], [-half, -half, z], `${prefix}_3`),
];

test('#4609: extendSurfaceSheet blends 3D corner miter offsets without cubic NURBS control-point overshoot, preserving Boolean difference and Binary STL/STEP exports', () => {
  // Tapered ruled loft (40x40 at z=0 -> 24x24 at z=25) produces degree-3 NURBS boundary curves.
  const loft = loftSurfaceSheet({
    id: 'loft4609',
    sections: [mkRectLoop(20, 0, 'b'), mkRectLoop(12, 25, 't')],
    smooth: false,
  });
  const topEdges = loft.brep.edges
    .filter((e) => e.curve.controlPoints.every((p) => Math.abs(p[2] - 25) < 1e-2))
    .map((e) => e.id);
  assert.equal(topEdges.length, 4);

  const ext = extendSurfaceSheet({
    id: 'ext4609',
    brep: loft.brep,
    edges: topEdges,
    distance: 8,
    mode: 'linear',
  });
  assert.equal(checkBrep(ext.brep, { strict: true }).valid, true);

  // Outer degree-3 NURBS edges must NOT overshoot or fold back past the mitered corner coordinate (~9.5618 mm).
  const outerEdges = ext.brep.edges.filter((e) => e.id.includes('_eout_'));
  assert.equal(outerEdges.length, 4);
  for (const e of outerEdges) {
    const p0 = e.curve.controlPoints[0];
    const pN = e.curve.controlPoints[e.curve.controlPoints.length - 1];
    const maxCornerXY = Math.max(Math.abs(p0[0]), Math.abs(p0[1]), Math.abs(pN[0]), Math.abs(pN[1]));
    for (const cp of e.curve.controlPoints) {
      assert.ok(
        Math.abs(cp[0]) <= maxCornerXY + 1e-6 && Math.abs(cp[1]) <= maxCornerXY + 1e-6,
        `cubic outer edge ${e.id} overshot mitered corner ${maxCornerXY}: cp=${JSON.stringify(cp)}`,
      );
    }
  }

  const capped = capSurfaceSheet({ id: 'cap4609', brep: ext.brep, mode: 'solid' });
  assert.equal(capped.report.closed, true);
  assert.equal(capped.report.solid, true);
  assert.equal(checkBrep(capped.brep, { strict: true }).valid, true);

  // Downstream Boolean difference against an intersecting corner/wall box ([8, 0, 26], 16x16x12)
  const cutBox = createBoxBrep(16, 16, 12, { origin: [0, -8, 26] });
  const diff = booleanAnalytic(capped.brep, cutBox, 'difference', { id: 'diff4609' });
  const diffCheck = checkBrep(diff, { strict: true });
  assert.equal(diffCheck.valid, true, JSON.stringify(diffCheck.issues));

  // Tessellation + Binary STL Float32 round-trip must stay strictly watertight with zero degenerate/non-manifold triangles
  const mesh = tessellateBrep(diff);
  const stlGate = validateExportMesh(mesh.positions, mesh.indices, { format: 'stl' });
  assert.equal(stlGate.ok, true, JSON.stringify(stlGate.issues));
  const stlBytes = encodeBinaryStl(mesh.positions, mesh.indices);
  const binStlCheck = validateBinaryStlMesh(stlBytes);
  assert.equal(binStlCheck.ok, true, JSON.stringify(binStlCheck.issues));
  assert.equal(binStlCheck.isManifold, true);
  assert.equal(binStlCheck.isWatertight, true);
  assert.equal(binStlCheck.hasNoDegenerateTriangles, true);
  assert.equal(binStlCheck.metrics.nonManifoldEdgeCount, 0);
  assert.equal(binStlCheck.metrics.degenerateTriangleCount, 0);

  // STEP AP242 round-trip preserves strict validity and volume within 0.1%
  const origVol = brepMassProperties(diff, 1).volume;
  const reimported = importStep(exportStep(diff));
  assert.equal(checkBrep(reimported, { strict: true }).valid, true);
  const stepVol = brepMassProperties(reimported, 1).volume;
  assert.ok(Math.abs(stepVol - origVol) / origVol < 1e-3, `STEP volume drift: ${stepVol} vs ${origVol}`);
});

test('#4609 (Pillars 1, 2, 5): extendSurfaceSheet partitions multi-shell disjoint open cups, handles non-convex L-lofts, and refuses non-positive/NaN distances', () => {
  // Pillar 1: Multi-shell disjoint open cups
  const cups = makeTwoDisjointOpenCups();
  const loopById = new Map(cups.loops.map((l) => [l.id, l]));
  const ceById = new Map(cups.coedges.map((c) => [c.id, c]));
  const useCounts = new Map();
  for (const f of cups.faces) {
    for (const lid of f.loops) {
      for (const cid of loopById.get(lid).coedges) {
        const eid = ceById.get(cid).edge;
        useCounts.set(eid, (useCounts.get(eid) ?? 0) + 1);
      }
    }
  }
  const openEdgeIds = cups.edges.filter((e) => useCounts.get(e.id) === 1).map((e) => e.id);
  assert.equal(openEdgeIds.length, 8);
  const extCups = extendSurfaceSheet({ id: 'cups_ext', brep: cups, edges: openEdgeIds, distance: 4, mode: 'linear' });
  assert.equal(checkBrep(extCups.brep, { strict: true }).valid, true);
  assert.equal(extCups.brep.shells.length, 2, 'disjoint extended cups must stay in 2 separate connected shells');
  const cappedCups = capSurfaceSheet({ id: 'cups_cap', brep: extCups.brep, mode: 'solid' });
  assert.equal(cappedCups.brep.shells.length, 2);
  assert.equal(checkBrep(cappedCups.brep, { strict: true }).valid, true);

  // Pillar 2: Non-convex tapered L-profile loft extended in natural mode
  const mkL = (s, z, p) => [
    mkLine([0, 0, z], [20 * s, 0, z], `${p}0`),
    mkLine([20 * s, 0, z], [20 * s, 8 * s, z], `${p}1`),
    mkLine([20 * s, 8 * s, z], [8 * s, 8 * s, z], `${p}2`),
    mkLine([8 * s, 8 * s, z], [8 * s, 20 * s, z], `${p}3`),
    mkLine([8 * s, 20 * s, z], [0, 20 * s, z], `${p}4`),
    mkLine([0, 20 * s, z], [0, 0, z], `${p}5`),
  ];
  const lLoft = loftSurfaceSheet({ id: 'lloft', sections: [mkL(1, 0, 'lb'), mkL(0.8, 18, 'lt')], smooth: false });
  const lTopEdges = lLoft.brep.edges
    .filter((e) => e.curve.controlPoints.every((pt) => Math.abs(pt[2] - 18) < 1e-2))
    .map((e) => e.id);
  const lExt = extendSurfaceSheet({ id: 'lext', brep: lLoft.brep, edges: lTopEdges, distance: 5, mode: 'natural' });
  assert.equal(checkBrep(lExt.brep, { strict: true }).valid, true);

  // Pillar 5: Degenerate/non-finite parameters throw TrimExtendError('PARAMETER')
  for (const bad of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => extendSurfaceSheet({ brep: loftSurfaceSheet({ sections: [mkRectLoop(10, 0, 'x'), mkRectLoop(10, 10, 'y')] }).brep, side: 'v-max', distance: bad }),
      (err) => err instanceof TrimExtendError && err.refusal === 'PARAMETER',
    );
  }
});
