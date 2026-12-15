import { KernelError } from '../core/barocss-error.js';
import { curveDomain, curveEvaluator, surfaceD1Into, surfaceDomain, surfaceEvaluator } from '../core/math.js';
import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import {
  analyticCone,
  analyticCylinder,
  analyticPlane,
  type AnalyticSurfaceDescriptor,
} from '../brep/analytic-descriptor.js';
import { readFaceGeometry, type FaceGeometry } from '../brep/analytic-surface.js';
import {
  buildBrep,
  checkBrep,
  isFacetFace,
  lineCurve,
  type Brep,
  type BrepBuildInput,
  type BrepFace,
  type BrepFaceInput,
  type BrepLoopInput,
  type BrepShellInput,
} from '../brep/brep-core.js';
import {
  regionBox,
  ringArea,
  segAt,
  segReverse,
  segStart,
  type CurveRegion2,
} from '../brep/curved-arrangement.js';
import type { ProfileSegmentInput } from '../brep/profile-loop-core.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import {
  buildInsetClipDomain,
  clipCellLoopToDomain,
  extractPlanarFaceRegion2D,
  isCellStrictlyInsideClipDomain,
  loopBounds2D,
  makeBuiltinCellSegments,
  normalizeSketchCellProfile,
  offsetMixedLoopInward1to1,
  polygonConstraintToCurveRegion,
  sampleMixedLoop2D,
  transformCellSegments,
  validateLatticeMinWeb,
  type LineOrArcSeg2,
  type NormalizedCellProfile2D,
} from './cell-grid-custom.js';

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
const MIN_CELL_SIZE_MM = 0.05;
const MIN_WALL_WIDTH_MM = 0.02;
const MIN_DEPTH_MM = 0.01;
const MIN_CORE_RADIUS_MM = 0.02;
const BASE_SAFETY_INSET_MM = 0.02;
const SQRT2 = Math.SQRT2;
const SQRT3 = Math.sqrt(3);
const INV_SQRT3 = 1 / SQRT3;
const TWO_PI = 2 * Math.PI;
const ARC_HALF_WEIGHT = Math.SQRT1_2;

type XY = readonly [number, number];

interface ResolvedCellGridConfig {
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

function failCellGrid(code: CellGridErrorCode, detail: string): never {
  throw new CellGridError(code, detail);
}

function finiteNumber(value: unknown, label: string, code: CellGridErrorCode = 'CELL_GRID_PARAMETER'): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    failCellGrid(code, `${label} must be a finite number`);
  }
  return value;
}

function resolveCellGridConfig(input: CellGridInput): ResolvedCellGridConfig {
  if (!input || typeof input !== 'object') {
    failCellGrid('CELL_GRID_INPUT', 'cell-grid input object is required');
  }
  const { mode, cellShape } = input;
  if (mode !== 'raised' && mode !== 'cut') {
    failCellGrid('CELL_GRID_INPUT', `cell-grid mode must be 'raised' or 'cut'`);
  }
  if (
    cellShape !== 'diamond'
    && cellShape !== 'hex'
    && cellShape !== 'square'
    && cellShape !== 'circle'
    && cellShape !== 'sketch'
  ) {
    failCellGrid('CELL_GRID_INPUT', `cell-grid cellShape must be 'diamond', 'hex', 'square', 'circle', or 'sketch'`);
  }

  const clip: CellGridClipMode = input.clip === undefined ? 'whole' : input.clip;
  if (clip !== 'whole' && clip !== 'free') {
    failCellGrid('CELL_GRID_INPUT', `cell-grid clip must be 'whole' or 'free'`);
  }

  const stagger = input.stagger === undefined ? 0 : finiteNumber(input.stagger, 'stagger');
  if (!(stagger >= 0 && stagger <= 1)) {
    failCellGrid('CELL_GRID_PARAMETER', `stagger (${stagger}) must be within [0, 1]`);
  }
  const cellAngleDeg = input.cellAngle === undefined ? 0 : finiteNumber(input.cellAngle, 'cellAngle');
  if (input.flip !== undefined && typeof input.flip !== 'boolean') {
    failCellGrid('CELL_GRID_INPUT', 'cell-grid flip must be a boolean');
  }
  const flip = input.flip === true;

  const minClippedAreaRatio = input.minClippedAreaRatio === undefined
    ? 0.05
    : finiteNumber(input.minClippedAreaRatio, 'minClippedAreaRatio');
  if (!(minClippedAreaRatio >= 0 && minClippedAreaRatio < 1)) {
    failCellGrid('CELL_GRID_PARAMETER', `minClippedAreaRatio (${minClippedAreaRatio}) must be within [0, 1)`);
  }

  if (input.cellOrigin !== undefined) {
    if (
      !Array.isArray(input.cellOrigin)
      || input.cellOrigin.length !== 2
      || typeof input.cellOrigin[0] !== 'number'
      || typeof input.cellOrigin[1] !== 'number'
      || !Number.isFinite(input.cellOrigin[0])
      || !Number.isFinite(input.cellOrigin[1])
    ) {
      failCellGrid('CELL_GRID_PARAMETER', 'cellOrigin must be a finite [x, y] coordinate pair');
    }
  }

  const through = input.through === true;
  if (input.through !== undefined && typeof input.through !== 'boolean') {
    failCellGrid('CELL_GRID_INPUT', 'cell-grid through must be a boolean');
  }
  if (through && mode === 'raised') {
    failCellGrid('CELL_GRID_PARAMETER', `through=true is only supported when mode is 'cut', not 'raised'`);
  }

  let depth = 0;
  if (through) {
    if (input.depth !== undefined) {
      const d = finiteNumber(input.depth, 'depth');
      if (!(d >= MIN_DEPTH_MM)) {
        failCellGrid('CELL_GRID_PARAMETER', `depth (${d} mm) must be at least ${MIN_DEPTH_MM} mm when supplied`);
      }
      depth = d;
    }
  } else {
    if (input.depth === undefined) {
      failCellGrid('CELL_GRID_PARAMETER', `depth is required for ${mode} mode (unless through=true in cut mode)`);
    }
    depth = finiteNumber(input.depth, 'depth');
    if (!(depth >= MIN_DEPTH_MM)) {
      failCellGrid('CELL_GRID_PARAMETER', `depth (${depth} mm) must be at least ${MIN_DEPTH_MM} mm`);
    }
  }

  const wallCandidates: { label: string; value: number }[] = [];
  if (input.wallWidth !== undefined) wallCandidates.push({ label: 'wallWidth', value: finiteNumber(input.wallWidth, 'wallWidth') });
  if (input.ribWidth !== undefined) wallCandidates.push({ label: 'ribWidth', value: finiteNumber(input.ribWidth, 'ribWidth') });
  if (input.web !== undefined) wallCandidates.push({ label: 'web', value: finiteNumber(input.web, 'web') });
  for (let i = 0; i < wallCandidates.length; i++) {
    for (let j = i + 1; j < wallCandidates.length; j++) {
      const a = wallCandidates[i];
      const b = wallCandidates[j];
      if (Math.abs(a.value - b.value) > 1e-6 * Math.max(1, a.value, b.value)) {
        failCellGrid('CELL_GRID_PARAMETER', `conflicting ${a.label} (${a.value}) and ${b.label} (${b.value}); provide only one`);
      }
    }
  }

  const rawWall = wallCandidates.length > 0 ? wallCandidates[0].value : undefined;
  const rawPitch = input.pitch !== undefined ? finiteNumber(input.pitch, 'pitch') : undefined;
  const rawPitchX = input.pitchX !== undefined ? finiteNumber(input.pitchX, 'pitchX') : undefined;
  const rawPitchY = input.pitchY !== undefined ? finiteNumber(input.pitchY, 'pitchY') : undefined;
  const rawCell = input.cellSize !== undefined ? finiteNumber(input.cellSize, 'cellSize') : undefined;

  if (rawWall !== undefined && !(rawWall >= MIN_WALL_WIDTH_MM)) {
    failCellGrid('CELL_GRID_PARAMETER', `wallWidth (${rawWall} mm) must be at least ${MIN_WALL_WIDTH_MM} mm so adjacent cells do not merge`);
  }
  if (rawPitch !== undefined && !(rawPitch > MIN_CELL_SIZE_MM)) {
    failCellGrid('CELL_GRID_PARAMETER', `pitch (${rawPitch} mm) must be positive`);
  }
  if (rawPitchX !== undefined && !(rawPitchX > MIN_CELL_SIZE_MM)) {
    failCellGrid('CELL_GRID_PARAMETER', `pitchX (${rawPitchX} mm) must be positive`);
  }
  if (rawPitchY !== undefined && !(rawPitchY > MIN_CELL_SIZE_MM)) {
    failCellGrid('CELL_GRID_PARAMETER', `pitchY (${rawPitchY} mm) must be positive`);
  }
  if (rawCell !== undefined && !(rawCell >= MIN_CELL_SIZE_MM)) {
    failCellGrid('CELL_GRID_PARAMETER', `cellSize (${rawCell} mm) must be at least ${MIN_CELL_SIZE_MM} mm`);
  }

  const draftDeg = input.draft === undefined ? 0 : finiteNumber(input.draft, 'draft');
  if (!(draftDeg >= 0 && draftDeg < 45)) {
    failCellGrid('CELL_GRID_PARAMETER', `draft (${draftDeg}°) must be within [0, 45) degrees`);
  }
  const taperInset = (!through && draftDeg > 0) ? depth * Math.tan((draftDeg * Math.PI) / 180) : 0;

  const margin = input.margin === undefined ? 0 : finiteNumber(input.margin, 'margin');
  if (!(margin >= 0)) {
    failCellGrid('CELL_GRID_PARAMETER', `margin (${margin} mm) must be non-negative`);
  }

  const angleDeg = input.angle === undefined ? 0 : finiteNumber(input.angle, 'angle');
  const maxCells = input.maxCells === undefined ? CELL_GRID_DEFAULT_MAX_CELLS : input.maxCells;
  if (!Number.isInteger(maxCells) || maxCells < 1 || maxCells > CELL_GRID_DEFAULT_MAX_CELLS) {
    failCellGrid('CELL_GRID_PARAMETER', `maxCells must be an integer between 1 and ${CELL_GRID_DEFAULT_MAX_CELLS}`);
  }

  let pitch: number;
  let pitchX: number | undefined = rawPitchX;
  let pitchY: number | undefined = rawPitchY;
  let cellSize: number;
  let wallWidth: number;
  let customProfile: NormalizedCellProfile2D | null = null;
  let minWebClearanceMM: number | null = null;

  if (cellShape === 'sketch') {
    customProfile = normalizeSketchCellProfile(
      input.cellProfile ?? [],
      input.cellOrigin,
      input.cellSketchName,
      failCellGrid,
    );
    wallWidth = rawWall ?? MIN_WALL_WIDTH_MM;
    const cellAngleRad = (cellAngleDeg * Math.PI) / 180;
    const rotSegs = cellAngleRad === 0
      ? customProfile.segments
      : transformCellSegments(customProfile.segments, 0, 0, cellAngleRad, false);
    const rotB = loopBounds2D(rotSegs);
    let spanX = rotB.maxX - rotB.minX;
    let spanY = rotB.maxY - rotB.minY;
    if (flip) {
      const flipB = loopBounds2D(transformCellSegments(customProfile.segments, 0, 0, cellAngleRad, true));
      spanX = Math.max(spanX, flipB.maxX - flipB.minX);
      spanY = Math.max(spanY, flipB.maxY - flipB.minY);
    }
    const effPitchX = rawPitchX ?? rawPitch ?? (rawWall !== undefined ? spanX + rawWall : undefined);
    const effPitchY = rawPitchY ?? rawPitch ?? (rawWall !== undefined ? spanY + rawWall : undefined);
    if (effPitchX === undefined || effPitchY === undefined) {
      failCellGrid('CELL_GRID_PARAMETER', 'custom sketch cell-grid requires pitch, pitchX/pitchY, or web');
    }
    pitchX = effPitchX;
    pitchY = effPitchY;
    pitch = Math.min(effPitchX, effPitchY);
    cellSize = customProfile.nominalSize;

    // Fail-fast exact segment/arc minimum web validation BEFORE any B-rep work (#3861).
    minWebClearanceMM = validateLatticeMinWeb(
      customProfile.segments,
      customProfile.maxRadius,
      {
        pitchX: effPitchX,
        pitchY: effPitchY,
        stagger,
        shiftAxis: stagger > 0 ? 'x-on-odd-row' : 'none',
        cellAngleRad,
        flip,
        requiredWeb: wallWidth,
      },
      failCellGrid,
    );

    if (!through && taperInset > 0) {
      const capCheck = offsetMixedLoopInward1to1(customProfile.segments, taperInset, MIN_CORE_RADIUS_MM);
      if (!capCheck) {
        failCellGrid(
          'CELL_GRID_PARAMETER',
          `draft angle (${draftDeg}°) at depth ${depth} mm collapses or self-intersects custom sketch cell profile`,
        );
      }
    }
  } else {
    const effPitchMin = (rawPitchX !== undefined || rawPitchY !== undefined)
      ? Math.min(rawPitchX ?? rawPitch ?? Infinity, rawPitchY ?? rawPitch ?? Infinity)
      : rawPitch;

    if (rawCell !== undefined && rawWall !== undefined) {
      cellSize = rawCell;
      wallWidth = rawWall;
      pitch = cellSize + wallWidth;
      if (rawPitch !== undefined && rawPitchX === undefined && rawPitchY === undefined && Math.abs(rawPitch - pitch) > 1e-5 * Math.max(1, pitch)) {
        failCellGrid(
          'CELL_GRID_PARAMETER',
          `pitch (${rawPitch} mm) must match cellSize + wallWidth (${cellSize} + ${wallWidth} = ${pitch} mm)`,
        );
      }
    } else if (effPitchMin !== undefined && Number.isFinite(effPitchMin) && rawWall !== undefined) {
      pitch = effPitchMin;
      wallWidth = rawWall;
      cellSize = pitch - wallWidth;
      if (!(cellSize >= MIN_CELL_SIZE_MM)) {
        failCellGrid('CELL_GRID_PARAMETER', `pitch (${pitch} mm) must exceed wallWidth (${wallWidth} mm) by at least ${MIN_CELL_SIZE_MM} mm`);
      }
    } else if (effPitchMin !== undefined && Number.isFinite(effPitchMin) && rawCell !== undefined) {
      pitch = effPitchMin;
      cellSize = rawCell;
      wallWidth = Math.max(MIN_WALL_WIDTH_MM, pitch - cellSize);
      if (rawPitchX === undefined && rawPitchY === undefined && !(pitch - cellSize >= MIN_WALL_WIDTH_MM)) {
        failCellGrid('CELL_GRID_PARAMETER', `pitch (${pitch} mm) must exceed cellSize (${cellSize} mm) by at least ${MIN_WALL_WIDTH_MM} mm`);
      }
    } else if (effPitchMin !== undefined && Number.isFinite(effPitchMin)) {
      pitch = effPitchMin;
      wallWidth = Math.max(MIN_WALL_WIDTH_MM, Math.min(pitch * 0.25, pitch - MIN_CELL_SIZE_MM));
      cellSize = pitch - wallWidth;
      if (!(cellSize >= MIN_CELL_SIZE_MM && wallWidth >= MIN_WALL_WIDTH_MM)) {
        failCellGrid('CELL_GRID_PARAMETER', `pitch (${pitch} mm) is too small to split into valid cellSize and wallWidth`);
      }
    } else if (rawCell !== undefined) {
      cellSize = rawCell;
      wallWidth = Math.max(MIN_WALL_WIDTH_MM, cellSize * 0.25);
      pitch = cellSize + wallWidth;
    } else {
      failCellGrid('CELL_GRID_PARAMETER', 'specify pitch, cellSize, or cellSize + wallWidth');
    }

    const inradius = cellSize * 0.5;
    if (!through && inradius - taperInset < MIN_CORE_RADIUS_MM) {
      failCellGrid(
        'CELL_GRID_PARAMETER',
        `draft angle (${draftDeg}°) at depth ${depth} mm collapses the cell ${mode === 'raised' ? 'top' : 'floor'} (remaining inradius ${(inradius - taperInset).toFixed(3)} mm < ${MIN_CORE_RADIUS_MM} mm)`,
      );
    }

    if (rawPitchX !== undefined || rawPitchY !== undefined || stagger !== 0 || cellAngleDeg !== 0 || flip) {
      const proto = makeBuiltinCellSegments(cellShape, cellSize * 0.5);
      const P = cellSize + wallWidth;
      const useNativeDiamond = cellShape === 'diamond' && rawPitchX === undefined && rawPitchY === undefined && stagger === 0;
      const useNativeHex = cellShape === 'hex' && rawPitchX === undefined && rawPitchY === undefined && stagger === 0;
      const defaultDx = cellShape === 'diamond' ? P * SQRT2 : cellShape === 'hex' ? (P * SQRT3) * 0.5 : P;
      const defaultDy = cellShape === 'diamond' ? (P * SQRT2) * 0.5 : P;
      const checkPitchX = rawPitchX ?? rawPitch ?? defaultDx;
      const checkPitchY = rawPitchY ?? rawPitch ?? defaultDy;
      const checkShiftAxis: 'none' | 'x-on-odd-row' | 'y-on-odd-col' = useNativeHex
        ? 'y-on-odd-col'
        : useNativeDiamond
          ? 'x-on-odd-row'
          : stagger > 0
            ? 'x-on-odd-row'
            : 'none';
      const checkStagger = (useNativeHex || useNativeDiamond) ? 0.5 : stagger;
      const maxR = cellShape === 'circle'
        ? cellSize * 0.5
        : cellShape === 'hex'
          ? cellSize * INV_SQRT3
          : (cellSize * 0.5) * SQRT2;
      minWebClearanceMM = validateLatticeMinWeb(
        proto,
        maxR,
        {
          pitchX: checkPitchX,
          pitchY: checkPitchY,
          stagger: checkStagger,
          shiftAxis: checkShiftAxis,
          cellAngleRad: (cellAngleDeg * Math.PI) / 180,
          flip,
          requiredWeb: wallWidth,
        },
        failCellGrid,
      );
    }
  }

  return {
    mode,
    cellShape,
    pitch,
    pitchX,
    pitchY,
    cellSize,
    wallWidth,
    depth,
    through,
    draftDeg,
    taperInset,
    margin,
    angleDeg,
    stagger,
    cellAngleDeg,
    flip,
    clip,
    minClippedAreaRatio,
    customProfile,
    minWebClearanceMM,
    maxCells,
  };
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

interface BoundaryChecker2D {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  containsCircle(cx: number, cy: number, radius: number, clearance: number): boolean;
  containsPolygon(poly: readonly XY[], clearance: number): boolean;
}

function ringSignedArea2D(ring: readonly XY[]): number {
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

function orientRing2D(ring: readonly XY[], ccw: boolean): XY[] {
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

function distSqPointToSeg2D(px: number, py: number, s: Seg2): number {
  if (s.len2 <= 1e-24) {
    const vx = px - s.ax, vy = py - s.ay;
    return vx * vx + vy * vy;
  }
  const t = Math.max(0, Math.min(1, ((px - s.ax) * s.dx + (py - s.ay) * s.dy) / s.len2));
  const qx = s.ax + t * s.dx;
  const qy = s.ay + t * s.dy;
  const ex = px - qx;
  const ey = py - qy;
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
  const d1 = distSqPointToSeg2D(cx, cy, { ax, ay, bx, by, dx: abDx, dy: abDy, len2: abLen2, minX: 0, maxX: 0, minY: 0, maxY: 0 });
  if (d1 < clearanceSq) return true;
  const d2 = distSqPointToSeg2D(dx, dy, { ax, ay, bx, by, dx: abDx, dy: abDy, len2: abLen2, minX: 0, maxX: 0, minY: 0, maxY: 0 });
  if (d2 < clearanceSq) return true;
  const segCd: Seg2 = { ax: cx, ay: cy, bx: dx, by: dy, dx: cdDx, dy: cdDy, len2: cdLen2, minX: 0, maxX: 0, minY: 0, maxY: 0 };
  if (distSqPointToSeg2D(ax, ay, segCd) < clearanceSq) return true;
  if (distSqPointToSeg2D(bx, by, segCd) < clearanceSq) return true;
  return false;
}

interface BoundaryLoopConstraint {
  readonly outer: readonly XY[];
  readonly holes: readonly (readonly XY[])[];
  /** For each ring point: true if it belongs to a periodic seam edge where full margin is not enforced. */
  readonly outerSegMinClearance?: readonly number[];
}

function buildBoundaryChecker2D(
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
  const gridN = Math.max(8, Math.min(64, Math.ceil(Math.sqrt(allSegs.length))));
  const cellW = spanX / gridN;
  const cellH = spanY / gridN;
  const pad = defaultClearance + extraMaxClearance;
  const buckets = new Array<number[]>(gridN * gridN);

  const clampIx = (v: number) => Math.max(0, Math.min(gridN - 1, v));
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
        if (distSqPointToSeg2D(cx, cy, item.seg) < req * req) return false;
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

function makeShapePolygon2D(shape: Exclude<CellGridShape, 'sketch'>, halfWidth: number, cx: number, cy: number, cosA: number, sinA: number): XY[] {
  const rot = (lx: number, ly: number): XY => [cx + cosA * lx - sinA * ly, cy + sinA * lx + cosA * ly];
  switch (shape) {
    case 'square':
      return [
        rot(-halfWidth, -halfWidth),
        rot(halfWidth, -halfWidth),
        rot(halfWidth, halfWidth),
        rot(-halfWidth, halfWidth),
      ];
    case 'diamond': {
      const diag = halfWidth * SQRT2;
      return [
        rot(diag, 0),
        rot(0, diag),
        rot(-diag, 0),
        rot(0, -diag),
      ];
    }
    case 'hex': {
      const rCirc = (halfWidth * 2) * INV_SQRT3;
      const hx = rCirc * 0.5;
      const pts: XY[] = [];
      pts.push(rot(rCirc, 0));
      pts.push(rot(hx, halfWidth));
      pts.push(rot(-hx, halfWidth));
      pts.push(rot(-rCirc, 0));
      pts.push(rot(-hx, -halfWidth));
      pts.push(rot(hx, -halfWidth));
      return pts;
    }
    case 'circle':
      return [];
  }
}

interface PlacedCell2D {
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

function usesExtendedCellGridPath(cfg: ResolvedCellGridConfig): boolean {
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

function makeReportExtraFields(cfg: ResolvedCellGridConfig, cells: readonly PlacedCell2D[]): Partial<CellGridReport> {
  const clippedCellCount = cells.reduce((acc, c) => acc + (c.clipped ? 1 : 0), 0);
  return {
    ...(cfg.pitchX !== undefined ? { pitchXMM: cfg.pitchX } : {}),
    ...(cfg.pitchY !== undefined ? { pitchYMM: cfg.pitchY } : {}),
    stagger: cfg.stagger,
    cellAngleDeg: cfg.cellAngleDeg,
    flip: cfg.flip,
    clip: cfg.clip,
    clippedCellCount,
    ...(cfg.minWebClearanceMM !== null ? { minWebClearanceMM: cfg.minWebClearanceMM } : {}),
  };
}

function generateCellsInChecker(
  cfg: ResolvedCellGridConfig,
  checker: BoundaryChecker2D,
  centerHint: XY | null,
  extraClearance: number,
  autoCenterEven = true,
  clipDomain: readonly CurveRegion2[] | null = null,
): PlacedCell2D[] {
  const { cellShape, cellSize, wallWidth, taperInset, margin, angleDeg, maxCells } = cfg;
  const effectiveMargin = margin + BASE_SAFETY_INSET_MM + extraClearance;
  const P = cellSize + wallWidth;
  const extended = usesExtendedCellGridPath(cfg);

  let dx: number;
  let dy: number;
  let shiftAxis: 'none' | 'x-on-odd-row' | 'y-on-odd-col';
  let staggerRatio = 0.5;
  let cellOuterR: number;

  if (cellShape === 'sketch') {
    const prof = cfg.customProfile!;
    dx = cfg.pitchX!;
    dy = cfg.pitchY!;
    shiftAxis = cfg.stagger > 0 ? 'x-on-odd-row' : 'none';
    staggerRatio = cfg.stagger;
    cellOuterR = prof.maxRadius;
  } else {
    switch (cellShape) {
      case 'square':
        dx = cfg.pitchX ?? P;
        dy = cfg.pitchY ?? P;
        shiftAxis = cfg.stagger > 0 ? 'x-on-odd-row' : 'none';
        staggerRatio = cfg.stagger;
        cellOuterR = (cellSize * 0.5) * SQRT2;
        break;
      case 'circle':
        dx = cfg.pitchX ?? P;
        dy = cfg.pitchY ?? P;
        shiftAxis = cfg.stagger > 0 ? 'x-on-odd-row' : 'none';
        staggerRatio = cfg.stagger;
        cellOuterR = cellSize * 0.5;
        break;
      case 'diamond':
        if (cfg.pitchX === undefined && cfg.pitchY === undefined && cfg.stagger === 0) {
          dx = P * SQRT2;
          dy = dx * 0.5;
          shiftAxis = 'x-on-odd-row';
          staggerRatio = 0.5;
        } else {
          dx = cfg.pitchX ?? (P * SQRT2);
          dy = cfg.pitchY ?? ((P * SQRT2) * 0.5);
          shiftAxis = cfg.stagger > 0 ? 'x-on-odd-row' : 'none';
          staggerRatio = cfg.stagger;
        }
        cellOuterR = (cellSize * 0.5) * SQRT2;
        break;
      case 'hex':
        if (cfg.pitchX === undefined && cfg.pitchY === undefined && cfg.stagger === 0) {
          dx = (P * SQRT3) * 0.5;
          dy = P;
          shiftAxis = 'y-on-odd-col';
          staggerRatio = 0.5;
        } else {
          dx = cfg.pitchX ?? ((P * SQRT3) * 0.5);
          dy = cfg.pitchY ?? P;
          shiftAxis = cfg.stagger > 0 ? 'x-on-odd-row' : 'none';
          staggerRatio = cfg.stagger;
        }
        cellOuterR = cellSize * INV_SQRT3;
        break;
    }
  }

  let originX = centerHint ? centerHint[0] : 0.5 * (checker.minX + checker.maxX);
  let originY = centerHint ? centerHint[1] : 0.5 * (checker.minY + checker.maxY);

  const theta = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(theta);
  const sinA = Math.sin(theta);

  // When auto-centering orthogonal square/circle lattices on a symmetric region, align parity (odd vs even count)
  // so an even number of fitting columns/rows centers cleanly by half a pitch instead of dropping one full row/column.
  if (!extended && autoCenterEven && shiftAxis === 'none') {
    const usableU = (checker.maxX - checker.minX) - 2 * effectiveMargin - cellSize;
    const usableV = (checker.maxY - checker.minY) - 2 * effectiveMargin - cellSize;
    if (usableU >= 0 && Math.abs(sinA) < 1e-9) {
      const fitU = Math.floor((usableU + 1e-6) / dx) + 1;
      if ((fitU & 1) === 0) originX += 0.5 * dx * Math.sign(cosA || 1);
    }
    if (usableV >= 0 && Math.abs(sinA) < 1e-9) {
      const fitV = Math.floor((usableV + 1e-6) / dy) + 1;
      if ((fitV & 1) === 0) originY += 0.5 * dy * Math.sign(cosA || 1);
    }
  }

  // Project checker bbox corners onto rotated lattice coordinates (u, v) centered at (originX, originY).
  const corners: readonly XY[] = [
    [checker.minX - originX, checker.minY - originY],
    [checker.maxX - originX, checker.minY - originY],
    [checker.maxX - originX, checker.maxY - originY],
    [checker.minX - originX, checker.maxY - originY],
  ];
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const [rx, ry] of corners) {
    const u = cosA * rx + sinA * ry;
    const v = -sinA * rx + cosA * ry;
    if (u < uMin) uMin = u; if (u > uMax) uMax = u;
    if (v < vMin) vMin = v; if (v > vMax) vMax = v;
  }

  const iLo = Math.floor((uMin - cellOuterR) / dx) - 1;
  const iHi = Math.ceil((uMax + cellOuterR) / dx) + 1;
  const jLo = Math.floor((vMin - cellOuterR) / dy) - 1;
  const jHi = Math.ceil((vMax + cellOuterR) / dy) + 1;

  const estRows = Math.max(0, jHi - jLo + 1);
  const estCols = Math.max(0, iHi - iLo + 1);
  if (estRows * estCols > Math.max(250_000, maxCells * 200)) {
    failCellGrid(
      'CELL_GRID_CELL_LIMIT',
      `estimated lattice (${estCols} x ${estRows}) exceeds safe scan budget for maxCells=${maxCells}; increase pitch or cellSize`,
    );
  }

  const halfBase = cellSize * 0.5;
  const halfCap = Math.max(MIN_CORE_RADIUS_MM, halfBase - taperInset);

  const cells: PlacedCell2D[] = [];

  if (!extended) {
    // Untouched legacy fast path for built-in 4 shapes with `clip: 'whole'` and standard lattice parameters.
    const builtinShape = cellShape as Exclude<CellGridShape, 'sketch'>;
    for (let j = jLo; j <= jHi; j++) {
      for (let i = iLo; i <= iHi; i++) {
        let lu = i * dx;
        let lv = j * dy;
        if (shiftAxis === 'x-on-odd-row' && (j & 1) !== 0) lu += 0.5 * dx;
        if (shiftAxis === 'y-on-odd-col' && (i & 1) !== 0) lv += 0.5 * dy;

        const cx = originX + cosA * lu - sinA * lv;
        const cy = originY + sinA * lu + cosA * lv;

        if (
          cx < checker.minX - 1e-6 || cx > checker.maxX + 1e-6 ||
          cy < checker.minY - 1e-6 || cy > checker.maxY + 1e-6
        ) {
          continue;
        }

        if (builtinShape === 'circle') {
          if (!checker.containsCircle(cx, cy, halfBase, effectiveMargin)) continue;
          cells.push({
            center: [cx, cy],
            baseRadius: halfBase,
            capRadius: halfCap,
            basePoly: [],
            capPoly: [],
            maxRadius: halfBase,
          });
        } else {
          const basePoly = makeShapePolygon2D(builtinShape, halfBase, cx, cy, cosA, sinA);
          if (!checker.containsPolygon(basePoly, effectiveMargin)) continue;
          const capPoly = taperInset === 0
            ? basePoly
            : makeShapePolygon2D(builtinShape, halfCap, cx, cy, cosA, sinA);
          cells.push({
            center: [cx, cy],
            baseRadius: halfBase,
            capRadius: halfCap,
            basePoly,
            capPoly,
            maxRadius: cellOuterR,
          });
        }

        if (cells.length > maxCells) {
          failCellGrid(
            'CELL_GRID_CELL_LIMIT',
            `generated cell count (${cells.length}) exceeds maximum limit (${maxCells}); increase pitch or constrain boundary region`,
          );
        }
      }
    }
  } else {
    // Extended analytic Line+Arc path: custom sketch cells, stagger/flip/cellAngle/pitchX/pitchY, and `clip: 'free'` (#3861).
    const protoSegs: readonly LineOrArcSeg2[] = cellShape === 'sketch'
      ? cfg.customProfile!.segments
      : makeBuiltinCellSegments(cellShape, halfBase);
    const protoCapSegs: readonly LineOrArcSeg2[] = taperInset === 0
      ? protoSegs
      : cellShape === 'sketch'
        ? (offsetMixedLoopInward1to1(protoSegs, taperInset, MIN_CORE_RADIUS_MM) ?? protoSegs)
        : makeBuiltinCellSegments(cellShape, halfCap);
    const fullCellArea = cellShape === 'sketch'
      ? cfg.customProfile!.area
      : Math.abs(ringArea(protoSegs));
    const totalCellAngleRad = theta + (cfg.cellAngleDeg * Math.PI) / 180;
    const activeDomain = clipDomain ?? [];

    let domMinX = checker.minX, domMaxX = checker.maxX, domMinY = checker.minY, domMaxY = checker.maxY;
    if (activeDomain.length > 0) {
      domMinX = Infinity; domMaxX = -Infinity; domMinY = Infinity; domMaxY = -Infinity;
      for (const r of activeDomain) {
        const [x0, y0, x1, y1] = regionBox(r);
        if (x0 < domMinX) domMinX = x0;
        if (x1 > domMaxX) domMaxX = x1;
        if (y0 < domMinY) domMinY = y0;
        if (y1 > domMaxY) domMaxY = y1;
      }
    }

    for (let j = jLo; j <= jHi; j++) {
      for (let i = iLo; i <= iHi; i++) {
        let lu = i * dx;
        let lv = j * dy;
        if (shiftAxis === 'x-on-odd-row' && (j & 1) !== 0) lu += staggerRatio * dx;
        if (shiftAxis === 'y-on-odd-col' && (i & 1) !== 0) lv += staggerRatio * dy;

        const cx = originX + cosA * lu - sinA * lv;
        const cy = originY + sinA * lu + cosA * lv;

        const padBox = cellOuterR;
        if (
          cx < domMinX - padBox - 1e-6 || cx > domMaxX + padBox + 1e-6 ||
          cy < domMinY - padBox - 1e-6 || cy > domMaxY + padBox + 1e-6
        ) {
          continue;
        }

        const mirrored = cfg.flip && (((i + j) & 1) !== 0);
        const placedBase = transformCellSegments(protoSegs, cx, cy, totalCellAngleRad, mirrored);
        const insideStrictly = activeDomain.length > 0
          ? isCellStrictlyInsideClipDomain(placedBase, activeDomain, 1e-5)
          : checker.containsPolygon(sampleMixedLoop2D(placedBase, 6), effectiveMargin);

        if (insideStrictly) {
          const placedCap = taperInset === 0
            ? placedBase
            : transformCellSegments(protoCapSegs, cx, cy, totalCellAngleRad, mirrored);
          cells.push({
            center: [cx, cy],
            baseRadius: halfBase,
            capRadius: halfCap,
            basePoly: [],
            capPoly: [],
            baseSegs: placedBase,
            capSegs: placedCap,
            clipped: false,
            maxRadius: cellOuterR,
          });
        } else if (cfg.clip === 'free' && activeDomain.length > 0) {
          const pieces = clipCellLoopToDomain(placedBase, activeDomain, fullCellArea, cfg.minClippedAreaRatio);
          for (const pieceBase of pieces) {
            const pieceCap = taperInset === 0
              ? pieceBase
              : offsetMixedLoopInward1to1(pieceBase, taperInset, MIN_CORE_RADIUS_MM);
            if (!pieceCap) continue; // Clipped corner sliver collapses under draft; skip safely.
            const b = loopBounds2D(pieceBase);
            const pcx = 0.5 * (b.minX + b.maxX);
            const pcy = 0.5 * (b.minY + b.maxY);
            const pMaxR = 0.5 * Math.hypot(b.maxX - b.minX, b.maxY - b.minY);
            cells.push({
              center: [pcx, pcy],
              baseRadius: Math.max(MIN_CORE_RADIUS_MM, pMaxR),
              capRadius: Math.max(MIN_CORE_RADIUS_MM, pMaxR - taperInset),
              basePoly: [],
              capPoly: [],
              baseSegs: pieceBase,
              capSegs: pieceCap,
              clipped: true,
              maxRadius: pMaxR,
            });
            if (cells.length > maxCells) {
              failCellGrid(
                'CELL_GRID_CELL_LIMIT',
                `generated cell count (${cells.length}) exceeds maximum limit (${maxCells}); increase pitch or constrain boundary region`,
              );
            }
          }
        }

        if (cells.length > maxCells) {
          failCellGrid(
            'CELL_GRID_CELL_LIMIT',
            `generated cell count (${cells.length}) exceeds maximum limit (${maxCells}); increase pitch or constrain boundary region`,
          );
        }
      }
    }
  }

  if (cells.length === 0) {
    failCellGrid(
      'CELL_GRID_BOUNDS',
      `no ${cfg.clip === 'free' ? '' : 'complete '}${cellShape} cell (size ${cellSize.toFixed(2)} mm, margin ${margin.toFixed(2)} mm) fits inside target face / region bounds`,
    );
  }

  return cells;
}

// ----------------------------------------------------------------------------------------------------
// NURBS Curve & Surface Helpers (Exact Rectilinear Planes, Rational Half-Circles, C2 Cubics, Ruled)
// ----------------------------------------------------------------------------------------------------

function buildRectPlaneSurface(
  id: string,
  origin: Point,
  uAxis: Point,
  vAxis: Point,
  uMin: number,
  uMax: number,
  vMin: number,
  vMax: number,
): Surface {
  const p00 = add(origin, add(scale(uAxis, uMin), scale(vAxis, vMin)));
  const p10 = add(origin, add(scale(uAxis, uMax), scale(vAxis, vMin)));
  const p01 = add(origin, add(scale(uAxis, uMin), scale(vAxis, vMax)));
  const p11 = add(origin, add(scale(uAxis, uMax), scale(vAxis, vMax)));
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[p00, p01], [p10, p11]],
    weights: [[1, 1], [1, 1]],
  };
}

function buildPlanarArcCurve(
  id: string,
  frame: PlanarFrame3D,
  center2: XY,
  radius: number,
  t0: number,
  sweep: number,
  z: number,
  forcedSpans?: number,
  snapStart?: Point,
  snapEnd?: Point,
): Curve {
  const center3 = frame3DToPoint(frame, center2[0], center2[1], z);
  const spans = forcedSpans ?? Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI * 0.5)));
  const step = sweep / spans;
  const halfStep = step * 0.5;
  const wMid = Math.cos(halfStep);
  const ptAt = (th: number, rScale = 1): Point =>
    add(center3, add(scale(frame.e1, radius * rScale * Math.cos(th)), scale(frame.e2, radius * rScale * Math.sin(th))));

  const cps: Point[] = [ptAt(t0)];
  const ws: number[] = [1];
  const knots: number[] = [0, 0, 0];

  for (let s = 0; s < spans; s++) {
    const a = t0 + s * step;
    const mid = a + halfStep;
    const b = a + step;
    cps.push(ptAt(mid, 1 / wMid));
    ws.push(wMid);
    cps.push(ptAt(b));
    ws.push(1);
    const k = (s + 1) / spans;
    if (s < spans - 1) knots.push(k, k);
    else knots.push(1, 1, 1);
  }
  if (snapStart && dist(cps[0], snapStart) <= 1e-3) cps[0] = snapStart;
  if (snapEnd && dist(cps[cps.length - 1], snapEnd) <= 1e-3) cps[cps.length - 1] = snapEnd;
  return { kind: 'curve', id, degree: 2, knots, controlPoints: cps, weights: ws };
}

function buildHalfCircleArcCurve(
  id: string,
  center: Point,
  dir0: Point,
  dir90: Point,
  radius: number,
): Curve {
  const r = radius;
  const w = ARC_HALF_WEIGHT;
  const p0 = add(center, scale(dir0, r));
  const p1 = add(center, add(scale(dir0, r), scale(dir90, r)));
  const p2 = add(center, scale(dir90, r));
  const p3 = add(center, add(scale(dir0, -r), scale(dir90, r)));
  const p4 = add(center, scale(dir0, -r));
  return {
    kind: 'curve',
    id,
    degree: 2,
    knots: [0, 0, 0, 0.5, 0.5, 1, 1, 1],
    controlPoints: [p0, p1, p2, p3, p4],
    weights: [1, w, 1, w, 1],
  };
}

function buildCylinderArcCurve(
  id: string,
  centerOnAxis: Point,
  e1: Point,
  e2: Point,
  radius: number,
  theta0: number,
  theta1: number,
): Curve {
  const dTheta = theta1 - theta0;
  const spans = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI * 0.5)));
  const step = dTheta / spans;
  const halfStep = step * 0.5;
  const wMid = Math.cos(halfStep);
  const ptAt = (th: number, rScale = 1): Point =>
    add(centerOnAxis, add(scale(e1, radius * rScale * Math.cos(th)), scale(e2, radius * rScale * Math.sin(th))));

  const cps: Point[] = [ptAt(theta0)];
  const ws: number[] = [1];
  const knots: number[] = [0, 0, 0];

  for (let s = 0; s < spans; s++) {
    const a = theta0 + s * step;
    const mid = a + halfStep;
    const b = a + step;
    cps.push(ptAt(mid, 1 / wMid));
    ws.push(wMid);
    cps.push(ptAt(b));
    ws.push(1);
    const k = (s + 1) / spans;
    if (s < spans - 1) {
      knots.push(k, k);
    } else {
      knots.push(1, 1, 1);
    }
  }
  return { kind: 'curve', id, degree: 2, knots, controlPoints: cps, weights: ws };
}

function buildLinearCurve(id: string, p0: Point, p1: Point): Curve {
  return lineCurve(id, p0, p1);
}

/** Smooth C2 clamped cubic B-spline through ordered points P[0..n-1] using shared parameter grid t[0..n-1]. */
function interpolateClampedCubicCurve(id: string, points: readonly Point[], params?: readonly number[]): Curve {
  const n = points.length;
  if (n <= 2) return buildLinearCurve(id, points[0], points[n - 1]);
  const t = params ? params.slice() : points.map((_, i) => i / (n - 1));
  // For n >= 4 (cubic B-spline with clamped averaging knots):
  // Total control points P_ctrl = n: endpoints exact (ctrl[0] = points[0], ctrl[n-1] = points[n-1]),
  // standard clamped cubic knots U: [t0,t0,t0,t0, ...avg, tn,tn,tn,tn] for n >= 4!
  if (n === 3) {
    // Quadratic clamped B-spline through 3 points (Exact degree 2 Bezier if midpoint evaluated at u=0.5).
    const pMid: Point = [
      2 * points[1][0] - 0.5 * (points[0][0] + points[2][0]),
      2 * points[1][1] - 0.5 * (points[0][1] + points[2][1]),
      2 * points[1][2] - 0.5 * (points[0][2] + points[2][2]),
    ];
    return {
      kind: 'curve',
      id,
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [points[0], pMid, points[2]],
      weights: [1, 1, 1],
    };
  }

  const deg = 3;
  const m = n - 1;
  const knots = new Array<number>(n + deg + 1);
  for (let i = 0; i <= deg; i++) knots[i] = t[0];
  for (let i = 1; i <= m - deg; i++) {
    let s = 0;
    for (let j = i; j < i + deg; j++) s += t[j];
    knots[i + deg] = s / deg;
  }
  for (let i = n; i < knots.length; i++) knots[i] = t[m];

  // Solve N * ctrl = points (dense n x n with n <= 20 — direct scaled partial pivot Gaussian elimination).
  const N = Array.from({ length: n }, () => new Float64Array(n));
  const rhs = points.map(p => [p[0], p[1], p[2]]);

  for (let row = 0; row < n; row++) {
    const u = t[row];
    if (row === 0) {
      N[0][0] = 1;
    } else if (row === n - 1) {
      N[row][n - 1] = 1;
    } else {
      // Find knot span
      let span = deg;
      while (span < m && !(u >= knots[span] && u < knots[span + 1])) span++;
      if (u >= knots[m + 1]) span = m;
      const b = [1, 0, 0, 0];
      const left = [0, 0, 0, 0];
      const right = [0, 0, 0, 0];
      for (let j = 1; j <= deg; j++) {
        left[j] = u - knots[span + 1 - j];
        right[j] = knots[span + j] - u;
        let saved = 0;
        for (let r = 0; r < j; r++) {
          const denom = right[r + 1] + left[j - r];
          const temp = denom !== 0 ? b[r] / denom : 0;
          b[r] = saved + right[r + 1] * temp;
          saved = left[j - r] * temp;
        }
        b[j] = saved;
      }
      for (let j = 0; j <= deg; j++) {
        N[row][span - deg + j] = b[j];
      }
    }
  }

  for (let col = 0; col < n; col++) {
    let piv = col;
    let best = Math.abs(N[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(N[r][col]);
      if (v > best) { best = v; piv = r; }
    }
    if (piv !== col) {
      const tmpR = N[col]; N[col] = N[piv]; N[piv] = tmpR;
      const tmpP = rhs[col]; rhs[col] = rhs[piv]; rhs[piv] = tmpP;
    }
    const diag = N[col][col];
    if (Math.abs(diag) < 1e-14) {
      return buildLinearCurve(id, points[0], points[n - 1]);
    }
    for (let r = col + 1; r < n; r++) {
      const f = N[r][col] / diag;
      if (f === 0) continue;
      for (let c = col; c < n; c++) N[r][c] -= f * N[col][c];
      rhs[r][0] -= f * rhs[col][0];
      rhs[r][1] -= f * rhs[col][1];
      rhs[r][2] -= f * rhs[col][2];
    }
  }

  const cps: Point[] = new Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let sx = rhs[r][0], sy = rhs[r][1], sz = rhs[r][2];
    for (let c = r + 1; c < n; c++) {
      const v = N[r][c];
      sx -= v * cps[c][0];
      sy -= v * cps[c][1];
      sz -= v * cps[c][2];
    }
    const inv = 1 / N[r][r];
    cps[r] = [sx * inv, sy * inv, sz * inv];
  }
  cps[0] = points[0];
  cps[n - 1] = points[n - 1];

  return {
    kind: 'curve',
    id,
    degree: deg,
    knots,
    controlPoints: cps,
    weights: new Array(n).fill(1),
  };
}

function buildRuledWallSurface(
  id: string,
  curve0: Curve,
  curve1: Curve,
): Surface {
  const n = curve0.controlPoints.length;
  const controlPoints: Point[][] = new Array(n);
  const weights: number[][] = new Array(n);
  for (let i = 0; i < n; i++) {
    controlPoints[i] = [curve0.controlPoints[i], curve1.controlPoints[i]];
    weights[i] = [curve0.weights[i], curve1.weights[i]];
  }
  return {
    kind: 'surface',
    id,
    degreeU: curve0.degree,
    degreeV: 1,
    knotsU: [...curve0.knots],
    knotsV: [0, 0, 1, 1],
    controlPoints,
    weights,
  };
}

function reverseCurveDirection(id: string, c: Curve): Curve {
  const k0 = c.knots[0];
  const k1 = c.knots[c.knots.length - 1];
  return {
    kind: 'curve',
    id,
    degree: c.degree,
    knots: c.knots.slice().reverse().map(k => k0 + k1 - k),
    controlPoints: c.controlPoints.slice().reverse(),
    weights: c.weights.slice().reverse(),
  };
}

// ----------------------------------------------------------------------------------------------------
// Shared Direct B-rep Splice Builder
// ----------------------------------------------------------------------------------------------------

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type BrepVertexEntry = Mutable<BrepBuildInput['vertices'][number]>;
type BrepEdgeEntry = Mutable<BrepBuildInput['edges'][number]>;
type BrepCoedgeUse = BrepLoopInput['uses'][number];

class DirectBrepEditor {
  readonly brep: Brep;
  readonly vertices: BrepVertexEntry[] = [];
  readonly edges: BrepEdgeEntry[] = [];
  readonly extraFacesByTargetFaceShell = new Map<string, BrepFaceInput[]>();
  readonly addedInnerLoopsByFaceId = new Map<string, BrepLoopInput[]>();
  private tag: string;
  private vSeq = 0;
  private eSeq = 0;
  private fSeq = 0;
  private gSeq = 0;
  readonly tol: number;

  constructor(brep: Brep, tol: number) {
    this.brep = brep;
    this.tol = tol;

    const usedIds = new Set<string>();
    for (const v of brep.vertices) usedIds.add(v.id);
    for (const e of brep.edges) usedIds.add(e.id);
    for (const l of brep.loops) usedIds.add(l.id);
    for (const f of brep.faces) usedIds.add(f.id);

    let pass = 0;
    let candidate = `cg${pass}`;
    while (
      usedIds.has(`${candidate}_v0`) ||
      usedIds.has(`${candidate}_e0`) ||
      usedIds.has(`${candidate}_f0`) ||
      brep.faces.some(f => f.id.startsWith(`${candidate}_`))
    ) {
      pass++;
      candidate = `cg${pass}`;
    }
    this.tag = candidate;

    for (const v of brep.vertices) {
      this.vertices.push({ id: v.id, point: v.point, tolerance: v.tolerance });
    }
    for (const e of brep.edges) {
      this.edges.push({
        id: e.id,
        curve: e.curve,
        vertices: e.vertices,
        tolerance: e.tolerance,
        ...(e.name ? { name: e.name } : {}),
      });
    }
  }

  addVertex(point: Point): string {
    const id = `${this.tag}_v${this.vSeq++}`;
    this.vertices.push({ id, point, tolerance: this.tol });
    return id;
  }

  addEdge(curve: Curve, v0: string, v1: string, name?: string): string {
    const id = `${this.tag}_e${this.eSeq++}`;
    this.edges.push({ id, curve, vertices: [v0, v1], tolerance: this.tol, ...(name ? { name } : {}) });
    return id;
  }

  nextFaceId(): string { return `${this.tag}_f${this.fSeq++}`; }
  nextGeomId(prefix: string): string { return `${this.tag}_${prefix}${this.gSeq++}`; }
  faceName(role: 'wall' | 'cap', cellIndex: number, edgeIndex?: number): string {
    return edgeIndex === undefined
      ? `cell-grid.${this.tag}.${role}#${cellIndex}`
      : `cell-grid.${this.tag}.${role}#${cellIndex}_${edgeIndex}`;
  }

  appendInnerLoop(faceId: string, uses: readonly BrepCoedgeUse[]): void {
    let arr = this.addedInnerLoopsByFaceId.get(faceId);
    if (!arr) {
      arr = [];
      this.addedInnerLoopsByFaceId.set(faceId, arr);
    }
    arr.push({ kind: 'inner', uses });
  }

  addFace(shellId: string, face: BrepFaceInput): void {
    let arr = this.extraFacesByTargetFaceShell.get(shellId);
    if (!arr) {
      arr = [];
      this.extraFacesByTargetFaceShell.set(shellId, arr);
    }
    arr.push(face);
  }

  build(): { brep: Brep; addedFaceCount: number } {
    const loopsById = new Map(this.brep.loops.map(l => [l.id, l]));
    const coedgesById = new Map(this.brep.coedges.map(c => [c.id, c]));
    const facesById = new Map(this.brep.faces.map(f => [f.id, f]));
    const shellsById = new Map(this.brep.shells.map(s => [s.id, s]));

    let addedFaceCount = 0;
    const bodies: BrepBuildInput['bodies'][number][] = this.brep.bodies.map(body => {
      const shells: BrepShellInput[] = body.shells.map(shellId => {
        const sh = shellsById.get(shellId)!;
        const faces: BrepFaceInput[] = [];
        for (const fid of sh.faces) {
          const origFace = facesById.get(fid)!;
          const origLoops: BrepLoopInput[] = origFace.loops.map(lid => {
            const lp = loopsById.get(lid)!;
            return {
              kind: lp.kind,
              uses: lp.coedges.map(cid => {
                const ce = coedgesById.get(cid)!;
                return { edge: ce.edge, sense: ce.sense, ...(ce.pcurve ? { pcurve: ce.pcurve } : {}) };
              }),
            };
          });
          const extraInner = this.addedInnerLoopsByFaceId.get(fid);
          if (extraInner && extraInner.length > 0) origLoops.push(...extraInner);
          faces.push({
            id: origFace.id,
            surface: origFace.surface,
            sense: origFace.sense,
            loops: origLoops,
            ...(origFace.name ? { name: origFace.name } : {}),
            ...(origFace.analytic ? { analytic: origFace.analytic } : {}),
          });
        }
        const added = this.extraFacesByTargetFaceShell.get(shellId);
        if (added && added.length > 0) {
          faces.push(...added);
          addedFaceCount += added.length;
        }
        return { id: sh.id, closed: sh.closed, faces };
      });
      return { id: body.id, kind: body.kind, shells };
    });

    const out = buildBrep({
      source: this.brep.source,
      vertices: this.vertices,
      edges: this.edges,
      bodies,
      tolerance: this.tol,
      ...(this.brep.lineage ? { lineage: this.brep.lineage } : {}),
    });
    return { brep: out, addedFaceCount };
  }
}

// ----------------------------------------------------------------------------------------------------
// Planar Cell Grid Builder (Direct Bilinear & Half-Cylinder/Cone Faces)
// ----------------------------------------------------------------------------------------------------

export interface PlanarFrame3D {
  readonly origin: Point;
  readonly e1: Point;
  readonly e2: Point;
  readonly n: Point;
}

export function resolvePlanarFaceFrame(
  targetFace: BrepFace,
  geom: Extract<FaceGeometry, { kind: 'plane' }>,
): PlanarFrame3D {
  let xHint: Point | undefined;
  if (targetFace.surface.kind === 'surface') {
    const cps = targetFace.surface.controlPoints;
    if (cps.length >= 2 && cps[0].length >= 1) {
      xHint = sub(cps[1][0], cps[0][0]);
    }
  }
  return makePlanarFrameFromPlane(geom.o, geom.n, xHint);
}

function makePlanarFrameFromPlane(origin: Point, normal: Point, xHint?: Point): PlanarFrame3D {
  const n = unit(normal);
  let e1: Point;
  if (xHint && len(sub(xHint, scale(n, dot(xHint, n)))) > 1e-6) {
    e1 = unit(sub(xHint, scale(n, dot(xHint, n))));
  } else {
    const ref: Point = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    e1 = unit(cross(ref, n));
  }
  const e2 = unit(cross(n, e1));
  return { origin, e1, e2, n };
}

function frame3DToPoint(f: PlanarFrame3D, x: number, y: number, z = 0): Point {
  return [
    f.origin[0] + x * f.e1[0] + y * f.e2[0] + z * f.n[0],
    f.origin[1] + x * f.e1[1] + y * f.e2[1] + z * f.n[1],
    f.origin[2] + x * f.e1[2] + y * f.e2[2] + z * f.n[2],
  ];
}

export function pointToFrame2D(f: PlanarFrame3D, p: Point): XY {
  const d = sub(p, f.origin);
  return [dot(d, f.e1), dot(d, f.e2)];
}

function sampleFaceLoopsInPlane(brep: Brep, face: BrepFace, frame: PlanarFrame3D): { outer: XY[]; holes: XY[][] } {
  const loopsById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgesById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgesById = new Map(brep.edges.map(e => [e.id, e]));

  let outer: XY[] = [];
  const holes: XY[][] = [];

  for (const lid of face.loops) {
    const lp = loopsById.get(lid);
    if (!lp) continue;
    const raw: XY[] = [];
    for (const cid of lp.coedges) {
      const ce = coedgesById.get(cid);
      const ed = ce ? edgesById.get(ce.edge) : undefined;
      if (!ce || !ed) continue;
      const isLine = ed.curve.degree === 1 && ed.curve.controlPoints.length === 2;
      const count = isLine ? 1 : 24;
      const [t0, t1] = curveDomain(ed.curve);
      const ev = curveEvaluator(ed.curve);
      for (let k = 0; k < count; k++) {
        const s = ce.sense === 'forward' ? k / count : 1 - k / count;
        const p3 = ev(t0 + (t1 - t0) * s);
        raw.push(pointToFrame2D(frame, p3));
      }
    }
    if (lp.kind === 'outer') {
      outer = orientRing2D(raw, true);
    } else {
      const oriented = orientRing2D(raw, true);
      if (oriented.length >= 3) holes.push(oriented);
    }
  }
  return { outer, holes };
}

function makeBoundaryRegionConstraints(
  boundary: CellGridBoundaryRegion | undefined,
  faceCenter: XY,
  defaultOuter: readonly XY[],
): { constraints: BoundaryLoopConstraint[]; curveRegions: CurveRegion2[]; centerHint: XY } {
  if (!boundary) return { constraints: [], curveRegions: [], centerHint: faceCenter };

  if (boundary.sketchCurveRings && boundary.sketchCurveRings.length > 0) {
    const outerSegs = boundary.sketchCurveRings[0];
    const holeSegs = boundary.sketchCurveRings.slice(1).filter(r => r.length > 0);
    const outerPoly = orientRing2D(sampleMixedLoop2D(outerSegs, 8), true);
    if (outerPoly.length < 3) {
      failCellGrid('CELL_GRID_BOUNDS', 'boundary sketch outer loop is degenerate');
    }
    const holePolys: XY[][] = [];
    for (const hr of holeSegs) {
      const hp = orientRing2D(sampleMixedLoop2D(hr, 8), true);
      if (hp.length >= 3) holePolys.push(hp);
    }
    const b = loopBounds2D(outerSegs);
    const cx = 0.5 * (b.minX + b.maxX);
    const cy = 0.5 * (b.minY + b.maxY);
    const curveReg: CurveRegion2 = { outer: outerSegs, holes: holeSegs };
    return { constraints: [{ outer: outerPoly, holes: holePolys }], curveRegions: [curveReg], centerHint: [cx, cy] };
  }

  if (boundary.sketchRings && boundary.sketchRings.length > 0) {
    const outer = orientRing2D(boundary.sketchRings[0], true);
    if (outer.length < 3) {
      failCellGrid('CELL_GRID_BOUNDS', 'boundary sketch outer loop is degenerate');
    }
    const holes: XY[][] = [];
    for (let i = 1; i < boundary.sketchRings.length; i++) {
      const h = orientRing2D(boundary.sketchRings[i], true);
      if (h.length >= 3) holes.push(h);
    }
    const cx = outer.reduce((s, p) => s + p[0], 0) / outer.length;
    const cy = outer.reduce((s, p) => s + p[1], 0) / outer.length;
    const curveReg = polygonConstraintToCurveRegion(outer, holes);
    return {
      constraints: [{ outer, holes }],
      curveRegions: curveReg ? [curveReg] : [],
      centerHint: [cx, cy],
    };
  }

  const hasExplicitSize = boundary.width !== undefined || boundary.height !== undefined;
  if (boundary.kind || hasExplicitSize) {
    const kind = boundary.kind ?? 'rectangle';
    const c: XY = boundary.center ? [boundary.center[0], boundary.center[1]] : faceCenter;
    let w = boundary.width;
    let h = boundary.height;
    if (w === undefined && h === undefined) {
      const xs = defaultOuter.map(p => p[0]);
      const ys = defaultOuter.map(p => p[1]);
      const fw = Math.max(...xs) - Math.min(...xs);
      const fh = Math.max(...ys) - Math.min(...ys);
      w = kind === 'circle' ? Math.min(fw, fh) : fw;
      h = kind === 'circle' ? w : fh;
    } else if (kind === 'circle' && w !== undefined && h === undefined) {
      h = w;
    } else if (kind === 'rectangle' && (w === undefined || h === undefined)) {
      failCellGrid('CELL_GRID_PARAMETER', 'explicit rectangle boundary requires both width and height');
    }
    if (!(w! > 0 && h! > 0)) {
      failCellGrid('CELL_GRID_PARAMETER', 'boundary width and height must be positive');
    }
    if (kind === 'circle') {
      const rx = w! * 0.5;
      const segs = 48;
      const ring: XY[] = [];
      for (let i = 0; i < segs; i++) {
        const a = (TWO_PI * i) / segs;
        ring.push([c[0] + rx * Math.cos(a), c[1] + rx * Math.sin(a)]);
      }
      const curveReg: CurveRegion2 = {
        outer: [
          { kind: 'arc', c: [c[0], c[1]], r: rx, t0: 0, sweep: Math.PI },
          { kind: 'arc', c: [c[0], c[1]], r: rx, t0: Math.PI, sweep: Math.PI },
        ],
        holes: [],
      };
      return { constraints: [{ outer: ring, holes: [] }], curveRegions: [curveReg], centerHint: c };
    }
    const hw = w! * 0.5;
    const hh = h! * 0.5;
    const ring: XY[] = [
      [c[0] - hw, c[1] - hh],
      [c[0] + hw, c[1] - hh],
      [c[0] + hw, c[1] + hh],
      [c[0] - hw, c[1] + hh],
    ];
    const curveReg = polygonConstraintToCurveRegion(ring, []);
    return {
      constraints: [{ outer: ring, holes: [] }],
      curveRegions: curveReg ? [curveReg] : [],
      centerHint: c,
    };
  }

  return { constraints: [], curveRegions: [], centerHint: faceCenter };
}

interface ThroughExitPlanar {
  readonly backFace: BrepFace;
  readonly backOrigin: Point;
  readonly backNormal: Point;
  readonly avgThicknessMM: number;
}

function findPlanarThroughExit(
  brep: Brep,
  hostFace: BrepFace,
  frame: PlanarFrame3D,
  cells: readonly PlacedCell2D[],
  scaleMM: number,
  taperRad: number,
): ThroughExitPlanar {
  // Collect candidate opposing planar faces in the same shell whose normal opposes hostFrame.n.
  const hostShell = brep.shells.find(s => s.faces.includes(hostFace.id));
  if (!hostShell) failCellGrid('CELL_GRID_GEOMETRY', 'target face shell not found');

  const planarBodies: {
    face: BrepFace;
    origin: Point;
    normal: Point;
    minD: number;
    checker: BoundaryChecker2D;
  }[] = [];

  for (const fid of hostShell.faces) {
    if (fid === hostFace.id) continue;
    const f = brep.faces.find(x => x.id === fid);
    if (!f) continue;
    const geom = readFaceGeometry(f, scaleMM);
    if (geom.kind !== 'plane') continue;
    const nDot = dot(geom.n, frame.n);
    if (!(nDot < -0.15)) continue;
    const { outer, holes } = sampleFaceLoopsInPlane(brep, f, frame);
    if (outer.length < 3) continue;
    // Distance along -frame.n at origin of face:
    const chk = buildBoundaryChecker2D([{ outer, holes }], BASE_SAFETY_INSET_MM, 0);
    // Estimate distance along -frame.n from host origin to geom.origin
    const tCenter = dot(sub(frame.origin, geom.o), geom.n) / dot(frame.n, geom.n);
    planarBodies.push({ face: f, origin: geom.o, normal: geom.n, minD: tCenter, checker: chk });
  }

  // Filter faces that enclose ALL cells when projected along -frame.n!
  const candidates: typeof planarBodies = [];
  for (const cand of planarBodies) {
    const den = dot(frame.n, cand.normal);
    let ok = true;
    let maxT = -Infinity;
    let minT = Infinity;
    for (const cell of cells) {
      if (cell.baseSegs && cell.baseSegs.length > 0) {
        const poly = sampleMixedLoop2D(cell.baseSegs, 6);
        if (!cand.checker.containsPolygon(poly, BASE_SAFETY_INSET_MM)) { ok = false; break; }
        for (const p of poly) {
          const pw = frame3DToPoint(frame, p[0], p[1], 0);
          const t = dot(sub(pw, cand.origin), cand.normal) / den;
          if (!(t > 0.01)) { ok = false; break; }
          if (t < minT) minT = t;
          if (t > maxT) maxT = t;
        }
      } else if (cell.basePoly.length > 0) {
        if (!cand.checker.containsPolygon(cell.basePoly, BASE_SAFETY_INSET_MM)) { ok = false; break; }
        for (const p of cell.basePoly) {
          const pw = frame3DToPoint(frame, p[0], p[1], 0);
          const t = dot(sub(pw, cand.origin), cand.normal) / den;
          if (!(t > 0.01)) { ok = false; break; }
          if (t < minT) minT = t;
          if (t > maxT) maxT = t;
        }
      } else {
        const pw = frame3DToPoint(frame, cell.center[0], cell.center[1], 0);
        const t = dot(sub(pw, cand.origin), cand.normal) / den;
        if (!(t > 0.01)) { ok = false; break; }
        if (t < minT) minT = t;
        if (t > maxT) maxT = t;
        if (!cand.checker.containsCircle(cell.center[0], cell.center[1], cell.baseRadius, BASE_SAFETY_INSET_MM)) {
          ok = false;
          break;
        }
      }
      if (!ok) break;
    }
    if (!ok) continue;
    // Also verify no OTHER planar/curved face sits STRICTLY in front of cand between z=0 and z=-minT at sample center!
    candidates.push({ ...cand, minD: 0.5 * (minT + maxT) });
  }

  if (candidates.length === 0) {
    failCellGrid(
      'CELL_GRID_GEOMETRY',
      'through cut requires an unbroken opposing back face enclosing all cells behind the target face',
    );
  }
  candidates.sort((a, b) => a.minD - b.minD);
  const chosen = candidates[0];

  // Check draft doesn't collapse exit face ring across full thickness.
  if (taperRad > 0) {
    const den = dot(frame.n, chosen.normal);
    for (const cell of cells) {
      const pw = frame3DToPoint(frame, cell.center[0], cell.center[1], 0);
      const t = dot(sub(pw, chosen.origin), chosen.normal) / den;
      const exitInset = t * Math.tan(taperRad);
      if (cell.baseSegs && cell.baseSegs.length > 0) {
        if (!offsetMixedLoopInward1to1(cell.baseSegs, exitInset, MIN_CORE_RADIUS_MM)) {
          failCellGrid(
            'CELL_GRID_PARAMETER',
            `draft angle at through-wall thickness (${t.toFixed(2)} mm) collapses cell perforation before exit`,
          );
        }
      } else if (cell.baseRadius - exitInset < MIN_CORE_RADIUS_MM) {
        failCellGrid(
          'CELL_GRID_PARAMETER',
          `draft angle at through-wall thickness (${t.toFixed(2)} mm) collapses cell perforation before exit`,
        );
      }
    }
  }

  // Also check if an intermediate obstacle face blocks any cell center ray between 0 and chosen distance.
  const denChosen = dot(frame.n, chosen.normal);
  for (const cand of planarBodies) {
    if (cand.face === chosen.face) continue;
    const denOther = dot(frame.n, cand.normal);
    for (let i = 0; i < cells.length; i += Math.max(1, Math.floor(cells.length / 16))) {
      const cell = cells[i];
      if (!cand.checker.containsCircle(cell.center[0], cell.center[1], 0, -1)) continue;
      const pw = frame3DToPoint(frame, cell.center[0], cell.center[1], 0);
      const tOther = dot(sub(pw, cand.origin), cand.normal) / denOther;
      const tCh = dot(sub(pw, chosen.origin), chosen.normal) / denChosen;
      if (tOther > 0.01 && tOther < tCh - 1e-4) {
        failCellGrid('CELL_GRID_GEOMETRY', 'through cut encounters an interior cavity or step before the exit face');
      }
    }
  }

  return {
    backFace: chosen.face,
    backOrigin: chosen.origin,
    backNormal: chosen.normal,
    avgThicknessMM: chosen.minD,
  };
}

function buildPlanarCellGrid(
  brep: Brep,
  targetFace: BrepFace,
  geom: Extract<FaceGeometry, { kind: 'plane' }>,
  cfg: ResolvedCellGridConfig,
  boundary: CellGridBoundaryRegion | undefined,
  scaleMM: number,
): CellGridResult {
  const frame = resolvePlanarFaceFrame(targetFace, geom);
  const { outer, holes } = sampleFaceLoopsInPlane(brep, targetFace, frame);
  if (outer.length < 3) {
    failCellGrid('CELL_GRID_GEOMETRY', `target planar face "${targetFace.id}" has degenerate boundary`);
  }

  const faceMidX = 0.5 * (outer.reduce((m, p) => Math.min(m, p[0]), Infinity) + outer.reduce((m, p) => Math.max(m, p[0]), -Infinity));
  const faceMidY = 0.5 * (outer.reduce((m, p) => Math.min(m, p[1]), Infinity) + outer.reduce((m, p) => Math.max(m, p[1]), -Infinity));

  const reg = makeBoundaryRegionConstraints(boundary, [faceMidX, faceMidY], outer);
  const constraints: BoundaryLoopConstraint[] = [{ outer, holes }, ...reg.constraints];
  const maxR = Math.max(cfg.cellSize, cfg.pitch) * 2;
  const checker = buildBoundaryChecker2D(constraints, cfg.margin + BASE_SAFETY_INSET_MM, maxR);
  let clipDomain: CurveRegion2[] | null = null;
  if (usesExtendedCellGridPath(cfg)) {
    const faceRegion = extractPlanarFaceRegion2D(brep, targetFace, frame)
      ?? polygonConstraintToCurveRegion(outer, holes);
    if (faceRegion) {
      clipDomain = buildInsetClipDomain(faceRegion, reg.curveRegions, cfg.margin + BASE_SAFETY_INSET_MM);
    }
  }
  const cells = generateCellsInChecker(cfg, checker, reg.centerHint, 0, true, clipDomain);

  const taperRad = (cfg.draftDeg * Math.PI) / 180;
  let throughExit: ThroughExitPlanar | null = null;
  if (cfg.through) {
    throughExit = findPlanarThroughExit(brep, targetFace, frame, cells, scaleMM, taperRad);
  }

  const shell = brep.shells.find(s => s.faces.includes(targetFace.id));
  if (!shell) failCellGrid('CELL_GRID_GEOMETRY', 'target face shell not found');

  const tol = linearToleranceMM(scaleMM);
  const ed = new DirectBrepEditor(brep, tol);

  for (let ci = 0; ci < cells.length; ci++) {
    const cell = cells[ci];
    const dirSign = cfg.mode === 'raised' ? 1 : -1;
    const isRaised = cfg.mode === 'raised';

    if (cell.baseSegs && cell.baseSegs.length > 0) {
      // Exact analytic mixed Line + Circular Arc cell splice (custom sketch cells, `clip: 'free'`, extended modes; #3861).
      const baseSegs = cell.baseSegs;
      const m = baseSegs.length;
      const hasArcs = baseSegs.some(s => s.kind === 'arc');

      let capSegs: readonly LineOrArcSeg2[];
      let zCap = dirSign * cfg.depth;
      let obliqueBack = false;
      const basePts3D: Point[] = [];
      const capPts3D: Point[] = [];

      if (throughExit) {
        const den = dot(frame.n, throughExit.backNormal);
        const isParallelBack = Math.abs(den + 1) <= 1e-4;
        if (hasArcs && !isParallelBack) {
          failCellGrid(
            'CELL_GRID_GEOMETRY',
            'curved custom or clipped cell through cut on oblique back wall is unsupported; use parallel back face',
          );
        }
        const pCenter = frame3DToPoint(frame, cell.center[0], cell.center[1], 0);
        const tCenter = dot(sub(pCenter, throughExit.backOrigin), throughExit.backNormal) / den;
        if (taperRad === 0) {
          capSegs = baseSegs;
        } else {
          const off = offsetMixedLoopInward1to1(baseSegs, tCenter * Math.tan(taperRad), MIN_CORE_RADIUS_MM);
          if (!off) {
            failCellGrid('CELL_GRID_PARAMETER', 'draft angle collapses through cell perforation before exit');
          }
          capSegs = off;
        }
        if (isParallelBack) {
          zCap = -tCenter;
          for (let k = 0; k < m; k++) {
            const sb = segStart(baseSegs[k]);
            const sc = segStart(capSegs[k]);
            basePts3D.push(frame3DToPoint(frame, sb[0], sb[1], 0));
            capPts3D.push(frame3DToPoint(frame, sc[0], sc[1], zCap));
          }
        } else {
          obliqueBack = true;
          for (let k = 0; k < m; k++) {
            const sb = segStart(baseSegs[k]);
            const sc = segStart(capSegs[k]);
            basePts3D.push(frame3DToPoint(frame, sb[0], sb[1], 0));
            const pcBase = frame3DToPoint(frame, sc[0], sc[1], 0);
            const t = dot(sub(pcBase, throughExit.backOrigin), throughExit.backNormal) / den;
            capPts3D.push(add(pcBase, scale(frame.n, -t)));
          }
        }
      } else {
        capSegs = cell.capSegs ?? baseSegs;
        for (let k = 0; k < m; k++) {
          const sb = segStart(baseSegs[k]);
          const sc = segStart(capSegs[k]);
          basePts3D.push(frame3DToPoint(frame, sb[0], sb[1], 0));
          capPts3D.push(frame3DToPoint(frame, sc[0], sc[1], zCap));
        }
      }

      const vBase = basePts3D.map(p => ed.addVertex(p));
      const vCap = capPts3D.map(p => ed.addVertex(p));
      const eBase: string[] = [];
      const eCap: string[] = [];
      const eVert: string[] = [];
      const cBaseCurves: Curve[] = [];
      const cCapCurves: Curve[] = [];

      for (let k = 0; k < m; k++) {
        const next = (k + 1) % m;
        const bSeg = baseSegs[k];
        const cSeg = capSegs[k];
        let cb: Curve;
        let cc: Curve;
        if (bSeg.kind === 'arc' && cSeg.kind === 'arc' && !obliqueBack) {
          const spans = Math.max(1, Math.ceil(Math.max(Math.abs(bSeg.sweep), Math.abs(cSeg.sweep)) / (Math.PI * 0.5)));
          cb = buildPlanarArcCurve(
            ed.nextGeomId('mb'), frame, bSeg.c, bSeg.r, bSeg.t0, bSeg.sweep, 0, spans, basePts3D[k], basePts3D[next],
          );
          cc = buildPlanarArcCurve(
            ed.nextGeomId('mc'), frame, cSeg.c, cSeg.r, cSeg.t0, cSeg.sweep, zCap, spans, capPts3D[k], capPts3D[next],
          );
        } else {
          cb = buildLinearCurve(ed.nextGeomId('eb'), basePts3D[k], basePts3D[next]);
          cc = buildLinearCurve(ed.nextGeomId('ec'), capPts3D[k], capPts3D[next]);
        }
        cBaseCurves.push(cb);
        cCapCurves.push(cc);
        eBase.push(ed.addEdge(cb, vBase[k], vBase[next]));
        eCap.push(ed.addEdge(cc, vCap[k], vCap[next]));
        eVert.push(
          isRaised
            ? ed.addEdge(buildLinearCurve(ed.nextGeomId('ev'), basePts3D[k], capPts3D[k]), vBase[k], vCap[k])
            : ed.addEdge(buildLinearCurve(ed.nextGeomId('ev'), capPts3D[k], basePts3D[k]), vCap[k], vBase[k]),
        );
      }

      // Inner loop on hostFace (CW around frame.n = reversed base edges).
      const hostHoleCoedges: BrepCoedgeUse[] = [];
      for (let k = m - 1; k >= 0; k--) {
        hostHoleCoedges.push({ edge: eBase[k], sense: 'reversed' });
      }
      ed.appendInnerLoop(targetFace.id, hostHoleCoedges);

      for (let k = 0; k < m; k++) {
        const next = (k + 1) % m;
        const bSeg = baseSegs[k];
        const coedges: BrepCoedgeUse[] = isRaised
          ? [
              { edge: eBase[k], sense: 'forward' },
              { edge: eVert[next], sense: 'forward' },
              { edge: eCap[k], sense: 'reversed' },
              { edge: eVert[k], sense: 'reversed' },
            ]
          : [
              { edge: eCap[k], sense: 'reversed' },
              { edge: eVert[k], sense: 'forward' },
              { edge: eBase[k], sense: 'forward' },
              { edge: eVert[next], sense: 'reversed' },
            ];

        if (bSeg.kind === 'arc') {
          const surf = isRaised
            ? buildRuledWallSurface(ed.nextGeomId('ws'), cBaseCurves[k], cCapCurves[k])
            : buildRuledWallSurface(
                ed.nextGeomId('ws'),
                reverseCurveDirection(ed.nextGeomId('cr'), cCapCurves[k]),
                reverseCurveDirection(ed.nextGeomId('cb'), cBaseCurves[k]),
              );
          const convex = bSeg.sweep >= 0;
          const wallOutward: 1 | -1 = (isRaised === convex) ? 1 : -1;
          const coneAxis: Point = (isRaised === convex) ? scale(frame.n, -1) : frame.n;
          const arcOrigin3 = frame3DToPoint(frame, bSeg.c[0], bSeg.c[1], 0);
          const analyticWall: AnalyticSurfaceDescriptor = taperRad === 0
            ? analyticCylinder(arcOrigin3, frame.n, bSeg.r, wallOutward)
            : analyticCone(arcOrigin3, coneAxis, bSeg.r, taperRad, wallOutward);

          ed.addFace(shell.id, {
            id: ed.nextFaceId(),
            surface: surf,
            sense: 'forward',
            name: ed.faceName('wall', ci, k),
            analytic: analyticWall,
            loops: [{ kind: 'outer', uses: coedges }],
          });
        } else {
          const pB0 = basePts3D[k], pB1 = basePts3D[next];
          const pC0 = capPts3D[k], pC1 = capPts3D[next];
          const uAxis = isRaised ? unit(sub(pB1, pB0)) : unit(sub(pC0, pC1));
          const diagEdge = isRaised ? sub(pC0, pB0) : sub(pB0, pC0);
          const wallNormal = unit(cross(uAxis, diagEdge));
          const vAxis = unit(cross(wallNormal, uAxis));
          const origin = isRaised ? pB0 : pC1;
          const corners = [pB0, pB1, pC1, pC0];
          let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
          for (const q of corners) {
            const d = sub(q, origin);
            const uu = dot(d, uAxis);
            const vv = dot(d, vAxis);
            if (uu < uMin) uMin = uu; if (uu > uMax) uMax = uu;
            if (vv < vMin) vMin = vv; if (vv > vMax) vMax = vv;
          }
          const wallSurf = buildRectPlaneSurface(
            ed.nextGeomId('wp'), origin, uAxis, vAxis, uMin - 0.02, uMax + 0.02, vMin - 0.02, vMax + 0.02,
          );
          ed.addFace(shell.id, {
            id: ed.nextFaceId(),
            surface: wallSurf,
            sense: 'forward',
            name: ed.faceName('wall', ci, k),
            analytic: analyticPlane(origin, wallNormal, uAxis, vAxis),
            loops: [{ kind: 'outer', uses: coedges }],
          });
        }
      }

      if (throughExit) {
        const backHoleCoedges: BrepCoedgeUse[] = [];
        for (let k = 0; k < m; k++) backHoleCoedges.push({ edge: eCap[k], sense: 'forward' });
        ed.appendInnerLoop(throughExit.backFace.id, backHoleCoedges);
      } else {
        const bCap = loopBounds2D(capSegs);
        const capMid2: XY = [0.5 * (bCap.minX + bCap.maxX), 0.5 * (bCap.minY + bCap.maxY)];
        const halfW = 0.5 * (bCap.maxX - bCap.minX) + 0.05;
        const halfH = 0.5 * (bCap.maxY - bCap.minY) + 0.05;
        const pCapMid = frame3DToPoint(frame, capMid2[0], capMid2[1], zCap);
        const capSurf = buildRectPlaneSurface(
          ed.nextGeomId('cp'), pCapMid, frame.e1, frame.e2, -halfW, halfW, -halfH, halfH,
        );
        const capCoedges: BrepCoedgeUse[] = [];
        for (let k = 0; k < m; k++) capCoedges.push({ edge: eCap[k], sense: 'forward' });
        ed.addFace(shell.id, {
          id: ed.nextFaceId(),
          surface: capSurf,
          sense: 'forward',
          name: ed.faceName('cap', ci),
          analytic: analyticPlane(pCapMid, frame.n, frame.e1, frame.e2),
          loops: [{ kind: 'outer', uses: capCoedges }],
        });
      }
      continue;
    }

    const isCircle = cfg.cellShape === 'circle';

    if (isCircle) {
      // Exact rational 2-half-circle cylinder (draft=0) or 2-half-cone (draft>0).
      const [cx, cy] = cell.center;
      const rBase = cell.baseRadius;
      const pBaseC = frame3DToPoint(frame, cx, cy, 0);

      let pCapC: Point;
      let rCap: number;
      if (throughExit) {
        const den = dot(frame.n, throughExit.backNormal);
        const tMid = dot(sub(pBaseC, throughExit.backOrigin), throughExit.backNormal) / den;
        if (Math.abs(den + 1) > 1e-4) {
          failCellGrid('CELL_GRID_GEOMETRY', 'circular through cut on oblique back wall is unsupported; use polygon cells or parallel back face');
        }
        pCapC = add(pBaseC, scale(frame.n, -tMid));
        rCap = rBase - tMid * Math.tan(taperRad);
      } else {
        pCapC = frame3DToPoint(frame, cx, cy, dirSign * cfg.depth);
        rCap = cell.capRadius;
      }

      const vBase0 = ed.addVertex(add(pBaseC, scale(frame.e1, rBase)));
      const vBase1 = ed.addVertex(add(pBaseC, scale(frame.e1, -rBase)));
      const vCap0 = ed.addVertex(add(pCapC, scale(frame.e1, rCap)));
      const vCap1 = ed.addVertex(add(pCapC, scale(frame.e1, -rCap)));

      const baseArc0 = buildHalfCircleArcCurve(ed.nextGeomId('ca'), pBaseC, frame.e1, frame.e2, rBase);
      const baseArc1 = buildHalfCircleArcCurve(ed.nextGeomId('ca'), pBaseC, scale(frame.e1, -1), scale(frame.e2, -1), rBase);
      const capArc0 = buildHalfCircleArcCurve(ed.nextGeomId('ca'), pCapC, frame.e1, frame.e2, rCap);
      const capArc1 = buildHalfCircleArcCurve(ed.nextGeomId('ca'), pCapC, scale(frame.e1, -1), scale(frame.e2, -1), rCap);

      const eBase0 = ed.addEdge(baseArc0, vBase0, vBase1);
      const eBase1 = ed.addEdge(baseArc1, vBase1, vBase0);
      const eCap0 = ed.addEdge(capArc0, vCap0, vCap1);
      const eCap1 = ed.addEdge(capArc1, vCap1, vCap0);

      const pBaseP0 = ed.vertices[ed.vertices.length - 4].point;
      const pBaseP1 = ed.vertices[ed.vertices.length - 3].point;
      const pCapP0 = ed.vertices[ed.vertices.length - 2].point;
      const pCapP1 = ed.vertices[ed.vertices.length - 1].point;

      const isRaised = cfg.mode === 'raised';
      const eVert0 = isRaised
        ? ed.addEdge(buildLinearCurve(ed.nextGeomId('cv'), pBaseP0, pCapP0), vBase0, vCap0)
        : ed.addEdge(buildLinearCurve(ed.nextGeomId('cv'), pCapP0, pBaseP0), vCap0, vBase0);
      const eVert1 = isRaised
        ? ed.addEdge(buildLinearCurve(ed.nextGeomId('cv'), pBaseP1, pCapP1), vBase1, vCap1)
        : ed.addEdge(buildLinearCurve(ed.nextGeomId('cv'), pCapP1, pBaseP1), vCap1, vBase1);

      // Inner loop on hostFace (CW around frame.n).
      ed.appendInnerLoop(targetFace.id, [
        { edge: eBase1, sense: 'reversed' },
        { edge: eBase0, sense: 'reversed' },
      ]);

      // Two half-wall faces
      const wallOrigin = pCapC;
      const coneHalfAngle = taperRad;
      const coneOutward: 1 | -1 = isRaised ? 1 : -1;
      const coneAxis: Point = isRaised ? scale(frame.n, -1) : frame.n;
      const coneOriginRadius = rBase;
      const analyticWall: AnalyticSurfaceDescriptor = taperRad === 0
        ? analyticCylinder(pBaseC, frame.n, rBase, coneOutward)
        : analyticCone(pBaseC, coneAxis, coneOriginRadius, coneHalfAngle, coneOutward);

      const baseArcs = [baseArc0, baseArc1];
      const capArcs = [capArc0, capArc1];
      const eBases = [eBase0, eBase1];
      const eCaps = [eCap0, eCap1];
      const eVs: readonly [string, string][] = [[eVert0, eVert1], [eVert1, eVert0]];

      for (let h = 0; h < 2; h++) {
        const bArc = baseArcs[h];
        const cArc = capArcs[h];
        const [evA, evB] = eVs[h];
        let surf: Surface;
        let coedges: BrepCoedgeUse[];
        if (isRaised) {
          surf = buildRuledWallSurface(ed.nextGeomId('ws'), bArc, cArc);
          coedges = [
            { edge: eBases[h], sense: 'forward' },
            { edge: evB, sense: 'forward' },
            { edge: eCaps[h], sense: 'reversed' },
            { edge: evA, sense: 'reversed' },
          ];
        } else {
          const revCap = reverseCurveDirection(ed.nextGeomId('cr'), cArc);
          const revBase = reverseCurveDirection(ed.nextGeomId('cb'), bArc);
          surf = buildRuledWallSurface(ed.nextGeomId('ws'), revCap, revBase);
          coedges = [
            { edge: eCaps[h], sense: 'reversed' },
            { edge: evA, sense: 'forward' },
            { edge: eBases[h], sense: 'forward' },
            { edge: evB, sense: 'reversed' },
          ];
        }
        ed.addFace(shell.id, {
          id: ed.nextFaceId(),
          surface: surf,
          sense: 'forward',
          name: ed.faceName('wall', ci, h),
          analytic: analyticWall,
          loops: [{ kind: 'outer', uses: coedges }],
        });
      }

      if (throughExit) {
        void wallOrigin;
        ed.appendInnerLoop(throughExit.backFace.id, [
          { edge: eCap0, sense: 'forward' },
          { edge: eCap1, sense: 'forward' },
        ]);
      } else {
        const pad = rCap + 0.05;
        const capSurf = buildRectPlaneSurface(
          ed.nextGeomId('cs'), pCapC, frame.e1, frame.e2, -pad, pad, -pad, pad,
        );
        ed.addFace(shell.id, {
          id: ed.nextFaceId(),
          surface: capSurf,
          sense: 'forward',
          name: ed.faceName('cap', ci),
          analytic: analyticPlane(pCapC, frame.n, frame.e1, frame.e2),
          loops: [{
            kind: 'outer',
            uses: [
              { edge: eCap0, sense: 'forward' },
              { edge: eCap1, sense: 'forward' },
            ],
          }],
        });
      }
      continue;
    }

    // Polygon cell (square, diamond, hex).
    const basePts2D = cell.basePoly;
    const m = basePts2D.length;
    const basePts3D: Point[] = [];
    const capPts3D: Point[] = [];

    if (throughExit) {
      const den = dot(frame.n, throughExit.backNormal);
      const cap2D = taperRad === 0 ? basePts2D : makeShapePolygon2D(
        cfg.cellShape as Exclude<CellGridShape, 'sketch'>,
        Math.max(MIN_CORE_RADIUS_MM, cell.baseRadius - throughExit.avgThicknessMM * Math.tan(taperRad)),
        cell.center[0],
        cell.center[1],
        Math.cos((cfg.angleDeg * Math.PI) / 180),
        Math.sin((cfg.angleDeg * Math.PI) / 180),
      );
      for (let k = 0; k < m; k++) {
        const pb = frame3DToPoint(frame, basePts2D[k][0], basePts2D[k][1], 0);
        basePts3D.push(pb);
        const pcBase = frame3DToPoint(frame, cap2D[k][0], cap2D[k][1], 0);
        const t = dot(sub(pcBase, throughExit.backOrigin), throughExit.backNormal) / den;
        capPts3D.push(add(pcBase, scale(frame.n, -t)));
      }
    } else {
      const cap2D = cell.capPoly;
      const zCap = dirSign * cfg.depth;
      for (let k = 0; k < m; k++) {
        basePts3D.push(frame3DToPoint(frame, basePts2D[k][0], basePts2D[k][1], 0));
        capPts3D.push(frame3DToPoint(frame, cap2D[k][0], cap2D[k][1], zCap));
      }
    }

    const vBase = basePts3D.map(p => ed.addVertex(p));
    const vCap = capPts3D.map(p => ed.addVertex(p));

    const eBase: string[] = [];
    const eCap: string[] = [];
    const eVert: string[] = [];
    for (let k = 0; k < m; k++) {
      const next = (k + 1) % m;
      eBase.push(ed.addEdge(buildLinearCurve(ed.nextGeomId('eb'), basePts3D[k], basePts3D[next]), vBase[k], vBase[next]));
      eCap.push(ed.addEdge(buildLinearCurve(ed.nextGeomId('ec'), capPts3D[k], capPts3D[next]), vCap[k], vCap[next]));
      eVert.push(
        isRaised
          ? ed.addEdge(buildLinearCurve(ed.nextGeomId('ev'), basePts3D[k], capPts3D[k]), vBase[k], vCap[k])
          : ed.addEdge(buildLinearCurve(ed.nextGeomId('ev'), capPts3D[k], basePts3D[k]), vCap[k], vBase[k]),
      );
    }

    // Inner loop on hostFace (CW around frame.n = reversed base edges).
    const hostHoleCoedges: BrepCoedgeUse[] = [];
    for (let k = m - 1; k >= 0; k--) {
      hostHoleCoedges.push({ edge: eBase[k], sense: 'reversed' });
    }
    ed.appendInnerLoop(targetFace.id, hostHoleCoedges);

    // Side wall planar rectangular surfaces (exact planeMapper fast path!).
    for (let k = 0; k < m; k++) {
      const next = (k + 1) % m;
      const pB0 = basePts3D[k], pB1 = basePts3D[next];
      const pC0 = capPts3D[k], pC1 = capPts3D[next];

      const uAxis = isRaised ? unit(sub(pB1, pB0)) : unit(sub(pC0, pC1));
      const diagEdge = isRaised ? sub(pC0, pB0) : sub(pB0, pC0);
      const wallNormal = unit(cross(uAxis, diagEdge));
      const vAxis = unit(cross(wallNormal, uAxis));
      const origin = isRaised ? pB0 : pC1;

      const corners = [pB0, pB1, pC1, pC0];
      let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
      for (const q of corners) {
        const d = sub(q, origin);
        const uu = dot(d, uAxis);
        const vv = dot(d, vAxis);
        if (uu < uMin) uMin = uu; if (uu > uMax) uMax = uu;
        if (vv < vMin) vMin = vv; if (vv > vMax) vMax = vv;
      }
      const wallSurf = buildRectPlaneSurface(
        ed.nextGeomId('wp'), origin, uAxis, vAxis, uMin - 0.02, uMax + 0.02, vMin - 0.02, vMax + 0.02,
      );
      const coedges: BrepCoedgeUse[] = isRaised
        ? [
            { edge: eBase[k], sense: 'forward' },
            { edge: eVert[next], sense: 'forward' },
            { edge: eCap[k], sense: 'reversed' },
            { edge: eVert[k], sense: 'reversed' },
          ]
        : [
            { edge: eCap[k], sense: 'reversed' },
            { edge: eVert[k], sense: 'forward' },
            { edge: eBase[k], sense: 'forward' },
            { edge: eVert[next], sense: 'reversed' },
          ];

      ed.addFace(shell.id, {
        id: ed.nextFaceId(),
        surface: wallSurf,
        sense: 'forward',
        name: ed.faceName('wall', ci, k),
        analytic: analyticPlane(origin, wallNormal, uAxis, vAxis),
        loops: [{ kind: 'outer', uses: coedges }],
      });
    }

    if (throughExit) {
      const backHoleCoedges: BrepCoedgeUse[] = [];
      for (let k = 0; k < m; k++) backHoleCoedges.push({ edge: eCap[k], sense: 'forward' });
      ed.appendInnerLoop(throughExit.backFace.id, backHoleCoedges);
    } else {
      const pad = cell.maxRadius + 0.05;
      const pCapMid = frame3DToPoint(frame, cell.center[0], cell.center[1], dirSign * cfg.depth);
      const capSurf = buildRectPlaneSurface(
        ed.nextGeomId('cp'), pCapMid, frame.e1, frame.e2, -pad, pad, -pad, pad,
      );
      const capCoedges: BrepCoedgeUse[] = [];
      for (let k = 0; k < m; k++) capCoedges.push({ edge: eCap[k], sense: 'forward' });
      ed.addFace(shell.id, {
        id: ed.nextFaceId(),
        surface: capSurf,
        sense: 'forward',
        name: ed.faceName('cap', ci),
        analytic: analyticPlane(pCapMid, frame.n, frame.e1, frame.e2),
        loops: [{ kind: 'outer', uses: capCoedges }],
      });
    }
  }

  const { brep: resultBrep, addedFaceCount } = ed.build();
  const chk = checkBrep(resultBrep, { strict: true });
  if (!chk.valid) {
    failCellGrid('CELL_GRID_GEOMETRY', `strict B-rep check failed after planar cell grid: ${chk.issues[0] ?? 'invalid B-rep'}`);
  }

  return {
    brep: resultBrep,
    report: {
      surfaceKind: 'plane',
      mode: cfg.mode,
      cellShape: cfg.cellShape,
      cellCount: cells.length,
      pitchMM: cfg.pitch,
      cellSizeMM: cfg.cellSize,
      wallWidthMM: cfg.wallWidth,
      depthMM: throughExit ? throughExit.avgThicknessMM : cfg.depth,
      through: cfg.through,
      draftDeg: cfg.draftDeg,
      marginMM: cfg.margin,
      angleDeg: cfg.angleDeg,
      throughThicknessMM: throughExit ? throughExit.avgThicknessMM : null,
      addedFaceCount,
      ...makeReportExtraFields(cfg, cells),
    },
  };
}

// ----------------------------------------------------------------------------------------------------
// Cylindrical Face Conformal Cell Grid Builder
// ----------------------------------------------------------------------------------------------------

interface CylinderFrame3D {
  readonly c: Point;
  readonly a: Point;
  readonly e1: Point;
  readonly e2: Point;
  readonly r: number;
  readonly out: 1 | -1;
}

function makeCylinderFrame(geom: Extract<FaceGeometry, { kind: 'cylinder' }>): CylinderFrame3D {
  const a = unit(geom.a);
  const ref: Point = Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1 = unit(cross(ref, a));
  const e2 = unit(cross(a, e1));
  return { c: geom.c, a, e1, e2, r: geom.r, out: geom.out };
}

function wrapDeltaAngle(d: number): number {
  let x = d;
  while (x > Math.PI) x -= TWO_PI;
  while (x <= -Math.PI) x += TWO_PI;
  return x;
}

function cylPoint(cf: CylinderFrame3D, r: number, theta: number, z: number): Point {
  const cosT = Math.cos(theta), sinT = Math.sin(theta);
  return [
    cf.c[0] + z * cf.a[0] + r * (cosT * cf.e1[0] + sinT * cf.e2[0]),
    cf.c[1] + z * cf.a[1] + r * (cosT * cf.e1[1] + sinT * cf.e2[1]),
    cf.c[2] + z * cf.a[2] + r * (cosT * cf.e1[2] + sinT * cf.e2[2]),
  ];
}

function buildCylinderPatchSurface(
  id: string,
  cf: CylinderFrame3D,
  r: number,
  theta0: number,
  theta1: number,
  z0: number,
  z1: number,
  outward: 1 | -1,
): { surface: Surface; sense: 'forward' | 'reversed' } {
  const dTheta = theta1 - theta0;
  const spans = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI * 0.5)));
  const step = dTheta / spans;
  const half = step * 0.5;
  const wMid = Math.cos(half);

  const cps: Point[][] = [];
  const ws: number[][] = [];
  const knotsU: number[] = [0, 0, 0];

  const pushThetaCol = (th: number, rScale: number, w: number) => {
    cps.push([cylPoint(cf, r * rScale, th, z0), cylPoint(cf, r * rScale, th, z1)]);
    ws.push([w, w]);
  };

  pushThetaCol(theta0, 1, 1);
  for (let s = 0; s < spans; s++) {
    const a = theta0 + s * step;
    const mid = a + half;
    const b = a + step;
    pushThetaCol(mid, 1 / wMid, wMid);
    pushThetaCol(b, 1, 1);
    const k = (s + 1) / spans;
    if (s < spans - 1) knotsU.push(k, k);
    else knotsU.push(1, 1, 1);
  }

  // dS/du points along +e_theta, dS/dv points along +a => dS/du x dS/dv = +e_r.
  // Desired outward normal is outward * e_r.
  const sense: 'forward' | 'reversed' = outward === 1 ? 'forward' : 'reversed';
  return {
    surface: {
      kind: 'surface',
      id,
      degreeU: 2,
      degreeV: 1,
      knotsU,
      knotsV: [0, 0, 1, 1],
      controlPoints: cps,
      weights: ws,
    },
    sense,
  };
}

function buildCylindricalEdgeCurve(
  id: string,
  cf: CylinderFrame3D,
  r0: number,
  th0: number,
  z0: number,
  r1: number,
  th1: number,
  z1: number,
  fixedPointsCount = 8,
): Curve {
  const sameR = Math.abs(r1 - r0) < 1e-10;
  const sameTh = Math.abs(th1 - th0) < 1e-10;
  const sameZ = Math.abs(z1 - z0) < 1e-10;

  if (sameTh) {
    return buildLinearCurve(id, cylPoint(cf, r0, th0, z0), cylPoint(cf, r1, th1, z1));
  }
  if (sameR && sameZ) {
    return buildCylinderArcCurve(id, add(cf.c, scale(cf.a, z0)), cf.e1, cf.e2, r0, th0, th1);
  }
  // Smooth helix / tilted edge interpolated with exact shared parameter count so ruled wall pairs match!
  const pts: Point[] = [];
  for (let k = 0; k < fixedPointsCount; k++) {
    const t = k / (fixedPointsCount - 1);
    pts.push(cylPoint(cf, r0 + (r1 - r0) * t, th0 + (th1 - th0) * t, z0 + (z1 - z0) * t));
  }
  return interpolateClampedCubicCurve(id, pts);
}

function sampleCylinderLoops(
  brep: Brep,
  face: BrepFace,
  cf: CylinderFrame3D,
): {
  outer: XY[];
  outerSegMinClearance: number[] | undefined;
  holes: XY[][];
  isFullWrap: boolean;
  zMin: number;
  zMax: number;
  thetaSeamOrMid: number;
} {
  const loopsById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgesById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgesById = new Map(brep.edges.map(e => [e.id, e]));
  const faceByLoop = new Map<string, string>();
  for (const f of brep.faces) {
    for (const l of f.loops) faceByLoop.set(l, f.id);
  }

  let outerRaw: { x: number; y: number; th: number; isSeam: boolean }[] = [];
  const rawHolePts: { th: number; z: number }[][] = [];
  let hasSeam = false;
  let zMin = Infinity, zMax = -Infinity;

  for (const lid of face.loops) {
    const lp = loopsById.get(lid);
    if (!lp) continue;
    const seq: { p3: Point; isSeam: boolean }[] = [];
    for (const cid of lp.coedges) {
      const ce = coedgesById.get(cid);
      const ed = ce ? edgesById.get(ce.edge) : undefined;
      if (!ce || !ed) continue;
      const twinCe = ce.twin ? coedgesById.get(ce.twin) : undefined;
      const twinFaceId = twinCe ? faceByLoop.get(twinCe.loop) : undefined;
      const edgeIsSeam = twinFaceId === face.id;
      if (edgeIsSeam) hasSeam = true;

      const isLine = ed.curve.degree === 1 && ed.curve.controlPoints.length === 2;
      const count = isLine ? 1 : 24;
      const [t0, t1] = curveDomain(ed.curve);
      const ev = curveEvaluator(ed.curve);
      for (let k = 0; k < count; k++) {
        const s = ce.sense === 'forward' ? k / count : 1 - k / count;
        seq.push({ p3: ev(t0 + (t1 - t0) * s), isSeam: edgeIsSeam });
      }
    }

    if (lp.kind === 'outer') {
      let prevTh = 0;
      outerRaw = seq.map((item, idx) => {
        const d = sub(item.p3, cf.c);
        const z = dot(d, cf.a);
        if (z < zMin) zMin = z;
        if (z > zMax) zMax = z;
        const rad = sub(d, scale(cf.a, z));
        const thRaw = Math.atan2(dot(rad, cf.e2), dot(rad, cf.e1));
        const th = idx === 0 ? thRaw : prevTh + wrapDeltaAngle(thRaw - prevTh);
        prevTh = th;
        return { x: cf.out * cf.r * th, y: z, th, isSeam: item.isSeam };
      });
    } else {
      let prevTh = 0;
      const hSeq: { th: number; z: number }[] = seq.map((item, idx) => {
        const d = sub(item.p3, cf.c);
        const z = dot(d, cf.a);
        const rad = sub(d, scale(cf.a, z));
        const thRaw = Math.atan2(dot(rad, cf.e2), dot(rad, cf.e1));
        const th = idx === 0 ? thRaw : prevTh + wrapDeltaAngle(thRaw - prevTh);
        prevTh = th;
        return { th, z };
      });
      if (hSeq.length >= 3) rawHolePts.push(hSeq);
    }
  }

  if (outerRaw.length < 3) {
    // Handle case of seam-free cylinder face represented only by two circular loops (outer + outer/inner? Wait: checkbrep requires 1 outer loop or seam loop).
    failCellGrid('CELL_GRID_UNSUPPORTED_FACE', `cylindrical face "${face.id}" does not expose an unwrap-able outer loop`);
  }

  const ths = outerRaw.map(p => p.th);
  const thMin = Math.min(...ths);
  const thMax = Math.max(...ths);
  const thSpan = thMax - thMin;
  const isFullWrap = hasSeam || Math.abs(thSpan - TWO_PI) < 0.05;
  const thCenter = 0.5 * (thMin + thMax);

  // Align outer polygon orientation CCW while keeping seam annotations paired with segments.
  const pts2D: XY[] = outerRaw.map(p => [p.x, p.y]);
  const area = ringSignedArea2D(pts2D);
  if (Math.abs(area) <= 1e-9) {
    failCellGrid('CELL_GRID_GEOMETRY', `cylindrical face "${face.id}" outer boundary has zero area`);
  }

  let orderedPoints = outerRaw;
  if (area < 0) {
    // Reversing vertex order reverses segment ownership: segment [k -> k+1] becomes [n-1-k -> n-2-k].
    const rev: typeof outerRaw = [];
    for (let i = outerRaw.length - 1; i >= 0; i--) {
      const prevIdx = (i - 1 + outerRaw.length) % outerRaw.length;
      rev.push({ ...outerRaw[i], isSeam: outerRaw[prevIdx].isSeam });
    }
    orderedPoints = rev;
  }

  const outer: XY[] = orderedPoints.map(p => [p.x, p.y]);
  const outerSegMinClearance = isFullWrap
    ? orderedPoints.map(p => (p.isSeam ? MIN_WALL_WIDTH_MM * 0.5 + BASE_SAFETY_INSET_MM : Number.POSITIVE_INFINITY))
    : undefined;

  const holes: XY[][] = [];
  for (const hSeq of rawHolePts) {
    const hCenterTh = hSeq.reduce((s, p) => s + p.th, 0) / hSeq.length;
    const shift = TWO_PI * Math.round((thCenter - hCenterTh) / TWO_PI);
    const poly = orientRing2D(hSeq.map(p => [cf.out * cf.r * (p.th + shift), p.z]), true);
    if (poly.length >= 3) holes.push(poly);
  }

  return { outer, outerSegMinClearance, holes, isFullWrap, zMin, zMax, thetaSeamOrMid: thCenter };
}

function findCylinderThroughExit(
  brep: Brep,
  hostFace: BrepFace,
  cf: CylinderFrame3D,
  hostMidTheta: number,
  cells: readonly PlacedCell2D[],
  taperRad: number,
  scaleMM: number,
): { backFace: BrepFace; rExit: number } {
  const hostShell = brep.shells.find(s => s.faces.includes(hostFace.id));
  if (!hostShell) failCellGrid('CELL_GRID_GEOMETRY', 'target face shell not found');

  const candidates: { face: BrepFace; rExit: number; gap: number }[] = [];
  for (const fid of hostShell.faces) {
    if (fid === hostFace.id) continue;
    const f = brep.faces.find(x => x.id === fid);
    if (!f) continue;
    const g = readFaceGeometry(f, scaleMM);
    if (g.kind !== 'cylinder') continue;
    if (g.out === cf.out) continue;
    if (Math.abs(Math.abs(dot(unit(g.a), cf.a)) - 1) > 1e-4) continue;
    const dAxis = sub(g.c, cf.c);
    const perpAxis = sub(dAxis, scale(cf.a, dot(dAxis, cf.a)));
    if (len(perpAxis) > 1e-4) continue;

    // For outward hostFace (cf.out === 1), exit must be coaxial inner bore (r < cf.r);
    // for inward bore (cf.out === -1), exit must be outer sleeve (r > cf.r).
    if (cf.out === 1 && !(g.r < cf.r - 0.05)) continue;
    if (cf.out === -1 && !(g.r > cf.r + 0.05)) continue;

    candidates.push({ face: f, rExit: g.r, gap: Math.abs(cf.r - g.r) });
  }

  if (candidates.length === 0) {
    failCellGrid(
      'CELL_GRID_UNSUPPORTED_FACE',
      'through cut on cylindrical face requires a coaxial opposing cylindrical wall (hollow sleeve or tube)',
    );
  }
  candidates.sort((a, b) => a.gap - b.gap);

  let chosen: { face: BrepFace; rExit: number; gap: number } | null = null;
  for (const cand of candidates) {
    const loopInfo = sampleCylinderLoops(brep, cand.face, cf);
    const shiftTh = TWO_PI * Math.round((hostMidTheta - loopInfo.thetaSeamOrMid) / TWO_PI);
    const shiftX = cf.out * cf.r * shiftTh;
    const shiftRing = (ring: readonly XY[]): XY[] => (shiftX === 0 ? ring.slice() : ring.map(p => [p[0] + shiftX, p[1]]));

    const exitChecker = buildBoundaryChecker2D(
      [{
        outer: shiftRing(loopInfo.outer),
        holes: loopInfo.holes.map(shiftRing),
        ...(loopInfo.outerSegMinClearance
          ? { outerSegMinClearance: loopInfo.outerSegMinClearance.map(() => BASE_SAFETY_INSET_MM) }
          : {}),
      }],
      BASE_SAFETY_INSET_MM,
      0,
    );

    let allInside = true;
    for (const cell of cells) {
      if (cell.baseSegs && cell.baseSegs.length > 0) {
        if (!exitChecker.containsPolygon(sampleMixedLoop2D(cell.baseSegs, 6), BASE_SAFETY_INSET_MM)) {
          allInside = false;
          break;
        }
      } else if (cell.basePoly.length > 0) {
        if (!exitChecker.containsPolygon(cell.basePoly, BASE_SAFETY_INSET_MM)) {
          allInside = false;
          break;
        }
      } else if (!exitChecker.containsCircle(cell.center[0], cell.center[1], cell.baseRadius, BASE_SAFETY_INSET_MM)) {
        allInside = false;
        break;
      }
    }
    if (allInside) {
      chosen = cand;
      break;
    }
  }

  if (!chosen) {
    failCellGrid('CELL_GRID_GEOMETRY', 'through cut cells extend past the opposing coaxial cylindrical wall boundary');
  }

  const exitInset = chosen.gap * Math.tan(taperRad);
  for (const cell of cells) {
    if (cell.baseSegs && cell.baseSegs.length > 0) {
      if (taperRad > 0 && !offsetMixedLoopInward1to1(cell.baseSegs, exitInset, MIN_CORE_RADIUS_MM)) {
        failCellGrid('CELL_GRID_PARAMETER', 'draft angle collapses cylindrical through perforation across sleeve wall');
      }
    } else if (cell.baseRadius - exitInset < MIN_CORE_RADIUS_MM) {
      failCellGrid('CELL_GRID_PARAMETER', 'draft angle collapses cylindrical through perforation across sleeve wall');
    }
  }

  return { backFace: chosen.face, rExit: chosen.rExit };
}

function buildCylindricalCellGrid(
  brep: Brep,
  targetFace: BrepFace,
  geom: Extract<FaceGeometry, { kind: 'cylinder' }>,
  cfg: ResolvedCellGridConfig,
  boundary: CellGridBoundaryRegion | undefined,
  scaleMM: number,
): CellGridResult {
  const cf = makeCylinderFrame(geom);
  const loopInfo = sampleCylinderLoops(brep, targetFace, cf);
  const isRaised = cfg.mode === 'raised';
  const dirOut = isRaised ? cf.out : -cf.out;

  let rCap = cf.r + dirOut * cfg.depth;
  if (!cfg.through && !(rCap >= 0.05)) {
    failCellGrid('CELL_GRID_PARAMETER', `depth (${cfg.depth} mm) inward exceeds cylinder radius (${cf.r.toFixed(2)} mm)`);
  }

  const resolvedClearance = loopInfo.outerSegMinClearance
    ? loopInfo.outerSegMinClearance.map(v => (Number.isFinite(v) ? Math.max(v, cfg.wallWidth * 0.5 + BASE_SAFETY_INSET_MM) : cfg.margin + BASE_SAFETY_INSET_MM))
    : undefined;

  const faceMidX = cf.out * cf.r * loopInfo.thetaSeamOrMid;
  const faceMidY = 0.5 * (loopInfo.zMin + loopInfo.zMax);
  const reg = makeBoundaryRegionConstraints(boundary, [faceMidX, faceMidY], loopInfo.outer);
  const constraints: BoundaryLoopConstraint[] = [
    {
      outer: loopInfo.outer,
      holes: loopInfo.holes,
      ...(resolvedClearance ? { outerSegMinClearance: resolvedClearance } : {}),
    },
    ...reg.constraints,
  ];
  const checker = buildBoundaryChecker2D(constraints, cfg.margin + BASE_SAFETY_INSET_MM, Math.max(cfg.cellSize, cfg.pitch) * 2);
  let clipDomain: CurveRegion2[] | null = null;
  if (usesExtendedCellGridPath(cfg)) {
    const zInset = cfg.margin + BASE_SAFETY_INSET_MM;
    if (loopInfo.isFullWrap) {
      const xInset = Math.max(MIN_WALL_WIDTH_MM * 0.5, cfg.wallWidth * 0.5) + BASE_SAFETY_INSET_MM;
      const xs = loopInfo.outer.map(p => p[0]);
      const xMin = Math.min(...xs);
      const xMax = Math.max(...xs);
      const rectMinX = xMin + xInset;
      const rectMaxX = xMax - xInset;
      const rectMinY = loopInfo.zMin + zInset;
      const rectMaxY = loopInfo.zMax - zInset;
      if (rectMaxX > rectMinX + 1e-4 && rectMaxY > rectMinY + 1e-4) {
        const rectReg = polygonConstraintToCurveRegion(
          [[rectMinX, rectMinY], [rectMaxX, rectMinY], [rectMaxX, rectMaxY], [rectMinX, rectMaxY]],
          [],
        );
        if (rectReg) {
          const extras: CurveRegion2[] = [];
          if (loopInfo.holes.length > 0) {
            const pad = zInset + 10;
            const holeHost = polygonConstraintToCurveRegion(
              [[xMin - pad, loopInfo.zMin - pad], [xMax + pad, loopInfo.zMin - pad], [xMax + pad, loopInfo.zMax + pad], [xMin - pad, loopInfo.zMax + pad]],
              loopInfo.holes,
            );
            if (holeHost) {
              const erodedHoles = buildInsetClipDomain(holeHost, [], zInset);
              extras.push(...erodedHoles);
            }
          }
          for (const er of reg.curveRegions) {
            const erodedExtra = buildInsetClipDomain(er, [], zInset);
            if (erodedExtra.length === 0) {
              clipDomain = [];
              break;
            }
            extras.push(...erodedExtra);
          }
          if (clipDomain === null) {
            clipDomain = extras.length === 0
              ? [rectReg]
              : buildInsetClipDomain(rectReg, extras, 0);
          }
        }
      } else {
        clipDomain = [];
      }
    } else {
      const faceRegion = polygonConstraintToCurveRegion(loopInfo.outer, loopInfo.holes);
      if (faceRegion) {
        clipDomain = buildInsetClipDomain(faceRegion, reg.curveRegions, zInset);
      }
    }
  }
  const cells = generateCellsInChecker(cfg, checker, reg.centerHint, 0, true, clipDomain);

  const taperRad = (cfg.draftDeg * Math.PI) / 180;
  let cylExit: { backFace: BrepFace; rExit: number } | null = null;
  if (cfg.through) {
    cylExit = findCylinderThroughExit(brep, targetFace, cf, loopInfo.thetaSeamOrMid, cells, taperRad, scaleMM);
    rCap = cylExit.rExit;
  }

  const shell = brep.shells.find(s => s.faces.includes(targetFace.id));
  if (!shell) failCellGrid('CELL_GRID_GEOMETRY', 'target face shell not found');

  const tol = linearToleranceMM(scaleMM);
  const ed = new DirectBrepEditor(brep, tol);

  const xyToThetaZ = (xy: XY): [number, number] => [xy[0] / (cf.out * cf.r), xy[1]];

  for (let ci = 0; ci < cells.length; ci++) {
    const cell = cells[ci];

    // Represent circle on cylinder as 2 smooth radial halves, polygon as exact segments in (theta, z).
    const baseSegsTZ: { th0: number; z0: number; th1: number; z1: number; arcPoints?: readonly XY[] }[] = [];
    const capSegsTZ: { th0: number; z0: number; th1: number; z1: number; arcPoints?: readonly XY[] }[] = [];

    if (cell.baseSegs && cell.baseSegs.length > 0) {
      const radialThickness = Math.abs(rCap - cf.r);
      let capSegs: readonly LineOrArcSeg2[];
      if (cylExit) {
        if (taperRad === 0) {
          capSegs = cell.baseSegs;
        } else {
          const off = offsetMixedLoopInward1to1(cell.baseSegs, radialThickness * Math.tan(taperRad), MIN_CORE_RADIUS_MM);
          if (!off) failCellGrid('CELL_GRID_PARAMETER', 'draft angle collapses cylindrical through perforation across sleeve wall');
          capSegs = off;
        }
      } else {
        capSegs = cell.capSegs ?? cell.baseSegs;
      }

      for (let k = 0; k < cell.baseSegs.length; k++) {
        const bSeg = cell.baseSegs[k];
        const cSeg = capSegs[k];
        if (bSeg.kind === 'line' && cSeg.kind === 'line') {
          const [thB0, zB0] = xyToThetaZ(bSeg.a);
          const [thB1, zB1] = xyToThetaZ(bSeg.b);
          const [thC0, zC0] = xyToThetaZ(cSeg.a);
          const [thC1, zC1] = xyToThetaZ(cSeg.b);
          baseSegsTZ.push({ th0: thB0, z0: zB0, th1: thB1, z1: zB1 });
          capSegsTZ.push({ th0: thC0, z0: zC0, th1: thC1, z1: zC1 });
        } else {
          const sweepAbs = bSeg.kind === 'arc' ? Math.abs(bSeg.sweep) : Math.PI * 0.5;
          const nSamples = Math.max(7, Math.min(13, 5 + Math.ceil(sweepAbs / (Math.PI / 6))));
          const bPts: XY[] = [];
          const cPts: XY[] = [];
          for (let s = 0; s < nSamples; s++) {
            const u = s / (nSamples - 1);
            bPts.push(xyToThetaZ(segAt(bSeg, u)));
            cPts.push(xyToThetaZ(segAt(cSeg, u)));
          }
          baseSegsTZ.push({
            th0: bPts[0][0], z0: bPts[0][1],
            th1: bPts[nSamples - 1][0], z1: bPts[nSamples - 1][1],
            arcPoints: bPts,
          });
          capSegsTZ.push({
            th0: cPts[0][0], z0: cPts[0][1],
            th1: cPts[nSamples - 1][0], z1: cPts[nSamples - 1][1],
            arcPoints: cPts,
          });
        }
      }
    } else if (cfg.cellShape === 'circle') {
      const [cx, cy] = cell.center;
      const rB = cell.baseRadius;
      const radialThickness = Math.abs(rCap - cf.r);
      const rC = cylExit ? Math.max(MIN_CORE_RADIUS_MM, rB - radialThickness * Math.tan(taperRad)) : cell.capRadius;
      const [thC, zC] = xyToThetaZ([cx, cy]);
      const dThB0 = (rB / (cf.out * cf.r));
      const dThC0 = (rC / (cf.out * cf.r));

      // Split into 2 half-circles [0..pi] and [pi..2pi] in CCW local frame (x, y).
      const halfSamples = 9;
      for (let h = 0; h < 2; h++) {
        const aStart = h * Math.PI;
        const baseSamples: XY[] = [];
        const capSamples: XY[] = [];
        for (let k = 0; k < halfSamples; k++) {
          const ang = aStart + (Math.PI * k) / (halfSamples - 1);
          baseSamples.push([thC + dThB0 * Math.cos(ang), zC + rB * Math.sin(ang)]);
          capSamples.push([thC + dThC0 * Math.cos(ang), zC + rC * Math.sin(ang)]);
        }
        baseSegsTZ.push({
          th0: baseSamples[0][0], z0: baseSamples[0][1],
          th1: baseSamples[halfSamples - 1][0], z1: baseSamples[halfSamples - 1][1],
          arcPoints: baseSamples,
        });
        capSegsTZ.push({
          th0: capSamples[0][0], z0: capSamples[0][1],
          th1: capSamples[halfSamples - 1][0], z1: capSamples[halfSamples - 1][1],
          arcPoints: capSamples,
        });
      }
    } else {
      const m = cell.basePoly.length;
      const radialThickness = Math.abs(rCap - cf.r);
      const capPoly = cylExit
        ? (taperRad === 0
            ? cell.basePoly
            : makeShapePolygon2D(
                cfg.cellShape as Exclude<CellGridShape, 'sketch'>,
                Math.max(MIN_CORE_RADIUS_MM, cell.baseRadius - radialThickness * Math.tan(taperRad)),
                cell.center[0],
                cell.center[1],
                Math.cos((cfg.angleDeg * Math.PI) / 180),
                Math.sin((cfg.angleDeg * Math.PI) / 180),
              ))
        : cell.capPoly;

      for (let k = 0; k < m; k++) {
        const next = (k + 1) % m;
        const [thB0, zB0] = xyToThetaZ(cell.basePoly[k]);
        const [thB1, zB1] = xyToThetaZ(cell.basePoly[next]);
        const [thC0, zC0] = xyToThetaZ(capPoly[k]);
        const [thC1, zC1] = xyToThetaZ(capPoly[next]);
        baseSegsTZ.push({ th0: thB0, z0: zB0, th1: thB1, z1: zB1 });
        capSegsTZ.push({ th0: thC0, z0: zC0, th1: thC1, z1: zC1 });
      }
    }

    const m = baseSegsTZ.length;
    const basePts3D: Point[] = [];
    const capPts3D: Point[] = [];
    let thMin = Infinity, thMax = -Infinity, zCapMin = Infinity, zCapMax = -Infinity;

    for (let k = 0; k < m; k++) {
      basePts3D.push(cylPoint(cf, cf.r, baseSegsTZ[k].th0, baseSegsTZ[k].z0));
      capPts3D.push(cylPoint(cf, rCap, capSegsTZ[k].th0, capSegsTZ[k].z0));
      const s = capSegsTZ[k];
      if (s.arcPoints) {
        for (const [th, zz] of s.arcPoints) {
          if (th < thMin) thMin = th; if (th > thMax) thMax = th;
          if (zz < zCapMin) zCapMin = zz; if (zz > zCapMax) zCapMax = zz;
        }
      } else {
        if (s.th0 < thMin) thMin = s.th0; if (s.th0 > thMax) thMax = s.th0;
        if (s.z0 < zCapMin) zCapMin = s.z0; if (s.z0 > zCapMax) zCapMax = s.z0;
      }
    }

    const vBase = basePts3D.map(p => ed.addVertex(p));
    const vCap = capPts3D.map(p => ed.addVertex(p));
    const eBase: string[] = [];
    const eCap: string[] = [];
    const eVert: string[] = [];
    const cBaseCurves: Curve[] = [];
    const cCapCurves: Curve[] = [];

    for (let k = 0; k < m; k++) {
      const next = (k + 1) % m;
      const bSeg = baseSegsTZ[k];
      const cSeg = capSegsTZ[k];

      let cb: Curve;
      let cc: Curve;
      if (bSeg.arcPoints && cSeg.arcPoints) {
        cb = interpolateClampedCubicCurve(ed.nextGeomId('hb'), bSeg.arcPoints.map(([th, z]) => cylPoint(cf, cf.r, th, z)));
        cc = interpolateClampedCubicCurve(ed.nextGeomId('hc'), cSeg.arcPoints.map(([th, z]) => cylPoint(cf, rCap, th, z)));
      } else {
        const spanCount = Math.max(4, Math.min(12, 4 + Math.ceil(Math.abs(bSeg.th1 - bSeg.th0) / 0.08)));
        cb = buildCylindricalEdgeCurve(ed.nextGeomId('eb'), cf, cf.r, bSeg.th0, bSeg.z0, cf.r, bSeg.th1, bSeg.z1, spanCount);
        cc = buildCylindricalEdgeCurve(ed.nextGeomId('ec'), cf, rCap, cSeg.th0, cSeg.z0, rCap, cSeg.th1, cSeg.z1, spanCount);
      }

      cBaseCurves.push(cb);
      cCapCurves.push(cc);
      eBase.push(ed.addEdge(cb, vBase[k], vBase[next]));
      eCap.push(ed.addEdge(cc, vCap[k], vCap[next]));
      eVert.push(
        isRaised
          ? ed.addEdge(buildLinearCurve(ed.nextGeomId('ev'), basePts3D[k], capPts3D[k]), vBase[k], vCap[k])
          : ed.addEdge(buildLinearCurve(ed.nextGeomId('ev'), capPts3D[k], basePts3D[k]), vCap[k], vBase[k]),
      );
    }

    // Inner loop on hostFace (CW in (x, y) around cf.out * e_r -> reversed base edges).
    const hostHoleCoedges: BrepCoedgeUse[] = [];
    for (let k = m - 1; k >= 0; k--) hostHoleCoedges.push({ edge: eBase[k], sense: 'reversed' });
    ed.appendInnerLoop(targetFace.id, hostHoleCoedges);

    for (let k = 0; k < m; k++) {
      const next = (k + 1) % m;
      const bSeg = baseSegsTZ[k];
      const cSeg = capSegsTZ[k];
      const flatAxial = !bSeg.arcPoints && Math.abs(bSeg.th1 - bSeg.th0) < 1e-10 && Math.abs(cSeg.th1 - cSeg.th0) < 1e-10 && Math.abs(bSeg.th0 - cSeg.th0) < 1e-10;
      const flatZRing = !bSeg.arcPoints && Math.abs(bSeg.z1 - bSeg.z0) < 1e-10 && Math.abs(cSeg.z1 - cSeg.z0) < 1e-10 && Math.abs(bSeg.z0 - cSeg.z0) < 1e-10;

      let surf: Surface;
      let analyticWall: AnalyticSurfaceDescriptor | undefined;

      if (flatAxial || flatZRing) {
        const pB0 = basePts3D[k], pB1 = basePts3D[next], pC0 = capPts3D[k], pC1 = capPts3D[next];
        const loopA = isRaised ? pB0 : pC1;
        const loopB = isRaised ? pB1 : pC0;
        const loopC = isRaised ? pC1 : pB0;
        const uAxis = unit(sub(loopB, loopA));
        const wNormal = unit(cross(uAxis, sub(loopC, loopB)));
        const vAxis = unit(cross(wNormal, uAxis));
        const orig = loopA;
        const corners = [pB0, pB1, pC1, pC0];
        let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
        for (const q of corners) {
          const d = sub(q, orig);
          const uu = dot(d, uAxis), vv = dot(d, vAxis);
          if (uu < u0) u0 = uu; if (uu > u1) u1 = uu;
          if (vv < v0) v0 = vv; if (vv > v1) v1 = vv;
        }
        const arcSagitta = flatZRing
          ? Math.max(cf.r, rCap) * (1 - Math.cos(Math.abs(bSeg.th1 - bSeg.th0) * 0.5)) + 0.1
          : 0.02;
        surf = buildRectPlaneSurface(
          ed.nextGeomId(flatAxial ? 'cwa' : 'cwz'),
          orig,
          uAxis,
          vAxis,
          u0 - arcSagitta,
          u1 + arcSagitta,
          v0 - arcSagitta,
          v1 + arcSagitta,
        );
        analyticWall = analyticPlane(orig, wNormal, uAxis, vAxis);
      } else if (isRaised) {
        surf = buildRuledWallSurface(ed.nextGeomId('cwr'), cBaseCurves[k], cCapCurves[k]);
      } else {
        const revC = reverseCurveDirection(ed.nextGeomId('crc'), cCapCurves[k]);
        const revB = reverseCurveDirection(ed.nextGeomId('crb'), cBaseCurves[k]);
        surf = buildRuledWallSurface(ed.nextGeomId('cwr'), revC, revB);
      }

      const coedges: BrepCoedgeUse[] = isRaised
        ? [
            { edge: eBase[k], sense: 'forward' },
            { edge: eVert[next], sense: 'forward' },
            { edge: eCap[k], sense: 'reversed' },
            { edge: eVert[k], sense: 'reversed' },
          ]
        : [
            { edge: eCap[k], sense: 'reversed' },
            { edge: eVert[k], sense: 'forward' },
            { edge: eBase[k], sense: 'forward' },
            { edge: eVert[next], sense: 'reversed' },
          ];

      ed.addFace(shell.id, {
        id: ed.nextFaceId(),
        surface: surf,
        sense: 'forward',
        name: ed.faceName('wall', ci, k),
        ...(analyticWall ? { analytic: analyticWall } : {}),
        loops: [{ kind: 'outer', uses: coedges }],
      });
    }

    if (cylExit) {
      const exitCoedges: BrepCoedgeUse[] = [];
      for (let k = 0; k < m; k++) exitCoedges.push({ edge: eCap[k], sense: 'forward' });
      ed.appendInnerLoop(cylExit.backFace.id, exitCoedges);
    } else {
      const capPadTh = Math.max(0.02, 0.02 / rCap);
      const capPadZ = 0.05;
      const capOutward: 1 | -1 = cf.out; // Raised outer cap & recessed blind pocket floor BOTH face cf.out!
      const { surface: capSurf, sense: capSense } = buildCylinderPatchSurface(
        ed.nextGeomId('ccs'),
        cf,
        rCap,
        thMin - capPadTh,
        thMax + capPadTh,
        zCapMin - capPadZ,
        zCapMax + capPadZ,
        capOutward,
      );
      const capCoedges: BrepCoedgeUse[] = [];
      for (let k = 0; k < m; k++) capCoedges.push({ edge: eCap[k], sense: 'forward' });
      ed.addFace(shell.id, {
        id: ed.nextFaceId(),
        surface: capSurf,
        sense: capSense,
        name: ed.faceName('cap', ci),
        analytic: analyticCylinder(cf.c, cf.a, rCap, capOutward),
        loops: [{ kind: 'outer', uses: capCoedges }],
      });
    }
  }

  const { brep: resultBrep, addedFaceCount } = ed.build();
  const chk = checkBrep(resultBrep, { strict: true });
  if (!chk.valid) {
    failCellGrid('CELL_GRID_GEOMETRY', `strict B-rep check failed after cylindrical cell grid: ${chk.issues[0] ?? 'invalid B-rep'}`);
  }

  return {
    brep: resultBrep,
    report: {
      surfaceKind: 'cylinder',
      mode: cfg.mode,
      cellShape: cfg.cellShape,
      cellCount: cells.length,
      pitchMM: cfg.pitch,
      cellSizeMM: cfg.cellSize,
      wallWidthMM: cfg.wallWidth,
      depthMM: cylExit ? Math.abs(cf.r - cylExit.rExit) : cfg.depth,
      through: cfg.through,
      draftDeg: cfg.draftDeg,
      marginMM: cfg.margin,
      angleDeg: cfg.angleDeg,
      throughThicknessMM: cylExit ? Math.abs(cf.r - cylExit.rExit) : null,
      addedFaceCount,
      ...makeReportExtraFields(cfg, cells),
    },
  };
}

// ----------------------------------------------------------------------------------------------------
// Smooth General Curved NURBS Face Conformal Cell Grid Builder
// ----------------------------------------------------------------------------------------------------

function buildCurvedNurbsCellGrid(
  brep: Brep,
  targetFace: BrepFace,
  cfg: ResolvedCellGridConfig,
  boundary: CellGridBoundaryRegion | undefined,
  scaleMM: number,
): CellGridResult {
  if (isFacetFace(targetFace)) {
    failCellGrid('CELL_GRID_UNSUPPORTED_FACE', `cell-grid does not support faceted mesh face "${targetFace.id}"`);
  }
  if (cfg.through) {
    failCellGrid('CELL_GRID_UNSUPPORTED_FACE', 'through cut is supported only on planar walls or coaxial cylindrical sleeves');
  }

  const S = targetFace.surface as Surface;
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(S);
  const dU = u1 - u0;
  const dV = v1 - v0;
  const senseSign: 1 | -1 = targetFace.sense === 'forward' ? 1 : -1;
  const dirSign = (cfg.mode === 'raised' ? 1 : -1) * senseSign;
  const signedDepth = dirSign * cfg.depth;

  const ev = surfaceEvaluator(S);
  const d1Into = surfaceD1Into(S);
  const d1Buf = new Float64Array(9);

  // Check surface regularity, absence of collapsed poles/periodic seam inside active loops, and estimate metric lengths.
  const gridN = 16;
  const pGrid: Point[][] = Array.from({ length: gridN + 1 }, () => new Array(gridN + 1));
  const nGrid: Point[][] = Array.from({ length: gridN + 1 }, () => new Array(gridN + 1));

  for (let i = 0; i <= gridN; i++) {
    const u = u0 + (dU * i) / gridN;
    for (let j = 0; j <= gridN; j++) {
      const v = v0 + (dV * j) / gridN;
      d1Into(u, v, d1Buf);
      pGrid[i][j] = [d1Buf[0], d1Buf[1], d1Buf[2]];
      const Su: Point = [d1Buf[3], d1Buf[4], d1Buf[5]];
      const Sv: Point = [d1Buf[6], d1Buf[7], d1Buf[8]];
      const cr = cross(Su, Sv);
      const crLen = len(cr);
      if (!(crLen > 1e-10)) {
        // Could be boundary pole or singularity. Check only inside interior trimmed UV domain later, or fail if whole surface singular.
        nGrid[i][j] = [0, 0, 0];
      } else {
        nGrid[i][j] = scale(cr, 1 / crLen);
      }
    }
  }

  // Build monotone arc-length lookup along middle V and middle U curves.
  const midJ = gridN >> 1;
  const midI = gridN >> 1;
  const sU: number[] = [0];
  for (let i = 1; i <= gridN; i++) sU.push(sU[i - 1] + dist(pGrid[i - 1][midJ], pGrid[i][midJ]));
  const sV: number[] = [0];
  for (let j = 1; j <= gridN; j++) sV.push(sV[j - 1] + dist(pGrid[midI][j - 1], pGrid[midI][j]));
  const totalU = sU[gridN];
  const totalV = sV[gridN];
  if (!(totalU > 0.1 && totalV > 0.1)) {
    failCellGrid('CELL_GRID_UNSUPPORTED_FACE', `curved face "${targetFace.id}" has degenerate arc length along u or v`);
  }

  // Reject closed/periodic seams if endpoints coincide.
  let closesU = true;
  for (let k = 0; k <= 2; k++) {
    const j = Math.floor((gridN * k) / 2);
    if (dist(pGrid[0][j], pGrid[gridN][j]) > 1e-4 * Math.max(1, totalU)) closesU = false;
  }
  let closesV = true;
  for (let k = 0; k <= 2; k++) {
    const i = Math.floor((gridN * k) / 2);
    if (dist(pGrid[i][0], pGrid[i][gridN]) > 1e-4 * Math.max(1, totalV)) closesV = false;
  }
  if (closesU || closesV) {
    failCellGrid('CELL_GRID_UNSUPPORTED_FACE', `general closed-seam non-cylindrical face "${targetFace.id}" is unsupported for cell-grid`);
  }

  // Verify interior surface normals exist cleanly everywhere.
  for (let i = 1; i < gridN; i++) {
    for (let j = 1; j < gridN; j++) {
      if (len(nGrid[i][j]) < 0.5) {
        failCellGrid('CELL_GRID_UNSUPPORTED_FACE', `curved face "${targetFace.id}" contains degenerate or polar interior geometry`);
      }
    }
  }

  const uToMetric = (u: number): number => {
    const frac = Math.max(0, Math.min(1, (u - u0) / dU)) * gridN;
    const idx = Math.min(gridN - 1, Math.floor(frac));
    return sU[idx] + (frac - idx) * (sU[idx + 1] - sU[idx]);
  };
  const vToMetric = (v: number): number => {
    const frac = Math.max(0, Math.min(1, (v - v0) / dV)) * gridN;
    const idx = Math.min(gridN - 1, Math.floor(frac));
    return sV[idx] + (frac - idx) * (sV[idx + 1] - sV[idx]);
  };
  const metricToU = (su: number): number => {
    const clamped = Math.max(0, Math.min(totalU, su));
    let lo = 0;
    while (lo < gridN - 1 && sU[lo + 1] < clamped) lo++;
    const denom = sU[lo + 1] - sU[lo];
    const t = denom > 1e-12 ? (clamped - sU[lo]) / denom : 0;
    return u0 + dU * ((lo + t) / gridN);
  };
  const metricToV = (sv: number): number => {
    const clamped = Math.max(0, Math.min(totalV, sv));
    let lo = 0;
    while (lo < gridN - 1 && sV[lo + 1] < clamped) lo++;
    const denom = sV[lo + 1] - sV[lo];
    const t = denom > 1e-12 ? (clamped - sV[lo]) / denom : 0;
    return v0 + dV * ((lo + t) / gridN);
  };

  // Sample outer/inner loops in (u, v) by projecting 3D curve samples onto S via LM descent!
  const projectPointUV = (p: Point, hintUV: XY | null): XY => {
    let bestU = hintUV ? hintUV[0] : u0 + 0.5 * dU;
    let bestV = hintUV ? hintUV[1] : v0 + 0.5 * dV;
    if (!hintUV) {
      let bestD2 = Infinity;
      for (let i = 0; i <= gridN; i++) {
        for (let j = 0; j <= gridN; j++) {
          const gp = pGrid[i][j];
          const d2 = (gp[0] - p[0]) ** 2 + (gp[1] - p[1]) ** 2 + (gp[2] - p[2]) ** 2;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestU = u0 + (dU * i) / gridN;
            bestV = v0 + (dV * j) / gridN;
          }
        }
      }
    }
    let lambda = 1e-6;
    let q = ev(bestU, bestV);
    let f = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2;
    for (let it = 0; it < 30 && f > 1e-22; it++) {
      d1Into(bestU, bestV, d1Buf);
      const Su: Point = [d1Buf[3], d1Buf[4], d1Buf[5]];
      const Sv: Point = [d1Buf[6], d1Buf[7], d1Buf[8]];
      const r = sub(p, q);
      const g11 = dot(Su, Su), g12 = dot(Su, Sv), g22 = dot(Sv, Sv);
      const r1 = dot(r, Su), r2 = dot(r, Sv);
      const scl = g11 + g22 || 1;
      const d11 = g11 + lambda * scl, d22 = g22 + lambda * scl;
      const det = d11 * d22 - g12 * g12;
      if (Math.abs(det) <= 1e-30) { lambda *= 10; continue; }
      const nu = Math.max(u0, Math.min(u1, bestU + (r1 * d22 - r2 * g12) / det));
      const nv = Math.max(v0, Math.min(v1, bestV + (d11 * r2 - g12 * r1) / det));
      const nq = ev(nu, nv);
      const nf = (nq[0] - p[0]) ** 2 + (nq[1] - p[1]) ** 2 + (nq[2] - p[2]) ** 2;
      if (nf < f) {
        bestU = nu; bestV = nv; q = nq; f = nf;
        lambda = Math.max(1e-12, lambda * 0.1);
      } else {
        lambda *= 10;
      }
    }
    return [bestU, bestV];
  };

  const loopsById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgesById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgesById = new Map(brep.edges.map(e => [e.id, e]));

  let outerMetric: XY[] = [];
  const holesMetric: XY[][] = [];

  for (const lid of targetFace.loops) {
    const lp = loopsById.get(lid);
    if (!lp) continue;
    const rawM: XY[] = [];
    let hint: XY | null = null;
    for (const cid of lp.coedges) {
      const ce = coedgesById.get(cid);
      const ed = ce ? edgesById.get(ce.edge) : undefined;
      if (!ce || !ed) continue;
      const evEdge = curveEvaluator(ed.curve);
      const [et0, et1] = curveDomain(ed.curve);
      const count = 16;
      for (let k = 0; k < count; k++) {
        const s = ce.sense === 'forward' ? k / count : 1 - k / count;
        const p3 = evEdge(et0 + (et1 - et0) * s);
        const uv = projectPointUV(p3, hint);
        hint = uv;
        // Map sense-adjusted coordinates so outer loop always lands CCW in our metric plane:
        // Note: if targetFace.sense === 'reversed', (u, v) runs reversed relative to outward loop,
        // wait — we orientRing2D(rawM, true) anyway! Just map (uToMetric(uv[0]), vToMetric(uv[1])).
        rawM.push([uToMetric(uv[0]), vToMetric(uv[1])]);
      }
    }
    if (lp.kind === 'outer') outerMetric = orientRing2D(rawM, true);
    else {
      const h = orientRing2D(rawM, true);
      if (h.length >= 3) holesMetric.push(h);
    }
  }

  if (outerMetric.length < 3) {
    failCellGrid('CELL_GRID_GEOMETRY', `curved face "${targetFace.id}" has degenerate UV outer loop`);
  }

  const faceMidX = 0.5 * (outerMetric.reduce((m, p) => Math.min(m, p[0]), Infinity) + outerMetric.reduce((m, p) => Math.max(m, p[0]), -Infinity));
  const faceMidY = 0.5 * (outerMetric.reduce((m, p) => Math.min(m, p[1]), Infinity) + outerMetric.reduce((m, p) => Math.max(m, p[1]), -Infinity));
  const reg = makeBoundaryRegionConstraints(boundary, [faceMidX, faceMidY], outerMetric);
  const constraints: BoundaryLoopConstraint[] = [{ outer: outerMetric, holes: holesMetric }, ...reg.constraints];
  const checker = buildBoundaryChecker2D(constraints, cfg.margin + BASE_SAFETY_INSET_MM, Math.max(cfg.cellSize, cfg.pitch) * 2);
  let clipDomain: CurveRegion2[] | null = null;
  if (usesExtendedCellGridPath(cfg)) {
    const faceRegion = polygonConstraintToCurveRegion(outerMetric, holesMetric);
    if (faceRegion) {
      clipDomain = buildInsetClipDomain(faceRegion, reg.curveRegions, cfg.margin + BASE_SAFETY_INSET_MM);
    }
  }
  const cells = generateCellsInChecker(cfg, checker, reg.centerHint, 0, true, clipDomain);

  // Check curvature fold bound: neighboring offset grid points shouldn't flip order!
  for (let i = 0; i < gridN; i++) {
    for (let j = 0; j < gridN; j++) {
      if (len(nGrid[i][j]) < 0.5 || len(nGrid[i + 1][j]) < 0.5 || len(nGrid[i][j + 1]) < 0.5) continue;
      const o00 = add(pGrid[i][j], scale(nGrid[i][j], signedDepth));
      const o10 = add(pGrid[i + 1][j], scale(nGrid[i + 1][j], signedDepth));
      const o01 = add(pGrid[i][j + 1], scale(nGrid[i][j + 1], signedDepth));
      const duOrig = sub(pGrid[i + 1][j], pGrid[i][j]);
      const dvOrig = sub(pGrid[i][j + 1], pGrid[i][j]);
      const duOff = sub(o10, o00);
      const dvOff = sub(o01, o00);
      if (dot(duOrig, duOff) <= 0 || dot(dvOrig, dvOff) <= 0) {
        failCellGrid(
          'CELL_GRID_GEOMETRY',
          `offset depth (${cfg.depth} mm) causes curved surface to fold/self-intersect on face "${targetFace.id}"`,
        );
      }
    }
  }

  const evalOffsetPoint = (u: number, v: number): Point => {
    d1Into(u, v, d1Buf);
    const p: Point = [d1Buf[0], d1Buf[1], d1Buf[2]];
    const Su: Point = [d1Buf[3], d1Buf[4], d1Buf[5]];
    const Sv: Point = [d1Buf[6], d1Buf[7], d1Buf[8]];
    const cr = cross(Su, Sv);
    const l = len(cr);
    if (!(l > 1e-12)) failCellGrid('CELL_GRID_GEOMETRY', `singular normal encountered on curved face "${targetFace.id}"`);
    return add(p, scale(cr, signedDepth / l));
  };

  // Remember: loop winding on S must satisfy targetFace.sense * (dS/du x dS/dv):
  // In metric (su, sv) frame, clockwise around S's local outward normal depends on senseSign!
  // Wait: if senseSign === 1, dS/du x dS/dv points OUTWARD, so CCW in (u, v) is outward-CCW and CW is inner-hole!
  // If senseSign === -1, dS/du x dS/dv points INWARD, so CW in (u, v) is outward-CCW and CCW in (u, v) is inner-hole!
  const shell = brep.shells.find(s => s.faces.includes(targetFace.id));
  if (!shell) failCellGrid('CELL_GRID_GEOMETRY', 'target face shell not found');

  const tol = linearToleranceMM(scaleMM);
  const ed = new DirectBrepEditor(brep, tol);
  const isRaised = cfg.mode === 'raised';
  const metricStepSign = senseSign; // Wait: we will ensure outer boundary runs CCW in (su, sv) or flipped for reversed faces!

  for (let ci = 0; ci < cells.length; ci++) {
    const cell = cells[ci];

    // Divide into m edges (mixed Line+Arc segments, 2 half-circles for 'circle', or m sides for polygons).
    const baseSegMetrics: XY[][] = [];
    const capSegMetrics: XY[][] = [];
    if (cell.baseSegs && cell.baseSegs.length > 0) {
      let bLoop: readonly LineOrArcSeg2[] = cell.baseSegs;
      let cLoop: readonly LineOrArcSeg2[] = cell.capSegs ?? cell.baseSegs;
      if (senseSign === -1) {
        bLoop = bLoop.slice().reverse().map(s => segReverse(s) as LineOrArcSeg2);
        cLoop = cLoop.slice().reverse().map(s => segReverse(s) as LineOrArcSeg2);
      }
      for (let k = 0; k < bLoop.length; k++) {
        const bSeg = bLoop[k];
        const cSeg = cLoop[k];
        const nSamples = bSeg.kind === 'arc'
          ? Math.max(7, Math.min(13, 5 + Math.ceil(Math.abs(bSeg.sweep) / (Math.PI / 6))))
          : 6;
        const bPts: XY[] = [];
        const cPts: XY[] = [];
        for (let s = 0; s < nSamples; s++) {
          const u = s / (nSamples - 1);
          bPts.push(segAt(bSeg, u));
          cPts.push(segAt(cSeg, u));
        }
        baseSegMetrics.push(bPts);
        capSegMetrics.push(cPts);
      }
    } else {
      let baseRing: XY[];
      let capRing: XY[];

      if (cfg.cellShape === 'circle') {
        const [cx, cy] = cell.center;
        baseRing = [];
        capRing = [];
        for (let k = 0; k < 16; k++) {
          const ang = (TWO_PI * k) / 16;
          baseRing.push([cx + cell.baseRadius * Math.cos(ang), cy + cell.baseRadius * Math.sin(ang)]);
          capRing.push([cx + cell.capRadius * Math.cos(ang), cy + cell.capRadius * Math.sin(ang)]);
        }
      } else {
        baseRing = cell.basePoly.slice();
        capRing = cell.capPoly.slice();
      }

      if (senseSign === -1) {
        baseRing = baseRing.slice().reverse();
        capRing = capRing.slice().reverse();
      }

      if (cfg.cellShape === 'circle') {
        baseSegMetrics.push(baseRing.slice(0, 9), [...baseRing.slice(8), baseRing[0]]);
        capSegMetrics.push(capRing.slice(0, 9), [...capRing.slice(8), capRing[0]]);
      } else {
        const mPoly = baseRing.length;
        for (let k = 0; k < mPoly; k++) {
          const next = (k + 1) % mPoly;
          const bSeg: XY[] = [];
          const cSeg: XY[] = [];
          for (let s = 0; s < 6; s++) {
            const t = s / 5;
            bSeg.push([baseRing[k][0] + (baseRing[next][0] - baseRing[k][0]) * t, baseRing[k][1] + (baseRing[next][1] - baseRing[k][1]) * t]);
            cSeg.push([capRing[k][0] + (capRing[next][0] - capRing[k][0]) * t, capRing[k][1] + (capRing[next][1] - capRing[k][1]) * t]);
          }
          baseSegMetrics.push(bSeg);
          capSegMetrics.push(cSeg);
        }
      }
    }

    const m = baseSegMetrics.length;
    const basePts3D = baseSegMetrics.map(seg => {
      const u = metricToU(seg[0][0]);
      const v = metricToV(seg[0][1]);
      return ev(u, v);
    });
    const capPts3D = capSegMetrics.map(seg => {
      const u = metricToU(seg[0][0]);
      const v = metricToV(seg[0][1]);
      return evalOffsetPoint(u, v);
    });

    // Local tight 4x4 clamped bicubic offset patch spanning this cell's UV bounding box!
    let cUMin = Infinity, cUMax = -Infinity, cVMin = Infinity, cVMax = -Infinity;
    for (const seg of capSegMetrics) {
      for (const [sx, sy] of seg) {
        const uu = metricToU(sx), vv = metricToV(sy);
        if (uu < cUMin) cUMin = uu; if (uu > cUMax) cUMax = uu;
        if (vv < cVMin) cVMin = vv; if (vv > cVMax) cVMax = vv;
      }
    }
    const uMargin = Math.max(0.01 * dU, 0.05 * (cUMax - cUMin));
    const vMargin = Math.max(0.01 * dV, 0.05 * (cVMax - cVMin));
    cUMin = Math.max(u0, cUMin - uMargin);
    cUMax = Math.min(u1, cUMax + uMargin);
    cVMin = Math.max(v0, cVMin - vMargin);
    cVMax = Math.min(v1, cVMax + vMargin);

    // 4x4 tensor-product Bezier patch of exact offset points inside [cUMin, cUMax] x [cVMin, cVMax]:
    const offSurf = buildBicubicOffsetPatch(
      ed.nextGeomId('os'),
      cUMin,
      cUMax,
      cVMin,
      cVMax,
      evalOffsetPoint,
    );

    const vBase = basePts3D.map(p => ed.addVertex(p));
    const vCap = capPts3D.map(p => ed.addVertex(p));
    const eBase: string[] = [];
    const eCap: string[] = [];
    const eVert: string[] = [];
    const cBaseCurves: Curve[] = [];
    const cCapCurves: Curve[] = [];

    for (let k = 0; k < m; k++) {
      const next = (k + 1) % m;
      const cb = interpolateClampedCubicCurve(
        ed.nextGeomId('nb'),
        baseSegMetrics[k].map(([sx, sy]) => ev(metricToU(sx), metricToV(sy))),
      );
      const cc = interpolateClampedCubicCurve(
        ed.nextGeomId('nc'),
        capSegMetrics[k].map(([sx, sy]) => evalOffsetPoint(metricToU(sx), metricToV(sy))),
      );
      cBaseCurves.push(cb);
      cCapCurves.push(cc);
      eBase.push(ed.addEdge(cb, vBase[k], vBase[next]));
      eCap.push(ed.addEdge(cc, vCap[k], vCap[next]));
      eVert.push(
        isRaised
          ? ed.addEdge(buildLinearCurve(ed.nextGeomId('nv'), basePts3D[k], capPts3D[k]), vBase[k], vCap[k])
          : ed.addEdge(buildLinearCurve(ed.nextGeomId('nv'), capPts3D[k], basePts3D[k]), vCap[k], vBase[k]),
      );
    }

    const hostHoleCoedges: BrepCoedgeUse[] = [];
    for (let k = m - 1; k >= 0; k--) hostHoleCoedges.push({ edge: eBase[k], sense: 'reversed' });
    ed.appendInnerLoop(targetFace.id, hostHoleCoedges);

    for (let k = 0; k < m; k++) {
      const next = (k + 1) % m;
      const wallSurf = isRaised
        ? buildRuledWallSurface(ed.nextGeomId('nws'), cBaseCurves[k], cCapCurves[k])
        : buildRuledWallSurface(
            ed.nextGeomId('nws'),
            reverseCurveDirection(ed.nextGeomId('nrc'), cCapCurves[k]),
            reverseCurveDirection(ed.nextGeomId('nrb'), cBaseCurves[k]),
          );
      const coedges: BrepCoedgeUse[] = isRaised
        ? [
            { edge: eBase[k], sense: 'forward' },
            { edge: eVert[next], sense: 'forward' },
            { edge: eCap[k], sense: 'reversed' },
            { edge: eVert[k], sense: 'reversed' },
          ]
        : [
            { edge: eCap[k], sense: 'reversed' },
            { edge: eVert[k], sense: 'forward' },
            { edge: eBase[k], sense: 'forward' },
            { edge: eVert[next], sense: 'reversed' },
          ];
      ed.addFace(shell.id, {
        id: ed.nextFaceId(),
        surface: wallSurf,
        sense: 'forward',
        name: ed.faceName('wall', ci, k),
        loops: [{ kind: 'outer', uses: coedges }],
      });
    }

    const capCoedges: BrepCoedgeUse[] = [];
    for (let k = 0; k < m; k++) capCoedges.push({ edge: eCap[k], sense: 'forward' });
    ed.addFace(shell.id, {
      id: ed.nextFaceId(),
      surface: offSurf,
      sense: targetFace.sense,
      name: ed.faceName('cap', ci),
      loops: [{ kind: 'outer', uses: capCoedges }],
    });
  }

  void metricStepSign;
  const { brep: resultBrep, addedFaceCount } = ed.build();
  const chk = checkBrep(resultBrep, { strict: true });
  if (!chk.valid) {
    failCellGrid('CELL_GRID_GEOMETRY', `strict B-rep check failed after curved cell grid: ${chk.issues[0] ?? 'invalid B-rep'}`);
  }

  return {
    brep: resultBrep,
    report: {
      surfaceKind: 'curved',
      mode: cfg.mode,
      cellShape: cfg.cellShape,
      cellCount: cells.length,
      pitchMM: cfg.pitch,
      cellSizeMM: cfg.cellSize,
      wallWidthMM: cfg.wallWidth,
      depthMM: cfg.depth,
      through: false,
      draftDeg: cfg.draftDeg,
      marginMM: cfg.margin,
      angleDeg: cfg.angleDeg,
      throughThicknessMM: null,
      addedFaceCount,
      ...makeReportExtraFields(cfg, cells),
    },
  };
}

/**
 * Exact 4x4 Lagrange-interpolated clamped bicubic Bezier patch [0, 1]^2 over [uMin, uMax] x [vMin, vMax]
 * interpolating exact offset sample points P(u_i, v_j) at t = {0, 1/3, 2/3, 1}.
 */
function buildBicubicOffsetPatch(
  id: string,
  uMin: number,
  uMax: number,
  vMin: number,
  vMax: number,
  evalOffset: (u: number, v: number) => Point,
): Surface {
  // Inverse Bernstein matrix M^{-1} for uniform parameters t = [0, 1/3, 2/3, 1] -> cubic Bezier control points!
  // Computed exactly for cubic Bernstein evaluated at 0, 1/3, 2/3, 1:
  const INV_B: readonly (readonly [number, number, number, number])[] = [
    [1, 0, 0, 0],
    [-5 / 6, 3, -3 / 2, 1 / 3],
    [1 / 3, -3 / 2, 3, -5 / 6],
    [0, 0, 0, 1],
  ];
  const pts: Point[][] = Array.from({ length: 4 }, (_, i) => {
    const u = uMin + ((uMax - uMin) * i) / 3;
    return Array.from({ length: 4 }, (__, j) => {
      const v = vMin + ((vMax - vMin) * j) / 3;
      return evalOffset(u, v);
    });
  });

  // First invert along u per column j, then along v per row i!
  const mid: Point[][] = Array.from({ length: 4 }, () => new Array(4));
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 4; i++) {
      let x = 0, y = 0, z = 0;
      for (let k = 0; k < 4; k++) {
        const w = INV_B[i][k];
        x += w * pts[k][j][0];
        y += w * pts[k][j][1];
        z += w * pts[k][j][2];
      }
      mid[i][j] = [x, y, z];
    }
  }
  const cps: Point[][] = Array.from({ length: 4 }, () => new Array(4));
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      let x = 0, y = 0, z = 0;
      for (let k = 0; k < 4; k++) {
        const w = INV_B[j][k];
        x += w * mid[i][k][0];
        y += w * mid[i][k][1];
        z += w * mid[i][k][2];
      }
      cps[i][j] = [x, y, z];
    }
  }

  return {
    kind: 'surface',
    id,
    degreeU: 3,
    degreeV: 3,
    knotsU: [0, 0, 0, 0, 1, 1, 1, 1],
    knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: cps,
    weights: Array.from({ length: 4 }, () => [1, 1, 1, 1]),
  };
}

// ----------------------------------------------------------------------------------------------------
// Public Entry Point
// ----------------------------------------------------------------------------------------------------

export function cellGridOperation(
  brep: Brep,
  face: BrepFace | string,
  input: CellGridInput,
  scaleMM = 1,
): CellGridResult {
  if (!brep || brep.format !== 'barocss-brep') {
    failCellGrid('CELL_GRID_INPUT', 'target body must be a valid barocss-brep solid');
  }
  const resolvedFace = typeof face === 'string'
    ? brep.faces.find(f => f.name === face || f.id === face)
    : brep.faces.find(f => f.id === face.id);
  if (!resolvedFace) {
    failCellGrid(
      'CELL_GRID_FACES',
      `target face "${typeof face === 'string' ? face : face.id}" was not found on body`,
    );
  }
  const body = brep.bodies.find(b => b.shells.some(sid => brep.shells.find(sh => sh.id === sid)?.faces.includes(resolvedFace.id)));
  if (!body || body.kind !== 'solid') {
    failCellGrid('CELL_GRID_UNSUPPORTED_FACE', 'cell-grid requires a solid body target');
  }
  if (isFacetFace(resolvedFace)) {
    failCellGrid('CELL_GRID_UNSUPPORTED_FACE', `cell-grid does not support faceted mesh face "${resolvedFace.name ?? resolvedFace.id}"`);
  }

  const cfg = resolveCellGridConfig(input);
  const geom = readFaceGeometry(resolvedFace, scaleMM);

  if (geom.kind === 'plane') {
    return buildPlanarCellGrid(brep, resolvedFace, geom, cfg, input.boundary, scaleMM);
  }
  if (geom.kind === 'cylinder') {
    return buildCylindricalCellGrid(brep, resolvedFace, geom, cfg, input.boundary, scaleMM);
  }
  return buildCurvedNurbsCellGrid(brep, resolvedFace, cfg, input.boundary, scaleMM);
}
