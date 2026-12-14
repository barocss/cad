import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CORE_MCP_TOOL_NAMES,
  STRUCTURED_MCP_TOOLS,
  createMcpDispatcher,
  measureToolExposureSavings,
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

test('#3594 MCP exposes promote_entity, inverse_edit, and delete_face_heal in full tier without bloating core 10-tool budget', async () => {
  const metrics = measureToolExposureSavings(STRUCTURED_MCP_TOOLS);
  assert.equal(metrics.core.toolCount, 10);
  assert.equal(CORE_MCP_TOOL_NAMES.has('promote_entity'), false);
  assert.equal(CORE_MCP_TOOL_NAMES.has('inverse_edit'), false);
  assert.equal(CORE_MCP_TOOL_NAMES.has('delete_face_heal'), false);
  assert.ok(metrics.reductionPercent >= 50, `core token savings dropped to ${metrics.reductionPercent}%`);

  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-vefb-list-'));
  const dispatcher = await createMcpDispatcher({ workspaceDir: dir, toolExposure: 'full', paramCheck: 'strict' });
  try {
    const listResp = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: { tier: 'full' },
    });
    const tools = ((listResp?.result as { tools: Array<{ name: string; inputSchema: { additionalProperties?: boolean } }> }).tools);
    for (const toolName of ['promote_entity', 'inverse_edit', 'delete_face_heal']) {
      const spec = tools.find(t => t.name === toolName);
      assert.ok(spec, `expected ${toolName} in full MCP tool list`);
      assert.equal(spec.inputSchema.additionalProperties, false);
    }
  } finally {
    dispatcher.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#3594 MCP promote_entity, inverse_edit, and delete_face_heal execute end-to-end with dryRun diff preview & strict refusals', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-vefb-e2e-'));
  const dispatcher = await createMcpDispatcher({ workspaceDir: dir, toolExposure: 'full', paramCheck: 'strict' });
  try {
    // Build a 40×30×20 box
    assert.equal((await callTool(dispatcher, 1, 'doc_create', { units: 'mm' })).isError, false);
    assert.equal(
      (await callTool(dispatcher, 2, 'feature_add', {
        features: [{ kind: 'box', width: 40, depth: 30, height: 20 }],
      })).isError,
      false,
    );
    const revBefore = dispatcher.getSessionState().revision;

    // 1. inverse_edit dryRun preview does NOT mutate session revision
    const invDry = await callTool(dispatcher, 3, 'inverse_edit', {
      face: 'n1.top',
      delta: 5,
      dryRun: true,
    });
    assert.equal(invDry.isError, false, JSON.stringify(invDry.structuredContent));
    assert.equal(invDry.structuredContent.dryRun, true);
    assert.equal(invDry.structuredContent.class, 'EXACT_PARAMETRIC_INVERSE');
    assert.equal(invDry.structuredContent.targetParameter, 'height');
    assert.equal(invDry.structuredContent.historyDelta, 0);
    assert.equal(invDry.structuredContent.beforeValue, 20);
    assert.equal(invDry.structuredContent.afterValue, 25);
    assert.equal(dispatcher.getSessionState().revision, revBefore);

    // 2. inverse_edit commit updates box height in place (+0 history nodes)
    const invCommit = await callTool(dispatcher, 4, 'inverse_edit', {
      face: 'n1.top',
      delta: 5,
    });
    assert.equal(invCommit.isError, false, JSON.stringify(invCommit.structuredContent));
    assert.equal(invCommit.structuredContent.class, 'EXACT_PARAMETRIC_INVERSE');
    assert.equal(invCommit.structuredContent.historyDelta, 0);
    assert.notEqual(dispatcher.getSessionState().revision, revBefore);

    // 3. promote_entity edge-to-pipe along n1.side0|n1.top
    const pipeRes = await callTool(dispatcher, 5, 'promote_entity', {
      mode: 'edge-to-pipe',
      edge: 'n1.side0|n1.top',
      radius: 2.5,
    });
    assert.equal(pipeRes.isError, false, JSON.stringify(pipeRes.structuredContent));
    assert.equal(pipeRes.structuredContent.mode, 'edge-to-pipe');
    assert.equal(pipeRes.structuredContent.historyDelta, 2);
    assert.ok((pipeRes.structuredContent.volumeDeltaMm3 as number) > 500);

    // 4. promote_entity face-to-extrude on planar top face
    const extRes = await callTool(dispatcher, 6, 'promote_entity', {
      mode: 'face-to-extrude',
      face: 'n1.top',
      distance: 4,
    });
    assert.equal(extRes.isError, false, JSON.stringify(extRes.structuredContent));
    assert.equal(extRes.structuredContent.mode, 'face-to-extrude');
    assert.ok(Math.abs((extRes.structuredContent.volumeDeltaMm3 as number) - 4800) < 2.0);

    // 5. promote_entity silhouettes-to-carve in fresh doc
    assert.equal((await callTool(dispatcher, 7, 'doc_create', { units: 'mm' })).isError, false);
    const carveRes = await callTool(dispatcher, 8, 'promote_entity', {
      mode: 'silhouettes-to-carve',
      views: [
        { plane: 'xz', profile: 'rectangle', min: [-10, -10], max: [10, 10] },
        { plane: 'yz', profile: 'rectangle', min: [-8, -10], max: [8, 10] },
      ],
      autoAlignCenters: true,
    });
    assert.equal(carveRes.isError, false, JSON.stringify(carveRes.structuredContent));
    assert.ok(Math.abs((carveRes.structuredContent.volumeAfterMm3 as number) - 6400) < 5.0);

    // 6. delete_face_heal dryRun + commit removes a through-hole cleanly back to solid plate volume
    assert.equal((await callTool(dispatcher, 9, 'doc_create', { units: 'mm' })).isError, false);
    assert.equal(
      (await callTool(dispatcher, 10, 'feature_add', {
        features: [
          { kind: 'box', width: 50, depth: 40, height: 10 },
          { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [25, 20], radius: 5 },
        ],
      })).isError,
      false,
    );
    const holeRevBefore = dispatcher.getSessionState().revision;

    const healDry = await callTool(dispatcher, 11, 'delete_face_heal', {
      faces: ['n2.side0#1'],
      dryRun: true,
    });
    assert.equal(healDry.isError, false, JSON.stringify(healDry.structuredContent));
    assert.equal(healDry.structuredContent.dryRun, true);
    assert.equal(dispatcher.getSessionState().revision, holeRevBefore);
    assert.ok(Math.abs((healDry.structuredContent.volumeAfterMm3 as number) - 20000) < 2.0);

    const healRes = await callTool(dispatcher, 12, 'delete_face_heal', {
      faces: ['n2.side0#1'],
    });
    assert.equal(healRes.isError, false, JSON.stringify(healRes.structuredContent));
    assert.ok((healRes.structuredContent.healedFaceCount as number) >= 1);
    assert.ok(Math.abs((healRes.structuredContent.volumeAfterMm3 as number) - 20000) < 2.0);
    assert.notEqual(dispatcher.getSessionState().revision, holeRevBefore);

    // 7. Strict schema refusal on unknown parameter key
    const unknownKeyRes = await callTool(dispatcher, 13, 'delete_face_heal', {
      faces: ['n1.top'],
      unknownOption: true,
    });
    assert.equal(unknownKeyRes.isError, true);
    assert.equal((unknownKeyRes.structuredContent.refusal as { code: string }).code, 'INVALID_PARAMS');
  } finally {
    dispatcher.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});
