import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBrep,
  evaluateCurve,
  explodeTextContour,
  quadraticToCubicBezierCurve,
  validateCurve,
} from '@barocss/cad';
import {
  explodeTextContours,
  extrudeExplodedText,
} from '../src/index.ts';

function evalQuad(a, c, b, t) {
  const u = 1 - t;
  return [
    u * u * a[0] + 2 * u * t * c[0] + t * t * b[0],
    u * u * a[1] + 2 * u * t * c[1] + t * t * b[1],
  ];
}

test('quadraticToCubicBezierCurve elevates quadratic Bézier with zero geometric error', () => {
  const a = [2, 1];
  const c = [8, 12];
  const b = [14, 3];
  const cubic = quadraticToCubicBezierCurve(a, c, b, { id: 'q_to_c', z: 5 });
  assert.equal(cubic.degree, 3);
  assert.deepEqual(cubic.knots, [0, 0, 0, 0, 1, 1, 1, 1]);
  assert.deepEqual(cubic.weights, [1, 1, 1, 1]);
  validateCurve(cubic);

  for (let i = 0; i <= 20; i++) {
    const t = i / 20;
    const p = evaluateCurve(cubic, t);
    const q = evalQuad(a, c, b, t);
    assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-12, `deviation at t=${t}`);
    assert.ok(Math.abs(p[2] - 5) < 1e-12);
  }
});

test('explodeTextContour expands all-off-curve TrueType spline into smooth tangent arcs and chunked cubic BSplines', () => {
  // 8 off-curve control points forming a closed octagonally approximated circle (standard TTF O-shape)
  const r = 10;
  const k = r / Math.cos(Math.PI / 8);
  const pts = Array.from({ length: 8 }, (_, i) => {
    const ang = (i * Math.PI) / 4;
    return { x: 20 + k * Math.cos(ang), y: 15 + k * Math.sin(ang), onCurve: false };
  });

  const exploded = explodeTextContour(pts, { tolerance: 0.01, curveMode: 'arcs-and-lines', idPrefix: 'circle_ttf' });
  assert.ok(exploded.spans.length === 8);
  assert.ok(exploded.cubicCurves.length === 1);
  assert.equal(exploded.cubicCurves[0].degree, 3);
  assert.ok(exploded.segments.some(s => s.kind === 'arc'), 'expected smooth circular arcs');
  assert.ok(exploded.segments.every((s, idx, arr) => {
    const next = arr[(idx + 1) % arr.length];
    return Math.hypot(s.end[0] - next.start[0], s.end[1] - next.start[1]) < 1e-10;
  }), 'contour must be closed end-to-end');
});

test('explodeTextContour splits large spline chains into <= 64-pole cubic BSplines', () => {
  // 48-point alternating contour -> exceeds single 64-pole Curve if unchunked
  const pts = [];
  for (let i = 0; i < 30; i++) {
    const a0 = (i / 30) * Math.PI * 2;
    const a1 = ((i + 0.5) / 30) * Math.PI * 2;
    pts.push({ x: 30 + 20 * Math.cos(a0), y: 30 + 20 * Math.sin(a0), onCurve: true });
    pts.push({ x: 30 + 24 * Math.cos(a1), y: 30 + 24 * Math.sin(a1), onCurve: false });
  }
  const exploded = explodeTextContour(pts, { tolerance: 0.05, idPrefix: 'long_glyph' });
  assert.ok(exploded.cubicCurves.length >= 2, 'must chunk into valid <=64-pole Curves');
  for (const c of exploded.cubicCurves) {
    assert.ok(c.controlPoints.length <= 64);
    validateCurve(c);
  }
});

test('explodeTextContours preserves outer contours and inner holes for O and extrudes strict solid B-rep', () => {
  // Outer curved O + inner curved hole O
  const ring = (rx, ry, reverse) => {
    const pts = Array.from({ length: 8 }, (_, idx) => {
      const i = reverse ? (8 - idx) % 8 : idx;
      const ang = (i * Math.PI) / 4;
      const on = i % 2 === 0;
      const radX = on ? rx : rx / Math.cos(Math.PI / 4);
      const radY = on ? ry : ry / Math.cos(Math.PI / 4);
      return { x: 20 + radX * Math.cos(ang), y: 20 + radY * Math.sin(ang), onCurve: on };
    });
    return pts;
  };
  const exploded = explodeTextContours([ring(8, 10, false), ring(4, 6, true)], { tolerance: 0.005, idPrefix: 'glyph_O' });
  assert.equal(exploded.components.length, 1);
  assert.equal(exploded.components[0].holes.length, 1);
  assert.ok(exploded.cubicCurves.length >= 2);

  const extruded = extrudeExplodedText(exploded.components, { height: 3, id: 'glyph_O_solid', tag: 'letterO' });
  assert.equal(extruded.check.valid, true);
  assert.equal(checkBrep(extruded.brep, { strict: true }).valid, true);
  assert.ok(extruded.brep.faces.some(f => f.name?.endsWith('.top')));
  assert.ok(extruded.brep.faces.some(f => f.name?.endsWith('.bottom')));
  assert.ok(extruded.brep.loops.some(l => l.kind === 'inner'), 'expected inner hole loop on extruded O');
});
