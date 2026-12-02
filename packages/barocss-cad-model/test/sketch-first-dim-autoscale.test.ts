import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, massPropertiesOf } from '@barocss/cad';
import { emptyDoc, withNode } from '../src/engine/doc';
import { partSnapshot } from '../src/engine/part';
import {
  applyConstraint,
  commitDimension,
  commitInlineDimension,
  constraintEntries,
  dimensionValue,
  drivingDimensionValue,
  hasDrivingDimensionalConstraint,
  sketchScaleAnchor,
  solveShape,
  type Polygon,
} from '../src/sketch/rules';
import { profileOf } from '../src/sketch/loops';
import { arcOf, type P2 } from '../src/sketch/profile';
import { rectangleOutline } from '../src/sketch/select';
import { settleShape } from '../src/sketch/settle';

const near = (a: number, b: number, tol = 1e-6) =>
  assert.ok(Number.isFinite(a) && Math.abs(a - b) <= tol, `${a} != ${b}`);

const nearPt = (a: P2, b: P2, tol = 1e-6) => {
  near(a[0], b[0], tol);
  near(a[1], b[1], tol);
};

function closePoly(pts: P2[], bulges?: number[]): Polygon {
  const open = {
    kind: 'polygon',
    closed: false,
    points: pts,
    bulges: bulges ?? pts.map(() => 0),
  } as unknown as Polygon;
  return settleShape({ ...open, closed: true }, open).shape as Polygon;
}

function polygonCentroid(pts: readonly P2[]): P2 {
  let sx = 0;
  let sy = 0;
  for (const p of pts) {
    sx += p[0];
    sy += p[1];
  }
  return [sx / pts.length, sy / pts.length];
}

function freezePolygon(poly: Polygon): Polygon {
  for (const p of poly.points) Object.freeze(p);
  Object.freeze(poly.points);
  if (poly.bulges) Object.freeze(poly.bulges);
  if (poly.circles) {
    for (const c of poly.circles) {
      Object.freeze(c.c);
      Object.freeze(c);
    }
    Object.freeze(poly.circles);
  }
  return Object.freeze(poly);
}

test('open chain (free & origin-anchored) proportionally scales all segments on first driving dimension without folding', () => {
  const freeOpen: Polygon = freezePolygon({
    kind: 'polygon',
    closed: false,
    points: [[10, 10], [30, 10], [40, 20], [60, 20]],
    bulges: [0, 0, 0, 0],
    ids: ['e1', 'e2', 'e3'],
  });
  assert.equal(hasDrivingDimensionalConstraint(freeOpen), false);
  const freeAnchor = sketchScaleAnchor(freeOpen);
  nearPt(freeAnchor, [35, 15]);

  const res = commitDimension(freeOpen, 'len0', 40);
  assert.ok(res.ok, res.ok ? '' : res.reason);
  const scaled = res.shape;
  assert.equal(scaled.closed, false);
  assert.deepEqual(scaled.ids, ['e1', 'e2', 'e3']);
  nearPt(polygonCentroid(scaled.points), freeAnchor);
  nearPt(scaled.points[0], [-15, 5]);
  nearPt(scaled.points[1], [25, 5]);
  nearPt(scaled.points[2], [45, 25]);
  nearPt(scaled.points[3], [85, 25]);
  near(dimensionValue(scaled, 'len0')!, 40);
  near(dimensionValue(scaled, 'len1')!, 2 * Math.hypot(10, 10));
  near(dimensionValue(scaled, 'len2')!, 40);

  // Second driving dimension does NOT proportionally rescale unrelated segments.
  const second = commitDimension(scaled, 'len2', 50);
  assert.ok(second.ok, second.ok ? '' : second.reason);
  near(dimensionValue(second.shape, 'len0')!, 40);
  near(dimensionValue(second.shape, 'len2')!, 50);

  // Origin-anchored open chain scales around [0, 0].
  const originOpen: Polygon = {
    kind: 'polygon',
    closed: false,
    points: [[0, 0], [10, 0], [15, 8], [25, 8]],
    bulges: [0, 0, 0, 0],
  };
  nearPt(sketchScaleAnchor(originOpen), [0, 0]);
  const originScaled = commitDimension(originOpen, 'len0', 25);
  assert.ok(originScaled.ok, originScaled.ok ? '' : originScaled.reason);
  nearPt(originScaled.shape.points[0], [0, 0]);
  nearPt(originScaled.shape.points[1], [25, 0]);
  nearPt(originScaled.shape.points[2], [37.5, 20]);
  nearPt(originScaled.shape.points[3], [62.5, 20]);
});

test('open arc-line chain preserves arc bulge/sweep and ratios on first radius dimension', () => {
  const openArc: Polygon = {
    kind: 'polygon',
    closed: false,
    points: [[10, 10], [30, 10], [30, 30], [10, 30]],
    bulges: [0, 0.5, 0, 0],
  };
  const r0 = dimensionValue(openArc, 'rad1')!;
  const targetRadius = r0 * 2;
  const centroid = polygonCentroid(openArc.points);

  const res = commitDimension(openArc, 'rad1', targetRadius);
  assert.ok(res.ok, res.ok ? '' : res.reason);
  assert.equal(drivingDimensionValue(res.shape, 'rad1'), targetRadius);
  near(dimensionValue(res.shape, 'rad1')!, targetRadius);
  near(res.shape.bulges![1], 0.5);
  nearPt(polygonCentroid(res.shape.points), centroid);
  near(dimensionValue(res.shape, 'len0')!, 40);
  near(dimensionValue(res.shape, 'len2')!, 40);
});

test('free vs origin-anchored closed polygons preserve aspect ratio, convexity, and non-driving constraints', () => {
  // Irregular free convex pentagon centered at (50, 50)
  const freePoly = closePoly([
    [35, 35],
    [65, 35],
    [70, 55],
    [50, 70],
    [30, 55],
  ]);
  const initialCentroid = polygonCentroid(freePoly.points);
  const ratio2Over0 = dimensionValue(freePoly, 'len2')! / dimensionValue(freePoly, 'len0')!;

  const res = commitDimension(freePoly, 'len0', 60); // 30 -> 60 (2x)
  assert.ok(res.ok, res.ok ? '' : res.reason);
  nearPt(polygonCentroid(res.shape.points), initialCentroid);
  near(dimensionValue(res.shape, 'len0')!, 60);
  near(dimensionValue(res.shape, 'len2')! / dimensionValue(res.shape, 'len0')!, ratio2Over0);
  assert.deepEqual(res.shape.points, [
    [20, 20],
    [80, 20],
    [90, 60],
    [50, 90],
    [10, 60],
  ]);

  // Verify scaling down (< 1) and that non-driving geometric constraints remain satisfied.
  let geomPoly = closePoly([[0, 0], [40, 10], [50, 30], [10, 20]]);
  const par = applyConstraint(geomPoly, [{ kind: 'edge', i: 0 }, { kind: 'edge', i: 2 }], 'parallel');
  assert.ok(par.ok, par.ok ? '' : par.reason);
  geomPoly = par.shape;
  assert.equal(hasDrivingDimensionalConstraint(geomPoly), false);
  const targetLen0 = Math.hypot(40, 10) * 0.5;
  const scaledDown = commitDimension(geomPoly, 'len0', targetLen0); // 0.5x around origin [0,0]
  assert.ok(scaledDown.ok, scaledDown.ok ? '' : scaledDown.reason);
  nearPt(scaledDown.shape.points[0], [0, 0]);
  nearPt(scaledDown.shape.points[1], [20, 5]);
  nearPt(scaledDown.shape.points[2], [25, 15]);
  nearPt(scaledDown.shape.points[3], [5, 10]);
  assert.ok(constraintEntries(scaledDown.shape).some(e => e.label === 'Parallel'));

  // Angle rule alone is non-linear/non-length; applying first length afterward still scales uniformly.
  const angRes = commitDimension(closePoly([[0, 0], [20, 0], [10, 17.320508075688775]]), 'ang0_1', 60);
  assert.ok(angRes.ok);
  assert.equal(hasDrivingDimensionalConstraint(angRes.shape), false);
  const triScaled = commitDimension(angRes.shape, 'len0', 40);
  assert.ok(triScaled.ok, triScaled.ok ? '' : triScaled.reason);
  near(dimensionValue(triScaled.shape, 'len0')!, 40);
  near(dimensionValue(triScaled.shape, 'len1')!, 40);
  near(dimensionValue(triScaled.shape, 'len2')!, 40);
});

test('rectangle (free and origin-anchored) preserves aspect ratio and opt-out keeps single-axis solve', () => {
  const freeRect = rectangleOutline({ kind: 'rectangle', a: [20, 10], b: [60, 30], ids: ['e1', 'e2', 'e3', 'e4'] })!;
  assert.ok(freeRect);
  const freeScaled = commitDimension(freeRect, 'len0', 80); // 40x20 -> 80x40 centered at [40, 20]
  assert.ok(freeScaled.ok);
  assert.deepEqual(freeScaled.shape.points, [[0, 0], [80, 0], [80, 40], [0, 40]]);
  assert.deepEqual(freeScaled.shape.lengths, { 0: 80 });
  assert.equal(freeScaled.report.dof, 1);

  const freeOptOut = commitDimension(freeRect, 'len0', 80, { autoScale: false });
  assert.ok(freeOptOut.ok);
  assert.equal(dimensionValue(freeOptOut.shape, 'len0'), 80);
  assert.equal(dimensionValue(freeOptOut.shape, 'len1'), 20);

  // Diagonal distance as first driving dimension scales uniformly too.
  const originRect = rectangleOutline({ kind: 'rectangle', a: [0, 0], b: [30, 40] })!;
  const diagScaled = commitDimension(originRect, 'dist0_2', 100); // 50 -> 100 (2x)
  assert.ok(diagScaled.ok);
  nearPt(diagScaled.shape.points[0], [0, 0]);
  nearPt(diagScaled.shape.points[1], [60, 0]);
  nearPt(diagScaled.shape.points[2], [60, 80]);
  nearPt(diagScaled.shape.points[3], [0, 80]);
});

test('arc-line profile with tangents and attached hole preserves sweep, hole proportion, and native CAD solid', () => {
  const b = Math.tan(Math.PI / 8); // 90 deg CCW corners -> slot-like closed profile
  const profileBase = closePoly(
    [[10, 10], [50, 10], [50, 30], [10, 30]],
    [0, 1, 0, 1],
  );
  const withHole: Polygon = {
    ...profileBase,
    circles: [{ c: [50, 20], r: 3 }],
    circleIds: ['c1'],
    tangents: [0, 1, 2, 3],
  };
  assert.ok(b > 0);
  const initialCentroid = polygonCentroid(withHole.points);
  const r0 = dimensionValue(withHole, 'rad1')!; // 10

  const scaled = commitDimension(withHole, 'rad1', 25); // 2.5x
  assert.ok(scaled.ok, scaled.ok ? '' : scaled.reason);
  nearPt(polygonCentroid(scaled.shape.points), initialCentroid);
  near(scaled.shape.bulges![1], 1);
  near(scaled.shape.bulges![3], 1);
  near(dimensionValue(scaled.shape, 'len0')!, 100);
  near(scaled.shape.circles![0].r, 7.5);
  nearPt(scaled.shape.circles![0].c, [
    initialCentroid[0] + (50 - initialCentroid[0]) * 2.5,
    initialCentroid[1] + (20 - initialCentroid[1]) * 2.5,
  ]);
  const solved = solveShape(scaled.shape);
  assert.ok(solved.ok);

  const prof = profileOf([scaled.shape]);
  assert.ok('node' in prof, 'error' in prof ? prof.error : '');
  const doc = withNode(withNode(emptyDoc(), prof.node), { kind: 'extrude', sketch: 0, height: 10 });
  const snap = partSnapshot(doc);
  assert.equal(snap.outputs.length, 1);
  assert.equal(checkBrep(snap.outputs[0].brep, { strict: true }).valid, true);
  // Slot area = 100*50 + pi*25^2 - hole pi*7.5^2, extruded 10mm
  const expectedVol = 10 * (100 * 50 + Math.PI * (25 * 25 - 7.5 * 7.5));
  near(massPropertiesOf(snap.outputs[0]).volume, expectedVol, 1e-3);
});
