import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { projectBreps, projectFourViews, renderPng, renderSvg, type ProjectionDocument, type RenderOptions } from '@barocss/cad-projection';
import { bodyOperationCaseIds, type BodyOperationCaseId } from './body-operation-inputs.js';
import { buildBodyOperationCase } from './body-operation-fixtures.js';
const args = process.argv.slice(2), requested = args[0] ?? 'all';
if (args.length > 2 || ![...bodyOperationCaseIds, 'all'].some(id => id === requested) || args.some(arg => arg.startsWith('--'))) throw new Error('Use [case-id|all] [output-directory]. Use all before an output directory.');
const ids: readonly BodyOperationCaseId[] = requested === 'all' ? bodyOperationCaseIds : [requested as BodyOperationCaseId];
const directory = resolve(args[1] ?? '/tmp/cad-projection-body-operations');
await mkdir(directory, { recursive: true });
async function save(name: string, document: ProjectionDocument, render: RenderOptions) {
  const start = performance.now(), svg = renderSvg(document, render), png = await renderPng(document, render);
  await writeFile(resolve(directory, `${name}.svg`), svg); await writeFile(resolve(directory, `${name}.png`), png);
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { render, actualDimensions: [view.getUint32(16), view.getUint32(20)], renderMs: performance.now() - start, svgBytes: Buffer.byteLength(svg), pngBytes: png.length };
}
function receipt(document: ProjectionDocument) {
  return { fillSelections: document.fillSelections, diagnostics: document.diagnostics, notes: document.notes, views: document.views.map(view => ({ id: view.id, projection: view.projection, fills: view.fills })) };
}
for (const id of ids) {
  const start = performance.now(), fixture = buildBodyOperationCase(id), buildMs = performance.now() - start;
  const before = JSON.stringify(fixture.breps), inputBefore = JSON.stringify(fixture.input), projectionOptions = { fills: fixture.fillSelections, segmentsPerQuarter: 12 };
  const singleStart = performance.now(), single = projectBreps(fixture.breps, { ...projectionOptions, camera: fixture.camera }), singleMs = performance.now() - singleStart;
  const fourStart = performance.now(), four = projectFourViews(fixture.breps, projectionOptions), fourMs = performance.now() - fourStart;
  const outputs = {
    single: await save(`${id}-camera`, single, { width: 900, height: 700, padding: 40, hiddenLines: false }),
    four: await save(`${id}-four`, four, { width: 1000, height: 1000, padding: 40, hiddenLines: false }),
    small: await save(`${id}-small`, single, { width: 320, height: 240, padding: 16, hiddenLines: false }),
  };
  const projectionInputUnchanged = JSON.stringify(fixture.breps) === before && JSON.stringify(fixture.input) === inputBefore;
  if (!projectionInputUnchanged) throw new Error(`${id}: projection mutated the native input.`);
  await writeFile(resolve(directory, `${id}-receipt.json`), JSON.stringify({ id, ...fixture.metadata, input: fixture.input, camera: fixture.camera, projectionOptions, timings: { buildMs, singleMs, fourMs }, outputs, projectionInputUnchanged, single: receipt(single), four: receipt(four) }, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ id, directory, projectionInputUnchanged, outputs }) + '\n');
}
