import { evaluateSurface, surfaceDomain } from '../../core/math.js';
import { dot, sub, dotSub, unit } from '../../core/vec3.js';
import { linearToleranceMM } from '../../numeric-policy.js';
import { isFacetFace, type Brep, type BrepEdge, type BrepFace, type BrepLoop } from '../../brep/brep-core.js';
import { curve2, regionRings } from '../../brep/analytic-boolean.js';
import { curve3Of } from '../../brep/boolean-geometry.js';
import { booleanCurveRegions, regionArea, ringArea, segReverse, type CurveSegment2 } from '../../brep/curved-arrangement.js';
import type { Curve3, GFace, P3 } from '../../brep/analytic-surface.js';
import type { Curve, Point, Surface } from '../../types.js';
import type { ImprintBBox3, ImprintPlaneInfo } from './types.js';
import { imprintNormalizeVec3, imprintResolveTargetFace, imprintSampleLoopPoints } from './geometry-helpers.js';

export function imprintFaceBBox(brep: Brep, face: BrepFace, loopMap: Map<string, BrepLoop>): ImprintBBox3 {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let li = 0; li < face.loops.length; li++) {
    const loop = loopMap.get(face.loops[li]);
    if (!loop) continue;
    const pts = imprintSampleLoopPoints(brep, loop, 8);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] > maxZ) maxZ = p[2];
    }
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

export function imprintBBoxesOverlap(a: ImprintBBox3, b: ImprintBBox3, tol: number): boolean {
  if (!Number.isFinite(a.minX) || !Number.isFinite(b.minX)) return false;
  return (
    a.minX <= b.maxX + tol &&
    a.maxX >= b.minX - tol &&
    a.minY <= b.maxY + tol &&
    a.maxY >= b.minY - tol &&
    a.minZ <= b.maxZ + tol &&
    a.maxZ >= b.minZ - tol
  );
}

export function imprintTryPlaneInfo(face: BrepFace): ImprintPlaneInfo | null {
  if (face.analytic && face.analytic.kind === 'plane') {
    const n = imprintNormalizeVec3(face.analytic.normal);
    if (n) {
      return {
        origin: [face.analytic.origin[0], face.analytic.origin[1], face.analytic.origin[2]],
        normal: [n[0], n[1], n[2]],
      };
    }
  }
  if (isFacetFace(face)) return null;
  const surf = face.surface as Surface;
  const dom = surfaceDomain(surf);
  const u0 = dom.u[0];
  const u1 = dom.u[1];
  const v0 = dom.v[0];
  const v1 = dom.v[1];
  const p00 = evaluateSurface(surf, u0, v0);
  const p10 = evaluateSurface(surf, u1, v0);
  const p01 = evaluateSurface(surf, u0, v1);
  const du = sub(p10, p00);
  const dv = sub(p01, p00);
  const nx = du[1] * dv[2] - du[2] * dv[1];
  const ny = du[2] * dv[0] - du[0] * dv[2];
  const nz = du[0] * dv[1] - du[1] * dv[0];
  const norm = imprintNormalizeVec3([nx, ny, nz]);
  if (!norm) return null;
  const nPt: Point = [norm[0], norm[1], norm[2]];
  const pMid = evaluateSurface(surf, 0.5 * (u0 + u1), 0.5 * (v0 + v1));
  const p11 = evaluateSurface(surf, u1, v1);
  if (
    Math.abs(dotSub(pMid, p00, nPt)) > 1e-4 ||
    Math.abs(dotSub(p11, p00, nPt)) > 1e-4
  ) {
    return null;
  }
  return { origin: p00, normal: nPt };
}

export function imprintPlanesCoplanar(a: ImprintPlaneInfo, b: ImprintPlaneInfo, tol: number): boolean {
  const align = Math.abs(dot(a.normal, b.normal));
  if (align < 1 - 1e-4) return false;
  const distPlane = Math.abs(dotSub(b.origin, a.origin, a.normal));
  return distPlane <= tol;
}

export function imprintProjectPointToPlane(p: readonly number[], plane: ImprintPlaneInfo): Point {
  const d = (p[0] - plane.origin[0]) * plane.normal[0]
    + (p[1] - plane.origin[1]) * plane.normal[1]
    + (p[2] - plane.origin[2]) * plane.normal[2];
  if (Math.abs(d) <= 1e-14) return [p[0], p[1], p[2]];
  return [
    p[0] - d * plane.normal[0],
    p[1] - d * plane.normal[1],
    p[2] - d * plane.normal[2],
  ];
}

export function imprintProjectCurveToPlane(curve: Curve, plane: ImprintPlaneInfo): Curve {
  return {
    ...curve,
    controlPoints: curve.controlPoints.map((p) => imprintProjectPointToPlane(p, plane)),
  };
}

export function imprintExtractProjectedLoopCurves(
  brep: Brep,
  face: BrepFace,
  loopMap: Map<string, BrepLoop>,
  edgeMap: Map<string, BrepEdge>,
  coedgeEdgeMap: Map<string, string>,
  targetPlane: ImprintPlaneInfo,
): readonly Curve[] {
  const curves: Curve[] = [];
  const seenEdges = new Set<string>();
  for (let li = 0; li < face.loops.length; li++) {
    const loop = loopMap.get(face.loops[li]);
    if (!loop) continue;
    for (let ci = 0; ci < loop.coedges.length; ci++) {
      const edgeId = coedgeEdgeMap.get(loop.coedges[ci]);
      if (!edgeId || seenEdges.has(edgeId)) continue;
      const edge = edgeMap.get(edgeId);
      if (!edge) continue;
      seenEdges.add(edgeId);
      curves.push(imprintProjectCurveToPlane(edge.curve, targetPlane));
    }
  }
  return curves;
}

export function imprintProjectCurve3ToPlane(k: Curve3, plane: ImprintPlaneInfo, targetNormal: P3): Curve3 {
  if (k.kind === 'line') {
    return {
      kind: 'line',
      p: imprintProjectPointToPlane(k.p, plane),
      q: imprintProjectPointToPlane(k.q, plane),
    };
  }
  if (k.kind === 'arc') {
    const uDotN = k.u[0] * plane.normal[0] + k.u[1] * plane.normal[1] + k.u[2] * plane.normal[2];
    const uProj: P3 = unit([
      k.u[0] - uDotN * plane.normal[0],
      k.u[1] - uDotN * plane.normal[1],
      k.u[2] - uDotN * plane.normal[2],
    ]);
    const sign = dot(k.n, targetNormal) >= 0 ? 1 : -1;
    return {
      kind: 'arc',
      c: imprintProjectPointToPlane(k.c, plane),
      n: [targetNormal[0] * sign, targetNormal[1] * sign, targetNormal[2] * sign],
      r: k.r,
      u: uProj,
      sweep: k.sweep,
    };
  }
  return {
    ...k,
    at: (t: number): P3 => imprintProjectPointToPlane(k.at(t), plane),
  };
}

export function imprintCoplanarOverlapArea(
  targetGFace: GFace,
  toolGFace: GFace,
  targetPlane: ImprintPlaneInfo,
  tol: number,
): number {
  if (targetGFace.surf.kind !== 'plane') return 0;
  const targetNormal = targetGFace.surf.n;
  const mapRing = (ring: readonly CurveSegment2[]): CurveSegment2[] =>
    ring.map((seg) => curve2(targetGFace, imprintProjectCurve3ToPlane(curve3Of(toolGFace, seg, tol), targetPlane, targetNormal), tol));

  const rawOuter = mapRing(toolGFace.region.outer);
  const flip = ringArea(rawOuter) < 0;
  const orient = (ring: CurveSegment2[]): CurveSegment2[] => (flip ? [...ring].reverse().map(segReverse) : ring);
  const mappedToolRings: CurveSegment2[][] = [orient(rawOuter)];
  for (let hi = 0; hi < toolGFace.region.holes.length; hi++) {
    mappedToolRings.push(orient(mapRing(toolGFace.region.holes[hi])));
  }

  const overlap = booleanCurveRegions(regionRings(targetGFace.region), mappedToolRings, 'intersection', tol, true);
  let totalArea = 0;
  for (let i = 0; i < overlap.length; i++) {
    totalArea += Math.abs(regionArea(overlap[i]));
  }
  return totalArea;
}

export function imprintBrepScaleTol(...breps: readonly Brep[]): number {
  let scaleMM = 1;
  for (let bi = 0; bi < breps.length; bi++) {
    const verts = breps[bi].vertices;
    for (let vi = 0; vi < verts.length; vi++) {
      const pt = verts[vi].point;
      for (let k = 0; k < 3; k++) {
        const a = Math.abs(pt[k]);
        if (a > scaleMM) scaleMM = a;
      }
    }
  }
  return Math.max(1e-6, 10 * linearToleranceMM(scaleMM));
}

export function imprintSelectFaces(brep: Brep, selectors: readonly string[] | undefined): readonly BrepFace[] {
  if (!selectors || selectors.length === 0) return brep.faces;
  const out: BrepFace[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < selectors.length; i++) {
    const f = imprintResolveTargetFace(brep, selectors[i]);
    if (!seen.has(f.id)) {
      seen.add(f.id);
      out.push(f);
    }
  }
  return out;
}

/**
 * Non-destructively imprints the mating contact footprint of `toolBrep` onto `targetBrep`
 * (coplanar resting faces or analytic/NURBS surface-surface intersection curves), without
 * adding or removing solid volume.
 */
