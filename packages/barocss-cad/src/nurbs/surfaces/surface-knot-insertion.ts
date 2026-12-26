import { surfaceDomain, evaluateSurface, makeCurve, makeSurface } from '../../core/math.js';
import { insertCurveKnot, insertCurveKnotCoefficientsTrusted } from '../curves/curve-knot-insertion.js';
import type { CurveKnotInsertionProvenance } from '../curves/curve-knot-insertion.js';
import { admitNurbsSurface, compileNurbsObjectsSource, knotSpanSamples as samples, requireCurveValue, requireExactRecord, runLabeledNurbs, safeMidpoint as midpoint, snapshotNurbsData, surfaceGridCount as grid } from '../curves/curve-source.js';
import { copyCadData } from '../../data-copy.js';
import type { Surface, Curve, Model, Point } from '../../types.js';
import { same as sameData } from '../../core/structural-equality.js';
import { dist } from '../../core/vec3.js';

import { isFiniteNum } from '../../core/kernel-ssot-utils.js';

export interface SurfaceKnotInsertionOptions { axis: 'u' | 'v'; knot: number; insertions: number }
export interface SurfaceKnotUnchangedPole {
  originalUIndex: number; originalVIndex: number; refinedUIndex: number; refinedVIndex: number;
}
export interface SurfaceKnotInsertionStrip { fixedPoleIndex: number; curve: CurveKnotInsertionProvenance }
export interface SurfaceKnotInsertionProvenance {
  kind: 'strip-curve-surface-knot-insertion'; surfaceId: string; axis: 'u' | 'v';
  unchangedPoles: SurfaceKnotUnchangedPole[];
  unchangedKnots: { originalKnotIndex: number; refinedKnotIndex: number }[];
  strips: SurfaceKnotInsertionStrip[];
}
export interface SurfaceKnotGridCount { u: number; v: number; total: number }
export interface SurfaceKnotInsertionReport {
  kind: 'surface-knot-insertion'; surfaceId: string; lengthUnit: 'mm'; axis: 'u' | 'v'; knot: number; insertions: number;
  domain: { u: [number, number]; v: [number, number] }; degrees: { u: number; v: number };
  originalGrid: SurfaceKnotGridCount; refinedGrid: SurfaceKnotGridCount; stripCount: number;
  originalMultiplicity: number; refinedMultiplicity: number; unchangedPoleCount: number; generatedPoleCount: number;
  observations: { u: number; v: number; originalPointMM: Point; refinedPointMM: Point; differenceMM: number }[];
  maximumObservedDifferenceMM: number;
  guardedKnots: { original: { u: number[]; v: number[] }; refined: { u: number[]; v: number[] } };
  authority: 'direct-surface-coefficients'; geometricValidity: 'not-certified'; topologyCertified: false; solid: false;
  limits: { maximumGridAxis: 16; maximumPoles: 256; maximumDegree: 3; maximumInsertions: 3;
    authoredIdCharacters: 48; snapshotValues: 4096; snapshotDepth: 8; arrayElements: 64; recordFields: 8; stringCharacters: 128;
    maximumObservations: 128; observationComparisonMM: 1e-7 };
}
export interface SurfaceKnotInsertionResult {
  original: Surface; refined: Surface; source: string; sourceVersion: 0; model: Model;
  provenance: SurfaceKnotInsertionProvenance; report: SurfaceKnotInsertionReport;
}
const LABEL = 'Surface knot insertion';
function check(condition: boolean, detail: string): asserts condition { requireCurveValue(condition, detail, LABEL); }
const snapshot = (input: unknown): unknown => snapshotNurbsData(input, LABEL, 4096, 8);
const record = (input: unknown, fields: string[]): Record<string, unknown> => requireExactRecord(input, fields, LABEL);
const admit = (input: unknown): Surface => admitNurbsSurface(input, LABEL);
function guardKnots(surface: Surface): { u: number[]; v: number[] } {
  const domain = surfaceDomain(surface);
  const guards = (knots: number[], degree: number, d: [number, number]) => [...new Set(knots)].filter(k => k > d[0] && k < d[1] && knots.filter(x => x === k).length >= degree);
  return { u: guards(surface.knotsU, surface.degreeU, domain.u), v: guards(surface.knotsV, surface.degreeV, domain.v) };
}
/** INTERNAL: refine one Surface axis directly via trusted Curve coefficient insertion without Source-0 compilation. */
export function insertSurfaceKnotCoefficientsTrusted(original: Surface, axis: 'u' | 'v', knot: number, insertions: number): Surface {
  const other = axis === 'u' ? 'v' : 'u', domain = surfaceDomain(original), originalGrid = grid(original);
  const selectedKnots = axis === 'u' ? original.knotsU : original.knotsV, degree = axis === 'u' ? original.degreeU : original.degreeV;
  check(isFiniteNum(knot) && knot > domain[axis][0] && knot < domain[axis][1], 'finite strictly interior original-axis knot required');
  check(typeof insertions === 'number' && Number.isInteger(insertions) && insertions >= 1 && insertions <= 3, 'explicit insertion count 1..3 required');
  const originalMultiplicity = selectedKnots.filter(k => k === knot).length;
  check(originalMultiplicity + insertions <= degree, 'final numeric multiplicity must not exceed selected degree');
  check(originalGrid[axis] + insertions <= 16 && (originalGrid[axis] + insertions) * originalGrid[other] <= 256, 'final grid exceeds 16 per axis or 256 poles');
  const strips = Array.from({ length: originalGrid[other] }, (_, fixedPoleIndex) => {
    const controlPoints = axis === 'u' ? original.controlPoints.map(row => row[fixedPoleIndex]) : original.controlPoints[fixedPoleIndex];
    const weights = axis === 'u' ? original.weights.map(row => row[fixedPoleIndex]) : original.weights[fixedPoleIndex];
    const curve: Curve = makeCurve('surface_strip_' + fixedPoleIndex, degree, selectedKnots, controlPoints, weights);
    return insertCurveKnotCoefficientsTrusted(curve, knot, insertions);
  });
  const first = strips[0];
  for (const strip of strips) {
    check(sameData(strip.candidate.knots, first.candidate.knots) && sameData(strip.unchangedKnots, first.unchangedKnots)
      && sameData(strip.unchangedPoles, first.unchangedPoles) && sameData(strip.steps, first.steps), 'strip knot bits/order and insertion maps must agree');
  }
  const countU = originalGrid.u + (axis === 'u' ? insertions : 0), countV = originalGrid.v + (axis === 'v' ? insertions : 0);
  const candidate: Surface = makeSurface(
    original.id,
    original.degreeU,
    original.degreeV,
    copyCadData(axis === 'u' ? first.candidate.knots : original.knotsU),
    copyCadData(axis === 'v' ? first.candidate.knots : original.knotsV),
    Array.from({ length: countU }, (_, u) => Array.from({ length: countV }, (_, v) => copyCadData(axis === 'u' ? strips[v].candidate.controlPoints[u] : strips[u].candidate.controlPoints[v]))),
    Array.from({ length: countU }, (_, u) => Array.from({ length: countV }, (_, v) => axis === 'u' ? strips[v].candidate.weights[u] : strips[u].candidate.weights[v])),
  );
  admit(candidate);
  check(sameData(surfaceDomain(candidate), domain), 'original U/V domain bits must remain');
  return candidate;
}

/** Refine one original Surface axis through the existing rational Curve insertion API. */
export function insertSurfaceKnot(input: Surface, options: SurfaceKnotInsertionOptions): SurfaceKnotInsertionResult {
  return runLabeledNurbs(LABEL, 'invalid original Surface/insertion options', () => {
    const originalData = snapshot(input), optionData = snapshot(options), original = admit(originalData);
    const settings = record(optionData, ['axis', 'knot', 'insertions']);
    check(settings.axis === 'u' || settings.axis === 'v', 'selected axis must be u or v');
    const axis = settings.axis, other = axis === 'u' ? 'v' : 'u', domain = surfaceDomain(original), originalGrid = grid(original);
    const knot = settings.knot, insertions = settings.insertions;
    const selectedKnots = axis === 'u' ? original.knotsU : original.knotsV, degree = axis === 'u' ? original.degreeU : original.degreeV;
    check(isFiniteNum(knot) && knot > domain[axis][0] && knot < domain[axis][1], 'finite strictly interior original-axis knot required');
    check(typeof insertions === 'number' && Number.isInteger(insertions) && insertions >= 1 && insertions <= 3, 'explicit insertion count 1..3 required');
    const originalMultiplicity = selectedKnots.filter(k => k === knot).length;
    check(originalMultiplicity + insertions <= degree, 'final numeric multiplicity must not exceed selected degree');
    check(originalGrid[axis] + insertions <= 16 && (originalGrid[axis] + insertions) * originalGrid[other] <= 256, 'final grid exceeds 16 per axis or 256 poles');
    const strips = Array.from({ length: originalGrid[other] }, (_, fixedPoleIndex) => {
      const controlPoints = axis === 'u' ? original.controlPoints.map(row => row[fixedPoleIndex]) : original.controlPoints[fixedPoleIndex];
      const weights = axis === 'u' ? original.weights.map(row => row[fixedPoleIndex]) : original.weights[fixedPoleIndex];
      const curve: Curve = makeCurve('surface_strip_' + fixedPoleIndex, degree, selectedKnots, controlPoints, weights);
      return { fixedPoleIndex, result: insertCurveKnot(curve, { knot, insertions }) };
    });
    const first = strips[0].result;
    for (const strip of strips) {
      check(sameData(strip.result.refined.knots, first.refined.knots) && sameData(strip.result.provenance.unchangedKnots, first.provenance.unchangedKnots)
        && sameData(strip.result.provenance.unchangedPoles, first.provenance.unchangedPoles) && sameData(strip.result.provenance.steps, first.provenance.steps), 'strip knot bits/order and insertion maps must agree');
    }
    const countU = originalGrid.u + (axis === 'u' ? insertions : 0), countV = originalGrid.v + (axis === 'v' ? insertions : 0);
    const candidate: Surface = makeSurface(original.id, original.degreeU, original.degreeV, copyCadData(axis === 'u' ? first.refined.knots : original.knotsU), copyCadData(axis === 'v' ? first.refined.knots : original.knotsV), Array.from({ length: countU }, (_, u) => Array.from({ length: countV }, (_, v) => copyCadData(axis === 'u' ? strips[v].result.refined.controlPoints[u] : strips[u].result.refined.controlPoints[v]))), Array.from({ length: countU }, (_, u) => Array.from({ length: countV }, (_, v) => axis === 'u' ? strips[v].result.refined.weights[u] : strips[u].result.refined.weights[v])));
    admit(candidate);
    check(sameData(surfaceDomain(candidate), domain), 'original U/V domain bits must remain');
    const { source, model } = compileNurbsObjectsSource(candidate.id, [candidate], LABEL);
    const refined = model.objects[0] as Surface;
    check(sameData(surfaceDomain(refined), domain), 'compiled U/V domain bits must remain');
    const unchangedPoles: SurfaceKnotUnchangedPole[] = strips.flatMap(strip => strip.result.provenance.unchangedPoles.map(m => axis === 'u'
      ? { originalUIndex: m.originalPoleIndex, originalVIndex: strip.fixedPoleIndex, refinedUIndex: m.refinedPoleIndex, refinedVIndex: strip.fixedPoleIndex }
      : { originalUIndex: strip.fixedPoleIndex, originalVIndex: m.originalPoleIndex, refinedUIndex: strip.fixedPoleIndex, refinedVIndex: m.refinedPoleIndex }));
    for (const m of unchangedPoles) check(sameData(original.controlPoints[m.originalUIndex][m.originalVIndex], refined.controlPoints[m.refinedUIndex][m.refinedVIndex])
      && Object.is(original.weights[m.originalUIndex][m.originalVIndex], refined.weights[m.refinedUIndex][m.refinedVIndex]), 'directly unaffected original coefficient bits must remain');
    const refinedKnots = axis === 'u' ? refined.knotsU : refined.knotsV;
    for (const m of first.provenance.unchangedKnots) check(Object.is(selectedKnots[m.originalKnotIndex], refinedKnots[m.refinedKnotIndex]), 'original selected knots must retain bits and order');
    check(sameData(axis === 'u' ? original.knotsV : original.knotsU, axis === 'u' ? refined.knotsV : refined.knotsU), 'nonselected knots must retain bits');
    const selectedSamples = [...new Set([...samples(selectedKnots, domain[axis]), ...samples(refinedKnots, domain[axis])])].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
    const [min, max] = domain[other], mid = midpoint(min, max), perpendicular = mid > min && mid < max ? [min, mid, max] : [min, max];
    check(selectedSamples.length * perpendicular.length <= 128, 'native observation bound exceeded');
    const observations = selectedSamples.flatMap(parameter => perpendicular.map(fixed => {
      const u = axis === 'u' ? parameter : fixed, v = axis === 'u' ? fixed : parameter;
      const originalPointMM = evaluateSurface(original, u, v), refinedPointMM = evaluateSurface(refined, u, v), differenceMM = dist(refinedPointMM, originalPointMM);
      check(Number.isFinite(differenceMM) && differenceMM <= 1e-7, 'local original/refined point observation exceeds 1e-7 mm');
      return { u, v, originalPointMM, refinedPointMM, differenceMM };
    }));
    const refinedGrid = grid(refined);
    return copyCadData({ original, refined, source, sourceVersion: 0, model,
      provenance: { kind: 'strip-curve-surface-knot-insertion', surfaceId: original.id, axis, unchangedPoles, unchangedKnots: first.provenance.unchangedKnots,
        strips: strips.map(strip => ({ fixedPoleIndex: strip.fixedPoleIndex, curve: strip.result.provenance })) },
      report: { kind: 'surface-knot-insertion', surfaceId: original.id, lengthUnit: 'mm', axis, knot, insertions, domain, degrees: { u: original.degreeU, v: original.degreeV }, originalGrid, refinedGrid,
        stripCount: strips.length, originalMultiplicity, refinedMultiplicity: refinedKnots.filter(k => k === knot).length, unchangedPoleCount: unchangedPoles.length, generatedPoleCount: refinedGrid.total - unchangedPoles.length,
        observations, maximumObservedDifferenceMM: Math.max(...observations.map(o => o.differenceMM)), guardedKnots: { original: guardKnots(original), refined: guardKnots(refined) },
        authority: 'direct-surface-coefficients', geometricValidity: 'not-certified', topologyCertified: false, solid: false,
        limits: { maximumGridAxis: 16, maximumPoles: 256, maximumDegree: 3, maximumInsertions: 3, authoredIdCharacters: 48, snapshotValues: 4096, snapshotDepth: 8, arrayElements: 64, recordFields: 8, stringCharacters: 128, maximumObservations: 128, observationComparisonMM: 1e-7 } } });
  });
}
