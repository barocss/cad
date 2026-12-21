import test from 'node:test';
import assert from 'node:assert/strict';
import {
  writeDxf,
  parseDxf,
  dxfToSketchCurves,
  isDxfWriteError,
} from '../dist/index.js';

const TOL = 1e-9;
const near = (a, b, what, tol = TOL) =>
  assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${what}: ${a} vs ${b}`);
const nearXY = (a, b, what, tol = TOL) => {
  near(a[0], b[0], `${what}.x`, tol);
  near(a[1], b[1], `${what}.y`, tol);
};

/** Evaluates a rational quadratic Bezier (degree-2 NURBS with knots [0,0,0,1,1,1]) at u in [0, 1]. */
function evalRationalQuad(seg, u) {
  const [p0, p1, p2] = seg.controlPoints;
  const [w0, w1, w2] = seg.weights ?? [1, 1, 1];
  const om = 1 - u;
  const b0 = om * om * w0;
  const b1 = 2 * om * u * w1;
  const b2 = u * u * w2;
  const denom = b0 + b1 + b2;
  return [
    (b0 * p0[0] + b1 * p1[0] + b2 * p2[0]) / denom,
    (b0 * p0[1] + b1 * p1[1] + b2 * p2[1]) / denom,
  ];
}

/** Evaluates a circular arc segment at fraction f in [0, 1]. */
function evalArcFrac(seg, f) {
  const [cx, cy] = seg.center;
  const r = Math.hypot(seg.start[0] - cx, seg.start[1] - cy);
  const a0 = Math.atan2(seg.start[1] - cy, seg.start[0] - cx);
  const a1 = Math.atan2(seg.end[1] - cy, seg.end[0] - cx);
  let sweep = seg.direction === 'ccw' ? a1 - a0 : a0 - a1;
  while (sweep <= 1e-12) sweep += 2 * Math.PI;
  if (sweep > 2 * Math.PI + 1e-9) sweep -= 2 * Math.PI;
  const a = a0 + (seg.direction === 'ccw' ? sweep : -sweep) * f;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

/** Samples points along a loop's segments for geometric containment/midpoint checks. */
function sampleLoopPoints(loop) {
  const pts = [];
  for (const s of loop.segments) {
    if (s.kind === 'line') {
      pts.push(s.start, [(s.start[0] + s.end[0]) / 2, (s.start[1] + s.end[1]) / 2], s.end);
    } else if (s.kind === 'arc') {
      for (let k = 0; k <= 16; k++) pts.push(evalArcFrac(s, k / 16));
    } else if (s.kind === 'nurbs') {
      for (let k = 0; k <= 16; k++) pts.push(evalRationalQuad(s, k / 16));
    }
  }
  return pts;
}

function minDistToPoint(pts, target) {
  let best = Infinity;
  for (const p of pts) {
    const d = Math.hypot(p[0] - target[0], p[1] - target[1]);
    if (d < best) best = d;
  }
  return best;
}

test('#4991 writeDxf -> parseDxf round-trips scaleY and negative mirror scales, and rejects zero/non-finite', () => {
  const baseBlock = {
    name: 'UNIT_BOX',
    entities: [{ type: 'line', a: [0, 0], b: [10, 0] }],
  };

  const cases = [
    { label: 'anisotropic {scale:2, scaleY:1}', insert: { type: 'insert', block: 'UNIT_BOX', at: [5, 6], scale: 2, scaleY: 1 }, expectScale: 2, expectScaleY: 1 },
    { label: 'scaleY-only {scaleY:2}', insert: { type: 'insert', block: 'UNIT_BOX', at: [7, 8], scaleY: 2 }, expectScale: undefined, expectScaleY: 2 },
    { label: 'X-mirror {scale:-1, scaleY:1}', insert: { type: 'insert', block: 'UNIT_BOX', at: [9, 10], scale: -1, scaleY: 1 }, expectScale: -1, expectScaleY: 1 },
    { label: 'Y-mirror {scale:1, scaleY:-1}', insert: { type: 'insert', block: 'UNIT_BOX', at: [11, 12], scale: 1, scaleY: -1 }, expectScale: undefined, expectScaleY: -1 },
    { label: 'uniform negative {scale:-2}', insert: { type: 'insert', block: 'UNIT_BOX', at: [1, 2], scale: -2 }, expectScale: -2, expectScaleY: undefined },
  ];

  for (const tc of cases) {
    const { text } = writeDxf({ units: 'mm', blocks: [baseBlock], entities: [tc.insert] });
    const parsed = parseDxf(text);
    assert.equal(parsed.document.entities.length, 1, tc.label);
    const out = parsed.document.entities[0];
    assert.equal(out.type, 'insert', tc.label);
    nearXY(out.at, tc.insert.at, tc.label);
    assert.equal(out.scale, tc.expectScale, `${tc.label}: scale`);
    assert.equal(out.scaleY, tc.expectScaleY, `${tc.label}: scaleY`);
  }

  const badScales = [
    { scale: 0 },
    { scaleY: 0 },
    { scale: 2, scaleY: 0 },
    { scale: NaN },
    { scaleY: NaN },
    { scale: Infinity },
    { scaleY: -Infinity },
  ];
  for (const bad of badScales) {
    assert.throws(
      () => writeDxf({ units: 'mm', blocks: [baseBlock], entities: [{ type: 'insert', block: 'UNIT_BOX', at: [0, 0], ...bad }] }),
      (err) => isDxfWriteError(err) && err.code === 'BAD_ENTITY',
      `expected BAD_ENTITY for ${JSON.stringify(bad)}`,
    );
  }
});

test('#4991 dxfToSketchCurves: closed SLOT (LINE + ARC) under anisotropic & mirrored INSERT', () => {
  // Local slot: two horizontal lines at y=-5 and y=5 from x=0 to x=20,
  // right semicircle centered at (20, 0) r=5 (-90°..90°), left semicircle centered at (0, 0) r=5 (90°..270°).
  const slotBlock = {
    name: 'SLOT_ARC',
    entities: [
      { type: 'line', a: [0, -5], b: [20, -5] },
      { type: 'arc', center: [20, 0], radius: 5, start: 270, end: 90 },
      { type: 'line', a: [20, 5], b: [0, 5] },
      { type: 'arc', center: [0, 0], radius: 5, start: 90, end: 270 },
    ],
  };

  // 1) Anisotropic scale { scale: 2, scaleY: 1 }
  {
    const { text } = writeDxf({
      units: 'mm',
      blocks: [slotBlock],
      entities: [{ type: 'insert', block: 'SLOT_ARC', at: [0, 0], scale: 2, scaleY: 1 }],
    });
    const sk = dxfToSketchCurves(text);
    assert.equal(sk.loops.length, 1, 'anisotropic LINE+ARC slot must form 1 closed loop');
    assert.equal(sk.openPaths.length, 0, 'anisotropic LINE+ARC slot must have 0 open paths');
    assert.equal(sk.profiles.length, 1);

    const pts = sampleLoopPoints(sk.loops[0]);
    // Right arc midpoint: local (25, 0) -> transformed (50, 0)
    // Left arc midpoint: local (-5, 0) -> transformed (-10, 0)
    // Right arc 45° point: local (20 + 5*cos45, 5*sin45) -> transformed (40 + 10*cos45, 5*sin45)
    assert.ok(minDistToPoint(pts, [50, 0]) <= 1e-9, 'right arc apex at (50, 0)');
    assert.ok(minDistToPoint(pts, [-10, 0]) <= 1e-9, 'left arc apex at (-10, 0)');
    const c45 = Math.SQRT1_2;
    assert.ok(minDistToPoint(pts, [40 + 10 * c45, 5 * c45]) <= 1e-9, 'right arc 45° exact elliptical point');

    // Also verify polyline mode closes cleanly
    const skPoly = dxfToSketchCurves(text, { ellipseMode: 'polyline' });
    assert.equal(skPoly.loops.length, 1, 'anisotropic LINE+ARC slot in polyline mode must form 1 closed loop');
    assert.equal(skPoly.openPaths.length, 0);
  }

  // 2) Mirrored scale { scale: -1, scaleY: 1 }
  {
    const { text } = writeDxf({
      units: 'mm',
      blocks: [slotBlock],
      entities: [{ type: 'insert', block: 'SLOT_ARC', at: [0, 0], scale: -1, scaleY: 1 }],
    });
    const sk = dxfToSketchCurves(text);
    assert.equal(sk.loops.length, 1, 'mirrored LINE+ARC slot must form 1 closed loop');
    assert.equal(sk.openPaths.length, 0, 'mirrored LINE+ARC slot must have 0 open paths');
    assert.equal(sk.profiles.length, 1);

    // Conformal mirror should preserve exact circular arcs (not downgrade to NURBS)
    assert.ok(sk.curves.some(c => c.kind === 'arc'), 'mirrored conformal ARC stays arc');
    assert.ok(!sk.curves.some(c => c.kind === 'nurbs'), 'mirrored conformal ARC does not become NURBS');

    const pts = sampleLoopPoints(sk.loops[0]);
    // Local (25, 0) -> (-25, 0); local (-5, 0) -> (5, 0)
    assert.ok(minDistToPoint(pts, [-25, 0]) <= 1e-9, 'mirrored right arc apex at (-25, 0)');
    assert.ok(minDistToPoint(pts, [5, 0]) <= 1e-9, 'mirrored left arc apex at (5, 0)');
  }
});

test('#4991 dxfToSketchCurves: closed bulged LWPOLYLINE SLOT under anisotropic & mirrored INSERT', () => {
  const slotPolyBlock = {
    name: 'SLOT_POLY',
    entities: [
      {
        type: 'lwpolyline',
        closed: true,
        points: [[0, -5], [20, -5], [20, 5], [0, 5]],
        bulges: [0, 1, 0, 1],
      },
    ],
  };

  // 1) Anisotropic scale { scale: 2, scaleY: 1 }
  {
    const { text } = writeDxf({
      units: 'mm',
      blocks: [slotPolyBlock],
      entities: [{ type: 'insert', block: 'SLOT_POLY', at: [0, 0], scale: 2, scaleY: 1 }],
    });
    const sk = dxfToSketchCurves(text);
    assert.equal(sk.loops.length, 1, 'anisotropic bulged LWPOLYLINE slot must form 1 closed loop');
    assert.equal(sk.openPaths.length, 0, 'anisotropic bulged LWPOLYLINE slot must have 0 open paths');

    const pts = sampleLoopPoints(sk.loops[0]);
    assert.ok(minDistToPoint(pts, [50, 0]) <= 1e-9, 'bulged right apex at (50, 0)');
    assert.ok(minDistToPoint(pts, [-10, 0]) <= 1e-9, 'bulged left apex at (-10, 0)');
    const c45 = Math.SQRT1_2;
    assert.ok(minDistToPoint(pts, [40 + 10 * c45, 5 * c45]) <= 1e-9, 'bulged right 45° exact elliptical point');
  }

  // 2) Mirrored scale { scale: -1, scaleY: 1 }
  {
    const { text } = writeDxf({
      units: 'mm',
      blocks: [slotPolyBlock],
      entities: [{ type: 'insert', block: 'SLOT_POLY', at: [0, 0], scale: -1, scaleY: 1 }],
    });
    const sk = dxfToSketchCurves(text);
    assert.equal(sk.loops.length, 1, 'mirrored bulged LWPOLYLINE slot must form 1 closed loop');
    assert.equal(sk.openPaths.length, 0, 'mirrored bulged LWPOLYLINE slot must have 0 open paths');

    const pts = sampleLoopPoints(sk.loops[0]);
    assert.ok(minDistToPoint(pts, [-25, 0]) <= 1e-9, 'mirrored bulged right apex at (-25, 0)');
    assert.ok(minDistToPoint(pts, [5, 0]) <= 1e-9, 'mirrored bulged left apex at (5, 0)');
  }
});

test('#4991 dxfToSketchCurves: partial ELLIPSE sector & CIRCLE under anisotropic & mirrored INSERT', () => {
  // Local quarter-ellipse sector: center (0,0), major (10,0), ratio 0.5 -> minor (0,5), start 0..pi/2,
  // closed with two radial lines (0,5)->(0,0)->(10,0).
  const sectorBlock = {
    name: 'ELLIPSE_SECTOR',
    entities: [
      { type: 'ellipse', center: [0, 0], major: [10, 0], ratio: 0.5, start: 0, end: Math.PI / 2 },
      { type: 'line', a: [0, 5], b: [0, 0] },
      { type: 'line', a: [0, 0], b: [10, 0] },
    ],
  };

  const c45 = Math.SQRT1_2;

  // 1) Anisotropic scale { scale: 2, scaleY: 1 }: major becomes (20, 0), minor stays (0, 5), midpoint = (20*c45, 5*c45)
  {
    const { text } = writeDxf({
      units: 'mm',
      blocks: [sectorBlock],
      entities: [{ type: 'insert', block: 'ELLIPSE_SECTOR', at: [0, 0], scale: 2, scaleY: 1 }],
    });
    const sk = dxfToSketchCurves(text);
    assert.equal(sk.loops.length, 1, 'anisotropic partial ELLIPSE sector must form 1 closed loop');
    assert.equal(sk.openPaths.length, 0, 'anisotropic partial ELLIPSE sector must have 0 open paths');

    const nurbsSeg = sk.loops[0].segments.find(s => s.kind === 'nurbs');
    assert.ok(nurbsSeg, 'anisotropic ellipse emits NURBS segment');
    const mid = evalRationalQuad(nurbsSeg, 0.5);
    nearXY(mid, [20 * c45, 5 * c45], 'anisotropic partial ellipse exact midpoint');
  }

  // 2) Mirrored scale { scale: -1, scaleY: 1 }: major becomes (-10, 0), minor stays (0, 5), midpoint = (-10*c45, 5*c45) in Q2!
  {
    const { text } = writeDxf({
      units: 'mm',
      blocks: [sectorBlock],
      entities: [{ type: 'insert', block: 'ELLIPSE_SECTOR', at: [0, 0], scale: -1, scaleY: 1 }],
    });
    const sk = dxfToSketchCurves(text);
    assert.equal(sk.loops.length, 1, 'mirrored partial ELLIPSE sector must form 1 closed loop');
    assert.equal(sk.openPaths.length, 0, 'mirrored partial ELLIPSE sector must have 0 open paths');

    const nurbsSeg = sk.loops[0].segments.find(s => s.kind === 'nurbs');
    assert.ok(nurbsSeg, 'mirrored ellipse emits NURBS segment');
    const mid = evalRationalQuad(nurbsSeg, 0.5);
    nearXY(mid, [-10 * c45, 5 * c45], 'mirrored partial ellipse exact midpoint in Q2');
  }

  // 3) CIRCLE under anisotropic scale { scale: 2, scaleY: 1 } -> exact closed ellipse (rx=20, ry=10)
  {
    const circleBlock = {
      name: 'UNIT_CIRCLE',
      entities: [{ type: 'circle', center: [0, 0], radius: 10 }],
    };
    const { text } = writeDxf({
      units: 'mm',
      blocks: [circleBlock],
      entities: [{ type: 'insert', block: 'UNIT_CIRCLE', at: [0, 0], scale: 2, scaleY: 1 }],
    });
    const sk = dxfToSketchCurves(text);
    assert.equal(sk.loops.length, 1, 'anisotropic CIRCLE must form 1 closed loop');
    assert.equal(sk.openPaths.length, 0);
    const pts = sampleLoopPoints(sk.loops[0]);
    assert.ok(minDistToPoint(pts, [20, 0]) <= 1e-9, 'stretched circle +X apex at (20, 0)');
    assert.ok(minDistToPoint(pts, [0, 10]) <= 1e-9, 'stretched circle +Y apex at (0, 10)');
    assert.ok(minDistToPoint(pts, [20 * c45, 10 * c45]) <= 1e-9, 'stretched circle 45° exact point');
  }
});
