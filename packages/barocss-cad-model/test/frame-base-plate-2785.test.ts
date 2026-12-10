import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc, withNode } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';

const EMPTY_SEL = { bodies: [], faces: [], edges: [], sketches: [], planes: [], axes: [], points: [], direct: [] };

test('Frames -> Connections -> Base Plate creates bolted mounting foot with 4 handles & live Inspector (#2785)', () => {
  const cmd = commands.find(c => c.id === 'frame-base-plate');
  assert.ok(cmd, 'frame-base-plate command must be registered');

  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'frame-member',
    start: [0, 0, 0],
    end: [0, 0, 120],
    section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 4 },
  });
  const baseEval = evaluateDoc(doc);
  assert.equal(baseEval.error, undefined);
  assert.equal(baseEval.bodies.length, 1);

  const bottomFaceIdx = baseEval.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] < -0.99);
  assert.ok(bottomFaceIdx >= 0, 'vertical frame member must have a -Z start end face');

  const ctx: Ctx = {
    doc,
    bodies: baseEval.bodies,
    sketches: baseEval.sketches,
    selection: { ...EMPTY_SEL, faces: [{ body: 0, face: bottomFaceIdx }] },
    pick: [0, 0, 0],
  };

  assert.equal(cmd.available(ctx).ok, true);
  const defaults = cmd.defaults(ctx);
  const handles = cmd.handles?.(ctx, defaults) ?? [];
  assert.deepEqual(handles.map(h => h.key), ['x', 'thickness', 'width', 'length']);

  // Separate weldment base plate keeps BOTH the structural column and the bolted footplate (2 bodies).
  const sepDoc = cmd.build(ctx, { ...defaults, width: 90, length: 90, thickness: 8, cornerRadius: 6, boltPattern: '4-bolt', boltHoleDiameter: 10, boltMargin: 14, result: 'separate' });
  const sepEval = evaluateDoc(sepDoc);
  assert.equal(sepEval.error, undefined);
  assert.equal(sepEval.bodies.length, 2, 'separate weldment base plate must preserve the column body');

  // Live edit in Inspector: switch to 2-bolt flange + 12 mm thickness
  const nodeIndex = sepDoc.nodes.length - 1;
  const fields = editFields(sepDoc.nodes, nodeIndex, sepDoc.parameters);
  const boltField = fields.find(f => f.key === 'boltPattern');
  assert.ok(boltField && boltField.kind === 'choice', 'boltPattern choice edit field must exist');
  let nextNodes = boltField.set(sepDoc.nodes, '2-bolt');
  const thickField = fields.find(f => f.key === 'thickness');
  assert.ok(thickField && thickField.kind === 'number', 'thickness edit field must exist');
  nextNodes = thickField.set(nextNodes, 12);
  const editedEval = evaluateDoc({ ...sepDoc, nodes: nextNodes });
  assert.equal(editedEval.error, undefined);
  assert.equal(editedEval.bodies.length, 2);

  // Also test monolithic join union (1 fused body)
  const joinDoc = cmd.build(ctx, { ...defaults, width: 85, length: 85, thickness: 8, cornerRadius: 5, boltPattern: '4-bolt', boltHoleDiameter: 10, boltMargin: 14, result: 'join' });
  const joinEval = evaluateDoc(joinDoc);
  assert.equal(joinEval.error, undefined);
  assert.equal(joinEval.bodies.length, 1, 'join mode must fuse base plate with structural column');
});
