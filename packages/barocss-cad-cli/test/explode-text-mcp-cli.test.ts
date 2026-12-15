import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fontFromBytes } from '@barocss/cad-model/api';
import { emptyDoc, pinBlobs, withNode, type SketchNode } from '@barocss/cad-model/doc';
import { saveBcadDocumentSafe } from '../src/refusal.ts';
import { buildCommandsSchemas } from '../src/schemas.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const BIN_PATH = resolve(import.meta.dirname, '../bin/barocss-cad.mjs');
const FONT_PATH = resolve(REPO_ROOT, 'packages/barocss-cad-model/test/fixtures/fonts/abeezee/ABeeZee-Regular.ttf');
const NANUM_FONT_PATH = resolve(REPO_ROOT, 'packages/barocss-cad-model/test/fixtures/fonts/nanum-gothic/NanumGothic-Regular.ttf');

interface RpcResponse {
  jsonrpc: '2.0';
  id: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

class StdioMcpClient {
  private proc: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<number, { resolve: (r: RpcResponse) => void; reject: (e: Error) => void }>();

  constructor(args: string[], cwd = REPO_ROOT) {
    this.proc = spawn(process.execPath, [BIN_PATH, 'mcp', '--structured', ...args], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rl = createInterface({ input: this.proc.stdout });
    rl.on('line', line => {
      if (!line.trim()) return;
      const msg = JSON.parse(line) as RpcResponse;
      if (typeof msg.id === 'number') {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          p.resolve(msg);
        }
      }
    });
    this.proc.on('exit', code => {
      for (const [, p] of this.pending) {
        p.reject(new Error(`MCP server exited prematurely with code ${String(code)}`));
      }
      this.pending.clear();
    });
  }

  request(method: string, params?: Record<string, unknown>): Promise<RpcResponse> {
    const id = this.nextId++;
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectReq(new Error(`Timed out waiting for MCP ${method}`));
      }, 120_000);
      this.pending.set(id, {
        resolve: r => { clearTimeout(timer); resolveReq(r); },
        reject: err => { clearTimeout(timer); rejectReq(err); },
      });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })}\n`);
    });
  }

  notify(method: string, params?: Record<string, unknown>): void {
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) })}\n`);
  }

  async callTool(name: string, args: Record<string, unknown> = {}) {
    const resp = await this.request('tools/call', { name, arguments: args });
    assert.ok(!resp.error, `Unexpected JSON-RPC error for ${name}: ${JSON.stringify(resp.error)}`);
    return resp.result as {
      content: Array<{ type: string; text: string }>;
      structuredContent: Record<string, unknown>;
      isError: boolean;
    };
  }

  async close(): Promise<void> {
    this.proc.stdin.end();
    await new Promise<void>(resolveClose => {
      const timer = setTimeout(() => { this.proc.kill('SIGTERM'); resolveClose(); }, 2000);
      this.proc.once('exit', () => { clearTimeout(timer); resolveClose(); });
    });
  }
}

test('CLI commands schema and MCP expose explode-text end-to-end', async t => {
  const catalog = buildCommandsSchemas({ id: 'explode-text' });
  assert.equal(catalog.modelingCommands.length, 1);
  assert.equal(catalog.modelingCommands[0].id, 'explode-text');
  assert.equal(catalog.modelingCommands[0].chatSupported, true);

  const cliOut = spawnSync(process.execPath, [BIN_PATH, 'commands', '--schemas', '--id', 'explode-text'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(cliOut.status, 0, cliOut.stderr);
  const parsedCli = JSON.parse(cliOut.stdout) as { modelingCommands: Array<{ id: string }> };
  assert.equal(parsedCli.modelingCommands[0]?.id, 'explode-text');

  const workDir = mkdtempSync(join(tmpdir(), 'barocss-explode-text-mcp-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));

  const bytes = new Uint8Array(readFileSync(FONT_PATH));
  const font = await fontFromBytes(bytes, { filename: 'ABeeZee-Regular.ttf' });
  t.after(pinBlobs([font.blob]));

  const textDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'text',
    texts: [{ text: 'AB8O', font, size: 12, at: [2, 2], tolerance: 0.02 }],
  } as SketchNode);

  const bcadA = join(workDir, 'text-sketch-a.bcad');
  const bcadB = join(workDir, 'text-sketch-b.bcad');
  await saveBcadDocumentSafe(bcadA, textDoc);
  await saveBcadDocumentSafe(bcadB, textDoc);

  const client = new StdioMcpClient([]);
  t.after(async () => { await client.close(); });

  const init = await client.request('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'explode-text-test', version: '1.0.0' },
  });
  assert.ok(!init.error);
  client.notify('notifications/initialized');

  // 1. Open via values.target and explode
  const openedA = await client.callTool('doc_open', { path: bcadA });
  assert.equal(openedA.isError, false, JSON.stringify(openedA));

  const explodedA = await client.callTool('feature_add', {
    command: 'explode-text',
    values: { target: '0', curveMode: 'arcs-and-lines' },
  });
  assert.equal(explodedA.isError, false, JSON.stringify(explodedA));

  const extrudedA = await client.callTool('feature_add', {
    feature: { kind: 'extrude', sketch: 0, height: 3 },
  });
  assert.equal(extrudedA.isError, false, JSON.stringify(extrudedA));
  assert.deepEqual(extrudedA.structuredContent.bodyKeys, ['b1']);

  const checkedA = await client.callTool('check');
  assert.equal(checkedA.isError, false, JSON.stringify(checkedA));
  assert.equal((checkedA.structuredContent.brep as { valid: boolean }).valid, true);

  // 2. Open second doc and explode via selection.sketches
  const openedB = await client.callTool('doc_open', { path: bcadB });
  assert.equal(openedB.isError, false, JSON.stringify(openedB));

  const explodedB = await client.callTool('feature_add', {
    command: 'explode-text',
    selection: { sketches: [0] },
  });
  assert.equal(explodedB.isError, false, JSON.stringify(explodedB));

  // 3. Open persisted Korean NFD text sketch .bcad and explode -> extrude -> check via MCP
  const nanumBytes = new Uint8Array(readFileSync(NANUM_FONT_PATH));
  const nanumFont = await fontFromBytes(nanumBytes, { filename: 'NanumGothic-Regular.ttf' });
  t.after(pinBlobs([nanumFont.blob]));

  const koNfdDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'text',
    texts: [{ text: '한글'.normalize('NFD'), font: nanumFont, size: 14, at: [8, 12], tolerance: 0.02 }],
  } as SketchNode);
  const bcadKo = join(workDir, 'text-sketch-ko-nfd.bcad');
  await saveBcadDocumentSafe(bcadKo, koNfdDoc);

  const openedKo = await client.callTool('doc_open', { path: bcadKo });
  assert.equal(openedKo.isError, false, JSON.stringify(openedKo));

  const explodedKo = await client.callTool('feature_add', {
    command: 'explode-text',
    values: { target: '0', curveMode: 'arcs-and-lines' },
  });
  assert.equal(explodedKo.isError, false, JSON.stringify(explodedKo));

  const extrudedKo = await client.callTool('feature_add', {
    feature: { kind: 'extrude', sketch: 0, height: 4 },
  });
  assert.equal(extrudedKo.isError, false, JSON.stringify(extrudedKo));

  const checkedKo = await client.callTool('check');
  assert.equal(checkedKo.isError, false, JSON.stringify(checkedKo));
  assert.equal((checkedKo.structuredContent.brep as { valid: boolean }).valid, true);
});
