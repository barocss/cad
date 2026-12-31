import { reduceBalancedUnion } from './builderSharedHelpers.js';
import type { ModelNode } from '@barocss/cad-model/doc';
import { partBreps, type Brep } from '@barocss/cad-model/engine';
import { parseThreadDesignation, type ParsedThreadDesignation } from '@barocss/cad-model/standards/threads';
import { layoutVectorTextStrokes } from '../glyphs.js';
import type { BarocadFaceDirection } from '../types.js';
import {
  assertAllowedKvKeys, buildFacePlane, cross3, dot3, evalLengthExpr,
  parseKvArgs, parseQuotedString, parseVec2, parseVec3, revolvePlaneForAxis,
} from './parseHelpers.js';
import { extractTargetCurvedHost } from './scaleTicksBuilder.js';
import {
  buildCylindricalTextDecalIndices,
  buildPlanarArcTextStrokeIndices,
  computePlanarTextFootprint2D,
  parseTextArcAndCurvedOpts,
  registerTextDecalBody,
  rotatePlanarTextPlane,
} from './textArcDecalHelper.js';
import {
  VALID_FACE_DIRECTIONS,
  VALID_TEXT_OP_KEYS,
  VALID_THREAD_KEYS,
  type BodyRecord,
  type GeometryScopeSpec,
  type SliceEvaluatorContext,
} from './types.js';

/**
 * Resolves a standard thread spec string (ISO Metric, UNC/UNF, BSPP/BSPT, NPT)
 * using the `@barocss/cad` SSoT catalog re-exported via `@barocss/cad-model/standards/threads`.
 */
export function resolveThreadSpec(rawSpec: string, cmdName: string): ParsedThreadDesignation {
  const cleaned = rawSpec.replace(/^["']|["']$/g, '').trim();
  // Normalize prefix-ordered Unified designations (e.g. "UNC 1/4-20" -> "1/4-20 UNC").
  const normalized = cleaned.replace(/^(UNC|UNF)\s+(\S+)(.*)$/i, '$2 $1$3');
  const parsed = parseThreadDesignation(normalized);
  if (!parsed.ok) {
    throw new Error(`Invalid ${cmdName} spec "${cleaned}": ${parsed.message}`);
  }
  return parsed.spec;
}

export function parseStrictBoolOption(
  raw: string | undefined,
  keyName: string,
  cmdName: string,
): boolean | undefined {
  if (raw === undefined) return undefined;
  const cleaned = raw.replace(/^["']|["']$/g, '').trim().toLowerCase();
  if (cleaned !== 'true' && cleaned !== 'false') {
    throw new Error(`Invalid ${cmdName} ${keyName}="${raw}" (expected true | false)`);
  }
  return cleaned === 'true';
}

export interface AnalyticAabb {
  readonly min: [number, number, number];
  readonly max: [number, number, number];
  readonly isAxisAlignedBox: boolean;
  readonly prevHoles: readonly {
    readonly axis: 'x' | 'y' | 'z';
    readonly center: readonly [number, number];
    readonly outerRadius: number;
  }[];
}

function principalAxisOfUnitVec(v: readonly [number, number, number]): 0 | 1 | 2 | -1 {
  if (Math.abs(Math.abs(v[0]) - 1) <= 1e-6 && Math.abs(v[1]) <= 1e-6 && Math.abs(v[2]) <= 1e-6) return 0;
  if (Math.abs(Math.abs(v[1]) - 1) <= 1e-6 && Math.abs(v[0]) <= 1e-6 && Math.abs(v[2]) <= 1e-6) return 1;
  if (Math.abs(Math.abs(v[2]) - 1) <= 1e-6 && Math.abs(v[0]) <= 1e-6 && Math.abs(v[1]) <= 1e-6) return 2;
  return -1;
}

/**
 * Computes exact O(1) analytic world AABB for upright axis-aligned box/cylinder primitives
 * composed with translations and interior holes, avoiding unnecessary intermediate `evaluateDoc` calls (#5553, #5593).
 */
export function tryComputeAnalyticTargetBounds(
  nodes: readonly ModelNode[],
  startIdx: number,
): AnalyticAabb | null {
  let cur = startIdx;
  let tx = 0;
  let ty = 0;
  let tz = 0;
  const prevHoles: {
    readonly axis: 'x' | 'y' | 'z';
    readonly center: readonly [number, number];
    readonly outerRadius: number;
  }[] = [];
  const seen = new Set<number>();

  while (cur >= 0 && cur < nodes.length && !seen.has(cur)) {
    seen.add(cur);
    const node = nodes[cur];
    if (!node || node.suppressed) return null;
    if (node.kind === 'translate' && node.parent.side === 'solid') {
      const [dx, dy, dz] = node.offset;
      if (typeof dx !== 'number' || typeof dy !== 'number' || typeof dz !== 'number') return null;
      tx += dx;
      ty += dy;
      tz += dz;
      cur = node.parent.node;
      continue;
    }
    if (node.kind === 'hole' && node.parent.side === 'solid') {
      const c0 = node.center[0];
      const c1 = node.center[1];
      const r = node.radius;
      if (typeof c0 !== 'number' || typeof c1 !== 'number' || typeof r !== 'number') return null;
      const cbR = node.counterbore && typeof node.counterbore.diameter === 'number'
        ? node.counterbore.diameter / 2
        : 0;
      prevHoles.push({
        axis: node.axis ?? 'z',
        center:
          (node.axis ?? 'z') === 'x'
            ? [c0 + ty, c1 + tz]
            : (node.axis ?? 'z') === 'y'
              ? [c0 + tx, c1 + tz]
              : [c0 + tx, c1 + ty],
        outerRadius: Math.max(r, cbR),
      });
      cur = node.parent.node;
      continue;
    }
    if (node.kind === 'extrude' && typeof node.height === 'number' && node.height > 0 && !node.draft) {
      const sk = nodes[node.sketch];
      if (!sk || sk.kind !== 'sketch' || sk.holes?.length || sk.regions?.length) return null;
      const plane = sk.plane ?? { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
      const [nx, ny, nz] = plane.normal;
      const [xx, xy, xz] = plane.xAxis;
      const nLen = Math.hypot(nx, ny, nz);
      const xLen = Math.hypot(xx, xy, xz);
      if (
        !Number.isFinite(nLen) ||
        !Number.isFinite(xLen) ||
        Math.abs(nLen - 1) > 1e-5 ||
        Math.abs(xLen - 1) > 1e-5
      ) {
        return null;
      }
      const n: [number, number, number] = [nx / nLen, ny / nLen, nz / nLen];
      const ex: [number, number, number] = [xx / xLen, xy / xLen, xz / xLen];
      if (Math.abs(dot3(n, ex)) > 1e-5) return null;
      const nAxis = principalAxisOfUnitVec(n);
      if (nAxis < 0) return null;
      const ey = cross3(n, ex);
      const h = node.height;
      const t: readonly [number, number, number] = [tx, ty, tz];

      if (sk.profile === 'rectangle' && principalAxisOfUnitVec(ex) >= 0) {
        const [x0, y0] = sk.min;
        const [x1, y1] = sk.max;
        if (
          typeof x0 !== 'number' ||
          typeof y0 !== 'number' ||
          typeof x1 !== 'number' ||
          typeof y1 !== 'number' ||
          !Number.isFinite(x0) ||
          !Number.isFinite(y0) ||
          !Number.isFinite(x1) ||
          !Number.isFinite(y1)
        ) {
          return null;
        }
        const uMin = Math.min(x0, x1);
        const uMax = Math.max(x0, x1);
        const vMin = Math.min(y0, y1);
        const vMax = Math.max(y0, y1);
        const termMin = (c: number, lo: number, hi: number): number => (c >= 0 ? c * lo : c * hi);
        const termMax = (c: number, lo: number, hi: number): number => (c >= 0 ? c * hi : c * lo);
        const min: [number, number, number] = [0, 0, 0];
        const max: [number, number, number] = [0, 0, 0];
        for (let k = 0; k < 3; k++) {
          min[k] =
            plane.origin[k] +
            t[k] +
            termMin(ex[k], uMin, uMax) +
            termMin(ey[k], vMin, vMax) +
            termMin(n[k], 0, h);
          max[k] =
            plane.origin[k] +
            t[k] +
            termMax(ex[k], uMin, uMax) +
            termMax(ey[k], vMin, vMax) +
            termMax(n[k], 0, h);
        }
        for (const ph of prevHoles) {
          const [minU, maxU, minV, maxV] =
            ph.axis === 'x'
              ? [min[1], max[1], min[2], max[2]]
              : ph.axis === 'y'
                ? [min[0], max[0], min[2], max[2]]
                : [min[0], max[0], min[1], max[1]];
          if (
            ph.center[0] - ph.outerRadius <= minU + 1e-4 ||
            ph.center[0] + ph.outerRadius >= maxU - 1e-4 ||
            ph.center[1] - ph.outerRadius <= minV + 1e-4 ||
            ph.center[1] + ph.outerRadius >= maxV - 1e-4
          ) {
            return null;
          }
        }
        return {
          min,
          max,
          isAxisAlignedBox: true,
          prevHoles,
        };
      }

      if (sk.profile === 'circle' && prevHoles.length === 0) {
        const [cx, cy] = sk.center;
        const r = sk.radius;
        if (
          typeof cx !== 'number' ||
          typeof cy !== 'number' ||
          typeof r !== 'number' ||
          !Number.isFinite(cx) ||
          !Number.isFinite(cy) ||
          !Number.isFinite(r) ||
          r <= 0
        ) {
          return null;
        }
        const c0: readonly [number, number, number] = [
          plane.origin[0] + cx * ex[0] + cy * ey[0] + tx,
          plane.origin[1] + cx * ex[1] + cy * ey[1] + ty,
          plane.origin[2] + cx * ex[2] + cy * ey[2] + tz,
        ];
        const c1: readonly [number, number, number] = [
          c0[0] + h * n[0],
          c0[1] + h * n[1],
          c0[2] + h * n[2],
        ];
        const min: [number, number, number] = [
          nAxis === 0 ? Math.min(c0[0], c1[0]) : c0[0] - r,
          nAxis === 1 ? Math.min(c0[1], c1[1]) : c0[1] - r,
          nAxis === 2 ? Math.min(c0[2], c1[2]) : c0[2] - r,
        ];
        const max: [number, number, number] = [
          nAxis === 0 ? Math.max(c0[0], c1[0]) : c0[0] + r,
          nAxis === 1 ? Math.max(c0[1], c1[1]) : c0[1] + r,
          nAxis === 2 ? Math.max(c0[2], c1[2]) : c0[2] + r,
        ];
        return {
          min,
          max,
          isAxisAlignedBox: false,
          prevHoles,
        };
      }
      return null;
    }
    return null;
  }
  return null;
}

export function isGuaranteedSafeInteriorBoxHole(
  aabb: AnalyticAabb | null,
  axis: 'x' | 'y' | 'z',
  center: readonly [number, number],
  outerRadius: number,
  through: boolean,
  depth: number | undefined,
  cbDepth: number | undefined,
): boolean {
  if (!aabb || !aabb.isAxisAlignedBox) return false;
  const margin = 0.05;
  const [minU, maxU, minV, maxV, span] =
    axis === 'x'
      ? [aabb.min[1], aabb.max[1], aabb.min[2], aabb.max[2], aabb.max[0] - aabb.min[0]]
      : axis === 'y'
        ? [aabb.min[0], aabb.max[0], aabb.min[2], aabb.max[2], aabb.max[1] - aabb.min[1]]
        : [aabb.min[0], aabb.max[0], aabb.min[1], aabb.max[1], aabb.max[2] - aabb.min[2]];

  if (
    center[0] - outerRadius <= minU + margin ||
    center[0] + outerRadius >= maxU - margin ||
    center[1] - outerRadius <= minV + margin ||
    center[1] + outerRadius >= maxV - margin
  ) {
    return false;
  }
  if (!through && depth !== undefined) {
    if (depth <= margin || depth >= span - margin) return false;
  }
  if (cbDepth !== undefined) {
    const maxCbSpan = through ? span : (depth ?? span);
    if (cbDepth <= margin || cbDepth >= maxCbSpan - margin) return false;
  }
  for (const prev of aabb.prevHoles) {
    if (prev.axis !== axis) return false;
    const dist = Math.hypot(center[0] - prev.center[0], center[1] - prev.center[1]);
    if (dist <= outerRadius + prev.outerRadius + margin) return false;
  }
  return true;
}

/**
 * Builds an axisymmetric ISO 60°-flank trapezoidal thread profile (`sketch` + `360° revolve`)
 * composed purely of exact analytic planes, cones, and cylinders with embedded non-grazing roots (#5553, #5554).
 * When `tapered` is true (e.g. NPT/BSPT), applies a 1:16 diameter taper (1:32 on radius) along the thread axis.
 */
export function buildAnnularThreadProfilePoints(
  d: number,
  pitch: number,
  length: number,
  internal: boolean,
  extendMinMm: number,
  extendMaxMm: number,
  tapered = false,
): [number, number][] {
  const majorR = d / 2;
  const nRings = Math.max(1, Math.floor(length / pitch + 1e-6));
  const activeLen = nRings * pitch;
  const y0 = -activeLen / 2;
  const tan30 = 1 / Math.sqrt(3);
  const maxTaperShift = 0.25 * majorR;
  const rTaper = (y: number): number =>
    tapered ? Math.max(-maxTaperShift, Math.min(maxTaperShift, y / 32)) : 0;

  if (!internal) {
    const rCore = Math.max(0.2 * majorR, majorR - 0.55 * pitch);
    const rValley = majorR - 0.08 * pitch;
    const rCrest = majorR + 0.36 * pitch;
    const dr = rCrest - rValley;
    const flankDy = dr * tan30;
    const crestHalf = 0.08 * pitch;
    const inset = Math.min(0.02 * pitch, 0.02);
    const yBot = -length / 2 + inset;
    const yTop = length / 2 - inset;
    const pts: [number, number][] = [[Math.max(0.1, rCore + rTaper(yBot)), yBot], [Math.max(0.1, rValley + rTaper(yBot)), yBot]];
    for (let k = 0; k < nRings; k++) {
      const yc = y0 + (k + 0.5) * pitch;
      const zA = Math.max(yBot + 1e-4, yc - crestHalf - flankDy);
      const zB = yc - crestHalf;
      const zC = yc + crestHalf;
      const zD = Math.min(yTop - 1e-4, yc + crestHalf + flankDy);
      if (zA > pts[pts.length - 1][1] + 1e-5) pts.push([Math.max(0.1, rValley + rTaper(zA)), zA]);
      pts.push([Math.max(0.1, rCrest + rTaper(zB)), zB], [Math.max(0.1, rCrest + rTaper(zC)), zC], [Math.max(0.1, rValley + rTaper(zD)), zD]);
    }
    if (yTop > pts[pts.length - 1][1] + 1e-5) pts.push([Math.max(0.1, rValley + rTaper(yTop)), yTop]);
    pts.push([Math.max(0.1, rCore + rTaper(yTop)), yTop]);
    return pts;
  }

  const rMinor = Math.max(0.15 * majorR, majorR - 0.54 * pitch);
  const rCrest = majorR;
  const dr = rCrest - rMinor;
  const flankDy = dr * tan30;
  const crestHalf = 0.07 * pitch;
  const yBot = -length / 2 - extendMinMm;
  const yTop = length / 2 + extendMaxMm;
  const pts: [number, number][] = [[0, yBot], [Math.max(0.1, rMinor + rTaper(yBot)), yBot]];
  for (let k = 0; k < nRings; k++) {
    const yc = y0 + (k + 0.5) * pitch;
    const zA = yc - crestHalf - flankDy;
    const zB = yc - crestHalf;
    const zC = yc + crestHalf;
    const zD = yc + crestHalf + flankDy;
    if (zA > pts[pts.length - 1][1] + 1e-5) pts.push([Math.max(0.1, rMinor + rTaper(zA)), zA]);
    pts.push([Math.max(0.1, rCrest + rTaper(zB)), zB], [Math.max(0.1, rCrest + rTaper(zC)), zC], [Math.max(0.1, rMinor + rTaper(zD)), zD]);
  }
  if (yTop > pts[pts.length - 1][1] + 1e-5) pts.push([Math.max(0.1, rMinor + rTaper(yTop)), yTop]);
  pts.push([0, yTop]);
  return pts;
}

function evalRationalNurbsPoint3D(
  curve: NonNullable<Brep['edges'][number]['curve']>,
  t: number,
): [number, number, number] {
  const p = curve.degree;
  const knots = curve.knots;
  const cps = curve.controlPoints;
  const weights = curve.weights;
  const n = cps.length - 1;
  if (n < 0) return [0, 0, 0];
  if (p <= 0 || knots.length < n + p + 2) {
    const pt = cps[0];
    return [pt[0], pt[1], pt[2]];
  }
  const tMin = knots[p];
  const tMax = knots[n + 1];
  const u = Math.max(tMin, Math.min(tMax, t));
  let span = n;
  if (u < tMax) {
    let lo = p;
    let hi = n + 1;
    let mid = (lo + hi) >> 1;
    while (u < knots[mid] || u >= knots[mid + 1]) {
      if (u < knots[mid]) hi = mid;
      else lo = mid;
      mid = (lo + hi) >> 1;
      if (hi - lo <= 1) {
        mid = lo;
        break;
      }
    }
    span = Math.max(p, Math.min(n, mid));
  }
  const N = new Array<number>(p + 1).fill(0);
  const left = new Array<number>(p + 1).fill(0);
  const right = new Array<number>(p + 1).fill(0);
  N[0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = u - knots[span + 1 - j];
    right[j] = knots[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom > 1e-12 ? N[r] / denom : 0;
      N[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    N[j] = saved;
  }
  let x = 0;
  let y = 0;
  let z = 0;
  let wSum = 0;
  for (let i = 0; i <= p; i++) {
    const idx = span - p + i;
    const cp = cps[idx];
    const wi = weights ? (weights[idx] ?? 1) : 1;
    const nw = N[i] * wi;
    x += nw * cp[0];
    y += nw * cp[1];
    z += nw * cp[2];
    wSum += nw;
  }
  if (Math.abs(wSum) <= 1e-12) {
    const pt = cps[Math.min(n, Math.max(0, span))];
    return [pt[0], pt[1], pt[2]];
  }
  return [x / wSum, y / wSum, z / wSum];
}

function pointInPolygon2D(
  pu: number,
  pv: number,
  poly: readonly (readonly [number, number])[],
  edgeTol: number,
  includeBoundary: boolean,
): boolean {
  const m = poly.length;
  if (m < 3) return false;
  let inside = false;
  const tolSq = edgeTol * edgeTol;
  for (let i = 0, j = m - 1; i < m; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const dx = xi - xj;
    const dy = yi - yj;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, ((pu - xj) * dx + (pv - yj) * dy) / lenSq)) : 0;
    const px = xj + t * dx;
    const py = yj + t * dy;
    if ((pu - px) * (pu - px) + (pv - py) * (pv - py) <= tolSq) return includeBoundary;
    const intersects = (yi > pv) !== (yj > pv) && pu < ((xj - xi) * (pv - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

interface PlanarFaceLoops2D {
  readonly outer: readonly [number, number][];
  readonly inners: readonly (readonly [number, number][])[];
}

interface ExtremalPlanarFaceInfo {
  readonly hasPlanarFace: boolean;
  readonly minU: number;
  readonly maxU: number;
  readonly minV: number;
  readonly maxV: number;
  readonly faces: readonly PlanarFaceLoops2D[];
}

function findPreviousTextHostCoord(
  nodes: readonly ModelNode[],
  nodeIdx: number,
  faceRaw: BarocadFaceDirection,
): number | null {
  let cur = nodeIdx;
  const seen = new Set<number>();
  while (cur >= 0 && cur < nodes.length && !seen.has(cur)) {
    seen.add(cur);
    const node = nodes[cur];
    if (node.kind === 'union' && (node.made?.command === 'emboss' || node.made?.command === 'engrave')) {
      const coord = node.made.values.hostCoord;
      if (node.made.values.face === faceRaw && typeof coord === 'number' && Number.isFinite(coord)) {
        return coord;
      }
      cur = node.left.node;
      continue;
    }
    if (node.kind === 'difference' && (node.made?.command === 'emboss' || node.made?.command === 'engrave')) {
      const coord = node.made.values.hostCoord;
      if (node.made.values.face === faceRaw && typeof coord === 'number' && Number.isFinite(coord)) {
        return coord;
      }
      cur = node.parent.node;
      continue;
    }
    break;
  }
  return null;
}

function applyHostFaceCoordToBounds(
  bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] },
  faceRaw: BarocadFaceDirection,
  hostCoord: number,
): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [bounds.min[0], bounds.min[1], bounds.min[2]];
  const max: [number, number, number] = [bounds.max[0], bounds.max[1], bounds.max[2]];
  if (faceRaw === 'top') max[2] = hostCoord;
  else if (faceRaw === 'bottom') min[2] = hostCoord;
  else if (faceRaw === 'front') max[0] = hostCoord;
  else if (faceRaw === 'back') min[0] = hostCoord;
  else if (faceRaw === 'left') max[1] = hostCoord;
  else if (faceRaw === 'right') min[1] = hostCoord;
  return { min, max };
}

/**
 * Inspects the evaluated B-Rep for actual planar face(s) at the requested `faceRaw`
 * extremum so rounded/curved/filleted non-box hosts validate text against the true flat
 * face geometry rather than the global body AABB (#5920).
 */
function inspectExtremalPlanarFaceBounds(
  ctx: SliceEvaluatorContext,
  targetNodeIdx: number,
  bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] },
  faceRaw: BarocadFaceDirection,
): ExtremalPlanarFaceInfo | null {
  if (targetNodeIdx < 0 || targetNodeIdx >= ctx.nodes.length) return null;
  let brep: Brep | undefined;
  try {
    const { subDoc, targetKey } = ctx.buildNodeSliceDoc([targetNodeIdx]);
    const breps = partBreps(subDoc);
    brep = breps.find((b) => b.key === targetKey)?.brep ?? breps[0]?.brep;
  } catch {
    // Intentional fallback: skip planar-face B-Rep check and fall back to global body AABB text bounds validation.
    return null;
  }
  if (!brep || brep.faces.length === 0) return null;

  const facePlane = buildFacePlane(bounds, faceRaw, 0);
  const n = facePlane.normal;
  const uAxis = facePlane.xAxis;
  const vAxis = cross3(n, uAxis);
  const origin = facePlane.origin;

  const loopById = new Map(brep.loops.map((l) => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map((c) => [c.id, c]));
  const edgeById = new Map(brep.edges.map((e) => [e.id, e]));
  const vertById = new Map(brep.vertices.map((v) => [v.id, v]));

  const faces: PlanarFaceLoops2D[] = [];
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;

  const projectUV = (p: readonly [number, number, number]): [number, number] => {
    const dx = p[0] - origin[0];
    const dy = p[1] - origin[1];
    const dz = p[2] - origin[2];
    return [
      dx * uAxis[0] + dy * uAxis[1] + dz * uAxis[2],
      dx * vAxis[0] + dy * vAxis[1] + dz * vAxis[2],
    ];
  };

  const sampleLoopPoly = (loop: Brep['loops'][number]): [number, number][] => {
    const poly: [number, number][] = [];
    for (const cid of loop.coedges) {
      const ce = coedgeById.get(cid);
      if (!ce) continue;
      const edge = edgeById.get(ce.edge);
      if (!edge) continue;
      const pts3D: [number, number, number][] = [];
      if (edge.curve && edge.curve.degree >= 2 && edge.curve.controlPoints.length >= 2) {
        const deg = edge.curve.degree;
        const knots = edge.curve.knots;
        const t0 = knots[deg];
        const t1 = knots[edge.curve.controlPoints.length];
        const steps = Math.max(16, edge.curve.controlPoints.length * 4);
        for (let k = 0; k < steps; k++) {
          const frac = ce.sense === 'reversed' ? 1 - k / steps : k / steps;
          pts3D.push(evalRationalNurbsPoint3D(edge.curve, t0 + frac * (t1 - t0)));
        }
      } else {
        const vid = ce.sense === 'reversed' ? edge.vertices[1] : edge.vertices[0];
        const vp = vertById.get(vid)?.point;
        if (vp) pts3D.push([vp[0], vp[1], vp[2]]);
      }
      for (const p3 of pts3D) {
        const uv = projectUV(p3);
        if (!Number.isFinite(uv[0]) || !Number.isFinite(uv[1])) continue;
        const prev = poly[poly.length - 1];
        if (!prev || Math.hypot(uv[0] - prev[0], uv[1] - prev[1]) > 1e-5) {
          poly.push(uv);
        }
      }
    }
    return poly;
  };

  for (const face of brep.faces) {
    const a = face.analytic;
    if (!a || a.kind !== 'plane') continue;
    const aLen = Math.hypot(a.normal[0], a.normal[1], a.normal[2]) || 1;
    const fn: [number, number, number] = [a.normal[0] / aLen, a.normal[1] / aLen, a.normal[2] / aLen];
    if (dot3(fn, n) < 0.98) continue;
    const planeDist = Math.abs(
      (a.origin[0] - origin[0]) * n[0] +
      (a.origin[1] - origin[1]) * n[1] +
      (a.origin[2] - origin[2]) * n[2],
    );
    if (planeDist > 0.05) continue;

    let outer: [number, number][] | null = null;
    const inners: [number, number][][] = [];
    for (const lid of face.loops) {
      const loop = loopById.get(lid);
      if (!loop) continue;
      const poly = sampleLoopPoly(loop);
      if (poly.length < 3) continue;
      if (loop.kind === 'outer') {
        outer = poly;
        for (const uv of poly) {
          if (uv[0] < minU) minU = uv[0];
          if (uv[0] > maxU) maxU = uv[0];
          if (uv[1] < minV) minV = uv[1];
          if (uv[1] > maxV) maxV = uv[1];
        }
      } else {
        inners.push(poly);
      }
    }
    if (outer) faces.push({ outer, inners });
  }

  if (faces.length === 0 || !Number.isFinite(minU)) {
    return { hasPlanarFace: false, minU: 0, maxU: 0, minV: 0, maxV: 0, faces: [] };
  }
  return { hasPlanarFace: true, minU, maxU, minV, maxV, faces };
}

export function tryEmitThreadOrTextModifier(
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): boolean {
  const threadMatch = text.match(/^thread\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (threadMatch) {
    const [, targetId, rest] = threadMatch;
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in thread`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_THREAD_KEYS, 'thread');
    const spec = kv.spec !== undefined ? resolveThreadSpec(kv.spec, 'thread') : undefined;
    const dRaw = kv.d ?? kv.diameter;
    const d = dRaw !== undefined
      ? evalLengthExpr(dRaw, env, 'thread d')
      : spec
        ? spec.majorDiameterMM
        : evalLengthExpr('', env, 'thread d');
    const pitchRaw = kv.pitch ?? kv.p;
    const pitch = pitchRaw !== undefined
      ? evalLengthExpr(pitchRaw, env, 'thread pitch')
      : spec
        ? spec.pitchMM
        : evalLengthExpr('', env, 'thread pitch');
    const length = evalLengthExpr(kv.length ?? kv.len ?? kv.l ?? '', env, 'thread length');
    if (!Number.isFinite(d) || !Number.isFinite(pitch) || !Number.isFinite(length)) {
      throw new Error('thread requires finite d, pitch, and length');
    }
    if (d <= 0 || pitch <= 0 || length <= 0) {
      throw new Error('thread requires positive d, pitch, and length');
    }
    if (pitch >= d * 0.5) {
      throw new Error(`thread pitch (${pitch}) must be strictly less than d * 0.5 (${d * 0.5})`);
    }
    if (length < pitch) {
      throw new Error(`thread length (${length}) must be at least one full pitch (${pitch})`);
    }
    const turns = length / pitch;
    if (turns > 40) {
      throw new Error('thread length / pitch must not exceed 40 turns');
    }
    const internal = parseStrictBoolOption(kv.internal, 'internal', 'thread') ?? spec?.internalHint ?? false;
    const axisRaw = (kv.axis?.toLowerCase() ?? 'z') as 'x' | 'y' | 'z';
    if (axisRaw !== 'x' && axisRaw !== 'y' && axisRaw !== 'z') {
      throw new Error(`Invalid thread axis "${kv.axis}" (expected x | y | z)`);
    }
    const fastAabb = tryComputeAnalyticTargetBounds(ctx.nodes, target.nodeIdx);
    let b: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
    if (fastAabb) {
      b = fastAabb;
    } else {
      const slice = ctx.evaluateTargetSlice(target.nodeIdx);
      if (!slice.ok) {
        throw new Error(`Could not evaluate "${targetId}" for thread placement: ${slice.errorMessage}`);
      }
      b = slice.body.mesh.bounds;
    }
    const at: [number, number, number] = kv.at !== undefined
      ? parseVec3(kv.at, env, [0, 0, 0], 'length', 'thread at')
      : [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
    const halfX = axisRaw === 'x' ? length / 2 : d / 2;
    const halfY = axisRaw === 'y' ? length / 2 : d / 2;
    const halfZ = axisRaw === 'z' ? length / 2 : d / 2;
    const overlapsTarget =
      at[0] + halfX > b.min[0] + 1e-6 &&
      at[0] - halfX < b.max[0] - 1e-6 &&
      at[1] + halfY > b.min[1] + 1e-6 &&
      at[1] - halfY < b.max[1] - 1e-6 &&
      at[2] + halfZ > b.min[2] + 1e-6 &&
      at[2] - halfZ < b.max[2] - 1e-6;
    if (!overlapsTarget) {
      throw new Error(`thread on "${targetId}" does not intersect target body bounds`);
    }

    const axisIdx: 0 | 1 | 2 = axisRaw === 'x' ? 0 : axisRaw === 'y' ? 1 : 2;
    const extendMinMm = internal && at[axisIdx] - length / 2 <= b.min[axisIdx] + 1e-3 ? 0.05 : 0;
    const extendMaxMm = internal && at[axisIdx] + length / 2 >= b.max[axisIdx] - 1e-3 ? 0.05 : 0;
    const profilePts = buildAnnularThreadProfilePoints(d, pitch, length, internal, extendMinMm, extendMaxMm, spec?.tapered ?? false);
    const skIdx = ctx.pushNode({
      kind: 'sketch',
      profile: 'polygon',
      points: profilePts,
      plane: revolvePlaneForAxis(axisRaw),
    });
    const revIdx = ctx.pushNode({
      kind: 'revolve',
      sketch: skIdx,
      axis: 'y',
      angle: 360,
      made: {
        command: 'thread',
        values: {
          d,
          pitch,
          length,
          internal: internal ? 1 : 0,
          axis: axisRaw,
          ...(spec ? { spec: spec.designation } : {}),
          ...(spec?.tapered ? { tapered: 1 } : {}),
          ...(kv.at !== undefined ? { atX: at[0], atY: at[1], atZ: at[2] } : {}),
        },
      },
    });
    const orientedIdx = ctx.applyTransforms(revIdx, [0, 0, 0], at);
    const nextIdx = internal
      ? ctx.pushNode({
          kind: 'difference',
          parent: { node: target.nodeIdx, side: 'solid' },
          tool: { node: orientedIdx, side: 'solid' },
        })
      : ctx.pushNode({
          kind: 'union',
          left: { node: target.nodeIdx, side: 'solid' },
          right: { node: orientedIdx, side: 'solid' },
        });
    localBodies.set(targetId, { ...target, nodeIdx: nextIdx, loftMeta: undefined });
    return true;
  }

  const textOpMatch = text.match(/^(emboss|engrave)\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (textOpMatch) {
    const [, opRaw, targetId, rest] = textOpMatch;
    const op = opRaw.toLowerCase() as 'emboss' | 'engrave';
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in ${op}`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_TEXT_OP_KEYS, op);
    const label = parseQuotedString(kv.text);
    if (!label || label.trim().length === 0) {
      throw new Error(`${op} requires non-empty text="..."`);
    }
    const modeRaw = kv.mode !== undefined
      ? (parseQuotedString(kv.mode) ?? kv.mode).trim().toLowerCase()
      : 'solid';
    if (modeRaw !== 'solid' && modeRaw !== 'decal') {
      throw new Error(`Invalid ${op} mode "${kv.mode}" (expected solid | decal)`);
    }
    if (modeRaw !== 'decal' && (kv.color !== undefined || kv.material !== undefined)) {
      throw new Error(`${op} color/material requires mode=decal`);
    }
    const depthRaw = kv.depth ?? kv.d;
    const depth = depthRaw !== undefined
      ? evalLengthExpr(depthRaw, env, `${op} depth`)
      : modeRaw === 'decal'
        ? 0.12
        : evalLengthExpr('', env, `${op} depth`);
    if (!Number.isFinite(depth) || depth <= 0) {
      throw new Error(`${op} requires positive finite depth`);
    }
    const size = kv.size !== undefined ? evalLengthExpr(kv.size, env, `${op} size`) : 6;
    if (!Number.isFinite(size) || size <= 0) {
      throw new Error(`${op} requires positive finite size`);
    }
    const faceRaw = (kv.face ? kv.face.replace(/^["']|["']$/g, '').trim().toLowerCase() : 'top') as BarocadFaceDirection | 'curved';
    if (faceRaw !== 'curved' && !VALID_FACE_DIRECTIONS.has(faceRaw)) {
      throw new Error(`Invalid ${op} face "${kv.face}" (expected top | bottom | front | back | left | right | curved)`);
    }
    const extraOpts = parseTextArcAndCurvedOpts(op, kv, env, faceRaw, modeRaw);
    let offset2D: [number, number] = [0, 0];
    if (kv.at !== undefined) {
      try {
        offset2D = parseVec2(kv.at, env, 'length', `${op} at`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/Expected 2 components|Expected \[u,v\]/i.test(msg)) {
          throw new Error(
            `${op} at=${kv.at} expects face-local 2D [u, v] offset from the "${faceRaw}" face center, not 3D [x, y, z] (front/back=+X/-X uses u=Y,v=Z; left/right=+Y/-Y uses u=X,v=Z; top/bottom=+Z/-Z uses u=X,v=Y)`,
          );
        }
        throw err;
      }
    }
    if (faceRaw === 'curved') {
      const host = extractTargetCurvedHost(ctx, target.nodeIdx, targetId, 'curved', extraOpts.axis, 'auto', op);
      const extHeight = op === 'engrave' ? Math.min(depth, 0.05) : depth;
      const strokeIndices = buildCylindricalTextDecalIndices(ctx, host, label, size, offset2D, extraOpts.arcStartDeg, extHeight);
      if (strokeIndices.length === 0) throw new Error(`${op} text "${label}" produced no drawable strokes`);
      registerTextDecalBody({
        op, targetId, target, combinedNodeIdx: reduceBalancedUnion(ctx, strokeIndices),
        label, depth, size, face: 'curved', offset2D, opts: extraOpts, kv, scope, ctx, localBodies,
      });
      return true;
    }
    const hasPlanarRot = Math.abs(extraOpts.rotDeg) > 1e-6;
    const strokes = extraOpts.arcR === undefined
      ? layoutVectorTextStrokes(label, size, hasPlanarRot ? [0, 0] : offset2D)
      : [];
    if (extraOpts.arcR === undefined && strokes.length === 0) {
      throw new Error(`${op} text "${label}" produced no drawable strokes`);
    }
    const fastAabb = tryComputeAnalyticTargetBounds(ctx.nodes, target.nodeIdx);
    let rawBounds: { readonly min: [number, number, number]; readonly max: [number, number, number] };
    if (fastAabb) {
      rawBounds = { min: fastAabb.min, max: fastAabb.max };
    } else {
      const slice = ctx.evaluateTargetSlice(target.nodeIdx);
      if (!slice.ok) {
        throw new Error(`Could not evaluate "${targetId}" for ${op} face placement: ${slice.errorMessage}`);
      }
      rawBounds = slice.body.mesh.bounds;
    }
    const prevHostCoord = findPreviousTextHostCoord(ctx.nodes, target.nodeIdx, faceRaw);
    const bounds = prevHostCoord !== null
      ? applyHostFaceCoordToBounds(rawBounds, faceRaw, prevHostCoord)
      : rawBounds;
    const faceW =
      faceRaw === 'front' || faceRaw === 'back'
        ? bounds.max[1] - bounds.min[1]
        : bounds.max[0] - bounds.min[0];
    const faceH =
      faceRaw === 'top' || faceRaw === 'bottom'
        ? bounds.max[1] - bounds.min[1]
        : bounds.max[2] - bounds.min[2];
    const fp = extraOpts.arcR === undefined
      ? computePlanarTextFootprint2D(strokes, offset2D, extraOpts.rotDeg)
      : { minU: 0, maxU: 0, minV: 0, maxV: 0, samplePts: [] as readonly (readonly [number, number])[] };
    const { minU, maxU, minV, maxV } = fp;
    const textW = Math.max(0, maxU - minU);
    const textH = Math.max(0, maxV - minV);
    const halfFaceW = faceW * 0.5;
    const halfFaceH = faceH * 0.5;
    const planarInfo = !fastAabb?.isAxisAlignedBox || fastAabb.prevHoles.length > 0
      ? inspectExtremalPlanarFaceBounds(ctx, target.nodeIdx, bounds, faceRaw)
      : null;

    if (planarInfo && !planarInfo.hasPlanarFace) {
      ctx.warnings.push(
        `${op} text "${label}" on "${targetId}" ${faceRaw} face targets a non-planar surface (no flat "${faceRaw}" face at body extremum); planar text may float off the curved surface — target a flat face (e.g. top/bottom) or use surface_emboss face=outer projection=wrap with a text sketch`,
      );
    } else if (extraOpts.arcR === undefined) {
      const fMinU = planarInfo ? planarInfo.minU : -halfFaceW;
      const fMaxU = planarInfo ? planarInfo.maxU : halfFaceW;
      const fMinV = planarInfo ? planarInfo.minV : -halfFaceH;
      const fMaxV = planarInfo ? planarInfo.maxV : halfFaceH;
      const effFaceW = Math.max(0, fMaxU - fMinU);
      const effFaceH = Math.max(0, fMaxV - fMinV);
      const outOfFaceBox =
        minU < fMinU - 1e-3 ||
        maxU > fMaxU + 1e-3 ||
        minV < fMinV - 1e-3 ||
        maxV > fMaxV + 1e-3;
      let outsidePlanarLoop = false;
      if (!outOfFaceBox && planarInfo && planarInfo.faces.length > 0) {
        outsidePlanarLoop = fp.samplePts.some(
          ([pu, pv]) => !planarInfo.faces.some(
            (f) => pointInPolygon2D(pu, pv, f.outer, 0.06, true) &&
              !f.inners.some((hole) => pointInPolygon2D(pu, pv, hole, 0.06, false)),
          ),
        );
      }
      if (outOfFaceBox || outsidePlanarLoop) {
        const scaleW = textW > 1e-6 ? (effFaceW * 0.9) / textW : 1;
        const scaleH = textH > 1e-6 ? (effFaceH * 0.9) / textH : 1;
        const rawSuggested = Math.floor(size * Math.min(scaleW, scaleH) * 10) / 10;
        const suggestedSize = Math.max(0.1, rawSuggested);
        const canReduceSize = rawSuggested > 0 && suggestedSize < size - 1e-6;
        const isPlanarTrimmed =
          planarInfo !== null && (Math.abs(effFaceW - faceW) > 0.05 || Math.abs(effFaceH - faceH) > 0.05);
        const faceDesc = isPlanarTrimmed
          ? `${faceRaw} planar face (${effFaceW.toFixed(1)}×${effFaceH.toFixed(1)} mm, u∈[${fMinU.toFixed(1)}, ${fMaxU.toFixed(1)}], v∈[${fMinV.toFixed(1)}, ${fMaxV.toFixed(1)}])`
          : `${faceRaw} face (${effFaceW.toFixed(1)}×${effFaceH.toFixed(1)} mm)`;
        if (textW > effFaceW + 1e-3 || textH > effFaceH + 1e-3) {
          const sizeHint = canReduceSize ? `reduce size<=${suggestedSize.toFixed(1)} or ` : '';
          ctx.warnings.push(
            `${op} text "${label}" (${textW.toFixed(1)}×${textH.toFixed(1)} mm at size=${size}) overflows "${targetId}" ${faceDesc}; ${sizeHint}choose a wider face (front/back=+X/-X, left/right=+Y/-Y, top/bottom=+Z/-Z)`,
          );
        } else {
          const sizeHint = canReduceSize ? ` or reduce size<=${suggestedSize.toFixed(1)}` : '';
          const boundsDesc = outsidePlanarLoop
            ? (isPlanarTrimmed
                ? `planar face boundary (corner fillet / cutout; face AABB u∈[${fMinU.toFixed(1)}, ${fMaxU.toFixed(1)}], v∈[${fMinV.toFixed(1)}, ${fMaxV.toFixed(1)}])`
                : `planar face boundary (corner fillet / cutout)`)
            : isPlanarTrimmed
              ? `planar face bounds (u∈[${fMinU.toFixed(1)}, ${fMaxU.toFixed(1)}], v∈[${fMinV.toFixed(1)}, ${fMaxV.toFixed(1)}])`
              : `face bounds (±${(effFaceW * 0.5).toFixed(1)}×±${(effFaceH * 0.5).toFixed(1)} mm)`;
          const shiftHint = outsidePlanarLoop
            ? 'shift at=[u,v] away from the cutout/hole onto the solid face region'
            : 'shift at=[u,v] toward face center';
          ctx.warnings.push(
            `${op} text "${label}" at=[${offset2D[0]}, ${offset2D[1]}] (${textW.toFixed(1)}×${textH.toFixed(1)} mm) extends past "${targetId}" ${faceRaw} ${boundsDesc}; ${shiftHint}${sizeHint}`,
          );
        }
      }
    }
    const normalAxisIdx: 0 | 1 | 2 =
      faceRaw === 'front' || faceRaw === 'back' ? 0 : faceRaw === 'left' || faceRaw === 'right' ? 1 : 2;
    const faceSpan = Math.max(1e-6, bounds.max[normalAxisIdx] - bounds.min[normalAxisIdx]);
    const isDecal = modeRaw === 'decal';
    if (op === 'engrave' && !isDecal && depth >= faceSpan - 1e-6) {
      throw new Error(
        `engrave depth (${depth} mm) must be strictly less than body thickness along ${faceRaw} (${faceSpan.toFixed(2)} mm) to avoid through-cut`,
      );
    }
    const baseMargin = Math.min(0.2, Math.max(0.05, depth * 0.5));
    const margin = op === 'emboss' ? Math.min(baseMargin, faceSpan * 0.45) : baseMargin;
    const basePlane = isDecal
      ? buildFacePlane(bounds, faceRaw, 0.02)
      : op === 'emboss'
        ? buildFacePlane(bounds, faceRaw, -margin)
        : buildFacePlane(bounds, faceRaw, -depth);
    const plane = hasPlanarRot ? rotatePlanarTextPlane(basePlane, offset2D, extraOpts.rotDeg) : basePlane;
    const extHeight = isDecal ? (op === 'engrave' ? Math.min(depth, 0.05) : depth) : depth + margin;

    const strokeBodyIndices = extraOpts.arcR !== undefined
      ? buildPlanarArcTextStrokeIndices(ctx, plane, hasPlanarRot ? [0, 0] : offset2D, label, size, extraOpts.arcR, extraOpts.arcStartDeg, extraOpts.clockwise, extHeight)
      : (() => {
          const indices: number[] = [];
          for (const stroke of strokes) {
            const skNode: Extract<ModelNode, { kind: 'sketch' }> =
              stroke.kind === 'rect'
                ? { kind: 'sketch', profile: 'rectangle', min: [stroke.min[0], stroke.min[1]], max: [stroke.max[0], stroke.max[1]], plane }
                : stroke.holes && stroke.holes.length > 0
                  ? {
                      kind: 'sketch',
                      profile: 'loop',
                      segments: stroke.points.map((p) => ({ kind: 'line' as const, start: [p[0], p[1]] as [number, number] })),
                      holes: stroke.holes.map((h) => h.map((p) => ({ kind: 'line' as const, start: [p[0], p[1]] as [number, number] }))),
                      plane,
                    }
                  : { kind: 'sketch', profile: 'polygon', points: stroke.points.map((p) => [p[0], p[1]] as [number, number]), plane };
            indices.push(ctx.pushNode({ kind: 'extrude', sketch: ctx.pushNode(skNode), height: extHeight }));
          }
          return indices;
        })();
    if (strokeBodyIndices.length === 0) throw new Error(`${op} text "${label}" produced no drawable strokes`);
    const combinedStrokeToolIdx = reduceBalancedUnion(ctx, strokeBodyIndices);
    if (isDecal) {
      registerTextDecalBody({
        op, targetId, target, combinedNodeIdx: combinedStrokeToolIdx,
        label, depth, size, face: faceRaw, offset2D, opts: extraOpts, kv, scope, ctx, localBodies,
      });
      return true;
    }
    const isMaxFace = faceRaw === 'top' || faceRaw === 'front' || faceRaw === 'left';
    const hostCoord = isMaxFace ? bounds.max[normalAxisIdx] : bounds.min[normalAxisIdx];
    const made = { command: op, values: { face: faceRaw, hostCoord } };
    const nextIdx = op === 'emboss'
      ? ctx.pushNode({
          kind: 'union',
          left: { node: target.nodeIdx, side: 'solid' },
          right: { node: combinedStrokeToolIdx, side: 'solid' },
          made,
        })
      : ctx.pushNode({
          kind: 'difference',
          parent: { node: target.nodeIdx, side: 'solid' },
          tool: { node: combinedStrokeToolIdx, side: 'solid' },
          made,
        });
    localBodies.set(targetId, { ...target, nodeIdx: nextIdx, loftMeta: undefined });
    return true;
  }

  return false;
}
