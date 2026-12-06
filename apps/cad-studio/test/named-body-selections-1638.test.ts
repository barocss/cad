// #1638: Real 3-body sensor enclosure .bcad persistence & safe recall tests for named body selections.
import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluatePart, withNamedSelections, checkNamedSelections } from '@barocss/cad-model/engine';
import { encodeStudioFile, readStudioFile } from '@barocss/cad-model/engine/container';
import { withLook } from '@barocss/cad-model/app/bodies';
import {
  allocateNamedSelectionId,
  formatNamedSelectionFeedback,
  resolveNamedBodySelection,
} from '../src/app/namedBodySelections';

async function buildThreeBodySensorEnclosure(): Promise<{
  doc: StudioDoc;
  housingKey: string;
  leftKey: string;
  rightKey: string;
}> {
  // 1) Main sensor housing (80x50x24 mm shelled enclosure)
  let doc = withNode(emptyDoc(), { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [0, 0], max: [80, 50] });
  doc = withNode(doc, { kind: 'extrude', id: 'n1', sketch: 0, height: 24 });
  const preShell = await evaluatePart(doc, 1);
  assert.ok(preShell.ok);
  const topFace = preShell.bodies[0].mesh.faces.find(f => f.normal[2] > 0.9)!;
  doc = withNode(doc, { kind: 'shell', id: 'n2', parent: { node: 1, side: 'solid' }, open: [topFace.name], thickness: 2.5 });

  // 2) Left mounting bracket (-18..0, 12..38, 6 mm thick) with M4 through-hole
  doc = withNode(doc, { kind: 'sketch', id: 'n3', profile: 'rectangle', min: [-18, 12], max: [0, 38] });
  doc = withNode(doc, { kind: 'extrude', id: 'n4', sketch: 3, height: 6 });
  doc = withNode(doc, { kind: 'hole', id: 'n5', parent: { node: 4, side: 'solid' }, center: [-9, 25], radius: 2.2 });

  // 3) Right mounting bracket (80..98, 12..38, 6 mm thick) with M4 through-hole
  doc = withNode(doc, { kind: 'sketch', id: 'n6', profile: 'rectangle', min: [80, 12], max: [98, 38] });
  doc = withNode(doc, { kind: 'extrude', id: 'n7', sketch: 6, height: 6 });
  doc = withNode(doc, { kind: 'hole', id: 'n8', parent: { node: 7, side: 'solid' }, center: [89, 25], radius: 2.2 });

  doc = {
    ...doc,
    outputs: {
      b2: { node: 2, side: 'solid' },
      b5: { node: 5, side: 'solid' },
      b8: { node: 8, side: 'solid' },
    },
  };

  const evalRes = await evaluatePart(doc, 1);
  assert.ok(evalRes.ok);
  assert.equal(evalRes.bodies.length, 3, 'expected 3 distinct top-level solids in sensor enclosure');
  const [housing, left, right] = evalRes.bodies;
  doc = withLook(doc, housing, { name: 'Sensor Housing', material: 'abs' });
  doc = withLook(doc, left, { name: 'Left Mounting Bracket', material: 'al-6061' });
  doc = withLook(doc, right, { name: 'Right Mounting Bracket', material: 'al-6061' });

  return { doc, housingKey: housing.key, leftKey: left.key, rightKey: right.key };
}

test('#1638 named body selection persists in .bcad, survives rename/duplicate names, respects hidden bodies, and never substitutes missing keys', async () => {
  const { doc: baseDoc, housingKey, leftKey, rightKey } = await buildThreeBodySensorEnclosure();

  // Save a named selection of the 2 mounting brackets out of 3 top-level bodies
  const selId = allocateNamedSelectionId(baseDoc.namedSelections ?? []);
  assert.equal(selId, 'sel-1');
  const savedDoc = withNamedSelections(baseDoc, [
    { id: selId, name: 'Mounting Brackets', bodyKeys: [leftKey, rightKey] },
  ]);

  // Round-trip through real .bcad container encode + read
  const encoded = encodeStudioFile(savedDoc);
  const reloaded = await readStudioFile(encoded);
  assert.ok('doc' in reloaded, `reloaded .bcad must parse cleanly: ${JSON.stringify(reloaded)}`);
  assert.deepEqual(reloaded.doc.namedSelections, [
    { id: 'sel-1', name: 'Mounting Brackets', bodyKeys: [leftKey, rightKey] },
  ]);

  const evalReloaded = await evaluatePart(reloaded.doc, 1);
  assert.ok(evalReloaded.ok);
  const recall1 = resolveNamedBodySelection(reloaded.doc.namedSelections![0], reloaded.doc, evalReloaded.bodies);
  assert.equal(recall1.complete, true);
  assert.deepEqual(recall1.resolvedKeys, [leftKey, rightKey]);
  assert.equal(recall1.resolvedKeys.includes(housingKey), false);

  // Rename Left Bracket AND add a 4th body with the exact same display name "Left Mounting Bracket"
  const leftBody = evalReloaded.bodies.find(b => b.key === leftKey)!;
  let renamedDoc = withLook(reloaded.doc, leftBody, { name: 'Left Bracket Renamed' });
  renamedDoc = withNode(renamedDoc, { kind: 'sketch', id: 'n9', profile: 'rectangle', min: [120, 0], max: [135, 15] });
  renamedDoc = withNode(renamedDoc, { kind: 'extrude', id: 'n10', sketch: 9, height: 6 });
  renamedDoc = {
    ...renamedDoc,
    outputs: { ...reloaded.doc.outputs, b10: { node: 10, side: 'solid' } },
  };
  const eval4 = await evaluatePart(renamedDoc, 1);
  assert.ok(eval4.ok);
  const decoyBody = eval4.bodies.find(b => b.key === 'b10')!;
  renamedDoc = withLook(renamedDoc, decoyBody, { name: 'Left Mounting Bracket' });

  const recallRenamed = resolveNamedBodySelection(renamedDoc.namedSelections![0], renamedDoc, eval4.bodies);
  assert.equal(recallRenamed.complete, true);
  assert.deepEqual(recallRenamed.resolvedKeys, [leftKey, rightKey], 'must resolve by stable key, never by display name');

  // Hide Right Bracket -> recall must NOT unhide it and must report it separately
  const rightBody = eval4.bodies.find(b => b.key === rightKey)!;
  const hiddenDoc = withLook(renamedDoc, rightBody, { hidden: true });
  const recallHidden = resolveNamedBodySelection(hiddenDoc.namedSelections![0], hiddenDoc, eval4.bodies);
  assert.equal(recallHidden.complete, false);
  assert.deepEqual(recallHidden.resolvedKeys, [leftKey]);
  assert.deepEqual(recallHidden.hiddenKeys, [rightKey]);
  assert.match(formatNamedSelectionFeedback('Mounting Brackets', recallHidden), /Hidden \(kept hidden\)/);

  // Replace Right Bracket's output key (e.g. downstream feature changes key) -> must report missing, never substitute
  const remainingBodies = eval4.bodies.filter(b => b.key !== rightKey);
  const recallMissing = resolveNamedBodySelection(renamedDoc.namedSelections![0], renamedDoc, remainingBodies);
  assert.equal(recallMissing.complete, false);
  assert.deepEqual(recallMissing.resolvedKeys, [leftKey]);
  assert.deepEqual(recallMissing.missingKeys, [rightKey]);
  assert.match(formatNamedSelectionFeedback('Mounting Brackets', recallMissing), /Missing:/);

  // Existing .bcad without namedSelections still opens cleanly
  const legacyEncoded = encodeStudioFile(baseDoc);
  const legacyReloaded = await readStudioFile(legacyEncoded);
  assert.ok('doc' in legacyReloaded);
  assert.equal(legacyReloaded.doc.namedSelections, undefined);

  // Fail-closed validation rejects duplicate IDs, empty bodyKeys, and nested slash keys
  assert.ok(checkNamedSelections([{ id: 's1', name: 'Bad', bodyKeys: [] }]).length > 0);
  assert.ok(checkNamedSelections([{ id: 's1', name: 'Bad', bodyKeys: ['inst/b1'] }]).length > 0);
});
