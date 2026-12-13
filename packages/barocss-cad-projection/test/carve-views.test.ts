import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('carve-views: 2-view carved solid projects cleanly into 4 orthographic/isometric views', () => {
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'front',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        profile: 'loop',
        segments: [
          { kind: 'line', start: [-25, 0] },
          { kind: 'line', start: [25, 0] },
          { kind: 'line', start: [25, 10] },
          { kind: 'line', start: [10, 20] },
          { kind: 'line', start: [-10, 20] },
          { kind: 'line', start: [-25, 10] },
        ],
      },
      {
        id: 'side',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
        profile: 'rectangle',
        min: [-12, 0],
        max: [12, 20],
      },
      {
        id: 'carved',
        kind: 'carve-views',
        views: ['front', 'side'],
      },
    ],
  });

  const brep = part.outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  assert.ok(brepMassProperties(brep, 1).volume > 10000);

  const doc = projectFourViews([brep]);
  assert.deepEqual(doc.views.map(view => view.id), ['front', 'top', 'right', 'iso']);
  for (const view of doc.views) {
    const visiblePieces = view.projection.edges.flatMap(edge => edge.pieces).filter(piece => piece.visible && piece.ink !== false);
    assert.ok(visiblePieces.length >= 4, `view ${view.id} must have visible projected edges`);
  }
  const svg = renderSvg(doc, { width: 640, height: 480 });
  assert.ok(svg.includes('<svg') && svg.includes('</svg>'));
});
