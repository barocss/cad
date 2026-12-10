import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc, withNode } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';

const EMPTY_SEL = { bodies: [], faces: [], edges: [], sketches: [], planes: [], axes: [], points: [], direct: [] };

test('Frames -> Connections -> Mounting Lug builds separate single ear & clevis bracket with 3D handles & live Inspector (#2801)', () => {
  const cmd = commands.find(c => c.id === 'frame-lug');
  assert.ok(cmd, 'frame-lug command registered');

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

  const topFaceIdx = baseEval.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
  assert.ok(topFaceIdx >= 0, 'member must have +Z planar end face');

  const ctx: Ctx = {
    doc,
    bodies: baseEval.bodies,
    sketches: baseEval.sketches,
    selection: { ...EMPTY_SEL, faces: [{ body: 0, face: topFaceIdx }] },
    pick: [0, 0, 120],
  };

  assert.equal(cmd.available(ctx).ok, true);
  const defs = cmd.defaults(ctx);
  assert.equal(defs.style, 'single');
  assert.equal(defs.x, 0);
  assert.equal(defs.y, 0);
  const handles = cmd.handles?.(ctx, defs) ?? [];
  assert.deepEqual(handles.map(h => h.key), ['x', 'height', 'width', 'holeDiameter']);

  // Separate weldment body: column + lug = 2 bodies.
  const builtDoc = cmd.build(ctx, { ...defs, style: 'single', width: 24, height: 20, thickness: 6, holeDiameter: 10 });
  const builtEval = evaluateDoc(builtDoc);
  assert.equal(builtEval.error, undefined);
  assert.equal(builtEval.bodies.length, 2, 'separate weldment lug keeps member and adds lug body');

  // Round-trip save/load via schema/migrate.
  const reopened = readStudioDoc(JSON.stringify(builtDoc));
  assert.ok('doc' in reopened, 'round-trip readStudioDoc succeeds');

  // Live History Inspector upgrade to twin clevis bracket.
  const idx = builtDoc.nodes.length - 1;
  const fields = editFields(builtDoc.nodes, idx, builtDoc.parameters);
  const styleField = fields.find(f => f.key === 'style');
  assert.ok(styleField && styleField.kind === 'choice');
  const nextNodes = styleField.set(builtDoc.nodes, 'clevis');
  const clevisEval = evaluateDoc({ ...builtDoc, nodes: nextNodes });
  assert.equal(clevisEval.error, undefined);
  assert.equal(clevisEval.bodies.length, 2);
});
