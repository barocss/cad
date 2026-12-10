import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { rasterDepthTriangle, rasterFillPolygons } from '../src/raster.js';

test('fill triangles cover the measured facet shared edge without changing legacy depth coverage', () => {
  const width = 1000, height = 500, scale = 21, ox = 540, oy = 460;
  // Actual top-view triangles from the native facet-cube through-bore Boolean.
  const polygons: [number, number][][] = [[[10, 0], [13.601, 3.601000000000001], [13.601, 5]], [[10, 0], [13.601, 0], [13.601, 3.601000000000001]]];
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  rasterFillPolygons(rgba, width, height, [{ color: '#fed7aa', polygons }], scale, ox, oy);
  const ids = new Int32Array(width * height).fill(-1), depth = new Float32Array(width * height).fill(-Infinity);
  for (const polygon of polygons) {
    const [a, b, c] = polygon.map(([x, y]) => [ox + scale * x, oy - scale * y]);
    rasterDepthTriangle(ids, depth, width, height, a[0], a[1], 0, b[0], b[1], 0, c[0], c[1], 0, 0);
  }
  for (let index = 0; index < 9; index++) {
    const x = 767 - index * 2, y = 442 + index * 2, at = (y * width + x) * 4;
    assert.deepEqual([...rgba.subarray(at, at + 3)], [254, 215, 170], `actual covered pixel ${x},${y}`);
    assert.equal(ids[y * width + x], -1, 'default Agent primitive retains its prior strict arithmetic');
  }
  for (const [x, y] of [[700, 400], [750, 250], [900, 450]]) {
    const at = (y * width + x) * 4;
    assert.deepEqual([...rgba.subarray(at, at + 3)], [255, 255, 255], 'true outside pixels stay unpainted');
  }
});
