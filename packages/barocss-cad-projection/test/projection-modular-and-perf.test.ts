import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  curveSvg as indexCurveSvg,
  renderPng as indexRenderPng,
  renderSvg as indexRenderSvg,
  VIEW_IDS as indexViewIds,
  createDetailView as indexCreateDetailView,
  renderVisualDiff as indexRenderVisualDiff,
  explodeBreps as indexExplodeBreps,
  rasterFillPolygons,
} from '../src/index.js';
import { curveSvg, renderPng, renderSvg } from '../src/render.js';
import { VIEW_IDS } from '../src/views.js';
import { createDetailView } from '../src/detail.js';
import { renderVisualDiff } from '../src/diff.js';
import { explodeBreps } from '../src/explode.js';
import { rasterShadedDepthTriangle } from '../src/inspect-raster.js';
import { visibleTriangleFills, type FillTriangle } from '../src/fill-visibility.js';

function naiveRasterShadedDepthTriangle(
  ids: Int32Array,
  depth: Float32Array,
  shade: Uint8Array,
  W: number,
  H: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  id: number,
  shadeVal: number,
): void {
  const xa = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
  const xb = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
  const ya = Math.max(0, Math.floor(Math.min(ay, by, cy)));
  const yb = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
  if (xa > xb || ya > yb) return;
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (Math.abs(area) < 1e-12) return;
  const positive = area > 0;
  for (let y = ya; y <= yb; y++) {
    const py = y + 0.5;
    const ayPy = ay - py, byPy = by - py, cyPy = cy - py;
    const row = y * W;
    for (let x = xa; x <= xb; x++) {
      const px = x + 0.5;
      const e0 = (bx - px) * cyPy - byPy * (cx - px);
      if (positive ? e0 < 0 : e0 > 0) continue;
      const e1 = (cx - px) * ayPy - cyPy * (ax - px);
      if (positive ? e1 < 0 : e1 > 0) continue;
      const w0 = e0 / area, w1 = e1 / area, w2 = 1 - w0 - w1;
      if (w2 < 0) continue;
      const z = w0 * az + w1 * bz + w2 * cz;
      const k = row + x;
      if (z > depth[k]) {
        depth[k] = z;
        ids[k] = id;
        shade[k] = shadeVal;
      }
    }
  }
}

test('subpath modules export identical references to root barrel', () => {
  assert.equal(renderSvg, indexRenderSvg);
  assert.equal(renderPng, indexRenderPng);
  assert.equal(curveSvg, indexCurveSvg);
  assert.equal(VIEW_IDS, indexViewIds);
  assert.equal(createDetailView, indexCreateDetailView);
  assert.equal(renderVisualDiff, indexRenderVisualDiff);
  assert.equal(explodeBreps, indexExplodeBreps);
});

test('scanline-clipped rasterShadedDepthTriangle matches naive full-AABB output bit-for-bit', () => {
  const W = 256, H = 256;
  const idsA = new Int32Array(W * H).fill(-1);
  const depthA = new Float32Array(W * H).fill(-Infinity);
  const shadeA = new Uint8Array(W * H).fill(255);

  const idsB = new Int32Array(W * H).fill(-1);
  const depthB = new Float32Array(W * H).fill(-Infinity);
  const shadeB = new Uint8Array(W * H).fill(255);

  const tris: [number, number, number, number, number, number, number, number, number, number, number][] = [
    // Slender positive-winding diagonal
    [12.3, 18.7, 1.0, 238.4, 226.2, 4.5, 245.1, 219.8, 4.2, 1, 182],
    // Reversed-winding diagonal crossing over the first
    [220.5, 25.1, 3.8, 19.2, 230.6, 2.2, 28.4, 237.9, 2.5, 2, 224],
    // Horizontal-edge triangle
    [30, 120, 5.0, 220, 120, 5.0, 125, 190, 6.0, 3, 200],
    // Partially out-of-bounds large triangle
    [-40.5, 80.2, 2.0, 290.1, 140.4, 3.0, 110.0, 295.5, 1.5, 4, 175],
    // Narrow vertical sliver
    [128.0, 5.0, 7.0, 130.5, 250.0, 7.0, 126.5, 248.0, 7.0, 5, 240],
  ];

  for (const [ax, ay, az, bx, by, bz, cx, cy, cz, id, s] of tris) {
    naiveRasterShadedDepthTriangle(idsA, depthA, shadeA, W, H, ax, ay, az, bx, by, bz, cx, cy, cz, id, s);
    rasterShadedDepthTriangle(idsB, depthB, shadeB, W, H, ax, ay, az, bx, by, bz, cx, cy, cz, id, s);
  }

  assert.deepEqual(idsB, idsA);
  assert.deepEqual(depthB, depthA);
  assert.deepEqual(shadeB, shadeA);
});

test('cell-scoped rasterFillPolygons produces bit-identical RGBA output to full-frame rasterFillPolygons', () => {
  const W = 400, H = 400;
  const fills = [
    {
      color: '#dbeafe',
      polygons: [
        [[0, 0], [80, 0], [80, 60], [0, 60]] as const,
        [[10, 10], [70, 20], [50, 55]] as const,
      ],
    },
    {
      color: '#fed7aa',
      polygons: [
        [[25, 15], [65, 15], [65, 45], [25, 45]] as const,
      ],
    },
  ];

  const fullImg = new Uint8ClampedArray(W * H * 4).fill(255);
  const cellImg = new Uint8ClampedArray(W * H * 4).fill(255);

  const cells = [
    { x: 0, y: 0, w: 200, h: 200, ox: 20, oy: 180, scale: 2 },
    { x: 200, y: 0, w: 200, h: 200, ox: 220, oy: 180, scale: 2 },
    { x: 0, y: 200, w: 200, h: 200, ox: 20, oy: 380, scale: 2 },
    { x: 200, y: 200, w: 200, h: 200, ox: 220, oy: 380, scale: 2 },
  ];

  for (const c of cells) {
    rasterFillPolygons(fullImg, W, H, fills, c.scale, c.ox, c.oy);
    rasterFillPolygons(cellImg, W, H, fills, c.scale, c.ox, c.oy, c.x, c.y, c.w, c.h);
  }

  assert.deepEqual(cellImg, fullImg);
});

test('retainedPieces flat 8x8 spatial grid handles heavy fragmentation deterministically', () => {
  const triangles: FillTriangle[] = [
    { points: [[0, 0, 0], [100, 0, 0], [100, 100, 0]], color: '#dbeafe' },
    { points: [[0, 0, 0], [100, 100, 0], [0, 100, 0]], color: '#dbeafe' },
  ];
  // 7x7 foreground occluder triangles force >8 retained pieces (activating the 8x8 grid).
  for (let gy = 0; gy < 7; gy++) {
    for (let gx = 0; gx < 7; gx++) {
      const x = 5 + gx * 13, y = 5 + gy * 13;
      triangles.push({
        points: [[x, y, 5], [x + 7, y + 1, 5], [x + 3.5, y + 7, 5]],
        color: '#fca5a5',
      });
    }
  }

  const first = visibleTriangleFills(triangles);
  const second = visibleTriangleFills(triangles);

  assert.equal(first.fills.length, 2);
  assert.ok(first.polygonCount > 100, `expected >100 clipped polygons, got ${first.polygonCount}`);
  assert.deepEqual(first, second);
});
