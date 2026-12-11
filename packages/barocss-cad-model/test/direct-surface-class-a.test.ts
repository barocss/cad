import test from 'node:test';
import assert from 'node:assert/strict';
import { directOps, emptyDirect, geometryOf, importSource, type DirectGeometry } from '../src/engine/direct';
import { curvesSource, surfacesSource, type NurbsCurve, type NurbsSurface } from '../src/engine/curveSource';

function makePatch(xOffset: number, zBump = 0): NurbsSurface {
  const pts: [number, number, number][][] = [];
  for (let i = 0; i <= 3; i++) {
    const row: [number, number, number][] = [];
    for (let j = 0; j <= 3; j++) {
      const z = (i === 1 || i === 2) && (j === 1 || j === 2) ? zBump : 0;
      row.push([xOffset + i * 10, j * 10, z]);
    }
    pts.push(row);
  }
  return {
    degreeU: 3,
    degreeV: 3,
    knotsU: [0, 0, 0, 0, 1, 1, 1, 1],
    knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    points: pts,
    weights: pts.map(row => row.map(() => 1)),
  };
}

function makeCurve(points: [number, number, number][]): NurbsCurve {
  return {
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    points,
    weights: points.map(() => 1),
  };
}

function directWithSurfaces(surfaces: NurbsSurface[]): DirectGeometry {
  return importSource(emptyDirect(), surfacesSource('patch_src', surfaces), 'patch');
}

function directWithCurves(curves: NurbsCurve[]): DirectGeometry {
  return importSource(emptyDirect(), curvesSource('curve_src', curves), 'curve');
}

test('directOps.offsetSurface creates a parallel offset NURBS surface along the normal', () => {
  const d = directWithSurfaces([makePatch(0, 0)]);
  const next = directOps.offsetSurface(d, d.objects[0].id, 5);
  assert.equal(next.objects.length, 2);
  const offsetObj = next.objects[1];
  assert.match(offsetObj.name, /offset 5 mm/i);
  const geom = geometryOf(next, offsetObj);
  assert.equal(geom.kind, 'surface');
  if (geom.kind !== 'surface') return;
  const zs = geom.controlPoints.flat().map(p => p[2]);
  const avgZ = zs.reduce((a, b) => a + b, 0) / zs.length;
  assert.ok(Math.abs(Math.abs(avgZ) - 5) < 0.25, `expected |avgZ| ≈ 5, got ${avgZ}`);
});

test('directOps.fairSurface reduces interior spike energy while pinning boundaries', () => {
  const d = directWithSurfaces([makePatch(0, 12)]);
  const next = directOps.fairSurface(d, d.objects[0].id, 0.5, 4);
  assert.equal(next.objects.length, 2);
  const faired = geometryOf(next, next.objects[1]);
  assert.equal(faired.kind, 'surface');
  if (faired.kind !== 'surface') return;
  // Interior control point height should decrease after fairing
  const interiorZ = faired.controlPoints[1][1][2];
  assert.ok(interiorZ < 12 && interiorZ >= 0, `expected faired interiorZ < 12, got ${interiorZ}`);
  // Corner boundaries remain pinned at z = 0
  assert.ok(Math.abs(faired.controlPoints[0][0][2]) < 1e-6);
  assert.ok(Math.abs(faired.controlPoints[3][3][2]) < 1e-6);
});

test('directOps.matchSurface aligns target boundary to reference surface at G2 continuity', () => {
  const ref = makePatch(0, 0);
  // Target surface starts with a gap in x (34 instead of 30) and height offset (z=4)
  const target = makePatch(34, 4);
  target.points[0] = target.points[0].map(([x, y]) => [x, y, 4]);
  const d = directWithSurfaces([ref, target]);
  const next = directOps.matchSurface(d, d.objects[0].id, d.objects[1].id, { refEdge: 'u1', targetEdge: 'u0', continuity: 'G2' });
  assert.equal(next.objects.length, 3);
  assert.match(next.objects[2].name, /G2 matched/);
  const matched = geometryOf(next, next.objects[2]);
  assert.equal(matched.kind, 'surface');
  if (matched.kind !== 'surface') return;
  // Target u0 edge should now meet ref u1 edge (x=30, z=0)
  for (let j = 0; j < matched.controlPoints[0].length; j++) {
    const p = matched.controlPoints[0][j];
    assert.ok(Math.abs(p[0] - 30) < 0.1, `expected x ≈ 30 at j=${j}, got ${p[0]}`);
    assert.ok(Math.abs(p[2] - 0) < 0.1, `expected z ≈ 0 at j=${j}, got ${p[2]}`);
  }
});

test('directOps.matchCurve aligns target curve start to reference curve end at G2 continuity', () => {
  const c1 = makeCurve([[0, 0, 0], [10, 0, 0], [20, 0, 0], [30, 0, 0]]);
  const c2 = makeCurve([[35, 5, 0], [45, 8, 0], [55, 2, 0], [65, 0, 0]]);
  const d = directWithCurves([c1, c2]);
  const next = directOps.matchCurve(d, d.objects[0].id, d.objects[1].id, { refEnd: 'end', targetEnd: 'start', continuity: 'G2' });
  assert.equal(next.objects.length, 3);
  assert.match(next.objects[2].name, /G2 matched/);
  const matched = geometryOf(next, next.objects[2]);
  assert.equal(matched.kind, 'curve');
  if (matched.kind !== 'curve') return;
  const start = matched.controlPoints[0];
  assert.ok(Math.abs(start[0] - 30) < 0.1 && Math.abs(start[1] - 0) < 0.1, `expected start ≈ (30,0,0), got ${start}`);
});

test('directOps.offsetSurface rejects zero distance', () => {
  const d = directWithSurfaces([makePatch(0, 0)]);
  assert.throws(() => directOps.offsetSurface(d, d.objects[0].id, 0), /non-zero/i);
  assert.equal(emptyDirect().objects.length, 0);
});
