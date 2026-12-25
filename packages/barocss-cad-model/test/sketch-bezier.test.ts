import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { bezierCurve, bezierError, bezierPoint, bezierSamples, bezierTangent, wellFormedBezier } from '../src/sketch/bezier';
import { shapeNode, shapeOutline } from '../src/sketch/loops';
import { cornersOf } from '../src/sketch/entityIds';
import { nearestSnap, shapeSnaps } from '../src/sketch/osnap';
import { extendAt, joinOpen, splitAt, trimAt } from '../src/sketch/trim';
import { offsetShape } from '../src/sketch/offset';
import { sketchDxf } from '../src/sketch/dxf';
import { startPicking, pickSketch } from '../src/sketch/select';
import { applyAnalyticCornerFillet } from '../src/sketch/analyticFillet';
import { chamferCorner, roundCorner, roundStraightCornerForEdit } from '../src/sketch/corner';
import { savedFilletRadius } from '../src/sketch/filletEdit';
import { savedChamferSetback } from '../src/sketch/chamferEdit';
import { outlineCurve, curvesSource } from '../src/engine/curveSource';
import { toWorld, tiltPlane, xyPlane } from '../src/sketch/plane';
import { profileOf } from '../src/sketch/loops';
import { sidesOf, withIds } from '../src/sketch/entityIds';
import { sketchShapes } from '../src/sketch/reopen';
import { emptyDirect, importSource } from '../src/engine/direct';
import { loadDirect } from '../src/engine/directModule';
import { copyLoftGuide } from '../src/app/loftGuides';
import type { SketchShape } from '../src/sketch/types';
import type { SketchNode } from '../src/engine/doc';

type P2 = [number, number];
const Q: P2[] = [[0, 0], [2, 4], [4, 0]], C: P2[] = [[0, 0], [1, 3], [3, 3], [4, 0]];
before(async () => { await loadDirect(); });

test('a quadratic Bezier evaluates exactly at dyadic parameters and leaves and arrives along its legs', () => {
  assert.deepEqual(bezierPoint(Q, 0), [0, 0]);
  assert.deepEqual(bezierPoint(Q, 1), [4, 0]);
  assert.deepEqual(bezierPoint(Q, 0.5), [2, 2]);
  assert.deepEqual(bezierPoint(Q, 0.25), [1, 1.5]);
  // (Derivative 2(P1 − P0) at the start, 2(P2 − P1) at the end.)
  assert.deepEqual(bezierTangent(Q, 0), [4, 8]);
  assert.deepEqual(bezierTangent(Q, 1), [4, -8]);
  assert.deepEqual(bezierTangent(Q, 0.5), [4, 0]);
});

test('a cubic Bezier: de Casteljau equals the Bernstein form, tangents are 3 × the end legs', () => {
  for (const t of [0, 0.125, 0.25, 0.5, 0.75, 1]) {
    const s = 1 - t, b = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
    assert.deepEqual(bezierPoint(C, t), [0, 1].map(k => C.reduce((a, p, i) => a + b[i] * p[k], 0)), `t = ${t}`);
  }
  assert.deepEqual(bezierTangent(C, 0), [3, 9]);
  assert.deepEqual(bezierTangent(C, 1), [3, -9]);
});

test('the curve does not pass through its middle control point; the samples run from the first pole to the last', () => {
  const samples = bezierSamples(Q, 64);
  assert.equal(samples.length, 65);
  assert.deepEqual(samples[0], Q[0]); assert.deepEqual(samples[64], Q[2]);
  assert.ok(Math.min(...samples.map(p => Math.hypot(p[0] - 2, p[1] - 4))) > 1.9, 'never nearer than 1.9 mm to (2, 4)');
  assert.ok(Math.min(...bezierSamples(C, 64).flatMap(p => [Math.hypot(p[0] - 1, p[1] - 3), Math.hypot(p[0] - 3, p[1] - 3)])) > 0.3);
});

test('bezierCurve: degree, clamped knots, weights 1 and poles mapped through the plane as outlineCurve maps them', () => {
  for (const plane of [xyPlane(), tiltPlane({ origin: [5, -2, 7], normal: [0, 0, 1], xAxis: [1, 0, 0] }, 30)]) {
    const q = bezierCurve(plane, Q), c = bezierCurve(plane, C);
    assert.equal(q.degree, 2); assert.deepEqual(q.knots, [0, 0, 0, 1, 1, 1]); assert.deepEqual(q.weights, [1, 1, 1]);
    assert.equal(c.degree, 3); assert.deepEqual(c.knots, [0, 0, 0, 0, 1, 1, 1, 1]); assert.deepEqual(c.weights, [1, 1, 1, 1]);
    assert.deepEqual(q.points, Q.map(p => toWorld(plane, p)));
    assert.deepEqual(c.points, C.map(p => toWorld(plane, p)));
    // (Same mapping as a sketch line's poles.)
    assert.deepEqual(outlineCurve(plane, [Q[0], Q[2]], undefined, false).points.filter((_, i) => i !== 1), [q.points[0], q.points[2]]);
  }
});

test('a Bezier is never part of a profile; beside a rectangle the rectangle profile is unchanged; it has one side id', () => {
  const bezier: SketchShape = { kind: 'bezier', poles: Q }, rect: SketchShape = { kind: 'rectangle', a: [0, 0], b: [10, 6] };
  const alone = profileOf([rect]), beside = profileOf([rect, bezier]);
  assert.ok('node' in alone && 'node' in beside);
  assert.deepEqual(beside, alone);
  assert.ok('error' in profileOf([bezier]));
  assert.equal(sidesOf(bezier), 1);
  assert.deepEqual(withIds([bezier])[0].ids, ['e1']);
  assert.deepEqual(withIds([rect, bezier]).map(s => s.ids?.length), [4, 1]);
});

test('Finish keeps a Bezier in the node\'s construction array and reopen restores it, with the main profile first', () => {
  const bezier: SketchShape = { kind: 'bezier', poles: C }, rect: SketchShape = { kind: 'rectangle', a: [0, 0], b: [10, 6] };
  const profile = profileOf([rect, bezier]); assert.ok('node' in profile);
  const stored = JSON.parse(JSON.stringify({ ...profile.node, construction: [bezier] })) as SketchNode;
  const back = sketchShapes(stored);
  assert.equal(back.shape?.kind, 'rectangle');
  assert.deepEqual(back.done, [bezier]);
  assert.equal(Object.hasOwn(back.done[0], 'construction'), false);
});

test('the made curve is a direct source object and a loft guide admits it as one Bezier span (tilted plane, non-integer poles, within the source rounding)', () => {
  const plane = tiltPlane({ origin: [1.5, -2.25, 3.125], normal: [0, 0, 1], xAxis: [1, 0, 0] }, 30);
  const Qn: P2[] = [[0.1234567, 0.3], [1.7777777, 3.3333333], [3.14159265, 2.71828183]], Cn: P2[] = [[0.1, 0.2], [1.1111111, 3.7777777], [3.3333333, 3.1415926], [4.4444444, -0.5]];
  for (const [poles, kind] of [[Qn, 'quadratic-bezier'], [Cn, 'cubic-bezier']] as const) {
    const curve = bezierCurve(plane, poles), direct = importSource(emptyDirect(), curvesSource('sketch', [curve]), 'Sketch curve 1');
    assert.equal(direct.objects.length, 1);
    const copied = copyLoftGuide({ direct }, direct.objects[0].id);
    assert.ok(copied.ok, copied.ok ? '' : copied.reason);
    if (!copied.ok) return;
    assert.equal(copied.guide.kind, kind);
    assert.equal(copied.guide.controlPoints.length, curve.points.length);
    // (The source keeps 1e-9 mm decimals: equal up to that rounding, not bit for bit.)
    copied.guide.controlPoints.forEach((p, i) => p.forEach((v, k) => assert.ok(Math.abs(v - curve.points[i][k]) <= 1e-9, `pole ${i}.${k}: ${v} vs ${curve.points[i][k]}`)));
    assert.ok(copied.guide.controlPoints.some((p, i) => p.some((v, k) => v !== curve.points[i][k])), 'the plane is tilted: the poles are not integers');
  }
});

const bz: SketchShape = { kind: 'bezier', poles: Q }, bzC: SketchShape = { kind: 'bezier', poles: C };
const line = (a: P2, b: P2): SketchShape => ({ kind: 'polygon', points: [a, b], closed: false });
const onlyOthers = (shapes: SketchShape[]) => shapes.filter(x => x.kind !== 'bezier');

test('object snaps: a Bezier snaps to its two end poles only; a malformed one snaps to nothing', () => {
  assert.deepEqual(shapeSnaps(bz), [{ at: [0, 0], kind: 'end' }, { at: [4, 0], kind: 'end' }]);
  assert.deepEqual(shapeSnaps(bzC, true), [{ at: [0, 0], kind: 'end' }, { at: [4, 0], kind: 'end' }]);
  for (const bad of [{ kind: 'bezier' }, { kind: 'bezier', poles: [] }, { kind: 'bezier', poles: [[0, 0], [1, 1]] }]) assert.deepEqual(shapeSnaps(bad as never), []);
  assert.equal(nearestSnap(shapeSnaps({ kind: 'bezier', poles: [] } as never), p => p, [0, 0]), null);
});

test('trim, extend and split: a Bezier is no cutting edge and is left untouched; the lines act as without it', () => {
  const a = line([-10, 0], [10, 0]), b = line([4, -5], [4, 5]), across: SketchShape = { kind: 'bezier', poles: [[6, -6], [6, 0], [6, 6]] };
  const shapes = [a, b, across];
  for (const [op, at] of [[trimAt, [8, 0]], [splitAt, [8, 0]]] as const) {
    const without = op([a, b], at as P2, 0.5), withIt = op(shapes, at as P2, 0.5);
    assert.ok('shapes' in without && 'shapes' in withIt);
    assert.deepEqual(onlyOthers(withIt.shapes).map(x => ({ ...x, ids: undefined })), onlyOthers(without.shapes).map(x => ({ ...x, ids: undefined })));
    const kept = withIt.shapes.filter(x => x.kind === 'bezier'); assert.equal(kept.length, 1);
    assert.deepEqual({ ...kept[0], ids: undefined }, { ...across, ids: undefined });
  }
  // (Extend: the open end runs on to the vertical line at x = 10, not to the Bezier at x = 6.)
  const short = line([0, 0], [3, 0]), wall = line([10, -5], [10, 5]);
  const ext = extendAt([short, wall], [3, 0], 0.5), extWith = extendAt([short, wall, across], [3, 0], 0.5);
  assert.ok('shapes' in ext && 'shapes' in extWith);
  assert.deepEqual(onlyOthers(extWith.shapes), ext.shapes);
  // (Clicking the Bezier itself finds no piece: an error, no crash.)
  for (const op of [trimAt, splitAt]) assert.ok('error' in op([bz], [2, 2], 5));
  assert.ok('error' in extendAt([bz], [0, 0], 5));
});

test('the DXF exports reference Beziers as SPLINE; offset still refuses them; it is no profile node, no corners, and its outline is its samples', () => {
  const rect: SketchShape = { kind: 'rectangle', a: [0, 0], b: [10, 6] }, profile = profileOf([rect]); assert.ok('node' in profile);
  const ref = line([0, 8], [5, 8]), withBez = sketchDxf({ ...profile.node, construction: [bz, bzC, ref] } as SketchNode, {}), without = sketchDxf({ ...profile.node, construction: [ref] } as SketchNode, {});
  // #253 deliberately replaces the former silent-skip policy, without changing profile/offset semantics.
  assert.equal(withBez.report.modelSpace.SPLINE, 2);
  assert.equal(without.report.modelSpace.SPLINE ?? 0, 0);
  assert.equal(withBez.report.modelSpace.LWPOLYLINE, without.report.modelSpace.LWPOLYLINE);
  assert.deepEqual(offsetShape(bz, 1), { error: 'A Bézier curve is not offset.' });
  assert.equal(shapeNode(bz), null); assert.equal(cornersOf(bz), null);
  assert.deepEqual(shapeOutline(bz), bezierSamples(Q)); assert.equal(shapeOutline(bz).length, 33);
  assert.notDeepEqual(shapeOutline(bz), Q);
  assert.equal(bezierSamples(C).length, 33, 'the default is 32 steps');
  assert.deepEqual(shapeOutline({ kind: 'bezier', poles: [[0, 0]] } as never), []);
});

test('bezierCurve refuses poles that make no curve with the reason', () => {
  assert.throws(() => bezierCurve(xyPlane(), [[1, 1], [1, 1], [1, 1]]), /coincide/);
  assert.throws(() => bezierCurve(xyPlane(), [[0, 0], [5, 5], [0, 0]]), /doubles back/);
  assert.throws(() => bezierCurve(xyPlane(), [[0, 0], [1, 1]]), /three or four/);
});

test('wellFormedBezier: kind bezier with three or four finite [x, y] poles', () => {
  assert.ok(wellFormedBezier(bz)); assert.ok(wellFormedBezier(bzC));
  for (const bad of [null, undefined, 3, {}, { kind: 'bezier' }, { kind: 'bezier', poles: 'x' }, { kind: 'bezier', poles: [[0, 0], [1, 1]] }, { kind: 'bezier', poles: [[0, 0], [1, 1], [2, 0], [3, 3], [4, 0]] },
    { kind: 'bezier', poles: [[NaN, 0], [1, 1], [2, 0]] }, { kind: 'bezier', poles: [[0, Infinity], [1, 1], [2, 0]] }, { kind: 'bezier', poles: [[0, 0], [1, 1], [2]] }, { kind: 'bezier', poles: [[0, 0], [1, 1], '2,0'] },
    { kind: 'polygon', poles: Q }]) assert.equal(wellFormedBezier(bad), false, JSON.stringify(bad));
});

test('bezierError: null for a curve; a reason for malformed, all-coincident and doubled-back poles', () => {
  assert.equal(bezierError(Q), null); assert.equal(bezierError(C), null);
  // (Collinear poles with distinct ends make a straight curve: allowed. Coincident ends with a pole off the line make a loop: allowed.)
  assert.equal(bezierError([[0, 0], [1, 1], [2, 2]]), null);
  assert.equal(bezierError([[0, 0], [3, 0], [3, 3], [0, 0]]), null);
  assert.match(bezierError([[0, 0], [0, 0], [0, 0]])!, /coincide/);
  assert.match(bezierError([[2, 2], [2, 2], [2, 2], [2, 2]])!, /coincide/);
  assert.match(bezierError([[0, 0], [5, 5], [0, 0]])!, /doubles back/);
  assert.match(bezierError([[0, 0], [1, 1], [2, 2], [0, 0]])!, /doubles back/);
  assert.match(bezierError([[0, 0], [0, 0], [5, 0], [0, 0]])!, /doubles back/);
  for (const bad of [null, 'x', [], [[0, 0], [1, 1]], [[0, 0], [1, 1], [2, 0], [3, 3], [4, 0]], [[NaN, 0], [1, 1], [2, 0]], [[0, 0], [1, 1], [2]]]) assert.match(bezierError(bad)!, /three or four finite control points/, JSON.stringify(bad));
});

test('reopen ignores malformed stored Beziers (no throw) and keeps good ones and other construction shapes', () => {
  const rect: SketchShape = { kind: 'rectangle', a: [0, 0], b: [10, 6] }, profile = profileOf([rect]); assert.ok('node' in profile);
  const ref: SketchShape = { kind: 'polygon', points: [[0, 9], [5, 9]], closed: false, construction: true };
  const bad = [{ kind: 'bezier' }, { kind: 'bezier', poles: [[0, 0], [1, 1]] }, { kind: 'bezier', poles: [[0, 0], [1, 1], [2, 0], [3, 3], [4, 0]] }, { kind: 'bezier', poles: [[null, 0], [1, 1], [2, 0]] }, { kind: 'bezier', poles: 'x' }];
  for (const b of bad) {
    const back = sketchShapes(JSON.parse(JSON.stringify({ ...profile.node, construction: [b, bzC, ref] })) as SketchNode);
    assert.deepEqual(back.done.map(d => d.kind), ['bezier', 'polygon'], JSON.stringify(b));
    assert.deepEqual(back.done[0], bzC);
  }
});

test('Select: a current Bezier goes aside like a circle and the profile is picked as without it', () => {
  const plane = xyPlane(), rect: SketchShape = { kind: 'rectangle', a: [0, 0], b: [10, 6] };
  const settled: SketchShape = { kind: 'polygon', points: [[20, 0], [30, 0], [30, 5]], closed: true, bulges: [0, 0, 0] };
  const pick = (shape: SketchShape | null, done: SketchShape[]) => startPicking({ plane, tool: 'bezier', shape, done }, 'select');
  // Current Bezier, a rectangle before it: the rectangle comes back as the outline, the Bezier waits beside it.
  let r = pick(bz, [rect]); assert.equal(r.shape?.kind, 'polygon'); assert.deepEqual(r.done, [bz]); assert.equal(r.tool, 'select');
  // Current Bezier, an outline before it.
  r = pick(bzC, [settled]); assert.deepEqual(r.shape, settled); assert.deepEqual(r.done, [bzC]);
  // Current Bezier and nothing to pick: no current shape, the Bezier is kept.
  r = pick(bz, []); assert.equal(r.shape, null); assert.deepEqual(r.done, [bz]);
  r = pick(bz, [line([0, 0], [1, 1])]); assert.equal(r.shape, null); assert.equal(r.done?.length, 2);
  // No current shape, a Bezier last in done: the rectangle before it still comes back; so with several Beziers after it.
  r = pick(null, [rect, bz]); assert.equal(r.shape?.kind, 'polygon'); assert.deepEqual(r.done, [bz]);
  r = pick(null, [settled, bz, bzC]); assert.deepEqual(r.shape, settled); assert.deepEqual(r.done, [bz, bzC]);
  r = pick(null, [bz, settled]); assert.deepEqual(r.shape, settled); assert.deepEqual(r.done, [bz]);
  r = pick(null, [bz]); assert.equal(r.shape, null); assert.deepEqual(r.done, [bz]);
  // Without any Bezier nothing changes: the rectangle comes back.
  r = pick(null, [rect]); assert.equal(r.shape?.kind, 'polygon'); assert.deepEqual(r.done, []);
});

test('#5350 joinOpen preserves cubic Bézier edges on join, close, and reversal (swapping cp1/cp2)', () => {
  // 1) Straight line + open cubic Bézier -> preserves beziers
  const openLine: SketchShape = { kind: 'polygon', points: [[0, 0], [10, 0]], closed: false };
  const openBez: SketchShape = {
    kind: 'polygon',
    points: [[10, 0], [20, 0]],
    bulges: [0],
    beziers: [{ cp1: [12, 10], cp2: [18, 10] }],
    closed: false,
  };
  const j1 = joinOpen([openLine, openBez], 1e-4);
  assert.equal(j1.length, 1);
  assert.equal(j1[0].kind, 'polygon');
  if (j1[0].kind === 'polygon') {
    assert.equal(j1[0].closed, false);
    assert.deepEqual(j1[0].points, [[0, 0], [10, 0], [20, 0]]);
    assert.deepEqual(j1[0].beziers, [null, { cp1: [12, 10], cp2: [18, 10] }, null]);
  }

  // 2) Two open cubic Béziers closing into a 2-vertex loop -> preserves both beziers on close
  const b1: SketchShape = {
    kind: 'polygon',
    points: [[0, 0], [20, 0]],
    bulges: [0],
    beziers: [{ cp1: [5, 10], cp2: [15, 10] }],
    closed: false,
  };
  const b2: SketchShape = {
    kind: 'polygon',
    points: [[20, 0], [0, 0]],
    bulges: [0],
    beziers: [{ cp1: [15, -10], cp2: [5, -10] }],
    closed: false,
  };
  const j2 = joinOpen([b1, b2], 1e-4);
  assert.equal(j2.length, 1);
  assert.equal(j2[0].kind, 'polygon');
  if (j2[0].kind === 'polygon') {
    assert.equal(j2[0].closed, true);
    assert.deepEqual(j2[0].points, [[0, 0], [20, 0]]);
    assert.deepEqual(j2[0].beziers, [
      { cp1: [5, 10], cp2: [15, 10] },
      { cp1: [15, -10], cp2: [5, -10] },
    ]);
  }

  // 3) Line + reversed open cubic Bézier -> reverses points and swaps cp1/cp2
  const l2: SketchShape = { kind: 'polygon', points: [[0, 0], [20, 0]], closed: false };
  const bRev: SketchShape = {
    kind: 'polygon',
    points: [[30, 10], [20, 0]],
    bulges: [0],
    beziers: [{ cp1: [28, 2], cp2: [22, 8] }],
    closed: false,
  };
  const j3 = joinOpen([l2, bRev], 1e-4);
  assert.equal(j3.length, 1);
  assert.equal(j3[0].kind, 'polygon');
  if (j3[0].kind === 'polygon') {
    assert.equal(j3[0].closed, false);
    assert.deepEqual(j3[0].points, [[0, 0], [20, 0], [30, 10]]);
    assert.deepEqual(j3[0].beziers, [null, { cp1: [22, 8], cp2: [28, 2] }, null]);
  }

  // 4) Two open cubic Béziers meeting tail-to-tail -> reverses second and closes cleanly into 2-vertex loop
  const b2TailRev: SketchShape = {
    kind: 'polygon',
    points: [[0, 0], [20, 0]],
    bulges: [0],
    beziers: [{ cp1: [5, -10], cp2: [15, -10] }],
    closed: false,
  };
  const j4 = joinOpen([b1, b2TailRev], 1e-4);
  assert.equal(j4.length, 1);
  assert.equal(j4[0].kind, 'polygon');
  if (j4[0].kind === 'polygon') {
    assert.equal(j4[0].closed, true);
    assert.deepEqual(j4[0].points, [[0, 0], [20, 0]]);
    assert.deepEqual(j4[0].beziers, [
      { cp1: [5, 10], cp2: [15, 10] },
      { cp1: [15, -10], cp2: [5, -10] },
    ]);
  }
});

test('#5356 pickSketch hits cubic Bézier edges and 2-vertex curved loops while ignoring invisible chords', () => {
  const bezPoly: Extract<SketchShape, { kind: 'polygon' }> = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [100, 0], [100, -50], [0, -50]],
    bulges: [0, 0, 0, 0],
    beziers: [{ cp1: [0, 80], cp2: [100, 80] }, null, null, null], // midpoint at (50, 60)
  };
  const idProj = (u: number, v: number) => [u, v] as const;
  assert.deepEqual(pickSketch(bezPoly, idProj, 50, 60), { kind: 'edge', i: 0 });
  assert.equal(pickSketch(bezPoly, idProj, 50, 0), null, 'straight chord must not be picked');

  const bez2V: Extract<SketchShape, { kind: 'polygon' }> = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [100, 0]],
    bulges: [0, 0],
    beziers: [
      { cp1: [0, 80], cp2: [100, 80] },
      { cp1: [100, -80], cp2: [0, -80] },
    ],
  };
  assert.deepEqual(pickSketch(bez2V, idProj, 50, 60), { kind: 'edge', i: 0 });
  assert.deepEqual(pickSketch(bez2V, idProj, 50, -60), { kind: 'edge', i: 1 });
  assert.equal(pickSketch(bez2V, idProj, 50, 0), null);
});

test('#5364 applyAnalyticCornerFillet preserves untouched Polygon.beziers and refuses Bézier-adjacent corners', () => {
  const poly: Extract<SketchShape, { kind: 'polygon' }> = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [100, 0], [100, 100], [0, 100]],
    bulges: [0, 0, 0, 0],
    beziers: [null, null, { cp1: [70, 130], cp2: [30, 130] }, null],
  };
  // Corner 1 is between straight edges 0 and 1; untouched Bézier on edge 2 shifts to index 3
  const okRes = applyAnalyticCornerFillet(poly, 1, 10);
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.shape.points.length, 5);
    assert.equal(okRes.shape.beziers?.length, 5);
    assert.deepEqual(okRes.shape.beziers?.[3], { cp1: [70, 130], cp2: [30, 130] });
    assert.equal(okRes.shape.beziers?.[1], null);
  }
  // Corners 2 and 3 are adjacent to the cubic Bézier edge 2 -> refused
  assert.equal(applyAnalyticCornerFillet(poly, 2, 10).ok, false);
  assert.equal(applyAnalyticCornerFillet(poly, 3, 10).ok, false);
});

test('#5367 corner, filletEdit, and chamferEdit keep Polygon.beziers aligned and refuse Bézier-overridden edges', () => {
  const poly: Extract<SketchShape, { kind: 'polygon' }> = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [100, 0], [100, 100], [0, 100]],
    bulges: [0, 0, 0, 0],
    beziers: [null, null, { cp1: [70, 130], cp2: [30, 130] }, null],
  };

  // Untouched corner 1: edge 2 shifts to index 3 with length 5
  const r1 = roundCorner(poly, 1, 10);
  assert.ok('shape' in r1);
  assert.equal(r1.shape.beziers?.length, 5);
  assert.deepEqual(r1.shape.beziers?.[3], { cp1: [70, 130], cp2: [30, 130] });
  assert.equal(r1.shape.beziers?.[1], null);

  const rEdit = roundStraightCornerForEdit(poly, 1, 10);
  assert.ok('shape' in rEdit);
  assert.equal(rEdit.shape.beziers?.length, 5);
  assert.deepEqual(rEdit.shape.beziers?.[3], { cp1: [70, 130], cp2: [30, 130] });

  const c1 = chamferCorner(poly, 1, 10);
  assert.ok('shape' in c1);
  assert.equal(c1.shape.beziers?.length, 5);
  assert.deepEqual(c1.shape.beziers?.[3], { cp1: [70, 130], cp2: [30, 130] });

  // Adjacent corner 2 -> refused across all three
  assert.ok('error' in roundCorner(poly, 2, 10));
  assert.ok('error' in roundStraightCornerForEdit(poly, 2, 10));
  assert.ok('error' in chamferCorner(poly, 2, 10));

  // Bézier override on a saved fillet or chamfer edge -> savedFilletRadius / savedChamferSetback returns undefined
  const filletWithBez: Extract<SketchShape, { kind: 'polygon' }> = {
    ...rEdit.shape,
    beziers: rEdit.shape.points.map((_, k) => (k === 1 ? { cp1: [95, 2], cp2: [98, 5] } : null)),
  };
  assert.equal(savedFilletRadius(rEdit.shape, 1), 10);
  assert.equal(savedFilletRadius(filletWithBez, 1), undefined);

  const chamferWithBez: Extract<SketchShape, { kind: 'polygon' }> = {
    ...c1.shape,
    beziers: c1.shape.points.map((_, k) => (k === 1 ? { cp1: [95, 2], cp2: [98, 5] } : null)),
  };
  assert.equal(savedChamferSetback(c1.shape, 1), 10);
  assert.equal(savedChamferSetback(chamferWithBez, 1), undefined);
});

test('#5373 trimAt, extendAt, and splitAt preserve Polygon.beziers and De Casteljau split cubic Bézier segments', () => {
  const bez0 = { cp1: [6, 12] as P2, cp2: [14, 12] as P2 };
  const poly: Extract<SketchShape, { kind: 'polygon' }> = {
    kind: 'polygon',
    points: [[0, 0], [20, 0], [20, 10], [0, 10]],
    closed: true,
    bulges: [0, 0, 0, 0],
    beziers: [bez0, null, null, null],
  };

  // 1) splitAt on straight edge 1 preserves untouched edge 0 Bézier
  const sp1 = splitAt([poly], [20, 5], 1);
  assert.ok('shapes' in sp1);
  const sp1Poly = sp1.shapes[0];
  assert.equal(sp1Poly.kind, 'polygon');
  if (sp1Poly.kind === 'polygon') {
    assert.equal(sp1Poly.points.length, 5);
    assert.equal(sp1Poly.beziers?.length, 5);
    assert.deepEqual(sp1Poly.beziers?.[0], bez0);
  }

  // 2) splitAt directly on cubic Bézier edge 0 performs exact De Casteljau subdivision
  const midPt = bezierPoint([[0, 0], bez0.cp1, bez0.cp2, [20, 0]], 0.5); // [10, 9]
  const spBez = splitAt([poly], midPt, 1);
  assert.ok('shapes' in spBez);
  const spBezPoly = spBez.shapes[0];
  assert.equal(spBezPoly.kind, 'polygon');
  if (spBezPoly.kind === 'polygon') {
    assert.equal(spBezPoly.points.length, 5);
    assert.ok(Math.hypot(spBezPoly.points[1][0] - midPt[0], spBezPoly.points[1][1] - midPt[1]) < 1e-4);
    assert.ok(spBezPoly.beziers?.[0] && spBezPoly.beziers?.[1], 'both split halves must remain cubic Béziers');
    const qLeft = bezierPoint([spBezPoly.points[0], spBezPoly.beziers![0]!.cp1, spBezPoly.beziers![0]!.cp2, spBezPoly.points[1]], 0.5);
    const qOrig = bezierPoint([[0, 0], bez0.cp1, bez0.cp2, [20, 0]], 0.25);
    assert.ok(Math.hypot(qLeft[0] - qOrig[0], qLeft[1] - qOrig[1]) < 1e-4, 'left half must match original curve at t=0.25');
  }

  // 3) trimAt on straight edge 2 preserves untouched edge 0 Bézier
  const cutter: SketchShape = { kind: 'polygon', points: [[10, -5], [10, 15]], closed: false };
  const tr = trimAt([poly, cutter], [15, 10], 1);
  assert.ok('shapes' in tr);
  const trPoly = tr.shapes.find(s => s.kind === 'polygon' && s.points.length >= 4);
  assert.ok(trPoly && trPoly.kind === 'polygon');
  if (trPoly && trPoly.kind === 'polygon') {
    assert.ok(trPoly.beziers?.some(b => b && b.cp1[0] === 6 && b.cp1[1] === 12), 'untouched Bézier must survive trimAt');
  }

  // 4) extendAt on straight edge 1 preserves untouched edge 0 Bézier; extending directly on Bézier end returns error
  const openWithBez: Extract<SketchShape, { kind: 'polygon' }> = {
    kind: 'polygon',
    points: [[0, 0], [10, 0], [20, 0]],
    closed: false,
    bulges: [0, 0, 0],
    beziers: [{ cp1: [3, 6], cp2: [7, 6] }, null, null],
  };
  const wall: SketchShape = { kind: 'polygon', points: [[30, -5], [30, 5]], closed: false };
  const ext = extendAt([openWithBez, wall], [18, 0], 1);
  assert.ok('shapes' in ext);
  const extPoly = ext.shapes[0];
  assert.equal(extPoly.kind, 'polygon');
  if (extPoly.kind === 'polygon') {
    assert.deepEqual(extPoly.points[2], [30, 0]);
    assert.deepEqual(extPoly.beziers?.[0], { cp1: [3, 6], cp2: [7, 6] });
  }
  const extOnBez = extendAt([openWithBez, wall], [2, 3], 3);
  assert.ok('error' in extOnBez, 'extending directly on a cubic Bézier end should return an error');
});
