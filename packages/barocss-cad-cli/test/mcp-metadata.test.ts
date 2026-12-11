import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createMcpDispatcher } from '../src/mcp.ts';
import { STRUCTURED_MCP_TOOLS } from '../src/schemas.ts';

const EXPECTED_CLI_VERSION = (
  JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'package.json'), 'utf8')) as { version: string }
).version;

test('MCP initialize reports live @barocss/cad-cli package version instead of hardcoded 1.0.0 (#30611)', async () => {
  const dispatcher = await createMcpDispatcher();
  const resp = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'metadata-test', version: '1.0.0' },
    },
  });
  const serverInfo = (resp?.result as { serverInfo?: { name: string; version: string } })?.serverInfo;
  assert.ok(serverInfo);
  assert.equal(serverInfo.name, 'barocss-cad-mcp');
  assert.equal(serverInfo.version, EXPECTED_CLI_VERSION);
  assert.notEqual(serverInfo.version, '1.0.0');
});

test('doc_open and export_snapshot expose sdkVersion and disk file metadata without breaking snapshot determinism (#30629)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-meta-'));
  try {
    const bcadPath = join(dir, 'block.bcad');
    const dispatcher = await createMcpDispatcher();

    // 1. In-memory unsaved document: export_snapshot reports sdkVersion and omits disk metadata
    const createdMem = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'doc_create', arguments: {} },
    });
    assert.equal((createdMem?.result as { isError?: boolean })?.isError, false);
    await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'feature_add', arguments: { command: 'box', values: { width: 20, depth: 15, height: 10 } } },
    });
    const memSnapResp = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'export_snapshot', arguments: {} },
    });
    const memSnap = (memSnapResp?.result as { structuredContent: Record<string, unknown> }).structuredContent;
    assert.equal(memSnap.ok, true);
    assert.equal(memSnap.sdkVersion, EXPECTED_CLI_VERSION);
    assert.equal(memSnap.disk, undefined);

    // 2. Save to disk, reopen in a fresh dispatcher, and verify doc_open + export_snapshot disk metadata
    const saveResp = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'doc_save', arguments: { path: bcadPath } },
    });
    assert.equal((saveResp?.result as { isError?: boolean })?.isError, false);
    const stat = statSync(bcadPath);

    const fresh = await createMcpDispatcher();
    const openResp = await fresh.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'doc_open', arguments: { path: bcadPath } },
    });
    const opened = (openResp?.result as { structuredContent: Record<string, unknown> }).structuredContent;
    assert.equal(opened.ok, true);
    assert.equal(opened.sdkVersion, EXPECTED_CLI_VERSION);
    assert.deepEqual(opened.disk, {
      path: bcadPath,
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
    });

    const diskSnapResp = await fresh.handleMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'export_snapshot', arguments: {} },
    });
    const diskSnap = (diskSnapResp?.result as { structuredContent: Record<string, unknown> }).structuredContent;
    assert.equal(diskSnap.ok, true);
    assert.equal(diskSnap.sdkVersion, EXPECTED_CLI_VERSION);
    assert.deepEqual(diskSnap.disk, {
      path: bcadPath,
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
    });
    // Deterministic geometry digest stays identical regardless of sdkVersion/disk envelope metadata:
    assert.equal(diskSnap.snapshotSha256, memSnap.snapshotSha256);

    // 3. Verify outputSchema declarations for both tools include sdkVersion and disk
    for (const toolName of ['doc_open', 'export_snapshot']) {
      const spec = STRUCTURED_MCP_TOOLS.find(t => t.name === toolName);
      assert.ok(spec, `missing tool schema ${toolName}`);
      const props = (spec.outputSchema as { properties?: Record<string, unknown> }).properties ?? {};
      assert.ok('sdkVersion' in props, `${toolName} outputSchema must declare sdkVersion`);
      assert.ok('disk' in props, `${toolName} outputSchema must declare disk`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
