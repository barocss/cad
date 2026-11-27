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

