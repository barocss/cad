import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../../core/math.js';
import { add, cross, dist, dot, len, sub, addScaled, triCross, div3 } from '../../core/vec3.js';
import { BrepError, type Brep, isLineCurve, flipSense } from '../brep-core.js';
import type { Curve, Point, Surface } from '../../types.js';
import { indexById } from '../../core/kernel-ssot-utils.js';
import type { ReRawFaceSpec, RadialFace, RadialEdge, RadialVertex } from './types.js';

export function reInputError(detail: string): BrepError {
  return new BrepError('INPUT', `[INVALID_INPUT] Radial-edge cellular topology: ${detail}`);
}

export function reUnitSafe(v: Point, fallback: Point = [0, 0, 1]): Point {
  const m = len(v);
  if (!Number.isFinite(m) || m <= 1e-12) return fallback;
  return div3(v, m);
}

export function reOrthoBasis(axis: Point): readonly [Point, Point] {
  const t = reUnitSafe(axis, [1, 0, 0]);
  const ref: Point = Math.abs(t[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const u = reUnitSafe(cross(t, ref), [0, 1, 0]);
  const v = reUnitSafe(cross(t, u), [0, 0, 1]);
  return [u, v];
}

export function reMakeLineCurve(id: string, a: Point, b: Point): Curve {
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [
      [a[0], a[1], a[2]],
      [b[0], b[1], b[2]],
    ],
    weights: [1, 1],
  };
}

export function reMakePlanarSurfaceFromPolygon(id: string, pts: readonly Point[]): Surface {
  const p0 = pts[0];
  const e1 = sub(pts[1], p0);
  let normal: Point = [0, 0, 1];
  for (let i = 2; i < pts.length; i++) {
    const c = cross(e1, sub(pts[i], p0));
    if (len(c) > 1e-9) {
      normal = reUnitSafe(c);
      break;
    }
  }
  const uAxis = reUnitSafe(e1, [1, 0, 0]);
  const vAxis = reUnitSafe(cross(normal, uAxis), [0, 1, 0]);

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const rel = sub(pts[i], p0);
    const u = dot(rel, uAxis);
    const v = dot(rel, vAxis);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const corner = (u: number, v: number): Point =>
    addScaled(addScaled(p0, uAxis, u), vAxis, v);

  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [corner(minU, minV), corner(minU, maxV)],
      [corner(maxU, minV), corner(maxU, maxV)],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
}

export function reCurvesCoincide(a: Curve, b: Curve, tol: number): 'forward' | 'reversed' | null {
  const [a0, a1] = curveDomain(a);
  const [b0, b1] = curveDomain(b);
  const pa0 = evaluateCurve(a, a0);
  const pa1 = evaluateCurve(a, a1);
  const pb0 = evaluateCurve(b, b0);
  const pb1 = evaluateCurve(b, b1);

  const fwd = dist(pa0, pb0) <= tol && dist(pa1, pb1) <= tol;
  const rev = dist(pa0, pb1) <= tol && dist(pa1, pb0) <= tol;
  if (!fwd && !rev) return null;

  if (fwd) {
    let ok = true;
    for (let k = 1; k < 4; k++) {
      const f = k / 4;
      if (dist(evaluateCurve(a, a0 + (a1 - a0) * f), evaluateCurve(b, b0 + (b1 - b0) * f)) > tol * 4) {
        ok = false;
        break;
      }
    }
    if (ok) return 'forward';
  }
  if (rev) {
    let ok = true;
    for (let k = 1; k < 4; k++) {
      const f = k / 4;
      if (dist(evaluateCurve(a, a0 + (a1 - a0) * f), evaluateCurve(b, b1 - (b1 - b0) * f)) > tol * 4) {
        ok = false;
        break;
      }
    }
    if (ok) return 'reversed';
  }
  return null;
}

function reExtractPolygonFromBoundary(
  boundaryCurves: readonly { readonly curve: Curve; readonly sense: 'forward' | 'reversed' }[],
): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i < boundaryCurves.length; i++) {
    const item = boundaryCurves[i];
    const [t0, t1] = curveDomain(item.curve);
    const pStart = evaluateCurve(item.curve, item.sense === 'forward' ? t0 : t1);
    if (pts.length === 0 || dist(pts[pts.length - 1], pStart) > 1e-7) {
      pts.push(pStart);
    }
  }
  return pts;
}

export function reComputeFaceMetrics(
  surface: Surface,
  boundaryCurves: readonly { readonly curve: Curve; readonly sense: 'forward' | 'reversed' }[],
): { readonly areaMM2: number; readonly centroid: Point; readonly normalAtCentroid: Point } {
  const poly = reExtractPolygonFromBoundary(boundaryCurves);
  if (poly.length < 3) {
    const dom = surfaceDomain(surface);
    const mid = evaluateSurface(surface, 0.5 * (dom.u[0] + dom.u[1]), 0.5 * (dom.v[0] + dom.v[1]));
    return { areaMM2: 0, centroid: mid, normalAtCentroid: [0, 0, 1] };
  }

  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < poly.length; i++) {
    cx += poly[i][0];
    cy += poly[i][1];
    cz += poly[i][2];
  }
  const centroid: Point = [cx / poly.length, cy / poly.length, cz / poly.length];

  let areaVec: Point = [0, 0, 0];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    areaVec = add(areaVec, triCross(centroid, a, b));
  }
  const areaMM2 = 0.5 * len(areaVec);
  const normalAtCentroid = reUnitSafe(areaVec, [0, 0, 1]);
  return { areaMM2, centroid, normalAtCentroid };
}

export function reExtractRawFacesFromBrep(brep: Brep, bodyIndex: number): ReRawFaceSpec[] {
  const loopById = indexById(brep.loops);
  const coedgeById = indexById(brep.coedges);
  const edgeById = indexById(brep.edges);
  const bodyTag = brep.bodies[0]?.id ?? `body_${bodyIndex}`;
  const out: ReRawFaceSpec[] = [];

  for (let fi = 0; fi < brep.faces.length; fi++) {
    const face = brep.faces[fi];
    if (face.surface.kind !== 'surface') continue;
    const outerLoop = face.loops
      .map((lid) => loopById.get(lid))
      .find((l) => l && l.kind === 'outer');
    if (!outerLoop) continue;

    const boundaryCurves: Array<{ readonly curve: Curve; readonly sense: 'forward' | 'reversed' }> = [];
    for (let ci = 0; ci < outerLoop.coedges.length; ci++) {
      const ce = coedgeById.get(outerLoop.coedges[ci]);
      if (!ce) continue;
      const e = edgeById.get(ce.edge);
      if (!e) continue;
      const effSense: 'forward' | 'reversed' =
        face.sense === 'reversed'
          ? flipSense(ce.sense)
          : ce.sense;
      boundaryCurves.push({ curve: e.curve, sense: effSense });
    }
    if (face.sense === 'reversed') {
      boundaryCurves.reverse();
    }
    if (boundaryCurves.length >= 2) {
      out.push({
        id: `${bodyTag}__${face.id}`,
        name: face.name,
        surface: face.surface,
        boundaryCurves,
        sourceBodyId: bodyTag,
      });
    }
  }
  return out;
}

/**
 * Classifies 3D volumetric cells from the Weiler radial-edge ring by pairing each directed
 * face-use (front/back) across every incident edge to the angularly adjacent face-use
 * facing into the same volumetric sector.
 */
/**
 * Extracts an ordered 3D boundary polygon for `face` (respecting `outerEdgeUses` sense and sampling
 * curved edges when present) for exact Van Oosterom–Strackee solid-angle containment testing (#3661).
 */
export function reFaceLoopPoints(
  face: RadialFace,
  edgeById: ReadonlyMap<string, RadialEdge>,
  vertexById: ReadonlyMap<string, RadialVertex>,
): Point[] {
  const pts: Point[] = [];
  for (let ei = 0; ei < face.outerEdgeUses.length; ei++) {
    const use = face.outerEdgeUses[ei];
    const edge = edgeById.get(use.edgeId);
    if (!edge) continue;
    const isLinear = isLineCurve(edge.curve);
    if (isLinear) {
      const startVid = use.sense === 'forward' ? edge.vertices[0] : edge.vertices[1];
      const v = vertexById.get(startVid);
      if (v) {
        const p = v.point;
        if (pts.length === 0 || dist(pts[pts.length - 1], p) > 1e-12) {
          pts.push(p);
        }
      }
    } else {
      const [t0, t1] = curveDomain(edge.curve);
      const segs = 12;
      for (let s = 0; s < segs; s++) {
        const frac = s / segs;
        const t = use.sense === 'forward' ? t0 + (t1 - t0) * frac : t1 - (t1 - t0) * frac;
        const p = evaluateCurve(edge.curve, t);
        if (pts.length === 0 || dist(pts[pts.length - 1], p) > 1e-12) {
          pts.push(p);
        }
      }
    }
  }
  if (pts.length > 1 && dist(pts[0], pts[pts.length - 1]) <= 1e-12) {
    pts.pop();
  }
  return pts;
}
