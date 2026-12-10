import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart } from '@barocss/cad';
import { projectBreps, projectFourViews, renderSvg, renderPng, type ProjectionDocument } from '../src/index.js';
import { featureCaseIds, featureInput, invalidFeatureInputs } from '../examples/feature-inputs.js';
import { buildFeatureCase } from '../examples/feature-fixtures.js';
const dimensions = (bytes: Uint8Array) => { const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); return [view.getUint32(16), view.getUint32(20)]; };
function contains(polygon: readonly (readonly number[])[], p: readonly number[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) { const a = polygon[i], b = polygon[j]; if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside; }
  return inside;
}
function coloredAt(document: ProjectionDocument, x: number, y: number) {
  const p = document.views[0].projection, q = [x * p.right[0] + y * p.right[1], x * p.up[0] + y * p.up[1]];
  return document.views[0].fills?.some(fill => fill.polygons.some(polygon => contains(polygon, q))) ?? false;
}
for (const id of featureCaseIds) test(`${id}: native admission precedes one/four/small CPU projection`, async () => {
  const fixture = buildFeatureCase(id), before = JSON.stringify(fixture.breps), inputBefore = JSON.stringify(fixture.input);
  assert.ok(fixture.breps.length > 0); assert.equal(fixture.breps.length, fixture.final.outputs.length);
  fixture.breps.forEach((brep, i) => assert.equal(brep, fixture.final.outputs[i].brep, 'all actual native outputs are retained'));
  assert.equal(fixture.input.features.find(feature => feature.id === fixture.metadata.qualifiedFeatureId)?.kind, fixture.metadata.qualifiedKind);
  assert.equal(fixture.metadata.finalKind, fixture.input.features.at(-1)!.kind); assert.equal(fixture.metadata.inputUnchanged, true);
  assert.equal(fixture.stages.size, fixture.input.features.length); assert.equal(fixture.stages.get(fixture.input.features.at(-1)!.id)?.snapshot, fixture.final);
  const single = projectBreps(fixture.breps, { camera: fixture.camera, fills: fixture.fillSelections }), four = projectFourViews(fixture.breps, { fills: fixture.fillSelections });
  assert.deepEqual(four.views.map(view => view.id), ['front', 'top', 'right', 'iso']);
  for (const [document, width, height, padding] of [[single, 900, 700, 40], [four, 1000, 1000, 40], [single, 320, 240, 16]] as const) {
    const options = { width, height, padding, hiddenLines: false };
    assert.doesNotMatch(renderSvg(document, options), /stroke-dasharray|<text|<image|data:image/);
    assert.deepEqual(dimensions(await renderPng(document, options)), [width, height]);
    assert.ok(document.views.every(view => view.projection.edges.some(edge => edge.pieces.some(piece => piece.visible && piece.ink !== false))));
    assert.ok(document.views.some(view => view.fills?.some(fill => fill.polygons.length > 0)));
  }
  const face = fixture.breps[0].faces.find(face => face.name?.endsWith('.top')) ?? fixture.breps[0].faces[0]; assert.ok(face.name);
  const byId = projectBreps(fixture.breps, { camera: fixture.camera, fills: [{ bodyIndex: 0, face: face.id, color: '#dcfce7' }] });
  const byName = projectBreps(fixture.breps, { camera: fixture.camera, fills: [{ bodyIndex: 0, face: face.name, color: '#dcfce7' }] });
  assert.equal(renderSvg(byId), renderSvg(byName)); assert.deepEqual(byId.fillSelections, byName.fillSelections);
  assert.throws(() => projectBreps(fixture.breps, { fills: [{ bodyIndex: 0, face: 'missing-native-face', color: '#dcfce7' }] }), /does not exist/);
  if (id === 'linear-pattern-touching' || id === 'linear-feature-pattern' || id === 'rectangular-feature-pattern') {
    const top = projectBreps(fixture.breps, { view: 'top', fills: fixture.fillSelections });
    const centers = id === 'linear-pattern-touching' ? [[5, 5], [15, 5], [25, 5]] : id === 'linear-feature-pattern' ? [[10, 10], [26, 10], [42, 10]] : [[10, 10], [26, 10], [42, 10], [10, 26], [26, 26], [42, 26]];
    assert.equal(centers.length, id === 'rectangular-feature-pattern' ? 6 : 3);
    for (const [x, y] of centers) assert.equal(coloredAt(top, x, y), false, `real through opening ${x},${y} remains unfilled`);
    assert.equal(coloredAt(top, 2, 2), true, 'actual stock remains filled');
  }
  assert.equal(JSON.stringify(fixture.breps), before); assert.equal(JSON.stringify(fixture.input), inputBefore);
});
for (const id of featureCaseIds) test(`${id}: invalid authored input refuses before projection`, () => {
  for (const control of invalidFeatureInputs(id)) {
    const before = JSON.stringify(control.input);
    assert.throws(() => evaluateCadPart(control.input), (caught: unknown) => {
      assert.ok(caught instanceof Error); const error = caught as Error & { code?: string; details?: { category?: string } };
      assert.equal(error.details?.category ?? error.code, control.category); assert.match(error.message, new RegExp(control.messagePattern)); return true;
    });
    assert.equal(JSON.stringify(control.input), before);
  }
});
test('the eight documents are portable and return independent literal inputs', () => {
  assert.equal(featureCaseIds.length, 8);
  for (const id of featureCaseIds) { const input = featureInput(id); assert.deepEqual(JSON.parse(JSON.stringify(input)), input); assert.notEqual(featureInput(id), input); }
  const input = featureInput('rectangular-feature-pattern'), feature = input.features.at(-1)!; assert.equal(feature.kind, 'rectangular-feature-pattern');
  if (feature.kind === 'rectangular-feature-pattern') assert.equal(feature.count2, 2);
});
