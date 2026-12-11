import assert from 'node:assert/strict';
import test from 'node:test';
import { type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { evaluateDoc } from '../src/engine/evaluate';
import { sheetFlangeCommand, sheetHemCommand, sheetJogCommand } from '../src/app/sheetCommands';

function makeSheetCtx(): Ctx {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] });
  doc = withNode(doc, { kind: 'sheet-base', sketch: 0, thickness: 2, bendRadius: 2, kFactor: 0.5 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length === 1);
  const body = ev.bodies[0];
  const edgeIdx = body.mesh.edges.findIndex(e => e.straight && Math.abs(e.a[2] - 2) < 1e-5 && Math.abs(e.b[2] - 2) < 1e-5 && Math.abs(e.a[0] - 80) < 1e-5 && Math.abs(e.b[0] - 80) < 1e-5);
  assert.ok(edgeIdx >= 0, 'expected straight top right edge');
  return {
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], faces: [], edges: [{ body: 0, edge: edgeIdx }], sketches: [] },
  };
}

test('sheetFlangeCommand, sheetHemCommand, and sheetJogCommand support Direction Down (flip) with flipped 3D handles & Inspector edit (#2346)', () => {
  const ctx = makeSheetCtx();

  for (const [cmd, vals] of [
    [sheetFlangeCommand, { ...sheetFlangeCommand.defaults!(ctx), direction: 'down' }],
    [sheetHemCommand, { ...sheetHemCommand.defaults!(ctx), hemType: 'open', direction: 'down' }],
    [sheetJogCommand, { ...sheetJogCommand.defaults!(ctx), offset: 12, length: 15, direction: 'down' }],
  ] as const) {
    const upHandles = cmd.handles!(ctx, { ...vals, direction: 'up' });
    const downHandles = cmd.handles!(ctx, vals);
    assert.ok(upHandles.length >= 2, `${cmd.id} expected >= 2 handles`);
    assert.equal(downHandles.length, upHandles.length);
    assert.ok(upHandles.some(h => h.at[2] > 2.01), `${cmd.id} up handle should lie above plate`);
    assert.ok(downHandles.some(h => h.at[2] < -0.01), `${cmd.id} down handle should lie below plate`);

    const built = cmd.build!(ctx, vals);
    const node = built.nodes[built.nodes.length - 1] as { flip?: boolean };
    assert.equal(node.flip, true, `${cmd.id} build should emit flip: true for direction=down`);
    const ev = evaluateDoc(built, 1);
    assert.ok(ev.ok, `${cmd.id} flipped evaluate failed: ${ev.ok ? '' : JSON.stringify(ev.error)}`);
    assert.ok(ev.bodies[0].mesh.bounds.min[2] < -1, `${cmd.id} flipped mesh should extend below z=0`);

    const fields = editFields(built.nodes, built.nodes.length - 1, { doc: built });
    const dirField = fields.find(f => f.key === 'direction');
    assert.ok(dirField && dirField.kind === 'choice', `${cmd.id} should expose Direction edit field`);
    assert.equal(dirField.get(built.nodes), 'down');
    const toggled = dirField.set(built.nodes, 'up');
    assert.equal((toggled[toggled.length - 1] as { flip?: boolean }).flip, undefined);
  }
});
