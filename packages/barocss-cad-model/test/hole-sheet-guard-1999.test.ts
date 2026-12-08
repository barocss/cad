import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
import { emptyDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { commands, type Ctx } from '../src/app/commands';

function bodiesOf(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.hint}`);
  return res.bodies;
}

const holeCmd = commands.find(c => c.id === 'hole')!;

test('#1999 Hole refuses planar faces on open Surface sheets instead of failing in boolean evaluation', () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, {
    kind: 'ruled-surface',
    version: 1,
    parent: { node: 1, side: 'solid' },
    edges: ['n1.side0|n1.top'],
    length: 12,
    draftAngle: 0,
  });

  const bodies = bodiesOf(doc);
  const sheetIndex = bodies.findIndex(b => b.topology?.kind === 'sheet');
  assert.ok(sheetIndex >= 0, 'expected open surface sheet body');
  const planarFace = bodies[sheetIndex].mesh.faces.find(f => f.kind === 'plane');
  assert.ok(planarFace, 'expected planar face on ruled surface');

  const ctx: Ctx = {
    doc,
    bodies,
    selection: { faces: [{ body: sheetIndex, face: planarFace.index }], edges: [], bodies: [] },
  };
  const avail = holeCmd.available(ctx);
  assert.equal(avail.ok, false);
  assert.match(avail.reason, /open surfaces cannot be drilled/i);
});

test('#1999 Hole still accepts cardinal flat faces on solid bodies', () => {
  const doc = rectanglePart(40, 20, 10);
  const bodies = bodiesOf(doc);
  const top = bodies[0].mesh.faces.findIndex(f => f.name.split('+').includes('n1.top'));
  assert.ok(top >= 0);

  const ctx: Ctx = { doc, bodies, selection: { faces: [{ body: 0, face: top }], edges: [], bodies: [] } };
  assert.equal(holeCmd.available(ctx).ok, true);
});
