import { encodePngBytes, renderPictureView, type PictureCamera, type PictureViewId } from '@barocss/cad-agent/views';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { sha256Hex } from '@barocss/cad-model/util/digest';
import { decodeReferenceImage, type DecodedRgbaImage } from './imageCodec.ts';
import {
  compareInnerOuterEdges1px,
  computeCropSpeckleEnergy,
  DEFAULT_CHROMA_EDGE_THRESHOLD,
  DEFAULT_EDGE_GRADIENT_THRESHOLD,
  DEFAULT_EDGE_LOCK_PX,
  sampleCropRgba,
  writeEdgeOverlaySheetPng,
} from './compareCrops.ts';
import { CliRefusalError, roundNum, writeAtomicBytes } from './refusal.ts';

export type PictureAlignMode = 'bbox-fit' | 'pixel';
export type SegmentationMode = 'auto' | 'alpha' | 'color' | 'mask';
export type SegmentationConfidence = 'high' | 'medium' | 'low';

export type BinaryMaskInput =
  | Uint8Array
  | readonly (number | boolean)[]
  | {
      width?: number;
      height?: number;
      encoding?: 'rle' | 'array' | 'rows' | 'base64' | 'base64-1bpp';
      data?: readonly (number | boolean)[];
      rle?: readonly (readonly [number, number])[];
      rows?: readonly string[];
      base64?: string;
    };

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

export interface PreAlignmentMask {
  width: number;
  height: number;
  encoding: 'rle' | 'base64-1bpp';
  rle?: [0 | 1, number][];
  base64?: string;
  foregroundPixels: number;
  backgroundPixels: number;
  foregroundRatio: number;
  bbox: PixelBoundingBox;
  sha256: string;
}

export interface SegmentationBackgroundStats {
  classification:
    | 'transparent'
    | 'explicit-color'
    | 'border-median-light'
    | 'border-median-dark'
    | 'caller-mask';
  color: [number, number, number] | null;
  luminance: number | null;
  threshold: number | null;
  borderTotalPixels: number;
  borderTransparentPixels: number;
  borderTransparentRatio: number;
  borderForegroundPixels: number;
  borderForegroundRatio: number;
  borderBackgroundRatio: number;
  perimeterMajorityOpaque: boolean;
  totalPixels: number;
  transparentPixels: number;
  opaquePixels: number;
}

export interface PreAlignmentSegmentationProvenance {
  requestedMode: SegmentationMode;
  mode: 'alpha' | 'color' | 'mask';
  method:
    | 'alpha-threshold'
    | 'explicit-alpha-threshold'
    | 'border-median-color'
    | 'explicit-background-color'
    | 'supplied-binary-mask';
  overrideApplied: boolean;
  background: SegmentationBackgroundStats;
  confidence: SegmentationConfidence;
  confidenceScore: number;
  ambiguityFlags: string[];
  notes: string[];
  rawForegroundPixels: number;
  rawForegroundRatio: number;
  rawBbox: PixelBoundingBox;
}

export interface SegmentationProvenance extends PreAlignmentSegmentationProvenance {
  alignedForegroundPixels: number;
  alignedForegroundRatio: number;
  alignedBbox: PixelBoundingBox;
  alignmentPixelScaleRatio: number;
}

export interface SilhouetteComparisonFraming {
  kind: 'selected-silhouette-comparison';
  notDimensionalProof: true;
  alignMode: PictureAlignMode;
  summary: string;
}

export interface ExtractSilhouetteOptions {
  threshold?: number;
  label?: string;
  segmentationMode?: SegmentationMode;
  backgroundColor?: readonly [number, number, number];
  mask?: BinaryMaskInput;
  /** Internal flag for rendered CAD views where white canvas background is guaranteed. */
  allowFullPerimeter?: boolean;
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
  segmentationMode?: SegmentationMode;
  backgroundColor?: readonly [number, number, number];
  mask?: BinaryMaskInput;
  diffOut?: string;
  includeDiffImage?: boolean;
  /** Optional workspace-scoped PNG path for Green (<=2px locked) / Red (>2px drifted) 1px inner+outer edge overlay. */
  edgeOverlayOut?: string;
  edgeThreshold?: number;
  chromaEdgeThreshold?: number;
  edgeLockThresholdPx?: number;
}

export interface ComparePictureReport {
  ok: true;
  view: string;
  alignMode: PictureAlignMode;
  silhouetteFraming: SilhouetteComparisonFraming;
  segmentation: SegmentationProvenance;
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
    foregroundRatio: number;
    bbox: PixelBoundingBox;
    preAlignmentMask: PreAlignmentMask;
    alignedForegroundPixels: number;
    alignedForegroundRatio: number;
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
    innerOuterEdgeChamferPx: number;
    within2PxRatio: number;
    chromaEdgeChamferPx: number | null;
    chromaWithin2PxRatio: number | null;
  };
  diffImageSha256?: string;
  diffOut?: string;
  diffImage?: string;
  edgeOverlayOut?: string;
  edgeOverlaySha256?: string;
}

export interface ExtractedMask {
  mask: Uint8Array;
  bbox: PixelBoundingBox;
  foregroundPixels: number;
  backgroundMode: 'alpha' | 'color' | 'mask';
  provenance: PreAlignmentSegmentationProvenance;
}

const MAX_INLINE_RLE_RUNS = 32_768;
const MAX_MASK_PIXELS = 36_000_000;

function validateMaskDimensions(width: number, height: number, context: string): number {
  if (
    typeof width !== 'number' || typeof height !== 'number'
    || !Number.isInteger(width) || !Number.isInteger(height)
    || width <= 0 || height <= 0
  ) {
    throw invalidMaskError(
      `${context} dimensions must be positive finite integers (received ${String(width)}x${String(height)}).`,
      { width, height },
    );
  }
  const totalPixels = width * height;
  if (!Number.isSafeInteger(totalPixels) || totalPixels > MAX_MASK_PIXELS) {
    throw invalidMaskError(
      `${context} dimensions ${width}x${height} (${totalPixels} pixels) exceed maximum allowed ${MAX_MASK_PIXELS} pixels.`,
      { width, height, totalPixels, maxPixels: MAX_MASK_PIXELS },
    );
  }
  return totalPixels;
}

function luminanceOfRgb(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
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

function invalidMaskError(message: string, details?: Record<string, unknown>): CliRefusalError {
  return new CliRefusalError({
    code: 'INVALID_MASK',
    message,
    ...(details ? { details } : {}),
    hint: 'Provide a binary mask matching reference image dimensions (flat 0/1 array, or { width, height, rle | data | rows | base64 }).',
  });
}

function parseBinaryBit(value: unknown, index: number): 0 | 1 {
  if (value === true || value === 1) return 1;
  if (value === false || value === 0) return 0;
  throw invalidMaskError(`Mask value at index ${index} must be 0, 1, or boolean (received ${String(value)}).`);
}

function parseBinaryMaskInput(input: BinaryMaskInput, width: number, height: number): Uint8Array {
  const totalPixels = validateMaskDimensions(width, height, 'Mask');

  if (input instanceof Uint8Array) {
    if (input.length !== totalPixels) {
      throw invalidMaskError(`Mask length ${input.length} does not match reference image pixel count ${totalPixels} (${width}x${height}).`);
    }
    const out = new Uint8Array(totalPixels);
    for (let i = 0; i < totalPixels; i++) {
      const v = input[i];
      if (v !== 0 && v !== 1 && v !== 255) {
        throw invalidMaskError(`Uint8Array mask value at index ${i} must be 0, 1, or 255 (received ${v}).`);
      }
      out[i] = v === 0 ? 0 : 1;
    }
    return out;
  }

  if (Array.isArray(input)) {
    if (input.length !== totalPixels) {
      throw invalidMaskError(`Mask array length ${input.length} does not match reference image pixel count ${totalPixels} (${width}x${height}).`);
    }
    const out = new Uint8Array(totalPixels);
    for (let i = 0; i < totalPixels; i++) {
      out[i] = parseBinaryBit(input[i], i);
    }
    return out;
  }

  if (!input || typeof input !== 'object') {
    throw invalidMaskError('Mask must be a binary array or mask object.');
  }

  const obj = input as Exclude<BinaryMaskInput, Uint8Array | readonly (number | boolean)[]>;
  if (obj.width !== undefined && (!Number.isInteger(obj.width) || obj.width !== width)) {
    throw invalidMaskError(`Mask width ${String(obj.width)} does not match reference image width ${width}.`, {
      expectedWidth: width,
      expectedHeight: height,
      actualWidth: obj.width,
      actualHeight: obj.height,
    });
  }
  if (obj.height !== undefined && (!Number.isInteger(obj.height) || obj.height !== height)) {
    throw invalidMaskError(`Mask height ${String(obj.height)} does not match reference image height ${height}.`, {
      expectedWidth: width,
      expectedHeight: height,
      actualWidth: obj.width,
      actualHeight: obj.height,
    });
  }

  if (Array.isArray(obj.rle)) {
    const out = new Uint8Array(totalPixels);
    let offset = 0;
    for (let i = 0; i < obj.rle.length; i++) {
      const pair = obj.rle[i];
      if (!Array.isArray(pair) || pair.length !== 2) {
        throw invalidMaskError(`Mask RLE entry at index ${i} must be a [value, count] pair.`);
      }
      const bit = parseBinaryBit(pair[0], i);
      const count = pair[1];
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) {
        throw invalidMaskError(`Mask RLE run count at index ${i} must be a non-negative integer.`);
      }
      if (offset + count > totalPixels) {
        throw invalidMaskError(`Mask RLE total pixel count exceeds ${totalPixels} (${width}x${height}).`);
      }
      if (bit === 1 && count > 0) out.fill(1, offset, offset + count);
      offset += count;
    }
    if (offset !== totalPixels) {
      throw invalidMaskError(`Mask RLE decoded ${offset} pixels, expected ${totalPixels} (${width}x${height}).`);
    }
    return out;
  }

  if (Array.isArray(obj.data)) {
    if (obj.data.length !== totalPixels) {
      throw invalidMaskError(`Mask data length ${obj.data.length} does not match reference image pixel count ${totalPixels} (${width}x${height}).`);
    }
    const out = new Uint8Array(totalPixels);
    for (let i = 0; i < totalPixels; i++) {
      out[i] = parseBinaryBit(obj.data[i], i);
    }
    return out;
  }

  if (Array.isArray(obj.rows)) {
    if (obj.rows.length !== height) {
      throw invalidMaskError(`Mask rows count ${obj.rows.length} does not match reference image height ${height}.`);
    }
    const out = new Uint8Array(totalPixels);
    for (let y = 0; y < height; y++) {
      const row = obj.rows[y];
      if (typeof row !== 'string' || row.length !== width) {
        throw invalidMaskError(`Mask row ${y} must be a string of length ${width}.`);
      }
      const base = y * width;
      for (let x = 0; x < width; x++) {
        const ch = row[x];
        if (ch === '1' || ch === '#') out[base + x] = 1;
        else if (ch === '0' || ch === '.' || ch === ' ') out[base + x] = 0;
        else throw invalidMaskError(`Invalid character "${ch}" in mask row ${y} at column ${x}; expected 0/1 or ./#.`);
      }
    }
    return out;
  }

  if (typeof obj.base64 === 'string') {
    const raw = Buffer.from(obj.base64.trim(), 'base64');
    if (obj.encoding === 'base64-1bpp') {
      const expectedBytes = Math.ceil(totalPixels / 8);
      if (raw.length !== expectedBytes) {
        throw invalidMaskError(`1-bpp base64 mask byte length ${raw.length} does not match expected ${expectedBytes} bytes for ${width}x${height}.`);
      }
      const out = new Uint8Array(totalPixels);
      for (let i = 0; i < totalPixels; i++) {
        const byteVal = raw[i >> 3];
        const bit = (byteVal >> (7 - (i & 7))) & 1;
        out[i] = bit;
      }
      return out;
    }
    if (raw.length !== totalPixels) {
      throw invalidMaskError(`Base64 mask byte length ${raw.length} does not match reference image pixel count ${totalPixels} (${width}x${height}).`);
    }
    const out = new Uint8Array(totalPixels);
    for (let i = 0; i < totalPixels; i++) {
      const v = raw[i];
      if (v !== 0 && v !== 1 && v !== 255) {
        throw invalidMaskError(`Base64 mask byte at index ${i} must be 0, 1, or 255 (received ${v}).`);
      }
      out[i] = v === 0 ? 0 : 1;
    }
    return out;
  }

  throw invalidMaskError('Mask object must provide one of `rle`, `data`, `rows`, or `base64`.');
}

/** Encodes a binary pre-alignment silhouette mask deterministically as RLE (or 1-bpp base64 for huge noisy masks). */
function encodePreAlignmentMask(
  mask: Uint8Array,
  width: number,
  height: number,
  bbox: PixelBoundingBox,
  foregroundPixels: number,
): PreAlignmentMask {
  const totalPixels = width * height;
  const sha256 = sha256Hex(mask);
  const rle: [0 | 1, number][] = [];

  if (totalPixels > 0) {
    let cur: 0 | 1 = mask[0] ? 1 : 0;
    let count = 1;
    let exceeded = false;
    for (let i = 1; i < totalPixels; i++) {
      const bit: 0 | 1 = mask[i] ? 1 : 0;
      if (bit === cur) {
        count++;
      } else {
        rle.push([cur, count]);
        if (rle.length > MAX_INLINE_RLE_RUNS) {
          exceeded = true;
          break;
        }
        cur = bit;
        count = 1;
      }
    }
    if (!exceeded) {
      rle.push([cur, count]);
      if (rle.length <= MAX_INLINE_RLE_RUNS) {
        return {
          width,
          height,
          encoding: 'rle',
          rle,
          foregroundPixels,
          backgroundPixels: totalPixels - foregroundPixels,
          foregroundRatio: roundNum(foregroundPixels / Math.max(1, totalPixels), 6),
          bbox,
          sha256,
        };
      }
    }
  }

  const packed = new Uint8Array(Math.ceil(totalPixels / 8));
  for (let i = 0; i < totalPixels; i++) {
    if (mask[i]) packed[i >> 3] |= 1 << (7 - (i & 7));
  }
  return {
    width,
    height,
    encoding: 'base64-1bpp',
    base64: Buffer.from(packed).toString('base64'),
    foregroundPixels,
    backgroundPixels: totalPixels - foregroundPixels,
    foregroundRatio: roundNum(foregroundPixels / Math.max(1, totalPixels), 6),
    bbox,
    sha256,
  };
}

/** Decodes a `PreAlignmentMask` returned in `ComparePictureReport.reference.preAlignmentMask` back to a 0/1 byte array. */
export function decodePreAlignmentMask(preMask: PreAlignmentMask): Uint8Array {
  if (!preMask || typeof preMask !== 'object') {
    throw invalidMaskError('Pre-alignment mask must be a valid mask object.');
  }
  validateMaskDimensions(preMask.width, preMask.height, 'Pre-alignment mask');
  return parseBinaryMaskInput(preMask, preMask.width, preMask.height);
}

function validateBackgroundColor(bg: readonly [number, number, number]): [number, number, number] {
  if (!Array.isArray(bg) || bg.length !== 3 || bg.some(c => typeof c !== 'number' || !Number.isFinite(c) || c < 0 || c > 255)) {
    throw new CliRefusalError({
      code: 'VALUE',
      message: '`backgroundColor` must be an [r, g, b] triple of finite numbers between 0 and 255.',
    });
  }
  return [bg[0], bg[1], bg[2]];
}

/** Extracts a binary foreground silhouette mask with provenance and ambiguity guards. */
export function extractForegroundSilhouette(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  thresholdOrOptions: number | ExtractSilhouetteOptions = 18,
  label = 'image',
  extraOptions?: ExtractSilhouetteOptions,
): ExtractedMask {
  const opts: ExtractSilhouetteOptions = typeof thresholdOrOptions === 'object' && thresholdOrOptions !== null
    ? thresholdOrOptions
    : { ...(extraOptions ?? {}), threshold: thresholdOrOptions, label };
  const threshold = opts.threshold ?? 18;
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 255) {
    throw new CliRefusalError({
      code: 'VALUE',
      message: `\`threshold\` must be a finite number between 0 and 255 (received ${String(threshold)}).`,
    });
  }
  const effectiveLabel = opts.label ?? label;
  const totalPixels = validateMaskDimensions(width, height, `Image ${effectiveLabel}`);
  if (rgba.length < totalPixels * 4) {
    throw invalidMaskError(
      `Image ${effectiveLabel} RGBA buffer length ${rgba.length} is shorter than required ${totalPixels * 4} bytes for ${width}x${height}.`,
      { width, height, requiredBytes: totalPixels * 4, actualBytes: rgba.length },
    );
  }

  let transparentPixels = 0;
  let opaquePixels = 0;
  for (let i = 0; i < totalPixels; i++) {
    if (rgba[i * 4 + 3] < 128) transparentPixels++;
    else opaquePixels++;
  }

  const borderIndices: number[] = [];
  const borderEdgeMask: number[] = []; // bitmask: 1=top, 2=bottom, 4=left, 8=right
  const borderR: number[] = [];
  const borderG: number[] = [];
  const borderB: number[] = [];
  const opaqueBorderR: number[] = [];
  const opaqueBorderG: number[] = [];
  const opaqueBorderB: number[] = [];
  let borderTotal = 0;
  let borderTransparentPixels = 0;

  const sampleBorderPixel = (x: number, y: number, edgeBits: number) => {
    const pixelIndex = y * width + x;
    const idx = pixelIndex * 4;
    borderTotal++;
    borderIndices.push(pixelIndex);
    borderEdgeMask.push(edgeBits);
    borderR.push(rgba[idx]);
    borderG.push(rgba[idx + 1]);
    borderB.push(rgba[idx + 2]);
    if (rgba[idx + 3] < 128) {
      borderTransparentPixels++;
    } else {
      opaqueBorderR.push(rgba[idx]);
      opaqueBorderG.push(rgba[idx + 1]);
      opaqueBorderB.push(rgba[idx + 2]);
    }
  };

  for (let x = 0; x < width; x++) {
    let topBits = 1;
    if (height === 1) topBits |= 2;
    if (x === 0) topBits |= 4;
    if (x === width - 1) topBits |= 8;
    sampleBorderPixel(x, 0, topBits);
    if (height > 1) {
      let botBits = 2;
      if (x === 0) botBits |= 4;
      if (x === width - 1) botBits |= 8;
      sampleBorderPixel(x, height - 1, botBits);
    }
  }
  for (let y = 1; y < height - 1; y++) {
    sampleBorderPixel(0, y, 4);
    if (width > 1) sampleBorderPixel(width - 1, y, 8);
  }

  const borderTransparentRatio = borderTotal > 0 ? roundNum(borderTransparentPixels / borderTotal, 6) : 0;
  const perimeterMajorityOpaque = borderTransparentPixels * 2 < borderTotal;

  // Validate option compatibility and resolve mode
  if (opts.mask !== undefined) {
    if (opts.segmentationMode !== undefined && opts.segmentationMode !== 'mask' && opts.segmentationMode !== 'auto') {
      throw new CliRefusalError({
        code: 'VALUE',
        message: `\`segmentationMode\` "${opts.segmentationMode}" cannot be combined with explicit \`mask\`.`,
      });
    }
    if (opts.backgroundColor !== undefined) {
      throw new CliRefusalError({
        code: 'VALUE',
        message: '`backgroundColor` cannot be combined with explicit `mask`.',
      });
    }
  }

  const requestedMode: SegmentationMode = opts.mask !== undefined
    ? (opts.segmentationMode ?? 'mask')
    : (opts.segmentationMode ?? 'auto');

  if (requestedMode === 'mask' && opts.mask === undefined) {
    throw new CliRefusalError({
      code: 'VALUE',
      message: '`segmentationMode: "mask"` requires a `mask` override payload.',
    });
  }

  const explicitBg = opts.backgroundColor !== undefined ? validateBackgroundColor(opts.backgroundColor) : undefined;
  if (explicitBg && requestedMode === 'alpha') {
    throw new CliRefusalError({
      code: 'VALUE',
      message: '`backgroundColor` cannot be combined with `segmentationMode: "alpha"`.',
    });
  }

  // Case 1: Caller-supplied binary mask override
  if (opts.mask !== undefined) {
    const mask = parseBinaryMaskInput(opts.mask, width, height);
    let foregroundPixels = 0;
    for (let i = 0; i < totalPixels; i++) {
      if (mask[i]) foregroundPixels++;
    }
    const bbox = boundingBoxOfMask(mask, width, height);
    if (!bbox || foregroundPixels === 0) {
      throw new CliRefusalError({
        code: 'EMPTY_SILHOUETTE',
        message: `Supplied binary mask for ${effectiveLabel} has zero foreground pixels.`,
      });
    }
    let borderForegroundPixels = 0;
    for (const idx of borderIndices) {
      if (mask[idx]) borderForegroundPixels++;
    }
    const borderForegroundRatio = borderTotal > 0 ? roundNum(borderForegroundPixels / borderTotal, 6) : 0;
    return {
      mask,
      bbox,
      foregroundPixels,
      backgroundMode: 'mask',
      provenance: {
        requestedMode,
        mode: 'mask',
        method: 'supplied-binary-mask',
        overrideApplied: true,
        background: {
          classification: 'caller-mask',
          color: null,
          luminance: null,
          threshold: null,
          borderTotalPixels: borderTotal,
          borderTransparentPixels,
          borderTransparentRatio,
          borderForegroundPixels,
          borderForegroundRatio,
          borderBackgroundRatio: roundNum(1 - borderForegroundRatio, 6),
          perimeterMajorityOpaque,
          totalPixels,
          transparentPixels,
          opaquePixels,
        },
        confidence: 'high',
        confidenceScore: 1,
        ambiguityFlags: [],
        notes: ['Used caller-supplied pre-alignment binary mask override.'],
        rawForegroundPixels: foregroundPixels,
        rawForegroundRatio: roundNum(foregroundPixels / totalPixels, 6),
        rawBbox: bbox,
      },
    };
  }

  // Determine whether alpha or color segmentation applies
  const hasTransparency = transparentPixels > 0 && opaquePixels > 0;
  let useAlpha = false;
  if (requestedMode === 'alpha') {
    if (opaquePixels === 0) {
      throw new CliRefusalError({
        code: 'EMPTY_SILHOUETTE',
        message: `No opaque foreground silhouette pixels found in ${effectiveLabel} (all ${totalPixels} pixels have alpha < 128).`,
      });
    }
    if (transparentPixels === 0) {
      throw new CliRefusalError({
        code: 'AMBIGUOUS_SILHOUETTE',
        message: `Explicit alpha segmentation requested for ${effectiveLabel}, but all ${totalPixels} pixels are opaque (alpha >= 128).`,
        hint: 'Export the reference PNG with alpha transparency around the silhouette, use segmentationMode="color" with an explicit backgroundColor, or supply a binary mask override.',
        details: {
          requestedMode,
          mode: 'alpha',
          ambiguityFlags: ['NO_TRANSPARENT_PIXELS'],
          totalPixels,
          transparentPixels,
          opaquePixels,
        },
      });
    }
    useAlpha = true;
  } else if (requestedMode === 'auto' && !explicitBg && hasTransparency) {
    // When transparency touches the perimeter OR opaque pixels do not form a separate uniform frame around a contrasting interior,
    // alpha explicitly defines the cutout — even if >75% of perimeter pixels are opaque (e.g. tight alpha notched).
    if (borderTransparentPixels === 0 && opaqueBorderR.length > 0) {
      const obR = median([...opaqueBorderR]);
      const obG = median([...opaqueBorderG]);
      const obB = median([...opaqueBorderB]);
      const thrSq = threshold * threshold;
      let borderNonMatching = 0;
      for (let i = 0; i < opaqueBorderR.length; i++) {
        const dr = opaqueBorderR[i] - obR;
        const dg = opaqueBorderG[i] - obG;
        const db = opaqueBorderB[i] - obB;
        if (dr * dr + dg * dg + db * db > thrSq) borderNonMatching++;
      }
      let interiorContrasting = 0;
      for (let i = 0; i < totalPixels; i++) {
        const p = i * 4;
        if (rgba[p + 3] < 128) continue;
        const dr = rgba[p] - obR;
        const dg = rgba[p + 1] - obG;
        const db = rgba[p + 2] - obB;
        if (dr * dr + dg * dg + db * db > thrSq) interiorContrasting++;
      }
      const uniformOpaqueBorder = borderNonMatching / opaqueBorderR.length <= 0.02;
      const contrastingOpaqueInterior = interiorContrasting / opaquePixels > 0.1;
      if (uniformOpaqueBorder && contrastingOpaqueInterior) {
        throw new CliRefusalError({
          code: 'AMBIGUOUS_SILHOUETTE',
          message: `Reference ${effectiveLabel} contains both interior transparent pixels and a uniform opaque border enclosing a contrasting interior region.`,
          hint: 'Pass segmentationMode="alpha" to preserve all opaque pixels, segmentationMode="color" to segment by border color, or supply a binary mask override.',
          details: {
            requestedMode,
            ambiguityFlags: ['ALPHA_AND_OPAQUE_BORDER_CONFLICT'],
            totalPixels,
            transparentPixels,
            opaquePixels,
            borderTransparentPixels,
          },
        });
      }
    }
    useAlpha = true;
  }

  const mask = new Uint8Array(totalPixels);
  let foregroundPixels = 0;

  if (useAlpha) {
    for (let i = 0; i < totalPixels; i++) {
      if (rgba[i * 4 + 3] >= 128) {
        mask[i] = 1;
        foregroundPixels++;
      }
    }
    const bbox = boundingBoxOfMask(mask, width, height);
    if (!bbox || foregroundPixels === 0) {
      throw new CliRefusalError({
        code: 'EMPTY_SILHOUETTE',
        message: `No opaque foreground silhouette pixels found in ${effectiveLabel}.`,
      });
    }
    let borderForegroundPixels = 0;
    for (const idx of borderIndices) {
      if (mask[idx]) borderForegroundPixels++;
    }
    const borderForegroundRatio = borderTotal > 0 ? roundNum(borderForegroundPixels / borderTotal, 6) : 0;
    const notes: string[] = [];
    if (perimeterMajorityOpaque) {
      notes.push(
        `Preserved ${foregroundPixels} opaque pixels via alpha channel despite majority-opaque perimeter (${roundNum(borderTransparentRatio * 100, 2)}% transparent border).`,
      );
    }
    return {
      mask,
      bbox,
      foregroundPixels,
      backgroundMode: 'alpha',
      provenance: {
        requestedMode,
        mode: 'alpha',
        method: requestedMode === 'alpha' ? 'explicit-alpha-threshold' : 'alpha-threshold',
        overrideApplied: requestedMode === 'alpha',
        background: {
          classification: 'transparent',
          color: null,
          luminance: null,
          threshold: 128,
          borderTotalPixels: borderTotal,
          borderTransparentPixels,
          borderTransparentRatio,
          borderForegroundPixels,
          borderForegroundRatio,
          borderBackgroundRatio: roundNum(1 - borderForegroundRatio, 6),
          perimeterMajorityOpaque,
          totalPixels,
          transparentPixels,
          opaquePixels,
        },
        confidence: 'high',
        confidenceScore: borderTransparentRatio >= 0.25 ? 1 : 0.95,
        ambiguityFlags: [],
        notes,
        rawForegroundPixels: foregroundPixels,
        rawForegroundRatio: roundNum(foregroundPixels / totalPixels, 6),
        rawBbox: bbox,
      },
    };
  }

  // Case 2: Color segmentation
  const bgR = explicitBg ? explicitBg[0] : median(borderR);
  const bgG = explicitBg ? explicitBg[1] : median(borderG);
  const bgB = explicitBg ? explicitBg[2] : median(borderB);
  const bgLum = roundNum(luminanceOfRgb(bgR, bgG, bgB), 2);
  const thrSq = threshold * threshold;
  let fgLumSum = 0;

  for (let i = 0; i < totalPixels; i++) {
    const p = i * 4;
    if (rgba[p + 3] < 64) continue;
    const dr = rgba[p] - bgR;
    const dg = rgba[p + 1] - bgG;
    const db = rgba[p + 2] - bgB;
    if (dr * dr + dg * dg + db * db > thrSq) {
      mask[i] = 1;
      foregroundPixels++;
      fgLumSum += luminanceOfRgb(rgba[p], rgba[p + 1], rgba[p + 2]);
    }
  }

  const bbox = boundingBoxOfMask(mask, width, height);
  if (!bbox || foregroundPixels === 0) {
    throw new CliRefusalError({
      code: 'EMPTY_SILHOUETTE',
      message: `No foreground silhouette pixels found in ${effectiveLabel} (threshold=${threshold}).`,
      hint: 'Check that the foreground contrasts with the background by more than `threshold`, or supply an explicit `mask` / `backgroundColor`.',
    });
  }

  let borderForegroundPixels = 0;
  const edgeTotal = [0, 0, 0, 0]; // top, bottom, left, right
  const edgeFg = [0, 0, 0, 0];
  for (let i = 0; i < borderIndices.length; i++) {
    const isFg = mask[borderIndices[i]] === 1;
    if (isFg) borderForegroundPixels++;
    const bits = borderEdgeMask[i];
    for (let e = 0; e < 4; e++) {
      if (bits & (1 << e)) {
        edgeTotal[e]++;
        if (isFg) edgeFg[e]++;
      }
    }
  }

  const borderForegroundRatio = borderTotal > 0 ? roundNum(borderForegroundPixels / borderTotal, 6) : 0;
  const borderBackgroundRatio = roundNum(1 - borderForegroundRatio, 6);
  const fgAreaRatio = roundNum(foregroundPixels / totalPixels, 6);
  const fgBboxAreaRatio = roundNum((bbox.width * bbox.height) / totalPixels, 6);
  const fgMeanLum = roundNum(fgLumSum / foregroundPixels, 2);
  const fgEdgesCount = edgeFg.filter(c => c > 0).length;
  const bgFullEdgesCount = edgeTotal.filter((tot, e) => tot > 0 && edgeFg[e] === 0).length;

  const ambiguityFlags: string[] = [];
  const notes: string[] = [];

  if (!explicitBg && !opts.allowFullPerimeter) {
    // 1. Dark perimeter majority with brighter interior/corner pixels (classic inverted cutout / notch trap)
    if (bgLum < 128 && fgMeanLum > bgLum + 30) {
      ambiguityFlags.push('DARK_PERIMETER_BRIGHT_FOREGROUND');
    }
    // 2. Tight-cropped perimeter-clipped cutout (foreground leaks onto border while covering a small corner/edge region)
    if (
      borderForegroundRatio > 0.01 &&
      (fgAreaRatio < 0.25 || fgBboxAreaRatio < 0.3 || (fgEdgesCount <= 2 && bgFullEdgesCount >= 2 && fgAreaRatio < 0.5))
    ) {
      ambiguityFlags.push('TIGHT_CROP_BORDER_CUTOUT');
    }
    // 3. Heavy perimeter color split where foreground and background compete along the image boundary
    if (borderForegroundRatio > 0.25) {
      ambiguityFlags.push('PERIMETER_COLOR_SPLIT');
    }
  }

  const provenance: PreAlignmentSegmentationProvenance = {
    requestedMode,
    mode: 'color',
    method: explicitBg ? 'explicit-background-color' : 'border-median-color',
    overrideApplied: Boolean(explicitBg) || requestedMode === 'color',
    background: {
      classification: explicitBg
        ? 'explicit-color'
        : bgLum < 128
          ? 'border-median-dark'
          : 'border-median-light',
      color: [bgR, bgG, bgB],
      luminance: bgLum,
      threshold,
      borderTotalPixels: borderTotal,
      borderTransparentPixels,
      borderTransparentRatio,
      borderForegroundPixels,
      borderForegroundRatio,
      borderBackgroundRatio,
      perimeterMajorityOpaque,
      totalPixels,
      transparentPixels,
      opaquePixels,
    },
    confidence: ambiguityFlags.length > 0 ? 'low' : borderForegroundRatio > 0.02 ? 'medium' : 'high',
    confidenceScore: ambiguityFlags.length > 0 ? 0.15 : roundNum(Math.max(0.5, 1 - borderForegroundRatio), 6),
    ambiguityFlags,
    notes,
    rawForegroundPixels: foregroundPixels,
    rawForegroundRatio: fgAreaRatio,
    rawBbox: bbox,
  };

  if (ambiguityFlags.length > 0) {
    throw new CliRefusalError({
      code: 'AMBIGUOUS_SILHOUETTE',
      message: `Ambiguous opaque foreground segmentation in ${effectiveLabel}: border-median rgb(${bgR},${bgG},${bgB}) (luminance=${bgLum}) classified ${foregroundPixels} pixels (${roundNum(fgAreaRatio * 100, 2)}%, luminance=${fgMeanLum}, ${borderForegroundPixels}/${borderTotal} border pixels) as foreground [${ambiguityFlags.join(', ')}].`,
      hint: 'Refusing to emit an unverified silhouette match that may mistake a corner/interior cutout for the part. Add a uniform contrasting outer border (e.g. >=2px white padding), export as a PNG with alpha transparency around the part, or pass an explicit override (`backgroundColor: [R, G, B]`, `segmentationMode: "alpha"`, or `mask`).',
      details: {
        segmentation: provenance,
        candidateForegroundPixels: foregroundPixels,
        candidateForegroundRatio: fgAreaRatio,
        candidateBbox: bbox,
        candidateMeanLuminance: fgMeanLum,
      },
    });
  }

  if (explicitBg) {
    notes.push(`Used explicit backgroundColor rgb(${bgR},${bgG},${bgB}) override.`);
  }
  if (borderForegroundPixels > 0) {
    notes.push(`Foreground contacts ${fgEdgesCount} image border edge(s) (${roundNum(borderForegroundRatio * 100, 2)}% of perimeter).`);
  }

  return {
    mask,
    bbox,
    foregroundPixels,
    backgroundMode: 'color',
    provenance,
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
 * Renders the CAD model silhouette view, segments the caller-supplied PNG/JPEG reference picture
 * (with ambiguity guards, provenance tracking, and optional explicit alpha/backgroundColor/mask overrides),
 * aligns the selected silhouettes, and computes 2D silhouette IoU, edge Chamfer & Hausdorff discrepancies,
 * bounding-box fit, and optional diff PNG.
 *
 * Note: All reported IoU and edge metrics strictly compare the selected 2D silhouettes (and under `bbox-fit`
 * normalize scale/translation); they are not dimensional proof of photo-derived 3D CAD geometry.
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
  const renSil = extractForegroundSilhouette(renDecoded.data, renDecoded.width, renDecoded.height, {
    threshold: 14,
    label: 'rendered model view',
    segmentationMode: 'color',
    backgroundColor: [255, 255, 255],
    allowFullPerimeter: true,
  });
  const refSil = extractForegroundSilhouette(refDecoded.data, refDecoded.width, refDecoded.height, {
    threshold,
    label: 'reference image',
    ...(options.segmentationMode !== undefined ? { segmentationMode: options.segmentationMode } : {}),
    ...(options.backgroundColor !== undefined ? { backgroundColor: options.backgroundColor } : {}),
    ...(options.mask !== undefined ? { mask: options.mask } : {}),
  });

  const preAlignmentMask = encodePreAlignmentMask(
    refSil.mask,
    refDecoded.width,
    refDecoded.height,
    refSil.bbox,
    refSil.foregroundPixels,
  );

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
  const alignedRefRgba = new Uint8ClampedArray(renDecoded.width * renDecoded.height * 4);
  for (let i = 0; i < alignedRefRgba.length; i += 4) {
    alignedRefRgba[i] = 255;
    alignedRefRgba[i + 1] = 255;
    alignedRefRgba[i + 2] = 255;
    alignedRefRgba[i + 3] = 255;
  }
  if (alignMode === 'pixel') {
    for (let y = 0; y < renDecoded.height; y++) {
      const sy = Math.min(refDecoded.height - 1, Math.floor(((y + 0.5) * refDecoded.height) / renDecoded.height));
      for (let x = 0; x < renDecoded.width; x++) {
        const sx = Math.min(refDecoded.width - 1, Math.floor(((x + 0.5) * refDecoded.width) / renDecoded.width));
        const sOff = (sy * refDecoded.width + sx) * 4;
        const dOff = (y * renDecoded.width + x) * 4;
        alignedRefRgba[dOff] = refDecoded.data[sOff];
        alignedRefRgba[dOff + 1] = refDecoded.data[sOff + 1];
        alignedRefRgba[dOff + 2] = refDecoded.data[sOff + 2];
        alignedRefRgba[dOff + 3] = refDecoded.data[sOff + 3];
      }
    }
  } else {
    const scale = Math.min(renSil.bbox.width / refSil.bbox.width, renSil.bbox.height / refSil.bbox.height);
    const alignedW = refSil.bbox.width * scale;
    const alignedH = refSil.bbox.height * scale;
    const offsetX = renSil.bbox.minX + (renSil.bbox.width - alignedW) / 2;
    const offsetY = renSil.bbox.minY + (renSil.bbox.height - alignedH) / 2;
    const yStart = Math.max(0, Math.floor(offsetY));
    const yEnd = Math.min(renDecoded.height - 1, Math.ceil(offsetY + alignedH));
    const xStart = Math.max(0, Math.floor(offsetX));
    const xEnd = Math.min(renDecoded.width - 1, Math.ceil(offsetX + alignedW));
    for (let y = yStart; y <= yEnd; y++) {
      const sy = Math.floor(refSil.bbox.minY + (y + 0.5 - offsetY) / scale);
      if (sy < refSil.bbox.minY || sy > refSil.bbox.maxY || sy < 0 || sy >= refDecoded.height) continue;
      for (let x = xStart; x <= xEnd; x++) {
        const sx = Math.floor(refSil.bbox.minX + (x + 0.5 - offsetX) / scale);
        if (sx < refSil.bbox.minX || sx > refSil.bbox.maxX || sx < 0 || sx >= refDecoded.width) continue;
        const sOff = (sy * refDecoded.width + sx) * 4;
        const dOff = (y * renDecoded.width + x) * 4;
        alignedRefRgba[dOff] = refDecoded.data[sOff];
        alignedRefRgba[dOff + 1] = refDecoded.data[sOff + 1];
        alignedRefRgba[dOff + 2] = refDecoded.data[sOff + 2];
        alignedRefRgba[dOff + 3] = refDecoded.data[sOff + 3];
      }
    }
  }
  const innerOuterEdgeRes = compareInnerOuterEdges1px(
    renDecoded.data,
    alignedRefRgba,
    renDecoded.width,
    renDecoded.height,
    {
      edgeThreshold: options.edgeThreshold ?? DEFAULT_EDGE_GRADIENT_THRESHOLD,
      chromaEdgeThreshold: options.chromaEdgeThreshold ?? DEFAULT_CHROMA_EDGE_THRESHOLD,
      edgeLockThresholdPx: options.edgeLockThresholdPx ?? DEFAULT_EDGE_LOCK_PX,
    },
  );
  let edgeOverlayOut: string | undefined;
  let edgeOverlaySha256: string | undefined;
  if (options.edgeOverlayOut && options.edgeOverlayOut.trim()) {
    const writtenOverlay = await writeEdgeOverlaySheetPng(options.edgeOverlayOut.trim(), [
      {
        rgba: innerOuterEdgeRes.overlayRgba,
        width: innerOuterEdgeRes.width,
        height: innerOuterEdgeRes.height,
        passed: innerOuterEdgeRes.metrics.within2PxRatio >= 0.9,
      },
    ]);
    edgeOverlayOut = writtenOverlay.path;
    edgeOverlaySha256 = writtenOverlay.sha256;
  }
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

  const alignedForegroundRatio = roundNum(alignedRefPixels / Math.max(1, renDecoded.width * renDecoded.height), 6);
  const alignmentPixelScaleRatio = roundNum(alignedRefPixels / Math.max(1, refSil.foregroundPixels), 6);
  const segmentation: SegmentationProvenance = {
    ...refSil.provenance,
    alignedForegroundPixels: alignedRefPixels,
    alignedForegroundRatio,
    alignedBbox: alignedRefBbox,
    alignmentPixelScaleRatio,
  };

  const silhouetteFraming: SilhouetteComparisonFraming = {
    kind: 'selected-silhouette-comparison',
    notDimensionalProof: true,
    alignMode,
    summary: alignMode === 'bbox-fit'
      ? 'Metrics quantify 2D overlap of the selected silhouettes (rendered CAD projection vs segmented reference mask) after aspect-preserving bounding-box scaling and centering (alignMode="bbox-fit"). High silhouetteIoU does not certify raw scale, position, or 3D dimensional proof of photo-derived CAD geometry.'
      : 'Metrics quantify 2D pixel-grid overlap of the selected silhouettes (rendered CAD projection vs segmented reference mask) mapped directly to canvas coordinates (alignMode="pixel"). High silhouetteIoU reflects 2D mask agreement of the selected silhouettes, not 3D dimensional proof of photo-derived CAD geometry.',
  };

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
    silhouetteFraming,
    segmentation,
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
      foregroundRatio: refSil.provenance.rawForegroundRatio,
      bbox: refSil.bbox,
      preAlignmentMask,
      alignedForegroundPixels: alignedRefPixels,
      alignedForegroundRatio,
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
      innerOuterEdgeChamferPx: innerOuterEdgeRes.metrics.innerOuterEdgeChamferPx,
      within2PxRatio: innerOuterEdgeRes.metrics.within2PxRatio,
      chromaEdgeChamferPx: innerOuterEdgeRes.metrics.chromaEdgeChamferPx,
      chromaWithin2PxRatio: innerOuterEdgeRes.metrics.chromaWithin2PxRatio,
    },
    ...(diffImageSha256 ? { diffImageSha256 } : {}),
    ...(diffOut ? { diffOut } : {}),
    ...(diffImage ? { diffImage } : {}),
    ...(edgeOverlayOut ? { edgeOverlayOut, edgeOverlaySha256 } : {}),
  };
}

// =============================================================================
// Evidence Gate G3: ROI Crop Material Parity & Laplacian HF Aliasing (`#6220`)
// =============================================================================

export const COMPARE_CROPS_SCHEMA = 'barocss-cad-compare-crops' as const;
export const COMPARE_CROPS_VERSION = 1 as const;
export const DEFAULT_G3_MAX_LUMA_DIFF = 12.0;
export const DEFAULT_G3_MAX_HF_RATIO = 1.35;
export const DEFAULT_G3_HF_EPS = 1e-3;

export type CropCoordinateMode = 'auto' | 'normalized' | 'pixel';
export type CropEdgeCompareMode = 'auto' | 'rt-vs-pt' | 'pt-vs-ref' | 'rt-vs-ref';
export type CropFlag =
  | 'rt_pt_luma_drift'
  | 'rt_hf_aliasing_risk'
  | 'empty_foreground'
  | 'inner_outer_edge_drift';

export interface CropRoiSpec {
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface CompareCropsOptions {
  readonly rtBytes: Uint8Array;
  readonly ptBytes: Uint8Array;
  readonly refBytes?: Uint8Array;
  readonly rois: readonly CropRoiSpec[];
  readonly coordinateMode?: CropCoordinateMode;
  /** Exclude transparent & near-white studio background pixels from luma/HF metrics. */
  readonly excludeBackground?: boolean;
  /** RGB channel threshold (>=) treated as studio white background when `excludeBackground` is true (default 248). */
  readonly backgroundWhiteThreshold?: number;
  /** Gate G3 maximum allowed |rtLuma - ptLuma| in [0..255] (default 12.0). */
  readonly maxLumaDiff?: number;
  /** Gate G3 maximum allowed rtHfVar / max(ptHfVar, eps) ratio (default 1.35). */
  readonly maxHfRatio?: number;
  /** Denominator floor for Laplacian HF variance ratio (default 1e-3). */
  readonly hfEps?: number;
  /** Optional PNG destination for a tiled [REF|]RT|PT annotated crop comparison contact sheet. */
  readonly contactSheetOut?: string;
  /** Per-tile square dimension in pixels for contact sheet output (default 160). */
  readonly contactSheetTilePx?: number;
  /** Optional PNG destination for Green (<=2px locked) / Red (>2px drifted) 1px inner+outer gradient edge overlay. */
  readonly edgeOverlayOut?: string;
  /** Scharr gradient threshold (0..255) for RGB 1px edges (default 15.0). */
  readonly edgeThreshold?: number;
  /** Scharr gradient threshold (0..510) for R-B chroma 1px edges (default 15.0). */
  readonly chromaEdgeThreshold?: number;
  /** Distance threshold in pixels for Green vs Red edge lock classification (default 2.0 px). */
  readonly edgeLockThresholdPx?: number;
  /** Which image pair to compare for 1px inner+outer edges (default 'auto': pt-vs-ref when refBytes given, else rt-vs-pt). */
  readonly edgeCompareMode?: CropEdgeCompareMode;
  /** Optional hard gate threshold for max innerOuterEdgeChamferPx (fails ROI with inner_outer_edge_drift if exceeded). */
  readonly maxEdgeChamferPx?: number;
  /** Optional hard gate threshold for min within2PxRatio in [0..1] (fails ROI with inner_outer_edge_drift if below). */
  readonly minWithin2PxRatio?: number;
}

export interface CropPixelRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface CropComparisonEntry {
  readonly name: string;
  readonly pixelRectRt: CropPixelRect;
  readonly pixelRectPt: CropPixelRect;
  readonly pixelRectRef: CropPixelRect | null;
  readonly refLuma: number | null;
  readonly rtLuma: number | null;
  readonly ptLuma: number | null;
  readonly rtPtLumaDiff: number | null;
  readonly rtPtLumaRatio: number | null;
  readonly rtHfVar: number | null;
  readonly ptHfVar: number | null;
  readonly refHfVar: number | null;
  readonly rtPtHfRatio: number | null;
  readonly rtSpeckleEnergy: number | null;
  readonly ptSpeckleEnergy: number | null;
  readonly rtPtSpeckleRatio: number | null;
  readonly innerOuterEdgeChamferPx: number;
  readonly within2PxRatio: number;
  readonly chromaEdgeChamferPx: number | null;
  readonly chromaWithin2PxRatio: number | null;
  readonly foregroundPixelsRt: number;
  readonly foregroundPixelsPt: number;
  readonly flags: readonly CropFlag[];
  readonly status: 'PASS' | 'FAIL';
  readonly g3Passed: boolean;
}

export interface CompareCropsReport {
  readonly schema: typeof COMPARE_CROPS_SCHEMA;
  readonly version: typeof COMPARE_CROPS_VERSION;
  readonly ok: true;
  readonly passed: boolean;
  readonly excludeBackground: boolean;
  readonly images: {
    readonly rt: { readonly width: number; readonly height: number; readonly format: 'png' | 'jpeg' };
    readonly pt: { readonly width: number; readonly height: number; readonly format: 'png' | 'jpeg' };
    readonly ref: { readonly width: number; readonly height: number; readonly format: 'png' | 'jpeg' } | null;
  };
  readonly rois: readonly CropComparisonEntry[];
  readonly gateG3: {
    readonly passed: boolean;
    readonly totalRois: number;
    readonly passCount: number;
    readonly failCount: number;
    readonly maxLumaDiffLimit: number;
    readonly maxHfRatioLimit: number;
    readonly maxObservedLumaDiff: number;
    readonly maxObservedHfRatio: number;
    readonly maxObservedSpeckleRatio: number;
    readonly meanInnerOuterEdgeChamferPx: number;
    readonly minWithin2PxRatio: number;
    readonly failingRois: readonly string[];
  };
  readonly contactSheetOut?: string;
  readonly contactSheetSha256?: string;
  readonly edgeOverlayOut?: string;
  readonly edgeOverlaySha256?: string;
}

const FORBIDDEN_ROI_NAMES = new Set(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf']);

function resolveRoiRect(
  roi: CropRoiSpec,
  imgW: number,
  imgH: number,
  mode: CropCoordinateMode,
  label: string,
): CropPixelRect {
  const { x, y, w, h } = roi;
  if (
    typeof x !== 'number' || typeof y !== 'number' || typeof w !== 'number' || typeof h !== 'number' ||
    !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)
  ) {
    throw new CliRefusalError({
      code: 'INVALID_CROP_ROI',
      message: `ROI "${roi.name}" coordinates must be finite numbers.`,
    });
  }
  if (x < 0 || y < 0 || w <= 0 || h <= 0) {
    throw new CliRefusalError({
      code: 'INVALID_CROP_ROI',
      message: `ROI "${roi.name}" must have x >= 0, y >= 0, w > 0, h > 0.`,
    });
  }

  const isNormalized =
    mode === 'normalized' ||
    (mode === 'auto' && x <= 1 && y <= 1 && w <= 1 && h <= 1 && x + w <= 1 + 1e-9 && y + h <= 1 + 1e-9);

  if (isNormalized) {
    if (x + w > 1 + 1e-6 || y + h > 1 + 1e-6) {
      throw new CliRefusalError({
        code: 'INVALID_CROP_ROI',
        message: `Normalized ROI "${roi.name}" exceeds [0, 1] bounds (x+w=${x + w}, y+h=${y + h}).`,
      });
    }
    const px = Math.min(imgW - 1, Math.max(0, Math.floor(x * imgW)));
    const py = Math.min(imgH - 1, Math.max(0, Math.floor(y * imgH)));
    const pw = Math.min(imgW - px, Math.max(1, Math.round(w * imgW)));
    const ph = Math.min(imgH - py, Math.max(1, Math.round(h * imgH)));
    return { x: px, y: py, w: pw, h: ph };
  }

  const px = Math.floor(x);
  const py = Math.floor(y);
  const pw = Math.round(w);
  const ph = Math.round(h);
  if (pw <= 0 || ph <= 0 || px + pw > imgW || py + ph > imgH) {
    throw new CliRefusalError({
      code: 'INVALID_CROP_ROI',
      message: `Pixel ROI "${roi.name}" (${px},${py} ${pw}x${ph}) exceeds ${label} image bounds (${imgW}x${imgH}).`,
    });
  }
  return { x: px, y: py, w: pw, h: ph };
}

function measureCropStats(
  img: DecodedRgbaImage,
  rect: CropPixelRect,
  excludeBackground: boolean,
  bgWhiteThreshold: number,
): { readonly luma: number | null; readonly hfVar: number | null; readonly foregroundPixels: number } {
  const { x: rx, y: ry, w: rw, h: rh } = rect;
  const total = rw * rh;
  const lumaGrid = new Float64Array(total);
  const fgMask = new Uint8Array(total);
  let fgCount = 0;
  let fgLumaSum = 0;
  let allLumaSum = 0;

  for (let cy = 0; cy < rh; cy++) {
    const sy = ry + cy;
    for (let cx = 0; cx < rw; cx++) {
      const sx = rx + cx;
      const off = (sy * img.width + sx) * 4;
      const r = img.data[off];
      const g = img.data[off + 1];
      const b = img.data[off + 2];
      const a = img.data[off + 3];
      const yVal = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const idx = cy * rw + cx;
      lumaGrid[idx] = yVal;
      allLumaSum += yVal;

      const isBg =
        excludeBackground &&
        (a < 128 || (r >= bgWhiteThreshold && g >= bgWhiteThreshold && b >= bgWhiteThreshold));
      if (!isBg) {
        fgMask[idx] = 1;
        fgCount++;
        fgLumaSum += yVal;
      }
    }
  }

  if (excludeBackground && fgCount === 0) {
    return {
      luma: null as number | null,
      hfVar: null as number | null,
      foregroundPixels: 0,
    };
  }

  const useFg = excludeBackground;
  const meanLuma = useFg ? fgLumaSum / fgCount : allLumaSum / Math.max(1, total);

  // Laplacian high-frequency variance: var(4*c - l - r - u - d)
  let lapCountFg = 0;
  let lapSumFg = 0;
  let lapSqSumFg = 0;
  let lapCountAll = 0;
  let lapSumAll = 0;
  let lapSqSumAll = 0;

  if (rw >= 3 && rh >= 3) {
    for (let cy = 1; cy < rh - 1; cy++) {
      const rowOff = cy * rw;
      for (let cx = 1; cx < rw - 1; cx++) {
        const idx = rowOff + cx;
        const lap =
          4 * lumaGrid[idx] -
          lumaGrid[idx - 1] -
          lumaGrid[idx + 1] -
          lumaGrid[idx - rw] -
          lumaGrid[idx + rw];
        lapCountAll++;
        lapSumAll += lap;
        lapSqSumAll += lap * lap;
        if (
          fgMask[idx] === 1 &&
          fgMask[idx - 1] === 1 &&
          fgMask[idx + 1] === 1 &&
          fgMask[idx - rw] === 1 &&
          fgMask[idx + rw] === 1
        ) {
          lapCountFg++;
          lapSumFg += lap;
          lapSqSumFg += lap * lap;
        }
      }
    }
  }

  let hfVar = 0;
  if (useFg) {
    if (lapCountFg >= 4) {
      const meanLap = lapSumFg / lapCountFg;
      hfVar = Math.max(0, lapSqSumFg / lapCountFg - meanLap * meanLap);
    }
  } else if (lapCountAll > 0) {
    const meanLap = lapSumAll / lapCountAll;
    hfVar = Math.max(0, lapSqSumAll / lapCountAll - meanLap * meanLap);
  }

  return {
    luma: meanLuma as number | null,
    hfVar: hfVar as number | null,
    foregroundPixels: useFg ? fgCount : total,
  };
}

function blitScaledCrop(
  src: DecodedRgbaImage,
  rect: CropPixelRect,
  dst: Uint8ClampedArray,
  dstW: number,
  dstX: number,
  dstY: number,
  tilePx: number,
  borderRgb: readonly [number, number, number],
): void {
  const border = 3;
  const inner = Math.max(1, tilePx - border * 2);
  for (let ty = 0; ty < tilePx; ty++) {
    for (let tx = 0; tx < tilePx; tx++) {
      const dstOff = ((dstY + ty) * dstW + (dstX + tx)) * 4;
      if (tx < border || ty < border || tx >= tilePx - border || ty >= tilePx - border) {
        dst[dstOff] = borderRgb[0];
        dst[dstOff + 1] = borderRgb[1];
        dst[dstOff + 2] = borderRgb[2];
        dst[dstOff + 3] = 255;
        continue;
      }
      const sx = rect.x + Math.min(rect.w - 1, Math.floor(((tx - border) / inner) * rect.w));
      const sy = rect.y + Math.min(rect.h - 1, Math.floor(((ty - border) / inner) * rect.h));
      const srcOff = (sy * src.width + sx) * 4;
      dst[dstOff] = src.data[srcOff];
      dst[dstOff + 1] = src.data[srcOff + 1];
      dst[dstOff + 2] = src.data[srcOff + 2];
      dst[dstOff + 3] = 255;
    }
  }
}

/**
 * Compares RT vs PT (and optional REF) image crops across named ROIs using Rec.709 luminance
 * drift and Laplacian high-frequency variance ratio (Gate G3: `|rtLuma - ptLuma| <= 12`,
 * `rtPtHfRatio <= 1.35`).
 */
export async function compareImageCrops(options: CompareCropsOptions): Promise<CompareCropsReport> {
  if (!options || typeof options !== 'object') {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'compare_crops requires an options object.' });
  }
  if (!Array.isArray(options.rois) || options.rois.length === 0) {
    throw new CliRefusalError({
      code: 'INVALID_CROP_ROI',
      message: 'compare_crops requires a non-empty `rois` array of { name, x, y, w, h }.',
    });
  }

  const maxLumaDiff = options.maxLumaDiff ?? DEFAULT_G3_MAX_LUMA_DIFF;
  const maxHfRatio = options.maxHfRatio ?? DEFAULT_G3_MAX_HF_RATIO;
  const hfEps = options.hfEps ?? DEFAULT_G3_HF_EPS;
  const bgWhiteThreshold = options.backgroundWhiteThreshold ?? 248;
  const excludeBackground = options.excludeBackground === true;
  const coordinateMode: CropCoordinateMode = options.coordinateMode ?? 'auto';

  if (typeof maxLumaDiff !== 'number' || !Number.isFinite(maxLumaDiff) || maxLumaDiff < 0) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'maxLumaDiff must be a finite non-negative number.' });
  }
  if (typeof maxHfRatio !== 'number' || !Number.isFinite(maxHfRatio) || maxHfRatio <= 0) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'maxHfRatio must be a finite positive number.' });
  }
  if (typeof hfEps !== 'number' || !Number.isFinite(hfEps) || hfEps <= 0) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'hfEps must be a finite positive number.' });
  }
  if (
    typeof bgWhiteThreshold !== 'number' ||
    !Number.isFinite(bgWhiteThreshold) ||
    bgWhiteThreshold < 0 ||
    bgWhiteThreshold > 255
  ) {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: 'backgroundWhiteThreshold must be a finite number in [0, 255].',
    });
  }
  const tilePxRaw = options.contactSheetTilePx ?? 160;
  if (
    typeof tilePxRaw !== 'number' ||
    !Number.isFinite(tilePxRaw) ||
    !Number.isInteger(tilePxRaw) ||
    tilePxRaw < 32 ||
    tilePxRaw > 2048
  ) {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: 'contactSheetTilePx must be a finite integer in [32, 2048].',
    });
  }

  const edgeThreshold = options.edgeThreshold ?? DEFAULT_EDGE_GRADIENT_THRESHOLD;
  const chromaEdgeThreshold = options.chromaEdgeThreshold ?? DEFAULT_CHROMA_EDGE_THRESHOLD;
  const edgeLockThresholdPx = options.edgeLockThresholdPx ?? DEFAULT_EDGE_LOCK_PX;
  const edgeCompareMode: CropEdgeCompareMode = options.edgeCompareMode ?? 'auto';
  if (typeof edgeThreshold !== 'number' || !Number.isFinite(edgeThreshold) || edgeThreshold < 0) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'edgeThreshold must be a finite non-negative number.' });
  }
  if (typeof chromaEdgeThreshold !== 'number' || !Number.isFinite(chromaEdgeThreshold) || chromaEdgeThreshold < 0) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'chromaEdgeThreshold must be a finite non-negative number.' });
  }
  if (typeof edgeLockThresholdPx !== 'number' || !Number.isFinite(edgeLockThresholdPx) || edgeLockThresholdPx < 0) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'edgeLockThresholdPx must be a finite non-negative number.' });
  }
  if (
    options.maxEdgeChamferPx !== undefined &&
    (typeof options.maxEdgeChamferPx !== 'number' || !Number.isFinite(options.maxEdgeChamferPx) || options.maxEdgeChamferPx < 0)
  ) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'maxEdgeChamferPx must be a finite non-negative number.' });
  }
  if (
    options.minWithin2PxRatio !== undefined &&
    (typeof options.minWithin2PxRatio !== 'number' || !Number.isFinite(options.minWithin2PxRatio) || options.minWithin2PxRatio < 0 || options.minWithin2PxRatio > 1)
  ) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'minWithin2PxRatio must be a finite number in [0, 1].' });
  }

  const rtImg = decodeReferenceImage(options.rtBytes);
  const ptImg = decodeReferenceImage(options.ptBytes);
  const refImg = options.refBytes ? decodeReferenceImage(options.refBytes) : null;

  const seenNames = new Set<string>();
  const entries: CropComparisonEntry[] = [];
  const overlayTiles: Array<{ readonly rgba: Uint8ClampedArray; readonly width: number; readonly height: number; readonly passed: boolean }> = [];
  let maxObservedLumaDiff = 0;
  let maxObservedHfRatio = 0;
  let maxObservedSpeckleRatio = 0;
  let sumEdgeChamferPx = 0;
  let minWithin2PxRatio = 1;

  for (const roi of options.rois) {
    if (!roi || typeof roi !== 'object' || typeof roi.name !== 'string' || !roi.name.trim() || FORBIDDEN_ROI_NAMES.has(roi.name.trim())) {
      throw new CliRefusalError({
        code: 'INVALID_CROP_ROI',
        message: `Invalid ROI name "${String(roi?.name)}".`,
      });
    }
    const name = roi.name.trim();
    if (seenNames.has(name)) {
      throw new CliRefusalError({
        code: 'INVALID_CROP_ROI',
        message: `Duplicate ROI name "${name}".`,
      });
    }
    seenNames.add(name);

    const rectRt = resolveRoiRect(roi, rtImg.width, rtImg.height, coordinateMode, 'RT');
    const rectPt = resolveRoiRect(roi, ptImg.width, ptImg.height, coordinateMode, 'PT');
    const rectRef = refImg ? resolveRoiRect(roi, refImg.width, refImg.height, coordinateMode, 'REF') : null;

    const rtStats = measureCropStats(rtImg, rectRt, excludeBackground, bgWhiteThreshold);
    const ptStats = measureCropStats(ptImg, rectPt, excludeBackground, bgWhiteThreshold);
    const refStats = refImg && rectRef ? measureCropStats(refImg, rectRef, excludeBackground, bgWhiteThreshold) : null;

    // Sample RGBA crops for speckle energy + inner/outer 1px RGB & R-B chroma edge comparison
    const rtCropRgba = sampleCropRgba(rtImg, rectRt, rectRt.w, rectRt.h);
    const ptCropRgba = sampleCropRgba(ptImg, rectPt, rectPt.w, rectPt.h);
    const rtSpeckle = computeCropSpeckleEnergy(rtCropRgba, rectRt.w, rectRt.h, excludeBackground, bgWhiteThreshold);
    const ptSpeckle = computeCropSpeckleEnergy(ptCropRgba, rectPt.w, rectPt.h, excludeBackground, bgWhiteThreshold);

    const useRefTarget = (edgeCompareMode === 'pt-vs-ref' || edgeCompareMode === 'rt-vs-ref' || (edgeCompareMode === 'auto' && refImg !== null)) && refImg !== null && rectRef !== null;
    const candImg = useRefTarget && edgeCompareMode !== 'rt-vs-ref' ? ptImg : rtImg;
    const candRect = useRefTarget && edgeCompareMode !== 'rt-vs-ref' ? rectPt : rectRt;
    const targImg = useRefTarget ? refImg : ptImg;
    const targRect = useRefTarget ? rectRef : rectPt;
    const edgeW = Math.max(candRect.w, targRect.w);
    const edgeH = Math.max(candRect.h, targRect.h);
    const edgeCandRgba = sampleCropRgba(candImg, candRect, edgeW, edgeH);
    const edgeTargRgba = sampleCropRgba(targImg, targRect, edgeW, edgeH);
    const edgeRes = compareInnerOuterEdges1px(edgeCandRgba, edgeTargRgba, edgeW, edgeH, {
      edgeThreshold,
      chromaEdgeThreshold,
      edgeLockThresholdPx,
    });
    sumEdgeChamferPx += edgeRes.metrics.innerOuterEdgeChamferPx;
    if (edgeRes.metrics.within2PxRatio < minWithin2PxRatio) {
      minWithin2PxRatio = edgeRes.metrics.within2PxRatio;
    }

    const flags: CropFlag[] = [];
    const emptyFg =
      rtStats.luma === null ||
      ptStats.luma === null ||
      rtStats.hfVar === null ||
      ptStats.hfVar === null;

    let rDiff: number | null = null;
    let rLumaRatio: number | null = null;
    let rRatio: number | null = null;
    let rSpeckleRatio: number | null = null;
    if (emptyFg) {
      flags.push('empty_foreground');
    } else {
      const rtPtLumaDiff = Math.abs(rtStats.luma! - ptStats.luma!);
      const rtPtLumaRatio =
        rtStats.luma! <= 1e-3 && ptStats.luma! <= 1e-3
          ? 1.0
          : rtStats.luma! / Math.max(ptStats.luma!, 1e-3);
      const rtPtHfRatio =
        rtStats.hfVar! <= hfEps && ptStats.hfVar! <= hfEps
          ? 1.0
          : rtStats.hfVar! / Math.max(ptStats.hfVar!, hfEps);
      const spRt = rtSpeckle ?? 0;
      const spPt = ptSpeckle ?? 0;
      const rtPtSpeckleRatio =
        spRt <= hfEps && spPt <= hfEps
          ? 1.0
          : spRt / Math.max(spPt, hfEps);

      if (rtPtLumaDiff > maxLumaDiff) flags.push('rt_pt_luma_drift');
      if (rtPtHfRatio > maxHfRatio) flags.push('rt_hf_aliasing_risk');
      rDiff = roundNum(rtPtLumaDiff, 4);
      rLumaRatio = roundNum(rtPtLumaRatio, 4);
      rRatio = roundNum(rtPtHfRatio, 4);
      rSpeckleRatio = roundNum(rtPtSpeckleRatio, 4);
      if (rDiff > maxObservedLumaDiff) maxObservedLumaDiff = rDiff;
      if (rRatio > maxObservedHfRatio) maxObservedHfRatio = rRatio;
      if (rSpeckleRatio > maxObservedSpeckleRatio) maxObservedSpeckleRatio = rSpeckleRatio;
    }
    if (
      (options.maxEdgeChamferPx !== undefined && edgeRes.metrics.innerOuterEdgeChamferPx > options.maxEdgeChamferPx) ||
      (options.minWithin2PxRatio !== undefined && edgeRes.metrics.within2PxRatio < options.minWithin2PxRatio)
    ) {
      flags.push('inner_outer_edge_drift');
    }
    const g3Passed = flags.length === 0;
    overlayTiles.push({
      rgba: edgeRes.overlayRgba,
      width: edgeRes.width,
      height: edgeRes.height,
      passed: g3Passed && edgeRes.metrics.within2PxRatio >= (options.minWithin2PxRatio ?? 0.9),
    });

    entries.push({
      name,
      pixelRectRt: rectRt,
      pixelRectPt: rectPt,
      pixelRectRef: rectRef,
      refLuma: refStats && refStats.luma !== null ? roundNum(refStats.luma, 3) : null,
      rtLuma: rtStats.luma !== null ? roundNum(rtStats.luma, 3) : null,
      ptLuma: ptStats.luma !== null ? roundNum(ptStats.luma, 3) : null,
      rtPtLumaDiff: rDiff,
      rtPtLumaRatio: rLumaRatio,
      rtHfVar: rtStats.hfVar !== null ? roundNum(rtStats.hfVar, 4) : null,
      ptHfVar: ptStats.hfVar !== null ? roundNum(ptStats.hfVar, 4) : null,
      refHfVar: refStats && refStats.hfVar !== null ? roundNum(refStats.hfVar, 4) : null,
      rtPtHfRatio: rRatio,
      rtSpeckleEnergy: rtSpeckle !== null ? roundNum(rtSpeckle, 4) : null,
      ptSpeckleEnergy: ptSpeckle !== null ? roundNum(ptSpeckle, 4) : null,
      rtPtSpeckleRatio: rSpeckleRatio,
      innerOuterEdgeChamferPx: edgeRes.metrics.innerOuterEdgeChamferPx,
      within2PxRatio: edgeRes.metrics.within2PxRatio,
      chromaEdgeChamferPx: edgeRes.metrics.chromaEdgeChamferPx,
      chromaWithin2PxRatio: edgeRes.metrics.chromaWithin2PxRatio,
      foregroundPixelsRt: rtStats.foregroundPixels,
      foregroundPixelsPt: ptStats.foregroundPixels,
      flags,
      status: g3Passed ? 'PASS' : 'FAIL',
      g3Passed,
    });
  }

  let contactSheetOut: string | undefined;
  let contactSheetSha256: string | undefined;
  if (options.contactSheetOut && options.contactSheetOut.trim()) {
    const tilePx = tilePxRaw;
    const cols = refImg ? 3 : 2;
    const pad = 8;
    const sheetW = cols * tilePx + (cols + 1) * pad;
    const sheetH = entries.length * tilePx + (entries.length + 1) * pad;
    const rgba = new Uint8ClampedArray(sheetW * sheetH * 4);
    // Dark neutral studio backdrop
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 28;
      rgba[i + 1] = 30;
      rgba[i + 2] = 34;
      rgba[i + 3] = 255;
    }
    entries.forEach((entry, rowIdx) => {
      const y = pad + rowIdx * (tilePx + pad);
      const border: readonly [number, number, number] = entry.g3Passed ? [46, 204, 113] : [231, 76, 60];
      let colIdx = 0;
      if (refImg && entry.pixelRectRef) {
        blitScaledCrop(refImg, entry.pixelRectRef, rgba, sheetW, pad + colIdx * (tilePx + pad), y, tilePx, [120, 140, 170]);
        colIdx++;
      }
      blitScaledCrop(rtImg, entry.pixelRectRt, rgba, sheetW, pad + colIdx * (tilePx + pad), y, tilePx, border);
      colIdx++;
      blitScaledCrop(ptImg, entry.pixelRectPt, rgba, sheetW, pad + colIdx * (tilePx + pad), y, tilePx, border);
    });
    const pngBytes = await encodePngBytes(rgba, sheetW, sheetH);
    contactSheetSha256 = sha256Hex(pngBytes);
    contactSheetOut = options.contactSheetOut.trim();
    writeAtomicBytes(contactSheetOut, pngBytes);
  }

  let edgeOverlayOut: string | undefined;
  let edgeOverlaySha256: string | undefined;
  if (options.edgeOverlayOut && options.edgeOverlayOut.trim()) {
    const writtenOverlay = await writeEdgeOverlaySheetPng(options.edgeOverlayOut.trim(), overlayTiles);
    edgeOverlayOut = writtenOverlay.path;
    edgeOverlaySha256 = writtenOverlay.sha256;
  }

  const failingRois = entries.filter((e) => !e.g3Passed).map((e) => e.name);
  const g3Passed = failingRois.length === 0;

  return {
    schema: COMPARE_CROPS_SCHEMA,
    version: COMPARE_CROPS_VERSION,
    ok: true,
    passed: g3Passed,
    excludeBackground,
    images: {
      rt: { width: rtImg.width, height: rtImg.height, format: rtImg.format },
      pt: { width: ptImg.width, height: ptImg.height, format: ptImg.format },
      ref: refImg ? { width: refImg.width, height: refImg.height, format: refImg.format } : null,
    },
    rois: entries,
    gateG3: {
      passed: g3Passed,
      totalRois: entries.length,
      passCount: entries.length - failingRois.length,
      failCount: failingRois.length,
      maxLumaDiffLimit: maxLumaDiff,
      maxHfRatioLimit: maxHfRatio,
      maxObservedLumaDiff,
      maxObservedHfRatio,
      maxObservedSpeckleRatio,
      meanInnerOuterEdgeChamferPx: roundNum(sumEdgeChamferPx / Math.max(1, entries.length), 4),
      minWithin2PxRatio: roundNum(minWithin2PxRatio, 6),
      failingRois,
    },
    ...(contactSheetOut ? { contactSheetOut, contactSheetSha256 } : {}),
    ...(edgeOverlayOut ? { edgeOverlayOut, edgeOverlaySha256 } : {}),
  };
}
