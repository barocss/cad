import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { projectBreps, projectFourViews, renderPng, renderSvg, type ProjectionDocument, type RenderOptions } from '@barocss/cad-projection';
import { buildOperationCase, operationKinds, type OperationKind } from './operation-fixtures.js';

const args = process.argv.slice(2), requested = args[0] ?? 'all';
if (args.length > 2 || ![...operationKinds, 'all'].some(kind => kind === requested) || args.some(arg => arg.startsWith('--'))) throw new Error('Use [fillet|chamfer|loft|all] [output-directory]. Use all before an output directory.');
const kinds: readonly OperationKind[] = requested === 'all' ? operationKinds : [requested as OperationKind];
const directory = resolve(args[1] ?? '/tmp/cad-projection-operations');
await mkdir(directory, { recursive: true });
const single = { width: 900, height: 700, padding: 40, hiddenLines: false } as const;
const four = { width: 1000, height: 1000, padding: 40, hiddenLines: false } as const;
const small = { width: 320, height: 240, padding: 16, hiddenLines: false } as const;
async function save(name: string, document: ProjectionDocument, options: RenderOptions) {
  const start = performance.now(), svg = renderSvg(document, options), png = await renderPng(document, options), renderMs = performance.now() - start;
  await writeFile(resolve(directory, `${name}.svg`), svg);
  await writeFile(resolve(directory, `${name}.png`), png);
  return { renderMs, pngBytes: png.length, svgBytes: Buffer.byteLength(svg), render: options };
}
function visibility(document: ProjectionDocument) {
  return document.views.map(view => {
    const pieces = view.projection.edges.flatMap(edge => edge.pieces).filter(piece => piece.ink !== false);
    return { id: view.id, bounds: { min: view.projection.min, max: view.projection.max }, visiblePieces: pieces.filter(piece => piece.visible).length, hiddenPieces: pieces.filter(piece => !piece.visible).length, analyticArcPieces: pieces.filter(piece => piece.curve.kind === 'arc').length, polylinePieces: pieces.filter(piece => piece.curve.kind === 'polyline').length, fills: view.fills?.map(fill => ({ color: fill.color, polygons: fill.polygons.length })) ?? [] };
  });
}
// Keep native construction and projection sequential in the documented order.
for (const kind of kinds) {
  const buildStart = performance.now(), fixture = buildOperationCase(kind), buildMs = performance.now() - buildStart;
  const before = JSON.stringify(fixture.brep), projectionOptions = { camera: fixture.camera, fills: fixture.fillSelections, segmentsPerQuarter: 12 };
  const singleStart = performance.now(), document = projectBreps([fixture.brep], projectionOptions), singleMs = performance.now() - singleStart;
  const fourStart = performance.now(), sheet = projectFourViews([fixture.brep], { fills: fixture.fillSelections, segmentsPerQuarter: 12 }), fourMs = performance.now() - fourStart;
  const outputs = { single: await save(`${kind}-camera`, document, single), four: await save(`${kind}-four`, sheet, four), small: await save(`${kind}-small`, document, small) };
  const inputUnchanged = JSON.stringify(fixture.brep) === before;
  if (!inputUnchanged) throw new Error(`${kind}: projection or rendering mutated the native input.`);
  const receipt = { ...fixture.metadata, camera: fixture.camera, projectionOptions, timings: { buildMs, singleMs, fourMs }, outputs, inputUnchanged, single: visibility(document), four: visibility(sheet), fillSelections: document.fillSelections, diagnostics: { single: document.diagnostics, four: sheet.diagnostics }, notes: [...fixture.metadata.notes, ...(document.notes ?? [])] };
  await writeFile(resolve(directory, `${kind}-receipt.json`), JSON.stringify(receipt, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ operation: kind, directory, timings: receipt.timings, inputUnchanged }) + '\n');
}
