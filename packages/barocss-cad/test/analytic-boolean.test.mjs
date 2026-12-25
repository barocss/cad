import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { booleanAnalytic, splitFaceAlongIsocline, brepFromPrismatic, prismaticFromProfile, transformBrep, quarterTurn, checkBrep, tessellateBrep, brepMassProperties, brepSurfaceArea, evaluateCadPart, outputOf, revolveProfile, sweepSolid } from '../dist/index.js';
import { createBoxBrep, createCylinderBrep } from '../dist/api/primitives.js';
import { brepBounds } from '../dist/brep/brep-bounds.js';
import { fitPieces } from '../dist/brep/boolean-stitch-curve-fit.js';
import { caseOf, documentOf } from '../scripts/rb/fuzz-gen.mjs';
import { random } from '../scripts/rb/property.mjs';
const load = name => JSON.parse(readFileSync(new URL(`./fixtures/legacy-inputs/${name}.json`, import.meta.url), 'utf8'));

const mulberry = seed => () => { seed = (seed + 0x6D2B79F5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const rect = (x0, y0, x1, y1) => [{ kind: 'line', start: [x0, y0] }, { kind: 'line', start: [x1, y0] }, { kind: 'line', start: [x1, y1] }, { kind: 'line', start: [x0, y1] }];
const circle = (cx, cy, r) => [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }];
const prism = (outer, z0, z1, id) => brepFromPrismatic(prismaticFromProfile({ outer, height: z1 - z0, from: z0, tag: id }), { id });
const box = (a, b, id = 'b') => prism(rect(a[0], a[1], b[0], b[1]), a[2], b[2], id);
/** A cylinder along x, y or z: centre (c0, c1) in the other two axes in cyclic order, over [h0, h1]. */
function cylinder(axis, c, r, h0, h1, id = 'c') {
  const z = prism(circle(c[0], c[1], r), h0, h1, id);
  if (axis === 'z') return z;
  // Cyclic permutations: local (x, y, z) → world (y, z, x) for x, → (z, x, y) for y.
  return transformBrep(z, { matrix: axis === 'x' ? [0, 0, 1, 1, 0, 0, 0, 1, 0] : [0, 1, 0, 0, 0, 1, 1, 0, 0] });
}
const pi = Math.PI;

function seededTree(seed, index) {
  const next = random(seed);
  let sample = caseOf(next);
  for (let i = 0; i < index; i++) sample = caseOf(next);
  return sample.tree;
}

test('a crossing-cylinder Difference keeps the return branch near the closed-loop endpoint', () => {
  const tree = seededTree(20261023, 53);
  const stock = tree.a.a.a, cylinder = tree.b.a.child.leaf;
  const tool = { leaf: { ...cylinder, move: [cylinder.move[0] + 2 * tree.b.a.pattern.spacing, cylinder.move[1], cylinder.move[2]] } };
  const reduced = { op: 'difference', a: stock, b: tool };
  const { document, root } = documentOf(reduced);
  const { brep } = outputOf(evaluateCadPart(document), root);
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.equal(report.counts.bodies, 1);
  const mass = brepMassProperties(brep, 1);
  assert.ok(Math.abs(mass.volume - 92.93564368142091) < 1e-6);
  mass.centroid.forEach((coord, axis) =>
    assert.ok(Math.abs(coord - [3.4019588015348092, 0.4232480693159547, 0.1981904664160408][axis]) < 1e-7));
  const original = documentOf(tree);
  const { brep: full } = outputOf(evaluateCadPart(original.document), original.root);
  const fullReport = checkBrep(full, { strict: true });
  assert.ok(fullReport.valid, fullReport.issues.join('\n'));
  const fullMass = brepMassProperties(full, 1);
  assert.ok(Math.abs(fullMass.volume - 122.30036355311371) < 0.138152);
  fullMass.centroid.forEach((coord, axis) =>
    assert.ok(Math.abs(coord - [2.3342120904456323, -2.842454718339994, 1.0795587348964213][axis]) < 0.004005));
});

test('a cone tip survives Union across opposite sphere and cone seam charts', () => {
  const tree = seededTree(20261023, 30);
  const { document, root } = documentOf(tree);
  const { brep: full } = outputOf(evaluateCadPart(document), root);
  const fullReport = checkBrep(full, { strict: true });
  assert.ok(fullReport.valid, fullReport.issues.join('\n'));
  const fullMass = brepMassProperties(full, 1);
  assert.ok(Math.abs(fullMass.volume - 152.9613135554384) < 0.072649);
  fullMass.centroid.forEach((coord, axis) => assert.ok(Math.abs(coord - [1.6110245561617864, -0.07845041757443792, 1.219059162337619][axis]) < 0.002317));
  const reduced = tree.b;
  for (const stock of [reduced, { ...reduced, a: reduced.b, b: reduced.a }]) {
    const part = documentOf(stock);
    const { brep } = outputOf(evaluateCadPart(part.document), part.root);
    const report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    assert.equal(report.counts.bodies, 1);
    assert.ok(brep.vertices.some(({ point }) => Math.hypot(point[0] + 2, point[1] + 2, point[2] - 3) < 1e-7));
    const mass = brepMassProperties(brep, 1);
    assert.ok(Math.abs(mass.volume - 256 * Math.PI / 3 - 0.0000862693139693) < 1e-6);
    mass.centroid.forEach((coord, axis) =>
      assert.ok(Math.abs(coord - [-2.999999677880811, -2, -0.9999987435435087][axis]) < 5e-8));
  }
});

test('a sphere pole outside the trimmed face does not block a wall Intersect', () => {
  const tree = seededTree(20261023, 158);
  const reduced = tree.b;
  const reversed = { ...reduced, a: reduced.b, b: reduced.a };
  for (const stock of [reduced, reversed]) {
    const { document, root } = documentOf(stock);
    const { brep } = outputOf(evaluateCadPart(document), root);
    const report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    assert.equal(report.counts.bodies, 1);
    const mass = brepMassProperties(brep, 1);
    assert.ok(Math.abs(mass.volume - 3 * 0.5 * 3) < 1e-8);
    mass.centroid.forEach((coord, axis) => assert.ok(Math.abs(coord - [3.5, -0.25, 3.5][axis]) < 1e-8));
  }
  const { document, root } = documentOf(tree);
  const { brep } = outputOf(evaluateCadPart(document), root);
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, report.issues.join('\n'));
  const mass = brepMassProperties(brep, 1);
  // Independent cylinder/cone cross-sections plus the disjoint strip give these mass properties.
  assert.ok(Math.abs(mass.volume - 150.78229018370538) < 2e-6);
  const centroid = [-1.9029447431909452, 1.9541906624166698, 3.0554750882153927];
  mass.centroid.forEach((coord, axis) => assert.ok(Math.abs(coord - centroid[axis]) < 1e-7));
});

test('an internally tangent sphere bore refuses an invalid boundary and nearby offsets stay strict', () => {
  const a = { leaf: { kind: 'sphere', r: 3, rot: [{ axis: 'y', deg: 270 }, { axis: 'z', deg: 270 }], move: [2, -2, -2] } };
  const b = { leaf: { kind: 'cyl', r: 2, h: 6, rot: [{ axis: 'x', deg: 90 }], move: [2, 1, -3] } };
  const reduced = documentOf({ op: 'difference', a, b });
  const original = documentOf(seededTree(20261025, 137));
  for (const [document, id] of [[reduced.document, 'n0'], [original.document, 'n6']]) {
    assert.throws(() => evaluateCadPart(document), failure =>
      failure.code === 'GEOMETRY' && failure.message.includes(id + ':') &&
      /sphere\/cylinder difference is not a valid manifold solid/.test(failure.message));
  }

  // Integrate the intersection of two disks in each cross-section of the sphere.
  for (const [z, expected] of [[-3.01, 53.26749899325459], [-2.99, 52.96581854361838]]) {
    const candidate = documentOf({ op: 'difference', a, b: { leaf: { ...b.leaf, move: [2, 1, z] } } });
    const { brep } = outputOf(evaluateCadPart(candidate.document), candidate.root);
    const report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    assert.ok(Math.abs(brepMassProperties(brep, 1).volume - expected) < 2e-6);
  }
});

test('a short supported cylindrical chord retains its original boundary in the seeded Difference', () => {
  const original = seededTree(20261023, 131);
  const reduced = { ...original, a: { op: 'union', a: original.a.a.b, b: original.a.b.a } };
  const cases = [
    [reduced, 105.31824275002164, 2e-6],
    [original, 432.9040498675479, 0.069842],
  ];
  for (const [tree, expected, tolerance] of cases) {
    const { document, root } = documentOf(tree);
    const { brep } = outputOf(evaluateCadPart(document), root);
    const report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    const mass = brepMassProperties(brep, 1);
    assert.ok(Math.abs(mass.volume - expected) < tolerance, `${mass.volume} vs ${expected}`);
    if (tree === original) {
      const expectedCentroid = [0.6164609066013816, -0.354285486334317, -3.186000815546764];
      mass.centroid.forEach((coord, axis) => assert.ok(Math.abs(coord - expectedCentroid[axis]) < 0.000591));
    }
  }
});

function mesh(brep, q) {
  const m = tessellateBrep(brep, { segmentsPerQuarter: q }), p = m.positions, ix = m.indices, he = new Map(), key = i => p[i * 3] + ',' + p[i * 3 + 1] + ',' + p[i * 3 + 2];
  let volume = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const [a, b, c] = [ix[t] * 3, ix[t + 1] * 3, ix[t + 2] * 3];
    volume += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
    for (let e = 0; e < 3; e++) { const k = key(ix[t + e]) + '>' + key(ix[t + (e + 1) % 3]); he.set(k, (he.get(k) ?? 0) + 1); }
  }
  return { volume, watertight: [...he].every(([k, n]) => { const [x, y] = k.split('>'); return he.get(y + '>' + x) === n; }), kinds: new Set(m.faces.map(f => f.kind)) };
}

test('planes and cylinders of any axis: exact cases', () => {
  const lens = 2 * (3 * Math.sqrt(91) + 100 * Math.asin(0.3));
  const cases = [
    ['box ∪ box (overlapping corners)', box([0, 0, 0], [10, 10, 10]), box([5, 5, 5], [15, 15, 15]), 'union', 1875],
    ['through hole along z', box([0, 0, 0], [20, 20, 10]), cylinder('z', [10, 10], 3, -1, 11), 'difference', 4000 - 90 * pi],
    ['cross hole along x', box([0, 0, 0], [20, 20, 10]), cylinder('x', [10, 5], 3, -1, 21), 'difference', 4000 - 180 * pi],
    ['cross hole along y', box([0, 0, 0], [20, 20, 10]), cylinder('y', [5, 10], 3, -1, 21), 'difference', 4000 - 180 * pi],
    ['pin along x half sunk', box([0, 0, 0], [20, 20, 10]), cylinder('x', [10, 10], 3, -5, 25), 'union', 4000 + 270 * pi - 90 * pi],
    ['cylinder ∩ bar', cylinder('z', [0, 0], 10, 0, 20), box([-20, -3, 5], [20, 3, 9]), 'intersection', lens * 4],
    ['cylinder ∪ bar (holes in the wall)', cylinder('z', [0, 0], 10, 0, 20), box([-20, -3, 5], [20, 3, 9]), 'union', 2000 * pi + 960 - lens * 4],
    ['parallel cylinders along x', cylinder('x', [0, 0], 4, 0, 10), cylinder('x', [5, 0], 4, 2, 8), 'union', null],
    ['coaxial bore along y', cylinder('y', [0, 0], 6, 0, 10), cylinder('y', [0, 0], 3, -1, 11), 'difference', 270 * pi],
    ['touching faces (stacked)', box([0, 0, 0], [10, 10, 5]), box([2, 2, 5], [8, 8, 9]), 'union', 500 + 144],
  ];
  for (const [name, a, b, op, expected] of cases) {
    const r = booleanAnalytic(a, b, op), report = checkBrep(r);
    assert.equal(report.valid, true, `${name}: ${report.issues}`);
    assert.ok(r.faces.every(f => f.name) && r.edges.every(e => e.name), `${name}: names`);
    for (const q of [4, 16, 32]) assert.ok(mesh(r, q).watertight, `${name}: watertight at ${q}`);
    const v = brepMassProperties(r, 1, { segmentsPerQuarter: 64 }).volume;
    if (expected !== null) assert.ok(Math.abs(v - expected) < 2e-4 * expected, `${name}: ${v} vs ${expected}`);
  }
  // Cylinder walls notched (bar across) or holed (a stub inside a half) in their (θ, height) domain
  // are tessellated as trimmed faces.
  const notched = booleanAnalytic(cylinder('z', [0, 0], 10, 0, 20), box([-20, -3, 5], [20, 3, 9]), 'union');
  assert.ok(mesh(notched, 8).kinds.has('trimmed'));
  const holed = booleanAnalytic(cylinder('z', [0, 0], 10, 0, 20), box([-2, 5, 8], [2, 20, 12]), 'union');
  assert.ok(holed.faces.some(f => f.surface.degreeU === 2 && f.loops.length > 1), 'a wall face with an inner loop');
  for (const q of [2, 8, 32]) assert.ok(mesh(holed, q).watertight && mesh(holed, q).kinds.has('trimmed'));
  // Cylinder + stub (4 × 15 × 4) − their overlap: ∫ (√(100 − x²) − 5) dx over |x| ≤ 2, times 4.
  const overlap = 4 * (2 * (Math.sqrt(96) + 50 * Math.asin(0.2)) - 20), v = brepMassProperties(holed, 1).volume;
  assert.ok(Math.abs(v - (2000 * pi + 240 - overlap)) < 2e-4 * v, String(v));
});

test('ellipses, quartics, seams and merged faces (brep-core step 8)', () => {
  const vol = b => brepMassProperties(b, 1, { segmentsPerQuarter: 64 }).volume, ok = (name, b) => { assert.equal(checkBrep(b).valid, true, name); for (const q of [4, 16]) assert.ok(mesh(b, q).watertight, `${name} watertight ${q}`); };
  // A cube turned 45° about z, minus a cylinder along x: the box planes meet it in ellipses.
  const turned = transformBrep(box([-5, -5, -5], [5, 5, 5]), { matrix: [Math.SQRT1_2, -Math.SQRT1_2, 0, Math.SQRT1_2, Math.SQRT1_2, 0, 0, 0, 1] }), bar = cylinder('x', [0, 0], 2, -10, 10);
  const U = booleanAnalytic(turned, bar, 'union'), I = booleanAnalytic(turned, bar, 'intersection'), Dd = booleanAnalytic(turned, bar, 'difference');
  for (const [n, b] of [['U', U], ['I', I], ['D', Dd]]) ok(n, b);
  assert.ok(Math.abs(vol(U) + vol(I) - 1000 - 80 * pi) < 1e-3 * 1000 && Math.abs(vol(Dd) + vol(I) - 1000) < 1e-3 * 1000);
  // The cylinder inside the turned cube: |x| ≤ 5√2 − |y|·… exactly ∫ over the bar's section of the cube's width along x.
  let inside = 0; for (let i = 0, n = 2000; i < n; i++) for (let j = 0, m = 200; j < m; j++) { const y = -2 + 4 * (i + 0.5) / n, z = -2 + 4 * (j + 0.5) / m; if (y * y + z * z <= 4) inside += 2 * (5 * Math.SQRT2 - Math.abs(y)) * (4 / n) * (4 / m); }
  assert.ok(Math.abs(vol(I) - inside) < 2e-3 * inside, `${vol(I)} vs ${inside}`);
  // A small cylinder right through a larger crossing one (two quartic loops), and one partly through (one loop).
  const big = cylinder('z', [0, 0], 5, -5, 5);
  const drilled = booleanAnalytic(big, cylinder('x', [0, 0], 2, -10, 10), 'difference'); ok('drilled', drilled);
  let crossed = 0; for (let i = 0, n = 4000; i < n; i++) { const y = -2 + 4 * (i + 0.5) / n; crossed += 2 * Math.sqrt(4 - y * y) * 2 * Math.sqrt(25 - y * y) * 4 / n; }
  assert.ok(Math.abs(vol(drilled) - (250 * pi - crossed)) < 2e-4 * 250 * pi, String(vol(drilled)));
  const grazed = booleanAnalytic(big, cylinder('x', [4.5, 0], 2, -10, 10), 'difference'); ok('partly through', grazed);
  assert.ok(vol(grazed) < 250 * pi && vol(grazed) > 250 * pi - 40 * pi);
  // Equal radii with meeting axes: two ellipses crossing each other (the Steinmetz solid, 16r³/3). The
  // difference touches itself at two points and comes out as two bodies.
  const other = cylinder('x', [0, 0], 5, -10, 10), steinmetz = 16 * 125 / 3, tall = cylinder('z', [0, 0], 5, -10, 10);
  const SI = booleanAnalytic(tall, other, 'intersection'), SU = booleanAnalytic(tall, other, 'union'), SD = booleanAnalytic(tall, other, 'difference');
  for (const [n, b] of [['SI', SI], ['SU', SU], ['SD', SD]]) ok(n, b);
  assert.ok(Math.abs(vol(SI) - steinmetz) < 2e-4 * steinmetz, String(vol(SI)));
  assert.ok(Math.abs(vol(SU) - (1000 * pi - steinmetz)) < 2e-4 * 1000 * pi && Math.abs(vol(SD) - (500 * pi - steinmetz)) < 2e-4 * 500 * pi);
  assert.equal(SD.bodies.length, 2);
  // Crossing cylinders that stay apart; boxes in contact along a line refuse by default (nonManifold: 'refuse', #4274)
  // and split into two valid bodies under { nonManifold: 'split' }, each its own edge along the line — 500 + 500 mm³.
  const apart = booleanAnalytic(cylinder('z', [0, 0], 2, 0, 10), cylinder('x', [8, 5], 2, -10, 10), 'union');
  assert.equal(checkBrep(apart).valid, true); assert.equal(apart.bodies.length, 2);
  assert.throws(
    () => booleanAnalytic(box([0, 0, 0], [10, 10, 5]), box([10, 0, 5], [20, 10, 10]), 'union'),
    err => err?.code === 'TOPOLOGY' && /has 4 uses/.test(err.message),
  );
  const edgeTouch = booleanAnalytic(box([0, 0, 0], [10, 10, 5]), box([10, 0, 5], [20, 10, 10]), 'union', { nonManifold: 'split' });
  assert.equal(checkBrep(edgeTouch, { strict: true }).valid, true); assert.equal(edgeTouch.bodies.length, 2);
  assert.ok(Math.abs(vol(edgeTouch) - 1000) < 1e-9 * 1000, String(vol(edgeTouch)));
  // Coplanar neighbours are one face: two overlapping slabs of one height give 1 top, 1 bottom, 8 sides.
  const slabs = booleanAnalytic(box([0, 0, 0], [10, 10, 5]), box([5, 5, 0], [15, 15, 5], 'B'), 'union');
  assert.equal(slabs.faces.length, 10); assert.ok(slabs.faces.some(f => f.name === 'b.top'));
  // A quarter turn keeps every face recognisable (exact entries).
  assert.equal(checkBrep(transformBrep(cylinder('z', [1, 2], 3, 0, 5), { matrix: quarterTurn('x', 90) })).valid, true);
});

test('random boxes and cylinders along x, y and z: valid watertight results, volume identities, point classification', () => {
  const rnd = mulberry(1), ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  let n = 0;
  const prim = () => {
    const id = 'p' + n++;
    if (rnd() < 0.5) { const a = [ri(-6, 4), ri(-6, 4), ri(-6, 4)], b = a.map(v => v + ri(2, 8)); return { inside: p => p.every((v, k) => v > a[k] && v < b[k]), brep: box(a, b, id) }; }
    const axis = 'xyz'[ri(0, 2)], r = ri(1, 4), c = [ri(-4, 4), ri(-4, 4)], h0 = ri(-7, 0), h1 = h0 + ri(3, 10), k = 'xyz'.indexOf(axis);
    const others = [(k + 1) % 3, (k + 2) % 3];
    return { inside: p => Math.hypot(p[others[0]] - c[0], p[others[1]] - c[1]) < r && p[k] > h0 && p[k] < h1, brep: cylinder(axis, c, r, h0, h1, id) };
  };
  const inMesh = (b, p) => {
    const m = tessellateBrep(b, { segmentsPerQuarter: 32 }), P = m.positions, ix = m.indices, d = [0.5377, 0.3138, 0.7832]; let c = 0;
    for (let t = 0; t < ix.length; t += 3) {
      const A = [0, 1, 2].map(k => P[ix[t] * 3 + k]), e1 = [0, 1, 2].map(k => P[ix[t + 1] * 3 + k] - A[k]), e2 = [0, 1, 2].map(k => P[ix[t + 2] * 3 + k] - A[k]);
      const h = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]], a = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2]; if (Math.abs(a) < 1e-14) continue;
      const f = 1 / a, s = p.map((x, k) => x - A[k]), u = f * (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]); if (u < 0 || u > 1) continue;
      const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]], v = f * (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]); if (v < 0 || u + v > 1) continue;
      if (f * (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) > 1e-9) c++;
    }
    return c % 2 === 1;
  };
  let checked = 0, refused = 0;
  for (let k = 0; k < 45; k++) {
    const A = prim(), B = prim(), R = {};
    try { for (const op of ['union', 'intersection', 'difference']) R[op] = booleanAnalytic(A.brep, B.brep, op); }
    catch (e) { assert.ok(/not supported yet|not a manifold/.test(e.message), e.message); refused++; continue; }
    const V = {};
    for (const [op, b] of Object.entries(R)) {
      if (!b.bodies.length) { V[op] = 0; continue; }
      assert.equal(checkBrep(b).valid, true, `${op} ${k}`);
      const m = mesh(b, 32); assert.ok(m.watertight, `${op} ${k} watertight`); V[op] = m.volume;
    }
    const va = mesh(A.brep, 32).volume, vb = mesh(B.brep, 32).volume, tol = 2e-3 * (va + vb);
    assert.ok(Math.abs(V.union + V.intersection - va - vb) < tol, `U+I ${k}`);
    assert.ok(Math.abs(V.difference + V.intersection - va) < tol, `D+I ${k}`);
    for (let s = 0; s < 8; s++) {
      const p = [rnd() * 20 - 10 + 1e-3, rnd() * 20 - 10 + 2e-3, rnd() * 20 - 10 + 3e-3], a = A.inside(p), b = B.inside(p);
      const far = [[0.06, 0, 0], [-0.06, 0, 0], [0, 0.06, 0], [0, -0.06, 0], [0, 0, 0.06], [0, 0, -0.06]].every(d => { const q = p.map((x, i) => x + d[i]); return A.inside(q) === a && B.inside(q) === b; });
      if (!far) continue;
      for (const [op, want] of [['union', a || b], ['intersection', a && b], ['difference', a && !b]]) assert.equal(R[op].bodies.length ? inMesh(R[op], p) : false, want, `${op} ${k} at ${p}`);
    }
    checked++;
  }
  assert.ok(checked >= 25, `${checked} checked, ${refused} refused`);
});

test('mass: a whole B-spline patch is integrated over its spans, a wall whose surface stops short of its loop is not', () => {
  const seamed = load('brep-cylinder');
  // The seamed wall is its whole patch: tensor Gauss on the exact surface, no tessellation.
  const whole = brepMassProperties(seamed, 1);
  assert.ok(Math.abs(whole.volume - 250 * pi) < 1e-11 * 250 * pi, `${whole.volume}`);
  assert.ok(Math.abs(whole.centroid[2] - 5) < 1e-11, `${whole.centroid}`);
  // After a union the wall's surface spans 315° while its loop goes all round: integrated as trimmed.
  const r = booleanAnalytic(seamed, box([-2, -2, 8], [2, 2, 14]), 'union'), v = brepMassProperties(r, 1).volume;
  assert.ok(Math.abs(v - (250 * pi + 64)) < 1e-8 * (250 * pi + 64), `${v}`);
});

test('full-turn walls with a seam (schema-1 cylinders) are accepted', () => {
  const seamed = load('brep-cylinder');
  const vol = b => brepMassProperties(b, 1, { segmentsPerQuarter: 64 }).volume;
  const strip = 2 * (Math.sqrt(24) + 25 * Math.asin(0.2));
  for (const [name, b, op, expected] of [['through a slot', box([-10, -1, 3], [10, 1, 6]), 'difference', 250 * pi - strip * 3], ['a block on top', box([-2, -2, 8], [2, 2, 14]), 'union', 250 * pi + 64], ['a slice', box([-10, -10, 2], [10, 10, 5]), 'intersection', 75 * pi]]) {
    const r = booleanAnalytic(seamed, b, op);
    assert.equal(checkBrep(r).valid, true, name); assert.ok(mesh(r, 16).watertight, name);
    assert.ok(Math.abs(vol(r) - expected) < 2e-4 * expected, `${name}: ${vol(r)} vs ${expected}`);
  }
});

function makeFuzzHelpers(seed) {
  const rng = ((a) => () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  })(seed);
  const rr = (lo, hi) => lo + rng() * (hi - lo);
  const ri = (lo, hi) => Math.floor(rr(lo, hi + 1));
  const pk = (a) => a[Math.floor(rng() * a.length)];
  const mo = () => (rng() < 0.5 ? -1 : 1) * Math.pow(10, rr(-4, -2));
  const rm = () => {
    const ax = rr(-1, 1), ay = rr(-1, 1), az = rr(-1, 1);
    const l = Math.hypot(ax, ay, az) || 1;
    const x = ax / l, y = ay / l, z = az / l;
    const a = rr(0.05, Math.PI * 1.95), c = Math.cos(a), s = Math.sin(a), t = 1 - c;
    return [
      t * x * x + c, t * x * y - s * z, t * x * z + s * y,
      t * x * y + s * z, t * y * y + c, t * y * z - s * x,
      t * x * z - s * y, t * y * z + s * x, t * z * z + c,
    ];
  };
  const mm = (ax, m) => {
    const s = [ax === 0 ? -1 : 1, ax === 1 ? -1 : 1, ax === 2 ? -1 : 1];
    return m.map((v, i) => v * s[Math.floor(i / 3)]);
  };
  const mk = (k, id) => {
    if (k === 'box') { const w = rr(10, 28), d = rr(10, 28), h = rr(10, 28); return createBoxBrep(w, d, h, { origin: [-w / 2, -d / 2, -h / 2], id }); }
    if (k === 'cyl') { const r = rr(4, 14), h = rr(10, 30); return createCylinderBrep(r, h, { center: [0, 0, -h / 2], id }); }
    if (k === 'sphere') { const r = rr(5, 14); return revolveProfile({ id, profile: [{ kind: 'line', start: [0, r] }, { kind: 'arc', start: [0, -r], center: [0, 0], direction: 'ccw' }], axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 }); }
    if (k === 'cone') { const r1 = rr(6, 14), r2 = rr(2, r1 * 0.7), h = rr(10, 26); return revolveProfile({ id, profile: [{ kind: 'line', start: [0, -h / 2] }, { kind: 'line', start: [r1, -h / 2] }, { kind: 'line', start: [r2, h / 2] }, { kind: 'line', start: [0, h / 2] }], axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 }); }
    if (k === 'torus') { const R = rr(8, 16), r = rr(2, Math.min(5, R * 0.45)); return revolveProfile({ id, profile: [{ kind: 'arc', start: [R + r, 0], center: [R, 0], direction: 'ccw' }, { kind: 'arc', start: [R - r, 0], center: [R, 0], direction: 'ccw' }], axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 }); }
    if (k === 'revolve') { const r0 = rr(3, 8), r1 = r0 + rr(4, 9), h = rr(8, 22), ang = pk([90, 120, 180, 270, 360]); return revolveProfile({ id, profile: [{ kind: 'line', start: [r0, -h / 2] }, { kind: 'line', start: [r1, -h / 2] }, { kind: 'line', start: [r1 * 0.85, h / 2] }, { kind: 'line', start: [r0, h / 2] }], axis: { origin: [0, 0], direction: [0, 1] }, angle: ang }); }
    if (k === 'sweep') { const hw = rr(2.5, 5.5), hh = rr(2.5, 5.5), len = rr(14, 28), bend = rr(-5, 5); return sweepSolid({ id, outer: [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]], path: { kind: 'curve', id: `${id}_path`, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[0, 0, -len / 2], [bend, bend * 0.5, 0], [0, 0, len / 2]], weights: [1, 1, 1] }, samples: 16 }); }
    throw new Error(`unexpected ${k}`);
  };
  return { rng, rr, ri, pk, mo, rm, mm, mk };
}

test('self-canceling 2-edge lens piece on NURBS face is discarded cleanly while full periodic sphere seams stay intact (#5290)', () => {
  const { rng, rr, ri, pk, mo, rm, mm, mk } = makeFuzzHelpers(43174);
  const PRIMS = ['box', 'cyl', 'cone', 'sphere', 'torus', 'revolve', 'sweep', 'loft'];
  const OPS = ['union', 'difference', 'intersection'];
  const n = ri(4, 6);
  let acc = mk(pk(PRIMS), 'p0');
  if (rng() < 0.6) {
    let m = rng() < 0.7 ? rm() : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    if (rng() < 0.25) m = mm(ri(0, 2), m);
    acc = transformBrep(acc, { matrix: m, offset: [mo(), mo(), mo()] });
  }
  for (let i = 1; i < n; i++) {
    const op = i === 1 ? (rng() < 0.65 ? 'union' : 'difference') : pk(OPS);
    const k = pk(PRIMS);
    let b = mk(k, `p${i}`);
    let m = rng() < 0.75 ? rm() : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    if (rng() < 0.25) m = mm(ri(0, 2), m);
    b = transformBrep(b, { matrix: m, offset: rng() < 0.45 ? [mo(), mo(), mo()] : [rr(-8, 8), rr(-8, 8), rr(-8, 8)] });
    acc = booleanAnalytic(acc, b, op, { id: `b${i}`, allowEmpty: true });
  }
  const report = checkBrep(acc, { strict: true });
  assert.equal(report.valid, true, report.issues.join('\n'));
  const bounds = brepBounds(acc);
  assert.ok([...bounds.min, ...bounds.max].every(Number.isFinite));
  assert.ok(brepMassProperties(acc, 1).volume > 0);
  // Adversarial counter-check: a full sphere (single periodic seam loop) unioned with a disjoint box must retain its full analytic volume.
  const sphere = revolveProfile({ id: 'sp', profile: [{ kind: 'line', start: [0, 5] }, { kind: 'arc', start: [0, -5], center: [0, 0], direction: 'ccw' }], axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 });
  const disjoint = booleanAnalytic(sphere, createBoxBrep(4, 4, 4, { origin: [20, 0, 0], id: 'bx' }), 'union', { id: 'sp_bx' });
  assert.equal(checkBrep(disjoint, { strict: true }).valid, true);
  const expectedVol = (4 / 3) * Math.PI * 125 + 64;
  assert.ok(Math.abs(brepMassProperties(disjoint, 1).volume - expectedVol) < 1e-4 * expectedVol);
});

test('flipped full-turn cylinder seamHalves preserves CW winding and avoids STITCH_SAME_SENSE_EDGE (#5271)', () => {
  const { rng, rr, ri, pk, mo, rm, mm, mk } = makeFuzzHelpers(39299);
  const PRIMS = ['box', 'cyl', 'cone', 'sphere', 'torus', 'revolve', 'sweep', 'loft'];
  const OPS = ['union', 'difference', 'intersection'];
  const n = ri(4, 6);
  let acc = mk(pk(PRIMS), 'p0');
  if (rng() < 0.6) {
    let m = rng() < 0.7 ? rm() : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    if (rng() < 0.25) m = mm(ri(0, 2), m);
    acc = transformBrep(acc, { matrix: m, offset: [mo(), mo(), mo()] });
  }
  for (let i = 1; i < n; i++) {
    const op = i === 1 ? (rng() < 0.65 ? 'union' : 'difference') : pk(OPS);
    const k = pk(PRIMS);
    let b = mk(k, `p${i}`);
    let m = rng() < 0.75 ? rm() : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    if (rng() < 0.25) m = mm(ri(0, 2), m);
    b = transformBrep(b, { matrix: m, offset: rng() < 0.45 ? [mo(), mo(), mo()] : [rr(-8, 8), rr(-8, 8), rr(-8, 8)] });
    acc = booleanAnalytic(acc, b, op, { id: `b${i}`, allowEmpty: true });
  }
  const report = checkBrep(acc, { strict: true });
  assert.equal(report.valid, true, report.issues.join('\n'));
  const bounds = brepBounds(acc);
  assert.ok([...bounds.min, ...bounds.max].every(Number.isFinite));
  assert.ok(brepMassProperties(acc, 1).volume > 0);
});

test('steep cylinder-plane ellipse uses grid-based tangents without 1024x edge explosion (#5264)', () => {
  const { rng, rr, ri, pk, mo, rm, mm, mk } = makeFuzzHelpers(38111);
  const PRIMS = ['box', 'cyl', 'cone', 'sphere', 'torus', 'revolve', 'sweep', 'loft'];
  const OPS = ['union', 'difference', 'intersection'];
  ri(4, 6);
  pk(PRIMS);
  let p0 = mk('revolve', 'p0');
  if (rng() < 0.6) {
    let m = rng() < 0.7 ? rm() : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    if (rng() < 0.25) m = mm(ri(0, 2), m);
    p0 = transformBrep(p0, { matrix: m, offset: [mo(), mo(), mo()] });
  }
  rng();
  pk(PRIMS);
  let p1 = mk('sweep', 'p1');
  let m = rng() < 0.75 ? rm() : [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (rng() < 0.25) m = mm(ri(0, 2), m);
  p1 = transformBrep(p1, { matrix: m, offset: [mo(), mo(), mo()] });
  const t0 = Date.now();
  const out = booleanAnalytic(p0, p1, 'union', { id: 'b1' });
  const ms1 = Date.now() - t0;
  assert.equal(checkBrep(out, { strict: true }).valid, true);
  assert.ok(out.edges.length < 500, `expected < 500 edges, got ${out.edges.length}`);
  assert.ok(ms1 < 10000, `expected op 1 < 10s, took ${ms1}ms`);
  // Subsequent op must also finish quickly without super-linear hang.
  const op2 = pk(OPS);
  pk(PRIMS);
  let p2 = mk('sweep', 'p2');
  let m2 = rng() < 0.75 ? rm() : [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (rng() < 0.25) m2 = mm(ri(0, 2), m2);
  p2 = transformBrep(p2, { matrix: m2, offset: rng() < 0.45 ? [mo(), mo(), mo()] : [rr(-8, 8), rr(-8, 8), rr(-8, 8)] });
  const t1 = Date.now();
  const out2 = booleanAnalytic(out, p2, op2, { id: 'b2', allowEmpty: true });
  const ms2 = Date.now() - t1;
  assert.equal(checkBrep(out2, { strict: true }).valid, true);
  assert.ok(ms2 < 10000, `expected op 2 < 10s, took ${ms2}ms`);
  // Direct fitPieces check on steep cylinder-plane ellipse (dot(n, axis) = -1.07e-5).
  const C = { c: [0, -9.741044299211353, 0], r: 7.070082250982524 };
  const P = { o: [3.764358944365126, 4.620459060428176, 4.755343149294945], n: [0.9999965437573103, -0.000010721236564706832, -0.0026291364531106478] };
  const along = P.n[1];
  const dP = P.n[0] * P.o[0] + P.n[1] * P.o[1] + P.n[2] * P.o[2];
  const at = (th) => {
    const bx = C.r * Math.cos(th), by = C.c[1], bz = C.r * Math.sin(th);
    return [bx, by + (dP - (P.n[0] * bx + P.n[1] * by + P.n[2] * bz)) / along, bz];
  };
  const pcs = fitPieces({ kind: 'param', at, t0: 1.008786453434744, t1: 1.0087990782235212 }, 2.5e-7, 0, false);
  assert.ok(pcs.length <= 4, `expected <= 4 fitted pieces, got ${pcs.length}`);
});

test('#5320: splitFaceAlongIsocline splits both seam-mate hemispheres of a sphere cleanly without [AMBIGUOUS]', () => {
  const R = 15;
  const raw = revolveProfile({
    id: 'sp',
    profile: [
      { kind: 'arc', start: [0, 0], end: [0, 2 * R], center: [0, R], direction: 'ccw' },
      { kind: 'line', start: [0, 2 * R], end: [0, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  // Rotate so sphere poles lie along Z (matching Studio upright Sphere primitive)
  const sphere = transformBrep(raw, { matrix: [1, 0, 0, 0, 0, -1, 0, 1, 0], offset: [0, 0, 0] });
  assert.equal(sphere.faces.length, 2);
  assert.notEqual(sphere.faces[0].name, sphere.faces[1].name, 'hemispheres must have distinct B-Rep face names');

  for (const pull of [[0, 0, 1], [1, 0, 0]]) {
    const res = splitFaceAlongIsocline(sphere, 'sp.side0', pull, { id: 'parting' });
    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `pull=${pull.join(',')} invalid: ${chk.issues.join('; ')}`);
    assert.equal(res.brep.faces.length, 4, `pull=${pull.join(',')} must yield 4 hemisphere quadrants`);
    const expVol = (4 / 3) * Math.PI * R ** 3;
    const expArea = 4 * Math.PI * R ** 2;
    assert.ok(Math.abs(brepMassProperties(res.brep, 1).volume - expVol) / expVol < 1e-5);
    assert.ok(Math.abs(brepSurfaceArea(res.brep) - expArea) / expArea < 1e-5);
  }
  // Pull along Y coincides with the sphere's XZ seam meridian, so neither hemisphere is crossed.
  assert.throws(() => splitFaceAlongIsocline(sphere, 'sp.side0', [0, 1, 0], { id: 'parting_y' }), /NO_ISOCLINE/);
});
