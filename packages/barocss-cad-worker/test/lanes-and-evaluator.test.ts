import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyCadPart, isAbortError, type CadPartDocument, type CadPartSnapshot } from '@barocss/cad';
import { starterDoc } from '@barocss/cad-model/engine/doc';
import {
  Lanes,
  createAnalysisWorkerRouter,
  createCadPartEvaluator,
  createSyncEnginePort,
} from '../src/index';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('Lanes.cancel marks a single lane stale while Lanes.cancelAll supersedes every active lane', async () => {
  const lanes = new Lanes();
  const a = deferred<string>();
  const b = deferred<string>();
  const c = deferred<string>();

  const pA = lanes.run('preview', { revision: 1, source: 'a' }, () => a.promise);
  const pB = lanes.run('section', { revision: 1, source: 'b' }, () => b.promise);

  lanes.cancel('preview');
  a.resolve('late-a');
  b.resolve('ok-b');

  const [rA, rB] = await Promise.all([pA, pB]);
  assert.equal(rA.stale, true);
  assert.equal(rB.stale, false);
  if (!rB.stale) assert.equal(rB.result, 'ok-b');

  const pA2 = lanes.run('preview', { revision: 2, source: 'a2' }, () => c.promise);
  const pB2 = lanes.run('section', { revision: 2, source: 'b2' }, () => c.promise);
  lanes.cancelAll();
  c.resolve('late-all');

  const [rA2, rB2] = await Promise.all([pA2, pB2]);
  assert.equal(rA2.stale, true);
  assert.equal(rB2.stale, true);
});

test('createAnalysisWorkerRouter rejects unknown lanes cleanly without breaking host error isolation', async () => {
  const savedError = console.error;
  const logged: unknown[][] = [];
  console.error = (...args: unknown[]) => { logged.push(args); };
  try {
    const scope: { name: string; onmessage: ((event: MessageEvent) => void) | null } = {
      name: 'nonexistent-lane',
      onmessage: null,
    };
    const router = createAnalysisWorkerRouter({}, scope);
    await assert.rejects(() => router.ready, /Unknown analysis worker lane: nonexistent-lane/);
    await Promise.resolve();
    assert.ok(logged.length >= 1);
  } finally {
    console.error = savedError;
  }
});

test('createSyncEnginePort restart invalidates in-flight evaluation and honors listener unsubscribe', async () => {
  const port = createSyncEnginePort();
  const doc = starterDoc();
  const failures: string[] = [];
  const off = port.onFailure(err => failures.push(err.detail));

  const pending = port.evaluate(doc, 1);
  assert.equal(port.restart(), true);
  const cancelledResult = await pending;
  assert.equal(cancelledResult, null, 'restart must supersede in-flight evaluation');

  const nextResult = await port.evaluate(doc, 2);
  assert.ok(nextResult && nextResult.ok && nextResult.revision === 2);

  off();
  port.dispose();
  assert.equal(port.restart(), false);
  assert.equal(failures.length, 0);
});

test('createCadPartEvaluator performs initial + incremental reevaluate caching and resets cleanly', async () => {
  const controller = createCadPartEvaluator();
  const evaluate = controller.asEvaluator();

  const doc1: CadPartDocument = {
    ...emptyCadPart(),
    parameters: { width: 40, height: 20 },
  };
  const snap1 = await evaluate(doc1);
  assert.ok(snap1);
  assert.equal(controller.stats().evaluations, 1);
  assert.equal(controller.stats().incrementalHits, 0);

  const doc2: CadPartDocument = {
    ...doc1,
    parameters: { width: 50, height: 20 },
  };
  const snap2 = await evaluate(doc2);
  assert.ok(snap2);
  assert.equal(controller.stats().evaluations, 2);
  assert.equal(controller.stats().incrementalHits, 1);

  controller.reset();
  const snap3 = await evaluate(doc2);
  assert.ok(snap3);
  assert.equal(controller.stats().evaluations, 3);
  assert.equal(controller.stats().incrementalHits, 1, 'after reset(), next evaluation runs fresh');

  controller.dispose();
  assert.equal(controller.stats().disposed, true);
  await assert.rejects(() => evaluate(doc2), err => isAbortError(err));
});

test('createCadPartEvaluator discards superseded async transport replies and propagates transport errors', async () => {
  const d1 = deferred<CadPartSnapshot>();
  const d2 = deferred<CadPartSnapshot>();
  let call = 0;

  const controller = createCadPartEvaluator({
    transport: async () => {
      call++;
      if (call === 1) return d1.promise;
      if (call === 2) return d2.promise;
      throw new Error('worker transport boom');
    },
  });

  const doc = emptyCadPart();
  const p1 = controller.evaluate(doc);
  const p2 = controller.evaluate(doc);

  const fakeSnap2 = { doc, outputs: [], featureResults: new Map(), diagnostics: [] } as unknown as CadPartSnapshot;
  const fakeSnap1 = { doc, outputs: [], featureResults: new Map(), diagnostics: [] } as unknown as CadPartSnapshot;

  d2.resolve(fakeSnap2);
  d1.resolve(fakeSnap1);

  const res2 = await p2;
  assert.equal(res2, fakeSnap2);
  await assert.rejects(() => p1, err => isAbortError(err));
  assert.equal(controller.stats().superseded, 1);

  await assert.rejects(() => controller.evaluate(doc), /worker transport boom/);
  assert.equal(controller.stats().errors, 1);

  controller.dispose();
});
