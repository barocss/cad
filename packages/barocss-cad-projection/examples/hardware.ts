import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { projectBreps, projectFourViews, renderPng, renderSvg, type ProjectionDocument, type RenderOptions } from '@barocss/cad-projection';
import { hardwareCaseIds, type HardwareCaseId } from './hardware-inputs.js';
import { buildHardwareCase } from './hardware-fixtures.js';
import { verifyShaftBrep, verifyShaftRightQuality } from './hardware-oracles.js';
const args = process.argv.slice(2), requested = args[0] ?? 'all';
if (args.length > 2 || ![...hardwareCaseIds, 'all'].some(id => id === requested) || args.some(arg => arg.startsWith('--'))) throw new Error('Use [case-id|all] [output-directory]. Use all before an output directory.');
const ids: readonly HardwareCaseId[] = requested === 'all' ? hardwareCaseIds : [requested as HardwareCaseId];
const directory = resolve(args[1] ?? '/tmp/cad-projection-hardware');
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
  const start = performance.now(), fixture = buildHardwareCase(id), buildMs = performance.now() - start;
  const before = JSON.stringify(fixture.breps), inputBefore = JSON.stringify(fixture.input), projectionOptions = { fills: fixture.fillSelections, segmentsPerQuarter: 12 };
  const singleStart = performance.now(), single = projectBreps(fixture.breps, { ...projectionOptions, camera: fixture.camera }), singleMs = performance.now() - singleStart;
  const fourStart = performance.now(), four = projectFourViews(fixture.breps, projectionOptions), fourMs = performance.now() - fourStart;
  const top = (id === 'r12c-connector-usb-c-opening' || id === 'r12c-bearing-6204-seat') ? projectBreps(fixture.breps, { ...projectionOptions, view: 'top' }) : undefined;
  const bearingIndex = id === 'r12c-bearing-6204-seat' ? fixture.final.outputs.findIndex(output => output.id === 'b') : -1;
  if (id === 'r12c-bearing-6204-seat' && bearingIndex < 0) throw new Error('Missing actual bearing output.');
  const bearingSelected = bearingIndex >= 0 ? projectBreps(fixture.breps, { camera: fixture.camera, segmentsPerQuarter: 12, fills: [{ bodyIndex: bearingIndex, color: '#dbeafe' }] }) : undefined;
  const shaftCanonical = id === 'r12c-shaft-steps-fillets' ? {
    top: projectBreps(fixture.breps, { ...projectionOptions, view: 'top' }),
    front: projectBreps(fixture.breps, { ...projectionOptions, view: 'front' }),
    right: projectBreps(fixture.breps, { ...projectionOptions, view: 'right' }),
  } : undefined;
  if (id === 'r12c-bearing-6204-seat') await writeFile(resolve(directory, `${id}-raw-documents.json`), JSON.stringify({ single, four, top, bearingSelected }, null, 2) + '\n');
  const shaftGeometricQuality = shaftCanonical ? verifyShaftRightQuality(verifyShaftBrep(fixture.breps[0]), shaftCanonical.right.views[0].projection) : undefined;
  const rightProjection = shaftCanonical?.right.views[0].projection;
  const rightScale = (width: number, height: number, padding: number) => rightProjection ? Math.min((width - 2 * padding) / (rightProjection.max[0] - rightProjection.min[0]), (height - 2 * padding) / (rightProjection.max[1] - rightProjection.min[1])) : 0;
  const shaftQuality = shaftGeometricQuality ? { ...shaftGeometricQuality, layouts: Object.fromEntries([
    ['main', rightScale(900, 700, 40)], ['fourRight', rightScale(500, 500, 40)], ['small', rightScale(320, 240, 16)],
  ].map(([view, scale]) => [view, { scale, maximumGeometricEnvelopePx: shaftGeometricQuality.maximumEnvelopeMm * Number(scale), possibleInkBandPx: shaftGeometricQuality.maximumEnvelopeMm * Number(scale) + 1.3 }])) } : undefined;
  const canonicalOutputs: Record<string, Awaited<ReturnType<typeof save>>> = {};
  if (shaftCanonical) for (const [view, document] of Object.entries(shaftCanonical)) {
    canonicalOutputs[`${view}Main`] = await save(`${id}-${view}-main`, document, { width: 900, height: 700, padding: 40, hiddenLines: false });
    canonicalOutputs[`${view}Small`] = await save(`${id}-${view}-small`, document, { width: 320, height: 240, padding: 16, hiddenLines: false });
  }
  const outputs = {
    single: await save(`${id}-camera`, single, { width: 900, height: 700, padding: 40, hiddenLines: false }),
    four: await save(`${id}-four`, four, { width: 1000, height: 1000, padding: 40, hiddenLines: false }),
    small: await save(`${id}-small`, single, { width: 320, height: 240, padding: 16, hiddenLines: false }),
    ...canonicalOutputs,
    ...(bearingSelected ? { bearingSelectedMain: await save(`${id}-bearing-selected-main`, bearingSelected, { width: 900, height: 700, padding: 40, hiddenLines: false }),
      bearingSelectedSmall: await save(`${id}-bearing-selected-small`, bearingSelected, { width: 320, height: 240, padding: 16, hiddenLines: false }) } : {}),
    ...(top ? { topMain: await save(`${id}-top-main`, top, { width: 900, height: 700, padding: 40, hiddenLines: false }),
      topSmall: await save(`${id}-top-small`, top, { width: 320, height: 240, padding: 16, hiddenLines: false }) } : {}),
  };
  const projectionInputUnchanged = JSON.stringify(fixture.breps) === before && JSON.stringify(fixture.input) === inputBefore;
  if (!projectionInputUnchanged) throw new Error(`${id}: projection mutated the native input.`);
  await writeFile(resolve(directory, `${id}-receipt.json`), JSON.stringify({ id, ...fixture.metadata, input: fixture.input, camera: fixture.camera, projectionOptions, timings: { buildMs, singleMs, fourMs }, outputs, projectionInputUnchanged, single: receipt(single), four: receipt(four), top: top ? receipt(top) : undefined, bearingSelected: bearingSelected ? receipt(bearingSelected) : undefined, shaftQuality, shaftCanonical: shaftCanonical ? Object.fromEntries(Object.entries(shaftCanonical).map(([view, document]) => [view, receipt(document)])) : undefined }, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ id, directory, projectionInputUnchanged, outputs }) + '\n');
}
