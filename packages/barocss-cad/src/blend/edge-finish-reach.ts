import { BrepError, type Brep } from '../brep/brep-core.js';
import { faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import { booleanCurveRegions, regionArea, type CurveRegion2, type CurveSegment2 } from '../brep/curved-arrangement.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../core/math.js';
import { revolutionOf, type Revolution } from '../nurbs/surfaces/surface-revolution.js';
import { acrossOf, refuseFillet, type SectionSide } from './fillet-section.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Curve, Point, XY } from '../types.js';
import type { ProfileSegmentInput } from '../brep/profile-loop-core.js';

export type EdgeFinishKind = 'fillet' | 'chamfer';
/** Optional asymmetric solid chamfer profile: either two distances (`distance2`) or distance + bevel angle (`angle` in degrees), with optional `flip`. */
export interface ChamferProfile {
  readonly distance2?: number;
  readonly angle?: number;
  readonly flip?: boolean;
}
const baseFaceName = (name: string | undefined) => (name ?? '').replace(/#\d+$/, '');
/**
 * Resolve the two chamfer leg lengths `[leg0, leg1]` along `(face0, face1)` for corner dihedral angle `alpha`
 * (angle between inward face directions `w0` and `w1`). Canonical ordering uses the base face names (without `#k`)
 * so multi-edge loops and split circular rims assign identical legs to the same face family; `flip` swaps them.
 */
export function chamferLegs(
  faceName0: string | undefined,
  faceName1: string | undefined,
  alpha: number,
  distance: number,
  profile: ChamferProfile | undefined,
  edgeName: string,
): [number, number] {
  if (!profile || (profile.distance2 === undefined && profile.angle === undefined)) return [distance, distance];
  const dA = distance;
  let dB: number;
  if (profile.distance2 !== undefined) {
    dB = profile.distance2;
  } else {
    const deg = profile.angle!;
    const theta = deg * Math.PI / 180;
    if (!(alpha + theta < Math.PI - 1e-6)) {
      throw new BrepError(
        'INPUT',
        `PARAMETER: [CHAMFER_ANGLE_EXCEEDS_CORNER] edge ${edgeName}: chamfer angle ${+deg.toFixed(6)}° cannot meet the adjacent face across a ${+(alpha * 180 / Math.PI).toFixed(6)}° corner`,
        undefined,
        undefined,
        {
          diagnosticCode: 'CHAMFER_ANGLE_EXCEEDS_CORNER',
          entityIds: [edgeName],
          measured: deg,
          limit: +Math.max(0, 180 - alpha * 180 / Math.PI).toFixed(6),
          unit: 'deg',
          recoveryHint: 'Use a smaller chamfer angle so the bevel intersects the second face.',
        },
      );
    }
    dB = distance * Math.sin(theta) / Math.sin(alpha + theta);
  }
  const naturalFirstIs0 = baseFaceName(faceName0) <= baseFaceName(faceName1);
  const firstIs0 = profile.flip ? !naturalFirstIs0 : naturalFirstIs0;
  return firstIs0 ? [dA, dB] : [dB, dA];
}
/** A face's geometry: a plane or cylinder (FaceGeometry), or another surface of revolution (its outward side `sign`). */
export type Geo = FaceGeometry | { kind: 'revolution'; R: Revolution; sign: number };
export interface Use { face: Brep['faces'][number]; geometry: Geo; sense: 'forward' | 'reversed' }

export function outwardNormal(g: Geo, x: Point): Point | null {
  if (g.kind === 'plane') return g.n;
  if (g.kind === 'cylinder') { const d = sub(x, g.c), radial = unit(sub(d, scale(g.a, dot(d, g.a)))); return scale(radial, g.out); }
  return null;
}
/** The meridian normal of a surface of revolution at x (away from a profile arc's centre; a profile line's left turned right). */
export function meridianNormal(R: Revolution, x: Point): Point {
  const d = sub(x, R.c), h = dot(d, R.a), off = sub(d, scale(R.a, h)), rho = len(off), pr = R.profile;
  const er = rho > 0 ? scale(off, 1 / rho) : R.e1;
  let m: XY;
  if (pr.kind === 'line') { const t = [pr.q[0] - pr.p[0], pr.q[1] - pr.p[1]], l = Math.hypot(t[0], t[1]); m = [t[1] / l, -t[0] / l]; }
  else { const v = [rho - pr.c[0], h - pr.c[1]], l = Math.hypot(v[0], v[1]); m = [v[0] / l, v[1] / l]; }
  return add(scale(er, m[0]), scale(R.a, m[1]));
}
/** A face's geometry, with surfaces of revolution other than planes and cylinders recognised (R10.1). */
export function isStraightCurve(curve: Curve): boolean {
  const p = curve.controlPoints;
  if (curve.degree === 1 && p.length === 2) return true;
  if (p.length < 2) return false;
  const a = p[0], b = p[p.length - 1];
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const len2 = dx * dx + dy * dy + dz * dz;
  if (!(len2 > 1e-24)) return false;
  const L = Math.sqrt(len2), invLen = 1 / L;
  const ux = dx * invLen, uy = dy * invLen, uz = dz * invLen;
  const maxPerp = 1e-7 * L, maxPerpSq = maxPerp * maxPerp;
  let prevS = 0;
  for (let i = 1; i < p.length; i++) {
    const q = p[i];
    const qx = q[0] - a[0], qy = q[1] - a[1], qz = q[2] - a[2];
    const s = qx * ux + qy * uy + qz * uz;
    if (s < -maxPerp || s > L + maxPerp || s < prevS - maxPerp) return false;
    prevS = s;
    const cx = qy * uz - qz * uy, cy = qz * ux - qx * uz, cz = qx * uy - qy * ux;
    if (cx * cx + cy * cy + cz * cz > maxPerpSq) return false;
  }
  return true;
}

export function geoOf(face: Brep['faces'][number], scaleMM: number): Geo {
  const g = faceGeometry(face, scaleMM), S = face.surface;
  if (g.kind !== 'other' || S.kind !== 'surface') return g;
  const R = revolutionOf(S, scaleMM);
  if (!R) return g;
  // Which side is out: the parametric normal at the patch's middle (∂u × ∂v, turned by the face's sense).
  const { u: [u0, u1], v: [v0, v1] } = surfaceDomain(S), um = (u0 + u1) / 2, vm = (v0 + v1) / 2, du = 1e-6 * (u1 - u0), dv = 1e-6 * (v1 - v0);
  const c = evaluateSurface(S, um, vm), n = cross(sub(evaluateSurface(S, um + du, vm), c), sub(evaluateSurface(S, um, vm + dv), c));
  const sign = Math.sign(dot(n, meridianNormal(R, c))) * (face.sense === 'forward' ? 1 : -1);
  return sign ? { kind: 'revolution', R, sign } : g;
}
/** Outward normal at x of any face R10.1 finishes (planes, cylinders, surfaces of revolution). */
export function normalOf(g: Geo, x: Point): Point | null {
  if (g.kind === 'revolution') return scale(meridianNormal(g.R, x), g.sign);
  return outwardNormal(g, x);
}

/** Into each face at x, perpendicular to the edge (the face lies left of its coedge seen from outside). */
export function intoFaces(e: Brep['edges'][number], uses: Use[], x: Point, tangent: Point): { n: Point; w: Point }[] {
  return uses.map(u => {
    const n = normalOf(u.geometry, x);
    if (!n) refuseFillet('NOT_ANALYTIC_PAIR', `edge ${e.name}: a face is neither a plane nor a surface of revolution; finishing it arrives with R10.2`);
    const dir = u.sense === 'forward' ? tangent : scale(tangent, -1);
    return { n: n!, w: unit(cross(n!, dir)) };
  });
}

// ---- the true reach (D88) ------------------------------------------------------------------------------
// How far a face extends across an edge, the least over the edge's length: of the face's boundary edges that do
// not touch the edge (the edge itself, and those at its ends, are where the face starts), the points lying beside
// the edge (along it within its length, or its angle) nearest across, in the face's own measure (a line's
// distance along w, a circle's angle). Lines and arcs and every other curve alike: sampled, then refined (the
// bracketing crossings by bisection, local minima by golden section) to rounding.

/** A chart beside an edge: a straight edge's (along its direction from P, the section across it) or a circle's (angle, meridian). */
export type Chart = { kind: 'straight'; P: Point; d: Point; u: Point; v: Point; L: number } | { kind: 'circle'; c: Point; a: Point; er0: Point; et0: Point; sweep: number };
const TAU = 2 * Math.PI;
function alongOf(ch: Chart, q: Point): number {
  if (ch.kind === 'straight') return dot(sub(q, ch.P), ch.d);
  const d = sub(q, ch.c);
  return ((Math.atan2(dot(d, ch.et0), dot(d, ch.er0)) % TAU) + TAU) % TAU;
}
function sectionOf(ch: Chart, q: Point): XY {
  const d = sub(q, ch.kind === 'straight' ? ch.P : ch.c);
  if (ch.kind === 'straight') return [dot(d, ch.u), dot(d, ch.v)];
  const h = dot(d, ch.a);
  return [len(sub(d, scale(ch.a, h))), h];
}
const lengthOf = (ch: Chart) => ch.kind === 'straight' ? ch.L : ch.sweep;
function besideAt(ch: Chart, q: Point, tolAlong: number): boolean {
  const t = alongOf(ch, q);
  return ch.kind === 'circle' && ch.sweep >= TAU - 1e-12 ? true : t >= -tolAlong && t <= lengthOf(ch) + tolAlong;
}
function acrossAt(curve: Curve, t: number, ch: Chart, side: SectionSide, X: XY): number { return acrossOf(side, X, sectionOf(ch, evaluateCurve(curve, t))); }
/** Least `across` (above eps) of the curve's points beside the edge. */
function reachOnCurve(curve: Curve, ch: Chart, side: SectionSide, X: XY, eps: number, tolAlong: number): number {
  // Exact O(1) closed form for a straight line segment measured linearly against a straight edge:
  // both `along` and `across` are affine in t, so the minimum over the clipped interval occurs at its endpoints.
  if (ch.kind === 'straight' && side.curve.kind === 'line' && curve.degree === 1 && curve.controlPoints.length === 2) {
    const a = curve.controlPoints[0], b = curve.controlPoints[1];
    const a0 = alongOf(ch, a), a1 = alongOf(ch, b), da = a1 - a0;
    const loLim = -tolAlong, hiLim = ch.L + tolAlong;
    let u0 = 0, u1 = 1;
    if (Math.abs(da) <= 1e-15) {
      if (a0 < loLim || a0 > hiLim) return Infinity;
    } else {
      const tLo = (loLim - a0) / da, tHi = (hiLim - a0) / da;
      u0 = Math.max(0, Math.min(tLo, tHi));
      u1 = Math.min(1, Math.max(tLo, tHi));
      if (u0 > u1) return Infinity;
    }
    const p0: Point = [a[0] + (b[0] - a[0]) * u0, a[1] + (b[1] - a[1]) * u0, a[2] + (b[2] - a[2]) * u0];
    const p1: Point = [a[0] + (b[0] - a[0]) * u1, a[1] + (b[1] - a[1]) * u1, a[2] + (b[2] - a[2]) * u1];
    const v0 = acrossOf(side, X, sectionOf(ch, p0)), v1 = acrossOf(side, X, sectionOf(ch, p1));
    let best = Infinity;
    if (v0 > eps) best = Math.min(best, v0);
    if (v1 > eps) best = Math.min(best, v1);
    return best;
  }
  const [t0, t1] = curveDomain(curve), N = 64, ts: number[] = [], inside: boolean[] = [], vals: number[] = [];
  for (let i = 0; i <= N; i++) { const t = t0 + (t1 - t0) * i / N, q = evaluateCurve(curve, t); ts.push(t); inside.push(besideAt(ch, q, tolAlong)); vals.push(acrossOf(side, X, sectionOf(ch, q))); }
  let best = Infinity;
  for (let i = 0; i <= N; i++) if (inside[i] && vals[i] > eps) best = Math.min(best, vals[i]);
  // Where the curve comes beside the edge (or leaves it): the crossing by bisection.
  for (let i = 0; i < N; i++) if (inside[i] !== inside[i + 1]) {
    let lo = ts[i], hi = ts[i + 1];
    for (let k = 0; k < 60; k++) { const m = (lo + hi) / 2; if (besideAt(ch, evaluateCurve(curve, m), tolAlong) === inside[i]) lo = m; else hi = m; }
    const t = inside[i] ? lo : hi, v = acrossAt(curve, t, ch, side, X);
    if (v > eps) best = Math.min(best, v);
  }
  // A dip between samples: golden section about each sampled local minimum (skip strictly flat plateaus).
  for (let i = 1; i < N; i++) if (inside[i] && vals[i] <= vals[i - 1] && vals[i] <= vals[i + 1] && (vals[i] < vals[i - 1] || vals[i] < vals[i + 1])) {
    let lo = ts[i - 1], hi = ts[i + 1];
    const phi = (Math.sqrt(5) - 1) / 2;
    let x1 = hi - phi * (hi - lo), x2 = lo + phi * (hi - lo), f1 = acrossAt(curve, x1, ch, side, X), f2 = acrossAt(curve, x2, ch, side, X);
    for (let k = 0; k < 80; k++) {
      if (f1 <= f2) { hi = x2; x2 = x1; f2 = f1; x1 = hi - phi * (hi - lo); f1 = acrossAt(curve, x1, ch, side, X); }
      else { lo = x1; x1 = x2; f1 = f2; x2 = lo + phi * (hi - lo); f2 = acrossAt(curve, x2, ch, side, X); }
    }
    const t = (lo + hi) / 2, q = evaluateCurve(curve, t), v = acrossOf(side, X, sectionOf(ch, q));
    if (besideAt(ch, q, tolAlong) && v > eps) best = Math.min(best, v);
  }
  return best;
}
/** A B-rep edge at its middle: convex or concave (its faces' material angle under or over 180°), smooth (the faces
 * tangent there: a seam between halves of one surface, a fillet's tangent edge), or unknown (a face R10.1 cannot read). */
export function edgeKind(body: Brep, o: Brep['edges'][number], scaleMM: number): 'convex' | 'concave' | 'smooth' | 'unknown' {
  const loopFace = new Map(body.loops.map(l => [l.id, l.face])), uses: Use[] = [];
  for (const c of body.coedges) if (c.edge === o.id) { const f = body.faces.find(x => x.id === loopFace.get(c.loop))!; uses.push({ face: f, geometry: geoOf(f, scaleMM), sense: c.sense }); }
  const [t0, t1] = curveDomain(o.curve), tm = (t0 + t1) / 2, h = 1e-6 * (t1 - t0), x = evaluateCurve(o.curve, tm);
  const tangent = unit(sub(evaluateCurve(o.curve, tm + h), evaluateCurve(o.curve, tm - h)));
  if (uses.length !== 2 || uses.some(u => !normalOf(u.geometry, x))) return 'unknown';
  const sides = intoFaces(o, uses, x, tangent);
  if (len(sub(sides[0].n, sides[1].n)) < 1e-9) return 'smooth';
  return convexAt(sides) ? 'convex' : 'concave';
}
/** Whether x lies within eps of the curve: its nearest of 256 samples refined by golden section. */
export function onCurve(c: Curve, x: Point, eps: number): boolean {
  const [t0, t1] = curveDomain(c), d = (t: number) => len(sub(evaluateCurve(c, t), x));
  let best = t0, bd = Infinity;
  for (let i = 0; i <= 256; i++) { const t = t0 + (t1 - t0) * i / 256, e = d(t); if (e < bd) { bd = e; best = t; } }
  let lo = Math.max(t0, best - (t1 - t0) / 256), hi = Math.min(t1, best + (t1 - t0) / 256);
  for (let k = 0; k < 80; k++) { const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618; if (d(m1) < d(m2)) hi = m2; else lo = m1; }
  return Math.min(bd, d((lo + hi) / 2)) <= eps;
}
/** A general fillet ending square on a face whose Boolean fails: refused as before R10.B (D90, D94, D99). */
export function squareRefusal(cause: unknown, edge: string): unknown {
  if (!(cause instanceof BrepError) || !/analytic Boolean/.test(cause.message)) return cause;
  return new BrepError('GEOMETRY', `CAPABILITY: edge ${edge}: the fillet would end square on a face (its last section in that face's plane), and the analytic Boolean cannot close it there; that end is not supported yet`);
}
/** A closed-form finish of this edge would run past a smooth edge onto another surface: the rolling ball takes it (R10.4a, D95). */
export class Overflow extends BrepError { constructor(readonly edge: string) { super('GEOMETRY', `overflow onto a smooth neighbour at edge ${edge}`); } }
/** Whether the two faces at a smooth edge lie on one surface (halves of a cylinder, a plane split): their geometries the same. */
function sameSurfaceAcross(body: Brep, o: Brep['edges'][number], scaleMM: number): boolean {
  const loopFace = new Map(body.loops.map(l => [l.id, l.face])), fs = Array.from(new Set(body.coedges.filter(c => c.edge === o.id).map(c => loopFace.get(c.loop)!))).map(id => body.faces.find(f => f.id === id)!);
  if (fs.length !== 2) return true;
  const [g, h] = fs.map(f => geoOf(f, scaleMM)), tol = 1e-7 * scaleMM;
  if (g.kind === 'plane' && h.kind === 'plane') return len(sub(g.n, h.n)) < 1e-9 && Math.abs(dot(sub(h.o, g.o), g.n)) < tol;
  if (g.kind === 'cylinder' && h.kind === 'cylinder') return len(cross(unit(g.a), unit(h.a))) < 1e-9 && Math.abs(g.r - h.r) < tol && len(cross(sub(h.c, g.c), unit(g.a))) < tol;
  if (g.kind === 'revolution' && h.kind === 'revolution') return len(cross(g.R.a, h.R.a)) < 1e-9 && len(cross(sub(h.R.c, g.R.c), g.R.a)) < tol && g.R.profile.kind === h.R.profile.kind && JSON.stringify(g.R.profile) === JSON.stringify(h.R.profile);
  // (Unknown surfaces — B-spline halves of one patch — count as one surface, as before.)
  return g.kind === 'other' && h.kind === 'other';
}
/** Whether a curve lies in the plane (or meridian) where the edge ends: its start, middle and end all beside one end. */
function atAnEnd(curve: Curve, ch: Chart, tolAlong: number): boolean {
  const [t0, t1] = curveDomain(curve), L = lengthOf(ch), a = [t0, (t0 + t1) / 2, t1].map(t => alongOf(ch, evaluateCurve(curve, t)));
  if (ch.kind === 'circle' && ch.sweep >= TAU - 1e-12) return false;
  const near = (x: number, y: number) => Math.abs(x - y) <= tolAlong || (ch.kind === 'circle' && Math.abs(x - y - TAU) <= tolAlong);
  return a.every(x => near(x, 0)) || a.every(x => near(x, L));
}
/**
 * The face's true reach across the edge (Infinity when nothing bounds it beside the edge). Its boundary edges beside
 * the edge limit a finish, except those touching the edge's ends, those lying where the edge ends (the body ends
 * there, not the face across it), and, for a finish that removes material, another loop's convex edges (a hole's
 * rim, a step down: the cut runs into that void, as a chamfer beside a hole in part-model.test "brep-core step 7").
 * A boss's foot (a concave edge) limits it; for a finish that adds material every boundary does. Across a smooth
 * edge (a seam between halves of one surface) the face goes on: its neighbour's boundaries count in its stead.
 */
export function trueReach(body: Brep, faceId: string, e: Brep['edges'][number], ch: Chart, side: SectionSide, X: XY, scaleMM: number, removes: boolean, out?: { smooth: number }): number {
  const own = new Set(e.vertices), eps = side.curve.kind === 'line' ? 1e-7 * scaleMM : 1e-9, tolAlong = ch.kind === 'straight' ? 1e-9 * scaleMM : 1e-12;
  const loopFace = new Map(body.loops.map(l => [l.id, l.face])), edgesOf = new Map<string, { edge: string; loop: string }[]>();
  for (const c of body.coedges) { const f = loopFace.get(c.loop)!; let list = edgesOf.get(f); if (!list) { list = []; edgesOf.set(f, list); } list.push({ edge: c.edge, loop: c.loop }); }
  const byId = new Map(body.edges.map(x => [x.id, x])), faceOfLoop = (l: string) => loopFace.get(l)!;
  const mine = new Set((edgesOf.get(faceId) ?? []).filter(u => u.edge === e.id).map(u => u.loop)), seen = new Set([faceId]), walked = new Set<string>();
  let reach = Infinity;
  for (const queue = [faceId]; queue.length;) {
    const f = queue.shift()!;
    for (const { edge, loop } of edgesOf.get(f) ?? []) {
      const o = byId.get(edge)!;
      if (o.id === e.id || walked.has(o.id) || o.vertices.some(v => own.has(v)) || atAnEnd(o.curve, ch, tolAlong)) continue;
      const kind = edgeKind(body, o, scaleMM);
      // (Smooth onto another surface — a round already made, tangent to the face: the face ends there, and a closed-form
      // section reaching past it would lie on the face's own surface carried on, not on the round; recorded in `out`,
      // R10.4a, D95.)
      if (kind === 'smooth' && !sameSurfaceAcross(body, o, scaleMM)) {
        walked.add(o.id);
        const at = reachOnCurve(o.curve, ch, side, X, eps, tolAlong);
        if (out) out.smooth = Math.min(out.smooth, at);
        reach = Math.min(reach, at);
        continue;
      }
      if (kind === 'smooth') {
        // On into the neighbour, its loop through this seam counting as the face's own.
        walked.add(o.id);
        for (const c of body.coedges) if (c.edge === o.id && !seen.has(faceOfLoop(c.loop)) && seen.size < 16) { seen.add(faceOfLoop(c.loop)); mine.add(c.loop); queue.push(faceOfLoop(c.loop)); }
        continue;
      }
      if (removes && !mine.has(loop) && kind === 'convex') continue;
      reach = Math.min(reach, reachOnCurve(o.curve, ch, side, X, eps, tolAlong));
    }
  }
  return reach;
}
/** A plane face's true reach across the straight edge P → Q along w (into the face). */
export function planeReach(body: Brep, faceId: string, e: Brep['edges'][number], P: Point, Q: Point, w: Point, scaleMM: number, removes: boolean, out?: { smooth: number }): number {
  const d = unit(sub(Q, P)), v = cross(d, w), ch: Chart = { kind: 'straight', P, d, u: w, v, L: len(sub(Q, P)) };
  return trueReach(body, faceId, e, ch, { curve: { kind: 'line', p: [0, 0], d: [1, 0] }, w: [1, 0], n: [0, 1] }, [0, 0], scaleMM, removes, out);
}
/** A plane face's true reach across a straight edge, from it along w, for a finish that removes material or adds it (the wedge chamfer's). */
export function faceReach(body: Brep, faceId: string, edge: Brep['edges'][number], w: Point, removes = true): number {
  const p = edge.curve.controlPoints, P = p[0], Q = p[p.length - 1];
  let s = 1; for (const x of body.vertices) for (const c of x.point) s = Math.max(s, Math.abs(c));
  return planeReach(body, faceId, edge, P, Q, w, s, removes);
}
/** Refuses a fillet whose contact on a face lies past the face's true reach. */
export function fitsFaces(body: Brep, e: Brep['edges'][number], uses: Use[], ch: Chart, sides: SectionSide[], X: XY, contacts: XY[], what: string, scaleMM: number, removes: boolean, inputSize?: number): void {
  sides.forEach((side, k) => {
    const lim = { smooth: Infinity }, need = acrossOf(side, X, contacts[k]), reach = trueReach(body, uses[k].face.id, e, ch, side, X, scaleMM, removes, lim);
    const slack = side.curve.kind === 'line' ? 1e-7 * scaleMM : 1e-9;
    // (Past a smooth edge onto another surface: no closed form — the rolling ball rolls on over it, R10.4a.)
    if (need > reach + slack && lim.smooth <= reach + slack) throw new Overflow(e.id);
    if (need > reach + slack) {
      const unitOf = (x: number) => side.curve.kind === 'line' ? `${+x.toFixed(6)} mm` : `${+(x * 180 / Math.PI).toFixed(6)}°`;
      const faceName = uses[k].face.name ?? uses[k].face.id;
      const safeMax = inputSize !== undefined && need > 0 && Number.isFinite(reach)
        ? +(inputSize * (reach / need)).toFixed(6)
        : (side.curve.kind === 'line' && Number.isFinite(reach) ? +reach.toFixed(6) : undefined);
      refuseFillet('RADIUS_EXCEEDS_FACE', `edge ${e.name}: ${what} reaches ${unitOf(need)} into face ${faceName}, which reaches only ${unitOf(reach)} across the edge`, {
        diagnosticCode: 'RADIUS_EXCEEDS_FACE',
        entityIds: [e.name ?? e.id, faceName],
        measured: side.curve.kind === 'line' ? +need.toFixed(6) : +(need * 180 / Math.PI).toFixed(6),
        limit: side.curve.kind === 'line' ? +reach.toFixed(6) : +(reach * 180 / Math.PI).toFixed(6),
        unit: side.curve.kind === 'line' ? 'mm' : 'deg',
        recoveryHint: 'It must fit on both faces meeting at the edge, all along it (where a face narrows, there). Use a smaller size.',
        ...(safeMax !== undefined && safeMax > 0 ? { context: { safeMax } } : {}),
      });
    }
  });
}

/**
 * Checks whether a closed-loop circular concave boss-base fillet exceeds reach ONLY across
 * outer-loop convex turn-away boundaries of its supporting planar face (SolidCraft #30516),
 * while the boss wall face retains full reach and no concave wall or inner hole interferes.
 * Returns the supporting planar face index (`0` or `1`) when eligible for outline trimming, else `-1`.
 */
export function concaveSupportTurnAwayIndex(
  body: Brep,
  e: Brep['edges'][number],
  uses: readonly Use[],
  ch: Chart,
  sides: readonly SectionSide[],
  X: XY,
  contacts: readonly XY[],
  scaleMM: number,
): number {
  if (ch.kind !== 'circle' || ch.sweep < TAU - 1e-12 || uses.length !== 2) return -1;
  const g0 = uses[0].geometry.kind;
  const g1 = uses[1].geometry.kind;
  const flatIdx = g0 === 'plane' && (g1 === 'cylinder' || g1 === 'revolution')
    ? 0
    : g1 === 'plane' && (g0 === 'cylinder' || g0 === 'revolution')
      ? 1
      : -1;
  if (flatIdx < 0) return -1;
  const wallIdx = 1 - flatIdx;

  // Boss wall face MUST still fit strictly within its own reach (preserve short-boss refusals).
  const wallSide = sides[wallIdx];
  const wallNeed = acrossOf(wallSide, X, contacts[wallIdx]);
  const wallLim = { smooth: Infinity };
  const wallReach = trueReach(body, uses[wallIdx].face.id, e, ch, wallSide, X, scaleMM, false, wallLim);
  const wallSlack = wallSide.curve.kind === 'line' ? 1e-6 * scaleMM : 1e-9;
  if (wallNeed > wallReach + wallSlack) return -1;

  // Supporting planar face must actually exceed its normal reach across an outer convex turn-away edge.
  const flatSide = sides[flatIdx];
  const flatNeed = acrossOf(flatSide, X, contacts[flatIdx]);
  const flatLim = { smooth: Infinity };
  const flatReach = trueReach(body, uses[flatIdx].face.id, e, ch, flatSide, X, scaleMM, false, flatLim);
  const flatSlack = flatSide.curve.kind === 'line' ? 1e-6 * scaleMM : 1e-9;
  if (flatNeed <= flatReach + flatSlack) return -1;
  if (flatLim.smooth <= flatNeed + flatSlack) return -1;

  // Verify every boundary edge of the supporting planar face within `flatNeed` is an outer-loop convex turn-away edge.
  const flatFace = uses[flatIdx].face;
  const loopById = new Map<string, Brep['loops'][number]>();
  for (let i = 0; i < body.loops.length; i++) loopById.set(body.loops[i].id, body.loops[i]);
  const edgeById = new Map<string, Brep['edges'][number]>();
  for (let i = 0; i < body.edges.length; i++) edgeById.set(body.edges[i].id, body.edges[i]);

  const ownLoops = new Set<string>();
  const flatEdges: { edge: Brep['edges'][number]; loopKind: 'outer' | 'inner'; loopId: string }[] = [];
  for (let i = 0; i < body.coedges.length; i++) {
    const c = body.coedges[i];
    const lp = loopById.get(c.loop);
    if (!lp || lp.face !== flatFace.id) continue;
    if (c.edge === e.id) ownLoops.add(lp.id);
    const ed = edgeById.get(c.edge);
    if (ed) flatEdges.push({ edge: ed, loopKind: lp.kind, loopId: lp.id });
  }

  const eps = 1e-7 * scaleMM;
  const tolAlong = 1e-12;
  let sawOuterConvexCrossing = false;
  for (let i = 0; i < flatEdges.length; i++) {
    const item = flatEdges[i];
    if (item.edge.id === e.id || ownLoops.has(item.loopId)) continue;
    const dist = reachOnCurve(item.edge.curve, ch, flatSide, X, eps, tolAlong);
    if (dist > flatNeed + flatSlack) continue;
    const k = edgeKind(body, item.edge, scaleMM);
    if (item.loopKind !== 'outer' || k !== 'convex') return -1;
    sawOuterConvexCrossing = true;
  }
  return sawOuterConvexCrossing ? flatIdx : -1;
}

/**
 * The tool's profile in a section across the edge, in 2D coordinates where the edge passes through X
 * and its faces leave along w1, w2: the corner between them and the fillet arc (or chamfer line),
 * grown by g outside that corner. Returns the profile and whether the edge is convex (`material`).
 */
export function cornerProfile(X: XY, w1: XY, w2: XY, size: number, kind: EdgeFinishKind, g: number, name: string, size2?: number): ProfileSegmentInput[] {
  const c = Math.max(-1, Math.min(1, w1[0] * w2[0] + w1[1] * w2[1])), alpha = Math.acos(c);
  if (alpha > Math.PI - 1e-6) refuseFillet('TANGENT_FACES', `edge ${name}: its faces meet tangentially; there is no corner to finish`);
  const t1 = kind === 'fillet' ? size / Math.tan(alpha / 2) : size;
  const t2 = kind === 'fillet' ? t1 : (size2 ?? size);
  const at = (p: XY, d: XY, k: number): XY => [p[0] + d[0] * k, p[1] + d[1] * k];
  const T1 = at(X, w1, t1), T2 = at(X, w2, t2);
  const perp = (a: XY, b: XY): XY => { const d = a[0] * b[0] + a[1] * b[1], v: XY = [b[0] - d * a[0], b[1] - d * a[1]], l = Math.hypot(v[0], v[1]); return [-v[0] / l, -v[1] / l]; };
  const n1 = perp(w1, w2), n2 = perp(w2, w1);
  // The corner of the two grown sides: X + n1 g + s w1 = X + n2 g + s' w2.
  const r: XY = [(n2[0] - n1[0]) * g, (n2[1] - n1[1]) * g], det = w1[0] * -w2[1] - -w2[0] * w1[1];
  const s = (r[0] * -w2[1] - -w2[0] * r[1]) / det, O = at(at(X, n1, g), w1, s);
  const segs: ProfileSegmentInput[] = [{ kind: 'line', start: T1 }, { kind: 'line', start: at(T1, n1, g) }, { kind: 'line', start: O }, { kind: 'line', start: at(T2, n2, g) }];
  if (kind === 'chamfer') return [...segs, { kind: 'line', start: T2 }];
  // The arc from T2 back to T1 about the centre, on the side of X.
  const bis = ((): XY => { const v: XY = [w1[0] + w2[0], w1[1] + w2[1]], l = Math.hypot(v[0], v[1]); return [v[0] / l, v[1] / l]; })();
  const C = at(X, bis, size / Math.sin(alpha / 2)), ang = (p: XY) => Math.atan2(p[1] - C[1], p[0] - C[0]), TAU = 2 * Math.PI;
  const sweep = ((ang(T1) - ang(T2)) % TAU + TAU) % TAU, mid = ((ang(X) - ang(T2)) % TAU + TAU) % TAU;
  return [...segs, { kind: 'arc', start: T2, center: C, direction: mid < sweep ? 'ccw' : 'cw' }];
}
export const convexAt = (sides: { n: Point; w: Point }[]) => dot(sides[1].w, sides[0].n) < 0;
export const finishSize = (sides: { w: Point }[], size: number, kind: EdgeFinishKind) => {
  const alpha = Math.acos(Math.max(-1, Math.min(1, dot(sides[0].w, sides[1].w))));
  return kind === 'fillet' ? size / Math.tan(alpha / 2) : size;
};

/** Straight planar edge fillet metadata on one shared planar face for competing-contact validation. */
export interface PlaneFilletCandidate {
  readonly edge: Brep['edges'][number];
  readonly faceId: string;
  readonly p0: Point;
  readonly p1: Point;
  readonly w: Point;
  readonly setbackFactor: number;
  readonly run: readonly [number, number];
}

/** Deterministic conflict describing competing fillets that over-consume a shared planar face. */
export interface CompetingFilletConflict {
  readonly faceId: string;
  readonly faceName: string;
  readonly entityIds: readonly string[];
  readonly limit: number;
  readonly message: string;
}

interface HalfPlane2 {
  readonly nx: number;
  readonly ny: number;
  readonly c: number;
}

interface PlaneItem2D {
  readonly edge: Brep['edges'][number];
  readonly a: XY;
  readonly L: number;
  readonly t: XY;
  readonly w: XY;
  readonly k: number;
  readonly sMin: number;
  readonly sMax: number;
  readonly corridor: readonly HalfPlane2[];
}

function signedArea2D(poly: readonly XY[]): number {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area * 0.5;
}

function clipPolygonHalfPlane(poly: readonly XY[], hp: HalfPlane2): XY[] {
  const n = poly.length;
  if (n < 3) return [];
  const out: XY[] = [];
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const da = hp.nx * a[0] + hp.ny * a[1] - hp.c;
    const db = hp.nx * b[0] + hp.ny * b[1] - hp.c;
    const inA = da >= 0;
    const inB = db >= 0;
    if (inA && inB) {
      out.push(b);
    } else if (inA && !inB) {
      const denom = da - db;
      const t = denom === 0 ? 0 : da / denom;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    } else if (!inA && inB) {
      const denom = da - db;
      const t = denom === 0 ? 0 : da / denom;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      out.push(b);
    }
  }
  return out;
}

function clipRings2D(
  outers: readonly (readonly XY[])[],
  holes: readonly (readonly XY[])[],
  hps: readonly HalfPlane2[],
): { outers: XY[][]; holes: XY[][] } {
  const nextOuters: XY[][] = [];
  for (const ring of outers) {
    let cur: readonly XY[] = ring;
    for (const hp of hps) {
      cur = clipPolygonHalfPlane(cur, hp);
      if (cur.length < 3) break;
    }
    if (cur.length >= 3) nextOuters.push(cur as XY[]);
  }
  const nextHoles: XY[][] = [];
  for (const ring of holes) {
    let cur: readonly XY[] = ring;
    for (const hp of hps) {
      cur = clipPolygonHalfPlane(cur, hp);
      if (cur.length < 3) break;
    }
    if (cur.length >= 3) nextHoles.push(cur as XY[]);
  }
  return { outers: nextOuters, holes: nextHoles };
}

function ringsArea2D(outers: readonly (readonly XY[])[], holes: readonly (readonly XY[])[]): number {
  let area = 0;
  for (const ring of outers) area += Math.abs(signedArea2D(ring));
  for (const ring of holes) area -= Math.abs(signedArea2D(ring));
  return Math.max(0, area);
}

function faceRings2D(
  body: Brep,
  face: Brep['faces'][number],
  origin: Point,
  eu: Point,
  ev: Point,
): { outers: XY[][]; holes: XY[][] } {
  const loopById = new Map(body.loops.map(l => [l.id, l]));
  const coedgeById = new Map(body.coedges.map(c => [c.id, c]));
  const edgeById = new Map(body.edges.map(e => [e.id, e]));
  const to2 = (p: Point): XY => {
    const d = sub(p, origin);
    return [dot(d, eu), dot(d, ev)];
  };
  const outers: XY[][] = [];
  const holes: XY[][] = [];
  for (const loopId of face.loops) {
    const loop = loopById.get(loopId);
    if (!loop) continue;
    const pts: XY[] = [];
    for (const cid of loop.coedges) {
      const c = coedgeById.get(cid);
      const e = c ? edgeById.get(c.edge) : undefined;
      if (!c || !e) continue;
      if (isStraightCurve(e.curve)) {
        const pts3 = e.curve.controlPoints;
        const pt = c.sense === 'forward' ? pts3[0] : pts3[pts3.length - 1];
        pts.push(to2(pt));
      } else {
        const [t0, t1] = curveDomain(e.curve);
        const samples = 32;
        for (let i = 0; i < samples; i++) {
          const t = c.sense === 'forward' ? t0 + (t1 - t0) * i / samples : t1 - (t1 - t0) * i / samples;
          pts.push(to2(evaluateCurve(e.curve, t)));
        }
      }
    }
    if (pts.length >= 3) {
      if (loop.kind === 'inner') holes.push(pts);
      else outers.push(pts);
    }
  }
  return { outers, holes };
}

function ringToSegments(pts: readonly XY[], reverse = false): CurveSegment2[] {
  const segs: CurveSegment2[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = reverse ? pts[(n - i) % n] : pts[i];
    const b = reverse ? pts[n - 1 - i] : pts[(i + 1) % n];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 0) segs.push({ kind: 'line', a, b });
  }
  return segs;
}

function orientRingCCW(pts: readonly XY[], wantCCW: boolean): CurveSegment2[] {
  const area = signedArea2D(pts);
  const reverse = wantCCW ? area < 0 : area > 0;
  return ringToSegments(pts, reverse);
}

function stripPolygonSegments(item: PlaneItem2D, radius: number): CurveSegment2[] | null {
  const depth = item.k * radius;
  if (!(depth > 0)) return null;
  const x0 = item.a[0] + item.t[0] * item.sMin;
  const y0 = item.a[1] + item.t[1] * item.sMin;
  const x1 = item.a[0] + item.t[0] * item.sMax;
  const y1 = item.a[1] + item.t[1] * item.sMax;
  const wx = item.w[0] * depth;
  const wy = item.w[1] * depth;
  const quad: XY[] = [[x0, y0], [x1, y1], [x1 + wx, y1 + wy], [x0 + wx, y0 + wy]];
  return orientRingCCW(quad, true);
}

function remainingFaceArea(
  baseRings: readonly (readonly CurveSegment2[])[],
  items: readonly PlaneItem2D[],
  radius: number,
  arrangeTol: number,
): number {
  let regions: CurveRegion2[] = [{ outer: baseRings[0] ?? [], holes: baseRings.slice(1) }];
  if (!regions[0].outer.length) return 0;
  for (const item of items) {
    const strip = stripPolygonSegments(item, radius);
    if (!strip || strip.length < 3) continue;
    const next: CurveRegion2[] = [];
    for (const reg of regions) {
      const regRings: (readonly CurveSegment2[])[] = [reg.outer];
      for (const hole of reg.holes) regRings.push(hole);
      const diff = booleanCurveRegions(regRings, [strip], 'difference', arrangeTol);
      for (const out of diff) next.push(out);
    }
    regions = next;
    if (!regions.length) return 0;
  }
  let area = 0;
  for (const reg of regions) area += regionArea(reg);
  return area;
}

function pairLimitOnRing(
  ring: readonly XY[],
  ei: PlaneItem2D,
  ej: PlaneItem2D,
  wia: number,
  wja: number,
  curLimit: number,
): number {
  let rLimit = curLimit;
  for (let m = 0; m < ring.length; m++) {
    const p = ring[m];
    const qPt = ring[(m + 1) % ring.length];
    const rpi = Math.max(0, ei.w[0] * p[0] + ei.w[1] * p[1] - wia) / ei.k;
    const rpj = Math.max(0, ej.w[0] * p[0] + ej.w[1] * p[1] - wja) / ej.k;
    const vp = rpi > rpj ? rpi : rpj;
    if (vp < rLimit) rLimit = vp;

    const gp = (ei.w[0] * p[0] + ei.w[1] * p[1] - wia) / ei.k - (ej.w[0] * p[0] + ej.w[1] * p[1] - wja) / ej.k;
    const gq = (ei.w[0] * qPt[0] + ei.w[1] * qPt[1] - wia) / ei.k - (ej.w[0] * qPt[0] + ej.w[1] * qPt[1] - wja) / ej.k;
    if ((gp < 0 && gq > 0) || (gp > 0 && gq < 0)) {
      const u = gp / (gp - gq);
      const mx = p[0] + (qPt[0] - p[0]) * u;
      const my = p[1] + (qPt[1] - p[1]) * u;
      const rmi = Math.max(0, ei.w[0] * mx + ei.w[1] * my - wia) / ei.k;
      const rmj = Math.max(0, ej.w[0] * mx + ej.w[1] * my - wja) / ej.k;
      const vm = rmi > rmj ? rmi : rmj;
      if (vm < rLimit) rLimit = vm;
    }
  }
  return rLimit;
}

/**
 * Detect competing or opposing straight planar fillets sharing `face` that consume the available
 * face span and would produce a G0 ridge or silently drop solid height.
 */
export function findCompetingFilletOnPlane(
  body: Brep,
  face: Brep['faces'][number],
  candidates: readonly PlaneFilletCandidate[],
  size: number,
  tol: number,
  scaleMM: number,
  kind: EdgeFinishKind = 'fillet',
): CompetingFilletConflict | null {
  if (candidates.length < 2) return null;
  const faceGeo = geoOf(face, scaleMM);
  const faceNormal = outwardNormal(faceGeo, candidates[0].p0);
  if (faceGeo.kind !== 'plane' || !faceNormal) return null;

  const origin = candidates[0].p0;
  const eu = unit(candidates[0].w);
  const ev = cross(faceNormal, eu);
  const { outers, holes } = faceRings2D(body, face, origin, eu, ev);
  const faceArea = ringsArea2D(outers, holes);
  if (!(faceArea > 1e-12 * scaleMM * scaleMM)) return null;

  const items: PlaneItem2D[] = [];
  for (const cand of candidates) {
    const d0 = sub(cand.p0, origin);
    const d1 = sub(cand.p1, origin);
    const a: XY = [dot(d0, eu), dot(d0, ev)];
    const b: XY = [dot(d1, eu), dot(d1, ev)];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const L = Math.hypot(dx, dy);
    if (!(L > 1e-12 * scaleMM)) continue;
    const t: XY = [dx / L, dy / L];
    const wx = dot(cand.w, eu);
    const wy = dot(cand.w, ev);
    const wl = Math.hypot(wx, wy);
    if (!(wl > 1e-12)) continue;
    const w: XY = [wx / wl, wy / wl];
    const k = cand.setbackFactor;
    if (!(k > 0) || !Number.isFinite(k)) continue;
    const back = size * k;
    const g = Math.max(back, size) * 0.5;
    const extent = (back + 2 * g) * 2;
    const sMin = -cand.run[0] * extent;
    const sMax = L + cand.run[1] * extent;
    const wa = w[0] * a[0] + w[1] * a[1];
    const ta = t[0] * a[0] + t[1] * a[1];
    const corridor: HalfPlane2[] = [
      { nx: w[0], ny: w[1], c: wa },
      { nx: t[0], ny: t[1], c: ta + sMin },
      { nx: -t[0], ny: -t[1], c: -(ta + sMax) },
    ];
    items.push({ edge: cand.edge, a, L, t, w, k, sMin, sMax, corridor });
  }
  if (items.length < 2) return null;

  const slack = 100 * tol;
  const paramNoun = kind === 'chamfer' ? 'distance' : 'radius';
  const faceName = face.name ?? face.id;
  let best: CompetingFilletConflict | null = null;

  for (let i = 0; i < items.length; i++) {
    const ei = items[i];
    const wia = ei.w[0] * ei.a[0] + ei.w[1] * ei.a[1];
    const depthI = size * ei.k;
    const capI: HalfPlane2 = { nx: -ei.w[0], ny: -ei.w[1], c: -(wia + depthI) };
    for (let j = i + 1; j < items.length; j++) {
      const ej = items[j];
      if (ei.edge.id === ej.edge.id) continue;
      if (
        ei.edge.vertices[0] === ej.edge.vertices[0] ||
        ei.edge.vertices[0] === ej.edge.vertices[1] ||
        ei.edge.vertices[1] === ej.edge.vertices[0] ||
        ei.edge.vertices[1] === ej.edge.vertices[1]
      ) {
        continue;
      }
      if (ei.w[0] * ej.w[0] + ei.w[1] * ej.w[1] >= -1e-9) continue;

      const corridorHPs: HalfPlane2[] = [];
      for (const hp of ei.corridor) corridorHPs.push(hp);
      for (const hp of ej.corridor) corridorHPs.push(hp);
      const q = clipRings2D(outers, holes, corridorHPs);
      const qArea = ringsArea2D(q.outers, q.holes);
      if (!(qArea > 1e-10 * scaleMM * scaleMM)) continue;

      const wja = ej.w[0] * ej.a[0] + ej.w[1] * ej.a[1];
      let rLimit = Infinity;
      for (const ring of q.outers) rLimit = pairLimitOnRing(ring, ei, ej, wia, wja, rLimit);
      for (const ring of q.holes) rLimit = pairLimitOnRing(ring, ei, ej, wia, wja, rLimit);

      if (!(size > rLimit + slack)) continue;
      const depthJ = size * ej.k;
      const capJ: HalfPlane2 = { nx: -ej.w[0], ny: -ej.w[1], c: -(wja + depthJ) };
      const overlap = clipRings2D(q.outers, q.holes, [capI, capJ]);
      if (!(ringsArea2D(overlap.outers, overlap.holes) > 0)) continue;

      const limit = Math.max(0, rLimit);
      const e1Name = ei.edge.name ?? ei.edge.id;
      const e2Name = ej.edge.name ?? ej.edge.id;
      if (!best || limit < best.limit) {
        best = {
          faceId: face.id,
          faceName,
          entityIds: [e1Name, e2Name, faceName],
          limit,
          message: `edges ${e1Name} and ${e2Name} on face ${faceName}: ${kind} ${+size.toFixed(6)} mm exceeds available face span (max ${paramNoun} ${+limit.toFixed(6)} mm)`,
        };
      }
    }
  }
  if (best) return best;

  // Whole-face consumption check (covers corner-sharing multi-edge triangles/polygons).
  if (outers.length === 1) {
    const baseRings: CurveSegment2[][] = [orientRingCCW(outers[0], true)];
    for (const h of holes) baseRings.push(orientRingCCW(h, false));
    const arrangeTol = Math.min(1e-8 * scaleMM, slack * 0.05);
    const rTest = Math.max(0, size - slack);
    if (rTest > 0) {
      const rem = remainingFaceArea(baseRings, items, rTest, arrangeTol);
      if (!(rem > 0)) {
        let lo = 0;
        let hi = size;
        for (let iter = 0; iter < 48; iter++) {
          const mid = (lo + hi) * 0.5;
          if (remainingFaceArea(baseRings, items, mid, arrangeTol) > 1e-12 * scaleMM * scaleMM) lo = mid;
          else hi = mid;
        }
        const limit = Math.max(0, lo);
        const edgeNames: string[] = [];
        for (const item of items) edgeNames.push(item.edge.name ?? item.edge.id);
        const entities: string[] = [];
        for (const name of edgeNames) entities.push(name);
        entities.push(faceName);
        return {
          faceId: face.id,
          faceName,
          entityIds: entities,
          limit,
          message: `edges ${edgeNames.join(', ')} consume face ${faceName}: ${kind} ${+size.toFixed(6)} mm exceeds available face span (max ${paramNoun} ${+limit.toFixed(6)} mm)`,
        };
      }
    }
  }
  return null;
}
