import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { projectBreps, projectFourViews, renderPng, renderSvg, type ProjectionDocument, type RenderOptions } from '@barocss/cad-projection';
import { buildChainCase, chainCaseIds, type ChainCaseId } from './chain-fixtures.js';

const args = process.argv.slice(2), requested = args[0] ?? 'all';
if (args.length > 2 || ![...chainCaseIds, 'all'].some(id => id === requested) || args.some(arg => arg.startsWith('--'))) throw new Error('Use [extrude-hole-fillet|boolean-fillet|loft-rotate|sweep-rotate|all] [output-directory]. Use all before an output directory.');
const ids: readonly ChainCaseId[] = requested === 'all' ? chainCaseIds : [requested as ChainCaseId];
const directory = resolve(args[1] ?? '/tmp/cad-projection-chains');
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

// Evaluate and render each native chain in the documented order.
for (const id of ids) {
  const buildStart = performance.now(), fixture = buildChainCase(id), buildMs = performance.now() - buildStart;
  const before = JSON.stringify(fixture.brep), sourceBefore = JSON.stringify(fixture.metadata.features);
  const projectionOptions = { camera: fixture.camera, fills: fixture.fillSelections, segmentsPerQuarter: 12 };
  const singleStart = performance.now(), document = projectBreps([fixture.brep], projectionOptions), singleMs = performance.now() - singleStart;
  const fourStart = performance.now(), sheet = projectFourViews([fixture.brep], { fills: fixture.fillSelections, segmentsPerQuarter: 12 }), fourMs = performance.now() - fourStart;
  const outputs = { single: await save(`${id}-camera`, document, single), four: await save(`${id}-four`, sheet, four), small: await save(`${id}-small`, document, small) };
  const projectionInputUnchanged = JSON.stringify(fixture.brep) === before, sourceInputUnchanged = JSON.stringify(fixture.metadata.features) === sourceBefore;
  if (!projectionInputUnchanged || !sourceInputUnchanged) throw new Error(`${id}: projection or rendering mutated the native input or authored features.`);
  const receipt = { id, ...fixture.metadata, camera: fixture.camera, projectionOptions, timings: { buildMs, singleMs, fourMs }, outputs, projectionInputUnchanged, sourceInputUnchanged, single: visibility(document), four: visibility(sheet), fillSelections: document.fillSelections, diagnostics: { single: document.diagnostics, four: sheet.diagnostics }, notes: [...fixture.metadata.notes, ...(document.notes ?? [])] };
  await writeFile(resolve(directory, `${id}-receipt.json`), JSON.stringify(receipt, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ case: id, directory, timings: receipt.timings, projectionInputUnchanged, sourceInputUnchanged }) + '\n');
}
