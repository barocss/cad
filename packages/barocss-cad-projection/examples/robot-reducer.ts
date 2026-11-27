import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { inflateSync } from 'node:zlib';
import { tessellateBrep } from '@barocss/cad';
import { projectGeometry, renderPng, renderSvg, type ProjectionDocument } from '@barocss/cad-projection';
import { buildReducerRobot } from './robot-reducer-fixture.js';

const args = process.argv.slice(2);
if (args.length > 1 || args.some(arg => arg.startsWith('--'))) throw new Error('Use one optional output directory.');
const directory = resolve(args[0] ?? '/tmp/cad-projection-robot-reducer');
await mkdir(directory, { recursive: true });
const buildStart = performance.now(), fixture = buildReducerRobot(), buildMs = performance.now() - buildStart;
const projectionOptions = { camera: fixture.camera, surfaceSegments: 16, chordTolerance: .03, segmentsPerQuarter: 12, faceGuides: true, fills: fixture.fills };
const projectionStart = performance.now(), document = projectGeometry(fixture.items, projectionOptions), projectionMs = performance.now() - projectionStart;
const render = { width: 1400, height: 1100, padding: 50, hiddenLines: false, faceGuideStyle: 'illustration' } as const;
const projection = document.views[0].projection, min: [number, number] = [Infinity, Infinity], max: [number, number] = [-Infinity, -Infinity];
const zoomIds = new Set(fixture.zoomItemIds);
for (const item of fixture.items) if (zoomIds.has(item.id) && item.kind === 'brep') {
  const mesh = tessellateBrep(item.brep);
  for (let at = 0; at < mesh.positions.length; at += 3) {
    const point = [mesh.positions[at], mesh.positions[at + 1], mesh.positions[at + 2]];
    const xy = [projection.right, projection.up].map(axis => point.reduce((sum, n, k) => sum + n * axis[k], 0));
    for (let k = 0; k < 2; k++) { min[k] = Math.min(min[k], xy[k]); max[k] = Math.max(max[k], xy[k]); }
  }
}
if (![...min, ...max].every(Number.isFinite) || min.some((n, k) => n >= max[k])) throw new Error('The reducer inspection frame needs nonempty finite area.');
// Retain every projected edge and visible fill polygon, including all jaw and arm occlusion.
const zoom = { ...document, views: document.views.map(view => ({ ...view, projection: { ...view.projection, min, max } })) };
function colorPixels(bytes: Uint8Array): Record<string, number> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), chunks: Uint8Array[] = [];
  for (let at = 8; at < bytes.length;) {
    const size = view.getUint32(at), name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (name === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const width = view.getUint32(16), height = view.getUint32(20), pixels = inflateSync(Buffer.concat(chunks));
  const colors = [...new Set(fixture.fills.map(fill => fill.color.toLowerCase()))], counts = Object.fromEntries(colors.map(color => [color, 0]));
  const lookup = new Map(colors.map(color => [parseInt(color.slice(1), 16), color]));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = y * (1 + width * 3) + 1 + x * 3, color = lookup.get((pixels[at] << 16) | (pixels[at + 1] << 8) | pixels[at + 2]);
    if (color !== undefined) counts[color]++;
  }
  return counts;
}
async function writeView(name: string, doc: ProjectionDocument) {
  const start = performance.now(), svg = renderSvg(doc, render), png = await renderPng(doc, render), renderMs = performance.now() - start;
  await writeFile(resolve(directory, `${name}.svg`), svg);
  await writeFile(resolve(directory, `${name}.png`), png);
  return { renderMs, coloredPixels: colorPixels(png), pngBytes: png.length, svgBytes: Buffer.byteLength(svg) };
}
const full = await writeView('robot-reducer-camera', document), gripper = await writeView('robot-reducer-gripper', zoom);
const fills = document.views.flatMap(view => view.fills ?? []);
const ink = document.coverage.map(item => ({ id: item.id, kind: item.kind, visiblePieces: item.views.reduce((sum, view) => sum + view.visiblePieces, 0), hiddenPieces: item.views.reduce((sum, view) => sum + view.hiddenPieces, 0) }));
const receipt = { ...fixture.metadata, camera: fixture.camera, projectionOptions, render, timings: { buildMs, projectionMs, full, gripper }, complete: document.complete, partial: document.partial, coverage: document.coverage, ink, fillSelections: document.fillSelections, fillMasks: fills.map(fill => ({ color: fill.color, polygons: fill.polygons.length, vertices: fill.polygons.reduce((sum, polygon) => sum + polygon.length, 0) })), zoom: { itemIds: fixture.zoomItemIds, min, max, allSceneOccludersPreserved: true }, diagnostics: document.diagnostics, notes: document.notes };
await writeFile(resolve(directory, 'robot-reducer-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
process.stdout.write(JSON.stringify({ directory, complete: document.complete, timings: receipt.timings, fillMasks: receipt.fillMasks }) + '\n');
