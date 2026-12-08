import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readStudioFile } from '@barocss/cad-model/doc';
import {
  buildMcpSelectionPayload,
  formatMcpSyncTime,
  serializeSelectionSignature,
  shouldReloadMcpLiveDoc,
} from '../src/app/useMcpLiveBridge';
import { McpLiveBadge } from '../src/ui/McpLiveBadge';

test('Live MCP Bridge stamp change detector & end-to-end cad-mcp JSON-RPC 2.0 authoring of multi-stage Actuator Housing', async () => {
  // 1. Unit check for live bridge stamp detection
  assert.equal(shouldReloadMcpLiveDoc(null, { active: false, ready: false, fileName: null }), false);
  assert.equal(shouldReloadMcpLiveDoc(null, { active: true, ready: false, fileName: 'part.bcad', stamp: null }), false);
  assert.equal(shouldReloadMcpLiveDoc(null, { active: true, ready: true, fileName: 'part.bcad', stamp: '100:500' }), true);
  assert.equal(shouldReloadMcpLiveDoc('100:500', { active: true, ready: true, fileName: 'part.bcad', stamp: '100:500' }), false);
  assert.equal(shouldReloadMcpLiveDoc('100:500', { active: true, ready: true, fileName: 'part.bcad', stamp: '200:520' }), true);

  // 2. End-to-end real MCP server authoring via scripts/cad-mcp.mjs over stdio JSON-RPC 2.0
  const dir = mkdtempSync(join(tmpdir(), 'mcp-bridge-test-'));
  const docPath = join(dir, 'actuator.bcad');
  const studioRoot = resolve(import.meta.dirname, '..');

  try {
    const proc = spawn('node', [join(studioRoot, 'scripts/cad-mcp.mjs'), '--doc', docPath, '--autonomy', '4'], {
      cwd: studioRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let buf = '';
    const pending = new Map<number, (msg: Record<string, unknown>) => void>();
    let nextId = 1;
    proc.stdout.on('data', (chunk: Buffer) => {
      buf += chunk.toString();
      let idx: number;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line) as Record<string, unknown>;
        const cb = pending.get(Number(msg.id));
        if (cb) {
          pending.delete(Number(msg.id));
          cb(msg);
        }
      }
    });

    const rpc = (method: string, params: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>(done => {
        const id = nextId++;
        pending.set(id, done);
        proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });

    const callTool = async (name: string, args: Record<string, unknown>) => {
      const r = await rpc('tools/call', { name, arguments: args });
      const res = r.result as { isError?: boolean; content?: { text?: string }[] } | undefined;
      assert.equal(Boolean(res?.isError || r.error), false, `MCP tool ${name} failed: ${JSON.stringify(r)}`);
      return JSON.parse(res?.content?.[0]?.text ?? '{}') as Record<string, unknown>;
    };

    await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'mcp-bridge-test', version: '1.0' },
    });

    const pOut = await callTool('features', {
      action: 'parameters',
      add: { flange_r: 52, flange_t: 10, stator_r: 36, stator_h: 46, bore_r: 14, bolt_r: 3.2 },
    });
    assert.equal(pOut.ok, true);

    const addOut = await callTool('features', {
      action: 'add',
      features: [
        { kind: 'sketch', profile: 'circle', center: [0, 0], radius: { parameter: 'flange_r' } },
        { kind: 'extrude', sketch: 0, height: { parameter: 'flange_t' } },
        { kind: 'sketch', profile: 'circle', center: [0, 0], radius: { parameter: 'stator_r' } },
        { kind: 'extrude', sketch: 2, height: { parameter: 'stator_h' }, from: 0 },
        { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } },
        { kind: 'hole', parent: { node: 4, side: 'solid' }, center: [0, 0], radius: { parameter: 'bore_r' } },
        { kind: 'hole', parent: { node: 5, side: 'solid' }, center: [44, 0], radius: { parameter: 'bolt_r' } },
        { kind: 'hole', parent: { node: 6, side: 'solid' }, center: [-44, 0], radius: { parameter: 'bolt_r' } },
        { kind: 'hole', parent: { node: 7, side: 'solid' }, center: [0, 44], radius: { parameter: 'bolt_r' } },
        { kind: 'hole', parent: { node: 8, side: 'solid' }, center: [0, -44], radius: { parameter: 'bolt_r' } },
      ],
    });
    assert.equal(addOut.ok, true);

    const matOut = await callTool('features', { action: 'material', material: 'al6061' });
    assert.equal(matOut.ok, true);

    const massOut = await callTool('query', { action: 'mass' });
    const bodies = massOut.bodies as { volume: number; mass: number }[];
    assert.equal(bodies.length, 1);
    assert.ok(bodies[0].volume > 200_000, `expected volume > 200k mm3, got ${bodies[0].volume}`);

    proc.stdin.end();
    await new Promise<void>(done => proc.once('close', () => done()));

    // Verify atomic .bcad container written by cad-mcp reads cleanly into StudioDoc
    const bytes = new Uint8Array(readFileSync(docPath));
    const parsed = await readStudioFile(bytes);
    assert.equal('error' in parsed, false, 'readStudioFile must parse MCP-saved .bcad cleanly');
    if (!('error' in parsed)) {
      assert.equal(parsed.doc.nodes.length, 10);
      assert.equal(parsed.doc.parameters.flange_r, 52);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Bi-directional MCP selection payload & signature formatting', () => {
  const payload = buildMcpSelectionPayload({
    fileName: 'housing.bcad',
    bodies: [0],
    faces: [{ body: 0, face: 4 }],
    edges: [{ body: 0, edge: 9 }],
    instances: ['inst-1'],
    direct: ['curve-1'],
  });
  assert.equal(payload.fileName, 'housing.bcad');
  assert.deepEqual(payload.bodies, [0]);
  assert.deepEqual(payload.faces, ['body0:face4']);
  assert.deepEqual(payload.edges, ['body0:edge9']);
  assert.deepEqual(payload.instances, ['inst-1']);
  assert.deepEqual(payload.direct, ['curve-1']);
  assert.ok(payload.updatedAt.length > 0);

  const sigA = serializeSelectionSignature({ fileName: 'a.bcad', bodies: [0], faces: [{ body: 0, face: 2 }] });
  const sigB = serializeSelectionSignature({ fileName: 'a.bcad', bodies: [0], faces: [{ body: 0, face: 2 }] });
  const sigC = serializeSelectionSignature({ fileName: 'a.bcad', bodies: [0], faces: [{ body: 0, face: 3 }] });
  assert.equal(sigA, sigB);
  assert.notEqual(sigA, sigC);
});

test('MCP Live topbar badge renders zero markup when inactive and full sync controls when active', () => {
  // Pause gating & time formatting helpers
  const activeStatus = { active: true, ready: true, fileName: 'flange.bcad', stamp: '300:1024' };
  assert.equal(shouldReloadMcpLiveDoc('200:900', activeStatus, false), true);
  assert.equal(shouldReloadMcpLiveDoc('200:900', activeStatus, true), false);

  const now = new Date('2026-12-08T10:30:20').getTime();
  assert.equal(formatMcpSyncTime(null, now), 'Waiting for sync');
  assert.match(formatMcpSyncTime(now - 2_000, now), /Just now/);
  assert.match(formatMcpSyncTime(now - 18_000, now), /18s ago/);
  assert.match(formatMcpSyncTime(now - 185_000, now), /3m ago/);

  const noop = () => {};
  const noopSync = async () => true;

  // 1. Inactive (CAD_STUDIO_MCP_DOC unset): renders absolutely nothing (zero DOM overhead).
  const inactiveHtml = renderToStaticMarkup(
    createElement(McpLiveBadge, {
      active: false,
      ready: false,
      fileName: null,
      paused: false,
      syncing: false,
      pendingUpdate: false,
      lastSyncAt: null,
      sse: false,
      togglePause: noop,
      syncNow: noopSync,
    }),
  );
  assert.equal(inactiveHtml, '');

  // 2. Active & Live with popover open: green dot chip, filename, sync time, Pause + Sync now buttons.
  const liveHtml = renderToStaticMarkup(
    createElement(McpLiveBadge, {
      active: true,
      ready: true,
      fileName: 'actuator.bcad',
      paused: false,
      syncing: false,
      pendingUpdate: false,
      lastSyncAt: now - 2_000,
      sse: true,
      togglePause: noop,
      syncNow: noopSync,
      defaultOpen: true,
    }),
  );
  assert.match(liveHtml, /MCP Live/);
  assert.match(liveHtml, /actuator\.bcad/);
  assert.match(liveHtml, /SSE/);
  assert.match(liveHtml, /Pause/);
  assert.match(liveHtml, /Sync now/);

  // 3. Paused with pending update: shows MCP Paused, pending notice, and Resume button.
  const pausedHtml = renderToStaticMarkup(
    createElement(McpLiveBadge, {
      active: true,
      ready: true,
      fileName: 'actuator.bcad',
      paused: true,
      syncing: false,
      pendingUpdate: true,
      lastSyncAt: now - 15_000,
      sse: true,
      togglePause: noop,
      syncNow: noopSync,
      defaultOpen: true,
    }),
  );
  assert.match(pausedHtml, /MCP Paused/);
  assert.match(pausedHtml, /New MCP update waiting/);
  assert.match(pausedHtml, /Resume/);
});
