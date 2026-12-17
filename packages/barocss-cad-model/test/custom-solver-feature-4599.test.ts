import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateCadPart, outputOf, type Brep } from '@barocss/cad';
import { runShadowFillet } from '@barocss/cad/plugin';
import {
  computeSolverContentHash,
  createCustomSolverFeature,
  deserializeCustomSolverFeature,
  reevaluateCustomSolverFeature,
  serializeCustomSolverFeature,
} from '../src/doc/customSolverFeature';

function makeBox(dx = 20, dy = 20, dz = 10): Brep {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0] as [number, number], max: [dx, dy] as [number, number] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: dz },
    ],
  });
  return outputOf(snap, 'b').brep;
}

function firstEdgeName(brep: Brep): string {
  const edge = brep.edges.find((e) => e.name);
  assert.ok(edge?.name, 'expected a named edge on box B-Rep');
  return edge.name;
}

function filletEdge(brep: Brep, edge: string, radius: number, id: string): Brep {
  return runShadowFillet({ brep, op: 'fillet', edges: [edge], radius, id }, { mode: 'baseline' }).result;
}

test('#4599: save/reopen round-trip reproduces identical shape fingerprint deterministically', () => {
  const box = makeBox(20, 20, 10);
  const edge = firstEdgeName(box);
  const source = 'export default (ctx) => filletEdge(ctx.inputBrep, ctx.inputs[0].ref, ctx.parameters.radius);';

  const feature = createCustomSolverFeature({
    id: 'csf-fillet-1',
    partId: 'part-bracket',
    op: 'fillet',
    solverSource: source,
    inputs: [{ kind: 'edge', ref: edge }],
    parameters: { radius: 1 },
    provenance: {
      author: 'agent',
      authorId: 'track-c',
      rationale: 'Fallback for RADIUS_EXCEEDS_FACE on thin flange',
      targetRefusalCodes: ['RADIUS_EXCEEDS_FACE'],
    },
    executionPolicy: {
      embedOnExport: true,
      requireApprovalOnOpen: false,
      trustMode: 'allow-verified-hash',
    },
  });

  assert.equal(feature.contentHash, computeSolverContentHash(source));

  const run1 = reevaluateCustomSolverFeature(feature, {
    inputBrep: box,
    upstreamSignature: '20x20x10',
    execute: (ctx) => filletEdge(ctx.inputBrep, ctx.inputs[0].ref, Number(ctx.parameters.radius), 'csf_out'),
  });
  assert.equal(run1.status, 'valid');
  assert.equal(run1.usedNewResult, true);
  assert.ok(run1.brep);

  const reopened = deserializeCustomSolverFeature(serializeCustomSolverFeature(run1.feature));
  const run2 = reevaluateCustomSolverFeature(reopened, {
    inputBrep: box,
    upstreamSignature: '20x20x10',
    execute: (ctx) => filletEdge(ctx.inputBrep, ctx.inputs[0].ref, Number(ctx.parameters.radius), 'csf_out'),
  });
  assert.equal(run2.status, 'valid');
  assert.equal(run2.feature.state.lastValidResultHash, run1.feature.state.lastValidResultHash);
  assert.equal(run2.feature.state.lastValidInputHash, run1.feature.state.lastValidInputHash);
});

test('#4599: upstream parameter change succeeds with replacement and preserves previous valid B-Rep on failure', () => {
  const boxA = makeBox(20, 20, 10);
  const edgeA = firstEdgeName(boxA);
  const feature = createCustomSolverFeature({
    id: 'csf-fillet-2',
    partId: 'part-plate',
    op: 'fillet',
    solverSource: 'return fillet(input, r);',
    inputs: [{ kind: 'edge', ref: edgeA }],
    parameters: { radius: 1 },
    provenance: { author: 'user', rationale: 'Custom corner blend' },
    executionPolicy: { trustMode: 'allow-verified-hash', requireApprovalOnOpen: false },
  });

  // Initial valid evaluation
  const initial = reevaluateCustomSolverFeature(feature, {
    inputBrep: boxA,
    upstreamSignature: '20x20x10',
    execute: (ctx) => filletEdge(ctx.inputBrep, ctx.inputs[0].ref, 1, 'v1'),
  });
  assert.equal(initial.status, 'valid');
  assert.ok(initial.brep);

  // Upstream dimension change (success path)
  const boxB = makeBox(30, 24, 12);
  const edgeB = firstEdgeName(boxB);
  const updatedFeature = { ...initial.feature, inputs: [{ kind: 'edge' as const, ref: edgeB }] };
  const resized = reevaluateCustomSolverFeature(updatedFeature, {
    inputBrep: boxB,
    previousValidBrep: initial.brep,
    upstreamSignature: '30x24x12',
    execute: (ctx) => filletEdge(ctx.inputBrep, ctx.inputs[0].ref, 1, 'v2'),
  });
  assert.equal(resized.status, 'valid');
  assert.equal(resized.usedNewResult, true);
  assert.notEqual(resized.feature.state.lastValidResultHash, initial.feature.state.lastValidResultHash);

  // Failure path: solver returns untouched input (no volume decrease for fillet)
  const failed = reevaluateCustomSolverFeature(resized.feature, {
    inputBrep: boxB,
    previousValidBrep: resized.brep,
    upstreamSignature: '30x24x12-bad',
    execute: (ctx) => ctx.inputBrep,
  });
  assert.equal(failed.status, 'error');
  assert.equal(failed.usedNewResult, false);
  assert.equal(failed.brep, resized.brep);
  assert.ok(failed.issues.length > 0);
});

test('#4599: tampered solver code (hash mismatch), approval gate, and export stripping policy', () => {
  const box = makeBox(20, 20, 10);
  const prevBrep = box;

  const feature = createCustomSolverFeature({
    id: 'csf-secure',
    partId: 'part-housing',
    op: 'fillet',
    solverSource: 'safe_solver_v1()',
    bundleRef: 'bundle://solvers/fillet-v1',
    inputs: [{ kind: 'edge', ref: firstEdgeName(box) }],
    provenance: { author: 'agent', rationale: 'Hardened blend' },
    executionPolicy: {
      embedOnExport: false,
      requireApprovalOnOpen: true,
      trustMode: 'prompt',
    },
  });

  // 1. Approval gate blocks execution until explicitly approved
  let executed = false;
  const unapproved = reevaluateCustomSolverFeature(feature, {
    inputBrep: box,
    previousValidBrep: prevBrep,
    executionApproved: false,
    execute: () => {
      executed = true;
      return box;
    },
  });
  assert.equal(unapproved.status, 'pending-approval');
  assert.equal(executed, false);
  assert.equal(unapproved.brep, prevBrep);

  // 2. Hash mismatch blocks execution even when approved
  const tampered = { ...feature, solverSource: 'TAMPERED_CODE()' };
  const mismatch = reevaluateCustomSolverFeature(tampered, {
    inputBrep: box,
    previousValidBrep: prevBrep,
    executionApproved: true,
    execute: () => {
      executed = true;
      return box;
    },
  });
  assert.equal(mismatch.status, 'hash-mismatch');
  assert.equal(executed, false);
  assert.equal(mismatch.brep, prevBrep);

  // 3. Export policy strips inline solverSource while keeping contentHash, bundleRef, and policy
  const exported = deserializeCustomSolverFeature(serializeCustomSolverFeature(feature, { forExport: true }));
  assert.equal(exported.solverSource, undefined);
  assert.equal(exported.bundleRef, 'bundle://solvers/fillet-v1');
  assert.equal(exported.contentHash, feature.contentHash);
  assert.equal(exported.executionPolicy.embedOnExport, false);
  assert.equal(exported.executionPolicy.requireApprovalOnOpen, true);
});
