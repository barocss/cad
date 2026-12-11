import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, editFields, type Ctx } from '../src/app.ts';
import { emptyDoc, type StudioDoc } from '../src/doc.ts';
import { featureLabel } from '../src/doc/labels.ts';
import { evaluateDoc } from '../src/engine.ts';
import { readStudioDoc } from '../src/engine/migrate.ts';

function bentLBracketSheetDoc(): StudioDoc {
  const profileCmd = commands.find(c => c.id === 'sheet-profile');
  assert.ok(profileCmd, 'sheet-profile command must exist');
  const ctx0: Ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  return profileCmd.build(ctx0, {
    ...profileCmd.defaults(ctx0),
    shape: 'l',
    a: 60,
    b: 40,
    angle: 90,
    w: 50,
    t: 1.5,
    r: 2,
    k: 0.44,
  });
}

test('Sheet -> Form -> Flat Cut unfolds bent L-bracket, cuts across bend, refolds, round-trips .bcad & edits shape (#2988)', () => {
  const baseDoc = bentLBracketSheetDoc();
  const baseEv = evaluateDoc(baseDoc, 0);
  assert.equal(baseEv.ok, true, baseEv.ok ? '' : baseEv.error.message);
  assert.equal(baseEv.bodies.length, 1);
  const baseBody = baseEv.bodies[0];
  assert.ok(baseBody.sheet, 'expected sheet-metal body');
  assert.ok(baseBody.flat && baseBody.flat.bends.length >= 1, 'expected bent flat pattern');
  const baseMass = baseBody.mass ?? 0;
  assert.ok(baseMass > 0, 'expected positive base sheet mass');

  const cmd = commands.find(c => c.id === 'sheet-flat-cut');
  assert.ok(cmd, 'sheet-flat-cut command must be registered');

  const ctx: Ctx = {
    doc: baseDoc,
    bodies: baseEv.bodies,
    selection: { faces: [], edges: [], bodies: [0] },
  };
  assert.equal(cmd.available(ctx).ok, true);

  // Defaults land right on the first bend line midpoint
  const defaults = cmd.defaults(ctx);
  const bend0 = baseBody.flat.bends[0];
  const bendMidX = Math.round(((bend0.centre[0][0] + bend0.centre[1][0]) / 2) * 2) / 2;
  const bendMidY = Math.round(((bend0.centre[0][1] + bend0.centre[1][1]) / 2) * 2) / 2;
  assert.equal(defaults.u, bendMidX);
  assert.equal(defaults.v, bendMidY);
  assert.equal(defaults.shape, 'circle');

  // Handles for circle, rectangle, and slot
  const circleHandles = cmd.handles?.(ctx, defaults) ?? [];
  assert.equal(circleHandles.length, 2, 'circle flat cut expects center puck + diameter arrow');
  const rectHandles = cmd.handles?.(ctx, { ...defaults, shape: 'rectangle', width: 12, height: 10 }) ?? [];
  assert.equal(rectHandles.length, 3, 'rectangle flat cut expects center puck + width + height arrows');
  const slotHandles = cmd.handles?.(ctx, { ...defaults, shape: 'slot', length: 18, width: 8 }) ?? [];
  assert.equal(slotHandles.length, 3, 'slot flat cut expects center puck + length + width arrows');

  // Build circle flat cut right across the 90° bend
  const cutDoc = cmd.build(ctx, { ...defaults, shape: 'circle', diameter: 12 });
  const cutNode = cutDoc.nodes[1];
  assert.equal(cutNode?.kind, 'sheet-flat-cut');
  assert.match(featureLabel(cutNode, 1, cutDoc.nodes), /Flat cut Ø12 mm/);

  const cutEv = evaluateDoc(cutDoc, 1);
  assert.equal(cutEv.ok, true, cutEv.ok ? '' : cutEv.error.message);
  assert.equal(cutEv.bodies.length, 1);
  const cutMass = cutEv.bodies[0].mass ?? 0;
  assert.ok(cutMass > 0 && cutMass < baseMass - 0.1, `expected cut mass (${cutMass}) < base mass (${baseMass})`);

  // .bcad save & load round-trip
  const loaded = readStudioDoc(JSON.stringify(cutDoc));
  assert.ok('doc' in loaded, 'error' in loaded ? loaded.error : '');
  assert.equal(loaded.doc.nodes[1]?.kind, 'sheet-flat-cut');

  // History edit: switch shape from circle -> stadium slot across the bend
  const fields0 = editFields(cutDoc.nodes, 1, cutDoc.parameters);
  const shapeField = fields0.find(f => f.key === 'shape' && f.kind === 'choice');
  assert.ok(shapeField && shapeField.kind === 'choice');
  const slotNodes = shapeField.set(cutDoc.nodes, 'slot');
  const slotDoc: StudioDoc = { ...cutDoc, nodes: slotNodes };
  assert.match(featureLabel(slotDoc.nodes[1], 1, slotDoc.nodes), /Flat cut slot/);

  const slotEv = evaluateDoc(slotDoc, 2);
  assert.equal(slotEv.ok, true, slotEv.ok ? '' : slotEv.error.message);
  const slotMass = slotEv.bodies[0].mass ?? 0;
  assert.ok(slotMass > 0 && slotMass < baseMass - 0.1, `expected slot cut mass (${slotMass}) < base mass (${baseMass})`);
});
