import { type Brep } from '@barocss/cad-model/engine';
import type { BarocadFaceDirection } from '../types.js';
import type { ArcSweepSpec } from './builderSharedHelpers.js';
import { parseVec2 } from './parseHelpers.js';

export interface PlanarInnerBoreSpec {
  readonly radius: number;
  readonly du: number;
  readonly dv: number;
}

export interface PlanarOffsetHostLike {
  readonly center: readonly [number, number, number];
  readonly normal: readonly [number, number, number];
  readonly uAxis: readonly [number, number, number];
  readonly vAxis: readonly [number, number, number];
  readonly maxRadius: number;
  readonly minRadius: number;
  readonly boreCenterOffset?: readonly [number, number];
  readonly innerBores?: readonly PlanarInnerBoreSpec[];
  readonly halfU: number;
  readonly halfV: number;
  readonly isCircular: boolean;
  readonly bodyThickness: number;
}

function dot3Arr(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3Arr(a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function tryExactNurbsCircle(
  curve: NonNullable<Brep['edges'][number]['curve']>,
): { center: [number, number, number]; radius: number } | null {
  const cps = curve.controlPoints;
  const w = curve.weights;
  if (curve.degree !== 2 || !w || cps.length !== 9 || w.length !== 9) return null;
  if (Math.abs(w[0] - 1) > 1e-4 || Math.abs(w[2] - 1) > 1e-4 || Math.abs(w[4] - 1) > 1e-4 || Math.abs(w[6] - 1) > 1e-4) {
    return null;
  }
  const p0 = cps[0];
  const p2 = cps[2];
  const p4 = cps[4];
  const p6 = cps[6];
  const cx = 0.25 * (p0[0] + p2[0] + p4[0] + p6[0]);
  const cy = 0.25 * (p0[1] + p2[1] + p4[1] + p6[1]);
  const cz = 0.25 * (p0[2] + p2[2] + p4[2] + p6[2]);
  const r0 = Math.hypot(p0[0] - cx, p0[1] - cy, p0[2] - cz);
  const r2 = Math.hypot(p2[0] - cx, p2[1] - cy, p2[2] - cz);
  const r4 = Math.hypot(p4[0] - cx, p4[1] - cy, p4[2] - cz);
  const r6 = Math.hypot(p6[0] - cx, p6[1] - cy, p6[2] - cz);
  if (!Number.isFinite(r0) || r0 <= 1e-4) return null;
  const tol = Math.max(1e-3, r0 * 1e-3);
  if (Math.abs(r2 - r0) > tol || Math.abs(r4 - r0) > tol || Math.abs(r6 - r0) > tol) return null;
  return { center: [cx, cy, cz], radius: r0 };
}

function evalNurbsCurve3D(
  curve: NonNullable<Brep['edges'][number]['curve']>,
  u: number,
): [number, number, number] | null {
  const cps = curve.controlPoints;
  const knots = curve.knots;
  const p = curve.degree;
  const n = cps.length;
  if (n < p + 1 || !knots || knots.length < n + p + 1) return null;
  const w = curve.weights;
  const uMin = knots[p];
  const uMax = knots[n];
  if (!Number.isFinite(uMin) || !Number.isFinite(uMax) || uMax <= uMin) return null;
  const uu = Math.min(uMax, Math.max(uMin, u));
  let span = p;
  if (uu >= uMax) {
    span = n - 1;
  } else {
    while (span + 1 < n && knots[span + 1] <= uu) span++;
  }
  const N = new Array<number>(p + 1).fill(0);
  N[0] = 1;
  const left = new Array<number>(p + 1).fill(0);
  const right = new Array<number>(p + 1).fill(0);
  for (let j = 1; j <= p; j++) {
    left[j] = uu - knots[span + 1 - j];
    right[j] = knots[span + j] - uu;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom > 1e-15 ? N[r] / denom : 0;
      N[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    N[j] = saved;
  }
  let x = 0, y = 0, z = 0, ws = 0;
  for (let j = 0; j <= p; j++) {
    const idx = span - p + j;
    const wi = w ? (w[idx] ?? 1) : 1;
    const b = N[j] * wi;
    x += b * cps[idx][0];
    y += b * cps[idx][1];
    z += b * cps[idx][2];
    ws += b;
  }
  if (!Number.isFinite(ws) || Math.abs(ws) <= 1e-15) return null;
  return [x / ws, y / ws, z / ws];
}

function circumcircle3D(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  c: readonly [number, number, number],
): { center: [number, number, number]; radius: number } | null {
  const ab: [number, number, number] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac: [number, number, number] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const cr = cross3Arr(ab, ac);
  const crSq = dot3Arr(cr, cr);
  if (!Number.isFinite(crSq) || crSq <= 1e-12) return null;
  const abSq = dot3Arr(ab, ab);
  const acSq = dot3Arr(ac, ac);
  const t1 = cross3Arr(cr, ab);
  const t2 = cross3Arr(ac, cr);
  const inv = 1 / (2 * crSq);
  const cx = a[0] + (t1[0] * acSq + t2[0] * abSq) * inv;
  const cy = a[1] + (t1[1] * acSq + t2[1] * abSq) * inv;
  const cz = a[2] + (t1[2] * acSq + t2[2] * abSq) * inv;
  const r = Math.hypot(a[0] - cx, a[1] - cy, a[2] - cz);
  if (!Number.isFinite(r) || r <= 1e-4) return null;
  return { center: [cx, cy, cz], radius: r };
}

export function tryFitArcCircleAndSamples(
  curve: NonNullable<Brep['edges'][number]['curve']>,
): { circle: { center: [number, number, number]; radius: number } | null; samples: [number, number, number][] } {
  const exact = tryExactNurbsCircle(curve);
  const knots = curve.knots;
  const p = curve.degree;
  const n = curve.controlPoints.length;
  const samples: [number, number, number][] = [];
  if (knots && knots.length >= n + p + 1 && knots[n] > knots[p]) {
    const u0 = knots[p];
    const u1 = knots[n];
    const steps = p >= 2 ? 8 : 2;
    for (let k = 0; k <= steps; k++) {
      const pt = evalNurbsCurve3D(curve, u0 + ((u1 - u0) * k) / steps);
      if (pt) samples.push(pt);
    }
  }
  if (exact) return { circle: exact, samples };
  if (p < 2 || samples.length < 5) return { circle: null, samples };
  const p0 = samples[0];
  const pEnd = samples[samples.length - 1];
  const closed = Math.hypot(p0[0] - pEnd[0], p0[1] - pEnd[1], p0[2] - pEnd[2]) <= 1e-4;
  const fit = closed
    ? circumcircle3D(samples[0], samples[Math.floor(samples.length / 3)], samples[Math.floor((2 * samples.length) / 3)])
    : circumcircle3D(p0, samples[Math.floor(samples.length / 2)], pEnd);
  if (!fit) return { circle: null, samples };
  const tol = Math.max(2e-3, fit.radius * 2e-3);
  for (const s of samples) {
    const d = Math.hypot(s[0] - fit.center[0], s[1] - fit.center[1], s[2] - fit.center[2]);
    if (Math.abs(d - fit.radius) > tol) return { circle: null, samples };
  }
  return { circle: fit, samples };
}

export function findConcentricInnerBore(
  circles: readonly { center: [number, number, number]; radius: number }[],
  uAxis: readonly [number, number, number],
  vAxis: readonly [number, number, number],
  centerU: number,
  centerV: number,
  maxRadius: number,
): PlanarInnerBoreSpec {
  let innerR = 0;
  let du = 0;
  let dv = 0;
  const centerTol = Math.max(0.5, maxRadius * 0.15);
  for (const c of circles) {
    if (!(c.radius > 0.05 && c.radius < maxRadius - 0.05)) continue;
    const cu = dot3Arr(c.center, uAxis);
    const cv = dot3Arr(c.center, vAxis);
    if (Math.hypot(cu - centerU, cv - centerV) <= centerTol && c.radius > innerR) {
      innerR = c.radius;
      du = cu - centerU;
      dv = cv - centerV;
    }
  }
  return { radius: innerR, du, dv };
}

export function collectInteriorBores(
  circles: readonly { center: [number, number, number]; radius: number }[],
  uAxis: readonly [number, number, number],
  vAxis: readonly [number, number, number],
  centerU: number,
  centerV: number,
  maxRadius: number,
  bounds:
    | { readonly isCircular: true }
    | { readonly isCircular: false; readonly minU: number; readonly maxU: number; readonly minV: number; readonly maxV: number },
): PlanarInnerBoreSpec[] {
  const bores: PlanarInnerBoreSpec[] = [];
  for (const c of circles) {
    if (!Number.isFinite(c.radius) || !(c.radius > 0.05 && c.radius < maxRadius - 0.05)) continue;
    const cu = dot3Arr(c.center, uAxis);
    const cv = dot3Arr(c.center, vAxis);
    if (!Number.isFinite(cu) || !Number.isFinite(cv)) continue;
    const du = cu - centerU;
    const dv = cv - centerV;
    const strictlyInside = bounds.isCircular
      ? Math.hypot(du, dv) + c.radius < maxRadius - 1e-2
      : cu - c.radius > bounds.minU + 1e-2 &&
        cu + c.radius < bounds.maxU - 1e-2 &&
        cv - c.radius > bounds.minV + 1e-2 &&
        cv + c.radius < bounds.maxV - 1e-2;
    if (!strictlyInside) continue;
    bores.push({ radius: c.radius, du, dv });
  }
  return bores;
}

/** Parses optional planar `scale_ticks at=[u, v]` 2D face-local offset in mm. */
export function parsePlanarScaleTicksOffset(
  rawAt: string | undefined,
  env: Readonly<Record<string, number>>,
  sideRaw: BarocadFaceDirection,
): readonly [number, number] | undefined {
  if (rawAt === undefined) return undefined;
  let uv: [number, number];
  try {
    uv = parseVec2(rawAt, env, 'length', 'scale_ticks at');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/Expected 2 components|Expected \[u,v\]/i.test(msg)) {
      throw new Error(
        `Invalid scale_ticks at "${rawAt}" (expects face-local 2D [u, v] offset from the "${sideRaw}" face center, not 3D [x, y, z]; front/back uses u=±Y,v=Z, left/right uses u=∓X,v=Z, top/bottom uses u=X,v=±Y)`,
      );
    }
    throw err;
  }
  if (!Number.isFinite(uv[0]) || !Number.isFinite(uv[1])) {
    throw new Error(`Invalid scale_ticks at "${rawAt}" (must be finite [u, v] mm)`);
  }
  return [uv[0], uv[1]];
}

const FULL_CIRCLE_ARC: ArcSweepSpec = { startDeg: 0, spanDeg: 360, clockwise: false };

const CARDINAL_TRIG: readonly (readonly [number, number, number])[] = [
  [0, 1, 0],
  [90, 0, 1],
  [180, -1, 0],
  [270, 0, -1],
];

export interface ArcTrigExtrema {
  readonly isFullCircle: boolean;
  readonly a0Deg: number;
  readonly a1Deg: number;
  readonly minCos: number;
  readonly maxCos: number;
  readonly minSin: number;
  readonly maxSin: number;
}

function cosSinDeg(deg: number): readonly [number, number] {
  const mod = ((deg % 360) + 360) % 360;
  if (Math.abs(mod) <= 1e-12 || Math.abs(mod - 360) <= 1e-12) return [1, 0];
  if (Math.abs(mod - 90) <= 1e-12) return [0, 1];
  if (Math.abs(mod - 180) <= 1e-12) return [-1, 0];
  if (Math.abs(mod - 270) <= 1e-12) return [0, -1];
  const rad = (deg * Math.PI) / 180;
  return [Math.cos(rad), Math.sin(rad)];
}

/** Exact closed-arc angle membership test modulo 360° for `a0Deg <= a1Deg`. */
export function angleInClosedArc(phiDeg: number, a0Deg: number, a1Deg: number): boolean {
  if (!Number.isFinite(phiDeg) || !Number.isFinite(a0Deg) || !Number.isFinite(a1Deg)) return false;
  if (a1Deg - a0Deg >= 360 - 1e-6) return true;
  const eps = 1e-9;
  return Math.ceil((a0Deg - eps - phiDeg) / 360) <= (a1Deg + eps - phiDeg) / 360;
}

/** Computes exact analytic min/max cosine and sine over the closed arc interval. */
export function computeArcTrigExtrema(arc: ArcSweepSpec): ArcTrigExtrema {
  if (!Number.isFinite(arc.startDeg) || !Number.isFinite(arc.spanDeg) || arc.spanDeg <= 0) {
    throw new Error('Invalid arc sweep specification (startDeg and spanDeg must be finite with spanDeg > 0)');
  }
  if (arc.spanDeg >= 360 - 1e-6) {
    return {
      isFullCircle: true,
      a0Deg: arc.startDeg,
      a1Deg: arc.startDeg + 360,
      minCos: -1,
      maxCos: 1,
      minSin: -1,
      maxSin: 1,
    };
  }
  const a0Deg = arc.clockwise ? arc.startDeg - arc.spanDeg : arc.startDeg;
  const a1Deg = arc.clockwise ? arc.startDeg : arc.startDeg + arc.spanDeg;
  const [c0, s0] = cosSinDeg(a0Deg);
  const [c1, s1] = cosSinDeg(a1Deg);
  let minCos = Math.min(c0, c1);
  let maxCos = Math.max(c0, c1);
  let minSin = Math.min(s0, s1);
  let maxSin = Math.max(s0, s1);
  for (const [deg, c, s] of CARDINAL_TRIG) {
    if (angleInClosedArc(deg, a0Deg, a1Deg)) {
      if (c < minCos) minCos = c;
      if (c > maxCos) maxCos = c;
      if (s < minSin) minSin = s;
      if (s > maxSin) maxSin = s;
    }
  }
  return { isFullCircle: false, a0Deg, a1Deg, minCos, maxCos, minSin, maxSin };
}

/**
 * Computes exact necessary-and-sufficient radial bounds `[minAllowedR, maxAllowedR]` so that
 * every point `(du + r*cos(theta), dv + r*sin(theta))` for `theta in arc` stays inside the planar face.
 */
export function computePlanarArcRadiusBounds(
  host: Pick<PlanarOffsetHostLike, 'isCircular' | 'maxRadius' | 'halfU' | 'halfV'>,
  du: number,
  dv: number,
  arc: ArcSweepSpec = FULL_CIRCLE_ARC,
): { readonly minAllowedR: number; readonly maxAllowedR: number } {
  if (
    !Number.isFinite(du) ||
    !Number.isFinite(dv) ||
    !Number.isFinite(host.maxRadius) ||
    !Number.isFinite(host.halfU) ||
    !Number.isFinite(host.halfV)
  ) {
    return { minAllowedR: Infinity, maxAllowedR: -Infinity };
  }
  const extrema = computeArcTrigExtrema(arc);
  if (host.isCircular) {
    const faceR = host.maxRadius;
    const distSq = du * du + dv * dv;
    const dist = Math.sqrt(distSq);
    let maxProj = 0;
    if (dist > 1e-12) {
      if (extrema.isFullCircle) {
        maxProj = dist;
      } else {
        const [c0, s0] = cosSinDeg(extrema.a0Deg);
        const [c1, s1] = cosSinDeg(extrema.a1Deg);
        maxProj = Math.max(du * c0 + dv * s0, du * c1 + dv * s1);
        const phiDeg = (Math.atan2(dv, du) * 180) / Math.PI;
        if (angleInClosedArc(phiDeg, extrema.a0Deg, extrema.a1Deg)) {
          maxProj = Math.max(maxProj, dist);
        }
      }
    }
    const disc = maxProj * maxProj - (distSq - faceR * faceR);
    if (!Number.isFinite(disc) || disc < -1e-9) {
      return { minAllowedR: Infinity, maxAllowedR: -Infinity };
    }
    const root = Math.sqrt(Math.max(0, disc));
    return { minAllowedR: Math.max(0, -maxProj - root), maxAllowedR: -maxProj + root };
  }
  let rLo = 0;
  let rHi = Infinity;
  const constraints: readonly (readonly [number, number])[] = [
    [extrema.maxCos, host.halfU - du],
    [-extrema.minCos, host.halfU + du],
    [extrema.maxSin, host.halfV - dv],
    [-extrema.minSin, host.halfV + dv],
  ];
  for (const [a, b] of constraints) {
    if (a > 1e-12) {
      const ub = b / a;
      if (ub < rHi) rHi = ub;
    } else if (a < -1e-12) {
      const lb = b / a;
      if (lb > rLo) rLo = lb;
    } else if (b < -1e-6) {
      return { minAllowedR: Infinity, maxAllowedR: -Infinity };
    }
  }
  return { minAllowedR: rLo, maxAllowedR: rHi };
}

function pointToRadialSegmentDist(
  bx: number,
  by: number,
  cosT: number,
  sinT: number,
  innerR: number,
  outerR: number,
): number {
  const tProj = bx * cosT + by * sinT;
  const tClamped = Math.min(outerR, Math.max(innerR, tProj));
  return Math.hypot(bx - tClamped * cosT, by - tClamped * sinT);
}

/** Exact minimum Euclidean distance from `(bx, by)` to the annular sector `[innerR, outerR] x arc`. */
export function distanceToAnnularSector(
  bx: number,
  by: number,
  innerR: number,
  outerR: number,
  arc: ArcSweepSpec = FULL_CIRCLE_ARC,
): number {
  const dB = Math.hypot(bx, by);
  if (dB <= 1e-12) return innerR;
  const extrema = computeArcTrigExtrema(arc);
  const phiDeg = (Math.atan2(by, bx) * 180) / Math.PI;
  if (extrema.isFullCircle || angleInClosedArc(phiDeg, extrema.a0Deg, extrema.a1Deg)) {
    if (dB < innerR) return innerR - dB;
    if (dB > outerR) return dB - outerR;
    return 0;
  }
  const [c0, s0] = cosSinDeg(extrema.a0Deg);
  const [c1, s1] = cosSinDeg(extrema.a1Deg);
  return Math.min(
    pointToRadialSegmentDist(bx, by, c0, s0, innerR, outerR),
    pointToRadialSegmentDist(bx, by, c1, s1, innerR, outerR),
  );
}

/** Applies a 2D face-local `at=[u, v]` offset and arc sweep bounds to a planar `scale_ticks` host. */
export function applyPlanarScaleTicksOffset<T extends PlanarOffsetHostLike>(
  host: T,
  offset: readonly [number, number] | undefined,
  sideRaw: BarocadFaceDirection,
  targetId: string,
  arc: ArcSweepSpec = FULL_CIRCLE_ARC,
): {
  readonly host: T;
  readonly boreOffset: number;
  readonly boreRadius: number;
  readonly boreCenter: readonly [number, number];
  readonly nonCoaxialBores: readonly PlanarInnerBoreSpec[];
  readonly minAllowedR: number;
  readonly hasNonZeroAt: boolean;
} {
  const boreRadius = host.minRadius;
  const rawBoreCenter = host.boreCenterOffset;
  const boreDu = rawBoreCenter && Number.isFinite(rawBoreCenter[0]) ? rawBoreCenter[0] : 0;
  const boreDv = rawBoreCenter && Number.isFinite(rawBoreCenter[1]) ? rawBoreCenter[1] : 0;
  const du = offset ? offset[0] : 0;
  const dv = offset ? offset[1] : 0;
  const dist = Math.hypot(du, dv);
  const collectNonCoaxial = (skipPrimary: boolean): PlanarInnerBoreSpec[] => {
    const out: PlanarInnerBoreSpec[] = [];
    if (!host.innerBores || host.innerBores.length === 0) return out;
    for (const b of host.innerBores) {
      if (!Number.isFinite(b.radius) || b.radius <= 0 || !Number.isFinite(b.du) || !Number.isFinite(b.dv)) continue;
      if (Math.hypot(du - b.du, dv - b.dv) <= 1e-3) continue;
      if (skipPrimary && boreRadius > 0 && Math.hypot(b.du - boreDu, b.dv - boreDv) <= 1e-3 && Math.abs(b.radius - boreRadius) <= 1e-3) {
        continue;
      }
      out.push(b);
    }
    return out;
  };
  if (dist <= 1e-6) {
    const bounds = computePlanarArcRadiusBounds(host, 0, 0, arc);
    const localMaxR = Number.isFinite(bounds.maxAllowedR) && bounds.maxAllowedR > host.maxRadius
      ? bounds.maxAllowedR
      : host.maxRadius;
    return {
      host: localMaxR !== host.maxRadius ? { ...host, maxRadius: localMaxR } : host,
      boreOffset: 0,
      boreRadius,
      boreCenter: [boreDu, boreDv],
      nonCoaxialBores: collectNonCoaxial(true),
      minAllowedR: 0,
      hasNonZeroAt: false,
    };
  }
  const bounds = computePlanarArcRadiusBounds(host, du, dv, arc);
  const localMaxR = bounds.maxAllowedR;
  const minAllowedR = bounds.minAllowedR;
  const availableSpan = localMaxR - minAllowedR;
  if (
    !Number.isFinite(localMaxR) ||
    !Number.isFinite(minAllowedR) ||
    localMaxR <= 0.2 ||
    availableSpan <= 0.2
  ) {
    const scopeDesc = host.isCircular
      ? `circular face maxRadius=${host.maxRadius.toFixed(3)} mm`
      : `face half-extents ${host.halfU.toFixed(3)}×${host.halfV.toFixed(3)} mm`;
    const roomMm = Number.isFinite(localMaxR) && Number.isFinite(availableSpan)
      ? Math.min(localMaxR, availableSpan)
      : 0;
    throw new Error(
      `Invalid scale_ticks at "[${du}, ${dv}]" on "${targetId}" ${sideRaw} face: offset leaves insufficient room (${roomMm.toFixed(3)} mm <= 0.2 mm within ${scopeDesc})`,
    );
  }
  const shiftedCenter: [number, number, number] = [
    host.center[0] + host.uAxis[0] * du + host.vAxis[0] * dv,
    host.center[1] + host.uAxis[1] * du + host.vAxis[1] * dv,
    host.center[2] + host.uAxis[2] * du + host.vAxis[2] * dv,
  ];
  let coaxialBoreRadius = 0;
  const boreDist = Math.hypot(du - boreDu, dv - boreDv);
  if (boreRadius > 0 && boreDist <= 1e-3) {
    coaxialBoreRadius = boreRadius;
  }
  if (host.innerBores && host.innerBores.length > 0) {
    for (const b of host.innerBores) {
      if (!Number.isFinite(b.radius) || b.radius <= 0 || !Number.isFinite(b.du) || !Number.isFinite(b.dv)) continue;
      if (Math.hypot(du - b.du, dv - b.dv) <= 1e-3 && b.radius > coaxialBoreRadius) {
        coaxialBoreRadius = b.radius;
      }
    }
  }
  const coaxialWithPrimaryBore = boreRadius > 0 && boreDist <= 1e-3;
  return {
    host: {
      ...host,
      center: shiftedCenter,
      maxRadius: localMaxR,
      minRadius: coaxialBoreRadius,
      halfU: Math.max(0, host.halfU - Math.abs(du)),
      halfV: Math.max(0, host.halfV - Math.abs(dv)),
    },
    boreOffset: coaxialWithPrimaryBore ? 0 : boreDist,
    boreRadius,
    boreCenter: [boreDu, boreDv],
    nonCoaxialBores: collectNonCoaxial(true),
    minAllowedR,
    hasNonZeroAt: true,
  };
}

/** Verifies an off-center planar dial or partial arc does not overlap any non-coaxial planar bore. */
export function assertOffCenterPlanarBoreClearance(
  outerR: number,
  h: number,
  boreRadius: number,
  boreOffset: number,
  offset: readonly [number, number] | undefined,
  arc: ArcSweepSpec = FULL_CIRCLE_ARC,
  boreCenter?: readonly [number, number],
  nonCoaxialBores?: readonly PlanarInnerBoreSpec[],
): void {
  const innerR = outerR - h;
  const du = offset ? offset[0] : 0;
  const dv = offset ? offset[1] : 0;
  const atStr = offset ? `[${offset[0]}, ${offset[1]}]` : '[0, 0]';
  if (boreRadius > 0 && boreOffset > 1e-6) {
    const bx = boreCenter ? boreCenter[0] - du : boreOffset;
    const by = boreCenter ? boreCenter[1] - dv : 0;
    const dist = distanceToAnnularSector(bx, by, innerR, outerR, arc);
    if (dist < boreRadius - 1e-4) {
      throw new Error(
        `scale_ticks at=${atStr} (r=${outerR.toFixed(3)} mm, h=${h.toFixed(3)} mm) overlaps planar bore (minRadius=${boreRadius.toFixed(3)} mm at face center)`,
      );
    }
  }
  if (nonCoaxialBores && nonCoaxialBores.length > 0) {
    for (const b of nonCoaxialBores) {
      const dist = distanceToAnnularSector(b.du - du, b.dv - dv, innerR, outerR, arc);
      if (dist < b.radius - 1e-4) {
        throw new Error(
          `scale_ticks at=${atStr} (r=${outerR.toFixed(3)} mm, h=${h.toFixed(3)} mm) overlaps planar bore (radius=${b.radius.toFixed(3)} mm at [${b.du.toFixed(3)}, ${b.dv.toFixed(3)}])`,
        );
      }
    }
  }
}
