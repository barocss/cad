import { basis } from '../core/math.js';
import { scale, addScaled } from '../core/vec3.js';
import { curvePiece } from '../nurbs/curves/curve-segment.js';
import type { Curve, Point, Surface } from '../types.js';

export type ChartAxis = 'u' | 'v';

/** Contract one basis of a native chart in homogeneous coordinates. Keep the other basis unchanged. */
export function isoCurve(surface: Surface, varying: ChartAxis, at: number, id = 'native-isocurve'): Curve {
  const fixU = varying === 'v';
  const countU = surface.controlPoints.length, countV = surface.controlPoints[0].length;
  const fixed = basis(fixU ? surface.knotsU : surface.knotsV, fixU ? surface.degreeU : surface.degreeV, fixU ? countU : countV, at);
  const controlPoints: Point[] = [], weights: number[] = [];
  const origin: Point = [0, 0, 0];
  for (let j = 0; j < (fixU ? countV : countU); j++) {
    let weight = 0, point = origin;
    for (const [i, value] of fixed.values.entries()) {
      const k = fixed.start + i, u = fixU ? k : j, v = fixU ? j : k;
      const factor = value * surface.weights[u][v];
      weight += factor;
      point = addScaled(point, surface.controlPoints[u][v], factor);
    }
    weights.push(weight);
    controlPoints.push(scale(point, 1 / weight));
  }
  return { kind: 'curve', id, degree: fixU ? surface.degreeV : surface.degreeU,
    knots: fixU ? surface.knotsV : surface.knotsU, controlPoints, weights };
}

/** Normalize the end weights of each quadratic Bezier span. The inverse parameter map is rational linear. */
export function parameterizeQuadraticTrim(
  iso: Curve, varying: ChartAxis, fixed: number, lo: number, hi: number, id: string,
): { edge: Curve; uv: Curve } {
  const original = curvePiece(iso, lo, hi, id), span = hi - lo;
  const normalize = (t: number) => (t - lo) / span;
  const uvPoint = (t: number): Point => varying === 'u' ? [t, fixed, 0] : [fixed, t, 0];
  const edgeWeights = [1], uvWeights = [1], uvPoles = [uvPoint(lo)], uvKnots = [0, 0];
  for (let i = 0; i + 2 < original.weights.length; i += 2) {
    const w0 = original.weights[i], w1 = original.weights[i + 1], w2 = original.weights[i + 2];
    const end = original.knots[i + 3];
    edgeWeights.push(w1 / Math.sqrt(w0 * w2), 1);
    uvWeights.push(uvWeights[uvWeights.length - 1] * Math.sqrt(w0 / w2));
    uvKnots.push(normalize(end));
    uvPoles.push(uvPoint(end));
  }
  uvKnots.push(1);
  const edge = { ...original, knots: original.knots.map(normalize), weights: edgeWeights };
  const uv: Curve = { kind: 'curve', id: 'pcurve', degree: 1, knots: uvKnots, controlPoints: uvPoles, weights: uvWeights };
  return { edge, uv };
}
