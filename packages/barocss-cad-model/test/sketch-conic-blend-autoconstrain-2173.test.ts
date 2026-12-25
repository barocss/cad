// #2173 Part 4: 2D Conic Sections (ρ), G1/G2 Hermite Blend Curves, and Rank-Verified Auto-Constrain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import {
  autoConstrainPolygon,
  blendCurveToBiarcOutline,
  buildBlendCurve2D,
  conicToBiarcOutline,
  evaluateBlendCurve2D,
  evaluateConic2D,
  outlineSegments,
  type Polygon,
} from '../src/sketch';
import {
  classifyRotationAngle,
  transformHvForRotation,
  transformRulesForMirror,
  transformRulesForRotation,
} from '../src/sketch/internal/transformConstraints';

const close = (a: number, b: number, tol = 1e-5) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

test('#2173 evaluateConic2D satisfies exact ρ shoulder ratio and conicToBiarcOutline extrudes cleanly', () => {
  const conic = { p0: [0, 0] as [number, number], apex: [10, 20] as [number, number], p2: [20, 0] as [number, number], rho: 0.65 };
  const start = evaluateConic2D(conic, 0);
  const mid = evaluateConic2D(conic, 0.5);
  const end = evaluateConic2D(conic, 1);

  assert.ok(close(start.point[0], 0) && close(start.point[1], 0));
  assert.ok(close(end.point[0], 20) && close(end.point[1], 0));
  // Shoulder ratio identity: C(0.5) = (1 - rho) * mid(p0, p2) + rho * apex = (10, 20 * 0.65 = 13).
  assert.ok(close(mid.point[0], 10) && close(mid.point[1], 13), `shoulder point = ${mid.point}`);

  // Tangent at t=0 aligns with (apex - p0) = (10, 20).
  const expectedT0 = [10 / Math.hypot(10, 20), 20 / Math.hypot(10, 20)];
  assert.ok(close(start.tangent[0], expectedT0[0]) && close(start.tangent[1], expectedT0[1]));

  // Close conic with its base chord and extrude in the kernel!
  const outline = conicToBiarcOutline(conic, 4);
  const segments = outlineSegments(outline.points, outline.bulges);
  let doc: StudioDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'loop', segments });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 5 });
  const ev = evaluatePart(doc, 1);
  assert.ok(ev.ok, JSON.stringify(!ev.ok && ev.error));
  assert.ok(ev.bodies[0].volume! > 500, `extruded conic volume=${ev.bodies[0].volume}`);
});

test('#2173 buildBlendCurve2D (G2 quintic) matches endpoint positions, unit tangents, AND signed curvatures analytically', () => {
  const k0 = 0.05;   // R = 20 mm circular arc entry
  const k1 = -0.025; // R = 40 mm reverse arc exit
  const blend = buildBlendCurve2D({
    p0: [0, 0],
    t0: [1, 0],
    k0,
    p1: [30, 15],
    t1: [1, 0],
    k1,
    continuity: 'g2',
  });
  assert.equal(blend.controlPoints.length, 6, 'G2 blend is degree-5 quintic Bézier');

  const e0 = evaluateBlendCurve2D(blend, 0);
  const e1 = evaluateBlendCurve2D(blend, 1);
  assert.ok(close(e0.point[0], 0) && close(e0.point[1], 0));
  assert.ok(close(e1.point[0], 30) && close(e1.point[1], 15));
  assert.ok(close(e0.tangent[0], 1) && Math.abs(e0.tangent[1]) < 1e-9);
  assert.ok(close(e1.tangent[0], 1) && Math.abs(e1.tangent[1]) < 1e-9);
  assert.ok(close(e0.curvature, k0, 1e-9), `start curvature ${e0.curvature} === ${k0}`);
  assert.ok(close(e1.curvature, k1, 1e-9), `end curvature ${e1.curvature} === ${k1}`);

  // Biarc outline preserves endpoints and builds smoothly.
  const biarc = blendCurveToBiarcOutline(blend, 6);
  assert.equal(biarc.points.length, 13);
  assert.ok(close(biarc.points[0][0], 0) && close(biarc.points[0][1], 0));
  assert.ok(close(biarc.points[biarc.points.length - 1][0], 30) && close(biarc.points[biarc.points.length - 1][1], 15));
});

test('#2173 autoConstrainPolygon infers H/V and equal-length without ever adding redundant or conflicting constraints', () => {
  // Slightly hand-sketched 20x20 square (within 1° and 0.5% length noise), completely unconstrained.
  const sloppySquare: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [
      [0, 0],
      [20.05, 0.12],
      [19.98, 20.04],
      [-0.1, 19.96],
    ],
  };

  const res = autoConstrainPolygon(sloppySquare, { angleTolDeg: 2, lengthTolRel: 0.02 });
  assert.ok(res.added.length >= 4, `inferred >=4 non-redundant constraints, got ${res.added.length}`);
  assert.ok(res.dofAfter < res.dofBefore, `DoF dropped ${res.dofBefore} -> ${res.dofAfter}`);
  assert.ok(res.status === 'under-constrained' || res.status === 'fully-constrained', `no redundancy/conflict: ${res.status}`);
  // Specifically check that H, V, and equal were inferred without over-constraining the closing loop!
  assert.ok(res.added.some(a => a.kind === 'horizontal'));
  assert.ok(res.added.some(a => a.kind === 'vertical'));
  assert.ok(res.added.some(a => a.kind === 'equal'));
});

test('#5420 conicBlend guards NaN/Infinity inputs in evaluateConic2D, conicToBiarcOutline, buildBlendCurve2D, and evaluateBlendCurve2D', () => {
  const validConic = { p0: [0, 0] as [number, number], apex: [10, 10] as [number, number], p2: [20, 0] as [number, number], rho: 0.5 };
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => evaluateConic2D(validConic, bad), RangeError);
    assert.throws(() => evaluateConic2D({ ...validConic, p0: [bad, 0] }, 0.5), RangeError);
    assert.throws(() => evaluateConic2D({ ...validConic, apex: [10, bad] }, 0.5), RangeError);
    assert.throws(() => evaluateConic2D({ ...validConic, p2: [20, bad] }, 0.5), RangeError);
    assert.throws(() => conicToBiarcOutline({ ...validConic, p0: [bad, 0] }), RangeError);
    assert.throws(() => conicToBiarcOutline(validConic, bad), RangeError);

    assert.throws(
      () => buildBlendCurve2D({ p0: [0, 0], t0: [1, 0], k0: bad, p1: [20, 10], t1: [1, 0], k1: 0, continuity: 'g2' }),
      RangeError,
    );
    assert.throws(
      () => buildBlendCurve2D({ p0: [0, 0], t0: [1, 0], k0: 0, p1: [20, 10], t1: [1, 0], k1: bad, continuity: 'g2' }),
      RangeError,
    );
    assert.throws(
      () => buildBlendCurve2D({ p0: [0, 0], t0: [1, 0], p1: [20, 10], t1: [1, 0], continuity: 'g1', tension0: bad }),
      RangeError,
    );
    assert.throws(
      () => buildBlendCurve2D({ p0: [0, 0], t0: [1, 0], p1: [20, 10], t1: [1, 0], continuity: 'g1', tension1: bad }),
      RangeError,
    );
    assert.throws(
      () => buildBlendCurve2D({ p0: [bad, 0], t0: [1, 0], p1: [20, 10], t1: [1, 0], continuity: 'g1' }),
      RangeError,
    );
  }
  const validBlend = buildBlendCurve2D({ p0: [0, 0], t0: [1, 0], p1: [20, 10], t1: [1, 0], continuity: 'g1' });
  assert.throws(() => evaluateBlendCurve2D(validBlend, Number.NaN), RangeError);
  assert.throws(() => blendCurveToBiarcOutline(validBlend, Number.NaN), RangeError);
});

test('#5426 autoConstrainPolygon skips Polygon.beziers, NaN bulges, and invalid options; transformConstraints rejects non-finite angles and zero mirror dir', () => {
  // 1) autoConstrainPolygon must not treat cubic Bézier edge 0 or NaN-bulge edge 2 as straight edges
  const bezierAndNanPoly: Polygon = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [20, 0], [20, 20], [0, 20]],
    bulges: [0, 0, Number.NaN, 0],
    beziers: [{ cp1: [5, 8], cp2: [15, 8] }, null, null, null],
  };
  const acRes = autoConstrainPolygon(bezierAndNanPoly, { angleTolDeg: 2, lengthTolRel: 0.02 });
  for (const c of acRes.added) {
    if (c.kind === 'horizontal' || c.kind === 'vertical') {
      assert.notEqual(c.edge, 0, 'cubic Bézier edge 0 must not be constrained H/V');
      assert.notEqual(c.edge, 2, 'NaN-bulge edge 2 must not be constrained H/V');
    } else if (c.kind === 'parallel' || c.kind === 'perpendicular' || c.kind === 'equal') {
      assert.ok(c.a !== 0 && c.b !== 0, 'cubic Bézier edge 0 must not participate in straight-edge rules');
      assert.ok(c.a !== 2 && c.b !== 2, 'NaN-bulge edge 2 must not participate in straight-edge rules');
    }
  }

  // Invalid options return cleanly with 0 added constraints
  const rect: Polygon = { kind: 'polygon', closed: true, points: [[0, 0], [20, 0], [20, 20], [0, 20]] };
  assert.equal(autoConstrainPolygon(rect, { angleTolDeg: Number.NaN }).added.length, 0);
  assert.equal(autoConstrainPolygon(rect, { lengthTolRel: Number.POSITIVE_INFINITY }).added.length, 0);
  assert.equal(autoConstrainPolygon(rect, { centerTolMM: -1 }).added.length, 0);
  assert.equal(autoConstrainPolygon(rect, { maxAdded: Number.NaN }).added.length, 0);

  // Non-finite vertex coordinates must return cleanly before calling solveGcs2D (never throw RangeError)
  const nanVertexPoly: Polygon = { kind: 'polygon', closed: true, points: [[Number.NaN, 0], [20, 0], [20, 20], [0, 20]] };
  const nanVertexRes = autoConstrainPolygon(nanVertexPoly);
  assert.equal(nanVertexRes.added.length, 0);
  assert.equal(nanVertexRes.status, 'conflicting');

  // 2) transformConstraints guards
  for (const badAngle of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => classifyRotationAngle(badAngle), RangeError);
    assert.throws(() => transformHvForRotation({ h: [0, 2], v: [1, 3] }, badAngle), RangeError);
    assert.throws(
      () => transformRulesForRotation([{ kind: 'dx', a: 0, b: 1, value: 10 }], badAngle, p => [p[0], p[1]]),
      RangeError,
    );
  }
  const filteredFix = transformRulesForRotation(
    [{ kind: 'fix', point: 0, at: [Number.NaN, 10] }],
    0,
    p => [p[0], p[1]],
  );
  assert.equal(filteredFix, undefined, 'non-finite fix.at must not leak NaN coordinates');

  assert.throws(
    () => transformRulesForMirror([{ kind: 'cgap', edge: 0, circle: 0, axis: 0, side: 1, value: 5 }], 'hv', [0, 0], p => [p[0], p[1]]),
    RangeError,
    'zero mirror direction vector must throw instead of flipping cgap side',
  );
  assert.throws(
    () => transformRulesForMirror([{ kind: 'cgap', edge: 0, circle: 0, axis: 0, side: 1, value: 5 }], 'hv', [Number.NaN, 1], p => [p[0], p[1]]),
    RangeError,
  );
});
