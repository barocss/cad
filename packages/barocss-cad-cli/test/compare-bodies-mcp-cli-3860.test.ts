import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CORE_MCP_TOOL_NAMES,
  STRUCTURED_MCP_TOOLS,
  buildCommandsSchemas,
  createMcpDispatcher,
  measureToolExposureSavings,
  runCli,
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
