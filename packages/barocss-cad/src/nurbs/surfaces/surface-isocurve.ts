import { basis, validateCurve, surfaceDomain, curveDomain, evaluateSurface, evaluateCurve, makeCurve } from '../../core/math.js';
import { admitNurbsSurface, compileCurveSource, isGuardedKnot as guarded, knotSpanSamples as samples, requireAsciiId48, requireCurveValue, requireExactRecord, runLabeledNurbs, snapshotNurbsData } from '../curves/curve-source.js';
import { copyCadData, copyNumberArray, copyPoint3 } from '../../data-copy.js';
import type { Surface, Curve, Model, Point } from '../../types.js';
import { same as sameData } from '../../core/structural-equality.js';
import { dist } from '../../core/vec3.js';

import { isFiniteNum } from '../../core/kernel-ssot-utils.js';

export interface SurfaceIsoCurveOptions { fixedAxis: 'u' | 'v'; parameter: number; curveId: string }
export interface SurfaceIsoCurveBasis { start: number; poleIndices: number[]; values: number[] }
export interface SurfaceIsoCurveContribution {
  sourceUIndex: number; sourceVIndex: number; basisValue: number; factor: number; weightedPoint: Point;
}
export interface SurfaceIsoCurvePole {
  curvePoleIndex: number; construction: 'endpoint-direct-copy' | 'homogeneous-contraction';
  endpointSourcePole: { uIndex: number; vIndex: number } | null;
  homogeneous: [number, number, number, number]; point: Point; weight: number;
  contributions: SurfaceIsoCurveContribution[];
}
export interface SurfaceIsoCurveProvenance {
  kind: 'surface-parameter-isocurve'; sourceSurfaceId: string; curveId: string; fixedAxis: 'u' | 'v'; varyingAxis: 'u' | 'v';
  parameter: number; fixedDomain: [number, number]; varyingDomain: [number, number];
  endpoint: 'min' | 'max' | null; basis: SurfaceIsoCurveBasis; poles: SurfaceIsoCurvePole[];
}
export interface SurfaceIsoCurveReport {
  kind: 'surface-isocurve'; surfaceId: string; curveId: string; lengthUnit: 'mm'; fixedAxis: 'u' | 'v'; varyingAxis: 'u' | 'v';
  parameter: number; fixedDomain: [number, number]; varying: { degree: number; knots: number[]; domain: [number, number]; controlPointCount: number };
  endpointDirectCopy: boolean; basis: SurfaceIsoCurveBasis; construction: SurfaceIsoCurvePole[];
  guardedFixedParameter: boolean; guardedVaryingKnots: number[]; derivativeSemantics: 'native-guards-unchanged';
  observations: { varyingParameter: number; u: number; v: number; surfacePoint: Point; curvePoint: Point; difference: number }[];
  maximumObservedDifference: number; authority: 'original-surface-coefficients'; geometricValidity: 'not-certified'; topologyCertified: false; solid: false;
  limits: { maximumGridAxis: 16; maximumPoles: 256; maximumDegree: 3; authoredIdCharacters: 48;
    snapshotValues: 4096; snapshotDepth: 8; arrayElements: 64; recordFields: 8; stringCharacters: 128; maximumObservations: 32; observationComparison: 1e-7 };
}
export interface SurfaceIsoCurveResult {
  original: Surface; curve: Curve; source: string; sourceVersion: 0; model: Model; provenance: SurfaceIsoCurveProvenance; report: SurfaceIsoCurveReport;
}
const LABEL = 'Surface iso-Curve';
function check(condition: boolean, detail: string): asserts condition { requireCurveValue(condition, detail, LABEL); }
const snapshot = (input: unknown): unknown => snapshotNurbsData(input, LABEL, 4096, 8);
const record = (input: unknown, fields: string[]): Record<string, unknown> => requireExactRecord(input, fields, LABEL);
const id = (input: unknown): string => requireAsciiId48(input, LABEL);
const admit = (input: unknown): Surface => admitNurbsSurface(input, LABEL);
function finite(n: number): number { check(Number.isFinite(n), 'homogeneous construction must be finite'); return n; }
function computeSurfaceIsoCurve(input: Surface, options: SurfaceIsoCurveOptions) {
  const originalData = snapshot(input), optionData = snapshot(options), original = admit(originalData);
  const settings = record(optionData, ['fixedAxis', 'parameter', 'curveId']);
  check(settings.fixedAxis === 'u' || settings.fixedAxis === 'v', 'fixed axis must be u or v');
  const fixedAxis: 'u' | 'v' = settings.fixedAxis, varyingAxis: 'u' | 'v' = fixedAxis === 'u' ? 'v' : 'u', parameter = settings.parameter as number, curveId = id(settings.curveId);
  check(curveId !== original.id, 'Surface and Curve IDs must differ');
  const domain = surfaceDomain(original), fixedDomain = domain[fixedAxis], varyingDomain = domain[varyingAxis];
  check(isFiniteNum(parameter) && parameter >= fixedDomain[0] && parameter <= fixedDomain[1], 'finite parameter inside inclusive original fixed domain required');
  const fixedKnots = fixedAxis === 'u' ? original.knotsU : original.knotsV, fixedDegree = fixedAxis === 'u' ? original.degreeU : original.degreeV;
  const varyingKnots = varyingAxis === 'u' ? original.knotsU : original.knotsV, varyingDegree = varyingAxis === 'u' ? original.degreeU : original.degreeV;
  const countU = original.controlPoints.length, countV = original.controlPoints[0].length, fixedCount = fixedAxis === 'u' ? countU : countV, varyingCount = varyingAxis === 'u' ? countU : countV;
  const local = basis(fixedKnots, fixedDegree, fixedCount, parameter);
  check(local.values.every(Number.isFinite) && Number.isInteger(local.start) && local.start >= 0 && local.start + local.values.length <= fixedCount, 'native fixed basis indices and values required');
  const usedBasis: SurfaceIsoCurveBasis = { start: local.start, poleIndices: local.values.map((_, i) => local.start + i), values: local.values };
  const endpoint: 'min' | 'max' | null = parameter === fixedDomain[0] ? 'min' : parameter === fixedDomain[1] ? 'max' : null;
  const poles: SurfaceIsoCurvePole[] = Array.from({ length: varyingCount }, (_, curvePoleIndex): SurfaceIsoCurvePole => {
    if (endpoint !== null) {
      const fixed = endpoint === 'min' ? 0 : fixedCount - 1, uIndex = fixedAxis === 'u' ? fixed : curvePoleIndex, vIndex = fixedAxis === 'u' ? curvePoleIndex : fixed;
      const point = copyCadData(original.controlPoints[uIndex][vIndex]), weight = original.weights[uIndex][vIndex], weightedPoint = point.map(n => finite(n * weight)) as Point;
      return { curvePoleIndex, construction: 'endpoint-direct-copy', endpointSourcePole: { uIndex, vIndex }, homogeneous: [...weightedPoint, weight], point: point, weight,
        contributions: [{ sourceUIndex: uIndex, sourceVIndex: vIndex, basisValue: 1, factor: weight, weightedPoint: weightedPoint }] };
    }
    const homogeneous: [number, number, number, number] = [0, 0, 0, 0];
    const contributions = local.values.map((basisValue, i) => {
      const fixed = local.start + i, sourceUIndex = fixedAxis === 'u' ? fixed : curvePoleIndex, sourceVIndex = fixedAxis === 'u' ? curvePoleIndex : fixed;
      const factor = finite(basisValue * original.weights[sourceUIndex][sourceVIndex]), point = original.controlPoints[sourceUIndex][sourceVIndex];
      const weightedPoint = point.map(n => finite(factor * n)) as Point;
      for (let axis = 0; axis < 3; axis++) homogeneous[axis] = finite(homogeneous[axis] + weightedPoint[axis]);
      homogeneous[3] = finite(homogeneous[3] + factor);
      return { sourceUIndex, sourceVIndex, basisValue, factor, weightedPoint: weightedPoint };
    });
    const weight = homogeneous[3]; check(weight > 0, 'positive finite contracted denominator required');
    const point = [finite(homogeneous[0] / weight), finite(homogeneous[1] / weight), finite(homogeneous[2] / weight)] as Point;
    return { curvePoleIndex, construction: 'homogeneous-contraction', endpointSourcePole: null, homogeneous, point: point, weight, contributions };
  });
  const candidate: Curve = makeCurve(curveId, varyingDegree, copyCadData(varyingKnots), poles.map(p => p.point), poles.map(p => p.weight));
  validateCurve(candidate);
  check(candidate.controlPoints.every(p => p.every(n => Math.abs(n) <= 10000)), 'generated Cartesian coefficients exceed native family range');
  check(sameData(curveDomain(candidate), varyingDomain), 'original varying domain bits must remain');
  return { original, curveId, fixedAxis, varyingAxis, parameter, fixedDomain, varyingDomain, fixedKnots, fixedDegree, varyingKnots, varyingDegree, endpoint, usedBasis, poles, candidate };
}

/** Pure geometry extraction without Source-0 DSL compilation or observation DTO allocation. */
export function extractSurfaceIsoCurveGeometry(input: Surface, options: SurfaceIsoCurveOptions): Curve {
  return runLabeledNurbs(LABEL, 'invalid original Surface/iso-Curve options', () =>
    computeSurfaceIsoCurve(input, options).candidate);
}

/**
 * Extracts all four natural boundary curves `[v=v0, u=u1, v=v1, u=u0]` of an admitted rational Surface
 * in a single `snapshot` + `admit` pass without allocating discarded per-pole provenance DTOs (#5155).
 */
export function extractSurfaceNaturalBoundaryCurves(
  input: Surface,
  curveIds: readonly [string, string, string, string],
): [Curve, Curve, Curve, Curve] {
  return runLabeledNurbs(LABEL, 'invalid original Surface/iso-Curve options', () => {
    const original = admit(snapshot(input));
    const cid0 = id(curveIds[0]), cid1 = id(curveIds[1]), cid2 = id(curveIds[2]), cid3 = id(curveIds[3]);
    check(
      cid0 !== original.id && cid1 !== original.id && cid2 !== original.id && cid3 !== original.id,
      'Surface and Curve IDs must differ',
    );
    const domain = surfaceDomain(original);
    const [u0, u1] = domain.u, [v0, v1] = domain.v;
    const cp = original.controlPoints, wt = original.weights;
    const countU = cp.length, countV = cp[0].length;
    for (const [knots, deg, cnt, p] of [
      [original.knotsV, original.degreeV, countV, v0],
      [original.knotsU, original.degreeU, countU, u1],
      [original.knotsV, original.degreeV, countV, v1],
      [original.knotsU, original.degreeU, countU, u0],
    ] as const) {
      const local = basis(knots, deg, cnt, p);
      check(
        local.values.every(Number.isFinite) && Number.isInteger(local.start) && local.start >= 0 && local.start + local.values.length <= cnt,
        'native fixed basis indices and values required',
      );
    }
    const buildVFixed = (vIdx: number, cid: string): Curve => {
      const pts: Point[] = new Array(countU);
      const ws: number[] = new Array(countU);
      for (let ui = 0; ui < countU; ui++) {
        const pt = copyPoint3(cp[ui][vIdx]), w = wt[ui][vIdx];
        finite(pt[0] * w); finite(pt[1] * w); finite(pt[2] * w);
        pts[ui] = pt;
        ws[ui] = w;
      }
      const c = makeCurve(cid, original.degreeU, copyNumberArray(original.knotsU), pts, ws);
      validateCurve(c);
      return c;
    };
    const buildUFixed = (uIdx: number, cid: string): Curve => {
      const rowCp = cp[uIdx], rowWt = wt[uIdx];
      const pts: Point[] = new Array(countV);
      const ws: number[] = new Array(countV);
      for (let vi = 0; vi < countV; vi++) {
        const pt = copyPoint3(rowCp[vi]), w = rowWt[vi];
        finite(pt[0] * w); finite(pt[1] * w); finite(pt[2] * w);
        pts[vi] = pt;
        ws[vi] = w;
      }
      const c = makeCurve(cid, original.degreeV, copyNumberArray(original.knotsV), pts, ws);
      validateCurve(c);
      return c;
    };
    return [
      buildVFixed(0, cid0),
      buildUFixed(countU - 1, cid1),
      buildVFixed(countV - 1, cid2),
      buildUFixed(0, cid3),
    ];
  });
}

/** Native increasing-parameter Curve from an original rational Surface at fixed U or V. */
export function extractSurfaceIsoCurve(input: Surface, options: SurfaceIsoCurveOptions): SurfaceIsoCurveResult {
  return runLabeledNurbs(LABEL, 'invalid original Surface/iso-Curve options', () => {
    const { original, curveId, fixedAxis, varyingAxis, parameter, fixedDomain, varyingDomain, fixedKnots, fixedDegree, varyingKnots, varyingDegree, endpoint, usedBasis, poles, candidate } = computeSurfaceIsoCurve(input, options);
    const compiled = compileCurveSource(candidate.id, candidate.degree, candidate.controlPoints, candidate.knots, candidate.weights, LABEL);
    const expected: Model = { name: 'profile', version: 0, lengthUnit: 'mm', objects: [candidate] };
    check(sameData(compiled.model, expected) && sameData(curveDomain(compiled.curve), varyingDomain), 'actual source0 must preserve complete Curve/Model/degree/knot/domain/coefficient bits');
    const curve = compiled.curve, parameters = samples(curve.knots, varyingDomain);
    check(parameters.length <= 32, 'native observation bound exceeded');
    const observations = parameters.map(varyingParameter => {
      const u = fixedAxis === 'u' ? parameter : varyingParameter, v = fixedAxis === 'u' ? varyingParameter : parameter;
      const surfacePoint = evaluateSurface(original, u, v), curvePoint = evaluateCurve(curve, varyingParameter), difference = dist(curvePoint, surfacePoint);
      check(Number.isFinite(difference) && difference <= 1e-7, 'local Surface/Curve point observation exceeds 1e-7 mm');
      return { varyingParameter, u, v, surfacePoint: surfacePoint, curvePoint: curvePoint, difference: difference };
    });
    return copyCadData({ original, curve, source: compiled.source, sourceVersion: 0, model: compiled.model,
      provenance: { kind: 'surface-parameter-isocurve', sourceSurfaceId: original.id, curveId, fixedAxis, varyingAxis, parameter, fixedDomain, varyingDomain, endpoint, basis: usedBasis, poles },
      report: { kind: 'surface-isocurve', surfaceId: original.id, curveId, lengthUnit: 'mm', fixedAxis, varyingAxis, parameter, fixedDomain,
        varying: { degree: curve.degree, knots: curve.knots, domain: varyingDomain, controlPointCount: curve.controlPoints.length }, endpointDirectCopy: endpoint !== null, basis: usedBasis, construction: poles,
        guardedFixedParameter: guarded(fixedKnots, fixedDegree, fixedDomain, parameter), guardedVaryingKnots: [...new Set(varyingKnots)].filter(k => guarded(varyingKnots, varyingDegree, varyingDomain, k)),
        derivativeSemantics: 'native-guards-unchanged', observations, maximumObservedDifference: Math.max(...observations.map(o => o.difference)), authority: 'original-surface-coefficients',
        geometricValidity: 'not-certified', topologyCertified: false, solid: false,
        limits: { maximumGridAxis: 16, maximumPoles: 256, maximumDegree: 3, authoredIdCharacters: 48, snapshotValues: 4096, snapshotDepth: 8, arrayElements: 64, recordFields: 8, stringCharacters: 128, maximumObservations: 32, observationComparison: 1e-7 } } });
  });
}
