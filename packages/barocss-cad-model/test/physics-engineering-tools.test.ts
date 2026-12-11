import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { emptyDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { checkSpec, expectedOf } from '../src/chat/spec';
import { dispatchTool, runTool, type ChatState } from '../src/chat/tools';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

async function stateOf(doc: StudioDoc): Promise<ChatState> {
  const res = await evaluate(doc);
  assert.ok(res.ok, res.ok ? '' : JSON.stringify(res.error));
  return { doc, bodies: res.bodies };
}

/** Build an overhanging L-shaped cantilever: small foot on z=0..10 and heavy arm extending along +X at z=10..30. */
function cantileverDoc(armLengthX: number): StudioDoc {
  let doc = rectanglePart(20, 20, 10); // foot: x in [0, 20], y in [0, 20], z in [0, 10]
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [armLengthX, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 20, from: 10 }); // arm: x in [0, armLengthX], z in [10, 30]
  doc = withNode(doc, { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } });
  return doc;
}

test('query.stability reports stable on upright base plate and tipping on overhanging cantilever', async () => {
  // 1. Upright 60 x 40 x 10 base plate resting on z = 0: CoM at (30, 20, 5), margin = 20 mm.
  const plateState = await stateOf(rectanglePart(60, 40, 10));
  const plateOut = await dispatchTool(plateState, 'query', { action: 'stability', datumZ: 0 }, evaluate);
  assert.equal(plateOut.isError, false, plateOut.content);
  assert.equal(plateOut.changed, false);
  const plate = JSON.parse(plateOut.content);
  assert.equal(plate.stable, true);
  assert.equal(plate.status, 'stable');
  assert.ok(Math.abs(plate.marginMm - 20) < 0.05, `expected ~20 mm margin, got ${plate.marginMm}`);
  assert.ok(plate.totalMassKg > 0);
  assert.equal(plate.supportPolygonVertices.length, 4);
  assert.deepEqual(plate.bodyIds, ['b1']);

  // 2. Heavy overhanging cantilever (foot x=[0,20], top arm x=[0,120] height 20): CoM well outside x=20 edge.
  const tipState = await stateOf(cantileverDoc(120));
  const tipOut = await dispatchTool(tipState, 'query', { action: 'stability', datumZ: 0 }, evaluate);
  assert.equal(tipOut.isError, false, tipOut.content);
  const tip = JSON.parse(tipOut.content);
  assert.equal(tip.stable, false);
  assert.equal(tip.status, 'tipping');
  assert.ok(tip.marginMm < -20, `expected negative tipping margin < -20 mm, got ${tip.marginMm}`);
  assert.ok(tip.centerOfMassMm[0] > 40, `expected CoM X > 40 mm, got ${tip.centerOfMassMm[0]}`);
  assert.ok(tip.tippingEdge !== null);
});

test('query.drop_settle simulates solid dropping onto z = 0 and reports settled pose, height delta, tilt, and contact', async () => {
  // Block hovering at z in [20, 30] above datum z = 0.
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10, from: 20 });
  const state = await stateOf(doc);

  const out = await dispatchTool(state, 'query', { action: 'drop_settle', datumZ: 0, durationSec: 2.0 }, evaluate);
  assert.equal(out.isError, false, out.content);
  assert.equal(out.changed, false);
  const res = JSON.parse(out.content);

  assert.equal(res.bodyId, 'b1');
  assert.equal(res.converged, true);
  assert.equal(res.inContact, true);
  assert.equal(res.contactCount, 1);
  assert.equal(res.restingStable, true);
  assert.ok(Math.abs(res.initialBottomZMm - 20) < 0.05, `initialBottomZMm=${res.initialBottomZMm}`);
  assert.ok(Math.abs(res.settledBottomZMm) < 0.5, `settledBottomZMm=${res.settledBottomZMm}`);
  assert.ok(res.heightDeltaMm < -19 && res.heightDeltaMm > -21, `heightDeltaMm=${res.heightDeltaMm}`);
  assert.ok(res.tiltDeg < 1.0, `tiltDeg=${res.tiltDeg}`);
  assert.ok(res.massKg > 0);
});

test('assembly.motion_clearance reports clear motion vs collision with exact offending parts and persistent face IDs', async () => {
  const loaded = readStudioDoc(readFileSync(resolve(import.meta.dirname, '..', 'samples/robots/arm-2r.bcad'), 'utf8'));
  assert.ok('doc' in loaded);

  // Add a static obstacle post positioned in the +Y sweep arc of link 'a' / 'b'.
  const obstacleDoc = rectanglePart(16, 16, 25);
  const docWithObstacle: StudioDoc = {
    ...loaded.doc,
    instances: [
      ...(loaded.doc.instances ?? []),
      { id: 'post', name: 'Obstacle post', doc: obstacleDoc, position: [12, 36, 5], rotation: [0, 0, 0], grounded: true },
    ],
  };
  const state = await stateOf(docWithObstacle);

  // 1. Move link 'a' away from the obstacle (-40 deg): clear, positive minimum clearance.
  const clearOut = await dispatchTool(state, 'assembly', {
    action: 'motion_clearance',
    from: { 'base~a': 0 },
    to: { 'base~a': -40 },
    steps: 10,
    minClearanceMm: 1,
  }, evaluate);
  assert.equal(clearOut.isError, false, clearOut.content);
  assert.equal(clearOut.changed, false);
  const clear = JSON.parse(clearOut.content);
  assert.equal(clear.colliding, false);
  assert.equal(clear.ok, true);
  assert.ok(typeof clear.minClearanceMm === 'number' && clear.minClearanceMm >= 1, `minClearanceMm=${clear.minClearanceMm}`);
  assert.equal(clear.firstCollision, null);
  assert.ok(clear.worstStep !== null);

  // 2. Move link 'a' into the obstacle (+90 deg): collides with 'post' and identifies exact face IDs.
  const hitOut = await dispatchTool(state, 'assembly', {
    action: 'motion_clearance',
    from: { 'base~a': 0 },
    to: { 'base~a': 90 },
    steps: 18,
  }, evaluate);
  assert.equal(hitOut.isError, false, hitOut.content);
  const hit = JSON.parse(hitOut.content);
  assert.equal(hit.colliding, true);
  assert.equal(hit.ok, false);
  assert.ok(hit.firstCollision !== null);
  assert.ok(
    hit.firstCollision.partA === 'post' || hit.firstCollision.partB === 'post',
    `expected obstacle 'post' in collision pair: ${JSON.stringify(hit.firstCollision)}`,
  );
  assert.equal(typeof hit.firstCollision.faceIdA, 'string');
  assert.equal(typeof hit.firstCollision.faceIdB, 'string');
  assert.ok(hit.firstCollision.faceIdA.length > 0 && hit.firstCollision.faceIdB.length > 0);
});

test('hard stability requirement passes on upright part, fails on tipping cantilever, and gates AI proposal auto-commit', async () => {
  const stabilityReq = {
    id: 'R_STAB',
    source: 'must remain upright with at least 2 mm tipping margin',
    hard: true,
    basis: 'stated' as const,
    check: { kind: 'stability' as const, minMarginMm: 2, datumZ: 0 },
  };
  assert.equal(expectedOf(stabilityReq.check), 'stable (margin >= 2 mm)');

  // 1. Passes on upright balanced cantilever (armLengthX = 20 -> symmetric box over foot [0..20]).
  const stableDoc: StudioDoc = {
    ...cantileverDoc(20),
    parameters: { armLen: 20 },
  };
  // Bind top arm rectangle max X to parameter `armLen`.
  const armSketch = stableDoc.nodes[2];
  assert.ok(armSketch.kind === 'sketch' && armSketch.profile === 'rectangle');
  stableDoc.nodes[2] = { ...armSketch, max: [{ parameter: 'armLen' }, 20] };
  stableDoc.requirements = [stabilityReq];

  const stableState = await stateOf(stableDoc);
  const passReport = await checkSpec(stableState.doc, stableState.bodies, evaluate);
  assert.equal(passReport.summary.pass, 1);
  assert.equal(passReport.summary.fail, 0);
  assert.equal(passReport.summary.hard_failing, 0);

  // 2. Fails when arm extends to 120 mm (tipping overhang).
  const tippingDoc: StudioDoc = { ...stableDoc, parameters: { armLen: 120 } };
  const tippingState = await stateOf(tippingDoc);
  const failReport = await checkSpec(tippingState.doc, tippingState.bodies, evaluate);
  assert.equal(failReport.summary.pass, 0);
  assert.equal(failReport.summary.fail, 1);
  assert.equal(failReport.summary.hard_failing, 1);
  assert.equal(failReport.failures[0].req_id, 'R_STAB');
  assert.equal(failReport.failures[0].check, 'stability');
  assert.ok(typeof failReport.failures[0].measured === 'number' && failReport.failures[0].measured < 0);

  // 3. Hard spec gate blocks direct L2 parameter edit that breaks stability.
  const l2Blocked = await runTool(
    { ...stableState, turnBase: stableState.doc },
    'features',
    { action: 'parameters', set: { armLen: 120 } },
    evaluate,
  );
  assert.equal(l2Blocked.isError, true);
  assert.equal(JSON.parse(l2Blocked.content).code, 'needs_proposal');
  assert.equal(l2Blocked.state.doc.parameters.armLen, 20, 'part remains unchanged when hard stability fails');

  // 4. Proposal records R_STAB regression in newly_failing and blocks auto-accept even at L4.
  const proposed = await runTool(
    { ...stableState, turnBase: stableState.doc },
    'proposals',
    {
      action: 'propose',
      title: 'Extend arm to 120 mm',
      ops: [{ tool: 'features', args: { action: 'parameters', set: { armLen: 120 } } }],
    },
    evaluate,
  );
  assert.equal(proposed.isError, false, proposed.content);
  const propBody = JSON.parse(proposed.content);
  assert.deepEqual(propBody.checks.newly_failing, ['R_STAB']);
  assert.ok(propBody.risk.hard_requirements_changed.includes('R_STAB'));

  const prevAutonomy = process.env.CAD_AUTONOMY;
  try {
    process.env.CAD_AUTONOMY = '4';
    const autoAccept = await runTool(
      proposed.state,
      'proposals',
      { action: 'accept', id: propBody.proposal },
      evaluate,
    );
    assert.equal(autoAccept.isError, true, 'L4 agent must not auto-accept a proposal that breaks a hard stability requirement');
    assert.match(JSON.parse(autoAccept.content).error, /breaks hard requirement R_STAB/);
  } finally {
    if (prevAutonomy === undefined) delete process.env.CAD_AUTONOMY;
    else process.env.CAD_AUTONOMY = prevAutonomy;
  }

  // 5. requirements.set + requirements.check via v2 tools accept { kind: 'stability' } directly.
  const setOut = await dispatchTool(
    await stateOf(rectanglePart(50, 50, 10)),
    'requirements',
    {
      action: 'set',
      requirements: [{
        id: 'STAB_V2',
        source: 'stable with 5 mm margin',
        hard: true,
        basis: 'assumed',
        check: { kind: 'stability', minMarginMm: 5, datumZ: 0 },
      }],
    },
    evaluate,
  );
  assert.equal(setOut.isError, false, setOut.content);
  const chkOut = await dispatchTool(setOut.state, 'requirements', { action: 'check' }, evaluate);
  assert.equal(chkOut.isError, false, chkOut.content);
  const chk = JSON.parse(chkOut.content);
  assert.equal(chk.summary.pass, 1);
  assert.equal(chk.summary.fail, 0);
});
