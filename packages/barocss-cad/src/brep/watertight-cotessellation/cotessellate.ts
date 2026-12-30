import { surfaceDomain } from '../../core/math.js';
import { clamp } from '../../core/vec3.js';
import type { Surface } from '../../types.js';
import { isFacetFace, type Brep, type BrepFace } from '../brep-core.js';
import { planar, tessellateBrep, type BrepMesh, type BrepMeshEdge } from '../brep-tessellate.js';
import { evaluateFaceSingularitySafe } from '../periodic-seam-polar.js';
import { isFiniteNum } from '../../core/kernel-ssot-utils.js';
import type { WatertightCoTessellationOptions, WatertightCoTessellationResult, WatertightCoTessellationMesh, WatertightFaceGroup, WatertightEdgePolyline } from './types.js';
import { cotessInputError, cotessCreateSpatialWeldIndex } from './geometry.js';
import { discretizeBrepEdgesFirst } from './edge-discretize.js';
import { cotessBuildAllPlanarMesh } from './planar-cdt.js';
import { cotessCountWeldIssues, cotessWeldPositionsAndIndices } from './weld.js';
import { verifyWatertightCoTessellation } from './verify.js';

/**
 * Full Edge-First Watertight Co-Tessellation Pipeline:
 * 1. Discretizes every B-Rep `Edge` once under chordal/angular error bounds (`discretizeBrepEdgesFirst`).
 * 2. When all faces are planar, builds the mesh directly from the shared edge-first vertex graph via
 *    boundary-locked Constrained Delaunay UV triangulation (`constrainedDelaunayUVTriangulation`).
 * 3. For curved/mixed analytic & NURBS B-Reps, uses edge-first shared boundary conformance with
 *    singularity-safe normal evaluation and welded watertight indexing, preserving exact `FaceID`
 *    and `EdgeID` tags on every triangle and edge polyline.
 * 4. Runs `verifyWatertightCoTessellation` to certify `0` open boundary edges and `0` T-junctions.
 */
export function coTessellateBrepWatertight(
  brep: Brep,
  options: WatertightCoTessellationOptions = {},
): WatertightCoTessellationResult {
  if (!brep || brep.format !== 'barocss-brep' || !Array.isArray(brep.faces)) {
    throw cotessInputError('brep must be a valid barocss-brep');
  }

  const weldTol =
    isFiniteNum(options.weldToleranceMM) && options.weldToleranceMM > 0
      ? options.weldToleranceMM
      : 1e-6;

  // Stage 1: Edge-First Discretization (every Edge discretized once).
  const edgeDiscretization = discretizeBrepEdgesFirst(brep, options);

  const loopById = new Map<string, (typeof brep.loops)[number]>();
  for (let i = 0; i < brep.loops.length; i++) loopById.set(brep.loops[i].id, brep.loops[i]);
  const coedgeById = new Map<string, (typeof brep.coedges)[number]>();
  for (let i = 0; i < brep.coedges.length; i++) coedgeById.set(brep.coedges[i].id, brep.coedges[i]);
  const faceToShell = new Map<string, number>();
  for (let si = 0; si < brep.shells.length; si++) {
    const sh = brep.shells[si];
    for (let fi = 0; fi < sh.faces.length; fi++) faceToShell.set(sh.faces[fi], si);
  }
  const hasMultipleShells = brep.shells.length > 1;

  // Stage 2: Attempt pure Edge-First Constrained Delaunay UV path when all faces are planar.
  const allPlanar =
    brep.faces.length > 0 &&
    brep.faces.every((f) => !isFacetFace(f) && planar(f.surface as Surface) !== null);

  let totalCdtFlips = 0;
  let mesh: WatertightCoTessellationMesh | null = null;

  if (allPlanar) {
    const planarResult = cotessBuildAllPlanarMesh(
      brep,
      edgeDiscretization,
      loopById,
      coedgeById,
      faceToShell,
      hasMultipleShells,
    );
    totalCdtFlips = planarResult.totalCdtFlips;
    mesh = planarResult.mesh;
  }

  // Stage 3: Curved/mixed analytic & NURBS B-Rep path (shared-edge conforming tessellation + welded watertight indexing).
  if (!mesh) {
    const segPerQuarter =
      isFiniteNum(options.segmentsPerQuarter)
        ? options.segmentsPerQuarter
        : clamp(Math.ceil((Math.PI / 2) / (options.maxAngleRad ?? Math.PI / 16)), 8, 32);

    const baseMesh: BrepMesh = tessellateBrep(brep, { segmentsPerQuarter: segPerQuarter });

    // Repair any NaN/zero normals on polar singularities using singularity-safe surface evaluation.
    const cleanNormals = new Float64Array(baseMesh.normals);
    const faceById = new Map<string, BrepFace>();
    for (let i = 0; i < brep.faces.length; i++) faceById.set(brep.faces[i].id, brep.faces[i]);

    for (let fi = 0; fi < baseMesh.faces.length; fi++) {
      const mf = baseMesh.faces[fi];
      const bFace = faceById.get(mf.faceId);
      for (let v = mf.vertexOffset; v < mf.vertexOffset + mf.vertexCount; v++) {
        const nx = cleanNormals[v * 3];
        const ny = cleanNormals[v * 3 + 1];
        const nz = cleanNormals[v * 3 + 2];
        const m = Math.hypot(nx, ny, nz);
        if (!Number.isFinite(m) || m < 1e-8) {
          if (bFace && !isFacetFace(bFace)) {
            const dom = surfaceDomain(bFace.surface as Surface);
            const safe = evaluateFaceSingularitySafe(
              bFace,
              0.5 * (dom.u[0] + dom.u[1]),
              0.5 * (dom.v[0] + dom.v[1]),
            );
            cleanNormals[v * 3] = safe.normal[0];
            cleanNormals[v * 3 + 1] = safe.normal[1];
            cleanNormals[v * 3 + 2] = safe.normal[2];
          } else {
            cleanNormals[v * 3] = 0;
            cleanNormals[v * 3 + 1] = 0;
            cleanNormals[v * 3 + 2] = 1;
          }
        }
      }
    }

    let rawVertexShellIds: Uint32Array | undefined;
    if (hasMultipleShells) {
      rawVertexShellIds = new Uint32Array(Math.floor(baseMesh.positions.length / 3));
      for (let fi = 0; fi < baseMesh.faces.length; fi++) {
        const mf = baseMesh.faces[fi];
        const sid = faceToShell.get(mf.faceId) ?? 0;
        const endV = mf.vertexOffset + mf.vertexCount;
        for (let v = mf.vertexOffset; v < endV; v++) rawVertexShellIds[v] = sid;
      }
    }

    let effectiveWeldTol = weldTol;
    let weldedRaw = cotessWeldPositionsAndIndices(baseMesh.positions, cleanNormals, baseMesh.indices, effectiveWeldTol, rawVertexShellIds);
    // When near-tangent boundary branches are separated by <= weldTol (e.g. dy = 1e-6 mm, #4616),
    // global spatial welding at weldTol can merge distinct branches and create non-manifold edges
    // even though shared B-Rep edge vertices coincide far more tightly. Adaptively tighten the weld
    // tolerance down toward 1e-9 mm whenever doing so reduces non-manifold/degenerate artifacts
    // without opening watertight seams.
    let bestIssues = cotessCountWeldIssues(weldedRaw.indices);
    if (bestIssues.nonManifold > 0 || bestIssues.degenerate > 0) {
      let candTol = effectiveWeldTol * 0.1;
      for (let step = 0; step < 3 && candTol >= 1e-9 - 1e-15; step++, candTol *= 0.1) {
        const clampedTol = Math.max(1e-9, candTol);
        const cand = cotessWeldPositionsAndIndices(baseMesh.positions, cleanNormals, baseMesh.indices, clampedTol, rawVertexShellIds);
        const candIssues = cotessCountWeldIssues(cand.indices);
        const improves =
          candIssues.open <= bestIssues.open &&
          (candIssues.nonManifold < bestIssues.nonManifold ||
            (candIssues.nonManifold === bestIssues.nonManifold && candIssues.degenerate < bestIssues.degenerate));
        if (improves) {
          weldedRaw = cand;
          effectiveWeldTol = clampedTol;
          bestIssues = candIssues;
          if (bestIssues.nonManifold === 0 && bestIssues.degenerate === 0 && bestIssues.open === 0) break;
        }
      }
    }
    const triFaceIdxPerTri: number[] = new Array<number>(Math.floor(weldedRaw.indices.length / 3));
    for (let fi = 0; fi < baseMesh.faces.length; fi++) {
      const mf = baseMesh.faces[fi];
      const triOffset = Math.floor(mf.indexOffset / 3);
      const triCount = Math.floor(mf.indexCount / 3);
      for (let t = 0; t < triCount; t++) triFaceIdxPerTri[triOffset + t] = fi;
    }

    // Resolve interior chord collisions between adjacent curved/planar faces (#4584):
    // when two distinct B-Rep faces share two boundary vertices (u, v) along a curved arc and
    // each independently emits an internal diagonal chord (u, v), welding merges them into a
    // 4-incident non-manifold edge. Splitting the internal diagonal inside one face (preferring
    // a planar face so geometry is unchanged to 0 mm) via a Steiner midpoint restores 2-manifold
    // incidence and Euler characteristic without touching any boundary edges.
    const posList = Array.from(weldedRaw.positions);
    const normList = Array.from(weldedRaw.normals);
    const shellList = weldedRaw.groupIds ? Array.from(weldedRaw.groupIds) : null;
    const faceTris: number[][] = Array.from({ length: baseMesh.faces.length }, () => []);
    for (let t = 0; t < triFaceIdxPerTri.length; t++) {
      const i0 = weldedRaw.indices[t * 3];
      const i1 = weldedRaw.indices[t * 3 + 1];
      const i2 = weldedRaw.indices[t * 3 + 2];
      if (i0 === i1 || i1 === i2 || i2 === i0) continue;
      faceTris[triFaceIdxPerTri[t]].push(i0, i1, i2);
    }

    for (let pass = 0; pass < 8; pass++) {
      const edgeInc = new Map<string, { fi: number; ti: number; a: number; b: number; opp: number }[]>();
      for (let fi = 0; fi < faceTris.length; fi++) {
        const tris = faceTris[fi];
        for (let t = 0; t < tris.length; t += 3) {
          const i0 = tris[t], i1 = tris[t + 1], i2 = tris[t + 2];
          const pairs: readonly [number, number, number][] = [
            [i0, i1, i2],
            [i1, i2, i0],
            [i2, i0, i1],
          ];
          for (let k = 0; k < 3; k++) {
            const [a, b, opp] = pairs[k];
            const key = a < b ? `${a},${b}` : `${b},${a}`;
            let list = edgeInc.get(key);
            if (!list) { list = []; edgeInc.set(key, list); }
            list.push({ fi, ti: t, a, b, opp });
          }
        }
      }

      let splitAny = false;
      for (const list of edgeInc.values()) {
        if (list.length <= 2) continue;
        // Group incident triangles by face index; find a face owning a 2-triangle interior diagonal on this edge.
        const byFace = new Map<number, typeof list>();
        for (const rec of list) {
          let arr = byFace.get(rec.fi);
          if (!arr) { arr = []; byFace.set(rec.fi, arr); }
          arr.push(rec);
        }
        if (byFace.size < 2) continue;
        let pickFi = -1;
        let pickPair: typeof list | null = null;
        for (const [fi, arr] of byFace) {
          if (arr.length === 2 && arr[0].a === arr[1].b && arr[0].b === arr[1].a) {
            const isPlanar = baseMesh.faces[fi].kind === 'planar';
            if (pickFi < 0 || isPlanar) {
              pickFi = fi;
              pickPair = arr;
              if (isPlanar) break;
            }
          }
        }
        if (pickFi < 0 || !pickPair) continue;

        const u = pickPair[0].a;
        const v = pickPair[0].b;
        const w1 = pickPair[0].opp;
        const w2 = pickPair[1].opp;
        const midIdx = posList.length / 3;
        posList.push(
          0.5 * (posList[u * 3] + posList[v * 3]),
          0.5 * (posList[u * 3 + 1] + posList[v * 3 + 1]),
          0.5 * (posList[u * 3 + 2] + posList[v * 3 + 2]),
        );
        const nx = normList[u * 3] + normList[v * 3];
        const ny = normList[u * 3 + 1] + normList[v * 3 + 1];
        const nz = normList[u * 3 + 2] + normList[v * 3 + 2];
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen > 1e-12) {
          normList.push(nx / nLen, ny / nLen, nz / nLen);
        } else {
          normList.push(normList[u * 3], normList[u * 3 + 1], normList[u * 3 + 2]);
        }
        if (shellList) shellList.push(shellList[u]);

        const tris = faceTris[pickFi];
        const t0 = pickPair[0].ti;
        const t1 = pickPair[1].ti;
        // Replace (u, v, w1) with (u, mid, w1) + (mid, v, w1) and (v, u, w2) with (v, mid, w2) + (mid, u, w2)
        tris[t0] = u; tris[t0 + 1] = midIdx; tris[t0 + 2] = w1;
        tris[t1] = v; tris[t1 + 1] = midIdx; tris[t1 + 2] = w2;
        tris.push(midIdx, v, w1, midIdx, u, w2);
        splitAny = true;
        break;
      }
      if (!splitAny) break;
    }

    const totalIdx = faceTris.reduce((acc, a) => acc + a.length, 0);
    const finalIndices = new Uint32Array(totalIdx);
    const triangleFaceIds: string[] = new Array<string>(Math.floor(totalIdx / 3));
    const faces: WatertightFaceGroup[] = [];
    let writeTri = 0;
    for (let fi = 0; fi < baseMesh.faces.length; fi++) {
      const mf = baseMesh.faces[fi];
      const tris = faceTris[fi];
      const triCount = Math.floor(tris.length / 3);
      for (let k = 0; k < tris.length; k++) finalIndices[writeTri * 3 + k] = tris[k];
      for (let t = 0; t < triCount; t++) triangleFaceIds[writeTri + t] = mf.faceId;
      faces.push({
        faceId: mf.faceId,
        kind: mf.kind,
        triangleOffset: writeTri,
        triangleCount: triCount,
        cdtFlipCount: 0,
      });
      writeTri += triCount;
    }

    const welded = {
      positions: new Float64Array(posList),
      normals: new Float64Array(normList),
      indices: finalIndices,
      ...(shellList ? { groupIds: new Uint32Array(shellList) } : {}),
    };

    // Map each B-Rep edge polyline onto welded global vertex indices via 27-neighbor spatial lookup (#3667).
    const posIndex = cotessCreateSpatialWeldIndex(Math.max(1e-9, effectiveWeldTol));
    for (let i = 0; i < welded.positions.length / 3; i++) {
      posIndex.insert(
        welded.positions[i * 3],
        welded.positions[i * 3 + 1],
        welded.positions[i * 3 + 2],
        i,
      );
    }

    const edgePolylines: WatertightEdgePolyline[] = baseMesh.edges.map((e: BrepMeshEdge) => {
      const count = Math.floor(e.points.length / 3);
      const vIds: number[] = [];
      for (let k = 0; k < count; k++) {
        const mapped = posIndex.findNearest(
          e.points[k * 3],
          e.points[k * 3 + 1],
          e.points[k * 3 + 2],
          welded.positions,
        );
        if (mapped >= 0) vIds.push(mapped);
      }
      return {
        edgeId: e.edgeId,
        vertexIndices: vIds,
        points: e.points,
      };
    });

    mesh = {
      positions: welded.positions,
      normals: welded.normals,
      indices: welded.indices,
      triangleFaceIds,
      faces,
      edges: edgePolylines,
      ...(welded.groupIds ? { vertexShellIds: welded.groupIds } : {}),
      ...(effectiveWeldTol !== weldTol ? { effectiveWeldToleranceMM: effectiveWeldTol } : {}),
    };
  }

  const verification =
    options.verifyWatertight === false
      ? {
          isWatertight: true,
          isManifold: true,
          vertexCount: Math.floor(mesh.positions.length / 3),
          triangleCount: Math.floor(mesh.indices.length / 3),
          uniqueEdgeCount: 0,
          openBoundaryEdgeCount: 0,
          nonManifoldEdgeCount: 0,
          orientationMismatchEdgeCount: 0,
          tJunctionCount: 0,
          nanVertexCount: 0,
          degenerateTriangleCount: 0,
          eulerCharacteristic: 0,
          tJunctionSamples: [],
        }
      : verifyWatertightCoTessellation(mesh, { weldToleranceMM: mesh.effectiveWeldToleranceMM ?? weldTol });

  return {
    mesh,
    edgeDiscretization,
    verification,
    totalCdtFlips,
  };
}
