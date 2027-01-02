import type { SketchNode, SweepCurvePath } from '@barocss/cad-model/doc';
import {
  filletedPolylineSurvivesRounding,
  matchesCatmullRomCubicLoop,
  tryEmitMixedCurveChainLines,
  tryMatchBiQuadCatmullRomWaypoints,
} from './sketchChainEmitter.js';
import { emitExtraRegionsLines } from './sketchRegionEmitter.js';
import { isValidOpenFilletedPathStructure } from './fixedPointDatumHelpers.js';
import {
  emitCurveSketchLine,
  emitEquationCurveLine,
  emitSketchHoleLines,
  formatSlotPrimitiveLine,
  tryDetectAnyRoundedRectFromCorners,
  tryDetectRotatedEllipseLoop,
} from './sketchCurveEmitter.js';
import {
  cross3,
  detectPlaneSpec,
  dot3,
  fmtNum,
  numDim,
} from './transformFolding.js';

export function tryDecompileOpenPlanarSplinePath(
  path: SweepCurvePath,
): {
  readonly planeName: 'xy' | 'xz' | 'yz';
  readonly origin: [number, number, number];
  readonly rot: [number, number, number];
  readonly sketchNode: SketchNode;
} | null {
  const cp = path.controlPoints;
  const w = path.weights;
  if (
    path.degree !== 3 ||
    cp.length < 4 ||
    (cp.length - 1) % 3 !== 0 ||
    w.length !== cp.length ||
    w.some((wk) => Math.abs(wk - 1) > 1e-5)
  ) {
    return null;
  }

  const spanX = Math.max(...cp.map((p) => p[0])) - Math.min(...cp.map((p) => p[0]));
  const spanY = Math.max(...cp.map((p) => p[1])) - Math.min(...cp.map((p) => p[1]));
  const spanZ = Math.max(...cp.map((p) => p[2])) - Math.min(...cp.map((p) => p[2]));
  const scale = Math.max(1, spanX, spanY, spanZ);

  let planeName: 'xy' | 'xz' | 'yz';
  let origin: [number, number, number];
  let rot: [number, number, number] = [0, 0, 0];
  let project2D: (p: readonly [number, number, number]) => [number, number];
  if (Math.min(spanX, spanY, spanZ) <= 1e-4) {
    if (spanZ <= spanX && spanZ <= spanY) {
      planeName = 'xy';
      origin = [0, 0, cp[0][2]];
      project2D = (p) => [p[0], p[1]];
    } else if (spanY <= spanX && spanY <= spanZ) {
      planeName = 'xz';
      origin = [0, cp[0][1], 0];
      project2D = (p) => [p[0], p[2]];
    } else {
      planeName = 'yz';
      origin = [cp[0][0], 0, 0];
      project2D = (p) => [p[1], p[2]];
    }
  } else {
    const p0: [number, number, number] = [cp[0][0], cp[0][1], cp[0][2]];
    let farIdx = cp.length - 1;
    let farDist = Math.hypot(cp[farIdx][0] - p0[0], cp[farIdx][1] - p0[1], cp[farIdx][2] - p0[2]);
    if (farDist <= 1e-6) {
      for (let k = 1; k < cp.length; k++) {
        const d = Math.hypot(cp[k][0] - p0[0], cp[k][1] - p0[1], cp[k][2] - p0[2]);
        if (d > farDist) {
          farDist = d;
          farIdx = k;
        }
      }
    }
    if (farDist <= 1e-6) return null;
    const xAxis: [number, number, number] = [
      (cp[farIdx][0] - p0[0]) / farDist,
      (cp[farIdx][1] - p0[1]) / farDist,
      (cp[farIdx][2] - p0[2]) / farDist,
    ];
    let bestCrossLen = 0;
    let bestNormal: [number, number, number] = [0, 0, 1];
    for (let k = 1; k < cp.length; k++) {
      const rel: [number, number, number] = [cp[k][0] - p0[0], cp[k][1] - p0[1], cp[k][2] - p0[2]];
      const c = cross3(xAxis, rel);
      const cLen = Math.hypot(c[0], c[1], c[2]);
      if (cLen > bestCrossLen) {
        bestCrossLen = cLen;
        bestNormal = [c[0] / cLen, c[1] / cLen, c[2] / cLen];
      }
    }
    if (bestCrossLen <= 1e-4 * scale) {
      return null;
    }
    for (const q of cp) {
      const distOffPlane = Math.abs(dot3([q[0] - p0[0], q[1] - p0[1], q[2] - p0[2]], bestNormal));
      if (distOffPlane > 1e-4 * scale) {
        return null;
      }
    }
    const yAxis = cross3(bestNormal, xAxis);
    const planeSpec = detectPlaneSpec({ origin: p0, normal: bestNormal, xAxis });
    planeName = planeSpec.planeName;
    origin = p0;
    rot = planeSpec.rot;
    project2D = (p) => {
      const rel: [number, number, number] = [p[0] - p0[0], p[1] - p0[1], p[2] - p0[2]];
      return [dot3(rel, xAxis), dot3(rel, yAxis)];
    };
  }

  const spanCount = (cp.length - 1) / 3;
  const n = spanCount + 1;
  const waypoints: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    waypoints.push(project2D(cp[i * 3]));
  }

  const dt: number[] = new Array(spanCount);
  let totalDt = 0;
  for (let i = 0; i < spanCount; i++) {
    const d = Math.hypot(waypoints[i + 1][0] - waypoints[i][0], waypoints[i + 1][1] - waypoints[i][1]);
    if (!(d > 1e-6)) return null;
    dt[i] = Math.sqrt(d);
    totalDt += dt[i];
  }

  if (path.knots.length !== cp.length + 4) return null;
  let accum = 0;
  for (let i = 0; i < spanCount - 1; i++) {
    accum += dt[i];
    const expectedU = accum / totalDt;
    for (let m = 0; m < 3; m++) {
      if (Math.abs(path.knots[4 + i * 3 + m] - expectedU) > 1e-4) {
        return null;
      }
    }
  }

  const vel: [number, number][] = new Array(n);
  for (let i = 1; i < n - 1; i++) {
    const tPrev = dt[i - 1];
    const tNext = dt[i];
    const wPrev = tNext / (tPrev + tNext);
    const wNext = tPrev / (tPrev + tNext);
    vel[i] = [
      wPrev * ((waypoints[i][0] - waypoints[i - 1][0]) / tPrev) +
        wNext * ((waypoints[i + 1][0] - waypoints[i][0]) / tNext),
      wPrev * ((waypoints[i][1] - waypoints[i - 1][1]) / tPrev) +
        wNext * ((waypoints[i + 1][1] - waypoints[i][1]) / tNext),
    ];
  }

  const cpTol = 1e-4 * scale;
  const segments: Extract<SketchNode, { profile: 'loop' }>['segments'] = [];
  for (let i = 0; i < spanCount; i++) {
    const p0 = waypoints[i];
    const p1 = waypoints[i + 1];
    const tSpan = dt[i];
    let c1: [number, number];
    let c2: [number, number];
    if (n === 2) {
      c1 = [p0[0] + (p1[0] - p0[0]) / 3, p0[1] + (p1[1] - p0[1]) / 3];
      c2 = [p1[0] - (p1[0] - p0[0]) / 3, p1[1] - (p1[1] - p0[1]) / 3];
    } else if (i === 0) {
      c2 = [p1[0] - (tSpan * vel[1][0]) / 3, p1[1] - (tSpan * vel[1][1]) / 3];
      c1 = [(p0[0] + c2[0]) / 2, (p0[1] + c2[1]) / 2];
    } else if (i === spanCount - 1) {
      c1 = [p0[0] + (tSpan * vel[i][0]) / 3, p0[1] + (tSpan * vel[i][1]) / 3];
      c2 = [(p1[0] + c1[0]) / 2, (p1[1] + c1[1]) / 2];
    } else {
      c1 = [p0[0] + (tSpan * vel[i][0]) / 3, p0[1] + (tSpan * vel[i][1]) / 3];
      c2 = [p1[0] - (tSpan * vel[i + 1][0]) / 3, p1[1] - (tSpan * vel[i + 1][1]) / 3];
    }

    const actualC1 = project2D(cp[i * 3 + 1]);
    const actualC2 = project2D(cp[i * 3 + 2]);
    if (Math.hypot(actualC1[0] - c1[0], actualC1[1] - c1[1]) > cpTol) return null;
    if (Math.hypot(actualC2[0] - c2[0], actualC2[1] - c2[1]) > cpTol) return null;

    segments.push({
      kind: 'nurbs',
      start: p0,
      degree: 3,
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
      controlPoints: [p0, c1, c2, p1],
      weights: [1, 1, 1, 1],
    });
  }

  return {
    planeName,
    origin,
    rot,
    sketchNode: {
      kind: 'sketch',
      profile: 'loop',
      segments,
      end: waypoints[n - 1],
      closed: false,
    },
  };
}

export function tryDecompileHelixSweepPath(
  path: SweepCurvePath,
): {
  readonly majorR: number;
  readonly pitch: number;
  readonly turns: number;
  readonly left: boolean;
} | null {
  const cp = path.controlPoints;
  const w = path.weights;
  if (
    path.degree !== 3 ||
    cp.length < 13 ||
    (cp.length - 1) % 3 !== 0 ||
    w.length !== cp.length ||
    w.some((wk) => Math.abs(wk - 1) > 1e-5)
  ) {
    return null;
  }
  const nSeg = (cp.length - 1) / 3;
  if (path.knots.length !== cp.length + 4) return null;
  for (let i = 0; i < nSeg - 1; i++) {
    const expectedU = (i + 1) / nSeg;
    for (let m = 0; m < 3; m++) {
      if (Math.abs(path.knots[4 + i * 3 + m] - expectedU) > 1e-4) return null;
    }
  }
  const majorR = cp[0][0];
  if (!(majorR > 1e-5) || Math.abs(cp[0][1]) > 1e-4 * Math.max(1, majorR)) return null;
  const zStart = cp[0][2];
  const zEnd = cp[cp.length - 1][2];
  const totalH = zEnd - zStart;
  if (!(totalH > 1e-5) || Math.abs(zStart + zEnd) > 1e-3 * Math.max(1, totalH)) return null;

  const s = cp[1][1] >= 0 ? 1 : -1;
  const left = s < 0;
  let dTheta = Math.atan2(s * cp[3][1], cp[3][0]);
  if (dTheta <= 0) dTheta += 2 * Math.PI;
  if (!(dTheta > 1e-4 && dTheta < Math.PI - 1e-3)) return null;

  const totalAngle = nSeg * dTheta;
  const turns = Math.round((totalAngle / (2 * Math.PI)) * 1e6) / 1e6;
  if (!(turns > 0 && turns <= 50)) return null;
  if (nSeg !== Math.max(4, Math.ceil(turns * 6))) return null;
  const pitch = Math.round((totalH / turns) * 1e6) / 1e6;
  if (!(pitch > 0)) return null;

  const exactDTheta = (2 * Math.PI * turns) / nSeg;
  const alpha = (4 / 3) * Math.tan(exactDTheta / 4);
  const dz = (pitch * turns) / nSeg;
  const exactZStart = -(pitch * turns) / 2;
  const tol = 1e-3 * Math.max(1, majorR, totalH);

  for (let i = 0; i < nSeg; i++) {
    const t0 = i * exactDTheta;
    const t1 = (i + 1) * exactDTheta;
    const z0 = exactZStart + i * dz;
    const z1 = exactZStart + (i + 1) * dz;
    const c0 = Math.cos(s * t0);
    const s0 = Math.sin(s * t0);
    const c1 = Math.cos(s * t1);
    const s1 = Math.sin(s * t1);
    const expected: readonly [number, number, number][] = [
      [majorR * c0, majorR * s0, z0],
      [majorR * c0 - s * alpha * majorR * s0, majorR * s0 + s * alpha * majorR * c0, z0 + dz / 3],
      [majorR * c1 + s * alpha * majorR * s1, majorR * s1 - s * alpha * majorR * c1, z1 - dz / 3],
      [majorR * c1, majorR * s1, z1],
    ];
    for (let m = 0; m < 4; m++) {
      const actual = cp[i * 3 + m];
      const exp = expected[m];
      if (Math.hypot(actual[0] - exp[0], actual[1] - exp[1], actual[2] - exp[2]) > tol) {
        return null;
      }
    }
  }

  return { majorR, pitch, turns, left };
}

interface ExtractedFilletedPolyline {
  readonly points: [number, number, number][];
  readonly radii: number[];
  readonly isClosed: boolean;
}

function extractFilletedPolylineCorners(
  path: SweepCurvePath,
): ExtractedFilletedPolyline | null {
  const cp = path.controlPoints;
  const w = path.weights;
  if (path.degree !== 3 || cp.length < 4 || (cp.length - 1) % 3 !== 0 || w.length !== cp.length) {
    return null;
  }
  const hasRational = w.some((wk) => Math.abs(wk - 1) > 1e-6);
  if (!hasRational) return null;
  const spanCount = (cp.length - 1) / 3;
  const isArcSpan = (s: number): boolean => {
    const w1 = w[s * 3 + 1];
    const w2 = w[s * 3 + 2];
    return w1 < 1 - 1e-6 && Math.abs(w1 - w2) < 1e-5;
  };
  const unitVec = (a: readonly number[], b: readonly number[]): [number, number, number] | null => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const l = Math.hypot(dx, dy, dz);
    if (!(l > 1e-9)) return null;
    return [dx / l, dy / l, dz / l];
  };

  interface ArcSpanGeometry {
    readonly alpha: number;
    readonly radius: number;
    readonly center: [number, number, number];
    readonly uIn: [number, number, number];
    readonly uOut: [number, number, number];
  }
  const inspectArcSpan = (s: number): ArcSpanGeometry | null => {
    if (!isArcSpan(s)) return null;
    const w1 = w[s * 3 + 1];
    const wq = (3 * w1 - 1) / 2;
    if (!(wq > 1e-6 && wq < 1 - 1e-7)) return null;
    const q0 = cp[s * 3];
    const p1 = cp[s * 3 + 1];
    const p2 = cp[s * 3 + 2];
    const q2 = cp[s * 3 + 3];
    const denom = 2 * wq;
    const q1x = ((1 + denom) * p1[0] - q0[0]) / denom;
    const q1y = ((1 + denom) * p1[1] - q0[1]) / denom;
    const q1z = ((1 + denom) * p1[2] - q0[2]) / denom;
    const l1 = Math.hypot(q1x - q0[0], q1y - q0[1], q1z - q0[2]);
    const l2 = Math.hypot(q2[0] - q1x, q2[1] - q1y, q2[2] - q1z);
    if (!(l1 > 1e-9 && l2 > 1e-9) || Math.abs(l1 - l2) > 1e-3 * Math.max(l1, l2)) return null;
    const uIn = unitVec(q0, p1);
    const uOut = unitVec(p2, q2);
    if (!uIn || !uOut) return null;
    const cosAlpha = Math.max(-1, Math.min(1, dot3(uIn, uOut)));
    const alpha = Math.acos(cosAlpha);
    const alphaFromWeight = 2 * Math.acos(Math.max(-1, Math.min(1, wq)));
    if (!(alpha > 1e-4 && alpha < Math.PI - 1e-3) || Math.abs(alpha - alphaFromWeight) > 1e-2) {
      return null;
    }
    const sinHalf = Math.sin(alpha / 2);
    if (!(sinHalf > 1e-7)) return null;
    const chord = Math.hypot(q2[0] - q0[0], q2[1] - q0[1], q2[2] - q0[2]);
    const radius = chord / (2 * sinHalf);
    if (!Number.isFinite(radius) || radius <= 0) return null;
    const nx = uOut[0] - cosAlpha * uIn[0];
    const ny = uOut[1] - cosAlpha * uIn[1];
    const nz = uOut[2] - cosAlpha * uIn[2];
    const nLen = Math.hypot(nx, ny, nz);
    if (!(nLen > 1e-9)) return null;
    const center: [number, number, number] = [
      q0[0] + (radius * nx) / nLen,
      q0[1] + (radius * ny) / nLen,
      q0[2] + (radius * nz) / nLen,
    ];
    return { alpha, radius, center, uIn, uOut };
  };

  const isStraightSpan = (s: number): boolean => {
    const w0 = w[s * 3], w1 = w[s * 3 + 1], w2 = w[s * 3 + 2], w3 = w[s * 3 + 3];
    if (Math.abs(w0 - 1) > 1e-5 || Math.abs(w1 - 1) > 1e-5 || Math.abs(w2 - 1) > 1e-5 || Math.abs(w3 - 1) > 1e-5) {
      return false;
    }
    const q0 = cp[s * 3], p1 = cp[s * 3 + 1], p2 = cp[s * 3 + 2], q2 = cp[s * 3 + 3];
    const uLine = unitVec(q0, q2);
    if (!uLine) return false;
    const spanLen = Math.hypot(q2[0] - q0[0], q2[1] - q0[1], q2[2] - q0[2]);
    const tolLine = Math.max(1e-4, spanLen * 1e-4);
    for (const pm of [p1, p2]) {
      const vx = pm[0] - q0[0], vy = pm[1] - q0[1], vz = pm[2] - q0[2];
      const proj = vx * uLine[0] + vy * uLine[1] + vz * uLine[2];
      const perp = Math.hypot(vx - proj * uLine[0], vy - proj * uLine[1], vz - proj * uLine[2]);
      if (perp > tolLine) return false;
    }
    return true;
  };

  const cornerVertices: [number, number, number][] = [];
  const radii: number[] = [];
  let s = 0;
  while (s < spanCount) {
    const firstArc = inspectArcSpan(s);
    if (!firstArc) {
      if (!isStraightSpan(s)) return null;
      s++;
      continue;
    }
    const startSpan = s;
    let prevArc = firstArc;
    while (s + 1 < spanCount && s - startSpan < 1) {
      const nextArc = inspectArcSpan(s + 1);
      if (!nextArc) break;
      if (dot3(prevArc.uOut, nextArc.uIn) < 1 - 1e-5) break;
      if (prevArc.alpha + nextArc.alpha >= Math.PI - 1e-3) break;
      const centerDist = Math.hypot(
        nextArc.center[0] - prevArc.center[0],
        nextArc.center[1] - prevArc.center[1],
        nextArc.center[2] - prevArc.center[2],
      );
      if (centerDist > 1e-3 * Math.max(1, prevArc.radius)) break;
      prevArc = nextArc;
      s++;
    }
    const endSpan = s;
    const tStart = cp[startSpan * 3];
    const tEnd = cp[endSpan * 3 + 3];
    const uIn = firstArc.uIn;
    const uOut = prevArc.uOut;
    if (startSpan > 0 && isStraightSpan(startSpan - 1)) {
      const uPrev = unitVec(cp[(startSpan - 1) * 3], cp[startSpan * 3]);
      if (!uPrev || dot3(uPrev, uIn) < 1 - 1e-10) return null;
    }
    if (endSpan + 1 < spanCount && isStraightSpan(endSpan + 1)) {
      const uNext = unitVec(cp[(endSpan + 1) * 3], cp[(endSpan + 1) * 3 + 3]);
      if (!uNext || dot3(uOut, uNext) < 1 - 1e-10) return null;
    }
    const cosTheta = Math.max(-1, Math.min(1, dot3(uIn, uOut)));
    const theta = Math.acos(cosTheta);
    if (!(theta > 1e-4 && theta < Math.PI - 1e-3)) return null;
    const sumLen = Math.hypot(uIn[0] + uOut[0], uIn[1] + uOut[1], uIn[2] + uOut[2]);
    if (!(sumLen > 1e-6)) return null;
    const chord = Math.hypot(tEnd[0] - tStart[0], tEnd[1] - tStart[1], tEnd[2] - tStart[2]);
    const setback = chord / sumLen;
    const r = setback / Math.tan(theta / 2);
    if (!Number.isFinite(r) || r <= 0) return null;
    radii.push(r);
    cornerVertices.push([
      tStart[0] + setback * uIn[0],
      tStart[1] + setback * uIn[1],
      tStart[2] + setback * uIn[2],
    ]);
    s++;
  }
  if (radii.length === 0 || cornerVertices.length === 0) return null;

  const firstPt = cp[0];
  const lastPt = cp[cp.length - 1];
  const isClosedCurve =
    Math.hypot(lastPt[0] - firstPt[0], lastPt[1] - firstPt[1], lastPt[2] - firstPt[2]) <= 1e-5;
  let points: [number, number, number][];
  if (isClosedCurve && isArcSpan(spanCount - 1)) {
    if (cornerVertices.length < 3) return null;
    const wrapOrigin = cornerVertices[cornerVertices.length - 1];
    points = [wrapOrigin, ...cornerVertices.slice(0, -1), [wrapOrigin[0], wrapOrigin[1], wrapOrigin[2]]];
  } else {
    // Non-wrapping filleted polylines must start and end with straight legs; never degrade pure
    // open circular arcs or arc-terminated curve chains into tangent-extrapolated corner_r paths.
    if (!isStraightSpan(0) || !isStraightSpan(spanCount - 1)) return null;
    points = [
      [firstPt[0], firstPt[1], firstPt[2]],
      ...cornerVertices,
      [lastPt[0], lastPt[1], lastPt[2]],
    ];
  }
  if (points.length < 3) return null;
  return { points, radii, isClosed: isClosedCurve };
}

export function tryDecompileFilletedPolylinePath(
  path: SweepCurvePath,
): { readonly points: [number, number, number][]; readonly cornerR: number } | null {
  const extracted = extractFilletedPolylineCorners(path);
  if (!extracted) return null;
  const inferredR = extracted.radii[0];
  for (let i = 1; i < extracted.radii.length; i++) {
    if (Math.abs(extracted.radii[i] - inferredR) > 1e-5 * Math.max(1, inferredR)) {
      return null;
    }
  }
  if (!filletedPolylineSurvivesRounding(extracted.points, inferredR, extracted.isClosed)) {
    return null;
  }
  return { points: extracted.points, cornerR: inferredR };
}

export function tryDecompileMultiRadiusFilletedPolylinePath(
  path: SweepCurvePath,
): { readonly points: [number, number, number][]; readonly maxR: number } | null {
  const extracted = extractFilletedPolylineCorners(path);
  if (!extracted) return null;
  let maxR = extracted.radii[0];
  for (let i = 1; i < extracted.radii.length; i++) {
    if (extracted.radii[i] > maxR) maxR = extracted.radii[i];
  }
  return { points: extracted.points, maxR };
}

export function tryDetectRoundedPolygonLoop(
  sk: Extract<SketchNode, { profile: 'loop' }>,
  params: Readonly<Record<string, number>>,
): { points: [number, number][]; cornerR: number } | null {
  if (sk.closed === false) return null;
  const segs = sk.segments;
  if (segs.length < 3 || segs.some((s) => s.kind === 'nurbs')) return null;

  interface SegTangentInfo {
    readonly uIn: [number, number];
    readonly uOut: [number, number];
    readonly cornerPt?: [number, number];
    readonly setback: number;
  }

  let inferredR: number | null = null;
  let arcCount = 0;
  const infos: SegTangentInfo[] = new Array(segs.length);

  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const nextSeg = segs[(i + 1) % segs.length];
    const sx = numDim(seg.start[0], params);
    const sy = numDim(seg.start[1], params);
    const ex = numDim(nextSeg.start[0], params);
    const ey = numDim(nextSeg.start[1], params);
    if (seg.kind === 'arc') {
      arcCount++;
      const cx = numDim(seg.center[0], params);
      const cy = numDim(seg.center[1], params);
      const r0x = sx - cx;
      const r0y = sy - cy;
      const r1x = ex - cx;
      const r1y = ey - cy;
      const r = Math.hypot(r0x, r0y);
      const rEnd = Math.hypot(r1x, r1y);
      if (!(r > 1e-6) || Math.abs(r - rEnd) > 1e-6 * Math.max(1, r)) return null;
      if (inferredR === null) inferredR = r;
      else if (Math.abs(r - inferredR) > 1e-6 * Math.max(1, inferredR)) return null;
      const sgn = seg.direction === 'ccw' ? 1 : -1;
      const uIn: [number, number] = [(-sgn * r0y) / r, (sgn * r0x) / r];
      const uOut: [number, number] = [(-sgn * r1y) / r, (sgn * r1x) / r];
      const cosTheta = Math.max(-1, Math.min(1, uIn[0] * uOut[0] + uIn[1] * uOut[1]));
      const theta = Math.acos(cosTheta);
      if (!(theta > 1e-4 && theta < Math.PI - 1e-3)) return null;
      const setback = r * Math.tan(theta / 2);
      infos[i] = {
        uIn,
        uOut,
        cornerPt: [sx + setback * uIn[0], sy + setback * uIn[1]],
        setback,
      };
    } else if (seg.kind === 'line') {
      const dx = ex - sx;
      const dy = ey - sy;
      const len = Math.hypot(dx, dy);
      if (!(len > 1e-6)) return null;
      const u: [number, number] = [dx / len, dy / len];
      infos[i] = { uIn: u, uOut: u, setback: 0 };
    }
  }

  if (inferredR === null || arcCount < 3) return null;

  const points: [number, number][] = [];
  const setbacks: number[] = [];
  for (let i = 0; i < segs.length; i++) {
    const nextIdx = (i + 1) % segs.length;
    const cur = infos[i];
    const nxt = infos[nextIdx];
    const dotTangents = cur.uOut[0] * nxt.uIn[0] + cur.uOut[1] * nxt.uIn[1];
    const crossTangents = cur.uOut[0] * nxt.uIn[1] - cur.uOut[1] * nxt.uIn[0];
    // Require true G1 tangency (<= 1e-8 rad) so slightly rounded manual move/line/arc via-points
    // are not snapped into analytic rect/polygon corner_r primitives that alter downstream chamfer topology.
    if (dotTangents <= 0 || Math.abs(crossTangents) > 1e-8) {
      return null;
    }
    if (cur.cornerPt) {
      points.push(cur.cornerPt);
      setbacks.push(cur.setback);
    } else if (segs[nextIdx].kind === 'line') {
      points.push([numDim(segs[nextIdx].start[0], params), numDim(segs[nextIdx].start[1], params)]);
      setbacks.push(0);
    }
  }

  if (points.length < 3) return null;
  for (let j = 0; j < points.length; j++) {
    const nxt = (j + 1) % points.length;
    const edgeLen = Math.hypot(points[nxt][0] - points[j][0], points[nxt][1] - points[j][1]);
    if (!(edgeLen > 1e-6) || setbacks[j] + setbacks[nxt] > edgeLen + 1e-3 * Math.max(1, edgeLen)) {
      return null;
    }
  }
  return { points, cornerR: inferredR };
}

export function tryDetectFilletedOpenPathLoop(
  sk: Extract<SketchNode, { profile: 'loop' }>,
  params: Readonly<Record<string, number>>,
): { points: [number, number][]; cornerR: number } | null {
  if (sk.closed !== false || !sk.end) return null;
  if (sk.segments.length < 1 || sk.segments.some((s) => s.kind === 'nurbs')) return null;
  const segs = sk.segments as readonly Extract<typeof sk.segments[number], { kind: 'line' | 'arc' }>[];
  if (!isValidOpenFilletedPathStructure(segs)) return null;
  const hasEndStraightLegs = segs[0].kind === 'line' && segs[segs.length - 1].kind === 'line';

  interface OpenSegTangentInfo {
    readonly uIn: [number, number];
    readonly uOut: [number, number];
    readonly cornerPt?: [number, number];
    readonly setback: number;
  }

  let inferredR: number | null = null;
  let arcCount = 0;
  const infos: OpenSegTangentInfo[] = new Array(segs.length);
  const start0: [number, number] = [numDim(segs[0].start[0], params), numDim(segs[0].start[1], params)];
  const lastEndRaw = segs[segs.length - 1].end ?? sk.end;
  const endPtLast: [number, number] = [numDim(lastEndRaw[0], params), numDim(lastEndRaw[1], params)];

  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const endRaw = seg.end ?? (i + 1 < segs.length ? segs[i + 1].start : sk.end);
    const sx = numDim(seg.start[0], params);
    const sy = numDim(seg.start[1], params);
    const ex = numDim(endRaw[0], params);
    const ey = numDim(endRaw[1], params);
    if (i + 1 < segs.length) {
      const nsx = numDim(segs[i + 1].start[0], params);
      const nsy = numDim(segs[i + 1].start[1], params);
      if (Math.hypot(ex - nsx, ey - nsy) > 1e-3) return null;
    }
    if (seg.kind === 'arc') {
      arcCount++;
      const cx = numDim(seg.center[0], params);
      const cy = numDim(seg.center[1], params);
      const r0x = sx - cx;
      const r0y = sy - cy;
      const r1x = ex - cx;
      const r1y = ey - cy;
      const r = Math.hypot(r0x, r0y);
      const rEnd = Math.hypot(r1x, r1y);
      if (!(r > 1e-6) || Math.abs(r - rEnd) > 1e-6 * Math.max(1, r)) return null;
      if (inferredR === null) inferredR = r;
      else if (Math.abs(r - inferredR) > 1e-6 * Math.max(1, inferredR)) return null;
      const sgn = seg.direction === 'ccw' ? 1 : -1;
      const uIn: [number, number] = [(-sgn * r0y) / r, (sgn * r0x) / r];
      const uOut: [number, number] = [(-sgn * r1y) / r, (sgn * r1x) / r];
      const crossTurn = uIn[0] * uOut[1] - uIn[1] * uOut[0];
      if (sgn * crossTurn <= 0) return null;
      const cosTheta = Math.max(-1, Math.min(1, uIn[0] * uOut[0] + uIn[1] * uOut[1]));
      const theta = Math.acos(cosTheta);
      if (!(theta > 1e-4 && theta < Math.PI - 1e-3)) return null;
      if (!hasEndStraightLegs && theta > Math.PI / 2 + 1e-4) return null;
      const setback = r * Math.tan(theta / 2);
      infos[i] = {
        uIn,
        uOut,
        cornerPt: [sx + setback * uIn[0], sy + setback * uIn[1]],
        setback,
      };
    } else if (seg.kind === 'line') {
      const dx = ex - sx;
      const dy = ey - sy;
      const len = Math.hypot(dx, dy);
      if (!(len > 1e-6)) return null;
      const u: [number, number] = [dx / len, dy / len];
      infos[i] = { uIn: u, uOut: u, setback: 0 };
    }
  }

  if (inferredR === null || arcCount < 1) return null;

  const points: [number, number][] = [start0];
  const setbacks: number[] = [0];
  for (let i = 0; i < segs.length; i++) {
    const cur = infos[i];
    if (i + 1 < segs.length) {
      const nxt = infos[i + 1];
      const dotTangents = cur.uOut[0] * nxt.uIn[0] + cur.uOut[1] * nxt.uIn[1];
      if (dotTangents < 1 - 1e-10) return null;
    }
    if (cur.cornerPt) {
      points.push(cur.cornerPt);
      setbacks.push(cur.setback);
    }
  }
  points.push(endPtLast);
  setbacks.push(0);

  if (points.length < 3) return null;
  for (let j = 0; j < points.length - 1; j++) {
    const edgeLen = Math.hypot(points[j + 1][0] - points[j][0], points[j + 1][1] - points[j][1]);
    if (!(edgeLen > 1e-6) || setbacks[j] + setbacks[j + 1] > edgeLen + 1e-3 * Math.max(1, edgeLen)) {
      return null;
    }
  }
  if (!filletedPolylineSurvivesRounding(points.map(([x, y]) => [x, y, 0]), inferredR, false)) {
    return null;
  }
  return { points, cornerR: inferredR };
}

function tryDetectRoundedRectLoop(
  sk: Extract<SketchNode, { profile: 'loop' }>,
  params: Readonly<Record<string, number>>,
): { w: number; h: number; r: number; cx: number; cy: number } | null {
  if (sk.closed === false || sk.segments.length !== 8) return null;
  if (!sk.segments.every((s) => (s.kind === 'line' || s.kind === 'arc') && s.end !== undefined)) return null;
  const arcCount = sk.segments.reduce((cnt, s) => cnt + (s.kind === 'arc' ? 1 : 0), 0);
  if (arcCount !== 4) return null;
  const rp = tryDetectRoundedPolygonLoop(sk, params);
  if (!rp || rp.points.length !== 4) return null;
  const xs = rp.points.map((p) => p[0]);
  const ys = rp.points.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const w = maxX - minX;
  const h = maxY - minY;
  const tol = 1e-7 * Math.max(1, w, h);
  if (!(w > 1e-6 && h > 1e-6) || rp.cornerR <= 0 || rp.cornerR >= Math.min(w, h) / 2 - 1e-4) {
    return null;
  }
  const corners = new Set<string>();
  for (let i = 0; i < 4; i++) {
    const a = rp.points[i];
    const b = rp.points[(i + 1) % 4];
    const isH = Math.abs(a[1] - b[1]) <= tol && Math.abs(a[0] - b[0]) > tol;
    const isV = Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) > tol;
    if (!isH && !isV) return null;
    const onMinX = Math.abs(a[0] - minX) <= tol;
    const onMaxX = Math.abs(a[0] - maxX) <= tol;
    const onMinY = Math.abs(a[1] - minY) <= tol;
    const onMaxY = Math.abs(a[1] - maxY) <= tol;
    if ((!onMinX && !onMaxX) || (!onMinY && !onMaxY)) return null;
    corners.add(`${onMaxX ? 1 : 0}:${onMaxY ? 1 : 0}`);
  }
  if (corners.size !== 4) return null;
  return { w, h, r: rp.cornerR, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
}

export function tryDetectConcentricHoleRadius(
  sk: SketchNode,
  params: Readonly<Record<string, number>>,
): number | null {
  if (!sk.holes || sk.holes.length !== 1 || sk.holes[0].length !== 1) return null;
  const h = sk.holes[0][0];
  if (h.kind !== 'arc') return null;
  const cx = numDim(h.center[0], params);
  const cy = numDim(h.center[1], params);
  if (Math.hypot(cx, cy) > 1e-5) return null;
  const sx = numDim(h.start[0], params);
  const sy = numDim(h.start[1], params);
  const r = Math.hypot(sx - cx, sy - cy);
  return r > 0 ? r : null;
}

export function tryDetectEllipseLoop(
  sk: Extract<SketchNode, { profile: 'loop' }>,
  params: Readonly<Record<string, number>>,
): { rx: number; ry: number; cx: number; cy: number } | null {
  if (sk.segments.length !== 4 || sk.closed === false) return null;
  if (
    !sk.segments.every(
      (s) =>
        s.kind === 'nurbs' &&
        s.degree === 2 &&
        s.controlPoints.length === 3 &&
        s.weights !== undefined &&
        Math.abs(s.weights[1] - Math.SQRT1_2) < 1e-3,
    )
  ) {
    return null;
  }
  const s0 = sk.segments[0] as Extract<typeof sk.segments[number], { kind: 'nurbs' }>;
  const s1 = sk.segments[1] as Extract<typeof sk.segments[number], { kind: 'nurbs' }>;
  const s2 = sk.segments[2] as Extract<typeof sk.segments[number], { kind: 'nurbs' }>;
  const s3 = sk.segments[3] as Extract<typeof sk.segments[number], { kind: 'nurbs' }>;
  const p0 = [numDim(s0.controlPoints[0][0], params), numDim(s0.controlPoints[0][1], params)];
  const p1 = [numDim(s1.controlPoints[0][0], params), numDim(s1.controlPoints[0][1], params)];
  const p2 = [numDim(s2.controlPoints[0][0], params), numDim(s2.controlPoints[0][1], params)];
  const p3 = [numDim(s3.controlPoints[0][0], params), numDim(s3.controlPoints[0][1], params)];
  const cx = (p0[0] + p2[0]) / 2;
  const cy = (p1[1] + p3[1]) / 2;
  const rx = (p0[0] - p2[0]) / 2;
  const ry = (p1[1] - p3[1]) / 2;
  if (!(rx > 1e-6 && ry > 1e-6)) return null;
  if (
    Math.abs(p0[1] - cy) < 1e-4 &&
    Math.abs(p2[1] - cy) < 1e-4 &&
    Math.abs(p1[0] - cx) < 1e-4 &&
    Math.abs(p3[0] - cx) < 1e-4
  ) {
    return { rx, ry, cx, cy };
  }
  return null;
}

export function emitSketchPrimitiveLines(
  sk: SketchNode,
  params: Readonly<Record<string, number>>,
): string[] {
  const outerLines = emitOuterSketchPrimitiveLines(sk, params);
  const regionLines = sk.profile === 'loop' ? emitExtraRegionsLines(sk, params) : [];
  const holeLines = emitSketchHoleLines(sk.holes, params, tryDetectRoundedPolygonLoop);
  return regionLines.length > 0 || holeLines.length > 0 ? [...outerLines, ...regionLines, ...holeLines] : outerLines;
}

function emitOuterSketchPrimitiveLines(
  sk: SketchNode,
  params: Readonly<Record<string, number>>,
): string[] {
  if (sk.profile === 'equation-curve') {
    return [emitEquationCurveLine(sk, params)];
  }
  if (sk.profile === 'curve') {
    return emitCurveSketchLine(sk, params);
  }
  if (sk.profile === 'rectangle') {
    const x0 = numDim(sk.min[0], params);
    const y0 = numDim(sk.min[1], params);
    const x1 = numDim(sk.max[0], params);
    const y1 = numDim(sk.max[1], params);
    const w = Math.abs(x1 - x0);
    const h = Math.abs(y1 - y0);
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const centerArgs = Math.abs(cx) > 1e-6 || Math.abs(cy) > 1e-6 ? ` cx=${fmtNum(cx)} cy=${fmtNum(cy)}` : '';
    return [`  rect w=${fmtNum(w)} h=${fmtNum(h)}${centerArgs}`];
  }
  if (sk.profile === 'circle') {
    const cx = numDim(sk.center[0], params);
    const cy = numDim(sk.center[1], params);
    const r = numDim(sk.radius, params);
    const centerArgs = Math.abs(cx) > 1e-6 || Math.abs(cy) > 1e-6 ? ` cx=${fmtNum(cx)} cy=${fmtNum(cy)}` : '';
    return [`  circle r=${fmtNum(r)}${centerArgs}`];
  }
  if (sk.profile === 'polygon') {
    const pts = sk.points.map(([x, y]) => `[${fmtNum(numDim(x, params))}, ${fmtNum(numDim(y, params))}]`);
    return [`  ${sk.closed === false ? 'path' : 'polygon'} [${pts.join(', ')}]`];
  }
  if (sk.profile === 'loop') {
    if (sk.regions && sk.regions.length > 0) {
      const chainLines = tryEmitMixedCurveChainLines(sk, params);
      if (chainLines) return chainLines;
      if (sk.segments.every((s) => s.kind === 'line')) {
        const pts = sk.segments.map((s) => `[${fmtNum(numDim(s.start[0], params))}, ${fmtNum(numDim(s.start[1], params))}]`);
        return [`  polygon [${pts.join(', ')}]`];
      }
    }
    if (sk.slot) {
      return [formatSlotPrimitiveLine(sk.slot)];
    }
    const rotEllipse = sk.closed !== false ? tryDetectRotatedEllipseLoop(sk.segments, params) : null;
    if (rotEllipse) {
      const centerArgs = Math.abs(rotEllipse.cx) > 1e-6 || Math.abs(rotEllipse.cy) > 1e-6
        ? ` cx=${fmtNum(rotEllipse.cx)} cy=${fmtNum(rotEllipse.cy)}`
        : '';
      const normRot = ((((rotEllipse.rotDeg + 180) % 360) + 360) % 360) - 180;
      const rotArg = Math.abs(normRot) > 1e-5 && Math.abs(Math.abs(normRot) - 180) > 1e-5
        ? ` rot=${fmtNum(normRot)}`
        : '';
      return [`  ellipse rx=${fmtNum(rotEllipse.rx)} ry=${fmtNum(rotEllipse.ry)}${centerArgs}${rotArg}`];
    }
    const roundedRect = tryDetectRoundedRectLoop(sk, params);
    if (roundedRect) {
      const centerArgs = Math.abs(roundedRect.cx) > 1e-6 || Math.abs(roundedRect.cy) > 1e-6
        ? ` cx=${fmtNum(roundedRect.cx)} cy=${fmtNum(roundedRect.cy)}`
        : '';
      return [`  rect w=${fmtNum(roundedRect.w)} h=${fmtNum(roundedRect.h)} r=${fmtNum(roundedRect.r)}${centerArgs}`];
    }
    const filletedPath = tryDetectFilletedOpenPathLoop(sk, params);
    if (filletedPath) {
      const ptsStr = filletedPath.points.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ');
      return [`  path [${ptsStr}] corner_r=${fmtNum(filletedPath.cornerR)}`];
    }
    const roundedPoly = tryDetectRoundedPolygonLoop(sk, params);
    if (roundedPoly) {
      const hasExplicitEnds =
        sk.segments.length === 8 &&
        sk.segments.every((s) => (s.kind === 'line' || s.kind === 'arc') && s.end !== undefined);
      const anyRoundedRect = hasExplicitEnds
        ? tryDetectAnyRoundedRectFromCorners(roundedPoly.points, roundedPoly.cornerR)
        : null;
      if (anyRoundedRect) {
        const centerArgs = Math.abs(anyRoundedRect.cx) > 1e-6 || Math.abs(anyRoundedRect.cy) > 1e-6
          ? ` cx=${fmtNum(anyRoundedRect.cx)} cy=${fmtNum(anyRoundedRect.cy)}`
          : '';
        const normRot = ((((anyRoundedRect.rotDeg + 180) % 360) + 360) % 360) - 180;
        const rotArg = Math.abs(normRot) > 1e-5 && Math.abs(Math.abs(normRot) - 180) > 1e-5
          ? ` rot=${fmtNum(normRot)}`
          : '';
        return [
          `  rect w=${fmtNum(anyRoundedRect.w)} h=${fmtNum(anyRoundedRect.h)} r=${fmtNum(anyRoundedRect.r)}${centerArgs}${rotArg}`,
        ];
      }
      const ptsStr = roundedPoly.points.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ');
      return [`  polygon [${ptsStr}] corner_r=${fmtNum(roundedPoly.cornerR)}`];
    }
    if (
      sk.segments.length >= 1 &&
      sk.segments.every(
        (s) =>
          s.kind === 'nurbs' &&
          s.degree === 3 &&
          s.controlPoints.length === 4 &&
          (!s.weights || s.weights.every((w) => Math.abs(w - 1) <= 1e-5)),
      )
    ) {
      const cubicSegs = sk.segments as Extract<typeof sk.segments[number], { kind: 'nurbs' }>[];
      const closed = sk.closed !== false;
      const waypoints = matchesCatmullRomCubicLoop(cubicSegs, closed, params);
      if (waypoints) {
        const ptsStr = waypoints.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ');
        return [closed ? `  spline [${ptsStr}]` : `  spline [${ptsStr}] closed=false`];
      }
    }
    if (
      sk.closed !== false &&
      sk.segments.length >= 6 &&
      sk.segments.length % 2 === 0 &&
      sk.segments.every(
        (s) =>
          s.kind === 'nurbs' &&
          s.degree === 2 &&
          s.controlPoints.length === 3 &&
          (!s.weights || s.weights.every((w) => Math.abs(w - 1) <= 1e-5)),
      )
    ) {
      const quadSegs = sk.segments as Extract<typeof sk.segments[number], { kind: 'nurbs' }>[];
      const waypoints = tryMatchBiQuadCatmullRomWaypoints(quadSegs, params);
      if (waypoints) {
        return [`  spline [${waypoints.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ')}]`];
      }
    }
    const curveChainLines = tryEmitMixedCurveChainLines(sk, params);
    if (curveChainLines) return curveChainLines;
    const pts: [number, number][] = [];
    const maxPolygonPoints = 1024;
    const arcSegCount = sk.segments.reduce((cnt, s) => cnt + (s.kind === 'arc' ? 1 : 0), 0);
    const extraBudget = Math.max(0, maxPolygonPoints - sk.segments.length);
    const maxStepsPerArc = arcSegCount > 0 ? 1 + Math.floor(extraBudget / arcSegCount) : 1;
    for (let sIdx = 0; sIdx < sk.segments.length; sIdx++) {
      const seg = sk.segments[sIdx];
      const nextSeg = sk.segments[(sIdx + 1) % sk.segments.length];
      const sx = numDim(seg.start[0], params), sy = numDim(seg.start[1], params);
      pts.push([sx, sy]);
      if (seg.kind === 'arc' && maxStepsPerArc > 1) {
        const endPt = seg.end ?? nextSeg.start;
        const ex = numDim(endPt[0], params), ey = numDim(endPt[1], params);
        const cx = numDim(seg.center[0], params), cy = numDim(seg.center[1], params);
        const a0 = Math.atan2(sy - cy, sx - cx);
        let a1 = Math.atan2(ey - cy, ex - cx);
        const r = Math.hypot(sx - cx, sy - cy);
        if (seg.direction === 'ccw' && a1 <= a0) a1 += Math.PI * 2;
        if (seg.direction === 'cw' && a1 >= a0) a1 -= Math.PI * 2;
        const steps = Math.min(maxStepsPerArc, Math.max(2, Math.min(64, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 96)))));
        for (let k = 1; k < steps; k++) {
          const a = a0 + ((a1 - a0) * k) / steps;
          pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
        }
      }
    }
    const cappedPts = pts.length <= maxPolygonPoints
      ? pts
      : Array.from({ length: maxPolygonPoints }, (_, k) => pts[Math.floor((k * pts.length) / maxPolygonPoints)]);
    if (cappedPts.length >= 3) return [`  polygon [${cappedPts.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ')}]`];
  }
  return ['  rect w=10 h=10'];
}
