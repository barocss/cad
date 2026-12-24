import test from 'node:test';
import assert from 'node:assert/strict';
import { blindDrillPointHeight, checkBrep, faceGeometry, massPropertiesOf } from '@barocss/cad';
import { commandById, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { holeCallout } from '../src/drawing/callout';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps, type BodyResult } from '../src/engine/evaluate';
import { CommandStack } from '../src/history/commandStack';

const holeCmd = commandById('hole')!;
const chamferCmd = commandById('chamfer')!;

function evalBodies(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.detail}`);
  return res.bodies;
}

function faceCtx(doc: StudioDoc, faceName: string): Ctx {
  const bodies = evalBodies(doc);
  const face = bodies[0].mesh.faces.find(f => f.name === faceName || f.name.split('+')[0] === faceName);
  assert.ok(face, `expected face ${faceName}`);
  return { doc, bodies, selection: { faces: [{ body: 0, face: face.index }], edges: [], bodies: [] } };
}

function edgeCtx(doc: StudioDoc, edgeName: string): Ctx {
  const bodies = evalBodies(doc);
  const edge = bodies[0].mesh.edges.find(e => e.names.includes(edgeName));
  assert.ok(edge, `expected edge ${edgeName}`);
  return { doc, bodies, selection: { faces: [], edges: [{ body: 0, edge: edge.index }], bodies: [] } };
}

function near(actual: number, expected: number, tol = 1e-6, label = ''): void {
  assert.ok(
    Number.isFinite(actual) && Number.isFinite(expected) && Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}${actual} vs ${expected} (tol ${tol})`,
  );
}

function verifyStrictNative(doc: StudioDoc, expectedGenus: number, expectedVolume: number, label: string) {
  const [body] = evalBodies(doc);
  const [native] = partBreps(doc);
  const check = checkBrep(native.brep, { strict: true });
  assert.ok(check.valid, `${label}: strict checkBrep failed: ${check.issues.join('; ')}`);
  assert.equal(check.topology.length, 1);
  assert.equal(check.topology[0].shells, 1);
  assert.equal(check.topology[0].genus, expectedGenus, `${label}: genus`);
  const mp = massPropertiesOf({ brep: native.brep } as never);
  near(mp.volume, expectedVolume, 1e-6 * expectedVolume, `${label}: native volume`);
  near(body.volume!, expectedVolume, 0.5, `${label}: body volume`);
  return native.brep;
}

test('DETAIL-03 controls: ordinary circular Through Hole and Through Hole with upstream Chamfer', () => {
  const plate = rectanglePart(40, 40, 12);

  // Control 1: ordinary circular Through Hole
  const ctx1 = faceCtx(plate, 'n1.top');
  const thruDoc = holeCmd.build!(ctx1, { ...holeCmd.defaults!(ctx1), type: 'through', d: 6, x: 20, y: 20 });
  const thruBrep = verifyStrictNative(thruDoc, 1, 40 * 40 * 12 - Math.PI * 9 * 12, 'control through');
  assert.ok(thruBrep.faces.some(f => f.name === 'n1.top'), 'target face ownership preserved');

  // Control 2: Through Hole with upstream Chamfer
  const chCtx = edgeCtx(plate, 'n1.side0|n1.top');
  const chamfered = chamferCmd.build!(chCtx, { ...chamferCmd.defaults!(chCtx), d: 2 });
  const holeCtx = faceCtx(chamfered, 'n1.top');
  const chHoleDoc = holeCmd.build!(holeCtx, { ...holeCmd.defaults!(holeCtx), type: 'through', d: 6, x: 20, y: 20 });
  const chHoleBrep = verifyStrictNative(chHoleDoc, 1, 40 * 40 * 12 - 0.5 * 4 * 40 - Math.PI * 9 * 12, 'control chamfer+hole');
  assert.ok(chHoleBrep.faces.some(f => f.name === 'n1.top'), 'target face ownership preserved after upstream chamfer');
  assert.equal((chHoleDoc.nodes.at(-1) as { face?: string }).face, 'n1.top');
});

test('DETAIL-03 command creation: Through/Blind Countersink, Through/Blind Counterbore, and Blind-Drill + Counterbore', () => {
  const plate = rectanglePart(40, 40, 18);
  const ctx = faceCtx(plate, 'n1.top');
  const base = holeCmd.defaults!(ctx);

  // 1. Through Countersink
  const thruCsk = holeCmd.build!(ctx, { ...base, type: 'countersink', tend: 'through', d: 6, csd: 12, x: 20, y: 20 });
  const cskNode = thruCsk.nodes.at(-1)!;
  assert.equal(cskNode.kind, 'hole');
  assert.equal(cskNode.face, 'n1.top');
  assert.equal(cskNode.depth, undefined);
  assert.equal(cskNode.countersink, 12);
  const t = 3, frustum = (Math.PI * t / 3) * (36 + 18 + 9);
  const thruCskVol = 40 * 40 * 18 - Math.PI * 9 * (18 - t) - frustum;
  const thruCskBrep = verifyStrictNative(thruCsk, 1, thruCskVol, 'through csk');
  const cones = thruCskBrep.faces.filter(f => f.analytic?.kind === 'cone');
  assert.equal(cones.length, 2);
  for (const cf of cones) {
    assert.equal(cf.analytic!.kind, 'cone');
    if (cf.analytic!.kind === 'cone') near(cf.analytic!.halfAngle, Math.PI / 4, 1e-12, '90° csk cone');
  }
  assert.equal(holeCallout(thruCsk.nodes, 'n2.side0|n1.top'), 'Ø6 THRU  CSK Ø12 × 90°');

  // 2. Blind Countersink (new bounded creation profile)
  const blindCsk = holeCmd.build!(ctx, { ...base, type: 'countersink', tend: 'blind', d: 6, csd: 12, depth: 10, x: 20, y: 20 });
  const blindCskNode = blindCsk.nodes.at(-1)!;
  assert.equal(blindCskNode.kind, 'hole');
  assert.equal(blindCskNode.depth, 10);
  assert.equal(blindCskNode.countersink, 12);
  assert.equal(blindCskNode.face, 'n1.top');
  const blindCskVol = 40 * 40 * 18 - Math.PI * 9 * (10 - t) - frustum;
  const blindCskBrep = verifyStrictNative(blindCsk, 0, blindCskVol, 'blind csk');
  const floorFace = blindCskBrep.faces.find(f => f.name === 'n2.bottom');
  assert.ok(floorFace);
  const floorGeom = faceGeometry(floorFace);
  assert.equal(floorGeom.kind, 'plane');
  if (floorGeom.kind === 'plane') near(floorGeom.o[2], 18 - 10, 1e-9, 'blind csk floor Z');
  assert.equal(holeCallout(blindCsk.nodes, 'n2.side0|n1.top'), 'Ø6 × 10 DEEP  CSK Ø12 × 90°');

  // 3. Through Counterbore (atomic single hole node, #5270)
  const thruCb = holeCmd.build!(ctx, { ...base, type: 'counterbore', tend: 'through', d: 6, cd: 12, ch: 4, x: 20, y: 20 });
  assert.equal(thruCb.nodes.length, plate.nodes.length + 1);
  const thruCbVol = 40 * 40 * 18 - Math.PI * 9 * 18 - Math.PI * (36 - 9) * 4;
  const thruCbBrep = verifyStrictNative(thruCb, 1, thruCbVol, 'through cbore');
  const shoulder = faceGeometry(thruCbBrep.faces.find(f => f.name?.startsWith('n2.') && faceGeometry(f).kind === 'plane')!);
  assert.equal(shoulder.kind, 'plane');
  if (shoulder.kind === 'plane') near(shoulder.o[2], 18 - 4, 1e-9, 'through cbore shoulder Z');
  assert.equal(holeCallout(thruCb.nodes, 'n2.side0|n1.top'), 'Ø6 THRU  CBORE Ø12 × 4 DEEP');

  // 4. Blind Counterbore (atomic single hole node, #5270)
  const blindCb = holeCmd.build!(ctx, { ...base, type: 'counterbore', tend: 'blind', d: 6, depth: 11, cd: 12, ch: 4, x: 20, y: 20 });
  assert.equal(blindCb.nodes.length, plate.nodes.length + 1);
  const blindCbVol = 40 * 40 * 18 - Math.PI * 36 * 4 - Math.PI * 9 * (11 - 4);
  const blindCbBrep = verifyStrictNative(blindCb, 0, blindCbVol, 'blind cbore');
  const blindPlanes = blindCbBrep.faces.filter(f => f.name?.startsWith('n2.') && faceGeometry(f).kind === 'plane').map(f => faceGeometry(f));
  const blindZs = blindPlanes.map(g => (g.kind === 'plane' ? g.o[2] : NaN)).sort((a, b) => a - b);
  assert.equal(blindZs.length, 2);
  near(blindZs[0], 18 - 11, 1e-9, 'blind cbore floor Z');
  near(blindZs[1], 18 - 4, 1e-9, 'blind cbore shoulder Z');
  assert.equal(holeCallout(blindCb.nodes, 'n2.side0|n1.top'), 'Ø6 × 11 DEEP  CBORE Ø12 × 4 DEEP');

  // 5. Blind-Drill (118° conical tip) + Counterbore shoulder
  const drillDoc = holeCmd.build!(ctx, { ...base, type: 'blind-drill', d: 6, drillDepth: 10, x: 20, y: 20 });
  const drillCbDoc = withNode(drillDoc, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [20, 20], radius: 6, depth: 4, face: 'n1.top' });
  const tipH = blindDrillPointHeight(3);
  const drillCbVol = 40 * 40 * 18 - Math.PI * 36 * 4 - Math.PI * 9 * (10 - 4) - (Math.PI * 9 * tipH) / 3;
  const drillCbBrep = verifyStrictNative(drillCbDoc, 0, drillCbVol, 'blind-drill + cbore');
  const tipCones = drillCbBrep.faces.filter(f => f.analytic?.kind === 'cone');
  assert.equal(tipCones.length, 2);
  for (const tf of tipCones) {
    if (tf.analytic?.kind === 'cone') {
      near(tf.analytic.halfAngle, 59 * Math.PI / 180, 1e-12, '118° drill tip');
      near(tf.analytic.origin[2], 18 - 10 - tipH, 1e-6, 'tip apex Z');
    }
  }

  // Creation refusals for out-of-range dimensions
  assert.throws(() => holeCmd.build!(ctx, { ...base, type: 'countersink', tend: 'blind', d: 6, csd: 12, depth: 3, x: 20, y: 20 }), /90° countersink depth/);
  assert.throws(() => holeCmd.build!(ctx, { ...base, type: 'countersink', tend: 'blind', d: 6, csd: 12, depth: 2, x: 20, y: 20 }), /90° countersink depth/);
  assert.throws(() => holeCmd.build!(ctx, { ...base, type: 'counterbore', tend: 'blind', d: 6, cd: 12, ch: 4, depth: 4, x: 20, y: 20 }), /greater than the counterbore depth/);
  assert.throws(() => holeCmd.build!(ctx, { ...base, type: 'counterbore', tend: 'blind', d: 6, cd: 12, ch: 4, depth: 2, x: 20, y: 20 }), /greater than the counterbore depth/);
  assert.throws(() => holeCmd.build!(ctx, { ...base, type: 'counterbore', tend: 'through', d: 8, cd: 8, ch: 4, x: 20, y: 20 }), /wider than the hole/);
  assert.throws(() => holeCmd.build!(ctx, { ...base, type: 'countersink', tend: 'through', d: 8, csd: 6, x: 20, y: 20 }), /wider than the hole/);
});

test('DETAIL-03 History lifecycle: editable dimensions, refused out-of-range edits, Undo/Redo, and Save + fresh Open', async () => {
  // Build a plate with upstream Chamfer + Blind Countersink + Through Counterbore
  const plate = rectanglePart(60, 40, 16);
  const chCtx = edgeCtx(plate, 'n1.side0|n1.top');
  const chamfered = chamferCmd.build!(chCtx, { ...chamferCmd.defaults!(chCtx), d: 2 });
  const cskCtx = faceCtx(chamfered, 'n1.top');
  const withCsk = holeCmd.build!(cskCtx, { ...holeCmd.defaults!(cskCtx), type: 'countersink', tend: 'blind', d: 6, csd: 12, depth: 9, x: 18, y: 20 });
  const cbCtx = faceCtx(withCsk, 'n1.top');
  const initialDoc = holeCmd.build!(cbCtx, { ...holeCmd.defaults!(cbCtx), type: 'counterbore', tend: 'through', d: 5, cd: 10, ch: 4, x: 42, y: 20 });

  const volumeFor = (H: number, ch: number, cskD: number, cskDepth: number, cbD: number, cbDepth: number) => {
    const r = 3, R = cskD / 2, t = R - r;
    const frustum = (Math.PI * t / 3) * (R * R + R * r + r * r);
    const blindCsk = frustum + Math.PI * r * r * (cskDepth - t);
    const thruCb = Math.PI * 2.5 * 2.5 * H + Math.PI * ((cbD / 2) ** 2 - 2.5 * 2.5) * cbDepth;
    return 60 * 40 * H - 0.5 * ch * ch * 60 - blindCsk - thruCb;
  };

  verifyStrictNative(initialDoc, 1, volumeFor(16, 2, 12, 9, 10, 4), 'initial combined');

  const stack = new CommandStack<StudioDoc>(initialDoc);
  const cskIndex = 3, cbIndex = 4;

  // Helper: apply an editable field change via editFields, refusing invalid edits without pushing to history
  function applyEdit(index: number, key: string, value: number, label: string): boolean {
    const current = stack.doc;
    const beforeJSON = JSON.stringify(current);
    const field = editFields(current.nodes, index, current.parameters).find(f => f.key === key);
    assert.ok(field && field.kind === 'number', `missing numeric field ${key} on node ${index}`);
    const candidate: StudioDoc = { ...current, nodes: field.set(current.nodes, value) };
    const result = evaluateDoc(candidate, 1);
    if (!result.ok) {
      assert.equal(JSON.stringify(stack.doc), beforeJSON, 'accepted doc unchanged on refusal');
      return false;
    }
    stack.push(candidate, label);
    return true;
  }

  // Valid edit 1: Countersink Ø 12 -> 10
  assert.equal(applyEdit(cskIndex, 'csk', 10, 'Countersink Ø 10'), true);
  const state1 = stack.doc;
  verifyStrictNative(state1, 1, volumeFor(16, 2, 10, 9, 10, 4), 'after csk 10');

  // Valid edit 2: Counterbore depth 4 -> 6
  assert.equal(applyEdit(cbIndex, 'cbDepth', 6, 'Counterbore depth 6'), true);
  const state2 = stack.doc;
  verifyStrictNative(state2, 1, volumeFor(16, 2, 10, 9, 10, 6), 'after cbore depth 6');

  // Refused out-of-range edits leave accepted state2 and Undo/Redo stack untouched
  const historyBeforeRefusal = { undo: stack.depth.undo, redo: stack.depth.redo, doc: JSON.stringify(stack.doc) };
  assert.equal(applyEdit(cskIndex, 'csk', 6, 'refused csk == dia'), false);
  assert.equal(applyEdit(cskIndex, 'depth', 2, 'refused blind depth == cone depth'), false);
  assert.equal(applyEdit(cskIndex, 'depth', 1, 'refused blind depth < cone depth'), false);
  assert.equal(applyEdit(cbIndex, 'cbDia', 5, 'refused cbore dia == pilot dia'), false);
  assert.equal(applyEdit(cbIndex, 'cbDepth', 0, 'refused cbore depth 0'), false);
  assert.equal(stack.depth.undo, historyBeforeRefusal.undo);
  assert.equal(stack.depth.redo, historyBeforeRefusal.redo);
  assert.equal(JSON.stringify(stack.doc), historyBeforeRefusal.doc);

  // Undo -> state1 -> Undo -> initialDoc -> Redo -> state1 -> Redo -> state2
  stack.undo();
  assert.deepEqual(stack.doc, state1);
  verifyStrictNative(stack.doc, 1, volumeFor(16, 2, 10, 9, 10, 4), 'undo to state1');

  stack.undo();
  assert.deepEqual(stack.doc, initialDoc);
  verifyStrictNative(stack.doc, 1, volumeFor(16, 2, 12, 9, 10, 4), 'undo to initial');

  stack.redo();
  assert.deepEqual(stack.doc, state1);
  stack.redo();
  assert.deepEqual(stack.doc, state2);
  verifyStrictNative(stack.doc, 1, volumeFor(16, 2, 10, 9, 10, 6), 'redo to state2');

  // Save + fresh Open container round-trip
  const bytes = encodeStudioFile(stack.doc);
  const opened = await readStudioFile(bytes);
  assert.ok('doc' in opened, 'error' in opened ? opened.error : 'expected opened StudioDoc');
  assert.deepEqual(opened.doc, state2);
  const reopenedBrep = verifyStrictNative(opened.doc, 1, volumeFor(16, 2, 10, 9, 10, 6), 'reopened state2');
  assert.ok(reopenedBrep.faces.some(f => f.name === 'n1.top'), 'target face preserved after fresh Open');
  assert.equal((opened.doc.nodes[cskIndex] as { face?: string }).face, 'n1.top');
  assert.equal((opened.doc.nodes[cbIndex] as { face?: string }).face, 'n1.top');

  // Editable dimensions remain live after fresh Open
  const postOpenDepth = editFields(opened.doc.nodes, cskIndex, opened.doc.parameters).find(f => f.key === 'depth')!;
  assert.ok(postOpenDepth && postOpenDepth.kind === 'number');
  const postEdited: StudioDoc = { ...opened.doc, nodes: postOpenDepth.set(opened.doc.nodes, 11) };
  verifyStrictNative(postEdited, 1, volumeFor(16, 2, 10, 11, 10, 6), 'post-Open blind csk depth edit');
});
