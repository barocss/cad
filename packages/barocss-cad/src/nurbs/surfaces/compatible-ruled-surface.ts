import { sampleCurveBreaksAndMidpoints as samples, makeSectionCurveAdmitter } from '../nurbs-proof-shared.js';
import { makeSmallLabelSnapshot } from '../../core/proof-own-helpers.js';
import { makeLabelAsciiIdValidator, makeLabelOwnRecordValidator } from '../../core/own-data.js';
import { validateSurface, curveDomain, surfaceDomain, evaluateCurve, evaluateSurface } from '../../core/math.js';
import { compileCadModel } from '../../model-compiler.js';
import { curveDecimal, requireCurveValue } from '../curves/curve-source.js';
import { copyCadData } from '../../data-copy.js';
import type { Curve, Surface, Model, Point } from '../../types.js';
import { same as sameData } from '../../core/structural-equality.js';
import { guardKnots } from '../curves/knot-guard.js';

export interface CompatibleRuledSurfaceOptions { surfaceId: string }
export interface CompatibleRuledSurfaceConstruction {
  kind: 'compatible-two-curve-ruled'; firstCurveId: string; secondCurveId: string; surfaceId: string; lengthUnit: 'mm';
  uRole: 'common-section-parameter'; vRole: 'section-interpolation';
  rows: { surfaceRowIndex: number; firstCurveId: string; firstPoleIndex: number; firstColumn: 0; secondCurveId: string; secondPoleIndex: number; secondColumn: 1 }[];
}
export interface CompatibleRuledSurfaceObservation {
  u: number; v: number; firstPointMM: Point; secondPointMM: Point; expectedPointMM: Point; actualPointMM: Point; differenceMM: number;
}
export interface CompatibleRuledSurfaceReport {
  kind: 'compatible-ruled-surface'; firstCurveId: string; secondCurveId: string; surfaceId: string; lengthUnit: 'mm';
  domains: { first: [number, number]; second: [number, number]; surface: { u: [number, number]; v: [number, number] } };
  degrees: { u: number; v: 1 }; controlPointCounts: { u: number; v: 2; total: number };
  observations: CompatibleRuledSurfaceObservation[]; maximumObservedDifferenceMM: number; guardedUKnots: number[]; identicalSectionPoleCoefficients: boolean;
  parameterBoundarySemantics: 'original-extractSurfaceBoundary-convention'; periodic: false; geometricValidity: 'not-certified'; topologyCertified: false; solid: false;
  limits: { maximumSectionPoles: 16; maximumSectionDegree: 3; authoredIdCharacters: 48; snapshotValues: 1024; snapshotDepth: 6; arrayElements: 64; recordFields: 8; stringCharacters: 128; observationComparisonMM: 1e-7 };
}
export interface CompatibleRuledSurfaceResult {
  first: Curve; second: Curve; source: string; sourceVersion: 0; model: Model; surface: Surface;
  construction: CompatibleRuledSurfaceConstruction; report: CompatibleRuledSurfaceReport;
}
const LABEL = 'Compatible ruled surface';
function check(condition: boolean, detail: string): asserts condition { requireCurveValue(condition, detail, LABEL); }
const snapshot = makeSmallLabelSnapshot(check, 1024, 6, 'input exceeds1024 own values/depth6');
const record = makeLabelOwnRecordValidator(check, 'record required', 'exact fields required: ');
const id = makeLabelAsciiIdValidator(check, 'ASCII ID1..48 required');

const admitCurve = makeSectionCurveAdmitter(record, id, check);
/** Two original compatible section bases, no resampling or compatibility repair. */
export function buildCompatibleRuledSurface(firstInput: Curve, secondInput: Curve, options: CompatibleRuledSurfaceOptions): CompatibleRuledSurfaceResult {
  try {
    // Complete owned snapshots precede any native validation or construction.
    const firstData = snapshot(firstInput), secondData = snapshot(secondInput), settingsData = snapshot(options);
    const first = admitCurve(firstData), second = admitCurve(secondData), settings = record(settingsData, ['surfaceId']), surfaceId = id(settings.surfaceId);
    check(new Set([first.id, second.id, surfaceId]).size === 3, 'first/second/surface IDs must be distinct');
    check(first.degree === second.degree && first.controlPoints.length === second.controlPoints.length && sameData(first.knots, second.knots) && sameData(first.weights, second.weights), 'exact degree/pole-count/Object.is knot/weight compatibility required');
    const surface: Surface = { kind: 'surface', id: surfaceId, degreeU: first.degree, degreeV: 1, knotsU: [...first.knots], knotsV: [0, 0, 1, 1],
      controlPoints: first.controlPoints.map((p, i) => [copyCadData(p), copyCadData(second.controlPoints[i])]),
      weights: first.weights.map((w, i) => [w, second.weights[i]]) };
    validateSurface(surface);
    const decimal = (n: number) => curveDecimal(n, LABEL), list = (values: number[]) => '[' + values.map(decimal).join(',') + ']';
    const poles = (points: Point[]) => '[' + points.map(list).join(',') + ']';
    const curveSource = (c: Curve) => '@curve #' + c.id + ' { type:nurbs; degree:' + decimal(c.degree) + '; knots:' + list(c.knots) + '; control-points:' + poles(c.controlPoints) + '; weights:' + list(c.weights) + '; } ';
    const source = '@model ' + surfaceId + ' { version:0; length-unit:mm; ' + curveSource(first) + curveSource(second) + '@surface #' + surfaceId + ' { type:nurbs; degree-u:' + decimal(surface.degreeU) + '; degree-v:1; knots-u:' + list(surface.knotsU) + '; knots-v:' + list(surface.knotsV) + '; control-points:[' + surface.controlPoints.map(poles).join(',') + ']; weights:[' + surface.weights.map(list).join(',') + ']; } }\n';
    check(source.length <= 262144, 'generated source exceeds compiler bound');
    const compiled = compileCadModel(source, { sourceVersion: 0 });
    check(compiled.ok, 'actual source0 compilation required' + (compiled.ok ? '' : ': ' + compiled.diagnostics.map(d => d.message).join('; ')));
    const expected: Model = { name: surfaceId, version: 0, lengthUnit: 'mm', objects: [first, second, surface] };
    check(sameData(compiled.model, expected), 'actual source0 must preserve complete native coefficients/IDs/order/knots/weights/signed zero');
    const adoptedFirst = compiled.model.objects[0] as Curve, adoptedSecond = compiled.model.objects[1] as Curve, adoptedSurface = compiled.model.objects[2] as Surface;
    const observations: CompatibleRuledSurfaceObservation[] = [];
    for (const u of samples(adoptedFirst)) for (const v of [0, 0.5, 1]) {
      const firstPointMM = evaluateCurve(adoptedFirst, u), secondPointMM = evaluateCurve(adoptedSecond, u);
      const expectedPointMM = firstPointMM.map((n, i) => (1 - v) * n + v * secondPointMM[i]) as Point, actualPointMM = evaluateSurface(adoptedSurface, u, v);
      const differenceMM = Math.hypot(...actualPointMM.map((n, i) => n - expectedPointMM[i]));
      check(Number.isFinite(differenceMM) && differenceMM <= 1e-7, 'local original section/blend observation exceeds1e-7mm');
      observations.push({ u, v, firstPointMM, secondPointMM, expectedPointMM, actualPointMM, differenceMM });
    }
    const firstDomain = curveDomain(adoptedFirst), domains = { first: firstDomain, second: curveDomain(adoptedSecond), surface: surfaceDomain(adoptedSurface) };
    return copyCadData({ first: adoptedFirst, second: adoptedSecond, source, sourceVersion: 0, model: compiled.model, surface: adoptedSurface,
      construction: { kind: 'compatible-two-curve-ruled', firstCurveId: first.id, secondCurveId: second.id, surfaceId, lengthUnit: 'mm', uRole: 'common-section-parameter', vRole: 'section-interpolation',
        rows: first.controlPoints.map((_, i) => ({ surfaceRowIndex: i, firstCurveId: first.id, firstPoleIndex: i, firstColumn: 0, secondCurveId: second.id, secondPoleIndex: i, secondColumn: 1 })) },
      report: { kind: 'compatible-ruled-surface', firstCurveId: first.id, secondCurveId: second.id, surfaceId, lengthUnit: 'mm', domains,
        degrees: { u: first.degree, v: 1 }, controlPointCounts: { u: first.controlPoints.length, v: 2, total: first.controlPoints.length * 2 }, observations,
        maximumObservedDifferenceMM: Math.max(...observations.map(o => o.differenceMM)), guardedUKnots: guardKnots(adoptedFirst.knots, adoptedFirst.degree, ...firstDomain),
        identicalSectionPoleCoefficients: sameData(adoptedFirst.controlPoints, adoptedSecond.controlPoints), parameterBoundarySemantics: 'original-extractSurfaceBoundary-convention',
        periodic: false, geometricValidity: 'not-certified', topologyCertified: false, solid: false,
        limits: { maximumSectionPoles: 16, maximumSectionDegree: 3, authoredIdCharacters: 48, snapshotValues: 1024, snapshotDepth: 6, arrayElements: 64, recordFields: 8, stringCharacters: 128, observationComparisonMM: 1e-7 } } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'invalid original sections/options';
    throw new Error((message.startsWith(LABEL) ? message : LABEL + ': ' + message).slice(0, 1024), { cause: error });
  }
}
