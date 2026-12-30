/**
 * General Draft Engine (#3491) — 2D loop sampling, monotonic offset reparameterization, and loop validation.
 */
import { BrepError, isLineCurve, type BrepCoedge, type BrepEdge, type BrepLoop } from '../../brep/brep-core.js';
import { curveDomain, evaluateCurve } from '../../core/math.js';
import { clamp, dist2, dot2, len2, sub2 } from '../../core/vec3.js';
import type { Point } from '../../types.js';
import type { ExtractedWallLoopItem, XY } from './types.js';
import { projectTo2D } from './common.js';

export function intersectLines2D(p0: XY, d0: XY, p1: XY, d1: XY): XY | null {
  const det = d0[0] * d1[1] - d0[1] * d1[0];
  if (Math.abs(det) <= 1e-12) return null;
  const rx = p1[0] - p0[0];
  const ry = p1[1] - p0[1];
  const t = (rx * d1[1] - ry * d1[0]) / det;
  return [p0[0] + t * d0[0], p0[1] + t * d0[1]];
}

export function dist2XY(a: XY, b: XY): number {
  return dist2(a, b);
}

export function sampleLoop2D(
  loop: BrepLoop,
  coedgeById: ReadonlyMap<string, BrepCoedge>,
  edgeById: ReadonlyMap<string, BrepEdge>,
  o3: Point,
  e1: Point,
  e2: Point,
): XY[] {
  const pts: XY[] = [];
  for (const cid of loop.coedges) {
    const ce = coedgeById.get(cid);
    if (!ce) continue;
    const ed = edgeById.get(ce.edge);
    if (!ed) continue;
    const [t0, t1] = curveDomain(ed.curve);
    const isStraight = isLineCurve(ed.curve);
    const steps = isStraight ? 4 : 16;
    for (let k = 0; k < steps; k++) {
      const frac = ce.sense === 'forward' ? k / steps : 1 - k / steps;
      pts.push(projectTo2D(evaluateCurve(ed.curve, t0 + (t1 - t0) * frac), o3, e1, e2));
    }
  }
  return pts;
}

export function reparameterizeOffsetRow2D(
  item: ExtractedWallLoopItem,
  rawOffset2D: readonly XY[],
  cStart2D: XY,
  cEnd2D: XY,
  shifts: readonly number[],
  levelName: string,
  tol: number,
): XY[] {
  const m = item.points2D.length;
  if (m < 2) return [cStart2D];

  if (item.isStraight) {
    const p0 = item.points2D[0];
    const p1 = item.points2D[m - 1];
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const L0 = Math.hypot(dx, dy);
    if (!(L0 > tol)) {
      throw new BrepError('GEOMETRY', `Parting-line draft encountered degenerate wall '${item.faceName}'.`);
    }
    const tDir: XY = [dx / L0, dy / L0];
    const nDir: XY = item.normals2D[0];
    const uStart = dot2(sub2(cStart2D, p0), tDir);
    const uEnd = dot2(sub2(cEnd2D, p0), tDir);
    if (!(uEnd - uStart > tol * 10)) {
      throw new BrepError(
        'GEOMETRY',
        `Parting-line draft collapsed or inverted wall '${item.faceName}' at ${levelName} boundary (span=${(uEnd - uStart).toFixed(4)} mm).`,
      );
    }
    const vStart = dot2(sub2(cStart2D, p0), nDir);
    const vEnd = dot2(sub2(cEnd2D, p0), nDir);
    const dvStart = vStart - (-shifts[0]);
    const dvEnd = vEnd - (-shifts[m - 1]);
    const out: XY[] = new Array(m);
    out[0] = [cStart2D[0], cStart2D[1]];
    out[m - 1] = [cEnd2D[0], cEnd2D[1]];
    for (let k = 1; k < m - 1; k++) {
      const frac = k / (m - 1);
      const u = uStart + (uEnd - uStart) * frac;
      const v = -shifts[k] + dvStart * (1 - frac) + dvEnd * frac;
      out[k] = [
        p0[0] + u * tDir[0] + v * nDir[0],
        p0[1] + u * tDir[1] + v * nDir[1],
      ];
    }
    return out;
  }

  // Curved segment: verify raw offset did not invert past center of curvature, then trim/extend monotonically to [cStart2D, cEnd2D].
  const cum: number[] = [0];
  for (let k = 0; k < m - 1; k++) {
    const oDx = item.points2D[k + 1][0] - item.points2D[k][0];
    const oDy = item.points2D[k + 1][1] - item.points2D[k][1];
    const nDx = rawOffset2D[k + 1][0] - rawOffset2D[k][0];
    const nDy = rawOffset2D[k + 1][1] - rawOffset2D[k][1];
    if (oDx * nDx + oDy * nDy <= 0) {
      throw new BrepError(
        'GEOMETRY',
        `Parting-line draft inverted curved wall '${item.faceName}' at ${levelName} boundary (draft offset exceeds local radius of curvature).`,
      );
    }
    cum.push(cum[k] + Math.hypot(nDx, nDy));
  }
  const totalLen = cum[m - 1];
  if (!(totalLen > tol * 10)) {
    throw new BrepError('GEOMETRY', `Parting-line draft collapsed curved wall '${item.faceName}' at ${levelName} boundary.`);
  }

  const startTanRaw: XY = [rawOffset2D[1][0] - rawOffset2D[0][0], rawOffset2D[1][1] - rawOffset2D[0][1]];
  const startTanLen = len2(startTanRaw);
  const tStart: XY = startTanLen > 1e-12 ? [startTanRaw[0] / startTanLen, startTanRaw[1] / startTanLen] : [1, 0];
  const endTanRaw: XY = [rawOffset2D[m - 1][0] - rawOffset2D[m - 2][0], rawOffset2D[m - 1][1] - rawOffset2D[m - 2][1]];
  const endTanLen = len2(endTanRaw);
  const tEnd: XY = endTanLen > 1e-12 ? [endTanRaw[0] / endTanLen, endTanRaw[1] / endTanLen] : [1, 0];

  const projectArcLen = (pt: XY, preferEnd: boolean): number => {
    const sBefore = dot2([pt[0] - rawOffset2D[0][0], pt[1] - rawOffset2D[0][1]], tStart);
    if (!preferEnd && sBefore < 0) return sBefore;
    const sAfter = dot2([pt[0] - rawOffset2D[m - 1][0], pt[1] - rawOffset2D[m - 1][1]], tEnd);
    if (preferEnd && sAfter > 0) return totalLen + sAfter;
    let bestD2 = Infinity;
    let bestS = preferEnd ? totalLen : 0;
    for (let k = 0; k < m - 1; k++) {
      const a = rawOffset2D[k];
      const b = rawOffset2D[k + 1];
      const sx = b[0] - a[0];
      const sy = b[1] - a[1];
      const segLen2 = sx * sx + sy * sy;
      if (!(segLen2 > 1e-24)) continue;
      const t = clamp(((pt[0] - a[0]) * sx + (pt[1] - a[1]) * sy) / segLen2, 0, 1);
      const px = a[0] + t * sx;
      const py = a[1] + t * sy;
      const d2 = (pt[0] - px) * (pt[0] - px) + (pt[1] - py) * (pt[1] - py);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestS = cum[k] + t * Math.sqrt(segLen2);
      }
    }
    if (!preferEnd && sBefore < 0) return sBefore;
    if (preferEnd && sAfter > 0) return totalLen + sAfter;
    return bestS;
  };

  const sStart = projectArcLen(cStart2D, false);
  const sEnd = projectArcLen(cEnd2D, true);
  if (!(sEnd - sStart > tol * 10)) {
    throw new BrepError(
      'GEOMETRY',
      `Parting-line draft collapsed or inverted curved wall '${item.faceName}' at ${levelName} boundary.`,
    );
  }

  const evalPolylineAt = (s: number): XY => {
    if (s <= 0) {
      const denom = Math.max(1e-12, -sStart);
      const alpha = clamp((s - sStart) / denom, 0, 1);
      return [
        cStart2D[0] + (rawOffset2D[0][0] - cStart2D[0]) * alpha,
        cStart2D[1] + (rawOffset2D[0][1] - cStart2D[1]) * alpha,
      ];
    }
    if (s >= totalLen) {
      const denom = Math.max(1e-12, sEnd - totalLen);
      const alpha = clamp((s - totalLen) / denom, 0, 1);
      return [
        rawOffset2D[m - 1][0] + (cEnd2D[0] - rawOffset2D[m - 1][0]) * alpha,
        rawOffset2D[m - 1][1] + (cEnd2D[1] - rawOffset2D[m - 1][1]) * alpha,
      ];
    }
    let lo = 0;
    let hi = m - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (cum[mid] <= s) lo = mid;
      else hi = mid - 1;
    }
    const segLen = cum[lo + 1] - cum[lo];
    const alpha = segLen > 1e-15 ? (s - cum[lo]) / segLen : 0;
    const a = rawOffset2D[lo];
    const b = rawOffset2D[lo + 1];
    return [a[0] + (b[0] - a[0]) * alpha, a[1] + (b[1] - a[1]) * alpha];
  };

  const baseStart = evalPolylineAt(sStart);
  const baseEnd = evalPolylineAt(sEnd);
  const errStart: XY = sub2(cStart2D, baseStart);
  const errEnd: XY = sub2(cEnd2D, baseEnd);

  const out: XY[] = new Array(m);
  out[0] = [cStart2D[0], cStart2D[1]];
  out[m - 1] = [cEnd2D[0], cEnd2D[1]];
  for (let k = 1; k < m - 1; k++) {
    const frac = k / (m - 1);
    const s = sStart + (sEnd - sStart) * frac;
    const p = evalPolylineAt(s);
    out[k] = [
      p[0] + errStart[0] * (1 - frac) + errEnd[0] * frac,
      p[1] + errStart[1] * (1 - frac) + errEnd[1] * frac,
    ];
  }
  return out;
}

export function segmentsProperlyIntersect2D(a0: XY, a1: XY, b0: XY, b1: XY, eps: number): boolean {
  const cross2 = (o: XY, p: XY, q: XY): number => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const minAx = Math.min(a0[0], a1[0]) - eps;
  const maxAx = Math.max(a0[0], a1[0]) + eps;
  const minAy = Math.min(a0[1], a1[1]) - eps;
  const maxAy = Math.max(a0[1], a1[1]) + eps;
  const minBx = Math.min(b0[0], b1[0]) - eps;
  const maxBx = Math.max(b0[0], b1[0]) + eps;
  const minBy = Math.min(b0[1], b1[1]) - eps;
  const maxBy = Math.max(b0[1], b1[1]) + eps;
  if (maxAx < minBx || maxBx < minAx || maxAy < minBy || maxBy < minAy) return false;
  const c1 = cross2(a0, a1, b0);
  const c2 = cross2(a0, a1, b1);
  const c3 = cross2(b0, b1, a0);
  const c4 = cross2(b0, b1, a1);
  const scaleA = dist2XY(a0, a1);
  const scaleB = dist2XY(b0, b1);
  const thr = Math.max(1e-12, eps * Math.max(scaleA, scaleB));
  return ((c1 > thr && c2 < -thr) || (c1 < -thr && c2 > thr))
    && ((c3 > thr && c4 < -thr) || (c3 < -thr && c4 > thr));
}

export function flattenClosedRows2D(rows: readonly (readonly XY[])[]): XY[] {
  const ring: XY[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    for (let k = 0; k < r.length - 1; k++) {
      ring.push(r[k]);
    }
  }
  return ring;
}

export function validateClosedLoop2D(ring: readonly XY[], label: string, tol: number): void {
  const n = ring.length;
  if (n < 3) {
    throw new BrepError('GEOMETRY', `Parting-line draft collapsed ${label} boundary loop.`);
  }
  let twiceArea = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    twiceArea += a[0] * b[1] - b[0] * a[1];
  }
  if (!(twiceArea > tol * tol * 100)) {
    throw new BrepError(
      'GEOMETRY',
      `Parting-line draft inverted or collapsed ${label} boundary loop (signed area=${(0.5 * twiceArea).toFixed(4)} mm^2).`,
    );
  }
  for (let i = 0; i < n; i++) {
    const a0 = ring[i];
    const a1 = ring[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b0 = ring[j];
      const b1 = ring[(j + 1) % n];
      if (segmentsProperlyIntersect2D(a0, a1, b0, b1, tol)) {
        throw new BrepError(
          'GEOMETRY',
          `Parting-line draft produced a self-intersecting ${label} boundary loop.`,
        );
      }
    }
  }
}

export function minDistPointToPolygon2D(pt: XY, ring: readonly XY[]): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const sx = b[0] - a[0];
    const sy = b[1] - a[1];
    const l2 = sx * sx + sy * sy;
    const t = l2 > 1e-24 ? clamp(((pt[0] - a[0]) * sx + (pt[1] - a[1]) * sy) / l2, 0, 1) : 0;
    const d = Math.hypot(pt[0] - (a[0] + t * sx), pt[1] - (a[1] + t * sy));
    if (d < best) best = d;
  }
  return best;
}

export function computeMitredCorner2D(
  items: readonly ExtractedWallLoopItem[],
  iPrev: number,
  iNext: number,
  shiftPrev: number,
  shiftNext: number,
): XY {
  const a = items[iPrev];
  const b = items[iNext];
  const pA = a.points2D[a.points2D.length - 1];
  const nA = a.normals2D[a.normals2D.length - 1];
  const pB = b.points2D[0];
  const nB = b.normals2D[0];
  if (shiftPrev === 0 && shiftNext === 0) return pA;
  const qA: XY = [pA[0] - shiftPrev * nA[0], pA[1] - shiftPrev * nA[1]];
  const qB: XY = [pB[0] - shiftNext * nB[0], pB[1] - shiftNext * nB[1]];
  const tA: XY = [-nA[1], nA[0]];
  const tB: XY = [-nB[1], nB[0]];
  const hit = intersectLines2D(qA, tA, qB, tB);
  return hit ?? [0.5 * (qA[0] + qB[0]), 0.5 * (qA[1] + qB[1])];
}
