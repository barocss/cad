import assert from 'node:assert/strict';
import test from 'node:test';
import { starterDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { commands, type Ctx } from '@barocss/cad-model/app';
import { awaitingBandSurfaceSides, missingCommandField } from '../src/app/commandState.ts';

function findCommand(id: string) {
  const cmd = commands.find(c => c.id === id);
  assert.ok(cmd, `command ${id} must exist`);
  return cmd;
}

test('#1952 Surface emboss optional Name field does not trigger missing-field error on open', () => {
  const emboss = findCommand('surface-emboss');
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 0);
  assert.ok(ev.ok);
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [{ body: 0, face: 0 }], edges: [], bodies: [] } };
  const defaults = emboss.defaults!(ctx);
  const fields = emboss.fields!(ctx, defaults);
  assert.equal(missingCommandField(fields, defaults), undefined, 'empty optional Name must not fail validation');
  // Over-length optional text still fails
  assert.equal(missingCommandField(fields, { ...defaults, name: 'x'.repeat(80) })?.key, 'name');
  // Required text field still fails when empty
  assert.equal(missingCommandField([{ key: 'text', label: 'Text', kind: 'text', maxLength: 32 }], { text: '' })?.key, 'text');
});

test('#1952 Band surface enters calm input state while Side B has not been picked', () => {
  assert.equal(awaitingBandSurfaceSides('band-surface', { a: 'n0:e1', b: '' }), true);
  assert.equal(awaitingBandSurfaceSides('band-surface', { a: '', b: '' }), true);
  assert.equal(awaitingBandSurfaceSides('band-surface', { a: 'n0:e1', b: 'n0:e2' }), false);
  assert.equal(awaitingBandSurfaceSides('extrude', { a: '', b: '' }), false);
});

test('#1952 Mesh Hollow and Split Bed support single selected body inside multi-body parts', () => {
  // Build a 2-body document (starter box + second box shifted +120mm along X)
  let doc = starterDoc();
  let ev = evaluateDoc(doc, 0);
  assert.ok(ev.ok);
  const boxCmd = findCommand('box');
  const baseCtx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [] } };
  doc = boxCmd.build!(baseCtx, { ...boxCmd.defaults!(baseCtx), w: 40, d: 40, h: 40, cx: 120, cy: 0, cz: 0 });
  ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);
  assert.equal(ev.bodies.length, 2);

  const hollow = findCommand('hollow');
  const splitBed = findCommand('split-bed');

  // Empty selection on 2-body part asks to select one body
  const emptyCtx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [] } };
  const hollowEmpty = hollow.available(emptyCtx);
  assert.equal(hollowEmpty.ok, false);
  assert.match(hollowEmpty.reason, /Select one solid body/);
  const splitEmpty = splitBed.available(emptyCtx);
  assert.equal(splitEmpty.ok, false);
  assert.match(splitEmpty.reason, /Select one solid body/);

  // Selecting body 1 unlocks both Hollow and Split Bed, and Hollow builds cleanly on body 1!
  const oneSelectedCtx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [1] } };
  assert.equal(hollow.available(oneSelectedCtx).ok, true, 'Hollow must unlock when 1 body is selected in a multi-body part');
  assert.equal(splitBed.available(oneSelectedCtx).ok, true, 'Split Bed must unlock when 1 body is selected in a multi-body part');

  const hollowedDoc = hollow.build!(oneSelectedCtx, { t: 2, h: 1, drain: 4 });
  const hollowedEv = evaluateDoc(hollowedDoc, 2);
  assert.ok(hollowedEv.ok, `Hollow on selected body in multi-body part failed: ${hollowedEv.ok ? '' : hollowedEv.error}`);
  assert.equal(hollowedEv.bodies.length, 2, 'Other body must be preserved untouched');
});
