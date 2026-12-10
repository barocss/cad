import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { booleanPolyhedra, checkBrep, evaluateCadPart, transformBrep, type Brep, type CadPartFeature } from '@barocss/cad';
import { projectBreps, projectFourViews, projectGeometry, projectGeometryFourViews, renderPng, renderSvg, type ProjectionItem } from '../src/index.js';

const stock: CadPartFeature[] = [{ id: 'profile', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] }, { id: 'a', kind: 'extrude', sketch: 'profile', height: 5 }];
const document = (features: CadPartFeature[]) => ({ format: 'barocss-cad-part' as const, version: 1 as const, units: 'mm' as const, parameters: {}, features });
function nativeResults() {
  const solid = evaluateCadPart(document(stock)).outputs[0].brep;
  const moved = transformBrep(solid, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [30, 0, 0] });
  return { solid, empty: booleanPolyhedra(solid, moved, 'intersection') };
}
function assertWhitePng(bytes: Uint8Array, width: number, height: number) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), chunks: Uint8Array[] = [];
  assert.equal(view.getUint32(16), width); assert.equal(view.getUint32(20), height);
  for (let at = 8; at < bytes.length;) {
    const size = view.getUint32(at), name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (name === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const rows = inflateSync(Buffer.concat(chunks)), stride = width * 3 + 1;
  for (let y = 0; y < height; y++) { assert.equal(rows[y * stride], 0); assert.ok(rows.subarray(y * stride + 1, (y + 1) * stride).every(value => value === 255)); }
}

test('real authored empty Boolean outputs map to an explicit empty item in one and four views', async () => {
  const outputs = evaluateCadPart(document([...stock, { id: 'other_profile', kind: 'sketch', profile: 'rectangle', min: [30, 0], max: [40, 10] }, { id: 'b', kind: 'extrude', sketch: 'other_profile', height: 5 }, { id: 'result', kind: 'intersect', target: 'a', tool: 'b' }])).outputs;
  assert.equal(outputs.length, 0);
  const items: ProjectionItem[] = [{ id: 'result', kind: 'empty', reason: 'The authored disjoint intersection has no material.' }], before = JSON.stringify(items);
  for (const project of [projectGeometry, projectGeometryFourViews]) {
    const result = project(items);
    assert.equal(result.complete, true); assert.equal(result.partial, false);
    assert.equal(result.coverage[0].status, 'empty'); assert.equal(result.coverage[0].skipped, undefined);
    assert.match(result.coverage[0].reason!, /disjoint intersection/);
    assert.ok(result.views.every(view => view.projection.edges.length === 0));
    assert.doesNotMatch(renderSvg(result), /<path|<image|<text/);
    const size = result.views.length === 1 ? 500 : 1000;
    assertWhitePng(await renderPng(result), size, size);
  }
  assert.equal(JSON.stringify(items), before);
});

test('an actual valid all-topology-empty BRep retains an empty receipt without input mutation', async () => {
  const { empty } = nativeResults(), before = JSON.stringify(empty), check = checkBrep(empty);
  assert.equal(check.valid, true); assert.ok(Object.values(check.counts).every(count => count === 0));
  const result = projectGeometry([{ id: 'native-empty', kind: 'brep', brep: empty }]);
  assert.equal(result.complete, true); assert.equal(result.coverage[0].kind, 'brep');
  assert.equal(result.coverage[0].status, 'empty'); assert.equal(result.coverage[0].skipped, undefined);
  assertWhitePng(await renderPng(result, { width: 320, height: 240 }), 320, 240);
  assert.equal(JSON.stringify(empty), before);
});

test('empty and nonempty scene items preserve identities and the nonempty projection exactly', () => {
  const { solid, empty } = nativeResults();
  const body: ProjectionItem = { id: 'body', kind: 'brep', brep: solid };
  const items: ProjectionItem[] = [{ id: 'authored-empty', kind: 'empty', reason: 'No Boolean intersection.' }, body, { id: 'native-empty', kind: 'brep', brep: empty }], before = JSON.stringify(items);
  for (const project of [projectGeometry, projectGeometryFourViews]) {
    const result = project(items), plain = project([body]);
    assert.equal(result.complete, true);
    assert.deepEqual(result.coverage.map(item => [item.id, item.status]), [['authored-empty', 'empty'], ['body', 'projected'], ['native-empty', 'empty']]);
    assert.deepEqual(result.views, plain.views);
    assert.equal(renderSvg(result), renderSvg(plain));
  }
  assert.equal(JSON.stringify(items), before);
});

test('missing input, invalid empty reasons and empty fill selections remain explicit errors', () => {
  assert.throws(() => projectBreps([]), /no B-rep/); assert.throws(() => projectFourViews([]), /no B-rep/);
  assert.throws(() => projectGeometry([]), /no geometry/); assert.throws(() => projectGeometryFourViews([]), /no geometry/);
  const { empty } = nativeResults();
  for (const strict of [true, false]) {
    for (const reason of [undefined, '', '  ', 0, false]) assert.throws(() => projectGeometry([{ id: 'empty', kind: 'empty', reason } as unknown as ProjectionItem], { strict }), /nonempty textual reason/);
    for (const item of [{ id: 'empty', kind: 'empty', reason: 'No material.' } as const, { id: 'empty', kind: 'brep', brep: empty } as const]) assert.throws(() => projectGeometry([item], { strict, fills: [{ item: 'empty', color: '#dbeafe' }] }), /no area|no adapted area/);
  }
});

test('vertex-only or invalid partial topology is not discarded as a valid empty result', () => {
  const { empty } = nativeResults();
  const vertexOnly: Brep = { ...empty, vertices: [{ id: 'point', point: [1, 2, 3], tolerance: 1e-7 }] };
  const result = projectGeometry([{ id: 'vertex-only', kind: 'brep', brep: vertexOnly }], { strict: false });
  assert.equal(result.complete, false); assert.equal(result.coverage[0].status, 'failed');
  assert.notEqual(result.coverage[0].status, 'empty');
});
