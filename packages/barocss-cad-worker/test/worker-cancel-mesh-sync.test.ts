import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { BarocssError, CadOperationAbortError, isAbortError } from '@barocss/cad';
import { emptyDoc, prefixDoc, withNode, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, type EvalResult } from '@barocss/cad-model/engine/evaluate';
import { MeshSender, type WireResult } from '@barocss/cad-model/engine/meshWire';
import { EngineClient, type CadOperationProgress } from '../src/index';

function isCadAbort(err: unknown, pattern: RegExp): boolean {
  return isAbortError(err)
    && err instanceof BarocssError
    && err instanceof CadOperationAbortError
    && err.name === 'AbortError'
    && err.code === 'ABORT_ERR'
    && pattern.test(err.message);
}

interface ObservedWorkerReply {
  readonly id: number;
  readonly cancelled?: boolean;
  readonly ok?: boolean;
  readonly revision?: number;
  readonly bodies?: number;
  readonly hasMesh?: boolean;
  readonly hasMeshToken?: boolean;
  readonly hasMeshRef?: boolean;
  readonly error?: unknown;
}

function resolveWorkerEntry(): string {
  const candidates = [
    resolve(process.cwd(), 'src/engine.worker.ts'),
    resolve(process.cwd(), 'packages/barocss-cad-worker/src/engine.worker.ts'),
  ];
  const hit = candidates.find(candidate => existsSync(candidate));
  assert.ok(hit, `Unable to locate src/engine.worker.ts from ${process.cwd()}`);
  return hit;
}

function singleBoxDoc(): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 8 });
  return prefixDoc(doc, doc.nodes.length);
}

function disjointBoxesDoc(count: number): StudioDoc {
  let doc = emptyDoc();
  for (let i = 0; i < count; i++) {
    const sketchIdx = doc.nodes.length;
    doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [60 * i, 0], max: [60 * i + 12, 10] });
    doc = withNode(doc, { kind: 'extrude', sketch: sketchIdx, height: 8 });
  }
  return prefixDoc(doc, doc.nodes.length);
}

function summarizeWireBody(reply: { id: number; cancelled?: boolean; result?: WireResult; error?: unknown }): ObservedWorkerReply {
  if (reply.cancelled) return { id: reply.id, cancelled: true, error: reply.error };
  const result = reply.result!;
  if (!result.ok) return { id: reply.id, ok: false, revision: result.revision, error: result.error };
  const first = result.bodies[0];
  return {
    id: reply.id,
    ok: true,
    revision: result.revision,
    bodies: result.bodies.length,
    hasMesh: first ? 'mesh' in first : false,
    hasMeshToken: first ? 'meshToken' in first : false,
    hasMeshRef: first ? 'meshRef' in first : false,
  };
}

function assertCompleteBoxes(result: EvalResult | null, expectedRevision: number, expectedCount: number): void {
  assert.ok(result, 'expected non-null evaluation result');
  assert.equal(result.ok, true, result.ok ? '' : `expected ok result, got ${result.error.title}: ${result.error.detail}`);
  assert.equal(result.revision, expectedRevision);
  assert.equal(result.bodies.length, expectedCount);
  for (const [idx, body] of result.bodies.entries()) {
    assert.equal('meshRef' in body, false, `body ${idx} must not leave unresolved meshRef`);
    assert.equal('meshToken' in body, false, `body ${idx} must be unpacked from wire token`);
    assert.ok(body.mesh, `body ${idx} must hold DisplayMesh`);
    assert.ok(body.mesh.positions.length > 0, `body ${idx} positions must be non-empty`);
    assert.ok(body.mesh.indices.length > 0, `body ${idx} indices must be non-empty`);
  }
}

async function createRealWorkerHarness(t: test.TestContext): Promise<{
  createClient(): {
    client: EngineClient;
    replies: ObservedWorkerReply[];
    terminated(): number;
  };
}> {
  const dir = await mkdtemp(join(tmpdir(), 'cad-worker-1255-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const workerBundle = join(dir, 'engine.worker.mjs');
  const adapterFile = join(dir, 'adapter.mjs');
  const { build } = createRequire(resolve(process.cwd(), 'package.json'))('esbuild') as typeof import('esbuild');

  await build({
    entryPoints: [resolveWorkerEntry()],
    outfile: workerBundle,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    logLevel: 'warning',
  });

  await writeFile(
    adapterFile,
    `import { parentPort } from 'node:worker_threads';
globalThis.self = { postMessage: (data, transfer) => parentPort.postMessage(data, transfer) };
await import('./engine.worker.mjs');
parentPort.on('message', data => self.onmessage({ data }));
`,
  );

  return {
    createClient() {
      const replies: ObservedWorkerReply[] = [];
      let terminateCount = 0;
      const client = new EngineClient({
        createWorker: () => {
          const worker = new Worker(adapterFile);
          const adapter = {
            onmessage: null as ((event: MessageEvent) => void) | null,
            onerror: null as ((event: ErrorEvent) => void) | null,
            onmessageerror: null as (() => void) | null,
            postMessage(message: unknown, transfer?: Transferable[]) {
              worker.postMessage(message, transfer as never);
            },
            terminate() {
              terminateCount++;
              return worker.terminate();
            },
          };
          worker.on('message', data => {
            if (data && typeof data === 'object' && ('result' in data || 'cancelled' in data)) {
              replies.push(summarizeWireBody(data));
            }
            adapter.onmessage?.({ data } as MessageEvent);
          });
          worker.on('error', err => {
            adapter.onerror?.({ message: err.message, preventDefault() {} } as ErrorEvent);
          });
          return adapter as unknown as Worker;
        },
      });
      t.after(() => client.dispose());
      return { client, replies, terminated: () => terminateCount };
    },
  };
}

test('separate worker thread: mid-flight progress abort stops worker computation and preserves mesh tokens for next rebuild (uncanceled vs pre-aborted vs mid-flight)', { timeout: 30000 }, async t => {
  const harness = await createRealWorkerHarness(t);
  const doc1 = singleBoxDoc();
  const doc32 = disjointBoxesDoc(32);

  // 1) Uncanceled baseline: rev 1 -> rev 2 (32 boxes) -> rev 3 (meshRef reuse).
  {
    const { client, replies, terminated } = harness.createClient();
    const r1 = await client.evaluate(doc1, 1);
    assertCompleteBoxes(r1, 1, 1);

    const progress: CadOperationProgress[] = [];
    const r2 = await client.evaluate(doc32, 2, undefined, { onProgress: p => progress.push(p) });
    assertCompleteBoxes(r2, 2, 32);
    assert.ok(progress.some(p => p.stage === 'sketch' && p.completed === 0 && p.total === 64));

    const r3 = await client.evaluate(doc32, 3);
    assertCompleteBoxes(r3, 3, 32);
    assert.equal(terminated(), 0);
    assert.deepEqual(replies.map(r => [r.id, r.ok, r.hasMeshToken, r.hasMeshRef]), [
      [1, true, true, false],
      [2, true, true, false],
      [3, true, false, true],
    ]);
  }

  // 2) Pre-aborted case: rev 2 rejected before posting; rev 3 succeeds with 32 boxes.
  {
    const { client, replies, terminated } = harness.createClient();
    const r1 = await client.evaluate(doc1, 1);
    assertCompleteBoxes(r1, 1, 1);

    const preAborted = new AbortController();
    preAborted.abort('pre-aborted');
    await assert.rejects(
      client.evaluate(doc32, 2, undefined, { signal: preAborted.signal }),
      err => isCadAbort(err, /pre-aborted/),
    );

    const r3 = await client.evaluate(doc32, 3);
    assertCompleteBoxes(r3, 3, 32);
    assert.equal(terminated(), 0);
    assert.equal(replies.length, 2, 'pre-aborted request must never reach worker');
    assert.deepEqual(replies.map(r => [r.id, r.ok, r.hasMeshToken]), [
      [1, true, true],
      [2, true, true],
    ]);
  }

  // 3) Mid-flight abort on first real progress callback (`sketch`, 0 of 64):
  //    worker cancels rev 2 without publishing a 32-body result, and rev 3 + rev 4 succeed without restart.
  {
    const { client, replies, terminated } = harness.createClient();
    const r1 = await client.evaluate(doc1, 1);
    assertCompleteBoxes(r1, 1, 1);

    const ac = new AbortController();
    const seenProgress: CadOperationProgress[] = [];
    await assert.rejects(
      client.evaluate(doc32, 2, undefined, {
        signal: ac.signal,
        onProgress: progress => {
          seenProgress.push(progress);
          if (seenProgress.length === 1) ac.abort('stop rev 2');
        },
      }),
      err => isCadAbort(err, /stop rev 2/),
    );

    assert.equal(seenProgress.length, 1, 'no progress should be delivered to caller after abort');
    assert.equal(seenProgress[0].stage, 'sketch');
    assert.equal(seenProgress[0].completed, 0);
    assert.equal(seenProgress[0].total, 64);

    // Immediately submit rev 3 on the same EngineClient without restarting the worker.
    const r3 = await client.evaluate(doc32, 3);
    assertCompleteBoxes(r3, 3, 32);

    // Subsequent rebuild reuses meshes via meshRef cleanly.
    const r4 = await client.evaluate(doc32, 4);
    assertCompleteBoxes(r4, 4, 32);
    assert.equal(terminated(), 0, 'cancellation must not require restarting the worker');

    const rev2Replies = replies.filter(r => r.id === 2);
    assert.equal(rev2Replies.length, 1);
    assert.equal(rev2Replies[0].cancelled, true, 'worker must retire rev 2 as cancelled instead of publishing a 32-body result');
    assert.equal(rev2Replies[0].ok, undefined);

    const rev3Reply = replies.find(r => r.id === 3)!;
    assert.equal(rev3Reply.ok, true);
    assert.equal(rev3Reply.bodies, 32);
    assert.equal(rev3Reply.hasMeshToken, true);

    const rev4Reply = replies.find(r => r.id === 4)!;
    assert.equal(rev4Reply.ok, true);
    assert.equal(rev4Reply.bodies, 32);
    assert.equal(rev4Reply.hasMeshRef, true, 'rev 4 must cleanly resolve meshRef tokens');
  }
});

test('separate worker thread: preview, part slots, and queued cancels keep WireDoc and MeshWire in sync', { timeout: 30000 }, async t => {
  const harness = await createRealWorkerHarness(t);
  const { client, replies, terminated } = harness.createClient();
  const doc1 = singleBoxDoc();
  const doc32 = disjointBoxesDoc(32);

  // Preview slot mid-flight cancel + rebuild.
  assertCompleteBoxes(await client.preview(doc1, 1), 1, 1);
  const previewAc = new AbortController();
  await assert.rejects(
    client.preview(doc32, 2, undefined, undefined, {
      signal: previewAc.signal,
      onProgress: () => previewAc.abort('cancel preview'),
    }),
    err => isCadAbort(err, /cancel preview/),
  );
  assertCompleteBoxes(await client.preview(doc32, 3), 3, 32);
  assertCompleteBoxes(await client.preview(doc32, 4), 4, 32);

  // Part slot mid-flight cancel + rebuild.
  assertCompleteBoxes(await client.part(doc1, 5, 'read'), 5, 1);
  const partAc = new AbortController();
  await assert.rejects(
    client.part(doc32, 6, 'read', undefined, {
      signal: partAc.signal,
      onProgress: () => partAc.abort('cancel part'),
    }),
    err => isCadAbort(err, /cancel part/),
  );
  assertCompleteBoxes(await client.part(doc32, 7, 'read'), 7, 32);

  // Queued cancel: abort rev 8 mid-flight AND abort a queued rev 9 before rev 8 finishes, then rebuild rev 10.
  assertCompleteBoxes(await client.evaluate(doc1, 1), 1, 1);
  const ac8 = new AbortController();
  const ac9 = new AbortController();
  let p9!: Promise<EvalResult | null>;
  await assert.rejects(
    client.evaluate(doc32, 8, undefined, {
      signal: ac8.signal,
      onProgress: () => {
        if (!p9) {
          p9 = client.evaluate(doc32, 9, undefined, { signal: ac9.signal });
          ac9.abort('cancel queued rev 9');
        }
        ac8.abort('cancel active rev 8');
      },
    }),
    err => isCadAbort(err, /cancel active rev 8/),
  );
  await assert.rejects(p9, err => isCadAbort(err, /cancel queued rev 9/));

  assertCompleteBoxes(await client.evaluate(doc32, 10), 10, 32);
  assertCompleteBoxes(await client.evaluate(doc32, 11), 11, 32);
  assert.equal(terminated(), 0);
  assert.ok(replies.some(r => r.cancelled === true));
});

test('EngineClient unpacks late result from a pre-cancel race without poisoning MeshReceiver for the next rebuild', async () => {
  const doc1 = singleBoxDoc();
  const doc32 = disjointBoxesDoc(32);
  const sender = new MeshSender();
  const eval1 = evaluateDoc(doc1, 1);
  const eval2 = evaluateDoc(doc32, 2);
  assert.ok(eval1.ok && eval2.ok);
  // Share the exact DisplayMesh identities across rev 2 and rev 3 (as `shareMeshes(true)` does in the worker)
  // so `sender.pack('evaluate', eval3)` emits `meshRef` referencing rev 2's tokens.
  const eval3: EvalResult = { ...eval2, revision: 3 };
  let rev3HadMeshRef = false;

  let fakeWorker!: {
    onmessage: ((event: MessageEvent) => void) | null;
    onerror: ((event: ErrorEvent) => void) | null;
    onmessageerror: (() => void) | null;
    postMessage(msg: { type: string; id: number }): void;
    terminate(): void;
  };
  const posted: { type: string; id: number }[] = [];
  const client = new EngineClient({
    createWorker: () => {
      fakeWorker = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage(msg) {
          posted.push(msg);
          if (msg.type === 'evaluate' && msg.id === 1) {
            queueMicrotask(() => fakeWorker.onmessage?.({ data: { id: 1, result: sender.pack('evaluate', eval1).result } } as MessageEvent));
          } else if (msg.type === 'evaluate' && msg.id === 2) {
            queueMicrotask(() => {
              fakeWorker.onmessage?.({ data: { id: 2, progress: { stage: 'sketch', completed: 0, total: 64, fraction: 0 } } } as MessageEvent);
              // Simulate the worker having already packed & posted rev 2 before `{ type: 'cancel', id: 2 }` arrives.
              fakeWorker.onmessage?.({ data: { id: 2, result: sender.pack('evaluate', eval2).result } } as MessageEvent);
            });
          } else if (msg.type === 'evaluate' && msg.id === 3) {
            const packed3 = sender.pack('evaluate', eval3);
            rev3HadMeshRef = packed3.result.ok && packed3.result.bodies.every(b => 'meshRef' in b);
            queueMicrotask(() => fakeWorker.onmessage?.({ data: { id: 3, result: packed3.result } } as MessageEvent));
          }
        },
        terminate() {},
      };
      return fakeWorker as unknown as Worker;
    },
  });

  try {
    assertCompleteBoxes(await client.evaluate(doc1, 1), 1, 1);

    const ac = new AbortController();
    await assert.rejects(
      client.evaluate(doc32, 2, undefined, {
        signal: ac.signal,
        onProgress: () => ac.abort('race cancel'),
      }),
      err => isCadAbort(err, /race cancel/),
    );

    // Wait a tick so the late packed rev 2 message arrives before/alongside rev 3, in worker order.
    const r3 = await client.evaluate(doc32, 3);
    assertCompleteBoxes(r3, 3, 32);
    assert.equal(rev3HadMeshRef, true, 'rev 3 must exercise meshRef resolution against rev 2');
    assert.ok(posted.some(m => m.type === 'cancel' && m.id === 2));
  } finally {
    client.dispose();
  }
});
