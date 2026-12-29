import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COMMAND_SCRIPT_SCHEMA,
  GEOMETRY_EFFECT_CONTRACT_JSON_SCHEMA,
  GEOMETRY_EFFECT_CONTRACT_SCHEMA,
  GEOMETRY_EFFECT_CONTRACT_VERSION,
  captureGeometryEffectSnapshot,
  executeVefbAgentAction,
  executeWithEffectContract,
  executeWithEffectContractAsync,
  runCommandScript,
  validateGeometryEffectContract,
  verifyGeometryEffectContract,
  type CommandScriptDocument,
  type GeometryEffectContract,
} from '../src/app';
import {
  createSpecRequirementEvaluator,
  runTool,
  runWorkflowOpsWithContract,
  type ChatState,
} from '../src/chat';
import { addMate, addPart } from '../src/assembly/edit';
import { BASE } from '../src/assembly/mates';
import { withNode } from '../src/doc/graph';
import type { StudioDoc } from '../src/doc/types';
import { emptyDoc, rectanglePart } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { revisionOf } from '../src/util/revision';

function boxDoc(w: number, d: number, h: number, origin: [number, number] = [0, 0]): StudioDoc {
  const s = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'rectangle',
    min: [origin[0], origin[1]],
    max: [origin[0] + w, origin[1] + d],
  });
  return withNode(s, { kind: 'extrude', sketch: 0, height: h });
}

test('validateGeometryEffectContract rejects unknown keys, typos, non-finite numbers, and inverted bounds', () => {
  assert.equal(GEOMETRY_EFFECT_CONTRACT_SCHEMA, 'barocss-cad-geometry-effect-contract');
  assert.equal(GEOMETRY_EFFECT_CONTRACT_VERSION, 1);
  assert.equal(GEOMETRY_EFFECT_CONTRACT_JSON_SCHEMA.type, 'object');

  const typo = validateGeometryEffectContract({ maxInterference: 0 });
  assert.equal(typo.ok, false);
  assert.equal(typo.refusal.code, 'INVALID_EFFECT_CONTRACT');
  assert.match(typo.refusal.message, /Did you mean "maxInterferences"\?/);

  for (const bad of [
    null,
    [],
    { volumeDeltaRange: { min: Number.NaN } },
    { volumeDeltaRange: { max: Number.POSITIVE_INFINITY } },
    { volumeDeltaRange: { min: 500, max: 100 } },
    { volumeDeltaRange: { absTol: -1 } },
    { volumeDeltaRange: { relTol: -0.1 } },
    { volumeDeltaSign: 'bigger' },
    { bodyCount: -1 },
    { bodyCount: 1.5 },
    { bodyCount: { min: 3, max: 1 } },
    { maxInterferences: -1 },
    { maxInterferences: 0.5 },
    { dofDelta: { min: 2, max: -1 } },
    { dofDelta: { instanceId: '' } },
    { maxBrokenReferences: -2 },
    { noRequirementRegression: 'yes' },
  ]) {
    const res = validateGeometryEffectContract(bad);
    assert.equal(res.ok, false, `expected invalid contract for ${JSON.stringify(bad)}`);
    assert.equal(res.refusal.code, 'INVALID_EFFECT_CONTRACT');
  }

  // Invalid contract must never execute the wrapped action
  let executed = false;
  const doc = boxDoc(20, 20, 10);
  const res = executeWithEffectContract(
    doc,
    { volumeDeltaRange: { min: 100, max: 10 } },
    d => {
      executed = true;
      return { ok: true, doc: d };
    },
  );
  assert.equal(executed, false);
  assert.equal(res.ok, false);
  assert.equal(res.rolledBack, true);
  assert.equal(res.doc, doc);
  assert.equal(res.refusal?.code, 'INVALID_EFFECT_CONTRACT');
});

test('corpus (a): satisfied effect contract commits command script, emits artifacts, and records metrics', () => {
  const script: CommandScriptDocument = {
    schema: COMMAND_SCRIPT_SCHEMA,
    schemaVersion: 1,
    name: 'contract-ok-block',
    commands: [
      { id: 'sketch.rectangle', params: { min: [0, 0], max: [40, 30] }, label: 'Base Sketch' },
      { id: 'extrude', params: { sketch: 0, height: 20 }, label: 'Extrude 20mm' },
      { id: 'fillet', params: { edges: ['n1.side0|n1.side1'], radius: 4 }, label: 'Corner Fillet' },
      { id: 'export.step', params: { name: 'block', out: 'block.step' }, label: 'Export STEP' },
    ],
    effectContract: {
      volumeDeltaRange: { min: 23500, max: 24100 },
      volumeDeltaSign: 'positive',
      bodyCount: 1,
      maxInterferences: 0,
      maxBrokenReferences: 0,
    },
  };

  let artifactCalls = 0;
  const res = runCommandScript(script, {
    onArtifact: () => {
      artifactCalls++;
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.rolledBack, false);
  assert.equal(res.contractVerified, true);
  assert.equal(res.contractViolations, undefined);
  assert.equal(res.refusal, null);
  assert.equal(res.bodyCount, 1);
  assert.equal(res.artifacts.length, 1);
  assert.equal(artifactCalls, 1);
  assert.ok(res.effectMetrics);
  assert.ok(res.effectMetrics.volumeDeltaMm3 !== null && res.effectMetrics.volumeDeltaMm3 > 23500);
  assert.equal(res.effectMetrics.bodyCountDelta, 1);
  assert.equal(res.effectMetrics.after.interferenceCount, 0);
  assert.equal(res.effectMetrics.after.brokenReferenceCount, 0);

  // dryRun verifies the contract on the candidate geometry without committing or emitting side-effect artifacts
  let dryArtifacts = 0;
  const dry = runCommandScript(script, {
    dryRun: true,
    onArtifact: () => {
      dryArtifacts++;
    },
  });
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.contractVerified, true);
  assert.equal(dry.revisionAfter, dry.revisionBefore);
  assert.equal(dry.doc.nodes.length, 0);
  assert.equal(dryArtifacts, 0);
});

test('corpus (b): volume delta exceeding declared range triggers atomic rollback and enables retry loop', () => {
  const initial = boxDoc(20, 20, 10); // 4,000 mm^3
  const revBefore = revisionOf(initial);

  // Every individual step succeeds, adding another 20x20x20 block (+8,000 mm^3), violating max: 5,000 mm^3
  const oversizedScript: CommandScriptDocument = {
    schema: COMMAND_SCRIPT_SCHEMA,
    schemaVersion: 1,
    commands: [
      { id: 'sketch.rectangle', params: { min: [30, 0], max: [50, 20] } },
      { id: 'extrude', params: { sketch: 2, height: 20 } },
      { id: 'export.step', params: { name: 'should-not-emit' } },
    ],
    effectContract: {
      volumeDeltaRange: { min: 1000, max: 5000, relTol: 0.01 },
      bodyCount: { delta: 1 },
    },
  };

  let emittedArtifacts = 0;
  const failed = runCommandScript(oversizedScript, {
    initialDoc: initial,
    onArtifact: () => {
      emittedArtifacts++;
    },
  });

  assert.equal(failed.ok, false);
  assert.equal(failed.rolledBack, true);
  assert.equal(failed.contractVerified, false);
  assert.equal(failed.doc, initial, 'document must be rolled back to exact pre-execution state');
  assert.equal(failed.revisionAfter, revBefore);
  assert.equal(failed.artifacts.length, 0);
  assert.equal(emittedArtifacts, 0, 'rolled-back script must never fire onArtifact');
  assert.equal(failed.refusal?.code, 'EFFECT_CONTRACT_VIOLATED');
  assert.ok(failed.contractViolations?.some(v => v.clause === 'volumeDeltaRange'));
  assert.equal(failed.effectMetrics?.volumeDeltaMm3, 8000);

  // Agent inspects structured violation, adjusts height from 20 -> 10 (+4,000 mm^3), and retries cleanly
  const correctedScript: CommandScriptDocument = {
    ...oversizedScript,
    commands: [
      { id: 'sketch.rectangle', params: { min: [30, 0], max: [50, 20] } },
      { id: 'extrude', params: { sketch: 2, height: 10 } },
      { id: 'export.step', params: { name: 'corrected' } },
    ],
  };
  const retried = runCommandScript(correctedScript, {
    initialDoc: failed.doc,
    onArtifact: () => {
      emittedArtifacts++;
    },
  });
  assert.equal(retried.ok, true);
  assert.equal(retried.rolledBack, false);
  assert.equal(retried.contractVerified, true);
  assert.equal(retried.bodyCount, 2);
  assert.equal(retried.effectMetrics?.volumeDeltaMm3, 4000);
  assert.equal(emittedArtifacts, 1);

  // Same volume contract enforced on typed V-E-F-B workflow action (`inverse_edit`)
  const vefbFail = executeVefbAgentAction(initial, {
    action: 'inverse_edit',
    face: 'n1.top',
    delta: 15, // +6,000 mm^3, exceeds max 3,000 mm^3
    effectContract: {
      volumeDeltaRange: { min: 500, max: 3000 },
      volumeDeltaSign: 'positive',
    },
  });
  assert.equal(vefbFail.ok, false);
  assert.equal(vefbFail.rolledBack, true);
  assert.equal(vefbFail.contractVerified, false);
  assert.equal(vefbFail.doc, initial);
  assert.equal(vefbFail.refusal?.code, 'EFFECT_CONTRACT_VIOLATED');
  assert.ok(vefbFail.contractViolations?.some(v => v.clause === 'volumeDeltaRange'));

  const vefbPass = executeVefbAgentAction(vefbFail.doc, {
    action: 'inverse_edit',
    face: 'n1.top',
    delta: 5, // +2,000 mm^3, inside [500, 3000]
    effectContract: {
      volumeDeltaRange: { min: 500, max: 3000 },
      volumeDeltaSign: 'positive',
    },
  });
  assert.equal(vefbPass.ok, true);
  assert.equal(vefbPass.rolledBack, false);
  assert.equal(vefbPass.contractVerified, true);
  assert.equal(vefbPass.effectMetrics?.volumeDeltaMm3, 2000);
});

test('corpus (c): interference introduced (multi-body script & assembly placement) rolls back cleanly', () => {
  // 1. Command script adding a second overlapping solid body violates maxInterferences: 0
  const base = boxDoc(20, 20, 20);
  const overlappingScript: CommandScriptDocument = {
    schema: COMMAND_SCRIPT_SCHEMA,
    schemaVersion: 1,
    commands: [
      { id: 'sketch.rectangle', params: { min: [10, 0], max: [30, 20] } },
      { id: 'extrude', params: { sketch: 2, height: 20 } },
    ],
    effectContract: {
      maxInterferences: 0,
    },
  };
  const overlapRes = runCommandScript(overlappingScript, { initialDoc: base });
  assert.equal(overlapRes.ok, false);
  assert.equal(overlapRes.rolledBack, true);
  assert.equal(overlapRes.contractVerified, false);
  assert.equal(overlapRes.doc, base);
  assert.equal(overlapRes.refusal?.code, 'EFFECT_CONTRACT_VIOLATED');
  const interViolation = overlapRes.contractViolations?.find(v => v.clause === 'maxInterferences');
  assert.ok(interViolation, 'expected maxInterferences violation');
  assert.equal((interViolation.actual as { count: number }).count, 1);

  // 2. Non-overlapping (flush-touching at x=20) passes maxInterferences: 0
  const touchingScript: CommandScriptDocument = {
    schema: COMMAND_SCRIPT_SCHEMA,
    schemaVersion: 1,
    commands: [
      { id: 'sketch.rectangle', params: { min: [20, 0], max: [40, 20] } },
      { id: 'extrude', params: { sketch: 2, height: 20 } },
    ],
    effectContract: {
      maxInterferences: 0,
      bodyCount: 2,
    },
  };
  const touchRes = runCommandScript(touchingScript, { initialDoc: base });
  assert.equal(touchRes.ok, true);
  assert.equal(touchRes.rolledBack, false);
  assert.equal(touchRes.contractVerified, true);
  assert.equal(touchRes.effectMetrics?.after.interferenceCount, 0);

  // 3. Exact coincident assembly instance placed directly on top of base is caught and rolled back
  const part = boxDoc(20, 20, 20);
  const coincidentAction = executeWithEffectContract(
    base,
    { maxInterferences: 0 },
    d => ({
      ok: true,
      doc: addPart(d, { name: 'DupBox', doc: part, position: [0, 0, 0] }).doc,
    }),
  );
  assert.equal(coincidentAction.ok, false);
  assert.equal(coincidentAction.rolledBack, true);
  assert.equal(coincidentAction.doc, base);
  assert.ok(coincidentAction.contractViolations?.some(v => v.clause === 'maxInterferences'));
});

test('corpus (d): assembly DOF contract rolls back when DOF does not decrease and commits when mate constrains part', () => {
  const base = boxDoc(40, 40, 10);
  const slider = boxDoc(20, 20, 10);
  const placed = addPart(base, { name: 'Slider', doc: slider, position: [10, 10, 25] });
  const asmDoc = placed.doc;
  const instId = placed.id;

  const beforeSnap = captureGeometryEffectSnapshot(asmDoc, { dofDelta: { strictlyDecreased: true } });
  assert.equal(beforeSnap.totalDof, 6);
  assert.equal(beforeSnap.instanceDof?.[instId], 6);

  // Workflow action that translates the unmated part without constraining any DOF -> DOF stays 6 -> rolled back
  const unconstrained = executeWithEffectContract(
    asmDoc,
    { dofDelta: { strictlyDecreased: true, instanceId: instId } },
    d => ({
      ok: true,
      doc: {
        ...d,
        instances: (d.instances ?? []).map(i => (i.id === instId ? { ...i, position: [12, 12, 20] as [number, number, number] } : i)),
      },
    }),
  );
  assert.equal(unconstrained.ok, false);
  assert.equal(unconstrained.rolledBack, true);
  assert.equal(unconstrained.contractVerified, false);
  assert.equal(unconstrained.doc, asmDoc);
  assert.equal(unconstrained.refusal?.code, 'EFFECT_CONTRACT_VIOLATED');
  assert.ok(unconstrained.contractViolations?.some(v => v.clause === 'dofDelta'));
  assert.equal(unconstrained.effectMetrics?.dofDelta, 0);

  // Workflow action that adds a planar coincident mate (base.top <-> slider.bottom) reduces DOF 6 -> 3 -> committed
  const mated = executeWithEffectContract(
    asmDoc,
    { dofDelta: { strictlyDecreased: true, max: -1, instanceId: instId }, maxInterferences: 0 },
    d => {
      const m = addMate(d, {
        kind: 'coincident',
        a: { part: BASE, face: 'n1.top' },
        b: { part: instId, face: 'n1.bottom' },
      });
      return { ok: true, doc: m.doc };
    },
  );
  assert.equal(mated.ok, true);
  assert.equal(mated.rolledBack, false);
  assert.equal(mated.contractVerified, true);
  assert.equal(mated.effectMetrics?.before.totalDof, 6);
  assert.equal(mated.effectMetrics?.after.totalDof, 3);
  assert.equal(mated.effectMetrics?.dofDelta, -3);
  assert.equal(mated.effectMetrics?.after.interferenceCount, 0);
});

test('corpus (e): broken topology reference introduced rolls back atomically (sync & async verifyReferences)', async () => {
  const base = boxDoc(40, 30, 20);
  const filleted = withNode(base, {
    kind: 'fillet',
    parent: { node: 1, side: 'solid' },
    edges: ['n1.side0|n1.side1'],
    radius: 3,
  });

  // Verify clean baseline has 0 broken references
  const cleanSnap = captureGeometryEffectSnapshot(filleted, { maxBrokenReferences: 0 });
  assert.equal(cleanSnap.brokenReferenceCount, 0);

  // Action introduces a dangling face reference on a mate or held node -> caught and rolled back
  const brokenSync = executeWithEffectContract(
    filleted,
    { maxBrokenReferences: 0 },
    d => ({
      ok: true,
      doc: {
        ...d,
        nodes: d.nodes.map((n, idx) =>
          idx === 2 ? { ...n, suppressed: true as const, held: '"n1.side0|n1.side1" is gone' } : n,
        ),
      },
    }),
  );
  assert.equal(brokenSync.ok, false);
  assert.equal(brokenSync.rolledBack, true);
  assert.equal(brokenSync.contractVerified, false);
  assert.equal(brokenSync.doc, filleted);
  assert.equal(brokenSync.refusal?.code, 'EFFECT_CONTRACT_VIOLATED');
  const brViolation = brokenSync.contractViolations?.find(v => v.clause === 'maxBrokenReferences');
  assert.ok(brViolation, 'expected maxBrokenReferences violation');
  assert.ok((brViolation.actual as { count: number }).count >= 1);

  // Also catches an unresolved drawing / body face color reference asynchronously
  const brokenAsync = await executeWithEffectContractAsync(
    filleted,
    { maxBrokenReferences: 0 },
    async d => ({
      ok: true,
      doc: {
        ...d,
        bodies: {
          n2: { faces: { 'n1.deleted_phantom_face': '#ff0000' } },
        },
      },
    }),
  );
  assert.equal(brokenAsync.ok, false);
  assert.equal(brokenAsync.rolledBack, true);
  assert.equal(brokenAsync.doc, filleted);
  assert.ok(brokenAsync.contractViolations?.some(v => v.clause === 'maxBrokenReferences'));
});

test('corpus (f): requirement non-regression (sync & Layer-4 checkSpec workflow) rolls back on regression', async () => {
  const baseWithReqs: StudioDoc = {
    ...rectanglePart(40, 30, 20),
    requirements: [
      {
        id: 'req-min-vol',
        source: 'Part volume must be at least 20,000 mm^3',
        hard: true,
        check: { op: '>=', query: { fn: 'volume' }, value: 20000 },
      },
      {
        id: 'req-height',
        source: 'Part height must be at least 18 mm',
        hard: true,
        check: { op: '>=', query: { fn: 'bbox', axis: 'z' }, value: 18 },
      },
    ],
  };

  // 1. Sync V-E-F-B workflow action shrinks height from 20 -> 10 mm, breaking both passing requirements -> rolled back
  const regressedVefb = executeVefbAgentAction(baseWithReqs, {
    action: 'inverse_edit',
    face: 'n1.top',
    delta: -10,
    effectContract: { noRequirementRegression: true },
  });
  assert.equal(regressedVefb.ok, false);
  assert.equal(regressedVefb.rolledBack, true);
  assert.equal(regressedVefb.contractVerified, false);
  assert.equal(regressedVefb.doc, baseWithReqs);
  assert.equal(regressedVefb.refusal?.code, 'EFFECT_CONTRACT_VIOLATED');
  const reqViolation = regressedVefb.contractViolations?.find(v => v.clause === 'noRequirementRegression');
  assert.ok(reqViolation);
  assert.deepEqual(
    (reqViolation.actual as { regressedIds: string[] }).regressedIds.sort(),
    ['req-height', 'req-min-vol'],
  );

  // 2. Layer-4 workflow ops runner (`runWorkflowOpsWithContract`) with full `checkSpec` evaluator
  const evalFn = async (d: StudioDoc) => evaluateDoc(d, 0, 8, false);
  const initEval = evaluateDoc(baseWithReqs, 0, 8, false);
  assert.equal(initEval.ok, true);
  const state: ChatState = { doc: baseWithReqs, bodies: initEval.bodies };

  const specEval = createSpecRequirementEvaluator(evalFn);
  const beforeSnap = await specEval(baseWithReqs, initEval.bodies);
  assert.equal(beforeSnap.passCount, 2);

  // Shrinking height via chat workflow ops violates noRequirementRegression -> rolled back to exact prior ChatState
  const regressedOps = await runWorkflowOpsWithContract(
    runTool,
    state,
    [{ tool: 'edit_feature', args: { index: 1, values: { h: 10 } } }],
    evalFn,
    { noRequirementRegression: true },
  );
  assert.equal(regressedOps.ok, false);
  assert.equal(regressedOps.rolledBack, true);
  assert.equal(regressedOps.contractVerified, false);
  assert.equal(regressedOps.state, state, 'ChatState must roll back identically on contract violation');
  assert.equal(regressedOps.refusal?.code, 'EFFECT_CONTRACT_VIOLATED');
  assert.ok(regressedOps.contractViolations?.some(v => v.clause === 'noRequirementRegression'));

  // Growing height 20 -> 25 preserves all requirements -> committed
  const validOps = await runWorkflowOpsWithContract(
    runTool,
    state,
    [{ tool: 'edit_feature', args: { index: 1, values: { h: 25 } } }],
    evalFn,
    { noRequirementRegression: true, volumeDeltaSign: 'positive' },
  );
  assert.equal(validOps.ok, true);
  assert.equal(validOps.rolledBack, false);
  assert.equal(validOps.contractVerified, true);
  assert.equal(validOps.effectMetrics?.volumeDeltaMm3, 6000);
  assert.equal(validOps.effectMetrics?.requirementPassDelta, 0);
});

test('corpus (g): omitted effectContract preserves exact legacy behavior with zero extra contract fields', async () => {
  const base = boxDoc(20, 20, 20);

  // Overlapping script succeeds identically when no contract is supplied
  const legacyScript = runCommandScript(
    {
      schema: COMMAND_SCRIPT_SCHEMA,
      schemaVersion: 1,
      commands: [
        { id: 'sketch.rectangle', params: { min: [10, 0], max: [30, 20] } },
        { id: 'extrude', params: { sketch: 2, height: 20 } },
      ],
    },
    { initialDoc: base },
  );
  assert.equal(legacyScript.ok, true);
  assert.equal(legacyScript.rolledBack, false);
  assert.equal(legacyScript.bodyCount, 2);
  assert.equal('contractVerified' in legacyScript, false);
  assert.equal('contractViolations' in legacyScript, false);
  assert.equal('effectMetrics' in legacyScript, false);

  // V-E-F-B action without effectContract preserves exact legacy receipt shape
  const legacyVefb = executeVefbAgentAction(base, {
    action: 'inverse_edit',
    face: 'n1.top',
    delta: 5,
  });
  assert.equal(legacyVefb.ok, true);
  assert.equal('contractVerified' in legacyVefb, false);
  assert.equal('contractViolations' in legacyVefb, false);
  assert.equal('effectMetrics' in legacyVefb, false);

  // Direct verifyGeometryEffectContract sanity check for unchanged volume sign with tolerance
  const contract: GeometryEffectContract = { volumeDeltaSign: 'unchanged', volumeDeltaRange: { absTol: 1e-2 } };
  const snap = captureGeometryEffectSnapshot(base, contract);
  const verified = verifyGeometryEffectContract(contract, snap, snap);
  assert.equal(verified.ok, true);
  assert.equal(verified.violations.length, 0);
});
