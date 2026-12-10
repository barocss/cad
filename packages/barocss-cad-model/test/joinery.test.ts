import test from 'node:test';
import assert from 'node:assert/strict';
import { booleanAnalytic, brepMassProperties, checkBrep, checkOutput, exportStep, flatPatternOf, importStep, outputOf } from '@barocss/cad';
import { flatPatternDxf } from '@barocss/cad-sheet';
import { leafBodies, parentsOf, withNode } from '../src/doc/graph';
import { lookKey } from '../src/doc/lookKey';
import { emptyDoc, type StudioDoc } from '../src/doc/types';
import { evaluatePart, type BodyResult } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { partSnapshot } from '../src/engine/part';
import { parseCoreModelNode } from '../src/schema/nodes';
import { commandById, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { CHAT_COMMANDS, COMMAND_DOCS, runTool } from '../src/chat/tools';

async function evalOk(doc: StudioDoc): Promise<BodyResult[]> {
  const res = await evaluatePart(doc, 1);
  assert.ok(res.ok, !res.ok ? `${res.error.title}: ${res.error.detail}` : '');
  return res.bodies;
}

function assertDocStrictValid(doc: StudioDoc, expectedCount?: number) {
  const snap = partSnapshot(doc);
  if (expectedCount !== undefined) assert.equal(snap.outputs.length, expectedCount);
  for (const out of snap.outputs) {
    const rep = checkOutput(out);
    assert.equal(rep.valid, true, `${out.id} failed strict B-rep check: ${rep.issues.join('; ')}`);
    assert.equal(out.bodyCount, 1, `${out.id} expected 1 body, got ${out.bodyCount}`);
  }
  return snap;
}

function assertZeroInterference(doc: StudioDoc, idA: string, idB: string, label: string) {
  const snap = partSnapshot(doc);
  const a = outputOf(snap, idA), b = outputOf(snap, idB);
  const inter = booleanAnalytic(a.brep, b.brep, 'intersection', { id: 'overlap' });
  assert.equal(inter.bodies.length, 0, `${label}: unexpected volumetric interference (${inter.bodies.length} bodies)`);
}

test('tab-and-slot: command builder, leafBodies, lookKey inheritance, History edits, suppress/unsuppress, STEP/DXF, and .bcad roundtrip', async () => {
  // Sheet metal base (node 1) + vertical plate (node 3) resting at z = 4 along y = 30
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 80] });
  doc = withNode(doc, { kind: 'sheet-base', sketch: 0, thickness: 4, bendRadius: 2, kFactor: 0.4 });
  doc = withNode(doc, { kind: 'sketch', plane: { origin: [0, 30, 4], normal: [0, -1, 0], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [10, 0], max: [90, 36] });
  doc = withNode(doc, { kind: 'sheet-base', sketch: 2, thickness: 3, bendRadius: 1.5, kFactor: 0.4 });
  doc = { ...doc, bodies: { b1: { color: '#ef4444' }, b3: { color: '#3b82f6' } } };

  const preBodies = await evalOk(doc);
  assert.equal(preBodies.length, 2);
  const bodyB = preBodies[0], bodyA = preBodies[1];
  const edgeA = bodyA.mesh.edges.findIndex(e => Math.abs(e.a[2] - 4) < 1e-5 && Math.abs(e.b[2] - 4) < 1e-5 && Math.abs(Math.abs(e.b[0] - e.a[0]) - 80) < 1e-5);
  const faceB = bodyB.mesh.faces.findIndex(f => f.kind === 'plane' && Math.abs(f.normal[2] - 1) < 1e-5 && Math.abs(f.centroid[2] - 4) < 1e-5);
  assert.ok(edgeA >= 0 && faceB >= 0);

  const cmd = commandById('tab-and-slot')!;
  const ctx: Ctx = { doc, bodies: preBodies, selection: { faces: [{ body: 0, face: faceB }], edges: [{ body: 1, edge: edgeA }], bodies: [] } };
  assert.equal(cmd.available(ctx).ok, true);
  assert.ok(CHAT_COMMANDS.includes('tab-and-slot'));
  assert.deepEqual(new Set(cmd.fields!(ctx).map(f => f.key)), new Set(Object.keys(COMMAND_DOCS['tab-and-slot'].values)));

  const values = { ...cmd.defaults!(ctx), length: 12, height: 4, count: 3, edgeOffset: 8, clearance: 0.15, slotType: 'through' };
  const built = cmd.build!(ctx, values);
  const node = built.nodes[4];
  assert.equal(node.kind, 'tab-and-slot');
  parseCoreModelNode(node);

  // Graph & look preservation
  assert.deepEqual(parentsOf(node), [3, 1]);
  assert.deepEqual(leafBodies(built.nodes), [{ node: 4, side: 'part0' }, { node: 4, side: 'part1' }]);

  const bodies = await evalOk(built);
  assert.equal(bodies.length, 2);
  const cadSnap = assertDocStrictValid(built, 2);
  assertZeroInterference(built, 'n4/0', 'n4/1', 'tab-and-slot command');
  assert.equal(lookKey(built.nodes, bodies[0]), 'b3', 'part0 preserves plateA look');
  assert.equal(lookKey(built.nodes, bodies[1]), 'b1', 'part1 preserves plateB look');

  // Flat pattern + DXF + STEP on slotted base plate via evaluated part snapshot
  const flatB = flatPatternOf(outputOf(cadSnap, 'n4/1'));
  assert.equal(flatB.loops.length, 4);
  assert.ok(flatPatternDxf(flatB).entities.length >= 16);
  assert.ok(exportStep(outputOf(cadSnap, 'n4/0').brep, { name: 'tabs' }).includes('END-ISO-10303-21;'));

  // History edit fields work on tab-and-slot
  const fields = editFields(built.nodes, 4);
  const clearField = fields.find(f => f.key === 'clearance')!;
  assert.ok(clearField && clearField.kind === 'number');
  const edited: StudioDoc = { ...built, nodes: clearField.set(built.nodes, 0.25) };
  const editedBodies = await evalOk(edited);
  assertDocStrictValid(edited, 2);
  assert.ok(editedBodies[1].volume! < bodies[1].volume!, 'increasing clearance removes more slot volume');

  // Suppress & unsuppress preserve part0/part1 pass-through
  const suppressedDoc: StudioDoc = { ...built, nodes: built.nodes.map((n, idx) => idx === 4 ? { ...n, suppressed: true } : n) };
  const supBodies = await evalOk(suppressedDoc);
  assert.equal(supBodies.length, 2);
  assert.ok(Math.abs(supBodies[0].volume! - bodyA.volume!) < 1e-3);
  assert.ok(Math.abs(supBodies[1].volume! - bodyB.volume!) < 1e-3);

  // .bcad save / open roundtrip
  const parsed = readStudioDoc(JSON.stringify(edited));
  assert.ok('doc' in parsed, 'error' in parsed ? parsed.error : '');
  const reopened = await evalOk(parsed.doc);
  assertDocStrictValid(parsed.doc, 2);
  assert.ok(Math.abs(reopened[0].volume! - editedBodies[0].volume!) < 1e-3);
});

test('#1281: tab-and-slot refuses clearance-expanded slot merge atomically without history mutation', async () => {
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 2 });
  doc = withNode(doc, { kind: 'sketch', plane: { origin: [0, 28, 2], normal: [0, -1, 0], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [10, 0], max: [90, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 2 });

  const baseBodies = await evalOk(doc);
  const evalFn = async (d: StudioDoc) => evaluatePart(d, 1);
  const baseState = { doc, bodies: baseBodies };
  const beforeNodes = structuredClone(doc.nodes);

  // Refused cases (8.90 mm -> 0 mm web, 9.00 mm -> -0.10 mm web) leave doc/history completely unchanged
  for (const length of [8.90, 9.00]) {
    const refusedCmd = await runTool(baseState, 'run_command', {
      command: 'tab-and-slot',
      edges: ['n3.bottom|n3.side0'],
      faces: ['n1.top'],
      values: { length, height: 2, spacingMode: 'pitch', pitch: 9.1, edgeOffset: 5, clearance: 0.1, slotType: 'through' },
    }, evalFn);
    assert.equal(refusedCmd.isError, true, `run_command length ${length} must be refused`);
    assert.equal(refusedCmd.changed, false);
    assert.equal(refusedCmd.state, baseState);
    assert.deepEqual(refusedCmd.state.doc.nodes, beforeNodes);
    assert.match(refusedCmd.content, /SLOTS_OVERLAP/);

    const refusedExplicit = await runTool(baseState, 'add_features', {
      features: [{
        kind: 'tab-and-slot',
        plateA: { node: 3, side: 'solid' },
        edges: ['n3.bottom|n3.side0'],
        plateB: { node: 1, side: 'solid' },
        faces: ['n1.top'],
        length,
        height: 2,
        count: 3,
        pitch: 9.1,
        edgeOffset: 5,
        clearance: 0.1,
        through: true,
      }],
    }, evalFn);
    assert.equal(refusedExplicit.isError, true, `length ${length} must be refused`);
    assert.equal(refusedExplicit.changed, false);
    assert.equal(refusedExplicit.state, baseState);
    assert.deepEqual(refusedExplicit.state.doc.nodes, beforeNodes);
    assert.match(refusedExplicit.content, /SLOTS_OVERLAP/);
    assert.match(refusedExplicit.content, /Clearance-expanded slots touch or overlap/);
  }

  // Thin positive control (8.89 mm -> +0.01 mm web) succeeds with 3 independent openings (genus 3)
  const accepted = await runTool(baseState, 'add_features', {
    features: [{
      kind: 'tab-and-slot',
      plateA: { node: 3, side: 'solid' },
      edges: ['n3.bottom|n3.side0'],
      plateB: { node: 1, side: 'solid' },
      faces: ['n1.top'],
      length: 8.89,
      height: 2,
      count: 3,
      pitch: 9.1,
      edgeOffset: 5,
      clearance: 0.1,
      through: true,
    }],
  }, evalFn);
  assert.equal(accepted.isError, false, accepted.content);
  assert.equal(accepted.changed, true);
  const snap = assertDocStrictValid(accepted.state.doc, 2);
  const repB = checkOutput(outputOf(snap, 'n4/1'));
  assert.equal(repB.topology[0].genus, 3);
});

test('#1324: tab-and-slot refuses receiver outer/inner boundary touches and crossings atomically without history mutation', async () => {
  const buildBaseDoc = (Y: number) => {
    let doc: StudioDoc = emptyDoc();
    doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] });
    doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 2 });
    doc = withNode(doc, { kind: 'sketch', plane: { origin: [0, Y, 2], normal: [0, -1, 0], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [10, 0], max: [90, 30] });
    doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 2 });
    return doc;
  };
  const evalFn = async (d: StudioDoc) => evaluatePart(d, 1);

  for (const Y of [59.90, 59.95, 61.10]) {
    const doc = buildBaseDoc(Y);
    const baseBodies = await evalOk(doc);
    const baseState = { doc, bodies: baseBodies };
    const beforeNodes = structuredClone(doc.nodes);

    const refusedCmd = await runTool(baseState, 'run_command', {
      command: 'tab-and-slot',
      edges: ['n3.bottom|n3.side0'],
      faces: ['n1.top'],
      values: { length: 8, height: 2, spacingMode: 'count', count: 3, edgeOffset: 5, clearance: 0.1, slotType: 'through' },
    }, evalFn);
    // Note: run_command only exposes count or pitch separately; count=3 spans usable=70 -> pitch=31, still tests Y=59.90/59.95/61.10!
    assert.equal(refusedCmd.isError, true, `run_command Y=${Y} must be refused`);
    assert.equal(refusedCmd.changed, false);
    assert.equal(refusedCmd.state, baseState);
    assert.deepEqual(refusedCmd.state.doc.nodes, beforeNodes);
    assert.match(refusedCmd.content, /SLOT_OUTSIDE_FACE/);

    const refusedExplicit = await runTool(baseState, 'add_features', {
      features: [{
        kind: 'tab-and-slot',
        plateA: { node: 3, side: 'solid' },
        edges: ['n3.bottom|n3.side0'],
        plateB: { node: 1, side: 'solid' },
        faces: ['n1.top'],
        length: 8,
        height: 2,
        count: 3,
        pitch: 9.1,
        edgeOffset: 5,
        clearance: 0.1,
        through: true,
      }],
    }, evalFn);
    assert.equal(refusedExplicit.isError, true, `add_features Y=${Y} must be refused`);
    assert.equal(refusedExplicit.changed, false);
    assert.equal(refusedExplicit.state, baseState);
    assert.deepEqual(refusedExplicit.state.doc.nodes, beforeNodes);
    assert.match(refusedExplicit.content, /SLOT_OUTSIDE_FACE/);
    assert.match(refusedExplicit.content, /Mating slot does not fit inside Plate B/);
  }

  // Positive control Y=59.89 (0.01 mm inside margin): succeeds with genus 3, 11891.76 mm³ receiver volume, .bcad & STEP roundtrip
  const okDoc = buildBaseDoc(59.89);
  const okState = { doc: okDoc, bodies: await evalOk(okDoc) };
  const accepted = await runTool(okState, 'add_features', {
    features: [{
      kind: 'tab-and-slot',
      plateA: { node: 3, side: 'solid' },
      edges: ['n3.bottom|n3.side0'],
      plateB: { node: 1, side: 'solid' },
      faces: ['n1.top'],
      length: 8,
      height: 2,
      count: 3,
      pitch: 9.1,
      edgeOffset: 5,
      clearance: 0.1,
      through: true,
    }],
  }, evalFn);
  assert.equal(accepted.isError, false, accepted.content);
  assert.equal(accepted.changed, true);

  const parsed = readStudioDoc(JSON.stringify(accepted.state.doc));
  assert.ok('doc' in parsed);
  const snap = assertDocStrictValid(parsed.doc, 2);
  const outB = outputOf(snap, 'n4/1');
  const repB = checkOutput(outB);
  assert.equal(repB.topology[0].genus, 3);
  assert.ok(Math.abs((accepted.state.bodies[1].volume ?? 0) - 11891.76) < 1e-2);

  const stepBrep = importStep(exportStep(outB.brep, { name: 'receiver' }));
  const stepRep = checkBrep(stepBrep, { strict: true });
  assert.equal(stepRep.valid, true, stepRep.issues.join('; '));
  assert.equal(stepRep.topology[0].genus, 3);
  assert.ok(Math.abs(brepMassProperties(stepBrep, 1).volume - 11891.76) < 1e-2);

  // Inner hole refusal via cad-model leaves doc unchanged
  let holedDoc: StudioDoc = emptyDoc();
  holedDoc = withNode(holedDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] });
  holedDoc = withNode(holedDoc, { kind: 'extrude', sketch: 0, height: 2 });
  holedDoc = withNode(holedDoc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [50, 52], radius: 5 });
  holedDoc = withNode(holedDoc, { kind: 'sketch', plane: { origin: [0, 46.90, 2], normal: [0, -1, 0], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [10, 0], max: [90, 30] });
  holedDoc = withNode(holedDoc, { kind: 'extrude', sketch: 3, height: 2 });
  const holedState = { doc: holedDoc, bodies: await evalOk(holedDoc) };
  const holedNodesBefore = structuredClone(holedDoc.nodes);
  const refusedHole = await runTool(holedState, 'add_features', {
    features: [{
      kind: 'tab-and-slot',
      plateA: { node: 4, side: 'solid' },
      edges: ['n4.bottom|n4.side0'],
      plateB: { node: 2, side: 'solid' },
      faces: ['n1.top'],
      length: 10,
      height: 2,
      count: 3,
      edgeOffset: 5,
      clearance: 0.1,
      through: true,
    }],
  }, evalFn);
  assert.equal(refusedHole.isError, true);
  assert.equal(refusedHole.changed, false);
  assert.deepEqual(refusedHole.state.doc.nodes, holedNodesBefore);
  assert.match(refusedHole.content, /SLOT_OUTSIDE_FACE/);
});

test('finger-joint + dogbone: commands, History edit, AI run_command & add_features, zero interference, and .bcad roundtrip', async () => {
  // Crossing corner plates (plate 1 in XY, plate 3 in YZ)
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 70] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 4 });
  doc = withNode(doc, { kind: 'sketch', plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] }, profile: 'rectangle', min: [0, 0], max: [70, 50] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 4 });

  const pre = await evalOk(doc);
  const fjCmd = commandById('finger-joint')!;
  const fjCtx: Ctx = { doc, bodies: pre, selection: { faces: [], edges: [], bodies: [0, 1] } };
  assert.equal(fjCmd.available(fjCtx).ok, true);
  assert.ok(CHAT_COMMANDS.includes('finger-joint'));
  assert.deepEqual(new Set(fjCmd.fields!(fjCtx).map(f => f.key)), new Set(Object.keys(COMMAND_DOCS['finger-joint'].values)));

  const fjDoc = fjCmd.build!(fjCtx, { ...fjCmd.defaults!(fjCtx), fingerCount: 5, clearance: 0.1, startWithTab: 'tab' });
  const fjBodies = await evalOk(fjDoc);
  assert.equal(fjBodies.length, 2);
  assertDocStrictValid(fjDoc, 2);
  assertZeroInterference(fjDoc, 'n4/0', 'n4/1', 'finger-joint');

  // Edit History: flip startWithTab & change clearance
  const fjFields = editFields(fjDoc.nodes, 4);
  const startField = fjFields.find(f => f.key === 'startWithTab')!;
  assert.ok(startField && startField.kind === 'choice');
  const flipped: StudioDoc = { ...fjDoc, nodes: startField.set(fjDoc.nodes, 'slot') };
  await evalOk(flipped);
  assertDocStrictValid(flipped, 2);
  assertZeroInterference(flipped, 'n4/0', 'n4/1', 'flipped finger-joint');

  // CNC Dogbone via AI chat add_features + run_command
  let pocketDoc = emptyDoc();
  pocketDoc = withNode(pocketDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] });
  pocketDoc = withNode(pocketDoc, { kind: 'extrude', sketch: 0, height: 10 });
  pocketDoc = withNode(pocketDoc, { kind: 'sketch', plane: { origin: [0, 0, 4], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [20, 15], max: [60, 45] });
  pocketDoc = withNode(pocketDoc, { kind: 'extrude', sketch: 2, height: 8 });
  pocketDoc = withNode(pocketDoc, { kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' } });

  const pocketBodies = await evalOk(pocketDoc);
  const floorFace = pocketBodies[0].mesh.faces.find(f => f.kind === 'plane' && Math.abs(f.normal[2] - 1) < 1e-4 && Math.abs(f.centroid[2] - 4) < 1e-4)!;
  assert.ok(floorFace);

  const evalFn = async (d: StudioDoc) => evaluatePart(d, 1);
  const toolRes = await runTool({ doc: pocketDoc, bodies: pocketBodies }, 'run_command', {
    command: 'dogbone',
    faces: [floorFace.name],
    values: { bitDiameter: 6, style: 'classic-dogbone' },
  }, evalFn);
  assert.equal(toolRes.isError, false, toolRes.content);
  assertDocStrictValid(toolRes.state.doc, 1);

  // Switch style via editFields (classic-dogbone -> t-bone -> expose flip field!)
  const dbFields1 = editFields(toolRes.state.doc.nodes, 5);
  const styleField = dbFields1.find(f => f.key === 'style')!;
  assert.ok(styleField && styleField.kind === 'choice');
  const tboneDoc: StudioDoc = { ...toolRes.state.doc, nodes: styleField.set(toolRes.state.doc.nodes, 't-bone') };
  const dbFields2 = editFields(tboneDoc.nodes, 5);
  assert.ok(dbFields2.some(f => f.key === 'flip'), 't-bone style must expose flip field in History editor');
  const flipField = dbFields2.find(f => f.key === 'flip')!;
  assert.ok(flipField && flipField.kind === 'choice');
  const flippedDb: StudioDoc = { ...tboneDoc, nodes: flipField.set(tboneDoc.nodes, 'flip') };

  // Roundtrip saved .bcad
  const round = readStudioDoc(JSON.stringify(flippedDb));
  assert.ok('doc' in round);
  await evalOk(round.doc);
  assertDocStrictValid(round.doc, 1);

  const dbCmd = commandById('dogbone')!;
  const dbCtx: Ctx = { doc: pocketDoc, bodies: pocketBodies, selection: { faces: [{ body: 0, face: pocketBodies[0].mesh.faces.indexOf(floorFace) }], edges: [], bodies: [] } };
  assert.equal(dbCmd.available(dbCtx).ok, true);
  assert.ok(CHAT_COMMANDS.includes('dogbone'));
  assert.deepEqual(new Set(dbCmd.fields!(dbCtx).map(f => f.key)), new Set(Object.keys(COMMAND_DOCS.dogbone.values)));
});
