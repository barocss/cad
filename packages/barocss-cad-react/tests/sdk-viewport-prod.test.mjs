/**
 * Production-readiness tests for `@barocss/cad-react` (#2878):
 * - Publish manifest contract (`private: false`, clean `files`, public `publishConfig`)
 * - `<CadViewport />` automatic 2D HLR fallback when WebGPU fails and `snapshot` is supplied
 * - `<CadViewport />` accessible error fallback & retry when no 2D fallback applies
 * - `<CadViewport />` zero WebGPU context teardown when `interactive` or `background` changes
 * - `<CadViewport />` `autoFit` on initial load and declarative `onPick`
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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

test('@barocss/cad-react package.json is publish-ready without shipping raw src/ (#2878)', () => {
  const pkgPath = resolve(import.meta.dirname, '..', 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.private, false, 'package must not be private when publishConfig is public');
  assert.equal(pkg.publishConfig?.access, 'public');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('dist'), 'files must include dist');
  assert.equal(pkg.files.includes('src'), false, 'published package should not bundle raw src/ alongside dist/');
});

test('<CadViewport /> automatically renders 2D HLR fallback on WebGPU failure when snapshot is present (#2878)', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const host = mount(t);

  const snapshot = dsl.evaluateCadElement(h(dsl.Box, { id: 'b1', width: 30, depth: 20, height: 10 }));
  const errors = [];
  let attempts = 0;

  await host.render(
    h(sdk.CadViewport, {
      snapshot,
      width: 480,
      height: 360,
      createViewer: async () => {
        attempts += 1;
        throw new Error('WebGPU is not available in this browser');
      },
      onError: err => errors.push(err.message),
    }),
  );
  await React.act(async () => { await Promise.resolve(); });

  assert.equal(attempts, 1);
  assert.equal(errors.length, 1);
  const hostEl = host.container.querySelector('[data-cad-viewport="host"]');
  assert.equal(hostEl?.getAttribute('data-cad-viewport-status'), 'fallback-2d');
  const fallbackEl = host.container.querySelector('[data-cad-viewport-fallback="2d"]');
  assert.ok(fallbackEl, 'expected automatic 2D HLR fallback wrapper');
  assert.ok(fallbackEl.querySelector('svg'), 'expected rendered 2D HLR SVG inside fallback');
});

test('<CadViewport /> renders accessible alert fallback with retry when fallbackTo2D is disabled (#2878)', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const host = mount(t);

  let attempts = 0;
  await host.render(
    h(sdk.CadViewport, {
      width: 400,
      height: 300,
      fallbackTo2D: false,
      createViewer: async () => {
        attempts += 1;
        throw new Error('No WebGPU adapter');
      },
    }),
  );
  await React.act(async () => { await Promise.resolve(); });

  assert.equal(attempts, 1);
  const alertEl = host.container.querySelector('[role="alert"]');
  assert.ok(alertEl, 'expected role=alert error fallback');
  assert.match(alertEl.textContent ?? '', /No WebGPU adapter/);

  const retryBtn = alertEl.querySelector('button');
  assert.ok(retryBtn, 'expected Retry 3D button');
  await React.act(async () => {
    retryBtn.click();
    await Promise.resolve();
  });
  assert.equal(attempts, 2, 'clicking Retry 3D should retry viewer creation');
});

test('<CadViewport /> avoids recreating WebGPU context on interactive/background changes and runs autoFit once (#2878)', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const host = mount(t);

  const snapshot = dsl.evaluateCadElement(h(dsl.Box, { id: 'cube', width: 20, depth: 20, height: 20 }));
  const events = [];
  let createCalls = 0;
  let fitCalls = 0;

  const makeViewer = async () => {
    createCalls += 1;
    return {
      attachPointerControls() {
        events.push('attachPointer');
        return { dispose: () => events.push('disposePointer') };
      },
      attachKeyboardControls() {
        events.push('attachKeyboard');
        return { dispose: () => events.push('disposeKeyboard') };
      },
      loadDisplayMeshes() { events.push('loadMeshes'); },
      fit() { fitCalls += 1; events.push('fit'); },
      setBackground(bg) { events.push(`bg:${bg.join(',')}`); },
      resize() {},
      dispose() { events.push('disposeViewer'); },
    };
  };

  await host.render(
    h(sdk.CadViewport, {
      snapshot,
      width: 640,
      height: 480,
      background: [0.1, 0.1, 0.1],
      interactive: true,
      createViewer: makeViewer,
    }),
  );
  await React.act(async () => { await Promise.resolve(); });
  assert.equal(createCalls, 1);
  assert.equal(fitCalls, 1, 'autoFit should frame geometry on initial load');

  // Toggle interactive off and switch background theme -> zero viewer teardown/recreation!
  await host.render(
    h(sdk.CadViewport, {
      snapshot,
      width: 640,
      height: 480,
      background: [0.95, 0.96, 0.98],
      interactive: false,
      createViewer: makeViewer,
    }),
  );
  await React.act(async () => { await Promise.resolve(); });
  assert.equal(createCalls, 1, 'changing interactive/background must not recreate WebGPU viewer');
  assert.ok(events.includes('disposePointer'), 'disabling interactive should cleanly detach pointer controls');
  assert.ok(events.includes('bg:0.95,0.96,0.98'), 'setBackground should update live when supported');
  assert.equal(events.includes('disposeViewer'), false, 'viewer must remain alive across theme/interactive toggles');
});

test('CadViewport defaults snapshot display meshes to production budget and forwards explicit budget overrides (#2905)', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const host = mount(t);
  const snapshot = dsl.evaluateCadElement(h(dsl.Box, { id: 'b1', width: 30, depth: 20, height: 10 }));
  assert.equal(sdk.snapshotToDisplayMeshes(snapshot, 1).budget, undefined);
  assert.equal(sdk.snapshotToDisplayMeshes(snapshot, 1, undefined, 'production').budget, 'production');

  const loaded = [];
  const makeViewer = async () => ({
    loadDisplayMeshes(input) { loaded.push(input); },
    fit() {},
    attachPointerControls() { return { dispose() {} }; },
    attachKeyboardControls() { return { dispose() {} }; },
    setBackground() {},
    resize() {},
    dispose() {},
  });

  await host.render(
    h(sdk.CadViewport, { snapshot, width: 400, height: 300, createViewer: makeViewer }),
  );
  await React.act(async () => { await Promise.resolve(); });
  assert.equal(loaded.at(-1)?.budget, 'production', 'default CadViewport should opt into production display mesh budget');

  await host.render(
    h(sdk.CadViewport, { snapshot, budget: 'bounded', width: 400, height: 300, createViewer: makeViewer }),
  );
  await React.act(async () => { await Promise.resolve(); });
  assert.equal(loaded.at(-1)?.budget, 'bounded', 'explicit budget override should propagate to loadDisplayMeshes');
});
