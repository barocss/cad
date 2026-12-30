import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { verifyOutcomeLedgerRecord, type OutcomeLedgerRecord } from '@barocss/cad-model/analysis/outcomeLedger';
import {
  assertMcpCatalogParity,
  checkMcpCatalogParity,
} from '../src/mcpCatalogParity.ts';
import { buildCommandsSchemas, STRUCTURED_MCP_TOOLS } from '../src/schemas.ts';
import {
  createMcpAutonomyToolRegistry,
  getMcpToolRiskTier,
  verifyCatalogPolicyAlignment,
} from '../src/mcpProfilePolicy.ts';
import { CORE_MCP_TOOL_NAMES } from '../src/mcpHardening.ts';
import { createMcpDispatcher, type JsonRpcResponse } from '../src/mcp.ts';
import { ROBOT_MCP_TOOLS, ROBOT_MCP_TOOL_NAMES } from '../src/robotMcpTools.ts';
import type { OptimizationMetricProvider } from '../src/optimizationLifecycle.ts';

async function callTool(
  dispatcher: Awaited<ReturnType<typeof createMcpDispatcher>>,
  id: number,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; data: Record<string, unknown> }> {
  const res = (await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  })) as JsonRpcResponse;
  assert.equal(res.error, undefined, `unexpected RPC error calling ${name}: ${JSON.stringify(res.error)}`);
  const result = res.result as { isError?: boolean; structuredContent?: Record<string, unknown> };
  return {
    isError: result.isError === true,
    data: result.structuredContent ?? {},
  };
}

describe('MCP catalog parity checker (#4787)', () => {
  it('passes when catalog and registered tool sets match exactly', () => {
    const report = assertMcpCatalogParity(
      ['part_extrude', 'mate_add', 'optimize_pareto_sweep'],
      ['optimize_pareto_sweep', 'part_extrude', 'mate_add'],
      'full',
    );
    assert.equal(report.aligned, true);
    assert.equal(report.catalogCount, 3);
    assert.equal(report.registeredCount, 3);
    assert.deepEqual(report.ghostInCatalog, []);
    assert.deepEqual(report.hiddenFromCatalog, []);
  });

  it('detects ghost entries, hidden entries, and duplicate registrations', () => {
    const report = checkMcpCatalogParity(
      ['part_extrude', 'robot_ghost', 'part_extrude'],
      ['part_extrude', 'hidden_tool', 'hidden_tool'],
      'core',
    );
    assert.equal(report.aligned, false);
    assert.deepEqual(report.ghostInCatalog, ['robot_ghost']);
    assert.deepEqual(report.hiddenFromCatalog, ['hidden_tool']);
    assert.deepEqual(report.duplicateCatalogNames, ['part_extrude']);
    assert.deepEqual(report.duplicateRegisteredNames, ['hidden_tool']);

    assert.throws(
      () => assertMcpCatalogParity(['part_extrude', 'robot_ghost'], ['part_extrude'], 'full'),
      /ghostInCatalog=\[robot_ghost\]/,
    );
  });

  it('classifies 100% of built-in STRUCTURED_MCP_TOOLS and ROBOT_MCP_TOOLS in autonomy risk registry (#4973)', () => {
    const registry = createMcpAutonomyToolRegistry();
    assert.ok(STRUCTURED_MCP_TOOLS.length >= 67, `expected >= 67 STRUCTURED_MCP_TOOLS, got ${STRUCTURED_MCP_TOOLS.length}`);

    const missingStructured: string[] = [];
    for (const tool of STRUCTURED_MCP_TOOLS) {
      const tier = getMcpToolRiskTier(tool.name);
      if (!tier || !registry.hasTool(tool.name)) missingStructured.push(tool.name);
    }
    assert.deepEqual(missingStructured, [], `unclassified STRUCTURED_MCP_TOOLS: ${missingStructured.join(', ')}`);

    const missingRobot: string[] = [];
    for (const tool of ROBOT_MCP_TOOLS) {
      const tier = getMcpToolRiskTier(tool.name);
      if (!tier || !registry.hasTool(tool.name)) missingRobot.push(tool.name);
    }
    assert.deepEqual(missingRobot, [], `unclassified ROBOT_MCP_TOOLS: ${missingRobot.join(', ')}`);

    // Every export, persistence, mesh-repair, and plugin install/run tool MUST be classified as consequential
    for (const name of [
      'doc_save', 'save_with_cache', 'export_step', 'export_stl', 'export_asset',
      'export_drawing', 'export_script', 'export_command_script', 'render_job_export',
      'export_variants', 'mesh_repair', 'plugin_install', 'plugin_run',
      'robot_export_urdf', 'export_urdf', 'export_mjcf',
    ]) {
      assert.equal(getMcpToolRiskTier(name), 'consequential', `expected "${name}" to be consequential`);
    }

    // All three optimization tools (including optimize_pareto_sweep which can commit candidates) MUST be mutate_doc
    for (const name of ['optimize_goal_seek', 'optimize_multivariate', 'optimize_pareto_sweep']) {
      assert.equal(getMcpToolRiskTier(name), 'mutate_doc', `expected "${name}" to be mutate_doc`);
    }
  });

  it('achieves 100% parity across commands --schemas, live MCP tools/list, mcp.ts handlers, policy, and core budget (#4787)', async () => {
    assert.equal(CORE_MCP_TOOL_NAMES.size, 10, 'core profile budget must remain strictly 10 tools');

    const schemasCatalog = buildCommandsSchemas().mcpStructuredTools.map(t => t.name);
    const dispatcher = await createMcpDispatcher({ toolExposure: 'full', loadEnvPlugins: false });
    try {
      const fullList = (await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: { tier: 'full' },
      })) as JsonRpcResponse;
      const fullNames = ((fullList.result as { tools: Array<{ name: string }> }).tools).map(t => t.name);

      // 1. commands --schemas <-> live MCP tools/list parity (zero ghosts, zero hidden, zero duplicates)
      const parity = assertMcpCatalogParity(schemasCatalog, fullNames, 'full');
      assert.equal(parity.aligned, true);

      // 2. core profile keeps strictly 10 tools
      const coreList = (await dispatcher.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: { tier: 'core' },
      })) as JsonRpcResponse;
      const coreNames = ((coreList.result as { tools: Array<{ name: string }> }).tools).map(t => t.name);
      assert.equal(coreNames.length, 10);

      // 3. Every unified assembly/robot/optimization tool is aligned with MCP_UNIFIED_TOOL_POLICIES
      const policyAlignment = verifyCatalogPolicyAlignment(fullNames);
      assert.equal(policyAlignment.aligned, true, JSON.stringify(policyAlignment));
      assert.deepEqual(policyAlignment.missingInCatalog, []);
      assert.deepEqual(policyAlignment.unmappedPolicyCandidates, []);

      // 4. All 9 ROBOT_MCP_TOOLS are absorbed live in STRUCTURED_MCP_TOOLS (zero mock-only orphans)
      for (const robotToolName of ROBOT_MCP_TOOL_NAMES) {
        assert.ok(fullNames.includes(robotToolName), `expected ${robotToolName} in live structured MCP`);
      }

      // 5. Every advertised structured MCP tool has a concrete switch handler in mcp.ts / src/mcp/*.ts (zero unimplemented ghosts)
      const mcpDir = resolve(import.meta.dirname, '../src/mcp');
      const mcpSources = [
        readFileSync(resolve(import.meta.dirname, '../src/mcp.ts'), 'utf8'),
        ...readdirSync(mcpDir)
          .filter(f => f.endsWith('.ts'))
          .map(f => readFileSync(resolve(mcpDir, f), 'utf8')),
      ].join('\n');
      const handledCases = new Set(
        Array.from(mcpSources.matchAll(/case\s+'([^']+)':/g), m => m[1]),
      );
      const unhandled = fullNames.filter(name => !handledCases.has(name));
      assert.deepEqual(unhandled, [], `STRUCTURED_MCP_TOOLS without switch handler in mcp.ts / src/mcp/*.ts: ${unhandled.join(', ')}`);
    } finally {
      dispatcher.dispose();
    }
  });

  it('completes modeling -> assembly -> robot -> Pareto sweep -> apply -> goal-seek -> multivariate E2E in one structured MCP session (#4787)', async () => {
    const tmpDir = realpathSync(mkdtempSync(join(tmpdir(), 'barocss-mcp-universe-4787-')));
    const aeroProvider: OptimizationMetricProvider = {
      id: 'aero-proxy',
      metrics: ['aero_drag_index'],
      supports: spec => spec.metric === 'aero_drag_index',
      measure: (doc) => {
        const w = Number(doc.parameters?.w ?? 40);
        const h = Number(doc.parameters?.h ?? 20);
        // Deterministic proxy: taller/wider frontal cross-section increases drag index
        const drag = Number(((w * h) / 1000).toFixed(6));
        return { ok: true, value: drag, unit: 'CdA', providerId: 'aero-proxy' };
      },
    };

    const dispatcher = await createMcpDispatcher({
      toolExposure: 'full',
      workspaceDir: tmpDir,
      loadEnvPlugins: false,
      paramCheck: 'strict',
      metricProviders: [aeroProvider],
    });

    try {
      // 1. Create parametric base part
      assert.equal((await callTool(dispatcher, 1, 'doc_create')).isError, false);
      assert.equal((await callTool(dispatcher, 2, 'parameter_set', { name: 'w', value: 40 })).isError, false);
      assert.equal((await callTool(dispatcher, 3, 'parameter_set', { name: 'h', value: 20 })).isError, false);
      const baseFeat = await callTool(dispatcher, 4, 'feature_add', {
        features: [
          { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'w' }, 20] },
          { kind: 'extrude', sketch: 0, height: { parameter: 'h' } },
        ],
      });
      assert.equal(baseFeat.isError, false, JSON.stringify(baseFeat.data));

      // 2. Insert assembly instance with inline geometry & discover mateable faces
      const ins = await callTool(dispatcher, 5, 'assembly_insert_instance', {
        name: 'ArmLink',
        position: [0, 0, 30],
        features: [
          { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
          { kind: 'extrude', sketch: 0, height: 15 },
        ],
      });
      assert.equal(ins.isError, false, JSON.stringify(ins.data));
      const partId = String(ins.data.part);
      assert.ok(partId.length > 0);

      const baseFacesRes = await callTool(dispatcher, 6, 'assembly_list_mates', { faces_of: 'base' });
      assert.equal(baseFacesRes.isError, false, JSON.stringify(baseFacesRes.data));
      const baseFaces = ((baseFacesRes.data.base as { faces?: Array<{ name: string; kind: string }> }).faces ?? []);
      const baseFlat = baseFaces.find(f => f.kind === 'flat');
      assert.ok(baseFlat, 'expected at least one flat face on base part');

      const partFacesRes = await callTool(dispatcher, 7, 'assembly_list_mates', { faces_of: partId });
      assert.equal(partFacesRes.isError, false, JSON.stringify(partFacesRes.data));
      const instEntry = ((partFacesRes.data.instances as Array<{ id: string; faces?: Array<{ name: string; kind: string }> }>) ?? []).find(i => i.id === partId);
      const partFlat = instEntry?.faces?.find(f => f.kind === 'flat');
      assert.ok(partFlat, 'expected at least one flat face on inserted instance');

      // 3. Add real assembly mate & verify via assembly_list_mates
      const mateRes = await callTool(dispatcher, 8, 'assembly_add_mate', {
        kind: 'fastened',
        a: { part: 'base', face: baseFlat.name },
        b: { part: partId, face: partFlat.name },
      });
      assert.equal(mateRes.isError, false, JSON.stringify(mateRes.data));
      assert.equal(typeof mateRes.data.mate, 'string');

      const listed = await callTool(dispatcher, 9, 'assembly_list_mates');
      assert.equal(listed.isError, false);
      assert.equal((listed.data.mates as unknown[]).length, 1);
      assert.equal((listed.data.instances as unknown[]).length, 1);

      // 4. Live robot inspection & URDF/MJCF export (zero mocks!)
      const robotJoints = await callTool(dispatcher, 10, 'robot_list_joints');
      assert.equal(robotJoints.isError, false, JSON.stringify(robotJoints.data));
      const getJoints = await callTool(dispatcher, 11, 'get_joints');
      assert.equal(getJoints.isError, false, JSON.stringify(getJoints.data));
      assert.deepEqual(robotJoints.data.content, getJoints.data.content);

      const inertia = await callTool(dispatcher, 12, 'link_inertia');
      assert.equal(inertia.isError, false, JSON.stringify(inertia.data));

      const fk = await callTool(dispatcher, 13, 'forward_kinematics', { values: {} });
      assert.equal(fk.isError, false, JSON.stringify(fk.data));

      const urdfOutPath = join(tmpDir, 'arm.urdf');
      const urdf = await callTool(dispatcher, 14, 'robot_export_urdf', { name: 'barocss_arm', out: urdfOutPath });
      assert.equal(urdf.isError, false, JSON.stringify(urdf.data));
      const hashes = urdf.data.exportHashes as { xmlSha256: string };
      assert.match(hashes.xmlSha256, /^[a-f0-9]{64}$/);
      assert.equal(urdf.data.out, urdfOutPath);
      assert.match(readFileSync(urdfOutPath, 'utf8'), /<robot\s+name="barocss_arm"/);

      const mjcf = await callTool(dispatcher, 15, 'export_mjcf', { name: 'barocss_arm' });
      assert.equal(mjcf.isError, false, JSON.stringify(mjcf.data));
      assert.match((mjcf.data.exportHashes as { xmlSha256: string }).xmlSha256, /^[a-f0-9]{64}$/);

      // 5. Pareto design sweep via design-sweep.ts LHS + custom aero OptimizationMetricProvider (read-only first!)
      const revBeforeSweep = dispatcher.getSessionState().revision;
      const sweepReadOnly = await callTool(dispatcher, 16, 'optimize_pareto_sweep', {
        strategy: 'lhs',
        sampleCount: 6,
        seed: 42,
        variables: [
          { parameter: 'w', min: 25, max: 55 },
          { parameter: 'h', min: 10, max: 30 },
        ],
        objectives: [
          { id: 'min-drag', metric: { kind: 'analysis', metric: 'aero_drag_index' }, goal: 'minimize', weight: 1 },
          { id: 'max-volume', metric: { kind: 'volume' }, goal: 'maximize', weight: 1 },
        ],
        constraints: [
          { metric: { kind: 'mass' }, op: '<=', value: 90 },
        ],
      });
      assert.equal(sweepReadOnly.isError, false, JSON.stringify(sweepReadOnly.data));
      assert.equal(sweepReadOnly.data.strategy, 'lhs');
      assert.equal(sweepReadOnly.data.seed, 42);
      assert.equal(sweepReadOnly.data.applied, false);
      assert.equal(dispatcher.getSessionState().revision, revBeforeSweep, 'read-only sweep must not mutate session doc');
      assert.ok((sweepReadOnly.data.frontier as unknown[]).length >= 1);
      assert.ok(sweepReadOnly.data.recommended !== null);
      const ledger1 = sweepReadOnly.data.outcomeLedgerEntry as OutcomeLedgerRecord;
      assert.equal(verifyOutcomeLedgerRecord(ledger1).valid, true);
      assert.equal(sweepReadOnly.data.outcomeLedgerCount, 1);

      // 6. Apply knee-point recommendation back into session document
      const sweepApply = await callTool(dispatcher, 17, 'optimize_pareto_sweep', {
        strategy: 'lhs',
        sampleCount: 6,
        seed: 42,
        applyRecommended: true,
        variables: [
          { parameter: 'w', min: 25, max: 55 },
          { parameter: 'h', min: 10, max: 30 },
        ],
        objectives: [
          { id: 'min-drag', metric: { kind: 'analysis', metric: 'aero_drag_index' }, goal: 'minimize' },
          { id: 'max-volume', metric: { kind: 'volume' }, goal: 'maximize' },
        ],
      });
      assert.equal(sweepApply.isError, false, JSON.stringify(sweepApply.data));
      assert.equal(sweepApply.data.applied, true);
      assert.notEqual(dispatcher.getSessionState().revision, revBeforeSweep, 'applying recommended candidate must update session revision');
      assert.equal(sweepApply.data.outcomeLedgerCount, 2);

      // 7. Goal-seek & multivariate optimization live on session doc with verified ledger records
      const gs = await callTool(dispatcher, 18, 'optimize_goal_seek', {
        parameter: 'h',
        min: 10,
        max: 40,
        metric: { kind: 'analysis', metric: 'aero_drag_index' },
        target: 0.75,
        tolerance: 1e-2,
      });
      assert.equal(gs.isError, false, JSON.stringify(gs.data));
      assert.equal(gs.data.applied, true);
      assert.equal(verifyOutcomeLedgerRecord(gs.data.outcomeLedgerEntry as OutcomeLedgerRecord).valid, true);
      assert.equal(gs.data.outcomeLedgerCount, 3);

      const mv = await callTool(dispatcher, 19, 'optimize_multivariate', {
        variables: [{ parameter: 'h', min: 10, max: 35, initial: 20 }],
        objective: { kind: 'mass' },
        goal: 'minimize',
        maxEvaluations: 25,
      });
      assert.equal(mv.isError, false, JSON.stringify(mv.data));
      assert.equal(mv.data.applied, true);
      assert.equal(verifyOutcomeLedgerRecord(mv.data.outcomeLedgerEntry as OutcomeLedgerRecord).valid, true);
      assert.equal(mv.data.outcomeLedgerCount, 4);

      // 8. Adversarial refusal checks in live MCP
      const badApplyBoth = await callTool(dispatcher, 20, 'optimize_pareto_sweep', {
        variables: [{ parameter: 'h', min: 10, max: 20 }],
        objectives: [
          { metric: { kind: 'mass' }, goal: 'minimize' },
          { metric: { kind: 'volume' }, goal: 'maximize' },
        ],
        applyRecommended: true,
        applyCandidateIndex: 0,
      });
      assert.equal(badApplyBoth.isError, true);

      const badProtoParam = await callTool(dispatcher, 21, 'optimize_goal_seek', {
        parameter: '__proto__',
        min: 1,
        max: 10,
        metric: { kind: 'mass' },
        target: 5,
      });
      assert.equal(badProtoParam.isError, true);

      // Fail-fast path traversal rejection on robot_export_urdf
      const badTraversal = await callTool(dispatcher, 22, 'robot_export_urdf', {
        name: 'escape_arm',
        out: '../outside-escape.urdf',
      });
      assert.equal(badTraversal.isError, true);
    } finally {
      dispatcher.dispose();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('refuses invalid applyCandidateIndex/prototype keys and catches throwing custom metric providers cleanly with paramCheck=off (#4787 R2)', async () => {
    const throwingSupportsProvider: OptimizationMetricProvider = {
      id: 'bad-supports',
      metrics: ['boom_supports'],
      supports: () => {
        throw new Error('supports exploded');
      },
      measure: () => ({ ok: true, value: 1 }),
    };
    const throwingMeasureProvider: OptimizationMetricProvider = {
      id: 'bad-measure',
      metrics: ['boom_measure'],
      supports: spec => spec.metric === 'boom_measure',
      measure: () => {
        throw new Error('measure exploded');
      },
    };

    const dispatcher = await createMcpDispatcher({
      toolExposure: 'full',
      loadEnvPlugins: false,
      paramCheck: 'off',
      metricProviders: [throwingMeasureProvider],
    });
    try {
      assert.equal((await callTool(dispatcher, 1, 'doc_create')).isError, false);
      assert.equal((await callTool(dispatcher, 2, 'parameter_set', { name: 'h', value: 20 })).isError, false);
      assert.equal((await callTool(dispatcher, 3, 'feature_add', {
        features: [
          { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] },
          { kind: 'extrude', sketch: 0, height: { parameter: 'h' } },
        ],
      })).isError, false);

      const revBefore = dispatcher.getSessionState().revision;

      // Blocker #1: non-integer / string / null / negative applyCandidateIndex MUST refuse and NEVER mutate session.doc
      for (const badIdx of ['evil', null, -1, 0.5, Number.NaN]) {
        const res = await callTool(dispatcher, 10, 'optimize_pareto_sweep', {
          variables: [{ parameter: 'h', min: 10, max: 30 }],
          objectives: [
            { id: 'mass', metric: { kind: 'mass' }, goal: 'minimize' },
            { id: 'vol', metric: { kind: 'volume' }, goal: 'maximize' },
          ],
          applyCandidateIndex: badIdx,
        });
        assert.equal(res.isError, true, `expected error for applyCandidateIndex=${String(badIdx)}`);
        assert.equal((res.data.refusal as { code: string }).code, 'OPT_INVALID_INPUT');
        assert.equal(dispatcher.getSessionState().revision, revBefore, 'failed applyCandidateIndex must never mutate session.doc');
      }

      // Blocker #2: prototype-polluting objective.id / metric.kind / analysis metric MUST refuse
      for (const badKey of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf']) {
        const badObjId = await callTool(dispatcher, 11, 'optimize_pareto_sweep', {
          variables: [{ parameter: 'h', min: 10, max: 30 }],
          objectives: [
            { id: badKey, metric: { kind: 'mass' }, goal: 'minimize' },
            { id: 'vol', metric: { kind: 'volume' }, goal: 'maximize' },
          ],
        });
        assert.equal(badObjId.isError, true, `expected error for objective.id=${badKey}`);
        assert.equal((badObjId.data.refusal as { code: string }).code, 'OPT_INVALID_INPUT');

        const badKind = await callTool(dispatcher, 12, 'optimize_pareto_sweep', {
          variables: [{ parameter: 'h', min: 10, max: 30 }],
          objectives: [
            { metric: { kind: badKey }, goal: 'minimize' },
            { metric: { kind: 'volume' }, goal: 'maximize' },
          ],
        });
        assert.equal(badKind.isError, true, `expected error for metric.kind=${badKey}`);
        assert.equal((badKind.data.refusal as { code: string }).code, 'OPT_INVALID_INPUT');
      }

      // Blocker #4: throwing custom provider measure() returns structured OPT_METRIC_PROVIDER_FAILED refusal
      const throwRes = await callTool(dispatcher, 13, 'optimize_pareto_sweep', {
        variables: [{ parameter: 'h', min: 10, max: 30 }],
        objectives: [
          { id: 'boom', metric: { kind: 'analysis', metric: 'boom_measure' }, goal: 'minimize' },
          { id: 'vol', metric: { kind: 'volume' }, goal: 'maximize' },
        ],
      });
      assert.equal(throwRes.isError, true);
      assert.equal((throwRes.data.refusal as { code: string }).code, 'OPT_METRIC_PROVIDER_FAILED');
    } finally {
      dispatcher.dispose();
    }

    // Throwing supports() provider also returns structured OPT_METRIC_PROVIDER_FAILED refusal
    const dispatcher2 = await createMcpDispatcher({
      toolExposure: 'full',
      loadEnvPlugins: false,
      paramCheck: 'off',
      metricProviders: [throwingSupportsProvider],
    });
    try {
      assert.equal((await callTool(dispatcher2, 1, 'doc_create')).isError, false);
      assert.equal((await callTool(dispatcher2, 2, 'parameter_set', { name: 'h', value: 20 })).isError, false);
      const throwSup = await callTool(dispatcher2, 3, 'optimize_goal_seek', {
        parameter: 'h',
        min: 10,
        max: 30,
        metric: { kind: 'analysis', metric: 'boom_supports' },
        target: 5,
      });
      assert.equal(throwSup.isError, true);
      assert.equal((throwSup.data.refusal as { code: string }).code, 'OPT_METRIC_PROVIDER_FAILED');
    } finally {
      dispatcher2.dispose();
    }
  });

  it('registers #6220 evidence-gate actions on grouped tools (query/assembly/image/describe) in full tier while preserving CORE_MCP_TOOL_NAMES === 10', () => {
    assert.equal(CORE_MCP_TOOL_NAMES.size, 10);
    for (const toolName of ['query', 'assembly', 'image', 'describe'] as const) {
      assert.equal(CORE_MCP_TOOL_NAMES.has(toolName), false, `${toolName} must stay out of core 10-tool budget`);
      const spec = STRUCTURED_MCP_TOOLS.find((t) => t.name === toolName);
      assert.ok(spec, `${toolName} must be registered in STRUCTURED_MCP_TOOLS`);
      assert.equal(spec.annotations?.readOnlyHint, true, `${toolName} evidence action must be readOnly`);
      assert.equal(
        getMcpToolRiskTier(toolName),
        'read',
        `${toolName} must be classified as riskTier 'read' in BUILT_IN_MCP_TOOL_RISK_DESCRIPTORS`,
      );
    }
  });
});
