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
