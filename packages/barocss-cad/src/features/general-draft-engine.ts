/**
 * General Draft Engine (#3491):
 *  1. Neutral-Plane Draft with G1 Tangent Propagation across mixed planar, cylindrical,
 *     and extruded spline wall chains (`analyzeDraftTangentChain`, `draftWallsNeutralPlane`).
 *  2. 3D Parting-Line & Step Draft supporting non-planar 3D parting curves/edges with
 *     split-face upper/lower ruled surfaces and optional step-draft ledges (`draftFromPartingLine`).
 *  3. Fillet-Aware Pre-Filleted Wall Draft implementing automatic un-fillet -> draft -> re-fillet
 *     with G1/G2 continuity preservation and strict B-rep validation (`draftPreFilletedWalls`).
 */
import { BrepError,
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
  type BrepLoop, isLineCurve, flipSense } from '../brep/brep-core.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { analyticPlane, planeDescriptorFromBilinear } from '../brep/analytic-descriptor.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { measureBrepEdgeContinuity } from '../brep/edge-continuity.js';
import { normalizeBrepEdgeNames } from '../brep/freeform-surface-utils.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { finishBrepEdges } from '../blend/edge-finish.js';
import { evaluateSurfaceD1 } from '../core/derivatives.js';
import { curveDomain, evaluateCurve, surfaceDomain, validateCurve, validateSurface } from '../core/math.js';
import { add, cardinalOrthonormalBasis as pullBasis, cross, dist, dot, dot2, len, scale, sub, unit, addScaled, subScaled, dist2, clamp, neg, len2, pointInPolygon2D, sub2 } from '../core/vec3.js';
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
import { indexById } from '../core/kernel-ssot-utils.js';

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

const fmtD = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' || v == null ? String(v) : '[object]';

function safeId(raw: unknown): string {
  if (typeof raw !== 'string') throw new BrepError('INPUT', '[INVALID_INPUT] Draft id must be a string.');
  const s = raw.replace(/[^A-Za-z0-9_-]/g, '_');
  return /^[A-Za-z_]/.test(s) ? s : `_${s}`;
}

function assertDraftArgs<T extends object>(brep: unknown, options: unknown): asserts options is T {
  const b = brep as Partial<Brep> | null | undefined;
  if (
    !b || typeof b !== 'object' || Array.isArray(b)
    || !Array.isArray(b.bodies) || !Array.isArray(b.shells) || !Array.isArray(b.faces)
    || !Array.isArray(b.loops) || !Array.isArray(b.coedges) || !Array.isArray(b.edges)
    || !Array.isArray(b.vertices) || b.faces.length === 0
  ) {
    throw new BrepError('INPUT', '[INVALID_INPUT] Draft requires a valid non-empty B-rep.');
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new BrepError('INPUT', '[INVALID_INPUT] Draft options must be an object.');
  }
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
  if (typeof angleDeg !== 'number' || !Number.isFinite(angleDeg) || Math.abs(angleDeg) < 1e-6 || Math.abs(angleDeg) >= 89) {
    throw new BrepError('INPUT', `[INVALID_INPUT] ${label} must be finite with 0 < |angle| < 89 degrees (got ${fmtD(angleDeg)}).`);
  }
  return (angleDeg * Math.PI) / 180;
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
    if (typeof ref !== 'string') {
      throw new BrepError('INPUT', '[INVALID_INPUT] Face name must be a string.');
    }
    const exact = brep.faces.filter(f => f.name === ref || f.id === ref || stableFaceName(f) === ref);
    const matches = exact.length > 0
      ? exact
      : brep.faces.filter(f => (f.name ?? '').split('#')[0] === ref);
    if (matches.length === 0) {
      throw new BrepError('INPUT', `[INVALID_INPUT] No face named '${fmtD(ref)}' found on the target B-rep.`);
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
      const rad = subScaled(d, g.a, dot(d, g.a));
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
    return face.sense === 'reversed' ? neg(n) : n;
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
  if (
    !neutralPlane || typeof neutralPlane !== 'object' || Array.isArray(neutralPlane)
    || !Array.isArray(neutralPlane.origin) || neutralPlane.origin.length !== 3
    || neutralPlane.origin.some(v => !Number.isFinite(v))
  ) {
    throw new BrepError('INPUT', '[INVALID_INPUT] neutralPlane must be a finite number or { origin, normal? }.');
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
  const c = clamp(dot(nA, nB), -1, 1);
  return (Math.acos(c) * 180) / Math.PI;
}

function projectTo2D(p: Point, o3: Point, e1: Point, e2: Point): XY {
  const r = sub(p, o3);
  return [dot(r, e1), dot(r, e2)];
}

function liftTo3D(xy: XY, s: number, o3: Point, e1: Point, e2: Point, d: Point): Point {
  return addScaled(add(o3, addScaled(scale(e1, xy[0]), e2, xy[1])), d, s);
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
      ? clamp(((xy[0] - a.xy[0]) * dx + (xy[1] - a.xy[1]) * dy) / l2, 0, 1)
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
    : uses.slice().reverse().map(u => ({ edge: u.edge, sense: (flipSense(u.sense)) as 'forward' | 'reversed' }));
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
  assertDraftArgs<DraftTangentChainOptions>(brep, options);
  const pullDir = normalizePullDir(options.pullDirection);
  const tolDeg = options.tangentToleranceDeg ?? 2.0;
  if (!Number.isFinite(tolDeg) || tolDeg < 0 || tolDeg > 45) {
    throw new BrepError('INPUT', `[INVALID_INPUT] tangentToleranceDeg must be in [0, 45] (got ${fmtD(tolDeg)}).`);
  }
  const propagate = options.propagate ?? true;
  const scaleMM = geometryScaleMM(brep.vertices.map(v => v.point));
  const seeds = resolveFaceMatches(brep, options.seedFaces);

  const faceById = indexById(brep.faces);
  const loopById = indexById(brep.loops);
  const coedgeById = indexById(brep.coedges);
  const edgeById = indexById(brep.edges);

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
  assertDraftArgs<NeutralPlaneDraftOptions>(brep, options);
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
  if (options.partingCurve !== undefined) {
    if (Array.isArray(options.partingCurve)) {
      const arr = options.partingCurve as readonly Point[];
      if (arr.length < 2 || arr.some(p => !Array.isArray(p) || p.length !== 3 || p.some(v => !Number.isFinite(v)))) {
        throw new BrepError('INPUT', '[INVALID_INPUT] partingCurve point array must have >= 2 finite 3D points.');
      }
      return arr;
    }
    const curve = options.partingCurve as Curve;
    if (!curve || typeof curve !== 'object' || !Array.isArray(curve.knots) || !Array.isArray(curve.controlPoints)) {
      throw new BrepError('INPUT', '[INVALID_INPUT] partingCurve must be a 3D point array or NURBS Curve.');
    }
    validateCurve(curve);
    const [t0, t1] = curveDomain(curve);
    const n = 96;
    const pts: Point[] = [];
    for (let i = 0; i <= n; i++) {
      pts.push(evaluateCurve(curve, t0 + ((t1 - t0) * i) / n));
    }
    return pts;
  }
  if (options.partingEdges !== undefined) {
    if (!Array.isArray(options.partingEdges)) {
      throw new BrepError('INPUT', '[INVALID_INPUT] partingEdges must be an array of edge names.');
    }
    if (options.partingEdges.length > 0) {
      const pts: Point[] = [];
      for (const ref of options.partingEdges) {
        if (typeof ref !== 'string') {
          throw new BrepError('INPUT', '[INVALID_INPUT] partingEdges entries must be strings.');
        }
        const ed = brep.edges.find(e => e.name === ref || e.id === ref || stableEdgeName(e) === ref);
        if (!ed) {
          throw new BrepError('INPUT', `[INVALID_INPUT] No parting edge named '${fmtD(ref)}' found on B-rep.`);
        }
        const [t0, t1] = curveDomain(ed.curve);
        const steps = isLineCurve(ed.curve) ? 4 : 24;
        for (let i = 0; i <= steps; i++) {
          pts.push(evaluateCurve(ed.curve, t0 + ((t1 - t0) * i) / steps));
        }
      }
      return pts;
    }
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

interface PreservedThroughHole {
  readonly botLoopUses: readonly { readonly edgeId: string; readonly sense: 'forward' | 'reversed' }[];
  readonly topLoopUses: readonly { readonly edgeId: string; readonly sense: 'forward' | 'reversed' }[];
  readonly botSample2D: readonly XY[];
  readonly topSample2D: readonly XY[];
  readonly wallFaces: readonly BrepFace[];
}

function dist2XY(a: XY, b: XY): number {
  return dist2(a, b);
}

function sampleLoop2D(
  loop: BrepLoop,
  coedgeById: ReadonlyMap<string, BrepCoedge>,
  edgeById: ReadonlyMap<string, BrepEdge>,
  o3: Point,
  e1: Point,
  e2: Point,
): XY[] {
  const pts: XY[] = [];
  for (const cid of loop.coedges) {
    const ce = coedgeById.get(cid);
    if (!ce) continue;
    const ed = edgeById.get(ce.edge);
    if (!ed) continue;
    const [t0, t1] = curveDomain(ed.curve);
    const isStraight = isLineCurve(ed.curve);
    const steps = isStraight ? 4 : 16;
    for (let k = 0; k < steps; k++) {
      const frac = ce.sense === 'forward' ? k / steps : 1 - k / steps;
      pts.push(projectTo2D(evaluateCurve(ed.curve, t0 + (t1 - t0) * frac), o3, e1, e2));
    }
  }
  return pts;
}

function reparameterizeOffsetRow2D(
  item: ExtractedWallLoopItem,
  rawOffset2D: readonly XY[],
  cStart2D: XY,
  cEnd2D: XY,
  shifts: readonly number[],
  levelName: string,
  tol: number,
): XY[] {
  const m = item.points2D.length;
  if (m < 2) return [cStart2D];

  if (item.isStraight) {
    const p0 = item.points2D[0];
    const p1 = item.points2D[m - 1];
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const L0 = Math.hypot(dx, dy);
    if (!(L0 > tol)) {
      throw new BrepError('GEOMETRY', `Parting-line draft encountered degenerate wall '${item.faceName}'.`);
    }
    const tDir: XY = [dx / L0, dy / L0];
    const nDir: XY = item.normals2D[0];
    const uStart = dot2(sub2(cStart2D, p0), tDir);
    const uEnd = dot2(sub2(cEnd2D, p0), tDir);
    if (!(uEnd - uStart > tol * 10)) {
      throw new BrepError(
        'GEOMETRY',
        `Parting-line draft collapsed or inverted wall '${item.faceName}' at ${levelName} boundary (span=${(uEnd - uStart).toFixed(4)} mm).`,
      );
    }
    const vStart = dot2(sub2(cStart2D, p0), nDir);
    const vEnd = dot2(sub2(cEnd2D, p0), nDir);
    const dvStart = vStart - (-shifts[0]);
    const dvEnd = vEnd - (-shifts[m - 1]);
    const out: XY[] = new Array(m);
    out[0] = [cStart2D[0], cStart2D[1]];
    out[m - 1] = [cEnd2D[0], cEnd2D[1]];
    for (let k = 1; k < m - 1; k++) {
      const frac = k / (m - 1);
      const u = uStart + (uEnd - uStart) * frac;
      const v = -shifts[k] + dvStart * (1 - frac) + dvEnd * frac;
      out[k] = [
        p0[0] + u * tDir[0] + v * nDir[0],
        p0[1] + u * tDir[1] + v * nDir[1],
      ];
    }
    return out;
  }

  // Curved segment: verify raw offset did not invert past center of curvature, then trim/extend monotonically to [cStart2D, cEnd2D].
  const cum: number[] = [0];
  for (let k = 0; k < m - 1; k++) {
    const oDx = item.points2D[k + 1][0] - item.points2D[k][0];
    const oDy = item.points2D[k + 1][1] - item.points2D[k][1];
    const nDx = rawOffset2D[k + 1][0] - rawOffset2D[k][0];
    const nDy = rawOffset2D[k + 1][1] - rawOffset2D[k][1];
    if (oDx * nDx + oDy * nDy <= 0) {
      throw new BrepError(
        'GEOMETRY',
        `Parting-line draft inverted curved wall '${item.faceName}' at ${levelName} boundary (draft offset exceeds local radius of curvature).`,
      );
    }
    cum.push(cum[k] + Math.hypot(nDx, nDy));
  }
  const totalLen = cum[m - 1];
  if (!(totalLen > tol * 10)) {
    throw new BrepError('GEOMETRY', `Parting-line draft collapsed curved wall '${item.faceName}' at ${levelName} boundary.`);
  }

  const startTanRaw: XY = [rawOffset2D[1][0] - rawOffset2D[0][0], rawOffset2D[1][1] - rawOffset2D[0][1]];
  const startTanLen = len2(startTanRaw);
  const tStart: XY = startTanLen > 1e-12 ? [startTanRaw[0] / startTanLen, startTanRaw[1] / startTanLen] : [1, 0];
  const endTanRaw: XY = [rawOffset2D[m - 1][0] - rawOffset2D[m - 2][0], rawOffset2D[m - 1][1] - rawOffset2D[m - 2][1]];
  const endTanLen = len2(endTanRaw);
  const tEnd: XY = endTanLen > 1e-12 ? [endTanRaw[0] / endTanLen, endTanRaw[1] / endTanLen] : [1, 0];

  const projectArcLen = (pt: XY, preferEnd: boolean): number => {
    const sBefore = dot2([pt[0] - rawOffset2D[0][0], pt[1] - rawOffset2D[0][1]], tStart);
    if (!preferEnd && sBefore < 0) return sBefore;
    const sAfter = dot2([pt[0] - rawOffset2D[m - 1][0], pt[1] - rawOffset2D[m - 1][1]], tEnd);
    if (preferEnd && sAfter > 0) return totalLen + sAfter;
    let bestD2 = Infinity;
    let bestS = preferEnd ? totalLen : 0;
    for (let k = 0; k < m - 1; k++) {
      const a = rawOffset2D[k];
      const b = rawOffset2D[k + 1];
      const sx = b[0] - a[0];
      const sy = b[1] - a[1];
      const segLen2 = sx * sx + sy * sy;
      if (!(segLen2 > 1e-24)) continue;
      const t = clamp(((pt[0] - a[0]) * sx + (pt[1] - a[1]) * sy) / segLen2, 0, 1);
      const px = a[0] + t * sx;
      const py = a[1] + t * sy;
      const d2 = (pt[0] - px) * (pt[0] - px) + (pt[1] - py) * (pt[1] - py);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestS = cum[k] + t * Math.sqrt(segLen2);
      }
    }
    if (!preferEnd && sBefore < 0) return sBefore;
    if (preferEnd && sAfter > 0) return totalLen + sAfter;
    return bestS;
  };

  const sStart = projectArcLen(cStart2D, false);
  const sEnd = projectArcLen(cEnd2D, true);
  if (!(sEnd - sStart > tol * 10)) {
    throw new BrepError(
      'GEOMETRY',
      `Parting-line draft collapsed or inverted curved wall '${item.faceName}' at ${levelName} boundary.`,
    );
  }

  const evalPolylineAt = (s: number): XY => {
    if (s <= 0) {
      const denom = Math.max(1e-12, -sStart);
      const alpha = clamp((s - sStart) / denom, 0, 1);
      return [
        cStart2D[0] + (rawOffset2D[0][0] - cStart2D[0]) * alpha,
        cStart2D[1] + (rawOffset2D[0][1] - cStart2D[1]) * alpha,
      ];
    }
    if (s >= totalLen) {
      const denom = Math.max(1e-12, sEnd - totalLen);
      const alpha = clamp((s - totalLen) / denom, 0, 1);
      return [
        rawOffset2D[m - 1][0] + (cEnd2D[0] - rawOffset2D[m - 1][0]) * alpha,
        rawOffset2D[m - 1][1] + (cEnd2D[1] - rawOffset2D[m - 1][1]) * alpha,
      ];
    }
    let lo = 0;
    let hi = m - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (cum[mid] <= s) lo = mid;
      else hi = mid - 1;
    }
    const segLen = cum[lo + 1] - cum[lo];
    const alpha = segLen > 1e-15 ? (s - cum[lo]) / segLen : 0;
    const a = rawOffset2D[lo];
    const b = rawOffset2D[lo + 1];
    return [a[0] + (b[0] - a[0]) * alpha, a[1] + (b[1] - a[1]) * alpha];
  };

  const baseStart = evalPolylineAt(sStart);
  const baseEnd = evalPolylineAt(sEnd);
  const errStart: XY = sub2(cStart2D, baseStart);
  const errEnd: XY = sub2(cEnd2D, baseEnd);

  const out: XY[] = new Array(m);
  out[0] = [cStart2D[0], cStart2D[1]];
  out[m - 1] = [cEnd2D[0], cEnd2D[1]];
  for (let k = 1; k < m - 1; k++) {
    const frac = k / (m - 1);
    const s = sStart + (sEnd - sStart) * frac;
    const p = evalPolylineAt(s);
    out[k] = [
      p[0] + errStart[0] * (1 - frac) + errEnd[0] * frac,
      p[1] + errStart[1] * (1 - frac) + errEnd[1] * frac,
    ];
  }
  return out;
}

function segmentsProperlyIntersect2D(a0: XY, a1: XY, b0: XY, b1: XY, eps: number): boolean {
  const cross2 = (o: XY, p: XY, q: XY): number => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const minAx = Math.min(a0[0], a1[0]) - eps;
  const maxAx = Math.max(a0[0], a1[0]) + eps;
  const minAy = Math.min(a0[1], a1[1]) - eps;
  const maxAy = Math.max(a0[1], a1[1]) + eps;
  const minBx = Math.min(b0[0], b1[0]) - eps;
  const maxBx = Math.max(b0[0], b1[0]) + eps;
  const minBy = Math.min(b0[1], b1[1]) - eps;
  const maxBy = Math.max(b0[1], b1[1]) + eps;
  if (maxAx < minBx || maxBx < minAx || maxAy < minBy || maxBy < minAy) return false;
  const c1 = cross2(a0, a1, b0);
  const c2 = cross2(a0, a1, b1);
  const c3 = cross2(b0, b1, a0);
  const c4 = cross2(b0, b1, a1);
  const scaleA = dist2XY(a0, a1);
  const scaleB = dist2XY(b0, b1);
  const thr = Math.max(1e-12, eps * Math.max(scaleA, scaleB));
  return ((c1 > thr && c2 < -thr) || (c1 < -thr && c2 > thr))
    && ((c3 > thr && c4 < -thr) || (c3 < -thr && c4 > thr));
}

function flattenClosedRows2D(rows: readonly (readonly XY[])[]): XY[] {
  const ring: XY[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    for (let k = 0; k < r.length - 1; k++) {
      ring.push(r[k]);
    }
  }
  return ring;
}

function validateClosedLoop2D(ring: readonly XY[], label: string, tol: number): void {
  const n = ring.length;
  if (n < 3) {
    throw new BrepError('GEOMETRY', `Parting-line draft collapsed ${label} boundary loop.`);
  }
  let twiceArea = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    twiceArea += a[0] * b[1] - b[0] * a[1];
  }
  if (!(twiceArea > tol * tol * 100)) {
    throw new BrepError(
      'GEOMETRY',
      `Parting-line draft inverted or collapsed ${label} boundary loop (signed area=${(0.5 * twiceArea).toFixed(4)} mm^2).`,
    );
  }
  for (let i = 0; i < n; i++) {
    const a0 = ring[i];
    const a1 = ring[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b0 = ring[j];
      const b1 = ring[(j + 1) % n];
      if (segmentsProperlyIntersect2D(a0, a1, b0, b1, tol)) {
        throw new BrepError(
          'GEOMETRY',
          `Parting-line draft produced a self-intersecting ${label} boundary loop.`,
        );
      }
    }
  }
}

function minDistPointToPolygon2D(pt: XY, ring: readonly XY[]): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const sx = b[0] - a[0];
    const sy = b[1] - a[1];
    const l2 = sx * sx + sy * sy;
    const t = l2 > 1e-24 ? clamp(((pt[0] - a[0]) * sx + (pt[1] - a[1]) * sy) / l2, 0, 1) : 0;
    const d = Math.hypot(pt[0] - (a[0] + t * sx), pt[1] - (a[1] + t * sy));
    if (d < best) best = d;
  }
  return best;
}

function makePlanarWallSurface(
  id: string,
  p0: XY,
  t2: XY,
  uMin: number,
  uMax: number,
  zLo: number,
  zHi: number,
  o3: Point,
  e1: Point,
  e2: Point,
  d: Point,
): Surface {
  const p00 = liftTo3D([p0[0] + uMin * t2[0], p0[1] + uMin * t2[1]], zLo, o3, e1, e2, d);
  const p10 = liftTo3D([p0[0] + uMax * t2[0], p0[1] + uMax * t2[1]], zLo, o3, e1, e2, d);
  const p01 = liftTo3D([p0[0] + uMin * t2[0], p0[1] + uMin * t2[1]], zHi, o3, e1, e2, d);
  const p11 = liftTo3D([p0[0] + uMax * t2[0], p0[1] + uMax * t2[1]], zHi, o3, e1, e2, d);
  const surf: Surface = {
    kind: 'surface',
    id: safeId(id),
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[p00, p01], [p10, p11]],
    weights: [[1, 1], [1, 1]],
  };
  validateSurface(surf);
  return surf;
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
): {
  readonly botCap: BrepFace;
  readonly topCap: BrepFace;
  readonly items: readonly ExtractedWallLoopItem[];
  readonly holes: readonly PreservedThroughHole[];
} | null {
  if (brep.shells.length !== 1) {
    throw new BrepError(
      'GEOMETRY',
      'Parting-line draft does not support multi-shell or internal-cavity solids without explicit shell preservation.',
    );
  }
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

  const loopById = indexById(brep.loops);
  const coedgeById = indexById(brep.coedges);
  const edgeById = indexById(brep.edges);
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
    const isStraight = isLineCurve(ed.curve);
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

  // Extract and validate all prismatic through-holes (inner loops on botCap & topCap) so none are ever silently dropped.
  const outerFaceIds = new Set<string>([botCap.id, topCap.id, ...items.map(it => it.face.id)]);
  const botInnerLoopIds = botCap.loops.filter(lid => loopById.get(lid)?.kind === 'inner');
  const topInnerLoopIds = topCap.loops.filter(lid => loopById.get(lid)?.kind === 'inner');

  if (botInnerLoopIds.length !== topInnerLoopIds.length) {
    throw new BrepError(
      'GEOMETRY',
      'Parting-line draft requires matching through-hole inner loops on both end caps; blind pockets or unmatched cap holes cannot be silently removed.',
    );
  }

  const topInnerLoopByEdge = new Map<string, string>();
  for (const tid of topInnerLoopIds) {
    const tl = loopById.get(tid)!;
    for (const cid of tl.coedges) {
      topInnerLoopByEdge.set(coedgeById.get(cid)!.edge, tid);
    }
  }
  const botInnerLoopByEdge = new Map<string, string>();
  for (const bid of botInnerLoopIds) {
    const bl = loopById.get(bid)!;
    for (const cid of bl.coedges) {
      botInnerLoopByEdge.set(coedgeById.get(cid)!.edge, bid);
    }
  }

  const holes: PreservedThroughHole[] = [];
  const claimedTopLoops = new Set<string>();
  const claimedHoleFaces = new Set<string>();

  for (const bid of botInnerLoopIds) {
    const bLoop = loopById.get(bid)!;
    const queue: BrepFace[] = [];
    const compFaces = new Map<string, BrepFace>();
    for (const cid of bLoop.coedges) {
      const eid = coedgeById.get(cid)!.edge;
      for (const adj of facesByEdge.get(eid) ?? []) {
        if (adj.id === botCap.id) continue;
        if (outerFaceIds.has(adj.id)) {
          throw new BrepError(
            'GEOMETRY',
            'Parting-line draft cannot preserve a hole wall that merges directly with the outer perimeter.',
          );
        }
        if (!compFaces.has(adj.id)) {
          compFaces.set(adj.id, adj);
          queue.push(adj);
        }
      }
    }

    const touchedTopLoops = new Set<string>();
    const touchedBotLoops = new Set<string>([bid]);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (selectedIds.has(cur.id)) {
        throw new BrepError(
          'GEOMETRY',
          `Parting-line draft on interior hole face '${stableFaceName(cur)}' is not supported; select outer perimeter walls only.`,
        );
      }
      for (const lid of cur.loops) {
        const lp = loopById.get(lid)!;
        for (const cid of lp.coedges) {
          const eid = coedgeById.get(cid)!.edge;
          const hitTop = topInnerLoopByEdge.get(eid);
          if (hitTop) touchedTopLoops.add(hitTop);
          const hitBot = botInnerLoopByEdge.get(eid);
          if (hitBot) touchedBotLoops.add(hitBot);
          for (const adj of facesByEdge.get(eid) ?? []) {
            if (adj.id === botCap.id || adj.id === topCap.id) continue;
            if (outerFaceIds.has(adj.id)) {
              throw new BrepError(
                'GEOMETRY',
                'Parting-line draft cannot preserve non-isolated interior hole topology connected to outer walls.',
              );
            }
            if (!compFaces.has(adj.id)) {
              compFaces.set(adj.id, adj);
              queue.push(adj);
            }
          }
        }
      }
    }

    if (touchedBotLoops.size !== 1 || touchedTopLoops.size !== 1) {
      throw new BrepError(
        'GEOMETRY',
        'Parting-line draft requires each through-hole to connect a single bottom cap inner loop to a single top cap inner loop.',
      );
    }
    const [tid] = [...touchedTopLoops];
    if (claimedTopLoops.has(tid)) {
      throw new BrepError(
        'GEOMETRY',
        'Parting-line draft encountered branching through-hole topology across cap inner loops.',
      );
    }
    claimedTopLoops.add(tid);
    for (const fid of compFaces.keys()) {
      if (claimedHoleFaces.has(fid)) {
        throw new BrepError('GEOMETRY', 'Parting-line draft encountered overlapping through-hole wall faces.');
      }
      claimedHoleFaces.add(fid);
    }

    const tLoop = loopById.get(tid)!;
    holes.push({
      botLoopUses: bLoop.coedges.map(cid => {
        const ce = coedgeById.get(cid)!;
        return { edgeId: ce.edge, sense: ce.sense };
      }),
      topLoopUses: tLoop.coedges.map(cid => {
        const ce = coedgeById.get(cid)!;
        return { edgeId: ce.edge, sense: ce.sense };
      }),
      botSample2D: sampleLoop2D(bLoop, coedgeById, edgeById, o3, e1, e2),
      topSample2D: sampleLoop2D(tLoop, coedgeById, edgeById, o3, e1, e2),
      wallFaces: [...compFaces.values()],
    });
  }

  // Refuse if any unaccounted faces (e.g. side-drilled cross-holes, stepped pockets) would be silently dropped.
  if (outerFaceIds.size + claimedHoleFaces.size !== brep.faces.length) {
    throw new BrepError(
      'GEOMETRY',
      'Parting-line draft encountered non-prismatic features (side cross-holes, blind pockets, or stepped recesses) that cannot be preserved without geometry loss.',
    );
  }

  return { botCap, topCap, items, holes };
}

export function draftFromPartingLine(
  brep: Brep,
  options: PartingLineDraftOptions,
): PartingLineDraftResult {
  assertDraftArgs<PartingLineDraftOptions>(brep, options);
  if (options.mode !== undefined && options.mode !== 'one-sided' && options.mode !== 'two-sided' && options.mode !== 'step') {
    throw new BrepError('INPUT', `[INVALID_INPUT] mode must be 'one-sided', 'two-sided', or 'step' (got ${fmtD(options.mode)}).`);
  }
  if (options.side !== undefined && options.side !== 'upper' && options.side !== 'lower') {
    throw new BrepError('INPUT', `[INVALID_INPUT] side must be 'upper' or 'lower' (got ${fmtD(options.side)}).`);
  }
  if (
    options.samplesPerSegment !== undefined
    && !(typeof options.samplesPerSegment === 'number' && Number.isFinite(options.samplesPerSegment) && options.samplesPerSegment >= 2)
  ) {
    throw new BrepError('INPUT', `[INVALID_INPUT] samplesPerSegment must be a finite number >= 2 (got ${fmtD(options.samplesPerSegment)}).`);
  }
  if (options.partingCoordinate !== undefined && !Number.isFinite(options.partingCoordinate)) {
    throw new BrepError('INPUT', `[INVALID_INPUT] partingCoordinate must be finite (got ${fmtD(options.partingCoordinate)}).`);
  }
  if (options.stepOffsetMM !== undefined && !Number.isFinite(options.stepOffsetMM)) {
    throw new BrepError('INPUT', `[INVALID_INPUT] stepOffsetMM must be finite (got ${fmtD(options.stepOffsetMM)}).`);
  }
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
  const o3: Point = subScaled(firstV, d, dot(firstV, d));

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
    const inputInnerLoopCount = working.loops.filter(l => l.kind === 'inner').length;
    const exactInnerLoopCount = exact ? exact.loops.filter(l => l.kind === 'inner').length : 0;
    if (exact && exactInnerLoopCount >= inputInnerLoopCount) {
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

  const samplesPerSeg = clamp(Math.round(options.samplesPerSegment ?? 8), 2, 32);
  const extracted = extractPrismaticOuterLoop(working, e1, e2, d, o3, sMin, sMax, selectedIds, samplesPerSeg);
  if (!extracted) {
    throw new BrepError('GEOMETRY', '3D parting-line draft requires a closed prismatic solid with planar end caps perpendicular to pullDirection.');
  }

  const items = extracted.items;
  const holes = extracted.holes;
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

  const hasStep = mode === 'step';
  const rawScaleMM = geometryScaleMM(working.vertices.map(v => v.point));
  const rawTol = linearToleranceMM(rawScaleMM);

  // 1. Compute exact 2D miter corners at every corner j = 0..nSeg-1 BEFORE reparameterizing interior samples.
  const botCorners2D: XY[] = new Array(nSeg);
  const stepCorners2D: XY[] = new Array(nSeg);
  const topCorners2D: XY[] = new Array(nSeg);
  for (let i = 0; i < nSeg; i++) {
    const j = (i + 1) % nSeg;
    const sCorner = partSBySeg[j][0];
    const selI = items[i].selected;
    const selJ = items[j].selected;
    botCorners2D[j] = computeMitredCorner2D(
      items,
      i,
      j,
      selI ? (sCorner - sMin) * slopeDn : 0,
      selJ ? (sCorner - sMin) * slopeDn : 0,
    );
    stepCorners2D[j] = computeMitredCorner2D(
      items,
      i,
      j,
      selI ? stepOffset : 0,
      selJ ? stepOffset : 0,
    );
    topCorners2D[j] = computeMitredCorner2D(
      items,
      i,
      j,
      selI ? stepOffset + (sMax - sCorner) * slopeUp : 0,
      selJ ? stepOffset + (sMax - sCorner) * slopeUp : 0,
    );
  }

  // 2. Reparameterize interior samples monotonically between mitered corners (no fold-back or self-intersection!).
  const botRows2D: XY[][] = [];
  const partLoRows2D: XY[][] = [];
  const partHiRows2D: XY[][] = [];
  const topRows2D: XY[][] = [];
  const botPts3: Point[][] = [];
  const partLoPts3: Point[][] = [];
  const partHiPts3: Point[][] = [];
  const topPts3: Point[][] = [];

  for (let i = 0; i < nSeg; i++) {
    const j = (i + 1) % nSeg;
    const it = items[i];
    const m = it.points2D.length;
    const sArr = partSBySeg[i];

    const rawBot2D: XY[] = [];
    const rawStep2D: XY[] = [];
    const rawTop2D: XY[] = [];
    const botShifts: number[] = [];
    const stepShifts: number[] = [];
    const topShifts: number[] = [];

    for (let k = 0; k < m; k++) {
      const sP = sArr[k];
      const p2 = it.points2D[k];
      const n2 = it.normals2D[k];
      const shiftBot = it.selected ? (sP - sMin) * slopeDn : 0;
      const shiftStep = it.selected ? stepOffset : 0;
      const shiftTop = it.selected ? shiftStep + (sMax - sP) * slopeUp : 0;
      botShifts.push(shiftBot);
      stepShifts.push(shiftStep);
      topShifts.push(shiftTop);
      rawBot2D.push([p2[0] - shiftBot * n2[0], p2[1] - shiftBot * n2[1]]);
      rawStep2D.push([p2[0] - shiftStep * n2[0], p2[1] - shiftStep * n2[1]]);
      rawTop2D.push([p2[0] - shiftTop * n2[0], p2[1] - shiftTop * n2[1]]);
    }

    const bot2D = reparameterizeOffsetRow2D(it, rawBot2D, botCorners2D[i], botCorners2D[j], botShifts, 'bottom cap', rawTol);
    const step2D = hasStep
      ? reparameterizeOffsetRow2D(it, rawStep2D, stepCorners2D[i], stepCorners2D[j], stepShifts, 'step parting', rawTol)
      : it.points2D.map(p => [p[0], p[1]] as XY);
    const top2D = reparameterizeOffsetRow2D(it, rawTop2D, topCorners2D[i], topCorners2D[j], topShifts, 'top cap', rawTol);
    const partLo2D = it.points2D.map(p => [p[0], p[1]] as XY);

    botRows2D.push(bot2D);
    partLoRows2D.push(partLo2D);
    partHiRows2D.push(step2D);
    topRows2D.push(top2D);

    const bRow: Point[] = [];
    const plRow: Point[] = [];
    const phRow: Point[] = [];
    const tRow: Point[] = [];
    for (let k = 0; k < m; k++) {
      const sP = sArr[k];
      bRow.push(liftTo3D(bot2D[k], sMin, o3, e1, e2, d));
      plRow.push(liftTo3D(partLo2D[k], sP, o3, e1, e2, d));
      phRow.push(liftTo3D(step2D[k], sP, o3, e1, e2, d));
      tRow.push(liftTo3D(top2D[k], sMax, o3, e1, e2, d));
    }
    // Enforce exact corner height agreement across neighboring walls.
    plRow[0] = liftTo3D(partLo2D[0], partSBySeg[i][0], o3, e1, e2, d);
    plRow[m - 1] = liftTo3D(partLo2D[m - 1], partSBySeg[j][0], o3, e1, e2, d);
    phRow[0] = liftTo3D(stepCorners2D[i], partSBySeg[i][0], o3, e1, e2, d);
    phRow[m - 1] = liftTo3D(stepCorners2D[j], partSBySeg[j][0], o3, e1, e2, d);

    botPts3.push(bRow);
    partLoPts3.push(plRow);
    partHiPts3.push(phRow);
    topPts3.push(tRow);
  }

  const scaleMM = geometryScaleMM([...botPts3.flat(), ...topPts3.flat()]);
  const tol = linearToleranceMM(scaleMM);

  // Validate closed outer loops have positive signed area and zero self-intersections.
  const botRing2D = flattenClosedRows2D(botRows2D);
  const stepRing2D = hasStep ? flattenClosedRows2D(partHiRows2D) : null;
  const topRing2D = flattenClosedRows2D(topRows2D);
  validateClosedLoop2D(botRing2D, 'bottom cap', tol);
  if (stepRing2D) validateClosedLoop2D(stepRing2D, 'step parting', tol);
  validateClosedLoop2D(topRing2D, 'top cap', tol);

  // Verify every preserved through-hole stays strictly inside the drafted outer perimeter at all levels.
  if (holes.length > 0) {
    const holeClearance = tol * 10;
    const checkLoopClearance = (pts: readonly XY[], outerRing: readonly XY[], label: string): void => {
      for (const pt of pts) {
        if (!pointInPolygon2D(pt, outerRing) || minDistPointToPolygon2D(pt, outerRing) <= holeClearance) {
          throw new BrepError(
            'GEOMETRY',
            `Parting-line draft intrudes on an existing through-hole inner loop at ${label} boundary.`,
          );
        }
      }
    };
    for (const h of holes) {
      checkLoopClearance(h.botSample2D, botRing2D, 'bottom cap');
      if (stepRing2D) checkLoopClearance(h.botSample2D, stepRing2D, 'step parting');
      checkLoopClearance(h.topSample2D, topRing2D, 'top cap');
    }
  }

  const vertices: { id: string; point: Point; tolerance?: number }[] = [];
  const edges: { id: string; name?: string; curve: Curve; vertices: [string, string]; tolerance?: number }[] = [];
  const faces: BrepFaceInput[] = [];
  const curveOf = new Map<string, Curve>();

  const hasStepCorner: boolean[] = Array.from(
    { length: nSeg },
    (_, k) => hasStep && dist(partLoPts3[k][0], partHiPts3[k][0]) > tol * 2,
  );
  const upperCornerVid = (k: number): string => (hasStepCorner[k] ? `${opId}_phv${k}` : `${opId}_plv${k}`);
  const upperCornerPt = (k: number): Point => (hasStepCorner[k] ? partHiPts3[k][0] : partLoPts3[k][0]);

  for (let k = 0; k < nSeg; k++) {
    vertices.push({ id: `${opId}_bv${k}`, point: botPts3[k][0], tolerance: 1e-6 });
    vertices.push({ id: `${opId}_plv${k}`, point: partLoPts3[k][0], tolerance: 1e-6 });
    if (hasStepCorner[k]) {
      vertices.push({ id: `${opId}_phv${k}`, point: partHiPts3[k][0], tolerance: 1e-6 });
    }
    vertices.push({ id: `${opId}_tv${k}`, point: topPts3[k][0], tolerance: 1e-6 });
  }

  // Track per-wall unselected step transition topology so unselected walls emit zero degenerate edges/faces.
  interface UnselectedStepWallPlan {
    readonly isPlanarSurface: boolean;
    readonly p0: XY;
    readonly t2: XY;
    readonly uMin: number;
    readonly uMax: number;
    readonly startInward: boolean;
    readonly startOutward: boolean;
    readonly endInward: boolean;
    readonly endOutward: boolean;
  }
  const unselectedStepPlans = new Map<number, UnselectedStepWallPlan>();

  const partingEdgeNames: string[] = [];
  const splitFaceNames: string[] = [];
  const stepFaceNames: string[] = [];

  for (let k = 0; k < nSeg; k++) {
    const kn = (k + 1) % nSeg;
    const it = items[k];
    const cBot = makePolylineCurve(`${opId}_bc${k}`, botPts3[k]);
    const cTop = makePolylineCurve(`${opId}_tc${k}`, topPts3[k]);
    const cSeamLo = lineCurve(`${opId}_slo${k}`, botPts3[k][0], partLoPts3[k][0]);
    const cSeamHi = lineCurve(`${opId}_shi${k}`, upperCornerPt(k), topPts3[k][0]);

    validateCurve(cBot);
    curveOf.set(`${opId}_be${k}`, cBot);
    edges.push({ id: `${opId}_be${k}`, vertices: [`${opId}_bv${k}`, `${opId}_bv${kn}`], curve: cBot, tolerance: 1e-6 });

    validateCurve(cTop);
    curveOf.set(`${opId}_te${k}`, cTop);
    edges.push({ id: `${opId}_te${k}`, vertices: [`${opId}_tv${k}`, `${opId}_tv${kn}`], curve: cTop, tolerance: 1e-6 });

    validateCurve(cSeamLo);
    curveOf.set(`${opId}_selo${k}`, cSeamLo);
    edges.push({ id: `${opId}_selo${k}`, vertices: [`${opId}_bv${k}`, `${opId}_plv${k}`], curve: cSeamLo, tolerance: 1e-6 });

    validateCurve(cSeamHi);
    curveOf.set(`${opId}_sehi${k}`, cSeamHi);
    edges.push({ id: `${opId}_sehi${k}`, vertices: [upperCornerVid(k), `${opId}_tv${k}`], curve: cSeamHi, tolerance: 1e-6 });

    if (hasStepCorner[k]) {
      const cStepSeam = lineCurve(`${opId}_sstep${k}`, partLoPts3[k][0], partHiPts3[k][0]);
      validateCurve(cStepSeam);
      curveOf.set(`${opId}_sest${k}`, cStepSeam);
      edges.push({ id: `${opId}_sest${k}`, vertices: [`${opId}_plv${k}`, `${opId}_phv${k}`], curve: cStepSeam, tolerance: 1e-6 });
    }

    const peName = `parting_${it.faceName}`;

    if (!hasStep) {
      const cPartLo = makePolylineCurve(`${opId}_plc${k}`, partLoPts3[k]);
      validateCurve(cPartLo);
      curveOf.set(`${opId}_ple${k}`, cPartLo);
      edges.push({ id: `${opId}_ple${k}`, name: peName, vertices: [`${opId}_plv${k}`, `${opId}_plv${kn}`], curve: cPartLo, tolerance: 1e-6 });
      partingEdgeNames.push(peName);
    } else if (it.selected) {
      if (!hasStepCorner[k] || !hasStepCorner[kn]) {
        throw new BrepError(
          'GEOMETRY',
          `Step draft produced a degenerate zero-length step corner on selected wall '${it.faceName}'.`,
        );
      }
      const cPartLo = makePolylineCurve(`${opId}_plc${k}`, partLoPts3[k]);
      const cPartHi = makePolylineCurve(`${opId}_phc${k}`, partHiPts3[k]);
      validateCurve(cPartLo);
      curveOf.set(`${opId}_ple${k}`, cPartLo);
      edges.push({ id: `${opId}_ple${k}`, name: peName, vertices: [`${opId}_plv${k}`, `${opId}_plv${kn}`], curve: cPartLo, tolerance: 1e-6 });
      partingEdgeNames.push(peName);

      validateCurve(cPartHi);
      curveOf.set(`${opId}_phe${k}`, cPartHi);
      edges.push({ id: `${opId}_phe${k}`, vertices: [`${opId}_phv${k}`, `${opId}_phv${kn}`], curve: cPartHi, tolerance: 1e-6 });
    } else {
      // Unselected wall in step mode: NEVER emit a zero-area step face or zero-length step seam!
      const stepAtStart = hasStepCorner[k];
      const stepAtEnd = hasStepCorner[kn];
      if (!stepAtStart && !stepAtEnd) {
        const cPartLo = makePolylineCurve(`${opId}_plc${k}`, partLoPts3[k]);
        validateCurve(cPartLo);
        curveOf.set(`${opId}_ple${k}`, cPartLo);
        edges.push({ id: `${opId}_ple${k}`, name: peName, vertices: [`${opId}_plv${k}`, `${opId}_plv${kn}`], curve: cPartLo, tolerance: 1e-6 });
        partingEdgeNames.push(peName);
      } else {
        if (!it.isStraight) {
          throw new BrepError(
            'GEOMETRY',
            `Step draft partial selection adjacent to unselected curved wall '${it.faceName}' requires selecting the adjacent curved wall or enabling tangent propagation.`,
          );
        }
        const p0 = it.points2D[0];
        const p1 = it.points2D[it.points2D.length - 1];
        const L0 = dist2XY(p0, p1);
        const t2: XY = [(p1[0] - p0[0]) / L0, (p1[1] - p0[1]) / L0];
        const n2: XY = it.normals2D[0];
        const dStart = stepAtStart ? dot2([stepCorners2D[k][0] - p0[0], stepCorners2D[k][1] - p0[1]], n2) : 0;
        const dEnd = stepAtEnd ? dot2([stepCorners2D[kn][0] - p0[0], stepCorners2D[kn][1] - p0[1]], n2) : 0;
        if (Math.abs(dStart) > tol * 10 || Math.abs(dEnd) > tol * 10) {
          throw new BrepError(
            'GEOMETRY',
            `Step draft transition at unselected wall '${it.faceName}' is non-coplanar (enable tangentPropagation or select adjacent tangent walls together).`,
          );
        }
        const b0 = stepAtStart ? dot2([stepCorners2D[k][0] - p0[0], stepCorners2D[k][1] - p0[1]], t2) : 0;
        const b1 = stepAtEnd ? dot2([stepCorners2D[kn][0] - p0[0], stepCorners2D[kn][1] - p0[1]], t2) : L0;
        const mid0 = Math.max(0, b0);
        const mid1 = Math.min(L0, b1);
        if (!(mid1 - mid0 > tol * 10)) {
          throw new BrepError(
            'GEOMETRY',
            `Step draft offset collapsed unselected wall '${it.faceName}' at parting boundary.`,
          );
        }
        const startInward = stepAtStart && b0 > tol * 2;
        const startOutward = stepAtStart && b0 < -tol * 2;
        const endInward = stepAtEnd && b1 < L0 - tol * 2;
        const endOutward = stepAtEnd && b1 > L0 + tol * 2;
        const midStartVid = startInward ? `${opId}_phv${k}` : `${opId}_plv${k}`;
        const midEndVid = endInward ? `${opId}_phv${kn}` : `${opId}_plv${kn}`;
        const midStartPt = startInward ? partHiPts3[k][0] : partLoPts3[k][0];
        const midEndPt = endInward ? partHiPts3[kn][0] : partLoPts3[kn][0];

        const mPts = it.points2D.length;
        const midPts3: Point[] = [];
        for (let idx = 0; idx < mPts; idx++) {
          if (idx === 0) {
            midPts3.push(midStartPt);
          } else if (idx === mPts - 1) {
            midPts3.push(midEndPt);
          } else {
            const frac = idx / (mPts - 1);
            const u = mid0 + (mid1 - mid0) * frac;
            const xy: XY = [p0[0] + u * t2[0], p0[1] + u * t2[1]];
            const sMid = heightField.isNonPlanar
              ? evalPartingSFromSamples(heightField.samples2D, xy)
              : partSBySeg[k][0];
            midPts3.push(liftTo3D(xy, sMid, o3, e1, e2, d));
          }
        }
        const cMid = heightField.isNonPlanar
          ? makePolylineCurve(`${opId}_plc${k}`, midPts3)
          : lineCurve(`${opId}_plc${k}`, midStartPt, midEndPt);
        validateCurve(cMid);
        curveOf.set(`${opId}_ple${k}`, cMid);
        edges.push({ id: `${opId}_ple${k}`, name: peName, vertices: [midStartVid, midEndVid], curve: cMid, tolerance: 1e-6 });
        partingEdgeNames.push(peName);

        unselectedStepPlans.set(k, {
          isPlanarSurface: true,
          p0,
          t2,
          uMin: Math.min(0, b0, b1) - Math.max(1, 0.1 * L0),
          uMax: Math.max(L0, b0, b1) + Math.max(1, 0.1 * L0),
          startInward,
          startOutward,
          endInward,
          endOutward,
        });
      }
    }
  }

  for (let k = 0; k < nSeg; k++) {
    const kn = (k + 1) % nSeg;
    const it = items[k];
    const midN2 = it.normals2D[Math.floor(it.normals2D.length / 2)];
    const outW3 = addScaled(scale(e1, midN2[0]), e2, midN2[1]);

    const cBot = curveOf.get(`${opId}_be${k}`)!;
    const cPartLo = curveOf.get(`${opId}_ple${k}`)!;
    const cTop = curveOf.get(`${opId}_te${k}`)!;

    if (hasStep && it.selected) {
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

      const cPartHi = curveOf.get(`${opId}_phe${k}`)!;
      const surfStep = makeRuledSurface(`${opId}_fst_${k}`, cPartLo, cPartHi);
      const stepOutward = stepOffset > 0 ? d : neg(d);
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
    } else if (hasStep && unselectedStepPlans.has(k)) {
      const plan = unselectedStepPlans.get(k)!;
      const padH = Math.max(1, 0.1 * H);
      const surfLo = makePlanarWallSurface(
        `${opId}_flo_${k}`,
        plan.p0,
        plan.t2,
        plan.uMin,
        plan.uMax,
        sMin - padH,
        sMax + padH,
        o3,
        e1,
        e2,
        d,
      );
      const senseLo = surfaceSenseForOutward(surfLo, outW3);
      const loUses: { edge: string; sense: 'forward' | 'reversed' }[] = [
        { edge: `${opId}_be${k}`, sense: 'forward' },
        { edge: `${opId}_selo${kn}`, sense: 'forward' },
      ];
      if (plan.endInward) loUses.push({ edge: `${opId}_sest${kn}`, sense: 'forward' });
      loUses.push({ edge: `${opId}_ple${k}`, sense: 'reversed' });
      if (plan.startInward) loUses.push({ edge: `${opId}_sest${k}`, sense: 'reversed' });
      loUses.push({ edge: `${opId}_selo${k}`, sense: 'reversed' });

      const loName = `${it.faceName}.lo`;
      splitFaceNames.push(loName);
      faces.push({
        id: `${opId}_flo_${k}`,
        name: loName,
        surface: surfLo,
        sense: senseLo,
        analytic: planeDescriptorFromBilinear(surfLo, senseLo) ?? undefined,
        loops: [{ kind: 'outer', uses: loUses }],
      });

      const surfHi = makePlanarWallSurface(
        `${opId}_fhi_${k}`,
        plan.p0,
        plan.t2,
        plan.uMin,
        plan.uMax,
        sMin - padH,
        sMax + padH,
        o3,
        e1,
        e2,
        d,
      );
      const senseHi = surfaceSenseForOutward(surfHi, outW3);
      const hiUses: { edge: string; sense: 'forward' | 'reversed' }[] = [];
      if (plan.startOutward) hiUses.push({ edge: `${opId}_sest${k}`, sense: 'reversed' });
      hiUses.push({ edge: `${opId}_ple${k}`, sense: 'forward' });
      if (plan.endOutward) hiUses.push({ edge: `${opId}_sest${kn}`, sense: 'forward' });
      hiUses.push(
        { edge: `${opId}_sehi${kn}`, sense: 'forward' },
        { edge: `${opId}_te${k}`, sense: 'reversed' },
        { edge: `${opId}_sehi${k}`, sense: 'reversed' },
      );

      const hiName = `${it.faceName}.hi`;
      splitFaceNames.push(hiName);
      faces.push({
        id: `${opId}_fhi_${k}`,
        name: hiName,
        surface: surfHi,
        sense: senseHi,
        analytic: planeDescriptorFromBilinear(surfHi, senseHi) ?? undefined,
        loops: [{ kind: 'outer', uses: hiUses }],
      });
    } else {
      // Standard one-sided / two-sided OR unselected wall in step mode with neither neighbor stepped.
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

  // Clone verified prismatic through-hole vertices, edges, wall faces, and cap inner loops intact.
  const botInnerLoops: { kind: 'inner'; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] = [];
  const topInnerLoops: { kind: 'inner'; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] = [];
  const clonedHolePoints: Point[] = [];

  if (holes.length > 0) {
    const origVertById = indexById(working.vertices);
    const origEdgeById = indexById(working.edges);
    const origLoopById = indexById(working.loops);
    const origCoedgeById = indexById(working.coedges);
    const vertIdMap = new Map<string, string>();
    const edgeIdMap = new Map<string, string>();
    let vCounter = 0;
    let eCounter = 0;
    let fCounter = 0;

    const ensureHoleVertex = (origVid: string): string => {
      const existing = vertIdMap.get(origVid);
      if (existing) return existing;
      const v = origVertById.get(origVid)!;
      const newId = `${opId}_hv_${vCounter++}`;
      vertIdMap.set(origVid, newId);
      vertices.push({ id: newId, point: [v.point[0], v.point[1], v.point[2]], tolerance: v.tolerance });
      clonedHolePoints.push(v.point);
      return newId;
    };

    const ensureHoleEdge = (origEid: string): string => {
      const existing = edgeIdMap.get(origEid);
      if (existing) return existing;
      const e = origEdgeById.get(origEid)!;
      const newId = `${opId}_he_${eCounter++}`;
      edgeIdMap.set(origEid, newId);
      const v0 = ensureHoleVertex(e.vertices[0]);
      const v1 = ensureHoleVertex(e.vertices[1]);
      const clonedCurve: Curve = {
        ...e.curve,
        id: safeId(`${newId}_c`),
        knots: [...e.curve.knots],
        controlPoints: e.curve.controlPoints.map(p => [p[0], p[1], p[2]] as Point),
        weights: [...e.curve.weights],
      };
      edges.push({
        id: newId,
        name: e.name,
        curve: clonedCurve,
        vertices: [v0, v1],
        tolerance: e.tolerance,
      });
      return newId;
    };

    for (const h of holes) {
      for (const f of h.wallFaces) {
        const fid = `${opId}_hf_${fCounter++}`;
        const clonedLoops = f.loops.map(lid => {
          const lp = origLoopById.get(lid)!;
          return {
            kind: lp.kind,
            uses: lp.coedges.map(cid => {
              const ce = origCoedgeById.get(cid)!;
              return { edge: ensureHoleEdge(ce.edge), sense: ce.sense };
            }),
          };
        });
        const clonedSurface = f.surface.kind === 'surface'
          ? {
            ...f.surface,
            id: safeId(`${fid}_s`),
            knotsU: [...f.surface.knotsU],
            knotsV: [...f.surface.knotsV],
            controlPoints: f.surface.controlPoints.map(row => row.map(p => [p[0], p[1], p[2]] as Point)),
            weights: f.surface.weights.map(row => [...row]),
          }
          : {
            ...f.surface,
            id: safeId(`${fid}_s`),
            positions: new Float64Array(f.surface.positions),
            indices: new Uint32Array(f.surface.indices),
            bounds: new Float64Array(f.surface.bounds),
          };
        faces.push({
          id: fid,
          name: stableFaceName(f),
          surface: clonedSurface,
          sense: f.sense,
          analytic: f.analytic,
          loops: clonedLoops,
        });
      }
      botInnerLoops.push({
        kind: 'inner',
        uses: h.botLoopUses.map(u => ({ edge: ensureHoleEdge(u.edgeId), sense: u.sense })),
      });
      topInnerLoops.push({
        kind: 'inner',
        uses: h.topLoopUses.map(u => ({ edge: ensureHoleEdge(u.edgeId), sense: u.sense })),
      });
    }
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of [...botPts3.flat(), ...topPts3.flat(), ...clonedHolePoints]) {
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
    neg(d),
  );
  const topUses = orientLoopUses(
    Array.from({ length: nSeg }, (_, k) => ({ edge: `${opId}_te${k}`, sense: 'forward' as const })),
    curveOf,
    d,
  );

  for (const [capFace, sVal, outward, uses, innerLoops, tag] of [
    [extracted.botCap, sMin, neg(d), botUses, botInnerLoops, 'botCap'] as const,
    [extracted.topCap, sMax, d, topUses, topInnerLoops, 'topCap'] as const,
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
      loops: [{ kind: 'outer', uses }, ...innerLoops],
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
  const loopById = indexById(brep.loops);
  const coedgeById = indexById(brep.coedges);
  const edgeById = indexById(brep.edges);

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
  assertDraftArgs<PreFilletedWallDraftOptions>(brep, options);
  const working = ensureNamedFacesAndEdges(brep);
  const pullDir = normalizePullDir(options.pullDirection);
  validateAngleDeg(options.angleDeg, 'angleDeg');
  const g2Tension = options.g2Tension ?? 0.5;
  if (!(Number.isFinite(g2Tension) && g2Tension > 0 && g2Tension < 1)) {
    throw new BrepError('INPUT', `[INVALID_INPUT] g2Tension must lie in (0, 1) (got ${fmtD(g2Tension)}).`);
  }
  const radiusScale = options.filletRadiusScale ?? 1.0;
  if (!(Number.isFinite(radiusScale) && radiusScale > 0)) {
    throw new BrepError('INPUT', `[INVALID_INPUT] filletRadiusScale must be positive (got ${fmtD(radiusScale)}).`);
  }
  if (options.overrideFilletRadiusMM !== undefined && !(Number.isFinite(options.overrideFilletRadiusMM) && options.overrideFilletRadiusMM > 0)) {
    throw new BrepError('INPUT', `[INVALID_INPUT] overrideFilletRadiusMM must be positive (got ${fmtD(options.overrideFilletRadiusMM)}).`);
  }

  const includeChamfers = options.includeChamfers ?? true;
  const opId = safeId(options.id ?? 'general_draft_prefilleted');
  const volBefore = safeVolume(working);
  const scaleMM = geometryScaleMM(working.vertices.map(v => v.point));

  const targetFaces = resolveFaceMatches(working, options.faces);
  const targetNameSet = new Set(targetFaces.map(stableFaceName));

  const loopById = indexById(working.loops);
  const coedgeById = indexById(working.coedges);
  const faceById = indexById(working.faces);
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

  const edgeById = indexById(working.edges);
  const faceVertsById = new Map<string, Set<string>>();
  for (const f of working.faces) {
    const vSet = new Set<string>();
    for (const lid of f.loops) {
      const lp = loopById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const co = coedgeById.get(cid);
        const edge = co ? edgeById.get(co.edge) : undefined;
        if (edge) {
          vSet.add(edge.vertices[0]);
          vSet.add(edge.vertices[1]);
        }
      }
    }
    faceVertsById.set(f.id, vSet);
  }
  const faceIdByStableName = new Map(working.faces.map(f => [stableFaceName(f), f.id]));
  const blendVertSets = detectedBlends.map(b => {
    const verts = new Set<string>();
    for (const fn of b.faceNames) {
      const fid = faceIdByStableName.get(fn) ?? fn;
      for (const v of faceVertsById.get(fid) ?? []) verts.add(v);
    }
    return verts;
  });
  const parent = detectedBlends.map((_, idx) => idx);
  const findRoot = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  for (let i = 0; i < detectedBlends.length; i++) {
    for (let j = i + 1; j < detectedBlends.length; j++) {
      let shares = false;
      for (const v of blendVertSets[i]) {
        if (blendVertSets[j].has(v)) { shares = true; break; }
      }
      if (shares) {
        const ri = findRoot(i), rj = findRoot(j);
        if (ri !== rj) parent[rj] = ri;
      }
    }
  }
  const blendGroups = new Map<number, PreFilletedDraftBlendRecord[]>();
  for (let i = 0; i < detectedBlends.length; i++) {
    const r = findRoot(i);
    let grp = blendGroups.get(r);
    if (!grp) { grp = []; blendGroups.set(r, grp); }
    grp.push(detectedBlends[i]);
  }

  let sharpBrep = working;
  let unfilletedCount = 0;
  let grpSeq = 0;
  for (const grp of blendGroups.values()) {
    const grpFaceNames = [...new Set(grp.flatMap(b => b.faceNames))];
    const unb = deleteFacesAndHeal(sharpBrep, grpFaceNames, {
      id: `${opId}_unfillet_${grpSeq++}`,
      expandCoaxial: false,
    });
    sharpBrep = ensureNamedFacesAndEdges(unb.brep);
    unfilletedCount += grp.length;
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

  // Group re-applied blends with matching (kind, targetSize, continuity) so adjacent corners
  // and closed loops fillet/chamfer cleanly in a single topological pass.
  const reapplyGroups: {
    readonly key: string;
    readonly kind: 'fillet' | 'chamfer';
    readonly targetSize: number;
    readonly continuity: 'G1' | 'G2';
    readonly items: PreFilletedDraftBlendRecord[];
  }[] = [];
  const reapplyByKey = new Map<string, (typeof reapplyGroups)[number]>();
  for (const b of detectedBlends) {
    const targetSize = b.kind === 'fillet'
      ? (options.overrideFilletRadiusMM ?? b.sizeMM * radiusScale)
      : b.sizeMM;
    const key = `${b.kind}:${targetSize.toFixed(6)}:${b.continuity}`;
    let grp = reapplyByKey.get(key);
    if (!grp) {
      grp = { key, kind: b.kind, targetSize, continuity: b.continuity, items: [] };
      reapplyByKey.set(key, grp);
      reapplyGroups.push(grp);
    }
    grp.items.push(b);
  }

  let refilletSeq = 0;
  for (const grp of reapplyGroups) {
    const finishOpts = grp.kind === 'fillet' && grp.continuity === 'G2'
      ? { shape: { kind: 'g2' as const, tension: g2Tension } }
      : {};
    const resolvedEdges: string[] = [];
    for (const b of grp.items) {
      const edgeName = findSharedEdgeForReblend(currentBrep, b.supportFaceNames, b.supportNormals);
      if (!edgeName) {
        throw new BrepError(
          'GEOMETRY',
          `Unable to locate drafted sharp edge between support faces [${b.supportFaceNames.join(', ')}] for re-fillet.`,
        );
      }
      if (!resolvedEdges.includes(edgeName)) resolvedEdges.push(edgeName);
    }
    try {
      currentBrep = ensureNamedFacesAndEdges(
        finishBrepEdges(currentBrep, resolvedEdges, grp.targetSize, grp.kind, `${opId}_refillet_${refilletSeq++}`, finishOpts),
      );
      for (let k = 0; k < grp.items.length; k++) {
        reappliedEdgeNames.push(resolvedEdges[Math.min(k, resolvedEdges.length - 1)]);
        restoredContinuities.push(grp.kind === 'chamfer' ? 'chamfer' : grp.continuity);
      }
    } catch (batchErr) {
      if (grp.items.length <= 1) throw batchErr;
      for (const b of grp.items) {
        const edgeName = findSharedEdgeForReblend(currentBrep, b.supportFaceNames, b.supportNormals);
        if (!edgeName) {
          throw new BrepError(
            'GEOMETRY',
            `Unable to locate drafted sharp edge between support faces [${b.supportFaceNames.join(', ')}] for re-fillet.`,
          );
        }
        currentBrep = ensureNamedFacesAndEdges(
          finishBrepEdges(currentBrep, [edgeName], grp.targetSize, grp.kind, `${opId}_refillet_${refilletSeq++}`, finishOpts),
        );
        reappliedEdgeNames.push(edgeName);
        restoredContinuities.push(grp.kind === 'chamfer' ? 'chamfer' : grp.continuity);
      }
    }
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
