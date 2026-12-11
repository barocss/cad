import { checkBrep, marchingTetrahedra, meshVolume, voxelInsideFlags } from '@barocss/cad';
import test from 'node:test';
import assert from 'node:assert/strict';
import { withNode } from '../src/doc/graph';
import type { ModelNode } from '../src/doc/types';
import { evaluatePart, exportStudioStep, partBreps, type BodyResult } from '../src/engine/evaluate';
import { emptyDoc, type StudioDoc } from '../src/engine/doc';
import { dispatchTool, type ChatState } from '../src/chat/tools';
import { interference, massProperties } from '../src/analysis/analysis';
import { threeMfModelOf } from '../src/print/export3mf';
import { cavityField, meshPieces, planHollow } from '../src/print/hollow';
import { awayFromZero, gyroid, gyroidFraction, gyroidGradient, latticeField, mixedTetrahedra, planLattice, weldTau } from '../src/print/lattice';
import { isRefusal } from '../src/engine/refusal';

// AM7b (O57): a gyroid lattice infill, a separate mesh body inside an exactly hollowed part. Its solid fraction against the
// gyroid's own f(k) within the derived ε_MT + ε_mix + 4σ; the solid one component, nothing loose; every empty region
// drained (a sheet gyroid's two labyrinths); no overlap with the shell; refusals typed.

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);
async function hollowBox(w: number, d: number, hgt: number, t: number, drain = 3): Promise<{ doc: StudioDoc; bodies: BodyResult[] }> {
  const s: ChatState = { doc: emptyDoc(), bodies: [] }, r = await dispatchTool(s, 'run_command', { command: 'box', values: { w, d, h: hgt, x: 0, y: 0, z: 0 } }, evaluate); assert.ok(!r.isError, r.content);
  const e = await evaluate(r.state.doc); assert.ok(e.ok);
  const hol = planHollow(r.state.doc, e.bodies, { t, drain }); assert.equal(hol.report.route, 'exact');
  const e2 = await evaluate(hol.doc); assert.ok(e2.ok); return { doc: hol.doc, bodies: e2.bodies };
}
// (The coarse case for the kernel's intersection: its mesh Boolean takes minutes past a few thousand triangles.)
const COARSE = { w: 24, d: 24, h: 18, t: 3, drain: 6, L: 12, k: 0.8, vox: 3 };
const code = (f: () => unknown) => { try { f(); return 'none'; } catch (e) { return isRefusal(e) ? e.code : String(e); } };
const area = (m: { positions: ArrayLike<number>; indices: ArrayLike<number> }) => { let A = 0; const P = m.positions, I = m.indices; for (let t = 0; t < I.length; t += 3) { const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3, u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]]; A += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2; } return A; };

test('the solid fraction on whole cells: a 24 × 24 × 12 cavity of 6 mm cells, k 0.6 — the lattice over the cavity is f(k) within ε_MT + ε_mix + 4σ', () => {
  // (The cavity's field alone, no drains: a 30 × 30 × 18 box with a 3 mm wall, its cavity's corner the gyroid's phase.)
  const L = 6, k = 0.6, h = 0.5, t = 3, box = evaluatePart({ ...emptyDoc(), nodes: [{ id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] }, { id: 'n1', kind: 'extrude', sketch: 0, height: 18 }], nextId: 2 } as StudioDoc, 0);
  assert.ok(box.ok);
  const cav = cavityField(box.bodies[0].mesh, t, h), { psi, active } = latticeField(cav, [3, 3, 3], L, k, [], 2), tau = weldTau(30, L);
  awayFromZero(psi, tau);
  const mesh = marchingTetrahedra({ ...cav, phi: psi });
  const V = 24 * 24 * 12, vol = meshVolume(mesh.positions, mesh.indices), f = gyroidFraction(k), sigma = Math.sqrt(f * (1 - f) / 1e6);
  // (g: the least |∇G| over the mesh's band vertices — those on |G| = k, not on the cavity's walls.)
  let g = Infinity;
  for (let v = 0; v < mesh.positions.length; v += 3) { const p = [mesh.positions[v], mesh.positions[v + 1], mesh.positions[v + 2]]; if (Math.abs(Math.abs(gyroid(p, [3, 3, 3], L)) - k) < 0.05 * k && p.every((x, q) => x > 3 + h && x < (q === 2 ? 15 : 27) - h)) g = Math.min(g, gyroidGradient(p, [3, 3, 3], L)); }
  const w = 2 * Math.PI / L, A = area(mesh), N = mixedTetrahedra(cav, psi, active), eMT = A * (3 * w * w * h * h / 2 + tau) / g, eMix = N * h ** 3 / 6;
  console.log(`AM7b fraction: lattice ${(vol / V).toFixed(5)} vs f(k) ${f.toFixed(5)} (|Δ| ${Math.abs(vol / V - f).toFixed(5)}; ε_MT ${(eMT / V).toFixed(5)}, ε_mix ${(eMix / V).toFixed(5)} (${N} tets), 4σ ${(4 * sigma).toFixed(5)}); g ${g.toFixed(3)}, A ${A.toFixed(0)} mm², ${mesh.indices.length / 3} triangles`);
  assert.ok(Math.abs(vol / V - f) <= (eMT + eMix) / V + 4 * sigma, `${vol / V} vs ${f}`);
});

test('filled: the solid one component, nothing loose; every empty region drained (the two labyrinths); in the mass beside the exact shell', async () => {
  const { doc, bodies } = await hollowBox(30, 30, 18, 3), shellVolume = bodies[0].volume!;
  const { doc: out, report } = planLattice(doc, bodies, { cell: 6, k: 0.6, h: 0.5 }), e = await evaluate(out); assert.ok(e.ok, JSON.stringify(!e.ok && e).slice(0, 400));
  console.log(`AM7b fill: ${report.pieces} piece(s), ${report.dropped.count} dropped (${report.dropped.volume.toFixed(2)} mm³), ${report.drains.length} drain(s) added (${report.joined} joined), ${report.snapped} wall vertices snapped, ${report.triangles} triangles, lattice ${report.volume.toFixed(1)} mm³, ${report.mixed} mixed tets`);
  // (The lattice: the facet bodies, its pieces, their volumes its own; the shell: the B-rep, its drains added.)
  const lats = e.bodies.filter(b => b.family === 'faceted'), shell = e.bodies.find(b => b.family !== 'faceted')!;
  assert.equal(report.pieces, 1, 'corner sliver pruned, leaving one connected lattice body');
  assert.ok(report.dropped.count >= 1 && report.dropped.volume > 0 && report.dropped.volume < 0.1, JSON.stringify(report.dropped));
  assert.equal(lats.length, report.pieces); assert.ok(Math.abs(lats.reduce((s, b) => s + b.volume!, 0) - report.volume) <= 1e-6 * report.volume);
  for (const { key, brep } of partBreps(out)) assert.equal(checkBrep(brep, { strict: true }).valid, true, `strict B-rep check failed for ${key}`);
  assert.ok(report.drains.length >= 1, 'a sheet gyroid leaves two labyrinths: at least one more drain');
  assert.ok(shell.volume! < shellVolume, 'the new drains cut through the shell');
  // (Each body's voxels at h/4, OR'd — one triangle soup's parity would flip where the lattice meets the shell's wall: the
  // solid one 6-connected component; every empty voxel reached from outside.)
  const hc = 0.25, lo = shell.mesh.bounds.min, hi = shell.mesh.bounds.max, o: [number, number, number] = [lo[0] - 0.8, lo[1] - 0.87, lo[2] - 0.91], n = [0, 1, 2].map(q => Math.ceil((hi[q] - o[q] + 0.8) / hc) + 1);
  const solid = new Uint8Array(n[0] * n[1] * n[2]);
  for (const b of [shell, ...lats]) { const f = voxelInsideFlags(b.mesh.positions, b.mesh.indices, o, hc, n); for (let s = 0; s < f.length; s++) solid[s] |= f[s]; }
  const step = [1, n[0], n[0] * n[1]], flood = (seed: number, want: number, seen: Uint8Array) => { const stack = [seed]; seen[seed] = 1; while (stack.length) { const v = stack.pop()!, i = v % n[0], r = (v - i) / n[0], j = r % n[1], kk = (r - j) / n[1], ijk = [i, j, kk]; for (let ax = 0; ax < 3; ax++) for (const d of [-1, 1]) { const q = ijk[ax] + d; if (q < 0 || q >= n[ax]) continue; const w = v + d * step[ax]; if (solid[w] === want && !seen[w]) { seen[w] = 1; stack.push(w); } } } };
  const outside = new Uint8Array(solid.length); flood(0, 0, outside);
  let voids = 0; for (let s = 0; s < solid.length; s++) if (!solid[s] && !outside[s]) voids++;
  assert.equal(voids, 0, 'every empty region drained');
  let comps = 0; const seen = new Uint8Array(solid.length);
  for (let s = 0; s < solid.length; s++) if (solid[s] && !seen[s]) { comps++; flood(s, 1, seen); }
  assert.equal(comps, 1, 'the shell and its lattice, one solid');
  assert.equal(shell.innerShells ?? 0, 0);
});

test('no overlap with the shell by the kernel\'s intersection, every piece touching it (a coarse lattice, the kernel\'s mesh Boolean slow past ~1000 triangles); refusals typed', async () => {
  const { doc, bodies } = await hollowBox(COARSE.w, COARSE.d, COARSE.h, COARSE.t, COARSE.drain), { doc: out, report } = planLattice(doc, bodies, { cell: COARSE.L, k: COARSE.k, h: COARSE.vox });
  console.log(`AM7b coarse: ${report.triangles} triangles, ${report.pieces} piece(s), ${report.dropped.count} dropped, ${report.drains.length} drain(s) added`);
  const e = await evaluate(out); assert.ok(e.ok, JSON.stringify(!e.ok && e).slice(0, 400));
  const shell = e.bodies.find(b => b.family !== 'faceted')!, pairs = await interference(out, e.bodies, evaluate);
  assert.deepEqual(pairs.filter(p => 'overlap' in p), [], JSON.stringify(pairs));
  // (Each piece against the shell: touching — its wall vertices on the wall — and the pieces apart from one another.)
  const withShell = pairs.filter(p => p.a === shell.key || p.b === shell.key);
  assert.equal(withShell.length, report.pieces);
  for (const p of withShell) assert.ok((p.clearance as number) <= 1e-3, JSON.stringify(p));
  // (Refusals.)
  const plain = await dispatchTool({ doc: emptyDoc(), bodies: [] }, 'run_command', { command: 'box', values: { w: 30, d: 30, h: 18, x: 0, y: 0, z: 0 } }, evaluate), pe = await evaluate(plain.state.doc); assert.ok(pe.ok);
  assert.equal(code(() => planLattice(plain.state.doc, pe.bodies, { cell: 6, k: 0.6 })), 'NOT_HOLLOW');
  const fine = await hollowBox(30, 30, 18, 3);
  // (h > L/4; and h past the drain's radius 1.5 mm, its column holding no node.)
  for (const bad of [{ cell: 0, k: 0.6 }, { cell: 6, k: 0 }, { cell: 6, k: 1.6 }, { cell: 6, k: 0.6, h: 2 }, { cell: 12, k: 0.6, h: 2 }]) assert.equal(code(() => planLattice(fine.doc, fine.bodies, bad)), 'BAD_VALUES', JSON.stringify(bad));
});

// O60: STEP is the exact part. The lattice body's `infill` role (not its name) leaves it out of STEP, which says so; 3MF and
// the mass keep it; renamed, it is still left out.
test('STEP leaves the infill out and says so (by its role, not its name); 3MF and the mass keep it', async () => {
  const { doc, bodies } = await hollowBox(COARSE.w, COARSE.d, COARSE.h, COARSE.t, COARSE.drain), { doc: out } = planLattice(doc, bodies, { cell: COARSE.L, k: COARSE.k, h: COARSE.vox });
  const e = await evaluate(out); assert.ok(e.ok);
  const lats = e.bodies.filter(b => b.role === 'infill'), solids = (t: string) => (t.match(/=\s*(MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS|TESSELLATED_SOLID)\(/g) ?? []).length;
  assert.ok(lats.length >= 1 && lats.length === e.bodies.length - 1, 'every lattice piece is infill, the shell not');
  const step = exportStudioStep(out, { name: 'part' });
  assert.equal(solids(step.text), 1, 'the shell alone'); assert.doesNotMatch(step.text, /TRIANGULATED_FACE|TESSELLATED_SHELL/);
  assert.match(step.omitted?.join(' ') ?? '', /lattice infill not included \(.+\); 3MF carries it/);
  // (Without the role, the same doc's STEP carries every piece.)
  const plain = { ...out, nodes: out.nodes.map(n => n.kind === 'mesh' ? { ...n, role: undefined } : n) }, all = exportStudioStep(plain, { name: 'part' });
  assert.equal(solids(all.text), 1 + lats.length); assert.ok(!all.omitted?.some(x => x.startsWith('lattice infill')));
  // (Renamed: still left out.)
  const renamed = { ...out, nodes: out.nodes.map(n => n.kind === 'mesh' ? { ...n, name: 'my infill' } : n) }, r = exportStudioStep(renamed, { name: 'part' });
  assert.equal(solids(r.text), 1);
  // (3MF: an object for the shell and each piece; the mass: every body, the lattice's volume in it.)
  const model = threeMfModelOf(out, [{ doc: out, bodies: e.bodies }], 'part'); assert.ok(typeof model !== 'string', String(model));
  assert.equal(model.objects.length, e.bodies.length);
  assert.equal(massProperties(out, e.bodies).length, e.bodies.length);
});

// Issue #1163: prune tiny disconnected wall-corner / drain-rim slivers while keeping strict-valid B-reps and intended multi-chamber lattices.
test('issue #1163: prunes tiny disconnected wall-corner and drain-rim slivers on box and cylinder lattices with strict-valid B-rep', async () => {
  // 1) Studio default hollowed 40×30×20 box (t=2, drain=4, L=8, k=0.6, h=0.5): previously emitted 2 tiny 24-tri slivers (~0.021 & ~0.014 mm³).
  const box = await hollowBox(40, 30, 20, 2, 4);
  const boxLat = planLattice(box.doc, box.bodies, { cell: 8, k: 0.6, h: 0.5 });
  assert.equal(boxLat.report.pieces, 1, 'box lattice has a single connected component');
  assert.equal(meshPieces(boxLat.mesh).length, 1);
  assert.ok(boxLat.report.dropped.count >= 2, `expected corner + drain slivers dropped, got ${boxLat.report.dropped.count}`);
  assert.ok(boxLat.report.dropped.volume > 0 && boxLat.report.dropped.volume < 0.2, JSON.stringify(boxLat.report.dropped));
  const boxMeshNode = boxLat.doc.nodes.at(-1) as { kind: string; pieces?: number };
  assert.equal(boxMeshNode.kind, 'mesh');
  assert.equal(boxMeshNode.pieces, undefined, 'single-piece lattice mesh omits pieces split');
  const boxEval = await evaluate(boxLat.doc);
  assert.ok(boxEval.ok);
  const boxLats = boxEval.bodies.filter(b => b.family === 'faceted');
  assert.equal(boxLats.length, 1);
  assert.ok(Math.abs(boxLats[0].volume! - boxLat.report.volume) <= 1e-6 * boxLat.report.volume);
  assert.ok(boxLat.report.volume > 5700 && boxLat.report.volume < 6100, `unexpected box lattice volume ${boxLat.report.volume}`);
  for (const { key, brep } of partBreps(boxLat.doc)) assert.equal(checkBrep(brep, { strict: true }).valid, true, `box strict B-rep failed for ${key}`);

  // 2) Hollowed cylinder (r=20, h=20, t=2, drain=4, L=8, k=0.6): previously left ~6,141 mm³ primary + 2 micro-slivers at curved wall boundary.
  const cylCmd = await dispatchTool({ doc: emptyDoc(), bodies: [] }, 'run_command', { command: 'cylinder', values: { r: 20, h: 20, x: 0, y: 0, z: 0 } }, evaluate);
  assert.ok(!cylCmd.isError, cylCmd.content);
  const cylEval0 = await evaluate(cylCmd.state.doc); assert.ok(cylEval0.ok);
  const cylHol = planHollow(cylCmd.state.doc, cylEval0.bodies, { t: 2, drain: 4 });
  assert.equal(cylHol.report.route, 'exact');
  const cylEval1 = await evaluate(cylHol.doc); assert.ok(cylEval1.ok);
  const cylLat = planLattice(cylHol.doc, cylEval1.bodies, { cell: 8, k: 0.6 });
  assert.equal(cylLat.report.pieces, 1, 'cylinder lattice has a single connected component');
  assert.equal(meshPieces(cylLat.mesh).length, 1);
  assert.ok(cylLat.report.dropped.count >= 2, `expected curved-wall slivers dropped, got ${cylLat.report.dropped.count}`);
  assert.ok(cylLat.report.dropped.volume > 0 && cylLat.report.dropped.volume < 0.2, JSON.stringify(cylLat.report.dropped));
  const cylEval2 = await evaluate(cylLat.doc); assert.ok(cylEval2.ok);
  const cylLats = cylEval2.bodies.filter(b => b.family === 'faceted');
  assert.equal(cylLats.length, 1);
  assert.ok(Math.abs(cylLats[0].volume! - cylLat.report.volume) <= 1e-6 * cylLat.report.volume);
  assert.ok(cylLat.report.volume > 5900 && cylLat.report.volume < 6400, `unexpected cylinder lattice volume ${cylLat.report.volume}`);
  for (const { key, brep } of partBreps(cylLat.doc)) assert.equal(checkBrep(brep, { strict: true }).valid, true, `cylinder strict B-rep failed for ${key}`);
});

test('issue #1163: preserves intended multi-chamber lattice components while pruning their corner slivers', async () => {
  // Two chambers (30×30×18 and 18×18×16) joined by a thin 5×5 bridge (< 2t = 6), so exact hollowing creates two separate cavities.
  const s: ChatState = { doc: emptyDoc(), bodies: [] };
  let r = await dispatchTool(s, 'run_command', { command: 'box', values: { w: 30, d: 30, h: 18, x: 0, y: 0, z: 0 } }, evaluate); assert.ok(!r.isError);
  r = await dispatchTool(r.state, 'run_command', { command: 'box', values: { w: 12, d: 5, h: 5, x: 28, y: 12.5, z: 0 } }, evaluate); assert.ok(!r.isError);
  r = await dispatchTool(r.state, 'run_command', { command: 'box', values: { w: 18, d: 18, h: 16, x: 38, y: 6, z: 0 } }, evaluate); assert.ok(!r.isError);
  let doc = r.state.doc;
  let e = await evaluate(doc); assert.ok(e.ok);
  doc = withNode(doc, { kind: 'union', left: e.bodies[0].ref!, right: e.bodies[1].ref! } as ModelNode);
  e = await evaluate(doc); assert.ok(e.ok);
  doc = withNode(doc, { kind: 'union', left: e.bodies[0].ref!, right: e.bodies[1].ref! } as ModelNode);
  e = await evaluate(doc); assert.ok(e.ok);

  const hol = planHollow(doc, e.bodies, { t: 3, drain: 3 });
  assert.equal(hol.report.route, 'exact');
  assert.equal(hol.report.cavities.length, 2, 'two distinct hollow chambers');
  const eHol = await evaluate(hol.doc); assert.ok(eHol.ok);

  const lat = planLattice(hol.doc, eHol.bodies, { cell: 6, k: 0.6, h: 0.75 });
  assert.equal(lat.report.pieces, 2, 'both chamber lattices kept while corner slivers are pruned');
  assert.ok(lat.report.dropped.count >= 3, `expected corner slivers dropped, got ${lat.report.dropped.count}`);
  assert.ok(lat.report.dropped.volume > 0 && lat.report.dropped.volume < 5, JSON.stringify(lat.report.dropped));

  const eLat = await evaluate(lat.doc); assert.ok(eLat.ok);
  const lats = eLat.bodies.filter(b => b.family === 'faceted').sort((a, b) => b.volume! - a.volume!);
  assert.equal(lats.length, 2);
  assert.ok(lats[0].volume! > 2000 && lats[1].volume! > 400, `unexpected chamber volumes: ${lats.map(b => b.volume).join(', ')}`);
  for (const { key, brep } of partBreps(lat.doc)) assert.equal(checkBrep(brep, { strict: true }).valid, true, `multi-chamber strict B-rep failed for ${key}`);
});
