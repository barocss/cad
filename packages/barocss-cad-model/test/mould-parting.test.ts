import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { withLook } from '../src/app/bodies';
import { dispatchTool } from '../src/chat/tools';
import { partingLine } from '../src/mould/parting';
import { undercuts } from '../src/mould/undercut';
import { splitStraddles, toolingPlan } from '../src/mould/tooling';
import { printability } from '../src/print/rules';

// IM5 (O81): the parting line against closed forms — a box (its walls along the pull: by default in the − half, the
// loop round the top, 2(w + d) long, flat; put in the + half, round the bottom), a box drafted 2° (its walls + by
// their draft: the loop round the bottom), a cylinder lying across the pull (straddling: its isocline the two lines
// z = 0, 2 × 40 long, then the caps' upper halves — 80 + two 16-gon half circles, stepped 0 … 10; to be split along
// it, not built); the person's halves; the report's rule.

const evaluate = async (doc: StudioDoc) => evaluateDoc(doc, 1);
const bodiesOf = (doc: StudioDoc): BodyResult[] => { const r = evaluateDoc(doc, 1); assert.ok(r.ok, JSON.stringify(!r.ok && r.error)); return r.bodies; };
const extrude = (sketch: Record<string, unknown>, h: number, draft?: number): StudioDoc => withNode(withNode(emptyDoc(), sketch as never), { kind: 'extrude', sketch: 0, height: h, ...(draft !== undefined ? { draft } : {}) });
const box = (draft?: number) => extrude({ kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] }, 10, draft);
const crossCylinder = () => extrude({ kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] } }, 40);
// (The display mesh's half circle: 16 chords of a radius-10 circle.)
const halfCircle = 2 * 16 * 10 * Math.sin(Math.PI / 32);

test('IM5 a box pulled along +Z: its walls along the pull go to the − half by default — one loop round the top, 140 long, flat at 10; put in the + half, the loop round the bottom at 0', () => {
  const doc = box(), p = partingLine(doc, bodiesOf(doc), [0, 0, 1]);
  assert.deepEqual(p.faces.filter(f => f.basis === 'wall default').map(f => f.face).sort(), ['n1.side0', 'n1.side1', 'n1.side2', 'n1.side3']);
  assert.equal(p.loops.length, 1); assert.deepEqual(p.split, []);
  const [l] = p.loops;
  assert.ok(l.closed && l.flat && Math.abs(l.length - 140) <= 1e-9 && Math.abs(l.pullRange[0] - 10) <= 1e-6, JSON.stringify(l));
  const up = partingLine(doc, bodiesOf(doc), [0, 0, 1], { 'n1.side0': '+', 'n1.side1': '+', 'n1.side2': '+', 'n1.side3': '+' });
  assert.ok(up.loops.length === 1 && up.loops[0].flat && Math.abs(up.loops[0].pullRange[0]) <= 1e-6 && Math.abs(up.loops[0].length - 140) <= 1e-9, JSON.stringify(up.loops));
});

test('IM5 a box drafted 2°: its walls in the + half by their draft — the loop round the bottom, the sketch\'s 140, at 0', () => {
  const doc = box(2), p = partingLine(doc, bodiesOf(doc), [0, 0, 1]);
  assert.ok(p.faces.filter(f => f.face.startsWith('n1.side')).every(f => f.half === '+' && f.basis === 'draft'), JSON.stringify(p.faces));
  assert.ok(p.loops.length === 1 && p.loops[0].closed && p.loops[0].flat && Math.abs(p.loops[0].pullRange[0]) <= 1e-6 && Math.abs(p.loops[0].length - 140) <= 1e-9, JSON.stringify(p.loops));
});

test('IM5 a cylinder lying across the pull: straddling, its isocline z = 0 traced on the exact surface (80 long), the loop closed round it and the caps\' upper halves, stepped; to split — or put whole in one half: then two loops round the caps', () => {
  const doc = crossCylinder(), p = partingLine(doc, bodiesOf(doc), [0, 0, 1]);
  assert.deepEqual(p.split.map(x => [x.face, +x.isoclineLength.toFixed(9)]), [['n1.side0', 80]]);
  assert.equal(p.loops.length, 1);
  const [l] = p.loops;
  assert.ok(l.closed && !l.flat && Math.abs(l.length - (80 + 2 * halfCircle)) <= 1e-4 && Math.abs(l.pullRange[0]) <= 1e-6 && Math.abs(l.pullRange[1] - 10) <= 1e-4, JSON.stringify(l));
  // (The isocline's points on z = 0 exactly: the bisection on the exact normal.)
  assert.ok(l.points.filter(q => Math.abs(q[2]) <= 1e-9).length >= 4);
  const whole = partingLine(doc, bodiesOf(doc), [0, 0, 1], { 'n1.side0': '+' });
  assert.deepEqual(whole.split, []); assert.equal(whole.loops.length, 2);
  for (const x of whole.loops) assert.ok(x.closed && Math.abs(x.length - 2 * halfCircle) <= 1e-4, JSON.stringify(x));
});

test('IM5 in the manufacturability report: a box passes (one flat loop); the cross cylinder warned (the face to split named, the split not built); its halves set — the doc\'s sides, or the tool\'s; no pull — unknown', async () => {
  const moulded = (d: StudioDoc, sides?: Record<string, '+' | '-'>): StudioDoc => withLook({ ...d, process: 'injection', mould: { version: 1, pull: [0, 0, 1], finish: 'smooth', ...(sides ? { sides } : {}) } }, bodiesOf(d)[0], { material: 'abs' });
  const rule = async (d: StudioDoc, o: { sides?: Record<string, '+' | '-'> } = {}) => (await printability(d, bodiesOf(d), evaluate, o)).rules.find(r => r.id === 'parting')!;
  const b = await rule(moulded(box()));
  assert.equal(b.status, 'pass'); assert.match(b.message, /^1 parting loop \(flat, 140 mm\)$/);
  const c = await rule(moulded(crossCylinder()));
  assert.equal(c.status, 'warn'); assert.deepEqual(c.entities, ['n1.side0']); assert.match(c.message, /n1\.side0 80 mm\): each must be split there .* a face split by a curve, not built/);
  assert.equal((await rule(moulded(crossCylinder(), { 'n1.side0': '+' }))).status, 'pass');
  // (All of it in the − half — the caps go there by default: no edge between halves, no loop — warned, said.)
  const all = await rule(moulded(crossCylinder()), { sides: { 'n1.side0': '-' } });
  assert.equal(all.status, 'warn'); assert.match(all.message, /^0 parting loops$/);
  const none = moulded(box()); delete none.mould!.pull;
  assert.equal((await rule(none)).status, 'unknown');
  // (Through the tool: sides as an argument; a bad one refused.)
  const s = { doc: moulded(crossCylinder()), bodies: bodiesOf(crossCylinder()) } as never as Parameters<typeof dispatchTool>[0];
  const out = JSON.parse((await dispatchTool(s, 'check_printability', { sides: { 'n1.side0': '+' } }, evaluate)).content);
  assert.equal(out.rules.find((r: { id: string }) => r.id === 'parting').status, 'pass'); assert.equal(out.mould.parting.loops.length, 2);
  assert.ok((await dispatchTool(s, 'check_printability', { sides: { 'n1.side0': 'up' } }, evaluate)).isError);
});

test('#5473 toolingPlan excludes side-core undercut loops from main parting plane check (no false MOULD_STEPPED on shelled housing with side hole)', async () => {
  // 60x40x20 box -> +3° draft -> open-bottom 2mm shell -> top Ø10 through-hole -> side Ø6 horizontal through-hole
  let doc = extrude({ kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20] }, 20, 3);
  doc = withNode(doc, { kind: 'shell', parent: { node: 1, side: 'solid' }, thickness: 2, open: ['n1.bottom'] });
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5, plane: { origin: [0, 0, 15], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  doc = withNode(doc, { kind: 'extrude', sketch: 3, height: 10 });
  doc = withNode(doc, { kind: 'difference', parent: { node: 2, side: 'solid' }, tool: { node: 4, side: 'solid' } });
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3, plane: { origin: [20, 0, 9], normal: [1, 0, 0], xAxis: [0, 1, 0] } });
  doc = withNode(doc, { kind: 'extrude', sketch: 6, height: 20 });
  doc = withNode(doc, { kind: 'difference', parent: { node: 5, side: 'solid' }, tool: { node: 7, side: 'solid' } });

  const bodies = bodiesOf(doc);
  const uc = undercuts(bodies, [0, 0, 1]);
  assert.ok(uc.regions.some(r => r.sideAction !== null), `expected side-core undercut region, got ${JSON.stringify(uc.regions)}`);

  const sp = splitStraddles(doc, bodies, [0, 0, 1]);
  assert.ok(sp.ok, !sp.ok ? sp.message : '');

  const tp = toolingPlan(sp.bodies, [0, 0, 1], sp.parting, uc.regions, undefined, sp.resolved);
  assert.ok(tp.ok, `toolingPlan must succeed instead of MOULD_STEPPED: ${!tp.ok ? `[${tp.code}] ${tp.message}` : ''}`);
  assert.ok(tp.plan.sideCores.length >= 1, 'plan must retain classified side-core');
  assert.ok(Math.abs(tp.plan.planeAt - 0) <= 1e-4, `expected flat main parting plane at z=0, got ${tp.plan.planeAt}`);

  // Also verify via full manufacturability report (`tooling` rule passes)
  const mouldedDoc: StudioDoc = withLook({ ...doc, process: 'injection', mould: { version: 1, pull: [0, 0, 1], finish: 'pm-t1' } }, bodies[0], { material: 'abs' });
  const rep = await printability(mouldedDoc, bodies, evaluate);
  const toolingRule = rep.rules.find(r => r.id === 'tooling')!;
  assert.equal(toolingRule.status, 'pass', `expected tooling rule pass, got ${JSON.stringify(toolingRule)}`);

  // Negative control 1: a cross cylinder (no side-core undercut, genuinely non-flat parting loop) still reports MOULD_STEPPED
  const cylDoc = crossCylinder();
  const cylBodies = bodiesOf(cylDoc);
  const cylParting = partingLine(cylDoc, cylBodies, [0, 0, 1], { 'n1.side0': '+' });
  const cylTp = toolingPlan(cylBodies, [0, 0, 1], cylParting, []);
  assert.equal(cylTp.ok, false, 'non-side-core stepped parting loop must still be refused');
  assert.equal(cylTp.code, 'MOULD_STEPPED');

  // Negative control 2 (Critic counterexample): a +3° drafted 60x40x10 box with a solid vertical cylinder boss (R=12, H=10)
  // has 0 holes and 0 undercuts; the boss loops are NOT through-hole shut-offs and MUST still be refused with MOULD_STEPPED.
  let bossDoc = extrude({ kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20] }, 10, 3);
  bossDoc = withNode(bossDoc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12, plane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  bossDoc = withNode(bossDoc, { kind: 'extrude', sketch: 2, height: 10 });
  bossDoc = withNode(bossDoc, { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } });
  const bossBodies = bodiesOf(bossDoc);
  const bossParting = partingLine(bossDoc, bossBodies, [0, 0, 1]);
  const bossUc = undercuts(bossBodies, [0, 0, 1]);
  const bossTp = toolingPlan(bossBodies, [0, 0, 1], bossParting, bossUc.regions);
  assert.equal(bossTp.ok, false, 'solid vertical boss must NOT be misclassified as a shut-off opening');
  assert.equal(bossTp.code, 'MOULD_STEPPED');
});
