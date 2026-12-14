import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  booleanAnalytic,
  checkBrep,
  evaluateCadPart,
  outputOf,
} from '../dist/index.js';
import { finishBrepEdges } from '../dist/blend/edge-finish.js';
import {
  GlobalKernelOpShadowHarness,
  KernelOpShadowHarness,
  runShadowBoolean,
  runShadowCarve,
  runShadowFillet,
} from '../dist/plugin/index.js';

function makeBox(dx, dy, dz) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [dx, dy] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: dz },
    ],
  });
  return outputOf(snap, 'b').brep;
}

function verticalEdgeNames(brep) {
  return brep.edges
    .filter((e) => {
      const v0 = brep.vertices.find((v) => v.id === e.vertices[0]);
      const v1 = brep.vertices.find((v) => v.id === e.vertices[1]);
      return v0 && v1 && Math.abs(v0.point[0] - v1.point[0]) < 1e-6 && Math.abs(v0.point[1] - v1.point[1]) < 1e-6;
    })
    .map((e) => e.name ?? e.id);
}

test('#3596: missing small 4xR1 fillets on 90x64x10 plate (0.015% vol drift) is BLOCKED instead of falsely promoted', () => {
  const plate = makeBox(90, 64, 10);
  const vEdges = verticalEdgeNames(plate);
  assert.equal(vEdges.length, 4);

  const harness = new KernelOpShadowHarness({ mode: 'shadow-compare' });
  // Candidate skips all 4 R=1 fillets -> ~8.58 mm³ (0.015%) volume drift & missing 4 fillet faces!
  const outcome = runShadowFillet(
    { brep: plate, op: 'fillet', edges: vEdges, radius: 1 },
    {
      harness,
      candidate: {
        id: 'exp.fillet.missed-small-r1',
        op: 'fillet',
        execute: (inp) => inp.brep,
      },
    },
  );

  assert.equal(outcome.usedCandidate, false, 'shadow-compare MUST return safe baseline');
  assert.equal(checkBrep(outcome.result, { strict: true }).valid, true);
  assert.equal(outcome.result.faces.length, 10, 'baseline filleted plate must have 6 + 4 = 10 faces');
  assert.notEqual(outcome.report?.verdict, 'PROMOTE_CANDIDATE', 'missing 4xR1 fillets must NEVER promote');
  assert.ok(
    outcome.report?.verdict === 'BLOCKED_VOLUME_DRIFT' || outcome.report?.verdict === 'BLOCKED_TOPOLOGY_DRIFT',
    `expected volume or topology block, got ${String(outcome.report?.verdict)}`,
  );

  const gate = harness.evaluatePromotionGate('exp.fillet.missed-small-r1');
  assert.equal(gate.promoted, false);
  assert.equal(gate.verdict, 'BLOCKED');
  assert.ok(gate.reasons.length > 0);
});

test('#3596: live runShadowBoolean & runShadowCarve route real ops, accumulate reports, enforce corpus certification for override, and serialize JSON', () => {
  const boxA = makeBox(30, 20, 10);
  const boxB = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [15, 10], radius: 4 },
      { id: 'c', kind: 'extrude', sketch: 'sk', height: 20 },
    ],
  });
  const cyl = outputOf(boxB, 'c').brep;

  const harness = new KernelOpShadowHarness({
    mode: 'shadow-compare',
    requireCorpusCertificationForOverride: true,
  });

  // Register external experimental boolean candidate
  const unregisterBool = harness.registerCandidate({
    id: 'exp.boolean.exact-v2',
    op: 'boolean',
    channel: 'experimental',
    execute: (inp) => booleanAnalytic(inp.a, inp.b, inp.op),
  });

  // 1. Uncertified candidate in override mode MUST be refused and fall back to baseline
  const uncertOverride = runShadowBoolean(
    { a: boxA, b: cyl, op: 'difference' },
    { harness, mode: 'override' },
  );
  assert.equal(uncertOverride.usedCandidate, false, 'uncertified candidate must not override baseline');
  assert.match(uncertOverride.overrideBlockedReason ?? '', /not corpus-certified/i);
  assert.equal(uncertOverride.report?.verdict, 'PROMOTE_CANDIDATE');
  assert.equal(uncertOverride.report?.faceCountDelta, 0);
  assert.equal(uncertOverride.report?.edgeCountDelta, 0);
  assert.ok((uncertOverride.report?.maxVertexHausdorffMm ?? 99) < 1e-6);
  assert.equal(uncertOverride.report?.topoKeyStabilityRatio, 1);

  // 2. Run promotion gate -> certifies candidate -> override now succeeds!
  const decision = harness.evaluatePromotionGate('exp.boolean.exact-v2', {
    minRuns: 1,
    requiredManifoldPassRate: 1,
    minTopoKeyStabilityRatio: 1,
    certifyOnPromote: true,
  });
  assert.equal(decision.promoted, true);
  assert.equal(decision.verdict, 'PROMOTE');
  assert.equal(harness.isCorpusCertified('exp.boolean.exact-v2'), true);

  const certOverride = runShadowBoolean(
    { a: boxA, b: cyl, op: 'difference' },
    { harness, mode: 'override' },
  );
  assert.equal(certOverride.usedCandidate, true, 'corpus-certified candidate may run in override mode');
  assert.equal(checkBrep(certOverride.result, { strict: true }).valid, true);
  unregisterBool();
  assert.equal(harness.listCandidates('boolean').length, 0);

  // 3. Real silhouette carve routed cleanly through shadow-compare
  const carveOutcome = runShadowCarve(
    {
      views: [
        {
          plane: 'xy',
          outer: [
            { kind: 'line', start: [0, 0], end: [20, 0] },
            { kind: 'line', start: [20, 0], end: [20, 20] },
            { kind: 'line', start: [20, 20], end: [0, 20] },
            { kind: 'line', start: [0, 20], end: [0, 0] },
          ],
        },
        {
          plane: 'xz',
          outer: [
            { kind: 'line', start: [0, 0], end: [20, 0] },
            { kind: 'line', start: [20, 0], end: [20, 12] },
            { kind: 'line', start: [20, 12], end: [0, 12] },
            { kind: 'line', start: [0, 12], end: [0, 0] },
          ],
        },
      ],
    },
    {
      harness,
      candidate: {
        id: 'exp.carve.slower-blocker',
        op: 'carve',
        minSpeedupRatio: 1000, // deliberately impossible speedup threshold to verify speed gate
        execute: (inp) => ({ brep: makeBox(20, 20, 12), viewCount: inp.views.length, softFilletApplied: false }),
      },
    },
  );
  assert.equal(carveOutcome.usedCandidate, false);
  assert.equal(checkBrep(carveOutcome.result.brep, { strict: true }).valid, true);
  assert.ok(carveOutcome.report);

  // 4. JSON export/import persistence roundtrip
  const exported = harness.exportReportsJson();
  const rehydrated = new KernelOpShadowHarness();
  const count = rehydrated.importReportsJson(exported);
  assert.equal(count, harness.getReports().length);
  assert.equal(rehydrated.summarizeCandidate('exp.boolean.exact-v2').manifoldPassRate, 1);

  // 5. GlobalKernelOpShadowHarness singleton enforces corpus certification on override
  GlobalKernelOpShadowHarness.clearReports();
  const disposeGlobal = GlobalKernelOpShadowHarness.registerCandidate({
    id: 'exp.global.fillet',
    op: 'fillet',
    execute: (inp) => finishBrepEdges(inp.brep, inp.edges, inp.radius, inp.op, inp.id ?? 'shadow_fillet'),
  });
  try {
    const plate = makeBox(40, 30, 10);
    const vEdges = verticalEdgeNames(plate).slice(0, 1);
    const globalOut = runShadowFillet({ brep: plate, op: 'fillet', edges: vEdges, radius: 2 });
    assert.equal(globalOut.usedCandidate, false);
    assert.equal(globalOut.report?.verdict, 'PROMOTE_CANDIDATE');
  } finally {
    disposeGlobal();
    GlobalKernelOpShadowHarness.clearReports();
  }
});

test('#3596: check-shadow-promotion.mjs CLI exits 0 for promoted candidates and exits 1 for blocked candidates', () => {
  const plate = makeBox(60, 40, 10);
  const vEdges = verticalEdgeNames(plate);
  const harness = new KernelOpShadowHarness({ mode: 'shadow-compare' });

  // Good candidate: identical result
  runShadowFillet(
    { brep: plate, op: 'fillet', edges: vEdges, radius: 1 },
    {
      harness,
      candidate: {
        id: 'exp.cli.good',
        op: 'fillet',
        execute: (inp) => finishBrepEdges(inp.brep, inp.edges, inp.radius, inp.op, inp.id ?? 'shadow_fillet'),
      },
    },
  );

  // Bad candidate: drops fillets
  runShadowFillet(
    { brep: plate, op: 'fillet', edges: vEdges, radius: 1 },
    {
      harness,
      candidate: {
        id: 'exp.cli.bad',
        op: 'fillet',
        execute: (inp) => inp.brep,
      },
    },
  );

  const scriptPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'check-shadow-promotion.mjs');
  const tmpDir = mkdtempSync(join(tmpdir(), 'barocss-shadow-gate-'));
  const reportFile = join(tmpDir, 'reports.json');
  try {
    writeFileSync(reportFile, harness.exportReportsJson(), 'utf8');

    // Good candidate -> exit 0 + ok: true
    const passOut = execFileSync(process.execPath, [scriptPath, reportFile, '--candidate', 'exp.cli.good', '--json'], {
      encoding: 'utf8',
    });
    const passJson = JSON.parse(passOut);
    assert.equal(passJson.ok, true);
    assert.equal(passJson.decisions[0].verdict, 'PROMOTE');

    // Bad candidate -> exit 1 + ok: false
    let failedCode = 0;
    let failedStdout = '';
    try {
      execFileSync(process.execPath, [scriptPath, reportFile, '--candidate', 'exp.cli.bad', '--json'], {
        encoding: 'utf8',
      });
    } catch (err) {
      failedCode = err.status ?? 1;
      failedStdout = String(err.stdout ?? '');
    }
    assert.equal(failedCode, 1);
    const failJson = JSON.parse(failedStdout);
    assert.equal(failJson.ok, false);
    assert.equal(failJson.decisions[0].verdict, 'BLOCKED');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
