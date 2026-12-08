import test from 'node:test';
import assert from 'node:assert/strict';
import { rectanglePart, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { editFields, type BindableField } from '../src/app/editFields';

test('Binding a parameter succeeds even when current field value collides with probe1 (P+1) or probe2 (P+2)', () => {
  // Depth = 51 mm, parameter D = 50 mm -> probe1 (50 + 1 = 51) previously matched n and returned null!
  const doc: StudioDoc = { ...rectanglePart(80, 51, 24), parameters: { W: 80, D: 50, D2: 49, H: 24 } };
  const fields = editFields(doc.nodes, 1, doc.parameters);
  const depth = fields.find(f => f.key === 'd') as BindableField;
  assert.ok(depth && typeof depth.bind === 'function');

  // Collides with probe1 (50 + 1 = 51)
  const bound1 = depth.bind(doc.nodes, 'D');
  assert.ok(bound1, 'binding D=50 to Depth=51 must succeed');
  assert.equal(depth.param(bound1), 'D');
  assert.equal(depth.get(bound1), 50);
  const ev1 = evaluateDoc({ ...doc, nodes: bound1 }, bound1.length);
  assert.ok(ev1.ok, ev1.ok ? '' : `${ev1.error.title}: ${ev1.error.detail}`);

  // Collides with probe2 (49 + 2 = 51)
  const bound2 = depth.bind(doc.nodes, 'D2');
  assert.ok(bound2, 'binding D2=49 to Depth=51 must succeed');
  assert.equal(depth.param(bound2), 'D2');
  assert.equal(depth.get(bound2), 49);

  // Expression binding also succeeds when evaluated expression collides with probe1
  const boundExpr = depth.bindExpr(doc.nodes, 'D * 1');
  assert.ok(boundExpr, 'expression binding evaluating to 50 on Depth=51 must succeed');
  assert.equal(depth.get(boundExpr), 50);
});
