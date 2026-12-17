// #3699: Convergent Mesh x B-Rep P1 correctness regression tests
// 1. Exact rational NURBS cylinder/cone/sphere/torus surfaces & periodic seam dedup
// 2. datum-plane-cut non-convex, hollow, multi-island caps & zero-area degenerate filtering
// 3. mounting-boss & cylindrical-hole real mesh-analytic Boolean (zero ghost caps)
// 4. convFitCone concave/internal countersink cones & partial (< 360 deg) cone patches
import test from 'node:test';
import assert from 'node:assert/strict';

import { evaluateSurface } from '@barocss/cad';
import {
  meshToBrep,
  applyConvergentMeshFeature,
} from '../src/index.ts';

function signedMeshVolume(positions, indices) {
  let vol6 = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = positions[indices[i]];
    const b = positions[indices[i + 1]];
    const c = positions[indices[i + 2]];
    vol6 +=
      a[0] * (b[1] * c[2] - b[2] * c[1]) +
      a[1] * (b[2] * c[0] - b[0] * c[2]) +
      a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return vol6 / 6;
}

function triangleArea(a, b, c) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const cx = uy * vz - uz * vy;
  const cy = uz * vx - ux * vz;
  const cz = ux * vy - uy * vx;
  return 0.5 * Math.hypot(cx, cy, cz);
}

/** Count vertical ray intersections along (x0, y0, z) with a triangle mesh. */
function countVerticalRayHits(positions, indices, x0, y0) {
  let hits = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = positions[indices[i]];
    const b = positions[indices[i + 1]];
    const c = positions[indices[i + 2]];
    // 2D barycentric test in XY
    const d1 = (x0 - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (y0 - b[1]);
    const d2 = (x0 - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (y0 - c[1]);
    const d3 = (x0 - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y0 - a[1]);
    const hasNeg = d1 < -1e-9 || d2 < -1e-9 || d3 < -1e-9;
    const hasPos = d1 > 1e-9 || d2 > 1e-9 || d3 > 1e-9;
    if (!(hasNeg && hasPos)) {
      // Skip vertical wall triangles whose XY projection area is zero
      const xyArea = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
      if (xyArea > 1e-9) hits++;
    }
  }
  return hits;
}

function makeBoxMesh(x0, x1, y0, y1, z0, z1, id = 'box') {
  const positions = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const indices = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6,
    1, 2, 6, 1, 6, 5,
    3, 0, 4, 3, 4, 7,
  ];
  return { id, positions, indices };
}

function makeCylinderMesh(radius = 10, height = 20, segs = 36) {
  const positions = [];
  const indices = [];
  for (let i = 0; i < segs; i++) {
    const a = (2 * Math.PI * i) / segs;
    positions.push([radius * Math.cos(a), radius * Math.sin(a), 0]);
    positions.push([radius * Math.cos(a), radius * Math.sin(a), height]);
  }
  for (let i = 0; i < segs; i++) {
    const next = (i + 1) % segs;
    const b0 = i * 2, t0 = b0 + 1, b1 = next * 2, t1 = b1 + 1;
    indices.push(b0, b1, t1, b0, t1, t0);
  }
  return { id: 'cyl_mesh', positions, indices };
}

function makeConeMesh({
  apexZ = 20,
  z0 = 0,
  z1 = 12,
  halfAngleDeg = 30,
  uSegs = 36,
  vSegs = 6,
  arcDeg = 360,
  inwardNormals = false,
  id = 'cone_mesh',
} = {}) {
  const alpha = (halfAngleDeg * Math.PI) / 180;
  const tanA = Math.tan(alpha);
  const full = arcDeg >= 360 - 1e-6;
  const nCols = full ? uSegs : uSegs + 1;
  const positions = [];
  const indices = [];
  for (let j = 0; j <= vSegs; j++) {
    const z = z0 + ((z1 - z0) * j) / vSegs;
    const r = Math.abs(apexZ - z) * tanA;
    for (let i = 0; i < nCols; i++) {
      const theta = ((arcDeg * Math.PI) / 180) * (i / uSegs);
      positions.push([r * Math.cos(theta), r * Math.sin(theta), z]);
    }
  }
  for (let j = 0; j < vSegs; j++) {
    for (let i = 0; i < uSegs; i++) {
      const next = full ? (i + 1) % uSegs : i + 1;
      const a = j * nCols + i;
      const b = j * nCols + next;
      const c = (j + 1) * nCols + next;
      const d = (j + 1) * nCols + i;
      if (inwardNormals) {
        indices.push(a, c, b, a, d, c);
      } else {
        indices.push(a, b, c, a, c, d);
      }
    }
  }
  return { id, positions, indices };
}

function makeTorusMesh(R = 20, r = 6, uSegs = 36, vSegs = 20) {
  const positions = [];
  const indices = [];
  for (let i = 0; i < uSegs; i++) {
    const theta = (2 * Math.PI * i) / uSegs;
    const ct = Math.cos(theta), st = Math.sin(theta);
    for (let j = 0; j < vSegs; j++) {
      const phi = (2 * Math.PI * j) / vSegs;
      const rho = R + r * Math.cos(phi);
      positions.push([rho * ct, rho * st, r * Math.sin(phi)]);
    }
  }
  for (let i = 0; i < uSegs; i++) {
    const ni = (i + 1) % uSegs;
    for (let j = 0; j < vSegs; j++) {
      const nj = (j + 1) % vSegs;
      const a = i * vSegs + j;
      const b = ni * vSegs + j;
      const c = ni * vSegs + nj;
      const d = i * vSegs + nj;
      indices.push(a, b, c, a, c, d);
    }
  }
  return { id: 'torus_mesh', positions, indices };
}

function makeExtrudedPolygonWithHoleMesh(outer, hole, z0, z1, id) {
  // Build strictly watertight (zero T-junction) prism for L-shape or hollow box
  const positions = [];
  const indices = [];
  const addQuad = (p0, p1, p2, p3) => {
    const base = positions.length;
    positions.push(p0, p1, p2, p3);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const addLoopWalls = (loop, flip) => {
    for (let i = 0; i < loop.length; i++) {
      const [x0, y0] = loop[i];
      const [x1, y1] = loop[(i + 1) % loop.length];
      if (!flip) {
        addQuad([x0, y0, z0], [x1, y1, z0], [x1, y1, z1], [x0, y0, z1]);
      } else {
        addQuad([x1, y1, z0], [x0, y0, z0], [x0, y0, z1], [x1, y1, z1]);
      }
    }
  };

  if (!hole && outer.length === 6) {
    // Subdivide bottom & left edges at (8, 0) and (0, 8) so all 3 cap quads share every edge cleanly
    const lLoop = [[0, 0], [8, 0], [20, 0], [20, 8], [8, 8], [8, 20], [0, 20], [0, 8]];
    addLoopWalls(lLoop, false);
    const rects = [
      [[0, 0], [8, 0], [8, 8], [0, 8]],
      [[8, 0], [20, 0], [20, 8], [8, 8]],
      [[0, 8], [8, 8], [8, 20], [0, 20]],
    ];
    for (const r of rects) {
      addQuad([r[0][0], r[0][1], z1], [r[1][0], r[1][1], z1], [r[2][0], r[2][1], z1], [r[3][0], r[3][1], z1]);
      addQuad([r[0][0], r[0][1], z0], [r[3][0], r[3][1], z0], [r[2][0], r[2][1], z0], [r[1][0], r[1][1], z0]);
    }
  } else if (hole) {
    // Subdivide outer boundary at x = -4, +4 and y = -4, +4 so 8 ring quads share every edge cleanly
    const outerSub = [
      [-10, -10], [-4, -10], [4, -10], [10, -10],
      [10, -4], [10, 4], [10, 10],
      [4, 10], [-4, 10], [-10, 10],
      [-10, 4], [-10, -4],
    ];
    addLoopWalls(outerSub, false);
    addLoopWalls(hole, true);
    const xs = [-10, -4, 4, 10];
    const ys = [-10, -4, 4, 10];
    for (let ix = 0; ix < 3; ix++) {
      for (let iy = 0; iy < 3; iy++) {
        if (ix === 1 && iy === 1) continue; // center hole
        const r = [
          [xs[ix], ys[iy]],
          [xs[ix + 1], ys[iy]],
          [xs[ix + 1], ys[iy + 1]],
          [xs[ix], ys[iy + 1]],
        ];
        addQuad([r[0][0], r[0][1], z1], [r[1][0], r[1][1], z1], [r[2][0], r[2][1], z1], [r[3][0], r[3][1], z1]);
        addQuad([r[0][0], r[0][1], z0], [r[3][0], r[3][1], z0], [r[2][0], r[2][1], z0], [r[1][0], r[1][1], z0]);
      }
    }
  }
  return { id, positions, indices };
}

test('#3699 (1): meshToBrep emits exact degree-2 rational cylinder/cone/torus surfaces with deduplicated periodic seams', () => {
  // 1a. Exact rational cylinder (0% radial error at arc midpoints, NOT 7.61% 8-gon prism; 2 verts / 3 edges)
  const cylRes = meshToBrep(makeCylinderMesh(10, 20, 36), { distanceToleranceMM: 0.05 });
  assert.equal(cylRes.strictCheck.valid, true, `cylinder strictCheck: ${JSON.stringify(cylRes.strictCheck.issues)}`);
  const cylReg = cylRes.regions.find((r) => r.primitive.kind === 'cylinder');
  assert.ok(cylReg);
  assert.equal(cylReg.surface.degreeU, 2);
  assert.equal(cylRes.brep.vertices.length, 2, 'periodic cylinder seam must share 2 vertices (not 4)');
  assert.equal(cylRes.brep.edges.length, 3, 'periodic cylinder seam must share 1 seam edge (3 total edges, not 4)');
  for (const u of [0.125, 0.375, 0.625, 0.875]) {
    const pt = evaluateSurface(cylReg.surface, u, 0.5);
    const radial = Math.hypot(pt[0], pt[1]);
    assert.ok(Math.abs(radial - 10) < 1e-4, `rational cylinder radius at u=${u} was ${radial}, expected 10`);
  }

  // 1b. Exact rational cone surface (NOT a sphere centered at apex!)
  const coneRes = meshToBrep(makeConeMesh({ apexZ: 20, z0: 0, z1: 12, halfAngleDeg: 30 }), { distanceToleranceMM: 0.05 });
  assert.equal(coneRes.strictCheck.valid, true, `cone strictCheck: ${JSON.stringify(coneRes.strictCheck.issues)}`);
  const coneReg = coneRes.regions.find((r) => r.primitive.kind === 'cone');
  assert.ok(coneReg, `expected cone region, got ${coneRes.regions.map((r) => r.primitive.kind)}`);
  assert.equal(coneReg.surface.degreeU, 2);
  assert.equal(coneRes.brep.vertices.length, 2);
  assert.equal(coneRes.brep.edges.length, 3);
  const tan30 = Math.tan((30 * Math.PI) / 180);
  for (const u of [0.125, 0.375, 0.625, 0.875]) {
    for (const v of [0.1, 0.5, 0.9]) {
      const pt = evaluateSurface(coneReg.surface, u, v);
      const expectedR = (20 - pt[2]) * tan30;
      const actualR = Math.hypot(pt[0], pt[1]);
      assert.ok(
        Math.abs(actualR - expectedR) < 0.05,
        `cone surface at (${u},${v}): z=${pt[2].toFixed(3)}, actualR=${actualR.toFixed(4)} vs expectedR=${expectedR.toFixed(4)}`,
      );
    }
  }

  // 1c. Exact rational torus surface (NOT a sphere!) with 1 shared vertex / 2 shared seam edges
  const torusRes = meshToBrep(makeTorusMesh(20, 6, 36, 20), { distanceToleranceMM: 0.05 });
  assert.equal(torusRes.strictCheck.valid, true, `torus strictCheck: ${JSON.stringify(torusRes.strictCheck.issues)}`);
  const torusReg = torusRes.regions.find((r) => r.primitive.kind === 'torus');
  assert.ok(torusReg, `expected torus region, got ${torusRes.regions.map((r) => r.primitive.kind)}`);
  assert.equal(torusReg.surface.degreeU, 2);
  assert.equal(torusReg.surface.degreeV, 2);
  assert.ok(Math.abs(torusReg.primitive.majorRadius - 20) < 0.05);
  assert.ok(Math.abs(torusReg.primitive.minorRadius - 6) < 0.05);
  assert.equal(torusRes.brep.bodies[0].kind, 'solid', 'closed watertight torus scan must reconstruct an exact solid body (#4608)');
  assert.equal(torusRes.brep.shells[0].closed, true);
  assert.equal(torusRes.brep.faces.length, 4, 'revolved analytic torus solid has 4 non-self-wrapping faces');
  assert.equal(torusRes.brep.vertices.length, 4);
  assert.equal(torusRes.brep.edges.length, 8);
  for (const u of [0.125, 0.375, 0.625]) {
    for (const v of [0.125, 0.5, 0.875]) {
      const pt = evaluateSurface(torusReg.surface, u, v);
      const rho = Math.hypot(pt[0], pt[1]);
      const minorDist = Math.hypot(rho - 20, pt[2]);
      assert.ok(
        Math.abs(minorDist - 6) < 0.05,
        `torus surface sample off minor radius: got ${minorDist.toFixed(4)} vs 6`,
      );
    }
  }
});

test('#3699 (2): datum-plane-cut cleanly caps non-convex L-shape, hollow plate, and multi-island solids without zero-area degenerates', () => {
  // 2a. Non-convex L-shape cut at z = 5 (z in [0..10] -> kept [0..5], area = 20*8 + 8*12 = 256, vol = 1280)
  const lMesh = makeExtrudedPolygonWithHoleMesh(
    [[0, 0], [20, 0], [20, 8], [8, 8], [8, 20], [0, 20]],
    null,
    0,
    10,
    'l_bracket',
  );
  const lCut = applyConvergentMeshFeature(lMesh, {
    kind: 'datum-plane-cut',
    origin: [0, 0, 5],
    normal: [0, 0, 1],
  });
  assert.equal(lCut.watertight, true, `L-cut open edges: ${lCut.openBoundaryEdgeCount}`);
  const lVol = signedMeshVolume(lCut.mesh.positions, lCut.mesh.indices);
  assert.ok(Math.abs(lVol - 1280) < 1e-3, `L-cut volume=${lVol.toFixed(3)} expected 1280`);
  // Ray in the concave notch (14, 14) must hit 0 triangles (no cap spilling into notch!)
  assert.equal(countVerticalRayHits(lCut.mesh.positions, lCut.mesh.indices, 14, 14), 0);

  // 2b. Hollow box with through-hole cut at z = 4 (outer 20x20, hole 8x8 -> area = 336, z in [0..4] -> vol = 1344)
  const hollowMesh = makeExtrudedPolygonWithHoleMesh(
    [[-10, -10], [10, -10], [10, 10], [-10, 10]],
    [[-4, -4], [4, -4], [4, 4], [-4, 4]],
    0,
    10,
    'hollow_plate',
  );
  const hollowCut = applyConvergentMeshFeature(hollowMesh, {
    kind: 'datum-plane-cut',
    origin: [0, 0, 4],
    normal: [0, 0, 1],
  });
  assert.equal(hollowCut.watertight, true, `hollow cut open edges: ${hollowCut.openBoundaryEdgeCount}`);
  const hVol = signedMeshVolume(hollowCut.mesh.positions, hollowCut.mesh.indices);
  assert.ok(Math.abs(hVol - 1344) < 1e-3, `hollow cut volume=${hVol.toFixed(3)} expected 1344`);
  // Ray straight down center of hole (0, 0) must hit 0 triangles (cap respects inner hole!)
  assert.equal(countVerticalRayHits(hollowCut.mesh.positions, hollowCut.mesh.indices, 0, 0), 0);

  // 2c. Multi-island (two disjoint boxes) cut at z = 3 -> watertight, zero bridge triangles
  const boxA = makeBoxMesh(-20, -10, -5, 5, 0, 10, 'a');
  const boxB = makeBoxMesh(10, 20, -5, 5, 0, 10, 'b');
  const multiMesh = {
    id: 'multi_island',
    positions: [...boxA.positions, ...boxB.positions],
    indices: [...boxA.indices, ...boxB.indices.map((idx) => idx + boxA.positions.length)],
  };
  const multiCut = applyConvergentMeshFeature(multiMesh, {
    kind: 'datum-plane-cut',
    origin: [0, 0, 3],
    normal: [0, 0, 1],
  });
  assert.equal(multiCut.watertight, true);
  assert.equal(countVerticalRayHits(multiCut.mesh.positions, multiCut.mesh.indices, 0, 0), 0);
  const mVol = signedMeshVolume(multiCut.mesh.positions, multiCut.mesh.indices);
  assert.ok(Math.abs(mVol - 600) < 1e-3, `multi-island cut volume=${mVol.toFixed(3)} expected 600`);

  // 2d. Every emitted triangle across all cuts has strictly non-degenerate area > 1e-12
  for (const res of [lCut, hollowCut, multiCut]) {
    for (let i = 0; i < res.mesh.indices.length; i += 3) {
      const area = triangleArea(
        res.mesh.positions[res.mesh.indices[i]],
        res.mesh.positions[res.mesh.indices[i + 1]],
        res.mesh.positions[res.mesh.indices[i + 2]],
      );
      assert.ok(area > 1e-12, `found degenerate triangle with area=${area}`);
    }
  }
});

test('#3699 (3): cylindrical-hole and mounting-boss execute real Boolean trimming with zero ghost caps', () => {
  const plate = makeBoxMesh(-15, 15, -10, 10, -5, 5, 'plate'); // 30 x 20 x 10 = 6000 mm^3

  // 3a. Through-hole: subtract R=3 cylinder through full thickness [-5..5]
  const holeRes = applyConvergentMeshFeature(plate, {
    kind: 'cylindrical-hole',
    id: 'through_bore',
    origin: [0, 0, -5],
    axis: [0, 0, 1],
    radius: 3,
    depth: 10,
    radialSegments: 32,
  });
  assert.equal(holeRes.watertight, true, `hole open edges: ${holeRes.openBoundaryEdgeCount}`);
  const expectedHoleVol = 6000 - Math.PI * 9 * 10; // ~5717.26 mm^3
  const actualHoleVol = signedMeshVolume(holeRes.mesh.positions, holeRes.mesh.indices);
  assert.ok(
    Math.abs(actualHoleVol - expectedHoleVol) < 15,
    `hole volume=${actualHoleVol.toFixed(2)} expected ~${expectedHoleVol.toFixed(2)} (must actually subtract material!)`,
  );
  // Ray down hole axis (0, 0) must pass cleanly through with 0 hits (zero un-trimmed top/bottom ghost caps!)
  assert.equal(
    countVerticalRayHits(holeRes.mesh.positions, holeRes.mesh.indices, 0, 0),
    0,
    'through-hole must open both top and bottom faces with zero ghost caps',
  );
  assert.ok(holeRes.mesh.faceGroups.some((g) => g.source === 'analytic-feature' && g.analyticKind === 'cylinder' && g.radius === 3));

  // 3b. Mounting boss: union R=4, H=8 boss on top face z=5
  const bossRes = applyConvergentMeshFeature(plate, {
    kind: 'mounting-boss',
    id: 'top_boss',
    origin: [0, 0, 5],
    axis: [0, 0, 1],
    radius: 4,
    height: 8,
    radialSegments: 32,
  });
  assert.equal(bossRes.watertight, true, `boss open edges: ${bossRes.openBoundaryEdgeCount}`);
  const expectedBossVol = 6000 + Math.PI * 16 * 8; // ~6402.12 mm^3
  const actualBossVol = signedMeshVolume(bossRes.mesh.positions, bossRes.mesh.indices);
  assert.ok(
    Math.abs(actualBossVol - expectedBossVol) < 15,
    `boss volume=${actualBossVol.toFixed(2)} expected ~${expectedBossVol.toFixed(2)}`,
  );
  // Ray inside boss interior (off diagonal edge at 0.37, 0.29) must hit exactly 2 faces
  // (boss top z=13 and plate bottom z=-5 — zero internal ghost cap at z=5!)
  assert.equal(
    countVerticalRayHits(bossRes.mesh.positions, bossRes.mesh.indices, 0.37, 0.29),
    2,
    'unioned mounting boss must remove internal interface face at z=5 (exact 2 ray hits, not 4)',
  );
  assert.ok(bossRes.mesh.faceGroups.some((g) => g.source === 'analytic-feature' && g.analyticKind === 'cylinder' && g.radius === 4));
});

test('#3699 (4): convFitCone accurately fits concave internal countersink cones and partial (< 360 deg) cone patches', () => {
  // 4a. Concave internal countersink cone (normals point inward, radius increases with +Z from z=2 to z=12, apex at z=0)
  const countersink = makeConeMesh({
    apexZ: 0,
    z0: 2,
    z1: 12,
    halfAngleDeg: 45,
    uSegs: 36,
    vSegs: 6,
    arcDeg: 360,
    inwardNormals: true,
    id: 'concave_countersink',
  });
  const csRes = meshToBrep(countersink, { distanceToleranceMM: 0.05 });
  const csReg = csRes.regions.find((r) => r.primitive.kind === 'cone');
  assert.ok(csReg, `expected concave countersink to fit as cone, got ${csRes.regions.map((r) => r.primitive.kind)}`);
  assert.ok(Math.abs(csReg.primitive.halfAngleRad - Math.PI / 4) < 0.02, `halfAngle=${csReg.primitive.halfAngleRad}`);
  assert.ok(
    Math.hypot(csReg.primitive.apex[0], csReg.primitive.apex[1], csReg.primitive.apex[2] - 0) < 0.1,
    `countersink apex=${JSON.stringify(csReg.primitive.apex)} expected [0,0,0]`,
  );
  assert.ok(csRes.overallRmsDeviationMM < 0.05);

  // 4b. Partial 120-degree cone patch (simple normal mean would bias axis by > 40 degrees!)
  const partialCone = makeConeMesh({
    apexZ: 25,
    z0: 5,
    z1: 17,
    halfAngleDeg: 25,
    uSegs: 24,
    vSegs: 6,
    arcDeg: 120,
    inwardNormals: false,
    id: 'partial_120_cone',
  });
  const pRes = meshToBrep(partialCone, { distanceToleranceMM: 0.05 });
  const pReg = pRes.regions.find((r) => r.primitive.kind === 'cone');
  assert.ok(pReg, `expected partial 120-deg cone to fit as cone, got ${pRes.regions.map((r) => r.primitive.kind)}`);
  // Axis must align with Z within 1 degree (|axis.z| > cos(1 deg) = 0.9998)
  assert.ok(
    Math.abs(pReg.primitive.axis[2]) > 0.9998,
    `partial cone axis=${JSON.stringify(pReg.primitive.axis)} biased away from [0,0,1]`,
  );
  assert.ok(
    Math.abs(pReg.primitive.halfAngleRad - (25 * Math.PI) / 180) < 0.02,
    `partial cone halfAngleDeg=${((pReg.primitive.halfAngleRad * 180) / Math.PI).toFixed(3)} expected 25`,
  );
  assert.ok(
    Math.hypot(pReg.primitive.apex[0], pReg.primitive.apex[1], pReg.primitive.apex[2] - 25) < 0.1,
    `partial cone apex=${JSON.stringify(pReg.primitive.apex)} expected [0,0,25]`,
  );
  assert.ok(pRes.overallRmsDeviationMM < 0.05);
});
