import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { addMate, addPart } from '@barocss/cad-model/assembly/edit';
import { cylinderPart, rectanglePart, type StudioDoc } from '@barocss/cad-model/engine/doc';
import {
  CORE_MCP_TOOL_NAMES,
  STRUCTURED_MCP_TOOLS,
  checkDocument,
  createMcpDispatcher,
  evaluateDocDesignRules,
  runCli,
  saveBcadDocument,
} from '../src/index.ts';

/** Builds a 2-part assembly where `cover` floats freely (0 mates, 6 DOF) over `base` with 0.2mm gap. */
function makeFloatingAssemblyDoc(): StudioDoc {
  let doc: StudioDoc = rectanglePart(40, 40, 10);
  const added = addPart(doc, {
    name: 'cover',
    doc: rectanglePart(40, 40, 10),
    position: [0, 0, 10.2],
  });
  doc = added.doc;
  return doc;
}

/** Builds a 2-part assembly where `cover` is constrained by 3 mutually orthogonal planar mates at 0.5mm clearance (3-2-1 datum scheme: 0 DOF, 0 redundant mates). */
function makeConstrainedClearAssemblyDoc(): StudioDoc {
  let doc: StudioDoc = rectanglePart(40, 40, 10);
  const added = addPart(doc, {
    name: 'cover',
    doc: rectanglePart(40, 40, 10),
    position: [0, 0, 10.5],
  });
  doc = added.doc;
  doc = addMate(doc, {
    kind: 'distance',
    a: { part: 'base', face: 'n1.top' },
    b: { part: added.id, face: 'n1.bottom' },
    distance: 0.5,
  }).doc;
  doc = addMate(doc, {
    kind: 'coincident',
    flip: true,
    a: { part: 'base', face: 'n1.side0' },
    b: { part: added.id, face: 'n1.side0' },
  }).doc;
  doc = addMate(doc, {
    kind: 'coincident',
    flip: true,
    a: { part: 'base', face: 'n1.side1' },
    b: { part: added.id, face: 'n1.side1' },
  }).doc;
  return doc;
}

/** Builds an over-constrained assembly with a redundant parallel planar distance mate on the same moving part. */
function makeOverconstrainedAssemblyDoc(): StudioDoc {
  let doc = makeConstrainedClearAssemblyDoc();
  const coverId = doc.instances![0].id;
  const extraMate = {
    id: 'm_redundant',
    kind: 'distance' as const,
    a: { part: 'base', face: 'n1.bottom' },
    b: { part: coverId, face: 'n1.top' },
    distance: 20.5,
  };
  doc = { ...doc, mates: [...(doc.mates ?? []), extraMate] };
  return doc;
}

/** Builds a shaft-in-boss assembly mated with `concentric` only (missing axial retention -> slides=1). */
function makeAxiallyUnretainedShaftDoc(): { doc: StudioDoc; shaftId: string } {
  let doc: StudioDoc = cylinderPart(12, 20);
  const added = addPart(doc, {
    name: 'shaft',
    doc: cylinderPart(5, 30),
    position: [0, 0, 25],
  });
  doc = added.doc;
  const mated = addMate(doc, {
    kind: 'concentric',
    a: { part: 'base', face: 'n1.side0' },
    b: { part: added.id, face: 'n1.side0' },
  });
  return { doc: mated.doc, shaftId: added.id };
}

describe('Assembly Design-Rules Validator integration with check, CLI, and MCP (#4841)', () => {
  it('detects under-constrained floating parts, axially unretained shafts, and over-constrained redundant mates while passing valid 3-2-1 orthogonal mates', async () => {
    // 1. Floating unmated part -> constraint_completeness FAIL (6 DOF, axialRetained=false)
    const floatingDoc = makeFloatingAssemblyDoc();
    const floatingReport = evaluateDocDesignRules(floatingDoc, {
      defaultToleranceStackMm: 0.05,
      fasteners: [],
    });
    assert.equal(floatingReport.overallVerdict, 'FAIL');
    const cc = floatingReport.checks.find((c) => c.ruleId === 'constraint_completeness');
    assert.equal(cc?.verdict, 'FAIL');
    assert.ok(cc?.details.some((d) => d.includes('dof=6')));
    assert.ok(cc?.details.some((d) => d.includes('unretained_axial')));

    // 2. Shaft with concentric mate only -> slides=1 -> unretained_axial FAIL
    const { doc: unretainedDoc, shaftId } = makeAxiallyUnretainedShaftDoc();
    const shaftReport = evaluateDocDesignRules(unretainedDoc, {
      defaultToleranceStackMm: 0.05,
      fasteners: [],
    });
    const shaftCc = shaftReport.checks.find((c) => c.ruleId === 'constraint_completeness');
    assert.equal(shaftCc?.verdict, 'FAIL');
    assert.ok(shaftCc?.details.includes(`unretained_axial:${shaftId}`));

    // 3. Over-constrained duplicate lock mate -> over_constraint FAIL
    const overDoc = makeOverconstrainedAssemblyDoc();
    const overReport = evaluateDocDesignRules(overDoc, {
      defaultToleranceStackMm: 0.05,
      fasteners: [],
    });
    const oc = overReport.checks.find((c) => c.ruleId === 'over_constraint');
    assert.equal(oc?.verdict, 'FAIL');
    assert.ok(oc?.details.some((d) => d.startsWith('redundant:')));
    assert.ok(typeof oc?.remediation === 'string' && oc.remediation.length > 0);

    // 4. Closed mate loop (p1 <-> p2) -> solver LOOP_REASON surfaces as over_constraint FAIL
    let loopDoc: StudioDoc = rectanglePart(20, 20, 10);
    const p1 = addPart(loopDoc, { name: 'LinkA', doc: rectanglePart(20, 20, 10), position: [30, 0, 0] });
    loopDoc = p1.doc;
    const p2 = addPart(loopDoc, { name: 'LinkB', doc: rectanglePart(20, 20, 10), position: [60, 0, 0] });
    loopDoc = p2.doc;
    loopDoc = {
      ...loopDoc,
      mates: [
        { id: 'm_loop_1', kind: 'coincident', a: { part: p2.id, face: 'n1.top' }, b: { part: p1.id, face: 'n1.top' } },
        { id: 'm_loop_2', kind: 'coincident', a: { part: p1.id, face: 'n1.bottom' }, b: { part: p2.id, face: 'n1.bottom' } },
      ],
    };
    const loopReport = evaluateDocDesignRules(loopDoc, {
      defaultToleranceStackMm: 0.05,
      fasteners: [],
    });
    const loopOc = loopReport.checks.find((c) => c.ruleId === 'over_constraint');
    assert.equal(loopOc?.verdict, 'FAIL');
    const redundantParts = loopOc?.evidence.redundantParts as Array<{ partId: string; reasons: string[] }>;
    assert.ok(
      redundantParts.some((r) => r.reasons.some((msg) => msg.includes('closed_loop_mate:'))),
      `expected closed_loop_mate reason, got ${JSON.stringify(redundantParts)}`,
    );

    // 5. Mate-order invariance & zero double-counting: [distance, lock] and [lock, distance] produce identical count=1
    const basePair = makeFloatingAssemblyDoc();
    const pid = basePair.instances![0].id;
    const distMate = {
      id: 'm_dist',
      kind: 'distance' as const,
      a: { part: 'base', face: 'n1.top' },
      b: { part: pid, face: 'n1.bottom' },
      distance: 0.2,
    };
    const lockMate = {
      id: 'm_lock',
      kind: 'lock' as const,
      a: { part: 'base', face: 'n1.top' },
      b: { part: pid, face: 'n1.bottom' },
    };
    const distThenLock = evaluateDocDesignRules(
      { ...basePair, mates: [distMate, lockMate] },
      { defaultToleranceStackMm: 0.05, fasteners: [] },
    );
    const lockThenDist = evaluateDocDesignRules(
      { ...basePair, mates: [lockMate, distMate] },
      { defaultToleranceStackMm: 0.05, fasteners: [] },
    );
    const ocDistLock = distThenLock.checks.find((c) => c.ruleId === 'over_constraint');
    const ocLockDist = lockThenDist.checks.find((c) => c.ruleId === 'over_constraint');
    assert.equal(ocDistLock?.verdict, 'FAIL');
    assert.equal(ocLockDist?.verdict, 'FAIL');
    assert.deepEqual(ocDistLock?.details, [`redundant:${pid}(count=1)`]);
    assert.deepEqual(ocLockDist?.details, [`redundant:${pid}(count=1)`]);

    // Also verify conflicting [distance(5mm), fastened(0mm)] vs [fastened(0mm), distance(5mm)] never double-counts
    const clashDistMate = {
      id: 'm_clash_dist',
      kind: 'distance' as const,
      a: { part: 'base', face: 'n1.top' },
      b: { part: pid, face: 'n1.bottom' },
      distance: 5.0,
    };
    const fastenedMate = {
      id: 'm_fastened',
      kind: 'fastened' as const,
      a: { part: 'base', face: 'n1.top' },
      b: { part: pid, face: 'n1.bottom' },
    };
    const clashDistThenFastened = evaluateDocDesignRules(
      { ...basePair, mates: [clashDistMate, fastenedMate] },
      { defaultToleranceStackMm: 0.05, fasteners: [] },
    );
    const clashFastenedThenDist = evaluateDocDesignRules(
      { ...basePair, mates: [fastenedMate, clashDistMate] },
      { defaultToleranceStackMm: 0.05, fasteners: [] },
    );
    assert.deepEqual(
      clashDistThenFastened.checks.find((c) => c.ruleId === 'over_constraint')?.details,
      [`redundant:${pid}(count=1)`],
    );
    assert.deepEqual(
      clashFastenedThenDist.checks.find((c) => c.ruleId === 'over_constraint')?.details,
      [`redundant:${pid}(count=1)`],
    );

    // 6. Valid 3-2-1 orthogonal planar mates -> 0 DOF, 0 over-constraint -> PASS!
    const orthoDoc = makeConstrainedClearAssemblyDoc();
    const orthoReport = evaluateDocDesignRules(orthoDoc, {
      defaultToleranceStackMm: 0.1,
      fasteners: [],
    });
    assert.equal(orthoReport.overallVerdict, 'PASS');
    assert.equal(orthoReport.checks.find((c) => c.ruleId === 'constraint_completeness')?.verdict, 'PASS');
    assert.equal(orthoReport.checks.find((c) => c.ruleId === 'over_constraint')?.verdict, 'PASS');
  });

  it('wires designRules into checkDocument gate with refusals, 5-state evidence, and strict UNVERIFIED failure', async () => {
    const floatingDoc = makeFloatingAssemblyDoc();
    const failedCheck = await checkDocument(floatingDoc, undefined, {
      designRules: {
        tolerancePairs: [{ pair: ['base', 'p1'], worstCaseStackMm: 0.3 }], // 0.2mm gap - 0.3mm = -0.1mm!
        fasteners: [],
      },
    });
    assert.equal(failedCheck.ok, false);
    assert.equal(failedCheck.exitCode, 1);
    assert.ok(failedCheck.designRules);
    assert.equal(failedCheck.designRules.overallVerdict, 'FAIL');
    assert.ok(failedCheck.refusals.some((r) => r.code === 'DESIGN_RULES_FAILED'));
    const drEv = failedCheck.evidence.checks.find((c) => c.id === 'design_rules');
    assert.equal(drEv?.status, 'FAIL');

    // Undeclared tolerances + fasteners -> UNVERIFIED -> fails under strict: true
    const cleanDoc = makeConstrainedClearAssemblyDoc();
    const strictUnverified = await checkDocument(cleanDoc, undefined, {
      strict: true,
      designRules: true,
    });
    assert.equal(strictUnverified.ok, false);
    assert.equal(strictUnverified.exitCode, 1);
    assert.equal(strictUnverified.designRules?.overallVerdict, 'UNVERIFIED');
    assert.equal(
      strictUnverified.evidence.checks.find((c) => c.id === 'design_rules')?.status,
      'NOT_RUN',
    );

    // Fully verified clean assembly -> PASS!
    const passedCheck = await checkDocument(cleanDoc, undefined, {
      strict: true,
      designRules: {
        defaultToleranceStackMm: 0.1,
        fasteners: [
          {
            fastenerId: 'bolt-top',
            origin: [0, 0, 20.5],
            accessDirection: [0, 0, 1],
            toolRadiusMm: 3,
            requiredClearanceMm: 30,
          },
        ],
      },
    });
    assert.equal(passedCheck.ok, true);
    assert.equal(passedCheck.exitCode, 0);
    assert.equal(passedCheck.designRules?.overallVerdict, 'PASS');
    assert.equal(
      passedCheck.evidence.checks.find((c) => c.id === 'design_rules')?.status,
      'PASS',
    );
  });

  it('runs end-to-end CLI `barocss-cad check --design-rules --design-rules-config` fail -> fix -> pass', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'cad-dr-cli-'));
    try {
      const badPath = join(tmp, 'bad.bcad');
      const goodPath = join(tmp, 'good.bcad');
      const cfgPath = join(tmp, 'rules.json');
      await saveBcadDocument(badPath, makeFloatingAssemblyDoc());
      await saveBcadDocument(goodPath, makeConstrainedClearAssemblyDoc());
      writeFileSync(
        cfgPath,
        JSON.stringify({
          defaultToleranceStackMm: 0.25,
          fasteners: [
            {
              fastenerId: 'M6-top',
              origin: [0, 0, 20.5],
              accessDirection: [0, 0, 1],
              toolRadiusMm: 3,
              requiredClearanceMm: 30,
            },
          ],
        }),
        'utf8',
      );

      const failCode = await runCli(['check', badPath, '--design-rules-config', cfgPath]);
      assert.equal(failCode, 1);

      const passCode = await runCli(['check', goodPath, '--strict', '--design-rules-config', cfgPath]);
      assert.equal(passCode, 0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('executes full external-agent MCP loop: detect failures (constraint, tolerance, fastener, thermal carryover) -> fix -> re-verify PASS', async () => {
    // Catalog hygiene: CORE_MCP_TOOL_NAMES stays strictly 10; check_design_rules is in STRUCTURED_MCP_TOOLS
    assert.equal(CORE_MCP_TOOL_NAMES.size, 10);
    assert.equal(CORE_MCP_TOOL_NAMES.has('check'), true);
    assert.equal(CORE_MCP_TOOL_NAMES.has('check_design_rules'), false);
    assert.ok(STRUCTURED_MCP_TOOLS.some((t) => t.name === 'check_design_rules'));

    const tmp = mkdtempSync(join(tmpdir(), 'cad-dr-mcp-'));
    try {
      const asmPath = join(tmp, 'assembly.bcad');
      await saveBcadDocument(asmPath, makeFloatingAssemblyDoc());

      const dispatcher = await createMcpDispatcher({
        toolExposure: 'full',
        workspaceDir: tmp,
        paramCheck: 'strict',
      });

      const listed = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
      });
      const tools = (listed?.result as { tools: Array<{ name: string }> }).tools;
      assert.ok(tools.some((t) => t.name === 'check_design_rules'));

      // Step 1: Agent runs `check_design_rules` on failing assembly (floating part + tight tolerance + blocked fastener + hot thermal carryover)
      const hotSequence = {
        steps: [
          {
            stepId: 'heat_plate',
            kind: 'heating',
            residualStates: [
              {
                axis: 'thermal',
                targetPair: ['base', 'p1'],
                magnitude: 120,
                unit: 'C',
                ctePerC: 23e-6,
                characteristicLengthMm: 50,
                retention: 'exponential_decay',
                halfLifeSeconds: 600,
              },
            ],
          },
          {
            stepId: 'assemble_cover',
            kind: 'assembly',
            elapsedSeconds: 60,
            tolerances: [{ pair: ['base', 'p1'], nominalClearanceMm: 0.08, worstCaseStackMm: 0.02 }],
          },
        ],
      };

      const failRes = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'check_design_rules',
          arguments: {
            path: asmPath,
            tolerancePairs: [{ pair: ['base', 'p1'], worstCaseStackMm: 0.3 }],
            fasteners: [
              {
                fastenerId: 'bolt-under',
                origin: [0, 0, 5],
                accessDirection: [0, 0, 1],
                toolRadiusMm: 3,
                requiredClearanceMm: 30,
                ignorePartIds: ['base'],
              },
            ],
            processSequence: hotSequence,
          },
        },
      });
      const failPayload = (failRes?.result as { isError: boolean; structuredContent: Record<string, unknown> });
      // Canonical MCP evidence envelope: measured_fail keeps isError=false so agents receive structured failures cleanly
      assert.equal(failPayload.isError, false);
      assert.equal((failPayload.structuredContent.mcpEnvelope as { outcome: string }).outcome, 'measured_fail');
      assert.equal(failPayload.structuredContent.ok, false);
      assert.equal(failPayload.structuredContent.overallVerdict, 'FAIL');
      const failChecks = failPayload.structuredContent.checks as Array<{
        ruleId: string;
        verdict: string;
        remediation: string | null;
      }>;
      const byIdFail = new Map(failChecks.map((c) => [c.ruleId, c]));
      assert.equal(byIdFail.get('constraint_completeness')?.verdict, 'FAIL');
      assert.equal(byIdFail.get('tolerance_interference')?.verdict, 'FAIL');
      assert.equal(byIdFail.get('fastener_accessibility')?.verdict, 'FAIL');
      assert.equal(byIdFail.get('state_carryover')?.verdict, 'FAIL');
      assert.ok(byIdFail.get('state_carryover')?.remediation?.includes('heat_plate'));

      // Step 2: Agent fixes the assembly (constrained cover at 0.5mm gap, top-accessible fastener, cooled process)
      await saveBcadDocument(asmPath, makeConstrainedClearAssemblyDoc());
      const cooledSequence = {
        steps: [
          hotSequence.steps[0],
          { stepId: 'cool_dwell', kind: 'cooling', elapsedSeconds: 1800 },
          hotSequence.steps[1],
        ],
      };

      const passRes = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'check_design_rules',
          arguments: {
            path: asmPath,
            strict: true,
            tolerancePairs: [{ pair: ['base', 'p1'], worstCaseStackMm: 0.2 }],
            fasteners: [
              {
                fastenerId: 'bolt-top',
                origin: [0, 0, 20.5],
                accessDirection: [0, 0, 1],
                toolRadiusMm: 3,
                requiredClearanceMm: 30,
              },
            ],
            processSequence: cooledSequence,
          },
        },
      });
      const passPayload = (passRes?.result as { isError: boolean; structuredContent: Record<string, unknown> });
      assert.equal(passPayload.isError, false, JSON.stringify(passPayload));
      assert.equal((passPayload.structuredContent.mcpEnvelope as { outcome: string }).outcome, 'pass');
      assert.equal(passPayload.structuredContent.ok, true);
      assert.equal(passPayload.structuredContent.overallVerdict, 'PASS');
      assert.equal(passPayload.structuredContent.passCount, 7);
      assert.equal(passPayload.structuredContent.failCount, 0);
      assert.equal(passPayload.structuredContent.unverifiedCount, 0);

      // Step 3: Also verify core `check` MCP tool accepts `designRules` directly (available even in `--tools core`!)
      const coreCheckRes = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'check',
          arguments: {
            path: asmPath,
            strict: true,
            designRules: {
              defaultToleranceStackMm: 0.2,
              fasteners: [],
              processSequence: cooledSequence,
            },
          },
        },
      });
      const corePayload = (coreCheckRes?.result as { isError: boolean; structuredContent: Record<string, unknown> });
      assert.equal(corePayload.isError, false, JSON.stringify(corePayload));
      assert.equal((corePayload.structuredContent.mcpEnvelope as { outcome: string }).outcome, 'pass');
      assert.equal(corePayload.structuredContent.ok, true);
      assert.equal(
        (corePayload.structuredContent.designRules as { overallVerdict: string }).overallVerdict,
        'PASS',
      );
      // Step 4: Undeclared multi-step carryover in strict MCP mode -> strict_not_run + UNVERIFIED (no silent false-PASS!)
      const unverifiedRes = await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'check_design_rules',
          arguments: {
            path: asmPath,
            strict: true,
            defaultToleranceStackMm: 0.2,
            fasteners: [],
            processSequence: {
              steps: [
                { stepId: 'heat_plate', kind: 'heating' },
                { stepId: 'assemble_cover', kind: 'assembly' },
              ],
            },
          },
        },
      });
      const unverifiedPayload = (unverifiedRes?.result as { isError: boolean; structuredContent: Record<string, unknown> });
      assert.equal(unverifiedPayload.isError, false);
      assert.equal(
        (unverifiedPayload.structuredContent.mcpEnvelope as { outcome: string }).outcome,
        'strict_not_run',
      );
      assert.equal(unverifiedPayload.structuredContent.overallVerdict, 'UNVERIFIED');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
