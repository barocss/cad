/**
 * Wave 12 (`#162`): `<DrawingSheet breakView={...} />`, `<CadDrawing breakView={...} />`,
 * and `buildCadExportArtifact(..., { breakView })` parity across SVG, Vector PDF, and Layered DXF.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { renderToString } from 'react-dom/server';
import { loadSource } from './compile.mjs';

const h = React.createElement;

test('#162 <DrawingSheet breakView={...} /> renders SSR broken SVG and exports broken SVG/PDF/DXF', async t => {
  const sdk = await loadSource(t, 'src/sdk.ts', { stubViewer: true });
  const dsl = await loadSource(t, 'src/dsl.ts');

  const shaftEl = h(
    dsl.Union,
    { id: 'long_shaft' },
    h(dsl.Box, { id: 'shaft_core', width: 300, depth: 24, height: 24 }),
    h(dsl.Cylinder, { id: 'left_flange', radius: 20, height: 28, origin: [12, 12, -2] }),
    h(dsl.Cylinder, { id: 'right_flange', radius: 20, height: 28, origin: [288, 12, -2] }),
  );
  const snapshot = dsl.evaluateCadElement(shaftEl);
  assert.ok(snapshot && snapshot.outputs.length > 0);

  const breakView = {
    orientation: 'vertical',
    start: 70,
    end: 230,
    gap: 12,
    style: 'curved',
  };

  const dims = [
    { kind: 'linear', viewId: 'front', p1: [0, 0], p2: [152, 0], axis: 'horizontal', offset: -12 },
    { kind: 'linear', viewId: 'front', p1: [0, 0], p2: [0, 24], axis: 'vertical', offset: -10, textHeightMm: 7.5 },
  ];

  // 1. SSR renderToString with zero DOM globals (incl. dimensionTextHeightMm + per-dim textHeightMm)
  const html = renderToString(
    h(sdk.DrawingSheet, {
      snapshot,
      fourViews: false,
      view: 'front',
      sheet: 'A4',
      orientation: 'landscape',
      semanticMetadata: true,
      breakView,
      dimensions: dims,
      dimensionTextHeightMm: 5.5,
      titleBlock: { title: 'Drive Shaft', partNumber: 'SHF-300' },
    }),
  );
  assert.ok(html.includes('data-cad-drawing-sheet="root"'));
  assert.ok(html.includes('data-break-view="vertical"'));
  assert.ok(html.includes('data-edge-kind="break-line"'), 'expected break-line strokes in SSR SVG');
  assert.ok(html.includes('data-dimension-text-height-mm="5.5"'), 'expected sheet dimensionTextHeightMm forwarded to SVG');
  assert.ok(html.includes('data-dimension-text-height-mm="7.5"'), 'expected per-dimension textHeightMm override in SVG');

  // 2. renderCadDrawingSvg compresses projected width cleanly
  const unbroken = sdk.renderCadDrawingSvg({ snapshot, fourViews: false, view: 'front' });
  const broken = sdk.renderCadDrawingSvg({ snapshot, fourViews: false, view: 'front', breakView, semanticMetadata: true });
  assert.ok(unbroken && broken);
  const origSpan = unbroken.document.views[0].projection.max[0] - unbroken.document.views[0].projection.min[0];
  const brokenSpan = broken.document.views[0].projection.max[0] - broken.document.views[0].projection.min[0];
  assert.ok(origSpan > 295, `expected ~300mm span, got ${origSpan}`);
  assert.ok(brokenSpan < origSpan - 140, `expected ~148mm collapsed, got ${origSpan} -> ${brokenSpan}`);
  assert.ok(broken.svg.includes('data-edge-kind="break-line"'));

  // 3. buildCadExportArtifact parity across SVG, Vector PDF 1.4, and Layered AC1015 DXF
  const svgArt = sdk.buildCadExportArtifact(
    { snapshot },
    'svg',
    { fourViews: false, view: 'front', breakView, svgOptions: { semanticMetadata: true } },
  );
  assert.equal(typeof svgArt.data, 'string');
  assert.ok(svgArt.data.includes('data-edge-kind="break-line"'));

  const pdfArt = sdk.buildCadExportArtifact(
    { snapshot },
    'pdf',
    { fourViews: false, view: 'front', sheet: 'A4', orientation: 'landscape', breakView },
  );
  assert.ok(pdfArt.data instanceof Uint8Array);
  assert.ok(Buffer.from(pdfArt.data.subarray(0, 8)).toString('ascii').startsWith('%PDF-1.4'));

  const dxfArt = sdk.buildCadExportArtifact(
    { snapshot },
    'dxf',
    { fourViews: false, view: 'front', sheet: 'A4', orientation: 'landscape', breakView },
  );
  assert.equal(typeof dxfArt.data, 'string');
  assert.ok(dxfArt.data.includes('AC1015'));
  assert.ok(dxfArt.data.includes('VISIBLE'));
  assert.ok(dxfArt.data.includes('LWPOLYLINE'), 'expected curved S-wave break polyline in DXF');
});
