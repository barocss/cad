import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createBoxBrep, createCylinderBrep } from '@barocss/cad/api';
import {
  OCTREE_ADAPTIVE_MESH_SCHEMA,
  OctreeMeshingError,
  attachOctreeMeshStats,
  generateOctreeAdaptiveMesh,
  selectFeaNodesOnPlane,
  solveStructuralFea3D,
  translateMoldBrep,
  type FeaMesh3D,
  type OctreeSurfaceMeshInput,
} from '../src/index.ts';

function makeClosedBoxMesh(
  min: readonly [number, number, number],
  max: readonly [number, number, number],
  invertWinding = false,
): OctreeSurfaceMeshInput {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const positions = new Float64Array([
    x0, y0, z0, // 0
    x1, y0, z0, // 1
    x1, y1, z0, // 2
    x0, y1, z0, // 3
    x0, y0, z1, // 4
    x1, y0, z1, // 5
    x1, y1, z1, // 6
    x0, y1, z1, // 7
  ]);
  const raw = [
    // -Z
    0, 2, 1, 0, 3, 2,
    // +Z
    4, 5, 6, 4, 6, 7,
    // -Y
    0, 1, 5, 0, 5, 4,
    // +Y
    3, 6, 2, 3, 7, 6,
    // -X
    0, 4, 7, 0, 7, 3,
    // +X
    1, 2, 6, 1, 6, 5,
  ];
  if (invertWinding) {
    for (let i = 0; i < raw.length; i += 3) {
      const tmp = raw[i + 1];
      raw[i + 1] = raw[i + 2];
      raw[i + 2] = tmp;
    }
  }
  return { positions, indices: new Uint32Array(raw) };
}

/**
 * Verifies strict conforming tetrahedral topology:
 * - Zero inverted or degenerate tetrahedra (every signed volume > 0)
 * - Every shared interior triangular face has count === 2 (zero hanging nodes / T-junctions)
 * - Every boundary triangular face has count === 1
 * - Zero non-finite coordinates
 */
function assertConformingPositiveTetMesh(mesh: FeaMesh3D): { interiorFaces: number; boundaryFaces: number } {
  assert.equal(mesh.elementKind, 'tet4');
  assert.ok(mesh.nodeCount >= 4);
  assert.ok(mesh.elementCount >= 1);
  for (let i = 0; i < mesh.nodes.length; i++) {
    assert.ok(Number.isFinite(mesh.nodes[i]), `node coordinate ${i} must be finite`);
  }

  const faceCounts = new Map<string, number>();
  const TET_FACES: readonly (readonly [number, number, number])[] = [
    [0, 2, 1],
    [0, 1, 3],
    [1, 2, 3],
    [2, 0, 3],
  ];

  for (let e = 0; e < mesh.elementCount; e++) {
    const i0 = mesh.elements[e * 4];
    const i1 = mesh.elements[e * 4 + 1];
    const i2 = mesh.elements[e * 4 + 2];
    const i3 = mesh.elements[e * 4 + 3];
    const x0 = mesh.nodes[i0 * 3], y0 = mesh.nodes[i0 * 3 + 1], z0 = mesh.nodes[i0 * 3 + 2];
    const ax = mesh.nodes[i1 * 3] - x0, ay = mesh.nodes[i1 * 3 + 1] - y0, az = mesh.nodes[i1 * 3 + 2] - z0;
    const bx = mesh.nodes[i2 * 3] - x0, by = mesh.nodes[i2 * 3 + 1] - y0, bz = mesh.nodes[i2 * 3 + 2] - z0;
    const cx = mesh.nodes[i3 * 3] - x0, cy = mesh.nodes[i3 * 3 + 1] - y0, cz = mesh.nodes[i3 * 3 + 2] - z0;
    const vol = (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
    assert.ok(vol > 1e-12, `tet ${e} must have strictly positive volume (got ${vol})`);

    const v = [i0, i1, i2, i3];
    for (let lf = 0; lf < 4; lf++) {
      let a = v[TET_FACES[lf][0]], b = v[TET_FACES[lf][1]], c = v[TET_FACES[lf][2]];
      if (a > b) { const t = a; a = b; b = t; }
      if (b > c) { const t = b; b = c; c = t; }
      if (a > b) { const t = a; a = b; b = t; }
      const key = `${a}:${b}:${c}`;
      faceCounts.set(key, (faceCounts.get(key) ?? 0) + 1);
    }
  }

  let interiorFaces = 0;
  let boundaryFaces = 0;
  for (const [key, count] of faceCounts) {
    assert.ok(count === 1 || count === 2, `face ${key} shared by ${count} tets (non-manifold)`);
    if (count === 2) interiorFaces++;
    else boundaryFaces++;
  }
  return { interiorFaces, boundaryFaces };
}

describe('octree-adaptive-meshing (#4865)', () => {
  it('auto-refines a curved cylindrical B-Rep with zero manual tuning, passes 2:1 balance & quality gate, and produces conforming tet4', () => {
    const cyl = createCylinderBrep(12, 40);
    const res = generateOctreeAdaptiveMesh({ brep: cyl });

    assert.equal(res.schema, OCTREE_ADAPTIVE_MESH_SCHEMA);
    assert.equal(res.status, 'ok');
    assert.equal(res.qualityGate.passed, true);
    assert.deepEqual(res.qualityGate.failures, []);

    // Curvature automatically detected & triggered local refinement
    assert.ok(res.stats.detectedFeatures.minCurvatureRadiusMM !== null);
    assert.ok(res.stats.detectedFeatures.minCurvatureRadiusMM <= 12.1);
    assert.ok(res.stats.refinementTriggers.curvatureCells > 0);
    assert.ok(res.stats.achievedMaxLevel >= 3);

    // 2:1 octree balancing strictly enforced
    assert.equal(res.stats.is2To1Balanced, true);
    assert.ok(res.stats.maxNeighborLevelDiff <= 1);
    assert.ok(Object.keys(res.stats.levelHistogram).length >= 1);

    // Conforming zero-hanging-node positive-volume tet4 mesh + closed outer boundary
    const topo = assertConformingPositiveTetMesh(res.mesh);
    assert.ok(topo.interiorFaces > 0);
    assert.equal(topo.boundaryFaces, res.stats.boundaryTriangleCount);
    assert.equal(res.surfaceQuality.boundaryEdgeCount, 0, 'extracted outer boundary must be closed watertight');

    // Quality bounds & analytical volume sanity (pi * 12^2 * 40 = 18095.57 mm^3)
    assert.equal(res.stats.qualityDistribution.invertedElementCount, 0);
    assert.ok(res.stats.qualityDistribution.skewness.max <= res.qualityGate.limits.maxSkewness);
    assert.ok(res.stats.qualityDistribution.aspectRatio.max <= res.qualityGate.limits.maxAspectRatio);
    assert.ok(res.stats.qualityDistribution.volumeChangeRatio.max <= res.qualityGate.limits.maxVolumeChangeRatio);
    assert.ok(res.stats.volumeRelativeError < 0.25, `volumeRelativeError=${res.stats.volumeRelativeError}`);
    assert.equal(res.stats.generationMetadata.boundaryLayerPrismsDeferred, true);

    // Multi-scale curved + flat assembly proves coarse interior + fine curved region in one balanced octree
    const flatBase = createBoxBrep(50, 50, 20);
    const curvedPin = translateMoldBrep(createCylinderBrep(4, 18), [25, 25, 20]);
    const multiRes = generateOctreeAdaptiveMesh({ breps: [flatBase, curvedPin] });
    assert.equal(multiRes.status, 'ok');
    assert.equal(multiRes.qualityGate.passed, true);
    assert.equal(multiRes.stats.is2To1Balanced, true);
    assert.ok(Object.keys(multiRes.stats.levelHistogram).length >= 2, 'expected multi-level adaptive hierarchy across flat base and curved pin');
    assertConformingPositiveTetMesh(multiRes.mesh);
    assert.equal(multiRes.surfaceQuality.boundaryEdgeCount, 0);
  });

  it('auto-detects and refines thin gaps between parallel walls in both solid and fluid_enclosure modes', () => {
    // Two 40x40x10 mm plates separated by a 2.5 mm narrow channel gap along Z
    const plateA = createBoxBrep(40, 40, 10);
    const plateB = translateMoldBrep(createBoxBrep(40, 40, 10), [0, 0, 12.5]);

    const solidRes = generateOctreeAdaptiveMesh({ breps: [plateA, plateB] });
    assert.equal(solidRes.status, 'ok');
    assert.equal(solidRes.qualityGate.passed, true);
    assert.equal(solidRes.stats.is2To1Balanced, true);
    assert.ok(solidRes.stats.detectedFeatures.minGapOrThicknessMM !== null);
    assert.ok(
      solidRes.stats.detectedFeatures.minGapOrThicknessMM <= 2.6,
      `expected ~2.5mm gap detected, got ${solidRes.stats.detectedFeatures.minGapOrThicknessMM}`,
    );
    assert.ok(solidRes.stats.refinementTriggers.thinGapCells > 0);
    assertConformingPositiveTetMesh(solidRes.mesh);
    assert.equal(solidRes.surfaceQuality.boundaryEdgeCount, 0);

    // Fluid enclosure mode around the same narrow-gap assembly
    const fluidRes = generateOctreeAdaptiveMesh({
      breps: [plateA, plateB],
      domainMode: 'fluid_enclosure',
      maxLevel: 4,
    });
    assert.equal(fluidRes.status, 'ok');
    assert.equal(fluidRes.qualityGate.passed, true);
    assert.equal(fluidRes.stats.is2To1Balanced, true);
    assert.equal(fluidRes.stats.generationMetadata.domainMode, 'fluid_enclosure');
    assert.ok(fluidRes.stats.refinementTriggers.thinGapCells > 0);
    assertConformingPositiveTetMesh(fluidRes.mesh);
    assert.equal(fluidRes.surfaceQuality.boundaryEdgeCount, 0);

    // High-aspect thin sheet-metal plates (100x100x1.0 mm, 100x100x1.5 mm, 100x100x0.5 mm) under zero-manual-parameter auto settings
    for (const thicknessMM of [1.5, 1.0, 0.5]) {
      const sheet = createBoxBrep(100, 100, thicknessMM);
      const sheetRes = generateOctreeAdaptiveMesh({ brep: sheet });
      assert.equal(sheetRes.status, 'ok', `thin sheet ${thicknessMM} mm must pass quality gate`);
      assert.equal(sheetRes.qualityGate.passed, true);
      assert.equal(sheetRes.stats.is2To1Balanced, true);
      assert.equal(sheetRes.stats.qualityDistribution.invertedElementCount, 0);
      assert.ok(sheetRes.stats.occupiedLeafCount >= 16, `thin sheet ${thicknessMM} mm must produce non-empty domain`);
      assert.ok(sheetRes.stats.detectedFeatures.minGapOrThicknessMM !== null);
      assert.ok(sheetRes.stats.detectedFeatures.minGapOrThicknessMM <= thicknessMM + 0.05);
      assertConformingPositiveTetMesh(sheetRes.mesh);
      assert.equal(sheetRes.surfaceQuality.boundaryEdgeCount, 0);
    }
  });

  it('normalizes CW-inverted input surfaces, handles off-origin frames, and guarantees bit-exact determinism', () => {
    const ccwBox = makeClosedBoxMesh([120, -45, 30], [160, -15, 50], false);
    const cwBox = makeClosedBoxMesh([120, -45, 30], [160, -15, 50], true);

    const resA = generateOctreeAdaptiveMesh({ surfaceMesh: ccwBox, maxLevel: 3 });
    const resB = generateOctreeAdaptiveMesh({ surfaceMesh: ccwBox, maxLevel: 3 });
    const resCw = generateOctreeAdaptiveMesh({ surfaceMesh: cwBox, maxLevel: 3 });

    // Bit-exact determinism across repeated runs
    assert.equal(resA.stats.generationMetadata.meshDigest, resB.stats.generationMetadata.meshDigest);
    assert.equal(
      resA.stats.generationMetadata.deterministicConfigHash,
      resB.stats.generationMetadata.deterministicConfigHash,
    );
    assert.deepEqual(resA.mesh.nodes, resB.mesh.nodes);
    assert.deepEqual(resA.mesh.elements, resB.mesh.elements);
    assert.deepEqual(resA.stats.levelHistogram, resB.stats.levelHistogram);

    // CW-inverted surface produces identical normalized volume and positive-volume mesh
    assert.equal(resCw.stats.generationMetadata.inputWindingNormalized, true);
    assert.equal(resCw.status, 'ok');
    assert.equal(resCw.stats.generationMetadata.meshDigest, resA.stats.generationMetadata.meshDigest);
    assertConformingPositiveTetMesh(resCw.mesh);

    // Half-cell straddling split-face vertices ((k + 0.5) * 1e-5 +/- 1e-9) weld cleanly into watertight manifold
    const tol = 1e-5;
    const base = 100.5 * tol; // sits directly on half-cell boundary
    const splitPos: number[] = [];
    const splitIdx: number[] = [];
    const faces = [
      [[0, 0, 0], [0, 10, 0], [10, 10, 0], [10, 0, 0]],
      [[0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]],
      [[0, 0, 0], [10, 0, 0], [10, 0, 10], [0, 0, 10]],
      [[0, 10, 0], [0, 10, 10], [10, 10, 10], [10, 10, 0]],
      [[0, 0, 0], [0, 0, 10], [0, 10, 10], [0, 10, 0]],
      [[10, 0, 0], [10, 10, 0], [10, 10, 10], [10, 0, 10]],
    ];
    for (let f = 0; f < faces.length; f++) {
      const eps = (f % 2 === 0 ? 1 : -1) * 1e-9;
      const vBase = splitPos.length / 3;
      for (const p of faces[f]) {
        splitPos.push(base + p[0] + eps, base + p[1] + eps, base + p[2] + eps);
      }
      splitIdx.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
    }
    const straddleRes = generateOctreeAdaptiveMesh({
      surfaceMesh: { positions: new Float64Array(splitPos), indices: new Uint32Array(splitIdx) },
      maxLevel: 3,
    });
    assert.equal(straddleRes.status, 'ok');
    assert.equal(straddleRes.inputSurfaceQuality.boundaryEdgeCount, 0);
    assert.equal(straddleRes.surfaceQuality.boundaryEdgeCount, 0);
    assertConformingPositiveTetMesh(straddleRes.mesh);

    // Non-convex U-channel (bounding-box centroid sits strictly OUTSIDE the solid in the open slot)
    const wallL = createBoxBrep(8, 30, 24);
    const wallR = translateMoldBrep(createBoxBrep(8, 30, 24), [12, 0, 0]);
    const web = translateMoldBrep(createBoxBrep(20, 30, 6), [0, 0, -6]);
    const uRes = generateOctreeAdaptiveMesh({ breps: [wallL, wallR, web] });
    assert.equal(uRes.status, 'ok');
    assert.equal(uRes.qualityGate.passed, true);
    assert.equal(uRes.stats.is2To1Balanced, true);
    assert.ok(uRes.stats.detectedFeatures.minGapOrThicknessMM !== null && uRes.stats.detectedFeatures.minGapOrThicknessMM <= 4.1);
    assertConformingPositiveTetMesh(uRes.mesh);
    assert.equal(uRes.surfaceQuality.boundaryEdgeCount, 0);
  });

  it('executes quality-gate remediation and returns structured failure details when limits cannot be met', () => {
    const box = createBoxBrep(30, 20, 15);

    // Trigger remediation & structured failure with impossible equilateral limits
    const failed = generateOctreeAdaptiveMesh({
      brep: box,
      maxLevel: 3,
      qualityLimits: {
        maxSkewness: 0.05,
        maxAspectRatio: 1.05,
        maxVolumeChangeRatio: 1.01,
      },
      maxQualityPasses: 2,
    });
    assert.equal(failed.status, 'quality_gate_failed');
    assert.equal(failed.qualityGate.passed, false);
    assert.ok(failed.qualityGate.remediationPassesRun >= 1);
    assert.ok(failed.qualityGate.remediationHistory.length >= 1);
    assert.ok(failed.qualityGate.failures.some((f) => f.metric === 'skewness'));
    assert.ok(failed.qualityGate.failures.some((f) => f.metric === 'aspectRatio'));
    assert.equal(failed.stats.qualityDistribution.invertedElementCount, 0);

    // Optional throwOnQualityFailure throws typed OctreeMeshingError
    assert.throws(
      () => generateOctreeAdaptiveMesh({
        brep: box,
        maxLevel: 2,
        qualityLimits: { maxSkewness: 0.05 },
        throwOnQualityFailure: true,
      }),
      (err: unknown) => err instanceof OctreeMeshingError && err.code === 'QUALITY_GATE_FAILED',
    );
  });

  it('integrates directly with solveStructuralFea3D and records reproducible mesh stats alongside analysis results', () => {
    const beam = createBoxBrep(40, 10, 10);
    const adaptive = generateOctreeAdaptiveMesh({ brep: beam, minLevel: 2, maxLevel: 3 });
    assert.equal(adaptive.status, 'ok');
    assertConformingPositiveTetMesh(adaptive.mesh);

    const [bMin, bMax] = adaptive.stats.boundsMM;
    const minX = Math.min(...Array.from({ length: adaptive.mesh.nodeCount }, (_, i) => adaptive.mesh.nodes[i * 3]));
    const maxX = Math.max(...Array.from({ length: adaptive.mesh.nodeCount }, (_, i) => adaptive.mesh.nodes[i * 3]));
    const fixedNodes = selectFeaNodesOnPlane(adaptive.mesh, [minX, bMin[1], bMin[2]], [-1, 0, 0], 1e-3);
    const loadNodes = selectFeaNodesOnPlane(adaptive.mesh, [maxX, bMax[1], bMax[2]], [1, 0, 0], 1e-3);
    assert.ok(fixedNodes.length >= 3);
    assert.ok(loadNodes.length >= 1);

    const fea = solveStructuralFea3D({
      mesh: adaptive.mesh,
      material: 'aluminum-6061',
      constraints: fixedNodes.map((nodeIndex) => ({ nodeIndex })),
      loads: loadNodes.map((nodeIndex) => ({ nodeIndex, forceN: [0, 0, -100 / loadNodes.length] })),
    });

    assert.equal(fea.converged, true);
    assert.ok(fea.maxDisplacementMM > 0);
    assert.ok(Math.abs(fea.totalReactionForceN[2] - 100) < 1e-2);

    const record = attachOctreeMeshStats(fea, adaptive);
    assert.equal(record.meshStats.elementCount, adaptive.mesh.elementCount);
    assert.equal(record.meshStats.generationMetadata.meshDigest, adaptive.stats.generationMetadata.meshDigest);
    assert.equal(record.qualityGate.passed, true);
  });

  it('fails closed on missing, non-finite, open, degenerate, or misconfigured inputs', () => {
    assert.throws(
      () => generateOctreeAdaptiveMesh({}),
      (err: unknown) => err instanceof OctreeMeshingError && err.code === 'INVALID_GEOMETRY',
    );

    // Non-finite vertex
    const nanBox = makeClosedBoxMesh([0, 0, 0], [10, 10, 10]);
    (nanBox.positions as Float64Array)[0] = Number.NaN;
    assert.throws(
      () => generateOctreeAdaptiveMesh({ surfaceMesh: nanBox }),
      (err: unknown) => err instanceof OctreeMeshingError && err.code === 'NON_FINITE_GEOMETRY',
    );

    // Open (non-watertight) surface mesh (missing one triangle)
    const openBox = makeClosedBoxMesh([0, 0, 0], [10, 10, 10]);
    assert.throws(
      () => generateOctreeAdaptiveMesh({
        surfaceMesh: { positions: openBox.positions, indices: (openBox.indices as Uint32Array).slice(0, 33) },
      }),
      (err: unknown) => err instanceof OctreeMeshingError && err.code === 'NON_WATERTIGHT_SURFACE',
    );

    // Degenerate zero-thickness slab
    const flatBox = makeClosedBoxMesh([0, 0, 0], [10, 10, 0]);
    assert.throws(
      () => generateOctreeAdaptiveMesh({ surfaceMesh: flatBox }),
      (err: unknown) => err instanceof OctreeMeshingError && err.code === 'DEGENERATE_GEOMETRY',
    );

    // Invalid config bounds
    const validBox = makeClosedBoxMesh([0, 0, 0], [10, 10, 10]);
    assert.throws(
      () => generateOctreeAdaptiveMesh({ surfaceMesh: validBox, minLevel: 4, maxLevel: 2 }),
      (err: unknown) => err instanceof OctreeMeshingError && err.code === 'INVALID_CONFIG',
    );
    assert.throws(
      () => generateOctreeAdaptiveMesh({ surfaceMesh: validBox, qualityLimits: { maxSkewness: 1.5 } }),
      (err: unknown) => err instanceof OctreeMeshingError && err.code === 'INVALID_CONFIG',
    );
    assert.throws(
      () => generateOctreeAdaptiveMesh({ surfaceMesh: validBox, qualityLimits: { maxAspectRatio: 0.5 } }),
      (err: unknown) => err instanceof OctreeMeshingError && err.code === 'INVALID_CONFIG',
    );
    assert.throws(
      () => generateOctreeAdaptiveMesh({ surfaceMesh: validBox, maxCells: 2 }),
      (err: unknown) => err instanceof OctreeMeshingError && err.code === 'INVALID_CONFIG',
    );
  });
});
