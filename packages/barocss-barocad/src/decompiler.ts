import {
  bodyKey,
  prefixDoc,
  type Dim,
  type DocPlane,
  type ModelNode,
  type SketchNode,
  type StudioDoc,
  type SweepCurvePath,
} from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';

const SHELL_DIR_NAMES: readonly [string, readonly [number, number, number]][] = [
  ['top', [0, 0, 1]],
  ['bottom', [0, 0, -1]],
  ['front', [1, 0, 0]],
  ['back', [-1, 0, 0]],
  ['left', [0, 1, 0]],
  ['right', [0, -1, 0]],
];

function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.round(n * 1e6) / 1e6;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function numDim(d: Dim | undefined, params: Readonly<Record<string, number>>, fallback = 0): number {
  if (typeof d === 'number') return Number.isFinite(d) ? d : fallback;
  if (d && typeof d === 'object' && 'parameter' in d && typeof d.parameter === 'string') {
    const val = params[d.parameter];
    return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
  }
  return fallback;
}

function fmtVec3(v: readonly [number, number, number]): string {
  return `[${fmtNum(v[0])}, ${fmtNum(v[1])}, ${fmtNum(v[2])}]`;
}

function isZeroVec3(v: readonly [number, number, number]): boolean {
  return Math.abs(v[0]) < 1e-6 && Math.abs(v[1]) < 1e-6 && Math.abs(v[2]) < 1e-6;
}

function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function rotateVec3(v: readonly [number, number, number], axis: 'x' | 'y' | 'z', angleDeg: number): [number, number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const [x, y, z] = v;
  if (axis === 'x') return [x, y * c - z * s, y * s + z * c];
  if (axis === 'y') return [x * c + z * s, y, -x * s + z * c];
  return [x * c - y * s, x * s + y * c, z];
}

function sanitizeId(raw: string | undefined, used: Set<string>, fallback: string): string {
  let base = (raw ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!base) base = fallback;
  if (/^[0-9]/.test(base)) base = `b_${base}`;
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let k = 2;
  while (used.has(`${base}_${k}`)) k++;
  const unique = `${base}_${k}`;
  used.add(unique);
  return unique;
}

function cross3(a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function vec3Near(a: readonly [number, number, number], b: readonly [number, number, number], eps = 1e-5): boolean {
  return Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps && Math.abs(a[2] - b[2]) <= eps;
}

function tryDecompileOpenPlanarSplinePath(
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
    // Check whether control points lie on an arbitrarily tilted 2D plane in 3D:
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
      // Purely collinear 3D line is already exact as 3D `path`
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

  // Verify centripetal knot vector [0,0,0,0, u_1,u_1,u_1, ..., 1,1,1,1]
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

function tryDecompileFilletedPolylinePath(
  path: SweepCurvePath,
): { readonly points: [number, number, number][]; readonly cornerR: number } | null {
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

  const cornerVertices: [number, number, number][] = [];
  let inferredR: number | null = null;
  let s = 0;
  while (s < spanCount) {
    const firstArc = inspectArcSpan(s);
    if (!firstArc) {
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
    const cosTheta = Math.max(-1, Math.min(1, dot3(uIn, uOut)));
    const theta = Math.acos(cosTheta);
    if (!(theta > 1e-4 && theta < Math.PI - 1e-3)) return null;
    const sumLen = Math.hypot(uIn[0] + uOut[0], uIn[1] + uOut[1], uIn[2] + uOut[2]);
    if (!(sumLen > 1e-6)) return null;
    const chord = Math.hypot(tEnd[0] - tStart[0], tEnd[1] - tStart[1], tEnd[2] - tStart[2]);
    const setback = chord / sumLen;
    const r = setback / Math.tan(theta / 2);
    if (!Number.isFinite(r) || r <= 0) return null;
    if (inferredR === null) inferredR = r;
    else if (Math.abs(r - inferredR) > 1e-2 * Math.max(1, inferredR)) return null;
    cornerVertices.push([
      tStart[0] + setback * uIn[0],
      tStart[1] + setback * uIn[1],
      tStart[2] + setback * uIn[2],
    ]);
    s++;
  }
  if (inferredR === null || cornerVertices.length === 0) return null;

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
    points = [
      [firstPt[0], firstPt[1], firstPt[2]],
      ...cornerVertices,
      [lastPt[0], lastPt[1], lastPt[2]],
    ];
  }
  if (points.length < 3) return null;
  return { points, cornerR: inferredR };
}

function detectPlaneSpec(plane: DocPlane | undefined): { planeName: 'xy' | 'xz' | 'yz'; rot: [number, number, number]; isCanonical: boolean } {
  if (!plane) return { planeName: 'xy', rot: [0, 0, 0], isCanonical: true };
  const n = plane.normal;
  const x = plane.xAxis;
  if (vec3Near(n, [0, 0, 1]) && vec3Near(x, [1, 0, 0])) return { planeName: 'xy', rot: [0, 0, 0], isCanonical: true };
  if (vec3Near(n, [0, -1, 0]) && vec3Near(x, [1, 0, 0])) return { planeName: 'xz', rot: [0, 0, 0], isCanonical: true };
  if (vec3Near(n, [1, 0, 0]) && vec3Near(x, [0, 1, 0])) return { planeName: 'yz', rot: [0, 0, 0], isCanonical: true };

  // Decompose orthonormal frame [xAxis, yAxis, normal] = Rz(rz) * Ry(ry) * Rx(rx) into Euler XYZ degrees.
  const y = cross3(n, x);
  const sinY = Math.max(-1, Math.min(1, -x[2]));
  const ry = Math.asin(sinY);
  let rx: number;
  let rz: number;
  if (Math.abs(Math.cos(ry)) > 1e-6) {
    rx = Math.atan2(y[2], n[2]);
    rz = Math.atan2(x[1], x[0]);
  } else {
    rz = 0;
    rx = Math.atan2(-n[1], y[1]);
  }
  const toDeg = 180 / Math.PI;
  return {
    planeName: 'xy',
    rot: [rx * toDeg, ry * toDeg, rz * toDeg],
    isCanonical: false,
  };
}

function isAxisAlignedNormal(plane: DocPlane | undefined): boolean {
  if (!plane) return true;
  const [nx, ny, nz] = plane.normal;
  return (
    (Math.abs(Math.abs(nx) - 1) <= 1e-5 && Math.abs(ny) <= 1e-5 && Math.abs(nz) <= 1e-5) ||
    (Math.abs(Math.abs(ny) - 1) <= 1e-5 && Math.abs(nx) <= 1e-5 && Math.abs(nz) <= 1e-5) ||
    (Math.abs(Math.abs(nz) - 1) <= 1e-5 && Math.abs(nx) <= 1e-5 && Math.abs(ny) <= 1e-5)
  );
}

function detectRevolveAxis(plane: DocPlane | undefined): 'x' | 'y' | 'z' {
  if (!plane) return 'z';
  const [nx, ny, nz] = plane.normal;
  const [xx, xy] = plane.xAxis;
  if (Math.abs(ny + 1) < 1e-4 && Math.abs(nx) < 1e-4 && Math.abs(nz) < 1e-4) return 'z';
  if (Math.abs(nz - 1) < 1e-4 && Math.abs(xx) < 1e-4 && Math.abs(xy + 1) < 1e-4) return 'x';
  return 'y';
}

function tryDetectRoundedPolygonLoop(
  sk: Extract<SketchNode, { profile: 'loop' }>,
  params: Readonly<Record<string, number>>,
): { points: [number, number][]; cornerR: number } | null {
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
      if (!(r > 1e-6) || Math.abs(r - rEnd) > 1e-3 * Math.max(1, r)) return null;
      if (inferredR === null) inferredR = r;
      else if (Math.abs(r - inferredR) > 1e-3 * Math.max(1, inferredR)) return null;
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

  // Verify G1 tangency across every segment junction (except collinear-only line->line where both share direction)
  const points: [number, number][] = [];
  const setbacks: number[] = [];
  for (let i = 0; i < segs.length; i++) {
    const nextIdx = (i + 1) % segs.length;
    const cur = infos[i];
    const nxt = infos[nextIdx];
    const dotTangents = cur.uOut[0] * nxt.uIn[0] + cur.uOut[1] * nxt.uIn[1];
    if (segs[i].kind === 'arc' || segs[nextIdx].kind === 'arc') {
      // Every arc-line and arc-arc junction in a rounded polygon is G1 tangent
      if (dotTangents < 1 - 1e-4) return null;
    } else if (dotTangents < 1 - 1e-4) {
      // Sharp unfilleted line->line corner: not a uniform `polygon ... corner_r` loop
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

function tryDetectDomeLoop(
  sk: SketchNode,
  params: Readonly<Record<string, number>>,
): { r: number; wall?: number } | null {
  if (sk.profile !== 'loop' || sk.holes?.length || sk.regions?.length) return null;
  const plane = sk.plane;
  if (detectRevolveAxis(plane) !== 'z') return null;
  if (plane && !isZeroVec3(plane.origin)) return null;
  const segs = sk.segments;
  if (segs.length === 3) {
    const [s0, s1, s2] = segs;
    if (s0.kind !== 'line' || s1.kind !== 'arc' || s2.kind !== 'line' || s1.direction !== 'ccw') return null;
    const p0: [number, number] = [numDim(s0.start[0], params), numDim(s0.start[1], params)];
    const p1: [number, number] = [numDim(s1.start[0], params), numDim(s1.start[1], params)];
    const p2: [number, number] = [numDim(s2.start[0], params), numDim(s2.start[1], params)];
    const c1: [number, number] = [numDim(s1.center[0], params), numDim(s1.center[1], params)];
    const r = p1[0];
    if (
      r > 0 &&
      Math.hypot(p0[0], p0[1]) < 1e-5 &&
      Math.abs(p1[1]) < 1e-5 &&
      Math.abs(p2[0]) < 1e-5 &&
      Math.abs(p2[1] - r) < 1e-5 &&
      Math.hypot(c1[0], c1[1]) < 1e-5
    ) {
      return { r };
    }
  } else if (segs.length === 4) {
    const [s0, s1, s2, s3] = segs;
    if (
      s0.kind !== 'line' ||
      s1.kind !== 'arc' ||
      s2.kind !== 'line' ||
      s3.kind !== 'arc' ||
      s1.direction !== 'ccw' ||
      s3.direction !== 'cw'
    ) {
      return null;
    }
    const p0: [number, number] = [numDim(s0.start[0], params), numDim(s0.start[1], params)];
    const p1: [number, number] = [numDim(s1.start[0], params), numDim(s1.start[1], params)];
    const p2: [number, number] = [numDim(s2.start[0], params), numDim(s2.start[1], params)];
    const p3: [number, number] = [numDim(s3.start[0], params), numDim(s3.start[1], params)];
    const c1: [number, number] = [numDim(s1.center[0], params), numDim(s1.center[1], params)];
    const c3: [number, number] = [numDim(s3.center[0], params), numDim(s3.center[1], params)];
    const ri = p0[0];
    const r = p1[0];
    const wall = r - ri;
    if (
      r > ri &&
      ri > 0.2 - 1e-5 &&
      wall > 0 &&
      Math.abs(p0[1]) < 1e-5 &&
      Math.abs(p1[1]) < 1e-5 &&
      Math.abs(p2[0]) < 1e-5 &&
      Math.abs(p2[1] - r) < 1e-5 &&
      Math.abs(p3[0]) < 1e-5 &&
      Math.abs(p3[1] - ri) < 1e-5 &&
      Math.hypot(c1[0], c1[1]) < 1e-5 &&
      Math.hypot(c3[0], c3[1]) < 1e-5
    ) {
      return { r, wall };
    }
  }
  return null;
}

function tryDetectConcentricHoleRadius(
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

function composeEulerWithAxisRot(
  prevRotDeg: readonly [number, number, number],
  axis: 'x' | 'y' | 'z',
  angleDeg: number,
): [number, number, number] {
  if (axis === 'z') {
    return [prevRotDeg[0], prevRotDeg[1], prevRotDeg[2] + angleDeg];
  }
  if (axis === 'y' && Math.abs(prevRotDeg[2]) < 1e-6) {
    return [prevRotDeg[0], prevRotDeg[1] + angleDeg, prevRotDeg[2]];
  }
  if (axis === 'x' && Math.abs(prevRotDeg[1]) < 1e-6 && Math.abs(prevRotDeg[2]) < 1e-6) {
    return [prevRotDeg[0] + angleDeg, prevRotDeg[1], prevRotDeg[2]];
  }
  const applyPrev = (v: [number, number, number]): [number, number, number] => {
    let out = v;
    if (Math.abs(prevRotDeg[0]) > 1e-6) out = rotateVec3(out, 'x', prevRotDeg[0]);
    if (Math.abs(prevRotDeg[1]) > 1e-6) out = rotateVec3(out, 'y', prevRotDeg[1]);
    if (Math.abs(prevRotDeg[2]) > 1e-6) out = rotateVec3(out, 'z', prevRotDeg[2]);
    return out;
  };
  const c0 = rotateVec3(applyPrev([1, 0, 0]), axis, angleDeg);
  const c1 = rotateVec3(applyPrev([0, 1, 0]), axis, angleDeg);
  const c2 = rotateVec3(applyPrev([0, 0, 1]), axis, angleDeg);
  const sinY = Math.max(-1, Math.min(1, -c0[2]));
  const ry = Math.asin(sinY);
  let rx: number;
  let rz: number;
  if (Math.abs(Math.cos(ry)) > 1e-6) {
    rx = Math.atan2(c1[2], c2[2]);
    rz = Math.atan2(c0[1], c0[0]);
  } else {
    rz = 0;
    rx = sinY > 0 ? Math.atan2(c1[0], c1[1]) : Math.atan2(-c1[0], c1[1]);
  }
  const toDeg = 180 / Math.PI;
  const clean = (d: number) => (Math.abs(d) < 1e-9 ? 0 : d);
  return [clean(rx * toDeg), clean(ry * toDeg), clean(rz * toDeg)];
}

function tryDetectGearLoop(
  sk: SketchNode,
  params: Readonly<Record<string, number>>,
): { teeth: number; mod: number; bore: number; pressureAngleDeg: number; phaseDeg: number } | null {
  if (sk.profile !== 'loop' || sk.regions?.length) return null;
  if (sk.holes && sk.holes.length > 1) return null;
  let bore = 0;
  if (sk.holes && sk.holes.length === 1) {
    const boreR = tryDetectConcentricHoleRadius(sk, params);
    if (boreR === null) return null;
    bore = boreR * 2;
  }

  const segs = sk.segments;
  if (segs.length < 24) return null;
  let arcCount = 0;
  for (const s of segs) {
    if (s.kind === 'nurbs') return null;
    if (s.kind === 'arc') {
      if (s.direction !== 'ccw') return null;
      const cx = numDim(s.center[0], params);
      const cy = numDim(s.center[1], params);
      if (Math.hypot(cx, cy) > 1e-5) return null;
      arcCount++;
    }
  }
  if (arcCount < 12 || arcCount % 2 !== 0) return null;
  const teeth = arcCount / 2;
  if (teeth < 6 || teeth > 200) return null;
  const stride = teeth <= 170 ? 6 : 4;
  if (segs.length !== teeth * stride) return null;
  const tipOffset = stride === 6 ? 2 : 1;
  const rootOffset = stride === 6 ? 5 : 3;

  const firstTip = segs[tipOffset];
  const firstRoot = segs[rootOffset];
  if (firstTip.kind !== 'arc' || firstRoot.kind !== 'arc') return null;
  const outerR = Math.hypot(numDim(firstTip.start[0], params), numDim(firstTip.start[1], params));
  const rootR = Math.hypot(numDim(firstRoot.start[0], params), numDim(firstRoot.start[1], params));
  if (!(outerR > rootR && rootR > 0)) return null;

  const modFromOuter = outerR / (teeth / 2 + 1);
  const modFromSpan = (outerR - rootR) / 2.25;
  if (modFromOuter < 0.05 - 1e-6) return null;
  if (Math.abs(modFromOuter - modFromSpan) > 1e-4 * Math.max(1, modFromOuter)) return null;
  const mod = modFromOuter;
  const radTol = 1e-4 * Math.max(1, outerR);

  for (let k = 0; k < teeth; k++) {
    const base = k * stride;
    for (let j = 0; j < stride; j++) {
      const seg = segs[base + j];
      if (j === tipOffset) {
        if (seg.kind !== 'arc') return null;
        const r = Math.hypot(numDim(seg.start[0], params), numDim(seg.start[1], params));
        if (Math.abs(r - outerR) > radTol) return null;
      } else if (j === rootOffset) {
        if (seg.kind !== 'arc') return null;
        const r = Math.hypot(numDim(seg.start[0], params), numDim(seg.start[1], params));
        if (Math.abs(r - rootR) > radTol) return null;
      } else if (seg.kind !== 'line') {
        return null;
      }
    }
  }

  const firstTipEnd = segs[(tipOffset + 1) % segs.length];
  const tipMidX = numDim(firstTip.start[0], params) + numDim(firstTipEnd.start[0], params);
  const tipMidY = numDim(firstTip.start[1], params) + numDim(firstTipEnd.start[1], params);
  if (Math.hypot(tipMidX, tipMidY) <= 1e-6) return null;
  const theta0 = Math.atan2(tipMidY, tipMidX);

  const pitchR = (teeth * mod) / 2;
  const dTheta = (2 * Math.PI) / teeth;

  // Verify uniform angular periodicity across all teeth so arbitrary loops cannot false-positive.
  for (let k = 1; k < teeth; k++) {
    const tSeg = segs[k * stride + tipOffset];
    const tNext = segs[(k * stride + tipOffset + 1) % segs.length];
    const mx = numDim(tSeg.start[0], params) + numDim(tNext.start[0], params);
    const my = numDim(tSeg.start[1], params) + numDim(tNext.start[1], params);
    if (Math.hypot(mx, my) <= 1e-6) return null;
    const angK = Math.atan2(my, mx);
    const expectedK = theta0 + k * dTheta;
    const angDiff = Math.atan2(Math.sin(angK - expectedK), Math.cos(angK - expectedK));
    if (Math.abs(angDiff) > 1e-3) return null;
  }

  const cos0 = Math.cos(theta0);
  const sin0 = Math.sin(theta0);
  const actualTooth0: [number, number][] = [];
  for (let j = 0; j < stride; j++) {
    const px = numDim(segs[j].start[0], params);
    const py = numDim(segs[j].start[1], params);
    actualTooth0.push([px * cos0 + py * sin0, -px * sin0 + py * cos0]);
  }

  const psiPitch = Math.PI / (2 * teeth);
  const inv = (phi: number): number => Math.tan(phi) - phi;
  const clampVal = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

  const tooth0ResidualSq = (alphaDeg: number): number => {
    const alpha = (alphaDeg * Math.PI) / 180;
    const baseR = pitchR * Math.cos(alpha);
    const invAlpha = inv(alpha);
    const psiAt = (r: number): number => {
      const rc = Math.max(baseR, r);
      const phi = Math.acos(clampVal(baseR / rc, -1, 1));
      return psiPitch + invAlpha - inv(phi);
    };
    const midR = 0.5 * (Math.max(rootR, baseR) + outerR);
    const psiRoot = clampVal(psiAt(Math.max(rootR, baseR)), 0.18 * dTheta, 0.38 * dTheta);
    const psiMid = clampVal(psiAt(midR), 0.1 * dTheta, psiRoot - 0.02 * dTheta);
    const psiTip = clampVal(psiAt(outerR), 0.04 * dTheta, psiMid - 0.02 * dTheta);
    const cand: [number, number][] = stride === 6
      ? [
          [rootR * Math.cos(-psiRoot), rootR * Math.sin(-psiRoot)],
          [midR * Math.cos(-psiMid), midR * Math.sin(-psiMid)],
          [outerR * Math.cos(-psiTip), outerR * Math.sin(-psiTip)],
          [outerR * Math.cos(psiTip), outerR * Math.sin(psiTip)],
          [midR * Math.cos(psiMid), midR * Math.sin(psiMid)],
          [rootR * Math.cos(psiRoot), rootR * Math.sin(psiRoot)],
        ]
      : [
          [rootR * Math.cos(-psiRoot), rootR * Math.sin(-psiRoot)],
          [outerR * Math.cos(-psiTip), outerR * Math.sin(-psiTip)],
          [outerR * Math.cos(psiTip), outerR * Math.sin(psiTip)],
          [rootR * Math.cos(psiRoot), rootR * Math.sin(psiRoot)],
        ];
    let errSq = 0;
    for (let j = 0; j < stride; j++) {
      const dx = cand[j][0] - actualTooth0[j][0];
      const dy = cand[j][1] - actualTooth0[j][1];
      errSq += dx * dx + dy * dy;
    }
    return errSq;
  };

  let pressureAngleDeg = 20;
  if (Math.sqrt(tooth0ResidualSq(20)) > 1e-5 * Math.max(1, outerR)) {
    let bestGridAlpha = 20;
    let bestGridErr = Infinity;
    for (let s = 0; s <= 120; s++) {
      const a = 5 + s * 0.25;
      const e = tooth0ResidualSq(a);
      if (e < bestGridErr) {
        bestGridErr = e;
        bestGridAlpha = a;
      }
    }
    let lo = Math.max(5, bestGridAlpha - 0.5);
    let hi = Math.min(35, bestGridAlpha + 0.5);
    const gr = (Math.sqrt(5) - 1) / 2;
    let c = hi - gr * (hi - lo);
    let d = lo + gr * (hi - lo);
    let fc = tooth0ResidualSq(c);
    let fd = tooth0ResidualSq(d);
    for (let iter = 0; iter < 50; iter++) {
      if (fc < fd) {
        hi = d;
        d = c;
        fd = fc;
        c = hi - gr * (hi - lo);
        fc = tooth0ResidualSq(c);
      } else {
        lo = c;
        c = d;
        fc = fd;
        d = lo + gr * (hi - lo);
        fd = tooth0ResidualSq(d);
      }
    }
    const fitAlpha = (lo + hi) / 2;
    if (Math.sqrt(tooth0ResidualSq(fitAlpha)) > 1e-3 * Math.max(1, outerR)) {
      return null;
    }
    pressureAngleDeg = fitAlpha;
  }

  const rawPhaseDeg = (theta0 * 180) / Math.PI;
  const pitchDeg = 360 / teeth;
  const halfPitch = pitchDeg / 2;
  let phaseDeg = ((rawPhaseDeg % pitchDeg) + pitchDeg) % pitchDeg;
  if (phaseDeg > halfPitch + 1e-9) phaseDeg -= pitchDeg;
  if (Math.abs(phaseDeg - halfPitch) <= 1e-9) phaseDeg = halfPitch;
  if (Math.abs(phaseDeg) <= 1e-9) phaseDeg = 0;

  return { teeth, mod, bore, pressureAngleDeg, phaseDeg };
}

function tryDetectInternalGearSketch(
  sk: SketchNode,
  params: Readonly<Record<string, number>>,
): { teeth: number; mod: number; rim: number; pressureAngleDeg: number; phaseDeg: number } | null {
  if (sk.profile !== 'circle' || sk.regions?.length || !sk.holes || sk.holes.length !== 1) {
    return null;
  }
  const cxOuter = numDim(sk.center[0], params);
  const cyOuter = numDim(sk.center[1], params);
  if (Math.hypot(cxOuter, cyOuter) > 1e-5) return null;
  const outerHousingR = numDim(sk.radius, params);
  if (!(outerHousingR > 0)) return null;

  const segs = sk.holes[0];
  if (segs.length < 48) return null;
  let arcCount = 0;
  for (const s of segs) {
    if (s.kind === 'nurbs') return null;
    if (s.kind === 'arc') {
      if (s.direction !== 'ccw') return null;
      const cx = numDim(s.center[0], params);
      const cy = numDim(s.center[1], params);
      if (Math.hypot(cx, cy) > 1e-5) return null;
      arcCount++;
    }
  }
  if (arcCount < 24 || arcCount % 2 !== 0) return null;
  const teeth = arcCount / 2;
  if (teeth < 12 || teeth > 200) return null;
  const stride = teeth <= 170 ? 6 : 4;
  if (segs.length !== teeth * stride) return null;
  const tipOffset = stride === 6 ? 2 : 1;
  const rootOffset = stride === 6 ? 5 : 3;

  const firstTip = segs[tipOffset];
  const firstRoot = segs[rootOffset];
  if (firstTip.kind !== 'arc' || firstRoot.kind !== 'arc') return null;
  const tipInR = Math.hypot(numDim(firstTip.start[0], params), numDim(firstTip.start[1], params));
  const rootOutR = Math.hypot(numDim(firstRoot.start[0], params), numDim(firstRoot.start[1], params));
  if (!(outerHousingR > rootOutR && rootOutR > tipInR && tipInR > 0)) return null;

  const modFromTip = tipInR / (teeth / 2 - 1);
  const modFromSpan = (rootOutR - tipInR) / 2.25;
  if (modFromTip < 0.05 - 1e-6) return null;
  if (Math.abs(modFromTip - modFromSpan) > 1e-4 * Math.max(1, modFromTip)) return null;
  const mod = modFromTip;
  const rim = outerHousingR - rootOutR;
  if (rim < Math.min(0.8, 0.8 * mod) - 1e-4) return null;
  const radTol = 1e-4 * Math.max(1, rootOutR);

  for (let k = 0; k < teeth; k++) {
    const base = k * stride;
    for (let j = 0; j < stride; j++) {
      const seg = segs[base + j];
      if (j === tipOffset) {
        if (seg.kind !== 'arc') return null;
        const r = Math.hypot(numDim(seg.start[0], params), numDim(seg.start[1], params));
        if (Math.abs(r - tipInR) > radTol) return null;
      } else if (j === rootOffset) {
        if (seg.kind !== 'arc') return null;
        const r = Math.hypot(numDim(seg.start[0], params), numDim(seg.start[1], params));
        if (Math.abs(r - rootOutR) > radTol) return null;
      } else if (seg.kind !== 'line') {
        return null;
      }
    }
  }

  const firstTipEnd = segs[(tipOffset + 1) % segs.length];
  const tipMidX = numDim(firstTip.start[0], params) + numDim(firstTipEnd.start[0], params);
  const tipMidY = numDim(firstTip.start[1], params) + numDim(firstTipEnd.start[1], params);
  if (Math.hypot(tipMidX, tipMidY) <= 1e-6) return null;
  const theta0 = Math.atan2(tipMidY, tipMidX);

  const pitchR = (teeth * mod) / 2;
  const dTheta = (2 * Math.PI) / teeth;
  for (let k = 1; k < teeth; k++) {
    const tSeg = segs[k * stride + tipOffset];
    const tNext = segs[(k * stride + tipOffset + 1) % segs.length];
    const mx = numDim(tSeg.start[0], params) + numDim(tNext.start[0], params);
    const my = numDim(tSeg.start[1], params) + numDim(tNext.start[1], params);
    if (Math.hypot(mx, my) <= 1e-6) return null;
    const angK = Math.atan2(my, mx);
    const expectedK = theta0 + k * dTheta;
    const angDiff = Math.atan2(Math.sin(angK - expectedK), Math.cos(angK - expectedK));
    if (Math.abs(angDiff) > 1e-3) return null;
  }

  const cos0 = Math.cos(theta0);
  const sin0 = Math.sin(theta0);
  const actualTooth0: [number, number][] = [];
  for (let j = 0; j < stride; j++) {
    const px = numDim(segs[j].start[0], params);
    const py = numDim(segs[j].start[1], params);
    actualTooth0.push([px * cos0 + py * sin0, -px * sin0 + py * cos0]);
  }

  const psiPitch = (0.48 * Math.PI) / teeth;
  const inv = (phi: number): number => Math.tan(phi) - phi;
  const clampVal = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

  const tooth0ResidualSq = (alphaDeg: number): number => {
    const alpha = (alphaDeg * Math.PI) / 180;
    const baseR = pitchR * Math.cos(alpha);
    const invAlpha = inv(alpha);
    const psiAt = (r: number): number => {
      const rc = Math.max(baseR, r);
      const phi = Math.acos(clampVal(baseR / rc, -1, 1));
      return psiPitch - invAlpha + inv(phi);
    };
    const midR = 0.5 * (Math.max(tipInR, baseR) + rootOutR);
    const psiRootOut = clampVal(psiAt(rootOutR), 0.16 * dTheta, 0.46 * dTheta);
    const psiMid = clampVal(psiAt(midR), 0.08 * dTheta, psiRootOut - 0.015 * dTheta);
    const psiTipIn = clampVal(psiAt(tipInR), 0.03 * dTheta, psiMid - 0.015 * dTheta);
    const cand: [number, number][] = stride === 6
      ? [
          [rootOutR * Math.cos(-psiRootOut), rootOutR * Math.sin(-psiRootOut)],
          [midR * Math.cos(-psiMid), midR * Math.sin(-psiMid)],
          [tipInR * Math.cos(-psiTipIn), tipInR * Math.sin(-psiTipIn)],
          [tipInR * Math.cos(psiTipIn), tipInR * Math.sin(psiTipIn)],
          [midR * Math.cos(psiMid), midR * Math.sin(psiMid)],
          [rootOutR * Math.cos(psiRootOut), rootOutR * Math.sin(psiRootOut)],
        ]
      : [
          [rootOutR * Math.cos(-psiRootOut), rootOutR * Math.sin(-psiRootOut)],
          [tipInR * Math.cos(-psiTipIn), tipInR * Math.sin(-psiTipIn)],
          [tipInR * Math.cos(psiTipIn), tipInR * Math.sin(psiTipIn)],
          [rootOutR * Math.cos(psiRootOut), rootOutR * Math.sin(psiRootOut)],
        ];
    let errSq = 0;
    for (let j = 0; j < stride; j++) {
      const dx = cand[j][0] - actualTooth0[j][0];
      const dy = cand[j][1] - actualTooth0[j][1];
      errSq += dx * dx + dy * dy;
    }
    return errSq;
  };

  let pressureAngleDeg = 20;
  if (Math.sqrt(tooth0ResidualSq(20)) > 1e-5 * Math.max(1, rootOutR)) {
    let bestGridAlpha = 20;
    let bestGridErr = Infinity;
    for (let s = 0; s <= 120; s++) {
      const a = 5 + s * 0.25;
      const e = tooth0ResidualSq(a);
      if (e < bestGridErr) {
        bestGridErr = e;
        bestGridAlpha = a;
      }
    }
    let lo = Math.max(5, bestGridAlpha - 0.5);
    let hi = Math.min(35, bestGridAlpha + 0.5);
    const gr = (Math.sqrt(5) - 1) / 2;
    let c = hi - gr * (hi - lo);
    let d = lo + gr * (hi - lo);
    let fc = tooth0ResidualSq(c);
    let fd = tooth0ResidualSq(d);
    for (let iter = 0; iter < 50; iter++) {
      if (fc < fd) {
        hi = d;
        d = c;
        fd = fc;
        c = hi - gr * (hi - lo);
        fc = tooth0ResidualSq(c);
      } else {
        lo = c;
        c = d;
        fc = fd;
        d = lo + gr * (hi - lo);
        fd = tooth0ResidualSq(d);
      }
    }
    const fitAlpha = (lo + hi) / 2;
    if (Math.sqrt(tooth0ResidualSq(fitAlpha)) > 1e-3 * Math.max(1, rootOutR)) {
      return null;
    }
    pressureAngleDeg = fitAlpha;
  }

  const rawPhaseDeg = (theta0 * 180) / Math.PI;
  const pitchDeg = 360 / teeth;
  const halfPitch = pitchDeg / 2;
  let phaseDeg = ((rawPhaseDeg % pitchDeg) + pitchDeg) % pitchDeg;
  if (phaseDeg > halfPitch + 1e-9) phaseDeg -= pitchDeg;
  if (Math.abs(phaseDeg - halfPitch) <= 1e-9) phaseDeg = halfPitch;
  if (Math.abs(phaseDeg) <= 1e-9) phaseDeg = 0;

  return { teeth, mod, rim, pressureAngleDeg, phaseDeg };
}

function buildReferenceRackPoints(
  teeth: number,
  mod: number,
  baseH: number,
  pressureAngleDeg: number,
  phaseMm: number,
): [number, number][] {
  const p = Math.PI * mod;
  const L = teeth * p;
  const xMin = -L / 2;
  const xMax = L / 2;
  const alpha = (pressureAngleDeg * Math.PI) / 180;
  const tanA = Math.tan(alpha);
  const halfPitch = 0.24 * p;
  const yTip = mod;
  const halfTip = Math.max(0.01 * p, halfPitch - mod * tanA);
  const yValley = Math.max(-1.25 * mod, -(0.47 * p - halfPitch) / tanA);
  const halfRoot = halfPitch - yValley * tanA;
  const yFloor = -1.25 * mod - baseH;
  const tooth0Origin = xMin + 0.5 * p + phaseMm;

  const yAt = (x: number): number => {
    let u = (((x - tooth0Origin) % p) + p) % p;
    if (u > p / 2) u -= p;
    const au = Math.abs(u);
    if (au <= halfTip) return yTip;
    if (au >= halfRoot) return yValley;
    const t = (au - halfTip) / (halfRoot - halfTip);
    return yTip + t * (yValley - yTip);
  };

  const kStart = Math.floor((xMin - tooth0Origin) / p) - 1;
  const kEnd = Math.ceil((xMax - tooth0Origin) / p) + 1;
  const breaks: [number, number][] = [];
  for (let k = kStart; k <= kEnd; k++) {
    const xc = tooth0Origin + k * p;
    breaks.push(
      [xc - halfRoot, yValley],
      [xc - halfTip, yTip],
      [xc + halfTip, yTip],
      [xc + halfRoot, yValley],
    );
  }
  breaks.sort((a, b) => a[0] - b[0]);
  const upper: [number, number][] = [[xMin, yAt(xMin)]];
  for (const [bx, by] of breaks) {
    if (bx <= xMin + 1e-6 || bx >= xMax - 1e-6) continue;
    if (bx - upper[upper.length - 1][0] <= 1e-6) continue;
    upper.push([bx, by]);
  }
  upper.push([xMax, yAt(xMax)]);

  const pts: [number, number][] = [[xMin, yFloor], [xMax, yFloor]];
  for (let i = upper.length - 1; i >= 0; i--) {
    pts.push(upper[i]);
  }
  return pts;
}

function tryDetectRackPolygon(
  sk: SketchNode,
  params: Readonly<Record<string, number>>,
): { teeth: number; mod: number; baseH: number; pressureAngleDeg: number; phaseMm: number } | null {
  if (sk.profile !== 'polygon' || sk.closed === false || sk.holes?.length || sk.regions?.length) {
    return null;
  }
  if (sk.points.length < 18) return null;
  const pts: [number, number][] = sk.points.map(([x, y]) => [numDim(x, params), numDim(y, params)]);
  const xMin = pts[0][0];
  const yFloor = pts[0][1];
  const xMax = pts[1][0];
  if (!(xMax > 0 && Math.abs(xMin + xMax) <= 1e-4 && Math.abs(pts[1][1] - yFloor) <= 1e-5)) {
    return null;
  }
  if (Math.abs(pts[2][0] - xMax) > 1e-4 || Math.abs(pts[pts.length - 1][0] - xMin) > 1e-4) {
    return null;
  }
  // Upper chain in reverse (from pts[pts.length - 1] down to pts[2]) must have strictly increasing x
  const upper: [number, number][] = [];
  for (let k = pts.length - 1; k >= 2; k--) {
    upper.push(pts[k]);
  }
  let yTip = -Infinity;
  let yValley = Infinity;
  for (let k = 0; k < upper.length; k++) {
    if (k > 0 && !(upper[k][0] > upper[k - 1][0] + 1e-7)) return null;
    if (upper[k][1] > yTip) yTip = upper[k][1];
    if (upper[k][1] < yValley) yValley = upper[k][1];
  }
  if (!(yTip > 0.05 - 1e-6 && yValley < 0 && yValley > yFloor + 1e-4)) return null;

  const L = xMax - xMin;
  const teeth = Math.round(L / (Math.PI * yTip));
  if (teeth < 4 || teeth > 200) return null;
  const mod = L / (teeth * Math.PI);
  if (mod < 0.05 - 1e-6 || Math.abs(mod - yTip) > 1e-4 * Math.max(1, mod)) return null;

  const baseH = -1.25 * mod - yFloor;
  if (baseH < 0.5 * mod - 1e-4) return null;

  // Recover pressure angle from full straight flank slope |dx / dy| = tan(alpha)
  let tanSum = 0;
  let flankCount = 0;
  let fullTipMidX: number | null = null;
  const yTol = 1e-4 * Math.max(1, mod);
  for (let k = 0; k < upper.length - 1; k++) {
    const [x0, y0] = upper[k];
    const [x1, y1] = upper[k + 1];
    const dy = y1 - y0;
    if (Math.abs(y0 - yTip) <= yTol && Math.abs(y1 - yTip) <= yTol && k > 0 && k + 1 < upper.length - 1) {
      if (fullTipMidX === null) fullTipMidX = 0.5 * (x0 + x1);
    } else if (
      (Math.abs(y0 - yValley) <= yTol && Math.abs(y1 - yTip) <= yTol) ||
      (Math.abs(y0 - yTip) <= yTol && Math.abs(y1 - yValley) <= yTol)
    ) {
      tanSum += Math.abs((x1 - x0) / dy);
      flankCount++;
    }
  }
  if (flankCount < 2 || fullTipMidX === null) return null;
  const pressureAngleDeg = (Math.atan(tanSum / flankCount) * 180) / Math.PI;
  if (!(pressureAngleDeg >= 5 - 1e-3 && pressureAngleDeg <= 35 + 1e-3)) return null;
  const cleanPa = Math.abs(pressureAngleDeg - 20) <= 1e-3 ? 20 : pressureAngleDeg;

  const p = Math.PI * mod;
  const rawPhase = fullTipMidX - (xMin + 0.5 * p);
  const halfP = p / 2;
  let phaseMm = ((rawPhase % p) + p) % p;
  if (phaseMm > halfP + 1e-9) phaseMm -= p;
  if (Math.abs(phaseMm - halfP) <= 1e-9) phaseMm = halfP;
  if (Math.abs(phaseMm) <= 1e-7) phaseMm = 0;

  const candPts = buildReferenceRackPoints(teeth, mod, baseH, cleanPa, phaseMm);
  if (candPts.length !== pts.length) return null;
  const ptTol = 1e-3 * Math.max(1, mod);
  for (let k = 0; k < pts.length; k++) {
    if (Math.hypot(candPts[k][0] - pts[k][0], candPts[k][1] - pts[k][1]) > ptTol) {
      return null;
    }
  }
  return { teeth, mod, baseH, pressureAngleDeg: cleanPa, phaseMm };
}

function buildStrutXAxisDecomp(u: readonly [number, number, number]): [number, number, number] {
  const xy = Math.hypot(u[0], u[1]);
  if (xy > 1e-6) {
    return [-u[1] / xy, u[0] / xy, 0];
  }
  return [1, 0, 0];
}

function tryDetectRectHoleWall(
  sk: Extract<SketchNode, { profile: 'rectangle' }>,
  w: number,
  h: number,
  params: Readonly<Record<string, number>>,
): number | null {
  if (!sk.holes || sk.holes.length !== 1 || sk.holes[0].length !== 4) return null;
  const hole = sk.holes[0];
  if (hole.some((s) => s.kind !== 'line')) return null;
  const xs = hole.map((s) => numDim(s.start[0], params));
  const ys = hole.map((s) => numDim(s.start[1], params));
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  if (Math.abs(minX + maxX) > 1e-4 || Math.abs(minY + maxY) > 1e-4) return null;
  const wallX = (w - (maxX - minX)) / 2;
  const wallY = (h - (maxY - minY)) / 2;
  if (!(wallX > 0 && Math.abs(wallX - wallY) <= 1e-4)) return null;
  const tol = 1e-4;
  for (const s of hole) {
    const px = numDim(s.start[0], params);
    const py = numDim(s.start[1], params);
    if (
      (Math.abs(px - minX) > tol && Math.abs(px - maxX) > tol) ||
      (Math.abs(py - minY) > tol && Math.abs(py - maxY) > tol)
    ) {
      return null;
    }
  }
  return (wallX + wallY) / 2;
}

function applyEulerRot3(v: readonly [number, number, number], rot: readonly [number, number, number]): [number, number, number] {
  let out: [number, number, number] = [v[0], v[1], v[2]];
  if (Math.abs(rot[0]) > 1e-6) out = rotateVec3(out, 'x', rot[0]);
  if (Math.abs(rot[1]) > 1e-6) out = rotateVec3(out, 'y', rot[1]);
  if (Math.abs(rot[2]) > 1e-6) out = rotateVec3(out, 'z', rot[2]);
  return out;
}

function tryDetectStrutExtrude(
  skNode: SketchNode,
  extNode: Extract<ModelNode, { kind: 'extrude' }>,
  height: number,
  rot: readonly [number, number, number],
  at: readonly [number, number, number],
  params: Readonly<Record<string, number>>,
): {
  from: [number, number, number];
  to: [number, number, number];
  r?: number;
  size?: [number, number];
  wall?: number;
  needsTrailingTransform: boolean;
} | null {
  const plane = skNode.plane;
  if (!plane || !(height >= 1e-3) || skNode.regions?.length) return null;
  const nLen = Math.hypot(plane.normal[0], plane.normal[1], plane.normal[2]);
  if (!(nLen > 1e-9)) return null;
  const uLocal: [number, number, number] = [
    plane.normal[0] / nLen,
    plane.normal[1] / nLen,
    plane.normal[2] / nLen,
  ];
  const expectedLocalX = buildStrutXAxisDecomp(uLocal);
  const hasStrutTag = extNode.made?.command === 'strut';
  const matchesStrutBasis = vec3Near(plane.xAxis, expectedLocalX, 1e-4);
  if (!matchesStrutBasis) return null;

  let r: number | undefined;
  let size: [number, number] | undefined;
  let wall: number | undefined;

  if (skNode.profile === 'circle') {
    const cx = numDim(skNode.center[0], params);
    const cy = numDim(skNode.center[1], params);
    if (Math.hypot(cx, cy) > 1e-5) return null;
    const outerR = numDim(skNode.radius, params);
    if (!(outerR > 0)) return null;
    if (skNode.holes && skNode.holes.length > 0) {
      const innerR = tryDetectConcentricHoleRadius(skNode, params);
      if (innerR === null || !(outerR - innerR > 0 && innerR >= 0.1 - 1e-4)) return null;
      wall = outerR - innerR;
    } else if (!hasStrutTag && isAxisAlignedNormal(plane)) {
      return null;
    }
    r = outerR;
  } else if (skNode.profile === 'rectangle') {
    const x0 = numDim(skNode.min[0], params);
    const y0 = numDim(skNode.min[1], params);
    const x1 = numDim(skNode.max[0], params);
    const y1 = numDim(skNode.max[1], params);
    if (Math.abs(x0 + x1) > 1e-4 || Math.abs(y0 + y1) > 1e-4) return null;
    const w = Math.abs(x1 - x0);
    const h = Math.abs(y1 - y0);
    if (!(w > 0 && h > 0)) return null;
    if (skNode.holes && skNode.holes.length > 0) {
      const rectWall = tryDetectRectHoleWall(skNode, w, h, params);
      if (rectWall === null || !(0.5 * Math.min(w, h) - rectWall >= 0.1 - 1e-4)) return null;
      wall = rectWall;
    } else if (!hasStrutTag && isAxisAlignedNormal(plane)) {
      return null;
    }
    size = [w, h];
  } else {
    return null;
  }

  const fromLocal: [number, number, number] = [plane.origin[0], plane.origin[1], plane.origin[2]];
  const toLocal: [number, number, number] = [
    fromLocal[0] + uLocal[0] * height,
    fromLocal[1] + uLocal[1] * height,
    fromLocal[2] + uLocal[2] * height,
  ];
  const rotFrom = applyEulerRot3(fromLocal, rot);
  const rotTo = applyEulerRot3(toLocal, rot);
  const fromWorld: [number, number, number] = [rotFrom[0] + at[0], rotFrom[1] + at[1], rotFrom[2] + at[2]];
  const toWorld: [number, number, number] = [rotTo[0] + at[0], rotTo[1] + at[1], rotTo[2] + at[2]];

  if (r !== undefined) {
    return { from: fromWorld, to: toWorld, r, ...(wall !== undefined ? { wall } : {}), needsTrailingTransform: false };
  }

  // For rectangular struts, verify whether world roll after `rot` matches `buildStrutXAxisDecomp(uWorld)` (or +/-90 deg swap).
  const uWorld = applyEulerRot3(uLocal, rot);
  const xWorld = applyEulerRot3(plane.xAxis, rot);
  const expectedWorldX = buildStrutXAxisDecomp(uWorld);
  const expectedWorldY = cross3(uWorld, expectedWorldX);
  const [w, h] = size!;
  if (vec3Near(xWorld, expectedWorldX, 1e-4) || vec3Near(xWorld, [-expectedWorldX[0], -expectedWorldX[1], -expectedWorldX[2]], 1e-4)) {
    return {
      from: fromWorld,
      to: toWorld,
      size: [w, h],
      ...(wall !== undefined ? { wall } : {}),
      needsTrailingTransform: false,
    };
  }
  if (vec3Near(xWorld, expectedWorldY, 1e-4) || vec3Near(xWorld, [-expectedWorldY[0], -expectedWorldY[1], -expectedWorldY[2]], 1e-4)) {
    return {
      from: fromWorld,
      to: toWorld,
      size: [h, w],
      ...(wall !== undefined ? { wall } : {}),
      needsTrailingTransform: false,
    };
  }
  return {
    from: fromLocal,
    to: toLocal,
    size: [w, h],
    ...(wall !== undefined ? { wall } : {}),
    needsTrailingTransform: !isZeroVec3(rot) || !isZeroVec3(at),
  };
}

function tryDetectEllipseLoop(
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

function emitSketchPrimitiveLines(
  sk: SketchNode,
  params: Readonly<Record<string, number>>,
): string[] {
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
    return [`  polygon [${pts.join(', ')}]`];
  }
  if (sk.profile === 'loop') {
    if (sk.slot) {
      const { a, b, r } = sk.slot;
      const w = Math.abs(b[0] - a[0]) + 2 * r;
      const h = Math.abs(b[1] - a[1]) + 2 * r;
      const cx = (a[0] + b[0]) / 2;
      const cy = (a[1] + b[1]) / 2;
      const centerArgs = Math.abs(cx) > 1e-6 || Math.abs(cy) > 1e-6 ? ` cx=${fmtNum(cx)} cy=${fmtNum(cy)}` : '';
      return [`  slot w=${fmtNum(w)} h=${fmtNum(h)}${centerArgs}`];
    }
    const ellipse = tryDetectEllipseLoop(sk, params);
    if (ellipse) {
      const centerArgs = Math.abs(ellipse.cx) > 1e-6 || Math.abs(ellipse.cy) > 1e-6
        ? ` cx=${fmtNum(ellipse.cx)} cy=${fmtNum(ellipse.cy)}`
        : '';
      return [`  ellipse rx=${fmtNum(ellipse.rx)} ry=${fmtNum(ellipse.ry)}${centerArgs}`];
    }
    const roundedPoly = tryDetectRoundedPolygonLoop(sk, params);
    if (roundedPoly) {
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
      if (sk.closed === false) {
        const waypoints: [number, number][] = cubicSegs.map((s) => [
          numDim(s.controlPoints[0][0], params),
          numDim(s.controlPoints[0][1], params),
        ]);
        const lastCp = cubicSegs[cubicSegs.length - 1].controlPoints[3];
        waypoints.push([numDim(lastCp[0], params), numDim(lastCp[1], params)]);
        const ptsStr = waypoints.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ');
        return [`  spline [${ptsStr}] closed=false`];
      } else if (cubicSegs.length >= 3) {
        const waypoints: [number, number][] = cubicSegs.map((s) => [
          numDim(s.controlPoints[0][0], params),
          numDim(s.controlPoints[0][1], params),
        ]);
        const ptsStr = waypoints.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ');
        return [`  spline [${ptsStr}]`];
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
      let isBiQuadSpline = true;
      const waypoints: [number, number][] = [];
      for (let k = 0; k < quadSegs.length; k += 2) {
        const sA = quadSegs[k];
        const sB = quadSegs[k + 1];
        const q0x = numDim(sA.controlPoints[1][0], params);
        const q0y = numDim(sA.controlPoints[1][1], params);
        const mxA = numDim(sA.controlPoints[2][0], params);
        const myA = numDim(sA.controlPoints[2][1], params);
        const mxB = numDim(sB.controlPoints[0][0], params);
        const myB = numDim(sB.controlPoints[0][1], params);
        const q1x = numDim(sB.controlPoints[1][0], params);
        const q1y = numDim(sB.controlPoints[1][1], params);
        if (
          Math.hypot(mxA - mxB, myA - myB) > 1e-3 ||
          Math.hypot(mxA - 0.5 * (q0x + q1x), myA - 0.5 * (q0y + q1y)) > 1e-3
        ) {
          isBiQuadSpline = false;
          break;
        }
        waypoints.push([numDim(sA.controlPoints[0][0], params), numDim(sA.controlPoints[0][1], params)]);
      }
      if (isBiQuadSpline && waypoints.length >= 3) {
        const ptsStr = waypoints.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ');
        return [`  spline [${ptsStr}]`];
      }
    }
    const pts: [number, number][] = [];
    const maxPolygonPoints = 1024;
    const arcSegCount = sk.segments.reduce((cnt, s) => cnt + (s.kind === 'arc' ? 1 : 0), 0);
    const extraBudget = Math.max(0, maxPolygonPoints - sk.segments.length);
    const maxStepsPerArc = arcSegCount > 0 ? 1 + Math.floor(extraBudget / arcSegCount) : 1;
    for (let sIdx = 0; sIdx < sk.segments.length; sIdx++) {
      const seg = sk.segments[sIdx];
      const nextSeg = sk.segments[(sIdx + 1) % sk.segments.length];
      const sx = numDim(seg.start[0], params);
      const sy = numDim(seg.start[1], params);
      pts.push([sx, sy]);
      if (seg.kind === 'arc' && maxStepsPerArc > 1) {
        const endPt = seg.end ?? nextSeg.start;
        const ex = numDim(endPt[0], params);
        const ey = numDim(endPt[1], params);
        const cx = numDim(seg.center[0], params);
        const cy = numDim(seg.center[1], params);
        const a0 = Math.atan2(sy - cy, sx - cx);
        let a1 = Math.atan2(ey - cy, ex - cx);
        const r = Math.hypot(sx - cx, sy - cy);
        if (seg.direction === 'ccw' && a1 <= a0) a1 += Math.PI * 2;
        if (seg.direction === 'cw' && a1 >= a0) a1 -= Math.PI * 2;
        const desiredSteps = Math.max(2, Math.min(8, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 12))));
        const steps = Math.min(maxStepsPerArc, desiredSteps);
        for (let k = 1; k < steps; k++) {
          const a = a0 + ((a1 - a0) * k) / steps;
          pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
        }
      }
    }
    const cappedPts = pts.length <= maxPolygonPoints
      ? pts
      : Array.from({ length: maxPolygonPoints }, (_, k) => pts[Math.floor((k * pts.length) / maxPolygonPoints)]);
    if (cappedPts.length >= 3) {
      return [`  polygon [${cappedPts.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ')}]`];
    }
  }
  return ['  rect w=10 h=10'];
}

function parentIndicesOf(node: ModelNode): number[] {
  const out: number[] = [];
  if ('parent' in node && node.parent && typeof node.parent === 'object' && 'node' in node.parent) {
    out.push((node.parent as { node: number }).node);
  }
  if ('left' in node && node.left && typeof node.left === 'object' && 'node' in node.left) {
    out.push((node.left as { node: number }).node);
  }
  if ('right' in node && node.right && typeof node.right === 'object' && 'node' in node.right) {
    out.push((node.right as { node: number }).node);
  }
  if ('tool' in node && node.tool && typeof node.tool === 'object' && 'node' in node.tool) {
    out.push((node.tool as { node: number }).node);
  }
  return out;
}

/**
 * Decompiles a `StudioDoc` JSON document (sketches, extrude, revolve, loft, fillet, chamfer,
 * shell, hole, mirror, linear/circular pattern, booleans, transforms, body colors, and render
 * settings) into clean, compilable BaroCAD DSL source text.
 */
export function decompileStudioDocToBarocad(doc: StudioDoc): string {
  const lines: string[] = [];
  const params: Record<string, number> = {};
  const usedIds = new Set<string>();

  // 1. Parameters
  if (doc.parameters) {
    const paramEntries = Object.entries(doc.parameters).filter(
      ([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'number' && Number.isFinite(v),
    );
    for (const [k, v] of paramEntries) {
      params[k] = v;
      lines.push(`param ${k} = ${fmtNum(v)}`);
    }
    if (paramEntries.length > 0) lines.push('');
  }

  // 2. Materials & Render settings from `doc.render` & `doc.sectionViews`
  const materialByKey = new Map<string, string>();
  if (doc.render) {
    const matMeta = doc.render.materials ?? {};
    const matDedupe = new Map<string, string>();
    let matSeq = 1;
    if (doc.render.appearances) {
      for (const [bKey, app] of Object.entries(doc.render.appearances)) {
        if (!app || typeof app.color !== 'string') continue;
        const cc = typeof app.clearcoat === 'number' && Number.isFinite(app.clearcoat) ? app.clearcoat : undefined;
        const emissive = typeof matMeta[`barocad:emissive:${bKey}`] === 'string' ? matMeta[`barocad:emissive:${bKey}`] : undefined;
        const sig = `${app.color}|${fmtNum(app.metallic)}|${fmtNum(app.roughness)}|${fmtNum(app.opacity)}|${cc !== undefined ? fmtNum(cc) : ''}|${emissive ?? ''}`;
        let matName = matDedupe.get(sig);
        if (!matName) {
          matName = `mat_${matSeq++}`;
          matDedupe.set(sig, matName);
          const opacityArg = app.opacity < 0.999 ? ` opacity=${fmtNum(app.opacity)}` : '';
          const clearcoatArg = cc !== undefined ? ` clearcoat=${fmtNum(cc)}` : '';
          const emissiveArg = emissive ? ` emissive="${emissive}"` : '';
          lines.push(
            `material ${matName} base="${app.color}" metalness=${fmtNum(app.metallic)} roughness=${fmtNum(app.roughness)}${opacityArg}${clearcoatArg}${emissiveArg}`,
          );
        }
        materialByKey.set(bKey, matName);
      }
      if (matDedupe.size > 0) lines.push('');
    }

    const renderBlock: string[] = [];
    if (typeof matMeta['barocad:look'] === 'string' && matMeta['barocad:look'].length > 0) {
      renderBlock.push(`  look ${matMeta['barocad:look']}`);
    }
    if (doc.render.environment) {
      const env = doc.render.environment;
      if (typeof env.exposure === 'number' && Number.isFinite(env.exposure)) {
        renderBlock.push(`  exposure ${fmtNum(env.exposure)}`);
      }
      if (typeof matMeta['barocad:rim'] === 'string' && Number.isFinite(Number(matMeta['barocad:rim']))) {
        renderBlock.push(`  rim ${fmtNum(Number(matMeta['barocad:rim']))}`);
      }
      if (typeof env.top === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(env.top)) {
        renderBlock.push(`  background "${env.top}"`);
      }
      if (typeof env.ground === 'boolean') {
        renderBlock.push(`  ground_shadow ${env.ground ? 'true' : 'false'}`);
      }
    }
    if (doc.render.defaultAppearance && typeof doc.render.defaultAppearance.roughness === 'number') {
      renderBlock.push(`  roughness ${fmtNum(doc.render.defaultAppearance.roughness)}`);
    }
    if (typeof matMeta['barocad:camera'] === 'string' && matMeta['barocad:camera'].length > 0) {
      const camParts = [`  camera ${matMeta['barocad:camera']}`];
      if (typeof matMeta['barocad:cameraPos'] === 'string') {
        const p = matMeta['barocad:cameraPos'].split(',').map(Number);
        if (p.length === 3 && p.every(Number.isFinite)) camParts.push(`pos=${fmtVec3([p[0], p[1], p[2]])}`);
      }
      if (typeof matMeta['barocad:cameraTarget'] === 'string') {
        const t = matMeta['barocad:cameraTarget'].split(',').map(Number);
        if (t.length === 3 && t.every(Number.isFinite)) camParts.push(`target=${fmtVec3([t[0], t[1], t[2]])}`);
      }
      renderBlock.push(camParts.join(' '));
    }
    if (doc.render.camera && typeof doc.render.camera.fovY === 'number' && Number.isFinite(doc.render.camera.fovY)) {
      renderBlock.push(`  fov ${fmtNum(doc.render.camera.fovY)}`);
    }
    if (doc.sectionViews && doc.sectionViews.length > 0) {
      const secPlane = doc.sectionViews[0]?.planes?.[0];
      if (secPlane && Number.isFinite(secPlane.offset)) {
        const secAxis = secPlane.axis
          ?? (Math.abs(secPlane.normal[0]) > 0.5 ? 'x' : Math.abs(secPlane.normal[1]) > 0.5 ? 'y' : 'z');
        renderBlock.push(`  section ${secAxis} offset=${fmtNum(secPlane.offset)}`);
      }
    }
    if (doc.render.animation?.turntable || typeof matMeta['barocad:turntable'] === 'string') {
      const enabled = typeof matMeta['barocad:turntable'] === 'string'
        ? matMeta['barocad:turntable'] === 'true'
        : Boolean(doc.render.animation?.turntable);
      const secRaw = typeof matMeta['barocad:turntableSeconds'] === 'string'
        ? Number(matMeta['barocad:turntableSeconds'])
        : doc.render.animation?.duration;
      const secArg = typeof secRaw === 'number' && Number.isFinite(secRaw) && secRaw >= 1 && secRaw <= 60
        ? ` seconds=${fmtNum(secRaw)}`
        : '';
      renderBlock.push(`  turntable ${enabled ? 'true' : 'false'}${secArg}`);
    }
    if (typeof matMeta['barocad:output'] === 'string' && matMeta['barocad:output'].length > 0) {
      const [res, fmt] = matMeta['barocad:output'].split(':');
      if (res) {
        renderBlock.push(`  output ${res}${fmt ? ` format=${fmt}` : ''}`);
      }
    }
    if (renderBlock.length > 0) {
      lines.push('render:');
      lines.push(...renderBlock);
      lines.push('');
    }
  }

  // 3. Build consumer graph for transform folding
  const nodes = doc.nodes ?? [];
  const consumers = new Map<number, number[]>();
  for (let i = 0; i < nodes.length; i++) {
    for (const pIdx of parentIndicesOf(nodes[i])) {
      const arr = consumers.get(pIdx);
      if (arr) arr.push(i);
      else consumers.set(pIdx, [i]);
    }
  }

  const folded = new Set<number>();
  const bodyIdOfNode = new Map<number, string>();
  const partPrefixToBodyId = new Map<string, string>();
  let sketchSeq = 1;

  const IN_PLACE_MODIFIER_KINDS = new Set([
    'draft',
    'fillet',
    'chamfer',
    'shell',
    'hole',
    'translate',
    'rotate',
  ]);

  const findModifierTerminalIdx = (startIdx: number): number => {
    let cur = startIdx;
    const seen = new Set<number>([cur]);
    while (true) {
      const nextList = consumers.get(cur);
      if (!nextList || nextList.length !== 1) break;
      const nextIdx = nextList[0];
      if (seen.has(nextIdx)) break;
      const nextNode = nodes[nextIdx];
      if (!nextNode || !IN_PLACE_MODIFIER_KINDS.has(nextNode.kind)) break;
      seen.add(nextIdx);
      cur = nextIdx;
    }
    return cur;
  };

  const foldTransformChain = (
    startIdx: number,
  ): { terminalIdx: number; rot: [number, number, number]; at: [number, number, number] } => {
    let cur = startIdx;
    let rot: [number, number, number] = [0, 0, 0];
    let at: [number, number, number] = [0, 0, 0];
    while (true) {
      const nextList = consumers.get(cur);
      if (!nextList || nextList.length !== 1) break;
      const nextIdx = nextList[0];
      const nextNode = nodes[nextIdx];
      if (!nextNode) break;
      if (nextNode.kind === 'translate') {
        const dx = numDim(nextNode.offset[0], params);
        const dy = numDim(nextNode.offset[1], params);
        const dz = numDim(nextNode.offset[2], params);
        at = [at[0] + dx, at[1] + dy, at[2] + dz];
        folded.add(nextIdx);
        cur = nextIdx;
        continue;
      }
      if (nextNode.kind === 'rotate' && !nextNode.axisVector) {
        const pivot: [number, number, number] = nextNode.pivot
          ? [numDim(nextNode.pivot[0], params), numDim(nextNode.pivot[1], params), numDim(nextNode.pivot[2], params)]
          : [0, 0, 0];
        const axis = nextNode.axis;
        const angle = nextNode.angle;
        if (isZeroVec3(pivot)) {
          if (!isZeroVec3(at)) {
            at = rotateVec3(at, axis, angle);
          }
        } else {
          const shifted: [number, number, number] = [at[0] - pivot[0], at[1] - pivot[1], at[2] - pivot[2]];
          const rotShifted = rotateVec3(shifted, axis, angle);
          at = [rotShifted[0] + pivot[0], rotShifted[1] + pivot[1], rotShifted[2] + pivot[2]];
        }
        rot = composeEulerWithAxisRot(rot, axis, angle);
        folded.add(nextIdx);
        cur = nextIdx;
        continue;
      }
      break;
    }
    return { terminalIdx: cur, rot, at };
  };

  const appearanceSuffixFor = (terminalIdx: number): string => {
    const key = bodyKey({ node: terminalIdx, side: 'solid' }, nodes);
    const bodyMeta = doc.bodies?.[key];
    const matName = materialByKey.get(key);
    const parts: string[] = [];
    if (matName) {
      parts.push(`material=${matName}`);
    } else if (bodyMeta?.color && /^#[0-9a-fA-F]{3,8}$/.test(bodyMeta.color)) {
      parts.push(`color="${bodyMeta.color}"`);
    }
    return parts.length > 0 ? ` ${parts.join(' ')}` : '';
  };

  const lookSuffixFor = (terminalIdx: number): { id: string; suffix: string } => {
    const key = bodyKey({ node: terminalIdx, side: 'solid' }, nodes);
    let bodyMeta = doc.bodies?.[key];
    if (!bodyMeta?.name) {
      const modTerminalIdx = findModifierTerminalIdx(terminalIdx);
      if (modTerminalIdx !== terminalIdx) {
        const modKey = bodyKey({ node: modTerminalIdx, side: 'solid' }, nodes);
        bodyMeta = doc.bodies?.[modKey] ?? bodyMeta;
      }
    }
    const id = sanitizeId(bodyMeta?.name, usedIds, `body_${terminalIdx}`);
    if (bodyMeta?.name) {
      const dotIdx = bodyMeta.name.indexOf('.');
      if (dotIdx > 0) {
        const prefix = bodyMeta.name.slice(0, dotIdx);
        if (!partPrefixToBodyId.has(prefix)) {
          partPrefixToBodyId.set(prefix, id);
        }
      }
    }
    return { id, suffix: appearanceSuffixFor(terminalIdx) };
  };

  const emitTrailingTransformIfNeeded = (
    targetId: string,
    nodeIdx: number,
  ): void => {
    const { terminalIdx, rot, at } = foldTransformChain(nodeIdx);
    bodyIdOfNode.set(nodeIdx, targetId);
    bodyIdOfNode.set(terminalIdx, targetId);
    const tSuffix = transformSuffix(rot, at);
    const aSuffix = appearanceSuffixFor(terminalIdx);
    if (tSuffix || aSuffix) {
      lines.push(`transform ${targetId}${tSuffix}${aSuffix}`);
    }
  };

  const transformSuffix = (rot: [number, number, number], at: [number, number, number]): string => {
    const parts: string[] = [];
    if (!isZeroVec3(rot)) parts.push(`rot=${fmtVec3(rot)}`);
    if (!isZeroVec3(at)) parts.push(`at=${fmtVec3(at)}`);
    return parts.length > 0 ? ` ${parts.join(' ')}` : '';
  };

  // 4. Walk nodes in topological order
  for (let i = 0; i < nodes.length; i++) {
    if (folded.has(i)) continue;
    const node = nodes[i];
    if (!node || node.kind === 'sketch') continue;

    if (node.kind === 'extrude') {
      const skNode = nodes[node.sketch];
      if (!skNode || skNode.kind !== 'sketch') continue;
      const height = numDim(node.height, params, 10);
      const { terminalIdx, rot, at } = foldTransformChain(i);
      const { id, suffix } = lookSuffixFor(terminalIdx);
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);

      const plane = skNode.plane;
      const origin: [number, number, number] = plane ? [plane.origin[0], plane.origin[1], plane.origin[2]] : [0, 0, 0];

      const strut = tryDetectStrutExtrude(skNode, node, height, rot, at, params);
      if (strut) {
        const secArg = strut.r !== undefined
          ? ` r=${fmtNum(strut.r)}`
          : ` size=[${fmtNum(strut.size![0])}, ${fmtNum(strut.size![1])}]`;
        const wallArg = strut.wall !== undefined ? ` wall=${fmtNum(strut.wall)}` : '';
        if (strut.needsTrailingTransform) {
          lines.push(
            `strut ${id} from=${fmtVec3(strut.from)} to=${fmtVec3(strut.to)}${secArg}${wallArg}${suffix}`,
          );
          const tSuffix = transformSuffix(rot, at);
          if (tSuffix) lines.push(`transform ${id}${tSuffix}`);
        } else {
          lines.push(
            `strut ${id} from=${fmtVec3(strut.from)} to=${fmtVec3(strut.to)}${secArg}${wallArg}${suffix}`,
          );
        }
        continue;
      }

      // Exact cylinder match (handles axis=x, y, z cleanly including +Y normal; skip holed or tilted planes)
      if (skNode.profile === 'circle' && !skNode.holes?.length && isAxisAlignedNormal(plane)) {
        const r = numDim(skNode.radius, params, 5);
        const cx = numDim(skNode.center[0], params, 0);
        const cy = numDim(skNode.center[1], params, 0);
        const nx = plane ? plane.normal[0] : 0;
        const ny = plane ? plane.normal[1] : 0;
        const nz = plane ? plane.normal[2] : 1;
        let axis: 'x' | 'y' | 'z' = 'z';
        let localCenter: [number, number, number] = [origin[0] + cx, origin[1] + cy, origin[2] + height / 2];
        if (Math.abs(nx) >= Math.abs(ny) && Math.abs(nx) >= Math.abs(nz)) {
          axis = 'x';
          const dir = nx >= 0 ? 1 : -1;
          localCenter = [origin[0] + (dir * height) / 2, origin[1] + cx, origin[2] + cy];
        } else if (Math.abs(ny) >= Math.abs(nx) && Math.abs(ny) >= Math.abs(nz)) {
          axis = 'y';
          const dir = ny >= 0 ? 1 : -1;
          localCenter = [origin[0] + cx, origin[1] + (dir * height) / 2, origin[2] + cy];
        } else {
          axis = 'z';
          const dir = nz >= 0 ? 1 : -1;
          localCenter = [origin[0] + cx, origin[1] + cy, origin[2] + (dir * height) / 2];
        }
        let rotatedCenter = localCenter;
        if (Math.abs(rot[0]) > 1e-6) rotatedCenter = rotateVec3(rotatedCenter, 'x', rot[0]);
        if (Math.abs(rot[1]) > 1e-6) rotatedCenter = rotateVec3(rotatedCenter, 'y', rot[1]);
        if (Math.abs(rot[2]) > 1e-6) rotatedCenter = rotateVec3(rotatedCenter, 'z', rot[2]);
        const finalAt: [number, number, number] = [
          rotatedCenter[0] + at[0],
          rotatedCenter[1] + at[1],
          rotatedCenter[2] + at[2],
        ];
        lines.push(`cylinder ${id} r=${fmtNum(r)} h=${fmtNum(height)} axis=${axis}${transformSuffix(rot, finalAt)}${suffix}`);
        continue;
      }

      const planeSpec = detectPlaneSpec(plane);
      if (planeSpec.planeName === 'xy' && isZeroVec3(planeSpec.rot)) {
        const internalGear = tryDetectInternalGearSketch(skNode, params);
        if (internalGear) {
          const nzDir = (plane ? plane.normal[2] : 1) >= 0 ? 1 : -1;
          let localCenter: [number, number, number] = [origin[0], origin[1], origin[2] + (nzDir * height) / 2];
          if (Math.abs(rot[0]) > 1e-6) localCenter = rotateVec3(localCenter, 'x', rot[0]);
          if (Math.abs(rot[1]) > 1e-6) localCenter = rotateVec3(localCenter, 'y', rot[1]);
          if (Math.abs(rot[2]) > 1e-6) localCenter = rotateVec3(localCenter, 'z', rot[2]);
          const finalAt: [number, number, number] = [
            localCenter[0] + at[0],
            localCenter[1] + at[1],
            localCenter[2] + at[2],
          ];
          const defaultRim = Math.max(2.5, 2.5 * internalGear.mod);
          const rimArg = Math.abs(internalGear.rim - defaultRim) > 1e-4
            ? ` rim=${fmtNum(internalGear.rim)}`
            : '';
          const paArg = Math.abs(internalGear.pressureAngleDeg - 20) > 1e-4
            ? ` pressure_angle=${fmtNum(internalGear.pressureAngleDeg)}`
            : '';
          const phaseArg = Math.abs(internalGear.phaseDeg) > 1e-4
            ? ` phase=${fmtNum(internalGear.phaseDeg)}`
            : '';
          lines.push(
            `gear ${id} teeth=${internalGear.teeth} module=${fmtNum(internalGear.mod)} h=${fmtNum(height)} internal=true${rimArg}${paArg}${phaseArg}${transformSuffix(rot, finalAt)}${suffix}`,
          );
          continue;
        }

        const gear = tryDetectGearLoop(skNode, params);
        if (gear) {
          const nzDir = (plane ? plane.normal[2] : 1) >= 0 ? 1 : -1;
          let localCenter: [number, number, number] = [origin[0], origin[1], origin[2] + (nzDir * height) / 2];
          if (Math.abs(rot[0]) > 1e-6) localCenter = rotateVec3(localCenter, 'x', rot[0]);
          if (Math.abs(rot[1]) > 1e-6) localCenter = rotateVec3(localCenter, 'y', rot[1]);
          if (Math.abs(rot[2]) > 1e-6) localCenter = rotateVec3(localCenter, 'z', rot[2]);
          const finalAt: [number, number, number] = [
            localCenter[0] + at[0],
            localCenter[1] + at[1],
            localCenter[2] + at[2],
          ];
          const boreArg = gear.bore > 0 ? ` bore=${fmtNum(gear.bore)}` : '';
          const paArg = Math.abs(gear.pressureAngleDeg - 20) > 1e-4
            ? ` pressure_angle=${fmtNum(gear.pressureAngleDeg)}`
            : '';
          const phaseArg = Math.abs(gear.phaseDeg) > 1e-4
            ? ` phase=${fmtNum(gear.phaseDeg)}`
            : '';
          lines.push(
            `gear ${id} teeth=${gear.teeth} module=${fmtNum(gear.mod)} h=${fmtNum(height)}${boreArg}${paArg}${phaseArg}${transformSuffix(rot, finalAt)}${suffix}`,
          );
          continue;
        }

        const rack = tryDetectRackPolygon(skNode, params);
        if (rack) {
          const nzDir = (plane ? plane.normal[2] : 1) >= 0 ? 1 : -1;
          let localCenter: [number, number, number] = [origin[0], origin[1], origin[2] + (nzDir * height) / 2];
          if (Math.abs(rot[0]) > 1e-6) localCenter = rotateVec3(localCenter, 'x', rot[0]);
          if (Math.abs(rot[1]) > 1e-6) localCenter = rotateVec3(localCenter, 'y', rot[1]);
          if (Math.abs(rot[2]) > 1e-6) localCenter = rotateVec3(localCenter, 'z', rot[2]);
          const finalAt: [number, number, number] = [
            localCenter[0] + at[0],
            localCenter[1] + at[1],
            localCenter[2] + at[2],
          ];
          const defaultBaseH = Math.max(2.0, 2.0 * rack.mod);
          const baseHArg = Math.abs(rack.baseH - defaultBaseH) > 1e-4
            ? ` base_h=${fmtNum(rack.baseH)}`
            : '';
          const paArg = Math.abs(rack.pressureAngleDeg - 20) > 1e-4
            ? ` pressure_angle=${fmtNum(rack.pressureAngleDeg)}`
            : '';
          const phaseArg = Math.abs(rack.phaseMm) > 1e-4
            ? ` phase=${fmtNum(rack.phaseMm)}`
            : '';
          lines.push(
            `rack ${id} teeth=${rack.teeth} module=${fmtNum(rack.mod)} h=${fmtNum(height)}${baseHArg}${paArg}${phaseArg}${transformSuffix(rot, finalAt)}${suffix}`,
          );
          continue;
        }
      }

      const skId = `sk_${sketchSeq++}`;
      const atArg = !isZeroVec3(origin) ? ` at=${fmtVec3(origin)}` : '';
      const rotArg = !isZeroVec3(planeSpec.rot) ? ` rot=${fmtVec3(planeSpec.rot)}` : '';
      lines.push(`sketch ${skId} on ${planeSpec.planeName}${atArg}${rotArg}:`);
      lines.push(...emitSketchPrimitiveLines(skNode, params));
      const boreR = tryDetectConcentricHoleRadius(skNode, params);
      if (boreR !== null && planeSpec.planeName === 'xy' && isZeroVec3(planeSpec.rot)) {
        lines.push(`extrude ${id} from ${skId} depth=${fmtNum(height)}${suffix}`);
        lines.push(`hole ${id} d=${fmtNum(boreR * 2)} through=true at=${fmtVec3([origin[0], origin[1], 0])}`);
        const tSuffix = transformSuffix(rot, at);
        if (tSuffix) lines.push(`transform ${id}${tSuffix}`);
      } else {
        lines.push(`extrude ${id} from ${skId} depth=${fmtNum(height)}${transformSuffix(rot, at)}${suffix}`);
      }
      continue;
    }

    if (node.kind === 'revolve') {
      const skNode = nodes[node.sketch];
      if (!skNode || skNode.kind !== 'sketch') continue;
      const angle = numDim(node.angle, params, 360);
      const { terminalIdx, rot, at } = foldTransformChain(i);
      const { id, suffix } = lookSuffixFor(terminalIdx);
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);

      if (node.axis !== 'x') {
        const dome = tryDetectDomeLoop(skNode, params);
        if (dome) {
          const wallArg = dome.wall !== undefined ? ` wall=${fmtNum(dome.wall)}` : '';
          const angleArg = Math.abs(angle - 360) > 1e-4 ? ` angle=${fmtNum(angle)}` : '';
          lines.push(`dome ${id} r=${fmtNum(dome.r)}${wallArg}${angleArg}${transformSuffix(rot, at)}${suffix}`);
          continue;
        }
      }

      // Recognize full torus emitted by compiler (`circle` at `[R, 0]` revolved 360°)
      if (skNode.profile === 'circle' && Math.abs(angle - 360) < 1e-4) {
        const majorR = numDim(skNode.center[0], params, 0);
        const cy = numDim(skNode.center[1], params, 0);
        const minorR = numDim(skNode.radius, params, 0);
        if (majorR > minorR && minorR > 0 && Math.abs(cy) < 1e-6) {
          const revAxis = detectRevolveAxis(skNode.plane);
          lines.push(`torus ${id} R=${fmtNum(majorR)} r=${fmtNum(minorR)} axis=${revAxis}${transformSuffix(rot, at)}${suffix}`);
          continue;
        }
      }

      const skId = `sk_${sketchSeq++}`;
      const plane = skNode.plane;
      const planeSpec = detectPlaneSpec(plane);
      const origin: [number, number, number] = plane ? [plane.origin[0], plane.origin[1], plane.origin[2]] : [0, 0, 0];
      const atArg = !isZeroVec3(origin) ? ` at=${fmtVec3(origin)}` : '';
      const rotArg = !isZeroVec3(planeSpec.rot) ? ` rot=${fmtVec3(planeSpec.rot)}` : '';
      lines.push(`sketch ${skId} on ${planeSpec.planeName}${atArg}${rotArg}:`);
      lines.push(...emitSketchPrimitiveLines(skNode, params));
      const axis = node.axis === 'x' ? 'x' : 'y';
      lines.push(`revolve ${id} from ${skId} axis=${axis} angle=${fmtNum(angle)}${transformSuffix(rot, at)}${suffix}`);
      continue;
    }

    if (node.kind === 'loft') {
      const { terminalIdx, rot, at } = foldTransformChain(i);
      const { id, suffix } = lookSuffixFor(terminalIdx);
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);

      const sectionIds: string[] = [];
      for (const sec of node.sections) {
        const skNode = nodes[sec.sketch];
        if (!skNode || skNode.kind !== 'sketch') continue;
        const skId = `sk_${sketchSeq++}`;
        sectionIds.push(skId);
        const z = numDim(sec.z, params, 0);
        const atArg = Math.abs(z) > 1e-6 ? ` at=[0, 0, ${fmtNum(z)}]` : '';
        lines.push(`sketch ${skId} on xy${atArg}:`);
        lines.push(...emitSketchPrimitiveLines(skNode, params));
      }
      if (sectionIds.length >= 2) {
        const smoothArg = node.smooth === false ? ' smooth=false' : ' smooth=true';
        lines.push(`loft ${id} from [${sectionIds.join(', ')}]${smoothArg}${transformSuffix(rot, at)}${suffix}`);
      }
      continue;
    }

    if (node.kind === 'sweep-curve') {
      const skNode = nodes[node.sketch];
      if (!skNode || skNode.kind !== 'sketch') continue;
      const { terminalIdx, rot, at } = foldTransformChain(i);
      const { id, suffix } = lookSuffixFor(terminalIdx);
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);

      const rawPts3 = node.path.controlPoints;
      const innerHoleR = skNode.profile === 'circle' ? tryDetectConcentricHoleRadius(skNode, params) : null;
      if (skNode.profile === 'circle' && innerHoleR !== null && rawPts3.length >= 2) {
        const outerR = numDim(skNode.radius, params, 5);
        const wall = outerR - innerHoleR;
        if (wall > 0 && outerR > wall + 0.1 - 1e-5) {
          const filleted = tryDecompileFilletedPolylinePath(node.path);
          const isSmoothCubic =
            !filleted &&
            node.path.degree === 3 &&
            (rawPts3.length - 1) % 3 === 0 &&
            rawPts3.length >= 4 &&
            node.path.weights.every((w) => Math.abs(w - 1) < 1e-6);
          const pts3 = filleted
            ? filleted.points
            : isSmoothCubic
              ? rawPts3.filter((_, idx) => idx % 3 === 0)
              : rawPts3;
          const pathOptArg = filleted
            ? ` corner_r=${fmtNum(filleted.cornerR)}`
            : isSmoothCubic
              ? ' smooth=true'
              : '';
          const ptsStr = pts3.map(([x, y, z]) => `[${fmtNum(x)}, ${fmtNum(y)}, ${fmtNum(z)}]`).join(', ');
          lines.push(
            `pipe ${id} path=[${ptsStr}] r=${fmtNum(outerR)} wall=${fmtNum(wall)}${pathOptArg}${transformSuffix(rot, at)}${suffix}`,
          );
          continue;
        }
      }

      const profId = `sk_${sketchSeq++}`;
      const profPlane = skNode.plane;
      const profPlaneSpec = detectPlaneSpec(profPlane);
      const profOrigin: [number, number, number] = profPlane
        ? [profPlane.origin[0], profPlane.origin[1], profPlane.origin[2]]
        : [0, 0, 0];
      const profAtArg = !isZeroVec3(profOrigin) ? ` at=${fmtVec3(profOrigin)}` : '';
      const profRotArg = !isZeroVec3(profPlaneSpec.rot) ? ` rot=${fmtVec3(profPlaneSpec.rot)}` : '';
      lines.push(`sketch ${profId} on ${profPlaneSpec.planeName}${profAtArg}${profRotArg}:`);
      lines.push(...emitSketchPrimitiveLines(skNode, params));

      if (rawPts3.length >= 2) {
        const pathId = `sk_${sketchSeq++}`;
        const filleted = tryDecompileFilletedPolylinePath(node.path);
        const openSpline = !filleted ? tryDecompileOpenPlanarSplinePath(node.path) : null;
        if (openSpline) {
          const pathAtArg = !isZeroVec3(openSpline.origin) ? ` at=${fmtVec3(openSpline.origin)}` : '';
          const pathRotArg = !isZeroVec3(openSpline.rot) ? ` rot=${fmtVec3(openSpline.rot)}` : '';
          lines.push(`sketch ${pathId} on ${openSpline.planeName}${pathAtArg}${pathRotArg}:`);
          lines.push(...emitSketchPrimitiveLines(openSpline.sketchNode, params));
        } else {
          const isSmoothCubic =
            !filleted &&
            node.path.degree === 3 &&
            (rawPts3.length - 1) % 3 === 0 &&
            rawPts3.length >= 4 &&
            node.path.weights.every((w) => Math.abs(w - 1) < 1e-6);
          const pts3 = filleted
            ? filleted.points
            : isSmoothCubic
              ? rawPts3.filter((_, idx) => idx % 3 === 0)
              : rawPts3;
          const spanX = Math.max(...pts3.map((p) => p[0])) - Math.min(...pts3.map((p) => p[0]));
          const spanY = Math.max(...pts3.map((p) => p[1])) - Math.min(...pts3.map((p) => p[1]));
          const spanZ = Math.max(...pts3.map((p) => p[2])) - Math.min(...pts3.map((p) => p[2]));
          const pathOptArg = filleted
            ? ` corner_r=${fmtNum(filleted.cornerR)}`
            : isSmoothCubic
              ? ' smooth=true'
              : '';
          if (Math.min(spanX, spanY, spanZ) > 1e-4) {
            lines.push(`sketch ${pathId} on xy:`);
            lines.push(`  path [${pts3.map(([x, y, z]) => `[${fmtNum(x)}, ${fmtNum(y)}, ${fmtNum(z)}]`).join(', ')}]${pathOptArg}`);
          } else {
            let pathPlane: 'xy' | 'xz' | 'yz' = 'xy';
            let pathOrigin: [number, number, number] = [0, 0, 0];
            let pts2: [number, number][];
            if (spanZ <= spanX && spanZ <= spanY) {
              pathPlane = 'xy';
              pathOrigin = [0, 0, pts3[0][2]];
              pts2 = pts3.map((p) => [p[0], p[1]]);
            } else if (spanY <= spanX && spanY <= spanZ) {
              pathPlane = 'xz';
              pathOrigin = [0, pts3[0][1], 0];
              pts2 = pts3.map((p) => [p[0], p[2]]);
            } else {
              pathPlane = 'yz';
              pathOrigin = [pts3[0][0], 0, 0];
              pts2 = pts3.map((p) => [p[1], p[2]]);
            }
            const pathAtArg = !isZeroVec3(pathOrigin) ? ` at=${fmtVec3(pathOrigin)}` : '';
            lines.push(`sketch ${pathId} on ${pathPlane}${pathAtArg}:`);
            lines.push(`  path [${pts2.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ')}]${pathOptArg}`);
          }
        }
        lines.push(`sweep ${id} profile=${profId} path=${pathId}${transformSuffix(rot, at)}${suffix}`);
      }
      continue;
    }

    if (node.kind === 'draft') {
      const parentId = bodyIdOfNode.get(node.parent.node);
      if (!parentId) continue;
      const pullAxis = typeof node.pull === 'string'
        ? (node.pull.replace(/^-/, '') as 'x' | 'y' | 'z')
        : 'z';
      const axisArg = pullAxis !== 'z' ? ` axis=${pullAxis}` : '';
      lines.push(`draft ${parentId} angle=${fmtNum(node.angle)}${axisArg}`);
      emitTrailingTransformIfNeeded(parentId, i);
      continue;
    }

    if (node.kind === 'mirror') {
      const parentId = bodyIdOfNode.get(node.parent.node);
      if (!parentId) continue;
      const { terminalIdx, rot, at } = foldTransformChain(i);
      const { id, suffix } = lookSuffixFor(terminalIdx);
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);
      const plane = typeof node.plane === 'string' ? node.plane : 'xz';
      lines.push(`mirror ${id} from ${parentId} across ${plane}${transformSuffix(rot, at)}${suffix}`);
      continue;
    }

    if (node.kind === 'union' || node.kind === 'intersect') {
      const leftId = bodyIdOfNode.get(node.left.node);
      const rightId = bodyIdOfNode.get(node.right.node);
      if (!leftId || !rightId) continue;
      const { terminalIdx, rot, at } = foldTransformChain(i);
      const { id, suffix } = lookSuffixFor(terminalIdx);
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);
      lines.push(`${node.kind} ${leftId} ${rightId} as ${id}`);
      const tSuffix = transformSuffix(rot, at);
      if (tSuffix || suffix) {
        lines.push(`transform ${id}${tSuffix}${suffix}`);
      }
      continue;
    }

    if (node.kind === 'difference') {
      const parentId = bodyIdOfNode.get(node.parent.node);
      const toolId = bodyIdOfNode.get(node.tool.node);
      if (!parentId || !toolId) continue;
      const { terminalIdx, rot, at } = foldTransformChain(i);
      const { id, suffix } = lookSuffixFor(terminalIdx);
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);
      lines.push(`subtract ${parentId} ${toolId} as ${id}`);
      const tSuffix = transformSuffix(rot, at);
      if (tSuffix || suffix) {
        lines.push(`transform ${id}${tSuffix}${suffix}`);
      }
      continue;
    }

    if (node.kind === 'fillet') {
      const parentId = bodyIdOfNode.get(node.parent.node);
      if (!parentId) continue;
      const r = numDim(node.radius, params, 1);
      lines.push(`fillet ${parentId} r=${fmtNum(r)}`);
      emitTrailingTransformIfNeeded(parentId, i);
      continue;
    }

    if (node.kind === 'chamfer') {
      const parentId = bodyIdOfNode.get(node.parent.node);
      if (!parentId) continue;
      const d = numDim(node.distance, params, 1);
      lines.push(`chamfer ${parentId} d=${fmtNum(d)}`);
      emitTrailingTransformIfNeeded(parentId, i);
      continue;
    }

    if (node.kind === 'shell') {
      const parentId = bodyIdOfNode.get(node.parent.node);
      if (!parentId) continue;
      const thickness = numDim(node.thickness, params, 1);
      const openDirs: string[] = [];
      if (node.open && node.open.length > 0) {
        const probeDoc = prefixDoc(doc, node.parent.node + 1);
        const probeEval = evaluateDoc(probeDoc, 1);
        const parentKey = bodyKey(node.parent, probeDoc.nodes);
        const parentBody = probeEval.ok ? probeEval.bodies.find((b) => b.key === parentKey) : undefined;
        if (parentBody) {
          for (const faceName of node.open) {
            const face = parentBody.mesh.faces.find((f) => f.name === faceName);
            if (!face?.normal) continue;
            let bestDir: string | undefined;
            let bestDot = 0.55;
            for (const [dirName, dirVec] of SHELL_DIR_NAMES) {
              const d = dot3(face.normal, dirVec);
              if (d > bestDot) {
                bestDot = d;
                bestDir = dirName;
              }
            }
            if (bestDir && !openDirs.includes(bestDir)) openDirs.push(bestDir);
          }
        }
      }
      const openArg = openDirs.length === 0
        ? ' open=none'
        : openDirs.length === 1
          ? ` open=${openDirs[0]}`
          : ` open=[${openDirs.join(', ')}]`;
      lines.push(`shell ${parentId} t=${fmtNum(thickness)}${openArg}`);
      emitTrailingTransformIfNeeded(parentId, i);
      continue;
    }

    if (node.kind === 'hole') {
      const parentId = bodyIdOfNode.get(node.parent.node);
      if (!parentId) continue;
      const r = numDim(node.radius, params, 2);
      const axis = node.axis ?? 'z';
      const c0 = numDim(node.center[0], params, 0);
      const c1 = numDim(node.center[1], params, 0);
      const at: [number, number, number] = axis === 'x'
        ? [0, c0, c1]
        : axis === 'y'
          ? [c0, 0, c1]
          : [c0, c1, 0];
      const parts = [`hole ${parentId} d=${fmtNum(r * 2)}`];
      if (node.to === 'through' || node.depth === undefined) {
        parts.push('through=true');
      } else {
        parts.push(`depth=${fmtNum(numDim(node.depth, params, 10))}`);
      }
      parts.push(`at=${fmtVec3(at)}`);
      if (axis !== 'z') parts.push(`axis=${axis}`);
      if (node.side) parts.push(`side=${node.side}`);
      if (node.counterbore) {
        parts.push(`cb_d=${fmtNum(numDim(node.counterbore.diameter, params, r * 3))}`);
        parts.push(`cb_depth=${fmtNum(numDim(node.counterbore.depth, params, 2))}`);
      }
      lines.push(parts.join(' '));
      emitTrailingTransformIfNeeded(parentId, i);
      continue;
    }

    if (node.kind === 'translate') {
      const parentId = bodyIdOfNode.get(node.parent.node);
      if (!parentId) continue;
      const at: [number, number, number] = [
        numDim(node.offset[0], params),
        numDim(node.offset[1], params),
        numDim(node.offset[2], params),
      ];
      const aSuffix = appearanceSuffixFor(i);
      if (!isZeroVec3(at) || aSuffix) {
        lines.push(`transform ${parentId}${transformSuffix([0, 0, 0], at)}${aSuffix}`);
      }
      bodyIdOfNode.set(i, parentId);
      continue;
    }

    if (node.kind === 'rotate' && !node.axisVector) {
      const parentId = bodyIdOfNode.get(node.parent.node);
      if (!parentId) continue;
      const rot: [number, number, number] = [
        node.axis === 'x' ? node.angle : 0,
        node.axis === 'y' ? node.angle : 0,
        node.axis === 'z' ? node.angle : 0,
      ];
      const aSuffix = appearanceSuffixFor(i);
      if (!isZeroVec3(rot) || aSuffix) {
        lines.push(`transform ${parentId}${transformSuffix(rot, [0, 0, 0])}${aSuffix}`);
      }
      bodyIdOfNode.set(i, parentId);
      continue;
    }

    if (node.kind === 'linear-pattern') {
      const parentId = bodyIdOfNode.get(node.parent.node);
      if (!parentId) continue;
      const { terminalIdx, rot, at } = foldTransformChain(i);
      const { id, suffix } = lookSuffixFor(terminalIdx);
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);
      const spacing = numDim(node.spacing, params, 10);
      const dir: [number, number, number] = node.direction
        ? [node.direction[0], node.direction[1], node.direction[2]]
        : node.axis === 'x'
          ? [1, 0, 0]
          : node.axis === 'y'
            ? [0, 1, 0]
            : [0, 0, 1];
      const step: [number, number, number] = [dir[0] * spacing, dir[1] * spacing, dir[2] * spacing];
      const sepArg = node.result === 'separate' ? ' separate=true' : '';
      lines.push(`pattern ${id} from ${parentId} linear count=${node.count} step=${fmtVec3(step)}${sepArg}${transformSuffix(rot, at)}${suffix}`);
      continue;
    }

    if (node.kind === 'circular-pattern') {
      const parentId = bodyIdOfNode.get(node.parent.node);
      if (!parentId) continue;
      const { terminalIdx, rot, at } = foldTransformChain(i);
      const { id, suffix } = lookSuffixFor(terminalIdx);
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);
      const axis = node.axis ?? 'z';
      const inferredSpan = node.span ?? Math.round(node.angle * node.count * 1e6) / 1e6;
      const span = Math.abs(inferredSpan - 360) < 1e-3 ? 360 : inferredSpan;
      const centerArg = node.pivot
        ? ` center=${fmtVec3([numDim(node.pivot[0], params), numDim(node.pivot[1], params), numDim(node.pivot[2], params)])}`
        : '';
      lines.push(
        `pattern ${id} from ${parentId} circular count=${node.count} axis=${axis} angle=${fmtNum(span)}${centerArg}${transformSuffix(rot, at)}${suffix}`,
      );
      continue;
    }
  }

  // 5. Assembly mates (emit when both referenced parts match emitted IDs or part prefixes)
  if (doc.mates && doc.mates.length > 0) {
    const mateLines: string[] = [];
    for (const m of doc.mates) {
      const partA = usedIds.has(m.a.part) ? m.a.part : partPrefixToBodyId.get(m.a.part);
      const partB = usedIds.has(m.b.part) ? m.b.part : partPrefixToBodyId.get(m.b.part);
      if (!partA || !partB || partA === partB) continue;
      const barocadKind = m.expressions?.barocadKind
        ?? (m.kind === 'fastened'
          ? 'fastened'
          : m.kind === 'cylindrical'
            ? 'cylindrical'
            : m.kind === 'gear'
              ? 'gear'
              : m.kind === 'concentric'
                ? 'revolute'
                : 'slider');
      const parts = [`mate ${m.id} ${barocadKind} ${partA} ${partB}`];
      if (barocadKind === 'gear') {
        const rawRatio = m.expressions?.ratio !== undefined
          ? Number(m.expressions.ratio)
          : m.ratio !== undefined
            ? (m.reverse ? 1 : -1) * m.ratio
            : undefined;
        if (rawRatio !== undefined && Number.isFinite(rawRatio) && Math.abs(rawRatio) > 1e-9) {
          parts.push(`ratio=${fmtNum(rawRatio)}`);
        }
      }
      const axisMatch = m.a.face.match(/^axis:(x|y|z)$/);
      if (axisMatch) parts.push(`axis=${axisMatch[1]}`);
      if (m.a.at?.offset) parts.push(`at=${fmtVec3(m.a.at.offset)}`);
      if (m.expressions?.limitsMin !== undefined && m.expressions?.limitsMax !== undefined) {
        parts.push(`limits=[${fmtNum(Number(m.expressions.limitsMin))}, ${fmtNum(Number(m.expressions.limitsMax))}]`);
      }
      mateLines.push(parts.join(' '));
    }
    if (mateLines.length > 0) {
      lines.push('');
      lines.push(...mateLines);
    }
  }

  // 6. Simulation study
  if (doc.simulation) {
    const sim = doc.simulation;
    const matMap: Record<string, string> = {
      'steel-a36': 'steel',
      'stainless-304': 'steel',
      'aluminum-6061': 'aluminum',
      'titanium-ti6al4v': 'titanium',
      abs: 'abs',
    };
    const validFaces = new Set(['top', 'bottom', 'front', 'back', 'left', 'right']);
    const studyLines: string[] = [];
    if (matMap[sim.material]) studyLines.push(`  material ${matMap[sim.material]}`);
    for (const fix of sim.fixedFaces) {
      if (validFaces.has(fix.face)) studyLines.push(`  fix ${fix.face}`);
    }
    const dirVecMap: Record<string, [number, number, number]> = {
      '+x': [1, 0, 0],
      '-x': [-1, 0, 0],
      '+y': [0, 1, 0],
      '-y': [0, -1, 0],
      '+z': [0, 0, 1],
      '-z': [0, 0, -1],
    };
    for (const ld of sim.loads) {
      if (validFaces.has(ld.target.face) && Number.isFinite(ld.magnitudeN) && ld.magnitudeN > 0) {
        const dirVec = dirVecMap[ld.direction];
        const dirArg = dirVec ? ` dir=${fmtVec3(dirVec)}` : '';
        studyLines.push(`  load ${fmtNum(ld.magnitudeN)} on ${ld.target.face}${dirArg}`);
      }
    }
    if (studyLines.length > 0) {
      lines.push('');
      lines.push('study primary:');
      lines.push(...studyLines);
    }
  }

  return `${lines.join('\n').trimEnd()}\n`;
}
