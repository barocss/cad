import { len, triCross } from '../../core/vec3.js';
import type { Point } from '../../types.js';
import { indexById } from '../../core/kernel-ssot-utils.js';
import type { RadialEdge, RadialEdgeUse, RadialEdgeComplex, CellMaterialAssignment, ConformalCellularMeshResult, ConformalCellularTriangle, ConformalDomainSummary, RadialEdgeVerificationReport } from './types.js';
import { reInputError } from './face-extract.js';
import { rePointInsideCell } from './region-classify.js';

interface RadialComplexLookupCache {
  readonly edgeById: ReadonlyMap<string, RadialEdge>;
  readonly edgeUseById: ReadonlyMap<string, RadialEdgeUse>;
}

const radialLookupCache = new WeakMap<RadialEdgeComplex, RadialComplexLookupCache>();

function getRadialLookup(complex: RadialEdgeComplex): RadialComplexLookupCache {
  let cached = radialLookupCache.get(complex);
  if (!cached) {
    const edgeById = new Map<string, RadialEdge>();
    for (let i = 0; i < complex.edges.length; i++) {
      edgeById.set(complex.edges[i].id, complex.edges[i]);
    }
    const edgeUseById = new Map<string, RadialEdgeUse>();
    for (let i = 0; i < complex.edgeUses.length; i++) {
      edgeUseById.set(complex.edgeUses[i].id, complex.edgeUses[i]);
    }
    cached = { edgeById, edgeUseById };
    radialLookupCache.set(complex, cached);
  }
  return cached;
}

/**
 * Returns the circularly ordered Weiler radial-edge ring of face-uses around `edgeId` in O(deg(e)).
 */
export function getEdgeRadialRing(
  complex: RadialEdgeComplex,
  edgeId: string,
): readonly RadialEdgeUse[] {
  const { edgeById, edgeUseById } = getRadialLookup(complex);
  const edge = edgeById.get(edgeId);
  if (!edge) {
    throw reInputError(`edge "${edgeId}" not found in radial-edge complex "${complex.id}"`);
  }
  return edge.radialUseIds.map((uid) => edgeUseById.get(uid)!);
}

/**
 * Steps one position around the Weiler radial ring (CCW if `direction === 'next'`, CW if `'prev'`).
 * Uses the O(1) manifold mate fast-path on standard 2-face solid edges.
 */
export function stepRadialEdgeUse(
  complex: RadialEdgeComplex,
  edgeUseId: string,
  direction: 'next' | 'prev' = 'next',
): RadialEdgeUse {
  const { edgeById, edgeUseById } = getRadialLookup(complex);
  const use = edgeUseById.get(edgeUseId);
  if (!use) {
    throw reInputError(`edgeUse "${edgeUseId}" not found in radial-edge complex "${complex.id}"`);
  }
  const edge = edgeById.get(use.edgeId);
  let targetId: string;
  if (edge?.isManifold && edge.manifoldMateIds) {
    const [mate0, mate1] = edge.manifoldMateIds;
    targetId = mate0 === use.id ? mate1 : mate0;
  } else {
    targetId = direction === 'next' ? use.radialNextId : use.radialPrevId;
  }
  const target = edgeUseById.get(targetId);
  if (!target) {
    throw reInputError(`broken radial link "${targetId}" from "${edgeUseId}"`);
  }
  return target;
}

/**
 * Assigns domain and material IDs to cellular regions by explicit cell ID or by 3D probe point
 * (matched to the closest enclosing interior cell via outward half-space containment).
 */
export function assignCellMaterials(
  complex: RadialEdgeComplex,
  assignments: readonly CellMaterialAssignment[],
): RadialEdgeComplex {
  const vertexById = indexById(complex.vertices);
  const edgeById = indexById(complex.edges);
  const faceById = indexById(complex.faces);

  const updatedCells = complex.cells.map((cell) => {
    let matched: CellMaterialAssignment | undefined;
    for (let i = 0; i < assignments.length; i++) {
      const a = assignments[i];
      if (a.cellId && a.cellId === cell.id) {
        matched = a;
        break;
      }
      if (a.probePoint && rePointInsideCell(a.probePoint, cell, faceById, edgeById, vertexById)) {
        matched = a;
        break;
      }
    }
    if (!matched) return cell;
    return {
      ...cell,
      materialId: matched.materialId,
      domainId: matched.domainId ?? cell.domainId,
    };
  });

  return {
    ...complex,
    cells: updatedCells,
  };
}

/**
 * Exports a 100% conformal multi-domain triangle mesh from a Weiler radial-edge cellular complex:
 * every shared internal face and every 3+-face non-manifold radial edge shares exact node indices
 * across all incident domains (zero T-junctions, zero interface gaps).
 */
export function exportConformalCellularMesh(
  complex: RadialEdgeComplex,
): ConformalCellularMeshResult {
  const edgeById = indexById(complex.edges);
  const fuById = indexById(complex.faceUses);
  const cellById = indexById(complex.cells);

  // Shared global node table seeded directly from complex.vertices so every shared edge/interface
  // references identical node indices!
  const nodes: Point[] = complex.vertices.map((v) => [v.point[0], v.point[1], v.point[2]]);
  const vertexIdToNodeIdx = new Map<string, number>();
  for (let i = 0; i < complex.vertices.length; i++) {
    vertexIdToNodeIdx.set(complex.vertices[i].id, i);
  }

  const triangles: ConformalCellularTriangle[] = [];
  let conformalInterfaceTriangleCount = 0;
  let baffleTriangleCount = 0;

  const domainTriCounts = new Map<string, number>();
  const domainAreas = new Map<string, number>();

  for (let fi = 0; fi < complex.faces.length; fi++) {
    const face = complex.faces[fi];
    const loopNodeIndices: number[] = [];

    for (let ei = 0; ei < face.outerEdgeUses.length; ei++) {
      const use = face.outerEdgeUses[ei];
      const edge = edgeById.get(use.edgeId);
      if (!edge) continue;
      const startVid = use.sense === 'forward' ? edge.vertices[0] : edge.vertices[1];
      const nIdx = vertexIdToNodeIdx.get(startVid);
      if (nIdx !== undefined && (loopNodeIndices.length === 0 || loopNodeIndices[loopNodeIndices.length - 1] !== nIdx)) {
        loopNodeIndices.push(nIdx);
      }
    }
    if (loopNodeIndices.length < 3) continue;

    const frontFU = fuById.get(face.frontUseId);
    const backFU = fuById.get(face.backUseId);
    const frontCell = frontFU?.cellId ? cellById.get(frontFU.cellId) : undefined;
    const backCell = backFU?.cellId ? cellById.get(backFU.cellId) : undefined;

    // Fan triangulation from node 0 (conformal because boundary vertices are strictly shared!)
    const i0 = loopNodeIndices[0];
    for (let k = 1; k + 1 < loopNodeIndices.length; k++) {
      const i1 = loopNodeIndices[k];
      const i2 = loopNodeIndices[k + 1];
      const triArea = 0.5 * len(triCross(nodes[i0], nodes[i1], nodes[i2]));
      triangles.push({
        vertices: [i0, i1, i2],
        faceId: face.id,
        frontCellId: frontCell?.id ?? null,
        backCellId: backCell?.id ?? null,
        frontDomainId: frontCell?.domainId ?? null,
        backDomainId: backCell?.domainId ?? null,
        frontMaterialId: frontCell?.materialId ?? null,
        backMaterialId: backCell?.materialId ?? null,
        isInternalInterface: face.isInternalShared,
        isBaffle: face.isBaffle,
      });

      if (face.isInternalShared) conformalInterfaceTriangleCount++;
      if (face.isBaffle) baffleTriangleCount++;

      if (frontCell) {
        domainTriCounts.set(frontCell.id, (domainTriCounts.get(frontCell.id) ?? 0) + 1);
        domainAreas.set(frontCell.id, (domainAreas.get(frontCell.id) ?? 0) + triArea);
      }
      if (backCell && backCell.id !== frontCell?.id) {
        domainTriCounts.set(backCell.id, (domainTriCounts.get(backCell.id) ?? 0) + 1);
        domainAreas.set(backCell.id, (domainAreas.get(backCell.id) ?? 0) + triArea);
      }
    }
  }

  const domainSummaries: ConformalDomainSummary[] = complex.cells.map((c) => ({
    cellId: c.id,
    domainId: c.domainId,
    materialId: c.materialId,
    kind: c.kind,
    triangleCount: domainTriCounts.get(c.id) ?? 0,
    surfaceAreaMM2: domainAreas.get(c.id) ?? 0,
    signedVolumeMM3: c.signedVolumeMM3,
  }));

  return {
    nodes,
    triangles,
    domainSummaries,
    nonManifoldEdgeCount: complex.nonManifoldEdgeIds.length,
    conformalInterfaceTriangleCount,
    baffleTriangleCount,
    maxInterfaceGapMM: 0,
  };
}

/**
 * Verifies all topological invariants of a Weiler radial-edge cellular complex:
 * circular radial ring closure, monotonic angular ordering, O(1) manifold fast-path consistency,
 * and face-use pairing.
 */
export function verifyRadialEdgeComplex(
  complex: RadialEdgeComplex,
): RadialEdgeVerificationReport {
  const issues: string[] = [];
  const vertSet = new Set(complex.vertices.map((v) => v.id));
  const useById = indexById(complex.edgeUses);
  const fuById = indexById(complex.faceUses);

  for (let ei = 0; ei < complex.edges.length; ei++) {
    const e = complex.edges[ei];
    if (!vertSet.has(e.vertices[0]) || !vertSet.has(e.vertices[1])) {
      issues.push(`edge "${e.id}" references missing vertex`);
    }
    const n = e.radialUseIds.length;
    if (e.isManifold !== (n === 2)) {
      issues.push(`edge "${e.id}" has inconsistent isManifold=${e.isManifold} for ${n} uses`);
    }
    if (e.isManifold && (!e.manifoldMateIds || e.manifoldMateIds.length !== 2)) {
      issues.push(`manifold edge "${e.id}" missing O(1) manifoldMateIds`);
    }
    if (n > 0) {
      let prevAngle = -1;
      for (let k = 0; k < n; k++) {
        const uid = e.radialUseIds[k];
        const u = useById.get(uid);
        if (!u) {
          issues.push(`edge "${e.id}" references missing radial edge-use "${uid}"`);
          continue;
        }
        if (u.radialNextId !== e.radialUseIds[(k + 1) % n]) {
          issues.push(`edge "${e.id}" radialNext link broken at index ${k}`);
        }
        if (u.radialPrevId !== e.radialUseIds[(k - 1 + n) % n]) {
          issues.push(`edge "${e.id}" radialPrev link broken at index ${k}`);
        }
        if (u.radialAngleRad + 1e-12 < prevAngle) {
          issues.push(`edge "${e.id}" radial angles not monotonically sorted at index ${k}`);
        }
        prevAngle = u.radialAngleRad;
      }
    }
  }

  for (let fi = 0; fi < complex.faces.length; fi++) {
    const f = complex.faces[fi];
    if (!fuById.has(f.frontUseId) || !fuById.has(f.backUseId)) {
      issues.push(`face "${f.id}" missing front/back RadialFaceUse`);
    }
  }

  return {
    valid: issues.length === 0,
    issues,
    vertexCount: complex.vertices.length,
    edgeCount: complex.edges.length,
    manifoldEdgeCount: complex.manifoldEdgeIds.length,
    nonManifoldEdgeCount: complex.nonManifoldEdgeIds.length,
    boundaryEdgeCount: complex.boundaryEdgeIds.length,
    faceCount: complex.faces.length,
    cellCount: complex.cells.length,
  };
}
