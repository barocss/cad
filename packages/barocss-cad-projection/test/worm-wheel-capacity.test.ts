import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { brepMassProperties, checkBrep, evaluateCadPart, type CadPartDocument } from '@barocss/cad';
import { projectBreps, renderPng, renderSvg } from '../src/index.js';
import { FILL_VISIBILITY_LIMITS } from '../src/fill-visibility.js';

function countPngFillAndInkPixels(png: Uint8Array, width: number, height: number): { fillPixels: number; inkPixels: number } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const idat: Uint8Array[] = [];
  for (let at = 8; at < png.length;) {
    const size = view.getUint32(at);
    if (String.fromCharCode(...png.subarray(at + 4, at + 8)) === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const rows = inflateSync(Buffer.concat(idat));
  let fillPixels = 0;
  let inkPixels = 0;
  const stride = width * 3 + 1;
  for (let y = 0; y < height; y++) {
    const rowOff = y * stride + 1;
    for (let x = 0; x < width; x++) {
      const i = rowOff + x * 3;
      const r = rows[i], g = rows[i + 1], b = rows[i + 2];
      if (r === 0xdb && g === 0xea && b === 0xfe) fillPixels++;
      else if (r < 120 && g < 120 && b < 120) inkPixels++;
    }
  }
  return { fillPixels, inkPixels };
}

// Capacity + smooth tooth-side silhouette continuity (#869) + trim-safe NURBS contour refinement (#820).
test('fresh public WormWheel completes colored capacity with continuous tooth-side silhouettes (#869)', async () => {
  assert.deepEqual({ ...FILL_VISIBILITY_LIMITS }, { triangles: 500000, gridReferences: 2000000, indexVisits: 2000000, candidateVisits: 16000000, trianglePairs: 2000000, fragments: 250000, vertices: 16000000 });
  const input: CadPartDocument = { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
    { id: 'g', kind: 'worm-wheel', worm: { axialModule: 3, starts: 2, diameter: 44, hand: 'right' }, teeth: 30, faceWidth: 20, bore: 20 },
  ] };
  const inputBefore = JSON.stringify(input);
  const final = evaluateCadPart(input, undefined, { profile: true });
  assert.equal(final.outputs.length, 1); assert.equal(JSON.stringify(input), inputBefore);
  const output = final.outputs[0], brep = output.brep, before = JSON.stringify(brep);
  const topology = checkBrep(brep, { strict: true }), mass = brepMassProperties(brep, 1);
  assert.equal(topology.valid, true, topology.issues.join('; ')); assert.equal(brep.faces.length, 724);
  assert.deepEqual(topology.topology.map(({ shells, genus }) => ({ shells, genus })), [{ shells: 1, genus: 1 }]);
  assert.ok(Math.abs(mass.volume - 123789.333) <= 123789.333 * 2e-6);
  assert.equal(output.wormWheel?.manufacturingValidated, false);
  assert.ok(output.wormWheel?.diagnostics.some(item => item.code === 'ROOT_TRANSITION_UNVALIDATED'));
  const document = projectBreps(final.outputs.map(item => item.brep), {
    camera: { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] },
    segmentsPerQuarter: 12, fills: final.outputs.map((_, bodyIndex) => ({ bodyIndex, color: '#dbeafe' })),
  });
  assert.equal(document.views.length, 1);
  const fills = document.views[0].fills; assert.ok(fills);
  assert.deepEqual(fills.map(fill => fill.color), ['#dbeafe']);
  assert.equal(fills.reduce((sum, fill) => sum + fill.polygons.length, 0), 201996);
  const fragmentedSilhouettes = document.views[0].projection.edges.filter(
    edge => edge.kind === 'silhouette' && edge.pieces.filter(piece => piece.visible && piece.ink !== false).length >= 2,
  );
  assert.deepEqual(fragmentedSilhouettes.map(edge => edge.name), [], 'tooth-side silhouettes must remain continuous across smooth G1 seams');
  assert.ok(document.diagnostics.some(item => item.code === 'POLYLINE_APPROXIMATION'), 'retain honest sampled-boundary diagnostics');
  const sha = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  for (const size of [{ name: 'camera' as const, width: 900, height: 700, padding: 40, minFill: 100000, minInk: 10000 }, { name: 'small' as const, width: 320, height: 240, padding: 16, minFill: 10000, minInk: 3000 }]) {
    const { name, minFill, minInk, ...dimensions } = size, options = { ...dimensions, hiddenLines: false };
    const svg = renderSvg(document, options), png = await renderPng(document, options);
    assert.equal(sha(renderSvg(document, options)), sha(svg), `${name} SVG must be deterministic`);
    assert.equal(sha(await renderPng(document, options)), sha(png), `${name} PNG must be deterministic`);
    assert.ok(svg.includes('fill="#dbeafe"'), `${name} SVG must contain opaque fill`);
    const header = new DataView(png.buffer, png.byteOffset, png.byteLength);
    assert.deepEqual([header.getUint32(16), header.getUint32(20)], [size.width, size.height]);
    const { fillPixels, inkPixels } = countPngFillAndInkPixels(png, size.width, size.height);
    assert.ok(fillPixels >= minFill, `${name} fillPixels=${fillPixels} < ${minFill}`);
    assert.ok(inkPixels >= minInk, `${name} inkPixels=${inkPixels} < ${minInk}`);
    assert.doesNotMatch(svg, /stroke-dasharray|<text|<image|data:image/);
  }
  assert.equal(JSON.stringify(brep), before); assert.equal(JSON.stringify(input), inputBefore);
});
