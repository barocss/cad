import { curveDomain, evaluateCurve } from '../../core/math.js';
import { cross, dot, len, scale, sub, neg, triCross } from '../../core/vec3.js';
import type { Point } from '../../types.js';
import { indexById } from '../../core/kernel-ssot-utils.js';
import type { CellularRegion, RadialFace, RadialEdge, RadialVertex, RadialFaceSide, RadialEdgeUse, RadialFaceUse, CellularRegionKind } from './types.js';
import { reFaceLoopPoints, reUnitSafe } from './face-extract.js';

/**
 * Exact Van Oosterom–Strackee signed solid angle of triangle `(p0, p1, p2)` as seen from `pt`.
 * Positive when `(p1 - p0) x (p2 - p0)` points away from `pt` (outward cell normal).
 */
function reTriangleSolidAngle(pt: Point, p0: Point, p1: Point, p2: Point): number {
  const a = sub(p0, pt);
  const b = sub(p1, pt);
  const c = sub(p2, pt);
  const la = len(a);
  const lb = len(b);
  const lc = len(c);
  if (la < 1e-12 || lb < 1e-12 || lc < 1e-12) return 0;
  const num = dot(a, cross(b, c));
  // Guard exact coplanar branch cut (atan2(±0, negative) = ±π) for concave face fan triangles
  if (Math.abs(num) <= 1e-15 * la * lb * lc) return 0;
  const den = la * lb * lc + dot(a, b) * lc + dot(b, c) * la + dot(c, a) * lb;
  return 2 * Math.atan2(num, den);
}

/**
 * Exact 3D point-in-cell test via Gauss–Van Oosterom–Strackee solid-angle summation over all
 * oriented face triangles of `cell` (#3661). Exact for high-aspect-ratio thin plates and arbitrary
 * concave polyhedra (interior sums to ~4π, exterior sums to ~0, internal baffles cancel to 0).
 */
export function rePointInsideCell(
  pt: Point,
  cell: CellularRegion,
  faceById: ReadonlyMap<string, RadialFace>,
  edgeById: ReadonlyMap<string, RadialEdge>,
  vertexById: ReadonlyMap<string, RadialVertex>,
): boolean {
  if (cell.kind !== 'interior') return false;
  let totalSolidAngle = 0;
  for (let i = 0; i < cell.faceUseIds.length; i++) {
    const key = cell.faceUseIds[i];
    const sep = key.lastIndexOf('::');
    if (sep < 0) continue;
    const faceId = key.slice(0, sep);
    const side = key.slice(sep + 2) as RadialFaceSide;
    const face = faceById.get(faceId);
    if (!face) continue;

    const loopPts = reFaceLoopPoints(face, edgeById, vertexById);
    if (loopPts.length < 3) continue;

    const sideSign = side === 'front' ? 1 : -1;
    const outN = scale(face.normalAtCentroid, -sideSign);

    // Determine loop winding relative to `outN` via signed area normal so triangle orientation matches `outN`.
    let nx = 0;
    let ny = 0;
    let nz = 0;
    const v0 = loopPts[0];
    for (let k = 1; k + 1 < loopPts.length; k++) {
      const cr = triCross(v0, loopPts[k], loopPts[k + 1]);
      nx += cr[0];
      ny += cr[1];
      nz += cr[2];
    }
    const orientSign = dot([nx, ny, nz], outN) >= 0 ? 1 : -1;

    for (let k = 1; k + 1 < loopPts.length; k++) {
      totalSolidAngle += orientSign * reTriangleSolidAngle(pt, v0, loopPts[k], loopPts[k + 1]);
    }
  }
  // Gauss solid angle theorem: strict interior point sums to +4π (~12.566), exterior sums to ~0.
  return totalSolidAngle > 2 * Math.PI;
}

export function reClassifyCellularRegions(
  id: string,
  vertices: readonly RadialVertex[],
  edges: readonly RadialEdge[],
  edgeUses: readonly RadialEdgeUse[],
  faces: readonly RadialFace[],
  defaultMaterialId: string,
): {
  readonly faceUses: readonly RadialFaceUse[];
  readonly cells: readonly CellularRegion[];
  readonly updatedFaces: readonly RadialFace[];
} {
  const vertexById = indexById(vertices);
  const edgeById = indexById(edges);
  const edgeUseById = indexById(edgeUses);
  const faceById = indexById(faces);

  // Map (faceId, side) -> faceUseId
  const fuIdOf = (faceId: string, side: RadialFaceSide): string => `${faceId}::${side}`;

  // Build face-use adjacency graph using Weiler radial ring angular neighbors.
  // For an edge with tangent T_e and circularly sorted uses u_0, u_1, ..., u_{k-1} (CCW around T_e):
  // The angular wedge between u_m and u_{(m+1)%k} is bounded on the u_m side by the face-use whose
  // normal points CCW into the wedge (+T_e x inward_m), and on the u_{(m+1)%k} side by the face-use
  // whose normal points CW into the wedge (-T_e x inward_{m+1}).
  const adj = new Map<string, Set<string>>();
  for (let fi = 0; fi < faces.length; fi++) {
    adj.set(fuIdOf(faces[fi].id, 'front'), new Set());
    adj.set(fuIdOf(faces[fi].id, 'back'), new Set());
  }

  for (let ei = 0; ei < edges.length; ei++) {
    const edge = edges[ei];
    const ring = edge.radialUseIds;
    if (ring.length < 2) continue;

    const [t0, t1] = curveDomain(edge.curve);
    const eMid = evaluateCurve(edge.curve, 0.5 * (t0 + t1));
    const tEdge = edge.tangentAtMidpoint;

    const sideFacingCCW = (use: RadialEdgeUse): RadialFaceSide => {
      const f = faceById.get(use.faceId)!;
      const inward = reUnitSafe(sub(f.centroid, eMid), [1, 0, 0]);
      const ccwDir = cross(tEdge, inward);
      // front side has normal +f.normalAtCentroid; back side has -f.normalAtCentroid
      return dot(f.normalAtCentroid, ccwDir) >= 0 ? 'front' : 'back';
    };

    for (let m = 0; m < ring.length; m++) {
      const uCurr = edgeUseById.get(ring[m])!;
      const uNext = edgeUseById.get(ring[(m + 1) % ring.length])!;
      const sCurr = sideFacingCCW(uCurr);
      const sNextCCW = sideFacingCCW(uNext);
      const sNextCW: RadialFaceSide = sNextCCW === 'front' ? 'back' : 'front';

      const idA = fuIdOf(uCurr.faceId, sCurr);
      const idB = fuIdOf(uNext.faceId, sNextCW);
      if (idA !== idB) {
        adj.get(idA)!.add(idB);
        adj.get(idB)!.add(idA);
      }
    }
  }

  // Connected components of face-uses form the oriented bounding shells of volumetric cells.
  const visited = new Set<string>();
  const faceUseToCell = new Map<string, string>();
  const cells: CellularRegion[] = [];

  const allFaceUseKeys: Array<{ readonly faceId: string; readonly side: RadialFaceSide; readonly key: string }> = [];
  for (let fi = 0; fi < faces.length; fi++) {
    allFaceUseKeys.push({ faceId: faces[fi].id, side: 'front', key: fuIdOf(faces[fi].id, 'front') });
    allFaceUseKeys.push({ faceId: faces[fi].id, side: 'back', key: fuIdOf(faces[fi].id, 'back') });
  }

  let cellCounter = 0;
  for (let i = 0; i < allFaceUseKeys.length; i++) {
    const start = allFaceUseKeys[i];
    if (visited.has(start.key)) continue;

    const comp: string[] = [];
    const queue: string[] = [start.key];
    visited.add(start.key);
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      comp.push(cur);
      const nbrs = adj.get(cur);
      if (!nbrs) continue;
      for (const nxt of nbrs) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }

    // Check whether this component is closed:
    // A degree-1 edge belonging strictly to a slit/baffle face whose BOTH sides (`front` and `back`)
    // belong to this same component cancels its net boundary flux and does NOT open the cell (#3661).
    const compFaceIds = new Set<string>();
    const compFaceUseCounts = new Map<string, number>();
    for (let ci = 0; ci < comp.length; ci++) {
      const key = comp[ci];
      const sep = key.lastIndexOf('::');
      const faceId = key.slice(0, sep);
      compFaceIds.add(faceId);
      compFaceUseCounts.set(faceId, (compFaceUseCounts.get(faceId) ?? 0) + 1);
    }

    let hasOpenBoundaryEdge = false;
    let signedVol6 = 0;
    let totalArea = 0;
    let cx = 0;
    let cy = 0;
    let cz = 0;

    for (let ci = 0; ci < comp.length; ci++) {
      const key = comp[ci];
      const sep = key.lastIndexOf('::');
      const faceId = key.slice(0, sep);
      const side = key.slice(sep + 2) as RadialFaceSide;
      const face = faceById.get(faceId)!;
      const isDoubleSidedBaffleInComp = (compFaceUseCounts.get(faceId) ?? 0) >= 2;

      if (!isDoubleSidedBaffleInComp) {
        for (let ei = 0; ei < face.outerEdgeUses.length; ei++) {
          const edge = edgeById.get(face.outerEdgeUses[ei].edgeId);
          if (edge && edge.radialUseIds.length < 2) {
            hasOpenBoundaryEdge = true;
          }
        }
      }

      // Signed volume contribution: V = (1/3) sum (centroid . outwardNormal) * area
      // Note: inside a cell, the face-use normal points INTO the cell (from our CCW/CW sector test),
      // so outward-from-cell normal is -sideNormal!
      const sideSign = side === 'front' ? 1 : -1;
      const cellOutwardNormal = scale(face.normalAtCentroid, -sideSign);
      signedVol6 += dot(face.centroid, cellOutwardNormal) * face.areaMM2 * 2;
      totalArea += face.areaMM2;
      cx += face.centroid[0] * face.areaMM2;
      cy += face.centroid[1] * face.areaMM2;
      cz += face.centroid[2] * face.areaMM2;
    }

    const signedVolumeMM3 = signedVol6 / 6;
    const centroid: Point = totalArea > 1e-12 ? [cx / totalArea, cy / totalArea, cz / totalArea] : [0, 0, 0];

    let kind: CellularRegionKind;
    if (hasOpenBoundaryEdge || Math.abs(signedVolumeMM3) <= 1e-6) {
      kind = 'sheet';
    } else if (signedVolumeMM3 > 1e-6) {
      kind = 'interior';
    } else {
      kind = 'exterior';
    }

    const cellId = `${id}_cell_${cellCounter++}`;
    for (let ci = 0; ci < comp.length; ci++) {
      faceUseToCell.set(comp[ci], cellId);
    }

    cells.push({
      id: cellId,
      kind,
      domainId: kind === 'interior' ? `domain_${cellCounter}` : kind,
      materialId: kind === 'interior' ? defaultMaterialId : 'void',
      faceUseIds: comp,
      boundingFaceIds: [...compFaceIds],
      signedVolumeMM3,
      centroid,
    });
  }

  // Classify interior voids vs unbounded exterior by exact 3D containment (#3661):
  // A negative-volume shell is an internal 'void' ONLY when a representative point on its boundary
  // lies strictly inside another disjoint 'interior' cell; disconnected multi-body exterior shells
  // remain 'exterior'.
  const interiorCells = cells.filter((c) => c.kind === 'interior');
  const interiorFaceSets = new Map<string, ReadonlySet<string>>(
    interiorCells.map((c) => [c.id, new Set(c.boundingFaceIds)]),
  );
  const finalizedCells: CellularRegion[] = cells.map((c, idx) => {
    if (c.kind !== 'exterior') return c;
    const repFace = c.boundingFaceIds.length > 0 ? faceById.get(c.boundingFaceIds[0]) : undefined;
    const samplePt: Point = repFace ? repFace.centroid : c.centroid;
    for (let j = 0; j < interiorCells.length; j++) {
      const other = interiorCells[j];
      const otherFaces = interiorFaceSets.get(other.id)!;
      let sharesFace = false;
      for (let k = 0; k < c.boundingFaceIds.length; k++) {
        if (otherFaces.has(c.boundingFaceIds[k])) {
          sharesFace = true;
          break;
        }
      }
      if (sharesFace) continue;
      if (rePointInsideCell(samplePt, other, faceById, edgeById, vertexById)) {
        return { ...c, kind: 'void', domainId: `void_${idx}` };
      }
    }
    return c;
  });

  const cellById = indexById(finalizedCells);
  const faceUses: RadialFaceUse[] = [];
  const updatedFaces: RadialFace[] = [];

  for (let fi = 0; fi < faces.length; fi++) {
    const f = faces[fi];
    const fKey = fuIdOf(f.id, 'front');
    const bKey = fuIdOf(f.id, 'back');
    const frontCellId = faceUseToCell.get(fKey) ?? null;
    const backCellId = faceUseToCell.get(bKey) ?? null;
    const frontCell = frontCellId ? cellById.get(frontCellId) : undefined;
    const backCell = backCellId ? cellById.get(backCellId) : undefined;

    faceUses.push({
      id: fKey,
      faceId: f.id,
      side: 'front',
      sampleNormal: f.normalAtCentroid,
      cellId: frontCellId,
    });
    faceUses.push({
      id: bKey,
      faceId: f.id,
      side: 'back',
      sampleNormal: neg(f.normalAtCentroid),
      cellId: backCellId,
    });

    const isInternalShared =
      frontCell?.kind === 'interior' &&
      backCell?.kind === 'interior' &&
      frontCellId !== backCellId;
    const isBaffle =
      frontCell?.kind === 'interior' &&
      backCell?.kind === 'interior' &&
      frontCellId === backCellId;

    updatedFaces.push({
      ...f,
      isInternalShared,
      isBaffle,
    });
  }

  return { faceUses, cells: finalizedCells, updatedFaces };
}
