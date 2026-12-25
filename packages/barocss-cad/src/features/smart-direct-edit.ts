import { dist, dot, scale, sub, unit, subScaled, dotSub } from '../core/vec3.js';
import { evaluateSurface, surfaceDomain } from '../core/math.js';
import type { Point } from '../types.js';
import {
  analyticOfFace,
  type AnalyticSurfaceDescriptor,
} from '../brep/analytic-descriptor.js';
import {
  BrepError,
  checkBrep,
  type Brep,
  type BrepCheckReport,
  type BrepCoedge,
  type BrepEdge,
  type BrepFace,
  type BrepLoop,
} from '../brep/brep-core.js';
import {
  deleteFacesAndHeal,
  directMoveFaces,
  recognizeDirectFeatures,
  resizeCylindricalFeature,
  type DeleteFaceHealOptions,
  type DirectFeatureKind,
  type DirectModelingResult,
  type RecognizedDirectFeature,
} from './direct-modeling.js';

export type SmartFaceGroupKind =
  | 'same-radius-holes'
  | 'co-planar'
  | 'co-axial'
  | 'symmetric';

export interface SmartSymmetryPlaneSpec {
  readonly id: string;
  readonly origin: Point;
  readonly normal: Point;
}

export interface SmartFaceGroupMatch {
  readonly kind: SmartFaceGroupKind;
  readonly label: string;
  readonly faceIds: readonly string[];
  readonly faceNames: readonly string[];
  readonly addedCount: number;
  readonly symmetryPlane?: SmartSymmetryPlaneSpec;
  readonly radiusMM?: number;
}

export interface SmartDirectEditDetectionOptions {
  readonly distanceToleranceMM?: number;
  readonly radiusToleranceMM?: number;
  readonly angleToleranceRad?: number;
  readonly symmetryToleranceMM?: number;
  readonly symmetryPlanes?: readonly SmartSymmetryPlaneSpec[];
}

export interface SmartDirectEditDetectionResult {
  readonly seedFaceIds: readonly string[];
  readonly seedFaceNames: readonly string[];
  readonly groups: readonly SmartFaceGroupMatch[];
  readonly byKind: Readonly<Partial<Record<SmartFaceGroupKind, SmartFaceGroupMatch>>>;
}

export type SmartMultiFaceEditAction =
  | {
      readonly kind: 'offset';
      readonly distanceMM: number;
    }
  | {
      readonly kind: 'resize-radius';
      readonly newRadiusMM: number;
    }
  | {
      readonly kind: 'translate';
      readonly offset: Point;
    };

export interface SmartMultiFaceDirectEditRequest {
  readonly seedFaces: readonly string[];
  readonly enabledGroups: readonly SmartFaceGroupKind[];
  readonly action: SmartMultiFaceEditAction;
  readonly detectionOptions?: SmartDirectEditDetectionOptions;
  readonly id?: string;
}

export interface SmartMultiFaceDirectEditResult {
  readonly brep: Brep;
  readonly appliedGroups: readonly SmartFaceGroupKind[];
  readonly targetFaceIds: readonly string[];
  readonly targetFaceNames: readonly string[];
  readonly stepCount: number;
  readonly directResults: readonly DirectModelingResult[];
  readonly check: BrepCheckReport;
}

export interface OneClickDeleteAndPatchOptions extends DeleteFaceHealOptions {
  readonly expandFeature?: boolean;
}

export interface OneClickDeleteAndPatchResult {
  readonly brep: Brep;
  readonly featureKind: DirectFeatureKind | 'rib-or-slot' | 'custom-face-set';
  readonly recognizedFeatureId: string | null;
  readonly seedFaceIds: readonly string[];
  readonly resolvedFaceIds: readonly string[];
  readonly resolvedFaceNames: readonly string[];
  readonly directResult: DirectModelingResult;
  readonly check: BrepCheckReport;
}

interface FaceGeometricSignature {
  readonly face: BrepFace;
  readonly token: string;
  readonly centroid: Point;
  readonly analytic: AnalyticSurfaceDescriptor | null;
}

function faceToken(face: BrepFace): string {
  return face.name ?? face.id;
}

function resolveFaceRef(brep: Brep, ref: string): BrepFace | null {
  for (let i = 0; i < brep.faces.length; i++) {
    const face = brep.faces[i];
    if (face.id === ref || face.name === ref) return face;
  }
  return null;
}

function computeFaceCentroid(face: BrepFace): Point {
  if (face.surface.kind === 'facets') {
    const pos = face.surface.positions;
    const count = Math.floor(pos.length / 3);
    if (count === 0) return [0, 0, 0];
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (let i = 0; i < count; i++) {
      sx += pos[i * 3];
      sy += pos[i * 3 + 1];
      sz += pos[i * 3 + 2];
    }
    return [sx / count, sy / count, sz / count];
  }
  const dom = surfaceDomain(face.surface);
  const uMid = 0.5 * (dom.u[0] + dom.u[1]);
  const vMid = 0.5 * (dom.v[0] + dom.v[1]);
  return evaluateSurface(face.surface, uMid, vMid);
}

function buildFaceSignatures(brep: Brep): readonly FaceGeometricSignature[] {
  const sigs: FaceGeometricSignature[] = [];
  for (let i = 0; i < brep.faces.length; i++) {
    const face = brep.faces[i];
    sigs.push({
      face,
      token: faceToken(face),
      centroid: computeFaceCentroid(face),
      analytic: analyticOfFace(face) ?? null,
    });
  }
  return sigs;
}

function computeBrepBoundingBox(brep: Brep): { readonly min: Point; readonly max: Point; readonly center: Point } {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < brep.vertices.length; i++) {
    const p = brep.vertices[i].point;
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[2] < minZ) minZ = p[2];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
    if (p[2] > maxZ) maxZ = p[2];
  }
  if (!Number.isFinite(minX)) {
    return { min: [0, 0, 0], max: [0, 0, 0], center: [0, 0, 0] };
  }
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    center: [0.5 * (minX + maxX), 0.5 * (minY + maxY), 0.5 * (minZ + maxZ)],
  };
}

function defaultSymmetryPlanesForBrep(brep: Brep): readonly SmartSymmetryPlaneSpec[] {
  const box = computeBrepBoundingBox(brep);
  return [
    { id: 'midplane-x', origin: box.center, normal: [1, 0, 0] },
    { id: 'midplane-y', origin: box.center, normal: [0, 1, 0] },
    { id: 'midplane-z', origin: box.center, normal: [0, 0, 1] },
  ];
}

function reflectPointAcrossPlane(p: Point, plane: SmartSymmetryPlaneSpec): Point {
  const n = unit(plane.normal);
  const d = dotSub(p, plane.origin, n);
  return subScaled(p, n, 2 * d);
}

function reflectVectorAcrossPlane(v: Point, plane: SmartSymmetryPlaneSpec): Point {
  const n = unit(plane.normal);
  return subScaled(v, n, 2 * dot(v, n));
}

function axisDistanceBetweenLines(o1: Point, a1: Point, o2: Point): number {
  const diff = sub(o2, o1);
  const along = scale(a1, dot(diff, a1));
  return dist(diff, along);
}

function descriptorAxisInfo(desc: AnalyticSurfaceDescriptor | null): { readonly origin: Point; readonly axis: Point } | null {
  if (!desc) return null;
  if (desc.kind === 'cylinder' || desc.kind === 'cone') {
    return { origin: desc.origin, axis: desc.axis };
  }
  if (desc.kind === 'torus') {
    return { origin: desc.center, axis: desc.axis };
  }
  return null;
}

function detectSameRadiusHolesGroup(
  seedSigs: readonly FaceGeometricSignature[],
  allSigs: readonly FaceGeometricSignature[],
  radiusTol: number,
): SmartFaceGroupMatch | null {
  const seedRadii: { readonly radius: number; readonly outward: 1 | -1 }[] = [];
  for (let i = 0; i < seedSigs.length; i++) {
    const a = seedSigs[i].analytic;
    if (a && a.kind === 'cylinder') {
      seedRadii.push({ radius: a.radius, outward: a.outward });
    }
  }
  if (seedRadii.length === 0) return null;

  const seedIdSet = new Set(seedSigs.map(s => s.face.id));
  const matched: FaceGeometricSignature[] = [];
  let addedCount = 0;
  for (let i = 0; i < allSigs.length; i++) {
    const sig = allSigs[i];
    if (seedIdSet.has(sig.face.id)) {
      matched.push(sig);
      continue;
    }
    const a = sig.analytic;
    if (!a || a.kind !== 'cylinder') continue;
    let isMatch = false;
    for (let k = 0; k < seedRadii.length; k++) {
      if (a.outward === seedRadii[k].outward && Math.abs(a.radius - seedRadii[k].radius) <= radiusTol) {
        isMatch = true;
        break;
      }
    }
    if (isMatch) {
      matched.push(sig);
      addedCount++;
    }
  }
  if (addedCount === 0) return null;
  const primaryRadius = seedRadii[0].radius;
  const roleLabel = seedRadii[0].outward === -1 ? 'Same Radius Holes' : 'Same Radius Cylinders';
  return {
    kind: 'same-radius-holes',
    label: `${roleLabel} (R=${primaryRadius.toFixed(2)} mm)`,
    faceIds: matched.map(m => m.face.id),
    faceNames: matched.map(m => m.token),
    addedCount,
    radiusMM: primaryRadius,
  };
}

function detectCoPlanarGroup(
  seedSigs: readonly FaceGeometricSignature[],
  allSigs: readonly FaceGeometricSignature[],
  distTol: number,
  cosTol: number,
): SmartFaceGroupMatch | null {
  const seedPlanes: { readonly origin: Point; readonly normal: Point }[] = [];
  for (let i = 0; i < seedSigs.length; i++) {
    const a = seedSigs[i].analytic;
    if (a && a.kind === 'plane') {
      seedPlanes.push({ origin: a.origin, normal: a.normal });
    }
  }
  if (seedPlanes.length === 0) return null;

  const seedIdSet = new Set(seedSigs.map(s => s.face.id));
  const matched: FaceGeometricSignature[] = [];
  let addedCount = 0;
  for (let i = 0; i < allSigs.length; i++) {
    const sig = allSigs[i];
    if (seedIdSet.has(sig.face.id)) {
      matched.push(sig);
      continue;
    }
    const a = sig.analytic;
    if (!a || a.kind !== 'plane') continue;
    let isMatch = false;
    for (let k = 0; k < seedPlanes.length; k++) {
      const sp = seedPlanes[k];
      if (dot(a.normal, sp.normal) >= cosTol) {
        const offset = Math.abs(dotSub(a.origin, sp.origin, sp.normal));
        if (offset <= distTol) {
          isMatch = true;
          break;
        }
      }
    }
    if (isMatch) {
      matched.push(sig);
      addedCount++;
    }
  }
  if (addedCount === 0) return null;
  return {
    kind: 'co-planar',
    label: 'Co-Planar Faces',
    faceIds: matched.map(m => m.face.id),
    faceNames: matched.map(m => m.token),
    addedCount,
  };
}

function detectCoAxialGroup(
  seedSigs: readonly FaceGeometricSignature[],
  allSigs: readonly FaceGeometricSignature[],
  distTol: number,
  cosTol: number,
): SmartFaceGroupMatch | null {
  const seedAxes: { readonly origin: Point; readonly axis: Point }[] = [];
  for (let i = 0; i < seedSigs.length; i++) {
    const info = descriptorAxisInfo(seedSigs[i].analytic);
    if (info) seedAxes.push(info);
  }
  if (seedAxes.length === 0) return null;

  const seedIdSet = new Set(seedSigs.map(s => s.face.id));
  const matched: FaceGeometricSignature[] = [];
  let addedCount = 0;
  for (let i = 0; i < allSigs.length; i++) {
    const sig = allSigs[i];
    if (seedIdSet.has(sig.face.id)) {
      matched.push(sig);
      continue;
    }
    const info = descriptorAxisInfo(sig.analytic);
    if (!info) continue;
    let isMatch = false;
    for (let k = 0; k < seedAxes.length; k++) {
      const sa = seedAxes[k];
      if (Math.abs(dot(info.axis, sa.axis)) >= cosTol) {
        if (axisDistanceBetweenLines(sa.origin, sa.axis, info.origin) <= distTol) {
          isMatch = true;
          break;
        }
      }
    }
    if (isMatch) {
      matched.push(sig);
      addedCount++;
    }
  }
  if (addedCount === 0) return null;
  return {
    kind: 'co-axial',
    label: 'Co-Axial / Concentric Faces',
    faceIds: matched.map(m => m.face.id),
    faceNames: matched.map(m => m.token),
    addedCount,
  };
}

function isSymmetricFacePair(
  seed: FaceGeometricSignature,
  candidate: FaceGeometricSignature,
  plane: SmartSymmetryPlaneSpec,
  symTol: number,
  cosTol: number,
): boolean {
  if (!seed.analytic || !candidate.analytic) return false;
  if (seed.analytic.kind !== candidate.analytic.kind) return false;

  const reflectedCentroid = reflectPointAcrossPlane(seed.centroid, plane);
  if (dist(reflectedCentroid, candidate.centroid) > Math.max(symTol, 1.0)) {
    if (seed.analytic.kind !== 'plane') return false;
  }

  if (seed.analytic.kind === 'plane' && candidate.analytic.kind === 'plane') {
    const reflectedNormal = reflectVectorAcrossPlane(seed.analytic.normal, plane);
    if (dot(reflectedNormal, candidate.analytic.normal) < cosTol) return false;
    const reflectedOrigin = reflectPointAcrossPlane(seed.analytic.origin, plane);
    const planeDist = Math.abs(dotSub(candidate.analytic.origin, reflectedOrigin, candidate.analytic.normal));
    if (planeDist > symTol) return false;
    return dist(reflectedCentroid, candidate.centroid) <= Math.max(symTol * 10, 0.5);
  }

  if (seed.analytic.kind === 'cylinder' && candidate.analytic.kind === 'cylinder') {
    if (seed.analytic.outward !== candidate.analytic.outward) return false;
    if (Math.abs(seed.analytic.radius - candidate.analytic.radius) > symTol) return false;
    const reflectedAxis = reflectVectorAcrossPlane(seed.analytic.axis, plane);
    if (Math.abs(dot(reflectedAxis, candidate.analytic.axis)) < cosTol) return false;
    const reflectedOrigin = reflectPointAcrossPlane(seed.analytic.origin, plane);
    return axisDistanceBetweenLines(candidate.analytic.origin, candidate.analytic.axis, reflectedOrigin) <= symTol;
  }

  if (seed.analytic.kind === 'sphere' && candidate.analytic.kind === 'sphere') {
    if (seed.analytic.outward !== candidate.analytic.outward) return false;
    if (Math.abs(seed.analytic.radius - candidate.analytic.radius) > symTol) return false;
    const reflectedCenter = reflectPointAcrossPlane(seed.analytic.center, plane);
    return dist(reflectedCenter, candidate.analytic.center) <= symTol;
  }

  return false;
}

function detectSymmetricGroup(
  brep: Brep,
  seedSigs: readonly FaceGeometricSignature[],
  allSigs: readonly FaceGeometricSignature[],
  options: SmartDirectEditDetectionOptions,
  cosTol: number,
): SmartFaceGroupMatch | null {
  const symTol = options.symmetryToleranceMM ?? 1e-2;
  const planes = options.symmetryPlanes && options.symmetryPlanes.length > 0
    ? options.symmetryPlanes
    : defaultSymmetryPlanesForBrep(brep);

  const seedIdSet = new Set(seedSigs.map(s => s.face.id));
  let bestPlane: SmartSymmetryPlaneSpec | null = null;
  let bestMatches: FaceGeometricSignature[] = [];

  for (let pi = 0; pi < planes.length; pi++) {
    const plane = planes[pi];
    const matchedIds = new Set<string>(seedIdSet);
    const added: FaceGeometricSignature[] = [];
    for (let si = 0; si < seedSigs.length; si++) {
      const seed = seedSigs[si];
      for (let ci = 0; ci < allSigs.length; ci++) {
        const cand = allSigs[ci];
        if (matchedIds.has(cand.face.id)) continue;
        if (isSymmetricFacePair(seed, cand, plane, symTol, cosTol)) {
          matchedIds.add(cand.face.id);
          added.push(cand);
        }
      }
    }
    if (added.length > bestMatches.length) {
      bestMatches = added;
      bestPlane = plane;
    }
  }

  if (!bestPlane || bestMatches.length === 0) return null;
  const combined = [...seedSigs, ...bestMatches];
  return {
    kind: 'symmetric',
    label: `Symmetric Counterparts (${bestPlane.id})`,
    faceIds: combined.map(m => m.face.id),
    faceNames: combined.map(m => m.token),
    addedCount: bestMatches.length,
    symmetryPlane: bestPlane,
  };
}

/**
 * Auto-detects 1-click Smart Direct Edit face groups (`same-radius-holes`, `co-planar`,
 * `co-axial`, and `symmetric`) from one or more seed faces on a B-Rep solid.
 */
export function detectSmartDirectEditGroups(
  brep: Brep,
  seedFaces: readonly string[],
  options: SmartDirectEditDetectionOptions = {},
): SmartDirectEditDetectionResult {
  if (seedFaces.length === 0) {
    throw new BrepError('INPUT', 'detectSmartDirectEditGroups requires at least one seed face');
  }
  const allSigs = buildFaceSignatures(brep);
  const sigById = new Map<string, FaceGeometricSignature>();
  for (let i = 0; i < allSigs.length; i++) sigById.set(allSigs[i].face.id, allSigs[i]);

  const seedSigs: FaceGeometricSignature[] = [];
  const seenSeeds = new Set<string>();
  for (let i = 0; i < seedFaces.length; i++) {
    const face = resolveFaceRef(brep, seedFaces[i]);
    if (!face) {
      throw new BrepError('INPUT', `detectSmartDirectEditGroups: unknown face '${seedFaces[i]}'`);
    }
    if (seenSeeds.has(face.id)) continue;
    seenSeeds.add(face.id);
    const sig = sigById.get(face.id);
    if (sig) seedSigs.push(sig);
  }

  const distTol = options.distanceToleranceMM ?? 1e-3;
  const radiusTol = options.radiusToleranceMM ?? 1e-3;
  const angleTol = options.angleToleranceRad ?? 1e-3;
  const cosTol = Math.cos(angleTol);

  const groups: SmartFaceGroupMatch[] = [];
  const byKind: Partial<Record<SmartFaceGroupKind, SmartFaceGroupMatch>> = {};

  const sameRadius = detectSameRadiusHolesGroup(seedSigs, allSigs, radiusTol);
  if (sameRadius) {
    groups.push(sameRadius);
    byKind['same-radius-holes'] = sameRadius;
  }

  const coPlanar = detectCoPlanarGroup(seedSigs, allSigs, distTol, cosTol);
  if (coPlanar) {
    groups.push(coPlanar);
    byKind['co-planar'] = coPlanar;
  }

  const coAxial = detectCoAxialGroup(seedSigs, allSigs, distTol, cosTol);
  if (coAxial) {
    groups.push(coAxial);
    byKind['co-axial'] = coAxial;
  }

  const symmetric = detectSymmetricGroup(brep, seedSigs, allSigs, options, cosTol);
  if (symmetric) {
    groups.push(symmetric);
    byKind['symmetric'] = symmetric;
  }

  return {
    seedFaceIds: seedSigs.map(s => s.face.id),
    seedFaceNames: seedSigs.map(s => s.token),
    groups,
    byKind,
  };
}

/**
 * Expands a seed face selection by uniting all user-toggled Smart Direct Edit groups.
 */
export function expandSmartDirectEditSelection(
  brep: Brep,
  seedFaces: readonly string[],
  enabledGroups: readonly SmartFaceGroupKind[],
  options: SmartDirectEditDetectionOptions = {},
): {
  readonly detection: SmartDirectEditDetectionResult;
  readonly appliedGroups: readonly SmartFaceGroupKind[];
  readonly faceIds: readonly string[];
  readonly faceNames: readonly string[];
} {
  const detection = detectSmartDirectEditGroups(brep, seedFaces, options);
  const idSet = new Set<string>(detection.seedFaceIds);
  const nameById = new Map<string, string>();
  for (let i = 0; i < detection.seedFaceIds.length; i++) {
    nameById.set(detection.seedFaceIds[i], detection.seedFaceNames[i]);
  }
  const appliedGroups: SmartFaceGroupKind[] = [];

  for (let i = 0; i < enabledGroups.length; i++) {
    const kind = enabledGroups[i];
    const match = detection.byKind[kind];
    if (!match) continue;
    appliedGroups.push(kind);
    for (let j = 0; j < match.faceIds.length; j++) {
      idSet.add(match.faceIds[j]);
      nameById.set(match.faceIds[j], match.faceNames[j]);
    }
  }

  const faceIds = Array.from(idSet);
  const faceNames = faceIds.map(id => nameById.get(id) ?? id);
  return { detection, appliedGroups, faceIds, faceNames };
}

function groupCylindricalFacesByAxis(
  brep: Brep,
  faceNames: readonly string[],
): readonly (readonly string[])[] {
  const clusters: { readonly origin: Point; readonly axis: Point; readonly names: string[] }[] = [];
  for (let i = 0; i < faceNames.length; i++) {
    const face = resolveFaceRef(brep, faceNames[i]);
    if (!face) continue;
    const desc = analyticOfFace(face);
    if (!desc || desc.kind !== 'cylinder') continue;
    let placed = false;
    for (let c = 0; c < clusters.length; c++) {
      const cl = clusters[c];
      if (Math.abs(dot(cl.axis, desc.axis)) >= 1 - 1e-4 && axisDistanceBetweenLines(cl.origin, cl.axis, desc.origin) <= 1e-2) {
        cl.names.push(faceToken(face));
        placed = true;
        break;
      }
    }
    if (!placed) {
      clusters.push({ origin: desc.origin, axis: desc.axis, names: [faceToken(face)] });
    }
  }
  return clusters.map(c => c.names);
}

/**
 * Applies a multi-face Direct Edit (`offset`, `resize-radius`, or `translate`) across the seed
 * face(s) and all user-toggled smart groups (`same-radius-holes`, `co-planar`, `co-axial`, `symmetric`).
 */
export function applySmartMultiFaceDirectEdit(
  brep: Brep,
  request: SmartMultiFaceDirectEditRequest,
): SmartMultiFaceDirectEditResult {
  const expanded = expandSmartDirectEditSelection(
    brep,
    request.seedFaces,
    request.enabledGroups,
    request.detectionOptions,
  );
  const opId = request.id ?? 'smart_direct_edit';
  const directResults: DirectModelingResult[] = [];
  let current = brep;

  if (request.action.kind === 'offset') {
    for (let i = 0; i < expanded.faceNames.length; i++) {
      const res = directMoveFaces(
        current,
        { faces: [expanded.faceNames[i]], mode: 'offset', distanceMM: request.action.distanceMM },
        `${opId}_${i}`,
      );
      directResults.push(res);
      current = res.brep;
    }
  } else if (request.action.kind === 'resize-radius') {
    const clusters = groupCylindricalFacesByAxis(current, expanded.faceNames);
    if (clusters.length === 0) {
      throw new BrepError('INPUT', 'applySmartMultiFaceDirectEdit(resize-radius): no cylindrical faces in selection');
    }
    for (let i = 0; i < clusters.length; i++) {
      const res = resizeCylindricalFeature(current, clusters[i], request.action.newRadiusMM, `${opId}_${i}`);
      directResults.push(res);
      current = res.brep;
    }
  } else {
    const symGroup = expanded.appliedGroups.includes('symmetric')
      ? expanded.detection.byKind['symmetric']
      : undefined;
    if (symGroup?.symmetryPlane) {
      const seedNameSet = new Set(expanded.detection.seedFaceNames);
      const primaryFaces = expanded.faceNames.filter(n => seedNameSet.has(n));
      const counterpartFaces = expanded.faceNames.filter(n => !seedNameSet.has(n));
      if (primaryFaces.length > 0) {
        const res1 = directMoveFaces(
          current,
          { faces: primaryFaces, mode: 'translate', offset: request.action.offset },
          `${opId}_primary`,
        );
        directResults.push(res1);
        current = res1.brep;
      }
      if (counterpartFaces.length > 0) {
        const mirroredOffset = reflectVectorAcrossPlane(request.action.offset, symGroup.symmetryPlane);
        const res2 = directMoveFaces(
          current,
          { faces: counterpartFaces, mode: 'translate', offset: mirroredOffset },
          `${opId}_symmetric`,
        );
        directResults.push(res2);
        current = res2.brep;
      }
    } else {
      const res = directMoveFaces(
        current,
        { faces: expanded.faceNames, mode: 'translate', offset: request.action.offset },
        opId,
      );
      directResults.push(res);
      current = res.brep;
    }
  }

  return {
    brep: current,
    appliedGroups: expanded.appliedGroups,
    targetFaceIds: expanded.faceIds,
    targetFaceNames: expanded.faceNames,
    stepCount: directResults.length,
    directResults,
    check: checkBrep(current),
  };
}

function findMatchingRecognizedFeature(
  features: readonly RecognizedDirectFeature[],
  seedFaceIds: ReadonlySet<string>,
  seedFaceNames: ReadonlySet<string>,
): RecognizedDirectFeature | null {
  for (let i = 0; i < features.length; i++) {
    const feat = features[i];
    for (let j = 0; j < feat.faceIds.length; j++) {
      if (seedFaceIds.has(feat.faceIds[j])) return feat;
    }
    for (let j = 0; j < feat.faceNames.length; j++) {
      if (seedFaceNames.has(feat.faceNames[j])) return feat;
    }
  }
  return null;
}

function buildFaceAdjacencyMap(brep: Brep): Map<string, Set<string>> {
  const loopToFace = new Map<string, string>();
  for (let i = 0; i < brep.loops.length; i++) loopToFace.set(brep.loops[i].id, brep.loops[i].face);
  const edgeFaces = new Map<string, string[]>();
  for (let i = 0; i < brep.coedges.length; i++) {
    const coedge = brep.coedges[i];
    const fid = loopToFace.get(coedge.loop);
    if (!fid) continue;
    let list = edgeFaces.get(coedge.edge);
    if (!list) {
      list = [];
      edgeFaces.set(coedge.edge, list);
    }
    if (!list.includes(fid)) list.push(fid);
  }
  const adj = new Map<string, Set<string>>();
  for (let i = 0; i < brep.faces.length; i++) adj.set(brep.faces[i].id, new Set<string>());
  for (const faces of edgeFaces.values()) {
    for (let i = 0; i < faces.length; i++) {
      for (let j = i + 1; j < faces.length; j++) {
        adj.get(faces[i])?.add(faces[j]);
        adj.get(faces[j])?.add(faces[i]);
      }
    }
  }
  return adj;
}

function expandInnerLoopFeatureFaces(
  brep: Brep,
  seedFaceIds: readonly string[],
  allowUpwardCoaxialStage = true,
): readonly string[] {
  const faceById = new Map<string, BrepFace>();
  for (let i = 0; i < brep.faces.length; i++) faceById.set(brep.faces[i].id, brep.faces[i]);
  const loopById = new Map<string, BrepLoop>();
  for (let i = 0; i < brep.loops.length; i++) loopById.set(brep.loops[i].id, brep.loops[i]);
  const edgeById = new Map<string, BrepEdge>();
  for (let i = 0; i < brep.edges.length; i++) edgeById.set(brep.edges[i].id, brep.edges[i]);

  let hasInnerLoop = false;
  for (let i = 0; i < brep.loops.length; i++) {
    if (brep.loops[i].kind === 'inner') {
      hasInnerLoop = true;
      break;
    }
  }
  if (!hasInnerLoop) return seedFaceIds;

  const edgeUses = new Map<string, { readonly faceId: string; readonly loopKind: 'outer' | 'inner' }[]>();
  for (let i = 0; i < brep.coedges.length; i++) {
    const ce = brep.coedges[i];
    if (!edgeById.has(ce.edge)) continue;
    const lp = loopById.get(ce.loop);
    if (!lp) continue;
    let list = edgeUses.get(ce.edge);
    if (!list) {
      list = [];
      edgeUses.set(ce.edge, list);
    }
    if (!list.some(u => u.faceId === lp.face && u.loopKind === lp.kind)) {
      list.push({ faceId: lp.face, loopKind: lp.kind });
    }
  }

  // Partition faces into outer-loop-connected stages so intermediate step floors (e.g. counterbore
  // annular shoulders, whose outer loop attaches to an inner loop of an exterior host face) are not
  // mistaken for root host faces (#4350).
  const outerAdj = new Map<string, Set<string>>();
  for (let i = 0; i < brep.faces.length; i++) outerAdj.set(brep.faces[i].id, new Set<string>());
  for (const uses of edgeUses.values()) {
    for (let i = 0; i < uses.length; i++) {
      if (uses[i].loopKind !== 'outer') continue;
      for (let j = i + 1; j < uses.length; j++) {
        if (uses[j].loopKind !== 'outer') continue;
        outerAdj.get(uses[i].faceId)?.add(uses[j].faceId);
        outerAdj.get(uses[j].faceId)?.add(uses[i].faceId);
      }
    }
  }

  const compIdByFace = new Map<string, number>();
  const compFaces: string[][] = [];
  for (let i = 0; i < brep.faces.length; i++) {
    const startId = brep.faces[i].id;
    if (compIdByFace.has(startId)) continue;
    const cid = compFaces.length;
    const members: string[] = [];
    const q: string[] = [startId];
    compIdByFace.set(startId, cid);
    while (q.length > 0) {
      const cur = q.shift()!;
      members.push(cur);
      for (const nxt of outerAdj.get(cur) ?? []) {
        if (!compIdByFace.has(nxt)) {
          compIdByFace.set(nxt, cid);
          q.push(nxt);
        }
      }
    }
    compFaces.push(members);
  }

  const hasParentInnerLoop = new Set<number>();
  for (const uses of edgeUses.values()) {
    for (let i = 0; i < uses.length; i++) {
      for (let j = 0; j < uses.length; j++) {
        if (i === j) continue;
        const cA = compIdByFace.get(uses[i].faceId);
        const cB = compIdByFace.get(uses[j].faceId);
        if (cA !== undefined && cB !== undefined && cA !== cB && uses[i].loopKind === 'outer' && uses[j].loopKind === 'inner') {
          hasParentInnerLoop.add(cA);
        }
      }
    }
  }

  const rootHostFaces = new Set<string>();
  for (let cid = 0; cid < compFaces.length; cid++) {
    if (!hasParentInnerLoop.has(cid)) {
      for (const fid of compFaces[cid]) rootHostFaces.add(fid);
    }
  }
  if (rootHostFaces.size === 0 || seedFaceIds.every(id => rootHostFaces.has(id))) {
    return seedFaceIds;
  }

  const faceEdgeUses = new Map<string, { readonly otherFaceId: string; readonly myKind: 'outer' | 'inner'; readonly otherKind: 'outer' | 'inner' }[]>();
  for (let i = 0; i < brep.faces.length; i++) faceEdgeUses.set(brep.faces[i].id, []);
  for (const uses of edgeUses.values()) {
    for (let i = 0; i < uses.length; i++) {
      for (let j = 0; j < uses.length; j++) {
        if (i === j) continue;
        faceEdgeUses.get(uses[i].faceId)?.push({
          otherFaceId: uses[j].faceId,
          myKind: uses[i].loopKind,
          otherKind: uses[j].loopKind,
        });
      }
    }
  }

  const axisOfFace = (fid: string): { readonly origin: Point; readonly axis: Point } | null => {
    const f = faceById.get(fid);
    if (!f) return null;
    const info = descriptorAxisInfo(analyticOfFace(f) ?? null);
    return info ? { origin: info.origin, axis: unit(info.axis) } : null;
  };

  const isCoaxialParentStage = (compId: number, axes: readonly { readonly origin: Point; readonly axis: Point }[]): boolean => {
    if (axes.length === 0) return false;
    const members = compFaces[compId];
    let rotationalMatches = 0;
    for (let i = 0; i < members.length; i++) {
      const f = faceById.get(members[i]);
      if (!f) return false;
      const desc = analyticOfFace(f) ?? null;
      const ax = descriptorAxisInfo(desc);
      if (ax) {
        const uAx = unit(ax.axis);
        const ok = axes.some(
          ref => Math.abs(dot(uAx, ref.axis)) >= 1 - 1e-3 && axisDistanceBetweenLines(ref.origin, ref.axis, ax.origin) <= 1e-2,
        );
        if (!ok) return false;
        rotationalMatches++;
      } else if (desc && desc.kind === 'plane') {
        const uN = unit(desc.normal);
        const ok = axes.some(ref => Math.abs(dot(uN, ref.axis)) >= 1 - 1e-2);
        if (!ok) return false;
      } else {
        return false;
      }
    }
    return rotationalMatches > 0;
  };

  const visited = new Set<string>(seedFaceIds.filter(id => !rootHostFaces.has(id)));
  let changed = true;
  while (changed) {
    changed = false;
    // 1. Same-stage (outer <-> outer) and downward child-feature (inner -> outer) traversal
    const queue: string[] = Array.from(visited);
    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (const link of faceEdgeUses.get(curr) ?? []) {
        if (visited.has(link.otherFaceId) || rootHostFaces.has(link.otherFaceId)) continue;
        if (link.otherKind === 'outer' && (link.myKind === 'outer' || link.myKind === 'inner')) {
          visited.add(link.otherFaceId);
          queue.push(link.otherFaceId);
          changed = true;
        }
      }
    }
    // 2. Upward coaxial compound-hole stage expansion (e.g. lower bore -> counterbore shoulder + upper bore)
    if (allowUpwardCoaxialStage) {
      const axes: { readonly origin: Point; readonly axis: Point }[] = [];
      for (const fid of visited) {
        const ax = axisOfFace(fid);
        if (ax) axes.push(ax);
      }
      if (axes.length > 0) {
        for (const curr of Array.from(visited)) {
          for (const link of faceEdgeUses.get(curr) ?? []) {
            if (visited.has(link.otherFaceId) || rootHostFaces.has(link.otherFaceId)) continue;
            if (link.myKind === 'outer' && link.otherKind === 'inner') {
              const parentComp = compIdByFace.get(link.otherFaceId);
              if (parentComp !== undefined && isCoaxialParentStage(parentComp, axes)) {
                for (const pf of compFaces[parentComp]) {
                  if (!visited.has(pf) && !rootHostFaces.has(pf)) {
                    visited.add(pf);
                    changed = true;
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  return visited.size > 0 ? Array.from(visited) : seedFaceIds;
}

/**
 * 1-Click Delete & Patch: selects any face (or partial face set) of a hole, pocket, boss,
 * fillet, chamfer, or slot/rib, automatically expands to the full feature face set, and
 * removes + heals/extends surrounding host faces cleanly via `deleteFacesAndHeal`.
 */
export function oneClickDeleteAndPatch(
  brep: Brep,
  seedFaces: readonly string[],
  options: OneClickDeleteAndPatchOptions = {},
): OneClickDeleteAndPatchResult {
  if (seedFaces.length === 0) {
    throw new BrepError('INPUT', 'oneClickDeleteAndPatch requires at least one face');
  }
  const faceById = new Map<string, BrepFace>();
  for (let i = 0; i < brep.faces.length; i++) faceById.set(brep.faces[i].id, brep.faces[i]);

  const resolvedSeeds: BrepFace[] = [];
  for (let i = 0; i < seedFaces.length; i++) {
    const face = resolveFaceRef(brep, seedFaces[i]);
    if (!face) {
      throw new BrepError('INPUT', `oneClickDeleteAndPatch: unknown face '${seedFaces[i]}'`);
    }
    resolvedSeeds.push(face);
  }
  const seedFaceIds = resolvedSeeds.map(f => f.id);
  const seedIdSet = new Set(seedFaceIds);
  const seedNameSet = new Set(resolvedSeeds.map(f => faceToken(f)));

  let featureKind: OneClickDeleteAndPatchResult['featureKind'] = 'custom-face-set';
  let recognizedFeatureId: string | null = null;
  let targetFaceIds: readonly string[] = seedFaceIds;

  if (options.expandFeature !== false) {
    const recognition = recognizeDirectFeatures(brep);
    const matched = findMatchingRecognizedFeature(recognition.features, seedIdSet, seedNameSet);
    if (matched) {
      featureKind = matched.kind;
      recognizedFeatureId = matched.id;
      const merged = Array.from(new Set<string>([...seedFaceIds, ...matched.faceIds]));
      const compoundExpanded = (matched.kind === 'through-hole' || matched.kind === 'blind-hole' || matched.kind === 'pocket')
        ? expandInnerLoopFeatureFaces(brep, merged, matched.kind !== 'pocket')
        : merged;
      targetFaceIds = compoundExpanded;
    } else {
      const expanded = expandInnerLoopFeatureFaces(brep, seedFaceIds);
      if (expanded.length > seedFaceIds.length) {
        const allRotationalOrPlanarCap = expanded.some(id => {
          const f = faceById.get(id);
          const a = f ? analyticOfFace(f) : undefined;
          return a?.kind === 'cylinder' || a?.kind === 'cone';
        });
        featureKind = allRotationalOrPlanarCap ? 'through-hole' : 'rib-or-slot';
        targetFaceIds = expanded;
      }
    }
  }

  const targetFaceNames = targetFaceIds.map(id => {
    const f = faceById.get(id);
    return f ? faceToken(f) : id;
  });

  const directResult = deleteFacesAndHeal(brep, targetFaceNames, options);

  return {
    brep: directResult.brep,
    featureKind,
    recognizedFeatureId,
    seedFaceIds,
    resolvedFaceIds: targetFaceIds,
    resolvedFaceNames: targetFaceNames,
    directResult,
    check: directResult.check,
  };
}
