import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { starterDoc } from '@barocss/cad-model/doc';
import { createConstraintInspection } from '../src/sketch/constraintInspection.ts';
import { DENSE_OUTLINE_SEGMENT_LIMIT, isDenseSketchOutline } from '../src/ui/sketchPresentation.tsx';
import { SketchPanel } from '../src/ui/SketchPanel.tsx';
import type { SketchState } from '../src/viewport/Viewport.tsx';

function makePolygon(count: number): Extract<NonNullable<SketchState['shape']>, { kind: 'polygon' }> {
  const points: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    points.push([Math.round(Math.cos(a) * 20 * 100) / 100, Math.round(Math.sin(a) * 20 * 100) / 100]);
  }
  return { kind: 'polygon', closed: true, points };
}

test('#1969 isDenseSketchOutline triggers strictly above 24 segments and SketchPanel collapses dense point tables', () => {
  assert.equal(DENSE_OUTLINE_SEGMENT_LIMIT, 24);
  assert.equal(isDenseSketchOutline(4), false);
  assert.equal(isDenseSketchOutline(24), false);
  assert.equal(isDenseSketchOutline(25), true);
  assert.equal(isDenseSketchOutline(64), true);

  const doc = starterDoc();
  const inspection = createConstraintInspection();

  const renderPanel = (pointCount: number) => renderToStaticMarkup(
    createElement(SketchPanel, {
      sketch: {
        plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        tool: 'select',
        shape: makePolygon(pointCount),
        done: [],
        picked: [],
        editDim: null,
      },
      constraintInspection: inspection,
      constraintDocument: doc,
      toolLabel: 'Select',
      error: null,
      onShape: () => {},
    }),
  );

  const normalHtml = renderPanel(4);
  assert.doesNotMatch(normalHtml, /data-dense-outline-points/);
  assert.match(normalHtml, /aria-label="Outline points"/);

  const denseHtml = renderPanel(36);
  assert.match(denseHtml, /<details[^>]*data-dense-outline-points/);
  assert.match(denseHtml, /<summary>Outline points \(36\)<\/summary>/);
});
