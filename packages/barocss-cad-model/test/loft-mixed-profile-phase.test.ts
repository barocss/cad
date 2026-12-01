import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep } from '@barocss/cad';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { partSnapshot } from '../src/engine/part';

function circleToSquareDoc(): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-12, -12], max: [12, 12] });
  doc = withNode(doc, {
    kind: 'loft',
    sections: [
      { sketch: 0, z: 0 },
      { sketch: 1, z: 30 },
    ],
  });
  return { ...doc, outputs: { loft: { node: 2, side: 'solid' } } };
}

test('Circle-to-Square loft in cad-model stays strict B-Rep, untwisted, and survives Save/Open + Undo/Redo', () => {
  const original = circleToSquareDoc();
  const eval1 = evaluatePart(original, 1);
  assert.equal(eval1.ok, true);
  assert.equal(eval1.bodies.length, 1);
  const snap1 = partSnapshot(original);
  assert.equal(checkBrep(snap1.outputs[0].brep, { strict: true }).valid, true);
  const vol1 = brepMassProperties(snap1.outputs[0].brep, 1).volume;
  assert.ok(vol1 > 19200 && vol1 < 19450, `expected untwisted volume ~19300, got ${vol1}`);

  // Save / fresh Open round-trip.
  const reopened = JSON.parse(JSON.stringify(original)) as StudioDoc;
  const eval2 = evaluatePart(reopened, 2);
  assert.equal(eval2.ok, true);
  const snap2 = partSnapshot(reopened);
  assert.equal(checkBrep(snap2.outputs[0].brep, { strict: true }).valid, true);
  assert.equal(brepMassProperties(snap2.outputs[0].brep, 1).volume, vol1);

  // Simulated Undo (remove loft) + Redo (restore loft).
  const undone: StudioDoc = { ...original, nodes: original.nodes.slice(0, 2), outputs: {} };
  const evalUndone = evaluatePart(undone, 3);
  assert.equal(evalUndone.ok, true);
  assert.equal(evalUndone.bodies.length, 0);

  const redone: StudioDoc = { ...withNode(undone, original.nodes[2]), outputs: { loft: { node: 2, side: 'solid' } } };
  const evalRedo = evaluatePart(redone, 4);
  assert.equal(evalRedo.ok, true);
  const snapRedo = partSnapshot(redone);
  assert.equal(checkBrep(snapRedo.outputs[0].brep, { strict: true }).valid, true);
  assert.equal(brepMassProperties(snapRedo.outputs[0].brep, 1).volume, vol1);
});
