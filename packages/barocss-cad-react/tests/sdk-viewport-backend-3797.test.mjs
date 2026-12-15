/**
 * Tests for #3797: `<CadViewport />` fires `onBackendChange` consistently across
 * 3D backends (`webgpu`, `webgl2`, `2d-canvas`), 2D fallback transitions (`2d-hlr`,
 * `2d-svg`), retry recovery, and deduplicates repeated renders / React StrictMode.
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
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.SVGElement = dom.window.SVGElement;
globalThis.Node = dom.window.Node;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const h = React.createElement;

function mount(t) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  t.after(async () => {
    await React.act(async () => { root.unmount(); });
    container.remove();
  });
  return {
    container,
    async render(el) {
      await React.act(async () => { root.render(el); });
    },
  };
}

function makeStubViewer(backend) {
  return {
    getBackend: backend ? () => backend : undefined,
    attachPointerControls() { return { dispose() {} }; },
    attachKeyboardControls() { return { dispose() {} }; },
    loadDisplayMeshes() {},
    fit() {},
    setBackground() {},
    resize() {},
    dispose() {},
  };
}

test('#3797: CadViewport invokes onBackendChange("2d-hlr") on 2D HLR fallback and tracks retry recovery to 3D', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const host = mount(t);

  const snapshot = dsl.evaluateCadElement(h(dsl.Box, { id: 'b1', width: 30, depth: 20, height: 10 }));
  const backends = [];
  let attempt = 0;

  const createViewer = async () => {
    attempt += 1;
    if (attempt === 1) throw new Error('WebGPU unavailable');
    return makeStubViewer('webgl2');
  };

  await host.render(
    h(sdk.CadViewport, {
      snapshot,
      width: 480,
      height: 360,
      createViewer,
      onBackendChange: b => backends.push(b),
    }),
  );
  await React.act(async () => { await Promise.resolve(); });

  const hostEl = host.container.querySelector('[data-cad-viewport="host"]');
  assert.equal(hostEl?.getAttribute('data-cad-viewport-backend'), '2d-hlr');
  assert.deepEqual(backends, ['2d-hlr']);

  // Re-rendering with unrelated props must NOT double-fire onBackendChange
  await host.render(
    h(sdk.CadViewport, {
      snapshot,
      width: 480,
      height: 360,
      background: [0.2, 0.2, 0.2],
      createViewer,
      onBackendChange: b => backends.push(b),
    }),
  );
  await React.act(async () => { await Promise.resolve(); });
  assert.deepEqual(backends, ['2d-hlr']);

  // Click Retry 3D -> transitions through initializing ('none') to 'webgl2'
  const retryBtn = host.container.querySelector('[data-cad-viewport-fallback="2d"] button');
  assert.ok(retryBtn, 'expected Retry 3D button in 2D fallback badge');
  await React.act(async () => {
    retryBtn.click();
    await Promise.resolve();
  });
  await React.act(async () => { await Promise.resolve(); });

  assert.equal(hostEl?.getAttribute('data-cad-viewport-backend'), 'webgl2');
  assert.equal(backends[backends.length - 1], 'webgl2');
  // Every consecutive transition in backends must be strictly distinct (no duplicate fire)
  for (let i = 1; i < backends.length; i++) {
    assert.notEqual(backends[i], backends[i - 1], `duplicate backend transition in ${JSON.stringify(backends)}`);
  }
});

test('#3797: CadViewport invokes onBackendChange("2d-svg") when falling back to 2D SVG mesh preview', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const host = mount(t);

  const snapshot = dsl.evaluateCadElement(h(dsl.Box, { id: 'b2', width: 25, depth: 15, height: 10 }));
  const meshes = sdk.snapshotToDisplayMeshes(snapshot, 1);
  assert.ok(meshes);

  const backends = [];
  await host.render(
    h(sdk.CadViewport, {
      meshes,
      width: 420,
      height: 300,
      createViewer: async () => { throw new Error('No 3D backend available'); },
      onBackendChange: b => backends.push(b),
    }),
  );
  await React.act(async () => { await Promise.resolve(); });

  const hostEl = host.container.querySelector('[data-cad-viewport="host"]');
  assert.equal(hostEl?.getAttribute('data-cad-viewport-backend'), '2d-svg');
  assert.deepEqual(backends, ['2d-svg']);
});

test('#3797: CadViewport deduplicates onBackendChange under StrictMode and handles 3D -> fallback and fallbackTo2D toggle transitions', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const host = mount(t);

  const snapshot = dsl.evaluateCadElement(h(dsl.Box, { id: 'b3', width: 20, depth: 20, height: 20 }));
  const backends = [];
  const okFactory = async () => makeStubViewer('2d-canvas');
  const failFactory = async () => { throw new Error('Context lost'); };

  await host.render(
    h(
      React.StrictMode,
      null,
      h(sdk.CadViewport, {
        snapshot,
        width: 400,
        height: 300,
        createViewer: okFactory,
        onBackendChange: b => backends.push(b),
      }),
    ),
  );
  await React.act(async () => { await Promise.resolve(); });
  assert.deepEqual(backends, ['2d-canvas']);

  // Switching to a failing createViewer transitions activeBackend from '2d-canvas' -> '2d-hlr'
  await host.render(
    h(
      React.StrictMode,
      null,
      h(sdk.CadViewport, {
        snapshot,
        width: 400,
        height: 300,
        createViewer: failFactory,
        onBackendChange: b => backends.push(b),
      }),
    ),
  );
  await React.act(async () => { await Promise.resolve(); });
  assert.equal(backends[backends.length - 1], '2d-hlr');

  // Disabling fallbackTo2D while initError is active transitions '2d-hlr' -> 'none'
  await host.render(
    h(
      React.StrictMode,
      null,
      h(sdk.CadViewport, {
        snapshot,
        width: 400,
        height: 300,
        fallbackTo2D: false,
        createViewer: failFactory,
        onBackendChange: b => backends.push(b),
      }),
    ),
  );
  await React.act(async () => { await Promise.resolve(); });
  assert.equal(backends[backends.length - 1], 'none');

  // Re-enabling fallbackTo2D transitions 'none' -> '2d-hlr'
  await host.render(
    h(
      React.StrictMode,
      null,
      h(sdk.CadViewport, {
        snapshot,
        width: 400,
        height: 300,
        fallbackTo2D: true,
        createViewer: failFactory,
        onBackendChange: b => backends.push(b),
      }),
    ),
  );
  await React.act(async () => { await Promise.resolve(); });
  assert.equal(backends[backends.length - 1], '2d-hlr');
});

test('CadViewport renderer="cpu" and allowUrlRendererParam forward backend to createViewer and report data-cad-viewport-backend="cpu"', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const host = mount(t);

  const snapshot = dsl.evaluateCadElement(h(dsl.Box, { id: 'b_cpu', width: 20, depth: 15, height: 10 }));
  const seenOptions = [];
  const backends = [];

  await host.render(
    h(sdk.CadViewport, {
      snapshot,
      width: 360,
      height: 240,
      renderer: 'cpu',
      createViewer: async (_canvas, opts) => {
        seenOptions.push(opts);
        return makeStubViewer('cpu');
      },
      onBackendChange: b => backends.push(b),
    }),
  );
  await React.act(async () => { await Promise.resolve(); });

  const hostEl = host.container.querySelector('[data-cad-viewport="host"]');
  assert.equal(seenOptions.length, 1);
  assert.equal(seenOptions[0].backend, 'cpu');
  assert.equal(hostEl?.getAttribute('data-cad-viewport-backend'), 'cpu');
  assert.deepEqual(backends, ['cpu']);

  // Also test resolvePreferredRendererBackend helper exported from @barocss/cad-react/sdk
  assert.equal(sdk.resolvePreferredRendererBackend({ search: '?renderer=cpu' }), 'cpu');
  assert.equal(sdk.resolvePreferredRendererBackend({ explicit: 'webgl2', search: '?renderer=cpu' }), 'webgl2');
});
