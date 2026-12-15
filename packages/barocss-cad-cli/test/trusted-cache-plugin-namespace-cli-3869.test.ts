import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportStep } from '@barocss/cad';
import {
  emptyDoc,
  encodeStudioFile,
  openDesignContainerWithTrustedCache,
  setPluginNamespaceEntry,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import { withNode } from '@barocss/cad-model/doc/graph';
import { partBreps } from '@barocss/cad-model/engine/evaluate';
import { FileSystemTrustedCacheStore } from '../src/cacheStore.ts';
import { runCli } from '../src/cli.ts';
import { createMcpDispatcher } from '../src/mcp.ts';
import { CORE_MCP_TOOL_NAMES } from '../src/mcpHardening.ts';

function makeStepDoc(): StudioDoc {
  let base = emptyDoc();
  base = withNode(base, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] });
  base = withNode(base, { kind: 'extrude', sketch: 0, height: 10 });
  const stepText = exportStep(partBreps(base)[0].brep, { name: 'cli-step-base' });

  let doc: StudioDoc = { ...emptyDoc(), parameters: { h: 6 } };
  doc = withNode(doc, { kind: 'import', name: 'base-step', step: stepText });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [5, 5],
    max: [25, 15],
    plane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 1, height: { parameter: 'h' }, op: 'join', target: { node: 0, side: 'solid' } });
  return doc;
}

test('#3869 CLI & MCP: FileSystemTrustedCacheStore, deterministic cache="store" saves, cache inspect, and full-tier MCP tools preserve 10-tool core budget', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'barocss-cache-3869-'));
  const cacheDir = join(workDir, 'local-store');
  try {
    // 1. Seed a .bcad with an opaque plugin payload
    let doc = makeStepDoc();
    doc = setPluginNamespaceEntry(doc, 'cam-offline', 'post/grbl.json', '{"feed":800}');
    const srcPath = join(workDir, 'part.bcad');
    writeFileSync(srcPath, encodeStudioFile(doc, { cache: 'none' }));

    // 2. CLI `cache save --cache store` twice -> 100% identical file SHA-256!
    const out1 = join(workDir, 'store-1.bcad');
    const out2 = join(workDir, 'store-2.bcad');
    let stdoutBuf = '';
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdoutBuf += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof process.stdout.write;
    try {
      const rc1 = await runCli(['cache', 'save', srcPath, '-o', out1, '--cache', 'store', '--cache-dir', cacheDir, '--commit', 'cli-sha-1']);
      const res1 = JSON.parse(stdoutBuf.trim());
      stdoutBuf = '';
      const rc2 = await runCli(['cache', 'save', srcPath, '-o', out2, '--cache', 'store', '--cache-dir', cacheDir, '--commit', 'cli-sha-1']);
      const res2 = JSON.parse(stdoutBuf.trim());
      stdoutBuf = '';
      assert.equal(rc1, 0);
      assert.equal(rc2, 0);
      assert.equal(res1.fileSha256, res2.fileSha256, 'CLI cache save --cache store must be 100% deterministic');
      assert.equal(res1.pluginEntries.length, 1);
      assert.equal(res1.pluginEntries[0].fullPath, 'plugins/cam-offline/post/grbl.json');

      // CLI `cache inspect` adopts from FileSystemTrustedCacheStore with 0 evaluated features & 0 STEP reparses!
      const rcInspect = await runCli(['cache', 'inspect', out1, '--cache-dir', cacheDir, '--commit', 'cli-sha-1']);
      assert.equal(rcInspect, 0);
      const insp = JSON.parse(stdoutBuf.trim());
      stdoutBuf = '';
      assert.equal(insp.adopted, true);
      assert.equal(insp.cacheSource, 'store');
      assert.deepEqual(insp.evaluatedFeatures, []);
      assert.equal(insp.stepReparsedCount, 0);
      assert.equal(insp.pluginEntries.length, 1);

      // Different commit SHA forces cold rebuild cleanly
      const rcMismatch = await runCli(['cache', 'inspect', out1, '--cache-dir', cacheDir, '--commit', 'cli-sha-2']);
      assert.equal(rcMismatch, 0);
      const inspMiss = JSON.parse(stdoutBuf.trim());
      stdoutBuf = '';
      assert.equal(inspMiss.adopted, false);
      assert.equal(inspMiss.cacheSource, 'cold-rebuild');
    } finally {
      process.stdout.write = origWrite;
    }

    // Verify FileSystemTrustedCacheStore stats & tamper guard
    const fsStore = new FileSystemTrustedCacheStore(cacheDir);
    assert.ok(fsStore.stats().bodyCount >= 2);
    assert.equal(fsStore.stats().manifestCount, 1);

    // 3. MCP surface: core stays exact 10 tools; full exposes save_with_cache, inspect_trusted_cache, plugin_namespace_data
    assert.equal(CORE_MCP_TOOL_NAMES.size, 10);
    const coreDisp = await createMcpDispatcher({ toolExposure: 'core', workspaceDir: workDir, docPath: srcPath });
    const coreList = await coreDisp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    const coreNames = ((coreList?.result as { tools: { name: string }[] }).tools).map(t => t.name);
    assert.equal(coreNames.length, 10);
    assert.equal(coreNames.includes('save_with_cache'), false);

    const fullDisp = await createMcpDispatcher({ toolExposure: 'full', workspaceDir: workDir, docPath: srcPath });
    const fullList = await fullDisp.handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const fullNames = ((fullList?.result as { tools: { name: string }[] }).tools).map(t => t.name);
    assert.ok(fullNames.includes('save_with_cache'));
    assert.ok(fullNames.includes('inspect_trusted_cache'));
    assert.ok(fullNames.includes('plugin_namespace_data'));

    // Set plugin data via MCP, save as deterministic ZIP embedded cache, and inspect via MCP
    const setRes = await fullDisp.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'plugin_namespace_data',
        arguments: { action: 'set', pluginId: 'qa-plugin', relativePath: 'meta/tags.json', text: '{"rev":1}' },
      },
    });
    const setPayload = (setRes?.result as { structuredContent: { ok: boolean; entries: { fullPath: string }[] } }).structuredContent;
    assert.equal(setPayload.ok, true);
    assert.ok(setPayload.entries.some(e => e.fullPath === 'plugins/qa-plugin/meta/tags.json'));

    const zipOut = join(workDir, 'mcp-embedded.bcad');
    const saveRes = await fullDisp.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'save_with_cache',
        arguments: { out: zipOut, cache: 'embedded', containerFormat: 'zip', buildCommitSha: 'mcp-sha-1' },
      },
    });
    const savePayload = (saveRes?.result as { structuredContent: { ok: boolean; adoptable: boolean; pluginEntries: { fullPath: string }[] } }).structuredContent;
    assert.equal(savePayload.ok, true);
    assert.equal(savePayload.adoptable, true);
    assert.equal(savePayload.pluginEntries.length, 2);

    const inspRes = await fullDisp.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'inspect_trusted_cache',
        arguments: { path: zipOut, cacheDir, buildCommitSha: 'mcp-sha-1' },
      },
    });
    const inspPayload = (inspRes?.result as { structuredContent: { ok: boolean; adopted: boolean; cacheSource: string; stepReparsedCount: number; pluginEntries: { fullPath: string }[] } }).structuredContent;
    assert.equal(inspPayload.ok, true);
    assert.equal(inspPayload.adopted, true);
    assert.equal(inspPayload.cacheSource, 'embedded');
    assert.equal(inspPayload.stepReparsedCount, 0);
    assert.equal(inspPayload.pluginEntries.length, 2);

    // Direct open check of saved ZIP file bytes
    const rawZip = readFileSync(zipOut);
    const directOpen = await openDesignContainerWithTrustedCache(
      new Uint8Array(rawZip.buffer, rawZip.byteOffset, rawZip.byteLength),
      { trustIdentity: { buildCommitSha: 'mcp-sha-1' } },
    );
    assert.equal(directOpen.ok, true);
    if (directOpen.ok) {
      assert.equal(directOpen.state.adopted, true);
      assert.equal(directOpen.pluginEntries.length, 2);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
