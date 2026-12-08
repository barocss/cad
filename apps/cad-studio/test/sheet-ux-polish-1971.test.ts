import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { starterDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { commands, type Ctx } from '@barocss/cad-model/app';
import { classifyCommandPrereq } from '../src/app/commandPrereq.ts';

const inspectorSrc = readFileSync(resolve(process.cwd(), 'src/ui/SelectionInspector.tsx'), 'utf8');

function makeStarterCtx(): Ctx {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 0);
  assert.ok(ev.ok);
  return { doc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [] } };
}

test('#1971 Sheet Bead, Perforate, and Path Flange classify accurately instead of generic Sk', () => {
  const ctx = makeStarterCtx();
  const bead = commands.find(c => c.id === 'sheet-bead');
  const perforate = commands.find(c => c.id === 'sheet-perforate');
  const pathFlange = commands.find(c => c.id === 'sheet-path-flange');
  const plate = commands.find(c => c.id === 'sheet-plate');
  assert.ok(bead && perforate && pathFlange && plate);

  const beadAvail = bead.available(ctx);
  assert.equal(beadAvail.ok, false);
  const beadPrereq = classifyCommandPrereq(beadAvail.reason);
  assert.equal(beadPrereq.badge, 'Face');
  assert.equal(beadPrereq.pill, 'Requires: Sheet face');
  assert.equal(beadPrereq.action, 'pick');

  const perfAvail = perforate.available(ctx);
  assert.equal(perfAvail.ok, false);
  const perfPrereq = classifyCommandPrereq(perfAvail.reason);
  assert.equal(perfPrereq.badge, 'Face');
  assert.equal(perfPrereq.pill, 'Requires: Sheet face');
  assert.equal(perfPrereq.action, 'pick');

  const pfAvail = pathFlange.available(ctx);
  assert.equal(pfAvail.ok, false);
  const pfPrereq = classifyCommandPrereq(pfAvail.reason);
  assert.equal(pfPrereq.badge, 'Ed/Sk');
  assert.equal(pfPrereq.pill, 'Requires: Edge or Sketch');
  assert.equal(pfPrereq.action, 'pick');

  // Sheet plate still requires a Sketch
  const plateAvail = plate.available(ctx);
  assert.equal(plateAvail.ok, false);
  assert.equal(classifyCommandPrereq(plateAvail.reason).badge, 'Sk');
});

test('#1971 SelectionInspector collapses multi-line sheet notes inside details while keeping non-sheet notes visible', () => {
  assert.match(inspectorSrc, /<details className="body-inertia" data-sheet-notes/);
  assert.match(inspectorSrc, /<summary>Sheet &amp; bend notes \(\{b\.notes\.length\}\)<\/summary>/);
});
