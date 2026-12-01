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
