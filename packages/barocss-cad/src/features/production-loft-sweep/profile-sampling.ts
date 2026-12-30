/**
 * Production Loft & Sweep Controls (#3492) — Profile resolution, arc-length sampling, and phase optimization.
 */
import { BrepError } from '../../brep/brep-core.js';
import { curveDomain, evaluateCurve } from '../../core/math.js';
import { add, addScaled, cross, dist2, dot, len, scale, sub, subScaled } from '../../core/vec3.js';
import type { Curve, Point, XY } from '../../types.js';
import { buildProfileLoop, type ProfileSegmentInput } from '../extruded-profile-solid.js';
import type { ProductionLoftSectionInput, ResolvedProfileSection } from './types.js';

export function prodLoftSafeId(raw: string): string {
  const s = raw.replace(/[^A-Za-z0-9_-]/g, '_');
  return /^[A-Za-z_]/.test(s) ? s : `_${s}`;
}

export function prodLoftSafeUnit(v: Point, label: string): Point {
  const l = len(v);
  if (!(l > 1e-12) || v.some((c: number) => !Number.isFinite(c))) {
    throw new BrepError('INPUT', `[INVALID_INPUT] ${label} must be a finite non-zero 3D vector.`);
  }
  return scale(v, 1 / l);
}

export function prodLoftWrap01(u: number): number {
  const r = u % 1;
  return r < 0 ? r + 1 : r;
}

export function prodLoftSignedArea2D(pts: readonly XY[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * s;
}

export function prodLoftLiftPoint(frame: ResolvedProfileSection['frame'], xy: XY): Point {
  return add(
    frame.origin,
    addScaled(scale(frame.xAxis, xy[0]), frame.yAxis, xy[1]),
  );
}

export function resolveSectionFrame(
  sec: Extract<ProductionLoftSectionInput, { readonly profile: readonly ProfileSegmentInput[] }>,
): ResolvedProfileSection['frame'] {
  if (sec.frame) {
    const xAxis = prodLoftSafeUnit([sec.frame.xAxis[0], sec.frame.xAxis[1], sec.frame.xAxis[2]], 'section frame xAxis');
    const yRaw: Point = [sec.frame.yAxis[0], sec.frame.yAxis[1], sec.frame.yAxis[2]];
    const yProj = subScaled(yRaw, xAxis, dot(yRaw, xAxis));
    const yAxis = prodLoftSafeUnit(yProj, 'section frame yAxis');
    const normal = prodLoftSafeUnit(cross(xAxis, yAxis), 'section frame normal');
    const origin: Point = [sec.frame.origin[0], sec.frame.origin[1], sec.frame.origin[2]];
    if (origin.some((c: number) => !Number.isFinite(c))) {
      throw new BrepError('INPUT', '[INVALID_INPUT] section frame origin must be finite.');
    }
    return { origin, xAxis, yAxis, normal };
  }
  const zVal = sec.z ?? 0;
  if (!Number.isFinite(zVal)) {
    throw new BrepError('INPUT', '[INVALID_INPUT] section z height must be finite.');
  }
  return {
    origin: [0, 0, zVal],
    xAxis: [1, 0, 0],
    yAxis: [0, 1, 0],
    normal: [0, 0, 1],
  };
}

export function sampleProfileLoopDense2D(
  profile: readonly ProfileSegmentInput[],
): { readonly pts: XY[]; readonly segCount: number } {
  const loop = buildProfileLoop(profile);
  const pts: XY[] = [];
  for (const seg of loop.segments) {
    if (seg.kind === 'line') {
      const steps = 8;
      for (let i = 0; i < steps; i++) {
        const t = i / steps;
        pts.push([
          seg.start[0] + t * (seg.end[0] - seg.start[0]),
          seg.start[1] + t * (seg.end[1] - seg.start[1]),
        ]);
      }
    } else if (seg.kind === 'arc') {
      const steps = Math.max(12, Math.ceil((Math.abs(seg.sweep) / (Math.PI / 2)) * 12));
      for (let i = 0; i < steps; i++) {
        const ang = seg.startAngle + (seg.sweep * i) / steps;
        pts.push([
          seg.center[0] + seg.radius * Math.cos(ang),
          seg.center[1] + seg.radius * Math.sin(ang),
        ]);
      }
    } else {
      const steps = 16;
      const curve3: Curve = {
        kind: 'curve',
        id: '_prof_nurbs',
        degree: seg.degree,
        knots: [...seg.knots],
        controlPoints: seg.controlPoints.map(p => [p[0], p[1], 0] as Point),
        weights: [...seg.weights],
      };
      const [t0, t1] = curveDomain(curve3);
      for (let i = 0; i < steps; i++) {
        const p = evaluateCurve(curve3, t0 + ((t1 - t0) * i) / steps);
        pts.push([p[0], p[1]]);
      }
    }
  }
  if (prodLoftSignedArea2D(pts) < 0) {
    pts.reverse();
  }
  return { pts, segCount: loop.segments.length };
}

export function buildResolvedProfileSection(
  sec: Extract<ProductionLoftSectionInput, { readonly profile: readonly ProfileSegmentInput[] }>,
  originalIndex: number,
): ResolvedProfileSection {
  const frame = resolveSectionFrame(sec);
  const { pts, segCount } = sampleProfileLoopDense2D(sec.profile);
  if (pts.length < 3) {
    throw new BrepError('INPUT', `[INVALID_INPUT] Loft section ${originalIndex} has fewer than 3 profile points.`);
  }
  const cumArc: number[] = [0];
  let total = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    total += dist2(b, a);
    cumArc.push(total);
  }
  if (!(total > 1e-9)) {
    throw new BrepError('INPUT', `[INVALID_INPUT] Loft section ${originalIndex} has degenerate zero perimeter.`);
  }
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p[0];
    cy += p[1];
  }
  const centroid2D: XY = [cx / pts.length, cy / pts.length];
  const centroid3D = prodLoftLiftPoint(frame, centroid2D);
  return {
    originalIndex,
    segmentCount: segCount,
    frame,
    dense2D: pts,
    cumArc,
    perimeter: total,
    centroid2D,
    centroid3D,
  };
}

export function evalSectionAtU2D(sec: ResolvedProfileSection, uRaw: number): XY {
  const u = prodLoftWrap01(uRaw);
  const targetS = u * sec.perimeter;
  const n = sec.dense2D.length;
  let lo = 0;
  let hi = n;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (sec.cumArc[mid] <= targetS) lo = mid;
    else hi = mid;
  }
  const s0 = sec.cumArc[lo];
  const s1 = sec.cumArc[lo + 1];
  const frac = s1 > s0 + 1e-15 ? (targetS - s0) / (s1 - s0) : 0;
  const a = sec.dense2D[lo];
  const b = sec.dense2D[(lo + 1) % n];
  return [a[0] + frac * (b[0] - a[0]), a[1] + frac * (b[1] - a[1])];
}

export function evalSectionAtU3D(sec: ResolvedProfileSection, uRaw: number): Point {
  return prodLoftLiftPoint(sec.frame, evalSectionAtU2D(sec, uRaw));
}

export function sampleUniformRing3D(sec: ResolvedProfileSection, m: number, phaseU: number): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < m; i++) {
    out.push(evalSectionAtU3D(sec, phaseU + i / m));
  }
  return out;
}

export function findOptimalPhaseU(
  prevRing: readonly Point[],
  prevCentroid: Point,
  sec: ResolvedProfileSection,
  m: number,
): number {
  const prevDirs: Point[] = [];
  for (let i = 0; i < m; i++) {
    const d = sub(prevRing[i], prevCentroid);
    const l = len(d);
    prevDirs.push(l > 1e-12 ? scale(d, 1 / l) : [1, 0, 0]);
  }
  const coarseSteps = Math.max(36, m * 2);
  let bestPhase = 0;
  let bestCost = Infinity;
  for (let s = 0; s < coarseSteps; s++) {
    const phase = s / coarseSteps;
    let cost = 0;
    for (let i = 0; i < m; i++) {
      const p = evalSectionAtU3D(sec, phase + i / m);
      const d = sub(p, sec.centroid3D);
      const l = len(d);
      const dir = l > 1e-12 ? scale(d, 1 / l) : [1, 0, 0];
      const dx = dir[0] - prevDirs[i][0];
      const dy = dir[1] - prevDirs[i][1];
      const dz = dir[2] - prevDirs[i][2];
      cost += dx * dx + dy * dy + dz * dz;
    }
    if (cost < bestCost) {
      bestCost = cost;
      bestPhase = phase;
    }
  }
  let a = bestPhase - 1 / coarseSteps;
  let b = bestPhase + 1 / coarseSteps;
  const invPhi = 0.6180339887498949;
  for (let iter = 0; iter < 14; iter++) {
    const x1 = b - (b - a) * invPhi;
    const x2 = a + (b - a) * invPhi;
    let c1 = 0;
    let c2 = 0;
    for (let i = 0; i < m; i++) {
      const p1 = evalSectionAtU3D(sec, x1 + i / m);
      const d1 = sub(p1, sec.centroid3D);
      const l1 = len(d1) || 1;
      c1 += (d1[0] / l1 - prevDirs[i][0]) ** 2 + (d1[1] / l1 - prevDirs[i][1]) ** 2 + (d1[2] / l1 - prevDirs[i][2]) ** 2;

      const p2 = evalSectionAtU3D(sec, x2 + i / m);
      const d2 = sub(p2, sec.centroid3D);
      const l2 = len(d2) || 1;
      c2 += (d2[0] / l2 - prevDirs[i][0]) ** 2 + (d2[1] / l2 - prevDirs[i][1]) ** 2 + (d2[2] / l2 - prevDirs[i][2]) ** 2;
    }
    if (c1 < c2) b = x2;
    else a = x1;
  }
  return prodLoftWrap01(0.5 * (a + b));
}

export function sampleRingWithSyncPins(
  sec: ResolvedProfileSection,
  pinUs: readonly number[],
  m: number,
): Point[] {
  const k = pinUs.length;
  if (k === 1) {
    return sampleUniformRing3D(sec, m, pinUs[0]);
  }
  const intervals: number[] = [];
  let sumSpan = 0;
  for (let i = 0; i < k; i++) {
    const u0 = prodLoftWrap01(pinUs[i]);
    const u1 = prodLoftWrap01(pinUs[(i + 1) % k]);
    const span = u1 > u0 ? u1 - u0 : 1 - u0 + u1;
    intervals.push(span > 1e-9 ? span : 1 / k);
    sumSpan += intervals[i];
  }
  const counts: number[] = intervals.map(sp => Math.max(1, Math.round((sp / sumSpan) * m)));
  let totalC = counts.reduce((a, b) => a + b, 0);
  while (totalC > m) {
    let maxIdx = 0;
    for (let i = 1; i < counts.length; i++) if (counts[i] > counts[maxIdx]) maxIdx = i;
    if (counts[maxIdx] <= 1) break;
    counts[maxIdx]--;
    totalC--;
  }
  while (totalC < m) {
    let maxIdx = 0;
    for (let i = 1; i < intervals.length; i++) if (intervals[i] > intervals[maxIdx]) maxIdx = i;
    counts[maxIdx]++;
    totalC++;
  }
  const out: Point[] = [];
  for (let i = 0; i < k; i++) {
    const uStart = prodLoftWrap01(pinUs[i]);
    const span = intervals[i];
    const c = counts[i];
    for (let j = 0; j < c; j++) {
      out.push(evalSectionAtU3D(sec, uStart + (span * j) / c));
    }
  }
  return out;
}
