import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeGcsDofNullspace,
  auditBrepContract,
  assertBrepContract,
  evaluateCadPart,
  outputOf,
  growVertexTolerance,
} from '../dist/index.js';

function evalPartBrep(features, outputId) {
  const snap = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
  const out = outputOf(snap, outputId);
  assert.ok(out && out.brep);
  return out.brep;
}

test('SolveSpace 2D Sketch Nullspace: classifies 0/1/2 DOF points, exact 1D tangent directions, and eliminates QR-pivot false negatives', () => {
  // Case 1: Fixed pivot p0=(0,0), point p1=(10,0) at distance 10 from p0 -> p1 has EXACTLY 1 DOF along vertical tangent [0, ±1]!
  const pendulum = {
    points: [
      { id: 'p0', x: 0, y: 0, fixed: true },
      { id: 'p1', x: 10, y: 0 },
    ],
    lines: [{ id: 'L1', startPointId: 'p0', endPointId: 'p1' }],
    constraints: [{ id: 'c1', kind: 'distance', pointA: 'p0', pointB: 'p1', value: 10 }],
  };
  const pendRep = analyzeGcsDofNullspace(pendulum);
  assert.equal(pendRep.dof, 1);
  assert.equal(pendRep.nullspaceModes.length, 1);
  const p1State = pendRep.pointStates.find(s => s.pointId === 'p1');
  assert.equal(p1State.status, 'under-constrained');
  assert.equal(p1State.freeDof, 1, 'pendulum tip has exactly 1 DOF');
  assert.equal(p1State.freeDirections.length, 1);
  // Tangent at (10, 0) on circle radius 10 about (0, 0) MUST be vertical [0, ±1]!
  assert.ok(Math.abs(p1State.freeDirections[0][0]) < 1e-6);
  assert.ok(Math.abs(Math.abs(p1State.freeDirections[0][1]) - 1) < 1e-6);

  // Case 2: Coupled rigid bar floating freely (NO fixed points, distance(pA, pB) = 20):
  // BOTH pA and pB MUST be reported as under-constrained (true nullspace eliminates QR pivot false negatives!)
  const floatingBar = {
    points: [
      { id: 'pA', x: 0, y: 0 },
      { id: 'pB', x: 20, y: 0 },
    ],
    lines: [{ id: 'L1', startPointId: 'pA', endPointId: 'pB' }],
    constraints: [{ id: 'c1', kind: 'distance', pointA: 'pA', pointB: 'pB', value: 20 }],
  };
  const floatRep = analyzeGcsDofNullspace(floatingBar);
  assert.equal(floatRep.dof, 3, '2D rigid bar has 3 DOF (tx, ty, rot)');
  assert.deepEqual([...floatRep.trueUnderConstrainedPointIds].sort(), ['pA', 'pB']);
  assert.equal(floatRep.pointStates.find(s => s.pointId === 'pA').freeDof, 2);
  assert.equal(floatRep.pointStates.find(s => s.pointId === 'pB').freeDof, 2);

  // Case 3: Fully constrained 3-4-5 triangle + unconstrained circle radius
  const triAndCirc = {
    points: [
      { id: 'a', x: 0, y: 0, fixed: true },
      { id: 'b', x: 30, y: 0 },
      { id: 'c', x: 0, y: 40 },
    ],
    lines: [
      { id: 'ab', startPointId: 'a', endPointId: 'b' },
      { id: 'bc', startPointId: 'b', endPointId: 'c' },
      { id: 'ca', startPointId: 'c', endPointId: 'a' },
    ],
    circles: [{ id: 'cir1', centerPointId: 'a', radius: 10 }],
    constraints: [
      { id: 'h1', kind: 'horizontal', lineId: 'ab' },
      { id: 'd1', kind: 'distance', pointA: 'a', pointB: 'b', value: 30 },
      { id: 'd2', kind: 'distance', pointA: 'a', pointB: 'c', value: 40 },
      { id: 'd3', kind: 'distance', pointA: 'b', pointB: 'c', value: 50 },
    ],
  };
  const triRep = analyzeGcsDofNullspace(triAndCirc);
  assert.equal(triRep.dof, 1, 'triangle locked (0 DOF), circle radius free (+1 DOF)');
  assert.deepEqual([...triRep.fullyConstrainedPointIds].sort(), ['b', 'c']);
  assert.deepEqual(triRep.trueUnderConstrainedPointIds, []);
  assert.equal(triRep.circleStates[0].radiusConstrained, false);
});

test('Fornjot/Truck Topological-Geometric Contract Audit: verifies Euler genus, watertightness, and blocks silent tolerance growth', () => {
  // 1. Clean box (genus 0) and bored plate (genus 1 -> 1 through-hole!)
  const box = evalPartBrep([
    { id: 'sk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [40, 0], [40, 30], [0, 30]] },
    { id: 'b', kind: 'extrude', sketch: 'sk', height: 20 },
  ], 'b');
  const boxAudit = assertBrepContract(box);
  assert.equal(boxAudit.passed, true);
  assert.equal(boxAudit.euler.watertight, true);
  assert.equal(boxAudit.euler.genus, 0);
  assert.equal(boxAudit.toleranceLedger.silentGrowthEntities.length, 0);

  const bored = evalPartBrep([
    { id: 'sk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [40, 0], [40, 30], [0, 30]] },
    { id: 'b', kind: 'extrude', sketch: 'sk', height: 20 },
    { id: 'h', kind: 'hole', target: 'b', center: [20, 15], radius: 5 },
  ], 'h');
  const boredAudit = assertBrepContract(bored, { beforeBrep: box });
  assert.equal(boredAudit.passed, true);
  assert.equal(boredAudit.euler.genus, 1, 'single through-hole plate must have Euler genus 1');

  // 2. Silent tolerance growth (inflating vertex tolerance to 0.01 mm WITHOUT a toleranceGrowth record) MUST FAIL audit!
  const silentMutated = {
    ...box,
    vertices: box.vertices.map((v, i) => (i === 0 ? { ...v, tolerance: 0.01 } : v)),
  };
  const silentReport = auditBrepContract(silentMutated, { beforeBrep: box, baselineToleranceMM: 1e-4 });
  assert.equal(silentReport.passed, false, 'silent tolerance growth without reason must fail contract audit');
  assert.equal(silentReport.toleranceLedger.silentGrowthEntities.length, 1);
  assert.ok(silentReport.violations.some(v => v.includes('SILENT_TOLERANCE_GROWTH')));

  // 3. Justified tolerance growth via growVertexTolerance (within ceiling 0.05 mm) PASSES audit with ledger record!
  const justified = {
    ...box,
    vertices: box.vertices.map((v, i) =>
      i === 0 ? growVertexTolerance(v, 0.005, { measuredGapMM: 0.005, reason: 'explicit test healing bridge' }) : v,
    ),
  };
  const justReport = auditBrepContract(justified, { beforeBrep: box, baselineToleranceMM: 1e-4, maxAllowedToleranceMM: 0.05 });
  assert.equal(justReport.passed, true, `justified growth within ceiling must pass: ${justReport.violations.join('; ')}`);
  assert.equal(justReport.toleranceLedger.justifiedGrowthRecordCount, 1);
  assert.equal(justReport.toleranceLedger.silentGrowthEntities.length, 0);

  // 4. Tolerance exceeding maxAllowedToleranceMM ceiling MUST FAIL even if justified!
  const overCeiling = {
    ...box,
    vertices: box.vertices.map((v, i) =>
      i === 0 ? growVertexTolerance(v, 0.25, { measuredGapMM: 0.25, reason: 'excessive gap' }) : v,
    ),
  };
  const ceilReport = auditBrepContract(overCeiling, { maxAllowedToleranceMM: 0.05 });
  assert.equal(ceilReport.passed, false);
  assert.ok(ceilReport.violations.some(v => v.includes('TOLERANCE_CEILING')));
});
