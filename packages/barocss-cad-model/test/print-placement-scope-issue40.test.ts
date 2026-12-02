import test from 'node:test';
import assert from 'node:assert/strict';
import { withLook } from '../src/app/bodies';
import { commands, type Ctx } from '../src/app/commands';
import { emptyDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, evaluatePart } from '../src/engine/evaluate';
import {
  allPrinterProfiles,
  assessDocumentPrintBedPlacement,
  createCustomPrinterProfile,
  printability,
  printerProfile,
  readCustomPrinters,
  setBodyPrintFace,
  threeMfModelOf,
} from '../src/mfg';
import { planBedSplit } from '../src/print/splitBed';

function makeBox(minX: number, maxX: number, wY = 40, hZ = 20): StudioDoc {
  let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [minX, 0], max: [maxX, wY] });
  d = withNode(d, { kind: 'extrude', sketch: 0, height: hZ });
  return d;
}

function makeTwoBoxes(aRange: [number, number], bRange: [number, number], extra: Partial<StudioDoc> = {}): StudioDoc {
  let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [aRange[0], 0], max: [aRange[1], 40] });
  d = withNode(d, { kind: 'extrude', sketch: 0, height: 20 });
  d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [bRange[0], 0], max: [bRange[1], 40] });
  d = withNode(d, { kind: 'extrude', sketch: 2, height: 20 });
  return { ...d, ...extra };
}

test('Issue #40 custom printers: create, validate, deduplicate, deserialize, and resolve across printerProfile / split-bed / printability / 3MF', async () => {
  assert.throws(() => createCustomPrinterProfile({ label: '   ', process: 'fdm', buildVolume: [180, 180, 180] }), /name/i);
  assert.throws(() => createCustomPrinterProfile({ label: 'Bad Mold', process: 'injection', buildVolume: [180, 180, 180] }), /additive/i);
  assert.throws(() => createCustomPrinterProfile({ label: 'Zero', process: 'fdm', buildVolume: [0, 180, 180] }), /positive/i);
  assert.throws(() => createCustomPrinterProfile({ label: 'Bad Layer', process: 'fdm', buildVolume: [180, 180, 180], layerHeight: -0.1 }), /layer height/i);

  const p1 = createCustomPrinterProfile({ label: 'Mini 155', process: 'fdm', buildVolume: [155, 155, 155] });
  const p2 = createCustomPrinterProfile({ label: 'Mini 155', process: 'sla', buildVolume: [120, 120, 150] }, [p1]);
  assert.equal(p1.id, 'custom-mini-155');
  assert.equal(p1.layerHeight, 0.2);
  assert.equal(p1.source, 'user');
  assert.equal(p2.id, 'custom-mini-155-2');
  assert.equal(p2.layerHeight, 0.05);

  const restored = readCustomPrinters([
    p1,
    { label: 'Broken', process: 'injection', buildVolume: [100, 100, 100] },
    { label: '', process: 'fdm', buildVolume: [100, 100, 100] },
    p2,
  ]);
  assert.deepEqual(restored.map(p => p.id), ['custom-mini-155', 'custom-mini-155-2']);
  assert.equal(printerProfile('custom-mini-155', restored)?.label, 'Mini 155');
  assert.equal(printerProfile('custom-mini-155'), undefined);
  assert.ok(allPrinterProfiles(restored, 'fdm').some(p => p.id === 'custom-mini-155'));
  assert.ok(!allPrinterProfiles(restored, 'sla').some(p => p.id === 'custom-mini-155'));

  // Custom printer works directly in split-bed command defaults/build and printability + 3MF centering.
  const barDoc: StudioDoc = { ...makeBox(0, 300), printer: p1.id, process: 'fdm' };
  const barEv = evaluateDoc(barDoc, 1);
  assert.ok(barEv.ok);
  const splitCmd = commands.find(c => c.id === 'split-bed')!;
  const ctx: Ctx = { doc: barDoc, bodies: barEv.bodies, selection: { faces: [], edges: [], bodies: [] }, printers: [p1] };
  const builtDoc = splitCmd.build!(ctx, { ...splitCmd.defaults!(ctx), connector: 'plug', d: 6, length: 20, count: 2, fit: 0.3, wall: 2 });
  const splitEv = evaluateDoc(builtDoc, 1);
  assert.ok(splitEv.ok && splitEv.bodies.length === 2);

  const repFail = await printability(builtDoc, splitEv.bodies, async d => evaluatePart(d, 1), { direction: [0, 0, 1], printers: [p1] });
  const bedRuleFail = repFail.rules.find(r => r.id === 'bed-fit');
  assert.equal(bedRuleFail?.status, 'fail', 'Piece 1 + Plug (160 mm) exceeds 155 mm custom printer');

  const pFit = createCustomPrinterProfile({ label: 'Prusa 180', process: 'fdm', buildVolume: [180, 180, 180] });
  const repPass = await printability({ ...builtDoc, printer: pFit.id }, splitEv.bodies, async d => evaluatePart(d, 1), { direction: [0, 0, 1], printers: [pFit] });
  assert.equal(repPass.rules.find(r => r.id === 'bed-fit')?.status, 'pass');

  const rectDoc = { ...rectanglePart(20, 10, 5), printer: pFit.id, process: 'fdm', print: { direction: [0, 0, 1] as [number, number, number] } };
  const rectEv = evaluateDoc(rectDoc, 1);
  assert.ok(rectEv.ok);
  const mf = threeMfModelOf(
    rectDoc,
    [{ doc: rectDoc, bodies: rectEv.bodies }],
    'custom-centered',
    { objects: 'body', printers: [pFit] },
  );
  assert.ok(typeof mf !== 'string');
  assert.ok(Math.abs(mf.items[0].transform![9] - 80) < 1e-6);
  assert.ok(Math.abs(mf.items[0].transform![10] - 85) < 1e-6);
});

test('Issue #40 print bed placement recalculates immediately across Printer Add/Switch, Plug, Group, Join, and Dimension changes', () => {
  // 1) 300 mm bar on fdm-256 exceeds bed -> split with Plug (half = 150 + 10 = 160 mm) fits fdm-256 -> add Mini 155 custom printer -> Piece 1 exceeds by +5 mm while Piece 2 fits!
  const barDoc: StudioDoc = { ...makeBox(0, 300), printer: 'fdm-256', process: 'fdm' };
  const barEv = evaluateDoc(barDoc, 1);
  assert.ok(barEv.ok);
  const beforeSplit = assessDocumentPrintBedPlacement(barDoc, barEv.bodies, { objects: 'body' });
  assert.equal(beforeSplit.validity, 'valid');
  assert.equal(beforeSplit.bedFitStatus, 'exceeds');
  assert.equal(beforeSplit.scopeBodies[0].fitsBed, false);

  const plugRes = planBedSplit(barDoc, barEv.bodies, { connector: 'plug', d: 6, length: 20 });
  const plugEv = evaluateDoc(plugRes.doc, 1);
  assert.ok(plugEv.ok && plugEv.bodies.length === 2);

  // Stale / pending guard while worker hasn't finished new Plug geometry
  const whileEvaluating = assessDocumentPrintBedPlacement(plugRes.doc, barEv.bodies, { fresh: false, busy: true });
  assert.equal(whileEvaluating.validity, 'pending');
  assert.equal(whileEvaluating.bedFitStatus, 'pending');
  assert.equal(whileEvaluating.facePlacement, null);

  // Once fresh on fdm-256: both Plug piece (160 mm) and Piece 2 (150 mm) fit
  const plugOn256 = assessDocumentPrintBedPlacement(plugRes.doc, plugEv.bodies, { objects: 'body' });
  assert.equal(plugOn256.validity, 'valid');
  assert.equal(plugOn256.bedFitStatus, 'fits');
  assert.equal(plugOn256.scopeBodies.filter(b => b.fitsBed === true).length, 2);

  // Switch to newly added Mini 155 custom printer -> Piece with protruding 10 mm Plug (160 mm) immediately fails while plain 150 mm piece fits!
  const mini155 = createCustomPrinterProfile({ label: 'Mini 155', process: 'fdm', buildVolume: [155, 155, 155] });
  const plugOnMini = assessDocumentPrintBedPlacement(
    { ...plugRes.doc, printer: mini155.id },
    plugEv.bodies,
    { objects: 'body', printers: [mini155] },
  );
  assert.equal(plugOnMini.bedFitStatus, 'exceeds');
  const plugFailing = plugOnMini.scopeBodies.filter(b => b.fitsBed === false);
  const plugPassing = plugOnMini.scopeBodies.filter(b => b.fitsBed === true);
  assert.equal(plugFailing.length, 1);
  assert.equal(plugPassing.length, 1);
  assert.ok((plugFailing[0].boundsMm?.[0] ?? 0) > 159 && (plugFailing[0].maxExcessMm ?? 0) > 4.9);
  assert.ok((plugPassing[0].boundsMm?.[0] ?? 0) <= 150.1);

  // 2) Grouping ('body' vs 'component') + Join ('union'):
  // Two separated 150 mm bars spanning X: [0..150] and [170..320] (total group X = 320 mm) on fdm-256
  const twoDoc = makeTwoBoxes([0, 150], [170, 320], { printer: 'fdm-256', process: 'fdm' });
  const twoEv = evaluateDoc(twoDoc, 1);
  assert.ok(twoEv.ok && twoEv.bodies.length === 2);

  const perBody = assessDocumentPrintBedPlacement(twoDoc, twoEv.bodies, { objects: 'body' });
  assert.equal(perBody.bedFitStatus, 'fits');

  const asGroup = assessDocumentPrintBedPlacement(twoDoc, twoEv.bodies, { objects: 'component' });
  assert.equal(asGroup.bedFitStatus, 'exceeds');
  assert.ok((asGroup.groupExtentsMm?.[0] ?? 0) > 319);

  // Now Join two overlapping boxes [0..150] + [140..290] via Union -> single 290 mm body fails even in Per body mode!
  const overlapDoc = makeTwoBoxes([0, 150], [140, 290], { printer: 'fdm-256', process: 'fdm' });
  const overlapEv = evaluateDoc(overlapDoc, 1);
  assert.ok(overlapEv.ok);
  assert.equal(assessDocumentPrintBedPlacement(overlapDoc, overlapEv.bodies, { objects: 'body' }).bedFitStatus, 'fits');

  const joinedDoc = withNode(overlapDoc, { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } });
  const joinedEv = evaluateDoc(joinedDoc, 1);
  assert.ok(joinedEv.ok && joinedEv.bodies.length === 1);
  const afterJoin = assessDocumentPrintBedPlacement(joinedDoc, joinedEv.bodies, { objects: 'body' });
  assert.equal(afterJoin.bedFitStatus, 'exceeds');
  assert.match(afterJoin.bedFitMessage, /290/);

  // 3) Dimension edit recalculates bed fit cleanly
  let paramDoc: StudioDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ expr: 'len' }, 40] });
  paramDoc = withNode(paramDoc, { kind: 'extrude', sketch: 0, height: 20 });
  paramDoc = { ...paramDoc, parameters: { len: 200 }, printer: 'fdm-220', process: 'fdm' };
  const ev200 = evaluateDoc(paramDoc, 1);
  assert.ok(ev200.ok);
  assert.equal(assessDocumentPrintBedPlacement(paramDoc, ev200.bodies).bedFitStatus, 'fits');

  const editedDoc: StudioDoc = { ...paramDoc, parameters: { len: 250 } };
  const ev250 = evaluateDoc(editedDoc, 1);
  assert.ok(ev250.ok);
  assert.equal(assessDocumentPrintBedPlacement(editedDoc, ev250.bodies).bedFitStatus, 'exceeds');
});

test('Issue #40 print scope and Print Face obstruction respond cleanly to hidden, bought, placed instances, and Group switches', () => {
  // Housing [0..20, 0..10, 0..6] + taller Inlay [2..18, 2..8, 6..10] + oversized hidden box + oversized bought box + placed instance
  let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] });
  d = withNode(d, { kind: 'extrude', sketch: 0, height: 6 });
  d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [2, 2], max: [18, 8], plane: { origin: [0, 0, 6], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  d = withNode(d, { kind: 'extrude', sketch: 2, height: 4 });
  d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [50, 0], max: [450, 10] });
  d = withNode(d, { kind: 'extrude', sketch: 4, height: 5 });
  d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [500, 0], max: [900, 10] });
  d = withNode(d, { kind: 'extrude', sketch: 6, height: 5, bought: true });
  d = {
    ...d,
    printer: 'fdm-256',
    process: 'fdm',
    instances: [{ id: 'inst1', name: 'Bolt', doc: rectanglePart(10, 10, 10), position: [0, 0, 0], rotation: [0, 0, 0] }],
  };

  const ev = evaluateDoc(d, 1);
  assert.ok(ev.ok && ev.bodies.length === 4);
  const [housing, inlay, hiddenHuge, boughtHuge] = ev.bodies;
  const housingTop = housing.mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99)!;
  const inlaySideX = inlay.mesh.faces.find(f => f.kind === 'plane' && f.normal[0] > 0.99)!;

  let scopedDoc = withLook(d, housing, { name: 'Housing' });
  scopedDoc = withLook(scopedDoc, inlay, { name: 'Inlay' });
  scopedDoc = withLook(scopedDoc, hiddenHuge, { name: 'Hidden Huge', hidden: true });
  scopedDoc = withLook(scopedDoc, boughtHuge, { name: 'Bought Huge' });
  const pf = setBodyPrintFace(scopedDoc, housing, housingTop);
  assert.ok(!('error' in pf));
  scopedDoc = pf.doc;
  const pfConflict = setBodyPrintFace(scopedDoc, inlay, inlaySideX);
  assert.ok(!('error' in pfConflict));

  const perBody = assessDocumentPrintBedPlacement(pfConflict.doc, ev.bodies, { objects: 'body' });
  assert.equal(perBody.bedFitStatus, 'fits', 'Hidden and bought 400 mm bodies must be excluded from bed-fit check');
  assert.equal(perBody.facePlacement?.status, 'seated', 'Bodies with distinct Print Faces seat independently in Per body mode');
  assert.equal(perBody.excludedPlacedInstances, 1);
  assert.deepEqual(
    perBody.scopeBodies.map(b => [b.name, b.status]),
    [
      ['Housing', 'included'],
      ['Inlay', 'included'],
      ['Hidden Huge', 'hidden-excluded'],
      ['Bought Huge', 'bought-excluded'],
    ],
  );
  assert.match(perBody.scopeSummary, /hidden \(excluded\)/);
  assert.match(perBody.scopeSummary, /bought \(excluded\)/);
  assert.match(perBody.scopeSummary, /1 placed part \(excluded\)/);

  const groupedConflict = assessDocumentPrintBedPlacement(pfConflict.doc, ev.bodies, { objects: 'component' });
  assert.equal(groupedConflict.bedFitStatus, 'fits');
  assert.equal(groupedConflict.facePlacement?.status, 'conflict', 'Toggling Group to Component immediately detects conflicting Print Faces');

  const groupedObstructed = assessDocumentPrintBedPlacement(scopedDoc, ev.bodies, { objects: 'component' });
  assert.equal(groupedObstructed.facePlacement?.status, 'obstructed', 'Single Print Face obstructed by taller Inlay is reported');
});
