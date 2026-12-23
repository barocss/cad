import { add, cross, dist, dot, len, scale, sub, unit } from '../core/vec3.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../core/math.js';
import type { Point, Surface } from '../types.js';
import {
  analyticCone,
  analyticCylinder,
  analyticPlane,
  analyticSphere,
  analyticTorus,
  type AnalyticSurfaceDescriptor,
  type AnalyticSurfaceKind,
} from './analytic-descriptor.js';
import {
  BrepError,
  checkBrep,
  growEdgeTolerance,
  growVertexTolerance,
  type Brep,
  type BrepBody,
  type BrepCheckReport,
  type BrepCoedge,
  type BrepEdge,
  type BrepFace,
  type BrepLoop,
  type BrepShell,
  type BrepVertex,
} from './brep-core.js';
import {
  sampleNurbsSurface,
  tryFitPlane,
  tryFitSphere,
  tryFitCylinder,
  tryFitCone,
  tryFitTorus,
} from './brep-heal-fit.js';
import { tessellateBrepWithParameters } from './brep-tessellate.js';
import type { HealBrepOptions, MergedVertexRecord, StitchedEdgePair } from './brep-heal.js';

function computeShellSignedVolume(brep: Brep, faceIds: readonly string[]): number {
  if (faceIds.length === 0) return 0;
  const { mesh } = tessellateBrepWithParameters(brep, { segmentsPerQuarter: 8 }, new Set(faceIds));
  const P = mesh.positions;
  const ix = mesh.indices;
  if (ix.length < 3 || P.length < 3) return 0;
  const rx = P[0];
  const ry = P[1];
  const rz = P[2];
  let signedVol6 = 0;
  for (let t = 0; t + 2 < ix.length; t += 3) {
    const i0 = ix[t] * 3;
    const i1 = ix[t + 1] * 3;
    const i2 = ix[t + 2] * 3;
    const x0 = P[i0] - rx;
    const y0 = P[i0 + 1] - ry;
    const z0 = P[i0 + 2] - rz;
    const x1 = P[i1] - rx;
    const y1 = P[i1 + 1] - ry;
    const z1 = P[i1 + 2] - rz;
    const x2 = P[i2] - rx;
    const y2 = P[i2 + 1] - ry;
    const z2 = P[i2 + 2] - rz;
    signedVol6 +=
      x0 * (y1 * z2 - z1 * y2)
      + y0 * (z1 * x2 - x1 * z2)
      + z0 * (x1 * y2 - y1 * x2);
  }
  return signedVol6 / 6;
}

export function findDisjointRoot(parent: Map<string, string>, id: string): string {
  let curr = id;
  while (parent.has(curr) && parent.get(curr) !== curr) {
    curr = parent.get(curr)!;
  }
  let walk = id;
  while (parent.has(walk) && parent.get(walk) !== curr) {
    const next = parent.get(walk)!;
    parent.set(walk, curr);
    walk = next;
  }
  return curr;
}

export function unionDisjointVertices(
  parent: Map<string, string>,
  keepId: string,
  mergeId: string,
  vertexById: ReadonlyMap<string, BrepVertex>,
  mergedVertices: MergedVertexRecord[],
): void {
  const rootKeep = findDisjointRoot(parent, keepId);
  const rootMerge = findDisjointRoot(parent, mergeId);
  if (rootKeep === rootMerge) return;
  parent.set(rootMerge, rootKeep);
  const vKeep = vertexById.get(rootKeep);
  const vMerge = vertexById.get(rootMerge);
  const distanceMM = vKeep && vMerge ? dist(vKeep.point, vMerge.point) : 0;
  mergedVertices.push({ keptVertexId: rootKeep, mergedVertexId: rootMerge, distanceMM });
}

export function measureEdgePairGap(
  edgeA: BrepEdge,
  edgeB: BrepEdge,
  vertexById: ReadonlyMap<string, BrepVertex>,
  maxGapMM?: number,
): { readonly gapMM: number; readonly reversed: boolean } | null {
  const va0 = vertexById.get(edgeA.vertices[0]);
  const va1 = vertexById.get(edgeA.vertices[1]);
  const vb0 = vertexById.get(edgeB.vertices[0]);
  const vb1 = vertexById.get(edgeB.vertices[1]);
  if (!va0 || !va1 || !vb0 || !vb1) return null;

  // Fast-reject by endpoint distances BEFORE evaluating NURBS midpoints (#3662).
  const fwdVertGap = Math.max(dist(va0.point, vb0.point), dist(va1.point, vb1.point));
  const revVertGap = Math.max(dist(va0.point, vb1.point), dist(va1.point, vb0.point));
  if (maxGapMM !== undefined && Math.min(fwdVertGap, revVertGap) > maxGapMM) {
    return null;
  }

  const [ta0, ta1] = curveDomain(edgeA.curve);
  const [tb0, tb1] = curveDomain(edgeB.curve);
  const aMid = evaluateCurve(edgeA.curve, 0.5 * (ta0 + ta1));
  const bMid = evaluateCurve(edgeB.curve, 0.5 * (tb0 + tb1));
  const midGap = dist(aMid, bMid);

  const forwardGap = Math.max(fwdVertGap, midGap);
  const reversedGap = Math.max(revVertGap, midGap);
  if (forwardGap <= reversedGap) {
    return { gapMM: forwardGap, reversed: false };
  }
  return { gapMM: reversedGap, reversed: true };
}


export function stitchOpenBoundaryGapsPass(
  brep: Brep,
  stitchToleranceMM: number,
  mergedVertices: MergedVertexRecord[],
): { readonly brep: Brep; readonly stitchedEdgePairs: readonly StitchedEdgePair[] } {
  const loopToFace = new Map<string, string>();
  for (let i = 0; i < brep.loops.length; i++) loopToFace.set(brep.loops[i].id, brep.loops[i].face);

  const edgeCoedges = new Map<string, BrepCoedge[]>();
  for (let i = 0; i < brep.coedges.length; i++) {
    const coedge = brep.coedges[i];
    let list = edgeCoedges.get(coedge.edge);
    if (!list) {
      list = [];
      edgeCoedges.set(coedge.edge, list);
    }
    list.push(coedge);
  }

  const openEdges: BrepEdge[] = [];
  for (let i = 0; i < brep.edges.length; i++) {
    const edge = brep.edges[i];
    if ((edgeCoedges.get(edge.id)?.length ?? 0) === 1) {
      openEdges.push(edge);
    }
  }
  if (openEdges.length < 2) {
    return { brep, stitchedEdgePairs: [] };
  }

  const vertexById = new Map<string, BrepVertex>();
  const vertexParent = new Map<string, string>();
  for (let i = 0; i < brep.vertices.length; i++) {
    vertexById.set(brep.vertices[i].id, brep.vertices[i]);
    vertexParent.set(brep.vertices[i].id, brep.vertices[i].id);
  }

  const edgeById = new Map<string, BrepEdge>();
  for (let i = 0; i < brep.edges.length; i++) edgeById.set(brep.edges[i].id, brep.edges[i]);

  const flipSenseVal = (s: 'forward' | 'reversed'): 'forward' | 'reversed' =>
    (s === 'forward' ? 'reversed' : 'forward');

  const invertAnalytic = (desc: AnalyticSurfaceDescriptor | undefined): AnalyticSurfaceDescriptor | undefined => {
    if (!desc) return undefined;
    if (desc.kind === 'plane') {
      return analyticPlane(desc.origin, scale(desc.normal, -1), desc.xAxis, desc.yAxis ? scale(desc.yAxis, -1) : undefined);
    }
    if (desc.kind === 'cylinder') return analyticCylinder(desc.origin, desc.axis, desc.radius, desc.outward === 1 ? -1 : 1);
    if (desc.kind === 'cone') return analyticCone(desc.origin, desc.axis, desc.radius, desc.halfAngle, desc.outward === 1 ? -1 : 1);
    if (desc.kind === 'sphere') return analyticSphere(desc.center, desc.radius, desc.outward === 1 ? -1 : 1);
    if (desc.kind === 'torus') return analyticTorus(desc.center, desc.axis, desc.majorRadius, desc.minorRadius, desc.outward === 1 ? -1 : 1);
    return desc;
  };

  // Track face-to-face adjacency across internal and stitched edges so opposing-orientation stitches
  // can coherently flip an independent face component (or safely skip non-orientable conflicts) (#3662).
  const faceAdj = new Map<string, Set<string>>();
  const addFaceLink = (fa: string, fb: string) => {
    if (fa === fb) return;
    let sa = faceAdj.get(fa);
    if (!sa) { sa = new Set(); faceAdj.set(fa, sa); }
    sa.add(fb);
    let sb = faceAdj.get(fb);
    if (!sb) { sb = new Set(); faceAdj.set(fb, sb); }
    sb.add(fa);
  };
  for (const list of edgeCoedges.values()) {
    if (list.length >= 2) {
      const f0 = loopToFace.get(list[0].loop);
      for (let k = 1; k < list.length; k++) {
        const fk = loopToFace.get(list[k].loop);
        if (f0 && fk) addFaceLink(f0, fk);
      }
    }
  }
  const collectFaceComponent = (startFace: string): Set<string> => {
    const visited = new Set<string>([startFace]);
    const queue = [startFace];
    for (let qi = 0; qi < queue.length; qi++) {
      const nbs = faceAdj.get(queue[qi]);
      if (!nbs) continue;
      for (const nb of nbs) {
        if (!visited.has(nb)) {
          visited.add(nb);
          queue.push(nb);
        }
      }
    }
    return visited;
  };

  // Spatial-hash open edge endpoints so candidate lookup is O(E_open) instead of O(E_open^2) (#3662).
  const cellSize = Math.max(stitchToleranceMM * 1.05, 1e-4);
  const cellKey = (ix: number, iy: number, iz: number) => `${ix},${iy},${iz}`;
  const endpointBuckets = new Map<string, number[]>();
  const addToBucket = (pt: Point, edgeIdx: number) => {
    const k = cellKey(Math.floor(pt[0] / cellSize), Math.floor(pt[1] / cellSize), Math.floor(pt[2] / cellSize));
    let bucket = endpointBuckets.get(k);
    if (!bucket) { bucket = []; endpointBuckets.set(k, bucket); }
    bucket.push(edgeIdx);
  };
  for (let i = 0; i < openEdges.length; i++) {
    const v0 = vertexById.get(openEdges[i].vertices[0]);
    const v1 = vertexById.get(openEdges[i].vertices[1]);
    if (v0) addToBucket(v0.point, i);
    if (v1 && v1 !== v0) addToBucket(v1.point, i);
  }

  const stitchedEdgeIds = new Set<string>();
  const stitchedFaceIds = new Set<string>();
  const stitchedTwins = new Map<string, string>();
  const flippedFaces = new Set<string>();
  const mergedEdgeRedirect = new Map<string, { readonly keptEdgeId: string; readonly reverseEdgeCurve: boolean }>();
  const updatedEdgeMap = new Map<string, BrepEdge>();
  const updatedVertexGap = new Map<string, number>();
  const stitchedEdgePairs: StitchedEdgePair[] = [];

  for (let i = 0; i < openEdges.length; i++) {
    const edgeA = openEdges[i];
    if (stitchedEdgeIds.has(edgeA.id)) continue;
    const coedgeA = edgeCoedges.get(edgeA.id)?.[0];
    if (!coedgeA) continue;
    const faceA = loopToFace.get(coedgeA.loop);
    const va0 = vertexById.get(edgeA.vertices[0]);
    if (!va0) continue;

    // Query 3x3x3 neighborhood of va0's spatial cell to find all edges within stitchToleranceMM.
    const gx = Math.floor(va0.point[0] / cellSize);
    const gy = Math.floor(va0.point[1] / cellSize);
    const gz = Math.floor(va0.point[2] / cellSize);
    const candIndices: number[] = [];
    const seenCand = new Set<number>();
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = endpointBuckets.get(cellKey(gx + dx, gy + dy, gz + dz));
          if (!list) continue;
          for (let li = 0; li < list.length; li++) {
            const j = list[li];
            if (j <= i || seenCand.has(j)) continue;
            seenCand.add(j);
            candIndices.push(j);
          }
        }
      }
    }
    candIndices.sort((a, b) => a - b);

    let bestIndex = -1;
    let bestGap = stitchToleranceMM + 1;
    let bestReversed = false;

    for (let ci = 0; ci < candIndices.length; ci++) {
      const j = candIndices[ci];
      const edgeB = openEdges[j];
      if (stitchedEdgeIds.has(edgeB.id)) continue;
      const coedgeB = edgeCoedges.get(edgeB.id)?.[0];
      if (!coedgeB) continue;
      const faceB = loopToFace.get(coedgeB.loop);
      if (faceA && faceB && faceA === faceB) continue;

      const measured = measureEdgePairGap(edgeA, edgeB, vertexById, stitchToleranceMM);
      if (measured && measured.gapMM <= stitchToleranceMM && measured.gapMM < bestGap) {
        bestGap = measured.gapMM;
        bestIndex = j;
        bestReversed = measured.reversed;
      }
    }

    if (bestIndex < 0) continue;
    const edgeB = openEdges[bestIndex];
    const coedgeB = edgeCoedges.get(edgeB.id)![0];
    const faceB = loopToFace.get(coedgeB.loop);

    // Check manifold orientation consistency while preserving faceB's loop connectivity (#3662):
    // Redirecting edgeB -> edgeA preserves loop vertex connectivity iff coedgeB's sense is flipped
    // precisely when bestReversed is true. If that preserved sense matches coedgeA's sense, faceA & faceB
    // have opposing orientations: flip faceB's independent component or skip non-orientable conflicts.
    const effSenseA = faceA && flippedFaces.has(faceA) ? flipSenseVal(coedgeA.sense) : coedgeA.sense;
    const effSenseB = faceB && flippedFaces.has(faceB) ? flipSenseVal(coedgeB.sense) : coedgeB.sense;
    const preservedSenseForB = bestReversed ? flipSenseVal(effSenseB) : effSenseB;
    const desiredManifoldSense = flipSenseVal(effSenseA);
    if (preservedSenseForB !== desiredManifoldSense) {
      if (!faceA || !faceB) continue;
      const compB = collectFaceComponent(faceB);
      if (compB.has(faceA)) {
        // Non-orientable conflict within an already-connected component: skip rather than breaking loop connectivity.
        continue;
      }
      for (const fid of compB) {
        if (flippedFaces.has(fid)) flippedFaces.delete(fid);
        else flippedFaces.add(fid);
      }
    }

    stitchedEdgeIds.add(edgeA.id);
    stitchedEdgeIds.add(edgeB.id);
    if (faceA) stitchedFaceIds.add(faceA);
    if (faceB) stitchedFaceIds.add(faceB);
    stitchedTwins.set(coedgeA.id, coedgeB.id);
    stitchedTwins.set(coedgeB.id, coedgeA.id);
    if (faceA && faceB) addFaceLink(faceA, faceB);

    const targetB0 = bestReversed ? edgeB.vertices[1] : edgeB.vertices[0];
    const targetB1 = bestReversed ? edgeB.vertices[0] : edgeB.vertices[1];
    unionDisjointVertices(vertexParent, edgeA.vertices[0], targetB0, vertexById, mergedVertices);
    unionDisjointVertices(vertexParent, edgeA.vertices[1], targetB1, vertexById, mergedVertices);

    const root0 = findDisjointRoot(vertexParent, edgeA.vertices[0]);
    const root1 = findDisjointRoot(vertexParent, edgeA.vertices[1]);
    updatedVertexGap.set(root0, Math.max(updatedVertexGap.get(root0) ?? 0, bestGap));
    updatedVertexGap.set(root1, Math.max(updatedVertexGap.get(root1) ?? 0, bestGap));

    const requiredTol = Math.max(edgeA.tolerance, edgeB.tolerance, bestGap * 1.15);
    const grownEdge = requiredTol > edgeA.tolerance
      ? growEdgeTolerance(edgeA, requiredTol, {
          measuredGapMM: bestGap,
          reason: `brep-heal: stitched open boundary gap (${bestGap.toFixed(6)} mm) with ${edgeB.id}`,
          predicate: 'brep-heal.stitchOpenBoundaryGaps',
        })
      : edgeA;
    updatedEdgeMap.set(edgeA.id, grownEdge);

    mergedEdgeRedirect.set(edgeB.id, { keptEdgeId: edgeA.id, reverseEdgeCurve: bestReversed });

    stitchedEdgePairs.push({
      keptEdgeId: edgeA.id,
      mergedEdgeId: edgeB.id,
      gapMM: bestGap,
      newToleranceMM: grownEdge.tolerance,
    });
  }

  if (stitchedEdgePairs.length === 0) {
    return { brep, stitchedEdgePairs };
  }

  const nextFaces: BrepFace[] = flippedFaces.size === 0
    ? [...brep.faces]
    : brep.faces.map(f => {
        if (!flippedFaces.has(f.id)) return f;
        const nextAnalytic = invertAnalytic(f.analytic);
        return {
          ...f,
          sense: flipSenseVal(f.sense),
          ...(nextAnalytic ? { analytic: nextAnalytic } : {}),
        };
      });

  const nextLoops: BrepLoop[] = flippedFaces.size === 0
    ? [...brep.loops]
    : brep.loops.map(l => (
        flippedFaces.has(l.face) ? { ...l, coedges: [...l.coedges].reverse() } : l
      ));

  const nextCoedges: BrepCoedge[] = brep.coedges.map(coedge => {
    const ownerFace = loopToFace.get(coedge.loop);
    const isFlippedFace = Boolean(ownerFace && flippedFaces.has(ownerFace));
    let nextSense = isFlippedFace ? flipSenseVal(coedge.sense) : coedge.sense;
    const nextPtr = isFlippedFace ? coedge.prev : coedge.next;
    const prevPtr = isFlippedFace ? coedge.next : coedge.prev;
    const nextTwin = stitchedTwins.get(coedge.id) ?? coedge.twin;
    const redirect = mergedEdgeRedirect.get(coedge.edge);
    if (!redirect) {
      return isFlippedFace || nextTwin !== coedge.twin
        ? { ...coedge, sense: nextSense, next: nextPtr, prev: prevPtr, twin: nextTwin }
        : coedge;
    }
    if (redirect.reverseEdgeCurve) {
      nextSense = flipSenseVal(nextSense);
    }
    return { ...coedge, edge: redirect.keptEdgeId, sense: nextSense, next: nextPtr, prev: prevPtr, twin: nextTwin };
  });

  const nextEdges: BrepEdge[] = [];
  for (let i = 0; i < brep.edges.length; i++) {
    const orig = brep.edges[i];
    if (mergedEdgeRedirect.has(orig.id)) continue;
    const base = updatedEdgeMap.get(orig.id) ?? orig;
    const v0 = findDisjointRoot(vertexParent, base.vertices[0]);
    const v1 = findDisjointRoot(vertexParent, base.vertices[1]);
    nextEdges.push({ ...base, vertices: [v0, v1] });
  }

  // Re-aggregate all recorded vertex stitch gaps and transitive vertex-to-root distances onto
  // final union-find roots before growing vertex tolerances (#3662).
  const finalVertexGap = new Map<string, number>();
  for (const [vid, gap] of updatedVertexGap) {
    const finalRoot = findDisjointRoot(vertexParent, vid);
    finalVertexGap.set(finalRoot, Math.max(finalVertexGap.get(finalRoot) ?? 0, gap));
  }
  for (let i = 0; i < brep.vertices.length; i++) {
    const orig = brep.vertices[i];
    const finalRoot = findDisjointRoot(vertexParent, orig.id);
    if (finalRoot === orig.id) continue;
    const rootV = vertexById.get(finalRoot);
    if (rootV) {
      finalVertexGap.set(finalRoot, Math.max(finalVertexGap.get(finalRoot) ?? 0, dist(orig.point, rootV.point)));
    }
  }

  const usedVertices = new Set<string>();
  for (let i = 0; i < nextEdges.length; i++) {
    usedVertices.add(nextEdges[i].vertices[0]);
    usedVertices.add(nextEdges[i].vertices[1]);
  }

  const nextVertices: BrepVertex[] = [];
  for (let i = 0; i < brep.vertices.length; i++) {
    const v = brep.vertices[i];
    if (!usedVertices.has(v.id)) continue;
    const gap = finalVertexGap.get(v.id) ?? 0;
    const reqTol = Math.max(v.tolerance, gap * 1.15);
    if (reqTol > v.tolerance) {
      nextVertices.push(
        growVertexTolerance(v, reqTol, {
          measuredGapMM: gap,
          reason: `brep-heal: merged boundary vertex across ${gap.toFixed(6)} mm stitch gap`,
          predicate: 'brep-heal.stitchOpenBoundaryGaps',
        }),
      );
    } else {
      nextVertices.push(v);
    }
  }

  // Coalesce connected face components across participating open shells into unified shells/bodies,
  // recompute shell closure & body kind, and normalize newly closed shells to outward (+V) orientation (#5125).
  const finalEdgeUse = new Map<string, number>();
  for (let i = 0; i < nextCoedges.length; i++) {
    finalEdgeUse.set(nextCoedges[i].edge, (finalEdgeUse.get(nextCoedges[i].edge) ?? 0) + 1);
  }
  const faceById = new Map<string, BrepFace>();
  for (let i = 0; i < nextFaces.length; i++) faceById.set(nextFaces[i].id, nextFaces[i]);
  const loopById = new Map<string, BrepLoop>();
  for (let i = 0; i < nextLoops.length; i++) loopById.set(nextLoops[i].id, nextLoops[i]);
  const coedgeById = new Map<string, BrepCoedge>();
  for (let i = 0; i < nextCoedges.length; i++) coedgeById.set(nextCoedges[i].id, nextCoedges[i]);

  const origShellOrder = new Map<string, number>();
  const origShellById = new Map<string, BrepShell>();
  for (let i = 0; i < brep.shells.length; i++) {
    origShellOrder.set(brep.shells[i].id, i);
    origShellById.set(brep.shells[i].id, brep.shells[i]);
  }
  const origBodyOrder = new Map<string, number>();
  const bodyParent = new Map<string, string>();
  for (let i = 0; i < brep.bodies.length; i++) {
    origBodyOrder.set(brep.bodies[i].id, i);
    bodyParent.set(brep.bodies[i].id, brep.bodies[i].id);
  }
  const unionBodiesOrdered = (bA: string, bB: string): void => {
    const rA = findDisjointRoot(bodyParent, bA);
    const rB = findDisjointRoot(bodyParent, bB);
    if (rA === rB) return;
    const ordA = origBodyOrder.get(rA) ?? Number.MAX_SAFE_INTEGER;
    const ordB = origBodyOrder.get(rB) ?? Number.MAX_SAFE_INTEGER;
    if (ordA <= ordB) bodyParent.set(rB, rA);
    else bodyParent.set(rA, rB);
  };

  const isFaceGroupClosed = (faceIds: readonly string[]): boolean => {
    if (faceIds.length === 0) return false;
    for (let fi = 0; fi < faceIds.length; fi++) {
      const face = faceById.get(faceIds[fi]);
      if (!face) continue;
      for (let li = 0; li < face.loops.length; li++) {
        const loop = loopById.get(face.loops[li]);
        if (!loop) continue;
        for (let ci = 0; ci < loop.coedges.length; ci++) {
          const coedge = coedgeById.get(loop.coedges[ci]);
          if (coedge && (finalEdgeUse.get(coedge.edge) ?? 0) < 2) {
            return false;
          }
        }
      }
    }
    return true;
  };

  const untouchedShellIds = new Set<string>();
  const nextShellsRaw: { readonly order: number; readonly shell: BrepShell }[] = [];
  for (let i = 0; i < brep.shells.length; i++) {
    const sh = brep.shells[i];
    const touched = sh.faces.some(fid => stitchedFaceIds.has(fid));
    if (sh.closed && !touched) {
      untouchedShellIds.add(sh.id);
      nextShellsRaw.push({ order: i, shell: sh });
    }
  }

  const participatingFaces: BrepFace[] = [];
  const participatingFaceSet = new Set<string>();
  const faceOrder = new Map<string, number>();
  for (let i = 0; i < nextFaces.length; i++) {
    const f = nextFaces[i];
    faceOrder.set(f.id, i);
    if (!untouchedShellIds.has(f.shell)) {
      participatingFaces.push(f);
      participatingFaceSet.add(f.id);
    }
  }

  const usedShellIds = new Set<string>(untouchedShellIds);
  const faceNewShell = new Map<string, string>();
  const newlyClosedShellIds = new Set<string>();
  const visitedPartFaces = new Set<string>();
  let extraShellCounter = 0;

  for (let i = 0; i < participatingFaces.length; i++) {
    const startId = participatingFaces[i].id;
    if (visitedPartFaces.has(startId)) continue;
    const compFaces: string[] = [startId];
    visitedPartFaces.add(startId);
    for (let qi = 0; qi < compFaces.length; qi++) {
      const nbs = faceAdj.get(compFaces[qi]);
      if (!nbs) continue;
      for (const nb of nbs) {
        if (participatingFaceSet.has(nb) && !visitedPartFaces.has(nb)) {
          visitedPartFaces.add(nb);
          compFaces.push(nb);
        }
      }
    }
    compFaces.sort((a, b) => (faceOrder.get(a) ?? 0) - (faceOrder.get(b) ?? 0));

    const origShellIdsSet = new Set<string>();
    for (let ci = 0; ci < compFaces.length; ci++) {
      const f = faceById.get(compFaces[ci]);
      if (f) origShellIdsSet.add(f.shell);
    }
    const origShellIds = [...origShellIdsSet].sort(
      (a, b) => (origShellOrder.get(a) ?? Number.MAX_SAFE_INTEGER) - (origShellOrder.get(b) ?? Number.MAX_SAFE_INTEGER),
    );

    let keptShellId = origShellIds.find(sid => !usedShellIds.has(sid));
    if (!keptShellId) {
      const baseId = origShellIds[0] ?? 'shell';
      do {
        keptShellId = `${baseId}_c${++extraShellCounter}`;
      } while (usedShellIds.has(keptShellId));
    }
    usedShellIds.add(keptShellId);

    const primaryOrigShell = origShellById.get(origShellIds[0]);
    const keptBodyId = primaryOrigShell?.body ?? brep.bodies[0]?.id ?? 'body';
    for (let si = 1; si < origShellIds.length; si++) {
      const otherShell = origShellById.get(origShellIds[si]);
      if (otherShell) unionBodiesOrdered(keptBodyId, otherShell.body);
    }

    const closed = isFaceGroupClosed(compFaces);
    const wasAlreadyClosed = origShellIds.length === 1 && origShellById.get(origShellIds[0])?.closed === true;
    if (closed && !wasAlreadyClosed) {
      newlyClosedShellIds.add(keptShellId);
    }
    for (let ci = 0; ci < compFaces.length; ci++) {
      faceNewShell.set(compFaces[ci], keptShellId);
    }
    nextShellsRaw.push({
      order: origShellOrder.get(keptShellId) ?? (brep.shells.length + extraShellCounter),
      shell: {
        id: keptShellId,
        body: keptBodyId,
        faces: compFaces,
        closed,
      },
    });
  }

  nextShellsRaw.sort((a, b) => a.order - b.order);
  const nextShells: BrepShell[] = nextShellsRaw.map(entry => ({
    ...entry.shell,
    body: findDisjointRoot(bodyParent, entry.shell.body),
  }));

  const updatedFaces: BrepFace[] = nextFaces.map(f => {
    const ns = faceNewShell.get(f.id);
    return ns && ns !== f.shell ? { ...f, shell: ns } : f;
  });

  const shellsByBody = new Map<string, BrepShell[]>();
  for (let i = 0; i < nextShells.length; i++) {
    const sh = nextShells[i];
    let list = shellsByBody.get(sh.body);
    if (!list) { list = []; shellsByBody.set(sh.body, list); }
    list.push(sh);
  }

  const nextBodies: BrepBody[] = [];
  for (let i = 0; i < brep.bodies.length; i++) {
    const body = brep.bodies[i];
    if (findDisjointRoot(bodyParent, body.id) !== body.id) continue;
    const bodyShells = shellsByBody.get(body.id);
    if (!bodyShells || bodyShells.length === 0) continue;
    const allShellsClosed = bodyShells.every(s => s.closed === true);
    nextBodies.push({
      ...body,
      kind: allShellsClosed ? 'solid' : 'sheet',
      shells: bodyShells.map(s => s.id),
    });
  }

  let candidateBrep: Brep = {
    ...brep,
    bodies: nextBodies,
    shells: nextShells,
    faces: updatedFaces,
    loops: nextLoops,
    coedges: nextCoedges,
    edges: nextEdges,
    vertices: nextVertices,
  };

  if (newlyClosedShellIds.size > 0) {
    const invertFaceIds = new Set<string>();
    for (let i = 0; i < nextShells.length; i++) {
      const sh = nextShells[i];
      if (!newlyClosedShellIds.has(sh.id)) continue;
      const signedVol = computeShellSignedVolume(candidateBrep, sh.faces);
      if (signedVol < 0) {
        for (let fi = 0; fi < sh.faces.length; fi++) {
          invertFaceIds.add(sh.faces[fi]);
        }
      }
    }
    if (invertFaceIds.size > 0) {
      candidateBrep = {
        ...candidateBrep,
        faces: candidateBrep.faces.map(f => {
          if (!invertFaceIds.has(f.id)) return f;
          const nextAnalytic = invertAnalytic(f.analytic);
          return {
            ...f,
            sense: flipSenseVal(f.sense),
            ...(nextAnalytic ? { analytic: nextAnalytic } : {}),
          };
        }),
        loops: candidateBrep.loops.map(l => (
          invertFaceIds.has(l.face) ? { ...l, coedges: [...l.coedges].reverse() } : l
        )),
        coedges: candidateBrep.coedges.map(ce => {
          const ownerFace = loopToFace.get(ce.loop);
          if (!ownerFace || !invertFaceIds.has(ownerFace)) return ce;
          return {
            ...ce,
            sense: flipSenseVal(ce.sense),
            next: ce.prev,
            prev: ce.next,
          };
        }),
      };
    }
  }

  return {
    brep: candidateBrep,
    stitchedEdgePairs,
  };
}

/**
 * Runs the automated B-Rep healing pipeline:
 * 1. Collapses zero-length edges and merges coincident vertices.
 * 2. Removes micro-sliver faces below `sliverThresholdMM` (default 0.01 mm).
 * 3. Stitches open boundary gaps within `stitchToleranceMM` using adaptive tolerant edges.
 * 4. Simplifies matching NURBS faces into exact analytic surfaces (plane, cylinder, cone, sphere, torus).
 * Returns the healed B-Rep with structured before/after health summaries and a fresh `checkBrep` report.
 */
/**
 * Merge coincident split vertices (even when all edges already have 2 coedge uses) and snap
 * vertices drifted off their incident edge curve endpoints back to the exact curve junction (#4324).
 */
