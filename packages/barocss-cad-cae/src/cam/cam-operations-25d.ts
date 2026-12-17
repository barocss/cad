// #3744: 2.5D CAM Operations Completion — Face Milling, Helical Boring, Chamfer/Deburr,
// and Dogbone / T-Bone / Holding-Tab Dressups integrated with Z-Map Simulation & Clearance Validation.

import {
  estimateToolpathStats,
  type CamCutParams,
  type CamMove,
  type CamToolSpec,
  type CamToolpath,
  type CamXY2D,
} from './cam-toolpath.js';

export type CamOperationErrorCode =
  | 'TOOL_TOO_LARGE'
  | 'INVALID_TOOL_KIND'
  | 'INVALID_GEOMETRY'
  | 'INVALID_PARAMS'
  | 'SELF_INTERSECTING_OFFSET';

export class CamOperationError extends Error {
  readonly code: CamOperationErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: CamOperationErrorCode,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(`[${code}] ${message}`);
    this.name = 'CamOperationError';
    this.code = code;
    this.details = details;
  }
}

export type CamFacePattern = 'zigzag' | 'offset';

export interface CamFaceOptions {
  /** Closed 2D stock/face boundary polygon in mm (or rectangular bounds via `bounds`). */
  readonly boundary?: readonly CamXY2D[];
  /** Axis-aligned stock bounds `[minX, minY, maxX, maxY]` in mm (used if `boundary` is omitted). */
  readonly bounds?: readonly [number, number, number, number];
  readonly topZMM: number;
  readonly bottomZMM: number;
  /** Facing pattern: `'zigzag'` (raster) or `'offset'` (inward spiral loops). Default: `'zigzag'`. */
  readonly pattern?: CamFacePattern;
  /** Extra lead-in/out overhang beyond the boundary in mm (default: `tool.diameterMM * 0.5`). */
  readonly overhangMM?: number;
  /** Raster angle in degrees for `'zigzag'` pattern (default: 0). */
  readonly rasterAngleDeg?: number;
}

export interface CamHelixHoleSpec {
  readonly center: CamXY2D;
  readonly diameterMM: number;
}

export interface CamHelixBoreOptions {
  /** One or more circular holes to bore helically (each must have `diameterMM > tool.diameterMM`). */
  readonly holes: readonly CamHelixHoleSpec[];
  readonly topZMM: number;
  readonly bottomZMM: number;
  /** Vertical drop per full 360° revolution in mm (default: `Math.min(params.stepdownMM, tool.diameterMM * 0.25)`). */
  readonly pitchMM?: number;
  /** Number of linear segments per 360° revolution (default: 24). */
  readonly segmentsPerTurn?: number;
  /** `'climb'` (CCW inside hole, default) or `'conventional'` (CW inside hole). */
  readonly cutDirection?: 'climb' | 'conventional';
  /** Perform a flat full-circle finishing pass at `bottomZMM` (default: true). */
  readonly finishFloorPass?: boolean;
}

export interface CamDeburrOptions {
  /** 2D edge chain vertices in mm. */
  readonly contour: readonly CamXY2D[];
  /** Whether `contour` forms a closed loop (default: true). */
  readonly closed?: boolean;
  /** Z elevation of the top edge being chamfered in mm. */
  readonly edgeZMM: number;
  /** Horizontal chamfer width in mm (must be > 0 and fit within the chamfer cutter flute). */
  readonly chamferWidthMM: number;
  /** Extra axial tip depth below the chamfer bottom so the tip does not rub (default: 0.5 mm). */
  readonly tipOffsetMM?: number;
  /** `'outside'` (default), `'inside'`, or `'on'`. */
  readonly side?: 'outside' | 'inside' | 'on';
  /** Included chamfer angle in degrees (default: `tool.includedAngleDeg ?? 90`). */
  readonly chamferAngleDeg?: number;
}

export type CamDogboneStyle = 'dogbone' | 't-bone-x' | 't-bone-y';

export interface CamDogboneOptions {
  /** Relief style: `'dogbone'` (45° bisector), `'t-bone-x'` (X-axis), or `'t-bone-y'` (Y-axis). */
  readonly style?: CamDogboneStyle;
  /** Extra radial overcut beyond exact corner tangency in mm (default: 0.05 mm). */
  readonly overcutMM?: number;
  /** Minimum interior turn angle in degrees to classify a vertex as an internal corner (default: 60°). */
  readonly minCornerAngleDeg?: number;
  /** Maximum interior turn angle in degrees (default: 120°). */
  readonly maxCornerAngleDeg?: number;
}

export interface CamGougeExclusionCircle {
  readonly x: number;
  readonly y: number;
  readonly radiusMM: number;
}

export interface CamDogboneResult {
  readonly toolpath: CamToolpath;
  readonly style: CamDogboneStyle;
  readonly reliefCount: number;
  /** Circular relief zones where intentional corner overcut occurs; pass to `simulateCutZMap.ignoreGougeCircles`. */
  readonly reliefZones: readonly CamGougeExclusionCircle[];
}

export interface CamTabOptions {
  /** Number of evenly distributed holding tabs (ignored when `positions` is provided). Default: 4. */
  readonly count?: number;
  /** Explicit 2D XY tab center locations projected onto the bottom cutting loop. */
  readonly positions?: readonly CamXY2D[];
  /** Tab width along the toolpath in mm (must be > 0). */
  readonly widthMM: number;
  /** Tab height above the final bottom Z in mm (must be > 0). */
  readonly heightMM: number;
}

export interface CamTabPlacement {
  readonly x: number;
  readonly y: number;
  readonly topZMM: number;
  readonly widthMM: number;
}

export interface CamTabResult {
  readonly toolpath: CamToolpath;
  readonly tabs: readonly CamTabPlacement[];
}

// ---- Geometry Helpers ----

function assertFiniteNum(val: number, label: string): void {
  if (!Number.isFinite(val)) {
    throw new CamOperationError('INVALID_PARAMS', `${label} must be finite (got ${String(val)})`);
  }
}

function assertPositiveNum(val: number, label: string): void {
  if (!Number.isFinite(val) || !(val > 0)) {
    throw new CamOperationError('INVALID_PARAMS', `${label} must be finite and positive (got ${String(val)})`);
  }
}

function signedArea2D(poly: readonly CamXY2D[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p0 = poly[i];
    const p1 = poly[(i + 1) % poly.length];
    a += p0[0] * p1[1] - p1[0] * p0[1];
  }
  return 0.5 * a;
}

function ensureCCW(poly: readonly CamXY2D[]): CamXY2D[] {
  return signedArea2D(poly) >= 0 ? [...poly] : [...poly].reverse();
}

function computeZLevels(topZ: number, bottomZ: number, stepdown: number): number[] {
  assertFiniteNum(topZ, 'topZMM');
  assertFiniteNum(bottomZ, 'bottomZMM');
  assertPositiveNum(stepdown, 'stepdownMM');
  if (bottomZ >= topZ - 1e-9) return [bottomZ];
  const levels: number[] = [];
  let z = topZ;
  while (z > bottomZ + 1e-9 && levels.length < 10_000) {
    z = Math.max(bottomZ, z - stepdown);
    levels.push(z);
  }
  return levels;
}

function polygonBounds(poly: readonly CamXY2D[]): [number, number, number, number] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of poly) {
    assertFiniteNum(x, 'boundary.x');
    assertFiniteNum(y, 'boundary.y');
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

function validateCommon(tool: CamToolSpec, params: CamCutParams, topZ: number): void {
  assertPositiveNum(tool.diameterMM, 'tool.diameterMM');
  assertFiniteNum(params.safeZMM, 'params.safeZMM');
  if (!(params.safeZMM > topZ)) {
    throw new CamOperationError(
      'INVALID_PARAMS',
      `params.safeZMM (${params.safeZMM}) must be strictly above topZMM (${topZ})`,
    );
  }
  if (params.retractZMM !== undefined) {
    assertFiniteNum(params.retractZMM, 'params.retractZMM');
    if (!(params.retractZMM > topZ)) {
      throw new CamOperationError(
        'INVALID_PARAMS',
        `params.retractZMM (${params.retractZMM}) must be strictly above topZMM (${topZ})`,
      );
    }
  }
  assertPositiveNum(params.feedRateMMPerMin, 'params.feedRateMMPerMin');
  if (params.plungeRateMMPerMin !== undefined) assertPositiveNum(params.plungeRateMMPerMin, 'params.plungeRateMMPerMin');
  if (params.rapidRateMMPerMin !== undefined) assertPositiveNum(params.rapidRateMMPerMin, 'params.rapidRateMMPerMin');
  if (params.stockToLeaveMM !== undefined) {
    assertFiniteNum(params.stockToLeaveMM, 'params.stockToLeaveMM');
    if (params.stockToLeaveMM < 0) {
      throw new CamOperationError('INVALID_PARAMS', 'params.stockToLeaveMM must be non-negative');
    }
  }
}

// ---- 1. Face Milling (`face-2d`) ----

/**
 * Generates a 2.5D stock/surface facing toolpath (`zigzag` raster or concentric `offset` loops)
 * with configurable overhang, stock allowance (`stockToLeaveMM`), and multi-Z stepdowns.
 */
export function generateFaceToolpath2D(
  tool: CamToolSpec,
  params: CamCutParams,
  options: CamFaceOptions,
): CamToolpath {
  validateCommon(tool, params, options.topZMM);
  assertFiniteNum(options.bottomZMM, 'options.bottomZMM');
  assertPositiveNum(params.stepdownMM, 'params.stepdownMM');

  let bounds: [number, number, number, number];
  if (options.boundary && options.boundary.length >= 3) {
    bounds = polygonBounds(options.boundary);
  } else if (options.bounds) {
    const [x0, y0, x1, y1] = options.bounds;
    assertFiniteNum(x0, 'bounds[0]');
    assertFiniteNum(y0, 'bounds[1]');
    assertFiniteNum(x1, 'bounds[2]');
    assertFiniteNum(y1, 'bounds[3]');
    if (x1 <= x0 || y1 <= y0) {
      throw new CamOperationError('INVALID_GEOMETRY', 'Facing bounds must have strictly positive width and height');
    }
    bounds = [x0, y0, x1, y1];
  } else {
    throw new CamOperationError('INVALID_GEOMETRY', 'Facing requires either a 3+ vertex boundary or valid bounds');
  }

  const pattern: CamFacePattern = options.pattern ?? 'zigzag';
  const stockLeave = Math.max(0, params.stockToLeaveMM ?? 0);
  const targetBottomZ = options.bottomZMM + stockLeave;
  if (targetBottomZ > options.topZMM + 1e-9) {
    throw new CamOperationError(
      'INVALID_PARAMS',
      `Effective facing target Z (${targetBottomZ}) exceeds topZMM (${options.topZMM})`,
    );
  }

  const R = 0.5 * tool.diameterMM;
  const overhang = options.overhangMM ?? R;
  assertFiniteNum(overhang, 'options.overhangMM');
  const rasterAngleDeg = options.rasterAngleDeg ?? 0;
  assertFiniteNum(rasterAngleDeg, 'options.rasterAngleDeg');
  if (params.stepoverRatio !== undefined) {
    assertPositiveNum(params.stepoverRatio, 'params.stepoverRatio');
  }
  const stepover = Math.max(0.1, tool.diameterMM * Math.max(0.05, Math.min(1, params.stepoverRatio ?? 0.65)));
  const safeZ = params.safeZMM;
  const retractZ = params.retractZMM ?? Math.min(safeZ, options.topZMM + 2);
  const feed = params.feedRateMMPerMin;
  const plunge = params.plungeRateMMPerMin ?? feed * 0.4;
  const zLevels = computeZLevels(options.topZMM, targetBottomZ, params.stepdownMM);

  const [minX, minY, maxX, maxY] = bounds;
  const moves: CamMove[] = [];

  if (pattern === 'zigzag') {
    const angleRad = (rasterAngleDeg * Math.PI) / 180;
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);
    const cx = 0.5 * (minX + maxX);
    const cy = 0.5 * (minY + maxY);
    const halfW = 0.5 * (maxX - minX);
    const halfH = 0.5 * (maxY - minY);
    // Rotated bounding half-extents
    const extX = Math.abs(halfW * cosA) + Math.abs(halfH * sinA) + overhang;
    const extY = Math.abs(halfW * sinA) + Math.abs(halfH * cosA);
    const toWorld = (lx: number, ly: number): CamXY2D => [
      cx + lx * cosA - ly * sinA,
      cy + lx * sinA + ly * cosA,
    ];

    const yValues: number[] = [];
    for (let ly = -extY; ly <= extY + 1e-6; ly += stepover) {
      yValues.push(Math.min(extY, ly));
    }
    if (yValues.length === 0 || extY - yValues[yValues.length - 1] > 1e-3) {
      yValues.push(extY);
    }

    for (const z of zLevels) {
      for (let i = 0; i < yValues.length; i++) {
        const ly = yValues[i];
        const rev = i % 2 === 1;
        const p0 = toWorld(rev ? extX : -extX, ly);
        const p1 = toWorld(rev ? -extX : extX, ly);
        if (i === 0) {
          const prev = moves.at(-1);
          if (prev && prev.z !== safeZ) moves.push({ kind: 'rapid', x: prev.x, y: prev.y, z: safeZ });
          moves.push({ kind: 'rapid', x: p0[0], y: p0[1], z: safeZ });
          if (retractZ !== safeZ) moves.push({ kind: 'rapid', x: p0[0], y: p0[1], z: retractZ });
          moves.push({ kind: 'plunge', x: p0[0], y: p0[1], z, feedMMPerMin: plunge });
        } else {
          moves.push({ kind: 'feed', x: p0[0], y: p0[1], z, feedMMPerMin: feed });
        }
        moves.push({ kind: 'feed', x: p1[0], y: p1[1], z, feedMMPerMin: feed });
      }
      const last = moves[moves.length - 1];
      moves.push({ kind: 'rapid', x: last.x, y: last.y, z: safeZ });
    }
  } else {
    // Concentric rectangular offset rings from outside inward to cover the full stock top.
    const rings: Array<[number, number, number, number]> = [];
    let x0 = minX - Math.max(0, overhang - R);
    let y0 = minY - Math.max(0, overhang - R);
    let x1 = maxX + Math.max(0, overhang - R);
    let y1 = maxY + Math.max(0, overhang - R);
    while (x0 <= x1 + 1e-6 && y0 <= y1 + 1e-6 && rings.length < 2000) {
      rings.push([x0, y0, x1, y1]);
      if (x1 - x0 <= 2 * stepover && y1 - y0 <= 2 * stepover) {
        const mx = 0.5 * (x0 + x1);
        const my = 0.5 * (y0 + y1);
        if (x1 - x0 > 1e-3 || y1 - y0 > 1e-3) {
          rings.push([mx, my, mx, my]);
        }
        break;
      }
      x0 = Math.min(0.5 * (x0 + x1), x0 + stepover);
      y0 = Math.min(0.5 * (y0 + y1), y0 + stepover);
      x1 = Math.max(0.5 * (x0 + x1), x1 - stepover);
      y1 = Math.max(0.5 * (y0 + y1), y1 - stepover);
    }

    for (const z of zLevels) {
      const firstRing = rings[0];
      moves.push({ kind: 'rapid', x: firstRing[0], y: firstRing[1], z: safeZ });
      if (retractZ !== safeZ) moves.push({ kind: 'rapid', x: firstRing[0], y: firstRing[1], z: retractZ });
      moves.push({ kind: 'plunge', x: firstRing[0], y: firstRing[1], z, feedMMPerMin: plunge });
      for (const [rx0, ry0, rx1, ry1] of rings) {
        moves.push({ kind: 'feed', x: rx0, y: ry0, z, feedMMPerMin: feed });
        if (Math.abs(rx1 - rx0) > 1e-6 || Math.abs(ry1 - ry0) > 1e-6) {
          moves.push({ kind: 'feed', x: rx1, y: ry0, z, feedMMPerMin: feed });
          moves.push({ kind: 'feed', x: rx1, y: ry1, z, feedMMPerMin: feed });
          moves.push({ kind: 'feed', x: rx0, y: ry1, z, feedMMPerMin: feed });
          moves.push({ kind: 'feed', x: rx0, y: ry0, z, feedMMPerMin: feed });
        }
      }
      const last = moves[moves.length - 1];
      moves.push({ kind: 'rapid', x: last.x, y: last.y, z: safeZ });
    }
  }

  return {
    operation: 'face-2d',
    tool,
    params,
    moves,
    stats: estimateToolpathStats(moves, feed, params.rapidRateMMPerMin),
  };
}

// ---- 2. Helical Boring (`helix-bore`) ----

/**
 * Generates a helical interpolation boring toolpath for circular holes strictly larger
 * than the endmill diameter (`hole.diameterMM > tool.diameterMM`).
 */
export function generateHelixBoreToolpath(
  tool: CamToolSpec,
  params: CamCutParams,
  options: CamHelixBoreOptions,
): CamToolpath {
  validateCommon(tool, params, options.topZMM);
  assertFiniteNum(options.bottomZMM, 'options.bottomZMM');
  if (options.holes.length === 0) {
    throw new CamOperationError('INVALID_GEOMETRY', 'Helix bore requires at least one hole');
  }
  if (options.bottomZMM >= options.topZMM - 1e-9) {
    throw new CamOperationError('INVALID_PARAMS', 'Helix bore bottomZMM must be strictly below topZMM');
  }

  const stockLeave = Math.max(0, params.stockToLeaveMM ?? 0);
  const pitch = options.pitchMM ?? Math.min(Math.max(0.2, params.stepdownMM), Math.max(0.2, tool.diameterMM * 0.25));
  assertPositiveNum(pitch, 'options.pitchMM');
  const rawSegsPerTurn = options.segmentsPerTurn ?? 24;
  if (!Number.isFinite(rawSegsPerTurn) || !Number.isInteger(rawSegsPerTurn) || rawSegsPerTurn < 8) {
    throw new CamOperationError(
      'INVALID_PARAMS',
      `options.segmentsPerTurn must be a finite integer >= 8 (got ${String(rawSegsPerTurn)})`,
    );
  }
  const segsPerTurn = rawSegsPerTurn;
  const ccw = (options.cutDirection ?? 'climb') === 'climb';
  const finishFloor = options.finishFloorPass ?? true;
  const safeZ = params.safeZMM;
  const retractZ = params.retractZMM ?? Math.min(safeZ, options.topZMM + 2);
  const feed = params.feedRateMMPerMin;
  const plunge = params.plungeRateMMPerMin ?? feed * 0.5;

  const moves: CamMove[] = [];
  for (let hi = 0; hi < options.holes.length; hi++) {
    const hole = options.holes[hi];
    assertFiniteNum(hole.center[0], `holes[${hi}].center[0]`);
    assertFiniteNum(hole.center[1], `holes[${hi}].center[1]`);
    assertPositiveNum(hole.diameterMM, `holes[${hi}].diameterMM`);

    const helixRadius = 0.5 * (hole.diameterMM - tool.diameterMM) - stockLeave;
    if (!(helixRadius > 1e-4)) {
      throw new CamOperationError(
        'TOOL_TOO_LARGE',
        `Hole #${hi} diameter (${hole.diameterMM} mm) is too small for tool diameter (${tool.diameterMM} mm) + stockToLeave (${stockLeave} mm)`,
        { holeIndex: hi, holeDiameterMM: hole.diameterMM, toolDiameterMM: tool.diameterMM, stockToLeaveMM: stockLeave },
      );
    }

    const [cx, cy] = hole.center;
    const totalDepth = options.topZMM - options.bottomZMM;
    const turns = Math.max(1, Math.ceil(totalDepth / pitch));
    const totalSteps = turns * segsPerTurn;
    const sign = ccw ? 1 : -1;

    // Rapid to hole center at safeZ, then retractZ, then feed radially to helix start on topZ
    moves.push({ kind: 'rapid', x: cx, y: cy, z: safeZ });
    if (retractZ !== safeZ) moves.push({ kind: 'rapid', x: cx, y: cy, z: retractZ });
    moves.push({ kind: 'plunge', x: cx, y: cy, z: options.topZMM, feedMMPerMin: plunge });
    moves.push({ kind: 'feed', x: cx + helixRadius, y: cy, z: options.topZMM, feedMMPerMin: feed });

    for (let s = 1; s <= totalSteps; s++) {
      const frac = s / totalSteps;
      const theta = sign * 2 * Math.PI * turns * frac;
      const z = options.topZMM - totalDepth * frac;
      moves.push({
        kind: 'feed',
        x: cx + helixRadius * Math.cos(theta),
        y: cy + helixRadius * Math.sin(theta),
        z,
        feedMMPerMin: feed,
      });
    }

    if (finishFloor) {
      const baseTheta = sign * 2 * Math.PI * turns;
      for (let s = 1; s <= segsPerTurn; s++) {
        const theta = baseTheta + sign * (2 * Math.PI * s) / segsPerTurn;
        moves.push({
          kind: 'feed',
          x: cx + helixRadius * Math.cos(theta),
          y: cy + helixRadius * Math.sin(theta),
          z: options.bottomZMM,
          feedMMPerMin: feed,
        });
      }
    }

    // Lead off to center before rapid retract so cutter wall does not rub the finished bore
    moves.push({ kind: 'feed', x: cx, y: cy, z: options.bottomZMM, feedMMPerMin: feed });
    moves.push({ kind: 'rapid', x: cx, y: cy, z: safeZ });
  }

  return {
    operation: 'helix-bore',
    tool,
    params,
    moves,
    stats: estimateToolpathStats(moves, feed, params.rapidRateMMPerMin),
  };
}

// ---- 3. Chamfer / Deburr (`deburr`) ----

/**
 * Generates an edge-following chamfer/deburr toolpath for a `chamfer-mill` or `v-bit` tool.
 * Computes exact axial depth `edgeZMM - chamferWidthMM / tan(angle/2) - tipOffsetMM` and
 * lateral tool-centerline offset from the edge.
 */
export function generateDeburrToolpath(
  tool: CamToolSpec,
  params: CamCutParams,
  options: CamDeburrOptions,
): CamToolpath {
  if (tool.kind !== 'chamfer-mill' && tool.kind !== 'v-bit') {
    throw new CamOperationError(
      'INVALID_TOOL_KIND',
      `Deburr requires a 'chamfer-mill' or 'v-bit' tool (got '${tool.kind}')`,
      { toolKind: tool.kind },
    );
  }
  validateCommon(tool, params, options.edgeZMM);
  assertPositiveNum(options.chamferWidthMM, 'options.chamferWidthMM');
  const tipOffset = options.tipOffsetMM ?? 0.5;
  assertFiniteNum(tipOffset, 'options.tipOffsetMM');
  if (tipOffset < 0) {
    throw new CamOperationError('INVALID_PARAMS', 'options.tipOffsetMM must be non-negative');
  }
  const angleDeg = options.chamferAngleDeg ?? tool.includedAngleDeg ?? 90;
  if (!Number.isFinite(angleDeg) || angleDeg <= 10 || angleDeg >= 170) {
    throw new CamOperationError('INVALID_PARAMS', `chamferAngleDeg must be in (10, 170) (got ${angleDeg})`);
  }

  const halfAngleRad = ((angleDeg * 0.5) * Math.PI) / 180;
  const tanHalf = Math.tan(halfAngleRad);
  const tipRadius = Math.max(0, 0.5 * (tool.tipDiameterMM ?? 0));
  const maxCutterRadius = 0.5 * tool.diameterMM;
  // Radial engagement from tool centerline to the top edge: tipRadius + tipOffset * tan(halfAngle) + chamferWidth
  const effectiveRadiusAtEdge = tipRadius + tipOffset * tanHalf + options.chamferWidthMM;
  if (effectiveRadiusAtEdge > maxCutterRadius + 1e-6) {
    throw new CamOperationError(
      'TOOL_TOO_LARGE',
      `Chamfer width (${options.chamferWidthMM} mm) + tip offset (${tipOffset} mm) exceeds cutter radius (${maxCutterRadius} mm)`,
      { chamferWidthMM: options.chamferWidthMM, tipOffsetMM: tipOffset, cutterRadiusMM: maxCutterRadius },
    );
  }

  const closed = options.closed ?? true;
  if (options.contour.length < (closed ? 3 : 2)) {
    throw new CamOperationError('INVALID_GEOMETRY', `Deburr contour requires at least ${closed ? 3 : 2} points`);
  }
  for (let i = 0; i < options.contour.length; i++) {
    assertFiniteNum(options.contour[i][0], `contour[${i}][0]`);
    assertFiniteNum(options.contour[i][1], `contour[${i}][1]`);
  }

  const side = options.side ?? 'outside';
  const offsetMag = tipRadius + tipOffset * tanHalf;
  const delta = side === 'outside' ? offsetMag : side === 'inside' ? -offsetMag : 0;

  let path: CamXY2D[];
  if (closed) {
    const ccw = ensureCCW(options.contour);
    path = Math.abs(delta) < 1e-9 ? ccw : offsetSimpleClosedPolygon(ccw, delta);
    if (path.length < 3) {
      throw new CamOperationError(
        'TOOL_TOO_LARGE',
        'Deburr inward offset collapsed the contour; use a smaller tipOffsetMM or tool',
      );
    }
  } else {
    path = Math.abs(delta) < 1e-9 ? [...options.contour] : offsetOpenPolyline(options.contour, delta);
  }

  const cutZ = options.edgeZMM - (options.chamferWidthMM / tanHalf) - tipOffset;
  const safeZ = params.safeZMM;
  const retractZ = params.retractZMM ?? Math.min(safeZ, options.edgeZMM + 2);
  const feed = params.feedRateMMPerMin;
  const plunge = params.plungeRateMMPerMin ?? feed * 0.4;

  const moves: CamMove[] = [];
  const start = path[0];
  moves.push({ kind: 'rapid', x: start[0], y: start[1], z: safeZ });
  if (retractZ !== safeZ) moves.push({ kind: 'rapid', x: start[0], y: start[1], z: retractZ });
  moves.push({ kind: 'plunge', x: start[0], y: start[1], z: cutZ, feedMMPerMin: plunge });

  const limit = closed ? path.length : path.length - 1;
  for (let i = 1; i <= limit; i++) {
    const p = path[i % path.length];
    moves.push({ kind: 'feed', x: p[0], y: p[1], z: cutZ, feedMMPerMin: feed });
  }
  const end = moves[moves.length - 1];
  moves.push({ kind: 'rapid', x: end.x, y: end.y, z: safeZ });

  return {
    operation: 'deburr',
    tool,
    params,
    moves,
    stats: estimateToolpathStats(moves, feed, params.rapidRateMMPerMin),
  };
}

function offsetSimpleClosedPolygon(polyCCW: readonly CamXY2D[], delta: number): CamXY2D[] {
  const n = polyCCW.length;
  const out: CamXY2D[] = [];
  for (let i = 0; i < n; i++) {
    const prev = polyCCW[(i - 1 + n) % n];
    const curr = polyCCW[i];
    const next = polyCCW[(i + 1) % n];
    const e1x = curr[0] - prev[0], e1y = curr[1] - prev[1];
    const l1 = Math.hypot(e1x, e1y) || 1;
    const e2x = next[0] - curr[0], e2y = next[1] - curr[1];
    const l2 = Math.hypot(e2x, e2y) || 1;
    const n1x = e1y / l1, n1y = -e1x / l1;
    const n2x = e2y / l2, n2y = -e2x / l2;
    const bx = n1x + n2x, by = n1y + n2y;
    const bl = Math.hypot(bx, by);
    if (bl < 1e-9) {
      out.push([curr[0] + n1x * delta, curr[1] + n1y * delta]);
    } else {
      const ux = bx / bl, uy = by / bl;
      const cosHalf = ux * n1x + uy * n1y;
      const miter = Math.abs(cosHalf) > 0.25 ? delta / cosHalf : delta * 2.5 * Math.sign(delta);
      out.push([curr[0] + ux * miter, curr[1] + uy * miter]);
    }
  }
  return signedArea2D(out) > 1e-6 ? out : [];
}

function offsetOpenPolyline(pts: readonly CamXY2D[], delta: number): CamXY2D[] {
  const n = pts.length;
  const out: CamXY2D[] = [];
  for (let i = 0; i < n; i++) {
    if (i === 0) {
      const dx = pts[1][0] - pts[0][0], dy = pts[1][1] - pts[0][1];
      const l = Math.hypot(dx, dy) || 1;
      out.push([pts[0][0] + (dy / l) * delta, pts[0][1] - (dx / l) * delta]);
    } else if (i === n - 1) {
      const dx = pts[n - 1][0] - pts[n - 2][0], dy = pts[n - 1][1] - pts[n - 2][1];
      const l = Math.hypot(dx, dy) || 1;
      out.push([pts[n - 1][0] + (dy / l) * delta, pts[n - 1][1] - (dx / l) * delta]);
    } else {
      const e1x = pts[i][0] - pts[i - 1][0], e1y = pts[i][1] - pts[i - 1][1];
      const l1 = Math.hypot(e1x, e1y) || 1;
      const e2x = pts[i + 1][0] - pts[i][0], e2y = pts[i + 1][1] - pts[i][1];
      const l2 = Math.hypot(e2x, e2y) || 1;
      const n1x = e1y / l1, n1y = -e1x / l1;
      const n2x = e2y / l2, n2y = -e2x / l2;
      const bx = n1x + n2x, by = n1y + n2y;
      const bl = Math.hypot(bx, by);
      if (bl < 1e-9) {
        out.push([pts[i][0] + n1x * delta, pts[i][1] + n1y * delta]);
      } else {
        const ux = bx / bl, uy = by / bl;
        const cosHalf = ux * n1x + uy * n1y;
        const miter = Math.abs(cosHalf) > 0.25 ? delta / cosHalf : delta * 2.5 * Math.sign(delta);
        out.push([pts[i][0] + ux * miter, pts[i][1] + uy * miter]);
      }
    }
  }
  return out;
}

// ---- 4. Dogbone / T-Bone Dressup ----

/**
 * Post-processes a `profile-2d` or `pocket-2d` toolpath by inserting corner overcut reliefs
 * (`dogbone` diagonal 45° or `t-bone-x` / `t-bone-y` axis-aligned) at sharp internal corners
 * so square mating parts fit cleanly. Returns `reliefZones` for gouge-free Z-map simulation.
 */
export function applyDogboneDressup(
  toolpath: CamToolpath,
  options: CamDogboneOptions = {},
): CamDogboneResult {
  if (toolpath.operation !== 'profile-2d' && toolpath.operation !== 'pocket-2d') {
    throw new CamOperationError(
      'INVALID_PARAMS',
      `Dogbone dressup supports 'profile-2d' and 'pocket-2d' toolpaths (got '${toolpath.operation}')`,
    );
  }
  assertPositiveNum(toolpath.tool.diameterMM, 'toolpath.tool.diameterMM');
  const style: CamDogboneStyle = options.style ?? 'dogbone';
  const overcut = options.overcutMM ?? 0.05;
  assertFiniteNum(overcut, 'options.overcutMM');
  if (overcut < 0) {
    throw new CamOperationError('INVALID_PARAMS', `options.overcutMM must be non-negative (got ${overcut})`);
  }
  const minAngle = options.minCornerAngleDeg ?? 60;
  const maxAngle = options.maxCornerAngleDeg ?? 120;
  assertFiniteNum(minAngle, 'options.minCornerAngleDeg');
  assertFiniteNum(maxAngle, 'options.maxCornerAngleDeg');
  if (!(minAngle > 0 && minAngle < 180)) {
    throw new CamOperationError('INVALID_PARAMS', `options.minCornerAngleDeg must be in (0, 180) (got ${minAngle})`);
  }
  if (!(maxAngle > 0 && maxAngle < 180)) {
    throw new CamOperationError('INVALID_PARAMS', `options.maxCornerAngleDeg must be in (0, 180) (got ${maxAngle})`);
  }
  if (minAngle > maxAngle) {
    throw new CamOperationError(
      'INVALID_PARAMS',
      `options.minCornerAngleDeg (${minAngle}) must be <= options.maxCornerAngleDeg (${maxAngle})`,
    );
  }
  const R = 0.5 * toolpath.tool.diameterMM;
  // Exact diagonal overcut to clear a 90° corner: R * (sqrt(2) - 1) + overcut
  const dogboneDist = R * (Math.SQRT2 - 1) + overcut;
  const tboneDist = R + overcut;

  // For pockets and inside profiles, material lies outside the closed toolpath loop so
  // internal corners correspond to convex loop turns (windingSign * cross > 0).
  // For outside profiles, material lies inside the closed loop so convex turns are external
  // workpiece corners (no relief) and only re-entrant/concave notch turns (windingSign * cross < 0)
  // require corner relief.
  const wantSign = toolpath.operation === 'profile-2d' && toolpath.profileSide === 'outside' ? -1 : 1;

  const src = toolpath.moves;
  const out: CamMove[] = [];
  const reliefZones: CamGougeExclusionCircle[] = [];
  const seenZoneKey = new Set<string>();
  let reliefCount = 0;

  const maybeEmitRelief = (
    prev: CamMove,
    curr: CamMove,
    next: CamMove,
    windingSign: number,
  ): void => {
    const v1x = curr.x - prev.x, v1y = curr.y - prev.y;
    const l1 = Math.hypot(v1x, v1y);
    const v2x = next.x - curr.x, v2y = next.y - curr.y;
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < 0.25 || l2 < 0.25) return;

    const u1x = v1x / l1, u1y = v1y / l1;
    const u2x = v2x / l2, u2y = v2y / l2;
    const cross = u1x * u2y - u1y * u2x;
    if (windingSign * cross * wantSign <= 1e-6) return;

    const dotVal = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
    const turnAngleDeg = (Math.acos(dotVal) * 180) / Math.PI;
    if (turnAngleDeg < minAngle || turnAngleDeg > maxAngle) return;

    // Bisector pointing into the material corner apex: direction = u1 - u2 normalized
    const bx = u1x - u2x;
    const by = u1y - u2y;
    const bLen = Math.hypot(bx, by);
    if (bLen < 1e-6) return;

    let rx: number;
    let ry: number;
    if (style === 'dogbone') {
      rx = curr.x + (bx / bLen) * dogboneDist;
      ry = curr.y + (by / bLen) * dogboneDist;
    } else if (style === 't-bone-x') {
      const sx = bx >= 0 ? 1 : -1;
      rx = curr.x + sx * tboneDist;
      ry = curr.y;
    } else {
      const sy = by >= 0 ? 1 : -1;
      rx = curr.x;
      ry = curr.y + sy * tboneDist;
    }

    const feed = curr.feedMMPerMin ?? toolpath.params.feedRateMMPerMin;
    out.push({ kind: 'feed', x: rx, y: ry, z: curr.z, feedMMPerMin: feed });
    out.push({ kind: 'feed', x: curr.x, y: curr.y, z: curr.z, feedMMPerMin: feed });
    reliefCount++;

    const zKey = `${Math.round(rx * 100)},${Math.round(ry * 100)}`;
    if (!seenZoneKey.has(zKey)) {
      seenZoneKey.add(zKey);
      reliefZones.push({ x: rx, y: ry, radiusMM: R + overcut + 0.1 });
    }
  };

  // Partition moves into maximal coplanar cutting chains (start move at Z + subsequent coplanar feed moves)
  let i = 0;
  while (i < src.length) {
    const startMove = src[i];
    if (startMove.kind !== 'plunge' && startMove.kind !== 'feed') {
      out.push(startMove);
      i++;
      continue;
    }

    let end = i;
    while (
      end + 1 < src.length
      && src[end + 1].kind === 'feed'
      && Math.abs(src[end + 1].z - startMove.z) <= 1e-6
    ) {
      end++;
    }

    const chainLen = end - i + 1;
    const isClosed = chainLen >= 4
      && Math.hypot(src[end].x - startMove.x, src[end].y - startMove.y) <= 1e-4;

    if (!isClosed) {
      for (let k = i; k <= end; k++) out.push(src[k]);
      i = end + 1;
      continue;
    }

    // Build deduplicated loop vertices (excluding the closing duplicate of startMove) for winding sign
    const loopVerts: CamXY2D[] = [];
    for (let k = i; k < end; k++) {
      const m = src[k];
      const last = loopVerts.at(-1);
      if (!last || Math.hypot(m.x - last[0], m.y - last[1]) > 1e-6) {
        loopVerts.push([m.x, m.y]);
      }
    }
    const area = loopVerts.length >= 3 ? signedArea2D(loopVerts) : 0;
    if (Math.abs(area) <= 1e-6) {
      for (let k = i; k <= end; k++) out.push(src[k]);
      i = end + 1;
      continue;
    }
    const windingSign = area > 0 ? 1 : -1;

    // Emit start move (plunge or initial feed), then each feed move along the closed loop
    // including the closing vertex at `end` whose outgoing edge is the first non-zero segment from `i`.
    out.push(startMove);
    for (let k = i + 1; k <= end; k++) {
      const curr = src[k];
      out.push(curr);

      // Find nearest preceding distinct vertex in the loop
      let prevIdx = k - 1;
      while (prevIdx > i && Math.hypot(curr.x - src[prevIdx].x, curr.y - src[prevIdx].y) <= 1e-6) {
        prevIdx--;
      }
      const prev = src[prevIdx];

      // Find nearest following distinct vertex in the loop (wrapping from `end` back past `i`)
      let next: CamMove | undefined;
      if (k < end) {
        let nextIdx = k + 1;
        while (nextIdx < end && Math.hypot(src[nextIdx].x - curr.x, src[nextIdx].y - curr.y) <= 1e-6) {
          nextIdx++;
        }
        next = src[nextIdx];
      } else {
        let nextIdx = i + 1;
        while (nextIdx < end && Math.hypot(src[nextIdx].x - curr.x, src[nextIdx].y - curr.y) <= 1e-6) {
          nextIdx++;
        }
        next = src[nextIdx];
      }

      if (next) {
        maybeEmitRelief(prev, curr, next, windingSign);
      }
    }

    i = end + 1;
  }

  return {
    toolpath: {
      ...toolpath,
      moves: out,
      stats: estimateToolpathStats(out, toolpath.params.feedRateMMPerMin, toolpath.params.rapidRateMMPerMin),
    },
    style,
    reliefCount,
    reliefZones,
  };
}

// ---- 5. Holding-Tab Dressup ----

/**
 * Post-processes a `profile-2d` or `pocket-2d` toolpath by lifting the cutter over holding tabs
 * on all Z levels below `minZMM + heightMM`, keeping the workpiece anchored to the stock sheet.
 */
export function applyTabDressup(
  toolpath: CamToolpath,
  options: CamTabOptions,
): CamTabResult {
  if (toolpath.operation !== 'profile-2d' && toolpath.operation !== 'pocket-2d') {
    throw new CamOperationError(
      'INVALID_PARAMS',
      `Tab dressup supports 'profile-2d' and 'pocket-2d' toolpaths (got '${toolpath.operation}')`,
    );
  }
  assertPositiveNum(options.widthMM, 'options.widthMM');
  assertPositiveNum(options.heightMM, 'options.heightMM');

  const moves = toolpath.moves;
  if (moves.length < 2) {
    return { toolpath, tabs: [] };
  }

  const bottomZ = toolpath.stats.minZMM;
  const tabTopZ = Math.min(toolpath.params.safeZMM, bottomZ + options.heightMM);
  const halfTabW = 0.5 * (options.widthMM + toolpath.tool.diameterMM);

  // Collect XY segments at bottomZ to place tabs evenly if explicit positions are not given
  interface SegRef { readonly a: CamXY2D; readonly b: CamXY2D; readonly len: number; readonly cumStart: number }
  const bottomSegs: SegRef[] = [];
  let totalBottomLen = 0;
  for (let i = 1; i < moves.length; i++) {
    const p0 = moves[i - 1];
    const p1 = moves[i];
    if (p1.kind === 'feed' && Math.abs(p0.z - bottomZ) <= 1e-4 && Math.abs(p1.z - bottomZ) <= 1e-4) {
      const l = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      if (l > 1e-6) {
        bottomSegs.push({ a: [p0.x, p0.y], b: [p1.x, p1.y], len: l, cumStart: totalBottomLen });
        totalBottomLen += l;
      }
    }
  }

  const tabCenters: CamXY2D[] = [];
  if (options.positions && options.positions.length > 0) {
    for (const pos of options.positions) {
      assertFiniteNum(pos[0], 'tab.x');
      assertFiniteNum(pos[1], 'tab.y');
      tabCenters.push([pos[0], pos[1]]);
    }
  } else {
    const rawCount = options.count ?? 4;
    if (!Number.isFinite(rawCount) || !Number.isInteger(rawCount) || rawCount < 1) {
      throw new CamOperationError('INVALID_PARAMS', `options.count must be a finite integer >= 1 (got ${String(rawCount)})`);
    }
    const count = rawCount;
    if (totalBottomLen > 1e-6) {
      for (let k = 0; k < count; k++) {
        const targetDist = ((k + 0.5) / count) * totalBottomLen;
        const seg = bottomSegs.find(s => targetDist >= s.cumStart && targetDist <= s.cumStart + s.len) ?? bottomSegs[bottomSegs.length - 1];
        const frac = seg.len > 1e-9 ? (targetDist - seg.cumStart) / seg.len : 0;
        tabCenters.push([
          seg.a[0] + (seg.b[0] - seg.a[0]) * frac,
          seg.a[1] + (seg.b[1] - seg.a[1]) * frac,
        ]);
      }
    }
  }

  const tabs: CamTabPlacement[] = tabCenters.map(([x, y]) => ({
    x,
    y,
    topZMM: tabTopZ,
    widthMM: options.widthMM,
  }));

  if (tabs.length === 0) {
    return { toolpath, tabs: [] };
  }

  const plunge = toolpath.params.plungeRateMMPerMin ?? toolpath.params.feedRateMMPerMin * 0.4;
  const out: CamMove[] = [moves[0]];

  for (let i = 1; i < moves.length; i++) {
    const prev = moves[i - 1];
    const curr = moves[i];
    if (
      curr.kind !== 'feed'
      || Math.abs(prev.z - curr.z) > 1e-4
      || curr.z >= tabTopZ - 1e-4
    ) {
      out.push(curr);
      continue;
    }

    const dx = curr.x - prev.x;
    const dy = curr.y - prev.y;
    const segLen = Math.hypot(dx, dy);
    if (segLen < 1e-6) {
      out.push(curr);
      continue;
    }

    // Find all tab intervals [t0, t1] along this segment
    const intervals: Array<[number, number]> = [];
    for (const tab of tabs) {
      const tProj = ((tab.x - prev.x) * dx + (tab.y - prev.y) * dy) / (segLen * segLen);
      const cx = prev.x + tProj * dx;
      const cy = prev.y + tProj * dy;
      const perpDist = Math.hypot(tab.x - cx, tab.y - cy);
      if (perpDist <= Math.max(0.5, toolpath.tool.diameterMM * 0.5)) {
        const dt = halfTabW / segLen;
        const a = Math.max(0, tProj - dt);
        const b = Math.min(1, tProj + dt);
        if (b > a + 1e-4) intervals.push([a, b]);
      }
    }

    if (intervals.length === 0) {
      out.push(curr);
      continue;
    }

    // Merge overlapping intervals
    intervals.sort((u, v) => u[0] - v[0]);
    const merged: Array<[number, number]> = [intervals[0]];
    for (let k = 1; k < intervals.length; k++) {
      const last = merged[merged.length - 1];
      if (intervals[k][0] <= last[1] + 1e-4) {
        last[1] = Math.max(last[1], intervals[k][1]);
      } else {
        merged.push(intervals[k]);
      }
    }

    const feed = curr.feedMMPerMin ?? toolpath.params.feedRateMMPerMin;
    for (const [t0, t1] of merged) {
      const x0 = prev.x + dx * t0, y0 = prev.y + dy * t0;
      const x1 = prev.x + dx * t1, y1 = prev.y + dy * t1;
      if (t0 > 1e-4) {
        out.push({ kind: 'feed', x: x0, y: y0, z: curr.z, feedMMPerMin: feed });
      }
      // Lift to tabTopZ, traverse across tab, plunge back to curr.z
      out.push({ kind: 'feed', x: x0, y: y0, z: tabTopZ, feedMMPerMin: feed });
      out.push({ kind: 'feed', x: x1, y: y1, z: tabTopZ, feedMMPerMin: feed });
      out.push({ kind: 'plunge', x: x1, y: y1, z: curr.z, feedMMPerMin: plunge });
    }
    const lastEnd = merged[merged.length - 1][1];
    if (lastEnd < 1 - 1e-4) {
      out.push(curr);
    }
  }

  return {
    toolpath: {
      ...toolpath,
      moves: out,
      stats: estimateToolpathStats(out, toolpath.params.feedRateMMPerMin, toolpath.params.rapidRateMMPerMin),
    },
    tabs,
  };
}
