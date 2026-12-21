import { assertBoundaryBindings } from './brep-boundary-binding-internal.js';
// Mass properties of B-rep solids: closed form for prismatic solids (area moments of each slab's
// section times its height); for any other B-rep, quadrature over the exact surfaces (brep-mass-
// quadrature.ts), else exact integration of the display tessellation (exact for planar faces; for curved
// faces the chord error of the tessellation, reported). Bodies of facet faces and straight-edged planar faces
// (mesh bodies) are integrated exactly from their triangles and loops, once per B-rep.
import { regionMoments } from './curved-arrangement.js';
import { buildIntegralSIInertia, unsupportedSIInertia, type NativeSIInertiaResult } from './mass-si.js';
import { transformBrep } from './brep-transform.js';
import { planar, tessellateBrep } from './brep-tessellate.js';
import { brepQuadratureIntegrals } from './brep-mass-quadrature.js';
import { curveD1Evaluator } from '../core/derivatives.js';
import { curveDomain, surfaceDomain, surfaceEvaluatorInto } from '../core/math.js';
import { gauss } from '../core/quadrature.js';
import { sphericalBoxAreaOf } from './spherical-box-area.js';
import { sphericalTrimAreas } from './spherical-trim-area.js';
import { facetIntegrals } from '../mesh/facet-patch.js';
import type { Brep } from './brep-core.js';
import type { PrismaticSolid } from './prismatic-solid.js';
import type { Point } from '../types.js';
import { isFrom, kernelRefusal, type KernelError } from '../core/barocss-error.js';

/**
 * A body's mass properties in MMGS (R7.3b, api-conventions §2): `volume` mm³, `mass` g, `centroid` mm, `inertia` g·mm²
 * about the centroid, products of inertia stored as −∫xy dm. A density is in g/cm³.
 */
export interface MassProperties {
  readonly volume: number; readonly mass: number; readonly centroid: Point;
  readonly inertia: readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
  /** `quadrature`: Gauss quadrature exact across and to rounding along smooth (rational) edges. */
  readonly method: 'closed-form' | 'planar-exact' | 'tessellated' | 'quadrature';
  /**
   * `tessellated` only (a curved body the quadrature could not integrate): an estimate of the volume's error, mm³ — the
   * change from a mesh of half the segments, which the chord error's square makes some three times the error itself.
   */
  readonly volumeBound?: number;
  /** First-class SI inertia tensor (kg·m²) and provenance when computed directly from volume integrals. */
  readonly siInertia?: NativeSIInertiaResult;
}
/** This module's refusal (R7.3a batch 2: the SolidMassError class folded, D279): a BarocssError, `details.source` 'solid-mass'. */
export const solidMassError = (detail: string) => kernelRefusal('solid-mass', 'SOLID_MASS', 'Mass properties: ' + detail) as KernelError & { readonly code: 'SOLID_MASS' };
/** Whether something thrown is this module's refusal. */
export const isSolidMassError = (e: unknown): e is KernelError & { readonly code: 'SOLID_MASS' } => isFrom<'SOLID_MASS'>(e, 'solid-mass');

/** From volume integrals [V, ∫x, ∫y, ∫z, ∫x², ∫y², ∫z², ∫xy, ∫xz, ∫yz] in mm-powers. */
export function solidMassFromIntegrals(I: readonly number[], density: number, method: MassProperties['method']): MassProperties {
  if (!(typeof density === 'number' && Number.isFinite(density) && density > 0)) throw solidMassError('a positive finite density is required');
  const [V, X, Y, Z, XX, YY, ZZ, XY, XZ, YZ] = I;
  if (!(V > 0)) throw solidMassError('the solid has no positive volume');
  const c: Point = [X / V, Y / V, Z / V], k = density * 1e-3;
  const xx = XX - V * c[0] * c[0], yy = YY - V * c[1] * c[1], zz = ZZ - V * c[2] * c[2];
  const xy = XY - V * c[0] * c[1], xz = XZ - V * c[0] * c[2], yz = YZ - V * c[1] * c[2];
  // (g/cm³ is 1e-3 g/mm³: the mass in g, the inertia in g·mm².)
  return {
    volume: V, mass: density * V * 1e-3, centroid: c, method,
    inertia: [[k * (yy + zz), -k * xy, -k * xz], [-k * xy, k * (xx + zz), -k * yz], [-k * xz, -k * yz, k * (xx + yy)]],
    siInertia: buildIntegralSIInertia(density, [xx, yy, zz, xy, xz, yz]),
  };
}

export function prismaticMassProperties(solid: PrismaticSolid, density: number): MassProperties {
  const I = Array(10).fill(0) as number[];
  for (const s of solid.slabs) {
    const h = s.z1 - s.z0;
    const h2 = h * (s.z0 / 2 + s.z1 / 2), h3 = h * (s.z0 * s.z0 + s.z0 * s.z1 + s.z1 * s.z1) / 3;
    for (const r of s.regions) {
      const [A, Sx, Sy, Sxx, Syy, Sxy] = regionMoments(r);
      I[0] += A * h; I[1] += Sx * h; I[2] += Sy * h; I[3] += A * h2; I[4] += Sxx * h; I[5] += Syy * h; I[6] += A * h3; I[7] += Sxy * h; I[8] += Sx * h2; I[9] += Sy * h2;
    }
  }
  return solidMassFromIntegrals(I, density, 'closed-form');
}

/**
 * The integrals over the exact surfaces (ten volume integrals and the area), extrapolated from q and 2q a
 * quarter when any face was integrated over its tessellation; null when a face cannot be integrated so.
 */
/**
 * The quadrature's integrals, kept per B-rep and step (PERF3 C16): mass properties and surface area read the same
 * run — a STEP export's validation properties ask for both — and a B-rep is a value. Read only by the callers.
 */
interface LocalQuadrature {
  readonly integrals: number[];
  readonly origin: Point | null;
}
const quadratures = new WeakMap<Brep, Map<number, LocalQuadrature | null>>();
const sphericalQuadratures = new WeakMap<Brep, Map<number, LocalQuadrature | null>>();
/** One common 3D origin, only where all translated subtractions are exact and keep the native range. */
function quadratureOrigin(brep: Brep): Point | null {
  const lo: Point = [Infinity, Infinity, Infinity], hi: Point = [-Infinity, -Infinity, -Infinity], origin: Point = [0, 0, 0];
  for (const f of brep.faces) {
    if (f.surface.kind === 'facets') return null;
    for (const row of f.surface.controlPoints) for (const p of row) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
  }
  for (const e of brep.edges) for (const p of e.curve.controlPoints) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
  for (const v of brep.vertices) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], v.point[k]); hi[k] = Math.max(hi[k], v.point[k]); }
  for (let k = 0; k < 3; k++) {
    // Sterbenz: same-sign poles and this midpoint have magnitude ratios at most two. Wide axes stay unchanged.
    if (lo[k] > 0 && hi[k] <= 2 * lo[k] || hi[k] < 0 && -lo[k] <= -2 * hi[k]) origin[k] = (lo[k] + hi[k]) / 2;
  }
  return origin[0] === 0 && origin[1] === 0 && origin[2] === 0 ? null : origin;
}
function quadrature(brep: Brep, q: number, sphericalAreas?: ReadonlyMap<string, number>): LocalQuadrature | null {
  // The spherical boundary correction changes the area integral. Cache each area mode separately.
  const cache = sphericalAreas?.size ? sphericalQuadratures : quadratures;
  let byQ = cache.get(brep);
  if (!byQ) { byQ = new Map(); cache.set(brep, byQ); }
  if (byQ.has(q)) return byQ.get(q)!;
  const out = quadratureOf(brep, q, sphericalAreas);
  byQ.set(q, out);
  return out;
}
function quadratureOf(brep: Brep, q: number, sphericalAreas?: ReadonlyMap<string, number>): LocalQuadrature | null {
  try {
    // Miss only: the original identity owns the cache. UV pcurves, knots, weights and tolerances are unchanged.
    const origin = quadratureOrigin(brep), local = origin ? transformBrep(brep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [-origin[0], -origin[1], -origin[2]] }) : brep;
    // (Integrated without the tessellation, the result does not depend on q: no second pass.)
    const coarse = brepQuadratureIntegrals(local, q, sphericalAreas);
    const fine = coarse?.meshed ? brepQuadratureIntegrals(local, 2 * q, sphericalAreas) : coarse;
    if (!coarse || !fine) return null;
    if (!coarse.meshed) return { integrals: coarse.integrals, origin };
    // Richardson per kind of meshed face: those with a pole err with the square of the step, the others (their
    // trims' strips integrated) with its cube; the faces integrated exactly are the same on both.
    const s0 = coarse.squared!, s1 = fine.squared!, c0 = coarse.cubed!, c1 = fine.cubed!;
    return { integrals: fine.integrals.map((x, k) => x - s1[k] - c1[k] + (4 * s1[k] - s0[k]) / 3 + (8 * c1[k] - c0[k]) / 7), origin };
  } catch { return null; }
}

/**
 * The surface area of a B-rep (mm²): over its exact surfaces as mass properties are (planar faces by Green's
 * theorem along their edges, whole B-spline patches by tensor Gauss, others over their parameter domains),
 * else the area of its fine tessellation.
 */
function assertValidBrepForMass(brep: Brep, fnName: string): void {
  if (
    !brep
    || typeof brep !== 'object'
    || !Array.isArray(brep.faces)
    || !Array.isArray(brep.edges)
    || !Array.isArray(brep.loops)
    || !Array.isArray(brep.coedges)
    || !Array.isArray(brep.vertices)
  ) {
    throw solidMassError(`${fnName}: expected a valid B-rep object`);
  }
}

export function brepSurfaceArea(brep: Brep, options: { readonly segmentsPerQuarter?: number; readonly quadratureSegments?: number } = {}): number {
  assertValidBrepForMass(brep, 'brepSurfaceArea');
  assertBoundaryBindings(brep);
  const defaults = options.quadratureSegments === undefined && options.segmentsPerQuarter === undefined;
  if (defaults) {
    const area = sphericalBoxAreaOf(brep);
    if (area !== undefined) return area;
  }
  const poly = polyhedralIntegrals(brep);
  if (poly) return poly[10];
  const q = options.quadratureSegments ?? 8;
  const sphericalAreas = defaults ? sphericalTrimAreas(brep) : undefined;
  const Q = sphericalAreas?.size ? quadrature(brep, q, sphericalAreas) : q > 0 ? quadrature(brep, q) : null;
  if (Q && Q.integrals[10] > 0) return Q.integrals[10];
  const curved = brep.faces.some(f => f.surface.kind === 'surface' && !planar(f.surface));
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: curved ? options.segmentsPerQuarter ?? 64 : 1 }), p = mesh.positions, ix = mesh.indices;
  let area = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const a = 3 * ix[t], b = 3 * ix[t + 1], c = 3 * ix[t + 2], ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return area;
}

/**
 * Curved B-reps by quadrature over their surfaces, on meshes of `quadratureSegments` a quarter (8 by
 * default; 0: none) and twice that, extrapolated (Richardson: with the curved strips along trims integrated,
 * the error left falls with the cube of the step, beside a surface's pole with its square; faces with none
 * give the same value on both). Otherwise, or when that cannot integrate a face, tetrahedra from the
 * origin over the watertight tessellation (divergence theorem).
 */
export function brepMassProperties(brep: Brep, density: number, options: { readonly segmentsPerQuarter?: number; readonly quadratureSegments?: number; readonly allowEmpty?: boolean } = {}): MassProperties {
  assertValidBrepForMass(brep, 'brepMassProperties');
  assertBoundaryBindings(brep);
  if (options.allowEmpty && brep.faces.length === 0) {
    if (!(typeof density === 'number' && Number.isFinite(density) && density > 0)) throw solidMassError('a positive finite density is required');
    return {
      volume: 0,
      mass: 0,
      centroid: [0, 0, 0],
      inertia: [[0, 0, 0], [0, 0, 0], [0, 0, 0]],
      method: 'planar-exact',
      siInertia: buildIntegralSIInertia(density, [0, 0, 0, 0, 0, 0]),
    };
  }
  const poly = polyhedralIntegrals(brep);
  if (poly && poly[0] > 0) {
    const local = polyhedralFrames.get(poly);
    if (!local || local.origin[0] === 0 && local.origin[1] === 0 && local.origin[2] === 0) return solidMassFromIntegrals(poly, density, 'planar-exact');
    const props = solidMassFromIntegrals(local.integrals, density, 'planar-exact');
    // The tensor is already centroidal. Restore only the centroid, without rebuilding large world raw moments.
    return { ...props, centroid: [props.centroid[0] + local.origin[0], props.centroid[1] + local.origin[1], props.centroid[2] + local.origin[2]] };
  }
  const curved = brep.faces.some(f => f.surface.kind === 'surface' && !planar(f.surface));
  const q = options.quadratureSegments ?? 8;
  if (curved && q > 0) {
    // The spherical correction leaves volume and inertia unchanged. Mass can reuse either mode.
    const Q = sphericalQuadratures.get(brep)?.get(q) ?? quadrature(brep, q);
    if (Q && Q.integrals[0] > 0) {
      const props = solidMassFromIntegrals(Q.integrals, density, 'quadrature');
      if (!Q.origin) return props;
      // Inertia is about the centroid: translate only the centroid, never reconstruct large world raw moments.
      return { ...props, centroid: [props.centroid[0] + Q.origin[0], props.centroid[1] + Q.origin[1], props.centroid[2] + Q.origin[2]] };
    }
  }
  const segments = curved ? options.segmentsPerQuarter ?? 64 : 1, M = meshIntegrals(brep, segments);
  const translateCentroid = (props: MassProperties, origin: Point): MassProperties =>
    origin[0] === 0 && origin[1] === 0 && origin[2] === 0
      ? props
      : { ...props, centroid: [props.centroid[0] + origin[0], props.centroid[1] + origin[1], props.centroid[2] + origin[2]] };
  if (!curved) return translateCentroid(solidMassFromIntegrals(M.integrals, density, 'planar-exact'), M.origin);
  // (Not silently: the chord error is the mesh's, and it is stated — the volume's change from half the segments, some
  // three times its error as the error falls with the square of the step. L4 fuzz 171, D200.)
  const half = meshIntegrals(brep, Math.max(1, Math.floor(segments / 2)));
  const mass = translateCentroid(solidMassFromIntegrals(M.integrals, density, 'tessellated'), M.origin);
  return { ...mass, volumeBound: Math.abs(M.integrals[0] - half.integrals[0]) };
}
/** Volume integrals over a B-rep's watertight tessellation, anchored at the first vertex to avoid far-from-origin cancellation. */
function meshIntegrals(brep: Brep, segmentsPerQuarter: number): { integrals: number[]; origin: Point } {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter }), p = mesh.positions, ix = mesh.indices;
  const I = Array(10).fill(0) as number[];
  const ox = p.length >= 3 ? p[0] : 0, oy = p.length >= 3 ? p[1] : 0, oz = p.length >= 3 ? p[2] : 0;
  for (let t = 0; t < ix.length; t += 3) {
    const i0 = ix[t] * 3, i1 = ix[t + 1] * 3, i2 = ix[t + 2] * 3;
    const ax = p[i0] - ox, ay = p[i0 + 1] - oy, az = p[i0 + 2] - oz;
    const bx = p[i1] - ox, by = p[i1 + 1] - oy, bz = p[i1 + 2] - oz;
    const cx = p[i2] - ox, cy = p[i2 + 1] - oy, cz = p[i2 + 2] - oz;
    const D = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    const sx = ax + bx + cx, sy = ay + by + cy, sz = az + bz + cz;
    const d120 = D / 120;
    I[0] += D / 6; I[1] += D / 24 * sx; I[2] += D / 24 * sy; I[3] += D / 24 * sz;
    I[4] += d120 * (ax * ax + bx * bx + cx * cx + sx * sx);
    I[5] += d120 * (ay * ay + by * by + cy * cy + sy * sy);
    I[6] += d120 * (az * az + bz * bz + cz * cz + sz * sz);
    I[7] += d120 * (ax * ay + bx * by + cx * cy + sx * sy);
    I[8] += d120 * (ax * az + bx * bz + cx * cz + sx * sz);
    I[9] += d120 * (ay * az + by * bz + cy * cz + sy * sz);
  }
  return { integrals: I, origin: [ox, oy, oz] };
}

/**
 * Mass properties of a body made of pieces that meet only in faces, each given in its own frame and
 * placed by a rotation (its columns: the frame's axes in world) and an offset (mm): masses add, centroids
 * average, each inertia turns with its piece (R I Rᵀ) and moves to the common centroid (parallel axes).
 */
export function combineMassProperties(parts: readonly { readonly props: MassProperties; readonly axes: readonly [Point, Point, Point]; readonly offset: Point }[]): MassProperties {
  if (!parts.length) throw solidMassError('no pieces to combine');
  const world = parts.map(({ props, axes, offset }) => {
    const R = [0, 1, 2].map(i => [axes[0][i], axes[1][i], axes[2][i]]), c = props.centroid;
    const centroid = [0, 1, 2].map(i => offset[i] + R[i][0] * c[0] + R[i][1] * c[1] + R[i][2] * c[2]) as Point;
    const I = props.inertia, turned = [0, 1, 2].map(i => [0, 1, 2].map(j => { let v = 0; for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) v += R[i][p] * I[p][q] * R[j][q]; return v; }));
    return { m: props.mass, v: props.volume, centroid, I: turned };
  });
  const M = world.reduce((a, w) => a + w.m, 0), V = world.reduce((a, w) => a + w.v, 0);
  const C = [0, 1, 2].map(k => world.reduce((a, w) => a + w.m * w.centroid[k], 0) / M) as Point;
  const I = [0, 1, 2].map(i => [0, 1, 2].map(j => world.reduce((a, w) => {
    const d = [0, 1, 2].map(k => w.centroid[k] - C[k]), dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
    return a + w.I[i][j] + w.m * ((i === j ? dd : 0) - d[i] * d[j]);
  }, 0))) as [[number, number, number], [number, number, number], [number, number, number]];
  return { volume: V, mass: M, centroid: C, inertia: I, method: 'closed-form', siInertia: unsupportedSIInertia('combined') };
}

// ---- Polyhedral bodies (PERF3 B9): facet faces and planar faces bounded by straight edges, the mesh bodies ----

/** Each B-rep's polyhedral integrals (null: not polyhedral), worked out once: a B-rep is a value. */
const polyhedral = new WeakMap<Brep, readonly number[] | null>();
/** The public raw array remains in world coordinates; mass also keeps its pre-reconstruction frame privately. */
const polyhedralFrames = new WeakMap<readonly number[], { readonly integrals: readonly number[]; readonly origin: Point }>();
/**
 * The ten volume integrals and the area (eleventh) of a body whose every face is a facet patch or a planar face
 * bounded by straight edges, exactly and without a tessellation: tetrahedra from the body's centre over each
 * facet triangle and over a fan of each planar loop (a fan's signed triangles cover the loop's region, holes
 * too, so their cones add up to the face's). Null for any other body, or when a planar face's loops do not
 * turn about its outward normal as the B-rep's do.
 */
export function polyhedralIntegrals(brep: Brep): readonly number[] | null {
  if (polyhedral.has(brep)) return polyhedral.get(brep)!;
  const out = polyhedralOf(brep);
  polyhedral.set(brep, out);
  return out;
}
function polyhedralOf(brep: Brep): readonly number[] | null {
  if (!brep.faces.length) return null;
  const loops = new Map(brep.loops.map(l => [l.id, l])), coedges = new Map(brep.coedges.map(c => [c.id, c])), edges = new Map(brep.edges.map(e => [e.id, e]));
  // The centre: the middle of the vertices' and facet patches' box, for well-conditioned products.
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const v of brep.vertices) for (let k = 0; k < 3; k++) { if (v.point[k] < lo[k]) lo[k] = v.point[k]; if (v.point[k] > hi[k]) hi[k] = v.point[k]; }
  for (const f of brep.faces) if (f.surface.kind === 'facets') { const b = f.surface.bounds; for (let k = 0; k < 3; k++) { if (b[k] < lo[k]) lo[k] = b[k]; if (b[k + 3] > hi[k]) hi[k] = b[k + 3]; } }
  const o: Point = [0, 1, 2].map(k => lo[k] <= hi[k] ? (lo[k] + hi[k]) / 2 : 0) as Point, I = Array(11).fill(0) as number[], J = faceScratch;
  for (const f of brep.faces) {
    const sign = f.sense === 'forward' ? 1 : -1;
    if (f.surface.kind === 'facets') { facetIntegrals(f.surface, sign, o, I); continue; }
    const plane = planar(f.surface); if (!plane) return null;
    const nx = plane.normal[0] * sign, ny = plane.normal[1] * sign, nz = plane.normal[2] * sign;
    J.fill(0);
    let area2 = 0;
    for (const lid of f.loops) {
      const list = loops.get(lid)!.coedges;
      // The loop's corners in its order (each coedge's start), every edge straight.
      let ax = 0, ay = 0, az = 0, px = 0, py = 0, pz = 0;
      for (let i = 0; i < list.length; i++) {
        const co = coedges.get(list[i])!, c = edges.get(co.edge)!.curve;
        if (!(c.degree === 1 && c.controlPoints.length === 2)) return null;
        const s = c.controlPoints[co.sense === 'forward' ? 0 : 1], x = s[0] - o[0], y = s[1] - o[1], z = s[2] - o[2];
        if (i === 0) { ax = x; ay = y; az = z; }
        else if (i >= 2) area2 += fanTriangle(J, ax, ay, az, px, py, pz, x, y, z, nx, ny, nz);
        px = x; py = y; pz = z;
      }
    }
    // (The loops turn about the outward normal, outer one way and holes the other: their area is positive.)
    if (!(area2 > 0)) return null;
    for (let k = 0; k < 10; k++) I[k] += J[k];
    I[10] += area2 / 2;
  }
  const world = fromCentreAt(I, o);
  polyhedralFrames.set(world, { integrals: I, origin: o });
  return world;
}
const faceScratch = new Float64Array(10);
/** One fan triangle's cone from the centre (a, b, c about it) added to the ten integrals; its doubled area along n, signed. */
function fanTriangle(I: Float64Array, ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number, nx: number, ny: number, nz: number): number {
  const D = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  const sx = ax + bx + cx, sy = ay + by + cy, sz = az + bz + cz;
  I[0] += D / 6; I[1] += D / 24 * sx; I[2] += D / 24 * sy; I[3] += D / 24 * sz;
  I[4] += D / 120 * (ax * ax + bx * bx + cx * cx + sx * sx); I[5] += D / 120 * (ay * ay + by * by + cy * cy + sy * sy); I[6] += D / 120 * (az * az + bz * bz + cz * cz + sz * sz);
  I[7] += D / 120 * (ax * ay + bx * by + cx * cy + sx * sy); I[8] += D / 120 * (ax * az + bx * bz + cx * cz + sx * sz); I[9] += D / 120 * (ay * az + by * bz + cy * cz + sy * sz);
  const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
  return (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz;
}
/** Integrals about o moved to the world origin (as the quadrature's fromCentre); the area unchanged. */
function fromCentreAt(I: readonly number[], c: Point): number[] {
  const [V, X, Y, Z, XX, YY, ZZ, XY, XZ, YZ] = I, [cx, cy, cz] = c;
  return [V, X + cx * V, Y + cy * V, Z + cz * V, XX + 2 * cx * X + cx * cx * V, YY + 2 * cy * Y + cy * cy * V, ZZ + 2 * cz * Z + cz * cz * V,
    XY + cx * Y + cy * X + cx * cy * V, XZ + cx * Z + cz * X + cx * cz * V, YZ + cy * Z + cz * Y + cy * cz * V, I[10]];
}

// ---- Fast exact signed volume via analytic Stokes/divergence integrals (#3591) ------------------------

const FAST_G8 = gauss(8);
const fastVolumeCache = new WeakMap<Brep, number>();
const _fvPt = new Float64Array(3);

function distinctCurveKnots(knots: readonly number[], t0: number, t1: number): number[] {
  const out = [t0];
  let prev = t0;
  for (let i = 0; i < knots.length; i++) {
    const k = knots[i];
    if (k > prev && k < t1) { out.push(k); prev = k; }
  }
  if (t1 > prev) out.push(t1);
  return out;
}

/**
 * Exact signed volume (mm³) computed without centroid, 3×3 inertia, B-rep translation cloning,
 * or dual-resolution Richardson tessellation when every face is polyhedral, faceted, planar,
 * or a verified analytic cylinder / cone / sub-hemisphere sphere (using closed-form 1D Stokes
 * boundary integrals). Falls back transparently to `brepMassProperties(brep, 1).volume` for
 * general freeform NURBS, tori, or >180° spherical patches. Results are WeakMap-cached per
 * immutable B-rep value.
 */
export function brepSignedVolumeFast(brep: Brep): number {
  const cached = fastVolumeCache.get(brep);
  if (cached !== undefined) return cached;
  const vol = computeFastSignedVolume(brep);
  if (vol !== null && Number.isFinite(vol) && vol > 0) {
    fastVolumeCache.set(brep, vol);
    return vol;
  }
  const fallback = brepMassProperties(brep, 1).volume;
  if (Number.isFinite(fallback)) fastVolumeCache.set(brep, fallback);
  return fallback;
}

function computeFastSignedVolume(brep: Brep): number | null {
  if (!brep.faces.length) return null;
  const poly = polyhedralIntegrals(brep);
  if (poly && poly[0] > 0) return poly[0];
  // If full quadrature was already computed and cached for this B-rep, reuse it in O(1).
  const cachedQ = sphericalQuadratures.get(brep)?.get(8) ?? quadratures.get(brep)?.get(8);
  if (cachedQ && cachedQ.integrals[0] > 0) return cachedQ.integrals[0];

  // Center at vertex/facet box midpoint for well-conditioned divergence cancellation.
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < brep.vertices.length; i++) {
    const p = brep.vertices[i].point;
    if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
    if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
  }
  for (let i = 0; i < brep.faces.length; i++) {
    const s = brep.faces[i].surface;
    if (s.kind === 'facets') {
      const b = s.bounds;
      if (b[0] < minX) minX = b[0]; if (b[3] > maxX) maxX = b[3];
      if (b[1] < minY) minY = b[1]; if (b[4] > maxY) maxY = b[4];
      if (b[2] < minZ) minZ = b[2]; if (b[5] > maxZ) maxZ = b[5];
    }
  }
  if (!(minX <= maxX)) return null;
  const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;

  const loops = new Map<string, Brep['loops'][number]>();
  for (let i = 0; i < brep.loops.length; i++) loops.set(brep.loops[i].id, brep.loops[i]);
  const coedges = new Map<string, Brep['coedges'][number]>();
  for (let i = 0; i < brep.coedges.length; i++) coedges.set(brep.coedges[i].id, brep.coedges[i]);
  const edges = new Map<string, Brep['edges'][number]>();
  for (let i = 0; i < brep.edges.length; i++) edges.set(brep.edges[i].id, brep.edges[i]);

  const g8x = FAST_G8.x, g8w = FAST_G8.w;
  const d1Cache = new Map<string, ReturnType<typeof curveD1Evaluator>>();
  const getD1 = (edgeId: string, curve: Brep['edges'][number]['curve']) => {
    let fn = d1Cache.get(edgeId);
    if (!fn) { fn = curveD1Evaluator(curve); d1Cache.set(edgeId, fn); }
    return fn;
  };

  let totalV = 0;
  for (let fi = 0; fi < brep.faces.length; fi++) {
    const face = brep.faces[fi];
    const sign = face.sense === 'forward' ? 1 : -1;

    if (face.surface.kind === 'facets') {
      const P = face.surface.positions, X = face.surface.indices;
      let fv = 0;
      for (let t = 0; t < X.length; t += 3) {
        const i0 = X[t] * 3, i1 = X[t + 1] * 3, i2 = X[t + 2] * 3;
        const ax = P[i0] - cx, ay = P[i0 + 1] - cy, az = P[i0 + 2] - cz;
        const bx = P[i1] - cx, by = P[i1 + 1] - cy, bz = P[i1 + 2] - cz;
        const dx = P[i2] - cx, dy = P[i2 + 1] - cy, dz = P[i2 + 2] - cz;
        fv += ax * (by * dz - bz * dy) - ay * (bx * dz - bz * dx) + az * (bx * dy - by * dx);
      }
      totalV += sign * fv / 6;
      continue;
    }

    const S = face.surface;
    const plane = planar(S);
    if (plane) {
      const n0 = plane.normal[0] * sign, n1 = plane.normal[1] * sign, n2 = plane.normal[2] * sign;
      const ox = plane.origin[0], oy = plane.origin[1], oz = plane.origin[2];
      // Orthonormal frame (e1, e2) in the plane with e1 × e2 = n.
      const ax = Math.abs(n0) < 0.9 ? 1 : 0, ay = Math.abs(n0) < 0.9 ? 0 : 1;
      const ad = ax * n0 + ay * n1;
      let e1x = ax - n0 * ad, e1y = ay - n1 * ad, e1z = -n2 * ad;
      const e1l = Math.hypot(e1x, e1y, e1z);
      if (!(e1l > 0)) return null;
      e1x /= e1l; e1y /= e1l; e1z /= e1l;
      const e2x = n1 * e1z - n2 * e1y, e2y = n2 * e1x - n0 * e1z, e2z = n0 * e1y - n1 * e1x;
      let area2 = 0;
      for (let li = 0; li < face.loops.length; li++) {
        const loop = loops.get(face.loops[li]);
        if (!loop) return null;
        const cids = loop.coedges;
        for (let ci = 0; ci < cids.length; ci++) {
          const co = coedges.get(cids[ci]);
          if (!co) return null;
          const edge = edges.get(co.edge);
          if (!edge) return null;
          const curve = edge.curve;
          const cs = co.sense === 'forward' ? 1 : -1;
          if (curve.degree === 1 && curve.controlPoints.length === 2) {
            const p0 = curve.controlPoints[cs === 1 ? 0 : 1];
            const p1 = curve.controlPoints[cs === 1 ? 1 : 0];
            const d0x = p0[0] - ox, d0y = p0[1] - oy, d0z = p0[2] - oz;
            const d1x = p1[0] - ox, d1y = p1[1] - oy, d1z = p1[2] - oz;
            const s0 = d0x * e1x + d0y * e1y + d0z * e1z, t0 = d0x * e2x + d0y * e2y + d0z * e2z;
            const s1 = d1x * e1x + d1y * e1y + d1z * e1z, t1 = d1x * e2x + d1y * e2y + d1z * e2z;
            area2 += s0 * t1 - t0 * s1;
          } else {
            const [t0, t1] = curveDomain(curve);
            const knots = distinctCurveKnots(curve.knots, t0, t1);
            const d1 = getD1(edge.id, curve);
            for (let k = 0; k + 1 < knots.length; k++) {
              const a = knots[k], b = knots[k + 1], span = b - a;
              for (let g = 0; g < g8x.length; g++) {
                const { point: p, derivative: dp } = d1(a + span * g8x[g]);
                const dx = p[0] - ox, dy = p[1] - oy, dz = p[2] - oz;
                const s = dx * e1x + dy * e1y + dz * e1z, t = dx * e2x + dy * e2y + dz * e2z;
                const ds = dp[0] * e1x + dp[1] * e1y + dp[2] * e1z, dt = dp[0] * e2x + dp[1] * e2y + dp[2] * e2z;
                area2 += (s * dt - t * ds) * span * g8w[g] * cs;
              }
            }
          }
        }
      }
      if (!(area2 > 0)) return null;
      totalV += ((ox - cx) * n0 + (oy - cy) * n1 + (oz - cz) * n2) * (area2 / 6);
      continue;
    }

    const analytic = face.analytic;
    if (!analytic) return null;

    if (analytic.kind === 'cylinder') {
      const R = analytic.radius;
      if (!(R > 0)) return null;
      const al = Math.hypot(analytic.axis[0], analytic.axis[1], analytic.axis[2]);
      if (!(al > 0)) return null;
      const ax = analytic.axis[0] / al, ay = analytic.axis[1] / al, az = analytic.axis[2] / al;
      const ox = analytic.origin[0], oy = analytic.origin[1], oz = analytic.origin[2];
      // Verify the midpoint of the NURBS carrier lies on the declared cylinder within 1e-3*max(1,R).
      const dom = surfaceDomain(S);
      const evInto = surfaceEvaluatorInto(S);
      evInto(0.5 * (dom.u[0] + dom.u[1]), 0.5 * (dom.v[0] + dom.v[1]), _fvPt);
      const mx = _fvPt[0] - ox, my = _fvPt[1] - oy, mz = _fvPt[2] - oz;
      const ma = mx * ax + my * ay + mz * az;
      const mRad = Math.hypot(mx - ma * ax, my - ma * ay, mz - ma * az);
      if (Math.abs(mRad - R) > 1e-3 * Math.max(1, R)) return null;

      const dcx = ox - cx, dcy = oy - cy, dcz = oz - cz;
      let faceInt = 0;
      for (let li = 0; li < face.loops.length; li++) {
        const loop = loops.get(face.loops[li]);
        if (!loop) return null;
        const cids = loop.coedges;
        for (let ci = 0; ci < cids.length; ci++) {
          const co = coedges.get(cids[ci]);
          if (!co) return null;
          const edge = edges.get(co.edge);
          if (!edge) return null;
          const curve = edge.curve;
          const cs = co.sense === 'forward' ? 1 : -1;
          // Straight rulings parallel to axis have θ' = 0 identically (zero contribution).
          if (curve.degree === 1 && curve.controlPoints.length === 2) {
            const p0 = curve.controlPoints[0], p1 = curve.controlPoints[1];
            const ex = p1[0] - p0[0], ey = p1[1] - p0[1], ez = p1[2] - p0[2];
            const crx = ey * az - ez * ay, cry = ez * ax - ex * az, crz = ex * ay - ey * ax;
            if (crx * crx + cry * cry + crz * crz <= 1e-20 * (ex * ex + ey * ey + ez * ez + 1e-30)) continue;
          }
          const [t0, t1] = curveDomain(curve);
          const knots = distinctCurveKnots(curve.knots, t0, t1);
          const d1 = getD1(edge.id, curve);
          for (let k = 0; k + 1 < knots.length; k++) {
            const a = knots[k], b = knots[k + 1], span = b - a;
            for (let g = 0; g < g8x.length; g++) {
              const { point: p, derivative: dp } = d1(a + span * g8x[g]);
              const px = p[0] - ox, py = p[1] - oy, pz = p[2] - oz;
              const zO = px * ax + py * ay + pz * az;
              const rpx = px - zO * ax, rpy = py - zO * ay, rpz = pz - zO * az;
              const rad = Math.hypot(rpx, rpy, rpz);
              if (!(rad > 1e-12 * R)) return null;
              const invRad = 1 / rad;
              const rx = rpx * invRad, ry = rpy * invRad, rz = rpz * invRad;
              // θ̂ = a × r̂, R dθ = (R / rad) (θ̂ · dp)
              const tx = ay * rz - az * ry, ty = az * rx - ax * rz, tz = ax * ry - ay * rx;
              const z = (p[0] - cx) * ax + (p[1] - cy) * ay + (p[2] - cz) * az;
              const radialTerm = R + dcx * rx + dcy * ry + dcz * rz;
              const thetaDotDp = (tx * dp[0] + ty * dp[1] + tz * dp[2]) * (R * invRad);
              faceInt -= z * radialTerm * thetaDotDp * span * g8w[g] * cs;
            }
          }
        }
      }
      totalV += faceInt / 3;
      continue;
    }

    if (analytic.kind === 'cone') {
      const tanA = Math.tan(analytic.halfAngle);
      if (!(tanA > 1e-9 && Number.isFinite(tanA))) return null;
      const al = Math.hypot(analytic.axis[0], analytic.axis[1], analytic.axis[2]);
      if (!(al > 0)) return null;
      const ax = analytic.axis[0] / al, ay = analytic.axis[1] / al, az = analytic.axis[2] / al;
      const apexShift = analytic.radius / tanA;
      const apexX = analytic.origin[0] - apexShift * ax;
      const apexY = analytic.origin[1] - apexShift * ay;
      const apexZ = analytic.origin[2] - apexShift * az;
      // Verify surface midpoint lies on the declared cone.
      const dom = surfaceDomain(S);
      const evInto = surfaceEvaluatorInto(S);
      evInto(0.5 * (dom.u[0] + dom.u[1]), 0.5 * (dom.v[0] + dom.v[1]), _fvPt);
      const mx = _fvPt[0] - apexX, my = _fvPt[1] - apexY, mz = _fvPt[2] - apexZ;
      const ma = mx * ax + my * ay + mz * az;
      const mRad = Math.hypot(mx - ma * ax, my - ma * ay, mz - ma * az);
      if (Math.abs(mRad - Math.abs(ma) * tanA) > 1e-3 * Math.max(1, mRad, analytic.radius)) return null;

      let sx = 0, sy = 0, sz = 0;
      for (let li = 0; li < face.loops.length; li++) {
        const loop = loops.get(face.loops[li]);
        if (!loop) return null;
        const cids = loop.coedges;
        for (let ci = 0; ci < cids.length; ci++) {
          const co = coedges.get(cids[ci]);
          if (!co) return null;
          const edge = edges.get(co.edge);
          if (!edge) return null;
          const curve = edge.curve;
          const cs = co.sense === 'forward' ? 1 : -1;
          const [t0, t1] = curveDomain(curve);
          const knots = distinctCurveKnots(curve.knots, t0, t1);
          const d1 = getD1(edge.id, curve);
          for (let k = 0; k + 1 < knots.length; k++) {
            const a = knots[k], b = knots[k + 1], span = b - a;
            for (let g = 0; g < g8x.length; g++) {
              const { point: p, derivative: dp } = d1(a + span * g8x[g]);
              const rx = p[0] - apexX, ry = p[1] - apexY, rz = p[2] - apexZ;
              const w = span * g8w[g] * cs;
              sx += (ry * dp[2] - rz * dp[1]) * w;
              sy += (rz * dp[0] - rx * dp[2]) * w;
              sz += (rx * dp[1] - ry * dp[0]) * w;
            }
          }
        }
      }
      totalV += ((apexX - cx) * sx + (apexY - cy) * sy + (apexZ - cz) * sz) / 6;
      continue;
    }

    if (analytic.kind === 'sphere') {
      const R = analytic.radius;
      if (!(R > 0)) return null;
      const ox = analytic.center[0], oy = analytic.center[1], oz = analytic.center[2];
      const invR = 1 / R;
      // Verify 3×3 surface samples lie on the sphere and collect average outward direction ez
      // so the singular south pole -ez lies strictly outside the face.
      const dom = surfaceDomain(S);
      const evInto = surfaceEvaluatorInto(S);
      let ezX = 0, ezY = 0, ezZ = 0;
      const samplesU: number[] = [];
      for (let iu = 0; iu <= 2; iu++) {
        const u = dom.u[0] + (dom.u[1] - dom.u[0]) * (0.1 + 0.4 * iu);
        for (let iv = 0; iv <= 2; iv++) {
          const v = dom.v[0] + (dom.v[1] - dom.v[0]) * (0.1 + 0.4 * iv);
          evInto(u, v, _fvPt);
          const dx = _fvPt[0] - ox, dy = _fvPt[1] - oy, dz = _fvPt[2] - oz;
          const rad = Math.hypot(dx, dy, dz);
          if (Math.abs(rad - R) > 1e-3 * Math.max(1, R)) return null;
          const ux = dx / rad, uy = dy / rad, uz = dz / rad;
          ezX += ux; ezY += uy; ezZ += uz;
          samplesU.push(ux, uy, uz);
        }
      }
      const ezLen = Math.hypot(ezX, ezY, ezZ);
      if (!(ezLen > 0.5)) return null;
      ezX /= ezLen; ezY /= ezLen; ezZ /= ezLen;
      for (let i = 0; i < samplesU.length; i += 3) {
        if (samplesU[i] * ezX + samplesU[i + 1] * ezY + samplesU[i + 2] * ezZ < -0.25) return null;
      }
      // Integrate solid angle Ω = ∮ ((ez × û)·dû) / (1 + ez·û) and vector area S = ½∮ (p - C)×dp.
      let omega = 0, sx = 0, sy = 0, sz = 0;
      for (let li = 0; li < face.loops.length; li++) {
        const loop = loops.get(face.loops[li]);
        if (!loop) return null;
        const cids = loop.coedges;
        for (let ci = 0; ci < cids.length; ci++) {
          const co = coedges.get(cids[ci]);
          if (!co) return null;
          const edge = edges.get(co.edge);
          if (!edge) return null;
          const curve = edge.curve;
          const cs = co.sense === 'forward' ? 1 : -1;
          const [t0, t1] = curveDomain(curve);
          const knots = distinctCurveKnots(curve.knots, t0, t1);
          const d1 = getD1(edge.id, curve);
          for (let k = 0; k + 1 < knots.length; k++) {
            const a = knots[k], b = knots[k + 1], span = b - a;
            for (let g = 0; g < g8x.length; g++) {
              const { point: p, derivative: dp } = d1(a + span * g8x[g]);
              const rx = p[0] - ox, ry = p[1] - oy, rz = p[2] - oz;
              const ux = rx * invR, uy = ry * invR, uz = rz * invR;
              const denom = 1 + ux * ezX + uy * ezY + uz * ezZ;
              if (!(denom > 0.25)) return null;
              const w = span * g8w[g] * cs;
              // ez × û
              const ex = ezY * uz - ezZ * uy, ey = ezZ * ux - ezX * uz, ez = ezX * uy - ezY * ux;
              omega += ((ex * dp[0] + ey * dp[1] + ez * dp[2]) * invR / denom) * w;
              sx += (ry * dp[2] - rz * dp[1]) * w;
              sy += (rz * dp[0] - rx * dp[2]) * w;
              sz += (rx * dp[1] - ry * dp[0]) * w;
            }
          }
        }
      }
      totalV += (R * R * R * omega + 0.5 * ((ox - cx) * sx + (oy - cy) * sy + (oz - cz) * sz)) / 3;
      continue;
    }

    // Torus or general NURBS face: fall back cleanly to exact quadrature.
    return null;
  }
  return totalV;
}
