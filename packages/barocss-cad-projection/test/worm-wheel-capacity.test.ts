import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { brepMassProperties, checkBrep, evaluateCadPart, type CadPartDocument } from '@barocss/cad';
import { projectBreps, renderPng, renderSvg } from '../src/index.js';
import { FILL_VISIBILITY_LIMITS } from '../src/fill-visibility.js';

// Capacity + smooth tooth-side silhouette continuity (#869) + trim-safe NURBS contour refinement (#820).
const expected = {
  camera: { svg: 'd370f9c0e3d08657b181a7c9ce67aa8f6d89b0d91c3cf4de473c6d9b2c06cf79', png: '7cf73fac7f09c99a211ea93453a3b363d8eccfbd11aa9d03b29b069be0298eac' },
  small: { svg: '29ecd1aee37630a455c2ae970b084c3ae5977068948aab6a9324362e2bf10599', png: '4853f30187ebfe8959242a1ec1c083ed2e9bf8150f249a3fc90bdf2cfaf72f5d' },
};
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
  for (const size of [{ name: 'camera' as const, width: 900, height: 700, padding: 40 }, { name: 'small' as const, width: 320, height: 240, padding: 16 }]) {
    const { name, ...dimensions } = size, options = { ...dimensions, hiddenLines: false };
    const svg = renderSvg(document, options), png = await renderPng(document, options);
    assert.equal(sha(svg), expected[name].svg, 'capacity parity preserves55518 geometry/line limitations');
    assert.equal(sha(png), expected[name].png);
    const header = new DataView(png.buffer, png.byteOffset, png.byteLength);
    assert.deepEqual([header.getUint32(16), header.getUint32(20)], [size.width, size.height]);
    assert.doesNotMatch(svg, /stroke-dasharray|<text|<image|data:image/);
  }
  assert.equal(JSON.stringify(brep), before); assert.equal(JSON.stringify(input), inputBefore);
});
