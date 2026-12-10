import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, projectBrepHiddenLines } from '@barocss/cad';
import { registerCadPartsOperations } from '../src/registry.ts';

registerCadPartsOperations();

const document = {
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features: [
    { id: 'g', kind: 'worm-wheel', worm: { axialModule: 3, starts: 2, diameter: 44, hand: 'right' }, teeth: 30, faceWidth: 20, bore: 20 },
  ],
};
const snapshot = evaluateCadPart(document, undefined, { profile: true });
const wheel = snapshot.outputs[0].brep;
const view = { toward: [340 - 65, -420, 300 - 65], up: [0, 0, 1] };

test('worm-wheel tooth-side silhouettes stay continuous across smooth G1 seams (#869)', () => {
  const before = JSON.stringify(wheel);
  const drawing = projectBrepHiddenLines([wheel], view, { segmentsPerQuarter: 12 });
  const fragmentedSilhouettes = drawing.edges.filter(
    edge => edge.kind === 'silhouette' && edge.pieces.filter(piece => piece.visible && piece.ink !== false).length >= 2,
  );
  assert.deepEqual(fragmentedSilhouettes.map(edge => edge.name), [], 'no tooth-side silhouette should fragment across a smooth G1 seam');
  for (const name of ['g.flankL#25.2~sil0', 'g.filletR#26.3~sil0', 'g.flankR#27.2~sil0']) {
    const edge = drawing.edges.find(candidate => candidate.name === name);
    assert.ok(edge, `missing expected tooth silhouette ${name}`);
    const visible = edge.pieces.filter(piece => piece.visible && piece.ink !== false);
    assert.equal(visible.length, 1, `${name} must remain one unbroken visible silhouette`);
  }
  // Real inter-tooth occlusion on g_s148_2 (covered by tooth #20 at +11mm depth) remains occluded.
  const occludedEdge = drawing.edges.find(edge => edge.name === 'g_s148_2');
  assert.ok(occludedEdge);
  assert.ok(occludedEdge.pieces.some(piece => !piece.visible && piece.ink !== false), 'real inter-tooth occlusion must remain hidden');
  assert.equal(JSON.stringify(wheel), before);
});

test('a genuine foreground solid still hides the covered interval of a smooth worm-wheel tooth silhouette', () => {
  const cover = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [20, -60], max: [45, -45] },
      { id: 'e', kind: 'extrude', sketch: 's', from: 5, height: 25 },
    ],
  }).outputs[0].brep;
  assert.ok(checkBrep(cover, { strict: true }).valid);
  const drawing = projectBrepHiddenLines([wheel, cover], view, { segmentsPerQuarter: 12, prefixes: ['w.', 'c.'] });
  const flank = drawing.edges.find(edge => edge.name === 'w.g.filletR#26.3~sil0');
  assert.ok(flank);
  assert.ok(flank.pieces.some(piece => !piece.visible), 'foreground solid must occlude the smooth tooth silhouette');
});
