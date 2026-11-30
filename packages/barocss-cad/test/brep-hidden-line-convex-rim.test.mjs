import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateCadPart, mergeBreps, projectBrepHiddenLines, transformBrep } from '../dist/index.js';
import { circleSilhouetteSupport } from '../dist/brep/brep-hidden-circle-support.js';

const input = JSON.parse(readFileSync(new URL('../conformance/r10a/tagged-revolve.json', import.meta.url))).input.partDocument;
const VIEW = { toward: [275, -420, 235], up: [0, 0, 1] };
const NAME = 'r.side[c]#1|r.side[d]#1';
const part = features => evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features }).outputs[0].brep;
const native = () => evaluateCadPart(input).outputs[0].brep;
const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);
function pair(body) {
  const edge = body.edges.find(e => e.name === NAME);
  const faces = body.faces.filter(f => f.loops.some(id => body.loops.find(l => l.id === id).coedges.some(id => body.coedges.find(c => c.id === id).edge === edge.id)));
  assert.equal(faces.length, 2); return { edge, faces };
}
function point(curve, t) { return curve.center.map((x, i) => x + curve.u[i] * Math.cos(t) + curve.v[i] * Math.sin(t)); }
function covered(projection, xy) {
  const edge = projection.edges.find(e => e.name === NAME);
  return edge?.pieces.some(piece => {
    if (!piece.visible || piece.curve.kind !== 'arc') return false;
    const c = piece.curve, dx = xy[0] - c.center[0], dy = xy[1] - c.center[1], det = c.u[0] * c.v[1] - c.u[1] * c.v[0];
    const t = Math.atan2((c.u[0] * dy - c.u[1] * dx) / det, (dx * c.v[1] - dy * c.v[0]) / det);
    return [t, t - 2 * Math.PI, t + 2 * Math.PI].some(a => a >= c.t0 - 1e-10 && a <= c.t1 + 1e-10);
  });
}

test('the actual tagged revolve joins its far native circle to the complete cylinder generator', () => {
  const body = native(), before = JSON.stringify(body), projection = projectBrepHiddenLines([body], VIEW);
  const generator = projection.edges.find(e => e.name === 'r.side[d]#1~sil0'), rim = projection.edges.find(e => e.name === NAME);
  assert.ok(generator && rim);
  const end = generator.pieces.find(p => p.visible).curve.b;
  const distance = Math.min(...rim.pieces.filter(p => p.visible).flatMap(p => [p.curve.t0, p.curve.t1].map(t => Math.hypot(...point(p.curve, t).map((x, i) => x - end[i])))));
  assert.ok(distance < 1e-7, `native rim/generator junction gap ${distance}`);
  const theta = -2.25, q = [15 * Math.cos(theta), 10, -15 * Math.sin(theta)];
  assert.equal(covered(projection, [dot(q, projection.right), dot(q, projection.up)]), true);
  assert.ok(rim.pieces.some(p => !p.visible), 'the actual back rim remains hidden');
  assert.equal(JSON.stringify(body), before);
});

test('the convex rim permission uses strict native front sign and survives an exact rigid frame', () => {
  const body = native(), { edge, faces } = pair(body), setup = circleSilhouetteSupport([1, 0, 0]);
  const front = setup.convexRim(body, edge, ...faces); assert.ok(front);
  assert.equal(front([15, 10, 0]), true); assert.equal(front([-15, 10, 0]), false);
  const center = projectBrepHiddenLines([body], VIEW).edges.find(e => e.name === NAME).circle.center;
  assert.equal(front([center[0], 10, 15]), false, 'exact zero sign retains its chord');
  const moved = transformBrep(body, { matrix: [0, -1, 0, 1, 0, 0, 0, 0, 1], offset: [0, 0, 3] });
  const p = pair(moved), rotated = circleSilhouetteSupport([0, 1, 0]).convexRim(moved, p.edge, ...p.faces);
  assert.ok(rotated); assert.equal(rotated([-10, 15, 3]), true); assert.equal(rotated([-10, -15, 3]), false);
});

test('complete binding, reciprocal ownership and provided pcurves cannot borrow another body certificate', () => {
  const body = native(), p = pair(body), setup = circleSilhouetteSupport(VIEW.toward);
  assert.ok(setup.convexRim(body, p.edge, ...p.faces));
  assert.equal(setup.convexRim(body, { ...p.edge }, ...p.faces), null);
  assert.equal(setup.convexRim(body, p.edge, { ...p.faces[0] }, p.faces[1]), null);
  const missing = { ...body, coedges: body.coedges.filter(c => c.id !== body.coedges.find(c => c.edge === p.edge.id).id) };
  assert.equal(setup.convexRim(missing, p.edge, ...p.faces), null);
  const reversed = structuredClone(body), reversedEdge = pair(reversed).edge, c = reversedEdge.curve;
  const first = c.knots[0], last = c.knots.at(-1);
  c.controlPoints.reverse(); c.weights.reverse(); c.knots = c.knots.reverse().map(k => first + last - k); reversedEdge.vertices.reverse();
  for (const use of reversed.coedges.filter(use => use.edge === reversedEdge.id)) use.sense = use.sense === 'forward' ? 'reversed' : 'forward';
  const reversePair = pair(reversed);
  assert.ok(circleSilhouetteSupport(VIEW.toward).convexRim(reversed, reversePair.edge, ...reversePair.faces), 'whole native reversal retains its binding');
  for (const mutate of [
    b => { const e = pair(b).edge; e.curve.controlPoints = e.curve.controlPoints.slice(0, 3); e.curve.weights = e.curve.weights.slice(0, 3); e.curve.knots = [0, 0, 0, .5, .5, .5]; },
    b => { b.coedges.find(c => c.edge === p.edge.id).twin = null; },
    b => { const f = b.faces.find(f => f.name === 'r.side[d]#1'); f.sense = 'forward'; },
    b => { b.loops.find(l => l.face === p.faces[0].id).coedges.push(b.coedges.find(c => c.edge === p.edge.id).id); },
  ]) { const b = structuredClone(body); mutate(b); const q = pair(b); assert.equal(circleSilhouetteSupport(VIEW.toward).convexRim(b, q.edge, ...q.faces), null); }
  const bound = structuredClone(body), q = pair(bound), cylinderUse = bound.coedges.find(c => c.edge === q.edge.id && c.loop.startsWith(q.faces[0].id));
  cylinderUse.pcurve = { kind: 'curve', id: 'pc', degree: 1, knots: [0, 0, 1, 1], weights: [1, 1], controlPoints: [[0, 1, 0], [1, 1, 0]] };
  assert.ok(circleSilhouetteSupport(VIEW.toward).convexRim(bound, q.edge, ...q.faces));
  cylinderUse.pcurve.controlPoints[0][0] = .2;
  assert.equal(circleSilhouetteSupport(VIEW.toward).convexRim(bound, q.edge, ...q.faces), null);
  cylinderUse.pcurve = null;
  bound.coedges.find(c => c.edge === q.edge.id && c.id !== cylinderUse.id).pcurve = structuredClone(q.edge.curve);
  assert.equal(circleSilhouetteSupport(VIEW.toward).convexRim(bound, q.edge, ...q.faces), null, 'unproved plane mapping retains the original path');
});

test('real thin foreign and same-BRep separate-body covers still hide the native front rim', () => {
  const body = native(), baseline = projectBrepHiddenLines([body], VIEW), theta = -2.25, q = [15 * Math.cos(theta), 10, -15 * Math.sin(theta)];
  const xy = [dot(q, baseline.right), dot(q, baseline.up)], origin = q.map((x, i) => x + 3 * baseline.toward[i]);
  const cover = part([{ id: 'coverSketch', kind: 'sketch', profile: 'rectangle', min: [-.1, -.1], max: [.1, .1], plane: { origin, normal: baseline.toward, xAxis: baseline.right } }, { id: 'cover', kind: 'extrude', sketch: 'coverSketch', height: 1 }]);
  assert.equal(covered(baseline, xy), true);
  for (const bodies of [[body, cover], [mergeBreps([body, cover], { family: 'test', id: 'convex-rim-cover' })]]) assert.equal(covered(projectBrepHiddenLines(bodies, VIEW), xy), false);
});

test('inner R5 cylinders and the R20/r5 torus keep their original concave probe permission', () => {
  const body = native(), projection = projectBrepHiddenLines([body], VIEW), setup = circleSilhouetteSupport(projection.toward);
  for (const edge of body.edges.filter(e => e.name?.includes('side[b]'))) {
    const faces = body.faces.filter(f => f.loops.some(id => body.loops.find(l => l.id === id).coedges.some(id => body.coedges.find(c => c.id === id).edge === edge.id)));
    if (faces.length === 2) assert.equal(setup.convexRim(body, edge, ...faces), null);
  }
  const torus = part([{ id: 's', kind: 'sketch', profile: 'circle', center: [20, 0], radius: 5 }, { id: 'r', kind: 'revolve', sketch: 's', axis: { origin: [0, 0], direction: 'y' }, angle: 360 }]);
  const axial = projectBrepHiddenLines([torus], { toward: [0, -1, 0], up: [0, 0, 1] });
  assert.ok(axial.edges.some(e => e.circle && Math.abs(e.circle.radius - 15) < 1e-8));
  assert.ok(axial.edges.every(e => e.pieces.every(p => p.visible)));
});

test('one existing circular budget charges body setup, cached/failed queries and front predicates', () => {
  const a = native(), b = native(), pa = pair(a), pb = pair(b);
  for (const [body, p] of [[a, pa], [b, pb]]) { const alone = circleSilhouetteSupport(VIEW.toward); for (let i = 0; i < 16000; i++) assert.ok(alone.convexRim(body, p.edge, ...p.faces)); }
  const shared = circleSilhouetteSupport(VIEW.toward);
  assert.throws(() => { for (let i = 0; i < 32000; i++) { const body = i % 2 ? a : b, p = i % 2 ? pa : pb; shared.convexRim(body, p.edge, ...p.faces); } }, /Circular silhouette coefficient work budget exceeded/);
  const failed = circleSilhouetteSupport(VIEW.toward), shadow = { ...pa.edge };
  for (let i = 0; i < 20000; i++) assert.equal(failed.convexRim(a, shadow, ...pa.faces), null);
  assert.throws(() => { for (let i = 0; i < 20000; i++) failed.convexRim(a, shadow, ...pa.faces); }, /Circular silhouette coefficient work budget exceeded/);
  const query = circleSilhouetteSupport(VIEW.toward).convexRim(a, pa.edge, ...pa.faces); assert.ok(query);
  assert.throws(() => { for (let i = 0; i < 40000; i++) query([15, 10, 0]); }, /Circular silhouette coefficient work budget exceeded/);
  const large = { ...a, loops: a.loops.map((loop, i) => i ? loop : { ...loop, coedges: new Array(2000001) }) };
  assert.throws(() => circleSilhouetteSupport(VIEW.toward).convexRim(large, pa.edge, ...pa.faces), /Circular silhouette coefficient work budget exceeded/);
});
