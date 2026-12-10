import { resolveCadPartDim } from '@barocss/cad/internal/part-kernel';
import { add, cross, dot, len, scale, sub, unit } from '@barocss/cad/internal/part-kernel';
import { loopPerimeter, type BeadJointRef, type BeadReport, type BeadSharedComponent, type BeadSharedSeam } from './frame-weldment.js';
import { BrepError, mergeBreps, nurbsOf, type Brep } from '@barocss/cad/internal/part-kernel';
import { transformBrep } from '@barocss/cad/internal/part-kernel';
import { type XY } from '@barocss/cad/internal/part-kernel';
import { type FrameEndReport } from './frame-section.js';
import { type Point } from '@barocss/cad/internal/part-kernel';
import { type ProfileSegmentInput } from '@barocss/cad/internal/part-kernel';
import { booleanAnalytic } from '@barocss/cad/internal/part-kernel';
import { prismaticFromProfile } from '@barocss/cad/internal/part-kernel';
import { curveDomain, evaluateCurve } from '@barocss/cad/internal/part-kernel';
import { draftedExtrusion } from '@barocss/cad/internal/part-kernel';
import { planar } from '@barocss/cad/internal/part-kernel';
import { brepMassProperties } from '@barocss/cad/internal/part-kernel';
import { CadPartError, isRecord, CadPartLimits, boolean, brepOf, obliqueHalf, splitBodies, empty, volumeOfSolid, resolvedDefinition } from '@barocss/cad/internal/part-kernel';
import type { Solid, Part, Result, CadPartFeature, Tools } from '@barocss/cad/internal/part-kernel';
import { boxCorners, endName, gussetSide, MEMBER_MIN_MM, placedSolid, sectionPoint, type MemberPlace } from './part-frame-geometry.js';

/** A flat face another member offers an end, in the end's plane: its loops in the plane's (a, b) from E, and the member. */
type Landing = { readonly k: number; readonly outer: readonly XY[]; readonly holes: readonly (readonly XY[])[] };
/** A B-rep face's loop as its vertices in order, or null where an edge is not straight (its midpoint off its chord). */
function straightLoop(brep: Brep, loopId: string): Point[] | null {
  const loop = brep.loops.find(l => l.id === loopId)!, pts: Point[] = [];
  for (const cid of loop.coedges) {
    const c = brep.coedges.find(x => x.id === cid)!, e = brep.edges.find(x => x.id === c.edge)!, [v0, v1] = e.vertices.map(v => brep.vertices.find(x => x.id === v)!.point);
    const [t0, t1] = curveDomain(e.curve), mid = evaluateCurve(e.curve, (t0 + t1) / 2), chord = scale(add(v0, v1), 0.5);
    if (len(sub(mid, chord)) > 1e-9 * Math.max(1, len(sub(v1, v0)))) return null;
    pts.push(c.sense === 'forward' ? v0 : v1);
  }
  return pts;
}
/**
 * The flat faces of the frame's other members lying in the plane through E square to `out` (an end's plane, `out` out of
 * it) and facing back at it, as built (a mitre's cut kept): each face's loops in the plane's (a, b) from E.
 */
function landingFaces(byMember: ReadonlyMap<number, Part>, self: number, E: Point, out: Point, a: Point, b: Point, at: string): Landing[] {
  const found: Landing[] = [];
  for (const [k, q] of byMember) {
    if (k === self) continue;
    const P = q.memberPlace!.place;
    // (Only a member with a box side in that plane facing back: then its faces lying there.)
    const faces = [0, 1].some(ax => [1, -1].some(sign => Math.abs(dot(scale(ax === 0 ? P.F.x : P.F.y, sign), out) + 1) < 1e-9));
    if (!faces) continue;
    const brep = brepOf(q, `${at}_m${k}`), on = (v: Point) => Math.abs(dot(sub(v, E), out)) <= MEMBER_MIN_MM, uv = (v: Point): XY => [dot(sub(v, E), a), dot(sub(v, E), b)];
    for (const f of brep.faces) {
      const loops = f.loops.map(l => straightLoop(brep, l));
      if (loops.some(l => !l || !l.every(on))) continue;
      // (Facing back at the end: its outer loop runs anticlockwise about its outward normal, so its area vector is against `out`.)
      const outer = loops[0]!, n = outer.reduce((acc, v, i) => add(acc, cross(v, outer[(i + 1) % outer.length])), [0, 0, 0] as Point);
      if (dot(n, out) >= 0) continue;
      found.push({ k, outer: outer.map(uv), holes: loops.slice(1).map(l => l!.map(uv)) });
    }
  }
  return found;
}
/** A landing face as a slab `h` deep on the end's side of its plane (−out), in the end's plane frame (a, b, a × b) at E. */
function landingSlab(f: Landing, a: Point, b: Point, E: Point, out: Point, h: number, at: string): Solid {
  const W = cross(a, b), up = dot(W, out) < 0, line = (start: XY): ProfileSegmentInput => ({ kind: 'line', start });
  const solid = prismaticFromProfile({ outer: f.outer.map(line), ...(f.holes.length ? { holes: f.holes.map(h2 => h2.map(line)) } : {}), height: h, from: up ? 0 : -h, tag: at });
  return placedSolid({ kind: 'upright', solid }, a, b, W, E);
}
/**
 * Landing faces meeting along edges as one loop each: split at collinear vertices before dropping opposite edge pairs
 * (within 1e-6 mm), then chain the rest. Null where that does not close up, or with holes: use the slabs' Booleans.
 */
function mergedLandings(faces: readonly Landing[]): Landing[] | null {
  if (faces.some(f => f.holes.length)) return null;
  const same = (p: XY, q: XY) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= MEMBER_MIN_MM;
  const source: [XY, XY][] = faces.flatMap(f => f.outer.map((p, i) => [p, f.outer[(i + 1) % f.outer.length]] as [XY, XY]));
  const edges: [XY, XY][] = source.flatMap(([p, q]) => {
    const dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy), ts = [0, 1];
    for (const v of source.flat()) {
      const t = ((v[0] - p[0]) * dx + (v[1] - p[1]) * dy) / (l * l);
      if (t > 0 && t < 1 && Math.abs(dx * (v[1] - p[1]) - dy * (v[0] - p[0])) <= MEMBER_MIN_MM * l) ts.push(t);
    }
    const cut = ts.sort((a, b) => a - b).filter((t, i, all) => i === 0 || (t - all[i - 1]) * l > MEMBER_MIN_MM);
    const point = (t: number): XY => [p[0] + t * dx, p[1] + t * dy];
    return cut.slice(1).map((t, i) => [point(cut[i]), point(t)] as [XY, XY]);
  });
  const kept = edges.filter(([p, q]) => !edges.some(([r, t]) => same(p, t) && same(q, r)));
  const loops: XY[][] = [], used = new Set<number>();
  for (let i = 0; i < kept.length; i++) {
    if (used.has(i)) continue;
    const loop: XY[] = [kept[i][0]];
    let at = i;
    for (let guard = 0; guard <= kept.length; guard++) {
      used.add(at);
      const end = kept[at][1];
      if (same(end, loop[0])) break;
      loop.push(end);
      const next = kept.findIndex((e, j) => !used.has(j) && same(e[0], end));
      if (next < 0) return null;
      at = next;
    }
    loops.push(loop);
  }
  // (Loops run as the faces' outer loops did: the other way round, a hole — in the outer loop it lies in.)
  const area = (P: readonly XY[]) => P.reduce((A, p, i) => A + p[0] * P[(i + 1) % P.length][1] - P[(i + 1) % P.length][0] * p[1], 0) / 2;
  const sign = Math.sign(area(faces[0].outer)), outers = loops.filter(l => Math.sign(area(l)) === sign), holes = loops.filter(l => Math.sign(area(l)) !== sign);
  const within = (X: XY, P: readonly XY[]) => { let w = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) if ((P[i][1] > X[1]) !== (P[j][1] > X[1]) && X[0] < (P[j][0] - P[i][0]) * (X[1] - P[i][1]) / (P[j][1] - P[i][1]) + P[i][0]) w = !w; return w; };
  return outers.map(outer => ({ k: faces[0].k, outer, holes: holes.filter(h => within(h[0], outer)) }));
}
/** Whether segment A–B (in the plane's (a, b)) lies on an edge of a landing face's loops. */
function onLandingEdge(A: XY, B: XY, f: Landing): boolean {
  const tol = 1e-6;
  for (const P of [f.outer, ...f.holes]) for (let i = 0; i < P.length; i++) {
    const p = P[i], q = P[(i + 1) % P.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const off = (X: XY) => Math.abs((q[0] - p[0]) * (X[1] - p[1]) - (q[1] - p[1]) * (X[0] - p[0])) / l, along = (X: XY) => ((X[0] - p[0]) * (q[0] - p[0]) + (X[1] - p[1]) * (q[1] - p[1])) / l;
    if (off(A) < tol && off(B) < tol && [A, B].every(X => along(X) >= -tol && along(X) <= l + tol)) return true;
  }
  return false;
}
/** The parts of a loop's straight sides (in the plane's (a, b)) lying on a landing face's edge: flush, no fillet there (mm). */
function flushLength(loop: readonly ProfileSegmentInput[], toPlane: (p: XY) => XY, faces: readonly Landing[]): number {
  let flush = 0;
  for (let i = 0; i < loop.length; i++) {
    const g = loop[i];
    if (g.kind !== 'line') continue;
    const A = toPlane(g.start), B = toPlane(loop[(i + 1) % loop.length].start);
    if (faces.some(f => onLandingEdge(A, B, f))) flush += Math.hypot(B[0] - A[0], B[1] - A[1]);
  }
  return flush;
}
/** Whether point X lies inside (or on) a convex loop. */
function inConvex(X: XY, P: readonly XY[]): boolean {
  let sign = 0;
  for (let i = 0; i < P.length; i++) {
    const p = P[i], q = P[(i + 1) % P.length], c = (q[0] - p[0]) * (X[1] - p[1]) - (q[1] - p[1]) * (X[0] - p[0]);
    if (Math.abs(c) <= 1e-9 * Math.max(1, Math.hypot(q[0] - p[0], q[1] - p[1]))) continue;
    if (sign && Math.sign(c) !== sign) return false;
    sign = Math.sign(c);
  }
  return true;
}
const convexLoop = (P: readonly XY[]): boolean => P.every((_, i) => inConvex(P[(i + 2) % P.length], P)) && P.length >= 3;
/** A B-rep with every id prefixed (and every reference to one), so several can be merged into one as bodies of their own. */
function prefixedIds(b: Brep, p: string): Brep {
  const r = (x: string) => p + x;
  return { ...b, bodies: b.bodies.map(x => ({ ...x, id: r(x.id), shells: x.shells.map(r) })), shells: b.shells.map(x => ({ ...x, id: r(x.id), body: r(x.body), faces: x.faces.map(r) })),
    faces: b.faces.map(x => ({ ...x, id: r(x.id), shell: r(x.shell), loops: x.loops.map(r) })), loops: b.loops.map(x => ({ ...x, id: r(x.id), face: r(x.face), coedges: x.coedges.map(r) })),
    coedges: b.coedges.map(x => ({ ...x, id: r(x.id), edge: r(x.edge), loop: r(x.loop), next: r(x.next), prev: r(x.prev), twin: x.twin === null ? null : r(x.twin) })),
    edges: b.edges.map(x => ({ ...x, id: r(x.id), vertices: [r(x.vertices[0]), r(x.vertices[1])] as const })), vertices: b.vertices.map(x => ({ ...x, id: r(x.id) })) };
}
/** A loop in an end's own frame: as it is at an end; its x and y swapped at a start (so the axis turns and the frame stays right-handed). */
function endLoop(loop: readonly ProfileSegmentInput[], end: 0 | 1): ProfileSegmentInput[] {
  if (end) return [...loop];
  return loop.map(g => g.kind === 'line'
    ? { kind: 'line', start: [g.start[1], g.start[0]] as XY }
    : g.kind === 'arc'
      ? { kind: 'arc', start: [g.start[1], g.start[0]] as XY, center: [g.center[1], g.center[0]] as XY, direction: g.direction === 'ccw' ? 'cw' : 'ccw' }
      : { ...g, start: [g.start[1], g.start[0]] as XY, controlPoints: g.controlPoints.map(p => [p[1], p[0]] as XY) });
}
/** Whether a member's section box offset by z, in the end's plane (a, b) from E, lies within one convex landing face (no clipping needed). */
function landsWithin(P: MemberPlace, E: Point, a: Point, b: Point, z: number, f: Landing): boolean {
  if (f.holes.length || !convexLoop(f.outer)) return false;
  const pts = boxCorners(P, E).map(v => [dot(sub(v, E), a), dot(sub(v, E), b)] as XY);
  const lo = [Math.min(...pts.map(p => p[0])) - z, Math.min(...pts.map(p => p[1])) - z], hi = [Math.max(...pts.map(p => p[0])) + z, Math.max(...pts.map(p => p[1])) + z];
  return ([[lo[0], lo[1]], [hi[0], lo[1]], [hi[0], hi[1]], [lo[0], hi[1]]] as XY[]).every(X => inConvex(X, f.outer));
}
/** An ordered trim's complete end from its actual cutter faces, never from its nominal joint point. */
function orderedBeadPlane(part: Part, e: FrameEndReport, out: Point, where: string, fail: Tools['fail']): { origin: Point; normal: Point } {
  const refuse = (): never => fail('PARAMETER', `[BEAD_SEAM_NOT_PLANAR] ${where} is trimmed to an envelope or a body: its complete seam is not one plane's loop`);
  if (!e.rank || !e.against?.length) return refuse();
  const at = part.memberPlace!.at, frameAt = at.slice(0, at.lastIndexOf('.m')), brep = brepOf(part, at.replace(/\./g, '_'));
  // Envelope faces keep their producer's name through the ordered Boolean cuts (FR3b).
  const named = (name: string | undefined, prefix: string) => name === prefix || name?.startsWith(`${prefix}#`) === true;
  const caps = brep.faces.filter(f => e.against!.some(k => named(f.name, `${frameAt}_env${k}`)));
  // A surviving run-on cap means only part of the section reached the cutters: no full end plane.
  if (!caps.length || brep.faces.some(f => named(f.name, `${at}.${e.end}`))) return refuse();
  const planes = caps.map(f => planar(nurbsOf(f)));
  if (planes.some(p => !p)) return refuse();
  const first = planes[0]!, normal = scale(first.normal, caps[0].sense === 'forward' ? 1 : -1);
  if (planes.some(p => len(cross(p!.normal, normal)) > 1e-9 || Math.abs(dot(sub(p!.origin, first.origin), normal)) > MEMBER_MIN_MM)) return refuse();
  const angle = Math.atan2(len(cross(normal, out)), dot(normal, out)) * 180 / Math.PI;
  if (angle > 1e-9) fail('PARAMETER', `[BEAD_ANGLE] ${where} meets its face at ${+angle.toFixed(6)}° from square: fillets on oblique ends are not modelled yet`);
  return { origin: first.origin, normal };
}
// ---- shared endpoint bead ownership (D170) ------------------------------------------------------------
export type EndpointBead = Extract<CadPartFeature, { kind: 'weld-bead' }> & { readonly on: BeadJointRef };
export function isEndpointBead(f: CadPartFeature): f is EndpointBead {
  const on: unknown = f.kind === 'weld-bead' ? f.on : undefined;
  return isRecord(on) && Number.isInteger(on.member) && (on.end === 'start' || on.end === 'end');
}
const jointOrder = (a: BeadJointRef, b: BeadJointRef) => a.member - b.member || (a.end === b.end ? 0 : a.end === 'start' ? -1 : 1);
const jointKey = (j: BeadJointRef) => `${j.member}:${j.end}`;
/** Peer edits invalidate an owned result even when its own authored feature has not changed. */
export function endpointContext(features: readonly CadPartFeature[], frame: string, parameters: Readonly<Record<string, number>>): unknown {
  return features.filter((f): f is EndpointBead => isEndpointBead(f) && f.frame === frame).sort((a, b) => jointOrder(a.on, b.on) || a.id.localeCompare(b.id)).map(f => [f.id, resolvedDefinition(f, parameters)]);
}
type BeadEndGeometry = { readonly edges: readonly Brep['edges'][number][]; readonly out: Point; readonly axes: readonly [Point, Point, Point] };
type BeadCandidate = { readonly feature: EndpointBead; readonly joint: BeadJointRef; readonly part?: Part; readonly end?: BeadEndGeometry; readonly leg?: number; readonly nominal?: Part; readonly error?: CadPartError };
type SharedBeadPair = { readonly a: number; readonly b: number; readonly runs: readonly (readonly [Point, Point])[]; readonly overlap?: Brep; readonly uncertain: boolean };
function beadDimension(v: unknown, parameters: Readonly<Record<string, number>>, at: string): number {
  let x: unknown = v;
  if (isRecord(v)) {
    const resolved = resolveCadPartDim(v, parameters);
    if (resolved === null) throw new CadPartError('PARAMETER', at, 'leg: unknown parameter');
    x = resolved;
  }
  if (typeof x !== 'number' || !Number.isFinite(x) || !(x > 0) || x > CadPartLimits.length) throw new CadPartError('PARAMETER', at, 'leg must be a finite positive length within 10000 mm');
  return x;
}
/** Actual end faces, including an unsupported ordered/curved end, provide the boundary for refusal discovery. */
function beadEndGeometry(part: Part, joint: BeadJointRef): BeadEndGeometry {
  const P = part.memberPlace!.place, start = part.member!.start as Point, e = part.member!.ends?.find(x => x.end === joint.end);
  const out = scale(P.u, joint.end === 'end' ? 1 : -1), at = part.memberPlace!.at, b = brepOf(part, at.replace(/\./g, '_'));
  const frameAt = at.slice(0, at.lastIndexOf('.m')), named = (name: string | undefined, prefix: string) => name === prefix || name?.startsWith(`${prefix}#`) === true;
  const origin = e?.plane?.origin as Point | undefined ?? add(start, scale(P.u, joint.end === 'end' ? part.memberPlace!.lengthMM + part.memberPlace!.extend[1] : -part.memberPlace!.extend[0]));
  const faces = b.faces.filter(f => {
    if (e?.rank && e.against?.some(k => named(f.name, `${frameAt}_env${k}`))) return true;
    if (named(f.name, `${at}.${joint.end}`) || named(f.name, `${at}.${joint.end}.butt`)) return true;
    if (!e?.plane) return false;
    const p = planar(nurbsOf(f));
    return !!p && len(cross(p.normal, e.plane.normal as Point)) <= 1e-9 && Math.abs(dot(sub(p.origin, origin), e.plane.normal as Point)) <= MEMBER_MIN_MM;
  });
  const loops = new Set(faces.flatMap(f => f.loops)), coedges = b.coedges.filter(c => loops.has(c.loop)), edges = new Set(coedges.map(c => c.edge));
  return { edges: b.edges.filter(x => edges.has(x.id)), out, axes: [P.F.x, P.F.y, P.u] };
}
function beadStraightEdge(edge: Brep['edges'][number]): readonly [Point, Point] | null {
  // A rational linear curve is straight regardless of its parametrisation; higher-degree curves are not admitted.
  const c = edge.curve;
  if (c.degree !== 1 || c.controlPoints.length !== 2) return null;
  const [lo, hi] = curveDomain(c);
  return [evaluateCurve(c, lo), evaluateCurve(c, hi)];
}
/** Collinear overlap of actual boundary edges; touching at a point is not a seam. */
function commonBeadRuns(a: BeadEndGeometry, b: BeadEndGeometry): (readonly [Point, Point])[] {
  const runs: [Point, Point][] = [];
  for (const ea of a.edges) for (const eb of b.edges) {
    const A = beadStraightEdge(ea), B = beadStraightEdge(eb);
    if (!A || !B) continue;
    const d = unit(sub(A[1], A[0])), L = len(sub(A[1], A[0]));
    if (len(cross(sub(B[0], A[0]), d)) > MEMBER_MIN_MM || len(cross(sub(B[1], A[0]), d)) > MEMBER_MIN_MM) continue;
    const t = B.map(p => dot(sub(p, A[0]), d)), lo = Math.max(0, Math.min(...t)), hi = Math.min(L, Math.max(...t));
    if (hi - lo > MEMBER_MIN_MM) runs.push([add(A[0], scale(d, lo)), add(A[0], scale(d, hi))]);
  }
  // Coalesce split edges and duplicate coedges on one run, but never bridge a gap.
  const merged: [Point, Point][] = [];
  for (const run of runs) {
    let current = run;
    for (let i = 0; i < merged.length;) {
      const p = merged[i], d = unit(sub(current[1], current[0])), L = len(sub(current[1], current[0]));
      const t = p.map(x => dot(sub(x, current[0]), d));
      if (p.every(x => len(cross(sub(x, current[0]), d)) <= MEMBER_MIN_MM) && Math.max(...t) >= -MEMBER_MIN_MM && Math.min(...t) <= L + MEMBER_MIN_MM) {
        const O = current[0]; current = [add(O, scale(d, Math.min(0, ...t))), add(O, scale(d, Math.max(L, ...t)))]; merged.splice(i, 1); i = 0;
      } else i++;
    }
    merged.push(current);
  }
  return merged;
}
function beadBoxesApart(a: Brep, b: Brep): boolean {
  const box = (r: Brep) => { const points = r.faces.flatMap(f => nurbsOf(f).controlPoints.flat()); return [0, 1, 2].map(k => [Math.min(...points.map(p => p[k])), Math.max(...points.map(p => p[k]))]); };
  const A = box(a), B = box(b);
  return A.some((p, k) => p[1] <= B[k][0] + 1e-9 || B[k][1] <= p[0] + 1e-9);
}
/** A manifest describes declared endpoints of this frame, never the discovered components. */
function beadManifestProblem(f: EndpointBead, candidates: readonly BeadCandidate[], parameters: Readonly<Record<string, number>>): string | null {
  const s: unknown = f.sharing;
  if (!isRecord(s) || Object.keys(s).some(k => !['version', 'policy', 'joints'].includes(k)) || s.version !== 1 || s.policy !== 'equal-length' || !Array.isArray(s.joints)) return 'give sharing version 1, equal-length policy and the complete frame endpoint manifest';
  const expected = new Map(candidates.map(c => [jointKey(c.joint), c])), seen = new Set<string>();
  for (const j of Array.from(s.joints) as unknown[]) {
    if (!isRecord(j) || Object.keys(j).some(k => !['member', 'end', 'leg'].includes(k)) || !Number.isInteger(j.member) || (j.end !== 'start' && j.end !== 'end')) return 'each manifest joint must give member, end and leg';
    const key = jointKey(j as unknown as BeadJointRef), actual = expected.get(key);
    if (seen.has(key)) return 'the frame manifest repeats a joint';
    seen.add(key);
    if (!actual) return 'a manifest joint has no declared endpoint bead';
    let declared: number;
    try { declared = beadDimension(actual.feature.leg, parameters, actual.feature.id); }
    catch {
      // An invalid declared leg belongs to its actual component. A faithful frame manifest must not
      // turn that one intrinsic error into a refusal of every independent component in this frame.
      if (JSON.stringify(j.leg) !== JSON.stringify(actual.feature.leg)) return 'an invalid manifest leg differs from its declared endpoint bead';
      continue;
    }
    try { if (beadDimension(j.leg, parameters, f.id) !== declared) return 'manifest leg differs from the declared endpoint bead'; }
    catch { return 'a manifest leg is unresolved or invalid'; }
  }
  return seen.size !== expected.size ? 'the frame manifest omits a declared endpoint bead' : null;
}
/** Prove the one supported shared shape from the actual overlap, not from a nominal endpoint or a volume fraction. */
function sharedBeadPath(a: BeadCandidate, b: BeadCandidate, pair: SharedBeadPair): readonly [Point, Point] | null {
  if (!a.end || !b.end || !a.part || !b.part || a.leg !== b.leg || a.feature.inner || b.feature.inner || pair.uncertain || !pair.overlap || pair.overlap.bodies.length !== 1 || pair.runs.length !== 1) return null;
  if ([a, b].some(c => [c.part!.memberPlace!.place.shape.outer, ...c.part!.memberPlace!.place.shape.holes].some(loop => loop.some(g => g.kind !== 'line')))) return null;
  const A = a.end, B = b.end, z = a.leg!;
  if (Math.abs(dot(A.out, B.out)) > 1e-9 || !pair.overlap.faces.every(f => !!planar(nurbsOf(f)))) return null;
  const along = (p: Point) => A.axes.map(d => dot(sub(p, a.part!.member!.start as Point), d));
  let [p, q] = pair.runs[0];
  const x = along(p), y = along(q), first = x.findIndex((v, k) => Math.abs(v - y[k]) > MEMBER_MIN_MM);
  if (first < 0) return null;
  if (x[first] > y[first]) [p, q] = [q, p];
  const direction = unit(sub(q, p));
  if (Math.abs(dot(direction, A.out)) > 1e-9 || Math.abs(dot(direction, B.out)) > 1e-9) return null;
  // The shared run must cover both complete authored end-boundary runs. A shorter overlap is not V1.
  for (const end of [A, B]) {
    const intervals = end.edges.map(beadStraightEdge).filter((e): e is readonly [Point, Point] => !!e && e.every(v => len(cross(sub(v, p), direction)) <= MEMBER_MIN_MM)).map(e => e.map(v => dot(sub(v, p), direction)));
    if (!intervals.length || Math.abs(Math.min(...intervals.flat())) > MEMBER_MIN_MM || Math.abs(Math.max(...intervals.flat()) - len(sub(q, p))) > MEMBER_MIN_MM) return null;
  }
  const expected = [p, add(p, scale(A.out, -z)), add(p, scale(B.out, -z)), q, add(q, scale(A.out, -z)), add(q, scale(B.out, -z))];
  const vertices = pair.overlap.vertices.map(v => v.point);
  // All six corners and only points on their straight edges: no partial triangular coverage or second run.
  const onEdge = (v: Point) => expected.some((u, i) => expected.some((w, j) => {
    if (j <= i || !((i < 3 && j < 3) || (i >= 3 && j >= 3) || j === i + 3)) return false;
    const d = sub(w, u), t = dot(sub(v, u), d) / dot(d, d);
    return t >= -1e-9 && t <= 1 + 1e-9 && len(sub(v, add(u, scale(d, t)))) <= MEMBER_MIN_MM;
  }));
  if (!expected.every(u => vertices.some(v => len(sub(v, u)) <= MEMBER_MIN_MM)) || !vertices.every(onEdge)) return null;
  const V = brepMassProperties(pair.overlap, 1).volume, want = len(sub(q, p)) * z * z / 2;
  if (Math.abs(V - want) > 1e-9 * Math.max(1, want)) return null;
  return [p, q];
}
/** Keep exclusive material intact and split only native bodies containing the shared prism. */
function ownedEndpointBead(candidate: BeadCandidate, overlap: Brep, seam: Omit<BeadSharedSeam, 'ownedSharedVolume'>): Result {
  const nominal = candidate.nominal!, brep = brepOf(nominal, candidate.feature.id), [p, q] = seam.path as readonly [Point, Point];
  const n = unit(sub(q, p)), midpoint = scale(add(p, q), 0.5), x = candidate.end!.out, y = cross(n, x), below = seam.ownedInterval[0] === 0;
  const R = Math.max(1, ...brep.vertices.map(v => len(sub(v.point, midpoint)))) + 1, id = candidate.feature.id.replace(/\./g, '_');
  const half = obliqueHalf(midpoint, n, x, y, R, !below, `${id}_ownership`);
  const unowned = boolean({ kind: 'brep', brep: overlap }, half, 'intersection', `${id}_unowned`);
  const removed = volumeOfSolid(unowned), ownedSharedVolume = brepMassProperties(overlap, 1).volume - removed;
  const parts = splitBodies(brep).map((body, i) => {
    const shared = booleanAnalytic(body, overlap, 'intersection', { id: `${id}_shared${i}` });
    if (!shared.bodies.length) return prefixedIds(body, `exclusive${i}:`);
    const kept = boolean({ kind: 'brep', brep: body }, unowned, 'difference', `${id}_owned${i}`);
    return prefixedIds(brepOf({ solid: kept }, `${id}_owned${i}`), `owned${i}:`);
  });
  const owned = mergeBreps(parts, { family: 'weld-bead', id }), volumeMM3 = brepMassProperties(owned, 1).volume;
  if (Math.abs(volumeMM3 - (nominal.bead!.nominalVolume - removed)) > 1e-9 * Math.max(1, volumeMM3)) throw new CadPartError('GEOMETRY', candidate.feature.id, 'owned partition did not preserve exclusive material');
  return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: owned }, bead: { ...nominal.bead!, volume: volumeMM3, sharedSeams: [{ ...seam, ownedSharedVolume: ownedSharedVolume }] } }] };
}
/** Discover the actual graph first, then plan every component before exposing either participant. */
export function planEndpointBeads(features: readonly CadPartFeature[], byMember: ReadonlyMap<number, Part>, frame: string, parameters: Readonly<Record<string, number>>): Map<string, Result | CadPartError> {
  const candidates: BeadCandidate[] = features.filter((f): f is EndpointBead => isEndpointBead(f) && f.frame === frame).sort((a, b) => jointOrder(a.on, b.on) || a.id.localeCompare(b.id)).map(feature => {
    const joint: BeadJointRef = { member: feature.on.member, end: feature.on.end }, part = byMember.get(joint.member), at = feature.id;
    const fail: Tools['fail'] = (code, detail, diagnostic) => { throw new CadPartError(code, at, detail, undefined, diagnostic); };
    let end: BeadEndGeometry | undefined, leg: number | undefined;
    try {
      if (!part || joint.member < 0) fail('REFERENCE', `${frame} has no member ${joint.member}`);
      const jointReport = part!.member?.ends?.find(e => e.end === joint.end);
      if ((jointReport?.gap ?? 0) > 0 || jointReport?.kind === 'notch') fail('PARAMETER', '[BEAD_SEAM_NOT_PLANAR] positive gaps and cutter notches do not admit contact fillets');
      end = beadEndGeometry(part!, joint);
      leg = beadDimension(feature.leg, parameters, at);
      if (feature.inner !== undefined && typeof feature.inner !== 'boolean') fail('INPUT', 'inner must be true or false');
      const result = endBead(byMember, part!, frame, joint.member, joint.end === 'end' ? 1 : 0, leg, feature.inner === true, at, fail) as Extract<Result, { kind: 'solid' }>;
      return { feature, joint, part, end, leg, nominal: result.parts[0] };
    } catch (cause) {
      const error = cause instanceof CadPartError ? cause : new CadPartError('GEOMETRY', at, cause instanceof Error ? cause.message : String(cause));
      return { feature, joint, part, end, leg, error };
    }
  });
  const pairs: SharedBeadPair[] = [], neighbours = candidates.map(() => new Set<number>());
  for (let a = 0; a < candidates.length; a++) for (let b = a + 1; b < candidates.length; b++) {
    const A = candidates[a], B = candidates[b], runs = A.end && B.end ? commonBeadRuns(A.end, B.end) : [];
    let overlap: Brep | undefined, uncertain = false;
    if (A.nominal && B.nominal) {
      const ab = brepOf(A.nominal, A.feature.id), bb = brepOf(B.nominal, B.feature.id);
      if (!beadBoxesApart(ab, bb)) {
        try { const r = booleanAnalytic(ab, bb, 'intersection', { id: `shared_${a}_${b}` }); if (r.bodies.length) overlap = r; }
        catch (cause) {
          if (!(cause instanceof BrepError)) throw cause;
          if (!runs.length) throw new CadPartError('PARAMETER', A.feature.id, `[BEAD_SHARED_UNSUPPORTED] overlap failed without a proved boundary component: ${cause.message}`);
          uncertain = true;
        }
      }
    } else uncertain = runs.length > 0;
    if (overlap || uncertain || jointKey(A.joint) === jointKey(B.joint)) {
      pairs.push({ a, b, runs, overlap, uncertain }); neighbours[a].add(b); neighbours[b].add(a);
    }
  }
  const plan = new Map<string, Result | CadPartError>(), visited = new Set<number>();
  for (let start = 0; start < candidates.length; start++) {
    if (visited.has(start)) continue;
    const component = [start]; visited.add(start);
    for (let k = 0; k < component.length; k++) for (const next of neighbours[component[k]]) if (!visited.has(next)) { visited.add(next); component.push(next); }
    component.sort((a, b) => jointOrder(candidates[a].joint, candidates[b].joint));
    const group = component.map(k => candidates[k]), shared = component.length > 1;
    const joints = [...new Map(group.map(c => [jointKey(c.joint), c.joint])).values()], sharedComponent: BeadSharedComponent | undefined = shared ? { frame, joints } : undefined;
    const refuse = (tag: 'BEAD_SHARED_CONTEXT' | 'BEAD_SHARED_UNSUPPORTED', detail: string) => {
      for (const c of group) plan.set(c.feature.id, new CadPartError('PARAMETER', c.feature.id, `[${tag}] ${detail}`, sharedComponent));
    };
    const problem = group.map(c => c.feature.sharing !== undefined || shared ? beadManifestProblem(c.feature, candidates, parameters) : null).find(Boolean);
    if (problem) { refuse('BEAD_SHARED_CONTEXT', problem); continue; }
    if (shared && group.some(c => Object.keys(c.feature.on).some(k => k !== 'member' && k !== 'end'))) { refuse('BEAD_SHARED_CONTEXT', 'endpoint flags are inconsistent with the manifest'); continue; }
    if (shared && (group.length !== 2 || joints.length !== 2)) { refuse(joints.length !== group.length ? 'BEAD_SHARED_CONTEXT' : 'BEAD_SHARED_UNSUPPORTED', 'only two distinct endpoint beads on one complete straight seam are supported'); continue; }
    if (shared && group.some(c => c.leg === undefined)) { refuse('BEAD_SHARED_CONTEXT', 'a declared participant leg is unresolved or invalid'); continue; }
    const error = group.find(c => c.error)?.error;
    if (error) {
      for (const c of group) plan.set(c.feature.id, shared ? new CadPartError('PARAMETER', c.feature.id, `[BEAD_SHARED_UNSUPPORTED] ${error.message}`, sharedComponent) : error);
      continue;
    }
    if (!shared) { const c = group[0]; plan.set(c.feature.id, { kind: 'solid', parts: [c.nominal!] }); continue; }
    const pair = pairs.find(p => p.a === component[0] && p.b === component[1])!, [a, b] = group;
    try {
      const path = sharedBeadPath(a, b, pair);
      if (!path) { refuse('BEAD_SHARED_UNSUPPORTED', 'requires equal legs, outer sharp square ends and one complete straight triangular shared prism'); continue; }
      const lengthMM = len(sub(path[1], path[0])), nominalSharedVolume = brepMassProperties(pair.overlap!, 1).volume;
      const id = JSON.stringify(['shared-seam-v1', frame, joints]), refs = joints as [BeadJointRef, BeadJointRef];
      // Commit both planned results together. A partition error leaves neither nominal participant available.
      const results = group.map((c, i) => ownedEndpointBead(c, pair.overlap!, { id, joints: refs, path: path, length: lengthMM, ownedInterval: i === 0 ? [0, 0.5] : [0.5, 1], nominalSharedVolume: nominalSharedVolume }));
      group.forEach((c, i) => plan.set(c.feature.id, results[i]));
    } catch (cause) {
      refuse('BEAD_SHARED_UNSUPPORTED', `owned B-rep partition failed: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  return plan;
}

/**
 * A fillet bead on a member's end landing square on other members' flat faces (FRk2, D166): the end's outer loop offset
 * by the leg, drafted 45° back along the member, less its envelope, kept on the faces it lands on; with `inner`, the
 * bore's fillet too. Refused: a mitre (`BEAD_KIND`: a groove weld's seam only), an end that is no plane
 * (`BEAD_SEAM_NOT_PLANAR`), an end at an angle to its face (`BEAD_ANGLE`), landing on no member (`BEAD_KIND`), a leg
 * larger than a concave round or the bore's rounds allow (`BEAD_SIZE`).
 */
export function endBead(byMember: ReadonlyMap<number, Part>, part: Part, frame: string, k: number, end: 0 | 1, z: number, inner: boolean, at: string, fail: Tools['fail']): Result {
  const { place: P, lengthMM: L, extend } = part.memberPlace!, report = part.member!, e = report.ends?.find(x => x.end === endName(end)), where = `member ${k}'s ${endName(end)}`;
  if ((e?.gap ?? 0) > 0 || e?.kind === 'notch') fail('PARAMETER', `[BEAD_SEAM_NOT_PLANAR] ${where} has a positive gap or cutter notch: contact fillets are not supported`);
  if (e?.kind === 'mitre') fail('PARAMETER', `[BEAD_KIND] ${where} is mitred: a mitre takes a groove weld (its seam only), not a fillet`);
  if (e?.kind === 'cope') fail('PARAMETER', `[BEAD_SEAM_NOT_PLANAR] ${where} is coped: its seam is no plane's loop`);
  if (e?.angle !== undefined && Math.abs(e.angle) > 1e-9) fail('PARAMETER', `[BEAD_ANGLE] ${where} meets its face at ${+e.angle.toFixed(6)}° from square: fillets on oblique ends are not modelled yet`);
  const out = end ? P.u : scale(P.u, -1), plane = e?.plane ?? (e?.kind === 'trim' ? orderedBeadPlane(part, e, out, where, fail) : undefined);
  const start = report.start as unknown as Point, zE = plane ? dot(sub(plane.origin as Point, start), P.u) : end ? L + extend[1] : -extend[0];
  const E = add(start, scale(P.u, zE));
  let faces = landingFaces(byMember, k, E, out, P.F.x, P.F.y, at);
  {
    // (Only the faces under its footprint: the section's box offset by the leg.)
    const pts = boxCorners(P, E).map(v => [dot(sub(v, E), P.F.x), dot(sub(v, E), P.F.y)]), lo = [Math.min(...pts.map(p => p[0])) - z, Math.min(...pts.map(p => p[1])) - z], hi = [Math.max(...pts.map(p => p[0])) + z, Math.max(...pts.map(p => p[1])) + z];
    const overlaps = (f: Landing) => { const xs = f.outer.map(p => p[0]), ys = f.outer.map(p => p[1]); return Math.min(...xs) < hi[0] - 1e-9 && Math.max(...xs) > lo[0] + 1e-9 && Math.min(...ys) < hi[1] - 1e-9 && Math.max(...ys) > lo[1] + 1e-9; };
    faces = faces.filter(overlaps);
  }
  if (!faces.length) fail('PARAMETER', `[BEAD_KIND] ${where} lands on no member's flat face of ${frame}: nothing to weld it to`);
  // The end's own frame: the section's x and y (swapped at a start), W out of the end; the end's plane at zP.
  const X = end ? P.F.x : P.F.y, Y = end ? P.F.y : P.F.x, o = sectionPoint(P.F, -P.q[0], -P.q[1], start), zP = end ? zE : -zE, id = at.replace(/\./g, '_');
  const drafted = (loop: readonly ProfileSegmentInput[], draft: number, tag: string): Solid => {
    try { return placedSolid({ kind: 'brep', brep: draftedExtrusion({ profile: endLoop(loop, end), z0: zP - z, z1: zP, draft: draft, tag, id: tag.replace(/\./g, '_') }) }, X, Y, out, o); }
    catch (cause) { if (cause instanceof BrepError) return fail('PARAMETER', `[BEAD_SIZE] ${where}: a leg of ${z} mm does not fit its ${draft < 0 ? 'outline' : 'bore'} (a concave round or the bore's rounds under the leg)`); throw cause; }
  };
  const prism = (loop: readonly ProfileSegmentInput[], from: number, h: number, tag: string): Solid => placedSolid({ kind: 'upright', solid: prismaticFromProfile({ outer: endLoop(loop, end), height: h, from: from, tag }) }, X, Y, out, o);
  let bead = boolean(drafted(P.shape.outer, -45, `${at}.fillet`), prism(P.shape.outer, zP - z - 1, z + 1, `${at}.on.m${k}`), 'difference', id);
  if (inner) {
    if (P.shape.holes.length !== 1) fail('PARAMETER', `[BEAD_KIND] ${where}: its section has ${P.shape.holes.length ? `${P.shape.holes.length} bores` : 'no bore'}: no inner fillet to weld`);
    bead = boolean(bead, boolean(prism(P.shape.holes[0], zP - z, z, `${at}.bore`), drafted(P.shape.holes[0], 45, `${at}.inner`), 'difference', id), 'union', id);
  }
  // Kept on the faces it lands on: past a face's flat (a flush side), no fillet.
  if (!faces.some(f => landsWithin(P, E, P.F.x, P.F.y, z, f))) {
    const merged = faces.length > 1 ? mergedLandings(faces) : null, slabs = merged ?? faces, base = bead;
    try {
      let slab = landingSlab(slabs[0], P.F.x, P.F.y, E, out, z + 1, `${at}.cut`);
      for (let i = 1; i < slabs.length; i++) slab = boolean(slab, landingSlab(slabs[i], P.F.x, P.F.y, E, out, z + 1, `${at}.cut`), 'union', id);
      bead = boolean(base, slab, 'intersection', id);
    } catch (cause) {
      if (!(cause instanceof CadPartError || cause instanceof BrepError) || faces.length < 2) throw cause;
      // (Two fillets meeting only along a line — an end's corner at the faces' inside corner — are no one solid: each
      // face's piece is a body of its own.)
      const pieces = faces.map((f, i) => boolean(base, landingSlab(f, P.F.x, P.F.y, E, out, z + 1, `${at}.cut`), 'intersection', `${id}_p${i}`)).filter(q => !empty(q));
      bead = { kind: 'brep', brep: mergeBreps(pieces.map((q, i) => prefixedIds(transformBrep(brepOf({ solid: q }, `${id}_p${i}`), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1] }, n => `${n}#${i + 1}`), `p${i}:`)), { family: 'weld-bead', id }) };
    }
  }
  if (empty(bead)) fail('PARAMETER', `[BEAD_SIZE] ${where}: no fillet is left on the faces it lands on`);
  const flush = flushLength(P.shape.outer, q => [q[0] - P.q[0], q[1] - P.q[1]], (faces.length > 1 ? mergedLandings(faces) : null) ?? faces);
  const perimeter = loopPerimeter(P.shape.outer) + (inner ? loopPerimeter(P.shape.holes[0]) : 0);
  const bead_: BeadReport = { frame, on: { member: k, end: endName(end) }, kind: 'fillet', leg: z, throat: z / Math.SQRT2, meets: [...new Set(faces.map(f => f.k))], seam: { length: perimeter, flush: flush, exact: true, ...(inner ? { inner: true as const } : {}) }, volume: volumeOfSolid(bead), nominalVolume: volumeOfSolid(bead), sharedSeams: [], corner: 'mitred' };
  return { kind: 'solid', parts: [{ solid: bead, bead: bead_ }] };
}
/**
 * The fillets along a gusset's two seams, on both its faces (FRk2, D166): each a right triangle of legs z on the
 * member's face and the gusset's, run the seam's length: (l − c)·z² a seam. Refused `BEAD_SIZE` where the clip is under
 * the leg (the corner leaves the fillets no room) or the fillets run off a member's flat face.
 */
export function gussetBead(byMember: ReadonlyMap<number, Part>, gp: Part, frame: string, gusset: string, z: number, at: string, fail: Tools['fail']): Result {
  const G = gp.gussetPlace!, [l1, l2] = G.legs, c = G.clip, id = at.replace(/\./g, '_');
  if (c < z - 1e-9) fail('PARAMETER', `[BEAD_SIZE] gusset ${gusset}'s clip ${c} is under the leg ${z}: the corner leaves its fillets no room`);
  const lo = G.offset - G.t / 2 - z, hi = G.offset + G.t / 2 + z;
  for (let i = 0; i < 2; i++) {
    // (Each member's face under the gusset and its fillets: flat across their whole width.)
    const m = G.members[i];
    try { gussetSide({ k: m, away: i ? G.ub : G.ua, reach: Infinity, part: byMember.get(m)! }, i ? G.wb : G.ey, G.n, lo, hi, fail); }
    catch (cause) { if (cause instanceof CadPartError) fail('PARAMETER', `[BEAD_SIZE] gusset ${gusset}'s fillets run off member ${m}'s flat face (${z} mm each side of its ${G.t} mm)`); throw cause; }
  }
  const corner = add(G.p, add(scale(G.ua, G.xV), scale(G.ey, G.yV)));
  // Seam A from c to l1 along member A's face (into the gusset: ey); seam B from c to l2 along B's (into it: wb).
  const seams: readonly [Point, Point, Point, number][] = [[add(corner, scale(G.ua, c)), G.ua, G.ey, l1 - c], [add(corner, scale(G.ub, c)), G.ub, G.wb, l2 - c]];
  let bead: Solid | null = null;
  for (let i = 0; i < 2; i++) {
    const [S0, sdir, d, L] = seams[i], m = cross(sdir, d);
    for (const side of [1, -1]) {
      const B0 = add(S0, scale(G.n, G.offset + side * G.t / 2)), tri = [B0, add(B0, scale(G.n, side * z)), add(B0, scale(d, z))];
      const outer: ProfileSegmentInput[] = tri.map(Q => ({ kind: 'line', start: [dot(sub(Q, S0), d), dot(sub(Q, S0), m)] as XY }));
      const piece = placedSolid({ kind: 'upright', solid: prismaticFromProfile({ outer, height: L, from: 0, tag: `${at}.m${G.members[i]}.${side > 0 ? 'front' : 'back'}` }) }, d, m, sdir, S0);
      bead = bead ? boolean(bead, piece, 'union', id) : piece;
    }
  }
  const length = 2 * (l1 - c) + 2 * (l2 - c);
  const bead_: BeadReport = { frame, on: { gusset }, kind: 'fillet', leg: z, throat: z / Math.SQRT2, meets: [...G.members], seam: { length: length, flush: 0, exact: true }, volume: length * z * z / 2, nominalVolume: length * z * z / 2, sharedSeams: [], corner: 'mitred' };
  return { kind: 'solid', parts: [{ solid: bead!, bead: bead_ }] };
}
