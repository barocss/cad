/**
 * Tests for `@barocss/cad-react/sdk` Phase 1 (#1702):
 * - Async/worker-compatible `useCadDocument({ evaluator })` with latest-request-wins cancellation
 * - `<CadErrorBoundary />` error capture, manual reset, and `resetKeys` auto-reset
 * - `React.memo` boundaries on `<CadViewport />` and `<CadDrawing />`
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

test('useCadDocument async evaluator tracks pending state, discards stale out-of-order replies, and surfaces errors', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');
  const host = mount(t);

  const calls = [];
  const evaluator = (doc) => {
    const d = deferred();
    calls.push({ doc, ...d });
    return d.promise;
  };

  let latest = null;
  function Probe() {
    latest = sdk.useCadDocument(() => ({ ...cad.emptyCadPart(), parameters: { w: 10 } }), { evaluator });
    return null;
  }

  await host.render(h(Probe));
  assert.equal(calls.length, 1);
  assert.equal(latest.pending, true);
  assert.equal(latest.snapshot, null);

  // Trigger a second parameter edit before the first async evaluation finishes.
  await React.act(async () => {
    latest.setParameter('w', 25);
  });
  assert.equal(calls.length, 2);
  assert.equal(latest.pending, true);

  // Resolve the newer reply (w=25) first, then resolve the stale reply (w=10).
  const snap2 = cad.evaluateCadPart(calls[1].doc);
  const snap1 = cad.evaluateCadPart(calls[0].doc);

  await React.act(async () => {
    calls[1].resolve(snap2);
    await calls[1].promise;
  });
  assert.equal(latest.pending, false);
  assert.equal(latest.snapshot, snap2);
  assert.equal(latest.error, null);

  await React.act(async () => {
    calls[0].resolve(snap1);
    await calls[0].promise;
  });
  assert.equal(latest.snapshot, snap2, 'stale reply must not overwrite newer snapshot');

  // Verify error handling and recovery on subsequent edit.
  await React.act(async () => {
    latest.setParameter('w', 40);
  });
  assert.equal(calls.length, 3);
  assert.equal(latest.pending, true);

  await React.act(async () => {
    calls[2].reject(new Error('worker evaluation failed'));
    await calls[2].promise.catch(() => {});
  });
  assert.equal(latest.pending, false);
  assert.match(latest.error?.message ?? '', /worker evaluation failed/);
  assert.equal(latest.snapshot, snap2, 'last good snapshot stays available alongside error');

  await React.act(async () => {
    latest.setParameter('w', 50);
  });
  const snap4 = cad.evaluateCadPart(calls[3].doc);
  await React.act(async () => {
    calls[3].resolve(snap4);
    await calls[3].promise;
  });
  assert.equal(latest.error, null);
  assert.equal(latest.snapshot, snap4);
  assert.equal(latest.pending, false);
});

test('CadErrorBoundary catches render errors, supports manual reset and resetKeys auto-reset', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const host = mount(t);

  const caughtErrors = [];
  let resetCount = 0;
  let shouldThrow = true;

  function FlakyView() {
    if (shouldThrow) throw new Error('viewport exploded');
    return h('div', { 'data-ok': 'yes' }, 'healthy');
  }

  let triggerReset = null;
  const fallback = (error, reset) => {
    triggerReset = reset;
    return h('div', { 'data-fallback': 'yes' }, `caught: ${error.message}`);
  };

  // Silence expected React error boundary console noise during the test.
  const origError = console.error;
  console.error = () => {};
  t.after(() => { console.error = origError; });

  await host.render(
    h(sdk.CadErrorBoundary, {
      fallback,
      resetKeys: ['doc-v1'],
      onError: err => caughtErrors.push(err.message),
      onReset: () => { resetCount++; },
    }, h(FlakyView)),
  );

  assert.deepEqual(caughtErrors, ['viewport exploded']);
  assert.match(host.container.textContent ?? '', /caught: viewport exploded/);

  // Manual reset recovers when underlying condition is resolved.
  shouldThrow = false;
  await React.act(async () => {
    triggerReset();
  });
  assert.equal(resetCount, 1);
  assert.equal(host.container.textContent, 'healthy');

  // Re-trigger error and verify resetKeys auto-reset.
  shouldThrow = true;
  await host.render(
    h(sdk.CadErrorBoundary, {
      fallback,
      resetKeys: ['doc-v1'],
      onError: err => caughtErrors.push(err.message),
      onReset: () => { resetCount++; },
    }, h(FlakyView)),
  );
  assert.match(host.container.textContent ?? '', /caught: viewport exploded/);

  shouldThrow = false;
  await host.render(
    h(sdk.CadErrorBoundary, {
      fallback,
      resetKeys: ['doc-v2'],
      onError: err => caughtErrors.push(err.message),
      onReset: () => { resetCount++; },
    }, h(FlakyView)),
  );
  assert.equal(resetCount, 2);
  assert.equal(host.container.textContent, 'healthy');
});

test('CadViewport and CadDrawing expose React.memo boundaries', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const memoSymbol = Symbol.for('react.memo');
  assert.equal(sdk.CadViewport.$$typeof, memoSymbol);
  assert.equal(sdk.CadDrawing.$$typeof, memoSymbol);
});
