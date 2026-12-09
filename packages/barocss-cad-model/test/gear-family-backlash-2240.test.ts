import assert from 'node:assert/strict';
import test from 'node:test';
import { commandById, type Ctx } from '../src/app/commands';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

const emptyCtx = (): Ctx => ({ doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } });

test('#2240 internal-gear, bevel-gear, worm-pair, and gear-rack expose backlash (thicknessReduction) in HUD and build', () => {
  for (const id of ['internal-gear', 'bevel-gear', 'worm-pair', 'gear-rack'] as const) {
    const cmd = commandById(id)!;
    const ctx = emptyCtx();
    const fields = cmd.fields!(ctx);
    assert.ok(fields.some(f => f.key === 'backlash'), `${id} should expose backlash field`);
    const defs = cmd.defaults!(ctx);
    assert.equal(defs.backlash, 0, `${id} default backlash should be 0`);

    const doc = cmd.build!(ctx, { ...defs, backlash: 0.1 });
    const targetNode = id === 'worm-pair' ? doc.nodes[doc.nodes.length - 2] : doc.nodes[doc.nodes.length - 1];
    assert.equal((targetNode as { thicknessReduction?: number }).thicknessReduction, 0.1, `${id} should persist thicknessReduction`);

    const ev = evaluateDoc(doc, doc.nodes.length - 1);
    assert.ok(ev.ok, `${id} evaluation failed: ${ev.ok ? '' : ev.message}`);
    assert.ok(ev.bodies.length >= 1 && ev.bodies[0].volume > 0, `${id} should produce solid geometry`);
  }
});
