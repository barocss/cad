import test from 'node:test';
import assert from 'node:assert/strict';
import type { BrepLineageTable } from '@barocss/cad';
import { evaluatePart, type BodyResult } from '../src/engine/evaluate';
import { emptyDoc, rectanglePart, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { captureSignatures, verifyReferences, type Sig } from '../src/engine/references';
import { runTool, type ChatState } from '../src/chat/tools';
import { readStudioDoc } from '../src/engine/migrate';
import { rematchNames } from '../src/engine/rematch';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

async function stateOf(doc: StudioDoc): Promise<ChatState> {
  const r = await evaluate(doc);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
  return { doc, bodies: r.bodies };
}

const parse = (content: string) => JSON.parse(content) as Record<string, unknown>;
const close = (a: number, b: number, tol = 1e-4) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

test('TNP v2 multi-turn 1: sketch vertex insert (tagged sideTags via lineage + untagged fallback)', async () => {
  // Part A: Tagged polygon sketch + through hole + vertical corner fillet.
  // Inserting a new vertex with its own tag preserves the tagged corner across Boolean & Fillet without flips or REFERENCE_MOVED.
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    points: [[0, 0], [20, 0], [20, 14], [0, 14]],
    sideTags: { outer: ['front', 'right', 'back', 'left'] },
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 8 });
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [10, 7], radius: 2 });
  const beforeFillet = await stateOf(doc);
  assert.ok(beforeFillet.bodies[0].lineage?.entries.some(e => e.opId === 'n2'), 'hole emits lineage on BodyResult');

  const cornerEdge = beforeFillet.bodies[0].mesh.edges.find(
    e => e.straight && Math.abs(e.a[0] - 20) < 1e-6 && Math.abs(e.a[1] - 14) < 1e-6,
  )!;
  assert.ok(cornerEdge, 'right-back corner edge exists');
  assert.ok(cornerEdge.names[0].includes('right') && cornerEdge.names[0].includes('back'));

  doc = captureSignatures(
    withNode(doc, { kind: 'fillet', parent: { node: 2, side: 'solid' }, edges: [cornerEdge.names[0]], radius: 2 }),
    beforeFillet.bodies,
  );
  let state = await stateOf(doc);
  const filletArea = (1 - Math.PI / 4) * 4;
  const holeVol = Math.PI * 4 * 8;
  assert.ok(close(state.bodies[0].volume!, (20 * 14 - filletArea) * 8 - holeVol));

  // Turn 1: Insert a new vertex along the front edge (with its own tag 'notch') AND shift the right wall out to x=45.
  const editRes = await runTool(
    state,
    'edit_feature',
    {
      index: 0,
      feature: {
        kind: 'sketch',
        profile: 'polygon',
        points: [[0, 0], [10, -3], [45, 0], [45, 14], [0, 14]],
        sideTags: { outer: ['front', 'notch', 'right', 'back', 'left'] },
      },
    },
    evaluate,
  );
  assert.ok(!editRes.isError, editRes.content);
  state = editRes.state;
  const filletNode = state.doc.nodes[3] as ModelNode & { edges: string[]; rematched?: Record<string, string> };
  assert.deepEqual(filletNode.edges, [cornerEdge.names[0]], 'tagged corner keeps its exact name via lineage');
  assert.equal(filletNode.rematched, undefined, 'no geometric guess needed when lineage resolves uniquely');
  // Expected volume: rectangle 45x14 + triangle base 45 height 3 (= 67.5) minus fillet minus hole
  const expectedVol = (45 * 14 + (45 * 3) / 2 - filletArea) * 8 - holeVol;
  assert.ok(close(state.bodies[0].volume!, expectedVol), `${state.bodies[0].volume} vs ${expectedVol}`);

  // Turn 2: Re-edit the fillet radius 2 -> 3 after the vertex insert & resize.
  const reFillet = await runTool(state, 'edit_feature', { index: 3, values: { r: 3 } }, evaluate);
  assert.ok(!reFillet.isError, reFillet.content);
  const expectedVolR3 = (45 * 14 + (45 * 3) / 2 - (1 - Math.PI / 4) * 9) * 8 - holeVol;
  assert.ok(close(reFillet.state.bodies[0].volume!, expectedVolR3), `${reFillet.state.bodies[0].volume} vs ${expectedVolR3}`);
});

test('TNP v2 multi-turn 2: large parameter resize across Boolean + Fillet avoids false REFERENCE_MOVED and opposite-edge flip', async () => {
  // Parameterized box W=10, D=10, H=10 with a hole and a fillet on the right-top edge (x=10).
  // Resizing W: 10 -> 40 moves the edge by 30mm while the opposite edge at x=0 is only 10mm from the old sig
  // (2 * 10 <= 30, where CLEARLY_NEARER = 2 alone would trigger REFERENCE_MOVED or flip to x=0).
  let doc: StudioDoc = { ...emptyDoc(), parameters: { W: 10, D: 10, H: 10 } };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'W' }, { parameter: 'D' }] } as ModelNode);
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: { parameter: 'H' } } as ModelNode);
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [4, 5], radius: 1.5 });
  const pre = await stateOf(doc);
  const rightTop = pre.bodies[0].mesh.edges.find(
    e => e.straight && Math.abs((e.a[0] + e.b[0]) / 2 - 10) < 1e-6 && Math.abs((e.a[2] + e.b[2]) / 2 - 10) < 1e-6,
  )!;
  assert.ok(rightTop, 'right-top edge at x=10, z=10 exists');

  doc = captureSignatures(
    withNode(doc, { kind: 'fillet', parent: { node: 2, side: 'solid' }, edges: [rightTop.names[0]], radius: 1 }),
    pre.bodies,
  );
  let state = await stateOf(doc);

  // Turn 1: 4x resize W: 10 -> 40 via set_parameters
  const t1 = await runTool(state, 'set_parameters', { set: { W: 40 } }, evaluate);
  assert.ok(!t1.isError, `large resize must not emit false REFERENCE_MOVED: ${t1.content}`);
  state = t1.state;
  const fil1 = state.doc.nodes[3] as ModelNode & { edges: string[]; sigs?: Record<string, Sig> };
  assert.deepEqual(fil1.edges, [rightTop.names[0]]);
  assert.ok(Math.abs(fil1.sigs![rightTop.names[0]].p[0] - 40) < 1e-4, 'signature followed the resized edge to x=40');
  const vol40 = 40 * 10 * 10 - Math.PI * 1.5 * 1.5 * 10 - (1 - Math.PI / 4) * 1 * 1 * 10;
  assert.ok(close(state.bodies[0].volume!, vol40), `${state.bodies[0].volume} vs ${vol40}`);

  // Turn 2: Resize again W: 40 -> 80, H: 10 -> 25
  const t2 = await runTool(state, 'set_parameters', { set: { W: 80, H: 25 } }, evaluate);
  assert.ok(!t2.isError, t2.content);
  state = t2.state;
  const vol80 = 80 * 10 * 25 - Math.PI * 1.5 * 1.5 * 25 - (1 - Math.PI / 4) * 1 * 1 * 10;
  assert.ok(close(state.bodies[0].volume!, vol80), `${state.bodies[0].volume} vs ${vol80}`);

  // Turn 3: Re-edit fillet radius 1 -> 2.5
  const t3 = await runTool(state, 'edit_feature', { index: 3, values: { r: 2.5 } }, evaluate);
  assert.ok(!t3.isError, t3.content);
  const volR25 = 80 * 10 * 25 - Math.PI * 1.5 * 1.5 * 25 - (1 - Math.PI / 4) * 2.5 * 2.5 * 10;
  assert.ok(close(t3.state.bodies[0].volume!, volR25), `${t3.state.bodies[0].volume} vs ${volR25}`);

  // Turn 4: Save & reopen verifyReferences produces zero problems and zero changes
  const reopened = readStudioDoc(JSON.stringify(t3.state.doc));
  assert.ok('doc' in reopened);
  const evalReopen = await evaluate(reopened.doc);
  assert.ok(evalReopen.ok, JSON.stringify(!evalReopen.ok && evalReopen.error));
  const verified = await verifyReferences(reopened.doc, evalReopen.bodies, evaluate);
  assert.deepEqual(verified.problems, []);
  assert.deepEqual(verified.changes, []);
});

test('TNP v2 multi-turn 3: Boolean split (#1/#2) preserves split piece across resize & fillet re-edit without #1/#2 flip', async () => {
  // Parameterized bar W=30, D=12, H=10 cut in the middle (x in [10, 20], y in [-2, 6]) so front-top edge splits into #1 (left) and #2 (right).
  let doc: StudioDoc = { ...emptyDoc(), parameters: { W: 30 } };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'W' }, 12] } as ModelNode);
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [10, -2], max: [20, 6] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 12, from: -1 });
  doc = withNode(doc, { kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' } });

  const cutState = await stateOf(doc);
  assert.ok(cutState.bodies[0].lineage?.entries.some(e => e.opId === 'n4' && e.relation === 'split'));
  const frontTopPieces = cutState.bodies[0].mesh.edges
    .filter(e => e.straight && Math.abs(e.a[1]) < 1e-6 && Math.abs(e.b[1]) < 1e-6 && Math.abs(e.a[2] - 10) < 1e-6)
    .sort((a, b) => (a.a[0] + a.b[0]) / 2 - (b.a[0] + b.b[0]) / 2);
  assert.equal(frontTopPieces.length, 2, 'Boolean difference split front-top edge into two pieces');
  const leftPieceName = frontTopPieces[0].names[0];
  const rightPieceName = frontTopPieces[1].names[0];
  assert.notEqual(leftPieceName, rightPieceName);

  // Fillet the RIGHT piece (#2, x in [20, 30], length 10, midpoint x = 25).
  doc = captureSignatures(
    withNode(doc, { kind: 'fillet', parent: { node: 4, side: 'solid' }, edges: [rightPieceName], radius: 1 }),
    cutState.bodies,
  );
  let state = await stateOf(doc);
  const slotVol = 10 * 6 * 10;
  const volInit = 30 * 12 * 10 - slotVol - (1 - Math.PI / 4) * 1 * 1 * 10;
  assert.ok(close(state.bodies[0].volume!, volInit), `${state.bodies[0].volume} vs ${volInit}`);

  // Turn 1: Resize W: 30 -> 70!
  // Now left piece #1 has midpoint x=5 (dist 20 from old x=25), right piece #2 has midpoint x=45 (dist 20 from old x=25).
  // Pure distance matching would be AMBIGUOUS or FLIP #2 -> #1! Kernel lineage keeps #2 on the right piece (length 50)!
  const t1 = await runTool(state, 'set_parameters', { set: { W: 70 } }, evaluate);
  assert.ok(!t1.isError, `split piece resize must succeed: ${t1.content}`);
  state = t1.state;
  const filAfter = state.doc.nodes[5] as ModelNode & { edges: string[] };
  assert.deepEqual(filAfter.edges, [rightPieceName], 'must NOT flip #2 to #1 on resize');
  assert.equal(parse(t1.content).rematched, undefined);
  const vol70Right = 70 * 12 * 10 - slotVol - (1 - Math.PI / 4) * 1 * 1 * 50;
  assert.ok(close(state.bodies[0].volume!, vol70Right), `right piece (len 50) filleted: ${state.bodies[0].volume} vs ${vol70Right}`);

  // Turn 2: Re-edit the fillet radius 1 -> 2 on the same #2 split piece.
  const t2 = await runTool(state, 'edit_feature', { index: 5, values: { r: 2 } }, evaluate);
  assert.ok(!t2.isError, t2.content);
  const vol70R2 = 70 * 12 * 10 - slotVol - (1 - Math.PI / 4) * 4 * 50;
  assert.ok(close(t2.state.bodies[0].volume!, vol70R2), `${t2.state.bodies[0].volume} vs ${vol70R2}`);

  // Turn 3: Save & reopen verifyReferences resolves cleanly via lineage.
  const reopened = readStudioDoc(JSON.stringify(t2.state.doc));
  assert.ok('doc' in reopened);
  const evalReopen = await evaluate(reopened.doc);
  assert.ok(evalReopen.ok, JSON.stringify(!evalReopen.ok && evalReopen.error));
  const verified = await verifyReferences(reopened.doc, evalReopen.bodies, evaluate);
  assert.deepEqual(verified.problems, []);
  assert.deepEqual(verified.changes, []);
});

test('TNP v2 verifyReferences: lineage takes 1st priority over geometric CLEARLY_NEARER = 2, with geometric fallback when lineage is absent', async () => {
  const noEvaluate = async () => { assert.fail('unit fixture does not re-evaluate'); };
  const noTables = () => { assert.fail('unit fixture has no mate tables'); };

  function makeBody(edges: { names: string[]; x: number }[], lineage?: BrepLineageTable): BodyResult {
    return {
      key: 'b1',
      family: 'planar',
      volume: null,
      mass: null,
      ...(lineage ? { lineage } : {}),
      mesh: {
        positions: new Float32Array(),
        normals: new Float32Array(),
        faceOfVertex: new Float32Array(),
        indices: new Uint32Array(),
        edgeLines: new Float32Array(),
        edgeOfSegment: new Float32Array(),
        faces: [],
        edges: edges.map((e, index) => ({
          index,
          names: e.names,
          a: [e.x, 0, 0],
          b: [e.x, 10, 0],
          faces: [0, 0],
          straight: true,
          axis: 'y',
        })),
        bounds: { min: [0, 0, 0], max: [50, 10, 10] },
      },
    };
  }

  function makeDoc(edgeName: string, sigX: number): StudioDoc {
    const sig: Sig = { k: 'line', p: [sigX, 5, 0], d: [0, 1, 0], s: 10 };
    return {
      ...rectanglePart(10, 10, 5),
      drawing: {
        sheet: 'A4',
        projection: 'third',
        hidden: true,
        dimensions: [{ id: 'd1', view: 'top', kind: 'radius', edge: edgeName, near: [sigX, 5, 0], place: [2, 2], sig }],
      },
    };
  }

  // Edge `e_target` moved from x=10 to x=40 (dist 30), while unrelated edge `e_other` sits at x=12 (dist 2).
  // Clearly 2 * 2 <= 30, so CLEARLY_NEARER=2 alone would mistakenly substitute `e_other`.
  const lineageRetained: BrepLineageTable = {
    version: 1,
    entries: [{ opId: 'op1', entityKind: 'edge', opKind: 'difference', sourceEntityIds: ['e_target'], relation: 'modified', targetEntityIds: ['e_target_new'] }],
  };
  const bodyWithLineage = makeBody([{ names: ['e_other'], x: 12 }, { names: ['e_target_new'], x: 40 }], lineageRetained);
  const resLineage = await verifyReferences(makeDoc('e_target', 10), [bodyWithLineage], noEvaluate, noTables);
  assert.deepEqual(resLineage.problems, []);
  assert.deepEqual(resLineage.changes, [{ where: 'dimension d1', was: 'e_target', now: 'e_target_new' }], 'lineage resolves e_target -> e_target_new even when e_other is 15x closer');

  // Same geometry WITHOUT lineage falls back to geometric CLEARLY_NEARER=2 -> picks e_other.
  const bodyNoLineage = makeBody([{ names: ['e_other'], x: 12 }, { names: ['e_target_new'], x: 40 }]);
  const resFallback = await verifyReferences(makeDoc('e_target', 10), [bodyNoLineage], noEvaluate, noTables);
  assert.deepEqual(resFallback.problems, []);
  assert.deepEqual(resFallback.changes, [{ where: 'dimension d1', was: 'e_target', now: 'e_other' }], 'fallback uses geometric signature matching when lineage is absent');

  // Split lineage narrows disambiguation strictly to split descendants, ignoring closer unrelated `e_other`.
  const lineageSplit: BrepLineageTable = {
    version: 1,
    entries: [{ opId: 'op1', entityKind: 'edge', opKind: 'difference', sourceEntityIds: ['e_target'], relation: 'split', targetEntityIds: ['e_target#1', 'e_target#2'] }],
  };
  const bodySplit = makeBody(
    [{ names: ['e_other'], x: 11 }, { names: ['e_target#1'], x: 20 }, { names: ['e_target#2'], x: 45 }],
    lineageSplit,
  );
  const resSplit = await verifyReferences(makeDoc('e_target', 10), [bodySplit], noEvaluate, noTables);
  assert.deepEqual(resSplit.problems, []);
  assert.deepEqual(resSplit.changes, [{ where: 'dimension d1', was: 'e_target', now: 'e_target#1' }], 'split lineage narrows matching to [#1, #2] and ignores closer unrelated e_other');

  // Deleted lineage reports the reference as gone instead of hijacking `e_other`.
  const lineageDeleted: BrepLineageTable = {
    version: 1,
    entries: [{ opId: 'op1', entityKind: 'edge', opKind: 'fillet', sourceEntityIds: ['e_target'], relation: 'deleted', targetEntityIds: [] }],
  };
  const bodyDeleted = makeBody([{ names: ['e_other'], x: 11 }], lineageDeleted);
  const resDeleted = await verifyReferences(makeDoc('e_target', 10), [bodyDeleted], noEvaluate, noTables);
  assert.equal(resDeleted.problems.length, 1);
  assert.deepEqual(resDeleted.problems[0].candidates, []);
});

test('TNP Phase 3-C: upstream chamfer before shell survives, deleted fillet edge and offset-face emit structured tnpReviewQueue (#4942)', async () => {
  // Base box with downstream shell opening top face (`n1.top`) and vertical fillet on front-right edge.
  const baseBox = rectanglePart(20, 20, 12);
  const preBox = await stateOf(baseBox);
  const topFace = preBox.bodies[0].mesh.faces.find((f) => f.kind === 'plane' && f.normal[2] > 0.99)!;
  const vertEdge = preBox.bodies[0].mesh.edges.find(
    (e) => e.straight && Math.abs(e.a[0] - 20) < 1e-6 && Math.abs(e.a[1] - 0) < 1e-6 && Math.abs(e.b[2] - e.a[2]) > 5,
  )!;
  assert.ok(topFace && vertEdge);

  // 1. Inserting an upstream vertical chamfer BEFORE `shell open=[topFace]`: top face survives cleanly.
  const shellDoc = captureSignatures(
    withNode(baseBox, { kind: 'shell', parent: { node: 1, side: 'solid' }, open: [topFace.name], thickness: 2 }),
    preBox.bodies,
  );
  const withChamferBeforeShell: StudioDoc = {
    ...shellDoc,
    nextId: 4,
    nodes: [
      shellDoc.nodes[0],
      shellDoc.nodes[1],
      { kind: 'chamfer', id: 'n3', parent: { node: 1, side: 'solid' }, edges: [vertEdge.names[0]], distance: 2 },
      { ...shellDoc.nodes[2], parent: { node: 2, side: 'solid' } } as ModelNode,
    ],
  };
  const shellRm = await rematchNames(shellDoc, withChamferBeforeShell, evaluate);
  assert.ok('doc' in shellRm, `expected shell top face to survive upstream chamfer, got ${'error' in shellRm ? shellRm.error : ''}`);
  const shellEval = await evaluate(shellRm.doc);
  assert.ok(shellEval.ok && shellEval.bodies[0].volume! > 0);

  // 2. Inserting an upstream chamfer ON the edge targeted by a downstream `fillet` deletes it:
  //    rematchNames must return structured `tnpReviewQueue` metadata with featureKind, layer, status, and candidates.
  const filletDoc = captureSignatures(
    withNode(baseBox, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [vertEdge.names[0]], radius: 1 }),
    preBox.bodies,
  );
  const withChamferDeletingEdge: StudioDoc = {
    ...filletDoc,
    nextId: 4,
    nodes: [
      filletDoc.nodes[0],
      filletDoc.nodes[1],
      { kind: 'chamfer', id: 'n3', parent: { node: 1, side: 'solid' }, edges: [vertEdge.names[0]], distance: 2 },
      { ...filletDoc.nodes[2], parent: { node: 2, side: 'solid' } } as ModelNode,
    ],
  };
  const filletRm = await rematchNames(filletDoc, withChamferDeletingEdge, evaluate);
  assert.ok('error' in filletRm, 'expected deleted filleted edge to refuse silently rebinding');
  assert.ok(filletRm.tnpReviewQueue && filletRm.tnpReviewQueue.length >= 1, 'expected structured tnpReviewQueue on upstream-chamfer deletion');
  assert.equal(filletRm.tnpReviewQueue[0].featureKind, 'fillet');
  assert.equal(filletRm.tnpReviewQueue[0].layer, 'L1-lineage');
  assert.equal(filletRm.tnpReviewQueue[0].kind, 'edge');
  assert.equal(filletRm.tnpReviewQueue[0].originalRef, vertEdge.names[0]);
  assert.equal(filletRm.tnpReviewQueue[0].status, 'unrecoverable');
  assert.ok(Array.isArray(filletRm.tnpReviewQueue[0].candidates));

  // 3. `offset-face` referencing a removed face (box -> cylinder) emits structured `tnpReviewQueue` with featureKind='offset-face'.
  const sideFace = preBox.bodies[0].mesh.faces.find((f) => f.kind === 'plane' && f.normal[0] > 0.99)!;
  assert.ok(sideFace);
  const offsetDoc = captureSignatures(
    withNode(baseBox, { kind: 'offset-face', parent: { node: 1, side: 'solid' }, faces: [sideFace.name], distance: 2 }),
    preBox.bodies,
  );
  const cylInsteadOfBox: StudioDoc = {
    ...offsetDoc,
    nodes: [
      { kind: 'sketch', id: offsetDoc.nodes[0].id, profile: 'circle', center: [10, 10], radius: 10 } as ModelNode,
      offsetDoc.nodes[1],
      offsetDoc.nodes[2],
    ],
  };
  const offsetRm = await rematchNames(offsetDoc, cylInsteadOfBox, evaluate);
  assert.ok('error' in offsetRm);
  assert.ok(offsetRm.tnpReviewQueue && offsetRm.tnpReviewQueue.length === 1);
  assert.equal(offsetRm.tnpReviewQueue[0].featureKind, 'offset-face');
  assert.equal(offsetRm.tnpReviewQueue[0].kind, 'face');
  assert.equal(offsetRm.tnpReviewQueue[0].originalRef, sideFace.name);
  assert.equal(offsetRm.tnpReviewQueue[0].status, 'unrecoverable');
  assert.ok(Array.isArray(offsetRm.tnpReviewQueue[0].candidates));
});
