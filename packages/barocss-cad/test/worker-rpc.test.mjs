import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MessageChannel as NodeMessageChannel } from 'node:worker_threads';
import {
  BarocssError,
  ComputeJobCancelledError,
  CAD_ERROR_CODES,
  isAbortError,
} from '../dist/index.js';
import { KernelError } from '../dist/core/barocss-error.js';
import {
  CAD_WORKER_PROTOCOL_ID,
  CAD_WORKER_PROTOCOL_VERSION,
  DEFAULT_CAD_WORKER_METHOD_NAMES,
  createCadWorkerClient,
  createCadWorkerHandler,
  serializeWorkerError,
  deserializeWorkerError,
} from '../dist/worker/index.js';

function makePair() {
  const channel = new MessageChannel();
  return {
    clientPort: channel.port1,
    workerPort: channel.port2,
    close: () => {
      channel.port1.close();
      channel.port2.close();
    },
  };
}

test('Issue #3361: @barocss/cad/worker executes evaluatePart, tessellate, checkBrep, exportStep & DXF over Web MessagePort', async () => {
  const pair = makePair();
  const handler = createCadWorkerHandler(pair.workerPort);
  const client = createCadWorkerClient(pair.clientPort);

  try {
    assert.equal(CAD_WORKER_PROTOCOL_ID, 'barocss-cad-worker-rpc');
    assert.equal(CAD_WORKER_PROTOCOL_VERSION, 1);
    assert.ok(Object.isFrozen(DEFAULT_CAD_WORKER_METHOD_NAMES));
    assert.ok(DEFAULT_CAD_WORKER_METHOD_NAMES.includes('evaluateAndTessellatePart'));
    assert.ok(DEFAULT_CAD_WORKER_METHOD_NAMES.includes('resetCadPartSession'));

    const pong = await client.ping();
    assert.deepEqual(pong, { ok: true, protocolVersion: 1 });

    const progressEvents = [];
    const partResult = await client.evaluatePart(
      {
        format: 'barocss-cad-part',
        version: 1,
        units: 'mm',
        parameters: {},
        features: [
          { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 25] },
          { id: 'body', kind: 'extrude', sketch: 'sk', height: 8 },
          { id: 'hole', kind: 'hole', target: 'body', center: [20, 12.5], radius: 4 },
        ],
      },
      { onProgress: p => progressEvents.push(p) },
    );

    assert.equal(partResult.outputs.length, 1);
    assert.ok(progressEvents.length >= 1, 'progress callbacks must stream across worker boundary');

    const brep = partResult.outputs[0].brep;
    const [checkReport, mesh, stepText] = await Promise.all([
      client.checkBrep(brep, { checkOptions: { strict: true } }),
      client.tessellate(brep, { tessellateOptions: { segmentsPerQuarter: 8 } }),
      client.exportStep(brep),
    ]);

    assert.equal(checkReport.valid, true);
    assert.ok(mesh.indices.length > 0);
    assert.ok(stepText.includes('ISO-10303-21'));

    const dxfOut = await client.writeDxf({
      units: 'mm',
      entities: [{ type: 'line', a: [0, 0], b: [40, 25] }],
    });
    const dxfIn = await client.parseDxf(dxfOut.text);
    assert.equal(dxfIn.document.entities.length, 1);
    assert.equal(client.pendingCount(), 0);
    assert.equal(handler.activeJobCount(), 0);
  } finally {
    client.dispose();
    handler.dispose();
    pair.close();
  }
});

test('CAD Studio pipeline: worker retains session Feature-DAG cache, fuses evaluateAndTessellatePart(omitBrep), and transfers ArrayBuffers detach-safely', async () => {
  const pair = makePair();
  const observedTransfers = [];
  const wrappedWorkerPort = {
    postMessage: (msg, transfer) => {
      if (Array.isArray(transfer) && transfer.length > 0) {
        observedTransfers.push(transfer.length);
      }
      pair.workerPort.postMessage(msg, transfer);
    },
    addEventListener: pair.workerPort.addEventListener.bind(pair.workerPort),
    removeEventListener: pair.workerPort.removeEventListener.bind(pair.workerPort),
    start: pair.workerPort.start?.bind(pair.workerPort),
  };

  const handler = createCadWorkerHandler(wrappedWorkerPort, {}, { maxCachedSessions: 2 });
  const client = createCadWorkerClient(pair.clientPort);

  const makeDoc = holeRadius => ({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: { r: holeRadius },
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 10 },
      { id: 'h1', kind: 'hole', target: 'plate', center: [20, 20], radius: 4 },
      { id: 'h2', kind: 'hole', target: 'h1', center: [42, 20], radius: { parameter: 'r' } },
    ],
  });

  try {
    // 1. Initial fused evaluation + tessellation with omitBrep: true
    const first = await client.evaluateAndTessellatePart(makeDoc(5), {
      sessionId: 'studio-tab-1',
      omitBrep: true,
      tessellateOptions: { segmentsPerQuarter: 8 },
    });
    assert.equal(first.meshes.length, 1);
    assert.equal(first.meshes[0].id, 'h2');
    assert.ok(first.meshes[0].mesh.positions instanceof Float64Array);
    assert.ok(first.meshes[0].mesh.normals instanceof Float64Array);
    assert.ok(first.meshes[0].mesh.indices instanceof Uint32Array);
    assert.ok(first.meshes[0].mesh.indices.length > 0);
    assert.equal('brep' in first.snapshot.outputs[0], false, 'omitBrep must strip heavy Brep graph from viewport RPC');
    assert.ok(observedTransfers.length >= 1 && observedTransfers[0] === 3, 'positions, normals, and indices ArrayBuffers must transfer zero-copy');

    // 2. Follow-up parameter edit reuses unchanged upstream features ('plate', 'h1') from worker session cache
    const second = await client.evaluateAndTessellatePart(makeDoc(6), {
      sessionId: 'studio-tab-1',
      omitBrep: true,
      tessellateOptions: { segmentsPerQuarter: 8 },
    });
    assert.ok(second.snapshot.recomputation.reused.includes('plate'));
    assert.ok(second.snapshot.recomputation.reused.includes('h1'));
    assert.ok(second.snapshot.recomputation.evaluated.includes('h2'));
    assert.ok(second.meshes[0].mesh.positions.length > 0, 'repeated transfers must never leave cached tessellation buffers detached');

    // 3. Repeating the exact same document reuses all solid features AND still transfers live mesh buffers cleanly
    const third = await client.evaluateAndTessellatePart(makeDoc(6), {
      sessionId: 'studio-tab-1',
      omitBrep: true,
    });
    assert.ok(third.snapshot.recomputation.reused.includes('h2'));
    assert.equal(third.meshes[0].mesh.indices.length, second.meshes[0].mesh.indices.length);

    // 4. Explicit resetSession clears cached Feature-DAG state
    const resetRes = await client.resetSession({ sessionId: 'studio-tab-1' });
    assert.deepEqual(resetRes, { ok: true, cleared: 1 });
    const afterReset = await client.evaluatePart(makeDoc(6), { sessionId: 'studio-tab-1' });
    assert.equal(afterReset.recomputation.reused.length, 0);
    assert.ok(afterReset.outputs[0].brep.faces.length > 0);
  } finally {
    client.dispose();
    handler.dispose();
    pair.close();
  }
});

test('Issue #3361: @barocss/cad/worker works over Node worker_threads MessageChannel (EventEmitter on/off)', async () => {
  const { port1, port2 } = new NodeMessageChannel();
  const handler = createCadWorkerHandler(port2);
  const client = createCadWorkerClient(port1);
  try {
    const pong = await client.ping();
    assert.equal(pong.ok, true);
  } finally {
    client.dispose();
    handler.dispose();
    port1.close();
    port2.close();
  }
});

test('Issue #3361: AbortSignal cancels pre-aborted and in-flight worker jobs with ComputeJobCancelledError (ABORT_ERR)', async () => {
  const pair = makePair();
  let workerObservedAbort = false;
  let releaseWorker;
  const workerBlocked = new Promise(resolve => {
    releaseWorker = resolve;
  });

  const handler = createCadWorkerHandler(pair.workerPort, {
    slowTask: async (_payload, ctx) => {
      ctx.reportProgress({ stage: 'slowTask', completed: 1, total: 4, fraction: 0.25 });
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 2000);
        const sig = ctx.signal;
        if (typeof sig.addEventListener === 'function') {
          sig.addEventListener(
            'abort',
            () => {
              workerObservedAbort = true;
              clearTimeout(timer);
              releaseWorker();
              resolve();
            },
            { once: true },
          );
        }
      });
      return 'done';
    },
  });
  const client = createCadWorkerClient(pair.clientPort);

  try {
    // 1. Pre-aborted AbortSignal rejects immediately without dispatching
    const preAborted = new AbortController();
    preAborted.abort('already cancelled');
    await assert.rejects(
      () => client.ping({ signal: preAborted.signal }),
      err =>
        err instanceof ComputeJobCancelledError &&
        err instanceof BarocssError &&
        err.code === 'ABORT_ERR' &&
        isAbortError(err),
    );

    // 2. Mid-flight AbortSignal cancels client immediately and notifies worker
    const ac = new AbortController();
    const seenProgress = [];
    const pending = client.call('slowTask', { n: 1 }, {
      signal: ac.signal,
      onProgress: p => {
        seenProgress.push(p);
        ac.abort('user cancelled mid-flight');
      },
    });

    await assert.rejects(
      () => pending,
      err =>
        err instanceof ComputeJobCancelledError &&
        err instanceof BarocssError &&
        err.code === 'ABORT_ERR' &&
        isAbortError(err),
    );
    await workerBlocked;
    assert.equal(workerObservedAbort, true, 'worker handler must observe cancel signal');
    assert.equal(seenProgress.length, 1);
    assert.equal(client.pendingCount(), 0);
  } finally {
    client.dispose();
    handler.dispose();
    pair.close();
  }
});

test('Issue #3361: structured KernelError / BarocssError and timeout BUDGET errors survive worker boundary', async () => {
  const pair = makePair();
  const handler = createCadWorkerHandler(pair.workerPort, {
    hang: () => new Promise(resolve => setTimeout(resolve, 2000)),
  });
  const client = createCadWorkerClient(pair.clientPort);

  try {
    // 1. CadPartError refusal preserves name, code, details.category, and instanceof BarocssError
    await assert.rejects(
      () =>
        client.evaluatePart({
          format: 'barocss-cad-part',
          version: 1,
          units: 'mm',
          parameters: {},
          features: [{ id: 'bad', kind: 'extrude', sketch: 'missing_sketch', height: 5 }],
        }),
      err =>
        err instanceof BarocssError &&
        err instanceof KernelError &&
        err.name === 'CadPartError' &&
        err.code === 'REFERENCE' &&
        err.details?.category === 'REFERENCE' &&
        CAD_ERROR_CODES.includes(err.code),
    );

    // 2. Unknown method returns structured REQUEST refusal
    await assert.rejects(
      () => client.call('nonExistentKernelOp'),
      err => err instanceof BarocssError && err.code === 'REQUEST',
    );

    // 3. Timeout cancels job and rejects with BUDGET refusal
    await assert.rejects(
      () => client.call('hang', undefined, { timeoutMs: 25 }),
      err => err instanceof BarocssError && err.code === 'BUDGET',
    );

    // 4. Direct serialize/deserialize roundtrip preserves diagnostic payloads
    const original = new KernelError('[RADIUS_EXCEEDS_FACE] fillet too large', {
      code: 'RADIUS_EXCEEDS_FACE',
      details: {
        category: 'PARAMETER',
        diagnostic: {
          diagnosticCode: 'RADIUS_EXCEEDS_FACE',
          measured: 12,
          limit: 5,
          unit: 'mm',
          recoveryHint: 'Reduce fillet radius below 5 mm.',
        },
      },
    });
    const roundtripped = deserializeWorkerError(serializeWorkerError(original));
    assert.ok(roundtripped instanceof BarocssError);
    assert.equal(roundtripped.code, 'RADIUS_EXCEEDS_FACE');
    assert.equal(roundtripped.details?.diagnostic?.limit, 5);
  } finally {
    client.dispose();
    handler.dispose();
    pair.close();
  }
});

test('Issue #3361: packages/barocss-cad/src/worker/index.ts contains zero node:* imports', () => {
  const src = readFileSync(resolve(import.meta.dirname, '../src/worker/index.ts'), 'utf8');
  assert.equal(
    /(?:from\s+['"]node:|import\s*\(\s*['"]node:|require\s*\(\s*['"]node:)/.test(src),
    false,
    'src/worker/index.ts must contain zero node:* imports',
  );
});
