import { preflightExtrusion } from './extrusion-validation.js';
import type { Curve, Point, Surface } from '../types.js';
import { add, clone3 } from './vec3.js';

import { makeSurface } from './math.js';

export interface ExtrusionOptions { id: string; vector: Point }

/**
 * Construct an open rational surface S(u,v) = C(u) + vD, v in [0,1].
 * Output poles use binary64 addition. This operation supplies no caps, solid
 * topology or regularity certificate; a folded/singular surface can fail preview.
 */
export function extrudeCurve(curve: Curve, options: ExtrusionOptions): Surface {
  const { id, vector } = preflightExtrusion(curve, options);
  return makeSurface(id, curve.degree, 1, [...curve.knots], [0, 0, 1, 1], curve.controlPoints.map((point): Point[] => [
      clone3(point),
      add(point, vector),
    ]), curve.weights.map((weight) => [weight, weight]));
}
