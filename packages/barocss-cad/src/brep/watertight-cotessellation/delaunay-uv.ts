import type { XY } from '../../types.js';
import { triangulatePolygonWithHoles } from '../brep-tessellate.js';
import type { ConstrainedDelaunayOptions, ConstrainedDelaunayUVResult } from './types.js';
import { cotessInputError, cotessEdgeKeyPair, cotessOrient2D, cotessPointInTriangle2D, cotessBuildTriEdgeMap, cotessOppositeVertex, cotessIncircle2D, cotessMinTriangleAngleRad } from './geometry.js';

/**
 * Constrained Delaunay UV Triangulation:
 * Triangulates a 2D UV polygon (outer CCW ring + optional CW hole rings), optionally inserts
 * interior Steiner points, and applies Lawson edge-flip Delaunay legalization while strictly
 * locking every boundary constraint segment so zero boundary edges are ever flipped or split.
 */
export function constrainedDelaunayUVTriangulation(
  outerUV: readonly XY[],
  holesUV: readonly (readonly XY[])[] = [],
  options: ConstrainedDelaunayOptions = {},
): ConstrainedDelaunayUVResult {
  if (!Array.isArray(outerUV) || outerUV.length < 3) {
    throw cotessInputError('outerUV must contain at least 3 vertices');
  }
  for (let i = 0; i < outerUV.length; i++) {
    if (!Number.isFinite(outerUV[i][0]) || !Number.isFinite(outerUV[i][1])) {
      throw cotessInputError(`outerUV[${i}] must be finite [u, v]`);
    }
  }

  // Ensure outer is CCW and holes are CW for triangulation, tracking if outer was reversed.
  let signedArea = 0;
  for (let i = 0; i < outerUV.length; i++) {
    const a = outerUV[i];
    const b = outerUV[(i + 1) % outerUV.length];
    signedArea += a[0] * b[1] - b[0] * a[1];
  }
  if (Math.abs(signedArea) <= 1e-18) {
    throw cotessInputError('outerUV polygon has zero area');
  }

  const pts: XY[] = [];
  const constrainedEdges = new Set<string>();

  const outerOffset = 0;
  for (let i = 0; i < outerUV.length; i++) pts.push([outerUV[i][0], outerUV[i][1]]);
  for (let i = 0; i < outerUV.length; i++) {
    const a = outerOffset + i;
    const b = outerOffset + ((i + 1) % outerUV.length);
    constrainedEdges.add(cotessEdgeKeyPair(a, b));
  }

  const normOuter: XY[] = signedArea > 0 ? outerUV.map((p) => [p[0], p[1]]) : [...outerUV].reverse().map((p) => [p[0], p[1]]);
  const outerIdxMap: number[] =
    signedArea > 0
      ? outerUV.map((_, i) => i)
      : outerUV.map((_, i) => outerUV.length - 1 - i);

  const normHoles: XY[][] = [];
  const holeIdxMaps: number[][] = [];
  for (let h = 0; h < holesUV.length; h++) {
    const hole = holesUV[h];
    if (!Array.isArray(hole) || hole.length < 3) continue;
    const base = pts.length;
    for (let i = 0; i < hole.length; i++) pts.push([hole[i][0], hole[i][1]]);
    for (let i = 0; i < hole.length; i++) {
      constrainedEdges.add(cotessEdgeKeyPair(base + i, base + ((i + 1) % hole.length)));
    }
    let hArea = 0;
    for (let i = 0; i < hole.length; i++) {
      const a = hole[i];
      const b = hole[(i + 1) % hole.length];
      hArea += a[0] * b[1] - b[0] * a[1];
    }
    if (hArea < 0) {
      normHoles.push(hole.map((p) => [p[0], p[1]]));
      holeIdxMaps.push(hole.map((_, i) => base + i));
    } else {
      normHoles.push([...hole].reverse().map((p) => [p[0], p[1]]));
      holeIdxMaps.push(hole.map((_, i) => base + (hole.length - 1 - i)));
    }
  }

  const flatIndexMap: number[] = [...outerIdxMap, ...holeIdxMaps.flat()];
  const rawTris = triangulatePolygonWithHoles(normOuter, normHoles);
  const tris: [number, number, number][] = rawTris.map((t) => [
    flatIndexMap[t[0]],
    flatIndexMap[t[1]],
    flatIndexMap[t[2]],
  ]);

  // Normalize all triangles to CCW in UV space.
  for (let t = 0; t < tris.length; t++) {
    const [a, b, c] = tris[t];
    if (cotessOrient2D(pts[a], pts[b], pts[c]) < 0) {
      tris[t] = [a, c, b];
    }
  }

  // Optional interior Steiner point insertion (1-to-3 triangle split for strictly interior points).
  let steinerCount = 0;
  if (options.steinerPoints && options.steinerPoints.length > 0) {
    for (let si = 0; si < options.steinerPoints.length; si++) {
      const sp = options.steinerPoints[si];
      if (!Number.isFinite(sp[0]) || !Number.isFinite(sp[1])) continue;
      for (let t = 0; t < tris.length; t++) {
        const [a, b, c] = tris[t];
        if (cotessPointInTriangle2D(sp, pts[a], pts[b], pts[c])) {
          const newIdx = pts.length;
          pts.push([sp[0], sp[1]]);
          tris[t] = [a, b, newIdx];
          tris.push([b, c, newIdx]);
          tris.push([c, a, newIdx]);
          steinerCount++;
          break;
        }
      }
    }
  }

  // Lawson Constrained Delaunay edge-flip legalization using local stack propagation
  // (updates only the 2 flipped triangles' edges instead of rebuilding O(T) maps per flip, #3667).
  const maxFlips =
    options.maxFlipPasses === 0
      ? 0
      : options.maxFlipPasses !== undefined
        ? Math.max(options.maxFlipPasses, options.maxFlipPasses * Math.max(1, tris.length))
        : Math.max(256, tris.length * Math.max(8, Math.ceil(Math.log2(Math.max(4, tris.length))) * 4));
  let flipCount = 0;

  const edgeToTris = cotessBuildTriEdgeMap(tris);
  const stack: string[] = [];
  const inStack = new Set<string>();
  const enqueueEdge = (edgeKey: string): void => {
    if (constrainedEdges.has(edgeKey) || inStack.has(edgeKey)) return;
    const inc = edgeToTris.get(edgeKey);
    if (!inc || inc.length !== 2) return;
    inStack.add(edgeKey);
    stack.push(edgeKey);
  };
  const replaceEdgeTri = (edgeKey: string, oldTri: number, newTri: number): void => {
    const inc = edgeToTris.get(edgeKey);
    if (!inc) return;
    for (let i = 0; i < inc.length; i++) {
      if (inc[i] === oldTri) {
        inc[i] = newTri;
        return;
      }
    }
  };

  for (const [key, inc] of edgeToTris) {
    if (inc.length === 2 && !constrainedEdges.has(key)) {
      inStack.add(key);
      stack.push(key);
    }
  }

  while (stack.length > 0 && flipCount < maxFlips) {
    const key = stack.pop()!;
    inStack.delete(key);
    if (constrainedEdges.has(key)) continue;
    const incident = edgeToTris.get(key);
    if (!incident || incident.length !== 2) continue;

    const t0 = incident[0];
    const t1 = incident[1];
    const tri0 = tris[t0];
    const tri1 = tris[t1];

    // Identify directed edge (a -> b) in tri0 such that tri0 = (a, b, c) CCW and tri1 = (b, a, d) CCW.
    let a = -1;
    let b = -1;
    let c = -1;
    for (let e = 0; e < 3; e++) {
      const u = tri0[e];
      const v = tri0[(e + 1) % 3];
      if (cotessEdgeKeyPair(u, v) === key) {
        a = u;
        b = v;
        c = tri0[(e + 2) % 3];
        break;
      }
    }
    if (a < 0 || b < 0 || c < 0) continue;
    const d = cotessOppositeVertex(tri1, a, b);
    if (d === c) continue;

    // Center-shift & scale-normalize the quad (a, d, b, c) so orient2D O(L^2) and incircle2D O(L^4)
    // remain accurate on tiny UV patches (L = 1e-4) and immune to rounding flips on large shifted quads (base/R = 1000).
    const pa = pts[a];
    const pb = pts[b];
    const pc = pts[c];
    const pd = pts[d];
    const mx = 0.25 * (pa[0] + pb[0] + pc[0] + pd[0]);
    const my = 0.25 * (pa[1] + pb[1] + pc[1] + pd[1]);
    const quadScale = Math.max(
      Math.hypot(pa[0] - mx, pa[1] - my),
      Math.hypot(pb[0] - mx, pb[1] - my),
      Math.hypot(pc[0] - mx, pc[1] - my),
      Math.hypot(pd[0] - mx, pd[1] - my),
    );
    if (!(quadScale > 0)) continue;
    const invScale = 1 / quadScale;
    const qa: XY = [(pa[0] - mx) * invScale, (pa[1] - my) * invScale];
    const qb: XY = [(pb[0] - mx) * invScale, (pb[1] - my) * invScale];
    const qc: XY = [(pc[0] - mx) * invScale, (pc[1] - my) * invScale];
    const qd: XY = [(pd[0] - mx) * invScale, (pd[1] - my) * invScale];

    // Quad (a, d, b, c) must be strictly convex to flip diagonal (a, b) -> (c, d).
    const o1 = cotessOrient2D(qc, qa, qd);
    const o2 = cotessOrient2D(qd, qb, qc);
    if (o1 <= 1e-12 || o2 <= 1e-12) continue;

    // Delaunay incircle test: flip if d lies strictly inside circumcircle of CCW (a, b, c).
    const incVal = cotessIncircle2D(qa, qb, qc, qd);
    if (incVal > 1e-11) {
      const newDiagKey = cotessEdgeKeyPair(c, d);
      // Guard against creating a duplicate edge if (c, d) already exists in a non-convex multi-hole triangulation.
      if (edgeToTris.has(newDiagKey)) continue;

      const kBC = cotessEdgeKeyPair(b, c);
      const kAD = cotessEdgeKeyPair(a, d);
      const kCA = cotessEdgeKeyPair(c, a);
      const kDB = cotessEdgeKeyPair(d, b);

      tris[t0] = [c, a, d];
      tris[t1] = [d, b, c];

      edgeToTris.delete(key);
      edgeToTris.set(newDiagKey, [t0, t1]);
      replaceEdgeTri(kBC, t0, t1);
      replaceEdgeTri(kAD, t1, t0);

      flipCount++;
      enqueueEdge(kCA);
      enqueueEdge(kAD);
      enqueueEdge(kDB);
      enqueueEdge(kBC);
    }
  }

  // Verify every constrained boundary edge is present in the final triangulation.
  let boundaryPreserved = true;
  for (const key of constrainedEdges) {
    if (!edgeToTris.has(key)) {
      boundaryPreserved = false;
      break;
    }
  }

  let minAngle = Math.PI;
  for (let t = 0; t < tris.length; t++) {
    const [a, b, c] = tris[t];
    const ang = cotessMinTriangleAngleRad(pts[a], pts[b], pts[c]);
    if (ang < minAngle) minAngle = ang;
  }
  if (tris.length === 0) minAngle = 0;

  return {
    points: pts,
    triangles: tris,
    constrainedEdgeCount: constrainedEdges.size,
    steinerPointCount: steinerCount,
    flipCount,
    minAngleRad: minAngle,
    boundaryPreserved,
  };
}
