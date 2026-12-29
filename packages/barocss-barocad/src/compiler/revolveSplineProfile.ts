import type { DocPlane, LoopSegment, ModelNode } from '@barocss/cad-model/doc';

/** Return true when authored 2D spline points lie strictly on both sides of the revolve axis. */
export function splinePointsCrossRevolveAxis(
  rawPoints: readonly [number, number][],
  axis: 'x' | 'y',
): boolean {
  const rIdx: 0 | 1 = axis === 'y' ? 0 : 1;
  const tol = 1e-6;
  let minR = Infinity;
  let maxR = -Infinity;
  for (const p of rawPoints) {
    const r = p[rIdx];
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
  }
  return minR < -tol && maxR > tol;
}

/**
 * Rebuild a revolve profile from authored 2D spline points when all points lie on one side of the
 * revolve axis (`r >= 0` or `r <= 0`). Keeps axis spine spans and flat perpendicular radial caps as
 * exact lines, and clamps cubic Bezier interior handles into the valid half-plane (by Bernstein
 * convex-hull non-negativity) so closed/open spline revolves never overshoot into `r < 0`.
 * Returns `null` if authored points genuinely cross the axis so the kernel refuses it cleanly.
 */
export function buildAxisAwareRevolveSplineProfile(
  rawPoints: readonly [number, number][],
  closed: boolean,
  axis: 'x' | 'y',
  plane: DocPlane,
): Extract<ModelNode, { kind: 'sketch' }> | null {
  if (rawPoints.length < 2) return null;
  const rIdx: 0 | 1 = axis === 'y' ? 0 : 1;
  const hIdx: 0 | 1 = axis === 'y' ? 1 : 0;
  const tol = 1e-6;

  let minR = Infinity;
  let maxR = -Infinity;
  for (const p of rawPoints) {
    const r = p[rIdx];
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
  }
  if (minR < -tol && maxR > tol) return null;
  const side = maxR >= -minR ? 1 : -1;
  if (Math.max(Math.abs(minR), Math.abs(maxR)) <= tol) return null;

  const pts: [number, number][] = rawPoints.map(([x, y]) => [x, y]);
  if (!closed) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.abs(last[rIdx]) > tol) {
      const p: [number, number] = [0, 0];
      p[rIdx] = 0;
      p[hIdx] = last[hIdx];
      pts.push(p);
    }
    if (Math.abs(first[rIdx]) > tol) {
      const p: [number, number] = [0, 0];
      p[rIdx] = 0;
      p[hIdx] = first[hIdx];
      pts.unshift(p);
    }
  }
  if (pts.length < 3) return null;

  const n = pts.length;
  const isLineSpan: boolean[] = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % n];
    const onAxis0 = Math.abs(p0[rIdx]) <= tol;
    const onAxis1 = Math.abs(p1[rIdx]) <= tol;
    const flatCap = (onAxis0 || onAxis1) && Math.abs(p1[hIdx] - p0[hIdx]) <= tol;
    if ((onAxis0 && onAxis1) || flatCap) isLineSpan[i] = true;
  }

  const dt: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % n];
    const d = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    if (!(d > 1e-6)) return null;
    dt[i] = Math.sqrt(d);
  }

  const segments: LoopSegment[] = new Array(n);
  for (let i = 0; i < n; i++) {
    if (isLineSpan[i]) {
      segments[i] = { kind: 'line', start: [pts[i][0], pts[i][1]] };
    }
  }

  const clampHandleR = (c: [number, number], r0: number, r1: number): [number, number] => {
    const maxAbsR = Math.max(Math.abs(r0), Math.abs(r1));
    const floor = Math.min(Math.max(1e-3, 0.05 * maxAbsR), 0.25 * maxAbsR);
    const out: [number, number] = [c[0], c[1]];
    if (out[rIdx] * side < floor) out[rIdx] = side * floor;
    return out;
  };

  const velOf = (iPrev: number, iCur: number, iNext: number, tPrev: number, tNext: number): [number, number] => {
    const pPrev = pts[iPrev];
    const pCur = pts[iCur];
    const pNext = pts[iNext];
    const wPrev = tNext / (tPrev + tNext);
    const wNext = tPrev / (tPrev + tNext);
    return [
      wPrev * ((pCur[0] - pPrev[0]) / tPrev) + wNext * ((pNext[0] - pCur[0]) / tNext),
      wPrev * ((pCur[1] - pPrev[1]) / tPrev) + wNext * ((pNext[1] - pCur[1]) / tNext),
    ];
  };

  for (let i = 0; i < n; i++) {
    if (isLineSpan[i]) continue;
    const prevSpan = (i - 1 + n) % n;
    const nextSpan = (i + 1) % n;
    const nextPt = (i + 1) % n;
    const p0 = pts[i];
    const p1 = pts[nextPt];
    const tSpan = dt[i];
    const smoothStart = !isLineSpan[prevSpan];
    const smoothEnd = !isLineSpan[nextSpan];
    const vStart = smoothStart ? velOf(prevSpan, i, nextPt, dt[prevSpan], tSpan) : null;
    const vEnd = smoothEnd ? velOf(i, nextPt, (nextPt + 1) % n, tSpan, dt[nextSpan]) : null;

    let c1: [number, number];
    let c2: [number, number];
    if (!vStart && !vEnd) {
      c1 = [p0[0] + (p1[0] - p0[0]) / 3, p0[1] + (p1[1] - p0[1]) / 3];
      c2 = [p1[0] - (p1[0] - p0[0]) / 3, p1[1] - (p1[1] - p0[1]) / 3];
    } else if (!vStart && vEnd) {
      c2 = [p1[0] - (tSpan * vEnd[0]) / 3, p1[1] - (tSpan * vEnd[1]) / 3];
      c1 = [(p0[0] + c2[0]) / 2, (p0[1] + c2[1]) / 2];
    } else if (vStart && !vEnd) {
      c1 = [p0[0] + (tSpan * vStart[0]) / 3, p0[1] + (tSpan * vStart[1]) / 3];
      c2 = [(p1[0] + c1[0]) / 2, (p1[1] + c1[1]) / 2];
    } else {
      c1 = [p0[0] + (tSpan * vStart![0]) / 3, p0[1] + (tSpan * vStart![1]) / 3];
      c2 = [p1[0] - (tSpan * vEnd![0]) / 3, p1[1] - (tSpan * vEnd![1]) / 3];
    }
    c1 = clampHandleR(c1, p0[rIdx], p1[rIdx]);
    c2 = clampHandleR(c2, p0[rIdx], p1[rIdx]);
    segments[i] = {
      kind: 'nurbs',
      start: [p0[0], p0[1]],
      degree: 3,
      knots: [0, 0, 0, 0, 1, 1, 1, 1],
      controlPoints: [[p0[0], p0[1]], c1, c2, [p1[0], p1[1]]],
      weights: [1, 1, 1, 1],
    };
  }

  return { kind: 'sketch', profile: 'loop', segments, plane };
}
