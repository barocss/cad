import test from 'node:test';
import assert from 'node:assert/strict';
import {
  solveXYCircularNumericalSketch,
  validateXYCircularNumericalSketch,
  solveXYNumericalSketch,
} from '../dist/index.js';
import { evaluate } from '../dist/sketch/xy-circular-numerical-sketch-solver-internal.js';

const baseCircularDoc = ({ points, segments = [], circles, constraints, branchGuards = [] }) => ({
  format: 'barocss-xy-circular-numerical-sketch',
  version: 0,
  profile: 'bounded-radius-interior-tangent-v0',
  id: 'circ_qual',
  lengthUnit: 'mm',
  angleUnit: 'rad',
  points: Object.entries(points).map(([id, position]) => ({ id, position })),
  segments: segments.map(([id, startPointId, endPointId]) => ({ id, startPointId, endPointId })),
  circles: circles.map(([id, centerPointId, radiusId, valueMM, seamId]) => ({
    id,
    centerPointId,
    radius: { id: radiusId, valueMM },
    seamId,
  })),
  constraints,
  branchGuards,
});

const pt = (res, id) => res.solution.points.find(p => p.id === id).position;
const rad = (res, id) => res.solution.radii.find(r => r.circleId === id).valueMM;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

test('controls: delivered linear length, signed angle, circle radius, and finite-line tangency remain exact', () => {
  const linear = solveXYNumericalSketch({
    format: 'barocss-xy-numerical-sketch',
    version: 0,
    profile: 'bounded-length-angle-v0',
    id: 'ctrl_lin',
    lengthUnit: 'mm',
    angleUnit: 'rad',
    points: [
      { id: 'A', position: [0, 0] },
      { id: 'B', position: [28, 1] },
      { id: 'C', position: [14, 24] },
    ],
    segments: [
      { id: 'ab', startPointId: 'A', endPointId: 'B' },
      { id: 'ac', startPointId: 'A', endPointId: 'C' },
    ],
    constraints: [
      { id: 'fa', kind: 'fixed', pointId: 'A', target: [0, 0] },
      { id: 'hab', kind: 'horizontal', segmentId: 'ab' },
      { id: 'lab', kind: 'length', segmentId: 'ab', length: 30 },
      { id: 'lac', kind: 'length', segmentId: 'ac', length: 20 },
      { id: 'ang', kind: 'signed-angle', segmentA: 'ab', segmentB: 'ac', angle: Math.PI / 3 },
    ],
    branchGuards: [],
  });
  assert.equal(linear.ok, true, JSON.stringify(linear.diagnostics));
  assert.equal(linear.report.localDegreesOfFreedom, 0);
  assert.ok(Math.abs(pt(linear, 'C')[0] - 10) < 1e-7);
  assert.ok(Math.abs(pt(linear, 'C')[1] - 10 * Math.sqrt(3)) < 1e-7);

  const circular = solveXYCircularNumericalSketch(baseCircularDoc({
    points: { A: [0, 0], B: [40, 0], O: [20, 12] },
    segments: [['ab', 'A', 'B']],
    circles: [['c1', 'O', 'r1', 9, 's1']],
    constraints: [
      { id: 'fa', kind: 'fixed', pointId: 'A', target: [0, 0] },
      { id: 'fb', kind: 'fixed', pointId: 'B', target: [40, 0] },
      { id: 'fo', kind: 'fixed', pointId: 'O', target: [20, 10] },
      { id: 'tan', kind: 'line-circle-tangent', segmentId: 'ab', circleId: 'c1', side: 'left' },
    ],
  }));
  assert.equal(circular.ok, true, JSON.stringify(circular.diagnostics));
  assert.equal(circular.report.localDegreesOfFreedom, 0);
  assert.ok(Math.abs(rad(circular, 'c1') - 10) < 1e-7);
  assert.deepEqual(validateXYCircularNumericalSketch(circular), circular.report);
});

test('circular solver: equal-length, equal-radius, and concentric relations converge with exact independent DOF', () => {
  const doc = baseCircularDoc({
    points: {
      P0: [0, 0],
      P1: [32, 2],
      P2: [14, 28],
      O1: [16, 11],
      O2: [18, 9],
    },
    segments: [
      ['s1', 'P0', 'P1'],
      ['s2', 'P0', 'P2'],
    ],
    circles: [
      ['c1', 'O1', 'r1', 5, 'seam1'],
      ['c2', 'O2', 'r2', 8, 'seam2'],
    ],
    constraints: [
      { id: 'f0', kind: 'fixed', pointId: 'P0', target: [0, 0] },
      { id: 'h1', kind: 'horizontal', segmentId: 's1' },
      { id: 'l1', kind: 'length', segmentId: 's1', length: 30 },
      { id: 'eqlen', kind: 'equal-length', segmentA: 's1', segmentB: 's2' },
      { id: 'ang', kind: 'signed-angle', segmentA: 's1', segmentB: 's2', angle: Math.PI / 3 },
      { id: 'fo1', kind: 'fixed', pointId: 'O1', target: [15, 10] },
      { id: 'conc', kind: 'concentric', circleA: 'c1', circleB: 'c2' },
      { id: 'rc1', kind: 'radius', circleId: 'c1', radiusMM: 6 },
      { id: 'eqrad', kind: 'equal-radius', circleA: 'c1', circleB: 'c2' },
    ],
  });

  // Unknowns: 5 points * 2 + 2 radii = 12. Independent scalar rows: 2+1+1+1+1+2+2+1+1 = 12 => DOF 0.
  const res = solveXYCircularNumericalSketch(doc);
  assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  assert.equal(res.report.unknownCount, 12);
  assert.equal(res.report.numericalRank, 12);
  assert.equal(res.report.localDegreesOfFreedom, 0);
  assert.equal(res.report.fullyConstrainedLocally, true);

  assert.ok(Math.abs(dist(pt(res, 'P0'), pt(res, 'P2')) - 30) < 1e-7);
  assert.ok(dist(pt(res, 'O1'), pt(res, 'O2')) < 1e-7);
  assert.ok(Math.abs(rad(res, 'c1') - 6) < 1e-7);
  assert.ok(Math.abs(rad(res, 'c2') - 6) < 1e-7);
  assert.deepEqual(validateXYCircularNumericalSketch(res), res.report);
});

test('circular solver: external and internal circle-circle tangency solve variable radii and centres with exact DOF', () => {
  // External tangency: C1 fixed at (0,0) with R1=10; C2 constrained on horizontal segment from C1 at (26, 0) with variable R2.
  const extDoc = baseCircularDoc({
    points: { O1: [0, 0], O2: [24, 1] },
    segments: [['cc', 'O1', 'O2']],
    circles: [
      ['c1', 'O1', 'r1', 10, 'seam1'],
      ['c2', 'O2', 'r2', 12, 'seam2'],
    ],
    constraints: [
      { id: 'f1', kind: 'fixed', pointId: 'O1', target: [0, 0] },
      { id: 'hcc', kind: 'horizontal', segmentId: 'cc' },
      { id: 'lcc', kind: 'length', segmentId: 'cc', length: 26 },
      { id: 'rc1', kind: 'radius', circleId: 'c1', radiusMM: 10 },
      { id: 'tan_ext', kind: 'circle-circle-tangent', circleA: 'c1', circleB: 'c2', tangency: 'external' },
    ],
  });
  // Unknowns: 2*2 + 2 = 6; rows: 2+1+1+1+1 = 6 => DOF 0, R2 must become 16 mm!
  const ext = solveXYCircularNumericalSketch(extDoc);
  assert.equal(ext.ok, true, JSON.stringify(ext.diagnostics));
  assert.equal(ext.report.localDegreesOfFreedom, 0);
  assert.ok(Math.abs(dist(pt(ext, 'O1'), pt(ext, 'O2')) - (rad(ext, 'c1') + rad(ext, 'c2'))) < 1e-7);
  assert.ok(Math.abs(rad(ext, 'c2') - 16) < 1e-7);
  assert.deepEqual(validateXYCircularNumericalSketch(ext), ext.report);

  // Internal tangency (rA > rB): C1 fixed at (0,0) R1=20, C2 at (12, 0) => R2 must become 8 mm!
  const intDoc = baseCircularDoc({
    points: { O1: [0, 0], O2: [12, 0] },
    circles: [
      ['c1', 'O1', 'r1', 20, 'seam1'],
      ['c2', 'O2', 'r2', 6, 'seam2'],
    ],
    constraints: [
      { id: 'f1', kind: 'fixed', pointId: 'O1', target: [0, 0] },
      { id: 'f2', kind: 'fixed', pointId: 'O2', target: [12, 0] },
      { id: 'rc1', kind: 'radius', circleId: 'c1', radiusMM: 20 },
      { id: 'tan_int', kind: 'circle-circle-tangent', circleA: 'c1', circleB: 'c2', tangency: 'internal' },
    ],
  });
  const intr = solveXYCircularNumericalSketch(intDoc);
  assert.equal(intr.ok, true, JSON.stringify(intr.diagnostics));
  assert.equal(intr.report.localDegreesOfFreedom, 0);
  assert.ok(Math.abs(rad(intr, 'c2') - 8) < 1e-7);
  assert.deepEqual(validateXYCircularNumericalSketch(intr), intr.report);

  // Internal tangency (rB > rA): C2 encloses C1, R2=25, distance=15 => R1 must become 10 mm!
  const intRevDoc = baseCircularDoc({
    points: { O1: [0, 0], O2: [15, 0] },
    circles: [
      ['c1', 'O1', 'r1', 8, 'seam1'],
      ['c2', 'O2', 'r2', 25, 'seam2'],
    ],
    constraints: [
      { id: 'f1', kind: 'fixed', pointId: 'O1', target: [0, 0] },
      { id: 'f2', kind: 'fixed', pointId: 'O2', target: [15, 0] },
      { id: 'rc2', kind: 'radius', circleId: 'c2', radiusMM: 25 },
      { id: 'tan_int', kind: 'circle-circle-tangent', circleA: 'c1', circleB: 'c2', tangency: 'internal' },
    ],
  });
  const intrRev = solveXYCircularNumericalSketch(intRevDoc);
  assert.equal(intrRev.ok, true, JSON.stringify(intrRev.diagnostics));
  assert.equal(intrRev.report.localDegreesOfFreedom, 0);
  assert.ok(Math.abs(rad(intrRev, 'c1') - 10) < 1e-7);
});

test('circular solver: analytic Jacobians match central finite differences for all new relations', () => {
  const doc = baseCircularDoc({
    points: { A: [1, 2], B: [11, 5], C: [-3, 7], D: [4, -6], O1: [2, 3], O2: [19, 11], O3: [22, 15] },
    segments: [['s1', 'A', 'B'], ['s2', 'C', 'D']],
    circles: [
      ['c1', 'O1', 'r1', 14, 'seam1'],
      ['c2', 'O2', 'r2', 6, 'seam2'],
      ['c3', 'O3', 'r3', 9, 'seam3'],
    ],
    constraints: [
      { id: 'eql', kind: 'equal-length', segmentA: 's1', segmentB: 's2' },
      { id: 'eqr', kind: 'equal-radius', circleA: 'c2', circleB: 'c3' },
      { id: 'conc', kind: 'concentric', circleA: 'c2', circleB: 'c3' },
      { id: 'text', kind: 'circle-circle-tangent', circleA: 'c1', circleB: 'c2', tangency: 'external' },
      { id: 'tint', kind: 'circle-circle-tangent', circleA: 'c1', circleB: 'c3', tangency: 'internal' },
    ],
  });
  const x = [...doc.points.flatMap(p => p.position), ...doc.circles.map(c => c.radius.valueMM)];
  const ev = evaluate(doc, x);
  const h = 1e-6;
  for (let row = 0; row < ev.residuals.length; row++) {
    for (let col = 0; col < x.length; col++) {
      const plus = [...x], minus = [...x];
      plus[col] += h;
      minus[col] -= h;
      const fd = (evaluate(doc, plus).residuals[row].residual - evaluate(doc, minus).residuals[row].residual) / (2 * h);
      assert.ok(
        Math.abs(fd - ev.jacobian[row][col]) < 1e-7,
        `row ${row} (${ev.residuals[row].constraintId}:${ev.residuals[row].component}) col ${col}: fd=${fd} vs analytic=${ev.jacobian[row][col]}`,
      );
    }
  }
});

test('circular solver: conflicting, degenerate, and malformed relation inputs are cleanly refused', () => {
  // Contradiction: centres fixed 50 mm apart, radii fixed 10 and 10, external tangent impossible.
  const conflict = solveXYCircularNumericalSketch(baseCircularDoc({
    points: { O1: [0, 0], O2: [50, 0] },
    circles: [
      ['c1', 'O1', 'r1', 10, 'seam1'],
      ['c2', 'O2', 'r2', 10, 'seam2'],
    ],
    constraints: [
      { id: 'f1', kind: 'fixed', pointId: 'O1', target: [0, 0] },
      { id: 'f2', kind: 'fixed', pointId: 'O2', target: [50, 0] },
      { id: 'r1c', kind: 'radius', circleId: 'c1', radiusMM: 10 },
      { id: 'r2c', kind: 'radius', circleId: 'c2', radiusMM: 10 },
      { id: 'tan', kind: 'circle-circle-tangent', circleA: 'c1', circleB: 'c2', tangency: 'external' },
    ],
  }));
  assert.equal(conflict.ok, false);
  assert.equal(conflict.diagnostics[0].code, 'NONCONVERGENCE');

  // Degenerate: internal tangency with equal radii.
  const eqInternal = solveXYCircularNumericalSketch(baseCircularDoc({
    points: { O1: [0, 0], O2: [10, 0] },
    circles: [
      ['c1', 'O1', 'r1', 10, 'seam1'],
      ['c2', 'O2', 'r2', 10, 'seam2'],
    ],
    constraints: [
      { id: 'tan', kind: 'circle-circle-tangent', circleA: 'c1', circleB: 'c2', tangency: 'internal' },
    ],
  }));
  assert.equal(eqInternal.ok, false);
  assert.equal(eqInternal.diagnostics[0].code, 'DEGENERATE_GEOMETRY');

  // Self-reference refused.
  const selfRef = solveXYCircularNumericalSketch(baseCircularDoc({
    points: { O1: [0, 0] },
    circles: [['c1', 'O1', 'r1', 10, 'seam1']],
    constraints: [{ id: 'bad', kind: 'concentric', circleA: 'c1', circleB: 'c1' }],
  }));
  assert.equal(selfRef.ok, false);
  assert.equal(selfRef.diagnostics[0].code, 'REFERENCE');

  // Unsupported tangency mode refused.
  const badMode = solveXYCircularNumericalSketch(baseCircularDoc({
    points: { O1: [0, 0], O2: [20, 0] },
    circles: [
      ['c1', 'O1', 'r1', 10, 'seam1'],
      ['c2', 'O2', 'r2', 10, 'seam2'],
    ],
    constraints: [{ id: 'bad', kind: 'circle-circle-tangent', circleA: 'c1', circleB: 'c2', tangency: 'crossing' }],
  }));
  assert.equal(badMode.ok, false);
  assert.equal(badMode.diagnostics[0].code, 'UNSUPPORTED');
});
