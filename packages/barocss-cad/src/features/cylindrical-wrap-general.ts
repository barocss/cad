import { lineCurve, type Brep, type BrepCoedge, type BrepEdge, type BrepFace, type BrepLoop, type BrepVertex, isSingleClosedSolid, isNurbsFace, isForward, checkBrepStrict, brepUse } from '../brep/brep-core.js';
import { booleanAnalytic } from '../brep/analytic-boolean.js';
import { transformBrep } from '../brep/brep-transform.js';
import { unsupportedSIInertia } from '../brep/mass-si.js';
import { brepMassProperties, solidMassFromIntegrals, type MassProperties } from '../brep/solid-mass.js';
import { evaluateSurface, surfaceDomain, validateCurve, validateSurface, makeCurve, makeSurface } from '../core/math.js';
import { extrudeProfileWithHoles } from '../brep/brep-sweep.js';
import { CadNumericPolicy } from '../numeric-policy.js';
import { splitSurfaceAtParameterGeometry } from '../nurbs/surfaces/surface-parameter-split.js';
import type { Curve, Point, Surface } from '../types.js';
import { composeCylindricalWrapCurve, isCylindricalWrapCurveError } from './cylindrical-wrap-curve.js';
import type { CylindricalWrapReport } from './cylindrical-wrap-feature.js';
import type { FormalPadRectangle } from './cylindrical-wrap-formal-mass.js';
import { freezeDeep, appendToMapArray } from '../core/kernel-ssot-utils.js';
import { same as sameData } from '../core/structural-equality.js';
import { SectionRationalContext } from '../section-rational-internal.js';
import { brepFromPrismatic, prismaticFromProfile, type PrismaticSolid } from './prismatic-solid.js';
import { castRayAgainstBrep } from './termination-helpers.js';
import { len, sub, dot, cross, div3 } from '../core/vec3.js';

type GeneralWrapErrorCode = 'INPUT' | 'CAPABILITY' | 'GEOMETRY';
type Fail = (code: GeneralWrapErrorCode, detail: string) => never;
interface GeneralWrapSourcePart {
  readonly solid: { readonly kind: 'upright'; readonly solid: PrismaticSolid } | { readonly kind: 'brep'; readonly brep: Brep };
  readonly brep?: Brep;
}
export interface GeneralWrapResultPart {
  readonly solid: { readonly kind: 'brep'; readonly brep: Brep };
  readonly brep: Brep;
  readonly mass: (density: number) => MassProperties;
  readonly cylindricalWrap: CylindricalWrapReport;
  readonly formalCarrier?: { readonly quarter: Surface; readonly radius: number; readonly z: readonly [number, number] };
}
type UV = readonly [number, number];
type MutableCoedge = { -readonly [K in keyof BrepCoedge]: BrepCoedge[K] };
interface Use { readonly edge: string; readonly sense: 'forward' | 'reversed'; readonly pcurve: Curve }
interface GeneralCylinderSource {
  readonly brep: Brep;
  readonly prismatic: PrismaticSolid;
  readonly face: BrepFace;
  readonly quarter: Surface;
  readonly center: readonly [number, number];
  readonly radius: number;
  readonly z: readonly [number, number];
}

function finite(value: unknown, fail: Fail): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > CadNumericPolicy.coordinateAbs) {
    fail('INPUT', 'cylindrical wrap: source coordinates must stay within the native CAD range');
  }
  return value;
}

/**
 * Check whether `source` is a canonical upright native cylinder whose two half-arcs match the
 * original `[0, pi]` / `[pi, 2pi]` producer parameters AND whose selected `face` is the `+Y`
 * outward half-cylinder carrier. Non-canonical upright cylinders (e.g. CW/rotated/shifted seam)
 * and the `-Y` half (`side0#1`) route cleanly through `buildArbitraryAxisCylindricalWrap`.
 */
export function isCanonicalPositiveYUprightTarget(source: GeneralWrapSourcePart, face: string): boolean {
  if (!isUprightSingleCylinderSource(source)) return false;
  const solid = (source.solid as { readonly kind: 'upright'; readonly solid: PrismaticSolid }).solid;
  const outer = solid.slabs[0].regions[0].outer;
  const [a, b] = outer;
  if (a.kind !== 'arc' || b.kind !== 'arc') return false;
  const cx = a.c[0], cy = a.c[1], r = a.r;
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(r) || !(r >= 0.01)
    || b.c[0] !== cx || b.c[1] !== cy || b.r !== r) return false;
  const expected = prismaticFromProfile({ outer: [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }], height: 1 }).slabs[0].regions[0].outer;
  const matched = [false, false];
  for (const item of outer) {
    if (item.kind !== 'arc') return false;
    let found = -1;
    for (let i = 0; i < expected.length; i++) {
      const orig = expected[i];
      if (!matched[i] && orig.kind === 'arc' && item.t0 === orig.t0 && item.sweep === orig.sweep) { found = i; break; }
    }
    if (found < 0) return false;
    matched[found] = true;
  }
  if (!matched[0] || !matched[1]) return false;
  const brep = source.brep;
  if (!brep) return false;
  const xTol = 1e-12 * Math.max(1, Math.abs(cx) + r);
  const yTol = 1e-12 * Math.max(1, Math.abs(cy) + r);
  const target = brep.faces.find(f => f.name === face);
  if (!target || !isNurbsFace(target) || !isForward(target)) return false;
  const s = target.surface;
  if (s.degreeU !== 2 || s.degreeV !== 1 || s.controlPoints.length !== 5) return false;
  const p = s.controlPoints;
  return Math.abs(p[0][0][0] - (cx + r)) <= xTol && Math.abs(p[0][0][1] - cy) <= yTol && p[1][0][1] > cy;
}

/** Check whether a Part is an origin-centered cylinder with height === radius (uses the exact factor-2 proof path). */
export function isOriginFactorTwoCandidate(source: GeneralWrapSourcePart, height: number): boolean {
  if (source.solid.kind !== 'upright') return false;
  const solid = source.solid.solid;
  if (solid.kind !== 'prismatic-solid' || solid.slabs.length !== 1) return false;
  const regions = solid.slabs[0].regions;
  if (regions.length !== 1 || regions[0].holes.length !== 0 || regions[0].outer.length !== 2) return false;
  const [a, b] = regions[0].outer;
  return a.kind === 'arc' && b.kind === 'arc'
    && a.c[0] === 0 && a.c[1] === 0 && b.c[0] === 0 && b.c[1] === 0
    && a.r === b.r && a.r === height;
}

function extractGeneralSource(source: GeneralWrapSourcePart, id: string, fail: Fail): GeneralCylinderSource {
  if (source.solid.kind !== 'upright') fail('CAPABILITY', 'cylindrical wrap: only an unchanged native upright source is supported');
  const solid = structuredClone(source.solid.solid);
  if (solid.kind !== 'prismatic-solid' || solid.slabs.length !== 1) fail('CAPABILITY', 'cylindrical wrap: one upright cylindrical slab is required');
  const slab = solid.slabs[0];
  const z0 = finite(slab.z0, fail), z1 = finite(slab.z1, fail);
  if (!(z1 > z0)) fail('CAPABILITY', 'cylindrical wrap: one positive source Z slab is required');
  if (slab.regions.length !== 1) fail('CAPABILITY', 'cylindrical wrap: one complete circular section is required');
  const region = slab.regions[0];
  if (region.holes.length !== 0 || region.outer.length !== 2) fail('CAPABILITY', 'cylindrical wrap: only an uncut native circular cylinder is supported');
  let cx: number | null = null, cy: number | null = null, radius: number | null = null;
  let expected: typeof region.outer | null = null;
  const matched = [false, false];
  for (const item of region.outer) {
    if (item.kind !== 'arc') fail('CAPABILITY', 'cylindrical wrap: only the original two circular half-arcs are supported');
    const x = finite(item.c[0], fail), y = finite(item.c[1], fail), r = finite(item.r, fail);
    if (!(r >= 0.01) || (radius !== null && r !== radius)) fail('CAPABILITY', 'cylindrical wrap: one native radius in 0.01..10000 is required');
    if (cx !== null && (x !== cx || y !== cy)) fail('CAPABILITY', 'cylindrical wrap: both source half-arcs must share one center');
    cx = x; cy = y; radius = r;
    if (!expected) {
      expected = prismaticFromProfile({ outer: [{ kind: 'arc', start: [x + r, y], center: [x, y], direction: 'ccw' }], height: 1 }).slabs[0].regions[0].outer;
    }
    let found = -1;
    for (let i = 0; i < expected.length; i++) {
      const original = expected[i];
      if (!matched[i] && original.kind === 'arc' && item.t0 === original.t0 && item.sweep === original.sweep) { found = i; break; }
    }
    if (found < 0) fail('CAPABILITY', 'cylindrical wrap: the original native half-turn parameters are required exactly once');
    matched[found] = true;
  }
  if (!matched[0] || !matched[1] || cx === null || cy === null || radius === null) fail('CAPABILITY', 'cylindrical wrap: a complete original circular section is required');
  const caps = solid.caps;
  if (!caps || caps.length !== 2) fail('CAPABILITY', 'cylindrical wrap: both original caps are required');
  let lower = false, upper = false;
  for (const cap of caps) {
    if (!sameData(cap.regions, slab.regions)) fail('GEOMETRY', 'cylindrical wrap: cap regions must retain the original complete circular section');
    if (cap.z === z0 && !lower) lower = true;
    else if (cap.z === z1 && !upper) upper = true;
    else fail('CAPABILITY', 'cylindrical wrap: one original cap at each slab endpoint is required');
  }
  if (!lower || !upper) fail('CAPABILITY', 'cylindrical wrap: both original caps are required');

  const brep = structuredClone(source.brep!);
  if (!brep || brep.format !== 'barocss-brep' || brep.version !== 0 || brep.lengthUnit !== 'mm'
    || !brep.source || brep.source.family !== 'prismatic-solid' || typeof brep.source.id !== 'string'
    || !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(brep.source.id)) {
    fail('GEOMETRY', 'cylindrical wrap: the complete original native B-rep is required');
  }
  let comparison: Brep;
  try { comparison = brepFromPrismatic(solid, { id: brep.source.id }); }
  catch { fail('GEOMETRY', 'cylindrical wrap: the native source cannot reconstruct its original complete boundary'); }
  if (!sameData(brep, comparison)) fail('GEOMETRY', 'cylindrical wrap: the original B-rep differs from its full native source boundary');
  const checked = checkBrepStrict(brep);
  if (!checked.valid || !isSingleClosedSolid(brep) || brep.faces.length !== 4) {
    fail('GEOMETRY', 'cylindrical wrap: one strict-valid closed original cylinder is required');
  }

  let carrier: BrepFace | null = null;
  const xTol = 1e-12 * Math.max(1, Math.abs(cx) + radius);
  const yTol = 1e-12 * Math.max(1, Math.abs(cy) + radius);
  for (const f of brep.faces) {
    const surface = f.surface;
    if (surface.kind !== 'surface' || surface.degreeU !== 2 || surface.degreeV !== 1 || surface.controlPoints.length !== 5) continue;
    const p = surface.controlPoints;
    if (Math.abs(p[0][0][0] - (cx + radius)) > xTol || Math.abs(p[0][0][1] - cy) > yTol || !(p[1][0][1] > cy)) continue;
    if (carrier) fail('GEOMETRY', 'cylindrical wrap: the original positive-Y carrier is ambiguous');
    if (!isForward(f)) fail('CAPABILITY', 'cylindrical wrap: the selected original carrier must face radially outward');
    for (let i = 0; i < p.length; i++) {
      if (p[i][0][0] !== p[i][1][0] || p[i][0][1] !== p[i][1][1] || p[i][0][2] !== z0 || p[i][1][2] !== z1
        || surface.weights[i][0] !== surface.weights[i][1]) fail('GEOMETRY', 'cylindrical wrap: the original wall must remain an upright extrusion');
    }
    carrier = f;
  }
  if (!carrier || !isNurbsFace(carrier)) fail('GEOMETRY', 'cylindrical wrap: the original positive-Y native cylinder carrier is missing');
  const split = splitSurfaceAtParameterGeometry(carrier.surface, { axis: 'u', parameter: 0.5, lowerSurfaceId: `${id}_quarter`, upperSurfaceId: `${id}_unused` });
  if (split.requiredInsertions !== 0 || !sameData(split.lower.knotsU, [0, 0, 0, 0.5, 0.5, 0.5])) {
    fail('GEOMETRY', 'cylindrical wrap: quarter extraction must directly copy original rows in [0, 0.5]');
  }
  return { brep, prismatic: solid, face: carrier, quarter: split.lower, center: [cx, cy], radius, z: [z0, z1] };
}

function quarterAngle(quarter: Surface, cx: number, cy: number, u: number): number {
  const t = (u - quarter.knotsU[2]) / (quarter.knotsU[3] - quarter.knotsU[2]);
  const s = 1 - t;
  const basis = [s * s, 2 * s * t, t * t];
  let dx = 0, dy = 0;
  for (let i = 0; i < 3; i++) {
    const bw = basis[i] * quarter.weights[i][0];
    dx += bw * (quarter.controlPoints[i][0][0] - cx);
    dy += bw * (quarter.controlPoints[i][0][1] - cy);
  }
  return Math.atan2(dy, dx);
}

function analyticWrapMass(
  cx: number, cy: number, radius: number, z0: number, z1: number,
  alpha: number, beta: number, zL: number, zU: number, height: number, density: number,
): MassProperties {
  const H = z1 - z0, zMid = (z0 + z1) / 2;
  const d = beta - alpha, h = zU - zL, zBar = (zL + zU) / 2 - zMid;
  const r = radius, r2 = r * r, r4 = r2 * r2;
  // Factored radial integrals avoid cancellation when height << radius.
  const ir2 = height * (2 * r + height) / 2;
  const ir3 = height * (3 * r2 + 3 * r * height + height * height) / 3;
  const ir4 = height * (4 * r2 * r + 6 * r2 * height + 4 * r * height * height + height * height * height) / 4;
  const a1 = d;
  const ac = Math.sin(beta) - Math.sin(alpha);
  const as = Math.cos(alpha) - Math.cos(beta);
  const corr = (Math.sin(2 * beta) - Math.sin(2 * alpha)) / 4;
  const acc = d / 2 + corr;
  const ass = d / 2 - corr;
  const acs = (Math.sin(beta) ** 2 - Math.sin(alpha) ** 2) / 2;
  const l0 = h, l1 = h * zBar, l2 = h * (zBar * zBar + h * h / 12);
  const baseV = Math.PI * r2 * H;
  const integrals = [
    baseV + ir2 * a1 * l0,
    ir3 * ac * l0,
    ir3 * as * l0,
    ir2 * a1 * l1,
    Math.PI * r4 * H / 4 + ir4 * acc * l0,
    Math.PI * r4 * H / 4 + ir4 * ass * l0,
    Math.PI * r2 * H * H * H / 12 + ir2 * a1 * l2,
    ir4 * acs * l0,
    ir3 * ac * l1,
    ir3 * as * l1,
  ];
  const local = solidMassFromIntegrals(integrals, density, 'closed-form');
  return Object.freeze({
    ...local,
    centroid: Object.freeze([local.centroid[0] + cx, local.centroid[1] + cy, local.centroid[2] + zMid]) as Point,
    siInertia: unsupportedSIInertia('combined'),
  });
}

function isUprightSingleCylinderSource(source: GeneralWrapSourcePart): boolean {
  if (source.solid.kind !== 'upright') return false;
  const solid = source.solid.solid;
  if (solid.kind !== 'prismatic-solid' || solid.slabs.length !== 1) return false;
  const regions = solid.slabs[0].regions;
  return regions.length === 1 && regions[0].holes.length === 0 && regions[0].outer.length === 2
    && regions[0].outer[0].kind === 'arc' && regions[0].outer[1].kind === 'arc';
}

function dot3(a: Point, b: Point): number { return dot(a, b); }
function cross3(a: Point, b: Point): Point {
  return cross(a, b);
}
function unit3(v: Point): Point | null {
  const l = len(v);
  return l > 1e-12 ? div3(v, l) : null;
}

/**
 * Arbitrary-axis & general B-Rep cylindrical wrap builder (#5291):
 * Supports +X, +Y, +Z, tilted, rotated cylinders, and mounting-boss outer walls on shelled/complex solids
 * by constructing an exact analytic annular-sector pad in the cylinder's local (eX, eY, axis) frame,
 * transforming to world space, and unioning via `booleanAnalytic`.
 */
function buildArbitraryAxisCylindricalWrap(
  source: GeneralWrapSourcePart,
  faceName: string,
  rectangle: FormalPadRectangle,
  height: number,
  id: string,
  fail: Fail,
): GeneralWrapResultPart {
  const srcBrep = source.brep;
  if (!srcBrep || srcBrep.bodies.length !== 1 || srcBrep.bodies[0].kind !== 'solid') {
    fail('CAPABILITY', 'cylindrical wrap requires a single closed solid body');
  }
  const matching = srcBrep.faces.filter(f => f.name === faceName);
  if (matching.length !== 1) {
    fail('CAPABILITY', `cylindrical wrap: selected face "${faceName}" is missing or ambiguous`);
  }
  const targetFace = matching[0];
  if (targetFace.analytic?.kind !== 'cylinder') {
    fail('CAPABILITY', `cylindrical wrap requires an analytic cylindrical face (got ${targetFace.analytic?.kind ?? 'freeform'})`);
  }
  const cyl = targetFace.analytic;
  const origin: Point = [cyl.origin[0], cyl.origin[1], cyl.origin[2]];
  const axis = unit3([cyl.axis[0], cyl.axis[1], cyl.axis[2]]);
  const radius = cyl.radius;
  if (!axis || !Number.isFinite(radius) || !(radius >= 0.01) || radius > CadNumericPolicy.coordinateAbs) {
    fail('GEOMETRY', 'cylindrical wrap: target cylinder has invalid axis or radius');
  }
  const outerRadius = radius + height;
  if (!Number.isFinite(outerRadius) || outerRadius > CadNumericPolicy.coordinateAbs) {
    fail('CAPABILITY', 'cylindrical wrap: outer pad leaves the native CAD coordinate range');
  }
  const margin = 4 * CadNumericPolicy.linearTolerance;
  if (!(height > margin)) {
    fail('CAPABILITY', 'cylindrical wrap: height is below the native minimum thickness');
  }

  // The rectangle is expressed in the target face's native NURBS (u, v) parameters, exactly like the upright
  // quarter path (`quarterAngle`): u/v in [0, 1] map affinely onto the surface knot domain and are evaluated
  // through the rational surface, never through a linear-in-angle proxy.
  if (!isNurbsFace(targetFace)) {
    fail('CAPABILITY', 'cylindrical wrap requires a native NURBS cylindrical face carrier');
  }
  const surface = targetFace.surface;
  const u0 = rectangle.u[0], u1 = rectangle.u[1], v0 = rectangle.v[0], v1 = rectangle.v[1];
  const { u: [uLo, uHi], v: [vLo, vHi] } = surfaceDomain(surface);
  const nu = (u: number): number => uLo + (uHi - uLo) * u;
  const nv = (v: number): number => vLo + (vHi - vLo) * v;
  const um = 0.5 * (u0 + u1), vm = 0.5 * (v0 + v1);
  const midPoint: Point = evaluateSurface(surface, nu(um), nv(vm));

  // Establish local orthonormal frame (eX, eY, axis) centered at origin, with eX pointing toward the rectangle's
  // native-parameter midpoint so both rectangle edges map into (-pi, pi) (the public U bound keeps the span < pi).
  const relMid: Point = sub(midPoint, origin);
  const zMid = dot3(relMid, axis);
  const radialMid: Point = [
    relMid[0] - zMid * axis[0],
    relMid[1] - zMid * axis[1],
    relMid[2] - zMid * axis[2],
  ];
  const eX = unit3(radialMid);
  if (!eX) fail('GEOMETRY', 'cylindrical wrap: could not establish radial frame on target cylinder');
  const eY = unit3(cross3(axis, eX));
  if (!eY) fail('GEOMETRY', 'cylindrical wrap: degenerate local cylindrical frame');

  // Map the rectangle's native u edges through the rational surface to exact local angles, and its native v edges
  // to exact axial stations. The parametrization may run either way around the axis, so sort the images.
  const angleAt = (u: number): number => {
    const p = evaluateSurface(surface, nu(u), nv(vm));
    const rel: Point = sub(p, origin);
    return Math.atan2(dot3(rel, eY), dot3(rel, eX));
  };
  const axialAt = (v: number): number => {
    const p = evaluateSurface(surface, nu(um), nv(v));
    return dot3(sub(p, origin), axis);
  };
  const a0 = angleAt(u0), a1 = angleAt(u1);
  const alpha = Math.min(a0, a1), beta = Math.max(a0, a1);
  const z0n = axialAt(v0), z1n = axialAt(v1);
  const zL = Math.min(z0n, z1n), zU = Math.max(z0n, z1n);
  if (!(beta > alpha) || radius * (beta - alpha) < 1e-4 || !(zU - zL > 1e-4)) {
    fail('CAPABILITY', 'cylindrical wrap: pad dimensions are below the native minimum length');
  }

  // Footprint audit: cast an inward radial ray from strictly outside the target cylinder at `radius + probeOut`
  // along `-radialDir`. Because the ray starts outside, the tessellated target triangle always has `triT >= probeOut > 0`
  // and `refineHitAnalytically` resolves the exact analytic cylinder hit at `t = probeOut` regardless of wall/R ratio
  // (including ultra-thin large-radius vessels where wall < tessellation chord sag, e.g. R2000/wall 2 mm or R1000/wall 1 mm, #5335).
  // Require: (1) first hit is `targetFace` at `t ≈ probeOut` with `entering === true` (outward-facing wall present at (theta, z)
  // with no material just outside it — refuses inner bores, cut ends, and outside occluders), and (2) a subsequent exit hit
  // strictly behind `targetFace` (positive solid wall thickness).
  const probeOut = Math.min(0.005 * radius, 0.5);
  const hitTol = Math.max(1e-4, 1e-6 * radius);
  const at = (r: number, theta: number, z: number): Point => {
    const c = r * Math.cos(theta), s = r * Math.sin(theta);
    return [
      origin[0] + c * eX[0] + s * eY[0] + z * axis[0],
      origin[1] + c * eX[1] + s * eY[1] + z * axis[1],
      origin[2] + c * eX[2] + s * eY[2] + z * axis[2],
    ];
  };
  for (const theta of [alpha, 0.5 * (alpha + beta), beta]) {
    for (const z of [zL, zU]) {
      const p = at(outerRadius, theta, z);
      if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])
        || Math.abs(p[0]) > CadNumericPolicy.coordinateAbs
        || Math.abs(p[1]) > CadNumericPolicy.coordinateAbs
        || Math.abs(p[2]) > CadNumericPolicy.coordinateAbs) {
        fail('CAPABILITY', 'cylindrical wrap: outer pad leaves the native CAD coordinate range');
      }
    }
  }
  const fractions = [1e-3, 0.25, 0.5, 0.75, 1 - 1e-3];
  for (const fa of fractions) for (const fz of fractions) {
    const theta = alpha + (beta - alpha) * fa, z = zL + (zU - zL) * fz;
    const c = Math.cos(theta), s = Math.sin(theta);
    const inwardDir: Point = [
      -(c * eX[0] + s * eY[0]),
      -(c * eX[1] + s * eY[1]),
      -(c * eX[2] + s * eY[2]),
    ];
    const hits = castRayAgainstBrep(srcBrep, at(radius + probeOut, theta, z), inwardDir, 1e-7);
    const first = hits[0], next = hits[1];
    if (!first || first.faceId !== targetFace.id || !first.entering
      || Math.abs(first.t - probeOut) > hitTol
      || !next || !(next.t > first.t + 1e-5)) {
      fail('CAPABILITY', 'cylindrical wrap: the pad footprint must lie on an outward-facing portion of the target wall with no material just outside it');
    }
  }

  // Build exact analytic annular-sector pad in local (eX, eY, axis) frame.
  // The pad's inner face lies exactly on the target cylinder (radius R) so the union never adds material inside R
  // (a bore or void just under the wall must stay empty). booleanAnalytic merges the coincident cylindrical faces.
  const rIn = radius;
  const span = beta - alpha;
  const nArcs = Math.max(1, Math.ceil(span / (Math.PI * 0.5)));
  const outerSegs: ({ kind: 'arc'; start: [number, number]; center: [number, number]; direction: 'ccw' | 'cw' } | { kind: 'line'; start: [number, number] })[] = [];
  for (let i = 0; i < nArcs; i++) {
    const th = alpha + (span * i) / nArcs;
    outerSegs.push({ kind: 'arc', start: [outerRadius * Math.cos(th), outerRadius * Math.sin(th)], center: [0, 0], direction: 'ccw' });
  }
  outerSegs.push({ kind: 'line', start: [outerRadius * Math.cos(beta), outerRadius * Math.sin(beta)] });
  for (let i = 0; i < nArcs; i++) {
    const th = beta - (span * i) / nArcs;
    outerSegs.push({ kind: 'arc', start: [rIn * Math.cos(th), rIn * Math.sin(th)], center: [0, 0], direction: 'cw' });
  }
  outerSegs.push({ kind: 'line', start: [rIn * Math.cos(alpha), rIn * Math.sin(alpha)] });

  const localPad = extrudeProfileWithHoles({
    id: `${id}_pad`,
    outer: outerSegs,
    from: zL,
    height: zU - zL,
  });

  const worldPad = transformBrep(localPad, {
    matrix: [
      eX[0], eY[0], axis[0],
      eX[1], eY[1], axis[1],
      eX[2], eY[2], axis[2],
    ],
    offset: origin,
  });

  const unioned = booleanAnalytic(srcBrep, worldPad, 'union', { id });
  const checked = checkBrepStrict(unioned);
  if (!checked.valid || unioned.bodies.length !== 1 || unioned.bodies[0].kind !== 'solid') {
    fail('GEOMETRY', `cylindrical wrap: arbitrary-axis B-rep union failed strict validation: ${checked.issues.join('; ')}`);
  }
  // Closed-form audit: the union must add exactly the annular sector R..R+h over [alpha, beta] x [zL, zU].
  // Any deviation means the pad overlapped other material (or the union dropped/duplicated a region): refuse.
  const expectedAdded = 0.5 * (beta - alpha) * height * (2 * radius + height) * (zU - zL);
  const srcVolume = brepMassProperties(srcBrep, 1).volume;
  const addedVolume = brepMassProperties(unioned, 1).volume - srcVolume;
  if (!(Math.abs(addedVolume - expectedAdded) <= 1e-7 * Math.max(1, srcVolume + expectedAdded))) {
    fail('GEOMETRY', `cylindrical wrap: union added ${addedVolume} mm^3 instead of the exact pad sector ${expectedAdded} mm^3`);
  }

  const brep = freezeDeep(unioned);
  const rect: FormalPadRectangle = freezeDeep({ u: [u0, u1], v: [v0, v1] });
  const report: CylindricalWrapReport = Object.freeze({
    authority: 'closed-original-radial-reference',
    coordinates: 'target-face-native-uv',
    sourceFace: faceName,
    rectangle: rect,
    height,
    factor: outerRadius / radius,
    tolerance: CadNumericPolicy.linearTolerance,
    closedReferenceCertified: true,
    nativeFaceAssociationCertified: true,
    literalStoredBrepClosureCertified: false,
    literalStoredBrepMass: false,
    nativeSIAccuracy: false,
    massRequiresLiveProvider: true,
  });

  const initialMass = Object.freeze({ ...brepMassProperties(brep, 1), siInertia: unsupportedSIInertia('combined') });
  const mass = (density: number): MassProperties => {
    if (typeof density !== 'number' || !Number.isFinite(density) || !(density > 0)) {
      fail('INPUT', 'cylindrical wrap: positive finite density is required');
    }
    if (density === 1) return initialMass;
    return Object.freeze({ ...brepMassProperties(brep, density), siInertia: unsupportedSIInertia('combined') });
  };

  return { solid: { kind: 'brep', brep }, brep, mass, cylindricalWrap: report };
}

/** Read rectangle u/v pairs once into a plain finite snapshot so mutating getters or non-finite values fail closed as INPUT. */
export function snapshotWrapRectangle(rectangle: FormalPadRectangle, fail: Fail): FormalPadRectangle {
  const u = rectangle?.u, v = rectangle?.v;
  if (!Array.isArray(u) || u.length !== 2 || !Array.isArray(v) || v.length !== 2) {
    fail('INPUT', 'cylindrical wrap: rectangle must provide finite u and v pairs');
  }
  const u0 = u[0], u1 = u[1], v0 = v[0], v1 = v[1];
  if (typeof u0 !== 'number' || typeof u1 !== 'number' || typeof v0 !== 'number' || typeof v1 !== 'number'
    || !Number.isFinite(u0) || !Number.isFinite(u1) || !Number.isFinite(v0) || !Number.isFinite(v1)) {
    fail('INPUT', 'cylindrical wrap: rectangle u and v bounds must be finite numbers');
  }
  return { u: [u0, u1], v: [v0, v1] };
}

/** General off-axis and arbitrary-height cylindrical wrap builder with strict B-rep validation and exact closed-form mass. */
export function buildGeneralCylindricalWrap(
  source: GeneralWrapSourcePart, face: string, rectangle: FormalPadRectangle, height: number, id: string, fail: Fail,
): GeneralWrapResultPart {
  if (typeof id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]{0,23}$/.test(id)) {
    fail('INPUT', 'cylindrical wrap: an assembly identifier of at most 24 characters is required');
  }
  if (typeof height !== 'number' || !Number.isFinite(height) || !(height > 0) || height > CadNumericPolicy.coordinateAbs) {
    fail('INPUT', 'cylindrical wrap: positive height within the native CAD range is required');
  }
  const snappedRect = snapshotWrapRectangle(rectangle, fail);
  const [u0, u1] = snappedRect.u, [v0, v1] = snappedRect.v;
  if (u1 >= 0.5 || !isCanonicalPositiveYUprightTarget(source, face)) {
    return buildArbitraryAxisCylindricalWrap(source, face, snappedRect, height, id, fail);
  }
  const src = extractGeneralSource(source, id, fail);
  if (src.face.name !== face) {
    fail('CAPABILITY', 'cylindrical wrap requires the exact original positive-Y wall name; its first native quarter has U in (0, 0.5)');
  }
  const [cx, cy] = src.center, radius = src.radius, [z0, z1] = src.z, H = z1 - z0;
  const outerRadius = radius + height;
  if (!Number.isFinite(outerRadius) || outerRadius > CadNumericPolicy.coordinateAbs
    || Math.abs(cx) + outerRadius > CadNumericPolicy.coordinateAbs
    || Math.abs(cy) + outerRadius > CadNumericPolicy.coordinateAbs) {
    fail('CAPABILITY', 'cylindrical wrap: outer pad leaves the native CAD coordinate range');
  }
  let tolerance: number = CadNumericPolicy.linearTolerance;
  for (const edge of src.brep.edges) tolerance = Math.min(tolerance, edge.tolerance);
  for (const vertex of src.brep.vertices) tolerance = Math.min(tolerance, vertex.tolerance);
  if (!(tolerance > 0 && Number.isFinite(tolerance))) fail('GEOMETRY', 'cylindrical wrap: a positive native tolerance budget is required');
  const margin = 4 * tolerance;
  if (!(height > margin)) fail('CAPABILITY', 'cylindrical wrap: height is below the native minimum thickness');

  const alpha = quarterAngle(src.quarter, cx, cy, u0), beta = quarterAngle(src.quarter, cx, cy, u1);
  const qAxial = new SectionRationalContext(() => { fail('GEOMETRY', 'cylindrical wrap: exact axial coordinate failed'); });
  const exactAxialEntry = (v: number): { readonly exact: { n: bigint; d: bigint }; readonly value: number } => {
    const kv0 = src.quarter.knotsV[1], kv1 = src.quarter.knotsV[2];
    const exact = qAxial.add(qAxial.from(z0), qAxial.mul(qAxial.sub(qAxial.from(z1), qAxial.from(z0)), qAxial.div(qAxial.sub(qAxial.from(v), qAxial.from(kv0)), qAxial.sub(qAxial.from(kv1), qAxial.from(kv0)))));
    const candidate = z0 + H * (v - kv0) / (kv1 - kv0);
    return { exact, value: Number.isFinite(candidate) && qAxial.compare(qAxial.from(candidate), exact) === 0 ? candidate : qAxial.nearest(exact) };
  };
  const zLEntry = exactAxialEntry(v0), zUEntry = exactAxialEntry(v1);
  const zL = zLEntry.value, zU = zUEntry.value;
  if (!(0 < alpha && alpha < beta && beta < Math.PI / 2)) {
    fail('GEOMETRY', 'cylindrical wrap: UV endpoints do not span a positive interior angle');
  }
  if (radius * alpha <= margin || radius * (Math.PI / 2 - beta) <= margin || zL - z0 <= margin || z1 - zU <= margin) {
    fail('CAPABILITY', 'cylindrical wrap: all ink must stay strictly inside the original quarter and caps');
  }
  if (radius * (beta - alpha) < 1e-4 || zU - zL < 1e-4) {
    fail('CAPABILITY', 'cylindrical wrap: a boundary edge is below the native minimum length');
  }

  const factor = outerRadius / radius;
  const raise = (p: Point): Point => {
    const out: Point = [cx + factor * (p[0] - cx), cy + factor * (p[1] - cy), p[2]];
    for (const v of out) if (!Number.isFinite(v) || Math.abs(v) > CadNumericPolicy.coordinateAbs) {
      fail('CAPABILITY', 'cylindrical wrap: outer homothety leaves the native CAD range');
    }
    return out;
  };

  const b = src.brep;
  const ids = new Set<string>(), names = new Set<string>();
  for (const list of [b.bodies, b.shells, b.faces, b.loops, b.coedges, b.edges, b.vertices]) for (const item of list) ids.add(item.id);
  for (const f of b.faces) { ids.add(f.surface.id); if (f.name !== undefined) names.add(f.name); }
  for (const e of b.edges) { ids.add(e.curve.id); if (e.name !== undefined) names.add(e.name); }
  for (const c of b.coedges) if (c.pcurve) ids.add(c.pcurve.id);
  let serial = 0;
  const key = (role: string): string => {
    const out = `${id}_wa_${role}${serial++}`;
    if (out.length > 64 || ids.has(out)) fail('INPUT', 'cylindrical wrap: a generated native identifier collides or exceeds its bound');
    ids.add(out);
    return out;
  };
  const name = (role: string): string => {
    const out = `${id}.${role}`;
    if (names.has(out)) fail('INPUT', 'cylindrical wrap: a generated persistent name collides with an original name');
    names.add(out);
    return out;
  };

  // Exact radial homothety of the source quarter surface about (cx, cy).
  const outerControlPoints: Point[][] = [], outerWeights: number[][] = [];
  for (let i = 0; i < 3; i++) {
    outerControlPoints.push(src.quarter.controlPoints[i].map(raise));
    outerWeights.push([...src.quarter.weights[i]]);
  }
  const outerSurface: Surface = {
    ...src.quarter, id: key('surface'),
    knotsU: [...src.quarter.knotsU], knotsV: [...src.quarter.knotsV],
    controlPoints: outerControlPoints, weights: outerWeights,
  };
  validateSurface(outerSurface);

  // Compose the horizontal arc segment once in XY (Z=0), then reuse exact XY poles at zL and zU.
  const horizontalSource: Surface = {
    ...src.quarter, id: key('projection'),
    controlPoints: src.quarter.controlPoints.map(row => row.map(p => [p[0], p[1], 0] as Point)),
  };
  validateSurface(horizontalSource);
  const baseBudget = Math.min(tolerance / 16, tolerance / (8 * Math.max(2, factor)));

  const uvCorners: readonly UV[] = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
  const vertices: BrepVertex[] = [...b.vertices];
  const edges: BrepEdge[] = [...b.edges];
  const loops: BrepLoop[] = [...b.loops];
  const faces: BrepFace[] = [...b.faces];
  const coedges: MutableCoedge[] = [];
  const byEdge = new Map<string, MutableCoedge[]>();
  const addLoop = (faceId: string, kind: 'outer' | 'inner', uses: readonly Use[]): string => {
    const loopId = key('loop');
    const cids = uses.map(() => key('coedge'));
    for (let i = 0; i < uses.length; i++) {
      const use = uses[i];
      const coedge: MutableCoedge = {
        id: cids[i], edge: use.edge, sense: use.sense, loop: loopId,
        next: cids[(i + 1) % cids.length], prev: cids[(i - 1 + cids.length) % cids.length],
        twin: null, pcurve: use.pcurve,
      };
      coedges.push(coedge);
      appendToMapArray(byEdge, use.edge, coedge);
    }
    loops.push({ id: loopId, face: faceId, kind, coedges: cids });
    return loopId;
  };
  const pcurveLine = (a: Point, c: Point): Curve => lineCurve(key('pcurve'), a, c);

  const cornerRecords: {
    readonly uv: UV; readonly baseId: string; readonly outerId: string; readonly radialId: string;
    point: Point; raised: Point;
  }[] = uvCorners.map(uv => ({
    uv, baseId: key('vertex'), outerId: key('vertex'), radialId: key('radial'),
    point: [0, 0, 0], raised: [0, 0, 0],
  }));

  let horizontalTemplate: Curve | null = null;
  const getHorizontalTemplate = (curveId: string, pcurveId: string): Curve => {
    if (horizontalTemplate) return horizontalTemplate;
    try {
      horizontalTemplate = composeCylindricalWrapCurve(
        horizontalSource,
        { start: [u0, horizontalSource.knotsV[1]], end: [u1, horizontalSource.knotsV[1]] },
        { curveId, pcurveId, errorBudget: baseBudget },
      ).curve;
      return horizontalTemplate;
    } catch (error) {
      if (isCylindricalWrapCurveError(error)) fail(error.code === 'BUDGET' ? 'CAPABILITY' : 'GEOMETRY', `cylindrical wrap: ${error.message}`);
      throw error;
    }
  };

  const makeHorizontalCurve = (curveId: string, pcurveId: string, z: number, forward: boolean): Curve => {
    const tpl = getHorizontalTemplate(curveId, pcurveId);
    const controlPoints: Point[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) {
      const at = forward ? i : 3 - i;
      const p = tpl.controlPoints[at];
      controlPoints.push([p[0], p[1], z]);
      weights.push(tpl.weights[at]);
    }
    const curve: Curve = makeCurve(curveId, 3, [...tpl.knots], controlPoints, weights);
    validateCurve(curve);
    return curve;
  };

  const makeVerticalCurve = (
    curveId: string,
    xy: readonly [number, number],
    startEntry: { readonly exact: { n: bigint; d: bigint }; readonly value: number },
    endEntry: { readonly exact: { n: bigint; d: bigint }; readonly value: number },
  ): Curve => {
    const zStart = startEntry.value, zEnd = endEntry.value;
    const controlPoints: Point[] = [0, 1, 2, 3].map(i => {
      if (i === 0) return [xy[0], xy[1], zStart];
      if (i === 3) return [xy[0], xy[1], zEnd];
      const exact = qAxial.div(qAxial.add(qAxial.mul(qAxial.integer(3 - i), startEntry.exact), qAxial.mul(qAxial.integer(i), endEntry.exact)), qAxial.integer(3));
      const candidate = zStart + (zEnd - zStart) * i / 3;
      const z = Number.isFinite(candidate) && qAxial.compare(qAxial.from(candidate), exact) === 0 ? candidate : qAxial.nearest(exact);
      return [xy[0], xy[1], z];
    });
    const curve: Curve = makeCurve(curveId, 3, [0, 0, 0, 0, 1, 1, 1, 1], controlPoints, [1, 1, 1, 1]);
    validateCurve(curve);
    return curve;
  };

  const makeOuterCurve = (base: Curve, curveId: string): Curve => {
    const curve: Curve = {
      ...base, id: curveId, knots: [...base.knots],
      controlPoints: base.controlPoints.map(raise), weights: [...base.weights],
    };
    validateCurve(curve);
    return curve;
  };

  const pieceRecords: {
    readonly baseId: string; readonly outerId: string; readonly sideId: string;
    readonly baseCurve: Curve; readonly outerCurve: Curve;
    readonly basePcurve: Curve; readonly outerPcurve: Curve;
  }[] = [];

  for (let i = 0; i < 4; i++) {
    const start = cornerRecords[i], end = cornerRecords[(i + 1) % 4];
    const baseId = key('edge'), outerId = key('edge'), sideId = key('face');
    const baseCurveId = key('curve'), basePcurveId = key('pcurve');
    let baseCurve: Curve;
    if (i === 0) {
      baseCurve = makeHorizontalCurve(baseCurveId, basePcurveId, zL, true);
      const p0xy: readonly [number, number] = [baseCurve.controlPoints[0][0], baseCurve.controlPoints[0][1]];
      const p1xy: readonly [number, number] = [baseCurve.controlPoints[3][0], baseCurve.controlPoints[3][1]];
      const basePts: readonly Point[] = [
        [p0xy[0], p0xy[1], zL], [p1xy[0], p1xy[1], zL],
        [p1xy[0], p1xy[1], zU], [p0xy[0], p0xy[1], zU],
      ];
      for (let c = 0; c < 4; c++) {
        cornerRecords[c].point = basePts[c];
        cornerRecords[c].raised = raise(basePts[c]);
      }
    } else if (i === 1) {
      baseCurve = makeVerticalCurve(baseCurveId, [start.point[0], start.point[1]], zLEntry, zUEntry);
    } else if (i === 2) {
      baseCurve = makeHorizontalCurve(baseCurveId, basePcurveId, zU, false);
    } else {
      baseCurve = makeVerticalCurve(baseCurveId, [start.point[0], start.point[1]], zUEntry, zLEntry);
    }
    const basePcurve = lineCurve(basePcurveId, [start.uv[0], start.uv[1], 0], [end.uv[0], end.uv[1], 0]);
    const outerCurve = makeOuterCurve(baseCurve, key('curve'));
    const outerPcurve = pcurveLine([start.uv[0], start.uv[1], 0], [end.uv[0], end.uv[1], 0]);
    const prefix = `c0.r0.e${i}`;
    edges.push(
      { id: baseId, curve: baseCurve, vertices: [start.baseId, end.baseId], tolerance, name: name(`base.${prefix}`) },
      { id: outerId, curve: outerCurve, vertices: [start.outerId, end.outerId], tolerance, name: name(`outer.${prefix}`) },
    );
    pieceRecords.push({ baseId, outerId, sideId, baseCurve, outerCurve, basePcurve, outerPcurve });
  }

  for (let i = 0; i < 4; i++) {
    const c = cornerRecords[i];
    vertices.push(
      { id: c.baseId, point: c.point, tolerance },
      { id: c.outerId, point: c.raised, tolerance },
    );
    edges.push({
      id: c.radialId, curve: lineCurve(key('curve'), c.point, c.raised),
      vertices: [c.baseId, c.outerId], tolerance, name: name(`radial.c0.r0.v${i}`),
    });
  }

  for (let i = 0; i < 4; i++) {
    const piece = pieceRecords[i], start = cornerRecords[i], end = cornerRecords[(i + 1) % 4];
    const controlPoints: Point[][] = [], weights: number[][] = [];
    for (let k = 0; k < 4; k++) {
      controlPoints.push([piece.baseCurve.controlPoints[k], piece.outerCurve.controlPoints[k]]);
      weights.push([piece.baseCurve.weights[k], piece.baseCurve.weights[k]]);
    }
    const sideSurface: Surface = makeSurface(key('surface'), 3, 1, [...piece.baseCurve.knots], [0, 0, 1, 1], controlPoints, weights);
    validateSurface(sideSurface);
    const loopId = addLoop(piece.sideId, 'outer', [
      brepUse(piece.baseId, 'forward', pcurveLine([0, 0, 0], [1, 0, 0])),
      brepUse(end.radialId, 'forward', pcurveLine([1, 0, 0], [1, 1, 0])),
      brepUse(piece.outerId, 'reversed', pcurveLine([0, 1, 0], [1, 1, 0])),
      brepUse(start.radialId, 'reversed', pcurveLine([0, 0, 0], [0, 1, 0])),
    ]);
    faces.push({ id: piece.sideId, shell: src.face.shell, surface: sideSurface, sense: 'forward', loops: [loopId], name: name(`side.c0.r0.e${i}`) });
  }

  // Append inner hole loop on the retained +Y carrier face.
  const baseHoleLoop = addLoop(src.face.id, 'inner', [3, 2, 1, 0].map(i => (brepUse(pieceRecords[i].baseId, 'reversed', pieceRecords[i].basePcurve))));
  // Add outer raised patch face.
  const outerFaceId = key('face');
  const outerLoop = addLoop(outerFaceId, 'outer', [0, 1, 2, 3].map(i => (brepUse(pieceRecords[i].outerId, 'forward', pieceRecords[i].outerPcurve))));
  faces.push({ id: outerFaceId, shell: src.face.shell, surface: outerSurface, sense: 'forward', loops: [outerLoop], name: name('outer.c0') });

  for (const uses of byEdge.values()) {
    if (uses.length !== 2 || uses[0].sense === uses[1].sense) fail('GEOMETRY', 'cylindrical wrap: every new edge needs two opposite coedge uses');
    uses[0].twin = uses[1].id; uses[1].twin = uses[0].id;
  }

  const addedFaces = faces.slice(b.faces.length).map(f => f.id);
  const finalFaces = faces.map(f => f.id === src.face.id ? { ...f, loops: [...f.loops, baseHoleLoop] } : f);
  const finalShells = b.shells.map(s => s.id === src.face.shell ? { ...s, faces: [...s.faces, ...addedFaces] } : s);
  const brep: Brep = freezeDeep({
    ...b,
    source: { family: 'cylindrical-wrap-assembly', id },
    faces: finalFaces, shells: finalShells, loops,
    coedges: [...b.coedges, ...coedges], edges, vertices,
  });

  const checked = checkBrepStrict(brep);
  if (!checked.valid || checked.topology.length !== 1 || checked.topology[0].genus !== 0
    || brep.bodies.length !== 1 || brep.shells.length !== 1 || !brep.shells[0].closed) {
    fail('GEOMETRY', `cylindrical wrap: strict B-rep validation failed: ${checked.issues.join('; ')}`);
  }

  const rect: FormalPadRectangle = freezeDeep({ u: [u0, u1], v: [v0, v1] });
  const report: CylindricalWrapReport = Object.freeze({
    authority: 'closed-original-radial-reference',
    coordinates: 'original-native-uv-first-positive-y-quarter',
    sourceFace: face,
    rectangle: rect,
    height,
    factor,
    tolerance,
    closedReferenceCertified: true,
    nativeFaceAssociationCertified: true,
    literalStoredBrepClosureCertified: false,
    literalStoredBrepMass: false,
    nativeSIAccuracy: false,
    massRequiresLiveProvider: true,
  });

  const initialMass = analyticWrapMass(cx, cy, radius, z0, z1, alpha, beta, zL, zU, height, 1);
  const mass = (density: number): MassProperties => {
    if (typeof density !== 'number' || !Number.isFinite(density) || !(density > 0)) {
      fail('INPUT', 'cylindrical wrap: positive finite density is required');
    }
    if (density === 1) return initialMass;
    return analyticWrapMass(cx, cy, radius, z0, z1, alpha, beta, zL, zU, height, density);
  };

  const formalCarrier = Object.freeze({ quarter: freezeDeep(src.quarter), radius, z: Object.freeze([z0, z1] as const) });
  return { solid: { kind: 'brep', brep }, brep, mass, cylindricalWrap: report, formalCarrier };
}
