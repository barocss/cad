import { dist } from '../../core/vec3.js';
import { curveDomain, evaluateCurve } from '../../core/math.js';
import type { Point } from '../../types.js';
import { growVertexTolerance, type Brep, type BrepCoedge, type BrepEdge, type BrepLoop, type BrepShell, type BrepVertex } from '../brep-core.js';
import { findDisjointRoot, unionDisjointVertices } from '../brep-heal-stitch.js';
import { appendToMapArray } from '../../core/kernel-ssot-utils.js';
import type { MergedVertexRecord } from './types.js';
import { estimateEdgeArcLength, findOuterLoop, isValidClosedSingleEdgeLoop, estimateFaceSliverMetrics } from './inspect.js';

export function collapseZeroLengthEdgesPass(
  brep: Brep,
  zeroEdgeToleranceMM: number,
  mergedVertices: MergedVertexRecord[],
): { readonly brep: Brep; readonly collapsedEdgeIds: readonly string[] } {
  const vertexById = new Map<string, BrepVertex>();
  const parent = new Map<string, string>();
  for (let i = 0; i < brep.vertices.length; i++) {
    const v = brep.vertices[i];
    vertexById.set(v.id, v);
    parent.set(v.id, v.id);
  }

  const collapsedSet = new Set<string>();
  const collapsedEdgeIds: string[] = [];
  for (let i = 0; i < brep.edges.length; i++) {
    const edge = brep.edges[i];
    const lengthMM = estimateEdgeArcLength(edge);
    if (lengthMM <= zeroEdgeToleranceMM) {
      collapsedSet.add(edge.id);
      collapsedEdgeIds.push(edge.id);
      unionDisjointVertices(parent, edge.vertices[0], edge.vertices[1], vertexById, mergedVertices);
    }
  }
  if (collapsedSet.size === 0) return { brep, collapsedEdgeIds };

  const removedCoedges = new Set<string>();
  const keptCoedges: BrepCoedge[] = [];
  for (let i = 0; i < brep.coedges.length; i++) {
    const coedge = brep.coedges[i];
    if (collapsedSet.has(coedge.edge)) {
      removedCoedges.add(coedge.id);
    } else {
      keptCoedges.push(coedge);
    }
  }

  const nextLoops: BrepLoop[] = [];
  for (let i = 0; i < brep.loops.length; i++) {
    const loop = brep.loops[i];
    const coedges = loop.coedges.filter(cid => !removedCoedges.has(cid));
    nextLoops.push({ ...loop, coedges });
  }

  const nextEdges: BrepEdge[] = [];
  for (let i = 0; i < brep.edges.length; i++) {
    const edge = brep.edges[i];
    if (collapsedSet.has(edge.id)) continue;
    const v0 = findDisjointRoot(parent, edge.vertices[0]);
    const v1 = findDisjointRoot(parent, edge.vertices[1]);
    nextEdges.push({ ...edge, vertices: [v0, v1] });
  }

  const usedVertices = new Set<string>();
  for (let i = 0; i < nextEdges.length; i++) {
    usedVertices.add(nextEdges[i].vertices[0]);
    usedVertices.add(nextEdges[i].vertices[1]);
  }
  const nextVertices = brep.vertices.filter(v => usedVertices.has(v.id));

  return {
    brep: {
      ...brep,
      vertices: nextVertices,
      edges: nextEdges,
      coedges: keptCoedges,
      loops: nextLoops,
    },
    collapsedEdgeIds,
  };
}

export function removeMicroSliverFacesPass(
  brep: Brep,
  sliverThresholdMM: number,
  zeroEdgeToleranceMM: number,
): { readonly brep: Brep; readonly removedFaceIds: readonly string[] } {
  const loopById = new Map<string, BrepLoop>();
  for (let i = 0; i < brep.loops.length; i++) loopById.set(brep.loops[i].id, brep.loops[i]);
  const coedgeById = new Map<string, BrepCoedge>();
  for (let i = 0; i < brep.coedges.length; i++) coedgeById.set(brep.coedges[i].id, brep.coedges[i]);
  const edgeById = new Map<string, BrepEdge>();
  for (let i = 0; i < brep.edges.length; i++) edgeById.set(brep.edges[i].id, brep.edges[i]);

  const removedFaceSet = new Set<string>();
  const removedFaceIds: string[] = [];
  for (let i = 0; i < brep.faces.length; i++) {
    const face = brep.faces[i];
    const outerLoop = findOuterLoop(face, loopById);
    const degenerateLoop = !outerLoop
      || outerLoop.coedges.length === 0
      || (outerLoop.coedges.length === 1 && !isValidClosedSingleEdgeLoop(outerLoop, coedgeById, edgeById, zeroEdgeToleranceMM));
    const metrics = estimateFaceSliverMetrics(face, brep, loopById, coedgeById, edgeById);
    if (degenerateLoop || metrics.widthMM < sliverThresholdMM) {
      removedFaceSet.add(face.id);
      removedFaceIds.push(face.id);
    }
  }
  if (removedFaceSet.size === 0) return { brep, removedFaceIds };

  const removedLoopSet = new Set<string>();
  const keptLoops: BrepLoop[] = [];
  for (let i = 0; i < brep.loops.length; i++) {
    const loop = brep.loops[i];
    if (removedFaceSet.has(loop.face)) {
      removedLoopSet.add(loop.id);
    } else {
      keptLoops.push(loop);
    }
  }

  const keptCoedges = brep.coedges.filter(c => !removedLoopSet.has(c.loop));
  const usedEdges = new Set<string>();
  for (let i = 0; i < keptCoedges.length; i++) usedEdges.add(keptCoedges[i].edge);
  const keptEdges = brep.edges.filter(e => usedEdges.has(e.id));

  const usedVertices = new Set<string>();
  for (let i = 0; i < keptEdges.length; i++) {
    usedVertices.add(keptEdges[i].vertices[0]);
    usedVertices.add(keptEdges[i].vertices[1]);
  }
  const keptVertices = brep.vertices.filter(v => usedVertices.has(v.id));
  const keptFaces = brep.faces.filter(f => !removedFaceSet.has(f.id));
  const nextShells: BrepShell[] = brep.shells.map(shell => ({
    ...shell,
    faces: shell.faces.filter(fid => !removedFaceSet.has(fid)),
  }));

  return {
    brep: {
      ...brep,
      shells: nextShells,
      faces: keptFaces,
      loops: keptLoops,
      coedges: keptCoedges,
      edges: keptEdges,
      vertices: keptVertices,
    },
    removedFaceIds,
  };
}

export function mergeCoincidentAndSnapVerticesPass(
  brep: Brep,
  mergeTolMM: number,
  snapTolMM: number,
  mergedVertices: MergedVertexRecord[],
): Brep {
  if (!brep.vertices.length) return brep;

  // Never merge two vertices that are distinct endpoints of the same edge with length > mergeTolMM.
  const sameEdgePairs = new Set<string>();
  const pairKey = (a: string, b: string): string => (a < b ? `${a}\0${b}` : `${b}\0${a}`);
  for (const e of brep.edges) {
    const v0 = e.vertices[0], v1 = e.vertices[1];
    if (v0 === v1) continue;
    const [t0, t1] = curveDomain(e.curve);
    const p0 = evaluateCurve(e.curve, t0);
    const p1 = evaluateCurve(e.curve, t1);
    if (dist(p0, p1) > mergeTolMM) {
      sameEdgePairs.add(pairKey(v0, v1));
    }
  }

  const remap = new Map<string, string>();
  const kept: BrepVertex[] = [];
  let changed = false;

  if (mergeTolMM >= 0) {
    const cell = Math.max(mergeTolMM, 1e-4);
    const grid = new Map<string, number[]>();
    const cellKey = (ix: number, iy: number, iz: number): string => `${ix},${iy},${iz}`;
    for (const v of brep.vertices) {
      const ix = Math.floor(v.point[0] / cell);
      const iy = Math.floor(v.point[1] / cell);
      const iz = Math.floor(v.point[2] / cell);
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            const bucket = grid.get(cellKey(ix + dx, iy + dy, iz + dz));
            if (!bucket) continue;
            for (const ki of bucket) {
              const kv = kept[ki];
              if (sameEdgePairs.has(pairKey(kv.id, v.id))) continue;
              const d = dist(kv.point, v.point);
              if (d <= mergeTolMM && d < bestDist) {
                bestDist = d;
                bestIdx = ki;
              }
            }
          }
        }
      }
      if (bestIdx >= 0) {
        const kv = kept[bestIdx];
        remap.set(v.id, kv.id);
        mergedVertices.push({ keptVertexId: kv.id, mergedVertexId: v.id, distanceMM: bestDist });
        if (bestDist > kv.tolerance) {
          kept[bestIdx] = growVertexTolerance(kv, bestDist, {
            measuredGapMM: bestDist,
            reason: 'healBrep: merged coincident split vertex',
          });
        }
        changed = true;
      } else {
        const ki = kept.length;
        kept.push(v);
        remap.set(v.id, v.id);
        const k = cellKey(ix, iy, iz);
        appendToMapArray(grid, k, ki);
      }
    }
  } else {
    for (const v of brep.vertices) {
      kept.push(v);
      remap.set(v.id, v.id);
    }
  }

  const nextEdges: BrepEdge[] = changed
    ? brep.edges.map(e => {
        const a = remap.get(e.vertices[0]) ?? e.vertices[0];
        const b = remap.get(e.vertices[1]) ?? e.vertices[1];
        return (a === e.vertices[0] && b === e.vertices[1]) ? e : { ...e, vertices: [a, b] as readonly [string, string] };
      })
    : brep.edges.slice();

  // Snap any vertex drifted off its incident edge curve endpoints back to the exact junction centroid.
  const endpointsByVertex = new Map<string, Point[]>();
  for (const e of nextEdges) {
    const [t0, t1] = curveDomain(e.curve);
    const p0 = evaluateCurve(e.curve, t0);
    const p1 = evaluateCurve(e.curve, t1);
    appendToMapArray(endpointsByVertex, e.vertices[0], p0);
    appendToMapArray(endpointsByVertex, e.vertices[1], p1);
  }

  const snappedVertices = kept.map(v => {
    const eps = endpointsByVertex.get(v.id);
    if (!eps || !eps.length) return v;
    let sx = 0, sy = 0, sz = 0;
    for (const p of eps) { sx += p[0]; sy += p[1]; sz += p[2]; }
    const avg: Point = [sx / eps.length, sy / eps.length, sz / eps.length];
    let curMaxGap = 0;
    let avgMaxSpread = 0;
    for (const p of eps) {
      const dg = dist(v.point, p);
      if (dg > curMaxGap) curMaxGap = dg;
      const ds = dist(avg, p);
      if (ds > avgMaxSpread) avgMaxSpread = ds;
    }
    const moveDist = dist(v.point, avg);
    if (curMaxGap > Math.max(v.tolerance, 1e-8) && avgMaxSpread < curMaxGap && moveDist <= snapTolMM) {
      changed = true;
      const moved: BrepVertex = { ...v, point: avg };
      return avgMaxSpread > v.tolerance
        ? growVertexTolerance(moved, avgMaxSpread, {
            measuredGapMM: avgMaxSpread,
            reason: 'healBrep: snapped vertex to incident curve endpoints',
          })
        : moved;
    }
    return v;
  });

  if (!changed) return brep;
  return {
    ...brep,
    vertices: snappedVertices,
    edges: nextEdges,
  };
}
