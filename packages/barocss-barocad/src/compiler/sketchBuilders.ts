import type { DocPlane, LoopSegment, ModelNode } from '@barocss/cad-model/doc';
import { assertSubcommandSpecKeys } from './commandSpec.js';
import {
  clamp,
  cross3,
  dot3,
  eulerXYZToMat3,
  evalAngleExpr,
  evalLengthExpr,
  extractLeadingArrayAndRest,
  parseAngleVec3,
  parseKvArgs,
  parseStrictBool,
  parseVec3,
  projectSketchPointTo3D,
  splitTopLevelCommas,
} from './parseHelpers.js';
import type { AnalyticSectionSpec, BuiltSplineSpec, SketchRecord } from './types.js';

export function arcCenterFromBulge2D(
  a: readonly [number, number],
  b: readonly [number, number],
  bulge: number,
): [number, number] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const c = Math.hypot(dx, dy);
  if (!(c > 0) || !Number.isFinite(bulge) || bulge === 0) {
    throw new Error('Invalid corner arc chord or bulge');
  }
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  const nx = -dy / c;
  const ny = dx / c;
  const d = ((c / 2) * (1 - bulge * bulge)) / (2 * bulge);
  return [mx + nx * d, my + ny * d];
}

export function buildPolygonSketchNode(
  raw: string,
  env: Readonly<Record<string, number>>,
  plane: DocPlane,
): Extract<ModelNode, { kind: 'sketch' }> {
  const { arrRaw, restRaw } = extractLeadingArrayAndRest(raw, 'polygon');
  const kv = restRaw ? parseKvArgs(restRaw) : {};
  assertSubcommandSpecKeys(kv, 'sketch:polygon', 'polygon');
  const items = splitTopLevelCommas(arrRaw.slice(1, -1), { allowTrailing: true });
  if (items.length < 3) throw new Error('Polygon requires at least 3 points');
  const points: [number, number][] = items.map((item) => {
    const t = item.trim();
    if (!t.startsWith('[') || !t.endsWith(']')) throw new Error(`Expected [x,y] point, got "${item}"`);
    const coords = splitTopLevelCommas(t.slice(1, -1));
    if (coords.length !== 2) throw new Error(`Expected 2 coordinates in "${item}"`);
    const x = evalLengthExpr(coords[0], env, 'polygon point');
    const y = evalLengthExpr(coords[1], env, 'polygon point');
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error('Polygon coordinates must be finite');
    }
    return [x, y];
  });

  if (
    points.length >= 4 &&
    Math.hypot(points[points.length - 1][0] - points[0][0], points[points.length - 1][1] - points[0][1]) <= 1e-7
  ) {
    points.pop();
  }
  if (points.length < 3) {
    throw new Error('Polygon requires at least 3 distinct vertices');
  }

  if (kv.corner_r === undefined) {
    return { kind: 'sketch', profile: 'polygon', points, plane };
  }

  const cornerR = evalLengthExpr(kv.corner_r, env, 'polygon corner_r');
  if (!Number.isFinite(cornerR) || cornerR <= 0) {
    throw new Error(`polygon corner_r must be a positive finite number, got "${kv.corner_r}"`);
  }
  return buildRoundedPolygonFromPoints(points, cornerR, plane);
}

export function buildRoundedPolygonFromPoints(
  points: readonly [number, number][],
  cornerR: number,
  plane: DocPlane,
): Extract<ModelNode, { kind: 'sketch'; profile: 'loop' }> {
  const n = points.length;
  const segLens: number[] = new Array(n);
  const segDirs: [number, number][] = new Array(n);
  let twiceArea = 0;
  for (let i = 0; i < n; i++) {
    const p0 = points[i];
    const p1 = points[(i + 1) % n];
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const len = Math.hypot(dx, dy);
    if (!(len > 1e-6)) {
      throw new Error(`polygon with corner_r requires distinct consecutive vertices (degenerate edge ${i})`);
    }
    segLens[i] = len;
    segDirs[i] = [dx / len, dy / len];
    twiceArea += p0[0] * p1[1] - p1[0] * p0[1];
  }
  if (!(Math.abs(twiceArea) > 1e-6)) {
    throw new Error('polygon with corner_r must enclose non-zero area');
  }

  interface PolygonCornerArcSpec {
    readonly turnAngle: number;
    readonly setback: number;
    readonly bulge: number;
    readonly uIn: [number, number];
    readonly uOut: [number, number];
  }
  const corners: (PolygonCornerArcSpec | null)[] = new Array(n).fill(null);
  const setbacks: number[] = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const uIn = segDirs[(i - 1 + n) % n];
    const uOut = segDirs[i];
    const crossZ = uIn[0] * uOut[1] - uIn[1] * uOut[0];
    const dotXY = clamp(uIn[0] * uOut[0] + uIn[1] * uOut[1], -1, 1);
    const signedTurn = Math.atan2(crossZ, dotXY);
    const turnAngle = Math.abs(signedTurn);
    if (turnAngle >= Math.PI - 1e-3) {
      throw new Error(`polygon corner_r cannot fillet a 180-degree spike reversal at vertex ${i}`);
    }
    if (turnAngle <= 1e-4) {
      continue;
    }
    const setback = cornerR * Math.tan(turnAngle / 2);
    const bulge = Math.tan(signedTurn / 4);
    corners[i] = { turnAngle, setback, bulge, uIn, uOut };
    setbacks[i] = setback;
  }

  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const needed = setbacks[i] + setbacks[next];
    if (needed > segLens[i] + 1e-6) {
      throw new Error(
        `polygon corner_r=${cornerR} mm is too large for edge ${i} of length ${segLens[i].toFixed(2)} mm (requires >= ${needed.toFixed(2)} mm)`,
      );
    }
  }

  const tIn: [number, number][] = new Array(n);
  const tOut: [number, number][] = new Array(n);
  for (let i = 0; i < n; i++) {
    const c = corners[i];
    const p = points[i];
    if (c) {
      tIn[i] = [p[0] - c.setback * c.uIn[0], p[1] - c.setback * c.uIn[1]];
      tOut[i] = [p[0] + c.setback * c.uOut[0], p[1] + c.setback * c.uOut[1]];
    } else {
      tIn[i] = [p[0], p[1]];
      tOut[i] = [p[0], p[1]];
    }
  }

  const hasLineAfter: boolean[] = new Array(n).fill(true);
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const remLen = segLens[i] - setbacks[i] - setbacks[next];
    if (remLen <= 1e-6 || Math.hypot(tIn[next][0] - tOut[i][0], tIn[next][1] - tOut[i][1]) <= 1e-6) {
      hasLineAfter[i] = false;
      tIn[next] = [tOut[i][0], tOut[i][1]];
    }
  }

  const segments: LoopSegment[] = [];
  for (let i = 0; i < n; i++) {
    const c = corners[i];
    if (c) {
      const center = arcCenterFromBulge2D(tIn[i], tOut[i], c.bulge);
      segments.push({
        kind: 'arc',
        start: tIn[i],
        center,
        direction: c.bulge > 0 ? 'ccw' : 'cw',
      });
    }
    if (hasLineAfter[i]) {
      segments.push({
        kind: 'line',
        start: tOut[i],
      });
    }
  }
  if (segments.length < 2) {
    throw new Error('polygon corner_r collapsed to fewer than 2 profile segments');
  }
  return { kind: 'sketch', profile: 'loop', segments, plane };
}

/**
 * Builds an open `profile: 'loop'` (`closed: false`) sketch node for a 2D polyline path with exact
 * tangent circular arc fillets at every interior corner (`1 .. n - 2`). Endpoints stay straight.
 */
export function buildFilletedOpenPathLoopNode(
  points: readonly [number, number][],
  cornerR: number,
  plane: DocPlane,
): Extract<ModelNode, { kind: 'sketch'; profile: 'loop' }> {
  if (!Number.isFinite(cornerR) || cornerR <= 0) {
    throw new Error(`path corner_r must be a positive finite number, got "${cornerR}"`);
  }
  const n = points.length;
  if (n < 3) {
    throw new Error('path with corner_r requires at least 3 points');
  }
  const segLens: number[] = new Array(n - 1);
  const segDirs: [number, number][] = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const dx = points[i + 1][0] - points[i][0];
    const dy = points[i + 1][1] - points[i][1];
    const d = Math.hypot(dx, dy);
    if (!(d > 1e-6)) {
      throw new Error(`path with corner_r requires distinct consecutive vertices (degenerate segment ${i})`);
    }
    segLens[i] = d;
    segDirs[i] = [dx / d, dy / d];
  }

  interface OpenCornerArc {
    readonly setback: number;
    readonly bulge: number;
    readonly uIn: [number, number];
    readonly uOut: [number, number];
  }
  const corners: (OpenCornerArc | null)[] = new Array(n).fill(null);
  const setbacks: number[] = new Array(n).fill(0);
  for (let i = 1; i <= n - 2; i++) {
    const uIn = segDirs[i - 1];
    const uOut = segDirs[i];
    const crossZ = uIn[0] * uOut[1] - uIn[1] * uOut[0];
    const dotXY = clamp(uIn[0] * uOut[0] + uIn[1] * uOut[1], -1, 1);
    const signedTurn = Math.atan2(crossZ, dotXY);
    const turnAngle = Math.abs(signedTurn);
    if (turnAngle >= Math.PI - 1e-3) {
      throw new Error(`path corner_r cannot fillet a 180-degree hairpin reversal at vertex ${i}`);
    }
    if (turnAngle <= 1e-4) continue;
    const setback = cornerR * Math.tan(turnAngle / 2);
    const bulge = Math.tan(signedTurn / 4);
    corners[i] = { setback, bulge, uIn, uOut };
    setbacks[i] = setback;
  }

  for (let i = 0; i < n - 1; i++) {
    const needed = setbacks[i] + setbacks[i + 1];
    if (needed > segLens[i] + 1e-6) {
      throw new Error(
        `path corner_r=${cornerR} mm is too large for segment ${i} of length ${segLens[i].toFixed(2)} mm (requires >= ${needed.toFixed(2)} mm)`,
      );
    }
  }

  const tIn: [number, number][] = new Array(n);
  const tOut: [number, number][] = new Array(n);
  for (let i = 0; i < n; i++) {
    const c = corners[i];
    const p = points[i];
    if (c) {
      tIn[i] = [p[0] - c.setback * c.uIn[0], p[1] - c.setback * c.uIn[1]];
      tOut[i] = [p[0] + c.setback * c.uOut[0], p[1] + c.setback * c.uOut[1]];
    } else {
      tIn[i] = [p[0], p[1]];
      tOut[i] = [p[0], p[1]];
    }
  }

  const segments: LoopSegment[] = [];
  let curStart: [number, number] = [points[0][0], points[0][1]];
  for (let i = 0; i < n - 1; i++) {
    const nextEnd = tIn[i + 1];
    if (Math.hypot(nextEnd[0] - curStart[0], nextEnd[1] - curStart[1]) > 1e-6) {
      segments.push({ kind: 'line', start: curStart });
      curStart = nextEnd;
    }
    const c = corners[i + 1];
    if (c) {
      const center = arcCenterFromBulge2D(curStart, tOut[i + 1], c.bulge);
      segments.push({
        kind: 'arc',
        start: curStart,
        center,
        direction: c.bulge > 0 ? 'ccw' : 'cw',
      });
      curStart = tOut[i + 1];
    }
  }
  if (segments.length === 0) {
    throw new Error('path corner_r collapsed to fewer than 1 path segment');
  }
  return {
    kind: 'sketch',
    profile: 'loop',
    closed: false,
    segments,
    end: [points[n - 1][0], points[n - 1][1]],
    plane,
  };
}

export function buildSplineSketchSpec(
  raw: string,
  env: Readonly<Record<string, number>>,
  plane: DocPlane,
): BuiltSplineSpec {
  const { arrRaw, restRaw } = extractLeadingArrayAndRest(raw, 'spline');
  const kv = restRaw ? parseKvArgs(restRaw) : {};
  assertSubcommandSpecKeys(kv, 'sketch:spline', 'spline');
  const closedExplicit = kv.closed !== undefined;
  let closed = parseStrictBool(kv.closed, 'closed', true);
  const items = splitTopLevelCommas(arrRaw.slice(1, -1), { allowTrailing: true });
  if (items.length < 2) throw new Error('spline requires at least 2 points');
  const points: [number, number][] = items.map((item) => {
    const t = item.trim();
    if (!t.startsWith('[') || !t.endsWith(']')) throw new Error(`Expected [x,y] point in spline, got "${item}"`);
    const coords = splitTopLevelCommas(t.slice(1, -1));
    if (coords.length !== 2) throw new Error(`Expected 2 coordinates in spline point "${item}"`);
    const x = evalLengthExpr(coords[0], env, 'spline point');
    const y = evalLengthExpr(coords[1], env, 'spline point');
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('spline coordinates must be finite');
    return [x, y];
  });
  const endpointsCoincident = points.length >= 4 && Math.hypot(points[points.length - 1][0] - points[0][0], points[points.length - 1][1] - points[0][1]) <= 1e-7;
  if (closed && endpointsCoincident) points.pop();
  if (points.length > 256) throw new Error(`spline supports at most 256 points, got ${points.length}`);
  if (closed && points.length < 3) {
    if (closedExplicit) throw new Error('closed spline requires at least 3 distinct points');
    closed = false;
  }
  return buildSplineFromPoints2D(points, closed, plane, closedExplicit, endpointsCoincident);
}

export function buildSplineFromPoints2D(
  points: [number, number][],
  closed: boolean,
  plane: DocPlane,
  closedExplicit = true,
  endpointsCoincident = false,
): BuiltSplineSpec {
  const n = points.length;
  if (closed) {
    let twiceArea = 0;
    let maxCross = 0;
    for (let i = 0; i < n; i++) {
      const pPrev = points[(i - 1 + n) % n];
      const pCur = points[i];
      const pNext = points[(i + 1) % n];
      twiceArea += pCur[0] * pNext[1] - pNext[0] * pCur[1];
      const c = Math.abs(
        (pCur[0] - pPrev[0]) * (pNext[1] - pCur[1]) - (pCur[1] - pPrev[1]) * (pNext[0] - pCur[0]),
      );
      if (c > maxCross) maxCross = c;
    }
    if (!(maxCross > 1e-6 && Math.abs(twiceArea) > 1e-6)) {
      if (closedExplicit) throw new Error('closed spline must enclose non-zero area (points cannot be collinear)');
      closed = false;
    }
  }
  const spanCount = closed ? n : n - 1;
  const dt: number[] = new Array(spanCount);
  for (let i = 0; i < spanCount; i++) {
    const p0 = points[i];
    const p1 = points[(i + 1) % n];
    const d = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    if (!(d > 1e-6)) {
      throw new Error(`spline requires distinct consecutive points (degenerate span ${i})`);
    }
    dt[i] = Math.sqrt(d);
  }

  const vel: [number, number][] = new Array(n);
  const computeInteriorVel = (
    iPrev: number,
    iCur: number,
    iNext: number,
    tPrev: number,
    tNext: number,
  ): [number, number] => {
    const pPrev = points[iPrev];
    const pCur = points[iCur];
    const pNext = points[iNext];
    const wPrev = tNext / (tPrev + tNext);
    const wNext = tPrev / (tPrev + tNext);
    return [
      wPrev * ((pCur[0] - pPrev[0]) / tPrev) + wNext * ((pNext[0] - pCur[0]) / tNext),
      wPrev * ((pCur[1] - pPrev[1]) / tPrev) + wNext * ((pNext[1] - pCur[1]) / tNext),
    ];
  };

  if (closed) {
    for (let i = 0; i < n; i++) {
      const prev = (i - 1 + n) % n;
      const next = (i + 1) % n;
      vel[i] = computeInteriorVel(prev, i, next, dt[prev], dt[i]);
    }
  } else {
    for (let i = 1; i < n - 1; i++) {
      vel[i] = computeInteriorVel(i - 1, i, i + 1, dt[i - 1], dt[i]);
    }
  }

  const segments: LoopSegment[] = [];
  for (let i = 0; i < spanCount; i++) {
    const next = (i + 1) % n;
    const p0 = points[i];
    const p1 = points[next];
    const tSpan = dt[i];
    let c1: [number, number];
    let c2: [number, number];
    if (!closed && n === 2) {
      c1 = [p0[0] + (p1[0] - p0[0]) / 3, p0[1] + (p1[1] - p0[1]) / 3];
      c2 = [p1[0] - (p1[0] - p0[0]) / 3, p1[1] - (p1[1] - p0[1]) / 3];
    } else if (!closed && i === 0) {
      c2 = [p1[0] - (tSpan * vel[1][0]) / 3, p1[1] - (tSpan * vel[1][1]) / 3];
      c1 = [(p0[0] + c2[0]) / 2, (p0[1] + c2[1]) / 2];
    } else if (!closed && i === spanCount - 1) {
      c1 = [p0[0] + (tSpan * vel[i][0]) / 3, p0[1] + (tSpan * vel[i][1]) / 3];
      c2 = [(p1[0] + c1[0]) / 2, (p1[1] + c1[1]) / 2];
    } else {
      c1 = [p0[0] + (tSpan * vel[i][0]) / 3, p0[1] + (tSpan * vel[i][1]) / 3];
      c2 = [p1[0] - (tSpan * vel[next][0]) / 3, p1[1] - (tSpan * vel[next][1]) / 3];
    }
    segments.push({
      kind: 'nurbs',
      start: [p0[0], p0[1]],
      degree: 3,
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
      controlPoints: [[p0[0], p0[1]], c1, c2, [p1[0], p1[1]]],
      weights: [1, 1, 1, 1],
    });
  }

  if (closed) {
    return {
      closed: true,
      closedExplicit,
      endpointsCoincident,
      points,
      profileNode: { kind: 'sketch', profile: 'loop', segments, plane },
    };
  }

  const openPoints3D = points.map((p) => projectSketchPointTo3D(p, plane));
  let totalDt = 0;
  for (const t of dt) totalDt += t;
  const controlPoints3D: [number, number, number][] = [projectSketchPointTo3D(points[0], plane)];
  const weights3D: number[] = [1];
  const knots3D: number[] = [0, 0, 0, 0];
  let accum = 0;
  for (let i = 0; i < spanCount; i++) {
    const seg = segments[i] as Extract<LoopSegment, { kind: 'nurbs' }>;
    const c1 = projectSketchPointTo3D([Number(seg.controlPoints[1][0]), Number(seg.controlPoints[1][1])], plane);
    const c2 = projectSketchPointTo3D([Number(seg.controlPoints[2][0]), Number(seg.controlPoints[2][1])], plane);
    const p1 = projectSketchPointTo3D([Number(seg.controlPoints[3][0]), Number(seg.controlPoints[3][1])], plane);
    controlPoints3D.push(c1, c2, p1);
    weights3D.push(1, 1, 1);
    accum += dt[i];
    if (i === spanCount - 1) {
      knots3D.push(1, 1, 1, 1);
    } else {
      const u = accum / totalDt;
      knots3D.push(u, u, u);
    }
  }

  return {
    closed: false,
    closedExplicit,
    endpointsCoincident,
    points,
    profileNode: {
      kind: 'sketch',
      profile: 'loop',
      segments,
      end: [points[n - 1][0], points[n - 1][1]],
      closed: false,
      plane,
    },
    openPoints3D,
    openSweepPath: {
      degree: 3,
      knots: knots3D,
      controlPoints: controlPoints3D,
      weights: weights3D,
    },
  };
}

export function buildEllipseSketchNode(
  rx: number,
  ry: number,
  cx: number,
  cy: number,
  plane: DocPlane,
): Extract<ModelNode, { kind: 'sketch' }> {
  const w = Math.SQRT1_2;
  const segments: LoopSegment[] = [
    {
      kind: 'nurbs',
      start: [cx + rx, cy],
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[cx + rx, cy], [cx + rx, cy + ry], [cx, cy + ry]],
      weights: [1, w, 1],
    },
    {
      kind: 'nurbs',
      start: [cx, cy + ry],
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[cx, cy + ry], [cx - rx, cy + ry], [cx - rx, cy]],
      weights: [1, w, 1],
    },
    {
      kind: 'nurbs',
      start: [cx - rx, cy],
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[cx - rx, cy], [cx - rx, cy - ry], [cx, cy - ry]],
      weights: [1, w, 1],
    },
    {
      kind: 'nurbs',
      start: [cx, cy - ry],
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [[cx, cy - ry], [cx + rx, cy - ry], [cx + rx, cy]],
      weights: [1, w, 1],
    },
  ];
  return { kind: 'sketch', profile: 'loop', segments, plane };
}

export function buildRoundedRectSketchNode(
  w: number,
  h: number,
  r: number,
  cx: number,
  cy: number,
  plane: DocPlane,
): Extract<ModelNode, { kind: 'sketch' }> {
  const hx = w / 2;
  const hy = h / 2;
  const ix = hx - r;
  const iy = hy - r;
  const segments: LoopSegment[] = [
    { kind: 'line', start: [cx - ix, cy - hy], end: [cx + ix, cy - hy] },
    { kind: 'arc', start: [cx + ix, cy - hy], end: [cx + hx, cy - iy], center: [cx + ix, cy - iy], direction: 'ccw' },
    { kind: 'line', start: [cx + hx, cy - iy], end: [cx + hx, cy + iy] },
    { kind: 'arc', start: [cx + hx, cy + iy], end: [cx + ix, cy + hy], center: [cx + ix, cy + iy], direction: 'ccw' },
    { kind: 'line', start: [cx + ix, cy + hy], end: [cx - ix, cy + hy] },
    { kind: 'arc', start: [cx - ix, cy + hy], end: [cx - hx, cy + iy], center: [cx - ix, cy + iy], direction: 'ccw' },
    { kind: 'line', start: [cx - hx, cy + iy], end: [cx - hx, cy - iy] },
    { kind: 'arc', start: [cx - hx, cy - iy], end: [cx - ix, cy - hy], center: [cx - ix, cy - iy], direction: 'ccw' },
  ];
  return { kind: 'sketch', profile: 'loop', segments, plane };
}

export function validateAndBuildRectSketch(
  w: number,
  h: number,
  r: number,
  cx: number,
  cy: number,
  plane: DocPlane,
): {
  readonly analyticSpec: AnalyticSectionSpec;
  readonly profileNode: Extract<ModelNode, { kind: 'sketch' }>;
} {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    throw new Error('rect requires positive w and h');
  }
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
    throw new Error('rect cx and cy must be finite numbers');
  }
  if (!Number.isFinite(r) || r < 0) {
    throw new Error('rect r must be a finite non-negative length');
  }
  if (r === 0) {
    return {
      analyticSpec: { kind: 'rect', w, h, cx, cy },
      profileNode: {
        kind: 'sketch',
        profile: 'rectangle',
        min: [cx - w / 2, cy - h / 2],
        max: [cx + w / 2, cy + h / 2],
        plane,
      },
    };
  }
  const maxR = Math.min(w, h) / 2;
  if (r >= maxR - 1e-4) {
    throw new Error(
      `rect r (${r} mm) must be < min(w, h) / 2 (${maxR} mm); use a smaller r, or use slot / circle for full-round ends`,
    );
  }
  return {
    analyticSpec: { kind: 'rect', w, h, cx, cy, r },
    profileNode: buildRoundedRectSketchNode(w, h, r, cx, cy, plane),
  };
}

export function buildSlotSketchNode(
  w: number,
  h: number,
  cx: number,
  cy: number,
  plane: DocPlane,
): Extract<ModelNode, { kind: 'sketch' }> {
  if (Math.abs(w - h) < 1e-6) {
    return { kind: 'sketch', profile: 'circle', center: [cx, cy], radius: w / 2, plane };
  }
  if (w > h) {
    const r = h / 2;
    const halfL = (w - h) / 2;
    const ax = cx - halfL;
    const bx = cx + halfL;
    const segments: LoopSegment[] = [
      { kind: 'line', start: [ax, cy - r], end: [bx, cy - r] },
      { kind: 'arc', start: [bx, cy - r], end: [bx, cy + r], center: [bx, cy], direction: 'ccw' },
      { kind: 'line', start: [bx, cy + r], end: [ax, cy + r] },
      { kind: 'arc', start: [ax, cy + r], end: [ax, cy - r], center: [ax, cy], direction: 'ccw' },
    ];
    return { kind: 'sketch', profile: 'loop', segments, slot: { a: [ax, cy], b: [bx, cy], r }, plane };
  }
  const r = w / 2;
  const halfL = (h - w) / 2;
  const ay = cy - halfL;
  const by = cy + halfL;
  const segments: LoopSegment[] = [
    { kind: 'line', start: [cx + r, ay], end: [cx + r, by] },
    { kind: 'arc', start: [cx + r, by], end: [cx - r, by], center: [cx, by], direction: 'ccw' },
    { kind: 'line', start: [cx - r, by], end: [cx - r, ay] },
    { kind: 'arc', start: [cx - r, ay], end: [cx + r, ay], center: [cx, ay], direction: 'ccw' },
  ];
  return { kind: 'sketch', profile: 'loop', segments, slot: { a: [cx, ay], b: [cx, by], r }, plane };
}

export function buildOffsetAnalyticSectionSketch(
  sec: AnalyticSectionSpec,
  thickness: number,
): Extract<ModelNode, { kind: 'sketch' }> {
  const xyPlane: DocPlane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const minHalf = 0.55;
  if (sec.kind === 'circle') {
    const innerR = sec.r - thickness;
    if (!Number.isFinite(innerR) || innerR < minHalf) {
      throw new Error(
        `shell thickness ${thickness} mm too large for loft circle section (r=${sec.r} mm; inner radius must be >= ${minHalf} mm)`,
      );
    }
    return { kind: 'sketch', profile: 'circle', center: [sec.cx, sec.cy], radius: innerR, plane: xyPlane };
  }
  if (sec.kind === 'ellipse') {
    const innerRx = sec.rx - thickness;
    const innerRy = sec.ry - thickness;
    if (!Number.isFinite(innerRx) || !Number.isFinite(innerRy) || innerRx < minHalf || innerRy < minHalf) {
      throw new Error(
        `shell thickness ${thickness} mm too large for loft ellipse section (rx=${sec.rx}, ry=${sec.ry} mm; inner radii must be >= ${minHalf} mm)`,
      );
    }
    return buildEllipseSketchNode(innerRx, innerRy, sec.cx, sec.cy, xyPlane);
  }
  const minDim = minHalf * 2;
  const innerW = sec.w - 2 * thickness;
  const innerH = sec.h - 2 * thickness;
  if (!Number.isFinite(innerW) || !Number.isFinite(innerH) || innerW < minDim || innerH < minDim) {
    throw new Error(
      `shell thickness ${thickness} mm too large for loft ${sec.kind} section (${sec.w}x${sec.h} mm; inner dims must be >= ${minDim} mm)`,
    );
  }
  if (sec.kind === 'rect') {
    if (sec.r !== undefined && sec.r > 0) {
      const innerR = sec.r - thickness;
      if (innerR > 1e-4) {
        return buildRoundedRectSketchNode(innerW, innerH, innerR, sec.cx, sec.cy, xyPlane);
      }
    }
    return {
      kind: 'sketch',
      profile: 'rectangle',
      min: [sec.cx - innerW / 2, sec.cy - innerH / 2],
      max: [sec.cx + innerW / 2, sec.cy + innerH / 2],
      plane: xyPlane,
    };
  }
  return buildSlotSketchNode(innerW, innerH, sec.cx, sec.cy, xyPlane);
}

export function offsetSketchToXYPlane(
  profileNode: Extract<ModelNode, { kind: 'sketch' }>,
  dx: number,
  dy: number,
  forLoft = false,
  basis2D?: readonly [number, number, number, number],
): Extract<ModelNode, { kind: 'sketch' }> {
  const xyPlane: DocPlane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const [m00, m01, m10, m11] = basis2D ?? [1, 0, 0, 1];
  const det = m00 * m11 - m01 * m10;
  const isLinear =
    Math.abs(m00 - 1) > 1e-6 || Math.abs(m01) > 1e-6 || Math.abs(m10) > 1e-6 || Math.abs(m11 - 1) > 1e-6;
  const mapPt = (p: readonly [unknown, unknown]): [number, number] => [
    m00 * Number(p[0]) + m01 * Number(p[1]) + dx,
    m10 * Number(p[0]) + m11 * Number(p[1]) + dy,
  ];
  const emitNurbs = (
    seg: Extract<LoopSegment, { kind: 'nurbs' }>,
    cps: [number, number][],
    splitCubic: boolean,
    weights?: readonly number[],
    knots?: readonly number[],
  ): LoopSegment[] => {
    const w = weights ?? seg.weights;
    if (splitCubic && seg.degree === 3 && cps.length === 4 && (!w || w.every((v) => Math.abs(v - 1) <= 1e-6))) {
      const [p0, c1, c2, p1] = cps;
      const q0: [number, number] = [(p0[0] + 3 * c1[0]) / 4, (p0[1] + 3 * c1[1]) / 4];
      const q1: [number, number] = [(3 * c2[0] + p1[0]) / 4, (3 * c2[1] + p1[1]) / 4];
      const mid: [number, number] = [(q0[0] + q1[0]) / 2, (q0[1] + q1[1]) / 2];
      return [
        { kind: 'nurbs', start: p0, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [p0, q0, mid], weights: [1, 1, 1] },
        { kind: 'nurbs', start: mid, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [mid, q1, p1], weights: [1, 1, 1] },
      ];
    }
    return [{
      ...seg,
      start: cps[0] ?? mapPt(seg.start),
      controlPoints: cps,
      ...(w ? { weights: [...w] } : {}),
      ...(knots ? { knots: [...knots] } : {}),
    }];
  };
  const mapSegs = (segs: readonly LoopSegment[], splitCubic: boolean): LoopSegment[] => {
    if (det < 0) {
      const out: LoopSegment[] = [];
      for (let i = segs.length - 1; i >= 0; i--) {
        const seg = segs[i];
        const pEnd = seg.kind !== 'nurbs' && seg.end ? seg.end : segs[(i + 1) % segs.length].start;
        if (seg.kind === 'line') {
          out.push({ kind: 'line', start: mapPt(pEnd), ...(seg.end ? { end: mapPt(seg.start) } : {}) });
        } else if (seg.kind === 'arc') {
          out.push({
            kind: 'arc',
            start: mapPt(pEnd),
            ...(seg.end ? { end: mapPt(seg.start) } : {}),
            center: mapPt(seg.center),
            direction: seg.direction,
          });
        } else {
          const cps = seg.controlPoints.map(mapPt).reverse();
          const weights = seg.weights ? [...seg.weights].reverse() : undefined;
          const knots = seg.knots
            ? (() => {
                const kSum = seg.knots[0] + seg.knots[seg.knots.length - 1];
                return seg.knots.map((k) => kSum - k).reverse();
              })()
            : undefined;
          out.push(...emitNurbs(seg, cps, splitCubic, weights, knots));
        }
      }
      return out;
    }
    return segs.flatMap((seg): LoopSegment[] => {
      if (seg.kind === 'line') {
        return [{ kind: 'line', start: mapPt(seg.start), ...(seg.end ? { end: mapPt(seg.end) } : {}) }];
      }
      if (seg.kind === 'arc') {
        return [{
          kind: 'arc',
          start: mapPt(seg.start),
          ...(seg.end ? { end: mapPt(seg.end) } : {}),
          center: mapPt(seg.center),
          direction: seg.direction,
        }];
      }
      return emitNurbs(seg, seg.controlPoints.map(mapPt), splitCubic);
    });
  };
  const holesPatch = profileNode.holes?.length
    ? { holes: profileNode.holes.map((hole) => mapSegs(hole, false)) }
    : {};
  if (profileNode.profile === 'rectangle' && profileNode.min && profileNode.max) {
    if (isLinear) {
      const [x0, y0] = profileNode.min;
      const [x1, y1] = profileNode.max;
      const pts: [number, number][] = [mapPt([x0, y0]), mapPt([x1, y0]), mapPt([x1, y1]), mapPt([x0, y1])];
      if (det < 0) pts.reverse();
      return {
        kind: 'sketch',
        plane: xyPlane,
        profile: 'polygon',
        points: pts,
        ...holesPatch,
      };
    }
    return {
      ...profileNode,
      ...holesPatch,
      plane: xyPlane,
      min: mapPt(profileNode.min),
      max: mapPt(profileNode.max),
    };
  }
  if (profileNode.profile === 'circle' && profileNode.center) {
    return { ...profileNode, ...holesPatch, plane: xyPlane, center: mapPt(profileNode.center) };
  }
  if (profileNode.profile === 'polygon' && profileNode.points) {
    const pts = profileNode.points.map(mapPt);
    if (det < 0) pts.reverse();
    return { ...profileNode, ...holesPatch, plane: xyPlane, points: pts };
  }
  if (profileNode.profile === 'loop' && profileNode.segments) {
    return {
      ...profileNode,
      ...holesPatch,
      plane: xyPlane,
      segments: mapSegs(profileNode.segments, forLoft),
      ...(profileNode.end ? { end: mapPt(profileNode.end) } : {}),
      ...(profileNode.slot
        ? { slot: { ...profileNode.slot, a: mapPt(profileNode.slot.a), b: mapPt(profileNode.slot.b) } }
        : {}),
    };
  }
  return { ...profileNode, plane: xyPlane };
}

export function computeProfileRadialExtent(profileSk: SketchRecord): number {
  const spec = profileSk.analyticSpec;
  if (spec) {
    if (spec.kind === 'circle') return spec.r;
    if (spec.kind === 'ellipse') return Math.max(spec.rx, spec.ry);
    if (spec.kind === 'rect') {
      return spec.r && spec.r > 0
        ? Math.hypot(spec.w / 2 - spec.r, spec.h / 2 - spec.r) + spec.r
        : Math.hypot(spec.w / 2, spec.h / 2);
    }
    if (spec.kind === 'slot') return Math.max(spec.w, spec.h) / 2;
  }
  const node = profileSk.profileNode;
  if (node.profile === 'polygon' && node.points && node.points.length >= 3) {
    const pts = node.points.map(([x, y]) => [Number(x), Number(y)] as const);
    let twiceArea = 0;
    let cxAcc = 0;
    let cyAcc = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[(i + 1) % pts.length];
      const cross = x0 * y1 - x1 * y0;
      twiceArea += cross;
      cxAcc += (x0 + x1) * cross;
      cyAcc += (y0 + y1) * cross;
    }
    let cx: number;
    let cy: number;
    if (Math.abs(twiceArea) > 1e-9) {
      cx = cxAcc / (3 * twiceArea);
      cy = cyAcc / (3 * twiceArea);
    } else {
      cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
      cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    }
    let maxR = 0;
    for (const [x, y] of pts) {
      const r = Math.hypot(x - cx, y - cy);
      if (r > maxR) maxR = r;
    }
    return maxR;
  }
  if (node.profile === 'loop' && node.segments && node.segments.length >= 2) {
    const pts: [number, number][] = [];
    for (let i = 0; i < node.segments.length; i++) {
      const seg = node.segments[i];
      const nextSeg = node.segments[(i + 1) % node.segments.length];
      const sx = Number(seg.start[0]);
      const sy = Number(seg.start[1]);
      pts.push([sx, sy]);
      if (seg.kind === 'arc') {
        const cx = Number(seg.center[0]);
        const cy = Number(seg.center[1]);
        const r = Math.hypot(sx - cx, sy - cy);
        const ex = Number(nextSeg.start[0]);
        const ey = Number(nextSeg.start[1]);
        const a0 = Math.atan2(sy - cy, sx - cx);
        let a1 = Math.atan2(ey - cy, ex - cx);
        if (seg.direction === 'ccw' && a1 <= a0) a1 += Math.PI * 2;
        if (seg.direction === 'cw' && a1 >= a0) a1 -= Math.PI * 2;
        const aMid = (a0 + a1) / 2;
        pts.push([cx + r * Math.cos(aMid), cy + r * Math.sin(aMid)]);
      } else if (seg.kind === 'nurbs') {
        for (const cp of seg.controlPoints) {
          pts.push([Number(cp[0]), Number(cp[1])]);
        }
      }
    }
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    let maxR = 0;
    for (const [x, y] of pts) {
      const r = Math.hypot(x - cx, y - cy);
      if (r > maxR) maxR = r;
    }
    return maxR;
  }
  return 0;
}

/** Composes local `at=[u,v,n]`, `rot=[rx,ry,rz]` or scalar `rot=<deg>`, and `tilt=<deg>` onto a construction plane. */
export function composeConstructionSketchPlane(
  base: DocPlane,
  kv: Readonly<Record<string, string>>,
  env: Readonly<Record<string, number>>,
): DocPlane {
  const norm3 = (v: readonly [number, number, number]): [number, number, number] => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const ez = norm3(base.normal);
  const rawX = base.xAxis;
  const xDotZ = dot3(rawX, ez);
  const ex = norm3([rawX[0] - xDotZ * ez[0], rawX[1] - xDotZ * ez[1], rawX[2] - xDotZ * ez[2]]);
  const ey = norm3(cross3(ez, ex));

  const localAt = kv.at !== undefined ? parseVec3(kv.at, env, [0, 0, 0], 'length', 'sketch at') : [0, 0, 0];
  const origin: [number, number, number] = [
    base.origin[0] + localAt[0] * ex[0] + localAt[1] * ey[0] + localAt[2] * ez[0],
    base.origin[1] + localAt[0] * ex[1] + localAt[1] * ey[1] + localAt[2] * ez[1],
    base.origin[2] + localAt[0] * ex[2] + localAt[1] * ey[2] + localAt[2] * ez[2],
  ];

  let localRot: [number, number, number] = [0, 0, 0];
  if (kv.rot !== undefined) {
    const trimmed = kv.rot.trim();
    if (trimmed.startsWith('[')) {
      localRot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'sketch rot');
    } else {
      const rz = evalAngleExpr(kv.rot, env, 'sketch rot');
      if (!Number.isFinite(rz)) throw new Error(`Invalid sketch rot "${kv.rot}"`);
      localRot = [0, 0, rz];
    }
  }
  const tilt = kv.tilt !== undefined ? evalAngleExpr(kv.tilt, env, 'sketch tilt') : 0;
  if (!Number.isFinite(tilt)) throw new Error(`Invalid sketch tilt "${kv.tilt}"`);

  const hasRot =
    Math.abs(localRot[0]) > 1e-9 ||
    Math.abs(localRot[1]) > 1e-9 ||
    Math.abs(localRot[2]) > 1e-9 ||
    Math.abs(tilt) > 1e-9;
  if (!hasRot) {
    return { origin, normal: ez, xAxis: ex };
  }

  const m = eulerXYZToMat3([localRot[0] + tilt, localRot[1], localRot[2]]);
  const toWorld = (lx: number, ly: number, lz: number): [number, number, number] => [
    lx * ex[0] + ly * ey[0] + lz * ez[0],
    lx * ex[1] + ly * ey[1] + lz * ez[1],
    lx * ex[2] + ly * ey[2] + lz * ez[2],
  ];
  const newN = norm3(toWorld(m[2], m[5], m[8]));
  const rawNewX = toWorld(m[0], m[3], m[6]);
  const nxDot = dot3(rawNewX, newN);
  const newX = norm3([rawNewX[0] - nxDot * newN[0], rawNewX[1] - nxDot * newN[1], rawNewX[2] - nxDot * newN[2]]);
  return { origin, normal: newN, xAxis: newX };
}
