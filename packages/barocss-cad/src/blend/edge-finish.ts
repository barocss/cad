// Fillets and chamfers of B-rep edges by rolling-ball tools. Every selected edge, with the edges that
// continue it tangentially (a slot's rim, the top of a rounded box), gets a tool: the region between its
// two faces and the fillet surface (or the chamfer plane), grown a little outside that corner so no tool
// face lies on a face of the body. A convex edge loses its tool, a concave one gains it, by one analytic
// Boolean with the union of the tools.
//
//   straight edges   between two planes, at any angle and orientation: the corner profile extruded
//                    along the edge (the fillet surface is a cylinder)
//   circular edges   between a plane and a cylinder standing on it (a hole's rim, a boss's top or foot):
//                    the profile revolved about the cylinder's axis (a torus patch; a cone for a chamfer)
//   translational    (R10.1, fillets) straight edges between planes along the edge and cylinders whose axis
//                    runs along it (a rod on a plate, a groove's rim): the section solved with circles
//                    (fillet-section.ts) and extruded
//   coaxial          (R10.1, fillets) circular edges between surfaces of revolution about the circle's axis
//                    (planes square to it, cylinders, cones, spheres, tori): the meridian solved and revolved
//                    Chamfers also admit the convex full small-cap rim of one solid conical frustum.
//   chain ends       where the body ends beyond the edge (every other face there faces onward), the
//                    tool runs past the end and the Boolean trims it; elsewhere it stops at the vertex
//
// Two finished edges meeting at a corner meet in their mitre (the intersection of the two surfaces);
// other edges are refused with a typed reason (TANGENT_FACES, RADIUS_EXCEEDS_FACE, RADIUS_EXCEEDS_CURVATURE,
// NOT_ANALYTIC_PAIR). Every finish must fit on its faces: its contact at most each face's true reach across
// the edge, the least over the edge's length (D88; it replaced the farthest control point, an upper bound).
import { BrepError, type Brep, type BrepFace, brepInput, brepGeometry, orientSense, checkBrepStrict } from '../brep/brep-core.js';
import { buildBrokenReferenceDiagnostic } from '../brep/tnp-reference-diagnostics.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import { isAbortError, withOperationDeadline } from '../core/cancel.js';
import { booleanAnalytic, booleanAnalyticTraced, type FaceGeometry } from '../brep/analytic-boolean.js';
import { planHalfRingFillet, planQuarterSweepRimFillet, retainHalfRingFilletCharts, separateHalfRingFilletTools } from '../brep/exact-ring-intersect.js';
import { bindQuarterSweepFilletContacts } from '../brep/quarter-sweep-fillet-bindings.js';
import { bindFittedHelixFilletContacts, planFittedHelixFilletContact } from '../brep/fitted-helix-fillet-bindings.js';
import { bindStraightSweepRimFilletBindings, straightSweepRimFilletCandidate } from '../brep/straight-sweep-rim-fillet-bindings.js';
import { retainCircularFilletContacts, retainSweepCircularJoinBindings, retainTracedCircularJoinBindings } from '../brep/sweep-circular-join-bindings.js';
import { recordSphericalBoxArea } from '../brep/spherical-box-area.js';
import { circleOf } from '../brep/brep-tessellate.js';
import { findDownstreamPlanarFace, solveChamferOverflowSection } from './cliff-fillet.js';
import { refuseFillet } from './fillet-section.js';
import { contactFacesOf, type EndPlane, type EndSurface, type FilletReport } from './rolling-ball.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled, dotSub, clamp, dir3, neg, len2, unitCross, reject3 } from '../core/vec3.js';
import type { Point, XY } from '../types.js';

import {
  chamferLegs, convexAt, faceReach, intoFaces, isStraightCurve, normalOf, onCurve, outwardNormal, planeReach, squareRefusal, validateCompetingCurvedPlanarFillets,
  type ChamferProfile, type EdgeFinishKind, type Geo, type Use,
} from './edge-finish-reach.js';
import { resolvePerEdgeRadii } from './setback-corner.js';

export { halfRingFilletReferenceRims } from '../brep/exact-ring-intersect.js';
export { faceReach, type ChamferProfile, type EdgeFinishKind };

/** Fillet cross-section continuity mode (#3865): `'tangent'`/`'g1'` (circular rolling-ball) or `'curvature'`/`'g2'` (G2 curvature-continuous). */
import {
  refuse, refuseIfTangentEdge, radiusExceedsFaceDiagnostic, vertexBlendDiagnostic, sheetNormal, guardTangentEdges,
  type FilletContinuity, type FilletCornerMode, type FinishOptions, type StraightCliffPlan,
} from './edge-finish-diagnostics.js';
import {
  finishTopology, supportsQuarterRimFillet, curvedEndTurnsAcrossVertex, validateStraightPlanarFillets,
  radialRimTangents, components, openChain, clipTool, exteriorCylinderProtrusionIssue, generalInto, cornerJoin, closedLoop,
  generalRing, renumbered, touchingGroups, combine, solve3, halfSpace, type EndClip, type CornerJoin,
} from './edge-finish-rings.js';
import {
  cornerTool, straightTool, pairOf, translationalTool, coaxialTool, arcTool,
} from './edge-finish-tools.js';
import { tryPhasedMixedOrSetbackFillet, runFinishBrepEdgesWithFallback } from './edge-finish-phased.js';
import { filletOpenSheetEdges } from './open-sheet-fillet.js';

import { isFiniteNum } from '../core/kernel-ssot-utils.js';

import { tryBuildCreasedSeamConvexRing } from './creased-seam-ring.js';
import { makeDiagnostic } from '../core/barocss-error.js';

export { guardTangentEdges, supportsQuarterRimFillet, type FilletContinuity, type FilletCornerMode, type FinishOptions };

/** Default wall-clock budget (ms) for {@link finishBrepEdges} so pathological multi-patch chains refuse cleanly instead of hanging (#5384). */
export const DEFAULT_FINISH_BUDGET_MS = 12_000;

export function finishBrepEdges(body: Brep, names: readonly string[], size: number, kind: EdgeFinishKind, id: string, options: FinishOptions = {}): Brep {
  const budgetMs = options.budgetMs ?? DEFAULT_FINISH_BUDGET_MS;
  if (!(typeof budgetMs === 'number' && budgetMs > 0)) {
    brepInput(`PARAMETER: budgetMs must be a positive number of milliseconds (got ${String(budgetMs)})`);
  }
  const run = (): Brep => {
    if (body.bodies.length > 0 && body.bodies.every(b => b.kind === 'sheet')) {
      return filletOpenSheetEdges(body, names, size, kind, id, options);
    }
    return runFinishBrepEdgesWithFallback(finishEdges, body, names, size, kind, id, options);
  };
  if (!Number.isFinite(budgetMs)) return run();
  return withOperationDeadline(budgetMs, deadline => {
    try {
      return run();
    } catch (err) {
      if (!isAbortError(err) || deadline.outerAborted()) throw err;
      brepGeometry(`CAPABILITY: [FILLET_BUDGET_EXCEEDED] ${kind} of ${+size.toFixed(6)} mm on [${names.join(', ')}] exceeded its ${deadline.budgetMs} ms budget`,
        undefined,
        undefined,
        makeDiagnostic('FILLET_BUDGET_EXCEEDED', [...names], 'Reduce the radius, select fewer edges, or finish interacting edge chains in separate features.', size, undefined, 'mm', undefined, { budgetMs: deadline.budgetMs }),
      );
    }
  });
}

function finishEdges(body: Brep, names: readonly string[], size: number, kind: EdgeFinishKind, id: string, options: FinishOptions, used: { cylinder: boolean } = { cylinder: false }): Brep {
  let usedCylinder = false;
  try {
  // (`general`: every closed loop by the rolling ball, even where a closed form exists — to check one against the other.)
  const reports = options.reports;
  const { scaleMM, geom, usesOf, atVertex, ends, faces, facesOf, continues } = finishTopology(body);
  const tol = 1e-9 * scaleMM;
  const byName = new Map<string | undefined, Brep['edges'][number]>();
  for (const e of body.edges) byName.set(e.id, e);
  for (const e of body.edges) if (e.name) byName.set(e.name, e);
  const eqPlane = (a: Extract<FaceGeometry, { kind: 'plane' }>, b: Extract<FaceGeometry, { kind: 'plane' }>) => dist(a.n, b.n) < 1e-9 && Math.abs(dotSub(b.o, a.o, a.n)) < 1e3 * tol;
  const eqCyl = (a: { c: Point; a: Point; r: number }, b: { c: Point; a: Point; r: number }) => { const ax = unit(a.a); return len(cross(unit(b.a), ax)) < 1e-9 && Math.abs(b.r - a.r) < 1e3 * tol && len(cross(sub(b.c, a.c), ax)) < 1e3 * tol; };
  const seamsOf = (g: Extract<FaceGeometry, { kind: 'cylinder' }>): Point[] => {
    const a = unit(g.a), on = (f: string) => { const h = geom(f); return h.kind === 'cylinder' && eqCyl(g, h); };
    const out: Point[] = [];
    for (const e of body.edges) {
      const fs = facesOf(e); if (fs.length !== 2 || !fs.every(on)) continue;
      const p = e.curve.controlPoints;
      if (e.curve.degree === 1 && len(cross(dir3(p[p.length - 1], p[0]), a)) <= 1e-9) out.push(reject3(sub(p[0], g.c), a));
    }
    return out;
  };

  const rawEdgeRadiiMap = options.edgeRadii && !Array.isArray(options.edgeRadii)
    ? (options.edgeRadii as Readonly<Record<string, number>>)
    : undefined;
  const chain = new Map<string, Brep['edges'][number]>(), propagatedSeedRadius = new Map<string, number>();
  const refuseRConflict = (ids: string[], a: number, b: number, msg: string) => refuseFillet('EDGE_RADII_INVALID', msg, makeDiagnostic('EDGE_RADII_INVALID', ids, undefined, a, b, 'mm'));
  for (const name of names) {
    const e = byName.get(name);
    if (!e) refuse('SELECTION', `no edge named ${name}; edges: ${body.edges.slice(0, 12).map(x => x.name).join(', ')}${body.edges.length > 12 ? ', …' : ''}`, buildBrokenReferenceDiagnostic(body, 'edge', name, { featureKind: kind }));
    chain.set(e!.id, e!);
    if (rawEdgeRadiiMap) {
      const k = e!.name !== undefined && Object.prototype.hasOwnProperty.call(rawEdgeRadiiMap, e!.name) ? e!.name : Object.prototype.hasOwnProperty.call(rawEdgeRadiiMap, e!.id) ? e!.id : undefined;
      const namedR = k !== undefined ? rawEdgeRadiiMap[k] : undefined;
      if (isFiniteNum(namedR) && namedR > 0) {
        const prevR = propagatedSeedRadius.get(e!.id);
        if (prevR !== undefined && Math.abs(prevR - namedR) > 1e-12) refuseRConflict([e!.name ?? e!.id], namedR, prevR, `conflicting per-edge radii (${prevR} mm vs ${namedR} mm) on edge ${e!.name ?? e!.id}.`);
        propagatedSeedRadius.set(e!.id, namedR);
      }
    }
  }
  for (const queue = [...chain.values()]; queue.length;) {
    const e = queue.pop()!, rE = propagatedSeedRadius.get(e.id);
    for (const end of ends(e)) for (const o of continues(e, end)) {
      let enqueue = !chain.has(o.id);
      if (enqueue) chain.set(o.id, o);
      if (rE !== undefined) {
        const rO = propagatedSeedRadius.get(o.id);
        if (rO !== undefined) {
          if (Math.abs(rO - rE) > 1e-12) refuseRConflict([e.name ?? e.id, o.name ?? o.id], rE, rO, `conflicting per-edge radii (${rE} mm vs ${rO} mm) on tangent-continuous edges ${e.name ?? e.id} and ${o.name ?? o.id}.`);
        } else { propagatedSeedRadius.set(o.id, rE); enqueue = true; }
      }
      if (enqueue) queue.push(o);
    }
  }
  for (const e of chain.values()) {
    const uses = usesOf.get(e.id) ?? [];
    if (uses.length !== 2) refuse('SELECTION', `edge ${e.name} does not join exactly two faces`);
    refuseIfTangentEdge(e, uses);
  }
  // #3865 / #5966 Strict G2 gate: when continuity === 'curvature' | 'g2', admit straight planar-planar edges
  // AND closed G1 tangent-continuous line+arc rims mixing straight plane|plane edges with orthogonal plane|cylinder
  // corner arcs (|dot(plane.n, cyl.a)| >= 1 - 1e-6, where axial curvature is identically zero so G2 quartics are
  // exact across both rails). Refuse pure curved rims, non-orthogonal curved faces, multi-face terminations, and
  // 3+ edge corners explicitly with G2_FILLET_UNSUPPORTED_TOPOLOGY (never falls back to G1).
  if (options.strictG2Planar) {
    const refuseG2 = (msg: string, ids: string[], hint: string, m?: number, l?: number) =>
      refuseFillet('G2_FILLET_UNSUPPORTED_TOPOLOGY', msg, makeDiagnostic('G2_FILLET_UNSUPPORTED_TOPOLOGY', ids, hint, m, l, m !== undefined ? 'count' : undefined));
    const isOrthogonalPlaneCyl = (e: Brep['edges'][number], uses: readonly Use[]): boolean => {
      if (uses.length !== 2) return false;
      const g0 = uses[0].geometry, g1 = uses[1].geometry;
      const pl = g0.kind === 'plane' ? g0 : g1.kind === 'plane' ? g1 : null;
      const cy = g0.kind === 'cylinder' ? g0 : g1.kind === 'cylinder' ? g1 : null;
      if (!pl || !cy) return false;
      return Math.abs(dot(unit(pl.n), unit(cy.a))) >= 1 - 1e-6;
    };
    const g2Comps = components([...chain.values()], (a, b) =>
      a.vertices.some(v => b.vertices.includes(v)),
    );
    const edgeToG2Comp = new Map<string, readonly Brep['edges'][number][]>();
    const validMixedRimComps = new Set<readonly Brep['edges'][number][]>();
    for (const comp of g2Comps) {
      for (const e of comp) edgeToG2Comp.set(e.id, comp);
      const hasStraightPlane = comp.some(e => {
        const u = usesOf.get(e.id) ?? [];
        return isStraightCurve(e.curve) && u.every(x => x.geometry.kind === 'plane');
      });
      const allStraightOrOrthoCyl = comp.every(e => {
        const u = usesOf.get(e.id) ?? [];
        return (isStraightCurve(e.curve) && u.every(x => x.geometry.kind === 'plane')) || isOrthogonalPlaneCyl(e, u);
      });
      if (hasStraightPlane && allStraightOrOrthoCyl && closedLoop(comp)) {
        const tangentOk = comp.every(e => {
          const u = usesOf.get(e.id) ?? [];
          if (isStraightCurve(e.curve) && u.every(x => x.geometry.kind === 'plane')) return true;
          return ends(e).every(end => {
            const chainHere = [...new Set((atVertex.get(end.v) ?? []).filter(x => chain.has(x.id)))];
            if (chainHere.length !== 2) return false;
            return continues(e, end).some(o => chain.has(o.id) && o.id !== e.id);
          });
        });
        if (tangentOk) validMixedRimComps.add(comp);
      }
    }

    for (const e of chain.values()) {
      const uses = usesOf.get(e.id) ?? [], en = e.name ?? e.id;
      const isStraightPlanar = isStraightCurve(e.curve) && uses.every(u => u.geometry.kind === 'plane');
      const isAdmittedMixedCorner = !isStraightPlanar && isOrthogonalPlaneCyl(e, uses) && validMixedRimComps.has(edgeToG2Comp.get(e.id)!);
      if (!isStraightPlanar && !isAdmittedMixedCorner)
        refuseG2(`edge ${en}: G2 curvature continuity requires a straight edge between two planar faces (never falls back to G1).`, [en], 'Use tangent/G1 continuity for curved edges or non-planar adjacent faces.');
      const edgeFaceIds = new Set(uses.map(u => u.face.id));
      for (const vId of new Set(e.vertices)) {
        const inc = atVertex.get(vId) ?? [], chainHere = [...new Set(inc.filter(x => chain.has(x.id)))];
        if (chainHere.length >= 3)
          refuseG2(`vertex ${vId} has ${chainHere.length} G2 fillet edges meeting; use continuity=g1 with corner=g2 for 3+ edge smooth corner patches, or apply continuity=g2 to non-intersecting straight planar edges.`, chainHere.map(x => x.name ?? x.id), 'Use continuity=g1 with corner=g2 on 3+ edge corners, or apply continuity=g2 to non-intersecting planar edges.', chainHere.length, 2);
        const otherFaces = new Set<string>();
        for (const oe of inc) for (const u of usesOf.get(oe.id) ?? []) if (!edgeFaceIds.has(u.face.id)) otherFaces.add(u.face.id);
        if (chainHere.length === 1 && otherFaces.size > 1)
          refuseG2(`edge ${en}: multi-face termination (${otherFaces.size} end faces at vertex ${vId}) is not supported for G2 continuity.`, [en], 'Use tangent/G1 continuity for multi-face edge terminations.', otherFaces.size, 1);
      }
    }
  }
  // (A variable radius: each of its points on one of the edges finished, D100.)
  for (const p of options.radii ?? []) if (![...chain.values()].some(e => onCurve(e.curve, p.at, 1e-6 * scaleMM))) refuse('SELECTION', `the radius point (${p.at.map(q => +q.toFixed(6)).join(', ')}) lies on none of the edges filleted`);
  let edgeRadiiMap: Readonly<Record<string, number>> | undefined = rawEdgeRadiiMap;
  if (rawEdgeRadiiMap && propagatedSeedRadius.size > 0) {
    const expanded: Record<string, number> = { ...rawEdgeRadiiMap };
    for (const [edgeId, r] of propagatedSeedRadius) {
      const edgeObj = chain.get(edgeId);
      if (!edgeObj) continue;
      const key = edgeObj.name ?? edgeObj.id;
      if (!Object.prototype.hasOwnProperty.call(expanded, key)) {
        expanded[key] = r;
      }
    }
    edgeRadiiMap = expanded;
    options = { ...options, edgeRadii: expanded };
  }
  const perEdgeRadii = kind === 'fillet' ? resolvePerEdgeRadii(body, chain, size, { ...options, edgeRadii: edgeRadiiMap }) : null;
  if (rawEdgeRadiiMap) {
    const keys = new Set([...chain.values()].flatMap(edge => [edge.name, edge.id]));
    if (kind !== 'fillet' || options.radii || !perEdgeRadii || Object.keys(rawEdgeRadiiMap).some(key => !keys.has(key))) {
      refuse('PARAMETER', 'Specify per-edge radii only for selected fillet edges, without a radius schedule.');
    }
    const values = new Set(perEdgeRadii!.values());
    if (values.size === 1) {
      size = [...values][0];
      options = { ...options, edgeRadii: undefined };
    }
  }
  if (options.singleConvexEdge && chain.size !== 1)
    refuse('SELECTION', 'two interior fillet stations need one edge without tangent continuations.');
  const refuseTubeR = (label: string, r: number) => refuseFillet('CONTACT_LEAVES_FACE', `A complete ${label} rim fillet needs a radius smaller than the ${+r.toPrecision(9)} mm tube radius.`, makeDiagnostic('CONTACT_LEAVES_FACE', [...chain.values()].map(edge => edge.name ?? edge.id), `Use a fillet radius smaller than ${+r.toPrecision(9)} mm.`, size, r, 'mm'));
  const halfRing = kind === 'fillet' && !options.radii && !options.shape && (chain.size === 2 || chain.size === 4)
    ? planHalfRingFillet(body, [...chain.values()].map(edge => edge.name ?? edge.id)) : undefined;
  if (halfRing && !(size < halfRing.radius - halfRing.roundoff)) refuseTubeR('half-ring', halfRing.radius);
  const quarterRim = kind === 'fillet' && !options.radii && (!options.shape || options.shape.kind === 'circular') && chain.size === 2
    ? planQuarterSweepRimFillet(body, [...chain.values()].map(edge => edge.name ?? edge.id)) : undefined;
  const fittedHelixRim = kind === 'fillet' && !options.radii && (!options.shape || options.shape.kind === 'circular') && chain.size === 1
    ? planFittedHelixFilletContact(body, chain.values().next().value!) : undefined;
  if (quarterRim && !(size < quarterRim.radius - quarterRim.roundoff)) refuseTubeR('circular Sweep', quarterRim.radius);
  // Capture the original body's scope. Phased passes can use newly generated names.
  if (options.tangentTargets) {
    options.tangentTargets.clear();
    const edges = [...chain.values()];
    if (edges.every(edge => edge.name)) for (const edge of edges) options.tangentTargets.add(edge.name!);
  }

  // Fast <1 ms analytic pre-check for competing curved/circular finishes on shared planar faces
  // (e.g. concentric rims of an annular hollow tube where r_out + r_in >= R_out - R_in).
  const allowOverflowEarly = options.overflow === 'auto';
  const allowCliffEarly = kind === 'fillet' && !!(options.keepTopEdge || options.rollOver || allowOverflowEarly);
  if (!options.radii && !allowCliffEarly && !(kind === 'chamfer' && allowOverflowEarly)) {
    validateCompetingCurvedPlanarFillets(body, chain, size, perEdgeRadii, tol, scaleMM, usesOf, kind, options.chamfer, sheetNormal);
  }

  const phasedResult = tryPhasedMixedOrSetbackFillet({
    body, names, size, kind, id, options, scaleMM, chain, perEdgeRadii,
    usesOf, atVertex, ends, facesOf, geom, runFinishBrepEdges: finishBrepEdges,
  });
  if (phasedResult) return phasedResult;

  // Arcs covering a whole circle make one closed-form tool when its supports admit one.
  const skip = new Set<string>(), closedCircle = new Set<string>();
  const circleKey = (e: Brep['edges'][number]) => {
    const k = circleOf(e.curve), us = usesOf.get(e.id) ?? [];
    if (!k || e.curve.degree === 1) return null;
    const pl = us.find(u => u.geometry.kind === 'plane')?.geometry as Extract<FaceGeometry, { kind: 'plane' }> | undefined;
    const cy = us.find(u => u.geometry.kind === 'cylinder')?.geometry as Extract<FaceGeometry, { kind: 'cylinder' }> | undefined;
    const r = (x: number) => Math.round(x / (1e3 * tol));
    if (pl && cy) return [...k.c.map(r), r(k.r), r(dot(pl.n, pl.o)), ...pl.n.map(x => Math.round(x * 1e9)), r(cy.r)].join(',');
    // (R10.1, coaxial: the pieces of one circle between the halves of two surfaces of revolution — the same
    // section at every point of it, into each face and out of it, about the circle's axis.)
    if (us.length !== 2 || us.some(u => u.geometry.kind === 'other')) return null;
    const [E0] = ends(e), axis0 = unitCross(k.e1, k.e2), a = axis0.find(x => Math.abs(x) > 1e-9)! > 0 ? axis0 : neg(axis0);
    const radial = dir3(E0.x, k.c), q = (x: number) => Math.round(x * 1e9);
    const sides = intoFaces(e, us, E0.x, E0.out).map(x => [dot(x.w, radial), dot(x.w, a), dot(x.n, radial), dot(x.n, a)].map(q).join(':')).sort();
    return ['coaxial', ...k.c.map(r), r(k.r), ...a.map(q), ...sides].join(',');
  };
  const groups = new Map<string, Brep['edges'][number][]>();
  if (!options.general) for (const e of chain.values()) { const key = circleKey(e); if (key) groups.set(key, [...(groups.get(key) ?? []), e]); }
  for (const list of groups.values()) {
    // (A circle with an edge the rolling ball takes — its closed form would run over a smooth edge — is the ball's whole.)
    if (list.some(e => options.generalEdges?.includes(e.id))) continue;
    const total = list.reduce((acc, e) => { const k = circleOf(e.curve)!; return acc + k.spans.reduce((a, x) => a + x.phi, 0); }, 0);
    if (Math.abs(total - 2 * Math.PI) > 1e-9) continue;
    // A circular rim can lie on a noncoaxial support. The rolling ball needs the entire chain.
    if (kind === 'fillet' && list.some(e => pairOf(e, usesOf.get(e.id)!, false, kind, tol, true) === 'general')) continue;
    closedCircle.add(list[0].id);
    for (const e of list.slice(1)) skip.add(e.id);
  }

  const convexTools: Brep[] = [], concaveTools: Brep[] = [], cornerTools: Brep[] = [], concaveCorners: Brep[] = [], handled = new Set<string>(), rings: { brep: Brep; convex: boolean; contactFaces: string[]; sides: string[]; report: FilletReport }[] = [];
  let straightSweepRimTool: Brep | undefined;
  let circularStock: { cylinders: BrepFace[]; cones: BrepFace[] } | undefined;
  // (Rings with an end square on a face, by that edge's name: a Boolean failing there is that end's refusal.)
  const squareEnds = new Map<object, string>();
  // Corner blends: where three filleted straight edges between three planes meet at a convex vertex,
  // the rolling ball rounds the corner with a sphere about the point r from all three planes. Each
  // edge's tool then stops at the plane through that centre square to the edge (where its cylinder
  // touches the sphere), and a corner tool (the cone from the centre to the vertex, less the ball)
  // fills the corner.
  const setbackDiag = (edgeId: string, need: number, L: number): KernelDiagnostic => {
    const safeMax = need > 0 ? +(size * (L / need)).toFixed(6) : 0;
    return {
      diagnosticCode: 'CORNER_SETBACK_EXCEEDS_EDGE',
      entityIds: [edgeId],
      measured: +size.toFixed(6),
      ...(safeMax > 0 ? { limit: safeMax } : {}),
      unit: 'mm',
      recoveryHint: safeMax > 0 ? `Use a fillet radius strictly smaller than ${safeMax} mm.` : 'Use a smaller fillet radius.',
      context: { safeMax, edgeLengthMM: +L.toFixed(6), requiredSetbackMM: +need.toFixed(6) },
    };
  };
  // Pre-validate competing opposite/adjacent planar finishes BEFORE 3-edge corner setbacks so
  // symmetric impossible batches (e.g. box 20x20x10 fillet r=8 > h/2=5) report [RADIUS_EXCEEDS_FACE]
  // with the exact limiting face span rather than a secondary corner setback error (#6041).
  const allowOverflow = options.overflow === 'auto';
  const allowCliff = kind === 'fillet' && !!(options.keepTopEdge || options.rollOver || allowOverflow);
  const cliffPlans = (kind === 'fillet' && !options.radii) || (kind === 'chamfer' && !allowOverflow)
    ? validateStraightPlanarFillets(body, chain, skip, options.generalEdges, size, tol, scaleMM, usesOf, atVertex, ends, facesOf, continues, geom, allowCliff, allowOverflow, kind, options.chamfer)
    : new Map<string, StraightCliffPlan>();

  const trims = new Map<string, number[]>();
  if (kind === 'fillet' && !options.radii && !(options.shape && options.shape.kind !== 'circular')) for (const [v, incident] of atVertex) {
    const here = incident.filter(e => chain.has(e.id) && !skip.has(e.id));
    if (here.length !== 3 || !here.every(e => isStraightCurve(e.curve))) continue;
    const fids = [...new Set(here.flatMap(facesOf))];
    if (fids.length !== 3 || !fids.every(f => geom(f).kind === 'plane')) continue;
    const V = body.vertices.find(x => x.id === v)!.point;
    // (All convex: the ball inside the material, r in from each plane; all concave — a pocket's corner, R10.3b, D93 — in
    // the air, r out from each, its corner tool added. Mixed corners are blended in two passes, below.)
    const convexity = here.map(e => convexAt(intoFaces(e, usesOf.get(e.id)!, ends(e)[0].x, ends(e)[0].out)));
    if (!(convexity.every(c => c) || convexity.every(c => !c))) continue;
    const inward = convexity[0], ns = fids.map(f => (geom(f) as Extract<FaceGeometry, { kind: 'plane' }>).n), C = solve3(ns, ns.map(n => dot(n, V) + (inward ? -size : size)));
    if (!C) continue;
    const outs = here.map(e => ends(e).find(x => x.v === v)!.out), setbacks = outs.map(d => dotSub(C, V, d));
    here.forEach((e, k) => {
      const L = dist(ends(e)[1].x, ends(e)[0].x);
      if (!(setbacks[k] > 0) || setbacks[k] >= L) refuse('PARAMETER', `edge ${e.name ?? e.id}: a fillet of ${size} mm does not fit (the corner needs ${+setbacks[k].toFixed(6)} mm of a ${+L.toFixed(6)} mm edge)`, setbackDiag(e.name ?? e.id, setbacks[k], L));
      const t = trims.get(e.id) ?? [0, 0]; t[ends(e)[0].v === v ? 0 : 1] = setbacks[k]; trims.set(e.id, t);
    });
    // (Added, a concave corner's tool is kept within g of the air side of each face: its cone reaches well past V, and
    // past a wall thinner than that it would add material outside the body.)
    let ct = cornerTool(V, C, outs, size, id);
    if (!inward) for (const n of ns) ct = booleanAnalytic(ct, halfSpace(subScaled(V, n, size / 2), neg(n), 8 * (dist(V, C) + size), `${id}_k`), 'difference', { id: `${id}_c` });
    (inward ? cornerTools : concaveCorners).push(ct);
  }
  // Corner blends at both ends of one edge must leave some of it between them.
  for (const [eid, [t0, t1]] of trims) {
    const e = body.edges.find(x => x.id === eid)!, [E0, E1] = ends(e), L = dist(E1.x, E0.x);
    if (t0 + t1 >= L - tol) refuse('PARAMETER', `edge ${e.name ?? e.id}: a fillet of ${size} mm is too large (the corners at its ends need ${+(t0 + t1).toFixed(6)} mm of a ${+L.toFixed(6)} mm edge)`, setbackDiag(e.name ?? e.id, t0 + t1, L));
  }
  // R10.3a (D92): two finished edges meeting at an inside corner of the face they share, where the edge between their
  // other faces (not finished) turns the other way to the fillet — convex for a concave fillet (a lug's corner standing
  // on a tube), concave for a convex one: the ball rolls round that edge from one to the other, and they are one chain.
  const cornerOf = new Map<string, CornerJoin>();
  if (kind === 'fillet') for (const e of chain.values()) for (const end of ends(e)) for (const o of atVertex.get(end.v) ?? []) {
    if (o.id === e.id || !chain.has(o.id) || skip.has(o.id) || skip.has(e.id) || cornerOf.has(`${e.id}|${o.id}`)) continue;
    const c = cornerJoin(e, o, end.v, usesOf, atVertex, ends, chain);
    if (c) { cornerOf.set(`${e.id}|${o.id}`, c); cornerOf.set(`${o.id}|${e.id}`, c); }
  }
  const chamferPlaneOf = (ed: Brep['edges'][number], ul: Use[], atX: Point, atV: string) => {
    const [a0, a1] = ends(ed), d = isStraightCurve(ed.curve) ? dir3(a1.x, a0.x) : (a0.v === atV ? a0.out : neg(a1.out));
    const sd = ul.map(u => { const n = normalOf(u.geometry, atX) ?? sheetNormal(u.face, atX); return { n, w: unitCross(n, orientSense(d, u.sense)) }; });
    const [t0, t1] = chamferLegs(ul[0].face.name, ul[1].face.name, Math.acos(clamp(dot(sd[0].w, sd[1].w), -1, 1)), size, options.chamfer, ed.name ?? ed.id);
    const a = addScaled(atX, sd[0].w, t0), raw = cross(sub(addScaled(atX, sd[1].w, t1), a), d);
    if (len(raw) <= 1e-12) return null;
    let n = unit(raw), fv = dotSub(atX, a, n);
    if (fv < 0) { n = neg(n); fv = -fv; }
    return { a, n, fv, convex: convexAt(sd) };
  };
  const okChamferPair = (ul: Use[]) => ul.every(u => u.geometry.kind === 'plane')
    || (ul.length === 2 && ul.some(u => u.geometry.kind === 'plane') && ul.some(u => u.geometry.kind === 'cylinder'));
  const isPlanarCapChamferPair = (ed: Brep['edges'][number], ul: Use[], sharedId: string, atX: Point) => {
    if (ul.length !== 2 || geom(sharedId).kind !== 'plane') return false;
    const other = ul.find(u => u.face.id !== sharedId);
    if (!other) return false;
    const nS = unit((geom(sharedId) as Extract<FaceGeometry, { kind: 'plane' }>).n);
    const nO = normalOf(other.geometry, atX) ?? sheetNormal(other.face, atX);
    return Math.abs(dot(nO, nS)) < 1e-3;
  };
  // Closed planar-cap loops containing freeform NURBS walls (e.g. multi-bezier extrusions with subtle 0.05..10 deg
  // side-seam creases, #6078): route the full closed cap loop as one C2-bridged rolling-ball ring so tiny convex
  // creases never split into grazing open tools or stall at 4096 stations.
  if (kind === 'fillet' && !options.radii && !options.shape && !options.general) {
    const capEdgesByPlane = new Map<string, Brep['edges'][number][]>();
    for (const e of chain.values()) {
      if (skip.has(e.id) || handled.has(e.id)) continue;
      const us = usesOf.get(e.id) ?? [];
      if (us.length !== 2) continue;
      for (const u of us) {
        if (u.geometry.kind === 'plane') {
          let arr = capEdgesByPlane.get(u.face.id);
          if (!arr) capEdgesByPlane.set(u.face.id, arr = []);
          arr.push(e);
        }
      }
    }
    const maxSeamCos = Math.cos((10 * Math.PI) / 180);
    for (const [capId, capEdges] of capEdgesByPlane) {
      for (const subEdges of components(capEdges, (a, b) => a.vertices.some(v => b.vertices.includes(v)))) {
        if (subEdges.length < 3 || subEdges.some(e => handled.has(e.id))) continue;
        if (!subEdges.some(e => (usesOf.get(e.id) ?? []).some(u => u.geometry.kind === 'other'))) continue;
        if (subEdges.some(e => e.vertices.some(v => (atVertex.get(v) ?? []).filter(x => chain.has(x.id)).length > 2))) continue;
        const capLp = closedLoop(subEdges);
        if (!capLp) continue;
        let allSubtleSeams = true;
        for (let k = 0; k < capLp.length; k++) {
          const cur = capLp[k], nxt = capLp[(k + 1) % capLp.length];
          const vId = cur.reversed ? cur.e.vertices[0] : cur.e.vertices[1];
          const vPt = body.vertices.find(v => v.id === vId)!.point;
          const fA = (usesOf.get(cur.e.id) ?? []).find(u => u.face.id !== capId);
          const fB = (usesOf.get(nxt.e.id) ?? []).find(u => u.face.id !== capId);
          if (!fA || !fB) { allSubtleSeams = false; break; }
          const nA = normalOf(fA.geometry, vPt) ?? sheetNormal(fA.face, vPt);
          const nB = normalOf(fB.geometry, vPt) ?? sheetNormal(fB.face, vPt);
          if (dot(nA, nB) < maxSeamCos) { allSubtleSeams = false; break; }
        }
        if (!allSubtleSeams) continue;
        const bridged = tryBuildCreasedSeamConvexRing(body, capLp, usesOf, size, id, scaleMM);
        if (bridged) {
          rings.unshift(bridged);
          reports?.push(bridged.report);
          for (const e of subEdges) handled.add(e.id);
        }
      }
      // Open planar-cap chains mixing freeform NURBS walls and straight/curved walls across subtle convex creases
      // (0.05..12 deg, e.g. composite bezier+line C-handles, #6146): bridge each subtle convex crease into one
      // continuous open rolling-ball tool so grazing spline-cylinder miter Booleans never leave open edges.
      const maxOpenCreaseCos = Math.cos((15 * Math.PI) / 180);
      const minOpenCreaseCos = Math.cos((0.05 * Math.PI) / 180);
      const perpCapEdges = capEdges.filter(e => !handled.has(e.id) && isPlanarCapChamferPair(e, usesOf.get(e.id) ?? [], capId, ends(e)[0].x));
      const joinsSubtleConvex = (a: Brep['edges'][number], b: Brep['edges'][number]): boolean => {
        const vId = a.vertices.find(v => b.vertices.includes(v));
        if (!vId) return false;
        if ((atVertex.get(vId) ?? []).filter(x => chain.has(x.id)).length !== 2) return false;
        if (cornerOf.has(`${a.id}|${b.id}`)) return false;
        const endA = ends(a).find(x => x.v === vId)!;
        if (continues(a, endA).some(x => x.id === b.id)) return true;
        const fA = (usesOf.get(a.id) ?? []).find(u => u.face.id !== capId);
        const fB = (usesOf.get(b.id) ?? []).find(u => u.face.id !== capId);
        if (!fA || !fB) return false;
        const nA = normalOf(fA.geometry, endA.x) ?? sheetNormal(fA.face, endA.x);
        const nB = normalOf(fB.geometry, endA.x) ?? sheetNormal(fB.face, endA.x);
        return dot(nA, nB) >= maxOpenCreaseCos;
      };
      for (const subEdges of components(perpCapEdges, joinsSubtleConvex)) {
        if (subEdges.length < 2 || subEdges.some(e => handled.has(e.id))) continue;
        if (!subEdges.some(e => (usesOf.get(e.id) ?? []).some(u => u.geometry.kind === 'other'))) continue;
        const openLp = openChain(subEdges);
        if (!openLp) continue;
        let hasCrease = false;
        for (let k = 0; k < openLp.length - 1; k++) {
          const cur = openLp[k], nxt = openLp[k + 1];
          const vId = cur.reversed ? cur.e.vertices[0] : cur.e.vertices[1];
          const vPt = body.vertices.find(v => v.id === vId)!.point;
          const fA = (usesOf.get(cur.e.id) ?? []).find(u => u.face.id !== capId);
          const fB = (usesOf.get(nxt.e.id) ?? []).find(u => u.face.id !== capId);
          if (!fA || !fB) { hasCrease = false; break; }
          const nA = normalOf(fA.geometry, vPt) ?? sheetNormal(fA.face, vPt);
          const nB = normalOf(fB.geometry, vPt) ?? sheetNormal(fB.face, vPt);
          const dN = dot(nA, nB);
          if (dN < maxOpenCreaseCos) { hasCrease = false; break; }
          if (dN < minOpenCreaseCos) hasCrease = true;
        }
        if (!hasCrease) continue;
        const openPast: (EndPlane | null)[] = [null, null];
        let endsOk = true;
        for (let i = 0; i < 2; i++) {
          const o = openLp[i === 0 ? 0 : openLp.length - 1], E = ends(o.e);
          const end = i === 0 ? (o.reversed ? E[1] : E[0]) : (o.reversed ? E[0] : E[1]);
          const meet = (atVertex.get(end.v) ?? []).filter(x => !subEdges.includes(x) && chain.has(x.id));
          if (meet.length === 1) {
            const x = meet[0];
            const across = facesOf(x).find(f => f !== capId);
            if (!across || !facesOf(x).includes(capId) || cornerOf.has(`${o.e.id}|${x.id}`)) { endsOk = false; break; }
            const ga = geom(across);
            const ownWall = facesOf(o.e).find(f => f !== capId);
            const nO = ownWall ? (normalOf(geom(ownWall), end.x) ?? sheetNormal(faces.get(ownWall)!, end.x)) : null;
            const nA = normalOf(ga, end.x) ?? sheetNormal(faces.get(across)!, end.x);
            const bis = nO && dot(nO, nA) > 0.9 ? sub(nA, nO) : null;
            openPast[i] = bis && len(bis) > 1e-6 ? { o: end.x, n: unit(bis) } : ga.kind === 'plane' ? { o: ga.o, n: ga.n } : { o: end.x, n: nA };
          } else if (meet.length === 0) {
            const ownFs = new Set(subEdges.flatMap(facesOf));
            const others = [...new Set((atVertex.get(end.v) ?? []).flatMap(facesOf).filter(f => !ownFs.has(f)))];
            if (others.length === 1) {
              const g = geom(others[0]);
              const n = normalOf(g, end.x) ?? sheetNormal(faces.get(others[0])!, end.x);
              if (-dot(n, end.out) <= 1e-6) { endsOk = false; break; }
              openPast[i] = g.kind === 'plane' ? { o: g.o, n: g.n } : { o: end.x, n };
            } else { endsOk = false; break; }
          } else { endsOk = false; break; }
        }
        if (!endsOk) continue;
        const bridged = tryBuildCreasedSeamConvexRing(body, openLp, usesOf, size, id, scaleMM, { past: openPast });
        if (bridged) {
          rings.unshift(bridged);
          reports?.push(bridged.report);
          for (const e of subEdges) handled.add(e.id);
        }
      }
    }
  }
  // R10.2a (D89): a closed loop of the chain with an edge no closed form finishes gets one rolling-ball tool.
  const rawComps = components([...chain.values()].filter(e => !skip.has(e.id) && !handled.has(e.id)), (e, o) => ends(e).some(end => continues(e, end).some(x => x.id === o.id)) || cornerOf.has(`${e.id}|${o.id}`));
  const workComps: Brep['edges'][number][][] = [];
  for (const c0 of rawComps) {
    const rolls0 = c0.some(e => c0.some(o => cornerOf.has(`${e.id}|${o.id}`)));
    const lp0 = rolls0 ? closedLoop(c0) : null;
    if (lp0 && kind === 'fillet' && !options.general && !c0.some(e => options.generalEdges?.includes(e.id))) {
      const hasSharpBreak = lp0.some((a, k) => {
        const b = lp0[(k + 1) % lp0.length], v = a.reversed ? a.e.vertices[0] : a.e.vertices[1], end = ends(a.e).find(x => x.v === v)!;
        return !cornerOf.has(`${a.e.id}|${b.e.id}`) && !continues(a.e, end).some(x => x.id === b.e.id);
      });
      const allAnalytic = hasSharpBreak && c0.every(e => {
        const st = isStraightCurve(e.curve);
        return (st && usesOf.get(e.id)!.every(u => u.geometry.kind === 'plane')) || pairOf(e, usesOf.get(e.id)!, st, kind, tol, true) !== 'general';
      });
      if (allAnalytic) {
        // Closed planar-cap loop mixing reflex rolling corners (cornerOf) with sharp convex miter corners and
        // analytic arcs/cylinders (#6019): isolate only the reflex cornerOf pairs into rolling-ball open chains
        // so analytic straight/arc/spherical tools + analytic miter handle the rest cleanly.
        const reflexEdges = c0.filter(e => c0.some(o => cornerOf.has(`${e.id}|${o.id}`)));
        for (const sub of components(reflexEdges, (e, o) => cornerOf.has(`${e.id}|${o.id}`))) workComps.push(sub);
        continue;
      }
    }
    workComps.push(c0);
  }
  for (const comp of workComps) {
    for (const e of comp) if ((usesOf.get(e.id) ?? []).length !== 2) refuse('SELECTION', `edge ${e.name} does not join exactly two faces`);
    const straightOf = (e: Brep['edges'][number]) => isStraightCurve(e.curve);
    // (A chain rolling round an edge at a corner is the rolling ball's whole, whatever its edges' own classes.)
    const rolls = comp.some(e => comp.some(o => cornerOf.has(`${e.id}|${o.id}`)));
    const general = (options.general || (kind === 'fillet' && (rolls || comp.some(e => options.generalEdges?.includes(e.id))))) && (closedLoop(comp) || openChain(comp)) ? comp : comp.filter(e => !(straightOf(e) && usesOf.get(e.id)!.every(u => u.geometry.kind === 'plane')) && pairOf(e, usesOf.get(e.id)!, straightOf(e), kind, tol, true) === 'general');
    if (!general.length) continue;
    // A closed loop makes a ring; an open chain (R10.2b) a capped tool, run on past an end where the body ends there
    // (a convex finish) or into a wall (a concave one), else stopped at it.
    const loop = closedLoop(comp), open = loop ? null : openChain(comp);
    if (!loop && !open) {
      // Decompose branching general chains into ordered non-branching tangent-continuous waves (primary chain first,
      // then branching spur chains re-resolved on the updated body).
      if (!options.phased) {
        const subComps = components(comp, (e, o) => ends(e).some(end => continues(e, end).some(x => x.id === o.id)));
        if (subComps.length >= 2 && subComps.every(sc => closedLoop(sc) || openChain(sc))) {
          const keyOf = (xs: Brep['edges'][number][]) => xs.map(e => e.name ?? e.id).sort().join(',');
          const ordered = [...subComps].sort((a, b) => (+!closedLoop(a) - +!closedLoop(b)) || (b.length - a.length) || keyOf(a).localeCompare(keyOf(b)));
          const compIds = new Set(comp.map(e => e.id)), rest = [...chain.values()].filter(e => !compIds.has(e.id));
          const waves = [...ordered, ...(rest.length ? [rest] : [])].map(sc => sc.map(e => e.name ?? e.id));
          let cur = body;
          waves.forEach((w, wi) => {
            const targetNames = new Set<string>();
            for (const want of w) {
              const base = want.split('#')[0], exact = cur.edges.filter(e => e.name === want);
              for (const e of exact.length ? exact : cur.edges.filter(e => e.name === base || e.name?.startsWith(`${base}#`))) if (e.name) targetNames.add(e.name);
            }
            if (targetNames.size) cur = finishEdges(cur, [...targetNames], size, kind, `${id}_b${wi}`, { ...options, phased: true });
          });
          return cur;
        }
      }
      refuse('CAPABILITY', `edge ${general[0].name}: its chain branches; finishing it there is not supported yet`);
    }
    // (Each joint of the chain carries it on tangentially or rolls round a corner: anything else — a corner where a third
    // finished edge leaves, so no ball rolls round it — is a vertex blend, R10.3b.)
    const seq = (loop ?? open)!;
    for (let k = 0; k < (loop ? seq.length : seq.length - 1); k++) {
      const a = seq[k], b = seq[(k + 1) % seq.length], v = a.reversed ? a.e.vertices[0] : a.e.vertices[1], end = ends(a.e).find(x => x.v === v)!;
      if (!cornerOf.has(`${a.e.id}|${b.e.id}`) && !continues(a.e, end).some(x => x.id === b.e.id)) refuse('CAPABILITY', `[VERTEX_BLEND_UNSUPPORTED] edges ${a.e.name} and ${b.e.name} meet at a corner with another finished edge; blending more than two edges at this corner is not supported yet`, makeDiagnostic('VERTEX_BLEND_UNSUPPORTED', [a.e.name ?? a.e.id, b.e.name ?? b.e.id], 'Up to three rounded edges can meet at a corner. Leave one edge out and round it in a second fillet.'));
    }
    // Each end runs past: where the body ends there a convex tool's run is trimmed by the Boolean, a concave one's (it
    // would add material beyond the end) is clipped by the end face's plane; into a wall a concave tool's run adds
    // nothing, a convex one's (it would cut the wall) is clipped by the wall's plane. A clip needs one plane there.
    let past: (EndPlane | null)[] = [null, null];
    const clips: { readonly clip: EndClip; readonly kept?: Point; readonly end?: { readonly x: Point; readonly out: Point; readonly back: number } }[] = [];
    const clipped: [boolean, boolean] = [false, false];
    let squareEnd: string | null = null;
    let endTangents: readonly [Point, Point] | undefined;
    if (open) {
      const sideFaces = new Set(comp.flatMap(facesOf)), sides = generalInto(open[0], usesOf, ends), convex0 = convexAt(sides);
      const chainChord = open.reduce((acc, item) => { const es = ends(item.e); return acc + dist(es[1].x, es[0].x); }, 0);
      const maxSize = kind === 'chamfer' ? Math.max(size, options.chamfer?.distance2 ?? size) : size;
      if (options.singleConvexEdge && (!convex0 || dist(sides[0].n, sides[1].n) < 1e-9))
        refuse('SELECTION', 'two interior fillet stations need a convex edge.');
      // A radial stock face already lies in the circle's end section plane. Use it as the
      // tool cap so the Boolean can share the existing section edge without tracing a near-end cut.
      if (convex0 && open.length === 1 && chain.size === 1 && options.radii?.length === 2 &&
          (!options.shape || options.shape.kind === 'circular')) {
        const { e, reversed } = open[0];
        const radial = radialRimTangents(e, usesOf.get(e.id)!, atVertex, facesOf, geom, options.radii.map(station => station.at), scaleMM);
        if (radial) endTangents = reversed ? [neg(radial[1]), neg(radial[0])] : radial;
      }
      if (!endTangents) {
        const computedPast: (EndPlane | null)[] = [null, null];
        for (let i = 0; i < 2; i++) {
          const o = open[i === 0 ? 0 : open.length - 1], E = ends(o.e), end = i === 0 ? (o.reversed ? E[1] : E[0]) : (o.reversed ? E[0] : E[1]);
          // Another finished edge at the end: where it shares a face with this one at a convex corner of that face, the
          // same way round (a rounded top's corner, its upright edge left sharp), both run past and the Boolean makes the
          // mitre between them — this one until its section clears the other's own face (R10.3a, D92); a corner of three
          // finished edges is a vertex blend (R10.3b).
          const meet = (atVertex.get(end.v) ?? []).filter(x => !comp.includes(x) && chain.has(x.id));
          if (meet.length) {
            // If this open rolling-ball subchain meets a tangent finished neighbor (e.g. an isolated reflex
            // corner pair meeting an analytic corner cylinder tangentially, #6019), stop cleanly at the
            // shared tangent cross-section plane where the adjacent analytic tool starts.
            if (meet.length === 1 && continues(o.e, end).some(q => q.id === meet[0].id)) {
              computedPast[i] = null;
              continue;
            }
            const x = meet[0], shared = facesOf(x).filter(f => facesOf(o.e).includes(f)), ownDir = end === E[0] ? E[0].out : neg(E[1].out);
            const into = usesOf.get(o.e.id)!.map(u => { const nn = sheetNormal(u.face, end.x); return { f: u.face.id, n: nn, w: unitCross(nn, orientSense(ownDir, u.sense)) }; });
            // At an equatorial tangent singularity (e.g. equal-radius Steinmetz cylinder intersection where n1 || n2),
            // the rolling-ball fillet naturally pinches to zero width before reaching the vertex, so each chain can
            // terminate independently without a multi-edge corner blend (#5441).
            if (into.length === 2 && !facesOf(o.e).every(f => geom(f).kind === 'plane') && len(cross(into[0].n, into[1].n)) < 1e-2) {
              computedPast[i] = null;
              continue;
            }
            const ex = ends(x), xe = ex.find(q => q.v === end.v)!, sw = into.find(q => q.f === shared[0]), xOwn = xe === ex[0] ? xe.out : neg(xe.out);
            const xs = usesOf.get(x.id)!.map(u => { const nn = sheetNormal(u.face, end.x); return { n: nn, w: unitCross(nn, orientSense(xOwn, u.sense)) }; });
            const across = facesOf(x).find(f => f !== shared[0]);
            // Allow planar-cap 2.5D extrusion corners where a shared flat face (e.g. top/bottom cap) meets two
            // perpendicular vertical walls (planes, cylinders, or extruded NURBS/Bezier faces).
            const planar = facesOf(o.e).every(f => geom(f).kind === 'plane') && (!across || geom(across).kind === 'plane');
            const planarCapCorner = !planar && shared.length === 1 && geom(shared[0]).kind === 'plane' && (() => {
              const nS = unit((geom(shared[0]) as Extract<FaceGeometry, { kind: 'plane' }>).n);
              const otherOfO = facesOf(o.e).find(f => f !== shared[0]);
              if (!otherOfO || !across) return false;
              const nO = normalOf(geom(otherOfO), end.x) ?? sheetNormal(faces.get(otherOfO)!, end.x);
              const nA = normalOf(geom(across), end.x) ?? sheetNormal(faces.get(across)!, end.x);
              return Math.abs(dot(nO, nS)) < 1e-3 && Math.abs(dot(nA, nS)) < 1e-3;
            })();
            const isReflex = !(dot(xe.out, sw?.w ?? [0, 0, 0]) > 1e-6);
            if (isReflex && kind === 'chamfer' && meet.length === 1 && shared.length === 1 && sw && planarCapCorner && convexAt(xs) === convex0 && across) {
              const pe = chamferPlaneOf(o.e, usesOf.get(o.e.id)!, end.x, end.v);
              const po = pe ? chamferPlaneOf(x, usesOf.get(x.id)!, end.x, end.v) : null;
              const nM = po && pe!.convex === po.convex ? sub(scale(pe!.n, po.fv), scale(po.n, pe!.fv)) : null;
              if (nM && len(nM) > 1e-12) {
                const uM = unit(nM);
                clips.push({ clip: { kind: 'plane', o: end.x, n: uM }, kept: addScaled(end.x, end.out, 1e-3 * Math.max(chainChord, 1e-3 * scaleMM)) });
                clipped[i] = true;
                computedPast[i] = { o: end.x, n: uM };
                continue;
              }
            }
            if (meet.length > 1 || shared.length !== 1 || !sw || isReflex || convexAt(xs) !== convex0 || !across || (!planar && !planarCapCorner)) refuse('CAPABILITY', `[VERTEX_BLEND_UNSUPPORTED] edge ${o.e.name}: it meets another finished edge at its end; blending multiple curved or non-planar edges at a shared vertex is not supported yet`, makeDiagnostic('VERTEX_BLEND_UNSUPPORTED', [o.e.name ?? o.e.id], 'Finish meeting curved edges in separate fillet features, or leave one edge out of this corner.'));
            if (kind === 'chamfer' && planarCapCorner) {
              const po = chamferPlaneOf(x, usesOf.get(x.id)!, end.x, end.v);
              if (po) { computedPast[i] = { o: po.a, n: po.n }; continue; }
            }
            const ga = geom(across!);
            // At a shallow/near-tangent convex planar-cap corner (dot(nO, nA) > 0.9, e.g. G2 squircle
            // cylinder-to-plane 0.086 deg transitions, #5996), across's tangent plane is nearly parallel
            // to the chain tangent so an inward-curving arc's inner offset circle can never cross it.
            // Stop marchPast at the exact angle-bisector miter plane unit(nA - nO) instead.
            const otherOfO = facesOf(o.e).find(f => f !== shared[0]);
            const nO = otherOfO ? (normalOf(geom(otherOfO), end.x) ?? sheetNormal(faces.get(otherOfO)!, end.x)) : null;
            const nA = normalOf(ga, end.x) ?? sheetNormal(faces.get(across!)!, end.x);
            const bis = planarCapCorner && convex0 && nO && dot(nO, nA) > 0.9 ? sub(nA, nO) : null;
            if (bis && len(bis) > 1e-6) {
              computedPast[i] = { o: end.x, n: unit(bis) };
            } else {
              computedPast[i] = ga.kind === 'plane' ? { o: ga.o, n: ga.n } : { o: end.x, n: nA };
            }
            continue;
          }
          // (The end's other faces: not the sides, nor a side's smooth continuation past the end — the same normal there.)
          const nOf = (f: string) => normalOf(geom(f), end.x) ?? sheetNormal(faces.get(f)!, end.x);
          const sideNs = Array.from(sideFaces).filter(f => (atVertex.get(end.v) ?? []).some(x => facesOf(x).includes(f))).map(nOf);
          const others = Array.from(new Set((atVertex.get(end.v) ?? []).flatMap(facesOf).filter(x => !sideFaces.has(x)))).filter(f => !sideNs.some(n => dist(n, nOf(f)) < 1e-5));
          let worst = Infinity;
          for (const f of others) worst = Math.min(worst, -dot(nOf(f), end.out));
          if (worst === Infinity) { computedPast[i] = null; continue; }
          const clip = convex0 ? worst <= 1e-6 : worst >= -1e-6;
          const sphereOf = (h: Geo): { c: Point; r: number } | null => {
            if (h.kind !== 'revolution' || h.R.profile.kind !== 'arc') return null;
            if (Math.abs(h.R.profile.c[0]) > 1e-6 * scaleMM) return null;
            return { c: addScaled(h.R.c, unit(h.R.a), h.R.profile.c[1]), r: h.R.profile.r };
          };
          const curvedSurfaceOf = (gs: readonly Geo[]): [EndSurface, Point, Point, EndClip] | null => {
            if (!gs.length) return null;
            const epsBase = Math.min(0.05 * Math.max(dist(E[1].x, E[0].x), 1e-3 * scaleMM), 0.1 * maxSize);
            if (gs.every(h => h.kind === 'cylinder')) {
              const c0 = gs[0] as Extract<FaceGeometry, { kind: 'cylinder' }>, ax = unit(c0.a);
              if (!gs.every(h => eqCyl(c0, h as Extract<FaceGeometry, { kind: 'cylinder' }>))) return null;
              const kept = addScaled(end.x, end.out, Math.min(epsBase, 0.05 * c0.r)), dk = sub(kept, c0.c);
              return [{ kind: 'cylinder', c: c0.c, a: ax, r: c0.r, inside: dist(dk, scale(ax, dot(dk, ax))) < c0.r }, unit(reject3(sub(end.x, c0.c), ax)), kept, { kind: 'cylinder', c: c0.c, a: c0.a, r: c0.r, seams: seamsOf(c0) }];
            }
            const sp0 = sphereOf(gs[0]);
            if (sp0 && gs.every(h => { const s = sphereOf(h); return !!s && dist(s.c, sp0.c) < 1e3 * tol && Math.abs(s.r - sp0.r) < 1e3 * tol; })) {
              const kept = addScaled(end.x, end.out, Math.min(epsBase, 0.05 * sp0.r));
              return [{ kind: 'sphere', c: sp0.c, r: sp0.r, inside: dist(kept, sp0.c) < sp0.r }, dir3(end.x, sp0.c), kept, { kind: 'sphere', c: sp0.c, r: sp0.r }];
            }
            const coneOf = (h: Geo) => {
              if (h.kind !== 'revolution' || h.R.profile.kind !== 'line') return null;
              const { p: pA, q: pB } = h.R.profile, dr = pB[0] - pA[0], dh = pB[1] - pA[1];
              if (Math.abs(dr) <= 1e-9 * scaleMM || Math.abs(dh) <= 1e-9 * scaleMM) return null;
              const rs = dr / dh, sl = Math.abs(rs), ra = unit(h.R.a);
              return { c: addScaled(h.R.c, ra, pA[1] - pA[0] / rs), a: scale(ra, rs > 0 ? 1 : -1), slope: sl, cosHalf: 1 / Math.hypot(1, sl) };
            };
            const cn0 = coneOf(gs[0]);
            if (cn0 && gs.every(h => { const cn = coneOf(h); return !!cn && dist(cn.a, cn0.a) < 1e-7 && dist(cn.c, cn0.c) < 1e3 * tol && Math.abs(cn.slope - cn0.slope) < 1e-7; })) {
              const radEnd = reject3(sub(end.x, cn0.c), cn0.a), kept = addScaled(end.x, end.out, Math.min(epsBase, 0.05 * Math.max(1e-3, len(radEnd))));
              const dk = sub(kept, cn0.c), hk = dot(dk, cn0.a);
              return [{ kind: 'cone', c: cn0.c, a: cn0.a, r0: 0, slope: cn0.slope, cosHalf: cn0.cosHalf, inside: hk > 0 && dist(dk, scale(cn0.a, hk)) < cn0.slope * hk }, unit(subScaled(unit(radEnd), cn0.a, cn0.slope)), kept, { kind: 'cone', c: cn0.c, a: cn0.a, r0: 0, slope: cn0.slope }];
            }
            return null;
          };
          const addCurvedClip = ([surface, , kept, clipSpec]: [EndSurface, Point, Point, EndClip], dedup: boolean) => {
            if (dedup && surface.inside && clips.some(({ clip: pc }) => pc.kind === clipSpec.kind && (
              (pc.kind === 'cylinder' && clipSpec.kind === 'cylinder' && eqCyl(pc, clipSpec)) ||
              (pc.kind === 'sphere' && clipSpec.kind === 'sphere' && dist(pc.c, clipSpec.c) < 1e3 * tol && Math.abs(pc.r - clipSpec.r) < 1e3 * tol) ||
              (pc.kind === 'cone' && clipSpec.kind === 'cone' && dist(pc.a, clipSpec.a) < 1e-7 && dist(pc.c, clipSpec.c) < 1e3 * tol && Math.abs(pc.slope - clipSpec.slope) < 1e-7)
            ))) return;
            clips.push(surface.inside ? { clip: clipSpec, kept } : { clip: clipSpec, kept, end: { x: end.x, out: end.out, back: Math.min(0.45 * Math.max(chainChord, 1e-3 * scaleMM), 4 * maxSize) } });
          };
          const g0 = others.map(geom);
          if (clip) {
            if (g0.length > 0 && g0.every(h => h.kind === 'plane' && eqPlane(g0[0] as Extract<FaceGeometry, { kind: 'plane' }>, h))) {
              const pl = g0[0] as Extract<FaceGeometry, { kind: 'plane' }>;
              if (Math.abs(dot(pl.n, end.out)) > 1 - 1e-9) squareEnd = o.e.name ?? o.e.id;
              clips.push({ clip: { kind: 'plane', o: pl.o, n: pl.n } });
              clipped[i] = true;
              computedPast[i] = { o: pl.o, n: pl.n };
              continue;
            }
            const curved = curvedSurfaceOf(g0);
            if (curved) {
              if (curved[3].kind === 'cylinder') usedCylinder = true;
              addCurvedClip(curved, true);
              computedPast[i] = { o: end.x, n: curved[1], surface: curved[0] };
              continue;
            }
            if (g0.length > 1) {
              const planes = g0.filter((h): h is Extract<FaceGeometry, { kind: 'plane' }> => h.kind === 'plane');
              const curvedFaces = g0.filter(h => h.kind !== 'plane'), cc = curvedFaces.length ? curvedSurfaceOf(curvedFaces) : null;
              if (planes.length + (cc ? curvedFaces.length : 0) === g0.length && (planes.length > 0 || cc)) {
                const uniq: Extract<FaceGeometry, { kind: 'plane' }>[] = [];
                for (const pl of planes) if (!uniq.some(u => eqPlane(u, pl))) { uniq.push(pl); clips.push({ clip: { kind: 'plane', o: pl.o, n: pl.n } }); }
                if (cc) { if (cc[3].kind === 'cylinder') usedCylinder = true; addCurvedClip(cc, false); }
                clipped[i] = uniq.length > 0 && !cc;
                if (uniq.length > 0) {
                  uniq.sort((a, b) => Math.abs(dot(b.n, end.out)) - Math.abs(dot(a.n, end.out)));
                  computedPast[i] = { o: uniq[0].o, n: uniq[0].n };
                } else if (cc) computedPast[i] = { o: end.x, n: cc[1], surface: cc[0] };
                continue;
              }
            }
            refuse('CAPABILITY', `edge ${o.e.name}: its end meets ${others.length === 1 ? 'a curved face' : 'more than one face'}; ending a general ${kind} there is not supported yet`);
          }
          const g = others.length === 1 ? g0[0] : null;
          if (g?.kind === 'plane') { computedPast[i] = { o: g.o, n: g.n }; continue; }
          const curved = curvedSurfaceOf(g0);
          computedPast[i] = curved ? { o: end.x, n: curved[1], surface: curved[0] } : { o: end.x, n: nOf(others[0]) };
        }
        past = computedPast;
      }
    }
    // (A variable radius: the points on this chain's edges.)
    const radiiHere = options.radii?.filter(p => comp.some(e => onCurve(e.curve, p.at, 1e-6 * scaleMM)));
    if (options.radii && !radiiHere!.length) refuse('SELECTION', `edge ${comp[0].name}: no radius point lies on its chain; give the radius at a point of it`);
    const isAllStraightPlanar = (loop ?? open)!.every(
      item => isStraightCurve(item.e.curve) && usesOf.get(item.e.id)!.every(u => u.geometry.kind === 'plane'),
    );
    const noCliffs = options.overflow === 'none' || (!allowCliff && !!radiiHere && isAllStraightPlanar);
    // Fast-path: closed multi-patch convex loops meeting a single shared planar cap with a subtle
    // sub-rim crease along vertical seams would otherwise spend seconds refining to 4096 stations
    // in `generalRing` before failing `[APPROX_TOLERANCE_NOT_MET]`.
    if (
      loop && kind === 'fillet' && !radiiHere && !options.shape && clips.length === 0 && !rolls && loop.length >= 3
      && loop.some(l => (usesOf.get(l.e.id) ?? []).some(u => u.geometry.kind === 'other'))
    ) {
      const bridged = tryBuildCreasedSeamConvexRing(body, loop, usesOf, size, id, scaleMM);
      if (bridged) {
        rings.unshift(bridged);
        reports?.push(bridged.report);
        for (const e of comp) handled.add(e.id);
        continue;
      }
    }
    const ring = generalRing(body, (loop ?? open)!, usesOf, ends, size, id, scaleMM, {
      closed: !!loop, past, cornerOf, radii: radiiHere, clipped, shape: options.shape, endTangents, quarterSweepContact: quarterRim,
      ...(noCliffs ? { noCliffs: true } : {}),
      ...(kind === 'chamfer' ? { chamferProfile: options.chamfer ?? {} } : {}),
    });
    const clipDepth = kind === 'chamfer' ? 4 * Math.max(size, options.chamfer?.distance2 ?? size) : 4 * size;
    try {
      for (const c of clips) {
        // The end face's side away from the chain (the fillet lies on the chain's side) is cut from the tool.
        ring.brep = clipTool(ring.brep, c.clip, c.kept ?? ring.mid, 4 * scaleMM + 10, clipDepth, id, id, c.end);
        ring.contactFaces = contactFacesOf(ring.brep, id);
      }
    } catch (cause) { throw squareEnd ? squareRefusal(cause, squareEnd) : cause; }
    if (squareEnd) squareEnds.set(ring, squareEnd);
    rings.push(ring);
    reports?.push(ring.report);
    for (const e of comp) handled.add(e.id);
  }
  for (const e of chain.values()) {
    if (skip.has(e.id) || handled.has(e.id)) continue;
    const uses = usesOf.get(e.id) ?? [];
    if (uses.length !== 2) refuse('SELECTION', `edge ${e.name} does not join exactly two faces`);
    // A finish of a straight edge between two planes must fit on both faces: its setback from the edge (the
    // chamfer distance, or r / tan(half the corner angle)) at most each face's true reach across it — convex or
    // concave (a concave one adds material, so every boundary of the face bounds it). Where the binding limit is a
    // smooth edge onto another surface (a round already made), a fillet is the rolling ball's (R10.4a, D97); a
    // chamfer has none, and is refused.
    if (kind === 'chamfer' && isStraightCurve(e.curve) && uses.every(u => u.geometry.kind === 'plane')) {
      const [E0, E1] = ends(e), sides = intoFaces(e, uses, E0.x, E0.out), convex = convexAt(sides);
      const backs = chamferLegs(uses[0].face.name, uses[1].face.name, Math.acos(clamp(dot(sides[0].w, sides[1].w), -1, 1)), size, options.chamfer, e.name ?? e.id);
      const lim = { smooth: Infinity }, walls = uses.map((u, k) => planeReach(body, u.face.id, e, E0.x, E1.x, sides[k].w, scaleMM, convex, lim));
      const over = walls.findIndex((w, k) => backs[k] > w + 1e3 * tol);
      if (over >= 0) {
        let resolved = false;
        if (allowOverflow) {
          const u = sides[0].w, perp = subScaled(sides[1].w, u, dot(sides[1].w, u));
          if (len(perp) > 1e-12) {
            const v = unit(perp), to2 = (p: Point): XY => [dot(p, u), dot(p, v)];
            const projD = (k: number) => {
              const info = findDownstreamPlanarFace(body, e, uses[k].face, sides[k].w, walls[k], geom, scaleMM);
              if (!info) return null;
              const n2 = to2(info.normal), w2 = to2(info.wDownstream), nl = len2(n2), wl = len2(w2);
              return nl > 1e-6 && wl > 1e-6 ? { n: [n2[0] / nl, n2[1] / nl] as XY, w: [w2[0] / wl, w2[1] / wl] as XY, reach: info.reachDownstream, concave: info.concave } : null;
            };
            const res = solveChamferOverflowSection([0, 0], to2(sides[0].w), to2(sides[0].n), to2(sides[1].w), to2(sides[1].n), walls[0], walls[1], backs[0], backs[1], convex, projD(0), projD(1), 1e3 * tol);
            if (res) { cliffPlans.set(e.id, { result: res, u, v, narrowFaceId: uses[res.narrowIndex].face.id }); resolved = true; }
          }
        }
        if (!resolved) refuseFillet('RADIUS_EXCEEDS_FACE', `edge ${e.name}: chamfer ${+backs[over].toFixed(6)} mm is too large for walls of ${+walls[0].toFixed(6)} and ${+walls[1].toFixed(6)} mm`, radiusExceedsFaceDiagnostic(e.name ?? e.id, backs[over], walls[over]));
      }
    }
    // How far the tool may run past each end: past the end of the body, else not at all. Where another
    // finished edge leaves the same vertex (a corner of a rounded box top), both tools run past it: with
    // one size, removing (or adding) both is exactly the mitre between the two finishes.
    const [E0, E1] = ends(e), sharedCorner = [false, false], miterClip = [false, false], blocked = [false, false], endPlanes: (EndClip | null)[] = [null, null], ends1 = [0, 0], endKind: ('ends' | 'wall' | null)[] = [null, null];
    // eslint-disable-next-line no-loop-func -- run at once: an end squared at a cylinder is noted in usedCylinder
    const reach = [E0, E1].map((end, i) => {
      if (continues(e, end).some(o => chain.has(o.id))) return 0;
      const meeting = (atVertex.get(end.v) ?? []).filter(o => o.id !== e.id && chain.has(o.id) && facesOf(o).some(f => facesOf(e).includes(f)));
      if (meeting.length) {
        const edgeDir = isStraightCurve(e.curve) ? (len(sub(E1.x, E0.x)) > 0 ? unit(sub(E1.x, E0.x)) : end.out) : (i === 0 ? end.out : neg(end.out));
        const sides = intoFaces(e, uses, end.x, edgeDir);
        for (const o of meeting) {
          const shared = uses.findIndex(u => facesOf(o).includes(u.face.id)), oe = ends(o).find(x => x.v === end.v)!;
          if (dot(oe.out, sides[shared].w) < 1e-9) {
            const oUses = usesOf.get(o.id) ?? [];
            const canMiter = kind === 'chamfer' && meeting.length === 1 && uses[shared].geometry.kind === 'plane'
              && ((okChamferPair(uses) && okChamferPair(oUses))
                || (isPlanarCapChamferPair(e, uses, uses[shared].face.id, end.x) && isPlanarCapChamferPair(o, oUses, uses[shared].face.id, end.x)));
            const pe = canMiter ? chamferPlaneOf(e, uses, end.x, end.v) : null;
            const po = pe ? chamferPlaneOf(o, oUses, end.x, end.v) : null;
            const nM = po && pe!.convex === po.convex ? sub(scale(pe!.n, po.fv), scale(po.n, pe!.fv)) : null;
            if (nM && len(nM) > 1e-12) {
              const uM = unit(nM);
              endPlanes[i] = { kind: 'plane', o: end.x, n: uM }; ends1[i] = 1 / Math.max(Math.abs(dot(uM, end.out)), 0.25); miterClip[i] = true;
              return ends1[i];
            }
            refuse('CAPABILITY', `[VERTEX_BLEND_UNSUPPORTED] edges ${e.name} and ${o.name} meet at an inside corner of their face; finishing both there is not supported yet`, vertexBlendDiagnostic(e.name ?? o.name));
          }
        }
        sharedCorner[i] = true;
        // Scale the miter overrun to the actual corner turn angle theta (#5996):
        // - At a 90 deg corner tan(theta/2) = 1 (unchanged).
        // - At a near-tangent planar-cap joint (< 1.14 deg, e.g. G2 squircle straight-to-arc 0.086 deg),
        //   clip both analytic cylinder/torus tools at the exact angle-bisector plane unit(end.out - oe.out)
        //   to eliminate grazing torus-cylinder sliver intersections (radial mismatch is O(theta^2*r/R) < 1e-7 mm).
        // - At transverse shallow convex corners (e.g. 8.6 deg), scale the overrun to 2.5 * tan(theta/2).
        let maxTanHalf = 0;
        for (const o of meeting) {
          const oe = ends(o).find(x => x.v === end.v)!;
          const cosTurn = clamp(-dot(end.out, oe.out), -1, 1);
          const tanHalf = Math.sqrt(Math.max(0, 1 - cosTurn) / Math.max(1e-12, 1 + cosTurn));
          if (tanHalf > maxTanHalf) maxTanHalf = tanHalf;
        }
        if (kind === 'fillet' && meeting.length === 1 && maxTanHalf < 0.01 && convexAt(sides)) {
          const o = meeting[0], oUses = usesOf.get(o.id) ?? [];
          const shared = uses.findIndex(u => facesOf(o).includes(u.face.id));
          if (shared >= 0 && uses[shared].geometry.kind === 'plane' && okChamferPair(uses) && okChamferPair(oUses)) {
            const oe = ends(o).find(x => x.v === end.v)!;
            const bis = sub(end.out, oe.out);
            if (len(bis) > 1e-6) {
              endPlanes[i] = { kind: 'plane', o: end.x, n: unit(bis) };
              ends1[i] = 0.15;
              miterClip[i] = true;
              return ends1[i];
            }
          }
        }
        return Math.min(1, Math.max(0.15, 2.5 * maxTanHalf));
      }
      // (Not the edge's faces, nor their smooth continuations past the end — the same normal there, D90.)
      const own = uses.map(u => outwardNormal(u.geometry, end.x) ?? normalOf(u.geometry, end.x));
      const others = new Set((atVertex.get(end.v) ?? []).flatMap(facesOf).filter(f => !facesOf(e).includes(f)).filter(f => { const n = outwardNormal(geom(f), end.x); return !n || !own.some(m => m && dist(m, n) < 1e-9); }));
      if (!others.size) {
        if (kind === 'fillet' && isStraightCurve(e.curve) && uses.every(u => u.geometry.kind === 'plane')
          && convexAt(intoFaces(e, uses, E0.x, E0.out)) && curvedEndTurnsAcrossVertex(e, end, geom, facesOf, atVertex, ends, continues)) return 1;
        return 0;
      }
      let worst = Infinity;
      for (const f of others) { const n = outwardNormal(geom(f), end.x); if (!n) return 0; worst = Math.min(worst, -dot(n, end.out)); }
      // (One plane across the edge there — faces running along it aside — oblique to it: where the tool must stop at
      // it, it runs past and is cut by it, D90.)
      const across = [...others].filter(f => { const n = outwardNormal(geom(f), end.x)!; return Math.abs(dot(n, end.out)) > 1e-9; });
      const planes = across.map(geom), first0 = planes[0];
      const only = first0?.kind === 'plane' && planes.every(g => g.kind === 'plane' && eqPlane(first0, g)) ? first0 : null;
      if (only?.kind === 'plane' && Math.abs(dot(only.n, end.out)) < 1 - 1e-9) {
        const w = -dot(only.n, end.out);
        endPlanes[i] = { kind: 'plane', o: only.o, n: only.n }; ends1[i] = 1 / Math.max(Math.abs(w), 0.25); endKind[i] = w > 1e-6 ? 'ends' : w < -1e-6 ? 'wall' : null;
      }
      if (first0?.kind === 'cylinder' && planes.every(g => g.kind === 'cylinder' && eqCyl(first0, g))) {
        const c0 = first0, w = -dot(outwardNormal(c0, end.x)!, end.out), run = 1 / Math.max(Math.abs(w), 0.25), seams = seamsOf(c0), a = unit(c0.a);
      const angleOf = (q: Point) => reject3(sub(q, c0.c), a), tangent = sub(E1.x, E0.x), sd = intoFaces(e, uses, end.x, len(tangent) > 0 ? unit(tangent) : end.out);
        const reachLat = size / Math.max(Math.tan(Math.acos(clamp(dot(sd[0].w, sd[1].w), -1, 1)) / 2), 1e-3) + size;
        const ref = unit(angleOf(end.x)), side = cross(a, ref), ang = (q: Point) => { const v = angleOf(q); return Math.atan2(dot(v, side), dot(v, ref)); };
        const span = [0, ...sd.flatMap(x => [x.w, x.n, neg(x.n)].map(d => ang(addScaled(end.x, d, reachLat))))], padA = 0.1 * size / c0.r;
        if (!options.squareAtCylinders && seams.every(q => { const t = ang(add(c0.c, q)); return t < Math.min(...span) - padA || t > Math.max(...span) + padA; })) {
          usedCylinder = true; endPlanes[i] = { kind: 'cylinder', c: c0.c, a: c0.a, r: c0.r, seams }; ends1[i] = run; endKind[i] = w > 1e-6 ? 'ends' : w < -1e-6 ? 'wall' : null;
        }
      }
      if (worst > 1e-6) return 1 / Math.max(worst, 0.25); // the body ends there
      if (worst < -1e-6) blocked[i] = true; // a wall faces back along the edge
      return 0;
    });
    // A concave finish adds material: past an end where the body stops it would add it to the air, so
    // it stops there; where the edge runs into a wall it runs on into the wall.
    const convex = convexAt(intoFaces(e, uses, E0.x, E0.out));
    // Stopped at an oblique end face — a concave finish where the body ends, a convex one at a wall — a square stop
    // would leave a wedge (added beyond the end, or left unrounded): it runs past and is cut by that face's plane.
    // (Straight tools: their sections are the same along the edge, so a cut at the plane is the fillet's own end there.)
    const curve = e.curve, straight = isStraightCurve(curve), pair = pairOf(e, uses, straight, kind, tol);
    const clipAt = [0, 1].map(i => miterClip[i] ? endPlanes[i] : (pair === 'planes' || pair === 'translational') && !sharedCorner[i] && !continues(e, i === 0 ? E0 : E1).some(o => chain.has(o.id)) && endPlanes[i] && endKind[i] === (convex ? 'wall' : 'ends') ? endPlanes[i] : null);
    const run = (convex ? reach : reach.map((_, i) => sharedCorner[i] || blocked[i] || miterClip[i] ? 1 : 0)).map((x, i) => clipAt[i] ? ends1[i] : x);
    const trim = trims.get(e.id), runs = trim ? run.map((r, i) => trim[i] ? 0 : r) : run;
    const cliffPlan = cliffPlans.get(e.id);
    const ec = pair === 'coaxial' && kind === 'chamfer' ? circleOf(curve) : null;
    const coneUse = ec ? uses.find(u => u.geometry.kind === 'revolution') : undefined;
    const otherRim = ec && coneUse ? [...chain.values()].find(o => {
      const oc = o.id !== e.id ? circleOf(o.curve) : null;
      return !!oc && dist(oc.c, ec.c) > 1e3 * tol && (usesOf.get(o.id) ?? []).some(u => u.geometry.kind === 'revolution' && u.face.id === coneUse.face.id);
    }) : undefined;
    let otherConeLeg = 0;
    if (otherRim) {
      const oUses = usesOf.get(otherRim.id) ?? [], oCone = oUses.findIndex(u => u.geometry.kind === 'revolution');
      if (oCone >= 0) {
        const [oE0] = ends(otherRim), oSd = intoFaces(otherRim, oUses, oE0.x, oE0.out);
        otherConeLeg = chamferLegs(oUses[0].face.name, oUses[1].face.name, Math.acos(clamp(dot(oSd[0].w, oSd[1].w), -1, 1)), size, options.chamfer, otherRim.name ?? otherRim.id)[oCone];
      }
    }
    const tangentBothEndsInChain = continues(e, E0).some(o => chain.has(o.id)) && continues(e, E1).some(o => chain.has(o.id));
    const buildTool = (rVec: number[]) => pair === 'planes' ? straightTool(e, uses, E0.x, E1.x, rVec, size, kind, id, trim, options.chamfer, cliffPlan)
      : pair === 'translational' ? translationalTool(body, e, uses, E0.x, E1.x, rVec, size, kind, id, scaleMM, options.chamfer)
      : pair === 'plane-cylinder' ? arcTool(body, e, uses, E0.x, closedCircle.has(e.id) ? E0.x : E1.x, run, size, kind, id, tol, scaleMM, options.chamfer, allowCliff, geom, tangentBothEndsInChain)
      : coaxialTool(body, e, uses, E0.x, closedCircle.has(e.id) ? E0.x : E1.x, run, size, kind, id, tol, scaleMM, closedCircle.has(e.id), options.chamfer, otherConeLeg);
    let tool = buildTool(runs);
    if (!convex && (pair === 'planes' || pair === 'translational')) {
      const clamped = runs.slice(), backL = Math.min(0.45 * dist(E1.x, E0.x), 4 * size);
      let needRebuild = false;
      for (const i of [0, 1] as const) {
        const pl = endPlanes[i], end = i === 0 ? E0 : E1;
        if (pl?.kind === 'cylinder' && !clipAt[i] && !(trim && trim[i]) && blocked[i] && clamped[i] > 0 && exteriorCylinderProtrusionIssue(tool.brep, pl, { x: end.x, out: end.out, back: backL })) { clamped[i] = 0; needRebuild = true; }
      }
      if (needRebuild) tool = buildTool(clamped);
    }
    for (const [i, pl] of clipAt.entries()) if (pl && !(trim && trim[i])) {
      const end = i === 0 ? E0 : E1, kept = addScaled(end.x, end.out, 1e-3 * dist(E1.x, E0.x));
      tool.brep = clipTool(tool.brep, pl.kind === 'plane' ? { kind: 'plane', o: end.x, n: pl.n } : pl, kept, 4 * scaleMM + 10, Math.max(1, ends1[i]) * 4 * size, id, `${id}_t`, { x: end.x, out: end.out, back: Math.min(0.45 * dist(E1.x, E0.x), 4 * size) });
    }
    (tool.convex ? convexTools : concaveTools).push(tool.brep);
    if (kind === 'fillet' && pair === 'plane-cylinder' && tool.convex && closedCircle.has(e.id) && chain.size === 2
      && !options.radii && !options.shape && !options.phased && straightSweepRimFilletCandidate(body)) {
      straightSweepRimTool = tool.brep;
    }
    if (kind === 'fillet' && pair === 'coaxial' && tool.convex && closedCircle.has(e.id) && chain.size === 2
      && (body.source.family === 'sweep-curve' || (body.source.family === 'analytic-boolean' && body.coedges.some(use => use.pcurve)))
      && !options.radii && !options.shape && !options.phased) {
      const pairs = [...chain.values()].flatMap(edge => {
        const owners = usesOf.get(edge.id) ?? [];
        const cylinder = owners.find(use => use.geometry.kind === 'cylinder' && use.geometry.out === 1);
        const cone = owners.find(use => use.geometry.kind === 'revolution' && use.geometry.R.profile.kind === 'line');
        return cylinder && cone ? [{ cylinder: cylinder.face, cone: cone.face }] : [];
      });
      if (pairs.length === 2 && pairs[0].cylinder.id !== pairs[1].cylinder.id) {
        circularStock = { cylinders: pairs.map(pair => pair.cylinder), cones: pairs.map(pair => pair.cone) };
      }
    }
  }
  // Tools apart from the others (touching at most along lines: a corner blend's trimmed tools) are applied
  // together, as one B-rep of several bodies; those sharing a face or volume with another (a tangent
  // chain's pieces, mitred tools) one by one, else joined by Booleans; the corner tools (apart from each
  // other) after them.
  let out = body;
  const apply = (tools: Brep[], op: 'difference' | 'union') => {
    if (!tools.length) return;
    const { groups, batches } = touchingGroups(tools), was = out;
    if (batches.length === 1) { out = booleanAnalytic(out, combine(batches[0], id), op, { id }); return; }
    // Disjoint batches (greedy coloring, analytic-only tools first) cut boolean steps while preserving exactness;
    // where that fails (a step meets the last along an edge, a drafted wall), joined first as before.
    try {
      for (const b of batches) out = booleanAnalytic(out, combine(b, id), op, { id });
      out = renumbered(out, id);
    } catch (cause) {
      if (!(cause instanceof BrepError)) throw cause;
      out = booleanAnalytic(was, combine(groups.map(g => g.length === 1 ? g[0] : g.reduce((acc, t) => booleanAnalytic(acc, t, 'union', { id: `${id}_tools` }))), id), op, { id });
    }
  };
  // The rolling-ball tools first: batch disjoint same-convexity rings via touchingGroups + combine so multi-junction
  // bodies (e.g. torus+spoke(s)) run one booleanAnalytic per disjoint batch instead of O(K^2) sequential booleans (#5923),
  // falling back cleanly to sequential per-ring application on any BrepError or special-strategy single ring.
  if (halfRing?.rims.length === 2 && !separateHalfRingFilletTools(halfRing, rings))
    refuseFillet('CONTACT_LEAVES_FACE', 'The two half-ring rim fillets must stay on separate ends of the ring.');
  const applyRingSequential = (ring: typeof rings[number]) => {
    const was = out.bodies.length, square = squareEnds.get(ring);
    try {
      const operation = ring.convex ? 'difference' : 'union';
      const contact = { id, contactFaces: ring.contactFaces, contactWith: ring.sides };
      if (quarterRim && ring.convex && rings.length === 1 && out === body) {
        const trace = booleanAnalyticTraced(body, ring.brep, operation, contact);
        out = bindQuarterSweepFilletContacts(body, ring.brep, quarterRim.capId, trace);
      } else if (fittedHelixRim && ring.convex && rings.length === 1 && out === body && ring.brep.source.family === 'rolling-ball-tool') {
        const trace = booleanAnalyticTraced(body, ring.brep, operation, contact);
        out = bindFittedHelixFilletContacts(trace, ring.brep, fittedHelixRim);
      } else out = booleanAnalytic(out, ring.brep, operation, contact);
    }
    catch (cause) { throw square ? squareRefusal(cause, square) : cause; }
    if (out.bodies.length > was) refuseFillet('CONTACT_LEAVES_FACE', `edge ${ring.report.edges[0]}: a fillet of ${size} mm runs off its faces near its end and cuts a piece free; rolling over the next face arrives with R10.4`, makeDiagnostic('CONTACT_LEAVES_FACE', ring.report.edges.slice(), 'At this radius the round would roll onto the next face. Use a smaller radius, or round that edge first.', size, undefined, 'mm'));
  };
  const canBatchRings = rings.length >= 2 && !halfRing && !quarterRim && !fittedHelixRim && rings.every(r => !r.convex && !squareEnds.has(r));
  if (canBatchRings) {
    const bySign: [typeof rings, typeof rings] = [rings.filter(r => r.convex), rings.filter(r => !r.convex)];
    for (const signGroup of bySign) {
      if (!signGroup.length) continue;
      if (signGroup.length === 1) { applyRingSequential(signGroup[0]); continue; }
      const { batches } = touchingGroups(signGroup.map(r => r.brep));
      const brepToRing = new Map(signGroup.map(r => [r.brep, r]));
      const operation = signGroup[0].convex ? 'difference' : 'union';
      for (const batchBreps of batches) {
        const batchRings = batchBreps.map(b => brepToRing.get(b)!);
        if (batchRings.length === 1) { applyRingSequential(batchRings[0]); continue; }
        const was = out.bodies.length, savedOut = out;
        try {
          const combined = combine(batchBreps, id);
          const contactFaces = batchRings.flatMap((r, k) => r.contactFaces.map(fid => `${id}_${k}_${fid}`));
          const contactWith = [...new Set(batchRings.flatMap(r => r.sides))];
          out = booleanAnalytic(out, combined, operation, { id, contactFaces, contactWith });
          if (out.bodies.length > was) {
            out = savedOut;
            for (const r of batchRings) applyRingSequential(r);
          }
        } catch (cause) {
          if (!(cause instanceof BrepError)) throw cause;
          out = savedOut;
          for (const r of batchRings) applyRingSequential(r);
        }
      }
    }
  } else {
    for (const ring of rings) applyRingSequential(ring);
  }
  const singleConvexTool = convexTools.length === 1 && !rings.length && !cornerTools.length && !concaveTools.length && !concaveCorners.length
    ? convexTools[0] : undefined;
  if (singleConvexTool && (circularStock || singleConvexTool === straightSweepRimTool)) {
    const trace = booleanAnalyticTraced(body, singleConvexTool, 'difference', { id });
    if (circularStock) {
      const brep = retainTracedCircularJoinBindings(body, trace);
      const blends = singleConvexTool.faces.filter(face => face.name === `${id}.face`);
      out = retainCircularFilletContacts({ ...trace, brep }, [...chain.values()], circularStock, blends);
    } else {
      const rimNames = Array.from(chain.values(), edge => edge.name ?? edge.id);
      out = bindStraightSweepRimFilletBindings(body, singleConvexTool, trace.brep, tol, trace, rimNames, size) ?? trace.brep;
    }
  } else {
    apply(convexTools, 'difference');
  }
  apply(cornerTools, 'difference');
  apply(concaveTools, 'union');
  apply(concaveCorners, 'union');
  if (allowOverflow && cliffPlans.size > 0) {
    const report = checkBrepStrict(out);
    if (!report.valid || out.bodies.length !== body.bodies.length) {
      refuseFillet(
        'RADIUS_EXCEEDS_FACE',
        `edge ${names[0]}: overflow ${kind} of ${+size.toFixed(6)} mm cannot consume the narrow face cleanly without breaking solid validity`,
        radiusExceedsFaceDiagnostic(names, size, 0, 'Overflow cannot consume the adjacent narrow face without splitting or invalidating the solid. Use a smaller size.'),
      );
    }
  }
  if (halfRing?.rims.length === 2) {
    const report = checkBrepStrict(out);
    if (!report.valid || report.topology.length !== 1 || report.topology[0].genus !== 0)
      refuseFillet('CONTACT_LEAVES_FACE', 'The two half-ring rim fillets must leave one closed solid.');
  }
  if (halfRing && rings.length === halfRing.rims.length && rings.every(ring => ring.convex) && !convexTools.length && !cornerTools.length
    && !concaveTools.length && !concaveCorners.length) return retainHalfRingFilletCharts(out, halfRing);
  const result = retainSweepCircularJoinBindings(body, out);
  if (kind === 'fillet' && !options.phased && !options.radii && (!options.shape || options.shape.kind === 'circular')
    && names.length === 12 && chain.size === 12 && trims.size === 12
    && convexTools.length === 12 && cornerTools.length === 8 && !concaveCorners.length && !concaveTools.length && !rings.length)
    recordSphericalBoxArea(body, result, size);
  return result;
  } finally { if (usedCylinder) used.cylinder = true; }
}

