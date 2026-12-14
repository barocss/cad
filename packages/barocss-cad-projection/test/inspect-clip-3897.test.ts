import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clipSegmentByPlane,
  clipTriangleByPlane,
  clipTriangleCutSegment,
} from '../src/inspect-raster.js';

function assertPointInBox(
  p: readonly [number, number, number],
  min: readonly [number, number, number],
  max: readonly [number, number, number],
  label: string,
): void {
  for (let axis = 0; axis < 3; axis++) {
    assert.ok(
      Number.isFinite(p[axis]) && p[axis] >= min[axis] - 1e-9 && p[axis] <= max[axis] + 1e-9,
      `${label}: axis ${axis} value ${p[axis]} escaped bounds [${min[axis]}, ${max[axis]}]`,
    );
  }
}

test('#3897: all-positive near-boundary triangles/segments (0 < da <= 1e-9 < db) never extrapolate backward or emit phantom cuts', () => {
  // Plane z <= 0 (nx=0, ny=0, nz=1, offset=0)
  // Counterexample 1: da = 0.9e-9, db = 1.1e-9 (previously t = -4.5 -> x = -45 mm!)
  assert.equal(
    clipSegmentByPlane([0, 0, 0.9e-9], [10, 0, 1.1e-9], 0, 0, 1, 0),
    null,
    'segment with both endpoints strictly on d > 0 must not extrapolate backward',
  );

  // Counterexample 2: da = 1e-9, db = 1e-9 + 1e-15 (previously t = -1e6 -> x = -1e7 mm!)
  assert.equal(
    clipSegmentByPlane([0, 0, 1e-9], [10, 0, 1e-9 + 1e-15], 0, 0, 1, 0),
    null,
    'segment near +1e-9 must not explode to -1e6 extrapolation',
  );

  // Counterexample 3: triangle with d = [0.9e-9, 1.1e-9, 1.1e-9]
  assert.deepEqual(
    clipTriangleByPlane([0, 0, 0.9e-9], [10, 0, 1.1e-9], [0, 10, 1.1e-9], 0, 0, 1, 0),
    [],
    'triangle with all vertices on d > 0 must return empty clipped list',
  );
  assert.equal(
    clipTriangleCutSegment([0, 0, 0.9e-9], [10, 0, 1.1e-9], [0, 10, 1.1e-9], 0, 0, 1, 0),
    null,
    'triangle with all vertices on d > 0 must not emit a phantom cut segment',
  );

  // Counterexample 4: two vertices in (0, 1e-9] and one at +10 (all strictly d > 0)
  assert.deepEqual(
    clipTriangleByPlane([0, 0, 0.5e-9], [10, 0, 0.5e-9], [0, 10, 10], 0, 0, 1, 0),
    [],
  );
  assert.equal(
    clipTriangleCutSegment([0, 0, 0.5e-9], [10, 0, 0.5e-9], [0, 10, 10], 0, 0, 1, 0),
    null,
  );
});

test('#3897: coplanar, negative-side, straddling, and near-zero crossing triangles/segments clip accurately within [0, 1]', () => {
  // Coplanar exact d = 0 and noisy d = 0.5e-9 triangles/segments are preserved intact
  const coplanarExact = clipTriangleByPlane([0, 0, 0], [10, 0, 0], [0, 10, 0], 0, 0, 1, 0);
  assert.equal(coplanarExact.length, 1);
  assert.equal(clipTriangleCutSegment([0, 0, 0], [10, 0, 0], [0, 10, 0], 0, 0, 1, 0), null);

  const coplanarNoisy = clipTriangleByPlane([0, 0, 0.5e-9], [10, 0, -0.5e-9], [0, 10, 0.5e-9], 0, 0, 1, 0);
  assert.equal(coplanarNoisy.length, 1);

  const coplanarSeg = clipSegmentByPlane([0, 0, 0.5e-9], [10, 0, 0.5e-9], 0, 0, 1, 0);
  assert.ok(coplanarSeg);
  assert.deepEqual(coplanarSeg, [[0, 0, 0.5e-9], [10, 0, 0.5e-9]]);

  // Negative-side triangle preserved verbatim, no cut segment
  const negTris = clipTriangleByPlane([0, 0, -5], [10, 0, -2], [0, 10, -1], 0, 0, 1, 0);
  assert.equal(negTris.length, 1);
  assert.equal(clipTriangleCutSegment([0, 0, -5], [10, 0, -2], [0, 10, -1], 0, 0, 1, 0), null);

  // Straddling triangle: d = [-2, 6, 6] -> t = 0.25 along both crossing edges
  const stradTris = clipTriangleByPlane([0, 0, -2], [8, 0, 6], [0, 8, 6], 0, 0, 1, 0);
  assert.equal(stradTris.length, 1);
  for (const v of stradTris[0]) {
    assertPointInBox(v, [0, 0, -2], [8, 8, 0], 'straddling tri');
  }
  const stradCut = clipTriangleCutSegment([0, 0, -2], [8, 0, 6], [0, 8, 6], 0, 0, 1, 0);
  assert.ok(stradCut);
  assert.ok(Math.abs(stradCut[0][0] - 2) < 1e-9 && Math.abs(stradCut[0][2]) < 1e-9);
  assert.ok(Math.abs(stradCut[1][1] - 2) < 1e-9 && Math.abs(stradCut[1][2]) < 1e-9);

  // Straddling segment with tiny negative endpoint (-1e-12 to +0.5e-9) stays strictly bounded in [0, 10]
  const tinySeg = clipSegmentByPlane([0, 0, -1e-12], [10, 0, 0.5e-9], 0, 0, 1, 0);
  assert.ok(tinySeg);
  assertPointInBox(tinySeg[0], [0, 0, -1e-12], [10, 0, 0.5e-9], 'tiny straddling seg[0]');
  assertPointInBox(tinySeg[1], [0, 0, -1e-12], [10, 0, 0.5e-9], 'tiny straddling seg[1]');

  // Near-zero straddling triangle (-1e-12, 0.5e-9, 10) never extrapolates outside [0, 10]
  const tinyTris = clipTriangleByPlane([0, 0, -1e-12], [10, 0, 0.5e-9], [0, 10, 10], 0, 0, 1, 0);
  for (const tri of tinyTris) {
    for (const v of tri) {
      assertPointInBox(v, [0, 0, -1e-12], [10, 10, 10], 'tiny straddling tri');
    }
  }

  // Non-finite inputs fail cleanly without NaN propagation
  assert.deepEqual(clipTriangleByPlane([Number.NaN, 0, 0], [10, 0, 0], [0, 10, 0], 0, 0, 1, 0), []);
  assert.equal(clipTriangleCutSegment([Number.NaN, 0, 0], [10, 0, 0], [0, 10, 0], 0, 0, 1, 0), null);
  assert.equal(clipSegmentByPlane([Number.NaN, 0, 0], [10, 0, 0], 0, 0, 1, 0), null);
});
