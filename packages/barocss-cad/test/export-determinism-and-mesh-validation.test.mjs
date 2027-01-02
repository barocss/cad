import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  DETERMINISTIC_STEP_TIMESTAMP,
  DEFAULT_MESH_EXPORT_VALIDATION_POLICY,
  EXPORT_DETERMINISM_CONTRACTS,
  computeExportSha256,
  buildExportDeterminismReport,
  encodeBinaryStl,
  encodeAsciiStl,
  exportStep,
  exportStepAssembly,
  exportStl,
  emptyCadPart,
  evaluateCadPart,
  validateBinaryStlMesh,
  validateExportMesh,
  validateGlbMesh,
  STEP_IDENTITY_PLACEMENT,
} from '../dist/index.js';
import { part as buildPart } from '../dist/api/index.js';

function nodeSha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

/** Unit cube [0, size]^3 with 8 vertices and 12 outward-wound triangles. */
function makeUnitCubeMesh(size = 10) {
  const s = size;
  const positions = new Float64Array([
    0, 0, 0, // 0
    s, 0, 0, // 1
    s, s, 0, // 2
    0, s, 0, // 3
    0, 0, s, // 4
    s, 0, s, // 5
    s, s, s, // 6
    0, s, s, // 7
  ]);
  // Outward CCW triangles on all 6 faces
  const indices = new Uint32Array([
    // -Z (bottom)
    0, 2, 1, 0, 3, 2,
    // +Z (top)
    4, 5, 6, 4, 6, 7,
    // -Y (front)
    0, 1, 5, 0, 5, 4,
    // +Y (back)
    3, 7, 6, 3, 6, 2,
    // -X (left)
    0, 4, 7, 0, 7, 3,
    // +X (right)
    1, 2, 6, 1, 6, 5,
  ]);
  return { positions, indices };
}

test('computeExportSha256 matches Node crypto SHA-256 on strings and binary buffers', () => {
  const samples = [
    '',
    'ISO-10303-21;\nHEADER;\nENDSEC;\n',
    new Uint8Array([0, 1, 2, 3, 255, 128, 64, 32]),
    new Uint8Array(1024).map((_, i) => (i * 31) & 0xff),
  ];
  for (const sample of samples) {
    assert.equal(computeExportSha256(sample), nodeSha256(sample));
  }
});

test('export determinism contract: STEP, STEP assembly, and STL are byte-identical across repeated runs', () => {
  const model = buildPart('bracket')
    .box({ w: 40, d: 30, h: 12 })
    .hole(b => b.faces().facing('+z'), { d: 8, x: 20, y: 15 })
    .fillet(b => b.edges().atZ(12).straight(), { radius: 2 });
  const part = evaluateCadPart(model.doc);
  const out = part.outputs[0];

  // STEP deterministic export with pinned timestamp
  const stepA = exportStep(out, { name: 'bracket', timestamp: DETERMINISTIC_STEP_TIMESTAMP });
  const stepB = exportStep(out, { name: 'bracket', timestamp: DETERMINISTIC_STEP_TIMESTAMP });
  assert.equal(stepA, stepB);
  assert.equal(computeExportSha256(stepA), computeExportSha256(stepB));
  assert.ok(stepA.includes(DETERMINISTIC_STEP_TIMESTAMP));

  // STEP assembly deterministic export with pinned timestamp
  const asm = {
    rootId: 'root',
    definitions: [
      { id: 'leaf', name: 'Bracket', breps: [out.brep], occurrences: [] },
      {
        id: 'root',
        name: 'Assembly',
        breps: [],
        occurrences: [
          { id: 'occ_1', name: 'Bracket_1', definitionId: 'leaf', placement: STEP_IDENTITY_PLACEMENT },
          { id: 'occ_2', name: 'Bracket_2', definitionId: 'leaf', placement: { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [50, 0, 0] } },
        ],
      },
    ],
  };
  const asmA = exportStepAssembly(asm, { name: 'asm', timestamp: DETERMINISTIC_STEP_TIMESTAMP });
  const asmB = exportStepAssembly(asm, { name: 'asm', timestamp: DETERMINISTIC_STEP_TIMESTAMP });
  assert.equal(asmA, asmB);
  assert.equal(computeExportSha256(asmA), computeExportSha256(asmB));

  // Binary STL deterministic export
  const stlA = exportStl(out, { segmentsPerQuarter: 16 });
  const stlB = exportStl(out, { segmentsPerQuarter: 16 });
  assert.equal(Buffer.compare(Buffer.from(stlA), Buffer.from(stlB)), 0);
  assert.equal(computeExportSha256(stlA), computeExportSha256(stlB));

  // Binary STL -0.0 canonicalization: [-0, 0, 0] produces byte-identical STL to [0, 0, 0]
  const posNegZero = new Float64Array([-0, -0, -0, 10, -0, 0, -0, 10, -0]);
  const posPosZero = new Float64Array([0, 0, 0, 10, 0, 0, 0, 10, 0]);
  const triIdx = new Uint32Array([0, 1, 2]);
  const stlNegZero = encodeBinaryStl(posNegZero, triIdx, 'canonical');
  const stlPosZero = encodeBinaryStl(posPosZero, triIdx, 'canonical');
  assert.equal(Buffer.compare(Buffer.from(stlNegZero), Buffer.from(stlPosZero)), 0);

  // ASCII STL determinism
  const asciiA = encodeAsciiStl(posNegZero, triIdx, 'part');
  const asciiB = encodeAsciiStl(posPosZero, triIdx, 'part');
  assert.equal(Buffer.compare(Buffer.from(asciiA), Buffer.from(asciiB)), 0);

  // Determinism contract metadata documents STEP timestamp behavior
  assert.equal(EXPORT_DETERMINISM_CONTRACTS.step.byteIdenticalByDefault, true);
  assert.equal(EXPORT_DETERMINISM_CONTRACTS.step.configurableVariableElements.length, 1);
  assert.equal(EXPORT_DETERMINISM_CONTRACTS.step.configurableVariableElements[0].field, 'FILE_NAME.time_stamp');
  assert.equal(EXPORT_DETERMINISM_CONTRACTS.stl.configurableVariableElements.length, 0);
  assert.equal(EXPORT_DETERMINISM_CONTRACTS.glb.configurableVariableElements.length, 0);

  const report = buildExportDeterminismReport({
    format: 'step',
    bytes: Buffer.byteLength(stepA, 'utf8'),
    sha256: computeExportSha256(stepA),
    pinnedParameters: { timestamp: DETERMINISTIC_STEP_TIMESTAMP },
  });
  assert.equal(report.schema, 'barocss-export-determinism');
  assert.equal(report.deterministic, true);
  assert.equal(report.sha256, nodeSha256(stepA));
});

test('validateBinaryStlMesh passes on watertight CAD solids (box + hole + fillet)', () => {
  const model = buildPart('plate')
    .box({ w: 30, d: 20, h: 10 })
    .hole(b => b.faces().facing('+z'), { d: 6, x: 15, y: 10 });
  const part = evaluateCadPart(model.doc);
  const stlBytes = exportStl(part.outputs[0], { segmentsPerQuarter: 16 });
  const report = validateBinaryStlMesh(stlBytes);
  assert.equal(report.schema, 'barocss-mesh-export-validation');
  assert.equal(report.format, 'stl');
  assert.equal(report.policy, DEFAULT_MESH_EXPORT_VALIDATION_POLICY.stl);
  assert.equal(report.ok, true);
  assert.equal(report.status, 'passed');
  assert.equal(report.isManifold, true);
  assert.equal(report.isWatertight, true);
  assert.equal(report.hasConsistentNormals, true);
  assert.equal(report.hasNoDegenerateTriangles, true);
  assert.equal(report.metrics.openBoundaryEdgeCount, 0);
  assert.equal(report.metrics.nonManifoldEdgeCount, 0);
  assert.equal(report.metrics.invertedNormalCount, 0);
  assert.equal(report.metrics.degenerateTriangleCount, 0);
  assert.equal(report.issues.length, 0);
  assert.equal(report.sha256, nodeSha256(stlBytes));
  // Analytic volume: 30*20*10 - pi * 3^2 * 10 = 6000 - 282.743... ≈ 5717.26 mm^3
  assert.ok(report.metrics.signedVolume !== undefined);
  assert.ok(Math.abs(report.metrics.signedVolume - (6000 - Math.PI * 9 * 10)) < 5);
});

test('meta-validation: broken mesh fixtures fail validation for every defect class', () => {
  // Baseline clean cube passes
  const clean = makeUnitCubeMesh(10);
  const cleanReport = validateExportMesh(clean.positions, clean.indices, { format: 'stl', policy: 'refuse' });
  assert.equal(cleanReport.ok, true);
  assert.equal(cleanReport.metrics.triangleCount, 12);
  assert.equal(cleanReport.metrics.edgeCount, 18);
  assert.ok(Math.abs((cleanReport.metrics.signedVolume ?? 0) - 1000) < 1e-6);

  // 1. Open boundary (remove top face: 2 triangles removed -> 4 open boundary edges)
  const openIndices = clean.indices.slice(6); // drop -Z face (first 2 triangles)
  const openReport = validateExportMesh(clean.positions, openIndices, { format: 'stl', policy: 'refuse' });
  assert.equal(openReport.ok, false);
  assert.equal(openReport.status, 'failed');
  assert.equal(openReport.isWatertight, false);
  assert.equal(openReport.metrics.openBoundaryEdgeCount, 4);
  assert.equal(openReport.issues[0].code, 'MESH_OPEN_BOUNDARY_EDGES');

  // 2. Non-manifold edge (attach an extra fin triangle along shared edge 0-1)
  const finPositions = new Float64Array([...clean.positions, 5, -5, 5]); // vertex 8
  const finIndices = new Uint32Array([...clean.indices, 0, 1, 8]);
  const nonManifoldReport = validateExportMesh(finPositions, finIndices, { format: 'stl', policy: 'refuse' });
  assert.equal(nonManifoldReport.ok, false);
  assert.equal(nonManifoldReport.isManifold, false);
  assert.equal(nonManifoldReport.metrics.nonManifoldEdgeCount, 1);
  assert.ok(nonManifoldReport.issues.some(i => i.code === 'MESH_NON_MANIFOLD_EDGES'));

  // 3a. Locally inverted triangle winding (flip triangle 0: [0, 2, 1] -> [0, 1, 2])
  const flippedIndices = new Uint32Array(clean.indices);
  flippedIndices[1] = clean.indices[2];
  flippedIndices[2] = clean.indices[1];
  const flippedReport = validateExportMesh(clean.positions, flippedIndices, { format: 'stl', policy: 'refuse' });
  assert.equal(flippedReport.ok, false);
  assert.equal(flippedReport.hasConsistentNormals, false);
  assert.equal(flippedReport.metrics.inconsistentWindingEdgeCount, 3);
  assert.equal(flippedReport.metrics.invertedNormalCount, 3);
  assert.equal(flippedReport.issues[0].code, 'MESH_INVERTED_NORMALS');

  // 3b. Stored binary STL facet normal flipped inward while triangle winding stays outward
  const stlClean = encodeBinaryStl(clean.positions, clean.indices, 'cube');
  const stlBadNormal = new Uint8Array(stlClean);
  const stlView = new DataView(stlBadNormal.buffer);
  stlView.setFloat32(84, -stlView.getFloat32(84, true), true);
  stlView.setFloat32(88, -stlView.getFloat32(88, true), true);
  stlView.setFloat32(92, -stlView.getFloat32(92, true), true);
  const badFacetNormalReport = validateBinaryStlMesh(stlBadNormal, { policy: 'refuse' });
  assert.equal(badFacetNormalReport.ok, false);
  assert.equal(badFacetNormalReport.metrics.storedNormalMismatchCount, 1);
  assert.equal(badFacetNormalReport.issues[0].code, 'MESH_INVERTED_NORMALS');

  // 3c. Globally inverted closed shell (all 12 triangles flipped -> inside-out cube, V = -1000)
  const insideOutIndices = new Uint32Array(clean.indices.length);
  for (let t = 0; t < clean.indices.length; t += 3) {
    insideOutIndices[t] = clean.indices[t];
    insideOutIndices[t + 1] = clean.indices[t + 2];
    insideOutIndices[t + 2] = clean.indices[t + 1];
  }
  const insideOutReport = validateExportMesh(clean.positions, insideOutIndices, { format: 'stl', policy: 'refuse' });
  assert.equal(insideOutReport.ok, false);
  assert.equal(insideOutReport.hasConsistentNormals, false);
  assert.equal(insideOutReport.metrics.inconsistentWindingEdgeCount, 0);
  assert.equal(insideOutReport.metrics.globallyInvertedComponentCount, 1);
  assert.ok((insideOutReport.metrics.signedVolume ?? 0) < -999);
  assert.equal(insideOutReport.issues[0].code, 'MESH_INVERTED_NORMALS');

  // 4. Degenerate triangles (collinear triangle + duplicate-vertex triangle)
  const degenPositions = new Float64Array([...clean.positions, 5, 0, 0]); // vertex 8 collinear with 0 (0,0,0) and 1 (10,0,0)
  const degenIndices = new Uint32Array([...clean.indices, 0, 8, 1, 0, 0, 1]);
  const degenReport = validateExportMesh(degenPositions, degenIndices, { format: 'stl', policy: 'refuse' });
  assert.equal(degenReport.ok, false);
  assert.equal(degenReport.hasNoDegenerateTriangles, false);
  assert.equal(degenReport.metrics.degenerateTriangleCount, 2);
  assert.equal(degenReport.issues[0].code, 'MESH_DEGENERATE_TRIANGLES');

  // 5. Policy modes: warn vs refuse vs off
  const warnReport = validateExportMesh(clean.positions, openIndices, { format: 'glb', policy: 'warn' });
  assert.equal(warnReport.ok, false);
  assert.equal(warnReport.status, 'warning');
  assert.equal(warnReport.issues[0].severity, 'warning');
  const skippedReport = validateExportMesh(clean.positions, openIndices, { format: 'glb', policy: 'off' });
  assert.equal(skippedReport.ok, true);
  assert.equal(skippedReport.status, 'skipped');

  // 6. Malformed binary STL & GLB headers
  const badStl = validateBinaryStlMesh(new Uint8Array(20));
  assert.equal(badStl.ok, false);
  assert.equal(badStl.issues[0].code, 'MESH_INVALID_FORMAT');
  const badGlb = validateGlbMesh(new Uint8Array(20), { policy: 'refuse' });
  assert.equal(badGlb.ok, false);
  assert.equal(badGlb.issues[0].code, 'MESH_INVALID_FORMAT');
});

test('validateExportMesh uses 27-neighbor spatial welding across cell boundaries and accepts enclosed hollow cavities', () => {
  // 1. Cell-boundary straddling seam: vertices at x = 0.0000499 vs 0.0000501 (dist 2e-7 << weldTol 1e-4)
  // Build an unindexed cube (36 vertices) where half the x=0 vertices sit at 0.0000499 and the other half at 0.0000501.
  const base = makeUnitCubeMesh(10);
  const seamPos = [];
  const seamIdx = [];
  for (let t = 0; t < base.indices.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const vi = base.indices[t + k];
      let x = base.positions[vi * 3];
      const y = base.positions[vi * 3 + 1];
      const z = base.positions[vi * 3 + 2];
      if (x === 0) {
        // Alternate straddling values around 0.5 * 1e-4 = 0.00005 across triangles
        x = ((t / 3) % 2 === 0) ? 0.0000499 : 0.0000501;
      }
      seamIdx.push(seamPos.length / 3);
      seamPos.push(x, y, z);
    }
  }
  const weldedReport = validateExportMesh(new Float64Array(seamPos), new Uint32Array(seamIdx), {
    format: 'stl',
    policy: 'refuse',
    weldTolerance: 1e-4,
  });
  assert.equal(weldedReport.ok, true);
  assert.equal(weldedReport.isWatertight, true);
  assert.equal(weldedReport.isManifold, true);
  assert.equal(weldedReport.metrics.openBoundaryEdgeCount, 0);
  assert.equal(weldedReport.metrics.weldedVertexCount, 8);

  // 2. Valid hollow solid: outer [0..10]^3 (+1000 mm^3) + enclosed inward-wound cavity [2..8]^3 (-216 mm^3) => net +784 mm^3
  const outer = makeUnitCubeMesh(10);
  const inner = makeUnitCubeMesh(6);
  const innerPos = new Float64Array(inner.positions.length);
  for (let i = 0; i < inner.positions.length; i++) innerPos[i] = inner.positions[i] + 2;
  // Flip inner triangles so normals point inward into the void cavity
  const innerInwardIdx = new Uint32Array(inner.indices.length);
  for (let t = 0; t < inner.indices.length; t += 3) {
    innerInwardIdx[t] = 8 + inner.indices[t];
    innerInwardIdx[t + 1] = 8 + inner.indices[t + 2];
    innerInwardIdx[t + 2] = 8 + inner.indices[t + 1];
  }
  const hollowPos = new Float64Array([...outer.positions, ...innerPos]);
  const hollowIdx = new Uint32Array([...outer.indices, ...innerInwardIdx]);
  const hollowReport = validateExportMesh(hollowPos, hollowIdx, { format: 'stl', policy: 'refuse' });
  assert.equal(hollowReport.ok, true);
  assert.equal(hollowReport.isWatertight, true);
  assert.equal(hollowReport.isManifold, true);
  assert.equal(hollowReport.hasConsistentNormals, true);
  assert.equal(hollowReport.metrics.componentCount, 2);
  assert.equal(hollowReport.metrics.globallyInvertedComponentCount, 0);
  assert.ok(Math.abs((hollowReport.metrics.signedVolume ?? 0) - (1000 - 216)) < 1e-6);

  // 3. Disjoint positive cube [0..10]^3 + disjoint inverted cube [20..30]^3 MUST still fail MESH_INVERTED_NORMALS
  const shiftedInvPos = new Float64Array(outer.positions.length);
  for (let i = 0; i < outer.positions.length; i += 3) {
    shiftedInvPos[i] = outer.positions[i] + 20;
    shiftedInvPos[i + 1] = outer.positions[i + 1];
    shiftedInvPos[i + 2] = outer.positions[i + 2];
  }
  const shiftedInvIdx = new Uint32Array(outer.indices.length);
  for (let t = 0; t < outer.indices.length; t += 3) {
    shiftedInvIdx[t] = 8 + outer.indices[t];
    shiftedInvIdx[t + 1] = 8 + outer.indices[t + 2];
    shiftedInvIdx[t + 2] = 8 + outer.indices[t + 1];
  }
  const disjointBadReport = validateExportMesh(
    new Float64Array([...outer.positions, ...shiftedInvPos]),
    new Uint32Array([...outer.indices, ...shiftedInvIdx]),
    { format: 'stl', policy: 'refuse' },
  );
  assert.equal(disjointBadReport.ok, false);
  assert.equal(disjointBadReport.metrics.globallyInvertedComponentCount, 1);
  assert.equal(disjointBadReport.issues[0].code, 'MESH_INVERTED_NORMALS');
});

test('#6708: validateBinaryStlMesh validates per-body slices independently via bodyTriangleCounts without hiding real defects', () => {
  // Two closed cubes [0..10]^3 and [10..20]x[10..20]x[0..10] touching along the shared edge (10,10,0)-(10,10,10).
  // Global welding sees 4 triangles sharing that edge (non-manifold); per-body validation sees two watertight solids.
  const c1 = makeUnitCubeMesh(10);
  const c2Pos = new Float64Array(c1.positions.length);
  for (let i = 0; i < c1.positions.length; i += 3) {
    c2Pos[i] = c1.positions[i] + 10;
    c2Pos[i + 1] = c1.positions[i + 1] + 10;
    c2Pos[i + 2] = c1.positions[i + 2];
  }
  const c2Idx = new Uint32Array(c1.indices.length);
  for (let i = 0; i < c1.indices.length; i++) c2Idx[i] = 8 + c1.indices[i];

  const mergedStl = encodeBinaryStl(
    new Float64Array([...c1.positions, ...c2Pos]),
    new Uint32Array([...c1.indices, ...c2Idx]),
    'touching-cubes',
  );

  // Without bodyTriangleCounts, global welding flags the shared touching edge as non-manifold.
  const globalReport = validateBinaryStlMesh(mergedStl, { policy: 'refuse' });
  assert.equal(globalReport.ok, false);
  assert.ok(globalReport.metrics.nonManifoldEdgeCount >= 1);
  assert.equal(globalReport.issues[0].code, 'MESH_NON_MANIFOLD_EDGES');

  // With bodyTriangleCounts: [12, 12], each body is validated independently and metrics aggregate cleanly.
  const perBodyReport = validateBinaryStlMesh(mergedStl, { policy: 'refuse', bodyTriangleCounts: [12, 12] });
  assert.equal(perBodyReport.ok, true);
  assert.equal(perBodyReport.status, 'passed');
  assert.equal(perBodyReport.isManifold, true);
  assert.equal(perBodyReport.isWatertight, true);
  assert.equal(perBodyReport.metrics.triangleCount, 24);
  assert.equal(perBodyReport.metrics.componentCount, 2);
  assert.equal(perBodyReport.metrics.nonManifoldEdgeCount, 0);
  assert.equal(perBodyReport.metrics.openBoundaryEdgeCount, 0);
  assert.ok(Math.abs((perBodyReport.metrics.signedVolume ?? 0) - 2000) < 1e-3);

  // A real open hole inside body 2 MUST still fail MESH_OPEN_BOUNDARY_EDGES even with bodyTriangleCounts.
  const openMergedStl = encodeBinaryStl(
    new Float64Array([...c1.positions, ...c2Pos]),
    new Uint32Array([...c1.indices, ...c2Idx.slice(0, 33)]),
    'one-good-one-open',
  );
  const openBodyReport = validateBinaryStlMesh(openMergedStl, { policy: 'refuse', bodyTriangleCounts: [12, 11] });
  assert.equal(openBodyReport.ok, false);
  assert.equal(openBodyReport.isWatertight, false);
  assert.equal(openBodyReport.metrics.openBoundaryEdgeCount, 3);
  assert.equal(openBodyReport.issues[0].code, 'MESH_OPEN_BOUNDARY_EDGES');

  // A globally inverted body 2 MUST still fail MESH_INVERTED_NORMALS with bodyTriangleCounts.
  const invIdx = new Uint32Array(c2Idx.length);
  for (let t = 0; t < c2Idx.length; t += 3) {
    invIdx[t] = c2Idx[t];
    invIdx[t + 1] = c2Idx[t + 2];
    invIdx[t + 2] = c2Idx[t + 1];
  }
  const invMergedStl = encodeBinaryStl(
    new Float64Array([...c1.positions, ...c2Pos]),
    new Uint32Array([...c1.indices, ...invIdx]),
    'one-good-one-inverted',
  );
  const invBodyReport = validateBinaryStlMesh(invMergedStl, { policy: 'refuse', bodyTriangleCounts: [12, 12] });
  assert.equal(invBodyReport.ok, false);
  assert.equal(invBodyReport.metrics.globallyInvertedComponentCount, 1);
  assert.equal(invBodyReport.issues[0].code, 'MESH_INVERTED_NORMALS');

  // Invalid bodyTriangleCounts inputs are rejected cleanly as MESH_INVALID_FORMAT.
  for (const badCounts of [[], [0, 24], [-1, 25], [12.5, 11.5], [Number.NaN, 12], [10, 10]]) {
    const bad = validateBinaryStlMesh(mergedStl, { policy: 'refuse', bodyTriangleCounts: badCounts });
    assert.equal(bad.ok, false, `expected invalid bodyTriangleCounts ${JSON.stringify(badCounts)} to fail`);
    assert.equal(bad.issues[0].code, 'MESH_INVALID_FORMAT');
  }
});

test('#6707: cadPart replace-face consume=true consumes the tool sheet so only the watertight solid remains', () => {
  const makeDoc = (consume) => ({
    ...emptyCadPart(),
    features: [
      { id: 'sk_box', kind: 'sketch', profile: 'rectangle', min: [-28, -20], max: [28, 20] },
      { id: 'blk', kind: 'extrude', sketch: 'sk_box', height: 22 },
      {
        id: 'sk_s0',
        kind: 'sketch',
        profile: 'polygon',
        closed: false,
        points: [[-32, 20], [0, 26], [32, 19]],
        plane: { origin: [0, -24, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      },
      {
        id: 'sk_s1',
        kind: 'sketch',
        profile: 'polygon',
        closed: false,
        points: [[-32, 18], [0, 24], [32, 21]],
        plane: { origin: [0, 24, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      },
      { id: 'cap', kind: 'surface-loft', sections: ['sk_s0', 'sk_s1'], smooth: true },
      {
        id: 'rep',
        kind: 'replace-face',
        target: 'blk',
        face: 'blk.top',
        sheet: 'cap',
        ...(consume !== undefined ? { consume } : {}),
      },
    ],
  });

  // consume: true consumes cap -> 1 watertight solid output
  const snapConsumed = evaluateCadPart(makeDoc(true));
  assert.equal(snapConsumed.outputs.length, 1);
  assert.equal(snapConsumed.outputs[0].id, 'rep');
  assert.equal(snapConsumed.outputs[0].brep.bodies[0].kind, 'solid');
  const stlConsumed = exportStl(snapConsumed.outputs[0]);
  const valConsumed = validateBinaryStlMesh(stlConsumed, { policy: 'refuse' });
  assert.equal(valConsumed.ok, true);
  assert.equal(valConsumed.isWatertight, true);
  assert.equal(valConsumed.metrics.openBoundaryEdgeCount, 0);

  // consume: false (and omitted default) keeps the sheet output active for backwards compatibility
  const snapKept = evaluateCadPart(makeDoc(false));
  assert.equal(snapKept.outputs.length, 2);
  const snapDefault = evaluateCadPart(makeDoc(undefined));
  assert.equal(snapDefault.outputs.length, 2);

  // Non-boolean consume value is rejected cleanly
  assert.throws(() => evaluateCadPart(makeDoc('yes')), /consume must be a boolean/i);
});
