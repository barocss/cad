// #3687: SubD ↔ NURBS Bridge correctness & algorithmic complexity regression tests
// 1. applySubdSculptBrush symmetric half-space deduplication & O(V + E)
// 2. enforceSubdCageSymmetry 1:1 matching & 27-neighbor spatial hash
// 3. nurbsSurfaceToSubdCage pole welding (sphere & cone, u-poles & v-poles)
// 4. DeRose–Kass–Truong semi-sharp crease vertex weight & remaining crease promotion
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  subdivideSemiSharpCage,
  subdToNurbsBridge,
  nurbsSurfaceToSubdCage,
  enforceSubdCageSymmetry,
  applySubdSculptBrush,
  checkBrep,
  evaluateSurface,
  evaluateCadPart,
  SubdError,
  kernelDiagnosticOf,
} from '../dist/index.js';

function makeSymmetricGridCage(halfX = 6, halfZ = 4, step = 1) {
  const xs = [];
  for (let x = -halfX; x <= halfX; x += step) xs.push(x);
  const zs = [];
  for (let z = -halfZ; z <= halfZ; z += step) zs.push(z);
  const positions = [];
  const nx = xs.length;
  const nz = zs.length;
  for (let ix = 0; ix < nx; ix++) {
    for (let iz = 0; iz < nz; iz++) {
      positions.push(xs[ix], 0, zs[iz]);
    }
  }
  const vid = (ix, iz) => ix * nz + iz;
  const faces = [];
  for (let ix = 0; ix < nx - 1; ix++) {
    for (let iz = 0; iz < nz - 1; iz++) {
      faces.push([vid(ix, iz), vid(ix + 1, iz), vid(ix + 1, iz + 1), vid(ix, iz + 1)]);
    }
  }
  return { positions, faces, xs, zs, vid };
}

function makeCubeCage(size = 20) {
  const h = size / 2;
  const positions = [
    -h, -h, -h,  h, -h, -h,  h,  h, -h, -h,  h, -h,
    -h, -h,  h,  h, -h,  h,  h,  h,  h, -h,  h,  h,
  ];
  const faces = [
    [0, 3, 2, 1], // -Z
    [4, 5, 6, 7], // +Z
    [0, 1, 5, 4], // -Y
    [2, 3, 7, 6], // +Y
    [0, 4, 7, 3], // -X
    [1, 2, 6, 5], // +X
  ];
  return { positions, faces };
}

function makeLinearSurface(id, grid) {
  const nU = grid.length;
  const nV = grid[0].length;
  const knots = (n) => [0, 0, ...Array.from({ length: n - 2 }, (_, i) => (i + 1) / (n - 1)), 1, 1];
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: knots(nU),
    knotsV: knots(nV),
    controlPoints: grid,
    weights: Array.from({ length: nU }, () => new Array(nV).fill(1)),
  };
}

function makeSphereSurface(id, radius = 12, nU = 12, nV = 6, swapUV = false) {
  const grid = swapUV
    ? Array.from({ length: nV + 1 }, (_, j) => {
        const phi = -Math.PI / 2 + (Math.PI * j) / nV;
        return Array.from({ length: nU + 1 }, (_, i) => {
          const theta = (2 * Math.PI * i) / nU;
          return [
            radius * Math.cos(phi) * Math.cos(theta),
            radius * Math.cos(phi) * Math.sin(theta),
            radius * Math.sin(phi),
          ];
        });
      })
    : Array.from({ length: nU + 1 }, (_, i) => {
        const theta = (2 * Math.PI * i) / nU;
        return Array.from({ length: nV + 1 }, (_, j) => {
          const phi = -Math.PI / 2 + (Math.PI * j) / nV;
          return [
            radius * Math.cos(phi) * Math.cos(theta),
            radius * Math.cos(phi) * Math.sin(theta),
            radius * Math.sin(phi),
          ];
        });
      });
  return makeLinearSurface(id, grid);
}

function makeConeSurface(id, radius = 10, height = 20, nU = 12, nV = 4) {
  const grid = Array.from({ length: nU + 1 }, (_, i) => {
    const theta = (2 * Math.PI * i) / nU;
    return Array.from({ length: nV + 1 }, (_, j) => {
      const t = j / nV; // t = 0 base, t = 1 apex
      const r = radius * (1 - t);
      return [r * Math.cos(theta), r * Math.sin(theta), height * t];
    });
  });
  return makeLinearSurface(id, grid);
}

test('#3687 (1): applySubdSculptBrush symmetry eliminates 2x seam/overlap double-accumulation for grab, inflate, and crease', () => {
  const { positions, faces, xs, zs, vid } = makeSymmetricGridCage(6, 4, 1);
  const cage = { positions, faces };
  const xIdx = (x) => xs.indexOf(x);
  const zIdx = (z) => zs.indexOf(z);

  // Brush centered at +2 with radius 5 overlaps the symmetry plane X=0 and reaches into -X
  const grabbed = applySubdSculptBrush(cage, {
    mode: 'grab',
    center: [2, 0, 0],
    radiusMM: 5,
    strength: 1,
    delta: [0, 10, 0],
    symmetry: { axis: 'x', offsetMM: 0 },
  });

  // Seam vertex (0, 0, 0): d = 2, w = (1 - (2/5)^2)^2 = 0.7056 -> exact y = 7.056 (NOT 14.112!)
  const seamV = vid(xIdx(0), zIdx(0));
  const expectedSeamY = 10 * (1 - (2 / 5) ** 2) ** 2;
  assert.ok(Math.abs(grabbed.cage.positions[3 * seamV]) < 1e-12, 'seam vertex must remain pinned at X=0');
  assert.ok(
    Math.abs(grabbed.cage.positions[3 * seamV + 1] - expectedSeamY) < 1e-9,
    `seam Y=${grabbed.cage.positions[3 * seamV + 1]} expected ${expectedSeamY} (no 2x ridge spike)`,
  );
  assert.ok(grabbed.cage.positions[3 * seamV + 1] <= 10 + 1e-12);

  // Overlap vertices (+1, 0, 0) and (-1, 0, 0): d = 1 from their half-space center -> exact y = 9.216
  const pos1 = vid(xIdx(1), zIdx(0));
  const neg1 = vid(xIdx(-1), zIdx(0));
  const expectedOverlapY = 10 * (1 - (1 / 5) ** 2) ** 2;
  assert.ok(Math.abs(grabbed.cage.positions[3 * pos1 + 1] - expectedOverlapY) < 1e-9);
  assert.ok(Math.abs(grabbed.cage.positions[3 * neg1 + 1] - expectedOverlapY) < 1e-9);

  // Affected and mirrored vertex lists must be strictly disjoint
  const affSet = new Set(grabbed.affectedVertexIndices);
  for (const m of grabbed.mirroredVertexIndices) {
    assert.equal(affSet.has(m), false, `vertex ${m} appeared in both affected and mirrored lists`);
  }

  // Clicking on the -X side must produce identical mirror-symmetric displacements
  const grabbedNeg = applySubdSculptBrush(cage, {
    mode: 'grab',
    center: [-2, 0, 0],
    radiusMM: 5,
    strength: 1,
    delta: [0, 10, 0],
    symmetry: { axis: 'x', offsetMM: 0 },
  });
  assert.ok(Math.abs(grabbedNeg.cage.positions[3 * seamV + 1] - expectedSeamY) < 1e-9);
  assert.ok(Math.abs(grabbedNeg.cage.positions[3 * pos1 + 1] - expectedOverlapY) < 1e-9);
  assert.ok(Math.abs(grabbedNeg.cage.positions[3 * neg1 + 1] - expectedOverlapY) < 1e-9);

  // Inflate brush across seam must also stay strictly <= single-stroke max displacement
  const inflated = applySubdSculptBrush(cage, {
    mode: 'inflate',
    center: [2, 0, 0],
    radiusMM: 5,
    strength: 1,
    symmetry: { axis: 'x', offsetMM: 0 },
  });
  assert.ok(inflated.maxDisplacementMM <= 5 * 0.25 + 1e-9);
  assert.ok(
    Math.abs(inflated.cage.positions[3 * pos1 + 1] - inflated.cage.positions[3 * neg1 + 1]) < 1e-9,
  );

  // Crease brush across seam must not double-accumulate sharpness on seam or overlap edges
  const creased = applySubdSculptBrush(cage, {
    mode: 'crease',
    center: [2, 0, 0],
    radiusMM: 5,
    strength: 1,
    creaseSharpness: 2,
    symmetry: { axis: 'x', offsetMM: 0 },
  });
  const ek = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  const cMap = new Map((creased.cage.weightedCreases ?? []).map(c => [ek(c.edge[0], c.edge[1]), c.sharpness]));
  const seamEdgeKey = ek(vid(xIdx(0), zIdx(0)), vid(xIdx(0), zIdx(1)));
  const seamMidDist = Math.hypot(0 - 2, 0, 0.5 - 0);
  const expectedSeamSharp = 2 * (1 - (seamMidDist / 5) ** 2) ** 2;
  assert.ok(
    Math.abs((cMap.get(seamEdgeKey) ?? 0) - expectedSeamSharp) < 1e-9,
    `seam crease sharpness=${cMap.get(seamEdgeKey)} expected ${expectedSeamSharp}`,
  );
  const posOverlapKey = ek(vid(xIdx(1), zIdx(0)), vid(xIdx(1), zIdx(1)));
  const negOverlapKey = ek(vid(xIdx(-1), zIdx(0)), vid(xIdx(-1), zIdx(1)));
  const overlapMidDist = Math.hypot(1 - 2, 0, 0.5 - 0);
  const expectedOverlapSharp = 2 * (1 - (overlapMidDist / 5) ** 2) ** 2;
  assert.ok(Math.abs((cMap.get(posOverlapKey) ?? 0) - expectedOverlapSharp) < 1e-9);
  assert.ok(Math.abs((cMap.get(negOverlapKey) ?? 0) - expectedOverlapSharp) < 1e-9);
});

test('#3687 (2): enforceSubdCageSymmetry enforces strict 1:1 matching with O(V) 27-neighbor spatial hash', () => {
  // Case A: Two close +X vertices (0.3mm apart < mirrorTol 0.5mm) competing for a single -X vertex
  const singleNegCage = {
    positions: [
      1.0, 0, 0,   // v0 (+X)
      1.3, 0, 0,   // v1 (+X, closer to mirror of v2)
      -1.25, 0, 0, // v2 (-X)
    ],
    faces: [[0, 1, 2]],
  };
  const resA = enforceSubdCageSymmetry(singleNegCage, {
    axis: 'x',
    offsetMM: 0,
    mirrorToleranceMM: 0.5,
  });
  assert.equal(resA.pairedVertices, 1, 'only one +X vertex may claim the single -X vertex');
  // v1 (1.3) is 0.05mm from mirror of v2 (-1.25), closer than v0 (1.0, 0.25mm away)
  assert.ok(Math.abs(resA.cage.positions[2 * 3] - (-1.3)) < 1e-9);

  // Case B: Two close +X vertices (0.3mm apart) with two corresponding -X vertices -> strict bijection
  const densePairCage = {
    positions: [
      1.0, 0, 0,   // v0 (+X)
      1.3, 0, 0,   // v1 (+X)
      -1.02, 0, 0, // v2 (-X, corresponds to v0)
      -1.29, 0, 0, // v3 (-X, corresponds to v1)
    ],
    faces: [[0, 1, 3, 2]],
  };
  const resB = enforceSubdCageSymmetry(densePairCage, {
    axis: 'x',
    offsetMM: 0,
    mirrorToleranceMM: 0.5,
  });
  assert.equal(resB.pairedVertices, 2);
  assert.ok(Math.abs(resB.cage.positions[2 * 3] - (-1.0)) < 1e-9);
  assert.ok(Math.abs(resB.cage.positions[3 * 3] - (-1.3)) < 1e-9);

  // Case C: Large symmetric grid (~2,601 vertices) stays fast with spatial hash
  const large = makeSymmetricGridCage(25, 25, 1);
  const t0 = performance.now();
  const resC = enforceSubdCageSymmetry(
    { positions: large.positions, faces: large.faces },
    { axis: 'x', offsetMM: 0, mirrorToleranceMM: 0.4 },
  );
  const elapsedMs = performance.now() - t0;
  assert.equal(resC.snappedVertices, 51);
  assert.equal(resC.pairedVertices, 25 * 51);
  assert.ok(elapsedMs < 250, `spatial-hashed enforceSubdCageSymmetry took ${elapsedMs.toFixed(1)}ms`);
});

test('#3687 (3): nurbsSurfaceToSubdCage welds collapsed poles into valid triangle fans (sphere & cone)', () => {
  // Sphere with collapsed south (v=0) and north (v=1) poles
  const sphere = makeSphereSurface('sphere_uv', 12, 12, 6, false);
  const sConv = nurbsSurfaceToSubdCage(sphere, { spansU: 12, spansV: 6, fitLimitSurface: true });
  assert.equal(sConv.closedU, true);
  assert.equal(sConv.closedV, false);
  assert.equal(sConv.validation.valid, true, `sphere cage invalid: ${JSON.stringify(sConv.validation)}`);
  assert.equal(sConv.validation.boundaryEdges.length, 0, 'welded sphere cage must be closed & watertight');
  assert.equal(sConv.validation.unused.length, 0);
  // 2 pole vertices + 12 * 5 interior ring vertices = 62 vertices (not 12 * 7 = 84)
  assert.equal(sConv.cage.positions.length / 3, 2 + 12 * 5);

  const triFaces = sConv.cage.faces.filter(f => f.length === 3);
  const quadFaces = sConv.cage.faces.filter(f => f.length === 4);
  assert.equal(triFaces.length, 24, 'expected 12 south-pole + 12 north-pole triangles');
  assert.equal(quadFaces.length, 48, 'expected 12 * 4 equatorial quads');

  // Verify zero degenerate 0-length edges
  for (const face of sConv.cage.faces) {
    for (let k = 0; k < face.length; k++) {
      const a = face[k];
      const b = face[(k + 1) % face.length];
      const d = Math.hypot(
        sConv.cage.positions[3 * a] - sConv.cage.positions[3 * b],
        sConv.cage.positions[3 * a + 1] - sConv.cage.positions[3 * b + 1],
        sConv.cage.positions[3 * a + 2] - sConv.cage.positions[3 * b + 2],
      );
      assert.ok(d > 1e-3, `found degenerate near-zero edge length ${d}`);
    }
  }

  // Round-trip welded sphere cage back to NURBS B-Rep
  const rt = subdToNurbsBridge(sConv.cage, { id: 'sphere_rt' });
  const check = checkBrep(rt.brep);
  assert.equal(check.valid, true, `sphere round-trip checkBrep failed: ${JSON.stringify(check.issues)}`);

  // Cone with single collapsed apex at v=1 and open base rim at v=0
  const cone = makeConeSurface('cone_uv', 10, 20, 12, 4);
  const cConv = nurbsSurfaceToSubdCage(cone, { spansU: 12, spansV: 4, fitLimitSurface: true });
  assert.equal(cConv.validation.valid, true, `cone cage invalid: ${JSON.stringify(cConv.validation)}`);
  assert.equal(cConv.cage.positions.length / 3, 1 + 12 * 4);
  assert.equal(cConv.validation.boundaryEdges.length, 12, 'only base rim has boundary edges');
  assert.equal(cConv.cage.faces.filter(f => f.length === 3).length, 12);

  // Reverse-parameterized sphere (poles at u=0 and u=1, periodic in V)
  const sphereVU = makeSphereSurface('sphere_vu', 12, 12, 6, true);
  const vuConv = nurbsSurfaceToSubdCage(sphereVU, { spansU: 6, spansV: 12, fitLimitSurface: true });
  assert.equal(vuConv.closedU, false);
  assert.equal(vuConv.closedV, true);
  assert.equal(vuConv.validation.valid, true);
  assert.equal(vuConv.validation.boundaryEdges.length, 0);
  assert.equal(vuConv.cage.positions.length / 3, 2 + 12 * 5);
});

test('#3687 (4): DeRose–Kass–Truong sAvg averages before clamping and subdToNurbsBridge preserves remaining creases >= 1', () => {
  // 4a. Vertex with two incident semi-sharp edges (1.5 and 0.5):
  // sAvg = min(1, 0.5 * (1.5 + 0.5)) = 1.0 -> exact crease vertex position (p1 + 6*pv + p2)/8
  const base = makeCubeCage(20);
  const twoEdgeCage = {
    ...base,
    weightedCreases: [
      { edge: [4, 5], sharpness: 1.5 },
      { edge: [4, 7], sharpness: 0.5 },
    ],
  };
  const stepTwo = subdivideSemiSharpCage(twoEdgeCage);
  const p4 = [-10, -10, 10];
  const p5 = [10, -10, 10];
  const p7 = [-10, 10, 10];
  const expectedCreaseV4 = [
    (p5[0] + 6 * p4[0] + p7[0]) / 8,
    (p5[1] + 6 * p4[1] + p7[1]) / 8,
    (p5[2] + 6 * p4[2] + p7[2]) / 8,
  ];
  assert.ok(
    Math.hypot(
      stepTwo.cage.positions[4 * 3] - expectedCreaseV4[0],
      stepTwo.cage.positions[4 * 3 + 1] - expectedCreaseV4[1],
      stepTwo.cage.positions[4 * 3 + 2] - expectedCreaseV4[2],
    ) < 1e-12,
    'vertex with sharpness 1.5 & 0.5 must use exact crease rule (sAvg = 1.0)',
  );

  // 4b. Corner vertex with 3 incident sharp edges (2.0, 0.5, 0.5):
  // sAvg = min(1, (2.0 + 0.5 + 0.5) / 3) = 1.0 -> vertex stays pinned at p4
  const threeEdgeCage = {
    ...base,
    weightedCreases: [
      { edge: [4, 5], sharpness: 2.0 },
      { edge: [4, 7], sharpness: 0.5 },
      { edge: [4, 0], sharpness: 0.5 },
    ],
  };
  const stepThree = subdivideSemiSharpCage(threeEdgeCage);
  assert.ok(
    Math.hypot(
      stepThree.cage.positions[4 * 3] - p4[0],
      stepThree.cage.positions[4 * 3 + 1] - p4[1],
      stepThree.cage.positions[4 * 3 + 2] - p4[2],
    ) < 1e-12,
    'corner vertex with 3 edges averaging >= 1.0 must stay pinned',
  );

  // 4c. High finite crease (sharpness 5.0 > default maxSemiSharpSteps 3) must be promoted to finalCreases
  const highSharpCage = {
    ...base,
    weightedCreases: [
      { edge: [4, 5], sharpness: 5.0 },
      { edge: [5, 6], sharpness: 5.0 },
      { edge: [6, 7], sharpness: 5.0 },
      { edge: [7, 4], sharpness: 5.0 },
    ],
  };
  const bridged = subdToNurbsBridge(highSharpCage, { id: 'high_sharp_cube' });
  assert.equal(bridged.semiSharpSteps, 3);
  assert.equal(
    bridged.resolvedCage.creases?.length ?? 0,
    4 * 8,
    'remaining finite creases (sharpness 5 - 3 = 2 >= 1) must be promoted into resolvedCage.creases',
  );
  const check = checkBrep(bridged.brep);
  assert.equal(check.valid, true, `high-sharpness B-Rep check failed: ${JSON.stringify(check.issues)}`);

  let maxZ = -Infinity;
  for (const face of bridged.brep.faces) {
    for (const u of [0, 0.5, 1]) {
      for (const v of [0, 0.5, 1]) {
        const pt = evaluateSurface(face.surface, u, v);
        if (pt[2] > maxZ) maxZ = pt[2];
      }
    }
  }
  assert.ok(maxZ > 9.9, `promoted crease top rim should stay crisp near z=10, got maxZ=${maxZ.toFixed(4)}`);
});

test('#5285: self-intersecting SubD shell (top vertex piercing Z=0 floor to Z=-30mm) reports SELF_INTERSECTING_SUBD_SHELL warning and refuses in strict mode', () => {
  // Build a 30 x 20 x 16 mm closed SubD box with 3x3 quads per face (54 quads), floor at Z=0, top at Z=16
  const nx = 3, ny = 3, nz = 3;
  const W = 30, D = 20, H = 16;
  const vertIndex = new Map();
  const positions = [];
  const getV = (ix, iy, iz) => {
    const k = `${ix},${iy},${iz}`;
    if (vertIndex.has(k)) return vertIndex.get(k);
    const id = positions.length / 3;
    positions.push((ix / nx) * W, (iy / ny) * D, (iz / nz) * H);
    vertIndex.set(k, id);
    return id;
  };
  const faces = [];
  // Bottom (iz = 0, normal -Z) and Top (iz = nz, normal +Z)
  for (let ix = 0; ix < nx; ix++) for (let iy = 0; iy < ny; iy++) {
    faces.push([getV(ix, iy, 0), getV(ix, iy + 1, 0), getV(ix + 1, iy + 1, 0), getV(ix + 1, iy, 0)]);
    faces.push([getV(ix, iy, nz), getV(ix + 1, iy, nz), getV(ix + 1, iy + 1, nz), getV(ix, iy + 1, nz)]);
  }
  // Front (iy = 0, normal -Y) and Back (iy = ny, normal +Y)
  for (let ix = 0; ix < nx; ix++) for (let iz = 0; iz < nz; iz++) {
    faces.push([getV(ix, 0, iz), getV(ix + 1, 0, iz), getV(ix + 1, 0, iz + 1), getV(ix, 0, iz + 1)]);
    faces.push([getV(ix, ny, iz), getV(ix, ny, iz + 1), getV(ix + 1, ny, iz + 1), getV(ix + 1, ny, iz)]);
  }
  // Left (ix = 0, normal -X) and Right (ix = nx, normal +X)
  for (let iy = 0; iy < ny; iy++) for (let iz = 0; iz < nz; iz++) {
    faces.push([getV(0, iy, iz), getV(0, iy, iz + 1), getV(0, iy + 1, iz + 1), getV(0, iy + 1, iz)]);
    faces.push([getV(nx, iy, iz), getV(nx, iy + 1, iz), getV(nx, iy + 1, iz + 1), getV(nx, iy, iz + 1)]);
  }
  assert.equal(faces.length, 54);

  // 1. Clean SubD box has 0 self-intersections and 0 warnings
  const cleanRes = subdToNurbsBridge({ positions: Float64Array.from(positions), faces }, { id: 'subd_clean_5285' });
  assert.equal(cleanRes.selfIntersections, 0);
  assert.equal(cleanRes.warnings.length, 0);
  assert.equal(cleanRes.summary.selfIntersections, 0);
  assert.equal(checkBrep(cleanRes.brep, { strict: true }).valid, true);

  // 2. Pull top interior vertex (ix=1, iy=1, iz=3) down by -46 mm to Z = -30 mm (piercing Z=0 floor)
  const piercedPositions = Float64Array.from(positions);
  const topV = getV(1, 1, nz);
  piercedPositions[3 * topV + 2] = -30;
  const piercedCage = { positions: piercedPositions, faces };

  // Default mode: reports structured SELF_INTERSECTING_SUBD_SHELL warning on bridge & summary
  const warnRes = subdToNurbsBridge(piercedCage, { id: 'subd_pierced_warn' });
  assert.ok(warnRes.selfIntersections > 0, `expected self-intersections > 0, got ${warnRes.selfIntersections}`);
  assert.equal(warnRes.warnings.length, 1);
  assert.equal(warnRes.warnings[0].code, 'SELF_INTERSECTING_SUBD_SHELL');
  assert.ok(warnRes.warnings[0].locations.length > 0);
  assert.equal(warnRes.summary.selfIntersections, warnRes.selfIntersections);
  assert.equal(warnRes.summary.warnings[0].code, 'SELF_INTERSECTING_SUBD_SHELL');

  // Strict mode: refuses with SubdError + SELF_INTERSECTING_SUBD_SHELL diagnostic
  assert.throws(
    () => subdToNurbsBridge(piercedCage, { id: 'subd_pierced_strict', rejectSelfIntersection: true }),
    err => err instanceof SubdError && err.code === 'GEOMETRY' && kernelDiagnosticOf(err)?.diagnosticCode === 'SELF_INTERSECTING_SUBD_SHELL',
  );

  // evaluateCadPart kind='subd' also surfaces warning in summary and refuses when rejectSelfIntersection=true
  const partWarn = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [{ id: 'sd', kind: 'subd', cage: { positions: Array.from(piercedPositions), faces } }],
  });
  assert.ok(partWarn.outputs[0].subd.selfIntersections > 0);
  assert.equal(partWarn.outputs[0].subd.warnings[0].code, 'SELF_INTERSECTING_SUBD_SHELL');

  assert.throws(
    () => evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [{ id: 'sd', kind: 'subd', cage: { positions: Array.from(piercedPositions), faces }, rejectSelfIntersection: true }],
    }),
    err => kernelDiagnosticOf(err)?.diagnosticCode === 'SELF_INTERSECTING_SUBD_SHELL',
  );
});
