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
