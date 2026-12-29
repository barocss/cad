import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateQuadQualityGate,
  isMeshBrepError,
  measureQuadConversionQuality,
  pairTrianglesToQuads,
  QUAD_GATE_BLOCKING_DEFECTS,
  QUAD_GATE_WARNING_DEFECTS,
  runQuadConversionWithGate,
  tessellateBrep,
} from '../dist/index.js';
import * as meshSubpath from '../dist/mesh/index.js';
import { makeNonFiniteValues, makeTwoDisjointOpenCups } from './helpers/adversarial-fixtures.mjs';

/** A 20 x 10 x 5 box whose faces are 5 mm square grids (28 quads = 56 triangles), wound outward. */
function gridBox() {
  const P = [], I = [], at = new Map();
  const v = (x, y, z) => {
    const k = `${x},${y},${z}`;
    let i = at.get(k);
    if (i === undefined) { i = P.length / 3; P.push(x, y, z); at.set(k, i); }
    return i;
  };
  const quad = (a, b, c, d) => I.push(a, b, c, a, c, d);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) quad(v(5 * i, 5 * j, 5), v(5 * i + 5, 5 * j, 5), v(5 * i + 5, 5 * j + 5, 5), v(5 * i, 5 * j + 5, 5));
  for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) quad(v(5 * i, 5 * j, 0), v(5 * i, 5 * j + 5, 0), v(5 * i + 5, 5 * j + 5, 0), v(5 * i + 5, 5 * j, 0));
  for (let i = 0; i < 4; i++) {
    quad(v(5 * i, 0, 0), v(5 * i + 5, 0, 0), v(5 * i + 5, 0, 5), v(5 * i, 0, 5));
    quad(v(5 * i, 10, 0), v(5 * i, 10, 5), v(5 * i + 5, 10, 5), v(5 * i + 5, 10, 0));
  }
  for (let j = 0; j < 2; j++) {
    quad(v(0, 5 * j, 0), v(0, 5 * j, 5), v(0, 5 * j + 5, 5), v(0, 5 * j + 5, 0));
    quad(v(20, 5 * j, 0), v(20, 5 * j + 5, 0), v(20, 5 * j + 5, 5), v(20, 5 * j, 5));
  }
  return { P: Float64Array.from(P), I: Uint32Array.from(I) };
}

function addBox(P, I, c, h) {
  const b = P.length / 3;
  for (let k = 0; k < 8; k++) P.push(c[0] + (k & 1 ? h : -h), c[1] + (k & 2 ? h : -h), c[2] + (k & 4 ? h : -h));
  for (const [a, e, f, d] of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) {
    I.push(b + a, b + e, b + f, b + a, b + f, b + d);
  }
}

function buildDefectiveBox() {
  const { P: baseP, I: baseI } = gridBox();
  const P = Array.from(baseP);
  const I = Array.from(baseI);
  // 1. Cut a 10x5 hole in the top face (4 triangles removed)
  I.splice(6 * 1, 6);
  I.splice(6 * 2, 6);
  // 2. Flip 2 triangles for inconsistent winding
  for (const t of [10, 22]) {
    const tmp = I[3 * t + 1];
    I[3 * t + 1] = I[3 * t + 2];
    I[3 * t + 2] = tmp;
  }
  // 3. Attach a non-manifold fin triangle on an existing edge
  const apex = P.length / 3;
  P.push(2.5, 2.5, 9);
  I.push(I[0], I[1], apex);
  // 4. Add 2 loose unreferenced vertices (warning defect)
  P.push(100, 100, 100, -50, -50, -50);
  return { P: Float64Array.from(P), I: Uint32Array.from(I) };
}

test('quad quality gate exports are exposed on both root barrel and @barocss/cad/mesh subpath', () => {
  assert.equal(typeof meshSubpath.evaluateQuadQualityGate, 'function');
  assert.equal(typeof meshSubpath.runQuadConversionWithGate, 'function');
  assert.equal(typeof meshSubpath.pairTrianglesToQuads, 'function');
  assert.equal(typeof meshSubpath.measureQuadConversionQuality, 'function');
  assert.deepEqual([...QUAD_GATE_BLOCKING_DEFECTS].sort(), ['boundaryEdges', 'holes', 'inconsistentEdges', 'nonManifoldEdges', 'selfIntersections']);
  assert.deepEqual([...QUAD_GATE_WARNING_DEFECTS].sort(), ['degenerateTriangles', 'duplicateTriangles', 'floaters', 'looseVertices']);
});

test('(d) clean closed mesh converts directly with zero extra confirmation step (repaired: false, 28/28 quads, 0 deviation)', () => {
  const { P, I } = gridBox();
  const res = runQuadConversionWithGate(P, I);
  assert.equal(res.status, 'converted');
  assert.equal(res.repaired, false);
  assert.equal(res.repairReport, null);
  assert.deepEqual(res.blockingDefects, []);
  assert.deepEqual(res.warningDefects, []);
  assert.equal(res.conversionQuality.quadCount, 28);
  assert.equal(res.conversionQuality.residualTriangles, 0);
  assert.equal(res.conversionQuality.nonManifoldAfter, 0);
  assert.ok(res.conversionQuality.maxDeviationMm < 1e-12, `deviation=${res.conversionQuality.maxDeviationMm}`);
  assert.equal(res.result.faces.length, 28);

  // Un-indexed STL-style triangle soup of the same clean box also fast-paths directly to 28 exact quads
  const soup = new Float64Array(I.length * 3);
  for (let i = 0; i < I.length; i++) {
    const v = I[i];
    soup[3 * i] = P[3 * v]; soup[3 * i + 1] = P[3 * v + 1]; soup[3 * i + 2] = P[3 * v + 2];
  }
  const soupRes = runQuadConversionWithGate(soup, null);
  assert.equal(soupRes.status, 'converted');
  assert.equal(soupRes.repaired, false);
  assert.equal(soupRes.conversionQuality.quadCount, 28);
  assert.equal(soupRes.conversionQuality.residualTriangles, 0);
  assert.equal(soupRes.conversionQuality.nonManifoldAfter, 0);
  assert.ok(soupRes.conversionQuality.maxDeviationMm < 1e-12);

  // Clean closed topology + warning-only loose vertices (incl. distant 1e8 outlier) still fast-paths and surfaces warningDefects
  const withLoose = Float64Array.from([...P, 1e8, 0, 0, 99, -20, 5]);
  const warnRes = runQuadConversionWithGate(withLoose, I);
  assert.equal(warnRes.status, 'converted');
  assert.equal(warnRes.repaired, false);
  assert.equal(warnRes.warningDefects.length, 1);
  assert.equal(warnRes.warningDefects[0].kind, 'looseVertices');
  assert.equal(warnRes.warningDefects[0].count, 2);
  assert.equal(warnRes.conversionQuality.quadCount, 28);
  assert.equal(warnRes.conversionQuality.nonManifoldAfter, 0);
});

test('(a) mesh with holes, non-manifold edge, and flipped winding blocks with defect list and repair proposal without running conversion', () => {
  const { P, I } = buildDefectiveBox();
  let convertCalled = false;
  const res = runQuadConversionWithGate(P, I, {
    convert: () => { convertCalled = true; return { positions: new Float64Array(0), faces: [] }; },
  });
  assert.equal(convertCalled, false, 'converter must never be called when blocking defects exist and autoRepair is false');
  assert.equal(res.status, 'blocked');
  assert.equal(res.repaired, false);
  const blockKinds = new Set(res.blockingDefects.map(d => d.kind));
  assert.ok(blockKinds.has('holes'), `missing holes in ${[...blockKinds]}`);
  assert.ok(blockKinds.has('boundaryEdges'), `missing boundaryEdges in ${[...blockKinds]}`);
  assert.ok(blockKinds.has('nonManifoldEdges'), `missing nonManifoldEdges in ${[...blockKinds]}`);
  assert.ok(blockKinds.has('inconsistentEdges'), `missing inconsistentEdges in ${[...blockKinds]}`);
  assert.ok(res.warningDefects.some(d => d.kind === 'looseVertices' && d.count === 2));
  assert.equal(res.repairProposal.canAutoRepair, true);
  assert.deepEqual(res.repairProposal.unrepairableDefects, []);
  assert.equal(res.repairProposal.suggestedSteps.fins, true);
  assert.equal(res.repairProposal.suggestedSteps.orient, true);
  assert.equal(res.repairProposal.suggestedSteps.fill, true);
  assert.equal(res.repairProposal.suggestedSteps.removeLooseVertices, true);

  // evaluateQuadQualityGate matches blocked verdict
  const evalOnly = evaluateQuadQualityGate(P, I);
  assert.equal(evalOnly.passed, false);
  assert.equal(evalOnly.repairProposal?.canAutoRepair, true);
});

test('(b) accepting autoRepair: true non-destructively repairs original mesh, re-diagnoses, converts, and reports conversionQuality', () => {
  const { P, I } = buildDefectiveBox();
  const origPSnapshot = Float64Array.from(P);
  const origISnapshot = Uint32Array.from(I);
  const stages = [];

  const res = runQuadConversionWithGate(P, I, {
    autoRepair: true,
    progress: s => stages.push(s),
  });

  // Strict non-destructive guarantee: caller buffers are byte-for-byte unchanged
  assert.deepEqual(P, origPSnapshot, 'original positions must never be mutated');
  assert.deepEqual(I, origISnapshot, 'original indices must never be mutated');

  assert.equal(res.status, 'converted');
  assert.equal(res.repaired, true);
  assert.ok(stages.length > 0, 'repair progress stages recorded');
  assert.equal(res.preDiagnosis.closed, false);
  assert.equal(res.postDiagnosis.closed, true);
  assert.equal(res.postDiagnosis.holes.length, 0);
  assert.equal(res.postDiagnosis.nonManifoldEdges, 0);
  assert.equal(res.postDiagnosis.inconsistentEdges, 0);
  assert.equal(res.postDiagnosis.looseVertices, 0);
  assert.ok(res.repairReport.holesFilled >= 1);
  assert.ok(res.repairReport.finsRemoved >= 1);
  assert.ok(res.repairReport.flipped >= 2);
  assert.equal(res.repairReport.looseVerticesRemoved, 2);
  assert.ok(res.repairedPositions && res.repairedIndices);
  assert.ok(res.conversionQuality.quadCount >= 24, `expected >= 24 quads, got ${res.conversionQuality.quadCount}`);
  assert.equal(res.conversionQuality.nonManifoldAfter, 0);
  assert.ok(res.conversionQuality.maxDeviationMm < 1e-9, `deviation=${res.conversionQuality.maxDeviationMm}`);
});

test('(c) unrepairable self-intersecting mesh halts with blocked_after_repair listing remaining selfIntersections', () => {
  const { P: baseP, I: baseI } = gridBox();
  const P = Array.from(baseP), I = Array.from(baseI);
  addBox(P, I, [10, 5, 5], 2); // crosses the top face

  // Without autoRepair -> blocked with canAutoRepair: false and unrepairableDefects: ['selfIntersections']
  const blocked = runQuadConversionWithGate(P, I);
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.repairProposal.canAutoRepair, false);
  assert.deepEqual(blocked.repairProposal.unrepairableDefects, ['selfIntersections']);

  // With autoRepair: true -> repairs what it can, re-diagnoses, and halts cleanly before conversion
  let convertCalled = false;
  const afterRepair = runQuadConversionWithGate(P, I, {
    autoRepair: true,
    convert: () => { convertCalled = true; return { positions: new Float64Array(0), faces: [] }; },
  });
  assert.equal(convertCalled, false, 'converter must not run when self-intersections remain after repair');
  assert.equal(afterRepair.status, 'blocked_after_repair');
  assert.equal(afterRepair.repaired, true);
  assert.ok(afterRepair.remainingBlockingDefects.some(d => d.kind === 'selfIntersections' && d.count > 0 && d.repairable === false));
  assert.equal(afterRepair.postDiagnosis.selfIntersections > 0, true);
  assert.equal(afterRepair.repairProposal.canAutoRepair, false);
});

test('multi-shell open cups (Pillar 1) block on 2 holes, then autoRepair closes both shells and converts to manifold quads', () => {
  const cups = tessellateBrep(makeTwoDisjointOpenCups());
  const blocked = runQuadConversionWithGate(cups.positions, cups.indices);
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.preDiagnosis.holes.length, 2);
  assert.equal(blocked.repairProposal.canAutoRepair, true);

  const repaired = runQuadConversionWithGate(cups.positions, cups.indices, { autoRepair: true });
  assert.equal(repaired.status, 'converted');
  assert.equal(repaired.repaired, true);
  assert.equal(repaired.postDiagnosis.closed, true);
  assert.equal(repaired.postDiagnosis.pieces, 2);
  assert.equal(repaired.conversionQuality.nonManifoldAfter, 0);
  assert.ok(repaired.conversionQuality.quadCount > 0);
});

test('custom converter deviation measurement and loose-only / non-finite admission guards', () => {
  const { P, I } = gridBox();
  // Custom converter that perturbs all vertices by +0.25 mm in Z -> maxDeviationMm accurately reports ~0.25 mm
  const shifted = runQuadConversionWithGate(P, I, {
    convert: ({ positions, indices }) => {
      const qm = pairTrianglesToQuads(positions, indices);
      const moved = Float64Array.from(qm.positions);
      for (let i = 2; i < moved.length; i += 3) moved[i] += 0.25;
      return { positions: moved, faces: qm.faces };
    },
  });
  assert.equal(shifted.status, 'converted');
  assert.ok(Math.abs(shifted.conversionQuality.maxDeviationMm - 0.25) < 1e-6, `got ${shifted.conversionQuality.maxDeviationMm}`);
  // Direct measureQuadConversionQuality agrees
  const direct = measureQuadConversionQuality(shifted.result, P, I);
  assert.ok(Math.abs(direct.maxDeviationMm - 0.25) < 1e-6);

  // Loose-vertices-only mesh (0 triangles) must never falsely report status === 'converted'
  const looseOnly = [1, 2, 3, 4, 5, 6];
  const loBlocked = runQuadConversionWithGate(looseOnly, []);
  assert.equal(loBlocked.status, 'blocked');
  assert.equal(loBlocked.repairProposal.canAutoRepair, false);
  const loAfter = runQuadConversionWithGate(looseOnly, [], { autoRepair: true });
  assert.equal(loAfter.status, 'blocked_after_repair');

  // Non-finite coordinates, weldDistance, and maxDihedralDeg refused cleanly
  for (const bad of makeNonFiniteValues()) {
    assert.throws(() => runQuadConversionWithGate(P, I, { weldDistance: bad }), e => isMeshBrepError(e));
  }
  for (const badAngle of [Number.NaN, Number.POSITIVE_INFINITY, -1, 180, 200]) {
    assert.throws(() => runQuadConversionWithGate(P, I, { maxDihedralDeg: badAngle }), e => isMeshBrepError(e));
  }
  const badPos = Float64Array.from(P);
  badPos[0] = Number.NaN;
  assert.throws(() => runQuadConversionWithGate(badPos, I), e => isMeshBrepError(e));

  // Direct pairTrianglesToQuads Pillar-3 admission guards
  const triPos = Float64Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.throws(
    () => pairTrianglesToQuads(triPos, Uint32Array.from([0, 1])),
    e => isMeshBrepError(e) && /three vertices per triangle/.test(e.message),
  );
  assert.throws(
    () => pairTrianglesToQuads(Float64Array.from([0, 0, 0, 1, 0]), Uint32Array.from([0, 1, 0])),
    e => isMeshBrepError(e) && /three numbers per vertex/.test(e.message),
  );
  for (const badCoord of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => pairTrianglesToQuads(Float64Array.from([badCoord, 0, 0, 1, 0, 0, 0, 1, 0]), Uint32Array.from([0, 1, 2])),
      e => isMeshBrepError(e) && /finite/.test(e.message),
    );
  }
  for (const badIdx of [[0, 1, 99], [-1, 1, 2], [0, 1.5, 2], [0, Number.NaN, 2]]) {
    assert.throws(
      () => pairTrianglesToQuads(triPos, badIdx),
      e => isMeshBrepError(e) && /index out of range/.test(e.message),
    );
  }
});
