import { encodePngBytes, renderPictureView, type PictureCamera, type PictureViewId } from '@barocss/cad-model/chat/views';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { sha256Hex } from '@barocss/cad-model/util/digest';
import { decodeReferenceImage, type DecodedRgbaImage } from './imageCodec.ts';
import { CliRefusalError, roundNum, writeAtomicBytes } from './refusal.ts';

export type PictureAlignMode = 'bbox-fit' | 'pixel';

export interface PixelBoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  aspectRatio: number;
  area: number;
}

export interface ComparePictureOptions {
  referenceBytes: Uint8Array;
  view?: PictureViewId;
  camera?: PictureCamera;
  size?: number;
  padding?: number;
  hiddenLines?: boolean;
  alignMode?: PictureAlignMode;
  threshold?: number;
  diffOut?: string;
  includeDiffImage?: boolean;
}

export interface ComparePictureReport {
  ok: true;
  view: string;
  alignMode: PictureAlignMode;
  rendered: {
    width: number;
    height: number;
    foregroundPixels: number;
    edgePixels: number;
    bbox: PixelBoundingBox;
  };
  reference: {
    format: 'png' | 'jpeg';
    width: number;
    height: number;
    foregroundPixels: number;
    bbox: PixelBoundingBox;
    alignedForegroundPixels: number;
    alignedEdgePixels: number;
    alignedBbox: PixelBoundingBox;
  };
  metrics: {
    silhouetteIoU: number;
    silhouetteOverlap: number;
    silhouettePrecision: number;
    silhouetteRecall: number;
    intersectionPixels: number;
    unionPixels: number;
    renderedOnlyPixels: number;
    referenceOnlyPixels: number;
    bboxMatchRatio: number;
    aspectRatioMatch: number;
    rawBboxIoU: number;
    alignedBboxIoU: number;
    edgeChamferDistancePx: number;
    edgeHausdorffDistancePx: number;
    edge95HausdorffDistancePx: number;
    normalizedEdgeChamfer: number;
    normalizedEdgeHausdorff: number;
  };
  diffImageSha256?: string;
  diffOut?: string;
  diffImage?: string;
}

interface ExtractedMask {
  mask: Uint8Array;
  bbox: PixelBoundingBox;
  foregroundPixels: number;
  backgroundMode: 'alpha' | 'color';
}

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)] ?? 255;
}

function boundingBoxOfMask(mask: Uint8Array, width: number, height: number): PixelBoundingBox | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let area = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x]) {
        area++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (area === 0 || maxX < minX || maxY < minY) return null;
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: w,
    height: h,
    aspectRatio: roundNum(w / h, 6),
    area,
  };
}

/** Extracts a binary foreground silhouette mask using alpha channel or border-median color distance. */
export function extractForegroundSilhouette(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  threshold = 18,
  label = 'image',
): ExtractedMask {
  const borderR: number[] = [];
  const borderG: number[] = [];
  const borderB: number[] = [];
  let borderTotal = 0;
  let transparentBorder = 0;

  const sampleBorderPixel = (x: number, y: number) => {
    const idx = (y * width + x) * 4;
    borderTotal++;
    if (rgba[idx + 3] < 128) transparentBorder++;
    borderR.push(rgba[idx]);
    borderG.push(rgba[idx + 1]);
    borderB.push(rgba[idx + 2]);
  };

  for (let x = 0; x < width; x++) {
    sampleBorderPixel(x, 0);
    if (height > 1) sampleBorderPixel(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    sampleBorderPixel(0, y);
    if (width > 1) sampleBorderPixel(width - 1, y);
  }

  const useAlpha = borderTotal > 0 && transparentBorder / borderTotal > 0.25;
  const mask = new Uint8Array(width * height);
  let foregroundPixels = 0;

  if (useAlpha) {
    for (let i = 0; i < width * height; i++) {
      if (rgba[i * 4 + 3] >= 128) {
        mask[i] = 1;
        foregroundPixels++;
      }
    }
  } else {
    const bgR = median(borderR);
    const bgG = median(borderG);
    const bgB = median(borderB);
    const thrSq = threshold * threshold;
    for (let i = 0; i < width * height; i++) {
      const p = i * 4;
      if (rgba[p + 3] < 64) continue;
      const dr = rgba[p] - bgR;
      const dg = rgba[p + 1] - bgG;
      const db = rgba[p + 2] - bgB;
      if (dr * dr + dg * dg + db * db > thrSq) {
        mask[i] = 1;
        foregroundPixels++;
      }
    }
  }

  const bbox = boundingBoxOfMask(mask, width, height);
  if (!bbox || foregroundPixels === 0) {
    throw new CliRefusalError({
      code: 'EMPTY_SILHOUETTE',
      message: `No foreground silhouette pixels found in ${label} (threshold=${threshold}).`,
    });
  }
  return {
    mask,
    bbox,
    foregroundPixels,
    backgroundMode: useAlpha ? 'alpha' : 'color',
  };
}

function alignReferenceMask(
  refMask: Uint8Array,
  refW: number,
  refH: number,
  refBbox: PixelBoundingBox,
  targetW: number,
  targetH: number,
  renBbox: PixelBoundingBox,
  alignMode: PictureAlignMode,
): Uint8Array {
  const out = new Uint8Array(targetW * targetH);
  if (alignMode === 'pixel') {
    for (let y = 0; y < targetH; y++) {
      const sy = Math.min(refH - 1, Math.floor(((y + 0.5) * refH) / targetH));
      for (let x = 0; x < targetW; x++) {
        const sx = Math.min(refW - 1, Math.floor(((x + 0.5) * refW) / targetW));
        out[y * targetW + x] = refMask[sy * refW + sx];
      }
    }
    return out;
  }

  const scale = Math.min(renBbox.width / refBbox.width, renBbox.height / refBbox.height);
  const alignedW = refBbox.width * scale;
  const alignedH = refBbox.height * scale;
  const offsetX = renBbox.minX + (renBbox.width - alignedW) / 2;
  const offsetY = renBbox.minY + (renBbox.height - alignedH) / 2;

  const yStart = Math.max(0, Math.floor(offsetY));
  const yEnd = Math.min(targetH - 1, Math.ceil(offsetY + alignedH));
  const xStart = Math.max(0, Math.floor(offsetX));
  const xEnd = Math.min(targetW - 1, Math.ceil(offsetX + alignedW));

  for (let y = yStart; y <= yEnd; y++) {
    const sy = Math.floor(refBbox.minY + (y + 0.5 - offsetY) / scale);
    if (sy < refBbox.minY || sy > refBbox.maxY || sy < 0 || sy >= refH) continue;
    for (let x = xStart; x <= xEnd; x++) {
      const sx = Math.floor(refBbox.minX + (x + 0.5 - offsetX) / scale);
      if (sx < refBbox.minX || sx > refBbox.maxX || sx < 0 || sx >= refW) continue;
      out[y * targetW + x] = refMask[sy * refW + sx];
    }
  }
  return out;
}

function extractContourEdges(mask: Uint8Array, width: number, height: number): { edges: Uint8Array; count: number } {
  const edges = new Uint8Array(width * height);
  let count = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      if (!mask[idx]) continue;
      if (
        x === 0 ||
        y === 0 ||
        x === width - 1 ||
        y === height - 1 ||
        !mask[idx - 1] ||
        !mask[idx + 1] ||
        !mask[idx - width] ||
        !mask[idx + width]
      ) {
        edges[idx] = 1;
        count++;
      }
    }
  }
  return { edges, count };
}

/**
 * Exact O(W*H) 1D Felzenszwalb-Huttenlocher squared Euclidean distance transform helper.
 */
function edt1d(f: Float64Array, n: number, out: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = 0;
    while (true) {
      const r = v[k];
      s = ((f[q] + q * q) - (f[r] + r * r)) / (2 * q - 2 * r);
      if (s <= z[k]) {
        k--;
      } else {
        break;
      }
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const d = q - v[k];
    out[q] = d * d + f[v[k]];
  }
}

/** Exact linear-time 2D Euclidean distance map to the nearest set pixel in `edgeMask`. */
function computeEuclideanDistanceTransform(edgeMask: Uint8Array, width: number, height: number): Float32Array {
  const INF = 1e18;
  const dimMax = Math.max(width, height);
  const f = new Float64Array(dimMax);
  const d = new Float64Array(dimMax);
  const v = new Int32Array(dimMax);
  const z = new Float64Array(dimMax + 1);
  const pass1 = new Float64Array(width * height);
  const out = new Float32Array(width * height);

  // Columns pass
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      f[y] = edgeMask[y * width + x] ? 0 : INF;
    }
    edt1d(f, height, d, v, z);
    for (let y = 0; y < height; y++) {
      pass1[y * width + x] = d[y];
    }
  }

  // Rows pass
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      f[x] = pass1[row + x];
    }
    edt1d(f, width, d, v, z);
    for (let x = 0; x < width; x++) {
      out[row + x] = Math.sqrt(d[x]);
    }
  }
  return out;
}

function sampleEdgeDistances(sourceEdges: Uint8Array, targetDist: Float32Array): { mean: number; max: number; p95: number } {
  const distances: number[] = [];
  let sum = 0;
  let max = 0;
  for (let i = 0; i < sourceEdges.length; i++) {
    if (!sourceEdges[i]) continue;
    const dist = targetDist[i];
    distances.push(dist);
    sum += dist;
    if (dist > max) max = dist;
  }
  if (!distances.length) return { mean: 0, max: 0, p95: 0 };
  distances.sort((a, b) => a - b);
  const p95Idx = Math.min(distances.length - 1, Math.floor(distances.length * 0.95));
  return {
    mean: sum / distances.length,
    max,
    p95: distances[p95Idx],
  };
}

function boxIoU(
  a: { minX: number; minY: number; maxX: number; maxY: number },
  b: { minX: number; minY: number; maxX: number; maxY: number },
): number {
  const ix0 = Math.max(a.minX, b.minX);
  const iy0 = Math.max(a.minY, b.minY);
  const ix1 = Math.min(a.maxX, b.maxX);
  const iy1 = Math.min(a.maxY, b.maxY);
  if (ix1 < ix0 || iy1 < iy0) return 0;
  const inter = (ix1 - ix0) * (iy1 - iy0);
  const areaA = Math.max(0, a.maxX - a.minX) * Math.max(0, a.maxY - a.minY);
  const areaB = Math.max(0, b.maxX - b.minX) * Math.max(0, b.maxY - b.minY);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

function renderDiffRgba(
  width: number,
  height: number,
  renMask: Uint8Array,
  refMask: Uint8Array,
  renEdges: Uint8Array,
  refEdges: Uint8Array,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    const inRen = renMask[i] === 1;
    const inRef = refMask[i] === 1;
    const edgeRen = renEdges[i] === 1;
    const edgeRef = refEdges[i] === 1;

    if (edgeRen && edgeRef) {
      out[p] = 30;
      out[p + 1] = 41;
      out[p + 2] = 59;
    } else if (edgeRen && !inRef) {
      out[p] = 185;
      out[p + 1] = 28;
      out[p + 2] = 28;
    } else if (edgeRef && !inRen) {
      out[p] = 29;
      out[p + 1] = 78;
      out[p + 2] = 216;
    } else if (inRen && inRef) {
      out[p] = 188;
      out[p + 1] = 196;
      out[p + 2] = 206;
    } else if (inRen) {
      out[p] = 240;
      out[p + 1] = 96;
      out[p + 2] = 104;
    } else if (inRef) {
      out[p] = 88;
      out[p + 1] = 156;
      out[p + 2] = 240;
    } else {
      out[p] = 248;
      out[p + 1] = 250;
      out[p + 2] = 252;
    }
    out[p + 3] = 255;
  }
  return out;
}

/**
 * Renders the CAD model silhouette view, aligns it against a caller-supplied PNG/JPEG reference picture,
 * computes quantitative silhouette IoU, edge Chamfer & Hausdorff discrepancies, bounding-box fit, and optional diff PNG.
 */
export async function comparePictureAgainstModel(
  doc: StudioDoc,
  bodies: readonly BodyResult[],
  options: ComparePictureOptions,
): Promise<ComparePictureReport> {
  if (!bodies.length) {
    throw new CliRefusalError({ code: 'NO_BODY', message: 'There is no evaluated solid body to render and compare.' });
  }
  const threshold = options.threshold ?? 18;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 255) {
    throw new CliRefusalError({ code: 'VALUE', message: 'threshold must be a finite number between 0 and 255.' });
  }
  const alignMode: PictureAlignMode = options.alignMode ?? 'bbox-fit';

  const refDecoded: DecodedRgbaImage = decodeReferenceImage(options.referenceBytes);
  const renderedRes = await renderPictureView(doc, bodies, {
    ...(options.view ? { view: options.view } : {}),
    ...(options.camera ? { camera: options.camera } : {}),
    ...(options.size !== undefined ? { size: options.size } : {}),
    ...(options.padding !== undefined ? { padding: options.padding } : {}),
    ...(options.hiddenLines !== undefined ? { hiddenLines: options.hiddenLines } : {}),
  });
  if (typeof renderedRes === 'string') {
    throw new CliRefusalError({ code: 'RENDER_FAILED', message: renderedRes });
  }

  const renDecoded = decodeReferenceImage(renderedRes.png);
  const renSil = extractForegroundSilhouette(renDecoded.data, renDecoded.width, renDecoded.height, 14, 'rendered model view');
  const refSil = extractForegroundSilhouette(refDecoded.data, refDecoded.width, refDecoded.height, threshold, 'reference image');

  const alignedRefMask = alignReferenceMask(
    refSil.mask,
    refDecoded.width,
    refDecoded.height,
    refSil.bbox,
    renDecoded.width,
    renDecoded.height,
    renSil.bbox,
    alignMode,
  );
  const alignedRefBbox = boundingBoxOfMask(alignedRefMask, renDecoded.width, renDecoded.height) ?? renSil.bbox;

  let intersectionPixels = 0;
  let unionPixels = 0;
  let renderedOnlyPixels = 0;
  let referenceOnlyPixels = 0;
  let alignedRefPixels = 0;
  for (let i = 0; i < renSil.mask.length; i++) {
    const a = renSil.mask[i];
    const b = alignedRefMask[i];
    if (b) alignedRefPixels++;
    if (a && b) intersectionPixels++;
    else if (a) renderedOnlyPixels++;
    else if (b) referenceOnlyPixels++;
    if (a || b) unionPixels++;
  }

  const silhouetteIoU = unionPixels > 0 ? roundNum(intersectionPixels / unionPixels, 6) : 0;
  const denomDice = renSil.foregroundPixels + alignedRefPixels;
  const silhouetteOverlap = denomDice > 0 ? roundNum((2 * intersectionPixels) / denomDice, 6) : 0;
  const silhouettePrecision = renSil.foregroundPixels > 0 ? roundNum(intersectionPixels / renSil.foregroundPixels, 6) : 0;
  const silhouetteRecall = alignedRefPixels > 0 ? roundNum(intersectionPixels / alignedRefPixels, 6) : 0;

  const { edges: renEdges, count: renEdgeCount } = extractContourEdges(renSil.mask, renDecoded.width, renDecoded.height);
  const { edges: refEdges, count: refEdgeCount } = extractContourEdges(alignedRefMask, renDecoded.width, renDecoded.height);

  const distToRef = computeEuclideanDistanceTransform(refEdges, renDecoded.width, renDecoded.height);
  const distToRen = computeEuclideanDistanceTransform(renEdges, renDecoded.width, renDecoded.height);
  const dRenToRef = sampleEdgeDistances(renEdges, distToRef);
  const dRefToRen = sampleEdgeDistances(refEdges, distToRen);

  const edgeChamferDistancePx = roundNum(0.5 * (dRenToRef.mean + dRefToRen.mean), 4);
  const edgeHausdorffDistancePx = roundNum(Math.max(dRenToRef.max, dRefToRen.max), 4);
  const edge95HausdorffDistancePx = roundNum(Math.max(dRenToRef.p95, dRefToRen.p95), 4);
  const bboxDiag = Math.max(1, Math.hypot(renSil.bbox.width, renSil.bbox.height));

  const renNormBox = {
    minX: renSil.bbox.minX / renDecoded.width,
    minY: renSil.bbox.minY / renDecoded.height,
    maxX: (renSil.bbox.maxX + 1) / renDecoded.width,
    maxY: (renSil.bbox.maxY + 1) / renDecoded.height,
  };
  const refNormBox = {
    minX: refSil.bbox.minX / refDecoded.width,
    minY: refSil.bbox.minY / refDecoded.height,
    maxX: (refSil.bbox.maxX + 1) / refDecoded.width,
    maxY: (refSil.bbox.maxY + 1) / refDecoded.height,
  };
  const renBoxPx = { minX: renSil.bbox.minX, minY: renSil.bbox.minY, maxX: renSil.bbox.maxX + 1, maxY: renSil.bbox.maxY + 1 };
  const alignedBoxPx = { minX: alignedRefBbox.minX, minY: alignedRefBbox.minY, maxX: alignedRefBbox.maxX + 1, maxY: alignedRefBbox.maxY + 1 };

  const rawBboxIoU = roundNum(boxIoU(renNormBox, refNormBox), 6);
  const alignedBboxIoU = roundNum(boxIoU(renBoxPx, alignedBoxPx), 6);
  const aspectRatioMatch = roundNum(
    Math.min(renSil.bbox.aspectRatio, refSil.bbox.aspectRatio) / Math.max(renSil.bbox.aspectRatio, refSil.bbox.aspectRatio),
    6,
  );
  const bboxMatchRatio = alignMode === 'pixel' ? rawBboxIoU : alignedBboxIoU;

  let diffImageSha256: string | undefined;
  let diffOut: string | undefined;
  let diffImage: string | undefined;
  if (options.diffOut || options.includeDiffImage) {
    const diffRgba = renderDiffRgba(renDecoded.width, renDecoded.height, renSil.mask, alignedRefMask, renEdges, refEdges);
    const diffPng = await encodePngBytes(diffRgba, renDecoded.width, renDecoded.height);
    diffImageSha256 = sha256Hex(diffPng);
    if (options.diffOut && options.diffOut.trim()) {
      diffOut = writeAtomicBytes(options.diffOut, diffPng).path;
    }
    if (options.includeDiffImage) {
      diffImage = Buffer.from(diffPng).toString('base64');
    }
  }

  return {
    ok: true,
    view: renderedRes.view,
    alignMode,
    rendered: {
      width: renDecoded.width,
      height: renDecoded.height,
      foregroundPixels: renSil.foregroundPixels,
      edgePixels: renEdgeCount,
      bbox: renSil.bbox,
    },
    reference: {
      format: refDecoded.format,
      width: refDecoded.width,
      height: refDecoded.height,
      foregroundPixels: refSil.foregroundPixels,
      bbox: refSil.bbox,
      alignedForegroundPixels: alignedRefPixels,
      alignedEdgePixels: refEdgeCount,
      alignedBbox: alignedRefBbox,
    },
    metrics: {
      silhouetteIoU,
      silhouetteOverlap,
      silhouettePrecision,
      silhouetteRecall,
      intersectionPixels,
      unionPixels,
      renderedOnlyPixels,
      referenceOnlyPixels,
      bboxMatchRatio,
      aspectRatioMatch,
      rawBboxIoU,
      alignedBboxIoU,
      edgeChamferDistancePx,
      edgeHausdorffDistancePx,
      edge95HausdorffDistancePx,
      normalizedEdgeChamfer: roundNum(edgeChamferDistancePx / bboxDiag, 6),
      normalizedEdgeHausdorff: roundNum(edgeHausdorffDistancePx / bboxDiag, 6),
    },
    ...(diffImageSha256 ? { diffImageSha256 } : {}),
    ...(diffOut ? { diffOut } : {}),
    ...(diffImage ? { diffImage } : {}),
  };
}
