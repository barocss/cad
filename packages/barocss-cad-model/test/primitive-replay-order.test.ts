import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, massPropertiesOf } from '@barocss/cad';
import { commands, type Ctx, type Values } from '../src/app/commands';
import { editCommand } from '../src/app/editCommand';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, type StudioDoc } from '../src/engine/doc';
import { toPartDocument } from '../src/engine/part';

const context = (doc: StudioDoc = emptyDoc()): Ctx => ({ doc, bodies: [], selection: { faces: [], edges: [], bodies: [] } });

function make(id: string, values: Values = {}, doc = emptyDoc()) {
  const cmd = commands.find(c => c.id === id);
  assert.ok(cmd?.build && cmd.defaults);
  const ctx = context(doc);
  return cmd.build(ctx, { ...cmd.defaults(ctx), ...values });
}

/** Simulates a producer that emits the same JSON keys in another order, preserving array order. */
function reverseObjectKeys<T>(input: T): T {
  if (Array.isArray(input)) return input.map(reverseObjectKeys) as T;
  if (input === null || typeof input !== 'object') return input;
  return Object.fromEntries(Object.entries(input).reverse().map(([k, v]) => [k, reverseObjectKeys(v)])) as T;
}

const families = ['box', 'cylinder', 'sphere', 'cone', 'torus', 'tube', 'wedge', 'prism'] as const;

for (const id of families) {
  test(`a reordered ${id} source still exposes its exact primitive editor after cold Open`, async () => {
    const original = make(id);
    const index = original.nodes.length - 1;
    const expected = editCommand(index, original.nodes, original);
    assert.ok(expected?.fields && expected.defaults);
    const reordered = reverseObjectKeys(original);
    assert.notEqual(JSON.stringify(reordered.nodes), JSON.stringify(original.nodes));
    const opened = await readStudioFile(encodeStudioFile(reordered));
    assert.ok('doc' in opened);
    const doc = opened.doc;
    assert.deepEqual(doc.nodes, original.nodes);
    const actual = editCommand(index, doc.nodes, doc);
    assert.ok(actual?.fields && actual.defaults);
    assert.equal(actual.label, expected.label);
    assert.deepEqual(actual.defaults(context(doc)), expected.defaults(context(original)));
    assert.deepEqual(actual.fields(context(doc)).map(f => f.key), expected.fields(context(original)).map(f => f.key));
  });
}

test('Torus still edits its tube radius without touching an independent box, but rejects changed recipe geometry', async () => {
  const box = make('box', { w: 20, d: 8, h: 12, x: 80, y: 0, z: 0 });
  const original = make('torus', { R: 20, r: 5, x: 0, y: 0, z: 2 }, box);
  const input = encodeStudioFile(reverseObjectKeys(original));
  const opened = await readStudioFile(input);
  assert.ok('doc' in opened);
  const doc = opened.doc, index = doc.nodes.length - 1, ctx = context(doc);
  const edit = editCommand(index, doc.nodes, doc);
  assert.equal(edit?.label, 'Edit Torus');
  assert.ok(edit?.build && edit.defaults && edit.handles);
  const values = edit.defaults(ctx), before = encodeStudioFile(doc);
  assert.ok(edit.handles(ctx, values).some(h => h.key === 'r'));
  assert.throws(() => edit.build!(ctx, { ...values, r: 20 }), { code: 'PRIMITIVE_SIZE' });
  assert.deepEqual(encodeStudioFile(doc), before);
  const next = edit.build(ctx, { ...values, r: 6 });
  assert.deepEqual(next.nodes.slice(0, box.nodes.length), doc.nodes.slice(0, box.nodes.length));
  assert.deepEqual(next.outputs, doc.outputs);
  const verify = (candidate: StudioDoc, radius: number) => {
    const [block, ring] = evaluateCadPart(toPartDocument(candidate)).outputs;
    assert.equal(block.id, 'n1');
    assert.equal(ring.id, 'n3');
    assert.equal(checkBrep(block.brep, { strict: true }).valid, true);
    assert.equal(checkBrep(ring.brep, { strict: true }).valid, true);
    assert.ok(Math.abs(massPropertiesOf(block).volume - 20 * 8 * 12) < 1e-6);
    assert.ok(Math.abs(massPropertiesOf(ring).volume - 2 * Math.PI ** 2 * 20 * radius ** 2) < 1e-6);
    assert.ok(Math.abs(massPropertiesOf(ring).centroid[2] - (2 + radius)) < 1e-6);
  };
  verify(doc, 5);
  verify(next, 6);
  const reopened = await readStudioFile(encodeStudioFile(next));
  assert.ok('doc' in reopened);
  verify(reopened.doc, 6);
  assert.equal(editCommand(index, reopened.doc.nodes, reopened.doc)?.label, 'Edit Torus');

  // A real geometry change is not a representation-only key reorder; do not resurrect the recipe.
  const alteredNodes = [...doc.nodes], source = alteredNodes[index - 1];
  assert.ok(source.kind === 'sketch' && source.profile === 'circle');
  alteredNodes[index - 1] = { ...source, radius: 5.25 };
  assert.notEqual(editCommand(index, alteredNodes, doc)?.label, 'Edit Torus');
});
