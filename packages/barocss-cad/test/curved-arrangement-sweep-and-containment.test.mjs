import test from 'node:test';
import assert from 'node:assert/strict';
import { booleanCurveRegions, curveFaceRegions, curveRegionArea } from '../dist/index.js';
import { tangentOrder } from '../dist/brep/curved-arrangement-intersections.js';

function rectRing(x0, y0, x1, y1, ccw = true) {
  const pts = ccw
    ? [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
    : [[x0, y0], [x0, y1], [x1, y1], [x1, y0]];
  return pts.map((a, i) => ({ kind: 'line', a, b: pts[(i + 1) % 4] }));
}

function circleRing(cx, cy, r, ccw = true) {
  return [{ kind: 'arc', c: [cx, cy], r, t0: 0, sweep: ccw ? 2 * Math.PI : -2 * Math.PI }];
}

function ellipseRing(cx, cy, rx, ry) {
  const f = (t) => [cx + rx * Math.cos(t), cy + ry * Math.sin(t)];
  return [
    { kind: 'curve', f, t0: 0, t1: Math.PI },
    { kind: 'curve', f, t0: Math.PI, t1: 2 * Math.PI },
  ];
}

test('curved-arrangement: 1D sweep-and-prune handles 40 circular holes in a plate identically', () => {
  const plate = rectRing(0, 0, 200, 100);
  const holes = [];
  const r = 3;
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 8; col++) {
      holes.push(circleRing(15 + col * 24, 14 + row * 18, r));
    }
  }
  const regions = booleanCurveRegions([plate], holes, 'difference');
  assert.equal(regions.length, 1);
  assert.equal(regions[0].holes.length, 40);
  const expected = 200 * 100 - 40 * Math.PI * r * r;
  assert.ok(Math.abs(curveRegionArea(regions[0]) - expected) < 1e-6);
});

test('curved-arrangement: nested concentric islands assign each hole to its smallest enclosing outer', () => {
  const r1 = circleRing(0, 0, 40, true);
  const r2Hole = circleRing(0, 0, 30, false);
  const r3 = circleRing(0, 0, 20, true);
  const r4 = circleRing(0, 0, 10, true);
  // Annulus (r1 \ r2) plus inner disk r3, then subtract r4 -> two concentric annuli: (r1 \ r2) and (r3 \ r4).
  const regions = booleanCurveRegions([r1, r2Hole, r3], [r4], 'difference');
  assert.equal(regions.length, 2);
  const areas = regions.map(curveRegionArea).sort((a, b) => a - b);
  const expectedInner = Math.PI * (20 * 20 - 10 * 10);
  const expectedOuter = Math.PI * (40 * 40 - 30 * 30);
  assert.ok(Math.abs(areas[0] - expectedInner) < 1e-6, `inner area ${areas[0]} vs ${expectedInner}`);
  assert.ok(Math.abs(areas[1] - expectedOuter) < 1e-6, `outer area ${areas[1]} vs ${expectedOuter}`);
  for (const reg of regions) assert.equal(reg.holes.length, 1);
});

test('curved-arrangement: curveFaceRegions handles many disjoint circular cuts across sweep threshold', () => {
  const plate = rectRing(0, 0, 160, 100);
  const cuts = [];
  const r = 4;
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 6; col++) {
      const cx = 16 + col * 25;
      const cy = 16 + row * 22;
      cuts.push({ kind: 'arc', c: [cx, cy], r, t0: 0, sweep: Math.PI });
      cuts.push({ kind: 'arc', c: [cx, cy], r, t0: Math.PI, sweep: Math.PI });
    }
  }
  const faces = curveFaceRegions([plate], cuts);
  assert.equal(faces.length, 25); // 1 holed plate + 24 circular disks
  const totalArea = faces.reduce((acc, f) => acc + curveRegionArea(f), 0);
  assert.ok(Math.abs(totalArea - 160 * 100) < 1e-6);
});

test('curved-arrangement: parametric curve pockets preserve exact area with lazy containment', () => {
  const outer = circleRing(0, 0, 100);
  const pockets = [];
  const rx = 5, ry = 3;
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      pockets.push(ellipseRing(-45 + col * 30, -30 + row * 20, rx, ry));
    }
  }
  const regions = booleanCurveRegions([outer], pockets, 'difference');
  assert.equal(regions.length, 1);
  assert.equal(regions[0].holes.length, 16);
  const expected = Math.PI * 100 * 100 - 16 * Math.PI * rx * ry;
  assert.ok(Math.abs(curveRegionArea(regions[0]) - expected) < 1e-4);
});

test('tangentOrder resolves curves that stay clamped past 0.25*minL before departing', () => {
  const flatLine = { kind: 'line', a: [0, 0], b: [10, 0] };
  const dipDown = { kind: 'curve', t0: 0, t1: 1, f: t => [t, t <= 0.5 ? 0 : -1e-4 * (t - 0.5)] };
  const bendUp = { kind: 'curve', t0: 0, t1: 1, f: t => [t, t <= 0.5 ? 0 : 1e-4 * (t - 0.5)] };
  // All three leave (0, 0) along +X (angle 0) with identical curvature on [0, 0.5];
  // probing past 0.25*minL must rank dipDown < flatLine < bendUp deterministically.
  assert.ok(tangentOrder(dipDown, flatLine, 0, 0, 0, 0, 0, 0, 1e-4) < 0);
  assert.ok(tangentOrder(flatLine, dipDown, 0, 0, 0, 0, 0, 0, 1e-4) > 0);
  assert.ok(tangentOrder(flatLine, bendUp, 0, 0, 0, 0, 0, 0, 1e-4) < 0);
  assert.ok(tangentOrder(bendUp, dipDown, 0, 0, 0, 0, 0, 0, 1e-4) > 0);
  // Identical curves fall back cleanly to curvature difference without NaN.
  assert.equal(tangentOrder(flatLine, flatLine, 0, 0, 0, 0, 1, 2, 1e-4), -5e-5);
});
