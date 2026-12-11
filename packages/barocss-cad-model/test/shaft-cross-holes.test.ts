import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { commandById } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import type { Ctx } from '../src/app/commands';

test('Shaft command and History editor expose cross-hole fields and unlock Dowel Pin end-to-end', () => {
  const shaftCmd = commandById('shaft')!;
  const pinCmd = commandById('pin')!;
  const emptyCtx: Ctx = { doc: emptyDoc(), bodies: [], selection: { bodies: [], faces: [], edges: [] }, direct: [] };

  const defaults = shaftCmd.defaults!(emptyCtx);
  const withHole = shaftCmd.build!(emptyCtx, { ...defaults, hd: 4, hz: 50, ha: 30 });
  const shaftNode = withHole.nodes[0];
  assert.equal(shaftNode.kind, 'shaft');
  assert.deepEqual(shaftNode.holes, [{ diameter: 4, at: 50, angle: 30 }]);

  const ev = evaluateDoc(withHole, 1);
  assert.ok(ev.ok);
  const shaftCtx: Ctx = { doc: withHole, bodies: ev.bodies, selection: { bodies: [0], faces: [], edges: [] }, direct: [] };
  assert.deepEqual(pinCmd.available(shaftCtx), { ok: true });

  const withPin = pinCmd.build!(shaftCtx, pinCmd.defaults!(shaftCtx));
  const pinEval = evaluateDoc(withPin, 2);
  assert.ok(pinEval.ok);
  assert.equal(pinEval.bodies.length, 2);

  // History edit on a shaft created without a cross hole can add one to unlock Dowel Pin
  const plainShaft = shaftCmd.build!(emptyCtx, defaults);
  const plainFields = editFields(plainShaft.nodes, 0);
  const addHoleField = plainFields.find(f => f.key === 'hd');
  assert.ok(addHoleField && addHoleField.kind === 'number', 'expected hd field in History edit');
  const editedNodes = addHoleField.set(plainShaft.nodes, 5);
  const editedShaft = editedNodes[0];
  assert.equal(editedShaft.kind, 'shaft');
  assert.ok(editedShaft.holes?.length === 1 && editedShaft.holes[0].diameter === 5);
});
