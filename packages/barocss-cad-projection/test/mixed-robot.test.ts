import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMixedRobot } from '../examples/robot-mixed-fixture.js';
import { projectGeometry, renderPng, renderSvg } from '../src/index.js';

test('attached mixed-representation robot: one camera, all four families visible, hidden rendering off', async () => {
  const fixture = buildMixedRobot(), before = JSON.stringify(fixture.items);
  assert.deepEqual(fixture.metadata.counts, { bodies: 21, curves: 2, trimmedSurfaces: 1, meshes: 1, total: 25 });
  assert.equal(fixture.items.length, 25);
  assert.equal(new Set(fixture.items.map(item => item.id)).size, 25);
  const document = projectGeometry(fixture.items, { camera: fixture.camera, surfaceSegments: 16, chordTolerance: .03 });
  assert.equal(document.complete, true); assert.equal(document.partial, false);
  assert.deepEqual(document.views.map(view => view.id), ['camera']);
  assert.ok(document.coverage.every(receipt => receipt.status === 'projected'));
  for (const kind of ['brep', 'curve', 'surface', 'mesh']) assert.ok(document.coverage.filter(receipt => receipt.kind === kind).reduce((sum, receipt) => sum + receipt.views.reduce((n, view) => n + view.visiblePieces, 0), 0) > 0, `${kind} contributes visible ink to the same camera image`);
  for (const id of ['upper-cable', 'fore-cable', 'upper-vented-guard', 'elbow-gearbox-cover']) assert.ok(document.coverage.find(receipt => receipt.id === id)!.views[0].visiblePieces > 0, `${id} remains visible as an attached robot component`);
  assert.ok(document.coverage.some(receipt => receipt.views[0].hiddenPieces > 0), 'occlusion metadata is retained despite hidden rendering being disabled');
  assert.ok(document.coverage.find(receipt => receipt.id === 'upper-vented-guard')!.diagnostics.length > 0);
  assert.ok(document.coverage.find(receipt => receipt.id === 'elbow-gearbox-cover')!.diagnostics.length > 0);
  const options = { width: 1400, height: 1100, padding: 50, hiddenLines: false } as const;
  const svg = renderSvg(document, options);
  assert.doesNotMatch(svg, /stroke-dasharray|<text|<foreignObject|<canvas/);
  assert.match(svg, /data-view="camera"/);
  const png = await renderPng(document, options), dimensions = new DataView(png.buffer, png.byteOffset);
  assert.deepEqual([dimensions.getUint32(16), dimensions.getUint32(20)], [1400, 1100]);
  assert.equal(JSON.stringify(fixture.items), before);
});
