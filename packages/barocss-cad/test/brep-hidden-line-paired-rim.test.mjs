import test from 'node:test';
import assert from 'node:assert/strict';
import {
  prismaticExtrude, brepFromPrismatic, checkBrep, faceGeometry,
  curveDomain, evaluateCurve, projectBrepHiddenLines, tessellateBrep, transformBrep, mergeBreps,
} from '../dist/index.js';
import { circleSilhouetteSupport } from '../dist/brep/brep-hidden-circle-support.js';

const VIEW = { toward: [275, -420, 235], up: [0, 0, 1] };
const R = 35, INNER = 23.5, LOW = 28, HIGH = 48, TAU = 2 * Math.PI;
const theta = Math.atan2(275, 420), frontAngle = (theta + .5236293967630139) / 2;
const backAngle = (-2.617996234664054 + theta - Math.PI) / 2;
const at = (angle, z = LOW) => [R * Math.cos(angle), R * Math.sin(angle), z];
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
const near = (a, b, eps = 1e-8) => assert.ok(Math.abs(a - b) <= eps, `${a} differs from ${b}`);
function annulus() {
  const arc = (r, t0, sweep) => ({ kind: 'arc', c: [0, 0], r, t0, sweep });
  return brepFromPrismatic(prismaticExtrude([
    [arc(R, 0, Math.PI), arc(R, Math.PI, Math.PI)],
    [arc(INNER, 0, -Math.PI), arc(INNER, -Math.PI, -Math.PI)],
  ], LOW, HIGH), { id: 'paired-rim' });
}
function pair(body, half, z = LOW) {
  const matches = body.edges.flatMap(edge => {
    const [lo, hi] = curveDomain(edge.curve), point = evaluateCurve(edge.curve, (lo + hi) / 2);
    if (Math.abs(point[2] - z) > 1e-8 || Math.abs(Math.hypot(point[0], point[1]) - R) > 1e-8 || half * point[1] <= 0) return [];
    const faces = body.faces.filter(face => face.loops.some(loop => body.coedges.some(use => use.loop === loop && use.edge === edge.id)));
    const cylinder = faces.find(face => { const g = faceGeometry(face); return g.kind === 'cylinder' && Math.abs(g.r - R) <= 1e-8; });
    const cap = faces.find(face => { const g = faceGeometry(face); return g.kind === 'plane' && Math.abs(g.o[2] - z) <= 1e-8; });
    return cylinder && cap ? [{ edge, faces, cylinder, cap }] : [];
  });
  assert.equal(matches.length, 1, 'Resolve one actual outer native half and both adjacent faces');
  const p = matches[0]; assert.equal(p.faces.length, 2); return p;
}
function certificate(body, half, toward, z = LOW) {
  const p = pair(body, half, z), result = circleSilhouetteSupport(toward).convexRim(body, p.edge, ...p.faces);
  return { ...p, result };
}
function epsilon(body) {
  // Same source rule as HLR: 1e-5 times the actual tessellated world-box diagonal.
  const { positions } = tessellateBrep(body, { segmentsPerQuarter: 12 }), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) { const k = i % 3; lo[k] = Math.min(lo[k], positions[i]); hi[k] = Math.max(hi[k], positions[i]); }
  return 1e-5 * Math.max(1e-6, Math.hypot(...hi.map((v, i) => v - lo[i])));
}
const project = (p, q) => [dot(q, p.right), dot(q, p.up)];
const name = edge => edge.name ?? edge.id;
function intervals(projection, edge) {
  const projected = projection.edges.find(row => row.name === name(edge)); assert.ok(projected?.circle);
  const A = projection.right, B = projection.up, det = A[0] * B[1] - A[1] * B[0]; assert.ok(Math.abs(det) > .01);
  const inverse = q => [(B[1] * q[0] - A[1] * q[1]) / det, (-B[0] * q[0] + A[0] * q[1]) / det];
  return projected.pieces.filter(piece => piece.visible && piece.ink !== false).map(piece => {
    const c = piece.curve; assert.equal(c.kind, 'arc');
    const u = inverse(c.u), v = inverse(c.v); near(Math.hypot(...u), R); near(Math.hypot(...v), R); near(dot(u, v), 0);
    const offset = Math.atan2(u[1], u[0]), sign = Math.sign(u[0] * v[1] - u[1] * v[0]);
    const ends = [offset + sign * c.t0, offset + sign * c.t1]; return { lo: Math.min(...ends), hi: Math.max(...ends), curve: c };
  });
}
function visibleAt(projection, edge, angle) {
  return intervals(projection, edge).some(r => [-2, -1, 0, 1, 2].some(k => angle + k * TAU >= r.lo - 1e-8 / R && angle + k * TAU <= r.hi + 1e-8 / R));
}
function planeUse(body, p) { return body.coedges.find(use => use.edge === p.edge.id && p.cap.loops.includes(use.loop)); }
function removePlanePC(body, halves) {
  const copy = structuredClone(body);
  for (const half of halves) delete planeUse(copy, pair(copy, half)).pcurve;
  return copy;
}

test('paired native cap PCs retain the complete lower front rim, both joins and robust rear occlusion', () => {
  const body = annulus(), before = JSON.stringify(body), p = projectBrepHiddenLines([body], VIEW), eps = epsilon(body);
  assert.equal(checkBrep(body, { strict: true }).valid, true);
  const halves = [-1, 1].map(half => pair(body, half));
  const ranges = halves.flatMap(part => intervals(p, part.edge)).flatMap(r => [-2, -1, 0, 1, 2].map(k => ({ lo: r.lo + k * TAU, hi: r.hi + k * TAU }))).filter(r => r.hi >= theta - Math.PI && r.lo <= theta).sort((a, b) => a.lo - b.lo);
  let end = theta - Math.PI;
  for (const r of ranges) { assert.ok(r.lo <= end + 1e-8 / R, 'A complete native front interval must not have a gap'); end = Math.max(end, r.hi); }
  assert.ok(end >= theta - 1e-8 / R);
  for (const half of [-1, 1]) {
    const angle = half > 0 ? theta : theta - Math.PI, q = at(angle), xy = project(p, q);
    assert.equal(visibleAt(p, pair(body, half).edge, angle), true);
    const lines = p.edges.filter(edge => edge.cylinder && Math.abs(edge.cylinder.radius - R) <= 1e-8).flatMap(edge => edge.pieces.filter(piece => piece.visible && piece.ink !== false && piece.curve.kind === 'line').map(piece => piece.curve));
    assert.ok(lines.some(line => Math.min(...[line.a, line.b].map(v => Math.hypot(v[0] - xy[0], v[1] - xy[1]))) < 1e-7), 'Actual native generator must join its own lower rim');
  }
  assert.equal(visibleAt(p, pair(body, -1).edge, backAngle), false);
  // Only robust rear samples are asserted hidden; the unchanged epsilon has a separate fallback test below.
  for (let i = 0; i <= 128; i++) {
    const angle = -2.617996234664054 + (theta - Math.PI + 2.617996234664054) * i / 128;
    const depth = -2 * R * (Math.cos(angle) * p.toward[0] + Math.sin(angle) * p.toward[1]) / (p.toward[0] ** 2 + p.toward[1] ** 2);
    if (depth > 2 * eps) assert.equal(visibleAt(p, pair(body, -1).edge, angle), false);
  }
  assert.equal(JSON.stringify(body), before);
});

test('actual half-bound native/chord, cap reversal and unchanged depth-bias controls are nonvacuous', () => {
  const body = annulus(), p = projectBrepHiddenLines([body], VIEW), eps = epsilon(body), front = certificate(body, 1, p.toward).result, back = certificate(body, -1, p.toward).result;
  assert.ok(front?.nativeHidden && back?.nativeHidden);
  assert.equal(front(at(frontAngle)), true); assert.equal(back(at(backAngle)), false);
  assert.equal(back.nativeHidden(at(backAngle), eps), true);
  const q = at(backAngle), chord = [q[0] * Math.cos(Math.PI / 48), q[1] * Math.cos(Math.PI / 48), LOW];
  assert.equal(back.nativeHidden(chord, eps), false);
  assert.equal(front.nativeHidden(at(theta), eps), false);
  assert.equal(back.nativeHidden(at(backAngle), 10), false);
  const top = certificate(body, 1, p.toward, HIGH).result; assert.ok(top?.nativeHidden);
  assert.equal(top.nativeHidden(at(2.15, HIGH), eps), false);
  const reverse = p.toward.map(v => -v), bottomReverse = certificate(body, -1, reverse).result, topReverse = certificate(body, 1, reverse, HIGH).result;
  assert.ok(bottomReverse?.nativeHidden && topReverse?.nativeHidden);
  assert.equal(bottomReverse.nativeHidden(at(backAngle), eps), false);
  assert.equal(topReverse.nativeHidden(at(.55, HIGH), eps), true);
});

test('complete pcurve and no-PC representations have identical physical visibility', () => {
  const body = annulus(), p = projectBrepHiddenLines([body], VIEW), noPC = removePlanePC(body, [-1, 1]);
  assert.equal(checkBrep(noPC, { strict: true }).valid, true);
  assert.deepEqual(projectBrepHiddenLines([noPC], VIEW), p);
  const legacy = certificate(removePlanePC(body, [-1]), -1, p.toward).result;
  assert.ok(legacy?.nativeHidden); assert.equal(legacy.nativeHidden(at(backAngle), epsilon(body)), true);
});

test('malformed complete bindings decline while a consistent full edge/PC reversal remains admitted', () => {
  const body = annulus(), toward = projectBrepHiddenLines([body], VIEW).toward;
  const mutations = [
    ['PC pole', (_b, _p, use) => { use.pcurve.controlPoints[1][0] += 1e-5; }],
    ['PC weight', (_b, _p, use) => { use.pcurve.weights[1] += .01; }],
    ['PC reversal only', (_b, _p, use) => { use.pcurve.controlPoints.reverse(); use.pcurve.weights.reverse(); }],
    ['partial PC domain', (_b, _p, use) => { use.pcurve.knots[5] = .75; }],
    ['noncanonical cap chart', (_b, p) => { p.cap.surface.controlPoints[1][1][0] += .1; }],
    ['wrong twin', (_b, _p, use) => { use.twin = 'not-a-twin'; }],
    ['inner cap loop', (b, _p, use) => { b.loops.find(loop => loop.id === use.loop).kind = 'inner'; }],
    ['partial cylinder trim', (b, p) => { b.loops.find(loop => loop.id === p.cylinder.loops[0]).coedges.pop(); }],
    ['inward cylinder', (_b, p) => { p.cylinder.sense = p.cylinder.sense === 'forward' ? 'reversed' : 'forward'; }],
  ];
  for (const [label, mutate] of mutations) {
    const b = structuredClone(body), p = pair(b, 1); mutate(b, p, planeUse(b, p));
    assert.equal(circleSilhouetteSupport(toward).convexRim(b, p.edge, ...p.faces), null, label);
  }
  for (const half of [-1, 1]) {
    const b = structuredClone(body), p = pair(b, half), c = p.edge.curve, [a, z] = curveDomain(c);
    c.controlPoints.reverse(); c.weights.reverse(); c.knots = c.knots.reverse().map(k => a + z - k); p.edge.vertices.reverse();
    for (const use of b.coedges.filter(use => use.edge === p.edge.id)) { use.sense = use.sense === 'forward' ? 'reversed' : 'forward'; const pc = use.pcurve, [lo, hi] = curveDomain(pc); pc.controlPoints.reverse(); pc.weights.reverse(); pc.knots = pc.knots.reverse().map(k => lo + hi - k); }
    const result = circleSilhouetteSupport(toward).convexRim(b, p.edge, ...p.faces); assert.ok(result?.nativeHidden);
    assert.equal(result.nativeHidden(at(half > 0 ? frontAngle : backAngle), epsilon(body)), half < 0);
  }
});

test('a real opaque foreground body still hides an admitted front rim in separate and merged scenes', () => {
  const body = annulus(), p = projectBrepHiddenLines([body], VIEW), edge = pair(body, 1).edge, q = at(frontAngle);
  const ring = [[-.2, -.2], [.2, -.2], [.2, .2], [-.2, .2]].map((a, i, points) => ({ kind: 'line', a, b: points[(i + 1) % points.length] }));
  const cover = brepFromPrismatic(prismaticExtrude([ring], 0, 1), { id: 'cover' });
  const matrix = [0, 1, 2].flatMap(i => [p.right[i], p.up[i], p.toward[i]]), offset = q.map((v, i) => v + 3 * p.toward[i]);
  const placed = transformBrep(cover, { matrix, offset }); assert.equal(checkBrep(placed, { strict: true }).valid, true);
  assert.equal(visibleAt(p, edge, frontAngle), true);
  for (const bodies of [[body, placed], [mergeBreps([body, placed], { family: 'test', id: 'paired-rim-cover' })]]) assert.equal(visibleAt(projectBrepHiddenLines(bodies, VIEW), edge, frontAngle), false);
});
