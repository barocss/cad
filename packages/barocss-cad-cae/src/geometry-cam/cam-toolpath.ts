// 2.5D Pocket, Contour & Drill Toolpath Generator + ISO-6983 G-Code (#2278 Item 3):
// Generates multi-level Z-stepdown toolpaths with island avoidance, helical/linear ramp entry,
// perimeter finish passes, gouge-free verification, cycle-time estimation, and Fanuc/GRBL G-code export.
import type { Point } from '@barocss/cad';

export type CamXY = readonly [number, number];

export type MillingOperationKind = 'pocket' | 'contour-outside' | 'contour-inside' | 'drill';

export type CutDirection = 'climb' | 'conventional';

export interface EndMillToolSpec {
  readonly toolNumber?: number;
  readonly diameterMM: number;
  readonly spindleRpm?: number;
  readonly feedRateMMPerMin?: number;
  readonly plungeFeedMMPerMin?: number;
  readonly rapidFeedMMPerMin?: number;
}

export interface MillingOperationSpec {
  readonly kind: MillingOperationKind;
  readonly name?: string;
  /** Closed 2D outer boundary polygon in mm (required for pocket/contour). */
  readonly boundary?: readonly CamXY[];
  /** Optional 2D island polygons to avoid inside a pocket (mm). */
  readonly islands?: readonly (readonly CamXY[])[];
  /** Hole center coordinates in mm (required for 'drill'). */
  readonly drillCenters?: readonly CamXY[];
  readonly tool: EndMillToolSpec;
  /** Top stock Z height in mm (default 0). */
  readonly topZMM?: number;
  /** Target floor Z height in mm (must be < topZMM). */
  readonly bottomZMM: number;
  /** Safe rapid retract clearance Z height in mm (default topZMM + 5). */
  readonly safeZMM?: number;
  /** Maximum axial depth of cut per Z pass in mm (default 0.5 * tool.diameterMM). */
  readonly stepdownMM?: number;
  /** Radial stepover width between pocket clearing passes in mm (default 0.45 * tool.diameterMM). */
  readonly stepoverMM?: number;
  /** Climb vs conventional milling direction (default 'climb'). */
  readonly cutDirection?: CutDirection;
  /** Use smooth helical ramp entry on pocket Z-levels when pocket space permits (default true). */
  readonly helicalEntry?: boolean;
  /** Peck retract increment for drilling in mm (default stepdownMM). */
  readonly peckDepthMM?: number;
}

export type ToolpathMoveKind = 'rapid' | 'plunge' | 'ramp' | 'cut';

export interface ToolpathMove {
  readonly kind: ToolpathMoveKind;
  readonly from: Point;
  readonly to: Point;
  readonly feedRateMMPerMin: number;
  readonly zLevel: number;
}

export interface MillingToolpathReport {
  readonly operationName: string;
  readonly kind: MillingOperationKind;
  readonly tool: Required<EndMillToolSpec>;
  readonly safeZMM: number;
  readonly topZMM: number;
  readonly bottomZMM: number;
  readonly zLevels: readonly number[];
  readonly moves: readonly ToolpathMove[];
  readonly cuttingDistanceMM: number;
  readonly rapidDistanceMM: number;
  readonly plungeDistanceMM: number;
  readonly estimatedCycleTimeSec: number;
  readonly gougeFree: boolean;
}

function signedArea(poly: readonly CamXY[]): number {
  let a2 = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % poly.length];
    a2 += x0 * y1 - x1 * y0;
  }
  return 0.5 * a2;
}

function ensureCCW(poly: readonly CamXY[]): CamXY[] {
  return signedArea(poly) >= 0 ? [...poly] : [...poly].reverse();
}

function pointInPoly(px: number, py: number, poly: readonly CamXY[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const hit = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-30) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

function pointToSegmentDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const l2 = vx * vx + vy * vy;
  let t = l2 > 1e-18 ? ((px - ax) * vx + (py - ay) * vy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function distToPolygonBoundary(px: number, py: number, poly: readonly CamXY[]): number {
  let minD = Number.POSITIVE_INFINITY;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i];
    const [bx, by] = poly[(i + 1) % poly.length];
    const d = pointToSegmentDist(px, py, ax, ay, bx, by);
    if (d < minD) minD = d;
  }
  return minD;
}

/** Signed distance to a polygon: positive inside, negative outside. */
function signedDistToPolygon(px: number, py: number, poly: readonly CamXY[]): number {
  const d = distToPolygonBoundary(px, py, poly);
  return pointInPoly(px, py, poly) ? d : -d;
}

/**
 * Exact 2D polygon offset for CCW polygons with pairwise self-intersection splitting and
 * side/clearance-verified multi-loop chaining (#4441):
 * `delta > 0` offsets OUTWARD (for outside contours & island expansion);
 * `delta < 0` offsets INWARD (for inside contours & pocket toolpath boundaries).
 * Narrow channels (< 2*|delta|) split cleanly into disjoint gouge-free CCW loops.
 */
function offsetPolygonsCCW(ccwPoly: readonly CamXY[], delta: number): CamXY[][] {
  const n = ccwPoly.length;
  if (n < 3) return [];
  if (Math.abs(delta) < 1e-9) return [[...ccwPoly]];
  const raw: CamXY[] = [];

  for (let i = 0; i < n; i++) {
    const prev = ccwPoly[(i + n - 1) % n];
    const cur = ccwPoly[i];
    const next = ccwPoly[(i + 1) % n];

    const e1x = cur[0] - prev[0];
    const e1y = cur[1] - prev[1];
    const l1 = Math.hypot(e1x, e1y);
    const e2x = next[0] - cur[0];
    const e2y = next[1] - cur[1];
    const l2 = Math.hypot(e2x, e2y);
    if (l1 < 1e-12 || l2 < 1e-12) continue;

    // Outward right-hand unit normals for CCW edges: (dy, -dx) / len
    const n1x = e1y / l1;
    const n1y = -e1x / l1;
    const n2x = e2y / l2;
    const n2y = -e2x / l2;

    const bx = n1x + n2x;
    const by = n1y + n2y;
    const bLen2 = bx * bx + by * by;
    if (bLen2 < 1e-12) {
      raw.push([cur[0] + n1x * delta, cur[1] + n1y * delta]);
      continue;
    }
    const denom = n1x * bx + n1y * by;
    const miterScale = Math.abs(denom) > 1e-6 ? delta / denom : delta;
    // Clamp acute miter spikes to 2.5 * |delta|
    const maxMiter = 2.5 * Math.abs(delta);
    const miterLen = Math.abs(miterScale) * Math.sqrt(bLen2);
    const crossTurn = (e1x * e2y - e1y * e2x) / (l1 * l2);
    if (miterLen > maxMiter) {
      if (delta > 0 && crossTurn > 0) {
        // Circumscribed circular arc join around convex acute corner so every segment maintains distance >= delta (#4487).
        const a1 = Math.atan2(n1y, n1x);
        const a2 = Math.atan2(n2y, n2x);
        let sweep = a2 - a1;
        while (sweep <= 0) sweep += 2 * Math.PI;
        if (sweep > Math.PI) sweep = Math.PI;
        const steps = Math.max(2, Math.ceil(sweep / (Math.PI / 12)));
        const step = sweep / steps;
        const rOuter = delta / Math.cos(step * 0.5);
        raw.push([cur[0] + n1x * delta, cur[1] + n1y * delta]);
        for (let k = 0; k < steps; k++) {
          const ang = a1 + (k + 0.5) * step;
          raw.push([cur[0] + Math.cos(ang) * rOuter, cur[1] + Math.sin(ang) * rOuter]);
        }
        raw.push([cur[0] + n2x * delta, cur[1] + n2y * delta]);
      } else {
        // Inward or concave acute corner bevel (two offset edge endpoints)
        raw.push([cur[0] + n1x * delta, cur[1] + n1y * delta]);
        raw.push([cur[0] + n2x * delta, cur[1] + n2y * delta]);
      }
    } else {
      raw.push([cur[0] + bx * miterScale, cur[1] + by * miterScale]);
    }
  }

  const m = raw.length;
  if (m < 3) return [];
  const splitParams: number[][] = Array.from({ length: m }, () => [0, 1]);
  const eps = 1e-9;
  for (let i = 0; i < m; i++) {
    const a0 = raw[i], a1 = raw[(i + 1) % m];
    const dax = a1[0] - a0[0], day = a1[1] - a0[1];
    for (let j = i + 1; j < m; j++) {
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
  interface DirSeg { readonly a: CamXY; readonly b: CamXY }
  const kept: DirSeg[] = [];
  for (let i = 0; i < m; i++) {
    const a0 = raw[i], a1 = raw[(i + 1) % m];
    const ts = splitParams[i].sort((x, y) => x - y);
    for (let k = 0; k + 1 < ts.length; k++) {
      if (ts[k + 1] - ts[k] <= 1e-7) continue;
      const pA: CamXY = [a0[0] + (a1[0] - a0[0]) * ts[k], a0[1] + (a1[1] - a0[1]) * ts[k]];
      const pB: CamXY = [a0[0] + (a1[0] - a0[0]) * ts[k + 1], a0[1] + (a1[1] - a0[1]) * ts[k + 1]];
      if (Math.hypot(pB[0] - pA[0], pB[1] - pA[1]) <= 1e-6) continue;
      let ok = true;
      for (const frac of [0.25, 0.5, 0.75]) {
        const sx = pA[0] + (pB[0] - pA[0]) * frac;
        const sy = pA[1] + (pB[1] - pA[1]) * frac;
        if (pointInPoly(sx, sy, ccwPoly) !== wantInside) { ok = false; break; }
        if (distToPolygonBoundary(sx, sy, ccwPoly) < absD - distTol) { ok = false; break; }
      }
      if (ok) kept.push({ a: pA, b: pB });
    }
  }
  if (kept.length < 3) return [];

  const used = new Uint8Array(kept.length);
  const snapTol = 1e-4;
  const loops: CamXY[][] = [];
  for (let start = 0; start < kept.length; start++) {
    if (used[start]) continue;
    const chain: CamXY[] = [kept[start].a];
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
    if (closed && chain.length >= 3 && signedArea(chain) > 1e-6) {
      loops.push(chain);
    }
  }
  return loops;
}

/**
 * Analytically clips a closed finish contour loop against clipping polygons and exact tool-radius
 * vertex circles so every emitted polyline sub-segment maintains clearance >= toolR from outerCCW
 * and every island in islandsCCW (#4441).
 */
function clipFinishLoopToSafePolylines(
  loop: readonly CamXY[],
  outerCCW: readonly CamXY[],
  islandsCCW: readonly (readonly CamXY[])[],
  toolR: number,
  clipPolygons: readonly (readonly CamXY[])[],
): CamXY[][] {
  if (loop.length < 3) return [];
  const tol = Math.max(1e-3, toolR * 1e-4);
  const isSafe = (px: number, py: number): boolean => {
    if (signedDistToPolygon(px, py, outerCCW) < toolR - tol) return false;
    for (const isl of islandsCCW) {
      if (signedDistToPolygon(px, py, isl) > -toolR + tol) return false;
    }
    return true;
  };

  // Collect all vertices of outerCCW and islandsCCW for exact circle-radius intersections.
  const cornerVerts: CamXY[] = [...outerCCW];
  for (const isl of islandsCCW) {
    for (const v of isl) cornerVerts.push(v);
  }
  const r2 = toolR * toolR;
  const keptSegs: { readonly a: CamXY; readonly b: CamXY }[] = [];

  for (let i = 0; i < loop.length; i++) {
    const a0 = loop[i];
    const a1 = loop[(i + 1) % loop.length];
    const dax = a1[0] - a0[0];
    const day = a1[1] - a0[1];
    const l2 = dax * dax + day * day;
    if (l2 <= 1e-12) continue;

    const ts: number[] = [0, 1];
    // 1. Exact segment-segment intersections with all clipPolygons
    for (const poly of clipPolygons) {
      for (let j = 0; j < poly.length; j++) {
        const b0 = poly[j];
        const b1 = poly[(j + 1) % poly.length];
        const dbx = b1[0] - b0[0];
        const dby = b1[1] - b0[1];
        const denom = dax * dby - day * dbx;
        if (Math.abs(denom) <= 1e-12) continue;
        const qpx = b0[0] - a0[0];
        const qpy = b0[1] - a0[1];
        const t = (qpx * dby - qpy * dbx) / denom;
        const u = (qpx * day - qpy * dax) / denom;
        if (t > 1e-7 && t < 1 - 1e-7 && u >= -1e-7 && u <= 1 + 1e-7) {
          ts.push(t);
        }
      }
    }
    // 2. Exact segment-circle intersections with |P(t) - V|^2 = toolR^2 at every boundary/island corner
    for (const [vx, vy] of cornerVerts) {
      const fx = a0[0] - vx;
      const fy = a0[1] - vy;
      const b = 2 * (fx * dax + fy * day);
      const c = fx * fx + fy * fy - r2;
      const disc = b * b - 4 * l2 * c;
      if (disc > 0) {
        const sd = Math.sqrt(disc);
        const t1 = (-b - sd) / (2 * l2);
        const t2 = (-b + sd) / (2 * l2);
        if (t1 > 1e-7 && t1 < 1 - 1e-7) ts.push(t1);
        if (t2 > 1e-7 && t2 < 1 - 1e-7) ts.push(t2);
      }
    }

    ts.sort((x, y) => x - y);
    for (let k = 0; k + 1 < ts.length; k++) {
      if (ts[k + 1] - ts[k] <= 1e-6) continue;
      const pA: CamXY = [a0[0] + dax * ts[k], a0[1] + day * ts[k]];
      const pB: CamXY = [a0[0] + dax * ts[k + 1], a0[1] + day * ts[k + 1]];
      if (Math.hypot(pB[0] - pA[0], pB[1] - pA[1]) <= 1e-5) continue;
      let ok = true;
      for (const frac of [0.05, 0.25, 0.5, 0.75, 0.95]) {
        if (!isSafe(pA[0] + (pB[0] - pA[0]) * frac, pA[1] + (pB[1] - pA[1]) * frac)) {
          ok = false;
          break;
        }
      }
      if (ok) keptSegs.push({ a: pA, b: pB });
    }
  }

  if (keptSegs.length === 0) return [];
  // Chain consecutive contiguous segments into continuous polylines (closing across wrap-around if unbroken).
  const chains: CamXY[][] = [];
  const snapTol = 1e-4;
  for (const seg of keptSegs) {
    const prev = chains[chains.length - 1];
    if (prev && Math.hypot(prev[prev.length - 1][0] - seg.a[0], prev[prev.length - 1][1] - seg.a[1]) <= snapTol) {
      prev.push(seg.b);
    } else {
      chains.push([seg.a, seg.b]);
    }
  }
  if (chains.length > 1) {
    const first = chains[0];
    const last = chains[chains.length - 1];
    if (Math.hypot(last[last.length - 1][0] - first[0][0], last[last.length - 1][1] - first[0][1]) <= snapTol) {
      last.push(...first.slice(1));
      chains.shift();
    }
  }
  return chains;
}

/** Intersect horizontal scanline y = yVal with a closed polygon, returning sorted x-intervals [xStart, xEnd]. */
function scanlinePolygonIntervals(poly: readonly CamXY[], yVal: number): [number, number][] {
  const xs: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % poly.length];
    if ((y0 <= yVal && y1 > yVal) || (y1 <= yVal && y0 > yVal)) {
      const t = (yVal - y0) / (y1 - y0);
      xs.push(x0 + t * (x1 - x0));
    }
  }
  xs.sort((a, b) => a - b);
  const intervals: [number, number][] = [];
  for (let i = 0; i + 1 < xs.length; i += 2) {
    if (xs[i + 1] - xs[i] > 1e-5) {
      intervals.push([xs[i], xs[i + 1]]);
    }
  }
  return intervals;
}

/** Subtract excluded intervals `cuts` from sorted interval list `base`. */
function subtractIntervals(
  base: readonly [number, number][],
  cuts: readonly [number, number][],
): [number, number][] {
  let current: [number, number][] = base.map((iv) => [iv[0], iv[1]]);
  for (const [c0, c1] of cuts) {
    const next: [number, number][] = [];
    for (const [a, b] of current) {
      if (c1 <= a + 1e-7 || c0 >= b - 1e-7) {
        next.push([a, b]);
      } else {
        if (c0 > a + 1e-5) next.push([a, c0]);
        if (c1 < b - 1e-5) next.push([c1, b]);
      }
    }
    current = next;
  }
  return current;
}

const MAX_MILLING_Z_LEVELS = 10_000;
const MAX_MILLING_SCANLINES = 20_000;
const MAX_MILLING_WORK_UNITS = 500_000;

function buildZLevels(topZ: number, bottomZ: number, stepdown: number): number[] {
  const totalDepth = topZ - bottomZ;
  if (!(totalDepth > 1e-9)) throw new RangeError(`bottomZMM (${bottomZ}) must be strictly below topZMM (${topZ})`);
  if (!Number.isFinite(stepdown) || !(stepdown > 0)) {
    throw new RangeError(`stepdownMM must be a positive finite number (got ${stepdown})`);
  }
  const count = Math.max(1, Math.ceil(totalDepth / stepdown - 1e-9));
  if (!Number.isFinite(count) || count > MAX_MILLING_Z_LEVELS) {
    throw new RangeError(
      `milling Z-level count (${count}) exceeds safe limit (${MAX_MILLING_Z_LEVELS}) for stepdownMM=${stepdown}`,
    );
  }
  const dz = totalDepth / count;
  return Array.from({ length: count }, (_, i) => (i === count - 1 ? bottomZ : topZ - dz * (i + 1)));
}

/**
 * 2.5D Milling Toolpath Generator:
 * Generates multi-pass Z-stepdown pocket clearing (with island avoidance, helical ramp entry,
 * and perimeter finish pass), outside/inside contour milling, or peck-drill toolpaths.
 */
export function generateMillingToolpath(spec: MillingOperationSpec): MillingToolpathReport {
  const diam = spec.tool.diameterMM;
  if (!(diam > 0)) throw new Error('tool.diameterMM must be positive');
  const toolR = diam / 2;

  const tool: Required<EndMillToolSpec> = {
    toolNumber: spec.tool.toolNumber ?? 1,
    diameterMM: diam,
    spindleRpm: spec.tool.spindleRpm ?? 12000,
    feedRateMMPerMin: spec.tool.feedRateMMPerMin ?? 800,
    plungeFeedMMPerMin: spec.tool.plungeFeedMMPerMin ?? 250,
    rapidFeedMMPerMin: spec.tool.rapidFeedMMPerMin ?? 6000,
  };

  const topZ = spec.topZMM ?? 0;
  const bottomZ = spec.bottomZMM;
  const safeZ = spec.safeZMM ?? topZ + 5;
  if (!Number.isFinite(topZ) || !Number.isFinite(bottomZ)) {
    throw new Error(`topZMM (${topZ}) and bottomZMM (${bottomZ}) must be finite`);
  }
  if (!Number.isFinite(safeZ) || !(safeZ > topZ)) {
    throw new Error(`safeZMM (${safeZ}) must be strictly above topZMM (${topZ})`);
  }
  const stepdown = spec.stepdownMM ?? Math.max(0.5, diam * 0.5);
  const stepover = spec.stepoverMM ?? Math.max(0.25, diam * 0.45);
  if (!Number.isFinite(stepdown) || !(stepdown > 0)) {
    throw new RangeError(`stepdownMM must be a positive finite number (got ${stepdown})`);
  }
  if (!Number.isFinite(stepover) || !(stepover > 0)) {
    throw new RangeError(`stepoverMM must be a positive finite number (got ${stepover})`);
  }
  const cutDir: CutDirection = spec.cutDirection ?? 'climb';
  const helicalEntry = spec.helicalEntry ?? true;
  const zLevels = buildZLevels(topZ, bottomZ, stepdown);

  const moves: ToolpathMove[] = [];
  let curPos: Point = [0, 0, safeZ];

  const pushMove = (kind: ToolpathMoveKind, to: Point, zLevel: number): void => {
    const dist = Math.hypot(to[0] - curPos[0], to[1] - curPos[1], to[2] - curPos[2]);
    if (dist < 1e-9) return;
    const feed =
      kind === 'rapid'
        ? tool.rapidFeedMMPerMin
        : kind === 'plunge' || kind === 'ramp'
          ? tool.plungeFeedMMPerMin
          : tool.feedRateMMPerMin;
    moves.push({ kind, from: curPos, to, feedRateMMPerMin: feed, zLevel });
    curPos = to;
  };

  const retractToSafe = (zLevel: number): void => {
    if (curPos[2] < safeZ - 1e-6) {
      pushMove('rapid', [curPos[0], curPos[1], safeZ], zLevel);
    }
  };

  const rapidXY = (x: number, y: number, zLevel: number): void => {
    retractToSafe(zLevel);
    pushMove('rapid', [x, y, safeZ], zLevel);
  };

  if (spec.kind === 'drill') {
    const centers = spec.drillCenters ?? [];
    if (centers.length === 0) throw new Error('drill operation requires at least one drillCenter');
    const peck = spec.peckDepthMM ?? stepdown;
    const drillZLevels = buildZLevels(topZ, bottomZ, peck);

    for (const [cx, cy] of centers) {
      rapidXY(cx, cy, 0);
      pushMove('rapid', [cx, cy, topZ + 1], 0);
      for (let zi = 0; zi < drillZLevels.length; zi++) {
        const z = drillZLevels[zi];
        pushMove('plunge', [cx, cy, z], zi);
        // Peck chip-break retract to topZ + 1
        pushMove('rapid', [cx, cy, topZ + 1], zi);
      }
      retractToSafe(drillZLevels.length - 1);
    }
  } else {
    if (!spec.boundary || spec.boundary.length < 3) {
      throw new Error(`${spec.kind} operation requires a boundary polygon with >= 3 vertices`);
    }
    const outerCCW = ensureCCW(spec.boundary);
    const islandsCCW = (spec.islands ?? []).map(ensureCCW);

    if (spec.kind === 'contour-outside' || spec.kind === 'contour-inside') {
      const offsetDist = spec.kind === 'contour-outside' ? toolR : -toolR;
      const loops = offsetPolygonsCCW(outerCCW, offsetDist);
      if (loops.length === 0) {
        throw new Error(`tool diameter ${diam} mm is too large to fit inside ${spec.kind} boundary`);
      }
      // Climb milling: CW outside (material on right), CCW inside (material on right)
      const wantCCW =
        (spec.kind === 'contour-inside' && cutDir === 'climb') ||
        (spec.kind === 'contour-outside' && cutDir === 'conventional');

      // For contour-inside with islands, clip loops against tool-expanded islands to prevent gouging (#4473).
      const expandedIslands: CamXY[][] = [];
      if (spec.kind === 'contour-inside' && islandsCCW.length > 0) {
        for (const isl of islandsCCW) {
          for (const exp of offsetPolygonsCCW(isl, toolR)) {
            if (exp.length >= 3) expandedIslands.push(exp);
          }
        }
      }

      if (spec.kind === 'contour-inside' && islandsCCW.length > 0) {
        const safeChains: CamXY[][] = [];
        for (const loop of loops) {
          const ordered = wantCCW ? loop : [...loop].reverse();
          safeChains.push(
            ...clipFinishLoopToSafePolylines(ordered, outerCCW, islandsCCW, toolR, expandedIslands),
          );
        }
        for (let zi = 0; zi < zLevels.length; zi++) {
          const z = zLevels[zi];
          for (const chain of safeChains) {
            if (chain.length < 2) continue;
            rapidXY(chain[0][0], chain[0][1], zi);
            pushMove('rapid', [chain[0][0], chain[0][1], topZ + 1], zi);
            pushMove('plunge', [chain[0][0], chain[0][1], z], zi);
            for (let i = 1; i < chain.length; i++) {
              pushMove('cut', [chain[i][0], chain[i][1], z], zi);
            }
            retractToSafe(zi);
          }
        }
      } else {
        for (let zi = 0; zi < zLevels.length; zi++) {
          const z = zLevels[zi];
          for (const loop of loops) {
            const ordered = wantCCW ? loop : [...loop].reverse();
            rapidXY(ordered[0][0], ordered[0][1], zi);
            pushMove('rapid', [ordered[0][0], ordered[0][1], topZ + 1], zi);
            pushMove('plunge', [ordered[0][0], ordered[0][1], z], zi);
            for (let i = 1; i <= ordered.length; i++) {
              const pt = ordered[i % ordered.length];
              pushMove('cut', [pt[0], pt[1], z], zi);
            }
            retractToSafe(zi);
          }
        }
      }
    } else {
      // 'pocket': Island-aware scanline zig-zag roughing + mutually clipped perimeter & island finish contours (#4441)!
      const innerLoops = offsetPolygonsCCW(outerCCW, -toolR);
      if (innerLoops.length === 0) {
        throw new Error(`tool diameter ${diam} mm is too large to clear the pocket boundary`);
      }
      const expandedIslands: CamXY[][] = [];
      for (const isl of islandsCCW) {
        for (const exp of offsetPolygonsCCW(isl, toolR)) {
          if (exp.length >= 3) expandedIslands.push(exp);
        }
      }

      let minY = Infinity;
      let maxY = -Infinity;
      for (const innerLoop of innerLoops) {
        for (const [, y] of innerLoop) {
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }

      // Build safe scanlines across [minY + eps, maxY - eps]
      const scanYs: number[] = [];
      const usableSpanY = maxY - minY;
      const numRows = Math.max(1, Math.ceil(usableSpanY / stepover));
      if (!Number.isFinite(numRows) || numRows > MAX_MILLING_SCANLINES) {
        throw new RangeError(
          `pocket scanline count (${numRows}) exceeds safe limit (${MAX_MILLING_SCANLINES}) for stepoverMM=${stepover}`,
        );
      }
      if (zLevels.length * numRows > MAX_MILLING_WORK_UNITS) {
        throw new RangeError(
          `pocket pass work (${zLevels.length} Z-levels × ${numRows} scanlines) exceeds safe limit (${MAX_MILLING_WORK_UNITS})`,
        );
      }
      const actualStepY = usableSpanY / numRows;
      for (let r = 0; r < numRows; r++) {
        const y = minY + (r + 0.5) * actualStepY;
        if (y > minY + 1e-4 && y < maxY - 1e-4) scanYs.push(y);
      }

      const rowSegments: { readonly y: number; readonly segs: [number, number][] }[] = [];
      for (const y of scanYs) {
        let segs: [number, number][] = [];
        for (const innerLoop of innerLoops) {
          segs.push(...scanlinePolygonIntervals(innerLoop, y));
        }
        segs.sort((a, b) => a[0] - b[0]);
        for (const isl of expandedIslands) {
          if (isl.length >= 3) {
            const cuts = scanlinePolygonIntervals(isl, y);
            segs = subtractIntervals(segs, cuts);
          }
        }
        if (segs.length > 0) rowSegments.push({ y, segs });
      }

      // Climb inside = CCW outer finish loops, CW around islands; clip both against each other (#4441)
      const safeOuterChains: CamXY[][] = [];
      for (const innerLoop of innerLoops) {
        const finishOuter = cutDir === 'climb' ? innerLoop : [...innerLoop].reverse();
        safeOuterChains.push(
          ...clipFinishLoopToSafePolylines(finishOuter, outerCCW, islandsCCW, toolR, expandedIslands),
        );
      }
      const safeIslandChains: CamXY[][] = [];
      for (let ii = 0; ii < expandedIslands.length; ii++) {
        const expIsl = expandedIslands[ii];
        const orderedIsl = cutDir === 'climb' ? [...expIsl].reverse() : expIsl;
        const otherIslands = expandedIslands.filter((_, idx) => idx !== ii);
        safeIslandChains.push(
          ...clipFinishLoopToSafePolylines(orderedIsl, outerCCW, islandsCCW, toolR, [...innerLoops, ...otherIslands]),
        );
      }

      for (let zi = 0; zi < zLevels.length; zi++) {
        const z = zLevels[zi];
        const prevZ = zi === 0 ? topZ : zLevels[zi - 1];
        let flip = false;

        // 1. Scanline zig-zag clearing segments
        for (const row of rowSegments) {
          const orderedSegs = flip ? [...row.segs].reverse() : row.segs;
          for (const [x0, x1] of orderedSegs) {
            const startX = flip ? x1 : x0;
            const endX = flip ? x0 : x1;
            const startY = row.y;

            // Can we stay down and link directly to the next scanline without crossing an island or exiting pocket?
            const canDirectLink =
              curPos[2] <= z + 1e-4 &&
              Math.hypot(startX - curPos[0], startY - curPos[1]) <= stepover * 2.2 &&
              [0.2, 0.4, 0.5, 0.6, 0.8].every((frac) => {
                const lx = curPos[0] + (startX - curPos[0]) * frac;
                const ly = curPos[1] + (startY - curPos[1]) * frac;
                return (
                  signedDistToPolygon(lx, ly, outerCCW) >= toolR - 1e-3 &&
                  islandsCCW.every((isl) => signedDistToPolygon(lx, ly, isl) <= -toolR + 1e-3)
                );
              });

            if (canDirectLink) {
              pushMove('cut', [startX, startY, z], zi);
            } else {
              rapidXY(startX, startY, zi);
              pushMove('rapid', [startX, startY, prevZ + 1], zi);
              // Helical ramp entry if enabled and a small helix fits cleanly inside the pocket at (startX, startY)
              const helixR = Math.min(toolR * 0.4, 1.5);
              const canHelix =
                helicalEntry &&
                helixR > 0.2 &&
                signedDistToPolygon(startX, startY, outerCCW) >= toolR + helixR + 0.1 &&
                islandsCCW.every((isl) => signedDistToPolygon(startX, startY, isl) <= -(toolR + helixR + 0.1));

              if (canHelix) {
                const helixSteps = 8;
                const zStart = prevZ + 0.5;
                pushMove('plunge', [startX + helixR, startY, zStart], zi);
                for (let hs = 1; hs <= helixSteps; hs++) {
                  const ang = (2 * Math.PI * hs) / helixSteps;
                  const hz = zStart + ((z - zStart) * hs) / helixSteps;
                  pushMove('ramp', [startX + helixR * Math.cos(ang), startY + helixR * Math.sin(ang), hz], zi);
                }
                pushMove('cut', [startX, startY, z], zi);
              } else {
                pushMove('plunge', [startX, startY, z], zi);
              }
            }
            pushMove('cut', [endX, startY, z], zi);
          }
          flip = !flip;
        }

        // 2. Clipped perimeter finish contour passes around pocket wall
        for (const chain of safeOuterChains) {
          if (chain.length < 2) continue;
          rapidXY(chain[0][0], chain[0][1], zi);
          pushMove('rapid', [chain[0][0], chain[0][1], prevZ + 1], zi);
          pushMove('plunge', [chain[0][0], chain[0][1], z], zi);
          for (let i = 1; i < chain.length; i++) {
            pushMove('cut', [chain[i][0], chain[i][1], z], zi);
          }
        }

        // 3. Clipped island finish contour passes
        for (const chain of safeIslandChains) {
          if (chain.length < 2) continue;
          rapidXY(chain[0][0], chain[0][1], zi);
          pushMove('rapid', [chain[0][0], chain[0][1], prevZ + 1], zi);
          pushMove('plunge', [chain[0][0], chain[0][1], z], zi);
          for (let i = 1; i < chain.length; i++) {
            pushMove('cut', [chain[i][0], chain[i][1], z], zi);
          }
        }
        retractToSafe(zi);
      }
    }
  }

  // Compute exact distances, cycle time, and pocket gouge verification
  let cuttingDistanceMM = 0;
  let rapidDistanceMM = 0;
  let plungeDistanceMM = 0;
  let cycleTimeSec = 0;
  let gougeFree = true;

  const outerForCheck = spec.boundary && spec.boundary.length >= 3 ? ensureCCW(spec.boundary) : null;
  const islandsForCheck = (spec.islands ?? []).map(ensureCCW);

  for (const m of moves) {
    const d = Math.hypot(m.to[0] - m.from[0], m.to[1] - m.from[1], m.to[2] - m.from[2]);
    cycleTimeSec += (d / m.feedRateMMPerMin) * 60;
    if (m.kind === 'rapid') {
      rapidDistanceMM += d;
      // Lateral rapid traverse at or below stock top surface is a stock crash (#4477).
      const xyDist = Math.hypot(m.to[0] - m.from[0], m.to[1] - m.from[1]);
      if (xyDist > 1e-6 && Math.min(m.from[2], m.to[2]) <= topZ + 1e-9) {
        gougeFree = false;
      }
    } else if (m.kind === 'plunge' || m.kind === 'ramp') plungeDistanceMM += d;
    else cuttingDistanceMM += d;

    if (
      outerForCheck &&
      (spec.kind === 'pocket' || spec.kind === 'contour-inside' || spec.kind === 'contour-outside') &&
      (m.kind === 'cut' || m.kind === 'ramp')
    ) {
      for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
        const px = m.from[0] + (m.to[0] - m.from[0]) * frac;
        const py = m.from[1] + (m.to[1] - m.from[1]) * frac;
        if (spec.kind === 'contour-outside') {
          if (signedDistToPolygon(px, py, outerForCheck) > -toolR + 2e-2) {
            gougeFree = false;
          }
        } else {
          if (signedDistToPolygon(px, py, outerForCheck) < toolR - 2e-2) {
            gougeFree = false;
          }
          for (const isl of islandsForCheck) {
            if (signedDistToPolygon(px, py, isl) > -toolR + 2e-2) {
              gougeFree = false;
            }
          }
        }
      }
    }
  }

  return {
    operationName: spec.name ?? `${spec.kind}_T${tool.toolNumber}`,
    kind: spec.kind,
    tool,
    safeZMM: safeZ,
    topZMM: topZ,
    bottomZMM: bottomZ,
    zLevels,
    moves,
    cuttingDistanceMM,
    rapidDistanceMM,
    plungeDistanceMM,
    estimatedCycleTimeSec: cycleTimeSec,
    gougeFree,
  };
}

/**
 * Export a `MillingToolpathReport` as clean ISO-6983 (Fanuc / GRBL / LinuxCNC) G-code.
 */
export function exportToolpathGcode(
  report: MillingToolpathReport,
  options: { readonly programNumber?: number } = {},
): string {
  const prog = options.programNumber ?? 1001;
  const fmt = (n: number): string => n.toFixed(3);
  const lines: string[] = [
    '%',
    `O${String(prog).padStart(4, '0')} (${report.operationName.toUpperCase()})`,
    `(TOOL T${report.tool.toolNumber} D${report.tool.diameterMM.toFixed(2)}MM | EST TIME ${report.estimatedCycleTimeSec.toFixed(1)}S)`,
    'G90 G21 G17',
    `T${report.tool.toolNumber} M6`,
    `S${Math.round(report.tool.spindleRpm)} M3`,
    `G0 Z${fmt(report.safeZMM)}`,
  ];

  let lastFeed = -1;
  for (const m of report.moves) {
    const [x, y, z] = m.to;
    if (m.kind === 'rapid') {
      lines.push(`G0 X${fmt(x)} Y${fmt(y)} Z${fmt(z)}`);
    } else {
      const feedPart = Math.abs(m.feedRateMMPerMin - lastFeed) > 0.1 ? ` F${Math.round(m.feedRateMMPerMin)}` : '';
      if (feedPart) lastFeed = m.feedRateMMPerMin;
      lines.push(`G1 X${fmt(x)} Y${fmt(y)} Z${fmt(z)}${feedPart}`);
    }
  }

  lines.push(`G0 Z${fmt(report.safeZMM)}`, 'M5', 'M30', '%');
  return lines.join('\n');
}
