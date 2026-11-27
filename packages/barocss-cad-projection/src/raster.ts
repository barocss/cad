/** Shared CPU antialiased stroke primitive. Dash and phase are measured in image pixels. */
export function rasterSegment(img: Uint8ClampedArray, W: number, H: number, x0: number, y0: number, x1: number, y1: number, width: number, r: number, g: number, b: number, dash: number, phase: number): number {
  if (![W, H].every(n => Number.isInteger(n) && n > 0) || img.length !== W * H * 4 || ![x0, y0, x1, y1, width, r, g, b, dash, phase].every(n => Number.isFinite(n) && Math.abs(n) <= 1e12)) throw new Error('Raster stroke requires a valid image and finite bounded values.');
  const dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy, l = Math.sqrt(l2), h = width / 2 + 1;
  const xa = Math.max(0, Math.floor(Math.min(x0, x1) - h)), xb = Math.min(W - 1, Math.ceil(Math.max(x0, x1) + h)), ya = Math.max(0, Math.floor(Math.min(y0, y1) - h)), yb = Math.min(H - 1, Math.ceil(Math.max(y0, y1) + h));
  for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
    const px = x + 0.5 - x0, py = y + 0.5 - y0, t = l2 > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy) / l2)) : 0;
    if (dash > 0 && ((phase + t * l) % (2 * dash)) > dash) continue;
    const ex = px - t * dx, ey = py - t * dy, d = Math.sqrt(ex * ex + ey * ey);
    const a = width / 2 + 0.5 - d;
    if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) continue;
    const i = (y * W + x) * 4, k = Math.min(1, a);
    img[i] = img[i] * (1 - k) + r * k; img[i + 1] = img[i + 1] * (1 - k) + g * k; img[i + 2] = img[i + 2] * (1 - k) + b * k;
  }
  return phase + l;
}


/** Shared triangle depth/ID primitive. Larger depth wins; ties keep the previous ID.
 * Keep Float32 depth storage and arithmetic identical to the existing Agent renderer.
 */
export function rasterDepthTriangle(ids: Int32Array, depth: Float32Array, W: number, H: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number, id: number, independentThirdEdge = false): void {
  const xa = Math.max(0, Math.floor(Math.min(ax, bx, cx))), xb = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
  const ya = Math.max(0, Math.floor(Math.min(ay, by, cy))), yb = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax); if (Math.abs(area) < 1e-12) return;
  for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
    const px = x + 0.5, py = y + 0.5;
    const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area, w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
    // A fill's shared edge must use the same determinant with opposite signs on both triangles.
    // Reconstructing it as 1-w0-w1 can reject both triangles at an exactly covered pixel center.
    // Keep the original Agent depth path unchanged unless fill coverage explicitly opts in.
    const w2 = independentThirdEdge ? ((ax - px) * (by - py) - (ay - py) * (bx - px)) / area : 1 - w0 - w1;
    if (w0 < 0 || w1 < 0 || w2 < 0) continue;
    const z = w0 * az + w1 * bz + w2 * cz, k = y * W + x;
    if (z > depth[k]) { depth[k] = z; ids[k] = id; }
  }
}

/** Paint already-visible convex fill polygons with the shared CPU triangle mask. */
export function rasterFillPolygons(img: Uint8ClampedArray, W: number, H: number, fills: readonly import('./fill-visibility.js').ProjectedFill[], scale: number, ox: number, oy: number): void {
  if (!fills.length) return;
  const ids = new Int32Array(W * H).fill(-1), depth = new Float32Array(W * H).fill(-Infinity);
  const colors = fills.map(fill => [parseInt(fill.color.slice(1, 3), 16), parseInt(fill.color.slice(3, 5), 16), parseInt(fill.color.slice(5, 7), 16)]);
  fills.forEach((fill, id) => {
    for (const polygon of fill.polygons) {
      const a = polygon[0], ax = ox + scale * a[0], ay = oy - scale * a[1];
      for (let i = 1; i + 1 < polygon.length; i++) {
        const b = polygon[i], c = polygon[i + 1];
        // All polygons are already visibility-clipped. Paint order only resolves shared raster boundaries.
        rasterDepthTriangle(ids, depth, W, H, ax, ay, id, ox + scale * b[0], oy - scale * b[1], id, ox + scale * c[0], oy - scale * c[1], id, id, true);
      }
    }
  });
  for (let pixel = 0; pixel < ids.length; pixel++) {
    const id = ids[pixel]; if (id < 0) continue;
    const color = colors[id], at = pixel * 4; img[at] = color[0]; img[at + 1] = color[1]; img[at + 2] = color[2];
  }
}
