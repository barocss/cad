/**
 * Tests for `@barocss/cad-react` Phase 3 (#1702):
 * - Bidirectional JSX DSL ↔ parameter binding (`extractDslParameters`, `bindDslParameters`, `serializeDslParametersSnippet`)
 * - Parameter metadata derivation (`inferCadParameterUnit`, `deriveCadParameterBounds`, `deriveCadParameterDefinitions`)
 * - `<CadParameterPanel />` & `<CadEmbed />` interactive rendering, 2D HLR fallback, view switching, and live parameter sync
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

function buildParametricBracket(dsl) {
  const { Part, Box, Cylinder, Union, Translate, param } = dsl;
  return h(
    Part,
    {
      units: 'mm',
      parameters: {
        plateWidth: 100,
        plateDepth: 60,
        plateHeight: 12,
        bossRadius: 16,
        bossHeight: 28,
        bolt_count: 4,
        draft_angle: 5,
      },
    },
    h(
      Union,
      { id: 'bracket' },
      h(Box, {
        id: 'plate',
        width: param('plateWidth'),
        depth: param('plateDepth'),
        height: param('plateHeight'),
      }),
      h(
        Translate,
        { id: 'boss-pos', offset: [50, 30, 0] },
        h(Cylinder, {
          id: 'boss',
          radius: param('bossRadius'),
          height: param('bossHeight'),
        }),
      ),
    ),
  );
}

test('inferCadParameterUnit and deriveCadParameterDefinitions produce units and slider bounds', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');
  assert.equal(dsl.inferCadParameterUnit('plateWidth'), 'mm');
  assert.equal(dsl.inferCadParameterUnit('bolt_count'), '');
  assert.equal(dsl.inferCadParameterUnit('draft_angle'), '°');
  assert.equal(dsl.inferCadParameterUnit('scale_ratio'), '×');

  const defs = dsl.deriveCadParameterDefinitions(
    { plateWidth: 100, bolt_count: 4, draft_angle: 10, scale_ratio: 1.5 },
    [{ name: 'plateWidth', label: 'Plate Width', min: 40, max: 200 }],
  );
  assert.equal(defs.length, 4);
  assert.equal(defs[0].name, 'plateWidth');
  assert.equal(defs[0].label, 'Plate Width');
  assert.equal(defs[0].min, 40);
  assert.equal(defs[0].max, 200);
  assert.equal(defs[0].unit, 'mm');

  const countDef = defs.find(d => d.name === 'bolt_count');
  assert.equal(countDef.step, 1);
  assert.equal(countDef.unit, undefined);

  const angleDef = defs.find(d => d.name === 'draft_angle');
  assert.equal(angleDef.unit, '°');
  assert.equal(angleDef.max, 180);

  const ratioDef = defs.find(d => d.name === 'scale_ratio');
  assert.equal(ratioDef.unit, '×');
});

test('extractDslParameters, bindDslParameters, and serializeDslParametersSnippet support two-way JSX DSL sync', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');
  const el = buildParametricBracket(dsl);

  const extracted = dsl.extractDslParameters(el);
  assert.equal(extracted.parameters.plateWidth, 100);
  assert.equal(extracted.parameters.bossHeight, 28);
  assert.equal(extracted.definitions.length, 7);

  const bound = dsl.bindDslParameters(el, {
    bossHeight: 44,
    plateWidth: 120,
    ignoredNaN: Number.NaN,
  });
  assert.deepEqual(bound.changedKeys, ['bossHeight', 'plateWidth']);
  assert.equal(bound.parameters.bossHeight, 44);
  assert.equal(bound.parameters.plateWidth, 120);
  // Original extracted parameters remain untouched
  assert.equal(extracted.parameters.bossHeight, 28);

  const inlineSnippet = dsl.serializeDslParametersSnippet(
    { width: 120, bossRadius: 24.5, 'hole-size': 8 },
    { format: 'inline' },
  );
  assert.equal(inlineSnippet, 'parameters={{ width: 120, bossRadius: 24.5, "hole-size": 8 }}');

  const multiSnippet = dsl.serializeDslParametersSnippet({ width: 120 });
  assert.equal(multiSnippet, 'parameters={{\n  width: 120,\n}}');
});

test('CadEmbed renders JSX DSL in 2D HLR fallback mode, switches views, and updates geometry via CadParameterPanel', async t => {
  const dsl = await loadSource(t, 'src/dsl.ts');
  const sdk = await loadSource(t, 'src/sdk.ts');
  const { CadEmbed } = sdk;
  const { container, render } = mount(t);

  const element = buildParametricBracket(dsl);
  const paramEvents = [];
  const snapshots = [];

  await render(
    h(CadEmbed, {
      element,
      mode: 'auto',
      drawingView: 'iso',
      drawingWidth: 420,
      drawingHeight: 300,
      parameterDefinitions: [
        { name: 'plateWidth', label: 'Plate Width', min: 60, max: 160, step: 2, unit: 'mm' },
        { name: 'bossRadius', label: 'Boss Radius', min: 10, max: 26, step: 1, unit: 'mm' },
        { name: 'bossHeight', label: 'Boss Height', min: 16, max: 52, step: 2, unit: 'mm' },
      ],
      onParametersChange: p => paramEvents.push(p),
      onSnapshotChange: s => snapshots.push(s),
    }),
  );

  // WebGPU is unavailable in JSDOM -> automatically falls back to 2D HLR mode
  const rootEl = container.querySelector('[data-testid="cad-embed"]');
  assert.ok(rootEl);
  assert.equal(rootEl.getAttribute('data-cad-embed-mode'), '2d');
  assert.ok(container.querySelector('[data-testid="cad-embed-2d"] svg'), 'renders live HLR SVG');
  assert.ok(container.querySelector('[data-testid="cad-parameter-panel"]'), 'renders CadParameterPanel');

  // Verify initial evaluated snapshot exists
  const initialSnap = snapshots.at(-1);
  assert.ok(initialSnap && initialSnap.outputs.length > 0);
  const initialOutput = container.querySelector('[data-cad-parameter-value="bossHeight"]');
  assert.equal(initialOutput.textContent, '28 mm');

  // Switch drawing view to 4-View
  const fourViewBtn = container.querySelector('[data-embed-view="four"]');
  assert.ok(fourViewBtn);
  await React.act(async () => {
    fourViewBtn.click();
  });
  assert.equal(fourViewBtn.getAttribute('aria-selected'), 'true');
  const fourViewSvg = container.querySelector('[data-testid="cad-embed-2d"] svg');
  assert.ok(fourViewSvg);

  // Adjust Boss Height slider from 28 -> 46 mm via React's bound onChange handler (JSDOM range event bridge)
  const slider = container.querySelector('input[aria-label="Adjust Boss Height"]');
  assert.ok(slider);
  const reactPropsKey = Object.keys(slider).find(k => k.startsWith('__reactProps$'));
  assert.ok(reactPropsKey, 'slider exposes React props in JSDOM');
  await React.act(async () => {
    slider.value = '46';
    slider[reactPropsKey].onChange({ currentTarget: slider, target: slider });
  });

  assert.equal(container.querySelector('[data-cad-parameter-value="bossHeight"]').textContent, '46 mm');
  assert.equal(
    container.querySelector('[data-cad-parameter="bossHeight"]').getAttribute('data-dirty'),
    'true',
  );
  assert.equal(paramEvents.at(-1).bossHeight, 46);
  assert.ok(container.querySelector('[data-testid="cad-param-reset-all"]'), 'shows Reset All when dirty');

  // Click Reset All -> restores default 28 mm
  await React.act(async () => {
    container.querySelector('[data-testid="cad-param-reset-all"]').click();
  });
  assert.equal(container.querySelector('[data-cad-parameter-value="bossHeight"]').textContent, '28 mm');
  assert.equal(container.querySelector('[data-testid="cad-param-reset-all"]'), null);
});

test('CadEmbed with renderer="auto" or allowUrlRendererParam mounts 3D CadViewport even when WebGPU is absent', async t => {
  const prevCanvasCtor = globalThis.HTMLCanvasElement;
  const prevGetContext = dom.window.HTMLCanvasElement.prototype.getContext;
  globalThis.HTMLCanvasElement = dom.window.HTMLCanvasElement;
  dom.window.HTMLCanvasElement.prototype.getContext = function getContextStub(type) {
    if (type !== '2d') return null;
    const canvas = this;
    return {
      canvas,
      imageSmoothingEnabled: true,
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      globalAlpha: 1,
      save() {},
      restore() {},
      setTransform() {},
      scale() {},
      clearRect() {},
      fillRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      closePath() {},
      stroke() {},
      fill() {},
      fillText() {},
      strokeText() {},
      measureText(text) { return { width: String(text).length * 7 }; },
      createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
      putImageData() {},
      drawImage() {},
    };
  };
  t.after(() => {
    dom.window.HTMLCanvasElement.prototype.getContext = prevGetContext;
    if (prevCanvasCtor === undefined) delete globalThis.HTMLCanvasElement;
    else globalThis.HTMLCanvasElement = prevCanvasCtor;
  });

  const dsl = await loadSource(t, 'src/dsl.ts');
  const sdk = await loadSource(t, 'src/sdk.ts');
  const { CadEmbed } = sdk;
  const element = buildParametricBracket(dsl);

  for (const props of [{ renderer: 'auto' }, { allowUrlRendererParam: true }]) {
    const { container, render } = mount(t);
    await render(
      h(CadEmbed, {
        element,
        mode: 'auto',
        ...props,
      }),
    );
    await React.act(async () => {
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 10));
    });

    const rootEl = container.querySelector('[data-testid="cad-embed"]');
    assert.ok(rootEl, 'renders cad-embed root');
    assert.equal(
      rootEl.getAttribute('data-cad-embed-mode'),
      '3d',
      `expected 3d mode for ${JSON.stringify(props)} when WebGPU is unavailable`,
    );
    assert.ok(
      container.querySelector('[data-testid="cad-embed-3d"]'),
      `expected cad-embed-3d container for ${JSON.stringify(props)}`,
    );
    const viewportHost = container.querySelector('[data-cad-viewport="host"]');
    assert.ok(viewportHost, 'mounts CadViewport host inside cad-embed-3d');
    assert.equal(
      viewportHost.getAttribute('data-cad-viewport-backend'),
      'cpu',
      `expected WebGPU-less auto degradation to reach cpu backend for ${JSON.stringify(props)}`,
    );
  }
});
