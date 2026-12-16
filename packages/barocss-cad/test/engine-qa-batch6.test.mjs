import assert from 'node:assert/strict';
import test from 'node:test';
import {
  brepMassProperties,
  brepToSubdCage,
  checkBrep,
  convertSubdToMinimalNurbsBrep,
  decimateMesh,
  diagnoseMesh,
  emptyCadPart,
  evaluateCadPart,
  outputOf,
  tessellateBrep,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

test('#4218: brepToSubdCage output round-trips directly into convertSubdToMinimalNurbsBrep', () => {
  const snap = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: 20 },
    ],
  });
  const { cage } = brepToSubdCage(outputOf(snap, 'b').brep);
  const res = convertSubdToMinimalNurbsBrep(cage);
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.ok(brepMassProperties(res.brep, 1).volume > 1000);
});

test('#4219: convertSubdToMinimalNurbsBrep rejects non-manifold 3-face edge, duplicate face vertex, and inconsistent winding', () => {
  const positions = [
    [0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0],
    [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10],
    [5, -5, 5],
  ];
  // 1. Non-manifold 3-face shared edge (0-1)
  assert.throws(
    () => convertSubdToMinimalNurbsBrep({
      positions,
      faces: [
        [0, 1, 2, 3],
        [1, 0, 4, 5],
        [0, 1, 8],
      ],
    }),
    /INVALID_INPUT|non-manifold|inconsistent/i,
  );
  // 2. Duplicate vertex inside a face
  assert.throws(
    () => convertSubdToMinimalNurbsBrep({
      positions: positions.slice(0, 8),
      faces: [[0, 0, 1, 2], [4, 5, 6, 7]],
    }),
    /duplicate vertex/i,
  );
  // 3. Inconsistent winding (adjacent faces traverse shared edge 0->1 in the same direction)
  assert.throws(
    () => convertSubdToMinimalNurbsBrep({
      positions: positions.slice(0, 8),
      faces: [
        [0, 1, 2, 3],
        [0, 1, 5, 4],
      ],
    }),
    /inconsistent face winding|same direction/i,
  );
});

test('#4214: decimateMesh rejects NaN/OOB inputs and keeps watertight filleted B-Rep tessellation hole-free', () => {
  assert.throws(
    () => decimateMesh(
      new Float64Array([Number.NaN, 0, 0, 10, 0, 0, 0, 10, 0]),
      new Uint32Array([0, 1, 2]),
      { targetTriangles: 1 },
    ),
    /INVALID_INPUT|finite/i,
  );
  assert.throws(
    () => decimateMesh(
      new Float64Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
      new Uint32Array([0, 1, 99]),
      { targetTriangles: 1 },
    ),
    /INVALID_INPUT|out of bounds/i,
  );

  const ALL_12 = [
    'b.bottom|b.side0', 'b.bottom|b.side1', 'b.bottom|b.side2', 'b.bottom|b.side3',
    'b.side0|b.top', 'b.side1|b.top', 'b.side2|b.top', 'b.side3|b.top',
    'b.side0|b.side1', 'b.side1|b.side2', 'b.side2|b.side3', 'b.side0|b.side3',
  ];
  const snap = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: 20 },
      { id: 'f', kind: 'fillet', target: 'b', edges: ALL_12, radius: 3 },
    ],
  });
  const m = tessellateBrep(outputOf(snap, 'f').brep);
  assert.equal(diagnoseMesh(m.positions, m.indices).holes.length, 0);
  const dec = decimateMesh(m.positions, m.indices, { targetTriangles: 120 });
  const diag = diagnoseMesh(dec.positions, dec.indices);
  assert.equal(diag.holes.length, 0, `expected 0 holes after decimating watertight fillet box, got ${diag.holes.length}`);
});

test('#4223: Part facade incremental memoization speeds up multi-feature chains with exact outputs', () => {
  const t0 = performance.now();
  let p = part('chain').box({ w: 80, d: 60, h: 20 });
  for (let i = 0; i < 6; i++) {
    const cx = 12 + i * 11;
    p = p.hole(b => b.faces().facing('+z'), { d: 5, x: cx, y: 30 });
  }
  const dt = performance.now() - t0;
  const vol = p.mass({ density: 1 }).volume;
  const expected = 80 * 60 * 20 - 6 * Math.PI * 2.5 * 2.5 * 20;
  assert.ok(Math.abs(vol - expected) < 1e-3, `volume mismatch: ${vol} vs ${expected}`);
  assert.ok(dt < 3000, `expected fast incremental Part chain (<3000ms), took ${dt.toFixed(1)}ms`);
});
