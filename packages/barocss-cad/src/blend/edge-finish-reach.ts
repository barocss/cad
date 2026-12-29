import { BrepError, type Brep, isLineCurve, brepEdgeMaps, brepInput, senseSign, orientSense, isForward } from '../brep/brep-core.js';
import { faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import { booleanCurveRegions, regionArea, type CurveRegion2, type CurveSegment2 } from '../brep/curved-arrangement.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../core/math.js';
import { circleOf } from '../brep/brep-tessellate.js';
import { revolutionOf, type Revolution } from '../nurbs/surfaces/surface-revolution.js';
import { acrossOf, refuseFillet, type SectionSide } from './fillet-section.js';
import { cross, dot, len, scale, signedArea2D, sub, unit, addScaled, subScaled, dotSub, dist2, clamp, dir3, triCross, lerp, unitCross, add2, dot2, div3, addScaled2, lerp2, lineSeg2 } from '../core/vec3.js';
import type { Curve, Point, XY } from '../types.js';
import type { ProfileSegmentInput } from '../brep/profile-loop-core.js';
import { indexById, indexFieldById } from '../core/kernel-ssot-utils.js';

import { makeDiagnostic } from '../core/barocss-error.js';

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
      brepInput(`PARAMETER: [CHAMFER_ANGLE_EXCEEDS_CORNER] edge ${edgeName}: chamfer angle ${+deg.toFixed(6)}° cannot meet the adjacent face across a ${+(alpha * 180 / Math.PI).toFixed(6)}° corner`,
        undefined,
        undefined,
        makeDiagnostic('CHAMFER_ANGLE_EXCEEDS_CORNER', [edgeName], 'Use a smaller chamfer angle so the bevel intersects the second face.', deg, +Math.max(0, 180 - alpha * 180 / Math.PI).toFixed(6), 'deg'),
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
  if (g.kind === 'cylinder') { const d = sub(x, g.c), radial = unit(subScaled(d, g.a, dot(d, g.a))); return scale(radial, g.out); }
  return null;
}
/** The meridian normal of a surface of revolution at x (away from a profile arc's centre; a profile line's left turned right). */
export function meridianNormal(R: Revolution, x: Point): Point {
  const d = sub(x, R.c), h = dot(d, R.a), off = subScaled(d, R.a, h), rho = len(off), pr = R.profile;
  const er = rho > 0 ? div3(off, rho) : R.e1;
  let m: XY;
  if (pr.kind === 'line') { const t = [pr.q[0] - pr.p[0], pr.q[1] - pr.p[1]], l = Math.hypot(t[0], t[1]); m = [t[1] / l, -t[0] / l]; }
  else { const v = [rho - pr.c[0], h - pr.c[1]], l = Math.hypot(v[0], v[1]); m = [v[0] / l, v[1] / l]; }
  return addScaled(scale(er, m[0]), R.a, m[1]);
}
/** A face's geometry, with surfaces of revolution other than planes and cylinders recognised (R10.1). */
export function isStraightCurve(curve: Curve): boolean {
  const p = curve.controlPoints;
  if (curve.degree === 1 && p.length === 2) return true;
  if (p.length < 2) return false;
  const a = p[0], d = sub(p[p.length - 1], a), L = len(d);
  if (!(L > 1e-12)) return false;
  const u = div3(d, L), maxP = 1e-7 * L;
  let prevS = 0;
  for (let i = 1; i < p.length; i++) {
    const q = sub(p[i], a), s = dot(q, u);
    if (s < -maxP || s > L + maxP || s < prevS - maxP || len(cross(q, u)) > maxP) return false;
    prevS = s;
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
  const c = evaluateSurface(S, um, vm), n = triCross(c, evaluateSurface(S, um + du, vm), evaluateSurface(S, um, vm + dv));
  const sign = Math.sign(dot(n, meridianNormal(R, c))) * (senseSign(face.sense));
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
    const dir = orientSense(tangent, u.sense);
    return { n: n!, w: unitCross(n!, dir) };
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
const modTau = (t: number) => ((t % TAU) + TAU) % TAU;
const proj2 = (p: Point, o: Point, u: Point, v: Point): XY => { const d = sub(p, o); return [dot(d, u), dot(d, v)]; };
function alongOf(ch: Chart, q: Point): number {
  if (ch.kind === 'straight') return dotSub(q, ch.P, ch.d);
  const d = sub(q, ch.c);
  return modTau(Math.atan2(dot(d, ch.et0), dot(d, ch.er0)));
}
function sectionOf(ch: Chart, q: Point): XY {
  const d = sub(q, ch.kind === 'straight' ? ch.P : ch.c);
  if (ch.kind === 'straight') return [dot(d, ch.u), dot(d, ch.v)];
  const h = dot(d, ch.a);
  return [len(subScaled(d, ch.a, h)), h];
}
const lengthOf = (ch: Chart) => ch.kind === 'straight' ? ch.L : ch.sweep;
function besideAt(ch: Chart, q: Point, tolAlong: number): boolean {
  const t = alongOf(ch, q);
  return ch.kind === 'circle' && ch.sweep >= TAU - 1e-12 ? true : t >= -tolAlong && t <= lengthOf(ch) + tolAlong;
}
function acrossAt(curve: Curve, t: number, ch: Chart, side: SectionSide, X: XY): number { return acrossOf(side, X, sectionOf(ch, evaluateCurve(curve, t))); }
/** Least `across` (above eps) of the curve's points beside the edge. */
const goldenMin = (lo: number, hi: number, f: (t: number) => number): number => {
  for (let k = 0; k < 80; k++) { const m1 = lo + (hi - lo) * 0.38196601125, m2 = lo + (hi - lo) * 0.61803398875; if (f(m1) <= f(m2)) hi = m2; else lo = m1; }
  return (lo + hi) / 2;
};
function reachOnCurve(curve: Curve, ch: Chart, side: SectionSide, X: XY, eps: number, tolAlong: number): number {
  if (ch.kind === 'straight' && side.curve.kind === 'line' && isLineCurve(curve)) {
    const [a, b] = curve.controlPoints, a0 = alongOf(ch, a), da = alongOf(ch, b) - a0, lo = -tolAlong, hi = ch.L + tolAlong;
    let u0 = 0, u1 = 1;
    if (Math.abs(da) <= 1e-15) { if (a0 < lo || a0 > hi) return Infinity; }
    else {
      const tLo = (lo - a0) / da, tHi = (hi - a0) / da;
      u0 = clamp(tHi, 0, tLo); u1 = Math.min(1, Math.max(tLo, tHi));
      if (u0 > u1) return Infinity;
    }
    let best = Infinity;
    for (const u of [u0, u1]) { const v = acrossOf(side, X, sectionOf(ch, lerp(a, b, u))); if (v > eps) best = Math.min(best, v); }
    return best;
  }
  const [t0, t1] = curveDomain(curve), N = 64, ts: number[] = [], inside: boolean[] = [], vals: number[] = [];
  let best = Infinity;
  for (let i = 0; i <= N; i++) {
    const t = t0 + (t1 - t0) * i / N, q = evaluateCurve(curve, t), ins = besideAt(ch, q, tolAlong), v = acrossOf(side, X, sectionOf(ch, q));
    ts.push(t); inside.push(ins); vals.push(v);
    if (ins && v > eps) best = Math.min(best, v);
  }
  for (let i = 0; i < N; i++) if (inside[i] !== inside[i + 1]) {
    let lo = ts[i], hi = ts[i + 1];
    for (let k = 0; k < 60; k++) { const m = (lo + hi) / 2; if (besideAt(ch, evaluateCurve(curve, m), tolAlong) === inside[i]) lo = m; else hi = m; }
    const v = acrossAt(curve, inside[i] ? lo : hi, ch, side, X);
    if (v > eps) best = Math.min(best, v);
  }
  for (let i = 1; i < N; i++) if (inside[i] && vals[i] <= vals[i - 1] && vals[i] <= vals[i + 1] && (vals[i] < vals[i - 1] || vals[i] < vals[i + 1])) {
    const q = evaluateCurve(curve, goldenMin(ts[i - 1], ts[i + 1], t => acrossAt(curve, t, ch, side, X))), v = acrossOf(side, X, sectionOf(ch, q));
    if (besideAt(ch, q, tolAlong) && v > eps) best = Math.min(best, v);
  }
  return best;
}
/** A B-rep edge at its middle: convex or concave (its faces' material angle under or over 180°), smooth (the faces
 * tangent there: a seam between halves of one surface, a fillet's tangent edge), or unknown (a face R10.1 cannot read). */
export function edgeKind(body: Brep, o: Brep['edges'][number], scaleMM: number): 'convex' | 'concave' | 'smooth' | 'unknown' {
  const loopFace = indexFieldById(body.loops, 'face'), uses: Use[] = [];
  for (const c of body.coedges) if (c.edge === o.id) { const f = body.faces.find(x => x.id === loopFace.get(c.loop))!; uses.push({ face: f, geometry: geoOf(f, scaleMM), sense: c.sense }); }
  const [t0, t1] = curveDomain(o.curve), tm = (t0 + t1) / 2, h = 1e-6 * (t1 - t0), x = evaluateCurve(o.curve, tm);
  const tangent = dir3(evaluateCurve(o.curve, tm + h), evaluateCurve(o.curve, tm - h));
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
  return Math.min(bd, d(goldenMin(Math.max(t0, best - (t1 - t0) / 256), Math.min(t1, best + (t1 - t0) / 256), d))) <= eps;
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
  const loopFace = indexFieldById(body.loops, 'face'), fs = Array.from(new Set(body.coedges.filter(c => c.edge === o.id).map(c => loopFace.get(c.loop)!))).map(id => body.faces.find(f => f.id === id)!);
  if (fs.length !== 2) return true;
  const [g, h] = fs.map(f => geoOf(f, scaleMM)), tol = 1e-7 * scaleMM;
  if (g.kind === 'plane' && h.kind === 'plane') return len(sub(g.n, h.n)) < 1e-9 && Math.abs(dotSub(h.o, g.o, g.n)) < tol;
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
  const loopFace = indexFieldById(body.loops, 'face'), edgesOf = new Map<string, [string, string][]>(), byId = indexById(body.edges);
  for (const c of body.coedges) { const f = loopFace.get(c.loop)!; let list = edgesOf.get(f); if (!list) edgesOf.set(f, list = []); list.push([c.edge, c.loop]); }
  const mine = new Set((edgesOf.get(faceId) ?? []).filter(u => u[0] === e.id).map(u => u[1])), seen = new Set([faceId]), walked = new Set<string>();
  let reach = Infinity;
  for (const queue = [faceId]; queue.length;) {
    for (const [edge, loop] of edgesOf.get(queue.shift()!) ?? []) {
      const o = byId.get(edge)!;
      if (o.id === e.id || walked.has(o.id) || o.vertices.some(v => own.has(v)) || atAnEnd(o.curve, ch, tolAlong)) continue;
      const kind = edgeKind(body, o, scaleMM);
      if (kind === 'smooth') {
        walked.add(o.id);
        if (!sameSurfaceAcross(body, o, scaleMM)) {
          const at = reachOnCurve(o.curve, ch, side, X, eps, tolAlong);
          if (out) out.smooth = Math.min(out.smooth, at);
          reach = Math.min(reach, at);
        } else {
          for (const c of body.coedges) {
            const nf = loopFace.get(c.loop)!;
            if (c.edge === o.id && !seen.has(nf) && seen.size < 16) { seen.add(nf); mine.add(c.loop); queue.push(nf); }
          }
        }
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
  const d = dir3(Q, P);
  return trueReach(body, faceId, e, { kind: 'straight', P, d, u: w, v: cross(d, w), L: len(sub(Q, P)) }, { curve: { kind: 'line', p: [0, 0], d: [1, 0] }, w: [1, 0], n: [0, 1] }, [0, 0], scaleMM, removes, out);
}
/** A plane face's true reach across a straight edge, from it along w, for a finish that removes material or adds it (the wedge chamfer's). */
export function faceReach(body: Brep, faceId: string, edge: Brep['edges'][number], w: Point, removes = true): number {
  const p = edge.curve.controlPoints;
  let s = 1; for (const x of body.vertices) for (const c of x.point) s = Math.max(s, Math.abs(c));
  return planeReach(body, faceId, edge, p[0], p[p.length - 1], w, s, removes);
}
/** Refuses a fillet whose contact on a face lies past the face's true reach. */
export function fitsFaces(body: Brep, e: Brep['edges'][number], uses: Use[], ch: Chart, sides: SectionSide[], X: XY, contacts: XY[], what: string, scaleMM: number, removes: boolean, inputSize?: number): void {
  sides.forEach((side, k) => {
    const isLine = side.curve.kind === 'line', lim = { smooth: Infinity }, need = acrossOf(side, X, contacts[k]), reach = trueReach(body, uses[k].face.id, e, ch, side, X, scaleMM, removes, lim), slack = isLine ? 1e-7 * scaleMM : 1e-9;
    if (need > reach + slack && lim.smooth <= reach + slack) throw new Overflow(e.id);
    if (need > reach + slack) {
      const mul = isLine ? 1 : 180 / Math.PI, fmt = (x: number) => `${+(x * mul).toFixed(6)}${isLine ? ' mm' : '°'}`, faceName = uses[k].face.name ?? uses[k].face.id;
      const safeMax = Number.isFinite(reach) ? (inputSize !== undefined && need > 0 ? +(inputSize * (reach / need)).toFixed(6) : (isLine ? +reach.toFixed(6) : undefined)) : undefined;
      refuseFillet('RADIUS_EXCEEDS_FACE', `edge ${e.name}: ${what} reaches ${fmt(need)} into face ${faceName}, which reaches only ${fmt(reach)} across the edge`, {
        diagnosticCode: 'RADIUS_EXCEEDS_FACE', entityIds: [e.name ?? e.id, faceName], measured: +(need * mul).toFixed(6), limit: +(reach * mul).toFixed(6), unit: isLine ? 'mm' : 'deg',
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
  const isRev = (k: Geo['kind']) => k === 'cylinder' || k === 'revolution';
  const g0 = uses[0].geometry.kind, g1 = uses[1].geometry.kind;
  const flatIdx = g0 === 'plane' && isRev(g1) ? 0 : g1 === 'plane' && isRev(g0) ? 1 : -1;
  if (flatIdx < 0) return -1;
  const sideStat = (idx: number) => {
    const s = sides[idx], lim = { smooth: Infinity };
    return [acrossOf(s, X, contacts[idx]), trueReach(body, uses[idx].face.id, e, ch, s, X, scaleMM, false, lim), s.curve.kind === 'line' ? 1e-6 * scaleMM : 1e-9, lim.smooth] as const;
  };
  const [wNeed, wReach, wSlack] = sideStat(1 - flatIdx);
  if (wNeed > wReach + wSlack) return -1;
  const [fNeed, fReach, fSlack, fSmooth] = sideStat(flatIdx);
  if (fNeed <= fReach + fSlack || fSmooth <= fNeed + fSlack) return -1;

  const flatFaceId = uses[flatIdx].face.id, loopById = indexById(body.loops), edgeById = indexById(body.edges);
  const ownLoops = new Set<string>(), flatEdges: [Brep['edges'][number], 'outer' | 'inner', string][] = [];
  for (const c of body.coedges) {
    const lp = loopById.get(c.loop);
    if (!lp || lp.face !== flatFaceId) continue;
    if (c.edge === e.id) ownLoops.add(lp.id);
    const ed = edgeById.get(c.edge);
    if (ed) flatEdges.push([ed, lp.kind, lp.id]);
  }

  let sawOuter = false;
  for (const [ed, kind, lid] of flatEdges) {
    if (ed.id === e.id || ownLoops.has(lid)) continue;
    if (reachOnCurve(ed.curve, ch, sides[flatIdx], X, 1e-7 * scaleMM, 1e-12) > fNeed + fSlack) continue;
    if (kind !== 'outer' || edgeKind(body, ed, scaleMM) !== 'convex') return -1;
    sawOuter = true;
  }
  return sawOuter ? flatIdx : -1;
}

/**
 * The tool's profile in a section across the edge, in 2D coordinates where the edge passes through X
 * and its faces leave along w1, w2: the corner between them and the fillet arc (or chamfer line),
 * grown by g outside that corner. Returns the profile and whether the edge is convex (`material`).
 */
export function cornerProfile(X: XY, w1: XY, w2: XY, size: number, kind: EdgeFinishKind, g: number, name: string, size2?: number): ProfileSegmentInput[] {
  const c = clamp(dot2(w1, w2), -1, 1), alpha = Math.acos(c);
  if (alpha > Math.PI - 1e-6) refuseFillet('TANGENT_FACES', `edge ${name}: its faces meet tangentially; there is no corner to finish`);
  const t1 = kind === 'fillet' ? size / Math.tan(alpha / 2) : size;
  const t2 = kind === 'fillet' ? t1 : (size2 ?? size);
  const at = (p: XY, d: XY, k: number): XY => addScaled2(p, d, k);
  const T1 = at(X, w1, t1), T2 = at(X, w2, t2);
  const perp = (a: XY, b: XY): XY => { const d = dot2(a, b), v: XY = [b[0] - d * a[0], b[1] - d * a[1]], l = Math.hypot(v[0], v[1]); return [-v[0] / l, -v[1] / l]; };
  const n1 = perp(w1, w2), n2 = perp(w2, w1);
  // The corner of the two grown sides: X + n1 g + s w1 = X + n2 g + s' w2.
  const r: XY = [(n2[0] - n1[0]) * g, (n2[1] - n1[1]) * g], det = w1[0] * -w2[1] - -w2[0] * w1[1];
  const s = (r[0] * -w2[1] - -w2[0] * r[1]) / det, O = at(at(X, n1, g), w1, s);
  const segs: ProfileSegmentInput[] = [{ kind: 'line', start: T1 }, { kind: 'line', start: at(T1, n1, g) }, { kind: 'line', start: O }, { kind: 'line', start: at(T2, n2, g) }];
  if (kind === 'chamfer') return [...segs, { kind: 'line', start: T2 }];
  // The arc from T2 back to T1 about the centre, on the side of X.
  const bis = ((): XY => { const v: XY = add2(w1, w2), l = Math.hypot(v[0], v[1]); return [v[0] / l, v[1] / l]; })();
  const C = at(X, bis, size / Math.sin(alpha / 2)), ang = (p: XY) => Math.atan2(p[1] - C[1], p[0] - C[0]);
  const sweep = modTau(ang(T1) - ang(T2)), mid = modTau(ang(X) - ang(T2));
  return [...segs, { kind: 'arc', start: T2, center: C, direction: mid < sweep ? 'ccw' : 'cw' }];
}
export const convexAt = (sides: { n: Point; w: Point }[]) => dot(sides[1].w, sides[0].n) < 0;
export const finishSize = (sides: { w: Point }[], size: number, kind: EdgeFinishKind) => {
  const alpha = Math.acos(clamp(dot(sides[0].w, sides[1].w), -1, 1));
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

type HalfPlane2 = readonly [number, number, number];
type PlaneItem2D = {
  readonly e: Brep['edges'][number];
  readonly a: XY;
  readonly t: XY;
  readonly L: number;
  readonly w: XY;
  readonly k: number;
  readonly s0: number;
  readonly s1: number;
  readonly hp: readonly HalfPlane2[];
};

function clipPolygonHalfPlane(poly: readonly XY[], [nx, ny, c]: HalfPlane2): XY[] {
  const n = poly.length;
  if (n < 3) return [];
  const out: XY[] = [];
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    const da = nx * a[0] + ny * a[1] - c, db = nx * b[0] + ny * b[1] - c;
    const inA = da >= 0, inB = db >= 0;
    if (inA !== inB) out.push(lerp2(a, b, da === db ? 0 : da / (da - db)));
    if (inB) out.push(b);
  }
  return out;
}

function clipRings2D(
  outers: readonly (readonly XY[])[],
  holes: readonly (readonly XY[])[],
  hps: readonly HalfPlane2[],
): { outers: XY[][]; holes: XY[][] } {
  const clip = (rings: readonly (readonly XY[])[]) => {
    const res: XY[][] = [];
    for (let cur of rings) {
      for (const hp of hps) { cur = clipPolygonHalfPlane(cur, hp); if (cur.length < 3) break; }
      if (cur.length >= 3) res.push(cur as XY[]);
    }
    return res;
  };
  return { outers: clip(outers), holes: clip(holes) };
}

function ringsArea2D(outers: readonly (readonly XY[])[], holes: readonly (readonly XY[])[]): number {
  let area = 0;
  for (const r of outers) area += Math.abs(signedArea2D(r));
  for (const r of holes) area -= Math.abs(signedArea2D(r));
  return Math.max(0, area);
}

function faceRings2D(body: Brep, face: Brep['faces'][number], origin: Point, eu: Point, ev: Point): { outers: XY[][]; holes: XY[][] } {
  const { loops: loopById, coedges: coedgeById, edges: edgeById } = brepEdgeMaps(body);
  const outers: XY[][] = [], holes: XY[][] = [];
  for (const loopId of face.loops) {
    const loop = loopById.get(loopId);
    if (!loop) continue;
    const pts: XY[] = [];
    for (const cid of loop.coedges) {
      const c = coedgeById.get(cid), e = c ? edgeById.get(c.edge) : undefined;
      if (!c || !e) continue;
      if (isStraightCurve(e.curve)) {
        const pts3 = e.curve.controlPoints;
        pts.push(proj2(isForward(c) ? pts3[0] : pts3[pts3.length - 1], origin, eu, ev));
      } else {
        const [t0, t1] = curveDomain(e.curve);
        for (let i = 0; i < 32; i++) {
          const t = isForward(c) ? t0 + (t1 - t0) * i / 32 : t1 - (t1 - t0) * i / 32;
          pts.push(proj2(evaluateCurve(e.curve, t), origin, eu, ev));
        }
      }
    }
    if (pts.length >= 3) (loop.kind === 'inner' ? holes : outers).push(pts);
  }
  return { outers, holes };
}

function orientRingCCW(pts: readonly XY[], wantCCW: boolean): CurveSegment2[] {
  const rev = wantCCW ? signedArea2D(pts) < 0 : signedArea2D(pts) > 0, segs: CurveSegment2[] = [], n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = rev ? pts[(n - i) % n] : pts[i], b = rev ? pts[n - 1 - i] : pts[(i + 1) % n];
    if (dist2(b, a) > 0) segs.push(lineSeg2(a, b));
  }
  return segs;
}

function stripPolygonSegments(it: PlaneItem2D, radius: number): CurveSegment2[] | null {
  const depth = it.k * radius;
  if (!(depth > 0)) return null;
  const p0 = addScaled2(it.a, it.t, it.s0), p1 = addScaled2(it.a, it.t, it.s1);
  return orientRingCCW([p0, p1, addScaled2(p1, it.w, depth), addScaled2(p0, it.w, depth)], true);
}

function remainingFaceArea(baseRings: readonly (readonly CurveSegment2[])[], items: readonly PlaneItem2D[], radius: number, arrangeTol: number): number {
  let regions: CurveRegion2[] = [{ outer: baseRings[0] ?? [], holes: baseRings.slice(1) }];
  if (!regions[0].outer.length) return 0;
  for (const item of items) {
    const strip = stripPolygonSegments(item, radius);
    if (!strip || strip.length < 3) continue;
    const next: CurveRegion2[] = [];
    for (const reg of regions) next.push(...booleanCurveRegions([reg.outer, ...reg.holes], [strip], 'difference', arrangeTol));
    regions = next;
    if (!regions.length) return 0;
  }
  return regions.reduce((s, r) => s + regionArea(r), 0);
}

function pairLimitOnRing(ring: readonly XY[], ei: PlaneItem2D, ej: PlaneItem2D, wia: number, wja: number, curLimit: number): number {
  let rLimit = curLimit;
  const evalR = (pt: XY): [number, number] => [(dot2(ei.w, pt) - wia) / ei.k, (dot2(ej.w, pt) - wja) / ej.k];
  for (let m = 0; m < ring.length; m++) {
    const p = ring[m], q = ring[(m + 1) % ring.length], [ri, rj] = evalR(p), [qi, qj] = evalR(q);
    rLimit = Math.min(rLimit, Math.max(0, ri, rj));
    const gp = ri - rj, gq = qi - qj;
    if ((gp < 0 && gq > 0) || (gp > 0 && gq < 0)) {
      const [mi, mj] = evalR(lerp2(p, q, gp / (gp - gq)));
      rLimit = Math.min(rLimit, Math.max(0, mi, mj));
    }
  }
  return rLimit;
}

/**
 * Detect competing or opposing straight planar fillets sharing `face` that consume the available
 * face span and would produce a G0 ridge or silently drop solid height.
 */
const spanMsg = (head: string, kind: EdgeFinishKind, sz: number, lim: number, w?: number) =>
  `${head}: ${kind} ${+sz.toFixed(6)} mm exceeds available ${w !== undefined ? `${+w.toFixed(6)} mm ` : ''}face span (max ${kind === 'chamfer' ? 'distance' : 'radius'} ${+lim.toFixed(6)} mm)`;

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
  const faceGeo = geoOf(face, scaleMM), faceNormal = outwardNormal(faceGeo, candidates[0].p0);
  if (faceGeo.kind !== 'plane' || !faceNormal) return null;

  const origin = candidates[0].p0, eu = unit(candidates[0].w), ev = cross(faceNormal, eu);
  const { outers, holes } = faceRings2D(body, face, origin, eu, ev);
  if (!(ringsArea2D(outers, holes) > 1e-12 * scaleMM * scaleMM)) return null;

  const items: PlaneItem2D[] = [];
  for (const cand of candidates) {
    const a = proj2(cand.p0, origin, eu, ev), b = proj2(cand.p1, origin, eu, ev);
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
    if (!(L > 1e-12 * scaleMM)) continue;
    const t: XY = [dx / L, dy / L], wx = dot(cand.w, eu), wy = dot(cand.w, ev), wl = Math.hypot(wx, wy);
    const k = cand.setbackFactor;
    if (!(wl > 1e-12) || !(k > 0) || !Number.isFinite(k)) continue;
    const w: XY = [wx / wl, wy / wl], back = size * k, ext = (back + Math.max(back, size)) * 2;
    const s0 = -cand.run[0] * ext, s1 = L + cand.run[1] * ext, wa = dot2(w, a), ta = dot2(t, a);
    items.push({ e: cand.edge, a, t, L, w, k, s0, s1, hp: [[w[0], w[1], wa], [t[0], t[1], ta + s0], [-t[0], -t[1], -(ta + s1)]] });
  }
  if (items.length < 2) return null;

  const slack = 100 * tol, faceName = face.name ?? face.id;
  let best: CompetingFilletConflict | null = null;

  for (let i = 0; i < items.length; i++) {
    const ei = items[i], wia = dot2(ei.w, ei.a), capI: HalfPlane2 = [-ei.w[0], -ei.w[1], -(wia + size * ei.k)];
    for (let j = i + 1; j < items.length; j++) {
      const ej = items[j];
      if (ei.e.id === ej.e.id || ei.e.vertices.some(v => ej.e.vertices.includes(v)) || dot2(ei.w, ej.w) >= -1e-9) continue;
      // Opposing inward normals only compete across the planar face when each edge has at least one
      // endpoint strictly in front of the other's inward half-plane. Non-adjacent sides of a convex
      // hole (e.g. hexagonal hole edges) point away from each other behind each other's lines (#5938).
      const ejB0 = ej.a[0] + ej.t[0] * ej.L, ejB1 = ej.a[1] + ej.t[1] * ej.L;
      const eiB0 = ei.a[0] + ei.t[0] * ei.L, eiB1 = ei.a[1] + ei.t[1] * ei.L;
      const di0 = ei.w[0] * (ej.a[0] - ei.a[0]) + ei.w[1] * (ej.a[1] - ei.a[1]);
      const di1 = ei.w[0] * (ejB0 - ei.a[0]) + ei.w[1] * (ejB1 - ei.a[1]);
      const dj0 = ej.w[0] * (ei.a[0] - ej.a[0]) + ej.w[1] * (ei.a[1] - ej.a[1]);
      const dj1 = ej.w[0] * (eiB0 - ej.a[0]) + ej.w[1] * (eiB1 - ej.a[1]);
      if (Math.max(di0, di1) <= tol || Math.max(dj0, dj1) <= tol) continue;
      const q = clipRings2D(outers, holes, [...ei.hp, ...ej.hp]);
      if (!(ringsArea2D(q.outers, q.holes) > 1e-10 * scaleMM * scaleMM)) continue;

      const wja = dot2(ej.w, ej.a);
      let rLimit = Infinity;
      for (const r of [...q.outers, ...q.holes]) rLimit = pairLimitOnRing(r, ei, ej, wia, wja, rLimit);

      if (!(size > rLimit + slack)) continue;
      const overlap = clipRings2D(q.outers, q.holes, [capI, [-ej.w[0], -ej.w[1], -(wja + size * ej.k)]]);
      if (!(ringsArea2D(overlap.outers, overlap.holes) > 0)) continue;

      const limit = Math.max(0, rLimit), e1 = ei.e.name ?? ei.e.id, e2 = ej.e.name ?? ej.e.id;
      const spanW = limit > 0 ? limit * (ei.k + ej.k) : undefined;
      if (!best || limit < best.limit) best = { faceId: face.id, faceName, entityIds: [e1, e2, faceName], limit, message: spanMsg(`edges ${e1} and ${e2} on face ${faceName}`, kind, size, limit, spanW) };
    }
  }
  if (best) return best;

  if (outers.length === 1) {
    const baseRings: CurveSegment2[][] = [orientRingCCW(outers[0], true), ...holes.map(h => orientRingCCW(h, false))];
    const arrangeTol = Math.min(1e-8 * scaleMM, slack * 0.05), rTest = Math.max(0, size - slack);
    if (rTest > 0 && !(remainingFaceArea(baseRings, items, rTest, arrangeTol) > 0)) {
      let lo = 0, hi = size;
      for (let iter = 0; iter < 48; iter++) {
        const mid = (lo + hi) * 0.5;
        if (remainingFaceArea(baseRings, items, mid, arrangeTol) > 1e-12 * scaleMM * scaleMM) lo = mid; else hi = mid;
      }
      const limit = Math.max(0, lo), edgeNames = items.map(it => it.e.name ?? it.e.id);
      return { faceId: face.id, faceName, entityIds: [...edgeNames, faceName], limit, message: spanMsg(`edges ${edgeNames.join(', ')} consume face ${faceName}`, kind, size, limit) };
    }
  }
  return null;
}

type CircCand = [Set<string>, string, XY, number, number, number, number, boolean, [number, number][]];
type LineCand = [readonly [string, string], string, XY, XY, XY, number, number];

const pushIv = (out: [number, number][], start: number, sweep: number) => {
  if (sweep >= TAU - 1e-6) { out.push([0, TAU]); return; }
  const s = modTau(start), e = s + sweep;
  if (e <= TAU) out.push([s, e]); else out.push([s, TAU], [0, e - TAU]);
};
const inIv = (th: number, c: CircCand) => c[7] || (() => {
  const a = modTau(th);
  return c[8].some(([lo, hi]) => (a >= lo - 1e-6 && a <= hi + 1e-6) || (a + TAU >= lo - 1e-6 && a + TAU <= hi + 1e-6));
})();
const ovIv = (a: CircCand, b: CircCand) => a[7] || b[7] || a[8].some(([a0, a1]) => b[8].some(([b0, b1]) => Math.min(a1, b1) - Math.max(a0, b0) > -1e-6));
const sharesV = (a: ReadonlySet<string>, b: Iterable<string>) => { for (const x of b) if (a.has(x)) return true; return false; };

/**
 * Fast `< 1 ms` analytic pre-check for competing curved/circular fillets or chamfers sharing a
 * planar face (concentric/eccentric annular rings, adjacent holes, or holes beside straight edges).
 */
export function validateCompetingCurvedPlanarFillets(
  _body: Brep,
  chain: ReadonlyMap<string, Brep['edges'][number]>,
  size: number,
  perEdgeRadii: ReadonlyMap<string, number> | null,
  tol: number,
  scaleMM: number,
  usesOf: ReadonlyMap<string, Use[]>,
  kind: EdgeFinishKind = 'fillet',
  chamfer?: ChamferProfile,
  normalFallback?: (face: Brep['faces'][number], pt: Point) => Point,
): void {
  if (chain.size < 2) return;
  const byFace = new Map<string, [Brep['faces'][number], Extract<FaceGeometry, { kind: 'plane' }>, [Brep['edges'][number], Use[], number][]]>();
  for (const e of chain.values()) {
    const uses = usesOf.get(e.id);
    if (!uses || uses.length !== 2) continue;
    for (let k = 0; k < 2; k++) {
      const u = uses[k];
      if (u.geometry.kind !== 'plane') continue;
      let bucket = byFace.get(u.face.id);
      if (!bucket) { bucket = [u.face, u.geometry, []]; byFace.set(u.face.id, bucket); }
      bucket[2].push([e, uses, k]);
    }
  }
  if (!byFace.size) return;

  const slack = 100 * tol, mergeTol = Math.max(1e-5 * scaleMM, 1e3 * tol);
  let best: [string, string, string, number, number, number] | null = null;
  const rec = (fn: string, nA: string, nB: string, meas: number, lim: number, w: number) => {
    const cl = Math.max(0, lim);
    if (!best || cl < best[4]) best = [fn, nA, nB, meas, cl, w];
  };
  const checkW = (fn: string, nA: string, bA: number, sA: number, nB: string, bB: number, sB: number, w: number) => {
    if (bA + bB <= w + slack) return;
    const kSum = (sA > 0 ? bA / sA : 0) + (sB > 0 ? bB / sB : 0);
    rec(fn, nA, nB, Math.max(sA, sB), kSum > 0 && Number.isFinite(kSum) ? w / kSum : 0, w);
  };

  for (const [face, plane, edges] of byFace.values()) {
    if (edges.length < 2) continue;
    const n = unit(plane.n), eu = unitCross(Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], n), ev = cross(n, eu), o = plane.o;
    const circles: CircCand[] = [], lines: LineCand[] = [];
    const curves: [Set<string>, string, [number, XY, XY][], number, number, Curve, number, number, number, Point, 'forward' | 'reversed'][] = [];
    const evalCurve2 = (c: Curve, t0: number, t1: number, h: number, nf: Point, sense: 'forward' | 'reversed', ts: number): [XY, XY] | null => {
      const ps = evaluateCurve(c, ts);
      const tg = dir3(evaluateCurve(c, Math.min(t1, ts + h)), evaluateCurve(c, Math.max(t0, ts - h)));
      const ws = unitCross(nf, orientSense(tg, sense));
      const wx = dot(ws, eu), wy = dot(ws, ev), wl = Math.hypot(wx, wy);
      return wl > 1e-9 ? [proj2(ps, o, eu, ev), [wx / wl, wy / wl]] : null;
    };

    for (const [edge, uses, fi] of edges) {
      const [t0, t1] = curveDomain(edge.curve), tm = 0.5 * (t0 + t1), h = 1e-6 * (t1 - t0);
      if (!(h > 0)) continue;
      const pMid = evaluateCurve(edge.curve, tm), tangMid = dir3(evaluateCurve(edge.curve, tm + h), evaluateCurve(edge.curve, tm - h));
      const ns = uses.map(u => normalOf(u.geometry, pMid) ?? normalFallback?.(u.face, pMid) ?? null);
      if (ns.some(x => !x)) continue;
      const sides = uses.map((u, k) => ({ n: ns[k]!, w: unitCross(ns[k]!, orientSense(tangMid, u.sense)) }));
      const alpha = Math.acos(clamp(dot(sides[0].w, sides[1].w), -1, 1));
      if (!(alpha > 1e-6 && alpha < Math.PI - 1e-6)) continue;

      const eSz = kind === 'fillet' ? (perEdgeRadii?.get(edge.id) ?? size) : size;
      if (!(Number.isFinite(eSz) && eSz > 0)) continue;
      const sb = kind === 'chamfer'
        ? chamferLegs(uses[0].face.name, uses[1].face.name, alpha, size, chamfer, edge.name ?? edge.id)[fi]
        : eSz / Math.tan(alpha * 0.5);
      if (!(Number.isFinite(sb) && sb > 0)) continue;

      if (isStraightCurve(edge.curve)) {
        const pts = edge.curve.controlPoints, wx = dot(sides[fi].w, eu), wy = dot(sides[fi].w, ev), wl = Math.hypot(wx, wy);
        if (wl > 1e-9) lines.push([[edge.vertices[0], edge.vertices[1]], edge.name ?? edge.id, proj2(pts[0], o, eu, ev), proj2(pts[pts.length - 1], o, eu, ev), [wx / wl, wy / wl], sb, eSz]);
        continue;
      }

      const circ = circleOf(edge.curve);
      if (!circ || len(cross(unitCross(circ.e1, circ.e2), n)) > 1e-5) {
        // General non-circular curved loop edge on this planar face (e.g. inner rim of a shelled smooth loft, #5839).
        const samples: [number, XY, XY][] = [];
        for (let si = 0; si <= 8; si++) {
          const ts = t0 + (t1 - t0) * (si / 8);
          const ev2 = evalCurve2(edge.curve, t0, t1, h, ns[fi]!, uses[fi].sense, ts);
          if (ev2) samples.push([ts, ev2[0], ev2[1]]);
        }
        if (samples.length) curves.push([new Set(edge.vertices), edge.name ?? edge.id, samples, sb, eSz, edge.curve, t0, t1, h, ns[fi]!, uses[fi].sense]);
        continue;
      }
      const c2 = proj2(circ.c, o, eu, ev), rm = sub(pMid, circ.c), rp = subScaled(rm, n, dot(rm, n)), rl = len(rp);
      if (!(rl > 1e-9 * scaleMM)) continue;
      const sg = dot(sides[fi].w, div3(rp, rl));
      if (Math.abs(sg) < 1e-4) continue;

      const pS = proj2(evaluateCurve(edge.curve, t0), o, eu, ev), pM = proj2(pMid, o, eu, ev);
      const aS = Math.atan2(pS[1] - c2[1], pS[0] - c2[0]), aM = Math.atan2(pM[1] - c2[1], pM[0] - c2[0]);
      const sw = circ.spans.reduce((acc, sp) => acc + sp.phi, 0);
      const a0 = modTau(aM - aS) <= modTau(aS - aM) ? aS : aS - sw;

      // Only merge concentric circle arcs into one bucket when they share the same setback and radius;
      // multi-patch smooth loft rims have varying wall slopes (and setbacks) by azimuth (#5896).
      const ex = circles.find(cd => dist2(cd[2], c2) <= mergeTol && Math.abs(cd[3] - circ.r) <= mergeTol && cd[4] * sg > 0 && Math.abs(cd[5] - sb) <= mergeTol && Math.abs(cd[6] - eSz) <= mergeTol);
      if (ex) {
        ex[0].add(edge.vertices[0]).add(edge.vertices[1]);
        pushIv(ex[8], a0, sw);
        if (ex[8].reduce((acc, [lo, hi]) => acc + hi - lo, 0) >= TAU - 1e-5) ex[7] = true;
        if (sb > ex[5]) { ex[5] = sb; ex[6] = eSz; }
      } else {
        const iv: [number, number][] = [];
        pushIv(iv, a0, sw);
        circles.push([new Set(edge.vertices), edge.name ?? edge.id, c2, circ.r, sg, sb, eSz, sw >= TAU - 1e-5, iv]);
      }
    }

    if (!circles.length && !curves.length) continue;
    const fn = face.name ?? face.id;

    for (let i = 0; i < circles.length; i++) {
      const a = circles[i];
      for (let j = i + 1; j < circles.length; j++) {
        const b = circles[j];
        if (sharesV(a[0], b[0])) continue;
        const dx = b[2][0] - a[2][0], dy = b[2][1] - a[2][1], d = Math.hypot(dx, dy);
        const [outer, inner] = a[3] >= b[3] ? [a, b] : [b, a];
        if (d + inner[3] <= outer[3] + mergeTol && outer[3] > inner[3] + mergeTol) {
          if (outer[4] < -1e-4 && inner[4] > 1e-4) {
            const ov = d <= mergeTol ? ovIv(outer, inner) : (() => { const th = Math.atan2(inner[2][1] - outer[2][1], inner[2][0] - outer[2][0]); return inIv(th, outer) && inIv(th, inner); })();
            if (ov) checkW(fn, outer[1], outer[5], outer[6], inner[1], inner[5], inner[6], Math.max(0, outer[3] - inner[3] - d));
          }
        } else if (d >= a[3] + b[3] - mergeTol && a[4] > 1e-4 && b[4] > 1e-4) {
          const th = Math.atan2(dy, dx);
          if (inIv(th, a) && inIv(th + Math.PI, b)) checkW(fn, a[1], a[5], a[6], b[1], b[5], b[6], Math.max(0, d - a[3] - b[3]));
        }
      }
      for (const [cv, cnm, csamps, csb, csz] of curves) {
        if (sharesV(a[0], cv)) continue;
        for (const [, q, qw] of csamps) {
          const vx = q[0] - a[2][0], vy = q[1] - a[2][1], rq = Math.hypot(vx, vy);
          if (!(rq > mergeTol)) continue;
          const th = Math.atan2(vy, vx);
          if (!inIv(th, a)) continue;
          const rdot = (vx * qw[0] + vy * qw[1]) / rq;
          if (rq < a[3] - mergeTol && a[4] < -1e-4 && rdot > 0.85) checkW(fn, a[1], a[5], a[6], cnm, csb, csz, Math.max(0, a[3] - rq));
          else if (rq > a[3] + mergeTol && a[4] > 1e-4 && rdot < -0.85) checkW(fn, a[1], a[5], a[6], cnm, csb, csz, Math.max(0, rq - a[3]));
        }
      }
      for (const [lv, lnm, la, lb, lw, lsb, lsz] of lines) {
        if (sharesV(a[0], lv)) continue;
        const ab: XY = [lb[0] - la[0], lb[1] - la[1]], ab2 = dot2(ab, ab), ca: XY = [a[2][0] - la[0], a[2][1] - la[1]];
        const q = addScaled2(la, ab, ab2 > 1e-24 ? clamp(dot2(ca, ab) / ab2, 0, 1) : 0), dSeg = dist2(a[2], q);
        if (a[4] > 1e-4 && dot2(ca, lw) > a[3] - mergeTol && dSeg > 1e-9) {
          if (dot2([q[0] - a[2][0], q[1] - a[2][1]], lw) / dSeg < -1e-4 && inIv(Math.atan2(q[1] - a[2][1], q[0] - a[2][0]), a))
            checkW(fn, a[1], a[5], a[6], lnm, lsb, lsz, Math.max(0, dSeg - a[3]));
        } else if (a[4] < -1e-4 && dSeg < a[3] + mergeTol) {
          for (const ep of [la, lb]) {
            const r: XY = [ep[0] - a[2][0], ep[1] - a[2][1]], rEp = Math.hypot(r[0], r[1]);
            if (!(rEp < a[3] - mergeTol) || dot2(r, lw) <= 1e-4 * Math.max(1, rEp)) continue;
            const s = addScaled2(r, lw, lsb), effR = a[3] - a[5];
            if ((effR < -slack || Math.hypot(s[0], s[1]) > effR + slack) && inIv(Math.atan2(s[1], s[0]), a)) {
              let lo = 0, hi = 1;
              for (let it = 0; it < 40; it++) { const m = 0.5 * (lo + hi), p = addScaled2(r, lw, lsb * m); if (Math.hypot(p[0], p[1]) < a[3] - a[5] * m) lo = m; else hi = m; }
              const meas = Math.max(a[6], lsz);
              rec(fn, a[1], lnm, meas, meas * lo, Math.max(0, a[3] - rEp));
            }
          }
        }
      }
    }
    const checkPtVsCurve = (na: string, pa: XY, wa: XY, sba: number, sza: number, dst: (typeof curves)[number]) => {
      const ds = dst[2];
      let bestK = 0, bestD = Infinity, bestLen = 0;
      for (let k = 0; k + 1 < ds.length; k++) {
        const la = ds[k][1], lb = ds[k + 1][1], ab: XY = [lb[0] - la[0], lb[1] - la[1]], ab2 = dot2(ab, ab);
        const u = ab2 > 1e-24 ? clamp(((pa[0] - la[0]) * ab[0] + (pa[1] - la[1]) * ab[1]) / ab2, 0, 1) : 0;
        const d = Math.hypot(la[0] + ab[0] * u - pa[0], la[1] + ab[1] * u - pa[1]);
        if (d < bestD) { bestD = d; bestK = k; bestLen = Math.sqrt(ab2); }
      }
      if (bestD > sba + dst[3] + bestLen + slack) return;
      const lo = ds[Math.max(0, bestK - 1)][0], hi = ds[Math.min(ds.length - 1, bestK + 2)][0];
      const tStar = goldenMin(lo, hi, t => dist2(pa, proj2(evaluateCurve(dst[5], t), o, eu, ev)));
      const ev2 = evalCurve2(dst[5], dst[6], dst[7], dst[8], dst[9], dst[10], tStar);
      if (!ev2) return;
      const dx = ev2[0][0] - pa[0], dy = ev2[0][1] - pa[1], d = Math.hypot(dx, dy);
      if (d > mergeTol && (dx * wa[0] + dy * wa[1]) > 0.85 * d && (dx * ev2[1][0] + dy * ev2[1][1]) < -0.85 * d) checkW(fn, na, sba, sza, dst[1], dst[3], dst[4], d);
    };
    for (let i = 0; i < curves.length; i++) {
      const ca = curves[i], [va, na, sa, sba, sza] = ca;
      for (const [lv, lnm, la, lb, lw, lsb, lsz] of lines) {
        if (sharesV(va, lv)) continue;
        const ab: XY = [lb[0] - la[0], lb[1] - la[1]], ab2 = dot2(ab, ab);
        for (const [, pa, wa] of sa) {
          const u = ab2 > 1e-24 ? clamp(((pa[0] - la[0]) * ab[0] + (pa[1] - la[1]) * ab[1]) / ab2, 0, 1) : 0;
          const dx = la[0] + ab[0] * u - pa[0], dy = la[1] + ab[1] * u - pa[1], d = Math.hypot(dx, dy);
          if (d > mergeTol && (dx * wa[0] + dy * wa[1]) > 0.85 * d && (dx * lw[0] + dy * lw[1]) < -0.85 * d) checkW(fn, na, sba, sza, lnm, lsb, lsz, d);
        }
        checkPtVsCurve(lnm, lerp2(la, lb, 0.5), lw, lsb, lsz, ca);
      }
      for (let j = i + 1; j < curves.length; j++) {
        const cb = curves[j];
        if (sharesV(va, cb[0])) continue;
        for (const [, pa, wa] of sa) checkPtVsCurve(na, pa, wa, sba, sza, cb);
        for (const [, pb, wb] of cb[2]) checkPtVsCurve(cb[1], pb, wb, cb[3], cb[4], ca);
      }
    }
  }

  const hit = best as [string, string, string, number, number, number] | null;
  if (hit) {
    const [fn, nA, nB, meas, lim, w] = hit, safeMax = +lim.toFixed(6), pn = kind === 'chamfer' ? 'distance' : 'radius';
    refuseFillet('RADIUS_EXCEEDS_FACE', spanMsg(`edges ${nA} and ${nB} on face ${fn}`, kind, meas, safeMax, w), {
      diagnosticCode: 'RADIUS_EXCEEDS_FACE', entityIds: [nA, nB, fn], measured: +meas.toFixed(6), limit: safeMax, unit: 'mm',
      recoveryHint: `Use a ${kind} ${pn} of at most ${safeMax} mm so competing ${kind}s do not exceed face ${fn}.`,
      ...(safeMax > 0 ? { context: { safeMax } } : {}),
    });
  }
}
