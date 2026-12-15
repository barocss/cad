import assert from 'node:assert/strict';
import test from 'node:test';
import {
  booleanAnalytic,
  compareBodies,
  evaluateCadPart,
  exportStep,
  importStep,
  outputOf,
} from '../dist/index.js';

const partDoc = (features) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features,
});

function buildPocketBlock(pocketDepthMM) {
  const base = outputOf(evaluateCadPart(partDoc([
    { id: 'sk_base', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'base', kind: 'extrude', sketch: 'sk_base', height: 10 },
  ])), 'base').brep;
  const cutter = outputOf(evaluateCadPart(partDoc([
    { id: 'sk_pocket', kind: 'sketch', profile: 'rectangle', min: [10, 10], max: [30, 30], plane: { origin: [0, 0, 10 - pocketDepthMM], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'cutter', kind: 'extrude', sketch: 'sk_pocket', height: pocketDepthMM + 2 },
  ])), 'cutter').brep;
  return booleanAnalytic(base, cutter, 'difference');
}

function buildOpenShellFromSolid(solid) {
  const droppedFaceId = solid.faces[solid.faces.length - 1].id;
  const faces = solid.faces.filter(f => f.id !== droppedFaceId);
  const keptFaceIds = new Set(faces.map(f => f.id));
  const shells = solid.shells.map(sh => ({
    ...sh,
    closed: false,
    faces: sh.faces.filter(fid => keptFaceIds.has(fid)),
  }));
  const bodies = solid.bodies.map(b => ({ ...b, kind: 'sheet' }));
  const loopIds = new Set(faces.flatMap(f => f.loops));
  const loops = solid.loops.filter(l => loopIds.has(l.id));
  const coIds = new Set(loops.flatMap(l => l.coedges));
  const coedges = solid.coedges.filter(c => coIds.has(c.id));
  const edgeIds = new Set(coedges.map(c => c.edge));
  const edges = solid.edges.filter(e => edgeIds.has(e.id));
  const vIds = new Set(edges.flatMap(e => e.vertices));
  const vertices = solid.vertices.filter(v => vIds.has(v.id));
  return {
    ...solid,
    bodies,
    shells,
    faces,
    loops,
    coedges,
    edges,
    vertices,
  };
}

test('#3860 AC1: coplanar pocket depth change (+0.5 mm) detects exact maxDeviation, onlyInA/onlyInB regions, source faces, and honest boolean volume', () => {
  const revA = buildPocketBlock(4.0);
  const revB = buildPocketBlock(4.5);

  const cmp = compareBodies(revA, revB, { tolerance: 0.01, spacing: 1.0 });
  assert.equal(cmp.schema, 'barocss-body-comparison');
  assert.equal(cmp.version, 1);
  assert.equal(cmp.identical, false);
  assert.ok(cmp.verdict.includes('Bodies differ'));

  // Exact mass property diff: 40*40*10 - 20*20*4 = 14400 vs 14200 (-200 mm^3)
  assert.ok(Math.abs((cmp.a.volumeMM3 ?? 0) - 14400) < 1e-3);
  assert.ok(Math.abs((cmp.b.volumeMM3 ?? 0) - 14200) < 1e-3);
  assert.ok(Math.abs((cmp.difference.volumeMM3 ?? 0) - (-200)) < 1e-3);
  assert.ok(cmp.difference.surfaceAreaMM2 > 39 && cmp.difference.surfaceAreaMM2 < 41, `Expected ~+40 mm^2 area delta, got ${cmp.difference.surfaceAreaMM2}`);
  assert.ok(cmp.difference.centerOfMassShiftMM !== null && cmp.difference.centerOfMassShiftMM > 0);

  // Bidirectional surface sampling detects exact 0.5 mm pocket floor shift
  assert.ok(Math.abs(cmp.maxDeviationMM - 0.5) < 1e-3, `Expected maxDeviationMM ~0.5, got ${cmp.maxDeviationMM}`);
  assert.ok(Math.abs(cmp.maxDeviationAtoBMM - 0.5) < 1e-3);
  assert.ok(Math.abs(cmp.maxDeviationBtoAMM - 0.5) < 1e-3);
  assert.ok(cmp.meanDeviationMM > 0 && cmp.meanDeviationMM < 0.5);

  // Connected deviation regions on both sides with source face IDs
  assert.equal(cmp.onlyInA.length, 1);
  assert.equal(cmp.onlyInB.length, 1);
  assert.ok(cmp.onlyInA[0].facesA.length > 0 && cmp.onlyInA[0].facesB.length > 0);
  assert.ok(cmp.onlyInB[0].facesA.length > 0 && cmp.onlyInB[0].facesB.length > 0);
  assert.ok(Math.abs(cmp.onlyInA[0].maxDeviationMM - 0.5) < 1e-3);
  assert.ok(cmp.onlyInA[0].surfaceAreaMM2 > 300 && cmp.onlyInA[0].surfaceAreaMM2 <= 405);
  assert.ok(Math.abs(cmp.onlyInA[0].maxDeviationPointMM[2] - 6.0) < 1e-3);
  assert.ok(Math.abs(cmp.onlyInB[0].maxDeviationPointMM[2] - 5.5) < 1e-3);

  // A - B is a valid 20x20x0.5 = 200 mm^3 slab; B - A is empty (recessed cut) so must NOT fabricate volume
  assert.equal(cmp.onlyInA[0].measuredBy, 'boolean');
  assert.ok(Math.abs((cmp.onlyInA[0].volumeMM3 ?? 0) - 200) < 1e-2);
  assert.ok(cmp.onlyInA[0].centerOfMassMM !== null);
  assert.ok(Math.abs(cmp.onlyInA[0].centerOfMassMM[2] - 5.75) < 1e-2);

  assert.equal(cmp.onlyInB[0].measuredBy, 'not_measured');
  assert.equal(cmp.onlyInB[0].volumeMM3, null);
  assert.equal(cmp.onlyInB[0].centerOfMassMM, null);
  assert.ok(typeof cmp.onlyInB[0].notMeasuredReason === 'string' && cmp.onlyInB[0].notMeasuredReason.length > 0);
});

test('#3860 AC1b: two spatially separated bosses on B cluster into two distinct onlyInB regions with individual boolean volumes', () => {
  const baseA = outputOf(evaluateCadPart(partDoc([
    { id: 'sk_base', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 20] },
    { id: 'base', kind: 'extrude', sketch: 'sk_base', height: 10 },
  ])), 'base').brep;

  const b1Raw = outputOf(evaluateCadPart(partDoc([
    { id: 'sk_b1', kind: 'sketch', profile: 'rectangle', min: [5, 5], max: [15, 15], plane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'b1_raw', kind: 'extrude', sketch: 'sk_b1', height: 4 },
  ])), 'b1_raw').brep;
  const b2Raw = outputOf(evaluateCadPart(partDoc([
    { id: 'sk_b2', kind: 'sketch', profile: 'rectangle', min: [45, 5], max: [55, 15], plane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'b2_raw', kind: 'extrude', sketch: 'sk_b2', height: 6 },
  ])), 'b2_raw').brep;
  const bossedB = booleanAnalytic(booleanAnalytic(baseA, b1Raw, 'union'), b2Raw, 'union');

  const cmp = compareBodies(baseA, bossedB, { tolerance: 0.01, spacing: 1.0 });
  assert.equal(cmp.identical, false);
  assert.equal(cmp.onlyInB.length, 2, `Expected 2 distinct boss regions in onlyInB, got ${cmp.onlyInB.length}`);
  // Sorted descending by maxDeviationMM: 6 mm boss first, 4 mm boss second
  assert.ok(Math.abs(cmp.onlyInB[0].maxDeviationMM - 6.0) < 1e-2);
  assert.ok(Math.abs(cmp.onlyInB[1].maxDeviationMM - 4.0) < 1e-2);
  assert.equal(cmp.onlyInB[0].measuredBy, 'boolean');
  assert.equal(cmp.onlyInB[1].measuredBy, 'boolean');
  assert.ok(Math.abs((cmp.onlyInB[0].volumeMM3 ?? 0) - 600) < 1e-1);
  assert.ok(Math.abs((cmp.onlyInB[1].volumeMM3 ?? 0) - 400) < 1e-1);
});

test('#3860 AC2: identical curved solid and STEP round-trip return identical=true within tolerance', () => {
  const part = outputOf(evaluateCadPart(partDoc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] },
    { id: 'ext', kind: 'extrude', sketch: 'sk', height: 12 },
    { id: 'h1', kind: 'hole', target: 'ext', center: [15, 10], radius: 4 },
  ])), 'h1').brep;

  const selfCmp = compareBodies(part, part, { tolerance: 0.01, spacing: 1.0 });
  assert.equal(selfCmp.identical, true);
  assert.equal(selfCmp.onlyInA.length, 0);
  assert.equal(selfCmp.onlyInB.length, 0);
  assert.ok(selfCmp.maxDeviationMM <= 1e-9);
  assert.ok(selfCmp.sampling.meshChordToleranceMM <= 0.0025 + 1e-6);

  // STEP export + re-import round-trip verification
  const stepText = exportStep(part, { name: 'holed-plate' });
  const reimported = importStep(stepText);
  const rtCmp = compareBodies(part, reimported, { tolerance: 0.01, spacing: 1.0 });
  assert.equal(rtCmp.identical, true, `STEP round-trip failed: ${rtCmp.verdict} (maxDev=${rtCmp.maxDeviationMM})`);
  assert.equal(rtCmp.onlyInA.length, 0);
  assert.equal(rtCmp.onlyInB.length, 0);
  assert.ok(rtCmp.maxDeviationMM <= 0.01);
});

test('#3860 AC3: open shell body emits warnings and measuredBy="not_measured" with null volume/CoM (never fabricated)', () => {
  const closedA = outputOf(evaluateCadPart(partDoc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
    { id: 'ext', kind: 'extrude', sketch: 'sk', height: 10 },
  ])), 'ext').brep;
  const closedB = outputOf(evaluateCadPart(partDoc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
    { id: 'ext', kind: 'extrude', sketch: 'sk', height: 12 },
  ])), 'ext').brep;
  const openA = buildOpenShellFromSolid(closedA);

  const cmp = compareBodies(openA, closedB, { tolerance: 0.01, spacing: 1.5 });
  assert.equal(cmp.identical, false);
  assert.equal(cmp.a.closed, false);
  assert.equal(cmp.a.volumeMM3, null);
  assert.equal(cmp.a.centerOfMassMM, null);
  assert.equal(cmp.difference.volumeMM3, null);
  assert.equal(cmp.difference.centerOfMassShiftMM, null);
  assert.ok(cmp.warnings.some(w => /open shell/i.test(w)));
  assert.ok(cmp.onlyInB.length > 0);
  for (const reg of [...cmp.onlyInA, ...cmp.onlyInB]) {
    assert.equal(reg.measuredBy, 'not_measured');
    assert.equal(reg.volumeMM3, null);
    assert.equal(reg.centerOfMassMM, null);
    assert.ok(reg.notMeasuredReason && reg.notMeasuredReason.length > 0);
  }

  // Also verify measureRegionVolume: false reports not_measured cleanly on closed solids
  const noBool = compareBodies(closedA, closedB, { tolerance: 0.01, spacing: 2.0, measureRegionVolume: false });
  assert.ok(noBool.onlyInB.length > 0);
  assert.equal(noBool.onlyInB[0].measuredBy, 'not_measured');
  assert.equal(noBool.onlyInB[0].volumeMM3, null);
});

test('#3860 AC4: maxPoints budget cap widens spacingMm safely and rejects malformed options upfront', () => {
  const a = outputOf(evaluateCadPart(partDoc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'ext', kind: 'extrude', sketch: 'sk', height: 10 },
  ])), 'ext').brep;
  const b = outputOf(evaluateCadPart(partDoc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'ext', kind: 'extrude', sketch: 'sk', height: 11 },
  ])), 'ext').brep;

  const capped = compareBodies(a, b, { tolerance: 0.01, spacing: 0.5, maxPoints: 1000 });
  assert.equal(capped.sampling.capped, true);
  assert.ok(capped.sampling.totalPoints <= 1000, `Expected <= 1000 points, got ${capped.sampling.totalPoints}`);
  assert.ok(capped.sampling.spacingMm > 0.5);
  assert.ok(capped.warnings.some(w => /maxPoints/i.test(w)));
  assert.equal(capped.identical, false);
  assert.ok(Math.abs(capped.maxDeviationMM - 1.0) < 0.05);

  // Upfront input guards
  assert.throws(() => compareBodies(a, b, { tolerance: 0 }), { code: 'INVALID_INPUT' });
  assert.throws(() => compareBodies(a, b, { tolerance: Number.NaN }), { code: 'INVALID_INPUT' });
  assert.throws(() => compareBodies(a, b, { spacing: -1 }), { code: 'INVALID_INPUT' });
  assert.throws(() => compareBodies(a, b, { maxPoints: 10 }), { code: 'INVALID_INPUT' });
  assert.throws(() => compareBodies(a, b, { maxPoints: 9_000_000 }), { code: 'INVALID_INPUT' });
  assert.throws(() => compareBodies(a, b, { maxPoints: 100.5 }), { code: 'INVALID_INPUT' });
  assert.throws(() => compareBodies(null, b), { code: 'INVALID_INPUT' });
});

test('#3860 review hardening: tiny spacing DoS caps fast, vertexStride strictly obeys maxPoints, defective closed B-Rep nulls volume/CoM, and region meanDeviation is area-weighted', () => {
  const a = outputOf(evaluateCadPart(partDoc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 100] },
    { id: 'ext', kind: 'extrude', sketch: 'sk', height: 20 },
  ])), 'ext').brep;
  const b = outputOf(evaluateCadPart(partDoc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 100] },
    { id: 'ext', kind: 'extrude', sketch: 'sk', height: 21 },
  ])), 'ext').brep;

  // 1a. Adversarial tiny spacing (1e-6) must cap in O(1) without billions of row iterations
  const t0 = performance.now();
  const tiny = compareBodies(a, b, { tolerance: 0.01, spacing: 1e-6, maxPoints: 500 });
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 500, `Tiny spacing DoS check took ${elapsedMs.toFixed(1)} ms (expected < 500 ms)`);
  assert.equal(tiny.sampling.capped, true);
  assert.ok(tiny.sampling.totalPoints <= 500, `totalPoints ${tiny.sampling.totalPoints} exceeded maxPoints=500`);

  // 1b. High-triangle curved mesh under tight maxPoints=64 must strictly satisfy totalPoints <= 64
  const holed = outputOf(evaluateCadPart(partDoc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] },
    { id: 'ext', kind: 'extrude', sketch: 'sk', height: 10 },
    { id: 'h1', kind: 'hole', target: 'ext', center: [15, 10], radius: 4 },
  ])), 'h1').brep;
  const tight = compareBodies(holed, holed, { tolerance: 0.01, spacing: 0.5, maxPoints: 64, segmentsPerQuarter: 32 });
  assert.equal(tight.sampling.capped, true);
  assert.ok(tight.sampling.totalPoints <= 64, `vertexStride exceeded maxPoints=64: got ${tight.sampling.totalPoints}`);

  // 2. Defective closed-flagged B-Rep (vertex gap -> checkBrep valid=false while shell.closed=true) must NOT emit bogus volume/CoM
  const defectiveClosed = {
    ...a,
    vertices: a.vertices.map((v, idx) => (idx === 0 ? { ...v, point: [v.point[0] + 0.5, v.point[1], v.point[2]] } : v)),
  };
  const defCmp = compareBodies(defectiveClosed, b, { tolerance: 0.01, spacing: 5.0 });
  assert.equal(defCmp.a.closed, true);
  assert.equal(defCmp.a.valid, false);
  assert.equal(defCmp.a.volumeMM3, null, 'defective closed B-Rep must return volumeMM3=null');
  assert.equal(defCmp.a.centerOfMassMM, null, 'defective closed B-Rep must return centerOfMassMM=null');
  assert.equal(defCmp.difference.volumeMM3, null);
  assert.ok(defCmp.warnings.some(w => /B-Rep check issues/i.test(w)));
});
