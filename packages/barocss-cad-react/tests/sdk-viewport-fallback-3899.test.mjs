/**
 * Regression tests for #3899: `<CadViewport />` must demote cleanly to `status="error"`,
 * `activeBackend="none"`, fire `onBackendChange('none')`, and render the error UI + `Retry 3D`
 * button whenever 2D SVG mesh fallback (`renderDisplayMeshesSvg`) throws/returns null or 2D HLR
 * fallback fails — never rendering a blank viewport or falsely reporting `'2d-svg'`/`'2d-hlr'`.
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
    getBackend: () => backend,
    attachPointerControls() { return { dispose() {} }; },
    attachKeyboardControls() { return { dispose() {} }; },
    loadDisplayMeshes() {},
    fit() {},
    setBackground() {},
    resize() {},
    dispose() {},
  };
}

function makeInvalidMeshes() {
  // Empty bodies causes renderDisplayMeshesSvg() to throw / return null.
  return {
    version: 0,
    sourceFrame: 'right-handed-z-up',
    sourceUnit: 'mm',
    revision: 1,
    bodies: [],
  };
}

test('#3899: CadViewport demotes to error UI + Retry 3D when renderDisplayMeshesSvg throws on invalid meshes', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts');
  const host = mount(t);

  const backends = [];
  let attempt = 0;
  const createViewer = async () => {
    attempt += 1;
    if (attempt === 1) throw new Error('WebGPU unavailable');
    return makeStubViewer('webgl2');
  };

  await host.render(
    h(sdk.CadViewport, {
      meshes: makeInvalidMeshes(),
      fallbackTo2D: true,
      width: 480,
      height: 360,
      createViewer,
      onBackendChange: b => backends.push(b),
    }),
  );
  await React.act(async () => { await Promise.resolve(); });

  const hostEl = host.container.querySelector('[data-cad-viewport="host"]');
  assert.equal(hostEl?.getAttribute('data-cad-viewport-status'), 'error');
  assert.equal(hostEl?.getAttribute('data-cad-viewport-backend'), 'none');
  assert.equal(host.container.querySelector('[data-cad-viewport-fallback="2d"]'), null);
  assert.ok(
    !backends.includes('2d-svg'),
    `must never falsely report 2d-svg when fallbackMeshSvg failed: ${JSON.stringify(backends)}`,
  );

  const errorEl = host.container.querySelector('[data-cad-viewport-error="true"]');
  assert.ok(errorEl, 'expected default error UI to render instead of blank viewport');
  const retryBtn = errorEl.querySelector('button');
  assert.ok(retryBtn && /Retry 3D/i.test(retryBtn.textContent ?? ''), 'expected Retry 3D button in error UI');

  // Clicking Retry 3D recovers cleanly to webgl2
  await React.act(async () => {
    retryBtn.click();
    await Promise.resolve();
  });
  await React.act(async () => { await Promise.resolve(); });

  assert.equal(hostEl?.getAttribute('data-cad-viewport-status'), 'ready');
  assert.equal(hostEl?.getAttribute('data-cad-viewport-backend'), 'webgl2');
  assert.equal(backends[backends.length - 1], 'webgl2');
});

test('#3899: CadViewport transitions 2d-svg -> none (firing onBackendChange("none")) and renders error UI when meshes become invalid', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts');
  const dsl = await loadSource(t, 'src/dsl.ts');
  const host = mount(t);

  const snapshot = dsl.evaluateCadElement(h(dsl.Box, { id: 'b_3899', width: 20, depth: 15, height: 10 }));
  const validMeshes = sdk.snapshotToDisplayMeshes(snapshot, 1);
  assert.ok(validMeshes);

  const backends = [];
  const failFactory = async () => { throw new Error('No 3D backend'); };

  await host.render(
    h(sdk.CadViewport, {
      meshes: validMeshes,
      fallbackTo2D: true,
      width: 420,
      height: 300,
      createViewer: failFactory,
      onBackendChange: b => backends.push(b),
    }),
  );
  await React.act(async () => { await Promise.resolve(); });

  const hostEl = host.container.querySelector('[data-cad-viewport="host"]');
  assert.equal(hostEl?.getAttribute('data-cad-viewport-status'), 'fallback-2d');
  assert.equal(hostEl?.getAttribute('data-cad-viewport-backend'), '2d-svg');
  assert.deepEqual(backends, ['2d-svg']);

  // Now update meshes to an invalid payload whose renderDisplayMeshesSvg throws
  await host.render(
    h(sdk.CadViewport, {
      meshes: makeInvalidMeshes(),
      fallbackTo2D: true,
      width: 420,
      height: 300,
      createViewer: failFactory,
      onBackendChange: b => backends.push(b),
    }),
  );
  await React.act(async () => { await Promise.resolve(); });

  assert.equal(hostEl?.getAttribute('data-cad-viewport-status'), 'error');
  assert.equal(hostEl?.getAttribute('data-cad-viewport-backend'), 'none');
  assert.deepEqual(backends, ['2d-svg', 'none']);
  assert.equal(host.container.querySelector('[data-cad-viewport-fallback="2d"]'), null);
  assert.ok(host.container.querySelector('[data-cad-viewport-error="true"] button'));
});

test('#3899: CadViewport demotes 2d-hlr fallback to error UI + onBackendChange("none") when CadDrawing HLR projection fails', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts');
  const host = mount(t);

  // Corrupt snapshot with malformed brep that throws during HLR projection (and has empty meshes prop override)
  const brokenSnapshot = {
    outputs: [{ id: 'broken', brep: { bodies: [{ shells: [{ faces: [null] }] }] } }],
  };
  const backends = [];
  const failFactory = async () => { throw new Error('WebGPU unavailable'); };

  await host.render(
    h(sdk.CadViewport, {
      snapshot: brokenSnapshot,
      meshes: makeInvalidMeshes(),
      fallbackTo2D: true,
      width: 400,
      height: 300,
      createViewer: failFactory,
      onBackendChange: b => backends.push(b),
    }),
  );
  await React.act(async () => { await Promise.resolve(); });
  await React.act(async () => { await Promise.resolve(); });

  const hostEl = host.container.querySelector('[data-cad-viewport="host"]');
  assert.equal(hostEl?.getAttribute('data-cad-viewport-status'), 'error');
  assert.equal(hostEl?.getAttribute('data-cad-viewport-backend'), 'none');
  assert.equal(backends[backends.length - 1], 'none');
  assert.equal(host.container.querySelector('[data-cad-viewport-fallback="2d"]'), null);
  assert.ok(host.container.querySelector('[data-cad-viewport-error="true"] button'));
});

test('#6282: ViewportHlrFallback rejects non-finite dimensions and CadViewport sanitizes Infinity/NaN fallback sizes', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts');
  const fallbackMod = await loadSource(t, 'src/sdk-viewport-hlr-fallback.tsx');
  const dsl = await loadSource(t, 'src/dsl.ts');
  const host = mount(t);

  const snapshot = dsl.evaluateCadElement(h(dsl.Box, { id: 'b_6282', width: 20, depth: 15, height: 10 }));

  for (const [badW, badH] of [[Infinity, 300], [NaN, 300], [400, -10], [400, Infinity]]) {
    const errs = [];
    await host.render(
      h(fallbackMod.ViewportHlrFallback, {
        snapshot,
        view: 'iso',
        width: badW,
        height: badH,
        onError: err => errs.push(err),
      }),
    );
    await React.act(async () => { await Promise.resolve(); });
    assert.equal(errs.length, 1, `expected onError for invalid dimensions (${badW}, ${badH})`);
    assert.ok(errs[0] instanceof RangeError, `expected RangeError, got ${errs[0]?.name}`);
    assert.equal(host.container.querySelector('svg'), null, 'must never emit malformed <svg width="Infinity|NaN">');
    assert.equal(host.container.querySelector('[data-cad-drawing="ready"]'), null);
  }

  // CadViewport sanitizes non-finite width/height to finite positive fallback dimensions
  await host.render(
    h(sdk.CadViewport, {
      snapshot,
      fallbackTo2D: true,
      width: Infinity,
      height: NaN,
      createViewer: async () => { throw new Error('WebGPU unavailable'); },
    }),
  );
  await React.act(async () => { await Promise.resolve(); });
  const svg = host.container.querySelector('[data-cad-viewport-fallback="2d"] svg');
  assert.ok(svg, 'expected sanitized 2D HLR fallback SVG');
  assert.equal(svg.getAttribute('width'), '480');
  assert.equal(svg.getAttribute('height'), '360');
});
