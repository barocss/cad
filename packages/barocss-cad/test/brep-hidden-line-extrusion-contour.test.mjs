import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, mergeBreps, projectBrepHiddenLines, transformBrep } from '../dist/index.js';
import { cubicExtrusionSilhouette } from '../dist/brep/brep-hidden-extrusion-support.js';
import { ensureCadPartsPlugin } from './_sibling-plugins.mjs';
await ensureCadPartsPlugin();
const RIGHT = { toward: [1, 0, 0], up: [0, 0, 1] };
const part = features => evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features }).outputs[0].brep;
const cam = () => part([{ id: 'f', kind: 'cam', base: 20, follower: 'flat', thickness: 8, segments: [{ angle: 120, to: 8, law: 'polynomial-345' }, { angle: 60 }, { angle: 120, to: 0, law: 'modified-trapezoid' }, { angle: 60 }] }]);
function pair(body, y = 20) {
  const edge = body.edges.find(e => e.curve.degree === 1 && e.curve.controlPoints.length === 2 && Math.abs(e.curve.controlPoints[0][0]) < 1e-10 && Math.abs(e.curve.controlPoints[0][1] - y) < 1e-10 && Math.abs(e.curve.controlPoints[0][2] - e.curve.controlPoints[1][2]) > 7.9);
  assert.ok(edge);
  const faces = body.faces.filter(face => face.loops.some(id => body.loops.find(loop => loop.id === id).coedges.some(id => body.coedges.find(use => use.id === id).edge === edge.id)));
  assert.equal(faces.length, 2); return { edge, faces };
}
const qualifies = (body, view = RIGHT.toward, y = 20) => { const { edge, faces } = pair(body, y); return cubicExtrusionSilhouette(view)(body, edge, ...faces); };
const visible = (projection, edge) => projection.edges.find(e => e.name === `${edge.id}~sil`)?.pieces.filter(p => p.visible && p.ink !== false) ?? [];
const lineCovers = (pieces, point) => pieces.some(p => { const c = p.curve; if (c.kind !== 'line') return false; const dx = c.b[0] - c.a[0], dy = c.b[1] - c.a[1], length = dx * dx + dy * dy, t = length ? ((point[0] - c.a[0]) * dx + (point[1] - c.a[1]) * dy) / length : 0; return t >= 0 && t <= 1 && Math.hypot(point[0] - c.a[0] - t * dx, point[1] - c.a[1] - t * dy) <= 1e-8; });

test('the actual fitted cam retains both full straight outer contours at native G1 joins', () => {
  const body = cam(), before = JSON.stringify(body), projection = projectBrepHiddenLines([body], RIGHT);
  for (const y of [20, -28]) { const { edge } = pair(body, y), pieces = visible(projection, edge); assert.equal(qualifies(body, RIGHT.toward, y), true); for (let i = 0; i <= 32; i++) assert.ok(lineCovers(pieces, [y, i / 4]), `whole native 8mm span ${y},${i}`); }
  assert.equal(JSON.stringify(body), before);
  // End-on all-zero fields and a nearby, genuinely different direction must not
  // qualify. Their ordinary face contour generation remains available.
  assert.equal(qualifies(body, [0, 0, 1]), false); assert.equal(qualifies(body, [1, 1e-6, 0]), false);
});

test('an exact rigid axis permutation preserves the whole native contour proof', () => {
  const body = cam(), moved = transformBrep(body, { matrix: [0, -1, 0, 1, 0, 0, 0, 0, 1], offset: [0, 0, 3] });
  const original = pair(body), edge = moved.edges.find(e => e.id === original.edge.id), faces = original.faces.map(f => moved.faces.find(g => g.id === f.id));
  assert.equal(cubicExtrusionSilhouette([0, 1, 0])(moved, edge, ...faces), true);
  const projection = projectBrepHiddenLines([moved], { toward: [0, 1, 0], up: [0, 0, 1] });
  for (let i = 0; i <= 32; i++) assert.ok(lineCovers(visible(projection, edge), [20, 3 + i / 4]));
});

test('whole coefficients reject a near tangent, altered weights, nonextrusion and non-extremal G1 partition', () => {
  for (const mutate of [
    ({ faces }) => { const p = faces[0].surface.controlPoints; p[1][0][1] += 1e-6; p[1][1][1] += 1e-6; },
    ({ faces }) => { faces[0].surface.weights[1][0] = 1.0001; },
    ({ faces }) => { faces[0].surface.controlPoints[1][1][0] += 1e-6; },
    ({ faces }) => { faces[0].sense = 'reversed'; },
    ({ faces }) => { for (const row of faces[1].surface.controlPoints) for (const p of row) p[1] = 40 - p[1]; },
  ]) { const body = cam(), p = pair(body); mutate(p); assert.equal(cubicExtrusionSilhouette(RIGHT.toward)(body, p.edge, ...p.faces), false); }
});

test('a whole line must match the exact projected station and span; only declared depth weld is permitted', () => {
  for (const mutate of [
    ({ edge }) => { edge.curve.controlPoints[0][2] += 1; edge.curve.controlPoints[1][2] -= 1; },
    ({ edge }) => { for (const p of edge.curve.controlPoints) p[1] += edge.tolerance / 2; },
    ({ edge }) => { for (const p of edge.curve.controlPoints) p[0] += 2 * edge.tolerance; },
  ]) { const body = cam(), p = pair(body); mutate(p); assert.equal(cubicExtrusionSilhouette(RIGHT.toward)(body, p.edge, ...p.faces), false); }
  const body = cam(), p = pair(body); for (const point of p.edge.curve.controlPoints) point[0] += p.edge.tolerance / 2;
  assert.equal(cubicExtrusionSilhouette(RIGHT.toward)(body, p.edge, ...p.faces), true);
  // At an exactly represented unit depth bound, the following binary64 is outside.
  const exact = cam(), q = pair(exact, -28); q.edge.tolerance = 1;
  for (const face of q.faces) for (const row of face.surface.controlPoints) if (Math.abs(row[0][1] + 28) < 1e-12 && Math.abs(row[0][0]) < 1e-10) { row[0][0] = 0; row[1][0] = 0; }
  for (const point of q.edge.curve.controlPoints) point[0] = 1;
  assert.equal(cubicExtrusionSilhouette(RIGHT.toward)(exact, q.edge, ...q.faces), true);
  for (const point of q.edge.curve.controlPoints) point[0] = 1 + Number.EPSILON;
  assert.equal(cubicExtrusionSilhouette(RIGHT.toward)(exact, q.edge, ...q.faces), false);
});

test('actual coedge ownership and provided pcurves must bind the complete native interval', () => {
  const body = cam(), p = pair(body);
  for (const face of p.faces) {
    const use = body.coedges.find(c => c.edge === p.edge.id && face.loops.includes(c.loop)), S = face.surface, u = Math.abs(S.controlPoints[0][0][1] - 20) < 1e-10 && Math.abs(S.controlPoints[0][0][0]) < 1e-10 ? 0 : 1;
    use.pcurve = { kind: 'curve', id: `pc-${face.id}`, degree: 1, knots: [0, 0, 1, 1], controlPoints: [[u, 0, 0], [u, 1, 0]], weights: [1, 1] };
  }
  assert.equal(cubicExtrusionSilhouette(RIGHT.toward)(body, p.edge, ...p.faces), true);
  const use = body.coedges.find(c => c.edge === p.edge.id);
  for (const mutate of [pc => { pc.controlPoints[0][1] = .2; pc.controlPoints[1][1] = .8; }, pc => { pc.controlPoints[0][0] = .5; }, pc => { pc.controlPoints.reverse(); }, pc => { pc.weights = [Infinity, Infinity]; }]) {
    const old = structuredClone(use.pcurve); mutate(use.pcurve); assert.equal(cubicExtrusionSilhouette(RIGHT.toward)(body, p.edge, ...p.faces), false); use.pcurve = old;
  }
  body.loops.find(l => l.id === use.loop).coedges.push(use.id);
  assert.equal(cubicExtrusionSilhouette(RIGHT.toward)(body, p.edge, ...p.faces), false);
});

test('foreign and same-BRep separate-body faces still hide the middle of a restored contour', () => {
  const body = cam(), { edge } = pair(body), cover = part([{ id: 's', kind: 'sketch', profile: 'rectangle', min: [100, 19.8], max: [101, 20.2] }, { id: 'e', kind: 'extrude', sketch: 's', from: 2, height: 4 }]);
  for (const bodies of [[body, cover], [mergeBreps([body, cover], { family: 'test', id: 'joined' })]]) {
    const projection = projectBrepHiddenLines(bodies, RIGHT), pieces = visible(projection, edge);
    assert.equal(lineCovers(pieces, [20, 4]), false); assert.ok(lineCovers(pieces, [20, 1])); assert.ok(lineCovers(pieces, [20, 7]));
    assert.ok(projection.edges.find(e => e.name === `${edge.id}~sil`)?.pieces.some(piece => !piece.visible), 'the true foreground interval stays hidden');
  }
});

test('successful queries use one shared cap across bodies; failed queries are also charged', () => {
  const a = cam(), b = cam(), pa = pair(a), pb = pair(b);
  for (const [body, p] of [[a, pa], [b, pb]]) { const alone = cubicExtrusionSilhouette(RIGHT.toward); for (let i = 0; i < 2500; i++) assert.equal(alone(body, p.edge, ...p.faces), true); }
  const shared = cubicExtrusionSilhouette(RIGHT.toward);
  assert.throws(() => { for (let i = 0; i < 5000; i++) shared(i % 2 ? a : b, i % 2 ? pa.edge : pb.edge, ...(i % 2 ? pa.faces : pb.faces)); }, /coefficient work budget exceeded/);
  const invalid = cam(), q = pair(invalid), failed = cubicExtrusionSilhouette(RIGHT.toward); q.edge.curve.weights[0] = 2;
  for (let i = 0; i < 30000; i++) assert.equal(failed(invalid, q.edge, ...q.faces), false);
  assert.throws(() => { for (let i = 0; i < 1251; i++) failed(invalid, q.edge, ...q.faces); }, /coefficient work budget exceeded/);
});
