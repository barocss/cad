import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ProjectedXY } from '@barocss/cad';
import { renderPng, renderSvg, type ProjectionDocument } from '../src/index.js';
const square: readonly ProjectedXY[] = [[1, 1], [9, 1], [9, 9], [1, 9]];
const document = (polygons: readonly (readonly ProjectedXY[])[]): ProjectionDocument => ({ diagnostics: [], views: [{ id: 'manual', projection: { right: [1, 0, 0], up: [0, 1, 0], toward: [0, 0, 1], min: [0, 0], max: [10, 10], edges: [] }, fills: [{ color: '#DBEAFE', polygons }] }] });
test('manual clockwise fills normalize before SVG compound winding and CPU fan rendering', async () => {
  const clockwise = [...square].reverse(), mixed = document([square, clockwise]), before = JSON.stringify(mixed);
  const normalized = document([square, square]);
  assert.equal(renderSvg(mixed), renderSvg(normalized), 'opposite winding cannot cancel a same-color compound path');
  assert.deepEqual(await renderPng(mixed), await renderPng(normalized));
  assert.deepEqual(await renderPng(mixed), await renderPng(document([square])));
  assert.match(renderSvg(mixed), /fill="#dbeafe"/);
  assert.equal(JSON.stringify(mixed), before);
});
test('manual nonconvex, crossing and degenerate fills are rejected by both renderers', async () => {
  const invalid: ProjectedXY[][] = [
    [[1, 1], [9, 1], [5, 4], [9, 9], [1, 9]],
    [[1, 1], [9, 9], [1, 9], [9, 1]],
    [[1, 1], [5, 1], [9, 1]],
    [[1, 1], [9, 1], [9, 9], [1, 1], [1, 9]],
  ];
  for (const polygon of invalid) {
    const doc = document([polygon]);
    assert.throws(() => renderSvg(doc), /fill polygon/i);
    await assert.rejects(renderPng(doc), /fill polygon/i);
  }
});

test('clipping-coordinate roundoff does not reject an otherwise convex fill', async () => {
  const polygon: ProjectedXY[] = [[5, 5], [5 - 4 * Number.EPSILON, 5], [4, 5.1], [4.5, 4.5]];
  const doc = document([polygon]), clean = document([[polygon[0], polygon[2], polygon[3]]]);
  assert.doesNotThrow(() => renderSvg(doc));
  assert.deepEqual(await renderPng(doc), await renderPng(clean));
});
