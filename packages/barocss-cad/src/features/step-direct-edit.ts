// Imported STEP Direct-Edit Feature Recognition, 1-Click Resize, and Remove+Heal Defeaturing (#3443).
// Works on history-free B-Rep solids imported from foreign STEP AP214/AP242 dialects (unnamed faces,
// split 180° cylindrical seams, coaxial counterbores, fillets, chamfers, holes, pockets, and bosses).
// Enforces `checkBrep({ strict: true })` and emits structured `KernelDiagnostic` refusals on unhealable junctions.
import { finishBrepEdges } from '../blend/edge-finish.js';
import { booleanAnalytic, faceGeometry, type FaceGeometry } from '../brep/analytic-boolean.js';
import { checkBrep, type Brep, type BrepCheckReport, type BrepEdge, type BrepFace } from '../brep/brep-core.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { transformBrep } from '../brep/brep-transform.js';
import { kernelRefusal, type KernelDiagnostic } from '../core/barocss-error.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { linearToleranceMM } from '../numeric-policy.js';
import type { Point } from '../types.js';
import {
  deleteFacesAndHeal,
  recognizeDirectFeatures,
  resizeCylindricalFeature,
  type DirectFeatureKind,
  type RecognizedDirectFeature,
} from './direct-modeling.js';
import type { XY } from './extruded-profile-solid.js';
import { revolveProfile } from './revolve.js';

const SOURCE = 'step-direct-edit';

export type StepDirectFeatureKind = DirectFeatureKind | 'counterbore';

export interface StepDirectFeature {
  readonly id: string;
  readonly kind: StepDirectFeatureKind;
  readonly faceIds: readonly string[];
  readonly faceNames: readonly string[];
  readonly supportFaceNames: readonly string[];
  readonly axis?: Point;
  readonly origin?: Point;
  readonly radiusMM?: number;
  readonly diameterMM?: number;
  readonly depthMM?: number;
  readonly widthMM?: number;
  readonly angleDeg?: number;
  readonly convexity?: 'convex' | 'concave';
  readonly continuity?: 'G1' | 'G2';
  /** Counterbore-specific geometric dimensions & topology breakdown. */
  readonly counterbore?: {
    readonly counterboreDiameterMM: number;
    readonly counterboreDepthMM: number;
    readonly pilotDiameterMM: number;
    readonly totalDepthMM: number;
    readonly isBlind: boolean;
    readonly entryPoint: Point;
    readonly entryNormal: Point;
    readonly outerWallFaceNames: readonly string[];
    readonly shoulderFaceNames: readonly string[];
    readonly pilotWallFaceNames: readonly string[];
    readonly floorFaceName?: string;
  };
}

export interface StepDirectRecognitionResult {
  readonly brep: Brep;
  readonly features: readonly StepDirectFeature[];
  readonly counts: {
    readonly counterbores: number;
    readonly throughHoles: number;
    readonly blindHoles: number;
    readonly bosses: number;
    readonly fillets: number;
    readonly chamfers: number;
    readonly pockets: number;
  };
}

export type StepDirectResizeSpec =
  | {
      readonly kind: 'fillet';
      readonly radiusMM: number;
      readonly continuity?: 'G1' | 'G2';
      readonly g2Tension?: number;
    }
  | {
      readonly kind: 'chamfer';
      readonly distanceMM: number;
      readonly distance2MM?: number;
    }
  | {
      readonly kind: 'counterbore';
      readonly counterboreDiameterMM?: number;
      readonly counterboreDepthMM?: number;
      readonly pilotDiameterMM?: number;
    }
  | {
      readonly kind: 'hole' | 'boss';
      readonly diameterMM: number;
    };

export interface StepDirectEditResult {
  readonly brep: Brep;
  readonly operation: 'remove-heal' | 'resize-fillet' | 'resize-chamfer' | 'resize-counterbore' | 'resize-cylinder';
  readonly featureKind: StepDirectFeatureKind;
  readonly affectedFaceNames: readonly string[];
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly volumeDeltaMM3: number;
  readonly check: BrepCheckReport;
}

export interface StepDefeatureOptions {
  readonly id?: string;
  readonly removeFillets?: boolean | { readonly maxRadius?: number };
  readonly removeChamfers?: boolean | { readonly maxWidth?: number };
  readonly removeCounterbores?: boolean | { readonly maxCounterboreDiameter?: number };
  readonly removeHoles?: boolean | { readonly maxDiameter?: number; readonly includeThrough?: boolean; readonly includeBlind?: boolean };
  readonly removePockets?: boolean | { readonly maxDepth?: number };
  readonly removeBosses?: boolean | { readonly maxDiameter?: number };
  readonly keepFaces?: readonly string[];
  readonly dryRun?: boolean;
  readonly maxPasses?: number;
}

export interface StepDefeatureSkippedItem {
  readonly featureId: string;
  readonly kind: StepDirectFeatureKind;
  readonly faceNames: readonly string[];
  readonly reason: 'category-disabled' | 'above-threshold' | 'protected-face' | 'unhealable-junction';
  readonly diagnostic?: KernelDiagnostic;
  readonly detail?: string;
}

export interface StepDefeatureRemovedItem {
  readonly pass: number;
  readonly featureId: string;
  readonly kind: StepDirectFeatureKind;
  readonly faceNames: readonly string[];
  readonly volumeDeltaMM3: number;
}

export interface StepDefeatureReport {
  readonly brep: Brep;
  readonly dryRun: boolean;
  readonly passes: number;
  readonly removed: readonly StepDefeatureRemovedItem[];
  readonly skipped: readonly StepDefeatureSkippedItem[];
  readonly facesBefore: number;
  readonly facesAfter: number;
  readonly volumeBeforeMM3: number;
  readonly volumeAfterMM3: number;
  readonly check: BrepCheckReport;
}

function directEditFail(
  code: 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'SELECTION' | 'GEOMETRY' | 'CAPABILITY',
  message: string,
  diagnostic: KernelDiagnostic,
): never {
  throw kernelRefusal(SOURCE, code, `[${code}] ${message}`, undefined, diagnostic);
}

function normalizeStepNames(brep: Brep): Brep {
  const needsFaces = brep.faces.some(f => !f.name);
  const needsEdges = brep.edges.some(e => !e.name);
  if (!needsFaces && !needsEdges) return brep;
  return {
    ...brep,
    faces: needsFaces
      ? brep.faces.map((f, i) => (f.name ? f : { ...f, name: f.id.split('/').pop() ?? `step_face_${i}` }))
      : brep.faces,
    edges: needsEdges
      ? brep.edges.map((e, i) => (e.name ? e : { ...e, name: e.id.split('/').pop() ?? `step_edge_${i}` }))
      : brep.edges,
  };
}

function stepFaceLabel(f: BrepFace): string {
  return f.name ?? (f.id.split('/').pop() ?? f.id);
}

function stepBodyScale(brep: Brep): number {
  let m = 1;
  for (const v of brep.vertices) {
    for (let k = 0; k < 3; k++) m = Math.max(m, Math.abs(v.point[k]));
  }
  return m;
}

function stepSafeVol(brep: Brep): number {
  try {
    return brepMassProperties(brep, 1).volume;
  } catch {
    return 0;
  }
}

function sameStepCylCarrier(
  a: Extract<FaceGeometry, { kind: 'cylinder' }>,
  b: Extract<FaceGeometry, { kind: 'cylinder' }>,
  tol: number,
): boolean {
  if (a.out !== b.out) return false;
  if (Math.abs(a.r - b.r) > Math.max(1e-4, 10 * tol)) return false;
  if (len(cross(a.a, b.a)) > 1e-4) return false;
  return len(cross(sub(b.c, a.c), a.a)) <= Math.max(1e-4, 10 * tol);
}

function coaxialStepCylinders(
  a: Extract<FaceGeometry, { kind: 'cylinder' }>,
  b: Extract<FaceGeometry, { kind: 'cylinder' }>,
  tol: number,
): boolean {
  if (a.out !== b.out) return false;
  if (len(cross(a.a, b.a)) > 1e-4) return false;
  return len(cross(sub(b.c, a.c), a.a)) <= Math.max(1e-3, 20 * tol);
}

function buildStepCylSolid(
  origin: Point,
  axis: Point,
  radius: number,
  z0: number,
  z1: number,
  id: string,
): Brep {
  const a = unit(axis);
  const e1 = unit(Math.abs(a[0]) < 0.9 ? cross([1, 0, 0], a) : cross([0, 1, 0], a));
  const e2 = cross(e1, a);
  const lo = Math.min(z0, z1);
  const hi = Math.max(z0, z1);
  const profile: { kind: 'line'; start: XY }[] = [
    { kind: 'line', start: [0, lo] },
    { kind: 'line', start: [radius, lo] },
    { kind: 'line', start: [radius, hi] },
    { kind: 'line', start: [0, hi] },
  ];
  const local = revolveProfile({
    id,
    profile,
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  return transformBrep(local, {
    matrix: [e1[0], a[0], e2[0], e1[1], a[1], e2[1], e1[2], a[2], e2[2]],
    offset: [origin[0], origin[1], origin[2]],
  });
}

/**
 * Recognizes direct-modeling features on history-free imported STEP solids:
 * coaxial counterbores (outer bore + annular shoulder + pilot bore + optional blind floor),
 * rolling-ball G1/G2 fillets, chamfers, through-holes, blind-holes, bosses, and pockets.
 */
interface StepCylCluster {
  readonly id: number;
  readonly faceIds: string[];
  readonly geo: Extract<FaceGeometry, { kind: 'cylinder' }>;
  readonly minZ: number;
  readonly maxZ: number;
}

function stepLoopNeighborClusters(
  lp: Brep['loops'][number],
  coedgeById: ReadonlyMap<string, Brep['coedges'][number]>,
  loopById: ReadonlyMap<string, Brep['loops'][number]>,
  faceToCluster: ReadonlyMap<string, StepCylCluster>,
): Set<StepCylCluster> | null {
  const set = new Set<StepCylCluster>();
  for (const cid of lp.coedges) {
    const co = coedgeById.get(cid)!;
    if (!co.twin) return null;
    const tw = coedgeById.get(co.twin)!;
    const nbFaceId = loopById.get(tw.loop)!.face;
    const cl = faceToCluster.get(nbFaceId);
    if (!cl) return null;
    set.add(cl);
  }
  return set;
}

function stepProjectExtentAlong(
  fids: readonly string[],
  origin: Point,
  axis: Point,
  faceById: ReadonlyMap<string, BrepFace>,
  loopById: ReadonlyMap<string, Brep['loops'][number]>,
  coedgeById: ReadonlyMap<string, Brep['coedges'][number]>,
  edgeById: ReadonlyMap<string, BrepEdge>,
): { min: number; max: number } {
  let lo = Infinity;
  let hi = -Infinity;
  for (const id of fids) {
    const f = faceById.get(id)!;
    for (const lid of f.loops) {
      for (const cid of loopById.get(lid)!.coedges) {
        const ed = edgeById.get(coedgeById.get(cid)!.edge)!;
        for (const cp of ed.curve.controlPoints) {
          const z = dot(sub(cp, origin), axis);
          if (z < lo) lo = z;
          if (z > hi) hi = z;
        }
      }
    }
  }
  return { min: lo, max: hi };
}

function stepInspectEndNeighbors(
  fids: readonly string[],
  exclude: ReadonlySet<string>,
  depthAxis: Point,
  faceById: ReadonlyMap<string, BrepFace>,
  loopById: ReadonlyMap<string, Brep['loops'][number]>,
  coedgeById: ReadonlyMap<string, Brep['coedges'][number]>,
  geoById: ReadonlyMap<string, FaceGeometry>,
  supportIds: Set<string>,
): string | undefined {
  let floorFaceId: string | undefined;
  for (const id of fids) {
    const f = faceById.get(id)!;
    for (const lid of f.loops) {
      for (const cid of loopById.get(lid)!.coedges) {
        const co = coedgeById.get(cid)!;
        if (!co.twin) continue;
        const tw = coedgeById.get(co.twin)!;
        const nbLoop = loopById.get(tw.loop)!;
        const nbId = nbLoop.face;
        if (exclude.has(nbId)) continue;
        const ng = geoById.get(nbId);
        if (!ng || ng.kind !== 'plane' || Math.abs(dot(ng.n, depthAxis)) < 0.95) continue;
        if (nbLoop.kind === 'inner') {
          supportIds.add(nbId);
        } else if (nbLoop.kind === 'outer' && faceById.get(nbId)!.loops.length === 1) {
          floorFaceId = nbId;
        }
      }
    }
  }
  return floorFaceId;
}

function stepDefeaturePriority(k: StepDirectFeatureKind): number {
  switch (k) {
    case 'fillet': return 0;
    case 'chamfer': return 1;
    case 'counterbore': return 2;
    case 'boss': return 3;
    case 'pocket': return 4;
    case 'blind-hole': return 5;
    case 'through-hole': return 6;
  }
}

export function recognizeStepDirectFeatures(input: Brep): StepDirectRecognitionResult {
  const brep = normalizeStepNames(input);
  const scaleMM = stepBodyScale(brep);
  const tol = linearToleranceMM(scaleMM);

  const faceById = new Map(brep.faces.map(f => [f.id, f]));
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));

  const geoById = new Map<string, FaceGeometry>();
  for (const f of brep.faces) {
    try {
      geoById.set(f.id, faceGeometry(f, scaleMM));
    } catch {
      geoById.set(f.id, { kind: 'other' });
    }
  }

  // Group concave cylindrical faces into coaxial carrier clusters (handles split 180° STEP cylinder seams).
  const concaveCylIds = brep.faces
    .filter(f => {
      const g = geoById.get(f.id);
      return g?.kind === 'cylinder' && g.out === -1;
    })
    .map(f => f.id);

  const visitedCyl = new Set<string>();
  const clusters: StepCylCluster[] = [];
  const faceToCluster = new Map<string, StepCylCluster>();

  for (const fid of concaveCylIds) {
    if (visitedCyl.has(fid)) continue;
    const g0 = geoById.get(fid) as Extract<FaceGeometry, { kind: 'cylinder' }>;
    const group: string[] = [fid];
    visitedCyl.add(fid);
    for (const oid of concaveCylIds) {
      if (visitedCyl.has(oid)) continue;
      const og = geoById.get(oid) as Extract<FaceGeometry, { kind: 'cylinder' }>;
      if (sameStepCylCarrier(g0, og, tol)) {
        group.push(oid);
        visitedCyl.add(oid);
      }
    }
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const id of group) {
      const f = faceById.get(id)!;
      for (const lid of f.loops) {
        const lp = loopById.get(lid)!;
        for (const cid of lp.coedges) {
          const ed = edgeById.get(coedgeById.get(cid)!.edge)!;
          for (const cp of ed.curve.controlPoints) {
            const z = dot(sub(cp, g0.c), g0.a);
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
          }
        }
      }
    }
    const cluster: StepCylCluster = {
      id: clusters.length,
      faceIds: group,
      geo: g0,
      minZ: Number.isFinite(minZ) ? minZ : 0,
      maxZ: Number.isFinite(maxZ) ? maxZ : 0,
    };
    clusters.push(cluster);
    for (const id of group) faceToCluster.set(id, cluster);
  }

  // Detect counterbores: an annular planar shoulder face (1 outer loop + 1 inner loop) whose outer loop
  // touches a larger concave cylinder cluster and whose inner loop touches a smaller coaxial concave cylinder cluster.
  const counterbores: StepDirectFeature[] = [];
  const claimedByCounterbore = new Set<string>();
  let cbSeq = 1;

  for (const face of brep.faces) {
    if (claimedByCounterbore.has(face.id)) continue;
    const g = geoById.get(face.id);
    if (!g || g.kind !== 'plane' || face.loops.length !== 2) continue;

    const loops = face.loops.map(lid => loopById.get(lid)!);
    const outerLoop = loops.find(l => l.kind === 'outer');
    const innerLoop = loops.find(l => l.kind === 'inner');
    if (!outerLoop || !innerLoop) continue;

    const outerClusters = stepLoopNeighborClusters(outerLoop, coedgeById, loopById, faceToCluster);
    const innerClusters = stepLoopNeighborClusters(innerLoop, coedgeById, loopById, faceToCluster);
    if (!outerClusters || !innerClusters || outerClusters.size !== 1 || innerClusters.size !== 1) continue;

    const outerCl = [...outerClusters][0];
    const innerCl = [...innerClusters][0];
    if (outerCl.id === innerCl.id) continue;
    if (!(outerCl.geo.r > innerCl.geo.r + Math.max(1e-3, 10 * tol))) continue;
    if (!coaxialStepCylinders(outerCl.geo, innerCl.geo, tol)) continue;
    if (Math.abs(dot(g.n, outerCl.geo.a)) < 0.98) continue;

    // Orient canonical bore axis pointing INTO the part (from entry face toward shoulder/pilot).
    // Shoulder face outward normal points toward the entry opening, so entry-to-depth axis is `-g.n`.
    const depthAxis = scale(g.n, -1);
    const zShoulder = dot(sub(g.o, outerCl.geo.c), depthAxis);

    const outerExt = stepProjectExtentAlong(outerCl.faceIds, outerCl.geo.c, depthAxis, faceById, loopById, coedgeById, edgeById);
    const innerExt = stepProjectExtentAlong(innerCl.faceIds, outerCl.geo.c, depthAxis, faceById, loopById, coedgeById, edgeById);
    const zEntry = outerExt.min;
    const zBottom = innerExt.max;
    const cbDepth = Math.max(0, zShoulder - zEntry);
    const totalDepth = Math.max(cbDepth, zBottom - zEntry);
    if (!(cbDepth > 1e-4 && totalDepth > cbDepth + 1e-4)) continue;

    // Identify support faces (entry/exit planar host faces with inner loops) and optional blind floor face.
    const supportIds = new Set<string>();
    const internalSet = new Set<string>([...outerCl.faceIds, face.id, ...innerCl.faceIds]);
    const floorFromOuter = stepInspectEndNeighbors(outerCl.faceIds, internalSet, depthAxis, faceById, loopById, coedgeById, geoById, supportIds);
    const floorFromInner = stepInspectEndNeighbors(innerCl.faceIds, internalSet, depthAxis, faceById, loopById, coedgeById, geoById, supportIds);
    const floorFaceId = floorFromInner ?? floorFromOuter;

    const allFaceIds = [
      ...outerCl.faceIds,
      face.id,
      ...innerCl.faceIds,
      ...(floorFaceId ? [floorFaceId] : []),
    ];
    for (const id of allFaceIds) claimedByCounterbore.add(id);

    const entryPoint = add(outerCl.geo.c, scale(depthAxis, zEntry));
    const midOrigin = add(outerCl.geo.c, scale(depthAxis, 0.5 * (zEntry + zBottom)));

    counterbores.push({
      id: `counterbore_${cbSeq++}`,
      kind: 'counterbore',
      faceIds: allFaceIds,
      faceNames: allFaceIds.map(id => stepFaceLabel(faceById.get(id)!)),
      supportFaceNames: [...supportIds].map(id => stepFaceLabel(faceById.get(id)!)),
      axis: depthAxis,
      origin: midOrigin,
      radiusMM: outerCl.geo.r,
      diameterMM: 2 * outerCl.geo.r,
      depthMM: totalDepth,
      convexity: 'concave',
      counterbore: {
        counterboreDiameterMM: 2 * outerCl.geo.r,
        counterboreDepthMM: cbDepth,
        pilotDiameterMM: 2 * innerCl.geo.r,
        totalDepthMM: totalDepth,
        isBlind: floorFaceId !== undefined,
        entryPoint,
        entryNormal: g.n,
        outerWallFaceNames: outerCl.faceIds.map(id => stepFaceLabel(faceById.get(id)!)),
        shoulderFaceNames: [stepFaceLabel(face)],
        pilotWallFaceNames: innerCl.faceIds.map(id => stepFaceLabel(faceById.get(id)!)),
        ...(floorFaceId ? { floorFaceName: stepFaceLabel(faceById.get(floorFaceId)!) } : {}),
      },
    });
  }

  // Run base recognizer and drop any hole/pocket entries whose faces were already merged into a counterbore.
  const base = recognizeDirectFeatures(brep);
  const merged: StepDirectFeature[] = [...counterbores];
  for (const feat of base.features) {
    if (feat.faceIds.some(id => claimedByCounterbore.has(id))) continue;
    merged.push(feat);
  }

  return {
    brep,
    features: merged,
    counts: {
      counterbores: merged.filter(f => f.kind === 'counterbore').length,
      throughHoles: merged.filter(f => f.kind === 'through-hole').length,
      blindHoles: merged.filter(f => f.kind === 'blind-hole').length,
      bosses: merged.filter(f => f.kind === 'boss').length,
      fillets: merged.filter(f => f.kind === 'fillet').length,
      chamfers: merged.filter(f => f.kind === 'chamfer').length,
      pockets: merged.filter(f => f.kind === 'pocket').length,
    },
  };
}

function resolveTargetFeature(
  rec: StepDirectRecognitionResult,
  target: StepDirectFeature | string | readonly string[],
): StepDirectFeature | null {
  if (typeof target === 'string') {
    const byId = rec.features.find(f => f.id === target);
    if (byId) return byId;
    return rec.features.find(f => f.faceNames.includes(target) || f.faceIds.includes(target)) ?? null;
  }
  if (Array.isArray(target)) {
    const set = new Set(target);
    return rec.features.find(f => f.faceNames.some(fn => set.has(fn)) || f.faceIds.some(id => set.has(id))) ?? null;
  }
  return target as StepDirectFeature;
}

function matchStepSupportFace(
  sharpBrep: Brep,
  scaleMM: number,
  name: string,
  plane: { readonly o: Point; readonly n: Point } | undefined,
  excludeId?: string,
): BrepFace | null {
  const byName = sharpBrep.faces.find(f => f.id !== excludeId && (f.name === name || f.id === name || stepFaceLabel(f) === name));
  if (byName) return byName;
  if (!plane) return null;
  let best: BrepFace | null = null;
  let bestScore = -Infinity;
  for (const f of sharpBrep.faces) {
    if (f.id === excludeId) continue;
    try {
      const g = faceGeometry(f, scaleMM);
      if (g.kind !== 'plane') continue;
      const nd = dot(g.n, plane.n);
      if (nd < 0.995) continue;
      const dist = Math.abs(dot(sub(g.o, plane.o), plane.n));
      const score = nd - dist * 1e-3;
      if (score > bestScore) {
        bestScore = score;
        best = f;
      }
    } catch {
      // skip non-analytic
    }
  }
  return best;
}

function collectStepFaceEdges(
  f: BrepFace,
  loopById: ReadonlyMap<string, Brep['loops'][number]>,
  coedgeById: ReadonlyMap<string, Brep['coedges'][number]>,
): Set<string> {
  const set = new Set<string>();
  for (const lid of f.loops) {
    for (const cid of loopById.get(lid)!.coedges) {
      set.add(coedgeById.get(cid)!.edge);
    }
  }
  return set;
}

function findSharedSharpEdgeAfterUnblend(
  sharpBrep: Brep,
  supportFaceNames: readonly string[],
  supportPlanes: readonly { readonly o: Point; readonly n: Point }[],
): string | null {
  const scaleMM = stepBodyScale(sharpBrep);
  const loopById = new Map(sharpBrep.loops.map(l => [l.id, l]));
  const coedgeById = new Map(sharpBrep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(sharpBrep.edges.map(e => [e.id, e]));

  const faceA = matchStepSupportFace(sharpBrep, scaleMM, supportFaceNames[0], supportPlanes[0]);
  if (!faceA) return null;
  const faceB = matchStepSupportFace(sharpBrep, scaleMM, supportFaceNames[1], supportPlanes[1], faceA.id);
  if (!faceB) return null;

  const edgesA = collectStepFaceEdges(faceA, loopById, coedgeById);
  for (const eid of collectStepFaceEdges(faceB, loopById, coedgeById)) {
    if (edgesA.has(eid)) {
      const ed = edgeById.get(eid)!;
      return ed.name ?? ed.id;
    }
  }
  return null;
}

/**
 * Removes a recognized feature (fillet, chamfer, counterbore, hole, pocket, or boss) from an
 * imported STEP solid and heals adjacent faces cleanly into a strict manifold B-Rep.
 * Throws a structured `BarocssError` with `KernelDiagnostic` (`DIRECT_EDIT_UNHEALABLE_JUNCTION`)
 * whenever a junction cannot be healed cleanly.
 */
export function removeStepDirectFeature(
  input: Brep,
  target: StepDirectFeature | string | readonly string[],
  options: { readonly id?: string } = {},
): StepDirectEditResult {
  const opId = options.id ?? 'step_remove_heal';
  const rec = recognizeStepDirectFeatures(input);
  const working = rec.brep;
  const volBefore = stepSafeVol(working);

  const feat = resolveTargetFeature(rec, target);
  const faceNames: readonly string[] = feat
    ? feat.faceNames
    : Array.isArray(target)
      ? target
      : typeof target === 'string'
        ? [target]
        : (target as StepDirectFeature).faceNames;

  if (faceNames.length === 0) {
    directEditFail('SELECTION', 'removeStepDirectFeature: no target faces provided', {
      diagnosticCode: 'DIRECT_EDIT_FEATURE_NOT_FOUND',
      recoveryHint: 'Pass a recognized StepDirectFeature, feature ID, or non-empty face name list.',
    });
  }

  const featureKind: StepDirectFeatureKind = feat?.kind ?? 'pocket';

  try {
    const res = deleteFacesAndHeal(working, faceNames, {
      id: opId,
      expandCoaxial: featureKind !== 'fillet' && featureKind !== 'chamfer',
    });
    const chk = checkBrep(res.brep, { strict: true });
    if (!chk.valid) {
      directEditFail('GEOMETRY', `removeStepDirectFeature: healed solid failed strict B-Rep check (${chk.issues[0] ?? 'non-manifold'})`, {
        diagnosticCode: 'DIRECT_EDIT_UNHEALABLE_JUNCTION',
        location: feat?.origin,
        recoveryHint: 'Remove intersecting neighbor blends first or select a planar-bounded feature junction.',
      });
    }
    const volAfter = stepSafeVol(res.brep);
    return {
      brep: res.brep,
      operation: 'remove-heal',
      featureKind,
      affectedFaceNames: faceNames,
      volumeBeforeMM3: volBefore,
      volumeAfterMM3: volAfter,
      volumeDeltaMM3: volAfter - volBefore,
      check: chk,
    };
  } catch (err) {
    if (err instanceof Error && 'details' in err && (err as { details?: { diagnostic?: unknown } }).details?.diagnostic) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    directEditFail('GEOMETRY', `removeStepDirectFeature: unhealable junction for [${faceNames.join(', ')}] (${msg})`, {
      diagnosticCode: 'DIRECT_EDIT_UNHEALABLE_JUNCTION',
      location: feat?.origin,
      recoveryHint: 'Adjacent faces cannot be extended to a single closed intersection (e.g., curved blend chain or primary outer shell wall). Unblend connected corner blends first.',
    });
  }
}

/**
 * 1-click direct resize of a recognized feature on a history-free imported STEP solid:
 * - `'fillet'`: unblend -> locate sharp edge -> re-apply rolling-ball G1/G2 fillet at new radius.
 * - `'chamfer'`: unblend -> locate sharp edge -> re-apply chamfer at new distance(s).
 * - `'counterbore'`: heal existing stepped bore -> cut resized coaxial counterbore + pilot bore.
 * - `'hole' | 'boss'`: direct analytic cylindrical resize.
 */
export function resizeStepDirectFeature(
  input: Brep,
  target: StepDirectFeature | string | readonly string[],
  spec: StepDirectResizeSpec,
  options: { readonly id?: string } = {},
): StepDirectEditResult {
  const opId = options.id ?? 'step_resize_feature';
  const rec = recognizeStepDirectFeatures(input);
  const working = rec.brep;
  const volBefore = stepSafeVol(working);
  const scaleMM = stepBodyScale(working);

  const feat = resolveTargetFeature(rec, target);
  if (!feat) {
    directEditFail('SELECTION', `resizeStepDirectFeature: could not resolve target feature`, {
      diagnosticCode: 'DIRECT_EDIT_FEATURE_NOT_FOUND',
      recoveryHint: 'Run recognizeStepDirectFeatures(brep) first and pass a recognized feature or one of its face names.',
    });
  }

  if (spec.kind === 'fillet' || spec.kind === 'chamfer') {
    const newSize = spec.kind === 'fillet' ? spec.radiusMM : spec.distanceMM;
    if (!(Number.isFinite(newSize) && newSize > 1e-4)) {
      directEditFail('PARAMETER', `resizeStepDirectFeature: ${spec.kind} size (${newSize} mm) must be positive`, {
        diagnosticCode: 'DIRECT_EDIT_INVALID_DIMENSION',
        measured: newSize,
        limit: 1e-4,
        unit: 'mm',
        recoveryHint: `Specify a positive ${spec.kind} dimension > 0 mm.`,
      });
    }
    if (feat.supportFaceNames.length !== 2) {
      directEditFail('GEOMETRY', `resizeStepDirectFeature: ${spec.kind} "${feat.id}" lacks 2 planar support faces for unblend-reblend`, {
        diagnosticCode: 'DIRECT_EDIT_UNHEALABLE_JUNCTION',
        location: feat.origin,
        recoveryHint: 'Unblend adjacent corner blends first so the edge strip has 2 planar support faces.',
      });
    }

    const supportPlanes: { readonly o: Point; readonly n: Point }[] = [];
    for (const sName of feat.supportFaceNames) {
      const f = working.faces.find(cand => cand.name === sName || cand.id === sName || stepFaceLabel(cand) === sName);
      if (f) {
        const g = faceGeometry(f, scaleMM);
        if (g.kind === 'plane') supportPlanes.push({ o: g.o, n: g.n });
      }
    }

    // Step 1: Unblend existing fillet/chamfer back to sharp edge
    const unblended = removeStepDirectFeature(working, feat, { id: `${opId}_unblend` });
    const sharp = normalizeStepNames(unblended.brep);

    // Step 2: Locate exact shared sharp edge between the two support faces
    const sharpEdge = findSharedSharpEdgeAfterUnblend(sharp, feat.supportFaceNames, supportPlanes);
    if (!sharpEdge) {
      directEditFail('GEOMETRY', `resizeStepDirectFeature: could not locate shared sharp edge between [${feat.supportFaceNames.join(', ')}] after unblend`, {
        diagnosticCode: 'DIRECT_EDIT_UNHEALABLE_JUNCTION',
        location: feat.origin,
        recoveryHint: 'Support faces did not converge to a shared sharp edge after unblending.',
      });
    }

    // Step 3: Re-apply fillet/chamfer at new size
    let resized: Brep;
    try {
      const finishOpts = spec.kind === 'fillet' && spec.continuity === 'G2'
        ? { shape: { kind: 'g2' as const, tension: spec.g2Tension ?? 0.5 } }
        : spec.kind === 'chamfer' && spec.distance2MM !== undefined
          ? { distance2: spec.distance2MM }
          : {};
      resized = normalizeStepNames(finishBrepEdges(sharp, [sharpEdge], newSize, spec.kind, `${opId}_reblend`, finishOpts));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      directEditFail('GEOMETRY', `resizeStepDirectFeature: failed to apply ${spec.kind} size ${newSize} mm on edge "${sharpEdge}" (${msg})`, {
        diagnosticCode: 'DIRECT_EDIT_REBLEND_FAILED',
        measured: newSize,
        unit: 'mm',
        location: feat.origin,
        recoveryHint: `Reduce the target ${spec.kind} size so it fits within adjacent face widths without self-intersecting.`,
      });
    }

    const chk = checkBrep(resized, { strict: true });
    if (!chk.valid) {
      directEditFail('GEOMETRY', `resizeStepDirectFeature: resized ${spec.kind} failed strict B-Rep check (${chk.issues[0] ?? 'non-manifold'})`, {
        diagnosticCode: 'DIRECT_EDIT_REBLEND_FAILED',
        measured: newSize,
        unit: 'mm',
        location: feat.origin,
        recoveryHint: `Reduce ${spec.kind} size to avoid collapsing neighboring faces.`,
      });
    }
    const finalBrep = attachOperationLineage(resized, [input], opId, spec.kind === 'fillet' ? 'resize-fillet' : 'resize-chamfer');
    const volAfter = stepSafeVol(finalBrep);
    return {
      brep: finalBrep,
      operation: spec.kind === 'fillet' ? 'resize-fillet' : 'resize-chamfer',
      featureKind: spec.kind,
      affectedFaceNames: feat.faceNames,
      volumeBeforeMM3: volBefore,
      volumeAfterMM3: volAfter,
      volumeDeltaMM3: volAfter - volBefore,
      check: chk,
    };
  }

  if (spec.kind === 'counterbore') {
    if (feat.kind !== 'counterbore' || !feat.counterbore || !feat.axis) {
      directEditFail('SELECTION', `resizeStepDirectFeature: target "${feat.id}" is not a recognized counterbore`, {
        diagnosticCode: 'DIRECT_EDIT_FEATURE_NOT_FOUND',
        recoveryHint: 'Select a recognized counterbore feature (coaxial outer bore + shoulder + pilot bore).',
      });
    }
    const cb = feat.counterbore;
    const newCbDia = spec.counterboreDiameterMM ?? cb.counterboreDiameterMM;
    const newCbDepth = spec.counterboreDepthMM ?? cb.counterboreDepthMM;
    const newPilotDia = spec.pilotDiameterMM ?? cb.pilotDiameterMM;

    if (!(Number.isFinite(newPilotDia) && newPilotDia > 0.2)) {
      directEditFail('PARAMETER', `resizeStepDirectFeature: pilotDiameterMM (${newPilotDia} mm) must be > 0.2 mm`, {
        diagnosticCode: 'DIRECT_EDIT_INVALID_DIMENSION',
        measured: newPilotDia,
        limit: 0.2,
        unit: 'mm',
        recoveryHint: 'Specify a positive pilot bore diameter > 0.2 mm.',
      });
    }
    if (!(Number.isFinite(newCbDia) && newCbDia > newPilotDia + 0.2)) {
      directEditFail('PARAMETER', `resizeStepDirectFeature: counterboreDiameterMM (${newCbDia} mm) must exceed pilotDiameterMM (${newPilotDia} mm) by at least 0.2 mm`, {
        diagnosticCode: 'DIRECT_EDIT_INVALID_DIMENSION',
        measured: newCbDia,
        limit: newPilotDia + 0.2,
        unit: 'mm',
        location: cb.entryPoint,
        recoveryHint: `Increase counterboreDiameterMM above ${(newPilotDia + 0.2).toFixed(2)} mm.`,
      });
    }
    if (!(Number.isFinite(newCbDepth) && newCbDepth >= 0.2 && newCbDepth < cb.totalDepthMM - 0.1)) {
      directEditFail('PARAMETER', `resizeStepDirectFeature: counterboreDepthMM (${newCbDepth} mm) must lie in [0.2, ${(cb.totalDepthMM - 0.1).toFixed(2)}] mm`, {
        diagnosticCode: 'DIRECT_EDIT_INVALID_DIMENSION',
        measured: newCbDepth,
        limit: cb.totalDepthMM - 0.1,
        unit: 'mm',
        location: cb.entryPoint,
        recoveryHint: `Keep counterboreDepthMM strictly less than total bore depth (${cb.totalDepthMM.toFixed(2)} mm).`,
      });
    }

    // Step 1: Heal (remove) the original counterbore cleanly via inner-loop deletion
    const healed = removeStepDirectFeature(working, feat, { id: `${opId}_heal` });

    // Step 2: Subtract the resized coaxial counterbore + pilot bore cleanly
    const pad = 1.0;
    const cbTool = buildStepCylSolid(cb.entryPoint, feat.axis, newCbDia / 2, -pad, newCbDepth, `${opId}_cb_tool`);
    const pilotEnd = cb.isBlind ? cb.totalDepthMM : cb.totalDepthMM + pad;
    const pilotTool = buildStepCylSolid(cb.entryPoint, feat.axis, newPilotDia / 2, -pad, pilotEnd, `${opId}_pilot_tool`);

    let out = booleanAnalytic(healed.brep, cbTool, 'difference', { id: `${opId}_cut_cb` });
    out = booleanAnalytic(out, pilotTool, 'difference', { id: `${opId}_cut_pilot` });
    const chk = checkBrep(out, { strict: true });
    if (!chk.valid) {
      directEditFail('GEOMETRY', `resizeStepDirectFeature: resized counterbore failed strict B-Rep check (${chk.issues[0] ?? 'non-manifold'})`, {
        diagnosticCode: 'DIRECT_EDIT_UNHEALABLE_JUNCTION',
        location: cb.entryPoint,
        recoveryHint: 'Ensure resized counterbore diameter does not breach outer part walls.',
      });
    }
    const finalBrep = attachOperationLineage(out, [input], opId, 'resize-counterbore');
    const volAfter = stepSafeVol(finalBrep);
    return {
      brep: finalBrep,
      operation: 'resize-counterbore',
      featureKind: 'counterbore',
      affectedFaceNames: feat.faceNames,
      volumeBeforeMM3: volBefore,
      volumeAfterMM3: volAfter,
      volumeDeltaMM3: volAfter - volBefore,
      check: chk,
    };
  }

  // Hole / Boss cylindrical resize
  if (!(Number.isFinite(spec.diameterMM) && spec.diameterMM > 0.1)) {
    directEditFail('PARAMETER', `resizeStepDirectFeature: diameterMM (${spec.diameterMM} mm) must be > 0.1 mm`, {
      diagnosticCode: 'DIRECT_EDIT_INVALID_DIMENSION',
      measured: spec.diameterMM,
      limit: 0.1,
      unit: 'mm',
      recoveryHint: 'Specify a positive diameter > 0.1 mm.',
    });
  }
  const cylFace = feat.faceNames[0];
  try {
    const res = resizeCylindricalFeature(working, [cylFace], spec.diameterMM / 2, opId);
    return {
      brep: res.brep,
      operation: 'resize-cylinder',
      featureKind: feat.kind,
      affectedFaceNames: res.modifiedFaceNames,
      volumeBeforeMM3: res.volumeBeforeMM3,
      volumeAfterMM3: res.volumeAfterMM3,
      volumeDeltaMM3: res.volumeDeltaMM3,
      check: res.check,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    directEditFail('GEOMETRY', `resizeStepDirectFeature: cylindrical resize failed (${msg})`, {
      diagnosticCode: 'DIRECT_EDIT_UNHEALABLE_JUNCTION',
      measured: spec.diameterMM,
      unit: 'mm',
      location: feat.origin,
      recoveryHint: 'Ensure the target diameter does not collide with adjacent walls or features.',
    });
  }
}

/**
 * Multi-pass transactional defeature pipeline for imported STEP solids supporting fillets,
 * chamfers, counterbores, holes, pockets, and bosses with strict `checkBrep({ strict: true })`
 * validation and structured `KernelDiagnostic` reporting on unhealable junctions.
 */
export function defeatureStepBrep(input: Brep, options: StepDefeatureOptions = {}): StepDefeatureReport {
  const opId = options.id ?? 'step_defeature';
  const dryRun = options.dryRun === true;
  const maxPasses = Math.max(1, options.maxPasses ?? 4);
  const keepSet = new Set(options.keepFaces ?? []);

  let current = normalizeStepNames(input);
  const facesBefore = current.faces.length;
  const volumeBeforeMM3 = stepSafeVol(current);

  const removed: StepDefeatureRemovedItem[] = [];
  const skipped: StepDefeatureSkippedItem[] = [];
  const failedSigs = new Set<string>();
  const recordedSkipped = new Set<string>();
  let pass = 0;
  let seq = 0;

  while (pass < maxPasses) {
    pass++;
    const rec = recognizeStepDirectFeatures(current);
    const ordered = [...rec.features].sort((a, b) => stepDefeaturePriority(a.kind) - stepDefeaturePriority(b.kind));
    let removedThisPass = 0;

    for (const feat of ordered) {
      const sig = `${feat.kind}:${[...feat.faceNames].sort().join(',')}`;
      if (failedSigs.has(sig)) continue;

      if (feat.faceNames.some(fn => keepSet.has(fn))) {
        if (!recordedSkipped.has(sig)) {
          recordedSkipped.add(sig);
          skipped.push({ featureId: feat.id, kind: feat.kind, faceNames: feat.faceNames, reason: 'protected-face' });
        }
        continue;
      }

      let eligible = false;
      let skipReason: StepDefeatureSkippedItem['reason'] = 'category-disabled';
      let skipDetail: string | undefined;

      if (feat.kind === 'fillet' && options.removeFillets) {
        const cfg = options.removeFillets;
        if (typeof cfg === 'object' && cfg.maxRadius !== undefined && feat.radiusMM !== undefined && feat.radiusMM > cfg.maxRadius + 1e-6) {
          skipReason = 'above-threshold';
          skipDetail = `radius ${feat.radiusMM.toFixed(3)} mm > ${cfg.maxRadius} mm`;
        } else {
          eligible = true;
        }
      } else if (feat.kind === 'chamfer' && options.removeChamfers) {
        const cfg = options.removeChamfers;
        if (typeof cfg === 'object' && cfg.maxWidth !== undefined && feat.widthMM !== undefined && feat.widthMM > cfg.maxWidth + 1e-6) {
          skipReason = 'above-threshold';
          skipDetail = `width ${feat.widthMM.toFixed(3)} mm > ${cfg.maxWidth} mm`;
        } else {
          eligible = true;
        }
      } else if (feat.kind === 'counterbore' && options.removeCounterbores) {
        const cfg = options.removeCounterbores;
        const d = feat.counterbore?.counterboreDiameterMM ?? feat.diameterMM;
        if (typeof cfg === 'object' && cfg.maxCounterboreDiameter !== undefined && d !== undefined && d > cfg.maxCounterboreDiameter + 1e-6) {
          skipReason = 'above-threshold';
          skipDetail = `counterboreDiameter ${d.toFixed(3)} mm > ${cfg.maxCounterboreDiameter} mm`;
        } else {
          eligible = true;
        }
      } else if ((feat.kind === 'through-hole' || feat.kind === 'blind-hole') && options.removeHoles) {
        const cfg = options.removeHoles;
        if (typeof cfg === 'object') {
          if (feat.kind === 'through-hole' && cfg.includeThrough === false) {
            skipReason = 'category-disabled';
          } else if (feat.kind === 'blind-hole' && cfg.includeBlind === false) {
            skipReason = 'category-disabled';
          } else if (cfg.maxDiameter !== undefined && feat.diameterMM !== undefined && feat.diameterMM > cfg.maxDiameter + 1e-6) {
            skipReason = 'above-threshold';
            skipDetail = `diameter ${feat.diameterMM.toFixed(3)} mm > ${cfg.maxDiameter} mm`;
          } else {
            eligible = true;
          }
        } else {
          eligible = true;
        }
      } else if (feat.kind === 'pocket' && options.removePockets) {
        const cfg = options.removePockets;
        if (typeof cfg === 'object' && cfg.maxDepth !== undefined && feat.depthMM !== undefined && feat.depthMM > cfg.maxDepth + 1e-6) {
          skipReason = 'above-threshold';
        } else {
          eligible = true;
        }
      } else if (feat.kind === 'boss' && options.removeBosses) {
        const cfg = options.removeBosses;
        if (typeof cfg === 'object' && cfg.maxDiameter !== undefined && feat.diameterMM !== undefined && feat.diameterMM > cfg.maxDiameter + 1e-6) {
          skipReason = 'above-threshold';
        } else {
          eligible = true;
        }
      }

      if (!eligible) {
        if (!recordedSkipped.has(sig)) {
          recordedSkipped.add(sig);
          skipped.push({ featureId: feat.id, kind: feat.kind, faceNames: feat.faceNames, reason: skipReason, ...(skipDetail ? { detail: skipDetail } : {}) });
        }
        continue;
      }

      if (dryRun) {
        removed.push({ pass, featureId: feat.id, kind: feat.kind, faceNames: feat.faceNames, volumeDeltaMM3: 0 });
        continue;
      }

      const liveNames = new Set(current.faces.map(stepFaceLabel));
      if (!feat.faceNames.every(fn => liveNames.has(fn))) continue;

      try {
        const res = removeStepDirectFeature(current, feat, { id: `${opId}_s${seq++}` });
        current = res.brep;
        removedThisPass++;
        removed.push({
          pass,
          featureId: feat.id,
          kind: feat.kind,
          faceNames: feat.faceNames,
          volumeDeltaMM3: res.volumeDeltaMM3,
        });
      } catch (err) {
        failedSigs.add(sig);
        const diag = err instanceof Error && 'details' in err
          ? (err as { details?: { diagnostic?: KernelDiagnostic } }).details?.diagnostic
          : undefined;
        skipped.push({
          featureId: feat.id,
          kind: feat.kind,
          faceNames: feat.faceNames,
          reason: 'unhealable-junction',
          ...(diag ? { diagnostic: diag } : {}),
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (dryRun || removedThisPass === 0) break;
  }

  return {
    brep: current,
    dryRun,
    passes: pass,
    removed,
    skipped,
    facesBefore,
    facesAfter: current.faces.length,
    volumeBeforeMM3,
    volumeAfterMM3: stepSafeVol(current),
    check: checkBrep(current, { strict: true }),
  };
}
