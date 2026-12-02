import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const BIN_PATH = resolve(import.meta.dirname, '../bin/barocss-cad.mjs');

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
        rejectReq(new Error(`Timed out waiting for MCP response to ${method} (id=${id})`));
      }, 30_000);
      this.pending.set(id, {
        resolve: r => {
          clearTimeout(timer);
          resolveReq(r);
        },
        reject: err => {
          clearTimeout(timer);
          rejectReq(err);
        },
      });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })}\n`);
    });
  }

  notify(method: string, params?: Record<string, unknown>): void {
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) })}\n`);
  }

  rawLine(line: string): void {
    this.proc.stdin.write(`${line}\n`);
  }

  async callTool(name: string, args: Record<string, unknown> = {}) {
    const resp = await this.request('tools/call', { name, arguments: args });
    assert.ok(!resp.error, `Unexpected JSON-RPC error for ${name}: ${JSON.stringify(resp.error)}`);
    const result = resp.result as {
      content: Array<{ type: string; text: string }>;
      structuredContent: Record<string, unknown>;
      isError: boolean;
    };
    return result;
  }

  async close(): Promise<void> {
    this.proc.stdin.end();
    await new Promise<void>(resolveClose => {
      this.proc.on('close', () => resolveClose());
    });
  }
}

test('Structured MCP E2E: initialize -> tools/list -> create -> modify -> check -> snapshot -> STEP round-trip & refusals', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cad-mcp-e2e-'));
  const client = new StdioMcpClient([]);
  try {
    const bcadPath = join(dir, 'widget.bcad');
    const stepPath = join(dir, 'widget.step');
    const stlPath = join(dir, 'widget.stl');
    const pngPath = join(dir, 'widget.png');

    // 1. initialize -> notifications/initialized -> ping
    const initResp = await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'mcp-e2e-test', version: '1.0.0' },
    });
    assert.equal(initResp.result?.protocolVersion, '2025-03-26');
    assert.equal((initResp.result?.serverInfo as { name: string }).name, 'barocss-cad-mcp');
    client.notify('notifications/initialized');

    const pingResp = await client.request('ping');
    assert.deepEqual(pingResp.result, {});

    // 2. tools/list schema introspection
    const listResp = await client.request('tools/list');
    const tools = (listResp.result?.tools ?? []) as Array<{
      name: string;
      inputSchema: Record<string, unknown>;
      outputSchema: Record<string, unknown>;
      annotations: Record<string, unknown>;
    }>;
    for (const requiredName of [
      'doc_create',
      'doc_open',
      'doc_save',
      'feature_add',
      'feature_modify',
      'parameter_set',
      'check',
      'export_snapshot',
      'export_step',
      'import_step',
      'export_stl',
      'export_asset',
      'commands_schemas',
      'render_preview',
    ]) {
      const tool = tools.find(t => t.name === requiredName);
      assert.ok(tool, `Expected tool "${requiredName}" in tools/list`);
      assert.equal(tool.inputSchema.type, 'object');
      assert.equal(tool.outputSchema.type, 'object');
      assert.ok(tool.annotations);
    }

    // 3. Create document + add parametric box feature
    const created = await client.callTool('doc_create', { path: bcadPath, units: 'mm' });
    assert.equal(created.isError, false);
    assert.equal(created.structuredContent.ok, true);
    assert.equal(created.structuredContent.featureCount, 0);

    const added = await client.callTool('feature_add', {
      command: 'box',
      values: { w: 40, d: 30, h: 10, x: 0, y: 0, z: 0 },
    });
    assert.equal(added.isError, false);
    assert.equal(added.structuredContent.featureCount, 2);
    assert.deepEqual(added.structuredContent.bodyKeys, ['b1']);

    // 4. Add parameter, bind it to feature 1 ('h'), update parameter -> triggers rebuild
    const pBind = await client.callTool('parameter_set', {
      add: { plate_height: 10 },
      bind: [{ feature: 1, value: 'h', parameter: 'plate_height' }],
    });
    assert.equal(pBind.isError, false);

    const pUpdate = await client.callTool('parameter_set', {
      name: 'plate_height',
      value: 20,
    });
    assert.equal(pUpdate.isError, false);
    assert.equal((pUpdate.structuredContent.parameters as Record<string, number>).plate_height, 20);

    // Also modify width directly via feature_modify (w: 40 -> 50)
    const mod = await client.callTool('feature_modify', {
      feature: 1,
      values: { w: 50 },
    });
    assert.equal(mod.isError, false);

    // 5. Run strict check -> passes with updated geometry
    const checked = await client.callTool('check');
    assert.equal(checked.isError, false);
    assert.equal(checked.structuredContent.ok, true);
    assert.equal((checked.structuredContent.brep as { valid: boolean }).valid, true);

    // 6. Export snapshot -> verify exact updated dimensions (50 * 30 * 20 = 30000 mm^3)
    const snapCall = await client.callTool('export_snapshot');
    assert.equal(snapCall.isError, false);
    const snap = snapCall.structuredContent as {
      ok: boolean;
      totals: { volumeMm3: number; bboxMm: { min: number[]; max: number[] } };
      bodies: Array<{ volumeMm3: number; surfaceAreaMm2: number; topology: { counts: { faces: number; edges: number; vertices: number } }; sha256: string }>;
      snapshotSha256: string;
    };
    assert.equal(snap.ok, true);
    assert.equal(snap.totals.volumeMm3, 30000);
    assert.deepEqual(snap.totals.bboxMm, { min: [0, 0, 0], max: [50, 30, 20] });
    assert.equal(snap.bodies[0].surfaceAreaMm2, 6200);
    assert.deepEqual(snap.bodies[0].topology.counts, {
      bodies: 1,
      shells: 1,
      faces: 6,
      loops: 6,
      coedges: 24,
      edges: 12,
      vertices: 8,
    });

    // 7. Optional headless PNG render preview
    const rendered = await client.callTool('render_preview', { out: pngPath, labels: 'faces' });
    assert.equal(rendered.isError, false);
    const pngBytes = readFileSync(pngPath);
    assert.equal(pngBytes[0], 0x89);
    assert.equal(pngBytes.subarray(1, 4).toString('ascii'), 'PNG');
    const actualPngSha = createHash('sha256').update(pngBytes).digest('hex');
    assert.equal(rendered.structuredContent.imageSha256, actualPngSha);

    // 8. Export STEP + STL
    const stepCall = await client.callTool('export_step', { out: stepPath, name: 'widget', includeContent: true });
    assert.equal(stepCall.isError, false);
    assert.match(String(stepCall.structuredContent.content), /^ISO-10303-21;/);

    const stlCall = await client.callTool('export_stl', { out: stlPath });
    assert.equal(stlCall.isError, false);
    assert.ok((stlCall.structuredContent.triangles as number) >= 12);

    // 9. Deterministic refusal tests on invalid edits (document must remain clean)
    const badFillet = await client.callTool('feature_add', {
      feature: { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['n1.nonexistent'], radius: 5 },
    });
    assert.equal(badFillet.isError, true);
    assert.equal(badFillet.structuredContent.ok, false);
    assert.ok(typeof (badFillet.structuredContent.refusal as { code: string }).code === 'string');

    // Confirm check still passes after refused edit
    const afterBad = await client.callTool('check');
    assert.equal(afterBad.structuredContent.ok, true);

    // Missing document refusal
    const badOpen = await client.callTool('doc_open', { path: join(dir, 'nope.bcad') });
    assert.equal(badOpen.isError, true);
    assert.equal((badOpen.structuredContent.refusal as { code: string }).code, 'DOCUMENT_NOT_FOUND');

    // Unknown JSON-RPC method
    const unknownMethod = await client.request('unknown/method');
    assert.equal(unknownMethod.error?.code, -32601);

    // 10. STEP Round-trip in fresh MCP client: import_step -> check -> export_snapshot
    const roundClient = new StdioMcpClient([]);
    try {
      await roundClient.request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'roundtrip', version: '1.0' } });
      roundClient.notify('notifications/initialized');

      const imp = await roundClient.callTool('import_step', { path: stepPath, name: 'roundtrip_widget' });
      assert.equal(imp.isError, false);
      assert.equal((imp.structuredContent.bodyKeys as string[]).length, 1);

      const rtCheck = await roundClient.callTool('check');
      assert.equal(rtCheck.isError, false);
      assert.equal(rtCheck.structuredContent.ok, true);
      assert.equal((rtCheck.structuredContent.brep as { valid: boolean }).valid, true);

      const rtSnap = await roundClient.callTool('export_snapshot');
      assert.equal(rtSnap.isError, false);
      const rtTotals = rtSnap.structuredContent.totals as { volumeMm3: number; surfaceAreaMm2: number; bboxMm: { min: number[]; max: number[] } };
      assert.ok(Math.abs(rtTotals.volumeMm3 - 30000) < 1e-3, `round-trip volume mismatch: ${rtTotals.volumeMm3}`);
      assert.ok(Math.abs(rtTotals.surfaceAreaMm2 - 6200) < 1e-3, `round-trip area mismatch: ${rtTotals.surfaceAreaMm2}`);
      assert.deepEqual(rtTotals.bboxMm, { min: [0, 0, 0], max: [50, 30, 20] });

      // Reopen saved .bcad document and verify revision matches modified session
      const reopened = await roundClient.callTool('doc_open', { path: bcadPath });
      assert.equal(reopened.isError, false);
      assert.equal(reopened.structuredContent.revision, mod.structuredContent.revision);
    } finally {
      await roundClient.close();
    }
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Structured MCP E2E (#1282): failed doc_create and doc_open preserve active unsaved and bound documents', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'barocss-cad-mcp-1282-')));
  writeFileSync(join(dir, 'regular-file'), 'not a directory\n', 'utf8');
  writeFileSync(join(dir, 'existing.bcad'), 'sentinel-do-not-overwrite\n', 'utf8');
  writeFileSync(join(dir, 'corrupt.bcad'), '{"broken": true', 'utf8');

  const client = new StdioMcpClient([], dir);
  try {
    await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'mcp-1282-regression', version: '1.0.0' },
    });
    client.notify('notifications/initialized');

    // 1. Create unsaved document and add a 40x30x10 mm box
    const created = await client.callTool('doc_create', { units: 'mm' });
    assert.equal(created.isError, false);
    assert.equal(created.structuredContent.ok, true);
    assert.equal(created.structuredContent.path, null);

    const added = await client.callTool('feature_add', {
      command: 'box',
      values: { w: 40, d: 30, h: 10, x: 0, y: 0, z: 0 },
    });
    assert.equal(added.isError, false);
    assert.equal(added.structuredContent.featureCount, 2);
    assert.deepEqual(added.structuredContent.bodyKeys, ['b1']);

    // 2. Capture baseline snapshot (1 body, 12000 mm^3)
    const snapBeforeCall = await client.callTool('export_snapshot');
    assert.equal(snapBeforeCall.isError, false);
    const snapBefore = snapBeforeCall.structuredContent as {
      ok: boolean;
      document: { revision: string; digest: string };
      totals: { bodyCount: number; volumeMm3: number; bboxMm: { min: number[]; max: number[] } };
      snapshotSha256: string;
    };
    assert.equal(snapBefore.ok, true);
    assert.equal(snapBefore.totals.bodyCount, 1);
    assert.equal(snapBefore.totals.volumeMm3, 12000);
    assert.deepEqual(snapBefore.totals.bboxMm, { min: [0, 0, 0], max: [40, 30, 10] });

    // 3. Failed doc_create into an ordinary file path (mkdir EEXIST) must preserve the active unsaved box
    const failedCreate = await client.callTool('doc_create', {
      path: 'regular-file/refused.bcad',
      units: 'mm',
    });
    assert.equal(failedCreate.isError, true);
    assert.equal(failedCreate.structuredContent.ok, false);
    const createRefusal = failedCreate.structuredContent.refusal as { code: string; message: string };
    assert.equal(createRefusal.code, 'MCP_TOOL_ERROR');
    assert.match(createRefusal.message, /EEXIST/);

    const snapAfterFailedCreateCall = await client.callTool('export_snapshot');
    assert.equal(snapAfterFailedCreateCall.isError, false);
    const snapAfterFailedCreate = snapAfterFailedCreateCall.structuredContent as typeof snapBefore;
    assert.equal(snapAfterFailedCreate.totals.bodyCount, 1);
    assert.equal(snapAfterFailedCreate.totals.volumeMm3, 12000);
    assert.equal(snapAfterFailedCreate.snapshotSha256, snapBefore.snapshotSha256);
    assert.equal(snapAfterFailedCreate.document.revision, snapBefore.document.revision);
    assert.equal(snapAfterFailedCreate.document.digest, snapBefore.document.digest);

    // 4. Failed doc_create due to existing file without overwrite: true must also preserve active doc
    const failedOverwrite = await client.callTool('doc_create', {
      path: 'existing.bcad',
      units: 'mm',
    });
    assert.equal(failedOverwrite.isError, true);
    assert.equal((failedOverwrite.structuredContent.refusal as { code: string }).code, 'FILE_EXISTS');
    assert.equal(readFileSync(join(dir, 'existing.bcad'), 'utf8'), 'sentinel-do-not-overwrite\n');

    const snapAfterOverwriteCall = await client.callTool('export_snapshot');
    assert.equal(snapAfterOverwriteCall.isError, false);
    assert.equal((snapAfterOverwriteCall.structuredContent as typeof snapBefore).snapshotSha256, snapBefore.snapshotSha256);

    // 5. Failed doc_open (missing file, corrupt document, and directory) must preserve active doc
    for (const badOpenCase of [
      { path: 'missing.bcad', expectedCode: 'DOCUMENT_NOT_FOUND' },
      { path: 'corrupt.bcad', expectedCode: 'INVALID_DOCUMENT' },
      { path: dir, expectedCode: 'INVALID_DOCUMENT' },
    ]) {
      const badOpen = await client.callTool('doc_open', { path: badOpenCase.path });
      assert.equal(badOpen.isError, true);
      assert.equal(badOpen.structuredContent.ok, false);
      assert.equal((badOpen.structuredContent.refusal as { code: string }).code, badOpenCase.expectedCode);

      const snapAfterBadOpen = await client.callTool('export_snapshot');
      assert.equal(snapAfterBadOpen.isError, false);
      assert.equal(
        (snapAfterBadOpen.structuredContent as typeof snapBefore).snapshotSha256,
        snapBefore.snapshotSha256,
      );
    }

    // 5b. Failed doc_save and failed import_step must preserve active unsaved doc
    const failedSave = await client.callTool('doc_save', { path: 'regular-file/refused-save.bcad' });
    assert.equal(failedSave.isError, true);
    assert.equal(failedSave.structuredContent.ok, false);
    assert.equal((failedSave.structuredContent.refusal as { code: string }).code, 'MCP_TOOL_ERROR');

    const failedImportMissing = await client.callTool('import_step', { path: 'missing.step' });
    assert.equal(failedImportMissing.isError, true);
    assert.equal((failedImportMissing.structuredContent.refusal as { code: string }).code, 'DOCUMENT_NOT_FOUND');

    const failedImportInvalid = await client.callTool('import_step', { content: 'NOT-A-VALID-STEP' });
    assert.equal(failedImportInvalid.isError, true);

    const snapAfterOtherRefusals = await client.callTool('export_snapshot');
    assert.equal(snapAfterOtherRefusals.isError, false);
    assert.equal(
      (snapAfterOtherRefusals.structuredContent as typeof snapBefore).snapshotSha256,
      snapBefore.snapshotSha256,
    );

    // 6. Original unsaved box still saves cleanly to a valid path
    const savedPath = join(dir, 'saved-box.bcad');
    const saved = await client.callTool('doc_save', { path: 'saved-box.bcad' });
    assert.equal(saved.isError, false);
    assert.equal(saved.structuredContent.ok, true);
    assert.equal(saved.structuredContent.path, savedPath);
    assert.equal(saved.structuredContent.revision, snapBefore.document.revision);
    assert.equal(saved.structuredContent.digest, snapBefore.document.digest);

    // 7. Failed doc_create / doc_open after binding docPath preserves bound docPath and document
    const failedCreateBound = await client.callTool('doc_create', {
      path: 'regular-file/refused-bound.bcad',
      units: 'mm',
    });
    assert.equal(failedCreateBound.isError, true);

    const failedOpenBound = await client.callTool('doc_open', { path: 'corrupt.bcad' });
    assert.equal(failedOpenBound.isError, true);

    const savedImplicit = await client.callTool('doc_save');
    assert.equal(savedImplicit.isError, false);
    assert.equal(savedImplicit.structuredContent.path, savedPath);

    // 8. Reopening saved-box.bcad in a fresh session matches the original 40x30x10 snapshot hash
    const diskSnap = await client.callTool('export_snapshot', { path: savedPath });
    assert.equal(diskSnap.isError, false);
    const diskSnapContent = diskSnap.structuredContent as typeof snapBefore;
    assert.equal(diskSnapContent.totals.bodyCount, 1);
    assert.equal(diskSnapContent.totals.volumeMm3, 12000);
    assert.equal(diskSnapContent.snapshotSha256, snapBefore.snapshotSha256);

    const diskCheck = await client.callTool('check', { path: savedPath });
    assert.equal(diskCheck.isError, false);
    assert.equal(diskCheck.structuredContent.ok, true);
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
