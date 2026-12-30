import { assertBoundaryBindings } from './brep-boundary-binding-internal.js';
// Volume integrals of a B-rep over its exact surfaces. A curved face that is a whole patch (its one loop
// runs along the patch's domain boundary) is integrated by tensor Gauss–Legendre over each knot span with
// the surface's analytic derivatives: no tessellation, exact to rounding for polynomial patches. Each
// display triangle of any other curved face is integrated in the face's parameter domain (Gauss points
// mapped through the surface itself), so the result no longer carries the tessellation's chord error; only
// trims that are not straight in (u, v) keep a small error along them. Faces tessellated without
// parameters (ruled strips) are inverted onto their surface first; each is checked against its flat
// triangles, and one that disagrees by more than its chord error could explain returns null (the caller
// falls back to the tessellation). Planar faces are integrated by Green's theorem along their exact edge
// curves (a disc's rim is a circle, not its chords).
import { planar, polesOf, segmentKey, tessellateBrepWithParameters, type FaceParameters } from './brep-tessellate.js';
import { curveDomain, curveEvaluator, surfaceD1Into, surfaceDomain, surfaceEvaluator, surfaceEvaluatorInto } from '../core/math.js';
import { curveD1Evaluator, type CurveD1Result } from '../core/derivatives.js';
import type { Brep, BrepFace } from './brep-core.js';
import type { Curve, Point, Surface } from '../types.js';
import { facetIntegrals } from '../mesh/facet-patch.js';
import type { FacetPatch } from '../types.js';
import { cross, dot, sub, dist, dotSub, clamp, len, scale, div3, cross2, lenSq } from '../core/vec3.js';
import { gauss } from '../core/quadrature.js';
import { balancedQuadraticRule } from './balanced-quadratic-stations.js';
import { compressedChordRules } from './compressed-edge-stations.js';
import { accumulateLocalScalar, patchPoint, patchPointPoly, ruledChordRules, spanBases, spans, uSums, uSumsPoly } from './brep-mass-basis.js';
import { wholePatch, wholePatchTest } from './brep-mass-boundary.js';
import { indexById } from '../core/kernel-ssot-utils.js';
import { senseSign } from './brep-core.js';

export { wholePatchTest };

type XY = readonly [number, number];
/** Dunavant's degree-8 rule on the unit triangle (16 points): barycentric (a, b, c) and weight (sum 1). */
const RULE: readonly (readonly [number, number, number, number])[] = (() => {
  const out: [number, number, number, number][] = [[1 / 3, 1 / 3, 1 / 3, 0.144315607677787]];
  const orbit = (a: number, w: number) => { const b = (1 - a) / 2; out.push([a, b, b, w], [b, a, b, w], [b, b, a, w]); };
  orbit(0.081414823414554, 0.095091634267285); orbit(0.658861384496480, 0.103217370534718);
  orbit(0.898905543365938, 0.032458497623198);
  const six = (a: number, b: number, w: number) => { const c = 1 - a - b; out.push([a, b, c, w], [a, c, b, w], [b, a, c, w], [b, c, a, w], [c, a, b, w], [c, b, a, w]); };
  six(0.008394777409958, 0.263112829634638, 0.027230314174435);
  return out;
})();

/** F·N for the ten integrals [V, ∫x, ∫y, ∫z, ∫x², ∫y², ∫z², ∫xy, ∫xz, ∫yz] (one field F for every face). */
/**
 * The point the integrals are taken about (the body's box centre, set per call): the field is then small over
 * the body, so a face's small integration error is not magnified by the body's distance from the world origin
 * (the result is the same wherever the body is). `fromCentre` moves them back to the world origin.
 */
const centre: Point = [0, 0, 0];
function accumulate(I: number[], p: Point, n: Point, w: number) {
  accumulateLocalScalar(I, p[0] - centre[0], p[1] - centre[1], p[2] - centre[2], n[0], n[1], n[2], w);
}
/** All face fields use the same body origin; the closed body's integrals move back only once. */
const _spu = new Float64Array(3);
const _smu = new Float64Array(3);
const _sp0 = new Float64Array(3);
const _spv = new Float64Array(3);
const _smv = new Float64Array(3);
const _spD1 = new Float64Array(9);
const _segA: [number, number, number] = [0, 0, 0];
const _segB: [number, number, number] = [0, 0, 0];

/**
 * The indices of the (at most) four grid points nearest p, nearest first, into `out`; their count. Equal distances
 * keep the grid's order, as a stable sort of all of them by squared distance would (R5.2, D216: the sort it replaces).
 * A distance that is not a number takes that sort's own path.
 */
export function nearestGridPoints(grid: readonly { readonly p: Point }[], p: Point, out: number[]): number {
  let n = 0;
  for (let i = 0; i < grid.length; i++) {
    const g = grid[i].p, dx = g[0] - p[0], dy = g[1] - p[1], dz = g[2] - p[2], d = dx * dx + dy * dy + dz * dz;
    if (d !== d) return sortedNearest(grid, p, out);
    if (n === 4 && !(d < dist4(grid, p, out[3]))) continue;
    // (After every kept one at the same or a smaller distance: a stable sort's order.)
    let k = n < 4 ? n : 3;
    while (k > 0 && dist4(grid, p, out[k - 1]) > d) { if (k < 4) out[k] = out[k - 1]; k--; }
    out[k] = i; if (n < 4) n++;
  }
  return n;
}
const dist4 = (grid: readonly { readonly p: Point }[], p: Point, i: number) => { const g = grid[i].p, dx = g[0] - p[0], dy = g[1] - p[1], dz = g[2] - p[2]; return dx * dx + dy * dy + dz * dz; };
function sortedNearest(grid: readonly { readonly p: Point }[], p: Point, out: number[]): number {
  const near = grid.map((g, i) => ({ i, d: dotSub(g.p, p, sub(g.p, p)) })).sort((x, y) => x.d - y.d).slice(0, 4);
  near.forEach((x, k) => { out[k] = x.i; });
  return near.length;
}

/** Newton's closest point on a surface, from the nearest of a coarse grid or a hint (null when off the surface). */
function inverter(S: Surface) {
  const at = surfaceEvaluator(S), { u: U, v: V } = surfaceDomain(S), N = 24, grid: { a: number; b: number; p: Point }[] = [];
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) { const a = U[0] + (U[1] - U[0]) * i / N, b = V[0] + (V[1] - V[0]) * j / N; grid.push({ a, b, p: at(a, b) }); }
  const size = Math.max(1, ...grid.map(g => Math.hypot(...g.p))), clampR = (x: number, r: readonly number[]) => Math.min(r[1], Math.max(r[0], x));
  const newton = (a: number, b: number, p: Point): [number, number, number] => {
    for (let it = 0; it < 30; it++) {
      const ha = 1e-7 * (U[1] - U[0]), hb = 1e-7 * (V[1] - V[0]), ia = a + ha <= U[1] ? ha : -ha, ib = b + hb <= V[1] ? hb : -hb;
      const q = at(a, b), eu = sub(at(a + ia, b), q), ev = sub(at(a, b + ib), q), Su: Point = div3(eu, ia), Sv: Point = div3(ev, ib), r = sub(p, q);
      const g11 = lenSq(Su), g12 = dot(Su, Sv), g22 = lenSq(Sv), det = g11 * g22 - g12 * g12;
      if (!(Math.abs(det) > 1e-300)) break;
      const da = (dot(r, Su) * g22 - dot(r, Sv) * g12) / det, db = (g11 * dot(r, Sv) - g12 * dot(r, Su)) / det;
      a = clampR(a + da, U); b = clampR(b + db, V);
      if (Math.abs(da) < 1e-14 * (U[1] - U[0]) && Math.abs(db) < 1e-14 * (V[1] - V[0])) break;
    }
    const e = sub(at(a, b), p);
    return [a, b, len(e)];
  };
  const near = [0, 0, 0, 0];
  return (p: Point, hint: XY | null): XY | null => {
    let best: [number, number, number] = hint ? newton(hint[0], hint[1], p) : [0, 0, Infinity];
    if (best[2] > 1e-9 * size) {
      const n = nearestGridPoints(grid, p, near);
      for (let k = 0; k < n; k++) { const g = grid[near[k]], r = newton(g.a, g.b, p); if (r[2] < best[2]) best = r; if (best[2] <= 1e-9 * size) break; }
    }
    return best[2] <= 1e-6 * size ? [best[0], best[1]] : null;
  };
}

/** Gauss–Legendre on [0, 1]: 4 points (exact to degree 7) and 12 points (along curves, per knot span). */
const G4 = gauss(4), G12 = gauss(12), rules = new Map<number, { x: number[]; w: number[] }>();
const gaussOf = (n: number) => { let r = rules.get(n); if (!r) rules.set(n, r = gauss(n)); return r; };

/** One-sided C0-knot-safe curveD1 evaluator for B-rep quadrature (#6028). */
function safeCurveD1Evaluator(curve: Curve): (t: number) => CurveD1Result {
  const raw = curveD1Evaluator(curve);
  const [t0, t1] = curveDomain(curve);
  const span = Math.max(1e-12, t1 - t0);
  const eps = 1e-9 * span;
  return (t: number) => {
    try {
      return raw(t);
    } catch {
      const right = t + eps;
      if (right < t1) {
        try { return raw(right); } catch { /* fall through to left limit */ }
      }
      const left = t - eps;
      if (left > t0) return raw(left);
      return raw(t);
    }
  };
}

/**
 * A planar face's ten integrals by Green's theorem in its plane (o; e1, e2 with e1 × e2 the outward
 * normal n): ∫∫ h ds dt = ∮ H dt, H(s, t) = ∫₀ˢ h(σ, t) dσ, along each coedge's exact curve.
 */
function planarIntegrals(brep: Brep, face: BrepFace, n: Point, o: Point, maps: Maps): number[] | null {
  const { loops, coedges, edges } = maps;
  const n0 = n[0], n1 = n[1], n2 = n[2];
  const e1 = (() => { const a: Point = Math.abs(n0) < 0.9 ? [1, 0, 0] : [0, 1, 0], d = dot(a, n), v: Point = [a[0] - n0 * d, a[1] - n1 * d, a[2] - n2 * d], l = len(v); return div3(v, l) as Point; })();
  const e2 = cross(n, e1), I = Array(11).fill(0) as number[];
  const ox = o[0], oy = o[1], oz = o[2], cx = centre[0], cy = centre[1], cz = centre[2];
  const e1x = e1[0], e1y = e1[1], e1z = e1[2], e2x = e2[0], e2y = e2[1], e2z = e2[2];
  const g4x = G4.x, g4w = G4.w;
  for (const loopId of face.loops) for (const cid of loops.get(loopId)!.coedges) {
    const co = coedges.get(cid)!, curve = edges.get(co.edge)!.curve, [t0, t1] = curveDomain(curve), d1 = safeCurveD1Evaluator(curve);
    const knots = [t0, ...curve.knots.filter(k => k > t0 && k < t1), t1].filter((k, i, all) => i === 0 || k > all[i - 1]);
    const spanEps = 1e-14 * Math.max(1, Math.abs(t0), Math.abs(t1));
    const sense = senseSign(co.sense), ordinary = balancedQuadraticRule(curve, G12);
    const compressed = compressedChordRules(curve, G12);
    if (!ordinary || compressed === null) return null;
    for (let k = 0; k + 1 < knots.length; k++) {
      const a = knots[k], b = knots[k + 1], span = b - a, rule = compressed?.[k] ?? ordinary;
      if (!(span > spanEps)) continue;
      const rx = rule.x, rw = rule.w;
      for (let g = 0; g < rx.length; g++) {
        const u = a + span * rx[g];
        if (!(u > a && u < b)) continue;
        const { point, derivative } = d1(u);
        const dx = point[0] - ox, dy = point[1] - oy, dz = point[2] - oz;
        const s = dx * e1x + dy * e1y + dz * e1z, t = dx * e2x + dy * e2y + dz * e2z;
        const dt = (derivative[0] * e2x + derivative[1] * e2y + derivative[2] * e2z) * span * rw[g] * sense;
        const bx = ox + t * e2x, by = oy + t * e2y, bz = oz + t * e2z, sdt = s * dt;
        // H(s, t)·dt: the field integrated across from s = 0.
        for (let j = 0; j < g4x.length; j++) {
          const sy = s * g4x[j];
          accumulateLocalScalar(I, (bx + sy * e1x) - cx, (by + sy * e1y) - cy, (bz + sy * e1z) - cz, n0, n1, n2, g4w[j] * sdt);
        }
        // The face's area: ∫∫ 1 ds dt = ∮ s dt.
        I[10] += sdt;
      }
    }
  }
  return I;
}

type EdgeProbeCache = Map<string, { readonly probes: readonly Point[]; readonly length: number }>;
export type Maps = {
  loops: Map<string, Brep['loops'][number]>;
  coedges: Map<string, Brep['coedges'][number]>;
  edges: Map<string, Brep['edges'][number]>;
  edgeProbes?: EdgeProbeCache;
};

/**
 * The ten volume integrals over the exact surfaces, or null when a face cannot be integrated so;
 * `meshed`: whether any face was integrated over its tessellation (its result then depends on
 * `segmentsPerQuarter`, and the caller extrapolates): `squared` holds the meshed faces' part whose error falls
 * with the square of the step (surfaces with a pole), `cubed` the rest (within `integrals` too); `dropped` the trims' strips
 * left unintegrated (each such face held to its vector area to 1e-9).
 */
export function brepQuadratureIntegrals(brep: Brep, segmentsPerQuarter: number, sphericalAreas?: ReadonlyMap<string, number>): { integrals: number[]; meshed: boolean; squared?: number[]; cubed?: number[]; dropped?: number } | null {
  assertBoundaryBindings(brep);
  const maps: Maps = { loops: indexById(brep.loops), coedges: indexById(brep.coedges), edges: indexById(brep.edges) };
  const I = Array(11).fill(0) as number[], rest = new Set<string>();
  setCentre(brep);
  // (A body of facet faces alone: tetrahedra from the centre. Beside other faces (F2) the facet faces take the
  // same field as they do, F·N per triangle: the two agree only summed over a closed surface.)
  const mixed = brep.faces.some(f => f.surface.kind === 'facets') && brep.faces.some(f => f.surface.kind !== 'facets');
  for (const face of brep.faces) {
    const sign = senseSign(face.sense);
    // (A facet face: exact, no tessellation.)
    if (face.surface.kind === 'facets') { if (mixed) facetFieldIntegrals(face.surface, sign, I); else facetIntegrals(face.surface, sign, centre, I); continue; }
    const plane = planar(face.surface);
    if (plane) {
      const exact = planarIntegrals(brep, face, scale(plane.normal, sign), plane.origin, maps);
      if (!exact) return null;
      exact.forEach((x, k) => { I[k] += x; });
      continue;
    }
    if (wholePatch(face, maps)) {
      if (!patchIntegrals(face, I)) return null;
      continue;
    }
    rest.add(face.id);
  }
  if (!rest.size) return { integrals: fromCentre(I), meshed: false };
  const { mesh, parameters, segments } = tessellateBrepWithParameters(brep, { segmentsPerQuarter }, rest), P = mesh.positions, ix = mesh.indices;
  let dropped = 0;
  const moments = new Map<Curve, Point>(), surfaces = new Map(brep.faces.map(f => [f.id, f.surface as Surface])), faces = indexById(brep.faces), squared = Array(11).fill(0) as number[], cubed = Array(11).fill(0) as number[];
  const point = (i: number): Point => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
  // (A face whose area is a millionth of the body's size squared — a sliver a Boolean left at a fillet's end, R10.5 —
  // that the checks below would turn down is taken by its flat triangles: its sag is below the volume's rounding, D100.)
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const v of brep.vertices) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], v.point[k]); hi[k] = Math.max(hi[k], v.point[k]); }
  const tinyArea = 1e-6 * ((hi[0] - lo[0]) ** 2 + (hi[1] - lo[1]) ** 2 + (hi[2] - lo[2]) ** 2);
  for (const face of mesh.faces) {
    const flat = Array(10).fill(0) as number[], tris: [number, number, number][] = [];
    for (let t = face.indexOffset; t < face.indexOffset + face.indexCount; t += 3) tris.push([ix[t], ix[t + 1], ix[t + 2]]);
    // Flat triangles: exact for planar faces (the rule integrates the degree-4 field exactly).
    let areaSum = 0;
    const cx = centre[0], cy = centre[1], cz = centre[2];
    const triAcc = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let ti = 0; ti < tris.length; ti++) {
      const tri = tris[ti], oa = tri[0] * 3, ob = tri[1] * 3, oc = tri[2] * 3;
      const ax = P[oa], ay = P[oa + 1], az = P[oa + 2];
      const bx = P[ob], by = P[ob + 1], bz = P[ob + 2];
      const cx0 = P[oc], cy0 = P[oc + 1], cz0 = P[oc + 2];
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx0 - ax, vy = cy0 - ay, vz = cz0 - az;
      const n0 = (uy * vz - uz * vy) / 2, n1 = (uz * vx - ux * vz) / 2, n2 = (ux * vy - uy * vx) / 2;
      triAcc.fill(0);
      for (let ri = 0; ri < RULE.length; ri++) {
        const r = RULE[ri], wa = r[0], wb = r[1], wc = r[2];
        accumulateLocalScalar(triAcc, (wa * ax + wb * bx + wc * cx0) - cx, (wa * ay + wb * by + wc * cy0) - cy, (wa * az + wb * bz + wc * cz0) - cz, n0, n1, n2, r[3]);
      }
      for (let k = 0; k < 10; k++) flat[k] += triAcc[k];
      areaSum += Math.hypot(n0, n1, n2);
    }
    // Curved: each vertex's (u, v) (from the tessellation, else inverted), the triangle mapped through the surface.
    let fp: FaceParameters | undefined = parameters.get(face.faceId);
    if (!fp) {
      const S = surfaces.get(face.faceId)!, invert = inverter(S), uv: XY[] = []; let hint: XY | null = null;
      let lost = false;
      for (let i = 0; i < face.vertexCount; i++) { const q = invert(point(face.vertexOffset + i), hint); if (!q) { lost = true; break; } uv.push(q); hint = q; }
      if (lost) { if (areaSum <= tinyArea) { flatInto(cubed, flat, areaSum); continue; } return null; }
      fp = { uv: uv as [number, number][], at: surfaceEvaluator(S), own: true };
    }
    const { uv, at } = fp, curved = Array(10).fill(0) as number[], curvedVec: Point = [0, 0, 0];
    const domain = fp.domain ? fp.domain.map(([a, b, c]) => [a + face.vertexOffset, b + face.vertexOffset, c + face.vertexOffset] as [number, number, number]) : tris;
    const uvArea = ([a, b, c]: readonly number[]) => { const qa = uv[a - face.vertexOffset], qb = uv[b - face.vertexOffset], qc = uv[c - face.vertexOffset]; return ((qb[0] - qa[0]) * (qc[1] - qa[1]) - (qb[1] - qa[1]) * (qc[0] - qa[0])) / 2; };
    let du = 0, dv = 0; for (const q of uv) { du = Math.max(du, Math.abs(q[0] - uv[0][0])); dv = Math.max(dv, Math.abs(q[1] - uv[0][1])); }
    const S = surfaces.get(face.faceId)!;
    const hu = 1e-6 * (du || 1), hv = 1e-6 * (dv || 1), dom = surfaceDomain(S);
    // Both derivative stencils and inversion must use the evaluator's coordinate system.
    // A cylinder frame uses arc length/height, not the NURBS knot domain: it runs free.
    const own = fp.own === true; sink.lu0 = own ? dom.u[0] : -Infinity; sink.lu1 = own ? dom.u[1] : Infinity; sink.lv0 = own ? dom.v[0] : -Infinity; sink.lv1 = own ? dom.v[1] : Infinity;
    sink.u0 = sink.lu0; sink.u1 = sink.lu1; sink.v0 = sink.lv0; sink.v1 = sink.lv1; sink.hu = hu; sink.hv = hv;
    sink.analytic = fp.analytic;
    const J = (u: number, v: number) => { if (fp.analytic) { const [du, dv] = fp.analytic.partials(u, v); return cross(du, dv); } const cu = stencilU(sink, u), cv = stencilV(sink, v); return cross(sub(at(cu + hu, v), at(cu - hu, v)), sub(at(u, cv + hv), at(u, cv - hv))); };
    // Which way the parameter map turns against the outward winding: from the face's largest triangle.
    let sigma = 0, best = 0;
    const off = face.vertexOffset;
    for (let ti = 0; ti < tris.length; ti++) {
      const t = tris[ti], oa = t[0] * 3, ob = t[1] * 3, oc = t[2] * 3;
      const ux = P[ob] - P[oa], uy = P[ob + 1] - P[oa + 1], uz = P[ob + 2] - P[oa + 2];
      const vx = P[oc] - P[oa], vy = P[oc + 1] - P[oa + 1], vz = P[oc + 2] - P[oa + 2];
      const ox = uy * vz - uz * vy, oy = uz * vx - ux * vz, oz = ux * vy - uy * vx;
      const l = Math.hypot(ox, oy, oz); if (!(l > best)) continue;
      const qa = uv[t[0] - off], qb = uv[t[1] - off], qc = uv[t[2] - off];
      const j = J((qa[0] + qb[0] + qc[0]) / 3, (qa[1] + qb[1] + qc[1]) / 3);
      const s0 = Math.sign(j[0] * ox + j[1] * oy + j[2] * oz) * Math.sign(uvArea(t));
      if (s0) { sigma = s0; best = l; }
    }
    if (!sigma) { if (areaSum <= tinyArea) { flatInto(cubed, flat, areaSum); continue; } return null; }
    // (The hottest loop of a curved body's mass: no callbacks or temporary vectors per point.)
    sink.at = at; sink.atInto = own && !fp.analytic ? surfaceEvaluatorInto(S) : null; sink.d1Into = own && !fp.analytic ? surfaceD1Into(S) : null; sink.hu = hu; sink.hv = hv; sink.sigma = sigma; sink.curved = curved; sink.vec = curvedVec; sink.area = 0; sink.signed = 0; sink.dropped = 0;
    // (A pole counts where the face reaches it: a ball's patch away from both poles — a corner blend's, D93 — is a plain
    // trimmed face.)
    const span = Math.max(du, dv, 1e-300), poles = polesOf(S).filter(q => uv.some(x => Math.abs(x[q.along === 0 ? 1 : 0] - q.at) <= 1e-9 * span)).map(q => q.point);
    const pole = poles.length > 0;
    // (Each domain triangle cut along the surface's knot lines first, so the rule never spans a knot: FRk8b, D167.)
    const us = own ? interiorKnots(S.knotsU, dom.u) : [], vs = own ? interiorKnots(S.knotsV, dom.v) : [];
    const spanSpec = own ? cellSpanSpec(S, dom, pole) : null;
    sink.us = us; sink.vs = vs; sink.spanSpec = spanSpec;
    for (let ti = 0; ti < domain.length; ti++) { const t = domain[ti]; cellTriangles(sink, uv[t[0] - off], uv[t[1] - off], uv[t[2] - off], us, vs, spanSpec); }
    // The surface over the domain and the flat triangles share the boundary samples: their areas differ by the
    // surface's sag inside the triangles alone, a few % at most at 8 segments a quarter. Coverage gone wrong
    // shows as much more. (Before the strips: those add the chord error, no small part of a thin face's area.)
    // (Where a domain triangle spans a wide turn — a cap about a sphere's pole, its trim round the whole turn of u in a few
    // samples — the surface over it bends from the flat triangle by more than a step's sag: the flat triangles of the same
    // domain cut in sixteen are the measure then. Coverage gone wrong still shows. L4 fuzz 171, D199.)
    // (Where the trims bow far from their chords in (u, v) — a plane cutting a ball a few hundredths from its pole, its
    // trim steep there in v — the domain itself covers much more than the face, and the strips take that off. Such a face
    // is held instead to its area with the strips, signed as the domain's own, against the flat triangles'. L4 fuzz
    // 20261025 case 24, D245.)
    let bowed = 0;
    if (!(Math.abs(sink.area - areaSum) <= 5e-2 * areaSum)) {
      const fine = finerFlatArea(at, uv, domain, off);
      if (!(Math.abs(sink.area - fine) <= 5e-2 * fine)) { if (areaSum <= tinyArea) { flatInto(cubed, flat, areaSum); continue; } bowed = Math.sign(sink.signed); }
    }
    // The curved strips between the domain's boundary chords and the edges, each integrated at once (`strip`).
    // (Not beside a surface's pole: there the parameters crowd and inversions are not to be trusted; such a face
    // keeps the square-of-the-step error, extrapolated as such.)
    // (Edges counted by position, not vertex index: a face's vertex list repeats points, and a chord counted
    // twice would add its strip twice.)
    const users = new Map<string, number>();
    // (Beside a pole: within a thousandth of the face's size of it, the same at every step, so that the parts
    // extrapolated keep one form of error.)
    let poleNear = 0;
    if (pole) { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < face.vertexCount; i++) for (let k = 0; k < 3; k++) { const x = P[(face.vertexOffset + i) * 3 + k]; if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x; } poleNear = 1e-3 * dist(hi, lo); }
    for (let t = 0; t < domain.length; t++) {
      const tri = domain[t], i = tri[0], j = tri[1], k = tri[2], qa = uv[i - off], qb = uv[j - off], qc = uv[k - off];
      // (A triangle with two corners at one point bounds nothing; one of three distinct points in a line — three samples
      // of a straight run of the boundary, left by the ear clipping — does: its two short chords are the edge's. D179.)
      if ((qb[0] - qa[0]) * (qc[1] - qa[1]) - (qb[1] - qa[1]) * (qc[0] - qa[0]) === 0) {
        const oi = i * 3, oj = j * 3, ok = k * 3;
        if ((P[oi] === P[oj] && P[oi + 1] === P[oj + 1] && P[oi + 2] === P[oj + 2])
          || (P[oj] === P[ok] && P[oj + 1] === P[ok + 1] && P[oj + 2] === P[ok + 2])
          || (P[ok] === P[oi] && P[ok + 1] === P[oi + 1] && P[ok + 2] === P[oi + 2])) continue;
        if ((qa[0] === qb[0] && qa[1] === qb[1]) || (qb[0] === qc[0] && qb[1] === qc[1]) || (qc[0] === qa[0] && qc[1] === qa[1])) continue;
      }
      for (let e = 0; e < 3; e++) {
        const ia = tri[e] * 3, ib = tri[e === 2 ? 0 : e + 1] * 3;
        _segA[0] = P[ia]; _segA[1] = P[ia + 1]; _segA[2] = P[ia + 2];
        _segB[0] = P[ib]; _segB[1] = P[ib + 1]; _segB[2] = P[ib + 2];
        const key = segmentKey(_segA, _segB);
        users.set(key, users.has(key) ? -1 : t * 3 + e);
      }
    }
    for (const [key, packed] of users) {
      if (packed < 0) continue;
      const seg = segments.get(key);
      if (!seg) continue;
      {
        const tIdx = (packed / 3) | 0, eIdx = packed - tIdx * 3;
        const tri = domain[tIdx], a = tri[eIdx], b = tri[eIdx === 2 ? 0 : eIdx + 1];
        // (The segment's parameters in the direction a → b.)
        const pa = point(a), fromA = seg.from[0] === pa[0] && seg.from[1] === pa[1] && seg.from[2] === pa[2];
        sink.ev = curveEvaluator(seg.curve); sink.d1 = safeCurveD1Evaluator(seg.curve); sink.curveKnots = seg.curve.knots;
        // (Beside a pole the strips stay out, their chord error extrapolated; the ribbon to the edge is no step's error,
        // and goes in alone: the facet rims about an exact ball, D184. Only beside it: a chord farther from the pole than
        // a thousandth of the face's size is inverted as well as on any face, and takes its strip. Without them, a cone's
        // long trims kept their whole chord error, its square still 6e-6 of the volume after the extrapolation: L4 fuzz
        // 93, D192. That distance is the step's own no more: a chord within four of its lengths, as D192 had it, took its
        // strip at 16 segments a quarter and not at 8, and the extrapolation took the jump for the square of the step's
        // error, 2400 e off: L4 fuzz 65, D198.)
        if (pole && besidePole(pa, point(b), poles, poleNear)) {
          if (!strip(sink, uv[a - off], uv[b - off], fromA ? seg.tFrom : seg.tTo, fromA ? seg.tTo : seg.tFrom, true)) {
            ribbonOnly(sink, uv[a - off], uv[b - off], fromA ? seg.tFrom : seg.tTo, fromA ? seg.tTo : seg.tFrom);
          }
        } else {
          strip(sink, uv[a - off], uv[b - off], fromA ? seg.tFrom : seg.tTo, fromA ? seg.tTo : seg.tFrom);
        }
      }
    }
    // Its vector area (∫ n dA) against the exact one, ½∮ x × dx along its edges: coverage or orientation gone
    // wrong shows as a large part of its area. (Beside a pole, without strips, the chords' sag is in it too.)
    // A face whose trims left a strip unintegrated (an edge's point off the domain — across a seam — or not to be
    // inverted) is held to its vector area to 1e-9 instead: what the strip would have added shows there, and a face
    // that does not hold sends the B-rep to the tessellation's route, said by its method (FRk8b, D167: never dropped
    // silently. Over the conformance cases, 8 faces drop strips, all within 7e-11).
    const exact = boundaryVectorArea(faces.get(face.faceId)!, maps, moments), vecOff = dist(curvedVec, exact);
    if (!(vecOff <= (sink.dropped ? 1e-9 : 5e-2) * areaSum)) { if (areaSum <= tinyArea) { flatInto(cubed, flat, areaSum); continue; } return null; }
    if (bowed && !(Math.abs(bowed * sink.signed - areaSum) <= 5e-2 * areaSum)) return null;
    // (A face whose surface has a pole keeps an error falling with the square of the step beside it; the
    // others, their trims' strips integrated, with its cube: their parts are extrapolated apart.)
    dropped += sink.dropped;
    const part = pole ? squared : cubed;
    curved.forEach((x, k) => { part[k] += x; });
    const sphericalArea = sphericalAreas?.get(face.faceId);
    if (sphericalArea === undefined) part[10] += Math.abs(sink.signed);
    else I[10] += sphericalArea;
  }
  return { integrals: fromCentre(I.map((x, k) => x + squared[k] + cubed[k])), meshed: true, squared: fromCentre(squared), cubed: fromCentre(cubed), dropped };
}

/** The flat area of a face's domain triangles, each cut in sixteen (four along each side) and mapped onto the surface. */
function finerFlatArea(at: (u: number, v: number) => Point, uv: readonly XY[], domain: readonly (readonly number[])[], off: number): number {
  let area = 0;
  for (const t of domain) {
    const qa = uv[t[0] - off], qb = uv[t[1] - off], qc = uv[t[2] - off], n = 4, row: Point[][] = [];
    for (let i = 0; i <= n; i++) { const r: Point[] = []; for (let j = 0; i + j <= n; j++) { const a = (n - i - j) / n, b = i / n, c = j / n; r.push(at(a * qa[0] + b * qb[0] + c * qc[0], a * qa[1] + b * qb[1] + c * qc[1])); } row.push(r); }
    for (let i = 0; i < n; i++) for (let j = 0; i + j < n; j++) {
      area += Math.hypot(...cross(sub(row[i + 1][j], row[i][j]), sub(row[i][j + 1], row[i][j]))) / 2;
      if (i + j + 1 < n) area += Math.hypot(...cross(sub(row[i + 1][j + 1], row[i + 1][j]), sub(row[i][j + 1], row[i + 1][j]))) / 2;
    }
  }
  return area;
}
/** Whether chord a → b passes within `near` of one of `poles` (points). */
function besidePole(a: Point, b: Point, poles: readonly Point[], near: number): boolean {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], l2 = dx * dx + dy * dy + dz * dz;
  for (const P of poles) {
    const t = l2 > 0 ? clamp(((P[0] - a[0]) * dx + (P[1] - a[1]) * dy + (P[2] - a[2]) * dz) / l2, 0, 1) : 0;
    if (Math.hypot(a[0] + t * dx - P[0], a[1] + t * dy - P[1], a[2] + t * dz - P[2]) <= near) return true;
  }
  return false;
}
/** A face's flat triangles' integrals (and area) into a part of the sum. */
function flatInto(part: number[], flat: readonly number[], area: number): void { for (let k = 0; k < 10; k++) part[k] += flat[k]; part[10] += area; }
/** A facet patch's ten integrals and area by the faces' common field F·N, the triangle rule exact for it (degree 4). */
const fieldPoint: Point = [0, 0, 0], fieldNormal: Point = [0, 0, 0];
function facetFieldIntegrals(f: FacetPatch, sign: 1 | -1, I: number[]): void {
  const P = f.positions, X = f.indices;
  for (let t = 0; t < X.length; t += 3) {
    const a = 3 * X[t], b = 3 * X[t + 1], c = 3 * X[t + 2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    fieldNormal[0] = sign * (uy * vz - uz * vy) / 2; fieldNormal[1] = sign * (uz * vx - ux * vz) / 2; fieldNormal[2] = sign * (ux * vy - uy * vx) / 2;
    for (const [wa, wb, wc, w] of RULE) {
      fieldPoint[0] = wa * P[a] + wb * P[b] + wc * P[c]; fieldPoint[1] = wa * P[a + 1] + wb * P[b + 1] + wc * P[c + 1]; fieldPoint[2] = wa * P[a + 2] + wb * P[b + 2] + wc * P[c + 2];
      accumulate(I, fieldPoint, fieldNormal, w);
    }
    I[10] += len(fieldNormal);
  }
}
/** A face's vector area ∫ n dA (outward) from its boundary alone: ½∮ x × dx along each coedge's exact curve. */
function boundaryVectorArea(face: BrepFace, maps: Maps, moments: Map<Curve, Point>): Point {
  const out: Point = [0, 0, 0];
  for (const loopId of face.loops) for (const cid of maps.loops.get(loopId)!.coedges) {
    const co = maps.coedges.get(cid)!, v = curveMoment(maps.edges.get(co.edge)!.curve, moments), sense = senseSign(co.sense);
    out[0] += v[0] * sense; out[1] += v[1] * sense; out[2] += v[2] * sense;
  }
  return out;
}
/** ½∫ x × x′ dt along a curve (forward), once per curve in `moments`: each edge bounds two faces. */
function curveMoment(curve: Curve, moments: Map<Curve, Point>): Point {
  let out = moments.get(curve);
  if (out) return out;
  out = [0, 0, 0];
  const [t0, t1] = curveDomain(curve), d1 = safeCurveD1Evaluator(curve);
  const knots = [t0, ...curve.knots.filter(k => k > t0 && k < t1), t1].filter((k, i, all) => i === 0 || k > all[i - 1]);
  const spanEps = 1e-14 * Math.max(1, Math.abs(t0), Math.abs(t1));
  // (x × x′ on a polynomial span is a polynomial of degree 2p − 1: 4 points are exact up to cubics.)
  const G = curve.degree <= 3 && curve.weights.every(w => w === 1) ? G4 : G12;
  for (let k = 0; k + 1 < knots.length; k++) {
    const a = knots[k], b = knots[k + 1];
    if (!(b - a > spanEps)) continue;
    for (let g = 0; g < G.x.length; g++) {
      const u = a + (b - a) * G.x[g];
      if (!(u > a && u < b)) continue;
      const { point: x, derivative: d } = d1(u), w = (b - a) * G.w[g] / 2;
      out[0] += (x[1] * d[2] - x[2] * d[1]) * w; out[1] += (x[2] * d[0] - x[0] * d[2]) * w; out[2] += (cross2(x, d)) * w;
    }
  }
  moments.set(curve, out);
  return out;
}

/**
 * Where a face's integrals over its parameter domain go (one face at a time): its surface `at`, the steps for
 * its derivatives, the orientation `sigma`, the integrals, its vector area and area; for its trims' strips the
 * edge's evaluators `ev` (points) and `d1` (with derivatives).
 */
const sink = { at: null as unknown as (u: number, v: number) => Point, atInto: null as ((u: number, v: number, out: Float64Array | number[]) => void) | null, d1Into: null as ((u: number, v: number, out: Float64Array | number[]) => boolean) | null, analytic: undefined as FaceParameters['analytic'], us: [] as readonly number[], vs: [] as readonly number[], spanSpec: null as CellSpanSpec | null, hu: 0, hv: 0, u0: 0, u1: 1, v0: 0, v1: 1, lu0: 0, lu1: 1, lv0: 0, lv1: 1, dropped: 0, sigma: 1, curved: [] as number[], vec: [0, 0, 0] as Point, area: 0, signed: 0,
  ev: null as unknown as (t: number) => Point, d1: null as unknown as (t: number) => CurveD1Result, curveKnots: [] as readonly number[] };
/**
 * Where a derivative's central difference about u is taken: u itself, else (u within a step of its domain's edge — a
 * trimmed face's mesh reaches it) a step inside, so the stencil stays on the surface. The shift moves the derivative
 * by at most a step's curvature (1e-6 of the face's span), on a band a step wide. (u outside the domain — a surface
 * evaluated round its seam — is left as it is. Unbounded frame coordinates are never shifted.)
 */
function stencilU(s: typeof sink, u: number): number { return u >= s.u0 && u - s.hu < s.u0 ? s.u0 + s.hu : u <= s.u1 && u + s.hu > s.u1 ? s.u1 - s.hu : u; }
function stencilV(s: typeof sink, v: number): number { return v >= s.v0 && v - s.hv < s.v0 ? s.v0 + s.hv : v <= s.v1 && v + s.hv > s.v1 ? s.v1 - s.hv : v; }
/** A knot vector's distinct knots strictly inside a domain. */
function interiorKnots(knots: readonly number[], range: readonly number[]): number[] {
  const out: number[] = [];
  for (const k of knots) if (k > range[0] && k < range[1] && (!out.length || k > out[out.length - 1])) out.push(k);
  return out;
}
/** A convex (u, v) polygon cut by the line where coordinate `axis` is k: the parts below and above it, each convex, in the polygon's turn. */
function cutPolygon(P: readonly XY[], axis: 0 | 1, k: number): [XY[], XY[]] {
  const below: XY[] = [], above: XY[] = [];
  for (let i = 0; i < P.length; i++) {
    const a = P[i], b = P[(i + 1) % P.length], da = a[axis] - k, db = b[axis] - k;
    if (da <= 0) below.push(a);
    if (da >= 0) above.push(a);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
      const t = da / (da - db), x: XY = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
      below.push(x); above.push(x);
    }
  }
  return [below, above];
}
/** The polygons' parts between each pair of knot lines along `axis` (lines outside a polygon leave it whole). */
function cutAlong(pieces: XY[][], axis: 0 | 1, knots: readonly number[]): XY[][] {
  for (const k of knots) {
    const next: XY[][] = [];
    for (const P of pieces) {
      let lo = Infinity, hi = -Infinity;
      for (const q of P) { if (q[axis] < lo) lo = q[axis]; if (q[axis] > hi) hi = q[axis]; }
      if (!(k > lo && k < hi)) { next.push(P); continue; }
      const [a, b] = cutPolygon(P, axis, k);
      if (a.length >= 3) next.push(a);
      if (b.length >= 3) next.push(b);
    }
    pieces = next;
  }
  return pieces;
}
interface CellSpanSpec {
  readonly uEdges: readonly number[];
  readonly vEdges: readonly number[];
  readonly fracU: number;
  readonly fracV: number;
  readonly requireBoth: boolean;
}
/**
 * Maximum parameter-span fractions inside one knot span before `cellTriangles` bisects a domain triangle.
 * Singly-rational spans (e.g. revolved cones where zero cross-axis curvature omits grid rings so pole fan triangles
 * span a full 90° quarter in u) cannot be resolved to 1e-8 by a single 16-point polynomial triangle rule; on
 * doubly-rational surfaces, thin pole-cap strips already refined along the transverse axis need no splitting unless
 * coarse in both directions.
 */
function cellSpanSpec(S: Surface, dom: { readonly u: readonly [number, number]; readonly v: readonly [number, number] }, pole: boolean): CellSpanSpec | null {
  const W = S.weights, nu = W.length, nv = W[0].length;
  let rationalU = false, rationalV = false, wMin = Infinity, wMax = -Infinity;
  for (let i = 0; i < nu; i++) {
    const row = W[i];
    for (let j = 0; j < nv; j++) {
      const w = row[j];
      if (w < wMin) wMin = w;
      if (w > wMax) wMax = w;
      if (i > 0 && w !== W[0][j]) rationalU = true;
      if (j > 0 && w !== row[0]) rationalV = true;
    }
  }
  const wRatio = wMin > 0 ? wMax / wMin : Infinity;
  const ratFrac = wRatio > 8 ? 0.0625 : wRatio > 2 ? 0.125 : 0.25;
  const fracU = rationalU ? ratFrac : (pole && S.degreeU > 1) ? 0.5 : Infinity;
  const fracV = rationalV ? ratFrac : (pole && S.degreeV > 1) ? 0.5 : Infinity;
  if (!(fracU < Infinity || fracV < Infinity)) return null;
  return { uEdges: spans(S.knotsU, dom.u), vEdges: spans(S.knotsV, dom.v), fracU, fracV, requireBoth: rationalU && rationalV };
}
/** Width of the knot span containing parameter `x` within monotonic `edges`. */
function knotSpanWidth(edges: readonly number[], x: number): number {
  let lo = 0, hi = edges.length - 2;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (x > edges[mid + 1]) lo = mid + 1;
    else hi = mid;
  }
  return edges[lo + 1] - edges[lo];
}
/**
 * A domain triangle integrated cell by cell (FRk8b, D167): cut along the surface's knot lines, each convex piece fanned
 * into triangles, so the 16-point rule runs within one polynomial span. A triangle across several knot spans of a fitted
 * flank (a bevel gear's) had the rule straddle the spans' breaks: its integrals moved by 1–2 % with the tessellation.
 * (Each piece split in four besides changed the bevel pair by 1e-11 at twice the time: not done.)
 * Wide rational or pole triangles inside a knot span are bisected along their widest normalized axis so the degree-8
 * rule resolves rational denominators accurately without slowing down normal polynomial or finely meshed faces.
 */
function cellTriangles(s: typeof sink, qa: XY, qb: XY, qc: XY, us: readonly number[], vs: readonly number[], spec: CellSpanSpec | null = null): void {
  const pieces = cutAlong(cutAlong([[qa, qb, qc]], 0, us), 1, vs);
  if (pieces.length === 1) { integrateCellTriangle(s, qa[0], qa[1], qb[0], qb[1], qc[0], qc[1], spec); return; }
  // (A knot line through a vertex, to rounding, leaves a sliver of no area there: left out. Its rule's points, at the
  // domain's edge, could fall an ulp outside it.)
  const whole = Math.abs((qb[0] - qa[0]) * (qc[1] - qa[1]) - (qb[1] - qa[1]) * (qc[0] - qa[0]));
  for (const P of pieces) for (let i = 1; i + 1 < P.length; i++) {
    const a = P[0], b = P[i], c = P[i + 1];
    if (Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) > 1e-12 * whole) integrateCellTriangle(s, a[0], a[1], b[0], b[1], c[0], c[1], spec);
  }
}
/** Integrate one knot-clipped triangle piece, subdividing if it exceeds `spec`'s span thresholds. */
function integrateCellTriangle(s: typeof sink, ax: number, ay: number, bx: number, by: number, cx: number, cy: number, spec: CellSpanSpec | null): void {
  if ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax) === 0) return;
  if (!spec) { triangleScalar(s, ax, ay, bx, by, cx, cy); return; }
  const maxU = spec.fracU < Infinity ? spec.fracU * knotSpanWidth(spec.uEdges, (ax + bx + cx) / 3) : Infinity;
  const maxV = spec.fracV < Infinity ? spec.fracV * knotSpanWidth(spec.vEdges, (ay + by + cy) / 3) : Infinity;
  if (!(maxU < Infinity || maxV < Infinity)) { triangleScalar(s, ax, ay, bx, by, cx, cy); return; }
  if (spec.requireBoth) {
    const du = Math.max(ax, bx, cx) - Math.min(ax, bx, cx), dv = Math.max(ay, by, cy) - Math.min(ay, by, cy);
    if (du <= maxU || dv <= maxV) { triangleScalar(s, ax, ay, bx, by, cx, cy); return; }
  }
  bisectTriangle(s, ax, ay, bx, by, cx, cy, maxU, maxV, 8);
}
/** Recursively bisect a domain triangle along its widest normalized edge until within `(maxU, maxV)` or depth 0. */
function bisectTriangle(s: typeof sink, ax: number, ay: number, bx: number, by: number, cx: number, cy: number, maxU: number, maxV: number, depth: number): void {
  const minU = Math.min(ax, bx, cx), maxTriU = Math.max(ax, bx, cx);
  const minV = Math.min(ay, by, cy), maxTriV = Math.max(ay, by, cy);
  if (depth <= 0 || (maxTriU - minU <= maxU && maxTriV - minV <= maxV)) {
    triangleScalar(s, ax, ay, bx, by, cx, cy);
    return;
  }
  const s0 = Math.max(maxU < Infinity ? Math.abs(ax - bx) / maxU : 0, maxV < Infinity ? Math.abs(ay - by) / maxV : 0);
  const s1 = Math.max(maxU < Infinity ? Math.abs(bx - cx) / maxU : 0, maxV < Infinity ? Math.abs(by - cy) / maxV : 0);
  const s2 = Math.max(maxU < Infinity ? Math.abs(cx - ax) / maxU : 0, maxV < Infinity ? Math.abs(cy - ay) / maxV : 0);
  if (s0 >= s1 && s0 >= s2) {
    const mx = (ax + bx) * 0.5, my = (ay + by) * 0.5;
    bisectTriangle(s, ax, ay, mx, my, cx, cy, maxU, maxV, depth - 1);
    bisectTriangle(s, mx, my, bx, by, cx, cy, maxU, maxV, depth - 1);
  } else if (s1 >= s2) {
    const mx = (bx + cx) * 0.5, my = (by + cy) * 0.5;
    bisectTriangle(s, ax, ay, bx, by, mx, my, maxU, maxV, depth - 1);
    bisectTriangle(s, ax, ay, mx, my, cx, cy, maxU, maxV, depth - 1);
  } else {
    const mx = (cx + ax) * 0.5, my = (cy + ay) * 0.5;
    bisectTriangle(s, ax, ay, bx, by, mx, my, maxU, maxV, depth - 1);
    bisectTriangle(s, mx, my, bx, by, cx, cy, maxU, maxV, depth - 1);
  }
}
/** One triangle of the domain (signed by its (u, v) orientation) integrated by the 16-point rule. */
function triangleScalar(s: typeof sink, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): void {
  const area = ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / 2;
  if (area === 0) return;
  for (let ri = 0; ri < RULE.length; ri++) {
    const r = RULE[ri], wa = r[0], wb = r[1], wc = r[2];
    surfacePoint(s, wa * ax + wb * bx + wc * cx, wa * ay + wb * by + wc * cy, r[3] * area * s.sigma, s.curved, s.vec);
  }
}
/**
 * The surface at (u, v) with weight k (its (u, v) area times the rule's weight, signed outward by sigma) into the
 * integrals I and vector area vec, and its share of the area (`area` unsigned; `signed` by k, so that a strip inside its
 * chord takes off). (The hottest loop of a curved body's mass: no callbacks or temporary vectors per point.)
 */
function surfacePoint(s: typeof sink, u: number, v: number, k: number, I: number[], vec: Point): void {
  const hu = s.hu, hv = s.hv;
  if (s.analytic) {
    const [du, dv] = s.analytic.partials(u, v);
    const n0 = du[1] * dv[2] - du[2] * dv[1], n1 = du[2] * dv[0] - du[0] * dv[2], n2 = cross2(du, dv);
    const p = s.at(u, v);
    accumulateLocalScalar(I, p[0] - centre[0], p[1] - centre[1], p[2] - centre[2], n0, n1, n2, k);
    const a = Math.hypot(n0, n1, n2);
    vec[0] += n0 * k; vec[1] += n1 * k; vec[2] += n2 * k; s.area += a * Math.abs(k); s.signed += a * k;
    return;
  }
  const d1Into = s.d1Into;
  let px: number, py: number, pz: number, ux: number, uy: number, uz: number, vx: number, vy: number, vz: number;
  if (d1Into && u >= s.u0 && u <= s.u1 && v >= s.v0 && v <= s.v1 && d1Into(u, v, _spD1)) {
    px = _spD1[0]; py = _spD1[1]; pz = _spD1[2];
    ux = _spD1[3]; uy = _spD1[4]; uz = _spD1[5];
    vx = _spD1[6]; vy = _spD1[7]; vz = _spD1[8];
  } else {
    // (The point itself between the two stencils: each of its parameters then repeats the call before, and the evaluator
    // keeps that basis. K13, D244.)
    const cu = stencilU(s, u), cv = stencilV(s, v), su = 2 * hu, sv = 2 * hv;
    const atInto = s.atInto;
    if (atInto) {
      atInto(cu + hu, v, _spu); atInto(cu - hu, v, _smu); atInto(u, v, _sp0); atInto(u, cv + hv, _spv); atInto(u, cv - hv, _smv);
      px = _sp0[0]; py = _sp0[1]; pz = _sp0[2];
      ux = (_spu[0] - _smu[0]) / su; uy = (_spu[1] - _smu[1]) / su; uz = (_spu[2] - _smu[2]) / su;
      vx = (_spv[0] - _smv[0]) / sv; vy = (_spv[1] - _smv[1]) / sv; vz = (_spv[2] - _smv[2]) / sv;
    } else {
      const at = s.at, pu = at(cu + hu, v), mu = at(cu - hu, v), p = at(u, v), pv = at(u, cv + hv), mv = at(u, cv - hv);
      px = p[0]; py = p[1]; pz = p[2];
      ux = (pu[0] - mu[0]) / su; uy = (pu[1] - mu[1]) / su; uz = (pu[2] - mu[2]) / su;
      vx = (pv[0] - mv[0]) / sv; vy = (pv[1] - mv[1]) / sv; vz = (pv[2] - mv[2]) / sv;
    }
  }
  // The mesh is wound outward throughout: sigma times the signed (u, v) area is outward.
  const n0 = uy * vz - uz * vy, n1 = uz * vx - ux * vz, n2 = ux * vy - uy * vx;
  accumulateLocalScalar(I, px - centre[0], py - centre[1], pz - centre[2], n0, n1, n2, k);
  const a = Math.hypot(n0, n1, n2);
  vec[0] += n0 * k; vec[1] += n1 * k; vec[2] += n2 * k; s.area += a * Math.abs(k); s.signed += a * k;
}
// (A strip's edge parameters and their derivatives at the t nodes, and its integrals before they are kept.)
const ST = gauss(8), SS = gauss(4), PROBES = [0.5, 0.25, 0.75], stripC = new Float64Array(16), stripD = new Float64Array(16), stripI = Array(10).fill(0) as number[], stripVec: Point = [0, 0, 0];
// (At each t node: the edge's point E and the surface curve's tangent P′ = Su C′u + Sv C′v, for the ribbon from P to E; D177.)
const stripE = new Float64Array(24), stripT = new Float64Array(24), ribbonN: Point = [0, 0, 0], ribbonM: Point = [0, 0, 0];
/**
 * The strip between the domain's boundary chord p → q (in the domain's orientation) and the edge it stands for
 * (parameters tp → tq), integrated at once: ruled from the chord L(t) to the edge's parameters C(t) on the
 * surface, Φ(t, s) = L + s (C − L), by Gauss–Legendre (8 × 4: the strip is thin, its integrand smooth). The
 * Jacobian's sign adds what lies outside the chord and takes off what lies inside. An edge point that cannot be
 * put on the surface, or lands far off its chord (a seam), drops the strip, counted (`dropped`): the face's
 * vector-area check then holds it to 1e-9.
 */
/** Distinct interior curve knots mapped to normalized chord parameter `t ∈ (0, 1)` so Gauss–Legendre never straddles C⁰/G¹ curve knots. */
function stripSpanBreaks(knots: readonly number[], tp: number, tq: number): number[] {
  const span = tq - tp;
  if (!(Math.abs(span) > 0) || knots.length < 2) return [0, 1];
  const fwd = span > 0, lo = fwd ? tp : tq, hi = fwd ? tq : tp;
  const eps = 1e-12 * Math.max(1, Math.abs(lo), Math.abs(hi));
  const breaks = [0];
  let prev = NaN;
  for (let i = fwd ? 0 : knots.length - 1; i >= 0 && i < knots.length; i += fwd ? 1 : -1) {
    const k = knots[i];
    if (!Number.isFinite(k) || (fwd ? k <= lo + eps : k >= hi - eps)) continue;
    if (fwd ? k >= hi - eps : k <= lo + eps) break;
    if (Math.abs(k - prev) <= eps) continue;
    prev = k;
    const u = (k - tp) / span;
    if (u > breaks[breaks.length - 1] + 1e-14 && u < 1 - 1e-14) breaks.push(u);
  }
  breaks.push(1);
  return breaks;
}
function addRibbon(s: typeof sink, P: Point, gx: number, gy: number, gz: number, tx: number, ty: number, tz: number, w: number): void {
  ribbonN[0] = ty * gz - tz * gy; ribbonN[1] = tz * gx - tx * gz; ribbonN[2] = tx * gy - ty * gx;
  ribbonM[0] = P[0] + gx / 2; ribbonM[1] = P[1] + gy / 2; ribbonM[2] = P[2] + gz / 2;
  accumulate(stripI, ribbonM, ribbonN, w);
  stripVec[0] += ribbonN[0] * w; stripVec[1] += ribbonN[1] * w; stripVec[2] += ribbonN[2] * w; s.area += len(ribbonN) * Math.abs(w);
}
function strip(s: typeof sink, p: XY, q: XY, tp: number, tq: number, fallbackOnDrop = false, depth = 0): boolean {
  const fail = (): false => { if (!fallbackOnDrop) s.dropped++; return false; };
  const ex = q[0] - p[0], ey = q[1] - p[1], chord2 = ex * ex + ey * ey;
  if (!(chord2 > 0)) return true;
  // Subdivide a strongly bowed boundary chord in (u, v) using the exact geometric identity:
  // Strip(p->q, C[tp,tq]) = Tri(p, M, q) + Strip(p->M, C[tp,tm]) + Strip(M->q, C[tm,tq]).
  const trySubdivide = (): boolean => {
    // Never subdivide beside a surface pole (`fallbackOnDrop` routes cleanly to `ribbonOnly`, preserving Richardson error order),
    // and guard against periodic seam jumps by requiring `midUV` to stay strictly within the chord neighborhood and shrink both halves.
    if (depth >= 3 || (depth === 0 && fallbackOnDrop)) return false;
    const tm = 0.5 * (tp + tq);
    const mx = 0.5 * (p[0] + q[0]), my = 0.5 * (p[1] + q[1]);
    let midUV: XY | null, eMid: Point;
    try { eMid = s.ev(tm); midUV = nearUV(s, eMid, [mx, my]); } catch { return false; }
    if (!midUV) return false;
    if (midUV[0] < s.lu0 || midUV[0] > s.lu1 || midUV[1] < s.lv0 || midUV[1] > s.lv1) return false;
    const dmx = midUV[0] - mx, dmy = midUV[1] - my;
    if (dmx * dmx + dmy * dmy > chord2) return false;
    const d1x = midUV[0] - p[0], d1y = midUV[1] - p[1];
    const d2x = q[0] - midUV[0], d2y = q[1] - midUV[1];
    if (d1x * d1x + d1y * d1y >= 0.85 * chord2 || d2x * d2x + d2y * d2y >= 0.85 * chord2) return false;
    const surfMid = s.at(midUV[0], midUV[1]);
    if (dist(surfMid, eMid) > 1e-6 * (1 + Math.abs(eMid[0]) + Math.abs(eMid[1]) + Math.abs(eMid[2]))) return false;
    const savedI = s.curved.slice(), savedVec: Point = [s.vec[0], s.vec[1], s.vec[2]], savedArea = s.area, savedSigned = s.signed;
    const ok1 = strip(s, p, midUV, tp, tm, true, depth + 1);
    const ok2 = ok1 && strip(s, midUV, q, tm, tq, true, depth + 1);
    if (!ok2) {
      for (let k = 0; k < 10; k++) s.curved[k] = savedI[k];
      s.vec[0] = savedVec[0]; s.vec[1] = savedVec[1]; s.vec[2] = savedVec[2];
      s.area = savedArea; s.signed = savedSigned;
      return false;
    }
    cellTriangles(s, p, midUV, q, s.us, s.vs, s.spanSpec);
    return true;
  };
  const breaks = stripSpanBreaks(s.curveKnots, tp, tq);
  // An edge straight in (u, v) to rounding (a circle about a cylinder's axis, a ruling) leaves no strip. (Its
  // points only: the probes can fall on a circle's C0 knots, where it has no derivative.)
  // (Straight in (u, v) but off the surface — a facet mesh's chord against an exact wall — it still has its ribbon: the
  // strip is taken, its own part nil. D179.)
  let straight = true;
  for (let bi = 0; bi + 1 < breaks.length && straight; bi++) {
    const ta = breaks[bi], dt = breaks[bi + 1] - ta;
    for (let pi = bi > 0 ? -1 : 0; pi < PROBES.length; pi++) {
      const t = pi < 0 ? ta : ta + dt * PROBES[pi], l0 = p[0] + ex * t, l1 = p[1] + ey * t;
      let c: XY | null, E: Point; try { E = s.ev(tp + (tq - tp) * t); c = nearUV(s, E, [l0, l1]); } catch { return fail(); }
      if (!c) return fail();
      const off = ex * (c[1] - l1) - ey * (c[0] - l0);
      if (off * off > 1e-24 * chord2 * chord2 || dist(E, s.at(c[0], c[1])) > 1e-12 * (1 + Math.abs(E[0]) + Math.abs(E[1]) + Math.abs(E[2]))) { straight = false; break; }
    }
  }
  if (straight) return true;
  stripI.fill(0); stripVec[0] = stripVec[1] = stripVec[2] = 0;
  const area = s.area, signed = s.signed;
  const rollbackFail = (): false => { s.area = area; s.signed = signed; return fail(); };
  for (let bi = 0; bi + 1 < breaks.length; bi++) {
    const ta = breaks[bi], dt = breaks[bi + 1] - ta;
    if (!(dt > 1e-14)) continue;
    for (let i = 0; i < 8; i++) {
      const t = ta + dt * ST.x[i], l0 = p[0] + ex * t, l1 = p[1] + ey * t;
      let c: XY | null, E: Point, dE: Point;
      try { ({ point: E, derivative: dE } = s.d1(tp + (tq - tp) * t)); c = nearUV(s, E, [l0, l1]); } catch { return rollbackFail(); }
      if (!c) return rollbackFail();
      const off = ex * (c[1] - l1) - ey * (c[0] - l0);
      if (off * off > 0.25 * chord2 * chord2) { s.area = area; s.signed = signed; return trySubdivide() ? true : fail(); }
      if (s.analytic) {
        try {
          const dc = s.analytic.projectDerivative(E, dE), [su, sv] = s.analytic.partials(c[0], c[1]), d0 = dc[0] * (tq - tp), d1 = dc[1] * (tq - tp);
          stripC[2 * i] = c[0]; stripC[2 * i + 1] = c[1]; stripD[2 * i] = d0; stripD[2 * i + 1] = d1;
          stripE[3 * i] = E[0]; stripE[3 * i + 1] = E[1]; stripE[3 * i + 2] = E[2];
          stripT[3 * i] = su[0] * d0 + sv[0] * d1; stripT[3 * i + 1] = su[1] * d0 + sv[1] * d1; stripT[3 * i + 2] = su[2] * d0 + sv[2] * d1;
        } catch { return rollbackFail(); }
        continue;
      }
      // C′(t) from the surface's tangents there: dE/dt = Su du + Sv dv (least squares).
      let Su: Point, Sv: Point;
      try { const cu = stencilU(s, c[0]), cv = stencilV(s, c[1]), pu = s.at(cu + s.hu, c[1]), mu = s.at(cu - s.hu, c[1]), pv = s.at(c[0], cv + s.hv), mv = s.at(c[0], cv - s.hv); Su = sub(pu, mu); Sv = sub(pv, mv); } catch { return rollbackFail(); }
      Su = [Su[0] / (2 * s.hu), Su[1] / (2 * s.hu), Su[2] / (2 * s.hu)]; Sv = [Sv[0] / (2 * s.hv), Sv[1] / (2 * s.hv), Sv[2] / (2 * s.hv)];
      const g11 = lenSq(Su), g12 = dot(Su, Sv), g22 = lenSq(Sv), det = g11 * g22 - g12 * g12, r1 = dot(Su, dE) * (tq - tp), r2 = dot(Sv, dE) * (tq - tp);
      if (!(Math.abs(det) > 0)) return rollbackFail();
      const d0 = (r1 * g22 - r2 * g12) / det, d1 = (g11 * r2 - g12 * r1) / det;
      stripC[2 * i] = c[0]; stripC[2 * i + 1] = c[1]; stripD[2 * i] = d0; stripD[2 * i + 1] = d1;
      stripE[3 * i] = E[0]; stripE[3 * i + 1] = E[1]; stripE[3 * i + 2] = E[2];
      stripT[3 * i] = Su[0] * d0 + Sv[0] * d1; stripT[3 * i + 1] = Su[1] * d0 + Sv[1] * d1; stripT[3 * i + 2] = Su[2] * d0 + Sv[2] * d1;
    }
    try {
      for (let i = 0; i < 8; i++) {
        const t = ta + dt * ST.x[i], l0 = p[0] + ex * t, l1 = p[1] + ey * t, c0 = stripC[2 * i], c1 = stripC[2 * i + 1], d0 = stripD[2 * i], d1 = stripD[2 * i + 1];
        const wt = ST.w[i] * dt;
        for (let j = 0; j < 4; j++) {
          // ∂Φ/∂t = L′ + s (C′ − L′), ∂Φ/∂s = C − L; the strip's area element is −det (chord left to right).
          const f = SS.x[j], at0 = ex + f * (d0 - ex), at1 = ey + f * (d1 - ey), as0 = c0 - l0, as1 = c1 - l1;
          surfacePoint(s, l0 + f * as0, l1 + f * as1, -(at0 * as1 - at1 * as0) * wt * SS.w[j] * s.sigma, stripI, stripVec);
        }
        // The ribbon from the surface's point P = S(C) out to the edge's own point E: the edge lies off the surface by
        // its fit (a plane's cut through a cylinder, 2e-8 mm), and the neighbouring face is integrated up to E. The
        // strip continued, Y(t, s) = P + s (E − P), to first order in E − P: F(P + g/2)·(P′ × g), oriented as the strip.
        // (Without it the body's surface has that gap and its volume the flux through it: the V notch's 1.4e-11, D177.)
        const P = s.at(c0, c1);
        addRibbon(s, P, stripE[3 * i] - P[0], stripE[3 * i + 1] - P[1], stripE[3 * i + 2] - P[2], stripT[3 * i], stripT[3 * i + 1], stripT[3 * i + 2], -wt * s.sigma);
      }
    } catch { return rollbackFail(); }
  }
  for (let k = 0; k < 10; k++) s.curved[k] += stripI[k];
  s.vec[0] += stripVec[0]; s.vec[1] += stripVec[1]; s.vec[2] += stripVec[2];
  return true;
}
/**
 * The ribbon alone (D184), for a chord beside a surface's pole, where the strip stays out: from the surface's point
 * P = S(C) to the edge's own E at the strip's t nodes, F(P + g/2)·(P′ × g) as in `strip`, with P′ by central differences
 * of P itself (the surface's tangents degenerate at the pole). An edge on the surface adds nothing; a node not to be
 * inverted leaves the chord without its ribbon (its gap stays, as before D184).
 */
function ribbonOnly(s: typeof sink, p: XY, q: XY, tp: number, tq: number): void {
  const ex = q[0] - p[0], ey = q[1] - p[1];
  if (!(ex * ex + ey * ey > 0)) return;
  const breaks = stripSpanBreaks(s.curveKnots, tp, tq);
  stripI.fill(0); stripVec[0] = stripVec[1] = stripVec[2] = 0;
  const area = s.area;
  let any = false;
  try {
    for (let bi = 0; bi + 1 < breaks.length; bi++) {
      const ta = breaks[bi], dt = breaks[bi + 1] - ta;
      if (!(dt > 1e-14)) continue;
      const h = Math.min(1e-4, 0.25 * dt * ST.x[0]);
      for (let i = 0; i < 8; i++) {
        const t = ta + dt * ST.x[i], E = s.ev(tp + (tq - tp) * t), c = nearUV(s, E, [p[0] + ex * t, p[1] + ey * t]);
        if (!c) throw new Error('ribbon projection failed');
        const P = s.at(c[0], c[1]), gx = E[0] - P[0], gy = E[1] - P[1], gz = E[2] - P[2];
        if (Math.hypot(gx, gy, gz) <= 1e-12 * (1 + Math.abs(E[0]) + Math.abs(E[1]) + Math.abs(E[2]))) continue;
        const Ea = s.ev(tp + (tq - tp) * (t - h)), Eb = s.ev(tp + (tq - tp) * (t + h));
        const ca = nearUV(s, Ea, [p[0] + ex * (t - h), p[1] + ey * (t - h)]), cb = nearUV(s, Eb, [p[0] + ex * (t + h), p[1] + ey * (t + h)]);
        if (!ca || !cb) throw new Error('ribbon projection failed');
        const Pa = s.at(ca[0], ca[1]), Pb = s.at(cb[0], cb[1]);
        addRibbon(s, P, gx, gy, gz, (Pb[0] - Pa[0]) / (2 * h), (Pb[1] - Pa[1]) / (2 * h), (Pb[2] - Pa[2]) / (2 * h), -ST.w[i] * dt * s.sigma);
        any = true;
      }
    }
  } catch { s.area = area; return; }
  if (!any) return;
  for (let k = 0; k < 10; k++) s.curved[k] += stripI[k];
  s.vec[0] += stripVec[0]; s.vec[1] += stripVec[1]; s.vec[2] += stripVec[2];
}
/**
 * The parameters of the surface point nearest p, by Gauss–Newton (finite differences) from a nearby seed, its steps kept
 * within the face's own domain (`s`'s lu0 … lv1, where `uv` is the surface's own) and its differences taken inwards at the domain's edge; null when the point
 * it settles on at the domain's edge is not p (p lies off the domain: an edge's point across a seam) or the evaluator refuses. (FRk8b, D167:
 * a step past the domain's edge made the evaluator refuse, and the strip was dropped — 5764 strips over the conformance
 * cases, half of them seeded on the domain's edge.)
 */
function nearUV(s: typeof sink, p: Point, seed: XY): XY | null {
  try { return s.analytic ? s.analytic.project(p, seed) : gaussNewton(s, p, seed); } catch { return null; }
}
function gaussNewton(s: typeof sink, p: Point, seed: XY): XY | null {
  const at = s.at, inU = (x: number) => x < s.lu0 ? s.lu0 : x > s.lu1 ? s.lu1 : x, inV = (x: number) => x < s.lv0 ? s.lv0 : x > s.lv1 ? s.lv1 : x;
  let a = inU(seed[0]), b = inV(seed[1]);
  for (let it = 0; it < 20; it++) {
    const h0 = 1e-7 * (1 + Math.abs(a)), k0 = 1e-7 * (1 + Math.abs(b)), h = a + h0 > s.lu1 ? -h0 : h0, k = b + k0 > s.lv1 ? -k0 : k0, q = at(a, b), qa = at(a + h, b), qb = at(a, b + k);
    const Su: Point = [(qa[0] - q[0]) / h, (qa[1] - q[1]) / h, (qa[2] - q[2]) / h], Sv: Point = [(qb[0] - q[0]) / k, (qb[1] - q[1]) / k, (qb[2] - q[2]) / k], r = sub(p, q);
    const g11 = lenSq(Su), g12 = dot(Su, Sv), g22 = lenSq(Sv), det = g11 * g22 - g12 * g12;
    if (!(Math.abs(det) > 1e-300)) return null;
    const da = (dot(r, Su) * g22 - dot(r, Sv) * g12) / det, db = (g11 * dot(r, Sv) - g12 * dot(r, Su)) / det, a1 = inU(a + da), b1 = inV(b + db);
    const still = Math.abs(a1 - a) < 1e-13 * (1 + Math.abs(a1)) && Math.abs(b1 - b) < 1e-13 * (1 + Math.abs(b1));
    a = a1; b = b1;
    if (still) break;
  }
  // (Held at the domain's edge, it must have reached p — within its edge's fit, 1e-6 of its size — else p lies off the
  // domain. Inside, Gauss–Newton's nearest point stands as it always did: an intersection edge's fitted points lie a
  // little off either surface.)
  if (a > s.lu0 && a < s.lu1 && b > s.lv0 && b < s.lv1) return [a, b];
  const q = at(a, b), d = dist(q, p), tol = 1e-6 * (1 + Math.abs(p[0]) + Math.abs(p[1]) + Math.abs(p[2]));
  if (d <= tol) return [a, b];
  // (Off the surface along its normal only — a chord of a facet mesh against an exact wall, its sag — p is the edge's,
  // not across a seam: its residual has no part along the surface (the unclamped step's tangent), D179.)
  const h0 = 1e-7 * (1 + Math.abs(a)), k0 = 1e-7 * (1 + Math.abs(b)), h = a + h0 > s.lu1 ? -h0 : h0, k = b + k0 > s.lv1 ? -k0 : k0, qa = at(a + h, b), qb = at(a, b + k);
  const ux = (qa[0] - q[0]) / h, uy = (qa[1] - q[1]) / h, uz = (qa[2] - q[2]) / h, vx = (qb[0] - q[0]) / k, vy = (qb[1] - q[1]) / k, vz = (qb[2] - q[2]) / k;
  const rx = p[0] - q[0], ry = p[1] - q[1], rz = p[2] - q[2], ru = rx * ux + ry * uy + rz * uz, rv = rx * vx + ry * vy + rz * vz;
  const g11 = ux * ux + uy * uy + uz * uz, g12 = ux * vx + uy * vy + uz * vz, g22 = vx * vx + vy * vy + vz * vz, det = g11 * g22 - g12 * g12;
  if (!(Math.abs(det) > 1e-300)) return null;
  const da = (ru * g22 - rv * g12) / det, db = (g11 * rv - g12 * ru) / det;
  return Math.hypot(ux * da + vx * db, uy * da + vy * db, uz * da + vz * db) <= tol ? [a, b] : null;
}
/**
 * The centre of the box of a B-rep's surfaces' control points (or the origin when it has none) as the
 * integrals' origin: the middle of the shape the faces lie on (a torus cut by a box: the torus's centre, not
 * its cut's), so errors that cancel by symmetry still do.
 */
function setCentre(brep: Brep): void {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const f of brep.faces) {
    if (f.surface.kind === 'facets') { const b = f.surface.bounds; for (let k = 0; k < 3; k++) { if (b[k] < lo[k]) lo[k] = b[k]; if (b[k + 3] > hi[k]) hi[k] = b[k + 3]; } continue; }
    for (const row of f.surface.controlPoints) for (const q of row) for (let k = 0; k < 3; k++) { if (q[k] < lo[k]) lo[k] = q[k]; if (q[k] > hi[k]) hi[k] = q[k]; }
  }
  for (let k = 0; k < 3; k++) centre[k] = lo[k] <= hi[k] ? (lo[k] + hi[k]) / 2 : 0;
}
/**
 * The integrals about the centre c moved to the world origin: ∫x = ∫x' + c_x V, ∫x² = ∫x'² + 2c_x ∫x' + c_x² V,
 * ∫xy = ∫x'y' + c_x ∫y' + c_y ∫x' + c_x c_y V (the area, the eleventh, is unchanged).
 */
function fromCentre(I: number[]): number[] {
  const [V, X, Y, Z, XX, YY, ZZ, XY, XZ, YZ] = I, [cx, cy, cz] = centre;
  return [V, X + cx * V, Y + cy * V, Z + cz * V, XX + 2 * cx * X + cx * cx * V, YY + 2 * cy * Y + cy * cy * V, ZZ + 2 * cz * Z + cz * cz * V,
    XY + cx * Y + cy * X + cx * cy * V, XZ + cx * Z + cz * X + cx * cz * V, YZ + cy * Z + cz * Y + cy * cz * V, I[10]];
}
/**
 * Whether a curved face is its whole patch: one loop, every edge on the patch's domain boundary (sampled
 * at nine points, each within 1e-7 of the surface's size of one of the four boundary iso-curves, or within
 * the edge's own tolerance where it is a tolerant edge — a fitted offset's, D110), and the
 * loop as long as that boundary (to 1e-3, both measured as 64-segment polylines a curve). A closed loop made
 * only of boundary pieces, as long as the boundary, goes round it once: the face is the full domain.
 */
/** A test of whether a face of `brep` is its surface's whole patch, bounded by the four sides of its domain (D151: exact extremes). */
function patchIntegrals(face: BrepFace, I: number[]): boolean {
  const S = face.surface as Surface, sign = senseSign(face.sense), { u: U, v: V } = surfaceDomain(S);
  const rational = S.weights.some(row => row.some(w => w !== 1));
  const gaussOrder = (degree: number) => Math.min(degree <= 5 ? 20 : 32, Math.ceil(5 * degree / 2) + (rational ? 8 : 0));
  const uRule = gaussOf(gaussOrder(S.degreeU));
  const vRule = gaussOf(gaussOrder(S.degreeV));
  // Balance the whole quadratic-by-linear patch when the weights only vary along its quadratic direction.
  const gu = rational && S.degreeU === 2 && S.degreeV === 1 && S.weights.length === 3 && S.weights[0].length === 2 && S.weights.every(row => row[0] === row[1])
    ? balancedQuadraticRule({ degree: S.degreeU, knots: S.knotsU, weights: S.weights.map(row => row[0]) }, uRule) : uRule;
  const gv = rational && S.degreeV === 2 && S.degreeU === 1 && S.weights.length === 2 && S.weights[0].length === 3 && S.weights[0].every((w, j) => w === S.weights[1][j])
    ? balancedQuadraticRule({ degree: S.degreeV, knots: S.knotsV, weights: S.weights[0] }, vRule) : vRule;
  const cu = ruledChordRules(S, false, uRule), cv = ruledChordRules(S, true, vRule);
  if (!gu || !gv || cu === null || cv === null) return false;
  // (Batched: each direction's basis values and first derivatives at its Gauss points worked out once per span; the
  // poles kept homogeneous in one array; the u sums made once per Gauss point in u and reused along v. No evaluator
  // call, validation or allocation per point: a 20k-span SubD body in a fraction of a second.)
  const bu = spanBases(S.knotsU, S.degreeU, spans(S.knotsU, U), gu, cu), bv = spanBases(S.knotsV, S.degreeV, spans(S.knotsV, V), gv, cv);
  // Center before weighting and column sums: late subtraction cannot recover a tiny derivative
  // lost between large absolute homogeneous coordinates. Native poles remain untouched.
  const nu = S.controlPoints.length, nv = S.controlPoints[0].length, p = S.degreeU, q = S.degreeV;
  const cx = centre[0], cy = centre[1], cz = centre[2];
  if (!rational) {
    const P = new Float64Array(3 * nu * nv);
    for (let r = 0; r < nu; r++) {
      const pRow = S.controlPoints[r], rBase = r * nv;
      for (let c = 0; c < nv; c++) {
        const pt = pRow[c], o = 3 * (rBase + c);
        P[o] = pt[0] - cx; P[o + 1] = pt[1] - cy; P[o + 2] = pt[2] - cz;
      }
    }
    const R = new Float64Array(3 * (q + 1)), Ru = new Float64Array(3 * (q + 1));
    for (let a = 0; a < bu.length; a++) {
      const A = bu[a], aw = A.weights, aLen = sign * A.length;
      for (let i = 0; i < aw.length; i++) {
        const aiW = aLen * aw[i];
        for (let b = 0; b < bv.length; b++) {
          const B = bv[b], bw = B.weights, abW = aiW * B.length;
          uSumsPoly(P, nv, A.first, B.first, p, q, A.N, A.D, i, R, Ru);
          for (let j = 0; j < bw.length; j++) patchPointPoly(I, R, Ru, B.N, B.D, j, q, abW * bw[j]);
        }
      }
    }
    return true;
  }
  const Pw = new Float64Array(4 * nu * nv);
  for (let r = 0; r < nu; r++) {
    const pRow = S.controlPoints[r], wRow = S.weights[r], rBase = r * nv;
    for (let c = 0; c < nv; c++) {
      const w = wRow[c], pt = pRow[c], o = 4 * (rBase + c);
      Pw[o] = (pt[0] - cx) * w; Pw[o + 1] = (pt[1] - cy) * w; Pw[o + 2] = (pt[2] - cz) * w; Pw[o + 3] = w;
    }
  }
  const R = new Float64Array(4 * (q + 1)), Ru = new Float64Array(4 * (q + 1));
  for (let a = 0; a < bu.length; a++) {
    const A = bu[a], aw = A.weights, aLen = sign * A.length;
    for (let i = 0; i < aw.length; i++) {
      const aiW = aLen * aw[i];
      for (let b = 0; b < bv.length; b++) {
        const B = bv[b], bw = B.weights, abW = aiW * B.length;
        uSums(Pw, nv, A.first, B.first, p, q, A.N, A.D, i, R, Ru);
        for (let j = 0; j < bw.length; j++) patchPoint(I, R, Ru, B.N, B.D, j, q, abW * bw[j]);
      }
    }
  }
  return true;
}
/** The same native change of coordinate can be used on both translated sides of a ruled patch. */
