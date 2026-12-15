/**
 * Regression & boundary sweep tests for `@barocss/cad-react` (#3974):
 * 1. Multi-body binary STL and ASCII STL export merges all bodies (snapshot.outputs & breps[]).
 * 2. `useCadExport.download` catches download-step exceptions, sets `error` state, and invokes `onError`.
 * 3. `<CadParameterPanel />` preserves negative slider values when `min` is omitted and normalizes
 *    inverted bounds & invalid `step` values.
 * 4. Package-wide guards: `useCadDocument`/`useCadWorkerDocument` `maxHistory <= 0`, `useCadParameters`
 *    prototype-key safety, and `serializeDslParametersSnippet` invalid `maxDecimals` clamping.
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

test('#3974 sdk-export: multi-body binary STL & ASCII STL merge ALL bodies from breps[] and snapshot.outputs', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');
  const { buildCadExportArtifact } = sdk;

  const docA = dsl.compileCadElement(h(dsl.Part, null, h(dsl.Box, { id: 'part_alpha', width: 10, depth: 10, height: 10 })));
  const docB = dsl.compileCadElement(h(dsl.Part, null, h(dsl.Box, { id: 'part_beta', width: 20, depth: 20, height: 20 })));
  const bodyA = cad.evaluateCadPart(docA).outputs[0].brep;
  const bodyB = cad.evaluateCadPart(docB).outputs[0].brep;

  const singleBin = buildCadExportArtifact({ brep: bodyA }, 'stl', { filename: 'single' });
  const singleTriCount = new DataView(singleBin.data.buffer, singleBin.data.byteOffset, singleBin.data.byteLength).getUint32(80, true);
  assert.ok(singleTriCount >= 12, `expected >= 12 triangles for single box, got ${singleTriCount}`);

  // breps: [bodyA, bodyB] -> binary STL must contain triangles from BOTH bodies
  const multiBin = buildCadExportArtifact({ breps: [bodyA, bodyB] }, 'stl', { filename: 'multi' });
  const multiTriCount = new DataView(multiBin.data.buffer, multiBin.data.byteOffset, multiBin.data.byteLength).getUint32(80, true);
  assert.equal(multiTriCount, singleTriCount * 2, `expected ${singleTriCount * 2} triangles for 2 boxes, got ${multiTriCount}`);
  assert.equal(multiBin.byteLength, 84 + 50 * multiTriCount);

  // snapshot.outputs with 2 outputs -> ASCII STL must contain facets from BOTH bodies
  const fakeSnapshot = {
    outputs: [
      { id: 'part_alpha', brep: bodyA },
      { id: 'part_beta', brep: bodyB },
    ],
  };
  const multiAscii = buildCadExportArtifact({ snapshot: fakeSnapshot }, 'stl-ascii', { filename: 'multi-ascii' });
  const asciiText = new TextDecoder().decode(multiAscii.data);
  const facetMatches = asciiText.match(/\bfacet normal\b/g) ?? [];
  assert.equal(facetMatches.length, singleTriCount * 2, `ASCII STL must contain all ${singleTriCount * 2} facets`);
  assert.ok(asciiText.includes('part_alpha'), 'ASCII STL should include first body group');
  assert.ok(asciiText.includes('part_beta'), 'ASCII STL should include second body group');

  // Invalid format or segmentsPerQuarter rejected cleanly
  assert.throws(() => buildCadExportArtifact({ brep: bodyA }, 'toString'), /Unsupported CAD export format/);
  for (const badSeg of [0, -4, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => buildCadExportArtifact({ brep: bodyA }, 'stl', { segmentsPerQuarter: badSeg }), /segmentsPerQuarter/);
  }
});

test('#3974 useCadExport.download catches download-step exceptions, sets error state, and calls onError', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const cad = await loadSource(t, '../barocss-cad/src/index.ts');
  const { useCadExport } = sdk;

  const origCreate = URL.createObjectURL;
  URL.createObjectURL = () => {
    throw new Error('Blob URL quota exceeded');
  };
  t.after(() => { URL.createObjectURL = origCreate; });

  const doc = dsl.compileCadElement(h(dsl.Part, null, h(dsl.Box, { id: 'block', width: 10, depth: 10, height: 10 })));
  const brep = cad.evaluateCadPart(doc).outputs[0].brep;
  const seenErrors = [];
  let api = null;

  function Harness() {
    api = useCadExport({ brep }, {
      filename: 'failing-download',
      onError: err => seenErrors.push(err.message),
    });
    return h('div', null, api.error ? api.error.message : 'ok');
  }

  const host = mount(t);
  await host.render(h(Harness));
  assert.equal(api.error, null);

  await React.act(async () => {
    assert.throws(() => api.download('stl'), /Blob URL quota exceeded/);
  });

  assert.equal(seenErrors.length, 1);
  assert.equal(seenErrors[0], 'Blob URL quota exceeded');
  assert.ok(api.error instanceof Error);
  assert.equal(api.error.message, 'Blob URL quota exceeded');
});

test('#3974 CadParameterPanel preserves negative values when min is omitted and normalizes inverted/invalid bounds', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const { CadParameterPanel } = sdk;

  const fakeParams = {
    entries: [
      // Omitted min with negative value: must NOT clamp to 0!
      { name: 'offset', label: 'Offset', value: -25, defaultValue: -25, dirty: false, unit: 'mm' },
      // Inverted min > max and non-positive step: must normalize cleanly!
      { name: 'angle', label: 'Angle', value: 15, defaultValue: 15, dirty: false, min: 90, max: -90, step: -5, unit: '°' },
      // Degenerate min === max and NaN step: must produce min < max and finite step > 0
      { name: 'pin', label: 'Pin', value: 10, defaultValue: 10, dirty: false, min: 10, max: 10, step: Number.NaN },
    ],
    values: { offset: -25, angle: 15, pin: 10 },
    hasChanges: false,
    set() {},
    setMany() {},
    reset() {},
    resetAll() {},
  };

  const host = mount(t);
  await host.render(h(CadParameterPanel, { parameters: fakeParams }));

  const offsetInput = host.container.querySelector('[data-cad-parameter="offset"] input[type="range"]');
  assert.ok(offsetInput);
  assert.ok(Number(offsetInput.min) <= -25, `expected offset min <= -25, got ${offsetInput.min}`);
  assert.ok(Number(offsetInput.max) >= 100, `expected offset max >= 100, got ${offsetInput.max}`);
  assert.equal(Number(offsetInput.value), -25, 'negative value must NOT be clamped to 0');

  const angleInput = host.container.querySelector('[data-cad-parameter="angle"] input[type="range"]');
  assert.ok(angleInput);
  assert.equal(Number(angleInput.min), -90);
  assert.equal(Number(angleInput.max), 90);
  assert.equal(Number(angleInput.step), 1);
  assert.equal(Number(angleInput.value), 15);

  const pinInput = host.container.querySelector('[data-cad-parameter="pin"] input[type="range"]');
  assert.ok(pinInput);
  assert.ok(Number(pinInput.max) > Number(pinInput.min), `expected max > min, got [${pinInput.min}, ${pinInput.max}]`);
  assert.equal(Number(pinInput.step), 1);
});

test('#3974 package sweep: maxHistory=0/-5, prototype parameter keys, and serializeDslParametersSnippet maxDecimals bounds', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const { useCadDocument, useCadWorkerDocument, useCadParameters, serializeDslParametersSnippet } = sdk;

  let syncDoc = null;
  let workerDoc = null;
  let paramApi = null;

  const emptyEvaluator = async () => ({ outputs: [] });

  function Harness() {
    syncDoc = useCadDocument(undefined, { maxHistory: 0, autoEvaluate: false });
    workerDoc = useCadWorkerDocument(undefined, { maxHistory: -5, autoEvaluate: false, evaluator: emptyEvaluator });
    paramApi = useCadParameters(syncDoc, [
      { name: 'toString', defaultValue: 5, step: -2 },
      { name: 'width', defaultValue: 20, step: 0.5 },
    ]);
    return h('div', null, `${syncDoc.historyLength}:${workerDoc.historyLength}`);
  }

  const host = mount(t);
  await host.render(h(Harness));

  await React.act(async () => {
    syncDoc.setParameter('width', 42);
    workerDoc.setParameter('width', 42);
  });

  // maxHistory <= 0 must retain 0 past entries (never leak 1 entry)
  assert.equal(syncDoc.historyLength, 0);
  assert.equal(syncDoc.canUndo, false);
  assert.equal(workerDoc.historyLength, 0);
  assert.equal(workerDoc.canUndo, false);

  // Prototype-key parameter name must read numeric default, NOT Object.prototype.toString function,
  // and invalid negative step must be omitted.
  const protoEntry = paramApi.entries.find(e => e.name === 'toString');
  assert.ok(protoEntry);
  assert.equal(protoEntry.value, 5);
  assert.equal(protoEntry.step, undefined);

  // serializeDslParametersSnippet clamps out-of-range/NaN maxDecimals without RangeError
  assert.equal(serializeDslParametersSnippet({ a: 1.23456 }, { maxDecimals: -10, format: 'inline' }), 'parameters={{ a: 1 }}');
  assert.equal(serializeDslParametersSnippet({ a: 1.5 }, { maxDecimals: 999, format: 'inline' }), 'parameters={{ a: 1.5 }}');
  assert.equal(serializeDslParametersSnippet({ a: 1.23456 }, { maxDecimals: Number.NaN, format: 'inline' }), 'parameters={{ a: 1.235 }}');
});
