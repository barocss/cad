/**
 * General Draft Engine (#3491) — 3D parting-curve sampling and ruled/planar surface builders.
 */
import { BrepError, isLineCurve, lineCurve, type Brep } from '../../brep/brep-core.js';
import { curveDomain, evaluateCurve, validateCurve, validateSurface } from '../../core/math.js';
import { dot } from '../../core/vec3.js';
import type { Curve, Point, Surface } from '../../types.js';
import type { PartingLineDraftOptions, Sampled3DPartingCurve, XY } from './types.js';
import { fmtD, liftTo3D, projectTo2D, safeId, stableEdgeName } from './common.js';

export function buildPartingHeightField(
  rawPoints: readonly Point[],
  e1: Point,
  e2: Point,
  d: Point,
  o3: Point,
  sMin: number,
  sMax: number,
): Sampled3DPartingCurve {
  if (rawPoints.length < 2) {
    throw new BrepError('INPUT', '[INVALID_INPUT] 3D parting curve must contain at least 2 points.');
  }
  const samples2D: { readonly xy: XY; readonly s: number }[] = [];
  let zMin = Infinity;
  let zMax = -Infinity;
  for (const p of rawPoints) {
    const s = dot(p, d);
    if (s < zMin) zMin = s;
    if (s > zMax) zMax = s;
    samples2D.push({ xy: projectTo2D(p, o3, e1, e2), s });
  }
  const span = sMax - sMin;
  const margin = Math.max(1e-4, 1e-4 * span);
  if (zMin <= sMin + margin || zMax >= sMax - margin) {
    throw new BrepError(
      'INPUT',
      `[INVALID_INPUT] Parting-line height range [${zMin.toFixed(3)}, ${zMax.toFixed(3)}] mm must lie strictly inside body span (${sMin.toFixed(3)}, ${sMax.toFixed(3)}) mm.`,
    );
  }
  const isNonPlanar = (zMax - zMin) > Math.max(1e-4, 1e-4 * span);
  return { samples2D, zMin, zMax, isNonPlanar };
}

export function samplePartingPoints(brep: Brep, options: PartingLineDraftOptions): readonly Point[] | null {
  if (options.partingCurve !== undefined) {
    if (Array.isArray(options.partingCurve)) {
      const arr = options.partingCurve as readonly Point[];
      if (arr.length < 2 || arr.some(p => !Array.isArray(p) || p.length !== 3 || p.some(v => !Number.isFinite(v)))) {
        throw new BrepError('INPUT', '[INVALID_INPUT] partingCurve point array must have >= 2 finite 3D points.');
      }
      return arr;
    }
    const curve = options.partingCurve as Curve;
    if (!curve || typeof curve !== 'object' || !Array.isArray(curve.knots) || !Array.isArray(curve.controlPoints)) {
      throw new BrepError('INPUT', '[INVALID_INPUT] partingCurve must be a 3D point array or NURBS Curve.');
    }
    validateCurve(curve);
    const [t0, t1] = curveDomain(curve);
    const n = 96;
    const pts: Point[] = [];
    for (let i = 0; i <= n; i++) {
      pts.push(evaluateCurve(curve, t0 + ((t1 - t0) * i) / n));
    }
    return pts;
  }
  if (options.partingEdges !== undefined) {
    if (!Array.isArray(options.partingEdges)) {
      throw new BrepError('INPUT', '[INVALID_INPUT] partingEdges must be an array of edge names.');
    }
    if (options.partingEdges.length > 0) {
      const pts: Point[] = [];
      for (const ref of options.partingEdges) {
        if (typeof ref !== 'string') {
          throw new BrepError('INPUT', '[INVALID_INPUT] partingEdges entries must be strings.');
        }
        const ed = brep.edges.find(e => e.name === ref || e.id === ref || stableEdgeName(e) === ref);
        if (!ed) {
          throw new BrepError('INPUT', `[INVALID_INPUT] No parting edge named '${fmtD(ref)}' found on B-rep.`);
        }
        const [t0, t1] = curveDomain(ed.curve);
        const steps = isLineCurve(ed.curve) ? 4 : 24;
        for (let i = 0; i <= steps; i++) {
          pts.push(evaluateCurve(ed.curve, t0 + ((t1 - t0) * i) / steps));
        }
      }
      return pts;
    }
  }
  return null;
}

export function makeRuledSurface(id: string, c0: Curve, c1: Curve): Surface {
  const surf: Surface = {
    kind: 'surface',
    id: safeId(id),
    degreeU: c0.degree,
    degreeV: 1,
    knotsU: [...c0.knots],
    knotsV: [0, 0, 1, 1],
    controlPoints: c0.controlPoints.map((p, i) => [p, c1.controlPoints[i]]),
    weights: c0.weights.map((w, i) => [w, c1.weights[i]]),
  };
  validateSurface(surf);
  return surf;
}

export function makePolylineCurve(id: string, pts: readonly Point[]): Curve {
  if (pts.length === 2) {
    return lineCurve(id, pts[0], pts[1]);
  }
  const n = pts.length;
  const knots: number[] = [0, 0];
  for (let i = 1; i < n - 1; i++) {
    knots.push(i / (n - 1));
  }
  knots.push(1, 1);
  const c: Curve = {
    kind: 'curve',
    id: safeId(id),
    degree: 1,
    knots,
    controlPoints: pts.map(p => [p[0], p[1], p[2]] as Point),
    weights: new Array(n).fill(1),
  };
  validateCurve(c);
  return c;
}

export function makePlanarWallSurface(
  id: string,
  p0: XY,
  t2: XY,
  uMin: number,
  uMax: number,
  zLo: number,
  zHi: number,
  o3: Point,
  e1: Point,
  e2: Point,
  d: Point,
): Surface {
  const p00 = liftTo3D([p0[0] + uMin * t2[0], p0[1] + uMin * t2[1]], zLo, o3, e1, e2, d);
  const p10 = liftTo3D([p0[0] + uMax * t2[0], p0[1] + uMax * t2[1]], zLo, o3, e1, e2, d);
  const p01 = liftTo3D([p0[0] + uMin * t2[0], p0[1] + uMin * t2[1]], zHi, o3, e1, e2, d);
  const p11 = liftTo3D([p0[0] + uMax * t2[0], p0[1] + uMax * t2[1]], zHi, o3, e1, e2, d);
  const surf: Surface = {
    kind: 'surface',
    id: safeId(id),
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[p00, p01], [p10, p11]],
    weights: [[1, 1], [1, 1]],
  };
  validateSurface(surf);
  return surf;
}
