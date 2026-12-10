import type { BrepProjection } from '@barocss/cad';
import type { ProjectedFill } from './fill-visibility.js';

export interface ProjectedRasterFillFace {
  readonly faceId: string;
  readonly indexOffset: number;
  readonly indexCount: number;
}

export interface ProjectedRasterFillMesh {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  readonly faces: readonly ProjectedRasterFillFace[];
  readonly faceColors: ReadonlyMap<string, string>;
}

/** Shared CPU antialiased stroke primitive. Dash and phase are measured in image pixels.
 * Uses an exact scanline strip bound per row: O(L * width) instead of O(L^2) on diagonals,
 * producing bit-identical RGBA output to full bounding-box iteration.
 */
export function rasterSegment(
  img: Uint8ClampedArray,
  W: number,
  H: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  width: number,
  r: number,
  g: number,
  b: number,
  dash: number,
  phase: number,
): number {
  if (
    !Number.isInteger(W) || W <= 0 ||
    !Number.isInteger(H) || H <= 0 ||
    img.length !== W * H * 4 ||
    !Number.isFinite(x0) || Math.abs(x0) > 1e12 ||
    !Number.isFinite(y0) || Math.abs(y0) > 1e12 ||
    !Number.isFinite(x1) || Math.abs(x1) > 1e12 ||
    !Number.isFinite(y1) || Math.abs(y1) > 1e12 ||
    !Number.isFinite(width) || Math.abs(width) > 1e12 ||
    !Number.isFinite(r) || Math.abs(r) > 1e12 ||
    !Number.isFinite(g) || Math.abs(g) > 1e12 ||
    !Number.isFinite(b) || Math.abs(b) > 1e12 ||
    !Number.isFinite(dash) || Math.abs(dash) > 1e12 ||
    !Number.isFinite(phase) || Math.abs(phase) > 1e12
  ) {
    throw new Error('Raster stroke requires a valid image and finite bounded values.');
  }
  const dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy, l = Math.sqrt(l2), h = width / 2 + 1;
  const xa = Math.max(0, Math.floor(Math.min(x0, x1) - h));
  const xb = Math.min(W - 1, Math.ceil(Math.max(x0, x1) + h));
  const ya = Math.max(0, Math.floor(Math.min(y0, y1) - h));
  const yb = Math.min(H - 1, Math.ceil(Math.max(y0, y1) + h));
  if (xa > xb || ya > yb) return phase + l;

  const invL2 = l2 > 0 ? 1 / l2 : 0;
  const halfWidthPlusHalf = width / 2 + 0.5;
  const hasDash = dash > 0;
  const dashPeriod = 2 * dash;
  const absDy = Math.abs(dy);
  const useStrip = absDy > 1e-6 && xb - xa > 4 * h + 4;
  const invDy = useStrip ? 1 / dy : 0;

  for (let y = ya; y <= yb; y++) {
    const pyAbs = y + 0.5;
    const py = pyAbs - y0;
    let rowXa = xa;
    let rowXb = xb;
    if (useStrip) {
      let tA = (py - h) * invDy;
      let tB = (py + h) * invDy;
      if (tA > tB) {
        const tmp = tA;
        tA = tB;
        tB = tmp;
      }
      if (tA < 0) tA = 0;
      else if (tA > 1) tA = 1;
      if (tB < 0) tB = 0;
      else if (tB > 1) tB = 1;
      const xA = x0 + tA * dx;
      const xB = x0 + tB * dx;
      const sLo = Math.floor(Math.min(xA, xB) - h);
      const sHi = Math.ceil(Math.max(xA, xB) + h);
      if (sLo > rowXa) rowXa = sLo;
      if (sHi < rowXb) rowXb = sHi;
      if (rowXa > rowXb) continue;
    }
    const rowOffset = y * W;
    for (let x = rowXa; x <= rowXb; x++) {
      const px = x + 0.5 - x0;
      let t = l2 > 0 ? (px * dx + py * dy) * invL2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      if (hasDash && ((phase + t * l) % dashPeriod) > dash) continue;
      const ex = px - t * dx, ey = py - t * dy;
      const a = halfWidthPlusHalf - Math.sqrt(ex * ex + ey * ey);
      if (a <= 0) continue;
      const i = (rowOffset + x) * 4;
      const k = a < 1 ? a : 1;
      const invK = 1 - k;
      img[i] = img[i] * invK + r * k;
      img[i + 1] = img[i + 1] * invK + g * k;
      img[i + 2] = img[i + 2] * invK + b * k;
    }
  }
  return phase + l;
}

/** Shared triangle depth/ID primitive. Larger depth wins; ties keep the previous ID.
 * Keeps Float32 depth storage and exact IEEE-754 edge arithmetic identical to the legacy
 * Agent renderer while early-rejecting outside pixels before division and hoisting row terms.
 */
export function rasterDepthTriangle(
  ids: Int32Array,
  depth: Float32Array | Float64Array,
  W: number,
  H: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  id: number,
  independentThirdEdge = false,
): void {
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
    const ayPy = ay - py;
    const byPy = by - py;
    const cyPy = cy - py;
    const rowOffset = y * W;
    if (positive) {
      if (independentThirdEdge) {
        for (let x = rowXa; x <= rowXb; x++) {
          const px = x + 0.5;
          const e0 = (bx - px) * cyPy - byPy * (cx - px);
          if (e0 < 0) continue;
          const e1 = (cx - px) * ayPy - cyPy * (ax - px);
          if (e1 < 0) continue;
          const e2 = (ax - px) * byPy - ayPy * (bx - px);
          if (e2 < 0) continue;
          const z = (e0 / area) * az + (e1 / area) * bz + (e2 / area) * cz;
          const k = rowOffset + x;
          if (z > depth[k]) { depth[k] = z; ids[k] = id; }
        }
      } else {
        for (let x = rowXa; x <= rowXb; x++) {
          const px = x + 0.5;
          const e0 = (bx - px) * cyPy - byPy * (cx - px);
          if (e0 < 0) continue;
          const e1 = (cx - px) * ayPy - cyPy * (ax - px);
          if (e1 < 0) continue;
          const w0 = e0 / area, w1 = e1 / area, w2 = 1 - w0 - w1;
          if (w2 < 0) continue;
          const z = w0 * az + w1 * bz + w2 * cz;
          const k = rowOffset + x;
          if (z > depth[k]) { depth[k] = z; ids[k] = id; }
        }
      }
    } else if (independentThirdEdge) {
      for (let x = rowXa; x <= rowXb; x++) {
        const px = x + 0.5;
        const e0 = (bx - px) * cyPy - byPy * (cx - px);
        if (e0 > 0) continue;
        const e1 = (cx - px) * ayPy - cyPy * (ax - px);
        if (e1 > 0) continue;
        const e2 = (ax - px) * byPy - ayPy * (bx - px);
        if (e2 > 0) continue;
        const z = (e0 / area) * az + (e1 / area) * bz + (e2 / area) * cz;
        const k = rowOffset + x;
        if (z > depth[k]) { depth[k] = z; ids[k] = id; }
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
        const k = rowOffset + x;
        if (z > depth[k]) { depth[k] = z; ids[k] = id; }
      }
    }
  }
}

/** Paint already-visible convex fill polygons with the shared CPU triangle mask.
 * Optional cell bounds scope the Z-buffer to the target viewport cell (4x less memory and
 * compositing work on 2x2 four-view sheets while producing bit-identical RGBA output).
 */
export function rasterFillPolygons(
  img: Uint8ClampedArray,
  W: number,
  H: number,
  fills: readonly ProjectedFill[],
  scale: number,
  ox: number,
  oy: number,
  cellX = 0,
  cellY = 0,
  cellW = W,
  cellH = H,
): void {
  if (!fills.length) return;
  const cx0 = Math.max(0, Math.floor(cellX));
  const cy0 = Math.max(0, Math.floor(cellY));
  const cw = Math.min(W - cx0, Math.ceil(cellW));
  const ch = Math.min(H - cy0, Math.ceil(cellH));
  if (cw <= 0 || ch <= 0) return;

  const ids = new Int32Array(cw * ch).fill(-1);
  const depth = new Float32Array(cw * ch).fill(-Infinity);
  const colors = fills.map(fill => [parseInt(fill.color.slice(1, 3), 16), parseInt(fill.color.slice(3, 5), 16), parseInt(fill.color.slice(5, 7), 16)]);
  fills.forEach((fill, id) => {
    for (const polygon of fill.polygons) {
      const a = polygon[0];
      const ax = (ox + scale * a[0]) - cx0;
      const ay = (oy - scale * a[1]) - cy0;
      for (let i = 1; i + 1 < polygon.length; i++) {
        const b = polygon[i], c = polygon[i + 1];
        // All polygons are already visibility-clipped. Paint order only resolves shared raster boundaries.
        rasterDepthTriangle(
          ids, depth, cw, ch,
          ax, ay, id,
          (ox + scale * b[0]) - cx0, (oy - scale * b[1]) - cy0, id,
          (ox + scale * c[0]) - cx0, (oy - scale * c[1]) - cy0, id,
          id, true,
        );
      }
    }
  });
  for (let y = 0; y < ch; y++) {
    const srcRow = y * cw;
    const dstRow = (cy0 + y) * W + cx0;
    for (let x = 0; x < cw; x++) {
      const id = ids[srcRow + x];
      if (id < 0) continue;
      const color = colors[id], at = (dstRow + x) * 4;
      img[at] = color[0];
      img[at + 1] = color[1];
      img[at + 2] = color[2];
    }
  }
}

/** Fast O(T) Z-buffer raster fill directly from tessellated B-rep meshes without 2D polygon clipping.
 * Unselected faces act as opaque occluders (id = 0) so foreground parts properly hide rear colored faces.
 */
export function rasterFillMeshes(
  img: Uint8ClampedArray,
  W: number,
  H: number,
  meshes: readonly ProjectedRasterFillMesh[],
  basis: Pick<BrepProjection, 'right' | 'up' | 'toward'>,
  scale: number,
  ox: number,
  oy: number,
  cellX = 0,
  cellY = 0,
  cellW = W,
  cellH = H,
): void {
  if (!meshes.length) return;
  const cx0 = Math.max(0, Math.floor(cellX));
  const cy0 = Math.max(0, Math.floor(cellY));
  const cw = Math.min(W - cx0, Math.ceil(cellW));
  const ch = Math.min(H - cy0, Math.ceil(cellH));
  if (cw <= 0 || ch <= 0) return;

  const ids = new Int32Array(cw * ch).fill(-1);
  const depth = new Float64Array(cw * ch).fill(-Infinity);
  const colorToId = new Map<string, number>();
  const colors: [number, number, number][] = [];
  const getColorId = (hex: string): number => {
    let id = colorToId.get(hex);
    if (id === undefined) {
      id = colors.length + 1;
      colorToId.set(hex, id);
      colors.push([parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]);
    }
    return id;
  };

  const rx = basis.right[0], ry = basis.right[1], rz = basis.right[2];
  const ux = basis.up[0], uy = basis.up[1], uz = basis.up[2];
  const tx = basis.toward[0], ty = basis.toward[1], tz = basis.toward[2];
  const localOx = ox - cx0;
  const localOy = oy - cy0;

  let minZ = Infinity;
  let maxZ = -Infinity;
  const projectedMeshes = meshes.map(mesh => {
    const pos = mesh.positions;
    const vCount = pos.length / 3;
    const proj = new Float64Array(vCount * 3);
    for (let v = 0; v < vCount; v++) {
      const i = v * 3;
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      proj[i] = localOx + scale * (x * rx + y * ry + z * rz);
      proj[i + 1] = localOy - scale * (x * ux + y * uy + z * uz);
      const pz = x * tx + y * ty + z * tz;
      proj[i + 2] = pz;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }
    return proj;
  });

  // Deterministic per-body tie-break prevents Z-fighting striping on flush/coplanar mated faces
  // while staying orders of magnitude smaller than physical wall clearances.
  const zSpan = Number.isFinite(minZ) && Number.isFinite(maxZ) ? maxZ - minZ : 0;
  const bodyTieEps = Math.max(1e-5, zSpan * 1e-7);

  for (let meshIndex = 0; meshIndex < meshes.length; meshIndex++) {
    const mesh = meshes[meshIndex];
    const proj = projectedMeshes[meshIndex];
    const idx = mesh.indices;
    const zBias = -meshIndex * bodyTieEps;
    for (const face of mesh.faces) {
      const hex = mesh.faceColors.get(face.faceId);
      const id = hex !== undefined ? getColorId(hex) : 0;
      const end = face.indexOffset + face.indexCount;
      for (let t = face.indexOffset; t < end; t += 3) {
        const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
        rasterDepthTriangle(
          ids, depth, cw, ch,
          proj[a], proj[a + 1], proj[a + 2] + zBias,
          proj[b], proj[b + 1], proj[b + 2] + zBias,
          proj[c], proj[c + 1], proj[c + 2] + zBias,
          id, true,
        );
      }
    }
  }

  if (!colors.length) return;
  for (let y = 0; y < ch; y++) {
    const srcRow = y * cw;
    const dstRow = (cy0 + y) * W + cx0;
    for (let x = 0; x < cw; x++) {
      const id = ids[srcRow + x];
      if (id <= 0) continue;
      const color = colors[id - 1];
      const at = (dstRow + x) * 4;
      img[at] = color[0];
      img[at + 1] = color[1];
      img[at + 2] = color[2];
    }
  }
}
