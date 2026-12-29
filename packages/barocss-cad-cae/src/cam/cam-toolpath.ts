// #1561: 2.5D / 3-Axis CAM Toolpath Generator, Stock Z-Map Cut Simulation & ISO/GRBL/LinuxCNC G-Code Post-Processor.
import {
  MM_PER_INCH,
  VALID_WCS_CODES,
  formatPostComment,
  renderPostTemplate,
  resolveOperationCoolant,
  resolvePostConfig,
  sanitizePostComment,
  type CamCoolantMode,
  type CamPostConfig,
  type CamPostConfigOverride,
  type CamPostDialect,
  type CamPostTemplateContext,
  type CamPostUnits,
  type CamWorkCoordinateSystem,
} from './post-processor.js';
import {
  MAX_EXTENDED_WCS_P,
  formatOffsetHeaderComments,
  getEffectiveToolDiameterOffsetMM,
  getEffectiveToolLengthOffsetMM,
  inspectCamOffsetUsage,
  normalizeWcsCode,
  resolveToolOffsetByDiameterRegister,
  resolveToolOffsetByLengthRegister,
  resolveToolOffsetByToolNumber,
  resolveWorkOffset,
  type CamOffsetAssumption,
  type CamOffsetDeclaration,
  type CamOffsetInspectionReport,
  type CamWcsCode,
} from './cam-offset-tables.js';
import {
  validateGCodeAgainstMachine,
  validateToolpathAgainstMachine,
  type CamMachineDefinition,
  type CamMachineViolation,
} from './machine-definition.js';

import {
  assertFinite,
  assertIntegerRange,
  assertPositive,
} from '../internal/validation.js';

const MAX_CAM_Z_LEVELS = 10_000;
const MAX_ZMAP_AXIS = 2_048;
const MAX_ZMAP_CELLS = 1_000_000;

export type CamXY2D = readonly [number, number];
export type CamVec3 = readonly [number, number, number];

export type CamToolKind = 'flat-endmill' | 'ball-nose' | 'bull-nose' | 'drill' | 'chamfer-mill' | 'v-bit';

export interface CamToolSpec {
  readonly number?: number;
  readonly kind: CamToolKind;
  readonly diameterMM: number;
  /** Corner radius for bull-nose endmills in mm (0 for flat, diameter/2 for ball-nose). */
  readonly cornerRadiusMM?: number;
  /** Included tip angle in degrees for chamfer-mill / v-bit tools (default: 90). */
  readonly includedAngleDeg?: number;
  /** Flat tip diameter in mm for chamfer-mill / v-bit tools (default: 0). */
  readonly tipDiameterMM?: number;
  readonly flutes?: number;
  readonly fluteLengthMM?: number;
}

export interface CamCutParams {
  readonly spindleRpm: number;
  readonly feedRateMMPerMin: number;
  readonly plungeRateMMPerMin?: number;
  readonly rapidRateMMPerMin?: number;
  readonly safeZMM: number;
  readonly retractZMM?: number;
  readonly stepdownMM: number;
  /** Stepover as a fraction of tool diameter in (0, 1] (default: 0.4). */
  readonly stepoverRatio?: number;
  readonly stockToLeaveMM?: number;
}

export type CamMoveKind = 'rapid' | 'feed' | 'plunge';

export interface CamMove {
  readonly kind: CamMoveKind;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly feedMMPerMin?: number;
}

export interface CamToolpathStats {
  readonly moveCount: number;
  readonly cuttingLengthMM: number;
  readonly rapidLengthMM: number;
  readonly estimatedTimeSec: number;
  readonly minZMM: number;
  readonly maxZMM: number;
}

export interface CamToolpath {
  readonly operation: 'profile-2d' | 'pocket-2d' | 'drill' | 'surface-lace-3d' | 'face-2d' | 'helix-bore' | 'deburr';
  readonly tool: CamToolSpec;
  readonly params: CamCutParams;
  readonly moves: readonly CamMove[];
  readonly stats: CamToolpathStats;
  /** Optional profile side metadata set by `generateProfileToolpath2D` for downstream dressups. */
  readonly profileSide?: 'outside' | 'inside' | 'on';
  /** Optional internal hole metadata for zero-clearance / helical entry validation (#5449). */
  readonly internalHoles?: readonly CamClearanceHoleSpec[];
}

export interface CamProfileOptions {
  /** Closed 2D contour vertices in mm. */
  readonly contour: readonly CamXY2D[];
  readonly topZMM: number;
  readonly bottomZMM: number;
  /** 'outside' offsets outward, 'inside' offsets inward, 'on' follows contour centerline. */
  readonly side?: 'outside' | 'inside' | 'on';
  /** 'climb' (default) or 'conventional' cutting direction. */
  readonly cutDirection?: 'climb' | 'conventional';
  /** Optional internal circular holes included in this 2.5D operation for clearance checks (#5449). */
  readonly internalHoles?: readonly CamClearanceHoleSpec[];
}

export interface CamPocketOptions {
  /** Closed 2D pocket boundary polygon in mm. */
  readonly boundary: readonly CamXY2D[];
  readonly topZMM: number;
  readonly bottomZMM: number;
  /** Raster angle in degrees (default: 0 = parallel to X axis). */
  readonly rasterAngleDeg?: number;
  /** Add a finishing perimeter contour pass at each Z level (default: true). */
  readonly finishPerimeter?: boolean;
  /** Optional internal circular holes included in this 2.5D operation for clearance checks (#5449). */
  readonly internalHoles?: readonly CamClearanceHoleSpec[];
}

export interface CamDrillOptions {
  readonly holes: readonly CamXY2D[];
  readonly topZMM: number;
  readonly bottomZMM: number;
  /** Optional peck depth in mm; if omitted, plunges in a single pass. */
  readonly peckDepthMM?: number;
  /** Reorder holes by nearest-neighbor to reduce rapid travel (default: true). */
  readonly optimizeOrder?: boolean;
}

export interface CamSurfaceLaceOptions {
  /** XY machining window [minX, minY, maxX, maxY] in mm. */
  readonly bounds: readonly [number, number, number, number];
  /** Target part surface height Z(x, y) in mm. */
  readonly heightFn: (x: number, y: number) => number;
  /** Step along each lace pass in mm (default: tool.diameterMM * 0.25). */
  readonly sampleStepMM?: number;
  /** Scan direction: 'x' (lines parallel to X) or 'y' (lines parallel to Y, default: 'x'). */
  readonly direction?: 'x' | 'y';
  /** Number of radial rings sampled over the tool disk for gouge-free CL calculation (default: 4). */
  readonly toolSampleRings?: number;
}

export interface CamFixtureBox {
  readonly id: string;
  readonly min: CamVec3;
  readonly max: CamVec3;
}

export interface CamToolHolderSpec {
  readonly diameterMM: number;
  readonly lengthMM: number;
  /** Tool projection below the holder face in mm (defaults to tool.fluteLengthMM or 3 * diameterMM). */
  readonly fluteLengthMM?: number;
}

export type CamRapidCollisionTarget =
  | 'stock'
  | 'stock-bottom'
  | 'fixture'
  | 'holder-stock'
  | 'holder-fixture'
  | 'diagonal-rapid-descent'
  | 'zero-clearance-hole';

export interface CamClearanceHoleSpec {
  readonly id?: string;
  readonly center: CamXY2D;
  readonly diameterMM: number;
  /** Optional minimum radial clearance (mm) required for helical/ramp entry (default: strictly > 0 mm). */
  readonly minRadialClearanceMM?: number;
}

export interface CamRapidCollision {
  readonly moveIndex: number;
  readonly target: CamRapidCollisionTarget;
  readonly fixtureId?: string;
  readonly position: CamVec3;
  readonly penetrationMM: number;
  readonly message: string;
}

export interface CamClearanceOptions {
  readonly fixtures?: readonly CamFixtureBox[];
  readonly holder?: CamToolHolderSpec;
  readonly stock?: CamZMapSpec;
  readonly startPosition?: CamVec3;
  readonly clearanceMarginMM?: number;
  readonly flagDiagonalRapidDescent?: boolean;
  /** Optional internal circular holes to check for zero-clearance / oversized milling tools (#5449). */
  readonly holes?: readonly CamClearanceHoleSpec[];
  /** Optional machine definition (#3750) for travel-envelope/feed/spindle validation. */
  readonly machine?: CamMachineDefinition;
}

export interface CamClearanceValidationResult {
  readonly ok: boolean;
  readonly rapidMovesChecked: number;
  readonly collisions: readonly CamRapidCollision[];
  readonly maxPenetrationMM: number;
  readonly machineViolations?: readonly CamMachineViolation[];
}

export interface CamGCodeReplayOptions {
  readonly fixtures?: readonly CamFixtureBox[];
  readonly holder?: CamToolHolderSpec;
  readonly startPosition?: CamVec3;
  readonly clearanceMarginMM?: number;
  readonly dialect?: CamPostDialect;
  readonly postConfig?: CamPostConfig | CamPostConfigOverride;
  readonly units?: CamPostUnits;
  /** Optional machine definition (#3750) for G-code travel-envelope/feed/spindle/ATC validation. */
  readonly machine?: CamMachineDefinition;
  /** Optional multi-tool lookup table (tool number -> spec) switched on `T{n}` / `M6` blocks during replay. */
  readonly toolTable?: ReadonlyMap<number, CamToolSpec> | Readonly<Record<number, CamToolSpec>>;
  /**
   * Optional declarative WCS & tool offset table (#4945). When provided, replay applies declared
   * WCS origins and H/D offsets to compute machine coordinates and flags modal mismatches or
   * undeclared register invocations as `modalErrors`.
   */
  readonly offsets?: CamOffsetDeclaration;
  /**
   * When true, enforces mandatory CNC safety modal post-conditions before motion (`G90`, `G21|G20`,
   * `G17`, `G54..G59` / `G54.1 P1..P48`, and `G43 Hn` after every `Tn M06`/`M6` before any Z move on Fanuc/ATC posts).
   * Always enforced by `emitGatedGCode` (#5449).
   */
  readonly requireSafetyModals?: boolean;
}

export interface CamGCodeSafetyModalAuditResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly modals: {
    readonly hasG90: boolean;
    readonly hasUnits: boolean;
    readonly hasG17: boolean;
    readonly wcs: CamWorkCoordinateSystem | null;
    readonly toolChangeCount: number;
    readonly lengthCompCount: number;
  };
}

export interface CamGCodeValidationResult {
  readonly ok: boolean;
  readonly totalBlocks: number;
  readonly rapidMovesChecked: number;
  readonly feedMovesChecked: number;
  readonly collisions: readonly CamRapidCollision[];
  readonly modalErrors: readonly string[];
  readonly machineViolations?: readonly CamMachineViolation[];
  /** Machine-space motion bounds computed by applying declared WCS + H offsets (#4945). */
  readonly machineBoundsMM?: { readonly min: CamVec3; readonly max: CamVec3 } | null;
  /** Offset declaration inspection report for the replayed G-code (#4945). */
  readonly offsetInspection?: CamOffsetInspectionReport;
  /** Explicit undeclared offset assumptions encountered during replay (#4945). */
  readonly undeclaredAssumptions?: readonly CamOffsetAssumption[];
}

export interface CamZMapSpec {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly stockTopZMM: number;
  readonly stockBottomZMM: number;
  /** Grid resolution along X and Y (default: 80 x 80). */
  readonly nx?: number;
  readonly ny?: number;
  /** Optional reference part height function to detect gouges below the target surface. */
  readonly referenceHeightFn?: (x: number, y: number) => number;
  /** Gouge detection tolerance in mm (default: 0.05 mm). */
  readonly gougeToleranceMM?: number;
  /** Optional fixture keep-out boxes checked during rapid travel. */
  readonly fixtures?: readonly CamFixtureBox[];
  /** Optional tool holder cylinder envelope checked above the flute length. */
  readonly holder?: CamToolHolderSpec;
  /** Penetration threshold for flagging rapid-in-stock collisions (default: 0.05 mm). */
  readonly rapidClearanceToleranceMM?: number;
  /** Allowed over-travel below stockBottomZMM before flagging machine-bed/bottom through-cut (default: 0.05 mm). */
  readonly throughCutAllowanceMM?: number;
  /** Optional 2D circular zones (e.g. dogbone corner reliefs, #3744) excluded from gouge alerts. */
  readonly ignoreGougeCircles?: readonly { readonly x: number; readonly y: number; readonly radiusMM: number }[];
}

export interface CamCutSimulationResult {
  readonly nx: number;
  readonly ny: number;
  readonly cellSizeXMM: number;
  readonly cellSizeYMM: number;
  readonly zGrid: Float64Array;
  readonly initialVolumeMM3: number;
  readonly remainingVolumeMM3: number;
  readonly removedVolumeMM3: number;
  readonly minRemainingZMM: number;
  readonly maxCutDepthMM: number;
  readonly gougeCount: number;
  readonly maxGougeDepthMM: number;
  readonly rapidCollisionCount: number;
  readonly rapidCollisions: readonly CamRapidCollision[];
  readonly stats: CamToolpathStats;
}

export interface CamGCodeOptions {
  readonly programName?: string;
  /** Built-in dialect preset (`fanuc`, `grbl`, `linuxcnc`). Stock Grbl enforces one preinstalled tool. */
  readonly dialect?: CamPostDialect;
  /** Optional data-driven post-processor config or partial override (#3746). */
  readonly postConfig?: CamPostConfig | CamPostConfigOverride;
  /** Optional unit override (`mm` -> G21, `inch` -> G20). */
  readonly units?: CamPostUnits;
  /** Optional active work coordinate system override (`G54`..`G59` or `G54.1 P1`..`P48`, default `G54`). */
  readonly wcs?: CamWorkCoordinateSystem;
  /** Optional declarative WCS & tool offset table (#4945). Single source of truth for WCS code, H/D registers, and comments. */
  readonly offsets?: CamOffsetDeclaration;
  /** Optional cutter radius/diameter compensation modal (`off` default, `left` -> G41 D#, `right` -> G42 D#). */
  readonly cutterComp?: 'off' | 'left' | 'right';
  /** Optional default coolant mode override (`off`, `flood`, `mist`, `both`). */
  readonly coolant?: CamCoolantMode;
  /** Optional per-operation coolant overrides keyed by `toolpath.operation`. */
  readonly coolantOverrides?: Readonly<Record<string, CamCoolantMode>>;
  /** Optional release-gate metadata substituted into header templates (`{policyState}`, `{jobHash}`, `{evidenceHash}`). */
  readonly templateContext?: Partial<Pick<CamPostTemplateContext, 'policyState' | 'jobHash' | 'evidenceHash' | 'notForProduction'>>;
  readonly lineNumbers?: boolean;
  readonly includeComments?: boolean;
  readonly decimals?: number;
}

export interface CamGCodeEmitResult {
  readonly gcode: string;
  readonly activeWcs: CamWcsCode;
  readonly offsetInspection: CamOffsetInspectionReport;
  readonly undeclaredAssumptions: readonly CamOffsetAssumption[];
}

// ---- Feeds, Speeds & Toolpath Stats ----

/** Computes chip load (mm per tooth) from feed rate, RPM, and flute count. */
export function computeChipLoadMM(feedRateMMPerMin: number, spindleRpm: number, flutes: number): number {
  const denom = Math.max(1e-9, spindleRpm * Math.max(1, flutes));
  return feedRateMMPerMin / denom;
}

/** Computes cutting surface speed (m/min) from tool diameter (mm) and spindle RPM. */
export function computeSurfaceSpeedMPerMin(diameterMM: number, spindleRpm: number): number {
  return (Math.PI * Math.max(0, diameterMM) * Math.max(0, spindleRpm)) / 1000;
}

/** Computes travel distances, Z extents, and estimated machining time for a move sequence. */
export function estimateToolpathStats(
  moves: readonly CamMove[],
  defaultFeedMMPerMin: number,
  rapidRateMMPerMin = 6000,
): CamToolpathStats {
  let cuttingLengthMM = 0;
  let rapidLengthMM = 0;
  let estimatedTimeSec = 0;
  let minZMM = Infinity;
  let maxZMM = -Infinity;

  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    if (m.z < minZMM) minZMM = m.z;
    if (m.z > maxZMM) maxZMM = m.z;
    if (i === 0) continue;
    const prev = moves[i - 1];
    const dist = Math.hypot(m.x - prev.x, m.y - prev.y, m.z - prev.z);
    if (m.kind === 'rapid') {
      rapidLengthMM += dist;
      estimatedTimeSec += (dist / Math.max(1, rapidRateMMPerMin)) * 60;
    } else {
      cuttingLengthMM += dist;
      const feed = Math.max(1, m.feedMMPerMin ?? defaultFeedMMPerMin);
      estimatedTimeSec += (dist / feed) * 60;
    }
  }

  return {
    moveCount: moves.length,
    cuttingLengthMM,
    rapidLengthMM,
    estimatedTimeSec,
    minZMM: Number.isFinite(minZMM) ? minZMM : 0,
    maxZMM: Number.isFinite(maxZMM) ? maxZMM : 0,
  };
}

// ---- 2D Polygon Offset & Clipping Helpers ----

function signedArea2D(poly: readonly CamXY2D[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p0 = poly[i], p1 = poly[(i + 1) % poly.length];
    a += p0[0] * p1[1] - p1[0] * p0[1];
  }
  return 0.5 * a;
}

function ensureCCW(poly: readonly CamXY2D[]): CamXY2D[] {
  return signedArea2D(poly) >= 0 ? [...poly] : [...poly].reverse();
}

function pointInPolygon2D(p: CamXY2D, poly: readonly CamXY2D[]): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    if (((yi > p[1]) !== (yj > p[1])) && (p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

function minDistToPolygonEdges2D(p: CamXY2D, poly: readonly CamXY2D[]): number {
  let minD2 = Infinity;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    const abx = b[0] - a[0], aby = b[1] - a[1];
    const l2 = abx * abx + aby * aby;
    const t = l2 > 1e-18 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / l2)) : 0;
    const dx = p[0] - (a[0] + t * abx);
    const dy = p[1] - (a[1] + t * aby);
    const d2 = dx * dx + dy * dy;
    if (d2 < minD2) minD2 = d2;
  }
  return Math.sqrt(minD2);
}

/**
 * Offsets a closed CCW 2D polygon by `delta` mm (+delta = outward, -delta = inward),
 * splitting at all pairwise self-intersections and pruning gouging/reversed branches so
 * narrow channels (< 2*|delta|) split cleanly into valid non-overlapping CCW loops (#4347).
 */
function offsetPolygonsCCW(polyCCW: readonly CamXY2D[], delta: number): CamXY2D[][] {
  const n = polyCCW.length;
  if (n < 3) return [];
  if (Math.abs(delta) < 1e-9) return [[...polyCCW]];

  const raw: CamXY2D[] = [];
  for (let i = 0; i < n; i++) {
    const prev = polyCCW[(i - 1 + n) % n];
    const curr = polyCCW[i];
    const next = polyCCW[(i + 1) % n];

    const e1x = curr[0] - prev[0], e1y = curr[1] - prev[1];
    const l1 = Math.hypot(e1x, e1y) || 1;
    const e2x = next[0] - curr[0], e2y = next[1] - curr[1];
    const l2 = Math.hypot(e2x, e2y) || 1;

    // Outward right-hand normals of CCW edges
    const n1x = e1y / l1, n1y = -e1x / l1;
    const n2x = e2y / l2, n2y = -e2x / l2;

    const bx = n1x + n2x;
    const by = n1y + n2y;
    const bLen = Math.hypot(bx, by);
    if (bLen < 1e-9) {
      raw.push([curr[0] + n1x * delta, curr[1] + n1y * delta]);
      continue;
    }
    const ux = bx / bLen, uy = by / bLen;
    const cosHalf = ux * n1x + uy * n1y;
    const maxMiter = 2.5 * Math.abs(delta);
    const miterLen = Math.abs(cosHalf) > 1e-6 ? Math.abs(delta / cosHalf) : Infinity;
    const crossTurn = (e1x * e2y - e1y * e2x) / (l1 * l2);
    if (miterLen > maxMiter) {
      if (delta > 0 && crossTurn > 0) {
        // Circumscribed circular arc join around convex acute corner so every segment maintains distance >= delta (#4498).
        const a1 = Math.atan2(n1y, n1x);
        const a2 = Math.atan2(n2y, n2x);
        let sweep = a2 - a1;
        while (sweep <= 0) sweep += 2 * Math.PI;
        if (sweep > Math.PI) sweep = Math.PI;
        const steps = Math.max(2, Math.ceil(sweep / (Math.PI / 12)));
        const step = sweep / steps;
        const rOuter = delta / Math.cos(step * 0.5);
        raw.push([curr[0] + n1x * delta, curr[1] + n1y * delta]);
        for (let k = 0; k < steps; k++) {
          const ang = a1 + (k + 0.5) * step;
          raw.push([curr[0] + Math.cos(ang) * rOuter, curr[1] + Math.sin(ang) * rOuter]);
        }
        raw.push([curr[0] + n2x * delta, curr[1] + n2y * delta]);
      } else {
        raw.push([curr[0] + n1x * delta, curr[1] + n1y * delta]);
        raw.push([curr[0] + n2x * delta, curr[1] + n2y * delta]);
      }
    } else {
      const miter = delta / cosHalf;
      raw.push([curr[0] + ux * miter, curr[1] + uy * miter]);
    }
  }

  // Split raw offset segments at every pairwise intersection.
  const m = raw.length;
  const splitParams: number[][] = Array.from({ length: m }, () => [0, 1]);
  const eps = 1e-9;
  for (let i = 0; i < m; i++) {
    const a0 = raw[i], a1 = raw[(i + 1) % m];
    const dax = a1[0] - a0[0], day = a1[1] - a0[1];
    for (let j = i + 1; j < m; j++) {
      // Adjacent edges share an endpoint; skip unless they overlap collinearly.
      if (j === i + 1 || (i === 0 && j === m - 1)) continue;
      const b0 = raw[j], b1 = raw[(j + 1) % m];
      const dbx = b1[0] - b0[0], dby = b1[1] - b0[1];
      const denom = dax * dby - day * dbx;
      if (Math.abs(denom) <= 1e-12) continue;
      const qpx = b0[0] - a0[0], qpy = b0[1] - a0[1];
      const t = (qpx * dby - qpy * dbx) / denom;
      const u = (qpx * day - qpy * dax) / denom;
      if (t >= -eps && t <= 1 + eps && u >= -eps && u <= 1 + eps) {
        const tc = Math.max(0, Math.min(1, t));
        const uc = Math.max(0, Math.min(1, u));
        if (tc > 1e-7 && tc < 1 - 1e-7) splitParams[i].push(tc);
        if (uc > 1e-7 && uc < 1 - 1e-7) splitParams[j].push(uc);
      }
    }
  }

  const absD = Math.abs(delta);
  const distTol = Math.max(1e-4, absD * 1e-4);
  const wantInside = delta < 0;
  interface DirSeg { readonly a: CamXY2D; readonly b: CamXY2D }
  const kept: DirSeg[] = [];
  for (let i = 0; i < m; i++) {
    const a0 = raw[i], a1 = raw[(i + 1) % m];
    const ts = splitParams[i].sort((x, y) => x - y);
    for (let k = 0; k + 1 < ts.length; k++) {
      if (ts[k + 1] - ts[k] <= 1e-7) continue;
      const pA: CamXY2D = [a0[0] + (a1[0] - a0[0]) * ts[k], a0[1] + (a1[1] - a0[1]) * ts[k]];
      const pB: CamXY2D = [a0[0] + (a1[0] - a0[0]) * ts[k + 1], a0[1] + (a1[1] - a0[1]) * ts[k + 1]];
      if (Math.hypot(pB[0] - pA[0], pB[1] - pA[1]) <= 1e-6) continue;
      // Verify 25%, 50%, 75% samples satisfy side & clearance >= |delta| - distTol (zero gouging).
      let ok = true;
      for (const frac of [0.25, 0.5, 0.75]) {
        const sPt: CamXY2D = [pA[0] + (pB[0] - pA[0]) * frac, pA[1] + (pB[1] - pA[1]) * frac];
        if (pointInPolygon2D(sPt, polyCCW) !== wantInside) { ok = false; break; }
        if (minDistToPolygonEdges2D(sPt, polyCCW) < absD - distTol) { ok = false; break; }
      }
      if (ok) kept.push({ a: pA, b: pB });
    }
  }

  if (kept.length < 3) return [];

  // Chain kept directed sub-segments head-to-tail into closed CCW loops.
  const used = new Uint8Array(kept.length);
  const snapTol = 1e-4;
  const loops: CamXY2D[][] = [];
  for (let start = 0; start < kept.length; start++) {
    if (used[start]) continue;
    const chain: CamXY2D[] = [kept[start].a];
    used[start] = 1;
    let cur = kept[start].b;
    let closed = false;
    for (let guard = 0; guard < kept.length + 2; guard++) {
      if (Math.hypot(cur[0] - chain[0][0], cur[1] - chain[0][1]) <= snapTol && chain.length >= 3) {
        closed = true;
        break;
      }
      chain.push(cur);
      let nextIdx = -1;
      let bestD = snapTol;
      for (let j = 0; j < kept.length; j++) {
        if (used[j]) continue;
        const d = Math.hypot(kept[j].a[0] - cur[0], kept[j].a[1] - cur[1]);
        if (d <= bestD) { bestD = d; nextIdx = j; }
      }
      if (nextIdx < 0) break;
      used[nextIdx] = 1;
      cur = kept[nextIdx].b;
    }
    if (closed && chain.length >= 3 && signedArea2D(chain) > 1e-6) {
      loops.push(chain);
    }
  }
  return loops;
}

function buildZLevels(topZ: number, bottomZ: number, stepdown: number): number[] {
  assertFinite(topZ, 'topZ');
  assertFinite(bottomZ, 'bottomZ');
  assertPositive(stepdown, 'stepdown');
  if (bottomZ > topZ) {
    throw new RangeError(`buildZLevels: bottomZ (${bottomZ}) must not exceed topZ (${topZ})`);
  }
  const sd = Math.max(0.05, stepdown);
  if (bottomZ >= topZ - 1e-9) return [bottomZ];
  const estimatedLevels = Math.ceil((topZ - bottomZ) / sd);
  if (estimatedLevels > MAX_CAM_Z_LEVELS) {
    throw new RangeError(`Z-level count (${estimatedLevels}) exceeds safe limit (${MAX_CAM_Z_LEVELS})`);
  }
  const levels: number[] = [];
  let z = topZ;
  while (z > bottomZ + 1e-9 && levels.length < MAX_CAM_Z_LEVELS) {
    z = Math.max(bottomZ, z - sd);
    levels.push(z);
  }
  return levels;
}

/**
 * Generates a 2.5D contour/profile milling toolpath around a closed 2D polygon
 * with tool-radius + stock-to-leave offset, Z stepdowns, and climb/conventional direction.
 */
function validateCamCommon(
  caller: string,
  tool: CamToolSpec,
  params: CamCutParams,
  topZ: number,
  bottomZ: number,
  requireStepdown: boolean,
): void {
  if (!Number.isFinite(tool.diameterMM) || !(tool.diameterMM > 0)) {
    throw new RangeError(`${caller}: tool.diameterMM must be finite and positive (got ${String(tool.diameterMM)})`);
  }
  if (!Number.isFinite(topZ) || !Number.isFinite(bottomZ)) {
    throw new RangeError(`${caller}: topZMM and bottomZMM must be finite`);
  }
  if (!(bottomZ < topZ)) {
    throw new RangeError(
      `${caller}: bottomZMM (${bottomZ}) must be strictly below topZMM (${topZ})`,
    );
  }
  if (!Number.isFinite(params.safeZMM) || !(params.safeZMM > topZ)) {
    throw new RangeError(`${caller}: params.safeZMM (${String(params.safeZMM)}) must be finite and strictly above topZMM (${topZ})`);
  }
  if (params.retractZMM !== undefined && (!Number.isFinite(params.retractZMM) || !(params.retractZMM > topZ))) {
    throw new RangeError(`${caller}: params.retractZMM (${String(params.retractZMM)}) must be finite and strictly above topZMM (${topZ})`);
  }
  if (!Number.isFinite(params.feedRateMMPerMin) || !(params.feedRateMMPerMin > 0)) {
    throw new RangeError(`${caller}: params.feedRateMMPerMin must be finite and positive`);
  }
  if (params.plungeRateMMPerMin !== undefined && (!Number.isFinite(params.plungeRateMMPerMin) || !(params.plungeRateMMPerMin > 0))) {
    throw new RangeError(`${caller}: params.plungeRateMMPerMin must be finite and positive`);
  }
  if (params.rapidRateMMPerMin !== undefined && (!Number.isFinite(params.rapidRateMMPerMin) || !(params.rapidRateMMPerMin > 0))) {
    throw new RangeError(`${caller}: params.rapidRateMMPerMin must be finite and positive`);
  }
  if (requireStepdown && (!Number.isFinite(params.stepdownMM) || !(params.stepdownMM > 0))) {
    throw new RangeError(`${caller}: params.stepdownMM must be finite and positive`);
  }
  if (params.stockToLeaveMM !== undefined && (!Number.isFinite(params.stockToLeaveMM) || params.stockToLeaveMM < 0)) {
    throw new RangeError(`${caller}: params.stockToLeaveMM must be finite and non-negative`);
  }
  if (params.stepoverRatio !== undefined && (!Number.isFinite(params.stepoverRatio) || params.stepoverRatio <= 0 || params.stepoverRatio > 1)) {
    throw new RangeError(`${caller}: params.stepoverRatio must be finite in (0, 1]`);
  }
}

function assertFinitePoints2D(caller: string, label: string, pts: readonly CamXY2D[]): void {
  for (let i = 0; i < pts.length; i++) {
    if (!Number.isFinite(pts[i][0]) || !Number.isFinite(pts[i][1])) {
      throw new RangeError(`${caller}: ${label}[${i}] must have finite XY coordinates`);
    }
  }
}

export function generateProfileToolpath2D(
  tool: CamToolSpec,
  params: CamCutParams,
  options: CamProfileOptions,
): CamToolpath {
  validateCamCommon('generateProfileToolpath2D', tool, params, options.topZMM, options.bottomZMM, true);
  assertFinitePoints2D('generateProfileToolpath2D', 'options.contour', options.contour);
  const side = options.side ?? 'outside';
  const dir = options.cutDirection ?? 'climb';
  const r = 0.5 * tool.diameterMM;
  const stock = Math.max(0, params.stockToLeaveMM ?? 0);
  const delta = side === 'outside' ? (r + stock) : side === 'inside' ? -(r + stock) : 0;

  const ccw = ensureCCW(options.contour);
  const rawLoops = offsetPolygonsCCW(ccw, delta);
  if (rawLoops.length === 0) {
    return {
      operation: 'profile-2d',
      tool,
      params,
      moves: [],
      stats: estimateToolpathStats([], params.feedRateMMPerMin, params.rapidRateMMPerMin),
      profileSide: side,
      ...(options.internalHoles ? { internalHoles: options.internalHoles } : {}),
    };
  }

  // Climb milling: CW around outside, CCW around inside (for CW-spinning M3 spindle).
  const wantCCW = (side === 'inside' && dir === 'climb') || (side === 'outside' && dir === 'conventional');
  const loops = rawLoops.map(loop => (wantCCW ? loop : [...loop].reverse()));

  const safeZ = params.safeZMM;
  const retractZ = params.retractZMM ?? Math.min(safeZ, options.topZMM + 2);
  const feed = params.feedRateMMPerMin;
  const plunge = params.plungeRateMMPerMin ?? feed * 0.4;
  const zLevels = buildZLevels(options.topZMM, options.bottomZMM, params.stepdownMM);

  const moves: CamMove[] = [];
  for (const path of loops) {
    const start = path[0];
    moves.push({ kind: 'rapid', x: start[0], y: start[1], z: safeZ });
    moves.push({ kind: 'rapid', x: start[0], y: start[1], z: retractZ });

    for (const z of zLevels) {
      moves.push({ kind: 'plunge', x: start[0], y: start[1], z, feedMMPerMin: plunge });
      for (let i = 1; i <= path.length; i++) {
        const p = path[i % path.length];
        moves.push({ kind: 'feed', x: p[0], y: p[1], z, feedMMPerMin: feed });
      }
    }
    moves.push({ kind: 'rapid', x: start[0], y: start[1], z: safeZ });
  }

  return {
    operation: 'profile-2d',
    tool,
    params,
    moves,
    stats: estimateToolpathStats(moves, feed, params.rapidRateMMPerMin),
    profileSide: side,
    ...(options.internalHoles ? { internalHoles: options.internalHoles } : {}),
  };
}

/** Intersects horizontal scanline y = yVal with closed 2D polygon edges, returning sorted X intervals. */
function scanlineIntervalsX(poly: readonly CamXY2D[], yVal: number): [number, number][] {
  const xs: number[] = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    if ((a[1] <= yVal && b[1] > yVal) || (b[1] <= yVal && a[1] > yVal)) {
      const t = (yVal - a[1]) / (b[1] - a[1]);
      xs.push(a[0] + t * (b[0] - a[0]));
    }
  }
  xs.sort((a, b) => a - b);
  const intervals: [number, number][] = [];
  for (let i = 0; i + 1 < xs.length; i += 2) {
    if (xs[i + 1] - xs[i] > 1e-6) intervals.push([xs[i], xs[i + 1]]);
  }
  return intervals;
}

/**
 * Generates a 2.5D pocket clearing toolpath (multi-pass Z-level zigzag raster clearing
 * clipped inside the tool-radius-inset pocket boundary + optional finishing perimeter pass).
 */
export function generatePocketToolpath2D(
  tool: CamToolSpec,
  params: CamCutParams,
  options: CamPocketOptions,
): CamToolpath {
  validateCamCommon('generatePocketToolpath2D', tool, params, options.topZMM, options.bottomZMM, true);
  assertFinitePoints2D('generatePocketToolpath2D', 'options.boundary', options.boundary);
  if (options.rasterAngleDeg !== undefined && !Number.isFinite(options.rasterAngleDeg)) {
    throw new RangeError('generatePocketToolpath2D: options.rasterAngleDeg must be finite');
  }
  const r = 0.5 * tool.diameterMM;
  const stock = Math.max(0, params.stockToLeaveMM ?? 0);
  const insetLoops = offsetPolygonsCCW(ensureCCW(options.boundary), -(r + stock));
  if (insetLoops.length === 0) {
    return {
      operation: 'pocket-2d',
      tool,
      params,
      moves: [],
      stats: estimateToolpathStats([], params.feedRateMMPerMin, params.rapidRateMMPerMin),
      ...(options.internalHoles ? { internalHoles: options.internalHoles } : {}),
    };
  }

  const angleRad = ((options.rasterAngleDeg ?? 0) * Math.PI) / 180;
  const cosA = Math.cos(angleRad), sinA = Math.sin(angleRad);
  const toLocal = ([x, y]: CamXY2D): CamXY2D => [x * cosA + y * sinA, -x * sinA + y * cosA];
  const toWorld = (lx: number, ly: number): CamXY2D => [lx * cosA - ly * sinA, lx * sinA + ly * cosA];

  const stepover = Math.max(0.1, tool.diameterMM * Math.max(0.05, Math.min(1, params.stepoverRatio ?? 0.4)));
  const safeZ = params.safeZMM;
  const retractZ = params.retractZMM ?? Math.min(safeZ, options.topZMM + 2);
  const feed = params.feedRateMMPerMin;
  const plunge = params.plungeRateMMPerMin ?? feed * 0.4;
  const zLevels = buildZLevels(options.topZMM, options.bottomZMM, params.stepdownMM);
  const finishPerim = options.finishPerimeter ?? true;

  const moves: CamMove[] = [];
  const enterStroke = (xy: CamXY2D, z: number) => {
    const prev = moves.at(-1);
    if (prev && prev.z !== safeZ) moves.push({ kind: 'rapid', x: prev.x, y: prev.y, z: safeZ });
    moves.push({ kind: 'rapid', x: xy[0], y: xy[1], z: safeZ });
    if (retractZ !== safeZ) moves.push({ kind: 'rapid', x: xy[0], y: xy[1], z: retractZ });
    moves.push({ kind: 'plunge', x: xy[0], y: xy[1], z, feedMMPerMin: plunge });
  };

  for (const insetPoly of insetLoops) {
    const localPoly = insetPoly.map(toLocal);
    let minY = Infinity, maxY = -Infinity;
    for (const [, y] of localPoly) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    // Short links are only defensible for convex offsets: a chord between
    // separate raster spans of a concave pocket can cross retained stock.
    const convexInset = insetPoly.every((p, i) => {
      const a = insetPoly[(i + 1) % insetPoly.length], b = insetPoly[(i + 2) % insetPoly.length];
      return (a[0] - p[0]) * (b[1] - a[1]) - (a[1] - p[1]) * (b[0] - a[0]) >= -1e-9;
    });

    const rowsPerLevel = maxY - minY > 2e-4
      ? Math.floor((maxY - minY - 2e-4) / stepover) + 1
      : 0;
    if (rowsPerLevel > 20_000 || rowsPerLevel * zLevels.length > 200_000) {
      throw new RangeError(
        `generatePocketToolpath2D: raster scanline budget exceeded (${rowsPerLevel} rows/level × ${zLevels.length} Z levels)`,
      );
    }

    for (const z of zLevels) {
      for (let rowIdx = 0; rowIdx < rowsPerLevel; rowIdx++) {
        const y = minY + 1e-4 + rowIdx * stepover;
        const intervals = scanlineIntervalsX(localPoly, y);
        const reverse = rowIdx % 2 === 1;
        const ordered = reverse ? [...intervals].reverse() : intervals;
        for (const [x0, x1] of ordered) {
          const pStart = toWorld(reverse ? x1 : x0, y);
          const pEnd = toWorld(reverse ? x0 : x1, y);
          const prev = moves.at(-1);
          const keepDown = convexInset && prev && Math.abs(prev.z - z) <= 1e-6
            && Math.hypot(pStart[0] - prev.x, pStart[1] - prev.y) <= stepover * 2.2;
          if (keepDown) moves.push({ kind: 'feed', x: pStart[0], y: pStart[1], z, feedMMPerMin: feed });
          else enterStroke(pStart, z);
          moves.push({ kind: 'feed', x: pEnd[0], y: pEnd[1], z, feedMMPerMin: feed });
        }
      }

      if (finishPerim) {
        enterStroke(insetPoly[0], z);
        for (let i = 1; i <= insetPoly.length; i++) {
          const pt = insetPoly[i % insetPoly.length];
          moves.push({ kind: 'feed', x: pt[0], y: pt[1], z, feedMMPerMin: feed });
        }
      }
    }
  }

  if (moves.length > 0) {
    const last = moves[moves.length - 1];
    moves.push({ kind: 'rapid', x: last.x, y: last.y, z: safeZ });
  }

  return {
    operation: 'pocket-2d',
    tool,
    params,
    moves,
    stats: estimateToolpathStats(moves, feed, params.rapidRateMMPerMin),
    ...(options.internalHoles ? { internalHoles: options.internalHoles } : {}),
  };
}

/**
 * Generates a drilling / peck-drilling toolpath over a set of 2D hole centers,
 * with optional nearest-neighbor ordering to minimize rapid air-cut travel.
 */
export function generateDrillToolpath(
  tool: CamToolSpec,
  params: CamCutParams,
  options: CamDrillOptions,
): CamToolpath {
  validateCamCommon('generateDrillToolpath', tool, params, options.topZMM, options.bottomZMM, false);
  assertFinitePoints2D('generateDrillToolpath', 'options.holes', options.holes);
  const remaining = [...options.holes];
  const ordered: CamXY2D[] = [];
  if (options.optimizeOrder ?? true) {
    let curX = 0, curY = 0;
    while (remaining.length > 0) {
      let bestIdx = 0;
      let bestD2 = Infinity;
      for (let i = 0; i < remaining.length; i++) {
        const d2 = (remaining[i][0] - curX) ** 2 + (remaining[i][1] - curY) ** 2;
        if (d2 < bestD2) { bestD2 = d2; bestIdx = i; }
      }
      const next = remaining.splice(bestIdx, 1)[0];
      ordered.push(next);
      curX = next[0];
      curY = next[1];
    }
  } else {
    ordered.push(...remaining);
  }

  const safeZ = params.safeZMM;
  const retractZ = params.retractZMM ?? Math.min(safeZ, options.topZMM + 2);
  const plunge = params.plungeRateMMPerMin ?? params.feedRateMMPerMin * 0.4;
  assertFinite(options.topZMM, 'options.topZMM');
  assertFinite(options.bottomZMM, 'options.bottomZMM');
  if (options.peckDepthMM !== undefined) assertFinite(options.peckDepthMM, 'options.peckDepthMM');
  const peck = options.peckDepthMM && options.peckDepthMM > 0 ? options.peckDepthMM : null;
  if (peck && Math.ceil((options.topZMM - options.bottomZMM) / peck) > MAX_CAM_Z_LEVELS) {
    throw new RangeError(`Peck drill cycle count exceeds safe limit (${MAX_CAM_Z_LEVELS})`);
  }
  const moves: CamMove[] = [];

  for (const [hx, hy] of ordered) {
    moves.push({ kind: 'rapid', x: hx, y: hy, z: safeZ });
    moves.push({ kind: 'rapid', x: hx, y: hy, z: retractZ });
    if (peck && options.topZMM - options.bottomZMM > peck) {
      let curDepth = options.topZMM;
      while (curDepth > options.bottomZMM + 1e-9) {
        const nextDepth = Math.max(options.bottomZMM, curDepth - peck);
        moves.push({ kind: 'plunge', x: hx, y: hy, z: nextDepth, feedMMPerMin: plunge });
        moves.push({ kind: 'rapid', x: hx, y: hy, z: retractZ });
        curDepth = nextDepth;
      }
    } else {
      moves.push({ kind: 'plunge', x: hx, y: hy, z: options.bottomZMM, feedMMPerMin: plunge });
      moves.push({ kind: 'rapid', x: hx, y: hy, z: retractZ });
    }
    moves.push({ kind: 'rapid', x: hx, y: hy, z: safeZ });
  }

  return {
    operation: 'drill',
    tool,
    params,
    moves,
    stats: estimateToolpathStats(moves, plunge, params.rapidRateMMPerMin),
  };
}

/**
 * Returns the vertical offset >= 0 of the tool cutting bottom at radial distance `d` from tool center
 * relative to the tool tip (zTip = 0 at d = 0).
 */
function toolProfileHeight(tool: CamToolSpec, d: number): number {
  const R = 0.5 * tool.diameterMM;
  if (d > R + 1e-9) return Infinity;
  if (tool.kind === 'ball-nose') {
    return R - Math.sqrt(Math.max(0, R * R - d * d));
  }
  if (tool.kind === 'bull-nose') {
    const cr = Math.max(0, Math.min(R, tool.cornerRadiusMM ?? R * 0.25));
    const flatR = R - cr;
    if (d <= flatR) return 0;
    const dr = d - flatR;
    return cr - Math.sqrt(Math.max(0, cr * cr - dr * dr));
  }
  if (tool.kind === 'chamfer-mill' || tool.kind === 'v-bit') {
    const tipR = Math.max(0, 0.5 * (tool.tipDiameterMM ?? 0));
    if (d <= tipR) return 0;
    const halfRad = (((tool.includedAngleDeg ?? 90) * 0.5) * Math.PI) / 180;
    const tanHalf = Math.max(1e-3, Math.tan(halfRad));
    return (d - tipR) / tanHalf;
  }
  return 0; // flat-endmill / drill
}

const MAX_LACE_TOOL_SAMPLE_RINGS = 128;
const MAX_LACE_PASSES = 20_000;
const MAX_LACE_SAMPLES = 250_000;
const MAX_LACE_FOOTPRINT_EVALS = 50_000_000;

/**
 * Generates a 3-axis parallel-lace surface finishing toolpath over `bounds` for an arbitrary
 * 3D surface `heightFn(x, y)`, computing gouge-free cutter-location (CL) Z heights across
 * the tool footprint disk for flat, ball-nose, or bull-nose endmills.
 */
export function generateSurfaceLaceToolpath3D(
  tool: CamToolSpec,
  params: CamCutParams,
  options: CamSurfaceLaceOptions,
): CamToolpath {
  if (!(Number.isFinite(tool.diameterMM) && tool.diameterMM > 0)) {
    throw new RangeError(`generateSurfaceLaceToolpath3D: tool.diameterMM must be finite and > 0 (got ${tool.diameterMM})`);
  }
  if (!(Number.isFinite(params.feedRateMMPerMin) && params.feedRateMMPerMin > 0)) {
    throw new RangeError('generateSurfaceLaceToolpath3D: params.feedRateMMPerMin must be finite and > 0');
  }
  if (
    params.rapidRateMMPerMin !== undefined
    && !(Number.isFinite(params.rapidRateMMPerMin) && params.rapidRateMMPerMin > 0)
  ) {
    throw new RangeError('generateSurfaceLaceToolpath3D: params.rapidRateMMPerMin must be finite and > 0');
  }
  if (!Number.isFinite(params.safeZMM)) {
    throw new RangeError('generateSurfaceLaceToolpath3D: params.safeZMM must be finite');
  }
  const [minX, minY, maxX, maxY] = options.bounds;
  if (
    !Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)
    || maxX < minX || maxY < minY
  ) {
    throw new RangeError('generateSurfaceLaceToolpath3D: options.bounds must be finite with max >= min');
  }
  if (options.sampleStepMM !== undefined && !(Number.isFinite(options.sampleStepMM) && options.sampleStepMM > 0)) {
    throw new RangeError('generateSurfaceLaceToolpath3D: options.sampleStepMM must be finite and > 0');
  }
  if (
    options.toolSampleRings !== undefined
    && (!Number.isFinite(options.toolSampleRings) || options.toolSampleRings < 1 || options.toolSampleRings > MAX_LACE_TOOL_SAMPLE_RINGS)
  ) {
    throw new RangeError(
      `generateSurfaceLaceToolpath3D: options.toolSampleRings (${options.toolSampleRings}) must be finite and within [1, ${MAX_LACE_TOOL_SAMPLE_RINGS}]`,
    );
  }
  const R = 0.5 * tool.diameterMM;
  const stock = Math.max(0, params.stockToLeaveMM ?? 0);
  const stepover = Math.max(0.1, tool.diameterMM * Math.max(0.05, Math.min(1, params.stepoverRatio ?? 0.25)));
  const sampleStep = Math.max(0.1, options.sampleStepMM ?? tool.diameterMM * 0.25);
  const rings = Math.max(1, Math.floor(options.toolSampleRings ?? 12));
  const dir = options.direction ?? 'x';

  const primaryStart = dir === 'x' ? minY : minX;
  const primaryEnd = dir === 'x' ? maxY : maxX;
  const secStart = dir === 'x' ? minX : minY;
  const secEnd = dir === 'x' ? maxX : maxY;
  const numPasses = Math.floor((primaryEnd - primaryStart + 1e-6) / stepover) + 1;
  const samplesPerPass = Math.floor((secEnd - secStart + 1e-6) / sampleStep) + 1;
  const totalSamples = numPasses * samplesPerPass;
  if (
    !Number.isFinite(totalSamples)
    || numPasses > MAX_LACE_PASSES
    || totalSamples > MAX_LACE_SAMPLES
  ) {
    throw new RangeError(
      `generateSurfaceLaceToolpath3D: scan budget exceeded (${numPasses} passes × ${samplesPerPass} samples = ${totalSamples}; max passes ${MAX_LACE_PASSES}, max samples ${MAX_LACE_SAMPLES})`,
    );
  }

  // Precompute disk sample offsets (dx, dy, toolBottomOffset) for gouge-free CL height evaluation (#4371).
  // Parameterize curved ball-nose / bull-nose corner profiles uniformly in angle theta in (0, pi/2]
  // rather than uniformly in radius r so steep rim regions (r -> R, dh/dr -> inf) have tight vertical spacing.
  const radii: number[] = [];
  if (tool.kind === 'ball-nose') {
    for (let ri = 1; ri <= rings; ri++) {
      const theta = (0.5 * Math.PI * ri) / rings;
      radii.push(R * Math.sin(theta));
    }
  } else if (tool.kind === 'bull-nose') {
    const cr = Math.max(0, Math.min(R, tool.cornerRadiusMM ?? R * 0.25));
    const flatR = R - cr;
    const flatRings = flatR > 1e-6 ? Math.max(2, Math.round((rings * flatR) / R)) : 0;
    const cornerRings = Math.max(4, rings - flatRings);
    for (let ri = 1; ri <= flatRings; ri++) radii.push((flatR * ri) / flatRings);
    for (let ri = 1; ri <= cornerRings; ri++) {
      const theta = (0.5 * Math.PI * ri) / cornerRings;
      radii.push(flatR + cr * Math.sin(theta));
    }
  } else {
    for (let ri = 1; ri <= rings; ri++) radii.push((R * ri) / rings);
  }
  const footprint: [number, number, number][] = [[0, 0, 0]];
  for (let ri = 0; ri < radii.length; ri++) {
    const rad = Math.min(R, radii[ri]);
    const hOff = toolProfileHeight(tool, rad);
    const count = Math.max(12, Math.min(96, Math.round(16 * (ri + 1) * (rad / Math.max(1e-6, R))) + 8));
    for (let k = 0; k < count; k++) {
      const ang = (2 * Math.PI * k) / count;
      footprint.push([rad * Math.cos(ang), rad * Math.sin(ang), hOff]);
    }
  }

  if (totalSamples * footprint.length > MAX_LACE_FOOTPRINT_EVALS) {
    throw new RangeError(
      `generateSurfaceLaceToolpath3D: footprint evaluation budget exceeded (${totalSamples} samples × ${footprint.length} footprint points > ${MAX_LACE_FOOTPRINT_EVALS})`,
    );
  }

  const evalGougeFreeZ = (cx: number, cy: number): number => {
    let clZ = -Infinity;
    let bestDx = 0;
    let bestDy = 0;
    for (let i = 0; i < footprint.length; i++) {
      const [dx, dy, hOff] = footprint[i];
      const sx = Math.max(minX, Math.min(maxX, cx + dx));
      const sy = Math.max(minY, Math.min(maxY, cy + dy));
      const reqZ = options.heightFn(sx, sy) + stock - hOff;
      if (reqZ > clZ) {
        clZ = reqZ;
        bestDx = dx;
        bestDy = dy;
      }
    }
    // Continuous local 2D disk refinement around the worst discrete footprint contact to resolve
    // sharp vertical steps and curved rim tangencies within <= 0.005 mm (#4371).
    let step = (R / Math.max(4, rings)) * 1.25;
    for (let iter = 0; iter < 7 && step > 1e-4; iter++) {
      let curBestDx = bestDx;
      let curBestDy = bestDy;
      for (let ix = -2; ix <= 2; ix++) {
        for (let iy = -2; iy <= 2; iy++) {
          if (ix === 0 && iy === 0) continue;
          let dx = bestDx + ix * step;
          let dy = bestDy + iy * step;
          const d = Math.hypot(dx, dy);
          if (d > R) {
            const sc = (R - 1e-7) / d;
            dx *= sc;
            dy *= sc;
          }
          const sx = Math.max(minX, Math.min(maxX, cx + dx));
          const sy = Math.max(minY, Math.min(maxY, cy + dy));
          const rad = Math.hypot(dx, dy);
          const reqZ = options.heightFn(sx, sy) + stock - toolProfileHeight(tool, rad);
          if (reqZ > clZ) {
            clZ = reqZ;
            curBestDx = dx;
            curBestDy = dy;
          }
        }
      }
      bestDx = curBestDx;
      bestDy = curBestDy;
      step *= 0.45;
    }
    return clZ;
  };

  const safeZ = params.safeZMM;
  const feed = params.feedRateMMPerMin;
  const plunge = params.plungeRateMMPerMin ?? feed * 0.4;
  const moves: CamMove[] = [];

  for (let passIdx = 0; passIdx < numPasses; passIdx++) {
    const pv = Math.min(primaryEnd, primaryStart + passIdx * stepover);
    const reverse = passIdx % 2 === 1;
    const pts: CamVec3[] = [];
    for (let si = 0; si < samplesPerPass; si++) {
      const sv = Math.min(secEnd, secStart + si * sampleStep);
      const x = dir === 'x' ? sv : pv;
      const y = dir === 'x' ? pv : sv;
      pts.push([x, y, evalGougeFreeZ(x, y)]);
    }
    if (reverse) pts.reverse();
    if (pts.length === 0) continue;

    if (moves.length === 0) {
      moves.push({ kind: 'rapid', x: pts[0][0], y: pts[0][1], z: safeZ });
      moves.push({ kind: 'plunge', x: pts[0][0], y: pts[0][1], z: pts[0][2], feedMMPerMin: plunge });
    } else {
      moves.push({ kind: 'feed', x: pts[0][0], y: pts[0][1], z: pts[0][2], feedMMPerMin: feed });
    }
    for (let i = 1; i < pts.length; i++) {
      moves.push({ kind: 'feed', x: pts[i][0], y: pts[i][1], z: pts[i][2], feedMMPerMin: feed });
    }
  }

  if (moves.length > 0) {
    const last = moves[moves.length - 1];
    moves.push({ kind: 'rapid', x: last.x, y: last.y, z: safeZ });
  }

  return {
    operation: 'surface-lace-3d',
    tool,
    params,
    moves,
    stats: estimateToolpathStats(moves, feed, params.rapidRateMMPerMin),
  };
}

// ---- 3-Axis Stock Z-Map Cut Simulation ----

function resolveFluteLengthMM(tool: CamToolSpec, holder?: CamToolHolderSpec): number {
  return Math.max(0.5, holder?.fluteLengthMM ?? tool.fluteLengthMM ?? Math.max(12, tool.diameterMM * 3));
}

/**
 * Exact 3D swept vertical-cylinder segment vs AABB intersection test.
 * Cylinder extends vertically from zBase to zBase + height with radial padding `radius`.
 */
function sweptCylinderHitsBox(
  a: CamVec3,
  b: CamVec3,
  radius: number,
  zOffsetBottom: number,
  height: number,
  box: CamFixtureBox,
  margin: number,
): { readonly hit: boolean; readonly t: number; readonly penetrationMM: number } {
  const padXY = Math.max(0, radius + margin);
  const loX = box.min[0] - padXY, hiX = box.max[0] + padXY;
  const loY = box.min[1] - padXY, hiY = box.max[1] + padXY;
  // Cylinder spans [z + zOffsetBottom, z + zOffsetBottom + height] -> overlaps [box.min[2]-margin, box.max[2]+margin]
  const loZ = box.min[2] - margin - zOffsetBottom - height;
  const hiZ = box.max[2] + margin - zOffsetBottom;

  const lo = [loX, loY, loZ];
  const hi = [hiX, hiY, hiZ];
  let enter = 0;
  let leave = 1;
  for (let i = 0; i < 3; i++) {
    const d = b[i] - a[i];
    if (Math.abs(d) < 1e-12) {
      if (a[i] < lo[i] || a[i] > hi[i]) return { hit: false, t: 0, penetrationMM: 0 };
    } else {
      const p = (lo[i] - a[i]) / d;
      const q = (hi[i] - a[i]) / d;
      enter = Math.max(enter, Math.min(p, q));
      leave = Math.min(leave, Math.max(p, q));
      if (enter > leave) return { hit: false, t: 0, penetrationMM: 0 };
    }
  }
  const t = 0.5 * (enter + leave);
  const px = a[0] + (b[0] - a[0]) * t;
  const py = a[1] + (b[1] - a[1]) * t;
  const pz = a[2] + (b[2] - a[2]) * t;
  const penX = Math.min(px - loX, hiX - px);
  const penY = Math.min(py - loY, hiY - py);
  const penZ = Math.min(pz - loZ, hiZ - pz);
  const penetrationMM = Math.max(0, Math.min(penX, penY, penZ));
  return { hit: penetrationMM > 1e-6, t, penetrationMM };
}

function checkSegmentFixtures(
  moveIndex: number,
  a: CamVec3,
  b: CamVec3,
  tool: CamToolSpec,
  fixtures: readonly CamFixtureBox[],
  holder: CamToolHolderSpec | undefined,
  margin: number,
  out: CamRapidCollision[],
  moveLabel = 'Rapid',
): void {
  const toolR = 0.5 * tool.diameterMM;
  const fluteLen = resolveFluteLengthMM(tool, holder);
  const holderR = holder ? 0.5 * holder.diameterMM : 0;

  for (const fx of fixtures) {
    const toolHit = sweptCylinderHitsBox(a, b, toolR, 0, fluteLen, fx, margin);
    if (toolHit.hit) {
      const pos: CamVec3 = [
        a[0] + (b[0] - a[0]) * toolHit.t,
        a[1] + (b[1] - a[1]) * toolHit.t,
        a[2] + (b[2] - a[2]) * toolHit.t,
      ];
      out.push({
        moveIndex,
        target: 'fixture',
        fixtureId: fx.id,
        position: pos,
        penetrationMM: toolHit.penetrationMM,
        message: `${moveLabel} move #${moveIndex} cutter intersects fixture "${fx.id}" by ${toolHit.penetrationMM.toFixed(3)} mm`,
      });
    }
    if (holder && holder.lengthMM > 0 && holderR > 0) {
      const holderHit = sweptCylinderHitsBox(a, b, holderR, fluteLen, holder.lengthMM, fx, margin);
      if (holderHit.hit) {
        const pos: CamVec3 = [
          a[0] + (b[0] - a[0]) * holderHit.t,
          a[1] + (b[1] - a[1]) * holderHit.t,
          a[2] + (b[2] - a[2]) * holderHit.t,
        ];
        out.push({
          moveIndex,
          target: 'holder-fixture',
          fixtureId: fx.id,
          position: pos,
          penetrationMM: holderHit.penetrationMM,
          message: `${moveLabel} move #${moveIndex} tool holder intersects fixture "${fx.id}" by ${holderHit.penetrationMM.toFixed(3)} mm`,
        });
      }
    }
  }
}


/**
 * Simulates material removal of a 2.5D/3-axis toolpath on a rectangular stock Z-map heightfield,
 * computing removed volume (mm^3), remaining volume, max cut depth, and optional gouge checks.
 */
export function simulateCutZMap(
  toolpath: CamToolpath,
  stock: CamZMapSpec,
): CamCutSimulationResult {
  assertFinite(stock.minX, 'stock.minX');
  assertFinite(stock.maxX, 'stock.maxX');
  assertFinite(stock.minY, 'stock.minY');
  assertFinite(stock.maxY, 'stock.maxY');
  assertFinite(stock.stockTopZMM, 'stock.stockTopZMM');
  assertFinite(stock.stockBottomZMM, 'stock.stockBottomZMM');
  if (stock.maxX <= stock.minX || stock.maxY <= stock.minY) {
    throw new RangeError('stock X/Y extents must be strictly positive');
  }
  const nx = stock.nx ?? 80;
  const ny = stock.ny ?? 80;
  assertIntegerRange(nx, 'stock.nx', 4, MAX_ZMAP_AXIS);
  assertIntegerRange(ny, 'stock.ny', 4, MAX_ZMAP_AXIS);
  if (nx * ny > MAX_ZMAP_CELLS) {
    throw new RangeError(`Z-map grid exceeds maximum cell count (${nx * ny} > ${MAX_ZMAP_CELLS})`);
  }
  const dx = (stock.maxX - stock.minX) / nx;
  const dy = (stock.maxY - stock.minY) / ny;
  const cellArea = dx * dy;
  const zGrid = new Float64Array(nx * ny).fill(stock.stockTopZMM);

  const R = 0.5 * toolpath.tool.diameterMM;
  const stampToolAt = (tx: number, ty: number, tz: number) => {
    const ixMin = Math.max(0, Math.floor((tx - R - stock.minX) / dx));
    const ixMax = Math.min(nx - 1, Math.ceil((tx + R - stock.minX) / dx));
    const iyMin = Math.max(0, Math.floor((ty - R - stock.minY) / dy));
    const iyMax = Math.min(ny - 1, Math.ceil((ty + R - stock.minY) / dy));
    for (let iy = iyMin; iy <= iyMax; iy++) {
      const cy = stock.minY + (iy + 0.5) * dy;
      const ddy = cy - ty;
      for (let ix = ixMin; ix <= ixMax; ix++) {
        const cx = stock.minX + (ix + 0.5) * dx;
        const dist = Math.hypot(cx - tx, ddy);
        if (dist <= R + 1e-9) {
          const cutZ = Math.max(stock.stockBottomZMM, tz + toolProfileHeight(toolpath.tool, dist));
          const idx = iy * nx + ix;
          if (cutZ < zGrid[idx]) zGrid[idx] = cutZ;
        }
      }
    }
  };

  const rapidTol = stock.rapidClearanceToleranceMM ?? 0.05;
  const throughCutTol = Math.max(0, stock.throughCutAllowanceMM ?? 0.05);
  const rapidCollisions: CamRapidCollision[] = [];
  const holder = stock.holder;
  const fluteLen = resolveFluteLengthMM(toolpath.tool, holder);
  const holderR = holder ? 0.5 * holder.diameterMM : 0;

  const checkHolderPointAgainstStock = (tx: number, ty: number, tz: number): number => {
    if (!holder || holderR <= 0) return 0;
    let holderPen = 0;
    const holderBottomZ = tz + fluteLen;
    const ixMin = Math.max(0, Math.floor((tx - holderR - stock.minX) / dx));
    const ixMax = Math.min(nx - 1, Math.ceil((tx + holderR - stock.minX) / dx));
    const iyMin = Math.max(0, Math.floor((ty - holderR - stock.minY) / dy));
    const iyMax = Math.min(ny - 1, Math.ceil((ty + holderR - stock.minY) / dy));
    for (let iy = iyMin; iy <= iyMax; iy++) {
      const cy = stock.minY + (iy + 0.5) * dy;
      const ddy = cy - ty;
      for (let ix = ixMin; ix <= ixMax; ix++) {
        const cx = stock.minX + (ix + 0.5) * dx;
        const dist = Math.hypot(cx - tx, ddy);
        if (dist <= holderR + 1e-9) {
          const pen = zGrid[iy * nx + ix] - holderBottomZ;
          if (pen > holderPen) holderPen = pen;
        }
      }
    }
    return holderPen;
  };

  const checkRapidPointAgainstStock = (tx: number, ty: number, tz: number): { stockPen: number; holderPen: number } => {
    let stockPen = 0;
    let holderPen = 0;
    const checkR = Math.max(R, holderR);
    const ixMin = Math.max(0, Math.floor((tx - checkR - stock.minX) / dx));
    const ixMax = Math.min(nx - 1, Math.ceil((tx + checkR - stock.minX) / dx));
    const iyMin = Math.max(0, Math.floor((ty - checkR - stock.minY) / dy));
    const iyMax = Math.min(ny - 1, Math.ceil((ty + checkR - stock.minY) / dy));
    for (let iy = iyMin; iy <= iyMax; iy++) {
      const cy = stock.minY + (iy + 0.5) * dy;
      const ddy = cy - ty;
      for (let ix = ixMin; ix <= ixMax; ix++) {
        const cx = stock.minX + (ix + 0.5) * dx;
        const dist = Math.hypot(cx - tx, ddy);
        const stockZ = zGrid[iy * nx + ix];
        if (dist <= R + 1e-9) {
          const toolZ = tz + toolProfileHeight(toolpath.tool, dist);
          const pen = stockZ - toolZ;
          if (pen > stockPen) stockPen = pen;
        }
        if (holder && dist <= holderR + 1e-9) {
          const holderBottomZ = tz + fluteLen;
          const pen = stockZ - holderBottomZ;
          if (pen > holderPen) holderPen = pen;
        }
      }
    }
    return { stockPen, holderPen };
  };

  const MAX_ZMAP_SEGMENT_STEPS = 500_000;
  const MAX_ZMAP_TOTAL_STEPS = 2_000_000;
  const clipSegmentXYToBox = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
  ): [number, number] | null => {
    let t0 = 0;
    let t1 = 1;
    const ddx = x1 - x0;
    const ddy = y1 - y0;
    const clipAxis = (p: number, q: number): boolean => {
      if (Math.abs(p) < 1e-12) return q >= 0;
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
      return true;
    };
    if (
      !clipAxis(-ddx, x0 - minX)
      || !clipAxis(ddx, maxX - x0)
      || !clipAxis(-ddy, y0 - minY)
      || !clipAxis(ddy, maxY - y0)
    ) {
      return null;
    }
    return [t0, t1];
  };

  const rapidCheckR = Math.max(R, holderR);
  const stepSize = Math.max(0.25 * Math.min(dx, dy), 0.1 * R);
  const moves = toolpath.moves;
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    if (!Number.isFinite(m.x) || !Number.isFinite(m.y) || !Number.isFinite(m.z)) {
      throw new RangeError(`simulateCutZMap: move #${i} contains non-finite coordinates`);
    }
  }
  let totalInterpolatedSteps = 0;
  for (let i = 1; i < moves.length; i++) {
    const prev = moves[i - 1];
    const curr = moves[i];
    const len = Math.hypot(curr.x - prev.x, curr.y - prev.y, curr.z - prev.z);

    if (curr.kind === 'rapid') {
      const clip = clipSegmentXYToBox(
        prev.x,
        prev.y,
        curr.x,
        curr.y,
        stock.minX - rapidCheckR,
        stock.maxX + rapidCheckR,
        stock.minY - rapidCheckR,
        stock.maxY + rapidCheckR,
      );
      if (clip) {
        const [tStart, tEnd] = clip;
        const clippedLen = len * (tEnd - tStart);
        const steps = Math.max(1, Math.ceil(clippedLen / stepSize));
        if (!Number.isFinite(steps) || steps > MAX_ZMAP_SEGMENT_STEPS) {
          throw new RangeError(
            `simulateCutZMap: move #${i} interpolation steps (${steps}) exceeds safe limit (${MAX_ZMAP_SEGMENT_STEPS})`,
          );
        }
        totalInterpolatedSteps += steps;
        if (totalInterpolatedSteps > MAX_ZMAP_TOTAL_STEPS) {
          throw new RangeError(
            `simulateCutZMap: total interpolation steps (${totalInterpolatedSteps}) exceeds safe limit (${MAX_ZMAP_TOTAL_STEPS})`,
          );
        }
        let worstStockPen = 0;
        let worstStockPos: CamVec3 = [curr.x, curr.y, curr.z];
        let worstHolderPen = 0;
        let worstHolderPos: CamVec3 = [curr.x, curr.y, curr.z];
        for (let s = 0; s <= steps; s++) {
          const t = tStart + ((tEnd - tStart) * s) / steps;
          const px = prev.x + (curr.x - prev.x) * t;
          const py = prev.y + (curr.y - prev.y) * t;
          const pz = prev.z + (curr.z - prev.z) * t;
          const { stockPen, holderPen } = checkRapidPointAgainstStock(px, py, pz);
          if (stockPen > worstStockPen) { worstStockPen = stockPen; worstStockPos = [px, py, pz]; }
          if (holderPen > worstHolderPen) { worstHolderPen = holderPen; worstHolderPos = [px, py, pz]; }
        }
        if (worstStockPen > rapidTol) {
          rapidCollisions.push({
            moveIndex: i,
            target: 'stock',
            position: worstStockPos,
            penetrationMM: worstStockPen,
            message: `Rapid move #${i} intersects uncut stock by ${worstStockPen.toFixed(3)} mm`,
          });
        }
        if (worstHolderPen > rapidTol) {
          rapidCollisions.push({
            moveIndex: i,
            target: 'holder-stock',
            position: worstHolderPos,
            penetrationMM: worstHolderPen,
            message: `Rapid move #${i} tool holder intersects uncut stock by ${worstHolderPen.toFixed(3)} mm`,
          });
        }
      }
      if (stock.fixtures && stock.fixtures.length > 0) {
        checkSegmentFixtures(
          i,
          [prev.x, prev.y, prev.z],
          [curr.x, curr.y, curr.z],
          toolpath.tool,
          stock.fixtures,
          holder,
          0,
          rapidCollisions,
        );
      }
      continue;
    }

    // Feed / plunge / retract safety checks: fixture collision, stock-bottom through-cut,
    // and non-cutting holder collision against uncut stock (#5289).
    if (stock.fixtures && stock.fixtures.length > 0) {
      checkSegmentFixtures(
        i,
        [prev.x, prev.y, prev.z],
        [curr.x, curr.y, curr.z],
        toolpath.tool,
        stock.fixtures,
        holder,
        0,
        rapidCollisions,
        'Feed',
      );
    }
    const minMoveZ = Math.min(prev.z, curr.z);
    if (minMoveZ < stock.stockBottomZMM - throughCutTol) {
      const pen = stock.stockBottomZMM - minMoveZ;
      rapidCollisions.push({
        moveIndex: i,
        target: 'stock-bottom',
        position: prev.z <= curr.z ? [prev.x, prev.y, prev.z] : [curr.x, curr.y, curr.z],
        penetrationMM: pen,
        message: `Feed move #${i} cuts ${pen.toFixed(3)} mm below stockBottomZMM (${stock.stockBottomZMM.toFixed(3)} mm)`,
      });
    }

    const cutCheckR = Math.max(R, holderR);
    const cutClip = clipSegmentXYToBox(
      prev.x,
      prev.y,
      curr.x,
      curr.y,
      stock.minX - cutCheckR,
      stock.maxX + cutCheckR,
      stock.minY - cutCheckR,
      stock.maxY + cutCheckR,
    );
    if (!cutClip) continue;
    const [tStart, tEnd] = cutClip;
    const clippedLen = len * (tEnd - tStart);
    const steps = Math.max(1, Math.ceil(clippedLen / stepSize));
    if (!Number.isFinite(steps) || steps > MAX_ZMAP_SEGMENT_STEPS) {
      throw new RangeError(
        `simulateCutZMap: move #${i} interpolation steps (${steps}) exceeds safe limit (${MAX_ZMAP_SEGMENT_STEPS})`,
      );
    }
    totalInterpolatedSteps += steps;
    if (totalInterpolatedSteps > MAX_ZMAP_TOTAL_STEPS) {
      throw new RangeError(
        `simulateCutZMap: total interpolation steps (${totalInterpolatedSteps}) exceeds safe limit (${MAX_ZMAP_TOTAL_STEPS})`,
      );
    }
    let worstFeedHolderPen = 0;
    let worstFeedHolderPos: CamVec3 = [curr.x, curr.y, curr.z];
    for (let s = 0; s <= steps; s++) {
      const t = tStart + ((tEnd - tStart) * s) / steps;
      const px = prev.x + (curr.x - prev.x) * t;
      const py = prev.y + (curr.y - prev.y) * t;
      const pz = prev.z + (curr.z - prev.z) * t;
      stampToolAt(px, py, pz);
      if (holder && holderR > 0) {
        const holderPen = checkHolderPointAgainstStock(px, py, pz);
        if (holderPen > worstFeedHolderPen) {
          worstFeedHolderPen = holderPen;
          worstFeedHolderPos = [px, py, pz];
        }
      }
    }
    if (worstFeedHolderPen > rapidTol) {
      rapidCollisions.push({
        moveIndex: i,
        target: 'holder-stock',
        position: worstFeedHolderPos,
        penetrationMM: worstFeedHolderPen,
        message: `Feed move #${i} tool holder intersects uncut stock by ${worstFeedHolderPen.toFixed(3)} mm`,
      });
    }
  }

  const initialHeight = Math.max(0, stock.stockTopZMM - stock.stockBottomZMM);
  const initialVolumeMM3 = initialHeight * (stock.maxX - stock.minX) * (stock.maxY - stock.minY);
  let remainingVolumeMM3 = 0;
  let minRemainingZMM = stock.stockTopZMM;
  let gougeCount = 0;
  let maxGougeDepthMM = 0;
  const gougeTol = stock.gougeToleranceMM ?? 0.05;

  for (let iy = 0; iy < ny; iy++) {
    const cy = stock.minY + (iy + 0.5) * dy;
    for (let ix = 0; ix < nx; ix++) {
      const z = zGrid[iy * nx + ix];
      if (z < minRemainingZMM) minRemainingZMM = z;
      remainingVolumeMM3 += Math.max(0, z - stock.stockBottomZMM) * cellArea;
      if (stock.referenceHeightFn) {
        const cx = stock.minX + (ix + 0.5) * dx;
        const refZ = stock.referenceHeightFn(cx, cy);
        const gouge = refZ - z;
        if (gouge > gougeTol) {
          const excluded = stock.ignoreGougeCircles?.some(
            c => Math.hypot(cx - c.x, cy - c.y) <= c.radiusMM + 1e-6,
          ) ?? false;
          if (!excluded) {
            gougeCount++;
            if (gouge > maxGougeDepthMM) maxGougeDepthMM = gouge;
          }
        }
      }
    }
  }

  return {
    nx,
    ny,
    cellSizeXMM: dx,
    cellSizeYMM: dy,
    zGrid,
    initialVolumeMM3,
    remainingVolumeMM3,
    removedVolumeMM3: Math.max(0, initialVolumeMM3 - remainingVolumeMM3),
    minRemainingZMM,
    maxCutDepthMM: Math.max(0, stock.stockTopZMM - minRemainingZMM),
    gougeCount,
    maxGougeDepthMM,
    rapidCollisionCount: rapidCollisions.length,
    rapidCollisions,
    stats: toolpath.stats,
  };
}

// ---- Data-Driven ISO / Fanuc / GRBL / LinuxCNC G-Code Post-Processor (#3746) ----

/**
 * Emits G-code together with structured WCS & tool offset inspection metadata and explicit
 * `undeclaredAssumptions` (#4945).
 */
export function emitGCodeWithOffsets(
  toolpaths: readonly CamToolpath[],
  options: CamGCodeOptions = {},
): CamGCodeEmitResult {
  const effectiveWcs = options.wcs ?? options.offsets?.workOffsets.activeWcs ?? options.postConfig?.wcs;
  const baseInput: CamPostConfigOverride = options.postConfig
    ? {
        ...options.postConfig,
        ...(options.dialect ? { dialect: options.dialect } : {}),
        ...(options.units ? { units: options.units } : {}),
        ...(effectiveWcs ? { wcs: effectiveWcs } : {}),
        ...(options.decimals !== undefined ? { decimals: options.decimals } : {}),
      }
    : {
        dialect: options.dialect ?? 'grbl',
        ...(options.units ? { units: options.units } : {}),
        ...(effectiveWcs ? { wcs: effectiveWcs } : {}),
        ...(options.decimals !== undefined ? { decimals: options.decimals } : {}),
      };
  const config = resolvePostConfig(baseInput);
  const unitCode: 'G21' | 'G20' = config.units === 'inch' ? 'G20' : 'G21';
  const coordScale = config.units === 'inch' ? 1 / MM_PER_INCH : 1;
  const cutterComp: 'off' | 'left' | 'right' = options.cutterComp ?? 'off';
  const usesDiameterComp = cutterComp === 'left' || cutterComp === 'right';
  const usesPostLengthComp = config.toolChange.supported && Boolean(config.toolChange.lengthOffsetFormat);

  if (config.toolChange.requireSingleTool) {
    const active = toolpaths.filter(tp => tp.moves.length > 0);
    const tool = active[0]?.tool;
    if (tool && active.some(({ tool: other }) =>
      (other.number ?? 1) !== (tool.number ?? 1) || other.kind !== tool.kind
      || other.diameterMM !== tool.diameterMM || (other.cornerRadiusMM ?? 0) !== (tool.cornerRadiusMM ?? 0)
      || other.fluteLengthMM !== tool.fluteLengthMM
    )) throw new RangeError('Stock Grbl preview requires one preinstalled tool; split programs by tool');
  }

  const activeToolsForInspection = toolpaths
    .filter(tp => tp.moves.length > 0)
    .map(tp => {
      const tNum = Math.round(tp.tool.number ?? 1);
      return {
        toolNumber: tNum,
        usesLengthComp: usesPostLengthComp,
        usesDiameterComp,
      };
    });
  const offsetInspection = inspectCamOffsetUsage(options.offsets, {
    activeWcs: config.wcs,
    tools: activeToolsForInspection,
  });

  const decimals = config.decimals;
  const useN = options.lineNumbers ?? false;
  const comments = options.includeComments ?? true;
  const fmt = (v: number) => {
    if (!Number.isFinite(v)) {
      throw new RangeError(`emitGCode: non-finite numeric value (${String(v)})`);
    }
    return Number(v.toFixed(decimals)).toFixed(decimals).replace(/\.?0+$/, '') || '0';
  };

  const lines: string[] = [];
  let lineNo = 10;
  const push = (cmd: string) => {
    const trimmed = cmd.trim();
    if (!trimmed) return;
    lines.push(useN ? `N${lineNo} ${trimmed}` : trimmed);
    lineNo += 10;
  };

  const templateCtx: CamPostTemplateContext = {
    programName: sanitizePostComment(options.programName ?? 'BAROCSS_CAM') || 'BAROCSS_CAM',
    dialect: config.dialect,
    postId: config.id,
    units: config.units,
    unitCode,
    wcsCode: config.wcs,
    policyState: options.templateContext?.policyState,
    jobHash: options.templateContext?.jobHash,
    evidenceHash: options.templateContext?.evidenceHash,
    notForProduction: options.templateContext?.notForProduction,
    coolantOff: config.coolant.offCode,
    spindleStop: config.spindle.stopCode,
  };

  if (config.programPercentDelimiters) {
    lines.push('%');
  }
  if (config.programNumberPrefix && options.programName) {
    lines.push(`${config.programNumberPrefix}${options.programName.replace(/\D/g, '').slice(0, 4) || config.defaultProgramNumber}`);
  }
  if (comments) {
    for (const tpl of config.headerTemplate) {
      const rendered = renderPostTemplate(tpl, templateCtx).trim();
      if (rendered) {
        lines.push(formatPostComment(rendered, config.commentStyle));
      }
    }
    for (const offsetLine of formatOffsetHeaderComments(offsetInspection)) {
      lines.push(formatPostComment(offsetLine, config.commentStyle));
    }
  }
  for (const safeLine of config.safeStartBlock) {
    push(renderPostTemplate(safeLine, templateCtx));
  }

  let lastToolNum = -1;
  let activeCoolant: CamCoolantMode = 'off';

  const emitCoolantTransition = (nextMode: CamCoolantMode) => {
    if (nextMode === activeCoolant) return;
    if (activeCoolant !== 'off' && nextMode === 'off') {
      push(config.coolant.offCode);
    } else if (nextMode === 'flood') {
      if (activeCoolant === 'mist') push(config.coolant.offCode);
      push(config.coolant.floodCode);
    } else if (nextMode === 'mist') {
      if (activeCoolant === 'flood') push(config.coolant.offCode);
      push(config.coolant.mistCode);
    } else if (nextMode === 'both') {
      if (activeCoolant !== 'mist') push(config.coolant.mistCode);
      if (activeCoolant !== 'flood') push(config.coolant.floodCode);
    }
    activeCoolant = nextMode;
  };

  for (const tp of toolpaths) {
    const first = tp.moves[0];
    if (!first) continue;
    if (first.kind !== 'rapid' || ![first.x, first.y, first.z, tp.params.safeZMM].every(Number.isFinite)) {
      throw new RangeError('CAM post requires a finite rapid entry and clearance plane');
    }
    if (!Number.isFinite(tp.params.spindleRpm) || tp.params.spindleRpm < 0) {
      throw new RangeError(`emitGCode: params.spindleRpm must be finite and non-negative (got ${String(tp.params.spindleRpm)})`);
    }
    if (!Number.isFinite(tp.params.feedRateMMPerMin) || !(tp.params.feedRateMMPerMin > 0)) {
      throw new RangeError(`emitGCode: params.feedRateMMPerMin must be finite and positive (got ${String(tp.params.feedRateMMPerMin)})`);
    }
    if (!Number.isFinite(tp.tool.diameterMM) || !(tp.tool.diameterMM > 0)) {
      throw new RangeError(`emitGCode: tool.diameterMM must be finite and positive (got ${String(tp.tool.diameterMM)})`);
    }
    for (let mi = 0; mi < tp.moves.length; mi++) {
      const mv = tp.moves[mi];
      if (!Number.isFinite(mv.x) || !Number.isFinite(mv.y) || !Number.isFinite(mv.z)) {
        throw new RangeError(`emitGCode: move[${mi}] contains non-finite coordinates (${String(mv.x)}, ${String(mv.y)}, ${String(mv.z)})`);
      }
      if (mv.feedMMPerMin !== undefined && (!Number.isFinite(mv.feedMMPerMin) || !(mv.feedMMPerMin > 0))) {
        throw new RangeError(`emitGCode: move[${mi}].feedMMPerMin must be finite and positive (got ${String(mv.feedMMPerMin)})`);
      }
    }
    const clearanceZ = Math.max(tp.params.safeZMM, first.z);
    const tNum = tp.tool.number ?? 1;
    if (!Number.isFinite(tNum) || tNum < 0) {
      throw new RangeError(`emitGCode: tool.number must be a finite non-negative integer (got ${String(tNum)})`);
    }
    const opCoolant = resolveOperationCoolant(config, tp.operation, options.coolant, options.coolantOverrides);

    if (comments) {
      lines.push(formatPostComment(
        `OP: ${sanitizePostComment(tp.operation)}, T${Math.round(tNum)} ${sanitizePostComment(tp.tool.kind)} D${fmt(tp.tool.diameterMM)}mm`,
        config.commentStyle,
      ));
    }
    const clearanceZStr = fmt(clearanceZ * coordScale);
    const roundedToolNum = Math.round(tNum);
    const declaredToolOffset = resolveToolOffsetByToolNumber(options.offsets, roundedToolNum);
    const lengthOffsetRegister = declaredToolOffset?.lengthOffsetRegister ?? roundedToolNum;
    const diameterOffsetRegister = declaredToolOffset?.diameterOffsetRegister ?? roundedToolNum;

    if (config.toolChange.supported && tNum !== lastToolNum) {
      if (lastToolNum !== -1) {
        emitCoolantTransition('off');
        push(config.spindle.stopCode);
        if (config.toolChange.cancelLengthOffsetCode) {
          push(config.toolChange.cancelLengthOffsetCode);
        }
        if (config.toolChange.safeRetractBlock) {
          push(config.toolChange.safeRetractBlock);
          if (/\bG91\b/i.test(config.toolChange.safeRetractBlock)) {
            push('G90');
          }
        }
      }
      const toolCtx: CamPostTemplateContext = {
        ...templateCtx,
        toolNumber: roundedToolNum,
        toolName: `${tp.tool.kind}_D${fmt(tp.tool.diameterMM)}`,
        lengthOffsetRegister,
        diameterOffsetRegister,
        clearanceZ: clearanceZStr,
      };
      if (config.toolChange.format) {
        push(renderPostTemplate(config.toolChange.format, toolCtx));
      }
      push(`S${Math.round(tp.params.spindleRpm)} ${config.spindle.cwCode}`);
      emitCoolantTransition(opCoolant);
      if (config.toolChange.lengthOffsetFormat) {
        push(renderPostTemplate(config.toolChange.lengthOffsetFormat, toolCtx));
      }
      lastToolNum = tNum;
    } else if (!config.toolChange.supported && !config.toolChange.requireSingleTool && lastToolNum !== -1 && tNum !== lastToolNum) {
      emitCoolantTransition('off');
      push(config.spindle.stopCode);
      push(`G0 Z${clearanceZStr}`);
      if (comments) {
        lines.push(formatPostComment(
          `MANUAL TOOL CHANGE: T${roundedToolNum} ${sanitizePostComment(tp.tool.kind)} D${fmt(tp.tool.diameterMM)}mm`,
          config.commentStyle,
        ));
      }
      push(config.toolChange.manualPauseCode ?? 'M0');
      push(`S${Math.round(tp.params.spindleRpm)} ${config.spindle.cwCode}`);
      emitCoolantTransition(opCoolant);
      lastToolNum = tNum;
    } else {
      push(`S${Math.round(tp.params.spindleRpm)} ${config.spindle.cwCode}`);
      emitCoolantTransition(opCoolant);
      lastToolNum = tNum;
    }

    // Do not rely on controller-specific interpolation of an initial XYZ rapid.
    // Establish the configured clearance before issuing any lateral travel.
    push(`G0 Z${clearanceZStr}`);
    push(`G0 X${fmt(first.x * coordScale)} Y${fmt(first.y * coordScale)}`);
    if (usesDiameterComp) {
      push(`${cutterComp === 'left' ? 'G41' : 'G42'} D${diameterOffsetRegister}`);
    }
    let lastG = 'G0';
    let lastX = first.x;
    let lastY = first.y;
    let lastZ = clearanceZ;
    let lastF: number | null = null;

    const emitSingleMove = (g: 'G0' | 'G1', x: number, y: number, z: number, feed?: number) => {
      const parts: string[] = [];
      if (g !== lastG) { parts.push(g); lastG = g; }
      if (Math.abs(x - lastX) > 1e-6) { parts.push(`X${fmt(x * coordScale)}`); lastX = x; }
      if (Math.abs(y - lastY) > 1e-6) { parts.push(`Y${fmt(y * coordScale)}`); lastY = y; }
      if (Math.abs(z - lastZ) > 1e-6) { parts.push(`Z${fmt(z * coordScale)}`); lastZ = z; }
      if (g === 'G1') {
        const f = feed ?? tp.params.feedRateMMPerMin;
        if (lastF === null || Math.abs(f - lastF) > 1e-6) {
          parts.push(`F${fmt(f * coordScale)}`);
          lastF = f;
        }
      }
      if (parts.length > 0) push(parts.join(' '));
    };

    for (const m of tp.moves) {
      const g: 'G0' | 'G1' = m.kind === 'rapid' ? 'G0' : 'G1';
      const hasXY = Math.abs(m.x - lastX) > 1e-6 || Math.abs(m.y - lastY) > 1e-6;
      const dz = m.z - lastZ;
      const hasZ = Math.abs(dz) > 1e-6;
      // Split any multi-axis rapid so controller-specific dogleg interpolation cannot hit fixtures/stock.
      if (g === 'G0' && hasXY && hasZ) {
        if (dz > 0) {
          emitSingleMove('G0', lastX, lastY, m.z);
          emitSingleMove('G0', m.x, m.y, m.z);
        } else {
          emitSingleMove('G0', m.x, m.y, lastZ);
          emitSingleMove('G0', m.x, m.y, m.z);
        }
        continue;
      }
      emitSingleMove(g, m.x, m.y, m.z, m.feedMMPerMin);
    }
    if (usesDiameterComp) {
      push('G40');
    }
  }

  if (activeCoolant !== 'off') {
    push(config.coolant.offCode);
    activeCoolant = 'off';
  }
  for (const footLine of config.footerTemplate) {
    const rendered = renderPostTemplate(footLine, templateCtx).trim();
    if (rendered) push(rendered);
  }
  if (config.programPercentDelimiters) lines.push('%');
  return {
    gcode: lines.join('\n') + '\n',
    activeWcs: config.wcs,
    offsetInspection,
    undeclaredAssumptions: offsetInspection.undeclaredAssumptions,
  };
}

/**
 * Low-level modal-optimized G-code emitter driven by `CamPostConfig` (Fanuc, GRBL, LinuxCNC, or custom).
 * User-facing emission paths must use `emitGatedGCode` per `docs/cnc-safety-contract.md`.
 */
export function emitGCode(
  toolpaths: readonly CamToolpath[],
  options: CamGCodeOptions = {},
): string {
  return emitGCodeWithOffsets(toolpaths, options).gcode;
}


// ---- Independent Rapid Travel, Fixture & Holder Envelope Validators ----

/**
 * Independently validates all rapid moves of a CAM toolpath against fixture AABBs,
 * tool & holder cylinder envelopes, optional Z-map stock, and diagonal rapid descent hazards.
 */
export function validateCamToolpathClearance(
  toolpath: CamToolpath,
  options: CamClearanceOptions = {},
): CamClearanceValidationResult {
  const collisions: CamRapidCollision[] = [];
  const fixtures = options.fixtures ?? [];
  const margin = Math.max(0, options.clearanceMarginMM ?? 0);
  const flagDiag = options.flagDiagonalRapidDescent ?? true;
  let rapidMovesChecked = 0;

  if (options.stock) {
    const sim = simulateCutZMap(toolpath, {
      ...options.stock,
      fixtures: fixtures.length > 0 ? fixtures : options.stock.fixtures,
      holder: options.holder ?? options.stock.holder,
    });
    collisions.push(...sim.rapidCollisions);
  }

  // Internal hole zero-clearance / oversized milling tool gate (#5449).
  const holesToCheck: CamClearanceHoleSpec[] = [];
  if (toolpath.internalHoles) holesToCheck.push(...toolpath.internalHoles);
  if (options.holes) {
    for (const h of options.holes) {
      const dup = holesToCheck.some(
        e => e === h || (
          e.id === h.id
          && Math.abs(e.center[0] - h.center[0]) <= 1e-6
          && Math.abs(e.center[1] - h.center[1]) <= 1e-6
          && Math.abs(e.diameterMM - h.diameterMM) <= 1e-6
        ),
      );
      if (!dup) holesToCheck.push(h);
    }
  }
  const holeZ = Number.isFinite(toolpath.stats.minZMM) ? toolpath.stats.minZMM : 0;
  for (let hi = 0; hi < holesToCheck.length; hi++) {
    const hole = holesToCheck[hi];
    const holeLabel = hole.id ?? `hole-${hi + 1}`;
    const holeD = hole.diameterMM;
    const toolD = toolpath.tool.diameterMM;
    if (!Number.isFinite(holeD) || !(holeD > 0)) {
      collisions.push({
        moveIndex: -1,
        target: 'zero-clearance-hole',
        fixtureId: holeLabel,
        position: [hole.center[0], hole.center[1], holeZ],
        penetrationMM: 0,
        message: `Internal hole '${holeLabel}' has invalid non-positive diameter (${String(holeD)} mm)`,
      });
      continue;
    }
    const radialClearanceMM = 0.5 * (holeD - toolD);
    if (toolpath.tool.kind === 'drill') {
      if (toolD > holeD + 1e-6) {
        collisions.push({
          moveIndex: -1,
          target: 'zero-clearance-hole',
          fixtureId: holeLabel,
          position: [hole.center[0], hole.center[1], holeZ],
          penetrationMM: toolD - holeD,
          message: `Drill Ø${toolD.toFixed(2)} mm exceeds internal hole '${holeLabel}' Ø${holeD.toFixed(2)} mm (overcut ${(toolD - holeD).toFixed(2)} mm)`,
        });
      }
    } else {
      const minReq = Math.max(0, hole.minRadialClearanceMM ?? 0);
      if (toolD >= holeD - 1e-6 || (minReq > 0 && radialClearanceMM < minReq - 1e-6)) {
        collisions.push({
          moveIndex: -1,
          target: 'zero-clearance-hole',
          fixtureId: holeLabel,
          position: [hole.center[0], hole.center[1], holeZ],
          penetrationMM: Math.max(0, toolD - holeD),
          message: `Internal hole '${holeLabel}' (Ø${holeD.toFixed(2)} mm) has zero/insufficient radial clearance (${radialClearanceMM.toFixed(3)} mm) for ${toolpath.tool.kind} Ø${toolD.toFixed(2)} mm — helical/ramp entry impossible and full-width plunge overload risk`,
        });
      }
    }
  }

  const moves = toolpath.moves;
  for (let i = 0; i < moves.length; i++) {
    const curr = moves[i];
    const prevPos: CamVec3 | null = i === 0
      ? (options.startPosition ?? null)
      : [moves[i - 1].x, moves[i - 1].y, moves[i - 1].z];
    if (!prevPos) continue;
    const currPos: CamVec3 = [curr.x, curr.y, curr.z];

    if (curr.kind === 'rapid') {
      rapidMovesChecked++;
      const hasXY = Math.hypot(currPos[0] - prevPos[0], currPos[1] - prevPos[1]) > 1e-6;
      const dz = currPos[2] - prevPos[2];
      if (flagDiag && hasXY && dz < -1e-6) {
        collisions.push({
          moveIndex: i,
          target: 'diagonal-rapid-descent',
          position: currPos,
          penetrationMM: Math.abs(dz),
          message: `Rapid move #${i} descends (${dz.toFixed(3)} mm) while moving laterally`,
        });
      }
      // If stock simulation already checked fixtures on i > 0 with margin === 0, only check i === 0 or non-zero margin here
      if (fixtures.length > 0 && (!options.stock || i === 0 || margin > 0)) {
        checkSegmentFixtures(i, prevPos, currPos, toolpath.tool, fixtures, options.holder, margin, collisions, 'Rapid');
      }
    } else if (fixtures.length > 0 && (!options.stock || i === 0 || margin > 0)) {
      // Cutting / plunge / retract moves must also clear fixture keep-out zones (#5289)
      checkSegmentFixtures(i, prevPos, currPos, toolpath.tool, fixtures, options.holder, margin, collisions, 'Feed');
    }
  }

  let maxPenetrationMM = 0;
  for (const c of collisions) {
    if (c.penetrationMM > maxPenetrationMM) maxPenetrationMM = c.penetrationMM;
  }

  const machineRes = options.machine
    ? validateToolpathAgainstMachine(toolpath, options.machine)
    : undefined;
  return {
    ok: collisions.length === 0 && (machineRes ? machineRes.ok : true),
    rapidMovesChecked,
    collisions,
    maxPenetrationMM,
    ...(machineRes ? { machineViolations: machineRes.violations } : {}),
  };
}

function parseWcsFromTokens(
  tokens: readonly string[],
  wcsSet: ReadonlySet<string>,
): { readonly wcs: CamWcsCode | null; readonly error?: string } {
  let sawG54Dot1 = false;
  let pToken: string | null = null;
  let stdWcs: CamWcsCode | null = null;
  for (const tok of tokens) {
    const packedExt = tok.match(/^G54\.1(P[+-]?(?:\d+\.?\d*|\.\d+))$/);
    if (packedExt) {
      sawG54Dot1 = true;
      pToken = packedExt[1];
    } else if (tok === 'G54.1') {
      sawG54Dot1 = true;
    } else if (/^P[+-]?(?:\d+\.?\d*|\.\d+)$/.test(tok)) {
      pToken = tok;
    } else if (wcsSet.has(tok)) {
      stdWcs = tok as CamWcsCode;
    }
  }
  if (sawG54Dot1) {
    if (!pToken) {
      return { wcs: null, error: `G54.1 extended WCS missing P-number (expected P1..P${MAX_EXTENDED_WCS_P})` };
    }
    try {
      return { wcs: normalizeWcsCode(`G54.1 ${pToken}`) };
    } catch (err) {
      return { wcs: null, error: err instanceof Error ? err.message : String(err) };
    }
  }
  return { wcs: stdWcs };
}

/**
 * Mechanically audits emitted G-code text for mandatory CNC safety modals (#5449, #4945):
 * - Positioning mode (`G90`) before first motion
 * - Units (`G21` or `G20`) before first motion
 * - Work plane (`G17`) before first motion
 * - Active work coordinate system (`G54`..`G59` or `G54.1 P1..P48`) before first motion
 * - Tool-length compensation (`G43 Hn`) after every `Tn M06`/`M6` before any non-home Z-axis move
 *   (mandatory for `fanuc` and any post config declaring `toolChange.lengthOffsetFormat`).
 * - When `offsets` is provided, verifies emitted WCS / H# / D# modals match declared offset tables.
 */
export function auditGCodeSafetyModals(
  gcode: string,
  config: CamPostConfig,
  offsets?: CamOffsetDeclaration,
): CamGCodeSafetyModalAuditResult {
  const errors: string[] = [];
  const requiresLengthComp = config.dialect === 'fanuc' || Boolean(config.toolChange.lengthOffsetFormat);
  const wcsSet = new Set<string>(VALID_WCS_CODES);

  let hasG90 = false;
  let hasUnits = false;
  let hasG17 = false;
  let activeWcs: CamWorkCoordinateSystem | null = null;
  let sawAnyMotion = false;
  let checkedPreMotionModals = false;

  let stagedToolNumber: number | null = null;
  let activeToolNumber: number | null = null;
  let pendingLengthComp = false;
  let lengthCompActive = false;
  let toolChangeCount = 0;
  let lengthCompCount = 0;
  let reportedMissingCompForCurrentTool = false;

  const rawLines = gcode.split(/\r?\n/);
  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
    const cleaned = rawLines[lineIdx]
      .replace(/\([^)]*\)/g, ' ')
      .replace(/;.*$/, '')
      .trim();
    if (!cleaned || cleaned === '%' || /^O\d+$/i.test(cleaned)) continue;

    const tokens = cleaned.toUpperCase().split(/\s+/).filter(t => !/^N\d+$/.test(t));
    if (tokens.length === 0) continue;

    const parsedWcs = parseWcsFromTokens(tokens, wcsSet);
    if (parsedWcs.error) {
      errors.push(`Line ${lineIdx + 1}: ${parsedWcs.error}`);
    } else if (parsedWcs.wcs) {
      activeWcs = parsedWcs.wcs;
      if (offsets) {
        if (offsets.workOffsets.activeWcs && activeWcs !== offsets.workOffsets.activeWcs) {
          errors.push(
            `Line ${lineIdx + 1}: WCS modal ${activeWcs} does not match declared activeWcs ${offsets.workOffsets.activeWcs}`,
          );
        }
        const entry = resolveWorkOffset(offsets, activeWcs);
        if (!entry || !entry.declared || !entry.originMM) {
          errors.push(`Line ${lineIdx + 1}: WCS modal ${activeWcs} references undeclared work offset in WorkOffsetTable`);
        }
      }
    }

    let sawToolChange = false;
    let sawG43 = false;
    let sawG44 = false;
    let sawG49 = false;
    let cutterCompWord: 'G41' | 'G42' | null = null;
    let hRegister: number | null = null;
    let dRegister: number | null = null;
    let isMachineHomeBlock = false;
    let hasMotionAxis = false;
    let hasZWord = false;

    for (const tok of tokens) {
      if (tok === 'G90') hasG90 = true;
      else if (tok === 'G20' || tok === 'G21') hasUnits = true;
      else if (tok === 'G17') hasG17 = true;
      else if (tok === 'G28' || tok === 'G30' || tok === 'G53') isMachineHomeBlock = true;
      else if (tok === 'G43') sawG43 = true;
      else if (tok === 'G44') sawG44 = true;
      else if (tok === 'G49') sawG49 = true;
      else if (tok === 'G41') cutterCompWord = 'G41';
      else if (tok === 'G42') cutterCompWord = 'G42';
      else if (/^H\d+$/.test(tok)) hRegister = Number(tok.slice(1));
      else if (/^D\d+$/.test(tok)) dRegister = Number(tok.slice(1));
      else if (/^T\d+$/.test(tok)) stagedToolNumber = Number(tok.slice(1));
      else if (tok === 'M6' || tok === 'M06') sawToolChange = true;
      else if (/^[XYZ][+-]?(?:\d|\.)/.test(tok)) {
        hasMotionAxis = true;
        if (tok[0] === 'Z') hasZWord = true;
      }
    }

    if (sawG49) {
      lengthCompActive = false;
    }

    if (sawToolChange) {
      toolChangeCount++;
      activeToolNumber = stagedToolNumber;
      pendingLengthComp = true;
      lengthCompActive = false;
      reportedMissingCompForCurrentTool = false;
    }

    const declaredTool = activeToolNumber !== null
      ? resolveToolOffsetByToolNumber(offsets, activeToolNumber)
      : undefined;

    if (sawG43 || sawG44) {
      const lenCode = sawG44 ? 'G44' : 'G43';
      const expectedH = declaredTool?.lengthOffsetRegister ?? activeToolNumber;
      if (hRegister === null) {
        errors.push(`Line ${lineIdx + 1}: ${lenCode} tool-length compensation missing H-register word (expected ${lenCode} H${expectedH ?? 'n'})`);
      } else if (expectedH !== null && hRegister !== expectedH) {
        if (declaredTool) {
          errors.push(
            `Line ${lineIdx + 1}: ${lenCode} H${hRegister} does not match declared lengthOffsetRegister H${expectedH} for active tool T${activeToolNumber}`,
          );
        } else {
          errors.push(`Line ${lineIdx + 1}: ${lenCode} H${hRegister} does not match active tool T${activeToolNumber}`);
        }
      } else {
        if (offsets) {
          const hEntry = resolveToolOffsetByLengthRegister(offsets, hRegister);
          if (!hEntry || !hEntry.lengthDeclared || hEntry.lengthOffsetMM === undefined) {
            errors.push(`Line ${lineIdx + 1}: ${lenCode} H${hRegister} references undeclared tool length offset in ToolOffsetTable`);
          }
        }
        lengthCompCount++;
        pendingLengthComp = false;
        lengthCompActive = true;
      }
    }

    if (cutterCompWord && offsets) {
      const expectedD = declaredTool?.diameterOffsetRegister ?? activeToolNumber;
      if (dRegister === null) {
        errors.push(`Line ${lineIdx + 1}: ${cutterCompWord} cutter compensation missing D-register word (expected ${cutterCompWord} D${expectedD ?? 'n'})`);
      } else if (expectedD !== null && dRegister !== expectedD) {
        errors.push(
          `Line ${lineIdx + 1}: ${cutterCompWord} D${dRegister} does not match declared diameterOffsetRegister D${expectedD} for active tool T${activeToolNumber}`,
        );
      } else {
        const dEntry = resolveToolOffsetByDiameterRegister(offsets, dRegister);
        if (!dEntry || !dEntry.diameterDeclared || dEntry.diameterOffsetMM === undefined) {
          errors.push(`Line ${lineIdx + 1}: ${cutterCompWord} D${dRegister} references undeclared tool diameter offset in ToolOffsetTable`);
        }
      }
    }

    if (hasMotionAxis && !isMachineHomeBlock) {
      sawAnyMotion = true;
      if (!checkedPreMotionModals) {
        checkedPreMotionModals = true;
        if (!hasG90) {
          errors.push(`Line ${lineIdx + 1}: Missing required safety modal G90 (absolute positioning) before motion`);
        }
        if (!hasUnits) {
          errors.push(`Line ${lineIdx + 1}: Missing required unit modal (G21 or G20) before motion`);
        }
        if (!hasG17) {
          errors.push(`Line ${lineIdx + 1}: Missing required work-plane modal G17 before motion`);
        }
        if (!activeWcs) {
          errors.push(`Line ${lineIdx + 1}: Missing required work coordinate system modal (G54-G59 or G54.1 P1-P${MAX_EXTENDED_WCS_P}) before motion`);
        }
      }
      if (hasZWord && requiresLengthComp && (pendingLengthComp || (toolChangeCount > 0 && !lengthCompActive))) {
        if (!reportedMissingCompForCurrentTool) {
          const expectedH = declaredTool?.lengthOffsetRegister ?? activeToolNumber ?? 'n';
          errors.push(
            `Line ${lineIdx + 1}: Z-axis move issued after T${activeToolNumber ?? '?'} M06 without G43 H${expectedH} tool-length compensation`,
          );
          reportedMissingCompForCurrentTool = true;
        }
      }
    }
  }

  if (sawAnyMotion && requiresLengthComp && toolChangeCount > 0 && lengthCompCount < toolChangeCount && !reportedMissingCompForCurrentTool) {
    errors.push(
      `Missing G43 Hn tool-length compensation after tool change (${lengthCompCount} G43 block(s) for ${toolChangeCount} tool change(s) on "${config.id}")`,
    );
  }

  return {
    ok: errors.length === 0,
    errors,
    modals: {
      hasG90,
      hasUnits,
      hasG17,
      wcs: activeWcs,
      toolChangeCount,
      lengthCompCount,
    },
  };
}

/**
 * Independently parses emitted G-code text, audits basic modal controller semantics
 * (G90/G91, G94 feed mode, Grbl M6 prohibition), and checks every decoded G0 rapid move
 * against fixtures and tool/holder envelopes.
 */
export function validateGCodeRapidClearance(
  gcode: string,
  tool: CamToolSpec,
  options: CamGCodeReplayOptions = {},
): CamGCodeValidationResult {
  const fixtures = options.fixtures ?? [];
  const margin = Math.max(0, options.clearanceMarginMM ?? 0);
  const config = resolvePostConfig(
    options.postConfig
      ? {
          ...options.postConfig,
          ...(options.dialect ? { dialect: options.dialect } : {}),
          ...(options.units ? { units: options.units } : {}),
        }
      : {
          dialect: options.dialect ?? 'grbl',
          ...(options.units ? { units: options.units } : {}),
        },
  );
  const expectedUnits: CamPostUnits | null = options.units ?? (options.postConfig?.units ?? null);
  const collisions: CamRapidCollision[] = [];
  const modalErrors: string[] = [];
  const offsetsDecl = options.offsets;
  const wcsSet = new Set<string>(VALID_WCS_CODES);

  let pos: [number, number, number] = options.startPosition
    ? [options.startPosition[0], options.startPosition[1], options.startPosition[2]]
    : [0, 0, 0];
  let motion: 'G0' | 'G1' | 'G2' | 'G3' | null = null;
  let plane: 'XY' | 'XZ' | 'YZ' = 'XY';
  let absoluteMode = true;
  let feedModePerMin = false;
  let unitScaleToMM = config.units === 'inch' ? MM_PER_INCH : 1;
  let sawUnitWord = false;
  let coolantOn = false;
  let totalBlocks = 0;
  let rapidMovesChecked = 0;
  let feedMovesChecked = 0;
  let activeTool: CamToolSpec = tool;
  let stagedToolNumber: number | null = tool.number ?? null;
  let activeToolNumber: number | null = tool.number ?? 1;
  let activeWcs: CamWcsCode | null = null;
  let activeHRegister: number | null = null;
  let lengthCompSign: 0 | 1 | -1 = 0;
  let activeDRegister: number | null = null;
  let cutterCompMode: 'off' | 'left' | 'right' = 'off';
  let reportedMissingDeclaredWcs = false;
  const seenToolUsage = new Map<number, { usesLengthComp: boolean; usesDiameterComp: boolean }>();
  const recordToolUsage = (tNum: number, lenComp: boolean, diamComp: boolean) => {
    const prevU = seenToolUsage.get(tNum);
    seenToolUsage.set(tNum, {
      usesLengthComp: (prevU?.usesLengthComp ?? false) || lenComp,
      usesDiameterComp: (prevU?.usesDiameterComp ?? false) || diamComp,
    });
  };

  let mMinX = Number.POSITIVE_INFINITY, mMaxX = Number.NEGATIVE_INFINITY;
  let mMinY = Number.POSITIVE_INFINITY, mMaxY = Number.NEGATIVE_INFINITY;
  let mMinZ = Number.POSITIVE_INFINITY, mMaxZ = Number.NEGATIVE_INFINITY;
  let hasMachinePoint = false;
  const expandMachineBounds = (pt: CamVec3) => {
    const wcsEntry = activeWcs ? resolveWorkOffset(offsetsDecl, activeWcs) : undefined;
    const wOrigin = wcsEntry?.declared && wcsEntry.originMM ? wcsEntry.originMM : null;
    if (!wOrigin) return;
    const hEntry = activeHRegister !== null
      ? resolveToolOffsetByLengthRegister(offsetsDecl, activeHRegister)
      : undefined;
    const hEff = lengthCompSign !== 0 ? (getEffectiveToolLengthOffsetMM(hEntry) ?? 0) * lengthCompSign : 0;
    const mx = wOrigin[0] + pt[0];
    const my = wOrigin[1] + pt[1];
    const mz = wOrigin[2] + pt[2] + hEff;
    if (mx < mMinX) mMinX = mx;
    if (mx > mMaxX) mMaxX = mx;
    if (my < mMinY) mMinY = my;
    if (my > mMaxY) mMaxY = my;
    if (mz < mMinZ) mMinZ = mz;
    if (mz > mMaxZ) mMaxZ = mz;
    hasMachinePoint = true;
  };

  const lookupTool = (toolNum: number): CamToolSpec | undefined => {
    const tbl = options.toolTable;
    if (!tbl) return undefined;
    if (tbl instanceof Map) return tbl.get(toolNum);
    return (tbl as Readonly<Record<number, CamToolSpec>>)[toolNum];
  };

  const sampleGCodeArcPolyline = (
    start: CamVec3,
    end: CamVec3,
    dir: 'G2' | 'G3',
    arcPlane: 'XY' | 'XZ' | 'YZ',
    offsets: { i?: number; j?: number; k?: number; r?: number },
  ): readonly CamVec3[] | null => {
    // Right-handed ISO 6983 / RS-274D arc planes (e_u x e_v = +e_w):
    // G17 XY viewed from +Z: [X, Y, Z] = [0, 1, 2]
    // G18 ZX viewed from +Y: [Z, X, Y] = [2, 0, 1] (u=Z/K, v=X/I, w=Y)
    // G19 YZ viewed from +X: [Y, Z, X] = [1, 2, 0]
    const [uAxis, vAxis, wAxis]: [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2] =
      arcPlane === 'XY' ? [0, 1, 2] : arcPlane === 'XZ' ? [2, 0, 1] : [1, 2, 0];
    const offArr = [offsets.i, offsets.j, offsets.k];
    const hasIJK = offsets.i !== undefined || offsets.j !== undefined || offsets.k !== undefined;
    let cu = 0;
    let cv = 0;
    let radius = 0;
    if (hasIJK) {
      cu = start[uAxis] + (offArr[uAxis] ?? 0);
      cv = start[vAxis] + (offArr[vAxis] ?? 0);
      radius = Math.hypot(start[uAxis] - cu, start[vAxis] - cv);
      if (radius <= 1e-9) return null;
    } else if (offsets.r !== undefined && Math.abs(offsets.r) > 1e-9) {
      const du = end[uAxis] - start[uAxis];
      const dv = end[vAxis] - start[vAxis];
      const chord = Math.hypot(du, dv);
      if (chord <= 1e-9) return null;
      radius = Math.max(Math.abs(offsets.r), chord * 0.5);
      const h = Math.sqrt(Math.max(0, radius * radius - chord * chord * 0.25));
      const mu = (start[uAxis] + end[uAxis]) * 0.5;
      const mv = (start[vAxis] + end[vAxis]) * 0.5;
      const side = (dir === 'G3' ? 1 : -1) * (offsets.r >= 0 ? 1 : -1);
      cu = mu + side * h * (-dv / chord);
      cv = mv + side * h * (du / chord);
    } else {
      return null;
    }
    const startAngle = Math.atan2(start[vAxis] - cv, start[uAxis] - cu);
    const endAngle = Math.atan2(end[vAxis] - cv, end[uAxis] - cu);
    let sweep = endAngle - startAngle;
    if (dir === 'G3') {
      if (sweep <= 1e-9) sweep += Math.PI * 2;
    } else {
      if (sweep >= -1e-9) sweep -= Math.PI * 2;
    }
    const arcLen = Math.hypot(radius * Math.abs(sweep), end[wAxis] - start[wAxis]);
    const stepsByAngle = Math.ceil((Math.abs(sweep) * 180) / (Math.PI * 5));
    const stepsByLen = Math.ceil(arcLen / 2);
    const steps = Math.max(8, Math.min(360, Math.max(stepsByAngle, stepsByLen)));
    const pts: CamVec3[] = [start];
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const angle = startAngle + sweep * t;
      const p: [number, number, number] = [0, 0, 0];
      p[uAxis] = cu + radius * Math.cos(angle);
      p[vAxis] = cv + radius * Math.sin(angle);
      p[wAxis] = start[wAxis] + (end[wAxis] - start[wAxis]) * t;
      pts.push(p);
    }
    pts.push(end);
    return pts;
  };

  const rawLines = gcode.split(/\r?\n/);
  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx++) {
    const cleaned = rawLines[lineIdx]
      .replace(/\([^)]*\)/g, ' ')
      .replace(/;.*$/, '')
      .trim();
    if (!cleaned || cleaned === '%' || /^O\d+$/i.test(cleaned)) continue;
    totalBlocks++;

    const tokens = cleaned.toUpperCase().split(/\s+/).filter(t => !/^N\d+$/.test(t));
    let targetX = pos[0], targetY = pos[1], targetZ = pos[2];
    let hasAxis = false;
    let hasArcOffset = false;
    const arcOffsets: { i?: number; j?: number; k?: number; r?: number } = {};

    // Pass 1: Process modal words and tool staging/changes before evaluating coordinates.
    let sawToolChange = false;
    let isMachineHomeBlock = false;
    let sawG43 = false;
    let sawG44 = false;
    let sawG49 = false;
    let blockCutterComp: 'G40' | 'G41' | 'G42' | null = null;
    let blockH: number | null = null;
    let blockD: number | null = null;

    const parsedWcs = parseWcsFromTokens(tokens, wcsSet);
    if (parsedWcs.error) {
      if (!options.requireSafetyModals) {
        modalErrors.push(`Line ${lineIdx + 1}: ${parsedWcs.error}`);
      }
    } else if (parsedWcs.wcs) {
      activeWcs = parsedWcs.wcs;
      if (offsetsDecl && !options.requireSafetyModals) {
        if (offsetsDecl.workOffsets.activeWcs && activeWcs !== offsetsDecl.workOffsets.activeWcs) {
          modalErrors.push(
            `Line ${lineIdx + 1}: WCS modal ${activeWcs} does not match declared activeWcs ${offsetsDecl.workOffsets.activeWcs}`,
          );
        }
        const entry = resolveWorkOffset(offsetsDecl, activeWcs);
        if (!entry || !entry.declared || !entry.originMM) {
          modalErrors.push(`Line ${lineIdx + 1}: WCS modal ${activeWcs} references undeclared work offset in WorkOffsetTable`);
        }
      }
    }

    for (const tok of tokens) {
      if (tok === 'G0' || tok === 'G00') motion = 'G0';
      else if (tok === 'G1' || tok === 'G01') motion = 'G1';
      else if (tok === 'G2' || tok === 'G02') motion = 'G2';
      else if (tok === 'G3' || tok === 'G03') motion = 'G3';
      else if (tok === 'G17') plane = 'XY';
      else if (tok === 'G18') plane = 'XZ';
      else if (tok === 'G19') plane = 'YZ';
      else if (tok === 'G28' || tok === 'G30' || tok === 'G53') isMachineHomeBlock = true;
      else if (tok === 'G43') sawG43 = true;
      else if (tok === 'G44') sawG44 = true;
      else if (tok === 'G49') sawG49 = true;
      else if (tok === 'G40') blockCutterComp = 'G40';
      else if (tok === 'G41') blockCutterComp = 'G41';
      else if (tok === 'G42') blockCutterComp = 'G42';
      else if (/^H\d+$/.test(tok)) blockH = Number(tok.slice(1));
      else if (/^D\d+$/.test(tok)) blockD = Number(tok.slice(1));
      else if (tok === 'G20') {
        sawUnitWord = true;
        unitScaleToMM = MM_PER_INCH;
        if (expectedUnits === 'mm') {
          modalErrors.push(`Line ${lineIdx + 1}: Unit mismatch — emitted G20 (inch) but post config expects mm (G21)`);
        }
      } else if (tok === 'G21') {
        sawUnitWord = true;
        unitScaleToMM = 1;
        if (expectedUnits === 'inch') {
          modalErrors.push(`Line ${lineIdx + 1}: Unit mismatch — emitted G21 (mm) but post config expects inch (G20)`);
        }
      } else if (tok === 'G90') absoluteMode = true;
      else if (tok === 'G91') absoluteMode = false;
      else if (tok === 'G94') feedModePerMin = true;
      else if (tok === 'G93') feedModePerMin = false;
      else if (/^T\d+$/.test(tok)) {
        stagedToolNumber = Number(tok.slice(1));
        if (!config.toolChange.supported) {
          activeToolNumber = stagedToolNumber;
          const resolved = lookupTool(stagedToolNumber);
          if (resolved) activeTool = resolved;
        }
      } else if (tok === 'M6' || tok === 'M06') {
        sawToolChange = true;
        if (!config.toolChange.supported) {
          modalErrors.push(`Line ${lineIdx + 1}: Post "${config.id}" does not support automatic tool change (${tok})`);
        }
      } else if (tok === 'M7' || tok === 'M07') {
        if (!config.coolant.supportedModes.includes('mist') && !config.coolant.supportedModes.includes('both')) {
          modalErrors.push(`Line ${lineIdx + 1}: Post "${config.id}" does not support mist coolant (${tok})`);
        }
        coolantOn = true;
      } else if (tok === 'M8' || tok === 'M08') {
        if (!config.coolant.supportedModes.includes('flood') && !config.coolant.supportedModes.includes('both')) {
          modalErrors.push(`Line ${lineIdx + 1}: Post "${config.id}" does not support flood coolant (${tok})`);
        }
        coolantOn = true;
      } else if (tok === 'M9' || tok === 'M09') {
        coolantOn = false;
      } else if ((tok === 'M30' || tok === 'M02' || tok === 'M2') && coolantOn) {
        modalErrors.push(`Line ${lineIdx + 1}: Program ended (${tok}) while coolant was still active (missing ${config.coolant.offCode})`);
      }
    }
    if (sawToolChange && stagedToolNumber !== null) {
      activeToolNumber = stagedToolNumber;
      const resolved = lookupTool(stagedToolNumber);
      if (resolved) activeTool = resolved;
      recordToolUsage(stagedToolNumber, false, false);
    }
    if (sawG49) {
      lengthCompSign = 0;
      activeHRegister = null;
    }
    if (sawG43 || sawG44) {
      const lenCode = sawG44 ? 'G44' : 'G43';
      lengthCompSign = sawG44 ? -1 : 1;
      activeHRegister = blockH;
      if (activeToolNumber !== null) recordToolUsage(activeToolNumber, true, false);
      if (offsetsDecl && !options.requireSafetyModals) {
        const declaredTool = activeToolNumber !== null
          ? resolveToolOffsetByToolNumber(offsetsDecl, activeToolNumber)
          : undefined;
        const expectedH = declaredTool?.lengthOffsetRegister ?? activeToolNumber;
        if (blockH === null) {
          modalErrors.push(`Line ${lineIdx + 1}: ${lenCode} tool-length compensation missing H-register word`);
        } else if (expectedH !== null && blockH !== expectedH) {
          modalErrors.push(
            `Line ${lineIdx + 1}: ${lenCode} H${blockH} does not match declared lengthOffsetRegister H${expectedH} for active tool T${activeToolNumber}`,
          );
        } else {
          const hEntry = resolveToolOffsetByLengthRegister(offsetsDecl, blockH);
          if (!hEntry || !hEntry.lengthDeclared || hEntry.lengthOffsetMM === undefined) {
            modalErrors.push(`Line ${lineIdx + 1}: ${lenCode} H${blockH} references undeclared tool length offset in ToolOffsetTable`);
          }
        }
      }
    }
    if (blockCutterComp === 'G40') {
      cutterCompMode = 'off';
      activeDRegister = null;
    } else if (blockCutterComp === 'G41' || blockCutterComp === 'G42') {
      cutterCompMode = blockCutterComp === 'G41' ? 'left' : 'right';
      activeDRegister = blockD;
      if (activeToolNumber !== null) recordToolUsage(activeToolNumber, false, true);
      if (offsetsDecl && !options.requireSafetyModals) {
        const declaredTool = activeToolNumber !== null
          ? resolveToolOffsetByToolNumber(offsetsDecl, activeToolNumber)
          : undefined;
        const expectedD = declaredTool?.diameterOffsetRegister ?? activeToolNumber;
        if (blockD === null) {
          modalErrors.push(`Line ${lineIdx + 1}: ${blockCutterComp} cutter compensation missing D-register word`);
        } else if (expectedD !== null && blockD !== expectedD) {
          modalErrors.push(
            `Line ${lineIdx + 1}: ${blockCutterComp} D${blockD} does not match declared diameterOffsetRegister D${expectedD} for active tool T${activeToolNumber}`,
          );
        } else {
          const dEntry = resolveToolOffsetByDiameterRegister(offsetsDecl, blockD);
          if (!dEntry || !dEntry.diameterDeclared || dEntry.diameterOffsetMM === undefined) {
            modalErrors.push(`Line ${lineIdx + 1}: ${blockCutterComp} D${blockD} references undeclared tool diameter offset in ToolOffsetTable`);
          }
        }
      }
    }

    // Pass 2: Evaluate axis and arc offset words (X/Y/Z/I/J/K/R) using resolved modal state.
    for (const tok of tokens) {
      if (/^[XYZIJKR][+-]?\d/.test(tok) || /^[XYZIJKR][+-]?\./.test(tok)) {
        const val = Number(tok.slice(1));
        if (!Number.isFinite(val)) {
          modalErrors.push(`Line ${lineIdx + 1}: Non-finite coordinate word ${tok}`);
          continue;
        }
        const valMM = val * unitScaleToMM;
        const ch = tok[0];
        if (ch === 'X') { hasAxis = true; targetX = absoluteMode ? valMM : pos[0] + valMM; }
        else if (ch === 'Y') { hasAxis = true; targetY = absoluteMode ? valMM : pos[1] + valMM; }
        else if (ch === 'Z') { hasAxis = true; targetZ = absoluteMode ? valMM : pos[2] + valMM; }
        else if (ch === 'I') { hasArcOffset = true; arcOffsets.i = valMM; }
        else if (ch === 'J') { hasArcOffset = true; arcOffsets.j = valMM; }
        else if (ch === 'K') { hasArcOffset = true; arcOffsets.k = valMM; }
        else if (ch === 'R') { hasArcOffset = true; arcOffsets.r = valMM; }
      }
    }

    if (isMachineHomeBlock) continue;
    if (!hasAxis && !(hasArcOffset && (motion === 'G2' || motion === 'G3'))) continue;
    const prev: CamVec3 = [pos[0], pos[1], pos[2]];
    const next: CamVec3 = [targetX, targetY, targetZ];

    if (offsetsDecl) {
      if (
        activeWcs === null
        && (offsetsDecl.workOffsets.activeWcs || offsetsDecl.workOffsets.entries.length > 0)
        && !options.requireSafetyModals
        && !reportedMissingDeclaredWcs
      ) {
        reportedMissingDeclaredWcs = true;
        const expectedLabel = offsetsDecl.workOffsets.activeWcs
          ? `declared WCS ${offsetsDecl.workOffsets.activeWcs}`
          : 'any declared WCS from WorkOffsetTable';
        modalErrors.push(
          `Line ${lineIdx + 1}: Motion issued without activating ${expectedLabel}`,
        );
      }
      expandMachineBounds(prev);
      expandMachineBounds(next);
    }

    const declaredDiamEff = cutterCompMode !== 'off' && activeDRegister !== null
      ? getEffectiveToolDiameterOffsetMM(resolveToolOffsetByDiameterRegister(offsetsDecl, activeDRegister))
      : undefined;
    const effectiveToolForCheck: CamToolSpec = declaredDiamEff !== undefined && declaredDiamEff > 0
      ? { ...activeTool, diameterMM: declaredDiamEff }
      : activeTool;

    if (motion === 'G0') {
      rapidMovesChecked++;
      const hasXY = Math.hypot(next[0] - prev[0], next[1] - prev[1]) > 1e-6;
      const dz = next[2] - prev[2];
      if (hasXY && dz < -1e-6) {
        collisions.push({
          moveIndex: lineIdx + 1,
          target: 'diagonal-rapid-descent',
          position: next,
          penetrationMM: Math.abs(dz),
          message: `G-code line ${lineIdx + 1}: combined XY+Z rapid descent (${dz.toFixed(3)} mm)`,
        });
      }
      if (fixtures.length > 0) {
        checkSegmentFixtures(lineIdx + 1, prev, next, effectiveToolForCheck, fixtures, options.holder, margin, collisions, 'Rapid');
      }
    } else if (motion === 'G1') {
      feedMovesChecked++;
      if (config.requireFeedModePerMin && !feedModePerMin) {
        modalErrors.push(`Line ${lineIdx + 1}: G1 feed move issued without G94 units-per-minute feed mode`);
      }
      if (fixtures.length > 0) {
        checkSegmentFixtures(lineIdx + 1, prev, next, effectiveToolForCheck, fixtures, options.holder, margin, collisions, 'Feed');
      }
    } else if (motion === 'G2' || motion === 'G3') {
      feedMovesChecked++;
      if (config.requireFeedModePerMin && !feedModePerMin) {
        modalErrors.push(`Line ${lineIdx + 1}: ${motion} arc feed move issued without G94 units-per-minute feed mode`);
      }
      const arcPts = sampleGCodeArcPolyline(prev, next, motion, plane, arcOffsets);
      if (!arcPts) {
        modalErrors.push(`Line ${lineIdx + 1}: ${motion} arc move missing valid I/J/K or R offset`);
      } else if (fixtures.length > 0) {
        const lineHits: CamRapidCollision[] = [];
        for (let k = 1; k < arcPts.length; k++) {
          checkSegmentFixtures(lineIdx + 1, arcPts[k - 1], arcPts[k], effectiveToolForCheck, fixtures, options.holder, margin, lineHits, 'Arc');
        }
        // Keep worst penetration per (fixtureId, target) on this arc block
        const worstByKey = new Map<string, CamRapidCollision>();
        for (const h of lineHits) {
          const key = `${h.target}:${h.fixtureId ?? ''}`;
          const prevHit = worstByKey.get(key);
          if (!prevHit || h.penetrationMM > prevHit.penetrationMM) {
            worstByKey.set(key, h);
          }
        }
        collisions.push(...worstByKey.values());
      }
    }
    pos = [targetX, targetY, targetZ];
  }

  if (expectedUnits !== null && !sawUnitWord) {
    modalErrors.push(`Missing explicit unit modal word (${expectedUnits === 'inch' ? 'G20' : 'G21'}) for post "${config.id}"`);
  }

  if (options.requireSafetyModals) {
    const safetyAudit = auditGCodeSafetyModals(gcode, config, offsetsDecl);
    for (const err of safetyAudit.errors) {
      modalErrors.push(err);
    }
  }

  const inspectionWcs: CamWcsCode = activeWcs ?? offsetsDecl?.workOffsets.activeWcs ?? config.wcs;
  if (seenToolUsage.size === 0 && activeToolNumber !== null) {
    recordToolUsage(activeToolNumber, lengthCompSign !== 0, cutterCompMode !== 'off');
  }
  const offsetInspection = inspectCamOffsetUsage(offsetsDecl, {
    activeWcs: inspectionWcs,
    tools: [...seenToolUsage.entries()].map(([toolNumber, flags]) => ({
      toolNumber,
      usesLengthComp: flags.usesLengthComp,
      usesDiameterComp: flags.usesDiameterComp,
    })),
  });
  const machineBoundsMM = hasMachinePoint
    ? { min: [mMinX, mMinY, mMinZ] as CamVec3, max: [mMaxX, mMaxY, mMaxZ] as CamVec3 }
    : null;

  const machineRes = options.machine
    ? validateGCodeAgainstMachine(gcode, options.machine)
    : undefined;
  return {
    ok: collisions.length === 0 && modalErrors.length === 0 && (machineRes ? machineRes.ok : true),
    totalBlocks,
    rapidMovesChecked,
    feedMovesChecked,
    collisions,
    modalErrors,
    ...(machineRes ? { machineViolations: machineRes.violations } : {}),
    ...(offsetsDecl !== undefined ? { machineBoundsMM } : {}),
    offsetInspection,
    undeclaredAssumptions: offsetInspection.undeclaredAssumptions,
  };
}

export {
  CAM_OFFSET_DECLARATION_SCHEMA,
  VALID_STANDARD_WCS_CODES,
  MAX_EXTENDED_WCS_P,
  normalizeWcsCode,
  isValidWcsCode,
  createWorkOffsetTable,
  createToolOffsetTable,
  createCamOffsetDeclaration,
  resolveWorkOffset,
  resolveToolOffsetByToolNumber,
  resolveToolOffsetByLengthRegister,
  resolveToolOffsetByDiameterRegister,
  getEffectiveToolLengthOffsetMM,
  getEffectiveToolDiameterOffsetMM,
  inspectCamOffsetUsage,
  formatOffsetHeaderComments,
  serializeCamOffsetDeclaration,
  deserializeCamOffsetDeclaration,
  type CamStandardWcsCode,
  type CamExtendedWcsCode,
  type CamWcsCode,
  type CamOffsetVec3,
  type CamRotaryOffsetsDeg,
  type WorkOffsetEntryInput,
  type WorkOffsetEntry,
  type WorkOffsetTable,
  type ToolOffsetEntryInput,
  type ToolOffsetEntry,
  type ToolOffsetTable,
  type CamOffsetDeclarationInput,
  type CamOffsetDeclaration,
  type CamOffsetAssumptionKind,
  type CamOffsetAssumption,
  type CamOffsetToolUsageSpec,
  type CamOffsetUsageInput,
  type CamOffsetResolvedToolSummary,
  type CamOffsetInspectionReport,
} from './cam-offset-tables.js';

export {
  CAM_POST_CONFIG_SCHEMA,
  MM_PER_INCH,
  VALID_WCS_CODES,
  BUILTIN_POST_CONFIGS,
  getBuiltinPostConfig,
  resolvePostConfig,
  createCustomPostConfig,
  renderPostTemplate,
  formatPostComment,
  sanitizePostComment,
  resolveOperationCoolant,
  serializePostConfig,
  deserializePostConfig,
  type CamPostDialect,
  type CamPostUnits,
  type CamWorkCoordinateSystem,
  type CamCoolantMode,
  type CamCommentStyle,
  type CamPostToolChangeConfig,
  type CamPostCoolantConfig,
  type CamPostSpindleConfig,
  type CamPostConfig,
  type CamPostConfigOverride,
  type CamPostTemplateContext,
} from './post-processor.js';

export {
  CAM_TOOL_LIBRARY_SCHEMA,
  BUILTIN_CAM_TOOL_ENTRIES,
  createDefaultToolLibrary,
  createToolLibrary,
  upsertLibraryTool,
  removeLibraryTool,
  resolveLibraryTool,
  toCamToolSpec,
  serializeToolLibrary,
  deserializeToolLibrary,
  recommendCuttingParameters,
  type CamLibraryToolKind,
  type CamToolSubstrate,
  type CamToolLibraryEntry,
  type CamToolLibrary,
  type CamParamProvenanceSource,
  type CamProvenancedValue,
  type CamCuttingWarningCode,
  type CamCuttingWarning,
  type CamMachineEnvelopeLimits,
  type CamFeedsSpeedsRequest,
  type CamChatterSummary,
  type CamFeedsSpeedsRecommendation,
} from './tool-library.js';

export {
  CamOperationError,
  generateFaceToolpath2D,
  generateHelixBoreToolpath,
  generateDeburrToolpath,
  applyDogboneDressup,
  applyTabDressup,
  type CamOperationErrorCode,
  type CamFacePattern,
  type CamFaceOptions,
  type CamHelixHoleSpec,
  type CamHelixBoreOptions,
  type CamDeburrOptions,
  type CamDogboneStyle,
  type CamDogboneOptions,
  type CamGougeExclusionCircle,
  type CamDogboneResult,
  type CamTabOptions,
  type CamTabPlacement,
  type CamTabResult,
} from './cam-operations-25d.js';

export {
  CAM_MACHINE_DEFINITION_SCHEMA,
  BUILTIN_MACHINE_DEFINITIONS,
  serializeMachineDefinition,
  deserializeMachineDefinition,
  validateToolpathAgainstMachine,
  validateGCodeAgainstMachine,
  convertVectricPostProcessor,
  type CamAxisLimits,
  type CamRotaryAxisLimits,
  type CamMachineAxesSpec,
  type CamMachineLimitsSpec,
  type CamMachineToolMagazineSpec,
  type CamMachineReviewStatus,
  type CamMachineDefinition,
  type CamMachineViolationCode,
  type CamMachineViolation,
  type CamMachineValidationResult,
  type CamPostConversionItem,
  type CamPostConversionReport,
  type CamPostConversionResult,
} from './machine-definition.js';

export {
  CAM_PIPELINE_JOB_SCHEMA,
  validateContourForOffset,
  buildCamJobFromFeatures,
  type CamPipelineFeatureKind,
  type CamPipelineFeatureInput,
  type CamPipelineInput,
  type CamPipelineOperationEntry,
  type CamPipelineSkippedFeature,
  type CamPipelineSetupGroup,
  type CamPipelineValidationSummary,
  type CamPipelineJob,
  type SafeOffsetResult,
} from './cam-pipeline.js';
