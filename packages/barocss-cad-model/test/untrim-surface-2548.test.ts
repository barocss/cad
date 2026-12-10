import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { withNode } from '../src/doc/graph';
import { emptyDoc } from '../src/doc/types';
import { evaluateDoc } from '../src/engine/evaluate';
import { untrimSurfaceCommand } from '../src/app/freeformSurfaceCommands';
import { editFields } from '../src/app/editFields';
import { featureLabel } from '../src/doc/labels';
import type { Ctx } from '../src/app/commands';

describe('Surface -> Edit -> Untrim command & Inspector (#2548)', () => {
  it('untrims a holed face on a solid into a clean surface sheet and supports live Mode editing', () => {
    let doc = emptyDoc();
    doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] });
    doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 8 });
    doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, face: 'n1.top', center: [30, 20], radius: 7 });

    const evaluated = evaluateDoc(doc);
    assert.equal(evaluated.bodies.length, 1);
    const body = evaluated.bodies[0];
    const topIdx = body.mesh.faces.findIndex(f => f.name === 'n1.top');
    assert.ok(topIdx >= 0, 'expected n1.top face');

    const ctx: Ctx = {
      doc,
      bodies: evaluated.bodies,
      selection: { bodies: [], faces: [{ body: 0, face: topIdx }], edges: [] },
    };

    assert.equal(untrimSurfaceCommand.available(ctx).ok, true);
    const defaults = untrimSurfaceCommand.defaults!(ctx);
    assert.equal(defaults.mode, 'internal');

    // Apply untrim on solid face -> keeps original solid + adds clean untrimmed sheet
    const doc2 = untrimSurfaceCommand.build!(ctx, defaults);
    const eval2 = evaluateDoc(doc2);
    assert.equal(eval2.bodies.length, 2, 'solid preserved alongside new untrimmed sheet');
    const sheet = eval2.bodies.find(b => b.topology?.kind === 'sheet');
    assert.ok(sheet, 'expected open sheet body');

    const untrimIdx = doc2.nodes.length - 1;
    assert.equal(featureLabel(doc2.nodes[untrimIdx], untrimIdx, doc2.nodes), 'Untrim surface (holes)');

    // Live Inspector edit: switch Mode from 'internal' to 'all'
    const fields = editFields(doc2.nodes, untrimIdx);
    const modeField = fields.find(f => f.key === 'mode');
    assert.ok(modeField && modeField.kind === 'choice', 'expected mode edit field');
    const nextNodes = modeField.set(doc2.nodes, 'all');
    assert.equal(featureLabel(nextNodes[untrimIdx], untrimIdx, nextNodes), 'Untrim surface (all edges)');
    const eval3 = evaluateDoc({ ...doc2, nodes: nextNodes });
    assert.equal(eval3.bodies.length, 2);
  });
});
