import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CORE_MCP_TOOL_NAMES,
  STRUCTURED_MCP_TOOLS,
  buildCommandsSchemas,
  createMcpCheckpoint,
  createMcpDispatcher,
  diffMcpCheckpoints,
  evaluateMcpRestore,
} from '../src/index.ts';

describe('MCP checkpoint/restore/diff contract (#4794)', () => {
  it('computes deterministic sorted added, modified, removed, and unchanged counts', () => {
    const base = createMcpCheckpoint('cp-1', 'initial', 1, [
      ['b', 'hash-b-1'],
      ['a', 'hash-a-1'],
      ['c', 'hash-c-1'],
    ]);
    const next = createMcpCheckpoint('cp-2', 'after-fillet', 2, [
      ['a', 'hash-a-1'],
      ['b', 'hash-b-2'],
      ['e', 'hash-e-1'],
      ['d', 'hash-d-1'],
    ]);

    const diff = diffMcpCheckpoints(base, next);
    assert.deepEqual(diff.addedIds, ['d', 'e']);
    assert.deepEqual(diff.modifiedIds, ['b']);
    assert.deepEqual(diff.removedIds, ['c']);
    assert.equal(diff.unchangedCount, 1);
    assert.equal(diff.fromRevision, 1);
    assert.equal(diff.toRevision, 2);
  });

  it('guards restore against missing checkpoints and revision mismatch', () => {
    const cp1 = createMcpCheckpoint('cp-1', 'base', 3, [['box', 'h1']]);
    const cp2 = createMcpCheckpoint('cp-2', 'edited', 4, [
      ['box', 'h2'],
      ['hole', 'h3'],
    ]);

    const stale = evaluateMcpRestore([cp1, cp2], 'cp-1', cp2, 3);
    assert.equal(stale.allowed, false);
    assert.equal(stale.reason, 'revision_mismatch');

    const missing = evaluateMcpRestore([cp1, cp2], 'cp-999', cp2, 4);
    assert.equal(missing.allowed, false);
    assert.equal(missing.reason, 'not_found');

    const ok = evaluateMcpRestore([cp1, cp2], 'cp-1', cp2, 4);
    assert.equal(ok.allowed, true);
    assert.equal(ok.reason, 'ok');
    assert.deepEqual(ok.diff?.removedIds, ['hole']);
    assert.deepEqual(ok.diff?.modifiedIds, ['box']);
  });

  it('exposes checkpoint_create, checkpoint_diff, and checkpoint_restore in structured MCP full profile only', async () => {
    assert.equal(CORE_MCP_TOOL_NAMES.size, 10);
    const cpTools = ['checkpoint_create', 'checkpoint_diff', 'checkpoint_restore'] as const;
    const catalog = buildCommandsSchemas().mcpStructuredTools;
    for (const name of cpTools) {
      assert.equal(CORE_MCP_TOOL_NAMES.has(name), false);
      assert.ok(STRUCTURED_MCP_TOOLS.some(t => t.name === name));
      assert.ok(catalog.some(t => t.name === name));
    }

    const coreMcp = await createMcpDispatcher({ toolExposure: 'core' });
    try {
      const res = (await coreMcp.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'checkpoint_create', arguments: { name: 'cp0' } },
      }))?.result as { isError: boolean; structuredContent: { refusal?: { code?: string } } };
      assert.equal(res.isError, true);
      assert.equal(res.structuredContent.refusal?.code, 'PROFILE_RESTRICTED');
    } finally {
      coreMcp.dispose();
    }

    const mcp = await createMcpDispatcher({ toolExposure: 'full', paramCheck: 'strict' });
    const call = async (id: number, name: string, args: Record<string, unknown> = {}) => {
      const resp = await mcp.handleMessage({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { name, arguments: args },
      });
      assert.ok(resp && resp.result);
      return resp.result as { isError: boolean; structuredContent: Record<string, unknown> };
    };

    try {
      assert.equal((await call(1, 'run_script', { source: 'const b = box({ w: 30, d: 20, h: 10 })' })).isError, false);
      const revBase = mcp.getSessionState().revision;

      const cp1 = await call(2, 'checkpoint_create', { name: 'base', expectedRevision: revBase });
      assert.equal(cp1.isError, false, JSON.stringify(cp1.structuredContent));
      assert.equal(cp1.structuredContent.revision, revBase);

      // Edit model and verify checkpoint_diff reports added feature
      assert.equal((await call(3, 'run_script', { source: 'const b = node(1)\nhole(b.top, { d: 6, x: 15, y: 10 })' })).isError, false);
      const revEdited = mcp.getSessionState().revision;
      assert.notEqual(revEdited, revBase);

      const diff = await call(4, 'checkpoint_diff', { from: 'base', to: 'current' });
      assert.equal(diff.isError, false, JSON.stringify(diff.structuredContent));
      assert.equal(diff.structuredContent.empty, false);
      assert.equal(((diff.structuredContent.diff as { added?: unknown[] }).added?.length ?? 0) >= 1, true);

      // dryRun restore previews without mutating live revision
      const dryRestore = await call(5, 'checkpoint_restore', { name: 'base', dryRun: true, expectedRevision: revEdited });
      assert.equal(dryRestore.isError, false, JSON.stringify(dryRestore.structuredContent));
      assert.equal(dryRestore.structuredContent.restored, false);
      assert.equal(mcp.getSessionState().revision, revEdited);

      // Stale expectedRevision refuses restore
      const staleRestore = await call(6, 'checkpoint_restore', { name: 'base', expectedRevision: '0000000000000000' });
      assert.equal(staleRestore.isError, true);
      assert.equal(mcp.getSessionState().revision, revEdited);

      // Real restore rolls live document back to exact base revision
      const restored = await call(7, 'checkpoint_restore', { name: 'base', expectedRevision: revEdited });
      assert.equal(restored.isError, false, JSON.stringify(restored.structuredContent));
      assert.equal(restored.structuredContent.restored, true);
      assert.equal(restored.structuredContent.revisionAfter, revBase);
      assert.equal(mcp.getSessionState().revision, revBase);

      // R2 security: prototype-chain & reserved checkpoint keys must be rejected cleanly with zero crash/mutation
      for (const badName of ['__proto__', 'constructor', 'prototype', 'current']) {
        const badCreate = await call(20, 'checkpoint_create', { name: badName });
        assert.equal(badCreate.isError, true, `checkpoint_create must reject "${badName}"`);
        assert.equal((badCreate.structuredContent.refusal as { code?: string }).code, 'VALUE');
      }
      for (const protoKey of ['toString', 'constructor', '__proto__', 'prototype', 'valueOf']) {
        const badRestore = await call(21, 'checkpoint_restore', { name: protoKey });
        assert.equal(badRestore.isError, true, `checkpoint_restore must reject "${protoKey}"`);
        assert.equal((badRestore.structuredContent.refusal as { code?: string }).code, 'CHECKPOINT_NOT_FOUND');

        const badDiff = await call(22, 'checkpoint_diff', { from: protoKey, to: 'current' });
        assert.equal(badDiff.isError, true, `checkpoint_diff must reject "${protoKey}"`);
        assert.equal((badDiff.structuredContent.refusal as { code?: string }).code, 'CHECKPOINT_NOT_FOUND');
      }
      assert.equal(mcp.getSessionState().revision, revBase);
    } finally {
      mcp.dispose();
    }
  });
});
