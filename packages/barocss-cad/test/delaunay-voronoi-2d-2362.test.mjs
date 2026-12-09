import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  triangulateDelaunay2D,
  computeClippedVoronoi2D,
  relaxVoronoiLloyd2D,
} from '../dist/index.js';

describe('Wave 18 Item 4 (#2362) — 2D Bowyer-Watson Delaunay & Clipped Voronoi / Lloyd Relaxation', () => {
  it('computes exact Bowyer-Watson 2D Delaunay triangulation satisfying empty-circumcircle invariant and Euler topology', () => {
    // 12 points inside [0, 100] x [0, 100] including 4 outer square corners
    const pts = [
      [0, 0], [100, 0], [100, 100], [0, 100],
      [25, 30], [72, 22], [55, 58], [18, 76],
      [82, 74], [45, 15], [60, 88], [33, 52],
    ];
    const del = triangulateDelaunay2D(pts);
    assert.equal(del.satisfiesEmptyCircumcircle, true);
    assert.equal(del.convexHullIndices.length, 4);
    // Exact area of convex hull square [0, 100]^2 = 10000
    assert.ok(Math.abs(del.totalArea - 10000) < 1e-6);
    // Exact planar triangulation identity: F = 2*N - 2 - H = 2*12 - 2 - 4 = 18 triangles!
    assert.equal(del.triangles.length, 18);
    // Exact edge count identity: E = 3*N - 3 - H = 3*12 - 3 - 4 = 29 edges!
    assert.equal(del.edges.length, 29);
  });

  it('computes exact area-conserving clipped Voronoi tessellation and reduces area variance via Lloyd CVT relaxation', () => {
    const bounds = { minX: 0, maxX: 100, minY: 0, maxY: 100 };

    // 1. Symmetric 2x2 grid sites at (25,25), (75,25), (75,75), (25,75) -> exact 4 equal 50x50 quadrants!
    const gridSites = [[25, 25], [75, 25], [75, 75], [25, 75]];
    const gridVor = computeClippedVoronoi2D(gridSites, bounds);
    assert.ok(Math.abs(gridVor.totalCellArea - 10000) < 1e-9);
    assert.ok(gridVor.cellAreaStdDev < 1e-9);
    for (const c of gridVor.cells) {
      assert.ok(Math.abs(c.area - 2500) < 1e-9);
    }

    // 2. Heavily clustered non-uniform sites -> Lloyd relaxation equalizes cell areas dramatically while conserving total area!
    const clustered = [
      [10, 12], [18, 15], [22, 25], [14, 30], [28, 18],
      [35, 42], [45, 38], [85, 82], [90, 20], [50, 50],
    ];
    const relaxed = relaxVoronoiLloyd2D(clustered, bounds, 15);
    assert.ok(Math.abs(relaxed.voronoi.totalCellArea - 10000) < 1e-6);
    assert.ok(
      relaxed.finalAreaStdDev < relaxed.initialAreaStdDev * 0.35,
      `Lloyd relaxation dropped stdDev from ${relaxed.initialAreaStdDev} to ${relaxed.finalAreaStdDev}`,
    );

    // 3. Clipping against arbitrary convex triangular domain preserves exact triangle area (5000)
    const triDomain = [[0, 0], [100, 0], [50, 100]];
    const triVor = computeClippedVoronoi2D([[35, 20], [65, 20], [50, 60]], triDomain);
    assert.ok(Math.abs(triVor.domainArea - 5000) < 1e-9);
    assert.ok(Math.abs(triVor.totalCellArea - 5000) < 1e-6);
  });
});
