import type { DocPlane, ModelNode, SweepCurvePath } from '@barocss/cad-model/doc';
import {
  assertAllowedKvKeys,
  clamp,
  dot3,
  evalLengthExpr,
  extractLeadingArrayAndRest,
  normalize3,
  parseKvArgs,
  parseStrictBool,
  projectSketchPointTo3D,
  rotateEulerXYZ,
  splitTopLevelCommas,
} from './parseHelpers.js';
import type { BuiltSplineSpec, ParsedPathSpec, SketchRecord } from './types.js';
import { buildSplineFromPoints2D } from './sketchBuilders.js';
import {
  assertClosedPolylineSweepClearance2D,
  buildOpenLoopSweepCurvePath,
  extractContinuousOpenLinePoints2D,
} from './sketchCurveChain.js';
import { collectSurfaceNodeRefs, remapSurfaceNodeRefs } from './sliceMeshRemap.js';

export function parsePipePathPoints3D(
  raw: string | undefined,
  env: Readonly<Record<string, number>>,
  requireThreePoints: boolean,
  filletLabel: 'corner_r' | 'bend_r' = 'corner_r',
): [number, number, number][] {
  if (!raw) throw new Error('pipe requires path=[[x,y,z], ...]');
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    throw new Error(`Expected pipe path=[[x,y,z], ...], got "${raw}"`);
  }
  const items = splitTopLevelCommas(trimmed.slice(1, -1));
  if (items.length < 2) throw new Error('pipe path requires at least 2 points');
  if (requireThreePoints && items.length < 3) {
    throw new Error(`pipe path with ${filletLabel} requires at least 3 points`);
  }
  let arity: 2 | 3 | null = null;
  const pts: [number, number, number][] = [];
  for (const item of items) {
    const t = item.trim();
    if (!t.startsWith('[') || !t.endsWith(']')) {
      throw new Error(`Expected [x,y,z] point in pipe path, got "${item}"`);
    }
    const coords = splitTopLevelCommas(t.slice(1, -1));
    if (coords.length !== 2 && coords.length !== 3) {
      throw new Error(`Expected 2 or 3 coordinates in pipe path point "${item}"`);
    }
    if (arity === null) arity = coords.length as 2 | 3;
    else if (arity !== coords.length) {
      throw new Error('pipe path points must all be 2D [x,y] or all 3D [x,y,z]');
    }
    const x = evalLengthExpr(coords[0], env, 'pipe path');
    const y = evalLengthExpr(coords[1], env, 'pipe path');
    const z = arity === 3 ? evalLengthExpr(coords[2], env, 'pipe path') : 0;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error('pipe path coordinates must be finite');
    }
    pts.push([x, y, z]);
  }
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
    if (d <= 1e-6) {
      throw new Error('pipe path requires distinct consecutive points');
    }
  }
  return pts;
}

export function parsePathSpec(
  raw: string,
  env: Readonly<Record<string, number>>,
  plane: DocPlane,
  sketchRot: readonly [number, number, number],
): ParsedPathSpec {
  const { arrRaw, restRaw } = extractLeadingArrayAndRest(raw, 'path');
  const kv = restRaw ? parseKvArgs(restRaw) : {};
  assertAllowedKvKeys(kv, new Set(['smooth', 'corner_r']), 'path');
  const smooth = parseStrictBool(kv.smooth, 'smooth', false);
  let cornerR: number | undefined;
  if (kv.corner_r !== undefined) {
    const cr = evalLengthExpr(kv.corner_r, env, 'path corner_r');
    if (!Number.isFinite(cr) || cr <= 0) {
      throw new Error(`path corner_r must be a positive finite number, got "${kv.corner_r}"`);
    }
    if (smooth) {
      throw new Error('path cannot combine smooth=true with corner_r');
    }
    cornerR = cr;
  }
  const items = splitTopLevelCommas(arrRaw.slice(1, -1));
  if (items.length < 2) throw new Error('path requires at least 2 points');
  if (cornerR !== undefined && items.length < 3) {
    throw new Error('path with corner_r requires at least 3 points');
  }
  let arity: 2 | 3 | null = null;
  const points2D: [number, number][] = [];
  const points3D: [number, number, number][] = [];
  for (const item of items) {
    const t = item.trim();
    if (!t.startsWith('[') || !t.endsWith(']')) throw new Error(`Expected [x,y] or [x,y,z] point, got "${item}"`);
    const coords = splitTopLevelCommas(t.slice(1, -1));
    if (coords.length !== 2 && coords.length !== 3) {
      throw new Error(`Expected 2 or 3 coordinates in "${item}"`);
    }
    if (arity === null) arity = coords.length as 2 | 3;
    else if (arity !== coords.length) {
      throw new Error('path points must all be 2D [x,y] or all 3D [x,y,z]');
    }
    if (arity === 2) {
      const x = evalLengthExpr(coords[0], env, 'path point');
      const y = evalLengthExpr(coords[1], env, 'path point');
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('path coordinates must be finite');
      points2D.push([x, y]);
      points3D.push(projectSketchPointTo3D([x, y], plane));
    } else {
      const x = evalLengthExpr(coords[0], env, 'path point');
      const y = evalLengthExpr(coords[1], env, 'path point');
      const z = evalLengthExpr(coords[2], env, 'path point');
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        throw new Error('path coordinates must be finite');
      }
      points2D.push([x, y]);
      const r = rotateEulerXYZ([x, y, z], sketchRot);
      points3D.push([plane.origin[0] + r[0], plane.origin[1] + r[1], plane.origin[2] + r[2]]);
    }
  }
  for (let i = 1; i < points3D.length; i++) {
    const d = Math.hypot(
      points3D[i][0] - points3D[i - 1][0],
      points3D[i][1] - points3D[i - 1][1],
      points3D[i][2] - points3D[i - 1][2],
    );
    if (d <= 1e-6) {
      throw new Error('path requires distinct consecutive points');
    }
  }
  return { is3D: arity === 3, points2D, points3D, smooth, ...(cornerR !== undefined ? { cornerR } : {}) };
}

interface RationalCubicSpan3D {
  readonly p0: [number, number, number];
  readonly p1: [number, number, number];
  readonly p2: [number, number, number];
  readonly p3: [number, number, number];
  readonly w1: number;
  readonly w2: number;
  readonly spanWidth: number;
}

export interface FilletedPolylinePathOptions {
  /**
   * When true, clamp each corner's tangent setback to `0.45 * min(lenIn, lenOut)` so adjacent
   * bends never overlap (computing a per-corner effective bend radius).
   * When false (default, used for explicit `corner_r`), reject overlapping setbacks strictly.
   */
  readonly clampToSegments?: boolean;
  /** Minimum permitted effective bend radius (mm) after any segment clamping. */
  readonly minBendRadius?: number;
  /** Key label used in error diagnostics (default `'corner_r'`). */
  readonly label?: string;
  /** Optional callback invoked when `clampToSegments` reduces a corner's radius below requested `cornerR`. */
  readonly onCornerClamped?: (info: {
    readonly vertexIndex: number;
    readonly requestedRadius: number;
    readonly appliedRadius: number;
  }) => void;
}

/**
 * Builds a G1/C1-continuous exact rational degree-3 NURBS `SweepCurvePath` consisting of exact
 * degree-elevated linear cubic straight legs joined by exact degree-elevated rational quadratic
 * circular corner arcs (split into 2 sub-arcs whenever turn angle `θ > π / 2`).
 */
/**
 * When a `spline [...]` sketch omits `closed=true|false` and its endpoints are not coincident,
 * rail/path consumers (`sweep`, `surface_sweep`, `loft guide`, `bellows`) treat it as an open
 * spline rail instead of closing back from end to start (#6198).
 */
export function resolveImplicitOpenSpline(sk: SketchRecord): BuiltSplineSpec | null {
  if (sk.isPath || sk.splineClosedExplicit || sk.splineEndpointsCoincident) return null;
  if (!sk.splinePoints || sk.splinePoints.length < 2) return null;
  const prof = sk.profileNode;
  if (
    prof.profile !== 'loop' ||
    prof.holes?.length ||
    prof.regions?.length ||
    prof.segments.length !== sk.splinePoints.length ||
    !prof.segments.every((s) => s.kind === 'nurbs')
  ) {
    return null;
  }
  return buildSplineFromPoints2D(sk.splinePoints, false, sk.plane, false, false);
}

export function buildSweepCurvePathFromSketch(
  pathSk: SketchRecord,
  pathId: string,
  getProfileR: () => number,
  explicitSmooth: boolean,
  getCornerBendExtent?: (pathPoints3D: readonly [number, number, number][]) => number,
): SweepCurvePath {
  const prof = pathSk.profileNode;
  const isOpenMixedLoopPath =
    !pathSk.splineSweepPath
    && prof.profile === 'loop'
    && prof.closed === false
    && prof.segments.length >= 1;
  if (isOpenMixedLoopPath && prof.profile === 'loop') {
    const allLines = prof.segments.every((s) => s.kind === 'line');
    if (explicitSmooth) {
      if (!allLines) {
        throw new Error('sweep cannot combine smooth=true with an open curve chain path');
      }
      const pts2 = extractContinuousOpenLinePoints2D(prof, pathId);
      const pts3 = pts2.map((p) => projectSketchPointTo3D(p, pathSk.plane));
      return buildSmoothSweepCurvePath(pts3);
    }
    return buildOpenLoopSweepCurvePath(prof, pathSk.plane);
  }
  if (pathSk.splineSweepPath) {
    return pathSk.splineSweepPath;
  }
  if (pathSk.isPath && pathSk.pathPoints3D && pathSk.pathPoints3D.length >= 2) {
    if (pathSk.pathCornerR !== undefined) {
      if (explicitSmooth) {
        throw new Error('sweep cannot combine smooth=true with a corner_r path');
      }
      const profileR = getCornerBendExtent
        ? getCornerBendExtent(pathSk.pathPoints3D)
        : getProfileR();
      if (pathSk.pathCornerR <= profileR + 1e-3) {
        throw new Error(
          `corner_r (${pathSk.pathCornerR} mm) must exceed profile radius (${profileR.toFixed(2)} mm) to prevent elbow self-intersection`,
        );
      }
      return buildFilletedPolylineSweepCurvePath(pathSk.pathPoints3D, pathSk.pathCornerR);
    }
    const useSmoothPath = Boolean(pathSk.pathSmooth) || explicitSmooth;
    return useSmoothPath
      ? buildSmoothSweepCurvePath(pathSk.pathPoints3D)
      : buildPolylineSweepCurvePath(pathSk.pathPoints3D);
  }

  // #6097: Closed planar sketch paths (move/bezier/arc/line/close, circle, rect, slot, ellipse, spline closed=true, polygon, ngon).
  if (prof.holes?.length) {
    throw new Error(`sweep path "${pathId}" cannot contain inner holes; use a single closed or open path loop`);
  }
  // #6198: Spline paths without explicit `closed=true` or coincident endpoints default to an open rail in sweep.
  const implicitOpen = resolveImplicitOpenSpline(pathSk);
  if (implicitOpen?.openSweepPath) {
    return implicitOpen.openSweepPath;
  }
  if (prof.profile === 'loop') {
    if (prof.regions?.length) {
      throw new Error(`sweep path "${pathId}" must be a single loop without extra region blocks`);
    }
    if (prof.segments.length < 1) {
      throw new Error(`sweep path "${pathId}" loop must contain at least one segment`);
    }
    const allLines = prof.segments.every((s) => s.kind === 'line');
    if (allLines) {
      const pts2 = prof.segments.map((s) => [Number(s.start[0]), Number(s.start[1])] as [number, number]);
      if (pts2.length < 3) {
        throw new Error(`sweep path "${pathId}" closed line loop requires at least 3 vertices`);
      }
      if (!explicitSmooth) assertClosedPolylineSweepClearance2D(pts2, getProfileR(), pathId);
      const pts3 = pts2.map((p) => projectSketchPointTo3D(p, pathSk.plane));
      pts3.push([...pts3[0]] as [number, number, number]);
      return explicitSmooth ? buildSmoothSweepCurvePath(pts3) : buildPolylineSweepCurvePath(pts3);
    }
    if (explicitSmooth) {
      throw new Error('sweep cannot combine smooth=true with a closed curve loop path');
    }
    return buildOpenLoopSweepCurvePath(prof, pathSk.plane);
  }
  if (prof.profile === 'circle') {
    const cx = Number(prof.center[0]);
    const cy = Number(prof.center[1]);
    const r = Number(prof.radius);
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(r) || r <= 1e-6) {
      throw new Error(`sweep path "${pathId}" circle must have finite center and positive radius`);
    }
    const circleLoop: Extract<ModelNode, { kind: 'sketch'; profile: 'loop' }> = {
      kind: 'sketch',
      profile: 'loop',
      segments: [{ kind: 'arc', start: [cx + r, cy], end: [cx + r, cy], center: [cx, cy], direction: 'ccw' }],
      plane: pathSk.plane,
    };
    return buildOpenLoopSweepCurvePath(circleLoop, pathSk.plane);
  }
  if (prof.profile === 'rectangle') {
    const x0 = Number(prof.min[0]), y0 = Number(prof.min[1]), x1 = Number(prof.max[0]), y1 = Number(prof.max[1]);
    const pts2: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    if (!explicitSmooth) assertClosedPolylineSweepClearance2D(pts2, getProfileR(), pathId);
    const pts3 = [...pts2, pts2[0]].map((p) => projectSketchPointTo3D(p, pathSk.plane));
    return explicitSmooth ? buildSmoothSweepCurvePath(pts3) : buildPolylineSweepCurvePath(pts3);
  }
  if (prof.profile === 'polygon') {
    if (!prof.points || prof.points.length < 3) {
      throw new Error(`sweep path "${pathId}" polygon requires at least 3 points`);
    }
    const pts2 = prof.points.map(([x, y]) => [Number(x), Number(y)] as [number, number]);
    if (pts2.length >= 4 && Math.hypot(pts2[pts2.length - 1][0] - pts2[0][0], pts2[pts2.length - 1][1] - pts2[0][1]) <= 1e-6) {
      pts2.pop();
    }
    if (!explicitSmooth) assertClosedPolylineSweepClearance2D(pts2, getProfileR(), pathId);
    const pts3 = [...pts2, pts2[0]].map((p) => projectSketchPointTo3D(p, pathSk.plane));
    return explicitSmooth ? buildSmoothSweepCurvePath(pts3) : buildPolylineSweepCurvePath(pts3);
  }
  throw new Error(
    `sweep path "${pathId}" must be a sketch containing a path [[x1,y1], ...], spline, circle, rect, polygon, or curve chain`,
  );
}

export function buildFilletedPolylineSweepCurvePath(
  points3D: readonly (readonly [number, number, number])[],
  cornerR: number,
  options?: FilletedPolylinePathOptions,
): SweepCurvePath {
  const clampToSegments = options?.clampToSegments === true;
  const label = options?.label ?? 'corner_r';
  const minBendRadius = options?.minBendRadius;
  if (!Number.isFinite(cornerR) || cornerR <= 0) {
    throw new Error(`path ${label} must be a positive finite number, got ${cornerR}`);
  }
  const n = points3D.length;
  if (n < 3) {
    throw new Error(`path with ${label} requires at least 3 points`);
  }
  for (const pt of points3D) {
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1]) || !Number.isFinite(pt[2])) {
      throw new Error('path coordinates must be finite');
    }
  }

  const isClosed =
    Math.hypot(
      points3D[n - 1][0] - points3D[0][0],
      points3D[n - 1][1] - points3D[0][1],
      points3D[n - 1][2] - points3D[0][2],
    ) <= 1e-6;
  if (isClosed && n < 4) {
    throw new Error(`closed path with ${label} requires at least 4 points (3 distinct vertices)`);
  }

  const rawSegUnit = (a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const d = Math.hypot(dx, dy, dz);
    if (!(d > 1e-6)) {
      throw new Error('path requires distinct consecutive points');
    }
    return [dx / d, dy / d, dz / d];
  };

  const isCollinear = (cosTheta: number): boolean =>
    clampToSegments ? cosTheta > 0.9995 : Math.acos(cosTheta) <= 1e-4;

  // Strip redundant collinear interior vertices (and a redundant closed-loop start/wrap vertex)
  // BEFORE computing segment lengths, setbacks, and linear spans so initial compile and
  // decompile -> recompile produce identical topology for both explicit corner_r and bend_r (#5726).
  const collapsed: [number, number, number][] = [[points3D[0][0], points3D[0][1], points3D[0][2]]];
  for (let i = 1; i <= n - 2; i++) {
    const uIn = rawSegUnit(collapsed[collapsed.length - 1], points3D[i]);
    const uOut = rawSegUnit(points3D[i], points3D[i + 1]);
    const cosTheta = clamp(dot3(uIn, uOut), -1, 1);
    if (Math.acos(cosTheta) >= Math.PI - 1e-3) {
      throw new Error(`path ${label} cannot fillet a 180-degree hairpin reversal at vertex ${i}`);
    }
    if (!isCollinear(cosTheta)) {
      collapsed.push([points3D[i][0], points3D[i][1], points3D[i][2]]);
    }
  }
  // Check last segment length is non-degenerate.
  rawSegUnit(collapsed[collapsed.length - 1], points3D[n - 1]);
  collapsed.push([points3D[n - 1][0], points3D[n - 1][1], points3D[n - 1][2]]);
  if (isClosed && collapsed.length >= 4) {
    const uWrapIn = rawSegUnit(collapsed[collapsed.length - 2], collapsed[0]);
    const uWrapOut = rawSegUnit(collapsed[0], collapsed[1]);
    const cosWrap = clamp(dot3(uWrapIn, uWrapOut), -1, 1);
    if (Math.acos(cosWrap) >= Math.PI - 1e-3) {
      throw new Error(`path ${label} cannot fillet a 180-degree hairpin reversal at vertex 0`);
    }
    if (isCollinear(cosWrap)) {
      const rotated = collapsed.slice(1, -1);
      if (rotated.length >= 3) {
        rotated.push([rotated[0][0], rotated[0][1], rotated[0][2]]);
        collapsed.length = 0;
        collapsed.push(...rotated);
      }
    }
  }
  if (collapsed.length < 3) {
    return buildPolylineSweepCurvePath(collapsed);
  }
  const pts: readonly (readonly [number, number, number])[] = collapsed;

  const m = pts.length;
  const segLens: number[] = new Array(m - 1);
  const segDirs: [number, number, number][] = new Array(m - 1);
  for (let i = 0; i < m - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0];
    const dy = pts[i + 1][1] - pts[i][1];
    const dz = pts[i + 1][2] - pts[i][2];
    const d = Math.hypot(dx, dy, dz);
    if (!(d > 1e-6)) {
      throw new Error('path requires distinct consecutive points');
    }
    segLens[i] = d;
    segDirs[i] = [dx / d, dy / d, dz / d];
  }

  interface CornerFilletSpec {
    readonly theta: number;
    readonly cosTheta: number;
    readonly setback: number;
    readonly radius: number;
    readonly uIn: [number, number, number];
    readonly uOut: [number, number, number];
  }
  const computeCornerSpec = (
    uIn: [number, number, number],
    uOut: [number, number, number],
    lenIn: number,
    lenOut: number,
    vertexIdx: number,
  ): CornerFilletSpec | null => {
    const cosTheta = clamp(dot3(uIn, uOut), -1, 1);
    const theta = Math.acos(cosTheta);
    if (theta >= Math.PI - 1e-3) {
      throw new Error(`path ${label} cannot fillet a 180-degree hairpin reversal at vertex ${vertexIdx}`);
    }
    if (clampToSegments ? cosTheta > 0.9995 : theta <= 1e-4) {
      return null;
    }
    const tanHalf = Math.tan(theta / 2);
    const rawSetback = cornerR * tanHalf;
    const maxSetback = 0.45 * Math.min(lenIn, lenOut);
    const isClamped = clampToSegments && rawSetback > maxSetback;
    const setback = isClamped ? maxSetback : rawSetback;
    const radius = isClamped ? setback / tanHalf : cornerR;
    if (minBendRadius !== undefined && (!Number.isFinite(radius) || radius <= minBendRadius)) {
      throw new Error(
        `path ${label}: segment adjacent to vertex ${vertexIdx} is too short for a non-self-intersecting bend `
        + `(effective radius ${radius.toFixed(2)} mm <= minimum ${minBendRadius.toFixed(2)} mm)`,
      );
    }
    if (isClamped && cornerR - radius > 1e-4) {
      options?.onCornerClamped?.({
        vertexIndex: vertexIdx,
        requestedRadius: cornerR,
        appliedRadius: radius,
      });
    }
    return { theta, cosTheta, setback, radius, uIn, uOut };
  };

  const corners: (CornerFilletSpec | null)[] = new Array(m).fill(null);
  const setbacks: number[] = new Array(m).fill(0);

  for (let i = 1; i <= m - 2; i++) {
    const c = computeCornerSpec(segDirs[i - 1], segDirs[i], segLens[i - 1], segLens[i], i);
    corners[i] = c;
    setbacks[i] = c?.setback ?? 0;
  }
  if (isClosed) {
    const wrapCorner = computeCornerSpec(segDirs[m - 2], segDirs[0], segLens[m - 2], segLens[0], 0);
    corners[0] = wrapCorner;
    corners[m - 1] = wrapCorner;
    const wrapSetback = wrapCorner?.setback ?? 0;
    setbacks[0] = wrapSetback;
    setbacks[m - 1] = wrapSetback;
  }

  if (clampToSegments && corners.every((c) => c === null)) {
    return buildPolylineSweepCurvePath(pts.map((p) => [p[0], p[1], p[2]]));
  }

  for (let i = 0; i < m - 1; i++) {
    if (setbacks[i] + setbacks[i + 1] > segLens[i] + 1e-6) {
      throw new Error(
        `${label}=${cornerR} mm is too large for segment ${i} of length ${segLens[i].toFixed(2)} mm`,
      );
    }
  }

  const initialStart: [number, number, number] = [
    pts[0][0] + setbacks[0] * segDirs[0][0],
    pts[0][1] + setbacks[0] * segDirs[0][1],
    pts[0][2] + setbacks[0] * segDirs[0][2],
  ];
  let curPos: [number, number, number] = initialStart;

  const spans: RationalCubicSpan3D[] = [];
  for (let i = 0; i < m - 1; i++) {
    const dir = segDirs[i];
    const pEnd = pts[i + 1];
    const a: [number, number, number] = curPos;
    const isClosingCollinearLeg = isClosed && i === m - 2 && !corners[0];
    const bRaw: [number, number, number] = isClosingCollinearLeg
      ? initialStart
      : [
          pEnd[0] - setbacks[i + 1] * dir[0],
          pEnd[1] - setbacks[i + 1] * dir[1],
          pEnd[2] - setbacks[i + 1] * dir[2],
        ];
    const remLen = segLens[i] - setbacks[i] - setbacks[i + 1];
    const legLen = remLen > 0 ? Math.hypot(bRaw[0] - a[0], bRaw[1] - a[1], bRaw[2] - a[2]) : 0;
    if (legLen > 1e-5) {
      spans.push({
        p0: a,
        p1: [a[0] + (bRaw[0] - a[0]) / 3, a[1] + (bRaw[1] - a[1]) / 3, a[2] + (bRaw[2] - a[2]) / 3],
        p2: [a[0] + (2 * (bRaw[0] - a[0])) / 3, a[1] + (2 * (bRaw[1] - a[1])) / 3, a[2] + (2 * (bRaw[2] - a[2])) / 3],
        p3: bRaw,
        w1: 1,
        w2: 1,
        spanWidth: legLen,
      });
      curPos = bRaw;
    }

    const isClosingCorner = isClosed && i === m - 2;
    const corner = i + 1 <= m - 2 ? corners[i + 1] : isClosingCorner ? corners[0] : null;
    if (corner) {
      const pCorner = isClosingCorner ? pts[0] : pts[i + 1];
      const { theta, cosTheta, setback, radius: rCorner, uIn, uOut } = corner;
      const tStart: [number, number, number] = curPos;
      const tEnd: [number, number, number] = isClosingCorner
        ? initialStart
        : [
            pCorner[0] + setback * uOut[0],
            pCorner[1] + setback * uOut[1],
            pCorner[2] + setback * uOut[2],
          ];
      const nIn = normalize3([
        uOut[0] - cosTheta * uIn[0],
        uOut[1] - cosTheta * uIn[1],
        uOut[2] - cosTheta * uIn[2],
      ]);
      const center: [number, number, number] = [
        tStart[0] + rCorner * nIn[0],
        tStart[1] + rCorner * nIn[1],
        tStart[2] + rCorner * nIn[2],
      ];
      const e1: [number, number, number] = [-nIn[0], -nIn[1], -nIn[2]];
      const e2: [number, number, number] = uIn;
      const subCount = theta > Math.PI / 2 + 1e-4 ? 2 : 1;
      const alpha = theta / subCount;
      const wq = Math.cos(alpha / 2);
      const denom = 1 + 2 * wq;
      const wElev = denom / 3;
      const rMid = rCorner / wq;
      const arcSpanWidth = 2 * rCorner * Math.sin(alpha / 2);
      const arcPointAt = (phi: number, r: number): [number, number, number] => {
        const c = Math.cos(phi);
        const s = Math.sin(phi);
        return [
          center[0] + r * (c * e1[0] + s * e2[0]),
          center[1] + r * (c * e1[1] + s * e2[1]),
          center[2] + r * (c * e1[2] + s * e2[2]),
        ];
      };
      for (let m = 0; m < subCount; m++) {
        const phi0 = m * alpha;
        const phi1 = (m + 1) * alpha;
        const phiMid = (phi0 + phi1) / 2;
        const q0 = m === 0 ? tStart : arcPointAt(phi0, rCorner);
        const q2 = m === subCount - 1 ? tEnd : arcPointAt(phi1, rCorner);
        const q1 = subCount === 1
          ? ([pCorner[0], pCorner[1], pCorner[2]] as [number, number, number])
          : arcPointAt(phiMid, rMid);
        const p1: [number, number, number] = [
          (q0[0] + 2 * wq * q1[0]) / denom,
          (q0[1] + 2 * wq * q1[1]) / denom,
          (q0[2] + 2 * wq * q1[2]) / denom,
        ];
        const p2: [number, number, number] = [
          (q2[0] + 2 * wq * q1[0]) / denom,
          (q2[1] + 2 * wq * q1[1]) / denom,
          (q2[2] + 2 * wq * q1[2]) / denom,
        ];
        spans.push({ p0: q0, p1, p2, p3: q2, w1: wElev, w2: wElev, spanWidth: arcSpanWidth });
      }
      curPos = tEnd;
    }
  }

  let totalWidth = 0;
  for (const sp of spans) totalWidth += sp.spanWidth;
  if (!(totalWidth > 1e-6)) {
    throw new Error('sweep path must have positive length');
  }

  const controlPoints: [number, number, number][] = [[spans[0].p0[0], spans[0].p0[1], spans[0].p0[2]]];
  const weights: number[] = [1];
  const knots: number[] = [0, 0, 0, 0];
  let accum = 0;
  for (let i = 0; i < spans.length; i++) {
    const sp = spans[i];
    controlPoints.push(
      [sp.p1[0], sp.p1[1], sp.p1[2]],
      [sp.p2[0], sp.p2[1], sp.p2[2]],
      [sp.p3[0], sp.p3[1], sp.p3[2]],
    );
    weights.push(sp.w1, sp.w2, 1);
    accum += sp.spanWidth;
    if (i === spans.length - 1) {
      knots.push(1, 1, 1, 1);
    } else {
      const u = accum / totalWidth;
      knots.push(u, u, u);
    }
  }

  return {
    degree: 3,
    knots,
    controlPoints,
    weights,
  };
}

export function buildPolylineSweepCurvePath(points3D: readonly [number, number, number][]): SweepCurvePath {
  const n = points3D.length;
  const cumLen: number[] = [0];
  for (let i = 1; i < n; i++) {
    const d = Math.hypot(
      points3D[i][0] - points3D[i - 1][0],
      points3D[i][1] - points3D[i - 1][1],
      points3D[i][2] - points3D[i - 1][2],
    );
    cumLen.push(cumLen[i - 1] + d);
  }
  const totalLen = cumLen[n - 1];
  if (!(totalLen > 1e-6)) throw new Error('sweep path must have positive length');
  const knots: number[] = [0, 0];
  for (let i = 1; i < n - 1; i++) {
    knots.push(cumLen[i] / totalLen);
  }
  knots.push(1, 1);
  return {
    degree: 1,
    knots,
    controlPoints: points3D.map((p) => [p[0], p[1], p[2]]),
    weights: points3D.map(() => 1),
  };
}

export function buildSmoothSweepCurvePath(points3D: readonly [number, number, number][]): SweepCurvePath {
  const n = points3D.length;
  if (n <= 2) return buildPolylineSweepCurvePath(points3D);
  const segLens: number[] = [];
  const cumLen: number[] = [0];
  for (let i = 0; i < n - 1; i++) {
    const d = Math.hypot(
      points3D[i + 1][0] - points3D[i][0],
      points3D[i + 1][1] - points3D[i][1],
      points3D[i + 1][2] - points3D[i][2],
    );
    if (!(d > 1e-6)) throw new Error('sweep path requires distinct consecutive points');
    segLens.push(d);
    cumLen.push(cumLen[i] + d);
  }
  const totalLen = cumLen[n - 1];
  if (!(totalLen > 1e-6)) throw new Error('sweep path must have positive length');

  const isClosed =
    n >= 4 &&
    Math.hypot(
      points3D[n - 1][0] - points3D[0][0],
      points3D[n - 1][1] - points3D[0][1],
      points3D[n - 1][2] - points3D[0][2],
    ) <= 1e-6;
  const tangents: [number, number, number][] = new Array(n);
  for (let i = 1; i < n - 1; i++) {
    const dPrev: [number, number, number] = [
      (points3D[i][0] - points3D[i - 1][0]) / segLens[i - 1],
      (points3D[i][1] - points3D[i - 1][1]) / segLens[i - 1],
      (points3D[i][2] - points3D[i - 1][2]) / segLens[i - 1],
    ];
    const dNext: [number, number, number] = [
      (points3D[i + 1][0] - points3D[i][0]) / segLens[i],
      (points3D[i + 1][1] - points3D[i][1]) / segLens[i],
      (points3D[i + 1][2] - points3D[i][2]) / segLens[i],
    ];
    const tx = dPrev[0] + dNext[0];
    const ty = dPrev[1] + dNext[1];
    const tz = dPrev[2] + dNext[2];
    const tLen = Math.hypot(tx, ty, tz);
    tangents[i] = tLen > 1e-9 ? [tx / tLen, ty / tLen, tz / tLen] : dNext;
  }
  if (isClosed) {
    const dPrev: [number, number, number] = [
      (points3D[n - 1][0] - points3D[n - 2][0]) / segLens[n - 2],
      (points3D[n - 1][1] - points3D[n - 2][1]) / segLens[n - 2],
      (points3D[n - 1][2] - points3D[n - 2][2]) / segLens[n - 2],
    ];
    const dNext: [number, number, number] = [
      (points3D[1][0] - points3D[0][0]) / segLens[0],
      (points3D[1][1] - points3D[0][1]) / segLens[0],
      (points3D[1][2] - points3D[0][2]) / segLens[0],
    ];
    const tx = dPrev[0] + dNext[0];
    const ty = dPrev[1] + dNext[1];
    const tz = dPrev[2] + dNext[2];
    const tLen = Math.hypot(tx, ty, tz);
    const wrapTangent: [number, number, number] = tLen > 1e-9 ? [tx / tLen, ty / tLen, tz / tLen] : dNext;
    tangents[0] = wrapTangent;
    tangents[n - 1] = wrapTangent;
  }

  const controlPoints: [number, number, number][] = [[points3D[0][0], points3D[0][1], points3D[0][2]]];
  const weights: number[] = [1];
  const knots: number[] = [0, 0, 0, 0];

  for (let i = 0; i < n - 1; i++) {
    const p0 = points3D[i];
    const p1 = isClosed && i === n - 2 ? points3D[0] : points3D[i + 1];
    const len = segLens[i];
    let c1: [number, number, number];
    let c2: [number, number, number];
    if (!isClosed && i === 0) {
      const t1 = tangents[1];
      c2 = [p1[0] - (len / 3) * t1[0], p1[1] - (len / 3) * t1[1], p1[2] - (len / 3) * t1[2]];
      c1 = [(p0[0] + c2[0]) / 2, (p0[1] + c2[1]) / 2, (p0[2] + c2[2]) / 2];
    } else if (!isClosed && i === n - 2) {
      const t0 = tangents[i];
      c1 = [p0[0] + (len / 3) * t0[0], p0[1] + (len / 3) * t0[1], p0[2] + (len / 3) * t0[2]];
      c2 = [(p1[0] + c1[0]) / 2, (p1[1] + c1[1]) / 2, (p1[2] + c1[2]) / 2];
    } else {
      const t0 = tangents[i];
      const t1 = tangents[i + 1];
      c1 = [p0[0] + (len / 3) * t0[0], p0[1] + (len / 3) * t0[1], p0[2] + (len / 3) * t0[2]];
      c2 = [p1[0] - (len / 3) * t1[0], p1[1] - (len / 3) * t1[1], p1[2] - (len / 3) * t1[2]];
    }
    controlPoints.push(c1, c2, [p1[0], p1[1], p1[2]]);
    weights.push(1, 1, 1);
    if (i === n - 2) {
      knots.push(1, 1, 1, 1);
    } else {
      const u = cumLen[i + 1] / totalLen;
      knots.push(u, u, u);
    }
  }

  return {
    degree: 3,
    knots,
    controlPoints,
    weights,
  };
}

/**
 * Builds a C1-continuous cubic NURBS 3D helix centered along Z in `[-pitch * turns / 2, +pitch * turns / 2]`.
 */
export function buildHelixSweepCurvePath(
  majorR: number,
  pitch: number,
  turns: number,
  left: boolean,
  segsPerTurn = 6,
): SweepCurvePath {
  const s = left ? -1 : 1;
  const totalAngle = 2 * Math.PI * turns;
  const nSeg = Math.max(4, Math.ceil(turns * segsPerTurn));
  const dTheta = totalAngle / nSeg;
  const alpha = (4 / 3) * Math.tan(dTheta / 4);
  const totalH = pitch * turns;
  const zStart = -totalH / 2;
  const dz = totalH / nSeg;

  const controlPoints: [number, number, number][] = [[majorR, 0, zStart]];
  const weights: number[] = [1];
  const knots: number[] = [0, 0, 0, 0];

  for (let i = 0; i < nSeg; i++) {
    const t0 = i * dTheta;
    const t1 = (i + 1) * dTheta;
    const z0 = zStart + i * dz;
    const z1 = zStart + (i + 1) * dz;
    const c0 = Math.cos(s * t0);
    const s0 = Math.sin(s * t0);
    const c1 = Math.cos(s * t1);
    const s1 = Math.sin(s * t1);
    controlPoints.push(
      [majorR * c0 - s * alpha * majorR * s0, majorR * s0 + s * alpha * majorR * c0, z0 + dz / 3],
      [majorR * c1 + s * alpha * majorR * s1, majorR * s1 - s * alpha * majorR * c1, z1 - dz / 3],
      [majorR * c1, majorR * s1, z1],
    );
    weights.push(1, 1, 1);
    if (i === nSeg - 1) {
      knots.push(1, 1, 1, 1);
    } else {
      const u = (i + 1) / nSeg;
      knots.push(u, u, u);
    }
  }

  return {
    degree: 3,
    knots,
    controlPoints,
    weights,
  };
}

export { edgeStructuralKey } from './edgeKeyMatching.js';
export { filterTargetEdges } from './edgeFilterClassification.js';

export function getUpstreamNodeRefs(node: ModelNode): number[] {
  const refs: number[] = [];
  const obj = node as Record<string, unknown>;
  if (typeof obj.sketch === 'number') refs.push(obj.sketch);
  if (Array.isArray(obj.sections)) {
    for (const sec of obj.sections) {
      if (typeof sec === 'number') {
        refs.push(sec);
      } else if (sec && typeof sec === 'object' && typeof (sec as { sketch?: unknown }).sketch === 'number') {
        refs.push((sec as { sketch: number }).sketch);
      }
    }
  }
  for (const field of ['parent', 'tool', 'left', 'right', 'plateA', 'plateB'] as const) {
    const val = obj[field];
    if (val && typeof val === 'object' && typeof (val as { node?: unknown }).node === 'number') {
      refs.push((val as { node: number }).node);
    }
  }
  collectSurfaceNodeRefs(obj, refs);
  const mesh = obj.mesh;
  if (mesh && typeof mesh === 'object' && typeof (mesh as { gear?: unknown }).gear === 'number') {
    refs.push((mesh as { gear: number }).gear);
  }
  for (const idxField of ['shaft', 'gland', 'housing', 'hub', 'frame', 'profile', 'path', 'rail', 'skeleton', 'curveNode', 'opening', 'sketchA', 'sketchB', 'boundarySketch'] as const) {
    if (typeof obj[idxField] === 'number') {
      refs.push(obj[idxField] as number);
    }
  }
  if (Array.isArray(obj.wheels)) {
    for (const w of obj.wheels) {
      if (typeof w === 'number') refs.push(w);
    }
  }
  if (obj.kind === 'weld-bead' && obj.on && typeof obj.on === 'object') {
    const on = obj.on as { gusset?: unknown; cap?: unknown };
    if (typeof on.gusset === 'number') refs.push(on.gusset);
    if (typeof on.cap === 'number') refs.push(on.cap);
  }
  return refs;
}

export function remapNodeRefs(node: ModelNode, oldToNew: ReadonlyMap<number, number>): ModelNode {
  const mapIdx = (idx: number): number => {
    const mapped = oldToNew.get(idx);
    if (mapped === undefined) throw new Error(`Internal slice remap error: missing node index ${idx}`);
    return mapped;
  };
  const clone: Record<string, unknown> = { ...(node as Record<string, unknown>) };
  if (typeof clone.sketch === 'number') clone.sketch = mapIdx(clone.sketch);
  if (Array.isArray(clone.sections)) {
    clone.sections = clone.sections.map((sec) => {
      if (typeof sec === 'number') return mapIdx(sec);
      return sec && typeof sec === 'object' && typeof (sec as { sketch?: unknown }).sketch === 'number'
        ? { ...(sec as Record<string, unknown>), sketch: mapIdx((sec as { sketch: number }).sketch) }
        : sec;
    });
  }
  for (const field of ['parent', 'tool', 'left', 'right', 'plateA', 'plateB'] as const) {
    const val = clone[field];
    if (val && typeof val === 'object' && typeof (val as { node?: unknown }).node === 'number') {
      clone[field] = { ...(val as Record<string, unknown>), node: mapIdx((val as { node: number }).node) };
    }
  }
  remapSurfaceNodeRefs(clone, mapIdx);
  const mesh = clone.mesh;
  if (mesh && typeof mesh === 'object' && typeof (mesh as { gear?: unknown }).gear === 'number') {
    clone.mesh = { ...(mesh as Record<string, unknown>), gear: mapIdx((mesh as { gear: number }).gear) };
  }
  for (const idxField of ['shaft', 'gland', 'housing', 'hub', 'frame', 'profile', 'path', 'rail', 'skeleton', 'curveNode', 'opening', 'sketchA', 'sketchB', 'boundarySketch'] as const) {
    if (typeof clone[idxField] === 'number') {
      clone[idxField] = mapIdx(clone[idxField] as number);
    }
  }
  if (Array.isArray(clone.wheels)) {
    clone.wheels = clone.wheels.map((w) => (typeof w === 'number' ? mapIdx(w) : w));
  }
  if (clone.kind === 'weld-bead' && clone.on && typeof clone.on === 'object') {
    const on = clone.on as { gusset?: unknown; cap?: unknown };
    if (typeof on.gusset === 'number') {
      clone.on = { ...on, gusset: mapIdx(on.gusset) };
    } else if (typeof on.cap === 'number') {
      clone.on = { ...on, cap: mapIdx(on.cap) };
    }
  }
  return clone as ModelNode;
}

export function collectBearingsForNodes<T extends { readonly id: string }>(
  targetNodes: readonly ModelNode[],
  bearingRows?: ReadonlyMap<string, T> | readonly T[],
): { version: 1; rows: T[] } | undefined {
  if (!bearingRows) return undefined;
  const ids = new Set<string>();
  for (const n of targetNodes) {
    if (n.kind === 'bearing') ids.add(n.row);
  }
  if (ids.size === 0) return undefined;
  const rows: T[] = [];
  if (Array.isArray(bearingRows)) {
    for (const row of bearingRows as readonly T[]) {
      if (ids.has(row.id)) rows.push(row);
    }
  } else {
    const mapRows = bearingRows as ReadonlyMap<string, T>;
    for (const id of ids) {
      const row = mapRows.get(id);
      if (row) rows.push(row);
    }
  }
  if (rows.length === 0) return undefined;
  rows.sort((a, b) => a.id.localeCompare(b.id));
  return { version: 1, rows };
}

export function collectDrivesForNodes<T extends { readonly id: string }>(
  targetNodes: readonly ModelNode[],
  driveRows?: ReadonlyMap<string, T> | readonly T[],
): { version: 1; rows: T[] } | undefined {
  if (!driveRows) return undefined;
  const ids = new Set<string>();
  for (const n of targetNodes) {
    if (n.kind === 'sprocket' || n.kind === 'pulley' || n.kind === 'belt' || n.kind === 'coupling') ids.add(n.row);
  }
  if (ids.size === 0) return undefined;
  const rows: T[] = [];
  if (Array.isArray(driveRows)) {
    for (const row of driveRows as readonly T[]) if (ids.has(row.id)) rows.push(row);
  } else {
    const mapRows = driveRows as ReadonlyMap<string, T>;
    for (const id of ids) {
      const row = mapRows.get(id);
      if (row) rows.push(row);
    }
  }
  if (rows.length === 0) return undefined;
  rows.sort((a, b) => a.id.localeCompare(b.id));
  return { version: 1, rows };
}

export function collectOringsForNodes<T extends { readonly id: string }>(
  targetNodes: readonly ModelNode[],
  oringRows?: ReadonlyMap<string, T> | readonly T[],
): { version: 1; rows: T[] } | undefined {
  if (!oringRows) return undefined;
  const ids = new Set<string>();
  for (const n of targetNodes) if (n.kind === 'oring-gland') ids.add(n.ring);
  if (ids.size === 0) return undefined;
  const rows: T[] = [];
  if (Array.isArray(oringRows)) {
    for (const row of oringRows as readonly T[]) if (ids.has(row.id)) rows.push(row);
  } else {
    const mapRows = oringRows as ReadonlyMap<string, T>;
    for (const id of ids) {
      const row = mapRows.get(id);
      if (row) rows.push(row);
    }
  }
  if (rows.length === 0) return undefined;
  rows.sort((a, b) => a.id.localeCompare(b.id));
  return { version: 1, rows };
}
