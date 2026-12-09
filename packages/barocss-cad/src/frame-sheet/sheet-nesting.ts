// SigmaNEST / Trumpf TruTops / SolidWorks Nesting — True-Shape 2D Sheet-Metal & Laser-Cut Nesting (#2270 Item 3):
// Supports arbitrary non-convex polygons & direct FlatPattern conversion, multi-orientation grain rules,
// exact edge-distance kerf clearance, concave-pocket true-shape interlocking, multi-sheet allocation & SVG export.
import type { FlatPattern } from './sheet-flat.js';

export type NestXY = readonly [number, number];

export interface NestPartInput {
  readonly id: string;
  /** Closed 2D outer contour polygon in mm (counter-clockwise or clockwise). */
  readonly polygon: readonly NestXY[];
  /** Optional internal cutout holes (subtracted from true part area & included in cut length / SVG). */
  readonly holes?: readonly (readonly NestXY[])[];
  /** Quantity of instances to nest (default 1). */
  readonly quantity?: number;
  /** Allowed rotation angles in degrees (e.g., [0, 180] for grain-locked steel; defaults to options.defaultAnglesDeg). */
  readonly allowedAnglesDeg?: readonly number[];
}

export interface SheetStockSpec {
  readonly widthMM: number;
  readonly heightMM: number;
  /** Edge trim margin around all 4 sides of the raw sheet (mm, default 5). */
  readonly marginMM?: number;
  /** Minimum kerf / web spacing between adjacent parts (mm, default 2). */
  readonly kerfMM?: number;
  /** Maximum number of sheets allowed (default 100). */
  readonly maxSheets?: number;
}

export interface NestingOptions {
  /** Default rotation angles to test when a part does not specify `allowedAnglesDeg` (default [0, 90, 180, 270]). */
  readonly defaultAnglesDeg?: readonly number[];
  /** Grid step fallback for dense search in concave regions (mm, default auto). */
  readonly searchGridStepMM?: number;
}

export interface PlacedNestPart {
  readonly partId: string;
  readonly instanceIndex: number;
  readonly sheetIndex: number;
  /** Translation offset applied AFTER rotating the local part polygon about its local origin. */
  readonly translateX: number;
  readonly translateY: number;
  readonly rotationDeg: number;
  /** World-space placed outer polygon vertices on the sheet (mm). */
  readonly polygon: readonly NestXY[];
  readonly holes: readonly (readonly NestXY[])[];
  readonly bbox: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
  readonly areaMM2: number;
  readonly cutLengthMM: number;
}

export interface NestedSheetReport {
  readonly sheetIndex: number;
  readonly widthMM: number;
  readonly heightMM: number;
  readonly placements: readonly PlacedNestPart[];
  readonly totalPartAreaMM2: number;
  readonly sheetAreaMM2: number;
  readonly scrapAreaMM2: number;
  /** Percentage of total raw sheet area utilized by parts. */
  readonly utilizationPct: number;
  /** Used bounding length along X (mm) including margin, useful for coil/remnant utilization. */
  readonly usedLengthXMM: number;
  readonly usedWidthYMM: number;
  /** Utilization within the consumed rectangular remnant strip (usedLengthX * height). */
  readonly stripUtilizationPct: number;
  readonly totalCutLengthMM: number;
}

export interface UnplacedNestPart {
  readonly partId: string;
  readonly instanceIndex: number;
  readonly reason: string;
}

export interface SheetNestingReport {
  readonly sheets: readonly NestedSheetReport[];
  readonly sheetCount: number;
  readonly placedCount: number;
  readonly unplaced: readonly UnplacedNestPart[];
  readonly totalPartAreaMM2: number;
  readonly totalSheetAreaMM2: number;
  readonly overallUtilizationPct: number;
  readonly totalCutLengthMM: number;
}

interface BBox2 {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

function polySignedArea(pts: readonly NestXY[]): number {
  let a2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    a2 += x0 * y1 - x1 * y0;
  }
  return 0.5 * a2;
}

function polyPerimeter(pts: readonly NestXY[]): number {
  let p = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    p += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return p;
}

function polyBBox(pts: readonly NestXY[]): BBox2 {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

function rotatePolyNormalized(
  pts: readonly NestXY[],
  holes: readonly (readonly NestXY[])[],
  angleDeg: number,
): {
  readonly polygon: NestXY[];
  readonly holes: NestXY[][];
  readonly width: number;
  readonly height: number;
  readonly offsetX: number;
  readonly offsetY: number;
} {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const rot = ([x, y]: NestXY): NestXY => [x * c - y * s, x * s + y * c];

  const rOuter = pts.map(rot);
  const box = polyBBox(rOuter);
  const shift = ([x, y]: NestXY): NestXY => [x - box.minX, y - box.minY];

  return {
    polygon: rOuter.map(shift),
    holes: holes.map((h) => h.map((p) => shift(rot(p)))),
    width: box.maxX - box.minX,
    height: box.maxY - box.minY,
    offsetX: -box.minX,
    offsetY: -box.minY,
  };
}

function translatePoly(pts: readonly NestXY[], tx: number, ty: number): NestXY[] {
  return pts.map(([x, y]) => [x + tx, y + ty]);
}

function pointInPoly(px: number, py: number, poly: readonly NestXY[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersect = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-30) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function segSegDist2(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number,
): number {
  // Check proper/improper intersection first
  const orient = (px: number, py: number, qx: number, qy: number, rx: number, ry: number): number =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);
  if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
    return 0;
  }

  const ptSeg2 = (px: number, py: number, x0: number, y0: number, x1: number, y1: number): number => {
    const vx = x1 - x0;
    const vy = y1 - y0;
    const l2 = vx * vx + vy * vy;
    let t = l2 > 1e-18 ? ((px - x0) * vx + (py - y0) * vy) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const dxp = px - (x0 + t * vx);
    const dyp = py - (y0 + t * vy);
    return dxp * dxp + dyp * dyp;
  };

  return Math.min(
    ptSeg2(ax, ay, cx, cy, dx, dy),
    ptSeg2(bx, by, cx, cy, dx, dy),
    ptSeg2(cx, cy, ax, ay, bx, by),
    ptSeg2(dx, dy, ax, ay, bx, by),
  );
}

/** Exact true-shape collision check between two polygons with kerf clearance `kerfMM`. */
function polygonsCollideWithKerf(
  polyA: readonly NestXY[],
  boxA: BBox2,
  polyB: readonly NestXY[],
  boxB: BBox2,
  kerfMM: number,
): boolean {
  const pad = Math.max(0, kerfMM) - 1e-7;
  if (
    boxA.maxX + pad < boxB.minX ||
    boxB.maxX + pad < boxA.minX ||
    boxA.maxY + pad < boxB.minY ||
    boxB.maxY + pad < boxA.minY
  ) {
    return false;
  }

  const kerf2 = Math.max(0, kerfMM - 1e-6) ** 2;
  // 1. Edge-edge exact distance < kerf (also catches all crossings!)
  for (let i = 0; i < polyA.length; i++) {
    const [ax, ay] = polyA[i];
    const [bx, by] = polyA[(i + 1) % polyA.length];
    for (let j = 0; j < polyB.length; j++) {
      const [cx, cy] = polyB[j];
      const [dx, dy] = polyB[(j + 1) % polyB.length];
      if (segSegDist2(ax, ay, bx, by, cx, cy, dx, dy) < kerf2 - 1e-12) {
        return true;
      }
      if (kerf2 === 0 && segSegDist2(ax, ay, bx, by, cx, cy, dx, dy) <= 1e-12) {
        // Distinguish grazing touch vs interior overlap below when kerf == 0
        continue;
      }
    }
  }

  // 2. Containment check (one polygon wholly inside the other)
  if (pointInPoly(polyA[0][0], polyA[0][1], polyB)) return true;
  if (pointInPoly(polyB[0][0], polyB[0][1], polyA)) return true;
  // Midpoint of first edge as extra guard against vertex-on-edge boundary tie
  const midAx = 0.5 * (polyA[0][0] + polyA[1][0]);
  const midAy = 0.5 * (polyA[0][1] + polyA[1][1]);
  if (pointInPoly(midAx, midAy, polyB)) return true;
  const midBx = 0.5 * (polyB[0][0] + polyB[1][0]);
  const midBy = 0.5 * (polyB[0][1] + polyB[1][1]);
  if (pointInPoly(midBx, midBy, polyA)) return true;

  return false;
}

/**
 * Convert a BaroCSS sheet-metal `FlatPattern` directly into a `NestPartInput`
 * by discretizing its outer loop and cutout holes (lines, arcs, splines) into 2D polygons.
 */
export function nestPartFromFlatPattern(
  flat: FlatPattern,
  id: string,
  options: { readonly quantity?: number; readonly allowedAnglesDeg?: readonly number[]; readonly arcSteps?: number } = {},
): NestPartInput {
  const arcSteps = Math.max(4, Math.floor(options.arcSteps ?? 12));
  const loopToPoly = (loop: FlatPattern['loops'][number]): NestXY[] => {
    const pts: NestXY[] = [];
    const pushPt = (p: NestXY): void => {
      if (pts.length === 0 || Math.hypot(p[0] - pts[pts.length - 1][0], p[1] - pts[pts.length - 1][1]) > 1e-5) {
        pts.push(p);
      }
    };
    for (const seg of loop.segments) {
      if (seg.kind === 'line') {
        pushPt(seg.a);
      } else if (seg.kind === 'arc') {
        const a0 = Math.atan2(seg.start[1] - seg.center[1], seg.start[0] - seg.center[0]);
        const a1 = Math.atan2(seg.end[1] - seg.center[1], seg.end[0] - seg.center[0]);
        let sweep = a1 - a0;
        if (seg.ccw && sweep <= 0) sweep += 2 * Math.PI;
        if (!seg.ccw && sweep >= 0) sweep -= 2 * Math.PI;
        for (let k = 0; k < arcSteps; k++) {
          const ang = a0 + (sweep * k) / arcSteps;
          pushPt([seg.center[0] + seg.radius * Math.cos(ang), seg.center[1] + seg.radius * Math.sin(ang)]);
        }
      } else if (seg.kind === 'spline') {
        for (const cp of seg.control) pushPt(cp);
      }
    }
    return pts;
  };

  const outerLoop = flat.loops.find((l) => l.outer) ?? flat.loops[0];
  if (!outerLoop) {
    throw new Error(`flat pattern "${id}" has no outer loop`);
  }
  const polygon = loopToPoly(outerLoop);
  const holes = flat.loops.filter((l) => l !== outerLoop).map(loopToPoly).filter((h) => h.length >= 3);
  return {
    id,
    polygon,
    ...(holes.length > 0 ? { holes } : {}),
    ...(options.quantity !== undefined ? { quantity: options.quantity } : {}),
    ...(options.allowedAnglesDeg ? { allowedAnglesDeg: options.allowedAnglesDeg } : {}),
  };
}

interface ActiveSheet {
  readonly sheetIndex: number;
  readonly placements: PlacedNestPart[];
  usedX: number;
  usedY: number;
}

/**
 * SigmaNEST / SolidWorks Nesting True-Shape 2D Multi-Sheet Nesting Engine:
 * Nests arbitrary (including non-convex) polygonal parts across raw sheet stock with exact kerf spacing,
 * sheet edge margins, rotation/grain constraints, and true-shape concave-pocket interlocking.
 */
export function nestSheetParts(
  parts: readonly NestPartInput[],
  sheet: SheetStockSpec,
  options: NestingOptions = {},
): SheetNestingReport {
  const margin = sheet.marginMM ?? 5;
  const kerf = sheet.kerfMM ?? 2;
  const maxSheets = Math.max(1, Math.floor(sheet.maxSheets ?? 100));
  const usableW = sheet.widthMM - 2 * margin;
  const usableH = sheet.heightMM - 2 * margin;
  if (!(usableW > 0 && usableH > 0)) {
    throw new Error(`usable sheet dimensions (${usableW} x ${usableH} mm) must be positive`);
  }

  const defaultAngles = options.defaultAnglesDeg ?? [0, 90, 180, 270];

  // Expand quantities and compute true polygon areas (outer - holes)
  interface PartJob {
    readonly partId: string;
    readonly instanceIndex: number;
    readonly polygon: readonly NestXY[];
    readonly holes: readonly (readonly NestXY[])[];
    readonly areaMM2: number;
    readonly cutLengthMM: number;
    readonly angles: readonly number[];
  }

  const jobs: PartJob[] = [];
  for (const p of parts) {
    if (p.polygon.length < 3) throw new Error(`part "${p.id}" polygon requires at least 3 vertices`);
    const outerArea = Math.abs(polySignedArea(p.polygon));
    const holes = p.holes ?? [];
    const holeArea = holes.reduce((acc, h) => acc + Math.abs(polySignedArea(h)), 0);
    const areaMM2 = Math.max(0, outerArea - holeArea);
    const cutLengthMM = polyPerimeter(p.polygon) + holes.reduce((acc, h) => acc + polyPerimeter(h), 0);
    const qty = Math.max(0, Math.floor(p.quantity ?? 1));
    const angles = p.allowedAnglesDeg && p.allowedAnglesDeg.length > 0 ? p.allowedAnglesDeg : defaultAngles;
    for (let q = 0; q < qty; q++) {
      jobs.push({
        partId: p.id,
        instanceIndex: q,
        polygon: p.polygon,
        holes,
        areaMM2,
        cutLengthMM,
        angles,
      });
    }
  }

  // Largest-area-first ordering (standard true-shape nesting heuristic)
  jobs.sort((a, b) => b.areaMM2 - a.areaMM2);

  const sheets: ActiveSheet[] = [];
  const unplaced: UnplacedNestPart[] = [];

  const fitsOnSheet = (
    active: ActiveSheet,
    localPoly: readonly NestXY[],
    w: number,
    h: number,
    x: number,
    y: number,
  ): { readonly ok: boolean; readonly worldPoly?: NestXY[]; readonly box?: BBox2 } => {
    if (x < margin - 1e-6 || y < margin - 1e-6) return { ok: false };
    if (x + w > sheet.widthMM - margin + 1e-6 || y + h > sheet.heightMM - margin + 1e-6) return { ok: false };
    const worldPoly = translatePoly(localPoly, x, y);
    const box: BBox2 = { minX: x, minY: y, maxX: x + w, maxY: y + h };
    for (const placed of active.placements) {
      if (polygonsCollideWithKerf(worldPoly, box, placed.polygon, placed.bbox, kerf)) {
        return { ok: false };
      }
    }
    return { ok: true, worldPoly, box };
  };

  /** Slide a valid placement left (-X) and down (-Y) via binary search until exact kerf contact! */
  const compactBottomLeft = (
    active: ActiveSheet,
    localPoly: readonly NestXY[],
    w: number,
    h: number,
    startX: number,
    startY: number,
  ): { readonly x: number; readonly y: number } => {
    let x = startX;
    let y = startY;
    for (let pass = 0; pass < 2; pass++) {
      // Slide left (-X)
      if (x > margin + 0.05) {
        let lo = margin;
        let hi = x;
        if (fitsOnSheet(active, localPoly, w, h, lo, y).ok) {
          x = lo;
        } else {
          for (let it = 0; it < 12; it++) {
            const mid = 0.5 * (lo + hi);
            if (fitsOnSheet(active, localPoly, w, h, mid, y).ok) hi = mid;
            else lo = mid;
          }
          x = hi;
        }
      }
      // Slide down (-Y)
      if (y > margin + 0.05) {
        let lo = margin;
        let hi = y;
        if (fitsOnSheet(active, localPoly, w, h, x, lo).ok) {
          y = lo;
        } else {
          for (let it = 0; it < 12; it++) {
            const mid = 0.5 * (lo + hi);
            if (fitsOnSheet(active, localPoly, w, h, x, mid).ok) hi = mid;
            else lo = mid;
          }
          y = hi;
        }
      }
    }
    return { x, y };
  };

  const tryPlaceOnSheet = (active: ActiveSheet, job: PartJob): PlacedNestPart | null => {
    let bestScore = Number.POSITIVE_INFINITY;
    let bestCandidate: {
      readonly angleDeg: number;
      readonly x: number;
      readonly y: number;
      readonly rot: ReturnType<typeof rotatePolyNormalized>;
    } | null = null;

    // Collect distinct candidate X and Y anchor lines from sheet margin + placed part boxes & vertices!
    const xSeeds = new Set<number>([margin]);
    const ySeeds = new Set<number>([margin]);
    const vertexAnchors: NestXY[] = [[margin, margin]];

    for (const pl of active.placements) {
      xSeeds.add(pl.bbox.minX);
      xSeeds.add(pl.bbox.maxX + kerf);
      ySeeds.add(pl.bbox.minY);
      ySeeds.add(pl.bbox.maxY + kerf);
      // Include true-shape polygon vertices (enables L-brackets & triangles to interlock inside concave pockets!)
      for (const [vx, vy] of pl.polygon) {
        xSeeds.add(vx + kerf);
        ySeeds.add(vy + kerf);
        vertexAnchors.push([vx + kerf, vy + kerf], [vx + kerf, margin], [margin, vy + kerf]);
      }
    }

    const xs = [...xSeeds].filter((x) => x >= margin && x <= sheet.widthMM - margin).sort((a, b) => a - b);
    const ys = [...ySeeds].filter((y) => y >= margin && y <= sheet.heightMM - margin).sort((a, b) => a - b);

    for (const angleDeg of job.angles) {
      const rot = rotatePolyNormalized(job.polygon, job.holes, angleDeg);
      if (rot.width > usableW + 1e-6 || rot.height > usableH + 1e-6) continue;

      const candidatePts: NestXY[] = [...vertexAnchors];
      // Cross-product of top anchor X/Y coordinates (capped for fast deterministic execution)
      const xsCapped = xs.slice(0, 28);
      const ysCapped = ys.slice(0, 28);
      for (const x of xsCapped) {
        if (x + rot.width > sheet.widthMM - margin + 1e-6) continue;
        for (const y of ysCapped) {
          if (y + rot.height > sheet.heightMM - margin + 1e-6) continue;
          candidatePts.push([x, y]);
        }
      }
      // Also test subtracting part vertex offsets from placed vertices (NFP vertex-touching anchors!)
      for (const pl of active.placements) {
        for (const [pvx, pvy] of pl.polygon) {
          for (const [qvx, qvy] of rot.polygon) {
            const cx1 = pvx - qvx + kerf;
            const cy1 = pvy - qvy + kerf;
            if (cx1 >= margin && cy1 >= margin && cx1 + rot.width <= sheet.widthMM - margin && cy1 + rot.height <= sheet.heightMM - margin) {
              candidatePts.push([cx1, cy1]);
            }
          }
        }
      }

      // Deduplicate candidate points to ~0.1 mm grid
      const seen = new Set<string>();
      for (const [rawX, rawY] of candidatePts) {
        const key = `${Math.round(rawX * 10)},${Math.round(rawY * 10)}`;
        if (seen.has(key)) continue;
        seen.add(key);

        if (!fitsOnSheet(active, rot.polygon, rot.width, rot.height, rawX, rawY).ok) continue;
        const compacted = compactBottomLeft(active, rot.polygon, rot.width, rot.height, rawX, rawY);
        const newUsedX = Math.max(active.usedX, compacted.x + rot.width);
        const newUsedY = Math.max(active.usedY, compacted.y + rot.height);
        // Compact strip objective: minimize consumed sheet length X, then overall bounding area, then bottom-left position
        const score = newUsedX * 2.0 + newUsedY * 0.5 + compacted.x * 0.3 + compacted.y * 0.2;
        if (score < bestScore) {
          bestScore = score;
          bestCandidate = { angleDeg, x: compacted.x, y: compacted.y, rot };
        }
      }
    }

    if (!bestCandidate) return null;
    const { angleDeg, x, y, rot } = bestCandidate;
    const worldPoly = translatePoly(rot.polygon, x, y);
    const worldHoles = rot.holes.map((h) => translatePoly(h, x, y));
    const placed: PlacedNestPart = {
      partId: job.partId,
      instanceIndex: job.instanceIndex,
      sheetIndex: active.sheetIndex,
      translateX: x + rot.offsetX,
      translateY: y + rot.offsetY,
      rotationDeg: angleDeg,
      polygon: worldPoly,
      holes: worldHoles,
      bbox: { minX: x, minY: y, maxX: x + rot.width, maxY: y + rot.height },
      areaMM2: job.areaMM2,
      cutLengthMM: job.cutLengthMM,
    };
    active.placements.push(placed);
    active.usedX = Math.max(active.usedX, x + rot.width);
    active.usedY = Math.max(active.usedY, y + rot.height);
    return placed;
  };

  for (const job of jobs) {
    // Verify part can fit on an empty sheet at least at one allowed angle
    const canEverFit = job.angles.some((ang) => {
      const rot = rotatePolyNormalized(job.polygon, job.holes, ang);
      return rot.width <= usableW + 1e-6 && rot.height <= usableH + 1e-6;
    });
    if (!canEverFit) {
      unplaced.push({
        partId: job.partId,
        instanceIndex: job.instanceIndex,
        reason: `part exceeds usable sheet size (${usableW.toFixed(1)} x ${usableH.toFixed(1)} mm) at all allowed rotations`,
      });
      continue;
    }

    let placed: PlacedNestPart | null = null;
    for (const s of sheets) {
      placed = tryPlaceOnSheet(s, job);
      if (placed) break;
    }
    if (!placed) {
      if (sheets.length >= maxSheets) {
        unplaced.push({
          partId: job.partId,
          instanceIndex: job.instanceIndex,
          reason: `exceeded maxSheets limit (${maxSheets})`,
        });
        continue;
      }
      const nextSheet: ActiveSheet = {
        sheetIndex: sheets.length,
        placements: [],
        usedX: margin,
        usedY: margin,
      };
      sheets.push(nextSheet);
      placed = tryPlaceOnSheet(nextSheet, job);
      if (!placed) {
        unplaced.push({
          partId: job.partId,
          instanceIndex: job.instanceIndex,
          reason: 'unable to place on fresh sheet',
        });
      }
    }
  }

  const sheetAreaMM2 = sheet.widthMM * sheet.heightMM;
  const sheetReports: NestedSheetReport[] = sheets.map((s) => {
    const totalPartAreaMM2 = s.placements.reduce((acc, p) => acc + p.areaMM2, 0);
    const totalCutLengthMM = s.placements.reduce((acc, p) => acc + p.cutLengthMM, 0);
    const usedLengthXMM = s.placements.length > 0 ? Math.min(sheet.widthMM, s.usedX + margin) : 0;
    const usedWidthYMM = s.placements.length > 0 ? Math.min(sheet.heightMM, s.usedY + margin) : 0;
    const stripArea = usedLengthXMM * sheet.heightMM;
    return {
      sheetIndex: s.sheetIndex,
      widthMM: sheet.widthMM,
      heightMM: sheet.heightMM,
      placements: s.placements,
      totalPartAreaMM2,
      sheetAreaMM2,
      scrapAreaMM2: Math.max(0, sheetAreaMM2 - totalPartAreaMM2),
      utilizationPct: sheetAreaMM2 > 1e-9 ? (totalPartAreaMM2 / sheetAreaMM2) * 100 : 0,
      usedLengthXMM,
      usedWidthYMM,
      stripUtilizationPct: stripArea > 1e-9 ? (totalPartAreaMM2 / stripArea) * 100 : 0,
      totalCutLengthMM,
    };
  });

  const placedCount = sheetReports.reduce((acc, s) => acc + s.placements.length, 0);
  const totalPartAreaMM2 = sheetReports.reduce((acc, s) => acc + s.totalPartAreaMM2, 0);
  const totalSheetAreaMM2 = sheetReports.length * sheetAreaMM2;
  const totalCutLengthMM = sheetReports.reduce((acc, s) => acc + s.totalCutLengthMM, 0);

  return {
    sheets: sheetReports,
    sheetCount: sheetReports.length,
    placedCount,
    unplaced,
    totalPartAreaMM2,
    totalSheetAreaMM2,
    overallUtilizationPct: totalSheetAreaMM2 > 1e-9 ? (totalPartAreaMM2 / totalSheetAreaMM2) * 100 : 0,
    totalCutLengthMM,
  };
}

/** Export a single nested sheet layout as a clean 2D laser-cut SVG string. */
export function exportTrueShapeNestSvg(sheet: NestedSheetReport): string {
  const polyPath = (pts: readonly NestXY[]): string =>
    pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(2)},${(sheet.heightMM - y).toFixed(2)}`).join(' ') + ' Z';

  const partsSvg = sheet.placements
    .map((p) => {
      const holePaths = p.holes.map((h) => `<path d="${polyPath(h)}" fill="#ffffff" stroke="#1e293b" stroke-width="0.6" />`).join('');
      return `<g data-part="${p.partId}" data-instance="${p.instanceIndex}"><path d="${polyPath(p.polygon)}" fill="#dbeafe" stroke="#1d4ed8" stroke-width="0.8" />${holePaths}</g>`;
    })
    .join('\n  ');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${sheet.widthMM} ${sheet.heightMM}" width="${sheet.widthMM}mm" height="${sheet.heightMM}mm">`,
    `  <rect x="0" y="0" width="${sheet.widthMM}" height="${sheet.heightMM}" fill="#f8fafc" stroke="#64748b" stroke-width="1" />`,
    `  ${partsSvg}`,
    `</svg>`,
  ].join('\n');
}
