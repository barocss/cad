import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, projectBrepHiddenLines, transformBrep, subdBrep, checkBrep, buildBrep, lineCurve, brepFromTriangles, tessellateBrep } from '../dist/index.js';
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
  const ink = pieces(pr, true);
  assert.equal(ink.length, 4);
  const radii = ink.map(arc => {
    assert.equal(arc.kind, 'arc');
    assert.ok(Math.hypot(...arc.center) < 1e-8);
    assert.ok(near(arc.t1 - arc.t0, Math.PI, 1e-8));
    assert.ok(near(Math.hypot(...arc.u), Math.hypot(...arc.v), 1e-8));
    return Math.hypot(...arc.u);
  });
  assert.equal(radii.filter(r => near(r, 15, 1e-8)).length, 2);
  assert.equal(radii.filter(r => near(r, 25, 1e-8)).length, 2);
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

function guideNetwork(projection) {
  const nodes = [], links = [];
  // Smaller than0.05 pixels at the700px housing closeup; admits the existing
  // coincident-ink endpoint cover without claiming exact tessellated visibility.
  const tolerance = 1e-3;
  for (const edge of projection.edges) if (edge.faceGuide) for (const piece of edge.pieces) if (piece.visible && piece.ink !== false) {
    const points = curvePolyline(piece.curve), ends = [];
    let length = 0; for (let i = 1; i < points.length; i++) length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    if (length < tolerance) continue; // contract subpixel zero-length strokes, not actual loops
    for (const point of [points[0], points.at(-1)]) {
      let index = nodes.findIndex(node => Math.hypot(node.point[0] - point[0], node.point[1] - point[1]) < tolerance);
      if (index < 0) { index = nodes.length; nodes.push({ point, degree: 0 }); }
      nodes[index].degree++; ends.push(index);
    }
    links.push(ends);
  }
  const seen = new Set([0]), queue = [0];
  for (const node of queue) for (const [a, b] of links) {
    const next = a === node ? b : b === node ? a : undefined;
    if (next !== undefined && !seen.has(next)) { seen.add(next); queue.push(next); }
  }
  return { nodes, links, connected: seen.size === nodes.length };
}
function onTriangle(point, a, b, c) {
  const u = b.map((x, i) => x - a[i]), v = c.map((x, i) => x - a[i]), w = point.map((x, i) => x - a[i]);
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const length = Math.hypot(...n); if (!(length > 0)) return null;
  if (Math.abs(n.reduce((sum, value, i) => sum + value * w[i], 0)) / length > 1e-8) return null;
  let drop = 0; for (let axis = 1; axis < 3; axis++) if (Math.abs(n[axis]) > Math.abs(n[drop])) drop = axis;
  const i = (drop + 1) % 3, j = (drop + 2) % 3, determinant = u[i] * v[j] - u[j] * v[i];
  const x = (w[i] * v[j] - w[j] * v[i]) / determinant, y = (u[i] * w[j] - u[j] * w[i]) / determinant;
  return x >= -1e-7 && y >= -1e-7 && x + y <= 1 + 1e-7 ? { x, y } : null;
}

test('face guides reveal three logical rounded-box faces, not native patch seams or inset flat-region windows', () => {
  const body = roundedHousing(), before = JSON.stringify(body);
  const plain = projectBrepHiddenLines([body], HOUSING_VIEW), explicitOff = projectBrepHiddenLines([body], HOUSING_VIEW, { faceGuides: false });
  assert.deepEqual(explicitOff, plain);
  assert.deepEqual(projectBrepHiddenLines([body], HOUSING_VIEW, { tangentEdges: true, faceGuides: false }), projectBrepHiddenLines([body], HOUSING_VIEW, { tangentEdges: true }));
  const enabled = projectBrepHiddenLines([body], HOUSING_VIEW, { faceGuides: true }), guides = enabled.edges.filter(edge => edge.faceGuide);
  assert.ok(guides.length > 0);
  assert.ok(inkLength(enabled, true) > inkLength(plain, true) + 1);
  // Rounded portions may expose short mixed front/back prototype-region strokes.
  // The three front-facing logical directions define the primary large-face Y.
  const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);
  const primary = { ...enabled, edges: guides.filter(edge => edge.guideSource.directions.every(normal => dot(normal, enabled.toward) > 0)) };
  const graph = guideNetwork(primary);
  assert.equal(graph.connected, true, 'the three primary front-facing logical regions form one connected guide network');
  assert.equal(graph.nodes.filter(node => node.degree === 3).length, 1, 'one three-face junction');
  assert.equal(graph.nodes.filter(node => node.degree === 1).length, 3, 'three guide branches terminate at the visible outer contour');
  assert.ok(graph.nodes.every(node => node.degree >= 1 && node.degree <= 3), 'no patch-grid intersections');
  assert.equal(graph.links.length, graph.nodes.length - 1, 'no inset rectangles or extra closed guide loops');
  const mesh = tessellateBrep(body, { segmentsPerQuarter: 12 }), point = index => Array.from(mesh.positions.subarray(index * 3, index * 3 + 3));
  const groups = new Map();
  for (let vertex = 0; vertex < mesh.positions.length / 3; vertex++) {
    const key = point(vertex).join(','); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(vertex);
  }
  const smooth = Array.from({ length: mesh.positions.length / 3 }, (_, vertex) => {
    const own = Array.from(mesh.normals.subarray(3 * vertex, 3 * vertex + 3)), sum = [0, 0, 0];
    for (const other of groups.get(point(vertex).join(','))) {
      const normal = Array.from(mesh.normals.subarray(3 * other, 3 * other + 3));
      if (dot(own, normal) >= Math.cos(Math.PI / 8) * Math.hypot(...own) * Math.hypot(...normal)) for (let axis = 0; axis < 3; axis++) sum[axis] += normal[axis];
    }
    const length = Math.hypot(...sum); return sum.map(value => value / (length || 1));
  });
  for (const guide of guides) {
    const source = guide.guideSource;
    assert.equal(source.kind, 'normal-region-guide'); assert.equal(source.sampling, 'tessellation'); assert.equal(source.bodyIndex, 0);
    const face = body.faces.find(item => (item.name ?? item.id) === source.face), meshFace = mesh.faces.find(item => item.faceId === face?.id);
    assert.ok(meshFace, 'qualified source identifies the actual native face');
    for (const normal of source.directions) assert.ok(near(Math.hypot(...normal), 1, 1e-10));
    assert.ok(Math.abs(source.directions[0].reduce((sum, x, i) => sum + x * source.directions[1][i], 0)) < 1e-10, 'adjacent logical directions come from the six actual outward flat-region normals');
    for (const endpoint of guide.ends) {
      let supported = false, frontFacing = false;
      for (let t = meshFace.indexOffset; t < meshFace.indexOffset + meshFace.indexCount; t += 3) {
        const barycentric = onTriangle(endpoint, point(mesh.indices[t]), point(mesh.indices[t + 1]), point(mesh.indices[t + 2]));
        if (!barycentric) continue;
        supported = true;
        const weights = [1 - barycentric.x - barycentric.y, barycentric.x, barycentric.y], normal = [0, 0, 0];
        for (let corner = 0; corner < 3; corner++) for (let axis = 0; axis < 3; axis++) normal[axis] += weights[corner] * smooth[mesh.indices[t + corner]][axis];
        if (dot(normal, enabled.toward) >= -1e-7) { frontFacing = true; break; }
      }
      assert.equal(supported, true, `sampled guide endpoint ${guide.name} ${endpoint} lies on its reported actual tessellation, not a screen overlay`);
      assert.equal(frontFacing, true, 'guide endpoints face the camera in the documented interpolated silhouette normal field of a closed SubD solid');
    }
    assert.equal(guide.tangent, undefined, 'illustrative guides do not claim native tangent-edge identity');
  }
  assert.ok(plain.edges.every(edge => edge.faceGuide === undefined && edge.guideSource === undefined));
  assert.equal(JSON.stringify(body), before);
  for (const faceGuides of ['true', 1, null]) assert.throws(() => projectBrepHiddenLines([body], HOUSING_VIEW, { faceGuides }), /faceGuides must be a boolean/);
});

test('face guides stay absent when a native SubD body has no qualifying planar directions', () => {
  const cage = { positions: [-1,-1,-1, 1,-1,-1, 1,1,-1, -1,1,-1, -1,-1,1, 1,-1,1, 1,1,1, -1,1,1], faces: [[0,3,2,1],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]] };
  const body = subdBrep(cage, { id: 'soft_cube' });
  assert.deepEqual(projectBrepHiddenLines([body], ISO, { faceGuides: true }), projectBrepHiddenLines([body], ISO));
});

test('illustrative face guides retain genuine nearer-body occlusion', () => {
  const body = roundedHousing(), solo = projectBrepHiddenLines([body], HOUSING_VIEW, { faceGuides: true }), R = solo.right, U = solo.up, T = solo.toward;
  const depth = Math.max(...body.vertices.map(v => v.point[0] * T[0] + v.point[1] * T[1] + v.point[2] * T[2]));
  const [block] = part([{ id: 's', kind: 'sketch', profile: 'rectangle', min: [(solo.min[0] + solo.max[0]) / 2, solo.min[1] - 1], max: [solo.max[0] + 1, solo.max[1] + 1] }, { id: 'e', kind: 'extrude', sketch: 's', from: depth + .03, height: .01 }]);
  const front = transformBrep(block, { matrix: [R[0], U[0], T[0], R[1], U[1], T[1], R[2], U[2], T[2]] });
  const together = projectBrepHiddenLines([body, front], HOUSING_VIEW, { faceGuides: true, prefixes: ['housing/', 'front/'] });
  const onlyGuides = projection => ({ ...projection, edges: projection.edges.filter(edge => edge.faceGuide) });
  assert.ok(inkLength(onlyGuides(together), false, 'housing/') > 1, 'real occluders hide guide strokes');
  assert.ok(inkLength(onlyGuides(together), true, 'housing/') < .8 * inkLength(onlyGuides(solo), true), 'guide strokes are not unoccluded overlays');
});

test('face guides retain real native tangent joins without exposing same-surface seams', () => {
  const box = part([{ id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] }, { id: 'n1', kind: 'extrude', sketch: 'n0', height: 20 }, { id: 'n2', kind: 'fillet', target: 'n1', edges: ['n1.side0|n1.top'], radius: 6 }]);
  const legacy = projectBrepHiddenLines(box, TOP, { tangentEdges: true }).edges.filter(edge => edge.tangent);
  const boundaries = projectBrepHiddenLines(box, TOP, { faceGuides: true }).edges.filter(edge => edge.faceGuide);
  assert.deepEqual(boundaries.map(edge => edge.name), legacy.map(edge => edge.name));
  assert.ok(boundaries.length > 0);
  assert.ok(boundaries.every(edge => edge.guideSource.kind === 'native-tangent-join' && !edge.tangent));
});

test('native tangent face guides defer to real silhouette ink', () => {
  const original = roundedHousing();
  // Distinct authored surface names enable the existing native tangent-join
  // policy. Only provenance/names change; the valid native geometry is retained.
  const body = { ...original, source: { family: 'native-tangent-test', id: 'joins' }, faces: original.faces.map((face, i) => ({ ...face, name: `region${i}.surface` })) };
  assert.equal(checkBrep(body).valid, true);
  const plain = projectBrepHiddenLines([body], HOUSING_VIEW), enabled = projectBrepHiddenLines([body], HOUSING_VIEW, { faceGuides: true });
  assert.ok(enabled.edges.some(edge => edge.faceGuide && edge.guideSource.kind === 'native-tangent-join'));
  const silhouetteInk = projection => projection.edges.filter(edge => edge.kind === 'silhouette').map(edge => ({ name: edge.name, pieces: edge.pieces.filter(piece => piece.visible && piece.ink !== false) }));
  assert.deepEqual(silhouetteInk(enabled), silhouetteInk(plain), 'optional native tangent guides must not remove or split a real visible silhouette');
});

test('face guides preserve analytic cylinder split suppression and do not expose mesh facets', () => {
  const native = cylinder();
  for (const view of [FRONT, TOP, ISO]) assert.deepEqual(projectBrepHiddenLines(native, view, { faceGuides: true }), projectBrepHiddenLines(native, view));
  const n = 24, positions = [0, 0, 0, 0, 0, 10], indices = [];
  for (const z of [0, 10]) for (let i = 0; i < n; i++) positions.push(5 * Math.cos(i * 2 * Math.PI / n), 5 * Math.sin(i * 2 * Math.PI / n), z);
  for (let i = 0; i < n; i++) {
    const a = 2 + i, b = 2 + (i + 1) % n, c = 2 + n + i, d = 2 + n + (i + 1) % n;
    indices.push(0, b, a, 1, c, d, a, b, d, a, d, c);
  }
  const mesh = brepFromTriangles(positions, indices, { id: 'faceted_cylinder' });
  assert.deepEqual(projectBrepHiddenLines([mesh], ISO, { faceGuides: true }), projectBrepHiddenLines([mesh], ISO));
});

test('face guides still omit a coplanar native sheet subdivision', () => {
  const points = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [0, 1, 0], [1, 1, 0], [2, 1, 0]];
  const ends = [[0, 1], [1, 4], [4, 3], [3, 0], [1, 2], [2, 5], [5, 4]];
  const plane = (id, x0, x1) => ({ kind: 'surface', id, degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1], controlPoints: [[[x0, 0, 0], [x0, 1, 0]], [[x1, 0, 0], [x1, 1, 0]]], weights: [[1, 1], [1, 1]] });
  const sheet = buildBrep({ source: { family: 'test-sheet', id: 'sheet' }, vertices: points.map((point, i) => ({ id: `v${i}`, point })),
    edges: ends.map(([a, b], i) => ({ id: `e${i}`, name: `edge${i}`, vertices: [`v${a}`, `v${b}`], curve: lineCurve(`c${i}`, points[a], points[b]) })),
    bodies: [{ id: 'sheet', kind: 'sheet', shells: [{ id: 'open', closed: false, faces: [
      { id: 'left', surface: plane('left', 0, 1), sense: 'forward', loops: [{ kind: 'outer', uses: [0, 1, 2, 3].map(i => ({ edge: `e${i}`, sense: 'forward' })) }] },
      { id: 'right', surface: plane('right', 1, 2), sense: 'forward', loops: [{ kind: 'outer', uses: [...[4, 5, 6].map(i => ({ edge: `e${i}`, sense: 'forward' })), { edge: 'e1', sense: 'reversed' }] }] },
    ] }] }] });
  assert.equal(checkBrep(sheet).valid, true);
  const enabled = projectBrepHiddenLines([sheet], TOP, { faceGuides: true });
  assert.deepEqual(enabled, projectBrepHiddenLines([sheet], TOP));
  assert.ok(!enabled.edges.some(edge => edge.name === 'edge1'));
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
