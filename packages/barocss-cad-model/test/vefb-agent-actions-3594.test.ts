import assert from 'node:assert/strict';
import test from 'node:test';
import {
  executeDeleteFaceHealAction,
  executeInverseEditAction,
  executePromoteAction,
  executeVefbAgentAction,
} from '../src/app/vefbAgentActions';
import { dispatchTool, type ChatState } from '../src/chat/tools';
import { emptyDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, evaluatePart } from '../src/engine/evaluate';
import { revisionOf } from '../src/util/revision';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

function makeBoxDoc(w = 40, d = 30, h = 20): StudioDoc {
  return rectanglePart(w, d, h);
}

function makeCylinderDoc(radius = 15, height = 25): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  return doc;
}

function makePlateWithThroughHoleDoc(): StudioDoc {
  let doc = rectanglePart(60, 40, 12);
  doc = withNode(doc, {
    kind: 'hole',
    parent: { node: 1, side: 'solid' },
    center: [30, 20],
    radius: 6,
  });
  return doc;
}

function makeBoxWithFilletDoc(): StudioDoc {
  let doc = rectanglePart(40, 30, 20);
  doc = withNode(doc, {
    kind: 'fillet',
    parent: { node: 1, side: 'solid' },
    edges: ['n1.side0|n1.side1'],
    radius: 4,
  });
  return doc;
}

test('#3594 promote(edge-to-pipe) sweeps exact analytic pipe along straight & circular edges and supports dryRun diff preview', () => {
  const boxDoc = makeBoxDoc(40, 30, 20);
  const revBefore = revisionOf(boxDoc);

  // 1. dryRun preview must NOT mutate doc while computing exact volume & history diff
  const preview = executePromoteAction(boxDoc, {
    mode: 'edge-to-pipe',
    edge: 'n1.side0|n1.top',
    radius: 3,
    dryRun: true,
  });
  assert.equal(preview.ok, true, JSON.stringify(preview.refusal));
  assert.equal(preview.dryRun, true);
  assert.equal(preview.doc, boxDoc);
  assert.equal(revisionOf(preview.doc), revBefore);
  assert.equal(preview.historyDelta, 2);
  assert.ok(preview.diff && preview.diff.addedNodes.length === 2);
  assert.ok(preview.volumeDeltaMm3 !== null && preview.volumeDeltaMm3 > 0);
  // Exact straight pipe along 40mm edge with r=3mm => π * 9 * 40 ≈ 1130.973 mm³
  const expectedPipeVol = Math.PI * 9 * 40;
  assert.ok(
    Math.abs((preview.volumeDeltaMm3 ?? 0) - expectedPipeVol) < 1.0,
    `expected straight pipe volume ~${expectedPipeVol.toFixed(2)}, got ${preview.volumeDeltaMm3}`,
  );

  // 2. Commit straight edge-to-pipe
  const applied = executePromoteAction(boxDoc, {
    mode: 'edge-to-pipe',
    edge: 'n1.side0|n1.top',
    radius: 3,
  });
  assert.equal(applied.ok, true, JSON.stringify(applied.refusal));
  assert.equal(applied.doc.nodes.length, boxDoc.nodes.length + 2);
  assert.equal(applied.bodyCount, 2);

  // 3. Circular rim edge-to-pipe on a cylinder (exact rational quadratic NURBS torus)
  const cylDoc = makeCylinderDoc(20, 15);
  const cylEv = evaluateDoc(cylDoc, 0, 8, false);
  assert.ok(cylEv.ok);
  const rimEdge = cylEv.bodies[0].mesh.edges.find(e => Boolean(e.nativeCircle) && e.names.length > 0);
  assert.ok(rimEdge, 'expected circular rim edge on cylinder');
  const ringPipe = executePromoteAction(cylDoc, {
    mode: 'edge-to-pipe',
    edge: rimEdge.names[0],
    radius: 2,
  });
  assert.equal(ringPipe.ok, true, JSON.stringify(ringPipe.refusal));
  assert.equal(ringPipe.details?.curveKind, 'circle');
  // Torus volume = 2 * π² * R * r² = 2 * π² * 20 * 4 ≈ 1579.14 mm³
  const expectedTorusVol = 2 * Math.PI * Math.PI * 20 * 4;
  assert.ok(
    Math.abs((ringPipe.volumeDeltaMm3 ?? 0) - expectedTorusVol) < 5.0,
    `expected ring pipe volume ~${expectedTorusVol.toFixed(2)}, got ${ringPipe.volumeDeltaMm3}`,
  );
});

test('#3594 promote(face-to-extrude & face-to-revolve) promotes planar faces and refuses curved faces cleanly', () => {
  const boxDoc = makeBoxDoc(40, 30, 20);

  // face-to-extrude on planar top face (40 × 30 × 10 = +12,000 mm³)
  const extrudeRes = executePromoteAction(boxDoc, {
    mode: 'face-to-extrude',
    face: 'n1.top',
    distance: 10,
  });
  assert.equal(extrudeRes.ok, true, JSON.stringify(extrudeRes.refusal));
  assert.equal(extrudeRes.historyDelta, 2);
  assert.ok(
    Math.abs((extrudeRes.volumeDeltaMm3 ?? 0) - 12000) < 1.0,
    `expected +12000 mm³, got ${extrudeRes.volumeDeltaMm3}`,
  );

  // face-to-revolve on planar side face (90° sweep with auto-placed non-intersecting axis)
  const revolveRes = executePromoteAction(boxDoc, {
    mode: 'face-to-revolve',
    face: 'n1.side0',
    angle: 90,
    axis: 'y',
    axisOffsetMm: 5,
  });
  assert.equal(revolveRes.ok, true, JSON.stringify(revolveRes.refusal));
  assert.equal(revolveRes.historyDelta, 2);
  assert.ok((revolveRes.volumeDeltaMm3 ?? 0) > 1000);

  // Refusal on curved cylindrical face
  const cylDoc = makeCylinderDoc(15, 25);
  const cylEv = evaluateDoc(cylDoc, 0, 8, false);
  assert.ok(cylEv.ok);
  const curvedFace = cylEv.bodies[0].mesh.faces.find(f => f.kind === 'curved');
  assert.ok(curvedFace);
  const badPromote = executePromoteAction(cylDoc, {
    mode: 'face-to-extrude',
    face: curvedFace.name,
    distance: 5,
  });
  assert.equal(badPromote.ok, false);
  assert.equal(badPromote.refusal?.code, 'NON_PLANAR_FACE');
});

test('#3594 promote(silhouettes-to-carve) carves 2-view silhouettes into watertight solid and refuses <2 views', () => {
  const doc = emptyDoc();
  const carved = executePromoteAction(doc, {
    mode: 'silhouettes-to-carve',
    views: [
      { plane: 'xz', profile: 'rectangle', min: [-15, -10], max: [15, 10] },
      { plane: 'yz', profile: 'rectangle', min: [-12, -10], max: [12, 10] },
    ],
    autoAlignCenters: true,
  });
  assert.equal(carved.ok, true, JSON.stringify(carved.refusal));
  assert.equal(carved.historyDelta, 3); // 2 sketches + 1 carve-views
  assert.equal(carved.bodyCount, 1);
  // 30 × 24 × 20 = 14,400 mm³
  assert.ok(
    Math.abs((carved.volumeAfterMm3 ?? 0) - 14400) < 5.0,
    `expected carved solid ~14400 mm³, got ${carved.volumeAfterMm3}`,
  );

  // Refusal when fewer than 2 views are provided
  const refused = executePromoteAction(doc, {
    mode: 'silhouettes-to-carve',
    views: [{ plane: 'xz', profile: 'rectangle', min: [-10, -10], max: [10, 10] }],
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.refusal?.code, 'INVALID_CARVE_VIEWS');
});

test('#3594 inverse_edit / reverse_edit returns verifiable Class 1 (+0), Class 2 candidate selection, Class 3 fallback, and dryRun preview', () => {
  const boxDoc = makeBoxDoc(40, 30, 20);

  // 1. Class 1 (+0 history nodes) via reverse_edit alias in dryRun mode
  const dryRes = executeVefbAgentAction(boxDoc, {
    action: 'reverse_edit',
    face: 'n1.top',
    delta: 5,
    dryRun: true,
  });
  assert.equal(dryRes.action, 'inverse_edit');
  assert.equal(dryRes.ok, true, JSON.stringify(dryRes.refusal));
  assert.equal(dryRes.dryRun, true);
  assert.equal(dryRes.doc, boxDoc);
  assert.equal(dryRes.class, 'EXACT_PARAMETRIC_INVERSE');
  assert.equal(dryRes.historyDelta, 0);
  assert.equal(dryRes.targetParameter, 'height');
  assert.equal(dryRes.beforeValue, 20);
  assert.equal(dryRes.afterValue, 25);
  assert.ok(Math.abs((dryRes.volumeDeltaMm3 ?? 0) - 6000) < 1.0);

  // 2. Class 2 multi-candidate intent & explicit candidateId choice
  const class2 = executeInverseEditAction(boxDoc, {
    face: 'n1.top',
    delta: 5,
    includeDirectAlternative: true,
  });
  assert.equal(class2.ok, true, JSON.stringify(class2.refusal));
  assert.equal(class2.class, 'MULTI_CANDIDATE_INTENT');
  assert.ok(class2.candidates.length >= 2);
  assert.equal(class2.historyDelta, 0); // primary is parametric
  const directCandidate = class2.candidates.find(c => c.kind === 'direct-offset');
  assert.ok(directCandidate, 'expected direct-offset alternate candidate');

  const chosenDirect = executeInverseEditAction(boxDoc, {
    face: 'n1.top',
    delta: 5,
    includeDirectAlternative: true,
    candidateId: directCandidate.id,
  });
  assert.equal(chosenDirect.ok, true, JSON.stringify(chosenDirect.refusal));
  assert.equal(chosenDirect.selectedCandidateId, directCandidate.id);
  assert.equal(chosenDirect.historyDelta, 1);

  // 3. Class 3 fallback on expression-locked height
  const exprDoc: StudioDoc = {
    ...boxDoc,
    parameters: { hBase: 10 },
    nodes: boxDoc.nodes.map((n, i) =>
      i === 1 && n.kind === 'extrude' ? { ...n, height: { expr: 'hBase * 2' } } : n,
    ),
  };
  const class3 = executeInverseEditAction(exprDoc, {
    face: 'n1.top',
    delta: 4,
  });
  assert.equal(class3.ok, true, JSON.stringify(class3.refusal));
  assert.equal(class3.class, 'DIRECT_DELTA_FALLBACK');
  assert.equal(class3.historyDelta, 1);
  assert.ok(class3.warnings.length > 0);

  // 4. Structured refusals
  const badTarget = executeInverseEditAction(boxDoc, { face: 'n1.top', edge: 'n1.side0|n1.top', delta: 2 });
  assert.equal(badTarget.ok, false);
  assert.equal(badTarget.refusal?.code, 'VALUE');

  const badCandidate = executeInverseEditAction(boxDoc, {
    face: 'n1.top',
    delta: 5,
    candidateId: 'nonexistent-candidate',
  });
  assert.equal(badCandidate.ok, false);
  assert.equal(badCandidate.refusal?.code, 'UNKNOWN_CANDIDATE');
});

test('#3594 delete_face_heal heals holes and fillets via #3619 generalized deleteFacesAndHeal, supports dryRun, and refuses unhealable faces', () => {
  // 1. Heal through-hole back to solid plate volume (60 * 40 * 12 = 28,800 mm³)
  const holeDoc = makePlateWithThroughHoleDoc();
  const holeEv = evaluateDoc(holeDoc, 0, 8, false);
  assert.ok(holeEv.ok);
  const boreFace = holeEv.bodies[0].mesh.faces.find(f => f.kind === 'curved');
  assert.ok(boreFace, 'expected cylindrical bore face');

  const dryHeal = executeDeleteFaceHealAction(holeDoc, {
    faces: [boreFace.name],
    dryRun: true,
  });
  assert.equal(dryHeal.ok, true, JSON.stringify(dryHeal.refusal));
  assert.equal(dryHeal.dryRun, true);
  assert.equal(dryHeal.doc, holeDoc);
  assert.ok(dryHeal.healedFaceCount >= 1);
  assert.ok(Math.abs((dryHeal.volumeAfterMm3 ?? 0) - 28800) < 2.0);
  assert.ok((dryHeal.volumeDeltaMm3 ?? 0) > 1000);

  const commitHeal = executeDeleteFaceHealAction(holeDoc, {
    faces: [boreFace.name],
  });
  assert.equal(commitHeal.ok, true, JSON.stringify(commitHeal.refusal));
  assert.equal(commitHeal.historyDelta, 1);
  assert.ok(Math.abs((commitHeal.volumeAfterMm3 ?? 0) - 28800) < 2.0);

  // 2. Heal vertical edge fillet back to exact sharp box volume (40 * 30 * 20 = 24,000 mm³)
  const filletDoc = makeBoxWithFilletDoc();
  const filletEv = evaluateDoc(filletDoc, 0, 8, false);
  assert.ok(filletEv.ok);
  const filletFace = filletEv.bodies[0].mesh.faces.find(f => f.kind === 'curved');
  assert.ok(filletFace, 'expected curved fillet face');
  const healedFillet = executeDeleteFaceHealAction(filletDoc, {
    faces: [filletFace.name],
  });
  assert.equal(healedFillet.ok, true, JSON.stringify(healedFillet.refusal));
  assert.ok(Math.abs((healedFillet.volumeAfterMm3 ?? 0) - 24000) < 2.0);

  // 3. Refusal on unhealable top face of a plain box (cannot extend 4 parallel walls to close)
  const plainBox = makeBoxDoc(40, 30, 20);
  const unhealable = executeDeleteFaceHealAction(plainBox, {
    faces: ['n1.top'],
  });
  assert.equal(unhealable.ok, false);
  assert.ok(unhealable.refusal && unhealable.refusal.code.length > 0);
});

test('#3594 chat v2 features tool dispatches promote, inverse_edit, and delete_face_heal with verifiable receipts', async () => {
  const doc = makeBoxDoc(40, 30, 20);
  const ev = await evaluate(doc);
  assert.ok(ev.ok);
  let state: ChatState = { doc, bodies: ev.bodies };

  // features.inverse_edit (dryRun)
  const dryOutcome = await dispatchTool(
    state,
    'features',
    { action: 'inverse_edit', face: 'n1.top', delta: 6, dryRun: true },
    evaluate,
  );
  assert.equal(dryOutcome.isError, false, dryOutcome.content);
  assert.equal(dryOutcome.changed, false);
  const dryBody = JSON.parse(dryOutcome.content);
  assert.equal(dryBody.class, 'EXACT_PARAMETRIC_INVERSE');
  assert.equal(dryBody.targetParameter, 'height');
  assert.equal(dryBody.historyDelta, 0);

  // features.inverse_edit (apply)
  const applyOutcome = await dispatchTool(
    state,
    'features',
    { action: 'inverse_edit', face: 'n1.top', delta: 6 },
    evaluate,
  );
  assert.equal(applyOutcome.isError, false, applyOutcome.content);
  assert.equal(applyOutcome.changed, true);
  state = applyOutcome.state;
  const applyBody = JSON.parse(applyOutcome.content);
  assert.equal(applyBody.afterValue, 26);

  // features.promote (face-to-extrude)
  const promoteOutcome = await dispatchTool(
    state,
    'features',
    { action: 'promote', mode: 'face-to-extrude', face: 'n1.top', distance: 5 },
    evaluate,
  );
  assert.equal(promoteOutcome.isError, false, promoteOutcome.content);
  assert.equal(promoteOutcome.changed, true);
  const promoteBody = JSON.parse(promoteOutcome.content);
  assert.equal(promoteBody.mode, 'face-to-extrude');
  assert.equal(promoteBody.historyDelta, 2);

  // features.delete_face_heal on through-hole plate
  const holeDoc = makePlateWithThroughHoleDoc();
  const holeEv = await evaluate(holeDoc);
  assert.ok(holeEv.ok);
  const boreFace = holeEv.bodies[0].mesh.faces.find(f => f.kind === 'curved');
  assert.ok(boreFace);
  const healOutcome = await dispatchTool(
    { doc: holeDoc, bodies: holeEv.bodies },
    'features',
    { action: 'delete_face_heal', faces: [boreFace.name] },
    evaluate,
  );
  assert.equal(healOutcome.isError, false, healOutcome.content);
  assert.equal(healOutcome.changed, true);
  const healBody = JSON.parse(healOutcome.content);
  assert.ok(healBody.healedFaceCount >= 1);
  assert.ok(healBody.volumeDeltaMm3 > 1000);
});
