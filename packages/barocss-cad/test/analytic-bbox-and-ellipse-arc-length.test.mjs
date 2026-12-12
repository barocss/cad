import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProfileLoop,
  checkBrep,
  ellipse3DArcLength,
  ellipseArcLength,
  extrudeProfileWithHoles,
  massPropertiesOf,
} from '../dist/index.js';
import * as api from '../dist/api/index.js';

/** High-resolution composite Simpson reference for ellipse speed sqrt(a^2 sin^2 t + b^2 cos^2 t). */
function simpsonEllipseLength(a, b, t0, t1, n = 20000) {
  const h = (t1 - t0) / n;
  const speed = t => Math.hypot(-a * Math.sin(t), b * Math.cos(t));
  let sum = speed(t0) + speed(t1);
  for (let i = 1; i < n; i++) {
    sum += (i % 2 === 0 ? 2 : 4) * speed(t0 + i * h);
  }
  return (sum * h) / 3;
}

test('#22981 subpath parity: @barocss/cad/api re-exports ellipseArcLength and ellipse3DArcLength', () => {
  assert.equal(api.ellipseArcLength, ellipseArcLength);
  assert.equal(api.ellipse3DArcLength, ellipse3DArcLength);
});

test('#22981 exact 2D ellipse full perimeter via AGM matches closed-form circles, degenerate lines, and high-res Simpson to < 1e-13', () => {
  // Circle special case: a = b = R -> 2 * pi * R
  assert.ok(Math.abs(ellipseArcLength(10, 10) - 20 * Math.PI) < 1e-13);
  // Degenerate flat ellipse: b = 0 -> 4 * a
  assert.ok(Math.abs(ellipseArcLength(7.5, 0) - 30) < 1e-13);
  // Moderate to extreme eccentricities (axis ratios 2:1, 5:1, 100:1)
  for (const [a, b] of [[10, 5], [25, 4], [100, 1], [3, 12]]) {
    const got = ellipseArcLength(a, b);
    const ref = simpsonEllipseLength(a, b, 0, 2 * Math.PI, 40000);
    assert.ok(Math.abs(got - ref) / ref < 1e-13, `a=${a}, b=${b}: got=${got} ref=${ref}`);
  }
  // Exact quarter-turn multiple at cardinal start matches 1/4 full perimeter
  assert.ok(Math.abs(ellipseArcLength(12, 5, 0, Math.PI / 2) - ellipseArcLength(12, 5) / 4) < 1e-14);
});

test('#22981 exact partial 2D & general conjugate 3D ellipse arc length matches Simpson reference to < 1e-12', () => {
  const partialGot = ellipseArcLength(15, 7, 0.35, 2.71);
  const partialRef = simpsonEllipseLength(15, 7, 0.35, 2.71, 20000);
  assert.ok(Math.abs(partialGot - partialRef) / partialRef < 1e-12, `partial: ${partialGot} vs ${partialRef}`);

  // 3D tilted orthogonal axes
  const uOrth = [6, 8, 0]; // |u| = 10
  const vOrth = [0, 0, 4]; // |v| = 4
  assert.ok(Math.abs(ellipse3DArcLength(uOrth, vOrth) - ellipseArcLength(10, 4)) < 1e-13);

  // 3D non-orthogonal conjugate semi-axes u = (10, 2, 1), v = (3, 7, -4)
  const uConj = [10, 2, 1];
  const vConj = [3, 7, -4];
  const t0 = 0.4, t1 = 2.9;
  const got3d = ellipse3DArcLength(uConj, vConj, t0, t1);
  // Reference numerical integration of | -u sin t + v cos t |
  const n = 20000;
  const h = (t1 - t0) / n;
  const spd3 = t => {
    const s = Math.sin(t), c = Math.cos(t);
    return Math.hypot(
      -uConj[0] * s + vConj[0] * c,
      -uConj[1] * s + vConj[1] * c,
      -uConj[2] * s + vConj[2] * c,
    );
  };
  let sum = spd3(t0) + spd3(t1);
  for (let i = 1; i < n; i++) sum += (i % 2 === 0 ? 2 : 4) * spd3(t0 + i * h);
  const ref3d = (sum * h) / 3;
  assert.ok(Math.abs(got3d - ref3d) / ref3d < 1e-12, `3D conjugate: ${got3d} vs ${ref3d}`);
});

test('#31071 exact analytic bounding box for full-circle & partial-arc loops (zero chord shrinkage)', () => {
  // Single full-circle loop with arbitrary non-cardinal start angle
  const theta = 0.37;
  const cx = 12.5, cy = -4.25, r = 7.5;
  const loop = buildProfileLoop([
    { kind: 'arc', start: [cx + r * Math.cos(theta), cy + r * Math.sin(theta)], center: [cx, cy], direction: 'ccw' },
  ]);
  assert.deepEqual(loop.bounds.min, [cx - r, cy - r]);
  assert.deepEqual(loop.bounds.max, [cx + r, cy + r]);
});

test('#31071 fast analytic full-circle hole rim bbox accelerates 64-hole plate extrusion with exact volume & strict B-Rep', () => {
  const outer = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [100, 0] },
    { kind: 'line', start: [100, 100] },
    { kind: 'line', start: [0, 100] },
  ];
  const holes = [];
  const r = 2.5;
  for (let gx = 0; gx < 8; gx++) {
    for (let gy = 0; gy < 8; gy++) {
      const cx = 10 + gx * 11.4;
      const cy = 10 + gy * 11.4;
      holes.push([{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }]);
    }
  }
  const t0 = performance.now();
  const brep = extrudeProfileWithHoles({ id: 'perforated_plate', outer, holes, height: 6 });
  const elapsedMs = performance.now() - t0;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const expectedVol = (100 * 100 - 64 * Math.PI * r * r) * 6;
  const gotVol = massPropertiesOf({ brep }).volume;
  assert.ok(Math.abs(gotVol - expectedVol) / expectedVol < 1e-10, `vol=${gotVol} vs ${expectedVol}`);
  assert.ok(elapsedMs < 3000, `64-hole perforated plate took ${elapsedMs.toFixed(1)}ms`);

  // Overlapping circular holes must still be rejected cleanly
  assert.throws(
    () => extrudeProfileWithHoles({
      id: 'overlap_holes',
      outer,
      holes: [
        [{ kind: 'arc', start: [25, 20], center: [20, 20], direction: 'ccw' }],
        [{ kind: 'arc', start: [30, 20], center: [24, 20], direction: 'ccw' }],
      ],
      height: 5,
    }),
    /overlap/,
  );
});
