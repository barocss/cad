import { curveDomain, evaluateCurve } from '../../core/math.js';
import { SpatialVertexIndex27 } from '../../core/spatial-vertex-welder.js';
import { dist, dot, sub, subScaled } from '../../core/vec3.js';
import type { Curve, Point } from '../../types.js';
import { appendToMapArray } from '../../core/kernel-ssot-utils.js';
import type { BuildRadialEdgeComplexOptions, RadialEdgeComplex, ReRawFaceSpec, ReTempEdge, RadialFace, RadialEdge, RadialEdgeUse, RadialEdgeKind, RadialVertex } from './types.js';
import { reInputError, reExtractRawFacesFromBrep, reMakePlanarSurfaceFromPolygon, reMakeLineCurve, reComputeFaceMetrics, reCurvesCoincide, reUnitSafe, reOrthoBasis } from './face-extract.js';
import { reClassifyCellularRegions } from './region-classify.js';

/**
 * Builds a Weiler Radial-Edge Non-Manifold & Cellular B-Rep Complex from one or more B-Rep
 * solids/sheets and/or explicit polygonal faces (internal baffles, T-junction fins, cell walls).
 */
export function buildRadialEdgeComplex(options: BuildRadialEdgeComplexOptions): RadialEdgeComplex {
  if (!options) {
    throw reInputError('options object is required');
  }
  const breps = options.breps ?? [];
  const polyFaces = options.polygonFaces ?? [];
  if (breps.length === 0 && polyFaces.length === 0) {
    throw reInputError('at least one brep or polygonFace is required');
  }

  const id = options.id ?? 'radial_complex';
  const tolerance = options.tolerance ?? 1e-4;
  const defaultMaterialId = options.defaultMaterialId ?? 'default';

  const rawFaces: ReRawFaceSpec[] = [];
  for (let bi = 0; bi < breps.length; bi++) {
    rawFaces.push(...reExtractRawFacesFromBrep(breps[bi], bi));
  }
  for (let pi = 0; pi < polyFaces.length; pi++) {
    const pf = polyFaces[pi];
    if (!pf.vertices || pf.vertices.length < 3) {
      throw reInputError(`polygonFace "${pf.id}" must have at least 3 vertices`);
    }
    const surf = reMakePlanarSurfaceFromPolygon(`${pf.id}_surf`, pf.vertices);
    const curves: Array<{ readonly curve: Curve; readonly sense: 'forward' | 'reversed' }> = [];
    for (let vi = 0; vi < pf.vertices.length; vi++) {
      const a = pf.vertices[vi];
      const b = pf.vertices[(vi + 1) % pf.vertices.length];
      if (dist(a, b) <= tolerance) continue;
      curves.push({
        curve: reMakeLineCurve(`${pf.id}_e${vi}`, a, b),
        sense: 'forward',
      });
    }
    if (curves.length < 3) {
      throw reInputError(`polygonFace "${pf.id}" collapsed to fewer than 3 valid edges`);
    }
    rawFaces.push({
      id: pf.id,
      name: pf.name,
      surface: surf,
      boundaryCurves: curves,
      sourceBodyId: pf.sourceBodyId,
    });
  }

  if (rawFaces.length === 0) {
    throw reInputError('no valid NURBS or polygonal faces found to construct radial-edge complex');
  }

  // Deduplicate vertices & edges in O(V + E + F) using 27-neighbor spatial hashing (#3660).
  const vertCoords: Array<{ readonly id: string; readonly point: Point; readonly edges: Set<string> }> = [];
  const vertexIndex = new SpatialVertexIndex27(tolerance);
  const vertIndexById = new Map<string, number>();
  const tempEdges: ReTempEdge[] = [];
  // reCurvesCoincide(a, b, 4 * tol) guarantees dist(midA, midB) <= 4 * (4 * tol) = 16 * tol.
  // Use cell size slightly above 16 * tol so |floor(x1/h) - floor(x2/h)| <= 1 strictly even at exact boundary.
  const edgeCellSize = Math.max(tolerance * 16 * (1 + 1e-6), 1e-12);
  const invEdgeCell = 1 / edgeCellSize;
  const edgeBucketsByCell = new Map<string, ReTempEdge[]>();
  const rawUsesPerEdge = new Map<
    string,
    Array<{ readonly faceId: string; readonly sense: 'forward' | 'reversed'; readonly faceCentroid: Point }>
  >();

  const getOrAddVertex = (pt: Point): string => {
    const vIdx = vertexIndex.getOrInsertPoint(pt);
    if (vIdx < vertCoords.length) return vertCoords[vIdx].id;
    const vid = `${id}_v${vIdx}`;
    vertCoords.push({ id: vid, point: [pt[0], pt[1], pt[2]], edges: new Set() });
    vertIndexById.set(vid, vIdx);
    return vid;
  };

  // Deduplicate coinciding faces (shared wall between two touching solids becomes ONE internal face!)
  // Bucket face signatures in a 27-neighbor spatial grid keyed at `faceCentTol = tolerance * 10`
  // so every pair within Euclidean `<= faceCentTol` is guaranteed to be compared in O(F) amortized time.
  const prelimFaces: RadialFace[] = [];
  const faceCentTol = Math.max(tolerance * 10, 1e-12);
  const invFaceCell = 1 / (faceCentTol * (1 + 1e-6));
  const faceSignaturesByCell = new Map<
    string,
    Array<{ readonly centroid: Point; readonly areaMM2: number; readonly normal: Point }>
  >();

  for (let fi = 0; fi < rawFaces.length; fi++) {
    const rf = rawFaces[fi];
    const metrics = reComputeFaceMetrics(rf.surface, rf.boundaryCurves);

    // Check all 27 neighboring centroid cells for an identical coinciding face (e.g. touching wall of two adjacent boxes)
    const fcx = Math.floor(metrics.centroid[0] * invFaceCell);
    const fcy = Math.floor(metrics.centroid[1] * invFaceCell);
    const fcz = Math.floor(metrics.centroid[2] * invFaceCell);
    let isDuplicateWall = false;
    for (let dx = -1; dx <= 1 && !isDuplicateWall; dx++) {
      for (let dy = -1; dy <= 1 && !isDuplicateWall; dy++) {
        for (let dz = -1; dz <= 1 && !isDuplicateWall; dz++) {
          const bucketSigs = faceSignaturesByCell.get(`${fcx + dx},${fcy + dy},${fcz + dz}`);
          if (!bucketSigs) continue;
          for (let si = 0; si < bucketSigs.length; si++) {
            const sig = bucketSigs[si];
            if (
              dist(sig.centroid, metrics.centroid) <= faceCentTol &&
              Math.abs(sig.areaMM2 - metrics.areaMM2) <= Math.max(faceCentTol, 1e-3 * sig.areaMM2) &&
              Math.abs(dot(sig.normal, metrics.normalAtCentroid)) > 0.999
            ) {
              isDuplicateWall = true;
              break;
            }
          }
        }
      }
    }
    if (isDuplicateWall) continue;
    const newSig = {
      centroid: metrics.centroid,
      areaMM2: metrics.areaMM2,
      normal: metrics.normalAtCentroid,
    };
    const homeCellKey = `${fcx},${fcy},${fcz}`;
    appendToMapArray(faceSignaturesByCell, homeCellKey, newSig);

    const outerEdgeUses: Array<{ readonly edgeId: string; readonly sense: 'forward' | 'reversed' }> = [];

    for (let ci = 0; ci < rf.boundaryCurves.length; ci++) {
      const bc = rf.boundaryCurves[ci];
      const [t0, t1] = curveDomain(bc.curve);
      const tMid = 0.5 * (t0 + t1);
      const p0 = evaluateCurve(bc.curve, t0);
      const p1 = evaluateCurve(bc.curve, t1);
      const pMid = evaluateCurve(bc.curve, tMid);
      if (dist(p0, p1) <= tolerance && dist(p0, pMid) <= tolerance) {
        continue;
      }

      // Check all 27 neighboring edge-midpoint cells so any curve coinciding within 4 * tol
      // (whose midpoint is guaranteed within 16 * tol) matches even if endpoints are 1..4 * tol apart.
      const ecx = Math.floor(pMid[0] * invEdgeCell);
      const ecy = Math.floor(pMid[1] * invEdgeCell);
      const ecz = Math.floor(pMid[2] * invEdgeCell);

      let edgeId: string | null = null;
      let effSense: 'forward' | 'reversed' = bc.sense;
      for (let dx = -1; dx <= 1 && !edgeId; dx++) {
        for (let dy = -1; dy <= 1 && !edgeId; dy++) {
          for (let dz = -1; dz <= 1 && !edgeId; dz++) {
            const cellEdges = edgeBucketsByCell.get(`${ecx + dx},${ecy + dy},${ecz + dz}`);
            if (!cellEdges) continue;
            for (let ei = 0; ei < cellEdges.length; ei++) {
              const rel = reCurvesCoincide(bc.curve, cellEdges[ei].curve, tolerance * 4);
              if (rel) {
                edgeId = cellEdges[ei].id;
                const same = rel === 'forward';
                effSense = (bc.sense === 'forward' ? same : !same) ? 'forward' : 'reversed';
                break;
              }
            }
          }
        }
      }

      if (!edgeId) {
        const sv = getOrAddVertex(p0);
        const ev = getOrAddVertex(p1);
        edgeId = `${id}_e${tempEdges.length}`;
        const h = Math.max((t1 - t0) * 1e-3, 1e-6);
        const tan = reUnitSafe(
          sub(evaluateCurve(bc.curve, Math.min(t1, tMid + h)), evaluateCurve(bc.curve, Math.max(t0, tMid - h))),
          reUnitSafe(sub(p1, p0), [1, 0, 0]),
        );
        const tempEdge: ReTempEdge = {
          id: edgeId,
          curve: bc.curve,
          vertices: [sv, ev],
          tangentAtMidpoint: tan,
          midpoint: pMid,
        };
        tempEdges.push(tempEdge);
        const edgeHomeKey = `${ecx},${ecy},${ecz}`;
        appendToMapArray(edgeBucketsByCell, edgeHomeKey, tempEdge);
        rawUsesPerEdge.set(edgeId, []);
        const svIdx = vertIndexById.get(sv);
        if (svIdx !== undefined) vertCoords[svIdx].edges.add(edgeId);
        const evIdx = vertIndexById.get(ev);
        if (evIdx !== undefined) vertCoords[evIdx].edges.add(edgeId);
      }

      outerEdgeUses.push({ edgeId, sense: effSense });
      rawUsesPerEdge.get(edgeId)!.push({
        faceId: rf.id,
        sense: effSense,
        faceCentroid: metrics.centroid,
      });
    }

    prelimFaces.push({
      id: rf.id,
      name: rf.name,
      surface: rf.surface,
      outerEdgeUses,
      frontUseId: `${rf.id}::front`,
      backUseId: `${rf.id}::back`,
      areaMM2: metrics.areaMM2,
      centroid: metrics.centroid,
      normalAtCentroid: metrics.normalAtCentroid,
      isInternalShared: false,
      isBaffle: false,
      sourceBodyId: rf.sourceBodyId,
    });
  }

  // Build circularly ordered Weiler radial rings around every edge.
  const edges: RadialEdge[] = [];
  const edgeUses: RadialEdgeUse[] = [];
  const nonManifoldEdgeIds: string[] = [];
  const manifoldEdgeIds: string[] = [];
  const boundaryEdgeIds: string[] = [];

  for (let ei = 0; ei < tempEdges.length; ei++) {
    const te = tempEdges[ei];
    const uses = rawUsesPerEdge.get(te.id) ?? [];
    const [refU, refV] = reOrthoBasis(te.tangentAtMidpoint);

    const scored = uses.map((u, idx) => {
      const toFace = sub(u.faceCentroid, te.midpoint);
      const perp = subScaled(toFace, te.tangentAtMidpoint, dot(toFace, te.tangentAtMidpoint));
      const x = dot(perp, refU);
      const y = dot(perp, refV);
      let ang = Math.atan2(y, x);
      if (ang < 0) ang += 2 * Math.PI;
      return { ...u, angle: ang, origIdx: idx };
    });

    scored.sort((a, b) => (a.angle !== b.angle ? a.angle - b.angle : a.origIdx - b.origIdx));

    const ringIds: string[] = [];
    for (let k = 0; k < scored.length; k++) {
      ringIds.push(`${te.id}_ru${k}`);
    }
    for (let k = 0; k < scored.length; k++) {
      const item = scored[k];
      const nextIdx = (k + 1) % scored.length;
      const prevIdx = (k - 1 + scored.length) % scored.length;
      edgeUses.push({
        id: ringIds[k],
        edgeId: te.id,
        faceId: item.faceId,
        sense: item.sense,
        radialAngleRad: item.angle,
        radialIndex: k,
        radialNextId: ringIds[nextIdx],
        radialPrevId: ringIds[prevIdx],
      });
    }

    let kind: RadialEdgeKind;
    if (ringIds.length === 0) kind = 'wire';
    else if (ringIds.length === 1) {
      kind = 'boundary';
      boundaryEdgeIds.push(te.id);
    } else if (ringIds.length === 2) {
      kind = 'manifold';
      manifoldEdgeIds.push(te.id);
    } else {
      kind = 'non-manifold';
      nonManifoldEdgeIds.push(te.id);
    }

    const isManifold = ringIds.length === 2;
    edges.push({
      id: te.id,
      curve: te.curve,
      vertices: te.vertices,
      kind,
      isManifold,
      manifoldMateIds: isManifold ? [ringIds[0], ringIds[1]] : null,
      radialUseIds: ringIds,
      tangentAtMidpoint: te.tangentAtMidpoint,
    });
  }

  const vertices: RadialVertex[] = vertCoords.map((v) => ({
    id: v.id,
    point: v.point,
    incidentEdgeIds: [...v.edges],
  }));

  const { faceUses, cells, updatedFaces } = reClassifyCellularRegions(
    id,
    vertices,
    edges,
    edgeUses,
    prelimFaces,
    defaultMaterialId,
  );

  const sharedInternalFaceIds = updatedFaces.filter((f) => f.isInternalShared).map((f) => f.id);
  const baffleFaceIds = updatedFaces.filter((f) => f.isBaffle).map((f) => f.id);

  return {
    id,
    tolerance,
    vertices,
    edges,
    edgeUses,
    faces: updatedFaces,
    faceUses,
    cells,
    nonManifoldEdgeIds,
    manifoldEdgeIds,
    boundaryEdgeIds,
    sharedInternalFaceIds,
    baffleFaceIds,
  };
}
