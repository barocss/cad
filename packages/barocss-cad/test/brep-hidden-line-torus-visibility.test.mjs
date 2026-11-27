import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBrep, checkBrep, evaluateCadPart, projectBrepHiddenLines, splitCurveAtParameter, transformBrep } from '../dist/index.js';
import { circleSilhouetteSupport } from '../dist/brep/brep-hidden-circle-support.js';
import { torusSilhouetteVisibility } from '../dist/brep/brep-hidden-torus-support.js';

const view = [275, -420, 235].map(x => x / Math.hypot(275, -420, 235));
const camera = { toward: view, up: [0, 0, 1] };
const sweep = () => evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
  { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 2 },
  { id: 'w', kind: 'sweep', sketch: 's', path: [{ kind: 'straight', length: 10 }, { kind: 'bend', radius: 8, angle: 90, toward: 'x' }, { kind: 'straight', length: 10 }] },
  { id: 'r', kind: 'rotate', target: 'w', axis: 'x', angle: 90, pivot: [1, 2, 3] },
] }).outputs[0].brep;
const dot = (a, b) => a.reduce((sum, x, k) => sum + x * b[k], 0);
const negative = [3.089172563076222, -8.456337265448298, 1.1433855729653732];
const positiveCusp = [3.7634172229782044, -9.553056750135855, 1.9104381403375204];
const prepare = (toward = view) => torusSilhouetteVisibility(toward, circleSilhouetteSupport(toward));

test('an actual swept torus hides its sampled self-covered branch and retains the genuine visible cusp', () => {
  const body = sweep(), face = body.faces.find(face => face.name === 'w.s1.side0'), before = JSON.stringify(body);
  assert.equal(checkBrep(body).valid, true); assert.ok(face);
  const hidden = prepare()(body, face, .129); assert.ok(hidden);
  assert.equal(hidden(negative), true, 'the forward root is strictly inside this actual native face');
  assert.equal(hidden(positiveCusp), false, 'both other torus roots lie behind the viewer-facing cusp');
  const projection = projectBrepHiddenLines([body], camera), edge = projection.edges.find(edge => edge.name === 'w.s1.side0~sil1'); assert.ok(edge);
  const P = point => [dot(point, projection.right), dot(point, projection.up)], witness = P(negative);
  assert.ok(edge.pieces.some(piece => !piece.visible && piece.curve.kind === 'polyline' && piece.curve.points.some(point => Math.hypot(point[0] - witness[0], point[1] - witness[1]) < 1e-10)));
  assert.ok(edge.pieces.some(piece => piece.visible), 'the positive-curvature physical contour remains');
  assert.equal(JSON.stringify(body), before);
});

// Native open tensor-product charts exercise the scope guard independently of opaque solids.
function chart(quarters = 1, inner = true) {
  const w = Math.SQRT1_2, azimuth = [], angularWeights = [];
  for (let j = 0; j <= quarters; j++) { const a = j * Math.PI / 2; azimuth.push([Math.cos(a), Math.sin(a)]); angularWeights.push(1); if (j < quarters) { const m = a + Math.PI / 4; azimuth.push([Math.cos(m) / w, Math.sin(m) / w]); angularWeights.push(w); } }
  const knots = [0, 0, 0]; for (let j = 1; j < quarters; j++) knots.push(j, j); knots.push(quarters, quarters, quarters);
  const profile = inner ? [[8, 2], [6, 2], [6, 0]] : [[10, 0], [10, 2], [8, 2]], S = { kind: 'surface', id: 'S', degreeU: 2, degreeV: 2, knotsU: [0, 0, 0, 1, 1, 1], knotsV: knots,
    controlPoints: profile.map(([rho, z]) => azimuth.map(([x, y]) => [rho * x, rho * y, z])), weights: [1, w, 1].map(a => angularWeights.map(b => a * b)) };
  const P = S.controlPoints, W = S.weights, nu = P.length, nv = P[0].length;
  const curves = [
    { degree: 2, knots: S.knotsU, controlPoints: P.map(row => row[0]), weights: W.map(row => row[0]) },
    { degree: 2, knots, controlPoints: P[nu - 1], weights: W[nu - 1] },
    { degree: 2, knots: S.knotsU, controlPoints: P.map(row => row[nv - 1]), weights: W.map(row => row[nv - 1]) },
    { degree: 2, knots, controlPoints: P[0], weights: W[0] },
  ].map((curve, i) => ({ ...curve, id: `e${i}`, kind: 'curve' }));
  const points = [P[0][0], P[nu - 1][0], P[nu - 1][nv - 1], P[0][nv - 1]], ends = [[0, 1], [1, 2], [3, 2], [0, 3]];
  return buildBrep({ source: { family: 'test-chart', id: 'chart' }, vertices: points.map((point, i) => ({ id: `v${i}`, point })), edges: curves.map((curve, i) => ({ id: `e${i}`, curve, vertices: ends[i].map(j => `v${j}`) })), bodies: [{ id: 'b', kind: 'sheet', shells: [{ id: 's', closed: false, faces: [{ id: 'f', surface: S, sense: 'forward', loops: [{ kind: 'outer', uses: curves.map((_, i) => ({ edge: `e${i}`, sense: i < 2 ? 'forward' : 'reversed' })) }] }] }] }] });
}
const chartView = [0, -Math.sqrt(.96), -.2];
function contourPoint(angle) { const E = [Math.cos(angle), Math.sin(angle), 0], a = chartView[2], b = E[1] * chartView[1], L = Math.hypot(a, b); return [(8 + 2 * a / L) * E[0], (8 + 2 * a / L) * E[1], -2 * b / L]; }

test('whole-chart proof accepts a native sheet and rejects repeated turns, holes and partial active intervals', () => {
  const body = chart(), face = body.faces[0], setup = prepare(chartView);
  assert.equal(checkBrep(body).valid, true);
  const hidden = setup(body, face, .1); assert.ok(hidden); assert.equal(hidden(contourPoint(Math.PI / 8)), true);
  assert.equal(hidden(contourPoint(1e-15)), false, 'q on the chart boundary is ambiguous');
  assert.equal(hidden([100, 100, 100]), false, 'a distant point exceeds the existing local facet bound');
  const repeated = chart(5); assert.equal(setup(repeated, repeated.faces[0], .1), undefined, 'a five-quarter carrier is not a bijective chart');
  const holeFace = { ...face, loops: [...face.loops, 'hole'] }, holeBody = { ...body, faces: [holeFace] };
  assert.equal(setup(holeBody, holeFace, .1), undefined);
  const first = body.edges[0], split = splitCurveAtParameter({ ...first.curve, id: 'original' }, { parameter: .5, lowerCurveId: 'lower', upperCurveId: 'upper' });
  const partial = { ...body, edges: body.edges.map(edge => edge.id === first.id ? { ...edge, curve: split.lower } : edge) };
  assert.equal(setup(partial, face, .1), undefined, 'an active subinterval cannot establish the whole face boundary');
});

test('the chart certificate belongs to body plus face, and handles proven edge reversals', () => {
  const body = chart(), face = body.faces[0], setup = prepare(chartView); assert.ok(setup(body, face, .1));
  const partial = { ...body, loops: body.loops.map(loop => ({ ...loop, coedges: loop.coedges.slice(0, 3) })) };
  assert.equal(setup(partial, face, .1), undefined, 'sharing the face object cannot reuse another body\'s full-loop proof');
  const reversed = { ...body, edges: body.edges.map(edge => { const c = edge.curve, a = c.knots[0], b = c.knots.at(-1); return { ...edge, vertices: [edge.vertices[1], edge.vertices[0]], curve: { ...c, controlPoints: [...c.controlPoints].reverse(), weights: [...c.weights].reverse(), knots: [...c.knots].reverse().map(k => a + b - k) } }; }), coedges: body.coedges.map(use => ({ ...use, sense: use.sense === 'forward' ? 'reversed' : 'forward' })) };
  assert.equal(checkBrep(reversed).valid, true); const hidden = setup(reversed, face, .1); assert.ok(hidden); assert.equal(hidden(contourPoint(Math.PI / 8)), true);
});

test('near-double tangent rays keep the sampled result and self-hit work remains bounded globally', () => {
  const body = chart(), face = body.faces[0], setup = prepare(chartView), hidden = setup(body, face, .1); assert.ok(hidden);
  const a = chartView[2], co = -8 * a * a / 2, L = Math.abs(a / co), b = -Math.sqrt(L * L - a * a), angle = Math.asin(b / chartView[1]);
  assert.equal(hidden(contourPoint(angle)), false, 'a double forward root is not a strict self-hit witness');
  const point = contourPoint(Math.PI / 8);
  assert.throws(() => { for (let i = 0; i < 20000; i++) hidden(point); }, /Torus contour self-visibility work budget exceeded/);
});

test('ordinary translated copies use the same camera and four standard views within the bounded path', () => {
  const body = sweep(), views = [camera, { toward: [0, -1, 0], up: [0, 0, 1] }, { toward: [0, 0, 1], up: [0, 1, 0] }, { toward: [1, 0, 0], up: [0, 0, 1] }, { toward: [1, -1, 1], up: [0, 0, 1] }];
  const copies = [body, transformBrep(body, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [25, 0, 0] })];
  for (const view of views) { const result = projectBrepHiddenLines(copies, view, { prefixes: ['a:', 'b:'] }); assert.ok(result.edges.some(edge => edge.name.startsWith('a:'))); assert.ok(result.edges.some(edge => edge.name.startsWith('b:'))); assert.ok(result.edges.some(edge => edge.pieces.some(piece => piece.visible)), 'at least the nearer body remains visible; one copy can fully hide the other'); }
});
