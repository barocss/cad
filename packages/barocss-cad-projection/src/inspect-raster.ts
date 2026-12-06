import { rasterDepthTriangle } from './raster.js';

/** 3 × 5 bitmap font for digits 0-9 and uppercase 'E'. */
const GLYPHS: Record<string, readonly number[]> = {
  '0': [7, 5, 5, 5, 7],
  '1': [2, 6, 2, 2, 7],
  '2': [7, 1, 7, 4, 7],
  '3': [7, 1, 7, 1, 7],
  '4': [5, 5, 7, 1, 1],
  '5': [7, 4, 7, 1, 7],
  '6': [7, 4, 7, 5, 7],
  '7': [7, 1, 1, 1, 1],
  '8': [7, 5, 7, 5, 7],
  '9': [7, 5, 7, 1, 7],
  E: [7, 4, 7, 4, 7],
};

export function blendPixel(
  img: Uint8ClampedArray,
  W: number,
  H: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  a: number,
): void {
  if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
  const i = (y * W + x) * 4;
  if (a >= 1) {
    img[i] = r;
    img[i + 1] = g;
    img[i + 2] = b;
    return;
  }
  const inv = 1 - a;
  img[i] = img[i] * inv + r * a;
  img[i + 1] = img[i + 1] * inv + g * a;
  img[i + 2] = img[i + 2] * inv + b * a;
}

export function drawBadge(
  img: Uint8ClampedArray,
  W: number,
  H: number,
  x: number,
  y: number,
  text: string,
  rimR: number,
  rimG: number,
  rimB: number,
  bgR = 255,
  bgG = 255,
  bgB = 255,
): void {
  const S = 2;
  const w = text.length * 4 * S + S;
  const h = 5 * S + 2 * S;
  const x0 = Math.round(x - w / 2);
  const y0 = Math.round(y - h / 2);
  for (let yy = -1; yy <= h; yy++) {
    for (let xx = -1; xx <= w; xx++) {
      const rim = yy === -1 || xx === -1 || yy === h || xx === w;
      if (rim) blendPixel(img, W, H, x0 + xx, y0 + yy, rimR, rimG, rimB, 1);
      else blendPixel(img, W, H, x0 + xx, y0 + yy, bgR, bgG, bgB, 1);
    }
  }
  for (let c = 0; c < text.length; c++) {
    const g = GLYPHS[text[c]];
    if (!g) continue;
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 3; col++) {
        if (g[row] & (4 >> col)) {
          for (let sy = 0; sy < S; sy++) {
            for (let sx = 0; sx < S; sx++) {
              blendPixel(img, W, H, x0 + S + c * 4 * S + col * S + sx, y0 + S + row * S + sy, 20, 20, 20, 1);
            }
          }
        }
      }
    }
  }
}

/** Chamfer (1, √2) distance transform on an arbitrary-sized ID buffer (re-entrant). */
export function computeDistanceTransform(ids: Int32Array, dist: Float32Array, W: number, H: number): void {
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      const k = row + x;
      const f = ids[k];
      dist[k] =
        f < 0 || x === 0 || y === 0 || x === W - 1 || y === H - 1 ||
        ids[k - 1] !== f || ids[k + 1] !== f || ids[k - W] !== f || ids[k + W] !== f
          ? 0
          : Infinity;
    }
  }
  const sq2 = Math.SQRT2;
  for (let y = 1; y < H; y++) {
    const row = y * W;
    for (let x = 1; x < W - 1; x++) {
      const k = row + x;
      let d = dist[k];
      const a = dist[k - 1] + 1;
      if (a < d) d = a;
      const b = dist[k - W] + 1;
      if (b < d) d = b;
      const c = dist[k - W - 1] + sq2;
      if (c < d) d = c;
      const e = dist[k - W + 1] + sq2;
      if (e < d) d = e;
      dist[k] = d;
    }
  }
  for (let y = H - 2; y >= 0; y--) {
    const row = y * W;
    for (let x = W - 2; x >= 1; x--) {
      const k = row + x;
      let d = dist[k];
      const a = dist[k + 1] + 1;
      if (a < d) d = a;
      const b = dist[k + W] + 1;
      if (b < d) d = b;
      const c = dist[k + W + 1] + sq2;
      if (c < d) d = c;
      const e = dist[k + W - 1] + sq2;
      if (e < d) d = e;
      dist[k] = d;
    }
  }
}

/**
 * Scanline-clipped shaded triangle depth/ID rasterizer.
 * Produces bit-identical `ids`, `depth`, and `shade` buffers to full-AABB iteration
 * while skipping outside pixels on large/diagonal triangles via exact row span bounds.
 */
export function rasterShadedDepthTriangle(
  ids: Int32Array,
  depth: Float32Array,
  shade: Uint8Array | null,
  W: number,
  H: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
  id: number,
  shadeVal: number,
): void {
  if (!shade) {
    rasterDepthTriangle(ids, depth, W, H, ax, ay, az, bx, by, bz, cx, cy, cz, id);
    return;
  }
  const xa = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
  const xb = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
  const ya = Math.max(0, Math.floor(Math.min(ay, by, cy)));
  const yb = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
  if (xa > xb || ya > yb) return;
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (Math.abs(area) < 1e-12) return;
  const positive = area > 0;
  const useSpan = xb - xa > 16;
  const abMinY = ay < by ? ay : by, abMaxY = ay > by ? ay : by, abDy = by - ay, abDx = bx - ax;
  const bcMinY = by < cy ? by : cy, bcMaxY = by > cy ? by : cy, bcDy = cy - by, bcDx = cx - bx;
  const caMinY = cy < ay ? cy : ay, caMaxY = cy > ay ? cy : ay, caDy = ay - cy, caDx = ax - cx;
  const abHoriz = Math.abs(abDy) <= 1e-6, bcHoriz = Math.abs(bcDy) <= 1e-6, caHoriz = Math.abs(caDy) <= 1e-6;
  const abSlope = abHoriz ? 0 : abDx / abDy;
  const bcSlope = bcHoriz ? 0 : bcDx / bcDy;
  const caSlope = caHoriz ? 0 : caDx / caDy;

  for (let y = ya; y <= yb; y++) {
    const py = y + 0.5;
    let rowXa = xa;
    let rowXb = xb;
    if (useSpan) {
      const pyLo = py - 1e-6, pyHi = py + 1e-6;
      let spanLo = Infinity;
      let spanHi = -Infinity;
      if (pyHi >= abMinY && pyLo <= abMaxY) {
        if (abHoriz) {
          if (ax < spanLo) spanLo = ax; if (ax > spanHi) spanHi = ax;
          if (bx < spanLo) spanLo = bx; if (bx > spanHi) spanHi = bx;
        } else {
          const yc = py < abMinY ? abMinY : py > abMaxY ? abMaxY : py;
          const xi = ax + (yc - ay) * abSlope;
          if (xi < spanLo) spanLo = xi; if (xi > spanHi) spanHi = xi;
        }
      }
      if (pyHi >= bcMinY && pyLo <= bcMaxY) {
        if (bcHoriz) {
          if (bx < spanLo) spanLo = bx; if (bx > spanHi) spanHi = bx;
          if (cx < spanLo) spanLo = cx; if (cx > spanHi) spanHi = cx;
        } else {
          const yc = py < bcMinY ? bcMinY : py > bcMaxY ? bcMaxY : py;
          const xi = bx + (yc - by) * bcSlope;
          if (xi < spanLo) spanLo = xi; if (xi > spanHi) spanHi = xi;
        }
      }
      if (pyHi >= caMinY && pyLo <= caMaxY) {
        if (caHoriz) {
          if (cx < spanLo) spanLo = cx; if (cx > spanHi) spanHi = cx;
          if (ax < spanLo) spanLo = ax; if (ax > spanHi) spanHi = ax;
        } else {
          const yc = py < caMinY ? caMinY : py > caMaxY ? caMaxY : py;
          const xi = cx + (yc - cy) * caSlope;
          if (xi < spanLo) spanLo = xi; if (xi > spanHi) spanHi = xi;
        }
      }
      if (spanLo > spanHi) continue;
      const sLo = Math.floor(spanLo) - 1;
      const sHi = Math.ceil(spanHi) + 1;
      if (sLo > rowXa) rowXa = sLo;
      if (sHi < rowXb) rowXb = sHi;
      if (rowXa > rowXb) continue;
    }
    const ayPy = ay - py, byPy = by - py, cyPy = cy - py;
    const row = y * W;
    if (positive) {
      for (let x = rowXa; x <= rowXb; x++) {
        const px = x + 0.5;
        const e0 = (bx - px) * cyPy - byPy * (cx - px);
        if (e0 < 0) continue;
        const e1 = (cx - px) * ayPy - cyPy * (ax - px);
        if (e1 < 0) continue;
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
    } else {
      for (let x = rowXa; x <= rowXb; x++) {
        const px = x + 0.5;
        const e0 = (bx - px) * cyPy - byPy * (cx - px);
        if (e0 > 0) continue;
        const e1 = (cx - px) * ayPy - cyPy * (ax - px);
        if (e1 > 0) continue;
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
}

export function clipTriangleByPlane(
  p0: readonly [number, number, number],
  p1: readonly [number, number, number],
  p2: readonly [number, number, number],
  nx: number, ny: number, nz: number, offset: number,
): [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]][] {
  const pts = [p0, p1, p2];
  const d = pts.map(p => p[0] * nx + p[1] * ny + p[2] * nz - offset);
  const inside = d.map(v => v <= 1e-9);
  const count = (inside[0] ? 1 : 0) + (inside[1] ? 1 : 0) + (inside[2] ? 1 : 0);
  if (count === 0) return [];
  if (count === 3) return [[p0, p1, p2]];
  const poly: [number, number, number][] = [];
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3;
    const a = pts[i], b = pts[j], da = d[i], db = d[j];
    const inA = inside[i], inB = inside[j];
    if (inA) poly.push([a[0], a[1], a[2]]);
    if (inA !== inB) {
      const t = da / (da - db);
      poly.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
  }
  if (poly.length === 3) return [[poly[0], poly[1], poly[2]]];
  if (poly.length === 4) return [[poly[0], poly[1], poly[2]], [poly[0], poly[2], poly[3]]];
  return [];
}
