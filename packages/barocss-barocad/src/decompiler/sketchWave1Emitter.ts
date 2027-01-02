import type { LoopSegment, SketchNode } from '@barocss/cad-model/doc';
import { emitPlanarCubicCurveOrSplineLines, tryEmitMixedCurveChainLines } from './sketchChainEmitter.js';
import { cross3, dot3, fmtNum, numDim } from './transformFolding.js';

function formatCenterArgs(cx: number, cy: number): string {
  return Math.abs(cx) > 1e-6 || Math.abs(cy) > 1e-6 ? ` cx=${fmtNum(cx)} cy=${fmtNum(cy)}` : '';
}

function formatRotArg(rotDeg: number): string {
  const norm = ((((rotDeg + 180) % 360) + 360) % 360) - 180;
  return Math.abs(norm) > 1e-5 && Math.abs(Math.abs(norm) - 180) > 1e-5 ? ` rot=${fmtNum(norm)}` : '';
}

export function formatSlotPrimitiveLine(
  slot: { readonly a: readonly [number, number]; readonly b: readonly [number, number]; readonly r: number },
  prefix = '  ',
): string {
  const { a, b, r } = slot;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  const cx = (a[0] + b[0]) / 2;
  const cy = (a[1] + b[1]) / 2;
  const centerArgs = formatCenterArgs(cx, cy);
  if (Math.abs(dy) <= 1e-6) {
    return `${prefix}slot w=${fmtNum(len + 2 * r)} h=${fmtNum(2 * r)}${centerArgs}`;
  }
  if (Math.abs(dx) <= 1e-6) {
    return `${prefix}slot w=${fmtNum(2 * r)} h=${fmtNum(len + 2 * r)}${centerArgs}`;
  }
  const rotDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  return `${prefix}slot w=${fmtNum(len + 2 * r)} h=${fmtNum(2 * r)}${centerArgs} rot=${fmtNum(rotDeg)}`;
}

export function tryDetectRotatedEllipseLoop(
  segments: readonly LoopSegment[],
  params: Readonly<Record<string, number>>,
): { rx: number; ry: number; cx: number; cy: number; rotDeg: number } | null {
  if (segments.length !== 4) return null;
  if (
    !segments.every(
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
  const segs = segments as readonly Extract<LoopSegment, { kind: 'nurbs' }>[];
  const pts = segs.map((s): [number, number] => [
    numDim(s.controlPoints[0][0], params),
    numDim(s.controlPoints[0][1], params),
  ]);
  const [p0, p1, p2, p3] = pts;
  const cx = (p0[0] + p2[0]) / 2;
  const cy = (p0[1] + p2[1]) / 2;
  const ux = p0[0] - cx;
  const uy = p0[1] - cy;
  const vx = p1[0] - cx;
  const vy = p1[1] - cy;
  const rx = Math.hypot(ux, uy);
  const ry = Math.hypot(vx, vy);
  if (!(rx > 1e-6 && ry > 1e-6)) return null;
  const tol = 1e-3 * Math.max(1, rx, ry);
  if (
    Math.hypot(p2[0] - (cx - ux), p2[1] - (cy - uy)) > tol ||
    Math.hypot(p3[0] - (cx - vx), p3[1] - (cy - vy)) > tol ||
    Math.abs(ux * vx + uy * vy) > tol * Math.max(rx, ry) ||
    ux * vy - uy * vx <= 0
  ) {
    return null;
  }
  const mid0: [number, number] = [
    numDim(segs[0].controlPoints[1][0], params),
    numDim(segs[0].controlPoints[1][1], params),
  ];
  if (Math.hypot(mid0[0] - (cx + ux + vx), mid0[1] - (cy + uy + vy)) > tol) {
    return null;
  }
  const rotDeg = (Math.atan2(uy, ux) * 180) / Math.PI;
  return { rx, ry, cx, cy, rotDeg };
}

export function tryDetectSlotSegments(
  segments: readonly LoopSegment[],
  params: Readonly<Record<string, number>>,
): { a: [number, number]; b: [number, number]; r: number } | null {
  if (segments.length !== 4) return null;
  const kinds = segments.map((s) => s.kind);
  const offset = kinds[0] === 'line' && kinds[1] === 'arc' && kinds[2] === 'line' && kinds[3] === 'arc'
    ? 0
    : kinds[0] === 'arc' && kinds[1] === 'line' && kinds[2] === 'arc' && kinds[3] === 'line'
      ? 1
      : -1;
  if (offset < 0) return null;
  const s0 = segments[offset];
  const s1 = segments[(offset + 1) % 4] as Extract<LoopSegment, { kind: 'arc' }>;
  const s2 = segments[(offset + 2) % 4];
  const s3 = segments[(offset + 3) % 4] as Extract<LoopSegment, { kind: 'arc' }>;
  if (s1.direction !== s3.direction) return null;
  const c1: [number, number] = [numDim(s1.center[0], params), numDim(s1.center[1], params)];
  const c3: [number, number] = [numDim(s3.center[0], params), numDim(s3.center[1], params)];
  const p0: [number, number] = [numDim(s0.start[0], params), numDim(s0.start[1], params)];
  const p1: [number, number] = [numDim(s1.start[0], params), numDim(s1.start[1], params)];
  const p2: [number, number] = [numDim(s2.start[0], params), numDim(s2.start[1], params)];
  const p3: [number, number] = [numDim(s3.start[0], params), numDim(s3.start[1], params)];
  const r1 = Math.hypot(p1[0] - c1[0], p1[1] - c1[1]);
  const r1b = Math.hypot(p2[0] - c1[0], p2[1] - c1[1]);
  const r3 = Math.hypot(p3[0] - c3[0], p3[1] - c3[1]);
  const r3b = Math.hypot(p0[0] - c3[0], p0[1] - c3[1]);
  const r = (r1 + r3) / 2;
  const tol = 1e-3 * Math.max(1, r);
  if (!(r > 1e-6) || Math.abs(r1 - r) > tol || Math.abs(r1b - r) > tol || Math.abs(r3 - r) > tol || Math.abs(r3b - r) > tol) {
    return null;
  }
  // Both arcs must be 180-degree semicircles: midpoints of chords coincide with centers.
  if (
    Math.hypot((p1[0] + p2[0]) / 2 - c1[0], (p1[1] + p2[1]) / 2 - c1[1]) > tol ||
    Math.hypot((p3[0] + p0[0]) / 2 - c3[0], (p3[1] + p0[1]) / 2 - c3[1]) > tol
  ) {
    return null;
  }
  const ax = c1[0] - c3[0];
  const ay = c1[1] - c3[1];
  const axisLen = Math.hypot(ax, ay);
  if (!(axisLen > 1e-5)) return null;
  // Straight edges must be parallel to c3 -> c1.
  const e0x = p1[0] - p0[0];
  const e0y = p1[1] - p0[1];
  if (Math.abs(e0x * ay - e0y * ax) > tol * Math.max(axisLen, 1)) return null;
  return { a: c3, b: c1, r };
}

export function tryDetectAnyRoundedRectFromCorners(
  points: readonly [number, number][],
  cornerR: number,
): { w: number; h: number; r: number; cx: number; cy: number; rotDeg: number } | null {
  if (points.length !== 4 || !(cornerR > 0)) return null;
  const [p0, p1, p2, p3] = points;
  const e0x = p1[0] - p0[0];
  const e0y = p1[1] - p0[1];
  const e1x = p2[0] - p1[0];
  const e1y = p2[1] - p1[1];
  const w = Math.hypot(e0x, e0y);
  const h = Math.hypot(e1x, e1y);
  if (!(w > 1e-6 && h > 1e-6) || cornerR >= Math.min(w, h) / 2 - 1e-4) return null;
  const tol = 1e-3 * Math.max(1, w, h);
  if (
    Math.abs(e0x * e1x + e0y * e1y) > tol * Math.max(w, h) ||
    Math.hypot(p3[0] - (p0[0] + e1x), p3[1] - (p0[1] + e1y)) > tol
  ) {
    return null;
  }
  const cx = (p0[0] + p2[0]) / 2;
  const cy = (p0[1] + p2[1]) / 2;
  const cross = e0x * e1y - e0y * e1x;
  let outW = cross >= 0 ? w : h;
  let outH = cross >= 0 ? h : w;
  let rotDeg = cross >= 0
    ? (Math.atan2(e0y, e0x) * 180) / Math.PI
    : (Math.atan2(e1y, e1x) * 180) / Math.PI;
  // Normalize to (-90, 90] by swapping (w, h) across 90-degree shifts so rotated rects decompile canonically.
  rotDeg = ((((rotDeg + 180) % 360) + 360) % 360) - 180;
  if (rotDeg > 90 + 1e-5) {
    rotDeg -= 90;
    [outW, outH] = [outH, outW];
  } else if (rotDeg <= -90 + 1e-5) {
    rotDeg += 90;
    [outW, outH] = [outH, outW];
  }
  return { w: outW, h: outH, r: cornerR, cx, cy, rotDeg };
}

function fmtEqBound(v: number): string {
  if (!Number.isFinite(v) || Math.abs(v) <= 1e-12) return '0';
  const halfSteps = Math.round((v / Math.PI) * 2);
  if (halfSteps !== 0 && Math.abs(v - (halfSteps * Math.PI) / 2) <= 1e-11 * Math.max(1, Math.abs(v))) {
    if (halfSteps % 2 === 0) {
      const k = halfSteps / 2;
      if (k === 1) return 'PI';
      if (k === -1) return '-PI';
      return `${k}*PI`;
    }
    if (halfSteps === 1) return 'PI/2';
    if (halfSteps === -1) return '-PI/2';
    return `${halfSteps}*PI/2`;
  }
  const rounded = Number(v.toPrecision(12));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

export function formatExactNurbsCurveSpec(curve: {
  readonly degree: number;
  readonly knots: readonly number[];
  readonly controlPoints: readonly (readonly [number, number, number])[];
  readonly weights: readonly number[];
}): string {
  const fmtExact = (v: number): string => {
    if (!Number.isFinite(v) || Math.abs(v) < 1e-15 || Object.is(v, -0)) return '0';
    return String(v);
  };
  const ptsStr = `[${curve.controlPoints.map((p) => `[${fmtExact(p[0])}, ${fmtExact(p[1])}, ${fmtExact(p[2])}]`).join(', ')}]`;
  const knotsStr = `[${curve.knots.map(fmtExact).join(', ')}]`;
  const hasNonUnitWeights = curve.weights.some((w) => Math.abs(w - 1) > 1e-12);
  const wArg = hasNonUnitWeights ? `, weights=[${curve.weights.map(fmtExact).join(', ')}]` : '';
  return `nurbs(pts=${ptsStr}, knots=${knotsStr}, degree=${curve.degree}${wArg})`;
}

export function emitEquationCurveLine(
  sk: Extract<SketchNode, { profile: 'equation-curve' }>,
  params: Readonly<Record<string, number>>,
): string {
  const unitArg = sk.rangeUnit !== undefined ? ` unit=${sk.rangeUnit}` : '';
  const closeArg = sk.close !== undefined ? ` close=${sk.close}` : '';
  const samplesArg = sk.samples !== undefined ? ` samples=${sk.samples}` : '';
  if (sk.mode === 'parametric') {
    const tMin = numDim(sk.tMin, params, 0);
    const tMax = numDim(sk.tMax, params, Math.PI * 2);
    return `  equation_curve x="${sk.xExpr ?? ''}" y="${sk.yExpr}" t=[${fmtEqBound(tMin)}, ${fmtEqBound(tMax)}]${unitArg}${closeArg}${samplesArg}`;
  }
  const xMin = numDim(sk.xMin, params, 0);
  const xMax = numDim(sk.xMax, params, 10);
  return `  equation_curve y="${sk.yExpr}" x=[${fmtEqBound(xMin)}, ${fmtEqBound(xMax)}]${unitArg}${closeArg}${samplesArg}`;
}

function evalBSpline3D(
  degree: number,
  knots: readonly number[],
  controlPoints: readonly (readonly [number, number, number])[],
  weights: readonly number[],
  u: number,
): [number, number, number] {
  const n = controlPoints.length - 1;
  const p = degree;
  let span = p;
  if (u >= knots[n + 1]) {
    span = n;
  } else {
    let low = p;
    let high = n + 1;
    let mid = Math.floor((low + high) / 2);
    while (u < knots[mid] || u >= knots[mid + 1]) {
      if (u < knots[mid]) high = mid;
      else low = mid;
      mid = Math.floor((low + high) / 2);
      if (low >= high) break;
    }
    span = mid;
  }
  const d: [number, number, number, number][] = [];
  for (let j = 0; j <= p; j++) {
    const idx = Math.max(0, Math.min(n, span - p + j));
    const w = weights[idx] ?? 1;
    const cp = controlPoints[idx];
    d.push([cp[0] * w, cp[1] * w, cp[2] * w, w]);
  }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const denom = knots[span + 1 + j - r] - knots[span - p + j];
      const alpha = Math.abs(denom) > 1e-12 ? (u - knots[span - p + j]) / denom : 0;
      const a = d[j - 1];
      const b = d[j];
      d[j] = [
        (1 - alpha) * a[0] + alpha * b[0],
        (1 - alpha) * a[1] + alpha * b[1],
        (1 - alpha) * a[2] + alpha * b[2],
        (1 - alpha) * a[3] + alpha * b[3],
      ];
    }
  }
  const res = d[p];
  const invW = Math.abs(res[3]) > 1e-12 ? 1 / res[3] : 1;
  return [res[0] * invW, res[1] * invW, res[2] * invW];
}

export function sampleNurbsCurve3D(
  curve: {
    readonly degree: number;
    readonly knots: readonly number[];
    readonly controlPoints: readonly (readonly [number, number, number])[];
    readonly weights: readonly number[];
  },
  sampleCount: number,
): [number, number, number][] {
  const u0 = curve.knots[curve.degree] ?? 0;
  const u1 = curve.knots[curve.controlPoints.length] ?? 1;
  const pts: [number, number, number][] = [];
  for (let i = 0; i < sampleCount; i++) {
    const u = u0 + ((u1 - u0) * i) / Math.max(1, sampleCount - 1);
    pts.push(evalBSpline3D(curve.degree, curve.knots, curve.controlPoints, curve.weights, u));
  }
  return pts;
}

export function emitCurveSketchLine(
  sk: Extract<SketchNode, { profile: 'curve' }>,
  params: Readonly<Record<string, number>>,
): string[] {
  const c0 = sk.curves[0];
  if (!c0 || c0.controlPoints.length < 2) return ['  path [[0, 0], [10, 0]]'];
  const cps3: [number, number, number][] = c0.controlPoints.map(([x, y, z]) => [
    numDim(x, params),
    numDim(y, params),
    numDim(z, params),
  ]);
  const plane = sk.plane;
  const origin: [number, number, number] = plane ? [plane.origin[0], plane.origin[1], plane.origin[2]] : [0, 0, 0];
  const rawN: [number, number, number] = plane ? [plane.normal[0], plane.normal[1], plane.normal[2]] : [0, 0, 1];
  const nLen = Math.hypot(rawN[0], rawN[1], rawN[2]) || 1;
  const nUnit: [number, number, number] = [rawN[0] / nLen, rawN[1] / nLen, rawN[2] / nLen];
  const isOffPlane = cps3.some(
    (p) => Math.abs(dot3([p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]], nUnit)) > 1e-4,
  );
  const isPiecewiseCubic =
    c0.degree === 3 &&
    cps3.length >= 4 &&
    (cps3.length - 1) % 3 === 0 &&
    c0.weights.every((w) => Math.abs(w - 1) < 1e-6) &&
    c0.knots.length === cps3.length + 4 &&
    c0.knots.slice(4, -4).every((k, idx, arr) => idx % 3 !== 0 || (arr[idx + 1] === k && arr[idx + 2] === k));
  if (isOffPlane || (!isPiecewiseCubic && sk.closed !== true)) {
    return [
      `  path ${formatExactNurbsCurveSpec({
        degree: c0.degree,
        knots: c0.knots,
        controlPoints: cps3,
        weights: c0.weights,
      })}`,
    ];
  }
  const rawX: [number, number, number] = plane ? [plane.xAxis[0], plane.xAxis[1], plane.xAxis[2]] : [1, 0, 0];
  const xLen = Math.hypot(rawX[0], rawX[1], rawX[2]) || 1;
  const xUnit: [number, number, number] = [rawX[0] / xLen, rawX[1] / xLen, rawX[2] / xLen];
  const yUnit = cross3(nUnit, xUnit);
  const to2D = (p: readonly [number, number, number]): [number, number] => {
    const rel: [number, number, number] = [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
    return [dot3(rel, xUnit), dot3(rel, yUnit)];
  };
  if (isPiecewiseCubic) {
    const spanCount = (cps3.length - 1) / 3;
    const spans = Array.from({ length: spanCount }, (_, s) => ({
      p0: to2D(cps3[s * 3]),
      c1: to2D(cps3[s * 3 + 1]),
      c2: to2D(cps3[s * 3 + 2]),
      p3: to2D(cps3[s * 3 + 3]),
    }));
    return emitPlanarCubicCurveOrSplineLines(spans, sk.closed === true, params);
  }
  const pts3 = sampleNurbsCurve3D(
    { degree: c0.degree, knots: c0.knots, controlPoints: cps3, weights: c0.weights },
    Math.min(48, Math.max(16, cps3.length)),
  );
  const pts2: [number, number][] = pts3.map(to2D);
  const ptsStr = pts2.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ');
  return [`  spline [${ptsStr}]${sk.closed === true ? '' : ' closed=false'}`];
}

export function emitSketchHoleLines(
  holes: readonly (readonly LoopSegment[])[] | undefined,
  params: Readonly<Record<string, number>>,
  detectRoundedPolygon: (
    sk: Extract<SketchNode, { profile: 'loop' }>,
    p: Readonly<Record<string, number>>,
  ) => { points: [number, number][]; cornerR: number } | null,
): string[] {
  if (!holes || holes.length === 0) return [];
  const out: string[] = [];
  for (const holeSegs of holes) {
    if (!holeSegs || holeSegs.length === 0) continue;
    // 1. Single full-circle arc
    if (holeSegs.length === 1 && holeSegs[0].kind === 'arc') {
      const arc = holeSegs[0];
      const cx = numDim(arc.center[0], params);
      const cy = numDim(arc.center[1], params);
      const sx = numDim(arc.start[0], params);
      const sy = numDim(arc.start[1], params);
      const r = Math.hypot(sx - cx, sy - cy);
      out.push(`  hole circle r=${fmtNum(r)}${formatCenterArgs(cx, cy)}`);
      continue;
    }
    // 2. Analytic slot
    const slot = tryDetectSlotSegments(holeSegs, params);
    if (slot) {
      out.push(formatSlotPrimitiveLine(slot, '  hole '));
      continue;
    }
    // 3. Analytic ellipse (axis-aligned or rotated)
    const ell = tryDetectRotatedEllipseLoop(holeSegs, params);
    if (ell) {
      out.push(
        `  hole ellipse rx=${fmtNum(ell.rx)} ry=${fmtNum(ell.ry)}${formatCenterArgs(ell.cx, ell.cy)}${formatRotArg(ell.rotDeg)}`,
      );
      continue;
    }
    const syntheticLoop: Extract<SketchNode, { profile: 'loop' }> = {
      kind: 'sketch',
      profile: 'loop',
      segments: [...holeSegs],
    };
    // 4. Rounded rectangle (axis-aligned or rotated) or rounded polygon
    const roundedPoly = detectRoundedPolygon(syntheticLoop, params);
    if (roundedPoly) {
      const rRect = tryDetectAnyRoundedRectFromCorners(roundedPoly.points, roundedPoly.cornerR);
      if (rRect) {
        out.push(
          `  hole rect w=${fmtNum(rRect.w)} h=${fmtNum(rRect.h)} r=${fmtNum(rRect.r)}${formatCenterArgs(rRect.cx, rRect.cy)}${formatRotArg(rRect.rotDeg)}`,
        );
      } else {
        const ptsStr = roundedPoly.points.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ');
        out.push(`  hole polygon [${ptsStr}] corner_r=${fmtNum(roundedPoly.cornerR)}`);
      }
      continue;
    }
    // 5. All-line straight polygon (or sharp rectangle)
    if (holeSegs.every((s) => s.kind === 'line') && holeSegs.length >= 3) {
      const pts: [number, number][] = holeSegs.map((s) => [numDim(s.start[0], params), numDim(s.start[1], params)]);
      if (pts.length === 4) {
        const e0x = pts[1][0] - pts[0][0];
        const e0y = pts[1][1] - pts[0][1];
        const e1x = pts[2][0] - pts[1][0];
        const e1y = pts[2][1] - pts[1][1];
        const w = Math.hypot(e0x, e0y);
        const h = Math.hypot(e1x, e1y);
        const tol = 1e-3 * Math.max(1, w, h);
        if (
          w > 1e-6 &&
          h > 1e-6 &&
          Math.abs(e0x * e1x + e0y * e1y) <= tol * Math.max(w, h) &&
          Math.hypot(pts[3][0] - (pts[0][0] + e1x), pts[3][1] - (pts[0][1] + e1y)) <= tol
        ) {
          const cx = (pts[0][0] + pts[2][0]) / 2;
          const cy = (pts[0][1] + pts[2][1]) / 2;
          const cross = e0x * e1y - e0y * e1x;
          const rotDeg = cross >= 0
            ? (Math.atan2(e0y, e0x) * 180) / Math.PI
            : (Math.atan2(e1y, e1x) * 180) / Math.PI;
          out.push(
            `  hole rect w=${fmtNum(cross >= 0 ? w : h)} h=${fmtNum(cross >= 0 ? h : w)}${formatCenterArgs(cx, cy)}${formatRotArg(rotDeg)}`,
          );
          continue;
        }
      }
      const ptsStr = pts.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ');
      out.push(`  hole polygon [${ptsStr}]`);
      continue;
    }
    // 6. General analytic curve chain (lines + arcs + cubic Beziers) via `hole:` block
    const chainLines = tryEmitMixedCurveChainLines(syntheticLoop, params);
    if (chainLines) {
      out.push('  hole:');
      for (const cl of chainLines) out.push(`  ${cl}`);
      continue;
    }
    // 7. Last resort fallback for non-cubic NURBS holes
    const ptsStr = holeSegs
      .map((s) => `[${fmtNum(numDim(s.start[0], params))}, ${fmtNum(numDim(s.start[1], params))}]`)
      .join(', ');
    if (holeSegs.length >= 3) {
      out.push(`  hole polygon [${ptsStr}]`);
    }
  }
  return out;
}
