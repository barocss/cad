import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CORE_MCP_TOOL_NAMES,
  STRUCTURED_MCP_TOOLS,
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

test('#3604 CLI run-script creates a filleted part and exports STEP from one JSON script, and export-command-script round-trips it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cli-cmd-script-'));
  try {
    const scriptPath = join(dir, 'bracket.script.json');
    const outStep = join(dir, 'bracket.step');
    const outBcad = join(dir, 'bracket.bcad');
    const exportedScriptPath = join(dir, 'bracket.exported.json');

    const script = {
      schema: 'barocss-cad-command-script',
      schemaVersion: 1,
      name: 'cli-test-bracket',
      commands: [
        { id: 'doc.new', params: { units: 'mm' } },
        { id: 'sketch.rectangle', params: { min: [0, 0], max: [50, 30] } },
        { id: 'extrude', params: { sketch: 0, height: 15 } },
        { id: 'fillet', params: { edges: ['n1.side0|n1.side1'], radius: 3 } },
        { id: 'export.step', params: { name: 'cli-test-bracket', out: outStep } },
      ],
    };
    writeFileSync(scriptPath, JSON.stringify(script, null, 2), 'utf8');

    // 1. CLI run-script produces .step and .bcad
    const exitRun = await runCli(['run-script', scriptPath, '-o', outBcad]);
    assert.equal(exitRun, 0);
    assert.equal(existsSync(outStep), true);
    assert.equal(existsSync(outBcad), true);
    const stepText = readFileSync(outStep, 'utf8');
    assert.ok(stepText.includes('ISO-10303-21;'));
    assert.ok(stepText.includes('END-ISO-10303-21;'));

    // 2. CLI export-command-script reverse-exports .bcad to JSON command script
    const exitExport = await runCli(['export-command-script', outBcad, '--out', exportedScriptPath]);
    assert.equal(exitExport, 0);
    assert.equal(existsSync(exportedScriptPath), true);
    const exportedJson = JSON.parse(readFileSync(exportedScriptPath, 'utf8'));
    assert.equal(exportedJson.schemaVersion, 1);
    assert.ok(Array.isArray(exportedJson.commands) && exportedJson.commands.length >= 4);

    // 3. Replaying exported script via CLI succeeds cleanly
    const exitReplay = await runCli(['run-script', exportedScriptPath, '--dry-run']);
    assert.equal(exitReplay, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#3604 MCP exposes list_registered_commands, run_command_script, and export_command_script in full tier with typo suggestions & core budget preserved', async () => {
  // Core 10-tool budget must remain strictly unchanged
  const metrics = measureToolExposureSavings(STRUCTURED_MCP_TOOLS);
  assert.equal(metrics.core.toolCount, 10);
  assert.equal(CORE_MCP_TOOL_NAMES.has('run_command_script'), false);
  assert.equal(CORE_MCP_TOOL_NAMES.has('export_command_script'), false);
  assert.equal(CORE_MCP_TOOL_NAMES.has('list_registered_commands'), false);
  assert.ok(metrics.reductionPercent >= 50);

  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-cmd-script-'));
  const dispatcher = await createMcpDispatcher({ workspaceDir: dir, toolExposure: 'full', paramCheck: 'strict' });
  try {
    // 1. list_registered_commands discovers CadCommandRegistry catalog
    const listRes = await callTool(dispatcher, 1, 'list_registered_commands', {});
    assert.equal(listRes.isError, false);
    assert.ok((listRes.structuredContent.commandCount as number) >= 18);

    // 2. run_command_script executes Part -> STEP through CadCommandRegistry
    const outStep = join(dir, 'mcp-part.step');
    const runRes = await callTool(dispatcher, 2, 'run_command_script', {
      script: {
        schema: 'barocss-cad-command-script',
        schemaVersion: 1,
        commands: [
          { id: 'doc.new', params: { units: 'mm' } },
          { id: 'sketch.rectangle', params: { min: [0, 0], max: [40, 20] } },
          { id: 'extrude', params: { sketch: 0, height: 10 } },
          { id: 'export.step', params: { name: 'mcp-part', out: outStep } },
        ],
      },
    });
    assert.equal(runRes.isError, false, JSON.stringify(runRes.structuredContent));
    assert.equal(runRes.structuredContent.volumeMm3, 8000);
    assert.equal(existsSync(outStep), true);
    assert.ok(readFileSync(outStep, 'utf8').includes('ISO-10303-21;'));

    // 3. export_command_script reverse-exports session doc
    const expRes = await callTool(dispatcher, 3, 'export_command_script', {
      name: 'mcp-roundtrip',
    });
    assert.equal(expRes.isError, false, JSON.stringify(expRes.structuredContent));
    assert.equal(expRes.structuredContent.schemaVersion, 1);
    assert.ok((expRes.structuredContent.commandCount as number) >= 3);

    // 4. Typo suggestion (`operaton` -> `operation`) surfaced on refusal with atomic rollback
    const revBefore = dispatcher.getSessionState().revision;
    const typoRes = await callTool(dispatcher, 4, 'run_command_script', {
      script: {
        schema: 'barocss-cad-command-script',
        schemaVersion: 1,
        commands: [
          { id: 'sketch.rectangle', params: { min: [0, 0], max: [10, 10] } },
          { id: 'extrude', params: { height: 5, operaton: 'union' } },
        ],
      },
    });
    assert.equal(typoRes.isError, true);
    const refusal = typoRes.structuredContent.refusal as { code: string; message: string };
    assert.equal(refusal.code, 'INVALID_PARAMS');
    assert.match(refusal.message, /Did you mean "operation"\?/);
    assert.equal(dispatcher.getSessionState().revision, revBefore);
  } finally {
    dispatcher.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});
