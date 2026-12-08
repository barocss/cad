import assert from 'node:assert/strict';
import test from 'node:test';
import { starterDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { commands, type Ctx } from '@barocss/cad-model/app';
import { classifyCommandPrereq } from '../src/app/commandPrereq.ts';

function findCommand(id: string) {
  const cmd = commands.find(c => c.id === id);
  assert.ok(cmd, `command ${id} must exist`);
  return cmd;
}

test('#1949 End-to-end Surface pipeline: Ruled -> Extend (linear default) -> Trim (auto-centered) -> Thicken -> watertight Solid', () => {
  let doc = starterDoc();
  let ev = evaluateDoc(doc, 0);
  assert.ok(ev.ok);

  const ruledCmd = findCommand('ruled-surface');
  const extendCmd = findCommand('extend-surface');
  const trimCmd = findCommand('trim-surface');
  const thickenCmd = findCommand('thicken');
  const sewCmd = findCommand('sew');

  // 1. Ruled prerequisite badge is Edge (not Surf), and Thicken/Sew hints are distinct
  const emptyCtx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [] } };
  const ruledAvailEmpty = ruledCmd.available(emptyCtx);
  assert.equal(ruledAvailEmpty.ok, false);
  assert.equal(classifyCommandPrereq(ruledAvailEmpty.reason).badge, 'Edge');
  assert.notEqual(thickenCmd.hint, sewCmd.hint);
  assert.match(thickenCmd.hint ?? '', /thickness|solid/i);
  assert.match(sewCmd.hint ?? '', /stitch|join/i);

  // 2. Create a Ruled surface off face 0 of the starter box
  const faceCtx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [{ body: 0, face: 0 }], edges: [], bodies: [] } };
  assert.equal(ruledCmd.available(faceCtx).ok, true);
  doc = ruledCmd.build!(faceCtx, ruledCmd.defaults!(faceCtx));
  ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok, `Ruled surface failed: ${ev.ok ? '' : ev.error}`);
  const sheetIdx = ev.bodies.findIndex(b => b.topology?.kind === 'sheet');
  assert.ok(sheetIdx >= 0, 'Ruled surface must produce an open sheet body');

  // 3. Selecting the open sheet body unlocks Extend, Trim, AND Thicken
  const sheetCtx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [sheetIdx] } };
  assert.equal(extendCmd.available(sheetCtx).ok, true, 'Extend must unlock on open sheet');
  assert.equal(trimCmd.available(sheetCtx).ok, true, 'Trim must unlock on open sheet');
  assert.equal(thickenCmd.available(sheetCtx).ok, true, 'Thicken must unlock on open sheet');

  // 4. Extend defaults to linear (G1) and succeeds out-of-the-box
  const extendDefaults = extendCmd.defaults!(sheetCtx);
  assert.equal(extendDefaults.mode, 'linear');
  doc = extendCmd.build!(sheetCtx, extendDefaults);
  ev = evaluateDoc(doc, 2);
  assert.ok(ev.ok, `Extend surface failed: ${ev.ok ? '' : ev.error}`);
  const extSheetIdx = ev.bodies.findIndex(b => b.topology?.kind === 'sheet');
  assert.ok(extSheetIdx >= 0);

  // 5. Trim auto-centers its default cut plane on the sheet and succeeds out-of-the-box
  const extCtx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [extSheetIdx] } };
  const trimDefaults = trimCmd.defaults!(extCtx);
  doc = trimCmd.build!(extCtx, trimDefaults);
  ev = evaluateDoc(doc, 3);
  assert.ok(ev.ok, `Trim surface with auto-centered defaults failed: ${ev.ok ? '' : ev.error}`);
  const trimmedSheetIdx = ev.bodies.findIndex(b => b.topology?.kind === 'sheet');
  assert.ok(trimmedSheetIdx >= 0, 'Trimmed result must remain a valid open sheet');

  // 6. Thicken turns the open sheet body into a watertight Solid with positive volume
  const trimCtx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [trimmedSheetIdx] } };
  assert.equal(thickenCmd.available(trimCtx).ok, true);
  doc = thickenCmd.build!(trimCtx, { ...thickenCmd.defaults!(trimCtx), t: 2 });
  ev = evaluateDoc(doc, 4);
  assert.ok(ev.ok, `Thicken sheet body failed: ${ev.ok ? '' : ev.error}`);
  assert.equal(ev.bodies.filter(b => b.topology?.kind === 'sheet').length, 0, 'Thicken must consume the open sheet body');
  assert.equal(ev.bodies.length, 2, 'Starter box + thickened solid body');
  const thickenedSolid = ev.bodies[1];
  assert.equal(thickenedSolid.topology?.kind, 'solid', 'Thickened sheet must be a closed solid');
  assert.ok((thickenedSolid.volume ?? 0) > 0, `Thickened solid must have positive volume, got ${thickenedSolid.volume}`);
});
