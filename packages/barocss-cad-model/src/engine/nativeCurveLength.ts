import { measureCurveArcLength, validateCurve, type Curve } from '@barocss/cad';
import { nativeCircleOf, type NativeCircle } from './nativeCircle';
import { refusal } from './refusal';
import { len, sub } from './vec3';

function hasValidLinearStructure(curve: Curve): boolean {
  const { degree, controlPoints, weights, knots } = curve;
  if (degree !== 1 || !Array.isArray(controlPoints) || controlPoints.length < 2) return false;
  const count = controlPoints.length;
  if (!Array.isArray(weights) || weights.length !== count) return false;
  if (!Array.isArray(knots) || knots.length !== count + 2) return false;
  for (let i = 0; i < count; i++) {
    const p = controlPoints[i];
    if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)) return false;
    const w = weights[i];
    if (typeof w !== 'number' || !Number.isFinite(w) || !(w > 0)) return false;
  }
  for (let i = 0; i < knots.length; i++) {
    if (typeof knots[i] !== 'number' || !Number.isFinite(knots[i])) return false;
    if (i > 0 && knots[i] < knots[i - 1]) return false;
  }
  const left = knots[1], right = knots[count];
  if (!(right > left)) return false;
  if (knots[0] !== left || knots[count + 1] !== right) return false;
  for (let i = 2; i < count; i++) {
    if (!(knots[i] > left && knots[i] < right)) return false;
  }
  return true;
}

/**
 * Compute exact Euclidean arc length of a native B-rep curve on its full parameter domain:
 * - exact segment / polyline length for degree-1 curves
 * - exact analytic circular arc length (`radius * sum(2 * acos(w_mid / w_0))`) for circular rational quadratic arcs
 * - adaptive 5-point Gauss-Legendre numerical integration via `@barocss/cad` for supported degree 2..5 NURBS curves
 *
 * Refuses explicitly with a typed `BarocssError` if curve geometry is missing, invalid, or unsupported.
 */
export function measureNativeCurveLength(curve: Curve | null | undefined, precomputedCircle?: NativeCircle): number {
  if (!curve || typeof curve !== 'object' || curve.kind !== 'curve') {
    throw refusal('VALUE', 'Edge has no native curve geometry.');
  }
  if (!Number.isInteger(curve.degree) || curve.degree < 1) {
    throw refusal('VALUE', `Edge curve has invalid NURBS degree ${String(curve.degree)}.`);
  }
  if (curve.degree === 1) {
    if (!hasValidLinearStructure(curve)) {
      throw refusal('VALUE', 'Edge linear curve has invalid or non-finite NURBS coefficients.');
    }
    const pts = curve.controlPoints;
    if (pts.length === 2) {
      const d = len(sub(pts[1], pts[0]));
      if (!Number.isFinite(d)) throw refusal('VALUE', 'Edge linear curve length overflowed.');
      return d;
    }
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      if (curve.knots[i + 1] > curve.knots[i]) {
        total += len(sub(pts[i], pts[i - 1]));
      }
    }
    if (!Number.isFinite(total)) throw refusal('VALUE', 'Edge polyline length overflowed.');
    return total;
  }

  const circle = precomputedCircle ?? nativeCircleOf(curve);
  if (circle && Number.isFinite(circle.radius) && circle.radius > 0) {
    const count = (curve.controlPoints.length - 1) / 2;
    const w0 = curve.weights[0];
    let sweep = 0;
    for (let i = 0; i < count; i++) {
      const ratio = curve.weights[2 * i + 1] / w0;
      sweep += 2 * Math.acos(Math.max(-1, Math.min(1, ratio)));
    }
    const arc = circle.radius * sweep;
    if (Number.isFinite(arc) && arc >= 0) return arc;
  }

  if (curve.degree > 5 || !Array.isArray(curve.controlPoints) || curve.controlPoints.length > 64) {
    throw refusal(
      'LIMIT',
      `Exact curve integration does not support degree-${curve.degree} curves with ${Array.isArray(curve.controlPoints) ? curve.controlPoints.length : 0} control points.`,
    );
  }
  try {
    validateCurve(curve);
  } catch (err) {
    throw refusal('VALUE', `Edge curve is invalid: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    const table = measureCurveArcLength(curve, 1e-11);
    if (!Number.isFinite(table.totalLength) || table.totalLength < 0) {
      throw refusal('VALUE', 'Edge curve arc-length integration produced a non-finite result.');
    }
    return table.totalLength;
  } catch (err) {
    if (err instanceof Error && 'code' in err && (err as { code?: unknown }).code === 'VALUE') throw err;
    throw refusal(
      'LIMIT',
      `Exact curve integration failed for edge curve: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** Non-throwing variant for display-mesh metadata population (`bodyMesh`). */
export function tryMeasureNativeCurveLength(curve: Curve | null | undefined, precomputedCircle?: NativeCircle): number | undefined {
  try {
    return measureNativeCurveLength(curve, precomputedCircle);
  } catch {
    return undefined;
  }
}
