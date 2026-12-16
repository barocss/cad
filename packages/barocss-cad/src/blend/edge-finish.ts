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
import { BrepError, buildBrep, checkBrep, lineCurve, type Brep, type BrepFace } from '../brep/brep-core.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import { reportStageProgress, throwIfCancelled } from '../core/cancel.js';
import { planeDescriptorFromBilinear } from '../brep/analytic-descriptor.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { booleanAnalytic, booleanAnalyticTraced, faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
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
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { Point, Surface, XY } from '../types.js';
import type { ProfileSegmentInput } from '../brep/profile-loop-core.js';

import {
  chamferLegs, concaveSupportTurnAwayIndex, convexAt, cornerProfile, faceReach, findCompetingFilletOnPlane, finishSize, fitsFaces, geoOf, intoFaces, isStraightCurve, normalOf, onCurve, outwardNormal, Overflow, planeReach, squareRefusal, trueReach,
  type ChamferProfile, type Chart, type EdgeFinishKind, type Geo, type PlaneFilletCandidate, type Use,
} from './edge-finish-reach.js';
import { resolvePerEdgeRadii, tryBuildLocalSetbackSolid } from './setback-corner.js';

export { halfRingFilletReferenceRims } from '../brep/exact-ring-intersect.js';
export { faceReach, type ChamferProfile, type EdgeFinishKind };

/** Fillet cross-section continuity mode (#3865): `'tangent'`/`'g1'` (circular rolling-ball) or `'curvature'`/`'g2'` (G2 curvature-continuous). */
export type FilletContinuity = 'tangent' | 'g1' | 'curvature' | 'g2';
/** 3+ edge corner treatment (#3865): `'ball'` (rolling-ball spherical corner) or `'g2'` (setback G2 smooth patch). */
export type FilletCornerMode = 'ball' | 'g2';

const TAU = 2 * Math.PI;
const TANGENT_SAMPLE_FRACTIONS = [0.5, 0.25, 0.75] as const;

function bodyScaleMM(body: Brep): number {
  let scaleMM = 1;
  for (const v of body.vertices) for (const x of v.point) scaleMM = Math.max(scaleMM, Math.abs(x));
  return scaleMM;
}

/**
 * Refuse with `TANGENT_FACES` when the two faces meeting at `e` are tangent along it (180° dihedral angle),
 * such as revolve seam edges between half-faces or fillet tangent boundaries. Samples interior stations
 * (`0.5`, `0.25`, `0.75`) so endpoint poles never degenerate and single-point grazing intersections are skipped.
 */
function refuseIfTangentEdge(e: Edge, uses: readonly Use[]): void {
  if (uses.length !== 2 || uses.some(u => u.face.surface.kind === 'facets')) return;
  const [t0, t1] = curveDomain(e.curve), dt = t1 - t0;
  if (!(Number.isFinite(t0) && Number.isFinite(t1) && dt > 0)) return;
  const h = 1e-6 * dt;
  for (const frac of TANGENT_SAMPLE_FRACTIONS) {
    const t = t0 + frac * dt, x = evaluateCurve(e.curve, t);
    const d = sub(evaluateCurve(e.curve, t + h), evaluateCurve(e.curve, t - h));
    if (len(d) <= 1e-12) return;
    const tangent = unit(d);
    const sides: { n: Point; w: Point }[] = [];
    for (const u of uses) {
      const n = normalOf(u.geometry, x) ?? sheetNormal(u.face, x);
      if (!Number.isFinite(n[0]) || !Number.isFinite(n[1]) || !Number.isFinite(n[2]) || len(n) <= 1e-12) return;
      const dir = u.sense === 'forward' ? tangent : scale(tangent, -1);
      const c = cross(n, dir);
      if (len(c) <= 1e-12) return;
      sides.push({ n: unit(n), w: unit(c) });
    }
    if (!(dot(sides[0].w, sides[1].w) < -1 + 1e-9 && dot(sides[0].n, sides[1].n) > 1 - 1e-6)) return;
  }
  refuseFillet('TANGENT_FACES', `edge ${e.name ?? e.id}: its faces meet tangentially; there is no corner to finish`, { diagnosticCode: 'TANGENT_FACES', entityIds: [e.name ?? e.id] });
}

/**
 * Guard named edges on `body` against tangent/smooth pairs (180° dihedral angle) before wedge or Boolean
 * construction runs, matching `fillet`'s typed `TANGENT_FACES` refusal.
 */
export function guardTangentEdges(body: Brep, names: readonly string[]): void {
  const byName = new Map(body.edges.map(e => [e.name, e]));
  const selected: Edge[] = [], selectedIds = new Set<string>();
  for (const name of names) {
    const e = byName.get(name);
    if (!e) return;
    selected.push(e);
    selectedIds.add(e.id);
  }
  const scaleMM = bodyScaleMM(body);
  const faces = new Map(body.faces.map(f => [f.id, f])), loopFace = new Map(body.loops.map(l => [l.id, l.face]));
  const geomCache = new Map<string, Geo>();
  const geom = (fid: string) => { let g = geomCache.get(fid); if (!g) { g = geoOf(faces.get(fid)!, scaleMM); geomCache.set(fid, g); } return g; };
  const usesOf = new Map<string, Use[]>();
  for (const c of body.coedges) {
    if (!selectedIds.has(c.edge)) continue;
    const f = faces.get(loopFace.get(c.loop)!)!;
    let list = usesOf.get(c.edge);
    if (!list) { list = []; usesOf.set(c.edge, list); }
    list.push({ face: f, geometry: geom(f.id), sense: c.sense });
  }
  for (const e of selected) refuseIfTangentEdge(e, usesOf.get(e.id) ?? []);
}
const refuse = (code: 'SELECTION' | 'CAPABILITY' | 'PARAMETER', detail: string, diagnostic?: KernelDiagnostic): never => {
  throw new BrepError(code === 'PARAMETER' ? 'INPUT' : 'GEOMETRY', `${code}: ${detail}`, undefined, undefined, diagnostic);
};
function contactLeavesFaceDiagnostic(edgeName: string | undefined, size: number): KernelDiagnostic {
  return edgeName
    ? { diagnosticCode: 'CONTACT_LEAVES_FACE', entityIds: [edgeName], measured: size, unit: 'mm', recoveryHint: 'At this radius the round would roll onto the next face. Use a smaller radius, or round that edge first.' }
    : { diagnosticCode: 'CONTACT_LEAVES_FACE', measured: size, unit: 'mm', recoveryHint: 'At this radius the round would roll onto the next face. Use a smaller radius, or round that edge first.' };
}
function radiusExceedsFaceDiagnostic(entityIds: string | readonly string[], measured: number, limit: number, recoveryHint?: string): KernelDiagnostic {
  const ids = typeof entityIds === 'string' ? [entityIds] : entityIds;
  const hint = recoveryHint ?? 'It must fit on both faces meeting at the edge, all along it (where a face narrows, there). Use a smaller size.';
  return Number.isFinite(limit) && limit > 0
    ? { diagnosticCode: 'RADIUS_EXCEEDS_FACE', entityIds: ids, measured, limit: +limit.toFixed(6), unit: 'mm', recoveryHint: hint }
    : { diagnosticCode: 'RADIUS_EXCEEDS_FACE', entityIds: ids, measured, unit: 'mm', recoveryHint: hint };
}
function vertexBlendDiagnostic(edgeName: string | undefined): KernelDiagnostic {
  return edgeName
    ? { diagnosticCode: 'VERTEX_BLEND_UNSUPPORTED', entityIds: [edgeName], recoveryHint: 'Up to three rounded edges can meet at a corner. Leave one edge out and round it in a second fillet.' }
    : { diagnosticCode: 'VERTEX_BLEND_UNSUPPORTED', recoveryHint: 'Up to three rounded edges can meet at a corner. Leave one edge out and round it in a second fillet.' };
}
/**
 * Fillets (radius) or chamfers (distance) the named edges of `body` and the edges continuing them
 * tangentially. Tool faces are named `${id}.face` (the fillet or chamfer surface).
 */
export function finishBrepEdges(body: Brep, names: readonly string[], size: number, kind: EdgeFinishKind, id: string, options: FinishOptions = {}): Brep {
  // (Where a closed-form tool cut at a cylinder its end runs across — R10.3c — leaves the analytic Boolean a result it
  // cannot close, the finish is made again with those ends stopped at their vertices, as before R10.3c, D94.)
  // (An edge whose closed form would run past a smooth edge onto another surface is the rolling ball's, R10.4a, D95.)
  if (options.continuity !== undefined) {
    if (kind !== 'fillet') refuse('PARAMETER', 'continuity applies only to fillets.');
    if (options.continuity !== 'tangent' && options.continuity !== 'g1' && options.continuity !== 'curvature' && options.continuity !== 'g2') {
      refuse('PARAMETER', `continuity must be "tangent", "g1", "curvature", or "g2" (got ${String(options.continuity)}).`);
    }
    if (options.continuity === 'curvature' || options.continuity === 'g2') {
      if (options.shape && options.shape.kind !== 'g2') {
        refuse('PARAMETER', 'continuity "curvature"/"g2" cannot be combined with a non-G2 section shape.');
      }
      options = {
        ...options,
        shape: options.shape?.kind === 'g2' ? options.shape : { kind: 'g2', tension: 0.5 },
        strictG2Planar: true,
      };
    }
  }
  if (options.corner !== undefined) {
    if (kind !== 'fillet') refuse('PARAMETER', 'corner mode applies only to fillets.');
    if (options.corner !== 'ball' && options.corner !== 'g2') {
      refuse('PARAMETER', `corner must be "ball" or "g2" (got ${String(options.corner)}).`);
    }
  }
  if (options.setback !== undefined) {
    if (kind !== 'fillet') refuse('PARAMETER', 'setback applies only to fillets.');
    if (typeof options.setback !== 'number' || !Number.isFinite(options.setback) || !(options.setback > 0)) {
      refuse('PARAMETER', 'setback must be a finite positive distance in mm.');
    }
  }
  if (Array.isArray(options.edgeRadii)) {
    const arr = options.edgeRadii as readonly number[];
    if (kind !== 'fillet' || options.radii) {
      refuseFillet('EDGE_RADII_INVALID', 'edgeRadii applies only to constant/miter fillets without a radii station schedule.', {
        diagnosticCode: 'EDGE_RADII_INVALID',
      });
    }
    if (arr.length !== names.length) {
      refuseFillet('EDGE_RADII_LENGTH_MISMATCH', `edgeRadii length (${arr.length}) must match edges length (${names.length}).`, {
        diagnosticCode: 'EDGE_RADII_LENGTH_MISMATCH',
        measured: arr.length,
        limit: names.length,
        unit: 'count',
      });
    }
    const mapped: Record<string, number> = {};
    let maxR = 0;
    for (let i = 0; i < arr.length; i++) {
      const r = arr[i];
      if (typeof r !== 'number' || !Number.isFinite(r) || !(r > 0)) {
        refuseFillet('EDGE_RADII_INVALID', `edgeRadii[${i}] for edge ${names[i]} must be a finite positive number.`, {
          diagnosticCode: 'EDGE_RADII_INVALID',
          entityIds: [names[i]],
          ...(typeof r === 'number' && Number.isFinite(r) ? { measured: r, unit: 'mm' as const } : {}),
        });
      }
      if (Object.prototype.hasOwnProperty.call(mapped, names[i]) && Math.abs(mapped[names[i]] - r) > 1e-12) {
        refuseFillet('EDGE_RADII_INVALID', `duplicate edge ${names[i]} has conflicting radii in edgeRadii.`, {
          diagnosticCode: 'EDGE_RADII_INVALID',
          entityIds: [names[i]],
        });
      }
      mapped[names[i]] = r;
      if (r > maxR) maxR = r;
    }
    size = maxR;
    options = { ...options, edgeRadii: mapped };
  }
  if (options.cornerBoundDeg !== undefined && !(Number.isFinite(options.cornerBoundDeg) && options.cornerBoundDeg >= 0 && options.cornerBoundDeg <= 180)) {
    refuse('PARAMETER', 'The setback angle bound must be finite and between 0 and 180 degrees.');
  }
  const hasCustomSetback =
    options.corner === 'g2'
    || options.setback !== undefined
    || options.setbackFactor !== undefined
    || !!Object.keys(options.edgeSetbacks ?? {}).length;
  if (hasCustomSetback && (kind !== 'fillet' || (options.shape && options.shape.kind !== 'circular'))) {
    if (options.strictG2Planar) {
      refuseFillet('G2_FILLET_UNSUPPORTED_TOPOLOGY', 'G2 cross-section strips cannot be combined directly with setback corners; use corner: "g2" on circular strips or apply G2 continuity to non-intersecting planar edges.', {
        diagnosticCode: 'G2_FILLET_UNSUPPORTED_TOPOLOGY',
        entityIds: [...names],
      });
    }
    refuse('PARAMETER', 'Custom setbacks require a circular fillet.');
  }
  if (options.setbackFactor !== undefined && !(Number.isFinite(options.setbackFactor) && options.setbackFactor > 0)) {
    refuse('PARAMETER', 'The setback factor must be finite and positive.');
  }
  if (Object.values(options.edgeSetbacks ?? {}).some(value => !(Number.isFinite(value) && value > 0))) {
    refuse('PARAMETER', 'Per-edge setbacks must be finite, positive distances in mm.');
  }
  const n0 = options.reports?.length ?? 0;
  // (A variable radius has no closed form: every chain is the rolling ball's, R10.5, D100.)
  // (A conic or G2 section likewise: the rolling ball's sections, R10.5b, D103.)
  const shaped = !!options.shape && options.shape.kind !== 'circular';
  if (shaped) {
    if (kind !== 'fillet') refuse('PARAMETER', 'a section shape is a fillet\'s; a chamfer is flat');
    const sh = options.shape!;
    if (sh.kind === 'conic' && !(sh.rho > 0 && sh.rho < 1)) refuse('PARAMETER', `a conic section's rho must lie between 0 and 1 (not ${sh.rho})`);
    if (sh.kind === 'g2' && !(sh.tension > 0 && sh.tension < 1)) refuse('PARAMETER', `a G2 section's tension must lie between 0 and 1 (not ${sh.tension})`);
    options = { ...options, general: true };
  }
  if (options.radii) {
    if (kind !== 'fillet') refuse('PARAMETER', 'a variable size is a fillet\'s (radii); a chamfer has one distance');
    if (!options.radii.length || options.radii.some(p => !(p.radius > 0) || !Number.isFinite(p.radius))) refuse('PARAMETER', 'radii must give positive radii at points of the edges');
    options = { ...options, general: true };
  }
  const published = options.tangentTargets;
  const staged = published && !options.phased ? new Set<string>() : undefined;
  for (let tries = 0, opts = { ...options, tangentTargets: staged }; ; tries++) {
    throwIfCancelled();
    reportStageProgress('Fillet', tries, tries + 1, id);
    try {
      const result = finishGuarded(body, names, size, kind, id, opts);
      if (published && staged) {
        published.clear();
        for (const name of staged) published.add(name);
      }
      return options.phased ? result : attachOperationLineage(result, [body], id, kind, { generatedSourceEdges: names });
    }
    catch (cause) {
      if (options.reports) options.reports.length = n0;
      // (The rolling ball's tool made there, but the analytic Boolean cannot close the result — its cap coplanar with an
      // end face, on most radii tried: refused, not left to fail untyped, until the Boolean step R10.B, D97.)
      if (tries > 0 && !(cause instanceof Overflow) && cause instanceof BrepError && /analytic Boolean/.test(cause.message)) {
        const edgeName = body.edges.find(x => x.id === opts.generalEdges!.at(-1))?.name;
        throw new BrepError('GEOMETRY', `CAPABILITY: [CONTACT_LEAVES_FACE] edge ${edgeName}: a fillet of ${size} mm runs over a smooth edge onto another face; the rolling ball's tool there leaves the analytic Boolean a result it cannot close (${cause.message.replace(/^.*?analytic Boolean: /, '')}); that is not supported yet`, undefined, undefined, contactLeavesFaceDiagnostic(edgeName, size));
      }
      if (!(cause instanceof Overflow) || tries > 8 || opts.generalEdges?.includes(cause.edge)) {
        if (cause instanceof Overflow) {
          const edgeName = body.edges.find(x => x.id === cause.edge)?.name;
          throw new BrepError('GEOMETRY', `CAPABILITY: [CONTACT_LEAVES_FACE] edge ${edgeName}: a fillet of ${size} mm runs over a smooth edge onto another face where the rolling ball cannot follow; that is not supported yet`, undefined, undefined, contactLeavesFaceDiagnostic(edgeName, size));
        }
        throw cause;
      }
      opts = { ...opts, generalEdges: [...(opts.generalEdges ?? []), cause.edge] };
    }
  }
}
function finishGuarded(body: Brep, names: readonly string[], size: number, kind: EdgeFinishKind, id: string, options: FinishOptions): Brep {
  if (options.squareAtCylinders) return finishEdges(body, names, size, kind, id, options);
  const used = { cylinder: false }, n0 = options.reports?.length ?? 0;
  try { return finishEdges(body, names, size, kind, id, options, used); }
  catch (cause) {
    if (!(cause instanceof BrepError) || cause instanceof Overflow || !used.cylinder) throw cause;
    if (options.reports) options.reports.length = n0;
    return finishEdges(body, names, size, kind, id, { ...options, squareAtCylinders: true });
  }
}
interface FinishOptions { readonly reports?: FilletReport[]; readonly tangentTargets?: Set<string>; readonly general?: boolean; readonly phased?: boolean; readonly squareAtCylinders?: boolean; readonly generalEdges?: readonly string[]; readonly singleConvexEdge?: boolean; /** Fillet cross-section continuity (#3865): `'tangent'`/`'g1'` or `'curvature'`/`'g2'`. */ readonly continuity?: FilletContinuity; /** Internal strict G2 planar-planar gate (no silent G1 fallback). */ readonly strictG2Planar?: boolean; /** 3+ edge corner treatment (#3865): `'ball'` or `'g2'` smooth setback patch. */ readonly corner?: FilletCornerMode; /** Uniform setback distance in mm along incident edges at 3+ edge corners (default `1.5 * radius` when `corner: 'g2'`). */ readonly setback?: number; /** A variable radius (R10.5, D100): the radius at points of the edges, `size` their largest; the rolling ball's. */ readonly radii?: readonly RadiusAt[]; /** Explicit per-edge fillet radii (1:1 array matching `names`, or keyed record by edge name/id). */ readonly edgeRadii?: readonly number[] | Readonly<Record<string, number>>; /** Maximum allowed G1 angular deviation (degrees) on fitted setback corner patch boundaries (default 2.0°). */ readonly cornerBoundDeg?: number; /** Positive factor applied to the corner clearance margin. */ readonly setbackFactor?: number; /** Per-edge minimum setback in millimetres, keyed by selected edge name or id. */ readonly edgeSetbacks?: Readonly<Record<string, number>>; /** The section's shape (R10.5b, D103); not circular: the rolling ball's. */ readonly shape?: SectionShape; /** Optional asymmetric solid chamfer profile (two-distance or distance-angle). */ readonly chamfer?: ChamferProfile; /** Preserve opposite sharp top/cliff edge on a low wall or narrow face instead of failing or trimming over it. */ readonly keepTopEdge?: boolean; /** Roll a fillet larger than a single step/wall face smoothly onto its sharp cliff edge. */ readonly rollOver?: boolean; /** Smooth face-consumption overflow past narrow adjacent planar strips or prior bevels (`'auto'` enables, `'none'` default). */ readonly overflow?: 'auto' | 'none' }
/** Read the native topology used to expand and classify a finish chain. */
function finishTopology(body: Brep) {
  const scaleMM = bodyScaleMM(body);
  const faces = new Map(body.faces.map(f => [f.id, f])), loopFace = new Map(body.loops.map(l => [l.id, l.face]));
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
    let list = atVertex.get(v);
    if (!list) { list = []; atVertex.set(v, list); }
    list.push(e);
  }
  // Ends and end tangents (pointing away from the vertex, along the edge).
  const ends = (e: Brep['edges'][number]) => {
    const [t0, t1] = curveDomain(e.curve), h = 1e-6 * (t1 - t0);
    const p = evaluateCurve(e.curve, t0), q = evaluateCurve(e.curve, t1);
    return [{ v: e.vertices[0], x: p, out: unit(sub(evaluateCurve(e.curve, t0 + h), p)) }, { v: e.vertices[1], x: q, out: unit(sub(evaluateCurve(e.curve, t1 - h), q)) }];
  };
  const facesOf = (e: Brep['edges'][number]) => (usesOf.get(e.id) ?? []).map(u => u.face.id);

  // Tangent chains: at a vertex, an edge sharing a face and leaving in the opposite direction continues it; a
  // curved edge also continues across a seam between halves of its faces (R10.1: a revolve's rim, whose halves
  // share no face) when the faces there have the same normals.
  const normalsAt = (e: Brep['edges'][number], x: Point) => (usesOf.get(e.id) ?? []).map(u => normalOf(u.geometry, x) ?? sheetNormal(u.face, x));
  const sameSection = (e: Brep['edges'][number], o: Brep['edges'][number], x: Point) => {
    if (e.curve.degree === 1 || o.curve.degree === 1) return false;
    const a = normalsAt(e, x), b = normalsAt(o, x);
    return a.length === 2 && b.length === 2 && [...a, ...b].every(n => n) && b.every(n => a.some(m => len(sub(m!, n!)) < 1e-9));
  };
  // (Not onto a smooth edge — its faces tangent there, a seam or a split of one surface: there is no corner to go on.)
  const smoothAt = (o: Brep['edges'][number], x: Point) => { const ns = (usesOf.get(o.id) ?? []).map(u => normalOf(u.geometry, x) ?? sheetNormal(u.face, x)); return ns.length === 2 && len(sub(ns[0], ns[1])) < 1e-9; };
  const continues = (e: Brep['edges'][number], end: { v: string; x: Point; out: Point }) => (atVertex.get(end.v) ?? []).filter(o => {
    if (o.id === e.id || !(facesOf(o).some(f => facesOf(e).includes(f)) || sameSection(e, o, end.x)) || smoothAt(o, end.x)) return false;
    return ends(o).some(oe => oe.v === end.v && dot(oe.out, end.out) <= -1 + 1e-9);
  });
  return { scaleMM, geom, usesOf, atVertex, ends, faces, facesOf, continues };
}

/** Recognize the native quarter rim qualified for two endpoint radii in the part facade. */
export function supportsQuarterRimFillet(body: Brep, name: string, a: Point, b: Point): boolean {
  if (body.bodies.length !== 1 || body.bodies[0].kind !== 'solid' || body.shells.length !== 1 || !body.shells[0].closed) return false;
  const found = body.edges.filter(edge => edge.name === name);
  if (found.length !== 1) return false;
  const [edge] = found;
  const circle = circleOf(edge.curve);
  if (edge.vertices[0] === edge.vertices[1] || circle?.spans.length !== 1 || Math.abs(circle.spans[0].phi - Math.PI / 2) > 1e-12) return false;
  const { scaleMM, geom, usesOf, atVertex, ends, facesOf, continues } = finishTopology(body);
  const supports = usesOf.get(edge.id);
  if (supports?.length !== 2 || supports[0].face.id === supports[1].face.id) return false;
  const [start, end] = ends(edge);
  const tol = 1e-12 * scaleMM;
  if (len(sub(start.x, a)) > tol || len(sub(end.x, b)) > tol ||
      continues(edge, start).length || continues(edge, end).length) return false;
  const tangents = radialRimTangents(edge, supports, atVertex, facesOf, geom, [a, b], scaleMM);
  return !!tangents && convexAt(generalInto({ e: edge, reversed: false }, usesOf, ends));
}

function finishEdges(body: Brep, names: readonly string[], size: number, kind: EdgeFinishKind, id: string, options: FinishOptions, used: { cylinder: boolean } = { cylinder: false }): Brep {
  let usedCylinder = false;
  try {
  // (`general`: every closed loop by the rolling ball, even where a closed form exists — to check one against the other.)
  const reports = options.reports;
  const { scaleMM, geom, usesOf, atVertex, ends, faces, facesOf, continues } = finishTopology(body);
  const tol = 1e-9 * scaleMM;
  const byName = new Map(body.edges.map(e => [e.name, e]));
  // (Where the body's faces on a cylinder meet each other: the straight edges along its axis between two of them, as
  // vectors from its axis, D94.)
  const seamsOf = (g: Extract<FaceGeometry, { kind: 'cylinder' }>): Point[] => {
    const a = unit(g.a), on = (f: string) => { const h = geom(f); return h.kind === 'cylinder' && len(cross(unit(h.a), a)) < 1e-9 && Math.abs(h.r - g.r) < 1e3 * tol && len(cross(sub(h.c, g.c), a)) < 1e3 * tol; };
    const out: Point[] = [];
    for (const e of body.edges) {
      const fs = facesOf(e); if (fs.length !== 2 || !fs.every(on)) continue;
      const p = e.curve.controlPoints, d = sub(p[p.length - 1], p[0]);
      if (e.curve.degree !== 1 || len(cross(unit(d), a)) > 1e-9) continue;
      const q = sub(p[0], g.c); out.push(sub(q, scale(a, dot(q, a))));
    }
    return out;
  };

  const rawEdgeRadiiMap = options.edgeRadii && !Array.isArray(options.edgeRadii)
    ? (options.edgeRadii as Readonly<Record<string, number>>)
    : undefined;
  const chain = new Map<string, Brep['edges'][number]>();
  const propagatedSeedRadius = new Map<string, number>();
  for (const name of names) {
    const e = byName.get(name);
    if (!e) refuse('SELECTION', `no edge named ${name}; edges: ${body.edges.slice(0, 12).map(x => x.name).join(', ')}${body.edges.length > 12 ? ', …' : ''}`);
    chain.set(e!.id, e!);
    if (rawEdgeRadiiMap) {
      const namedR = (e!.name !== undefined && Object.prototype.hasOwnProperty.call(rawEdgeRadiiMap, e!.name))
        ? rawEdgeRadiiMap[e!.name]
        : (Object.prototype.hasOwnProperty.call(rawEdgeRadiiMap, e!.id) ? rawEdgeRadiiMap[e!.id] : undefined);
      if (typeof namedR === 'number' && Number.isFinite(namedR) && namedR > 0) {
        const prevR = propagatedSeedRadius.get(e!.id);
        if (prevR !== undefined && Math.abs(prevR - namedR) > 1e-12) {
          refuseFillet('EDGE_RADII_INVALID', `conflicting per-edge radii (${prevR} mm vs ${namedR} mm) on edge ${e!.name ?? e!.id}.`, {
            diagnosticCode: 'EDGE_RADII_INVALID',
            entityIds: [e!.name ?? e!.id],
            measured: namedR,
            limit: prevR,
            unit: 'mm',
          });
        }
        propagatedSeedRadius.set(e!.id, namedR);
      }
    }
  }
  for (const queue = [...chain.values()]; queue.length;) {
    const e = queue.pop()!;
    const rE = propagatedSeedRadius.get(e.id);
    for (const end of ends(e)) {
      for (const o of continues(e, end)) {
        let enqueue = false;
        if (!chain.has(o.id)) {
          chain.set(o.id, o);
          enqueue = true;
        }
        if (rE !== undefined) {
          const rO = propagatedSeedRadius.get(o.id);
          if (rO !== undefined) {
            if (Math.abs(rO - rE) > 1e-12) {
              refuseFillet(
                'EDGE_RADII_INVALID',
                `conflicting per-edge radii (${rE} mm vs ${rO} mm) on tangent-continuous edges ${e.name ?? e.id} and ${o.name ?? o.id}.`,
                {
                  diagnosticCode: 'EDGE_RADII_INVALID',
                  entityIds: [e.name ?? e.id, o.name ?? o.id],
                  measured: rE,
                  limit: rO,
                  unit: 'mm',
                },
              );
            }
          } else {
            propagatedSeedRadius.set(o.id, rE);
            enqueue = true;
          }
        }
        if (enqueue) queue.push(o);
      }
    }
  }
  for (const e of chain.values()) {
    const uses = usesOf.get(e.id) ?? [];
    if (uses.length !== 2) refuse('SELECTION', `edge ${e.name} does not join exactly two faces`);
    refuseIfTangentEdge(e, uses);
  }
  // #3865 Strict G2 planar-planar gate: when continuity === 'curvature' | 'g2', refuse curved edges/faces,
  // multi-face blocking terminations, and 3+ edge corner blends explicitly without ever falling back to G1.
  if (options.strictG2Planar) {
    for (const e of chain.values()) {
      const uses = usesOf.get(e.id) ?? [];
      if (!isStraightCurve(e.curve) || uses.some(u => u.geometry.kind !== 'plane')) {
        refuseFillet(
          'G2_FILLET_UNSUPPORTED_TOPOLOGY',
          `edge ${e.name ?? e.id}: G2 curvature continuity requires a straight edge between two planar faces (never falls back to G1).`,
          {
            diagnosticCode: 'G2_FILLET_UNSUPPORTED_TOPOLOGY',
            entityIds: [e.name ?? e.id],
            recoveryHint: 'Use tangent/G1 continuity for curved edges or non-planar adjacent faces.',
          },
        );
      }
      const edgeFaceIds = new Set(uses.map(u => u.face.id));
      for (const vId of new Set(e.vertices)) {
        const inc = atVertex.get(vId) ?? [];
        const chainHere = [...new Set(inc.filter(x => chain.has(x.id)))];
        if (chainHere.length >= 3) {
          refuseFillet(
            'G2_FILLET_UNSUPPORTED_TOPOLOGY',
            `vertex ${vId} has ${chainHere.length} G2 fillet edges meeting; use corner: "g2" for 3+ edge smooth corner patches.`,
            {
              diagnosticCode: 'G2_FILLET_UNSUPPORTED_TOPOLOGY',
              entityIds: chainHere.map(x => x.name ?? x.id),
              measured: chainHere.length,
              limit: 2,
              unit: 'count',
              recoveryHint: 'Use corner: "g2" on 3+ edge corners, or apply G2 continuity to non-intersecting planar edges.',
            },
          );
        }
        const otherFaces = new Set<string>();
        for (const oe of inc) {
          for (const u of usesOf.get(oe.id) ?? []) {
            if (!edgeFaceIds.has(u.face.id)) otherFaces.add(u.face.id);
          }
        }
        if (chainHere.length === 1 && otherFaces.size > 1) {
          refuseFillet(
            'G2_FILLET_UNSUPPORTED_TOPOLOGY',
            `edge ${e.name ?? e.id}: multi-face termination (${otherFaces.size} end faces at vertex ${vId}) is not supported for G2 continuity.`,
            {
              diagnosticCode: 'G2_FILLET_UNSUPPORTED_TOPOLOGY',
              entityIds: [e.name ?? e.id],
              measured: otherFaces.size,
              limit: 1,
              unit: 'count',
              recoveryHint: 'Use tangent/G1 continuity for multi-face edge terminations.',
            },
          );
        }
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
  const halfRing = kind === 'fillet' && !options.radii && !options.shape && (chain.size === 2 || chain.size === 4)
    ? planHalfRingFillet(body, [...chain.values()].map(edge => edge.name ?? edge.id)) : undefined;
  // At the tube radius all inward normals meet the centerline. Beyond it the ball crosses the opposite tube wall.
  if (halfRing && !(size < halfRing.radius - halfRing.roundoff))
    refuseFillet('CONTACT_LEAVES_FACE', `A complete half-ring rim fillet needs a radius smaller than the ${+halfRing.radius.toPrecision(9)} mm tube radius.`, {
      diagnosticCode: 'CONTACT_LEAVES_FACE',
      entityIds: [...chain.values()].map(edge => edge.name ?? edge.id),
      measured: size,
      limit: halfRing.radius,
      unit: 'mm',
      recoveryHint: `Use a fillet radius smaller than ${+halfRing.radius.toPrecision(9)} mm.`,
    });
  const quarterRim = kind === 'fillet' && !options.radii && (!options.shape || options.shape.kind === 'circular') && chain.size === 2
    ? planQuarterSweepRimFillet(body, [...chain.values()].map(edge => edge.name ?? edge.id)) : undefined;
  const fittedHelixRim = kind === 'fillet' && !options.radii && (!options.shape || options.shape.kind === 'circular') && chain.size === 1
    ? planFittedHelixFilletContact(body, chain.values().next().value!) : undefined;
  if (quarterRim && !(size < quarterRim.radius - quarterRim.roundoff))
    refuseFillet('CONTACT_LEAVES_FACE', `A complete circular Sweep rim fillet needs a radius smaller than the ${+quarterRim.radius.toPrecision(9)} mm tube radius.`, {
      diagnosticCode: 'CONTACT_LEAVES_FACE',
      entityIds: [...chain.values()].map(edge => edge.name ?? edge.id),
      measured: size,
      limit: quarterRim.radius,
      unit: 'mm',
      recoveryHint: `Use a fillet radius smaller than ${+quarterRim.radius.toPrecision(9)} mm.`,
    });
  // Capture the original body's scope. Phased passes can use newly generated names.
  if (options.tangentTargets) {
    options.tangentTargets.clear();
    const edges = [...chain.values()];
    if (edges.every(edge => edge.name)) for (const edge of edges) options.tangentTargets.add(edge.name!);
  }

  // R10.3b (D93) + multi-wave DAG mixed-convexity vertex blending:
  // Corners where convex and concave finished edges meet (2-edge inside/step corners, 3-edge boss/L-plate corners,
  // multi-corner precedence chains, and constant-radius circular 4+ edge mixed corners) are blended in topological
  // waves so earlier passes create smooth tangent faces that later waves roll across cleanly.
  if (kind === 'fillet' && !options.phased) {
    const convexOf = new Map<string, boolean>(), convex = (e: Brep['edges'][number]) => {
      let c = convexOf.get(e.id);
      if (c === undefined) { const [E0] = ends(e); c = convexAt((usesOf.get(e.id) ?? []).map(u => { const n = sheetNormal(u.face, E0.x); return { n, w: unit(cross(n, u.sense === 'forward' ? E0.out : scale(E0.out, -1))) }; })); convexOf.set(e.id, c); }
      return c;
    };
    const isPlainCircular = !options.radii && !perEdgeRadii && (!options.shape || options.shape.kind === 'circular');
    const hasCustomSetback = options.setbackFactor !== undefined || Object.keys(options.edgeSetbacks ?? {}).length > 0;
    const afterOf = new Map<string, Set<string>>();
    const inDag = new Set<string>();
    const addOrder = (a: string, b: string) => {
      if (a === b) return;
      inDag.add(a);
      inDag.add(b);
      let s = afterOf.get(a);
      if (!s) afterOf.set(a, s = new Set());
      s.add(b);
    };
      let balancedMultiInfo: { count: number; where: string; pt: Point; entityIds: string[] } | null = null;
      let hasTwoEdgeMixed = false;
      for (const [v, incident] of atVertex) {
        const here = [...new Set(incident.filter(e => chain.has(e.id)))];
        if (here.length < 2) continue;
        const cs = here.map(convex), nConvex = cs.filter(c => c).length, nConcave = here.length - nConvex;
        if (nConvex === 0 || nConcave === 0) continue;
        const pt = body.vertices.find(x => x.id === v)!.point;
        const where = pt.map(x => +x.toFixed(3)).join(', ');
        if (here.length >= 3 && hasCustomSetback) {
          refuse('CAPABILITY', 'Custom setbacks are not supported at mixed convex/concave corners.', vertexBlendDiagnostic(here[0].name));
        }
        if (here.length > 3 && !isPlainCircular) {
          refuse('CAPABILITY', `[VERTEX_BLEND_UNSUPPORTED] ${here.length} finished edges meet at (${where}), the two ways round; blending more than three there is not supported yet`, {
            diagnosticCode: 'VERTEX_BLEND_UNSUPPORTED',
            entityIds: here.map(e => e.name ?? e.id),
            measured: here.length,
            limit: 3,
            unit: 'count',
            location: [+pt[0].toFixed(3), +pt[1].toFixed(3), +pt[2].toFixed(3)],
            recoveryHint: 'Up to three rounded edges can meet at a corner. Leave one edge out and round it in a second fillet.',
          });
        }
        if (here.length === 3 && perEdgeRadii && (options.edgeRadii || options.radii)) {
          refuse('CAPABILITY', 'Unequal radii on a mixed convex/concave corner are unsupported.', vertexBlendDiagnostic(here[0].name));
        }
        if (!isPlainCircular || hasCustomSetback) continue;
        const convEdges = here.filter((_, k) => cs[k]);
        const concEdges = here.filter((_, k) => !cs[k]);
        if (here.length === 2) {
          hasTwoEdgeMixed = true;
          addOrder(convEdges[0].id, concEdges[0].id);
        } else if (nConvex === 1) {
          for (const q of concEdges) addOrder(convEdges[0].id, q.id);
        } else if (nConcave === 1) {
          for (const q of convEdges) addOrder(concEdges[0].id, q.id);
        } else {
          // Balanced N>=4 mixed corner (e.g. 2 convex + 2 concave saddle or 3+3 stepped L-boss): convex pass then concave pass.
          balancedMultiInfo ??= { count: here.length, where, pt, entityIds: here.map(e => e.name ?? e.id) };
          for (const cEdge of convEdges) for (const vEdge of concEdges) addOrder(cEdge.id, vEdge.id);
        }
      }
    if (inDag.size) {
      const peelWaves = (edgesMap: Map<string, Set<string>>): string[][] | null => {
        const indeg = new Map<string, number>();
        for (const eid of inDag) indeg.set(eid, 0);
        for (const [, outs] of edgesMap) for (const b of outs) indeg.set(b, (indeg.get(b) ?? 0) + 1);
        const waves: string[][] = [];
        let remaining = inDag.size;
        while (remaining > 0) {
          const wave: string[] = [];
          for (const [eid, deg] of indeg) if (deg === 0) wave.push(eid);
          if (!wave.length) return null;
          waves.push(wave);
          for (const eid of wave) {
            indeg.delete(eid);
            remaining--;
            for (const b of edgesMap.get(eid) ?? []) {
              const prev = indeg.get(b);
              if (prev !== undefined) indeg.set(b, prev - 1);
            }
          }
        }
        return waves;
      };
      const runWaves = (waves: string[][]): Brep => {
        const pairOfNames = (n: string) => n.split('|').map(x => x.replace(/#\d+$/, '')).sort().join('|');
        const allWaves = waves.map(w => [...w]);
        const waveIndexOf = new Map<string, number>();
        allWaves.forEach((w, idx) => { for (const eid of w) waveIndexOf.set(eid, idx); });
        // Keep unscheduled edges glued to the same wave as any same-convexity neighbor sharing a vertex,
        // so pocket/loop U-chains (e.g. two concave verticals + concave floor) never tear apart across waves.
        const remaining = new Set(Array.from(chain.values()).filter(e => !inDag.has(e.id)).map(e => e.id));
        let changed = true;
        while (changed && remaining.size) {
          changed = false;
          for (const eid of [...remaining]) {
            const e = chain.get(eid)!;
            const c = convex(e);
            let bestWave = Infinity;
            for (const v of e.vertices) {
              for (const nb of atVertex.get(v) ?? []) {
                if (nb.id === eid || !chain.has(nb.id)) continue;
                const wi = waveIndexOf.get(nb.id);
                if (wi !== undefined && convex(nb) === c && wi < bestWave) bestWave = wi;
              }
            }
            if (bestWave < allWaves.length) {
              allWaves[bestWave].push(eid);
              waveIndexOf.set(eid, bestWave);
              remaining.delete(eid);
              changed = true;
            }
          }
        }
        for (const eid of remaining) allWaves[allWaves.length - 1].push(eid);
        const phasedOptions = { ...options, phased: true };
        let cur = body;
        for (let wi = 0; wi < allWaves.length; wi++) {
          const waveIds = allWaves[wi];
          const waveNames = wi === 0
            ? waveIds.map(x => { const e = body.edges.find(q => q.id === x)!; return e.name ?? e.id; })
            : (() => {
              const wantedPairs = new Set(waveIds.map(x => { const e = body.edges.find(q => q.id === x)!; return pairOfNames(e.name ?? e.id); }));
              return cur.edges.filter(e => wantedPairs.has(pairOfNames(e.name ?? e.id))).map(e => e.name ?? e.id);
            })();
          if (!waveNames.length) continue;
          cur = finishBrepEdges(cur, waveNames, size, kind, id, phasedOptions);
        }
        return cur;
      };
      const waves = peelWaves(afterOf);
      if (!waves) {
        const cycleEdge = body.edges.find(e => inDag.has(e.id))!;
        return refuse('CAPABILITY', `[VERTEX_BLEND_UNSUPPORTED] edge ${cycleEdge.name} is the odd one out at one corner and not at another; blending those corners is not supported yet`, vertexBlendDiagnostic(cycleEdge.name));
      }
      try {
        return runWaves(waves);
      } catch (firstErr) {
        if ((hasTwoEdgeMixed || balancedMultiInfo !== null) && firstErr instanceof BrepError) {
          // Retry with inverted convex/concave wave priority for 2-edge or balanced 4+-edge mixed corners.
          const revAfter = new Map<string, Set<string>>();
          for (const [a, outs] of afterOf) for (const b of outs) {
            let s = revAfter.get(b);
            if (!s) revAfter.set(b, s = new Set());
            s.add(a);
          }
          const revWaves = peelWaves(revAfter);
          if (revWaves) {
            try { return runWaves(revWaves); } catch (secondErr) {
              if (balancedMultiInfo !== null && secondErr instanceof BrepError) {
                return refuse('CAPABILITY', `[VERTEX_BLEND_UNSUPPORTED] ${balancedMultiInfo.count} finished edges meet at (${balancedMultiInfo.where}), the two ways round; blending more than three there is not supported yet`, {
                  diagnosticCode: 'VERTEX_BLEND_UNSUPPORTED',
                  entityIds: balancedMultiInfo.entityIds,
                  measured: balancedMultiInfo.count,
                  limit: 3,
                  unit: 'count',
                  location: [+balancedMultiInfo.pt[0].toFixed(3), +balancedMultiInfo.pt[1].toFixed(3), +balancedMultiInfo.pt[2].toFixed(3)],
                  recoveryHint: 'Up to three rounded edges can meet at a corner. Leave one edge out and round it in a second fillet.',
                });
              }
              throw secondErr;
            }
          }
        }
        throw firstErr;
      }
    }
  }

  if (options.edgeSetbacks) {
    const targets = new Set([...chain.values()].flatMap(edge => [edge.name, edge.id]));
    if (Object.keys(options.edgeSetbacks).some(key => !targets.has(key))) {
      refuse('PARAMETER', 'Specify per-edge setbacks only for selected fillet edges.');
    }
  }
  // Local-trim shared topology for unequal-radius, explicit-setback, corner: 'g2', or same-convexity N>=4 planar corners.
  const activeEdgeRadiiMap = options.edgeRadii && !Array.isArray(options.edgeRadii)
    ? (options.edgeRadii as Readonly<Record<string, number>>)
    : undefined;
  if (kind === 'fillet' && (!options.shape || options.shape.kind === 'circular')) {
    const setback = tryBuildLocalSetbackSolid(
      body,
      chain,
      size,
      id,
      { usesOf, atVertex, ends, facesOf, geom, convexAt: sides => convexAt([...sides]) },
      {
        ...(activeEdgeRadiiMap ? { edgeRadii: activeEdgeRadiiMap } : {}),
        ...(options.radii ? { radii: options.radii } : {}),
        ...(options.cornerBoundDeg !== undefined ? { cornerBoundDeg: options.cornerBoundDeg } : {}),
        ...(options.setbackFactor !== undefined ? { setbackFactor: options.setbackFactor } : {}),
        ...(options.edgeSetbacks ? { edgeSetbacks: options.edgeSetbacks } : {}),
        ...(options.corner ? { corner: options.corner } : {}),
        ...(options.setback !== undefined ? { setback: options.setback } : {}),
        ...(options.reports ? { reports: options.reports } : {}),
      },
    );
    if (setback) return setback;
  }

  // #3865 Per-edge unequal radii without a >=3-valence setback star (e.g. 2-edge unequal shared corner [3, 6],
  // open multi-edge unequal chains [3, 6, 4], or disjoint edges [2, 5]): resolve in descending radius phases so
  // smaller fillets roll smoothly around already-placed larger fillets in one feature.
  const hasExplicitSetback =
    options.corner === 'g2'
    || options.setback !== undefined
    || options.setbackFactor !== undefined
    || Object.keys(options.edgeSetbacks ?? {}).length > 0;
  if (kind === 'fillet' && activeEdgeRadiiMap && perEdgeRadii && !hasExplicitSetback) {
    const byRadius = new Map<number, Brep['edges'][number][]>();
    for (const e of chain.values()) {
      const r = perEdgeRadii.get(e.id) ?? size;
      let grp = byRadius.get(r);
      if (!grp) { grp = []; byRadius.set(r, grp); }
      grp.push(e);
    }
    const canonicalFacePair = (nm: string): string =>
      nm.split('|').map(part => part.split('#')[0]).sort().join('|');
    const matchTol = Math.max(1e-4, 1e-5 * scaleMM);
    const isSurvivingSegmentOf = (cand: Brep['edges'][number], orig: Brep['edges'][number]): boolean => {
      const [u0, u1] = curveDomain(cand.curve);
      if (!(u1 > u0)) return false;
      const samples = [0.05, 0.275, 0.5, 0.725, 0.95].map(s => evaluateCurve(cand.curve, u0 + s * (u1 - u0)));
      const span = Math.max(
        len(sub(samples[4], samples[0])),
        len(sub(samples[2], samples[0])),
        len(sub(samples[4], samples[2])),
      );
      if (!(span > 1e-9 * scaleMM)) return false;
      return samples.every(pt => onCurve(orig.curve, pt, matchTol));
    };

    const sortedRadii = [...byRadius.keys()].sort((a, b) => b - a);
    let cur = body;
    for (let stepIdx = 0; stepIdx < sortedRadii.length; stepIdx++) {
      const rGroup = sortedRadii[stepIdx];
      const rawGroup = byRadius.get(rGroup)!;
      const resolvedGroup: string[] = [];
      const seenResolved = new Set<string>();
      for (const origEdge of rawGroup) {
        const origName = origEdge.name ?? origEdge.id;
        const matchedForOrig: string[] = [];
        if (stepIdx === 0 && origEdge.name) {
          matchedForOrig.push(origEdge.name);
        } else {
          const origPair = origEdge.name ? canonicalFacePair(origEdge.name) : undefined;
          for (const cand of cur.edges) {
            if (!cand.name) continue;
            if (origPair !== undefined && canonicalFacePair(cand.name) !== origPair) continue;
            if (isSurvivingSegmentOf(cand, origEdge)) {
              matchedForOrig.push(cand.name);
            }
          }
        }
        if (!matchedForOrig.length) {
          refuseFillet(
            'RADIUS_EXCEEDS_FACE',
            `edge ${origName} (R=${rGroup} mm) was consumed or could not be matched geometrically after earlier larger-radius fillet step(s).`,
            {
              diagnosticCode: 'RADIUS_EXCEEDS_FACE',
              entityIds: [origName],
              measured: rGroup,
              unit: 'mm',
              recoveryHint: 'Reduce the larger adjacent fillet radius or split the fillets into separate features.',
            },
          );
        }
        for (const mName of matchedForOrig) {
          if (!seenResolved.has(mName)) {
            seenResolved.add(mName);
            resolvedGroup.push(mName);
          }
        }
      }
      cur = finishBrepEdges(cur, resolvedGroup, rGroup, 'fillet', `${id}_r${stepIdx}`, {
        ...options,
        edgeRadii: undefined,
        phased: true,
        tangentTargets: undefined,
      });
    }
    return cur;
  }

  if (activeEdgeRadiiMap || hasExplicitSetback) {
    refuse('CAPABILITY', 'The selected edges do not support a per-edge setback fillet.', vertexBlendDiagnostic(names[0]));
  }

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
    const [E0] = ends(e), axis0 = unit(cross(k.e1, k.e2)), a = axis0.find(x => Math.abs(x) > 1e-9)! > 0 ? axis0 : scale(axis0, -1);
    const radial = unit(sub(E0.x, k.c)), q = (x: number) => Math.round(x * 1e9);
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
    const outs = here.map(e => ends(e).find(x => x.v === v)!.out), setbacks = outs.map(d => dot(sub(C, V), d));
    here.forEach((e, k) => {
      const L = len(sub(ends(e)[1].x, ends(e)[0].x));
      if (!(setbacks[k] > 0) || setbacks[k] >= L) refuse('PARAMETER', `edge ${e.name}: a fillet of ${size} mm does not fit (the corner needs ${+setbacks[k].toFixed(6)} mm of a ${+L.toFixed(6)} mm edge)`);
      const t = trims.get(e.id) ?? [0, 0]; t[ends(e)[0].v === v ? 0 : 1] = setbacks[k]; trims.set(e.id, t);
    });
    // (Added, a concave corner's tool is kept within g of the air side of each face: its cone reaches well past V, and
    // past a wall thinner than that it would add material outside the body.)
    let ct = cornerTool(V, C, outs, size, id);
    if (!inward) for (const n of ns) ct = booleanAnalytic(ct, halfSpace(sub(V, scale(n, size / 2)), scale(n, -1), 8 * (len(sub(V, C)) + size), `${id}_k`), 'difference', { id: `${id}_c` });
    (inward ? cornerTools : concaveCorners).push(ct);
  }
  // Corner blends at both ends of one edge must leave some of it between them.
  for (const [eid, [t0, t1]] of trims) {
    const e = body.edges.find(x => x.id === eid)!, [E0, E1] = ends(e), L = len(sub(E1.x, E0.x));
    if (t0 + t1 >= L - tol) refuse('PARAMETER', `edge ${e.name}: a fillet of ${size} mm is too large (the corners at its ends need ${+(t0 + t1).toFixed(6)} mm of a ${+L.toFixed(6)} mm edge)`);
  }
  const allowOverflow = options.overflow === 'auto';
  const allowCliff = kind === 'fillet' && !!(options.keepTopEdge || options.rollOver || allowOverflow);
  const cliffPlans = kind === 'fillet' && !options.radii
    ? validateStraightPlanarFillets(body, chain, skip, options.generalEdges, size, tol, scaleMM, usesOf, atVertex, ends, facesOf, continues, geom, allowCliff, allowOverflow)
    : new Map<string, StraightCliffPlan>();
  // R10.3a (D92): two finished edges meeting at an inside corner of the face they share, where the edge between their
  // other faces (not finished) turns the other way to the fillet — convex for a concave fillet (a lug's corner standing
  // on a tube), concave for a convex one: the ball rolls round that edge from one to the other, and they are one chain.
  const cornerOf = new Map<string, CornerJoin>();
  if (kind === 'fillet') for (const e of chain.values()) for (const end of ends(e)) for (const o of atVertex.get(end.v) ?? []) {
    if (o.id === e.id || !chain.has(o.id) || skip.has(o.id) || skip.has(e.id) || cornerOf.has(`${e.id}|${o.id}`)) continue;
    const c = cornerJoin(e, o, end.v, usesOf, atVertex, ends, chain);
    if (c) { cornerOf.set(`${e.id}|${o.id}`, c); cornerOf.set(`${o.id}|${e.id}`, c); }
  }
  // R10.2a (D89): a closed loop of the chain with an edge no closed form finishes gets one rolling-ball tool.
  for (const comp of components([...chain.values()].filter(e => !skip.has(e.id)), (e, o) => ends(e).some(end => continues(e, end).some(x => x.id === o.id)) || cornerOf.has(`${e.id}|${o.id}`))) {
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
          const ordered = [...subComps].sort((a, b) => {
            const ac = closedLoop(a) ? 0 : 1, bc = closedLoop(b) ? 0 : 1;
            if (ac !== bc) return ac - bc;
            if (b.length !== a.length) return b.length - a.length;
            const an = a.map(e => e.name ?? e.id).sort().join(',');
            const bn = b.map(e => e.name ?? e.id).sort().join(',');
            return an < bn ? -1 : an > bn ? 1 : 0;
          });
          const compIds = new Set(comp.map(e => e.id));
          const otherEdges = [...chain.values()].filter(e => !compIds.has(e.id));
          const waves: string[][] = ordered.map(sc => sc.map(e => e.name ?? e.id));
          if (otherEdges.length) waves.push(otherEdges.map(e => e.name ?? e.id));
          let cur = body;
          for (let wi = 0; wi < waves.length; wi++) {
            const targetNames = new Set<string>();
            for (const want of waves[wi]) {
              const base = want.split('#')[0];
              const exact = cur.edges.filter(e => e.name === want);
              if (exact.length) {
                for (const e of exact) if (e.name) targetNames.add(e.name);
              } else {
                const split = cur.edges.filter(e => e.name === base || e.name?.startsWith(`${base}#`));
                for (const e of split) if (e.name) targetNames.add(e.name);
              }
            }
            if (!targetNames.size) continue;
            cur = finishEdges(cur, [...targetNames], size, kind, `${id}_b${wi}`, { ...options, phased: true });
          }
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
      if (!cornerOf.has(`${a.e.id}|${b.e.id}`) && !continues(a.e, end).some(x => x.id === b.e.id)) refuse('CAPABILITY', `[VERTEX_BLEND_UNSUPPORTED] edges ${a.e.name} and ${b.e.name} meet at a corner with another finished edge; blending three there arrives with R10.3b`, {
        diagnosticCode: 'VERTEX_BLEND_UNSUPPORTED',
        entityIds: [a.e.name ?? a.e.id, b.e.name ?? b.e.id],
        recoveryHint: 'Up to three rounded edges can meet at a corner. Leave one edge out and round it in a second fillet.',
      });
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
      const chainChord = open.reduce((acc, item) => { const es = ends(item.e); return acc + len(sub(es[1].x, es[0].x)); }, 0);
      const maxSize = kind === 'chamfer' ? Math.max(size, options.chamfer?.distance2 ?? size) : size;
      if (options.singleConvexEdge && (!convex0 || len(sub(sides[0].n, sides[1].n)) < 1e-9))
        refuse('SELECTION', 'two interior fillet stations need a convex edge.');
      // A radial stock face already lies in the circle's end section plane. Use it as the
      // tool cap so the Boolean can share the existing section edge without tracing a near-end cut.
      if (convex0 && open.length === 1 && chain.size === 1 && options.radii?.length === 2 &&
          (!options.shape || options.shape.kind === 'circular')) {
        const { e, reversed } = open[0];
        const radial = radialRimTangents(e, usesOf.get(e.id)!, atVertex, facesOf, geom, options.radii.map(station => station.at), scaleMM);
        if (radial) endTangents = reversed ? [scale(radial[1], -1), scale(radial[0], -1)] : radial;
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
            const x = meet[0], shared = facesOf(x).filter(f => facesOf(o.e).includes(f)), ownDir = end === E[0] ? E[0].out : scale(E[1].out, -1);
            const into = usesOf.get(o.e.id)!.map(u => { const nn = sheetNormal(u.face, end.x); return { f: u.face.id, n: nn, w: unit(cross(nn, u.sense === 'forward' ? ownDir : scale(ownDir, -1))) }; });
            const ex = ends(x), xe = ex.find(q => q.v === end.v)!, sw = into.find(q => q.f === shared[0]), xOwn = xe === ex[0] ? xe.out : scale(xe.out, -1);
            const xs = usesOf.get(x.id)!.map(u => { const nn = sheetNormal(u.face, end.x); return { n: nn, w: unit(cross(nn, u.sense === 'forward' ? xOwn : scale(xOwn, -1))) }; });
            const across = facesOf(x).find(f => f !== shared[0]);
            // (Planes only for now: the end edge's faces and the other's own face — a rolling-ball tool mitred with a curved
            // face's tool, an oblique groove's rim meeting the plate's end, leaves the analytic Boolean a sliver.)
            const planar = facesOf(o.e).every(f => geom(f).kind === 'plane') && (!across || geom(across).kind === 'plane');
            if (meet.length > 1 || shared.length !== 1 || !sw || !(dot(xe.out, sw.w) > 1e-6) || convexAt(xs) !== convex0 || !across || !planar) refuse('CAPABILITY', `edge ${o.e.name}: it meets another finished edge at its end; blending them there arrives with R10.3b`);
            const ga = geom(across!);
            computedPast[i] = ga.kind === 'plane' ? { o: ga.o, n: ga.n } : { o: end.x, n: normalOf(ga, end.x) ?? sheetNormal(faces.get(across!)!, end.x) };
            continue;
          }
          // (The end's other faces: not the sides, nor a side's smooth continuation past the end — the same normal there.)
          const nOf = (f: string) => normalOf(geom(f), end.x) ?? sheetNormal(faces.get(f)!, end.x);
          const sideNs = Array.from(sideFaces).filter(f => (atVertex.get(end.v) ?? []).some(x => facesOf(x).includes(f))).map(nOf);
          const others = Array.from(new Set((atVertex.get(end.v) ?? []).flatMap(facesOf).filter(x => !sideFaces.has(x)))).filter(f => !sideNs.some(n => len(sub(n, nOf(f))) < 1e-9));
          let worst = Infinity;
          for (const f of others) worst = Math.min(worst, -dot(nOf(f), end.out));
          if (worst === Infinity) { computedPast[i] = null; continue; }
          const clip = convex0 ? worst <= 1e-6 : worst >= -1e-6;
          const sphereOf = (h: Geo): { c: Point; r: number } | null => {
            if (h.kind !== 'revolution' || h.R.profile.kind !== 'arc') return null;
            if (Math.abs(h.R.profile.c[0]) > 1e-6 * scaleMM) return null;
            return { c: add(h.R.c, scale(unit(h.R.a), h.R.profile.c[1])), r: h.R.profile.r };
          };
          const curvedSurfaceOf = (gs: readonly Geo[]): { surface: EndSurface; radUnit: Point; kept: Point; clipSpec: EndClip } | null => {
            if (!gs.length) return null;
            const epsBase = Math.min(0.05 * Math.max(len(sub(E[1].x, E[0].x)), 1e-3 * scaleMM), 0.1 * maxSize);
            if (gs.every(h => h.kind === 'cylinder')) {
              const c0 = gs[0] as Extract<FaceGeometry, { kind: 'cylinder' }>, ax = unit(c0.a);
              const sameCyl = gs.every(h => {
                const b = h as Extract<FaceGeometry, { kind: 'cylinder' }>;
                return len(cross(unit(b.a), ax)) < 1e-9 && Math.abs(b.r - c0.r) < 1e3 * tol && len(cross(sub(b.c, c0.c), ax)) < 1e3 * tol;
              });
              if (!sameCyl) return null;
              const dEnd = sub(end.x, c0.c), radEnd = sub(dEnd, scale(ax, dot(dEnd, ax)));
              const radUnit = unit(radEnd);
              const kept = add(end.x, scale(end.out, Math.min(epsBase, 0.05 * c0.r)));
              const dk = sub(kept, c0.c), inside = len(sub(dk, scale(ax, dot(dk, ax)))) < c0.r;
              return {
                surface: { kind: 'cylinder', c: c0.c, a: ax, r: c0.r, inside },
                radUnit,
                kept,
                clipSpec: { kind: 'cylinder', c: c0.c, a: c0.a, r: c0.r, seams: seamsOf(c0) },
              };
            }
            const sp0 = sphereOf(gs[0]);
            if (sp0 && gs.every(h => { const s = sphereOf(h); return !!s && len(sub(s.c, sp0.c)) < 1e3 * tol && Math.abs(s.r - sp0.r) < 1e3 * tol; })) {
              const radUnit = unit(sub(end.x, sp0.c));
              const kept = add(end.x, scale(end.out, Math.min(epsBase, 0.05 * sp0.r)));
              const inside = len(sub(kept, sp0.c)) < sp0.r;
              return {
                surface: { kind: 'sphere', c: sp0.c, r: sp0.r, inside },
                radUnit,
                kept,
                clipSpec: { kind: 'sphere', c: sp0.c, r: sp0.r },
              };
            }
            const coneOf = (h: Geo): { c: Point; a: Point; slope: number; cosHalf: number } | null => {
              if (h.kind !== 'revolution' || h.R.profile.kind !== 'line') return null;
              const { p: pA, q: pB } = h.R.profile;
              const dr = pB[0] - pA[0], dh = pB[1] - pA[1];
              if (Math.abs(dr) <= 1e-9 * scaleMM || Math.abs(dh) <= 1e-9 * scaleMM) return null;
              const rawSlope = dr / dh;
              const sign = rawSlope > 0 ? 1 : -1;
              const a = scale(unit(h.R.a), sign);
              const slope = Math.abs(rawSlope);
              const hApex = pA[1] - pA[0] / rawSlope;
              const apex = add(h.R.c, scale(unit(h.R.a), hApex));
              return { c: apex, a, slope, cosHalf: 1 / Math.hypot(1, slope) };
            };
            const cn0 = coneOf(gs[0]);
            if (cn0 && gs.every(h => {
              const cn = coneOf(h);
              return !!cn && len(sub(cn.a, cn0.a)) < 1e-7 && len(sub(cn.c, cn0.c)) < 1e3 * tol && Math.abs(cn.slope - cn0.slope) < 1e-7;
            })) {
              const dEnd = sub(end.x, cn0.c), hEnd = dot(dEnd, cn0.a);
              const radEnd = sub(dEnd, scale(cn0.a, hEnd));
              const rEnd = Math.max(1e-3, len(radEnd));
              const radUnit = unit(sub(unit(radEnd), scale(cn0.a, cn0.slope)));
              const kept = add(end.x, scale(end.out, Math.min(epsBase, 0.05 * rEnd)));
              const dk = sub(kept, cn0.c), hk = dot(dk, cn0.a), rhok = len(sub(dk, scale(cn0.a, hk)));
              const inside = hk > 0 && rhok < cn0.slope * hk;
              return {
                surface: { kind: 'cone', c: cn0.c, a: cn0.a, r0: 0, slope: cn0.slope, cosHalf: cn0.cosHalf, inside },
                radUnit,
                kept,
                clipSpec: { kind: 'cone', c: cn0.c, a: cn0.a, r0: 0, slope: cn0.slope },
              };
            }
            return null;
          };
          const g0 = others.map(geom);
          if (clip) {
            // One plane (or coplanar split faces), one cylinder (or coaxial split faces), or one sphere:
            // the lofted tool runs past the end and is trimmed analytically against the terminating carrier.
            const oneplane = g0.length > 0 && g0.every(h => h.kind === 'plane') && g0.every(h => {
              const a = g0[0] as Extract<FaceGeometry, { kind: 'plane' }>, b = h as Extract<FaceGeometry, { kind: 'plane' }>;
              return len(sub(a.n, b.n)) < 1e-9 && Math.abs(dot(sub(b.o, a.o), a.n)) < 1e3 * tol;
            });
            if (oneplane) {
              const pl = g0[0] as Extract<FaceGeometry, { kind: 'plane' }>;
              if (Math.abs(dot(pl.n, end.out)) > 1 - 1e-9) squareEnd = o.e.name ?? o.e.id;
              clips.push({ clip: { kind: 'plane', o: pl.o, n: pl.n } });
              clipped[i] = true;
              computedPast[i] = { o: pl.o, n: pl.n };
              continue;
            }
            const curved = curvedSurfaceOf(g0);
            if (curved) {
              const back = Math.min(0.45 * Math.max(chainChord, 1e-3 * scaleMM), 4 * maxSize);
              if (curved.clipSpec.kind === 'cylinder') usedCylinder = true;
              // Deduplicate identical inside-carrier clips (e.g. both ends of a chain terminating on the same outer cylinder
              // or sphere) and intersect directly with the carrier when `inside` so no auxiliary half-space cuts the tool.
              const dupInside = curved.surface.inside && clips.some(prev => {
                if (prev.clip.kind !== curved.clipSpec.kind) return false;
                if (prev.clip.kind === 'cylinder' && curved.clipSpec.kind === 'cylinder') {
                  const pa = unit(prev.clip.a), ca = unit(curved.clipSpec.a);
                  return len(cross(pa, ca)) < 1e-9 && Math.abs(prev.clip.r - curved.clipSpec.r) < 1e3 * tol && len(cross(sub(prev.clip.c, curved.clipSpec.c), ca)) < 1e3 * tol;
                }
                if (prev.clip.kind === 'sphere' && curved.clipSpec.kind === 'sphere') {
                  return len(sub(prev.clip.c, curved.clipSpec.c)) < 1e3 * tol && Math.abs(prev.clip.r - curved.clipSpec.r) < 1e3 * tol;
                }
                if (prev.clip.kind === 'cone' && curved.clipSpec.kind === 'cone') {
                  return len(sub(prev.clip.a, curved.clipSpec.a)) < 1e-7 && len(sub(prev.clip.c, curved.clipSpec.c)) < 1e3 * tol && Math.abs(prev.clip.slope - curved.clipSpec.slope) < 1e-7;
                }
                return false;
              });
              if (!dupInside) {
                clips.push(curved.surface.inside
                  ? { clip: curved.clipSpec, kept: curved.kept }
                  : { clip: curved.clipSpec, kept: curved.kept, end: { x: end.x, out: end.out, back } });
              }
              computedPast[i] = { o: end.x, n: curved.radUnit, surface: curved.surface };
              continue;
            }
            // Mixed terminating faces at a general chamfer/fillet end (e.g., an earlier planar chamfer beside a cone wall, #30778):
            // clip sequentially against each unique plane and curved carrier (cylinder/sphere/cone).
            if (g0.length > 1) {
              const planes = g0.filter((h): h is Extract<FaceGeometry, { kind: 'plane' }> => h.kind === 'plane');
              const curvedFaces = g0.filter(h => h.kind !== 'plane');
              const curvedCarrier = curvedFaces.length ? curvedSurfaceOf(curvedFaces) : null;
              if (planes.length + (curvedCarrier ? curvedFaces.length : 0) === g0.length && (planes.length > 0 || curvedCarrier)) {
                const uniquePlanes: Extract<FaceGeometry, { kind: 'plane' }>[] = [];
                for (const pl of planes) {
                  if (!uniquePlanes.some(u => len(sub(u.n, pl.n)) < 1e-9 && Math.abs(dot(sub(pl.o, u.o), u.n)) < 1e3 * tol)) {
                    uniquePlanes.push(pl);
                  }
                }
                for (const pl of uniquePlanes) {
                  clips.push({ clip: { kind: 'plane', o: pl.o, n: pl.n } });
                }
                if (curvedCarrier) {
                  const back = Math.min(0.45 * Math.max(chainChord, 1e-3 * scaleMM), 4 * maxSize);
                  if (curvedCarrier.clipSpec.kind === 'cylinder') usedCylinder = true;
                  clips.push(curvedCarrier.surface.inside
                    ? { clip: curvedCarrier.clipSpec, kept: curvedCarrier.kept }
                    : { clip: curvedCarrier.clipSpec, kept: curvedCarrier.kept, end: { x: end.x, out: end.out, back } });
                }
                clipped[i] = uniquePlanes.length > 0 && !curvedCarrier;
                if (uniquePlanes.length > 0) {
                  // Choose the plane most aligned with the outgoing chain tangent for past-extension measurement.
                  uniquePlanes.sort((a, b) => Math.abs(dot(b.n, end.out)) - Math.abs(dot(a.n, end.out)));
                  computedPast[i] = { o: uniquePlanes[0].o, n: uniquePlanes[0].n };
                } else if (curvedCarrier) {
                  computedPast[i] = { o: end.x, n: curvedCarrier.radUnit, surface: curvedCarrier.surface };
                }
                continue;
              }
            }
            refuse('CAPABILITY', `edge ${o.e.name}: its end meets ${others.length === 1 ? 'a curved face' : 'more than one face'}; ending a general ${kind} there is not supported yet`);
          }
          // (Run past where the body ends: until the section clears the end — its one plane, or its exact curved carrier.)
          const g = others.length === 1 ? g0[0] : null;
          if (g?.kind === 'plane') { computedPast[i] = { o: g.o, n: g.n }; continue; }
          const curved = curvedSurfaceOf(g0);
          if (curved) { computedPast[i] = { o: end.x, n: curved.radUnit, surface: curved.surface }; continue; }
          computedPast[i] = { o: end.x, n: nOf(others[0]) };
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
      const alpha = Math.acos(Math.max(-1, Math.min(1, dot(sides[0].w, sides[1].w))));
      const backs = chamferLegs(uses[0].face.name, uses[1].face.name, alpha, size, options.chamfer, e.name ?? e.id);
      const lim = { smooth: Infinity };
      const walls = uses.map((u, k) => planeReach(body, u.face.id, e, E0.x, E1.x, sides[k].w, scaleMM, convex, lim));
      const over = walls.findIndex((w, k) => backs[k] > w + 1e3 * tol);
      if (over >= 0) {
        let resolvedOverflow = false;
        if (allowOverflow) {
          const u = sides[0].w;
          const perp = sub(sides[1].w, scale(u, dot(sides[1].w, u)));
          if (len(perp) > 1e-12) {
            const v = unit(perp);
            const to2 = (p: Point): [number, number] => [dot(p, u), dot(p, v)];
            const d0Info = findDownstreamPlanarFace(body, e, uses[0].face, sides[0].w, walls[0], geom, scaleMM);
            const d1Info = findDownstreamPlanarFace(body, e, uses[1].face, sides[1].w, walls[1], geom, scaleMM);
            const projectDown = (info: ReturnType<typeof findDownstreamPlanarFace>) => {
              if (!info) return null;
              const n2 = to2(info.normal), w2 = to2(info.wDownstream);
              const nLen = Math.hypot(n2[0], n2[1]), wLen = Math.hypot(w2[0], w2[1]);
              if (!(nLen > 1e-6 && wLen > 1e-6)) return null;
              return { n: [n2[0] / nLen, n2[1] / nLen] as XY, w: [w2[0] / wLen, w2[1] / wLen] as XY, reach: info.reachDownstream, concave: info.concave };
            };
            const res = solveChamferOverflowSection(
              [0, 0], to2(sides[0].w), to2(sides[0].n), to2(sides[1].w), to2(sides[1].n),
              walls[0], walls[1], backs[0], backs[1], convex,
              projectDown(d0Info), projectDown(d1Info), 1e3 * tol,
            );
            if (res) {
              cliffPlans.set(e.id, { result: res, u, v, narrowFaceId: uses[res.narrowIndex].face.id });
              resolvedOverflow = true;
            }
          }
        }
        if (!resolvedOverflow) {
          const limit = walls[over];
          const measured = backs[over];
          refuseFillet('RADIUS_EXCEEDS_FACE', `edge ${e.name}: chamfer ${+measured.toFixed(6)} mm is too large for walls of ${+walls[0].toFixed(6)} and ${+walls[1].toFixed(6)} mm`, radiusExceedsFaceDiagnostic(e.name ?? e.id, measured, limit));
        }
      }
    }
    // How far the tool may run past each end: past the end of the body, else not at all. Where another
    // finished edge leaves the same vertex (a corner of a rounded box top), both tools run past it: with
    // one size, removing (or adding) both is exactly the mitre between the two finishes.
    const [E0, E1] = ends(e), sharedCorner = [false, false], blocked = [false, false], endPlanes: (EndClip | null)[] = [null, null], ends1 = [0, 0], endKind: ('ends' | 'wall' | null)[] = [null, null];
    // eslint-disable-next-line no-loop-func -- run at once: an end squared at a cylinder is noted in usedCylinder
    const reach = [E0, E1].map((end, i) => {
      if (continues(e, end).some(o => chain.has(o.id))) return 0;
      const meeting = (atVertex.get(end.v) ?? []).filter(o => o.id !== e.id && chain.has(o.id) && facesOf(o).some(f => facesOf(e).includes(f)));
      if (meeting.length) {
        // Only where their shared face turns outward (a convex corner of it): at a reflex corner the
        // tools would run on into the material beyond.
        const tangent = sub(E1.x, E0.x), sides = intoFaces(e, uses, end.x, len(tangent) > 0 ? unit(tangent) : end.out);
        for (const o of meeting) {
          const shared = uses.findIndex(u => facesOf(o).includes(u.face.id)), oe = ends(o).find(x => x.v === end.v)!;
          if (dot(oe.out, sides[shared].w) < 1e-9) refuse('CAPABILITY', `[VERTEX_BLEND_UNSUPPORTED] edges ${e.name} and ${o.name} meet at an inside corner of their face; finishing both there is not supported yet`, vertexBlendDiagnostic(e.name ?? o.name));
        }
        sharedCorner[i] = true; return 1;
      }
      // (Not the edge's faces, nor their smooth continuations past the end — the same normal there, D90.)
      const own = uses.map(u => outwardNormal(u.geometry, end.x) ?? normalOf(u.geometry, end.x));
      const others = new Set((atVertex.get(end.v) ?? []).flatMap(facesOf).filter(f => !facesOf(e).includes(f)).filter(f => { const n = outwardNormal(geom(f), end.x); return !n || !own.some(m => m && len(sub(m, n)) < 1e-9); }));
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
      // (Pieces of one plane — an end face split where something meets it — are that one plane.)
      const planes = across.map(geom), first0 = planes[0];
      const only = first0?.kind === 'plane' && planes.every(g => g.kind === 'plane' && len(sub(g.n, first0.n)) < 1e-9 && Math.abs(dot(sub(g.o, first0.o), first0.n)) < 1e3 * tol) ? first0 : null;
      if (only?.kind === 'plane' && Math.abs(dot(only.n, end.out)) < 1 - 1e-9) {
        const w = -dot(only.n, end.out);
        endPlanes[i] = { kind: 'plane', o: only.o, n: only.n }; ends1[i] = 1 / Math.max(Math.abs(w), 0.25); endKind[i] = w > 1e-6 ? 'ends' : w < -1e-6 ? 'wall' : null;
      }
      // (One cylinder across it — a round plate's rim, a boss's wall: square to the edge or not, it curves away from the
      // vertex, so a square stop would leave a wedge or a step: the tool runs past and is cut by that cylinder, D94.)
      const cyl = across.map(geom), c0 = cyl[0];
      // (Not where the tool's end would lie across a seam of the body's faces on that cylinder — between its two halves:
      // the analytic Boolean then loses a face there; the tool stops at the vertex as before, D94.)
      if (c0?.kind === 'cylinder' && cyl.every(g => g.kind === 'cylinder' && len(sub(g.a, c0.a)) < 1e-9 && Math.abs(g.r - c0.r) < 1e3 * tol && len(cross(sub(g.c, c0.c), c0.a)) < 1e3 * tol)) {
        const w = -dot(outwardNormal(c0, end.x)!, end.out), run = 1 / Math.max(Math.abs(w), 0.25), seams = seamsOf(c0), a = unit(c0.a);
        // (The tool's end on the cylinder spans, about its axis, from the edge to its section's reach into each face:
        // its setback there and its growth, with a margin.)
        const angleOf = (q: Point) => { const d = sub(q, c0.c), r0 = sub(d, scale(a, dot(d, a))); return r0; }, tangent = sub(E1.x, E0.x), sd = intoFaces(e, uses, end.x, len(tangent) > 0 ? unit(tangent) : end.out);
        const halfAngle = Math.acos(Math.max(-1, Math.min(1, dot(sd[0].w, sd[1].w)))) / 2, reachLat = size / Math.max(Math.tan(halfAngle), 1e-3) + size;
        const ref = unit(angleOf(end.x)), side = cross(a, ref), ang = (q: Point) => { const v = angleOf(q); return Math.atan2(dot(v, side), dot(v, ref)); };
        const span = [0, ...sd.flatMap(x => [x.w, x.n, scale(x.n, -1)].map(d => ang(add(end.x, scale(d, reachLat)))))], lo = Math.min(...span) - 0.1 * size / c0.r, hi = Math.max(...span) + 0.1 * size / c0.r;
        const clear = seams.every(q => { const t = ang(add(c0.c, q)); return t < lo || t > hi; });
        if (clear && !options.squareAtCylinders) { usedCylinder = true; endPlanes[i] = { kind: 'cylinder', c: c0.c, a: c0.a, r: c0.r, seams }; ends1[i] = run; endKind[i] = w > 1e-6 ? 'ends' : w < -1e-6 ? 'wall' : null; }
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
    const clipAt = [0, 1].map(i => (pair === 'planes' || pair === 'translational') && !sharedCorner[i] && !continues(e, i === 0 ? E0 : E1).some(o => chain.has(o.id)) && endPlanes[i] && endKind[i] === (convex ? 'wall' : 'ends') ? endPlanes[i] : null);
    const run = (convex ? reach : reach.map((_, i) => sharedCorner[i] || blocked[i] ? 1 : 0)).map((x, i) => clipAt[i] ? ends1[i] : x);
    const trim = trims.get(e.id), runs = trim ? run.map((r, i) => trim[i] ? 0 : r) : run;
    const cliffPlan = cliffPlans.get(e.id);
    const tool = pair === 'planes' ? straightTool(e, uses, E0.x, E1.x, runs, size, kind, id, trim, options.chamfer, cliffPlan)
      : pair === 'translational' ? translationalTool(body, e, uses, E0.x, E1.x, runs, size, kind, id, scaleMM, options.chamfer)
      : pair === 'plane-cylinder' ? arcTool(body, e, uses, E0.x, closedCircle.has(e.id) ? E0.x : E1.x, run, size, kind, id, tol, scaleMM, options.chamfer, allowCliff, geom)
      : coaxialTool(body, e, uses, E0.x, closedCircle.has(e.id) ? E0.x : E1.x, run, size, kind, id, tol, scaleMM, closedCircle.has(e.id), options.chamfer);
    for (const [i, pl] of clipAt.entries()) if (pl && !(trim && trim[i])) {
      const end = i === 0 ? E0 : E1, kept = add(end.x, scale(end.out, 1e-3 * len(sub(E1.x, E0.x))));
      tool.brep = clipTool(tool.brep, pl.kind === 'plane' ? { kind: 'plane', o: end.x, n: pl.n } : pl, kept, 4 * scaleMM + 10, ends1[i] * 4 * size, id, `${id}_t`, { x: end.x, out: end.out, back: Math.min(0.45 * len(sub(E1.x, E0.x)), 4 * size) });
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
    const groups = touchingGroups(tools), apart = groups.filter(g => g.length === 1).map(g => g[0]), was = out;
    if (!groups.some(g => g.length > 1)) { out = booleanAnalytic(out, combine(apart, id), op, { id }); return; }
    // Overlapping tools each on its own (cheaper than joining them first, the result the same); where
    // that fails (a step meets the last along an edge, a drafted wall), joined first as before.
    try {
      if (apart.length) out = booleanAnalytic(out, combine(apart, id), op, { id });
      for (const g of groups) if (g.length > 1) for (const t of g) out = booleanAnalytic(out, t, op, { id });
      out = renumbered(out, id);
    } catch (cause) {
      if (!(cause instanceof BrepError)) throw cause;
      out = booleanAnalytic(was, combine(groups.map(g => g.length === 1 ? g[0] : g.reduce((acc, t) => booleanAnalytic(acc, t, 'union', { id: `${id}_tools` }))), id), op, { id });
    }
  };
  // The rolling-ball tools first, each on its own: its contact faces meet the body along their contacts only.
  // (A result in more bodies than the part had: the fillet ran off its faces near an end and cut a piece free — it would
  // have rolled onto the face there, R10.4: refused, D90.)
  if (halfRing?.rims.length === 2 && !separateHalfRingFilletTools(halfRing, rings))
    refuseFillet('CONTACT_LEAVES_FACE', 'The two half-ring rim fillets must stay on separate ends of the ring.');
  for (const ring of rings) {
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
    if (out.bodies.length > was) refuseFillet('CONTACT_LEAVES_FACE', `edge ${ring.report.edges[0]}: a fillet of ${size} mm runs off its faces near its end and cuts a piece free; rolling over the next face arrives with R10.4`, {
      diagnosticCode: 'CONTACT_LEAVES_FACE',
      entityIds: ring.report.edges.slice(),
      measured: size,
      unit: 'mm',
      recoveryHint: 'At this radius the round would roll onto the next face. Use a smaller radius, or round that edge first.',
    });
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
    const report = checkBrep(out, { strict: true });
    if (!report.valid || out.bodies.length !== body.bodies.length) {
      refuseFillet(
        'RADIUS_EXCEEDS_FACE',
        `edge ${names[0]}: overflow ${kind} of ${+size.toFixed(6)} mm cannot consume the narrow face cleanly without breaking solid validity`,
        radiusExceedsFaceDiagnostic(names, size, 0, 'Overflow cannot consume the adjacent narrow face without splitting or invalidating the solid. Use a smaller size.'),
      );
    }
  }
  if (halfRing?.rims.length === 2) {
    const report = checkBrep(out, { strict: true });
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

type Edge = Brep['edges'][number];
/**
 * True when an edge's free vertex touches only curved non-own faces (e.g., earlier tangent fillet cylinders
 * without a smooth continuation edge) that turn across `-end.out` so the tool must run past rather than cap flat.
 */
function curvedEndTurnsAcrossVertex(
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

function straightEndRuns(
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
        if (!n || (!(own0 && len(sub(own0, n)) < 1e-9) && !(own1 && len(sub(own1, n)) < 1e-9))) others.add(f);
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

interface StraightCliffPlan {
  readonly result: CliffSectionResult;
  readonly u: Point;
  readonly v: Point;
  readonly narrowFaceId: string;
}

function validateStraightPlanarFillets(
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
      faceEdgeCount.set(fid, (faceEdgeCount.get(fid) ?? 0) + 1);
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
    const alpha = Math.acos(Math.max(-1, Math.min(1, dot(sides[0].w, sides[1].w))));
    const half = alpha / 2;
    const setbackFactor = 1 / Math.tan(half);
    const back = size * setbackFactor;
    let cliff: StraightCliffPlan | undefined;

    if (!generalEdges?.includes(e.id)) {
      const lim = { smooth: Infinity };
      const w0 = planeReach(body, uses[0].face.id, e, E0.x, E1.x, sides[0].w, scaleMM, convex, lim);
      const w1 = planeReach(body, uses[1].face.id, e, E0.x, E1.x, sides[1].w, scaleMM, convex, lim);
      if (back > w0 + 1e3 * tol || back > w1 + 1e3 * tol) {
        if ((back <= w0 + 1e3 * tol || lim.smooth <= w0 + 1e3 * tol) && (back <= w1 + 1e3 * tol || lim.smooth <= w1 + 1e3 * tol)) {
          if (!overflowEdgeId) overflowEdgeId = e.id;
        } else {
          if (allowCliff) {
            const u = sides[0].w;
            const perp = sub(sides[1].w, scale(u, dot(sides[1].w, u)));
            if (len(perp) > 1e-12) {
              const v = unit(perp);
              const to2 = (p: Point): [number, number] => [dot(p, u), dot(p, v)];
              const d0Info = findDownstreamPlanarFace(body, e, uses[0].face, sides[0].w, w0, geom, scaleMM);
              const d1Info = findDownstreamPlanarFace(body, e, uses[1].face, sides[1].w, w1, geom, scaleMM);
              const projectDown = (info: ReturnType<typeof findDownstreamPlanarFace>) => {
                if (!info) return null;
                const n2 = to2(info.normal), w2 = to2(info.wDownstream);
                const nLen = Math.hypot(n2[0], n2[1]), wLen = Math.hypot(w2[0], w2[1]);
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
            const minWall = Math.min(w0, w1);
            const limit = minWall * Math.tan(half);
            const message = `edge ${e.name}: fillet ${+size.toFixed(6)} mm is too large for walls of ${+w0.toFixed(6)} and ${+w1.toFixed(6)} mm`;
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
      const factor = cliff ? cliff.result.wideContact / size : setbackFactor;
      let list = byFace.get(faceId);
      if (!list) { list = []; byFace.set(faceId, list); }
      list.push({ edge: e, faceId, p0: E0.x, p1: E1.x, w: sides[k].w, setbackFactor: factor, run });
    }
  }

  for (const face of body.faces) {
    const cands = byFace.get(face.id);
    if (!cands || cands.length < 2) continue;
    const conflict = findCompetingFilletOnPlane(body, face, cands, size, tol, scaleMM);
    if (conflict && (!bestRefusal || conflict.limit < bestRefusal.limit)) {
      const hint = `Use a fillet radius of at most ${+conflict.limit.toFixed(6)} mm so competing fillets do not exceed face ${conflict.faceName}.`;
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

function radialRimTangents(edge: Edge, uses: readonly Use[], atVertex: Map<string, Edge[]>,
  facesOf: (edge: Edge) => string[], geometry: (face: string) => Geo, stations: readonly Point[], scaleMM: number,
): [Point, Point] | undefined {
  const supportFaces = facesOf(edge);
  const owners = edge.vertices.map(v => Array.from(new Set((atVertex.get(v) ?? []).flatMap(facesOf))).filter(f => !supportFaces.includes(f)));
  if (owners.some(faces => faces.length !== 1)) return;
  return radialEndTangents(edge, uses, owners.map(faces => geometry(faces[0])), stations, scaleMM);
}

/** Tangents of a convex, single-span cylinder rim ending on two outward-facing radial planes. */
function radialEndTangents(edge: Edge, uses: readonly Use[], ends: readonly Geo[], stations: readonly Point[], scaleMM: number): [Point, Point] | undefined {
  const c = circleOf(edge.curve);
  const cap = uses.map(u => u.geometry).find(g => g.kind === 'plane');
  const wall = uses.map(u => u.geometry).find(g => g.kind === 'cylinder');
  if (c?.spans.length !== 1 || c.spans[0].phi > Math.PI / 2 + 1e-12 || !cap || !wall || wall.out !== 1) return;
  const axis = cross(c.e1, c.e2), tol = 1e-12 * scaleMM;
  if (len(cross(axis, cap.n)) > 1e-12 || len(cross(axis, wall.a)) > 1e-12 ||
      Math.abs(dot(sub(c.c, cap.o), cap.n)) > tol ||
      len(cross(sub(c.c, wall.c), axis)) > tol || Math.abs(c.r - wall.r) > tol) return;

  const [p0, middle, p1] = edge.curve.controlPoints;
  const covers = (p: Point) => stations.filter(s => len(sub(p, s)) <= tol).length === 1;
  if (!covers(p0) || !covers(p1)) return;
  const [first, last] = ends;
  const isRadial = (end: Geo, point: Point, outward: Point): end is Extract<Geo, { kind: 'plane' }> =>
    end.kind === 'plane' && len(sub(end.n, unit(outward))) <= 1e-12 &&
    Math.abs(dot(sub(point, end.o), end.n)) <= tol && Math.abs(dot(sub(c.c, end.o), end.n)) <= tol;
  if (!isRadial(first, p0, sub(p0, middle)) || !isRadial(last, p1, sub(p1, middle))) return;
  return [scale(first.n, -1), last.n];
}

type Ends = (e: Edge) => { v: string; x: Point; out: Point }[];
/** The chain's edges in groups joined where one continues another (tangentially, at a vertex they share). */
function components(edges: readonly Edge[], joins: (e: Edge, o: Edge) => boolean): Edge[][] {
  const root = edges.map((_, i) => i), find = (x: number): number => root[x] === x ? x : (root[x] = find(root[x]));
  const at = new Map<string, number[]>();
  edges.forEach((e, i) => { for (const v of new Set(e.vertices)) at.set(v, [...(at.get(v) ?? []), i]); });
  for (const list of at.values()) for (const i of list) for (const j of list) if (i < j && (joins(edges[i], edges[j]) || joins(edges[j], edges[i]))) root[find(i)] = find(j);
  const groups = new Map<number, Edge[]>(); edges.forEach((e, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), e]));
  return [...groups.values()];
}
/** A group of edges as one open chain from one end to the other, in order (each with whether it runs backwards), or null. */
function openChain(comp: readonly Edge[]): { e: Edge; reversed: boolean }[] | null {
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
type EndClip =
  | { readonly kind: 'plane'; readonly o: Point; readonly n: Point }
  | { readonly kind: 'cylinder'; readonly c: Point; readonly a: Point; readonly r: number; readonly seams: readonly Point[] }
  | { readonly kind: 'sphere'; readonly c: Point; readonly r: number }
  | { readonly kind: 'cone'; readonly c: Point; readonly a: Point; readonly r0: number; readonly slope: number };
/**
 * The tool less the end face's side away from `kept` (a point on the fillet's side): beyond a plane, or — keeping
 * `kept`'s side of a cylinder or sphere — inside or outside it. Kept outside a cylinder or sphere (a hole's wall,
 * a boss's), the tool's run past must not reach across it: refused when narrower than twice the run.
 */
function clipTool(tool: Brep, clip: EndClip, kept: Point, size: number, run: number, id: string, opId: string, end?: { x: Point; out: Point; back: number }): Brep {
  if (clip.kind === 'plane') {
    const away = dot(clip.n, sub(kept, clip.o)) < 0 ? clip.n : scale(clip.n, -1);
    return booleanAnalytic(tool, halfSpace(clip.o, away, size, `${id}_clip`), 'difference', { id: opId });
  }
  if (clip.kind === 'cone') {
    const a = unit(clip.a), dk = sub(kept, clip.c), hk = dot(dk, a), rhok = len(sub(dk, scale(a, hk)));
    const inside = hk > 0 && rhok < clip.r0 + clip.slope * hk;
    const hMax = Math.max(hk + size, 4 * size);
    const rMax = clip.r0 + clip.slope * hMax;
    const refDir = sub(end?.x ?? kept, clip.c);
    const rad0 = sub(refDir, scale(a, dot(refDir, a)));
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
    if (!end) return booleanAnalytic(tool, cone, inside ? 'intersection' : 'difference', { id: opId });
    const beyond = halfSpace(add(end.x, scale(end.out, end.back)), scale(end.out, -1), size, `${id}_near`);
    const remove = booleanAnalytic(beyond, cone, inside ? 'difference' : 'intersection', { id: `${id}_rm` });
    return booleanAnalytic(tool, remove, 'difference', { id: opId });
  }
  if (clip.kind === 'sphere') {
    const inside = len(sub(kept, clip.c)) < clip.r;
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
    if (!end) return booleanAnalytic(tool, sph, inside ? 'intersection' : 'difference', { id: opId });
    const beyond = halfSpace(add(end.x, scale(end.out, end.back)), scale(end.out, -1), size, `${id}_near`);
    const remove = booleanAnalytic(beyond, sph, inside ? 'difference' : 'intersection', { id: `${id}_rm` });
    return booleanAnalytic(tool, remove, 'difference', { id: opId });
  }
  const a = unit(clip.a), d = sub(kept, clip.c), inside = len(sub(d, scale(a, dot(d, a)))) < clip.r;
  if (!inside && 2 * clip.r < 2 * run) refuse('CAPABILITY', `the fillet ends at a cylinder of radius ${+clip.r.toFixed(6)} mm, too narrow for its end to run past and be cut there; that end is not supported yet`);
  // (Its faces split where the body's faces on that cylinder are — at their seams — so the pieces the tool lays on the
  // body's cylinder match the body's own, not straddle a seam of it.)
  const e1 = clip.seams.length ? unit(sub(clip.seams[0], scale(a, dot(clip.seams[0], a)))) : unit(Math.abs(a[0]) < 0.9 ? cross([1, 0, 0], a) : cross([0, 1, 0], a)), e2 = cross(a, e1), dc = dot(sub(kept, clip.c), a);
  const angles = [...new Set(clip.seams.map(q => { const x = Math.atan2(dot(q, e2), dot(q, e1)); return Math.round(((x % TAU) + TAU) % TAU * 1e12) / 1e12; }))].sort((p, q) => p - q);
  if (!angles.length) angles.push(0);
  const outer = angles.map(t => ({ kind: 'arc' as const, start: [clip.r * Math.cos(t), clip.r * Math.sin(t)] as XY, center: [0, 0] as XY, direction: 'ccw' as const }));
  const prism = brepFromPrismatic(prismaticFromProfile({ outer, height: size, from: 0, tag: `${id}_cyl` }), { id: `${id}_cyl` });
  const cyl = transformBrep(prism, { matrix: [e1[0], e2[0], a[0], e1[1], e2[1], a[1], e1[2], e2[2], a[2]], offset: add(clip.c, scale(a, dc - size / 2)) as Point });
  // (Only near this end: beyond a plane `back` in from it along the edge, the cylinder's far side — a whole-tool cut would
  // trim the tool's other end too, where it may lie across a seam of the body's faces.)
  if (!end) return booleanAnalytic(tool, cyl, inside ? 'intersection' : 'difference', { id: opId });
  const beyond = halfSpace(add(end.x, scale(end.out, end.back)), scale(end.out, -1), size, `${id}_near`);
  const remove = booleanAnalytic(beyond, cyl, inside ? 'difference' : 'intersection', { id: `${id}_rm` });
  return booleanAnalytic(tool, remove, 'difference', { id: opId });
}
function halfSpace(o: Point, n: Point, size: number, id: string): Brep {
  const m = unit(n), e1 = unit(Math.abs(m[0]) < 0.9 ? cross([1, 0, 0], m) : cross([0, 1, 0], m)), e2 = cross(m, e1), h = size / 2;
  const prism = brepFromPrismatic(prismaticFromProfile({ outer: [{ kind: 'line', start: [-h, -h] }, { kind: 'line', start: [h, -h] }, { kind: 'line', start: [h, h] }, { kind: 'line', start: [-h, h] }], height: size, from: 0, tag: id }), { id });
  return transformBrep(prism, { matrix: [e1[0], e2[0], m[0], e1[1], e2[1], m[1], e1[2], e2[2], m[2]], offset: [o[0], o[1], o[2]] });
}
/** A face's outward normal at x from its surface (any face). */
function sheetNormal(f: Brep['faces'][number], x: Point): Point { const s = sheetOf(f.surface as Surface, f.sense); return normalOn(s, ...invertOn(s, x)); }
/** Into the two faces at a chain piece's start (its own direction turned by each coedge's sense). */
function generalInto(first: { e: Edge; reversed: boolean }, usesOf: Map<string, Use[]>, ends: Ends): { n: Point; w: Point }[] {
  const [E0, E1] = ends(first.e), X0 = first.reversed ? E1.x : E0.x, own = first.reversed ? scale(E1.out, -1) : E0.out;
  return usesOf.get(first.e.id)!.map(u => { const n = sheetNormal(u.face, X0); return { n, w: unit(cross(n, u.sense === 'forward' ? own : scale(own, -1))) }; });
}
/** Two finished edges meeting at an inside corner of their shared face, the ball rolling round `edge` between their other faces. */
interface CornerJoin { readonly e: string; readonly shared: string; readonly edge: Edge; readonly before: string; readonly next: string }
/**
 * Whether e and o (finished, meeting at v) join round a corner (R10.3a, D92): one face shared, their other faces meeting
 * at v along an edge not finished, the corner inside the shared face (o leaves v into the side of e away from that face)
 * and that edge turning the other way to the fillet. `before` is e's other face, `next` o's.
 */
function cornerJoin(e: Edge, o: Edge, v: string, usesOf: Map<string, Use[]>, atVertex: Map<string, Edge[]>, ends: Ends, chain: ReadonlyMap<string, Edge>): CornerJoin | null {
  const fe = (usesOf.get(e.id) ?? []).map(u => u.face.id), fo = (usesOf.get(o.id) ?? []).map(u => u.face.id), shared = fe.filter(f => fo.includes(f));
  if (fe.length !== 2 || fo.length !== 2 || shared.length !== 1) return null;
  const before = fe.find(f => f !== shared[0])!, next = fo.find(f => f !== shared[0])!;
  if (before === next) return null;
  const k = (atVertex.get(v) ?? []).filter(x => x.id !== e.id && x.id !== o.id && (usesOf.get(x.id) ?? []).length === 2 && (usesOf.get(x.id) ?? []).every(u => u.face.id === before || u.face.id === next));
  if (k.length !== 1 || chain.has(k[0].id)) return null;
  // (Into each face, square to an edge at one of its ends: the edge's own direction there, as `generalInto`.)
  const into = (x: Edge, at: string) => { const [E0, E1] = ends(x), end = E0.v === at ? E0 : E1, own = end === E0 ? E0.out : scale(E1.out, -1);
    return { x: end.x, out: end.out, sides: usesOf.get(x.id)!.map(u => { const n = sheetNormal(u.face, end.x); return { n, w: unit(cross(n, u.sense === 'forward' ? own : scale(own, -1))) }; }) }; };
  const ie = into(e, v), io = into(o, v), ik = into(k[0], v), si = usesOf.get(e.id)!.findIndex(u => u.face.id === shared[0]);
  // (Not where o carries e on, nor across a smooth edge — a seam between halves of one surface — and only where o leaves
  // v clearly into the side away from the shared face.)
  if (dot(io.out, ie.out) <= -1 + 1e-9 || len(sub(ik.sides[0].n, ik.sides[1].n)) < 1e-9 || !(dot(io.out, ie.sides[si].w) < -1e-6)) return null;
  const convex = convexAt(ie.sides);
  if (convexAt(io.sides) !== convex || convexAt(ik.sides) === convex) return null;
  return { e: e.id, shared: shared[0], edge: k[0], before, next };
}
/** A group of edges as one closed loop, in order (each with whether it runs backwards), or null (open, or branching). */
function closedLoop(comp: readonly Edge[]): { e: Edge; reversed: boolean }[] | null {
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
type GeneralRingOptions = Pick<RingInput, 'closed' | 'past' | 'radii' | 'clipped' | 'shape' | 'endTangents' | 'quarterSweepContact'>
  & { readonly cornerOf: ReadonlyMap<string, CornerJoin>; readonly chamferProfile?: ChamferProfile };

/**
 * The rolling-ball (or ruled-bevel chamfer) tool of a closed loop or open chain: its faces sorted to the loop's two
 * sides (by the first edge's, then by a shared face or by the normals where consecutive edges meet), its convexity
 * from the first edge.
 */
function generalRing(body: Brep, loop: { e: Edge; reversed: boolean }[], usesOf: Map<string, Use[]>, ends: Ends,
  r: number, id: string, scaleMM: number, { cornerOf, chamferProfile, ...options }: GeneralRingOptions) {
  const normalAt = (f: Brep['faces'][number], x: Point) => { const s = sheetOf(f.surface as Surface, f.sense); return normalOn(s, ...invertOn(s, x)); };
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
      [toA, toB] = len(sub(normalAt(F, V), nA)) <= len(sub(normalAt(G, V), nA)) ? [F, G] : [G, F];
    }
    if (!A.has(toA.id)) { A.add(toA.id); sideA.push(toA); }
    if (!B.has(toB.id)) { B.add(toB.id); sideB.push(toB); }
  }
  const tolMM = 0.25 * 10 * linearToleranceMM(scaleMM), names = loop.map(l => l.e.name ?? l.e.id);
  let chamfer: RingChamfer | undefined;
  if (chamferProfile) {
    const alpha = Math.acos(Math.max(-1, Math.min(1, dot(into[0].w, into[1].w))));
    if (alpha > Math.PI - 1e-6) refuse('SELECTION', `[TANGENT_FACES] edge ${names[0]}: its faces meet tangentially; there is no corner to finish`);
    const [dA, dB] = chamferLegs(sideA[0].name, sideB[0].name, alpha, r, chamferProfile, names[0]);
    const baseA = (sideA[0].name ?? '').replace(/#\d+$/, ''), baseB = (sideB[0].name ?? '').replace(/#\d+$/, '');
    const firstIsA = chamferProfile.flip ? !(baseA <= baseB) : baseA <= baseB;
    chamfer = chamferProfile.angle !== undefined ? { dA, dB, angle: chamferProfile.angle, firstIsA } : { dA, dB };
  }
  // (The corners where the ball rolls round an edge: after which of the loop's edges, and on which side that edge stands.)
  const faceOf = new Map(body.faces.map(f => [f.id, f])), corners: CornerInput[] = [];
  for (let k = 0; k < (options.closed === false ? loop.length - 1 : loop.length); k++) {
    const c = cornerOf.get(`${loop[k].e.id}|${loop[(k + 1) % loop.length].e.id}`);
    if (!c) continue;
    const before = c.e === loop[k].e.id ? c.before : c.next, next = c.e === loop[k].e.id ? c.next : c.before;
    corners.push({ after: k, side: B.has(before) ? 'B' : 'A', shared: faceOf.get(c.shared)!, edge: c.edge.curve, before: faceOf.get(before)!, next: faceOf.get(next)! });
  }
  const { brep, report, contactFaces, sides } = ringFillet(body, {
    ...options, chamfer, loop: loop.map(l => ({ curve: l.e.curve, reversed: l.reversed })), facesOf: loop.map(l => usesOf.get(l.e.id)!.map(u => u.face.id)),
    names, sideA, sideB, start: { wA: into[0].w, wB: into[1].w }, convex, r, id, scaleMM, tolMM, corners,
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
function renumbered(brep: Brep, id: string): Brep {
  const loops = new Map(brep.loops.map(l => [l.id, l])), coedges = new Map(brep.coedges.map(c => [c.id, c])), edges = new Map(brep.edges.map(e => [e.id, e]));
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
/** Tools meeting over a face or a volume, in groups: bounding boxes overlapping in at least two directions. */
function touchingGroups(tools: Brep[]): Brep[][] {
  const tight = (b: Brep) => { const lo: Point = [Infinity, Infinity, Infinity], hi: Point = [-Infinity, -Infinity, -Infinity];
    for (const e of b.edges) for (const q of e.curve.controlPoints) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], q[k]); hi[k] = Math.max(hi[k], q[k]); }
    for (const f of b.faces) if (f.surface.kind === 'surface' && !planar(f.surface)) for (const row of f.surface.controlPoints) for (const q of row) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], q[k]); hi[k] = Math.max(hi[k], q[k]); }
    return { lo, hi }; };
  const boxes = tools.map(tight), size = Math.max(1, ...boxes.flatMap(b => [...b.lo, ...b.hi].map(Math.abs))), eps = 1e-7 * size;
  const meet = (a: { lo: Point; hi: Point }, b: { lo: Point; hi: Point }) => { const over = [0, 1, 2].map(k => Math.min(a.hi[k], b.hi[k]) - Math.max(a.lo[k], b.lo[k])); return over.every(o => o >= -eps) && over.filter(o => o > eps).length >= 2; };
  const root = tools.map((_, i) => i), find = (x: number): number => root[x] === x ? x : (root[x] = find(root[x]));
  for (let i = 0; i < tools.length; i++) for (let j = i + 1; j < tools.length; j++) if (meet(boxes[i], boxes[j])) root[find(i)] = find(j);
  const members = new Map<number, Brep[]>(); tools.forEach((t, i) => members.set(find(i), [...(members.get(find(i)) ?? []), t]));
  return [...members.values()];
}
/** Several B-reps apart from each other (or touching along lines) as one B-rep of several bodies. */
function combine(breps: Brep[], id: string): Brep {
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
function solve3(rows: Point[], b: number[]): Point | null {
  const det = dot(rows[0], cross(rows[1], rows[2]));
  if (Math.abs(det) < 1e-12) return null;
  const c0 = cross(rows[1], rows[2]), c1 = cross(rows[2], rows[0]), c2 = cross(rows[0], rows[1]);
  return scale(add(add(scale(c0, b[0]), scale(c1, b[1])), scale(c2, b[2])), 1 / det);
}

const UNIT_ORTHO_CORNER_ID = '__ortho_corner_unit__';
const UNIT_ORTHO_V_RH: Point = [-1, -1, -1];
const UNIT_ORTHO_V_LH: Point = [-1, -1, 1];
const UNIT_ORTHO_C: Point = [0, 0, 0];
const UNIT_ORTHO_OUTS_RH: readonly Point[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const UNIT_ORTHO_OUTS_LH: readonly Point[] = [[1, 0, 0], [0, 1, 0], [0, 0, -1]];
let cachedUnitOrthoCornerRH: Brep | null = null;
let cachedUnitOrthoCornerLH: Brep | null = null;
let cachedUnitBall: Brep | null = null;

function unitCornerBall(): Brep {
  if (!cachedUnitBall) {
    cachedUnitBall = revolveProfile({
      id: '__corner_unit_ball__',
      profile: [{ kind: 'arc', start: [0, -1], center: [0, 0], direction: 'ccw' }, { kind: 'line', start: [0, 1] }],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    });
  }
  return cachedUnitBall;
}

function buildCornerTool(V: Point, C: Point, outs: readonly Point[], r: number, id: string): Brep {
  const rays = [[0, 1, 2], [1, 2, 0], [2, 0, 1]].map(([i, j, k]) => { const u = unit(cross(outs[i], outs[j])); return dot(u, outs[k]) < 0 ? u : scale(u, -1); });
  const reach = 4 * (len(sub(V, C)) + r), pts: Point[] = [C, ...rays.map(u => add(C, scale(u, reach)))];
  const cone = tetrahedron(pts, `${id}.tool`);
  // The ball turned so its poles and seam lie off the corner patch: its axis square to the direction towards V (the
  // patch lies within the cone's 55° of that direction, the poles 90° from it), its seam opposite V. On the pole — the
  // corner's apex, as before — the quadrature over the trimmed domain did not converge (1e-5 of a rounded box). Tried at
  // D93, the Boolean then failed on some boxes; since R10.B it does not (D99).
  const toward = unit(sub(V, C)), any = unit(add(outs[0], scale(outs[1], 0.37))), side = unit(sub(any, scale(toward, dot(any, toward))));
  const axis = unit(cross(toward, side)), e1 = scale(toward, -1), e3 = cross(e1, axis);
  const placed = transformBrep(unitCornerBall(), {
    matrix: [r * e1[0], r * axis[0], r * e3[0], r * e1[1], r * axis[1], r * e3[1], r * e1[2], r * axis[2], r * e3[2]],
    offset: [C[0], C[1], C[2]],
  });
  return booleanAnalytic(cone, { ...placed, faces: placed.faces.map(f => Object.assign({}, f, { name: `${id}.face` })) }, 'difference', { id: `${id}_c` });
}

/**
 * The corner tool of three fillets meeting at V: the cone from the ball's centre C bounded by the planes
 * through C square to the three edges (leaving V along `outs`), capped well beyond V, less the ball.
 * Mutually orthogonal trihedral corners share cached unit right/left-handed corner templates scaled and
 * rotated into place with positive determinant so orientation, seam alignment, descriptors, and patches match.
 */
function cornerTool(V: Point, C: Point, outs: Point[], r: number, id: string): Brep {
  if (
    outs.length === 3
    && Math.abs(len(outs[0]) - 1) <= 1e-12
    && Math.abs(len(outs[1]) - 1) <= 1e-12
    && Math.abs(len(outs[2]) - 1) <= 1e-12
    && Math.abs(dot(outs[0], outs[1])) <= 1e-12
    && Math.abs(dot(outs[1], outs[2])) <= 1e-12
    && Math.abs(dot(outs[2], outs[0])) <= 1e-12
  ) {
    const expectedVC = scale(add(add(outs[0], outs[1]), outs[2]), -r);
    if (len(sub(sub(V, C), expectedVC)) <= 1e-9 * Math.max(1, r)) {
      const rh = dot(cross(outs[0], outs[1]), outs[2]) >= 0;
      const u0 = outs[0];
      const u1 = outs[1];
      const u2 = rh ? outs[2] : scale(outs[2], -1);
      const template = rh
        ? (cachedUnitOrthoCornerRH ??= buildCornerTool(UNIT_ORTHO_V_RH, UNIT_ORTHO_C, UNIT_ORTHO_OUTS_RH, 1, UNIT_ORTHO_CORNER_ID))
        : (cachedUnitOrthoCornerLH ??= buildCornerTool(UNIT_ORTHO_V_LH, UNIT_ORTHO_C, UNIT_ORTHO_OUTS_LH, 1, UNIT_ORTHO_CORNER_ID));
      const renamed = transformBrep(
        template,
        {
          matrix: [r * u0[0], r * u1[0], r * u2[0], r * u0[1], r * u1[1], r * u2[1], r * u0[2], r * u1[2], r * u2[2]],
          offset: [C[0], C[1], C[2]],
        },
        name => name.startsWith(`${UNIT_ORTHO_CORNER_ID}.`) ? `${id}${name.slice(UNIT_ORTHO_CORNER_ID.length)}` : name,
      );
      return { ...renamed, source: { ...renamed.source, id: `${id}_c` } };
    }
  }
  return buildCornerTool(V, C, outs, r, id);
}

/** A tetrahedron as a planar B-rep, faces pointing out. */
function tetrahedron(p: Point[], name: string): Brep {
  const faces = [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]].map(f => {
    const opposite = p[[0, 1, 2, 3].find(i => !f.includes(i))!], n = cross(sub(p[f[1]], p[f[0]]), sub(p[f[2]], p[f[0]]));
    return dot(n, sub(opposite, p[f[0]])) > 0 ? [f[0], f[2], f[1]] : f;
  });
  const plane = (ids: number[]) => {
    const q = ids.map(i => p[i]), n = unit(cross(sub(q[1], q[0]), sub(q[2], q[0]))), e1 = unit(sub(q[1], q[0])), e2 = cross(n, e1);
    const uv = q.map(x => [dot(sub(x, q[0]), e1), dot(sub(x, q[0]), e2)]), pad = 1 + Math.max(...uv.flat().map(Math.abs));
    const at = (u: number, v: number): Point => add(q[0], add(scale(e1, u), scale(e2, v)));
    return { kind: 'surface' as const, id: 'tf', degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1], controlPoints: [[at(-pad, -pad), at(-pad, pad)], [at(pad, -pad), at(pad, pad)]], weights: [[1, 1], [1, 1]] };
  };
  const edgeIds = new Map<string, { id: string; v: [number, number] }>();
  const use = (i: number, j: number) => { const k = i < j ? `${i}-${j}` : `${j}-${i}`; let e = edgeIds.get(k); if (!e) { e = { id: 'te' + edgeIds.size, v: i < j ? [i, j] : [j, i] }; edgeIds.set(k, e); } return { edge: e.id, sense: (e.v[0] === i ? 'forward' : 'reversed') as 'forward' | 'reversed' }; };
  const faceInputs = faces.map((ids, fi) => {
    const surface = plane(ids);
    const analytic = planeDescriptorFromBilinear(surface, 'forward');
    return { id: 'tf' + fi, name, surface, sense: 'forward' as const, analytic, loops: [{ kind: 'outer' as const, uses: ids.map((v, k) => use(v, ids[(k + 1) % 3])) }] };
  });
  return buildBrep({ source: { family: 'corner-tool', id: 'corner' }, vertices: p.map((x, i) => ({ id: 'tv' + i, point: x })),
    edges: [...edgeIds.values()].map(e => ({ id: e.id, curve: lineCurve(e.id, p[e.v[0]], p[e.v[1]]), vertices: ['tv' + e.v[0], 'tv' + e.v[1]] as [string, string] })),
    bodies: [{ id: 'corner', kind: 'solid', shells: [{ id: 's', closed: true, faces: faceInputs }] }] });
}

/**
 * Tool faces: the finishing surface is `${id}.face`, the rest (outside the body, or inside it) `${id}.tool`.
 * The finishing face is the one through `marker` (a point of the fillet arc or chamfer line), or with no
 * marker the one that is neither a plane nor a cylinder (a revolved fillet or chamfer).
 */
function named(tool: Brep, id: string, marker: Point | null): Brep {
  const off = (f: Brep['faces'][number]) => {
    const g = faceGeometry(f);
    if (!marker) return g.kind === 'other' ? 0 : Infinity;
    if (g.kind === 'plane') return Math.abs(dot(g.n, sub(marker, g.o)));
    if (g.kind === 'cylinder') { const d = sub(marker, g.c); return Math.abs(len(sub(d, scale(g.a, dot(d, g.a)))) - g.r); }
    return Infinity;
  };
  const d = tool.faces.map(off), least = Math.min(...d), size = Math.max(1, ...tool.vertices.flatMap(v => v.point.map(Math.abs)));
  // (A full turn is two halves: both are the finishing surface.)
  return { ...tool, faces: tool.faces.map((f, i) => ({ ...f, name: d[i] <= least + 1e-9 * size ? `${id}.face` : `${id}.tool` })) };
}

function straightTool(e: Brep['edges'][number], uses: Use[], P: Point, Q: Point, reach: number[], size: number, kind: EdgeFinishKind, id: string, trim: number[] = [0, 0], chamfer?: ChamferProfile, cliff?: StraightCliffPlan): { brep: Brep; convex: boolean } {
  const along = unit(sub(Q, P)), sides = intoFaces(e, uses, P, along), L = len(sub(Q, P));
  if (dot(sides[0].w, sides[1].w) < -1 + 1e-9) refuseFillet('TANGENT_FACES', `edge ${e.name}: its faces meet tangentially; there is no corner to finish`);
  const u = cliff ? cliff.u : sides[0].w, v = cliff ? cliff.v : unit(sub(sides[1].w, scale(u, dot(sides[1].w, u)))), z = cross(u, v);
  const to2 = (w: Point): XY => [dot(w, u), dot(w, v)];
  const alpha = Math.acos(Math.max(-1, Math.min(1, dot(sides[0].w, sides[1].w))));
  const [t1, t2] = cliff
    ? [cliff.result.wideContact, cliff.result.wideContact] as [number, number]
    : kind === 'chamfer'
      ? chamferLegs(uses[0].face.name, uses[1].face.name, alpha, size, chamfer, e.name ?? e.id)
      : (() => { const t0 = finishSize(sides, size, kind); return [t0, t0] as [number, number]; })();
  const t = Math.max(t1, t2), g = cliff ? cliff.result.growth : Math.max(t, size) * 0.5;
  const profile = cliff ? cliff.result.profile : cornerProfile([0, 0], to2(sides[0].w), to2(sides[1].w), kind === 'chamfer' ? t1 : size, kind, g, e.name ?? e.id, kind === 'chamfer' ? t2 : undefined);
  // The section's extent past each end: enough to clear a cap face leaning back over the tool.
  // (A corner blend takes over the last stretch before a vertex: there the tool is cut back by `trim`.)
  const extent = (t + 2 * g) * 2, zq = dot(sub(Q, P), z), ext0 = reach[0] * extent - trim[0], ext1 = reach[1] * extent - trim[1];
  const [z0, z1] = zq > 0 ? [-ext0, L + ext1] : [-L - ext1, ext0];
  const prism = brepFromPrismatic(prismaticFromProfile({ outer: profile, height: z1 - z0, from: z0, tag: `${id}_t`, ...(cliff ? { sideTags: { outer: cliff.result.tags } } : {}) }), { id: `${id}_t` });
  const tool = transformBrep(prism, { matrix: [u[0], v[0], z[0], u[1], v[1], z[1], u[2], v[2], z[2]], offset: [P[0], P[1], P[2]] });
  if (cliff) return { brep: byTag(tool, id), convex: convexAt(sides) };
  // A point of the finishing surface: midpoint of the chamfer bevel, or on the bisector for a fillet arc.
  const midAlong = add(P, scale(along, trim[0] + (L - trim[0] - trim[1]) / 2));
  const marker = kind === 'chamfer'
    ? add(midAlong, scale(add(scale(sides[0].w, t1), scale(sides[1].w, t2)), 0.5))
    : add(midAlong, scale(unit(add(sides[0].w, sides[1].w)), size / Math.sin(alpha / 2) - size));
  return { brep: named(tool, id, marker), convex: convexAt(sides) };
}

/** Which closed form finishes the edge: two planes, the translational or coaxial pair, or a plane and a cylinder square to it. */
function pairOf(e: Brep['edges'][number], uses: Use[], straight: boolean, kind: EdgeFinishKind, tol: number, soft = false): 'planes' | 'translational' | 'plane-cylinder' | 'coaxial' | 'general' {
  const gs = uses.map(u => u.geometry), none = (detail: string) => soft ? 'general' as const : refuseFillet('NOT_ANALYTIC_PAIR', detail);
  if (straight) {
    if (gs.every(g => g.kind === 'plane')) return 'planes';
    const p = e.curve.controlPoints, d = unit(sub(p[p.length - 1] as Point, p[0] as Point));
    if (!gs.every(g => g.kind === 'plane' ? Math.abs(dot(g.n, d)) < 1e-9 : g.kind === 'cylinder' && len(cross(g.a, d)) < 1e-9)) return none(`edge ${e.name}: its faces do not both run along it (planes along the edge, cylinders with their axis along it), and its chain is not closed; open general chains arrive with R10.2b`);
    return 'translational';
  }
  const k = circleOf(e.curve);
  if (!k) return none(`edge ${e.name}: the edge is neither a line nor a circle, and its chain is not closed; open general chains arrive with R10.2b`);
  const pl = gs.find(g => g.kind === 'plane') as Extract<FaceGeometry, { kind: 'plane' }> | undefined, cy = gs.find(g => g.kind === 'cylinder') as Extract<FaceGeometry, { kind: 'cylinder' }> | undefined;
  if (pl && cy && Math.abs(Math.abs(dot(cy.a, pl.n)) - 1) <= 1e-9 && Math.abs(k.r - cy.r) <= 1e3 * tol) return 'plane-cylinder';
  const axis = unit(cross(k.e1, k.e2)), onAxis = (c: Point, a: Point) => len(cross(a, axis)) < 1e-9 && len(cross(sub(c, k.c), axis)) <= 1e3 * tol;
  const coaxial = gs.every(g => g.kind === 'plane' ? Math.abs(dot(g.n, axis)) > 1 - 1e-9 : g.kind === 'cylinder' ? onAxis(g.c, g.a) : g.kind === 'revolution' && onAxis(g.R.c, g.R.a));
  if (!coaxial) return none(`edge ${e.name}: its faces are not surfaces of revolution about the circle's axis, and its chain is not closed; open general chains arrive with R10.2b`);
  return 'coaxial';
}
/** The tool's faces named by the section's tags: the fillet arc's `${id}.face`, every other `${id}.tool`. */
function byTag(tool: Brep, id: string): Brep {
  return { ...tool, faces: tool.faces.map(f => ({ ...f, name: f.name?.includes('.side[f]') ? `${id}.face` : `${id}.tool` })) };
}

/** R10.1 (a): a straight edge between planes along it and cylinders with their axis along it — the section across, extruded. */
function translationalTool(body: Brep, e: Brep['edges'][number], uses: Use[], P: Point, Q: Point, reach: number[], size: number, kind: EdgeFinishKind, id: string, scaleMM: number, chamfer?: ChamferProfile): { brep: Brep; convex: boolean } {
  const along = unit(sub(Q, P)), L = len(sub(Q, P)), sides = intoFaces(e, uses, P, along);
  const u = sides[0].w, across = sub(sides[1].w, scale(u, dot(sides[1].w, u)));
  if (len(across) < 1e-12) refuseFillet('TANGENT_FACES', `edge ${e.name}: its faces meet tangentially; there is no corner to finish`);
  const v = unit(across), z = cross(u, v), to2v = (w: Point): XY => [dot(w, u), dot(w, v)];
  const sec: SectionSide[] = uses.map((us, k) => {
    const g = us.geometry, w = to2v(sides[k].w), n = to2v(sides[k].n);
    return { curve: g.kind === 'cylinder' ? { kind: 'circle', c: to2v(sub(g.c, P)), r: g.r } : { kind: 'line', p: [0, 0], d: w }, w, n };
  });
  let fs: ReturnType<typeof filletSection>;
  let label: string;
  if (kind === 'chamfer') {
    const alpha = Math.acos(Math.max(-1, Math.min(1, dot(sides[0].w, sides[1].w))));
    const [d1, d2] = chamferLegs(uses[0].face.name, uses[1].face.name, alpha, size, chamfer, e.name ?? e.id);
    fs = chamferSection([0, 0], sec[0], sec[1], d1, d2, Math.max(d1, d2) * 0.5, e.name ?? e.id, scaleMM);
    label = `a chamfer of ${Math.max(d1, d2)} mm`;
  } else {
    fs = filletSection([0, 0], sec[0], sec[1], size, size * 0.5, e.name ?? e.id, scaleMM);
    label = `a fillet of ${size} mm`;
  }
  fitsFaces(body, e, uses, { kind: 'straight', P, d: along, u, v, L }, sec, [0, 0], fs.contacts, label, scaleMM, fs.convex);
  // Past each end, as a straight edge's tool.
  const t = Math.max(...fs.contacts.map(c => Math.hypot(c[0], c[1]))), extent = (t + 2 * fs.g) * 2, zq = dot(sub(Q, P), z);
  const [z0, z1] = zq > 0 ? [-reach[0] * extent, L + reach[1] * extent] : [-L - reach[1] * extent, reach[0] * extent];
  const prism = brepFromPrismatic(prismaticFromProfile({ outer: fs.profile, height: z1 - z0, from: z0, tag: `${id}_t`, sideTags: { outer: fs.tags } }), { id: `${id}_t` });
  const tool = transformBrep(prism, { matrix: [u[0], v[0], z[0], u[1], v[1], z[1], u[2], v[2], z[2]], offset: [P[0], P[1], P[2]] });
  return { brep: byTag(tool, id), convex: fs.convex };
}

/** The least ρ (first coordinate) of a closed profile of lines and arcs: its points, and each arc's leftmost point when it passes it. */
function leastRho(profile: readonly ProfileSegmentInput[]): number {
  let least = Infinity;
  profile.forEach((s, i) => {
    least = Math.min(least, s.start[0]);
    if (s.kind !== 'arc') return;
    const end = profile[(i + 1) % profile.length].start, c = s.center, r = Math.hypot(s.start[0] - c[0], s.start[1] - c[1]);
    const a0 = Math.atan2(s.start[1] - c[1], s.start[0] - c[0]), a1 = Math.atan2(end[1] - c[1], end[0] - c[0]);
    // The sweep from a0 to a1 the arc's way; whether it passes the angle π (pointing to −ρ).
    const sweep = s.direction === 'ccw' ? ((a1 - a0) % TAU + TAU) % TAU : ((a0 - a1) % TAU + TAU) % TAU, to = s.direction === 'ccw' ? ((Math.PI - a0) % TAU + TAU) % TAU : ((a0 - Math.PI) % TAU + TAU) % TAU;
    if (to <= sweep) least = Math.min(least, c[0] - r);
  });
  return least;
}

/** Admit only the small-cap rim of one solid frustum, independent of the detected profile axis's sign. */
function coneTopChamfer(body: Brep, e: Brep['edges'][number], uses: Use[], P: Point, fullCircle: boolean, sides: { n: Point; w: Point }[], tol: number, scaleMM: number): void {
  const scope = () => refuse('CAPABILITY', `[CONE_TOP_CHAMFER_SCOPE] edge ${e.name}: only a convex full-circle small-cap rim of one solid conical frustum is supported`);
  const cap = uses.find(u => u.geometry.kind === 'plane'), cone = uses.find(u => u.geometry.kind === 'revolution');
  if (!fullCircle || !cap || !cone || cap.geometry.kind !== 'plane' || cone.geometry.kind !== 'revolution' || cone.geometry.R.profile.kind !== 'line' || !convexAt(sides)) return scope();
  if (body.bodies.length !== 1 || body.bodies[0].kind !== 'solid' || body.bodies[0].shells.length !== 1 || body.shells.length !== 1 || !body.shells[0].closed || body.loops.some(l => l.kind !== 'outer') || body.faces.some(f => f.loops.length !== 1)) return scope();
  const circle = circleOf(e.curve)!, n = cap.geometry.n, centre = circle.c, er = unit(sub(P, centre)), R = circle.r, margin = 1e3 * tol;
  const wc = sides[uses.indexOf(cone)].w, wp = sides[uses.indexOf(cap)].w, nc = normalOf(cone.geometry, P)!;
  if (!(dot(nc, er) > 1e-9 && dot(nc, n) > 1e-9 && dot(wc, n) < -1e-9 && dot(wc, er) > 1e-9 && dot(wp, er) < -1 + 1e-9)) return scope();
  const ends = (g: Extract<Geo, { kind: 'revolution' }>): XY[] => g.R.profile.kind === 'line' ? [g.R.profile.p, g.R.profile.q].map(p => [p[0], dot(sub(add(g.R.c, scale(g.R.a, p[1])), centre), n)] as XY).sort((a, b) => b[1] - a[1]) : [];
  const [top, bottom] = ends(cone.geometry);
  if (!(Math.abs(top[0] - R) <= margin && Math.abs(top[1]) <= margin && bottom[0] > R + margin && bottom[1] < -margin)) return scope();
  let wallAngle = 0;
  const capAngle = [0, 0], edgeById = new Map(body.edges.map(x => [x.id, x])), loopById = new Map(body.loops.map(x => [x.id, x])), coedgeById = new Map(body.coedges.map(x => [x.id, x]));
  for (const face of body.faces) {
    const g = geoOf(face, scaleMM);
    if (g.kind === 'revolution') {
      const ep = ends(g);
      if (ep.length !== 2 || !g.R.patch || len(cross(g.R.a, n)) > 1e-9 || len(cross(sub(g.R.c, centre), n)) > margin || ep.some((p, i) => Math.abs(p[0] - [top, bottom][i][0]) > margin || Math.abs(p[1] - [top, bottom][i][1]) > margin) || !(dot(normalOf(g, P)!, er) > 0)) return scope();
      wallAngle += g.R.patch.span;
      continue;
    }
    if (g.kind !== 'plane') return scope();
    const h = dot(sub(g.o, centre), n), k = Math.abs(h) <= margin ? 0 : Math.abs(h - bottom[1]) <= margin ? 1 : -1;
    if (k < 0 || dot(g.n, n) * (k === 0 ? 1 : -1) < 1 - 1e-9) return scope();
    const radius = k === 0 ? R : bottom[0], c = add(centre, scale(n, k === 0 ? 0 : bottom[1]));
    // A disk may have several plane patches. Its only outer boundary is the full rim;
    // shared straight seams must pass through the axis, never form a chord or a bore.
    for (const cid of loopById.get(face.loops[0])!.coedges) {
      const edge = edgeById.get(coedgeById.get(cid)!.edge)!, arc = circleOf(edge.curve);
      if (arc) {
        if (len(sub(arc.c, c)) > margin || Math.abs(arc.r - radius) > margin || len(cross(unit(cross(arc.e1, arc.e2)), n)) > 1e-9) return scope();
        capAngle[k] += arc.spans.reduce((sum, s) => sum + s.phi, 0);
      } else {
        const ps = edge.curve.controlPoints;
        if (edge.curve.degree !== 1 || ps.length !== 2 || ps.some(p => Math.abs(dot(sub(p, c), n)) > margin || len(sub(p, c)) > radius + margin) || len(cross(sub(ps[0], c), sub(ps[1], c))) > margin * radius) return scope();
      }
    }
  }
  if (Math.abs(wallAngle - TAU) > 1e-9 || capAngle.some(a => Math.abs(a - TAU) > 1e-9) || body.vertices.some(v => dot(sub(v.point, centre), n) > margin || dot(sub(v.point, centre), n) < bottom[1] - margin)) return scope();
}

/** Build a vertical backing prism extruded from a supporting planar face's outer boundary (SolidCraft #30516). */
function buildSupportOutlinePrism(
  body: Brep,
  face: BrepFace,
  planeGeo: Extract<Geo, { kind: 'plane' }>,
  extDown: number,
  extUp: number,
  tag: string,
): Brep | null {
  const outerLoop = body.loops.find(l => l.face === face.id && l.kind === 'outer');
  if (!outerLoop || outerLoop.coedges.length < 2) return null;

  const coedgeById = new Map<string, Brep['coedges'][number]>();
  for (let i = 0; i < body.coedges.length; i++) coedgeById.set(body.coedges[i].id, body.coedges[i]);
  const edgeById = new Map<string, Brep['edges'][number]>();
  for (let i = 0; i < body.edges.length; i++) edgeById.set(body.edges[i].id, body.edges[i]);

  const n = unit(planeGeo.n);
  const ref: Point = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const uAxis = unit(cross(ref, n));
  const vAxis = cross(n, uAxis);
  const o = planeGeo.o;
  const project2 = (p: Point): XY => {
    const d = sub(p, o);
    return [dot(d, uAxis), dot(d, vAxis)];
  };

  const segments: ProfileSegmentInput[] = [];
  for (let i = 0; i < outerLoop.coedges.length; i++) {
    const co = coedgeById.get(outerLoop.coedges[i]);
    if (!co) return null;
    const edge = edgeById.get(co.edge);
    if (!edge) return null;
    const [t0, t1] = curveDomain(edge.curve);
    const pStart = evaluateCurve(edge.curve, co.sense === 'forward' ? t0 : t1);
    const pEnd = evaluateCurve(edge.curve, co.sense === 'forward' ? t1 : t0);
    if (isStraightCurve(edge.curve)) {
      segments.push({ kind: 'line', start: project2(pStart) });
      continue;
    }
    const circ = circleOf(edge.curve);
    if (!circ) return null;
    const circAxis = unit(cross(circ.e1, circ.e2));
    if (len(cross(circAxis, n)) > 1e-6) return null;
    const pMid = evaluateCurve(edge.curve, 0.5 * (t0 + t1));
    const s2 = project2(pStart);
    const m2 = project2(pMid);
    const e2 = project2(pEnd);
    const c2 = project2(circ.c);
    const a0 = Math.atan2(s2[1] - c2[1], s2[0] - c2[0]);
    const aMid = Math.atan2(m2[1] - c2[1], m2[0] - c2[0]);
    const a1 = Math.atan2(e2[1] - c2[1], e2[0] - c2[0]);
    const ccwMid = ((aMid - a0) % TAU + TAU) % TAU;
    const ccwEnd = ((a1 - a0) % TAU + TAU) % TAU;
    const direction = ccwMid > 0 && ccwMid < (ccwEnd > 1e-9 ? ccwEnd : TAU) ? 'ccw' : 'cw';
    segments.push({ kind: 'arc', start: s2, center: c2, direction });
  }

  try {
    const prism = prismaticFromProfile({
      outer: segments,
      from: -extDown,
      height: extDown + extUp,
      tag,
    });
    const localBrep = brepFromPrismatic(prism);
    return transformBrep(localBrep, {
      matrix: [uAxis[0], vAxis[0], n[0], uAxis[1], vAxis[1], n[1], uAxis[2], vAxis[2], n[2]],
      offset: [o[0], o[1], o[2]],
    });
  } catch {
    return null;
  }
}

/** R10.1 (b): a circular edge between surfaces of revolution about its axis — the meridian section, revolved. */
function coaxialTool(body: Brep, e: Brep['edges'][number], uses: Use[], P: Point, Q: Point, reach: number[], size: number, kind: EdgeFinishKind, id: string, tol: number, scaleMM: number, fullCircle: boolean, chamfer?: ChamferProfile): { brep: Brep; convex: boolean } {
  const circle = circleOf(e.curve)!, axis0 = unit(cross(circle.e1, circle.e2)), centre = circle.c;
  const off = (x: Point) => { const d = sub(x, centre); return sub(d, scale(axis0, dot(d, axis0))); };
  const [t0, t1] = curveDomain(e.curve), travel = unit(sub(evaluateCurve(e.curve, t0 + 1e-6 * (t1 - t0)), P));
  const er0 = unit(off(P)), axis = dot(cross(er0, axis0), travel) > 0 ? axis0 : scale(axis0, -1), et0 = cross(er0, axis);
  const angleOf = (x: Point) => { const r = unit(off(x)); return ((Math.atan2(dot(r, et0), dot(r, er0)) % TAU) + TAU) % TAU; };
  const closed = len(sub(Q, P)) <= tol;
  let sweep = closed ? TAU : angleOf(Q);
  if (!closed && sweep <= 1e-12) sweep = TAU;
  const sides = intoFaces(e, uses, P, travel), R = len(off(P)), X: XY = [R, 0];
  const to2v = (w: Point): XY => [dot(w, er0), dot(w, axis)];
  const mer = (x: Point): XY => { const d = sub(x, centre), h = dot(d, axis); return [len(sub(d, scale(axis, h))), h]; };
  const sec: SectionSide[] = uses.map((us, k) => {
    const g = us.geometry, w = to2v(sides[k].w), n = to2v(sides[k].n);
    if (g.kind === 'revolution' && g.R.profile.kind === 'arc') {
      // The profile's circle in this edge's meridian (its centre placed in the meridian through P).
      const pc = g.R.profile.c, C3 = add(add(g.R.c, scale(g.R.a, pc[1])), scale(er0, pc[0]));
      return { curve: { kind: 'circle', c: mer(C3), r: g.R.profile.r }, w, n };
    }
    return { curve: { kind: 'line', p: X, d: w }, w, n };
  });
  // Grown outside the corner, but never across the axis (only the profile turns: the ball's far side may cross it).
  let fs: Pick<ReturnType<typeof filletSection>, 'profile' | 'tags' | 'contacts' | 'convex' | 'g'>;
  if (kind === 'chamfer') {
    const planeUse = uses.find(u => u.geometry.kind === 'plane');
    const coneUse = uses.find(u => u.geometry.kind === 'revolution' && u.geometry.R.profile.kind === 'line'
      && Math.abs(u.geometry.R.profile.q[0] - u.geometry.R.profile.p[0]) > tol
      && Math.abs(u.geometry.R.profile.q[1] - u.geometry.R.profile.p[1]) > tol);
    const isPlaneCone = !!(planeUse && coneUse);
    // Pointed cone base rim (apex r === 0, single planar cap, convex full-circle rim) uses the general coaxial chamfer path (#30778).
    const isPointedConeBase = isPlaneCone && fullCircle && convexAt(sides) && coneUse.geometry.kind === 'revolution'
      && coneUse.geometry.R.profile.kind === 'line'
      && Math.min(coneUse.geometry.R.profile.p[0], coneUse.geometry.R.profile.q[0]) <= 1e3 * tol;
    if (isPlaneCone && !isPointedConeBase) {
      coneTopChamfer(body, e, uses, P, fullCircle, sides, tol, scaleMM);
      const tooLarge = () => refuse('PARAMETER', `[CONE_TOP_CHAMFER_SIZE] edge ${e.name}: the distance must stay strictly inside both faces and away from the axis`);
      if (!(Number.isFinite(size) && size > 0)) return tooLarge();
      const alpha = Math.acos(Math.max(-1, Math.min(1, sec[0].w[0] * sec[1].w[0] + sec[0].w[1] * sec[1].w[1])));
      const [d0, d1] = chamferLegs(uses[0].face.name, uses[1].face.name, alpha, size, chamfer, e.name ?? e.id);
      if (!(Number.isFinite(d0) && d0 > 0 && Number.isFinite(d1) && d1 > 0)) return tooLarge();
      const legs = [d0, d1] as const;
      const contacts = sec.map((s, k) => [R + legs[k] * s.w[0], legs[k] * s.w[1]] as XY) as [XY, XY], ch: Chart = { kind: 'circle', c: centre, a: axis, er0, et0, sweep };
      if (contacts.some(c => c[0] <= 1e-9 * R)) return tooLarge();
      sec.forEach((s, k) => {
        const need = acrossOf(s, X, contacts[k]), limit = trueReach(body, uses[k].face.id, e, ch, s, X, scaleMM, true, { smooth: Infinity });
        if (!(need < limit - 1e-6 * scaleMM)) tooLarge();
      });
      let g = Math.max(d0, d1) * 0.5, profile = cornerProfile(X, sec[0].w, sec[1].w, d0, kind, g, e.name ?? e.id, d1);
      for (let k = 0; k < 8 && leastRho(profile) < -1e-9 * R; k++) { g /= 2; profile = cornerProfile(X, sec[0].w, sec[1].w, d0, kind, g, e.name ?? e.id, d1); }
      if (leastRho(profile) <= 1e-9 * R) return tooLarge();
      fs = { profile, tags: ['t0', 't1', 't2', 't3', 'f'], contacts, convex: true, g };
    } else {
      const alpha = Math.acos(Math.max(-1, Math.min(1, sec[0].w[0] * sec[1].w[0] + sec[0].w[1] * sec[1].w[1])));
      const [d0, d1] = chamferLegs(uses[0].face.name, uses[1].face.name, alpha, size, chamfer, e.name ?? e.id);
      let g = Math.max(d0, d1) * 0.5;
      fs = chamferSection(X, sec[0], sec[1], d0, d1, g, e.name ?? e.id, scaleMM);
      for (let k = 0; k < 8 && leastRho(fs.profile) < -1e-9 * R; k++) {
        g = fs.g / 2;
        fs = chamferSection(X, sec[0], sec[1], d0, d1, g, e.name ?? e.id, scaleMM);
      }
      if (fs.contacts.some(c => c[0] <= 1e-9 * R) || leastRho(fs.profile) < -1e-9 * R) {
        refuse('PARAMETER', `edge ${e.name}: the chamfer reaches the axis`);
      }
    }
  } else {
    fs = filletSection(X, sec[0], sec[1], size, size * 0.5, e.name ?? e.id, scaleMM);
    for (let k = 0; k < 8 && leastRho(fs.profile) < -1e-9 * R; k++) fs = filletSection(X, sec[0], sec[1], size, fs.g / 2, e.name ?? e.id, scaleMM);
    if (leastRho(fs.profile) < -1e-9 * R) refuse('PARAMETER', `edge ${e.name}: the fillet reaches the axis`);
  }
  const circleChart: Chart = { kind: 'circle', c: centre, a: axis, er0, et0, sweep };
  const supportTurnAwayIdx = kind === 'fillet' && closed && !fs.convex
    ? concaveSupportTurnAwayIndex(body, e, uses, circleChart, sec, X, fs.contacts, scaleMM)
    : -1;
  if (supportTurnAwayIdx < 0) {
    fitsFaces(body, e, uses, circleChart, sec, X, fs.contacts, `a ${kind} of ${size} mm`, scaleMM, fs.convex);
  }
  // Snap points within rounding of the axis onto it.
  const snap = (x: XY): XY => [Math.abs(x[0]) <= 1e-9 * R ? 0 : x[0], x[1]];
  const profile = fs.profile.map(s => s.kind === 'arc' ? Object.assign({}, s, { start: snap(s.start as XY), center: snap(s.center as XY) }) : Object.assign({}, s, { start: snap(s.start as XY) })) as ProfileSegmentInput[];
  let t = 0;
  for (let i = 0; i < fs.contacts.length; i++) {
    const d = Math.hypot(fs.contacts[i][0] - X[0], fs.contacts[i][1] - X[1]);
    if (d > t) t = d;
  }
  const extent = (t + 2 * fs.g) * 2 / R;
  const back = closed ? 0 : reach[0] * extent, on = closed ? 0 : reach[1] * extent;
  const total = Math.min(TAU, sweep + back + on), start = total >= TAU ? 0 : back;
  const c0 = Math.cos(-start), s0 = Math.sin(-start), erS = add(scale(er0, c0), scale(et0, s0)), etS = cross(erS, axis);
  const turned = revolveProfile({ id: `${id}_t`, profile, axis: { origin: [0, 0], direction: [0, 1] }, angle: total * 180 / Math.PI, sideTags: fs.tags });
  const tool = transformBrep(turned, { matrix: [erS[0], axis[0], etS[0], erS[1], axis[1], etS[1], erS[2], axis[2], etS[2]], offset: [centre[0], centre[1], centre[2]] });
  const taggedTool = byTag(tool, id);
  if (supportTurnAwayIdx >= 0) {
    const flatUse = uses[supportTurnAwayIdx];
    const ext = size + 2 * fs.g + 1;
    const supportPrism = flatUse.geometry.kind === 'plane'
      ? buildSupportOutlinePrism(body, flatUse.face, flatUse.geometry, ext, ext, `${id}_support`)
      : null;
    if (supportPrism) {
      try {
        const trimmed = booleanAnalytic(taggedTool, supportPrism, 'intersection');
        if (checkBrep(trimmed).valid) {
          return { brep: trimmed, convex: fs.convex };
        }
      } catch {
        // Fall through to canonical RADIUS_EXCEEDS_FACE refusal below.
      }
    }
    fitsFaces(body, e, uses, circleChart, sec, X, fs.contacts, `a ${kind} of ${size} mm`, scaleMM, fs.convex);
  }
  return { brep: taggedTool, convex: fs.convex };
}

/** The original straight inlet of the bounded four-piece annular Exact Sweep, read from native loops and carriers. */
function perpendicularSweepInletWall(body: Brep, edge: Edge, uses: Use[], closed: boolean, scaleMM: number) {
  if (!closed || body.source.family !== 'sweep-curve' || body.faces.length !== 18 || body.loops.length !== 20
    || body.coedges.length !== 72 || body.edges.length !== 36 || body.vertices.length !== 20
    || body.bodies.length !== 1 || body.shells.length !== 1 || !body.shells[0].closed) return;
  const cap = uses.find(use => use.geometry.kind === 'plane'), wall = uses.find(use => use.geometry.kind === 'cylinder');
  if (!cap || cap.face.name !== `${body.source.id}.start` || cap.face.loops.length !== 2 || wall?.geometry.kind !== 'cylinder'
    || wall.geometry.out !== -1 || cap.geometry.kind !== 'plane' || cap.face.surface.kind !== 'surface') return;
  const cylinder = wall.geometry, plane = cap.geometry, roundoff = 512 * Number.EPSILON * Math.max(1, scaleMM);
  if (len(cross(plane.n, cylinder.a)) * cylinder.r > roundoff) return;
  const loops = cap.face.loops.map(id => body.loops.find(loop => loop.id === id));
  const inner = loops.find(loop => loop?.kind === 'inner'), outer = loops.find(loop => loop?.kind === 'outer');
  if (!inner || !outer || inner.coedges.length !== 2 || outer.coedges.length !== 2
    || !inner.coedges.some(id => body.coedges.find(use => use.id === id)?.edge === edge.id)) return;
  const circle = circleOf(edge.curve);
  if (!circle || Math.abs(circle.r - cylinder.r) > roundoff
    || len(cross(sub(circle.c, cylinder.c), cylinder.a)) > roundoff
    || cap.face.surface.controlPoints.flat().some(point => Math.abs(dot(sub(point, circle.c), plane.n)) > roundoff)) return;
  const ring = (loop: NonNullable<typeof inner>, expectedOut: 1 | -1) => {
    const halves = loop.coedges.map(id => {
      const use = body.coedges.find(use => use.id === id), edge = use && body.edges.find(edge => edge.id === use.edge);
      if (!use || !edge || edge.curve.degree !== 2 || edge.curve.controlPoints.length !== 5) return;
      const arc = circleOf(edge.curve), peers = body.coedges.filter(peer => peer.edge === edge.id && peer.id !== use.id);
      const peer = peers.length === 1 && body.faces.find(face => face.loops.includes(peers[0].loop));
      if (!arc || !peer || use.twin !== peers[0].id || peers[0].twin !== use.id || use.sense === peers[0].sense) return;
      const support = faceGeometry(peer, scaleMM);
      if (support.kind !== 'cylinder' || support.out !== expectedOut || Math.abs(support.r - arc.r) > roundoff
        || len(cross(support.a, cylinder.a)) * arc.r > roundoff || len(cross(sub(support.c, circle.c), cylinder.a)) > roundoff
        || len(sub(arc.c, circle.c)) > roundoff || Math.abs(arc.spans.reduce((sum, span) => sum + span.phi, 0) - Math.PI) > 512 * Number.EPSILON) return;
      const [a, b] = curveDomain(edge.curve), start = evaluateCurve(edge.curve, a), end = evaluateCurve(edge.curve, b);
      if (len(sub(add(start, end), scale(circle.c, 2))) > roundoff) return;
      return { radius: arc.r, middle: evaluateCurve(edge.curve, (a + b) / 2) };
    });
    if (!halves[0] || !halves[1] || Math.abs(halves[0].radius - halves[1].radius) > roundoff
      || len(sub(add(halves[0].middle, halves[1].middle), scale(circle.c, 2))) > roundoff) return;
    return halves[0].radius;
  };
  const bore = ring(inner, -1), outside = ring(outer, 1);
  if (bore === undefined || outside === undefined || Math.abs(bore - cylinder.r) > roundoff || !(outside > bore)) return;
  return { width: outside - bore, margin: Math.max(10 * linearToleranceMM(scaleMM), 2 * roundoff) };
}

function arcTool(body: Brep, e: Brep['edges'][number], uses: Use[], P: Point, Q: Point, reach: number[], size: number, kind: EdgeFinishKind, id: string, tol: number, scaleMM: number, chamfer?: ChamferProfile, allowCliff = false, geom?: (fid: string) => Geo): { brep: Brep; convex: boolean } {
  const wall = uses.find(u => u.geometry.kind === 'cylinder')!;
  const cyl = wall.geometry as Extract<FaceGeometry, { kind: 'cylinder' }>;
  // The circle's centre on the axis; the radial direction at the start; the axis oriented so that
  // radial × axis is the edge's direction of travel there (the revolve's frame is right-handed).
  const centre = add(cyl.c, scale(cyl.a, dot(sub(P, cyl.c), cyl.a))), radial = (x: Point) => unit(sub(sub(x, centre), scale(cyl.a, dot(sub(x, centre), cyl.a))));
  const [t0, t1] = curveDomain(e.curve), travel = unit(sub(evaluateCurve(e.curve, t0 + 1e-6 * (t1 - t0)), P));
  const er0 = radial(P), axis = dot(cross(er0, cyl.a), travel) > 0 ? cyl.a : scale(cyl.a, -1), et0 = cross(er0, axis);
  const angleOf = (x: Point) => { const r = radial(x); return ((Math.atan2(dot(r, et0), dot(r, er0)) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI); };
  const closed = len(sub(Q, P)) <= tol;
  let sweep = closed ? 2 * Math.PI : angleOf(Q);
  if (!closed && sweep <= 1e-12) sweep = 2 * Math.PI;
  const sides = intoFaces(e, uses, P, travel), R = len(sub(sub(P, centre), scale(axis, dot(sub(P, centre), axis))));
  const to2 = (w: Point): XY => [dot(w, er0), dot(w, axis)];
  const alpha = Math.acos(Math.max(-1, Math.min(1, dot(sides[0].w, sides[1].w))));
  const [leg1, leg2] = kind === 'chamfer'
    ? chamferLegs(uses[0].face.name, uses[1].face.name, alpha, size, chamfer, e.name ?? e.id)
    : (() => { const t0 = finishSize(sides, size, kind); return [t0, t0] as [number, number]; })();
  let t = Math.max(leg1, leg2);
  const inlet = kind === 'fillet' && perpendicularSweepInletWall(body, e, uses, closed, scaleMM);
  if (inlet && !(t < inlet.width - inlet.margin))
    refuseFillet('RADIUS_EXCEEDS_FACE', `edge ${e.name}: the inlet bore fillet must stay strictly inside the ${+inlet.width.toPrecision(9)} mm annular cap wall`, {
      diagnosticCode: 'RADIUS_EXCEEDS_FACE',
      entityIds: [e.name ?? e.id],
      measured: t,
      limit: inlet.width,
      unit: 'mm',
      recoveryHint: `Use a fillet radius smaller than ${+inlet.width.toPrecision(9)} mm.`,
    });
  // Grown outside the corner, but never across the axis.
  let g = Math.max(t, size) * 0.5;
  const w1 = to2(sides[0].w), w2 = to2(sides[1].w);
  let profile = cornerProfile([R, 0], w1, w2, kind === 'chamfer' ? leg1 : size, kind, g, e.name ?? e.id, kind === 'chamfer' ? leg2 : undefined);
  const minRho = (p: ProfileSegmentInput[]) => {
    let m = Infinity;
    for (let i = 0; i < p.length; i++) if (p[i].start[0] < m) m = p[i].start[0];
    return m;
  };
  for (let k = 0; k < 8 && minRho(profile) < -1e-9 * R; k++) { g /= 2; profile = cornerProfile([R, 0], w1, w2, kind === 'chamfer' ? leg1 : size, kind, g, e.name ?? e.id, kind === 'chamfer' ? leg2 : undefined); }
  const tip = Math.min(R + w1[0] * leg1, R + w2[0] * leg2);
  const sec: SectionSide[] = [w1, w2].map((w, k) => ({ curve: { kind: 'line', p: [R, 0], d: w }, w, n: to2(sides[k].n) }));
  const contacts: XY[] = [[R + w1[0] * leg1, w1[1] * leg1], [R + w2[0] * leg2, w2[1] * leg2]];
  const ch: Chart = { kind: 'circle', c: centre, a: axis, er0, et0, sweep: closed ? 2 * Math.PI : sweep };
  const convex = convexAt(sides);
  let cliffTags: string[] | undefined;

  if (allowCliff && kind === 'fillet' && geom) {
    const lim0 = trueReach(body, uses[0].face.id, e, ch, sec[0], [R, 0], scaleMM, convex, { smooth: Infinity });
    const lim1 = trueReach(body, uses[1].face.id, e, ch, sec[1], [R, 0], scaleMM, convex, { smooth: Infinity });
    const need0 = acrossOf(sec[0], [R, 0], contacts[0]);
    const need1 = acrossOf(sec[1], [R, 0], contacts[1]);
    if (need0 > lim0 - 1e-6 * scaleMM || need1 > lim1 - 1e-6 * scaleMM) {
      const c0 = isCliffEndConcave(body, e, uses[0].face, sides[0].w, lim0, geom, scaleMM);
      const c1 = isCliffEndConcave(body, e, uses[1].face, sides[1].w, lim1, geom, scaleMM);
      const cliffRes = solveCliffSection([R, 0], w1, to2(sides[0].n), w2, to2(sides[1].n), lim0, lim1, size, convex, c0, c1, 1e-6 * scaleMM, true);
      if (cliffRes && minRho(cliffRes.profile) >= -1e-9 * R) {
        const wideContactPoint = add2R([R, 0], cliffRes.wideIndex === 0 ? w1 : w2, cliffRes.wideContact);
        const wideNeed = acrossOf(sec[cliffRes.wideIndex], [R, 0], wideContactPoint);
        const wideLim = cliffRes.wideIndex === 0 ? lim0 : lim1;
        if (wideNeed < wideLim + 1e-6 * scaleMM) {
          profile = cliffRes.profile;
          g = cliffRes.growth;
          t = Math.max(cliffRes.wideContact, cliffRes.narrowIndex === 0 ? lim0 : lim1);
          cliffTags = cliffRes.tags;
        }
      }
    }
  }

  let supportTurnAwayIdx = -1;
  if (!cliffTags) {
    if (tip < 1e-9 * R) refuse('PARAMETER', `edge ${e.name}: a ${kind} of ${+t.toFixed(6)} mm does not fit inside a circle of radius ${+R.toFixed(6)} mm (a full round, as large as the circle, is not supported yet)`);
    if (minRho(profile) < -1e-9 * R) refuse('PARAMETER', `edge ${e.name}: the ${kind} reaches the axis`);
    supportTurnAwayIdx = kind === 'fillet' && closed && !convex
      ? concaveSupportTurnAwayIndex(body, e, uses, ch, sec, [R, 0], contacts, scaleMM)
      : -1;
    // It must fit on both faces (D88): its contacts, leg along each face from the edge, within their true reach.
    if (supportTurnAwayIdx < 0) {
      fitsFaces(body, e, uses, ch, sec, [R, 0], contacts, `a ${kind} of ${+t.toFixed(6)} mm`, scaleMM, convex);
    }
  }
  // Snap points within rounding of the axis onto it (a fillet as large as the boss: a sphere zone).
  profile = profile.map(s => {
    const start: XY = [Math.abs(s.start[0]) <= 1e-9 * R ? 0 : s.start[0], s.start[1]];
    if (s.kind === 'arc') {
      const center: XY = [Math.abs(s.center[0]) <= 1e-9 * R ? 0 : s.center[0], s.center[1]];
      return Object.assign({}, s, { start, center });
    }
    return Object.assign({}, s, { start });
  }) as ProfileSegmentInput[];
  // Past the ends: by angle, as for a straight edge.
  const extent = (t + 2 * g) * 2 / R, back = closed ? 0 : reach[0] * extent, on = closed ? 0 : reach[1] * extent;
  const total = Math.min(2 * Math.PI, sweep + back + on), start = total >= 2 * Math.PI ? 0 : back;
  const c0 = Math.cos(-start), s0 = Math.sin(-start), erS = add(scale(er0, c0), scale(et0, s0)), etS = cross(erS, axis);
  const turned = revolveProfile({ id: `${id}_t`, profile, axis: { origin: [0, 0], direction: [0, 1] }, angle: total * 180 / Math.PI, ...(cliffTags ? { sideTags: cliffTags } : {}) });
  const tool = transformBrep(turned, { matrix: [erS[0], axis[0], etS[0], erS[1], axis[1], etS[1], erS[2], axis[2], etS[2]], offset: [centre[0], centre[1], centre[2]] });
  const resultTool = cliffTags ? byTag(tool, id) : named(tool, id, null);
  if (supportTurnAwayIdx >= 0) {
    const flatUse = uses[supportTurnAwayIdx];
    const ext = Math.max(t, size) + 2 * g + 1;
    const supportPrism = flatUse.geometry.kind === 'plane'
      ? buildSupportOutlinePrism(body, flatUse.face, flatUse.geometry, ext, ext, `${id}_support`)
      : null;
    if (supportPrism) {
      try {
        const trimmed = booleanAnalytic(resultTool, supportPrism, 'intersection');
        if (checkBrep(trimmed).valid) {
          return { brep: trimmed, convex };
        }
      } catch {
        // Fall through to canonical RADIUS_EXCEEDS_FACE refusal below.
      }
    }
    fitsFaces(body, e, uses, ch, sec, [R, 0], contacts, `a ${kind} of ${+t.toFixed(6)} mm`, scaleMM, convex);
  }
  return { brep: resultTool, convex };
}
function add2R(p: XY, d: XY, k: number): XY { return [p[0] + d[0] * k, p[1] + d[1] * k]; }
