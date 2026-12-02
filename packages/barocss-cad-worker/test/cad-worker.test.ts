import test from 'node:test';
import assert from 'node:assert/strict';
import { starterDoc } from '@barocss/cad-model/engine/doc';
import { BarocssError, CadOperationAbortError, isAbortError } from '@barocss/cad';
import {
  EngineClient,
  Lanes,
  createAnalysisWorkerRouter,
  createDefaultEnginePort,
  createSyncEnginePort,
  stepMetadata,
  receiveStepMetadata,
  type CadOperationProgress,
} from '../src/index';

test('Lanes marks superseded requests stale and preserves independent lanes', async () => {
  const lanes = new Lanes();
  let resolveFirst!: (value: string) => void;
  const first = lanes.run('preview', { revision: 1, source: 'a' }, () => new Promise<string>(r => { resolveFirst = r; }));
  const second = lanes.run('preview', { revision: 2, source: 'b' }, async () => 'second');
  const other = lanes.run('section', { revision: 1, source: 's' }, async () => 'section-ok');

  resolveFirst('first');
  const [r1, r2, r3] = await Promise.all([first, second, other]);
  assert.equal(r1.stale, true);
  assert.equal(r2.stale, false);
  if (!r2.stale) assert.equal(r2.result, 'second');
  assert.equal(r3.stale, false);
  if (!r3.stale) assert.equal(r3.result, 'section-ok');
});

test('createAnalysisWorkerRouter queues early messages until lane module boots', async () => {
  const received: unknown[] = [];
  const scope: { name: string; onmessage: ((event: MessageEvent) => void) | null } = {
    name: 'test-lane',
    onmessage: null,
  };
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });

  const router = createAnalysisWorkerRouter({
    'test-lane': async () => {
      await gate;
      return {
        handleMessage(event: MessageEvent) {
          received.push(event.data);
        },
      };
    },
  }, scope);

  scope.onmessage?.({ data: 'early-1' } as MessageEvent);
  scope.onmessage?.({ data: 'early-2' } as MessageEvent);
  assert.deepEqual(received, []);

  release();
  await router.ready;
  assert.deepEqual(received, ['early-1', 'early-2']);

  scope.onmessage?.({ data: 'after-boot' } as MessageEvent);
  assert.deepEqual(received, ['early-1', 'early-2', 'after-boot']);
});

test('createSyncEnginePort & createDefaultEnginePort evaluate StudioDoc and drop stale evaluations', async () => {
  const port = createDefaultEnginePort();
  const doc = starterDoc();
  const res = await port.evaluate(doc, 1);
  assert.ok(res && res.ok, 'default port should evaluate starterDoc cleanly');
  assert.equal(res.revision, 1);
  assert.ok(res.bodies.length >= 1);

  const syncPort = createSyncEnginePort();
  const p1 = syncPort.evaluate(doc, 1);
  const p2 = syncPort.evaluate(doc, 2);
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, null, 'superseded evaluation returns null');
  assert.ok(r2 && r2.ok && r2.revision === 2);

  syncPort.dispose();
  assert.equal(await syncPort.evaluate(doc, 3), null);
  assert.equal(syncPort.restart(), false);
  port.dispose();
});

test('stepMetadata round-trips STEP metadata cleanly', () => {
  const doc = starterDoc();
  const meta = stepMetadata(doc);
  const copy = { ...doc, bodies: undefined, drawing: undefined, references: undefined, assemblyCuts: undefined };
  receiveStepMetadata(copy, meta);
  assert.deepEqual(copy.bodies, doc.bodies);
  assert.deepEqual(copy.drawing, doc.drawing);
});

test('createSyncEnginePort supports mid-operation AbortSignal cancellation and progress callbacks', async () => {
  const syncPort = createSyncEnginePort();
  const doc = starterDoc();
  const progress: CadOperationProgress[] = [];
  const full = await syncPort.evaluate(doc, 1, undefined, { onProgress: p => progress.push(p) });
  assert.ok(full && full.ok);
  assert.ok(progress.length >= 1);

  const ac = new AbortController();
  await assert.rejects(
    syncPort.evaluate(doc, 2, undefined, {
      signal: ac.signal,
      onProgress: () => ac.abort('cancelled by user'),
    }),
    err => isAbortError(err) && err instanceof BarocssError && err instanceof CadOperationAbortError && err.name === 'AbortError' && err.code === 'ABORT_ERR',
  );

  // Port remains usable after an aborted evaluation.
  const next = await syncPort.evaluate(doc, 3);
  assert.ok(next && next.ok && next.revision === 3);
  syncPort.dispose();
});

test('EngineClient emits progress messages and posts cancel on mid-flight AbortSignal abort', async () => {
  const posted: unknown[] = [];
  let terminated = 0;
  let fakeWorker!: {
    onmessage: ((event: MessageEvent) => void) | null;
    onerror: ((event: ErrorEvent) => void) | null;
    onmessageerror: (() => void) | null;
    postMessage(msg: unknown): void;
    terminate(): void;
  };
  const client = new EngineClient({
    createWorker: () => {
      fakeWorker = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage(msg: unknown) { posted.push(msg); },
        terminate() { terminated++; },
      };
      return fakeWorker as unknown as Worker;
    },
  });

  const doc = starterDoc();
  const progress: CadOperationProgress[] = [];
  const ac = new AbortController();
  const pending = client.evaluate(doc, 1, undefined, {
    signal: ac.signal,
    onProgress: p => progress.push(p),
  });

  assert.equal(posted.length, 1);
  const reqId = (posted[0] as { id: number; type: string }).id;
  fakeWorker.onmessage?.({
    data: { id: reqId, progress: { stage: 'Boolean', completed: 1, total: 2, fraction: 0.5 } },
  } as MessageEvent);
  assert.equal(progress.length, 1);
  assert.equal(progress[0].stage, 'Boolean');

  ac.abort('stop');
  await assert.rejects(pending, err => isAbortError(err) && err instanceof BarocssError && err instanceof CadOperationAbortError && err.name === 'AbortError' && err.code === 'ABORT_ERR');
  assert.deepEqual(posted[1], { type: 'cancel', id: reqId });
  assert.equal(terminated, 0);

  // Subsequent STEP assembly request receives progress cleanly.
  const stepAc = new AbortController();
  const stepPending = client.stepAssembly('ISO-10303-21;', 'part', { signal: stepAc.signal });
  const stepId = (posted[2] as { id: number; type: string }).id;
  stepAc.abort();
  await assert.rejects(stepPending, err => isAbortError(err) && err instanceof BarocssError && err instanceof CadOperationAbortError && err.name === 'AbortError' && err.code === 'ABORT_ERR');
  assert.deepEqual(posted[3], { type: 'cancel', id: stepId });

  client.dispose();
  assert.equal(terminated, 1);
});
