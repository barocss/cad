import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECK_PROVENANCE_REGISTRY,
  buildBrepReadinessChecks,
  buildDfmReadinessChecks,
  buildEvidenceReport,
  buildExportReadinessCheck,
  buildMeshReadinessChecks,
  checkBrep,
  createEvidenceCheck,
  diagnoseMesh,
  evaluateManufacturingReadiness,
  isEvidenceError,
  listCheckProvenanceChecklist,
  readinessReportToEvidenceReport,
  resolveRegisteredCheckProvenance,
  tessellateBrep,
  verifyEvidenceReportFreshness,
} from '../dist/index.js';
import { createBoxBrep } from '../dist/api/index.js';

function makeClosedCubeMesh() {
  const box = createBoxBrep(20, 20, 20);
  const tess = tessellateBrep(box);
  return { positions: tess.positions, indices: tess.indices, brep: box };
}

function makeOpenCubeMeshWithHole() {
  const { positions, indices } = makeClosedCubeMesh();
  // Remove 2 triangles from one face so the mesh has an explicit open hole loop.
  const trimmed = indices.slice(0, indices.length - 6);
  return { positions, indices: trimmed };
}

test('mesh with hole vs closed solid receive distinct readiness verdicts with direct defect identifiers', () => {
  const closed = makeClosedCubeMesh();
  const closedDiag = diagnoseMesh(closed.positions, closed.indices);
  assert.equal(closedDiag.closed, true);
  assert.equal(closedDiag.holes.length, 0);

  const open = makeOpenCubeMeshWithHole();
  const openDiag = diagnoseMesh(open.positions, open.indices);
  assert.equal(openDiag.closed, false);
  assert.ok(openDiag.holes.length >= 1, `expected >= 1 open hole, got ${openDiag.holes.length}`);

  const brepCheck = checkBrep(closed.brep, { strict: true });
  const readyReport = evaluateManufacturingReadiness({
    target: 'solid_cube.bcad',
    checks: [
      ...buildBrepReadinessChecks([{ key: 'cube', valid: brepCheck.valid, issueCount: brepCheck.issues.length }]),
      ...buildMeshReadinessChecks(closedDiag, { targetId: 'mesh:closed_cube' }),
      buildExportReadinessCheck({ format: 'stl', valid: true, targetId: 'mesh:closed_cube', bytes: 684 }),
    ],
  });
  assert.equal(readyReport.verdict, 'ready');
  assert.equal(readyReport.ready, true);
  assert.equal(readyReport.failedChecks.length, 0);
  assert.equal(readyReport.notRunChecks.length, 0);
  assert.equal(readyReport.score.baseScore, 100);
  assert.equal(readyReport.score.finalScore, 100);
  assert.equal(readyReport.score.totalDeducted, 0);
  assert.deepEqual(readyReport.score.deductions, []);
  assert.equal(readyReport.byProvenance.verified_tool.pass, 5);
  assert.equal(readyReport.byProvenance.heuristic.total, 0);

  const holeReport = evaluateManufacturingReadiness({
    target: 'open_cube.stl',
    checks: [
      ...buildBrepReadinessChecks(null, { applicable: false, targetId: 'mesh:open_cube' }),
      ...buildMeshReadinessChecks(openDiag, { targetId: 'mesh:open_cube' }),
      buildExportReadinessCheck({ format: 'stl', valid: true, targetId: 'mesh:open_cube', bytes: 584 }),
    ],
  });
  assert.equal(holeReport.verdict, 'not_ready');
  assert.equal(holeReport.ready, false);
  assert.equal(holeReport.failedChecks.length, 1);
  assert.equal(holeReport.failedChecks[0].checkId, 'mesh_watertight');
  assert.equal(holeReport.failedChecks[0].targetId, 'mesh:open_cube');
  assert.ok(holeReport.failedChecks[0].defectIds?.includes('mesh:open_cube#hole:0'));
  assert.equal(holeReport.score.baseScore, 100);
  assert.equal(holeReport.score.totalDeducted, 30);
  assert.equal(holeReport.score.finalScore, 70);
  assert.equal(holeReport.score.deductions.length, 1);
  assert.equal(holeReport.score.deductions[0].checkId, 'mesh_watertight');
  assert.equal(holeReport.score.deductions[0].pointsDeducted, 30);
  assert.equal(holeReport.score.deductions[0].targetId, 'mesh:open_cube');
  assert.ok(holeReport.score.deductions[0].defectIds?.includes('mesh:open_cube#hole:0'));
});

test('disabling a required check marks it not_run and prevents a ready verdict', () => {
  const closed = makeClosedCubeMesh();
  const brepCheck = checkBrep(closed.brep, { strict: true });

  const report = evaluateManufacturingReadiness({
    target: 'cube_mesh_disabled.bcad',
    checks: [
      ...buildBrepReadinessChecks([{ key: 'cube', valid: brepCheck.valid, issueCount: brepCheck.issues.length }]),
      ...buildMeshReadinessChecks(null, { enabled: false, targetId: 'body:cube' }),
      buildExportReadinessCheck({ format: 'stl', valid: true, targetId: 'body:cube', bytes: 684 }),
    ],
  });

  assert.equal(report.verdict, 'incomplete');
  assert.equal(report.ready, false);
  assert.equal(report.counts.not_run, 3);
  assert.deepEqual(
    report.notRunChecks.map(c => c.checkId),
    ['mesh_watertight', 'mesh_manifold', 'mesh_self_intersections'],
  );
  assert.equal(report.byProvenance.verified_tool.not_run, 3);
  assert.equal(report.byProvenance.verified_tool.pass, 2);
  // Every deduction is explicitly itemized
  const sumDeductions = report.score.deductions.reduce((acc, d) => acc + d.pointsDeducted, 0);
  assert.equal(sumDeductions, report.score.totalDeducted);
  assert.equal(report.score.finalScore, Math.max(0, 100 - sumDeductions));
  assert.equal(report.score.deductions.length, 3);
});

test('unclassified checks default to heuristic and heuristic-only passes cannot produce a ready verdict', () => {
  const readiness = evaluateManufacturingReadiness({
    target: 'heuristic_only.bcad',
    checks: [
      {
        id: 'custom_overhang_rule',
        name: 'Custom Overhang Rule',
        category: 'custom',
        status: 'pass',
        // provenance intentionally omitted -> defaults to heuristic
        evidence: { metrics: { maxOverhangDeg: 38 }, targetId: 'body:bracket' },
      },
      {
        id: 'custom_boss_ratio',
        name: 'Custom Boss Aspect Heuristic',
        category: 'custom',
        status: 'pass',
        provenance: { kind: 'heuristic', note: 'Rule-of-thumb 3:1 ratio' },
        evidence: { metrics: { aspectRatio: 2.1 }, targetId: 'body:bracket' },
      },
    ],
  });

  assert.equal(readiness.verdict, 'unverified_heuristics_only');
  assert.equal(readiness.ready, false);
  assert.equal(readiness.checks[0].provenance.kind, 'heuristic');
  assert.equal(readiness.checks[0].provenanceDeclared, false);
  assert.deepEqual(readiness.unclassifiedCheckIds, ['custom_overhang_rule']);
  assert.equal(readiness.byProvenance.heuristic.pass, 2);
  assert.equal(readiness.byProvenance.verified_tool.pass, 0);
  assert.equal(readiness.byProvenance.cited_standard.pass, 0);

  // EvidenceReport also defaults omitted provenance to heuristic and reports hasAuthoritativePass: false
  const ev = buildEvidenceReport({
    checkerVersion: 'test@1',
    surface: 'validator',
    inputs: { docRevision: 'rev-1' },
    checks: [
      {
        id: 'undeclared_check',
        name: 'Undeclared Check',
        status: 'PASS',
        observation: { metric: 'ratio', observed: 1.5 },
      },
    ],
  });
  assert.equal(ev.checks[0].provenance.kind, 'heuristic');
  assert.equal(ev.checks[0].provenanceDeclared, false);
  assert.deepEqual(ev.provenance.unclassifiedIds, ['undeclared_check']);
  assert.equal(ev.provenance.byClass.heuristic.passed, 1);
  assert.equal(ev.provenance.byClass.verified_tool.passed, 0);
  assert.equal(ev.provenance.hasAuthoritativePass, false);
});

test('cited_standard checks enforce citation + applicabilityRange and return out_of_scope outside range', () => {
  // Missing citation or applicabilityRange must throw Evidence [INVALID_INPUT]
  assert.throws(
    () => createEvidenceCheck({
      id: 'missing_citation',
      name: 'Missing Citation',
      status: 'PASS',
      observation: { metric: 'd', observed: 10 },
      provenance: { kind: 'cited_standard', applicabilityRange: { parameter: 'd', min: 1, max: 100 } },
    }),
    err => isEvidenceError(err) && err.code === 'INVALID_INPUT',
  );
  assert.throws(
    () => createEvidenceCheck({
      id: 'missing_range',
      name: 'Missing Range',
      status: 'PASS',
      observation: { metric: 'd', observed: 10 },
      provenance: { kind: 'cited_standard', citation: 'ISO-286-1:2010' },
    }),
    err => isEvidenceError(err) && err.code === 'INVALID_INPUT',
  );

  // Input OUTSIDE applicabilityRange (0.2 mm < min 0.8 mm) MUST return out_of_scope instead of pass
  const dfmOutOfRange = buildDfmReadinessChecks(
    {
      bodyKey: 'micro_wall',
      minWallThresholdMM: 0.4,
      globalMinThicknessMM: 0.2,
      passedMinWall: true, // even if caller claimed pass, applicability range overrides to out_of_scope!
      unreachableFeatureCount: 0,
      criticalCncIssueCount: 0,
    },
    {
      wallCitation: 'ISO-ASTM-52910:2018',
      wallApplicabilityRange: { parameter: 'wall_thickness_mm', min: 0.8, max: 12.0, unit: 'mm' },
    },
  );
  const outReport = evaluateManufacturingReadiness({
    target: 'micro_part.bcad',
    checks: dfmOutOfRange,
  });
  assert.equal(outReport.verdict, 'incomplete');
  assert.equal(outReport.ready, false);
  const wallItem = outReport.checks.find(c => c.id === 'dfm_wall_thickness');
  assert.equal(wallItem?.status, 'out_of_scope');
  assert.equal(wallItem?.provenance.kind, 'cited_standard');
  assert.equal(wallItem?.provenance.citation, 'ISO-ASTM-52910:2018');
  assert.equal(outReport.byProvenance.cited_standard.out_of_scope, 1);
  assert.equal(outReport.byProvenance.cited_standard.pass, 0);
  assert.equal(outReport.byProvenance.verified_tool.pass, 1);
  assert.equal(outReport.outOfScopeChecks.length, 1);
  assert.equal(outReport.outOfScopeChecks[0].checkId, 'dfm_wall_thickness');

  // EvidenceCheckEntry ALSO demotes out-of-range cited_standard PASS -> SKIP + outOfScope: true
  const evOut = buildEvidenceReport({
    checkerVersion: 'iso-fit@1',
    surface: 'validator',
    inputs: { docRevision: 'rev-2' },
    checks: [
      {
        id: 'iso_fit',
        name: 'ISO 286-1 Shaft Fit',
        status: 'PASS',
        observation: { metric: 'clearance_mm', observed: 0.02 },
        provenance: {
          kind: 'cited_standard',
          citation: 'ISO-286-1:2010',
          applicabilityRange: { parameter: 'nominal_diameter_mm', min: 1, max: 3150, unit: 'mm', observedInput: 5000 },
        },
      },
    ],
  });
  assert.equal(evOut.checks[0].status, 'SKIP');
  assert.equal(evOut.checks[0].outOfScope, true);
  assert.equal(evOut.provenance.byClass.cited_standard.passed, 0);
  assert.equal(evOut.provenance.byClass.cited_standard.outOfScope, 1);
  assert.deepEqual(evOut.provenance.outOfScopeIds, ['iso_fit']);

  // Input INSIDE applicabilityRange passes and counts as authoritative pass -> verdict: 'ready'
  const inRangeReport = evaluateManufacturingReadiness({
    target: 'standard_part.bcad',
    checks: [
      {
        id: 'iso_fit_clearance',
        name: 'ISO 286-1 H7/g6 Fit',
        category: 'custom',
        status: 'pass',
        provenance: {
          kind: 'cited_standard',
          citation: 'ISO-286-1:2010',
          applicabilityRange: { parameter: 'nominal_diameter_mm', min: 1, max: 3150, unit: 'mm', observedInput: 25 },
        },
        evidence: { metrics: { clearanceMM: 0.02 }, targetId: 'body:shaft' },
      },
    ],
  });
  assert.equal(inRangeReport.verdict, 'ready');
  assert.equal(inRangeReport.ready, true);
  assert.equal(inRangeReport.byProvenance.cited_standard.pass, 1);

  // Bridge to EvidenceReport + strict gate alignment + freshness verification
  const bridged = readinessReportToEvidenceReport(outReport, {
    checkerVersion: 'readiness@1',
    surface: 'validator',
    inputs: { docRevision: 'rev-micro' },
    strict: true,
  });
  assert.deepEqual(bridged.provenance.outOfScopeIds, ['dfm_wall_thickness']);
  assert.equal(bridged.gate.passed, false, 'strict EvidenceReport gate MUST fail when a cited_standard check is out_of_scope');
  assert.ok(bridged.gate.blockingChecks.includes('dfm_wall_thickness'));
  assert.equal(verifyEvidenceReportFreshness(bridged, { inputs: { docRevision: 'rev-micro' } }).fresh, true);
  assert.equal(verifyEvidenceReportFreshness(bridged, { inputs: { docRevision: 'rev-changed' } }).fresh, false);
});

test('input validation, non-finite metric guards, NaN B-Rep gap, and all-not_applicable suite verdict', () => {
  // Missing / non-array checks throws structured KernelError('INVALID_INPUT'), never raw TypeError
  assert.throws(
    () => evaluateManufacturingReadiness({ target: 'bad', checks: null }),
    err => isEvidenceError(err) && err.code === 'INVALID_INPUT',
  );
  assert.throws(
    () => evaluateManufacturingReadiness({ target: 'bad', checks: undefined }),
    err => isEvidenceError(err) && err.code === 'INVALID_INPUT',
  );

  // Non-finite numeric metric (NaN / Infinity) is rejected with structured KernelError('INVALID_INPUT')
  assert.throws(
    () => evaluateManufacturingReadiness({
      target: 'nan_metric',
      checks: [{
        id: 'wall_nan',
        name: 'Wall Check',
        category: 'dfm',
        status: 'pass',
        provenance: { kind: 'verified_tool', tool: 'solver' },
        evidence: { metrics: { minWallMM: Number.NaN }, targetId: 'body:p1' },
      }],
    }),
    err => isEvidenceError(err) && err.code === 'INVALID_INPUT',
  );
  assert.throws(
    () => evaluateManufacturingReadiness({
      target: 'inf_metric',
      checks: [{
        id: 'wall_inf',
        name: 'Wall Check',
        category: 'dfm',
        status: 'pass',
        provenance: { kind: 'verified_tool', tool: 'solver' },
        evidence: { metrics: { minWallMM: Number.POSITIVE_INFINITY }, targetId: 'body:p1' },
      }],
    }),
    err => isEvidenceError(err) && err.code === 'INVALID_INPUT',
  );

  // buildBrepReadinessChecks guards NaN maximumVertexGap -> fails cleanly instead of passing or crashing
  const nanGapChecks = buildBrepReadinessChecks([
    { key: 'broken_gap', valid: true, issueCount: 0, maximumVertexGap: Number.NaN },
  ]);
  const nanGapReport = evaluateManufacturingReadiness({ target: 'nan_gap.bcad', checks: nanGapChecks });
  assert.equal(nanGapReport.verdict, 'not_ready');
  assert.equal(nanGapReport.failedChecks[0].checkId, 'brep_manifold');
  assert.ok(nanGapReport.failedChecks[0].defectIds?.includes('body:broken_gap#non_finite_vertex_gap'));

  // All-not_applicable suite returns verdict: 'incomplete' (not 'unverified_heuristics_only')
  const allNaReport = evaluateManufacturingReadiness({
    target: 'all_na.stl',
    checks: [
      ...buildBrepReadinessChecks(null, { applicable: false, targetId: 'mesh:all_na' }),
      ...buildDfmReadinessChecks(null, { applicable: false, targetId: 'mesh:all_na' }),
    ],
  });
  assert.equal(allNaReport.verdict, 'incomplete');
  assert.equal(allNaReport.ready, false);
  assert.match(allNaReport.summary, /0 checks passed/);
});

test('retroactive provenance registry classifies existing checks and defaults unknown checks to heuristic', () => {
  const checklist = listCheckProvenanceChecklist();
  assert.ok(checklist.length >= 10);
  assert.equal(CHECK_PROVENANCE_REGISTRY.brep.provenance.kind, 'verified_tool');
  assert.equal(resolveRegisteredCheckProvenance('mesh_watertight').kind, 'verified_tool');
  assert.equal(resolveRegisteredCheckProvenance('dfm_wall_thickness').kind, 'verified_tool');
  assert.equal(resolveRegisteredCheckProvenance('iso_fit_clearance').kind, 'cited_standard');
  assert.equal(resolveRegisteredCheckProvenance('dfm_overhang').kind, 'heuristic');
  assert.equal(resolveRegisteredCheckProvenance('brand_new_unclassified_check').kind, 'heuristic');
});
