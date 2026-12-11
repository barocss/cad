import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, massPropertiesOf } from '@barocss/cad';
import { emptyDoc, featureLabel, withNode, type StudioDoc } from '../src/engine/doc';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { readStudioDoc } from '../src/engine/migrate';
import { evaluateDoc } from '../src/engine/evaluate';
import { partSnapshot } from '../src/engine/part';
import { flattenAssembly } from '../src/engine/flatten';
import { flatFaceOf, roundTrips } from '../src/engine/occurrences';

function splitFaceDoc(): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 22 });
  doc = withNode(doc, { kind: 'split-face', parent: { node: 1, side: 'solid' }, face: 'n1.side0#1', pull: [1, 0, 0] });
  return doc;
}

test('split-face survives Save/Open (.bcad), Undo/Redo, strict B-Rep check, label, and assembly flatten', async () => {
  const original = splitFaceDoc();
  const eval1 = evaluateDoc(original, 1);
  assert.equal(eval1.ok, true);
  assert.equal(eval1.bodies.length, 1);
  const snap1 = partSnapshot(original);
  assert.equal(checkBrep(snap1.outputs[0].brep, { strict: true }).valid, true);
  assert.equal(snap1.outputs[0].brep.faces.length, 5);
  const vol1 = massPropertiesOf(snap1.outputs[0]).volume;
  assert.equal(featureLabel(original.nodes[2], 2, original.nodes), 'Split face');

  // Direct JSON readStudioDoc + binary/container Save/Open round-trip
  const parsed = readStudioDoc(JSON.stringify(original));
  assert.ok('doc' in parsed, 'error' in parsed ? parsed.error : '');
  const opened = await readStudioFile(encodeStudioFile(original));
  assert.ok('doc' in opened, 'error' in opened ? opened.error : '');
  assert.deepEqual(opened.doc.nodes, original.nodes);

  const evalOpened = evaluateDoc(opened.doc, 2);
  assert.equal(evalOpened.ok, true);
  const snapOpened = partSnapshot(opened.doc);
  assert.equal(checkBrep(snapOpened.outputs[0].brep, { strict: true }).valid, true);
  assert.equal(massPropertiesOf(snapOpened.outputs[0]).volume, vol1);

  // Undo (remove split-face) and Redo (restore split-face)
  const undone: StudioDoc = { ...original, nodes: original.nodes.slice(0, 2), outputs: { b1: { node: 1, side: 'solid' } } };
  const snapUndone = partSnapshot(undone);
  assert.equal(snapUndone.outputs[0].brep.faces.length, 4);
  const redone = withNode(undone, original.nodes[2]);
  const snapRedone = partSnapshot(redone);
  assert.equal(checkBrep(snapRedone.outputs[0].brep, { strict: true }).valid, true);
  assert.equal(snapRedone.outputs[0].brep.faces.length, 5);
  assert.equal(massPropertiesOf(snapRedone.outputs[0]).volume, vol1);

  // Assembly flatten preserves shifted parent and renamed face reference
  const host = withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] }), { kind: 'extrude', sketch: 0, height: 5 });
  const flat = flattenAssembly({ ...host, instances: [{ id: 'p1', name: 'splitCyl', doc: original, position: [30, 0, 0], rotation: [0, 0, 0] }] });
  const flatSplit = flat.nodes.find(n => n.kind === 'split-face');
  assert.ok(flatSplit && flatSplit.kind === 'split-face');
  assert.equal(flatSplit.parent.node, 3);
  assert.equal(flatSplit.face, 'n3.side0#1');
  const flatEval = evaluateDoc(flat, 3);
  assert.equal(flatEval.ok, true);
});

test('readStudioDoc refuses malformed split-face nodes cleanly', () => {
  const base = splitFaceDoc();
  const badFace = { ...base, nodes: base.nodes.map((n, i) => i === 2 ? { ...n, face: '' } : n) };
  assert.ok('error' in readStudioDoc(JSON.stringify(badFace)));
  const zeroPull = { ...base, nodes: base.nodes.map((n, i) => i === 2 ? { ...n, pull: [0, 0, 0] } : n) };
  assert.ok('error' in readStudioDoc(JSON.stringify(zeroPull)));
  const badNames = { ...base, nodes: base.nodes.map((n, i) => i === 2 ? { ...n, names: ['ok', ''] } : n) };
  assert.ok('error' in readStudioDoc(JSON.stringify(badNames)));
});

function chainedSplitCylinder(names?: string[], secondTarget = 'n1.side0#1#1'): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 22 });
  doc = withNode(doc, {
    kind: 'split-face',
    parent: { node: 1, side: 'solid' },
    face: 'n1.side0#1',
    pull: [1, 0, 0],
    ...(names ? { names } : {}),
  });
  doc = withNode(doc, {
    kind: 'split-face',
    parent: { node: 2, side: 'solid' },
    face: secondTarget,
    pull: [1, 1, 0],
  });
  return doc;
}

function twoNodeHostDoc(): StudioDoc {
  return withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] }),
    { kind: 'extrude', sketch: 0, height: 5 },
  );
}

test('flattenAssembly remaps feature-prefixed split-face names consistently with downstream references (#1155)', () => {
  const part = chainedSplitCylinder(['n1.positive', 'n1.negative'], 'n1.positive');
  const standaloneSnap = partSnapshot(part);
  assert.equal(standaloneSnap.outputs.length, 1);
  assert.equal(checkBrep(standaloneSnap.outputs[0].brep, { strict: true }).valid, true);
  const standaloneFaces = standaloneSnap.outputs[0].brep.faces.map(f => f.name);
  assert.ok(standaloneFaces.includes('n1.negative'));
  assert.ok(standaloneFaces.includes('n1.positive#1'));
  assert.ok(standaloneFaces.includes('n1.positive#2'));

  const host = twoNodeHostDoc();
  const assembly: StudioDoc = {
    ...host,
    instances: [{ id: 'p1', name: 'splitCyl', doc: part, position: [30, 0, 0], rotation: [0, 0, 0] }],
  };
  const flat = flattenAssembly(assembly);
  const splitNodes = flat.nodes.filter((n): n is Extract<typeof n, { kind: 'split-face' }> => n.kind === 'split-face');
  assert.equal(splitNodes.length, 2);
  assert.equal(splitNodes[0].face, 'n3.side0#1');
  assert.deepEqual(splitNodes[0].names, ['n3.positive', 'n3.negative']);
  assert.equal(splitNodes[1].face, 'n3.positive');
  assert.ok(splitNodes[0].names?.includes(splitNodes[1].face));

  const flatSnap = partSnapshot(flat);
  assert.equal(flatSnap.outputs.length, 2);
  const cylOut = flatSnap.outputs.find(o => o.id === 'n6');
  assert.ok(cylOut);
  assert.equal(checkBrep(cylOut.brep, { strict: true }).valid, true);
  const flatFaces = cylOut.brep.faces.map(f => f.name);
  assert.ok(flatFaces.includes('n3.negative'));
  assert.ok(flatFaces.includes('n3.positive#1'));
  assert.ok(flatFaces.includes('n3.positive#2'));
  assert.equal(flatFaceOf(assembly, ['p1'], 'n1.positive'), 'n3.positive');
  assert.equal(roundTrips(assembly, 'n3.positive'), true);
  assert.equal(roundTrips(assembly, 'n3.negative'), true);

  // Two instances of the same explicit-named split-face part do not collide after flattening
  const twoInstAsm: StudioDoc = {
    ...host,
    instances: [
      { id: 'p1', name: 'splitCylA', doc: part, position: [30, 0, 0], rotation: [0, 0, 0] },
      { id: 'p2', name: 'splitCylB', doc: part, position: [70, 0, 0], rotation: [0, 0, 0] },
    ],
  };
  const twoSnap = partSnapshot(flattenAssembly(twoInstAsm));
  assert.equal(twoSnap.outputs.length, 3);
  for (const [instId, outId, expectedPrefix] of [['p1', 'n6', 'n3'], ['p2', 'n11', 'n8']] as const) {
    const out = twoSnap.outputs.find(o => o.id === outId);
    assert.ok(out, `missing output ${outId}`);
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    const faces = out.brep.faces.map(f => f.name);
    assert.ok(faces.includes(`${expectedPrefix}.negative`));
    assert.ok(faces.includes(`${expectedPrefix}.positive#1`));
    assert.ok(faces.includes(`${expectedPrefix}.positive#2`));
    assert.equal(flatFaceOf(twoInstAsm, [instId], 'n1.positive'), `${expectedPrefix}.positive`);
  }
});

test('flattenAssembly controls: auto-generated and plain split-face names stay intact (#1155)', () => {
  const host = twoNodeHostDoc();

  // Control 1: auto-generated split-face names (no names field)
  const autoPart = chainedSplitCylinder(undefined, 'n1.side0#1#1');
  const autoFlat = flattenAssembly({
    ...host,
    instances: [{ id: 'p1', name: 'autoCyl', doc: autoPart, position: [30, 0, 0], rotation: [0, 0, 0] }],
  });
  const autoSplits = autoFlat.nodes.filter((n): n is Extract<typeof n, { kind: 'split-face' }> => n.kind === 'split-face');
  assert.equal(autoSplits.length, 2);
  assert.equal(autoSplits[0].face, 'n3.side0#1');
  assert.equal(autoSplits[0].names, undefined);
  assert.equal(autoSplits[1].face, 'n3.side0#1#1');
  const autoSnap = partSnapshot(autoFlat);
  const autoCyl = autoSnap.outputs.find(o => o.id === 'n6');
  assert.ok(autoCyl);
  assert.equal(checkBrep(autoCyl.brep, { strict: true }).valid, true);
  const autoFaces = autoCyl.brep.faces.map(f => f.name);
  assert.ok(autoFaces.includes('n3.side0#1#2'));
  assert.ok(autoFaces.includes('n3.side0#1#1#1'));
  assert.ok(autoFaces.includes('n3.side0#1#1#2'));

  // Control 2: plain non-prefixed user names ['positive', 'negative']
  const plainPart = chainedSplitCylinder(['positive', 'negative'], 'positive');
  const plainFlat = flattenAssembly({
    ...host,
    instances: [{ id: 'p1', name: 'plainCyl', doc: plainPart, position: [30, 0, 0], rotation: [0, 0, 0] }],
  });
  const plainSplits = plainFlat.nodes.filter((n): n is Extract<typeof n, { kind: 'split-face' }> => n.kind === 'split-face');
  assert.equal(plainSplits.length, 2);
  assert.equal(plainSplits[0].face, 'n3.side0#1');
  assert.deepEqual(plainSplits[0].names, ['positive', 'negative']);
  assert.equal(plainSplits[1].face, 'positive');
  const plainSnap = partSnapshot(plainFlat);
  const plainCyl = plainSnap.outputs.find(o => o.id === 'n6');
  assert.ok(plainCyl);
  assert.equal(checkBrep(plainCyl.brep, { strict: true }).valid, true);
  const plainFaces = plainCyl.brep.faces.map(f => f.name);
  assert.ok(plainFaces.includes('negative'));
  assert.ok(plainFaces.includes('positive#1'));
  assert.ok(plainFaces.includes('positive#2'));

  // Control 3: dotted non-feature names stay intact and match downstream references
  const dottedPart = chainedSplitCylinder(['custom.positive', 'custom.negative'], 'custom.positive');
  const dottedFlat = flattenAssembly({
    ...host,
    instances: [{ id: 'p1', name: 'dottedCyl', doc: dottedPart, position: [30, 0, 0], rotation: [0, 0, 0] }],
  });
  const dottedSplits = dottedFlat.nodes.filter((n): n is Extract<typeof n, { kind: 'split-face' }> => n.kind === 'split-face');
  assert.deepEqual(dottedSplits[0].names, ['custom.positive', 'custom.negative']);
  assert.equal(dottedSplits[1].face, 'custom.positive');
  const dottedCyl = partSnapshot(dottedFlat).outputs.find(o => o.id === 'n6');
  assert.ok(dottedCyl);
  assert.equal(checkBrep(dottedCyl.brep, { strict: true }).valid, true);
  const dottedFaces = dottedCyl.brep.faces.map(f => f.name);
  assert.ok(dottedFaces.includes('custom.negative'));
  assert.ok(dottedFaces.includes('custom.positive#1'));
  assert.ok(dottedFaces.includes('custom.positive#2'));
});
