import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { commandById } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { parseCoreModelNode } from '../src/schema/nodes';

describe('Sheet -> Bend -> Gusset command & Inspector (#2652)', () => {
  it('stamps a bend gusset on a sheet-metal L-profile and supports live multi-gusset & profile Inspector edits', () => {
    const cmd = commandById('sheet-gusset');
    assert.ok(cmd && cmd.build, 'sheet-gusset command must be registered');

    const baseDoc = withNode(emptyDoc(), {
      kind: 'sheet-contour',
      path: [[0, 0], [45, 0], [45, 35]],
      side: 'left',
      width: 50,
      thickness: 1.5,
      bendRadius: 2,
      kFactor: 0.44,
    });
    const ev1 = evaluateDoc(baseDoc, 0);
    assert.equal(ev1.ok, true);
    const bendIdx = ev1.bodies[0].mesh.faces.findIndex(f => f.name.includes('bend1.inner'));
    assert.ok(bendIdx >= 0, 'expected cylindrical inner bend face');

    const ctx = {
      doc: baseDoc,
      bodies: ev1.bodies,
      selection: { bodies: [], faces: [{ body: 0, face: bendIdx }], edges: [], sketches: [], planes: [], direct: [] },
      activeSketch: null,
      sketchPlane: null,
    };
    assert.equal(cmd.available(ctx).ok, true);
    const defs = cmd.defaults!(ctx);
    const doc2 = cmd.build(ctx, defs);
    const gIdx = doc2.nodes.length - 1;
    const gNode = doc2.nodes[gIdx];
    assert.equal(gNode.kind, 'sheet-gusset');
    assert.ok(parseCoreModelNode(gNode));
    assert.match(featureLabel(gNode, gIdx, doc2.nodes), /Bend Gusset 7×10/);

    const ev2 = evaluateDoc(doc2, 0);
    assert.equal(ev2.ok, true, ev2.ok ? '' : JSON.stringify(ev2.error));
    assert.ok(ev2.bodies[0].sheet, 'sheet metadata must be preserved');

    // Verify 3D handles include offset, width, leg1
    const handles = cmd.handles!(ctx, defs);
    assert.ok(handles.some(h => h.key === 'offset'));
    assert.ok(handles.some(h => h.key === 'width'));
    assert.ok(handles.some(h => h.key === 'leg1'));

    // Live Inspector edit: 2 flat-back gussets spaced 20 mm apart
    const fields = editFields(doc2.nodes, gIdx, doc2.parameters);
    const profileField = fields.find(f => f.key === 'profile');
    const countField = fields.find(f => f.key === 'count');
    assert.ok(profileField && profileField.kind === 'choice');
    assert.ok(countField && countField.kind === 'number');
    let nextNodes = profileField.set(doc2.nodes, 'flat');
    nextNodes = countField.set(nextNodes, 2);
    assert.match(featureLabel(nextNodes[gIdx], gIdx, nextNodes), /Bend Gusset 7×10 × 2/);
    const ev3 = evaluateDoc({ ...doc2, nodes: nextNodes }, 0);
    assert.equal(ev3.ok, true, ev3.ok ? '' : JSON.stringify(ev3.error));
  });
});
