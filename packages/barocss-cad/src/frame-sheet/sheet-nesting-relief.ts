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
  const t = Math.max(0.1, thicknessMM);
  const r = Math.max(0, bendRadiusMM);
  return Math.max(t, 0.5 * (r + t));
}

/**
 * Generates a 2D sheet-metal corner relief cutout polyline around a bend intersection vertex.
 */
export function generateCornerRelief(spec: CornerReliefSpec): CornerReliefGeometry {
  const size = Math.max(0.1, spec.sizeMM ?? recommendedCornerReliefSize(spec.thicknessMM, spec.bendRadiusMM));
  const depth = Math.max(size, spec.depthMM ?? size * 1.6);
  const segs = Math.max(4, Math.floor(spec.arcSegments ?? 12));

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
      // Straight slot walls + semicircular cap at `depth` along bisector.
      const capCenter = pt(Math.max(size, depth - size), 0);
      points.push(entryPoint);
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
        points.push([capCenter[0] + size * Math.cos(ang), capCenter[1] + size * Math.sin(ang)]);
      }
      points.push(exitPoint);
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
  const margin = Math.max(0, sheet.marginMM ?? 5);
  const gap = Math.max(0, sheet.partGapMM ?? 3);
  const kerf = Math.max(0, sheet.kerfMM ?? 0.2);
  const clearance = gap + kerf;
  const maxSheets = Math.max(1, Math.floor(sheet.maxSheets ?? 16));
  const usableMinX = margin, usableMinY = margin;
  const usableMaxX = sheetW - margin, usableMaxY = sheetH - margin;
  const usableW = Math.max(0, usableMaxX - usableMinX);
  const usableH = Math.max(0, usableMaxY - usableMinY);
  const gridStep = Math.max(1, sheet.gridStepMM ?? Math.max(5, Math.min(usableW, usableH) / 24));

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
    const qty = Math.max(0, Math.floor(p.quantity ?? 1));
    const holes = p.holes ?? [];
    const outerArea = Math.abs(polygonSignedArea(p.outer));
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
    for (let gx = usableMinX; gx < usableMaxX; gx += gridStep) candXs.add(gx);
    for (let gy = usableMinY; gy < usableMaxY; gy += gridStep) candYs.add(gy);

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
