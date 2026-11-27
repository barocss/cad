import { evaluateCadPart, type Curve, type Surface } from '@barocss/cad';
import type { ProjectionItem } from '../src/scene-types.js';

export const sheetSurface = (): Surface => ({ kind: 'surface', id: 'sheet', degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1], controlPoints: [[[-10, -10, 2], [-10, 10, 2]], [[10, -10, 2], [10, 10, 2]]], weights: [[1, 1], [1, 1]] });
export const rearLine = (): Curve => ({ kind: 'curve', id: 'rear', degree: 1, knots: [0, 0, 1, 1], controlPoints: [[-12, 0, 0], [12, 0, 0]], weights: [1, 1] });
export const exactQuarterCircle = (): Curve => ({ kind: 'curve', id: 'quarter', degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[26, 0, 0], [26, 6, 0], [20, 6, 0]], weights: [1, Math.SQRT1_2, 1] });
export const sampledSpline = (): Curve => ({ kind: 'curve', id: 'spline', degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: [[52, 0, 0], [54, 6, 0], [58, -6, 0], [60, 0, 0]], weights: [1, 1, 1, 1] });
/** Independent representations share one kernel visibility scene. No display mesh or application state is needed. */
export function mixedFixture(): ProjectionItem[] {
  const body = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [38, -5], max: [46, 5] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 4 },
    { id: 'h', kind: 'hole', target: 'e', center: [42, 0], radius: 2 },
  ] }).outputs[0].brep;
  return [
    { id: 'native', kind: 'brep', brep: body },
    { id: 'rear', kind: 'curve', curve: rearLine() },
    { id: 'quarter', kind: 'curve', curve: exactQuarterCircle(), interval: [.15, .8] },
    { id: 'spline', kind: 'curve', curve: sampledSpline() },
    { id: 'trimmed', kind: 'surface', surface: sheetSurface(), trims: [
      { uv: [[.1, .1], [.9, .1], [.9, .9], [.1, .9]], keep: 'inside' },
      { uv: [[.4, .4], [.6, .4], [.6, .6], [.4, .6]], keep: 'outside' },
    ] },
    { id: 'mesh', kind: 'mesh', positions: new Float64Array([28, -5, 1, 34, -5, 1, 34, 5, 1, 28, 5, 1]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]), open: true },
    { id: 'hidden-source', kind: 'hidden' },
  ];
}
