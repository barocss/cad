import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { brepMassProperties, checkBrep, evaluateCadPart, type CadPartDocument } from '@barocss/cad';
import { projectBreps, renderPng, renderSvg } from '../src/index.js';
import { FILL_VISIBILITY_LIMITS } from '../src/fill-visibility.js';

// Capacity regression only. These accepted55518 image bytes deliberately retain
// the unresolved black tooth-side fragments. They are not a Wheel visibility oracle.
const expected = {
  camera: { svg: '94980c55cebafc08aa423dcd77bb1e01c487443efd4062f16e42a09fd0fa07a0', png: '2a27691762f93dd69007e5f107bee293d08a66007eeb5925433e3221288d8565' },
  small: { svg: 'd9374ba518d100bde467be030af21a0ddc3765891d5f0a16864a5ad5c9eae363', png: 'a874ac9d5d3ee0633660f8caa5562fe5cee0d0f29a1b11541363f302e083b85e' },
};
test('fresh public WormWheel completes colored capacity; known line gaps remain unqualified', async () => {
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
  assert.equal(fills.reduce((sum, fill) => sum + fill.polygons.length, 0), 202380);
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
