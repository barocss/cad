// #1561: 2.5D / 3-Axis CAM Toolpath Generator, Stock Z-Map Cut Simulation & ISO/GRBL G-Code Post-Processor.

export type CamXY2D = readonly [number, number];
export type CamVec3 = readonly [number, number, number];

export type CamToolKind = 'flat-endmill' | 'ball-nose' | 'bull-nose' | 'drill';

export interface CamToolSpec {
  readonly number?: number;
  readonly kind: CamToolKind;
  readonly diameterMM: number;
  /** Corner radius for bull-nose endmills in mm (0 for flat, diameter/2 for ball-nose). */
  readonly cornerRadiusMM?: number;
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
  readonly operation: 'profile-2d' | 'pocket-2d' | 'drill' | 'surface-lace-3d';
  readonly tool: CamToolSpec;
  readonly params: CamCutParams;
  readonly moves: readonly CamMove[];
  readonly stats: CamToolpathStats;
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
  readonly stats: CamToolpathStats;
}

export interface CamGCodeOptions {
  readonly programName?: string;
  /** Stock Grbl supports one preinstalled tool; no automatic tool-change command is emitted. */
  readonly dialect?: 'fanuc' | 'grbl';
  readonly lineNumbers?: boolean;
  readonly includeComments?: boolean;
  readonly decimals?: number;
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

/**
 * Offsets a closed CCW 2D polygon by `delta` mm (+delta = outward, -delta = inward)
 * with miter-limit clamping to prevent spikes at acute corners.
 */
function offsetPolygonCCW(polyCCW: readonly CamXY2D[], delta: number): CamXY2D[] {
  const n = polyCCW.length;
  if (n < 3 || Math.abs(delta) < 1e-9) return [...polyCCW];

  const out: CamXY2D[] = [];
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
      out.push([curr[0] + n1x * delta, curr[1] + n1y * delta]);
      continue;
    }
    const ux = bx / bLen, uy = by / bLen;
    const cosHalf = Math.max(0.25, ux * n1x + uy * n1y); // miter limit = 4x
    const miter = delta / cosHalf;
    out.push([curr[0] + ux * miter, curr[1] + uy * miter]);
  }

  // Reject collapsed inward offsets that flipped orientation
  if (delta < 0 && signedArea2D(out) <= 1e-6) return [];
  return out;
}

function buildZLevels(topZ: number, bottomZ: number, stepdown: number): number[] {
  const sd = Math.max(0.05, stepdown);
  if (bottomZ >= topZ - 1e-9) return [bottomZ];
  const levels: number[] = [];
  let z = topZ;
  while (z > bottomZ + 1e-9) {
    z = Math.max(bottomZ, z - sd);
    levels.push(z);
  }
  return levels;
}

/**
 * Generates a 2.5D contour/profile milling toolpath around a closed 2D polygon
 * with tool-radius + stock-to-leave offset, Z stepdowns, and climb/conventional direction.
 */
export function generateProfileToolpath2D(
  tool: CamToolSpec,
  params: CamCutParams,
  options: CamProfileOptions,
): CamToolpath {
  const side = options.side ?? 'outside';
  const dir = options.cutDirection ?? 'climb';
  const r = 0.5 * tool.diameterMM;
  const stock = Math.max(0, params.stockToLeaveMM ?? 0);
  const delta = side === 'outside' ? (r + stock) : side === 'inside' ? -(r + stock) : 0;

  const ccw = ensureCCW(options.contour);
  let path = offsetPolygonCCW(ccw, delta);
  if (path.length < 3) {
    return {
      operation: 'profile-2d',
      tool,
      params,
      moves: [],
      stats: estimateToolpathStats([], params.feedRateMMPerMin, params.rapidRateMMPerMin),
    };
  }

  // Climb milling: CW around outside, CCW around inside (for CW-spinning M3 spindle).
  const wantCCW = (side === 'inside' && dir === 'climb') || (side === 'outside' && dir === 'conventional');
  if (!wantCCW) path = [...path].reverse();

  const safeZ = params.safeZMM;
  const retractZ = params.retractZMM ?? Math.min(safeZ, options.topZMM + 2);
  const feed = params.feedRateMMPerMin;
  const plunge = params.plungeRateMMPerMin ?? feed * 0.4;
  const zLevels = buildZLevels(options.topZMM, options.bottomZMM, params.stepdownMM);

  const moves: CamMove[] = [];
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

  return {
    operation: 'profile-2d',
    tool,
    params,
    moves,
    stats: estimateToolpathStats(moves, feed, params.rapidRateMMPerMin),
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
  const r = 0.5 * tool.diameterMM;
  const stock = Math.max(0, params.stockToLeaveMM ?? 0);
  const insetPoly = offsetPolygonCCW(ensureCCW(options.boundary), -(r + stock));
  if (insetPoly.length < 3) {
    return {
      operation: 'pocket-2d',
      tool,
      params,
      moves: [],
      stats: estimateToolpathStats([], params.feedRateMMPerMin, params.rapidRateMMPerMin),
    };
  }

  const angleRad = ((options.rasterAngleDeg ?? 0) * Math.PI) / 180;
  const cosA = Math.cos(angleRad), sinA = Math.sin(angleRad);
  const toLocal = ([x, y]: CamXY2D): CamXY2D => [x * cosA + y * sinA, -x * sinA + y * cosA];
  const toWorld = (lx: number, ly: number): CamXY2D => [lx * cosA - ly * sinA, lx * sinA + ly * cosA];

  const localPoly = insetPoly.map(toLocal);
  let minY = Infinity, maxY = -Infinity;
  for (const [, y] of localPoly) {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const stepover = Math.max(0.1, tool.diameterMM * Math.max(0.05, Math.min(1, params.stepoverRatio ?? 0.4)));
  const safeZ = params.safeZMM;
  const retractZ = params.retractZMM ?? Math.min(safeZ, options.topZMM + 2);
  const feed = params.feedRateMMPerMin;
  const plunge = params.plungeRateMMPerMin ?? feed * 0.4;
  const zLevels = buildZLevels(options.topZMM, options.bottomZMM, params.stepdownMM);
  const finishPerim = options.finishPerimeter ?? true;

  // Short links are only defensible for convex offsets: a chord between
  // separate raster spans of a concave pocket can cross retained stock.
  const convexInset = insetPoly.every((p, i) => {
    const a = insetPoly[(i + 1) % insetPoly.length], b = insetPoly[(i + 2) % insetPoly.length];
    return (a[0] - p[0]) * (b[1] - a[1]) - (a[1] - p[1]) * (b[0] - a[0]) >= -1e-9;
  });
  const moves: CamMove[] = [];
  const enterStroke = (xy: CamXY2D, z: number) => {
    const prev = moves.at(-1);
    if (prev && prev.z !== safeZ) moves.push({ kind: 'rapid', x: prev.x, y: prev.y, z: safeZ });
    moves.push({ kind: 'rapid', x: xy[0], y: xy[1], z: safeZ });
    if (retractZ !== safeZ) moves.push({ kind: 'rapid', x: xy[0], y: xy[1], z: retractZ });
    moves.push({ kind: 'plunge', x: xy[0], y: xy[1], z, feedMMPerMin: plunge });
  };

  for (const z of zLevels) {
    let rowIdx = 0;
    for (let y = minY + 1e-4; y <= maxY - 1e-4; y += stepover) {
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
      rowIdx++;
    }

    if (finishPerim) {
      enterStroke(insetPoly[0], z);
      for (let i = 1; i <= insetPoly.length; i++) {
        const pt = insetPoly[i % insetPoly.length];
        moves.push({ kind: 'feed', x: pt[0], y: pt[1], z, feedMMPerMin: feed });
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
  const peck = options.peckDepthMM && options.peckDepthMM > 0 ? options.peckDepthMM : null;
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
  return 0; // flat-endmill / drill
}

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
  const [minX, minY, maxX, maxY] = options.bounds;
  const R = 0.5 * tool.diameterMM;
  const stock = Math.max(0, params.stockToLeaveMM ?? 0);
  const stepover = Math.max(0.1, tool.diameterMM * Math.max(0.05, Math.min(1, params.stepoverRatio ?? 0.25)));
  const sampleStep = Math.max(0.1, options.sampleStepMM ?? tool.diameterMM * 0.25);
  const rings = Math.max(1, Math.floor(options.toolSampleRings ?? 4));
  const dir = options.direction ?? 'x';

  // Precompute disk sample offsets (dx, dy, toolBottomOffset) for gouge-free CL height evaluation.
  const footprint: [number, number, number][] = [[0, 0, 0]];
  for (let ri = 1; ri <= rings; ri++) {
    const rad = (R * ri) / rings;
    const hOff = toolProfileHeight(tool, rad);
    const count = 8 * ri;
    for (let k = 0; k < count; k++) {
      const ang = (2 * Math.PI * k) / count;
      footprint.push([rad * Math.cos(ang), rad * Math.sin(ang), hOff]);
    }
  }

  const evalGougeFreeZ = (cx: number, cy: number): number => {
    let clZ = -Infinity;
    for (let i = 0; i < footprint.length; i++) {
      const [dx, dy, hOff] = footprint[i];
      const sx = Math.max(minX, Math.min(maxX, cx + dx));
      const sy = Math.max(minY, Math.min(maxY, cy + dy));
      const reqZ = options.heightFn(sx, sy) + stock - hOff;
      if (reqZ > clZ) clZ = reqZ;
    }
    return clZ;
  };

  const safeZ = params.safeZMM;
  const feed = params.feedRateMMPerMin;
  const plunge = params.plungeRateMMPerMin ?? feed * 0.4;
  const moves: CamMove[] = [];

  const primaryStart = dir === 'x' ? minY : minX;
  const primaryEnd = dir === 'x' ? maxY : maxX;
  const secStart = dir === 'x' ? minX : minY;
  const secEnd = dir === 'x' ? maxX : maxY;

  let passIdx = 0;
  for (let p = primaryStart; p <= primaryEnd + 1e-6; p += stepover) {
    const pv = Math.min(primaryEnd, p);
    const reverse = passIdx % 2 === 1;
    const pts: CamVec3[] = [];
    for (let s = secStart; s <= secEnd + 1e-6; s += sampleStep) {
      const sv = Math.min(secEnd, s);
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
    passIdx++;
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

/**
 * Simulates material removal of a 2.5D/3-axis toolpath on a rectangular stock Z-map heightfield,
 * computing removed volume (mm^3), remaining volume, max cut depth, and optional gouge checks.
 */
export function simulateCutZMap(
  toolpath: CamToolpath,
  stock: CamZMapSpec,
): CamCutSimulationResult {
  const nx = Math.max(4, Math.floor(stock.nx ?? 80));
  const ny = Math.max(4, Math.floor(stock.ny ?? 80));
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

  const stepSize = Math.max(0.25 * Math.min(dx, dy), 0.1 * R);
  const moves = toolpath.moves;
  for (let i = 1; i < moves.length; i++) {
    const prev = moves[i - 1];
    const curr = moves[i];
    if (curr.kind === 'rapid') continue;
    const len = Math.hypot(curr.x - prev.x, curr.y - prev.y, curr.z - prev.z);
    const steps = Math.max(1, Math.ceil(len / stepSize));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      stampToolAt(
        prev.x + (curr.x - prev.x) * t,
        prev.y + (curr.y - prev.y) * t,
        prev.z + (curr.z - prev.z) * t,
      );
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
          gougeCount++;
          if (gouge > maxGougeDepthMM) maxGougeDepthMM = gouge;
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
    stats: toolpath.stats,
  };
}

// ---- ISO / Fanuc / GRBL G-Code Post-Processor ----

/**
 * Emits modal-optimized ISO / Fanuc / GRBL G-code from one or more CAM toolpaths.
 */
export function emitGCode(
  toolpaths: readonly CamToolpath[],
  options: CamGCodeOptions = {},
): string {
  const dialect = options.dialect ?? 'grbl';
  if (dialect === 'grbl') {
    const active = toolpaths.filter(tp => tp.moves.length > 0);
    const tool = active[0]?.tool;
    if (tool && active.some(({ tool: other }) =>
      (other.number ?? 1) !== (tool.number ?? 1) || other.kind !== tool.kind
      || other.diameterMM !== tool.diameterMM || (other.cornerRadiusMM ?? 0) !== (tool.cornerRadiusMM ?? 0)
      || other.fluteLengthMM !== tool.fluteLengthMM
    )) throw new RangeError('Stock Grbl preview requires one preinstalled tool; split programs by tool');
  }
  const decimals = Math.max(1, Math.min(6, Math.floor(options.decimals ?? 3)));
  const useN = options.lineNumbers ?? false;
  const comments = options.includeComments ?? true;
  const fmt = (v: number) => Number(v.toFixed(decimals)).toFixed(decimals).replace(/\.?0+$/, '') || '0';

  const lines: string[] = [];
  let lineNo = 10;
  const push = (cmd: string) => {
    lines.push(useN ? `N${lineNo} ${cmd}` : cmd);
    lineNo += 10;
  };

  if (dialect === 'fanuc') {
    lines.push('%');
    if (options.programName) lines.push(`O${options.programName.replace(/\D/g, '').slice(0, 4) || '1000'}`);
  }
  if (comments) {
    lines.push(`(${options.programName ?? 'BAROCSS_CAM'} - ${dialect.toUpperCase()})`);
  }
  push(dialect === 'grbl' ? 'G90 G21 G17 G94' : 'G90 G21 G17');

  let lastToolNum = -1;
  for (const tp of toolpaths) {
    const first = tp.moves[0];
    if (!first) continue;
    if (first.kind !== 'rapid' || ![first.x, first.y, first.z, tp.params.safeZMM].every(Number.isFinite)) {
      throw new RangeError('CAM post requires a finite rapid entry and clearance plane');
    }
    const clearanceZ = Math.max(tp.params.safeZMM, first.z);
    const tNum = tp.tool.number ?? 1;
    if (comments) {
      lines.push(`(OP: ${tp.operation}, T${tNum} ${tp.tool.kind} D${fmt(tp.tool.diameterMM)}mm)`);
    }
    if (dialect === 'fanuc' && tNum !== lastToolNum) {
      push(`T${tNum} M06`);
      lastToolNum = tNum;
    }
    push(`S${Math.round(tp.params.spindleRpm)} M3`);

    // Do not rely on controller-specific interpolation of an initial XYZ rapid.
    // Establish the configured clearance before issuing any lateral travel.
    push(`G0 Z${fmt(clearanceZ)}`);
    push(`G0 X${fmt(first.x)} Y${fmt(first.y)}`);
    let lastG = 'G0';
    let lastX = first.x;
    let lastY = first.y;
    let lastZ = clearanceZ;
    let lastF: number | null = null;

    for (const m of tp.moves) {
      const g = m.kind === 'rapid' ? 'G0' : 'G1';
      const parts: string[] = [];
      if (g !== lastG) { parts.push(g); lastG = g; }
      if (lastX === null || Math.abs(m.x - lastX) > 1e-6) { parts.push(`X${fmt(m.x)}`); lastX = m.x; }
      if (lastY === null || Math.abs(m.y - lastY) > 1e-6) { parts.push(`Y${fmt(m.y)}`); lastY = m.y; }
      if (lastZ === null || Math.abs(m.z - lastZ) > 1e-6) { parts.push(`Z${fmt(m.z)}`); lastZ = m.z; }
      if (g === 'G1') {
        const f = m.feedMMPerMin ?? tp.params.feedRateMMPerMin;
        if (lastF === null || Math.abs(f - lastF) > 1e-6) {
          parts.push(`F${fmt(f)}`);
          lastF = f;
        }
      }
      if (parts.length > 0) push(parts.join(' '));
    }
  }

  push('M5');
  push('M30');
  if (dialect === 'fanuc') lines.push('%');
  return lines.join('\n') + '\n';
}
