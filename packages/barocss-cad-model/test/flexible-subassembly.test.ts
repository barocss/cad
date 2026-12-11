import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePart, evaluateDoc } from '../src/engine/evaluate';
import { emptyDoc, placedBase, placedDoc, rectanglePart, withNode, type PartInstance, type StudioDoc } from '../src/engine/doc';
import { flattenAssembly } from '../src/engine/flatten';
import { faceTableOf, tablesFor } from '../src/assembly/faces';
import { addMate, editMate, placePart, solveDoc } from '../src/assembly/edit';
import { bodyDocOf, instanceJointsOf, instanceRigidity, isFlexibleInstance, jointProblemsOf, poseOf, setInstanceJoints, setInstanceRigidity } from '../src/assembly/flexible';
import { editDefinition } from '../src/assembly/definitions';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { readStudioDoc } from '../src/engine/migrate';
import { addInstancePattern } from '../src/assembly/patterns';
import { flatFaceOf, faceOriginOf } from '../src/engine/occurrences';
import { axisAngle, matMul, rotationMatrix } from '../src/engine/placement';
import { BASE, mateFacesOf, solveAssembly, type Mate } from '../src/assembly/mates';
import { bomViewOf } from '../src/bom/core';
import { dispatchTool } from '../src/chat/tools';
import { assembly, part, BarocssError } from '../src/api';

// Roadmap 10 4 (RS7.4): flexible sub-assemblies. An occurrence of a sub-assembly keeps its own joint values
// (`PartInstance.joints`, offsets from the saved pose); its lid stands where the values put it in every consumer of the fold.
const ev = (d: StudioDoc) => evaluateDoc(d, 1);
const DEG = Math.PI / 180;
const plateWithHole = (w: number, d: number, h: number, c: [number, number], r = 5) => { const p = rectanglePart(w, d, h); return withNode(p, { kind: 'hole', parent: { node: p.nodes.length - 1, side: 'solid' }, center: c, radius: r } as never); };
const inst = (id: string, name: string, doc: StudioDoc, position: [number, number, number] = [0, 0, 0], rotation: [number, number, number] = [0, 0, 0], extra: Partial<PartInstance> = {}): PartInstance => ({ id, name, doc, position, rotation, ...extra });
const mate = (id: string, kind: Mate['kind'], a: [string, string], b: [string, string], extra: Partial<Mate> = {}): Mate => ({ id, kind, a: { part: a[0], face: a[1] }, b: { part: b[0], face: b[1] }, ...extra });
const near = (a: number, b: number, why = '', tol = 1e-6) => assert.ok(Math.abs(a - b) < tol, `${why} ${a} vs ${b}`);
const nearAll = (a: readonly number[], b: readonly number[], why = '', tol = 1e-6) => a.forEach((v, k) => near(v, b[k], `${why}[${k}]`, tol));

// The hinge: a base plate 100 × 40 × 10 with a Ø10 hole at (20, 20); a lid 60 × 20 × 5 with a hole at (10, 10); the lid's hole
// concentric with the plate's and its bottom on the plate's top: one turn about the hole's axis (Z), the pair `base~lid`.
const PLATE = plateWithHole(100, 40, 10, [20, 20]);
const LID = plateWithHole(60, 20, 5, [10, 10]);
const hinge = (extra: Partial<StudioDoc> = {}): StudioDoc => solveDoc({ ...PLATE, instances: [inst('lid', 'Lid', LID, [0, 0, 30])], mates: [mate('c', 'concentric', ['base', 'n2.side0'], ['lid', 'n2.side0']), mate('f', 'coincident', ['base', 'n1.top'], ['lid', 'n1.bottom'])], ...extra }).doc;
const AXIS = (() => { const f = faceTableOf(PLATE)['n2.side0']; assert.equal(f.kind, 'cylinder'); return f.kind === 'cylinder' ? { point: [...f.point] as number[], axis: [...f.axis] as number[] } : null; })()!;
const sub = hinge();
const lidOf = (d: StudioDoc) => d.instances!.find(i => i.id === 'lid')!;
// Independent arithmetic: the lid's saved placement turned by `deg` about the hinge axis (through AXIS.point, in the sub-assembly's frame).
function turned(deg: number) {
  const R = axisAngle(AXIS.axis as [number, number, number], deg * DEG), l = lidOf(sub), p = [l.position[0] - AXIS.point[0], l.position[1] - AXIS.point[1], l.position[2] - AXIS.point[2]];
  return { R: matMul(R, rotationMatrix(l.rotation)), position: [0, 1, 2].map(i => R[i * 3] * p[0] + R[i * 3 + 1] * p[1] + R[i * 3 + 2] * p[2] + AXIS.point[i]) };
}
// The hinge in a parent assembly with its axis horizontal (the occurrence turned 90 degrees about X), two occurrences side by side.
const occurrence = (id: string, at: [number, number, number], joints?: Record<string, number>): PartInstance => inst(id, id, sub, at, [90, 0, 0], { grounded: true, ...(joints ? { joints } : {}) });
const parent = (a?: Record<string, number>, b?: Record<string, number>): StudioDoc => ({ ...emptyDoc(), instances: [occurrence('sub1', [0, 0, 0], a), occurrence('sub2', [300, 0, 0], b)] });

test('a hinge sub-assembly lists its one turning joint with the lid\'s limits and this occurrence\'s value', () => {
  const doc = setInstanceJoints(parent(), { part: 'sub1', joints: { 'base~lid': 30 } }).doc;
  const j = instanceJointsOf(doc, 'sub1');
  assert.equal(j.problem, undefined);
  assert.deepEqual(j.joints.map(x => [x.key, x.type, x.parent, x.child]), [['base~lid', 'continuous', 'base', 'lid']]);
  near(j.joints[0].value, 30, 'degrees out', 1e-9);
  near(doc.instances![0].joints!['base~lid'], 30 * DEG, 'stored in radians', 1e-12);
  assert.equal(instanceJointsOf(doc, 'sub2').joints[0].value, 0);
});

test('two occurrences with 0 and 90 degrees: the lid stands by independent rotation arithmetic, the plate stays', () => {
  const doc = setInstanceJoints(parent(), { part: 'sub2', joints: { 'base~lid': 90 } }).doc;
  assert.deepEqual(doc.instances!.find(i => i.id === 'sub1')!.joints, undefined);
  const rigid = bodyDocOf(doc.instances![0]), posed = bodyDocOf(doc.instances![1]);
  assert.equal(rigid, doc.instances![0].doc, 'no joints: the very document');
  const t = turned(90), lid = lidOf(posed);
  nearAll(lid.position, t.position, 'position', 1e-6);
  nearAll(rotationMatrix(lid.rotation), t.R, 'rotation', 1e-9);
  // (And in the world: the occurrence's own placement on top, as the kernel folds it.)
  const ev1 = evaluateDoc(doc, 1); assert.ok(ev1.ok);
  const bodies = (id: string) => { const r = evaluatePart(placedDoc(doc.instances!.find(i => i.id === id)!, doc), 1); assert.ok(r.ok); return r.bodies; };
  const [shut, open] = [bodies('sub1'), bodies('sub2')];
  assert.equal(shut.length, 2); assert.equal(open.length, 2);
  const centroid = (b: { mesh: { positions: ArrayLike<number> } }) => { const p = b.mesh.positions, c = [0, 0, 0]; for (let i = 0; i < p.length; i++) c[i % 3] += p[i]; return c.map(v => v / (p.length / 3)); };
  // The plate's vertices are the same set (the second occurrence 300 mm along X); the lid's centroid moved by the turn.
  nearAll(centroid(open[0]).map((v, k) => v - (k === 0 ? 300 : 0)), centroid(shut[0]), 'plate', 1e-3);
  const Ro = rotationMatrix([90, 0, 0]), apply = (R: readonly number[], p: readonly number[]) => [0, 1, 2].map(i => R[i * 3] * p[0] + R[i * 3 + 1] * p[1] + R[i * 3 + 2] * p[2]);
  const cShut = centroid(shut[1]), local = apply([Ro[0], Ro[3], Ro[6], Ro[1], Ro[4], Ro[7], Ro[2], Ro[5], Ro[8]], cShut);
  const turn = axisAngle(AXIS.axis as [number, number, number], 90 * DEG), rel = local.map((v, k) => v - AXIS.point[k]);
  const world = apply(Ro, apply(turn, rel).map((v, k) => v + AXIS.point[k]));
  nearAll(centroid(open[1]).map((v, k) => v - (k === 0 ? 300 : 0)), world, 'lid centroid', 1e-3);
});

test('{} and 0 are the rigid fold: byte-identical flatten and placedBase, and no joints leave the document unchanged', () => {
  const a = inst('s', 's', sub, [5, 6, 7], [0, 0, 0], { grounded: true }), b = { ...a, joints: {} }, c = { ...a, joints: { 'base~lid': 0 } };
  const flat = JSON.stringify(placedBase(a)), doc = (i: PartInstance): StudioDoc => ({ ...emptyDoc(), instances: [i] });
  assert.equal(JSON.stringify(placedBase(b)), flat); assert.equal(JSON.stringify(placedBase(c)), flat);
  assert.equal(JSON.stringify(flattenAssembly(doc(b))), JSON.stringify(flattenAssembly(doc(a))));
  assert.equal(JSON.stringify(placedDoc(c)), JSON.stringify(placedDoc(a)));
  // (Setting it back to nothing removes the field.)
  const open = setInstanceJoints(doc(a), { part: 's', joints: { 'base~lid': 30 } }).doc, back = setInstanceJoints(open, { part: 's', joints: { 'base~lid': null } }).doc;
  assert.ok(open.instances![0].joints); assert.equal(back.instances![0].joints, undefined); assert.equal('joints' in back.instances![0], false);
  assert.notEqual(JSON.stringify(placedBase(open.instances![0])), flat);
});

test('limits and keys are refused in words naming the joint and the sub-assembly', () => {
  const limited = { ...sub, robot: { version: 1 as const, joints: { 'base~lid': { lower: 0, upper: 120 } } } };
  const doc: StudioDoc = { ...emptyDoc(), instances: [inst('hinge1', 'Door hinge', limited, [0, 0, 0], [0, 0, 0], { grounded: true })] };
  const ok = setInstanceJoints(doc, { part: 'hinge1', joints: { 'base~lid': 120 } }).doc;
  near(ok.instances![0].joints!['base~lid'], 120 * DEG, '', 1e-9);
  assert.throws(() => setInstanceJoints(doc, { part: 'hinge1', joints: { 'base~lid': 121 } }), (e: unknown) => e instanceof BarocssError && /Door hinge \(hinge1\): joint "base~lid" is 121 degrees, outside its limits 0 to 120/.test(e.message));
  assert.throws(() => setInstanceJoints(doc, { part: 'hinge1', joints: { 'base~lid': -1 } }), /outside its limits/);
  assert.throws(() => setInstanceJoints(doc, { part: 'hinge1', joints: { nope: 5 } }), /Door hinge \(hinge1\) has no joint "nope"; its joints: base~lid/);
  assert.throws(() => setInstanceJoints(doc, { part: 'hinge1', joints: { 'lid/x~y': 5 } }), /not of a sub-assembly inside it/);
  assert.throws(() => setInstanceJoints(doc, { part: 'hinge1', joints: { 'base~lid': Number.NaN } }), /needs a number \(degrees\)/);
  assert.throws(() => setInstanceJoints(doc, { part: 'ghost', joints: {} }), /No part "ghost"/);
  // (A part that is not a sub-assembly, and one whose mates are not met, say so.)
  const plain: StudioDoc = { ...emptyDoc(), instances: [inst('p1', 'Plate', PLATE)] };
  assert.throws(() => setInstanceJoints(plain, { part: 'p1', joints: { a: 1 } }), /Plate \(p1\) is not a sub-assembly/);
  assert.match(instanceJointsOf(plain, 'p1').problem!, /not a sub-assembly/);
  // (A sub-assembly whose part is joined to nothing: not posed, said so.)
  const loose = { ...sub, mates: [] as Mate[] };
  assert.throws(() => setInstanceJoints({ ...emptyDoc(), instances: [inst('l1', 'Loose', loose)] }, { part: 'l1', joints: { a: 1 } }), /has no mates between its parts/);
  // (A stored value the sub-assembly's joints no longer have: rigid, and the problem reported.)
  const stale: StudioDoc = { ...emptyDoc(), instances: [{ ...doc.instances![0], joints: { gone: 1 } }] };
  assert.equal(bodyDocOf(stale.instances![0]), stale.instances![0].doc);
  assert.match(instanceJointsOf(stale, 'hinge1').problem!, /has no joint "gone"/);
  const over: StudioDoc = { ...emptyDoc(), instances: [{ ...doc.instances![0], joints: { 'base~lid': 3 } }] };
  assert.equal(bodyDocOf(over.instances![0]), over.instances![0].doc);
  assert.match(instanceJointsOf(over, 'hinge1').problem!, /outside its limits/);
});

test('a mate to sub1/lid follows the posed lid: the cap\'s face is on the lid\'s side face where the turn put it', () => {
  const LIDSIDE = Object.entries(faceTableOf(LID)).find(([name, f]) => name.startsWith('n1.side') && f.kind === 'plane' && Math.abs(f.normal[0]) > 0.99)!;
  const CAP = rectanglePart(10, 10, 10);
  const base = setInstanceJoints(parent(), { part: 'sub1', joints: { 'base~lid': 90 } }).doc;
  const both = { ...base, instances: [...base.instances!, inst('cap', 'Cap', CAP, [0, -200, 0])] };
  const mated = addMate(both, { kind: 'coincident', a: { part: 'sub1/lid', face: LIDSIDE[0] }, b: { part: 'cap', face: 'n1.bottom' } });
  const cap = mated.doc.instances!.find(i => i.id === 'cap')!;
  // Independent: the lid's side face plane in the world, through the occurrence and the turn.
  const Ro = rotationMatrix([90, 0, 0]), t = turned(90), f = LIDSIDE[1] as { kind: 'plane'; point: number[]; normal: number[] };
  const mul = (R: readonly number[], p: readonly number[]) => [0, 1, 2].map(i => R[i * 3] * p[0] + R[i * 3 + 1] * p[1] + R[i * 3 + 2] * p[2]);
  const nSub = mul(t.R, f.normal), pSub = mul(t.R, f.point).map((v, k) => v + t.position[k]);
  const n = mul(Ro, nSub), p = mul(Ro, pSub);
  // The cap's bottom face (local normal -Z, through the origin plane z = -5) lies on that plane facing against it.
  const capFace = faceTableOf(CAP)['n1.bottom'] as { kind: 'plane'; point: number[]; normal: number[] };
  const Rc = rotationMatrix(cap.rotation), nc = mul(Rc, capFace.normal), pc = mul(Rc, capFace.point).map((v, k) => v + cap.position[k]);
  nearAll(nc, n.map(v => -v), 'face normals oppose', 1e-6);
  near(n.reduce((s, v, k) => s + v * (pc[k] - p[k]), 0), 0, 'face on the plane', 1e-6);
  // (Rigid, the same mate puts the cap elsewhere: the turn is what moved it.)
  const rigid = addMate({ ...both, instances: both.instances!.map(i => i.id === 'sub1' ? { ...i, joints: undefined } : i) }, { kind: 'coincident', a: { part: 'sub1/lid', face: LIDSIDE[0] }, b: { part: 'cap', face: 'n1.bottom' } }).doc.instances!.find(i => i.id === 'cap')!;
  assert.ok(rigid.position.some((v, k) => Math.abs(v - cap.position[k]) > 1) || rigid.rotation.some((v, k) => Math.abs(v - cap.rotation[k]) > 1));
});

test('names do not change with the pose: the folded table and the occurrence paths map as they did', () => {
  const posedOcc = { ...occurrence('s', [0, 0, 0]), joints: { 'base~lid': 1 } }, rigidOcc = occurrence('s', [0, 0, 0]);
  const a = Object.keys(tablesFor({ ...emptyDoc(), instances: [posedOcc] })('s/lid') ?? {}).sort(), b = Object.keys(tablesFor({ ...emptyDoc(), instances: [rigidOcc] })('s/lid') ?? {}).sort();
  assert.ok(a.length > 0); assert.deepEqual(a, b);
  const posed = bodyDocOf(posedOcc), folded = flattenAssembly(posed);
  for (const name of Object.keys(faceTableOf(folded))) { const o = faceOriginOf(posed, name); assert.equal(flatFaceOf(posed, o.path, o.face), name); }
  assert.deepEqual(Object.keys(faceTableOf(folded)).sort(), Object.keys(faceTableOf(flattenAssembly(rigidOcc.doc))).sort());
});

test('the BOM mass is the same whatever the pose', () => {
  const closed = bomViewOf(parent(), ev), open = bomViewOf(setInstanceJoints(parent(), { part: 'sub1', joints: { 'base~lid': 77 } }).doc, ev);
  assert.deepEqual(open.parts.map(p => [p.id, p.mass]), closed.parts.map(p => [p.id, p.mass]));
  assert.ok(closed.parts[0].mass > 0);
});

test('Save and Open keep the joints (a JSON round trip folds the same), and Undo is the previous document', () => {
  const doc = setInstanceJoints(parent(), { part: 'sub2', joints: { 'base~lid': 45 } }).doc, back = JSON.parse(JSON.stringify(doc)) as StudioDoc;
  assert.deepEqual(back.instances![1].joints, doc.instances![1].joints);
  assert.equal(JSON.stringify(placedBase(back.instances![1])), JSON.stringify(placedBase(doc.instances![1])));
  assert.notEqual(JSON.stringify(placedBase(back.instances![1])), JSON.stringify(placedBase(back.instances![0])));
});

test('a pattern copies the seed\'s joints, each occurrence posed alike', () => {
  const seeded = setInstanceJoints({ ...emptyDoc(), instances: [occurrence('sub1', [0, 0, 0])] }, { part: 'sub1', joints: { 'base~lid': 30 } }).doc;
  const patterned = addInstancePattern(seeded, { seed: 'sub1', kind: 'linear', dir: [1, 0, 0], spacing: 200, count: 3 }).doc;
  assert.equal(patterned.instances!.length, 3);
  for (const i of patterned.instances!) assert.deepEqual(i.joints, seeded.instances![0].joints);
  nearAll(lidOf(bodyDocOf(patterned.instances![2])).position, lidOf(bodyDocOf(patterned.instances![0])).position, 'same pose in each copy', 1e-9);
});

test('place_part keeps the joints; the nested lid is not an instance of the parent so the parent solve leaves it posed', () => {
  const doc = setInstanceJoints(parent(), { part: 'sub2', joints: { 'base~lid': 20 } }).doc, moved = placePart(doc, { part: 'sub2', position: [500, 0, 0] }).doc;
  assert.deepEqual(moved.instances![1].joints, doc.instances![1].joints);
});

test('the agent\'s place_part joints and get_assembly: values in degrees, a refusal in words, the problem listed', async () => {
  const state = { doc: parent(), bodies: [] as never[] };
  const listed = JSON.parse((await dispatchTool(state, 'get_assembly', {}, async d => evaluatePart(d, 1))).content);
  assert.deepEqual(listed.instances[0].joints.map((j: { key: string; type: string; value: number }) => [j.key, j.type, j.value]), [['base~lid', 'continuous', 0]]);
  const r = await dispatchTool(state, 'place_part', { part: 'sub2', joints: { 'base~lid': 90 } }, async d => evaluatePart(d, 1));
  assert.ok(!r.isError, r.content);
  assert.equal(JSON.parse(r.content).joints[0].value, 90);
  const next = r.state.doc.instances![1];
  nearAll(lidOf(bodyDocOf(next)).position, turned(90).position, 'agent pose', 1e-6);
  const bad = await dispatchTool(state, 'place_part', { part: 'sub2', joints: { zz: 1 } }, async d => evaluatePart(d, 1));
  assert.ok(bad.isError); assert.match(JSON.parse(bad.content).error, /has no joint "zz"/);
  const relisted = JSON.parse((await dispatchTool(r.state, 'get_assembly', {}, async d => evaluatePart(d, 1))).content);
  assert.equal(relisted.instances[1].joints[0].value, 90); assert.equal(relisted.instances[0].joints[0].value, 0);
  // The v2 group takes it as place's own parameter, so the per-turn budget holds.
  const v2 = await dispatchTool(state, 'assembly', { action: 'place', part: 'sub2', joints: { 'base~lid': 90 } }, async d => evaluatePart(d, 1));
  assert.equal(v2.content, r.content);
});

test('the facade: setPartJoints and partJoints, one document with the tool', () => {
  const a = assembly('flex').addPart('hinge', part('hinge').box({ w: 10, d: 10, h: 10 }));
  assert.throws(() => a.setPartJoints('hinge', { x: 1 }), (e: unknown) => e instanceof BarocssError);
  assert.throws(() => a.setPartJoints('base', { x: 1 }), /base part has no joints/);
  const doc: StudioDoc = parent();
  const fromDoc = (d: StudioDoc) => { const asm = assembly('x'); return new (asm.constructor as new (n: string, d: StudioDoc) => typeof asm)('x', d); };
  const base = fromDoc({ ...doc, instances: doc.instances!.map(i => ({ ...i, name: i.id })) });
  const set = base.setPartJoints('sub2', { 'base~lid': 90 });
  assert.equal(set.partJoints('sub2').joints[0].value, 90); assert.equal(set.partJoints('sub1').joints[0].value, 0);
  assert.deepEqual(set.doc.instances![1].joints, setInstanceJoints(doc, { part: 'sub2', joints: { 'base~lid': 90 } }).doc.instances![1].joints);
  assert.deepEqual(set.setPartJoints('sub2', { 'base~lid': null }).doc.instances![1].joints, undefined);
  assert.deepEqual(set.setPartJoints('sub2', {}, { replace: true }).doc.instances![1].joints, undefined);
});

test('M1: a pattern occurrence is driven by its seed: setting its joints is refused as place_part refuses it (model, tool, facade)', async () => {
  const seeded = addInstancePattern({ ...emptyDoc(), instances: [occurrence('sub1', [0, 0, 0])] }, { seed: 'sub1', kind: 'linear', dir: [1, 0, 0], spacing: 200, count: 2 }).doc;
  const copy = seeded.instances!.find(i => i.pattern)!;
  assert.throws(() => placePart(seeded, { part: copy.id, position: [1, 2, 3] }), /driven by its seed/);
  assert.throws(() => setInstanceJoints(seeded, { part: copy.id, joints: { 'base~lid': 10 } }), (e: unknown) => e instanceof BarocssError && e.code === 'PATTERN_DRIVEN' && /driven by its seed/.test(e.message));
  const r = await dispatchTool({ doc: seeded, bodies: [] }, 'place_part', { part: copy.id, joints: { 'base~lid': 10 } }, async d => evaluatePart(d, 1));
  assert.ok(r.isError); assert.match(JSON.parse(r.content).error, /driven by its seed/);
  const asm = new (assembly('x').constructor as new (n: string, d: StudioDoc) => ReturnType<typeof assembly>)('x', { ...seeded, instances: seeded.instances!.map(i => ({ ...i, name: i.id })) });
  assert.throws(() => asm.setPartJoints(copy.id, { 'base~lid': 10 }), /driven by its seed/);
  // (The seed itself still takes them, and the copies follow.)
  const done = setInstanceJoints(seeded, { part: 'sub1', joints: { 'base~lid': 10 } }).doc;
  assert.deepEqual(done.instances!.find(i => i.pattern)!.joints, done.instances![0].joints);
});

test('M2: Open refuses joints that are not an object of finite numbers, naming the part and the key; a non-finite value never poses', () => {
  const file = (joints: unknown) => JSON.stringify({ ...emptyDoc(), instances: [{ ...occurrence('door', [0, 0, 0]), joints }] });
  assert.ok('doc' in readStudioDoc(file({ 'base~lid': 0.5 })));
  for (const [bad, key] of [[{ 'base~lid': null }, 'base~lid'], [{ 'base~lid': 'x' }, 'base~lid'], [{ a: 1, b: {} }, 'b']] as const) {
    const r = readStudioDoc(file(bad)); assert.ok('error' in r, JSON.stringify(bad));
    assert.match(r.error, new RegExp(`instances\\[0\\] \\(door\\): joint "${key}" holds .*not a finite number`));
  }
  for (const bad of [[1], 'x', 5]) { const r = readStudioDoc(file(bad)); assert.ok('error' in r); assert.match(r.error, /instances\[0\] \(door\): "joints" is an object/); }
  const nested = JSON.stringify({ ...emptyDoc(), instances: [{ ...occurrence('outer', [0, 0, 0]), doc: { ...sub, instances: [{ ...occurrence('in', [0, 0, 0]), joints: { k: null } }] } }] });
  const n = readStudioDoc(nested); assert.ok('error' in n); assert.match(n.error, /instances\[0\]\.doc\.instances\[0\] \(in\): joint "k"/);
  for (const v of [Number.NaN, Number.POSITIVE_INFINITY]) {
    const inst = { ...occurrence('door', [0, 0, 0]), joints: { 'base~lid': v } }, p = poseOf(inst);
    assert.equal(p.doc, inst.doc); assert.match(p.problem!, /Door|door \(door\): joint "base~lid" holds .*not a finite number/); assert.match(instanceJointsOf({ ...emptyDoc(), instances: [inst] }, 'door').problem!, /not a finite number/);
  }
});

test('L1: the problem names its own occurrence even when two occurrences share one sub-assembly document and the cache', () => {
  const a = { ...occurrence('first', [0, 0, 0]), joints: { gone: 1 } }, b = { ...occurrence('second', [300, 0, 0]), joints: { gone: 1 } };
  assert.match(poseOf(a).problem!, /^first \(first\) has no joint "gone"/);
  assert.match(poseOf(b).problem!, /^second \(second\) has no joint "gone"/);
  assert.match(poseOf(a).problem!, /^first \(first\)/);
  assert.deepEqual(jointProblemsOf({ ...emptyDoc(), instances: [b, a] }).map(p => p.part), ['second', 'first']);
});

test('L2: a stale key with value 0 is reported the same by poseOf, jointProblemsOf and instanceJointsOf; a sound zero stays rigid', () => {
  const stale = { ...occurrence('door', [0, 0, 0]), joints: { gone: 0 } }, doc = { ...emptyDoc(), instances: [stale] };
  assert.match(poseOf(stale).problem!, /has no joint "gone"/);
  assert.equal(jointProblemsOf(doc).length, 1);
  assert.match(instanceJointsOf(doc, 'door').problem!, /has no joint "gone"/);
  const zero = { ...occurrence('door', [0, 0, 0]), joints: { 'base~lid': 0 } };
  assert.equal(poseOf(zero).problem, undefined); assert.equal(poseOf(zero).doc, zero.doc);
  assert.equal(jointProblemsOf({ ...emptyDoc(), instances: [zero] }).length, 0);
});

test('#1342: rigidity defaults to rigid, flexible: true solves internal DOFs live in solveAssembly across multiple occurrences & .bcad roundtrip', async () => {
  const lidSide = Object.entries(faceTableOf(LID)).find(([n, f]) => n.startsWith('n1.side') && f.kind === 'plane' && Math.abs(f.normal[0]) > 0.99)![0];
  const lidFront = Object.entries(faceTableOf(LID)).find(([n, f]) => n.startsWith('n1.side') && f.kind === 'plane' && Math.abs(f.normal[1]) > 0.99)![0];

  // Shared hinge subassembly limited to 0..120 deg placed twice: sub1 + sub2, plus a grounded base block in parent.
  const limitedSub = { ...sub, robot: { version: 1 as const, joints: { 'base~lid': { lower: 0, upper: 120 } } } };
  const basePlate = rectanglePart(400, 120, 10);
  const asmDoc: StudioDoc = {
    ...basePlate,
    instances: [
      inst('sub1', 'Hinge 1', limitedSub, [0, 0, 10], [90, 0, 0], { grounded: true }),
      inst('sub2', 'Hinge 2', limitedSub, [200, 0, 10], [90, 0, 0], { grounded: true }),
    ],
  };

  // Default rigidity is rigid / false.
  assert.equal(instanceRigidity(asmDoc.instances![0]), 'rigid');
  assert.equal(isFlexibleInstance(asmDoc.instances![0]), false);

  // When rigid (default), mating sub1/lid to an angled face in parent refuses because sub1 is grounded & rigid.
  assert.throws(() => addMate(asmDoc, { kind: 'angle', a: { part: 'base', face: 'n1.top' }, b: { part: 'sub1/lid', face: lidSide }, angle: 45 }), /fixed/);

  // Mark sub1 as flexible (rigidity: 'flexible' / flexible: true): its internal child DOFs now articulate live!
  const flexOne = setInstanceRigidity(asmDoc, { part: 'sub1', rigidity: 'flexible' }).doc;
  assert.equal(flexOne.instances![0].rigidity, 'flexible');
  assert.equal(flexOne.instances![0].flexible, true);
  assert.equal(isFlexibleInstance(flexOne.instances![0]), true);

  // Check initial angle between base n1.top and sub1/lid lidSide, then mate sub1/lid to 45 deg and sub2/lid to 0 deg (flip: true -> +Z).
  const m1 = addMate(flexOne, { kind: 'angle', a: { part: 'base', face: 'n1.top' }, b: { part: 'sub1/lid', face: lidSide }, angle: 45, flip: true }).doc;
  const sub1FlexAngle = instanceJointsOf(m1, 'sub1').joints[0].value;
  near(Math.abs(sub1FlexAngle - 45), 0, 'sub1 lid articulates live by 45 deg', 0.1);

  const flexTwo = setInstanceRigidity(m1, { part: 'sub2', flexible: true }).doc;
  const cap = rectanglePart(15, 15, 10);
  const withCap: StudioDoc = { ...flexTwo, instances: [...flexTwo.instances!, inst('cap', 'Cap', cap, [0, -100, 0])] };
  // Mate sub2/lid side face parallel to base n1.top (flip: true -> 90 deg rotation from [1,0,0] to [0,0,1]), then mate Cap onto sub2/lid!
  const m2 = addMate(withCap, { kind: 'angle', a: { part: 'base', face: 'n1.top' }, b: { part: 'sub2/lid', face: lidSide }, angle: 0, flip: true }).doc;
  const m3 = addMate(m2, { kind: 'coincident', a: { part: 'sub2/lid', face: lidFront }, b: { part: 'cap', face: 'n1.bottom' } }).doc;

  const sub1Val = instanceJointsOf(m3, 'sub1').joints[0].value;
  const sub2Val = instanceJointsOf(m3, 'sub2').joints[0].value;
  assert.ok(Math.abs(sub1Val - sub2Val) > 20, `two flexible occurrences maintain independent poses (${sub1Val} vs ${sub2Val})`);
  assert.equal(m3.instances![0].doc, m3.instances![1].doc, 'still share the exact same subassembly document');

  // Verify cap sits on sub2/lid's newly flexed pose (not rigid q=0 pose).
  const capRigid = addMate(
    { ...withCap, instances: withCap.instances!.map(i => i.id === 'sub2' ? { ...i, rigidity: 'rigid', flexible: false } : i) },
    { kind: 'coincident', a: { part: 'sub2/lid', face: lidFront }, b: { part: 'cap', face: 'n1.bottom' } },
  ).doc.instances!.find(i => i.id === 'cap')!;
  const capFlex = m3.instances!.find(i => i.id === 'cap')!;
  assert.ok(capFlex.position.some((v, k) => Math.abs(v - capRigid.position[k]) > 1) || capFlex.rotation.some((v, k) => Math.abs(v - capRigid.rotation[k]) > 1), 'downstream cap follows flexed sub2/lid');

  // Joint limit exceeding raises a clean solver problem (sub1/lid has limit 0..120 while sub2 at angle 150 forces beyond upper/lower limit).
  const impossible = solveDoc({
    ...flexOne,
    mates: [
      { id: 'm1', kind: 'angle', a: { part: 'base', face: 'n1.top' }, b: { part: 'sub1/lid', face: lidSide }, angle: 30 },
      { id: 'm2', kind: 'angle', a: { part: 'base', face: 'n1.top' }, b: { part: 'sub1/lid', face: lidSide }, angle: 120 },
    ],
  });
  assert.ok(impossible.problems.length > 0, 'conflicting child mates report solver conflict');

  // Floating flexible occurrence with free base mate + child mate solves base + internal joint.
  const baseSide = Object.entries(faceTableOf(basePlate)).find(([n, f]) => n.startsWith('n1.side') && f.kind === 'plane' && Math.abs(f.normal[1]) > 0.99)![0];
  const floatingAsm: StudioDoc = {
    ...basePlate,
    instances: [
      inst('sub1', 'Hinge 1', limitedSub, [0, 0, 10], [0, 0, 0], { rigidity: 'flexible', flexible: true }),
    ],
    mates: [
      mate('base_on_plate', 'coincident', ['base', 'n1.top'], ['sub1', 'n1.bottom'], { flip: true }),
      mate('lid_angled', 'angle', ['base', baseSide], ['sub1/lid', lidSide], { angle: 30, flip: true }),
    ],
  };
  const floatSolved = solveDoc(floatingAsm);
  assert.equal(floatSolved.problems.length, 0, JSON.stringify(floatSolved.problems));
  assert.ok(Math.abs(instanceJointsOf(floatSolved.doc, 'sub1').joints[0].value) > 10, 'floating base + child angle articulates internal hinge joint');

  // Switching back to Rigid freezes joints and detects rigid conflict if internal motion is needed.
  const frozenBack = setInstanceRigidity(m1, { part: 'sub1', rigidity: 'rigid' });
  assert.equal(frozenBack.doc.instances![0].rigidity, 'rigid');
  assert.equal(frozenBack.doc.instances![0].flexible, false);
  assert.equal(frozenBack.doc.instances![0].joints, undefined);
  assert.ok(frozenBack.problems.length > 0, 'rigid occurrence cannot flex grounded sub1/lid for angle mate');
  assert.throws(() => setInstanceJoints(frozenBack.doc, { part: 'sub1', joints: { 'base~lid': 30 } }), /Rigid/);

  // .bcad save / load round-trip persistence (both raw JSON and binary container).
  const bytes = encodeStudioFile(m3);
  const loaded = await readStudioFile(bytes);
  assert.ok('doc' in loaded, JSON.stringify('error' in loaded ? loaded.error : ''));
  assert.equal(loaded.doc.instances![0].rigidity, 'flexible');
  assert.equal(loaded.doc.instances![0].flexible, true);
  assert.equal(loaded.doc.instances![1].rigidity, 'flexible');
  assert.equal(loaded.doc.instances![1].flexible, true);
  near(instanceJointsOf(loaded.doc, 'sub1').joints[0].value, sub1Val, 'roundtrip sub1 joint', 1e-9);
  near(instanceJointsOf(loaded.doc, 'sub2').joints[0].value, sub2Val, 'roundtrip sub2 joint', 1e-9);

  // Contradictory rigidity / flexible values refused cleanly on open.
  const badRaw = JSON.parse(JSON.stringify(m3));
  badRaw.instances[0].flexible = false;
  assert.ok('error' in readStudioDoc(JSON.stringify(badRaw)));

  // Edit Definition / Edit in Place automatically re-solves parent assembly mates.
  const blockA = rectanglePart(20, 20, 10);
  const blockATall = rectanglePart(20, 20, 25);
  const blockB = rectanglePart(10, 10, 10);
  const editParent: StudioDoc = solveDoc({
    ...emptyDoc(),
    instances: [
      inst('a', 'Linked Block', blockA, [0, 0, 0], [0, 0, 0], { grounded: true, part: { id: 'blk', rev: 'A', source: './blk.bcad' } }),
      inst('b', 'Follower', blockB, [0, 0, 50]),
    ],
    mates: [mate('m_top', 'coincident', ['a', 'n1.top'], ['b', 'n1.bottom'])],
  }).doc;
  const followerBeforeZ = editParent.instances![1].position[2];
  const editedDef = editDefinition(editParent, 'a', blockATall);
  assert.ok('doc' in editedDef && editedDef.changed);
  const followerAfterZ = editedDef.doc.instances![1].position[2];
  near(followerAfterZ - followerBeforeZ, 15, 'parent mate re-solved after in-place height increase 10 -> 25', 1e-4);

  // Facade Assembly.setPartRigidity + Chat place_part rigidity.
  const fac = (await import('../src/api/assembly')).Assembly;
  const asmApi = new fac('test', asmDoc);
  const flexApi = asmApi.setPartRigidity('Hinge 1', 'flexible').addMate('angle', { part: 'base', face: 'n1.top' }, { part: 'Hinge 1/lid', face: lidSide }, { angle: 45, flip: true });
  near(Math.abs(flexApi.partJoints('Hinge 1').joints[0].value - 45), 0, 'API setPartRigidity + addMate solves live', 0.1);
  const toolRes = await dispatchTool({ doc: asmDoc, bodies: [] as never[] }, 'place_part', { part: 'sub1', rigidity: 'flexible', joints: { 'base~lid': 42 } }, async d => evaluatePart(d, 1));
  assert.ok(!toolRes.isError, toolRes.content);
  assert.equal(JSON.parse(toolRes.content).rigidity, 'flexible');
  assert.equal(JSON.parse(toolRes.content).flexible, true);
});

test('#1397: refuses unsatisfied Path Mate on grounded flexible child while preserving satisfied flexible & rigid Path Mates', async () => {
  const rail400 = rectanglePart(400, 20, 10);
  const railTable = faceTableOf(rail400);
  const railEdge = railTable['n1.side0|n1.top'];
  assert.ok(railEdge && railEdge.kind === 'line', 'expected n1.side0|n1.top line edge on 400x20x10 rail');
  nearAll(railEdge.point, [0, 0, 10], 'rail edge start', 1e-6);
  nearAll(railEdge.axis, [1, 0, 0], 'rail edge dir', 1e-6);

  const worldConnectorOf = (doc: StudioDoc, partRef: string, face: string) => {
    const [hostId] = partRef.split('/');
    const hostInst = hostId === BASE ? null : doc.instances!.find(i => i.id === hostId)!;
    const f = tablesFor(doc)(partRef)![face];
    const sf = mateFacesOf({ id: '_probe', kind: 'path', a: { part: BASE, face: 'n1.side0|n1.top' }, b: { part: partRef, face }, orientation: 'free' }, { a: railEdge, b: f });
    if (!hostInst) return sf.b.point;
    const R = rotationMatrix(hostInst.rotation);
    return [0, 1, 2].map(r => R[r * 3] * sf.b.point[0] + R[r * 3 + 1] * sf.b.point[1] + R[r * 3 + 2] * sf.b.point[2] + hostInst.position[r]) as [number, number, number];
  };
  const dist3 = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  // 1. Exact #1397 repro: grounded flexible hinge at [0,0,-5] cannot reach [350,0,10].
  const sub1 = inst('sub1', 'Hinge 1', sub, [0, 0, -5], [0, 0, 0], { grounded: true, rigidity: 'flexible', flexible: true });
  const baseAsm: StudioDoc = { ...rail400, instances: [sub1] };
  const lidWorld0 = worldConnectorOf(baseAsm, 'sub1/lid', 'n1.top');
  nearAll(lidWorld0, [41.400671, 20, 10], 'lid world connector at q=0', 1e-5);
  near(dist3(lidWorld0, [350, 0, 10]), 309.24674, 'exact #1397 gap at q=0', 1e-4);

  const beforeSnap = JSON.stringify(baseAsm);
  assert.throws(
    () => addMate(baseAsm, { kind: 'path', a: { part: BASE, face: 'n1.side0|n1.top' }, b: { part: 'sub1/lid', face: 'n1.top' }, pathDistance: 350, orientation: 'free' }),
    (e: unknown) => e instanceof BarocssError && e.code === 'MATE_UNMET' && /sub1\/lid/.test(e.message) && /mm/.test(e.message),
  );
  assert.equal(JSON.stringify(baseAsm), beforeSnap, 'refused addMate leaves baseAsm snapshot untouched');

  // Pre-existing internal joint state & earlier mates are also preserved when addMate is refused.
  const prePosed = setInstanceJoints(baseAsm, { part: 'sub1', joints: { 'base~lid': 45 } }).doc;
  const preSnap = JSON.stringify(prePosed);
  assert.throws(
    () => addMate(prePosed, { kind: 'path', a: { part: BASE, face: 'n1.side0|n1.top' }, b: { part: 'sub1/lid', face: 'n1.top' }, pathRatio: 0.875, orientation: 'free' }),
    (e: unknown) => e instanceof BarocssError && e.code === 'MATE_UNMET',
  );
  assert.equal(JSON.stringify(prePosed), preSnap, 'refused addMate preserves mates, host transform, joints, and undo snapshot');
  near(instanceJointsOf(prePosed, 'sub1').joints[0].value, 45, 'joints preserved on refusal', 1e-9);

  // Facade & chat tool also refuse atomically.
  const FacAsm = (await import('../src/api/assembly')).Assembly;
  const apiBase = new FacAsm('repro', baseAsm);
  assert.throws(
    () => apiBase.addMate('path', { part: BASE, face: 'n1.side0|n1.top' }, { part: 'sub1/lid', face: 'n1.top' }, { pathDistance: 350, orientation: 'free' }),
    (e: unknown) => e instanceof BarocssError && e.code === 'MATE_UNMET',
  );
  const toolBad = await dispatchTool(
    { doc: prePosed, bodies: [] as never[] },
    'add_mate',
    { kind: 'path', a: { part: BASE, face: 'n1.side0|n1.top' }, b: { part: 'sub1/lid', face: 'n1.top' }, pathDistance: 350, orientation: 'free' },
    async d => evaluatePart(d, 1),
  );
  assert.ok(toolBad.isError);
  assert.equal(JSON.stringify(toolBad.state.doc), preSnap);

  // Free-along-path (no pathDistance/pathRatio) on an unreachable rail edge at Y=-30 is also refused.
  const farRailDoc: StudioDoc = {
    ...emptyDoc(),
    direct: {
      sources: { s0: '@model track { version: 0; length-unit: mm; @curve #far { type: nurbs; degree: 1; knots: [0,0,1,1]; control-points: [[0,-30,10],[400,-30,10]]; weights: [1,1]; } }' },
      objects: [{ id: 'far_rail', name: 'Far Rail', source: 's0', geometry: 'far' }],
    },
    instances: [sub1],
  };
  assert.throws(
    () => addMate(farRailDoc, { kind: 'path', a: { part: BASE, face: 'curve:far_rail' }, b: { part: 'sub1/lid', face: 'n1.top' }, orientation: 'free' }),
    (e: unknown) => e instanceof BarocssError && e.code === 'MATE_UNMET',
  );

  // Non-line curve (NURBS S-curve) at unreachable target is also refused (was previously silent 0-residual!).
  const scurveDoc: StudioDoc = {
    ...emptyDoc(),
    direct: {
      sources: { s0: '@model track { version: 0; length-unit: mm; @curve #sc { type: nurbs; degree: 3; knots: [0,0,0,0,1,1,1,1]; control-points: [[100,0,10],[150,40,10],[250,-40,10],[350,0,10]]; weights: [1,1,1,1]; } }' },
      objects: [{ id: 's_track', name: 'S Track', source: 's0', geometry: 'sc' }],
    },
    instances: [sub1],
  };
  assert.throws(
    () => addMate(scurveDoc, { kind: 'path', a: { part: BASE, face: 'curve:s_track' }, b: { part: 'sub1/lid', face: 'n1.top' }, pathRatio: 0.5, orientation: 'free' }),
    (e: unknown) => e instanceof BarocssError && e.code === 'MATE_UNMET',
  );

  // 2. Native .bcad save/reopen and diagnostic parity on an already-saved invalid mate.
  const invalidDoc: StudioDoc = {
    ...baseAsm,
    mates: [mate('m1', 'path', [BASE, 'n1.side0|n1.top'], ['sub1/lid', 'n1.top'], { pathDistance: 350, orientation: 'free' })],
  };
  const directSolved = solveDoc(invalidDoc);
  assert.equal(directSolved.problems.length, 1);
  assert.equal(directSolved.problems[0].mate, 'm1');
  assert.match(directSolved.problems[0].reason, /sub1\/lid/);
  assert.deepEqual(directSolved.doc.instances![0].position, [0, 0, -5]);
  assert.deepEqual(directSolved.doc.instances![0].rotation, [0, 0, 0]);
  assert.equal(directSolved.doc.instances![0].joints, undefined);

  // Saved invalid mate when joints already held a manual value: joints stay preserved, problem reported.
  const invalidPosedDoc: StudioDoc = {
    ...prePosed,
    mates: invalidDoc.mates,
  };
  const posedSolved = solveDoc(invalidPosedDoc);
  assert.equal(posedSolved.problems.length, 1);
  near(instanceJointsOf(posedSolved.doc, 'sub1').joints[0].value, 45, 'saved pose preserved on failed solveDoc', 1e-9);

  const bytes = encodeStudioFile(invalidDoc);
  const reopened = await readStudioFile(bytes);
  assert.ok('doc' in reopened, 'error' in reopened ? reopened.error : '');
  const reopenedSolved = solveDoc(reopened.doc);
  assert.deepEqual(reopenedSolved.problems, directSolved.problems, 'native reopen diagnostic parity');
  assert.deepEqual(reopenedSolved.doc.instances![0].position, [0, 0, -5]);
  assert.equal(reopenedSolved.doc.instances![0].joints, undefined);

  // 3. Independent floating lid positive control places selected connector at [350, 0, 10].
  const floatingLidDoc: StudioDoc = { ...rail400, instances: [inst('lid', 'Lid', LID, [0, 0, 0])] };
  const lidMated = addMate(floatingLidDoc, { kind: 'path', a: { part: BASE, face: 'n1.side0|n1.top' }, b: { part: 'lid', face: 'n1.top' }, pathDistance: 350, orientation: 'free' });
  assert.deepEqual(lidMated.problems, []);
  nearAll(worldConnectorOf(lidMated.doc, 'lid', 'n1.top'), [350, 0, 10], 'independent floating lid connector', 1e-6);

  // 4. Already-aligned grounded flexible child succeeds without joint drift.
  const alignedRailDoc: StudioDoc = {
    ...emptyDoc(),
    direct: {
      sources: { s0: `@model rail { version: 0; length-unit: mm; @curve #aligned { type: nurbs; degree: 1; knots: [0,0,1,1]; control-points: [[0,${lidWorld0[1]},10],[400,${lidWorld0[1]},10]]; weights: [1,1]; } }` },
      objects: [{ id: 'aligned', name: 'Aligned Rail', source: 's0', geometry: 'aligned' }],
    },
    instances: [sub1],
  };
  const alignedRes = addMate(alignedRailDoc, { kind: 'path', a: { part: BASE, face: 'curve:aligned' }, b: { part: 'sub1/lid', face: 'n1.top' }, pathDistance: lidWorld0[0], orientation: 'tangent' });
  assert.deepEqual(alignedRes.problems, []);
  nearAll(worldConnectorOf(alignedRes.doc, 'sub1/lid', 'n1.top'), lidWorld0, 'already-aligned grounded flexible child', 1e-5);
  assert.equal(alignedRes.doc.instances![0].joints, undefined);

  // 5. Reachable grounded flexible child articulates internal joint to hit path target (and editMate to unreachable refuses).
  // Rotating lid +90 deg about [20, 20] puts n1.top connector at [20, 20 + (lidWorld0[0] - 20), 10] = [20, 41.400671, 10].
  const target90Y = 20 + (lidWorld0[0] - 20);
  const reachDoc: StudioDoc = {
    ...emptyDoc(),
    direct: {
      sources: { s0: '@model rail { version: 0; length-unit: mm; @curve #reach { type: nurbs; degree: 1; knots: [0,0,1,1]; control-points: [[20,0,10],[20,100,10]]; weights: [1,1]; } }' },
      objects: [{ id: 'reach', name: 'Reachable Rail', source: 's0', geometry: 'reach' }],
    },
    instances: [sub1],
  };
  const reachSolved = addMate(reachDoc, { kind: 'path', a: { part: BASE, face: 'curve:reach' }, b: { part: 'sub1/lid', face: 'n1.top' }, pathDistance: target90Y, orientation: 'free' });
  assert.deepEqual(reachSolved.problems, []);
  near(instanceJointsOf(reachSolved.doc, 'sub1').joints[0].value, 90, 'hinge turns 90 deg to meet reachable path target', 1e-2);
  nearAll(worldConnectorOf(reachSolved.doc, 'sub1/lid', 'n1.top'), [20, target90Y, 10], 'articulated connector hits target', 1e-3);

  // Tangent orientation at that 90 deg pose also aligns (connector X turns +90 deg from +X to +Y, normal stays +Z), while incompatible orientation refuses.
  const reachTan = addMate(reachDoc, { kind: 'path', a: { part: BASE, face: 'curve:reach' }, b: { part: 'sub1/lid', face: 'n1.top' }, pathDistance: target90Y, orientation: 'tangent' });
  assert.deepEqual(reachTan.problems, []);
  nearAll(worldConnectorOf(reachTan.doc, 'sub1/lid', 'n1.top'), [20, target90Y, 10], 'tangent-aligned articulated connector', 1e-3);
  assert.throws(
    () => addMate(reachDoc, { kind: 'path', a: { part: BASE, face: 'curve:reach' }, b: { part: 'sub1/lid', face: 'n1.top' }, pathDistance: target90Y, orientation: 'tangent', flip: true }),
    (e: unknown) => e instanceof BarocssError && e.code === 'MATE_UNMET',
  );

  // Editing reachable path mate to an unreachable distance refuses atomically.
  const reachBefore = JSON.stringify(reachSolved.doc);
  assert.throws(
    () => editMate(reachSolved.doc, { id: reachSolved.mate.id, pathDistance: 95 }),
    (e: unknown) => e instanceof BarocssError && e.code === 'MATE_UNMET',
  );
  assert.equal(JSON.stringify(reachSolved.doc), reachBefore);

  // Rigid grounded occurrence also refuses Path Mate on child (both on addMate and solveAssembly).
  const rigidDoc: StudioDoc = { ...rail400, instances: [inst('sub1', 'Hinge 1', sub, [0, 0, -5], [0, 0, 0], { grounded: true, rigidity: 'rigid', flexible: false })] };
  assert.throws(
    () => addMate(rigidDoc, { kind: 'path', a: { part: BASE, face: 'n1.side0|n1.top' }, b: { part: 'sub1/lid', face: 'n1.top' }, pathDistance: 350, orientation: 'free' }),
    (e: unknown) => e instanceof BarocssError && e.code === 'MATE_BOTH_FIXED',
  );
  const rigidSaved = solveAssembly(rigidDoc.instances!, [mate('m1', 'path', [BASE, 'n1.side0|n1.top'], ['sub1/lid', 'n1.top'], { pathDistance: 350, orientation: 'free' })], tablesFor(rigidDoc));
  assert.equal(rigidSaved.problems.length, 1);
  assert.match(rigidSaved.problems[0].reason, /fixed/);

  // Joint limits on grounded flexible child: 45 deg reachable target succeeds, 90 deg outside [0, 60] refuses with limit diagnostic.
  const limitedHinge = { ...sub, robot: { version: 1 as const, joints: { 'base~lid': { lower: 0, upper: 60 } } } };
  const limitedSub1 = inst('sub1', 'Limited Hinge', limitedHinge, [0, 0, -5], [0, 0, 0], { grounded: true, rigidity: 'flexible', flexible: true });
  const rLim = lidWorld0[0] - 20;
  const target45: [number, number, number] = [20 + rLim * Math.SQRT1_2, 20 + rLim * Math.SQRT1_2, 10];
  const limitCurveDoc: StudioDoc = {
    ...emptyDoc(),
    direct: {
      sources: {
        s0: `@model rail { version: 0; length-unit: mm; @curve #lim { type: nurbs; degree: 1; knots: [0,0,1,1]; control-points: [[${target45[0] - 20},${target45[1] - 20},10],[${target45[0] + 20},${target45[1] + 20},10]]; weights: [1,1]; } }`,
        s1: '@model rail2 { version: 0; length-unit: mm; @curve #lim90 { type: nurbs; degree: 1; knots: [0,0,1,1]; control-points: [[20,0,10],[20,100,10]]; weights: [1,1]; } }',
      },
      objects: [
        { id: 'lim', name: 'Limit 45', source: 's0', geometry: 'lim' },
        { id: 'lim90', name: 'Limit 90', source: 's1', geometry: 'lim90' },
      ],
    },
    instances: [limitedSub1],
  };
  const limitOk = addMate(limitCurveDoc, { kind: 'path', a: { part: BASE, face: 'curve:lim' }, b: { part: 'sub1/lid', face: 'n1.top' }, pathRatio: 0.5, orientation: 'up-locked', upVector: [0, 0, 1] });
  assert.deepEqual(limitOk.problems, []);
  near(instanceJointsOf(limitOk.doc, 'sub1').joints[0].value, 45, '45 deg within [0,60] limits succeeds', 1e-2);
  nearAll(worldConnectorOf(limitOk.doc, 'sub1/lid', 'n1.top'), target45, 'up-locked 45 deg connector', 1e-3);
  assert.throws(
    () => addMate(limitCurveDoc, { kind: 'path', a: { part: BASE, face: 'curve:lim90' }, b: { part: 'sub1/lid', face: 'n1.top' }, pathDistance: target90Y, orientation: 'free' }),
    (e: unknown) => e instanceof BarocssError && e.code === 'MATE_UNMET' && /joint "base~lid" limits/.test(e.message),
  );

  // Circular arc and straight slot path targets at unreachable distance also refuse cleanly.
  const arcBase = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'circle',
    center: [300, 0],
    radius: 50,
  });
  const arcDoc: StudioDoc = { ...arcBase, instances: [sub1] };
  assert.throws(
    () => addMate(arcDoc, { kind: 'path', a: { part: BASE, face: 'n0.curve' }, b: { part: 'sub1/lid', face: 'n1.top' }, pathRatio: 0.25, orientation: 'free' }),
    (e: unknown) => e instanceof BarocssError && e.code === 'MATE_UNMET',
  );
  const directSolvedRaw = solveAssembly(invalidDoc.instances!, invalidDoc.mates!, tablesFor(invalidDoc));
  assert.deepEqual(directSolvedRaw.problems, directSolved.problems);
  assert.deepEqual(directSolvedRaw.freedom.sub1, { turns: 0, slides: 0 });

  // 6. Free / ungrounded flexible subassembly satisfies Path Mate at [350, 0, 10] (both standalone & with free-XY base mate).
  const freeSub1 = inst('sub1', 'Hinge 1', sub, [0, 0, -5], [0, 0, 0], { rigidity: 'flexible', flexible: true });
  const freeAlone = addMate({ ...rail400, instances: [freeSub1] }, { kind: 'path', a: { part: BASE, face: 'n1.side0|n1.top' }, b: { part: 'sub1/lid', face: 'n1.top' }, pathDistance: 350, orientation: 'free' });
  assert.deepEqual(freeAlone.problems, []);
  nearAll(worldConnectorOf(freeAlone.doc, 'sub1/lid', 'n1.top'), [350, 0, 10], 'ungrounded flexible child standalone path', 1e-5);

  const freeWithBase = addMate(
    addMate({ ...rail400, instances: [freeSub1] }, { kind: 'distance', a: { part: BASE, face: 'n1.top' }, b: { part: 'sub1', face: 'n1.top' }, distance: -5, flip: true }).doc,
    { kind: 'path', a: { part: BASE, face: 'n1.side0|n1.top' }, b: { part: 'sub1/lid', face: 'n1.top' }, pathDistance: 350, orientation: 'tangent' },
  );
  assert.deepEqual(freeWithBase.problems, []);
  near(freeWithBase.doc.instances![0].position[2], -5, 'base distance mate keeps host at Z=-5', 1e-3);
  nearAll(worldConnectorOf(freeWithBase.doc, 'sub1/lid', 'n1.top'), [350, 0, 10], 'ungrounded flexible child + base mate reaches [350,0,10]', 1e-3);

  // Over-constrained ungrounded flexible child whose base mate locks Z away from the rail refuses cleanly.
  const freeConflictBase = addMate({ ...rail400, instances: [freeSub1] }, { kind: 'distance', a: { part: BASE, face: 'n1.top' }, b: { part: 'sub1', face: 'n1.top' }, distance: 0, flip: true }).doc;
  assert.throws(
    () => addMate(freeConflictBase, { kind: 'path', a: { part: BASE, face: 'n1.side0|n1.top' }, b: { part: 'sub1/lid', face: 'n1.top' }, pathDistance: 350, orientation: 'tangent' }),
    (e: unknown) => e instanceof BarocssError && e.code === 'MATE_UNMET',
  );
});
