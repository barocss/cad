import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { evaluateCadPart, type CadPartDocument } from '@barocss/cad';
import { projectGeometryFourViews, rasterSegment, renderPng, renderSvg } from '../src/index.js';

function naiveRasterSegment(
  img: Uint8ClampedArray, W: number, H: number,
  x0: number, y0: number, x1: number, y1: number,
  width: number, r: number, g: number, b: number, dash: number, phase: number,
): number {
  const dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy, l = Math.sqrt(l2), h = width / 2 + 1;
  const xa = Math.max(0, Math.floor(Math.min(x0, x1) - h)), xb = Math.min(W - 1, Math.ceil(Math.max(x0, x1) + h));
  const ya = Math.max(0, Math.floor(Math.min(y0, y1) - h)), yb = Math.min(H - 1, Math.ceil(Math.max(y0, y1) + h));
  for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
    const px = x + 0.5 - x0, py = y + 0.5 - y0, t = l2 > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy) / l2)) : 0;
    if (dash > 0 && ((phase + t * l) % (2 * dash)) > dash) continue;
    const ex = px - t * dx, ey = py - t * dy, d = Math.sqrt(ex * ex + ey * ey);
    const a = width / 2 + 0.5 - d;
    if (a <= 0) continue;
    const i = (y * W + x) * 4, k = Math.min(1, a);
    img[i] = img[i] * (1 - k) + r * k;
    img[i + 1] = img[i + 1] * (1 - k) + g * k;
    img[i + 2] = img[i + 2] * (1 - k) + b * k;
  }
  return phase + l;
}

function decodePngRgb(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: Uint8Array[] = [];
  for (let at = 8; at < bytes.length;) {
    const size = view.getUint32(at);
    if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  return { width: view.getUint32(16), height: view.getUint32(20), rows: inflateSync(Buffer.concat(chunks)) };
}

test('optimized O(L) rasterSegment matches naive full-AABB output bit-for-bit across orientations and dashes', () => {
  const W = 400, H = 400;
  const cases: [number, number, number, number, number, number, number][] = [
    [10, 10, 390, 390, 1.6, 0, 0],
    [390, 20, 15, 380, 2.4, 4, 1.5],
    [20, 200, 380, 200.5, 1.6, 0, 0],
    [200, 10, 200.2, 390, 0.9, 4, 0],
    [10, 50, 390, 80, 1.6, 4, 2.2],
    [50, 10, 80, 390, 1.6, 0, 0],
    [150, 150, 150, 150, 1.6, 0, 0],
  ];
  for (const [x0, y0, x1, y1, width, dash, phase] of cases) {
    const a = new Uint8ClampedArray(W * H * 4).fill(255);
    const b = new Uint8ClampedArray(W * H * 4).fill(255);
    const pa = rasterSegment(a, W, H, x0, y0, x1, y1, width, 30, 32, 38, dash, phase);
    const pb = naiveRasterSegment(b, W, H, x0, y0, x1, y1, width, 30, 32, 38, dash, phase);
    assert.equal(pa, pb);
    assert.deepEqual(a, b, `pixel mismatch for (${x0},${y0})->(${x1},${y1})`);
  }
});

test('fillMode: raster respects foreground occlusion, matches vector fill regions, and rejects SVG', async () => {
  const docInput: CadPartDocument = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
      { id: 'back', kind: 'extrude', sketch: 's1', height: 10 },
      { id: 's2', kind: 'sketch', profile: 'rectangle', min: [10, -20], max: [30, -5] },
      { id: 'front', kind: 'extrude', sketch: 's2', height: 10 },
    ],
  };
  const evaluated = evaluateCadPart(docInput);
  const items = evaluated.outputs.map(o => ({ id: o.id, kind: 'brep' as const, brep: o.brep }));
  const fills = [{ item: 'back', color: '#dbeafe' }];

  const vecDoc = projectGeometryFourViews(items, { fills, fillMode: 'vector' });
  const rasDoc = projectGeometryFourViews(items, { fills, fillMode: 'raster' });

  assert.equal(rasDoc.views[0].fills, undefined);
  assert.ok(rasDoc.views[0].rasterFills?.length === 2);
  assert.throws(() => renderSvg(rasDoc), /vector fills/);

  const vecPng = decodePngRgb(await renderPng(vecDoc, { width: 600, height: 600, padding: 20 }));
  const rasPng = decodePngRgb(await renderPng(rasDoc, { width: 600, height: 600, padding: 20 }));

  let vecBlue = 0, rasBlue = 0, diffPixels = 0;
  for (let y = 0; y < 600; y++) {
    const stride = 600 * 3 + 1;
    for (let x = 0; x < 600; x++) {
      const i = y * stride + 1 + x * 3;
      const vb = vecPng.rows[i] === 0xdb && vecPng.rows[i + 1] === 0xea && vecPng.rows[i + 2] === 0xfe;
      const rb = rasPng.rows[i] === 0xdb && rasPng.rows[i + 1] === 0xea && rasPng.rows[i + 2] === 0xfe;
      if (vb) vecBlue++;
      if (rb) rasBlue++;
      if (vb !== rb) diffPixels++;
    }
  }
  assert.ok(vecBlue > 1000 && rasBlue > 1000);
  // Raster vs vector fill agree on >99% of filled pixels (only subpixel boundary ties may differ).
  assert.ok(diffPixels / vecBlue < 0.01, `raster/vector diff ratio too high: ${diffPixels}/${vecBlue}`);
});

test('optimized O(L) rasterSegment significantly outperforms naive full-AABB on long diagonals (#924)', () => {
  const W = 800, H = 800;
  const imgA = new Uint8ClampedArray(W * H * 4).fill(255);
  const imgB = new Uint8ClampedArray(W * H * 4).fill(255);
  // Warmup
  rasterSegment(imgA, W, H, 10, 10, 790, 790, 1.6, 30, 32, 38, 0, 0);
  naiveRasterSegment(imgB, W, H, 10, 10, 790, 790, 1.6, 30, 32, 38, 0, 0);

  const tNaive0 = performance.now();
  for (let i = 0; i < 12; i++) naiveRasterSegment(imgB, W, H, 10 + i, 10, 790, 790 - i, 1.6, 30, 32, 38, 0, 0);
  const naiveMs = performance.now() - tNaive0;

  const tFast0 = performance.now();
  for (let i = 0; i < 12; i++) rasterSegment(imgA, W, H, 10 + i, 10, 790, 790 - i, 1.6, 30, 32, 38, 0, 0);
  const fastMs = performance.now() - tFast0;

  assert.deepEqual(imgA, imgB);
  assert.ok(fastMs * 5 < naiveMs, `expected >=5x diagonal speedup: fast=${fastMs.toFixed(2)}ms vs naive=${naiveMs.toFixed(2)}ms`);
});
