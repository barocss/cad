import { dot, len, sub, subScaled } from '../../core/vec3.js';
import type { Surface } from '../../types.js';
import type { AnalyticSurfaceKind } from '../analytic-descriptor.js';
import type { Brep, BrepFace } from '../brep-core.js';
import { sampleNurbsSurface, tryFitPlane, tryFitSphere, tryFitCylinder, tryFitCone, tryFitTorus } from '../brep-heal-fit.js';
import { appendToMapArray, addToMapSet } from '../../core/kernel-ssot-utils.js';
import type { AnalyticSimplificationOptions, AnalyticSurfaceFit, SplitCylinderPair, SimplifyAnalyticFacesResult } from './types.js';

/**
 * Classifies a NURBS surface as an exact analytic surface (plane, sphere, cylinder, cone, or torus)
 * when sampled surface points and normals match within `toleranceMM`.
 */
export function classifyNurbsAnalyticSurface(
  surface: Surface,
  sense: 'forward' | 'reversed' = 'forward',
  options: AnalyticSimplificationOptions = {},
): AnalyticSurfaceFit | null {
  const toleranceMM = options.toleranceMM ?? 1e-4;
  const sampleGrid = options.sampleGrid ?? 7;
  const samples = sampleNurbsSurface(surface, sense, sampleGrid);
  if (samples.length < 4) return null;

  const planeFit = tryFitPlane(samples, toleranceMM);
  if (planeFit) return planeFit;

  const sphereFit = tryFitSphere(samples, toleranceMM);
  if (sphereFit) return sphereFit;

  const cylinderFit = tryFitCylinder(samples, toleranceMM);
  if (cylinderFit) return cylinderFit;

  const coneFit = tryFitCone(samples, toleranceMM);
  if (coneFit) return coneFit;

  const torusFit = tryFitTorus(surface, samples, toleranceMM);
  if (torusFit) return torusFit;

  return null;
}

function detectSplitCylinderPairs(
  brep: Brep,
  faces: readonly BrepFace[],
  toleranceMM: number,
): readonly SplitCylinderPair[] {
  const faceById = new Map<string, BrepFace>();
  for (let i = 0; i < faces.length; i++) faceById.set(faces[i].id, faces[i]);

  const loopToFace = new Map<string, string>();
  for (let i = 0; i < brep.loops.length; i++) {
    loopToFace.set(brep.loops[i].id, brep.loops[i].face);
  }

  const edgeToFaces = new Map<string, Set<string>>();
  for (let i = 0; i < brep.coedges.length; i++) {
    const coedge = brep.coedges[i];
    const faceId = loopToFace.get(coedge.loop);
    if (!faceId) continue;
    addToMapSet(edgeToFaces, coedge.edge, faceId);
  }

  const pairEdges = new Map<string, string[]>();
  for (const [edgeId, adjacentFaces] of edgeToFaces.entries()) {
    const ids = Array.from(adjacentFaces);
    if (ids.length < 2) continue;
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = ids[i] < ids[j] ? ids[i] : ids[j];
        const b = ids[i] < ids[j] ? ids[j] : ids[i];
        const key = `${a}\0${b}`;
        appendToMapArray(pairEdges, key, edgeId);
      }
    }
  }

  const pairs: SplitCylinderPair[] = [];
  for (const [key, sharedEdgeIds] of pairEdges.entries()) {
    const sep = key.indexOf('\0');
    const idA = key.slice(0, sep);
    const idB = key.slice(sep + 1);
    const faceA = faceById.get(idA);
    const faceB = faceById.get(idB);
    if (!faceA?.analytic || !faceB?.analytic) continue;
    if (faceA.analytic.kind !== 'cylinder' || faceB.analytic.kind !== 'cylinder') continue;
    const cylA = faceA.analytic;
    const cylB = faceB.analytic;
    if (cylA.outward !== cylB.outward) continue;
    if (Math.abs(cylA.radius - cylB.radius) > toleranceMM) continue;
    if (Math.abs(dot(cylA.axis, cylB.axis)) < 1 - 1e-5) continue;
    const diff = sub(cylB.origin, cylA.origin);
    const perp = subScaled(diff, cylA.axis, dot(diff, cylA.axis));
    if (len(perp) > toleranceMM * 10) continue;
    pairs.push({
      faceIds: [idA, idB],
      axisOrigin: cylA.origin,
      axisDirection: cylA.axis,
      radius: 0.5 * (cylA.radius + cylB.radius),
      outward: cylA.outward,
      sharedEdgeIds,
    });
  }
  return pairs;
}

/**
 * Detects NURBS faces on a B-Rep that match exact analytic surfaces (plane, cylinder, cone,
 * sphere, or torus) within tolerance and attaches exact `AnalyticSurfaceDescriptor` metadata.
 */
export function simplifyAnalyticFaces(
  brep: Brep,
  options: AnalyticSimplificationOptions = {},
): SimplifyAnalyticFacesResult {
  const toleranceMM = options.toleranceMM ?? 1e-4;
  const byKind: Record<AnalyticSurfaceKind, number> = {
    plane: 0,
    cylinder: 0,
    cone: 0,
    sphere: 0,
    torus: 0,
  };
  const faceFits: Record<string, AnalyticSurfaceFit> = {};
  let simplifiedCount = 0;
  let alreadyAnalyticCount = 0;
  let remainingNurbsCount = 0;

  const updatedFaces: BrepFace[] = [];
  for (let i = 0; i < brep.faces.length; i++) {
    const face = brep.faces[i];
    if (face.analytic) {
      alreadyAnalyticCount++;
      byKind[face.analytic.kind]++;
      updatedFaces.push(face);
      continue;
    }
    if (face.surface.kind === 'facets') {
      updatedFaces.push(face);
      continue;
    }
    const fit = classifyNurbsAnalyticSurface(face.surface, face.sense, options);
    if (fit) {
      simplifiedCount++;
      byKind[fit.descriptor.kind]++;
      faceFits[face.id] = fit;
      updatedFaces.push({ ...face, analytic: fit.descriptor });
    } else {
      remainingNurbsCount++;
      updatedFaces.push(face);
    }
  }

  const nextBrep: Brep = { ...brep, faces: updatedFaces };
  const splitCylinderPairs = options.mergeSplitCylinders === false
    ? []
    : detectSplitCylinderPairs(nextBrep, updatedFaces, toleranceMM);

  return {
    brep: nextBrep,
    simplifiedCount,
    alreadyAnalyticCount,
    remainingNurbsCount,
    byKind,
    faceFits,
    splitCylinderPairs,
  };
}
