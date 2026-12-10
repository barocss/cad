import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { projectExplodedText, renderSvg } from '../src/index.js';

function ovalContour(cx: number, cy: number, rx: number, ry: number, reverse = false) {
  return Array.from({ length: 8 }, (_, idx) => {
    const i = reverse ? (8 - idx) % 8 : idx;
    const ang = (i * Math.PI) / 4;
    const on = i % 2 === 0;
    const scaleX = on ? rx : rx / Math.cos(Math.PI / 4);
    const scaleY = on ? ry : ry / Math.cos(Math.PI / 4);
    return { x: cx + scaleX * Math.cos(ang), y: cy + scaleY * Math.sin(ang), onCurve: on };
  });
}

test('projectExplodedText projects exact cubic BSpline curves and extruded glyph B-rep with inner hole', () => {
  const contours = [
    ovalContour(15, 15, 10, 12, false),
    ovalContour(15, 15, 5, 7, true),
  ];
  const projected = projectExplodedText(contours, {
    idPrefix: 'glyph_O',
    tolerance: 0.01,
    height: 4,
    projection: { view: 'top' },
  });
  assert.ok(projected.exploded.cubicCurves.length >= 2);
  assert.equal(projected.exploded.components[0].holes.length, 1);
  assert.equal(projected.extruded?.check.valid, true);
  assert.equal(projected.document.complete, true);
  assert.ok(projected.document.coverage.every(c => c.status === 'projected'));
  const svg = renderSvg(projected.document);
  assert.ok(svg.includes('<path'));
});
