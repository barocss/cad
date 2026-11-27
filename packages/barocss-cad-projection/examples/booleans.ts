import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import { projectBreps, projectFourViews, projectGeometry, renderPng, renderSvg, type ProjectionDocument, type ProjectionItem, type RenderOptions } from '@barocss/cad-projection';
import { buildBooleanCase, booleanCaseIds, booleanSemanticCaseIds, evaluateBooleanSemanticCase, type BooleanCaseId } from './boolean-fixtures.js';

const args = process.argv.slice(2), requested = args[0] ?? 'all';
const groups = ['planar', 'analytic', 'facet', 'authored'];
if (args.length > 2 || ![...booleanCaseIds, ...groups, 'all', 'semantics'].some(mode => mode === requested) || args.some(arg => arg.startsWith('--'))) throw new Error('Use [case-id|planar|analytic|facet|authored|all|semantics] [output-directory]. Use all before an output directory.');
const ids: readonly BooleanCaseId[] = requested === 'semantics' ? [] : requested === 'all' ? booleanCaseIds : groups.includes(requested) ? booleanCaseIds.filter(id => id.startsWith(`${requested}-`)) : [requested as BooleanCaseId];
const directory = resolve(args[1] ?? '/tmp/cad-projection-booleans');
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
// Keep native construction and projection cases in the documented order.
for (const id of ids) {
  const buildStart = performance.now(), fixture = buildBooleanCase(id), buildMs = performance.now() - buildStart;
  const before = JSON.stringify([fixture.brep, ...fixture.metadata.inputBreps]), projectionOptions = { camera: fixture.camera, fills: fixture.fillSelections, segmentsPerQuarter: 12 };
  const singleStart = performance.now(), document = projectBreps([fixture.brep], projectionOptions), singleMs = performance.now() - singleStart;
  const fourStart = performance.now(), sheet = projectFourViews([fixture.brep], { fills: fixture.fillSelections, segmentsPerQuarter: 12 }), fourMs = performance.now() - fourStart;
  const outputs = { single: await save(`${id}-camera`, document, single), four: await save(`${id}-four`, sheet, four), small: await save(`${id}-small`, document, small) };
  const inputUnchanged = JSON.stringify([fixture.brep, ...fixture.metadata.inputBreps]) === before;
  if (!inputUnchanged) throw new Error(`${id}: projection or rendering mutated the native input.`);
  const receipt = { id, group: fixture.group, operation: fixture.operation, ...fixture.metadata, camera: fixture.camera, projectionOptions, timings: { buildMs, singleMs, fourMs }, outputs, projectionInputUnchanged: inputUnchanged, single: visibility(document), four: visibility(sheet), fillSelections: document.fillSelections, diagnostics: { single: document.diagnostics, four: sheet.diagnostics }, notes: [...fixture.metadata.notes, ...(document.notes ?? [])] };
  await writeFile(resolve(directory, `${id}-receipt.json`), JSON.stringify(receipt, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ case: id, directory, timings: receipt.timings, inputUnchanged }) + '\n');
}

if (requested === 'all' || requested === 'semantics') for (const id of booleanSemanticCaseIds) {
  const evaluateStart = performance.now(), control = evaluateBooleanSemanticCase(id), evaluateMs = performance.now() - evaluateStart;
  const before = JSON.stringify(control.outputs), outcome = control.error ? 'refusal' : control.actualBodies === 0 ? 'empty' : 'solid';
  let projection: ReturnType<typeof projectGeometry> | undefined, output: Awaited<ReturnType<typeof save>> | undefined, projectionMs: number | undefined;
  if (!control.error) {
    const items: ProjectionItem[] = control.outputs.length ? control.outputs.map((brep, index) => ({ id: control.outputs.length === 1 ? id : `${id}-${index}`, kind: 'brep', brep }))
      : [{ id, kind: 'empty', reason: `${control.api}: ${id} returned no Boolean material.` }];
    const start = performance.now(); projection = projectGeometry(items, { camera: control.camera }); projectionMs = performance.now() - start;
    if (outcome === 'empty' && projection.coverage.some(item => item.status !== 'empty')) throw new Error(`${id}: a legitimate empty result must keep explicit empty coverage.`);
    output = await save(`${id}-camera`, projection, single);
  }
  const inputUnchanged = JSON.stringify(control.outputs) === before;
  if (!inputUnchanged) throw new Error(`${id}: semantic projection mutated its native output.`);
  const receipt = { id, api: control.api, outcome, expected: control.expected, expectedOutputCount: control.expectedOutputCount, actualOutputCount: control.outputs.length, actualBodies: control.actualBodies, actualVolume: control.actualVolume,
    nativeOutputs: control.outputs.map(brep => ({ check: checkBrep(brep), volume: brep.bodies.length ? brepMassProperties(brep, 1).volume : 0 })),
    ...(control.features ? { features: control.features } : {}), ...(control.error ? { error: control.error } : {}),
    camera: control.camera, timings: { evaluateMs, projectionMs }, projectionInputUnchanged: inputUnchanged, output,
    projection: projection ? { complete: projection.complete, partial: projection.partial, coverage: projection.coverage, views: visibility(projection) } : undefined,
    notes: [outcome === 'refusal' ? 'An expected native refusal is a receipt only; no success image or fallback body is created.' : outcome === 'empty' ? 'A legitimate empty result is represented explicitly and rendered as a blank vector/CPU image.' : 'Native semantic outputs are projected without replacing or merging their bodies.'] };
  await writeFile(resolve(directory, `${id}-receipt.json`), JSON.stringify(receipt, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ case: id, directory, outcome, inputUnchanged }) + '\n');
}
