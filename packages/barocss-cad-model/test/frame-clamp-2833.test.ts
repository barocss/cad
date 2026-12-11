import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';

const EMPTY_SEL = { bodies: [], faces: [], edges: [], sketches: [], planes: [], axes: [], points: [], direct: [] };

function makePlateCtx(): Ctx {
  let doc = emptyDoc('Clamp test');
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-50, -30], max: [50, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 6 });
  const ev = evaluateDoc(doc);
  assert.equal(ev.error, undefined);
  const topFaceIdx = ev.bodies[0].mesh.faces.findIndex(f => f.normal[2] > 0.9);
  assert.ok(topFaceIdx >= 0);
  return {
    doc,
    bodies: ev.bodies,
    sketches: [],
    selection: { ...EMPTY_SEL, faces: [{ body: 0, face: topFaceIdx }] },
  };
}

test('Frames -> Connections -> Tube Clamp builds DIN 3567 U-strap with 4 3D handles & live P-clip edit (#2833)', () => {
  const cmd = commands.find(c => c.id === 'frame-clamp');
  assert.ok(cmd, 'frame-clamp command should be registered');
  const ctx = makePlateCtx();
  assert.equal(cmd.available(ctx).ok, true);

  const vals = cmd.defaults(ctx);
  const handles = cmd.handles?.(ctx, vals) ?? [];
  assert.deepEqual(handles.map(h => h.key), ['x', 'tubeDiameter', 'bandWidth', 'earLength']);

  const builtDoc = cmd.build(ctx, vals);
  const node = builtDoc.nodes[builtDoc.nodes.length - 1];
  assert.equal(node.kind, 'frame-clamp');

  const reopened = readStudioDoc(JSON.stringify(builtDoc));
  assert.ok('doc' in reopened, 'round-trip readStudioDoc succeeds');

  const ev = evaluateDoc(builtDoc);
  assert.equal(ev.error, undefined, `evaluateDoc failed: ${ev.error?.message}`);
  assert.equal(ev.bodies.length, 2, 'separate weldment clamp adds a second body');

  // Edit live via History Inspector to single-ear P-clip rotated 30° with 4 mm standoff.
  const idx = builtDoc.nodes.length - 1;
  let nodes = builtDoc.nodes;
  const styleField = editFields(nodes, idx).find(f => f.key === 'style');
  assert.ok(styleField && styleField.kind === 'choice');
  nodes = styleField.set(nodes, 'p-clip');

  const standField = editFields(nodes, idx).find(f => f.key === 'standoff');
  assert.ok(standField && standField.kind === 'number');
  nodes = standField.set(nodes, 4);

  const angleField = editFields(nodes, idx).find(f => f.key === 'angle');
  assert.ok(angleField && angleField.kind === 'number');
  nodes = angleField.set(nodes, 30);

  const evEdited = evaluateDoc({ ...builtDoc, nodes });
  assert.equal(evEdited.error, undefined, `edited frame-clamp failed: ${evEdited.error?.message}`);
  assert.equal(evEdited.bodies.length, 2);
});
