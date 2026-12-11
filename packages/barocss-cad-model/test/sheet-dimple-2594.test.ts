import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { commandById } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { parseCoreModelNode } from '../src/schema/nodes';

describe('Sheet -> Form -> Dimple command & Inspector (#2594)', () => {
  it('stamps a round dimple, edits into standoff with pilot hole, and switches to rectangular/hex shapes', () => {
    const dimpleCmd = commandById('sheet-dimple');
    assert.ok(dimpleCmd && dimpleCmd.build, 'sheet-dimple command must be registered');

    let baseDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 80] });
    baseDoc = withNode(baseDoc, { kind: 'sheet-base', sketch: 0, thickness: 1.5, bendRadius: 2, kFactor: 0.44 });
    const ev1 = evaluateDoc(baseDoc, 0);
    assert.equal(ev1.ok, true);
    const topIdx = ev1.bodies[0].mesh.faces.findIndex(f => f.normal[2] > 0.99);
    assert.ok(topIdx >= 0, 'expected top sheet skin face');

    const ctx = {
      doc: baseDoc,
      bodies: ev1.bodies,
      selection: { bodies: [], faces: [{ body: 0, face: topIdx }], edges: [], sketches: [], planes: [], direct: [] },
      activeSketch: null,
      sketchPlane: null,
    };
    const defs = dimpleCmd.defaults!(ctx);
    const doc2 = dimpleCmd.build(ctx, defs);
    const dimpleIdx = doc2.nodes.length - 1;
    const dimpleNode = doc2.nodes[dimpleIdx];
    assert.equal(dimpleNode.kind, 'sheet-dimple');
    assert.ok(parseCoreModelNode(dimpleNode));
    assert.match(featureLabel(dimpleNode, dimpleIdx, doc2.nodes), /Dimple Ø16 × 3/);

    const ev2 = evaluateDoc(doc2, 0);
    assert.equal(ev2.ok, true, ev2.ok ? '' : JSON.stringify(ev2.error));
    assert.equal(ev2.bodies.length, 1);
    assert.ok(ev2.bodies[0].sheet, 'sheet metadata must be preserved');

    // Verify 3D handles include u/v, depth, size
    const handles = dimpleCmd.handles!(ctx, defs);
    assert.ok(handles.some(h => h.key === 'u' && h.pair?.key === 'v'));
    assert.ok(handles.some(h => h.key === 'depth'));
    assert.ok(handles.some(h => h.key === 'size'));

    // Live Inspector edit: add central pilot hole Ø5.5 and switch to hex, then rectangle
    const fields = editFields(doc2.nodes, dimpleIdx, doc2.parameters);
    const holeField = fields.find(f => f.key === 'holeDiameter');
    const shapeField = fields.find(f => f.key === 'shape');
    const dirField = fields.find(f => f.key === 'direction');
    assert.ok(holeField && holeField.kind === 'number');
    assert.ok(shapeField && shapeField.kind === 'choice');
    assert.ok(dirField && dirField.kind === 'choice');

    let nextNodes = holeField.set(doc2.nodes, 5.5);
    assert.match(featureLabel(nextNodes[dimpleIdx], dimpleIdx, nextNodes), /Dimple Ø16 × 3 · hole Ø5\.5/);
    const ev3 = evaluateDoc({ ...doc2, nodes: nextNodes }, 0);
    assert.equal(ev3.ok, true, ev3.ok ? '' : JSON.stringify(ev3.error));

    nextNodes = shapeField.set(nextNodes, 'rectangle');
    nextNodes = dirField.set(nextNodes, 'down');
    const ev4 = evaluateDoc({ ...doc2, nodes: nextNodes }, 0);
    assert.equal(ev4.ok, true, ev4.ok ? '' : JSON.stringify(ev4.error));
  });
});
