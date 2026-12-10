import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, editFields, type Ctx } from '../src/app.ts';
import { emptyDoc } from '../src/doc.ts';
import { evaluateDoc } from '../src/engine.ts';
import { readStudioDoc } from '../src/engine/migrate.ts';

test('Parts -> Mechanisms -> Rod End builds male Heim joint, 5 handles, .bcad round-trip & female edit (#2975)', () => {
  const cmd = commands.find(c => c.id === 'rod-end');
  assert.ok(cmd, 'rod-end command must be registered');

  const doc0 = emptyDoc();
  const ctx0: Ctx = { doc: doc0, bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  assert.equal(cmd.available(ctx0).ok, true);

  const vals = cmd.defaults(ctx0);
  const hs = cmd.handles(ctx0, vals);
  assert.equal(hs.length, 5, 'expected 5 interactive 3D handles for Rod End');
  assert.deepEqual(hs.slice(1).map(h => h.key), ['centerToEnd', 'headDiameter', 'ballWidth', 'shankDiameter']);

  const builtDoc = cmd.build(ctx0, vals);
  const ev1 = evaluateDoc(builtDoc, 1);
  assert.equal(ev1.ok, true);
  assert.equal(ev1.bodies.length, 1);
  assert.ok(ev1.bodies[0].volume > 2500, `expected positive rod-end volume, got ${ev1.bodies[0].volume}`);

  // .bcad round-trip
  const saved = JSON.stringify(builtDoc);
  const loaded = readStudioDoc(saved);
  assert.ok('doc' in loaded, 'expected valid .bcad round-trip');
  const evLoaded = evaluateDoc(loaded.doc, 2);
  assert.equal(evLoaded.ok, true);
  assert.equal(evLoaded.bodies.length, 1);

  // History EDIT FEATURE -> switch to female tapped shank
  const fields1 = editFields(builtDoc.nodes, 0, builtDoc.parameters);
  const styleField = fields1.find(f => f.key === 'shankStyle');
  assert.ok(styleField && styleField.kind === 'choice');
  const editedDoc = { ...builtDoc, nodes: styleField.set(builtDoc.nodes, 'female') };
  const ev2 = evaluateDoc(editedDoc, 3);
  assert.equal(ev2.ok, true);
  assert.equal(ev2.bodies.length, 1);
  assert.ok(ev2.bodies[0].volume > 3000, `expected positive female rod-end volume, got ${ev2.bodies[0].volume}`);
});
