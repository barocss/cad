// Hermite height fit for a planar-face corner with normals in a common hemisphere.
import { bsplineBasisDers, clampedUniformKnots, solveSpdSystem } from '../brep/freeform-surface-utils.js';
import { curveDomain, evaluateCurve, validateSurface } from '../core/math.js';
import { add, cross, dot, scale, sub, unit, addScaled, lenSq, reject3 } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';

interface Boundary {
  readonly curve: Curve;
  readonly adjFaceNormal: (p: Point) => Point;
  /** When the boundary curve lies on an adjacent cylindrical fillet strip, its analytic carrier for exact G2 Hessian matching (#3865). */
  readonly adjCylinder?: { readonly c0: Point; readonly axis: Point; readonly radius: number; readonly sgn: 1 | -1 };
}

type Term = readonly [pole: number, coefficient: number];

interface HeightGraphSample {
  readonly x: number;
  readonly y: number;
  readonly height: number;
  readonly slopeX: number;
  readonly slopeY: number;
  readonly hessXX: number;
  readonly hessXY: number;
  readonly hessYY: number;
  /** Smooth interior taper sin(π*t)^2 so G2 Hessian matches cleanly away from arc/plane junction corners. */
  readonly interiorWeight: number;
  readonly isArc: boolean;
  readonly radiusRatio: number;
  readonly nearJunction: boolean;
  readonly knotCopies: number;
}

export interface CornerHeightGraphFitOptions {
  readonly positionWeight?: number;
  readonly arcPositionBoost?: number;
  readonly junctionPositionBoost?: number;
  readonly arcSlopeScale?: number;
  readonly trimSlopeScale?: number;
  readonly radiusWeightedArcs?: boolean;
  readonly fairnessWeight?: number;
  readonly membraneWeight?: number;
  readonly exteriorMembraneWeight?: number;
  readonly knotQuantileBlend?: number;
  readonly arcKnotCopies?: number;
  readonly denseBoundary?: boolean;
  readonly alignSharpestArc?: boolean;
  readonly g2Curvature?: boolean;
}

function isInsideClosedPolygonUV(u: number, v: number, polygon: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i][0];
    const yi = polygon[i][1];
    const xj = polygon[j][0];
    const yj = polygon[j][1];
    if ((yi > v) !== (yj > v) && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function sampleInterval(samples: readonly HeightGraphSample[], key: 'x' | 'y'): [number, number] {
  let low = Infinity, high = -Infinity;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i][key];
    if (v < low) low = v;
    if (v > high) high = v;
  }
  const span = high - low;
  return [low - 0.025 * span, 1.05 * span];
}

function blendedBoundaryKnots(
  samples: readonly HeightGraphSample[],
  key: 'x' | 'y',
  low: number,
  span: number,
  count: number,
  degree: number,
  quantileBlend: number,
): number[] {
  const values: number[] = [];
  for (const p of samples) {
    const norm = (p[key] - low) / span;
    for (let c = 0; c < p.knotCopies; c++) values.push(norm);
  }
  values.sort((a, b) => a - b);
  const knots = clampedUniformKnots(count, degree);
  for (let i = degree + 1; i < count; i++) {
    const q = knots[i], rank = q * (values.length - 1), j = Math.floor(rank);
    const quantile = values[j] + (rank - j) * (values[j + 1] - values[j]);
    knots[i] = (1 - quantileBlend) * q + quantileBlend * quantile;
  }
  return knots;
}

function addWeightedEquation(
  matrix: Float64Array,
  rhs: Float64Array,
  total: number,
  terms: readonly Term[],
  weight: number,
  value: number,
): void {
  for (const [i, a] of terms) {
    rhs[i] += weight * a * value;
    for (const [j, b] of terms) matrix[i * total + j] += weight * a * b;
  }
}

function basisDerivativeRow(
  knotsU: readonly number[],
  knotsV: readonly number[],
  degree: number,
  count: number,
  u: number,
  v: number,
  du: number,
  dv: number,
): Term[] {
  const bu = bsplineBasisDers(knotsU, degree, count, u, du);
  const bv = bsplineBasisDers(knotsV, degree, count, v, dv);
  const terms: Term[] = [];
  for (let i = 0; i <= degree; i++) {
    for (let j = 0; j <= degree; j++) {
      const pole = (bu.span - degree + i) * count + bv.span - degree + j;
      terms.push([pole, bu.ders[du][i] * bv.ders[dv][j]]);
    }
  }
  return terms;
}

/**
 * The cylinder arcs and planar trims have positive outward normal components along the
 * hemisphere chart normal. Keep their two planar coordinates affine across the carrier and fit
 * only the height. The exact shared edges trim the resulting surface inside its rectangular domain.
 */
export function fitCornerHeightGraph(
  id: string,
  edges: readonly Boundary[],
  normal: Point,
  count: number,
  {
    positionWeight = 1,
    arcPositionBoost = 1,
    junctionPositionBoost = 1,
    arcSlopeScale = 1,
    trimSlopeScale = 1,
    radiusWeightedArcs = false,
    fairnessWeight = 1e-5,
    membraneWeight = 0,
    exteriorMembraneWeight = 0,
    knotQuantileBlend = 0.5,
    arcKnotCopies = 1,
    denseBoundary = false,
    alignSharpestArc = false,
    g2Curvature = false,
  }: CornerHeightGraphFitOptions = {},
): { surface: Surface; parametersOf: (point: Point) => readonly [number, number] } {
  const degree = 3;
  let maxArcRadius = 0;
  for (const cand of edges) {
    if (cand.adjCylinder && cand.adjCylinder.radius > maxArcRadius) {
      maxArcRadius = cand.adjCylinder.radius;
    }
  }
  let anchorEdge = edges[0];
  if (alignSharpestArc) {
    let bestScore = -Infinity;
    for (const cand of edges) {
      if (!cand.adjCylinder) continue;
      const p0 = cand.curve.controlPoints[0];
      const p1 = cand.curve.controlPoints.at(-1)!;
      const arcSweepWeight = Math.max(1e-3, 1 - dot(cand.adjFaceNormal(p0), cand.adjFaceNormal(p1)));
      // Prioritize razor-wedge arcs (`> 120°` normal turn, `1 - cos > 1.5`) over `<= 90°` roof arcs
      // even when the razor edge carries the largest fillet radius (`2.08:1` ratio).
      const sweepFactor = arcSweepWeight > 1.5 ? arcSweepWeight * 4 : arcSweepWeight;
      const score = sweepFactor / Math.max(1e-6, cand.adjCylinder.radius);
      if (score > bestScore + 1e-9) {
        bestScore = score;
        anchorEdge = cand;
      }
    }
  }
  const origin = anchorEdge.curve.controlPoints[0];
  const chord = sub(anchorEdge.curve.controlPoints.at(-1)!, origin);
  const x = unit(reject3(chord, normal));
  const y = cross(normal, x);
  const samples = edges.flatMap(({ curve, adjFaceNormal, adjCylinder }) => {
    const [start, end] = curveDomain(curve);
    const isArc = Boolean(adjCylinder);
    const radiusRatio = adjCylinder && maxArcRadius > 0
      ? Math.min(4, Math.max(1, maxArcRadius / Math.max(1e-6, adjCylinder.radius)))
      : 1;
    const sampleCount = denseBoundary ? 121 : (isArc && arcKnotCopies > 1 ? 91 : 61);
    return Array.from({ length: sampleCount }, (_, i) => {
      const frac = i / (sampleCount - 1);
      const nearJunction = frac <= 0.08 || frac >= 0.92;
      const copies = (isArc ? Math.round(arcKnotCopies * radiusRatio) : 1)
        + (denseBoundary && nearJunction ? 2 : 0);
      const point = evaluateCurve(curve, start + (end - start) * frac);
      const offset = sub(point, origin), adjacent = adjFaceNormal(point);
      const nz = dot(adjacent, normal);
      const slopeX = -dot(adjacent, x) / nz;
      const slopeY = -dot(adjacent, y) / nz;
      let hessXX = 0, hessXY = 0, hessYY = 0;
      if (adjCylinder && Math.abs(nz) > 1e-6) {
        // Exact analytical second derivatives of cylinder height graph z(x, y):
        // F(X) = |P_perp(X - c0)|^2 - R^2 = 0 -> z_ij = -(P_perp(t_i) · P_perp(t_j)) / (r_vec · normal).
        const { axis, radius, sgn } = adjCylinder;
        const perp = (v: Point): Point => reject3(v, axis);
        const rDotN = sgn * radius * nz;
        if (Math.abs(rDotN) > 1e-9) {
          const tX = addScaled(x, normal, slopeX);
          const tY = addScaled(y, normal, slopeY);
          const pX = perp(tX);
          const pY = perp(tY);
          hessXX = -lenSq(pX) / rDotN;
          hessXY = -dot(pX, pY) / rDotN;
          hessYY = -lenSq(pY) / rDotN;
        }
      }
      const sTap = Math.sin(Math.PI * frac);
      return {
        x: dot(offset, x), y: dot(offset, y), height: dot(offset, normal),
        slopeX, slopeY, hessXX, hessXY, hessYY,
        interiorWeight: sTap * sTap,
        isArc,
        radiusRatio,
        nearJunction,
        knotCopies: copies,
      };
    });
  });
  const [xMin, width] = sampleInterval(samples, 'x');
  const [yMin, height] = sampleInterval(samples, 'y');

  // Allocate more resolution where high-curvature circular arcs cluster. Blending each empirical
  // quantile with its uniform station keeps all knot spans strictly positive.
  const knotsU = blendedBoundaryKnots(samples, 'x', xMin, width, count, degree, knotQuantileBlend);
  const knotsV = blendedBoundaryKnots(samples, 'y', yMin, height, count, degree, knotQuantileBlend);

  const total = count * count;
  const matrix = new Float64Array(total * total), rhs = new Float64Array(total);

  // Compare position, slope, and optional G2 curvature errors scaled consistently over one knot span.
  const basePosWeight = g2Curvature ? Math.max(positionWeight, 4) : positionWeight;
  const baseSlopeWeight = 1 / (count - degree) ** 2;
  const curvWeight = 0.004 / (count - degree) ** 4;
  const boundarySupport = new Float64Array(total);
  const polyUV: (readonly [number, number])[] = [];
  for (const p of samples) {
    const u = (p.x - xMin) / width, v = (p.y - yMin) / height;
    polyUV.push([u, v]);
    const rBoost = radiusWeightedArcs && p.isArc ? p.radiusRatio : 1;
    const effPosWeight = basePosWeight * (p.isArc ? arcPositionBoost * rBoost : 1) * (p.nearJunction ? junctionPositionBoost : 1);
    const slopeWeight = baseSlopeWeight * (p.isArc ? arcSlopeScale * rBoost : trimSlopeScale);
    const posTerms = basisDerivativeRow(knotsU, knotsV, degree, count, u, v, 0, 0);
    if (exteriorMembraneWeight > 0) {
      for (const [pole, basisVal] of posTerms) boundarySupport[pole] += basisVal;
    }
    addWeightedEquation(matrix, rhs, total, posTerms, effPosWeight, p.height);
    addWeightedEquation(matrix, rhs, total, basisDerivativeRow(knotsU, knotsV, degree, count, u, v, 1, 0), slopeWeight, p.slopeX * width);
    addWeightedEquation(matrix, rhs, total, basisDerivativeRow(knotsU, knotsV, degree, count, u, v, 0, 1), slopeWeight, p.slopeY * height);
    if (g2Curvature && p.interiorWeight > 1e-3) {
      const cw = curvWeight * p.interiorWeight;
      addWeightedEquation(matrix, rhs, total, basisDerivativeRow(knotsU, knotsV, degree, count, u, v, 2, 0), cw, p.hessXX * width * width);
      addWeightedEquation(matrix, rhs, total, basisDerivativeRow(knotsU, knotsV, degree, count, u, v, 1, 1), 2 * cw, p.hessXY * width * height);
      addWeightedEquation(matrix, rhs, total, basisDerivativeRow(knotsU, knotsV, degree, count, u, v, 0, 2), cw, p.hessYY * height * height);
    }
  }
  const greville = (knots: readonly number[], i: number) => (knots[i + 1] + knots[i + 2] + knots[i + 3]) / degree;
  const unconstrainedExt = new Uint8Array(total);
  if (exteriorMembraneWeight > membraneWeight) {
    for (let i = 0; i < count; i++) {
      const gu = greville(knotsU, i);
      for (let j = 0; j < count; j++) {
        const k = i * count + j;
        if (boundarySupport[k] <= 1e-12 && !isInsideClosedPolygonUV(gu, greville(knotsV, j), polyUV)) {
          unconstrainedExt[k] = 1;
        }
      }
    }
  }
  // Resolve the interior and carrier extension by minimizing second differences (plus optional first-difference
  // membrane damping and strictly unsupported exterior pole damping so untrimmed corners stay bounded).
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < count; j++) {
      const k = i * count + j;
      if (i > 0 && i + 1 < count) addWeightedEquation(matrix, rhs, total, [[k - count, 1], [k, -2], [k + count, 1]], fairnessWeight, 0);
      if (j > 0 && j + 1 < count) addWeightedEquation(matrix, rhs, total, [[k - 1, 1], [k, -2], [k + 1, 1]], fairnessWeight, 0);
      if (i + 1 < count) {
        const mw = unconstrainedExt[k] && unconstrainedExt[k + count]
          ? Math.max(membraneWeight, exteriorMembraneWeight)
          : membraneWeight;
        if (mw > 0) addWeightedEquation(matrix, rhs, total, [[k, 1], [k + count, -1]], mw, 0);
      }
      if (j + 1 < count) {
        const mw = unconstrainedExt[k] && unconstrainedExt[k + 1]
          ? Math.max(membraneWeight, exteriorMembraneWeight)
          : membraneWeight;
        if (mw > 0) addWeightedEquation(matrix, rhs, total, [[k, 1], [k + 1, -1]], mw, 0);
      }
    }
  }

  const heights = solveSpdSystem(matrix, rhs, total);
  const controlPoints = Array.from({ length: count }, (_, i) => Array.from({ length: count }, (_, j) =>
    add(origin, add(scale(x, xMin + width * greville(knotsU, i)),
      addScaled(scale(y, yMin + height * greville(knotsV, j)), normal, heights[i * count + j])))));
  const surface: Surface = {
    id, kind: 'surface', degreeU: degree, degreeV: degree, knotsU, knotsV,
    controlPoints, weights: controlPoints.map(r => r.map(() => 1)),
  };
  validateSurface(surface);
  // Projection along the chart normal leaves the planar coordinates unchanged.
  const parametersOf = (point: Point): readonly [number, number] => {
    const offset = sub(point, origin);
    return [(dot(offset, x) - xMin) / width, (dot(offset, y) - yMin) / height];
  };
  return { surface, parametersOf };
}
