// Shared types, guards, and kernel diagnostics for B-rep edge fillets and chamfers.
import { BrepError, type Brep } from '../brep/brep-core.js';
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
import { cross, dot, len, scale, sub, unit, dist, neg } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { Point, Surface, XY } from '../types.js';
import type { ProfileSegmentInput } from '../brep/profile-loop-core.js';

import {
  chamferLegs, concaveSupportTurnAwayIndex, convexAt, cornerProfile, faceReach, findCompetingFilletOnPlane, finishSize, fitsFaces, geoOf, intoFaces, isStraightCurve, normalOf, onCurve, outwardNormal, Overflow, planeReach, squareRefusal, trueReach,
  type ChamferProfile, type Chart, type EdgeFinishKind, type Geo, type PlaneFilletCandidate, type Use,
} from './edge-finish-reach.js';
import { resolvePerEdgeRadii, tryBuildLocalSetbackSolid } from './setback-corner.js';
import { indexById, indexFieldById } from '../core/kernel-ssot-utils.js';


export type FilletContinuity = 'tangent' | 'g1' | 'curvature' | 'g2';
/** 3+ edge corner treatment (#3865): `'ball'` (rolling-ball spherical corner) or `'g2'` (setback G2 smooth patch). */
export type FilletCornerMode = 'ball' | 'g2';

export const TAU = 2 * Math.PI;
export const TANGENT_SAMPLE_FRACTIONS = [0.5, 0.25, 0.75] as const;

export function bodyScaleMM(body: Brep): number {
  let scaleMM = 1;
  for (const v of body.vertices) for (const x of v.point) scaleMM = Math.max(scaleMM, Math.abs(x));
  return scaleMM;
}

/**
 * Refuse with `TANGENT_FACES` when the two faces meeting at `e` are tangent along it (180° dihedral angle),
 * such as revolve seam edges between half-faces or fillet tangent boundaries. Samples interior stations
 * (`0.5`, `0.25`, `0.75`) so endpoint poles never degenerate and single-point grazing intersections are skipped.
 */
export function refuseIfTangentEdge(e: Edge, uses: readonly Use[]): void {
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
      const dir = u.sense === 'forward' ? tangent : neg(tangent);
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
  const byName = new Map<string | undefined, Edge>();
  for (const e of body.edges) { byName.set(e.id, e); if (e.name) byName.set(e.name, e); }
  const selected: Edge[] = [], selectedIds = new Set<string>();
  for (const name of names) {
    const e = byName.get(name);
    if (!e) return;
    selected.push(e);
    selectedIds.add(e.id);
  }
  const scaleMM = bodyScaleMM(body);
  const faces = indexById(body.faces), loopFace = indexFieldById(body.loops, 'face');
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
export const refuse = (code: 'SELECTION' | 'CAPABILITY' | 'PARAMETER', detail: string, diagnostic?: KernelDiagnostic): never => {
  throw new BrepError(code === 'PARAMETER' ? 'INPUT' : 'GEOMETRY', `${code}: ${detail}`, undefined, undefined, diagnostic);
};

/** Validate `edgeNames` entries up front so non-string or empty entries throw structured `INPUT` / `INVALID_INPUT` errors instead of downstream `TypeError`s (#5102). */
export function validateEdgeNames(names: readonly string[]): void {
  if (!Array.isArray(names)) {
    refuse('PARAMETER', '[INVALID_INPUT] edgeNames must be an array of non-empty strings', {
      diagnosticCode: 'INVALID_INPUT',
      recoveryHint: 'Pass an array of valid non-empty edge names or edge IDs.',
    });
  }
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    if (typeof name !== 'string' || name.trim().length === 0) {
      refuse(
        'PARAMETER',
        `[INVALID_INPUT] edgeNames[${i}] must be a non-empty string (got ${typeof name === 'string' ? JSON.stringify(name) : String(name)})`,
        {
          diagnosticCode: 'INVALID_INPUT',
          recoveryHint: 'Pass valid non-empty edge name or edge ID strings.',
        },
      );
    }
  }
}

/** Validate `options.radii` station entries up front (`at: [x, y, z]` finite 3-tuple and finite `radius > 0`) (#5102). */
export function validateRadiiSchedule(radii: readonly RadiusAt[]): void {
  if (!Array.isArray(radii) || radii.length === 0) {
    refuse('PARAMETER', '[INVALID_INPUT] radii must be a non-empty array of { at: [x, y, z], radius } stations', {
      diagnosticCode: 'INVALID_INPUT',
      recoveryHint: 'Provide a non-empty radii array where each entry has a finite 3D point at: [x, y, z] and finite radius > 0.',
    });
  }
  for (let i = 0; i < radii.length; i++) {
    const entry = radii[i] as unknown;
    if (entry === null || typeof entry !== 'object') {
      refuse('PARAMETER', `[INVALID_INPUT] radii[${i}] must be an object with { at: [x, y, z], radius }`, {
        diagnosticCode: 'INVALID_INPUT',
        recoveryHint: 'Provide each variable-radius station as { at: [x, y, z], radius } with finite coordinates and radius > 0.',
      });
    }
    const { at, radius } = entry as { at?: unknown; radius?: unknown };
    if (
      !Array.isArray(at)
      || at.length !== 3
      || typeof at[0] !== 'number' || !Number.isFinite(at[0])
      || typeof at[1] !== 'number' || !Number.isFinite(at[1])
      || typeof at[2] !== 'number' || !Number.isFinite(at[2])
    ) {
      refuse('PARAMETER', `[INVALID_INPUT] radii[${i}].at must be a finite 3D point [x, y, z]`, {
        diagnosticCode: 'INVALID_INPUT',
        recoveryHint: 'Provide each variable-radius station with a finite 3D tuple at: [x, y, z] lying on a selected edge.',
      });
    }
    if (typeof radius !== 'number' || !Number.isFinite(radius) || !(radius > 0)) {
      refuse('PARAMETER', `[INVALID_INPUT] radii[${i}].radius must be a finite positive number (got ${String(radius)})`, {
        diagnosticCode: 'INVALID_INPUT',
        ...(typeof radius === 'number' && Number.isFinite(radius) ? { measured: radius, unit: 'mm' as const } : {}),
        recoveryHint: 'Provide a finite positive radius (> 0 mm) for every variable-radius station.',
      });
    }
  }
}
export function contactLeavesFaceDiagnostic(edgeName: string | undefined, size: number): KernelDiagnostic {
  return edgeName
    ? { diagnosticCode: 'CONTACT_LEAVES_FACE', entityIds: [edgeName], measured: size, unit: 'mm', recoveryHint: 'At this radius the round would roll onto the next face. Use a smaller radius, or round that edge first.' }
    : { diagnosticCode: 'CONTACT_LEAVES_FACE', measured: size, unit: 'mm', recoveryHint: 'At this radius the round would roll onto the next face. Use a smaller radius, or round that edge first.' };
}
export function radiusExceedsFaceDiagnostic(entityIds: string | readonly string[], measured: number, limit: number, recoveryHint?: string, extraContext?: Readonly<Record<string, unknown>>): KernelDiagnostic {
  const ids = typeof entityIds === 'string' ? [entityIds] : entityIds;
  const hint = recoveryHint ?? 'It must fit on both faces meeting at the edge, all along it (where a face narrows, there). Use a smaller size.';
  if (Number.isFinite(limit) && limit > 0) {
    const safeMax = +limit.toFixed(6);
    return {
      diagnosticCode: 'RADIUS_EXCEEDS_FACE',
      entityIds: ids,
      measured,
      limit: safeMax,
      unit: 'mm',
      recoveryHint: hint,
      context: { safeMax, ...(extraContext ?? {}) },
    };
  }
  return {
    diagnosticCode: 'RADIUS_EXCEEDS_FACE',
    entityIds: ids,
    measured,
    unit: 'mm',
    recoveryHint: hint,
    ...(extraContext ? { context: extraContext } : {}),
  };
}
export function vertexBlendDiagnostic(edgeName: string | undefined): KernelDiagnostic {
  return edgeName
    ? { diagnosticCode: 'VERTEX_BLEND_UNSUPPORTED', entityIds: [edgeName], recoveryHint: 'Up to three rounded edges can meet at a corner. Leave one edge out and round it in a second fillet.' }
    : { diagnosticCode: 'VERTEX_BLEND_UNSUPPORTED', recoveryHint: 'Up to three rounded edges can meet at a corner. Leave one edge out and round it in a second fillet.' };
}
/**
 * Fillets (radius) or chamfers (distance) the named edges of `body` and the edges continuing them
 * tangentially. Tool faces are named `${id}.face` (the fillet or chamfer surface).
 */
export interface FinishOptions { readonly reports?: FilletReport[]; readonly tangentTargets?: Set<string>; readonly general?: boolean; readonly phased?: boolean; readonly squareAtCylinders?: boolean; readonly generalEdges?: readonly string[]; readonly singleConvexEdge?: boolean; /** Fillet cross-section continuity (#3865): `'tangent'`/`'g1'` or `'curvature'`/`'g2'`. */ readonly continuity?: FilletContinuity; /** Internal strict G2 planar-planar gate (no silent G1 fallback). */ readonly strictG2Planar?: boolean; /** 3+ edge corner treatment (#3865): `'ball'` or `'g2'` smooth setback patch. */ readonly corner?: FilletCornerMode; /** Uniform setback distance in mm along incident edges at 3+ edge corners (default `1.5 * radius` when `corner: 'g2'`). */ readonly setback?: number; /** A variable radius (R10.5, D100): the radius at points of the edges, `size` their largest; the rolling ball's. */ readonly radii?: readonly RadiusAt[]; /** Explicit per-edge fillet radii (1:1 array matching `names`, or keyed record by edge name/id). */ readonly edgeRadii?: readonly number[] | Readonly<Record<string, number>>; /** Maximum allowed G1 angular deviation (degrees) on fitted setback corner patch boundaries (default 2.0°). */ readonly cornerBoundDeg?: number; /** Positive factor applied to the corner clearance margin. */ readonly setbackFactor?: number; /** Per-edge minimum setback in millimetres, keyed by selected edge name or id. */ readonly edgeSetbacks?: Readonly<Record<string, number>>; /** The section's shape (R10.5b, D103); not circular: the rolling ball's. */ readonly shape?: SectionShape; /** Optional asymmetric solid chamfer profile (two-distance or distance-angle). */ readonly chamfer?: ChamferProfile; /** Preserve opposite sharp top/cliff edge on a low wall or narrow face instead of failing or trimming over it. */ readonly keepTopEdge?: boolean; /** Roll a fillet larger than a single step/wall face smoothly onto its sharp cliff edge. */ readonly rollOver?: boolean; /** Smooth face-consumption overflow past narrow adjacent planar strips or prior bevels (`'auto'` enables, `'none'` default). */ readonly overflow?: 'auto' | 'none'; /** Hard wall-clock budget (ms) for `finishBrepEdges` (default `DEFAULT_FINISH_BUDGET_MS`; `Infinity` disables). */ readonly budgetMs?: number }
export type Edge = Brep['edges'][number];
export interface StraightCliffPlan {
  readonly result: CliffSectionResult;
  readonly u: Point;
  readonly v: Point;
  readonly narrowFaceId: string;
}

export type Ends = (e: Edge) => { v: string; x: Point; out: Point }[];
export function sheetNormal(f: Brep['faces'][number], x: Point): Point { const s = sheetOf(f.surface as Surface, f.sense); return normalOn(s, ...invertOn(s, x)); }
export function named(tool: Brep, id: string, marker: Point | null): Brep {
  const off = (f: Brep['faces'][number]) => {
    const g = faceGeometry(f);
    if (!marker) return g.kind === 'other' ? 0 : Infinity;
    if (g.kind === 'plane') return Math.abs(dot(g.n, sub(marker, g.o)));
    if (g.kind === 'cylinder') { const d = sub(marker, g.c); return Math.abs(dist(d, scale(g.a, dot(d, g.a))) - g.r); }
    return Infinity;
  };
  const d = tool.faces.map(off), least = Math.min(...d), size = Math.max(1, ...tool.vertices.flatMap(v => v.point.map(Math.abs)));
  // (A full turn is two halves: both are the finishing surface.)
  return { ...tool, faces: tool.faces.map((f, i) => ({ ...f, name: d[i] <= least + 1e-9 * size ? `${id}.face` : `${id}.tool` })) };
}

