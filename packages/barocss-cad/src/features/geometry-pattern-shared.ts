/**
 * Shared internal helpers for `features/{circular,linear}-geometry-pattern.ts`
 * and `features/{affine-geometry-transform,multi-section-loft}.ts` (Layer 3).
 */

import { validateCurve, validateSurface } from '../core/math.js';
import { evaluateSurfaceD1, nudgeOffSingularInteriorKnot } from '../core/derivatives.js';
import { kernelRefusal } from '../core/barocss-error.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import type { EvaluatedD1State } from '../core/internal-hygiene.js';
import type { Curve, Surface } from '../types.js';
import type { CodedCheck } from '../core/proof-own-helpers.js';

export type DirectEditFailCode = 'INPUT' | 'PARAMETER' | 'REFERENCE' | 'SELECTION' | 'GEOMETRY' | 'CAPABILITY';
export type DraftFailFn = (code: DirectEditFailCode, detail: string, diagnostic?: KernelDiagnostic) => never;

export function safeEvaluateSurfaceD1(surface: Surface, u: number, v: number) {
  const su = nudgeOffSingularInteriorKnot(surface.knotsU, surface.degreeU, u, surface.degreeU);
  const sv = nudgeOffSingularInteriorKnot(surface.knotsV, surface.degreeV, v, surface.degreeV);
  return evaluateSurfaceD1(surface, su, sv);
}

export function makeNamedLoftEdge(id: string, curve: Curve, a: string, b: string, left: string, right: string) {
  return { id, curve, vertices: [a, b] as [string, string], name: [left, right].sort().join('|') };
}

export function makeDirectEditFail(
  source: string,
): (code: DirectEditFailCode, message: string, diagnostic: KernelDiagnostic) => never {
  return (code: DirectEditFailCode, message: string, diagnostic: KernelDiagnostic): never => {
    throw kernelRefusal(source, code, `[${code}] ${message}`, undefined, diagnostic);
  };
}

export type GeometryParameterSchedule = {
  values: number[];
  gaps: { domain: [number, number]; attemptedParameter: number }[];
};

export function makePatternGeometryAdmitter<C>(
  check: CodedCheck<C>,
  record: (input: unknown, fields: string[], code?: C) => Record<string, unknown>,
  id: (value: unknown, maximum?: number) => string,
  native: <T>(action: () => T, detail: string, context: Record<string, never>, code: C) => T,
  inputCode: C,
): (input: unknown) => Curve | Surface {
  return (input: unknown): Curve | Surface => {
    const data = input as Record<string, unknown>;
    check(Boolean(data && (data.kind === 'curve' || data.kind === 'surface')), inputCode, 'original native Curve/Surface required');
    const original = record(input, data.kind === 'curve'
      ? ['kind', 'id', 'degree', 'knots', 'controlPoints', 'weights']
      : ['kind', 'id', 'degreeU', 'degreeV', 'knotsU', 'knotsV', 'controlPoints', 'weights']) as unknown as Curve | Surface;
    id(original.id);
    native(() => original.kind === 'curve' ? validateCurve(original) : validateSurface(original),
      'actual original native positive clamped validation', {}, inputCode);
    const poles = original.kind === 'curve' ? original.controlPoints : original.controlPoints.flat();
    check(poles.every(point => point.every(value => Math.abs(value) <= 10000)), inputCode, 'original native XYZ within10000mm required');
    const knots = original.kind === 'curve' ? original.knots : [...original.knotsU, ...original.knotsV];
    check(knots.every(value => Math.abs(value) <= 10000), inputCode, 'original native knots within10000 required');
    if (original.kind === 'curve') {
      check(original.degree >= 1 && original.degree <= 5 && original.controlPoints.length >= 2 && original.controlPoints.length <= 64,
        inputCode, 'native degree1..5/poles2..64 Curve required');
    } else {
      check(original.degreeU >= 1 && original.degreeU <= 5 && original.degreeV >= 1 && original.degreeV <= 5
        && original.controlPoints.length >= 2 && original.controlPoints.length <= 16
        && original.controlPoints[0].length >= 2 && original.controlPoints[0].length <= 16
        && poles.length <= 256, inputCode, 'native degree1..5/axes2..16 Surface required');
    }
    return original;
  };
}

export function makePatternScheduleBuilder<C>(
  check: CodedCheck<C>,
  codes: { readonly INPUT: C; readonly REPRESENTABILITY: C; readonly BUDGET: C },
): (knots: number[], degree: number, count: number, maximum: number) => GeometryParameterSchedule {
  return (knots: number[], degree: number, count: number, maximum: number): GeometryParameterSchedule => {
    const domain: [number, number] = [knots[degree], knots[count]];
    check(domain[1] > domain[0] && Number.isFinite(domain[1] - domain[0]), codes.INPUT, 'finite positive original domain required');
    const breaks = [domain[0]];
    for (const knot of knots) if (knot > domain[0] && knot < domain[1] && knot !== breaks[breaks.length - 1]) breaks.push(knot);
    breaks.push(domain[1]);
    const values: number[] = [];
    const gaps: GeometryParameterSchedule['gaps'] = [];
    for (let i = 0; i < breaks.length; i++) {
      values.push(breaks[i]);
      if (i + 1 === breaks.length) continue;
      const middle = breaks[i] + (breaks[i + 1] - breaks[i]) / 2;
      check(Number.isFinite(middle), codes.REPRESENTABILITY, 'finite original sample midpoint required');
      if (middle > breaks[i] && middle < breaks[i + 1]) values.push(middle);
      else gaps.push({ domain: [breaks[i], breaks[i + 1]], attemptedParameter: middle });
    }
    check(values.length <= maximum, codes.BUDGET, 'complete original parameter sample capacity exceeded');
    return { values, gaps };
  };
}

export function makeNativeD1Attempt<C>(
  check: CodedCheck<C>,
  nativeCode: C,
): <T>(action: () => T, refused: (cause: Error) => void) => EvaluatedD1State<T> {
  return <T>(action: () => T, refused: (cause: Error) => void): EvaluatedD1State<T> => {
    try {
      return { status: 'evaluated', value: action() };
    } catch (cause) {
      check(cause instanceof Error, nativeCode, 'actual native D1 refusal must carry an Error');
      refused(cause as Error);
      return { status: 'native-refused', reason: (cause as Error).message.slice(0, 1024), nativeErrorName: (cause as Error).name.slice(0, 128) };
    }
  };
}
