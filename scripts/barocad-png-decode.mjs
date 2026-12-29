/**
 * Pure-Node pixel coverage and 8-bit RGB/RGBA PNG decoding helpers for `barocad-gpu-verify`.
 */

export function hexToRgb(hex) {
  const cleaned = String(hex ?? '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(cleaned)) {
    return [
      parseInt(cleaned[0] + cleaned[0], 16),
      parseInt(cleaned[1] + cleaned[1], 16),
      parseInt(cleaned[2] + cleaned[2], 16),
    ];
  }
  if (/^[0-9a-f]{6}$/i.test(cleaned)) {
    return [
      parseInt(cleaned.slice(0, 2), 16),
      parseInt(cleaned.slice(2, 4), 16),
      parseInt(cleaned.slice(4, 6), 16),
    ];
  }
  return [14, 21, 34];
}

export function estimateCornerBackgroundRgb(rgba, width, height, fallbackRgb = [255, 255, 255]) {
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (w <= 0 || h <= 0 || rgba.length < w * h * 4) {
    return { rgb: [...fallbackRgb], consistent: false };
  }
  const m = Math.min(4, Math.floor(Math.min(w, h) / 8));
  const coords = [
    [m, m],
    [w - 1 - m, m],
    [m, h - 1 - m],
    [w - 1 - m, h - 1 - m],
  ];
  const samples = coords.map(([x, y]) => {
    const i = (y * w + x) * 4;
    return [rgba[i], rgba[i + 1], rgba[i + 2]];
  });
  const med = [0, 1, 2].map((c) => {
    const vals = samples.map((s) => s[c]).sort((a, b) => a - b);
    return Math.round((vals[1] + vals[2]) * 0.5);
  });
  let agree = 0;
  for (const s of samples) {
    if (Math.abs(s[0] - med[0]) <= 16 && Math.abs(s[1] - med[1]) <= 16 && Math.abs(s[2] - med[2]) <= 16) {
      agree++;
    }
  }
  return agree >= 3
    ? { rgb: med, consistent: true }
    : { rgb: [...fallbackRgb], consistent: false };
}

export function computeAdaptiveNonBackgroundRatio(rgba, width, height, fallbackBgRgb, tolerance = 8) {
  const pixelCount = Math.floor(rgba.length / 4);
  if (pixelCount <= 0) return 0;
  const { rgb: cornerRgb, consistent } = estimateCornerBackgroundRgb(rgba, width, height, fallbackBgRgb);
  if (!consistent) return computeNonBackgroundRatio(rgba, fallbackBgRgb, tolerance);
  const bgDiff = Math.max(
    Math.abs(cornerRgb[0] - fallbackBgRgb[0]),
    Math.abs(cornerRgb[1] - fallbackBgRgb[1]),
    Math.abs(cornerRgb[2] - fallbackBgRgb[2]),
  );
  if (bgDiff > 16) return computeNonBackgroundRatio(rgba, cornerRgb, tolerance);
  let nonBg = 0;
  for (let i = 0; i < pixelCount * 4; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    const matchCorner = Math.abs(r - cornerRgb[0]) <= tolerance && Math.abs(g - cornerRgb[1]) <= tolerance && Math.abs(b - cornerRgb[2]) <= tolerance;
    const matchFallback = Math.abs(r - fallbackBgRgb[0]) <= tolerance && Math.abs(g - fallbackBgRgb[1]) <= tolerance && Math.abs(b - fallbackBgRgb[2]) <= tolerance;
    if (!matchCorner && !matchFallback) nonBg++;
  }
  return nonBg / pixelCount;
}

export function computeNonBackgroundRatio(rgba, bgRgb, tolerance = 8) {
  const pixelCount = Math.floor(rgba.length / 4);
  if (pixelCount <= 0) return 0;
  let nonBg = 0;
  for (let i = 0; i < pixelCount * 4; i += 4) {
    const dr = Math.abs(rgba[i] - bgRgb[0]);
    const dg = Math.abs(rgba[i + 1] - bgRgb[1]);
    const db = Math.abs(rgba[i + 2] - bgRgb[2]);
    if (dr > tolerance || dg > tolerance || db > tolerance) {
      nonBg++;
    }
  }
  return nonBg / pixelCount;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Pure-Node PNG decoder for 8-bit RGB/RGBA non-interlaced PNGs. */
export function decodePngToRgba(pngBytes, inflateSync) {
  const buf = Buffer.isBuffer(pngBytes) ? pngBytes : Buffer.from(pngBytes);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (buf.length < 33 || !sig.every((b, i) => buf[i] === b)) {
    throw new Error('Invalid PNG signature.');
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) break;
    const chunk = buf.subarray(dataStart, dataEnd);
    if (type === 'IHDR') {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8];
      colorType = chunk[9];
    } else if (type === 'IDAT') {
      idatChunks.push(chunk);
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }
  if (!width || !height || bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format: ${width}x${height} bitDepth=${bitDepth} colorType=${colorType}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const recon = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (1 + stride)];
    const srcStart = y * (1 + stride) + 1;
    const dstStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[srcStart + x];
      const a = x >= bpp ? recon[dstStart + x - bpp] : 0;
      const b = y > 0 ? recon[dstStart - stride + x] : 0;
      const c = y > 0 && x >= bpp ? recon[dstStart - stride + x - bpp] : 0;
      let out = val;
      if (filter === 1) out = (val + a) & 0xff;
      else if (filter === 2) out = (val + b) & 0xff;
      else if (filter === 3) out = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) out = (val + paethPredictor(a, b, c)) & 0xff;
      recon[dstStart + x] = out;
    }
  }
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = i * bpp;
    const d = i * 4;
    rgba[d] = recon[s];
    rgba[d + 1] = recon[s + 1];
    rgba[d + 2] = recon[s + 2];
    rgba[d + 3] = bpp === 4 ? recon[s + 3] : 255;
  }
  return { width, height, rgba };
}
