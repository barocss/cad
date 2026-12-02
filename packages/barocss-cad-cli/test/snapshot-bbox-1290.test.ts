import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { withNode } from '@barocss/cad-model/doc/graph';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import { buildDocSnapshot } from '../src/index.ts';

const binPath = resolve(import.meta.dirname, '../bin/barocss-cad.mjs');

class McpTestClient {
  private readonly proc: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (err: Error) => void }>();
  private readonly stderrChunks: string[] = [];

  constructor() {
    this.proc = spawn(process.execPath, [binPath, 'mcp', '--structured'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const rl = createInterface({ input: this.proc.stdout });
    rl.on('line', line => {
      if (!line.trim()) return;
      let msg: { id?: number; error?: { message?: string }; result?: unknown };
      try {
        msg = JSON.parse(line);
      } catch (err) {
        for (const p of this.pending.values()) p.reject(new Error(`Invalid JSON from MCP: ${line} (${String(err)})`));
        this.pending.clear();
        return;
      }
      if (typeof msg.id === 'number') {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
          else entry.resolve(msg.result);
        }
      }
    });
    this.proc.stderr.on('data', chunk => this.stderrChunks.push(String(chunk)));
    this.proc.on('exit', code => {
      if (this.pending.size > 0) {
        const err = new Error(`MCP exited prematurely (${code}): ${this.stderrChunks.join('')}`);
        for (const p of this.pending.values()) p.reject(err);
        this.pending.clear();
      }
    });
  }

  request(method: string, params?: Record<string, unknown>): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })}\n`);
    });
  }

  async callTool<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const res = await this.request('tools/call', { name, arguments: args }) as {
      structuredContent?: T;
      content?: Array<{ text?: string }>;
      isError?: boolean;
    };
    if (res.structuredContent !== undefined) return res.structuredContent;
    const text = res.content?.[0]?.text ?? '{}';
    return JSON.parse(text) as T;
  }

  async close(): Promise<void> {
    this.proc.stdin.end();
    await new Promise<void>(done => {
      this.proc.once('exit', () => done());
      setTimeout(() => {
        this.proc.kill('SIGTERM');
        done();
      }, 1000).unref();
    });
  }
}

const PATCH_1290_FEATURE = {
  kind: 'surface-patch',
  version: 1,
  curves: [
    {
      kind: 'curve',
      id: 'a',
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[0, 0, 0], [10, 15, 0], [20, 0, 0]],
      weights: [1, 1, 1],
    },
    {
      kind: 'curve',
      id: 'b',
      degree: 1,
      knots: [0, 0, 1, 1],
      controlPoints: [[20, 0, 0], [0, 0, 0]],
      weights: [1, 1],
    },
  ],
};

test('#1290: live MCP export_snapshot and fresh CLI export-snapshot enclose exact quadratic Bezier apex at y=7.5', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-1290-'));
  const filePath = join(dir, 'part.bcad');
  const client = new McpTestClient();
  try {
    await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'snapshot-bbox-1290-test', version: '1.0.0' },
    });

    const created = await client.callTool<{ ok: boolean }>('doc_create', { units: 'mm' });
    assert.equal(created.ok, true);

    const added = await client.callTool<{ ok: boolean; featureCount: number }>('feature_add', {
      feature: PATCH_1290_FEATURE,
    });
    assert.equal(added.ok, true);
    assert.equal(added.featureCount, 1);

    const mcpSnapshot = await client.callTool<{
      ok: boolean;
      totals: { bodyCount: number; bboxMm: { min: number[]; max: number[] } | null };
      bodies: Array<{ bboxMm: { min: number[]; max: number[] } }>;
    }>('export_snapshot', {});
    assert.equal(mcpSnapshot.ok, true);
    assert.equal(mcpSnapshot.bodies.length, 1);
    assert.deepEqual(mcpSnapshot.bodies[0].bboxMm.min, [0, 0, 0]);
    assert.deepEqual(mcpSnapshot.bodies[0].bboxMm.max, [20, 7.5, 0]);
    assert.notEqual(mcpSnapshot.bodies[0].bboxMm.max[1], 7.438017);
    assert.deepEqual(mcpSnapshot.totals.bboxMm, { min: [0, 0, 0], max: [20, 7.5, 0] });

    const saved = await client.callTool<{ ok: boolean }>('doc_save', { path: filePath });
    assert.equal(saved.ok, true);

    const cliRaw = execFileSync(process.execPath, [binPath, 'export-snapshot', filePath], { encoding: 'utf8' });
    const cliSnapshot = JSON.parse(cliRaw) as {
      ok: boolean;
      totals: { bodyCount: number; bboxMm: { min: number[]; max: number[] } | null };
      bodies: Array<{ bboxMm: { min: number[]; max: number[] } }>;
    };
    assert.equal(cliSnapshot.ok, true);
    assert.equal(cliSnapshot.bodies.length, 1);
    assert.deepEqual(cliSnapshot.bodies[0].bboxMm.min, [0, 0, 0]);
    assert.deepEqual(cliSnapshot.bodies[0].bboxMm.max, [20, 7.5, 0]);
    assert.deepEqual(cliSnapshot.totals.bboxMm, { min: [0, 0, 0], max: [20, 7.5, 0] });
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('snapshot bboxMm keeps rectangular patch exact and encloses cubic Bezier and circular arc patches', () => {
  const rectDoc = withNode(emptyDoc(), {
    kind: 'surface-patch',
    version: 1,
    curves: [
      { kind: 'curve', id: 'e0', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [30, 0, 0]], weights: [1, 1] },
      { kind: 'curve', id: 'e1', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[30, 0, 0], [30, 20, 0]], weights: [1, 1] },
      { kind: 'curve', id: 'e2', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[30, 20, 0], [0, 20, 0]], weights: [1, 1] },
      { kind: 'curve', id: 'e3', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 20, 0], [0, 0, 0]], weights: [1, 1] },
    ],
  });
  const rectSnap = buildDocSnapshot(rectDoc);
  assert.equal(rectSnap.ok, true);
  assert.deepEqual(rectSnap.bodies[0].bboxMm, { min: [0, 0, 0], max: [30, 20, 0] });

  // Cubic planar patch with exact symmetric peak y(0.5) = 9 (strictly below CP y=12).
  const cubicDoc = withNode(emptyDoc(), {
    kind: 'surface-patch',
    version: 1,
    curves: [
      { kind: 'curve', id: 'c0', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[0, 0, 0], [5, 12, 0], [15, 12, 0], [20, 0, 0]], weights: [1, 1, 1, 1] },
      { kind: 'curve', id: 'c1', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[20, 0, 0], [0, 0, 0]], weights: [1, 1] },
    ],
  });
  const cubicSnap = buildDocSnapshot(cubicDoc);
  assert.equal(cubicSnap.ok, true);
  assert.deepEqual(cubicSnap.bodies[0].bboxMm, { min: [0, 0, 0], max: [20, 9, 0] });

  // Circular arc chordal cap (45deg..135deg, r=10 centered at [10,0,0]) with exact apex [10, 10, 0].
  const h = 5 * Math.SQRT2;
  const arcDoc = withNode(emptyDoc(), {
    kind: 'surface-patch',
    version: 1,
    curves: [
      {
        kind: 'curve',
        id: 'arc',
        degree: 2,
        knots: [0, 0, 0, 1, 1, 1],
        controlPoints: [[10 + h, h, 0], [10, 10 * Math.SQRT2, 0], [10 - h, h, 0]],
        weights: [1, Math.SQRT1_2, 1],
      },
      { kind: 'curve', id: 'chord', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[10 - h, h, 0], [10 + h, h, 0]], weights: [1, 1] },
    ],
  });
  const arcSnap = buildDocSnapshot(arcDoc);
  assert.equal(arcSnap.ok, true);
  assert.equal(arcSnap.bodies[0].bboxMm.max[1], 10);
});

test('snapshot bboxMm keeps solid box, cylinder, and revolve solids exact', async () => {
  const client = new McpTestClient();
  try {
    await client.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'solid-controls-test', version: '1.0.0' },
    });

    await client.callTool('doc_create', { units: 'mm' });
    await client.callTool('feature_add', { command: 'box', values: { w: 30, d: 20, h: 10, x: 0, y: 0, z: 0 } });
    const boxSnap = await client.callTool<{
      ok: boolean;
      bodies: Array<{ bboxMm: { min: number[]; max: number[] } }>;
    }>('export_snapshot', {});
    assert.equal(boxSnap.ok, true);
    assert.deepEqual(boxSnap.bodies[0].bboxMm, { min: [0, 0, 0], max: [30, 20, 10] });

    await client.callTool('doc_create', { units: 'mm' });
    await client.callTool('feature_add', { command: 'cylinder', values: { r: 10, h: 20, x: 0, y: 0, z: 0 } });
    const cylSnap = await client.callTool<{
      ok: boolean;
      bodies: Array<{ bboxMm: { min: number[]; max: number[] } }>;
    }>('export_snapshot', {});
    assert.equal(cylSnap.ok, true);
    assert.deepEqual(cylSnap.bodies[0].bboxMm, { min: [-10, -10, 0], max: [10, 10, 20] });

    // Revolved torus (major radius 20, minor radius 5 around Y axis, 360 deg): exact extrema [-25,-5,-25]..[25,5,25].
    const torusSketch = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [20, 0], radius: 5 });
    const torusDoc = withNode(torusSketch, { kind: 'revolve', sketch: 0, axis: 'y', angle: 360 });
    const torusSnap = buildDocSnapshot(torusDoc);
    assert.equal(torusSnap.ok, true);
    assert.deepEqual(torusSnap.bodies[0].bboxMm, { min: [-25, -5, -25], max: [25, 5, 25] });
  } finally {
    await client.close();
  }
});
