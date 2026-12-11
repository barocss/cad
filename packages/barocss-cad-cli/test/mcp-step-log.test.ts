import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createMcpDispatcher, type McpStepLogEntry } from '../src/mcp.ts';

test('#29050 MCP stepLogPath appends 1 structured JSONL audit record per tool call (success + refusal)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-steplog-'));
  try {
    const logPath = join(dir, 'nested', 'agent-steps.jsonl');
    const dispatcher = await createMcpDispatcher({ stepLogPath: logPath });

    // 1. Successful doc_create
    await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'doc_create', arguments: {} },
    });

    // 2. Successful mutating feature_add (advances revision)
    await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'feature_add', arguments: { feature: { kind: 'box', width: 30, depth: 20, height: 10 } } },
    });

    // 3. Refused call (missing file in doc_open)
    await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'doc_open', arguments: { path: join(dir, 'does-not-exist.bcad') } },
    });

    // 4. Read-only skill_reference call
    await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'skill_reference', arguments: { topic: 'modeling' } },
    });

    const lines = readFileSync(logPath, 'utf8').trim().split('\n');
    assert.equal(lines.length, 4, `expected 4 JSONL lines, got ${lines.length}`);
    const entries = lines.map(line => JSON.parse(line) as McpStepLogEntry);

    for (const e of entries) {
      assert.match(e.ts, /^\d{4}-\d{2}-\d{2}T/);
      assert.equal(typeof e.tool, 'string');
      assert.equal(typeof e.args, 'object');
      assert.equal(typeof e.revBefore, 'string');
      assert.equal(typeof e.revAfter, 'string');
      assert.equal(typeof e.ok, 'boolean');
      assert.ok(typeof e.elapsedMs === 'number' && e.elapsedMs >= 0);
    }

    assert.equal(entries[0].tool, 'doc_create');
    assert.equal(entries[0].ok, true);
    assert.equal(entries[0].refusalCode, null);

    assert.equal(entries[1].tool, 'feature_add');
    assert.equal(entries[1].ok, true, JSON.stringify(entries[1]));
    assert.equal(entries[1].refusalCode, null);
    assert.notEqual(entries[1].revAfter, entries[1].revBefore, 'feature_add must advance document revision');
    assert.deepEqual(entries[1].args, { feature: { kind: 'box', width: 30, depth: 20, height: 10 } });

    assert.equal(entries[2].tool, 'doc_open');
    assert.equal(entries[2].ok, false, JSON.stringify(entries[2]));
    assert.ok(typeof entries[2].refusalCode === 'string' && entries[2].refusalCode.length > 0, JSON.stringify(entries[2]));
    assert.equal(entries[2].revAfter, entries[2].revBefore, 'refused call must not mutate revision');

    assert.equal(entries[3].tool, 'skill_reference');
    assert.equal(entries[3].ok, true, JSON.stringify(entries[3]));
    assert.equal(entries[3].refusalCode, null);
    assert.equal(entries[3].revAfter, entries[3].revBefore);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#29050 barocss-cad mcp --step-log <file.jsonl> CLI flag logs live stdio JSON-RPC tool calls', () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-cli-steplog-'));
  try {
    const logPath = join(dir, 'live-session.jsonl');
    const binPath = resolve(import.meta.dirname, '..', 'bin', 'barocss-cad.mjs');
    const stdinPayload = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'doc_create', arguments: {} } }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'feature_add', arguments: { feature: { kind: 'box', width: 10, depth: 10, height: 5 } } } }),
    ].join('\n') + '\n';

    const proc = spawnSync(process.execPath, [binPath, 'mcp', '--step-log', logPath], {
      input: stdinPayload,
      encoding: 'utf8',
    });
    assert.equal(proc.status, 0, proc.stderr);

    const lines = readFileSync(logPath, 'utf8').trim().split('\n');
    assert.equal(lines.length, 2, 'only tools/call entries are logged (not initialize)');
    const e0 = JSON.parse(lines[0]) as McpStepLogEntry;
    const e1 = JSON.parse(lines[1]) as McpStepLogEntry;
    assert.equal(e0.tool, 'doc_create');
    assert.equal(e0.ok, true);
    assert.equal(e1.tool, 'feature_add');
    assert.equal(e1.ok, true);
    assert.notEqual(e1.revAfter, e1.revBefore);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
