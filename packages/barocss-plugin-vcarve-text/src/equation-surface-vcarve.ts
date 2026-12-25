/**
 * #3474 — 3D Parametric Equation Surfaces r(u,v) (Adaptive C² Bicubic NURBS)
 * & True 3D Medial-Axis V-Carve Engraving on Planar and Curved Faces.
 */
import { checkBrep } from '@barocss/cad';
import {
  buildEquationSurface3D,
  eqSurfFail,
  type EquationSurface3DRequest,
  type EquationSurface3DResult,
  type EquationSurfaceAngleUnit,
  type EquationSurfaceCoordSystem,
} from './equation-surface-3d.js';
import {
  vcarveBuildFacetedBrep,
  vcarveMapTo3D,
  vcarveMinDistToEdges,
  vcarvePointInContours,
  vcarveSignedArea,
  vcarveValidateTargetSurface,
  type MedialAxisVCarveRequest,
  type MedialAxisVCarveResult,
  type VCarveEdge2D,
  type VCarveMedialNode,
  type VCarveSurfaceTarget,
  type VCarveTroughMesh,
  type VCarveVert2D,
} from './vcarve-geometry.js';
import {
  vcarveBuildConstrainedDelaunay2D,
  vcarveCircumcenter2D,
  vcarveEdgeKey,
  vcarveInsertInteriorPoint,
  vcarveLawsonFlipPass,
  vcarveOrient2,
} from './vcarve-cdt.js';

export {
  buildEquationSurface3D,
  type EquationSurfaceCoordSystem,
  type EquationSurfaceAngleUnit,
  type EquationSurface3DRequest,
  type EquationSurface3DResult,
  type VCarveSurfaceTarget,
  type MedialAxisVCarveRequest,
  type VCarveMedialNode,
  type VCarveTroughMesh,
  type MedialAxisVCarveResult,
};

export function buildMedialAxisVCarve(req: MedialAxisVCarveRequest): MedialAxisVCarveResult {
  if (!req || !Array.isArray(req.contours) || req.contours.length === 0) {
    eqSurfFail('MedialAxisVCarveRequest requires at least one closed 2D contour');
  }
  if (typeof req.vBitAngleDeg !== 'number' || !Number.isFinite(req.vBitAngleDeg) || req.vBitAngleDeg <= 5 || req.vBitAngleDeg >= 175) {
    eqSurfFail('vBitAngleDeg must be in (5, 175) degrees');
  }
  if (req.maxDepthMM !== undefined && (typeof req.maxDepthMM !== 'number' || !Number.isFinite(req.maxDepthMM) || req.maxDepthMM <= 0)) {
    eqSurfFail('maxDepthMM must be a positive finite number');
  }
  if (req.medialStepMM !== undefined && (typeof req.medialStepMM !== 'number' || !Number.isFinite(req.medialStepMM) || req.medialStepMM <= 0)) {
    eqSurfFail('medialStepMM must be a positive finite number');
  }
  if (
    req.sharpCornerAngleDeg !== undefined
    && (typeof req.sharpCornerAngleDeg !== 'number' || !Number.isFinite(req.sharpCornerAngleDeg) || req.sharpCornerAngleDeg <= 0 || req.sharpCornerAngleDeg >= 180)
  ) {
    eqSurfFail('sharpCornerAngleDeg must be finite and in (0, 180) degrees');
  }

  const target: VCarveSurfaceTarget = req.targetSurface ?? { kind: 'planar', zOffsetMM: 0 };
  vcarveValidateTargetSurface(target);
  const halfAngleRad = (req.vBitAngleDeg * 0.5 * Math.PI) / 180;
  const tanHalf = Math.tan(halfAngleRad);
  const maxDepthCap = req.maxDepthMM ?? Infinity;
  const sharpLimitDeg = req.sharpCornerAngleDeg ?? 155;

  // Validate contours & collect edges + bounding box + perimeter metrics
  const cleanedContours: (readonly (readonly [number, number])[])[] = [];
  const edges: VCarveEdge2D[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let totalPerimeter = 0;
  let minEdgeLen = Infinity;

  for (let c = 0; c < req.contours.length; c++) {
    const rawRing = req.contours[c];
    if (!Array.isArray(rawRing) || rawRing.length < 3) {
      eqSurfFail(`Contour ${c} must have at least 3 vertices`);
    }
    const ring: [number, number][] = [];
    for (let i = 0; i < rawRing.length; i++) {
      const p = rawRing[i];
      if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
        eqSurfFail(`Contour ${c} vertex ${i} contains non-finite coordinate`);
      }
      const prev = ring.length > 0 ? ring[ring.length - 1] : null;
      if (prev && Math.hypot(p[0] - prev[0], p[1] - prev[1]) <= 1e-9) continue;
      ring.push([p[0], p[1]]);
    }
    if (ring.length >= 2 && Math.hypot(ring[0][0] - ring[ring.length - 1][0], ring[0][1] - ring[ring.length - 1][1]) <= 1e-9) {
      ring.pop();
    }
    if (ring.length < 3) {
      eqSurfFail(`Contour ${c} must have at least 3 distinct vertices`);
    }
    cleanedContours.push(ring);
    for (let i = 0; i < ring.length; i++) {
      const p0 = ring[i];
      const p1 = ring[(i + 1) % ring.length];
      if (p0[0] < minX) minX = p0[0];
      if (p0[0] > maxX) maxX = p0[0];
      if (p0[1] < minY) minY = p0[1];
      if (p0[1] > maxY) maxY = p0[1];
      const eLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      totalPerimeter += eLen;
      if (eLen > 1e-9 && eLen < minEdgeLen) minEdgeLen = eLen;
      edges.push({
        x0: p0[0],
        y0: p0[1],
        x1: p1[0],
        y1: p1[1],
        contourIdx: c,
        edgeIdx: i,
      });
    }
  }

  const diag = Math.hypot(maxX - minX, maxY - minY);
  if (diag < 1e-6) eqSurfFail('Contours have degenerate bounding box');

  const outerRing = cleanedContours[0];
  const outerArea = vcarveSignedArea(outerRing);
  if (Math.abs(outerArea) < 1e-8) eqSurfFail('Outer contour has zero area');
  const outerIsCCW = outerArea > 0;

  const span = Math.max(maxX - minX, maxY - minY, 1e-6);
  const toNorm = (x: number, y: number): readonly [number, number] => [(x - minX) / span, (y - minY) / span];

  // Step 1: Subdivide boundary contours (outer + all inner holes) adaptively while keeping all original corners exact (#3700)
  const rawSampleStep = req.medialStepMM ?? Math.max(0.5, Math.min(minEdgeLen * 0.5, diag / 24));
  const sampleStep = Math.max(rawSampleStep, totalPerimeter / 240);

  const verts: VCarveVert2D[] = [];
  const constraints: [number, number][] = [];
  const constrainedEdges = new Set<string>();

  for (let c = 0; c < cleanedContours.length; c++) {
    const ring = cleanedContours[c];
    const ringVertIndices: number[] = [];
    for (let i = 0; i < ring.length; i++) {
      const p0 = ring[i];
      const p1 = ring[(i + 1) % ring.length];
      const eLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      const segCount = Math.max(1, Math.min(48, Math.ceil(eLen / sampleStep)));
      for (let s = 0; s < segCount; s++) {
        const t = s / segCount;
        const x = p0[0] + (p1[0] - p0[0]) * t;
        const y = p0[1] + (p1[1] - p0[1]) * t;
        const [nx, ny] = toNorm(x, y);
        ringVertIndices.push(verts.length);
        verts.push({ x, y, nx, ny, isBoundary: true });
      }
    }
    for (let i = 0; i < ringVertIndices.length; i++) {
      const a = ringVertIndices[i];
      const b = ringVertIndices[(i + 1) % ringVertIndices.length];
      constraints.push([a, b]);
      constrainedEdges.add(vcarveEdgeKey(a, b));
    }
  }
  const nBoundary = verts.length;

  // Step 2: Build hole-aware 2D Constrained Delaunay Triangulation strictly inside `cleanedContours`
  const interiorTris = vcarveBuildConstrainedDelaunay2D(verts, constraints, cleanedContours);
  if (interiorTris.length === 0) {
    eqSurfFail('Contours produced no valid interior V-carve triangulation');
  }
  // Snapshot the pure boundary-only triangulation (all vertices at depth = 0) to close the top cap (#5321).
  const topCapTris: [number, number, number][] = interiorTris.map(([a, b, c]) => [a, b, c]);

  // Step 3: Extract sharp convex corner tips + medial-axis spine candidates
  // (corner bisector ridge peaks + Voronoi-Delaunay interior triangle circumcenters)
  const medialNodes: VCarveMedialNode[] = [];
  const spineCandidates: { readonly x: number; readonly y: number; readonly r: number }[] = [];
  let sharpCornerCount = 0;
  let maxCarveDepth = 0;

  for (let i = 0; i < outerRing.length; i++) {
    const prev = outerRing[(i - 1 + outerRing.length) % outerRing.length];
    const curr = outerRing[i];
    const next = outerRing[(i + 1) % outerRing.length];

    const u1x = prev[0] - curr[0];
    const u1y = prev[1] - curr[1];
    const l1 = Math.hypot(u1x, u1y);
    const u2x = next[0] - curr[0];
    const u2y = next[1] - curr[1];
    const l2 = Math.hypot(u2x, u2y);
    if (l1 < 1e-9 || l2 < 1e-9) continue;

    const d1x = u1x / l1;
    const d1y = u1y / l1;
    const d2x = u2x / l2;
    const d2y = u2y / l2;

    const cross = d2x * d1y - d2y * d1x;
    const isConvex = outerIsCCW ? cross > 1e-6 : cross < -1e-6;
    const dotVal = Math.max(-1, Math.min(1, d1x * d2x + d1y * d2y));
    const angleDeg = (Math.acos(dotVal) * 180) / Math.PI;
    const isSharp = isConvex && angleDeg <= sharpLimitDeg;

    if (isSharp) {
      sharpCornerCount++;
      medialNodes.push({
        point2D: [curr[0], curr[1]],
        inscribedRadiusMM: 0,
        carveDepthMM: 0,
        point3D: vcarveMapTo3D(curr[0], curr[1], 0, target, minX, maxX, minY, maxY),
        isSharpCornerTip: true,
      });
    }

    // March inward along angle bisector and refine exact local maximal inscribed disk peak
    let bx = d1x + d2x;
    let by = d1y + d2y;
    const bLen = Math.hypot(bx, by);
    if (bLen > 1e-6 && isConvex) {
      bx /= bLen;
      by /= bLen;
      const marchStep = Math.max(0.1, Math.min(sampleStep * 0.5, diag / 100));
      let bestS = 0;
      let bestR = 0;
      let peakBracketHi = marchStep;
      for (let s = 1; s <= 160; s++) {
        const distAlong = s * marchStep;
        const px = curr[0] + bx * distAlong;
        const py = curr[1] + by * distAlong;
        if (!vcarvePointInContours(px, py, cleanedContours)) {
          peakBracketHi = distAlong;
          break;
        }
        const r = vcarveMinDistToEdges(px, py, edges);
        if (r >= bestR - 1e-9) {
          bestR = r;
          bestS = distAlong;
          peakBracketHi = distAlong + marchStep;
        } else {
          peakBracketHi = distAlong;
          break;
        }
      }
      if (bestR > 1e-4) {
        // 1D golden-section polish around bestS to capture exact medial ridge radius
        let lo = Math.max(0, bestS - marchStep);
        let hi = peakBracketHi;
        const phi = 0.6180339887498949;
        for (let iter = 0; iter < 16; iter++) {
          const m1 = hi - phi * (hi - lo);
          const m2 = lo + phi * (hi - lo);
          const p1x = curr[0] + bx * m1;
          const p1y = curr[1] + by * m1;
          const p2x = curr[0] + bx * m2;
          const p2y = curr[1] + by * m2;
          const r1 = vcarvePointInContours(p1x, p1y, cleanedContours) ? vcarveMinDistToEdges(p1x, p1y, edges) : -1;
          const r2 = vcarvePointInContours(p2x, p2y, cleanedContours) ? vcarveMinDistToEdges(p2x, p2y, edges) : -1;
          if (r1 > r2) hi = m2;
          else lo = m1;
        }
        const midS = 0.5 * (lo + hi);
        const mx = curr[0] + bx * midS;
        const my = curr[1] + by * midS;
        const mr = vcarvePointInContours(mx, my, cleanedContours) ? vcarveMinDistToEdges(mx, my, edges) : bestR;
        const finalX = mr >= bestR ? mx : curr[0] + bx * bestS;
        const finalY = mr >= bestR ? my : curr[1] + by * bestS;
        const finalR = Math.max(bestR, mr);
        spineCandidates.push({ x: finalX, y: finalY, r: finalR });
      }
    }
  }

  // Extract Voronoi-Delaunay medial-axis vertices from interior CDT triangle circumcenters
  const minClearance = Math.max(1e-3, sampleStep * 0.08);
  for (let ti = 0; ti < interiorTris.length; ti++) {
    const [i0, i1, i2] = interiorTris[ti];
    const v0 = verts[i0];
    const v1 = verts[i1];
    const v2 = verts[i2];
    const cc = vcarveCircumcenter2D(v0.x, v0.y, v1.x, v1.y, v2.x, v2.y);
    if (cc && vcarvePointInContours(cc[0], cc[1], cleanedContours)) {
      const r = vcarveMinDistToEdges(cc[0], cc[1], edges);
      if (r >= minClearance) {
        spineCandidates.push({ x: cc[0], y: cc[1], r });
        continue;
      }
    }
    const cx = (v0.x + v1.x + v2.x) / 3;
    const cy = (v0.y + v1.y + v2.y) / 3;
    const rc = vcarveMinDistToEdges(cx, cy, edges);
    if (rc >= minClearance) {
      spineCandidates.push({ x: cx, y: cy, r: rc });
    }
  }

  // Fallback if all interior triangles were ultra-narrow
  if (spineCandidates.length === 0) {
    const [i0, i1, i2] = interiorTris[0];
    const cx = (verts[i0].x + verts[i1].x + verts[i2].x) / 3;
    const cy = (verts[i0].y + verts[i1].y + verts[i2].y) / 3;
    const rc = Math.max(1e-4, vcarveMinDistToEdges(cx, cy, edges));
    spineCandidates.push({ x: cx, y: cy, r: rc });
  }

  // Sort by inscribed radius descending so true ridge peaks win deduplication
  spineCandidates.sort((a, b) => b.r - a.r);
  const dedupTol = Math.max(sampleStep * 0.28, 1e-3);
  const acceptedSpine: { readonly x: number; readonly y: number; readonly r: number }[] = [];
  for (let i = 0; i < spineCandidates.length; i++) {
    const cand = spineCandidates[i];
    let tooClose = false;
    for (let j = 0; j < acceptedSpine.length; j++) {
      if (Math.hypot(cand.x - acceptedSpine[j].x, cand.y - acceptedSpine[j].y) < dedupTol) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) acceptedSpine.push(cand);
  }

  // Step 4: Insert accepted medial-axis spine vertices into the interior triangulation + Lawson constrained flips
  for (let i = 0; i < acceptedSpine.length; i++) {
    const sp = acceptedSpine[i];
    const [nx, ny] = toNorm(sp.x, sp.y);
    const insertedIdx = vcarveInsertInteriorPoint(
      interiorTris,
      verts,
      constrainedEdges,
      { x: sp.x, y: sp.y, nx, ny, isBoundary: false },
    );
    const depth = Math.min(maxDepthCap, sp.r / tanHalf);
    if (depth > maxCarveDepth) maxCarveDepth = depth;
    if (insertedIdx >= 0) {
      medialNodes.push({
        point2D: [sp.x, sp.y],
        inscribedRadiusMM: sp.r,
        carveDepthMM: depth,
        point3D: vcarveMapTo3D(sp.x, sp.y, depth, target, minX, maxX, minY, maxY),
        isSharpCornerTip: false,
      });
    }
  }
  vcarveLawsonFlipPass(interiorTris, verts, constrainedEdges);

  // Step 4b: Split any remaining interior boundary-to-boundary chord (u, v) in `interiorTris` at its
  // midpoint so `trough` and `topCapTris` share ONLY the exact boundary constraint rim and never an
  // interior diagonal (guarantees strict 2-manifold watertight closure with 0 open/non-manifold edges, #5321).
  {
    const chordMidpoint = new Map<string, number>();
    let changed = true;
    while (changed) {
      changed = false;
      for (let ti = 0; ti < interiorTris.length; ti++) {
        const tri = interiorTris[ti];
        let splitSlot = -1;
        for (let k = 0; k < 3; k++) {
          const u = tri[k];
          const v = tri[(k + 1) % 3];
          if (u < nBoundary && v < nBoundary && !constrainedEdges.has(vcarveEdgeKey(u, v))) {
            splitSlot = k;
            break;
          }
        }
        if (splitSlot < 0) continue;
        const u = tri[splitSlot];
        const v = tri[(splitSlot + 1) % 3];
        const w = tri[(splitSlot + 2) % 3];
        const key = vcarveEdgeKey(u, v);
        let midIdx = chordMidpoint.get(key);
        if (midIdx === undefined) {
          const mx = 0.5 * (verts[u].x + verts[v].x);
          const my = 0.5 * (verts[u].y + verts[v].y);
          const [nx, ny] = toNorm(mx, my);
          midIdx = verts.length;
          verts.push({ x: mx, y: my, nx, ny, isBoundary: false });
          chordMidpoint.set(key, midIdx);
        }
        interiorTris[ti] = [u, midIdx, w];
        interiorTris.push([midIdx, v, w]);
        changed = true;
      }
    }
  }

  // Step 5: Evaluate exact per-vertex depths, compact referenced vertices, integrate exact prism volume & map to 3D
  const vertDepths = new Float64Array(verts.length);
  for (let i = nBoundary; i < verts.length; i++) {
    const r = vcarveMinDistToEdges(verts[i].x, verts[i].y, edges);
    const d = Math.min(maxDepthCap, r / tanHalf);
    vertDepths[i] = d;
    if (d > maxCarveDepth) maxCarveDepth = d;
  }

  const compactMap = new Int32Array(verts.length).fill(-1);
  const posList: number[] = [];
  const idxList: number[] = [];
  let removedVol = 0;

  const ensureCompactVertex = (origIdx: number): number => {
    let cid = compactMap[origIdx];
    if (cid >= 0) return cid;
    cid = posList.length / 3;
    compactMap[origIdx] = cid;
    const v = verts[origIdx];
    const p3 = vcarveMapTo3D(v.x, v.y, vertDepths[origIdx], target, minX, maxX, minY, maxY);
    posList.push(p3[0], p3[1], p3[2]);
    return cid;
  };

  // For planar or standard NURBS (carving along -normal), top cap faces +normal (CCW in 2D)
  // and trough faces -normal (CW in 2D) so the closed mesh has strictly positive outward volume.
  // When target.flipNormal === true on NURBS, carving goes along +normal so winding reverses.
  const flipWinding = target.kind === 'nurbs' && target.flipNormal === true;

  for (let ti = 0; ti < interiorTris.length; ti++) {
    const [i0, i1, i2] = interiorTris[ti];
    const v0 = verts[i0];
    const v1 = verts[i1];
    const v2 = verts[i2];
    const area2 = vcarveOrient2(v0.x, v0.y, v1.x, v1.y, v2.x, v2.y);
    if (area2 <= 1e-10) continue;
    const triArea2D = 0.5 * area2;
    const avgDepth = (vertDepths[i0] + vertDepths[i1] + vertDepths[i2]) / 3;
    removedVol += triArea2D * avgDepth;
    const c0 = ensureCompactVertex(i0);
    const c1 = ensureCompactVertex(i1);
    const c2 = ensureCompactVertex(i2);
    if (flipWinding) idxList.push(c0, c1, c2);
    else idxList.push(c0, c2, c1);
  }

  // Emit closed top cap triangles (depth = 0) with opposing winding along the shared boundary rim (#5321).
  for (let ti = 0; ti < topCapTris.length; ti++) {
    const [i0, i1, i2] = topCapTris[ti];
    const v0 = verts[i0];
    const v1 = verts[i1];
    const v2 = verts[i2];
    const area2 = vcarveOrient2(v0.x, v0.y, v1.x, v1.y, v2.x, v2.y);
    if (area2 <= 1e-10) continue;
    const c0 = ensureCompactVertex(i0);
    const c1 = ensureCompactVertex(i1);
    const c2 = ensureCompactVertex(i2);
    if (flipWinding) idxList.push(c0, c2, c1);
    else idxList.push(c0, c1, c2);
  }

  const positions = new Float64Array(posList);
  const indices = new Uint32Array(idxList);
  const brep = vcarveBuildFacetedBrep(positions, indices, req.id ?? 'vcarve_trough_brep');
  const checkReport = checkBrep(brep, { strict: true });

  return {
    brep,
    medialSpine: medialNodes,
    sharpCornerCount,
    maxCarveDepthMM: maxCarveDepth,
    removedVolumeEstimateMM3: removedVol,
    troughMesh: {
      positions,
      indices,
      triangleCount: indices.length / 3,
    },
    valid: checkReport.valid,
    checkReport,
  };
}
