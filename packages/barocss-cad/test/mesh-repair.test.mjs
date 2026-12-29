import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnoseMesh, repairMesh, selfIntersections, facetBrepFromTriangles, facetBrepsFromTriangles, checkBrep, evaluateCadPart, CadPartError, DEFAULT_REPAIR, MESH_DEFECT_POSITION_CAP, isMeshBrepError, outputOf, massPropertiesOf, tessellateBrep } from '../dist/index.js';
import { makeHalfCellShift, makeNonFiniteValues, makeTwoDisjointOpenCups } from './helpers/adversarial-fixtures.mjs';

// M3 (R3.4): the broken set — a hole, flipped triangles, a fin, floaters, degenerate and duplicate triangles, crossing
// shells, an open sheet — each diagnosed, repaired by explicit steps, with the report it should give.

/** A 20 × 10 × 5 box whose top is a 4 × 2 grid of 5 mm squares (so a square hole can be cut in it), wound outward. */
function gridBox() {
  const P = [], I = [], at = new Map();
  const v = (x, y, z) => { const k = `${x},${y},${z}`; let i = at.get(k); if (i === undefined) { i = P.length / 3; P.push(x, y, z); at.set(k, i); } return i; };
  const quad = (a, b, c, d) => I.push(a, b, c, a, c, d);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) quad(v(5 * i, 5 * j, 5), v(5 * i + 5, 5 * j, 5), v(5 * i + 5, 5 * j + 5, 5), v(5 * i, 5 * j + 5, 5)); // top, +z
  for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) quad(v(5 * i, 5 * j, 0), v(5 * i, 5 * j + 5, 0), v(5 * i + 5, 5 * j + 5, 0), v(5 * i + 5, 5 * j, 0)); // bottom, −z
  for (let i = 0; i < 4; i++) { quad(v(5 * i, 0, 0), v(5 * i + 5, 0, 0), v(5 * i + 5, 0, 5), v(5 * i, 0, 5)); quad(v(5 * i, 10, 0), v(5 * i, 10, 5), v(5 * i + 5, 10, 5), v(5 * i + 5, 10, 0)); }
  for (let j = 0; j < 2; j++) { quad(v(0, 5 * j, 0), v(0, 5 * j, 5), v(0, 5 * j + 5, 5), v(0, 5 * j + 5, 0)); quad(v(20, 5 * j, 0), v(20, 5 * j + 5, 0), v(20, 5 * j + 5, 5), v(20, 5 * j, 5)); }
  return { P, I };
}
/** A UV sphere, outward. */
function sphere(r, n, m, c = [0, 0, 0]) {
  const P = [c[0], c[1], c[2] - r], I = [];
  for (let j = 1; j < m; j++) { const phi = -Math.PI / 2 + Math.PI * j / m; for (let i = 0; i < n; i++) { const th = 2 * Math.PI * i / n; P.push(c[0] + r * Math.cos(phi) * Math.cos(th), c[1] + r * Math.cos(phi) * Math.sin(th), c[2] + r * Math.sin(phi)); } }
  P.push(c[0], c[1], c[2] + r);
  const top = P.length / 3 - 1, at = (j, i) => 1 + (j - 1) * n + (i % n);
  for (let i = 0; i < n; i++) I.push(0, at(1, i + 1), at(1, i));
  for (let j = 1; j < m - 1; j++) for (let i = 0; i < n; i++) I.push(at(j, i), at(j, i + 1), at(j + 1, i + 1), at(j, i), at(j + 1, i + 1), at(j + 1, i));
  for (let i = 0; i < n; i++) I.push(at(m - 1, i), at(m - 1, i + 1), top);
  return { P, I };
}
const volumeOf = (P, I) => { let v = 0; for (let t = 0; t < I.length; t += 3) { const [a, b, c] = [I[t], I[t + 1], I[t + 2]].map(k => [P[3 * k], P[3 * k + 1], P[3 * k + 2]]); v += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]); } return v / 6; };
const addBox = (P, I, c, h) => { const b = P.length / 3; for (let k = 0; k < 8; k++) P.push(c[0] + (k & 1 ? h : -h), c[1] + (k & 2 ? h : -h), c[2] + (k & 4 ? h : -h)); for (const [a, e, f, d] of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) I.push(b + a, b + e, b + f, b + a, b + f, b + d); };

test('a clean box: nothing to report; repair leaves it as it was', () => {
  const { P, I } = gridBox(), d = diagnoseMesh(P, I);
  assert.deepEqual([d.degenerate, d.duplicates, d.nonManifoldEdges, d.inconsistentEdges, d.holes.length, d.pieces, d.selfIntersections, d.closed], [0, 0, 0, 0, 0, 1, 0, true]);
  const r = repairMesh(P, I);
  assert.equal(r.indices.length, I.length); assert.ok(r.report.closed);
  assert.ok(Math.abs(volumeOf(r.positions, r.indices) - 1000) < 1e-9);
});

test('a square hole in the flat top: found (8 rim edges, 20 mm), filled flat — the volume exactly the box\'s again, the patch its own face', () => {
  const { P, I } = gridBox();
  // The top's middle 2 × 1 squares (x 5..15, y 0..5 and 5..10? — the two middle columns' lower cells): 4 triangles out.
  const cut = I.slice(); cut.splice(6 * 1, 6); cut.splice(6 * 2, 6); // top cells (1,0) and (2,0) → a 10 × 5 hole
  const d = diagnoseMesh(P, cut);
  assert.equal(d.holes.length, 1); assert.equal(d.closed, false);
  assert.ok(Math.abs(d.holes[0].perimeter - 30) < 1e-9, String(d.holes[0].perimeter));
  const r = repairMesh(P, cut);
  assert.deepEqual([r.report.holesFilled, r.report.holesLeft, r.report.closed], [1, 0, true]);
  assert.ok(Math.abs(r.report.filledArea - 50) < 1e-9, String(r.report.filledArea));
  assert.ok(Math.abs(volumeOf(r.positions, r.indices) - 1000) < 1e-9, 'a planar fill closes it exactly');
  // Built with its fill groups, the patch is a face of its own (named so), and the body is a valid solid.
  const b = facetBrepFromTriangles(r.positions, r.indices, { id: 'm', groups: r.fill });
  assert.deepEqual(checkBrep(b).issues, []);
  assert.ok(b.faces.some(f => /^m\.fill0\.region\d+$/.test(f.name)));
  // Skipped: left open — it imports only as a sheet, said so.
  const open = repairMesh(P, cut, { ...DEFAULT_REPAIR, fill: { skip: [0] } });
  assert.deepEqual([open.report.holesLeft, open.report.closed], [1, false]);
  assert.throws(() => facetBrepFromTriangles(open.positions, open.indices), /not closed/);
  const sheet = facetBrepFromTriangles(open.positions, open.indices, { id: 's', open: true });
  assert.deepEqual(checkBrep(sheet).issues, []); assert.equal(sheet.bodies[0].kind, 'sheet');
});

test('a curved hole (a sphere\'s cap off): filled by refinement and fairing — denser than its rim, closed, its volume between the open and the whole', () => {
  const { P, I } = sphere(10, 32, 16), n = 32;
  // The top fan and the row below it out: a hole round the 14th row.
  const cut = I.slice(0, I.length - 3 * n - 6 * n);
  const d = diagnoseMesh(P, cut);
  assert.equal(d.holes.length, 1); assert.equal(d.holes[0].edges, n);
  const r = repairMesh(P, cut);
  assert.ok(r.report.closed); assert.equal(r.report.holesFilled, 1);
  assert.ok(r.report.fillTriangles > n - 2, `refined: ${r.report.fillTriangles} triangles over ${n} rim edges`);
  const v = volumeOf(r.positions, r.indices), whole = volumeOf(P, I);
  assert.ok(v > volumeOf(P, cut) && v < whole, `${v} between the open ${volumeOf(P, cut)} and the whole ${whole}`);
  assert.deepEqual(checkBrep(facetBrepFromTriangles(r.positions, r.indices, { groups: r.fill })).issues, []);
});

test('flipped triangles turned back; a mesh wound inside out turned outward; both counted', () => {
  const { P, I } = gridBox(), f = I.slice();
  for (const t of [3, 9, 20]) { const x = f[3 * t + 1]; f[3 * t + 1] = f[3 * t + 2]; f[3 * t + 2] = x; }
  const d = diagnoseMesh(P, f);
  assert.ok(d.inconsistentEdges > 0); assert.equal(d.closed, false);
  const r = repairMesh(P, f);
  assert.equal(r.report.flipped, 3); assert.ok(r.report.closed);
  assert.ok(Math.abs(volumeOf(r.positions, r.indices) - 1000) < 1e-9);
  const inside = I.slice(); for (let t = 0; t < inside.length; t += 3) { const x = inside[t + 1]; inside[t + 1] = inside[t + 2]; inside[t + 2] = x; }
  const o = repairMesh(P, inside);
  assert.equal(o.report.flipped, I.length / 3);
  assert.ok(Math.abs(volumeOf(o.positions, o.indices) - 1000) < 1e-9);
});

test('PERF3 B11: a triangle turned by both passes counts once — the first triangle among the flipped ones (the orient pass then turns all the others, the outward pass all of them back): 3 turned, not 3 + the rest twice', () => {
  const { P, I } = gridBox(), f = I.slice();
  for (const t of [0, 9, 20]) { const x = f[3 * t + 1]; f[3 * t + 1] = f[3 * t + 2]; f[3 * t + 2] = x; }
  const r = repairMesh(P, f);
  assert.equal(r.report.flipped, 3); assert.ok(r.report.closed);
  assert.ok(Math.abs(volumeOf(r.positions, r.indices) - 1000) < 1e-9);
});

test('a fin on an edge (three triangles there) dropped; degenerate and duplicate triangles dropped; all counted', () => {
  const { P, I } = gridBox(), apex = P.length / 3, Q = [...P, 3, 3, 9];
  const J = [...I, I[0], I[1], apex, I[1], I[0], apex];
  // Degenerate (a repeated corner, and three in a line) and a duplicate (the first triangle again, turned).
  J.push(I[0], I[0], I[1], I[3], I[4], I[3], I[2], I[1], I[0]);
  // (The fin's two triangles are one triangle either way round: a duplicate too, so one is left, and dropped as the fin.)
  const d = diagnoseMesh(Q, J);
  assert.deepEqual([d.nonManifoldEdges, d.degenerate, d.duplicates], [1, 2, 2]);
  const r = repairMesh(Q, J);
  assert.deepEqual([r.report.finsRemoved, r.report.finTriangles, r.report.degenerateRemoved, r.report.duplicatesRemoved, r.report.nonManifoldEdgesLeft, r.report.closed], [1, 1, 2, 2, 0, true]);
  assert.ok(Math.abs(volumeOf(r.positions, r.indices) - 1000) < 1e-9);
});

test('floaters under 1% of the largest piece dropped (count and volume); bigger pieces kept as bodies', () => {
  const { P, I } = gridBox(), Q = P.slice(), J = I.slice();
  for (let k = 0; k < 3; k++) addBox(Q, J, [40 + 4 * k, 0, 0], 0.5);
  addBox(Q, J, [0, 40, 0], 3); // 216 mm³: kept (21.6%)
  const d = diagnoseMesh(Q, J);
  assert.deepEqual([d.pieces, d.floaters], [5, 3]);
  const r = repairMesh(Q, J);
  assert.deepEqual([r.report.floatersRemoved, +r.report.floaterVolume.toFixed(9)], [3, 3]);
  assert.equal(facetBrepsFromTriangles(r.positions, r.indices).length, 2);
  const keep = repairMesh(Q, J, { ...DEFAULT_REPAIR, floaters: false });
  assert.equal(keep.report.floatersRemoved, 0);
});

test('crossing shells: self-intersections found (count and where), not repaired; Booleans on such a body refused, saying so', () => {
  const { P, I } = gridBox(), Q = P.slice(), J = I.slice();
  addBox(Q, J, [10, 5, 5], 2); // through the top
  const d = diagnoseMesh(Q, J);
  assert.ok(d.selfIntersections > 0, String(d.selfIntersections));
  const r = repairMesh(Q, J);
  assert.ok(r.report.selfIntersections > 0);
  const where = selfIntersections(Float64Array.from(Q), Uint32Array.from(J)).at;
  assert.ok(where.every(p => Math.abs(p[2] - 5) < 3), 'near the top');
  // One closed body through itself (the top's middle corner pushed through the bottom): a hole through it refused, saying why.
  const folded = gridBox(), F = folded.P.slice(), k = F.findIndex((_, i) => i % 3 === 0 && F[i] === 10 && F[i + 1] === 5 && F[i + 2] === 5);
  F[k] = 10.3; F[k + 1] = 5.4; F[k + 2] = -2;
  const d2 = diagnoseMesh(F, folded.I);
  assert.ok(d2.selfIntersections > 0 && d2.closed, `${d2.selfIntersections}`);
  const D = f => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: f });
  assert.throws(() => evaluateCadPart(D([{ id: 'm', kind: 'mesh', positions: F, indices: folded.I, representation: 'facets' }, { id: 'h', kind: 'hole', target: 'm', center: [3, 3], radius: 1 }])),
    e => e instanceof CadPartError && e.code === 'GEOMETRY' && /does not cross itself: this one does in \d+ place/.test(e.message));
});

test('an open sheet in a part: no mass and no Booleans, each refused with its reason', () => {
  const P = [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0], I = [0, 1, 2, 0, 2, 3];
  const D = f => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: f });
  assert.throws(() => evaluateCadPart(D([{ id: 's', kind: 'mesh', positions: P, indices: I, representation: 'facets' }])), /encloses nothing|not closed/);
  const snap = evaluateCadPart(D([{ id: 's', kind: 'mesh', positions: P, indices: I, representation: 'facets', open: true }]));
  assert.equal(outputOf(snap, 's').brep.bodies[0].kind, 'sheet');
  assert.throws(() => massPropertiesOf(outputOf(snap, 's')), /encloses no volume/);
  assert.throws(() => evaluateCadPart(D([{ id: 's', kind: 'mesh', positions: P, indices: I, representation: 'facets', open: true }, { id: 'h', kind: 'hole', target: 's', center: [5, 5], radius: 1 }])), /need a closed solid: this mesh is open/);
});

test('fill coarseness: half the resolution, about a quarter of the triangles; stages reported as it goes', () => {
  function sphereCut(n, m) { const P = [0, 0, -10], I = []; for (let j = 1; j < m; j++) { const phi = -Math.PI / 2 + Math.PI * j / m; for (let i = 0; i < n; i++) { const th = 2 * Math.PI * i / n; P.push(10 * Math.cos(phi) * Math.cos(th), 10 * Math.cos(phi) * Math.sin(th), 10 * Math.sin(phi)); } } const at = (j, i) => 1 + (j - 1) * n + (i % n); for (let i = 0; i < n; i++) I.push(0, at(1, i + 1), at(1, i)); for (let j = 1; j < m - 3; j++) for (let i = 0; i < n; i++) I.push(at(j, i), at(j, i + 1), at(j + 1, i + 1), at(j, i), at(j + 1, i + 1), at(j + 1, i)); return { P, I }; }
  const { P, I } = sphereCut(64, 40), stages = [];
  const fine = repairMesh(P, I, undefined, s => stages.push(s)), coarse = repairMesh(P, I, { ...DEFAULT_REPAIR, fill: { coarseness: 2 } });
  assert.deepEqual(stages, ['weld', 'fins', 'orient', 'fill 1 of 1', 'floaters', 'check']);
  assert.ok(fine.report.closed && coarse.report.closed);
  const ratio = coarse.report.fillTriangles / fine.report.fillTriangles;
  assert.ok(ratio > 0.15 && ratio < 0.45, `${coarse.report.fillTriangles} / ${fine.report.fillTriangles}`);
});

test('#5470 / #5429: face-split indexed meshes do not invert welded count (> unique vertices), and diagnoseMesh never reports closed=true when open edges exist', () => {
  // 1. 40x30x10 box with 24 per-face split vertices (8 unique corners): welded must be 0, never 16 (> 8).
  const D = f => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: f });
  const snap = evaluateCadPart(D([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 10 },
  ]));
  const boxBrep = outputOf(snap, 'e').brep;
  // Build face-split 24-vertex display-style mesh (3 copies per corner at exact coordinates)
  const { P: baseP, I: baseI } = gridBox();
  const splitP = [], splitI = [];
  for (let t = 0; t < baseI.length; t += 3) {
    const b = splitP.length / 3;
    for (let k = 0; k < 3; k++) {
      const v = baseI[t + k];
      splitP.push(baseP[3 * v], baseP[3 * v + 1], baseP[3 * v + 2]);
      splitI.push(b + k);
    }
  }
  const repClean = repairMesh(splitP, splitI);
  assert.equal(repClean.report.welded, 0, 'exact face-split duplicates must report 0 welded vertices');
  assert.equal(repClean.report.closed, true);
  assert.ok(Math.abs(volumeOf(repClean.positions, repClean.indices) - 1000) < 1e-9);

  // 2. Real tolerance crack (2 vertices separated by 1e-7 mm): welded must be exactly 1 (<= unique vertices).
  const crackedP = baseP.slice(), crackedI = baseI.slice();
  const vCrack = crackedP.length / 3;
  crackedP.push(baseP[0] + 1e-7, baseP[1], baseP[2]);
  crackedI[0] = vCrack;
  const repCracked = repairMesh(crackedP, crackedI);
  assert.equal(repCracked.report.welded, 1, 'real seam crack must count exactly 1 welded vertex');
  assert.ok(repCracked.report.welded <= repCracked.positions.length / 3);
  assert.equal(repCracked.report.closed, true);

  // 3. Non-loop open slit (2 open edges that cannot form a >=3-edge loop): closed MUST be false (#5429).
  assert.ok(boxBrep.faces.length === 6);
  const openTriP = [0, 0, 0, 10, 0, 0, 0, 10, 0];
  const openTriI = [0, 1, 2];
  const diagOpen = diagnoseMesh(openTriP, openTriI);
  assert.equal(diagOpen.closed, false, 'mesh with open boundary edges must never report closed=true');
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

// ---- #4896: mesh diagnosis completeness (loose vertices, capped edge positions, defect repairability) ----
const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test('#4896: loose-vertex-only and empty meshes report exact counts/positions and honour removeLooseVertices true vs false', () => {
  const emptyD = diagnoseMesh([], []);
  assert.deepEqual([emptyD.triangles, emptyD.vertices, emptyD.looseVertices, emptyD.boundaryEdges, emptyD.closed], [0, 0, 0, 0, false]);
  assert.deepEqual(emptyD.looseVertexAt, []);
  const emptyR = repairMesh([], []);
  assert.deepEqual([emptyR.positions.length, emptyR.indices.length, emptyR.report.looseVerticesRemoved, emptyR.report.closed], [0, 0, 0, false]);

  const loosePts = [1, 2, 3, -4.5, 0, 7.25, 100, -20, 0.5];
  const d = diagnoseMesh(loosePts, []);
  assert.equal(d.triangles, 0);
  assert.equal(d.vertices, 3);
  assert.equal(d.looseVertices, 3);
  assert.equal(d.closed, false);
  assert.deepEqual(d.looseVertexAt, [[1, 2, 3], [-4.5, 0, 7.25], [100, -20, 0.5]]);
  const looseSummary = d.defects.find(x => x.kind === 'looseVertices');
  assert.deepEqual(looseSummary, {
    kind: 'looseVertices',
    count: 3,
    repairable: true,
    repairStage: 'removeLooseVertices',
    positions: [[1, 2, 3], [-4.5, 0, 7.25], [100, -20, 0.5]],
  });

  // Default repairMesh removes loose vertices (removeLooseVertices: true)
  const rDrop = repairMesh(loosePts, []);
  assert.equal(rDrop.positions.length, 0);
  assert.equal(rDrop.indices.length, 0);
  assert.equal(rDrop.report.looseVerticesRemoved, 3);
  assert.equal(rDrop.report.closed, false);

  // Opt-out preserves loose vertices verbatim
  const rKeep = repairMesh(loosePts, [], { removeLooseVertices: false });
  assert.deepEqual(Array.from(rKeep.positions), loosePts);
  assert.equal(rKeep.indices.length, 0);
  assert.equal(rKeep.report.looseVerticesRemoved, 0);
  assert.equal(rKeep.report.closed, false);
  const dAfterKeep = diagnoseMesh(rKeep.positions, rKeep.indices);
  assert.equal(dAfterKeep.looseVertices, 3);
  assert.deepEqual(dAfterKeep.looseVertexAt, [[1, 2, 3], [-4.5, 0, 7.25], [100, -20, 0.5]]);
});

test('#4896: closed box + >64 loose vertices (including corner-coincident and 1e8 distant outlier) caps positions at 64 without welding absorption or weld-scale collapse', () => {
  const { P, I } = gridBox();
  const baseVertCount = P.length / 3;
  const Q = P.slice();
  // Loose vertex #0 coincides exactly with box corner 0; #1 is a 1e8 mm outlier; #2..#79 are grid points
  Q.push(P[0], P[1], P[2]);
  Q.push(1e8, 0, 0);
  for (let i = 2; i < 80; i++) Q.push(50 + i, -10, 0.5 * i);

  const d = diagnoseMesh(Q, I);
  assert.equal(d.triangles, I.length / 3);
  assert.equal(d.vertices, baseVertCount + 80);
  assert.equal(d.welded, 0, 'loose vertex coincident with corner must not be silently absorbed by weld');
  assert.equal(d.looseVertices, 80);
  assert.equal(d.looseVertexAt.length, MESH_DEFECT_POSITION_CAP);
  assert.deepEqual(d.looseVertexAt[0], [P[0], P[1], P[2]]);
  assert.deepEqual(d.looseVertexAt[1], [1e8, 0, 0]);
  assert.equal(d.closed, true, 'distant loose outlier must not inflate weld tolerance and collapse the box');

  const rDefault = repairMesh(Q, I);
  assert.equal(rDefault.report.looseVerticesRemoved, 80);
  assert.equal(rDefault.report.closed, true);
  assert.equal(rDefault.positions.length / 3, baseVertCount);
  assert.ok(Math.abs(volumeOf(rDefault.positions, rDefault.indices) - 1000) < 1e-9);
  assert.equal(diagnoseMesh(rDefault.positions, rDefault.indices).looseVertices, 0);

  const rPreserved = repairMesh(Q, I, { removeLooseVertices: false });
  assert.equal(rPreserved.report.looseVerticesRemoved, 0);
  assert.equal(rPreserved.report.closed, true);
  assert.equal(rPreserved.positions.length / 3, baseVertCount + 80);
  assert.ok(Math.abs(volumeOf(rPreserved.positions, rPreserved.indices) - 1000) < 1e-9);
  const dPreserved = diagnoseMesh(rPreserved.positions, rPreserved.indices);
  assert.equal(dPreserved.looseVertices, 80);
  assert.equal(dPreserved.looseVertexAt.length, MESH_DEFECT_POSITION_CAP);
  assert.deepEqual(dPreserved.looseVertexAt[0], [P[0], P[1], P[2]]);
  assert.deepEqual(dPreserved.looseVertexAt[1], [1e8, 0, 0]);
});

test('#4896: half-cell boundary loose vertex is never absorbed into adjacent triangle corner', () => {
  const shift = makeHalfCellShift(1e-3);
  const [pMinus, pPlus] = shift.roundBoundaryPair;
  const P = [
    pMinus[0], pMinus[1], pMinus[2],
    pMinus[0] + 10, pMinus[1], pMinus[2],
    pMinus[0], pMinus[1] + 10, pMinus[2],
    pPlus[0], pPlus[1], pPlus[2], // loose vertex straddling (k + 0.5)*tol
  ];
  const I = [0, 1, 2];
  const d = diagnoseMesh(P, I, { weldDistance: shift.tol });
  assert.equal(d.looseVertices, 1);
  assert.equal(d.looseVertexAt.length, 1);
  assert.ok(dist3(d.looseVertexAt[0], pPlus) < 1e-12);
});

test('#4896: non-manifold edge midpoint, inconsistent winding edge midpoint, and >64 boundary/non-manifold caps', () => {
  // 1. Single non-manifold edge (3 triangles sharing edge a-b) -> exact midpoint
  const { P, I } = gridBox();
  const a = I[0], b = I[1];
  const expectedNmMid = [(P[3 * a] + P[3 * b]) / 2, (P[3 * a + 1] + P[3 * b + 1]) / 2, (P[3 * a + 2] + P[3 * b + 2]) / 2];
  const apex = P.length / 3;
  const Q = [...P, 3, 3, 12];
  const J = [...I, a, b, apex];
  const dNm = diagnoseMesh(Q, J);
  assert.equal(dNm.nonManifoldEdges, 1);
  assert.equal(dNm.nonManifoldEdgeAt.length, 1);
  assert.ok(dist3(dNm.nonManifoldEdgeAt[0], expectedNmMid) < 1e-12, `got ${dNm.nonManifoldEdgeAt[0]} vs ${expectedNmMid}`);
  const nmDefect = dNm.defects.find(x => x.kind === 'nonManifoldEdges');
  assert.equal(nmDefect.count, 1);
  assert.equal(nmDefect.repairable, true);
  assert.equal(nmDefect.repairStage, 'fins');
  assert.equal(nmDefect.positions.length, 1);

  // 2. >64 non-manifold edges -> count is exact (70), nonManifoldEdgeAt capped at 64
  const nmP = [], nmI = [];
  for (let i = 0; i < 70; i++) {
    const base = nmP.length / 3;
    const x = i * 5;
    nmP.push(x, 0, 0, x, 2, 0, x + 1, 1, 1, x - 1, 1, 1, x, 1, -1);
    nmI.push(base, base + 1, base + 2, base, base + 1, base + 3, base, base + 1, base + 4);
  }
  const dNmCap = diagnoseMesh(nmP, nmI);
  assert.equal(dNmCap.nonManifoldEdges, 70);
  assert.equal(dNmCap.nonManifoldEdgeAt.length, MESH_DEFECT_POSITION_CAP);

  // 3. Inconsistent winding edge on a tilted non-axis-aligned shared edge -> exact midpoint
  const incP = [0, 0, 0, 10, 4, 2, 0, 10, 0, 0, -10, 0];
  const incI = [0, 1, 2, 0, 1, 3]; // both triangles traverse 0 -> 1
  const dInc = diagnoseMesh(incP, incI);
  assert.equal(dInc.inconsistentEdges, 1);
  assert.equal(dInc.inconsistentEdgeAt.length, 1);
  assert.ok(dist3(dInc.inconsistentEdgeAt[0], [5, 2, 1]) < 1e-12);
  const incDefect = dInc.defects.find(x => x.kind === 'inconsistentEdges');
  assert.equal(incDefect.count, 1);
  assert.equal(incDefect.repairable, true);
  assert.equal(incDefect.repairStage, 'orient');

  // 4. Open sphere cap with 80 boundary edges (>64) -> boundaryEdges=80, boundaryEdgeAt capped at 64
  const { P: sP, I: sI } = sphere(10, 80, 16);
  const sCut = sI.slice(0, sI.length - 3 * 80 - 6 * 80);
  const dOpen = diagnoseMesh(sP, sCut);
  assert.equal(dOpen.boundaryEdges, 80);
  assert.equal(dOpen.boundaryEdgeAt.length, MESH_DEFECT_POSITION_CAP);
  assert.ok(dOpen.boundaryEdgeAt.every(p => p.every(Number.isFinite) && Math.abs(Math.hypot(p[0], p[1], p[2]) - 10) < 0.2));
  assert.equal(dOpen.holes.length, 1);
  const bdDefect = dOpen.defects.find(x => x.kind === 'boundaryEdges');
  assert.equal(bdDefect.count, 80);
  assert.equal(bdDefect.repairable, true);
  assert.equal(bdDefect.repairStage, 'fill');
  assert.equal(bdDefect.positions.length, MESH_DEFECT_POSITION_CAP);

  // 5. Multi-shell open cups (Pillar 1 fixture) -> 2 holes, positive boundaryEdges & exact midpoints
  const cupsMesh = tessellateBrep(makeTwoDisjointOpenCups());
  const dCups = diagnoseMesh(cupsMesh.positions, cupsMesh.indices);
  assert.equal(dCups.closed, false);
  assert.equal(dCups.holes.length, 2);
  assert.ok(dCups.boundaryEdges >= 8);
  assert.equal(dCups.boundaryEdgeAt.length, Math.min(dCups.boundaryEdges, MESH_DEFECT_POSITION_CAP));
});

test('#4896: selfIntersections explicitly marked repairable: false with repairStage: null while repairable defects carry their stage', () => {
  const { P, I } = gridBox(), Q = P.slice(), J = I.slice();
  addBox(Q, J, [10, 5, 5], 2);
  const d = diagnoseMesh(Q, J);
  assert.ok(d.selfIntersections > 0);
  const si = d.defects.find(x => x.kind === 'selfIntersections');
  assert.ok(si);
  assert.equal(si.count, d.selfIntersections);
  assert.equal(si.repairable, false);
  assert.equal(si.repairStage, null);
  assert.equal(si.positions.length, d.selfIntersectionAt.length);
  assert.ok(si.positions.length > 0 && si.positions.length <= MESH_DEFECT_POSITION_CAP);

  const expectedStages = {
    looseVertices: 'removeLooseVertices',
    degenerateTriangles: 'degenerate',
    duplicateTriangles: 'degenerate',
    nonManifoldEdges: 'fins',
    inconsistentEdges: 'orient',
    boundaryEdges: 'fill',
    holes: 'fill',
    floaters: 'floaters',
  };
  for (const [kind, stage] of Object.entries(expectedStages)) {
    const entry = d.defects.find(x => x.kind === kind);
    assert.ok(entry, `missing defect summary for ${kind}`);
    assert.equal(entry.repairable, true, `${kind} should be repairable`);
    assert.equal(entry.repairStage, stage, `${kind} stage`);
  }
});

test('#4896: non-finite vertex coordinates (including loose vertices), bad indices, and invalid weldDistance are rejected cleanly', () => {
  const { P, I } = gridBox();
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    // Non-finite referenced vertex
    const badRef = P.slice();
    badRef[0] = bad;
    assert.throws(() => diagnoseMesh(badRef, I), e => isMeshBrepError(e) && /finite/.test(e.message));
    assert.throws(() => repairMesh(badRef, I), e => isMeshBrepError(e) && /finite/.test(e.message));

    // Non-finite loose (unreferenced) vertex
    const badLoose = [...P, bad, 0, 0];
    assert.throws(() => diagnoseMesh(badLoose, I), e => isMeshBrepError(e) && /finite/.test(e.message));
    assert.throws(() => repairMesh(badLoose, I), e => isMeshBrepError(e) && /finite/.test(e.message));
  }

  for (const badTol of makeNonFiniteValues()) {
    assert.throws(() => diagnoseMesh(P, I, { weldDistance: badTol }), e => isMeshBrepError(e) && /weldDistance/.test(e.message));
    assert.throws(() => repairMesh(P, I, { weldDistance: badTol }), e => isMeshBrepError(e) && /weldDistance/.test(e.message));
  }

  for (const badIdx of [-1, P.length / 3, 1.5, Number.NaN]) {
    const badI = I.slice();
    badI[0] = badIdx;
    assert.throws(() => diagnoseMesh(P, badI), e => isMeshBrepError(e) && /index out of range/.test(e.message));
    assert.throws(() => repairMesh(P, badI), e => isMeshBrepError(e) && /index out of range/.test(e.message));
  }
});
