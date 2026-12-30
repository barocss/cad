import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { emptyDoc, type PartInstance, type StudioDoc } from '@barocss/cad-model/engine/doc';
import {
  CORE_MCP_TOOL_NAMES,
  CliRefusalError,
  MEASURE_JOINTS_SCHEMA,
  STRUCTURED_MCP_TOOLS,
  buildCommandsSchemas,
  createMcpDispatcher,
  measureJoints,
  measureToolExposureSavings,
  runCli,
  saveBcadDocumentSafe,
} from '../src/index.ts';

async function callTool(
  dispatcher: Awaited<ReturnType<typeof createMcpDispatcher>>,
  id: number,
  name: string,
  args: Record<string, unknown> = {},
) {
  const resp = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  assert.ok(resp && resp.result, `expected tool result for ${name}`);
  return resp.result as {
    isError: boolean;
    content: Array<{ type: string; text: string }>;
    structuredContent: Record<string, unknown>;
  };
}

test('#3860 MCP schema & 10-tool core budget: compare_bodies exposed in full tier only with valid schemas', () => {
  const metrics = measureToolExposureSavings(STRUCTURED_MCP_TOOLS);
  assert.equal(metrics.core.toolCount, 10);
  assert.equal(CORE_MCP_TOOL_NAMES.size, 10);
  assert.equal(CORE_MCP_TOOL_NAMES.has('compare_bodies'), false);

  const spec = STRUCTURED_MCP_TOOLS.find(t => t.name === 'compare_bodies');
  assert.ok(spec, 'compare_bodies must be registered in STRUCTURED_MCP_TOOLS');
  assert.equal(spec.annotations?.readOnlyHint, true);

  const catalog = buildCommandsSchemas();
  assert.ok(catalog.cliCommands.some(c => c.name === 'compare-bodies'));
  assert.ok(catalog.mcpStructuredTools.some(t => t.name === 'compare_bodies'));
});

test('#3860 MCP & CLI compare_bodies: revision diff, STEP round-trip self-verification, and sandbox guards', async () => {
  const root = mkdtempSync(join(tmpdir(), 'barocss-compare-bodies-3860-'));
  const workspace = join(root, 'ws');
  const outside = join(root, 'outside');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(outside, { recursive: true });

  const revAPath = join(workspace, 'revA.bcad');
  const revBPath = join(workspace, 'revB.bcad');
  const stepPath = join(workspace, 'revA.step');
  const outJsonPath = join(workspace, 'diff.json');
  const outsideFile = join(outside, 'secret.bcad');
  writeFileSync(outsideFile, '{}', 'utf8');

  const mcp = await createMcpDispatcher({
    workspaceDir: workspace,
    allowedDirs: [workspace],
    toolExposure: 'full',
    paramCheck: 'strict',
  });

  try {
    // 1. Author revA (40x40x10 block with 4.0 mm pocket via subtract) & export STEP + save .bcad
    assert.equal((await callTool(mcp, 1, 'doc_create', { path: revAPath, overwrite: true })).isError, false);
    const runRevA = await callTool(mcp, 2, 'feature_add', {
      features: [
        { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
        { kind: 'extrude', sketch: 0, height: 10 },
        { kind: 'sketch', profile: 'rectangle', min: [10, 10], max: [30, 30], plane: { origin: [0, 0, 6.0], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
        { kind: 'extrude', sketch: 2, height: 6.0 },
        { kind: 'difference', target: 1, tool: 3 },
      ],
    });
    assert.equal(runRevA.isError, false, JSON.stringify(runRevA.structuredContent));
    assert.equal((await callTool(mcp, 3, 'doc_save', { path: revAPath })).isError, false);

    const expStep = await callTool(mcp, 4, 'export_step', { out: stepPath, name: 'revA' });
    assert.equal(expStep.isError, false, JSON.stringify(expStep.structuredContent));
    assert.equal(existsSync(stepPath), true);

    // 2. STEP round-trip self-verification: active session doc vs exported STEP file
    const rtCmp = await callTool(mcp, 5, 'compare_bodies', {
      pathB: stepPath,
      tolerance: 0.01,
      spacing: 1.5,
    });
    assert.equal(rtCmp.isError, false, JSON.stringify(rtCmp.structuredContent));
    assert.equal(rtCmp.structuredContent.identical, true);
    assert.equal((rtCmp.structuredContent.onlyInA as unknown[]).length, 0);
    assert.equal((rtCmp.structuredContent.onlyInB as unknown[]).length, 0);

    // 3. Author revB (same block, pocket depth changed to 4.5 mm -> floor at z=5.5)
    assert.equal((await callTool(mcp, 6, 'doc_create', { path: revBPath, overwrite: true })).isError, false);
    const runRevB = await callTool(mcp, 7, 'feature_add', {
      features: [
        { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
        { kind: 'extrude', sketch: 0, height: 10 },
        { kind: 'sketch', profile: 'rectangle', min: [10, 10], max: [30, 30], plane: { origin: [0, 0, 5.5], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
        { kind: 'extrude', sketch: 2, height: 6.5 },
        { kind: 'difference', target: 1, tool: 3 },
      ],
    });
    assert.equal(runRevB.isError, false, JSON.stringify(runRevB.structuredContent));
    assert.equal((await callTool(mcp, 8, 'doc_save', { path: revBPath })).isError, false);

    // 4. MCP compare_bodies between revA.bcad and revB.bcad
    const diffRes = await callTool(mcp, 9, 'compare_bodies', {
      pathA: revAPath,
      pathB: revBPath,
      tolerance: 0.01,
      spacing: 1.5,
    });
    assert.equal(diffRes.isError, false, JSON.stringify(diffRes.structuredContent));
    assert.equal(diffRes.structuredContent.identical, false);
    assert.ok(Math.abs((diffRes.structuredContent.maxDeviationMM as number) - 0.5) < 1e-2);
    assert.equal((diffRes.structuredContent.onlyInA as unknown[]).length, 1);
    assert.equal((diffRes.structuredContent.onlyInB as unknown[]).length, 1);

    // 5. File scope sandbox blocks outside paths
    const blocked = await callTool(mcp, 10, 'compare_bodies', {
      pathA: outsideFile,
      pathB: revBPath,
    });
    assert.equal(blocked.isError, true);
    assert.equal((blocked.structuredContent.refusal as { code: string }).code, 'FILE_SCOPE_DENIED');

    // 6. CLI compare-bodies subcommand writes deterministic JSON report
    const exitCode = await runCli([
      'compare-bodies',
      revAPath,
      revBPath,
      '--tolerance', '0.01',
      '--spacing', '1.5',
      '--out', outJsonPath,
    ]);
    assert.equal(exitCode, 0);
    assert.equal(existsSync(outJsonPath), true);
    const cliJson = JSON.parse(readFileSync(outJsonPath, 'utf8'));
    assert.equal(cliJson.ok, true);
    assert.equal(cliJson.identical, false);
    assert.ok(Math.abs(cliJson.maxDeviationMM - 0.5) < 1e-2);
  } finally {
    mcp.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

// -----------------------------------------------------------------------------
// Issue #6220: Evidence Gate G1 — measure_joints (airGapMm & overlapMm3)
// -----------------------------------------------------------------------------

function makeBoxPartDoc(w: number, d: number, h: number): StudioDoc {
  return {
    ...emptyDoc(),
    nodes: [
      {
        id: 'sk1',
        kind: 'sketch',
        profile: 'rectangle',
        min: [0, 0],
        max: [w, d],
      } as unknown as StudioDoc['nodes'][number],
      {
        id: 'ex1',
        kind: 'extrude',
        sketch: 0,
        height: h,
      } as unknown as StudioDoc['nodes'][number],
    ],
  };
}

function makeTwoPartAssembly(bPosition: [number, number, number]): StudioDoc {
  const partA: PartInstance = {
    id: 'part_a',
    name: 'base_plate',
    doc: makeBoxPartDoc(20, 20, 10),
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    grounded: true,
  };
  const partB: PartInstance = {
    id: 'part_b',
    name: 'top_bracket',
    doc: makeBoxPartDoc(20, 20, 10),
    position: bPosition,
    rotation: [0, 0, 0],
    grounded: false,
  };
  return {
    ...emptyDoc(),
    instances: [partA, partB],
  };
}

test('#6220: measureJoints fails both air gaps (>0.25mm) and solid overlaps (>0.5mm3), passes flush joints, and wires MCP assembly.measure_joints + CLI measure-joints', async () => {
  // 1. Flush mated pair (z=0..10 touches z=10..20) -> PASS & strict G1 PASS
  const flushDoc = makeTwoPartAssembly([0, 0, 10]);
  const flushRep = measureJoints({
    doc: flushDoc,
    pairs: [{ a: 'part_a', b: 'part_b', label: 'base_to_bracket' }],
  });
  assert.equal(flushRep.schema, MEASURE_JOINTS_SCHEMA);
  assert.equal(flushRep.passed, true);
  assert.equal(flushRep.gateG1.passed, true);
  assert.equal(flushRep.gateG1.strictPassed, true);
  assert.equal(flushRep.joints[0].status, 'PASS');
  assert.equal(flushRep.joints[0].airGapMm, 0);
  assert.equal(flushRep.joints[0].overlapMm3, 0);
  assert.deepEqual(flushRep.joints[0].failureReasons, []);

  // 2. Floating air gap (2.0 mm gap in +Z) -> FAIL with exact correctionDeltaMm = [0, 0, -2]
  const gapDoc = makeTwoPartAssembly([0, 0, 12]);
  const gapRep = measureJoints({
    doc: gapDoc,
    pairs: [{ a: 'part_a', b: 'part_b', label: 'floating_bracket' }],
  });
  assert.equal(gapRep.passed, false);
  assert.equal(gapRep.gateG1.passed, false);
  assert.equal(gapRep.joints[0].status, 'FAIL');
  assert.deepEqual(gapRep.joints[0].failureReasons, ['air_gap_exceeded']);
  assert.ok(Math.abs(gapRep.joints[0].airGapMm - 2.0) < 1e-3, `expected ~2.0 mm gap, got ${gapRep.joints[0].airGapMm}`);
  assert.equal(gapRep.joints[0].overlapMm3, 0);
  assert.ok(Math.abs(gapRep.joints[0].correctionDeltaMm[2] + 2.0) < 1e-3, `expected dz ~ -2.0, got ${JSON.stringify(gapRep.joints[0].correctionDeltaMm)}`);
  assert.ok(Math.abs(gapRep.joints[0].contactWorldPos[2] - 11.0) < 1e-3);
  assert.match(gapRep.joints[0].guidance, /floating/i);

  // 3. Solid overlap (2.0 mm penetration -> 20*20*2 = 800 mm3 overlap) -> FAIL with relief guidance
  const overlapDoc = makeTwoPartAssembly([0, 0, 8]);
  const overlapRep = measureJoints({
    doc: overlapDoc,
    pairs: [{ a: 'part_a', b: 'part_b', label: 'colliding_bracket' }],
  });
  assert.equal(overlapRep.passed, false);
  assert.equal(overlapRep.gateG1.passed, false);
  assert.equal(overlapRep.joints[0].status, 'FAIL');
  assert.deepEqual(overlapRep.joints[0].failureReasons, ['overlap_exceeded']);
  assert.equal(overlapRep.joints[0].airGapMm, 0);
  assert.ok(Math.abs(overlapRep.joints[0].overlapMm3 - 800) < 1.0, `expected ~800 mm3 overlap, got ${overlapRep.joints[0].overlapMm3}`);
  assert.ok(Math.abs(overlapRep.joints[0].correctionDeltaMm[2]) > 0.5, `expected non-zero Z relief vector, got ${JSON.stringify(overlapRep.joints[0].correctionDeltaMm)}`);
  assert.match(overlapRep.joints[0].guidance, /overlap/i);

  // 4. Auto-adjacent pair discovery when `pairs` omitted
  const autoRep = measureJoints({ doc: flushDoc });
  assert.equal(autoRep.pairSelectionMode, 'auto-adjacent');
  assert.equal(autoRep.joints.length, 1);
  assert.equal(autoRep.passed, true);

  // 4b. R2 regression (CE2e): FAIL pair must NEVER report strictG1Passed: true even if strictG1OverlapMm3 > maxOverlapMm3
  const slightOverlapDoc = makeTwoPartAssembly([0, 0, 9.9999]); // 20*20*0.0001 = 0.04 mm3 overlap
  const ce2eRep = measureJoints({
    doc: slightOverlapDoc,
    pairs: [{ a: 'part_a', b: 'part_b', maxOverlapMm3: 0.005 }],
    strictG1OverlapMm3: 0.1,
  });
  assert.equal(ce2eRep.joints[0].status, 'FAIL');
  assert.deepEqual(ce2eRep.joints[0].failureReasons, ['overlap_exceeded']);
  assert.equal(ce2eRep.joints[0].strictG1Passed, false);
  assert.equal(ce2eRep.gateG1.strictPassed, false);

  // 4c. R2 regression (CE2f): explicit autoAdjacencyMm must NOT pair distant parts even when parts.length <= 6
  const threePartDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'pA', name: 'pA', doc: makeBoxPartDoc(20, 20, 10), position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
      { id: 'pB', name: 'pB', doc: makeBoxPartDoc(20, 20, 10), position: [20, 0, 0], rotation: [0, 0, 0], grounded: false },
      { id: 'pC', name: 'pC', doc: makeBoxPartDoc(20, 20, 10), position: [500, 0, 0], rotation: [0, 0, 0], grounded: false },
    ],
  };
  const ce2fRep = measureJoints({ doc: threePartDoc, autoAdjacencyMm: 5 });
  assert.equal(ce2fRep.pairSelectionMode, 'auto-adjacent');
  assert.equal(ce2fRep.joints.length, 1);
  assert.equal(ce2fRep.joints[0].a, 'pA');
  assert.equal(ce2fRep.joints[0].b, 'pB');
  assert.equal(ce2fRep.passed, true);

  // 5. Refusals on unknown part or self-pair
  assert.throws(
    () => measureJoints({ doc: flushDoc, pairs: [{ a: 'part_a', b: 'missing_part' }] }),
    err => err instanceof CliRefusalError && err.refusal.code === 'PART_NOT_FOUND',
  );
  assert.throws(
    () => measureJoints({ doc: flushDoc, pairs: [{ a: 'part_a', b: 'part_a' }] }),
    err => err instanceof CliRefusalError && err.refusal.code === 'INVALID_PARAMS',
  );

  // 6. MCP `assembly` action `measure_joints` + CLI `measure-joints`
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'barocss-measure-joints-6220-')));
  try {
    const gapBcad = join(root, 'gap.bcad');
    const outJson = join(root, 'joints.json');
    await saveBcadDocumentSafe(gapBcad, gapDoc);

    const mcp = await createMcpDispatcher({
      workspaceDir: root,
      allowedDirs: [root],
      toolExposure: 'full',
      loadEnvPlugins: false,
      paramCheck: 'off',
    });
    try {
      const res = await callTool(mcp, 1, 'assembly', {
        action: 'measure_joints',
        docPath: gapBcad,
        pairs: [{ a: 'base_plate', b: 'top_bracket' }],
      });
      assert.equal(res.isError, false);
      assert.equal(res.structuredContent.passed, false);
      assert.equal((res.structuredContent.gateG1 as { failCount: number }).failCount, 1);

      // Non-array pairs refused even with paramCheck='off'
      const badPairs = await callTool(mcp, 2, 'assembly', {
        action: 'measure_joints',
        docPath: gapBcad,
        pairs: 'not-an-array',
      });
      assert.equal(badPairs.isError, true);
    } finally {
      mcp.dispose();
    }

    const cliCode = await runCli([
      'measure-joints',
      gapBcad,
      '--pairs', JSON.stringify([{ a: 'part_a', b: 'part_b' }]),
      '--out', outJson,
    ]);
    assert.equal(cliCode, 1);
    const cliData = JSON.parse(readFileSync(outJson, 'utf8')) as { gateG1: { passed: boolean }; joints: Array<{ airGapMm: number }> };
    assert.equal(cliData.gateG1.passed, false);
    assert.ok(Math.abs(cliData.joints[0].airGapMm - 2.0) < 1e-3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
