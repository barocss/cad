import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkBrep } from '@barocss/cad';
import { STANDARD_PIPE_SPECS } from '@barocss/cad-cae';
import {
  MAX_SWEEP_CHAIN_STEPS,
  appendBend,
  appendStraight,
  bindSweepSpec,
  deleteStep,
  editFields,
  evaluateSweepChainFrames,
  executeSweepChainAction,
  executeVefbAgentAction,
  insertStep,
  resolveBendRadiusFromSpec,
  resolveSweepPipeSpec,
  splitStep,
  type SweepNode,
} from '../src/app';
import { bodyBounds, emptyDoc, withNode, type StudioDoc } from '../src/doc';
import { evaluateDoc, snapshotOf } from '../src/engine';
import { CoreModelNodeSchema, StudioDocEnvelopeSchema, SweepNodeSchema } from '../src/schema';

function makeCircleSweepDoc(radius = 8, initialLength = 60): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius });
  doc = withNode(doc, {
    kind: 'sweep',
    sketch: 0,
    path: [{ kind: 'straight', length: initialLength }],
  });
  return doc;
}

function assertAllBodiesStrictValid(doc: StudioDoc, label: string) {
  const ev = evaluateDoc(doc, 0, 8, false);
  assert.equal(ev.ok, true, `${label}: evaluateDoc failed: ${ev.ok ? '' : ev.error.detail}`);
  assert.ok(ev.bodies.length >= 1, `${label}: expected >= 1 body`);
  for (const b of ev.bodies) {
    assert.ok(b.volume > 0, `${label}: expected positive volume for ${b.key}`);
  }
  const snap = snapshotOf(doc);
  assert.ok(snap.outputs.length >= ev.bodies.length, `${label}: expected snapshot outputs for every body`);
  for (const out of snap.outputs) {
    assert.ok(out.brep, `${label}: missing B-Rep for ${out.name}`);
    const check = checkBrep(out.brep, { strict: true });
    assert.equal(check.valid, true, `${label}: checkBrep(strict) failed for ${out.name}: ${JSON.stringify(check.issues)}`);
  }
  return ev;
}

describe('sweep.path chain operations, spec/fitting binding & tee branching', () => {
  it('creates, inserts, edits, and deletes a 5+ step watertight pipe chain with exact downstream tip propagation', () => {
    // 1. Build a 5-step pipe chain: straight(60) -> bend(90,+x,R=30) -> straight(80) -> bend(90,+y,R=30) -> straight(50)
    let doc = makeCircleSweepDoc(6, 60);
    doc = appendBend(doc, 1, { radius: 30, angle: 90, toward: 'x', fitting: 'elbow' }).doc;
    doc = appendStraight(doc, 1, { length: 80, fitting: 'flange' }).doc;
    doc = appendBend(doc, 1, { radius: 30, angle: 90, toward: 'y', fitting: 'elbow' }).doc;
    doc = appendStraight(doc, 1, { length: 50 }).doc;

    const sweep5 = doc.nodes[1] as SweepNode;
    assert.equal(sweep5.path.length, 5);
    const ev5 = assertAllBodiesStrictValid(doc, '5-step chain');

    // 2. Insert a straight step at index 2 (middle of chain -> 6 steps) and delete it cleanly back to 5 steps
    const inserted = insertStep(doc, 1, 2, { kind: 'straight', length: 20 });
    assert.equal(inserted.stepCount, 6);
    assertAllBodiesStrictValid(inserted.doc, '6-step chain after insertStep');

    const deleted = deleteStep(inserted.doc, 1, 2);
    assert.equal(deleted.stepCount, 5);
    const evAfterDelete = assertAllBodiesStrictValid(deleted.doc, '5-step chain after deleteStep');
    assert.ok(Math.abs(evAfterDelete.bodies[0].volume - ev5.bodies[0].volume) < 1e-3);

    // 3. Downstream tip propagation: edit middle straight run (step 2) by +25 mm via inspector editFields
    const framesBefore = evaluateSweepChainFrames(doc, 1);
    const boundsBefore = bodyBounds(ev5.bodies[0]);
    const midTangent = framesBefore.steps[2].startTangent;
    // Step 2 runs along +X after the first 90-deg bend toward +x from +Z
    assert.ok(Math.abs(midTangent[0] - 1) < 1e-6 && Math.abs(midTangent[1]) < 1e-6 && Math.abs(midTangent[2]) < 1e-6);

    const fields = editFields(doc.nodes, 1, doc.parameters);
    const run2Field = fields.find(f => f.key === 'run2');
    assert.ok(run2Field && run2Field.kind === 'number', 'expected run2 inspector field on sweep node');
    const editedDoc: StudioDoc = { ...doc, nodes: run2Field.set(doc.nodes, 105) };

    const framesAfter = evaluateSweepChainFrames(editedDoc, 1);
    const evEdited = assertAllBodiesStrictValid(editedDoc, '5-step chain after +25mm middle run edit');
    const boundsAfter = bodyBounds(evEdited.bodies[0]);

    // Tip origin & actual 3D B-Rep maxX must shift by exact +25 mm along midTangent (+X) with zero Y/Z drift
    const deltaTip: [number, number, number] = [
      framesAfter.tipOrigin[0] - framesBefore.tipOrigin[0],
      framesAfter.tipOrigin[1] - framesBefore.tipOrigin[1],
      framesAfter.tipOrigin[2] - framesBefore.tipOrigin[2],
    ];
    assert.ok(Math.abs(deltaTip[0] - 25) < 1e-6, `expected tip delta X = 25, got ${deltaTip[0]}`);
    assert.ok(Math.abs(deltaTip[1]) < 1e-6, `expected tip delta Y = 0, got ${deltaTip[1]}`);
    assert.ok(Math.abs(deltaTip[2]) < 1e-6, `expected tip delta Z = 0, got ${deltaTip[2]}`);

    const maxXDelta = boundsAfter.max[0] - boundsBefore.max[0];
    assert.ok(Math.abs(maxXDelta - 25) < 1e-3, `expected B-Rep maxX shift = 25 mm, got ${maxXDelta}`);
    assert.ok(Math.abs(boundsAfter.max[1] - boundsBefore.max[1]) < 1e-3);
    assert.ok(Math.abs(boundsAfter.max[2] - boundsBefore.max[2]) < 1e-3);
  });

  it('binds STANDARD_PIPE_SPECS (DN/schedule), auto-populates bend radius, preserves manual overrides, and tracks fittings', () => {
    assert.equal(resolveSweepPipeSpec({ dn: 50, schedule: '40' })?.specId, 'DN50-SCH40');
    assert.equal(resolveBendRadiusFromSpec({ specId: 'DN50-SCH40' }), STANDARD_PIPE_SPECS['DN50-SCH40'].minBendRadiusMM);
    assert.equal(resolveBendRadiusFromSpec({ dn: 40, schedule: 'sch40' }), STANDARD_PIPE_SPECS['DN40-SCH40'].minBendRadiusMM);
    assert.equal(resolveBendRadiusFromSpec({ specId: 'UNKNOWN-999' }), null);

    // Start with a pipe whose sketch radius (10 mm) clears both DN50 (76.2 mm) and DN40 (57.2 mm) bends
    let doc = makeCircleSweepDoc(10, 100);
    doc = bindSweepSpec(doc, 1, { dn: 50, schedule: 'SCH40' }).doc;

    // Bend #1 omits radius -> auto-populates from DN50-SCH40 (76.2 mm) with default fitting 'elbow'
    doc = appendBend(doc, 1, { angle: 90, toward: 'x' }).doc;
    doc = appendStraight(doc, 1, { length: 120, fitting: 'flange' }).doc;
    // Bend #2 provides explicit manual radius override (110 mm)
    doc = appendBend(doc, 1, { radius: 110, angle: 90, toward: 'y' }).doc;
    doc = appendStraight(doc, 1, { length: 90 }).doc;

    const sweepDn50 = doc.nodes[1] as SweepNode;
    assert.equal(sweepDn50.spec?.specId, 'DN50-SCH40');
    assert.equal(sweepDn50.path[1].kind, 'bend');
    assert.equal(sweepDn50.path[1].radius, 76.2);
    assert.equal(sweepDn50.path[1].fitting, 'elbow');
    assert.equal(sweepDn50.path[1].radiusOverride, undefined);
    assert.equal(sweepDn50.path[3].kind, 'bend');
    assert.equal(sweepDn50.path[3].radius, 110);
    assert.equal(sweepDn50.path[3].radiusOverride, true);
    assertAllBodiesStrictValid(doc, 'DN50-SCH40 bound 5-step pipe');

    // Re-bind to DN40-SCH40 (57.2 mm): Bend #1 updates to 57.2 mm, Bend #2 preserves override 110 mm
    doc = bindSweepSpec(doc, 1, { dn: 40, schedule: 'SCH40' }).doc;
    const sweepDn40 = doc.nodes[1] as SweepNode;
    assert.equal(sweepDn40.spec?.specId, 'DN40-SCH40');
    assert.equal(sweepDn40.path[1].kind === 'bend' && sweepDn40.path[1].radius, 57.2);
    assert.equal(sweepDn40.path[3].kind === 'bend' && sweepDn40.path[3].radius, 110);
    assert.equal(sweepDn40.path[3].kind === 'bend' && sweepDn40.path[3].radiusOverride, true);

    // Editing Bend #1 radius via inspector editFields marks radiusOverride: true automatically
    const fields = editFields(doc.nodes, 1, doc.parameters);
    const bend1Field = fields.find(f => f.key === 'bend1');
    assert.ok(bend1Field && bend1Field.kind === 'number');
    doc = { ...doc, nodes: bend1Field.set(doc.nodes, 85) };
    const afterInspectorEdit = doc.nodes[1] as SweepNode;
    assert.equal(afterInspectorEdit.path[1].kind === 'bend' && afterInspectorEdit.path[1].radius, 85);
    assert.equal(afterInspectorEdit.path[1].kind === 'bend' && afterInspectorEdit.path[1].radiusOverride, true);

    // Re-bind to DN25-SCH40 (38.1 mm) with preserveOverrides: true -> BOTH manual bends stay preserved
    const preserved = bindSweepSpec(doc, 1, { specId: 'DN25-SCH40' }, { preserveOverrides: true }).doc;
    const sweepPreserved = preserved.nodes[1] as SweepNode;
    assert.equal(sweepPreserved.path[1].kind === 'bend' && sweepPreserved.path[1].radius, 85);
    assert.equal(sweepPreserved.path[3].kind === 'bend' && sweepPreserved.path[3].radius, 110);

    // Re-bind with preserveOverrides: false -> resets all bends to spec default 38.1 mm
    const reset = bindSweepSpec(doc, 1, { specId: 'DN25-SCH40' }, { preserveOverrides: false }).doc;
    const sweepReset = reset.nodes[1] as SweepNode;
    assert.equal(sweepReset.path[1].kind === 'bend' && sweepReset.path[1].radius, 38.1);
    assert.equal(sweepReset.path[3].kind === 'bend' && sweepReset.path[3].radius, 38.1);

    const summary = evaluateSweepChainFrames(reset, 1);
    assert.equal(summary.elbowCount, 2);
    assert.equal(summary.flangeCount, 1);
    assertAllBodiesStrictValid(reset, 'DN25-SCH40 reset pipe');
  });

  it('splits a straight step into a tee branch with child 3D branch sweep and preserves parent tip & watertightness', () => {
    let doc = makeCircleSweepDoc(6, 60);
    doc = appendBend(doc, 1, { radius: 25, angle: 90, toward: 'x' }).doc;
    doc = appendStraight(doc, 1, { length: 80 }).doc;
    doc = appendBend(doc, 1, { radius: 25, angle: 90, toward: 'y' }).doc;
    doc = appendStraight(doc, 1, { length: 40 }).doc;

    const tipBefore = evaluateSweepChainFrames(doc, 1).tipOrigin;

    // Split step 2 (80 mm run along +X) at distance 30 mm with a perpendicular +Y tee branch stub (45 mm)
    const split = splitStep(doc, 1, 2, {
      atDistance: 30,
      toward: 'y',
      angleDeg: 90,
      stubLength: 45,
      fitting: 'tee',
      branchId: 'tee-main-1',
    });

    assert.equal(split.stepCount, 6);
    assert.equal(split.branchId, 'tee-main-1');
    assert.ok(split.childSketchNodeIndex !== null && split.childSweepNodeIndex !== null);

    const parentSweep = split.doc.nodes[1] as SweepNode;
    assert.equal(parentSweep.path[2].kind, 'straight');
    assert.equal(parentSweep.path[2].length, 30);
    assert.equal(parentSweep.path[2].fitting, 'tee');
    assert.equal(parentSweep.path[2].branch?.branchId, 'tee-main-1');
    assert.equal(parentSweep.path[2].branch?.childSweepNode, split.childSweepNodeIndex);
    assert.equal(parentSweep.path[3].kind, 'straight');
    assert.equal(parentSweep.path[3].length, 50);

    // Parent tip origin must be mathematically unchanged after splitting a run into len1 + len2
    const framesAfter = evaluateSweepChainFrames(split.doc, 1);
    assert.equal(framesAfter.teeCount, 1);
    for (let axis = 0; axis < 3; axis++) {
      assert.ok(Math.abs(framesAfter.tipOrigin[axis] - tipBefore[axis]) < 1e-6);
    }

    // Both parent sweep and spawned child branch sweep must evaluate to strict valid B-Rep solids
    const ev = assertAllBodiesStrictValid(split.doc, 'tee-branched pipe assembly');
    assert.equal(ev.bodies.length, 2, 'expected parent pipe body + child branch pipe body');

    // Child branch tip extends 45 mm along split.branchDirectionWorld from split.splitPointWorld
    const childFrames = evaluateSweepChainFrames(split.doc, split.childSweepNodeIndex!);
    for (let axis = 0; axis < 3; axis++) {
      const expectedTip = split.splitPointWorld[axis] + split.branchDirectionWorld[axis] * 45;
      assert.ok(
        Math.abs(childFrames.tipOrigin[axis] - expectedTip) < 1e-5,
        `child branch tip axis ${axis}: expected ${expectedTip}, got ${childFrames.tipOrigin[axis]}`,
      );
    }

    // Metadata-only split (createBranchSweep: false) adds zero extra nodes while recording tee metadata
    const metaSplit = splitStep(doc, 1, 2, { atRatio: 0.25, toward: '-y', createBranchSweep: false });
    assert.equal(metaSplit.doc.nodes.length, doc.nodes.length);
    assert.equal(metaSplit.childSweepNodeIndex, null);
    assert.equal((metaSplit.doc.nodes[1] as SweepNode).path[2].fitting, 'tee');
  });

  it('exposes typed sweep_chain agent actions via executeVefbAgentAction with dryRun and structured refusals', () => {
    const doc0 = makeCircleSweepDoc(6, 50);

    // 1. dryRun: true returns receipt + diff without mutating returned doc
    const dryRes = executeVefbAgentAction(doc0, {
      action: 'sweep_chain',
      op: 'append_bend',
      nodeIndex: 1,
      radius: 25,
      angle: 90,
      toward: 'x',
      dryRun: true,
    });
    assert.equal(dryRes.action, 'sweep_chain');
    assert.equal(dryRes.ok, true);
    assert.equal(dryRes.dryRun, true);
    assert.equal(dryRes.doc, doc0);
    assert.equal(dryRes.stepCountBefore, 1);
    assert.equal(dryRes.stepCountAfter, 2);
    assert.ok((dryRes.volumeDeltaMm3 ?? 0) > 0);

    // 2. Commit via unified dispatcher: bind_spec -> append_bend -> append_straight -> split_step
    const rBind = executeVefbAgentAction(doc0, {
      action: 'sweep_chain',
      op: 'bind_spec',
      nodeIndex: 1,
      spec: { dn: 25, schedule: 'SCH40' },
    });
    assert.equal(rBind.ok, true);

    const rBend = executeVefbAgentAction(rBind.doc, {
      action: 'sweep_chain',
      op: 'append_bend',
      nodeIndex: 1,
      angle: 90,
      toward: 'x',
    });
    assert.equal(rBend.ok, true);
    assert.equal(rBend.action === 'sweep_chain' && rBend.chain?.specId, 'DN25-SCH40');

    const rRun = executeVefbAgentAction(rBend.doc, {
      action: 'sweep_chain',
      op: 'append_straight',
      nodeIndex: 1,
      length: 70,
    });
    assert.equal(rRun.ok, true);

    const rSplit = executeVefbAgentAction(rRun.doc, {
      action: 'sweep_chain',
      op: 'split_step',
      nodeIndex: 1,
      stepIndex: 2,
      atRatio: 0.5,
      toward: 'y',
      stubLength: 35,
    });
    assert.equal(rSplit.ok, true);
    assert.equal(rSplit.action, 'sweep_chain');
    assert.equal(rSplit.historyDelta, 2);
    assert.ok(rSplit.childSweepNodeIndex !== null);
    assertAllBodiesStrictValid(rSplit.doc, 'agent-driven sweep_chain result');

    // 3. Structured refusals for invalid inputs (no crashes, original doc preserved)
    const badDelete = executeSweepChainAction(doc0, { op: 'delete_step', nodeIndex: 1, stepIndex: 0 });
    assert.equal(badDelete.ok, false);
    assert.equal(badDelete.refusal?.code, 'VALUE');

    const badSpec = executeSweepChainAction(doc0, { op: 'bind_spec', nodeIndex: 1, spec: { specId: 'BOGUS' } });
    assert.equal(badSpec.ok, false);
    assert.equal(badSpec.refusal?.code, 'VALUE');

    const badSplitOnBend = executeSweepChainAction(rBend.doc, {
      op: 'split_step',
      nodeIndex: 1,
      stepIndex: 1,
      toward: 'y',
    });
    assert.equal(badSplitOnBend.ok, false);
    assert.equal(badSplitOnBend.refusal?.code, 'VALUE');

    const missingRadiusNoSpec = executeSweepChainAction(doc0, {
      op: 'append_bend',
      nodeIndex: 1,
      angle: 90,
      toward: 'x',
    });
    assert.equal(missingRadiusNoSpec.ok, false);
    assert.equal(missingRadiusNoSpec.refusal?.code, 'VALUE');

    // Step count ceiling guard (MAX_SWEEP_CHAIN_STEPS = 64)
    let bigDoc = doc0;
    for (let i = 1; i < MAX_SWEEP_CHAIN_STEPS; i++) {
      bigDoc = appendStraight(bigDoc, 1, { length: 10 }).doc;
    }
    const overLimit = executeSweepChainAction(bigDoc, { op: 'append_straight', nodeIndex: 1, length: 10 });
    assert.equal(overLimit.ok, false);
    assert.equal(overLimit.refusal?.code, 'LIMIT');
  });

  it('migrates legacy 3-step sweep documents losslessly and validates both legacy and enriched schemas', () => {
    const legacyDoc: StudioDoc = {
      ...emptyDoc(),
      nodes: [
        { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
        {
          kind: 'sweep',
          sketch: 0,
          path: [
            { kind: 'straight', length: 50 },
            { kind: 'bend', radius: 30, angle: 90, toward: 'x' },
            { kind: 'straight', length: 60 },
          ],
        },
      ],
    };

    // 1. Legacy 3-step node & doc pass strict Zod validation unchanged
    assert.equal(SweepNodeSchema.safeParse(legacyDoc.nodes[1]).success, true);
    assert.equal(CoreModelNodeSchema.safeParse(legacyDoc.nodes[1]).success, true);
    assert.equal(StudioDocEnvelopeSchema.safeParse(legacyDoc).success, true);
    const evLegacy = assertAllBodiesStrictValid(legacyDoc, 'legacy 3-step sweep');

    // 2. Round-tripping through JSON loses nothing and evaluates identically
    const parsedLegacy = JSON.parse(JSON.stringify(legacyDoc)) as StudioDoc;
    const evParsed = assertAllBodiesStrictValid(parsedLegacy, 'deserialized legacy 3-step sweep');
    assert.ok(Math.abs(evParsed.bodies[0].volume - evLegacy.bodies[0].volume) < 1e-6);

    // 3. Upgrading legacy 3-step doc with spec binding, appended steps, and tee split passes Zod validation cleanly
    let upgraded = bindSweepSpec(parsedLegacy, 1, { specId: 'DN40-SCH40' }).doc;
    upgraded = appendBend(upgraded, 1, { angle: 90, toward: 'y', fitting: 'elbow' }).doc;
    upgraded = appendStraight(upgraded, 1, { length: 55, fitting: 'flange' }).doc;
    upgraded = splitStep(upgraded, 1, 2, { atRatio: 0.5, toward: 'y', stubLength: 30 }).doc;

    assert.equal(SweepNodeSchema.safeParse(upgraded.nodes[1]).success, true);
    assert.equal(CoreModelNodeSchema.safeParse(upgraded.nodes[1]).success, true);
    assert.equal(SweepNodeSchema.safeParse(upgraded.nodes[upgraded.nodes.length - 1]).success, true);
    assert.equal(CoreModelNodeSchema.safeParse(upgraded.nodes[upgraded.nodes.length - 1]).success, true);
    assert.equal(StudioDocEnvelopeSchema.safeParse(upgraded).success, true);
    assertAllBodiesStrictValid(upgraded, 'upgraded legacy sweep doc');
  });

  it('#4118 synchronizes child parentBranch.stepIndex across splitStep, insertStep, and deleteStep (including detach on branched step deletion)', () => {
    const assertBranchBacklinksConsistent = (doc: StudioDoc, parentIndex: number, label: string) => {
      const parent = doc.nodes[parentIndex];
      assert.equal(parent.kind, 'sweep', `${label}: parent must be sweep`);
      for (let i = 0; i < doc.nodes.length; i++) {
        const n = doc.nodes[i];
        if (n.kind !== 'sweep' || !n.parentBranch) continue;
        if (n.parentBranch.sweepNode !== parentIndex) continue;
        const idx = n.parentBranch.stepIndex;
        assert.ok(
          idx >= 0 && idx < parent.path.length,
          `${label}: child ${i} parentBranch.stepIndex=${idx} out of bounds [0, ${parent.path.length - 1}]`,
        );
        const step = parent.path[idx];
        assert.equal(step.kind, 'straight', `${label}: parent.path[${idx}] must be straight`);
        assert.equal(step.branch?.childSweepNode, i, `${label}: parent.path[${idx}].branch.childSweepNode mismatch`);
        assert.equal(step.branch?.branchId, n.parentBranch.branchId, `${label}: parent.path[${idx}].branch.branchId mismatch`);
      }
    };

    // Case 1: consecutive splitStep on the same straight step shifts prior child branch onto secondRun (+1)
    let doc1 = makeCircleSweepDoc(8, 100);
    const splitA = splitStep(doc1, 1, 0, { atDistance: 60, toward: 'y', branchId: 'tee-A', stubLength: 30 });
    doc1 = splitA.doc;
    assert.equal(splitA.childSweepNodeIndex, 3);
    assertBranchBacklinksConsistent(doc1, 1, 'after splitA');

    const splitB = splitStep(doc1, 1, 0, { atDistance: 20, toward: 'x', branchId: 'tee-B', stubLength: 30 });
    doc1 = splitB.doc;
    assert.equal(splitB.childSweepNodeIndex, 5);
    const childA = doc1.nodes[3];
    const childB = doc1.nodes[5];
    assert.equal(childA.kind, 'sweep');
    assert.equal(childB.kind, 'sweep');
    assert.deepEqual(childB.parentBranch, { sweepNode: 1, stepIndex: 0, branchId: 'tee-B' });
    assert.deepEqual(childA.parentBranch, { sweepNode: 1, stepIndex: 1, branchId: 'tee-A' });
    assertBranchBacklinksConsistent(doc1, 1, 'after splitB on same step');

    // Case 1b: insertStep BEFORE branches shifts both; insertStep AFTER branches leaves both untouched
    doc1 = insertStep(doc1, 1, 0, { kind: 'straight', length: 25 }).doc;
    assert.equal((doc1.nodes[5] as SweepNode).parentBranch?.stepIndex, 1);
    assert.equal((doc1.nodes[3] as SweepNode).parentBranch?.stepIndex, 2);
    assertBranchBacklinksConsistent(doc1, 1, 'after insertStep at 0');

    doc1 = insertStep(doc1, 1, 4, { kind: 'straight', length: 15 }).doc;
    assert.equal((doc1.nodes[5] as SweepNode).parentBranch?.stepIndex, 1);
    assert.equal((doc1.nodes[3] as SweepNode).parentBranch?.stepIndex, 2);
    assertBranchBacklinksConsistent(doc1, 1, 'after trailing insertStep');

    // Case 2: deleteStep before branch shifts left; deleteStep on branched step cleanly detaches parentBranch and shifts later branches
    doc1 = deleteStep(doc1, 1, 0).doc;
    assert.equal((doc1.nodes[5] as SweepNode).parentBranch?.stepIndex, 0);
    assert.equal((doc1.nodes[3] as SweepNode).parentBranch?.stepIndex, 1);
    assertBranchBacklinksConsistent(doc1, 1, 'after deleteStep at 0');

    // Delete step 0 (which owns tee-B / node 5): node 5 detaches, node 3 (tee-A) shifts 1 -> 0
    doc1 = deleteStep(doc1, 1, 0).doc;
    assert.equal((doc1.nodes[5] as SweepNode).parentBranch, undefined, 'deleted branched step must detach child parentBranch');
    assert.deepEqual((doc1.nodes[3] as SweepNode).parentBranch, { sweepNode: 1, stepIndex: 0, branchId: 'tee-A' });
    assertBranchBacklinksConsistent(doc1, 1, 'after deleting branched step 0');

    // Delete remaining trailing steps (leaving only step 0): node 3 remains valid at stepIndex 0 (never out of bounds)
    doc1 = deleteStep(doc1, 1, 2).doc;
    doc1 = deleteStep(doc1, 1, 1).doc;
    assert.equal((doc1.nodes[1] as SweepNode).path.length, 1);
    assert.deepEqual((doc1.nodes[3] as SweepNode).parentBranch, { sweepNode: 1, stepIndex: 0, branchId: 'tee-A' });
    assertBranchBacklinksConsistent(doc1, 1, 'after deleting trailing steps down to length 1');

    // Unrelated child branch on a different parent sweep is never modified
    const nested = splitStep(doc1, 3, 0, { atRatio: 0.5, toward: 'x', branchId: 'sub-tee', stubLength: 20 });
    const nestedChildIdx = nested.childSweepNodeIndex!;
    const afterParentInsert = insertStep(nested.doc, 1, 0, { kind: 'straight', length: 30 }).doc;
    assert.equal((afterParentInsert.nodes[3] as SweepNode).parentBranch?.stepIndex, 1);
    assert.deepEqual(
      (afterParentInsert.nodes[nestedChildIdx] as SweepNode).parentBranch,
      { sweepNode: 3, stepIndex: 0, branchId: 'sub-tee' },
      'child branch referencing another parent sweep must remain untouched',
    );
    assertBranchBacklinksConsistent(afterParentInsert, 1, 'parent 1 after nested branch');
    assertBranchBacklinksConsistent(afterParentInsert, 3, 'parent 3 after parent 1 insert');
    assert.equal(StudioDocEnvelopeSchema.safeParse(afterParentInsert).success, true);
    assertAllBodiesStrictValid(afterParentInsert, '#4118 multi-branch parentBranch sync');
  });
});
