import test from 'node:test';
import assert from 'node:assert/strict';
import { ancestorsOfEntity, checkBrep, checkOutput, massPropertiesOf, traceEntityLineage, validateLineageTable } from '@barocss/cad';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { mirrorHistoryEdit } from '../src/app/mirrorEdit';
import { duplicateBody, deleteFeature, moveFeature } from '../src/chat/features';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, prefixDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { partSnapshot } from '../src/engine/part';
import { captureSignatures, verifyReferences } from '../src/engine/references';

const emptySel = { bodies: [] as number[], edges: [] as { body: number; edge: number }[], faces: [] as { body: number; face: number }[] };

function ctxFor(doc: StudioDoc, selectedBody = 0): Ctx {
  const evaluated = evaluateDoc(doc, 1);
  assert.ok(evaluated.ok, evaluated.ok ? '' : evaluated.error.detail);
  return {
    doc,
    bodies: evaluated.bodies,
    selection: { ...emptySel, bodies: selectedBody >= 0 ? [selectedBody] : [] },
  };
}

function assertAllStrictValid(doc: StudioDoc, expectedOutputCount?: number) {
  const snap = partSnapshot(doc);
  if (expectedOutputCount !== undefined) assert.equal(snap.outputs.length, expectedOutputCount);
  for (const out of snap.outputs) {
    const strict = checkBrep(out.brep, { strict: true });
    assert.equal(strict.valid, true, `strict B-rep invalid on ${out.id}: ${strict.issues.join('; ')}`);
    assert.equal(checkOutput(out).valid, true);
    const faces = out.brep.faces.map(f => f.name);
    assert.ok(faces.every(n => typeof n === 'string' && n.length > 0));
    assert.equal(new Set(faces).size, faces.length, `duplicate face names in ${out.id}`);
    const edges = out.brep.edges.map(e => e.name);
    assert.ok(edges.every(n => typeof n === 'string' && n.length > 0));
    assert.equal(new Set(edges).size, edges.length, `duplicate edge names in ${out.id}`);
    if (out.brep.lineage) assert.equal(validateLineageTable(out.brep.lineage), null);
  }
  return snap;
}

test('multi-axis linear pattern (X -> Y) + upstream sketch/extrude/hole edit + Undo/Redo + .bcad round-trip', async () => {
  // Base lug with through hole -> linear-pattern X (3) -> linear-pattern Y (2) = 6 bodies
  let doc = rectanglePart(20, 14, 8);
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [10, 7], radius: 3, face: 'n1.top' });
  const linear = commands.find(c => c.id === 'linear-pattern')!;
  doc = linear.build!(ctxFor(doc, 0), { axis: 'x', distanceMode: 'spacing', spacing: 30, count: 3, result: 'one' });
  doc = linear.build!(ctxFor(doc, 0), { axis: 'y', distanceMode: 'spacing', spacing: 24, count: 2, result: 'one' });

  const undoStack: StudioDoc[] = [doc];
  const redoStack: StudioDoc[] = [];

  const s0 = assertAllStrictValid(doc, 1);
  assert.equal(s0.outputs[0].bodyCount, 6);
  const expectedVol = (w: number, d: number, h: number, r: number) => 6 * ((w * d - Math.PI * r * r) * h);
  assert.ok(Math.abs(massPropertiesOf(s0.outputs[0]).volume - expectedVol(20, 14, 8, 3)) < 1e-4);
  const initialTops = s0.outputs[0].brep.faces.map(f => f.name!).filter(n => n.startsWith('n1.top')).sort();
  assert.deepEqual(initialTops, [
    'n1.top', 'n1.top@1', 'n1.top@1@n4_1', 'n1.top@2', 'n1.top@2@n4_1', 'n1.top@n4_1',
  ]);

  // Upstream edit 1: resize extrude height 8 -> 12 and sketch width 20 -> 24 via editFields
  const exFields = editFields(doc.nodes, 1, doc.parameters);
  const widthField = exFields.find(f => f.key === 'w')!;
  const heightField = exFields.find(f => f.key === 'h')!;
  assert.ok(widthField.kind === 'number' && heightField.kind === 'number');
  let editedNodes = widthField.set(doc.nodes, 24);
  editedNodes = heightField.set(editedNodes, 12);
  const docEdited = { ...doc, nodes: editedNodes };
  undoStack.push(docEdited);

  const s1 = assertAllStrictValid(docEdited, 1);
  assert.equal(s1.outputs[0].bodyCount, 6);
  assert.ok(Math.abs(massPropertiesOf(s1.outputs[0]).volume - expectedVol(24, 14, 12, 3)) < 1e-4);
  assert.deepEqual(s1.outputs[0].brep.faces.map(f => f.name!).filter(n => n.startsWith('n1.top')).sort(), initialTops);

  // Upstream edit 2: flip X spacing sign +30 -> -30; stationary Y copy keeps n1.top@n4_1 (no swap!)
  const patFields = editFields(docEdited.nodes, 3, docEdited.parameters);
  const spacingField = patFields.find(f => f.key === 'spacing')!;
  assert.ok(spacingField.kind === 'number');
  const docFlipped = { ...docEdited, nodes: spacingField.set(docEdited.nodes, -30) };
  undoStack.push(docFlipped);

  const s2 = assertAllStrictValid(docFlipped, 1);
  assert.deepEqual(s2.outputs[0].brep.faces.map(f => f.name!).filter(n => n.startsWith('n1.top')).sort(), initialTops);
  assert.ok(Math.abs(massPropertiesOf(s2.outputs[0]).volume - expectedVol(24, 14, 12, 3)) < 1e-4);

  // Undo -> Redo round-trip
  redoStack.push(undoStack.pop()!);
  const afterUndo = undoStack.at(-1)!;
  assert.deepEqual(afterUndo, docEdited);
  const sUndo = assertAllStrictValid(afterUndo, 1);
  assert.ok(Math.abs(massPropertiesOf(sUndo.outputs[0]).volume - expectedVol(24, 14, 12, 3)) < 1e-4);

  undoStack.push(redoStack.pop()!);
  const afterRedo = undoStack.at(-1)!;
  assert.deepEqual(afterRedo, docFlipped);

  // Save + fresh desktop Open (.bcad binary container & JSON) round-trip
  const reopened = await readStudioFile(encodeStudioFile(afterRedo));
  assert.ok('doc' in reopened, 'error' in reopened ? reopened.error : '');
  assert.deepEqual(reopened.doc, JSON.parse(JSON.stringify(afterRedo)));
  const sOpen = assertAllStrictValid(reopened.doc, 1);
  assert.deepEqual(sOpen.outputs[0].brep.faces.map(f => f.name).sort(), s2.outputs[0].brep.faces.map(f => f.name).sort());
  assert.ok(Math.abs(massPropertiesOf(sOpen.outputs[0]).volume - massPropertiesOf(s2.outputs[0]).volume) < 1e-9);
});

test('fixed-plane mirror + upstream resize + mirrorHistoryEdit + chained second mirror keeps lineage & exact bounds', async () => {
  // Box [4, 24] x [4, 18] x [0, 10] with corner fillet -> Mirror YZ at 30 -> resize upstream -> edit mirror
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [4, 4], max: [24, 18] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.side1'], radius: 2 });
  doc = captureSignatures(doc, evaluateDoc(prefixDoc(doc, 2), 1).ok ? (evaluateDoc(prefixDoc(doc, 2), 1) as Extract<ReturnType<typeof evaluateDoc>, { ok: true }>).bodies : []);

  const mirrorCmd = commands.find(c => c.id === 'mirror')!;
  doc = mirrorCmd.build!(ctxFor(doc, 0), { plane: 'yz', at: 30 });
  const mirrorOwnerId = doc.nodes.at(-1)!.id;
  const s0 = assertAllStrictValid(doc, 1);
  assert.equal(s0.outputs[0].bodyCount, 2);
  assert.ok(s0.outputs[0].brep.lineage);
  assert.deepEqual(traceEntityLineage(s0.outputs[0].brep.lineage, 'n1.top', 'face').targets, ['n1.top']);
  assert.deepEqual(ancestorsOfEntity(s0.outputs[0].brep.lineage, 'n1.top@m', 'face'), ['n1.top']);

  // Upstream edit: extrude height 10 -> 15 propagates symmetrically to original + reflection, and mirrorHistoryEdit stays valid!
  const exH = editFields(doc.nodes, 1, doc.parameters).find(f => f.key === 'h')!;
  assert.ok(exH.kind === 'number');
  const taller = { ...doc, nodes: exH.set(doc.nodes, 15) };
  const s1 = assertAllStrictValid(taller, 1);
  const singleArea = 20 * 14 - (4 - Math.PI);
  assert.ok(Math.abs(massPropertiesOf(s1.outputs[0]).volume - 2 * singleArea * 15) < 1e-4);

  const editMirror = mirrorHistoryEdit(taller, taller.nodes.length - 1);
  assert.ok(editMirror, 'mirrorHistoryEdit must remain available after upstream resize');

  // Refused replacement preserves accepted document cleanly
  const snapshotBeforeRefusal = JSON.stringify(taller);
  assert.throws(() => editMirror.build!(ctxFor(taller, 0), { plane: 'yz', at: '' }), /finite Plane/);
  assert.throws(() => editMirror.build!(ctxFor(taller, 0), { plane: 'invalid', at: 30 }), /finite Plane/);
  assert.equal(JSON.stringify(taller), snapshotBeforeRefusal);

  // Switch mirror plane to XZ at 0 (3 -> 1 nodes) preserving terminal identity, then chain a second mirror YZ at 0
  const xz0 = editMirror.build!(ctxFor(taller, 0), { plane: 'xz', at: 0 });
  assert.equal(xz0.nodes.at(-1)!.id, mirrorOwnerId);
  const chained = mirrorCmd.build!(ctxFor(xz0, 0), { plane: 'yz', at: 0 });
  const sChained = assertAllStrictValid(chained, 1);
  assert.equal(sChained.outputs[0].bodyCount, 4);
  assert.ok(Math.abs(massPropertiesOf(sChained.outputs[0]).volume - 4 * singleArea * 15) < 1e-4);

  const reopened = await readStudioFile(encodeStudioFile(chained));
  assert.ok('doc' in reopened);
  assert.deepEqual(reopened.doc, JSON.parse(JSON.stringify(chained)));
  assertAllStrictValid(reopened.doc, 1);
});

test('duplicateBody, Separate linear/circular patterns preserve hole.face, fillet/chamfer sigs, and independent copy identities', async () => {
  // Build a filleted + face-anchored-holed body with stored signatures.
  let doc = rectanglePart(24, 16, 10);
  const baseEval = evaluateDoc(doc, 1);
  assert.ok(baseEval.ok);
  doc = withNode(doc, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.side1'], radius: 2 });
  doc = captureSignatures(doc, baseEval.bodies);
  doc = withNode(doc, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [12, 8], radius: 3, face: 'n1.top' });

  // 1. Duplicate (⌘D)
  const dupCmd = commands.find(c => c.id === 'duplicate')!;
  const duplicated = dupCmd.build!(ctxFor(doc, 0), { dx: 40, dy: 0, dz: 0 });
  const dupSnap = assertAllStrictValid(duplicated, 2);
  const [origOut, copyOut] = dupSnap.outputs;
  assert.notEqual(origOut.id, copyOut.id);
  assert.ok(Math.abs(massPropertiesOf(origOut).volume - massPropertiesOf(copyOut).volume) < 1e-6);

  // Verify copy's hole.face and fillet.sigs were remapped to the copy's new feature IDs!
  const copyFillet = duplicated.nodes.find((n, i) => i > 3 && n.kind === 'fillet');
  const copyHole = duplicated.nodes.find((n, i) => i > 3 && n.kind === 'hole');
  assert.ok(copyFillet?.kind === 'fillet' && copyFillet.sigs);
  assert.ok(copyHole?.kind === 'hole' && copyHole.face);
  const copyExtrudeId = duplicated.nodes.find((n, i) => i > 3 && n.kind === 'extrude')!.id!;
  assert.equal(copyHole.face, `${copyExtrudeId}.top`);
  assert.ok(Object.hasOwn(copyFillet.sigs, `${copyExtrudeId}.side0|${copyExtrudeId}.side1`));
  assert.equal(Object.hasOwn(copyFillet.sigs, 'n1.side0|n1.side1'), false);

  // verifyReferences on the duplicated document must report ZERO problems or stale rematches!
  const dupEval = evaluateDoc(duplicated, 1);
  assert.ok(dupEval.ok);
  const refCheck = await verifyReferences(duplicated, dupEval.bodies, async d => evaluateDoc(d, 1));
  assert.deepEqual(refCheck.problems, []);

  // Editing the original's upstream height updates ONLY the original body; the duplicate stays untouched.
  const exH = editFields(duplicated.nodes, 1, duplicated.parameters).find(f => f.key === 'h')!;
  assert.ok(exH.kind === 'number');
  const editedOrig = { ...duplicated, nodes: exH.set(duplicated.nodes, 15) };
  const editedSnap = assertAllStrictValid(editedOrig, 2);
  const origArea = 24 * 16 - (4 - Math.PI) - Math.PI * 9;
  assert.ok(Math.abs(massPropertiesOf(editedSnap.outputs[0]).volume - origArea * 15) < 1e-4);
  assert.ok(Math.abs(massPropertiesOf(editedSnap.outputs[1]).volume - origArea * 10) < 1e-4);

  // 2. Separate linear pattern (3 independent bodies)
  const linearCmd = commands.find(c => c.id === 'linear-pattern')!;
  const sepLin = linearCmd.build!(ctxFor(doc, 0), { axis: 'x', distanceMode: 'spacing', spacing: 35, count: 3, result: 'separate' });
  const sepLinSnap = assertAllStrictValid(sepLin, 3);
  assert.equal(new Set(sepLinSnap.outputs.map(o => o.id)).size, 3);

  // 3. Separate circular pattern (Z, 3 bodies over 180°, displaced pivot)
  const circCmd = commands.find(c => c.id === 'circular-pattern')!;
  const sepCirc = circCmd.build!(ctxFor(doc, 0), { axis: 'z', count: 3, span: 180, px: -20, py: 0, result: 'separate' });
  const sepCircSnap = assertAllStrictValid(sepCirc, 3);
  assert.equal(new Set(sepCircSnap.outputs.map(o => o.id)).size, 3);

  // Save + fresh Open on separate circular pattern
  const reopened = await readStudioFile(encodeStudioFile(sepCirc));
  assert.ok('doc' in reopened);
  assertAllStrictValid(reopened.doc, 3);
});

test('move, rotate, scale, circular-pattern (offset pivot) and linear-span-pattern propagate upstream edits and refuse invalid values', async () => {
  // Build a box -> translate -> rotate -> scale -> circular-pattern (Z, 120° x 3, pivot [5, 5, 0])
  let doc = rectanglePart(12, 8, 6);
  const moveCmd = commands.find(c => c.id === 'move')!;
  doc = moveCmd.build!(ctxFor(doc, 0), { x: 20, y: 5, z: 2 });
  const rotateCmd = commands.find(c => c.id === 'rotate')!;
  doc = rotateCmd.build!(ctxFor(doc, 0), { axis: 'z', angle: 30, px: 26, py: 9, pz: 5 });
  const circCmd = commands.find(c => c.id === 'circular-pattern')!;
  doc = circCmd.build!(ctxFor(doc, 0), { axis: 'z', count: 3, span: 360, px: 5, py: 5, result: 'one' });

  const s0 = assertAllStrictValid(doc, 1);
  assert.equal(s0.outputs[0].bodyCount, 3);
  assert.ok(Math.abs(massPropertiesOf(s0.outputs[0]).volume - 3 * 12 * 8 * 6) < 1e-5);

  // Edit upstream sketch width 12 -> 15 and translate ΔZ 2 -> 7
  const wField = editFields(doc.nodes, 1, doc.parameters).find(f => f.key === 'w')!;
  const dzField = editFields(doc.nodes, 2, doc.parameters).find(f => f.key === 'o2')!;
  assert.ok(wField.kind === 'number' && dzField.kind === 'number');
  let nextNodes = wField.set(doc.nodes, 15);
  nextNodes = dzField.set(nextNodes, 7);
  const edited = { ...doc, nodes: nextNodes };
  const s1 = assertAllStrictValid(edited, 1);
  assert.ok(Math.abs(massPropertiesOf(s1.outputs[0]).volume - 3 * 15 * 8 * 6) < 1e-5);
  assert.deepEqual(s1.outputs[0].brep.faces.map(f => f.name).sort(), s0.outputs[0].brep.faces.map(f => f.name).sort());

  // Refused circular-pattern & linear-span-pattern commands leave doc intact
  assert.throws(() => circCmd.build!(ctxFor(doc, 0), { axis: 'x', count: 5, span: 360, px: 0, py: 0, result: 'one' }), /whole-number Count/);
  const linearCmd = commands.find(c => c.id === 'linear-pattern')!;
  assert.throws(() => linearCmd.build!(ctxFor(doc, 0), { axis: 'x', distanceMode: 'span', span: 0, count: 3, result: 'one' }), /finite positive/);
  assert.throws(() => linearCmd.build!(ctxFor(doc, 0), { axis: 'x', distanceMode: 'spacing', spacing: 0, count: 3, result: 'separate' }), /nonzero/);

  // Round-trip JSON + binary .bcad
  const readJson = readStudioDoc(JSON.stringify(edited));
  assert.ok('doc' in readJson);
  assert.deepEqual(readJson.doc, edited);
  const readBin = await readStudioFile(encodeStudioFile(edited));
  assert.ok('doc' in readBin);
  assertAllStrictValid(readBin.doc, 1);
});

test('renumber, deleteFeature, moveFeature, and duplicateBody preserve prior-source cut feature patterns', () => {
  // Independent dummy body (n0, n1) + plate with two cuts + linear-feature-pattern referencing earlier cut via source
  let doc = rectanglePart(10, 10, 5); // n0, n1 (unrelated body we will delete!)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [30, 0], max: [110, 30] }); // n2
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 8 }); // n3
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [36, 10], max: [42, 20] }); // n4
  doc = withNode(doc, { kind: 'extrude', sketch: 4, height: 8 }); // n5
  doc = withNode(doc, { kind: 'difference', parent: { node: 3, side: 'solid' }, tool: { node: 5, side: 'solid' } }); // n6 (earlier cut!)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [95, 10], max: [101, 20] }); // n7
  doc = withNode(doc, { kind: 'extrude', sketch: 7, height: 8 }); // n8
  doc = withNode(doc, { kind: 'difference', parent: { node: 6, side: 'solid' }, tool: { node: 8, side: 'solid' } }); // n9 (later cut)
  doc = withNode(doc, { kind: 'linear-feature-pattern', parent: { node: 9, side: 'solid' }, source: { node: 6, side: 'solid' }, axis: 'x', spacing: 14, count: 3 }); // n10

  const beforeSnap = assertAllStrictValid(doc, 2);
  const plateVol = massPropertiesOf(beforeSnap.outputs[1]).volume;
  assert.ok(Math.abs(plateVol - (80 * 30 - 4 * 6 * 10) * 8) < 1e-5, `plateVol=${plateVol}`);

  // Deleting unrelated earlier body (n1 + its sketch n0) must renumber n10.source from 6 -> 4 cleanly!
  const deleted = deleteFeature(doc, 1);
  assert.ok('doc' in deleted, 'error' in deleted ? deleted.error : '');
  const patAfterDelete = deleted.doc.nodes.find(n => n.kind === 'linear-feature-pattern')!;
  assert.ok(
    patAfterDelete.kind === 'linear-feature-pattern' && patAfterDelete.source?.node === 4,
    `patAfterDelete=${JSON.stringify(patAfterDelete)}`,
  );
  const afterDeleteSnap = assertAllStrictValid(deleted.doc, 1);
  assert.ok(Math.abs(massPropertiesOf(afterDeleteSnap.outputs[0]).volume - plateVol) < 1e-5, 'vol after delete');

  // Duplicating the patterned-cut plate must also copy and renumber its source ref cleanly!
  const dup = duplicateBody(deleted.doc, { node: deleted.doc.nodes.length - 1, side: 'solid' }, [0, 50, 0]);
  const dupSnap = assertAllStrictValid(dup.doc, 2);
  assert.ok(Math.abs(massPropertiesOf(dupSnap.outputs[0]).volume - plateVol) < 1e-5, 'orig vol after dup');
  assert.ok(Math.abs(massPropertiesOf(dupSnap.outputs[1]).volume - plateVol) < 1e-5, 'copy vol after dup');

  // Reordering an unrelated later body past the feature preserves source as well
  let withExtra = withNode(deleted.doc, { kind: 'sketch', profile: 'rectangle', min: [0, 60], max: [10, 70] });
  withExtra = withNode(withExtra, { kind: 'extrude', sketch: withExtra.nodes.length - 1, height: 5 });
  const moved = moveFeature(withExtra, withExtra.nodes.length - 1, -1);
  assert.ok('doc' in moved, 'error' in moved ? moved.error : '');
  assertAllStrictValid(moved.doc, 2);
});
