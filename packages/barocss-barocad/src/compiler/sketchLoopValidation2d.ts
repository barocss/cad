import type { LoopSegment } from '@barocss/cad-model/doc';

export type XY2 = readonly [number, number];

const TWO_PI = Math.PI * 2;
const CARDINAL_ANGLES = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2] as const;

export function evalNurbs2D(
  degree: number,
  knots: readonly number[],
  controlPoints: readonly XY2[],
  weights: readonly number[] | undefined,
  uRaw: number,
): [number, number] {
  const n = controlPoints.length - 1;
  const p = degree;
  const uMin = knots[p] ?? 0;
  const uMax = knots[n + 1] ?? 1;
  const u = Math.max(uMin, Math.min(uMax, uRaw));
  let span = p;
  if (u >= uMax) {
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
  const d: [number, number, number][] = [];
  for (let j = 0; j <= p; j++) {
    const idx = Math.max(0, Math.min(n, span - p + j));
    const w = weights?.[idx] ?? 1;
    const cp = controlPoints[idx];
    d.push([cp[0] * w, cp[1] * w, w]);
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
      ];
    }
  }
  const res = d[p];
  const invW = Math.abs(res[2]) > 1e-12 ? 1 / res[2] : 1;
  return [res[0] * invW, res[1] * invW];
}

interface LineSeg2D {
  readonly kind: 'line';
  readonly p0: XY2;
  readonly p1: XY2;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

interface ArcSeg2D {
  readonly kind: 'arc';
  readonly p0: XY2;
  readonly p1: XY2;
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly a0: number;
  readonly sweep: number;
  readonly direction: 'ccw' | 'cw';
  readonly isFullCircle: boolean;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

interface NurbsSeg2D {
  readonly kind: 'nurbs';
  readonly samples: readonly [number, number][];
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

type ResolvedSeg2D = LineSeg2D | ArcSeg2D | NurbsSeg2D;

export interface AnalyzedLoop2D {
  readonly segments: readonly ResolvedSeg2D[];
  readonly witnessPoints: readonly [number, number][];
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly circle?: { readonly cx: number; readonly cy: number; readonly r: number };
}

export function angleInArcSweep(
  theta: number,
  a0: number,
  sweep: number,
  isFullCircle: boolean,
  angTol = 1e-9,
): boolean {
  if (isFullCircle) return true;
  if (sweep > 0) {
    const d = (((theta - a0) % TWO_PI) + TWO_PI) % TWO_PI;
    return d <= sweep + angTol || d >= TWO_PI - angTol;
  }
  const d = (((a0 - theta) % TWO_PI) + TWO_PI) % TWO_PI;
  return d <= -sweep + angTol || d >= TWO_PI - angTol;
}

export function buildAnalyzedLoop2D(segs: readonly LoopSegment[]): AnalyzedLoop2D {
  const resolved: ResolvedSeg2D[] = [];
  const witnesses: [number, number][] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const expandLoop = (sMinX: number, sMinY: number, sMaxX: number, sMaxY: number) => {
    if (sMinX < minX) minX = sMinX;
    if (sMinY < minY) minY = sMinY;
    if (sMaxX > maxX) maxX = sMaxX;
    if (sMaxY > maxY) maxY = sMaxY;
  };

  let circle: AnalyzedLoop2D['circle'];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const next = segs[(i + 1) % segs.length];
    const p0: [number, number] = [Number(s.start[0]), Number(s.start[1])];
    witnesses.push(p0);
    if (s.kind === 'line') {
      const endRaw = s.end ?? next.start;
      const p1: [number, number] = [Number(endRaw[0]), Number(endRaw[1])];
      const seg: LineSeg2D = {
        kind: 'line',
        p0,
        p1,
        minX: Math.min(p0[0], p1[0]),
        minY: Math.min(p0[1], p1[1]),
        maxX: Math.max(p0[0], p1[0]),
        maxY: Math.max(p0[1], p1[1]),
      };
      resolved.push(seg);
      expandLoop(seg.minX, seg.minY, seg.maxX, seg.maxY);
    } else if (s.kind === 'arc') {
      const cx = Number(s.center[0]);
      const cy = Number(s.center[1]);
      const r = Math.hypot(p0[0] - cx, p0[1] - cy);
      const isSingleFull = segs.length === 1;
      const endRaw = isSingleFull ? s.start : (s.end ?? next.start);
      const p1: [number, number] = [Number(endRaw[0]), Number(endRaw[1])];
      const a0 = Math.atan2(p0[1] - cy, p0[0] - cx);
      const a1 = Math.atan2(p1[1] - cy, p1[0] - cx);
      let sweep = s.direction === 'cw'
        ? -((((a0 - a1) % TWO_PI) + TWO_PI) % TWO_PI)
        : ((((a1 - a0) % TWO_PI) + TWO_PI) % TWO_PI);
      const isFullCircle = isSingleFull || (Math.abs(sweep) <= 1e-12 && Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) <= 1e-7);
      if (isFullCircle) {
        sweep = s.direction === 'cw' ? -TWO_PI : TWO_PI;
        if (isSingleFull) circle = { cx, cy, r };
      }
      let sMinX = Math.min(p0[0], p1[0]);
      let sMinY = Math.min(p0[1], p1[1]);
      let sMaxX = Math.max(p0[0], p1[0]);
      let sMaxY = Math.max(p0[1], p1[1]);
      for (const ang of CARDINAL_ANGLES) {
        if (angleInArcSweep(ang, a0, sweep, isFullCircle, 1e-9)) {
          const x = cx + r * Math.cos(ang);
          const y = cy + r * Math.sin(ang);
          if (x < sMinX) sMinX = x;
          if (x > sMaxX) sMaxX = x;
          if (y < sMinY) sMinY = y;
          if (y > sMaxY) sMaxY = y;
        }
      }
      const midA = a0 + sweep * 0.5;
      witnesses.push([cx + r * Math.cos(midA), cy + r * Math.sin(midA)]);
      const seg: ArcSeg2D = {
        kind: 'arc',
        p0,
        p1,
        cx,
        cy,
        r,
        a0,
        sweep,
        direction: s.direction,
        isFullCircle,
        minX: sMinX,
        minY: sMinY,
        maxX: sMaxX,
        maxY: sMaxY,
      };
      resolved.push(seg);
      expandLoop(sMinX, sMinY, sMaxX, sMaxY);
    } else {
      const cps: [number, number][] = s.controlPoints.map(([x, y]) => [Number(x), Number(y)]);
      const steps = Math.max(32, 8 * Math.max(1, cps.length - s.degree));
      const u0 = s.knots[s.degree] ?? 0;
      const u1 = s.knots[cps.length] ?? 1;
      const samples: [number, number][] = [];
      let sMinX = Infinity;
      let sMinY = Infinity;
      let sMaxX = -Infinity;
      let sMaxY = -Infinity;
      for (let k = 0; k <= steps; k++) {
        const u = k === steps ? u1 : u0 + ((u1 - u0) * k) / steps;
        const pt = evalNurbs2D(s.degree, s.knots, cps, s.weights, u);
        samples.push(pt);
        if (pt[0] < sMinX) sMinX = pt[0];
        if (pt[0] > sMaxX) sMaxX = pt[0];
        if (pt[1] < sMinY) sMinY = pt[1];
        if (pt[1] > sMaxY) sMaxY = pt[1];
      }
      witnesses.push(samples[Math.floor(steps / 2)]);
      const seg: NurbsSeg2D = {
        kind: 'nurbs',
        samples,
        minX: sMinX,
        minY: sMinY,
        maxX: sMaxX,
        maxY: sMaxY,
      };
      resolved.push(seg);
      expandLoop(sMinX, sMinY, sMaxX, sMaxY);
    }
  }
  return { segments: resolved, witnessPoints: witnesses, minX, minY, maxX, maxY, ...(circle ? { circle } : {}) };
}

function distSqPointToSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-24) return (px - ax) * (px - ax) + (py - ay) * (py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const qx = ax + t * dx;
  const qy = ay + t * dy;
  return (px - qx) * (px - qx) + (py - qy) * (py - qy);
}

function distPointToArc(px: number, py: number, arc: ArcSeg2D): number {
  const dx = px - arc.cx;
  const dy = py - arc.cy;
  const d = Math.hypot(dx, dy);
  if (arc.isFullCircle) return Math.abs(d - arc.r);
  if (d > 1e-12 && angleInArcSweep(Math.atan2(dy, dx), arc.a0, arc.sweep, false)) {
    return Math.abs(d - arc.r);
  }
  return Math.min(
    Math.hypot(px - arc.p0[0], py - arc.p0[1]),
    Math.hypot(px - arc.p1[0], py - arc.p1[1]),
  );
}

function distPointToSegObj(px: number, py: number, seg: ResolvedSeg2D): number {
  if (seg.kind === 'line') {
    return Math.sqrt(distSqPointToSeg(px, py, seg.p0[0], seg.p0[1], seg.p1[0], seg.p1[1]));
  }
  if (seg.kind === 'arc') {
    return distPointToArc(px, py, seg);
  }
  let bestSq = Infinity;
  const pts = seg.samples;
  for (let i = 0; i < pts.length - 1; i++) {
    const d2 = distSqPointToSeg(px, py, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    if (d2 < bestSq) bestSq = d2;
  }
  return Math.sqrt(bestSq);
}

function segsIntersectStrict(a0: XY2, a1: XY2, b0: XY2, b1: XY2): boolean {
  const cross = (o: XY2, p: XY2, q: XY2) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const o1 = cross(a0, a1, b0);
  const o2 = cross(a0, a1, b1);
  const o3 = cross(b0, b1, a0);
  const o4 = cross(b0, b1, a1);
  return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
}

function segSegDistSq(a0: XY2, a1: XY2, b0: XY2, b1: XY2): number {
  if (segsIntersectStrict(a0, a1, b0, b1)) return 0;
  return Math.min(
    distSqPointToSeg(a0[0], a0[1], b0[0], b0[1], b1[0], b1[1]),
    distSqPointToSeg(a1[0], a1[1], b0[0], b0[1], b1[0], b1[1]),
    distSqPointToSeg(b0[0], b0[1], a0[0], a0[1], a1[0], a1[1]),
    distSqPointToSeg(b1[0], b1[1], a0[0], a0[1], a1[0], a1[1]),
  );
}

function distLineToArc(p0: XY2, p1: XY2, arc: ArcSeg2D): number {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const fx = p0[0] - arc.cx;
  const fy = p0[1] - arc.cy;
  const a = dx * dx + dy * dy;
  if (a > 1e-18) {
    const b = 2 * (fx * dx + fy * dy);
    const c = fx * fx + fy * fy - arc.r * arc.r;
    const disc = b * b - 4 * a * c;
    if (disc >= -1e-12 * a) {
      const sq = Math.sqrt(Math.max(0, disc));
      for (const t of [(-b - sq) / (2 * a), (-b + sq) / (2 * a)]) {
        if (t >= -1e-9 && t <= 1 + 1e-9) {
          const tc = Math.max(0, Math.min(1, t));
          const qx = p0[0] + tc * dx;
          const qy = p0[1] + tc * dy;
          if (angleInArcSweep(Math.atan2(qy - arc.cy, qx - arc.cx), arc.a0, arc.sweep, arc.isFullCircle)) {
            return 0;
          }
        }
      }
    }
  }
  let best = Math.min(distPointToArc(p0[0], p0[1], arc), distPointToArc(p1[0], p1[1], arc));
  if (!arc.isFullCircle) {
    best = Math.min(
      best,
      Math.sqrt(distSqPointToSeg(arc.p0[0], arc.p0[1], p0[0], p0[1], p1[0], p1[1])),
      Math.sqrt(distSqPointToSeg(arc.p1[0], arc.p1[1], p0[0], p0[1], p1[0], p1[1])),
    );
  }
  if (a > 1e-18) {
    const tStar = Math.max(0, Math.min(1, -(fx * dx + fy * dy) / a));
    const qx = p0[0] + tStar * dx;
    const qy = p0[1] + tStar * dy;
    const qd = Math.hypot(qx - arc.cx, qy - arc.cy);
    if (arc.isFullCircle || (qd > 1e-12 && angleInArcSweep(Math.atan2(qy - arc.cy, qx - arc.cx), arc.a0, arc.sweep, false))) {
      best = Math.min(best, Math.abs(qd - arc.r));
    }
  }
  return best;
}

function distArcToArc(a: ArcSeg2D, b: ArcSeg2D): number {
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const d = Math.hypot(dx, dy);
  if (a.isFullCircle && b.isFullCircle) {
    if (d <= a.r + b.r && d >= Math.abs(a.r - b.r)) return 0;
    return d > a.r + b.r ? d - (a.r + b.r) : Math.abs(a.r - b.r) - d;
  }
  let best = Infinity;
  if (d <= 1e-12) {
    const overlap =
      a.isFullCircle ||
      b.isFullCircle ||
      angleInArcSweep(a.a0, b.a0, b.sweep, false) ||
      angleInArcSweep(a.a0 + a.sweep, b.a0, b.sweep, false) ||
      angleInArcSweep(b.a0, a.a0, a.sweep, false);
    if (overlap) return Math.abs(a.r - b.r);
  } else {
    if (d <= a.r + b.r + 1e-9 && d >= Math.abs(a.r - b.r) - 1e-9) {
      const x = (d * d - b.r * b.r + a.r * a.r) / (2 * d);
      const h = Math.sqrt(Math.max(0, a.r * a.r - x * x));
      const ux = dx / d;
      const uy = dy / d;
      const mx = a.cx + x * ux;
      const my = a.cy + x * uy;
      for (const sgn of [-1, 1]) {
        const ix = mx + sgn * h * -uy;
        const iy = my + sgn * h * ux;
        if (
          angleInArcSweep(Math.atan2(iy - a.cy, ix - a.cx), a.a0, a.sweep, a.isFullCircle) &&
          angleInArcSweep(Math.atan2(iy - b.cy, ix - b.cx), b.a0, b.sweep, b.isFullCircle)
        ) {
          return 0;
        }
      }
    }
    const phiAB = Math.atan2(dy, dx);
    const phiBA = phiAB + Math.PI;
    for (const angA of [phiAB, phiBA]) {
      if (!angleInArcSweep(angA, a.a0, a.sweep, a.isFullCircle)) continue;
      const ax = a.cx + a.r * Math.cos(angA);
      const ay = a.cy + a.r * Math.sin(angA);
      for (const angB of [phiAB, phiBA]) {
        if (!angleInArcSweep(angB, b.a0, b.sweep, b.isFullCircle)) continue;
        const bx = b.cx + b.r * Math.cos(angB);
        const by = b.cy + b.r * Math.sin(angB);
        const dist = Math.hypot(ax - bx, ay - by);
        if (dist < best) best = dist;
      }
    }
  }
  if (!a.isFullCircle) {
    best = Math.min(best, distPointToArc(a.p0[0], a.p0[1], b), distPointToArc(a.p1[0], a.p1[1], b));
  }
  if (!b.isFullCircle) {
    best = Math.min(best, distPointToArc(b.p0[0], b.p0[1], a), distPointToArc(b.p1[0], b.p1[1], a));
  }
  return best;
}

function boxesSeparated(
  aMinX: number, aMinY: number, aMaxX: number, aMaxY: number,
  bMinX: number, bMinY: number, bMaxX: number, bMaxY: number,
  tol: number,
): boolean {
  return aMaxX < bMinX - tol || bMaxX < aMinX - tol || aMaxY < bMinY - tol || bMaxY < aMinY - tol;
}

function segmentsTouchOrIntersect(a: ResolvedSeg2D, b: ResolvedSeg2D, tol: number): boolean {
  if (boxesSeparated(a.minX, a.minY, a.maxX, a.maxY, b.minX, b.minY, b.maxX, b.maxY, tol)) {
    return false;
  }
  const tolSq = tol * tol;
  if (a.kind === 'line' && b.kind === 'line') {
    return segSegDistSq(a.p0, a.p1, b.p0, b.p1) <= tolSq;
  }
  if (a.kind === 'line' && b.kind === 'arc') return distLineToArc(a.p0, a.p1, b) <= tol;
  if (a.kind === 'arc' && b.kind === 'line') return distLineToArc(b.p0, b.p1, a) <= tol;
  if (a.kind === 'arc' && b.kind === 'arc') return distArcToArc(a, b) <= tol;
  if (a.kind === 'nurbs' && b.kind !== 'nurbs') {
    const pts = a.samples;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      if (boxesSeparated(Math.min(p0[0], p1[0]), Math.min(p0[1], p1[1]), Math.max(p0[0], p1[0]), Math.max(p0[1], p1[1]), b.minX, b.minY, b.maxX, b.maxY, tol)) {
        continue;
      }
      if (b.kind === 'line') {
        if (segSegDistSq(p0, p1, b.p0, b.p1) <= tolSq) return true;
      } else if (distLineToArc(p0, p1, b) <= tol) {
        return true;
      }
    }
    return false;
  }
  if (b.kind === 'nurbs' && a.kind !== 'nurbs') {
    return segmentsTouchOrIntersect(b, a, tol);
  }
  const ptsA = (a as NurbsSeg2D).samples;
  const ptsB = (b as NurbsSeg2D).samples;
  for (let i = 0; i < ptsA.length - 1; i++) {
    const a0 = ptsA[i];
    const a1 = ptsA[i + 1];
    const aMinX = Math.min(a0[0], a1[0]);
    const aMaxX = Math.max(a0[0], a1[0]);
    const aMinY = Math.min(a0[1], a1[1]);
    const aMaxY = Math.max(a0[1], a1[1]);
    if (boxesSeparated(aMinX, aMinY, aMaxX, aMaxY, b.minX, b.minY, b.maxX, b.maxY, tol)) continue;
    for (let j = 0; j < ptsB.length - 1; j++) {
      const b0 = ptsB[j];
      const b1 = ptsB[j + 1];
      if (boxesSeparated(aMinX, aMinY, aMaxX, aMaxY, Math.min(b0[0], b1[0]), Math.min(b0[1], b1[1]), Math.max(b0[0], b1[0]), Math.max(b0[1], b1[1]), tol)) {
        continue;
      }
      if (segSegDistSq(a0, a1, b0, b1) <= tolSq) return true;
    }
  }
  return false;
}

export function loopsTouchOrIntersect2D(a: AnalyzedLoop2D, b: AnalyzedLoop2D, tol: number): boolean {
  if (boxesSeparated(a.minX, a.minY, a.maxX, a.maxY, b.minX, b.minY, b.maxX, b.maxY, tol)) {
    return false;
  }
  if (a.circle && b.circle) {
    const d = Math.hypot(a.circle.cx - b.circle.cx, a.circle.cy - b.circle.cy);
    return d <= a.circle.r + b.circle.r + tol && d >= Math.abs(a.circle.r - b.circle.r) - tol;
  }
  for (const segA of a.segments) {
    if (boxesSeparated(segA.minX, segA.minY, segA.maxX, segA.maxY, b.minX, b.minY, b.maxX, b.maxY, tol)) {
      continue;
    }
    for (const segB of b.segments) {
      if (segmentsTouchOrIntersect(segA, segB, tol)) return true;
    }
  }
  return false;
}

function signedChordWindingAngle(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const ux = ax - px;
  const uy = ay - py;
  const vx = bx - px;
  const vy = by - py;
  return Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
}

export function isPointStrictlyInsideLoop2D(
  px: number,
  py: number,
  loop: AnalyzedLoop2D,
  tol: number,
): boolean {
  if (px <= loop.minX + tol || px >= loop.maxX - tol || py <= loop.minY + tol || py >= loop.maxY - tol) {
    return false;
  }
  if (loop.circle) {
    return Math.hypot(px - loop.circle.cx, py - loop.circle.cy) < loop.circle.r - tol;
  }
  for (const seg of loop.segments) {
    if (distPointToSegObj(px, py, seg) <= tol) return false;
  }
  let totalAngle = 0;
  for (const seg of loop.segments) {
    if (seg.kind === 'line') {
      totalAngle += signedChordWindingAngle(px, py, seg.p0[0], seg.p0[1], seg.p1[0], seg.p1[1]);
    } else if (seg.kind === 'arc') {
      const subCount = Math.max(1, Math.ceil(Math.abs(seg.sweep) / (Math.PI / 2)));
      const subSweep = seg.sweep / subCount;
      const inDisk = Math.hypot(px - seg.cx, py - seg.cy) < seg.r;
      for (let k = 0; k < subCount; k++) {
        const aA = seg.a0 + k * subSweep;
        const aB = seg.a0 + (k + 1) * subSweep;
        const ax = k === 0 ? seg.p0[0] : seg.cx + seg.r * Math.cos(aA);
        const ay = k === 0 ? seg.p0[1] : seg.cy + seg.r * Math.sin(aA);
        const bx = k === subCount - 1 && !seg.isFullCircle ? seg.p1[0] : seg.cx + seg.r * Math.cos(aB);
        const by = k === subCount - 1 && !seg.isFullCircle ? seg.p1[1] : seg.cy + seg.r * Math.sin(aB);
        let da = signedChordWindingAngle(px, py, ax, ay, bx, by);
        if (inDisk) {
          const cdx = bx - ax;
          const cdy = by - ay;
          const cLen = Math.hypot(cdx, cdy);
          const chordCross = cdx * (py - ay) - cdy * (px - ax);
          const onChord =
            cLen > 1e-12 &&
            Math.abs(chordCross) <= 1e-11 * cLen &&
            (px - ax) * cdx + (py - ay) * cdy > 0 &&
            (px - ax) * cdx + (py - ay) * cdy < cLen * cLen;
          if (seg.direction === 'ccw') {
            if (onChord) da = Math.PI;
            else if (chordCross < 0) da += TWO_PI;
          } else {
            if (onChord) da = -Math.PI;
            else if (chordCross > 0) da -= TWO_PI;
          }
        }
        totalAngle += da;
      }
    } else {
      const pts = seg.samples;
      for (let k = 0; k < pts.length - 1; k++) {
        totalAngle += signedChordWindingAngle(px, py, pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]);
      }
    }
  }
  return Math.abs(totalAngle) > Math.PI;
}

export function validateHolesAgainstOuterLoops2D(
  outerLoopsSegs: readonly (readonly LoopSegment[])[],
  existingHoles: readonly (readonly LoopSegment[])[],
  newHoles: readonly (readonly LoopSegment[])[],
): void {
  const tol = 1e-5;
  const outers = outerLoopsSegs.map(buildAnalyzedLoop2D);
  const allPrev = existingHoles.map(buildAnalyzedLoop2D);
  for (const hSegs of newHoles) {
    const h = buildAnalyzedLoop2D(hSegs);
    for (const outer of outers) {
      if (loopsTouchOrIntersect2D(h, outer, tol)) {
        throw new Error('hole must lie strictly inside the outer profile (not touch or cross outer boundary)');
      }
    }
    let containedInAny = false;
    let withinAnyBounds = false;
    for (const outer of outers) {
      if (
        h.minX <= outer.minX + tol ||
        h.maxX >= outer.maxX - tol ||
        h.minY <= outer.minY + tol ||
        h.maxY >= outer.maxY - tol
      ) {
        continue;
      }
      withinAnyBounds = true;
      if (h.witnessPoints.every((wp) => isPointStrictlyInsideLoop2D(wp[0], wp[1], outer, tol))) {
        containedInAny = true;
        break;
      }
    }
    if (!containedInAny) {
      throw new Error(
        withinAnyBounds
          ? 'hole lies outside outer profile (must lie strictly inside the outer profile)'
          : 'hole lies outside outer profile (must lie strictly inside the outer profile bounds)',
      );
    }
    for (const prev of allPrev) {
      if (boxesSeparated(h.minX, h.minY, h.maxX, h.maxY, prev.minX, prev.minY, prev.maxX, prev.maxY, tol)) {
        continue;
      }
      if (loopsTouchOrIntersect2D(h, prev, tol)) {
        throw new Error('holes overlap: hole boundaries must not touch or cross each other');
      }
      const hInPrev = h.witnessPoints.length > 0 && isPointStrictlyInsideLoop2D(h.witnessPoints[0][0], h.witnessPoints[0][1], prev, 0);
      const prevInH = prev.witnessPoints.length > 0 && isPointStrictlyInsideLoop2D(prev.witnessPoints[0][0], prev.witnessPoints[0][1], h, 0);
      if (hInPrev || prevInH) {
        throw new Error('nested holes are not allowed (one hole lies inside another)');
      }
    }
    allPrev.push(h);
  }
}

export function validateHolesAgainstOuterLoop2D(
  outerSegs: readonly LoopSegment[],
  existingHoles: readonly (readonly LoopSegment[])[],
  newHoles: readonly (readonly LoopSegment[])[],
): void {
  validateHolesAgainstOuterLoops2D([outerSegs], existingHoles, newHoles);
}
