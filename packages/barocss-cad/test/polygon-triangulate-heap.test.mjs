import test from 'node:test';
import assert from 'node:assert/strict';
import { triangulatePolygon } from '../dist/brep/polygon-triangulate.js';

function polyArea(ring) {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function trisArea(pts, tris) {
  let a = 0;
  for (const [i, j, k] of tris) {
    const p = pts[i], q = pts[j], r = pts[k];
    const t = ((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])) / 2;
    assert.ok(t >= -1e-9, `negative triangle area ${t}`);
    a += t;
  }
  return a;
}

const maxEdgeCost = (a, b, c) =>
  Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - b[0], c[1] - b[1]), Math.hypot(a[0] - c[0], a[1] - c[1]));

test('triangulatePolygon: comb polygon with heavily blocked ears', () => {
  // Deep comb where top ears are blocked by tooth tips until lower ears are clipped.
  const outer = [
    [0, 0], [100, 0], [100, 20],
    [90, 20], [85, 2], [80, 20],
    [70, 20], [65, 2], [60, 20],
    [50, 20], [45, 2], [40, 20],
    [30, 20], [25, 2], [20, 20],
    [0, 20],
  ];
  const expected = polyArea(outer);
  for (const cost of [undefined, maxEdgeCost]) {
    const tris = triangulatePolygon(outer, [], cost);
    assert.ok(tris && tris.length === outer.length - 2);
    assert.ok(Math.abs(trisArea(outer, tris) - expected) < 1e-7);
  }
});

test('triangulatePolygon: spikes and collinear vertices along boundary', () => {
  const outer = [
    [0, 0], [5, 0], [10, 0], [10, 10],
    [7, 10], [7, 5], [7, 10], // zero-width spike folded back on itself
    [0, 10], [0, 5],
  ];
  const expected = polyArea(outer);
  for (const cost of [undefined, maxEdgeCost]) {
    const tris = triangulatePolygon(outer, [], cost);
    assert.ok(tris && tris.length > 0);
    assert.ok(Math.abs(trisArea(outer, tris) - expected) < 1e-7);
  }
});

test('triangulatePolygon: hole sharing a vertex with outer ring', () => {
  const outer = [[0, 0], [20, 0], [20, 20], [0, 20]];
  // Clockwise triangle hole touching outer vertex (20, 20)
  const hole = [[20, 20], [10, 15], [15, 10]];
  const expected = polyArea(outer) + polyArea(hole);
  const pts = [...outer, ...hole];
  for (const cost of [undefined, maxEdgeCost]) {
    const tris = triangulatePolygon(outer, [hole], cost);
    assert.ok(tris && tris.length > 0);
    assert.ok(Math.abs(trisArea(pts, tris) - expected) < 1e-7);
  }
});

test('triangulatePolygon: 50 circular holes with and without earCost', () => {
  const outer = [[0, 0], [200, 0], [200, 100], [0, 100]];
  const holes = [];
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 10; c++) {
      const cx = 15 + c * 18, cy = 15 + r * 18, rad = 4, n = 24;
      const h = [];
      for (let i = 0; i < n; i++) {
        const a = (-2 * Math.PI * i) / n;
        h.push([cx + rad * Math.cos(a), cy + rad * Math.sin(a)]);
      }
      holes.push(h);
    }
  }
  const pts = [...outer, ...holes.flat()];
  const expectedArea = polyArea(outer) + holes.reduce((s, h) => s + polyArea(h), 0);
  const expectedCount = outer.length + holes.reduce((s, h) => s + h.length, 0) + 2 * holes.length - 2;
  for (const cost of [undefined, maxEdgeCost]) {
    const tris = triangulatePolygon(outer, holes, cost);
    assert.ok(tris);
    assert.equal(tris.length, expectedCount);
    assert.ok(Math.abs(trisArea(pts, tris) - expectedArea) < 1e-6);
  }
});
