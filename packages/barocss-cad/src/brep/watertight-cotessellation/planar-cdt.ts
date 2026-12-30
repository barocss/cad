import { cross, dot, sub, triCross, scale } from '../../core/vec3.js';
import type { Point, Surface, XY } from '../../types.js';
import { isFacetFace, type Brep, type BrepFace } from '../brep-core.js';
import { planar } from '../brep-tessellate.js';
import type {
  EdgeFirstDiscretizationResult,
  WatertightCoTessellationMesh,
  WatertightEdgePolyline,
  WatertightFaceGroup,
} from './types.js';
import { constrainedDelaunayUVTriangulation } from './delaunay-uv.js';

export function cotessTryPlanarFaceCDT(
  brep: Brep,
  face: BrepFace,
  edgeDiscretization: EdgeFirstDiscretizationResult,
  loopById: ReadonlyMap<string, (typeof brep.loops)[number]>,
  coedgeById: ReadonlyMap<string, (typeof brep.coedges)[number]>,
): {
  readonly globalVertexIds: number[];
  readonly points: Point[];
  readonly normals: Point[];
  readonly triangles: [number, number, number][];
  readonly flipCount: number;
} | null {
  if (isFacetFace(face)) return null;
  const plane = planar(face.surface as Surface);
  if (!plane) return null;

  const sign = face.sense === 'forward' ? 1 : -1;
  const normal: Point = scale(plane.normal, sign);
  const e1 = plane.e1;
  const e2 = cross(normal, e1);

  const outerLoopId = face.loops.find((lid) => loopById.get(lid)?.kind === 'outer');
  if (!outerLoopId) return null;
  const innerLoopIds = face.loops.filter((lid) => lid !== outerLoopId);

  const loopGlobalIds: number[][] = [];
  const loopUVs: XY[][] = [];
  const allLoopIds = [outerLoopId, ...innerLoopIds];

  for (let li = 0; li < allLoopIds.length; li++) {
    const loop = loopById.get(allLoopIds[li]);
    if (!loop) return null;
    const gIds: number[] = [];
    const uvs: XY[] = [];

    for (let ci = 0; ci < loop.coedges.length; ci++) {
      const co = coedgeById.get(loop.coedges[ci]);
      if (!co) return null;
      const edgeRec = edgeDiscretization.edgeById.get(co.edge);
      if (!edgeRec) return null;

      const seq =
        co.sense === 'forward'
          ? edgeRec.globalVertexIds
          : [...edgeRec.globalVertexIds].reverse();

      // Exclude the last vertex of each coedge (it is the first vertex of the next coedge in the loop).
      for (let k = 0; k < seq.length - 1; k++) {
        const gid = seq[k];
        if (gIds.length > 0 && gIds[gIds.length - 1] === gid) continue;
        gIds.push(gid);
        const pt = edgeDiscretization.vertices[gid];
        const rel = sub(pt, plane.origin);
        uvs.push([dot(rel, e1), dot(rel, e2)]);
      }
    }

    if (gIds.length > 1 && gIds[0] === gIds[gIds.length - 1]) {
      gIds.pop();
      uvs.pop();
    }
    if (gIds.length < 3) return null;
    loopGlobalIds.push(gIds);
    loopUVs.push(uvs);
  }

  try {
    const cdt = constrainedDelaunayUVTriangulation(loopUVs[0], loopUVs.slice(1));
    if (!cdt.boundaryPreserved || cdt.triangles.length === 0) return null;

    const flatGlobal = loopGlobalIds.flat();
    const pts: Point[] = [];
    const nrms: Point[] = [];
    for (let i = 0; i < flatGlobal.length; i++) {
      pts.push(edgeDiscretization.vertices[flatGlobal[i]]);
      nrms.push(normal);
    }

    // Ensure triangles are wound CCW about the face outward normal.
    const tris: [number, number, number][] = cdt.triangles.map(([a, b, c]) => {
      const pa = pts[a];
      const pb = pts[b];
      const pc = pts[c];
      const triN = triCross(pa, pb, pc);
      return dot(triN, normal) >= 0 ? [a, b, c] : [a, c, b];
    });

    return {
      globalVertexIds: flatGlobal,
      points: pts,
      normals: nrms,
      triangles: tris,
      flipCount: cdt.flipCount,
    };
  } catch {
    return null;
  }
}

export function cotessBuildAllPlanarMesh(
  brep: Brep,
  edgeDiscretization: EdgeFirstDiscretizationResult,
  loopById: ReadonlyMap<string, (typeof brep.loops)[number]>,
  coedgeById: ReadonlyMap<string, (typeof brep.coedges)[number]>,
  faceToShell: ReadonlyMap<string, number>,
  hasMultipleShells: boolean,
): { readonly mesh: WatertightCoTessellationMesh | null; readonly totalCdtFlips: number } {
  const rawPositions: number[] = [];
  const rawNormals: number[] = [];
  const rawIndices: number[] = [];
  const triangleFaceIds: string[] = [];
  const faces: WatertightFaceGroup[] = [];
  let totalCdtFlips = 0;

  // Emit shared global vertices first so edge vertex indices map directly 1-to-1.
  for (let i = 0; i < edgeDiscretization.vertices.length; i++) {
    const p = edgeDiscretization.vertices[i];
    rawPositions.push(p[0], p[1], p[2]);
    rawNormals.push(0, 0, 0);
  }

  for (let fi = 0; fi < brep.faces.length; fi++) {
    const face = brep.faces[fi];
    const cdtFace = cotessTryPlanarFaceCDT(brep, face, edgeDiscretization, loopById, coedgeById);
    if (!cdtFace) {
      return { mesh: null, totalCdtFlips };
    }

    const triOffset = rawIndices.length / 3;
    for (let t = 0; t < cdtFace.triangles.length; t++) {
      const [la, lb, lc] = cdtFace.triangles[t];
      const ga = cdtFace.globalVertexIds[la];
      const gb = cdtFace.globalVertexIds[lb];
      const gc = cdtFace.globalVertexIds[lc];
      rawIndices.push(ga, gb, gc);
      triangleFaceIds.push(face.id);
      const n = cdtFace.normals[la];
      rawNormals[ga * 3] += n[0];
      rawNormals[ga * 3 + 1] += n[1];
      rawNormals[ga * 3 + 2] += n[2];
      rawNormals[gb * 3] += n[0];
      rawNormals[gb * 3 + 1] += n[1];
      rawNormals[gb * 3 + 2] += n[2];
      rawNormals[gc * 3] += n[0];
      rawNormals[gc * 3 + 1] += n[1];
      rawNormals[gc * 3 + 2] += n[2];
    }

    totalCdtFlips += cdtFace.flipCount;
    faces.push({
      faceId: face.id,
      kind: 'cdt-planar',
      triangleOffset: triOffset,
      triangleCount: cdtFace.triangles.length,
      cdtFlipCount: cdtFace.flipCount,
    });
  }

  for (let i = 0; i < rawNormals.length; i += 3) {
    const m = Math.hypot(rawNormals[i], rawNormals[i + 1], rawNormals[i + 2]);
    if (m > 1e-14) {
      rawNormals[i] /= m;
      rawNormals[i + 1] /= m;
      rawNormals[i + 2] /= m;
    } else {
      rawNormals[i] = 0;
      rawNormals[i + 1] = 0;
      rawNormals[i + 2] = 1;
    }
  }

  const edgePolylines: WatertightEdgePolyline[] = edgeDiscretization.edges.map((e) => {
    const flat = new Float64Array(e.points.length * 3);
    for (let k = 0; k < e.points.length; k++) {
      flat[k * 3] = e.points[k][0];
      flat[k * 3 + 1] = e.points[k][1];
      flat[k * 3 + 2] = e.points[k][2];
    }
    return {
      edgeId: e.edgeId,
      vertexIndices: e.globalVertexIds,
      points: flat,
    };
  });

  const stage2ShellIds = hasMultipleShells ? new Uint32Array(rawPositions.length / 3) : undefined;
  if (stage2ShellIds) {
    for (let fi = 0; fi < faces.length; fi++) {
      const fg = faces[fi];
      const sid = faceToShell.get(fg.faceId) ?? 0;
      const endTri = fg.triangleOffset + fg.triangleCount;
      for (let t = fg.triangleOffset; t < endTri; t++) {
        stage2ShellIds[rawIndices[t * 3]] = sid;
        stage2ShellIds[rawIndices[t * 3 + 1]] = sid;
        stage2ShellIds[rawIndices[t * 3 + 2]] = sid;
      }
    }
  }

  return {
    mesh: {
      positions: new Float64Array(rawPositions),
      normals: new Float64Array(rawNormals),
      indices: new Uint32Array(rawIndices),
      triangleFaceIds,
      faces,
      edges: edgePolylines,
      ...(stage2ShellIds ? { vertexShellIds: stage2ShellIds } : {}),
    },
    totalCdtFlips,
  };
}
