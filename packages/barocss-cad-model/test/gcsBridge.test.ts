import test from 'node:test';
import assert from 'node:assert/strict';
import {
  polygonToGcsSketch,
  solvePolygonWithGcs,
  diagnoseSketchWithGcs,
  type Polygon,
} from '../src/sketch';

test('#1546 Phase 2: gcsBridge converts Polygon with HV/lengths/bulged arc, drags at 60fps, and diagnoses DOF', () => {
  // Rectangular profile with a tangent semicircular right end (bulge = 1)
  const slotPoly: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [
      [0, 0],
      [20, 0],
      [20, 10],
      [0, 10],
    ],
    bulges: [0, 1, 0, 0],
    hv: { h: [0, 2], v: [3] },
    radii: { 1: 5 },
    tangents: [1, 2],
  };

  const sketch = polygonToGcsSketch(slotPoly);
  assert.equal(sketch.arcs?.length, 1);
  assert.equal(sketch.lines?.length, 3);

  const diag = diagnoseSketchWithGcs(slotPoly);
  assert.ok(diag);
  assert.equal(diag.converged, true);
  assert.ok(diag.dof >= 1, `expected under-constrained width DOF >= 1, got ${diag.dof}`);

  // Interactive soft-drag stretching width from 20 -> 28 while preserving R=5 semicircle and HV
  const dragged = solvePolygonWithGcs(slotPoly, { pointIndex: 1, target: [28, 0], weight: 1e-2 });
  assert.equal(dragged.gcs.converged, true, `maxResidual=${dragged.gcs.maxResidual}`);
  assert.ok(dragged.elapsedMs < 16.6, `expected <16.6ms drag frame, got ${dragged.elapsedMs}ms`);
  assert.ok(dragged.shape.points[1][0] > 23, `expected dragged x > 23, got ${dragged.shape.points[1][0]}`);
  assert.ok(Math.abs(dragged.shape.points[1][1]) < 1e-6);
  assert.ok(Math.abs(dragged.shape.points[2][1] - 10) < 1e-5);
});

test('#5323 gcsBridge duplicate HV constraint does not double-subtract DOF and reports redundancy', () => {
  const baseRect: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [20, 0], [20, 10], [0, 10]],
    hv: { h: [0], v: [] },
  };
  const dupRect: Polygon = {
    ...baseRect,
    hv: { h: [0, 0], v: [] },
  };
  const dBase = diagnoseSketchWithGcs(baseRect);
  const dDup = diagnoseSketchWithGcs(dupRect);
  assert.ok(dBase && dDup);
  assert.equal(dDup.dof, dBase.dof, 'duplicate horizontal must not reduce DOF');
  assert.equal(dDup.status, 'over-constrained');
  assert.equal(dDup.redundantConstraintIds.length, 1);
});

test('#5433 polygonToGcsSketch translates equalRadii, concentric, angle & circle rules and rejects non-finite/out-of-bounds inputs', () => {
  // Concentric annular sector polygon: two arcs sharing center (0, 0) + two radial straight edges
  const sector: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [
      [10, 0],
      [0, 10],
      [0, 20],
      [20, 0],
    ],
    bulges: [Math.tan(Math.PI / 8), 0, -Math.tan(Math.PI / 8), 0],
    equalRadii: [[0, 2]],
    concentric: [[0, 2]],
    rules: [
      { kind: 'angle', a: 1, b: 3, value: 90 },
      // Malformed/adversarial rules that must be filtered out instead of leaking NaN/Infinity/p99
      { kind: 'fix', point: 1, at: [Number.NaN, 0] },
      { kind: 'distance', a: 0, b: 2, value: Number.POSITIVE_INFINITY },
      { kind: 'fix', point: 99, at: [10, 10] },
      { kind: 'distance', a: 0, b: 99, value: 15 },
    ],
  };

  const sketch = polygonToGcsSketch(sector);
  const kinds = sketch.constraints.map(c => c.kind);
  assert.ok(kinds.includes('equal-length'), 'equalRadii must translate to arc radius equal-length constraint');
  assert.ok(kinds.includes('coincident'), 'concentric must translate to arc center coincident constraint');
  assert.ok(kinds.includes('angle'), 'angle rule must translate to GCS angle constraint');

  // Zero leaked NaN/Infinity or out-of-bounds pointIds
  for (const c of sketch.constraints) {
    assert.ok(!c.id.startsWith('rule_fix_'), `invalid fix rule leaked: ${JSON.stringify(c)}`);
    assert.ok(!c.id.startsWith('rule_dist_'), `invalid distance rule leaked: ${JSON.stringify(c)}`);
    for (const v of Object.values(c)) {
      if (typeof v === 'number') assert.ok(Number.isFinite(v), `non-finite constraint value leaked in ${JSON.stringify(c)}`);
    }
  }

  // Circle rules (cconc + ctan) translate cleanly to concentric + tangent-line-circle
  const plateWithCircles: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [100, 0], [100, 80], [0, 80]],
    hv: { h: [0, 2], v: [1, 3] },
    lengths: { 0: 100, 1: 80 },
    circles: [
      { c: [40, 40], r: 15 },
      { c: [55, 50], r: 8 },
    ],
    rules: [
      { kind: 'cconc', a: 0, b: 1 },
      { kind: 'ctan', edge: 0, circle: 0 },
    ],
  };
  const circSketch = polygonToGcsSketch(plateWithCircles);
  assert.equal(circSketch.circles?.length, 2);
  assert.ok(circSketch.constraints.some(c => c.kind === 'concentric'));
  assert.ok(circSketch.constraints.some(c => c.kind === 'tangent-line-circle'));

  // Solving persists concentricity and tangency across circle radius changes
  let cur = plateWithCircles;
  for (const r0 of [15, 2.5, 25, 10]) {
    cur = { ...cur, circles: [{ ...cur.circles![0], r: r0 }, cur.circles![1]] };
    const solved = solvePolygonWithGcs(cur);
    assert.equal(solved.gcs.converged, true, `r0=${r0} failed: status=${solved.gcs.status} maxRes=${solved.gcs.maxResidual}`);
    cur = solved.shape;
    const c0 = cur.circles![0];
    const c1 = cur.circles![1];
    assert.ok(Math.hypot(c0.c[0] - c1.c[0], c0.c[1] - c1.c[1]) < 1e-5, `r0=${r0}: concentricity broke`);
    assert.ok(Math.abs(Math.abs(c0.c[1] - cur.points[0][1]) - r0) < 1e-5, `r0=${r0}: tangency to edge 0 broke`);
  }
});

test('#5433 solvePolygonWithGcs & diagnoseSketchWithGcs guard non-finite vertices/bulges/drag without throwing uncaught', () => {
  const nanVertexPoly: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [100, 0], [100, Number.NaN], [0, 50]],
  };
  const resVertex = solvePolygonWithGcs(nanVertexPoly);
  assert.equal(resVertex.gcs.converged, false);
  assert.equal(resVertex.gcs.status, 'conflicting');
  assert.equal(resVertex.gcs.maxResidual, Infinity);

  const diagVertex = diagnoseSketchWithGcs(nanVertexPoly);
  assert.ok(diagVertex);
  assert.equal(diagVertex.converged, false);
  assert.equal(diagVertex.status, 'conflicting');

  const nanBulgePoly: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [20, 0], [20, 10], [0, 10]],
    bulges: [0, Number.NaN, 0, 0],
  };
  const resBulge = solvePolygonWithGcs(nanBulgePoly);
  assert.equal(resBulge.gcs.converged, false);
  assert.equal(resBulge.gcs.status, 'conflicting');

  const validPoly: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [20, 0], [20, 10], [0, 10]],
  };
  const resBadDrag = solvePolygonWithGcs(validPoly, { pointIndex: 1, target: [Number.POSITIVE_INFINITY, 0] });
  assert.equal(resBadDrag.gcs.converged, false);
  assert.equal(resBadDrag.gcs.status, 'conflicting');
});
