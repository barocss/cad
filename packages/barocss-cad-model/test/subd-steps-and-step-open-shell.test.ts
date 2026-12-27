import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  brepSurfaceArea,
  checkBrep,
  importStep,
  stepValidationProperties,
} from '@barocss/cad';
import { editFields } from '../src/app/editFields';
import { boxCage } from '../src/app/primitives';
import { emptyDoc, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, exportStudioStep, snapshotOf } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { updateSubdCage } from '../src/subd/cageProvenance';

const repoRoot = resolve(import.meta.dirname, '../../..');

function openBoxDoc(steps?: 1 | 2 | 3): StudioDoc {
  const full = boxCage(30, 24, 18, 1, [0, 0, 0]);
  return {
    ...emptyDoc(),
    nodes: [
      {
        id: 'n0',
        kind: 'subd',
        name: 'Open box',
        cage: { ...full, faces: full.faces.slice(1) },
        ...(steps !== undefined ? { steps } : {}),
      },
    ],
  };
}

test('.bcad subd node defaults steps to 1 when omitted, preserves steps: 2 across JSON/readStudioDoc/evaluateDoc round-trip, and rejects invalid steps', () => {
  const omittedText = JSON.stringify(openBoxDoc());
  const read1 = readStudioDoc(omittedText);
  assert.ok('doc' in read1, 'error' in read1 ? read1.error : '');
  const s1Node = read1.doc.nodes[0];
  assert.equal(s1Node.kind, 'subd');
  assert.equal(Object.hasOwn(s1Node, 'steps'), false, 'omitted steps stays absent for backward compatibility');
  const eval1 = evaluateDoc(read1.doc, 0);
  assert.ok(eval1.ok);
  assert.equal(eval1.bodies[0].subd?.steps, 1);

  const steps2Text = JSON.stringify(openBoxDoc(2));
  const read2 = readStudioDoc(steps2Text);
  assert.ok('doc' in read2, 'error' in read2 ? read2.error : '');
  const s2Node = read2.doc.nodes[0];
  assert.equal(s2Node.kind, 'subd');
  assert.equal(s2Node.steps, 2);

  const reencoded = readStudioDoc(JSON.stringify(read2.doc));
  assert.ok('doc' in reencoded);
  assert.equal(reencoded.doc.nodes[0].kind === 'subd' && reencoded.doc.nodes[0].steps, 2);

  const eval2 = evaluateDoc(reencoded.doc, 0);
  assert.ok(eval2.ok);
  const b1 = eval1.bodies[0];
  const b2 = eval2.bodies[0];
  const brep1 = snapshotOf(read1.doc).outputs[0].brep;
  const brep2 = snapshotOf(reencoded.doc).outputs[0].brep;
  assert.equal(b2.subd?.steps, 2);
  assert.ok(brep2.faces.length > brep1.faces.length, `steps=2 faces (${brep2.faces.length}) > steps=1 (${brep1.faces.length})`);
  assert.ok((b2.subd?.maxDeviation ?? Infinity) < (b1.subd?.maxDeviation ?? 0) / 3, 'steps=2 reduces G1 cap deviation significantly');
  assert.equal(checkBrep(brep2, { strict: true }).valid, true);

  const steps3Text = JSON.stringify(openBoxDoc(3));
  const read3 = readStudioDoc(steps3Text);
  assert.ok('doc' in read3, 'error' in read3 ? read3.error : '');
  const s3Node = read3.doc.nodes[0];
  assert.equal(s3Node.kind, 'subd');
  assert.equal(s3Node.steps, 3);
  const reencoded3 = readStudioDoc(JSON.stringify(read3.doc));
  assert.ok('doc' in reencoded3);
  assert.equal(reencoded3.doc.nodes[0].kind === 'subd' && reencoded3.doc.nodes[0].steps, 3);
  const eval3 = evaluateDoc(reencoded3.doc, 0);
  assert.ok(eval3.ok);
  const b3 = eval3.bodies[0];
  const brep3 = snapshotOf(reencoded3.doc).outputs[0].brep;
  assert.equal(b3.subd?.steps, 3);
  assert.ok(brep3.faces.length > brep2.faces.length, `steps=3 faces (${brep3.faces.length}) > steps=2 (${brep2.faces.length})`);
  assert.ok((b3.subd?.maxDeviation ?? Infinity) < (b2.subd?.maxDeviation ?? 0) / 3, 'steps=3 reduces G1 cap deviation significantly');
  assert.equal(checkBrep(brep3, { strict: true }).valid, true);

  const badDoc = { ...emptyDoc(), nodes: [{ id: 'n0', kind: 'subd', name: 'Bad', cage: boxCage(10, 10, 10, 1, [0, 0, 0]), steps: 4 }] };
  const badRead = readStudioDoc(JSON.stringify(badDoc));
  assert.ok('error' in badRead && /1, 2, or 3/.test(badRead.error));
});

test('editFields exposes SubD refinement steps toggle and updateSubdCage preserves steps: 2', () => {
  const doc = openBoxDoc();
  const fields = editFields(doc.nodes, 0, doc.parameters);
  const stepsField = fields.find(f => f.kind === 'choice' && f.key === 'steps');
  assert.ok(stepsField && stepsField.kind === 'choice', 'subd exposes steps choice field');
  assert.equal(stepsField.get(doc.nodes), '1');

  const promotedNodes = stepsField.set(doc.nodes, '2');
  assert.equal(promotedNodes[0].kind === 'subd' && promotedNodes[0].steps, 2);

  // Cage edit must preserve steps: 2
  const subd = promotedNodes[0];
  assert.equal(subd.kind, 'subd');
  const edited = updateSubdCage(subd, {
    ...subd.cage,
    positions: subd.cage.positions.map((v, i) => (i % 3 === 2 ? v + 2 : v)),
  });
  assert.equal(edited.steps, 2);

  const promoted3Nodes = stepsField.set(promotedNodes, '3');
  assert.equal(promoted3Nodes[0].kind === 'subd' && promoted3Nodes[0].steps, 3);
  const subd3 = promoted3Nodes[0];
  assert.equal(subd3.kind, 'subd');
  const edited3 = updateSubdCage(subd3, {
    ...subd3.cage,
    positions: subd3.cage.positions.map((v, i) => (i % 3 === 2 ? v + 2 : v)),
  });
  assert.equal(edited3.steps, 3);

  const demotedNodes = stepsField.set(promoted3Nodes, '1');
  assert.equal(demotedNodes[0].kind, 'subd');
  assert.equal(Object.hasOwn(demotedNodes[0], 'steps'), false, 'resetting steps to 1 keeps node minimal');
});

test('d1339-open-subd.bcad exports OPEN_SHELL STEP (at steps: 1, 2, and 3) and round-trips through importStep strictly', () => {
  const raw = readFileSync(resolve(repoRoot, 'packages/barocss-cad/test/fixtures/d1339-open-subd.bcad'), 'utf8');
  const read = readStudioDoc(raw);
  assert.ok('doc' in read, 'error' in read ? read.error : '');

  for (const steps of [1, 2, 3] as const) {
    const doc: StudioDoc = steps === 1
      ? read.doc
      : {
          ...read.doc,
          nodes: read.doc.nodes.map(n => (n.kind === 'subd' ? { ...n, steps } : n)),
        };
    const ev = evaluateDoc(doc, 0);
    assert.ok(ev.ok);
    const srcBrep = snapshotOf(doc).outputs[0].brep;
    assert.equal(srcBrep.bodies[0].kind, 'sheet');
    assert.equal(ev.bodies[0].subd?.steps, steps);

    const exported = exportStudioStep(doc, { name: `d1339-s${steps}`, timestamp: '2026-12-01T00:00:00' });
    assert.match(exported.text, /=OPEN_SHELL\(/);
    assert.match(exported.text, /=SHELL_BASED_SURFACE_MODEL\(/);
    assert.match(exported.text, /=MANIFOLD_SURFACE_SHAPE_REPRESENTATION\(/);
    assert.equal(exported.omitted?.some(item => item.includes('Bounding-box validation')), false);

    const props = stepValidationProperties(exported.text);
    assert.equal(props.volume, undefined);
    assert.ok(props.area !== undefined && props.area > 0);
    assert.ok(props.box !== undefined);

    const imported = importStep(exported.text, { id: `d1339_rt_s${steps}` });
    assert.equal(checkBrep(imported, { strict: true }).valid, true);
    assert.equal(imported.bodies[0].kind, 'sheet');
    assert.equal(imported.shells[0].closed, false);
    assert.equal(imported.faces.length, srcBrep.faces.length);
    const srcArea = brepSurfaceArea(srcBrep);
    const rtArea = brepSurfaceArea(imported);
    assert.ok(Math.abs(rtArea - srcArea) <= 1e-4 * srcArea);
  }
});
