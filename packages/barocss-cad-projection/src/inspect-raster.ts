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

const CLIP_PLANE_EPS = 1e-9;

function clipPlaneParam(da: number, db: number): number {
  const denom = da - db;
  if (!Number.isFinite(denom) || Math.abs(denom) <= 1e-30) return 0;
  const t = da / denom;
  if (!Number.isFinite(t)) return 0;
  return t <= 0 ? 0 : t >= 1 ? 1 : t;
}

export function clipTriangleByPlane(
  p0: readonly [number, number, number],
  p1: readonly [number, number, number],
  p2: readonly [number, number, number],
  nx: number, ny: number, nz: number, offset: number,
): [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]][] {
  const pts = [p0, p1, p2];
  const d = [
    p0[0] * nx + p0[1] * ny + p0[2] * nz - offset,
    p1[0] * nx + p1[1] * ny + p1[2] * nz - offset,
    p2[0] * nx + p2[1] * ny + p2[2] * nz - offset,
  ];
  if (!Number.isFinite(d[0]) || !Number.isFinite(d[1]) || !Number.isFinite(d[2])) return [];
  // Keep triangles lying entirely inside or coplanar within CLIP_PLANE_EPS.
  if (d[0] <= CLIP_PLANE_EPS && d[1] <= CLIP_PLANE_EPS && d[2] <= CLIP_PLANE_EPS) return [[p0, p1, p2]];
  // For triangles that leave the kept half-space, classify strictly against d <= 0 so every
  // crossing edge satisfies da <= 0 < db (or vice versa) and t = da / (da - db) stays in [0, 1].
  const inside = [d[0] <= 0, d[1] <= 0, d[2] <= 0];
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
      const t = clipPlaneParam(da, db);
      poly.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
  }
  if (poly.length === 3) return [[poly[0], poly[1], poly[2]]];
  if (poly.length === 4) return [[poly[0], poly[1], poly[2]], [poly[0], poly[2], poly[3]]];
  return [];
}

/** Return the 3D intersection segment where a triangle crosses the clip plane, or null. */
export function clipTriangleCutSegment(
  p0: readonly [number, number, number],
  p1: readonly [number, number, number],
  p2: readonly [number, number, number],
  nx: number, ny: number, nz: number, offset: number,
): [[number, number, number], [number, number, number]] | null {
  const pts = [p0, p1, p2];
  const d = [
    p0[0] * nx + p0[1] * ny + p0[2] * nz - offset,
    p1[0] * nx + p1[1] * ny + p1[2] * nz - offset,
    p2[0] * nx + p2[1] * ny + p2[2] * nz - offset,
  ];
  if (!Number.isFinite(d[0]) || !Number.isFinite(d[1]) || !Number.isFinite(d[2])) return null;
  const inside = [d[0] <= 0, d[1] <= 0, d[2] <= 0];
  const count = (inside[0] ? 1 : 0) + (inside[1] ? 1 : 0) + (inside[2] ? 1 : 0);
  if (count === 0 || count === 3) return null;
  const cuts: [number, number, number][] = [];
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3;
    if (inside[i] !== inside[j]) {
      const a = pts[i], b = pts[j];
      const t = clipPlaneParam(d[i], d[j]);
      cuts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
  }
  if (cuts.length !== 2) return null;
  const dx = cuts[1][0] - cuts[0][0], dy = cuts[1][1] - cuts[0][1], dz = cuts[1][2] - cuts[0][2];
  return Math.hypot(dx, dy, dz) > 1e-6 ? [cuts[0], cuts[1]] : null;
}

/** Clip a 3D line segment to the half-space dot(p, n) <= offset. */
export function clipSegmentByPlane(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  nx: number, ny: number, nz: number, offset: number,
): [[number, number, number], [number, number, number]] | null {
  const da = a[0] * nx + a[1] * ny + a[2] * nz - offset;
  const db = b[0] * nx + b[1] * ny + b[2] * nz - offset;
  if (!Number.isFinite(da) || !Number.isFinite(db)) return null;
  if (da <= CLIP_PLANE_EPS && db <= CLIP_PLANE_EPS) return [[a[0], a[1], a[2]], [b[0], b[1], b[2]]];
  const inA = da <= 0;
  const inB = db <= 0;
  if (!inA && !inB) return null;
  const t = clipPlaneParam(da, db);
  const hit: [number, number, number] = [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
  return inA ? [[a[0], a[1], a[2]], hit] : [hit, [b[0], b[1], b[2]]];
}

/**
 * Antialiased 3D depth-tested line segment rasterizer inside a single inspection cell.
 * Tests each pixel against the 3x3 minimum of the clipped surface Z-buffer so silhouettes
 * and corner edges render crisply while rear occluded edges are hidden (or dashed).
 */
export function rasterDepthTestedSegment(
  img: Uint8ClampedArray,
  W: number,
  H: number,
  depth: Float32Array,
  cellW: number,
  ox: number,
  oy: number,
  x0: number, y0: number, z0: number,
  x1: number, y1: number, z1: number,
  width: number,
  r: number, g: number, b: number,
  dash: number,
  phase: number,
  depthBias: number,
  visiblePass: boolean,
  cellH: number = cellW,
): number {
  const dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy, l = Math.sqrt(l2), h = width / 2 + 1;
  const xa = Math.max(0, Math.floor(Math.min(x0, x1) - h));
  const xb = Math.min(cellW - 1, Math.ceil(Math.max(x0, x1) + h));
  const ya = Math.max(0, Math.floor(Math.min(y0, y1) - h));
  const yb = Math.min(cellH - 1, Math.ceil(Math.max(y0, y1) + h));
  if (xa > xb || ya > yb) return phase + l;

  const invL2 = l2 > 0 ? 1 / l2 : 0;
  const halfWidthPlusHalf = width / 2 + 0.5;
  const hasDash = dash > 0;
  const dashPeriod = 2 * dash;
  const dz = z1 - z0;

  for (let ly = ya; ly <= yb; ly++) {
    const py = ly + 0.5 - y0;
    const dstRow = (oy + ly) * W + ox;
    for (let lx = xa; lx <= xb; lx++) {
      const px = lx + 0.5 - x0;
      let t = l2 > 0 ? (px * dx + py * dy) * invL2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      if (hasDash && ((phase + t * l) % dashPeriod) > dash) continue;
      const ex = px - t * dx, ey = py - t * dy;
      const a = halfWidthPlusHalf - Math.sqrt(ex * ex + ey * ey);
      if (a <= 0) continue;

      const pz = z0 + t * dz;
      // 3x3 minimum surface depth: if any neighbor is at or behind the edge, the edge is visible.
      let minSurf = Infinity;
      const ny0 = ly > 0 ? ly - 1 : 0;
      const ny1 = ly + 1 < cellH ? ly + 1 : cellH - 1;
      const nx0 = lx > 0 ? lx - 1 : 0;
      const nx1 = lx + 1 < cellW ? lx + 1 : cellW - 1;
      for (let ny = ny0; ny <= ny1; ny++) {
        const row = ny * cellW;
        for (let nx = nx0; nx <= nx1; nx++) {
          const dVal = depth[row + nx];
          if (dVal < minSurf) minSurf = dVal;
        }
      }
      const isVisible = pz >= minSurf - depthBias;
      if (isVisible !== visiblePass) continue;

      const gx = ox + lx, gy = oy + ly;
      if (gx < 0 || gy < 0 || gx >= W || gy >= H) continue;
      const i = (dstRow + lx) * 4;
      const k = a < 1 ? a : 1;
      const invK = 1 - k;
      img[i] = img[i] * invK + r * k;
      img[i + 1] = img[i + 1] * invK + g * k;
      img[i + 2] = img[i + 2] * invK + b * k;
    }
  }
  return phase + l;
}
