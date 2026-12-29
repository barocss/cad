import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EVIDENCE_CONTRACT_VERSION,
  EVIDENCE_GAP_KINDS,
  EVIDENCE_STATUS_SEMANTICS,
  EVIDENCE_STATUSES,
  assertNoStatusPromotion,
  buildEvidenceReport,
  buildOracleEvidenceReport,
  classifyMcpEvidenceEnvelope,
  createEvidenceCheck,
  createFrozenB01B05B06B09Manifest,
  encodeBinaryStl,
  isEvidenceError,
  qualificationToEvidenceReport,
  tessellateBrep,
  verifyEvidenceReportFreshness,
  verifyMultiAgentWebMcpDelivery,
} from '@barocss/cad';
import { createBoxBrep } from '@barocss/cad/api';
import { part } from '@barocss/cad-model/api';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { encodeStudioFile } from '@barocss/cad-model/engine/container';
import {
  CORE_MCP_TOOL_NAMES,
  OPERATOR_TICKET_MCP_TOOL_NAMES,
  OPERATOR_TICKET_REFUSAL_CODES,
  buildCommandsSchemas,
  checkDocument,
  createMcpDispatcher,
  runCli,
} from '../src/index.ts';

function validBoxDoc(): StudioDoc {
  return part('box').box({ w: 40, d: 30, h: 10 }).doc;
}

function failingRequirementDoc(): StudioDoc {
  return {
    ...validBoxDoc(),
    requirements: [
      {
        id: 'R1',
        source: 'Part height >= 25 mm',
        hard: true,
        check: { op: '>=', query: { fn: 'bbox', axis: 'z' }, value: 25, unit: 'mm' },
      },
    ],
  };
}

function unevaluableBrokenDoc(): StudioDoc {
  return {
    ...emptyDoc(),
    nodes: [
      { kind: 'extrude', id: 'bad', sketch: 99, height: 10 },
    ],
  } as unknown as StudioDoc;
}

test('5-state evidence vocabulary forbids unobserved PASS and blocks promoting NOT_RUN/SKIP/ERROR/FAIL to PASS', () => {
  assert.deepEqual([...EVIDENCE_STATUSES], ['PASS', 'FAIL', 'SKIP', 'ERROR', 'NOT_RUN']);
  assert.deepEqual([...EVIDENCE_GAP_KINDS], ['cannot_measure', 'cannot_build', 'not_attempted', 'failed']);

  // Semantics invariants
  assert.equal(EVIDENCE_STATUS_SEMANTICS.PASS.canPromoteToPass, true);
  assert.equal(EVIDENCE_STATUS_SEMANTICS.PASS.isGeometricResult, true);
  assert.equal(EVIDENCE_STATUS_SEMANTICS.FAIL.isGeometricResult, true);
  assert.equal(EVIDENCE_STATUS_SEMANTICS.SKIP.canPromoteToPass, false);
  assert.equal(EVIDENCE_STATUS_SEMANTICS.SKIP.isGeometricResult, false);
  assert.equal(EVIDENCE_STATUS_SEMANTICS.ERROR.isGeometricResult, false);
  assert.equal(EVIDENCE_STATUS_SEMANTICS.NOT_RUN.canPromoteToPass, false);
  assert.equal(EVIDENCE_STATUS_SEMANTICS.NOT_RUN.gateBlocking, 'strict-only');

  // Promotion guard: NOT_RUN, SKIP, ERROR, FAIL can NEVER promote to PASS
  for (const status of ['NOT_RUN', 'SKIP', 'ERROR', 'FAIL'] as const) {
    assert.throws(
      () => assertNoStatusPromotion(status, 'PASS'),
      (err: unknown) => isEvidenceError(err) && err.code === 'CONFLICT' && err.message.includes('INVALID_PROMOTION'),
      `expected ${status} -> PASS promotion to be rejected`,
    );
  }
  assert.doesNotThrow(() => assertNoStatusPromotion('PASS', 'PASS'));

  // PASS without attached observation MUST fail closed
  assert.throws(
    () => createEvidenceCheck({ id: 'c1', name: 'Unobserved Check', status: 'PASS' }),
    (err: unknown) => isEvidenceError(err) && err.code === 'OBSERVATION' && err.message.includes('UNOBSERVED_PASS'),
  );
  assert.throws(
    () => createEvidenceCheck({
      id: 'c2',
      name: 'NaN Observation',
      status: 'PASS',
      observation: { metric: 'volume', observed: Number.NaN },
    }),
    (err: unknown) => isEvidenceError(err) && err.code === 'OBSERVATION' && err.message.includes('UNOBSERVED_PASS'),
  );

  // PASS with valid observation succeeds
  const passEntry = createEvidenceCheck({
    id: 'c3',
    name: 'Volume Check',
    status: 'PASS',
    observation: { metric: 'volume_mm3', observed: 12000, expected: 12000, unit: 'mm^3', tolerance: 1e-3 },
  });
  assert.equal(passEntry.status, 'PASS');
  assert.equal(passEntry.observation?.observed, 12000);
});

test('Gate and Coverage are strictly separated, gap taxonomy is classified, and strict mode rejects NOT_RUN', () => {
  const checks = [
    {
      id: 'brep',
      name: 'Strict B-rep',
      status: 'PASS' as const,
      observation: { metric: 'valid', observed: true },
    },
    {
      id: 'drawing',
      name: 'Drawing',
      status: 'SKIP' as const,
      reason: 'No drawing present.',
    },
    {
      id: 'fea',
      name: 'FEA Solver',
      status: 'NOT_RUN' as const,
      gap: 'cannot_measure' as const,
      reason: 'Solver binary unavailable.',
    },
  ];

  // Non-strict mode: Gate passes (0 FAIL, 0 ERROR), but Coverage & Gaps explicitly report SKIP and NOT_RUN
  const nonStrict = buildEvidenceReport({
    checkerVersion: 'checker-1.0.0',
    surface: 'validator',
    strict: false,
    inputs: { docRevision: 'rev-1' },
    checks,
  });
  assert.equal(nonStrict.contract, EVIDENCE_CONTRACT_VERSION);
  assert.equal(nonStrict.gate.passed, true);
  assert.equal(nonStrict.gate.exitCode, 0);
  assert.equal(nonStrict.coverage.total, 3);
  assert.equal(nonStrict.coverage.attempted, 1);
  assert.equal(nonStrict.coverage.measured, 1);
  assert.equal(nonStrict.coverage.passed, 1);
  assert.equal(nonStrict.coverage.skipped, 1);
  assert.equal(nonStrict.coverage.notRun, 1);
  assert.equal(nonStrict.coverage.measuredRate, Math.round((1 / 3) * 1e6) / 1e6);
  assert.equal(nonStrict.gaps.totalGaps, 1);
  assert.equal(nonStrict.gaps.byKind.cannot_measure, 1);

  // Strict mode: NOT_RUN MUST fail the gate (exitCode 1)
  const strict = buildEvidenceReport({
    checkerVersion: 'checker-1.0.0',
    surface: 'validator',
    strict: true,
    inputs: { docRevision: 'rev-1' },
    checks,
  });
  assert.equal(strict.gate.passed, false);
  assert.equal(strict.gate.exitCode, 1);
  assert.deepEqual([...strict.gate.blockingChecks], ['fea']);

  // Empty check suite in strict mode also fails closed
  const emptyStrict = buildEvidenceReport({
    checkerVersion: 'checker-1.0.0',
    surface: 'validator',
    strict: true,
    inputs: { docRevision: 'rev-1' },
    checks: [],
  });
  assert.equal(emptyStrict.gate.passed, false);
  assert.equal(emptyStrict.gate.exitCode, 1);
});

test('hash-bound reports invalidate stale PASS when doc, spec, artifact, or checkerVersion changes by 1 byte', () => {
  const artifactA = new Uint8Array([1, 2, 3, 4, 5]);
  const artifactB = new Uint8Array([1, 2, 3, 4, 6]); // 1-byte mutation

  const report = buildEvidenceReport({
    checkerVersion: 'kernel-checker@0.5.25',
    surface: 'oracle',
    strict: true,
    inputs: {
      docCanonical: '{"nodes":[{"kind":"box","w":10}]}',
      specCanonical: '{"minHeight":10}',
      artifactBytes: artifactA,
    },
    checks: [
      {
        id: 'geom',
        name: 'Geometry Oracle',
        status: 'PASS',
        observation: { metric: 'volume', observed: 1000, expected: 1000 },
      },
    ],
  });
  assert.equal(report.gate.passed, true);
  assert.match(report.inputHashes.docHash ?? '', /^[a-f0-9]{64}$/);
  assert.match(report.inputHashes.specHash ?? '', /^[a-f0-9]{64}$/);
  assert.match(report.inputHashes.artifactHash ?? '', /^[a-f0-9]{64}$/);
  assert.match(report.inputHashes.combinedHash, /^[a-f0-9]{64}$/);

  // Exact match -> fresh and effectiveGatePassed === true
  const fresh = verifyEvidenceReportFreshness(report, {
    checkerVersion: 'kernel-checker@0.5.25',
    inputs: {
      docCanonical: '{"nodes":[{"kind":"box","w":10}]}',
      specCanonical: '{"minHeight":10}',
      artifactBytes: artifactA,
    },
  });
  assert.equal(fresh.fresh, true);
  assert.equal(fresh.effectiveGatePassed, true);
  assert.equal(fresh.staleReasons.length, 0);

  // 1-byte doc mutation -> stale, effectiveGatePassed === false
  const staleDoc = verifyEvidenceReportFreshness(report, {
    checkerVersion: 'kernel-checker@0.5.25',
    inputs: {
      docCanonical: '{"nodes":[{"kind":"box","w":11}]}',
      specCanonical: '{"minHeight":10}',
      artifactBytes: artifactA,
    },
  });
  assert.equal(staleDoc.fresh, false);
  assert.equal(staleDoc.effectiveGatePassed, false);
  assert.ok(staleDoc.mismatchedFields.includes('docHash'));

  // 1-byte spec mutation -> stale
  const staleSpec = verifyEvidenceReportFreshness(report, {
    checkerVersion: 'kernel-checker@0.5.25',
    inputs: {
      docCanonical: '{"nodes":[{"kind":"box","w":10}]}',
      specCanonical: '{"minHeight":11}',
      artifactBytes: artifactA,
    },
  });
  assert.equal(staleSpec.fresh, false);
  assert.equal(staleSpec.effectiveGatePassed, false);
  assert.ok(staleSpec.mismatchedFields.includes('specHash'));

  // 1-byte artifact mutation -> stale
  const staleArtifact = verifyEvidenceReportFreshness(report, {
    checkerVersion: 'kernel-checker@0.5.25',
    inputs: {
      docCanonical: '{"nodes":[{"kind":"box","w":10}]}',
      specCanonical: '{"minHeight":10}',
      artifactBytes: artifactB,
    },
  });
  assert.equal(staleArtifact.fresh, false);
  assert.equal(staleArtifact.effectiveGatePassed, false);
  assert.ok(staleArtifact.mismatchedFields.includes('artifactHash'));

  // Checker version upgrade -> stale
  const staleChecker = verifyEvidenceReportFreshness(report, {
    checkerVersion: 'kernel-checker@0.5.26',
    inputs: {
      docCanonical: '{"nodes":[{"kind":"box","w":10}]}',
      specCanonical: '{"minHeight":10}',
      artifactBytes: artifactA,
    },
  });
  assert.equal(staleChecker.fresh, false);
  assert.equal(staleChecker.effectiveGatePassed, false);
  assert.ok(staleChecker.mismatchedFields.includes('checkerVersion'));
});

test('oracle and qualification suites emit canonical 5-state reports with Gate/Coverage and gap taxonomy', () => {
  const oracleReport = buildOracleEvidenceReport({
    checkerVersion: 'rb-oracle@0.5.25',
    strict: true,
    inputs: { docRevision: 'corpus-sha-abc' },
    rows: [
      { id: 'case-1', rawStatus: 'OK', observation: { metric: 'volume_err', observed: 0 } },
      { id: 'case-2', rawStatus: 'MISMATCH', detail: 'Volume delta 12 mm^3' },
      { id: 'case-3', rawStatus: 'CRASH', detail: 'Worker terminated' },
      { id: 'case-4', rawStatus: 'KNOWN', detail: 'Known deferred' },
      { id: 'case-5', rawStatus: 'NOT_RUN', detail: 'Skipped in smoke slice' },
    ],
  });
  assert.equal(oracleReport.surface, 'oracle');
  assert.equal(oracleReport.gate.passed, false);
  assert.deepEqual(oracleReport.gate.counts, { PASS: 1, FAIL: 1, SKIP: 1, ERROR: 1, NOT_RUN: 1 });
  assert.equal(oracleReport.coverage.total, 5);
  assert.equal(oracleReport.coverage.attempted, 3);
  assert.equal(oracleReport.coverage.measured, 2);
  assert.equal(oracleReport.gaps.byKind.failed, 1);
  assert.equal(oracleReport.gaps.byKind.cannot_build, 1);
  assert.equal(oracleReport.gaps.byKind.not_attempted, 1);

  // Qualification suite bridge
  const manifest = createFrozenB01B05B06B09Manifest('rev-42');
  const qual = verifyMultiAgentWebMcpDelivery(
    [
      { scenarioId: 'B01', scope: 'part', revision: 'rev-42', webMcpL2Parity: true, passed: true },
      { scenarioId: 'B05', scope: 'assembly', revision: 'rev-42', webMcpL2Parity: true, passed: false },
      { scenarioId: 'B06', scope: 'drawing', revision: 'rev-42', webMcpL2Parity: true, passed: true },
      // B09 intentionally missing -> NOT_RUN
    ],
    manifest,
  );
  const qualReport = qualificationToEvidenceReport(qual, {
    checkerVersion: 'qual@0.5.25',
    inputs: { docRevision: 'rev-42' },
    strict: true,
  });
  assert.equal(qualReport.gate.passed, false);
  assert.deepEqual(qualReport.gate.counts, { PASS: 2, FAIL: 1, SKIP: 0, ERROR: 0, NOT_RUN: 1 });
  assert.equal(qualReport.coverage.measured, 3);
  assert.equal(qualReport.coverage.notRun, 1);

  // Duplicate and unexpected scenario IDs MUST fail the qualification gate even when all expected scenarios pass
  const qualDupUnexpected = verifyMultiAgentWebMcpDelivery(
    [
      { scenarioId: 'B01', scope: 'part', revision: 'rev-42', webMcpL2Parity: true, passed: true },
      { scenarioId: 'B01', scope: 'part', revision: 'rev-42', webMcpL2Parity: true, passed: true },
      { scenarioId: 'B05', scope: 'assembly', revision: 'rev-42', webMcpL2Parity: true, passed: true },
      { scenarioId: 'B06', scope: 'drawing', revision: 'rev-42', webMcpL2Parity: true, passed: true },
      { scenarioId: 'B09', scope: 'automation', revision: 'rev-42', webMcpL2Parity: true, passed: true },
      { scenarioId: 'B99', scope: 'automation', revision: 'rev-42', webMcpL2Parity: true, passed: true },
    ],
    manifest,
  );
  assert.equal(qualDupUnexpected.qualified, false);
  const dupReport = qualificationToEvidenceReport(qualDupUnexpected, {
    checkerVersion: 'qual@0.5.25',
    inputs: { docRevision: 'rev-42' },
    strict: true,
  });
  assert.equal(dupReport.gate.passed, false);
  assert.ok(dupReport.gate.blockingChecks.includes('manifest_duplicates'));
  assert.ok(dupReport.gate.blockingChecks.includes('manifest_unexpected'));
});

test('CLI check --strict and MCP check distinguish measured FAIL (isError: false) from tool ERROR (isError: true)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-evidence-cli-'));
  try {
    // 1. Valid box document -> PASS + SKIP (drawing/assembly/requirements), fresh report
    const box = validBoxDoc();
    const validCheck = await checkDocument(box, undefined, { strict: true });
    assert.equal(validCheck.ok, true);
    assert.equal(validCheck.exitCode, 0);
    assert.equal(validCheck.evidence.gate.passed, true);
    assert.equal(validCheck.evidence.gate.counts.PASS, 2); // evaluation + brep
    assert.equal(validCheck.evidence.gate.counts.SKIP, 3); // drawing + assembly + requirements
    assert.equal(validCheck.evidence.gate.counts.NOT_RUN, 0);
    assert.equal(classifyMcpEvidenceEnvelope(validCheck.evidence).isError, false);
    assert.equal(classifyMcpEvidenceEnvelope(validCheck.evidence).outcome, 'pass');

    // 2. Empty document has brep: NOT_RUN -> non-strict passes, --strict fails non-zero (exitCode 1)
    const emptyPath = join(dir, 'empty.bcad');
    writeFileSync(emptyPath, encodeStudioFile(emptyDoc()));
    const nonStrictEmpty = await checkDocument(emptyDoc(), emptyPath, { strict: false });
    assert.equal(nonStrictEmpty.ok, true);
    assert.equal(nonStrictEmpty.evidence.gate.counts.NOT_RUN, 1);

    const strictEmpty = await checkDocument(emptyDoc(), emptyPath, { strict: true });
    assert.equal(strictEmpty.ok, false);
    assert.equal(strictEmpty.exitCode, 1);
    assert.equal(strictEmpty.evidence.gate.passed, false);

    // Verify CLI `barocss-cad check <file> --strict` exits 1 while non-strict exits 0
    const origWrite = process.stdout.write.bind(process.stdout);
    const chunks: string[] = [];
    process.stdout.write = ((chunk: string | Uint8Array) => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    }) as typeof process.stdout.write;
    let cliNonStrictCode = -1;
    let cliStrictCode = -1;
    try {
      cliNonStrictCode = await runCli(['check', emptyPath]);
      chunks.length = 0;
      cliStrictCode = await runCli(['check', emptyPath, '--strict']);
    } finally {
      process.stdout.write = origWrite;
    }
    assert.equal(cliNonStrictCode, 0);
    assert.equal(cliStrictCode, 1);
    const cliStrictJson = JSON.parse(chunks.join(''));
    assert.equal(cliStrictJson.evidence.strict, true);
    assert.equal(cliStrictJson.evidence.gate.passed, false);

    // 3. MCP check: measured requirement FAIL -> completed call (`isError: false`, `outcome: 'measured_fail'`)
    const failPath = join(dir, 'req-fail.bcad');
    writeFileSync(failPath, encodeStudioFile(failingRequirementDoc()));
    // Under --strict, hard requirement failure with 0 NOT_RUN MUST preserve documented exitCode: 3
    const strictReqFail = await checkDocument(failingRequirementDoc(), failPath, { strict: true });
    assert.equal(strictReqFail.ok, false);
    assert.equal(strictReqFail.exitCode, 3);
    assert.equal(strictReqFail.evidence.gate.passed, false);
    assert.equal(strictReqFail.evidence.gate.counts.NOT_RUN, 0);
    assert.equal(strictReqFail.evidence.gate.counts.FAIL, 1);

    const dispatcher = await createMcpDispatcher({ workspaceDir: dir, toolExposure: 'full' });
    const failRes = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'check', arguments: { path: failPath } },
    });
    const failResult = failRes?.result as {
      isError: boolean;
      structuredContent: {
        ok: boolean;
        exitCode: number;
        evidence: { gate: { passed: boolean; counts: Record<string, number> } };
        mcpEnvelope: { isError: boolean; outcome: string };
      };
    };
    assert.equal(failResult.isError, false, 'measured geometric/spec FAIL must NOT set MCP isError: true');
    assert.equal(failResult.structuredContent.ok, false);
    assert.equal(failResult.structuredContent.exitCode, 3);
    assert.equal(failResult.structuredContent.evidence.gate.passed, false);
    assert.equal(failResult.structuredContent.evidence.gate.counts.FAIL, 1);
    assert.equal(failResult.structuredContent.mcpEnvelope.outcome, 'measured_fail');

    // 4. MCP check: tool/evaluation ERROR -> `isError: true`, `outcome: 'tool_error'`, gap 'cannot_build'
    const brokenPath = join(dir, 'broken.bcad');
    writeFileSync(brokenPath, encodeStudioFile(unevaluableBrokenDoc()));
    const errRes = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'check', arguments: { path: brokenPath } },
    });
    const errResult = errRes?.result as {
      isError: boolean;
      structuredContent: {
        ok: boolean;
        evidence: { gate: { counts: Record<string, number> }; gaps: { byKind: Record<string, number> } };
        mcpEnvelope: { isError: boolean; outcome: string };
      };
    };
    assert.equal(errResult.isError, true, 'tool/evaluation ERROR must set MCP isError: true');
    assert.equal(errResult.structuredContent.ok, false);
    assert.equal(errResult.structuredContent.evidence.gate.counts.ERROR, 1);
    assert.equal(errResult.structuredContent.evidence.gaps.byKind.cannot_build >= 1, true);
    assert.equal(errResult.structuredContent.mcpEnvelope.outcome, 'tool_error');

    // 5. #4135: soft-only (`hard: false`) requirement failure must align ok=true/exitCode=0 with evidence.gate.passed=true & mcpEnvelope.outcome='pass'
    const softOnlyDoc: StudioDoc = {
      ...validBoxDoc(),
      requirements: [
        {
          id: 'R_HARD_OK',
          source: 'Part height >= 5 mm',
          hard: true,
          check: { op: '>=', query: { fn: 'bbox', axis: 'z' }, value: 5, unit: 'mm' },
        },
        {
          id: 'R_SOFT_MISS',
          source: 'Preferred height >= 25 mm (advisory)',
          hard: false,
          check: { op: '>=', query: { fn: 'bbox', axis: 'z' }, value: 25, unit: 'mm' },
        },
      ],
    };
    const softPath = join(dir, 'req-soft-fail.bcad');
    writeFileSync(softPath, encodeStudioFile(softOnlyDoc));

    for (const strict of [false, true] as const) {
      const softRep = await checkDocument(softOnlyDoc, softPath, { strict });
      assert.equal(softRep.ok, true);
      assert.equal(softRep.exitCode, 0);
      assert.equal(softRep.requirements.hardFail, false);
      assert.equal(softRep.requirements.failCount, 1);
      assert.equal(softRep.evidence.gate.passed, true);
      assert.equal(softRep.evidence.gate.exitCode, 0);
      assert.equal(softRep.evidence.gate.counts.FAIL, 0);
      const reqCheck = softRep.evidence.checks.find(c => c.id === 'requirements');
      assert.equal(reqCheck?.status, 'PASS');
      assert.equal(reqCheck?.observation?.observed, 0);
      assert.match(reqCheck?.observation?.detail ?? '', /1 non-blocking soft requirement/);
      assert.equal(reqCheck?.meta?.hardFailCount, 0);
      assert.equal(reqCheck?.meta?.softFailCount, 1);
      const env = classifyMcpEvidenceEnvelope(softRep.evidence);
      assert.equal(env.isError, false);
      assert.equal(env.outcome, 'pass');
    }

    const softMcpRes = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'check', arguments: { path: softPath } },
    });
    const softMcpResult = softMcpRes?.result as {
      isError: boolean;
      structuredContent: {
        ok: boolean;
        exitCode: number;
        evidence: { gate: { passed: boolean; exitCode: number; counts: Record<string, number> } };
        mcpEnvelope: { isError: boolean; outcome: string };
      };
    };
    assert.equal(softMcpResult.isError, false);
    assert.equal(softMcpResult.structuredContent.ok, true);
    assert.equal(softMcpResult.structuredContent.exitCode, 0);
    assert.equal(softMcpResult.structuredContent.evidence.gate.passed, true);
    assert.equal(softMcpResult.structuredContent.evidence.gate.exitCode, 0);
    assert.equal(softMcpResult.structuredContent.evidence.gate.counts.FAIL, 0);
    assert.equal(softMcpResult.structuredContent.mcpEnvelope.outcome, 'pass');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI readiness command returns unified verdict for closed vs holed STL and .bcad with disabled-check not_run and provenance breakdown', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-readiness-cli-'));
  try {
    const box = createBoxBrep(20, 20, 20);
    const tess = tessellateBrep(box);
    const closedStlPath = join(dir, 'closed-cube.stl');
    writeFileSync(closedStlPath, encodeBinaryStl(tess.positions, tess.indices, 'closed_cube'));

    const openIndices = tess.indices.slice(0, tess.indices.length - 6);
    const openStlPath = join(dir, 'open-hole-cube.stl');
    writeFileSync(openStlPath, encodeBinaryStl(tess.positions, openIndices, 'open_cube'));

    const bcadPath = join(dir, 'solid-box.bcad');
    writeFileSync(bcadPath, encodeStudioFile(validBoxDoc()));

    const runReadiness = async (args: string[]) => {
      const origWrite = process.stdout.write.bind(process.stdout);
      const out: string[] = [];
      process.stdout.write = ((chunk: string | Uint8Array) => {
        out.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
        return true;
      }) as typeof process.stdout.write;
      let code = -1;
      try {
        code = await runCli(args);
      } finally {
        process.stdout.write = origWrite;
      }
      return { code, payload: JSON.parse(out.join('')) };
    };

    // 1. Closed STL -> ready (exit 0), verified_tool provenance
    const closedRes = await runReadiness(['readiness', closedStlPath]);
    assert.equal(closedRes.code, 0, JSON.stringify(closedRes.payload));
    assert.equal(closedRes.payload.verdict, 'ready');
    assert.equal(closedRes.payload.ready, true);
    assert.equal(closedRes.payload.byProvenance.verified_tool.pass, 4);
    assert.equal(closedRes.payload.score.finalScore, 100);
    assert.deepEqual(closedRes.payload.score.deductions, []);

    // 2. Open-hole STL -> not_ready (exit 1), direct hole defect identifier + itemized score deduction
    const openRes = await runReadiness(['readiness', openStlPath]);
    assert.equal(openRes.code, 1);
    assert.equal(openRes.payload.verdict, 'not_ready');
    assert.equal(openRes.payload.ready, false);
    assert.equal(openRes.payload.failedChecks[0].checkId, 'mesh_watertight');
    assert.ok(openRes.payload.failedChecks[0].defectIds.some((d: string) => d.includes('#hole:0')));
    assert.equal(openRes.payload.score.totalDeducted, 30);
    assert.equal(openRes.payload.score.finalScore, 70);
    assert.equal(openRes.payload.score.deductions.length, 1);

    // 3. Disabling mesh check on closed STL -> incomplete (exit 1), not_run explicitly listed
    const disabledMesh = await runReadiness(['readiness', closedStlPath, '--no-mesh']);
    assert.equal(disabledMesh.code, 1);
    assert.equal(disabledMesh.payload.verdict, 'incomplete');
    assert.equal(disabledMesh.payload.ready, false);
    assert.deepEqual(
      disabledMesh.payload.notRunChecks.map((c: { checkId: string }) => c.checkId),
      ['mesh_watertight', 'mesh_manifold', 'mesh_self_intersections'],
    );

    // 4. Parametric .bcad solid -> ready (exit 0) across B-Rep + mesh + DFM + STL export
    const bcadRes = await runReadiness(['readiness', bcadPath]);
    assert.equal(bcadRes.code, 0, JSON.stringify(bcadRes.payload));
    assert.equal(bcadRes.payload.verdict, 'ready');
    assert.equal(bcadRes.payload.ready, true);
    assert.ok(bcadRes.payload.byProvenance.verified_tool.pass >= 6);

    // 5. Disabling DFM on .bcad solid -> incomplete (exit 1), DFM checks explicitly marked not_run
    const disabledDfm = await runReadiness(['readiness', bcadPath, '--no-dfm']);
    assert.equal(disabledDfm.code, 1);
    assert.equal(disabledDfm.payload.verdict, 'incomplete');
    assert.deepEqual(
      disabledDfm.payload.notRunChecks.map((c: { checkId: string }) => c.checkId),
      ['dfm_wall_thickness', 'dfm_cnc_machinability'],
    );

    // 6. Multi-body .bcad checks ALL bodies (never certifies ready when body #2 violates --min-wall)
    let multiBodyDoc: StudioDoc = emptyDoc();
    multiBodyDoc = withNode(multiBodyDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
    multiBodyDoc = withNode(multiBodyDoc, { kind: 'extrude', sketch: 0, height: 20 });
    multiBodyDoc = withNode(multiBodyDoc, { kind: 'sketch', profile: 'rectangle', min: [40, 0], max: [60, 20] });
    multiBodyDoc = withNode(multiBodyDoc, { kind: 'extrude', sketch: 2, height: 1.0, op: 'new' });
    const multiPath = join(dir, 'multi-body-thin.bcad');
    writeFileSync(multiPath, encodeStudioFile(multiBodyDoc));

    const multiRes = await runReadiness(['readiness', multiPath, '--min-wall', '2.0']);
    assert.equal(multiRes.code, 1, `multi-body with 1mm thin plate MUST fail --min-wall 2.0: ${JSON.stringify(multiRes.payload)}`);
    assert.equal(multiRes.payload.verdict, 'not_ready');
    assert.equal(multiRes.payload.ready, false);
    const thinFail = multiRes.payload.failedChecks.find((c: { checkId: string }) => c.checkId.startsWith('dfm_wall_thickness:'));
    assert.ok(thinFail, `expected per-body dfm_wall_thickness failure, got: ${JSON.stringify(multiRes.payload.failedChecks)}`);
    assert.ok(thinFail.targetId.startsWith('body:'));
    // Body #1 (20x20x20) passed its own dfm_wall_thickness check while body #2 (20x20x1) failed
    const passedWallChecks = multiRes.payload.checks.filter(
      (c: { id: string; status: string }) => c.id.startsWith('dfm_wall_thickness:') && c.status === 'pass',
    );
    assert.equal(passedWallChecks.length, 1);

    // 7. checkDocument stamps registered provenance on BOTH normal and early eval-error paths,
    //    while leaving unregistered dynamic IDs (e.g. analysis:fea) unclassified (provenanceDeclared: false)
    const checkRep = await checkDocument(validBoxDoc(), bcadPath, { strict: true });
    assert.equal(checkRep.evidence.provenance.byClass.verified_tool.passed, 2);
    assert.equal(checkRep.evidence.provenance.hasAuthoritativePass, true);
    assert.deepEqual(checkRep.evidence.provenance.unclassifiedIds, []);

    const checkWithAnalysis = await checkDocument(validBoxDoc(), bcadPath, {
      strict: false,
      analysis: { kinds: ['fea'], reports: {} },
    });
    assert.ok(
      checkWithAnalysis.evidence.provenance.unclassifiedIds.includes('analysis:fea'),
      `expected unregistered analysis:fea in unclassifiedIds, got ${JSON.stringify(checkWithAnalysis.evidence.provenance.unclassifiedIds)}`,
    );

    const brokenDoc: StudioDoc = {
      ...emptyDoc(),
      nodes: [{ kind: 'extrude', sketch: 99, height: 10 }],
    };
    const earlyErrRep = await checkDocument(brokenDoc, join(dir, 'broken.bcad'), { strict: true });
    assert.equal(earlyErrRep.ok, false);
    assert.equal(earlyErrRep.evidence.checks.find(c => c.id === 'evaluation')?.provenance.kind, 'verified_tool');
    assert.equal(earlyErrRep.evidence.checks.find(c => c.id === 'brep')?.provenance.kind, 'verified_tool');
    assert.deepEqual(earlyErrRep.evidence.provenance.unclassifiedIds, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#4926 Operator Ticket MCP & CLI end-to-end workflow: issue -> template -> human JSON collect -> verdict -> doc evolution staleness + safety refusals', async () => {
  // 1. Catalog & schema parity without bloating 10-tool core tier
  assert.equal(CORE_MCP_TOOL_NAMES.size, 10);
  for (const name of OPERATOR_TICKET_MCP_TOOL_NAMES) {
    assert.equal(CORE_MCP_TOOL_NAMES.has(name), false, `${name} must stay in full tier`);
  }
  const catalog = buildCommandsSchemas();
  for (const name of OPERATOR_TICKET_MCP_TOOL_NAMES) {
    const spec = catalog.mcpStructuredTools.find(t => t.name === name);
    assert.ok(spec, `commands --schemas must expose ${name}`);
    assert.equal(spec.inputSchema.type, 'object');
  }
  assert.ok(catalog.cliCommands.some(c => c.name === 'ticket'), 'cliCommands catalog must list ticket command');

  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'barocss-ticket-4926-')));
  const runCliJson = async (argv: string[]) => {
    const chunks: string[] = [];
    const origOut = process.stdout.write;
    const origErr = process.stderr.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    }) as typeof process.stdout.write;
    process.stderr.write = (() => true) as typeof process.stderr.write;
    try {
      const code = await runCli(argv);
      const raw = chunks.join('').trim();
      return { code, payload: raw ? JSON.parse(raw) : null };
    } finally {
      process.stdout.write = origOut;
      process.stderr.write = origErr;
    }
  };

  try {
    // 2. Full MCP session workflow with strict parameter validation and scoped workspace
    const mcpDocPath = join(dir, 'bracket-mcp.bcad');
    const templatePath = join(dir, 'human-measure.json');
    const dispatcher = await createMcpDispatcher({
      toolExposure: 'full',
      paramCheck: 'strict',
      workspaceDir: dir,
    });
    const callMcp = async (id: number, name: string, args: Record<string, unknown>) => {
      const resp = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      assert.ok(resp && resp.result, `expected result for ${name}`);
      return resp.result as { isError: boolean; structuredContent: Record<string, unknown> };
    };

    try {
      // Create doc and add a 40x30x10 box
      const created = await callMcp(1, 'doc_create', { path: mcpDocPath });
      assert.equal(created.isError, false);
      const added = await callMcp(2, 'feature_add', {
        command: 'box',
        values: { w: 40, d: 30, h: 10 },
      });
      assert.equal(added.isError, false);

      // Safety refusal via MCP (out-of-bounds nozzle temperature)
      const refused = await callMcp(3, 'ticket_issue', {
        action: 'print',
        measurementPoint: 'mp_width',
        instruction: 'Print bracket at unsafe temperature.',
        expected: { value: 40, unit: 'mm', tolerance: 0.2 },
        operatingParams: { temperatureC: 480 },
      });
      assert.equal(refused.isError, true);
      assert.equal(
        (refused.structuredContent.refusal as { code: string }).code,
        OPERATOR_TICKET_REFUSAL_CODES.SAFETY_LIMIT_EXCEEDED,
      );

      // R2 atomicity guard: escaping templateOut MUST refuse BEFORE mutating session.doc or writing to disk
      const escaped = await callMcp(31, 'ticket_issue', {
        action: 'measure',
        partId: 'base',
        measurementPoint: 'mp_escape',
        instruction: 'Measure bracket width.',
        expected: { value: 40.0, unit: 'mm', tolerance: 0.2 },
        templateOut: '../escape.json',
      });
      assert.equal(escaped.isError, true);
      assert.equal((escaped.structuredContent.refusal as { code: string }).code, 'FILE_SCOPE_DENIED');
      const listAfterEscape = await callMcp(32, 'ticket_list', {});
      assert.equal(listAfterEscape.isError, false);
      assert.equal(listAfterEscape.structuredContent.total, 0, 'escaping templateOut must not persist any ticket');
      const listDiskAfterEscape = await callMcp(33, 'ticket_list', { docPath: mcpDocPath });
      assert.equal(listDiskAfterEscape.isError, false);
      assert.equal(listDiskAfterEscape.structuredContent.total, 0, 'escaping templateOut must not write ticket to disk');

      // Issue valid measurement ticket and emit human JSON template file
      const issued = await callMcp(4, 'ticket_issue', {
        action: 'measure',
        partId: 'base',
        measurementPoint: { id: 'mp_width', datum: 'datum-A', axis: 'x' },
        instruction: 'Measure printed bracket width along X with digital calipers.',
        expected: { value: 40.0, unit: 'mm', tolerance: 0.2 },
        issuedAt: '2026-12-20T09:00:00.000Z',
        dueAt: '2026-12-20T18:00:00.000Z',
        templateOut: templatePath,
      });
      assert.equal(issued.isError, false);
      const issuedTicket = issued.structuredContent.ticket as {
        id: string;
        pin: { designRevision: string; pinDigest: string };
      };
      assert.ok(issuedTicket.id.startsWith('ot_'));
      assert.equal(issued.structuredContent.templatePath, templatePath);

      // Start physical action via ticket_transition
      const started = await callMcp(5, 'ticket_transition', {
        ticketId: issuedTicket.id,
        transition: 'start',
        actor: { kind: 'human', id: 'op-kim', name: 'Kim' },
        note: 'Part cooled and deburred.',
        at: '2026-12-20T10:00:00.000Z',
      });
      assert.equal(started.isError, false);
      assert.equal((started.structuredContent.ticket as { status: string }).status, 'in_progress');

      // Human fills out the JSON template file and submits via ticket_collect inputPath
      const formJson = JSON.parse(readFileSync(templatePath, 'utf8')) as Record<string, unknown>;
      formJson.measuredValue = 40.12;
      formJson.collectedBy = { kind: 'human', id: 'op-kim', name: 'Kim' };
      formJson.collectedAt = '2026-12-20T10:25:00.000Z';
      formJson.instrument = 'Mitutoyo CD-6 CSX';
      formJson.notes = 'Within spec on first print.';
      writeFileSync(templatePath, JSON.stringify(formJson, null, 2), 'utf8');

      const collected = await callMcp(6, 'ticket_collect', { inputPath: templatePath });
      assert.equal(collected.isError, false);
      const verdictBeforeEdit = collected.structuredContent.verdictReport as {
        verdictStatus: string;
        delta: number;
        absDelta: number;
        withinTolerance: boolean;
        staleAgainstCurrentRevision: boolean;
        pinnedDesignRevision: string;
        integrityValid: boolean;
      };
      assert.equal(verdictBeforeEdit.verdictStatus, 'pass');
      assert.ok(Math.abs(verdictBeforeEdit.delta - 0.12) < 1e-12);
      assert.ok(Math.abs(verdictBeforeEdit.absDelta - 0.12) < 1e-12);
      assert.equal(verdictBeforeEdit.withinTolerance, true);
      assert.equal(verdictBeforeEdit.staleAgainstCurrentRevision, false);
      assert.equal(verdictBeforeEdit.integrityValid, true);

      // Evolve the CAD document (add a hole or change parameter/feature) -> ticket remains pinned to V1 and reports staleAgainstCurrentRevision: true
      const modified = await callMcp(7, 'feature_add', {
        command: 'box',
        values: { w: 10, d: 10, h: 10 },
      });
      assert.equal(modified.isError, false);

      const verdictAfterEdit = await callMcp(8, 'ticket_verdict', { ticketId: issuedTicket.id });
      assert.equal(verdictAfterEdit.isError, false);
      const afterReport = verdictAfterEdit.structuredContent.verdictReport as {
        verdictStatus: string;
        pinnedDesignRevision: string;
        currentDesignRevision: string;
        staleAgainstCurrentRevision: boolean;
      };
      assert.equal(afterReport.verdictStatus, 'pass');
      assert.equal(afterReport.pinnedDesignRevision, issuedTicket.pin.designRevision);
      assert.notEqual(afterReport.currentDesignRevision, issuedTicket.pin.designRevision);
      assert.equal(afterReport.staleAgainstCurrentRevision, true);

      // List stale tickets via ticket_list
      const staleList = await callMcp(9, 'ticket_list', { staleOnly: true });
      assert.equal(staleList.isError, false);
      assert.equal(staleList.structuredContent.total, 1);

      // Issue second ticket and cancel it explicitly
      const t2 = await callMcp(10, 'ticket_issue', {
        action: 'assemble',
        measurementPoint: 'mp_fit',
        instruction: 'Dry-fit cover onto bracket.',
        expected: { kind: 'boolean', value: true },
        issuedAt: '2026-12-20T11:00:00.000Z',
        dueAt: '2026-12-20T12:00:00.000Z',
      });
      assert.equal(t2.isError, false);
      const t2Id = (t2.structuredContent.ticket as { id: string }).id;
      const t2Cancelled = await callMcp(11, 'ticket_transition', {
        ticketId: t2Id,
        transition: 'cancel',
        reason: 'Design changed before assembly test.',
        at: '2026-12-20T11:15:00.000Z',
      });
      assert.equal(t2Cancelled.isError, false);
      assert.equal(
        (t2Cancelled.structuredContent.verdictReport as { verdictStatus: string }).verdictStatus,
        'cancelled',
      );
    } finally {
      dispatcher.dispose();
    }

    // 3. CLI ticket subcommand flow (issue -> template -> collect --input -> verdict exit codes)
    const cliDocPath = join(dir, 'bracket-cli.bcad');
    const cliTemplatePath = join(dir, 'cli-measure.json');
    writeFileSync(cliDocPath, encodeStudioFile(validBoxDoc()));

    // Refusal on negative tolerance
    const badCli = await runCliJson([
      'ticket', 'issue', cliDocPath,
      '--action', 'measure',
      '--point', 'mp_x',
      '--instruction', 'Measure X width',
      '--expected', '40',
      '--tolerance', '-0.1',
    ]);
    assert.equal(badCli.code, 1);
    assert.equal(badCli.payload.ok, false);
    assert.equal(badCli.payload.refusal.code, OPERATOR_TICKET_REFUSAL_CODES.NEGATIVE_TOLERANCE);

    // Issue valid ticket via CLI
    const cliIssued = await runCliJson([
      'ticket', 'issue', cliDocPath,
      '--action', 'measure',
      '--point', 'mp_x',
      '--datum', 'datum-X',
      '--instruction', 'Measure bracket X width',
      '--expected', '40',
      '--unit', 'mm',
      '--tolerance', '0.1',
      '--due', '2026-12-20T18:00:00.000Z',
      '--issued-at', '2026-12-20T09:00:00.000Z',
      '--template-out', cliTemplatePath,
    ]);
    assert.equal(cliIssued.code, 0);
    const cliTicketId = cliIssued.payload.ticket.id as string;

    // Submit out-of-tolerance measurement via human JSON file
    const cliForm = JSON.parse(readFileSync(cliTemplatePath, 'utf8')) as Record<string, unknown>;
    cliForm.measuredValue = 40.35;
    cliForm.collectedBy = { kind: 'human', id: 'op-park' };
    cliForm.notes = 'Oversized by +0.35 mm due to over-extrusion.';
    writeFileSync(cliTemplatePath, JSON.stringify(cliForm, null, 2), 'utf8');

    const cliCollect = await runCliJson([
      'ticket', 'collect', cliDocPath,
      '--input', cliTemplatePath,
    ]);
    assert.equal(cliCollect.code, 0);
    assert.equal(cliCollect.payload.verdictReport.verdictStatus, 'out_of_tolerance');
    assert.equal(cliCollect.payload.trace.failureStage, 'tolerance_verdict');

    // CLI verdict returns exit 1 on out_of_tolerance
    const cliVerdict = await runCliJson([
      'ticket', 'verdict', cliDocPath,
      '--id', cliTicketId,
    ]);
    assert.equal(cliVerdict.code, 1);
    assert.equal(cliVerdict.payload.verdictReport.verdictStatus, 'out_of_tolerance');
    assert.ok(Math.abs(cliVerdict.payload.verdictReport.exceedance - 0.25) < 1e-12);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
