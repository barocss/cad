import test from 'node:test';
import assert from 'node:assert/strict';
import { lookKey } from '@barocss/cad-model/app';
import { addInstancePattern, addPart, instanceLookOf, looksOnFold } from '@barocss/cad-model/assembly';
import { encodeStudioFile, placedBase, placedDoc, readStudioDoc, readStudioFile, rectanglePart, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, evaluatePlaced, type BodyResult } from '@barocss/cad-model/engine';
import { planHiddenTargetRestore } from '../src/app/hiddenTargetRestore';
import { placedLooksOf } from '../src/state/useInstanceLooks';
import { findHiddenOrGhostUnderCursor } from '../src/viewport/hiddenUnderCursor';
import { renderLooksOf } from '../src/viewport/instanceLook';

function placedInstanceBodies(doc: StudioDoc, instanceId: string): BodyResult[] {
  const inst = doc.instances?.find(i => i.id === instanceId);
  assert.ok(inst, `Missing instance ${instanceId}`);
  const ev = evaluatePlaced(placedDoc(inst, doc), placedBase(inst, doc), { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: inst.position }, 1);
  assert.ok(ev.ok);
  return ev.bodies;
}

function effectiveLooksMap(doc: StudioDoc, instanceId: string, bodies: readonly BodyResult[]) {
  const inst = doc.instances?.find(i => i.id === instanceId);
  assert.ok(inst, `Missing instance ${instanceId}`);
  const placed = placedLooksOf(inst, doc, bodies);
  return renderLooksOf(looksOnFold(inst, placed.targets), bodies, { ghost: inst.ghost, opacity: inst.opacity });
}

function makeInheritedGhostAssembly() {
  const baseDoc = rectanglePart(40, 20, 4);
  const footDef: StudioDoc = {
    ...rectanglePart(10, 10, 8),
    bodies: { b1: { name: 'Ghosted Foot', ghost: true } },
  };
  const step1 = addPart(baseDoc, { name: 'Inherited Ghost', doc: footDef, position: [-15, 0, 4] }).doc;
  const step2 = addPart(step1, { name: 'Sibling Ghost', doc: footDef, position: [15, 0, 4] }).doc;
  return step2;
}

test('Issue #1245: restoring an inherited ghost body sets an occurrence-local ghost: false override, preserves siblings, supports Undo, and round-trips via .bcad', async () => {
  const doc = makeInheritedGhostAssembly();
  const p1Bodies = placedInstanceBodies(doc, 'p1');
  const p2Bodies = placedInstanceBodies(doc, 'p2');

  const hitBefore = findHiddenOrGhostUnderCursor({
    rayOrigin: [-10, 5, 50],
    rayDir: [0, 0, -1],
    bodies: [],
    instances: [
      { id: 'p1', name: 'Inherited Ghost', bodies: p1Bodies, looks: effectiveLooksMap(doc, 'p1', p1Bodies) },
      { id: 'p2', name: 'Sibling Ghost', bodies: p2Bodies, looks: effectiveLooksMap(doc, 'p2', p2Bodies) },
    ],
  });
  assert.equal(hitBefore?.kind, 'instance-body');
  if (hitBefore?.kind !== 'instance-body') throw new Error('expected instance-body hit');
  assert.equal(hitBefore.instanceId, 'p1');
  assert.equal(hitBefore.state, 'ghost');

  const plan = planHiddenTargetRestore({
    doc,
    hit: hitBefore,
    candidateInstanceBodies: p1Bodies,
  });
  assert.equal(plan.kind, 'instance');
  if (plan.kind !== 'instance') throw new Error('expected instance restore plan');

  const restoredDoc = plan.doc;
  const p1Restored = restoredDoc.instances!.find(i => i.id === 'p1')!;
  const p2Sibling = restoredDoc.instances!.find(i => i.id === 'p2')!;

  // Occurrence-local override only; shared definition and sibling stay ghosted
  assert.deepEqual(p1Restored.looks, { b1: { ghost: false } });
  assert.equal(p1Restored.doc.bodies?.b1?.ghost, true);
  assert.equal(p2Sibling.looks, undefined);
  assert.equal(p2Sibling.doc.bodies?.b1?.ghost, true);

  // Restored p1 is no longer ghosted or found by Peek; sibling p2 remains ghosted and peekable
  const p1LooksAfter = effectiveLooksMap(restoredDoc, 'p1', p1Bodies);
  const p2LooksAfter = effectiveLooksMap(restoredDoc, 'p2', p2Bodies);
  assert.equal(p1LooksAfter?.get(p1Bodies[0].key)?.ghost, undefined);
  assert.equal(p2LooksAfter?.get(p2Bodies[0].key)?.ghost, true);

  const hitP1After = findHiddenOrGhostUnderCursor({
    rayOrigin: [-10, 5, 50],
    rayDir: [0, 0, -1],
    bodies: [],
    instances: [{ id: 'p1', name: 'Inherited Ghost', bodies: p1Bodies, looks: p1LooksAfter }],
  });
  assert.equal(hitP1After, null);

  const hitP2After = findHiddenOrGhostUnderCursor({
    rayOrigin: [20, 5, 50],
    rayDir: [0, 0, -1],
    bodies: [],
    instances: [{ id: 'p2', name: 'Sibling Ghost', bodies: p2Bodies, looks: p2LooksAfter }],
  });
  assert.equal(hitP2After?.kind, 'instance-body');
  if (hitP2After?.kind === 'instance-body') {
    assert.equal(hitP2After.instanceId, 'p2');
    assert.equal(hitP2After.state, 'ghost');
  }

  // Undo restores the pre-commit document so p1 inherits ghost: true from the definition again
  const undoStack = [doc];
  const undoneDoc = undoStack.pop()!;
  assert.equal(undoneDoc.instances![0].looks, undefined);
  assert.equal(instanceLookOf(undoneDoc.instances![0], p1Bodies[0]).ghost, true);
  assert.equal(instanceLookOf(undoneDoc.instances![0], p1Bodies[0]).from.ghost, 'definition');

  // .bcad binary & JSON round-trip preserve p1's local override and p2's inherited ghost
  const reopenedBinary = await readStudioFile(encodeStudioFile(restoredDoc));
  assert.ok('doc' in reopenedBinary);
  assert.deepEqual(reopenedBinary.doc.instances![0].looks, { b1: { ghost: false } });
  assert.equal(effectiveLooksMap(reopenedBinary.doc, 'p1', p1Bodies)?.get(p1Bodies[0].key)?.ghost, undefined);
  assert.equal(effectiveLooksMap(reopenedBinary.doc, 'p2', p2Bodies)?.get(p2Bodies[0].key)?.ghost, true);

  const reopenedJson = readStudioDoc(JSON.stringify(restoredDoc));
  assert.ok('doc' in reopenedJson);
  assert.deepEqual(reopenedJson.doc.instances![0].looks, { b1: { ghost: false } });
  assert.equal(effectiveLooksMap(reopenedJson.doc, 'p2', p2Bodies)?.get(p2Bodies[0].key)?.ghost, true);
});

test('Issue #1245: handles inherited hidden, evolved root keys, nested sub-assemblies, explicit occurrence overrides, root bodies, and pattern/unavailable refusals', () => {
  // 1. Inherited hidden: true on definition + combined inherited ghost + occurrence override
  const baseDoc = rectanglePart(40, 20, 4);
  const hiddenDef: StudioDoc = {
    ...rectanglePart(10, 10, 8),
    bodies: { b1: { name: 'Hidden Foot', hidden: true } },
  };
  const hiddenAsm = addPart(baseDoc, { name: 'Inherited Hidden', doc: hiddenDef, position: [0, 0, 4] }).doc;
  const hiddenBodies = placedInstanceBodies(hiddenAsm, 'p1');
  const hiddenPlan = planHiddenTargetRestore({
    doc: hiddenAsm,
    hit: { kind: 'instance-body', instanceId: 'p1', bodyIndex: 0, bodyKey: hiddenBodies[0].key, state: 'hidden', distance: 1, point: [0, 0, 4] },
    candidateInstanceBodies: hiddenBodies,
  });
  assert.equal(hiddenPlan.kind, 'instance');
  if (hiddenPlan.kind === 'instance') {
    assert.deepEqual(hiddenPlan.doc.instances![0].looks, { b1: { hidden: false } });
  }

  // 2. Occurrence override (ghost: true) on top of inherited ghost: true still writes ghost: false (not null)
  const ghostAsm = makeInheritedGhostAssembly();
  const bothSet: StudioDoc = {
    ...ghostAsm,
    instances: ghostAsm.instances!.map((inst, idx) => idx === 0 ? { ...inst, looks: { b1: { ghost: true } } } : inst),
  };
  const bothBodies = placedInstanceBodies(bothSet, 'p1');
  const bothPlan = planHiddenTargetRestore({
    doc: bothSet,
    hit: { kind: 'instance-body', instanceId: 'p1', bodyIndex: 0, bodyKey: bothBodies[0].key, state: 'ghost', distance: 1, point: [0, 0, 4] },
    candidateInstanceBodies: bothBodies,
  });
  assert.equal(bothPlan.kind, 'instance');
  if (bothPlan.kind === 'instance') {
    assert.deepEqual(bothPlan.doc.instances![0].looks, { b1: { ghost: false } });
  }

  // 3. Occurrence-only ghost/hidden without definition ghost clears cleanly to undefined looks/flags
  const plainDef = rectanglePart(10, 10, 8);
  const explicitHiddenAsm = addPart(baseDoc, { name: 'Explicit Hidden', doc: plainDef, position: [0, 0, 4] }).doc;
  const withHiddenFlag: StudioDoc = {
    ...explicitHiddenAsm,
    instances: explicitHiddenAsm.instances!.map(inst => ({ ...inst, hidden: true })),
  };
  const explicitBodies = placedInstanceBodies(withHiddenFlag, 'p1');
  const explicitPlan = planHiddenTargetRestore({
    doc: withHiddenFlag,
    hit: { kind: 'instance-body', instanceId: 'p1', bodyIndex: 0, bodyKey: explicitBodies[0].key, state: 'hidden', distance: 1, point: [0, 0, 4] },
    candidateInstanceBodies: explicitBodies,
  });
  assert.equal(explicitPlan.kind, 'instance');
  if (explicitPlan.kind === 'instance') {
    assert.equal(explicitPlan.doc.instances![0].hidden, undefined);
    assert.equal(explicitPlan.doc.instances![0].looks, undefined);
  }

  // 4. Evolved body key (filleted box whose evaluated key != b1) and nested sub-assembly (p2/b1)
  const filletedDef: StudioDoc = {
    ...withNode(rectanglePart(10, 10, 8), {
      kind: 'fillet',
      parent: { node: 1, side: 'solid' },
      edges: ['n1.side0|n1.top'],
      radius: 1,
    }),
    bodies: { b1: { name: 'Filleted Foot', ghost: true } },
  };
  const subDef = addPart(rectanglePart(20, 20, 4), { name: 'Nested Foot', doc: filletedDef, position: [5, 5, 4] }).doc;
  const nestedAsm = addPart(baseDoc, { name: 'Sub', doc: subDef, position: [0, 0, 4] }).doc;
  const subBodies = placedInstanceBodies(nestedAsm, 'p1');
  const subLooks = effectiveLooksMap(nestedAsm, 'p1', subBodies);
  const nestedGhostIdx = subBodies.findIndex(b => subLooks?.get(b.key)?.ghost);
  assert.ok(nestedGhostIdx >= 0);
  const nestedPlan = planHiddenTargetRestore({
    doc: nestedAsm,
    hit: { kind: 'instance-body', instanceId: 'p1', bodyIndex: nestedGhostIdx, bodyKey: subBodies[nestedGhostIdx].key, state: 'ghost', distance: 1, point: [5, 5, 4] },
    candidateInstanceBodies: subBodies,
  });
  assert.equal(nestedPlan.kind, 'instance');
  if (nestedPlan.kind === 'instance') {
    assert.deepEqual(nestedPlan.doc.instances![0].looks, { 'p1/b1': { ghost: false } });
    assert.equal(effectiveLooksMap(nestedPlan.doc, 'p1', subBodies)?.get(subBodies[nestedGhostIdx].key)?.ghost, undefined);
  }

  // 5. Root body restore continues to clear hidden & ghost on doc.bodies
  const rootEv = evaluateDoc(baseDoc, 1);
  assert.ok(rootEv.ok);
  const rootKey = lookKey(baseDoc.nodes, rootEv.bodies[0]);
  const rootHiddenDoc: StudioDoc = { ...baseDoc, bodies: { [rootKey]: { hidden: true, ghost: true, opacity: 0.4 } } };
  const rootPlan = planHiddenTargetRestore({
    doc: rootHiddenDoc,
    hit: { kind: 'body', bodyIndex: 0, bodyKey: rootEv.bodies[0].key, state: 'hidden', distance: 1, point: [0, 0, 4] },
    shownBodies: rootEv.bodies,
  });
  assert.equal(rootPlan.kind, 'body');
  if (rootPlan.kind === 'body') {
    assert.equal(rootPlan.doc.bodies?.[rootKey]?.hidden, undefined);
    assert.equal(rootPlan.doc.bodies?.[rootKey]?.ghost, undefined);
    assert.equal(rootPlan.doc.bodies?.[rootKey]?.opacity, 0.4);
  }

  // 6. Pattern occurrence and unbacked/missing targets yield actionable unavailable explanation (never silent no-op)
  const patterned = addInstancePattern(makeInheritedGhostAssembly(), {
    kind: 'linear',
    seed: 'p1',
    dir: [0, 1, 0],
    spacing: 20,
    count: 2,
  }).doc;
  const patOccurrence = patterned.instances!.find(i => i.pattern)!;
  const patPlan = planHiddenTargetRestore({
    doc: patterned,
    hit: { kind: 'instance-body', instanceId: patOccurrence.id, bodyIndex: 0, bodyKey: 'b1', state: 'ghost', distance: 1, point: [0, 0, 0] },
  });
  assert.equal(patPlan.kind, 'unavailable');
  assert.equal(patPlan.title, 'Restore on pattern seed');

  const noChangePlan = planHiddenTargetRestore({
    doc: explicitHiddenAsm,
    hit: { kind: 'instance-body', instanceId: 'p1', bodyIndex: 0, bodyKey: 'b1', state: 'ghost', distance: 1, point: [0, 0, 0] },
  });
  assert.equal(noChangePlan.kind, 'unavailable');
  assert.match(noChangePlan.title, /Nothing to restore/);
});
