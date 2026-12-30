import { type Brep } from '@barocss/cad-model/engine';
import type { BarocadFaceDirection } from '../types.js';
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

/** Applies a 2D face-local `at=[u, v]` offset to a planar `scale_ticks` host and validates face bounds. */
export function applyPlanarScaleTicksOffset<T extends PlanarOffsetHostLike>(
  host: T,
  offset: readonly [number, number] | undefined,
  sideRaw: BarocadFaceDirection,
  targetId: string,
): { readonly host: T; readonly boreOffset: number; readonly boreRadius: number; readonly hasNonZeroAt: boolean } {
  const boreRadius = host.minRadius;
  const rawBoreCenter = host.boreCenterOffset;
  const boreDu = rawBoreCenter && Number.isFinite(rawBoreCenter[0]) ? rawBoreCenter[0] : 0;
  const boreDv = rawBoreCenter && Number.isFinite(rawBoreCenter[1]) ? rawBoreCenter[1] : 0;
  if (!offset) return { host, boreOffset: 0, boreRadius, hasNonZeroAt: false };
  const [du, dv] = offset;
  const dist = Math.hypot(du, dv);
  if (dist <= 1e-6) return { host, boreOffset: 0, boreRadius, hasNonZeroAt: false };
  const localMaxR = host.isCircular
    ? host.maxRadius - dist
    : Math.min(host.halfU - Math.abs(du), host.halfV - Math.abs(dv));
  if (!Number.isFinite(localMaxR) || localMaxR <= 0.2) {
    const scopeDesc = host.isCircular
      ? `circular face maxRadius=${host.maxRadius.toFixed(3)} mm`
      : `face half-extents ${host.halfU.toFixed(3)}×${host.halfV.toFixed(3)} mm`;
    throw new Error(
      `Invalid scale_ticks at "[${du}, ${dv}]" on "${targetId}" ${sideRaw} face: offset leaves insufficient room (${localMaxR.toFixed(3)} mm <= 0.2 mm within ${scopeDesc})`,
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
    hasNonZeroAt: true,
  };
}

/** Verifies an off-center planar dial does not overlap a concentric bore at the original face center. */
export function assertOffCenterPlanarBoreClearance(
  outerR: number,
  h: number,
  boreRadius: number,
  boreOffset: number,
  offset: readonly [number, number] | undefined,
): void {
  if (boreRadius <= 0 || boreOffset <= 1e-6) return;
  if (boreOffset - outerR >= boreRadius - 1e-4 || (outerR - h) - boreOffset >= boreRadius - 1e-4) return;
  const atStr = offset ? `[${offset[0]}, ${offset[1]}]` : '[0, 0]';
  throw new Error(
    `scale_ticks at=${atStr} (r=${outerR.toFixed(3)} mm, h=${h.toFixed(3)} mm) overlaps planar bore (minRadius=${boreRadius.toFixed(3)} mm at face center)`,
  );
}
