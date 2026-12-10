import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart, evaluateSurface, faceGeometry } from '@barocss/cad';
import { projectBreps, projectFourViews, renderPng, renderSvg } from '../src/index.js';
import { buildChainCase, chainCaseIds, chainFeatures, chainInvalidCases, type ChainCaseId } from '../examples/chain-fixtures.js';

const expectedVolume: Record<ChainCaseId, number> = {
  'extrude-hole-fillet': 60 * 40 * 8 - Math.PI * 4 ** 2 * 8 - (25 - 25 * Math.PI / 4) * 8,
  'boolean-fillet': 12800 + 360 * Math.PI - 2 * Math.PI * (4 * (4 - Math.PI) + 8 / 6),
  'loft-rotate': 12 / 3 * (400 + 100 + 200),
  'sweep-rotate': Math.PI * 2 ** 2 * (20 + 8 * Math.PI / 2),
};
const close = (actual: number, expected: number, tolerance = 1e-7) => assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
const document = (features: ReturnType<typeof chainFeatures>) => ({ format: 'barocss-cad-part' as const, version: 1 as const, units: 'mm' as const, parameters: {}, features });
function dimensions(bytes: Uint8Array) { const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); return [view.getUint32(16), view.getUint32(20)]; }

for (const id of chainCaseIds) test(`${id}: actual authored chain, native geometry and CPU one/four/small outputs`, async () => {
  const fixture = buildChainCase(id), { brep, metadata } = fixture, before = JSON.stringify(brep), features = chainFeatures(id), sourceBefore = JSON.stringify(features);
  const actual = evaluateCadPart(document(features), undefined, { profile: true });
  assert.equal(actual.outputs.length, 1); assert.deepEqual(actual.outputs[0].brep, brep); assert.equal(JSON.stringify(features), sourceBefore);
  assert.equal(metadata.route.api, 'evaluateCadPart'); assert.equal(metadata.route.finalKind, features.at(-1)!.kind); assert.ok(actual.profile && Object.keys(actual.profile).length === features.length);
  assert.equal(actual.profile?.[features.at(-1)!.id]?.calls.finishes, id.endsWith('fillet') ? 1 : 0);
  if (id === 'boolean-fillet') assert.equal(actual.profile?.u.calls.booleans, 1);
  assert.equal(checkBrep(brep).valid, true); assert.deepEqual(checkBrep(brep).topology.map(body => body.genus), [id === 'extrude-hole-fillet' ? 1 : 0]);
  assert.ok(brep.bodies.every(body => body.kind === 'solid') && brep.shells.every(shell => shell.closed));
  close(brepMassProperties(brep, 1).volume, expectedVolume[id], 1e-6);
  assert.deepEqual(fixture.camera, { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] });
  if (id === 'extrude-hole-fillet') {
    const round = brep.faces.find(face => face.name === 'round.face'); assert.ok(round);
    const cylinder = faceGeometry(round); assert.equal(cylinder.kind, 'cylinder');
    if (cylinder.kind === 'cylinder') { close(cylinder.r, 5); close(cylinder.c[0], 55); close(cylinder.c[1], 5); close(Math.abs(cylinder.a[2]), 1); }
    assert.ok(metadata.changedFaceIds.includes(round.id));
  } else if (id === 'boolean-fillet') {
    assert.equal(metadata.changedFaceIds.length, 2); assert.ok(metadata.geometryProof.torus);
    for (const sample of metadata.geometryProof.torus.samples) {
      const p = sample.point; close((Math.hypot(p[0] - 20, p[1] - 20) - 4) ** 2 + (p[2] - 16) ** 2, 4);
      assert.ok(brep.faces.some(face => face.id === sample.face && metadata.changedFaceIds.includes(face.id)));
    }
  } else {
    const placement = metadata.geometryProof.placement; assert.ok(placement);
    assert.deepEqual(placement.matrix, [1, 0, 0, 0, 0, -1, 0, 1, 0]); assert.deepEqual(placement.offset, [0, 5, 1]);
    for (const sample of placement.samples) {
      const face = brep.faces.find(face => face.id === sample.face); assert.ok(face?.surface.kind === 'surface');
      const actualPoint = evaluateSurface(face.surface, sample.u, sample.v), p = sample.before, expected = [p[0], 5 - p[2], p[1] + 1];
      actualPoint.forEach((value, k) => close(value, expected[k], 1e-9));
    }
    if (id === 'loft-rotate') { assert.equal(metadata.geometryProof.loft?.length, 4); for (const sample of metadata.geometryProof.loft!) { close(sample.before[2], 6); close(Math.max(Math.abs(sample.before[0]), Math.abs(sample.before[1])), 7.5); close(sample.after[1], -1); } }
    else { assert.equal(metadata.geometryProof.sweep?.solidCrossSection, true); for (const sample of metadata.geometryProof.sweep!.samples) { const p = sample.point; close((Math.hypot(p[0] - 8, p[2] - 10) - 8) ** 2 + p[1] ** 2, 4); } }
    assert.equal(metadata.fillMode, 'whole-result'); assert.deepEqual(metadata.changedFaceIds, []);
  }
  for (const selection of fixture.fillSelections) if (selection.face) assert.ok(brep.faces.some(face => face.id === selection.face));
  const single = projectBreps([brep], { camera: fixture.camera, fills: fixture.fillSelections, segmentsPerQuarter: 12 }), four = projectFourViews([brep], { fills: fixture.fillSelections, segmentsPerQuarter: 12 });
  assert.equal(single.views[0].id, 'camera'); assert.deepEqual(four.views.map(view => view.id), ['front', 'top', 'right', 'iso']);
  for (const [projection, width, height, padding] of [[single, 900, 700, 40], [single, 320, 240, 16], [four, 1000, 1000, 40]] as const) {
    const options = { width, height, padding, hiddenLines: false }, svg = renderSvg(projection, options), png = await renderPng(projection, options);
    assert.deepEqual(dimensions(png), [width, height]); assert.doesNotMatch(svg, /stroke-dasharray|<text|<image|data:image/);
    assert.ok(projection.views.every(view => view.projection.edges.some(edge => edge.pieces.some(piece => piece.visible && piece.ink !== false))));
    assert.ok(projection.views.some(view => view.fills?.some(fill => fill.polygons.length)));
  }
  assert.equal(JSON.stringify(brep), before); assert.equal(metadata.inputUnchanged, true);
});

for (const id of chainCaseIds) test(`${id}: invalid native operation refuses before projection`, () => {
  for (const invalid of chainInvalidCases(id)) {
    const before = JSON.stringify(invalid.features);
    assert.throws(() => evaluateCadPart(document(invalid.features)), (caught: unknown) => {
      assert.ok(caught instanceof Error); const error = caught as Error & { code?: string; details?: { category?: string } };
      assert.equal(error.details?.category ?? error.code, invalid.expectedCategory); assert.match(error.message, new RegExp(invalid.messagePattern)); return true;
    });
    assert.equal(JSON.stringify(invalid.features), before);
  }
});
