// Runnable documentation sample for @barocss/cad-projection (included by docs/packages/cad-projection/index.md).
import test from 'node:test';
import assert from 'node:assert/strict';

// #region import
import { evaluateCadPart } from '@barocss/cad';
import { part } from '@barocss/cad/api';
import {
  projectGeometry,
  projectGeometryFourViews,
  renderSvg,
  renderPng,
} from '@barocss/cad-projection';
// #endregion import

test('projectGeometry renders deterministic SVG and CPU PNG without a browser or GPU', async () => {
  // #region project
  const bracket = part('Bracket')
    .box({ w: 80, d: 40, h: 10 })
    .hole(p => p.faces().facing('+z').first(), { d: 8, x: 20, y: 20 });

  const snapshot = evaluateCadPart(bracket.doc);
  const brep = snapshot.outputs[0].brep;
  const items = [{ id: 'bracket', kind: 'brep', brep }];

  const doc = projectGeometry(items, {
    camera: { position: [240, -320, 220], target: [40, 20, 5], up: [0, 0, 1] },
    fills: [{ item: 'bracket', color: '#dbeafe' }],
  });

  const svg = renderSvg(doc, { compactFills: true, hiddenLines: true });
  const png = await renderPng(doc, { hiddenLines: true, width: 320, height: 240 });
  const fourView = projectGeometryFourViews(items);
  // #endregion project

  assert.equal(doc.complete, true);
  assert.ok(svg.startsWith('<svg') && svg.includes('</svg>'));
  assert.ok(png instanceof Uint8Array && png.length > 100);
  // PNG magic header: 0x89 0x50 0x4E 0x47
  assert.deepEqual([...png.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.equal(fourView.views.length, 4);
});
