import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart, faceGeometry, reevaluate } from '@barocss/cad';
import { buildRepeatedLoft, repeatedLoftFeatures, repeatedLoftInvalidCases } from '../examples/repeated-loft-fixture.js';
const document = (features: ReturnType<typeof repeatedLoftFeatures>) => ({ format: 'barocss-cad-part' as const, version: 1 as const, units: 'mm' as const, parameters: {}, features });
const close = (actual: number, expected: number) => assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= 1e-9, `${actual} differs from ${expected}`);

test('the actual loft/rotation/linear-pattern result contains two native closed frusta', () => {
  const fixture = buildRepeatedLoft(), features = repeatedLoftFeatures(), before = JSON.stringify(features), native = evaluateCadPart(document(features), undefined, { profile: true });
  assert.equal(native.outputs.length, 1); assert.deepEqual(fixture.brep, native.outputs[0].brep); assert.equal(JSON.stringify(features), before);
  assert.equal(native.outputs[0].representation, 'planar'); assert.equal(native.outputs[0].brep.source.family, 'polyhedral-boolean');
  const check = checkBrep(fixture.brep); assert.equal(check.valid, true); assert.deepEqual(check.topology.map(body => body.genus), [0, 0]);
  assert.equal(fixture.brep.bodies.length, 2); assert.ok(fixture.brep.bodies.every(body => body.kind === 'solid')); assert.ok(fixture.brep.shells.every(shell => shell.closed));
  close(brepMassProperties(fixture.brep, 1).volume, 2 * (12 / 3) * (400 + 100 + 200));
  assert.equal(native.profile?.repeat.calls.booleans, 1); assert.equal(native.profile?.repeat.calls.planarBooleans, 1);
  const expected: number[][] = [];
  for (const offset of [0, 30]) for (const [half, y] of [[10, 5], [5, -7]]) for (const x of [-half, half]) for (const z of [-half, half]) expected.push([offset + x, y, z + 1]);
  assert.equal(fixture.brep.vertices.length, expected.length);
  for (const point of expected) assert.equal(fixture.brep.vertices.filter(vertex => Math.hypot(...vertex.point.map((x, k) => x - point[k])) <= 1e-9).length, 1, 'all sixteen actual translated native corners exist once');
  for (const array of [fixture.brep.bodies, fixture.brep.shells, fixture.brep.faces, fixture.brep.loops, fixture.brep.coedges, fixture.brep.edges, fixture.brep.vertices]) assert.equal(new Set(array.map(entity => entity.id)).size, array.length);
  assert.deepEqual(fixture.metadata.bounds.min, [-10, -7, -9]); assert.deepEqual(fixture.metadata.bounds.max, [40, 5, 11]);
  assert.deepEqual(fixture.camera, { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] });
});

test('native IDs are observed after Boolean rebuilding and both actual top faces are uniquely selectable', () => {
  const fixture = buildRepeatedLoft(), { metadata } = fixture;
  assert.equal(metadata.selectedFaces.length, 2); assert.deepEqual(metadata.identity, { faceIdsChanged: 6, edgeIdsChanged: 12, vertexIdsChanged: 8, rule: metadata.identity.rule });
  for (const selected of metadata.selectedFaces) {
    const actual = fixture.brep.faces.filter(face => face.id === selected.id); assert.equal(actual.length, 1); assert.equal(actual[0].name, selected.copy ? 'L.top@1' : 'L.top');
    assert.ok(metadata.sourceBrep.faces.some(face => face.id === selected.beforeId && face.name === 'L.top')); assert.notEqual(selected.id, selected.beforeId);
    assert.equal(fixture.brep.faces.some(face => face.id === selected.beforeId), false, 'a stale source ID is not an output selector');
    const plane = faceGeometry(actual[0]); assert.equal(plane.kind, 'plane');
    if (plane.kind === 'plane') { close(plane.o[1], -7); close(plane.n[0], 0); close(plane.n[1], -1); close(plane.n[2], 0); }
    assert.deepEqual(selected.center, [selected.copy * 30, -7, 1]);
  }
  for (const copy of metadata.copies) {
    close(copy.volume, 2800); assert.equal(copy.check.valid, true); assert.deepEqual(copy.check.topology.map(body => body.genus), [0]);
    assert.equal(copy.vertices.length, 8); assert.equal(copy.faces.length, 6); assert.equal(copy.edges.length, 12);
    for (const vertex of copy.vertices) vertex.actual.forEach((x, k) => close(x, vertex.before[k] + (k === 0 ? copy.index * 30 : 0)));
    for (const edge of copy.edges) for (const sample of edge.samples) sample.actual.forEach((x, k) => close(x, sample.expected[k]));
  }
});

test('native pattern execution preserves the reused source B-rep and all authored inputs', () => {
  const features = repeatedLoftFeatures(), sourceFeatures = features.slice(0, -1), sourceBefore = JSON.stringify(sourceFeatures), source = evaluateCadPart(document(sourceFeatures), undefined, { profile: true });
  const original = source.outputs[0].brep, nativeBefore = JSON.stringify(original), documentBefore = JSON.stringify(source.document), fullBefore = JSON.stringify(features);
  const result = reevaluate(source, { document: document(features) });
  // The public recomputation arrays list non-sketch features (part-model.ts sketch branch).
  assert.deepEqual(result.recomputation.reused, ['L', 'r']); assert.deepEqual(result.recomputation.evaluated, ['repeat']);
  assert.equal(result.profile?.repeat.calls.booleans, 1); close(brepMassProperties(result.outputs[0].brep, 1).volume, 5600);
  assert.equal(JSON.stringify(original), nativeBefore); assert.equal(JSON.stringify(source.document), documentBefore); assert.equal(JSON.stringify(sourceFeatures), sourceBefore); assert.equal(JSON.stringify(features), fullBefore);
});

test('invalid native count and spacing controls fail explicitly without input mutation', () => {
  for (const control of repeatedLoftInvalidCases()) {
    const before = JSON.stringify(control.features);
    assert.throws(() => evaluateCadPart(document(control.features)), (caught: unknown) => {
      assert.ok(caught instanceof Error); const error = caught as Error & { code?: string; details?: { category?: string } };
      assert.equal(error.details?.category ?? error.code, control.category); assert.match(error.message, new RegExp(control.messagePattern)); return true;
    });
    assert.equal(JSON.stringify(control.features), before);
  }
});
