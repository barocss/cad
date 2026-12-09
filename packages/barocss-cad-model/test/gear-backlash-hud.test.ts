import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { commandById } from '../src/app/commands';

test('Spur gear command exposes backlash (thicknessReduction) in HUD and evaluates cleanly', () => {
  const cmd = commandById('gear')!;
  const ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [], sketches: [] }, sketches: [], direct: [] };
  const defs = cmd.defaults(ctx as never);
  assert.equal(defs.backlash, 0);
  const fields = cmd.fields(ctx as never, defs);
  assert.ok(fields.some(f => f.key === 'backlash'));

  const next = cmd.build!(ctx as never, { ...defs, m: 2, teeth: 18, b: 8, bore: 6, backlash: 0.12 });
  const node = next.nodes[next.nodes.length - 1];
  assert.equal(node.kind, 'gear');
  if (node.kind === 'gear') assert.equal(node.thicknessReduction, 0.12);

  const ev = evaluatePart(next, next.nodes.length - 1);
  assert.equal(ev.ok, true);

  // Zero backlash omits thicknessReduction
  const zeroDoc = cmd.build!(ctx as never, { ...defs, m: 2, teeth: 18, b: 8, bore: 6, backlash: 0 });
  const zeroNode = zeroDoc.nodes[zeroDoc.nodes.length - 1];
  assert.equal(zeroNode.kind, 'gear');
  if (zeroNode.kind === 'gear') assert.equal(zeroNode.thicknessReduction, undefined);
});
