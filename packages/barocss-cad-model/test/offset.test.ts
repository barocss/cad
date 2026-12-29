import test from 'node:test';
import assert from 'node:assert/strict';
import { offsetShape, offsetShapes } from '../src/sketch/offset';
import { splitAt } from '../src/sketch/trim';

test('offset: rectangles, circles, slots and straight outlines grow or shrink; too far is refused', () => {
  assert.deepEqual(offsetShape({ kind: 'rectangle', a: [0, 0], b: [20, 10] }, 2), { shape: { kind: 'rectangle', a: [-2, -2], b: [22, 12] } });
  assert.deepEqual(offsetShape({ kind: 'circle', c: [0, 0], r: 5 }, -2), { shape: { kind: 'circle', c: [0, 0], r: 3 } });
  assert.deepEqual(offsetShape({ kind: 'slot', a: [0, 0], b: [20, 0], r: 2 }, 1),
    { shape: { kind: 'slot', a: [0, 0], b: [20, 0], r: 3 } });
  assert.ok('error' in offsetShape({ kind: 'rectangle', a: [0, 0], b: [20, 10] }, -5));
  // An L outline (clockwise or not), 1 mm in: every edge moved in by 1.
  const L = { kind: 'polygon' as const, points: [[0, 0], [20, 0], [20, 5], [5, 5], [5, 15], [0, 15]] as [number, number][], closed: true };
  const r = offsetShape(L, -1);
  assert.ok('shape' in r && r.shape.kind === 'polygon');
  assert.deepEqual(r.shape.points, [[1, 1], [19, 1], [19, 4], [4, 4], [4, 14], [1, 14]]);
  const cw = offsetShape({ ...L, points: [...L.points].reverse() }, -1);
  assert.ok('shape' in cw && cw.shape.kind === 'polygon' && cw.shape.points.some(p => p[0] === 19 && p[1] === 4));
  assert.ok('error' in offsetShape(L, -3), 'the 5 mm leg would turn round');
  assert.ok('error' in offsetShape({ ...L, closed: false }, 1));
});

test('offset: a rounded rectangle (tangent arcs) moves out piece by piece; its arcs about their centres', async () => {
  const { arcOf } = await import('../src/sketch/profile');
  const t = Math.tan(Math.PI / 8); // a quarter arc's bulge
  // 20 × 10 with R2 corners, counter-clockwise.
  const pts: [number, number][] = [[2, 0], [18, 0], [20, 2], [20, 8], [18, 10], [2, 10], [0, 8], [0, 2]];
  const bulges = [0, t, 0, t, 0, t, 0, t];
  const r = offsetShape({ kind: 'polygon', points: pts, closed: true, bulges }, 1);
  assert.ok('shape' in r && r.shape.kind === 'polygon');
  assert.deepEqual(r.shape.points, [[2, -1], [18, -1], [21, 2], [21, 8], [18, 11], [2, 11], [-1, 8], [-1, 2]]);
  const a = arcOf(r.shape.points[1], r.shape.points[2], r.shape.bulges![1]);
  assert.deepEqual([Math.round(a.center[0] * 1e6) / 1e6, Math.round(a.center[1] * 1e6) / 1e6, Math.round(a.radius * 1e6) / 1e6], [18, 2, 3]);
  assert.ok('error' in offsetShape({ kind: 'polygon', points: pts, closed: true, bulges }, -2.5), 'past the R2 corners');
  const source = { kind: 'polygon' as const, points: pts, closed: true, bulges };
  for (const distance of [-1.99, -1.990001]) {
    const result = offsetShape(source, distance);
    assert.ok('error' in result && /arc.*radius/i.test(result.error));
  }
  const nearFloor = offsetShape(source, -1.989999);
  assert.ok('shape' in nearFloor && nearFloor.shape.kind === 'polygon');
  const rebuilt = nearFloor.shape;
  for (const i of [1, 3, 5, 7]) {
    const arc = arcOf(rebuilt.points[i], rebuilt.points[(i + 1) % pts.length], rebuilt.bulges![i]);
    assert.ok(Math.abs(arc.radius - 0.010001) < 1e-12);
  }
});

test('offset: arcs meeting their neighbours at corners — the moved pieces cut back or run on to meet', async () => {
  const { arcOf } = await import('../src/sketch/profile');
  // A door arch, counter-clockwise: the top arc meets both sides at corners.
  const pts: [number, number][] = [[0, 0], [20, 0], [20, 10], [0, 10]], bulges = [0, 0, 0.3, 0];
  const top = arcOf(pts[2], pts[3], 0.3);
  for (const d of [1.5, -1.5]) {
    const r = offsetShape({ kind: 'polygon', points: pts, closed: true, bulges }, d);
    assert.ok('shape' in r && r.shape.kind === 'polygon', String(d));
    const q = r.shape.points, b = r.shape.bulges!;
    assert.deepEqual([q[0], q[1]], [[-d, -d], [20 + d, -d]]);
    assert.equal(q[2][0], 20 + d); assert.equal(q[3][0], -d);
    // The arc about the same centre, its radius moved by d, through the new corners.
    const a = arcOf(q[2], q[3], b[2]);
    const near = (x: number, y: number) => assert.ok(Math.abs(x - y) < 1e-5, `${x} ≠ ${y}`);
    near(a.center[0], top.center[0]); near(a.center[1], top.center[1]); near(a.radius, top.radius + d);
    assert.ok(b[2] > 0 && b[0] === 0 && b[1] === 0 && b[3] === 0);
  }
  // A lens of two arcs: circle meets circle at both corners.
  const lens = { kind: 'polygon' as const, points: [[0, 0], [20, 0]] as [number, number][], closed: true, bulges: [-0.4, -0.4] };
  const L0 = arcOf([0, 0], [20, 0], -0.4);
  const r = offsetShape(lens, 1);
  assert.ok('shape' in r && r.shape.kind === 'polygon');
  const q = r.shape.points, a = arcOf(q[0], q[1], r.shape.bulges![0]);
  assert.ok(Math.abs(a.radius - (L0.radius + 1)) < 1e-5);
  assert.ok(q[0][0] < 0 && q[1][0] > 20 && Math.abs(q[0][1]) < 1e-6, JSON.stringify(q));
  assert.ok('error' in offsetShape(lens, -4), 'the lens is about 3.4 mm thick at most on each side');
});

test('offset: a Split circle keeps native-circle Out and In for either winding', () => {
  const center: [number, number] = [5000, -7000], seam: [number, number] = [5006, -6992];
  const circle = { kind: 'circle' as const, c: center, r: 10 };
  const split = splitAt([circle], seam, 0.01);
  assert.ok('shapes' in split && split.shapes.length === 1);
  const shape = split.shapes[0];
  assert.ok(shape.kind === 'polygon' && shape.closed);
  assert.deepEqual(shape.bulges, [1, 1]);
  const reversed = { ...shape, points: [...shape.points].reverse(), bulges: [-1, -1] };
  for (const input of [shape, reversed]) {
    for (const distance of [2, -2, 12]) {
      const out = offsetShape(input, distance), ordinary = offsetShape(circle, distance), radius = 10 + distance;
      assert.ok('shape' in ordinary && ordinary.shape.kind === 'circle' && ordinary.shape.r === radius);
      assert.ok('shape' in out && out.shape.kind === 'polygon');
      assert.deepEqual(out.shape.bulges, input.bulges);
      for (const [index, point] of out.shape.points.entries()) {
        const [x, y] = input.points[index], factor = radius / 10;
        assert.ok(Math.hypot(point[0] - (center[0] + (x - center[0]) * factor),
          point[1] - (center[1] + (y - center[1]) * factor)) <= 1e-6);
      }
    }
    for (const distance of [-9.99, -9.995, -12]) {
      assert.ok('error' in offsetShape(circle, distance));
      const collapsed = offsetShape(input, distance);
      assert.ok('error' in collapsed);
      assert.match(collapsed.error, /more than an arc’s radius/);
    }
  }
  assert.deepEqual(shape.points, [seam, [4994, -7008]]);
  for (const distance of [0, NaN, Infinity]) assert.ok('error' in offsetShape(shape, distance));
});

test('offset: the actual arc area can oppose a nonzero chord winding', () => {
  const shape = { kind: 'polygon' as const, points: [[-10, 0], [10, 0], [0, -2]] as [number, number][],
    closed: true, bulges: [1, 0, 0] };
  const out = offsetShape(shape, 1);
  assert.ok('shape' in out && out.shape.kind === 'polygon');
  const [a, b, corner] = out.shape.points, bulge = out.shape.bulges![0];
  const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
  assert.ok(Math.abs(chord * (1 + bulge * bulge) / (4 * Math.abs(bulge)) - 11) < 3e-6);
  assert.ok(Math.abs(corner[0]) <= 1e-6 && Math.abs(corner[1] - (-2 + Math.sqrt(104) / 10)) <= 1e-6);
});

test('offset: a two-arc lens offsets consistently and a retraced arc has no winding', () => {
  const points: [number, number][] = [[0, 0], [20, 0]];
  for (const sign of [-1, 1]) {
    const lens = { kind: 'polygon' as const, points, closed: true, bulges: [sign * 0.4, sign * 0.4] };
    const result = offsetShape(lens, 1);
    assert.ok('shape' in result && result.shape.kind === 'polygon');
    const run = Math.sqrt(15.5 ** 2 - 10.5 ** 2);
    assert.ok(Math.hypot(result.shape.points[0][0] - (10 - run), result.shape.points[0][1]) <= 1e-6);
    assert.ok(Math.hypot(result.shape.points[1][0] - (10 + run), result.shape.points[1][1]) <= 1e-6);
    for (const bulge of result.shape.bulges!) assert.ok(Math.abs(bulge - sign * Math.sqrt(5 / 26)) <= 2e-8);
    assert.ok('error' in offsetShape(lens, -4));
  }
  for (const second of [-1, -1 + Number.EPSILON]) {
    const result = offsetShape({ kind: 'polygon', points, closed: true, bulges: [1, second] }, 1);
    assert.ok('error' in result);
    assert.match(result.error, /does not enclose a clear area/);
  }
});

test('offset: shallow circular segments still give the lens a direction', () => {
  const points: [number, number][] = [[0, 0], [20, 0]];
  const bulge = 0.004, distance = 0.1, radius = 1250.02, centerY = 1249.98;
  const result = offsetShape({ kind: 'polygon', points, closed: true, bulges: [bulge, bulge] }, distance);
  assert.ok('shape' in result && result.shape.kind === 'polygon');
  const run = Math.sqrt((radius + distance - centerY) * (radius + distance + centerY));
  assert.ok(Math.hypot(result.shape.points[0][0] - (10 - run), result.shape.points[0][1]) <= 1e-6);
  assert.ok(Math.hypot(result.shape.points[1][0] - (10 + run), result.shape.points[1][1]) <= 1e-6);
  assert.ok(result.shape.bulges!.every(value => value > bulge));
});

test('#5342 offset: preserves cubic Bézier edges on 3+-vertex polygons and accepts closed 2-vertex Bézier-only loops', () => {
  // 1) Closed 2-vertex cubic Bézier-only loop (lens): CCW & CW
  const lens2v = {
    kind: 'polygon' as const,
    closed: true,
    points: [[0, 0], [20, 0]] as [number, number][],
    bulges: [0, 0],
    beziers: [
      { cp1: [5, 12] as [number, number], cp2: [15, 12] as [number, number] },
      { cp1: [15, -12] as [number, number], cp2: [5, -12] as [number, number] },
    ],
  };
  const out2 = offsetShape(lens2v, 2);
  assert.ok('shape' in out2 && out2.shape.kind === 'polygon', JSON.stringify(out2));
  assert.equal(out2.shape.closed, true);
  assert.ok(out2.shape.beziers?.some(Boolean), 'outward offset must preserve cubic Bézier handles');
  // Top apex of lens2v is at y = 9 (3/4 * 12); outward +2 must reach y = 11 within 0.02 mm
  const maxY = Math.max(...out2.shape.points.map(p => p[1]));
  const minY = Math.min(...out2.shape.points.map(p => p[1]));
  assert.ok(Math.abs(maxY - 11) < 0.05, `expected maxY ~ 11, got ${maxY}`);
  assert.ok(Math.abs(minY - -11) < 0.05, `expected minY ~ -11, got ${minY}`);

  // Inward -1 mm shrinks apex from 9 -> 8
  const in1 = offsetShape(lens2v, -1);
  assert.ok('shape' in in1 && in1.shape.kind === 'polygon', JSON.stringify(in1));
  assert.ok(in1.shape.beziers?.some(Boolean));
  const maxYIn = Math.max(...in1.shape.points.map(p => p[1]));
  assert.ok(Math.abs(maxYIn - 8) < 0.05, `expected inward maxY ~ 8, got ${maxYIn}`);

  // Oversized inward offset collapses cleanly with refusal
  assert.ok('error' in offsetShape(lens2v, -15));

  // 2) Closed 3-vertex cubic Bézier polygon preserves beziers (never strips to straight triangle)
  const bezier3v = {
    kind: 'polygon' as const,
    closed: true,
    points: [[0, 0], [20, 0], [10, 17]] as [number, number][],
    bulges: [0, 0, 0],
    beziers: [
      { cp1: [5, -5] as [number, number], cp2: [15, -5] as [number, number] },
      { cp1: [22, 8] as [number, number], cp2: [16, 15] as [number, number] },
      { cp1: [4, 15] as [number, number], cp2: [-2, 8] as [number, number] },
    ],
  };
  const b3Out = offsetShape(bezier3v, 2);
  assert.ok('shape' in b3Out && b3Out.shape.kind === 'polygon', JSON.stringify(b3Out));
  assert.ok(b3Out.shape.beziers?.some(Boolean), '3-vertex Bézier polygon offset must preserve beziers');
  assert.ok(b3Out.shape.beziers!.filter(Boolean).length >= 3);
});

test('#5328 offset: 2-arc crescent loop keeps analytic arcs without acute miter explosion and refuses oversized inward ribbon', () => {
  // Crescent 8.8 x 2.06 mm (thickness ~1.06 mm, max inscribed radius ~0.53 mm)
  const crescent = {
    kind: 'polygon' as const,
    closed: true,
    points: [[-4.4, 0], [4.4, 0]] as [number, number][],
    bulges: [-2.06 / 4.4, 1.00 / 4.4],
  };
  // Outward +2 mm: exact analytic concentric arcs + round tip caps (4 segments, no miter spike, no polyline flattening)
  const out2 = offsetShape(crescent, 2);
  assert.ok('shape' in out2 && out2.shape.kind === 'polygon', JSON.stringify(out2));
  assert.equal(out2.shape.closed, true);
  assert.ok(out2.shape.points.length <= 6, `expected compact analytic arcs, got ${out2.shape.points.length} vertices`);
  assert.ok(out2.shape.bulges?.every(b => Math.abs(b) > 1e-6), 'all crescent offset segments must be analytic arcs');
  const xs = out2.shape.points.map(p => p[0]);
  const ys = out2.shape.points.map(p => p[1]);
  assert.ok(Math.max(...xs) - Math.min(...xs) <= 12.85, `width miter spike detected: ${Math.max(...xs) - Math.min(...xs)}`);
  assert.ok(Math.min(...ys) >= -2.05, `lower miter spike detected: minY=${Math.min(...ys)}`);

  // Sharp crescent where offset circles pull apart on outward +2 mm: still succeeds cleanly with round caps
  const sharpCrescent = {
    kind: 'polygon' as const,
    closed: true,
    points: [[0, 0], [8.8, 0]] as [number, number][],
    bulges: [-2.06 / 4.4, 1.50 / 4.4],
  };
  const sharpOut = offsetShape(sharpCrescent, 2);
  assert.ok('shape' in sharpOut && sharpOut.shape.kind === 'polygon', JSON.stringify(sharpOut));
  assert.ok(sharpOut.shape.points.length <= 6);

  // Small valid inward offset (-0.3 mm < 0.53 mm) succeeds cleanly
  const inSmall = offsetShape(crescent, -0.3);
  assert.ok('shape' in inSmall && inSmall.shape.kind === 'polygon', JSON.stringify(inSmall));

  // Oversized inward offsets (-1.0, -2.0 mm > 0.53 mm) MUST be refused cleanly (never emit inverted bow-tie ribbon)
  for (const d of [-0.6, -1.0, -2.0]) {
    assert.ok('error' in offsetShape(crescent, d), `expected inward offset ${d} mm on crescent to be refused`);
    assert.ok('error' in offsetShape(sharpCrescent, d), `expected inward offset ${d} mm on sharp crescent to be refused`);
  }
});

test('#5939 offset: inward offset exceeding corner fillet radius (d <= -r) collapses fillet arcs to exact sharp corners (CCW & CW)', () => {
  const b8 = Math.tan(Math.PI / 8); // 90-degree CCW corner fillet
  const roundedRect = {
    kind: 'polygon' as const,
    closed: true,
    points: [
      [-27, -20], [27, -20],
      [30, -17], [30, 17],
      [27, 20], [-27, 20],
      [-30, 17], [-30, -17],
    ] as [number, number][],
    bulges: [0, b8, 0, b8, 0, b8, 0, b8],
  };

  for (const d of [-3, -4]) {
    const res = offsetShapes(roundedRect, { distance: d, cornerStyle: 'round' });
    assert.equal(res.ok, true, `d=${d}: ${res.ok ? '' : res.error}`);
    if (!res.ok) continue;
    const out = res.shapes[0];
    assert.equal(out.kind, 'polygon');
    if (out.kind !== 'polygon') continue;
    // All 4 corner arcs collapsed cleanly -> exact sharp rectangle of size (60+2d) x (40+2d)
    assert.equal(out.points.length, 4);
    assert.equal(out.bulges, undefined);
    const xs = out.points.map(p => p[0]);
    const ys = out.points.map(p => p[1]);
    assert.ok(Math.abs((Math.max(...xs) - Math.min(...xs)) - (60 + 2 * d)) < 1e-5);
    assert.ok(Math.abs((Math.max(...ys) - Math.min(...ys)) - (40 + 2 * d)) < 1e-5);
  }

  // Reversed (CW) winding yields identical sharp inner rectangle dimensions
  const cwRounded = {
    kind: 'polygon' as const,
    closed: true,
    points: [...roundedRect.points].reverse(),
    bulges: [0, -b8, 0, -b8, 0, -b8, 0, -b8],
  };
  const cwRes = offsetShapes(cwRounded, { distance: -4, cornerStyle: 'miter' });
  assert.equal(cwRes.ok, true);
  if (cwRes.ok && cwRes.shapes[0].kind === 'polygon') {
    assert.equal(cwRes.shapes[0].points.length, 4);
    const xs = cwRes.shapes[0].points.map(p => p[0]);
    const ys = cwRes.shapes[0].points.map(p => p[1]);
    assert.ok(Math.abs((Math.max(...xs) - Math.min(...xs)) - 52) < 1e-5);
    assert.ok(Math.abs((Math.max(...ys) - Math.min(...ys)) - 32) < 1e-5);
  }

  // Oversized inward offset collapsing the entire rectangle still refuses cleanly
  const tooDeep = offsetShapes(roundedRect, { distance: -25, cornerStyle: 'round' });
  assert.equal(tooDeep.ok, false);
});
