import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
import { friendly } from '../src/engine/errors';
import { emptyDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { extrudeCommand, thinExtrudeCommand } from '../src/app/profileCommands';
import type { Ctx } from '../src/app/commands';

function bodiesOf(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.hint}`);
  return res.bodies;
}

function ruledSheetDoc(): { doc: StudioDoc; bodies: BodyResult[]; sheetIndex: number } {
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
  assert.ok(sheetIndex >= 0, 'expected an evaluated open surface sheet body');
  return { doc, bodies, sheetIndex };
}

test('#1990 Extrude on a planar face of an open Surface sheet creates a New body instead of failing with Join to body', () => {
  const { doc, bodies, sheetIndex } = ruledSheetDoc();
  const sheet = bodies[sheetIndex];
  const planarFace = sheet.mesh.faces.find(f => f.kind === 'plane');
  assert.ok(planarFace, 'expected planar face on ruled surface');

  const ctx: Ctx = {
    doc,
    bodies,
    selection: { faces: [{ body: sheetIndex, face: planarFace.index }], edges: [], bodies: [] },
  };
  assert.equal(extrudeCommand.available(ctx).ok, true);

  const defaults = extrudeCommand.defaults!(ctx);
  assert.notEqual(defaults.op, 'join', 'must not default to solid Join against an open surface sheet');
  const opField = extrudeCommand.fields(ctx, defaults).find(f => f.key === 'op');
  assert.equal(opField, undefined, 'must not offer Join/Cut against an open surface sheet');

  const nextDoc = extrudeCommand.build!(ctx, { ...defaults, h: 6 });
  const nextBodies = bodiesOf(nextDoc);
  const solids = nextBodies.filter(b => b.topology?.kind === 'solid');
  assert.equal(solids.length, 2, 'original solid + newly extruded solid from the open sheet face');
  assert.ok(nextDoc.nodes.every(n => n.kind !== 'union' && n.kind !== 'difference'), 'must not emit a solid boolean against an open sheet');
});

test('#1990 Thin extrude on a planar face of an open Surface sheet defaults to New body and succeeds', () => {
  const { doc, bodies, sheetIndex } = ruledSheetDoc();
  const sheet = bodies[sheetIndex];
  const planarFace = sheet.mesh.faces.find(f => f.kind === 'plane');
  assert.ok(planarFace, 'expected planar face on ruled surface');

  const ctx: Ctx = {
    doc,
    bodies,
    selection: { faces: [{ body: sheetIndex, face: planarFace.index }], edges: [], bodies: [] },
  };
  assert.equal(thinExtrudeCommand.available(ctx).ok, true);

  const defaults = thinExtrudeCommand.defaults!(ctx);
  assert.equal(defaults.op, 'new', 'thin-extrude on open sheet must default to New body');

  const nextDoc = thinExtrudeCommand.build!(ctx, { ...defaults, h: 6, wallThickness: 2 });
  const nextBodies = bodiesOf(nextDoc);
  assert.ok(nextBodies.filter(b => b.topology?.kind === 'solid').length >= 2);
});

test('#1990 Extrude on a planar face of a solid body still defaults to Join to body', () => {
  const doc = rectanglePart(40, 20, 8);
  const bodies = bodiesOf(doc);
  const top = bodies[0].mesh.faces.findIndex(f => f.name.split('+').includes('n1.top'));
  assert.ok(top >= 0);

  const ctx: Ctx = { doc, bodies, selection: { faces: [{ body: 0, face: top }], edges: [], bodies: [] } };
  const defaults = extrudeCommand.defaults!(ctx);
  assert.equal(defaults.op, 'join');
  assert.ok(extrudeCommand.fields(ctx, defaults).some(f => f.key === 'op'));
});

test('#1990 friendly() translates Extrude to face refusals into actionable titles and hints', () => {
  const cases: Array<[string, RegExp, RegExp]> = [
    [
      '[VALUE] Extrude to face: the target face normal must oppose the extrusion direction.',
      /wrong way/i,
      /normal/i,
    ],
    [
      '[VALUE] Extrude to face: the target must be ahead of the source in the positive extrusion direction.',
      /behind the sketch/i,
      /ahead of the sketch/i,
    ],
    [
      '[VALUE] Extrude to face: the target face must contain the entire projected profile.',
      /extends past the target face/i,
      /footprint/i,
    ],
    [
      '[VALUE] Extrude to face: the target needs a native plane parallel to the sketch.',
      /not parallel/i,
      /parallel/i,
    ],
    [
      '[BAD_REFERENCE] Extrude to face: the target body is missing or suppressed.',
      /cannot use this target/i,
      /missing or suppressed/i,
    ],
  ];

  for (const [message, titleRe, hintRe] of cases) {
    const out = friendly(message, 'VALUE');
    assert.notEqual(out.title, 'The kernel could not build this', `unexpected generic title for ${message}`);
    assert.match(out.title, titleRe);
    assert.match(out.hint, hintRe);
  }
});
