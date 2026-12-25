import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { commandById } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { parseCoreModelNode } from '../src/schema/nodes';

describe('Sheet -> Form -> Louver command & Inspector (#2535)', () => {
  it('stamps a 3-louver ventilation array on a sheet plate and supports live Inspector edits', () => {
    const louverCmd = commandById('sheet-louver');
    assert.ok(louverCmd && louverCmd.build, 'sheet-louver command must be registered');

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
    const defs = louverCmd.defaults!(ctx);
    const doc2 = louverCmd.build(ctx, defs);
    const louverIdx = doc2.nodes.length - 1;
    const louverNode = doc2.nodes[louverIdx];
    assert.equal(louverNode.kind, 'sheet-louver');
    assert.ok(parseCoreModelNode(louverNode));
    assert.match(featureLabel(louverNode, louverIdx, doc2.nodes), /Louver 24×8×4 × 3/);

    const ev2 = evaluateDoc(doc2, 0);
    assert.equal(ev2.ok, true, ev2.ok ? '' : JSON.stringify(ev2.error));
    assert.equal(ev2.bodies.length, 1);
    assert.ok(ev2.bodies[0].sheet, 'sheet metadata must be preserved');

    // Live Inspector edit: change count to 4 and flip direction to down
    const fields = editFields(doc2.nodes, louverIdx, doc2.parameters);
    const countField = fields.find(f => f.key === 'count');
    const dirField = fields.find(f => f.key === 'direction');
    assert.ok(countField && countField.kind === 'number');
    assert.ok(dirField && dirField.kind === 'choice');
    let nextNodes = countField.set(doc2.nodes, 4);
    nextNodes = dirField.set(nextNodes, 'down');
    const ev3 = evaluateDoc({ ...doc2, nodes: nextNodes }, 0);
    assert.equal(ev3.ok, true);
  });

  it('unfolds stacked louvers with all instance outlines and emits structured form-suppression notes (#5428)', () => {
    const louverCmd = commandById('sheet-louver')!;
    let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] });
    doc = withNode(doc, { kind: 'sheet-base', sketch: 0, thickness: 2, bendRadius: 2, kFactor: 0.44 });
    const ev1 = evaluateDoc(doc, 0);
    assert.equal(ev1.ok, true);
    const topIdx = ev1.bodies[0].mesh.faces.findIndex(f => f.normal[2] > 0.99);
    const ctx = {
      doc,
      bodies: ev1.bodies,
      selection: { bodies: [], faces: [{ body: 0, face: topIdx }], edges: [], sketches: [], planes: [], direct: [] },
      activeSketch: null,
      sketchPlane: null,
    };
    const doc2 = louverCmd.build!(ctx, { ...louverCmd.defaults!(ctx), length: 24, width: 8, height: 4.5, count: 3, spacing: 12 });
    const ev2 = evaluateDoc(doc2, 0);
    assert.equal(ev2.ok, true, ev2.ok ? '' : ev2.error.detail);
    const body = ev2.bodies[0];
    assert.ok(body.flat, 'sheet with stacked louvers must unfold to flat pattern');
    assert.equal(body.flat.forms?.length, 1);
    const form = body.flat.forms![0];
    assert.equal(form.kind, 'louver');
    assert.equal(form.outline.length, 3, 'all 3 stacked louver outlines must be projected onto the flat pattern');
    assert.equal(form.centerline.length, 3, 'all 3 stacked louver centerlines must be projected');
    // Verify exact 12 mm spacing between consecutive louver centerlines in flat pattern coordinates
    const ys = form.centerline.map(seg => (seg.kind === 'line' ? seg.a[1] : 0)).sort((a, b) => a - b);
    assert.ok(Math.abs((ys[1] - ys[0]) - 12) < 1e-6 && Math.abs((ys[2] - ys[1]) - 12) < 1e-6, `unexpected louver spacing: ${ys}`);

    // Verify structured notes & suppression warning
    const formNote = body.notes?.find(n => n.code === 'SHEET_FORM');
    assert.ok(formNote, 'expected structured SHEET_FORM note');
    assert.equal(formNote.params?.count, 3);
    assert.match(formNote.text, /× 3/);
    const suppressedNote = body.notes?.find(n => n.code === 'SHEET_FLAT_FORMS_SUPPRESSED');
    assert.ok(suppressedNote && suppressedNote.warning === true, 'expected warning note explaining form suppression and 3D mass basis');
    assert.equal(suppressedNote.params?.count, 1);
  });
});
