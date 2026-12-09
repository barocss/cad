import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { subdPrimitiveHistoryEdit } from '../src/app/subdPrimitiveEdit';
import { emptyDoc } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { startSession, validationOf } from '../src/subd/cageEdit';

test('subd-plane primitive creates a valid open subdivided quad patch and supports history edit (#2465)', () => {
  const cmd = commands.find(c => c.id === 'subd-plane');
  assert.ok(cmd, 'subd-plane command must be registered');

  const ctx: Ctx = { doc: emptyDoc(), bodies: [], selection: { bodies: [], faces: [], edges: [], sketches: [] } };
  const defaults = cmd.defaults!(ctx);
  const doc = cmd.build!(ctx, defaults);
  assert.equal(doc.nodes.length, 1);
  const node = doc.nodes[0];
  assert.equal(node.kind, 'subd');
  assert.equal(node.cage.faces.length, 16); // 4 x 4 quads

  // Check cage topology: valid manifold open sheet with 16 boundary edges
  const session = startSession(0, node.cage);
  const v = validationOf(session);
  assert.equal(v.valid, true);
  assert.equal(v.boundaryEdges.length, 16);

  // Evaluates cleanly to an open SubD sheet body in CAD Studio
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok, ev.ok ? '' : JSON.stringify(ev.error));
  assert.equal(ev.bodies.length, 1);
  assert.equal(ev.bodies[0].topology?.kind, 'sheet');

  // Supports parametric history editing (nx=6, ny=3 -> 18 quads)
  const edit = subdPrimitiveHistoryEdit(doc, 0);
  assert.ok(edit, 'subd-plane should support parametric history editing');
  const editedDoc = edit.build!({ doc, bodies: ev.bodies, selection: ctx.selection }, { ...defaults, w: 80, d: 50, nx: 6, ny: 3 });
  assert.equal(editedDoc.nodes[0].kind, 'subd');
  assert.equal(editedDoc.nodes[0].cage.faces.length, 18);
});
