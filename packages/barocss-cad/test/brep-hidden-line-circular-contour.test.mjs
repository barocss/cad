import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, mergeBreps, projectBrepHiddenLines } from '../dist/index.js';
import { circleSilhouetteSupport } from '../dist/brep/brep-hidden-circle-support.js';

const part = features => evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features }).outputs[0].brep;
const FRONT = { toward: [0, -1, 0], up: [0, 0, 1] }, TOP = { toward: [0, 0, 1], up: [0, 1, 0] };
const boss = () => part([
  { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] }, { id: 'e', kind: 'extrude', sketch: 's', height: 8 },
  { id: 'c', kind: 'sketch', profile: 'circle', center: [20, 20], radius: 6 }, { id: 'b', kind: 'extrude', sketch: 'c', from: 8, height: 10 },
  { id: 'u', kind: 'union', target: 'e', tool: 'b' }, { id: 'f', kind: 'fillet', target: 'u', edges: ['b.side0#1|b.top'], radius: 2 },
]);
const sweep = () => part([
  { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 2 },
  { id: 'w', kind: 'sweep', sketch: 's', path: [{ kind: 'straight', length: 10 }, { kind: 'bend', radius: 8, angle: 90, toward: 'x' }, { kind: 'straight', length: 10 }] },
  { id: 'r', kind: 'rotate', target: 'w', axis: 'x', angle: 90, pivot: [1, 2, 3] },
]);
const ink = projection => projection.edges.flatMap(edge => edge.pieces.filter(piece => piece.visible && piece.ink !== false).map(piece => piece.curve));
const distance = (p, a, b) => { const x = b[0] - a[0], y = b[1] - a[1], l = x * x + y * y, t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / l)) : 0; return Math.hypot(p[0] - a[0] - t * x, p[1] - a[1] - t * y); };
function covered(projection, point) {
  return ink(projection).some(curve => {
    let points;
    if (curve.kind === 'line') points = [curve.a, curve.b];
    else if (curve.kind === 'polyline') points = curve.points;
    else { const n = Math.max(1, Math.ceil((curve.t1 - curve.t0) / (Math.PI / 2048))); points = Array.from({ length: n + 1 }, (_, k) => { const t = curve.t0 + (curve.t1 - curve.t0) * k / n; return [curve.center[0] + curve.u[0] * Math.cos(t) + curve.v[0] * Math.sin(t), curve.center[1] + curve.u[1] * Math.cos(t) + curve.v[1] * Math.sin(t)]; }); }
    for (let i = 1; i < points.length; i++) if (distance(point, points[i - 1], points[i]) < 1e-5) return true;
    return false;
  });
}

test('native rounded boss retains its edge-on top span and the axial outer circle', () => {
  const body = boss(), before = JSON.stringify(body), front = projectBrepHiddenLines([body], FRONT), top = projectBrepHiddenLines([body], TOP);
  for (let i = 0; i <= 20; i++) assert.ok(covered(front, [16 + 8 * i / 20, 18]), `exposed flat-cap span ${i}`);
  for (let i = 0; i < 180; i++) { const t = i * Math.PI / 90; assert.ok(covered(top, [20 + 6 * Math.cos(t), 20 + 6 * Math.sin(t)]), `native outer ring ${i}`); }
  assert.ok(top.edges.some(edge => edge.name.endsWith('~sil') && edge.circle && Math.abs(edge.circle.radius - 6) < 1e-9));
  assert.equal(JSON.stringify(body), before);
});
test('native swept bend retains exact half/end and full outer-quarter contours without chord self-occlusion', () => {
  const body = sweep(), front = projectBrepHiddenLines([body], FRONT), top = projectBrepHiddenLines([body], TOP);
  for (let i = 0; i <= 72; i++) { const t = Math.PI / 2 + i * Math.PI / 72; assert.ok(covered(front, [2 * Math.cos(t), 1 + 2 * Math.sin(t)]), `exposed end half ${i}`); }
  for (let i = 0; i <= 72; i++) { const t = Math.PI + i * Math.PI / 144; assert.ok(covered(top, [8 + 10 * Math.cos(t), -5 + 10 * Math.sin(t)]), `outer bend ${i}`); }
  const outer = top.edges.find(edge => edge.name.includes('w.s1.side0|w.s1.side1#2~sil'));
  assert.ok(outer && outer.pieces.length === 1 && outer.pieces[0].visible && outer.pieces[0].curve.kind === 'arc');
});
test('real foreign and separate-body foreground faces still hide the certified outer circle', () => {
  const body = boss(), cover = part([{ id: 'cover', kind: 'sketch', profile: 'rectangle', min: [13, 13], max: [27, 27] }, { id: 'occluder', kind: 'extrude', sketch: 'cover', from: 25, height: 1 }]);
  for (const bodies of [[body, cover], [mergeBreps([body, cover], { family: 'test', id: 'separate-bodies' })]]) {
    const projection = projectBrepHiddenLines(bodies, TOP), rings = projection.edges.filter(edge => edge.name.includes('f.face') && edge.name.endsWith('~sil') && edge.circle && Math.abs(edge.circle.radius - 6) < 1e-9);
    assert.ok(rings.length > 0); assert.ok(rings.every(edge => edge.pieces.every(piece => !piece.visible)));
    assert.equal(covered(projection, [20, 14]), false);
  }
});

test('a thin foreground band cuts only the covered interval of a certified contour', () => {
  const body = boss(), band = part([{ id: 'band', kind: 'sketch', profile: 'rectangle', min: [19.7, 13.8], max: [20.3, 14.2] }, { id: 'front', kind: 'extrude', sketch: 'band', from: 25, height: 1 }]);
  for (const bodies of [[body, band], [band, body]]) {
    const projection = projectBrepHiddenLines(bodies, TOP);
    assert.equal(covered(projection, [20, 14]), false, 'the actual foreground band covers the contour');
    assert.equal(covered(projection, [14, 20]), true, 'the exposed contour remains visible');
  }
});

const w = Math.SQRT1_2, rings = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]], K = [0, 0, 0, .5, .5, 1, 1, 1];
const circle = () => ({ kind: 'curve', id: 'c', degree: 2, knots: K.slice(), weights: [1, w, 1, w, 1], controlPoints: rings.map(([x, y]) => [10 * x, 10 * y, 0]) });
const torus = () => ({ kind: 'surface', id: 'S', degreeU: 2, degreeV: 2, knotsU: [0, 0, 0, 1, 1, 1], knotsV: K.slice(), controlPoints: [[10, 0], [10, 2], [8, 2]].map(([rho, z]) => rings.map(([x, y]) => [rho * x, rho * y, z])), weights: [1, w, 1].map(a => [1, w, 1, w, 1].map(b => a * b)) });
const face = surface => ({ id: 'f', shell: 's', sense: 'forward', surface, loops: [] });
const check = (c, S, toward = [0, 0, 1]) => { const f = face(S); return circleSilhouetteSupport(toward)(c, f, f); };
test('complete rational coefficients reject later odd poles, twisted interior nets, weights and knots', () => {
  assert.equal(check(circle(), torus()), true);
  const badCurve = circle(); badCurve.controlPoints[3][2] = 1; assert.equal(check(badCurve, torus()), false);
  const badSurface = torus(); badSurface.controlPoints[1][3][2] += 1; assert.equal(check(circle(), badSurface), false);
  const badWeight = torus(); badWeight.weights[1][3] *= 1.001; assert.equal(check(circle(), badWeight), false);
  const badKnots = circle(); badKnots.knots[4] = .6; assert.equal(check(badKnots, torus()), false);
  assert.equal(check(circle(), torus(), [.000001, 0, Math.sqrt(1 - 1e-12)]), false, 'a near axial view is not an exact contour ring');
});
test('new carrier path checks complete plane/cylinder supports and remains translation invariant', () => {
  const cylinder = { kind: 'surface', id: 'cyl', degreeU: 2, degreeV: 1, knotsU: K.slice(), knotsV: [0, 0, 1, 1], controlPoints: rings.map(([x, y]) => [[10 * x, 10 * y, 0], [10 * x, 10 * y, 3]]), weights: [1, w, 1, w, 1].map(a => [a, a]) };
  assert.equal(check(circle(), cylinder), true);
  const odd = structuredClone(cylinder); odd.controlPoints[3][0][2] += 1; odd.controlPoints[3][1][2] += 1; assert.equal(check(circle(), odd), false);
  const skew = structuredClone(cylinder); skew.controlPoints[3][1][0] += .01; assert.equal(check(circle(), skew), false);
  const plane = { kind: 'surface', id: 'plane', degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1], controlPoints: [[[-12, -12, 0], [-12, 12, 0]], [[12, -12, 0], [12, 12, 0]]], weights: [[1, 1], [1, 1]] };
  assert.equal(check(circle(), plane, [1, 0, 0]), true);
  plane.controlPoints[0][1][2] = .01; plane.controlPoints[1][0][2] = .01; assert.equal(check(circle(), plane, [1, 0, 0]), false);
  const translated = torus(), c = circle(); for (const row of translated.controlPoints) for (const p of row) for (let k = 0; k < 3; k++) p[k] += [1000, -2000, 3000][k];
  for (const p of c.controlPoints) for (let k = 0; k < 3; k++) p[k] += [1000, -2000, 3000][k];
  assert.equal(check(c, translated), true); assert.equal(check(c, translated, [.000001, 0, Math.sqrt(1 - 1e-12)]), false);
});
test('circular coefficient work refuses oversized input explicitly', () => {
  const c = circle(); c.knots = new Array(500001).fill(0);
  assert.throws(() => check(c, torus()), /Circular silhouette coefficient work budget exceeded/);
});

test('only a regular torus outer equator uses an exact visibility probe', () => {
  const S = torus(), f = face(S), outer = circle(), inner = circle();
  inner.controlPoints = inner.controlPoints.map(p => p.map(x => x * .6));
  const axial = circleSilhouetteSupport([0, 0, 1]);
  assert.equal(axial(outer, f, f), true); assert.equal(axial.exactProbe(outer), true);
  assert.equal(axial(inner, f, f), true); assert.equal(axial.exactProbe(inner), false, 'inner-circle mesh chords remain the probe');
  const cap = circle(); cap.controlPoints = cap.controlPoints.map(p => [p[0] * .8, p[1] * .8, 2]);
  const side = circleSilhouetteSupport([1, 0, 0]); assert.equal(side(cap, f, f), true); assert.equal(side.exactProbe(cap), false);
  const meridian = { kind: 'curve', id: 'meridian', degree: 2, knots: [0, 0, 0, 1, 1, 1], weights: [1, w, 1], controlPoints: S.controlPoints.map(row => row[0]) };
  const end = circleSilhouetteSupport([0, 1, 0]); assert.equal(end(meridian, f, f), true); assert.equal(end.exactProbe(meridian), false);
});


test('an outer-equator / perpendicular-meridian pair keeps the existing chord probe', () => {
  const outer = circle(), first = face(torus()), angular = [[-1, 0], [-1, -1], [0, -1]], profile = [[30, 0], [30, 10], [20, 10], [10, 10], [10, 0]];
  const second = face({ kind: 'surface', id: 'perpendicular', degreeU: 2, degreeV: 2, knotsU: K.slice(), knotsV: [0, 0, 0, 1, 1, 1], controlPoints: profile.map(([rho, h]) => angular.map(([x, z]) => [20 + rho * x, h, rho * z])), weights: [1, w, 1, w, 1].map(a => [1, w, 1].map(b => a * b)) });
  const support = circleSilhouetteSupport([0, 0, 1]);
  assert.equal(support(outer, first, second), true, 'both complete normal fields are tangent to this view');
  assert.equal(support.exactProbe(outer), false, 'the second carrier is not bounded by the same projected outer disk');
});
