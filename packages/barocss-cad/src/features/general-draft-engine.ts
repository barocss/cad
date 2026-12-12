/**
 * General Draft Engine (#3491):
 *  1. Neutral-Plane Draft with G1 Tangent Propagation across mixed planar, cylindrical,
 *     and extruded spline wall chains (`analyzeDraftTangentChain`, `draftWallsNeutralPlane`).
 *  2. 3D Parting-Line & Step Draft supporting non-planar 3D parting curves/edges with
 *     split-face upper/lower ruled surfaces and optional step-draft ledges (`draftFromPartingLine`).
 *  3. Fillet-Aware Pre-Filleted Wall Draft implementing automatic un-fillet -> draft -> re-fillet
 *     with G1/G2 continuity preservation and strict B-rep validation (`draftPreFilletedWalls`).
 */
import {
  BrepError,
  buildBrep,
  checkBrep,
  lineCurve,
  loopVectorArea,
  surfaceNormalAtCentre,
  type Brep,
  type BrepCheckReport,
  type BrepCoedge,
  type BrepEdge,
  type BrepFace,
  type BrepFaceInput,
  type BrepLoop,
} from '../brep/brep-core.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { analyticPlane, planeDescriptorFromBilinear } from '../brep/analytic-descriptor.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { measureBrepEdgeContinuity } from '../brep/edge-continuity.js';
import { normalizeBrepEdgeNames } from '../brep/freeform-surface-utils.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { finishBrepEdges } from '../blend/edge-finish.js';
import { evaluateSurfaceD1 } from '../core/derivatives.js';
import { curveDomain, evaluateCurve, surfaceDomain, validateCurve, validateSurface } from '../core/math.js';
import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import type { Curve, Point, Surface } from '../types.js';
import { draftCircularWallIfAdmitted } from './bored-cap-offset.js';
import {
  deleteFacesAndHeal,
  recognizeDirectFeatures,
  type RecognizedDirectFeature,
} from './direct-modeling.js';
import { draftTwoSidedPartingPlane } from './parting-draft.js';
import { draftPlanarWallGroup } from './planar-group-draft.js';
import { draftTangentCurvedWallGroup } from './tangent-curved-draft.js';

// ---- Public Types ----

export interface DraftPlaneSpec {
  readonly origin: Point;
  readonly normal?: Point;
}

export interface DraftTangentChainOptions {
  readonly seedFaces: readonly string[];
  readonly pullDirection: Point;
  readonly tangentToleranceDeg?: number;
  readonly propagate?: boolean;
}

export interface DraftTangentChainReport {
  readonly pullDirection: Point;
  readonly seedFaceNames: readonly string[];
  readonly propagatedFaceNames: readonly string[];
  readonly addedFaceNames: readonly string[];
  readonly faceKinds: Readonly<Record<string, 'plane' | 'cylinder' | 'spline' | 'other'>>;
  readonly tangentLinks: readonly {
    readonly edgeName: string;
    readonly faceA: string;
    readonly faceB: string;
    readonly normalAngleDeg: number;
  }[];
  readonly isClosedLoop: boolean;
}

export interface NeutralPlaneDraftOptions {
  readonly faces: readonly string[];
  readonly pullDirection: Point;
  readonly angleDeg: number;
  readonly neutralPlane?: number | DraftPlaneSpec;
  readonly tangentPropagation?: boolean;
  readonly tangentToleranceDeg?: number;
  readonly id?: string;
}

export interface NeutralPlaneDraftResult {
  readonly brep: Brep;
  readonly operation: 'general-draft-neutral-plane';
  readonly pullDirection: Point;
  readonly angleDeg: number;
  readonly neutralCoordinateMM: number;
  readonly seedFaceNames: readonly string[];
  readonly draftedFaceNames: readonly string[];
  readonly propagatedFaceNames: readonly string[];
  readonly chain: DraftTangentChainReport;
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly volumeDeltaMM3: number;
  readonly check: BrepCheckReport;
}

export type PartingLineDraftMode = 'one-sided' | 'two-sided' | 'step';

export interface PartingLineDraftOptions {
  readonly faces: readonly string[];
  readonly pullDirection: Point;
  readonly angleDeg: number;
  readonly angle2Deg?: number;
  readonly partingCurve?: Curve | readonly Point[];
  readonly partingEdges?: readonly string[];
  readonly partingCoordinate?: number;
  readonly mode?: PartingLineDraftMode;
  readonly side?: 'upper' | 'lower';
  readonly stepOffsetMM?: number;
  readonly samplesPerSegment?: number;
  readonly tangentPropagation?: boolean;
  readonly id?: string;
}

export interface PartingLineDraftResult {
  readonly brep: Brep;
  readonly operation: 'general-draft-parting-line';
  readonly mode: PartingLineDraftMode;
  readonly pullDirection: Point;
  readonly angleDeg: number;
  readonly angle2Deg: number;
  readonly isNonPlanarParting: boolean;
  readonly partingHeightRangeMM: readonly [number, number];
  readonly splitFaceNames: readonly string[];
  readonly partingEdgeNames: readonly string[];
  readonly stepFaceNames: readonly string[];
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly volumeDeltaMM3: number;
  readonly check: BrepCheckReport;
}

export interface PreFilletedDraftBlendRecord {
  readonly featureId: string;
  readonly kind: 'fillet' | 'chamfer';
  readonly placement: 'top' | 'bottom' | 'side';
  readonly continuity: 'G1' | 'G2';
  readonly sizeMM: number;
  readonly supportFaceNames: readonly [string, string];
  readonly supportNormals: readonly [Point, Point];
  readonly faceNames: readonly string[];
}

export interface PreFilletedWallDraftOptions extends NeutralPlaneDraftOptions {
  readonly continuityOverride?: 'G1' | 'G2';
  readonly g2Tension?: number;
  readonly filletRadiusScale?: number;
  readonly overrideFilletRadiusMM?: number;
  readonly includeChamfers?: boolean;
}

export interface PreFilletedWallDraftResult {
  readonly brep: Brep;
  readonly operation: 'general-draft-pre-filleted';
  readonly pullDirection: Point;
  readonly angleDeg: number;
  readonly neutralCoordinateMM: number;
  readonly draftedFaceNames: readonly string[];
  readonly detectedBlends: readonly PreFilletedDraftBlendRecord[];
  readonly unfilletedCount: number;
  readonly reappliedEdgeNames: readonly string[];
  readonly restoredContinuities: readonly ('G1' | 'G2' | 'chamfer')[];
  readonly sharpIntermediateCheck: BrepCheckReport;
  readonly draftedSharpCheck: BrepCheckReport;
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly volumeDeltaMM3: number;
  readonly check: BrepCheckReport;
}

// ---- Top-Level Geometry & Topology Helpers ----

type XY = readonly [number, number];

function safeId(raw: string): string {
  const s = raw.replace(/[^A-Za-z0-9_-]/g, '_');
  return /^[A-Za-z_]/.test(s) ? s : `_${s}`;
}

function stableFaceName(face: BrepFace): string {
  return face.name ?? (face.id.split('/').pop() ?? face.id);
}

function stableEdgeName(edge: BrepEdge): string {
  return edge.name ?? (edge.id.split('/').pop() ?? edge.id);
}

function ensureNamedFacesAndEdges(brep: Brep): Brep {
  const needsFace = brep.faces.some(f => !f.name);
  const needsEdge = brep.edges.some(e => !e.name);
  if (!needsFace && !needsEdge) return brep;
  return {
    ...brep,
    faces: needsFace
      ? brep.faces.map((f, i) => (f.name ? f : { ...f, name: f.id.split('/').pop() ?? `face_${i}` }))
      : brep.faces,
    edges: needsEdge
      ? brep.edges.map((e, i) => (e.name ? e : { ...e, name: e.id.split('/').pop() ?? `edge_${i}` }))
      : brep.edges,
  };
}

function safeVolume(brep: Brep): number {
  try {
    return brepMassProperties(brep, 1).volume;
  } catch {
    return 0;
  }
}

function normalizePullDir(pullDirection: Point): Point {
  if (!Array.isArray(pullDirection) || pullDirection.length !== 3 || pullDirection.some(v => !Number.isFinite(v))) {
    throw new BrepError('INPUT', '[INVALID_INPUT] pullDirection must be a finite 3D vector.');
  }
  const l = len(pullDirection);
  if (!(l > 1e-12)) {
    throw new BrepError('INPUT', '[INVALID_INPUT] pullDirection must be non-zero.');
  }
  return scale(pullDirection, 1 / l);
}

function validateAngleDeg(angleDeg: number, label = 'angleDeg'): number {
  if (!Number.isFinite(angleDeg) || Math.abs(angleDeg) < 1e-6 || Math.abs(angleDeg) >= 89) {
    throw new BrepError('INPUT', `[INVALID_INPUT] ${label} must be finite with 0 < |angle| < 89 degrees (got ${angleDeg}).`);
  }
  return (angleDeg * Math.PI) / 180;
}

function pullBasis(d: Point): readonly [Point, Point, Point] {
  const n = unit(d);
  if (Math.abs(n[2] - 1) <= 1e-12) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  if (Math.abs(n[2] + 1) <= 1e-12) return [[1, 0, 0], [0, -1, 0], [0, 0, -1]];
  if (Math.abs(n[0] - 1) <= 1e-12) return [[0, 1, 0], [0, 0, 1], [1, 0, 0]];
  if (Math.abs(n[0] + 1) <= 1e-12) return [[0, 1, 0], [0, 0, -1], [-1, 0, 0]];
  if (Math.abs(n[1] - 1) <= 1e-12) return [[0, 0, 1], [1, 0, 0], [0, 1, 0]];
  if (Math.abs(n[1] + 1) <= 1e-12) return [[0, 0, 1], [-1, 0, 0], [0, -1, 0]];
  const ref: Point = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1 = unit(cross(ref, n));
  const e2 = cross(n, e1);
  return [e1, e2, n];
}

function draftFail(
  code: 'INPUT' | 'CAPABILITY' | 'REFERENCE' | 'SELECTION' | 'GEOMETRY' | 'PARAMETER',
  detail: string,
  _diagnostic?: KernelDiagnostic,
): never {
  const brepCode: 'INPUT' | 'TOPOLOGY' | 'GEOMETRY' =
    code === 'INPUT' || code === 'PARAMETER' || code === 'SELECTION' || code === 'REFERENCE'
      ? 'INPUT'
      : 'GEOMETRY';
  throw new BrepError(brepCode, detail);
}

function resolveFaceMatches(brep: Brep, refs: readonly string[]): BrepFace[] {
  if (!Array.isArray(refs) || refs.length === 0) {
    throw new BrepError('INPUT', '[INVALID_INPUT] At least one face name must be provided for draft.');
  }
  const out: BrepFace[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const exact = brep.faces.filter(f => f.name === ref || f.id === ref || stableFaceName(f) === ref);
    const matches = exact.length > 0
      ? exact
      : brep.faces.filter(f => (f.name ?? '').split('#')[0] === ref);
    if (matches.length === 0) {
      throw new BrepError('INPUT', `[INVALID_INPUT] No face named '${ref}' found on the target B-rep.`);
    }
    for (const m of matches) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        out.push(m);
      }
    }
  }
  return out;
}

function classifyWallFaceKind(face: BrepFace, scaleMM: number): 'plane' | 'cylinder' | 'spline' | 'other' {
  try {
    const g = faceGeometry(face, scaleMM);
    if (g.kind === 'plane') return 'plane';
    if (g.kind === 'cylinder') return 'cylinder';
  } catch {
    // fall through
  }
  if (face.surface.kind === 'surface') {
    if (face.surface.degreeU > 1 || face.surface.degreeV > 1) return 'spline';
  }
  return 'other';
}

function faceNormalAtPoint(face: BrepFace, pt: Point, scaleMM: number): Point | null {
  try {
    const g = faceGeometry(face, scaleMM);
    if (g.kind === 'plane') return g.n;
    if (g.kind === 'cylinder') {
      const d = sub(pt, g.c);
      const rad = sub(d, scale(g.a, dot(d, g.a)));
      const rl = len(rad);
      if (rl > 1e-12) return scale(rad, g.out / rl);
    }
  } catch {
    // fall through to NURBS sampling
  }
  if (face.surface.kind !== 'surface') return null;
  const surf = face.surface;
  const dom = surfaceDomain(surf);
  let bestU = 0.5 * (dom.u[0] + dom.u[1]);
  let bestV = 0.5 * (dom.v[0] + dom.v[1]);
  let bestD = Infinity;
  const uSteps = 8;
  const vSteps = 4;
  for (let iu = 0; iu <= uSteps; iu++) {
    const u = dom.u[0] + (dom.u[1] - dom.u[0]) * (iu / uSteps);
    for (let iv = 0; iv <= vSteps; iv++) {
      const v = dom.v[0] + (dom.v[1] - dom.v[0]) * (iv / vSteps);
      const epsU = 1e-4 * (dom.u[1] - dom.u[0]);
      const epsV = 1e-4 * (dom.v[1] - dom.v[0]);
      const uc = Math.min(dom.u[1] - epsU, Math.max(dom.u[0] + epsU, u));
      const vc = Math.min(dom.v[1] - epsV, Math.max(dom.v[0] + epsV, v));
      try {
        const ev = evaluateSurfaceD1(surf, uc, vc);
        const d = dist(ev.point, pt);
        if (d < bestD) {
          bestD = d;
          bestU = uc;
          bestV = vc;
        }
      } catch {
        // skip C0 knot
      }
    }
  }
  try {
    const ev = evaluateSurfaceD1(surf, bestU, bestV);
    const cr = cross(ev.du, ev.dv);
    const l = len(cr);
    if (l <= 1e-12) return null;
    const n = scale(cr, 1 / l);
    return face.sense === 'reversed' ? scale(n, -1) : n;
  } catch {
    return null;
  }
}

function isFacePerpendicularToPull(face: BrepFace, pullDir: Point, scaleMM: number): boolean {
  try {
    const g = faceGeometry(face, scaleMM);
    if (g.kind === 'plane') return Math.abs(dot(g.n, pullDir)) <= 1e-3;
    if (g.kind === 'cylinder') return Math.abs(Math.abs(dot(g.a, pullDir)) - 1) <= 1e-3;
  } catch {
    // fall through
  }
  if (face.surface.kind !== 'surface') return false;
  const dom = surfaceDomain(face.surface);
  const uMid = 0.5 * (dom.u[0] + dom.u[1]);
  const vMid = 0.5 * (dom.v[0] + dom.v[1]);
  for (const [fu, fv] of [[0.25, 0.5], [0.5, 0.5], [0.75, 0.5]] as const) {
    const u = dom.u[0] + (dom.u[1] - dom.u[0]) * fu;
    const v = dom.v[0] + (dom.v[1] - dom.v[0]) * fv;
    try {
      const ev = evaluateSurfaceD1(face.surface, u, v);
      const cr = cross(ev.du, ev.dv);
      const l = len(cr);
      if (l > 1e-12 && Math.abs(dot(cr, pullDir) / l) > 1e-2) return false;
    } catch {
      const n = faceNormalAtPoint(face, evaluateCurve(lineCurve('tmp', [uMid, vMid, 0], [uMid, vMid, 0]), 0), scaleMM);
      if (n && Math.abs(dot(n, pullDir)) > 1e-2) return false;
    }
  }
  return true;
}

function resolveNeutralCoord(brep: Brep, pullDir: Point, neutralPlane?: number | DraftPlaneSpec): number {
  let sMin = Infinity;
  let sMax = -Infinity;
  for (const v of brep.vertices) {
    const s = dot(v.point, pullDir);
    if (s < sMin) sMin = s;
    if (s > sMax) sMax = s;
  }
  if (neutralPlane === undefined) return sMin;
  if (typeof neutralPlane === 'number') {
    if (!Number.isFinite(neutralPlane)) {
      throw new BrepError('INPUT', '[INVALID_INPUT] neutralPlane coordinate must be finite.');
    }
    return neutralPlane;
  }
  if (neutralPlane.normal) {
    const nn = normalizePullDir(neutralPlane.normal);
    if (Math.abs(dot(nn, pullDir)) < 0.999) {
      throw new BrepError('INPUT', '[INVALID_INPUT] neutralPlane.normal must be parallel to pullDirection.');
    }
  }
  return dot(neutralPlane.origin, pullDir);
}

function measureRailNormalAngleDeg(
  brep: Brep,
  edge: BrepEdge,
  faceA: BrepFace,
  faceB: BrepFace,
  pullDir: Point,
  scaleMM: number,
): number | null {
  const [t0, t1] = curveDomain(edge.curve);
  const p0 = evaluateCurve(edge.curve, t0);
  const p1 = evaluateCurve(edge.curve, t1);
  const chord = sub(p1, p0);
  const chordLen = len(chord);
  if (chordLen <= 1e-8) return null;
  if (Math.abs(dot(scale(chord, 1 / chordLen), pullDir)) < 0.85) return null;

  try {
    const cont = measureBrepEdgeContinuity(brep, edge.id);
    if (cont.status === 'measured' && Number.isFinite(cont.maximumAngleDegrees)) {
      return cont.maximumAngleDegrees;
    }
  } catch {
    // fall through to 3D normal sampling
  }

  const mid = evaluateCurve(edge.curve, 0.5 * (t0 + t1));
  const nA = faceNormalAtPoint(faceA, mid, scaleMM);
  const nB = faceNormalAtPoint(faceB, mid, scaleMM);
  if (!nA || !nB) return null;
  const c = Math.max(-1, Math.min(1, dot(nA, nB)));
  return (Math.acos(c) * 180) / Math.PI;
}

function projectTo2D(p: Point, o3: Point, e1: Point, e2: Point): XY {
  const r = sub(p, o3);
  return [dot(r, e1), dot(r, e2)];
}

function liftTo3D(xy: XY, s: number, o3: Point, e1: Point, e2: Point, d: Point): Point {
  return add(add(o3, add(scale(e1, xy[0]), scale(e2, xy[1]))), scale(d, s));
}

function evalPartingSFromSamples(samples2D: readonly { readonly xy: XY; readonly s: number }[], xy: XY): number {
  let bestD2 = Infinity;
  let bestS = samples2D[0].s;
  for (let i = 0; i < samples2D.length - 1; i++) {
    const a = samples2D[i];
    const b = samples2D[i + 1];
    const dx = b.xy[0] - a.xy[0];
    const dy = b.xy[1] - a.xy[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 > 1e-18
      ? Math.max(0, Math.min(1, ((xy[0] - a.xy[0]) * dx + (xy[1] - a.xy[1]) * dy) / l2))
      : 0;
    const px = a.xy[0] + t * dx;
    const py = a.xy[1] + t * dy;
    const d2 = (xy[0] - px) * (xy[0] - px) + (xy[1] - py) * (xy[1] - py);
    if (d2 < bestD2) {
      bestD2 = d2;
      bestS = a.s + t * (b.s - a.s);
    }
  }
  return bestS;
}

function orientLoopUses(
  uses: { edge: string; sense: 'forward' | 'reversed' }[],
  curveOf: ReadonlyMap<string, Curve>,
  outward: Point,
): { edge: string; sense: 'forward' | 'reversed' }[] {
  return dot(loopVectorArea(uses.map(u => ({ curve: curveOf.get(u.edge)!, sense: u.sense }))), outward) >= 0
    ? uses
    : uses.slice().reverse().map(u => ({ edge: u.edge, sense: (u.sense === 'forward' ? 'reversed' : 'forward') as 'forward' | 'reversed' }));
}

function surfaceSenseForOutward(surf: Surface, outward: Point): 'forward' | 'reversed' {
  return dot(surfaceNormalAtCentre(surf), outward) >= 0 ? 'forward' : 'reversed';
}

function findFaceByNameOrNormal(
  brep: Brep,
  targetName: string,
  targetNormal: Point,
  scaleMM: number,
  excludeId?: string,
): BrepFace | null {
  const byName = brep.faces.find(
    f => f.id !== excludeId && (f.name === targetName || f.id === targetName || stableFaceName(f) === targetName),
  );
  if (byName) return byName;
  let best: BrepFace | null = null;
  let bestDot = Math.cos((45 * Math.PI) / 180);
  for (const f of brep.faces) {
    if (f.id === excludeId) continue;
    try {
      const g = faceGeometry(f, scaleMM);
      if (g.kind === 'plane') {
        const d = dot(g.n, targetNormal);
        if (d > bestDot) {
          bestDot = d;
          best = f;
        }
      }
    } catch {
      // ignore
    }
  }
  return best;
}

function collectFaceEdgeIdSet(
  face: BrepFace,
  loopById: ReadonlyMap<string, BrepLoop>,
  coedgeById: ReadonlyMap<string, BrepCoedge>,
): Set<string> {
  const set = new Set<string>();
  for (const lid of face.loops) {
    const lp = loopById.get(lid);
    if (!lp) continue;
    for (const cid of lp.coedges) {
      const co = coedgeById.get(cid);
      if (co) set.add(co.edge);
    }
  }
  return set;
}

// ---- Pillar 1: Neutral-Plane Draft with G1 Tangent Propagation ----

export function analyzeDraftTangentChain(
  brep: Brep,
  options: DraftTangentChainOptions,
): DraftTangentChainReport {
  const pullDir = normalizePullDir(options.pullDirection);
  const tolDeg = options.tangentToleranceDeg ?? 2.0;
  if (!Number.isFinite(tolDeg) || tolDeg < 0 || tolDeg > 45) {
    throw new BrepError('INPUT', `[INVALID_INPUT] tangentToleranceDeg must be in [0, 45] (got ${tolDeg}).`);
  }
  const propagate = options.propagate ?? true;
  const scaleMM = geometryScaleMM(brep.vertices.map(v => v.point));
  const seeds = resolveFaceMatches(brep, options.seedFaces);

  const faceById = new Map(brep.faces.map(f => [f.id, f]));
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));

  const edgeFaces = new Map<string, string[]>();
  for (const co of brep.coedges) {
    const lp = loopById.get(co.loop);
    if (!lp) continue;
    let list = edgeFaces.get(co.edge);
    if (!list) {
      list = [];
      edgeFaces.set(co.edge, list);
    }
    if (!list.includes(lp.face)) list.push(lp.face);
  }

  const faceAdjEdges = new Map<string, BrepEdge[]>();
  for (const f of brep.faces) {
    const edges: BrepEdge[] = [];
    const seenE = new Set<string>();
    for (const lid of f.loops) {
      const lp = loopById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const co = coedgeById.get(cid);
        if (!co || seenE.has(co.edge)) continue;
        seenE.add(co.edge);
        const ed = edgeById.get(co.edge);
        if (ed) edges.push(ed);
      }
    }
    faceAdjEdges.set(f.id, edges);
  }

  const seedSet = new Set(seeds.map(f => f.id));
  const visited = new Set<string>(seedSet);
  const ordered: BrepFace[] = [...seeds];
  const queue: BrepFace[] = [...seeds];
  const tangentLinks: { edgeName: string; faceA: string; faceB: string; normalAngleDeg: number }[] = [];
  const seenLinkEdges = new Set<string>();

  if (propagate) {
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const edge of faceAdjEdges.get(cur.id) ?? []) {
        const inc = edgeFaces.get(edge.id) ?? [];
        if (inc.length !== 2) continue;
        const otherId = inc[0] === cur.id ? inc[1] : inc[0];
        const other = faceById.get(otherId);
        if (!other) continue;
        if (!isFacePerpendicularToPull(other, pullDir, scaleMM)) continue;

        const angDeg = measureRailNormalAngleDeg(brep, edge, cur, other, pullDir, scaleMM);
        if (angDeg === null || angDeg > tolDeg) continue;

        if (!seenLinkEdges.has(edge.id)) {
          seenLinkEdges.add(edge.id);
          tangentLinks.push({
            edgeName: stableEdgeName(edge),
            faceA: stableFaceName(cur),
            faceB: stableFaceName(other),
            normalAngleDeg: angDeg,
          });
        }
        if (!visited.has(other.id)) {
          visited.add(other.id);
          ordered.push(other);
          queue.push(other);
        }
      }
    }
  }

  const degreeByFace = new Map<string, number>();
  for (const lk of tangentLinks) {
    degreeByFace.set(lk.faceA, (degreeByFace.get(lk.faceA) ?? 0) + 1);
    degreeByFace.set(lk.faceB, (degreeByFace.get(lk.faceB) ?? 0) + 1);
  }
  const isClosedLoop = ordered.length > 1
    ? ordered.every(f => (degreeByFace.get(stableFaceName(f)) ?? 0) >= 2)
    : false;

  const faceKinds: Record<string, 'plane' | 'cylinder' | 'spline' | 'other'> = {};
  for (const f of ordered) {
    faceKinds[stableFaceName(f)] = classifyWallFaceKind(f, scaleMM);
  }

  return {
    pullDirection: pullDir,
    seedFaceNames: seeds.map(stableFaceName),
    propagatedFaceNames: ordered.map(stableFaceName),
    addedFaceNames: ordered.filter(f => !seedSet.has(f.id)).map(stableFaceName),
    faceKinds,
    tangentLinks,
    isClosedLoop,
  };
}

export function draftWallsNeutralPlane(
  brep: Brep,
  options: NeutralPlaneDraftOptions,
): NeutralPlaneDraftResult {
  const working = ensureNamedFacesAndEdges(brep);
  const pullDir = normalizePullDir(options.pullDirection);
  const angleRad = validateAngleDeg(options.angleDeg, 'angleDeg');
  const opId = safeId(options.id ?? 'general_draft_neutral');
  const volBefore = safeVolume(working);

  const chain = analyzeDraftTangentChain(working, {
    seedFaces: options.faces,
    pullDirection: pullDir,
    propagate: options.tangentPropagation ?? true,
    tangentToleranceDeg: options.tangentToleranceDeg ?? 2.0,
  });

  const neutralS = resolveNeutralCoord(working, pullDir, options.neutralPlane);
  const allPlanar = chain.propagatedFaceNames.every(n => chain.faceKinds[n] === 'plane');
  const allCylinder = chain.propagatedFaceNames.every(n => chain.faceKinds[n] === 'cylinder');
  const isCardinalZ = Math.abs(Math.abs(pullDir[2]) - 1) <= 1e-9 && Math.abs(pullDir[0]) <= 1e-9 && Math.abs(pullDir[1]) <= 1e-9;

  let drafted: Brep | undefined;
  if (allPlanar) {
    drafted = draftPlanarWallGroup(working, chain.propagatedFaceNames, pullDir, neutralS, angleRad, opId, draftFail);
  }
  if (!drafted && allCylinder && isCardinalZ) {
    const zAxis = pullDir[2] > 0 ? 'z' : '-z';
    const worldNeutralZ = pullDir[2] > 0 ? neutralS : -neutralS;
    drafted = draftCircularWallIfAdmitted(working, chain.propagatedFaceNames, angleRad, zAxis, worldNeutralZ);
  }
  if (!drafted) {
    drafted = draftTangentCurvedWallGroup(working, chain.propagatedFaceNames, pullDir, neutralS, angleRad, opId, draftFail);
  }
  if (!drafted) {
    throw new BrepError(
      'GEOMETRY',
      `Neutral-plane draft could not construct valid geometry for faces [${chain.propagatedFaceNames.join(', ')}].`,
    );
  }

  const check = checkBrep(drafted, { strict: true });
  if (!check.valid) {
    throw new BrepError('GEOMETRY', `Neutral-plane draft produced invalid B-rep: ${check.issues[0] ?? 'unknown issue'}`);
  }
  const withLineage = attachOperationLineage(drafted, [brep], opId, 'draft');
  const volAfter = safeVolume(withLineage);

  return {
    brep: withLineage,
    operation: 'general-draft-neutral-plane',
    pullDirection: pullDir,
    angleDeg: options.angleDeg,
    neutralCoordinateMM: neutralS,
    seedFaceNames: chain.seedFaceNames,
    draftedFaceNames: chain.propagatedFaceNames,
    propagatedFaceNames: chain.addedFaceNames,
    chain,
    volumeBeforeMM3: volBefore,
    volumeAfterMM3: volAfter,
    volumeDeltaMM3: volAfter - volBefore,
    check,
  };
}

// ---- Pillar 2: 3D Parting-Line & Step Draft ----

interface Sampled3DPartingCurve {
  readonly samples2D: readonly { readonly xy: XY; readonly s: number }[];
  readonly zMin: number;
  readonly zMax: number;
  readonly isNonPlanar: boolean;
}

function buildPartingHeightField(
  rawPoints: readonly Point[],
  e1: Point,
  e2: Point,
  d: Point,
  o3: Point,
  sMin: number,
  sMax: number,
): Sampled3DPartingCurve {
  if (rawPoints.length < 2) {
    throw new BrepError('INPUT', '[INVALID_INPUT] 3D parting curve must contain at least 2 points.');
  }
  const samples2D: { readonly xy: XY; readonly s: number }[] = [];
  let zMin = Infinity;
  let zMax = -Infinity;
  for (const p of rawPoints) {
    const s = dot(p, d);
    if (s < zMin) zMin = s;
    if (s > zMax) zMax = s;
    samples2D.push({ xy: projectTo2D(p, o3, e1, e2), s });
  }
  const span = sMax - sMin;
  const margin = Math.max(1e-4, 1e-4 * span);
  if (zMin <= sMin + margin || zMax >= sMax - margin) {
    throw new BrepError(
      'INPUT',
      `[INVALID_INPUT] Parting-line height range [${zMin.toFixed(3)}, ${zMax.toFixed(3)}] mm must lie strictly inside body span (${sMin.toFixed(3)}, ${sMax.toFixed(3)}) mm.`,
    );
  }
  const isNonPlanar = (zMax - zMin) > Math.max(1e-4, 1e-4 * span);
  return { samples2D, zMin, zMax, isNonPlanar };
}

function samplePartingPoints(brep: Brep, options: PartingLineDraftOptions): readonly Point[] | null {
  if (options.partingCurve) {
    if (Array.isArray(options.partingCurve)) {
      return options.partingCurve as readonly Point[];
    }
    const curve = options.partingCurve as Curve;
    const [t0, t1] = curveDomain(curve);
    const n = 96;
    const pts: Point[] = [];
    for (let i = 0; i <= n; i++) {
      pts.push(evaluateCurve(curve, t0 + ((t1 - t0) * i) / n));
    }
    return pts;
  }
  if (options.partingEdges && options.partingEdges.length > 0) {
    const pts: Point[] = [];
    for (const ref of options.partingEdges) {
      const ed = brep.edges.find(e => e.name === ref || e.id === ref || stableEdgeName(e) === ref);
      if (!ed) {
        throw new BrepError('INPUT', `[INVALID_INPUT] No parting edge named '${ref}' found on B-rep.`);
      }
      const [t0, t1] = curveDomain(ed.curve);
      const steps = ed.curve.degree === 1 && ed.curve.controlPoints.length === 2 ? 4 : 24;
      for (let i = 0; i <= steps; i++) {
        pts.push(evaluateCurve(ed.curve, t0 + ((t1 - t0) * i) / steps));
      }
    }
    return pts;
  }
  return null;
}

function makeRuledSurface(id: string, c0: Curve, c1: Curve): Surface {
  const surf: Surface = {
    kind: 'surface',
    id: safeId(id),
    degreeU: c0.degree,
    degreeV: 1,
    knotsU: [...c0.knots],
    knotsV: [0, 0, 1, 1],
    controlPoints: c0.controlPoints.map((p, i) => [p, c1.controlPoints[i]]),
    weights: c0.weights.map((w, i) => [w, c1.weights[i]]),
  };
  validateSurface(surf);
  return surf;
}

function makePolylineCurve(id: string, pts: readonly Point[]): Curve {
  if (pts.length === 2) {
    return lineCurve(id, pts[0], pts[1]);
  }
  const n = pts.length;
  const knots: number[] = [0, 0];
  for (let i = 1; i < n - 1; i++) {
    knots.push(i / (n - 1));
  }
  knots.push(1, 1);
  const c: Curve = {
    kind: 'curve',
    id: safeId(id),
    degree: 1,
    knots,
    controlPoints: pts.map(p => [p[0], p[1], p[2]] as Point),
    weights: new Array(n).fill(1),
  };
  validateCurve(c);
  return c;
}

function intersectLines2D(p0: XY, d0: XY, p1: XY, d1: XY): XY | null {
  const det = d0[0] * d1[1] - d0[1] * d1[0];
  if (Math.abs(det) <= 1e-12) return null;
  const rx = p1[0] - p0[0];
  const ry = p1[1] - p0[1];
  const t = (rx * d1[1] - ry * d1[0]) / det;
  return [p0[0] + t * d0[0], p0[1] + t * d0[1]];
}

interface ExtractedWallLoopItem {
  readonly face: BrepFace;
  readonly faceName: string;
  readonly selected: boolean;
  readonly isStraight: boolean;
  readonly points2D: readonly XY[];
  readonly normals2D: readonly XY[];
}

function computeMitredCorner2D(
  items: readonly ExtractedWallLoopItem[],
  iPrev: number,
  iNext: number,
  shiftPrev: number,
  shiftNext: number,
): XY {
  const a = items[iPrev];
  const b = items[iNext];
  const pA = a.points2D[a.points2D.length - 1];
  const nA = a.normals2D[a.normals2D.length - 1];
  const pB = b.points2D[0];
  const nB = b.normals2D[0];
  if (shiftPrev === 0 && shiftNext === 0) return pA;
  const qA: XY = [pA[0] - shiftPrev * nA[0], pA[1] - shiftPrev * nA[1]];
  const qB: XY = [pB[0] - shiftNext * nB[0], pB[1] - shiftNext * nB[1]];
  const tA: XY = [-nA[1], nA[0]];
  const tB: XY = [-nB[1], nB[0]];
  const hit = intersectLines2D(qA, tA, qB, tB);
  return hit ?? [0.5 * (qA[0] + qB[0]), 0.5 * (qA[1] + qB[1])];
}

function extractPrismaticOuterLoop(
  brep: Brep,
  e1: Point,
  e2: Point,
  d: Point,
  o3: Point,
  sMin: number,
  sMax: number,
  selectedIds: ReadonlySet<string>,
  samplesPerSegment: number,
): { readonly botCap: BrepFace; readonly topCap: BrepFace; readonly items: readonly ExtractedWallLoopItem[] } | null {
  const H = sMax - sMin;
  const scaleMM = geometryScaleMM(brep.vertices.map(v => v.point));
  const capTol = Math.max(1e-4 * H, 1e-5);

  const caps = brep.faces.filter(f => {
    try {
      const g = faceGeometry(f, scaleMM);
      return g.kind === 'plane' && Math.abs(dot(g.n, d)) >= 1 - 1e-5;
    } catch {
      return false;
    }
  });
  const botCap = caps.find(f => {
    const g = faceGeometry(f, scaleMM);
    return g.kind === 'plane' && Math.abs(dot(g.o, d) - sMin) <= capTol;
  });
  const topCap = caps.find(f => {
    const g = faceGeometry(f, scaleMM);
    return g.kind === 'plane' && Math.abs(dot(g.o, d) - sMax) <= capTol;
  });
  if (!botCap || !topCap || botCap.id === topCap.id) return null;

  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const facesByEdge = new Map<string, BrepFace[]>();
  for (const f of brep.faces) {
    for (const lid of f.loops) {
      for (const cid of loopById.get(lid)!.coedges) {
        const eid = coedgeById.get(cid)!.edge;
        let arr = facesByEdge.get(eid);
        if (!arr) { arr = []; facesByEdge.set(eid, arr); }
        arr.push(f);
      }
    }
  }

  const outerLoopId = botCap.loops.find(lid => loopById.get(lid)?.kind === 'outer');
  if (!outerLoopId) return null;
  const outerLoop = loopById.get(outerLoopId)!;

  const rawSegs: { face: BrepFace; pts: XY[]; isStraight: boolean }[] = [];
  let signedArea2 = 0;

  for (const cid of outerLoop.coedges) {
    const ce = coedgeById.get(cid)!;
    const ed = edgeById.get(ce.edge)!;
    const sideFaces = (facesByEdge.get(ed.id) ?? []).filter(f => f.id !== botCap.id);
    if (sideFaces.length !== 1) return null;
    const isStraight = ed.curve.degree === 1 && ed.curve.controlPoints.length === 2;
    const steps = isStraight ? Math.max(2, samplesPerSegment) : Math.max(4, samplesPerSegment);
    const [t0, t1] = curveDomain(ed.curve);
    const pts: XY[] = [];
    for (let k = 0; k <= steps; k++) {
      const frac = ce.sense === 'forward' ? k / steps : 1 - k / steps;
      pts.push(projectTo2D(evaluateCurve(ed.curve, t0 + (t1 - t0) * frac), o3, e1, e2));
    }
    for (let k = 0; k < pts.length - 1; k++) {
      signedArea2 += pts[k][0] * pts[k + 1][1] - pts[k + 1][0] * pts[k][1];
    }
    rawSegs.push({ face: sideFaces[0], pts, isStraight });
  }

  const ordered = signedArea2 >= 0
    ? rawSegs
    : rawSegs.slice().reverse().map(s => ({ ...s, pts: s.pts.slice().reverse() }));

  const items: ExtractedWallLoopItem[] = ordered.map(seg => {
    const pts = seg.pts;
    const normals: XY[] = [];
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      const tx = next[0] - prev[0];
      const ty = next[1] - prev[1];
      const tl = Math.hypot(tx, ty);
      normals.push(tl > 1e-12 ? [ty / tl, -tx / tl] : [1, 0]);
    }
    return {
      face: seg.face,
      faceName: stableFaceName(seg.face),
      selected: selectedIds.has(seg.face.id),
      isStraight: seg.isStraight,
      points2D: pts,
      normals2D: normals,
    };
  });

  return { botCap, topCap, items };
}

export function draftFromPartingLine(
  brep: Brep,
  options: PartingLineDraftOptions,
): PartingLineDraftResult {
  const working = ensureNamedFacesAndEdges(brep);
  const pullDir = normalizePullDir(options.pullDirection);
  const angle1Rad = validateAngleDeg(options.angleDeg, 'angleDeg');
  const mode: PartingLineDraftMode = options.mode ?? 'one-sided';
  const angle2Deg = mode === 'two-sided' ? (options.angle2Deg ?? options.angleDeg) : 0;
  const angle2Rad = mode === 'two-sided' ? validateAngleDeg(angle2Deg, 'angle2Deg') : 0;
  const opId = safeId(options.id ?? 'general_draft_parting');
  const volBefore = safeVolume(working);

  const chain = analyzeDraftTangentChain(working, {
    seedFaces: options.faces,
    pullDirection: pullDir,
    propagate: options.tangentPropagation ?? true,
  });
  const selectedFaces = resolveFaceMatches(working, chain.propagatedFaceNames);
  const selectedIds = new Set(selectedFaces.map(f => f.id));

  const [e1, e2, d] = pullBasis(pullDir);
  let sMin = Infinity;
  let sMax = -Infinity;
  for (const v of working.vertices) {
    const s = dot(v.point, d);
    if (s < sMin) sMin = s;
    if (s > sMax) sMax = s;
  }
  const H = sMax - sMin;
  if (!(H > 1e-6)) {
    throw new BrepError('GEOMETRY', 'Target solid has degenerate height along pullDirection.');
  }

  const firstV = working.vertices[0]?.point ?? [0, 0, 0];
  const o3: Point = sub(firstV, scale(d, dot(firstV, d)));

  const sampledPts = samplePartingPoints(working, options);
  let heightField: Sampled3DPartingCurve;
  if (sampledPts) {
    heightField = buildPartingHeightField(sampledPts, e1, e2, d, o3, sMin, sMax);
  } else {
    const zP = options.partingCoordinate ?? 0.5 * (sMin + sMax);
    const margin = Math.max(1e-4, 1e-4 * H);
    if (!(zP > sMin + margin && zP < sMax - margin)) {
      throw new BrepError(
        'INPUT',
        `[INVALID_INPUT] partingCoordinate (${zP.toFixed(3)} mm) must lie strictly inside (${sMin.toFixed(3)}, ${sMax.toFixed(3)}) mm.`,
      );
    }
    heightField = {
      samples2D: [{ xy: [0, 0], s: zP }, { xy: [1, 0], s: zP }],
      zMin: zP,
      zMax: zP,
      isNonPlanar: false,
    };
  }

  if (!heightField.isNonPlanar && mode === 'two-sided') {
    const exact = draftTwoSidedPartingPlane(
      working,
      chain.propagatedFaceNames,
      pullDir,
      heightField.zMin,
      angle1Rad,
      angle2Rad,
      opId,
      draftFail,
    );
    if (exact) {
      const check = checkBrep(exact, { strict: true });
      if (check.valid) {
        const withLineage = attachOperationLineage(exact, [brep], opId, 'draft');
        const volAfter = safeVolume(withLineage);
        const partingEdges: string[] = [];
        for (const e of withLineage.edges) {
          const dom = curveDomain(e.curve);
          const p0 = evaluateCurve(e.curve, dom[0]);
          const p1 = evaluateCurve(e.curve, dom[1]);
          if (Math.abs(dot(p0, d) - heightField.zMin) <= 1e-3 && Math.abs(dot(p1, d) - heightField.zMin) <= 1e-3) {
            partingEdges.push(stableEdgeName(e));
          }
        }
        return {
          brep: withLineage,
          operation: 'general-draft-parting-line',
          mode,
          pullDirection: pullDir,
          angleDeg: options.angleDeg,
          angle2Deg,
          isNonPlanarParting: false,
          partingHeightRangeMM: [heightField.zMin, heightField.zMax],
          splitFaceNames: chain.propagatedFaceNames.flatMap(n => [`${n}.lo`, `${n}.hi`]),
          partingEdgeNames: partingEdges,
          stepFaceNames: [],
          volumeBeforeMM3: volBefore,
          volumeAfterMM3: volAfter,
          volumeDeltaMM3: volAfter - volBefore,
          check,
        };
      }
    }
  }

  const samplesPerSeg = Math.max(2, Math.min(32, Math.round(options.samplesPerSegment ?? 8)));
  const extracted = extractPrismaticOuterLoop(working, e1, e2, d, o3, sMin, sMax, selectedIds, samplesPerSeg);
  if (!extracted) {
    throw new BrepError('GEOMETRY', '3D parting-line draft requires a closed prismatic solid with planar end caps perpendicular to pullDirection.');
  }

  const items = extracted.items;
  const nSeg = items.length;
  const slopeUp = (mode === 'one-sided' && options.side === 'lower') ? 0 : Math.tan(angle1Rad);
  const slopeDn = mode === 'two-sided'
    ? Math.tan(angle2Rad)
    : (mode === 'one-sided' && options.side === 'lower' ? Math.tan(angle1Rad) : 0);
  const stepOffset = mode === 'step'
    ? (options.stepOffsetMM ?? Math.max(0.5, 0.25 * (heightField.zMax - heightField.zMin + 1) * Math.abs(Math.tan(angle1Rad))))
    : 0;
  if (mode === 'step' && !(Number.isFinite(stepOffset) && Math.abs(stepOffset) > 1e-5)) {
    throw new BrepError('INPUT', '[INVALID_INPUT] stepOffsetMM must be a finite non-zero distance for step draft.');
  }

  const partSBySeg: number[][] = items.map(it => it.points2D.map(xy => evalPartingSFromSamples(heightField.samples2D, xy)));
  for (let i = 0; i < nSeg; i++) {
    const next = (i + 1) % nSeg;
    const sAvg = 0.5 * (partSBySeg[i][partSBySeg[i].length - 1] + partSBySeg[next][0]);
    partSBySeg[i][partSBySeg[i].length - 1] = sAvg;
    partSBySeg[next][0] = sAvg;
  }

  const botPts3: Point[][] = [];
  const partLoPts3: Point[][] = [];
  const partHiPts3: Point[][] = [];
  const topPts3: Point[][] = [];

  for (let i = 0; i < nSeg; i++) {
    const it = items[i];
    const m = it.points2D.length;
    const sArr = partSBySeg[i];
    const bRow: Point[] = [];
    const plRow: Point[] = [];
    const phRow: Point[] = [];
    const tRow: Point[] = [];
    for (let k = 0; k < m; k++) {
      const sP = sArr[k];
      const p2 = it.points2D[k];
      const n2 = it.normals2D[k];
      const shiftBot = it.selected ? (sP - sMin) * slopeDn : 0;
      const shiftStep = it.selected ? stepOffset : 0;
      const shiftTop = it.selected ? shiftStep + (sMax - sP) * slopeUp : 0;
      bRow.push(liftTo3D([p2[0] - shiftBot * n2[0], p2[1] - shiftBot * n2[1]], sMin, o3, e1, e2, d));
      plRow.push(liftTo3D(p2, sP, o3, e1, e2, d));
      phRow.push(liftTo3D([p2[0] - shiftStep * n2[0], p2[1] - shiftStep * n2[1]], sP, o3, e1, e2, d));
      tRow.push(liftTo3D([p2[0] - shiftTop * n2[0], p2[1] - shiftTop * n2[1]], sMax, o3, e1, e2, d));
    }
    botPts3.push(bRow);
    partLoPts3.push(plRow);
    partHiPts3.push(phRow);
    topPts3.push(tRow);
  }

  for (let i = 0; i < nSeg; i++) {
    const j = (i + 1) % nSeg;
    const sCorner = partSBySeg[j][0];
    const selI = items[i].selected;
    const selJ = items[j].selected;

    const cBot = computeMitredCorner2D(items, i, j, selI ? (sCorner - sMin) * slopeDn : 0, selJ ? (sCorner - sMin) * slopeDn : 0);
    const cStep = computeMitredCorner2D(items, i, j, selI ? stepOffset : 0, selJ ? stepOffset : 0);
    const cTop = computeMitredCorner2D(
      items,
      i,
      j,
      selI ? stepOffset + (sMax - sCorner) * slopeUp : 0,
      selJ ? stepOffset + (sMax - sCorner) * slopeUp : 0,
    );

    const pBot3 = liftTo3D(cBot, sMin, o3, e1, e2, d);
    const pPartLo3 = liftTo3D(items[j].points2D[0], sCorner, o3, e1, e2, d);
    const pPartHi3 = liftTo3D(cStep, sCorner, o3, e1, e2, d);
    const pTop3 = liftTo3D(cTop, sMax, o3, e1, e2, d);

    botPts3[i][botPts3[i].length - 1] = pBot3;
    botPts3[j][0] = pBot3;
    partLoPts3[i][partLoPts3[i].length - 1] = pPartLo3;
    partLoPts3[j][0] = pPartLo3;
    partHiPts3[i][partHiPts3[i].length - 1] = pPartHi3;
    partHiPts3[j][0] = pPartHi3;
    topPts3[i][topPts3[i].length - 1] = pTop3;
    topPts3[j][0] = pTop3;
  }

  const scaleMM = geometryScaleMM([...botPts3.flat(), ...topPts3.flat()]);
  const tol = linearToleranceMM(scaleMM);
  for (let i = 0; i < nSeg; i++) {
    const bLen = dist(botPts3[i][0], botPts3[i][botPts3[i].length - 1]);
    const tLen = dist(topPts3[i][0], topPts3[i][topPts3[i].length - 1]);
    if (bLen <= tol * 10 || tLen <= tol * 10) {
      throw new BrepError('GEOMETRY', `Parting-line draft collapsed wall '${items[i].faceName}' at cap boundary.`);
    }
  }

  const vertices: { id: string; point: Point; tolerance?: number }[] = [];
  const edges: { id: string; name?: string; curve: Curve; vertices: [string, string]; tolerance?: number }[] = [];
  const faces: BrepFaceInput[] = [];
  const curveOf = new Map<string, Curve>();

  const hasStep = mode === 'step';
  for (let k = 0; k < nSeg; k++) {
    vertices.push({ id: `${opId}_bv${k}`, point: botPts3[k][0], tolerance: 1e-6 });
    vertices.push({ id: `${opId}_plv${k}`, point: partLoPts3[k][0], tolerance: 1e-6 });
    if (hasStep) {
      vertices.push({ id: `${opId}_phv${k}`, point: partHiPts3[k][0], tolerance: 1e-6 });
    }
    vertices.push({ id: `${opId}_tv${k}`, point: topPts3[k][0], tolerance: 1e-6 });
  }

  const partingEdgeNames: string[] = [];
  const splitFaceNames: string[] = [];
  const stepFaceNames: string[] = [];

  for (let k = 0; k < nSeg; k++) {
    const kn = (k + 1) % nSeg;
    const cBot = makePolylineCurve(`${opId}_bc${k}`, botPts3[k]);
    const cPartLo = makePolylineCurve(`${opId}_plc${k}`, partLoPts3[k]);
    const cTop = makePolylineCurve(`${opId}_tc${k}`, topPts3[k]);
    const cSeamLo = lineCurve(`${opId}_slo${k}`, botPts3[k][0], partLoPts3[k][0]);

    validateCurve(cBot);
    curveOf.set(`${opId}_be${k}`, cBot);
    edges.push({ id: `${opId}_be${k}`, vertices: [`${opId}_bv${k}`, `${opId}_bv${kn}`], curve: cBot, tolerance: 1e-6 });

    const peName = `parting_${items[k].faceName}`;
    validateCurve(cPartLo);
    curveOf.set(`${opId}_ple${k}`, cPartLo);
    edges.push({ id: `${opId}_ple${k}`, name: peName, vertices: [`${opId}_plv${k}`, `${opId}_plv${kn}`], curve: cPartLo, tolerance: 1e-6 });
    partingEdgeNames.push(peName);

    validateCurve(cTop);
    curveOf.set(`${opId}_te${k}`, cTop);
    edges.push({ id: `${opId}_te${k}`, vertices: [`${opId}_tv${k}`, `${opId}_tv${kn}`], curve: cTop, tolerance: 1e-6 });

    validateCurve(cSeamLo);
    curveOf.set(`${opId}_selo${k}`, cSeamLo);
    edges.push({ id: `${opId}_selo${k}`, vertices: [`${opId}_bv${k}`, `${opId}_plv${k}`], curve: cSeamLo, tolerance: 1e-6 });

    if (hasStep) {
      const cPartHi = makePolylineCurve(`${opId}_phc${k}`, partHiPts3[k]);
      const cStepSeam = lineCurve(`${opId}_sstep${k}`, partLoPts3[k][0], partHiPts3[k][0]);
      const cSeamHi = lineCurve(`${opId}_shi${k}`, partHiPts3[k][0], topPts3[k][0]);
      validateCurve(cPartHi);
      curveOf.set(`${opId}_phe${k}`, cPartHi);
      edges.push({ id: `${opId}_phe${k}`, vertices: [`${opId}_phv${k}`, `${opId}_phv${kn}`], curve: cPartHi, tolerance: 1e-6 });

      validateCurve(cStepSeam);
      curveOf.set(`${opId}_sest${k}`, cStepSeam);
      edges.push({ id: `${opId}_sest${k}`, vertices: [`${opId}_plv${k}`, `${opId}_phv${k}`], curve: cStepSeam, tolerance: 1e-6 });

      validateCurve(cSeamHi);
      curveOf.set(`${opId}_sehi${k}`, cSeamHi);
      edges.push({ id: `${opId}_sehi${k}`, vertices: [`${opId}_phv${k}`, `${opId}_tv${k}`], curve: cSeamHi, tolerance: 1e-6 });
    } else {
      const cSeamHi = lineCurve(`${opId}_shi${k}`, partLoPts3[k][0], topPts3[k][0]);
      validateCurve(cSeamHi);
      curveOf.set(`${opId}_sehi${k}`, cSeamHi);
      edges.push({ id: `${opId}_sehi${k}`, vertices: [`${opId}_plv${k}`, `${opId}_tv${k}`], curve: cSeamHi, tolerance: 1e-6 });
    }
  }

  for (let k = 0; k < nSeg; k++) {
    const kn = (k + 1) % nSeg;
    const it = items[k];
    const midN2 = it.normals2D[Math.floor(it.normals2D.length / 2)];
    const outW3 = add(scale(e1, midN2[0]), scale(e2, midN2[1]));

    const cBot = curveOf.get(`${opId}_be${k}`)!;
    const cPartLo = curveOf.get(`${opId}_ple${k}`)!;
    const cTop = curveOf.get(`${opId}_te${k}`)!;

    const surfLo = makeRuledSurface(`${opId}_flo_${k}`, cBot, cPartLo);
    const loName = `${it.faceName}.lo`;
    splitFaceNames.push(loName);
    faces.push({
      id: `${opId}_flo_${k}`,
      name: loName,
      surface: surfLo,
      sense: surfaceSenseForOutward(surfLo, outW3),
      loops: [{
        kind: 'outer',
        uses: [
          { edge: `${opId}_be${k}`, sense: 'forward' },
          { edge: `${opId}_selo${kn}`, sense: 'forward' },
          { edge: `${opId}_ple${k}`, sense: 'reversed' },
          { edge: `${opId}_selo${k}`, sense: 'reversed' },
        ],
      }],
    });

    if (hasStep) {
      const cPartHi = curveOf.get(`${opId}_phe${k}`)!;
      const surfStep = makeRuledSurface(`${opId}_fst_${k}`, cPartLo, cPartHi);
      const stepOutward = stepOffset > 0 ? d : scale(d, -1);
      const stepName = `${it.faceName}.step`;
      stepFaceNames.push(stepName);
      faces.push({
        id: `${opId}_fst_${k}`,
        name: stepName,
        surface: surfStep,
        sense: surfaceSenseForOutward(surfStep, stepOutward),
        loops: [{
          kind: 'outer',
          uses: [
            { edge: `${opId}_ple${k}`, sense: 'forward' },
            { edge: `${opId}_sest${kn}`, sense: 'forward' },
            { edge: `${opId}_phe${k}`, sense: 'reversed' },
            { edge: `${opId}_sest${k}`, sense: 'reversed' },
          ],
        }],
      });

      const surfHi = makeRuledSurface(`${opId}_fhi_${k}`, cPartHi, cTop);
      const hiName = `${it.faceName}.hi`;
      splitFaceNames.push(hiName);
      faces.push({
        id: `${opId}_fhi_${k}`,
        name: hiName,
        surface: surfHi,
        sense: surfaceSenseForOutward(surfHi, outW3),
        loops: [{
          kind: 'outer',
          uses: [
            { edge: `${opId}_phe${k}`, sense: 'forward' },
            { edge: `${opId}_sehi${kn}`, sense: 'forward' },
            { edge: `${opId}_te${k}`, sense: 'reversed' },
            { edge: `${opId}_sehi${k}`, sense: 'reversed' },
          ],
        }],
      });
    } else {
      const surfHi = makeRuledSurface(`${opId}_fhi_${k}`, cPartLo, cTop);
      const hiName = `${it.faceName}.hi`;
      splitFaceNames.push(hiName);
      faces.push({
        id: `${opId}_fhi_${k}`,
        name: hiName,
        surface: surfHi,
        sense: surfaceSenseForOutward(surfHi, outW3),
        loops: [{
          kind: 'outer',
          uses: [
            { edge: `${opId}_ple${k}`, sense: 'forward' },
            { edge: `${opId}_sehi${kn}`, sense: 'forward' },
            { edge: `${opId}_te${k}`, sense: 'reversed' },
            { edge: `${opId}_sehi${k}`, sense: 'reversed' },
          ],
        }],
      });
    }
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of [...botPts3.flat(), ...topPts3.flat()]) {
    const r = sub(p, o3);
    const x = dot(r, e1);
    const y = dot(r, e2);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const pad = Math.max(1, 0.1 * Math.max(maxX - minX, maxY - minY));

  const botUses = orientLoopUses(
    Array.from({ length: nSeg }, (_, k) => ({ edge: `${opId}_be${k}`, sense: 'forward' as const })),
    curveOf,
    scale(d, -1),
  );
  const topUses = orientLoopUses(
    Array.from({ length: nSeg }, (_, k) => ({ edge: `${opId}_te${k}`, sense: 'forward' as const })),
    curveOf,
    d,
  );

  for (const [capFace, sVal, outward, uses, tag] of [
    [extracted.botCap, sMin, scale(d, -1), botUses, 'botCap'] as const,
    [extracted.topCap, sMax, d, topUses, 'topCap'] as const,
  ]) {
    const capId = `${opId}_${tag}`;
    const surf: Surface = {
      kind: 'surface',
      id: capId,
      degreeU: 1,
      degreeV: 1,
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
      controlPoints: [
        [liftTo3D([minX - pad, minY - pad], sVal, o3, e1, e2, d), liftTo3D([minX - pad, maxY + pad], sVal, o3, e1, e2, d)],
        [liftTo3D([maxX + pad, minY - pad], sVal, o3, e1, e2, d), liftTo3D([maxX + pad, maxY + pad], sVal, o3, e1, e2, d)],
      ],
      weights: [[1, 1], [1, 1]],
    };
    const sense = surfaceSenseForOutward(surf, outward);
    faces.push({
      id: capId,
      name: stableFaceName(capFace),
      surface: surf,
      sense,
      analytic: planeDescriptorFromBilinear(surf, sense) ?? analyticPlane(liftTo3D([minX, minY], sVal, o3, e1, e2, d), outward),
      loops: [{ kind: 'outer', uses }],
    });
  }

  const built = buildBrep({
    source: { family: 'draft', id: opId },
    vertices,
    edges,
    bodies: [{ id: `${opId}_solid`, kind: 'solid', shells: [{ id: `${opId}_shell`, closed: true, faces }] }],
    tolerance: tol,
  });
  normalizeBrepEdgeNames(built);

  const check = checkBrep(built, { strict: true });
  if (!check.valid) {
    throw new BrepError('GEOMETRY', `3D parting-line draft produced invalid B-rep: ${check.issues[0] ?? 'unknown issue'}`);
  }
  const withLineage = attachOperationLineage(built, [brep], opId, 'draft');
  const volAfter = safeVolume(withLineage);

  return {
    brep: withLineage,
    operation: 'general-draft-parting-line',
    mode,
    pullDirection: pullDir,
    angleDeg: options.angleDeg,
    angle2Deg,
    isNonPlanarParting: heightField.isNonPlanar,
    partingHeightRangeMM: [heightField.zMin, heightField.zMax],
    splitFaceNames,
    partingEdgeNames,
    stepFaceNames,
    volumeBeforeMM3: volBefore,
    volumeAfterMM3: volAfter,
    volumeDeltaMM3: volAfter - volBefore,
    check,
  };
}

// ---- Pillar 3: Fillet-Aware Pre-Filleted Wall Draft (Un-Fillet -> Draft -> Re-Fillet) ----

function classifyBlendPlacement(
  feat: RecognizedDirectFeature,
  brep: Brep,
  pullDir: Point,
  scaleMM: number,
): 'top' | 'bottom' | 'side' {
  if (feat.axis && Math.abs(Math.abs(dot(unit(feat.axis), pullDir)) - 1) <= 0.15) {
    return 'side';
  }
  let sMin = Infinity;
  let sMax = -Infinity;
  for (const v of brep.vertices) {
    const s = dot(v.point, pullDir);
    if (s < sMin) sMin = s;
    if (s > sMax) sMax = s;
  }
  const midS = 0.5 * (sMin + sMax);
  if (feat.origin) {
    return dot(feat.origin, pullDir) >= midS ? 'top' : 'bottom';
  }
  for (const sn of feat.supportFaceNames) {
    const f = brep.faces.find(cand => stableFaceName(cand) === sn || cand.id === sn);
    if (!f) continue;
    try {
      const g = faceGeometry(f, scaleMM);
      if (g.kind === 'plane' && Math.abs(dot(g.n, pullDir)) > 0.9) {
        return dot(g.n, pullDir) > 0 ? 'top' : 'bottom';
      }
    } catch {
      // ignore
    }
  }
  return 'top';
}

function findSharedEdgeForReblend(
  brep: Brep,
  supportFaceNames: readonly [string, string],
  supportNormals: readonly [Point, Point],
): string | null {
  const scaleMM = geometryScaleMM(brep.vertices.map(v => v.point));
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));

  const faceA = findFaceByNameOrNormal(brep, supportFaceNames[0], supportNormals[0], scaleMM);
  if (!faceA) return null;
  const faceB = findFaceByNameOrNormal(brep, supportFaceNames[1], supportNormals[1], scaleMM, faceA.id);
  if (!faceB) return null;

  const edgesA = collectFaceEdgeIdSet(faceA, loopById, coedgeById);
  for (const eid of collectFaceEdgeIdSet(faceB, loopById, coedgeById)) {
    if (edgesA.has(eid)) {
      const ed = edgeById.get(eid);
      return ed ? stableEdgeName(ed) : eid;
    }
  }
  return null;
}

export function draftPreFilletedWalls(
  brep: Brep,
  options: PreFilletedWallDraftOptions,
): PreFilletedWallDraftResult {
  const working = ensureNamedFacesAndEdges(brep);
  const pullDir = normalizePullDir(options.pullDirection);
  validateAngleDeg(options.angleDeg, 'angleDeg');
  const g2Tension = options.g2Tension ?? 0.5;
  if (!(Number.isFinite(g2Tension) && g2Tension > 0 && g2Tension < 1)) {
    throw new BrepError('INPUT', `[INVALID_INPUT] g2Tension must lie in (0, 1) (got ${g2Tension}).`);
  }
  const radiusScale = options.filletRadiusScale ?? 1.0;
  if (!(Number.isFinite(radiusScale) && radiusScale > 0)) {
    throw new BrepError('INPUT', `[INVALID_INPUT] filletRadiusScale must be positive (got ${radiusScale}).`);
  }
  if (options.overrideFilletRadiusMM !== undefined && !(Number.isFinite(options.overrideFilletRadiusMM) && options.overrideFilletRadiusMM > 0)) {
    throw new BrepError('INPUT', `[INVALID_INPUT] overrideFilletRadiusMM must be positive (got ${options.overrideFilletRadiusMM}).`);
  }

  const includeChamfers = options.includeChamfers ?? true;
  const opId = safeId(options.id ?? 'general_draft_prefilleted');
  const volBefore = safeVolume(working);
  const scaleMM = geometryScaleMM(working.vertices.map(v => v.point));

  const targetFaces = resolveFaceMatches(working, options.faces);
  const targetNameSet = new Set(targetFaces.map(stableFaceName));

  const loopById = new Map(working.loops.map(l => [l.id, l]));
  const coedgeById = new Map(working.coedges.map(c => [c.id, c]));
  const faceById = new Map(working.faces.map(f => [f.id, f]));
  const faceNeighbors = new Map<string, Set<string>>();
  for (const f of working.faces) {
    const nSet = new Set<string>();
    for (const lid of f.loops) {
      const lp = loopById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const co = coedgeById.get(cid);
        if (!co?.twin) continue;
        const tw = coedgeById.get(co.twin);
        if (!tw) continue;
        const nbLoop = loopById.get(tw.loop);
        if (nbLoop && nbLoop.face !== f.id) nSet.add(nbLoop.face);
      }
    }
    faceNeighbors.set(f.id, nSet);
  }

  const rec = recognizeDirectFeatures(working);
  const detectedBlends: PreFilletedDraftBlendRecord[] = [];

  for (const feat of rec.features) {
    if (feat.kind !== 'fillet' && !(includeChamfers && feat.kind === 'chamfer')) continue;
    if (feat.supportFaceNames.length !== 2) continue;

    const touchedNames = new Set<string>(feat.supportFaceNames);
    for (const fid of feat.faceIds) {
      for (const nbId of faceNeighbors.get(fid) ?? []) {
        const nb = faceById.get(nbId);
        if (nb) touchedNames.add(stableFaceName(nb));
      }
    }
    const touchesTarget = [...targetNameSet].some(tn => touchedNames.has(tn));
    if (!touchesTarget) continue;

    const sup0 = working.faces.find(f => stableFaceName(f) === feat.supportFaceNames[0] || f.id === feat.supportFaceNames[0]);
    const sup1 = working.faces.find(f => stableFaceName(f) === feat.supportFaceNames[1] || f.id === feat.supportFaceNames[1]);
    if (!sup0 || !sup1) continue;
    const g0 = faceGeometry(sup0, scaleMM);
    const g1 = faceGeometry(sup1, scaleMM);
    if (g0.kind !== 'plane' || g1.kind !== 'plane') continue;

    const sizeMM = feat.kind === 'fillet' ? (feat.radiusMM ?? 0) : (feat.widthMM ?? 0);
    if (!(sizeMM > 1e-4)) continue;

    detectedBlends.push({
      featureId: feat.id,
      kind: feat.kind,
      placement: classifyBlendPlacement(feat, working, pullDir, scaleMM),
      continuity: feat.kind === 'fillet' ? (options.continuityOverride ?? feat.continuity ?? 'G1') : 'G1',
      sizeMM,
      supportFaceNames: [feat.supportFaceNames[0], feat.supportFaceNames[1]],
      supportNormals: [g0.n, g1.n],
      faceNames: [...feat.faceNames],
    });
  }

  let sharpBrep = working;
  let unfilletedCount = 0;
  for (let i = 0; i < detectedBlends.length; i++) {
    const b = detectedBlends[i];
    const unb = deleteFacesAndHeal(sharpBrep, b.faceNames, {
      id: `${opId}_unfillet_${i}`,
      expandCoaxial: false,
    });
    sharpBrep = ensureNamedFacesAndEdges(unb.brep);
    unfilletedCount++;
  }
  const sharpIntermediateCheck = checkBrep(sharpBrep, { strict: true });
  if (!sharpIntermediateCheck.valid) {
    throw new BrepError(
      'GEOMETRY',
      `Un-fillet intermediate B-rep failed strict check: ${sharpIntermediateCheck.issues[0] ?? 'unknown issue'}`,
    );
  }

  const draftedRes = draftWallsNeutralPlane(sharpBrep, {
    faces: [...targetNameSet],
    pullDirection: pullDir,
    angleDeg: options.angleDeg,
    neutralPlane: options.neutralPlane,
    tangentPropagation: options.tangentPropagation ?? true,
    tangentToleranceDeg: options.tangentToleranceDeg,
    id: `${opId}_draft`,
  });
  const draftedSharpCheck = draftedRes.check;
  let currentBrep = ensureNamedFacesAndEdges(draftedRes.brep);

  const reappliedEdgeNames: string[] = [];
  const restoredContinuities: ('G1' | 'G2' | 'chamfer')[] = [];

  for (let i = 0; i < detectedBlends.length; i++) {
    const b = detectedBlends[i];
    const edgeName = findSharedEdgeForReblend(currentBrep, b.supportFaceNames, b.supportNormals);
    if (!edgeName) {
      throw new BrepError(
        'GEOMETRY',
        `Unable to locate drafted sharp edge between support faces [${b.supportFaceNames.join(', ')}] for re-fillet.`,
      );
    }
    const targetSize = b.kind === 'fillet'
      ? (options.overrideFilletRadiusMM ?? b.sizeMM * radiusScale)
      : b.sizeMM;
    const finishOpts = b.kind === 'fillet' && b.continuity === 'G2'
      ? { shape: { kind: 'g2' as const, tension: g2Tension } }
      : {};
    currentBrep = ensureNamedFacesAndEdges(
      finishBrepEdges(currentBrep, [edgeName], targetSize, b.kind, `${opId}_refillet_${i}`, finishOpts),
    );
    reappliedEdgeNames.push(edgeName);
    restoredContinuities.push(b.kind === 'chamfer' ? 'chamfer' : b.continuity);
  }

  const finalCheck = checkBrep(currentBrep, { strict: true });
  if (!finalCheck.valid) {
    throw new BrepError(
      'GEOMETRY',
      `Pre-filleted wall draft final B-rep failed strict check: ${finalCheck.issues[0] ?? 'unknown issue'}`,
    );
  }
  const finalBrep = attachOperationLineage(currentBrep, [brep], opId, 'draft');
  const volAfter = safeVolume(finalBrep);

  return {
    brep: finalBrep,
    operation: 'general-draft-pre-filleted',
    pullDirection: pullDir,
    angleDeg: options.angleDeg,
    neutralCoordinateMM: draftedRes.neutralCoordinateMM,
    draftedFaceNames: draftedRes.draftedFaceNames,
    detectedBlends,
    unfilletedCount,
    reappliedEdgeNames,
    restoredContinuities,
    sharpIntermediateCheck,
    draftedSharpCheck,
    volumeBeforeMM3: volBefore,
    volumeAfterMM3: volAfter,
    volumeDeltaMM3: volAfter - volBefore,
    check: finalCheck,
  };
}
