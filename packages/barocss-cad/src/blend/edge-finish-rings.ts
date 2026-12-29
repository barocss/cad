// Ring/chain topology traversal, end clipping, and multi-tool boolean grouping for B-rep edge finishing.
import { type Brep, brepEdgeMaps, isSingleClosedSolid, orientSense, isNurbsFace } from '../brep/brep-core.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import { reportStageProgress, throwIfCancelled } from '../core/cancel.js';
import { planeDescriptorFromBilinear } from '../brep/analytic-descriptor.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { booleanAnalytic, booleanAnalyticTraced, faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import { StitchIncidenceError } from '../brep/boolean-geometry.js';
import { planHalfRingFillet, planQuarterSweepRimFillet, retainHalfRingFilletCharts, separateHalfRingFilletTools } from '../brep/exact-ring-intersect.js';
import { bindQuarterSweepFilletContacts } from '../brep/quarter-sweep-fillet-bindings.js';
import { bindFittedHelixFilletContacts, planFittedHelixFilletContact } from '../brep/fitted-helix-fillet-bindings.js';
import { bindStraightSweepRimFilletBindings, straightSweepRimFilletCandidate } from '../brep/straight-sweep-rim-fillet-bindings.js';
import { retainCircularFilletContacts, retainSweepCircularJoinBindings, retainTracedCircularJoinBindings } from '../brep/sweep-circular-join-bindings.js';
import { recordSphericalBoxArea } from '../brep/spherical-box-area.js';
import { brepFromPrismatic, nameEdges, prismaticFromProfile } from '../brep/prismatic-solid.js';
import { revolveProfile } from '../brep/revolve.js';
import { transformBrep } from '../brep/brep-transform.js';
import { circleOf, planar } from '../brep/brep-tessellate.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { findDownstreamPlanarFace, isCliffEndConcave, solveChamferOverflowSection, solveCliffSection, solveSmoothFilletOverflowSection, type CliffSectionResult } from './cliff-fillet.js';
import { acrossOf, chamferSection, filletSection, refuseFillet, type SectionSide } from './fillet-section.js';
import { contactFacesOf, invertOn, normalOn, ringFillet, sheetOf, type CornerInput, type EndPlane, type EndSurface, type FilletReport, type RadiusAt, type RingChamfer, type RingInput, type SectionShape } from './rolling-ball.js';
import { cross, dot, len, scale, solve3 as solve3Core, sub, unit, dist, addScaled, subScaled, dotSub, clamp, dir3, neg, len2, unitCross, reject3, clone3 } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { Point, Surface, XY } from '../types.js';
import type { ProfileSegmentInput } from '../brep/profile-loop-core.js';

import {
  chamferLegs, concaveSupportTurnAwayIndex, convexAt, cornerProfile, faceReach, findCompetingFilletOnPlane, finishSize, fitsFaces, geoOf, intoFaces, isStraightCurve, normalOf, onCurve, outwardNormal, Overflow, planeReach, squareRefusal, trueReach,
  type ChamferProfile, type Chart, type EdgeFinishKind, type Geo, type PlaneFilletCandidate, type Use,
} from './edge-finish-reach.js';
import { resolvePerEdgeRadii, tryBuildLocalSetbackSolid } from './setback-corner.js';

import { TAU, bodyScaleMM, refuse, radiusExceedsFaceDiagnostic, sheetNormal, named, isTangentEdge, type Edge, type Ends, type StraightCliffPlan } from './edge-finish-diagnostics.js';
import { indexById, indexFieldById, appendToMapArray, incMapCount } from '../core/kernel-ssot-utils.js';

import { makeDiagnostic } from '../core/barocss-error.js';

export function finishTopology(body: Brep) {
  const scaleMM = bodyScaleMM(body);
  const faces = indexById(body.faces), loopFace = indexFieldById(body.loops, 'face');
  const usesOf = new Map<string, Use[]>(), geometry = new Map<string, Geo>();
  const geom = (fid: string) => { let g = geometry.get(fid); if (!g) { g = geoOf(faces.get(fid)!, scaleMM); geometry.set(fid, g); } return g; };
  for (const c of body.coedges) {
    const f = faces.get(loopFace.get(c.loop)!)!;
    let list = usesOf.get(c.edge);
    if (!list) { list = []; usesOf.set(c.edge, list); }
    list.push({ face: f, geometry: geom(f.id), sense: c.sense });
  }
  const atVertex = new Map<string, Brep['edges'][number][]>();
  for (const e of body.edges) for (const v of new Set(e.vertices)) {
    appendToMapArray(atVertex, v, e);
  }
  // Ends and end tangents (pointing away from the vertex, along the edge).
  const ends = (e: Brep['edges'][number]) => {
    const [t0, t1] = curveDomain(e.curve), h = 1e-6 * (t1 - t0);
    const p = evaluateCurve(e.curve, t0), q = evaluateCurve(e.curve, t1);
    return [{ v: e.vertices[0], x: p, out: dir3(evaluateCurve(e.curve, t0 + h), p) }, { v: e.vertices[1], x: q, out: dir3(evaluateCurve(e.curve, t1 - h), q) }];
  };
  const facesOf = (e: Brep['edges'][number]) => (usesOf.get(e.id) ?? []).map(u => u.face.id);

  // Tangent chains: at a vertex, an edge sharing a face and leaving in the opposite direction continues it; a
  // curved edge also continues across a seam between halves of its faces (R10.1: a revolve's rim, whose halves
  // share no face) when the faces there have the same normals.
  const normalsAt = (e: Brep['edges'][number], x: Point) => (usesOf.get(e.id) ?? []).map(u => normalOf(u.geometry, x) ?? sheetNormal(u.face, x));
  const sameSection = (e: Brep['edges'][number], o: Brep['edges'][number], x: Point) => {
    if (e.curve.degree === 1 || o.curve.degree === 1) return false;
    const a = normalsAt(e, x), b = normalsAt(o, x);
    if (a.length !== 2 || b.length !== 2 || !a[0] || !a[1] || !b[0] || !b[1]) return false;
    // Exclude equatorial tangent singularities (e.g. equal-radius Steinmetz cylinders where n1 || n2)
    // so distinct crossing branches are never merged into one tangent chain.
    if (len(cross(a[0], a[1])) < 1e-2) return false;
    const nTol = 1e-3;
    return (dist(a[0], b[0]) < nTol && dist(a[1], b[1]) < nTol)
      || (dist(a[0], b[1]) < nTol && dist(a[1], b[0]) < nTol);
  };
  // (Not onto a smooth edge — its faces tangent there, a seam or a split of one surface: there is no corner to go on.)
  const smoothAt = (o: Brep['edges'][number], x: Point) => {
    const uses = usesOf.get(o.id) ?? [];
    if (isTangentEdge(o, uses)) return true;
    const ns = uses.map(u => normalOf(u.geometry, x) ?? sheetNormal(u.face, x));
    return ns.length === 2 && dist(ns[0], ns[1]) < 1e-5;
  };
  const continues = (e: Brep['edges'][number], end: { v: string; x: Point; out: Point }) => (atVertex.get(end.v) ?? []).filter(o => {
    if (o.id === e.id || smoothAt(o, end.x)) return false;
    const sharesFace = facesOf(o).some(f => facesOf(e).includes(f));
    const sameSurfPair = sameSection(e, o, end.x);
    if (!sharesFace && !sameSurfPair) return false;
    // Subdivided curved SSI chains on the same transverse surface pair (including across G1 seams)
    // have a mathematically unique smooth tangent; tolerate spline-fit/finite-difference endpoint noise
    // while keeping junctions between distinct surfaces strictly G1 (1e-9) so shallow arc kinks never merge.
    const tangentTol = sameSurfPair ? 4e-3 : 1e-9;
    return ends(o).some(oe => oe.v === end.v && dot(oe.out, end.out) <= -1 + tangentTol);
  });
  return { scaleMM, geom, usesOf, atVertex, ends, faces, facesOf, continues };
}

/** Recognize the native quarter rim qualified for two endpoint radii in the part facade. */
export function supportsQuarterRimFillet(body: Brep, name: string, a: Point, b: Point): boolean {
  if (!isSingleClosedSolid(body)) return false;
  const byNameMatches = body.edges.filter(edge => edge.name === name);
  const found = byNameMatches.length ? byNameMatches : body.edges.filter(edge => edge.id === name);
  if (found.length !== 1) return false;
  const [edge] = found;
  const circle = circleOf(edge.curve);
  if (edge.vertices[0] === edge.vertices[1] || circle?.spans.length !== 1 || Math.abs(circle.spans[0].phi - Math.PI / 2) > 1e-12) return false;
  const { scaleMM, geom, usesOf, atVertex, ends, facesOf, continues } = finishTopology(body);
  const supports = usesOf.get(edge.id);
  if (supports?.length !== 2 || supports[0].face.id === supports[1].face.id) return false;
  const [start, end] = ends(edge);
  const tol = 1e-12 * scaleMM;
  if (dist(start.x, a) > tol || dist(end.x, b) > tol ||
      continues(edge, start).length || continues(edge, end).length) return false;
  const tangents = radialRimTangents(edge, supports, atVertex, facesOf, geom, [a, b], scaleMM);
  return !!tangents && convexAt(generalInto({ e: edge, reversed: false }, usesOf, ends));
}

/**
 * True when an edge's free vertex touches only curved non-own faces (e.g., earlier tangent fillet cylinders
 * without a smooth continuation edge) that turn across `-end.out` so the tool must run past rather than cap flat.
 */
export function curvedEndTurnsAcrossVertex(
  e: Edge,
  end: { v: string; x: Point; out: Point },
  geom: (fid: string) => Geo,
  facesOf: (edge: Edge) => string[],
  atVertex: ReadonlyMap<string, Edge[]>,
  ends: (edge: Edge) => { v: string; x: Point; out: Point }[],
  continues: (edge: Edge, end: { v: string; x: Point; out: Point }) => Edge[],
): boolean {
  if (continues(e, end).length > 0) return false;
  const incident = atVertex.get(end.v) ?? [];
  const eFaces = facesOf(e);
  const extraFaces = new Set<string>();
  for (const o of incident) {
    for (const f of facesOf(o)) if (!eFaces.includes(f)) extraFaces.add(f);
  }
  if (!extraFaces.size) return false;
  for (const f of extraFaces) {
    const g = geom(f);
    if (g.kind !== 'cylinder') return false;
    if (Math.abs(dot(unit(g.a), end.out)) > 1 - 1e-6) return false;
  }
  return incident.some(o => o.id !== e.id && ends(o).some(oe => oe.v === end.v && -dot(oe.out, end.out) > 1e-6));
}

export function straightEndRuns(
  e: Edge,
  uses: readonly Use[],
  E0: { v: string; x: Point; out: Point },
  E1: { v: string; x: Point; out: Point },
  convex: boolean,
  chain: ReadonlyMap<string, Edge>,
  atVertex: ReadonlyMap<string, Edge[]>,
  facesOf: (edge: Edge) => string[],
  ends: (edge: Edge) => { v: string; x: Point; out: Point }[],
  continues: (edge: Edge, end: { v: string; x: Point; out: Point }) => Edge[],
  geom: (fid: string) => Geo,
): [number, number] {
  const endPair = [E0, E1];
  const eFaces = facesOf(e);
  const runs: [number, number] = [0, 0];
  for (let i = 0; i < 2; i++) {
    const end = endPair[i];
    if (continues(e, end).some(o => chain.has(o.id))) { runs[i] = 0; continue; }
    const incident = atVertex.get(end.v) ?? [];
    let hasMeeting = false;
    for (const o of incident) {
      if (o.id === e.id || !chain.has(o.id)) continue;
      if (facesOf(o).some(f => eFaces.includes(f))) { hasMeeting = true; break; }
    }
    if (hasMeeting) { runs[i] = 1; continue; }
    const own0 = outwardNormal(uses[0].geometry, end.x) ?? normalOf(uses[0].geometry, end.x);
    const own1 = outwardNormal(uses[1].geometry, end.x) ?? normalOf(uses[1].geometry, end.x);
    const others = new Set<string>();
    for (const o of incident) {
      for (const f of facesOf(o)) {
        if (eFaces.includes(f)) continue;
        const n = outwardNormal(geom(f), end.x);
        if (!n || (!(own0 && dist(own0, n) < 1e-9) && !(own1 && dist(own1, n) < 1e-9))) others.add(f);
      }
    }
    if (!others.size) {
      runs[i] = convex && curvedEndTurnsAcrossVertex(e, end, geom, facesOf, atVertex, ends, continues) ? 1 : 0;
      continue;
    }
    let worst = Infinity;
    let missingNormal = false;
    for (const f of others) {
      const n = outwardNormal(geom(f), end.x);
      if (!n) { missingNormal = true; break; }
      const d = -dot(n, end.out);
      if (d < worst) worst = d;
    }
    if (missingNormal) { runs[i] = 0; continue; }
    if (convex) runs[i] = worst > 1e-6 ? 1 / Math.max(worst, 0.25) : 0;
    else runs[i] = worst < -1e-6 ? 1 : 0;
  }
  return runs;
}

export function validateStraightPlanarFillets(
  body: Brep,
  chain: ReadonlyMap<string, Edge>,
  skip: ReadonlySet<string>,
  generalEdges: readonly string[] | undefined,
  size: number,
  tol: number,
  scaleMM: number,
  usesOf: ReadonlyMap<string, Use[]>,
  atVertex: ReadonlyMap<string, Edge[]>,
  ends: Ends,
  facesOf: (edge: Edge) => string[],
  continues: (edge: Edge, end: { v: string; x: Point; out: Point }) => Edge[],
  geom: (fid: string) => Geo,
  allowCliff = false,
  allowSmoothOverflow = false,
  kind: EdgeFinishKind = 'fillet',
  chamfer?: ChamferProfile,
): Map<string, StraightCliffPlan> {
  let bestRefusal: { message: string; diagnostic: KernelDiagnostic; limit: number } | null = null;
  let overflowEdgeId: string | null = null;
  const byFace = new Map<string, PlaneFilletCandidate[]>();
  const plans = new Map<string, StraightCliffPlan>();
  const faceEdgeCount = new Map<string, number>();

  for (const e of chain.values()) {
    if (skip.has(e.id)) continue;
    const uses = usesOf.get(e.id) ?? [];
    if (uses.length !== 2) continue;
    for (let k = 0; k < 2; k++) {
      const fid = uses[k].face.id;
      incMapCount(faceEdgeCount, fid);
    }
  }

  for (const e of chain.values()) {
    if (skip.has(e.id)) continue;
    const uses = usesOf.get(e.id) ?? [];
    if (uses.length !== 2) continue;
    if (e.curve.degree !== 1 || e.curve.controlPoints.length !== 2 || !uses.every(u => u.geometry.kind === 'plane')) continue;
    const [E0, E1] = ends(e);
    const sides = intoFaces(e, uses, E0.x, E0.out);
    if (dot(sides[0].w, sides[1].w) < -1 + 1e-9) continue;
    const convex = convexAt(sides);
    const alpha = Math.acos(clamp(dot(sides[0].w, sides[1].w), -1, 1));
    const half = alpha / 2;
    const setbackFactor = 1 / Math.tan(half);
    const [leg0, leg1] = kind === 'chamfer'
      ? chamferLegs(uses[0].face.name, uses[1].face.name, alpha, size, chamfer, e.name ?? e.id)
      : [size * setbackFactor, size * setbackFactor];
    const back0 = leg0, back1 = leg1;
    const reachSlack = 100 * tol;
    let cliff: StraightCliffPlan | undefined;

    if (!generalEdges?.includes(e.id)) {
      const lim = { smooth: Infinity };
      const w0 = planeReach(body, uses[0].face.id, e, E0.x, E1.x, sides[0].w, scaleMM, convex, lim);
      const w1 = planeReach(body, uses[1].face.id, e, E0.x, E1.x, sides[1].w, scaleMM, convex, lim);
      if (back0 > w0 + reachSlack || back1 > w1 + reachSlack) {
        if (kind === 'fillet' && (back0 <= w0 + reachSlack || lim.smooth <= w0 + reachSlack) && (back1 <= w1 + reachSlack || lim.smooth <= w1 + reachSlack)) {
          if (!overflowEdgeId) overflowEdgeId = e.id;
        } else {
          if (allowCliff && kind === 'fillet') {
            const u = sides[0].w;
            const perp = subScaled(sides[1].w, u, dot(sides[1].w, u));
            if (len(perp) > 1e-12) {
              const v = unit(perp);
              const to2 = (p: Point): [number, number] => [dot(p, u), dot(p, v)];
              const d0Info = findDownstreamPlanarFace(body, e, uses[0].face, sides[0].w, w0, geom, scaleMM);
              const d1Info = findDownstreamPlanarFace(body, e, uses[1].face, sides[1].w, w1, geom, scaleMM);
              const projectDown = (info: ReturnType<typeof findDownstreamPlanarFace>) => {
                if (!info) return null;
                const n2 = to2(info.normal), w2 = to2(info.wDownstream);
                const nLen = len2(n2), wLen = len2(w2);
                if (!(nLen > 1e-6 && wLen > 1e-6)) return null;
                return { n: [n2[0] / nLen, n2[1] / nLen] as XY, w: [w2[0] / wLen, w2[1] / wLen] as XY, reach: info.reachDownstream, concave: info.concave };
              };
              const smoothRes = allowSmoothOverflow
                ? solveSmoothFilletOverflowSection(
                    [0, 0], to2(sides[0].w), to2(sides[0].n), to2(sides[1].w), to2(sides[1].n),
                    w0, w1, size, convex, projectDown(d0Info), projectDown(d1Info), 1e3 * tol,
                  )
                : null;
              const concave0 = d0Info ? d0Info.concave : isCliffEndConcave(body, e, uses[0].face, sides[0].w, w0, geom, scaleMM);
              const concave1 = d1Info ? d1Info.concave : isCliffEndConcave(body, e, uses[1].face, sides[1].w, w1, geom, scaleMM);
              const res = smoothRes ?? solveCliffSection([0, 0], to2(sides[0].w), to2(sides[0].n), to2(sides[1].w), to2(sides[1].n), w0, w1, size, convex, concave0, concave1, 1e3 * tol, true);
              if (res) {
                const narrowFaceId = uses[res.narrowIndex].face.id;
                if ((faceEdgeCount.get(narrowFaceId) ?? 0) <= 1) {
                  cliff = { result: res, u, v, narrowFaceId };
                  plans.set(e.id, cliff);
                }
              }
            }
          }
          if (!cliff) {
            const limit = kind === 'chamfer'
              ? Math.min(leg0 > 0 ? size * (w0 / leg0) : Infinity, leg1 > 0 ? size * (w1 / leg1) : Infinity)
              : Math.min(w0, w1) * Math.tan(half);
            const shownSize = kind === 'chamfer' ? Math.max(leg0, leg1) : size;
            const message = `edge ${e.name}: ${kind} ${+shownSize.toFixed(6)} mm is too large for walls of ${+w0.toFixed(6)} and ${+w1.toFixed(6)} mm`;
            if (!bestRefusal || limit < bestRefusal.limit) {
              bestRefusal = { message, diagnostic: radiusExceedsFaceDiagnostic([e.name ?? e.id], size, limit), limit };
            }
          }
        }
      }
    }

    const run = straightEndRuns(e, uses, E0, E1, convex, chain, atVertex, facesOf, ends, continues, geom);
    for (let k = 0; k < 2; k++) {
      const faceId = uses[k].face.id;
      if (cliff && faceId === cliff.narrowFaceId) continue;
      const factor = kind === 'chamfer'
        ? (k === 0 ? leg0 : leg1) / size
        : (cliff ? cliff.result.wideContact / size : setbackFactor);
      let list = byFace.get(faceId);
      if (!list) { list = []; byFace.set(faceId, list); }
      list.push({ edge: e, faceId, p0: E0.x, p1: E1.x, w: sides[k].w, setbackFactor: factor, run });
    }
  }

  for (const face of body.faces) {
    const cands = byFace.get(face.id);
    if (!cands || cands.length < 2) continue;
    const conflict = findCompetingFilletOnPlane(body, face, cands, size, tol, scaleMM, kind);
    if (conflict && (!bestRefusal || conflict.limit < bestRefusal.limit)) {
      const paramLabel = kind === 'chamfer' ? 'chamfer distance' : 'fillet radius';
      const hint = `Use a ${paramLabel} of at most ${+conflict.limit.toFixed(6)} mm so competing ${kind}s do not exceed face ${conflict.faceName}.`;
      bestRefusal = {
        message: conflict.message,
        diagnostic: radiusExceedsFaceDiagnostic(conflict.entityIds, size, conflict.limit, hint),
        limit: conflict.limit,
      };
    }
  }

  if (bestRefusal) refuseFillet('RADIUS_EXCEEDS_FACE', bestRefusal.message, bestRefusal.diagnostic);
  if (overflowEdgeId) throw new Overflow(overflowEdgeId);
  return plans;
}

export function radialRimTangents(edge: Edge, uses: readonly Use[], atVertex: Map<string, Edge[]>,
  facesOf: (edge: Edge) => string[], geometry: (face: string) => Geo, stations: readonly Point[], scaleMM: number,
): [Point, Point] | undefined {
  const supportFaces = facesOf(edge);
  const owners = edge.vertices.map(v => Array.from(new Set((atVertex.get(v) ?? []).flatMap(facesOf))).filter(f => !supportFaces.includes(f)));
  if (owners.some(faces => faces.length !== 1)) return;
  return radialEndTangents(edge, uses, owners.map(faces => geometry(faces[0])), stations, scaleMM);
}

/** Tangents of a convex, single-span cylinder rim ending on two outward-facing radial planes. */
export function radialEndTangents(edge: Edge, uses: readonly Use[], ends: readonly Geo[], stations: readonly Point[], scaleMM: number): [Point, Point] | undefined {
  const c = circleOf(edge.curve);
  const cap = uses.map(u => u.geometry).find(g => g.kind === 'plane');
  const wall = uses.map(u => u.geometry).find(g => g.kind === 'cylinder');
  if (c?.spans.length !== 1 || c.spans[0].phi > Math.PI / 2 + 1e-12 || !cap || !wall || wall.out !== 1) return;
  const axis = cross(c.e1, c.e2), tol = 1e-12 * scaleMM;
  if (len(cross(axis, cap.n)) > 1e-12 || len(cross(axis, wall.a)) > 1e-12 ||
      Math.abs(dotSub(c.c, cap.o, cap.n)) > tol ||
      len(cross(sub(c.c, wall.c), axis)) > tol || Math.abs(c.r - wall.r) > tol) return;

  const [p0, middle, p1] = edge.curve.controlPoints;
  const covers = (p: Point) => stations.filter(s => dist(p, s) <= tol).length === 1;
  if (!covers(p0) || !covers(p1)) return;
  const [first, last] = ends;
  const isRadial = (end: Geo, point: Point, outward: Point): end is Extract<Geo, { kind: 'plane' }> =>
    end.kind === 'plane' && dist(end.n, unit(outward)) <= 1e-12 &&
    Math.abs(dotSub(point, end.o, end.n)) <= tol && Math.abs(dotSub(c.c, end.o, end.n)) <= tol;
  if (!isRadial(first, p0, sub(p0, middle)) || !isRadial(last, p1, sub(p1, middle))) return;
  return [neg(first.n), last.n];
}

export function components(edges: readonly Edge[], joins: (e: Edge, o: Edge) => boolean): Edge[][] {
  const root = edges.map((_, i) => i), find = (x: number): number => root[x] === x ? x : (root[x] = find(root[x]));
  const at = new Map<string, number[]>();
  edges.forEach((e, i) => { for (const v of new Set(e.vertices)) at.set(v, [...(at.get(v) ?? []), i]); });
  for (const list of at.values()) for (const i of list) for (const j of list) if (i < j && (joins(edges[i], edges[j]) || joins(edges[j], edges[i]))) root[find(i)] = find(j);
  const groups = new Map<number, Edge[]>(); edges.forEach((e, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), e]));
  return [...groups.values()];
}
/** A group of edges as one open chain from one end to the other, in order (each with whether it runs backwards), or null. */
export function openChain(comp: readonly Edge[]): { e: Edge; reversed: boolean }[] | null {
  const at = new Map<string, Edge[]>();
  for (const e of comp) for (const v of e.vertices) at.set(v, [...(at.get(v) ?? []), e]);
  const tips = [...at.entries()].filter(([, l]) => l.length === 1).map(([v]) => v);
  if (tips.length !== 2 || [...at.values()].some(l => l.length > 2)) return null;
  const out: { e: Edge; reversed: boolean }[] = [], seen = new Set<string>();
  for (let v = tips[0]; ;) {
    const next = at.get(v)!.find(o => !seen.has(o.id));
    if (!next) break;
    const reversed = next.vertices[1] === v && next.vertices[0] !== v;
    out.push({ e: next, reversed }); seen.add(next.id); v = reversed ? next.vertices[0] : next.vertices[1];
  }
  return out.length === comp.length ? out : null;
}
/** The half-space beyond the plane through o (outward n) as a box of side `size`, its face on the plane. */
/** Where an end face cuts a tool that runs past it (D90, D94): a plane, a cylinder, or a sphere. */
export type EndClip =
  | { readonly kind: 'plane'; readonly o: Point; readonly n: Point }
  | { readonly kind: 'cylinder'; readonly c: Point; readonly a: Point; readonly r: number; readonly seams: readonly Point[] }
  | { readonly kind: 'sphere'; readonly c: Point; readonly r: number }
  | { readonly kind: 'cone'; readonly c: Point; readonly a: Point; readonly r0: number; readonly slope: number };
/**
 * The tool less the end face's side away from `kept` (a point on the fillet's side): beyond a plane, or — keeping
 * `kept`'s side of a cylinder or sphere — inside or outside it. Kept outside a cylinder or sphere (a hole's wall,
 * a boss's), the tool's run past must not reach across it: refused when narrower than twice the run.
 */
function clipNearEnd(
  tool: Brep,
  solid: Brep,
  inside: boolean,
  size: number,
  id: string,
  opId: string,
  end?: { x: Point; out: Point; back: number },
): Brep {
  if (!end) return booleanAnalytic(tool, solid, inside ? 'intersection' : 'difference', { id: opId });
  const op = inside ? 'difference' : 'intersection';
  const backScale = Math.max(1, Math.abs(end.back));
  const attempts: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [1e-3 * backScale, 0],
    [-1e-3 * backScale, 0],
    [5e-3 * backScale, 0],
    [-5e-3 * backScale, 0],
    [2e-2 * backScale, 1e-2],
    [-2e-2 * backScale, -1e-2],
  ];
  let lastError: unknown;
  for (const [dBack, dSize] of attempts) {
    const back = end.back + dBack;
    if (back <= 0) continue;
    try {
      const beyond = halfSpace(addScaled(end.x, end.out, back), neg(end.out), size + dSize, `${id}_near`);
      const remove = booleanAnalytic(beyond, solid, op, { id: `${id}_rm` });
      return booleanAnalytic(tool, remove, 'difference', { id: opId });
    } catch (err) {
      if (!(err instanceof StitchIncidenceError)) throw err;
      lastError = err;
    }
  }
  try {
    return booleanAnalytic(tool, solid, inside ? 'intersection' : 'difference', { id: opId });
  } catch (err) {
    if (err instanceof StitchIncidenceError) {
      refuse('CAPABILITY', `the fillet end clip produces a non-manifold tangent contact at the terminating surface (${err.message})`);
    }
    throw lastError;
  }
}

/**
 * Checks whether the protruding portion of `tool` (on the `-end.out` side of `end.x`) lies strictly
 * within an exterior cylinder's cross-section (`|v| < r` and `u > -sqrt(r^2 - v^2)`), using every
 * vertex and NURBS edge control point (convex-hull bound). Returns a refusal message if any point
 * overhangs a flank or punches past the far wall; `null` when strictly contained.
 */
export function exteriorCylinderProtrusionIssue(
  tool: Brep,
  clip: Extract<EndClip, { kind: 'cylinder' }>,
  end: { x: Point; out: Point; back: number },
): string | null {
  const a = unit(clip.a), outPerp = reject3(end.out, a), outPerpLen = len(outPerp);
  if (outPerpLen <= 1e-9) {
    return `the fillet ends parallel to a cylinder of radius ${+clip.r.toFixed(6)} mm; that end is not supported yet`;
  }
  const uPerp = scale(outPerp, 1 / outPerpLen), vPerp = cross(a, uPerp);
  const endTol = Math.max(1e-6, 1e-6 * clip.r);
  const checkPoint = (p: Point): string | null => {
    if (dotSub(p, end.x, end.out) > endTol) return null;
    const rel = sub(p, clip.c);
    const u = dot(rel, uPerp), v = dot(rel, vPerp);
    if (Math.abs(v) >= clip.r - endTol) {
      return `the fillet ends at a cylinder of radius ${+clip.r.toFixed(6)} mm and overhangs its flank; that end is not supported yet`;
    }
    const uFar = -Math.sqrt(clip.r * clip.r - v * v);
    if (u <= uFar + endTol) {
      return `the fillet ends at a cylinder of radius ${+clip.r.toFixed(6)} mm, too narrow along the approach chord for its end to be cut there; that end is not supported yet`;
    }
    return null;
  };
  for (const vtx of tool.vertices) {
    const issue = checkPoint(vtx.point);
    if (issue) return issue;
  }
  for (const edge of tool.edges) {
    for (const cp of edge.curve.controlPoints) {
      const issue = checkPoint(cp as Point);
      if (issue) return issue;
    }
  }
  return null;
}

export function clipTool(tool: Brep, clip: EndClip, kept: Point, size: number, run: number, id: string, opId: string, end?: { x: Point; out: Point; back: number }): Brep {
  if (clip.kind === 'plane') {
    const away = dot(clip.n, sub(kept, clip.o)) < 0 ? clip.n : neg(clip.n);
    return booleanAnalytic(tool, halfSpace(clip.o, away, size, `${id}_clip`), 'difference', { id: opId });
  }
  if (clip.kind === 'cone') {
    const a = unit(clip.a), dk = sub(kept, clip.c), hk = dot(dk, a), rhok = dist(dk, scale(a, hk));
    const inside = hk > 0 && rhok < clip.r0 + clip.slope * hk;
    const hMax = Math.max(hk + size, 4 * size);
    const rMax = clip.r0 + clip.slope * hMax;
    const refDir = sub(end?.x ?? kept, clip.c);
    const rad0 = reject3(refDir, a);
    const e1 = len(rad0) > 1e-12 ? unit(rad0) : unit(Math.abs(a[0]) < 0.9 ? cross([1, 0, 0], a) : cross([0, 1, 0], a));
    const e3 = cross(e1, a);
    const rawCone = revolveProfile({
      id: `${id}_cone`,
      profile: [
        { kind: 'line', start: [clip.r0, 0] },
        { kind: 'line', start: [rMax, hMax] },
        { kind: 'line', start: [0, hMax] },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    });
    const cone = transformBrep(rawCone, {
      matrix: [e1[0], a[0], e3[0], e1[1], a[1], e3[1], e1[2], a[2], e3[2]],
      offset: [clip.c[0], clip.c[1], clip.c[2]],
    });
    return clipNearEnd(tool, cone, inside, size, id, opId, end);
  }
  if (clip.kind === 'sphere') {
    const inside = dist(kept, clip.c) < clip.r;
    if (!inside && 2 * clip.r < 2 * run) refuse('CAPABILITY', `the fillet ends at a sphere of radius ${+clip.r.toFixed(6)} mm, too narrow for its end to run past and be cut there; that end is not supported yet`);
    const refDir = sub(end?.x ?? kept, clip.c);
    const e1 = len(refDir) > 1e-12 ? unit(refDir) : ([1, 0, 0] as Point);
    const axis = unit(Math.abs(e1[2]) < 0.9 ? cross(e1, [0, 0, 1]) : cross(e1, [1, 0, 0]));
    const e3 = cross(e1, axis); // right-handed: det([e1, axis, e3]) = +1
    const r = clip.r;
    const rawSphere = revolveProfile({
      id: `${id}_sph`,
      profile: [
        { kind: 'line', start: [0, -r] },
        { kind: 'arc', start: [0, r], center: [0, 0], direction: 'cw' },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    });
    const sph = transformBrep(rawSphere, {
      matrix: [e1[0], axis[0], e3[0], e1[1], axis[1], e3[1], e1[2], axis[2], e3[2]],
      offset: [clip.c[0], clip.c[1], clip.c[2]],
    });
    return clipNearEnd(tool, sph, inside, size, id, opId, end);
  }
  const a = unit(clip.a), d = sub(kept, clip.c), inside = dist(d, scale(a, dot(d, a))) < clip.r;
  // Exterior cylinder clip (`remove = beyond ∩ cyl`) only trims tool material strictly inside the
  // cylinder cross-section along the approach chord (#5268).
  if (!inside) {
    if (!end) {
      if (2 * clip.r < run) refuse('CAPABILITY', `the fillet ends at a cylinder of radius ${+clip.r.toFixed(6)} mm, too narrow for its end to run past and be cut there; that end is not supported yet`);
    } else {
      const issue = exteriorCylinderProtrusionIssue(tool, clip, end);
      if (issue) refuse('CAPABILITY', issue);
    }
  }
  // (Its faces split where the body's faces on that cylinder are — at their seams — so the pieces the tool lays on the
  // body's cylinder match the body's own, not straddle a seam of it.)
  const e1 = clip.seams.length ? unit(subScaled(clip.seams[0], a, dot(clip.seams[0], a))) : unit(Math.abs(a[0]) < 0.9 ? cross([1, 0, 0], a) : cross([0, 1, 0], a)), e2 = cross(a, e1), dc = dotSub(kept, clip.c, a);
  const angleTol = Math.max(1e-5, 1e-5 / Math.max(clip.r, 1e-6));
  const rawAngles = clip.seams.map(q => {
    let t = ((Math.atan2(dot(q, e2), dot(q, e1)) % TAU) + TAU) % TAU;
    if (t >= TAU - angleTol) t = 0;
    return t;
  }).sort((p, q) => p - q);
  const angles: number[] = [];
  for (const t of rawAngles) {
    if (!angles.length || t - angles[angles.length - 1] > angleTol) angles.push(t);
  }
  while (angles.length > 1 && TAU - angles[angles.length - 1] + angles[0] <= angleTol) angles.pop();
  if (!angles.length) angles.push(0);
  const outer = angles.map(t => ({ kind: 'arc' as const, start: [clip.r * Math.cos(t), clip.r * Math.sin(t)] as XY, center: [0, 0] as XY, direction: 'ccw' as const }));
  const prism = brepFromPrismatic(prismaticFromProfile({ outer, height: size, from: 0, tag: `${id}_cyl` }), { id: `${id}_cyl` });
  const cyl = transformBrep(prism, { matrix: [e1[0], e2[0], a[0], e1[1], e2[1], a[1], e1[2], e2[2], a[2]], offset: addScaled(clip.c, a, dc - size / 2) as Point });
  // (Only near this end: beyond a plane `back` in from it along the edge, the cylinder's far side — a whole-tool cut would
  // trim the tool's other end too, where it may lie across a seam of the body's faces.)
  return clipNearEnd(tool, cyl, inside, size, id, opId, end);
}
export function halfSpace(o: Point, n: Point, size: number, id: string): Brep {
  const m = unit(n), e1 = unit(Math.abs(m[0]) < 0.9 ? cross([1, 0, 0], m) : cross([0, 1, 0], m)), e2 = cross(m, e1), h = size / 2;
  const prism = brepFromPrismatic(prismaticFromProfile({ outer: [{ kind: 'line', start: [-h, -h] }, { kind: 'line', start: [h, -h] }, { kind: 'line', start: [h, h] }, { kind: 'line', start: [-h, h] }], height: size, from: 0, tag: id }), { id });
  return transformBrep(prism, { matrix: [e1[0], e2[0], m[0], e1[1], e2[1], m[1], e1[2], e2[2], m[2]], offset: clone3(o) });
}
/** A face's outward normal at x from its surface (any face).
 *  If the two adjacent faces are instantaneously tangent at the start vertex (e.g. equatorial
 *  singularity of an equal-radius cylinder intersection / Steinmetz Saddle, #5302), evaluate
 *  interior parameters along the edge curve and return the sharpest dihedral sample. */
export function generalInto(first: { e: Edge; reversed: boolean }, usesOf: Map<string, Use[]>, ends: Ends): { n: Point; w: Point }[] {
  const [E0, E1] = ends(first.e), X0 = first.reversed ? E1.x : E0.x, own = first.reversed ? neg(E1.out) : E0.out;
  const uses = usesOf.get(first.e.id)!;
  const evalAt = (X: Point, tangent: Point) => uses.map(u => {
    const n = sheetNormal(u.face, X);
    return { n, w: unitCross(n, orientSense(tangent, u.sense)) };
  });
  let best = evalAt(X0, own);
  if (best.length === 2 && dot(best[0].w, best[1].w) <= -1 + 1e-5) {
    const [t0, t1] = curveDomain(first.e.curve);
    const dt = t1 - t0;
    const h = Math.max(1e-6 * dt, 1e-9);
    let bestDot = dot(best[0].w, best[1].w);
    for (const frac of [0.15, 0.35, 0.5, 0.65, 0.85]) {
      const t = t0 + frac * dt;
      const X = evaluateCurve(first.e.curve, t);
      const pA = evaluateCurve(first.e.curve, Math.max(t0, t - h));
      const pB = evaluateCurve(first.e.curve, Math.min(t1, t + h));
      const d = sub(pB, pA);
      if (len(d) <= 1e-12) continue;
      const tangent = unit(d);
      const cand = evalAt(X, tangent);
      const dW = dot(cand[0].w, cand[1].w);
      if (dW > bestDot) {
        bestDot = dW;
        best = cand;
      }
    }
  }
  return best;
}
/** Two finished edges meeting at an inside corner of their shared face, the ball rolling round `edge` between their other faces. */
export interface CornerJoin { readonly e: string; readonly shared: string; readonly edge: Edge; readonly before: string; readonly next: string }
/**
 * Whether e and o (finished, meeting at v) join round a corner (R10.3a, D92): one face shared, their other faces meeting
 * at v along an edge not finished, the corner inside the shared face (o leaves v into the side of e away from that face)
 * and that edge turning the other way to the fillet. `before` is e's other face, `next` o's.
 */
export function cornerJoin(e: Edge, o: Edge, v: string, usesOf: Map<string, Use[]>, atVertex: Map<string, Edge[]>, ends: Ends, chain: ReadonlyMap<string, Edge>): CornerJoin | null {
  const fe = (usesOf.get(e.id) ?? []).map(u => u.face.id), fo = (usesOf.get(o.id) ?? []).map(u => u.face.id), shared = fe.filter(f => fo.includes(f));
  if (fe.length !== 2 || fo.length !== 2 || shared.length !== 1) return null;
  const before = fe.find(f => f !== shared[0])!, next = fo.find(f => f !== shared[0])!;
  if (before === next) return null;
  const k = (atVertex.get(v) ?? []).filter(x => x.id !== e.id && x.id !== o.id && (usesOf.get(x.id) ?? []).length === 2 && (usesOf.get(x.id) ?? []).every(u => u.face.id === before || u.face.id === next));
  if (k.length !== 1 || chain.has(k[0].id)) return null;
  // (Into each face, square to an edge at one of its ends: the edge's own direction there, as `generalInto`.)
  const into = (x: Edge, at: string) => { const [E0, E1] = ends(x), end = E0.v === at ? E0 : E1, own = end === E0 ? E0.out : neg(E1.out);
    return { x: end.x, out: end.out, sides: usesOf.get(x.id)!.map(u => { const n = sheetNormal(u.face, end.x); return { n, w: unitCross(n, orientSense(own, u.sense)) }; }) }; };
  const ie = into(e, v), io = into(o, v), ik = into(k[0], v), si = usesOf.get(e.id)!.findIndex(u => u.face.id === shared[0]);
  // (Not where o carries e on, nor across a smooth edge — a seam between halves of one surface — and only where o leaves
  // v clearly into the side away from the shared face. At a 180° tangent cusp where e and o leave v with identical
  // tangents — e.g. mirrored fillet arcs across a symmetry plane — inspect a short chord along o to classify reflex turn.)
  if (dot(io.out, ie.out) <= -1 + 1e-9 || dist(ik.sides[0].n, ik.sides[1].n) < 1e-9) return null;
  let oDir = io.out;
  if (dot(io.out, ie.out) > 1 - 1e-6 && Math.abs(dot(io.out, ie.sides[si].w)) <= 1e-6) {
    const [o0] = ends(o), [ot0, ot1] = curveDomain(o.curve);
    const stepT = o0.v === v ? ot0 + 0.02 * (ot1 - ot0) : ot1 - 0.02 * (ot1 - ot0);
    const ch = sub(evaluateCurve(o.curve, stepT), io.x);
    if (len(ch) > 1e-9) oDir = unit(ch);
  }
  if (!(dot(oDir, ie.sides[si].w) < -1e-6)) return null;
  const convex = convexAt(ie.sides);
  if (convexAt(io.sides) !== convex) return null;
  const kAntipodal = dot(ik.sides[0].n, ik.sides[1].n) <= -1 + 1e-6;
  let kConvex = convexAt(ik.sides);
  if (kAntipodal) {
    const [e0] = ends(e), [et0, et1] = curveDomain(e.curve);
    const eStepT = e0.v === v ? et0 + 0.02 * (et1 - et0) : et1 - 0.02 * (et1 - et0);
    const eCh = sub(evaluateCurve(e.curve, eStepT), ie.x);
    const nextIdx = usesOf.get(k[0].id)!.findIndex(u => u.face.id === next);
    if (len(eCh) > 1e-9 && nextIdx >= 0) kConvex = dot(eCh, ik.sides[nextIdx].n) < 0;
  }
  if (kConvex === convex) return null;
  return { e: e.id, shared: shared[0], edge: k[0], before, next };
}
/** A group of edges as one closed loop, in order (each with whether it runs backwards), or null (open, or branching). */
export function closedLoop(comp: readonly Edge[]): { e: Edge; reversed: boolean }[] | null {
  const at = new Map<string, Edge[]>();
  for (const e of comp) for (const v of e.vertices) at.set(v, [...(at.get(v) ?? []), e]);
  if ([...at.values()].some(l => l.length !== 2)) return null;
  const out = [{ e: comp[0], reversed: false }], seen = new Set([comp[0].id]);
  for (;;) {
    const last = out.at(-1)!, v = last.reversed ? last.e.vertices[0] : last.e.vertices[1], next = at.get(v)!.find(o => !seen.has(o.id));
    if (!next) break;
    out.push({ e: next, reversed: next.vertices[1] === v && next.vertices[0] !== v }); seen.add(next.id);
  }
  const tail = out.at(-1)!, back = tail.reversed ? tail.e.vertices[0] : tail.e.vertices[1];
  return out.length === comp.length && back === (comp[0].vertices[0]) ? out : null;
}
export type GeneralRingOptions = Pick<RingInput, 'closed' | 'past' | 'radii' | 'clipped' | 'shape' | 'endTangents' | 'quarterSweepContact'>
  & { readonly cornerOf: ReadonlyMap<string, CornerJoin>; readonly chamferProfile?: ChamferProfile };

/**
 * The rolling-ball (or ruled-bevel chamfer) tool of a closed loop or open chain: its faces sorted to the loop's two
 * sides (by the first edge's, then by a shared face or by the normals where consecutive edges meet), its convexity
 * from the first edge.
 */
export function generalRing(body: Brep, loop: { e: Edge; reversed: boolean }[], usesOf: Map<string, Use[]>, ends: Ends,
  r: number, id: string, scaleMM: number, { cornerOf, chamferProfile, ...options }: GeneralRingOptions) {
  const normalAt = (f: Brep['faces'][number], x: Point) => { const s = sheetOf(f.surface as Surface, f.sense, f.analytic); return normalOn(s, ...invertOn(s, x)); };
  const first = loop[0], u0 = usesOf.get(first.e.id)!, A = new Set([u0[0].face.id]), B = new Set([u0[1].face.id]), sideA = [u0[0].face], sideB = [u0[1].face];
  // Into each face at the loop's start, square to the edge (the face left of its coedge seen from outside).
  const into = generalInto(first, usesOf, ends);
  const convex = convexAt(into);
  for (let k = 1; k < loop.length; k++) {
    const { e, reversed } = loop[k], us = usesOf.get(e.id)!, [F, G] = [us[0].face, us[1].face];
    let toA: Brep['faces'][number], toB: Brep['faces'][number];
    if (A.has(F.id) || B.has(G.id)) { toA = F; toB = G; }
    else if (A.has(G.id) || B.has(F.id)) { toA = G; toB = F; }
    else {
      const V = reversed ? ends(e)[1].x : ends(e)[0].x, nA = normalAt(sideA.at(-1)!, V);
      [toA, toB] = dist(normalAt(F, V), nA) <= dist(normalAt(G, V), nA) ? [F, G] : [G, F];
    }
    if (!A.has(toA.id)) { A.add(toA.id); sideA.push(toA); }
    if (!B.has(toB.id)) { B.add(toB.id); sideB.push(toB); }
  }
  const hasFreeform = loop.some(l => (usesOf.get(l.e.id) ?? []).some(u => u.geometry.kind === 'other'));
  const maxEdgeTol = hasFreeform ? loop.reduce((m, l) => Math.max(m, l.e.tolerance ?? 0), 0) : 0;
  const tolMM = 0.25 * 10 * linearToleranceMM(scaleMM);
  const sectionTolMM = hasFreeform ? Math.max(40 * tolMM, 10 * maxEdgeTol) : undefined;
  const names = loop.map(l => l.e.name ?? l.e.id);
  if (!chamferProfile) {
    const maxR = options.radii ? Math.max(...options.radii.map(x => x.radius)) : r;
    const cylTol = linearToleranceMM(scaleMM);
    for (let k = 0; k < loop.length; k++) {
      const e = loop[k].e, us = usesOf.get(e.id);
      if (!us || us.length !== 2) continue;
      const g0 = us[0].geometry, g1 = us[1].geometry;
      if (g0.kind === 'cylinder' && g1.kind === 'cylinder' && Math.abs(dot(g0.a, g1.a)) < 1 - 1e-6) {
        const minCylR = Math.min(g0.r, g1.r);
        if (maxR >= minCylR - cylTol) {
          const edgeLabel = e.name ?? e.id;
          refuseFillet(
            'RADIUS_EXCEEDS_CURVATURE',
            `edge ${edgeLabel}: fillet radius ${+maxR.toFixed(6)} mm exceeds intersecting cylinder radius ${+minCylR.toFixed(6)} mm`,
            makeDiagnostic('RADIUS_EXCEEDS_CURVATURE', [edgeLabel], `Use a fillet radius strictly smaller than ${+minCylR.toFixed(6)} mm.`, +maxR.toFixed(6), +minCylR.toFixed(6), 'mm'),
          );
        }
      }
    }
  }
  let chamfer: RingChamfer | undefined;
  if (chamferProfile) {
    const alpha = Math.acos(clamp(dot(into[0].w, into[1].w), -1, 1));
    if (alpha > Math.PI - 1e-6) refuse('SELECTION', `[TANGENT_FACES] edge ${names[0]}: its faces meet tangentially; there is no corner to finish`);
    const [dA, dB] = chamferLegs(sideA[0].name, sideB[0].name, alpha, r, chamferProfile, names[0]);
    const baseA = (sideA[0].name ?? '').replace(/#\d+$/, ''), baseB = (sideB[0].name ?? '').replace(/#\d+$/, '');
    const firstIsA = chamferProfile.flip ? !(baseA <= baseB) : baseA <= baseB;
    chamfer = chamferProfile.angle !== undefined ? { dA, dB, angle: chamferProfile.angle, firstIsA } : { dA, dB };
  }
  // (The corners where the ball rolls round an edge: after which of the loop's edges, and on which side that edge stands.)
  const faceOf = indexById(body.faces), corners: CornerInput[] = [];
  for (let k = 0; k < (options.closed === false ? loop.length - 1 : loop.length); k++) {
    const c = cornerOf.get(`${loop[k].e.id}|${loop[(k + 1) % loop.length].e.id}`);
    if (!c) continue;
    const before = c.e === loop[k].e.id ? c.before : c.next, next = c.e === loop[k].e.id ? c.next : c.before;
    corners.push({ after: k, side: B.has(before) ? 'B' : 'A', shared: faceOf.get(c.shared)!, edge: c.edge.curve, before: faceOf.get(before)!, next: faceOf.get(next)! });
  }
  const { brep, report, contactFaces, sides } = ringFillet(body, {
    ...options, chamfer, loop: loop.map(l => ({ curve: l.e.curve, reversed: l.reversed })), facesOf: loop.map(l => usesOf.get(l.e.id)!.map(u => u.face.id)),
    names, sideA, sideB, start: { wA: into[0].w, wB: into[1].w }, convex, r, id, scaleMM, tolMM, ...(sectionTolMM !== undefined ? { sectionTolMM } : {}), corners,
  });
  // (A point of the chain halfway along it: the side of an end plane the fillet lies on.)
  const m = loop[Math.floor(loop.length / 2)], [t0, t1] = curveDomain(m.e.curve), mid = evaluateCurve(m.e.curve, (t0 + t1) / 2);
  return { brep, convex, report, contactFaces, mid, sides };
}

/**
 * The feature's repeated face names numbered by where the faces lie (their edges' box centre, x then y
 * then z), and every edge named again from its faces: the names do not depend on the order the tools
 * were applied in.
 */
export function renumbered(brep: Brep, id: string): Brep {
  const { loops, coedges, edges } = brepEdgeMaps(brep);
  const centre = (f: Brep['faces'][number]): Point => {
    const lo: Point = [Infinity, Infinity, Infinity], hi: Point = [-Infinity, -Infinity, -Infinity];
    for (const l of f.loops) for (const c of loops.get(l)!.coedges) for (const q of edges.get(coedges.get(c)!.edge)!.curve.controlPoints) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], q[k]); hi[k] = Math.max(hi[k], q[k]); }
    return [0, 1, 2].map(k => (lo[k] + hi[k]) / 2) as Point;
  };
  let size = 1; for (const v of brep.vertices) for (const x of v.point) size = Math.max(size, Math.abs(x));
  const eps = 1e-6 * size, byPlace = (a: Point, b: Point) => { for (let k = 0; k < 3; k++) if (Math.abs(a[k] - b[k]) > eps) return a[k] - b[k]; return 0; };
  const base = (n: string) => n.split('#')[0], groups = new Map<string, Brep['faces'][number][]>();
  for (const f of brep.faces) if (f.name?.startsWith(`${id}.`)) groups.set(base(f.name), [...(groups.get(base(f.name)) ?? []), f]);
  const name = new Map<string, string>();
  for (const [b, list] of groups) {
    if (list.length === 1) { name.set(list[0].id, b); continue; }
    const at = new Map(list.map(f => [f.id, centre(f)]));
    [...list].sort((x, y) => byPlace(at.get(x.id)!, at.get(y.id)!)).forEach((f, k) => name.set(f.id, `${b}#${k + 1}`));
  }
  const faces = brep.faces.map(f => name.has(f.id) ? { ...f, name: name.get(f.id)! } : f), faceName = new Map(faces.map(f => [f.id, f.name ?? '']));
  const facesOf = new Map<string, Set<string>>();
  for (const c of brep.coedges) { const set = facesOf.get(c.edge) ?? new Set<string>(); set.add(faceName.get(loops.get(c.loop)!.face)!); facesOf.set(c.edge, set); }
  const renamed = brep.edges.map(e => ({ ...e, name: [...(facesOf.get(e.id) ?? [])].sort().join('|') }));
  nameEdges(renamed);
  return { ...brep, faces, edges: renamed };
}
/** Tools meeting over a face or a volume, in groups (connected components) and disjoint batches (greedy coloring, analytic-only tools first). */
export function touchingGroups(tools: Brep[]): { groups: Brep[][]; batches: Brep[][] } {
  const tight = (b: Brep) => { const lo: Point = [Infinity, Infinity, Infinity], hi: Point = [-Infinity, -Infinity, -Infinity];
    for (const e of b.edges) for (const q of e.curve.controlPoints) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], q[k]); hi[k] = Math.max(hi[k], q[k]); }
    for (const f of b.faces) if (isNurbsFace(f) && !planar(f.surface)) for (const row of f.surface.controlPoints) for (const q of row) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], q[k]); hi[k] = Math.max(hi[k], q[k]); }
    return { lo, hi }; };
  const boxes = tools.map(tight), size = Math.max(1, ...boxes.flatMap(b => [...b.lo, ...b.hi].map(Math.abs))), eps = 1e-7 * size;
  const meet = (a: { lo: Point; hi: Point }, b: { lo: Point; hi: Point }) => { const over = [0, 1, 2].map(k => Math.min(a.hi[k], b.hi[k]) - Math.max(a.lo[k], b.lo[k])); return over.every(o => o >= -eps) && over.filter(o => o > eps).length >= 2; };
  const root = tools.map((_, i) => i), find = (x: number): number => root[x] === x ? x : (root[x] = find(root[x]));
  for (let i = 0; i < tools.length; i++) for (let j = i + 1; j < tools.length; j++) if (meet(boxes[i], boxes[j])) root[find(i)] = find(j);
  const members = new Map<number, Brep[]>(); tools.forEach((t, i) => members.set(find(i), [...(members.get(find(i)) ?? []), t]));
  const isFree = (b: Brep) => b.faces.some(f => f.analytic ? f.analytic.kind !== 'plane' && f.analytic.kind !== 'cylinder' : isNurbsFace(f) && !planar(f.surface));
  const order = tools.map((t, i) => ({ i, free: isFree(t) ? 1 : 0 })).sort((a, b) => a.free - b.free || a.i - b.i);
  const batchIdx: number[][] = [];
  for (const { i } of order) {
    const slot = batchIdx.find(b => b.every(j => !meet(boxes[i], boxes[j])));
    if (slot) slot.push(i); else batchIdx.push([i]);
  }
  return { groups: [...members.values()], batches: batchIdx.map(b => b.map(i => tools[i])) };
}
/** Several B-reps apart from each other (or touching along lines) as one B-rep of several bodies. */
export function combine(breps: Brep[], id: string): Brep {
  if (breps.length === 1) return breps[0];
  const parts = breps.map((b, k) => {
    const p = (x: string) => `${id}_${k}_${x}`;
    return {
      bodies: b.bodies.map(x => ({ ...x, id: p(x.id), shells: x.shells.map(p) })), shells: b.shells.map(x => ({ ...x, id: p(x.id), body: p(x.body), faces: x.faces.map(p) })),
      faces: b.faces.map(x => ({ ...x, id: p(x.id), shell: p(x.shell), loops: x.loops.map(p) })), loops: b.loops.map(x => ({ ...x, id: p(x.id), face: p(x.face), coedges: x.coedges.map(p) })),
      coedges: b.coedges.map(x => ({ ...x, id: p(x.id), edge: p(x.edge), loop: p(x.loop), next: p(x.next), prev: p(x.prev), twin: x.twin === null ? null : p(x.twin) })),
      edges: b.edges.map(x => ({ ...x, id: p(x.id), vertices: [p(x.vertices[0]), p(x.vertices[1])] as [string, string] })), vertices: b.vertices.map(x => ({ ...x, id: p(x.id) })),
    };
  });
  return { ...breps[0], bodies: parts.flatMap(x => x.bodies), shells: parts.flatMap(x => x.shells), faces: parts.flatMap(x => x.faces), loops: parts.flatMap(x => x.loops), coedges: parts.flatMap(x => x.coedges), edges: parts.flatMap(x => x.edges), vertices: parts.flatMap(x => x.vertices) };
}

/** x with rows·x = b (3 × 3), or null when singular. */
export const solve3 = (rows: Point[], b: number[]): Point | null => solve3Core(rows, b, 1e-12);

