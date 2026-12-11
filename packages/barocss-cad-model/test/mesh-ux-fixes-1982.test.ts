import test from 'node:test';
import assert from 'node:assert/strict';
import { commandById, type Ctx } from '../src/app/commands';
import { rectanglePart, starterDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

test('#1982 split-bed exposes Printer selector and auto-selects a printer whose bed the part exceeds when doc.printer is unset', () => {
  const doc = rectanglePart(180, 40, 20);
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);
  const cmd = commandById('split-bed')!;
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [] } };

  const fields = cmd.fields!(ctx);
  const printerField = fields.find(f => f.key === 'printer');
  assert.ok(printerField && printerField.kind === 'choice' && printerField.options.length > 0);

  const defaults = cmd.defaults!(ctx);
  assert.equal(typeof defaults.printer, 'string');
  assert.ok(String(defaults.printer).length > 0, 'should auto-select a printer profile when doc.printer is unset');

  // Building with defaults succeeds without [NO_PRINTER] and splits the 180 mm box into pieces.
  const built = cmd.build!(ctx, defaults);
  assert.equal(built.printer, defaults.printer);
  const splitEv = evaluateDoc(built, 2);
  assert.ok(splitEv.ok, splitEv.ok ? '' : `${splitEv.error.title}: ${splitEv.error.hint}`);
  assert.ok(splitEv.bodies.length >= 2, `expected >= 2 split pieces, got ${splitEv.bodies.length}`);
});

test('#1982 cell-grid ignores unrelated document sketches when selection.sketches is empty, and allows switching Region when a sketch is selected', () => {
  let doc: StudioDoc = rectanglePart(60, 40, 10);
  // Add an unrelated small sketch (like a Fit Section sketch) that is NOT selected.
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [2, 2] });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);
  const topIndex = ev.bodies[0].mesh.faces.findIndex(f => f.name === 'n1.top');
  assert.ok(topIndex >= 0);

  const cmd = commandById('cell-grid')!;

  // 1) Face selected ONLY (selection.sketches is empty): must NOT hijack the unrelated sketch!
  const faceOnlyCtx: Ctx = {
    doc,
    bodies: ev.bodies,
    selection: { faces: [{ body: 0, face: topIndex }], edges: [], bodies: [], sketches: [] },
  };
  const faceDefaults = cmd.defaults!(faceOnlyCtx);
  assert.equal(faceDefaults.boundary, 'face');
  assert.equal(cmd.steps!(faceOnlyCtx, faceDefaults).some(s => s.label === 'Outline'), false);
  const faceBuilt = cmd.build!(faceOnlyCtx, faceDefaults);
  const faceNode = faceBuilt.nodes.at(-1);
  assert.equal(faceNode?.kind, 'cell-grid');
  assert.equal('sketch' in faceNode! ? faceNode.sketch : undefined, undefined);
  const faceEv = evaluateDoc(faceBuilt, 2);
  assert.ok(faceEv.ok, faceEv.ok ? '' : `${faceEv.error.title}: ${faceEv.error.hint}`);

  // 2) Face + Sketch explicitly selected: defaults to 'sketch' outline, but Region stays visible to switch back to 'face'.
  const withSketchCtx: Ctx = {
    doc,
    bodies: ev.bodies,
    selection: { faces: [{ body: 0, face: topIndex }], edges: [], bodies: [], sketches: [2] },
  };
  const sketchDefaults = cmd.defaults!(withSketchCtx);
  assert.equal(sketchDefaults.boundary, 'sketch');
  const regionField = cmd.fields!(withSketchCtx, sketchDefaults).find(f => f.key === 'boundary');
  assert.ok(regionField && regionField.kind === 'choice');
  assert.deepEqual(regionField.options.map(o => o.value), ['sketch', 'face', 'rectangle', 'circle']);

  const overridden = cmd.build!(withSketchCtx, { ...sketchDefaults, boundary: 'face' });
  const overriddenNode = overridden.nodes.at(-1);
  assert.equal(overriddenNode?.kind, 'cell-grid');
  assert.equal('sketch' in overriddenNode! ? overriddenNode.sketch : undefined, undefined);
});

test('#2170 split-bed defaults auto-fit thin 8 mm starter Bracket-01 without NO_ROOM refusal', () => {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length === 1);
  const cmd = commandById('split-bed')!;
  const ctx: Ctx = {
    doc,
    bodies: ev.bodies,
    selection: { faces: [], edges: [], bodies: [0] },
    printers: [{ id: 'tiny-60', label: 'Tiny 60', process: 'fdm-pla', buildVolume: [60, 60, 60] }],
  };
  const defaults = cmd.defaults!(ctx);
  assert.equal(defaults.printer, 'tiny-60');
  assert.ok(Number(defaults.d) < 6, `expected thin-part Pin Ø < 6 mm, got ${defaults.d}`);
  assert.ok(Number(defaults.wall) < 2, `expected thin-part Wall < 2 mm, got ${defaults.wall}`);
  const built = cmd.build!(ctx, defaults);
  const splitEv = evaluateDoc(built, 2);
  assert.ok(splitEv.ok, splitEv.ok ? '' : `${splitEv.error.title}: ${splitEv.error.hint}`);
  assert.ok(splitEv.bodies.length >= 2, `expected split pieces + pins, got ${splitEv.bodies.length}`);
});
