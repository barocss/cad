// Pure-TypeScript 2D image contour tracing into kernel-admissible SketchShape polylines & splines.
// Operates on raw RGBA buffers with zero DOM dependencies so it runs identically in Node tests and browsers.
import { ExtrudedProfileLimits } from '@barocss/cad';
import type { DocPlane, SketchNode } from '../doc/types';
import { canvasPixelToPlane, type CanvasTransformFields } from '../engine/canvases';
import { profileOf } from './loops';
import { splineShape } from './spline';
import type { SketchShape } from './types';

export interface TraceImageInput {
  /** Image width in pixels (`>= 1`). */
  width: number;
  /** Image height in pixels (`>= 1`). */
  height: number;
  /** Tightly packed RGBA8 pixel buffer (`length >= width * height * 4`). */
  data: Uint8Array | Uint8ClampedArray;
}

export type TraceChannelMode = 'auto' | 'luminance' | 'alpha';
export type TraceCurveMode = 'polyline' | 'spline';

export interface CanvasTraceOptions {
  /** Foreground channel selection: `'auto'` detects alpha-cutout vs dark-on-light images (default `'auto'`). */
  channel?: TraceChannelMode;
  /** Intensity threshold in `[0, 255]` (default `128`). */
  threshold?: number;
  /** Invert light/dark polarity when tracing luminance images (default `false`: dark shapes on light background). */
  invert?: boolean;
  /** Separable 3x3 smoothing passes before contour extraction (`0..3`, default `1`). */
  smoothing?: number;
  /** Douglas-Peucker simplification tolerance in pixels (`>= 0.1`, default `1.5`). */
  simplifyPx?: number;
  /** Minimum absolute contour area in square pixels to retain (default `16`). */
  minAreaPx?: number;
  /** Output representation: `'polyline'` (sharp corner polygons) or `'spline'` (smooth biarc closed splines, default `'polyline'`). */
  curveMode?: TraceCurveMode;
  /** Maximum vertices per loop (clamped <= 56 to stay safely under kernel segment limit 64; default `48`). */
  maxVerticesPerLoop?: number;
  /** Retain inner holes (cutouts) alongside outer contours (default `true`). */
  includeHoles?: boolean;
}

export interface TracedImageContour {
  /** Closed contour points in image pixel coordinates (`[0..width] x [0..height]`). */
  pointsPx: [number, number][];
  /** Signed pixel area (`> 0` outer silhouette or `< 0` hole prior to winding normalization). */
  signedAreaPx: number;
  /** `true` when this contour encloses an interior hole (odd nesting depth). */
  isHole: boolean;
}

export interface CanvasTraceResult {
  shapes: SketchShape[];
  contourCount: number;
  outerCount: number;
  holeCount: number;
  skippedLoops: number;
  channelUsed: 'luminance' | 'alpha';
}

type P2 = [number, number];

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function resolveChannel(image: TraceImageInput, mode: TraceChannelMode, threshold: number, invert: boolean): 'luminance' | 'alpha' {
  if (mode === 'luminance' || mode === 'alpha') return mode;
  if (invert) return 'luminance';
  const total = image.width * image.height;
  if (total === 0) return 'luminance';
  const step = Math.max(1, Math.floor(total / 4096));
  let transparentCount = 0;
  let opaqueCount = 0;
  let opaqueLumSum = 0;
  let sampled = 0;
  for (let i = 0; i < total; i += step) {
    const o = i * 4;
    const a = image.data[o + 3];
    sampled++;
    if (a < 32) {
      transparentCount++;
    } else {
      opaqueCount++;
      opaqueLumSum += 0.299 * image.data[o] + 0.587 * image.data[o + 1] + 0.114 * image.data[o + 2];
    }
  }
  const fracTransparent = transparentCount / Math.max(1, sampled);
  const avgOpaqueLum = opaqueCount > 0 ? opaqueLumSum / opaqueCount : 0;
  // Bright or white opaque foreground sitting over transparency cannot be separated after compositing on white; use alpha directly.
  if (fracTransparent > 0.05 && opaqueCount > 0 && avgOpaqueLum > Math.max(threshold, 175)) {
    return 'alpha';
  }
  return 'luminance';
}

function buildNormalizedField(
  image: TraceImageInput,
  channel: 'luminance' | 'alpha',
  threshold: number,
  invert: boolean,
  smoothing: number,
): Float32Array {
  const { width, height, data } = image;
  let field = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    const r = data[o];
    const g = data[o + 1];
    const b = data[o + 2];
    const a = data[o + 3];
    if (channel === 'alpha') {
      const alphaVal = invert ? 255 - a : a;
      field[i] = clamp(0.5 + (alphaVal - threshold) / 255, 0, 1);
    } else {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const w = a / 255;
      if (invert) {
        const effLum = lum * w;
        field[i] = clamp(0.5 + (effLum - threshold) / 255, 0, 1);
      } else {
        const compLum = lum * w + 255 * (1 - w);
        field[i] = clamp(0.5 + (threshold - compLum) / 255, 0, 1);
      }
    }
  }

  for (let pass = 0; pass < smoothing; pass++) {
    const tmp = new Float32Array(width * height);
    // Separable [1, 2, 1] / 4 kernel keeps edge transitions centered without shifting features.
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const xm = x > 0 ? x - 1 : x;
        const xp = x + 1 < width ? x + 1 : x;
        tmp[row + x] = (field[row + xm] + 2 * field[row + x] + field[row + xp]) * 0.25;
      }
    }
    const next = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      const ym = y > 0 ? y - 1 : y;
      const yp = y + 1 < height ? y + 1 : y;
      const r0 = ym * width;
      const r1 = y * width;
      const r2 = yp * width;
      for (let x = 0; x < width; x++) {
        next[r1 + x] = (tmp[r0 + x] + 2 * tmp[r1 + x] + tmp[r2 + x]) * 0.25;
      }
    }
    field = next;
  }
  return field;
}

function lerp05(a: number, b: number): number {
  const denom = b - a;
  if (Math.abs(denom) < 1e-9) return 0.5;
  return clamp((0.5 - a) / denom, 1e-4, 1 - 1e-4);
}

function shoelaceArea(pts: readonly P2[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum * 0.5;
}

function extractMarchingSquareLoops(field: Float32Array, width: number, height: number): P2[][] {
  const gw = width + 2;
  const gh = height + 2;
  const padded = new Float32Array(gw * gh);
  for (let y = 0; y < height; y++) {
    padded.set(field.subarray(y * width, (y + 1) * width), (y + 1) * gw + 1);
  }

  // Unique integer edge keys:
  // Horizontal edge at (gx, gy): gx in [0..gw-2], gy in [0..gh-1] -> (gy * gw + gx) * 2
  // Vertical   edge at (gx, gy): gx in [0..gw-1], gy in [0..gh-2] -> (gy * gw + gx) * 2 + 1
  const hKey = (gx: number, gy: number) => (gy * gw + gx) * 2;
  const vKey = (gx: number, gy: number) => (gy * gw + gx) * 2 + 1;

  const pointOfEdge = new Map<number, P2>();
  const nextEdge = new Map<number, number>();

  const getHPoint = (gx: number, gy: number, vLeft: number, vRight: number): number => {
    const key = hKey(gx, gy);
    if (!pointOfEdge.has(key)) {
      const t = lerp05(vLeft, vRight);
      const px = clamp(gx - 0.5 + t, 0, width);
      const py = clamp(gy - 0.5, 0, height);
      pointOfEdge.set(key, [px, py]);
    }
    return key;
  };
  const getVPoint = (gx: number, gy: number, vTop: number, vBot: number): number => {
    const key = vKey(gx, gy);
    if (!pointOfEdge.has(key)) {
      const t = lerp05(vTop, vBot);
      const px = clamp(gx - 0.5, 0, width);
      const py = clamp(gy - 0.5 + t, 0, height);
      pointOfEdge.set(key, [px, py]);
    }
    return key;
  };

  for (let gy = 0; gy < gh - 1; gy++) {
    const row0 = gy * gw;
    const row1 = (gy + 1) * gw;
    for (let gx = 0; gx < gw - 1; gx++) {
      const v0 = padded[row0 + gx];
      const v1 = padded[row0 + gx + 1];
      const v2 = padded[row1 + gx + 1];
      const v3 = padded[row1 + gx];
      const b0 = v0 >= 0.5 ? 1 : 0;
      const b1 = v1 >= 0.5 ? 1 : 0;
      const b2 = v2 >= 0.5 ? 1 : 0;
      const b3 = v3 >= 0.5 ? 1 : 0;
      const code = (b0 << 3) | (b1 << 2) | (b2 << 1) | b3;
      if (code === 0 || code === 15) continue;

      const edgeKey = (side: number): number => {
        switch (side) {
          case 0: return getHPoint(gx, gy, v0, v1);
          case 1: return getVPoint(gx + 1, gy, v1, v2);
          case 2: return getHPoint(gx, gy + 1, v3, v2);
          default: return getVPoint(gx, gy, v0, v3);
        }
      };

      if (code === 5) {
        // TL=1, TR=0, BR=1, BL=0
        const center = (v0 + v1 + v2 + v3) * 0.25;
        if (center >= 0.5) {
          nextEdge.set(edgeKey(3), edgeKey(2));
          nextEdge.set(edgeKey(1), edgeKey(0));
        } else {
          nextEdge.set(edgeKey(3), edgeKey(0));
          nextEdge.set(edgeKey(1), edgeKey(2));
        }
        continue;
      }
      if (code === 10) {
        // TL=0, TR=1, BR=0, BL=1
        const center = (v0 + v1 + v2 + v3) * 0.25;
        if (center >= 0.5) {
          nextEdge.set(edgeKey(0), edgeKey(3));
          nextEdge.set(edgeKey(2), edgeKey(1));
        } else {
          nextEdge.set(edgeKey(0), edgeKey(1));
          nextEdge.set(edgeKey(2), edgeKey(3));
        }
        continue;
      }

      // Clockwise transitions around cell keep every non-saddle case consistent:
      // incoming side has (outside -> inside), outgoing side has (inside -> outside).
      let fromSide = -1;
      let toSide = -1;
      switch (code) {
        case 8: fromSide = 3; toSide = 0; break;
        case 4: fromSide = 0; toSide = 1; break;
        case 2: fromSide = 1; toSide = 2; break;
        case 1: fromSide = 2; toSide = 3; break;
        case 12: fromSide = 3; toSide = 1; break;
        case 6: fromSide = 0; toSide = 2; break;
        case 3: fromSide = 1; toSide = 3; break;
        case 9: fromSide = 2; toSide = 0; break;
        case 7: fromSide = 0; toSide = 3; break;
        case 11: fromSide = 1; toSide = 0; break;
        case 13: fromSide = 2; toSide = 1; break;
        case 14: fromSide = 3; toSide = 2; break;
        default: break;
      }
      if (fromSide >= 0 && toSide >= 0) {
        nextEdge.set(edgeKey(fromSide), edgeKey(toSide));
      }
    }
  }

  const visited = new Set<number>();
  const loops: P2[][] = [];
  for (const start of nextEdge.keys()) {
    if (visited.has(start)) continue;
    const loop: P2[] = [];
    let cur: number | undefined = start;
    let guard = 0;
    const maxSteps = nextEdge.size + 4;
    let closed = false;
    while (cur !== undefined && guard++ <= maxSteps) {
      if (visited.has(cur)) {
        if (cur === start) closed = true;
        break;
      }
      visited.add(cur);
      const pt = pointOfEdge.get(cur);
      if (pt) loop.push(pt);
      cur = nextEdge.get(cur);
    }
    if (closed && loop.length >= 3) {
      loops.push(loop);
    }
  }
  return loops;
}

function perpDistance(pt: P2, a: P2, b: P2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-18) return Math.hypot(pt[0] - a[0], pt[1] - a[1]);
  const cross = Math.abs((pt[0] - a[0]) * dy - (pt[1] - a[1]) * dx);
  return cross / Math.sqrt(lenSq);
}

function rdpOpen(pts: readonly P2[], eps: number, out: P2[]): void {
  if (pts.length <= 2) {
    out.push(pts[0]);
    return;
  }
  const a = pts[0];
  const b = pts[pts.length - 1];
  let maxDist = -1;
  let splitIdx = -1;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = perpDistance(pts[i], a, b);
    if (d > maxDist) {
      maxDist = d;
      splitIdx = i;
    }
  }
  if (maxDist > eps && splitIdx > 0) {
    rdpOpen(pts.slice(0, splitIdx + 1), eps, out);
    rdpOpen(pts.slice(splitIdx), eps, out);
  } else {
    out.push(a);
  }
}

function dedupeAndCleanLoop(pts: readonly P2[], minDist = 1e-4): P2[] {
  const out: P2[] = [];
  for (const p of pts) {
    if (!out.length) {
      out.push(p);
    } else {
      const prev = out[out.length - 1];
      if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) >= minDist) out.push(p);
    }
  }
  while (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < minDist) out.pop();
    else break;
  }
  return out;
}

function simplifyClosedLoop(raw: readonly P2[], epsPx: number, maxVertices: number): P2[] {
  const clean = dedupeAndCleanLoop(raw, 1e-3);
  if (clean.length <= 3) return clean;

  const simplifyAt = (eps: number): P2[] => {
    // Choose farthest antipodal pair so closed DP has zero arbitrary start-vertex bias.
    let iA = 0;
    let bestD = -1;
    for (let i = 1; i < clean.length; i++) {
      const d = (clean[i][0] - clean[0][0]) ** 2 + (clean[i][1] - clean[0][1]) ** 2;
      if (d > bestD) { bestD = d; iA = i; }
    }
    let iB = (iA + Math.floor(clean.length / 2)) % clean.length;
    bestD = -1;
    for (let i = 0; i < clean.length; i++) {
      const d = (clean[i][0] - clean[iA][0]) ** 2 + (clean[i][1] - clean[iA][1]) ** 2;
      if (d > bestD) { bestD = d; iB = i; }
    }
    if (iA === iB) return clean.slice(0, 3);
    const arc1: P2[] = [];
    for (let k = iA; ; k = (k + 1) % clean.length) {
      arc1.push(clean[k]);
      if (k === iB) break;
    }
    const arc2: P2[] = [];
    for (let k = iB; ; k = (k + 1) % clean.length) {
      arc2.push(clean[k]);
      if (k === iA) break;
    }
    const out: P2[] = [];
    rdpOpen(arc1, eps, out);
    rdpOpen(arc2, eps, out);
    return dedupeAndCleanLoop(out, 1e-3);
  };

  let eps = epsPx;
  let simplified = simplifyAt(eps);
  let attempts = 0;
  while (simplified.length > maxVertices && attempts < 14) {
    eps *= 1.45;
    const candidate = simplifyAt(eps);
    if (candidate.length < 3) break;
    simplified = candidate;
    attempts++;
  }
  if (simplified.length > maxVertices) {
    // Uniform stride downsample fallback if a very complex curve still exceeds vertex budget.
    const stride = Math.ceil(simplified.length / maxVertices);
    const decimated: P2[] = [];
    for (let i = 0; i < simplified.length; i += stride) decimated.push(simplified[i]);
    if (decimated.length >= 3) simplified = decimated;
  }
  return simplified;
}

function pointInPolygon(pt: P2, poly: readonly P2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = (yi > pt[1]) !== (yj > pt[1])
      && pt[0] < ((xj - xi) * (pt[1] - yi)) / ((yj - yi) || 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** Extract closed pixel contours (and classify holes via nesting parity) from an RGBA pixel buffer. */
export function traceImageContours(image: TraceImageInput, options: CanvasTraceOptions = {}): {
  contours: TracedImageContour[];
  width: number;
  height: number;
  channelUsed: 'luminance' | 'alpha';
} {
  if (!Number.isInteger(image.width) || !Number.isInteger(image.height) || image.width < 1 || image.height < 1) {
    throw new Error('Image dimensions must be positive integers.');
  }
  if (image.data.length < image.width * image.height * 4) {
    throw new Error('Image buffer is smaller than width * height * 4 RGBA bytes.');
  }

  const threshold = clamp(typeof options.threshold === 'number' && Number.isFinite(options.threshold) ? options.threshold : 128, 0, 255);
  const invert = Boolean(options.invert);
  const smoothing = clamp(typeof options.smoothing === 'number' && Number.isFinite(options.smoothing) ? Math.round(options.smoothing) : 1, 0, 3);
  const simplifyPx = Math.max(0.1, typeof options.simplifyPx === 'number' && Number.isFinite(options.simplifyPx) ? options.simplifyPx : 1.5);
  const minAreaPx = Math.max(1, typeof options.minAreaPx === 'number' && Number.isFinite(options.minAreaPx) ? options.minAreaPx : 16);
  const maxVertices = clamp(
    typeof options.maxVerticesPerLoop === 'number' && Number.isFinite(options.maxVerticesPerLoop)
      ? Math.round(options.maxVerticesPerLoop)
      : (options.curveMode === 'spline' ? 24 : 48),
    3,
    options.curveMode === 'spline' ? 28 : 56,
  );
  const includeHoles = options.includeHoles !== false;
  const channelUsed = resolveChannel(image, options.channel ?? 'auto', threshold, invert);
  const field = buildNormalizedField(image, channelUsed, threshold, invert, smoothing);
  const rawLoops = extractMarchingSquareLoops(field, image.width, image.height);

  const retained: { pointsPx: P2[]; signedAreaPx: number }[] = [];
  for (const raw of rawLoops) {
    const rawArea = shoelaceArea(raw);
    if (Math.abs(rawArea) < minAreaPx) continue;
    const pointsPx = simplifyClosedLoop(raw, simplifyPx, maxVertices);
    if (pointsPx.length < 3) continue;
    const area = shoelaceArea(pointsPx);
    if (Math.abs(area) < minAreaPx * 0.5) continue;
    retained.push({ pointsPx, signedAreaPx: area });
  }

  // Sort largest area first so parent containment determines outer-vs-hole parity unambiguously.
  retained.sort((a, b) => Math.abs(b.signedAreaPx) - Math.abs(a.signedAreaPx));
  const contours: TracedImageContour[] = [];
  for (let i = 0; i < retained.length; i++) {
    const sample = retained[i].pointsPx[0];
    let depth = 0;
    for (let j = 0; j < retained.length; j++) {
      if (i === j || Math.abs(retained[j].signedAreaPx) <= Math.abs(retained[i].signedAreaPx)) continue;
      if (pointInPolygon(sample, retained[j].pointsPx)) depth++;
    }
    const isHole = depth % 2 === 1;
    if (!includeHoles && isHole) continue;
    contours.push({
      pointsPx: retained[i].pointsPx,
      signedAreaPx: retained[i].signedAreaPx,
      isHole,
    });
  }

  return {
    contours,
    width: image.width,
    height: image.height,
    channelUsed,
  };
}

/**
 * Vectorize a reference canvas image into kernel-validated `SketchShape[]` contours mapped into
 * the canvas plane's millimeter coordinate system (ready to append into an active sketch or convert via `profileOf()`).
 */
export function traceCanvasToSketchShapes(
  image: TraceImageInput,
  canvas: CanvasTransformFields,
  options: CanvasTraceOptions = {},
): CanvasTraceResult {
  const { contours, channelUsed } = traceImageContours(image, options);
  const curveMode: TraceCurveMode = options.curveMode ?? 'polyline';
  const minEdgeMm = Math.max(1e-3, ExtrudedProfileLimits.minimumLengthMM * 10);
  const shapes: SketchShape[] = [];
  let outerCount = 0;
  let holeCount = 0;
  let skippedLoops = 0;

  for (const contour of contours) {
    const planePts = dedupeAndCleanLoop(
      contour.pointsPx.map(([px, py]) => canvasPixelToPlane(canvas, px, py)),
      minEdgeMm,
    );
    if (planePts.length < 3) {
      skippedLoops++;
      continue;
    }

    let candidate: SketchShape | null = null;
    if (curveMode === 'spline' && planePts.length >= 4 && planePts.length <= 28) {
      const sp = splineShape({ fit: planePts, closed: true });
      if (!('error' in profileOf([sp]))) {
        candidate = sp;
      }
    }
    if (!candidate) {
      const poly: SketchShape = { kind: 'polygon', points: planePts, closed: true };
      if (!('error' in profileOf([poly]))) {
        candidate = poly;
      }
    }

    if (!candidate) {
      skippedLoops++;
      continue;
    }

    // Ensure combined shape list remains admissible (drops colliding overlapping fragments safely).
    const probe = [...shapes, candidate];
    if ('error' in profileOf(probe)) {
      skippedLoops++;
      continue;
    }

    shapes.push(candidate);
    if (contour.isHole) holeCount++;
    else outerCount++;
  }

  return {
    shapes,
    contourCount: shapes.length,
    outerCount,
    holeCount,
    skippedLoops,
    channelUsed,
  };
}

/**
 * Build a `SketchNode` on a canvas plane (`plane` or construction `planeRef`) from traced `SketchShape[]`,
 * ready to append into `StudioDoc.nodes` and extrude/revolve cleanly.
 */
export function tracedSketchNodeFromShapes(
  shapes: readonly SketchShape[],
  plane: DocPlane,
  options: { planeRef?: number } = {},
): { node: SketchNode } | { error: string } {
  const built = profileOf([...shapes]);
  if ('error' in built) return built;
  const baseNode = built.node;
  const node: SketchNode = options.planeRef !== undefined
    ? { ...baseNode, planeRef: options.planeRef }
    : { ...baseNode, plane };
  return { node };
}
