import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { projectGeometry, projectGeometryFourViews, renderPng, renderSvg, type GeometryProjectionDocument, type RenderOptions } from '@barocss/cad-projection';
import { buildMixedChain } from './mixed-chain-fixture.js';
const args = process.argv.slice(2);
if (args.length > 1 || args.some(arg => arg.startsWith('--'))) throw new Error('Use mixed-chain [output-directory].');
const directory = resolve(args[0] ?? '/tmp/cad-projection-mixed-chain');
await mkdir(directory, { recursive: true });
const start = performance.now(), fixture = buildMixedChain(), before = JSON.stringify(fixture.items), sourceBefore = JSON.stringify(fixture.native.features);
const options = { fills: fixture.fills, segmentsPerQuarter: 12 };
const singleStart = performance.now(), single = projectGeometry(fixture.items, { ...options, camera: fixture.camera }), singleMs = performance.now() - singleStart;
const fourStart = performance.now(), four = projectGeometryFourViews(fixture.items, options), fourMs = performance.now() - fourStart;
const outputs = [];
for (const [name, document, render] of [
  ['camera', single, { width: 900, height: 700, padding: 40, hiddenLines: false }],
  ['four', four, { width: 1000, height: 1000, padding: 40, hiddenLines: false }],
  ['small', single, { width: 320, height: 240, padding: 16, hiddenLines: false }],
] as const) {
  const renderStart = performance.now(), svg = renderSvg(document, render satisfies RenderOptions), png = await renderPng(document, render);
  await writeFile(resolve(directory, `mixed-chain-${name}.svg`), svg);
  await writeFile(resolve(directory, `mixed-chain-${name}.png`), png);
  const dimensions = new DataView(png.buffer, png.byteOffset, png.byteLength);
  outputs.push({ name, render, actualDimensions: [dimensions.getUint32(16), dimensions.getUint32(20)], renderMs: performance.now() - renderStart, pngBytes: png.length, svgBytes: Buffer.byteLength(svg) });
}
const receipt = (document: GeometryProjectionDocument) => ({ complete: document.complete, partial: document.partial, coverage: document.coverage, diagnostics: document.diagnostics, fillSelections: document.fillSelections, views: document.views.map(view => ({ id: view.id, projection: view.projection, fills: view.fills })) });
const inputUnchanged = JSON.stringify(fixture.items) === before && JSON.stringify(fixture.native.features) === sourceBefore;
if (!single.complete || !four.complete || !inputUnchanged) throw new Error('Mixed scene is incomplete or its authored input was mutated.');
await writeFile(resolve(directory, 'mixed-chain-receipt.json'), JSON.stringify({ id: 'loft-rotate-linear-pattern-mixed', camera: fixture.camera, fills: fixture.fills, geometry: fixture.metadata, native: fixture.native.metadata, features: fixture.native.features, inputUnchanged, timings: { singleMs, fourMs, totalMs: performance.now() - start }, outputs, single: receipt(single), four: receipt(four) }, null, 2) + '\n');
process.stdout.write(JSON.stringify({ directory, inputUnchanged, outputs, complete: single.complete && four.complete }) + '\n');
