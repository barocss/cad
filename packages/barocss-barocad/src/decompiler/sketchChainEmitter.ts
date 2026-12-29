import type { ModelNode, SweepCurvePath } from '@barocss/cad-model/doc';
import { cross3, detectPlaneSpec, dot3, fmtNum, numDim } from './transformFolding.js';

type SketchNode = Extract<ModelNode, { kind: 'sketch' }>;

function isUnitWeightNurbs(
  s: Extract<SketchNode, { profile: 'loop' }>['segments'][number],
): s is Extract<Extract<SketchNode, { profile: 'loop' }>['segments'][number], { kind: 'nurbs' }> {
  return (
    s.kind === 'nurbs' &&
    (!s.weights || s.weights.every((w) => Math.abs(w - 1) <= 1e-5)) &&
    ((s.degree === 3 && s.controlPoints.length === 4) || (s.degree === 2 && s.controlPoints.length === 3))
  );
}

export function tryEmitMixedCurveChainLines(
  sk: Extract<SketchNode, { profile: 'loop' }>,
  params: Readonly<Record<string, number>>,
): string[] | null {
  if (sk.segments.length < 1) return null;
  const hasCurve = sk.segments.some((s) => s.kind === 'arc' || s.kind === 'nurbs');
  if (!hasCurve) return null;
  for (const s of sk.segments) {
    if (s.kind === 'line' || s.kind === 'arc' || isUnitWeightNurbs(s)) continue;
    if (
      s.kind === 'nurbs' &&
      s.degree === 2 &&
      s.controlPoints.length === 3 &&
      s.weights &&
      s.weights.length === 3 &&
      Math.abs(s.weights[0] - 1) <= 1e-5 &&
      Math.abs(s.weights[2] - 1) <= 1e-5 &&
      s.weights[1] > 0.01 &&
      s.weights[1] < 100
    ) {
      continue;
    }
    return null;
  }
  const s0 = sk.segments[0];
  const out: string[] = [`  move [${fmtNum(numDim(s0.start[0], params))}, ${fmtNum(numDim(s0.start[1], params))}]`];
  const startX = numDim(s0.start[0], params);
  const startY = numDim(s0.start[1], params);
  const isClosed = sk.closed !== false;
  for (let i = 0; i < sk.segments.length; i++) {
    const seg = sk.segments[i];
    const isLast = i === sk.segments.length - 1;
    const nextStart = isLast
      ? (isClosed ? s0.start : sk.end)
      : sk.segments[i + 1].start;
    if (seg.kind === 'line') {
      const endPt = seg.end ?? nextStart;
      if (!endPt) return null;
      const ex = numDim(endPt[0], params);
      const ey = numDim(endPt[1], params);
      if (isClosed && isLast && Math.hypot(ex - startX, ey - startY) <= 1e-5) {
        continue;
      }
      out.push(`  line [${fmtNum(ex)}, ${fmtNum(ey)}]`);
    } else if (seg.kind === 'arc') {
      const endPt = seg.end ?? nextStart;
      if (!endPt) return null;
      const sx = numDim(seg.start[0], params);
      const sy = numDim(seg.start[1], params);
      const ex = numDim(endPt[0], params);
      const ey = numDim(endPt[1], params);
      const cx = numDim(seg.center[0], params);
      const cy = numDim(seg.center[1], params);
      const sxR = Number(fmtNum(sx));
      const syR = Number(fmtNum(sy));
      const exR = Number(fmtNum(ex));
      const eyR = Number(fmtNum(ey));
      const chordR = Math.hypot(exR - sxR, eyR - syR);
      if (!(chordR > 1e-5)) return null;
      const r = Math.hypot(sx - cx, sy - cy);
      if (!(r > 1e-6)) return null;
      const a0 = Math.atan2(sy - cy, sx - cx);
      const a1 = Math.atan2(ey - cy, ex - cx);
      const twoPi = Math.PI * 2;
      const sweep = seg.direction === 'cw'
        ? ((a0 - a1) % twoPi + twoPi) % twoPi
        : ((a1 - a0) % twoPi + twoPi) % twoPi;
      const large = sweep > Math.PI + 1e-5;
      const cw = seg.direction === 'cw';
      const minR = chordR / 2;
      const rSafe = r < minR ? Math.ceil(minR * 1e6) / 1e6 : r;
      out.push(`  arc to=[${fmtNum(ex)}, ${fmtNum(ey)}] r=${fmtNum(rSafe)}${cw ? ' cw=true' : ''}${large ? ' large=true' : ''}`);
    } else if (seg.degree === 2) {
      const p0x = numDim(seg.controlPoints[0][0], params);
      const p0y = numDim(seg.controlPoints[0][1], params);
      const q0x = numDim(seg.controlPoints[1][0], params);
      const q0y = numDim(seg.controlPoints[1][1], params);
      const mx = numDim(seg.controlPoints[2][0], params);
      const my = numDim(seg.controlPoints[2][1], params);
      // Invert exact C1 bi-quadratic split (from offsetSketchToXYPlane forLoft) back to its single cubic Bezier
      // so repeated loft decompile -> recompile round-trips never double segment counts.
      const next = !isLast ? sk.segments[i + 1] : undefined;
      if (isUnitWeightNurbs(seg) && next && next.kind === 'nurbs' && next.degree === 2 && isUnitWeightNurbs(next)) {
        const m2x = numDim(next.controlPoints[0][0], params);
        const m2y = numDim(next.controlPoints[0][1], params);
        const q1x = numDim(next.controlPoints[1][0], params);
        const q1y = numDim(next.controlPoints[1][1], params);
        const p1x = numDim(next.controlPoints[2][0], params);
        const p1y = numDim(next.controlPoints[2][1], params);
        if (
          Math.hypot(mx - m2x, my - m2y) <= 1e-4 &&
          Math.hypot(mx - 0.5 * (q0x + q1x), my - 0.5 * (q0y + q1y)) <= 1e-4
        ) {
          const c1x = (4 * q0x - p0x) / 3;
          const c1y = (4 * q0y - p0y) / 3;
          const c2x = (4 * q1x - p1x) / 3;
          const c2y = (4 * q1y - p1y) / 3;
          out.push(
            `  bezier c1=[${fmtNum(c1x)}, ${fmtNum(c1y)}] c2=[${fmtNum(c2x)}, ${fmtNum(c2y)}] to=[${fmtNum(p1x)}, ${fmtNum(p1y)}]`,
          );
          i++;
          continue;
        }
      }
      if (seg.weights && seg.weights.length === 3) {
        const rho = seg.weights[1] / (1 + seg.weights[1]);
        out.push(
          `  conic to=[${fmtNum(mx)}, ${fmtNum(my)}] via=[${fmtNum(q0x)}, ${fmtNum(q0y)}] rho=${fmtNum(rho)}`,
        );
      } else {
        // Exact degree elevation of a standalone non-rational quadratic Bezier [p0, q, m] to cubic [p0, c1, c2, m].
        const c1x = p0x + (2 / 3) * (q0x - p0x);
        const c1y = p0y + (2 / 3) * (q0y - p0y);
        const c2x = mx + (2 / 3) * (q0x - mx);
        const c2y = my + (2 / 3) * (q0y - my);
        out.push(
          `  bezier c1=[${fmtNum(c1x)}, ${fmtNum(c1y)}] c2=[${fmtNum(c2x)}, ${fmtNum(c2y)}] to=[${fmtNum(mx)}, ${fmtNum(my)}]`,
        );
      }
    } else {
      const c1 = seg.controlPoints[1];
      const c2 = seg.controlPoints[2];
      const p3 = seg.controlPoints[3];
      out.push(
        `  bezier c1=[${fmtNum(numDim(c1[0], params))}, ${fmtNum(numDim(c1[1], params))}] c2=[${fmtNum(numDim(c2[0], params))}, ${fmtNum(numDim(c2[1], params))}] to=[${fmtNum(numDim(p3[0], params))}, ${fmtNum(numDim(p3[1], params))}]`,
      );
    }
  }
  if (isClosed) out.push('  close');
  return out;
}

/**
 * Decompile a planar piecewise rational degree-3 `SweepCurvePath` (built from open
 * `move`/`line`/`arc`/`bezier` chains) back into exact analytic sketch commands.
 */
export function tryDecompileMixedCurveSweepPath(
  path: SweepCurvePath,
): {
  readonly planeName: 'xy' | 'xz' | 'yz';
  readonly origin: [number, number, number];
  readonly rot: [number, number, number];
  readonly lines: string[];
} | null {
  const cp = path.controlPoints;
  const w = path.weights;
  if (path.degree !== 3 || cp.length < 4 || (cp.length - 1) % 3 !== 0 || w.length !== cp.length) {
    return null;
  }
  const hasRational = w.some((wk) => Math.abs(wk - 1) > 1e-6);
  const spanCount = (cp.length - 1) / 3;
  // Require C0 multiplicity-3 interior knots so smooth splines stay on the spline path.
  const expectedKnotsLen = cp.length + 4;
  if (path.knots.length !== expectedKnotsLen) return null;
  for (let s = 1; s < spanCount; s++) {
    const k0 = path.knots[4 + (s - 1) * 3];
    const k1 = path.knots[4 + (s - 1) * 3 + 1];
    const k2 = path.knots[4 + (s - 1) * 3 + 2];
    if (Math.abs(k0 - k1) > 1e-6 || Math.abs(k1 - k2) > 1e-6) return null;
  }
  if (!hasRational) {
    // Do not steal pure smooth cubic spline sweeps (e.g. `path smooth=true` or `spline [...]`):
    // require >= 2 spans containing at least one straight line span (like `line + bezier`).
    if (spanCount < 2) return null;
    let hasLine = false;
    for (let s = 0; s < spanCount; s++) {
      const a = cp[s * 3], b = cp[s * 3 + 1], c = cp[s * 3 + 2], d = cp[s * 3 + 3];
      const dx = d[0] - a[0], dy = d[1] - a[1], dz = d[2] - a[2];
      const chord = Math.hypot(dx, dy, dz);
      if (chord <= 1e-6) return null;
      const ux = dx / chord, uy = dy / chord, uz = dz / chord;
      const offLine = (p: readonly [number, number, number]) => {
        const vx = p[0] - a[0], vy = p[1] - a[1], vz = p[2] - a[2];
        const t = vx * ux + vy * uy + vz * uz;
        return Math.hypot(vx - t * ux, vy - t * uy, vz - t * uz);
      };
      const tolL = Math.max(1e-4, chord * 1e-4);
      if (offLine(b) <= tolL && offLine(c) <= tolL) {
        hasLine = true;
        break;
      }
    }
    if (!hasLine) return null;
  }
  const spanX = Math.max(...cp.map((p) => p[0])) - Math.min(...cp.map((p) => p[0]));
  const spanY = Math.max(...cp.map((p) => p[1])) - Math.min(...cp.map((p) => p[1]));
  const spanZ = Math.max(...cp.map((p) => p[2])) - Math.min(...cp.map((p) => p[2]));
  const scale = Math.max(1, spanX, spanY, spanZ);

  let planeName: 'xy' | 'xz' | 'yz';
  let origin: [number, number, number];
  let rot: [number, number, number] = [0, 0, 0];
  let proj2: (p: readonly [number, number, number]) => [number, number];
  if (Math.min(spanX, spanY, spanZ) <= 1e-4) {
    if (spanZ <= spanX && spanZ <= spanY) {
      planeName = 'xy';
      origin = [0, 0, cp[0][2]];
      proj2 = (p) => [p[0], p[1]];
    } else if (spanY <= spanX && spanY <= spanZ) {
      planeName = 'xz';
      origin = [0, cp[0][1], 0];
      proj2 = (p) => [p[0], p[2]];
    } else {
      planeName = 'yz';
      origin = [cp[0][0], 0, 0];
      proj2 = (p) => [p[1], p[2]];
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
    if (bestCrossLen <= 1e-4 * scale) return null;
    for (const q of cp) {
      if (Math.abs(dot3([q[0] - p0[0], q[1] - p0[1], q[2] - p0[2]], bestNormal)) > 1e-4 * scale) return null;
    }
    const yAxis = cross3(bestNormal, xAxis);
    const planeSpec = detectPlaneSpec({ origin: p0, normal: bestNormal, xAxis });
    planeName = planeSpec.planeName;
    origin = p0;
    rot = planeSpec.rot;
    proj2 = (p) => {
      const rel: [number, number, number] = [p[0] - p0[0], p[1] - p0[1], p[2] - p0[2]];
      return [dot3(rel, xAxis), dot3(rel, yAxis)];
    };
  }
  const s0 = proj2(cp[0]);
  const lines: string[] = [`  move [${fmtNum(s0[0])}, ${fmtNum(s0[1])}]`];
  for (let s = 0; s < spanCount; s++) {
    const p0 = proj2(cp[s * 3]);
    const p1 = proj2(cp[s * 3 + 1]);
    const p2 = proj2(cp[s * 3 + 2]);
    const p3 = proj2(cp[s * 3 + 3]);
    const w0 = w[s * 3];
    const w1 = w[s * 3 + 1];
    const w2 = w[s * 3 + 2];
    const w3 = w[s * 3 + 3];
    const isUnit = Math.abs(w0 - 1) <= 1e-5 && Math.abs(w1 - 1) <= 1e-5 && Math.abs(w2 - 1) <= 1e-5 && Math.abs(w3 - 1) <= 1e-5;
    if (isUnit) {
      const dx = p3[0] - p0[0];
      const dy = p3[1] - p0[1];
      const chord = Math.hypot(dx, dy);
      if (!(chord > 1e-6)) return null;
      const ux = dx / chord;
      const uy = dy / chord;
      const d1 = Math.abs((p1[0] - p0[0]) * uy - (p1[1] - p0[1]) * ux);
      const d2 = Math.abs((p2[0] - p0[0]) * uy - (p2[1] - p0[1]) * ux);
      const tolL = Math.max(1e-4, chord * 1e-4);
      if (d1 <= tolL && d2 <= tolL) {
        lines.push(`  line [${fmtNum(p3[0])}, ${fmtNum(p3[1])}]`);
      } else {
        lines.push(`  bezier c1=[${fmtNum(p1[0])}, ${fmtNum(p1[1])}] c2=[${fmtNum(p2[0])}, ${fmtNum(p2[1])}] to=[${fmtNum(p3[0])}, ${fmtNum(p3[1])}]`);
      }
      continue;
    }
    // Rational degree-elevated circular arc span: invert quadratic [q0(1), q1(wq), q2(1)].
    if (Math.abs(w0 - 1) > 1e-5 || Math.abs(w3 - 1) > 1e-5 || Math.abs(w1 - w2) > 1e-5) return null;
    const wq = (3 * w1 - 1) / 2;
    if (!(wq > 1e-6 && wq < 1 - 1e-7)) return null;
    const denom = 2 * wq;
    const q1x = ((1 + denom) * p1[0] - p0[0]) / denom;
    const q1y = ((1 + denom) * p1[1] - p0[1]) / denom;
    const vx1 = q1x - p0[0];
    const vy1 = q1y - p0[1];
    const vx2 = p3[0] - q1x;
    const vy2 = p3[1] - q1y;
    const l1 = Math.hypot(vx1, vy1);
    const l2 = Math.hypot(vx2, vy2);
    if (!(l1 > 1e-6 && l2 > 1e-6)) return null;
    const cross = vx1 * vy2 - vy1 * vx2;
    const cosA = Math.max(-1, Math.min(1, (vx1 * vx2 + vy1 * vy2) / (l1 * l2)));
    const alpha = Math.acos(cosA);
    const sinHalf = Math.sin(alpha * 0.5);
    const chord = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]);
    if (!(sinHalf > 1e-6 && chord > 1e-6)) return null;
    const r = chord / (2 * sinHalf);
    if (!Number.isFinite(r) || r <= 0) return null;
    const cw = cross < 0;
    const large = alpha > Math.PI + 1e-5;
    lines.push(`  arc to=[${fmtNum(p3[0])}, ${fmtNum(p3[1])}] r=${fmtNum(r)}${cw ? ' cw=true' : ''}${large ? ' large=true' : ''}`);
  }
  return { planeName, origin, rot, lines };
}
