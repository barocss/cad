import { dimToExprString, isValidDimExpr, resolveDim, type Dim } from '@barocss/cad-model/doc';

export const OFFSET_MAGNITUDE_ERROR = 'Enter a positive distance in mm. Choose In or Out for the direction.';
export const OFFSET_INSTANCES_ERROR = 'Instances must be a whole number from 1 to 64 (or a valid parameter expression).';

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/** UI magnitude only. The native offset API still accepts signed distances. */
export function parseOffsetMagnitude(raw: string): number | null {
  if (!raw.trim()) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function offsetRecoveryMessage(message: string): string {
  return /smaller|reduce/i.test(message) ? message : `${message} Reduce Offset distance and try again.`;
}

/** No application callback runs for invalid magnitude text. */
export function applyOffsetMagnitude(raw: string, direction: 'in' | 'out', apply: (signed: number) => string | undefined): string | undefined {
  const value = parseOffsetMagnitude(raw);
  return value === null ? OFFSET_MAGNITUDE_ERROR : apply(direction === 'in' ? -value : value);
}

/** Parses either a literal positive mm distance, parameter identifier, or arithmetic `Dim` expression. */
export function parseOffsetMagnitudeOrExpr(
  raw: string,
  parameters: Readonly<Record<string, number>> = {},
): { dim: Dim; value: number } | { error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { error: OFFSET_MAGNITUDE_ERROR };
  if (NUMBER_RE.test(trimmed)) {
    const value = Number(trimmed);
    return Number.isFinite(value) && value > 0 ? { dim: value, value } : { error: OFFSET_MAGNITUDE_ERROR };
  }
  if (IDENT_RE.test(trimmed)) {
    if (!Object.hasOwn(parameters, trimmed)) {
      return { error: `Unknown parameter “${trimmed}”. Define it in Parameters or enter a number.` };
    }
    const value = parameters[trimmed];
    return Number.isFinite(value) && value > 0
      ? { dim: { parameter: trimmed }, value }
      : { error: `Parameter “${trimmed}” must evaluate to a distance greater than zero.` };
  }
  if (!isValidDimExpr(trimmed)) return { error: OFFSET_MAGNITUDE_ERROR };
  const value = resolveDim({ expr: trimmed }, parameters);
  if (value === null || !Number.isFinite(value)) {
    return { error: `Expression “${trimmed}” could not be evaluated (check parameter names and syntax).` };
  }
  if (value <= 0) return { error: OFFSET_MAGNITUDE_ERROR };
  return { dim: { expr: trimmed }, value };
}

/** Parses an instance count (`1..64`) from a whole number, parameter identifier, or arithmetic `Dim` expression. */
export function parseOffsetInstancesOrExpr(
  raw: string,
  parameters: Readonly<Record<string, number>> = {},
): { dim: Dim; value: number } | { error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { dim: 1, value: 1 };
  if (NUMBER_RE.test(trimmed)) {
    const n = Number(trimmed);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 64) return { error: OFFSET_INSTANCES_ERROR };
    return { dim: n, value: n };
  }
  if (IDENT_RE.test(trimmed)) {
    if (!Object.hasOwn(parameters, trimmed)) {
      return { error: `Unknown parameter “${trimmed}” for Instances.` };
    }
    const n = parameters[trimmed];
    const rounded = Math.round(n);
    if (!Number.isFinite(n) || Math.abs(n - rounded) > 1e-9 || rounded < 1 || rounded > 64) {
      return { error: OFFSET_INSTANCES_ERROR };
    }
    return { dim: { parameter: trimmed }, value: rounded };
  }
  if (!isValidDimExpr(trimmed)) return { error: OFFSET_INSTANCES_ERROR };
  const resolved = resolveDim({ expr: trimmed }, parameters);
  if (resolved === null || !Number.isFinite(resolved)) {
    return { error: `Expression “${trimmed}” could not be evaluated for Instances.` };
  }
  const rounded = Math.round(resolved);
  if (Math.abs(resolved - rounded) > 1e-9 || rounded < 1 || rounded > 64) {
    return { error: OFFSET_INSTANCES_ERROR };
  }
  return { dim: { expr: trimmed }, value: rounded };
}

/** Renders a `Dim` cleanly as an editable formula/numeric string. */
export function formatSketchOffsetDimValue(dim: Dim | undefined, fallback = '1'): string {
  if (dim === undefined) return fallback;
  if (typeof dim === 'number') return String(dim);
  return dimToExprString(dim);
}
