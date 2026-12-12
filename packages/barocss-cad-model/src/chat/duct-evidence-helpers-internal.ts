import { CadNumericPolicy } from '@barocss/cad';

const LINEAR_TOLERANCE = CadNumericPolicy.linearTolerance;

/** Internal linear-tolerance comparator shared across duct evidence modules. */
export function nearLinearTolerance(a: number, b: number): boolean {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= LINEAR_TOLERANCE;
}
