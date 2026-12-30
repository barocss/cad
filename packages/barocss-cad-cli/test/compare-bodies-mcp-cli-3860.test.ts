import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { emptyDoc, type PartInstance, type StudioDoc } from '@barocss/cad-model/engine/doc';
import {
  CORE_MCP_TOOL_NAMES,
  CliRefusalError,
  KNOLLING_CATALOG_SCHEMA,
  MEASURE_JOINTS_SCHEMA,
  STRUCTURED_MCP_TOOLS,
  buildCommandsSchemas,
  createMcpDispatcher,
  detectImageFormat,
  generateKnollingCatalog,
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

// -----------------------------------------------------------------------------
// Issue #6233 Regression: Analytical Coaxial/Parallel Cylindrical Bore Clearance
// -----------------------------------------------------------------------------

function makeHollowCollarDoc(rOuter: number, rBore: number, height: number): StudioDoc {
  return {
    ...emptyDoc(),
    nodes: [
      { id: 'sk_outer', kind: 'sketch', profile: 'circle', center: [0, 0], radius: rOuter } as unknown as StudioDoc['nodes'][number],
      { id: 'ex_outer', kind: 'extrude', sketch: 0, height } as unknown as StudioDoc['nodes'][number],
      { id: 'sk_bore', kind: 'sketch', profile: 'circle', center: [0, 0], radius: rBore, plane: { origin: [0, 0, -2], normal: [0, 0, 1], xAxis: [1, 0, 0] } } as unknown as StudioDoc['nodes'][number],
      { id: 'ex_bore', kind: 'extrude', sketch: 2, height: height + 4 } as unknown as StudioDoc['nodes'][number],
      { id: 'collar_cut', kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' } } as unknown as StudioDoc['nodes'][number],
    ],
  };
}

function makeShaftDoc(rShaft: number, height: number): StudioDoc {
  return {
    ...emptyDoc(),
    nodes: [
      { id: 'sk_sh', kind: 'sketch', profile: 'circle', center: [0, 0], radius: rShaft } as unknown as StudioDoc['nodes'][number],
      { id: 'ex_sh', kind: 'extrude', sketch: 0, height } as unknown as StudioDoc['nodes'][number],
    ],
  };
}

function makeToothedGearBoreDoc(teeth: number, rRoot: number, rTip: number, rBore: number, height: number): StudioDoc {
  // Build a multi-tooth polygon (>64 side faces) with a circular analytic bore so measureMinClearance
  // takes the coarse-tessellation branch (faces > 48 => segs=4) and must rely on #6222 analytic refinement.
  const pts: [number, number][] = [];
  const steps = teeth * 4;
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const phase = i % 4;
    const r = phase === 1 || phase === 2 ? rTip : rRoot;
    pts.push([Number((Math.cos(a) * r).toFixed(6)), Number((Math.sin(a) * r).toFixed(6))]);
  }
  return {
    ...emptyDoc(),
    nodes: [
      { id: 'sk_gear', kind: 'sketch', profile: 'polygon', points: pts } as unknown as StudioDoc['nodes'][number],
      { id: 'ex_gear', kind: 'extrude', sketch: 0, height } as unknown as StudioDoc['nodes'][number],
      { id: 'sk_bore', kind: 'sketch', profile: 'circle', center: [0, 0], radius: rBore, plane: { origin: [0, 0, -2], normal: [0, 0, 1], xAxis: [1, 0, 0] } } as unknown as StudioDoc['nodes'][number],
      { id: 'ex_bore', kind: 'extrude', sketch: 2, height: height + 4 } as unknown as StudioDoc['nodes'][number],
      { id: 'gear_cut', kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' } } as unknown as StudioDoc['nodes'][number],
    ],
  };
}

function makeCollarWithKeywayTabDoc(rOuter: number, rBore: number, tabInnerY: number, height: number): StudioDoc {
  // Collar with bore r=5.15 plus an internal keyway tab protruding down to y=tabInnerY (5.05 mm)
  return {
    ...emptyDoc(),
    nodes: [
      { id: 'sk_outer', kind: 'sketch', profile: 'circle', center: [0, 0], radius: rOuter } as unknown as StudioDoc['nodes'][number],
      { id: 'ex_outer', kind: 'extrude', sketch: 0, height } as unknown as StudioDoc['nodes'][number],
      { id: 'sk_bore', kind: 'sketch', profile: 'circle', center: [0, 0], radius: rBore, plane: { origin: [0, 0, -2], normal: [0, 0, 1], xAxis: [1, 0, 0] } } as unknown as StudioDoc['nodes'][number],
      { id: 'ex_bore', kind: 'extrude', sketch: 2, height: height + 4 } as unknown as StudioDoc['nodes'][number],
      { id: 'collar_cut', kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' } } as unknown as StudioDoc['nodes'][number],
      { id: 'sk_tab', kind: 'sketch', profile: 'rectangle', min: [-1.0, tabInnerY], max: [1.0, rBore + 1.0] } as unknown as StudioDoc['nodes'][number],
      { id: 'ex_tab', kind: 'extrude', sketch: 5, height } as unknown as StudioDoc['nodes'][number],
      { id: 'collar_tab', kind: 'union', left: { node: 4, side: 'solid' }, right: { node: 6, side: 'solid' } } as unknown as StudioDoc['nodes'][number],
    ],
  };
}

test('#6233: measureJoints reports exact analytical coaxial/parallel cylindrical bore clearance (no chordal sagitta under-reporting) across coaxial, coarse-gear, eccentric, interfering, keyway-tab, and axially separated cases', () => {
  // 1. Minimal repro from #6233: collar (r_outer=10, r_bore=5.15, h=10) + shaft (r=5.00, h=20) on axis=X
  const rotToX: [number, number, number] = [0, 90, 0]; // +Z -> +X
  const coaxialXDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'collar', name: 'collar', doc: makeHollowCollarDoc(10, 5.15, 10), position: [-5, 0, 0], rotation: rotToX, grounded: true },
      { id: 'shaft', name: 'shaft', doc: makeShaftDoc(5.0, 20), position: [-10, 0, 0], rotation: rotToX, grounded: false },
    ],
  };
  const coaxialRep = measureJoints({
    doc: coaxialXDoc,
    pairs: [{ a: 'collar', b: 'shaft', label: 'collar_shaft_x' }],
    defaultMaxAirGapMm: 0.25,
    defaultMaxOverlapMm3: 0.001,
  });
  assert.equal(coaxialRep.passed, true);
  assert.equal(coaxialRep.joints[0].status, 'PASS');
  assert.equal(coaxialRep.joints[0].overlapMm3, 0);
  assert.ok(
    Math.abs(coaxialRep.joints[0].airGapMm - 0.15) < 1e-3,
    `expected exact analytical 0.1500 mm clearance (no sagitta under-reporting), got ${coaxialRep.joints[0].airGapMm}`,
  );
  const deltaMag = Math.hypot(...coaxialRep.joints[0].correctionDeltaMm);
  assert.ok(Math.abs(deltaMag - 0.15) < 1e-3, `expected |correctionDeltaMm| ~ 0.15, got ${deltaMag}`);
  const contactRadius = Math.hypot(coaxialRep.joints[0].contactWorldPos[1], coaxialRep.joints[0].contactWorldPos[2]);
  assert.ok(Math.abs(contactRadius - 5.075) < 1e-2, `expected contactWorldPos radial distance ~5.075 mm, got ${contactRadius}`);

  // 2. Coarse-tessellation high-face-count gear bore (z=16 teeth, >64 faces, R_bore=5.00, pin r=4.85 -> exact 0.1500 mm, NOT 0.1204 mm)
  const gearDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'gear', name: 'brass_gear', doc: makeToothedGearBoreDoc(16, 12, 14, 5.0, 10), position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
      { id: 'pin', name: 'output_shaft', doc: makeShaftDoc(4.85, 20), position: [0, 0, -5], rotation: [0, 0, 0], grounded: false },
    ],
  };
  const gearRep = measureJoints({
    doc: gearDoc,
    pairs: [{ a: 'gear', b: 'pin', label: 'gear_bore_pin' }],
    defaultMaxAirGapMm: 0.25,
    defaultMaxOverlapMm3: 0.001,
  });
  assert.equal(gearRep.passed, true);
  assert.equal(gearRep.joints[0].overlapMm3, 0);
  assert.ok(
    Math.abs(gearRep.joints[0].airGapMm - 0.15) < 1e-3,
    `expected exact 0.1500 mm gear bore clearance (NOT ~0.1204 mm sagitta), got ${gearRep.joints[0].airGapMm}`,
  );

  // 3. Eccentric shaft (radial offset dy=0.05 mm on axis=X -> exact 0.1000 mm clearance)
  const eccentricDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'collar', name: 'collar', doc: makeHollowCollarDoc(10, 5.15, 10), position: [-5, 0, 0], rotation: rotToX, grounded: true },
      { id: 'shaft', name: 'shaft', doc: makeShaftDoc(5.0, 20), position: [-10, 0.05, 0], rotation: rotToX, grounded: false },
    ],
  };
  const eccRep = measureJoints({
    doc: eccentricDoc,
    pairs: [{ a: 'collar', b: 'shaft', label: 'eccentric_shaft' }],
  });
  assert.equal(eccRep.passed, true);
  assert.equal(eccRep.joints[0].overlapMm3, 0);
  assert.ok(
    Math.abs(eccRep.joints[0].airGapMm - 0.1) < 1e-3,
    `expected exact 0.1000 mm eccentric clearance, got ${eccRep.joints[0].airGapMm}`,
  );
  assert.ok(
    Math.abs(eccRep.joints[0].correctionDeltaMm[1] - 0.1) < 1e-3,
    `expected correctionDeltaMm.y ~ +0.1000 mm, got ${JSON.stringify(eccRep.joints[0].correctionDeltaMm)}`,
  );

  // 4. Interfering shaft (r_shaft=5.20 mm inside r_bore=5.15 mm -> airGapMm=0, overlapMm3>0, FAIL)
  const interferingDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'collar', name: 'collar', doc: makeHollowCollarDoc(10, 5.15, 10), position: [-5, 0, 0], rotation: rotToX, grounded: true },
      { id: 'shaft', name: 'shaft', doc: makeShaftDoc(5.2, 20), position: [-10, 0, 0], rotation: rotToX, grounded: false },
    ],
  };
  const intRep = measureJoints({
    doc: interferingDoc,
    pairs: [{ a: 'collar', b: 'shaft', label: 'interfering_shaft' }],
  });
  assert.equal(intRep.passed, false);
  assert.equal(intRep.joints[0].status, 'FAIL');
  assert.deepEqual(intRep.joints[0].failureReasons, ['overlap_exceeded']);
  assert.equal(intRep.joints[0].airGapMm, 0);
  assert.ok(intRep.joints[0].overlapMm3 > 10, `expected >10 mm3 annular overlap, got ${intRep.joints[0].overlapMm3}`);

  // 5. Closer non-cylindrical feature (keyway tab at y=5.05 mm inside r=5.15 mm bore with r=5.00 mm shaft -> MUST report 0.0500 mm, NOT mask to 0.1500 mm!)
  const keywayDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'collar', name: 'collar', doc: makeCollarWithKeywayTabDoc(10, 5.15, 5.05, 10), position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
      { id: 'shaft', name: 'shaft', doc: makeShaftDoc(5.0, 20), position: [0, 0, -5], rotation: [0, 0, 0], grounded: false },
    ],
  };
  const keywayRep = measureJoints({
    doc: keywayDoc,
    pairs: [{ a: 'collar', b: 'shaft', label: 'keyway_tab' }],
  });
  assert.equal(keywayRep.passed, true);
  assert.equal(keywayRep.joints[0].overlapMm3, 0);
  assert.ok(
    Math.abs(keywayRep.joints[0].airGapMm - 0.05) < 5e-3,
    `expected closer keyway tab clearance ~0.0500 mm (must not mask to 0.1500 mm), got ${keywayRep.joints[0].airGapMm}`,
  );

  // 6. Axially separated shaft (collar x in [-5, 5], shaft x in [8, 28] -> true 3D distance >= 3.0000 mm, NOT radial 0.1500 mm!)
  const axialSepDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'collar', name: 'collar', doc: makeHollowCollarDoc(10, 5.15, 10), position: [-5, 0, 0], rotation: rotToX, grounded: true },
      { id: 'shaft', name: 'shaft', doc: makeShaftDoc(5.0, 20), position: [8, 0, 0], rotation: rotToX, grounded: false },
    ],
  };
  const axialRep = measureJoints({
    doc: axialSepDoc,
    pairs: [{ a: 'collar', b: 'shaft', label: 'axially_separated' }],
  });
  assert.equal(axialRep.passed, false);
  assert.equal(axialRep.joints[0].status, 'FAIL');
  assert.deepEqual(axialRep.joints[0].failureReasons, ['air_gap_exceeded']);
  const expected3d = Math.hypot(3.0, 0.15);
  assert.ok(
    Math.abs(axialRep.joints[0].airGapMm - expected3d) < 0.05,
    `expected true 3D axial distance ~${expected3d.toFixed(4)} mm (NOT radial 0.1500 mm), got ${axialRep.joints[0].airGapMm}`,
  );
});

test('Handbook Tier 2 Item 4: measureJoints floating-part air_gap > 0.25 mm FAIL gate (airGapFailures) + Knolling single-part exploded catalog (PNG sheet + .bcad + MCP sandbox)', async () => {
  // 1. Tight clearance 0.15 mm <= 0.25 mm -> PASS with 0 airGapFailures
  const tightDoc = makeTwoPartAssembly([0, 0, 10.15]);
  const tightRep = measureJoints({ doc: tightDoc, maxAirGapMm: 0.25 });
  assert.equal(tightRep.passed, true);
  assert.equal(tightRep.airGapFailures.length, 0);
  assert.equal(tightRep.gateG1.floatingPartCount, 0);

  // 2. Floating part at 0.8 mm gap (> 0.25 mm) -> FAIL with airGapFailures populated
  const float08Doc = makeTwoPartAssembly([0, 0, 10.8]);
  const float08Rep = measureJoints({ doc: float08Doc, maxAirGapMm: 0.25 });
  assert.equal(float08Rep.passed, false);
  assert.equal(float08Rep.gateG1.passed, false);
  assert.equal(float08Rep.airGapFailures.length, 1);
  assert.equal(float08Rep.airGapFailures[0].partId, 'part_b');
  assert.equal(float08Rep.airGapFailures[0].nearestPartId, 'part_a');
  assert.equal(float08Rep.airGapFailures[0].kind, 'floating_part');
  assert.ok(
    Math.abs(float08Rep.airGapFailures[0].minClearanceMm - 0.8) < 1e-3,
    `expected ~0.8 mm floating gap, got ${float08Rep.airGapFailures[0].minClearanceMm}`,
  );
  assert.ok(Math.abs(float08Rep.airGapFailures[0].correctionDeltaMm[2] + 0.8) < 1e-3);

  // 3. Anti-loophole: 3-part doc where part_a & part_b touch, while part_c floats 120 mm away (beyond default autoAdjacencyMm=50)
  // AND even if caller explicitly specifies only pairs: [{ a: 'part_a', b: 'part_b' }]!
  const distantFloatDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'part_a', name: 'base', doc: makeBoxPartDoc(20, 20, 10), position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
      { id: 'part_b', name: 'lid', doc: makeBoxPartDoc(20, 20, 10), position: [0, 0, 10], rotation: [0, 0, 0], grounded: false },
      { id: 'part_c', name: 'floater', doc: makeBoxPartDoc(10, 10, 10), position: [140, 0, 0], rotation: [0, 0, 0], grounded: false },
    ],
  };
  const distantRep = measureJoints({
    doc: distantFloatDoc,
    pairs: [{ a: 'part_a', b: 'part_b' }],
  });
  assert.equal(distantRep.joints[0].status, 'PASS');
  assert.equal(distantRep.passed, false, 'floating part_c must fail assembly Gate G1 even when omitted from explicit pairs');
  assert.equal(distantRep.airGapFailures.length, 1);
  assert.equal(distantRep.airGapFailures[0].partId, 'part_c');
  assert.ok(Math.abs(distantRep.airGapFailures[0].minClearanceMm - 120) < 1e-2);

  // 4. Disconnected 2-part floating sub-assembly ({pA, pB} touching, {pC, pD} touching, 1.5 mm gap between pairs)
  const splitSubDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'pA', name: 'pA', doc: makeBoxPartDoc(20, 20, 10), position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
      { id: 'pB', name: 'pB', doc: makeBoxPartDoc(20, 20, 10), position: [0, 0, 10], rotation: [0, 0, 0], grounded: false },
      { id: 'pC', name: 'pC', doc: makeBoxPartDoc(20, 20, 10), position: [21.5, 0, 0], rotation: [0, 0, 0], grounded: false },
      { id: 'pD', name: 'pD', doc: makeBoxPartDoc(20, 20, 10), position: [21.5, 0, 10], rotation: [0, 0, 0], grounded: false },
    ],
  };
  const splitRep = measureJoints({ doc: splitSubDoc, maxAirGapMm: 0.25 });
  assert.equal(splitRep.passed, false);
  assert.equal(splitRep.airGapFailures.length, 1);
  assert.equal(splitRep.airGapFailures[0].kind, 'disconnected_component');
  assert.ok(Math.abs(splitRep.airGapFailures[0].minClearanceMm - 1.5) < 1e-2);

  // 5. Knolling single-part exploded catalog on multi-part .barocad + PNG sheet + .bcad + MCP sandbox
  const barocadSource = [
    'part base_plate at=[0, 0, 0]:',
    '  box b size=[40, 30, 8]',
    'part pillar at=[0, 0, 8]:',
    '  cylinder c r=6 h=35 axis=z at=[0, 0, 17.5]',
    'part cap at=[0, 0, 43]:',
    '  box k size=[22, 22, 6]',
  ].join('\n');

  const root = realpathSync(mkdtempSync(join(tmpdir(), 'barocss-knolling-t2-')));
  try {
    const sheetOut = join(root, 'knolling_sheet.png');
    const docOut = join(root, 'knolling_grid.bcad');
    const knollRep = await generateKnollingCatalog({
      source: barocadSource,
      columns: 3,
      paddingMm: 20,
      tilePx: 96,
      sheetOut,
      docOut,
    });
    assert.equal(knollRep.schema, KNOLLING_CATALOG_SCHEMA);
    assert.equal(knollRep.passed, true);
    assert.equal(knollRep.sourceKind, 'barocad');
    assert.equal(knollRep.partCount, 3);
    assert.equal(knollRep.monolithicPartCount, 3);
    assert.equal(knollRep.grid.columns, 3);
    assert.equal(knollRep.grid.rows, 1);
    assert.equal(knollRep.sheetOut, sheetOut);
    assert.match(knollRep.sheetSha256 ?? '', /^[a-f0-9]{64}$/);
    assert.equal(detectImageFormat(readFileSync(sheetOut)), 'png');
    assert.equal(existsSync(docOut), true);

    // Verify zero XY overlap between all placed Knolling parts (guaranteed >= paddingMm gap)
    for (let i = 0; i < knollRep.parts.length; i++) {
      const a = knollRep.parts[i];
      assert.equal(a.singleConnectedSolid, true);
      assert.equal(a.manifold, true);
      assert.ok(a.volumeMm3 !== null && a.volumeMm3 > 0);
      assert.ok(Math.abs(a.knollingPlacement.placedMinMm[2]) < 1e-3, 'each part should rest on z=0');
      for (let j = i + 1; j < knollRep.parts.length; j++) {
        const b = knollRep.parts[j];
        const dx = Math.max(0, Math.max(a.knollingPlacement.placedMinMm[0] - b.knollingPlacement.placedMaxMm[0], b.knollingPlacement.placedMinMm[0] - a.knollingPlacement.placedMaxMm[0]));
        const dy = Math.max(0, Math.max(a.knollingPlacement.placedMinMm[1] - b.knollingPlacement.placedMaxMm[1], b.knollingPlacement.placedMinMm[1] - a.knollingPlacement.placedMaxMm[1]));
        assert.ok(Math.hypot(dx, dy) >= 20 - 1e-2, `expected >= 20 mm Knolling gap between ${a.partName} and ${b.partName}`);
      }
    }

    // MCP assembly.knolling_catalog + workspace sandbox refusal on path traversal
    const mcp = await createMcpDispatcher({
      workspaceDir: root,
      allowedDirs: [root],
      toolExposure: 'full',
      loadEnvPlugins: false,
      paramCheck: 'off',
    });
    try {
      const mcpSheet = join(root, 'mcp_knolling.png');
      const okRes = await callTool(mcp, 1, 'assembly', {
        action: 'knolling_catalog',
        source: barocadSource,
        paddingMm: 15,
        tilePx: 96,
        sheetOut: 'mcp_knolling.png',
      });
      assert.equal(okRes.isError, false, JSON.stringify(okRes.structuredContent));
      assert.equal(okRes.structuredContent.partCount, 3);
      assert.equal(existsSync(mcpSheet), true);

      const escapeRes = await callTool(mcp, 2, 'assembly', {
        action: 'knolling_catalog',
        source: barocadSource,
        sheetOut: '../escape_knolling.png',
      });
      assert.equal(escapeRes.isError, true);
    } finally {
      mcp.dispose();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('#6278: measureJoints auto-adjacent excludes non-adjacent stacked pairs in connected contact graph while strictly catching floating parts, overlaps, explicit pairs, explicit mates, and boundary gaps', async () => {
  // 1. Exact #6278 minimal .barocad repro via MCP assembly.measure_joints
  const stackedBarocad = [
    'cylinder base_pad r=40 h=3.5 at=[0, 0, 1.75]',
    'cylinder puck_body r=38 h=26 at=[0, 0, 16.5]',
    'cylinder brass_knob r=23 h=19 at=[0, 0, 39]',
  ].join('\n');

  const mcp = await createMcpDispatcher({
    toolExposure: 'full',
    loadEnvPlugins: false,
    paramCheck: 'off',
  });
  try {
    const okStacked = await callTool(mcp, 1, 'assembly', {
      action: 'measure_joints',
      source: stackedBarocad,
      maxAirGapMm: 0.25,
      checkFloatingParts: true,
      defaultMaxOverlapMm3: 0.001,
    });
    assert.equal(okStacked.isError, false, JSON.stringify(okStacked.structuredContent));
    assert.equal(okStacked.structuredContent.pairSelectionMode, 'auto-adjacent');
    assert.equal(okStacked.structuredContent.passed, true, `okStacked failed: ${JSON.stringify(okStacked.structuredContent)}`);
    const gate = okStacked.structuredContent.gateG1 as {
      passed: boolean;
      strictPassed: boolean;
      totalPairs: number;
      passCount: number;
      failCount: number;
      floatingPartCount: number;
      maxAirGapObservedMm: number;
    };
    assert.equal(gate.passed, true, `gate.passed: ${JSON.stringify(gate)}`);
    assert.equal(gate.strictPassed, true, `gate.strictPassed: ${JSON.stringify(gate)}`);
    assert.equal(gate.totalPairs, 2, `gate.totalPairs: ${JSON.stringify(gate)}`);
    assert.equal(gate.passCount, 2, `gate.passCount: ${JSON.stringify(gate)}`);
    assert.equal(gate.failCount, 0, `gate.failCount: ${JSON.stringify(gate)}`);
    assert.equal(gate.floatingPartCount, 0, `gate.floatingPartCount: ${JSON.stringify(gate)}`);
    assert.equal(gate.maxAirGapObservedMm, 0, `gate.maxAirGapObservedMm: ${JSON.stringify(gate)}`);

    // 2. Adversarial: top knob floats by 0.8 mm -> MUST still FAIL (floatingPartCount=1, airGapFailures=1)
    const floatingTopBarocad = [
      'cylinder base_pad r=40 h=3.5 at=[0, 0, 1.75]',
      'cylinder puck_body r=38 h=26 at=[0, 0, 16.5]',
      'cylinder brass_knob r=23 h=19 at=[0, 0, 39.8]',
    ].join('\n');
    const floatRes = await callTool(mcp, 2, 'assembly', {
      action: 'measure_joints',
      source: floatingTopBarocad,
      maxAirGapMm: 0.25,
      checkFloatingParts: true,
      defaultMaxOverlapMm3: 0.001,
    });
    assert.equal(floatRes.isError, false);
    assert.equal(floatRes.structuredContent.passed, false);
    const floatGate = floatRes.structuredContent.gateG1 as { passed: boolean; floatingPartCount: number };
    assert.equal(floatGate.passed, false);
    assert.equal(floatGate.floatingPartCount, 1);
    const airGapFailures = floatRes.structuredContent.airGapFailures as Array<{ minClearanceMm: number }>;
    assert.equal(airGapFailures.length, 1);
    assert.ok(Math.abs(airGapFailures[0].minClearanceMm - 0.8) < 1e-2);
  } finally {
    mcp.dispose();
  }

  // 3. Direct StudioDoc 3-tier vertical stack (even with checkFloatingParts: false) -> PASS with 2 adjacent pairs
  const makeCylPartDoc = (r: number, h: number): StudioDoc => ({
    ...emptyDoc(),
    nodes: [
      {
        id: 'sk1',
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: r,
      } as unknown as StudioDoc['nodes'][number],
      {
        id: 'ex1',
        kind: 'extrude',
        sketch: 0,
        height: h,
      } as unknown as StudioDoc['nodes'][number],
    ],
  });

  const stackedDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'base_pad', name: 'base_pad', doc: makeCylPartDoc(40, 3.5), position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
      { id: 'puck_body', name: 'puck_body', doc: makeCylPartDoc(38, 26), position: [0, 0, 3.5], rotation: [0, 0, 0], grounded: false },
      { id: 'brass_knob', name: 'brass_knob', doc: makeCylPartDoc(23, 19), position: [0, 0, 29.5], rotation: [0, 0, 0], grounded: false },
    ],
  };

  const stackAuto = measureJoints({ doc: stackedDoc, maxAirGapMm: 0.25, checkFloatingParts: true, defaultMaxOverlapMm3: 0.001 });
  assert.equal(stackAuto.passed, true, `stackAuto: ${JSON.stringify(stackAuto.gateG1)}`);
  assert.equal(stackAuto.gateG1.strictPassed, true);
  assert.equal(stackAuto.joints.length, 2);
  assert.equal(stackAuto.gateG1.floatingPartCount, 0);
  assert.equal(stackAuto.gateG1.maxAirGapObservedMm, 0);

  const stackNoFloatCheck = measureJoints({ doc: stackedDoc, maxAirGapMm: 0.25, checkFloatingParts: false });
  assert.equal(stackNoFloatCheck.passed, true);
  assert.equal(stackNoFloatCheck.joints.length, 2);

  // 4. Adversarial: explicit pairs requesting non-adjacent (base_pad, brass_knob) MUST still fail air_gap_exceeded
  const explicitNonAdj = measureJoints({
    doc: stackedDoc,
    pairs: [{ a: 'base_pad', b: 'brass_knob' }],
    maxAirGapMm: 0.25,
  });
  assert.equal(explicitNonAdj.pairSelectionMode, 'explicit');
  assert.equal(explicitNonAdj.passed, false);
  assert.equal(explicitNonAdj.joints.length, 1);
  assert.deepEqual(explicitNonAdj.joints[0].failureReasons, ['air_gap_exceeded']);
  assert.ok(Math.abs(explicitNonAdj.joints[0].airGapMm - 26.0) < 1e-2);

  // 5. Adversarial: explicit doc.mates between grounded non-adjacent (base_pad, brass_knob) MUST still fail air_gap_exceeded in auto-adjacent
  const matedNonAdjDoc: StudioDoc = {
    ...stackedDoc,
    instances: stackedDoc.instances!.map((inst) => (inst.id === 'brass_knob' ? { ...inst, grounded: true } : inst)),
    mates: [
      {
        id: 'mate_non_adj',
        kind: 'fastened',
        a: { part: 'base_pad', face: 'top' },
        b: { part: 'brass_knob', face: 'bottom' },
      },
    ],
  };
  const matedNonAdj = measureJoints({ doc: matedNonAdjDoc, maxAirGapMm: 0.25 });
  assert.equal(matedNonAdj.passed, false);
  assert.ok(
    matedNonAdj.joints.some((j) => j.label === 'mate:mate_non_adj' && j.failureReasons.includes('air_gap_exceeded')),
    'explicit doc.mates between non-adjacent parts must remain checked and fail air_gap_exceeded',
  );

  // 6. Adversarial: connected 3-tier stack where a non-adjacent pin on base_pad penetrates brass_knob MUST still fail overlap_exceeded
  const overlapPinDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'base_pad', name: 'base_pad', doc: makeBoxPartDoc(20, 20, 10), position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
      { id: 'spacer', name: 'spacer', doc: makeBoxPartDoc(20, 20, 10), position: [0, 0, 10], rotation: [0, 0, 0], grounded: false },
      { id: 'top_with_pin', name: 'top_with_pin', doc: makeBoxPartDoc(10, 10, 25), position: [0, 0, 5], rotation: [0, 0, 0], grounded: false },
    ],
  };
  const overlapRes = measureJoints({ doc: overlapPinDoc, maxAirGapMm: 0.25, defaultMaxOverlapMm3: 0.001 });
  assert.equal(overlapRes.passed, false);
  assert.ok(
    overlapRes.joints.some((j) => j.a === 'base_pad' && j.b === 'top_with_pin' && j.failureReasons.includes('overlap_exceeded')),
    'overlapping pair inside connected component must NEVER be skipped',
  );

  // 7. Adversarial boundary check: 2-part gap barely exceeding maxAirGapMm (0.2500005 > 0.25) MUST NOT self-unite and drop
  const boundaryDoc = makeTwoPartAssembly([0, 0, 10.2500005]);
  const boundaryRep = measureJoints({ doc: boundaryDoc, maxAirGapMm: 0.25 });
  assert.equal(boundaryRep.passed, false);
  assert.equal(boundaryRep.joints.length, 1);
  assert.deepEqual(boundaryRep.joints[0].failureReasons, ['air_gap_exceeded']);
  assert.equal(boundaryRep.airGapFailures.length, 1);
});
