import { linearToleranceMM, geometryScaleMM } from '../../numeric-policy.js';
import { curveDomain, evaluateCurve, makeCurve } from '../../core/math.js';
import { insertCurveKnot, insertCurveKnotCoefficientsTrusted } from './curve-knot-insertion.js';
import type { CurveKnotInsertionProvenance, CurveKnotUnchangedPole, CurveKnotUnchangedKnot } from './curve-knot-insertion.js';
import { admitNurbsCurve, compileNurbsObjectsSource, isGuardedKnot, knotSpanSamples, requireAsciiId48, requireCurveValue, requireExactRecord, runLabeledNurbs, snapshotNurbsData } from './curve-source.js';
import { copyCadData } from '../../data-copy.js';
import type { Curve, Model, Point } from '../../types.js';
import { same as sameData } from '../../core/structural-equality.js';
import { guardKnots } from './knot-guard.js';
import { dist } from '../../core/vec3.js';

import { isFiniteNum } from '../../core/kernel-ssot-utils.js';

export interface CurveParameterSplitOptions { parameter: number; lowerCurveId: string; upperCurveId: string }
export interface CurveSplitPoleMapping { refinedPoleIndex: number; childPoleIndex: number }
export interface CurveSplitKnotMapping { childKnotIndex: number; refinedKnotIndex: number | null; value: number; origin: 'refined-copy' | 'requested-clamp' }
export interface CurveSplitChildProvenance { side: 'lower' | 'upper'; curveId: string; poleMappings: CurveSplitPoleMapping[]; knots: CurveSplitKnotMapping[] }
export interface CurveSplitRefinementProvenance {
  kind: 'knot-insertion' | 'direct-copy'; insertions: number; operation: CurveKnotInsertionProvenance | null;
  unchangedPoles: CurveKnotUnchangedPole[]; unchangedKnots: CurveKnotUnchangedKnot[];
}
export interface CurveSplitSharedCoefficient { refinedPoleIndex: number; lowerPoleIndex: number; upperPoleIndex: number; point: Point; weight: number }
export interface CurveParameterSplitProvenance {
  kind: 'curve-parameter-split'; sourceCurveId: string; parameter: number; firstRefinedKnotIndex: number;
  refinement: CurveSplitRefinementProvenance; lower: CurveSplitChildProvenance; upper: CurveSplitChildProvenance; shared: CurveSplitSharedCoefficient;
}
export interface CurveParameterSplitReport {
  kind: 'curve-parameter-split'; curveId: string; lengthUnit: 'mm'; parameter: number; degree: number;
  originalMultiplicity: number; requiredInsertions: number; refinedMultiplicity: number;
  poleCounts: { original: number; refined: number; lower: number; upper: number };
  domains: { original: [number, number]; refined: [number, number]; lower: [number, number]; upper: [number, number] };
  cutEndpoints: { requested: number; lower: number; upper: number; negativeZero: { requested: boolean; lower: boolean; upper: boolean } };
  cutKnotGuards: { original: boolean; refined: boolean; lowerEndpoint: boolean; upperEndpoint: boolean };
  guardedKnots: { original: number[]; refined: number[]; lower: number[]; upper: number[] }; derivativeSemantics: 'native-guards-unchanged';
  shared: CurveSplitSharedCoefficient;
  sharedCutPoints: { originalPoint: Point; refinedPoint: Point; lowerPoint: Point; upperPoint: Point; maximumObservedDifference: number };
  observations: { side: 'lower' | 'upper'; curveId: string; parameter: number; originalPoint: Point; refinedPoint: Point; childPoint: Point; originalDifference: number; refinedDifference: number }[];
  maximumObservedDifference: number; authority: 'original-curve-coefficients'; geometricValidity: 'not-certified'; topologyCertified: false; solid: false;
  limits: { maximumPoles: 16; maximumDegree: 3; authoredIdCharacters: 48; snapshotValues: 1024; snapshotDepth: 6;
    arrayElements: 64; recordFields: 8; stringCharacters: 128; maximumObservations: 64; observationComparison: number };
}
export interface CurveParameterSplitResult {
  original: Curve; refined: Curve; lower: Curve; upper: Curve; source: string; sourceVersion: 0; model: Model;
  provenance: CurveParameterSplitProvenance; report: CurveParameterSplitReport;
}
const LABEL = 'Curve parameter split';
function check(condition: boolean, detail: string): asserts condition { requireCurveValue(condition, detail, LABEL); }
const snapshot = (input: unknown): unknown => snapshotNurbsData(input, LABEL, 1024, 6);
const record = (input: unknown, fields: string[]): Record<string, unknown> => requireExactRecord(input, fields, LABEL);
const id = (input: unknown): string => requireAsciiId48(input, LABEL);
const samples = (curve: Curve): number[] => knotSpanSamples(curve.knots, curveDomain(curve));
const admit = (input: unknown): Curve => admitNurbsCurve(input, LABEL);
const guarded = (curve: Curve, parameter: number): boolean => isGuardedKnot(curve.knots, curve.degree, curveDomain(curve), parameter);
/** Observation tolerance of the current split: CadNumericPolicy.linearTolerance of the curve (1e-7 mm within the modeling range). */
let observationTolerance = 1e-7;
function difference(a: Point, b: Point): number {
  const d = dist(a, b); check(Number.isFinite(d) && d <= observationTolerance, 'local native point observation exceeds ' + observationTolerance + ' mm'); return d;
}
/** Pure geometry curve parameter split without Source-0 DSL compilation or observation DTO allocation. */
export function splitCurveAtParameterGeometry(input: Curve, options: CurveParameterSplitOptions): { lower: Curve; upper: Curve } {
  return runLabeledNurbs(LABEL, 'invalid original Curve/split options', () => {
    const originalData = snapshot(input), optionData = snapshot(options), original = admit(originalData);
    const settings = record(optionData, ['parameter', 'lowerCurveId', 'upperCurveId']);
    const parameter = settings.parameter as number, lowerId = id(settings.lowerCurveId), upperId = id(settings.upperCurveId), originalDomain = curveDomain(original);
    check(new Set([original.id, lowerId, upperId]).size === 3, 'original and child Curve IDs must differ');
    check(isFiniteNum(parameter) && parameter > originalDomain[0] && parameter < originalDomain[1], 'finite strictly interior original-domain split parameter required');
    const originalMultiplicity = original.knots.filter(k => k === parameter).length, requiredInsertions = original.degree - originalMultiplicity;
    check(requiredInsertions >= 0 && requiredInsertions <= 3, 'native numeric multiplicity must not exceed degree');
    check(original.controlPoints.length + requiredInsertions <= 16, 'final pole count must not exceed16');
    const refined = requiredInsertions === 0 ? copyCadData(original) : insertCurveKnotCoefficientsTrusted(original, parameter, requiredInsertions).candidate;
    const first = refined.knots.findIndex(k => k === parameter), common = first - 1;
    check(first >= refined.degree + 1 && common >= 1 && common < refined.controlPoints.length - 1 && refined.knots.filter(k => k === parameter).length === refined.degree, 'degree-multiplicity interior cut and shared pole required');
    const buildChild = (side: 'lower' | 'upper', curveId: string): Curve => {
      const offset = side === 'lower' ? 0 : common, count = side === 'lower' ? common + 1 : refined.controlPoints.length - common;
      const knots = side === 'lower'
        ? [...refined.knots.slice(0, first + refined.degree), parameter]
        : [parameter, ...refined.knots.slice(first)];
      const curve: Curve = makeCurve(
        curveId,
        refined.degree,
        knots,
        Array.from({ length: count }, (_, i) => copyCadData(refined.controlPoints[i + offset])),
        Array.from({ length: count }, (_, i) => refined.weights[i + offset]),
      );
      admit(curve);
      return curve;
    };
    return { lower: copyCadData(buildChild('lower', lowerId)), upper: copyCadData(buildChild('upper', upperId)) };
  });
}

/** Two increasing-parameter native Curves through actual original knot refinement. */
export function splitCurveAtParameter(input: Curve, options: CurveParameterSplitOptions): CurveParameterSplitResult {
  return runLabeledNurbs(LABEL, 'invalid original Curve/split options', () => {
    const originalData = snapshot(input), optionData = snapshot(options), original = admit(originalData);
    observationTolerance = linearToleranceMM(geometryScaleMM(original.controlPoints));
    const settings = record(optionData, ['parameter', 'lowerCurveId', 'upperCurveId']);
    const parameter = settings.parameter, lowerId = id(settings.lowerCurveId), upperId = id(settings.upperCurveId), originalDomain = curveDomain(original);
    check(new Set([original.id, lowerId, upperId]).size === 3, 'original and child Curve IDs must differ');
    check(isFiniteNum(parameter) && parameter > originalDomain[0] && parameter < originalDomain[1], 'finite strictly interior original-domain split parameter required');
    const originalMultiplicity = original.knots.filter(k => k === parameter).length, requiredInsertions = original.degree - originalMultiplicity;
    check(requiredInsertions >= 0 && requiredInsertions <= 3, 'native numeric multiplicity must not exceed degree');
    const inserted = requiredInsertions === 0 ? null : insertCurveKnot(original, { knot: parameter, insertions: requiredInsertions });
    const refined = inserted === null ? copyCadData(original) : inserted.refined, refinedDomain = curveDomain(refined), first = refined.knots.findIndex(k => k === parameter), common = first - 1;
    check(sameData(refinedDomain, originalDomain) && refined.id === original.id && refined.degree === original.degree, 'refinement must retain original ID/degree/domain bits');
    check(first >= refined.degree + 1 && common >= 1 && common < refined.controlPoints.length - 1 && refined.knots.filter(k => k === parameter).length === refined.degree, 'degree-multiplicity interior cut and shared pole required');
    const refinement: CurveSplitRefinementProvenance = {
      kind: inserted === null ? 'direct-copy' : 'knot-insertion', insertions: requiredInsertions, operation: inserted?.provenance ?? null,
      unchangedPoles: inserted?.provenance.unchangedPoles ?? original.controlPoints.map((_, i) => ({ originalPoleIndex: i, refinedPoleIndex: i })),
      unchangedKnots: inserted?.provenance.unchangedKnots ?? original.knots.map((_, i) => ({ originalKnotIndex: i, refinedKnotIndex: i })),
    };
    const makeChild = (side: 'lower' | 'upper', curveId: string): { curve: Curve; provenance: CurveSplitChildProvenance } => {
      const offset = side === 'lower' ? 0 : common, count = side === 'lower' ? common + 1 : refined.controlPoints.length - common;
      const knots: CurveSplitKnotMapping[] = side === 'lower'
        ? [...refined.knots.slice(0, first + refined.degree).map((value, i): CurveSplitKnotMapping => ({ childKnotIndex: i, refinedKnotIndex: i, value, origin: 'refined-copy' })), { childKnotIndex: first + refined.degree, refinedKnotIndex: null, value: parameter, origin: 'requested-clamp' }]
        : [{ childKnotIndex: 0, refinedKnotIndex: null, value: parameter, origin: 'requested-clamp' }, ...refined.knots.slice(first).map((value, i): CurveSplitKnotMapping => ({ childKnotIndex: i + 1, refinedKnotIndex: first + i, value, origin: 'refined-copy' }))];
      const poleMappings = Array.from({ length: count }, (_, i) => ({ refinedPoleIndex: i + offset, childPoleIndex: i }));
      const curve: Curve = makeCurve(curveId, refined.degree, knots.map(k => k.value), poleMappings.map(m => copyCadData(refined.controlPoints[m.refinedPoleIndex])), poleMappings.map(m => refined.weights[m.refinedPoleIndex]));
      admit(curve);
      return { curve, provenance: { side, curveId, poleMappings, knots } };
    };
    const stagedLower = makeChild('lower', lowerId), stagedUpper = makeChild('upper', upperId);
    const { source, model } = compileNurbsObjectsSource(original.id, [stagedLower.curve, stagedUpper.curve], LABEL);
    const [lower, upper] = model.objects as Curve[], lowerDomain = curveDomain(lower), upperDomain = curveDomain(upper);
    check(Object.is(lowerDomain[0], originalDomain[0]) && Object.is(upperDomain[1], originalDomain[1]) && lowerDomain[1] === parameter && upperDomain[0] === parameter, 'child domains must partition numeric cut and retain original outer endpoint bits');
    for (const child of [{ curve: lower, provenance: stagedLower.provenance }, { curve: upper, provenance: stagedUpper.provenance }]) {
      for (const m of child.provenance.poleMappings) check(sameData(child.curve.controlPoints[m.childPoleIndex], refined.controlPoints[m.refinedPoleIndex]) && Object.is(child.curve.weights[m.childPoleIndex], refined.weights[m.refinedPoleIndex]), 'direct child pole/weight bits must remain');
      for (const m of child.provenance.knots) check(Object.is(child.curve.knots[m.childKnotIndex], m.refinedKnotIndex === null ? parameter : refined.knots[m.refinedKnotIndex]), 'retained knots and new requested clamp signs must remain');
    }
    const shared: CurveSplitSharedCoefficient = { refinedPoleIndex: common, lowerPoleIndex: common, upperPoleIndex: 0, point: copyCadData(refined.controlPoints[common]), weight: refined.weights[common] };
    check(sameData(lower.controlPoints[common], upper.controlPoints[0]) && Object.is(lower.weights[common], upper.weights[0]), 'shared child pole/weight bits must agree');
    const observations = ([{ side: 'lower' as const, curve: lower }, { side: 'upper' as const, curve: upper }]).flatMap(child => samples(child.curve).map(parameter => {
      const originalPointMM = evaluateCurve(original, parameter), refinedPointMM = evaluateCurve(refined, parameter), childPointMM = evaluateCurve(child.curve, parameter);
      return { side: child.side, curveId: child.curve.id, parameter, originalPoint: originalPointMM, refinedPoint: refinedPointMM, childPoint: childPointMM, originalDifference: difference(originalPointMM, childPointMM), refinedDifference: difference(refinedPointMM, childPointMM) };
    }));
    check(observations.length <= 64, 'native observation bound exceeded');
    const originalPointMM = evaluateCurve(original, parameter), refinedPointMM = evaluateCurve(refined, parameter), lowerPointMM = evaluateCurve(lower, lowerDomain[1]), upperPointMM = evaluateCurve(upper, upperDomain[0]);
    const sharedCutPoints = { originalPoint: originalPointMM, refinedPoint: refinedPointMM, lowerPoint: lowerPointMM, upperPoint: upperPointMM,
      maximumObservedDifference: Math.max(difference(originalPointMM, lowerPointMM), difference(originalPointMM, upperPointMM), difference(refinedPointMM, lowerPointMM), difference(refinedPointMM, upperPointMM), difference(lowerPointMM, upperPointMM)) };
    const guards = (curve: Curve) => guardKnots(curve.knots, curve.degree, ...curveDomain(curve));
    return copyCadData({ original, refined, lower, upper, source, sourceVersion: 0, model,
      provenance: { kind: 'curve-parameter-split', sourceCurveId: original.id, parameter, firstRefinedKnotIndex: first, refinement, lower: stagedLower.provenance, upper: stagedUpper.provenance, shared },
      report: { kind: 'curve-parameter-split', curveId: original.id, lengthUnit: 'mm', parameter, degree: original.degree, originalMultiplicity, requiredInsertions, refinedMultiplicity: refined.degree,
        poleCounts: { original: original.controlPoints.length, refined: refined.controlPoints.length, lower: lower.controlPoints.length, upper: upper.controlPoints.length }, domains: { original: originalDomain, refined: refinedDomain, lower: lowerDomain, upper: upperDomain },
        cutEndpoints: { requested: parameter, lower: lowerDomain[1], upper: upperDomain[0], negativeZero: { requested: Object.is(parameter, -0), lower: Object.is(lowerDomain[1], -0), upper: Object.is(upperDomain[0], -0) } },
        cutKnotGuards: { original: guarded(original, parameter), refined: guarded(refined, parameter), lowerEndpoint: guarded(lower, parameter), upperEndpoint: guarded(upper, parameter) },
        guardedKnots: { original: guards(original), refined: guards(refined), lower: guards(lower), upper: guards(upper) }, derivativeSemantics: 'native-guards-unchanged', shared, sharedCutPoints, observations,
        maximumObservedDifference: Math.max(sharedCutPoints.maximumObservedDifference, ...observations.flatMap(o => [o.originalDifference, o.refinedDifference])), authority: 'original-curve-coefficients',
        geometricValidity: 'not-certified', topologyCertified: false, solid: false,
        limits: { maximumPoles: 16, maximumDegree: 3, authoredIdCharacters: 48, snapshotValues: 1024, snapshotDepth: 6, arrayElements: 64, recordFields: 8, stringCharacters: 128, maximumObservations: 64, observationComparison: observationTolerance } } });
  });
}
