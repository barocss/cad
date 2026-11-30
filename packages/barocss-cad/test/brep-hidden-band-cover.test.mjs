import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, evaluateCurve, projectBrepHiddenLines, transformBrep } from '../dist/index.js';
import { bandSheetBrep } from '../dist/brep/band-sheet.js';
import { createNativeBandCover } from '../dist/brep/brep-hidden-band-cover.js';

const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const options = { segmentsPerQuarter: 12 };
const oblique = { toward: [275, -420, 235], up: [0, 0, 1] };
const iso = { toward: [1, -1, 1], up: [0, 0, 1] };

const original = { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
  { id: 'r', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 24] },
  { id: 'e', kind: 'extrude', sketch: 'r', height: 5 },
  { id: 'f', kind: 'fillet', target: 'e', edges: ['e.side0|e.side1', 'e.side1|e.side2', 'e.side2|e.side3', 'e.side0|e.side3'], radius: 3 },
  { id: 'c', kind: 'sketch', profile: 'circle', center: [20, 12], radius: 10 },
  { id: 'k', kind: 'extrude', sketch: 'c', height: 5, from: 40 },
  { id: 'band', kind: 'band-surface',
    a: { target: 'f', edges: ['e.side3|e.top', 'e.top|f.face#1', 'e.side0|e.top', 'e.top|f.face#3', 'e.side1|e.top', 'e.top|f.face#4', 'e.side2|e.top', 'e.top|f.face#2'] },
    b: { target: 'k', edges: ['k.side0#2|k.top', 'k.side0#1|k.top'] } },
] };

function visibleRimAt(projection, point) {
  const edge = projection.edges.find(e => e.name === 'k.bottom|k.side0#1');
  assert.equal(edge?.kind, 'circle');
  const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);
  const at = [dot(point, projection.right), dot(point, projection.up)];
  const arcs = edge.pieces.filter(p => p.ink !== false && p.curve.kind === 'arc');
  const pieces = arcs.filter(({ curve }) => {
    const x = at[0] - curve.center[0], y = at[1] - curve.center[1];
    const d = curve.u[0] * curve.v[1] - curve.u[1] * curve.v[0];
    const t = Math.atan2((curve.u[0] * y - curve.u[1] * x) / d, (x * curve.v[1] - y * curve.v[0]) / d);
    return [t - 2 * Math.PI, t, t + 2 * Math.PI].some(a => a > curve.t0 && a < curve.t1);
  });
  assert.equal(pieces.length, 1);
  return pieces[0].visible;
}

test('the original Band hides the lower cylinder rim in the issue and standard isometric views', () => {
  const outputs = evaluateCadPart(original).outputs;
  assert.deepEqual(outputs.map(output => output.id), ['f', 'k', 'band']);
  const [stock, cylinder, band] = outputs.map(output => output.brep);
  const snapshot = JSON.stringify(outputs.map(output => output.brep));
  assert.ok(checkBrep(band, { strict: true }).valid);
  const edge = cylinder.edges.find(e => e.name === 'k.bottom|k.side0#1');
  const point = evaluateCurve(edge.curve, 5 / 16);
  assert.equal(visibleRimAt(projectBrepHiddenLines([stock, cylinder, band], oblique, options), point), false);
  assert.equal(visibleRimAt(projectBrepHiddenLines([stock, cylinder, band], iso, options), point), false);
  assert.equal(visibleRimAt(projectBrepHiddenLines([stock, cylinder], oblique, options), point), true);
  const behind = transformBrep(band, { matrix: identity, offset: oblique.toward.map(n => -n) });
  assert.equal(visibleRimAt(projectBrepHiddenLines([stock, cylinder, behind], oblique, options), point), true);
  assert.equal(JSON.stringify([stock, cylinder, band]), snapshot);
});

function sheet() {
  const rail = (id, y, weights) => ({ id, kind: 'curve', degree: 2, knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[-1, y, 1], [0, y, 1], [1, y, 1]], weights });
  const a = rail('lower', -1, [1, 0.75, 1]), b = rail('upper', 1, [0.5, 1, 2]);
  const surface = { id: 'patch', kind: 'surface', degreeU: 2, degreeV: 1, knotsU: a.knots, knotsV: [0, 0, 1, 1],
    controlPoints: a.controlPoints.map((p, i) => [p, b.controlPoints[i]]), weights: a.weights.map((w, i) => [w, b.weights[i]]) };
  return bandSheetBrep({ id: 'band', patches: [{ a, b, surface }], closed: false });
}

test('a full ruled patch proves only strictly forward interior hits and preserves its body ownership', () => {
  const band = sheet(), p = [0.2, 0.1], right = [1, 0, 0], up = [0, 1, 0], toward = [0, 0, 1];
  const reserve = createNativeBandCover([band], right, up, toward);
  const cover = reserve(1, 80);
  assert.equal(cover(p, 0), true);
  assert.equal(cover(p, 1), false, 'coincident depth must not hide ink');
  assert.equal(cover([2, 0.1], 0), false, 'outside the bounded trim');
  assert.equal(cover([0.2, 1], 0), false, 'on the trim is not a strict interior proof');
  assert.equal(reserve(0, 80), undefined, 'a candidate cannot borrow its own sheet as a foreign cover');
  assert.equal(reserve(1, 2_000_000), undefined, 'cannot activate an unreserved query');
  const back = createNativeBandCover([band], right, up, [0, 0, -1])(1, 80);
  assert.equal(back(p, 0), false);

  const wrongBoundary = structuredClone(band);
  const lower = wrongBoundary.edges.find(edge => edge.name === 'band.a|band.band0');
  lower.curve = { ...lower.curve, controlPoints: [[-1, -1, 1], [0, -0.75, 1], [1, -1, 1]] };
  assert.equal(createNativeBandCover([wrongBoundary], right, up, toward), undefined, 'a different world trim cannot authorize the carrier');
});
