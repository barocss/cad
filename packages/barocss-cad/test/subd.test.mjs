import test from 'node:test';
import assert from 'node:assert/strict';
import { subdBrep, subdReport, tessellateBrep, evaluateSurfaceD1, SubdError, checkBrep, brepMassProperties, brepSurfaceArea, evaluateCadPart, exportStep, importStep, evaluateSurface, outputOf, checkOutput, massPropertiesOf, encodeBinaryStl, buildBrep, booleanAnalytic, brepFromPrismatic, prismaticFromProfile } from '../dist/index.js';
import { openEdges } from '../scripts/rb/stages.mjs';
import { tessellateBrepWithParameters } from '../dist/brep/brep-tessellate.js';

// SD1 (R5, D51): a regular SubD cage as its exact limit surface, bicubic B-spline faces built from the cage's topology.
// The check that does not trust the construction: one Catmull–Clark step (written here, apart from it) gives a cage
// with the same limit surface, so the same volume and area.
const vol = b => brepMassProperties(b, 1).volume;
function torusCage(n, m, R = 20, r = 6) {
  const positions = [], faces = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) { const u = 2 * Math.PI * i / n, v = 2 * Math.PI * j / m; positions.push((R + r * Math.cos(v)) * Math.cos(u), (R + r * Math.cos(v)) * Math.sin(u), r * Math.sin(v)); }
  const at = (i, j) => (i % n) * m + (j % m);
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) faces.push([at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]);
  return { positions, faces };
}
function gridCage(nx, ny, z = () => 0) {
  const positions = [], faces = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) positions.push(i * 10, j * 10, z(i, j));
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) faces.push([j * (nx + 1) + i, j * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i]);
  return { positions, faces };
}
const CUBE = { positions: [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10], faces: [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]] };
const CUBE_EDGES = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];

/** One Catmull–Clark step of a quad cage: sharp edges (boundary, creases) take the midpoint and (a + 6v + b)/8, corners stay. */
function catmullClark(cage) {
  const P = cage.positions, nv = P.length / 3, pt = v => [P[3 * v], P[3 * v + 1], P[3 * v + 2]];
  const add = (a, b, k = 1) => a.map((x, i) => x + k * b[i]), sc = (a, k) => a.map(x => x * k), sum = ps => ps.reduce((s, p) => add(s, p), [0, 0, 0]);
  const ek = (a, b) => Math.min(a, b) * nv + Math.max(a, b), crease = new Set((cage.creases ?? []).map(([a, b]) => ek(a, b)));
  const edgeFaces = new Map();
  cage.faces.forEach((f, k) => f.forEach((a, s) => { const key = ek(a, f[(s + 1) % 4]); if (!edgeFaces.has(key)) edgeFaces.set(key, []); edgeFaces.get(key).push(k); }));
  const sharp = key => crease.has(key) || edgeFaces.get(key).length < 2, other = (k, v) => Math.floor(k / nv) === v ? k % nv : Math.floor(k / nv);
  const fp = cage.faces.map(f => sc(sum(f.map(pt)), 1 / 4));
  const edgePt = (a, b) => { const key = ek(a, b); if (sharp(key)) return sc(add(pt(a), pt(b)), 0.5); const [f, g] = edgeFaces.get(key); return sc(add(add(pt(a), pt(b)), add(fp[f], fp[g])), 0.25); };
  const vertPt = v => {
    const es = [...edgeFaces.keys()].filter(k => Math.floor(k / nv) === v || k % nv === v), sh = es.filter(sharp);
    if (sh.length >= 3 || (sh.length === es.length && es.length === 2)) return pt(v);
    if (sh.length === 2) return sc(add(add(pt(other(sh[0], v)), pt(other(sh[1], v))), pt(v), 6), 1 / 8);
    const n = es.length, Q = sc(sum(cage.faces.flatMap((f, k) => f.includes(v) ? [fp[k]] : [])), 1 / n), R = sc(sum(es.map(k => sc(add(pt(v), pt(other(k, v))), 0.5))), 1 / n);
    return sc(add(add(Q, R, 2), pt(v), n - 3), 1 / n);
  };
  const positions = [], at = new Map(), put = (key, p) => { if (!at.has(key)) { at.set(key, positions.length / 3); positions.push(...p); } return at.get(key); };
  const faces = cage.faces.flatMap((f, k) => f.map((v, s) => [put(`v${v}`, vertPt(v)), put(`e${ek(v, f[(s + 1) % 4])}`, edgePt(v, f[(s + 1) % 4])), put(`f${k}`, fp[k]), put(`e${ek(f[(s + 3) % 4], v)}`, edgePt(f[(s + 3) % 4], v))]));
  const creases = [...crease].flatMap(key => { const a = Math.floor(key / nv), b = key % nv, e = at.get(`e${key}`); return [[at.get(`v${a}`), e], [e, at.get(`v${b}`)]]; });
  return { positions, faces, creases };
}

test('a regular torus cage: exact limit surface — one Catmull–Clark step gives the same volume and area to 1e-12; valid; faces of at most 13 × 13 quads', () => {
  for (const [n, m] of [[16, 8], [32, 12], [30, 30]]) {
    const cage = torusCage(n, m), a = subdBrep(cage, { id: 's' }), b = subdBrep(catmullClark(cage), { id: 's' });
    assert.equal(checkBrep(a).valid, true, checkBrep(a).issues[0]); assert.equal(checkBrep(b).valid, true);
    assert.ok(Math.abs(vol(b) / vol(a) - 1) < 1e-12, `${n}×${m} volume ${vol(a)} vs ${vol(b)}`);
    assert.ok(Math.abs(brepSurfaceArea(b) / brepSurfaceArea(a) - 1) < 1e-12, `${n}×${m} area`);
    assert.equal(checkBrep(a).topology[0].genus, 1);
    assert.ok(a.faces.every(f => f.surface.controlPoints.length <= 16 && f.surface.controlPoints[0].length <= 16));
    assert.ok(a.faces.every(f => /^s\.patch\d+$/.test(f.name)));
  }
});

test('sharp creases, boundaries and corners (OpenSubdiv rules): a creased torus and a bumpy open sheet agree with a Catmull–Clark step; a crease runs as the B-spline of its vertices', () => {
  const n = 16, m = 8, cage = torusCage(n, m);
  cage.creases = []; for (let i = 0; i < n; i++) for (const j of [0, m / 2]) cage.creases.push([i * m + j, ((i + 1) % n) * m + j]);
  const a = subdBrep(cage), b = subdBrep(catmullClark(cage));
  assert.equal(checkBrep(a).valid, true);
  assert.ok(Math.abs(vol(b) / vol(a) - 1) < 1e-12 && Math.abs(brepSurfaceArea(b) / brepSurfaceArea(a) - 1) < 1e-12);
  // The crease ring at j = 0 lies on z = 0 (its vertices do): every face edge on it does too.
  const ring = a.edges.filter(e => e.curve.controlPoints.every(p => Math.abs(p[2]) < 1e-12));
  assert.ok(ring.length >= 2, `${ring.length} edges on the crease ring`);
  const sheet = gridCage(6, 4, (i, j) => 3 * Math.sin(i) * Math.cos(j)), s = subdBrep(sheet), s2 = subdBrep(catmullClark(sheet));
  assert.equal(s.bodies[0].kind, 'sheet'); assert.equal(checkBrep(s).valid, true);
  assert.ok(Math.abs(brepSurfaceArea(s2) / brepSurfaceArea(s) - 1) < 1e-12);
  // Corners interpolated: the limit surface passes through the cage's four corners.
  const corners = [[0, 0, 0], [60, 0, 3 * Math.sin(6)], [0, 40, 0], [60, 40, 3 * Math.sin(6) * Math.cos(4)]];
  const at = [0, 1].flatMap(u => [0, 1].map(v => { const f = s.faces[0].surface, U = f.knotsU.at(-1), V = f.knotsV.at(-1); return evaluateSurface(f, u * U, v * V); }));
  for (const c of corners) assert.ok(at.some(p => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) < 1e-12), `corner ${c}`);
});

test('exact by construction: a flat grid fills its rectangle; an all-creased cube is the cube (every corner its own)', () => {
  assert.ok(Math.abs(brepSurfaceArea(subdBrep(gridCage(4, 3))) - 1200) < 1e-9);
  const cube = subdBrep({ ...CUBE, creases: CUBE_EDGES });
  assert.equal(cube.faces.length, 6); assert.equal(checkBrep(cube).valid, true);
  assert.ok(Math.abs(vol(cube) - 1000) < 1e-9 && Math.abs(brepSurfaceArea(cube) - 600) < 1e-9);
  // Wound inward, turned outward.
  assert.ok(Math.abs(vol(subdBrep({ ...CUBE, faces: CUBE.faces.map(f => [...f].reverse()), creases: CUBE_EDGES })) - 1000) < 1e-9);
});

test('refusals: bad cages INPUT (a bowtie, a face of two sides, an unknown vertex, a crease off the cage, a doubled face); past 32 edges at a vertex CAPABILITY', () => {
  const refused = (cage, code, re) => assert.throws(() => subdBrep(cage), e => e instanceof SubdError && e.code === code && re.test(e.message));
  refused({ positions: [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, -10, 0, 0, -10, -10, 0, 0, -10, 0], faces: [[0, 1, 2, 3], [0, 4, 5, 6]] }, 'INPUT', /vertex 0 joins faces that do not form one fan[\s\S]*not a manifold/);
  refused({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], faces: [[0, 1]] }, 'INPUT', /2 sides \(at least 3\)/);
  refused({ positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], faces: [[0, 1, 2, 9]] }, 'INPUT', /names vertex 9/);
  refused({ ...torusCage(8, 8), creases: [[0, 50]] }, 'INPUT', /not an edge/);
  const twice = torusCage(8, 8); twice.faces.push([...twice.faces[0]]);
  refused(twice, 'INPUT', /used twice the same way/);
  const fan = { positions: [0, 0, 0], faces: [] }, n = 33;
  for (let k = 0; k < 2 * n; k++) { const a = Math.PI * k / n, r = k % 2 ? 12 : 10; fan.positions.push(r * Math.cos(a), r * Math.sin(a), 0); }
  for (let k = 0; k < n; k++) fan.faces.push([0, 1 + 2 * k, 2 + 2 * k, 1 + (2 * k + 2) % (2 * n)]);
  refused(fan, 'CAPABILITY', /vertex 0 has 33 faces round it \(at most 32\)/);
});

test('part model: the subd feature — a solid with its patches named, a STEP round trip of its B-spline faces, a cube cage of caps', () => {
  const D = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
  const r = evaluateCadPart(D([{ id: 'ring', kind: 'subd', cage: torusCage(16, 8) }]));
  const o = outputOf(r, 'ring');
  assert.equal(o.representation, 'curved'); assert.equal(checkOutput(o).valid, true);
  assert.ok(o.brep.faces.every(f => /^ring\.patch\d+$/.test(f.name)));
  const back = importStep(exportStep([o.brep], { name: 'ring' }));
  assert.ok(Math.abs(vol(back) / massPropertiesOf(o).volume - 1) < 1e-9);
  // (SD2: a cube cage, extraordinary everywhere, is a solid of caps.)
  const cube = outputOf(evaluateCadPart(D([{ id: 'c', kind: 'subd', cage: CUBE }])), 'c');
  assert.equal(checkOutput(cube).valid, true); assert.ok(cube.brep.faces.every(f => /^c\.cap\d+_\d+$/.test(f.name)));
  assert.throws(() => evaluateCadPart(D([{ id: 'c', kind: 'subd', cage: { positions: [], faces: 'x' } }])), e => e.code === 'INPUT');
  // A Boolean with it goes through the analytic path (B-spline faces).
  const cut = evaluateCadPart(D([{ id: 'ring', kind: 'subd', cage: torusCage(16, 8) }, { id: 'c', kind: 'split', target: 'ring', axis: 'z', at: 0 }]));
  assert.equal(cut.outputs.length, 2);
  assert.ok(Math.abs(cut.outputs.reduce((s, x) => s + massPropertiesOf(x).volume, 0) / massPropertiesOf(o).volume - 1) < 1e-6);
});

// ---- SD2 (R7, D78): extraordinary vertices, n-gons and darts ---------------------------------------------------------
// Checked against an independent Catmull–Clark written here (any polygon; OpenSubdiv's sharp rules), each vertex then
// taken to its limit position (masks written here): the limit mesh's volume, refined 5 and 6 times, extrapolated.
function ccStep(cage) {
  const P = cage.positions, nv = P.length / 3, pt = v => [P[3 * v], P[3 * v + 1], P[3 * v + 2]];
  const ek = (a, b) => Math.min(a, b) * nv + Math.max(a, b), crease = new Set((cage.creases ?? []).map(([a, b]) => ek(a, b)));
  const edgeFaces = new Map(), vEdges = Array.from({ length: nv }, () => new Set()), vFaces = Array.from({ length: nv }, () => []);
  cage.faces.forEach((f, k) => f.forEach((a, s) => { const b = f[(s + 1) % f.length], key = ek(a, b); if (!edgeFaces.has(key)) edgeFaces.set(key, []); edgeFaces.get(key).push(k); vEdges[a].add(key); vEdges[b].add(key); vFaces[a].push(k); }));
  const sharp = key => crease.has(key) || edgeFaces.get(key).length < 2, other = (key, v) => Math.floor(key / nv) === v ? key % nv : Math.floor(key / nv);
  const fp = cage.faces.map(f => { const s = [0, 0, 0]; for (const v of f) { const p = pt(v); for (let i = 0; i < 3; i++) s[i] += p[i]; } return s.map(x => x / f.length); });
  const ep = key => { const a = pt(Math.floor(key / nv)), b = pt(key % nv); if (sharp(key)) return a.map((x, i) => (x + b[i]) / 2); const [f, g] = edgeFaces.get(key); return a.map((x, i) => (x + b[i] + fp[f][i] + fp[g][i]) / 4); };
  const vp = v => {
    const es = [...vEdges[v]], sh = es.filter(sharp), p = pt(v);
    if (sh.length >= 3 || (sh.length === 2 && vFaces[v].length === 1)) return p;
    if (sh.length === 2) { const a = pt(other(sh[0], v)), b = pt(other(sh[1], v)); return p.map((x, i) => (a[i] + 6 * x + b[i]) / 8); }
    const n = es.length, Q = [0, 0, 0], R = [0, 0, 0];
    for (const k of vFaces[v]) for (let i = 0; i < 3; i++) Q[i] += fp[k][i] / n;
    for (const key of es) { const o = pt(other(key, v)); for (let i = 0; i < 3; i++) R[i] += (p[i] + o[i]) / 2 / n; }
    return p.map((x, i) => (Q[i] + 2 * R[i] + (n - 3) * x) / n);
  };
  const positions = [], at = new Map(), put = (key, f) => { if (!at.has(key)) { at.set(key, positions.length / 3); positions.push(...f()); } return at.get(key); };
  const faces = cage.faces.flatMap((f, k) => f.map((v, s) => { const nx = f[(s + 1) % f.length], pv = f[(s + f.length - 1) % f.length];
    return [put(`v${v}`, () => vp(v)), put(`e${ek(v, nx)}`, () => ep(ek(v, nx))), put(`f${k}`, () => fp[k]), put(`e${ek(pv, v)}`, () => ep(ek(pv, v)))]; }));
  const creases = [...crease].flatMap(key => { const e = at.get(`e${key}`); return [[at.get(`v${Math.floor(key / nv)}`), e], [e, at.get(`v${key % nv}`)]]; });
  return { positions, faces, creases };
}
/** The limit mesh's volume, area and centroid (the solid's, by the divergence theorem over its triangles). */
function limitMeasures(cage, levels) {
  let c = cage; for (let i = 0; i < levels; i++) c = ccStep(c);
  const P = c.positions, nv = P.length / 3, pt = v => [P[3 * v], P[3 * v + 1], P[3 * v + 2]];
  const ek = (a, b) => Math.min(a, b) * nv + Math.max(a, b), crease = new Set(c.creases.map(([a, b]) => ek(a, b)));
  const edgeFaces = new Map(), vEdges = Array.from({ length: nv }, () => new Set()), diag = Array.from({ length: nv }, () => []);
  c.faces.forEach(f => f.forEach((a, s) => { const key = ek(a, f[(s + 1) % 4]); edgeFaces.set(key, (edgeFaces.get(key) ?? 0) + 1); vEdges[a].add(key); vEdges[f[(s + 1) % 4]].add(key); diag[a].push(f[(s + 2) % 4]); }));
  const sharp = key => crease.has(key) || edgeFaces.get(key) < 2, other = (key, v) => Math.floor(key / nv) === v ? key % nv : Math.floor(key / nv);
  const L = [];
  for (let v = 0; v < nv; v++) {
    const es = [...vEdges[v]], sh = es.filter(sharp), p = pt(v);
    if (sh.length >= 3 || (sh.length === 2 && diag[v].length === 1)) { L.push(p); continue; }
    if (sh.length === 2) { const a = pt(other(sh[0], v)), b = pt(other(sh[1], v)); L.push(p.map((x, i) => (a[i] + 4 * x + b[i]) / 6)); continue; }
    const n = es.length, s = p.map(x => n * n * x);
    for (const key of es) { const o = pt(other(key, v)); for (let i = 0; i < 3; i++) s[i] += 4 * o[i]; }
    for (const d of diag[v]) { const o = pt(d); for (let i = 0; i < 3; i++) s[i] += o[i]; }
    L.push(s.map(x => x / (n * (n + 5))));
  }
  let vol = 0, area = 0; const m = [0, 0, 0];
  for (const f of c.faces) for (const [i, j, k] of [[0, 1, 2], [0, 2, 3]]) {
    const a = L[f[i]], b = L[f[j]], d = L[f[k]], v = (a[0] * (b[1] * d[2] - b[2] * d[1]) - a[1] * (b[0] * d[2] - b[2] * d[0]) + a[2] * (b[0] * d[1] - b[1] * d[0])) / 6;
    vol += v; for (let x = 0; x < 3; x++) m[x] += v * (a[x] + b[x] + d[x]) / 4;
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    area += Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]) / 2;
  }
  return { volume: vol, area, centroid: m.map(x => x / vol) };
}
const limitVolume = (cage, levels) => limitMeasures(cage, levels).volume;
const extrapolated = (cage, l = 5) => { const a = limitVolume(cage, l), b = limitVolume(cage, l + 1); return b + (b - a) / 3; };
function prism(n, r = 10, h = 10) {
  const positions = [];
  for (const z of [0, h]) for (let k = 0; k < n; k++) { const a = 2 * Math.PI * k / n; positions.push(r * Math.cos(a), r * Math.sin(a), z); }
  const faces = [[...Array(n)].map((_, k) => n - 1 - k), [...Array(n)].map((_, k) => n + k)];
  for (let k = 0; k < n; k++) faces.push([k, (k + 1) % n, n + (k + 1) % n, n + k]);
  return { positions, faces };
}
const TET = { positions: [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10], faces: [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]] };
/** What every SD2 build promises: valid; G1 (to rounding) along every edge that is not sharp; the faces meet; near the limit. */
function promised(cage, id, dev) {
  const b = subdBrep(cage, { id }), c = checkBrep(b, { strict: true }), r = subdReport(cage, { id });
  assert.equal(c.valid, true, `${id}: ${c.issues[0]}`);
  assert.ok(r.g1.maxAngleDeg < 1e-5, `${id}: normals ${r.g1.maxAngleDeg}° apart`);
  assert.ok(r.g1.maxGapMM < 1e-12, `${id}: faces ${r.g1.maxGapMM} mm apart`);
  assert.ok(r.deviation.maxMM < dev, `${id}: ${r.deviation.maxMM} mm from the limit`);
  assert.ok(r.deviation.exactMaxMM < 1e-12, `${id}: an exact quad ${r.deviation.exactMaxMM} mm from the limit (the measure)`);
  // No degenerate point, no fold: G1 and a small distance do not show those (a folded cap once passed both).
  assert.ok(r.caps.minJacobianRatio > 0.05, `${id}: |Su × Sv| down to ${r.caps.minJacobianRatio} of its median`);
  assert.ok(r.caps.maxNormalTurnDeg < 15, `${id}: normals turn ${r.caps.maxNormalTurnDeg}° between grid neighbours`);
  // And it tessellates (the B-rep tessellator refines by normals: a fold never settles).
  const mesh = tessellateBrep(b, { segmentsPerQuarter: 8 });
  assert.ok(mesh.indices.length > 0, `${id}: tessellated`);
  return { b, r };
}

test('SD2 a cube cage (every vertex valence 3): one step, 24 G1 caps named by face and corner; G1 to rounding, no fold; within 0.004 mm of the limit; its volume the limit\'s to 2e-3; a STEP round trip of its double-knot faces', () => {
  const { b, r } = promised(CUBE, 'c', 0.004);
  assert.deepEqual([r.steps, r.irregularVertices, r.capCount, r.faces], [1, 8, 24, 24]);
  assert.deepEqual(b.faces.map(f => f.name).sort().slice(0, 4), ['c.cap0_0', 'c.cap0_1', 'c.cap0_2', 'c.cap0_3']);
  assert.ok(b.faces.every(f => f.surface.knotsU.join() === '0,0,0,0,0.25,0.25,1,1,1,1'));
  const v = vol(b), want = extrapolated(CUBE);
  assert.ok(Math.abs(v / want - 1) < 2e-3, `${v} vs the limit ${want}`);
  assert.ok(brepMassProperties(b, 1).centroid.every(x => Math.abs(x - 5) < 1e-9));
  const back = importStep(exportStep([b], { name: 'c' }));
  assert.ok(Math.abs(vol(back) / v - 1) < 1e-9);
  // The cage wound inward is turned outward.
  assert.ok(Math.abs(vol(subdBrep({ ...CUBE, faces: CUBE.faces.map(f => [...f].reverse()) })) / v - 1) < 1e-12);
});

test('SD2 n-gons: a tetrahedron (triangles) and pentagonal and hexagonal prisms take two steps (a face point beside an irregular vertex); exact B-spline faces between the caps; volumes the limit\'s to 2e-3', () => {
  for (const [cage, id, caps] of [[TET, 'tet', null], [prism(5), 'p5', null], [prism(6), 'p6', null]]) {
    const { b, r } = promised(cage, id, 0.011);
    assert.equal(r.steps, 2, id); void caps;
    const v = vol(b), want = extrapolated(cage);
    assert.ok(Math.abs(v / want - 1) < 2e-3, `${id}: ${v} vs the limit ${want}`);
    assert.ok(b.faces.some(f => f.name.startsWith(`${id}.patch`)) || id === 'tet', `${id} keeps exact patches`);
  }
});

test('SD2 creases and darts: a cube with its top ring creased (crease vertices of 3 edges); a torus with one crease edge ending inside (two darts) — G1 off the creases, the crease edges sharp; volumes the limit\'s', () => {
  const top = { ...CUBE, creases: [[4, 5], [5, 6], [6, 7], [7, 4]] };
  const t = promised(top, 't', 0.004);
  assert.ok(t.r.g1.sharpEdges >= 4);
  assert.ok(Math.abs(vol(t.b) / extrapolated(top) - 1) < 2e-3);
  const dart = torusCage(8, 6); dart.creases = [[0, 6]];
  const d = promised(dart, 'd', 0.058);
  assert.equal(d.r.irregularVertices, 2); assert.equal(checkBrep(d.b).topology[0].genus, 1);
  assert.ok(Math.abs(vol(d.b) / extrapolated(dart, 4) - 1) < 2e-3);
});

test('SD2 open sheets: a star of n quads round an inside vertex (valence 3, 5, 6) and a half star round a boundary vertex of 3 and 4 faces — G1 caps; the outer corners interpolated', () => {
  // (Their rims convex: a reflex rim corner folds the exact patch at it, by the cage, not the caps.)
  const star = n => { const positions = [0, 0, 0]; for (let k = 0; k < 2 * n; k++) { const a = Math.PI * k / n, r = 10; positions.push(r * Math.cos(a), r * Math.sin(a), 0.5 * Math.cos(3 * a)); } return { positions, faces: [...Array(n)].map((_, k) => [0, 1 + 2 * k, 1 + (2 * k + 1) % (2 * n), 1 + (2 * k + 2) % (2 * n)]) }; };
  const half = n => { const positions = [0, 0, 0]; for (let k = 0; k <= 2 * n; k++) { const a = Math.PI * k / (2 * n), r = 10; positions.push(r * Math.cos(a), r * Math.sin(a), 0.4 * Math.sin(2 * a)); } return { positions, faces: [...Array(n)].map((_, k) => [0, 1 + 2 * k, 2 + 2 * k, 3 + 2 * k]) }; };
  for (const n of [3, 5, 6]) { const { b, r } = promised(star(n), `s${n}`, 0.015); assert.equal(b.bodies[0].kind, 'sheet'); assert.equal(r.irregularVertices, 1); }
  for (const n of [3, 4]) {
    // (At a boundary vertex the limit's edges are not evenly spread; the caps' even angles cost the most there, D78.)
    const cage = half(n), { b, r } = promised(cage, `h${n}`, n === 3 ? 0.08 : 0.16);
    assert.equal(b.bodies[0].kind, 'sheet'); assert.ok(r.irregularVertices >= 1, `h${n}`);
    // The boundary's ends are corners: the surface passes through them.
    const P = cage.positions, ends = [[P[3], P[4], P[5]], [P[3 * (2 * n + 1)], P[3 * (2 * n + 1) + 1], P[3 * (2 * n + 1) + 2]]];
    const corners = b.faces.flatMap(f => [0, 1].flatMap(u => [0, 1].map(v => evaluateSurface(f.surface, u * f.surface.knotsU.at(-1), v * f.surface.knotsV.at(-1)))));
    for (const e of ends) assert.ok(corners.some(p => Math.hypot(p[0] - e[0], p[1] - e[1], p[2] - e[2]) < 1e-12), `h${n} corner ${e}`);
  }
});

test('SD2 leaves regular cages to SD1: a torus cage takes no step, its names and faces as before; the limit measure reads 0 on exact quads', () => {
  const r = subdReport(torusCage(16, 8), { id: 's' });
  assert.deepEqual([r.steps, r.capCount], [0, 0]);
  assert.ok(r.deviation.exactMaxMM < 1e-12 && r.deviation.exactSamples > 0);
  assert.ok(subdBrep(torusCage(16, 8), { id: 's' }).faces.every(f => /^s\.patch\d+$/.test(f.name)));
});

// ---- D79: shading and tessellation of SubD bodies ------------------------------------------------------------------
function boxCage(w, d, h, n) {
  const at = new Map(), positions = [], faces = [];
  const vertex = p => { const key = p.join(','); let i = at.get(key); if (i === undefined) { i = positions.length / 3; at.set(key, i); positions.push(-w / 2 + p[0] * w / n, -d / 2 + p[1] * d / n, p[2] * h / n); } return i; };
  for (const a of [0, 1, 2]) for (const s of [0, n]) {
    const [b, c] = s ? [(a + 1) % 3, (a + 2) % 3] : [(a + 2) % 3, (a + 1) % 3];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const p = (u, v) => { const q = [0, 0, 0]; q[a] = s; q[b] = u; q[c] = v; return vertex(q); }; faces.push([p(i, j), p(i + 1, j), p(i + 1, j + 1), p(i, j + 1)]); }
  }
  return { positions, faces };
}
/** The largest concave fold between neighbouring triangles (a dent; 0 on a convex body tessellated well). */
function worstFold(mesh) {
  const P = mesh.positions, I = mesh.indices, key = v => `${P[3 * v]},${P[3 * v + 1]},${P[3 * v + 2]}`, pt = v => [P[3 * v], P[3 * v + 1], P[3 * v + 2]], edges = new Map();
  for (let t = 0; t < I.length / 3; t++) for (let k = 0; k < 3; k++) { const a = key(I[3 * t + k]), c = key(I[3 * t + (k + 1) % 3]), e = a < c ? `${a}|${c}` : `${c}|${a}`; if (!edges.has(e)) edges.set(e, []); edges.get(e).push(t); }
  const tri = t => { const a = pt(I[3 * t]), b = pt(I[3 * t + 1]), c = pt(I[3 * t + 2]), u = b.map((x, i) => x - a[i]), v = c.map((x, i) => x - a[i]), n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n); return { n: n.map(x => x / l), c: [0, 1, 2].map(i => (a[i] + b[i] + c[i]) / 3) }; };
  let worst = 0;
  for (const ts of edges.values()) {
    if (ts.length !== 2) continue;
    const A = tri(ts[0]), B = tri(ts[1]);
    if ((B.c[0] - A.c[0]) * A.n[0] + (B.c[1] - A.c[1]) * A.n[1] + (B.c[2] - A.c[2]) * A.n[2] <= 0) continue;
    worst = Math.max(worst, Math.acos(Math.max(-1, Math.min(1, A.n[0] * B.n[0] + A.n[1] * B.n[1] + A.n[2] * B.n[2]))) * 180 / Math.PI);
  }
  return worst;
}

test('D79 display of a SubD box: vertex normals are the surface\'s own (they were each face\'s triangles\' average, 8° off on caps, 17° on exact faces — a seam at every edge); edge chords that tilted their triangles are split (a 51° dent, 180° on a finer cage, before); watertight', () => {
  const b = subdBrep(boxCage(30, 20, 16, 3), { id: 'n0' });
  const { mesh, parameters } = tessellateBrepWithParameters(b, { segmentsPerQuarter: 8 });
  let worst = 0;
  for (const f of mesh.faces) {
    const face = b.faces.find(x => x.id === f.faceId), uv = parameters.get(f.faceId).uv, sign = face.sense === 'forward' ? 1 : -1;
    for (let k = 0; k < f.vertexCount; k++) {
      const d = evaluateSurfaceD1(face.surface, uv[k][0], uv[k][1]), a = d.du, c = d.dv, n = [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]], l = Math.hypot(...n);
      const v = f.vertexOffset + k, m = [mesh.normals[3 * v], mesh.normals[3 * v + 1], mesh.normals[3 * v + 2]];
      worst = Math.max(worst, Math.acos(Math.max(-1, Math.min(1, sign * (n[0] * m[0] + n[1] * m[1] + n[2] * m[2]) / l))) * 180 / Math.PI);
    }
  }
  assert.ok(worst < 0.01, `vertex normals ${worst}° off the surface's`);
  assert.ok(worstFold(mesh) < 25, `a ${worstFold(mesh)}° dent`);
  assert.ok(worstFold(tessellateBrep(subdBrep(boxCage(30, 20, 16, 6)), { segmentsPerQuarter: 8 })) < 45);
  assert.equal(openEdges(mesh.positions, mesh.indices), 0);
});

test('PERF3 A4 (D82): caps kept by their vertex\'s 2-ring — the same cage again has the same caps; a vertex moved outside every irregular vertex\'s 2-ring leaves them all, one inside a corner\'s changes that corner\'s only', async () => {
  const { buildSubd } = await import('../dist/features/subd.js');
  const capsOf = b => new Map([...b.caps].map(([f, c]) => [f, JSON.stringify([c.vertex, c.poles, c.deviationMM])]));
  // (A shift no other test uses: built cold.)
  const cage = boxCage(30, 20, 16, 6), shifted = { ...cage, positions: cage.positions.map((x, i) => i % 3 === 1 ? x + 0.0123 : x) };
  const first = capsOf(buildSubd(shifted)), again = capsOf(buildSubd(shifted));
  assert.equal(first.size, 24); assert.deepEqual(again, first);
  const at = (p, x, y, z) => { for (let v = 0; v < p.length / 3; v++) if (Math.abs(p[3 * v] - x) < 1e-9 && Math.abs(p[3 * v + 1] - y) < 1e-9 && Math.abs(p[3 * v + 2] - z) < 1e-9) return v; throw new Error('no vertex'); };
  const moved = (v, dz) => { const p = [...shifted.positions]; p[3 * v + 2] += dz; return { ...shifted, positions: p }; };
  // The top's centre: three cage edges from every corner.
  const centre = at(shifted.positions, 0, 0.0123, 16);
  assert.deepEqual(capsOf(buildSubd(moved(centre, 3))), first);
  // Next to a top corner (two edges in along the top): in that corner's 2-ring, no other's.
  // (Cap vertices are the refined cage's: the three changed caps share one, the corner's.)
  const near = at(shifted.positions, -15 + 10, -10 + 20 / 3 * 2 + 0.0123, 16);
  const after = capsOf(buildSubd(moved(near, 0.5)));
  const changed = [...after].filter(([f, s]) => s !== first.get(f)).map(([f]) => JSON.parse(after.get(f))[0]);
  assert.ok(changed.length === 3 && new Set(changed).size === 1, JSON.stringify(changed));
});

test('PERF3 C16 (D82): the caps are kept whatever the cage\'s extent — the top\'s centre raised above the rest (a new extent) reuses every cap: the build far under a cold one, the caps the same', async () => {
  const { buildSubd } = await import('../dist/features/subd.js');
  const capsOf = b => new Map([...b.caps].map(([f, c]) => [f, JSON.stringify([c.vertex, c.poles, c.deviationMM])]));
  const cage = boxCage(30, 20, 16, 6), shifted = { ...cage, positions: cage.positions.map((x, i) => i % 3 === 0 ? x + 0.0456 : x) };
  let t0 = performance.now(); const first = buildSubd(shifted); const cold = performance.now() - t0;
  let centre = 0; for (let v = 0; v < shifted.positions.length / 3; v++) if (Math.abs(shifted.positions[3 * v] - 0.0456) < 1e-9 && Math.abs(shifted.positions[3 * v + 1]) < 1e-9 && Math.abs(shifted.positions[3 * v + 2] - 16) < 1e-9) centre = v;
  const p = [...shifted.positions]; p[3 * centre + 2] += 4;
  t0 = performance.now(); const raised = buildSubd({ ...shifted, positions: p }); const warm = performance.now() - t0;
  assert.deepEqual(capsOf(raised), capsOf(first));
  assert.ok(warm < 0.5 * cold, `${warm.toFixed(1)} ms raised against ${cold.toFixed(1)} ms cold: the caps were built again`);
});

test('D84 (R8.3) the owner\'s acceptance part, a SubD pipe clamp (conformance r8-subd-pipe-clamp, built by the studio\'s agent cage tools): what every SD2 build promises; one solid of genus 2; its volume the independent limit\'s; the tessellation\'s folds no worse than recorded', async () => {
  const { readFileSync } = await import('node:fs');
  const cage = JSON.parse(readFileSync(new URL('../conformance/r8/subd-pipe-clamp.json', import.meta.url), 'utf8')).input.partDocument.features[0].cage;
  const { b, r } = promised(cage, 'clamp', 0.02);
  assert.deepEqual([r.steps, r.irregularVertices, r.capCount], [1, 20, 88]);
  assert.deepEqual(checkBrep(b).topology.map(t => [t.shells, t.genus]), [[1, 2]]);
  // (Refined 3 and 4 times here, for time: the extrapolation is 6e-8 from the 4-and-5 one the case records.)
  const v = vol(b), want = extrapolated(cage, 3);
  assert.ok(Math.abs(v / want - 1) < 1e-6, `${v} vs the limit ${want}`);
  // D79's to-do, open (A5): sliver triangles along the rims' tight holding loops fold up to 88.6° inside exact patches
  // (the caps' normals turn 3.3° at most, above). Held where it is: no worse.
  assert.ok(worstFold(tessellateBrep(b, { segmentsPerQuarter: 8 })) < 89, 'a fold worse than recorded');
});

// ---- Issue #1201: high-valence cap folding, T-crease pinch, twisted crease slivers, and tessellateBrep fold guard ----
function starPatchCage1201(v, radius = 20, domeZ = 5, saddleZ = 1.5) {
  const positions = [0, 0, domeZ], faces = [];
  for (let k = 0; k < 2 * v; k++) {
    const a = Math.PI * k / v, r = k % 2 === 0 ? radius : radius * Math.SQRT2, z = saddleZ * Math.cos(2 * a);
    positions.push(r * Math.cos(a), r * Math.sin(a), z);
  }
  for (let k = 0; k < v; k++) faces.push([0, 1 + 2 * k, 1 + (2 * k + 1) % (2 * v), 1 + (2 * k + 2) % (2 * v)]);
  return { positions, faces };
}

function nacaAllQuadBlade(segs = 8, rings = 8, twistDeg = 24) {
  const positions = [], faces = [], creases = [];
  for (let k = 0; k < rings; k++) {
    const t = k / (rings - 1), z = t * 90, chord = 34 * (1 - 0.1 * t), twist = (twistDeg * Math.PI / 180) * t;
    const nacaY = xc => 5 * 0.29 * chord * (0.2969 * Math.sqrt(xc) - 0.1260 * xc - 0.3516 * xc * xc + 0.2843 * xc * xc * xc - 0.1036 * xc * xc * xc * xc);
    const xs = [0, 0.12, 0.4, 0.72, 1.0, 0.72, 0.4, 0.12];
    for (let s = 0; s < segs; s++) {
      const xc = xs[s], sign = s === 0 || s === 4 ? 0 : s < 4 ? 1 : -1;
      const px = xc * chord, py = sign * nacaY(xc), cx = px - 0.25 * chord;
      positions.push(cx * Math.cos(twist) - py * Math.sin(twist) + 0.25 * chord, cx * Math.sin(twist) + py * Math.cos(twist), z);
    }
  }
  for (let k = 0; k < rings - 1; k++) {
    for (let s = 0; s < segs; s++) faces.push([k * segs + s, k * segs + (s + 1) % segs, (k + 1) * segs + (s + 1) % segs, (k + 1) * segs + s]);
    creases.push([k * segs + 4, (k + 1) * segs + 4]);
  }
  faces.push([0, 7, 6, 1], [1, 6, 5, 2], [2, 5, 4, 3]);
  const top = (rings - 1) * segs;
  faces.push([top, top + 1, top + 6, top + 7], [top + 1, top + 2, top + 5, top + 6], [top + 2, top + 3, top + 4, top + 5]);
  return { positions, faces, creases };
}

test('Issue #1201: high-valence 3D curved star caps (v=16, 24, 28, 32) avoid folding/inversion and tessellate without hanging', () => {
  for (const v of [16, 24, 28, 32]) {
    const cage = starPatchCage1201(v);
    const b = subdBrep(cage, { id: `star${v}` });
    const c = checkBrep(b, { strict: true });
    const r = subdReport(cage, { id: `star${v}` });
    assert.equal(c.valid, true, `v=${v}: ${c.issues[0]}`);
    assert.ok(r.g1.maxAngleDeg < 1e-5, `v=${v}: normals ${r.g1.maxAngleDeg}° apart`);
    assert.ok(r.g1.maxGapMM < 1e-12, `v=${v}: faces ${r.g1.maxGapMM} mm apart`);
    assert.ok(r.caps.minJacobianRatio > 0.05, `v=${v}: minJacobianRatio ${r.caps.minJacobianRatio}`);
    assert.ok(r.caps.maxNormalTurnDeg < 15, `v=${v}: maxNormalTurnDeg ${r.caps.maxNormalTurnDeg}°`);
    const t0 = performance.now();
    const mesh = tessellateBrep(b, { segmentsPerQuarter: 8 });
    const tessMs = performance.now() - t0;
    assert.ok(mesh.indices.length > 0, `v=${v}: non-empty mesh`);
    assert.ok(tessMs < 5000, `v=${v}: tessellateBrep took ${tessMs.toFixed(0)} ms`);
    assert.ok(encodeBinaryStl(mesh.positions, mesh.indices).length > 84, `v=${v}: STL export`);
  }
});

test('Issue #1201: interior T-junction crease on curved dome avoids pinch and passes strict checks', () => {
  const positions = [], faces = [];
  for (let j = 0; j <= 4; j++) for (let i = 0; i <= 4; i++) {
    const x = (i - 2) * 10, y = (j - 2) * 10;
    positions.push(x, y, 3.5 * Math.cos(x / 15) * Math.cos(y / 15));
  }
  const idx = (i, j) => j * 5 + i;
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) faces.push([idx(i, j), idx(i + 1, j), idx(i + 1, j + 1), idx(i, j + 1)]);
  const cage = { positions, faces, creases: [[10, 11], [11, 12], [12, 13], [13, 14], [12, 17], [17, 22]] };
  const { b, r } = promised(cage, 'tcrease', 0.4);
  assert.ok(r.caps.minJacobianRatio > 0.8, `T-crease pinched: minJacobianRatio ${r.caps.minJacobianRatio}`);
  assert.ok(r.caps.maxNormalTurnDeg < 5, `T-crease pinched: maxNormalTurnDeg ${r.caps.maxNormalTurnDeg}°`);
  const mesh = tessellateBrep(b, { segmentsPerQuarter: 8 });
  assert.ok(encodeBinaryStl(mesh.positions, mesh.indices).length > 84);
});

test('Issue #1201: twisted airfoil blade with sharp trailing-edge crease is strict-valid, watertight, and exports STL without STL_FLOAT32_COLLAPSE', () => {
  for (const twistDeg of [24, 45]) {
    const cage = nacaAllQuadBlade(8, 8, twistDeg);
    const b = subdBrep(cage, { id: `aero${twistDeg}` });
    const c = checkBrep(b, { strict: true });
    const r = subdReport(cage, { id: `aero${twistDeg}` });
    assert.equal(c.valid, true, `twist=${twistDeg}: ${c.issues[0]}`);
    assert.ok(r.g1.maxAngleDeg < 1e-5, `twist=${twistDeg}: G1 angle ${r.g1.maxAngleDeg}°`);
    assert.ok(r.caps.minJacobianRatio > 0.05, `twist=${twistDeg}: minJacobianRatio ${r.caps.minJacobianRatio}`);
    assert.ok(r.caps.maxNormalTurnDeg < 15, `twist=${twistDeg}: maxNormalTurnDeg ${r.caps.maxNormalTurnDeg}°`);
    const mesh = tessellateBrep(b, { segmentsPerQuarter: 8 });
    assert.equal(openEdges(mesh.positions, mesh.indices), 0, `twist=${twistDeg}: watertight mesh`);
    let minEdge = Infinity;
    for (let o = 0; o < mesh.indices.length; o += 3) {
      const P = mesh.positions, a = mesh.indices[o], q = mesh.indices[o + 1], s = mesh.indices[o + 2];
      const d = (i, j) => Math.hypot(P[3 * i] - P[3 * j], P[3 * i + 1] - P[3 * j + 1], P[3 * i + 2] - P[3 * j + 2]);
      minEdge = Math.min(minEdge, d(a, q), d(q, s), d(s, a));
    }
    assert.ok(minEdge > 1e-4, `twist=${twistDeg}: sliver triangle edge ${minEdge}`);
    const stl = encodeBinaryStl(mesh.positions, mesh.indices);
    assert.ok(stl.length > 84);
  }
});

test('Issue #1201: tessellateBrep guards against directly folded NURBS surfaces and subdBrep refuses impossible folded 1-ring caps', () => {
  const cp = [];
  const xs = [0, 12, -2, 10], ys = [0, 12, -2, 10];
  for (let i = 0; i < 4; i++) {
    const row = [];
    for (let j = 0; j < 4; j++) row.push([xs[i], ys[j], Math.sin(i) * Math.cos(j) * 4]);
    cp.push(row);
  }
  const knots = [0, 0, 0, 0, 1, 1, 1, 1];
  const S = { kind: 'surface', id: 's0', degreeU: 3, degreeV: 3, knotsU: knots, knotsV: knots, controlPoints: cp, weights: cp.map(r => r.map(() => 1)) };
  const curve = (pts, id) => ({ kind: 'curve', id, degree: 3, knots, controlPoints: pts, weights: [1, 1, 1, 1] });
  const v = [cp[0][0], cp[3][0], cp[3][3], cp[0][3]].map((point, i) => ({ id: `v${i}`, point }));
  const edges = [
    { id: 'e0', curve: curve([cp[0][0], cp[1][0], cp[2][0], cp[3][0]], 'c0'), vertices: ['v0', 'v1'] },
    { id: 'e1', curve: curve([cp[3][0], cp[3][1], cp[3][2], cp[3][3]], 'c1'), vertices: ['v1', 'v2'] },
    { id: 'e2', curve: curve([cp[3][3], cp[2][3], cp[1][3], cp[0][3]], 'c2'), vertices: ['v2', 'v3'] },
    { id: 'e3', curve: curve([cp[0][3], cp[0][2], cp[0][1], cp[0][0]], 'c3'), vertices: ['v3', 'v0'] },
  ];
  const brep = buildBrep({
    source: { family: 'test', id: 'inv' }, vertices: v, edges,
    bodies: [{ id: 'b', kind: 'sheet', shells: [{ id: 'sh', closed: false, faces: [{ id: 'f0', surface: S, sense: 'forward', loops: [{ kind: 'outer', uses: edges.map(e => ({ edge: e.id, sense: 'forward' })) }] }] }] }],
  });
  const t0 = performance.now();
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 });
  const dt = performance.now() - t0;
  assert.ok(dt < 2000, `folded NURBS tessellateBrep took ${dt.toFixed(1)} ms`);
  assert.ok(mesh.indices.length > 0);

  const positions = [0, 0, 0];
  for (let k = 0; k < 12; k++) {
    const a = (k % 4 === 0) ? 0 : (k % 4 === 2 ? Math.PI : Math.PI * 0.5);
    positions.push(10 * Math.cos(a), 10 * Math.sin(a), (k % 2) ? 0 : 0.1);
  }
  const faces = Array.from({ length: 6 }, (_, k) => [0, 1 + 2 * k, 1 + (2 * k + 1) % 12, 1 + (2 * k + 2) % 12]);
  assert.throws(() => subdBrep({ positions, faces }), e => e instanceof SubdError && e.code === 'CAPABILITY');
});

// ---- Issue #1202: coplanar double-knot creased SubD caps in holes, Booleans, and oblique splits ----
function creasedTopCubeCage(size = 20) {
  const base = boxCage(size, size, size, 1);
  const topIdx = base.faces.findIndex(f => f.every(v => base.positions[3 * v + 2] === size));
  const tf = base.faces[topIdx];
  return {
    ...base,
    creases: [[tf[0], tf[1]], [tf[1], tf[2]], [tf[2], tf[3]], [tf[3], tf[0]]],
  };
}

function evalPartStrict(cage, extraFeatures) {
  const targetId = extraFeatures.at(-1).id;
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [{ id: 's', kind: 'subd', cage }, ...extraFeatures],
    outputs: [targetId],
  });
  return snap.outputs.map(out => {
    const strict = checkBrep(out.brep, { strict: true });
    assert.equal(strict.valid, true, `${targetId}: ${strict.issues.join('; ')}`);
    const mass = brepMassProperties(out.brep, 1);
    assert.ok(mass.volume > 0, `${targetId}: expected positive volume`);
    return { brep: out.brep, volume: mass.volume };
  });
}

test('Issue #1202: subd-creased-top supports centered and off-center Z-axis holes (through, blind, countersink) as strict manifold solids', async () => {
  const { readFileSync } = await import('node:fs');
  const r7Cage = JSON.parse(readFileSync(new URL('../conformance/r7/subd-creased-top.json', import.meta.url), 'utf8')).input.partDocument.features[0].cage;
  const cage20 = creasedTopCubeCage(20);
  const baseVol20 = vol(subdBrep(cage20, { id: 's' }));
  const baseVol10 = vol(subdBrep(r7Cage, { id: 's' }));

  const holeCases20 = [
    ['centered through', { id: 'h', kind: 'hole', target: 's', axis: 'z', center: [0, 0], radius: 3 }],
    ['centered blind', { id: 'h', kind: 'hole', target: 's', axis: 'z', center: [0, 0], radius: 3, depth: 8, side: 'max' }],
    ['centered countersink', { id: 'h', kind: 'hole', target: 's', axis: 'z', center: [0, 0], radius: 3, countersink: 9 }],
    ['off-center through (single cap)', { id: 'h', kind: 'hole', target: 's', axis: 'z', center: [3, 3], radius: 2 }],
    ['off-center blind (single cap)', { id: 'h', kind: 'hole', target: 's', axis: 'z', center: [3, 3], radius: 2, depth: 7, side: 'max' }],
    ['off-center countersink (single cap)', { id: 'h', kind: 'hole', target: 's', axis: 'z', center: [3, 3], radius: 2, countersink: 6 }],
    ['seam-crossing through', { id: 'h', kind: 'hole', target: 's', axis: 'z', center: [3, 0], radius: 2 }],
  ];
  const vols20 = new Map();
  for (const [label, holeFeat] of holeCases20) {
    const [res] = evalPartStrict(cage20, [holeFeat]);
    vols20.set(label, res.volume);
    assert.ok(res.volume > 0 && res.volume < baseVol20, `${label}: unexpected volume ${res.volume}`);
  }
  // Exact blind-hole depth volume on flat z=20 top (interior cylinder [-3..3]^2 x [12..20] & [1..5]^2 x [13..20] strictly inside solid)
  assert.ok(Math.abs(vols20.get('centered blind') - (baseVol20 - Math.PI * 9 * 8)) < 1e-6);
  assert.ok(Math.abs(vols20.get('off-center blind (single cap)') - (baseVol20 - Math.PI * 4 * 7)) < 1e-6);
  // Countersink removes more material than plain through hole of the same radius
  assert.ok(vols20.get('centered countersink') < vols20.get('centered through'));
  assert.ok(vols20.get('off-center countersink (single cap)') < vols20.get('off-center through (single cap)'));
  // Through holes have bounded height <= 20 mm along z
  assert.ok(baseVol20 - vols20.get('centered through') <= Math.PI * 9 * 20 + 1e-6);
  assert.ok(baseVol20 - vols20.get('off-center through (single cap)') <= Math.PI * 4 * 20 + 1e-6);

  for (const [label, holeFeat] of [
    ['r7 centered through', { id: 'h', kind: 'hole', target: 's', axis: 'z', center: [5, 5], radius: 1.5 }],
    ['r7 off-center through', { id: 'h', kind: 'hole', target: 's', axis: 'z', center: [7.5, 7.5], radius: 1 }],
    ['r7 centered countersink', { id: 'h', kind: 'hole', target: 's', axis: 'z', center: [5, 5], radius: 1.5, countersink: 4.5 }],
    ['r7 off-center blind', { id: 'h', kind: 'hole', target: 's', axis: 'z', center: [7.5, 7.5], radius: 1, depth: 4, side: 'max' }],
  ]) {
    const [res] = evalPartStrict(r7Cage, [holeFeat]);
    assert.ok(res.volume < baseVol10, label);
  }
});

test('Issue #1202: subd-creased-top supports union, difference, intersect, and oblique split across coplanar top caps as strict manifold solids', () => {
  const cage20 = creasedTopCubeCage(20);
  const baseVol = vol(subdBrep(cage20, { id: 's' }));
  const boxTool = (w, d, h, ox, oy, oz) => [
    { id: 'tsk', kind: 'sketch', profile: 'rectangle', min: [ox, oy], max: [ox + w, oy + d], plane: { origin: [0, 0, oz], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 't', kind: 'extrude', sketch: 'tsk', height: h },
  ];
  const cylTool = (cx, cy, oz, r, h) => [
    { id: 'tsk', kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r, plane: { origin: [0, 0, oz], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 't', kind: 'extrude', sketch: 'tsk', height: h },
  ];

  // Union crossing z = 20 (centered and off-center within a single cap) + flush coplanar at z = 20
  const [uCenter] = evalPartStrict(cage20, [...boxTool(8, 8, 10, -4, -4, 15), { id: 'u', kind: 'union', target: 's', tool: 't' }]);
  assert.ok(Math.abs(uCenter.volume - (baseVol + 8 * 8 * 5)) < 1e-6);

  const [uOff] = evalPartStrict(cage20, [...boxTool(4, 4, 10, 2, 2, 15), { id: 'u', kind: 'union', target: 's', tool: 't' }]);
  assert.ok(Math.abs(uOff.volume - (baseVol + 4 * 4 * 5)) < 1e-6);

  const [uFlush] = evalPartStrict(cage20, [...boxTool(6, 6, 8, -3, -3, 20), { id: 'u', kind: 'union', target: 's', tool: 't' }]);
  assert.ok(Math.abs(uFlush.volume - (baseVol + 6 * 6 * 8)) < 1e-6);

  // Difference crossing z = 20
  const [dCyl] = evalPartStrict(cage20, [...cylTool(3, 3, 15, 2.5, 10), { id: 'd', kind: 'difference', target: 's', tool: 't' }]);
  assert.ok(Math.abs(dCyl.volume - (baseVol - Math.PI * 2.5 * 2.5 * 5)) < 1e-6);

  const [dBoxFlush] = evalPartStrict(cage20, [...boxTool(6, 6, 6, -3, -3, 14), { id: 'd', kind: 'difference', target: 's', tool: 't' }]);
  assert.ok(Math.abs(dBoxFlush.volume - (baseVol - 6 * 6 * 6)) < 1e-6);

  // Intersection crossing z = 20
  const [iBox] = evalPartStrict(cage20, [...boxTool(12, 12, 12, -6, -6, 12), { id: 'i', kind: 'intersect', target: 's', tool: 't' }]);
  assert.ok(Math.abs(iBox.volume - (12 * 12 * 8)) < 1e-6);

  // Oblique splits across the creased top (including directly through top center/corner diagonal & chained after hole)
  for (const [normal, at] of [[[1, 0, 1], 18], [[1, 0, 1], 20], [[1, 0, 1], 25], [[1, 1, 2], 40], [[1, 0, 0], 0]]) {
    const pieces = evalPartStrict(cage20, [{ id: 'sp', kind: 'split', target: 's', normal, at }]);
    assert.equal(pieces.length, 2);
    const totalVol = pieces[0].volume + pieces[1].volume;
    assert.ok(Math.abs(totalVol - baseVol) < 1e-6, `split normal=${normal} at=${at}: ${totalVol} vs ${baseVol}`);
  }

  const [holed] = evalPartStrict(cage20, [{ id: 'h', kind: 'hole', target: 's', axis: 'z', center: [3, 3], radius: 2 }]);
  const chained = evalPartStrict(cage20, [
    { id: 'h', kind: 'hole', target: 's', axis: 'z', center: [3, 3], radius: 2 },
    { id: 'sp', kind: 'split', target: 'h', normal: [1, 1, 1], at: 20 },
  ]);
  assert.equal(chained.length, 2);
  assert.ok(Math.abs(chained[0].volume + chained[1].volume - holed.volume) < 1e-6);

  // Curved 1-face-sector creased caps also succeed without Jacobian singularity blowout
  const curvedCage = { ...cage20, positions: cage20.positions.slice() };
  curvedCage.positions[3 * 5 + 2] = 24;
  curvedCage.positions[3 * 7 + 2] = 24;
  const curvedBrep = subdBrep(curvedCage, { id: 'sc' });
  for (const [cx, cy, r] of [[0, 0, 3], [3, 3, 2]]) {
    const tool = brepFromPrismatic(
      prismaticFromProfile({ outer: [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }], height: 30, from: -1, tag: 'cy' }),
      { id: 'cy' }
    );
    const res = booleanAnalytic(curvedBrep, tool, 'difference', { id: 'curved_hole' });
    const chk = checkBrep(res, { strict: true });
    assert.equal(chk.valid, true, `curved (${cx},${cy}): ${chk.issues.join('; ')}`);
    assert.ok(Math.abs(brepMassProperties(res, 1).volume - (vol(curvedBrep) - Math.PI * r * r * 20)) < 500);
  }
});

test('Issue #5475: 54-quad SubD box 100% crease edge preserves sharp dihedral for chamfer 0.5 mm and emits exact UV pcurves for edge continuity', async () => {
  const { buildSubd } = await import('../dist/features/subd.js');
  const { finishBrepEdges } = await import('../dist/blend/edge-finish.js');
  const { measureBrepEdgeContinuity, cageTopology } = await import('../dist/index.js');

  const box = boxCage(30, 20, 16, 3);
  assert.equal(box.faces.length, 54);
  const topo = cageTopology(box);
  const topFrontEdges = [...topo.edges.values()].filter(e =>
    Math.abs(box.positions[3 * e.a + 2] - 16) < 1e-6 &&
    Math.abs(box.positions[3 * e.b + 2] - 16) < 1e-6 &&
    Math.abs(box.positions[3 * e.a + 1] + 10) < 1e-6 &&
    Math.abs(box.positions[3 * e.b + 1] + 10) < 1e-6,
  );
  const midRidge = topFrontEdges.find(e => topo.neighbours[e.a].length === 4 && topo.neighbours[e.b].length === 4);
  assert.ok(midRidge, 'expected middle top-front ridge edge');

  const built = buildSubd({ ...box, creases: [[midRidge.a, midRidge.b]] }, { id: 'subd' });
  const baseChk = checkBrep(built.brep, { strict: true });
  assert.equal(baseChk.valid, true, `creased SubD B-Rep strict check failed: ${baseChk.issues.join('; ')}`);

  // Every SubD B-Rep coedge must carry a native UV pcurve so continuity inspection never fails with missing-pcurve
  assert.equal(built.brep.coedges.every(c => c.pcurve !== undefined), true, 'all SubD coedges must have pcurves');
  assert.ok(built.sharpEdges.size >= 1, 'expected at least one sharp B-Rep edge from 100% crease');

  const baseVol = brepMassProperties(built.brep, 1).volume;
  for (const sharpId of built.sharpEdges) {
    const edge = built.brep.edges.find(e => e.id === sharpId);
    assert.ok(edge, `missing sharp edge ${sharpId}`);

    // Continuity inspection must succeed and report a sharp (non-tangent) dihedral angle
    const cont = measureBrepEdgeContinuity(built.brep, sharpId);
    assert.equal(cont.status, 'measured', `expected measured continuity, got ${JSON.stringify(cont)}`);
    assert.ok(cont.maximumAngleDegrees > 45, `expected sharp dihedral angle > 45 deg, got ${cont.maximumAngleDegrees}`);

    // Chamfer 0.5 mm must NOT falsely refuse with TANGENT_FACES; it must produce a strict-valid chamfered solid
    const chamfered = finishBrepEdges(built.brep, [edge.name ?? edge.id], 0.5, 'chamfer', 'ch5475');
    const chChk = checkBrep(chamfered, { strict: true });
    assert.equal(chChk.valid, true, `chamfered SubD B-Rep strict check failed: ${chChk.issues.join('; ')}`);
    const chVol = brepMassProperties(chamfered, 1).volume;
    assert.ok(chVol < baseVol && baseVol - chVol < 50, `expected small positive chamfer volume removal, base=${baseVol}, after=${chVol}`);
  }

  // Smooth uncreased SubD edge must measure near-tangent and STILL be refused by chamfer with TANGENT_FACES
  const smoothEdge = built.brep.edges.find(e => !built.sharpEdges.has(e.id));
  assert.ok(smoothEdge, 'expected at least one smooth SubD edge');
  const smoothCont = measureBrepEdgeContinuity(built.brep, smoothEdge.id);
  assert.equal(smoothCont.status, 'measured', `expected measured continuity on smooth edge, got ${JSON.stringify(smoothCont)}`);
  assert.ok(smoothCont.maximumAngleDegrees < 0.5, `expected near-tangent smooth edge, got ${smoothCont.maximumAngleDegrees} deg`);
  assert.throws(
    () => finishBrepEdges(built.brep, [smoothEdge.name ?? smoothEdge.id], 0.5, 'chamfer', 'chSmooth'),
    /tangentially/,
  );
});

function makeSubdBoxCageGrid(W, D, H, nx, ny, nz) {
  const positions = [];
  const vMap = new Map();
  const vid = (ix, iy, iz) => {
    const k = `${ix},${iy},${iz}`;
    if (vMap.has(k)) return vMap.get(k);
    const id = positions.length / 3;
    positions.push(-W / 2 + (W * ix) / nx, -D / 2 + (D * iy) / ny, (H * iz) / nz);
    vMap.set(k, id);
    return id;
  };
  const faces = [];
  for (let ix = 0; ix < nx; ix++) for (let iy = 0; iy < ny; iy++) {
    faces.push([vid(ix, iy, 0), vid(ix, iy + 1, 0), vid(ix + 1, iy + 1, 0), vid(ix + 1, iy, 0)]);
    faces.push([vid(ix, iy, nz), vid(ix + 1, iy, nz), vid(ix + 1, iy + 1, nz), vid(ix, iy + 1, nz)]);
  }
  for (let ix = 0; ix < nx; ix++) for (let iz = 0; iz < nz; iz++) {
    faces.push([vid(ix, 0, iz), vid(ix + 1, 0, iz), vid(ix + 1, 0, iz + 1), vid(ix, 0, iz + 1)]);
    faces.push([vid(ix, ny, iz), vid(ix, ny, iz + 1), vid(ix + 1, ny, iz + 1), vid(ix + 1, ny, iz)]);
  }
  for (let iy = 0; iy < ny; iy++) for (let iz = 0; iz < nz; iz++) {
    faces.push([vid(0, iy, iz), vid(0, iy, iz + 1), vid(0, iy + 1, iz + 1), vid(0, iy + 1, iz)]);
    faces.push([vid(nx, iy, iz), vid(nx, iy + 1, iz), vid(nx, iy + 1, iz + 1), vid(nx, iy, iz + 1)]);
  }
  return { positions, faces };
}

test('Issue #5305 (1): SubD -> NURBS solid after cylindrical cut supports closed & curved-open Shell across trimmed NURBS patches and refuses concave boss', () => {
  const docOf = (features) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, id: 'subd5305', features });

  // 1a. 2x2x2 SubD box (30x20x16) with Ø6 mm hole crossing 4-patch seam -> Closed Shell 1.0 mm
  const cage1 = makeSubdBoxCageGrid(30, 20, 16, 2, 2, 2);
  const cutFeats1 = [
    { id: 'box', kind: 'subd', cage: cage1 },
    { id: 'sk1', kind: 'sketch', plane: { origin: [0, 0, -5], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'circle', center: [0, 0], radius: 3 },
    { id: 'cyl', kind: 'extrude', sketch: 'sk1', height: 30 },
    { id: 'cut1', kind: 'difference', target: 'box', tool: 'cyl' },
  ];
  const cut1 = evaluateCadPart(docOf(cutFeats1)).outputs[0].brep;
  const cutVol1 = brepMassProperties(cut1, 1).volume;

  const closed1 = evaluateCadPart(docOf([...cutFeats1, { id: 'sh1', kind: 'shell', target: 'cut1', thickness: 1.0, open: [] }])).outputs[0].brep;
  const chk1 = checkBrep(closed1, { strict: true });
  assert.equal(chk1.valid, true, `closed 1mm shell invalid: ${chk1.issues.join('; ')}`);
  assert.equal(closed1.shells.length, 2, 'closed hollow shell must have outer + inner cavity shell');
  const volClosed1 = brepMassProperties(closed1, 1).volume;
  assert.ok(volClosed1 > 0 && volClosed1 < cutVol1 * 0.5, `expected hollow wall volume, got ${volClosed1} vs cut=${cutVol1}`);

  // 1b. Exact 2x scale invariance (60x40x32, Ø12 mm hole, Shell 2.0 mm): volume must scale by exact 8x
  const cage2 = makeSubdBoxCageGrid(60, 40, 32, 2, 2, 2);
  const cutFeats2 = [
    { id: 'box', kind: 'subd', cage: cage2 },
    { id: 'sk1', kind: 'sketch', plane: { origin: [0, 0, -5], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'circle', center: [0, 0], radius: 6 },
    { id: 'cyl', kind: 'extrude', sketch: 'sk1', height: 50 },
    { id: 'cut1', kind: 'difference', target: 'box', tool: 'cyl' },
  ];
  const closed2 = evaluateCadPart(docOf([...cutFeats2, { id: 'sh1', kind: 'shell', target: 'cut1', thickness: 2.0, open: [] }])).outputs[0].brep;
  const chk2 = checkBrep(closed2, { strict: true });
  assert.equal(chk2.valid, true, `closed 2mm shell invalid: ${chk2.issues.join('; ')}`);
  assert.equal(closed2.shells.length, 2);
  const volClosed2 = brepMassProperties(closed2, 1).volume;
  assert.ok(Math.abs(volClosed2 - 8 * volClosed1) / (8 * volClosed1) < 1e-3, `2x scale volume mismatch: ${volClosed2} vs 8*${volClosed1}`);

  // 1c. Curved-open Shell opening a smooth SubD patch on the cut solid
  const openPatch = cut1.faces.find(f => f.name && f.name.startsWith('box.patch') && f.loops.length === 1);
  assert.ok(openPatch, 'expected an unpierced smooth SubD patch to open');
  const opened = evaluateCadPart(docOf([...cutFeats1, { id: 'shOpen', kind: 'shell', target: 'cut1', thickness: 1.0, open: [openPatch.name] }])).outputs[0].brep;
  const chkOpen = checkBrep(opened, { strict: true });
  assert.equal(chkOpen.valid, true, `open curved shell invalid: ${chkOpen.issues.join('; ')}`);
  assert.equal(opened.shells.length, 1, 'opened shell must have a single closed manifold shell');
  const volOpen = brepMassProperties(opened, 1).volume;
  assert.ok(volOpen > 0 && volOpen < volClosed1, `opened shell volume ${volOpen} must be strictly less than closed ${volClosed1}`);

  // 1d. Tilted & off-origin SubD solid (Pillar 2 affine frame invariance) + cylindrical cut -> Closed Shell 1.0 mm
  const tiltOrigin = [40, -25, 17];
  const tiltE1 = [0.8, 0, 0.6];
  const tiltE2 = [0, 1, 0];
  const tiltN = [-0.6, 0, 0.8];
  const tiltedPositions = [];
  for (let i = 0; i < cage1.positions.length; i += 3) {
    const lx = cage1.positions[i], ly = cage1.positions[i + 1], lz = cage1.positions[i + 2];
    tiltedPositions.push(
      tiltOrigin[0] + lx * tiltE1[0] + ly * tiltE2[0] + lz * tiltN[0],
      tiltOrigin[1] + lx * tiltE1[1] + ly * tiltE2[1] + lz * tiltN[1],
      tiltOrigin[2] + lx * tiltE1[2] + ly * tiltE2[2] + lz * tiltN[2],
    );
  }
  const tiltedCage = { positions: tiltedPositions, faces: cage1.faces };
  const tiltedShell = evaluateCadPart(docOf([
    { id: 'box', kind: 'subd', cage: tiltedCage },
    { id: 'sk1', kind: 'sketch', plane: { origin: [tiltOrigin[0] - 5 * tiltN[0], tiltOrigin[1] - 5 * tiltN[1], tiltOrigin[2] - 5 * tiltN[2]], normal: tiltN, xAxis: tiltE1 }, profile: 'circle', center: [0, 0], radius: 3 },
    { id: 'cyl', kind: 'extrude', sketch: 'sk1', height: 30 },
    { id: 'cut1', kind: 'difference', target: 'box', tool: 'cyl' },
    { id: 'shTilt', kind: 'shell', target: 'cut1', thickness: 1.0, open: [] },
  ])).outputs[0].brep;
  const chkTilt = checkBrep(tiltedShell, { strict: true });
  assert.equal(chkTilt.valid, true, `tilted/off-origin 1mm shell invalid: ${chkTilt.issues.join('; ')}`);
  assert.equal(tiltedShell.shells.length, 2, 'tilted closed shell must have outer + inner cavity shell');
  const volTilt = brepMassProperties(tiltedShell, 1).volume;
  assert.ok(Math.abs(volTilt - volClosed1) / volClosed1 < 1e-3, `tilted shell volume mismatch: ${volTilt} vs ${volClosed1}`);

  // 1e. Adversarial concave boss unioned onto SubD solid must be refused cleanly with SHELL_FACE_KIND
  assert.throws(
    () => evaluateCadPart(docOf([
      { id: 'box', kind: 'subd', cage: cage1 },
      { id: 'sk1', kind: 'sketch', plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'circle', center: [0, 0], radius: 3 },
      { id: 'cyl', kind: 'extrude', sketch: 'sk1', height: 15 },
      { id: 'boss1', kind: 'union', target: 'box', tool: 'cyl' },
      { id: 'shBoss', kind: 'shell', target: 'boss1', thickness: 1.0, open: [] },
    ])),
    err => /SHELL_FACE_KIND|non-convex sharp edge/.test(err?.message ?? ''),
  );
});

test('Issue #5305 (2): SubD -> NURBS asymmetric extruded/creased cowl cut-edge Fillet R1 mm succeeds with strict manifold validity', () => {
  const docOf = (features) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, id: 'subd5305_fil', features });
  const cage = makeSubdBoxCageGrid(30, 20, 16, 3, 3, 3);
  for (let i = 0; i < cage.positions.length; i += 3) {
    if (cage.positions[i + 2] > 15 && cage.positions[i] > 0 && cage.positions[i] < 8 && cage.positions[i + 1] > 0 && cage.positions[i + 1] < 8) {
      cage.positions[i + 2] = 20;
    }
  }
  const topLeftIdx = cage.faces.findIndex(f => f.every(vi => cage.positions[vi * 3 + 2] > 15 && cage.positions[vi * 3] < -4 && Math.abs(cage.positions[vi * 3 + 1]) < 8));
  assert.ok(topLeftIdx >= 0);
  const fTop = cage.faces[topLeftIdx];
  const newTop = fTop.map(vi => {
    const ni = cage.positions.length / 3;
    cage.positions.push(cage.positions[vi * 3], cage.positions[vi * 3 + 1], cage.positions[vi * 3 + 2] + 3);
    return ni;
  });
  cage.faces[topLeftIdx] = newTop;
  const weightedCreases = [];
  for (let i = 0; i < 4; i++) {
    const a = fTop[i], b = fTop[(i + 1) % 4], c = newTop[(i + 1) % 4], d = newTop[i];
    cage.faces.push([a, b, c, d]);
    weightedCreases.push({ edge: [c, d], sharpness: 0.5 });
  }
  cage.weightedCreases = weightedCreases;

  const baseFeats = [
    { id: 'box', kind: 'subd', cage },
    { id: 'sk1', kind: 'sketch', plane: { origin: [0, 0, -5], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'circle', center: [0, 0], radius: 3 },
    { id: 'cyl', kind: 'extrude', sketch: 'sk1', height: 30 },
    { id: 'cut1', kind: 'difference', target: 'box', tool: 'cyl' },
  ];
  const cutBody = evaluateCadPart(docOf(baseFeats)).outputs[0].brep;
  const cutVol = brepMassProperties(cutBody, 1).volume;
  const topEdge = cutBody.edges
    .filter(e => e.name && e.name.includes('cyl') && e.name.includes('box'))
    .reduce((best, e) => (!best || e.curve.controlPoints[0][2] > best.curve.controlPoints[0][2] ? e : best), null);
  assert.ok(topEdge, 'expected top cut edge between SubD patch and bore cylinder');

  const filBody = evaluateCadPart(docOf([...baseFeats, { id: 'fil1', kind: 'fillet', target: 'cut1', edges: [topEdge.name], radius: 1 }])).outputs[0].brep;
  const chk = checkBrep(filBody, { strict: true });
  assert.equal(chk.valid, true, `filleted SubD cut solid invalid: ${chk.issues.join('; ')}`);
  const filVol = brepMassProperties(filBody, 1).volume;
  const removed = cutVol - filVol;
  assert.ok(removed > 3 && removed < 8, `expected R1 mm rim fillet removal ~4.5 mm^3, got ${removed.toFixed(3)} mm^3`);
});

test('Part of #6400: packBlocks separates flat regular SubD quads from curved rim quads so flat interiors promote to exact planes', async () => {
  const { surfaceOf } = await import('../dist/brep/analytic-surface.js');
  // A 6×6×3 grid box with a raised corner peak has flat z=0 interior quads adjacent to curved lifted rim quads.
  const cage = makeSubdBoxCageGrid(44, 30, 18, 4, 4, 2);
  // Lift only one outer bottom perimeter vertex slightly? No — lift an upper corner wall vertex so Catmull–Clark
  // smoothly curves the rim while leaving the inner bottom quads strictly flat at z=0.
  const minZ = Math.min(...Array.from({ length: cage.positions.length / 3 }, (_, i) => cage.positions[3 * i + 2]));
  const brep = subdBrep(cage, { id: 'flat_split_6400', steps: 2 });
  assert.equal(checkBrep(brep, { strict: true }).valid, true);

  let flatPlaneCount = 0;
  let mixedFlatCurvedCount = 0;
  for (const f of brep.faces) {
    const s = f.surface;
    const cps = s.controlPoints.flat();
    const zs = cps.map(p => p[2]);
    const zMin = Math.min(...zs);
    const zMax = Math.max(...zs);
    if (zMin >= minZ - 1e-6 && zMax <= minZ + 1e-6) {
      const promoted = surfaceOf(f, 1e-6, true);
      assert.equal(promoted.kind, 'plane', `flat bottom SubD face ${f.name} must promote to plane`);
      flatPlaneCount++;
    } else if (zMin <= minZ + 1e-6 && zMax > minZ + 1e-2) {
      // No single merged patch may contain an entire 4×4 interior block of strictly flat z=0 poles
      // alongside lifted curved poles.
      const nu = s.controlPoints.length;
      const nv = s.controlPoints[0].length;
      if (nu >= 7 && nv >= 7) {
        let flatRows = 0;
        for (let i = 0; i < nu; i++) {
          if (s.controlPoints[i].every(p => Math.abs(p[2] - minZ) <= 1e-6)) flatRows++;
        }
        if (flatRows >= 4) mixedFlatCurvedCount++;
      }
    }
  }
  assert.ok(flatPlaneCount >= 1, `expected at least 1 promoted flat bottom plane face, got ${flatPlaneCount}`);
  assert.equal(mixedFlatCurvedCount, 0, 'flat interior quads must not be merged into curved rim patches');

  // Unioning the flat-bottomed SubD box flush with a z=0 bored plate must succeed cleanly in both orders
  // (verifying `along` cut deduplication & flat plane promotion with zero open edges).
  const plate = booleanAnalytic(
    brepFromPrismatic(prismaticFromProfile({ outer: [{ kind: 'line', start: [-12, -12] }, { kind: 'line', start: [12, -12] }, { kind: 'line', start: [12, 12] }, { kind: 'line', start: [-12, 12] }], from: minZ, height: 12, tag: 'p' }), { id: 'p' }),
    brepFromPrismatic(prismaticFromProfile({ outer: [{ kind: 'arc', start: [6, 0], center: [0, 0], direction: 'ccw' }], from: minZ - 2, height: 20, tag: 'h' }), { id: 'h' }),
    'difference',
    { id: 'bored_plate' },
  );
  const uAB = booleanAnalytic(brep, plate, 'union', { id: 'u_ab' });
  const uBA = booleanAnalytic(plate, brep, 'union', { id: 'u_ba' });
  assert.equal(checkBrep(uAB, { strict: true }).valid, true);
  assert.equal(checkBrep(uBA, { strict: true }).valid, true);
  const vAB = brepMassProperties(uAB, 1).volume;
  const vBA = brepMassProperties(uBA, 1).volume;
  assert.ok(Math.abs(vAB - vBA) < 1e-1 * Math.max(1, Math.abs(vAB)), `union must be commutative: ${vAB} vs ${vBA}`);
});
