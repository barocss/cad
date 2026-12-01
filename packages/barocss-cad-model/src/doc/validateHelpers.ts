// Shared primitive validation helpers for document recipe validators.
import { CadNumericPolicy, CadPartLimits } from '@barocss/cad';
import { fontSourceError } from './fontSource';

export function textRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function textDimension(value: unknown, parameters: Readonly<Record<string, number>>): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= CadPartLimits.length ? value : null;
  if (!textRecord(value) || Object.keys(value).length !== 1 || typeof value.parameter !== 'string' || !Object.hasOwn(parameters, value.parameter)) return null;
  const resolved = parameters[value.parameter];
  return typeof resolved === 'number' && Number.isFinite(resolved) && Math.abs(resolved) <= CadPartLimits.length ? resolved : null;
}

export function textVector(value: unknown, bound: boolean): value is [number, number, number] {
  if (!Array.isArray(value) || value.length !== 3) return false;
  for (let i = 0; i < 3; i++) if (typeof value[i] !== 'number' || !Number.isFinite(value[i]) || bound && Math.abs(value[i]) > CadPartLimits.length) return false;
  return true;
}

export function textSourceProblem(input: Record<string, unknown>, label: string): string | null {
  if (typeof input.text !== 'string' || input.text.length > 512 || !input.text.trim()) return `${label}: a nonempty printable scalar run of at most 256 scalars is required.`;
  let count = 0;
  for (const scalar of input.text) {
    const code = scalar.codePointAt(0)!;
    if (++count > 256 || code >= 0xd800 && code <= 0xdfff || code < 0x20 || code >= 0x7f && code <= 0x9f) return `${label}: only 1 to 256 printable Unicode scalars are accepted.`;
  }
  const sourceProblem = fontSourceError(input.font);
  if (sourceProblem) return `${label}: ${sourceProblem}`;
  return null;
}

export function textSizingProblem(input: Record<string, unknown>, parameters: Readonly<Record<string, number>>, size: number, label: string): string | null {
  if (typeof input.tolerance !== 'number' || !Number.isFinite(input.tolerance) || input.tolerance < CadNumericPolicy.linearTolerance || input.tolerance > size / 8) return `${label}: tolerance must be at least the CAD linear floor and at most one eighth of the em size.`;
  if (input.tracking !== undefined && textDimension(input.tracking, parameters) === null) return `${label}: tracking must resolve to a finite native length.`;
  return null;
}
