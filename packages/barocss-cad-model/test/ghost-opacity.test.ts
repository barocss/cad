import test from 'node:test';
import assert from 'node:assert/strict';
import { addMate, placePart, addPart } from '../src/assembly/edit';
import { instanceLookOf, looksDocOf, materialLooksDocOf, resetInstanceLook, setInstanceLook } from '../src/assembly/looks';
import { lookKey, lookOf, withLook } from '../src/app/bodies';
import { massProperties } from '../src/analysis/analysis';
import { bomViewOf, deriveBom } from '../src/bom/core';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { rectanglePart, type PartInstance, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, evaluatePart } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { assemblyBodies } from '../src/team/assembly';
import { flattenPlan } from '../src/engine/flatten';
import { dispatchTool } from '../src/chat/tools';

const ev = (doc: StudioDoc) => evaluateDoc(doc, 1);
const asyncEv = async (doc: StudioDoc) => evaluateDoc(doc, 1);

function makeEnclosureAssembly(): { doc: StudioDoc; coverKey: string } {
  const cover = rectanglePart(60, 40, 25);
  const core = rectanglePart(20, 20, 10);
  const coverEv = ev(cover);
  assert.ok(coverEv.ok);
  const coverKey = lookKey(cover.nodes, coverEv.bodies[0]);
  const asm = addPart(cover, { name: 'Inner Core', doc: core, position: [20, 10, 5] });
  return { doc: asm.doc, coverKey };
}

test('Issue #1211: .bcad binary and JSON persistence round-trips body, instance, and instance-look ghost & opacity', async () => {
  const { doc, coverKey } = makeEnclosureAssembly();
  const bodyEv = ev(doc);
  assert.ok(bodyEv.ok);
  const withBodyLook = withLook(doc, bodyEv.bodies[0], { ghost: true, opacity: 0.3 });
  const withInstGhost = placePart(withBodyLook, { part: 'p1', ghost: true, opacity: 0.65 }).doc;
  const withOverride = setInstanceLook(withInstGhost, {
    part: 'p1',
    body: lookKey(doc.instances![0].doc.nodes, evaluatePart(doc.instances![0].doc, 1).ok ? (evaluatePart(doc.instances![0].doc, 1) as Extract<ReturnType<typeof evaluatePart>, { ok: true }>).bodies[0] : bodyEv.bodies[0]),
    patch: { ghost: false, opacity: 0.45 },
  }).doc;

  const bytes = encodeStudioFile(withOverride);
  const reopenedBinary = await readStudioFile(bytes);
  assert.ok('doc' in reopenedBinary, 'binary .bcad should open cleanly');
  assert.equal(reopenedBinary.doc.bodies?.[coverKey]?.ghost, true);
  assert.equal(reopenedBinary.doc.bodies?.[coverKey]?.opacity, 0.3);
  assert.equal(reopenedBinary.doc.instances?.[0]?.ghost, true);
  assert.equal(reopenedBinary.doc.instances?.[0]?.opacity, 0.65);

  const reopenedJson = readStudioDoc(JSON.stringify(withOverride));
  assert.ok('doc' in reopenedJson, 'JSON .bcad should open cleanly');
  assert.equal(reopenedJson.doc.bodies?.[coverKey]?.ghost, true);
  assert.equal(reopenedJson.doc.bodies?.[coverKey]?.opacity, 0.3);
  assert.equal(reopenedJson.doc.instances?.[0]?.ghost, true);
  assert.equal(reopenedJson.doc.instances?.[0]?.opacity, 0.65);

  // withLook normalizes default opacity (1) and ghost: false out of doc.bodies so defaults stay clean
  const restoredBody = withLook(withBodyLook, bodyEv.bodies[0], { ghost: false, opacity: 1 });
  assert.equal(restoredBody.bodies, undefined);
  const clampedLow = withLook(doc, bodyEv.bodies[0], { opacity: 0.02 });
  assert.equal(clampedLow.bodies?.[coverKey]?.opacity, 0.1);
});

test('Issue #1211: .bcad reader and setInstanceLook refuse out-of-range opacity or invalid ghost flags', () => {
  const { doc, coverKey } = makeEnclosureAssembly();
  for (const bad of [0.05, 1.2, -0.3]) {
    const r = readStudioDoc(JSON.stringify({ ...doc, bodies: { [coverKey]: { opacity: bad } } }));
    assert.ok('error' in r, `Expected opacity=${bad} rejection`);
    const ri = readStudioDoc(JSON.stringify({ ...doc, instances: [{ ...doc.instances![0], opacity: bad }] }));
    assert.ok('error' in ri, `Expected instance opacity=${bad} rejection`);
    const rl = readStudioDoc(JSON.stringify({ ...doc, instances: [{ ...doc.instances![0], looks: { b1: { opacity: bad } } }] }));
    assert.ok('error' in rl, `Expected look opacity=${bad} rejection`);
  }
  const badGhost = readStudioDoc(JSON.stringify({ ...doc, bodies: { [coverKey]: { ghost: 'yes' } } }));
  assert.ok('error' in badGhost);
  assert.throws(() => setInstanceLook(doc, { part: 'p1', body: 'b1', patch: { opacity: 0.05 } }), /between 0\.1 and 1/);
  assert.throws(() => setInstanceLook(doc, { part: 'p1', body: 'b1', patch: { ghost: 'yes' as never } }), /"ghost" is true or false/);
});

test('Issue #1211: ghosted base bodies and ghosted instances preserve mass, BOM, flattening, and assembly mates (unlike hidden)', async () => {
  const { doc } = makeEnclosureAssembly();
  const evBase = ev(doc);
  assert.ok(evBase.ok);
  const instBody = evaluatePart(doc.instances![0].doc, 1);
  assert.ok(instBody.ok);
  const instKey = lookKey(doc.instances![0].doc.nodes, instBody.bodies[0]);

  const mated = addMate(doc, {
    kind: 'coincident',
    a: { part: 'base', face: 'n1.top' },
    b: { part: 'p1', face: 'n1.bottom' },
  });
  assert.equal(mated.problems.length, 0);

  const baselineDoc = mated.doc;
  const baselineMass = massProperties(baselineDoc, evBase.bodies);
  const baselineBom = deriveBom(bomViewOf(baselineDoc, ev));
  const baselineAsmBodies = await assemblyBodies(baselineDoc, asyncEv);
  const baselineFlat = flattenPlan(baselineDoc);

  // Make base housing cover AND instance p1 ghosted at 30% opacity
  let ghostedDoc = withLook(baselineDoc, evBase.bodies[0], { ghost: true, opacity: 0.3 });
  ghostedDoc = placePart(ghostedDoc, { part: 'p1', ghost: true, opacity: 0.3 }).doc;
  ghostedDoc = setInstanceLook(ghostedDoc, { part: 'p1', body: instKey, patch: { ghost: true, opacity: 0.3 } }).doc;

  const ghostEv = ev(ghostedDoc);
  assert.ok(ghostEv.ok);
  const ghostMass = massProperties(ghostedDoc, ghostEv.bodies);
  const ghostBom = deriveBom(bomViewOf(ghostedDoc, ev));
  const ghostAsmBodies = await assemblyBodies(ghostedDoc, asyncEv);
  const ghostFlat = flattenPlan(ghostedDoc);

  assert.deepEqual(ghostMass, baselineMass, 'Ghosted body keeps identical mass properties');
  assert.deepEqual(ghostBom, baselineBom, 'Ghosted body & instance keep identical BOM lines and total mass');
  assert.deepEqual([...ghostAsmBodies.keys()], [...baselineAsmBodies.keys()], 'Ghosted instance remains in assemblyBodies');
  assert.equal(ghostFlat.placed.length, baselineFlat.placed.length, 'Ghosted instance stays in flattenPlan');
  assert.deepEqual(ghostedDoc.instances![0].position, baselineDoc.instances![0].position, 'Ghosted instance stays solved by mates');

  // Contrast with hidden: hidden excludes instance from assemblyBodies and flattenPlan
  const hiddenDoc = placePart(baselineDoc, { part: 'p1', hidden: true }).doc;
  const hiddenAsmBodies = await assemblyBodies(hiddenDoc, asyncEv);
  const hiddenFlat = flattenPlan(hiddenDoc);
  assert.equal(hiddenAsmBodies.has('p1'), false);
  assert.equal(hiddenFlat.placed.length, 0);

  // Material digest ignores display-only ghost/opacity
  assert.equal(materialLooksDocOf(ghostedDoc.instances![0]), doc.instances![0].doc);
  assert.notEqual(looksDocOf(ghostedDoc.instances![0]), doc.instances![0].doc);

  // Resetting look removes ghost/opacity cleanly
  const reset = resetInstanceLook(ghostedDoc, { part: 'p1', body: instKey }).doc;
  assert.equal(instanceLookOf(reset.instances![0], instBody.bodies[0]).ghost, undefined);
});

test('Issue #1211: chat place_part tool sets and clears ghost and opacity', async () => {
  const { doc } = makeEnclosureAssembly();
  const res = await dispatchTool(
    { doc, bodies: [] },
    'place_part',
    { part: 'p1', ghost: true, opacity: 0.3, looks: { b1: { ghost: true, opacity: 0.3 } } },
    asyncEv,
  );
  assert.equal(res.isError, false);
  const inst = res.state.doc.instances![0] as PartInstance;
  assert.equal(inst.ghost, true);
  assert.equal(inst.opacity, 0.3);
  assert.equal(inst.looks?.b1?.ghost, true);
  assert.equal(inst.looks?.b1?.opacity, 0.3);
});

test('Issue #1245: occurrence-local ghost: false overrides inherited definition ghost without mutating siblings and round-trips through .bcad', async () => {
  const baseDoc = rectanglePart(20, 20, 10);
  const footDef: StudioDoc = {
    ...rectanglePart(10, 10, 8),
    bodies: { b1: { name: 'Ghosted Foot', ghost: true } },
  };
  const withFirst = addPart(baseDoc, { name: 'Inherited Ghost', doc: footDef, position: [-15, 0, 0] }).doc;
  const withBoth = addPart(withFirst, { name: 'Sibling Ghost', doc: footDef, position: [15, 0, 0] }).doc;

  const restored = setInstanceLook(withBoth, { part: 'p1', body: 'b1', patch: { ghost: false } }).doc;
  const p1Ev = evaluatePart(restored.instances![0].doc, 1);
  const p2Ev = evaluatePart(restored.instances![1].doc, 1);
  assert.ok(p1Ev.ok && p2Ev.ok);

  const p1Look = instanceLookOf(restored.instances![0], p1Ev.bodies[0]);
  const p2Look = instanceLookOf(restored.instances![1], p2Ev.bodies[0]);
  assert.equal(p1Look.ghost, false);
  assert.equal(p1Look.from.ghost, 'occurrence');
  assert.equal(p2Look.ghost, true);
  assert.equal(p2Look.from.ghost, 'definition');
  assert.equal(restored.instances![0].doc.bodies?.b1?.ghost, true);

  // Binary and JSON .bcad round-trip keep the occurrence-local override and sibling inheritance
  const bytes = encodeStudioFile(restored);
  const reopenedBin = await readStudioFile(bytes);
  assert.ok('doc' in reopenedBin);
  assert.equal(instanceLookOf(reopenedBin.doc.instances![0], p1Ev.bodies[0]).ghost, false);
  assert.equal(instanceLookOf(reopenedBin.doc.instances![1], p2Ev.bodies[0]).ghost, true);

  const reopenedJson = readStudioDoc(JSON.stringify(restored));
  assert.ok('doc' in reopenedJson);
  assert.equal(instanceLookOf(reopenedJson.doc.instances![0], p1Ev.bodies[0]).ghost, false);
  assert.equal(instanceLookOf(reopenedJson.doc.instances![1], p2Ev.bodies[0]).ghost, true);

  // Resetting the occurrence override restores definition inheritance
  const reset = resetInstanceLook(restored, { part: 'p1', body: 'b1', field: 'ghost' }).doc;
  assert.equal(instanceLookOf(reset.instances![0], p1Ev.bodies[0]).ghost, true);
  assert.equal(instanceLookOf(reset.instances![0], p1Ev.bodies[0]).from.ghost, 'definition');
});
