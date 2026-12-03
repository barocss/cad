import assert from 'node:assert/strict';
import {
  CurveIntervalExtractionDiagnosticCode, evaluateCadPart, evaluateCurve, extractCurveInterval,
  massPropertiesOf, measureBrepEdgeContinuity, refineCurveWide, reverseCurve,
} from '@barocss/cad';
import { BarocssError, part, sketch } from '@barocss/cad/api';
import { brepEnclosingBounds } from '@barocss/cad/brep';
import { exportStep } from '@barocss/cad/io';
import { diagnoseMesh } from '@barocss/cad/mesh';
import { createElement } from 'react';
import { CompositionCompiler, Hole } from '@barocss/cad-react';
import * as dsl from '@barocss/cad-react/dsl';
import { part as modelPart } from '@barocss/cad-model/api';
import { equationCurveTo3D, evaluateEquationCurveShape, offsetShapes, solveOutline } from '@barocss/cad-model/sketch';

const plate = part('Plate').extrude(sketch().rectangle({ w: 60, d: 40 }), { h: 8 });
const { volume } = plate.mass({ density: 2.7 });
assert.ok(Math.abs(volume - 19200) < 1e-8);
const [body] = evaluateCadPart(plate.doc).outputs;
const bounds = brepEnclosingBounds(body.brep);
const size = bounds.max.map((max, axis) => max - bounds.min[axis]);
size.forEach((value, axis) => assert.ok(Math.abs(value - [60, 40, 8][axis]) < 1e-7));
const [mesh] = plate.meshes();
assert.equal(diagnoseMesh(mesh.positions, mesh.indices).closed, true);
assert.match(exportStep(body), /MANIFOLD_SOLID_BREP/);
assert.throws(() => plate.mass({ density: 0 }), error => error instanceof BarocssError && error.code === 'DENSITY');
console.log('CAD root, api, brep, io, mesh: plate volume %d mm3, closed mesh, STEP solid, zero density refused', volume);

const edge = body.brep.edges[0];
const joint = measureBrepEdgeContinuity(body.brep, edge.id, { curvature: true });
assert.equal(joint.status, 'measured');
assert.equal(joint.edgeId, edge.id);
assert.equal(joint.samples.length, 8);
for (const sample of joint.samples) assert.ok(Math.abs(sample.angleDegrees - 90) < 1e-9);
assert.deepEqual(joint.curvature, { status: 'unavailable', reason: 'non-tangent' });
console.log('Plate edge %s: eight 90-degree samples, curvature unavailable', edge.id);

const circle = { kind: 'circle', c: [3, 4], r: 5 };
const offset = offsetShapes(circle, { distance: 2 });
assert.equal(offset.ok, true);
assert.deepEqual(offset.shapes, [{ kind: 'circle', c: [3, 4], r: 7 }]);
assert.equal(offsetShapes(circle, { side: 'in', distance: 5 }).code, 'OFFSET_COLLAPSE');
assert.equal(circle.r, 5);
console.log('CAD Model sketch: circle radius 5 -> 7 mm, center [3,4] preserved, inward 5 mm refused with OFFSET_COLLAPSE');

const rectangle = [[0, 0], [60, 0], [60, 30], [0, 30]];
const solved = solveOutline(rectangle, { lengths: { 0: 60, 1: 40 } });
assert.equal(solved.ok, true);
assert.ok(Math.abs(solved.points[2][1] - solved.points[1][1] - 40) < 1e-7);
const conflict = solveOutline(rectangle, { lengths: { 0: 60, 2: 50 } });
assert.equal(conflict.ok, false);
assert.equal(conflict.conflict, true);
assert.deepEqual(rectangle[2], [60, 30]);
console.log('Model sketch solver: height changed from 30 to 40 mm; contradictory 60/50 mm opposite sides refused');

const ramp = { mode: 'explicit', yExpr: '2*x+1', xMin: 0, xMax: 10, close: 'none' };
const lifted = equationCurveTo3D(undefined, ramp, {}, 'ramp');
assert.equal(lifted.id, 'ramp');
for (const [u, x] of [[0, 0], [0.5, 5], [1, 10]]) {
  const point = evaluateCurve(lifted, u);
  assert.ok(Math.hypot(point[0] - x, point[1] - (2 * x + 1), point[2]) < 1e-7);
}
const missing = evaluateEquationCurveShape({ ...ramp, yExpr: 'missing*x' });
assert.equal(missing.ok, false);
assert.match(missing.error, /Unknown parameter "missing"/);
console.log('Model equation curve -> CAD: start, midpoint and end match y=2x+1 on XY; missing parameter refused');

// This rational Bezier has x = (6s - 3s³) / (1 + 3s - 3s²)
// for the chosen control points and weights, with s = (u - 2) / 4.
const curve = {
  kind: 'curve', id: 'original', degree: 3, knots: [2, 2, 2, 2, 6, 6, 6, 6],
  controlPoints: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]], weights: [1, 2, 2, 1],
};
const reversed = reverseCurve(curve, { curveId: 'reversed' }).curve;
const clipOptions = { curveId: 'clipped', interval: [3, 5], resultIdPrefix: 'clip' };
const clipped = extractCurveInterval(curve, clipOptions).curve;
const refined = refineCurveWide(curve, {
  curveId: 'refined', insertions: [{ parameter: 4, count: 1 }], resultIdPrefix: 'refine',
}).curve;
assert.deepEqual(reversed.controlPoints, [...curve.controlPoints].reverse());
assert.equal(refined.controlPoints.length, 5);
for (const u of [3, 4, 5]) {
  const s = (u - 2) / 4;
  const x = (6 * s - 3 * s ** 3) / (1 + 3 * s - 3 * s ** 2);
  for (const [candidate, parameter] of [[clipped, u], [refined, u], [reversed, 8 - u]]) {
    assert.ok(Math.abs(evaluateCurve(candidate, parameter)[0] - x) < 1e-10);
  }
}
assert.throws(() => extractCurveInterval(curve, { ...clipOptions, interval: [5, 3] }),
  { code: CurveIntervalExtractionDiagnosticCode.INTERVAL });
console.log('Weighted cubic on [2,6]: reversal, clipping and refinement match three rational Bezier values; descending interval refused');

const modelPlate = modelPart('Plate').box({ w: 60, d: 40, h: 8 });
const metal = modelPlate.mass('al6061');
assert.equal(modelPlate.doc.format, 'barocss-cad-model');
assert.ok(Math.abs(metal.volume - 19200) < 1e-8);
assert.ok(Math.abs(metal.mass - 51.84) < 1e-8);
assert.throws(() => modelPlate.mass({ density: 0 }), error => error instanceof BarocssError && error.code === 'DENSITY');
console.log('CAD Model facade: aluminium plate volume %d mm3, mass %d g, zero density refused', metal.volume, metal.mass);

assert.equal(typeof Hole, 'function');
const compiler = new CompositionCompiler();
const stock = { kind: 'extrude', distance: 20, children: [{ kind: 'rectangle', min: [0, 0], max: [60, 40] }] };
const hole = radius => ({ kind: 'part', units: 'mm', children: [
  { kind: 'hole', center: [30, 20], radius, depth: 6, children: [stock] },
] });
const bore = compiler.compile(hole(4));
assert.equal(bore.ok, true);
assert.deepEqual(bore.value.doc.nodes.at(-1), {
  id: 'n2', kind: 'hole', parent: { node: 1, side: 'solid' }, center: [30, 20], radius: 4, depth: 6,
});
const invalid = compiler.compile(hole(0));
assert.equal(invalid.error.code, 'INVALID_PARAMETER');
assert.equal(invalid.previous, bore.value);
const element = createElement(dsl.Part, {}, createElement(dsl.Box, { width: 60, depth: 40, height: 8 }));
assert.ok(Math.abs(massPropertiesOf(dsl.evaluateCadElement(element).outputs[0]).volume - 19200) < 1e-8);
console.log('CAD React root: Hole exported, depth 6 mm retained, zero radius refused; headless DSL box volume 19200 mm3');
