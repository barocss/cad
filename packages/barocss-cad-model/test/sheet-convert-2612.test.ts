import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { commandById } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { parseCoreModelNode } from '../src/schema/nodes';

describe('Sheet -> Base -> Convert to Sheet Metal command & Inspector (#2612)', () => {
  it('converts a plain solid plate into Sheet Metal, unlocks Flange & Dimple, and supports live Inspector edits', () => {
    const convertCmd = commandById('sheet-convert');
    const dimpleCmd = commandById('sheet-dimple');
    assert.ok(convertCmd && convertCmd.build, 'sheet-convert command must be registered');
    assert.ok(dimpleCmd && dimpleCmd.build, 'sheet-dimple command must be registered');

    let baseDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] });
    baseDoc = withNode(baseDoc, { kind: 'extrude', sketch: 0, height: 2 });
    const ev1 = evaluateDoc(baseDoc, 0);
    assert.equal(ev1.ok, true);
    assert.equal(ev1.bodies[0].sheet, undefined, 'extruded plate starts as ordinary solid');

    const topIdx = ev1.bodies[0].mesh.faces.findIndex(f => f.normal[2] > 0.99);
    assert.ok(topIdx >= 0, 'expected top planar face');

    const ctx = {
      doc: baseDoc,
      bodies: ev1.bodies,
      selection: { bodies: [], faces: [{ body: 0, face: topIdx }], edges: [], sketches: [], planes: [], direct: [] },
      activeSketch: null,
      sketchPlane: null,
    };
    assert.equal(convertCmd.available(ctx).ok, true);
    const defs = convertCmd.defaults!(ctx);
    assert.equal(defs.r, 2);

    const doc2 = convertCmd.build(ctx, defs);
    const convIdx = doc2.nodes.length - 1;
    const convNode = doc2.nodes[convIdx];
    assert.equal(convNode.kind, 'sheet-convert');
    assert.ok(parseCoreModelNode(convNode));
    assert.match(featureLabel(convNode, convIdx, doc2.nodes), /Convert to Sheet · R2/);

    const ev2 = evaluateDoc(doc2, 0);
    assert.equal(ev2.ok, true, ev2.ok ? '' : JSON.stringify(ev2.error));
    assert.ok(ev2.bodies[0].sheet, 'converted body must carry sheet metadata');
    assert.equal(ev2.bodies[0].sheet.thickness, 2);

    // Immediately run Sheet -> Form -> Dimple on the converted body!
    const topIdx2 = ev2.bodies[0].mesh.faces.findIndex(f => f.normal[2] > 0.99);
    const ctx2 = {
      doc: doc2,
      bodies: ev2.bodies,
      selection: { bodies: [], faces: [{ body: 0, face: topIdx2 }], edges: [], sketches: [], planes: [], direct: [] },
      activeSketch: null,
      sketchPlane: null,
    };
    assert.equal(dimpleCmd.available(ctx2).ok, true, 'Sheet -> Form -> Dimple must unlock on converted solid');
    const doc3 = dimpleCmd.build(ctx2, dimpleCmd.defaults!(ctx2));
    const ev3 = evaluateDoc(doc3, 0);
    assert.equal(ev3.ok, true, ev3.ok ? '' : JSON.stringify(ev3.error));

    // Live Inspector edit on sheet-convert: update bendRadius and kFactor
    const fields = editFields(doc2.nodes, convIdx, doc2.parameters);
    const rField = fields.find(f => f.key === 'bendRadius');
    const kField = fields.find(f => f.key === 'kFactor');
    assert.ok(rField && rField.kind === 'number');
    assert.ok(kField && kField.kind === 'number');
    let nextNodes = rField.set(doc2.nodes, 3);
    nextNodes = kField.set(nextNodes, 0.42);
    const ev4 = evaluateDoc({ ...doc2, nodes: nextNodes }, 0);
    assert.equal(ev4.ok, true);
    assert.equal(ev4.bodies[0].sheet?.bendRadius, 3);
    assert.equal(ev4.bodies[0].sheet?.kFactor, 0.42);
  });
});
