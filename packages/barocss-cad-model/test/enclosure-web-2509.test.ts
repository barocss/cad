import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { commandById } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { featureLabel } from '../src/doc/labels';
import { parseCoreModelNode } from '../src/schema/nodes';

describe('Plastic -> Enclosure -> Web command & Inspector (#2509)', () => {
  it('builds a grid stiffening web inside a shelled enclosure and supports live Inspector edits', () => {
    const boxCmd = commandById('box')!;
    const shellCmd = commandById('shell')!;
    const webCmd = commandById('web')!;
    assert.ok(webCmd && webCmd.build, 'web command must be registered');

    // 1. Box 60 x 40 x 20
    const doc1 = boxCmd.build!({
      doc: emptyDoc(),
      bodies: [],
      selection: { bodies: [], faces: [], edges: [], sketches: [], planes: [], direct: [] },
      activeSketch: null,
      sketchPlane: null,
    }, { w: 60, d: 40, h: 20, x: 0, y: 0, z: 0 });
    const ev1 = evaluateDoc(doc1, 0);
    assert.equal(ev1.ok, true);
    const topIdx = ev1.bodies[0].mesh.faces.findIndex(f => f.normal[2] > 0.99);
    assert.ok(topIdx >= 0);

    // 2. Shell open top (thickness 2 mm)
    const doc2 = shellCmd.build!({
      doc: doc1,
      bodies: ev1.bodies,
      selection: { bodies: [], faces: [{ body: 0, face: topIdx }], edges: [], sketches: [], planes: [], direct: [] },
      activeSketch: null,
      sketchPlane: null,
    }, { t: 2 });
    const ev2 = evaluateDoc(doc2, 0);
    assert.equal(ev2.ok, true);
    const shellVol = ev2.bodies[0].volume;

    // Pick interior floor face (normal +Z, centroid z ~ 2)
    const floorIdx = ev2.bodies[0].mesh.faces.findIndex(f => f.normal[2] > 0.99 && Math.abs(f.centroid[2] - 2) < 0.2);
    assert.ok(floorIdx >= 0, 'expected interior floor face');

    // 3. Apply Web (2x2 Grid, ribThickness 1.6, height 10)
    const doc3 = webCmd.build!({
      doc: doc2,
      bodies: ev2.bodies,
      selection: { bodies: [], faces: [{ body: 0, face: floorIdx }], edges: [], sketches: [], planes: [], direct: [] },
      activeSketch: null,
      sketchPlane: null,
    }, { pattern: 'grid', rows: 2, columns: 2, ribThickness: 1.6, height: 10, draft: 0, margin: 0, angle: 0 });

    const webIndex = doc3.nodes.length - 1;
    const webNode = doc3.nodes[webIndex];
    assert.equal(webNode.kind, 'web');
    assert.ok(parseCoreModelNode(webNode));
    assert.match(featureLabel(webNode, webIndex, doc3.nodes), /Web \(grid\)/);

    const ev3 = evaluateDoc(doc3, 0);
    assert.equal(ev3.ok, true);
    assert.equal(ev3.bodies.length, 1);
    assert.ok(ev3.bodies[0].volume > shellVol + 1500, 'grid web should add stiffening rib volume');

    // 4. Live Inspector edit -> switch to Cross (+) with 2° draft
    const fields = editFields(doc3.nodes, webIndex, doc3.parameters);
    const patField = fields.find(f => f.key === 'pattern');
    const draftField = fields.find(f => f.key === 'draft');
    assert.ok(patField && patField.kind === 'choice');
    assert.ok(draftField && draftField.kind === 'number');
    let nextNodes = patField.set(doc3.nodes, 'cross');
    nextNodes = draftField.set(nextNodes, 2);
    const ev4 = evaluateDoc({ ...doc3, nodes: nextNodes }, 0);
    assert.equal(ev4.ok, true);
    assert.ok(ev4.bodies[0].volume > shellVol + 800);
  });
});
