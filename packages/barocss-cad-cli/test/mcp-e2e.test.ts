import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { deflateSync } from 'node:zlib';
import { resolveFitMeshSectionSketch } from '@barocss/cad-model/engine';
import { decodePreAlignmentMask } from '../src/index.ts';
import { loadBcadDocument } from '../src/refusal.ts';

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

    // 2. tools/list schema introspection (full tier)
    const listResp = await client.request('tools/list', { tier: 'full' });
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

test('Structured MCP E2E (#1289): feature_add honors expectedRevision across command, feature, and features forms', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'barocss-cad-mcp-1289-')));
  const bcadPath = join(dir, 'repro-1289.bcad');

  // 1. Create empty doc -> rev0 -> add box -> rev1 -> close writer session
  const writerClient = new StdioMcpClient([], dir);
  let rev0 = '';
  let rev1 = '';
  let snapRev1: {
    ok: boolean;
    document: { revision: string; digest: string; featureCount: number };
    totals: { bodyCount: number; volumeMm3: number; bboxMm: { min: number[]; max: number[] } };
    snapshotSha256: string;
  };
  let fileBytesRev1: Buffer;
  try {
    await writerClient.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'mcp-1289-writer', version: '1.0.0' },
    });
    writerClient.notify('notifications/initialized');

    const created = await writerClient.callTool('doc_create', { path: bcadPath, units: 'mm' });
    assert.equal(created.isError, false);
    assert.equal(created.structuredContent.ok, true);
    assert.equal(created.structuredContent.featureCount, 0);
    rev0 = String(created.structuredContent.revision);
    assert.match(rev0, /^[a-f0-9]{16}$/);

    const addedBox = await writerClient.callTool('feature_add', {
      command: 'box',
      values: { w: 40, d: 30, h: 10, x: 0, y: 0, z: 0 },
      expectedRevision: rev0,
    });
    assert.equal(addedBox.isError, false);
    assert.equal(addedBox.structuredContent.ok, true);
    assert.equal(addedBox.structuredContent.featureCount, 2);
    assert.deepEqual(addedBox.structuredContent.bodyKeys, ['b1']);
    rev1 = String(addedBox.structuredContent.revision);
    assert.match(rev1, /^[a-f0-9]{16}$/);
    assert.notEqual(rev1, rev0);

    const snapCall = await writerClient.callTool('export_snapshot');
    assert.equal(snapCall.isError, false);
    snapRev1 = snapCall.structuredContent as typeof snapRev1;
    assert.equal(snapRev1.ok, true);
    assert.equal(snapRev1.document.revision, rev1);
    assert.equal(snapRev1.totals.bodyCount, 1);
    assert.equal(snapRev1.totals.volumeMm3, 12000);
    fileBytesRev1 = readFileSync(bcadPath);
  } finally {
    await writerClient.close();
  }

  // 2. Reopen in a fresh MCP session and attempt stale mutations across all input forms
  const client = new StdioMcpClient([], dir);
  try {
    await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'mcp-1289-repro', version: '1.0.0' },
    });
    client.notify('notifications/initialized');

    const opened = await client.callTool('doc_open', { path: bcadPath });
    assert.equal(opened.isError, false);
    assert.equal(opened.structuredContent.revision, rev1);
    assert.equal(opened.structuredContent.featureCount, 2);

    const assertPreservedRev1 = async (label: string) => {
      const snapAfter = await client.callTool('export_snapshot');
      assert.equal(snapAfter.isError, false, `${label}: snapshot failed`);
      const content = snapAfter.structuredContent as typeof snapRev1;
      assert.equal(content.document.revision, rev1, `${label}: session revision mutated`);
      assert.equal(content.document.featureCount, 2, `${label}: featureCount mutated`);
      assert.equal(content.totals.bodyCount, 1, `${label}: bodyCount mutated`);
      assert.equal(content.totals.volumeMm3, 12000, `${label}: volume mutated`);
      assert.equal(content.snapshotSha256, snapRev1.snapshotSha256, `${label}: snapshotSha256 changed`);
      assert.deepEqual(readFileSync(bcadPath), fileBytesRev1, `${label}: persisted .bcad file mutated`);
    };

    // Exact #1289 repro: multi raw `features` with stale expectedRevision (rev0) must refuse
    const staleFeatures = await client.callTool('feature_add', {
      features: [
        { kind: 'sketch', profile: 'rectangle', min: [50, 0], max: [70, 20] },
        { kind: 'extrude', sketch: 2, height: 15 },
      ],
      expectedRevision: rev0,
    });
    assert.equal(staleFeatures.isError, true);
    assert.equal(staleFeatures.structuredContent.ok, false);
    assert.deepEqual(staleFeatures.structuredContent.refusal, {
      code: 'COMMAND_STALE',
      message: (staleFeatures.structuredContent.refusal as { message: string }).message,
      details: { expectedRevision: rev0, currentRevision: rev1 },
    });
    await assertPreservedRev1('stale raw features');

    // Single raw `feature` with stale expectedRevision (rev0) must refuse
    const staleSingleFeature = await client.callTool('feature_add', {
      feature: { kind: 'sketch', profile: 'circle', center: [60, 15], radius: 5 },
      expectedRevision: rev0,
    });
    assert.equal(staleSingleFeature.isError, true);
    assert.equal(staleSingleFeature.structuredContent.ok, false);
    assert.deepEqual(staleSingleFeature.structuredContent.refusal, {
      code: 'COMMAND_STALE',
      message: (staleSingleFeature.structuredContent.refusal as { message: string }).message,
      details: { expectedRevision: rev0, currentRevision: rev1 },
    });
    await assertPreservedRev1('stale single raw feature');

    // Command form of `feature_add` with stale expectedRevision (rev0) must also include structured details
    const staleCommand = await client.callTool('feature_add', {
      command: 'cylinder',
      values: { r: 5, h: 10, x: 60, y: 15, z: 0 },
      expectedRevision: rev0,
    });
    assert.equal(staleCommand.isError, true);
    assert.equal(staleCommand.structuredContent.ok, false);
    assert.deepEqual(staleCommand.structuredContent.refusal, {
      code: 'COMMAND_STALE',
      message: (staleCommand.structuredContent.refusal as { message: string }).message,
      details: { expectedRevision: rev0, currentRevision: rev1 },
    });
    await assertPreservedRev1('stale command');

    // `feature_modify` with stale expectedRevision (rev0) must refuse with EDIT_STALE & structured details
    const staleModify = await client.callTool('feature_modify', {
      feature: 1,
      values: { h: 25 },
      expectedRevision: rev0,
    });
    assert.equal(staleModify.isError, true);
    assert.equal(staleModify.structuredContent.ok, false);
    assert.deepEqual(staleModify.structuredContent.refusal, {
      code: 'EDIT_STALE',
      message: (staleModify.structuredContent.refusal as { message: string }).message,
      details: { expectedRevision: rev0, currentRevision: rev1 },
    });
    await assertPreservedRev1('stale feature_modify');

    // Malformed expectedRevision (non-16-hex string or non-string) must refuse rather than silently bypassing
    for (const badRevision of ['stale-bad-format', '', null, 123]) {
      const badRaw = await client.callTool('feature_add', {
        feature: { kind: 'sketch', profile: 'circle', center: [60, 15], radius: 5 },
        expectedRevision: badRevision,
      });
      assert.equal(badRaw.isError, true);
      assert.equal((badRaw.structuredContent.refusal as { code: string }).code, 'COMMAND_INPUT');
      await assertPreservedRev1(`malformed raw feature revision ${JSON.stringify(badRevision)}`);

      const badModify = await client.callTool('feature_modify', {
        feature: 1,
        values: { h: 25 },
        expectedRevision: badRevision,
      });
      assert.equal(badModify.isError, true);
      assert.equal((badModify.structuredContent.refusal as { code: string }).code, 'EDIT_INPUT');
      await assertPreservedRev1(`malformed feature_modify revision ${JSON.stringify(badRevision)}`);
    }

    // Unknown part scope must refuse cleanly without touching document
    const badPart = await client.callTool('feature_add', {
      features: [{ kind: 'sketch', profile: 'circle', center: [60, 15], radius: 5 }],
      part: 'missing-part',
      expectedRevision: rev1,
    });
    assert.equal(badPart.isError, true);
    assert.equal((badPart.structuredContent.refusal as { code: string }).code, 'NO_PART');
    await assertPreservedRev1('unknown part scope');

    // 3. Matching current expectedRevision with single raw `feature` succeeds and advances revision
    const okSingleFeature = await client.callTool('feature_add', {
      feature: { kind: 'sketch', profile: 'circle', center: [60, 15], radius: 5 },
      expectedRevision: rev1,
    });
    assert.equal(okSingleFeature.isError, false);
    assert.equal(okSingleFeature.structuredContent.ok, true);
    assert.equal(okSingleFeature.structuredContent.featureCount, 3);
    const rev2 = String(okSingleFeature.structuredContent.revision);
    assert.match(rev2, /^[a-f0-9]{16}$/);
    assert.notEqual(rev2, rev1);

    // 4. Matching current expectedRevision (rev2) with multi raw `features` succeeds and advances revision
    const okMultiFeatures = await client.callTool('feature_add', {
      features: [
        { kind: 'sketch', profile: 'rectangle', min: [80, 0], max: [90, 10] },
        { kind: 'extrude', sketch: 3, height: 10 },
      ],
      expectedRevision: rev2,
    });
    assert.equal(okMultiFeatures.isError, false);
    assert.equal(okMultiFeatures.structuredContent.ok, true);
    assert.equal(okMultiFeatures.structuredContent.featureCount, 5);
    assert.deepEqual(okMultiFeatures.structuredContent.bodyKeys, ['b1', 'b4']);
    const rev3 = String(okMultiFeatures.structuredContent.revision);
    assert.match(rev3, /^[a-f0-9]{16}$/);
    assert.notEqual(rev3, rev2);

    // 5. Omitted expectedRevision still succeeds cleanly for raw `feature` / `features`
    const okOmitted = await client.callTool('feature_add', {
      feature: { kind: 'extrude', sketch: 2, height: 10 },
    });
    assert.equal(okOmitted.isError, false);
    assert.equal(okOmitted.structuredContent.ok, true);
    assert.equal(okOmitted.structuredContent.featureCount, 6);
    assert.equal((okOmitted.structuredContent.bodyKeys as string[]).length, 3);
    const rev4 = String(okOmitted.structuredContent.revision);
    assert.notEqual(rev4, rev3);

    // 6. Matching current expectedRevision (rev4) with feature_modify succeeds and advances revision
    const okModify = await client.callTool('feature_modify', {
      feature: 1,
      values: { h: 15 },
      expectedRevision: rev4,
    });
    assert.equal(okModify.isError, false);
    assert.equal(okModify.structuredContent.ok, true);
    const rev5 = String(okModify.structuredContent.revision);
    assert.match(rev5, /^[a-f0-9]{16}$/);
    assert.notEqual(rev5, rev4);

    // Verify persisted file reflects only the accepted edits
    const diskSnap = await client.callTool('export_snapshot', { path: bcadPath });
    assert.equal(diskSnap.isError, false);
    const diskContent = diskSnap.structuredContent as typeof snapRev1;
    assert.equal(diskContent.document.revision, rev5);
    assert.equal(diskContent.totals.bodyCount, 3);
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Structured MCP E2E #1293: 7-plane boundary-fill partition cells, .bcad reopen, and open-box refusal body preservation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cad-mcp-1293-'));
  const client = new StdioMcpClient([]);
  try {
    const bcadPath = join(dir, 'partition.bcad');
    await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'mcp-1293-test', version: '1.0.0' },
    });
    client.notify('notifications/initialized');

    const created = await client.callTool('doc_create', { path: bcadPath, units: 'mm' });
    assert.equal(created.isError, false);

    const box6Tools = [
      { kind: 'plane', id: 'xmin', origin: [0, 0, 0], normal: [-1, 0, 0] },
      { kind: 'plane', id: 'ymin', origin: [0, 0, 0], normal: [0, -1, 0] },
      { kind: 'plane', id: 'zmin', origin: [0, 0, 0], normal: [0, 0, -1] },
      { kind: 'plane', id: 'xmax', origin: [10, 0, 0], normal: [1, 0, 0] },
      { kind: 'plane', id: 'ymax', origin: [0, 20, 0], normal: [0, 1, 0] },
      { kind: 'plane', id: 'zmax', origin: [0, 0, 30], normal: [0, 0, 1] },
    ];
    const box7Tools = [...box6Tools, { kind: 'plane', id: 'divide', origin: [4, 0, 0], normal: [1, 0, 0] }];

    // Left cell via seedPoints [[2, 10, 15]] -> 2400 mm^3
    const addLeft = await client.callTool('feature_add', {
      feature: {
        kind: 'boundary-fill',
        version: 1,
        tools: box7Tools,
        select: { seedPoints: [[2, 10, 15]] },
      },
    });
    assert.equal(addLeft.isError, false);
    assert.equal(addLeft.structuredContent.featureCount, 1);

    const snapLeft = await client.callTool('export_snapshot');
    assert.equal(snapLeft.isError, false);
    assert.ok(Math.abs(((snapLeft.structuredContent.totals as { volumeMm3: number }).volumeMm3) - 2400) < 1e-3);

    const checkLeft = await client.callTool('check');
    assert.equal(checkLeft.isError, false);
    assert.equal((checkLeft.structuredContent.brep as { valid: boolean }).valid, true);

    // Unenclosed 5-plane boundary-fill refuses with FEATURE_REFUSED and preserves existing body cleanly
    const badOpen = await client.callTool('feature_add', {
      feature: {
        kind: 'boundary-fill',
        version: 1,
        tools: box6Tools.slice(0, 5),
        select: 'largest',
      },
    });
    assert.equal(badOpen.isError, true);
    assert.equal((badOpen.structuredContent.refusal as { code: string }).code, 'FEATURE_REFUSED');

    const afterBadSnap = await client.callTool('export_snapshot');
    assert.equal(afterBadSnap.isError, false);
    assert.ok(Math.abs(((afterBadSnap.structuredContent.totals as { volumeMm3: number }).volumeMm3) - 2400) < 1e-3);

    // Save and reopen .bcad in a fresh client
    const saved = await client.callTool('doc_save');
    assert.equal(saved.isError, false);

    const reopenClient = new StdioMcpClient([]);
    try {
      await reopenClient.request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'mcp-1293-reopen', version: '1.0.0' } });
      reopenClient.notify('notifications/initialized');

      const opened = await reopenClient.callTool('doc_open', { path: bcadPath });
      assert.equal(opened.isError, false);
      assert.equal(opened.structuredContent.featureCount, 1);

      const reopenSnap = await reopenClient.callTool('export_snapshot');
      assert.equal(reopenSnap.isError, false);
      assert.ok(Math.abs(((reopenSnap.structuredContent.totals as { volumeMm3: number }).volumeMm3) - 2400) < 1e-3);

      const reopenCheck = await reopenClient.callTool('check');
      assert.equal(reopenCheck.isError, false);
      assert.equal((reopenCheck.structuredContent.brep as { valid: boolean }).valid, true);
    } finally {
      await reopenClient.close();
    }
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Structured MCP E2E (#1321): fit-mesh-section on analytic Box solid resolves exact 20x20 square via resolveFitMeshSectionSketch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cad-mcp-1321-'));
  const client = new StdioMcpClient([]);
  try {
    const bcadPath = join(dir, 'box-section.bcad');
    await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'mcp-1321-test', version: '1.0.0' },
    });
    client.notify('notifications/initialized');

    const created = await client.callTool('doc_create', { path: bcadPath, units: 'mm' });
    assert.equal(created.isError, false);

    const addedBox = await client.callTool('feature_add', {
      command: 'box',
      values: { w: 20, d: 20, h: 10, x: 0, y: 0, z: 0 },
    });
    assert.equal(addedBox.isError, false);
    assert.deepEqual(addedBox.structuredContent.bodyKeys, ['b1']);

    const addedSection = await client.callTool('feature_add', {
      command: 'fit-mesh-section',
      values: { plane: 'xy', offset: 5 },
      selection: { bodies: ['b1'] },
    });
    assert.equal(addedSection.isError, false);
    assert.equal(addedSection.structuredContent.ok, true);
    assert.equal(addedSection.structuredContent.featureCount, 3);

    const saved = await client.callTool('doc_save');
    assert.equal(saved.isError, false);
    const savedBytesBefore = readFileSync(bcadPath);
    const shaBefore = createHash('sha256').update(savedBytesBefore).digest('hex');

    const loaded = await loadBcadDocument(bcadPath);
    assert.equal(loaded.ok, true);
    if (loaded.ok) {
      assert.equal(loaded.doc.nodes[2]?.kind, 'fit-mesh-section');
      const sketch = resolveFitMeshSectionSketch(loaded.doc, 2);
      assert.equal(sketch.kind, 'sketch');
      assert.equal(sketch.profile, 'loop');
      assert.ok(sketch.plane);
      assert.deepEqual(sketch.plane.origin, [0, 0, 5]);
      assert.deepEqual(sketch.plane.normal, [0, 0, 1]);
      assert.deepEqual(sketch.plane.xAxis, [1, 0, 0]);
      assert.equal(sketch.segments.length, 4);
      assert.ok(sketch.segments.every(s => s.kind === 'line'));
      const pts = sketch.segments.map(s => {
        assert.equal(typeof s.start[0], 'number');
        assert.equal(typeof s.start[1], 'number');
        return [s.start[0] as number, s.start[1] as number] as const;
      });
      let area = 0;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        area += a[0] * b[1] - b[0] * a[1];
      }
      assert.ok(Math.abs(Math.abs(area) * 0.5 - 400) < 1e-3, `area ${Math.abs(area) * 0.5}`);
      const xs = pts.map(p => p[0]);
      const ys = pts.map(p => p[1]);
      assert.ok(Math.abs(Math.min(...xs) - 0) < 1e-6 && Math.abs(Math.max(...xs) - 20) < 1e-6);
      assert.ok(Math.abs(Math.min(...ys) - 0) < 1e-6 && Math.abs(Math.max(...ys) - 20) < 1e-6);
    }

    const shaAfter = createHash('sha256').update(readFileSync(bcadPath)).digest('hex');
    assert.equal(shaAfter, shaBefore);

    // Extrude directly from the fit-mesh-section feature (node 2) via MCP `extrude` command
    const extruded = await client.callTool('feature_add', {
      command: 'extrude',
      values: { h: 8 },
    });
    assert.equal(extruded.isError, false, JSON.stringify(extruded.structuredContent));
    assert.deepEqual(extruded.structuredContent.bodyKeys, ['b1', 'b3']);

    const checked = await client.callTool('check');
    assert.equal(checked.isError, false);
    assert.equal((checked.structuredContent.brep as { valid: boolean }).valid, true);

    const snap = await client.callTool('export_snapshot');
    assert.equal(snap.isError, false);
    assert.ok(Math.abs(((snap.structuredContent.totals as { volumeMm3: number }).volumeMm3) - 7200) < 1e-3);
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function crc32Mcp(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunkMcp(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32Mcp(out.subarray(4, 8 + data.length)), false);
  return out;
}

function encodeRgbaPngMcp(width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number]): Uint8Array {
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const scanlines = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + width * 4);
    scanlines[rowOff] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixel(x, y);
      const p = rowOff + 1 + x * 4;
      scanlines[p] = r;
      scanlines[p + 1] = g;
      scanlines[p + 2] = b;
      scanlines[p + 3] = a;
    }
  }
  const sig = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return new Uint8Array(
    Buffer.concat([
      sig,
      makePngChunkMcp('IHDR', ihdr),
      makePngChunkMcp('IDAT', new Uint8Array(deflateSync(scanlines))),
      makePngChunkMcp('IEND', new Uint8Array(0)),
    ]),
  );
}

test('Structured MCP E2E (#1373): compare_picture handles all 5 silhouette fixtures across bbox-fit and pixel modes with provenance, preAlignmentMask, and overrides', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cad-mcp-1373-'));
  const client = new StdioMcpClient([]);
  try {
    await client.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'mcp-1373-test', version: '1.0.0' },
    });
    client.notify('notifications/initialized');

    const listed = await client.request('tools/list', { tier: 'full' });
    const tools = (listed.result as { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> }; outputSchema: { properties: Record<string, unknown> } }> }).tools;
    const cmpSpec = tools.find(t => t.name === 'compare_picture');
    assert.ok(cmpSpec);
    assert.ok(cmpSpec.inputSchema.properties.segmentationMode);
    assert.ok(cmpSpec.inputSchema.properties.backgroundColor);
    assert.ok(cmpSpec.inputSchema.properties.mask);
    assert.ok(cmpSpec.outputSchema.properties.segmentation);
    assert.ok(cmpSpec.outputSchema.properties.silhouetteFraming);

    const created = await client.callTool('doc_create', { units: 'mm' });
    assert.equal(created.isError, false);
    const added = await client.callTool('feature_add', {
      command: 'box',
      values: { w: 50, d: 50, h: 5, x: 0, y: 0, z: 0 },
    });
    assert.equal(added.isError, false);

    const isInNotch = (x: number, y: number) => x >= 80 && x <= 99 && y >= 0 && y <= 19;
    const toDataUri = (bytes: Uint8Array) => `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`;

    const tightOpaquePath = join(dir, '1-tight-opaque-notched.png');
    const paddedOpaquePath = join(dir, '2-padded-opaque-notched.png');
    const tightAlphaPath = join(dir, '3-tight-alpha-notched.png');
    const paddedAlphaPath = join(dir, '4-padded-alpha-notched.png');
    const fullSquarePath = join(dir, '5-full-square-white-border.png');

    writeFileSync(
      tightOpaquePath,
      encodeRgbaPngMcp(100, 100, (x, y) => (isInNotch(x, y) ? [255, 255, 255, 255] : [35, 44, 60, 255])),
    );
    writeFileSync(
      paddedOpaquePath,
      encodeRgbaPngMcp(104, 104, (x, y) => {
        const ix = x - 2;
        const iy = y - 2;
        if (ix < 0 || ix >= 100 || iy < 0 || iy >= 100 || isInNotch(ix, iy)) return [255, 255, 255, 255];
        return [35, 44, 60, 255];
      }),
    );
    const tightAlphaBytes = encodeRgbaPngMcp(100, 100, (x, y) =>
      isInNotch(x, y) ? [0, 0, 0, 0] : [35, 44, 60, 255],
    );
    writeFileSync(tightAlphaPath, tightAlphaBytes);
    writeFileSync(
      paddedAlphaPath,
      encodeRgbaPngMcp(104, 104, (x, y) => {
        const ix = x - 2;
        const iy = y - 2;
        if (ix < 0 || ix >= 100 || iy < 0 || iy >= 100 || isInNotch(ix, iy)) return [0, 0, 0, 0];
        return [35, 44, 60, 255];
      }),
    );
    writeFileSync(
      fullSquarePath,
      encodeRgbaPngMcp(104, 104, (x, y) => {
        const ix = x - 2;
        const iy = y - 2;
        if (ix < 0 || ix >= 100 || iy < 0 || iy >= 100) return [255, 255, 255, 255];
        return [35, 44, 60, 255];
      }),
    );

    // 1. Tight opaque notched -> refused in BOTH bbox-fit (default) and pixel modes with actionable ambiguity guidance
    for (const alignMode of ['bbox-fit', 'pixel'] as const) {
      const res = await client.callTool('compare_picture', {
        referencePath: tightOpaquePath,
        view: 'top',
        alignMode,
      });
      assert.equal(res.isError, true, `expected refusal for tight opaque notched in ${alignMode}`);
      const refusal = res.structuredContent.refusal as {
        code: string;
        message: string;
        hint?: string;
        details?: { segmentation?: { ambiguityFlags?: string[] } };
      };
      assert.equal(refusal.code, 'AMBIGUOUS_SILHOUETTE');
      assert.ok(refusal.hint && refusal.hint.length > 20);
      assert.ok(refusal.details?.segmentation?.ambiguityFlags?.includes('DARK_PERIMETER_BRIGHT_FOREGROUND'));
      assert.ok(refusal.details?.segmentation?.ambiguityFlags?.includes('TIGHT_CROP_BORDER_CUTOUT'));
    }

    // 2. Padded opaque notched -> 9,600px foreground, ~0.96 IoU in bbox-fit, preserves 9,600px in pixel
    const r2Fit = await client.callTool('compare_picture', { referencePath: paddedOpaquePath, view: 'top', alignMode: 'bbox-fit' });
    assert.equal(r2Fit.isError, false, JSON.stringify(r2Fit.structuredContent));
    assert.equal((r2Fit.structuredContent.reference as { foregroundPixels: number }).foregroundPixels, 9600);
    assert.ok(Math.abs(((r2Fit.structuredContent.metrics as { silhouetteIoU: number }).silhouetteIoU) - 0.960179) < 0.005);
    assert.equal((r2Fit.structuredContent.segmentation as { mode: string }).mode, 'color');
    assert.equal((r2Fit.structuredContent.silhouetteFraming as { notDimensionalProof: boolean }).notDimensionalProof, true);

    const r2PixelDefault = await client.callTool('compare_picture', {
      referencePath: paddedOpaquePath,
      view: 'top',
      alignMode: 'pixel',
    });
    assert.equal(r2PixelDefault.isError, false, JSON.stringify(r2PixelDefault.structuredContent));
    assert.equal((r2PixelDefault.structuredContent.reference as { foregroundPixels: number }).foregroundPixels, 9600);
    assert.ok(((r2PixelDefault.structuredContent.metrics as { silhouetteIoU: number }).silhouetteIoU) > 0.8);

    const r2Pixel = await client.callTool('compare_picture', {
      referencePath: paddedOpaquePath,
      view: 'top',
      alignMode: 'pixel',
      size: 520,
      padding: 10,
    });
    assert.equal(r2Pixel.isError, false, JSON.stringify(r2Pixel.structuredContent));
    assert.equal((r2Pixel.structuredContent.reference as { foregroundPixels: number }).foregroundPixels, 9600);
    const r2PixelIoU = (r2Pixel.structuredContent.metrics as { silhouetteIoU: number }).silhouetteIoU;
    assert.ok(r2PixelIoU > 0.95 && r2PixelIoU < 0.965, `r2PixelIoU=${r2PixelIoU}`);

    // 3. Tight alpha notched -> preserves 9,600px opaque part (NOT EMPTY_SILHOUETTE!) in BOTH bbox-fit & pixel
    const r3Fit = await client.callTool('compare_picture', {
      referenceImage: toDataUri(tightAlphaBytes),
      view: 'top',
      alignMode: 'bbox-fit',
    });
    assert.equal(r3Fit.isError, false, JSON.stringify(r3Fit.structuredContent));
    const r3Ref = r3Fit.structuredContent.reference as {
      foregroundPixels: number;
      preAlignmentMask: Parameters<typeof decodePreAlignmentMask>[0];
    };
    assert.equal(r3Ref.foregroundPixels, 9600);
    assert.ok(Math.abs(((r3Fit.structuredContent.metrics as { silhouetteIoU: number }).silhouetteIoU) - 0.960179) < 0.005);
    const r3Seg = r3Fit.structuredContent.segmentation as {
      mode: string;
      background: { perimeterMajorityOpaque: boolean };
      rawForegroundPixels: number;
      alignedForegroundPixels: number;
    };
    assert.equal(r3Seg.mode, 'alpha');
    assert.equal(r3Seg.background.perimeterMajorityOpaque, true);
    assert.equal(r3Seg.rawForegroundPixels, 9600);
    assert.ok(r3Seg.alignedForegroundPixels > 100_000);
    const decodedR3 = decodePreAlignmentMask(r3Ref.preAlignmentMask);
    assert.equal(decodedR3.length, 10000);
    assert.equal(decodedR3[0], 1);
    assert.equal(decodedR3[99], 0);

    const r3PixelDefault = await client.callTool('compare_picture', {
      referencePath: tightAlphaPath,
      view: 'top',
      alignMode: 'pixel',
    });
    assert.equal(r3PixelDefault.isError, false);
    assert.equal((r3PixelDefault.structuredContent.reference as { foregroundPixels: number }).foregroundPixels, 9600);

    const r3PixelMatched = await client.callTool('compare_picture', {
      referencePath: tightAlphaPath,
      view: 'top',
      alignMode: 'pixel',
      size: 100,
      padding: 0,
    });
    assert.equal(r3PixelMatched.isError, false);
    assert.equal((r3PixelMatched.structuredContent.metrics as { silhouetteIoU: number }).silhouetteIoU, 0.96);

    // 4. Padded alpha notched -> 9,600px foreground, ~0.96 IoU in both modes
    const r4Fit = await client.callTool('compare_picture', { referencePath: paddedAlphaPath, view: 'top', alignMode: 'bbox-fit' });
    assert.equal(r4Fit.isError, false);
    assert.equal((r4Fit.structuredContent.reference as { foregroundPixels: number }).foregroundPixels, 9600);
    assert.ok(Math.abs(((r4Fit.structuredContent.metrics as { silhouetteIoU: number }).silhouetteIoU) - 0.960179) < 0.005);
    assert.equal((r4Fit.structuredContent.segmentation as { background: { perimeterMajorityOpaque: boolean } }).background.perimeterMajorityOpaque, false);

    const r4Pixel = await client.callTool('compare_picture', {
      referencePath: paddedAlphaPath,
      view: 'top',
      alignMode: 'pixel',
      size: 520,
      padding: 10,
    });
    assert.equal(r4Pixel.isError, false);
    assert.equal((r4Pixel.structuredContent.reference as { foregroundPixels: number }).foregroundPixels, 9600);
    const r4PixelIoU = (r4Pixel.structuredContent.metrics as { silhouetteIoU: number }).silhouetteIoU;
    assert.ok(r4PixelIoU > 0.95 && r4PixelIoU < 0.965, `r4PixelIoU=${r4PixelIoU}`);

    // 5. Full square + white border (positive control) -> 10,000px foreground, IoU 1.0
    const r5Fit = await client.callTool('compare_picture', { referencePath: fullSquarePath, view: 'top', alignMode: 'bbox-fit' });
    assert.equal(r5Fit.isError, false);
    assert.equal((r5Fit.structuredContent.reference as { foregroundPixels: number }).foregroundPixels, 10000);
    assert.equal((r5Fit.structuredContent.metrics as { silhouetteIoU: number }).silhouetteIoU, 1);

    const r5PixelDefault = await client.callTool('compare_picture', {
      referencePath: fullSquarePath,
      view: 'top',
      alignMode: 'pixel',
    });
    assert.equal(r5PixelDefault.isError, false);
    assert.equal((r5PixelDefault.structuredContent.reference as { foregroundPixels: number }).foregroundPixels, 10000);

    const r5Pixel = await client.callTool('compare_picture', {
      referencePath: fullSquarePath,
      view: 'top',
      alignMode: 'pixel',
      size: 520,
      padding: 10,
    });
    assert.equal(r5Pixel.isError, false);
    assert.equal((r5Pixel.structuredContent.reference as { foregroundPixels: number }).foregroundPixels, 10000);
    assert.ok(((r5Pixel.structuredContent.metrics as { silhouetteIoU: number }).silhouetteIoU) > 0.99);

    // 6. Explicit alpha & supplied binary mask & backgroundColor overrides via MCP
    const rExplicitAlpha = await client.callTool('compare_picture', {
      referencePath: tightAlphaPath,
      view: 'top',
      segmentationMode: 'alpha',
    });
    assert.equal(rExplicitAlpha.isError, false);
    assert.equal((rExplicitAlpha.structuredContent.reference as { foregroundPixels: number }).foregroundPixels, 9600);
    assert.equal((rExplicitAlpha.structuredContent.segmentation as { method: string }).method, 'explicit-alpha-threshold');
    assert.equal((rExplicitAlpha.structuredContent.segmentation as { overrideApplied: boolean }).overrideApplied, true);

    const flatMask = Array.from({ length: 10000 }, (_, idx) => {
      const x = idx % 100;
      const y = Math.floor(idx / 100);
      return isInNotch(x, y) ? 0 : 1;
    });
    for (const alignMode of ['bbox-fit', 'pixel'] as const) {
      const rFlatMask = await client.callTool('compare_picture', {
        referencePath: tightOpaquePath,
        view: 'top',
        alignMode,
        mask: flatMask,
        ...(alignMode === 'pixel' ? { size: 100, padding: 0 } : {}),
      });
      assert.equal(rFlatMask.isError, false, JSON.stringify(rFlatMask.structuredContent));
      assert.equal((rFlatMask.structuredContent.reference as { foregroundPixels: number }).foregroundPixels, 9600);
      assert.equal((rFlatMask.structuredContent.segmentation as { mode: string }).mode, 'mask');
      assert.equal((rFlatMask.structuredContent.segmentation as { method: string }).method, 'supplied-binary-mask');
      const expectedIoU = alignMode === 'pixel' ? 0.96 : 0.960179;
      assert.ok(Math.abs(((rFlatMask.structuredContent.metrics as { silhouetteIoU: number }).silhouetteIoU) - expectedIoU) < 0.005);
    }

    const rMaskRle = await client.callTool('compare_picture', {
      referencePath: tightOpaquePath,
      view: 'top',
      segmentationMode: 'mask',
      mask: r3Ref.preAlignmentMask,
    });
    assert.equal(rMaskRle.isError, false, JSON.stringify(rMaskRle.structuredContent));
    assert.equal((rMaskRle.structuredContent.reference as { foregroundPixels: number }).foregroundPixels, 9600);
    assert.equal((rMaskRle.structuredContent.segmentation as { mode: string }).mode, 'mask');

    const rExplicitBg = await client.callTool('compare_picture', {
      referencePath: tightOpaquePath,
      view: 'top',
      segmentationMode: 'color',
      backgroundColor: [255, 255, 255],
    });
    assert.equal(rExplicitBg.isError, false);
    assert.equal((rExplicitBg.structuredContent.reference as { foregroundPixels: number }).foregroundPixels, 9600);
    assert.equal((rExplicitBg.structuredContent.segmentation as { method: string }).method, 'explicit-background-color');

    const rBadMask = await client.callTool('compare_picture', {
      referencePath: tightOpaquePath,
      view: 'top',
      mask: [1, 0, 1],
    });
    assert.equal(rBadMask.isError, true);
    assert.equal((rBadMask.structuredContent.refusal as { code: string }).code, 'INVALID_MASK');
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
