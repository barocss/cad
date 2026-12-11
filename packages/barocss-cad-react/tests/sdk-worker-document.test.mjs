/**
 * Tests for zero-kernel worker document hook (`useCadWorkerDocument`),
 * pure `<CadParameterPanel />`, and decoupled `useCadExport` (#3362).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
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
  t.after(async () => {
    await React.act(async () => root.unmount());
    container.remove();
  });
  return {
    container,
    render: el => React.act(async () => root.render(el)),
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
