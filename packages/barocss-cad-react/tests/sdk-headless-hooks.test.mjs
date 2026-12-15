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

test('#3833: useCadMeasure safely normalizes negative, >20, fractional, and non-finite precision without RangeError', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts');
  const { useCadMeasure } = sdk;
  let measureApi;

  function Harness({ precision }) {
    measureApi = useCadMeasure({ precision });
    return h('div', null, measureApi.result?.formatted ?? 'none');
  }

  const m = mount(t);
  await m.render(h(Harness, { precision: -1 }));
  await React.act(async () => {
    measureApi.pickPoint({ pointMM: [0, 0, 0] });
    measureApi.pickPoint({ pointMM: [10, 0, 0] });
  });
  assert.equal(measureApi.result?.distanceMM, 10);
  assert.equal(measureApi.result?.formatted, '10 mm');

  for (const [precision, expected] of [
    [-100, '10 mm'],
    [0, '10 mm'],
    [2.9, '10.00 mm'],
    [25, `${(10).toFixed(20)} mm`],
    [101, `${(10).toFixed(20)} mm`],
    [Number.NaN, '10.000 mm'],
    [Number.POSITIVE_INFINITY, '10.000 mm'],
    [Number.NEGATIVE_INFINITY, '10.000 mm'],
    [undefined, '10.000 mm'],
  ]) {
    await m.render(h(Harness, { precision }));
    assert.equal(
      measureApi.result?.formatted,
      expected,
      `precision=${String(precision)} formatted=${measureApi.result?.formatted} vs ${expected}`,
    );
  }
});

test('#3833: useCadParameters synchronizes defaults across document swaps and never re-injects stale keys on resetAll/reset', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts');
  const { useCadDocument, useCadParameters } = sdk;
  let docApi;
  let paramsApi;

  const partA = {
    schemaVersion: 1,
    parameters: { width: 10, depth: 20 },
    features: [{ id: 'partA_box', kind: 'box' }],
  };
  const partB = {
    schemaVersion: 1,
    parameters: { radius: 5 },
    features: [{ id: 'partB_cyl', kind: 'cylinder' }],
  };
  const partC = {
    schemaVersion: 1,
    parameters: { radius: 18, height: 42 },
    features: [{ id: 'partC_boss', kind: 'extrude' }],
  };

  function Harness() {
    docApi = useCadDocument(partA, { autoEvaluate: false });
    paramsApi = useCadParameters(docApi);
    return h('div', null, JSON.stringify(paramsApi.values));
  }

  const m = mount(t);
  await m.render(h(React.StrictMode, null, h(Harness)));
  assert.deepEqual(paramsApi.values, { width: 10, depth: 20 });
  assert.equal(paramsApi.hasChanges, false);

  // Edit Part A then swap to disjoint Part B via doc.reset(partB)
  await React.act(async () => {
    paramsApi.set('width', 35);
  });
  assert.equal(paramsApi.hasChanges, true);

  await React.act(async () => {
    docApi.reset(partB);
  });
  assert.deepEqual(paramsApi.values, { radius: 5 });
  assert.equal(paramsApi.hasChanges, false);
  assert.deepEqual(paramsApi.entries.map(e => [e.name, e.value, e.defaultValue, e.dirty]), [
    ['radius', 5, 5, false],
  ]);

  // Edit Part B, call stale reset('width') and resetAll(): Part B MUST NOT be polluted with old Part A keys!
  await React.act(async () => {
    paramsApi.set('radius', 12);
  });
  assert.equal(paramsApi.values.radius, 12);
  assert.equal(paramsApi.hasChanges, true);

  await React.act(async () => {
    paramsApi.reset('width');
  });
  assert.equal('width' in docApi.document.parameters, false);
  assert.equal('depth' in docApi.document.parameters, false);

  await React.act(async () => {
    paramsApi.resetAll();
  });
  assert.deepEqual(docApi.document.parameters, { radius: 5 });
  assert.equal(paramsApi.hasChanges, false);

  // Swap from Part B to distinct Part C sharing key name 'radius' with a new baseline value (18)
  await React.act(async () => {
    paramsApi.set('radius', 9);
  });
  await React.act(async () => {
    docApi.reset(partC);
  });
  assert.deepEqual(paramsApi.values, { radius: 18, height: 42 });
  assert.equal(paramsApi.hasChanges, false);

  await React.act(async () => {
    paramsApi.set('radius', 24);
  });
  assert.equal(paramsApi.hasChanges, true);
  await React.act(async () => {
    paramsApi.resetAll();
  });
  assert.deepEqual(docApi.document.parameters, { radius: 18, height: 42 });
  assert.equal(paramsApi.hasChanges, false);
});

test('#3833: useCadParameters normalizes inverted min > max bounds and ignores non-finite defaultValue', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts');
  const { useCadDocument, useCadParameters } = sdk;
  let paramsApi;

  const initialDoc = {
    schemaVersion: 1,
    parameters: { width: 50, fillet: 4 },
    features: [],
  };
  const defs = [
    { name: 'width', label: 'Width', min: 100, max: 10, defaultValue: Number.NaN },
    { name: 'fillet', label: 'Fillet', min: 10, max: 2 },
  ];

  function Harness() {
    const doc = useCadDocument(initialDoc, { autoEvaluate: false });
    paramsApi = useCadParameters(doc, defs);
    return h('div', null, `${paramsApi.values.width},${paramsApi.values.fillet}`);
  }

  const m = mount(t);
  await m.render(h(Harness));
  assert.equal(paramsApi.entries[0].min, 10);
  assert.equal(paramsApi.entries[0].max, 100);
  assert.equal(paramsApi.entries[0].defaultValue, 50);
  assert.equal(paramsApi.entries[0].dirty, false);
  assert.equal(paramsApi.entries[1].min, 2);
  assert.equal(paramsApi.entries[1].max, 10);

  // Mid-range value stays intact; out-of-range values clamp to [10, 100] and [2, 10]
  await React.act(async () => {
    paramsApi.set('width', 65);
    paramsApi.set('fillet', 0.5);
  });
  assert.equal(paramsApi.values.width, 65);
  assert.equal(paramsApi.values.fillet, 2);

  await React.act(async () => {
    paramsApi.setMany({ width: 5, fillet: 99 });
  });
  assert.equal(paramsApi.values.width, 10);
  assert.equal(paramsApi.values.fillet, 10);

  await React.act(async () => {
    paramsApi.set('width', 250);
  });
  assert.equal(paramsApi.values.width, 100);

  await React.act(async () => {
    paramsApi.resetAll();
  });
  assert.deepEqual(paramsApi.values, { width: 50, fillet: 4 });
  assert.equal(paramsApi.hasChanges, false);
});

test('#4092: useSixDofNavigation ignores stale async dispose() callbacks on host switch, resets state on host=null, and stays silent after unmount', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts');
  const { useSixDofNavigation } = sdk;

  let resolveCloseA;
  const devA = {
    vendorId: 0x256f,
    productId: 0xc635,
    productName: 'Device A',
    opened: false,
    collections: [{ usagePage: 0x01, usage: 0x08 }],
    async open() { devA.opened = true; },
    close() {
      return new Promise(resolve => {
        resolveCloseA = () => {
          devA.opened = false;
          resolve();
        };
      });
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const devB = {
    vendorId: 0x256f,
    productId: 0xc636,
    productName: 'Device B',
    opened: false,
    collections: [{ usagePage: 0x01, usage: 0x08 }],
    async open() { devB.opened = true; },
    async close() { devB.opened = false; },
    addEventListener() {},
    removeEventListener() {},
  };

  let activeDevList = [devA];
  const mockHid = {
    async getDevices() { return activeDevList; },
    addEventListener() {},
    removeEventListener() {},
  };

  const makeHost = () => {
    let cam = { eye: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fovY: 45, near: 0.01, far: 100 };
    return {
      getCamera: () => cam,
      setCamera: next => { cam = next; },
    };
  };
  const hostA = makeHost();
  const hostB = makeHost();

  let navApi;
  function Harness({ host }) {
    navApi = useSixDofNavigation({ host, hid: mockHid });
    return h('div', null, `${navApi.devices.map(d => d.name).join(',')}|${navApi.activeDeviceId ?? 'none'}`);
  }

  const m = mount(t);
  await m.render(h(Harness, { host: hostA }));
  await React.act(async () => {
    await navApi.connectWebHid();
  });
  assert.equal(navApi.devices.length, 1);
  assert.equal(navApi.devices[0].name, 'Device A');

  // Switch hostA -> hostB while devA.close() is still pending
  activeDevList = [devB];
  await m.render(h(Harness, { host: hostB }));
  await React.act(async () => {
    await navApi.connectWebHid();
  });
  assert.equal(navApi.devices.length, 1);
  assert.equal(navApi.devices[0].name, 'Device B');

  // Now let stale ctrlA.dispose() finish — MUST NOT clobber ctrlB's devices state!
  await React.act(async () => {
    resolveCloseA();
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(navApi.devices.length, 1, 'stale ctrlA.dispose() must not wipe ctrlB devices');
  assert.equal(navApi.devices[0].name, 'Device B');

  // Switching host to null immediately clears devices / activeDeviceId / pivotIndicator
  await m.render(h(Harness, { host: null }));
  assert.deepEqual(navApi.devices, []);
  assert.equal(navApi.activeDeviceId, null);
  assert.equal(navApi.pivotIndicator.visible, false);
});
