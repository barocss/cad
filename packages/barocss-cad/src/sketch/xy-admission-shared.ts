/**
 * Shared internal helpers for `sketch/xy-*numerical-sketch-admission-internal.ts` (Layer 1).
 */

import { ASCII_ID_1_48_RE, hasExactOwnFields, isOwnRecord } from '../core/own-data.js';
import type { XYPoint } from './xy-profile.js';

export type SketchAdmissionCheck<C extends string> = (
  condition: boolean,
  code: C,
  detail: string,
  path?: string,
) => asserts condition;

export function makeSketchRecord<C extends 'INVALID_DOCUMENT' | string>(
  check: SketchAdmissionCheck<C>,
): (value: unknown, fields: string[], path: string) => Record<string, unknown> {
  return (value: unknown, fields: string[], path: string): Record<string, unknown> => {
    check(isOwnRecord(value), 'INVALID_DOCUMENT' as C, 'Own record required', path);
    const data = value as Record<string, unknown>;
    check(hasExactOwnFields(data, fields), 'INVALID_DOCUMENT' as C, 'Exact fields required: ' + fields.join(','), path);
    return data;
  };
}

export function makeSketchIdentifier<C extends 'INVALID_DOCUMENT' | 'LIMIT' | string>(
  check: SketchAdmissionCheck<C>,
): (value: unknown, path: string) => string {
  return (value: unknown, path: string): string => {
    check(typeof value === 'string' && ASCII_ID_1_48_RE.test(value), 'INVALID_DOCUMENT' as C, 'Nonempty ASCII identifier required', path);
    check((value as string).length <= 48, 'LIMIT' as C, 'Identifier exceeds 48 characters', path);
    return value as string;
  };
}

export function makeSketchXY<C extends 'INVALID_DOCUMENT' | 'UNSUPPORTED' | string>(
  check: SketchAdmissionCheck<C>,
): (value: unknown, path: string) => XYPoint {
  return (value: unknown, path: string): XYPoint => {
    check(Array.isArray(value) && value.length === 2 && value.every(n => typeof n === 'number'), 'INVALID_DOCUMENT' as C, 'Two numeric coordinates required', path);
    check((value as number[]).every(n => Math.abs(n) <= 10000), 'UNSUPPORTED' as C, 'Coordinate or dimensionless direction exceeds +/-10000', path);
    return [value[0] as number, value[1] as number];
  };
}

export function makeSketchList<C extends 'INVALID_DOCUMENT' | 'LIMIT' | string>(
  check: SketchAdmissionCheck<C>,
): (value: unknown, min: number, max: number, path: string) => unknown[] {
  return (value: unknown, min: number, max: number, path: string): unknown[] => {
    check(Array.isArray(value), 'INVALID_DOCUMENT' as C, 'Array required', path);
    check((value as unknown[]).length >= min, 'INVALID_DOCUMENT' as C, 'At least ' + min + ' items required', path);
    check((value as unknown[]).length <= max, 'LIMIT' as C, 'At most ' + max + ' items supported', path);
    return value as unknown[];
  };
}
