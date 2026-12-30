/**
 * Shared internal helpers for `intersect/own-*.ts` and `own-convex-planar-face.ts`
 * proof/clip modules (Layer 1).
 */

import { isDeepSame as same } from '../core/internal-hygiene.js';
import { validateCurve, curveDomain } from '../core/math.js';
import { evaluateCurveD1 } from '../core/derivatives.js';
import type { CurveD1Result, SurfaceD1Result } from '../core/derivatives.js';
import { splitCurveAtParameter } from '../nurbs/curves/curve-parameter-split.js';
import type { CurveParameterSplitProvenance } from '../nurbs/curves/curve-parameter-split.js';
import { compileCadModel } from '../model-compiler.js';
import { curveDecimal } from '../nurbs/curves/curve-source.js';
import { copyCadData } from '../data-copy.js';
import type { Curve, Model, Point, Surface } from '../types.js';
import type { LabelAssert } from '../core/own-data.js';
import type { SimpleD1State } from '../core/internal-hygiene.js';

export interface AffinePlaneAxesShape {
  originMM: Point;
  uDirectionMM: Point;
  vDirectionMM: Point;
  unitNormal: Point;
  gram: { uu: number; uv: number; vv: number; determinant: number; unsafeThreshold: number };
  domains: { u: [number, number]; v: [number, number] };
}

export interface SharedUVSplitProvenance {
  sourceCurveId: string;
  parameter: number;
  firstRefinedKnotIndex: number;
  refinement: { kind: 'knot-insertion' | 'direct-copy'; insertions: number };
  lower: CurveParameterSplitProvenance['lower'];
  upper: CurveParameterSplitProvenance['upper'];
  shared: { refinedPoleIndex: number; lowerPoleIndex: number; upperPoleIndex: number; pointUV: Point; weight: number };
}

export function mapAffineParameter(
  d: [number, number],
  t: number,
  finite: (n: number) => number,
): number {
  if (t === 0) return d[0];
  if (t === 1) return d[1];
  return finite(d[0] + (d[1] - d[0]) * t);
}

export function makeMapAffineParameter(finite: (n: number) => number): (d: [number, number], t: number) => number {
  return (d: [number, number], t: number): number => mapAffineParameter(d, t, finite);
}

export function isUVInAffineRectangle(uv: Point, axes: AffinePlaneAxesShape): boolean {
  return uv[2] === 0 && uv[0] >= axes.domains.u[0] && uv[0] <= axes.domains.u[1]
    && uv[1] >= axes.domains.v[0] && uv[1] <= axes.domains.v[1];
}

export function makeAffinePlaneUVMapper(
  delta: (a: Point, b: Point) => Point,
  dot: (a: Point, b: Point) => number,
  finite: (n: number) => number,
): (point: Point, axes: AffinePlaneAxesShape) => Point {
  return (point: Point, axes: AffinePlaneAxesShape): Point => {
    const d = delta(point, axes.originMM);
    const du = dot(d, axes.uDirectionMM);
    const dv = dot(d, axes.vDirectionMM);
    const g = axes.gram;
    const u = finite(finite(du * g.vv - dv * g.uv) / g.determinant);
    const v = finite(finite(dv * g.uu - du * g.uv) / g.determinant);
    return [mapAffineParameter(axes.domains.u, u, finite), mapAffineParameter(axes.domains.v, v, finite), 0];
  };
}

export function evaluateOriginalCurveD1State(curve: Curve, t: number): SimpleD1State<CurveD1Result> {
  try {
    return { status: 'evaluated', value: evaluateCurveD1(curve, t) };
  } catch (e) {
    return { status: 'native-refused', reason: (e instanceof Error ? e.message : 'original native D1 refused').slice(0, 1024) };
  }
}

export function makeCurvePlaneModelAdopter(
  label: string,
  check: LabelAssert,
): (curve: Curve, plane: Surface, evaluationId: string) => { source: string; model: Model } {
  return (curve: Curve, plane: Surface, evaluationId: string): { source: string; model: Model } => {
    const list = (a: number[]): string => '[' + a.map(n => curveDecimal(n, label)).join(',') + ']';
    const poles = (a: Point[]): string => '[' + a.map(list).join(',') + ']';
    const source = '@model ' + evaluationId + ' { version:0; length-unit:mm; @curve #' + curve.id
      + ' { type:nurbs; degree:' + curveDecimal(curve.degree, label)
      + '; knots:' + list(curve.knots)
      + '; control-points:' + poles(curve.controlPoints)
      + '; weights:' + list(curve.weights)
      + '; } @surface #' + plane.id
      + ' { type:nurbs; degree-u:1; degree-v:1; knots-u:' + list(plane.knotsU)
      + '; knots-v:' + list(plane.knotsV)
      + '; control-points:[' + plane.controlPoints.map(poles).join(',')
      + ']; weights:[' + plane.weights.map(list).join(',')
      + ']; } }\n';
    check(source.length <= 262144, 'actual geometry source bound');
    const compiled = compileCadModel(source, { sourceVersion: 0 });
    check(compiled.ok, 'actual original Curve/Plane source0 compilation required');
    const expected: Model = { name: evaluationId, version: 0, lengthUnit: 'mm', objects: [curve, plane] };
    check(same(compiled.model, expected), 'actual full source0 Model original geometry/order/ID/domain/coefficient/sign adoption');
    return { source, model: compiled.model };
  };
}

export function makePlaneLinesModelAdopter(
  label: string,
  check: LabelAssert,
): (plane: Surface, edges: Curve[], name: string) => { source: string; model: Model } {
  return (plane: Surface, edges: Curve[], name: string): { source: string; model: Model } => {
    const list = (a: number[]): string => '[' + a.map(n => curveDecimal(n, label)).join(',') + ']';
    const poles = (a: Point[]): string => '[' + a.map(list).join(',') + ']';
    const source = '@model ' + name + ' { version:0; length-unit:mm; @surface #' + plane.id
      + ' { type:nurbs; degree-u:1; degree-v:1; knots-u:' + list(plane.knotsU)
      + '; knots-v:' + list(plane.knotsV)
      + '; control-points:[' + plane.controlPoints.map(poles).join(',')
      + ']; weights:[' + plane.weights.map(list).join(',') + ']; } '
      + edges.map(c => '@curve #' + c.id + ' { type:nurbs; degree:1; knots:' + list(c.knots)
        + '; control-points:' + poles(c.controlPoints)
        + '; weights:' + list(c.weights) + '; } ').join('')
      + '}\n';
    check(source.length <= 262144, 'native source bound');
    const compiled = compileCadModel(source, { sourceVersion: 0 });
    check(compiled.ok, 'actual original Plane/Line source0 compilation required');
    check(same(compiled.model, { name, version: 0, lengthUnit: 'mm', objects: [plane, ...edges] }),
      'full original Plane/Line source geometry/order/ID/domain/sign adoption');
    return { source, model: compiled.model };
  };
}

export function makeCurveDomainRestrictor(
  check: LabelAssert,
): (curve: Curve, domain: [number, number], outputId: string, temporary: () => string) => { curve: Curve; provenance: CurveParameterSplitProvenance[] } {
  return (curve: Curve, domain: [number, number], outputId: string, temporary: () => string) => {
    let current = copyCadData(curve);
    const provenance: CurveParameterSplitProvenance[] = [];
    if (domain[0] > curveDomain(current)[0]) {
      const split = splitCurveAtParameter(current, { parameter: domain[0], lowerCurveId: temporary(), upperCurveId: temporary() });
      check(split.refined.controlPoints.length <= 16, 'inherited temporary pole bound');
      provenance.push(split.provenance);
      current = split.upper;
    }
    if (domain[1] < curveDomain(current)[1]) {
      const split = splitCurveAtParameter(current, { parameter: domain[1], lowerCurveId: temporary(), upperCurveId: temporary() });
      check(split.refined.controlPoints.length <= 16, 'inherited temporary pole bound');
      provenance.push(split.provenance);
      current = split.lower;
    }
    current.id = outputId;
    check(same(curveDomain(current), domain), 'actual restriction must retain the represented interval bits');
    validateCurve(current);
    return { curve: current, provenance };
  };
}

export function toUVSplitProvenance(provenance: CurveParameterSplitProvenance[]): SharedUVSplitProvenance[] {
  return provenance.map(p => ({
    sourceCurveId: p.sourceCurveId,
    parameter: p.parameter,
    firstRefinedKnotIndex: p.firstRefinedKnotIndex,
    refinement: { kind: p.refinement.kind, insertions: p.refinement.insertions },
    lower: p.lower,
    upper: p.upper,
    shared: {
      refinedPoleIndex: p.shared.refinedPoleIndex,
      lowerPoleIndex: p.shared.lowerPoleIndex,
      upperPoleIndex: p.shared.upperPoleIndex,
      pointUV: p.shared.point,
      weight: p.shared.weight,
    },
  }));
}

export function makeTangentProductGuard(
  finite: (n: number) => number,
  check: LabelAssert,
): (a: number, b: number) => number {
  return (a: number, b: number): number => {
    const value = finite(a * b);
    check(a === 0 || b === 0 || value !== 0, 'nonzero native tangent product underflowed to zero');
    return value;
  };
}

export function makeOrientedSurfaceNormal(
  cross: (a: Point, b: Point) => Point,
  finite: (n: number) => number,
  check: LabelAssert,
): (surface: SurfaceD1Result, sense: 'forward' | 'reverse') => Point {
  return (surface: SurfaceD1Result, sense: 'forward' | 'reverse'): Point => {
    const value = cross(surface.du, surface.dv);
    const length = finite(Math.hypot(...value));
    check(length > 0, 'actual native Surface D1 normal not represented');
    return value.map(v => finite(v / length) * (sense === 'forward' ? 1 : -1)) as Point;
  };
}

export function makeSurfaceChainTangent(
  finite: (n: number) => number,
): (surface: SurfaceD1Result, uv: CurveD1Result) => Point {
  return (surface: SurfaceD1Result, uv: CurveD1Result): Point =>
    surface.du.map((value, index) => finite(finite(value * uv.derivative[0]) + finite(surface.dv[index] * uv.derivative[1]))) as Point;
}

export function checkWithExplicitLabel(condition: boolean, message: string, label: string): asserts condition {
  if (!condition) throw new Error((label + ': ' + message).slice(0, 1024));
}
