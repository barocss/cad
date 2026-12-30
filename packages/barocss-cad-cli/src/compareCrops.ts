/**
 * Inner + Outer 1px Gradient Edge Alignment (`RGB` + `R-B` Chroma) & RT↔PT Luminance/Speckle Ratio
 * (Handbook Tier 2 Item 3 — Sections 1, 4, 6-2).
 *
 * Goes beyond outer silhouette IoU by extracting 1px non-maximum-suppressed Scharr gradient edges
 * on BOTH RGB channels (luminance + color) AND the `R-B` chroma channel (which separates brass,
 * copper, walnut, and colored internal sub-parts even when iso-luminant with adjacent steel).
 * Computes symmetric 2D Euclidean distance transform Chamfer metrics (`innerOuterEdgeChamferPx`,
 * `within2PxRatio`, `chromaEdgeChamferPx`) and optionally emits a Green (<=2px locked) / Red (>2px
 * drifted) 1px edge overlay PNG.
 */
import { encodePngBytes } from '@barocss/cad-agent/views';
import { sha256Hex } from '@barocss/cad-model/util/digest';
import type { DecodedRgbaImage } from './imageCodec.ts';
import { CliRefusalError, roundNum, writeAtomicBytes } from './refusal.ts';

export const DEFAULT_EDGE_GRADIENT_THRESHOLD = 15.0;
export const DEFAULT_CHROMA_EDGE_THRESHOLD = 15.0;
export const DEFAULT_EDGE_LOCK_PX = 2.0;

export interface CropRectPx {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface EdgeAlignmentMetrics {
  readonly innerOuterEdgeChamferPx: number;
  readonly within2PxRatio: number;
  readonly chromaEdgeChamferPx: number | null;
  readonly chromaWithin2PxRatio: number | null;
  readonly candidateEdgePixels: number;
  readonly targetEdgePixels: number;
  readonly candidateChromaEdgePixels: number;
  readonly targetChromaEdgePixels: number;
  readonly edgeLockThresholdPx: number;
}

export interface EdgeExtractionResult {
  readonly width: number;
  readonly height: number;
  readonly rgbEdges: Uint8Array;
  readonly rgbEdgeCount: number;
  readonly chromaEdges: Uint8Array;
  readonly chromaEdgeCount: number;
}

export interface CropEdgeComparisonResult {
  readonly metrics: EdgeAlignmentMetrics;
  readonly overlayRgba: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}

/** Exact O(N) 1D Felzenszwalb-Huttenlocher squared Euclidean distance transform. */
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

/** Exact O(W*H) 2D Euclidean distance transform to nearest set pixel in `edgeMask`. */
export function computeEdgeDistanceMap(edgeMask: Uint8Array, width: number, height: number): Float32Array {
  const INF = 1e18;
  const dimMax = Math.max(width, height);
  const f = new Float64Array(dimMax);
  const d = new Float64Array(dimMax);
  const v = new Int32Array(dimMax);
  const z = new Float64Array(dimMax + 1);
  const pass1 = new Float64Array(width * height);
  const out = new Float32Array(width * height);

  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      f[y] = edgeMask[y * width + x] ? 0 : INF;
    }
    edt1d(f, height, d, v, z);
    for (let y = 0; y < height; y++) {
      pass1[y * width + x] = d[y];
    }
  }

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

/** Extracts or resamples a crop rectangle into a contiguous RGBA buffer of size `(outW, outH)`. */
export function sampleCropRgba(
  img: DecodedRgbaImage,
  rect: CropRectPx,
  outW: number,
  outH: number,
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(outW * outH * 4);
  if (rect.w === outW && rect.h === outH) {
    for (let y = 0; y < outH; y++) {
      const srcRow = ((rect.y + y) * img.width + rect.x) * 4;
      const dstRow = y * outW * 4;
      buf.set(img.data.subarray(srcRow, srcRow + outW * 4), dstRow);
    }
    return buf;
  }
  const scaleX = rect.w / outW;
  const scaleY = rect.h / outH;
  for (let y = 0; y < outH; y++) {
    const sy = Math.min(img.height - 1, rect.y + Math.min(rect.h - 1, Math.floor((y + 0.5) * scaleY)));
    for (let x = 0; x < outW; x++) {
      const sx = Math.min(img.width - 1, rect.x + Math.min(rect.w - 1, Math.floor((x + 0.5) * scaleX)));
      const sOff = (sy * img.width + sx) * 4;
      const dOff = (y * outW + x) * 4;
      buf[dOff] = img.data[sOff];
      buf[dOff + 1] = img.data[sOff + 1];
      buf[dOff + 2] = img.data[sOff + 2];
      buf[dOff + 3] = img.data[sOff + 3];
    }
  }
  return buf;
}

/**
 * Applies Scharr 3x3 gradient (1/16 normalized so a pure step of height Delta yields magnitude Delta)
 * followed by directional 1px Non-Maximum Suppression (NMS) with deterministic plateau thinning.
 */
function nmsScharr1px(
  gx: Float32Array,
  gy: Float32Array,
  mag: Float32Array,
  width: number,
  height: number,
  threshold: number,
): { readonly edges: Uint8Array; readonly count: number } {
  const edges = new Uint8Array(width * height);
  let count = 0;
  if (width < 3 || height < 3) return { edges, count };

  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const m = mag[idx];
      if (m < threshold) continue;

      const ax = gx[idx];
      const ay = gy[idx];
      // Quantize gradient normal angle to 4 cardinal/diagonal axes in [-pi/2, pi/2)
      const angle = Math.atan2(ay, ax); // [-pi, pi]
      let deg = (angle * 180) / Math.PI;
      if (deg < 0) deg += 180;

      let n1Idx: number;
      let n2Idx: number;
      if (deg < 22.5 || deg >= 157.5) {
        // Horizontal gradient (vertical edge)
        n1Idx = idx - 1;
        n2Idx = idx + 1;
      } else if (deg < 67.5) {
        // +45 deg diagonal gradient
        n1Idx = idx - width - 1;
        n2Idx = idx + width + 1;
      } else if (deg < 112.5) {
        // Vertical gradient (horizontal edge)
        n1Idx = idx - width;
        n2Idx = idx + width;
      } else {
        // 135 deg diagonal gradient
        n1Idx = idx - width + 1;
        n2Idx = idx + width - 1;
      }

      const m1 = mag[n1Idx];
      const m2 = mag[n2Idx];
      // Asymmetric tie-break (m > m1 && m >= m2) thins flat 2-pixel step plateaus to strictly 1px.
      if (m > m1 && m >= m2) {
        edges[idx] = 1;
        count++;
      }
    }
  }
  return { edges, count };
}

/**
 * Extracts inner + outer 1px NMS Scharr gradient edges from an RGBA buffer for:
 * 1) Full RGB channels (capturing both luminance and internal color steps), and
 * 2) `R-B` chroma channel (capturing brass/copper/walnut/colored internal boundaries).
 */
export function extractInnerOuterGradientEdges1px(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  rgbThreshold = DEFAULT_EDGE_GRADIENT_THRESHOLD,
  chromaThreshold = DEFAULT_CHROMA_EDGE_THRESHOLD,
): EdgeExtractionResult {
  const n = width * height;
  const rCh = new Float32Array(n);
  const gCh = new Float32Array(n);
  const bCh = new Float32Array(n);
  const rbCh = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const a = rgba[o + 3] / 255;
    // Composite transparent pixels over white studio canvas so alpha boundaries also produce crisp outer edges
    const r = rgba[o] * a + 255 * (1 - a);
    const g = rgba[o + 1] * a + 255 * (1 - a);
    const b = rgba[o + 2] * a + 255 * (1 - a);
    rCh[i] = r;
    gCh[i] = g;
    bCh[i] = b;
    rbCh[i] = r - b;
  }

  const gxRgb = new Float32Array(n);
  const gyRgb = new Float32Array(n);
  const magRgb = new Float32Array(n);
  const gxRb = new Float32Array(n);
  const gyRb = new Float32Array(n);
  const magRb = new Float32Array(n);

  const scharr = (ch: Float32Array, idx: number, w: number): [number, number] => {
    const tl = ch[idx - w - 1];
    const tc = ch[idx - w];
    const tr = ch[idx - w + 1];
    const ml = ch[idx - 1];
    const mr = ch[idx + 1];
    const bl = ch[idx + w - 1];
    const bc = ch[idx + w];
    const br = ch[idx + w + 1];
    const gx = (-3 * tl + 3 * tr - 10 * ml + 10 * mr - 3 * bl + 3 * br) * 0.0625;
    const gy = (-3 * tl - 10 * tc - 3 * tr + 3 * bl + 10 * bc + 3 * br) * 0.0625;
    return [gx, gy];
  };

  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const [gxr, gyr] = scharr(rCh, idx, width);
      const [gxg, gyg] = scharr(gCh, idx, width);
      const [gxb, gyb] = scharr(bCh, idx, width);
      // Max-energy RGB vector gradient (preserves iso-luminant internal color edges) with luminance-dominant orientation
      const mR = Math.hypot(gxr, gyr);
      const mG = Math.hypot(gxg, gyg);
      const mB = Math.hypot(gxb, gyb);
      const mRgb = Math.sqrt((mR * mR + mG * mG + mB * mB) / 3);
      // Dominant channel direction for clean NMS normal
      let domGx = 0.2126 * gxr + 0.7152 * gxg + 0.0722 * gxb;
      let domGy = 0.2126 * gyr + 0.7152 * gyg + 0.0722 * gyb;
      if (Math.hypot(domGx, domGy) < 0.25 * mRgb) {
        if (mR >= mG && mR >= mB) {
          domGx = gxr;
          domGy = gyr;
        } else if (mG >= mB) {
          domGx = gxg;
          domGy = gyg;
        } else {
          domGx = gxb;
          domGy = gyb;
        }
      }
      gxRgb[idx] = domGx;
      gyRgb[idx] = domGy;
      magRgb[idx] = mRgb;

      const [gxC, gyC] = scharr(rbCh, idx, width);
      gxRb[idx] = gxC;
      gyRb[idx] = gyC;
      magRb[idx] = Math.hypot(gxC, gyC);
    }
  }

  const rgbNms = nmsScharr1px(gxRgb, gyRgb, magRgb, width, height, rgbThreshold);
  const chromaNms = nmsScharr1px(gxRb, gyRb, magRb, width, height, chromaThreshold);

  return {
    width,
    height,
    rgbEdges: rgbNms.edges,
    rgbEdgeCount: rgbNms.count,
    chromaEdges: chromaNms.edges,
    chromaEdgeCount: chromaNms.count,
  };
}

function symmetricChamferAndWithin(
  edgesA: Uint8Array,
  countA: number,
  edgesB: Uint8Array,
  countB: number,
  width: number,
  height: number,
  lockPx: number,
): {
  readonly chamferPx: number;
  readonly withinRatio: number;
  readonly distToB: Float32Array;
  readonly distToA: Float32Array;
} {
  const n = width * height;
  if (countA === 0 && countB === 0) {
    return {
      chamferPx: 0,
      withinRatio: 1,
      distToB: new Float32Array(n),
      distToA: new Float32Array(n),
    };
  }
  const diag = Math.hypot(width, height);
  if (countA === 0 || countB === 0) {
    const full = new Float32Array(n).fill(diag);
    return {
      chamferPx: diag,
      withinRatio: 0,
      distToB: countB === 0 ? full : computeEdgeDistanceMap(edgesB, width, height),
      distToA: countA === 0 ? full : computeEdgeDistanceMap(edgesA, width, height),
    };
  }

  const distToB = computeEdgeDistanceMap(edgesB, width, height);
  const distToA = computeEdgeDistanceMap(edgesA, width, height);

  let sumA = 0;
  let lockedA = 0;
  for (let i = 0; i < n; i++) {
    if (!edgesA[i]) continue;
    const d = distToB[i];
    sumA += d;
    if (d <= lockPx + 1e-6) lockedA++;
  }

  let sumB = 0;
  let lockedB = 0;
  for (let i = 0; i < n; i++) {
    if (!edgesB[i]) continue;
    const d = distToA[i];
    sumB += d;
    if (d <= lockPx + 1e-6) lockedB++;
  }

  const meanA = sumA / countA;
  const meanB = sumB / countB;
  const chamferPx = 0.5 * (meanA + meanB);
  const withinRatio = (lockedA + lockedB) / (countA + countB);
  return { chamferPx, withinRatio, distToB, distToA };
}

/**
 * Compares inner + outer 1px gradient edges (`RGB` and `R-B` chroma) between `candidateRgba`
 * and `targetRgba` of identical `(width, height)`, returning symmetric Chamfer/lock metrics and
 * a Green (<=2px locked) / Red (>2px drifted) 1px edge overlay RGBA buffer.
 */
export function compareInnerOuterEdges1px(
  candidateRgba: Uint8ClampedArray | Uint8Array,
  targetRgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options?: {
    readonly edgeThreshold?: number;
    readonly chromaEdgeThreshold?: number;
    readonly edgeLockThresholdPx?: number;
  },
): CropEdgeComparisonResult {
  const edgeThreshold = options?.edgeThreshold ?? DEFAULT_EDGE_GRADIENT_THRESHOLD;
  const chromaThreshold = options?.chromaEdgeThreshold ?? DEFAULT_CHROMA_EDGE_THRESHOLD;
  const lockPx = options?.edgeLockThresholdPx ?? DEFAULT_EDGE_LOCK_PX;

  const cand = extractInnerOuterGradientEdges1px(candidateRgba, width, height, edgeThreshold, chromaThreshold);
  const targ = extractInnerOuterGradientEdges1px(targetRgba, width, height, edgeThreshold, chromaThreshold);

  const rgbStats = symmetricChamferAndWithin(
    cand.rgbEdges,
    cand.rgbEdgeCount,
    targ.rgbEdges,
    targ.rgbEdgeCount,
    width,
    height,
    lockPx,
  );

  let chromaChamfer: number | null = null;
  let chromaWithin: number | null = null;
  let chromaDistToTarget: Float32Array | null = null;
  if (cand.chromaEdgeCount > 0 || targ.chromaEdgeCount > 0) {
    const cStats = symmetricChamferAndWithin(
      cand.chromaEdges,
      cand.chromaEdgeCount,
      targ.chromaEdges,
      targ.chromaEdgeCount,
      width,
      height,
      lockPx,
    );
    chromaChamfer = roundNum(cStats.chamferPx, 4);
    chromaWithin = roundNum(cStats.withinRatio, 6);
    chromaDistToTarget = cStats.distToB;
  }

  // Render Green (<=lockPx locked) / Red (>lockPx drifted) 1px edge overlay on dimmed target backdrop
  const n = width * height;
  const overlayRgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const lum = Math.round(
      0.42 * (0.2126 * targetRgba[o] + 0.7152 * targetRgba[o + 1] + 0.0722 * targetRgba[o + 2]),
    );
    const isCandRgb = cand.rgbEdges[i] === 1;
    const isCandChroma = cand.chromaEdges[i] === 1;
    const isTargRgb = targ.rgbEdges[i] === 1;

    if (isCandRgb || isCandChroma) {
      const dRgb = isCandRgb ? rgbStats.distToB[i] : Infinity;
      const dChr = isCandChroma && chromaDistToTarget ? chromaDistToTarget[i] : Infinity;
      const d = Math.min(dRgb, dChr);
      if (d <= lockPx + 1e-6) {
        // Locked within <= 2px -> crisp Green
        overlayRgba[o] = 46;
        overlayRgba[o + 1] = 224;
        overlayRgba[o + 2] = 96;
      } else {
        // Drifted > 2px -> crisp Red
        overlayRgba[o] = 255;
        overlayRgba[o + 1] = 56;
        overlayRgba[o + 2] = 56;
      }
    } else if (isTargRgb && rgbStats.distToA[i] > lockPx + 1e-6) {
      // Unmatched target edge -> soft Cyan guide
      overlayRgba[o] = 64;
      overlayRgba[o + 1] = 196;
      overlayRgba[o + 2] = 255;
    } else {
      overlayRgba[o] = lum;
      overlayRgba[o + 1] = lum;
      overlayRgba[o + 2] = lum;
    }
    overlayRgba[o + 3] = 255;
  }

  return {
    metrics: {
      innerOuterEdgeChamferPx: roundNum(rgbStats.chamferPx, 4),
      within2PxRatio: roundNum(rgbStats.withinRatio, 6),
      chromaEdgeChamferPx: chromaChamfer,
      chromaWithin2PxRatio: chromaWithin,
      candidateEdgePixels: cand.rgbEdgeCount,
      targetEdgePixels: targ.rgbEdgeCount,
      candidateChromaEdgePixels: cand.chromaEdgeCount,
      targetChromaEdgePixels: targ.chromaEdgeCount,
      edgeLockThresholdPx: lockPx,
    },
    overlayRgba,
    width,
    height,
  };
}

/**
 * Computes high-frequency speckle energy (mean squared 3x3 cross-median residual on foreground luma)
 * to detect path-tracing / real-time aliasing & speckle disparity cleanly.
 */
export function computeCropSpeckleEnergy(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  excludeBackground: boolean,
  bgWhiteThreshold: number,
): number | null {
  const n = width * height;
  const luma = new Float64Array(n);
  const fg = new Uint8Array(n);
  let fgCount = 0;

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    const a = rgba[o + 3];
    luma[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const isBg =
      excludeBackground &&
      (a < 128 || (r >= bgWhiteThreshold && g >= bgWhiteThreshold && b >= bgWhiteThreshold));
    if (!isBg) {
      fg[i] = 1;
      fgCount++;
    }
  }
  if (excludeBackground && fgCount === 0) return null;
  if (width < 3 || height < 3) return 0;

  let count = 0;
  let sqSum = 0;
  const win = [0, 0, 0, 0, 0];
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      if (
        excludeBackground &&
        !(fg[idx] && fg[idx - 1] && fg[idx + 1] && fg[idx - width] && fg[idx + width])
      ) {
        continue;
      }
      win[0] = luma[idx];
      win[1] = luma[idx - 1];
      win[2] = luma[idx + 1];
      win[3] = luma[idx - width];
      win[4] = luma[idx + width];
      win.sort((a, b) => a - b);
      const res = luma[idx] - win[2];
      sqSum += res * res;
      count++;
    }
  }
  return count > 0 ? sqSum / count : 0;
}

/**
 * Tiles one or more Green/Red 1px edge overlay crops into a single PNG written atomically to `outPath`.
 */
export async function writeEdgeOverlaySheetPng(
  outPath: string,
  tiles: readonly { readonly rgba: Uint8ClampedArray; readonly width: number; readonly height: number; readonly passed: boolean }[],
): Promise<{ readonly path: string; readonly sha256: string; readonly width: number; readonly height: number }> {
  if (!outPath || !outPath.trim()) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'edgeOverlayOut must be a non-empty path.' });
  }
  if (tiles.length === 1) {
    const t = tiles[0];
    const png = await encodePngBytes(t.rgba, t.width, t.height);
    const saved = writeAtomicBytes(outPath.trim(), png);
    return { path: saved.path, sha256: sha256Hex(png), width: t.width, height: t.height };
  }
  const pad = 8;
  const border = 2;
  const maxW = Math.max(...tiles.map((t) => t.width));
  const cols = Math.min(3, tiles.length);
  const rows = Math.ceil(tiles.length / cols);
  const maxH = Math.max(...tiles.map((t) => t.height));
  const cellW = maxW + border * 2;
  const cellH = maxH + border * 2;
  const sheetW = cols * cellW + (cols + 1) * pad;
  const sheetH = rows * cellH + (rows + 1) * pad;
  const sheet = new Uint8ClampedArray(sheetW * sheetH * 4);
  for (let i = 0; i < sheet.length; i += 4) {
    sheet[i] = 22;
    sheet[i + 1] = 24;
    sheet[i + 2] = 28;
    sheet[i + 3] = 255;
  }

  tiles.forEach((tile, idx) => {
    const r = Math.floor(idx / cols);
    const c = idx % cols;
    const x0 = pad + c * (cellW + pad);
    const y0 = pad + r * (cellH + pad);
    const br: readonly [number, number, number] = tile.passed ? [46, 204, 113] : [231, 76, 60];
    for (let y = 0; y < tile.height + border * 2; y++) {
      for (let x = 0; x < tile.width + border * 2; x++) {
        const dst = ((y0 + y) * sheetW + (x0 + x)) * 4;
        if (x < border || y < border || x >= tile.width + border || y >= tile.height + border) {
          sheet[dst] = br[0];
          sheet[dst + 1] = br[1];
          sheet[dst + 2] = br[2];
          sheet[dst + 3] = 255;
        } else {
          const src = ((y - border) * tile.width + (x - border)) * 4;
          sheet[dst] = tile.rgba[src];
          sheet[dst + 1] = tile.rgba[src + 1];
          sheet[dst + 2] = tile.rgba[src + 2];
          sheet[dst + 3] = 255;
        }
      }
    }
  });

  const png = await encodePngBytes(sheet, sheetW, sheetH);
  const saved = writeAtomicBytes(outPath.trim(), png);
  return { path: saved.path, sha256: sha256Hex(png), width: sheetW, height: sheetH };
}
