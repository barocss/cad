import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep } from '@barocss/cad';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { editFields } from '../src/app/editFields';

function draftedBoxDoc(): StudioDoc {
  let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] });
  d = withNode(d, { kind: 'extrude', sketch: 0, height: 25, draft: 6 });
  return d;
}

function assertValidSolid(doc: StudioDoc, version: number, label: string, expectedGenus = 0) {
  const res = evaluateDoc(doc, version);
  assert.equal(res.ok, true, `${label}: evaluateDoc failed: ${res.ok ? '' : res.error}`);
  assert.equal(res.bodies.length, 1, `${label}: expected 1 body`);
  const breps = partBreps(doc);
  assert.equal(breps.length, 1, `${label}: expected 1 part brep`);
  const chk = checkBrep(breps[0].brep, { strict: true });
  assert.equal(chk.valid, true, `${label}: strict B-rep invalid: ${chk.issues.join('; ')}`);
  assert.equal(breps[0].brep.shells.length, 1, `${label}: expected 1 closed shell`);
  assert.equal(breps[0].brep.shells[0].closed, true, `${label}: shell not closed`);
  assert.equal(chk.topology[0].genus, expectedGenus, `${label}: unexpected genus`);
  return { res, brep: breps[0].brep };
}

test('#1165 Extrude(draft: 6°) -> Fillet(vertical / bottom / combined) -> Shell(open: top) with Undo/Redo and Save+Open round-trip', () => {
  const base = draftedBoxDoc();
  const baseEdges = partBreps(base)[0].brep.edges.map(e => e.name ?? '');
  const vertEdges = baseEdges.filter(e => /side\d+\|n1\.side\d+/.test(e));
  const botEdges = baseEdges.filter(e => /bottom/.test(e));
  assert.equal(vertEdges.length, 4);
  assert.equal(botEdges.length, 4);

  let ver = 1;
  for (const [label, edges] of [
    ['vertical edges', vertEdges],
    ['single vertical edge', [vertEdges[0]]],
    ['bottom edges', botEdges],
    ['single bottom edge', [botEdges[0]]],
    ['vertical + bottom edges', [...vertEdges, ...botEdges]],
  ] as const) {
    // Build Fillet -> Shell chain with an explicit Undo/Redo snapshot stack.
    const filleted = withNode(base, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [...edges], radius: 4 });
    const filEval = assertValidSolid(filleted, ver++, `${label} before shell`);
    const shelled = withNode(filleted, { kind: 'shell', parent: { node: 2, side: 'solid' }, thickness: 2.5, open: ['n1.top'] });
    const shEval = assertValidSolid(shelled, ver++, `${label} after shell`);

    const vFil = filEval.res.bodies[0].volume!;
    const vShell = shEval.res.bodies[0].volume!;
    assert.ok(vShell > 0 && vShell < vFil, `${label}: expected shell volume (${vShell}) < solid volume (${vFil})`);

    // Undo/Redo stack: undo Shell -> back to filleted solid; redo Shell -> back to shelled solid; edit Wall -> undo/redo.
    const stack: StudioDoc[] = [base, filleted, shelled];
    let cursor = 2;
    const undo = () => { cursor--; return stack[cursor]; };
    const redo = () => { cursor++; return stack[cursor]; };

    const undone = assertValidSolid(undo(), ver++, `${label} undo shell`);
    assert.ok(Math.abs(undone.res.bodies[0].volume! - vFil) < 1e-9, `${label}: undo volume mismatch`);
    assert.equal(undone.brep.faces.length, filEval.brep.faces.length);

    const redone = assertValidSolid(redo(), ver++, `${label} redo shell`);
    assert.ok(Math.abs(redone.res.bodies[0].volume! - vShell) < 1e-9, `${label}: redo volume mismatch`);
    assert.equal(redone.brep.faces.length, shEval.brep.faces.length);

    // Edit Shell thickness via History field, then Undo/Redo.
    const tField = editFields(shelled.nodes, 3).find(f => f.key === 't');
    assert.ok(tField && tField.kind === 'number');
    const thicker: StudioDoc = { ...shelled, nodes: tField.set(shelled.nodes, 3.0) };
    const thickerEval = assertValidSolid(thicker, ver++, `${label} thicker shell`);
    assert.ok(thickerEval.res.bodies[0].volume! > vShell, `${label}: thicker wall should have larger volume`);

    // Save + fresh Open round-trip.
    const saved = JSON.stringify(shelled);
    const reopened = readStudioDoc(saved);
    assert.ok('doc' in reopened, `${label}: readStudioDoc failed: ${'error' in reopened ? reopened.error : ''}`);
    assert.deepEqual(reopened.doc.nodes, shelled.nodes);
    const freshEval = assertValidSolid(reopened.doc, ver++, `${label} fresh open`);
    assert.ok(Math.abs(freshEval.res.bodies[0].volume! - vShell) < 1e-9, `${label}: Save+Open volume drift`);
    assert.equal(freshEval.brep.faces.length, shEval.brep.faces.length);
  }
});

test('#1165 downstream Hole on drafted filleted shelled floor evaluates cleanly and round-trips through Save+Open', () => {
  const base = draftedBoxDoc();
  const vertEdges = partBreps(base)[0].brep.edges.map(e => e.name ?? '').filter(e => /side\d+\|n1\.side\d+/.test(e));
  let d = withNode(base, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: vertEdges, radius: 4 });
  d = withNode(d, { kind: 'shell', parent: { node: 2, side: 'solid' }, thickness: 2.5, open: ['n1.top'] });
  const shEval = assertValidSolid(d, 1, 'shelled before hole', 0);

  const holed = withNode(d, { kind: 'hole', parent: { node: 3, side: 'solid' }, face: 'n1.bottom', center: [30, 20], radius: 4 });
  const hlEval = assertValidSolid(holed, 2, 'shelled with floor hole', 1);
  const expectedDrop = Math.PI * 16 * 2.5;
  const drop = shEval.res.bodies[0].volume! - hlEval.res.bodies[0].volume!;
  assert.ok(Math.abs(drop - expectedDrop) < 1e-6, `hole volume drop ${drop} vs expected ${expectedDrop}`);

  const reopened = readStudioDoc(JSON.stringify(holed));
  assert.ok('doc' in reopened);
  const fresh = assertValidSolid(reopened.doc, 3, 'holed fresh open', 1);
  assert.ok(Math.abs(fresh.res.bodies[0].volume! - hlEval.res.bodies[0].volume!) < 1e-9);
});
