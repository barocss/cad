// HDRI 2D CDF importance-sampling table builder & balance-heuristic MIS helpers (#1547).

export interface EnvImportanceCdf {
  readonly width: number;
  readonly height: number;
  readonly totalWeight: number;
  /** Marginal CDF over rows `[0..height-1]`, normalized to `[0, 1]`. */
  readonly marginalCdf: Float32Array;
  /** Row-conditional CDFs `[height * width]`, each row normalized to `[0, 1]`. */
  readonly conditionalCdf: Float32Array;
  /** Per-texel spherical-area-weighted PDF values `[height * width]`. */
  readonly texelPdf: Float32Array;
}

const PI = Math.PI;
const TWO_PI = 2 * Math.PI;

/**
 * Builds a 2D separable importance-sampling CDF from an equirectangular RGBA8 environment map,
 * weighting each texel by `luminance * sin(theta)` so solid-angle sampling concentrates rays
 * toward bright light sources (sun, studio softboxes).
 */
export function buildEnvImportanceCdf(rgba: Uint8Array, width: number, height: number): EnvImportanceCdf {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const marginalCdf = new Float32Array(h);
  const conditionalCdf = new Float32Array(w * h);
  const texelPdf = new Float32Array(w * h);
  const rowSums = new Float32Array(h);

  let totalWeight = 0;
  for (let y = 0; y < h; y++) {
    const theta = ((y + 0.5) / h) * PI;
    const sinTheta = Math.max(1e-4, Math.sin(theta));
    let rowSum = 0;
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const p = (rowOff + x) * 4;
      // Convert sRGB 8-bit to approximate linear luminance.
      const r = (rgba[p] ?? 0) / 255;
      const g = (rgba[p + 1] ?? 0) / 255;
      const b = (rgba[p + 2] ?? 0) / 255;
      const lum = 0.2126 * (r * r) + 0.7152 * (g * g) + 0.0722 * (b * b);
      const weight = Math.max(1e-6, lum) * sinTheta;
      rowSum += weight;
      conditionalCdf[rowOff + x] = rowSum;
      texelPdf[rowOff + x] = weight;
    }
    rowSums[y] = rowSum;
    totalWeight += rowSum;
    marginalCdf[y] = totalWeight;
    if (rowSum > 0) {
      for (let x = 0; x < w; x++) conditionalCdf[rowOff + x] /= rowSum;
      conditionalCdf[rowOff + w - 1] = 1;
    }
  }

  if (totalWeight > 0) {
    for (let y = 0; y < h; y++) marginalCdf[y] /= totalWeight;
    marginalCdf[h - 1] = 1;
    const scalePdf = (w * h) / (TWO_PI * PI * totalWeight);
    for (let y = 0; y < h; y++) {
      const theta = ((y + 0.5) / h) * PI;
      const sinTheta = Math.max(1e-4, Math.sin(theta));
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        texelPdf[rowOff + x] = (texelPdf[rowOff + x] * scalePdf) / sinTheta;
      }
    }
  }

  return { width: w, height: h, totalWeight, marginalCdf, conditionalCdf, texelPdf };
}

/**
 * Builds a 2D separable importance-sampling CDF from an unclamped linear HDR RGBA float32
 * equirectangular environment map using true linear luminance weighted by `sin(theta)`.
 */
export function buildEnvImportanceCdfHdr(rgba: Float32Array, width: number, height: number): EnvImportanceCdf {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const marginalCdf = new Float32Array(h);
  const conditionalCdf = new Float32Array(w * h);
  const texelPdf = new Float32Array(w * h);

  let totalWeight = 0;
  for (let y = 0; y < h; y++) {
    const theta = ((y + 0.5) / h) * PI;
    const sinTheta = Math.max(1e-4, Math.sin(theta));
    let rowSum = 0;
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const p = (rowOff + x) * 4;
      const r = Math.min(65504, Math.max(0, Number.isFinite(rgba[p]) ? rgba[p] : 0));
      const g = Math.min(65504, Math.max(0, Number.isFinite(rgba[p + 1]) ? rgba[p + 1] : 0));
      const b = Math.min(65504, Math.max(0, Number.isFinite(rgba[p + 2]) ? rgba[p + 2] : 0));
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const weight = Math.max(1e-6, lum) * sinTheta;
      rowSum += weight;
      conditionalCdf[rowOff + x] = rowSum;
      texelPdf[rowOff + x] = weight;
    }
    totalWeight += rowSum;
    marginalCdf[y] = totalWeight;
    if (rowSum > 0) {
      for (let x = 0; x < w; x++) conditionalCdf[rowOff + x] /= rowSum;
      conditionalCdf[rowOff + w - 1] = 1;
    }
  }

  if (totalWeight > 0) {
    for (let y = 0; y < h; y++) marginalCdf[y] /= totalWeight;
    marginalCdf[h - 1] = 1;
    const scalePdf = (w * h) / (TWO_PI * PI * totalWeight);
    for (let y = 0; y < h; y++) {
      const theta = ((y + 0.5) / h) * PI;
      const sinTheta = Math.max(1e-4, Math.sin(theta));
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        texelPdf[rowOff + x] = (texelPdf[rowOff + x] * scalePdf) / sinTheta;
      }
    }
  }

  return { width: w, height: h, totalWeight, marginalCdf, conditionalCdf, texelPdf };
}

/** Packs the 2D CDF into a single `Float32Array` storage buffer for WebGPU compute shader binding. */
export function packEnvCdfBuffer(cdf: EnvImportanceCdf | null): Float32Array {
  if (!cdf || cdf.totalWeight <= 0) {
    return new Float32Array([0, 0, 0, 0]);
  }
  const out = new Float32Array(4 + cdf.height + cdf.width * cdf.height);
  out[0] = cdf.width;
  out[1] = cdf.height;
  out[2] = cdf.totalWeight;
  out[3] = 0;
  out.set(cdf.marginalCdf, 4);
  out.set(cdf.conditionalCdf, 4 + cdf.height);
  return out;
}

function lowerBound(arr: Float32Array, start: number, count: number, u: number): number {
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[start + mid] < u) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** CPU reference sampler matching the WGSL `sampleEnvCdf` binary-search importance sampler. */
export function sampleEnvImportanceCdf(
  cdf: EnvImportanceCdf,
  u1: number,
  u2: number,
): { readonly dir: readonly [number, number, number]; readonly uv: readonly [number, number]; readonly pdf: number } {
  const y = lowerBound(cdf.marginalCdf, 0, cdf.height, Math.max(0, Math.min(0.999999, u1)));
  const x = lowerBound(cdf.conditionalCdf, y * cdf.width, cdf.width, Math.max(0, Math.min(0.999999, u2)));
  const u = (x + 0.5) / cdf.width;
  const v = (y + 0.5) / cdf.height;
  const phi = (u - 0.5) * TWO_PI;
  const theta = v * PI;
  const sinT = Math.sin(theta);
  const dir: [number, number, number] = [sinT * Math.cos(phi), sinT * Math.sin(phi), Math.cos(theta)];
  return { dir, uv: [u, v], pdf: cdf.texelPdf[y * cdf.width + x] };
}

/** Evaluates the solid-angle PDF of an equirectangular environment direction for MIS weighting. */
export function evalEnvImportancePdf(cdf: EnvImportanceCdf, dir: readonly [number, number, number]): number {
  const u = Math.atan2(dir[1], dir[0]) / TWO_PI + 0.5;
  const v = Math.acos(Math.max(-1, Math.min(1, dir[2]))) / PI;
  const x = Math.max(0, Math.min(cdf.width - 1, Math.floor(u * cdf.width)));
  const y = Math.max(0, Math.min(cdf.height - 1, Math.floor(v * cdf.height)));
  return cdf.texelPdf[y * cdf.width + x];
}

/** Balance-heuristic Multiple Importance Sampling (MIS) weight `pdfA / (pdfA + pdfB)`. */
export function balanceHeuristicMis(pdfA: number, pdfB: number): number {
  const denom = pdfA + pdfB;
  return denom > 1e-12 ? pdfA / denom : 0;
}
