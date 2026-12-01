import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildContactStopBvh,
  minDistanceBetweenBvhs,
  querySweptContact,
  type ContactStopMesh,
} from '../src/contact-stop.js';

/** Build a closed, outward-wound (CCW) box triangle mesh with per-vertex face indices (0..5). */
function makeBoxMesh(
  key: string,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
): ContactStopMesh {
  const faces: { verts: [number, number, number][]; faceIndex: number }[] = [
    // 0: -X
    { faceIndex: 0, verts: [[minX, minY, minZ], [minX, minY, maxZ], [minX, maxY, maxZ], [minX, maxY, minZ]] },
    // 1: +X
    { faceIndex: 1, verts: [[maxX, minY, minZ], [maxX, maxY, minZ], [maxX, maxY, maxZ], [maxX, minY, maxZ]] },
    // 2: -Y
    { faceIndex: 2, verts: [[minX, minY, minZ], [maxX, minY, minZ], [maxX, minY, maxZ], [minX, minY, maxZ]] },
    // 3: +Y
    { faceIndex: 3, verts: [[minX, maxY, minZ], [minX, maxY, maxZ], [maxX, maxY, maxZ], [maxX, maxY, minZ]] },
    // 4: -Z
    { faceIndex: 4, verts: [[minX, minY, minZ], [minX, maxY, minZ], [maxX, maxY, minZ], [maxX, minY, minZ]] },
    // 5: +Z
    { faceIndex: 5, verts: [[minX, minY, maxZ], [maxX, minY, maxZ], [maxX, maxY, maxZ], [minX, maxY, maxZ]] },
  ];
  const pos: number[] = [];
  const idx: number[] = [];
  const fov: number[] = [];
  for (const f of faces) {
    const base = pos.length / 3;
    for (const v of f.verts) {
      pos.push(v[0], v[1], v[2]);
      fov.push(f.faceIndex);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return {
    key,
    positions: new Float64Array(pos),
    indices: new Uint32Array(idx),
    faceOfVertex: new Float32Array(fov),
  };
}

/**
 * Build a closed 45-degree triangular prism ramp whose sloped face satisfies `x - z = xAtZ0`
 * (outward normal = [-1/sqrt(2), 0, 1/sqrt(2)]) spanning z in [zMin, zMax], y in [yMin, yMax].
 */
function makeRamp45Mesh(
  key: string,
  xAtZ0: number,
  zMin: number,
  zMax: number,
  yMin: number,
  yMax: number,
  backThickness = 10,
): ContactStopMesh {
  const xLow = xAtZ0 + zMin;
  const xHigh = xAtZ0 + zMax;
  const xBack = xHigh + backThickness;
  // Cross section in XZ: A=(xLow, zMin), B=(xBack, zMin), C=(xBack, zMax), D=(xHigh, zMax)
  const poly: [number, number][] = [
    [xLow, zMin],
    [xBack, zMin],
    [xBack, zMax],
    [xHigh, zMax],
  ];
  const pos: number[] = [];
  const idx: number[] = [];
  const fov: number[] = [];

  const pushQuad = (a: [number, number, number], b: [number, number, number], c: [number, number, number], d: [number, number, number], faceIndex: number) => {
    const base = pos.length / 3;
    for (const v of [a, b, c, d]) {
      pos.push(v[0], v[1], v[2]);
      fov.push(faceIndex);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  // Side quads along Y (check outward normals: e1 x e2 points outward)
  // Face 0: bottom (z = zMin, normal -Z)
  pushQuad([xLow, yMin, zMin], [xLow, yMax, zMin], [xBack, yMax, zMin], [xBack, yMin, zMin], 0);
  // Face 1: back (x = xBack, normal +X)
  pushQuad([xBack, yMin, zMin], [xBack, yMax, zMin], [xBack, yMax, zMax], [xBack, yMin, zMax], 1);
  // Face 2: top (z = zMax, normal +Z)
  pushQuad([xHigh, yMin, zMax], [xBack, yMin, zMax], [xBack, yMax, zMax], [xHigh, yMax, zMax], 2);
  // Face 3: 45-degree sloped front face (x - z = xAtZ0, normal [-1/sqrt2, 0, 1/sqrt2])
  pushQuad([xLow, yMin, zMin], [xHigh, yMin, zMax], [xHigh, yMax, zMax], [xLow, yMax, zMin], 3);
  // Face 4: -Y cap (normal -Y)
  pushQuad([poly[0][0], yMin, poly[0][1]], [poly[1][0], yMin, poly[1][1]], [poly[2][0], yMin, poly[2][1]], [poly[3][0], yMin, poly[3][1]], 4);
  // Face 5: +Y cap (normal +Y)
  pushQuad([poly[0][0], yMax, poly[0][1]], [poly[3][0], yMax, poly[3][1]], [poly[2][0], yMax, poly[2][1]], [poly[1][0], yMax, poly[1][1]], 5);

  return {
    key,
    positions: new Float64Array(pos),
    indices: new Uint32Array(idx),
    faceOfVertex: new Float32Array(fov),
  };
}

/** Build a closed vertical cylinder aligned with Z centered at (cx, cy), z in [zMin, zMax]. */
function makeCylinderMesh(
  key: string,
  cx: number, cy: number,
  radius: number,
  zMin: number, zMax: number,
  segments = 48,
): ContactStopMesh {
  const pos: number[] = [];
  const idx: number[] = [];
  const fov: number[] = [];

  const pushTri = (a: [number, number, number], b: [number, number, number], c: [number, number, number], faceIndex: number) => {
    const base = pos.length / 3;
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    fov.push(faceIndex, faceIndex, faceIndex);
    idx.push(base, base + 1, base + 2);
  };

  for (let i = 0; i < segments; i++) {
    const a0 = (2 * Math.PI * i) / segments;
    const a1 = (2 * Math.PI * (i + 1)) / segments;
    const x0 = cx + radius * Math.cos(a0), y0 = cy + radius * Math.sin(a0);
    const x1 = cx + radius * Math.cos(a1), y1 = cy + radius * Math.sin(a1);

    // Side face (faceIndex 0): outward radial normal
    pushTri([x0, y0, zMin], [x1, y1, zMin], [x1, y1, zMax], 0);
    pushTri([x0, y0, zMin], [x1, y1, zMax], [x0, y0, zMax], 0);
    // Bottom cap (faceIndex 1): normal -Z
    pushTri([cx, cy, zMin], [x1, y1, zMin], [x0, y0, zMin], 1);
    // Top cap (faceIndex 2): normal +Z
    pushTri([cx, cy, zMax], [x0, y0, zMax], [x1, y1, zMax], 2);
  }

  return {
    key,
    positions: new Float64Array(pos),
    indices: new Uint32Array(idx),
    faceOfVertex: new Float32Array(fov),
  };
}

test('stops at exact 0.00 mm against a vertical wall without penetration', () => {
  const box = makeBoxMesh('moving-box', 0, 0, 0, 20, 20, 20);
  const wall = makeBoxMesh('wall', 50, -30, 0, 60, 50, 60);

  const hit = querySweptContact({
    moving: box,
    obstacles: [wall],
    delta: [45, 0, 0],
    clearanceMm: 0,
  });

  assert.equal(hit.stopped, true);
  assert.equal(hit.initiallyPenetrating, false);
  assert.equal(hit.hitBodyKey, 'wall');
  assert.equal(hit.hitFaceIndex, 0);
  assert.ok(Math.abs(hit.tHit - 30) < 1e-6, `expected tHit=30, got ${hit.tHit}`);
  assert.equal(hit.t_hit, hit.tHit);
  assert.ok(Math.abs(hit.clampedDelta[0] - 30) < 1e-6);
  assert.ok(Math.abs(hit.clampedDelta[1]) < 1e-9);
  assert.ok(Math.abs(hit.clampedDelta[2]) < 1e-9);
  assert.ok(hit.contactPoint !== null);
  assert.ok(Math.abs(hit.contactPoint[0] - 50) < 1e-6);
  assert.ok(hit.contactNormal !== null);
  assert.ok(Math.abs(hit.contactNormal[0] - -1) < 1e-6);
  assert.ok(Math.abs(hit.contactNormal[1]) < 1e-6);
  assert.ok(Math.abs(hit.contactNormal[2]) < 1e-6);

  // Verify exact 0.00 mm distance at stopped position
  const dist = minDistanceBetweenBvhs(buildContactStopBvh(box), hit.clampedDelta, buildContactStopBvh(wall));
  assert.ok(dist.distance < 1e-6, `expected 0.00 mm gap, got ${dist.distance}`);
});

test('allows sliding freely across a flush floor and pulling away from a wall', () => {
  const floor = makeBoxMesh('floor', -50, -50, -10, 150, 150, 0);
  const wall = makeBoxMesh('wall', 50, -30, 0, 60, 50, 60);
  const box = makeBoxMesh('box', 0, 0, 0, 20, 20, 20);

  // Slide along +X across floor toward wall: floor must NOT snag, wall stops at 30 mm
  const hit = querySweptContact({
    moving: box,
    obstacles: [floor, wall],
    delta: [40, 0, 0],
    clearanceMm: 0,
  });
  assert.equal(hit.stopped, true);
  assert.equal(hit.hitBodyKey, 'wall');
  assert.ok(Math.abs(hit.tHit - 30) < 1e-6, `floor snagged! expected tHit=30, got ${hit.tHit}`);

  // Once flush against wall (startOffset = [30, 0, 0]), dragging away (-X) moves freely
  const away = querySweptContact({
    moving: box,
    obstacles: [floor, wall],
    startOffset: [30, 0, 0],
    delta: [-15, 0, 0],
    clearanceMm: 0,
  });
  assert.equal(away.stopped, false);
  assert.ok(Math.abs(away.tHit - 15) < 1e-6);

  // Pushing further INTO the wall while already flush stops at 0 mm without penetrating
  const into = querySweptContact({
    moving: box,
    obstacles: [floor, wall],
    startOffset: [30, 0, 0],
    delta: [10, 0, 0],
    clearanceMm: 0,
  });
  assert.equal(into.stopped, true);
  assert.equal(into.initiallyPenetrating, false);
  assert.ok(Math.abs(into.tHit) < 1e-6);
});

test('stops at exact contact against a 45-degree oblique ramp without penetration', () => {
  const box = makeBoxMesh('box', 0, 0, 0, 10, 10, 10);
  // Sloped face: x - z = 30 for z in [-10, 30] -> at z = 0, x = 30, so box front (x = 10) hits at t = 20
  const ramp = makeRamp45Mesh('ramp-45', 30, -10, 30, -20, 30);

  const hit = querySweptContact({
    moving: box,
    obstacles: [ramp],
    delta: [35, 0, 0],
    clearanceMm: 0,
  });

  assert.equal(hit.stopped, true);
  assert.equal(hit.initiallyPenetrating, false);
  assert.equal(hit.hitBodyKey, 'ramp-45');
  assert.equal(hit.hitFaceIndex, 3);
  assert.ok(Math.abs(hit.tHit - 20) < 1e-6, `expected tHit=20, got ${hit.tHit}`);
  assert.ok(hit.contactPoint !== null);
  assert.ok(Math.abs(hit.contactPoint[0] - 30) < 1e-5);
  assert.ok(Math.abs(hit.contactPoint[2] - 0) < 1e-5);
  assert.ok(hit.contactNormal !== null);
  assert.ok(Math.abs(hit.contactNormal[0] - -Math.SQRT1_2) < 1e-5);
  assert.ok(Math.abs(hit.contactNormal[2] - Math.SQRT1_2) < 1e-5);

  // Also test dropping down (-Z) onto the same 45-degree ramp:
  // Box elevated at z in [25, 35], x in [10, 20]. Ramp surface x - z = 30 -> z = x - 30.
  // For box shifted to x in [40, 50], z = 50 - 30 = 20 -> drop from z=25 to z=20 is 5 mm!
  const dropHit = querySweptContact({
    moving: box,
    obstacles: [ramp],
    startOffset: [40, 0, 25],
    delta: [0, 0, -20],
    clearanceMm: 0,
  });
  assert.equal(dropHit.stopped, true);
  assert.equal(dropHit.hitBodyKey, 'ramp-45');
  assert.ok(Math.abs(dropHit.tHit - 5) < 1e-5, `expected drop tHit=5, got ${dropHit.tHit}`);
});

test('stops cleanly at exact tangent surface of a cylindrical obstacle', () => {
  const box = makeBoxMesh('box', 0, -5, 0, 10, 5, 10);
  // Vertical cylinder centered at (40, 0) with radius 10 -> nearest point at x = 30
  const cyl = makeCylinderMesh('pillar', 40, 0, 10, 0, 30, 64);

  const hit = querySweptContact({
    moving: box,
    obstacles: [cyl],
    delta: [35, 0, 0],
    clearanceMm: 0,
  });

  assert.equal(hit.stopped, true);
  assert.equal(hit.initiallyPenetrating, false);
  assert.equal(hit.hitBodyKey, 'pillar');
  // With 64 segments and vertex at angle PI (32/64), x = 40 - 10 = 30 exactly -> tHit = 20
  assert.ok(Math.abs(hit.tHit - 20) < 1e-5, `expected tHit=20, got ${hit.tHit}`);
  assert.ok(hit.contactPoint !== null);
  assert.ok(Math.abs(hit.contactPoint[0] - 30) < 1e-4);
  assert.ok(hit.contactNormal !== null);
  assert.ok(hit.contactNormal[0] < -0.95);

  // Offset box laterally so its corner hits the curved flank of the cylinder at y = 6
  // Exact circle at y = 6 has x = 40 - sqrt(10^2 - 6^2) = 40 - 8 = 32 -> tHit ~= 22
  const offsetBox = makeBoxMesh('offset-box', 0, 6, 0, 10, 16, 10);
  const flankHit = querySweptContact({
    moving: offsetBox,
    obstacles: [cyl],
    delta: [35, 0, 0],
    clearanceMm: 0,
  });
  assert.equal(flankHit.stopped, true);
  assert.equal(flankHit.hitBodyKey, 'pillar');
  assert.ok(Math.abs(flankHit.tHit - 22) < 0.05, `expected flank tHit~=22, got ${flankHit.tHit}`);
  const dist = minDistanceBetweenBvhs(buildContactStopBvh(offsetBox), flankHit.clampedDelta, buildContactStopBvh(cyl));
  assert.ok(dist.distance < 1e-5, `expected 0 mm gap on flank, got ${dist.distance}`);
});

test('honors custom clearanceMm (2 mm) for vertical wall, 45-degree ramp, and cylinder', () => {
  const box = makeBoxMesh('box', 0, 0, 0, 10, 10, 10);

  // 1. Vertical wall at x = 30 -> zero-clearance t = 20, clearance 2 mm -> t = 18
  const wall = makeBoxMesh('wall', 30, -20, 0, 40, 30, 30);
  const wallHit = querySweptContact({
    moving: box,
    obstacles: [wall],
    delta: [19.5, 0, 0], // even though 19.5 < 20, it violates 2 mm clearance!
    clearanceMm: 2,
  });
  assert.equal(wallHit.stopped, true);
  assert.equal(wallHit.clearanceMm, 2);
  assert.ok(Math.abs(wallHit.tHit - 18) < 1e-4, `expected wall clearance tHit=18, got ${wallHit.tHit}`);
  const wallDist = minDistanceBetweenBvhs(buildContactStopBvh(box), wallHit.clampedDelta, buildContactStopBvh(wall));
  assert.ok(Math.abs(wallDist.distance - 2) < 1e-4, `expected 2 mm clearance, got ${wallDist.distance}`);

  // 2. Extended 45-degree ramp (x - z = 30, z in [-10, 30]): Euclidean dist = (20 - t) / sqrt(2) = 2 -> t = 20 - 2*sqrt(2)
  const ramp = makeRamp45Mesh('ramp-45', 30, -10, 30, -20, 30);
  const rampHit = querySweptContact({
    moving: box,
    obstacles: [ramp],
    delta: [25, 0, 0],
    clearanceMm: 2,
  });
  const expectedRampT = 20 - 2 * Math.SQRT2;
  assert.equal(rampHit.stopped, true);
  assert.ok(Math.abs(rampHit.tHit - expectedRampT) < 1e-3, `expected ramp clearance tHit=${expectedRampT}, got ${rampHit.tHit}`);
  const rampDist = minDistanceBetweenBvhs(buildContactStopBvh(box), rampHit.clampedDelta, buildContactStopBvh(ramp));
  assert.ok(Math.abs(rampDist.distance - 2) < 1e-3, `expected 2 mm Euclidean clearance to 45 deg ramp, got ${rampDist.distance}`);

  // 3. Cylinder obstacle at (40, 5), radius 10 -> zero-clearance t = 20, clearance 2 mm -> t = 18
  const cyl = makeCylinderMesh('cyl', 40, 5, 10, 0, 30, 64);
  const cylHit = querySweptContact({
    moving: box,
    obstacles: [cyl],
    delta: [25, 0, 0],
    clearanceMm: 2,
  });
  assert.equal(cylHit.stopped, true);
  assert.ok(Math.abs(cylHit.tHit - 18) < 1e-3, `expected cyl clearance tHit=18, got ${cylHit.tHit}`);
  const cylDist = minDistanceBetweenBvhs(buildContactStopBvh(box), cylHit.clampedDelta, buildContactStopBvh(cyl));
  assert.ok(Math.abs(cylDist.distance - 2) < 1e-3, `expected 2 mm clearance to cylinder, got ${cylDist.distance}`);
});

test('defends safely against already-penetrating and fully-contained states', () => {
  // Partial overlap: box [0, 20] overlaps wall [15, 35] by 5 mm
  const box = makeBoxMesh('box', 0, 0, 0, 20, 20, 20);
  const wall = makeBoxMesh('wall', 15, -10, -5, 35, 30, 30);

  const overlapHit = querySweptContact({
    moving: box,
    obstacles: [wall],
    delta: [25, 0, 0],
    clearanceMm: 0,
  });
  assert.equal(overlapHit.stopped, true);
  assert.equal(overlapHit.initiallyPenetrating, true);
  assert.equal(overlapHit.tHit, 0);
  assert.deepEqual(overlapHit.clampedDelta, [0, 0, 0]);
  assert.equal(overlapHit.hitBodyKey, 'wall');
  assert.ok(overlapHit.contactPoint !== null && overlapHit.contactPoint.every(Number.isFinite));
  assert.ok(overlapHit.contactNormal !== null && overlapHit.contactNormal.every(Number.isFinite));

  // Complete containment: small box strictly inside big box (no edges cross!)
  const small = makeBoxMesh('small', 10, 10, 10, 20, 20, 20);
  const enclosure = makeBoxMesh('enclosure', 0, 0, 0, 50, 50, 50);
  const containedHit = querySweptContact({
    moving: small,
    obstacles: [enclosure],
    delta: [10, 0, 0],
    clearanceMm: 0,
  });
  assert.equal(containedHit.stopped, true);
  assert.equal(containedHit.initiallyPenetrating, true);
  assert.equal(containedHit.tHit, 0);
  assert.equal(containedHit.hitBodyKey, 'enclosure');
});

test('meets < 8 ms per-frame interactive query budget on a multi-body scene', () => {
  // Build a moving cylinder + 24 obstacle bodies (cylinders, ramps, walls) -> > 6,000 triangles total
  const moving = makeCylinderMesh('mover', 0, 0, 12, 0, 24, 48);
  const obstacles: ContactStopMesh[] = [];
  for (let i = 0; i < 16; i++) {
    const col = i % 4;
    const row = Math.floor(i / 4);
    obstacles.push(makeCylinderMesh(`cyl-${i}`, 60 + col * 45, (row - 1.5) * 45, 14, 0, 40, 48));
  }
  for (let i = 0; i < 4; i++) {
    obstacles.push(makeRamp45Mesh(`ramp-${i}`, 120 + i * 60, -10, 40, -100, 100));
  }
  for (let i = 0; i < 4; i++) {
    obstacles.push(makeBoxMesh(`wall-${i}`, 250 + i * 30, -120, 0, 260 + i * 30, 120, 80));
  }

  // Warm up cached BVHs and JIT across the full drag trajectory so TurboFan finishes optimizing all branches before timing
  for (let pass = 0; pass < 3; pass++) {
    for (let wFrame = 0; wFrame < 30; wFrame++) {
      const dx = 40 + wFrame * 6;
      const dy = (wFrame - 15) * 2;
      const warmup = querySweptContact({
        moving,
        obstacles,
        delta: [dx, dy, 0],
        clearanceMm: 0,
      });
      assert.equal(warmup.stopped, true);
      const warmupClr = querySweptContact({
        moving,
        obstacles,
        delta: [dx, dy, 0],
        clearanceMm: 2,
      });
      assert.equal(warmupClr.stopped, true);
    }
  }

  // Measure 30 interactive drag frames at clearance = 0 and clearance = 2
  const samplesZero: number[] = [];
  const samplesClearance: number[] = [];
  for (let frame = 0; frame < 30; frame++) {
    const dx = 40 + frame * 6;
    const dy = (frame - 15) * 2;
    const h0 = querySweptContact({ moving, obstacles, delta: [dx, dy, 0], clearanceMm: 0 });
    samplesZero.push(h0.queryMs);
    const h2 = querySweptContact({ moving, obstacles, delta: [dx, dy, 0], clearanceMm: 2 });
    samplesClearance.push(h2.queryMs);
  }

  const percentile = (arr: number[], p: number): number => {
    const sorted = [...arr].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  };
  const avgZero = samplesZero.reduce((a, b) => a + b, 0) / samplesZero.length;
  const p90Zero = percentile(samplesZero, 0.9);
  const avgClr = samplesClearance.reduce((a, b) => a + b, 0) / samplesClearance.length;
  const p90Clr = percentile(samplesClearance, 0.9);

  const avgBudgetMs = 8;
  const p90BudgetMs = process.env.CI ? 20 : 8;
  assert.ok(avgZero < avgBudgetMs, `zero-clearance avg query time ${avgZero.toFixed(2)} ms exceeded ${avgBudgetMs} ms budget`);
  assert.ok(p90Zero < p90BudgetMs, `zero-clearance p90 query time ${p90Zero.toFixed(2)} ms exceeded ${p90BudgetMs} ms budget`);
  assert.ok(avgClr < avgBudgetMs, `2 mm clearance avg query time ${avgClr.toFixed(2)} ms exceeded ${avgBudgetMs} ms budget`);
  assert.ok(p90Clr < p90BudgetMs, `2 mm clearance p90 query time ${p90Clr.toFixed(2)} ms exceeded ${p90BudgetMs} ms budget`);
});

/** Reorder triangles (shift/reverse) and optionally flip quad diagonals while keeping outward winding. */
function permuteBoxTriangulation(
  mesh: ContactStopMesh,
  flipDiagonals: boolean,
  shiftTris: number,
  reverse: boolean,
): ContactStopMesh {
  const srcIdx = mesh.indices;
  const triCount = Math.floor(srcIdx.length / 3);
  const tris: [number, number, number][] = [];
  if (flipDiagonals && triCount === 12) {
    // Each quad in makeBoxMesh is 2 triangles sharing a face: (a,b,c), (a,c,d) -> flip to (b,c,d), (b,d,a)
    for (let f = 0; f < 6; f++) {
      const b = f * 6;
      const v0 = srcIdx[b], v1 = srcIdx[b + 1], v2 = srcIdx[b + 2], v3 = srcIdx[b + 5];
      tris.push([v1, v2, v3], [v1, v3, v0]);
    }
  } else {
    for (let t = 0; t < triCount; t++) {
      tris.push([srcIdx[3 * t], srcIdx[3 * t + 1], srcIdx[3 * t + 2]]);
    }
  }
  const shifted = tris.map((_, i) => tris[(i + shiftTris) % tris.length]);
  if (reverse) shifted.reverse();
  const out = new Uint32Array(shifted.length * 3);
  for (let t = 0; t < shifted.length; t++) {
    out[3 * t] = shifted[t][0];
    out[3 * t + 1] = shifted[t][1];
    out[3 * t + 2] = shifted[t][2];
  }
  return {
    key: `${mesh.key}-${flipDiagonals ? 'flip' : 'orig'}-${shiftTris}-${reverse ? 'rev' : 'fwd'}`,
    positions: mesh.positions,
    indices: out,
    faceOfVertex: mesh.faceOfVertex,
  };
}

function makeRotatedBoxMesh(key: string, cx: number, cy: number, zMin: number, zMax: number, halfW: number, angleRad: number): ContactStopMesh {
  const c = Math.cos(angleRad), s = Math.sin(angleRad);
  const rot = (lx: number, ly: number, z: number): [number, number, number] => [cx + lx * c - ly * s, cy + lx * s + ly * c, z];
  const p00 = rot(-halfW, -halfW, zMin), p10 = rot(halfW, -halfW, zMin);
  const p11 = rot(halfW, halfW, zMin), p01 = rot(-halfW, halfW, zMin);
  const q00 = rot(-halfW, -halfW, zMax), q10 = rot(halfW, -halfW, zMax);
  const q11 = rot(halfW, halfW, zMax), q01 = rot(-halfW, halfW, zMax);
  const pos: number[] = [];
  const idx: number[] = [];
  const fov: number[] = [];
  const pushQuad = (a: [number, number, number], b: [number, number, number], d: [number, number, number], e: [number, number, number], f: number) => {
    const base = pos.length / 3;
    for (const v of [a, b, d, e]) { pos.push(v[0], v[1], v[2]); fov.push(f); }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  pushQuad(p00, q00, q01, p01, 0);
  pushQuad(p10, p11, q11, q10, 1);
  pushQuad(p00, p10, q10, q00, 2);
  pushQuad(p01, q01, q11, p11, 3);
  pushQuad(p00, p01, p11, p10, 4);
  pushQuad(q00, q10, q11, q01, 5);
  return { key, positions: new Float64Array(pos), indices: new Uint32Array(idx), faceOfVertex: new Float32Array(fov) };
}

test('detects shallow overlap with coplanar side faces across triangulation orders and preserves flush/gap controls (#1233)', () => {
  const baseMoving = makeBoxMesh('moving', 0, 0, 0, 10, 10, 10);
  const permutations: [boolean, number, boolean][] = [
    [false, 0, false],
    [true, 0, false],
    [false, 1, false],
    [false, 5, true],
    [true, 7, true],
  ];

  for (const [flip, shift, rev] of permutations) {
    const moving = permuteBoxTriangulation(baseMoving, flip, shift, rev);

    // 1. Shallow and deeper overlaps with identical Y/Z extents ([0, 10] x [0, 10])
    for (const obsX of [9.5, 9.9, 9.95, 9.99, 9.999]) {
      const obs = permuteBoxTriangulation(makeBoxMesh(`obs-${obsX}`, obsX, 0, 0, obsX + 10, 10, 10), flip, (shift + 3) % 12, !rev);
      for (const reqX of [0.25, 1, 5]) {
        for (const clearanceMm of [0, 2]) {
          const hit = querySweptContact({ moving, obstacles: [obs], delta: [reqX, 0, 0], clearanceMm });
          assert.equal(hit.stopped, true, `obsX=${obsX} reqX=${reqX} clr=${clearanceMm}`);
          assert.equal(hit.initiallyPenetrating, true, `obsX=${obsX} reqX=${reqX} clr=${clearanceMm}`);
          assert.equal(hit.tHit, 0);
          assert.deepEqual(hit.clampedDelta, [0, 0, 0]);
          assert.equal(hit.hitBodyKey, obs.key);
        }
      }
    }

    // 2. Flush control (obsX = 10): stops at 0 without reporting initial penetration, allows sliding and moving away
    const flushObs = permuteBoxTriangulation(makeBoxMesh('obs-flush', 10, 0, 0, 20, 10, 10), flip, shift, rev);
    const flushInto = querySweptContact({ moving, obstacles: [flushObs], delta: [5, 0, 0], clearanceMm: 0 });
    assert.equal(flushInto.stopped, true);
    assert.equal(flushInto.initiallyPenetrating, false);
    assert.equal(flushInto.tHit, 0);
    assert.equal(flushInto.hitBodyKey, flushObs.key);

    for (const slideDelta of [[0, 5, 0], [0, -5, 0], [0, 0, 5], [0, 0, -5], [-5, 0, 0]] as const) {
      const free = querySweptContact({ moving, obstacles: [flushObs], delta: slideDelta, clearanceMm: 0 });
      assert.equal(free.stopped, false, `flush slide ${slideDelta.join(',')} should not snag`);
      assert.equal(free.initiallyPenetrating, false);
      assert.ok(Math.abs(free.tHit - 5) < 1e-6);
    }

    // 3. Positive gap control (obsX = 10.5): stops after 0.5 mm
    const gapObs = permuteBoxTriangulation(makeBoxMesh('obs-gap', 10.5, 0, 0, 20.5, 10, 10), flip, shift, rev);
    const gapHit = querySweptContact({ moving, obstacles: [gapObs], delta: [5, 0, 0], clearanceMm: 0 });
    assert.equal(gapHit.stopped, true);
    assert.equal(gapHit.initiallyPenetrating, false);
    assert.ok(Math.abs(gapHit.tHit - 0.5) < 1e-6);
  }
});

test('detects shallow overlap on rotated coplanar faces and preserves flush rotated and sub-tolerance contacts', () => {
  // Two 45-degree rotated 10x10x10 boxes with overlapping world AABBs:
  // A centered at (0, 0), B placed along (+cos45, +sin45) at distance d from center
  const angle = Math.PI / 4;
  const dir: [number, number, number] = [Math.SQRT1_2, Math.SQRT1_2, 0];
  const a = makeRotatedBoxMesh('rot-a', 0, 0, 0, 10, 5, angle);

  // Flush at center distance = 10 -> root AABBs overlap, zero volume overlap!
  const bFlush = makeRotatedBoxMesh('rot-flush', 10 * dir[0], 10 * dir[1], 0, 10, 5, angle);
  const flushPush = querySweptContact({ moving: a, obstacles: [bFlush], delta: [5 * dir[0], 5 * dir[1], 0], clearanceMm: 0 });
  assert.equal(flushPush.stopped, true);
  assert.equal(flushPush.initiallyPenetrating, false);
  assert.ok(Math.abs(flushPush.tHit) < 1e-6);

  const flushSlide = querySweptContact({ moving: a, obstacles: [bFlush], delta: [-5 * dir[1], 5 * dir[0], 0], clearanceMm: 0 });
  assert.equal(flushSlide.stopped, false);
  assert.equal(flushSlide.initiallyPenetrating, false);

  // Shallow 0.05 mm overlap along normal -> center distance = 9.95
  const bOverlap = makeRotatedBoxMesh('rot-overlap', 9.95 * dir[0], 9.95 * dir[1], 0, 10, 5, angle);
  const overlapHit = querySweptContact({ moving: a, obstacles: [bOverlap], delta: [5 * dir[0], 5 * dir[1], 0], clearanceMm: 0 });
  assert.equal(overlapHit.stopped, true);
  assert.equal(overlapHit.initiallyPenetrating, true);
  assert.equal(overlapHit.tHit, 0);
  assert.equal(overlapHit.hitBodyKey, 'rot-overlap');

  // Sub-EPS_PENETRATION (1e-6 mm) Float32-scale overlap must not tunnel 5 mm through the wall
  const moving = makeBoxMesh('jitter-a', 0, 0, 0, 10, 10, 10);
  const jitterObs = makeBoxMesh('jitter-b', 10 - 1e-6, 0, 0, 20 - 1e-6, 10, 10);
  const jitterHit = querySweptContact({ moving, obstacles: [jitterObs], delta: [5, 0, 0], clearanceMm: 0 });
  assert.equal(jitterHit.stopped, true);
  assert.equal(jitterHit.initiallyPenetrating, false);
  assert.ok(Math.abs(jitterHit.tHit) < 1e-6);
});

/** Build a closed L-bracket: vertical leg [0,10]x[0,10]x[0,20] + horizontal base [10,20]x[0,10]x[0,10]. */
function makeLBracketMesh(key: string): ContactStopMesh {
  const pos: number[] = [];
  const idx: number[] = [];
  const fov: number[] = [];
  const pushTri = (a: [number, number, number], b: [number, number, number], c: [number, number, number], f: number) => {
    const base = pos.length / 3;
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    fov.push(f, f, f);
    idx.push(base, base + 1, base + 2);
  };
  const pushQuad = (a: [number, number, number], b: [number, number, number], c: [number, number, number], d: [number, number, number], f: number) => {
    pushTri(a, b, c, f);
    pushTri(a, c, d, f);
  };
  // -X (x=0, z in [0,20])
  pushQuad([0, 0, 0], [0, 0, 20], [0, 10, 20], [0, 10, 0], 0);
  // +X upper (x=10, z in [10,20])
  pushQuad([10, 0, 10], [10, 10, 10], [10, 10, 20], [10, 0, 20], 1);
  // +Z lower shelf (z=10, x in [10,20])
  pushQuad([10, 0, 10], [20, 0, 10], [20, 10, 10], [10, 10, 10], 2);
  // +X outer (x=20, z in [0,10])
  pushQuad([20, 0, 0], [20, 10, 0], [20, 10, 10], [20, 0, 10], 3);
  // +Z top (z=20, x in [0,10])
  pushQuad([0, 0, 20], [10, 0, 20], [10, 10, 20], [0, 10, 20], 4);
  // -Z bottom (z=0, x in [0,20])
  pushQuad([0, 0, 0], [0, 10, 0], [20, 10, 0], [20, 0, 0], 5);
  // -Y L-face (y=0)
  pushQuad([0, 0, 0], [20, 0, 0], [20, 0, 10], [0, 0, 10], 6);
  pushQuad([0, 0, 10], [10, 0, 10], [10, 0, 20], [0, 0, 20], 6);
  // +Y L-face (y=10)
  pushQuad([0, 10, 0], [0, 10, 10], [20, 10, 10], [20, 10, 0], 7);
  pushQuad([0, 10, 10], [0, 10, 20], [10, 10, 20], [10, 10, 10], 7);
  return { key, positions: new Float64Array(pos), indices: new Uint32Array(idx), faceOfVertex: new Float32Array(fov) };
}

test('preserves flush concave L-bracket pocket contacts (overlapping root AABBs) and detects 0.05 mm overlap', () => {
  const bracket = makeLBracketMesh('l-bracket');
  // Flush payload sitting at [10, 20] x [0, 10] x [10, 20] -> strictly inside bracket's root AABB [0,20]x[0,10]x[0,20]
  const flushPayload = makeBoxMesh('payload-flush', 10, 0, 10, 20, 10, 20);

  // Pushing into vertical wall (-X) or floor (-Z) stops at 0 without reporting initial penetration
  const intoWall = querySweptContact({ moving: flushPayload, obstacles: [bracket], delta: [-5, 0, 0], clearanceMm: 0 });
  assert.equal(intoWall.stopped, true);
  assert.equal(intoWall.initiallyPenetrating, false);
  assert.ok(Math.abs(intoWall.tHit) < 1e-6);

  const intoFloor = querySweptContact({ moving: flushPayload, obstacles: [bracket], delta: [0, 0, -5], clearanceMm: 0 });
  assert.equal(intoFloor.stopped, true);
  assert.equal(intoFloor.initiallyPenetrating, false);
  assert.ok(Math.abs(intoFloor.tHit) < 1e-6);

  // Tangential sliding (+Y) and lifting (+X, +Z) move freely
  for (const freeDelta of [[0, 5, 0], [5, 0, 0], [0, 0, 5]] as const) {
    const free = querySweptContact({ moving: flushPayload, obstacles: [bracket], delta: freeDelta, clearanceMm: 0 });
    assert.equal(free.stopped, false, `flush L-pocket delta ${freeDelta.join(',')} should not snag`);
    assert.equal(free.initiallyPenetrating, false);
  }

  // Shallow 0.05 mm penetration into the vertical leg (x = 9.95..19.95, flush on z=10 and coplanar y=0,10)
  const overlapPayload = makeBoxMesh('payload-overlap', 9.95, 0, 10, 19.95, 10, 20);
  const overlapHit = querySweptContact({ moving: overlapPayload, obstacles: [bracket], delta: [-5, 0, 0], clearanceMm: 0 });
  assert.equal(overlapHit.stopped, true);
  assert.equal(overlapHit.initiallyPenetrating, true);
  assert.equal(overlapHit.tHit, 0);
});
