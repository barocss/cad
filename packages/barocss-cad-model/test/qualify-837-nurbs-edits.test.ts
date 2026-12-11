import test from 'node:test';
import assert from 'node:assert/strict';
import {
  curveDomain,
  evaluateCurve,
  evaluateSurface,
  SourceCurveControlPolygonError,
  SourceSurfaceControlNetWideError,
  surfaceDomain,
  type Curve,
  type Surface,
} from '@barocss/cad';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc } from '../src/engine/doc';
import { isRefusal } from '../src/engine/refusal';
import {
  directOps,
  editSurfacePoles,
  emptyDirect,
  geometryOf,
  importSource,
  type DirectGeometry,
} from '../src/engine/direct';

function freezeDeep<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      freezeDeep((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function pointDist(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

test('qualify-837 SURF-01/02/05 cad-model edits: curve & surface knot removal, degree elevation/reduction, local U/V net edits, and preservation', () => {
  const src = `@model rig_837 {
  version: 0;
  length-unit: mm;
  @curve #sibling_c { type: nurbs; degree: 1; knots: [0, 0, 1, 1]; control-points: [[0, -20, 0], [40, -20, 0]]; weights: [1, 1]; }
  @curve #rib { type: nurbs; degree: 2; knots: [0, 0, 0, 1, 1, 1]; control-points: [[20, 0, 0], [20, 20, 0], [0, 20, 0]]; weights: [1, 0.7071067811865476, 1]; }
  @surface #skin {
    type: nurbs;
    degree-u: 1;
    degree-v: 2;
    knots-u: [0, 0, 1, 1];
    knots-v: [0, 0, 0, 2, 2, 2];
    control-points: [
      [[0, 0, 0], [0, 10, 4], [0, 20, 0]],
      [[20, 0, 0], [20, 10, 4], [20, 20, 0]]
    ];
    weights: [[1, 1.2, 1], [1, 1.2, 1]];
  }
}`;
  let d = importSource(emptyDirect(), src, 'rig_837');
  const [sibId, ribId, skinId] = d.objects.map(o => o.id);
  const rib0 = geometryOf(d, d.objects[1]) as Curve;
  const skin0 = geometryOf(d, d.objects[2]) as Surface;

  // 1) Curve elevate 2 -> 3 -> 4 -> reduce 4 -> 3 -> 2 preserves exact ID, siblings, domain, and points.
  d = directOps.elevateCurveDegree(d, ribId);
  d = directOps.elevateCurveDegree(d, ribId);
  assert.equal((geometryOf(d, d.objects[1]) as Curve).degree, 4);
  d = directOps.reduceCurveDegree(d, ribId, 1e-8);
  d = directOps.reduceCurveDegree(d, ribId, 1e-8);
  const ribBack = geometryOf(d, d.objects[1]) as Curve;
  assert.equal(ribBack.degree, 2);
  assert.equal(d.objects[1].id, ribId);
  assert.deepEqual(curveDomain(ribBack), [0, 1]);
  assert.deepEqual(geometryOf(d, d.objects[0]), geometryOf(importSource(emptyDirect(), src, 'rig_837'), importSource(emptyDirect(), src, 'rig_837').objects[0]));
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    assert.ok(pointDist(evaluateCurve(rib0, t), evaluateCurve(ribBack, t)) < 1e-9);
  }

  // 2) Curve insert knot -> remove knot in-place preserves ID & siblings (no hidden clone).
  d = directOps.insertCurveKnot(d, ribId, 0.4);
  assert.equal((geometryOf(d, d.objects[1]) as Curve).controlPoints.length, 4);
  assert.equal(d.objects.length, 3);
  d = directOps.removeCurveKnot(d, ribId, 0.41, 1e-7);
  assert.equal(d.objects.length, 3);
  assert.equal(d.objects[1].hidden, undefined);
  assert.equal((geometryOf(d, d.objects[1]) as Curve).controlPoints.length, 3);
  for (const t of [0.1, 0.4, 0.9]) {
    assert.ok(pointDist(evaluateCurve(rib0, t), evaluateCurve(geometryOf(d, d.objects[1]) as Curve, t)) < 1e-9);
  }

  // 3) Surface degree elevation (U 1->2, V 2->3) -> insert knot -> remove knot -> reduce degree (3->2, 2->1).
  d = directOps.elevateDegree(d, skinId, 'u');
  d = directOps.elevateDegree(d, skinId, 'v');
  assert.equal((geometryOf(d, d.objects[2]) as Surface).degreeU, 2);
  assert.equal((geometryOf(d, d.objects[2]) as Surface).degreeV, 3);
  d = directOps.insertSurfaceKnot(d, skinId, 'u', 0.35);
  d = directOps.insertSurfaceKnot(d, skinId, 'v', 1.25);
  assert.equal((geometryOf(d, d.objects[2]) as Surface).controlPoints.length, 4);
  assert.equal((geometryOf(d, d.objects[2]) as Surface).controlPoints[0].length, 5);
  d = directOps.removeSurfaceKnot(d, skinId, 'v', 1.26, 1e-7);
  d = directOps.removeSurfaceKnot(d, skinId, 'u', 0.34, 1e-7);
  d = directOps.reduceDegree(d, skinId, 'v', 1e-7);
  d = directOps.reduceDegree(d, skinId, 'u', 1e-7);
  const skinRestored = geometryOf(d, d.objects[2]) as Surface;
  assert.equal(skinRestored.degreeU, 1);
  assert.equal(skinRestored.degreeV, 2);
  assert.deepEqual(surfaceDomain(skinRestored), { u: [0, 1], v: [0, 2] });
  for (const [u, v] of [[0, 0], [0.5, 1], [1, 2]] as const) {
    assert.ok(pointDist(evaluateSurface(skin0, u, v), evaluateSurface(skinRestored, u, v)) < 1e-8);
  }

  // 4) SURF-05: U-row and V-column multi-pole surface control-net edit in one atomic call.
  const u1RowMoved = directOps.editSurfacePoles(d, skinId, [
    { uIndex: 1, vIndex: 0, zMM: 3, weight: 2 },
    { uIndex: 1, vIndex: 1, zMM: 7, weight: 2 },
    { uIndex: 1, vIndex: 2, zMM: 3, weight: 2 },
  ]);
  const sRow = geometryOf(u1RowMoved, u1RowMoved.objects[2]) as Surface;
  assert.deepEqual(sRow.controlPoints[0], skinRestored.controlPoints[0]);
  assert.deepEqual(sRow.weights[1], [2, 2, 2]);
  assert.equal(sRow.controlPoints[1][1][2], 7);
  assert.deepEqual(geometryOf(u1RowMoved, u1RowMoved.objects[0]), geometryOf(d, d.objects.find(o => o.id === sibId)!));
  // Helper export check (`editSurfacePoles` from directModel).
  const vColMoved = editSurfacePoles(u1RowMoved, skinId, [
    { uIndex: 0, vIndex: 2, yMM: 25 },
    { uIndex: 1, vIndex: 2, yMM: 25 },
  ]);
  const sCol = geometryOf(vColMoved, vColMoved.objects[2]) as Surface;
  assert.equal(sCol.controlPoints[0][2][1], 25);
  assert.equal(sCol.controlPoints[1][2][1], 25);
});

test('qualify-837 trimmed surface control-net/knot/degree edits preserve trim loops and survive cold .bcad save/open round-trip', async () => {
  const src = `@model trimmed_rig {
  version: 0;
  length-unit: mm;
  @surface #sheet {
    type: nurbs;
    degree-u: 1;
    degree-v: 1;
    knots-u: [0, 0, 10, 10];
    knots-v: [0, 0, 10, 10];
    control-points: [[[0, 0, 0], [0, 10, 0]], [[10, 0, 0], [10, 10, 0]]];
    weights: [[1, 1], [1, 1]];
  }
}`;
  let d = importSource(emptyDirect(), src, 'trimmed_rig');
  const id = d.objects[0].id;
  d = {
    ...d,
    objects: [
      {
        ...d.objects[0],
        trims: [{ keep: 'inside', uv: [[2, 2], [8, 2], [8, 8], [2, 8]] }],
      },
    ],
  };
  d = directOps.elevateDegree(d, id, 'u');
  d = directOps.insertSurfaceKnot(d, id, 'u', 5);
  d = directOps.editSurfacePoles(d, id, [
    { uIndex: 1, vIndex: 0, zMM: 2, weight: 1.5 },
    { uIndex: 1, vIndex: 1, zMM: 2, weight: 1.5 },
  ]);
  assert.equal(d.objects[0].trims?.length, 1);
  assert.deepEqual(d.objects[0].trims![0].uv, [[2, 2], [8, 2], [8, 8], [2, 8]]);
  d = directOps.removeSurfaceKnot(d, id, 'u', 5, 10);
  d = directOps.reduceDegree(d, id, 'u', 10);
  assert.equal((geometryOf(d, d.objects[0]) as Surface).degreeU, 1);
  assert.deepEqual(d.objects[0].trims![0].uv, [[2, 2], [8, 2], [8, 8], [2, 8]]);

  const doc = { ...emptyDoc(), direct: d };
  const bytes = encodeStudioFile(doc);
  const reopened = await readStudioFile(bytes);
  assert.ok('doc' in reopened, JSON.stringify(reopened));
  assert.deepEqual(reopened.doc, doc);
});

test('qualify-837 negative refusals leave frozen DirectGeometry untouched (no silent corruption)', () => {
  const src = `@model neg {
  version: 0;
  length-unit: mm;
  @curve #line { type: nurbs; degree: 1; knots: [0, 0, 1, 1]; control-points: [[0, 0, 0], [10, 0, 0]]; weights: [1, 1]; }
  @curve #max5 { type: nurbs; degree: 5; knots: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]; control-points: [[0,0,0],[2,1,0],[4,0,0],[6,-1,0],[8,1,0],[10,0,0]]; weights: [1,1,1,1,1,1]; }
  @surface #s {
    type: nurbs;
    degree-u: 5;
    degree-v: 1;
    knots-u: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1];
    knots-v: [0, 0, 1, 1];
    control-points: [[[0,0,0],[0,5,0]],[[2,0,0],[2,5,0]],[[4,0,0],[4,5,0]],[[6,0,0],[6,5,0]],[[8,0,0],[8,5,0]],[[10,0,0],[10,5,0]]];
    weights: [[1,1],[1,1],[1,1],[1,1],[1,1],[1,1]];
  }
}`;
  const d: DirectGeometry = importSource(emptyDirect(), src, 'neg');
  const [lineId, max5Id, surfId] = d.objects.map(o => o.id);
  const snapshot = structuredClone(d);
  freezeDeep(d);

  // Degree 5 elevate refusal (both curve and surface)
  assert.throws(() => directOps.elevateCurveDegree(d, max5Id), e => isRefusal(e, 'DIRECT_DEGREE'));
  assert.throws(() => directOps.elevateDegree(d, surfId, 'u'), e => isRefusal(e, 'DIRECT_DEGREE'));
  // Degree 1 reduce refusal (both curve and surface)
  assert.throws(() => directOps.reduceCurveDegree(d, lineId, 1), e => isRefusal(e, 'DIRECT_DEGREE'));
  assert.throws(() => directOps.reduceDegree(d, surfId, 'v', 1), e => isRefusal(e, 'DIRECT_DEGREE'));
  // Negative / non-finite tolerance refusal
  assert.throws(() => directOps.reduceCurveDegree(d, max5Id, -0.1), e => isRefusal(e, 'DIRECT_VALUE'));
  assert.throws(() => directOps.reduceDegree(d, surfId, 'u', Number.NaN), e => isRefusal(e, 'DIRECT_VALUE'));
  assert.throws(() => directOps.removeCurveKnot(d, lineId, 0.5, -1), e => isRefusal(e, 'DIRECT_VALUE'));
  assert.throws(() => directOps.removeSurfaceKnot(d, surfId, 'u', 0.5, -1), e => isRefusal(e, 'DIRECT_VALUE'));
  // No interior knot refusal
  assert.throws(() => directOps.removeCurveKnot(d, lineId, 0.5, 1), e => isRefusal(e, 'DIRECT_KNOT'));
  assert.throws(() => directOps.removeSurfaceKnot(d, surfId, 'u', 0.5, 1), e => isRefusal(e, 'DIRECT_KNOT'));
  // Weight bounds & empty net edit refusals
  assert.throws(() => directOps.editCurvePole(d, lineId, 0, { weight: 1e-7 }), e => e instanceof SourceCurveControlPolygonError);
  assert.throws(() => directOps.editSurfacePole(d, surfId, 0, 0, { weight: 2e6 }), e => e instanceof SourceSurfaceControlNetWideError);
  assert.throws(() => directOps.editSurfacePoles(d, surfId, []), e => isRefusal(e, 'DIRECT_PICK'));

  assert.deepEqual(d, snapshot);
});
