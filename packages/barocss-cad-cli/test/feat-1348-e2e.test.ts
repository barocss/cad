import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { starterDoc } from '@barocss/cad-model/engine/doc';
import { encodePngBytes } from '@barocss/cad-model/chat/views';
import { saveBcadDocument, saveBcadDocumentSafe, CliRefusalError } from '../src/index.ts';

const ROOT = resolve(import.meta.dirname, '..');
const BIN = join(ROOT, 'bin/barocss-cad.mjs');

function runCliCmd(args: readonly string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [BIN, ...args], { cwd: ROOT, encoding: 'utf8' });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string };
    return {
      status: e.status ?? 1,
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? '',
    };
  }
}

class LocalMcpClient {
  readonly proc: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();

  constructor(docPath?: string) {
    const args = [BIN, 'mcp', '--structured', ...(docPath ? ['--doc', docPath] : [])];
    this.proc = spawn(process.execPath, args, { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
    const rl = createInterface({ input: this.proc.stdout });
    rl.on('line', line => {
      if (!line.trim()) return;
      const msg = JSON.parse(line) as { id?: number } & Record<string, unknown>;
      if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        entry.resolve(msg);
      }
    });
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; data: Record<string, unknown> }> {
    const res = await this.request('tools/call', { name, arguments: args });
    const result = (res.result ?? {}) as { isError?: boolean; structuredContent?: Record<string, unknown>; content?: { text?: string }[] };
    const data = result.structuredContent ?? JSON.parse(result.content?.[0]?.text ?? '{}');
    return { isError: Boolean(result.isError), data };
  }

  async close(): Promise<void> {
    this.proc.stdin.end();
    await new Promise<void>(resolve => {
      if (this.proc.exitCode !== null) return resolve();
      this.proc.once('exit', () => resolve());
    });
  }
}

test('CLI export-script and replay-script / run reproduce parametric .bcad models end-to-end', () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cli-1348-'));
  try {
    const jsInput = join(dir, 'part.js');
    const bcadOrig = join(dir, 'orig.bcad');
    const jsonExport = join(dir, 'timeline.json');
    const jsExport = join(dir, 'timeline.js');
    const cliExport = join(dir, 'replay.sh');
    const bcadFromJson = join(dir, 'rebuilt-json.bcad');
    const bcadFromJs = join(dir, 'rebuilt-js.bcad');

    writeFileSync(
      jsInput,
      [
        'const base = box({ w: 60, d: 40, h: 15, x: 0, y: 0, z: 0 });',
        'hole(base.top, { d: 8, x: 30, y: 20 });',
      ].join('\n'),
      'utf8',
    );

    const buildRes = runCliCmd(['run', jsInput, '-o', bcadOrig, '--check']);
    assert.equal(buildRes.status, 0, buildRes.stdout + buildRes.stderr);

    // Export JSON, JS, CLI script formats cleanly
    const expJson = runCliCmd(['export-script', bcadOrig, '--format', 'json', '--out', jsonExport]);
    assert.equal(expJson.status, 0, expJson.stdout + expJson.stderr);
    const expJsonMeta = JSON.parse(expJson.stdout);
    assert.equal(expJsonMeta.ok, true);
    assert.equal(expJsonMeta.format, 'json');

    const expJs = runCliCmd(['export-script', bcadOrig, '--format', 'js', '--out', jsExport]);
    assert.equal(expJs.status, 0, expJs.stdout + expJs.stderr);

    const expCli = runCliCmd(['export-script', bcadOrig, '--format', 'cli', '--out', cliExport]);
    assert.equal(expCli.status, 0, expCli.stdout + expCli.stderr);
    const cliText = readFileSync(cliExport, 'utf8');
    assert.match(cliText, /barocss-cad run - -o "\$OUT_DOC"/);

    // Replay both JSON timeline & exported JS via `replay-script` and `run`
    const repJson = runCliCmd(['replay-script', jsonExport, '-o', bcadFromJson, '--check']);
    assert.equal(repJson.status, 0, repJson.stdout + repJson.stderr);
    const repJs = runCliCmd(['run', jsExport, '-o', bcadFromJs, '--check']);
    assert.equal(repJs.status, 0, repJs.stdout + repJs.stderr);

    // Verify snapshot volume & bounding boxes match the original identically
    const snapOrig = JSON.parse(runCliCmd(['export-snapshot', bcadOrig]).stdout);
    const snapJson = JSON.parse(runCliCmd(['export-snapshot', bcadFromJson]).stdout);
    const snapJs = JSON.parse(runCliCmd(['export-snapshot', bcadFromJs]).stdout);
    assert.equal(snapOrig.bodies.length, 1);
    assert.ok(snapOrig.bodies[0].volumeMm3 > 0);
    assert.ok(Math.abs(snapOrig.bodies[0].volumeMm3 - snapJson.bodies[0].volumeMm3) < 1e-4);
    assert.ok(Math.abs(snapOrig.bodies[0].volumeMm3 - snapJs.bodies[0].volumeMm3) < 1e-4);
    assert.deepEqual(snapJson.bodies[0].bboxMm, snapOrig.bodies[0].bboxMm);
    assert.deepEqual(snapJs.bodies[0].bboxMm, snapOrig.bodies[0].bboxMm);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Safe Save refusal prevents overwriting existing .bcad on disk when document fails round-trip validation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-safesave-'));
  try {
    const filePath = join(dir, 'model.bcad');
    const valid = starterDoc();
    const first = await saveBcadDocumentSafe(filePath, valid);
    assert.equal(first.safeSave.ok, true);
    assert.equal(first.safeSave.format, 'json');
    const originalDiskBytes = readFileSync(filePath);

    // Corrupt document (NaN parameter / invalid node) must refuse BEFORE touching disk
    const corrupt = {
      ...valid,
      nodes: [...valid.nodes, { kind: 'corrupted-feature-kind', x: 1 } as never],
    };

    assert.throws(
      () => saveBcadDocument(filePath, corrupt),
      err => {
        assert.ok(err instanceof CliRefusalError);
        assert.equal(err.refusal.code, 'SAFE_SAVE_FAILED');
        assert.equal(err.refusal.details?.stage, 'doc-roundtrip');
        return true;
      },
    );
    await assert.rejects(
      () => saveBcadDocumentSafe(filePath, corrupt),
      err => err instanceof CliRefusalError && err.refusal.code === 'SAFE_SAVE_FAILED',
    );

    // Verify existing file on disk is completely intact byte-for-byte
    assert.deepEqual(readFileSync(filePath), originalDiskBytes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP stdio E2E covers compare_picture, export_script, replay_script, and Safe Save doc_save', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-mcp-1348-'));
  const modelPath = join(dir, 'part.bcad');
  const replayedPath = join(dir, 'replayed.bcad');
  const refPngPath = join(dir, 'ref-front.png');
  const diffPngPath = join(dir, 'diff-out.png');
  const scriptOutPath = join(dir, 'timeline.json');

  const client = new LocalMcpClient();
  try {
    const init = await client.request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } });
    assert.ok(init.result);

    const listed = await client.request('tools/list', { tier: 'full' });
    const tools = (listed.result as { tools: { name: string }[] }).tools;
    const names = new Set(tools.map(t => t.name));
    assert.ok(names.has('compare_picture'));
    assert.ok(names.has('export_script'));
    assert.ok(names.has('replay_script'));

    // 1. Create model + feature + save with Safe Save report
    const created = await client.callTool('doc_create', { path: modelPath });
    assert.equal(created.isError, false);
    const added = await client.callTool('feature_add', {
      command: 'box',
      values: { w: 50, d: 30, h: 20, x: 0, y: 0, z: 0 },
    });
    assert.equal(added.isError, false);
    const saved = await client.callTool('doc_save', { path: modelPath });
    assert.equal(saved.isError, false);
    assert.equal((saved.data.safeSave as { ok?: boolean })?.ok, true);

    // 2. Capture crisp reference PNG silhouette via render_preview (labels: none) or compare_picture workflow:
    // Use solid rectangular silhouette PNG generated in test (matching 50x20 front aspect ratio = 2.5)
    const refW = 250;
    const refH = 140;
    const rgba = new Uint8ClampedArray(refW * refH * 4).fill(255);
    // Painted 200x80 dark rectangle in center -> 2.5 aspect matching front projection of 50x30x20 box!
    for (let y = 30; y < 110; y++) {
      for (let x = 25; x < 225; x++) {
        const idx = (y * refW + x) * 4;
        rgba[idx] = 60;
        rgba[idx + 1] = 65;
        rgba[idx + 2] = 75;
      }
    }
    const refBytes = await encodePngBytes(rgba, refW, refH);
    writeFileSync(refPngPath, refBytes);

    // Compare via referencePath -> should show very high IoU (~0.99+) against front view!
    const cmpPath = await client.callTool('compare_picture', {
      referencePath: refPngPath,
      view: 'front',
      diffOut: diffPngPath,
      includeDiffImage: true,
    });
    assert.equal(cmpPath.isError, false, JSON.stringify(cmpPath));
    const m1 = cmpPath.data.metrics as Record<string, number>;
    assert.ok(m1.silhouetteIoU > 0.96, `expected >0.96 IoU for 50x20 front vs 2.5 rect, got ${m1.silhouetteIoU}`);
    assert.ok(m1.edgeChamferDistancePx < 1.5);
    assert.ok(cmpPath.data.diffImage && cmpPath.data.diffOut);
    assert.ok(readFileSync(diffPngPath).subarray(0, 4).equals(Buffer.from([137, 80, 78, 71])));

    // Compare via base64 data URI referenceImage against top view (different 50/30 aspect = 1.667) -> lower IoU
    const cmpBase64 = await client.callTool('compare_picture', {
      referenceImage: `data:image/png;base64,${Buffer.from(refBytes).toString('base64')}`,
      view: 'top',
    });
    assert.equal(cmpBase64.isError, false);
    const m2 = cmpBase64.data.metrics as Record<string, number>;
    assert.ok(m2.silhouetteIoU < m1.silhouetteIoU);
    assert.ok(m2.edgeHausdorffDistancePx > m1.edgeHausdorffDistancePx);

    // Refusal cases on compare_picture
    const cmpMissing = await client.callTool('compare_picture', { view: 'front' });
    assert.equal(cmpMissing.isError, true);
    assert.equal((cmpMissing.data.refusal as { code: string }).code, 'NO_REFERENCE');

    const cmpBadBytes = await client.callTool('compare_picture', {
      referenceImage: Buffer.from('not-a-valid-image').toString('base64'),
      view: 'front',
    });
    assert.equal(cmpBadBytes.isError, true);
    assert.equal((cmpBadBytes.data.refusal as { code: string }).code, 'IMAGE_DECODE_FAILED');

    // 3. Export script -> Replay dryRun -> Replay & Save
    const exp = await client.callTool('export_script', { format: 'json', out: scriptOutPath, includeInline: true });
    assert.equal(exp.isError, false);
    assert.equal(exp.data.format, 'json');
    assert.ok(typeof exp.data.text === 'string' && exp.data.text.includes('barocss-cad-timeline-script'));

    const dry = await client.callTool('replay_script', { path: scriptOutPath, dryRun: true });
    assert.equal(dry.isError, false);
    assert.equal(dry.data.dryRun, true);
    assert.equal(dry.data.featureCount, 2);

    const applied = await client.callTool('replay_script', { source: exp.data.script, savePath: replayedPath });
    assert.equal(applied.isError, false);
    assert.equal(applied.data.savedPath, replayedPath);
    assert.equal(applied.data.digest, created.data ? (saved.data.digest as string) : '');
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
