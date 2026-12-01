import test from 'node:test';
import assert from 'node:assert/strict';
import { commandById } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { CommandStack } from '../src/history/commandStack';
import { rectanglePart, emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { captureSignatures } from '../src/engine/references';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';

const pi = Math.PI;
const near = (a: number, b: number, rel = 1e-9) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(b));

function evalOk(doc: StudioDoc) {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, !res.ok ? `${res.error.title}: ${res.error.detail}` : '');
  return res;
}

test('Chamfer command supports equal, two-distance, distance-angle, and flip profiles with typed input refusals', () => {
  const base = rectanglePart(40, 30, 20);
  const res = evalOk(base);
  const topFaceIdx = res.bodies[0].mesh.faces.findIndex(f => f.name === 'n1.top');
  assert.ok(topFaceIdx >= 0);

  const cmd = commandById('chamfer')!;
  assert.ok(cmd);

  // Face selection picks all 4 top edges
  const ctx = {
    doc: base,
    bodies: res.bodies,
    selection: { faces: [{ body: 0, face: topFaceIdx }], edges: [], bodies: [] },
  };
  assert.equal(cmd.available(ctx).ok, true);
  assert.deepEqual(cmd.defaults!(ctx), { profile: 'equal', distance: 2, distance2: 4, angle: 30, flip: 'no' });

  // Equal mode keeps 'Distance' label for backwards compatibility
  const equalFields = cmd.fields!(ctx, { profile: 'equal', distance: 2 });
  assert.equal(equalFields.find(f => f.key === 'distance')?.label, 'Distance');
  const twoDistFields = cmd.fields!(ctx, { profile: 'two-distance', distance: 2, distance2: 5 });
  assert.equal(twoDistFields.find(f => f.key === 'distance')?.label, 'Distance 1');
  assert.equal(twoDistFields.find(f => f.key === 'distance2')?.label, 'Distance 2');

  // 1. Two-distance closed 4-edge top loop
  const twoDistDoc = captureSignatures(
    cmd.build!(ctx, { profile: 'two-distance', distance: 2, distance2: 5, flip: 'no' }),
    res.bodies,
  );
  const twoDistNode = twoDistDoc.nodes[2];
  assert.equal(twoDistNode.kind, 'chamfer');
  assert.equal(twoDistNode.distance, 2);
  assert.equal(twoDistNode.distance2, 5);
  assert.equal(twoDistNode.flip, undefined);
  const rTwo = evalOk(twoDistDoc);
  const expectedTwo = 24000 - (0.5 * 2 * 5 * 2 * (40 + 30) - 4 * (5 * 5 * 2 / 3));
  assert.ok(near(rTwo.bodies[0].volume!, expectedTwo, 1e-9), `${rTwo.bodies[0].volume} vs ${expectedTwo}`);

  // 2. Distance-angle closed 4-edge top loop with flip
  const distAngDoc = captureSignatures(
    cmd.build!(ctx, { profile: 'distance-angle', distance: 3, angle: 30, flip: 'yes' }),
    res.bodies,
  );
  const distAngNode = distAngDoc.nodes[2];
  assert.equal(distAngNode.kind, 'chamfer');
  assert.equal(distAngNode.distance, 3);
  assert.equal(distAngNode.angle, 30);
  assert.equal(distAngNode.flip, true);
  const rAng = evalOk(distAngDoc);
  const legSide = 3 * Math.tan(30 * pi / 180);
  const expectedAng = 24000 - (0.5 * 3 * legSide * 2 * (40 + 30) - 4 * (3 * 3 * legSide / 3));
  assert.ok(near(rAng.bodies[0].volume!, expectedAng, 1e-9), `${rAng.bodies[0].volume} vs ${expectedAng}`);

  // 3. Invalid command inputs are refused with VALUE
  assert.throws(() => cmd.build!(ctx, { profile: 'two-distance', distance: 2, distance2: 0 }), /\[VALUE\]/);
  assert.throws(() => cmd.build!(ctx, { profile: 'distance-angle', distance: 2, angle: 90 }), /\[VALUE\]/);
  assert.throws(() => cmd.build!(ctx, { profile: 'distance-angle', distance: 2, angle: 0 }), /\[VALUE\]/);
});

test('History editFields, Through Hole dependency edit, oversized/stale refusal, Undo/Redo, and .bcad Save + fresh Open round-trip', async () => {
  // Control: 40×30×20 plate + Chamfer (3 mm) + Through Hole (Ø4)
  const base = rectanglePart(40, 30, 20);
  const r0 = evalOk(base);
  const doc0 = captureSignatures(
    withNode(base, { kind: 'chamfer', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], distance: 3 }),
    r0.bodies,
  );
  const r1 = evalOk(doc0);
  const docWithHole = captureSignatures(
    withNode(doc0, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [20, 15], radius: 2, face: 'n1.top' }),
    r1.bodies,
  );
  const rControl = evalOk(docWithHole);
  const expectedControl = 24000 - 0.5 * 9 * 40 - pi * 4 * 20;
  assert.ok(near(rControl.bodies[0].volume!, expectedControl, 1e-9));

  // Verify existing equal-chamfer Distance field label stays 'Distance'
  const initFields = editFields(docWithHole.nodes, 2, docWithHole.parameters);
  const dField = initFields.find(f => f.key === 'd');
  assert.ok(dField && dField.kind === 'number' && dField.label === 'Distance');

  // Use CommandStack for Undo/Redo lifecycle
  const stack = new CommandStack(docWithHole);

  // Switch Chamfer in History from Equal -> Two distances (d1=2, d2=5), preserving IDs, parent, signatures, and downstream Hole!
  const profileField = initFields.find(f => f.key === 'chamferProfile');
  assert.ok(profileField && profileField.kind === 'choice');
  const switchedNodes = profileField.set(stack.doc.nodes, 'two-distance');
  const twoFields = editFields(switchedNodes, 2, stack.doc.parameters);
  const d1Field = twoFields.find(f => f.key === 'd');
  const d2Field = twoFields.find(f => f.key === 'd2');
  assert.ok(d1Field && d1Field.kind === 'number' && d1Field.label === 'Distance 1');
  assert.ok(d2Field && d2Field.kind === 'number' && d2Field.label === 'Distance 2');

  let editedNodes = d1Field.set(switchedNodes, 2);
  editedNodes = d2Field.set(editedNodes, 5);
  const docEdited: StudioDoc = { ...stack.doc, nodes: editedNodes };
  const rEdited = evalOk(docEdited);
  const expectedEdited = 24000 - 0.5 * 2 * 5 * 40 - pi * 4 * 20;
  assert.ok(near(rEdited.bodies[0].volume!, expectedEdited, 1e-9));
  assert.deepEqual(docEdited.nodes[2].sigs, docWithHole.nodes[2].sigs);
  assert.equal(docEdited.nodes[2].id, docWithHole.nodes[2].id);
  assert.equal(docEdited.nodes[3].id, docWithHole.nodes[3].id);
  stack.push(docEdited, 'Two-distance chamfer 2x5');

  // Oversized refusal (distance2 = 50 > 30 mm top wall) leaves accepted stack.doc unchanged
  const beforeRefusal = JSON.stringify(stack.doc);
  const oversizedNodes = d2Field.set(stack.doc.nodes, 50);
  const rOversized = evaluateDoc({ ...stack.doc, nodes: oversizedNodes }, 1);
  assert.equal(rOversized.ok, false);
  assert.match(rOversized.error.detail, /RADIUS_EXCEEDS_FACE/);
  assert.equal(JSON.stringify(stack.doc), beforeRefusal);

  // Stale-edge refusal leaves accepted stack.doc unchanged
  const staleDoc: StudioDoc = {
    ...stack.doc,
    nodes: stack.doc.nodes.map((n, i) => i === 2 && n.kind === 'chamfer' ? { ...n, edges: ['n1.missing|n1.top'] } : n),
  };
  const rStale = evaluateDoc(staleDoc, 1);
  assert.equal(rStale.ok, false);
  assert.equal(rStale.error.title, 'The selected edge no longer exists');
  assert.equal(JSON.stringify(stack.doc), beforeRefusal);

  // Undo restores Control (3 mm equal chamfer + Hole); Redo restores Two-distance (2, 5 mm + Hole)
  assert.ok(stack.undo());
  assert.ok(near(evalOk(stack.doc).bodies[0].volume!, expectedControl, 1e-9));
  assert.ok(stack.redo());
  assert.ok(near(evalOk(stack.doc).bodies[0].volume!, expectedEdited, 1e-9));

  // Switch to Distance & angle (d=3, angle=30°, flip=true) and Save + fresh Open via .bcad studio file
  const switchProfile = editFields(stack.doc.nodes, 2, stack.doc.parameters).find(f => f.key === 'chamferProfile');
  assert.ok(switchProfile && switchProfile.kind === 'choice');
  const angNodes0 = switchProfile.set(stack.doc.nodes, 'distance-angle');
  const angFields = editFields(angNodes0, 2, stack.doc.parameters);
  let angNodes = (angFields.find(f => f.key === 'd') as Extract<typeof angFields[number], { kind: 'number' }>).set(angNodes0, 3);
  angNodes = (angFields.find(f => f.key === 'angle') as Extract<typeof angFields[number], { kind: 'number' }>).set(angNodes, 30);
  angNodes = (angFields.find(f => f.key === 'flip') as Extract<typeof angFields[number], { kind: 'choice' }>).set(angNodes, 'yes');
  const docAngle: StudioDoc = { ...stack.doc, nodes: angNodes };
  const rAngle = evalOk(docAngle);
  const expectedAngle = 24000 - 0.5 * 3 * (3 * Math.tan(30 * pi / 180)) * 40 - pi * 4 * 20;
  assert.ok(near(rAngle.bodies[0].volume!, expectedAngle, 1e-9));

  const encoded = encodeStudioFile(docAngle);
  const reopened = await readStudioFile(encoded);
  assert.ok('doc' in reopened, 'error' in reopened ? reopened.error : '');
  const reopenedNode = reopened.doc.nodes[2];
  assert.equal(reopenedNode.kind, 'chamfer');
  assert.equal(reopenedNode.distance, 3);
  assert.equal(reopenedNode.angle, 30);
  assert.equal(reopenedNode.flip, true);
  assert.equal(reopenedNode.distance2, undefined);
  assert.ok(near(evalOk(reopened.doc).bodies[0].volume!, expectedAngle, 1e-9));
});

test('Issue #1170: chamfer on 360° revolve seam and fillet tangent edges returns TANGENT_FACES matching fillet while sharp edges succeed', () => {
  let d = withNode(emptyDoc(), {
    kind: 'sketch', profile: 'polygon',
    points: [[10, 0], [30, 0], [30, 8], [22, 8], [22, 22], [30, 22], [30, 30], [10, 30]],
  });
  d = withNode(d, { kind: 'revolve', sketch: 0, axis: 'y', angle: 360 });
  const brep = partBreps(d)[0].brep;
  const seamEdges = brep.edges.filter((e): e is typeof e & { name: string } => {
    if (!e.name) return false;
    const parts = e.name.split('|').map(s => s.replace(/#\d+/g, ''));
    return parts.length === 2 && parts[0] === parts[1];
  });
  assert.ok(seamEdges.length >= 2);
  for (const seam of seamEdges) {
    const rFillet = evaluateDoc(withNode(d, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [seam.name], radius: 1.5 }), 1);
    const rChamfer = evaluateDoc(withNode(d, { kind: 'chamfer', parent: { node: 1, side: 'solid' }, edges: [seam.name], distance: 1.5 }), 1);
    assert.equal(rFillet.ok, false);
    assert.equal(rChamfer.ok, false);
    if (!rFillet.ok && !rChamfer.ok) {
      assert.equal(rChamfer.error.code, 'TANGENT_FACES');
      assert.equal(rChamfer.error.code, rFillet.error.code);
      assert.equal(rChamfer.error.title, rFillet.error.title);
      assert.equal(rChamfer.error.detail, rFillet.error.detail);
    }
  }

  // Sharp rim on the same revolved solid succeeds cleanly
  const sharpRim = brep.edges.find(e => e.name === 'n1.side0#1|n1.side1#1')?.name;
  assert.ok(sharpRim);
  const rSharp = evalOk(withNode(d, { kind: 'chamfer', parent: { node: 1, side: 'solid' }, edges: [sharpRim], distance: 1.5 }));
  const expectedVol = 18176 * pi - pi * (1.5 * 1.5) * (30 - 1.5 / 3);
  assert.ok(near(rSharp.bodies[0].volume!, expectedVol, 1e-9));

  // Filleted cylinder tangent boundary edges also refuse with TANGENT_FACES matching fillet
  let cyl = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 });
  cyl = withNode(cyl, { kind: 'extrude', sketch: 0, height: 10 });
  const cylRim = partBreps(cyl)[0].brep.edges.find(e => e.name?.includes('top'))?.name;
  assert.ok(cylRim);
  cyl = withNode(cyl, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [cylRim], radius: 2 });
  const cylTan = partBreps(cyl)[0].brep.edges.find(e => e.name?.includes('n2.face') && e.name.includes('top'))?.name;
  assert.ok(cylTan);
  const rCylFillet = evaluateDoc(withNode(cyl, { kind: 'fillet', parent: { node: 2, side: 'solid' }, edges: [cylTan], radius: 1 }), 1);
  const rCylChamfer = evaluateDoc(withNode(cyl, { kind: 'chamfer', parent: { node: 2, side: 'solid' }, edges: [cylTan], distance: 1 }), 1);
  assert.equal(rCylFillet.ok, false);
  assert.equal(rCylChamfer.ok, false);
  if (!rCylFillet.ok && !rCylChamfer.ok) {
    assert.equal(rCylChamfer.error.code, 'TANGENT_FACES');
    assert.equal(rCylChamfer.error.detail, rCylFillet.error.detail);
  }
});
