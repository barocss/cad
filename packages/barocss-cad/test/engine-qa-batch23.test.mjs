import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dxfToSketchCurves,
  solveGcs2D,
  evaluateCadPart,
  measureMinClearance,
  transformBrep,
  booleanAnalytic,
} from '../dist/index.js';
import { createAssembly, flattenAssembly } from '../dist/assembly/index.js';
import { createBoxBrep, createCylinderBrep } from '../dist/api/index.js';

test('#4461: flattenAssembly rejects exponential shared subassembly DAG with HIERARCHY error instead of OOM', () => {
  const box = createBoxBrep(1, 1, 1);
  let child = createAssembly('A0').addPart('p0', box);
  for (let i = 1; i <= 22; i++) {
    child = createAssembly(`A${i}`)
      .addSubassembly('c1', child)
      .addSubassembly('c2', child);
  }

  const t0 = performance.now();
  assert.throws(
    () => flattenAssembly(child),
    (err) => err && err.code === 'HIERARCHY' && /maxFlattenedLeaves|budget/i.test(String(err.message)),
  );
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 2000, `expected fast HIERARCHY rejection, took ${elapsedMs.toFixed(1)}ms`);

  // Deep linear chain beyond maxDepth is also cleanly rejected with HIERARCHY.
  let deep = createAssembly('D0').addPart('p0', box);
  for (let i = 1; i <= 70; i++) {
    deep = createAssembly(`D${i}`).addSubassembly('c', deep);
  }
  assert.throws(
    () => flattenAssembly(deep),
    (err) => err && err.code === 'HIERARCHY' && /maxDepth/i.test(String(err.message)),
  );

  // Small legitimate diamond DAG succeeds cleanly.
  const leaf = createAssembly('L').addPart('p0', box);
  const root = createAssembly('R').addSubassembly('c1', leaf).addSubassembly('c2', leaf);
  const flat = flattenAssembly(root);
  assert.equal(flat.leaves.length, 2);
});

test('#4483: dxfToSketchCurves rejects non-monotonic and degenerate SPLINE knot vectors with BAD_ENTITY', () => {
  const nonMonoDxf = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'SPLINE', '8', '0', '70', '0', '71', '3', '72', '8', '73', '4',
    '40', '1', '40', '0.5', '40', '0.2', '40', '0', '40', '1', '40', '1', '40', '1', '40', '1',
    '10', '0', '20', '0', '10', '10', '20', '10', '10', '20', '20', '10', '10', '30', '20', '0',
    '0', 'ENDSEC', '0', 'EOF', '',
  ].join('\n');

  assert.throws(
    () => dxfToSketchCurves(nonMonoDxf),
    (err) => err && err.code === 'BAD_ENTITY' && /non-decreasing/i.test(String(err.message)),
  );

  const degenerateDomainDxf = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'SPLINE', '8', '0', '70', '0', '71', '3', '72', '8', '73', '4',
    '40', '0', '40', '0', '40', '0', '40', '0', '40', '0', '40', '0', '40', '0', '40', '0',
    '10', '0', '20', '0', '10', '10', '20', '10', '10', '20', '20', '10', '10', '30', '20', '0',
    '0', 'ENDSEC', '0', 'EOF', '',
  ].join('\n');

  assert.throws(
    () => dxfToSketchCurves(degenerateDomainDxf),
    (err) => err && err.code === 'BAD_ENTITY' && /degenerate/i.test(String(err.message)),
  );
});

test('#4476: solveGcs2D does not falsely converge on degenerate curvature-line-spline (zero-length line) or curvature-spline-spline (cusp)', () => {
  const rA = solveGcs2D({
    points: [
      { id: 'l0', x: 0, y: 0, fixed: true },
      { id: 'l1', x: 0, y: 0, fixed: true },
      { id: 's0', x: 10, y: 0, fixed: true },
      { id: 's1', x: 15, y: 10, fixed: true },
      { id: 's2', x: 25, y: -20, fixed: true },
      { id: 's3', x: 30, y: 0, fixed: true },
    ],
    lines: [{ id: 'L', startPointId: 'l0', endPointId: 'l1' }],
    splines: [{ id: 'S', controlPointIds: ['s0', 's1', 's2', 's3'] }],
    constraints: [{ id: 'c1', kind: 'curvature-line-spline', lineId: 'L', splineId: 'S', end: 'start' }],
  });
  assert.equal(rA.converged, false);
  assert.ok(rA.maxResidual >= 0.9, `expected non-zero degeneracy penalty, got ${rA.maxResidual}`);

  const rB = solveGcs2D({
    points: [
      { id: 'a0', x: 0, y: 0, fixed: true },
      { id: 'a1', x: 3, y: 0, fixed: true },
      { id: 'a2', x: 7, y: 0, fixed: true },
      { id: 'a3', x: 10, y: 0, fixed: true },
      { id: 'b0', x: 10, y: 0, fixed: true },
      { id: 'b1', x: 10, y: 0 },
      { id: 'b2', x: 20, y: 25, fixed: true },
      { id: 'b3', x: 30, y: 0, fixed: true },
    ],
    splines: [
      { id: 'SA', controlPointIds: ['a0', 'a1', 'a2', 'a3'] },
      { id: 'SB', controlPointIds: ['b0', 'b1', 'b2', 'b3'] },
    ],
    constraints: [{ id: 'c1', kind: 'curvature-spline-spline', splineA: 'SA', endA: 'end', splineB: 'SB', endB: 'start' }],
  });
  // Must not falsely converge with residual=0 at the cusp; either refuses convergence with positive residual or escapes the cusp.
  const b1 = rB.points.find(p => p.id === 'b1');
  const handleLen = Math.hypot(b1.x - 10, b1.y - 0);
  if (rB.converged) {
    assert.ok(handleLen > 1e-6, `converged while still at cusp (handleLen=${handleLen})`);
  } else {
    assert.ok(rB.maxResidual > 1e-6, `expected non-zero residual when unconverged, got ${rB.maxResidual}`);
  }
});

test('#4439: measureMinClearance reports accurate clearance (no false interference) on coaxial bore/ring + shaft at R_shaft = 0.8 * R_bore', () => {
  // Hollow cylinder (bore R=50, outer R=80, H=30) + coaxial shaft (R=40, H=50) -> exact radial clearance 10.0 mm.
  const outer = createCylinderBrep(80, 30);
  const bore = transformBrep(createCylinderBrep(50, 40), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, -5] });
  const ring = booleanAnalytic(outer, bore, 'difference');
  const shaft = transformBrep(createCylinderBrep(40, 50), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, -10] });

  const c10 = measureMinClearance(ring, shaft);
  assert.equal(c10.interfering, false, `expected clear coaxial bore+shaft, got interfering=true`);
  assert.ok(c10.minClearanceMm > 9.5 && c10.minClearanceMm < 10.5, `expected ~10mm clearance, got ${c10.minClearanceMm}`);

  // Also verify 2mm clearance at R_bore=10, R_shaft=8.
  const outer2 = createCylinderBrep(16, 15);
  const bore2 = transformBrep(createCylinderBrep(10, 25), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, -5] });
  const ring2 = booleanAnalytic(outer2, bore2, 'difference');
  const shaft2 = transformBrep(createCylinderBrep(8, 25), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, -5] });

  const c2 = measureMinClearance(ring2, shaft2);
  assert.equal(c2.interfering, false);
  assert.ok(c2.minClearanceMm > 1.8 && c2.minClearanceMm < 2.2, `expected ~2mm clearance, got ${c2.minClearanceMm}`);

  // True containment (small box completely inside big box) is still detected as interfering.
  const big = createBoxBrep(40, 40, 40);
  const small = transformBrep(createBoxBrep(10, 10, 10), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [15, 15, 15] });
  const inside = measureMinClearance(big, small);
  assert.equal(inside.interfering, true);
  assert.equal(inside.minClearanceMm, 0);
});

test('#4440: measureMinClearance ignores flush oblique mitre contact (0 mm^3 overlap) and respects touchToleranceMm', () => {
  // Two large extruded prisms sharing an exact oblique 60-deg mitre plane (Area ~ 1600 mm^2, 0 mm^3 overlap).
  const resA = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's1', kind: 'sketch', profile: 'polygon', points: [[0, 0], [300, 0], [300 - 40 / Math.tan(Math.PI / 3), 40], [0, 40]] },
      { id: 'e1', kind: 'extrude', sketch: 's1', height: 40 },
    ],
  });
  const resB = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's2', kind: 'sketch', profile: 'polygon', points: [[300, 0], [300 - 300 * Math.cos(Math.PI / 3), 300 * Math.sin(Math.PI / 3)], [300 - 300 * Math.cos(Math.PI / 3) - 40 * Math.sin(Math.PI / 3), 300 * Math.sin(Math.PI / 3) - 40 * Math.cos(Math.PI / 3)], [300 - 40 / Math.tan(Math.PI / 3), 40]] },
      { id: 'e2', kind: 'extrude', sketch: 's2', height: 40 },
    ],
  });
  const bA = resA.outputs[0].brep;
  const bB = resB.outputs[0].brep;
  const cl = measureMinClearance(bA, bB, { touchToleranceMm: 0.1 });
  assert.equal(cl.interfering, false, `expected flush 60-deg mitre not to interfere, got ${JSON.stringify(cl)}`);
  assert.ok(cl.minClearanceMm <= 0.1, `expected near-zero flush clearance, got ${cl.minClearanceMm}`);
});
