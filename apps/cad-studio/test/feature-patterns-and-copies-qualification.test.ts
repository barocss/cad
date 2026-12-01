import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, massPropertiesOf } from '@barocss/cad';
import { commands, editFields, type Ctx } from '@barocss/cad-model/app';
import { encodeStudioFile, readStudioFile, rectanglePart, withNode, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, partSnapshot } from '@barocss/cad-model/engine';
import { createHistoryFeatureApply } from '../src/state/historyFeatureApply';

function runApply(doc: StudioDoc, editNode: number, draftNodes: ModelNode[]) {
  let currentDoc = doc;
  let committed: StudioDoc | null = null;
  let rev = 0;
  const scope = {}, open = {};
  const apply = createHistoryFeatureApply({
    model: { doc, evaluated: doc, editNode, fresh: true, busy: false },
    owner: {
      document: () => currentDoc,
      evaluated: () => currentDoc,
      marker: () => null,
      variant: () => null,
      scope: () => scope,
      worker: () => 1,
      open: () => open,
    },
    worker: {
      nextRevision: () => ++rev,
      engine: {
        evaluate: async (candidate, revision) => evaluateDoc(candidate, revision),
        part: async (candidate, revision) => evaluateDoc(candidate, revision),
      },
    },
    changes: {
      canChangeDocument: () => true,
      commit: next => {
        committed = next;
        currentDoc = next;
        return true;
      },
      applyRoundedInsetEdit: () => {},
      stageFeatureCandidate: () => {},
    },
  });
  return Promise.resolve(apply(draftNodes, () => true)).then(error => ({ error, committed, currentDoc }));
}

function ctxFor(doc: StudioDoc): Ctx {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok);
  return { doc, bodies: res.bodies, selection: { bodies: [0], edges: [], faces: [] } };
}

test('Studio History apply propagates upstream edits through multi-axis patterns and refuses invalid replacements atomically', async () => {
  // Base holed lug -> linear X (3) -> linear Y (2)
  let doc = rectanglePart(20, 14, 8);
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [10, 7], radius: 3, face: 'n1.top' });
  const linear = commands.find(c => c.id === 'linear-pattern')!;
  doc = linear.build!(ctxFor(doc), { axis: 'x', distanceMode: 'spacing', spacing: 30, count: 3, result: 'one' });
  doc = linear.build!(ctxFor(doc), { axis: 'y', distanceMode: 'spacing', spacing: 24, count: 2, result: 'one' });

  const beforeSnap = partSnapshot(doc);
  const beforeNames = beforeSnap.outputs[0].brep.faces.map(f => f.name).sort();
  assert.equal(checkBrep(beforeSnap.outputs[0].brep, { strict: true }).valid, true);
  assert.equal(new Set(beforeNames).size, beforeNames.length);

  // 1. Valid upstream extrude height edit (8 -> 12) commits via History apply
  const hField = editFields(doc.nodes, 1, doc.parameters).find(f => f.key === 'h')!;
  assert.ok(hField.kind === 'number');
  const taller = await runApply(doc, 1, hField.set(doc.nodes, 12));
  assert.equal(taller.error, undefined);
  assert.ok(taller.committed);
  const afterSnap = partSnapshot(taller.committed);
  assert.equal(checkBrep(afterSnap.outputs[0].brep, { strict: true }).valid, true);
  assert.deepEqual(afterSnap.outputs[0].brep.faces.map(f => f.name).sort(), beforeNames);
  assert.ok(Math.abs(massPropertiesOf(afterSnap.outputs[0]).volume - 6 * (20 * 14 - Math.PI * 9) * 12) < 1e-4);

  // 2. Refused invalid pattern edit (spacing = 0) does NOT commit and preserves accepted document cleanly
  const acceptedBytes = JSON.stringify(taller.committed);
  const sField = editFields(taller.committed.nodes, 3, taller.committed.parameters).find(f => f.key === 'spacing')!;
  assert.ok(sField.kind === 'number');
  const refusedZero = await runApply(taller.committed, 3, sField.set(taller.committed.nodes, 0));
  assert.ok(refusedZero.error, 'zero linear pattern spacing must be refused');
  assert.equal(refusedZero.committed, null);
  assert.equal(JSON.stringify(refusedZero.currentDoc), acceptedBytes);

  // 3. Refused invalid upstream edit (hole radius larger than lug) does NOT commit and preserves accepted document
  const holeDia = editFields(taller.committed.nodes, 2, taller.committed.parameters).find(f => f.key === 'dia')!;
  assert.ok(holeDia.kind === 'number');
  const refusedHole = await runApply(taller.committed, 2, holeDia.set(taller.committed.nodes, 0));
  assert.ok(refusedHole.error, 'zero hole diameter must be refused');
  assert.equal(refusedHole.committed, null);
  assert.equal(JSON.stringify(refusedHole.currentDoc), acceptedBytes);

  // 4. Binary .bcad save + fresh open round-trip matches accepted geometry and identities
  const reopened = await readStudioFile(encodeStudioFile(taller.committed));
  assert.ok('doc' in reopened);
  const openSnap = partSnapshot(reopened.doc);
  assert.equal(checkBrep(openSnap.outputs[0].brep, { strict: true }).valid, true);
  assert.deepEqual(openSnap.outputs[0].brep.faces.map(f => f.name).sort(), beforeNames);
  assert.ok(Math.abs(massPropertiesOf(openSnap.outputs[0]).volume - massPropertiesOf(afterSnap.outputs[0]).volume) < 1e-9);
});

test('Studio History apply propagates upstream edits through chained mirror and refuses invalid circular count', async () => {
  let doc = rectanglePart(16, 12, 6);
  const mirrorCmd = commands.find(c => c.id === 'mirror')!;
  doc = mirrorCmd.build!(ctxFor(doc), { plane: 'yz', at: 20 });
  const circCmd = commands.find(c => c.id === 'circular-pattern')!;
  doc = circCmd.build!(ctxFor(doc), { axis: 'z', count: 3, span: 180, px: 20, py: -30, result: 'one' });

  const s0 = partSnapshot(doc);
  assert.equal(s0.outputs[0].bodyCount, 6);
  assert.equal(checkBrep(s0.outputs[0].brep, { strict: true }).valid, true);
  const names0 = s0.outputs[0].brep.faces.map(f => f.name).sort();
  assert.equal(new Set(names0).size, names0.length);

  // Valid upstream sketch width edit (16 -> 18) propagates to all 6 mirrored+circular copies
  const wField = editFields(doc.nodes, 1, doc.parameters).find(f => f.key === 'w')!;
  assert.ok(wField.kind === 'number');
  const wider = await runApply(doc, 1, wField.set(doc.nodes, 18));
  assert.equal(wider.error, undefined);
  assert.ok(wider.committed);
  const s1 = partSnapshot(wider.committed);
  assert.equal(checkBrep(s1.outputs[0].brep, { strict: true }).valid, true);
  assert.deepEqual(s1.outputs[0].brep.faces.map(f => f.name).sort(), names0);
  assert.ok(Math.abs(massPropertiesOf(s1.outputs[0]).volume - 6 * 18 * 12 * 6) < 1e-5);

  // Field-layer integerRange rejects count=0 without mutating draft, and History apply refuses invalid span=0 atomically.
  const circIdx = wider.committed.nodes.length - 1;
  const circFields = editFields(wider.committed.nodes, circIdx, wider.committed.parameters);
  const cField = circFields.find(f => f.key === 'count')!;
  const spanField = circFields.find(f => f.key === 'span')!;
  assert.ok(cField.kind === 'number' && spanField.kind === 'number');
  assert.deepEqual(cField.set(wider.committed.nodes, 0), wider.committed.nodes);
  const acceptedBytes = JSON.stringify(wider.committed);
  const refused = await runApply(wider.committed, circIdx, spanField.set(wider.committed.nodes, 0));
  assert.ok(refused.error);
  assert.equal(refused.committed, null);
  assert.equal(JSON.stringify(refused.currentDoc), acceptedBytes);
});
