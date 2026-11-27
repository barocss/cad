import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, projectBrepHiddenLines, transformBrep, subdBrep, checkBrep } from '../dist/index.js';
import { hiddenGeneratorAlias } from '../dist/brep/brep-hidden-alias.js';

const part = features => evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features }).outputs.map(o => o.brep);
const plate = () => part([{ id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] }, { id: 'n1', kind: 'extrude', sketch: 'n0', height: 8 }, { id: 'n2', kind: 'hole', target: 'n1', center: [32, 16], radius: 4 }]);
const cylinder = () => part([{ id: 'n0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 }, { id: 'n1', kind: 'extrude', sketch: 'n0', height: 10 }]);
const FRONT = { toward: [0, -1, 0], up: [0, 0, 1] }, TOP = { toward: [0, 0, 1], up: [0, 1, 0] }, ISO = { toward: [1, -1, 1], up: [0, 0, 1] };
const pieces = (pr, visible) => pr.edges.flatMap(e => e.pieces.filter(p => p.ink !== false && p.visible === visible).map(p => ({ ...p.curve, edge: e })));
const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;
const lineIs = (c, a, b, tol = 1e-9) => (near(c.a[0], a[0], tol) && near(c.a[1], a[1], tol) && near(c.b[0], b[0], tol) && near(c.b[1], b[1], tol)) || (near(c.a[0], b[0], tol) && near(c.a[1], b[1], tol) && near(c.b[0], a[0], tol) && near(c.b[1], a[1], tol));

test('a plate with a through hole: outline visible, the hole as two exact hidden lines in the front view', () => {
  const pr = projectBrepHiddenLines(plate(), FRONT);
  assert.deepEqual([pr.right, pr.up].map(v => v.map(x => Math.round(x * 1e9) / 1e9 + 0)), [[1, 0, 0], [0, 0, 1]]);
  const vis = pieces(pr, true), hid = pieces(pr, false);
  assert.equal(vis.length, 4, 'the four sides of the outline');
  for (const [a, b] of [[[0, 0], [64, 0]], [[64, 0], [64, 8]], [[0, 8], [64, 8]], [[0, 0], [0, 8]]]) assert.ok(vis.some(c => c.kind === 'line' && lineIs(c, a, b)), `outline ${a}–${b}`);
  // The back edges and the hole's rims lie on the outline: visible lines take precedence.
  assert.equal(hid.length, 2);
  for (const x of [28, 36]) assert.ok(hid.some(c => c.kind === 'line' && lineIs(c, [x, 0], [x, 8])), `hidden hole wall at x = ${x}`);
  assert.deepEqual(pr.min, [0, 0]); assert.deepEqual(pr.max, [64, 8]);
});

test('the top view shows the hole as an exact circle with its radius and centre', () => {
  const pr = projectBrepHiddenLines(plate(), TOP);
  const arcs = pieces(pr, true).filter(c => c.kind === 'arc');
  assert.ok(arcs.length >= 1);
  for (const a of arcs) {
    assert.ok(near(a.center[0], 32) && near(a.center[1], 16), 'centred on the hole');
    assert.ok(near(Math.hypot(...a.u), 4) && near(Math.hypot(...a.v), 4) && near(a.u[0] * a.v[0] + a.u[1] * a.v[1], 0), 'a true circle of radius 4');
    assert.equal(a.edge.kind, 'circle'); assert.ok(near(a.edge.circle.radius, 4)); assert.deepEqual(a.edge.circle.center.map(x => Math.round(x * 1e9) / 1e9), [32, 16, 8]);
  }
  assert.ok(near(arcs.reduce((t, a) => t + a.t1 - a.t0, 0), 2 * Math.PI, 1e-9), 'the whole circle');
  assert.equal(pieces(pr, false).length, 0, 'the bottom rim lies under the top one');
  // Edges carry their persistent names, and their 3D ends.
  const edge = pr.edges.find(e => e.name === 'n1.side0|n1.top');
  assert.ok(edge && edge.kind === 'line'); assert.deepEqual(edge.ends.map(p => p.map(x => Math.round(x))).sort(), [[0, 0, 8], [64, 0, 8]]);
});

test('a cylinder seen at an angle: exact silhouettes, and its base hidden from where they touch it', () => {
  const pr = projectBrepHiddenLines(cylinder(), ISO);
  const sil = pr.edges.filter(e => e.kind === 'silhouette');
  assert.equal(sil.length, 2);
  const s = Math.SQRT1_2 * 5;
  for (const e of sil) {
    assert.equal(e.pieces.length, 1); assert.ok(e.pieces[0].visible); assert.equal(e.pieces[0].curve.kind, 'line');
    const [a, b] = e.ends; assert.ok(near(Math.abs(a[0]), s, 1e-9) && near(a[0], a[1], 1e-9) && near(Math.abs(a[2] - b[2]), 10), 'a generator on the exact surface, the full height');
  }
  // The base circle turns hidden where the silhouettes meet it (45° round from the X axis), to within
  // the facets that hide it.
  const base = pr.edges.filter(e => e.kind === 'circle' && e.circle.center[2] === 0);
  const cuts = base.flatMap(e => e.pieces.flatMap(p => [p.curve.t0, p.curve.t1]));
  assert.ok(cuts.some(t => near(Math.abs(t), Math.PI / 4, 1e-4)) && cuts.some(t => near(Math.abs(t), 3 * Math.PI / 4, 1e-4)), String(cuts));
  assert.ok(base.some(e => e.pieces.some(p => !p.visible)), 'its back half is hidden');
  // The top rim is all visible.
  assert.ok(pr.edges.filter(e => e.kind === 'circle' && e.circle.center[2] === 10).every(e => e.pieces.every(p => p.visible)));
});

test('through a wide hole the far rim of its bottom shows, exactly where the sight line clears the top', () => {
  const holed = r => part([{ id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] }, { id: 'n1', kind: 'extrude', sketch: 'n0', height: 8 }, { id: 'n2', kind: 'hole', target: 'n1', center: [32, 16], radius: r }]);
  const bottomVisible = pr => pr.edges.filter(e => e.kind === 'circle' && near(e.circle.center[2], 0, 1e-9)).flatMap(e => e.pieces.filter(p => p.visible).map(p => p.curve));
  assert.equal(bottomVisible(projectBrepHiddenLines(holed(4), ISO)).length, 0, 'a narrow hole hides its bottom');
  const arcs = bottomVisible(projectBrepHiddenLines(holed(6), ISO));
  assert.equal(arcs.length, 1);
  // Visible where the chord along the sight line (2r·−cos(θ + 45°)) is longer than the 8 mm depth's run, 8 / tan 35.26°.
  const run = 8 * Math.SQRT2, half = Math.acos(run / 12);
  assert.ok(near(arcs[0].t0, Math.PI * 3 / 4 - half, 0.01) && near(arcs[0].t1, Math.PI * 3 / 4 + half, 0.01), `${arcs[0].t0}–${arcs[0].t1}`);
});

test('a cylinder seen along its axis has no silhouette; seen side on, its rims are lines', () => {
  assert.equal(projectBrepHiddenLines(cylinder(), TOP).edges.filter(e => e.kind === 'silhouette').length, 0);
  const pr = projectBrepHiddenLines(cylinder(), FRONT);
  const vis = pieces(pr, true);
  for (const [a, b] of [[[-5, 0], [5, 0]], [[-5, 10], [5, 10]], [[-5, 0], [-5, 10]], [[5, 0], [5, 10]]]) assert.ok(vis.some(c => c.kind === 'line' && lineIs(c, a, b)), `${a}–${b}`);
  assert.equal(pieces(pr, false).length, 0);
});

test('a torus seen along its axis: both silhouette circles visible, nothing hidden', () => {
  const torus = part([{ id: 'n0', kind: 'sketch', profile: 'circle', center: [20, 0], radius: 5 }, { id: 'n1', kind: 'revolve', sketch: 'n0', axis: { origin: [0, 0], direction: 'y' }, angle: 360 }]);
  const pr = projectBrepHiddenLines(torus, { toward: [0, -1, 0], up: [0, 0, 1] });
  assert.equal(pieces(pr, false).length, 0);
  const radii = pieces(pr, true).flatMap(c => c.kind === 'polyline' ? c.points : c.kind === 'line' ? [c.a, c.b] : []).map(p => Math.hypot(p[0], p[1]));
  assert.ok(radii.length > 20);
  assert.ok(radii.every(r => near(r, 15, 0.05) || near(r, 25, 0.05)), 'on the inner or the outer equator');
  assert.ok(radii.some(r => r < 20) && radii.some(r => r > 20));
});

test('one body hides another behind it', () => {
  const near_ = part([{ id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] }, { id: 'n1', kind: 'extrude', sketch: 'n0', height: 10 }]);
  const far = part([{ id: 'n0', kind: 'sketch', profile: 'rectangle', min: [5, 20], max: [15, 30] }, { id: 'n1', kind: 'extrude', sketch: 'n0', height: 20 }]);
  const pr = projectBrepHiddenLines([...near_, ...far], FRONT);
  const hid = pieces(pr, false), vis = pieces(pr, true);
  // The far box's lower part is behind the near box: its sides are hidden up to z = 10, visible above.
  for (const x of [5, 15]) {
    assert.ok(hid.some(c => c.kind === 'line' && lineIs(c, [x, 0], [x, 10], 1e-5)), `hidden below at x = ${x}`);
    assert.ok(vis.some(c => c.kind === 'line' && lineIs(c, [x, 10], [x, 20], 1e-5)), `visible above at x = ${x}`);
  }
});

test('prefixes tell copies of one part apart', () => {
  const beside = part([{ id: 'n0', kind: 'sketch', profile: 'circle', center: [20, 0], radius: 5 }, { id: 'n1', kind: 'extrude', sketch: 'n0', height: 10 }]);
  const pr = projectBrepHiddenLines([...cylinder(), ...beside], FRONT, { prefixes: ['', 'inst1/'] });
  const own = pr.edges.map(e => e.name).filter(n => !n.startsWith('inst1/')), copy = pr.edges.map(e => e.name).filter(n => n.startsWith('inst1/'));
  assert.ok(own.length > 0); assert.deepEqual(copy.map(n => n.slice('inst1/'.length)).sort(), [...own].sort(), 'the same names under the prefix');
});

test('tangent edges on request: the fillet boundary with the top, not the seams of one surface', () => {
  const box = part([{ id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] }, { id: 'n1', kind: 'extrude', sketch: 'n0', height: 20 }, { id: 'n2', kind: 'fillet', target: 'n1', edges: ['n1.side0|n1.top'], radius: 6 }]);
  assert.equal(projectBrepHiddenLines(box, TOP).edges.filter(e => e.tangent).length, 0, 'off by default');
  const pr = projectBrepHiddenLines(box, TOP, { tangentEdges: true });
  const tangent = pr.edges.filter(e => e.tangent && e.pieces.some(p => p.visible));
  assert.equal(tangent.length, 1, tangent.map(e => e.name).join());
  const [p] = tangent[0].pieces; assert.equal(p.curve.kind, 'line');
  assert.ok(lineIs(p.curve, [0, 6], [40, 6], 1e-6), 'where the fillet meets the top, 6 mm in');
  // A cylinder's two halves meet smoothly on one surface: never a tangent edge.
  assert.equal(projectBrepHiddenLines(cylinder(), ISO, { tangentEdges: true }).edges.filter(e => e.tangent).length, 0);
});

test('an up direction along the view direction is refused', () => {
  assert.throws(() => projectBrepHiddenLines(cylinder(), { toward: [0, 0, 1], up: [0, 0, 2] }), /parallel/);
});

// A supported closed quad cage: wide flat end patches, rounded edges, G1 corner caps.
// Kept local to this kernel regression; no application or projection-package dependency.
function roundedHousing() {
  const c35 = Math.cos(35 * Math.PI / 180), s35 = Math.sin(35 * Math.PI / 180), c12 = Math.cos(12 * Math.PI / 180), s12 = Math.sin(12 * Math.PI / 180);
  const wrist = [80 * c35 + 65 * c12, 0, 47 + 80 * s35 + 65 * s12], origin = [wrist[0] + 18 * c12, 0, wrist[2] + 18 * s12];
  const coordinates = [[0, 1, 13, 14], [-6, -5, 5, 6], [-7, -6, 6, 7]], positions = [], faces = [], seen = new Map();
  const vertex = q => {
    const key = q.join(','); let index = seen.get(key);
    if (index === undefined) {
      index = positions.length / 3; seen.set(key, index);
      const x = coordinates[0][q[0]], y = coordinates[1][q[1]], z = coordinates[2][q[2]];
      positions.push(origin[0] + x * c12 - z * s12, y, origin[2] + x * s12 + z * c12);
    }
    return index;
  };
  const side = (axis, fixed, u, v, reverse) => {
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      const face = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]].map(([a, b]) => { const q = [0, 0, 0]; q[axis] = fixed; q[u] = a; q[v] = b; return vertex(q); });
      faces.push(reverse ? face.reverse() : face);
    }
  };
  side(0, 0, 1, 2, true); side(0, 3, 1, 2, false); side(1, 0, 0, 2, false); side(1, 3, 0, 2, true); side(2, 0, 0, 1, true); side(2, 3, 0, 1, false);
  return subdBrep({ positions, faces }, { id: 'housing' });
}
const HOUSING_VIEW = { toward: [275, -420, 235], up: [0, 0, 1] };
function curvePolyline(c) {
  if (c.kind === 'line') return [c.a, c.b];
  if (c.kind === 'polyline') return c.points;
  const n = Math.max(2, Math.ceil(Math.abs(c.t1 - c.t0) / (Math.PI / 32)));
  return Array.from({ length: n + 1 }, (_, i) => { const t = c.t0 + (c.t1 - c.t0) * i / n; return [c.center[0] + c.u[0] * Math.cos(t) + c.v[0] * Math.sin(t), c.center[1] + c.u[1] * Math.cos(t) + c.v[1] * Math.sin(t)]; });
}
function inkLength(pr, visible, prefix = '') {
  let length = 0;
  for (const edge of pr.edges) if (edge.name.startsWith(prefix)) for (const piece of edge.pieces) if (piece.visible === visible && piece.ink !== false) {
    const pts = curvePolyline(piece.curve); for (let i = 1; i < pts.length; i++) length += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return length;
}

test('an exposed rounded SubD housing has no outer-contour gaps at smooth native patch seams', () => {
  const body = roundedHousing(), pr = projectBrepHiddenLines([body], HOUSING_VIEW), nodes = [], links = [];
  assert.equal(checkBrep(body).valid, true);
  for (const edge of pr.edges) for (const piece of edge.pieces) if (piece.visible && piece.ink !== false) {
    const pts = curvePolyline(piece.curve);
    const ends = [];
    for (const p of [pts[0], pts.at(-1)]) {
      let index = nodes.findIndex(n => Math.hypot(n.p[0] - p[0], n.p[1] - p[1]) < 1e-5);
      if (index < 0) { index = nodes.length; nodes.push({ p, degree: 0 }); }
      nodes[index].degree++; ends.push(index);
    }
    links.push(ends);
  }
  assert.ok(nodes.length > 4);
  assert.equal(nodes.filter(n => n.degree === 1).length, 0, 'the exposed closed solid must not lose short silhouette ends to its smooth adjacent patch facets');
  assert.ok(nodes.every(n => n.degree === 2), 'one closed exterior, without artificial tangent seam lines');
  const seen = new Set([0]), queue = [0];
  for (const node of queue) for (const [a, b] of links) {
    const next = a === node ? b : b === node ? a : undefined;
    if (next !== undefined && !seen.has(next)) { seen.add(next); queue.push(next); }
  }
  assert.equal(seen.size, nodes.length, 'the convex housing has exactly one connected exterior contour');
});

test('smooth patch support does not erase a genuinely nearer independent occluder', () => {
  const body = roundedHousing(), solo = projectBrepHiddenLines([body], HOUSING_VIEW), R = solo.right, U = solo.up, T = solo.toward;
  const depth = Math.max(...body.vertices.map(v => v.point[0] * T[0] + v.point[1] * T[1] + v.point[2] * T[2]));
  const [block] = part([{ id: 's', kind: 'sketch', profile: 'rectangle', min: [(solo.min[0] + solo.max[0]) / 2, solo.min[1] - 1], max: [solo.max[0] + 1, solo.max[1] + 1] }, { id: 'e', kind: 'extrude', sketch: 's', from: depth + .03, height: .01 }]);
  const front = transformBrep(block, { matrix: [R[0], U[0], T[0], R[1], U[1], T[1], R[2], U[2], T[2]] });
  const together = projectBrepHiddenLines([body, front], HOUSING_VIEW, { prefixes: ['housing/', 'front/'] });
  assert.ok(inkLength(together, false, 'housing/') > 5, 'the external plate still hides real housing strokes');
  assert.ok(inkLength(together, true, 'housing/') < .8 * inkLength(solo, true), 'local smooth-neighbour support is not whole-body or all-face exclusion');
});

test('a concave native SubD torus retains genuine same-body self-occlusion', () => {
  const n = 24, m = 12, positions = [], faces = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
    const a = 2 * Math.PI * i / n, b = 2 * Math.PI * j / m, r = 20 + 6 * Math.cos(b);
    positions.push(r * Math.cos(a), r * Math.sin(a), 6 * Math.sin(b));
    faces.push([i * m + j, ((i + 1) % n) * m + j, ((i + 1) % n) * m + (j + 1) % m, i * m + (j + 1) % m]);
  }
  const body = subdBrep({ positions, faces }, { id: 'concave' }), report = checkBrep(body), pr = projectBrepHiddenLines([body], HOUSING_VIEW);
  assert.equal(report.valid, true); assert.equal(report.topology[0].genus, 1);
  assert.ok(inkLength(pr, true) > 10);
  assert.ok(inkLength(pr, false) > 1, 'front regions of the same concave body continue to hide its back silhouette');
});

test('hidden cylinder aliases retain raw sources while only native generators paint, across input owners', () => {
  const [b] = plate(), before = structuredClone(b);
  const check = (pr, prefix) => {
    const native = pr.edges.find(e => e.name === `${prefix}n2.side0#1|n2.side0#2#2~sil`);
    const alias = pr.edges.find(e => e.name === `${prefix}n2.side0#1~sil1`);
    assert.deepEqual(native.ends, [[36, 16, 0], [36, 16, 8]]);
    assert.equal(native.pieces.length, 1); assert.equal(native.pieces[0].visible, false);
    assert.equal(native.pieces[0].ink, undefined);
    assert.equal(alias.pieces.length, 1); assert.equal(alias.pieces[0].visible, false);
    assert.equal(alias.pieces[0].ink, false);
    assert.ok(near(alias.ends[0][2], 8) && near(alias.ends[1][2], 0), 'reverse source direction is preserved');
  };
  check(projectBrepHiddenLines([b], FRONT), '');
  // Even identical objects at identical positions remain different source owners.
  const copies = projectBrepHiddenLines([b, b], FRONT, { prefixes: ['a/', 'nested/b/'] });
  check(copies, 'a/'); check(copies, 'nested/b/');
  assert.equal(pieces(copies, false).length, 4);
  const moved = transformBrep(b, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 50, 0] });
  const depth = projectBrepHiddenLines([b, moved], FRONT, { prefixes: ['a/', 'b/'] });
  assert.equal(pieces(depth, false).length, 4, 'equal projection at a different depth is not merged');
  const reversed = projectBrepHiddenLines([moved, b], FRONT, { prefixes: ['b/', 'a/'] });
  assert.equal(pieces(reversed, false).length, 4);
  for (const prefix of ['a/', 'b/']) assert.equal(reversed.edges.filter(e => e.name.startsWith(prefix)).flatMap(e => e.pieces).filter(p => p.ink === false).length, 2);
  assert.deepEqual(b, before, 'projection does not mutate B-rep names or geometry');
});

test('hidden generator identity rejects partial overlap, depth, nearby lines and foreign owners or faces', () => {
  const source = { generator: { body: 0, faces: ['wallA', 'wallB'], native: true }, ends: [[36, 16, 0], [36, 16, 8]] };
  const alias = { generator: { body: 0, faces: ['wallA'], native: false }, ends: [[36, 16 + 4e-15, 8], [36, 16 + 4e-15, 0]] };
  assert.equal(hiddenGeneratorAlias(alias, source), true);
  for (const [label, changed] of [
    ['partial overlap', { ...alias, ends: [[36, 16, 2], [36, 16, 8]] }],
    ['different depth', { ...alias, ends: [[36, 17, 8], [36, 17, 0]] }],
    ['nearby not roundoff', { ...alias, ends: [[36 + 1e-7, 16, 8], [36 + 1e-7, 16, 0]] }],
    ['other input owner', { ...alias, generator: { ...alias.generator, body: 1 } }],
    ['other supporting face', { ...alias, generator: { ...alias.generator, faces: ['other'] } }],
    ['native source', { ...alias, generator: { ...alias.generator, native: true } }],
  ]) assert.equal(hiddenGeneratorAlias(changed, source), false, label);
  assert.equal(hiddenGeneratorAlias(alias, alias), false, 'face-on-face coincidence is not merged');
  const shifted = run => ({ ...run, ends: run.ends.map(p => p.map((x, k) => x + [1e6, -1e6, 1e6][k])) });
  assert.equal(hiddenGeneratorAlias(shifted(alias), shifted(source)), true, 'translated roundoff-equivalent endpoints');
  const changed = shifted(alias); changed.ends = changed.ends.map(p => [p[0], p[1] + 1e-6, p[2]]);
  assert.equal(hiddenGeneratorAlias(changed, shifted(source)), false, 'large translation does not turn a nearby generator into an alias');
});
