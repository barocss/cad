import assert from 'node:assert/strict';
import test from 'node:test';
import { Bvh2, Bvh3, SpatialHash3 } from '../dist/core/bvh.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeBoxes3(rand, count) {
  const items = [];
  for (let i = 0; i < count; i++) {
    const x = (rand() - 0.5) * 100, y = (rand() - 0.5) * 100, z = (rand() - 0.5) * 100;
    const dx = rand() * 8, dy = rand() * 8, dz = rand() * 8;
    items.push({ min: [x, y, z], max: [x + dx, y + dy, z + dz] });
  }
  return items;
}

function bruteRayHitsBox3(box, o, d, pad) {
  let near = -pad, far = Infinity;
  for (let k = 0; k < 3; k++) {
    const a = box.min[k] - pad, b = box.max[k] + pad;
    if (Math.abs(d[k]) < 1e-300) {
      if (o[k] < a || o[k] > b) return false;
      continue;
    }
    let t0 = (a - o[k]) / d[k], t1 = (b - o[k]) / d[k];
    if (t0 > t1) [t0, t1] = [t1, t0];
    if (t0 > near) near = t0;
    if (t1 < far) far = t1;
    if (near > far) return false;
  }
  return true;
}

test('Bvh3 matches brute-force for queryBox, queryPoint, queryPointAny, queryRay, and queryPairs', () => {
  const rand = mulberry32(913);
  const A = makeBoxes3(rand, 180);
  const B = makeBoxes3(rand, 140);
  const bvhA = Bvh3.fromItems(A, x => x);
  const bvhB = Bvh3.fromItems(B, x => x);
  const pad = 0.25;

  // Dual-tree queryPairs
  const gotPairs = [];
  bvhA.queryPairs(bvhB, pad, (ia, ib) => gotPairs.push(`${ia}:${ib}`));
  gotPairs.sort();
  const wantPairs = [];
  for (let ia = 0; ia < A.length; ia++) {
    for (let ib = 0; ib < B.length; ib++) {
      const a = A[ia], b = B[ib];
      if (a.min[0] <= b.max[0] + pad && b.min[0] <= a.max[0] + pad
        && a.min[1] <= b.max[1] + pad && b.min[1] <= a.max[1] + pad
        && a.min[2] <= b.max[2] + pad && b.min[2] <= a.max[2] + pad) {
        wantPairs.push(`${ia}:${ib}`);
      }
    }
  }
  wantPairs.sort();
  assert.deepEqual(gotPairs, wantPairs);

  // queryPoint & queryPointAny
  for (let q = 0; q < 40; q++) {
    const px = (rand() - 0.5) * 110, py = (rand() - 0.5) * 110, pz = (rand() - 0.5) * 110;
    const got = bvhA.queryPoint(px, py, pz, pad, []).sort((x, y) => x - y);
    const want = [];
    for (let i = 0; i < A.length; i++) {
      const a = A[i];
      if (px >= a.min[0] - pad && px <= a.max[0] + pad
        && py >= a.min[1] - pad && py <= a.max[1] + pad
        && pz >= a.min[2] - pad && pz <= a.max[2] + pad) want.push(i);
    }
    assert.deepEqual(got, want);
    assert.equal(bvhA.queryPointAny(px, py, pz, pad, i => i === want[want.length - 1]), want.length > 0);
  }

  // queryRay (general + axis-aligned rays)
  const dirs = [
    [1, 0, 0], [0, -1, 0], [0, 0, 1],
    [0.5377, 0.3138, 0.7832], [-0.4436, -0.3714, 0.8155], [0.8811, 0.2219, -0.4175],
  ];
  for (let q = 0; q < 30; q++) {
    const o = [(rand() - 0.5) * 100, (rand() - 0.5) * 100, (rand() - 0.5) * 100];
    const d = dirs[q % dirs.length];
    const got = bvhA.queryRay(o[0], o[1], o[2], d[0], d[1], d[2], pad, []).sort((x, y) => x - y);
    const want = [];
    for (let i = 0; i < A.length; i++) if (bruteRayHitsBox3(A[i], o, d, pad)) want.push(i);
    assert.deepEqual(got, want);
  }
});

test('Bvh3 and Bvh2 handle empty, NaN/unbounded, and exponential-coordinate inputs safely', () => {
  const empty3 = Bvh3.fromItems([], x => x);
  assert.deepEqual(empty3.queryPoint(0, 0, 0, 1, []), []);
  assert.deepEqual(empty3.queryRay(0, 0, 0, 1, 0, 0, 1, []), []);

  // Exponential coordinates that would skew midpoint splits without depth cap
  const expItems = Array.from({ length: 80 }, (_, i) => ({
    min: [2 ** (i * 0.5), 0, 0],
    max: [2 ** (i * 0.5) + 0.1, 1, 1],
  }));
  const expBvh = Bvh3.fromItems(expItems, x => x);
  assert.deepEqual(expBvh.queryPoint(2 ** 20 + 0.05, 0.5, 0.5, 0.01, []), [40]);

  // Bvh2 self-pairs with NaN box conservatively paired with all
  const rand = mulberry32(42);
  const boxes2 = [];
  for (let i = 0; i < 120; i++) {
    const x = (rand() - 0.5) * 50, y = (rand() - 0.5) * 50;
    boxes2.push([x, y, x + rand() * 5, y + rand() * 5]);
  }
  boxes2.push([NaN, 0, 1, 1]);
  const bvh2 = Bvh2.fromTuples(boxes2);
  const got = [];
  bvh2.querySelfPairs(0, (i, j) => {
    assert.ok(i < j);
    got.push(`${i}:${j}`);
  });
  got.sort();
  const want = [];
  for (let i = 0; i < boxes2.length; i++) {
    for (let j = i + 1; j < boxes2.length; j++) {
      const a = boxes2[i], b = boxes2[j];
      if (!(a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1])) want.push(`${i}:${j}`);
    }
  }
  want.sort();
  assert.deepEqual(got, want);
});

test('SpatialHash3 matches brute-force radius queries', () => {
  const rand = mulberry32(77);
  const pts = Array.from({ length: 200 }, () => [(rand() - 0.5) * 20, (rand() - 0.5) * 20, (rand() - 0.5) * 20]);
  const r = 1.5;
  const hash = new SpatialHash3(r * 2);
  pts.forEach((p, i) => hash.insert(p[0], p[1], p[2], i));
  for (let q = 0; q < 50; q++) {
    const x = (rand() - 0.5) * 22, y = (rand() - 0.5) * 22, z = (rand() - 0.5) * 22;
    const dist = i => Math.hypot(pts[i][0] - x, pts[i][1] - y, pts[i][2] - z);
    const gotFirst = hash.findFirstInRadius(x, y, z, r, i => dist(i) <= r);
    const wantFirst = pts.findIndex((_, i) => dist(i) <= r);
    assert.equal(gotFirst, wantFirst);
    assert.equal(hash.queryRadiusAny(x, y, z, r, i => dist(i) <= r), wantFirst >= 0);
  }
});
