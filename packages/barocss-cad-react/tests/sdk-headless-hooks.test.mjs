/**
 * Tests for `@barocss/cad-react/sdk` Phase 2 (#1702):
 * - `useCadParameters` (clamping, dirty tracking, batch updates, reset/resetAll)
 * - `useCadSection` (axis presets, custom normal normalization, flip, NaN guard, clipPlane output)
 * - `useCadMeasure` (alternating pickPoint A -> B -> new A, mm/in formatting, delta/midpoint, NaN guard)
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

test('useCadParameters clamps values, tracks dirty state, and supports per-parameter and full reset', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts');
  const { useCadDocument, useCadParameters } = sdk;
  let paramsApi;

  const initialDoc = {
    schemaVersion: 1,
    parameters: { width: 40, thickness: 6 },
    features: [],
  };
  const defs = [
    { name: 'width', label: 'Width', min: 10, max: 100, step: 1, unit: 'mm' },
    { name: 'thickness', label: 'Thickness', min: 2, max: 20, step: 0.5, unit: 'mm' },
  ];

  function Harness() {
    const doc = useCadDocument(initialDoc, { autoEvaluate: false });
    paramsApi = useCadParameters(doc, defs);
    return h('div', null, `${paramsApi.values.width}x${paramsApi.values.thickness}`);
  }

  const m = mount(t);
  await m.render(h(Harness));
  assert.equal(paramsApi.hasChanges, false);
  assert.equal(paramsApi.entries.length, 2);
  assert.equal(paramsApi.entries[0].value, 40);
  assert.equal(paramsApi.entries[0].dirty, false);

  // Clamping above max and ignoring NaN
  await React.act(async () => {
    paramsApi.set('width', 250);
    paramsApi.set('thickness', Number.NaN);
  });
  assert.equal(paramsApi.values.width, 100);
  assert.equal(paramsApi.values.thickness, 6);
  assert.equal(paramsApi.hasChanges, true);
  assert.equal(paramsApi.entries[0].dirty, true);

  // Batch update with lower clamping
  await React.act(async () => {
    paramsApi.setMany({ width: 55, thickness: 0.5 });
  });
  assert.equal(paramsApi.values.width, 55);
  assert.equal(paramsApi.values.thickness, 2);

  // Single reset + resetAll
  await React.act(async () => paramsApi.reset('width'));
  assert.equal(paramsApi.values.width, 40);
  assert.equal(paramsApi.values.thickness, 2);
  assert.equal(paramsApi.hasChanges, true);

  await React.act(async () => paramsApi.resetAll());
  assert.equal(paramsApi.values.width, 40);
  assert.equal(paramsApi.values.thickness, 6);
  assert.equal(paramsApi.hasChanges, false);
});

test('useCadSection manages axis presets, custom normalized vectors, flipping, and finite guards', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts');
  const { useCadSection } = sdk;
  let sectionApi;

  function Harness() {
    sectionApi = useCadSection({ axis: 'z', offset: 5 });
    return h('div', null, sectionApi.enabled ? 'on' : 'off');
  }

  const m = mount(t);
  await m.render(h(Harness));
  assert.equal(sectionApi.enabled, false);
  assert.equal(sectionApi.clipPlane, null);

  await React.act(async () => sectionApi.toggle());
  assert.equal(sectionApi.enabled, true);
  assert.deepEqual(sectionApi.clipPlane, { normal: [0, 0, 1], offset: 5, cap: true });

  await React.act(async () => sectionApi.flip());
  assert.deepEqual(sectionApi.clipPlane, { normal: [-0, -0, -1], offset: -5, cap: true });

  await React.act(async () => {
    sectionApi.setAxis('x');
    sectionApi.setOffset(12);
    sectionApi.setCap(false);
  });
  assert.equal(sectionApi.axis, 'x');
  assert.equal(sectionApi.flipped, false);
  assert.deepEqual(sectionApi.clipPlane, { normal: [1, 0, 0], offset: 12, cap: false });

  // Custom normal normalizes cleanly; invalid zero/NaN inputs are ignored
  await React.act(async () => {
    sectionApi.setNormal([3, 4, 0]);
    sectionApi.setNormal([0, 0, 0]);
    sectionApi.setOffset(Number.POSITIVE_INFINITY);
  });
  assert.equal(sectionApi.axis, 'custom');
  assert.ok(Math.abs(sectionApi.normal[0] - 0.6) < 1e-9);
  assert.ok(Math.abs(sectionApi.normal[1] - 0.8) < 1e-9);
  assert.equal(sectionApi.offset, 12);

  await React.act(async () => sectionApi.reset());
  assert.equal(sectionApi.enabled, false);
  assert.equal(sectionApi.axis, 'z');
  assert.equal(sectionApi.offset, 5);
  assert.equal(sectionApi.clipPlane, null);
});

test('useCadMeasure computes 3D distance, delta, midpoint, and unit formatting with A -> B -> new A picking', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts');
  const { useCadMeasure } = sdk;
  let measureApi;

  function Harness() {
    measureApi = useCadMeasure({ precision: 2 });
    return h('div', null, measureApi.result?.formatted ?? 'none');
  }

  const m = mount(t);
  await m.render(h(Harness));
  assert.equal(measureApi.result, null);

  // Pick A -> then B
  await React.act(async () => {
    measureApi.pickPoint({ pointMM: [0, 0, 0], label: 'Origin' });
  });
  assert.equal(measureApi.result, null);
  assert.deepEqual(measureApi.pointA?.pointMM, [0, 0, 0]);

  await React.act(async () => {
    measureApi.pickPoint({ pointMM: [30, 40, 0], label: 'Corner' });
  });
  assert.ok(measureApi.result);
  assert.equal(measureApi.result.distanceMM, 50);
  assert.deepEqual(measureApi.result.deltaMM, [30, 40, 0]);
  assert.deepEqual(measureApi.result.midpointMM, [15, 20, 0]);
  assert.equal(measureApi.result.formatted, '50.00 mm');

  // Switch unit to inches
  await React.act(async () => measureApi.setUnit('in'));
  assert.equal(measureApi.result.formatted, `${(50 / 25.4).toFixed(2)} in`);

  // Third pick starts a fresh measurement pair; non-finite point is ignored
  await React.act(async () => {
    measureApi.pickPoint({ pointMM: [Number.NaN, 0, 0] });
  });
  assert.equal(measureApi.result?.distanceMM, 50);

  await React.act(async () => {
    measureApi.pickPoint({ pointMM: [10, 10, 10] });
  });
  assert.equal(measureApi.result, null);
  assert.deepEqual(measureApi.pointA?.pointMM, [10, 10, 10]);
  assert.equal(measureApi.pointB, null);

  await React.act(async () => measureApi.clear());
  assert.equal(measureApi.pointA, null);
  assert.equal(measureApi.pointB, null);
});
