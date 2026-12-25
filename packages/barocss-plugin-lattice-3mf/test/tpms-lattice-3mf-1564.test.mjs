// #1564: Additive Manufacturing TPMS Implicit Lattice, Overhang/Support Analyzer & 3MF Export tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BarocssError, diagnoseMesh, kernelDiagnosticOf } from '@barocss/cad';
import {
  evaluateTpmsField,
  generateTpmsLatticeMesh,
  analyzeAmPrintability,
  analyzeAmManifoldAndSupports,
  runSimpTopologyOptimization2D,
  build3mfModelXml,
  build3mfPackageFiles,
} from '../src/index.ts';

function makeBoxMesh(x0, y0, z0, x1, y1, z1) {
  const positions = new Float32Array([
    x0, y0, z0,  x1, y0, z0,  x1, y1, z0,  x0, y1, z0,
    x0, y0, z1,  x1, y0, z1,  x1, y1, z1,  x0, y1, z1,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, // bottom (-Z)
    4, 5, 6, 4, 6, 7, // top (+Z)
    0, 1, 5, 0, 5, 4, // front (-Y)
    2, 3, 7, 2, 7, 6, // back (+Y)
    0, 4, 7, 0, 7, 3, // left (-X)
    1, 2, 6, 1, 6, 5, // right (+X)
  ]);
  return { positions, indices, vertexCount: 8, triangleCount: 12 };
}

test('#1564 TPMS implicit evaluators produce expected periodic values across all 4 surface families', () => {
  // Gyroid at origin: sin(0)cos(0) + sin(0)cos(0) + sin(0)cos(0) = 0
  assert.ok(Math.abs(evaluateTpmsField('gyroid', 0, 0, 0, 10)) < 1e-12);
  // Schwarz-P at origin: cos(0) + cos(0) + cos(0) = 3
  assert.ok(Math.abs(evaluateTpmsField('schwarz-p', 0, 0, 0, 10) - 3) < 1e-12);
  // Schwarz-D at origin: 0
  assert.ok(Math.abs(evaluateTpmsField('schwarz-d', 0, 0, 0, 10)) < 1e-12);
  // Lidinoid at origin: -1.5 + 0.15 = -1.35
  assert.ok(Math.abs(evaluateTpmsField('lidinoid', 0, 0, 0, 10) - -1.35) < 1e-12);
  // Periodicity check: f(x + cellSize) === f(x)
  const g1 = evaluateTpmsField('gyroid', 2.3, 4.1, 1.7, 10);
  const g2 = evaluateTpmsField('gyroid', 12.3, 4.1, 1.7, 10);
  assert.ok(Math.abs(g1 - g2) < 1e-12);
});

test('#1564 generateTpmsLatticeMesh extracts indexed gyroid sheet lattice with valid density & area', () => {
  const mesh = generateTpmsLatticeMesh({
    kind: 'gyroid',
    mode: 'sheet',
    bounds: [0, 0, 0, 20, 20, 20],
    cellSizeMM: 10,
    isoThreshold: 0.45,
    resolution: [16, 16, 16],
  });

  assert.equal(mesh.kind, 'gyroid');
  assert.equal(mesh.mode, 'sheet');
  assert.ok(mesh.vertexCount > 100);
  assert.ok(mesh.triangleCount > 200);
  assert.equal(mesh.positions.length, mesh.vertexCount * 3);
  assert.equal(mesh.indices.length, mesh.triangleCount * 3);
  assert.ok(mesh.estimatedVolumeFraction > 0.15 && mesh.estimatedVolumeFraction < 0.6);
  assert.ok(mesh.surfaceAreaMM2 > 500);

  // All indices in bounds
  for (let i = 0; i < mesh.indices.length; i++) {
    assert.ok(mesh.indices[i] < mesh.vertexCount);
  }
});

test('#1564 functionally graded lattice and spherical domainSdf clipping work cleanly', () => {
  const sphereSdf = (x, y, z) => Math.hypot(x - 10, y - 10, z - 10) - 9;
  const graded = generateTpmsLatticeMesh({
    kind: 'schwarz-p',
    mode: 'network',
    bounds: [0, 0, 0, 20, 20, 20],
    cellSizeMM: 10,
    thresholdFn: (_x, _y, z) => -0.5 + 0.05 * z,
    domainSdf: sphereSdf,
    resolution: [10, 10, 10],
  });

  assert.ok(graded.triangleCount > 50);
  // Every vertex must lie inside/near the clipped sphere radius <= 10.5 mm from center
  for (let i = 0; i < graded.positions.length; i += 3) {
    const r = Math.hypot(graded.positions[i] - 10, graded.positions[i + 1] - 10, graded.positions[i + 2] - 10);
    assert.ok(r <= 10.5, `clipped vertex radius ${r} should stay within sphere`);
  }
});

test('#1564 analyzeAmPrintability detects elevated overhangs and computes exact volume', () => {
  // Grounded cube [0..10]^3 has bottom face on bed -> 0 overhang triangles, score = 100
  const grounded = analyzeAmPrintability(makeBoxMesh(0, 0, 0, 10, 10, 10));
  assert.ok(Math.abs(grounded.signedVolumeMM3 - 1000) < 1e-6);
  assert.ok(Math.abs(grounded.surfaceAreaMM2 - 600) < 1e-6);
  assert.equal(grounded.overhangTriangleCount, 0);
  assert.equal(grounded.printabilityScore, 100);

  // Elevated overhang bridge (base cube at z=0..5 plus cantilevered slab at z=10..15)
  const base = makeBoxMesh(0, 0, 0, 5, 10, 5);
  const top = makeBoxMesh(0, 0, 10, 15, 10, 15);
  const combinedPos = new Float32Array(base.positions.length + top.positions.length);
  combinedPos.set(base.positions, 0);
  combinedPos.set(top.positions, base.positions.length);
  const combinedIdx = new Uint32Array(base.indices.length + top.indices.length);
  combinedIdx.set(base.indices, 0);
  for (let i = 0; i < top.indices.length; i++) combinedIdx[base.indices.length + i] = top.indices[i] + base.vertexCount;

  const rep = analyzeAmPrintability({
    positions: combinedPos,
    indices: combinedIdx,
    vertexCount: base.vertexCount + top.vertexCount,
    triangleCount: base.triangleCount + top.triangleCount,
  });
  // Bottom of elevated slab at z=10 (area = 150 mm^2, height = 10 mm -> support volume = 1500 mm^3)
  assert.equal(rep.overhangTriangleCount, 2);
  assert.ok(Math.abs(rep.overhangAreaMM2 - 150) < 1e-6);
  assert.ok(Math.abs(rep.estimatedSupportVolumeMM3 - 1500) < 1e-5);
  assert.ok(rep.printabilityScore < 100);
});

test('#1564 build3mfPackageFiles emits valid 3MF Core Spec XML and OPC package entries', () => {
  const box = makeBoxMesh(0, 0, 0, 10, 10, 10);
  const pkg = build3mfPackageFiles([{ id: 1, name: 'Gyroid_Core', mesh: box }], {
    title: 'Heat Exchanger Core',
    designer: 'BaroCSS',
    unit: 'millimeter',
  });

  assert.ok(pkg.files['[Content_Types].xml'].includes('3dmanufacturing-3dmodel+xml'));
  assert.ok(pkg.files['_rels/.rels'].includes('/3D/3dmodel.model'));
  assert.ok(pkg.modelXml.includes('xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"'));
  assert.ok(pkg.modelXml.includes('unit="millimeter"'));
  assert.ok(pkg.modelXml.includes('<object id="1" type="model" name="Gyroid_Core">'));
  assert.ok(pkg.modelXml.includes('<item objectid="1" />'));
  assert.equal((pkg.modelXml.match(/<vertex /g) || []).length, 8);
  assert.equal((pkg.modelXml.match(/<triangle /g) || []).length, 12);

  // Direct build3mfModelXml matches package modelXml
  const direct = build3mfModelXml([{ id: 1, name: 'Gyroid_Core', mesh: box }], {
    title: 'Heat Exchanger Core',
    designer: 'BaroCSS',
    unit: 'millimeter',
  });
  assert.equal(direct, pkg.modelXml);
});

test('#1564 reports detached gyroid fragments independently of the overhang score', () => {
  const spec = {
    kind: 'gyroid', mode: 'sheet', bounds: [0, 0, 0, 20, 20, 20],
    cellSizeMM: 10, isoThreshold: 0.45,
  };
  // Explicitly preserve disconnected components to verify printability multi-component reporting:
  const coarseRaw = analyzeAmPrintability(generateTpmsLatticeMesh({ ...spec, resolution: [16, 16, 16], keepDisconnectedComponents: true }));
  // Default (#5470): prunes disconnected islands so the TPMS lattice stays a single connected watertight body:
  const coarseDefault = analyzeAmPrintability(generateTpmsLatticeMesh({ ...spec, resolution: [16, 16, 16] }));
  const refined = analyzeAmPrintability(generateTpmsLatticeMesh({ ...spec, resolution: [32, 32, 32] }));
  assert.equal(coarseRaw.indexedComponentCount, 50);
  assert.equal(coarseRaw.connectivity, 'multiple-indexed-components');
  assert.equal(coarseDefault.indexedComponentCount, 1);
  assert.equal(coarseDefault.connectivity, 'single-indexed-component');
  assert.equal(refined.indexedComponentCount, 1);
  assert.equal(refined.connectivity, 'single-indexed-component');
  assert.ok(coarseRaw.printabilityScore > 0);
});

test('#1564 refined gyroid keeps valid small facets after export rounding', () => {
  const mesh = generateTpmsLatticeMesh({
    kind: 'gyroid', mode: 'sheet', bounds: [0, 0, 0, 20, 20, 20],
    cellSizeMM: 10, isoThreshold: 0.45, resolution: [32, 32, 32],
  });
  // Match default 3MF coordinate rounding and STL Float32 corners; no tolerance override.
  const positions = Float32Array.from(mesh.positions, x => Number(x.toFixed(4)));
  const report = diagnoseMesh(positions, mesh.indices);
  assert.deepEqual(
    [report.welded, report.degenerate, report.holes.length, report.pieces, report.closed],
    [0, 0, 0, 1, true],
  );
});

test('#1564 SIMP topology optimization (>=45% mass reduction), manifold+tree-support DFM & 3MF Beam Lattice/Materials export', () => {
  // 1. SIMP aerospace bracket optimization: target 45% volume fraction => 55% mass reduction (>= 45%)
  const simp = runSimpTopologyOptimization2D({
    nx: 24,
    ny: 12,
    targetVolumeFraction: 0.45,
    penalization: 3.0,
    filterRadius: 1.5,
    maxIterations: 22,
    loadCase: 'cantilever',
  });
  assert.ok(simp.massReductionPct >= 50, `expected >=50% mass reduction, got ${simp.massReductionPct}%`);
  assert.ok(simp.finalCompliance < simp.initialCompliance * 0.5, `SIMP must sharply reduce compliance (${simp.initialCompliance} -> ${simp.finalCompliance})`);
  assert.ok(simp.svg.startsWith('<svg') && simp.svg.includes('SIMP TOPOLOGY OPT'));
  assert.throws(() => runSimpTopologyOptimization2D({ nx: 10, ny: 6, targetVolumeFraction: 0.05 }), /targetVolumeFraction/);

  // 2. Watertight manifold audit & tree supports on refined gyroid lattice + elevated bridge
  const gyroid = generateTpmsLatticeMesh({
    kind: 'gyroid',
    mode: 'sheet',
    bounds: [0, 0, 0, 20, 20, 20],
    cellSizeMM: 10,
    isoThreshold: 0.45,
    resolution: [28, 28, 28],
  });
  const dfm = analyzeAmManifoldAndSupports(gyroid, { maxOverhangDeg: 45, supportSpacingMM: 6 });
  assert.equal(dfm.nonManifoldEdgeCount, 0);
  assert.equal(dfm.boundaryEdgeCount, 0);
  assert.equal(dfm.watertight, true);

  // 3. 3MF Beam Lattice + Base Materials extension XML
  const box = makeBoxMesh(0, 0, 0, 20, 20, 20);
  const pkg = build3mfPackageFiles(
    [{
      id: 1,
      name: 'Aero_Bracket_Lattice',
      mesh: box,
      materialIndex: 0,
      beamLattice: {
        radiusMM: 0.6,
        capMode: 'sphere',
        beams: [
          { v1: 0, v2: 6, r1: 0.6, r2: 0.6 },
          { v1: 1, v2: 7, r1: 0.6, r2: 0.6 },
        ],
      },
    }],
    {
      title: 'Aerospace Ti-6Al-4V Bracket',
      materials: [{ name: 'Ti-6Al-4V', displayColor: '#94A3B8FF' }],
    },
  );
  assert.ok(pkg.modelXml.includes('http://schemas.microsoft.com/3dmanufacturing/beamlattice/2017/02'));
  assert.ok(pkg.modelXml.includes('<basematerials id="1000">'));
  assert.ok(pkg.modelXml.includes('<b:beamlattice'));
  assert.ok(pkg.modelXml.includes('<b:beam v1="0" v2="6"'));
});

test('#30836: 3MF enforces configurable maxTriangles & maxBytes safety budgets with KernelDiagnostic', () => {
  const mesh = makeBoxMesh(0, 0, 0, 20, 15, 10);
  assert.throws(
    () => build3mfModelXml([{ name: 'box', mesh }], { maxTriangles: 4 }),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.ok(err instanceof BarocssError && err.code === 'BUDGET');
      assert.equal(diag?.diagnosticCode, 'THREEMF_BUDGET_EXCEEDED');
      assert.ok(diag && diag.measured >= 12 && diag.limit === 4);
      assert.ok(typeof diag?.context?.howToRaise === 'string');
      return true;
    },
  );
  assert.throws(
    () => build3mfModelXml([{ name: 'box', mesh }], { maxBytes: 120 }),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.equal(diag?.diagnosticCode, 'THREEMF_BUDGET_EXCEEDED');
      assert.equal(diag?.limit, 120);
      return true;
    },
  );
});

test('#5130: build3mfModelXml and build3mfPackageFiles refuse non-array objects or malformed mesh entries with BarocssError(INPUT)', () => {
  const isInputErr = (err) => err instanceof BarocssError && err.code === 'INPUT';
  assert.throws(() => build3mfPackageFiles({ unit: 'millimeter', objects: [] }), isInputErr);
  assert.throws(() => build3mfModelXml(null), isInputErr);
  assert.throws(() => build3mfModelXml([null]), isInputErr);
  assert.throws(() => build3mfModelXml([{ name: 'no_mesh' }]), isInputErr);
  assert.throws(() => build3mfModelXml([{ name: 'bad_mesh', mesh: { positions: null, indices: [] } }]), isInputErr);
});

test('#5470 / #5429: TPMS gyroid lattice (64x32x8, cell 10, density 0.35, res 12) emits a single connected watertight lattice instead of 17 fragments', () => {
  const mesh = generateTpmsLatticeMesh({
    kind: 'gyroid',
    mode: 'sheet',
    bounds: [0, 0, 0, 64, 32, 8],
    cellSizeMM: 10,
    isoThreshold: 0.35,
    resolution: [12, 12, 12],
  });
  const diag = diagnoseMesh(mesh.positions, mesh.indices);
  const am = analyzeAmManifoldAndSupports(mesh);
  assert.equal(diag.pieces, 1, `expected 1 connected TPMS lattice body, got ${diag.pieces}`);
  assert.equal(diag.holes.length, 0);
  assert.equal(diag.closed, true);
  assert.equal(am.watertight, true);
  assert.equal(am.boundaryEdgeCount, 0);
  assert.equal(am.nonManifoldEdgeCount, 0);
  assert.equal(am.escapePathsClear, true);
});
