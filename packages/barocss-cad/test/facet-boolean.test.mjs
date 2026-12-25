import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeBreps, facetBrepFromTriangles, facetBoolean, isFacetBooleanError, evaluateCadPart, brepMassProperties, checkBrep, exportStep, importStep, massPropertiesOf, outputOf, checkOutput, tessellateBrep, diagnoseMesh } from '../dist/index.js';

// F2 (R6, D52): a mesh body with an exact one — the mesh near the tool through the exact Boolean, the tool's faces
// kept exact (their rims polylines on them), the far mesh untouched; mixed bodies go on through F1 and F2.
const D = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const vol = b => brepMassProperties(b, 1).volume;
/** A cube of side s at the origin, each side an n × n grid of quads. */
function cube(n, s = 20) {
  const P = [], I = [], key = new Map(), v = (x, y, z) => { const k = `${x},${y},${z}`; if (!key.has(k)) { key.set(k, P.length / 3); P.push(x, y, z); } return key.get(k); };
  const faces = [[[0, 0, 0], [0, 1, 0], [1, 0, 0]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, 0], [1, 0, 0], [0, 0, 1]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, 0, 0], [0, 0, 1], [0, 1, 0]], [[1, 0, 0], [0, 1, 0], [0, 0, 1]]];
  for (const [o, u, w] of faces) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const p = (a, b) => v(...[0, 1, 2].map(k => s * (o[k] + u[k] * a / n + w[k] * b / n)));
    const a = p(i, j), b = p(i + 1, j), c = p(i + 1, j + 1), d = p(i, j + 1); I.push(a, b, c, a, c, d);
  }
  return { P, I };
}
const cylinder = (r, z0, h, cx = 10, cy = 10) => evaluateCadPart(D([{ id: 's', kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r }, { id: 'c', kind: 'extrude', sketch: 's', height: h, from: z0 }])).outputs[0].brep;
const sphere = (r, c) => evaluateCadPart(D([{ id: 'ss', kind: 'sketch', profile: 'loop', segments: [{ kind: 'line', start: [0, -r] }, { kind: 'arc', start: [0, r], center: [0, 0], direction: 'cw' }], plane: { origin: c, normal: [0, -1, 0], xAxis: [1, 0, 0] } }, { id: 'sp', kind: 'revolve', sketch: 'ss', axis: { origin: [0, 0], direction: 'y' }, angle: 360 }])).outputs[0].brep;

test('a facet cube with a cylinder and a sphere: holes, a boss, a bite and an intersection — volumes exact, the tool faces exact, the mesh faces keep their names', () => {
  const { P, I } = cube(4), m = facetBrepFromTriangles(P, I, { id: 'm' });
  for (const [what, tool, op, want, rel] of [
    ['through hole', cylinder(3, -5, 30), 'difference', 8000 - Math.PI * 9 * 20, 1e-9],
    ['blind hole', cylinder(3, 12, 20), 'difference', 8000 - Math.PI * 9 * 8, 1e-9],
    ['boss', cylinder(3, 15, 10), 'union', 8000 + Math.PI * 9 * 5, 1e-9],
    // (The rim at the default 32 segments a quarter: 1.008e-5 off. It was 6.4e-6 while spurious crossings of an arc and its copy split
    // the arc into 41 edges, each tessellated on its own — D152.)
    ['sphere bite', sphere(6, [20, 20, 20]), 'difference', 8000 - Math.PI * 4 / 3 * 216 / 8, 1.5e-5],
    ['sphere ∩', sphere(6, [20, 20, 20]), 'intersection', Math.PI * 4 / 3 * 216 / 8, 1e-9],
  ]) {
    const r = facetBoolean(m, tool, op, { id: 'r' });
    assert.equal(checkBrep(r).valid, true, `${what}: ${checkBrep(r).issues[0]}`);
    assert.ok(Math.abs(vol(r) / want - 1) < rel, `${what}: ${vol(r)} vs ${want}`);
    assert.ok(r.faces.some(f => f.surface.kind !== 'facets'), `${what}: an exact face`);
    assert.ok(r.faces.filter(f => f.surface.kind === 'facets').every(f => /^m\.region\d+(#\d+)?$/.test(f.name)), `${what}: mesh names`);
  }
  // The rim: a polyline on the exact face, its tolerance the chords' distance from it (under a micrometre here).
  const r = facetBoolean(m, cylinder(3, -5, 30), 'difference', { id: 'r' }), wall = r.faces.find(f => f.surface.kind !== 'facets');
  // (32 segments a quarter on r 3: the sagitta 3(1 − cos(π/128)), doubled.)
  const rims = r.edges.filter(e => e.curve.controlPoints.length > 2), sag = 2 * 3 * (1 - Math.cos(Math.PI / 128));
  assert.ok(rims.length && rims.every(e => e.tolerance <= 1.01 * sag), rims.map(e => e.tolerance).join(' '));
  assert.ok(wall);
});

test('part model: holes and Booleans on a mesh of 25,600 triangles (past F0\'s 16,000), the result going on — a second hole, a split; a box − mesh still F0 (F3)', () => {
  const n = 160, m = 80, P = [], I = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) { const u = 2 * Math.PI * i / n, v = 2 * Math.PI * j / m; P.push((20 + 6 * Math.cos(v)) * Math.cos(u), (20 + 6 * Math.cos(v)) * Math.sin(u), 6 * Math.sin(v)); }
  const at = (i, j) => (i % n) * m + (j % m);
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) I.push(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i, j + 1));
  const mesh = { id: 'm', kind: 'mesh', positions: P, indices: I, representation: 'facets' }, V = massPropertiesOf(evaluateCadPart(D([mesh])).outputs[0]).volume;
  const hole = { id: 'h', kind: 'hole', target: 'm', center: [20, 0.37], radius: 2 };
  const one = outputOf(evaluateCadPart(D([mesh, hole])), 'h');
  assert.equal(one.representation, 'faceted'); assert.ok(checkOutput(one).valid);
  assert.ok(V - massPropertiesOf(one).volume > 0.9 * Math.PI * 4 * 12 && V - massPropertiesOf(one).volume < 1.1 * Math.PI * 4 * 12);
  const two = outputOf(evaluateCadPart(D([mesh, hole, { id: 'h2', kind: 'hole', target: 'h', center: [-20, 0.41], radius: 2 }])), 'h2');
  assert.ok(checkOutput(two).valid);
  assert.equal(two.brep.faces.filter(f => f.surface.kind !== 'facets').length, 4, 'both holes\' walls exact (two halves each)');
  const cut = evaluateCadPart(D([mesh, hole, { id: 'c', kind: 'split', target: 'h', axis: 'z', at: 1 }]));
  assert.equal(cut.outputs.length, 2); assert.ok(cut.outputs.every(o => checkOutput(o).valid));
  assert.ok(Math.abs(cut.outputs.reduce((s, o) => s + massPropertiesOf(o).volume, 0) / massPropertiesOf(one).volume - 1) < 1e-6);
  const box = [{ id: 's', kind: 'sketch', profile: 'rectangle', min: [15, -3], max: [25, 3] }, { id: 'b', kind: 'extrude', sketch: 's', height: 10, from: 4 }];
  const u = outputOf(evaluateCadPart(D([mesh, ...box, { id: 'u', kind: 'union', target: 'm', tool: 'b' }])), 'u');
  assert.ok(checkOutput(u).valid && massPropertiesOf(u).volume > V);
  assert.throws(() => evaluateCadPart(D([mesh, ...box, { id: 'd', kind: 'difference', target: 'b', tool: 'm' }])), e => e.code === 'CAPABILITY' && /F3/.test(e.message));
});

test('refusals: too much mesh near the tool is CAPABILITY, saying how much; a sheet is GEOMETRY', () => {
  const { P, I } = cube(40), m = facetBrepFromTriangles(P, I, { id: 'm' });
  assert.throws(() => facetBoolean(m, cylinder(3, -5, 30), 'difference', { id: 'r', nearTriangles: 100 }), e => isFacetBooleanError(e) && e.code === 'CAPABILITY' && /the tool meets \d+ triangles of the mesh near it, more than the 100/.test(e.message));
  const sheet = facetBrepFromTriangles([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 5, 5, 4], [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4], { id: 'p', open: true });
  assert.throws(() => facetBoolean(sheet, cylinder(1, -5, 30, 5, 5), 'difference', { id: 'r' }), e => isFacetBooleanError(e) && e.code === 'GEOMETRY' && /open \(a sheet\)/.test(e.message));
});

test('a mixed body (mesh faces and exact ones) out to STEP as a mesh body (its exact faces sampled) and back: the volume within the sampling', () => {
  const { P, I } = cube(4), m = facetBrepFromTriangles(P, I, { id: 'm' }), r = facetBoolean(m, cylinder(3, -5, 30), 'difference', { id: 'r' });
  const back = importStep(exportStep([r], { name: 'mixed', meshes: 'tessellated' }));
  // (The hole a polygon inscribed in its circle: the body larger by its slivers, under 2e-4 of it here.)
  assert.ok(vol(back) > vol(r) && vol(back) / vol(r) - 1 < 2e-4, `${vol(back)} vs ${vol(r)}`);
  assert.ok(back.faces.some(f => /^c\.side0/.test(f.name ?? '')), 'the tool faces\' names');
});

test('a buried exact cutter removes material from one faceted body and preserves both sources', () => {
  const { P, I } = cube(1);
  const mesh = { kind: 'mesh', id: 'stock', positions: P, indices: I, representation: 'facets' };
  const features = [mesh, { id: 's', kind: 'sketch', profile: 'circle', center: [8, 11], radius: 3 },
    { id: 'tool', kind: 'extrude', sketch: 's', from: 3, height: 10 }];
  const source = JSON.stringify(features);
  const cut = { kind: 'difference', id: 'cut', target: 'stock', tool: 'tool' };
  const result = outputOf(evaluateCadPart(D([...features, cut])), 'cut');
  const check = checkBrep(result.brep, { strict: true });
  assert.ok(check.valid, check.issues.join('\n'));
  assert.equal(result.bodyCount, 1);
  assert.equal(result.brep.bodies[0].shells.length, 2);
  assert.equal(result.representation, 'faceted');
  const [outer, inner] = result.brep.bodies[0].shells;
  assert.ok(result.brep.faces.filter(face => face.shell === outer).every(face => face.surface.kind === 'facets'));
  assert.ok(result.brep.faces.filter(face => face.shell === inner).every(face => face.surface.kind === 'surface'));
  const removed = Math.PI * 3 ** 2 * 10, expected = 8000 - removed;
  const mass = massPropertiesOf(result);
  assert.ok(Math.abs(mass.volume - expected) < 1e-7);
  for (const [axis, coordinate] of [8, 11, 8].entries()) {
    assert.ok(Math.abs(mass.centroid[axis] - (80000 - removed * coordinate) / expected) < 1e-8);
  }
  // A split above the tool keeps the entire cavity in the lower piece.
  const split = { id: 'part', kind: 'split', target: 'cut', axis: 'z', at: 17 };
  const pieces = evaluateCadPart(D([...features, cut, split])).outputs;
  assert.deepEqual(pieces.map(piece => [piece.bodyCount, piece.brep.shells.length]), [[1, 2], [1, 1]]);
  assert.ok(Math.abs(massPropertiesOf(pieces[0]).volume - (20 * 20 * 17 - removed)) < 1e-7);
  assert.ok(Math.abs(massPropertiesOf(pieces[1]).volume - 1200) < 1e-7);

  // A later mixed Boolean can refuse at preview cost limits. Its inputs stay reusable.
  const crossing = cylinder(3, -2, 24, 4, 4);
  const before = structuredClone([result.brep, crossing]);
  assert.throws(() => facetBoolean(result.brep, crossing, 'union', { id: 'refused', nearTriangles: 0 }),
    e => isFacetBooleanError(e) && e.code === 'CAPABILITY');
  assert.deepEqual([result.brep, crossing], before);
  assert.equal(JSON.stringify(features), source);
});

test('a contained cylinder has the same material and representation in both mixed Union and Intersect orders', () => {
  const { P, I } = cube(1);
  const features = [
    { kind: 'mesh', id: 'stock', positions: P, indices: I, representation: 'facets' },
    { id: 's', kind: 'sketch', profile: 'circle', center: [8, 11], radius: 3 },
    { id: 'tool', kind: 'extrude', sketch: 's', from: 3, height: 10 },
  ];
  for (const [kind, expected, representation] of [['union', 8000, 'faceted'], ['intersect', 90 * Math.PI, 'curved']]) {
    for (const [target, tool] of [['tool', 'stock'], ['stock', 'tool']]) {
      const output = outputOf(evaluateCadPart(D([...features, { id: 'result', kind, target, tool }])), 'result');
      assert.ok(checkBrep(output.brep, { strict: true }).valid);
      assert.equal(output.representation, representation);
      assert.equal(output.bodyCount, 1);
      assert.ok(Math.abs(massPropertiesOf(output).volume - expected) < 1e-7);
    }
  }
  const through = D([...features.slice(0, 2), { ...features[2], from: -2, height: 24 },
    { id: 'cut', kind: 'difference', target: 'stock', tool: 'tool' }]);
  const original = JSON.stringify(through);
  assert.throws(() => evaluateCadPart(through, undefined, { facetExplodeTriangles: 0 }),
    e => e.code === 'CAPABILITY' && /triangles of the mesh near it/.test(e.message));
  assert.equal(JSON.stringify(through), original);
});

test('an exact cylinder bisected by a mesh wall retains the analytic half across the source seam', () => {
  const { P, I } = cube(1);
  const stock = facetBrepFromTriangles(P, I, { id: 'mesh' });
  const tool = cylinder(3, -1, 22, 20, 10);
  const half = 90 * Math.PI;
  for (const [op, expected] of [['intersection', half], ['difference', 8000 - half]]) {
    const result = facetBoolean(stock, tool, op, { id: 'result' });
    const check = checkBrep(result, { strict: true });
    assert.ok(check.valid, check.issues.join('\n'));
    assert.equal(result.bodies.length, 1);
    assert.ok(Math.abs(vol(result) - expected) < 1e-7);
  }
});

test('a buried cutter belongs to the enclosing mesh solid when a disjoint solid comes first', () => {
  const { P, I } = cube(1);
  const remote = facetBrepFromTriangles(P.map((v, i) => i % 3 === 0 ? v + 50 : v), I, { id: 'remote' });
  const local = facetBrepFromTriangles(P, I, { id: 'local' });
  const stock = mergeBreps([remote, local], { family: 'mesh', id: 'pair' });
  const cut = facetBoolean(stock, cylinder(3, 3, 10), 'difference', { id: 'cut' });
  assert.ok(checkBrep(cut, { strict: true }).valid);
  assert.equal(cut.bodies.length, 2);
  const owner = cut.bodies.find(b => b.shells.length === 2);
  assert.ok(owner);
  const faces = cut.faces.filter(f => f.shell === owner.shells[0]);
  assert.ok(faces.length && faces.every(f => f.name.startsWith('local.')));
  assert.ok(Math.abs(vol(cut) - (16000 - 90 * Math.PI)) < 1e-7);
});

test('drilling a hole on a hybrid convert-mesh-to-cad solid with finely tessellated existing holes preserves outer loop winding', () => {
  const base = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'e1', kind: 'extrude', sketch: 's0', height: 20 },
      { id: 'f2', kind: 'fillet', target: 'e1', edges: ['e1.side0|e1.top', 'e1.side2|e1.top'], radius: 4 },
      { id: 'h3', kind: 'hole', target: 'f2', center: [30, 20], radius: 4 },
    ],
  });
  const mesh = tessellateBrep(base.outputs[0].brep);
  const converted = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'm0', kind: 'mesh', positions: Array.from(mesh.positions), indices: Array.from(mesh.indices) },
      { id: 'c1', kind: 'convert-mesh-to-cad', target: 'm0' },
    ],
  }).outputs[0];
  const drilled = evaluateCadPart({
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'm0', kind: 'mesh', positions: Array.from(mesh.positions), indices: Array.from(mesh.indices) },
      { id: 'c1', kind: 'convert-mesh-to-cad', target: 'm0' },
      { id: 'h2', kind: 'hole', target: 'c1', face: 'plane0', center: [15, 20], radius: 4 },
    ],
  }).outputs[0];
  assert.deepEqual(checkBrep(drilled.brep).issues, []);
  const removed = massPropertiesOf(converted).volume - massPropertiesOf(drilled).volume;
  const expected = Math.PI * 16 * 20;
  assert.ok(Math.abs(removed - expected) < 2, `removed ${removed} vs expected ${expected}`);
});

test('#5429: Solid Box (40x40x30) intersect Mesh Cylinder (D24x40 at 30,20,0) produces watertight 0-hole tessellation', () => {
  const D = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
  const cyl = outputOf(evaluateCadPart(D([
    { id: 'sc', kind: 'sketch', profile: 'circle', center: [30, 20], radius: 12 },
    { id: 'c', kind: 'extrude', sketch: 'sc', height: 40 },
  ])), 'c');
  const cylMesh = tessellateBrep(cyl.brep);
  const res = outputOf(evaluateCadPart(D([
    { id: 'sb', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'b', kind: 'extrude', sketch: 'sb', height: 30 },
    { id: 'mc', kind: 'mesh', positions: Array.from(cylMesh.positions), indices: Array.from(cylMesh.indices), representation: 'facets' },
    { id: 'ix', kind: 'intersect', target: 'b', tool: 'mc' },
  ])), 'ix');
  assert.deepEqual(checkBrep(res.brep, { strict: true }).issues, []);
  const tm = tessellateBrep(res.brep);
  const diag = diagnoseMesh(tm.positions, tm.indices);
  assert.equal(diag.holes.length, 0, `expected 0 open boundary holes, got ${diag.holes.length}`);
  assert.equal(diag.closed, true, 'expected watertight closed mesh');
  assert.ok(Math.abs(massPropertiesOf(res).volume - 12960.8) < 25, `volume ${massPropertiesOf(res).volume}`);
});
