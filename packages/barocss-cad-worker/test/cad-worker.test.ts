import test from 'node:test';
import assert from 'node:assert/strict';
import { starterDoc } from '@barocss/cad-model/engine/doc';
import {
  Lanes,
  createAnalysisWorkerRouter,
  createDefaultEnginePort,
  createSyncEnginePort,
  stepMetadata,
  receiveStepMetadata,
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
