import { BrepError, type Brep } from '../brep/brep-core.js';
import { faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../core/math.js';
import { revolutionOf, type Revolution } from '../nurbs/surfaces/surface-revolution.js';
import { acrossOf, refuseFillet, type SectionSide } from './fillet-section.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Curve, Point } from '../types.js';
import type { ProfileSegmentInput } from '../features/extruded-profile-solid.js';

type XY = [number, number];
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
  // A dip between samples: golden section about each sampled local minimum.
  for (let i = 1; i < N; i++) if (inside[i] && vals[i] <= vals[i - 1] && vals[i] <= vals[i + 1]) {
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
export function fitsFaces(body: Brep, e: Brep['edges'][number], uses: Use[], ch: Chart, sides: SectionSide[], X: XY, contacts: XY[], what: string, scaleMM: number, removes: boolean): void {
  sides.forEach((side, k) => {
    const lim = { smooth: Infinity }, need = acrossOf(side, X, contacts[k]), reach = trueReach(body, uses[k].face.id, e, ch, side, X, scaleMM, removes, lim);
    const slack = side.curve.kind === 'line' ? 1e-6 * scaleMM : 1e-9;
    // (Past a smooth edge onto another surface: no closed form — the rolling ball rolls on over it, R10.4a.)
    if (need > reach + slack && lim.smooth <= reach + slack) throw new Overflow(e.id);
    if (need > reach + slack) {
      const unitOf = (x: number) => side.curve.kind === 'line' ? `${+x.toFixed(6)} mm` : `${+(x * 180 / Math.PI).toFixed(6)}°`;
      const faceName = uses[k].face.name ?? uses[k].face.id;
      refuseFillet('RADIUS_EXCEEDS_FACE', `edge ${e.name}: ${what} reaches ${unitOf(need)} into face ${faceName}, which reaches only ${unitOf(reach)} across the edge`, {
        diagnosticCode: 'RADIUS_EXCEEDS_FACE',
        entityIds: [e.name ?? e.id, faceName],
        measured: side.curve.kind === 'line' ? +need.toFixed(6) : +(need * 180 / Math.PI).toFixed(6),
        limit: side.curve.kind === 'line' ? +reach.toFixed(6) : +(reach * 180 / Math.PI).toFixed(6),
        unit: side.curve.kind === 'line' ? 'mm' : 'deg',
        recoveryHint: 'It must fit on both faces meeting at the edge, all along it (where a face narrows, there). Use a smaller size.',
      });
    }
  });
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
