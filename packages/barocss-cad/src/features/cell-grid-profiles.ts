import { KernelError } from '../core/barocss-error.js';
import type { Brep } from '../brep/brep-core.js';
import { segStart } from '../brep/curved-arrangement.js';
import type { ProfileSegmentInput } from '../brep/profile-loop-core.js';
import { makeBuiltinCellSegments, type LineOrArcSeg2, type NormalizedCellProfile2D } from './cell-grid-custom.js';
import { clamp } from '../core/vec3.js';

type CellGridRefusal =
  | 'CELL_GRID_BOUNDS'
  | 'CELL_GRID_CELL_LIMIT'
  | 'CELL_GRID_FACES'
  | 'CELL_GRID_GEOMETRY'
  | 'CELL_GRID_INPUT'
  | 'CELL_GRID_PARAMETER'
  | 'CELL_GRID_UNSUPPORTED_FACE';

export const CELL_GRID_ERROR_CODES = Object.freeze([
  'CELL_GRID_BOUNDS',
  'CELL_GRID_CELL_LIMIT',
  'CELL_GRID_FACES',
  'CELL_GRID_GEOMETRY',
  'CELL_GRID_INPUT',
  'CELL_GRID_PARAMETER',
  'CELL_GRID_UNSUPPORTED_FACE',
] as const);

export type CellGridErrorCode = CellGridRefusal;

export class CellGridError extends KernelError {
  readonly code: CellGridErrorCode;
  constructor(code: CellGridErrorCode, detail: string) {
    super(`[${code}] ${detail}`);
    this.name = 'CellGridError';
    this.code = code;
  }
}

export type CellGridMode = 'raised' | 'cut';
export type CellGridShape = 'diamond' | 'hex' | 'square' | 'circle' | 'sketch';
export type CellGridClipMode = 'whole' | 'free';

export interface CellGridBoundaryRegion {
  /** Closed 2D boundary rings in face-local coordinates [outer, ...holes]. */
  readonly sketchRings?: readonly (readonly [number, number][])[];
  /** Optional exact Line+Arc boundary rings in face-local coordinates [outer CCW, ...holes CW] (#3861). */
  readonly sketchCurveRings?: readonly (readonly LineOrArcSeg2[])[];
  /** Explicit parametric 2D boundary shape when no sketch is given. */
  readonly kind?: 'rectangle' | 'circle';
  readonly center?: readonly [number, number];
  readonly width?: number;
  readonly height?: number;
}

export interface CellGridInput {
  readonly mode: CellGridMode;
  readonly cellShape: CellGridShape;
  /** Custom closed 2D cell profile (lines & circular arcs, no holes) when `cellShape === 'sketch'` (#3861). */
  readonly cellProfile?: readonly ProfileSegmentInput[];
  /** Optional sketch name used in structured diagnostics when `cellProfile` is invalid (#3861). */
  readonly cellSketchName?: string;
  readonly pitch?: number;
  /** Center-to-center spacing along lattice X/U axis (mm, overrides `pitch` along X; #3861). */
  readonly pitchX?: number;
  /** Center-to-center spacing along lattice Y/V axis (mm, overrides `pitch` along Y; #3861). */
  readonly pitchY?: number;
  readonly cellSize?: number;
  readonly wallWidth?: number;
  readonly ribWidth?: number;
  /** Minimum web/wall thickness between adjacent cells (mm, alias of `wallWidth`; #3861). */
  readonly web?: number;
  /** Row shift ratio in `[0, 1]` applied along lattice X on odd rows (`0.5` = brick/hex stagger; #3861). */
  readonly stagger?: number;
  /** Individual cell rotation in degrees relative to the lattice axes (#3861). */
  readonly cellAngle?: number;
  /** Alternating mirror: when true, cells where `(row + col)` is odd are mirrored across local Y (#3861). */
  readonly flip?: boolean;
  /** Prototype origin `[x, y]` in cell sketch coordinates (defaults to exact profile centroid; #3861). */
  readonly cellOrigin?: readonly [number, number];
  /** Boundary clipping mode: `'whole'` (default, intact cells only) or `'free'` (trim cells at boundary; #3861). */
  readonly clip?: CellGridClipMode;
  /** Minimum clipped cell area fraction (`[0, 1)`, default `0.05`) used to discard micro-slivers in `clip: 'free'` (#3861). */
  readonly minClippedAreaRatio?: number;
  readonly depth?: number;
  readonly through?: boolean;
  readonly draft?: number;
  readonly margin?: number;
  readonly angle?: number;
  readonly boundary?: CellGridBoundaryRegion;
  readonly maxCells?: number;
}

export interface CellGridReport {
  readonly surfaceKind: 'plane' | 'cylinder' | 'curved';
  readonly mode: CellGridMode;
  readonly cellShape: CellGridShape;
  readonly cellCount: number;
  readonly pitchMM: number;
  readonly cellSizeMM: number;
  readonly wallWidthMM: number;
  readonly depthMM: number;
  readonly through: boolean;
  readonly draftDeg: number;
  readonly marginMM: number;
  readonly angleDeg: number;
  readonly throughThicknessMM: number | null;
  readonly addedFaceCount: number;
  readonly pitchXMM?: number;
  readonly pitchYMM?: number;
  readonly stagger?: number;
  readonly cellAngleDeg?: number;
  readonly flip?: boolean;
  readonly clip?: CellGridClipMode;
  readonly clippedCellCount?: number;
  readonly minWebClearanceMM?: number;
}

export interface CellGridResult {
  readonly brep: Brep;
  readonly report: CellGridReport;
}

export const CELL_GRID_DEFAULT_MAX_CELLS = 1000;
export const MIN_CELL_SIZE_MM = 0.05;
export const MIN_WALL_WIDTH_MM = 0.02;
export const MIN_DEPTH_MM = 0.01;
export const MIN_CORE_RADIUS_MM = 0.02;
export const BASE_SAFETY_INSET_MM = 0.02;
const SQRT2 = Math.SQRT2;
const SQRT3 = Math.sqrt(3);
const INV_SQRT3 = 1 / SQRT3;
export const TWO_PI = 2 * Math.PI;

export type XY = readonly [number, number];

export interface ResolvedCellGridConfig {
  readonly mode: CellGridMode;
  readonly cellShape: CellGridShape;
  readonly pitch: number;
  readonly pitchX: number | undefined;
  readonly pitchY: number | undefined;
  readonly cellSize: number;
  readonly wallWidth: number;
  readonly depth: number;
  readonly through: boolean;
  readonly draftDeg: number;
  readonly taperInset: number;
  readonly margin: number;
  readonly angleDeg: number;
  readonly stagger: number;
  readonly cellAngleDeg: number;
  readonly flip: boolean;
  readonly clip: CellGridClipMode;
  readonly minClippedAreaRatio: number;
  readonly customProfile: NormalizedCellProfile2D | null;
  readonly minWebClearanceMM: number | null;
  readonly maxCells: number;
}

export function failCellGrid(code: CellGridErrorCode, detail: string): never {
  throw new CellGridError(code, detail);
}

export function finiteNumber(value: unknown, label: string, code: CellGridErrorCode = 'CELL_GRID_PARAMETER'): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    failCellGrid(code, `${label} must be a finite number`);
  }
  return value;
}

// ----------------------------------------------------------------------------------------------------
// 2D Polygon, Region Containment, Spatial Grid, and Cell Pattern Lattice
// ----------------------------------------------------------------------------------------------------

interface Seg2 {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly dx: number;
  readonly dy: number;
  readonly len2: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export interface BoundaryChecker2D {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  containsCircle(cx: number, cy: number, radius: number, clearance: number): boolean;
  containsPolygon(poly: readonly XY[], clearance: number): boolean;
}

export function ringSignedArea2D(ring: readonly XY[]): number {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * area;
}

function dedupeRing2D(raw: readonly XY[], eps = 1e-7): XY[] {
  const out: XY[] = [];
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    if (out.length === 0) {
      out.push([p[0], p[1]]);
    } else {
      const prev = out[out.length - 1];
      if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) > eps) {
        out.push([p[0], p[1]]);
      }
    }
  }
  while (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= eps) {
      out.pop();
    } else {
      break;
    }
  }
  return out;
}

export function orientRing2D(ring: readonly XY[], ccw: boolean): XY[] {
  const clean = dedupeRing2D(ring);
  if (clean.length < 3) return [];
  const area = ringSignedArea2D(clean);
  if (Math.abs(area) <= 1e-9) return [];
  const isCcw = area > 0;
  return isCcw === ccw ? clean : clean.slice().reverse();
}

function pointInRing2D(x: number, y: number, ring: readonly XY[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const intersect = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distSqPtToSeg(px: number, py: number, ax: number, ay: number, dx: number, dy: number, len2: number): number {
  const t = len2 <= 1e-24 ? 0 : clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1);
  const ex = px - (ax + t * dx), ey = py - (ay + t * dy);
  return ex * ex + ey * ey;
}

function segsIntersectOrClose2D(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number,
  clearanceSq: number,
): boolean {
  const o1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const o2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  const o3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const o4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
    return true;
  }
  const abDx = bx - ax, abDy = by - ay, abLen2 = abDx * abDx + abDy * abDy;
  const cdDx = dx - cx, cdDy = dy - cy, cdLen2 = cdDx * cdDx + cdDy * cdDy;
  return distSqPtToSeg(cx, cy, ax, ay, abDx, abDy, abLen2) < clearanceSq
    || distSqPtToSeg(dx, dy, ax, ay, abDx, abDy, abLen2) < clearanceSq
    || distSqPtToSeg(ax, ay, cx, cy, cdDx, cdDy, cdLen2) < clearanceSq
    || distSqPtToSeg(bx, by, cx, cy, cdDx, cdDy, cdLen2) < clearanceSq;
}

export interface BoundaryLoopConstraint {
  readonly outer: readonly XY[];
  readonly holes: readonly (readonly XY[])[];
  /** For each ring point: true if it belongs to a periodic seam edge where full margin is not enforced. */
  readonly outerSegMinClearance?: readonly number[];
}

export function buildBoundaryChecker2D(
  constraints: readonly BoundaryLoopConstraint[],
  defaultClearance: number,
  extraMaxClearance: number,
): BoundaryChecker2D {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const allSegs: { seg: Seg2; clearance: number }[] = [];

  for (const c of constraints) {
    const outerMinX = c.outer.reduce((m, p) => Math.min(m, p[0]), Infinity);
    const outerMaxX = c.outer.reduce((m, p) => Math.max(m, p[0]), -Infinity);
    const outerMinY = c.outer.reduce((m, p) => Math.min(m, p[1]), Infinity);
    const outerMaxY = c.outer.reduce((m, p) => Math.max(m, p[1]), -Infinity);
    if (constraints.length === 1) {
      minX = outerMinX; maxX = outerMaxX; minY = outerMinY; maxY = outerMaxY;
    } else {
      minX = minX === Infinity ? outerMinX : Math.max(minX, outerMinX);
      maxX = maxX === -Infinity ? outerMaxX : Math.min(maxX, outerMaxX);
      minY = minY === Infinity ? outerMinY : Math.max(minY, outerMinY);
      maxY = maxY === -Infinity ? outerMaxY : Math.min(maxY, outerMaxY);
    }

    const pushRingSegs = (ring: readonly XY[], segClearances?: readonly number[]) => {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const clr = segClearances ? segClearances[i] : defaultClearance;
        allSegs.push({
          seg: {
            ax: a[0], ay: a[1], bx: b[0], by: b[1],
            dx, dy, len2: dx * dx + dy * dy,
            minX: Math.min(a[0], b[0]), maxX: Math.max(a[0], b[0]),
            minY: Math.min(a[1], b[1]), maxY: Math.max(a[1], b[1]),
          },
          clearance: clr,
        });
      }
    };

    pushRingSegs(c.outer, c.outerSegMinClearance);
    for (const hole of c.holes) pushRingSegs(hole);
  }

  const containsPointInAll = (x: number, y: number): boolean => {
    for (const c of constraints) {
      if (!pointInRing2D(x, y, c.outer)) return false;
      for (const hole of c.holes) {
        if (pointInRing2D(x, y, hole)) return false;
      }
    }
    return true;
  };

  // Spatial bucket index over boundary segments for fast O(1) per-cell proximity lookup across 1000+ cells.
  const spanX = Math.max(1e-3, maxX - minX);
  const spanY = Math.max(1e-3, maxY - minY);
  const gridN = clamp(Math.ceil(Math.sqrt(allSegs.length)), 8, 64);
  const cellW = spanX / gridN;
  const cellH = spanY / gridN;
  const pad = defaultClearance + extraMaxClearance;
  const buckets = new Array<number[]>(gridN * gridN);

  const clampIx = (v: number) => clamp(v, 0, gridN - 1);
  for (let si = 0; si < allSegs.length; si++) {
    const s = allSegs[si].seg;
    const x0 = clampIx(Math.floor((s.minX - pad - minX) / cellW));
    const x1 = clampIx(Math.floor((s.maxX + pad - minX) / cellW));
    const y0 = clampIx(Math.floor((s.minY - pad - minY) / cellH));
    const y1 = clampIx(Math.floor((s.maxY + pad - minY) / cellH));
    for (let gy = y0; gy <= y1; gy++) {
      for (let gx = x0; gx <= x1; gx++) {
        const idx = gy * gridN + gx;
        let list = buckets[idx];
        if (!list) {
          list = [];
          buckets[idx] = list;
        }
        list.push(si);
      }
    }
  }

  const segStamp = new Int32Array(allSegs.length);
  let stampSeq = 0;

  const queryNearby = (qMinX: number, qMaxX: number, qMinY: number, qMaxY: number): number[] => {
    const x0 = clampIx(Math.floor((qMinX - minX) / cellW));
    const x1 = clampIx(Math.floor((qMaxX - minX) / cellW));
    const y0 = clampIx(Math.floor((qMinY - minY) / cellH));
    const y1 = clampIx(Math.floor((qMaxY - minY) / cellH));
    stampSeq++;
    const hit: number[] = [];
    for (let gy = y0; gy <= y1; gy++) {
      for (let gx = x0; gx <= x1; gx++) {
        const list = buckets[gy * gridN + gx];
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const si = list[k];
          if (segStamp[si] === stampSeq) continue;
          segStamp[si] = stampSeq;
          hit.push(si);
        }
      }
    }
    return hit;
  };

  return {
    minX,
    maxX,
    minY,
    maxY,
    containsCircle(cx: number, cy: number, radius: number, clearanceOverride: number): boolean {
      if (!containsPointInAll(cx, cy)) return false;
      const nearby = queryNearby(cx - radius - clearanceOverride, cx + radius + clearanceOverride, cy - radius - clearanceOverride, cy + radius + clearanceOverride);
      for (let i = 0; i < nearby.length; i++) {
        const item = allSegs[nearby[i]];
        const req = radius + (clearanceOverride >= 0 ? Math.min(clearanceOverride, item.clearance) : item.clearance);
        const s = item.seg;
        if (distSqPtToSeg(cx, cy, s.ax, s.ay, s.dx, s.dy, s.len2) < req * req) return false;
      }
      return true;
    },
    containsPolygon(poly: readonly XY[], clearanceOverride: number): boolean {
      let pMinX = Infinity, pMaxX = -Infinity, pMinY = Infinity, pMaxY = -Infinity;
      let cx = 0, cy = 0;
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i];
        cx += p[0]; cy += p[1];
        if (!containsPointInAll(p[0], p[1])) return false;
        if (p[0] < pMinX) pMinX = p[0]; if (p[0] > pMaxX) pMaxX = p[0];
        if (p[1] < pMinY) pMinY = p[1]; if (p[1] > pMaxY) pMaxY = p[1];
      }
      cx /= poly.length; cy /= poly.length;
      if (!containsPointInAll(cx, cy)) return false;

      const nearby = queryNearby(pMinX - clearanceOverride, pMaxX + clearanceOverride, pMinY - clearanceOverride, pMaxY + clearanceOverride);
      for (let i = 0; i < nearby.length; i++) {
        const item = allSegs[nearby[i]];
        const s = item.seg;
        const req = clearanceOverride >= 0 ? Math.min(clearanceOverride, item.clearance) : item.clearance;
        if (s.maxX < pMinX - req || s.minX > pMaxX + req || s.maxY < pMinY - req || s.minY > pMaxY + req) continue;
        const reqSq = req * req;
        for (let k = 0; k < poly.length; k++) {
          const a = poly[k];
          const b = poly[(k + 1) % poly.length];
          if (segsIntersectOrClose2D(a[0], a[1], b[0], b[1], s.ax, s.ay, s.bx, s.by, reqSq)) {
            return false;
          }
        }
      }
      return true;
    },
  };
}

export function makeShapePolygon2D(shape: Exclude<CellGridShape, 'sketch'>, halfWidth: number, cx: number, cy: number, cosA: number, sinA: number): XY[] {
  if (shape === 'circle') return [];
  return makeBuiltinCellSegments(shape, halfWidth).map(s => {
    const p = segStart(s);
    return [cx + cosA * p[0] - sinA * p[1], cy + sinA * p[0] + cosA * p[1]];
  });
}

export interface PlacedCell2D {
  readonly center: XY;
  readonly baseRadius: number;
  readonly capRadius: number;
  /** CCW polygon in local 2D face frame (empty for 'circle' or mixed Line+Arc loops). */
  readonly basePoly: readonly XY[];
  readonly capPoly: readonly XY[];
  /** Exact CCW Line+Arc loop in local 2D face frame (set for 'sketch', `clip: 'free'`, or extended lattice modes). */
  readonly baseSegs?: readonly LineOrArcSeg2[];
  readonly capSegs?: readonly LineOrArcSeg2[];
  /** True when this cell was trimmed against a boundary under `clip: 'free'`. */
  readonly clipped?: boolean;
  /** Approximate circumradius in local 2D frame (for fast bounds). */
  readonly maxRadius: number;
}

export function usesExtendedCellGridPath(cfg: ResolvedCellGridConfig): boolean {
  return (
    cfg.cellShape === 'sketch'
    || cfg.clip === 'free'
    || cfg.pitchX !== undefined
    || cfg.pitchY !== undefined
    || cfg.stagger !== 0
    || cfg.cellAngleDeg !== 0
    || cfg.flip
  );
}

interface LatticeSpec {
  readonly dx: number;
  readonly dy: number;
  readonly shiftAxis: 'none' | 'x-on-odd-row' | 'y-on-odd-col';
  readonly staggerRatio: number;
  readonly cellOuterR: number;
}

export function resolveLatticeSpec(
  cellShape: CellGridShape,
  cellSize: number,
  wallWidth: number,
  pitchX: number | undefined,
  pitchY: number | undefined,
  stagger: number,
  customMaxRadius?: number,
): LatticeSpec {
  if (cellShape === 'sketch') {
    return {
      dx: pitchX!,
      dy: pitchY!,
      shiftAxis: stagger > 0 ? 'x-on-odd-row' : 'none',
      staggerRatio: stagger,
      cellOuterR: customMaxRadius!,
    };
  }
  const P = cellSize + wallWidth;
  const native = pitchX === undefined && pitchY === undefined && stagger === 0;
  const defDx = cellShape === 'diamond' ? P * SQRT2 : cellShape === 'hex' ? P * SQRT3 * 0.5 : P;
  const defDy = cellShape === 'diamond' ? P * SQRT2 * 0.5 : P;
  const shiftAxis: 'none' | 'x-on-odd-row' | 'y-on-odd-col' =
    native && cellShape === 'hex' ? 'y-on-odd-col'
      : (native && cellShape === 'diamond') || stagger > 0 ? 'x-on-odd-row'
        : 'none';
  const cellOuterR = cellShape === 'circle' ? cellSize * 0.5 : cellShape === 'hex' ? cellSize * INV_SQRT3 : cellSize * 0.5 * SQRT2;
  return {
    dx: pitchX ?? defDx,
    dy: pitchY ?? defDy,
    shiftAxis,
    staggerRatio: native && (cellShape === 'diamond' || cellShape === 'hex') ? 0.5 : stagger,
    cellOuterR,
  };
}
