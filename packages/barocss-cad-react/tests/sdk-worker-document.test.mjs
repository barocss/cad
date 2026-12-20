/**
 * Tests for zero-kernel worker document hook (`useCadWorkerDocument`),
 * fused zero-copy worker tessellation (`evaluateAndTessellatePart` + `workerMeshesToDisplayMeshes`),
 * per-session Feature-DAG cache reuse, `<CadViewport />` omitted-Brep 2D SVG fallback,
 * pure `<CadParameterPanel />`, and decoupled `useCadExport` (#3362).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageChannel as NodeMessageChannel } from 'node:worker_threads';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadSource } from './compile.mjs';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const h = React.createElement;

function mount(t) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  let unmounted = false;
  const unmount = async () => {
    if (unmounted) return;
    unmounted = true;
    await React.act(async () => root.unmount());
    container.remove();
  };
  t.after(unmount);
  return {
    container,
    render: el => React.act(async () => root.render(el)),
    unmount,
  };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushWorkerEffects(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await React.act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
    });
  }
}

function makeBracketDoc(holeRadius = 5) {
  return {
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
  };
}

test('useCadWorkerDocument manages history, discards stale replies, and handles errors without main-thread evaluateCadPart', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');
  const host = mount(t);

  const calls = [];
  const evaluator = doc => {
    const d = deferred();
    calls.push({ doc, ...d });
    return d.promise;
  };

  let latest = null;
  function Probe() {
    latest = sdk.useCadWorkerDocument(
      () => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: { width: 20 }, features: [] }),
      { evaluator },
    );
    return null;
  }

  await host.render(h(Probe));
  assert.equal(calls.length, 1);
  assert.equal(latest.pending, true);
  assert.equal(latest.document.parameters.width, 20);

  await React.act(async () => {
    latest.setParameter('width', 45);
  });
  assert.equal(calls.length, 2);
  assert.equal(latest.canUndo, true);
  assert.equal(latest.document.parameters.width, 45);

  const snapNew = cad.evaluateCadPart(calls[1].doc);
  const snapOld = cad.evaluateCadPart(calls[0].doc);

  await React.act(async () => {
    calls[1].resolve(snapNew);
    await calls[1].promise;
  });
  assert.equal(latest.pending, false);
  assert.equal(latest.snapshot, snapNew);

  // Stale reply must be ignored
  await React.act(async () => {
    calls[0].resolve(snapOld);
    await calls[0].promise;
  });
  assert.equal(latest.snapshot, snapNew);

  // Undo restores width=20 and triggers worker evaluation
  await React.act(async () => {
    latest.undo();
  });
  assert.equal(latest.document.parameters.width, 20);
  assert.equal(latest.canRedo, true);
  assert.equal(calls.length, 3);

  await React.act(async () => {
    calls[2].reject(new Error('worker offline'));
    await calls[2].promise.catch(() => {});
  });
  assert.equal(latest.pending, false);
  assert.match(latest.error?.message ?? '', /worker offline/);
});

test('decoupled useCadExport exports STEP, binary STL, and named-face ASCII STL from a direct B-rep', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const brepMod = await loadSource(t, '../barocss-cad/src/brep/index.ts');
  const host = mount(t);

  const brep = brepMod.extrudeProfileWithHoles({
    id: 'bracket_block',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [30, 0] },
      { kind: 'line', start: [30, 20] },
      { kind: 'line', start: [0, 20] },
    ],
    height: 10,
  });

  let api = null;
  function Probe() {
    api = sdk.useCadExport({ brep, fileName: 'bracket' });
    return null;
  }

  await host.render(h(Probe));
  let step;
  let binStl;
  let asciiStl;
  await React.act(async () => {
    step = api.exportArtifact('step');
    binStl = api.exportArtifact('stl');
    asciiStl = api.exportArtifact('stl-ascii');
  });
  assert.equal(step.format, 'step');
  assert.match(typeof step.data === 'string' ? step.data : new TextDecoder().decode(step.data), /ISO-10303-21/);

  assert.equal(binStl.format, 'stl');
  assert.ok(binStl.data instanceof Uint8Array && binStl.data.byteLength > 84);

  assert.equal(asciiStl.format, 'stl-ascii');
  const asciiText = typeof asciiStl.data === 'string' ? asciiStl.data : new TextDecoder().decode(asciiStl.data);
  assert.match(asciiText, /^solid /);
});

test('useCadWorkerDocument + CadWorkerClient fuses evaluateAndTessellatePart(omitBrep), transfers zero-copy meshes, stabilizes inline tessellationOptions, and supports CadViewport 3D & 2D SVG fallback', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const workerMod = await loadSource(t, '../barocss-cad/src/worker/index.ts');
  const host = mount(t);

  const { port1, port2 } = new NodeMessageChannel();
  const observedTransfers = [];
  let rpcRequests = 0;
  const instrumentedWorkerPort = {
    postMessage: (msg, transfer) => {
      if (Array.isArray(transfer) && transfer.length > 0) {
        observedTransfers.push(transfer.length);
      }
      port2.postMessage(msg, transfer);
    },
    on: (event, listener) => {
      port2.on(event, data => {
        if (data && data.kind === 'request' && data.method === 'evaluateAndTessellatePart') {
          rpcRequests += 1;
        }
        listener(data);
      });
    },
    off: port2.off.bind(port2),
  };

  const handler = workerMod.createCadWorkerHandler(instrumentedWorkerPort);
  const client = workerMod.createCadWorkerClient(port1);
  t.after(() => {
    client.dispose();
    handler.dispose();
    port1.close();
    port2.close();
  });

  const loadedMeshes = [];
  const okViewerFactory = async () => ({
    loadDisplayMeshes(m) {
      loadedMeshes.push(m);
    },
    fit() {},
    resize() {},
    attachPointerControls: () => ({ dispose() {} }),
    attachKeyboardControls: () => ({ dispose() {} }),
    getBackend: () => 'webgpu',
    dispose() {},
  });
  const failingViewerFactory = async () => {
    throw new Error('WebGPU disabled');
  };

  let latest = null;
  function StudioApp({ fail3d = false, tick = 0 }) {
    latest = sdk.useCadWorkerDocument(() => makeBracketDoc(5), {
      client,
      sessionId: 'studio-fused-1',
      omitBrep: true,
      // Inline literal on every render must NOT trigger redundant worker RPCs
      tessellationOptions: { segmentsPerQuarter: 8 },
    });
    return h(
      'div',
      { 'data-tick': String(tick) },
      h(sdk.CadViewport, {
        snapshot: latest.snapshot,
        meshes: latest.displayMeshes,
        width: 320,
        height: 240,
        createViewer: fail3d ? failingViewerFactory : okViewerFactory,
      }),
    );
  }

  await host.render(h(StudioApp, { fail3d: false, tick: 1 }));
  await flushWorkerEffects();

  assert.equal(latest.pending, false);
  assert.equal(latest.error, null);
  assert.equal(rpcRequests, 1, 'initial render must issue a single fused evaluateAndTessellatePart RPC');
  assert.ok(observedTransfers.length >= 1 && observedTransfers[0] === 3, 'worker must transfer positions, normals, and indices ArrayBuffers zero-copy');
  assert.equal(latest.outputs.length, 1);
  assert.equal('brep' in latest.outputs[0], false, 'omitBrep: true must avoid cloning heavy Brep graphs to the main thread');
  assert.equal(sdk.snapshotToDisplayMeshes(latest.snapshot), null, 'snapshotToDisplayMeshes must safely return null for omitBrep snapshots');
  assert.ok(latest.displayMeshes, 'displayMeshes must be populated directly from worker meshes');
  assert.equal(latest.displayMeshes.budget, 'production');
  assert.equal(latest.displayMeshes.bodies.length, 1);
  assert.ok(latest.displayMeshes.bodies[0].positions instanceof Float32Array);
  assert.ok(latest.displayMeshes.bodies[0].normals instanceof Float32Array);
  assert.ok(latest.displayMeshes.bodies[0].indices instanceof Uint32Array);
  assert.equal(loadedMeshes.length, 1, 'CadViewport must load worker displayMeshes directly without main-thread tessellateBrep');

  // Re-rendering parent with fresh inline tessellationOptions object literal must NOT re-trigger worker RPC
  await host.render(h(StudioApp, { fail3d: false, tick: 2 }));
  await flushWorkerEffects(2);
  assert.equal(rpcRequests, 1, 'inline tessellationOptions with unchanged values must remain stable across re-renders');

  // When 3D viewer fails and snapshot has omitBrep: true, CadViewport must degrade directly to 2d-svg mesh fallback
  await host.render(h(StudioApp, { fail3d: true, tick: 3 }));
  await flushWorkerEffects(3);
  const vpHost = host.container.querySelector('[data-cad-viewport="host"]');
  assert.equal(vpHost?.getAttribute('data-cad-viewport-status'), 'fallback-2d');
  assert.equal(vpHost?.getAttribute('data-cad-viewport-backend'), '2d-svg');
});

test('useCadWorkerDocument reuses per-session incremental Feature-DAG cache across parameter edits and clears cache on reset()', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const workerMod = await loadSource(t, '../barocss-cad/src/worker/index.ts');
  const host = mount(t);

  const { port1, port2 } = new NodeMessageChannel();
  const handler = workerMod.createCadWorkerHandler(port2);
  const client = workerMod.createCadWorkerClient(port1);
  t.after(() => {
    client.dispose();
    handler.dispose();
    port1.close();
    port2.close();
  });

  let latest = null;
  function Probe() {
    latest = sdk.useCadWorkerDocument(() => makeBracketDoc(5), {
      client,
      sessionId: 'studio-dag-session',
      omitBrep: true,
    });
    return null;
  }

  await host.render(h(Probe));
  await flushWorkerEffects();
  assert.equal(latest.pending, false);
  assert.equal(latest.sessionId, 'studio-dag-session');
  const rev1 = latest.displayMeshes?.revision;
  assert.equal(rev1, 1);

  // Editing only downstream hole2 radius must reuse upstream 'plate' and 'h1' from worker session cache
  await React.act(async () => {
    latest.setParameter('r', 6);
  });
  await flushWorkerEffects();
  assert.equal(latest.pending, false);
  assert.ok(latest.snapshot.recomputation.reused.includes('plate'), 'unchanged extrude plate must be reused from worker session cache');
  assert.ok(latest.snapshot.recomputation.reused.includes('h1'), 'unchanged upstream hole h1 must be reused from worker session cache');
  assert.ok(latest.snapshot.recomputation.evaluated.includes('h2'), 'modified downstream hole h2 must be re-evaluated');
  assert.equal(latest.displayMeshes?.revision, 2);

  // reset() must atomically pass resetSessionCache: true on the next evaluation
  await React.act(async () => {
    latest.reset(makeBracketDoc(6));
  });
  await flushWorkerEffects();
  assert.equal(latest.pending, false);
  assert.equal(latest.snapshot.recomputation.reused.length, 0, 'reset() must flush the worker session Feature-DAG cache');
});

test('useCadWorkerDocument aborts superseded in-flight worker jobs without error noise and preserves session cache across React.StrictMode mount', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const workerMod = await loadSource(t, '../barocss-cad/src/worker/index.ts');
  const host = mount(t);

  const { port1, port2 } = new NodeMessageChannel();
  let resetCalls = 0;
  let cancelMessages = 0;
  const instrumentedPort2 = {
    postMessage: port2.postMessage.bind(port2),
    on: (event, listener) => {
      port2.on(event, data => {
        if (data && data.kind === 'cancel') cancelMessages += 1;
        if (data && data.kind === 'request' && data.method === 'resetCadPartSession') resetCalls += 1;
        listener(data);
      });
    },
    off: port2.off.bind(port2),
  };

  const handler = workerMod.createCadWorkerHandler(instrumentedPort2);
  const client = workerMod.createCadWorkerClient(port1);
  t.after(() => {
    client.dispose();
    handler.dispose();
    port1.close();
    port2.close();
  });

  let latest = null;
  function Probe() {
    latest = sdk.useCadWorkerDocument(() => makeBracketDoc(4), {
      client,
      sessionId: 'strict-mode-session',
      omitBrep: true,
    });
    return null;
  }

  // Mount inside <React.StrictMode>: simulated unmount+remount must NOT prematurely reset worker session cache
  await host.render(h(React.StrictMode, null, h(Probe)));
  await flushWorkerEffects();
  assert.equal(latest.pending, false);
  assert.equal(latest.error, null);
  assert.equal(resetCalls, 0, 'React.StrictMode mount must not prematurely dispose the worker session cache');

  // Rapid slider bursts in separate commits abort superseded in-flight worker jobs cleanly
  await React.act(async () => {
    latest.setParameter('r', 5);
  });
  await React.act(async () => {
    latest.setParameter('r', 6);
  });
  await React.act(async () => {
    latest.setParameter('r', 7);
  });
  await flushWorkerEffects();

  assert.equal(latest.pending, false);
  assert.equal(latest.error, null, 'ABORT_ERR from superseded worker jobs must never surface as document error');
  assert.equal(latest.document.parameters.r, 7);
  assert.ok(cancelMessages >= 1, 'superseded in-flight worker jobs must receive cooperative cancel');
  assert.ok(latest.snapshot.recomputation.reused.includes('plate'), 'session cache must remain warm after StrictMode mount and slider burst');

  // Genuine unmount disposes the worker session cache cleanly
  await host.unmount();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(resetCalls, 1, 'unmounting useCadWorkerDocument must release its worker session cache');
});
