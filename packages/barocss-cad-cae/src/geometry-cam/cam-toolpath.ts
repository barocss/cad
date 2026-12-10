// Fusion 360 / Mastercam / SolidWorks CAM — 2.5D Pocket, Contour & Drill Toolpath Generator + ISO-6983 G-Code (#2278 Item 3):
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
 * Exact mitered 2D polygon offset for CCW polygons:
 * `delta > 0` offsets OUTWARD (for outside contours & island expansion);
 * `delta < 0` offsets INWARD (for inside contours & pocket toolpath boundaries).
 */
function offsetPolygonCCW(ccwPoly: readonly CamXY[], delta: number): CamXY[] {
  const n = ccwPoly.length;
  if (n < 3) return [];
  const out: CamXY[] = [];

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
      out.push([cur[0] + n1x * delta, cur[1] + n1y * delta]);
      continue;
    }
    const denom = n1x * bx + n1y * by;
    const miterScale = Math.abs(denom) > 1e-6 ? delta / denom : delta;
    // Clamp acute miter spikes to 2.5 * |delta|
    const maxMiter = 2.5 * Math.abs(delta);
    const miterLen = Math.abs(miterScale) * Math.sqrt(bLen2);
    if (miterLen > maxMiter) {
      // Bevel sharp corner with 2 points along the two offset edges
      out.push([cur[0] + n1x * delta, cur[1] + n1y * delta]);
      out.push([cur[0] + n2x * delta, cur[1] + n2y * delta]);
    } else {
      out.push([cur[0] + bx * miterScale, cur[1] + by * miterScale]);
    }
  }

  // Validate that an inward offset didn't collapse/invert the polygon
  if (delta < 0 && signedArea(out) <= 1e-6) return [];
  return out;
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

function buildZLevels(topZ: number, bottomZ: number, stepdown: number): number[] {
  const totalDepth = topZ - bottomZ;
  if (!(totalDepth > 1e-9)) throw new Error(`bottomZMM (${bottomZ}) must be strictly below topZMM (${topZ})`);
  const count = Math.max(1, Math.ceil(totalDepth / stepdown - 1e-9));
  const dz = totalDepth / count;
  return Array.from({ length: count }, (_, i) => (i === count - 1 ? bottomZ : topZ - dz * (i + 1)));
}

/**
 * Fusion 360 / Mastercam 2.5D Milling Toolpath Generator:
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
  const stepdown = spec.stepdownMM ?? Math.max(0.5, diam * 0.5);
  const stepover = spec.stepoverMM ?? Math.max(0.25, diam * 0.45);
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
      const loop = offsetPolygonCCW(outerCCW, offsetDist);
      if (loop.length < 3) {
        throw new Error(`tool diameter ${diam} mm is too large to fit inside ${spec.kind} boundary`);
      }
      // Climb milling: CW outside (material on right), CCW inside (material on right)
      const wantCCW =
        (spec.kind === 'contour-inside' && cutDir === 'climb') ||
        (spec.kind === 'contour-outside' && cutDir === 'conventional');
      const ordered = wantCCW ? loop : [...loop].reverse();

      for (let zi = 0; zi < zLevels.length; zi++) {
        const z = zLevels[zi];
        rapidXY(ordered[0][0], ordered[0][1], zi);
        pushMove('rapid', [ordered[0][0], ordered[0][1], topZ + 1], zi);
        pushMove('plunge', [ordered[0][0], ordered[0][1], z], zi);
        for (let i = 1; i <= ordered.length; i++) {
          const pt = ordered[i % ordered.length];
          pushMove('cut', [pt[0], pt[1], z], zi);
        }
        retractToSafe(zi);
      }
    } else {
      // 'pocket': Island-aware scanline zig-zag roughing + perimeter & island finish contours!
      const innerBoundary = offsetPolygonCCW(outerCCW, -toolR);
      if (innerBoundary.length < 3) {
        throw new Error(`tool diameter ${diam} mm is too large to clear the pocket boundary`);
      }
      const expandedIslands = islandsCCW.map((isl) => offsetPolygonCCW(isl, toolR));

      let minY = Infinity;
      let maxY = -Infinity;
      for (const [, y] of innerBoundary) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }

      // Build safe scanlines across [minY + eps, maxY - eps]
      const scanYs: number[] = [];
      const usableSpanY = maxY - minY;
      const numRows = Math.max(1, Math.ceil(usableSpanY / stepover));
      const actualStepY = usableSpanY / numRows;
      for (let r = 0; r < numRows; r++) {
        const y = minY + (r + 0.5) * actualStepY;
        if (y > minY + 1e-4 && y < maxY - 1e-4) scanYs.push(y);
      }

      const rowSegments: { readonly y: number; readonly segs: [number, number][] }[] = [];
      for (const y of scanYs) {
        let segs = scanlinePolygonIntervals(innerBoundary, y);
        for (const isl of expandedIslands) {
          if (isl.length >= 3) {
            const cuts = scanlinePolygonIntervals(isl, y);
            segs = subtractIntervals(segs, cuts);
          }
        }
        if (segs.length > 0) rowSegments.push({ y, segs });
      }

      // Climb inside = CCW outer finish loop, CW around islands
      const finishOuter = cutDir === 'climb' ? innerBoundary : [...innerBoundary].reverse();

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
              signedDistToPolygon(0.5 * (curPos[0] + startX), 0.5 * (curPos[1] + startY), outerCCW) >= toolR - 1e-3 &&
              islandsCCW.every(
                (isl) => signedDistToPolygon(0.5 * (curPos[0] + startX), 0.5 * (curPos[1] + startY), isl) <= -toolR + 1e-3,
              );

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

        // 2. Perimeter finish contour pass around pocket wall
        if (finishOuter.length >= 3) {
          rapidXY(finishOuter[0][0], finishOuter[0][1], zi);
          pushMove('rapid', [finishOuter[0][0], finishOuter[0][1], prevZ + 1], zi);
          pushMove('plunge', [finishOuter[0][0], finishOuter[0][1], z], zi);
          for (let i = 1; i <= finishOuter.length; i++) {
            const pt = finishOuter[i % finishOuter.length];
            pushMove('cut', [pt[0], pt[1], z], zi);
          }
        }

        // 3. Island finish contour passes
        for (const expIsl of expandedIslands) {
          if (expIsl.length < 3) continue;
          const orderedIsl = cutDir === 'climb' ? [...expIsl].reverse() : expIsl;
          rapidXY(orderedIsl[0][0], orderedIsl[0][1], zi);
          pushMove('rapid', [orderedIsl[0][0], orderedIsl[0][1], prevZ + 1], zi);
          pushMove('plunge', [orderedIsl[0][0], orderedIsl[0][1], z], zi);
          for (let i = 1; i <= orderedIsl.length; i++) {
            const pt = orderedIsl[i % orderedIsl.length];
            pushMove('cut', [pt[0], pt[1], z], zi);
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
    if (m.kind === 'rapid') rapidDistanceMM += d;
    else if (m.kind === 'plunge' || m.kind === 'ramp') plungeDistanceMM += d;
    else cuttingDistanceMM += d;

    if (spec.kind === 'pocket' && outerForCheck && (m.kind === 'cut' || m.kind === 'ramp')) {
      const mx = 0.5 * (m.from[0] + m.to[0]);
      const my = 0.5 * (m.from[1] + m.to[1]);
      for (const [px, py] of [[m.to[0], m.to[1]], [mx, my]] as const) {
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
