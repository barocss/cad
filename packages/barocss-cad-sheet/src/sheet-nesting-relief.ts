// #1560: Sheet Metal Corner Relief Geometry & 2D Laser/CNC Sheet Nesting Engine.
//
// Provides:
//   1. Parametric sheet-metal corner relief generators ('round' | 'square' | 'obround' | 'tear' | 'v-notch')
//      with thickness/bend-radius minimum sizing rules and 2D flat-pattern loop splicing.
//   2. 2D polygonal Laser/CNC sheet nesting engine (Bottom-Left-Fill with exact polygon-polygon
//      clearance checks, concave interlocking, discrete rotation & grain-lock constraints, multi-sheet
//      allocation, material utilization %, cut-length & pierce-count metrics).

export type XY2D = readonly [number, number];

export type CornerReliefStyle = 'round' | 'square' | 'obround' | 'tear' | 'v-notch';

export interface CornerReliefSpec {
  readonly style: CornerReliefStyle;
  /** Bend intersection vertex in flat-pattern 2D coordinates (mm). */
  readonly corner: XY2D;
  /** Incoming edge unit direction pointing into the corner. */
  readonly dirIn: XY2D;
  /** Outgoing edge unit direction pointing away from the corner. */
  readonly dirOut: XY2D;
  /** Sheet thickness in mm. */
  readonly thicknessMM: number;
  /** Inside bend radius in mm. */
  readonly bendRadiusMM: number;
  /** Optional explicit relief size (radius or half-width in mm); defaults to recommended minimum. */
  readonly sizeMM?: number;
  /** Optional depth extension along the corner bisector for obround/square/v-notch (mm). */
  readonly depthMM?: number;
  /** Arc tessellation segments for round/obround reliefs (default: 12). */
  readonly arcSegments?: number;
}

export interface CornerReliefGeometry {
  readonly style: CornerReliefStyle;
  readonly sizeMM: number;
  readonly depthMM: number;
  readonly entryPoint: XY2D;
  readonly exitPoint: XY2D;
  readonly points: readonly XY2D[];
  readonly cutoutAreaMM2: number;
  readonly cutLengthMM: number;
}

export interface NestPart2D {
  readonly id: string;
  /** Outer closed CCW (or CW) polygon vertices in mm. */
  readonly outer: readonly XY2D[];
  /** Optional inner cutout loops (holes, slots) in mm. */
  readonly holes?: readonly (readonly XY2D[])[];
  /** Number of copies to nest (default: 1). */
  readonly quantity?: number;
  /** Allowed rotation angles in degrees (default: [0, 90, 180, 270], or [0, 180] if grainLocked). */
  readonly rotationAnglesDeg?: readonly number[];
  /** If true, restricts rotations to 0° / 180° to preserve rolling/brush grain direction. */
  readonly grainLocked?: boolean;
}

export interface NestSheetSpec {
  readonly widthMM: number;
  readonly heightMM: number;
  /** Unusable border trim margin on all four edges (default: 5 mm). */
  readonly marginMM?: number;
  /** Minimum web spacing between adjacent parts (default: 3 mm). */
  readonly partGapMM?: number;
  /** Laser/plasma kerf width added to clearance (default: 0.2 mm). */
  readonly kerfMM?: number;
  /** Maximum number of sheets to allocate (default: 16). */
  readonly maxSheets?: number;
  /** Candidate grid step for fine packing search in mm (default: auto-scaled from sheet size). */
  readonly gridStepMM?: number;
}

export interface NestedPartPlacement {
  readonly partId: string;
  readonly instanceIndex: number;
  readonly sheetIndex: number;
  readonly translationMM: XY2D;
  readonly rotationDeg: number;
  readonly outer: readonly XY2D[];
  readonly holes: readonly (readonly XY2D[])[];
  readonly bounds: readonly [number, number, number, number]; // [minX, minY, maxX, maxY]
  readonly areaMM2: number;
  readonly cutLengthMM: number;
  readonly pierceCount: number;
}

export interface NestedSheetSummary {
  readonly sheetIndex: number;
  readonly widthMM: number;
  readonly heightMM: number;
  readonly placedCount: number;
  readonly placedAreaMM2: number;
  readonly sheetAreaMM2: number;
  readonly utilization: number; // [0, 1]
  readonly scrapRatio: number;  // [0, 1]
  readonly totalCutLengthMM: number;
  readonly totalPierces: number;
  readonly placements: readonly NestedPartPlacement[];
}

export interface NestResult2D {
  readonly sheetCount: number;
  readonly totalPlaced: number;
  readonly totalRequested: number;
  readonly overallUtilization: number;
  readonly totalCutLengthMM: number;
  readonly totalPierces: number;
  readonly sheets: readonly NestedSheetSummary[];
  readonly unplacedPartIds: readonly string[];
}

function norm2(v: XY2D): [number, number] {
  const l = Math.hypot(v[0], v[1]);
  return l > 1e-12 ? [v[0] / l, v[1] / l] : [1, 0];
}

function polygonSignedArea(pts: readonly XY2D[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p0 = pts[i], p1 = pts[(i + 1) % pts.length];
    a += p0[0] * p1[1] - p1[0] * p0[1];
  }
  return 0.5 * a;
}

function polygonPerimeter(pts: readonly XY2D[]): number {
  let p = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    p += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return p;
}

function polylineLength(pts: readonly XY2D[]): number {
  let p = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    p += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
  }
  return p;
}

/**
 * Computes the recommended minimum sheet-metal corner relief radius/half-width in mm
 * from sheet thickness `thicknessMM` and inside bend radius `bendRadiusMM`.
 */
export function recommendedCornerReliefSize(thicknessMM: number, bendRadiusMM: number): number {
  if (!Number.isFinite(thicknessMM) || thicknessMM <= 0) {
    throw new RangeError('thicknessMM must be a finite positive number');
  }
  if (!Number.isFinite(bendRadiusMM) || bendRadiusMM < 0) {
    throw new RangeError('bendRadiusMM must be a finite non-negative number');
  }
  const t = Math.max(0.1, thicknessMM);
  const r = Math.max(0, bendRadiusMM);
  return Math.max(t, 0.5 * (r + t));
}

const VALID_CORNER_RELIEF_STYLES: ReadonlySet<CornerReliefStyle> = new Set<CornerReliefStyle>([
  'round',
  'square',
  'obround',
  'tear',
  'v-notch',
]);

/**
 * Generates a 2D sheet-metal corner relief cutout polyline around a bend intersection vertex.
 */
export function generateCornerRelief(spec: CornerReliefSpec): CornerReliefGeometry {
  if (!VALID_CORNER_RELIEF_STYLES.has(spec.style)) {
    throw new RangeError(`Unsupported corner relief style: ${String(spec.style)}`);
  }
  if (
    !Array.isArray(spec.corner) || !Number.isFinite(spec.corner[0]) || !Number.isFinite(spec.corner[1])
    || !Array.isArray(spec.dirIn) || !Number.isFinite(spec.dirIn[0]) || !Number.isFinite(spec.dirIn[1])
    || !Array.isArray(spec.dirOut) || !Number.isFinite(spec.dirOut[0]) || !Number.isFinite(spec.dirOut[1])
  ) {
    throw new RangeError('corner, dirIn, and dirOut must be finite 2D vectors');
  }
  if (spec.sizeMM !== undefined && !Number.isFinite(spec.sizeMM)) {
    throw new RangeError(`sizeMM must be finite (got ${spec.sizeMM})`);
  }
  if (spec.depthMM !== undefined && !Number.isFinite(spec.depthMM)) {
    throw new RangeError(`depthMM must be finite (got ${spec.depthMM})`);
  }
  if (spec.arcSegments !== undefined && !Number.isFinite(spec.arcSegments)) {
    throw new RangeError(`arcSegments must be finite (got ${spec.arcSegments})`);
  }
  const size = Math.max(0.1, spec.sizeMM ?? recommendedCornerReliefSize(spec.thicknessMM, spec.bendRadiusMM));
  const depth = Math.max(size, spec.depthMM ?? size * 1.6);
  const segs = Math.max(4, Math.min(256, Math.floor(spec.arcSegments ?? 12)));

  // Edge unit vectors pointing AWAY from the corner along the two flanges.
  const uIn = norm2([-spec.dirIn[0], -spec.dirIn[1]]);
  const uOut = norm2(spec.dirOut);
  // Interior bisector pointing into the solid plate away from the notch opening.
  const bisRaw: XY2D = [uIn[0] + uOut[0], uIn[1] + uOut[1]];
  const bis = Math.hypot(bisRaw[0], bisRaw[1]) > 1e-9
    ? norm2(bisRaw)
    : norm2([-uIn[1], uIn[0]]);
  // Perpendicular to bisector (from entry side toward exit side)
  let perp: [number, number] = [-bis[1], bis[0]];
  if (perp[0] * (uOut[0] - uIn[0]) + perp[1] * (uOut[1] - uIn[1]) < 0) {
    perp = [-perp[0], -perp[1]];
  }

  const cx = spec.corner[0], cy = spec.corner[1];
  const pt = (alongBis: number, alongPerp: number): XY2D => [
    cx + bis[0] * alongBis + perp[0] * alongPerp,
    cy + bis[1] * alongBis + perp[1] * alongPerp,
  ];

  const entryPoint: XY2D = [cx + uIn[0] * size, cy + uIn[1] * size];
  const exitPoint: XY2D = [cx + uOut[0] * size, cy + uOut[1] * size];
  const points: XY2D[] = [];

  switch (spec.style) {
    case 'tear': {
      // Minimal zero-width slit/tear relief right to the bend corner.
      points.push(entryPoint, [cx, cy], exitPoint);
      break;
    }
    case 'v-notch': {
      // Triangular V-notch extending to `depth` along the interior bisector.
      points.push(entryPoint, pt(depth, 0), exitPoint);
      break;
    }
    case 'square': {
      // Rectangular cutout aligned with the corner bisector.
      points.push(entryPoint, pt(depth, -size), pt(depth, size), exitPoint);
      break;
    }
    case 'round': {
      // Semicircular / circular relief centered at corner shifted along bisector.
      const center = pt(size * 0.5, 0);
      const a0 = Math.atan2(entryPoint[1] - center[1], entryPoint[0] - center[0]);
      const a1 = Math.atan2(exitPoint[1] - center[1], exitPoint[0] - center[0]);
      let sweep = a1 - a0;
      while (sweep <= -Math.PI) sweep += 2 * Math.PI;
      while (sweep > Math.PI) sweep -= 2 * Math.PI;
      // Pick the arc that passes through the interior bisector direction (+bis).
      const midA = a0 + 0.5 * sweep;
      const midDot = Math.cos(midA) * bis[0] + Math.sin(midA) * bis[1];
      if (midDot < 0) {
        sweep = sweep > 0 ? sweep - 2 * Math.PI : sweep + 2 * Math.PI;
      }
      const rArc = Math.hypot(entryPoint[0] - center[0], entryPoint[1] - center[1]);
      for (let i = 0; i <= segs; i++) {
        const ang = a0 + (sweep * i) / segs;
        points.push([center[0] + rArc * Math.cos(ang), center[1] + rArc * Math.sin(ang)]);
      }
      break;
    }
    case 'obround': {
      // Straight slot walls parallel to `bis` matching entry/exit perpendicular half-width,
      // capped by a tangent semicircle of radius `halfWidth` at `capCenterBis >= entryBis`.
      const entryBis = size * (uIn[0] * bis[0] + uIn[1] * bis[1]);
      const halfWidth = Math.max(1e-6, size * Math.abs(uOut[0] * perp[0] + uOut[1] * perp[1]));
      const capCenterBis = Math.max(entryBis, depth - halfWidth);
      const capCenter = pt(capCenterBis, 0);
      const hasStraightWalls = capCenterBis > entryBis + 1e-9;
      if (hasStraightWalls) {
        points.push(entryPoint);
      }
      const startAngle = Math.atan2(-perp[1], -perp[0]);
      const endAngle = Math.atan2(perp[1], perp[0]);
      let sweep = endAngle - startAngle;
      while (sweep <= -Math.PI) sweep += 2 * Math.PI;
      while (sweep > Math.PI) sweep -= 2 * Math.PI;
      const midA = startAngle + 0.5 * sweep;
      if (Math.cos(midA) * bis[0] + Math.sin(midA) * bis[1] < 0) {
        sweep = sweep > 0 ? sweep - 2 * Math.PI : sweep + 2 * Math.PI;
      }
      for (let i = 0; i <= segs; i++) {
        const ang = startAngle + (sweep * i) / segs;
        points.push([
          capCenter[0] + halfWidth * Math.cos(ang),
          capCenter[1] + halfWidth * Math.sin(ang),
        ]);
      }
      if (hasStraightWalls) {
        points.push(exitPoint);
      }
      break;
    }
  }

  // Approximate enclosed cutout area relative to the corner vertex.
  const closedLoop: XY2D[] = [[cx, cy], ...points];
  const cutoutAreaMM2 = Math.abs(polygonSignedArea(closedLoop));
  const cutLengthMM = polylineLength(points);

  return {
    style: spec.style,
    sizeMM: size,
    depthMM: depth,
    entryPoint,
    exitPoint,
    points,
    cutoutAreaMM2,
    cutLengthMM,
  };
}

/**
 * Splices corner relief cutouts into specified vertex indices of a closed 2D flat-pattern loop.
 */
export function applyCornerReliefsToLoop(
  loop: readonly XY2D[],
  cornerIndices: readonly number[],
  options: {
    readonly style: CornerReliefStyle;
    readonly thicknessMM: number;
    readonly bendRadiusMM: number;
    readonly sizeMM?: number;
    readonly depthMM?: number;
  },
): { readonly loop: readonly XY2D[]; readonly reliefs: readonly CornerReliefGeometry[] } {
  const n = loop.length;
  const idxSet = new Set(cornerIndices.filter(i => i >= 0 && i < n));
  const out: XY2D[] = [];
  const reliefs: CornerReliefGeometry[] = [];

  for (let i = 0; i < n; i++) {
    if (!idxSet.has(i)) {
      out.push(loop[i]);
      continue;
    }
    const prev = loop[(i - 1 + n) % n];
    const curr = loop[i];
    const next = loop[(i + 1) % n];
    const dirIn = norm2([curr[0] - prev[0], curr[1] - prev[1]]);
    const dirOut = norm2([next[0] - curr[0], next[1] - curr[1]]);
    const relief = generateCornerRelief({
      style: options.style,
      corner: curr,
      dirIn,
      dirOut,
      thicknessMM: options.thicknessMM,
      bendRadiusMM: options.bendRadiusMM,
      ...(options.sizeMM !== undefined ? { sizeMM: options.sizeMM } : {}),
      ...(options.depthMM !== undefined ? { depthMM: options.depthMM } : {}),
    });
    reliefs.push(relief);
    for (const p of relief.points) out.push(p);
  }

  return { loop: out, reliefs };
}

// ---- Exact 2D Polygon Clearance & Nesting Helpers ----

function rotateAndTranslatePoly(pts: readonly XY2D[], angleDeg: number, tx: number, ty: number): XY2D[] {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad), s = Math.sin(rad);
  return pts.map(([x, y]) => [x * c - y * s + tx, x * s + y * c + ty]);
}

function polyBounds(pts: readonly XY2D[]): [number, number, number, number] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const x = pts[i][0], y = pts[i][1];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

function pointInPoly(p: XY2D, poly: readonly XY2D[]): boolean {
  let inside = false;
  const px = p[0], py = p[1];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = ((yi > py) !== (yj > py))
      && (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-18) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointSegDist2(p: XY2D, a: XY2D, b: XY2D): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (l2 <= 1e-18) return (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  const px = a[0] + t * dx, py = a[1] + t * dy;
  return (p[0] - px) ** 2 + (p[1] - py) ** 2;
}

function segmentsIntersect(a0: XY2D, a1: XY2D, b0: XY2D, b1: XY2D): boolean {
  const orient = (p: XY2D, q: XY2D, r: XY2D) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const o1 = orient(a0, a1, b0), o2 = orient(a0, a1, b1);
  const o3 = orient(b0, b1, a0), o4 = orient(b0, b1, a1);
  if (o1 * o2 < 0 && o3 * o4 < 0) return true;
  const onSeg = (p: XY2D, q: XY2D, r: XY2D) =>
    Math.abs(orient(p, q, r)) <= 1e-9
    && r[0] >= Math.min(p[0], q[0]) - 1e-9 && r[0] <= Math.max(p[0], q[0]) + 1e-9
    && r[1] >= Math.min(p[1], q[1]) - 1e-9 && r[1] <= Math.max(p[1], q[1]) + 1e-9;
  return onSeg(a0, a1, b0) || onSeg(a0, a1, b1) || onSeg(b0, b1, a0) || onSeg(b0, b1, a1);
}

/**
 * Exact 2D polygon clearance test: returns true if `polyA` and `polyB` overlap or come closer
 * than `minClearance` mm (supporting concave interlocking!).
 */
function polygonsCollide(
  polyA: readonly XY2D[],
  boundsA: readonly [number, number, number, number],
  polyB: readonly XY2D[],
  boundsB: readonly [number, number, number, number],
  minClearance: number,
): boolean {
  const pad = minClearance - 1e-7;
  if (
    boundsA[2] + pad <= boundsB[0] || boundsB[2] + pad <= boundsA[0]
    || boundsA[3] + pad <= boundsB[1] || boundsB[3] + pad <= boundsA[1]
  ) {
    return false;
  }
  const nA = polyA.length, nB = polyB.length;
  // 1. Edge-edge intersection or minimum distance < minClearance
  const c2 = pad > 0 ? pad * pad : 0;
  for (let i = 0; i < nA; i++) {
    const a0 = polyA[i], a1 = polyA[(i + 1) % nA];
    for (let j = 0; j < nB; j++) {
      const b0 = polyB[j], b1 = polyB[(j + 1) % nB];
      if (segmentsIntersect(a0, a1, b0, b1)) return true;
      if (c2 > 0) {
        if (
          pointSegDist2(a0, b0, b1) < c2
          || pointSegDist2(a1, b0, b1) < c2
          || pointSegDist2(b0, a0, a1) < c2
          || pointSegDist2(b1, a0, a1) < c2
        ) {
          return true;
        }
      }
    }
  }
  // 2. Containment check (one polygon wholly inside the other)
  if (pointInPoly(polyA[0], polyB) || pointInPoly(polyB[0], polyA)) return true;
  return false;
}

interface NormalizedVariant {
  readonly angleDeg: number;
  readonly outer: readonly XY2D[]; // shifted so bounds start at (0, 0)
  readonly holes: readonly (readonly XY2D[])[];
  readonly width: number;
  readonly height: number;
  readonly shiftX: number;
  readonly shiftY: number;
}

function buildPartVariants(part: NestPart2D): readonly NormalizedVariant[] {
  const rawAngles = part.rotationAnglesDeg
    ?? (part.grainLocked ? [0, 180] : [0, 90, 180, 270]);
  const angles = [...new Set(rawAngles.map(a => ((a % 360) + 360) % 360))]
    .filter(a => Number.isFinite(a) && (!part.grainLocked || a === 0 || a === 180));
  const holes = part.holes ?? [];

  return angles.map(angleDeg => {
    const rotOuter = rotateAndTranslatePoly(part.outer, angleDeg, 0, 0);
    const [minX, minY, maxX, maxY] = polyBounds(rotOuter);
    const shiftX = -minX, shiftY = -minY;
    const outer = rotOuter.map(([x, y]): XY2D => [x + shiftX, y + shiftY]);
    const rotHoles = holes.map(h => rotateAndTranslatePoly(h, angleDeg, shiftX, shiftY));
    return {
      angleDeg,
      outer,
      holes: rotHoles,
      width: maxX - minX,
      height: maxY - minY,
      shiftX,
      shiftY,
    };
  });
}

/**
 * Nests 2D sheet-metal polygonal parts onto rectangular stock sheets using Bottom-Left-Fill
 * with exact polygon-polygon clearance checks (supporting concave interlocking), discrete
 * rotation / grain-lock constraints, and multi-sheet allocation.
 */
export function nestSheetParts2D(
  parts: readonly NestPart2D[],
  sheet: NestSheetSpec,
): NestResult2D {
  const sheetW = sheet.widthMM;
  const sheetH = sheet.heightMM;
  if (!Number.isFinite(sheetW) || !(sheetW > 0) || !Number.isFinite(sheetH) || !(sheetH > 0)) {
    throw new RangeError(`sheet widthMM and heightMM must be finite and positive (got ${sheetW} × ${sheetH})`);
  }
  if (sheet.marginMM !== undefined && !Number.isFinite(sheet.marginMM)) {
    throw new RangeError(`sheet marginMM must be finite (got ${sheet.marginMM})`);
  }
  if (sheet.partGapMM !== undefined && !Number.isFinite(sheet.partGapMM)) {
    throw new RangeError(`sheet partGapMM must be finite (got ${sheet.partGapMM})`);
  }
  if (sheet.kerfMM !== undefined && !Number.isFinite(sheet.kerfMM)) {
    throw new RangeError(`sheet kerfMM must be finite (got ${sheet.kerfMM})`);
  }
  if (sheet.maxSheets !== undefined && (!Number.isFinite(sheet.maxSheets) || sheet.maxSheets < 1)) {
    throw new RangeError(`sheet maxSheets must be finite and >= 1 (got ${sheet.maxSheets})`);
  }
  if (sheet.gridStepMM !== undefined && (!Number.isFinite(sheet.gridStepMM) || sheet.gridStepMM <= 0)) {
    throw new RangeError(`sheet gridStepMM must be finite and > 0 (got ${sheet.gridStepMM})`);
  }
  const margin = Math.max(0, sheet.marginMM ?? 5);
  const gap = Math.max(0, sheet.partGapMM ?? 3);
  const kerf = Math.max(0, sheet.kerfMM ?? 0.2);
  const clearance = gap + kerf;
  const maxSheets = Math.max(1, Math.min(256, Math.floor(sheet.maxSheets ?? 16)));
  const usableMinX = margin, usableMinY = margin;
  const usableMaxX = sheetW - margin, usableMaxY = sheetH - margin;
  const usableW = Math.max(0, usableMaxX - usableMinX);
  const usableH = Math.max(0, usableMaxY - usableMinY);
  const MAX_NEST_GRID_SAMPLES = 256;
  const baseGridStep = Math.max(1, sheet.gridStepMM ?? Math.max(5, Math.min(usableW, usableH) / 24));
  const gridStepX = usableW > 0 ? Math.max(baseGridStep, usableW / MAX_NEST_GRID_SAMPLES) : baseGridStep;
  const gridStepY = usableH > 0 ? Math.max(baseGridStep, usableH / MAX_NEST_GRID_SAMPLES) : baseGridStep;

  interface WorkInstance {
    readonly partId: string;
    readonly instanceIndex: number;
    readonly areaMM2: number;
    readonly cutLengthMM: number;
    readonly pierceCount: number;
    readonly variants: readonly NormalizedVariant[];
  }

  const instances: WorkInstance[] = [];
  for (const p of parts) {
    if (p.quantity !== undefined && (!Number.isFinite(p.quantity) || p.quantity < 0)) {
      throw new RangeError(`part '${p.id}' quantity must be finite and >= 0 (got ${p.quantity})`);
    }
    if (!Array.isArray(p.outer) || p.outer.length < 3 || p.outer.some(pt => !Number.isFinite(pt[0]) || !Number.isFinite(pt[1]))) {
      throw new RangeError(`part '${p.id}' outer polygon must have at least 3 finite vertices`);
    }
    if (p.rotationAnglesDeg && p.rotationAnglesDeg.some(a => !Number.isFinite(a))) {
      throw new RangeError(`part '${p.id}' rotationAnglesDeg must contain only finite angles`);
    }
    const qty = Math.max(0, Math.min(10000, Math.floor(p.quantity ?? 1)));
    const holes = p.holes ?? [];
    const outerArea = Math.abs(polygonSignedArea(p.outer));
    if (!(outerArea > 1e-9)) {
      throw new RangeError(`part '${p.id}' outer polygon has zero or degenerate area`);
    }
    const holesArea = holes.reduce((s, h) => s + Math.abs(polygonSignedArea(h)), 0);
    const areaMM2 = Math.max(0, outerArea - holesArea);
    const cutLengthMM = polygonPerimeter(p.outer) + holes.reduce((s, h) => s + polygonPerimeter(h), 0);
    const pierceCount = 1 + holes.length;
    const variants = buildPartVariants(p);
    for (let q = 0; q < qty; q++) {
      instances.push({ partId: p.id, instanceIndex: q, areaMM2, cutLengthMM, pierceCount, variants });
    }
  }

  // Sort largest area first (classic FFD / BLF heuristic for maximum sheet utilization).
  instances.sort((a, b) => b.areaMM2 - a.areaMM2 || (b.variants[0]?.height ?? 0) - (a.variants[0]?.height ?? 0));

  interface ActiveSheet {
    readonly sheetIndex: number;
    readonly placements: NestedPartPlacement[];
  }
  const activeSheets: ActiveSheet[] = [{ sheetIndex: 0, placements: [] }];
  const unplacedPartIds: string[] = [];

  const tryPlaceOnSheet = (inst: WorkInstance, sh: ActiveSheet): NestedPartPlacement | null => {
    let best: {
      readonly scoreY: number;
      readonly scoreX: number;
      readonly variant: NormalizedVariant;
      readonly x: number;
      readonly y: number;
      readonly outer: readonly XY2D[];
      readonly bounds: readonly [number, number, number, number];
    } | null = null;

    // Collect candidate anchor coordinates from sheet origin, existing part bounds & vertices (for concave interlocking), plus coarse grid.
    const candXs = new Set<number>([usableMinX]);
    const candYs = new Set<number>([usableMinY]);
    for (const pl of sh.placements) {
      candXs.add(pl.bounds[0]);
      candXs.add(pl.bounds[2] + clearance);
      candYs.add(pl.bounds[1]);
      candYs.add(pl.bounds[3] + clearance);
      for (const [vx, vy] of pl.outer) {
        if (vx >= usableMinX && vx <= usableMaxX) candXs.add(vx + clearance);
        if (vy >= usableMinY && vy <= usableMaxY) candYs.add(vy + clearance);
      }
    }
    if (usableW > 0 && gridStepX > 0) {
      const stepsX = Math.min(MAX_NEST_GRID_SAMPLES, Math.floor(usableW / gridStepX));
      for (let ix = 0; ix <= stepsX; ix++) {
        const gx = usableMinX + ix * gridStepX;
        if (gx < usableMaxX) candXs.add(gx);
      }
    }
    if (usableH > 0 && gridStepY > 0) {
      const stepsY = Math.min(MAX_NEST_GRID_SAMPLES, Math.floor(usableH / gridStepY));
      for (let iy = 0; iy <= stepsY; iy++) {
        const gy = usableMinY + iy * gridStepY;
        if (gy < usableMaxY) candYs.add(gy);
      }
    }

    const sortedXs = [...candXs].sort((a, b) => a - b);
    const sortedYs = [...candYs].sort((a, b) => a - b);

    for (const variant of inst.variants) {
      if (variant.width > usableW + 1e-6 || variant.height > usableH + 1e-6) continue;
      for (let yi = 0; yi < sortedYs.length; yi++) {
        const y = sortedYs[yi];
        if (y + variant.height > usableMaxY + 1e-6) break;
        if (best && y + variant.height > best.scoreY + 1e-6) break;
        for (let xi = 0; xi < sortedXs.length; xi++) {
          const x = sortedXs[xi];
          if (x + variant.width > usableMaxX + 1e-6) break;
          const scoreY = y + variant.height;
          if (best && (scoreY > best.scoreY + 1e-6 || (Math.abs(scoreY - best.scoreY) <= 1e-6 && x >= best.scoreX))) {
            continue;
          }
          const candBounds: [number, number, number, number] = [x, y, x + variant.width, y + variant.height];
          const candOuter = variant.outer.map(([px, py]): XY2D => [px + x, py + y]);

          let hit = false;
          for (let pi = 0; pi < sh.placements.length; pi++) {
            const existing = sh.placements[pi];
            if (polygonsCollide(candOuter, candBounds, existing.outer, existing.bounds, clearance)) {
              hit = true;
              break;
            }
          }
          if (!hit) {
            best = { scoreY, scoreX: x, variant, x, y, outer: candOuter, bounds: candBounds };
            break; // earliest X for this Y found
          }
        }
      }
    }

    if (!best) return null;
    const holes = best.variant.holes.map(h => h.map(([px, py]): XY2D => [px + best!.x, py + best!.y]));
    return {
      partId: inst.partId,
      instanceIndex: inst.instanceIndex,
      sheetIndex: sh.sheetIndex,
      translationMM: [best.x + best.variant.shiftX, best.y + best.variant.shiftY],
      rotationDeg: best.variant.angleDeg,
      outer: best.outer,
      holes,
      bounds: best.bounds,
      areaMM2: inst.areaMM2,
      cutLengthMM: inst.cutLengthMM,
      pierceCount: inst.pierceCount,
    };
  };

  for (const inst of instances) {
    let placed: NestedPartPlacement | null = null;
    for (const sh of activeSheets) {
      placed = tryPlaceOnSheet(inst, sh);
      if (placed) {
        sh.placements.push(placed);
        break;
      }
    }
    if (!placed && activeSheets.length < maxSheets) {
      const nextSheet: ActiveSheet = { sheetIndex: activeSheets.length, placements: [] };
      const p2 = tryPlaceOnSheet(inst, nextSheet);
      if (p2) {
        nextSheet.placements.push(p2);
        activeSheets.push(nextSheet);
        placed = p2;
      }
    }
    if (!placed) unplacedPartIds.push(inst.partId);
  }

  const sheetAreaMM2 = Math.max(1e-9, sheetW * sheetH);
  const nonEmptySheets = activeSheets.filter(s => s.placements.length > 0);
  const sheets: NestedSheetSummary[] = nonEmptySheets.map(sh => {
    const placedAreaMM2 = sh.placements.reduce((s, p) => s + p.areaMM2, 0);
    const totalCutLengthMM = sh.placements.reduce((s, p) => s + p.cutLengthMM, 0);
    const totalPierces = sh.placements.reduce((s, p) => s + p.pierceCount, 0);
    const utilization = Math.min(1, placedAreaMM2 / sheetAreaMM2);
    return {
      sheetIndex: sh.sheetIndex,
      widthMM: sheetW,
      heightMM: sheetH,
      placedCount: sh.placements.length,
      placedAreaMM2,
      sheetAreaMM2,
      utilization,
      scrapRatio: Math.max(0, 1 - utilization),
      totalCutLengthMM,
      totalPierces,
      placements: sh.placements,
    };
  });

  const totalPlaced = sheets.reduce((s, sh) => s + sh.placedCount, 0);
  const totalPlacedArea = sheets.reduce((s, sh) => s + sh.placedAreaMM2, 0);
  const overallUtilization = sheets.length > 0 ? Math.min(1, totalPlacedArea / (sheets.length * sheetAreaMM2)) : 0;
  const totalCutLengthMM = sheets.reduce((s, sh) => s + sh.totalCutLengthMM, 0);
  const totalPierces = sheets.reduce((s, sh) => s + sh.totalPierces, 0);

  return {
    sheetCount: sheets.length,
    totalPlaced,
    totalRequested: instances.length,
    overallUtilization,
    totalCutLengthMM,
    totalPierces,
    sheets,
    unplacedPartIds,
  };
}

// ---- 3. Variable K-Factor & Bend Table Lookup ----

export type SheetMaterialGrade =
  | 'aluminum-5052'
  | 'aluminum-6061'
  | 'mild-steel-crs'
  | 'stainless-304'
  | 'copper-c110';

export type BendProcessKind = 'air-bending' | 'bottoming' | 'coining';

export interface MaterialKFactorResult {
  readonly material: SheetMaterialGrade;
  readonly process: BendProcessKind;
  readonly thicknessMM: number;
  readonly bendRadiusMM: number;
  readonly bendAngleDeg: number;
  readonly rOverT: number;
  readonly kFactor: number;
  readonly neutralRadiusMM: number;
  readonly bendAllowanceMM: number;
  readonly outsideSetbackMM: number;
  readonly bendDeductionMM: number;
}

const MATERIAL_K_CURVES: Record<SheetMaterialGrade, readonly (readonly [number, number])[]> = {
  'aluminum-5052': [[0.5, 0.33], [1.0, 0.38], [2.0, 0.42], [4.0, 0.46], [8.0, 0.49]],
  'aluminum-6061': [[0.5, 0.35], [1.0, 0.40], [2.0, 0.44], [4.0, 0.47], [8.0, 0.495]],
  'mild-steel-crs': [[0.5, 0.36], [1.0, 0.41], [2.0, 0.445], [4.0, 0.475], [8.0, 0.495]],
  'stainless-304': [[0.5, 0.39], [1.0, 0.44], [2.0, 0.465], [4.0, 0.485], [8.0, 0.498]],
  'copper-c110': [[0.5, 0.32], [1.0, 0.36], [2.0, 0.405], [4.0, 0.45], [8.0, 0.485]],
};

const PROCESS_K_OFFSET: Record<BendProcessKind, number> = {
  'air-bending': 0,
  bottoming: 0.025,
  coining: 0.045,
};

/**
 * Looks up variable sheet-metal K-Factor by alloy grade, R/t ratio, and forming process,
 * computing exact Bend Allowance (BA), Outside Setback (OSSB), and Bend Deduction (BD).
 */
export function lookupMaterialKFactor(
  material: SheetMaterialGrade,
  thicknessMM: number,
  bendRadiusMM: number,
  bendAngleDeg = 90,
  process: BendProcessKind = 'air-bending',
): MaterialKFactorResult {
  if (!(Number.isFinite(thicknessMM) && thicknessMM > 0)) {
    throw new Error(`thicknessMM must be > 0 (got ${thicknessMM})`);
  }
  if (!(Number.isFinite(bendRadiusMM) && bendRadiusMM >= 0)) {
    throw new Error(`bendRadiusMM must be >= 0 (got ${bendRadiusMM})`);
  }
  if (!(Number.isFinite(bendAngleDeg) && bendAngleDeg > 0 && bendAngleDeg < 180)) {
    throw new Error(`bendAngleDeg must lie in (0, 180) (got ${bendAngleDeg})`);
  }
  if (typeof material !== 'string' || !Object.hasOwn(MATERIAL_K_CURVES, material)) {
    throw new Error(`Unsupported sheet material grade: ${String(material)}`);
  }
  if (typeof process !== 'string' || !Object.hasOwn(PROCESS_K_OFFSET, process)) {
    throw new Error(`Unsupported bend process kind: ${String(process)}`);
  }
  const curve = MATERIAL_K_CURVES[material];
  const rOverT = bendRadiusMM / thicknessMM;
  let k = curve[curve.length - 1][1];
  if (rOverT <= curve[0][0]) {
    k = curve[0][1];
  } else {
    for (let i = 0; i + 1 < curve.length; i++) {
      const [x0, y0] = curve[i];
      const [x1, y1] = curve[i + 1];
      if (rOverT >= x0 && rOverT <= x1) {
        const u = (rOverT - x0) / (x1 - x0);
        k = y0 + (y1 - y0) * u;
        break;
      }
    }
  }
  const kFactor = Math.max(0.25, Math.min(0.5, k + PROCESS_K_OFFSET[process]));
  const rad = (bendAngleDeg * Math.PI) / 180;
  const neutralRadiusMM = bendRadiusMM + kFactor * thicknessMM;
  const bendAllowanceMM = rad * neutralRadiusMM;
  const outsideSetbackMM = Math.tan(0.5 * rad) * (bendRadiusMM + thicknessMM);
  const bendDeductionMM = 2 * outsideSetbackMM - bendAllowanceMM;

  return {
    material,
    process,
    thicknessMM,
    bendRadiusMM,
    bendAngleDeg,
    rOverT,
    kFactor,
    neutralRadiusMM,
    bendAllowanceMM,
    outsideSetbackMM,
    bendDeductionMM,
  };
}

// ---- 4. Press Brake Bend-Sequence Collision Simulator ----

export type EnclosureFlangeSide = 'front' | 'back' | 'left' | 'right';

export interface BendSequenceFlange {
  readonly id: string;
  readonly side: EnclosureFlangeSide;
  readonly heightMM: number;
  readonly angleDeg?: number;
  /** Optional inward return lip (hem/stiffening flange) length in mm. */
  readonly returnLipMM?: number;
}

export interface PressBrakeToolingSpec {
  readonly punchHeightMM: number;
  readonly punchBodyWidthMM: number;
  readonly gooseneckReliefMM: number;
  readonly dieOpeningMM: number;
}

export interface BendSequenceStepResult {
  readonly stepIndex: number;
  readonly flangeId: string;
  readonly side: EnclosureFlangeSide;
  readonly clearanceMM: number;
  readonly collision: boolean;
  readonly reason: string;
}

export interface BendSequenceSimulationResult {
  readonly collisionFree: boolean;
  readonly collidingStepIndex: number | null;
  readonly minClearanceMM: number;
  readonly steps: readonly BendSequenceStepResult[];
  readonly recommendedOrder: readonly string[];
}

/**
 * Simulates a press-brake bend sequence on a multi-flange sheet-metal enclosure and checks
 * punch-beam / gooseneck clearance against previously bent perpendicular and opposing walls.
 */
export function simulateBendSequence(
  enclosure: {
    readonly baseWidthMM: number;
    readonly baseDepthMM: number;
    readonly flanges: readonly BendSequenceFlange[];
  },
  order: readonly string[],
  tooling: PressBrakeToolingSpec,
): BendSequenceSimulationResult {
  if (!Number.isFinite(enclosure.baseWidthMM) || !(enclosure.baseWidthMM > 0) || !Number.isFinite(enclosure.baseDepthMM) || !(enclosure.baseDepthMM > 0)) {
    throw new RangeError('enclosure baseWidthMM and baseDepthMM must be finite and positive');
  }
  if (
    !Number.isFinite(tooling.punchHeightMM) || !(tooling.punchHeightMM > 0)
    || !Number.isFinite(tooling.punchBodyWidthMM) || !(tooling.punchBodyWidthMM >= 0)
    || !Number.isFinite(tooling.gooseneckReliefMM) || !(tooling.gooseneckReliefMM >= 0)
    || !Number.isFinite(tooling.dieOpeningMM) || !(tooling.dieOpeningMM > 0)
  ) {
    throw new RangeError('press-brake tooling dimensions must be finite and valid');
  }
  const seenFlangeIds = new Set<string>();
  for (const fl of enclosure.flanges) {
    if (seenFlangeIds.has(fl.id)) {
      throw new RangeError(`duplicate flange id '${fl.id}' in enclosure.flanges`);
    }
    seenFlangeIds.add(fl.id);
    if (fl.side !== 'front' && fl.side !== 'back' && fl.side !== 'left' && fl.side !== 'right') {
      throw new RangeError(`flange '${fl.id}' side must be front, back, left, or right (got "${String(fl.side)}")`);
    }
    if (!Number.isFinite(fl.heightMM) || !(fl.heightMM >= 0)) {
      throw new RangeError(`flange '${fl.id}' heightMM must be finite and non-negative`);
    }
    if (fl.returnLipMM !== undefined && (!Number.isFinite(fl.returnLipMM) || !(fl.returnLipMM >= 0))) {
      throw new RangeError(`flange '${fl.id}' returnLipMM must be finite and non-negative`);
    }
  }
  const seenOrderIds = new Set<string>();
  for (const id of order) {
    if (seenOrderIds.has(id)) {
      throw new RangeError(`duplicate flange id '${id}' in bend sequence order`);
    }
    seenOrderIds.add(id);
  }
  const flangeById = new Map(enclosure.flanges.map(f => [f.id, f]));
  const evalOrder = (seq: readonly string[]): {
    readonly collisionFree: boolean;
    readonly collidingStepIndex: number | null;
    readonly minClearanceMM: number;
    readonly steps: BendSequenceStepResult[];
  } => {
    const bentSides = new Map<EnclosureFlangeSide, BendSequenceFlange>();
    const steps: BendSequenceStepResult[] = [];
    let minClearanceMM = Infinity;
    let collidingStepIndex: number | null = null;

    for (let i = 0; i < seq.length; i++) {
      const fl = flangeById.get(seq[i]);
      if (!fl) {
        throw new Error(`Unknown flange id '${seq[i]}' in bend sequence`);
      }
      const isHorizontalAxis = fl.side === 'front' || fl.side === 'back';
      const bendLengthMM = isHorizontalAxis ? enclosure.baseWidthMM : enclosure.baseDepthMM;
      const oppSide: EnclosureFlangeSide =
        fl.side === 'front' ? 'back' : fl.side === 'back' ? 'front' : fl.side === 'left' ? 'right' : 'left';
      const perpSides: readonly EnclosureFlangeSide[] = isHorizontalAxis ? ['left', 'right'] : ['front', 'back'];

      let clearanceMM = tooling.punchHeightMM - fl.heightMM;
      let reason = 'clear';

      // Check 1: Opposing flange vs gooseneck punch throat when box closes
      const oppFlange = bentSides.get(oppSide);
      if (oppFlange) {
        const span = isHorizontalAxis ? enclosure.baseDepthMM : enclosure.baseWidthMM;
        const effectiveSpan = span - (oppFlange.returnLipMM ?? 0) - (fl.returnLipMM ?? 0);
        const oppClear = effectiveSpan - tooling.punchBodyWidthMM + tooling.gooseneckReliefMM;
        if (oppClear < clearanceMM) {
          clearanceMM = oppClear;
          reason = oppClear < 0
            ? `opposing ${oppSide} wall traps punch throat (span=${effectiveSpan.toFixed(1)} mm)`
            : 'opposing wall clears gooseneck';
        }
      }

      // Check 2: Previously bent perpendicular flanges constrain punch height & side horns
      const bentPerps = perpSides.map(s => bentSides.get(s)).filter((x): x is BendSequenceFlange => x !== undefined);
      if (bentPerps.length === 2) {
        // Bending between two already-formed walls requires segmented horn clearance AND height clearance
        const maxPerpH = Math.max(bentPerps[0].heightMM, bentPerps[1].heightMM);
        const lipObstruction = (bentPerps[0].returnLipMM ?? 0) + (bentPerps[1].returnLipMM ?? 0);
        const hornClear = Math.min(
          tooling.punchHeightMM - maxPerpH - 4,
          bendLengthMM - lipObstruction - tooling.punchBodyWidthMM,
        );
        if (hornClear < clearanceMM) {
          clearanceMM = hornClear;
          reason = hornClear < 0
            ? `punch collides with previously bent ${perpSides.join('/')} walls (h=${maxPerpH} mm, lips=${lipObstruction} mm)`
            : 'segmented punch clears side walls';
        }
      } else if (bentPerps.length === 1) {
        const hClear = tooling.punchHeightMM - bentPerps[0].heightMM;
        if (hClear < clearanceMM) {
          clearanceMM = hClear;
          reason = hClear < 0 ? `side wall ${bentPerps[0].id} exceeds punch height` : 'single side wall clears punch';
        }
      }

      const collision = clearanceMM < 0;
      if (collision && collidingStepIndex === null) collidingStepIndex = i;
      if (clearanceMM < minClearanceMM) minClearanceMM = clearanceMM;

      steps.push({
        stepIndex: i,
        flangeId: fl.id,
        side: fl.side,
        clearanceMM: +clearanceMM.toFixed(2),
        collision,
        reason,
      });
      bentSides.set(fl.side, fl);
    }

    return {
      collisionFree: collidingStepIndex === null,
      collidingStepIndex,
      minClearanceMM: Number.isFinite(minClearanceMM) ? +minClearanceMM.toFixed(2) : 0,
      steps,
    };
  };

  const userEval = evalOrder(order);
  // Compute recommended order: bend flanges with return lips / taller heights on the shorter opposing axis LAST,
  // or bend open-ended longer axis first so shorter side walls do not trap the punch.
  const horiz = enclosure.flanges.filter(f => f.side === 'front' || f.side === 'back').map(f => f.id);
  const vert = enclosure.flanges.filter(f => f.side === 'left' || f.side === 'right').map(f => f.id);
  const candidates: readonly (readonly string[])[] = [
    order,
    [...horiz, ...vert],
    [...vert, ...horiz],
  ];
  let bestOrder = order;
  let bestEval = userEval;
  for (const cand of candidates) {
    if (cand.length !== enclosure.flanges.length) continue;
    const ev = evalOrder(cand);
    if ((ev.collisionFree && !bestEval.collisionFree) || (ev.collisionFree === bestEval.collisionFree && ev.minClearanceMM > bestEval.minClearanceMM)) {
      bestOrder = cand;
      bestEval = ev;
    }
  }

  return {
    collisionFree: userEval.collisionFree,
    collidingStepIndex: userEval.collidingStepIndex,
    minClearanceMM: userEval.minClearanceMM,
    steps: userEval.steps,
    recommendedOrder: bestOrder,
  };
}

// ---- 5. 2D Nesting Laser/CNC DXF & SVG Exporters ----

function dxfLwPolyline(layer: string, pts: readonly XY2D[], closed = true): string {
  const lines: string[] = [
    '0', 'LWPOLYLINE',
    '8', layer,
    '90', String(pts.length),
    '70', closed ? '1' : '0',
  ];
  for (const [x, y] of pts) {
    lines.push('10', x.toFixed(4), '20', y.toFixed(4));
  }
  return lines.join('\n');
}

/**
 * Exports a nested sheet layout into standard ASCII DXF with dedicated laser/CNC cut layers:
 * `SHEET_BORDER`, `CUT_OUTER`, `CUT_INNER`, and `PART_LABEL`.
 */
function assertFiniteNestedSheet(sheet: NestedSheetSummary, caller: string): void {
  if (!Number.isFinite(sheet.widthMM) || !(sheet.widthMM > 0) || !Number.isFinite(sheet.heightMM) || !(sheet.heightMM > 0)) {
    throw new RangeError(`${caller}: sheet widthMM and heightMM must be finite positive numbers (got ${String(sheet.widthMM)}x${String(sheet.heightMM)})`);
  }
  for (const pl of sheet.placements) {
    if (!pl.bounds.every(Number.isFinite)) {
      throw new RangeError(`${caller}: placement "${pl.partId}" has non-finite bounds`);
    }
    for (const pt of pl.outer) {
      if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
        throw new RangeError(`${caller}: placement "${pl.partId}" has non-finite outer coordinates`);
      }
    }
    for (const hole of pl.holes) {
      for (const pt of hole) {
        if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
          throw new RangeError(`${caller}: placement "${pl.partId}" has non-finite hole coordinates`);
        }
      }
    }
  }
}

export function exportNestedSheetDxf(sheet: NestedSheetSummary): string {
  assertFiniteNestedSheet(sheet, 'exportNestedSheetDxf');
  const entities: string[] = [];
  entities.push(dxfLwPolyline('SHEET_BORDER', [
    [0, 0],
    [sheet.widthMM, 0],
    [sheet.widthMM, sheet.heightMM],
    [0, sheet.heightMM],
  ], true));

  for (const pl of sheet.placements) {
    entities.push(dxfLwPolyline('CUT_OUTER', pl.outer, true));
    for (const h of pl.holes) {
      entities.push(dxfLwPolyline('CUT_INNER', h, true));
    }
    const cx = 0.5 * (pl.bounds[0] + pl.bounds[2]);
    const cy = 0.5 * (pl.bounds[1] + pl.bounds[3]);
    entities.push([
      '0', 'TEXT',
      '8', 'PART_LABEL',
      '10', cx.toFixed(4),
      '20', cy.toFixed(4),
      '40', '12.0',
      '1', `${pl.partId}#${pl.instanceIndex + 1}`,
    ].join('\n'));
  }

  return [
    '0', 'SECTION',
    '2', 'HEADER',
    '9', '$INSUNITS',
    '70', '4',
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'ENTITIES',
    ...entities,
    '0', 'ENDSEC',
    '0', 'EOF',
    '',
  ].join('\n');
}

const NEST_PALETTE = ['#3b82f6', '#10b981', '#f59e0b', '#a855f7', '#06b6d4', '#ec4899'];

/**
 * Renders a crisp 2D laser/CNC nesting sheet preview as SVG (with sheet stock border,
 * placed part polygons, inner cutout holes, part labels, and utilization header).
 */
export function exportNestedSheetSvg(sheet: NestedSheetSummary): string {
  assertFiniteNestedSheet(sheet, 'exportNestedSheetSvg');
  const pad = Math.max(20, sheet.widthMM * 0.03);
  const headerH = Math.max(40, sheet.heightMM * 0.07);
  const vbW = sheet.widthMM + pad * 2;
  const vbH = sheet.heightMM + pad * 2 + headerH;
  const colorByPart = new Map<string, string>();
  let ci = 0;
  for (const pl of sheet.placements) {
    if (!colorByPart.has(pl.partId)) {
      colorByPart.set(pl.partId, NEST_PALETTE[ci++ % NEST_PALETTE.length]);
    }
  }
  const mapY = (y: number) => pad + headerH + (sheet.heightMM - y);
  const polyPath = (pts: readonly XY2D[]) =>
    `${pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${(pad + x).toFixed(2)},${mapY(y).toFixed(2)}`).join(' ')} Z`;

  const shapes: string[] = [];
  for (const pl of sheet.placements) {
    const fill = colorByPart.get(pl.partId) ?? '#3b82f6';
    const dParts = [polyPath(pl.outer), ...pl.holes.map(polyPath)];
    shapes.push(
      `<path d="${dParts.join(' ')}" fill="${fill}" fill-opacity="0.32" fill-rule="evenodd" stroke="${fill}" stroke-width="${Math.max(1.2, sheet.widthMM * 0.0014).toFixed(2)}"/>`,
    );
    const cx = pad + 0.5 * (pl.bounds[0] + pl.bounds[2]);
    const cy = mapY(0.5 * (pl.bounds[1] + pl.bounds[3]));
    const fontSize = Math.max(10, Math.min(28, (pl.bounds[2] - pl.bounds[0]) * 0.12));
    shapes.push(
      `<text x="${cx.toFixed(1)}" y="${cy.toFixed(1)}" fill="#e2e8f0" font-family="monospace" font-size="${fontSize.toFixed(1)}" text-anchor="middle" dominant-baseline="central">${pl.partId}</text>`,
    );
  }

  const titleFont = Math.max(16, sheet.widthMM * 0.018);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vbW.toFixed(1)} ${vbH.toFixed(1)}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="${pad.toFixed(1)}" y="${(pad + headerH * 0.55).toFixed(1)}" fill="#f8fafc" font-family="monospace" font-size="${titleFont.toFixed(1)}" font-weight="bold">SHEET ${sheet.sheetIndex + 1} · ${sheet.widthMM}×${sheet.heightMM} mm · UTIL ${(sheet.utilization * 100).toFixed(1)}% · ${sheet.placedCount} PARTS · ${sheet.totalPierces} PIERCES</text>`,
    `<rect x="${pad.toFixed(1)}" y="${(pad + headerH).toFixed(1)}" width="${sheet.widthMM.toFixed(1)}" height="${sheet.heightMM.toFixed(1)}" fill="#1e293b" stroke="#64748b" stroke-width="${Math.max(1.5, sheet.widthMM * 0.002).toFixed(2)}"/>`,
    ...shapes,
    `</svg>`,
  ].join('');
}
