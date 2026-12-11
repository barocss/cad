/**
 * Next.js App Router SSR safety, `'use client'` directive contract, `useCadExport`,
 * `<DrawingSheet />`, and `<CadViewport />` 2D SVG mesh fallback tests (#3362).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as React from 'react';
import { renderToString } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { loadSource } from './compile.mjs';

const h = React.createElement;
const pkgRoot = resolve(import.meta.dirname, '..');

test('Next.js App Router SSR: renderToString succeeds with zero DOM/window globals for all hooks & components (#3362)', async t => {
  assert.equal(typeof globalThis.window, 'undefined', 'SSR test must start without window');
  assert.equal(typeof globalThis.document, 'undefined', 'SSR test must start without document');

  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');

  const doc = dsl.compileCadElement(
    h(dsl.Box, { id: 'housing', width: 60, depth: 40, height: 20 }),
  );

  function ConfiguratorApp() {
    const cad = sdk.useCadDocument(doc);
    const params = sdk.useCadParameters(cad, [
      { name: 'width', label: 'Width', min: 10, max: 200, step: 5, unit: 'mm', defaultValue: 60 },
    ]);
    const sel = sdk.useCadSelection();
    const section = sdk.useCadSection({ initialAxis: 'z', initialOffset: 5 });
    const measure = sdk.useCadMeasure({ unit: 'mm' });
    const exporter = sdk.useCadExport({ snapshot: cad.snapshot }, { filename: 'Housing Bracket' });

    return h(
      sdk.CadErrorBoundary,
      null,
      h(
        'div',
        {
          'data-ssr-ok': 'true',
          'data-sel-count': sel.selection.length,
          'data-section-axis': section.axis,
          'data-measure-unit': measure.unit,
          'data-export-busy': String(exporter.busy),
        },
        h(sdk.CadViewport, { snapshot: cad.snapshot, width: 480, height: 320 }),
        h(sdk.CadParameterPanel, { parameters: params, title: 'Dimensions' }),
        h(sdk.DrawingSheet, {
          snapshot: cad.snapshot,
          sheet: 'A3',
          orientation: 'landscape',
          projectionAngle: 'third-angle',
          titleBlock: {
            title: 'Housing Bracket',
            partNumber: 'HB-1042',
            revision: 'B',
            material: 'Al 6061-T6',
            author: 'CAD SDK',
            date: '2026-12-11',
          },
          bom: [
            { item: 1, partNumber: 'HB-1042', description: 'Main Housing', material: 'Al 6061-T6', quantity: 1 },
          ],
        }),
        h(sdk.CadEmbed, { document: doc, mode: 'drawing', drawingView: 'iso' }),
      ),
    );
  }

  const html = renderToString(h(ConfiguratorApp));
  assert.ok(html.includes('data-ssr-ok="true"'));
  assert.ok(html.includes('data-cad-viewport="host"'));
  assert.ok(html.includes('data-cad-drawing-sheet="root"'));
  assert.ok(html.includes('HB-1042'));
  assert.ok(html.includes('Al 6061-T6'));
  assert.ok(html.includes('3RD ANGLE (ANSI)'));
  assert.ok(html.includes('<svg'), 'expected SSR-rendered HLR SVG inside DrawingSheet');
  assert.equal(sdk.triggerCadExportDownload({
    format: 'step',
    filename: 'test.step',
    mimeType: 'application/step',
    data: 'ISO-10303-21;',
    byteLength: 13,
    generatedAt: 0,
  }), false, 'triggerCadExportDownload must safely return false in SSR');
});

test('buildCadExportArtifact generates valid STEP, STL, ASCII STL, SVG, PDF, and DXF with sanitized filenames (#3362)', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const snapshot = dsl.evaluateCadElement(
    h(dsl.Box, { id: 'plate', width: 50, depth: 30, height: 10 }),
  );

  const opts = {
    filename: '../Motor Mount: Rev 2/A*',
    titleBlock: { title: 'Motor Mount', partNumber: 'MM-02', revision: 'A' },
  };

  const step = sdk.buildCadExportArtifact({ snapshot }, 'step', opts);
  assert.equal(step.format, 'step');
  assert.ok(step.filename.endsWith('.step') && !step.filename.includes('..') && !step.filename.includes('/'));
  assert.equal(typeof step.data, 'string');
  assert.ok(step.data.startsWith('ISO-10303-21;'));
  assert.ok(step.byteLength > 200);

  const stl = sdk.buildCadExportArtifact({ snapshot }, 'stl', opts);
  assert.equal(stl.format, 'stl');
  assert.ok(stl.data instanceof Uint8Array);
  assert.ok(stl.byteLength >= 84);

  const stlAscii = sdk.buildCadExportArtifact({ snapshot }, 'stl-ascii', opts);
  assert.equal(stlAscii.format, 'stl-ascii');
  assert.ok(stlAscii.data instanceof Uint8Array);
  assert.ok(new TextDecoder().decode(stlAscii.data).startsWith('solid '));

  const svg = sdk.buildCadExportArtifact({ snapshot }, 'svg', opts);
  assert.equal(svg.format, 'svg');
  assert.ok(typeof svg.data === 'string' && svg.data.includes('<svg'));

  const pdf = sdk.buildCadExportArtifact({ snapshot }, 'pdf', opts);
  assert.equal(pdf.format, 'pdf');
  assert.ok(pdf.data instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(pdf.data.subarray(0, 8)), '%PDF-1.4');

  const dxf = sdk.buildCadExportArtifact({ snapshot }, 'dxf', opts);
  assert.equal(dxf.format, 'dxf');
  assert.ok(typeof dxf.data === 'string' && dxf.data.includes('ENTITIES') && dxf.data.includes('EOF'));
});

test('<DrawingSheet /> toolbar exports SVG, PDF, and DXF and <CadViewport /> renders 2D SVG mesh fallback (#3362)', async t => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    SVGElement: globalThis.SVGElement,
    Node: globalThis.Node,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
  };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.SVGElement = dom.window.SVGElement;
  globalThis.Node = dom.window.Node;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const prevAnchorClick = dom.window.HTMLAnchorElement.prototype.click;
  dom.window.HTMLAnchorElement.prototype.click = () => {};

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  t.after(async () => {
    await React.act(async () => { root.unmount(); });
    container.remove();
    dom.window.HTMLAnchorElement.prototype.click = prevAnchorClick;
    globalThis.window = prev.window;
    globalThis.document = prev.document;
    globalThis.HTMLElement = prev.HTMLElement;
    globalThis.SVGElement = prev.SVGElement;
    globalThis.Node = prev.Node;
    globalThis.IS_REACT_ACT_ENVIRONMENT = prev.IS_REACT_ACT_ENVIRONMENT;
  });

  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');
  const snapshot = dsl.evaluateCadElement(
    h(dsl.Box, { id: 'flange', width: 40, depth: 40, height: 12 }),
  );
  const meshes = sdk.snapshotToDisplayMeshes(snapshot, 1);
  assert.ok(meshes, 'expected tessellated meshes');

  const exported = [];
  await React.act(async () => {
    root.render(
      h(
        'div',
        null,
        h(sdk.DrawingSheet, {
          snapshot,
          sheet: 'ANSI-B',
          orientation: 'landscape',
          titleBlock: { title: 'Flange', partNumber: 'FL-100', revision: 'C' },
          onExport: artifact => exported.push(artifact),
        }),
        h(sdk.CadViewport, {
          meshes,
          width: 320,
          height: 240,
          createViewer: async () => { throw new Error('No WebGPU'); },
        }),
      ),
    );
  });
  await React.act(async () => { await Promise.resolve(); });

  for (const fmt of ['svg', 'pdf', 'dxf']) {
    const btn = container.querySelector(`[data-cad-sheet-export="${fmt}"]`);
    assert.ok(btn, `expected Export ${fmt.toUpperCase()} button`);
    await React.act(async () => { btn.click(); });
  }
  assert.deepEqual(exported.map(a => a.format), ['svg', 'pdf', 'dxf']);
  assert.ok(exported[1].data instanceof Uint8Array && exported[1].byteLength > 200);

  const vpHost = container.querySelector('[data-cad-viewport="host"]');
  assert.equal(vpHost?.getAttribute('data-cad-viewport-status'), 'fallback-2d');
  assert.equal(vpHost?.getAttribute('data-cad-viewport-backend'), '2d-svg');
  assert.ok(vpHost?.querySelector('[data-viewer-fallback="svg"]'), 'expected 2D SVG mesh fallback');
});

test('built dist preserves "use client" on React client entrypoints while keeping headless DSL server-safe (#3362)', () => {
  const sdkDist = resolve(pkgRoot, 'dist/sdk.js');
  if (!existsSync(sdkDist)) return; // Skip only when dist has not been built yet.
  for (const clientFile of ['dist/sdk.js', 'dist/sdk-viewport.js', 'dist/sdk-export.js', 'dist/sdk-drawing-sheet.js', 'dist/viewer.js']) {
    const content = readFileSync(resolve(pkgRoot, clientFile), 'utf8');
    assert.ok(content.startsWith("'use client';"), `${clientFile} must begin with 'use client'; directive`);
  }
  for (const serverFile of ['dist/index.js', 'dist/dsl.js']) {
    const content = readFileSync(resolve(pkgRoot, serverFile), 'utf8');
    assert.equal(content.startsWith("'use client';"), false, `${serverFile} must remain Server-Component safe without 'use client'`);
  }
});
