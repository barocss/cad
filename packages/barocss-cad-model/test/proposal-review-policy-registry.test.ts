import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import type { Brep } from '@barocss/cad';
import {
  acceptProposalWith,
  agentMayNotAccept,
  createProposalHandlers,
  partialDoc,
  proposalParts,
  rebaseProposalWith,
} from '../src/chat/part/proposals';
import { BUILTIN_PROPOSAL_REVIEW_POLICIES, createDefaultProposalReviewRegistry, defaultProposalReviewRegistry } from '../src/chat/part/reviewPolicies';
import {
  createProposalReviewRegistry,
  DEFAULT_EVIDENCE_FAILURE,
  type EvidenceProvider,
  type ProposalReviewPolicy,
} from '../src/chat/part/reviewRegistry';
import type { ChatState, PartRun } from '../src/chat/toolKit';
import { dispatchTool } from '../src/chat/tools';
import { rectanglePart, type StudioDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import type { Proposal } from '../src/engine/schema/proposals';
import { digestOf } from '../src/util/digest';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

async function stateOf(doc: StudioDoc): Promise<ChatState> {
  const evaluated = await evaluate(doc);
  assert.ok(evaluated.ok);
  return { doc, bodies: evaluated.bodies };
}

function makeProposal(overrides: Partial<Proposal> = {}): Proposal {
  return {
    id: 'P1',
    title: 'Test proposal',
    status: 'open',
    by: { agent: 'chat' },
    at: '2026-12-01T00:00:00Z',
    base: '0'.repeat(16),
    ops: [{ tool: 'run_command', args: { command: 'hole', faces: ['n1.top'], values: { d: 6, x: 10, y: 10 } } }],
    summary: 'test',
    risk: { level: 'low', features_touched: 1, references_broken: 0, hard_requirements_changed: [], approval: [] },
    ...overrides,
  };
}

const dummyBrep = { bodies: [], shells: [], faces: [], loops: [], coedges: [], edges: [], vertices: [], source: { family: 'test', id: 'n1' } } as unknown as Brep;

test('ProposalReviewRegistry enforces priority ordering, registration tie-breaking, replace, unregister and clone isolation', () => {
  const registry = createProposalReviewRegistry();
  registry.register({ id: 'first-zero', priority: 0 });
  registry.register({ id: 'second-zero' });
  registry.register({ id: 'high', priority: 10 });
  registry.register({ id: 'low', priority: -5 });
  registry.register({ id: 'high-second', priority: 10 });

  assert.deepEqual(registry.list().map(p => p.id), ['high', 'high-second', 'first-zero', 'second-zero', 'low']);

  assert.throws(() => registry.register({ id: 'high', priority: 20 }), /already registered/);
  registry.register({ id: 'high', priority: -1 }, { replace: true });
  assert.deepEqual(registry.list().map(p => p.id), ['high-second', 'first-zero', 'second-zero', 'high', 'low']);

  const cloned = registry.clone();
  cloned.register({ id: 'clone-only', priority: 99 });
  assert.equal(registry.get('clone-only'), undefined);
  assert.equal(cloned.get('clone-only')?.id, 'clone-only');

  assert.equal(registry.unregister('low'), true);
  assert.equal(registry.unregister('missing'), false);
  assert.deepEqual(registry.list().map(p => p.id), ['high-second', 'first-zero', 'second-zero', 'high']);
});

test('ProposalReviewRegistry short-circuits match, modelReviewRevision, refusals and rebase in priority order', () => {
  const doc = rectanglePart(40, 20, 8);
  const proposal = makeProposal();
  const visited: string[] = [];

  const registry = createProposalReviewRegistry([
    {
      id: 'part-low',
      scope: 'part',
      priority: 1,
      match: () => { visited.push('part-low'); return { revision: 'rev-low' }; },
      savedApprovalRefusal: () => { visited.push('refusal-low'); return 'low refusal'; },
      rebase: () => { visited.push('rebase-low'); return { ops: proposal.ops }; },
    },
    {
      id: 'assembly-high',
      scope: 'assembly',
      priority: 20,
      match: () => { visited.push('assembly-high'); return { revision: 'rev-assembly' }; },
    },
    {
      id: 'part-high',
      scope: 'part',
      priority: 10,
      match: () => { visited.push('part-high'); return { revision: 'rev-high' }; },
      savedApprovalRefusal: () => { visited.push('refusal-high'); return 'high refusal'; },
      acceptRefusal: ({ stage }) => stage === 'post-replay' ? 'post-replay block' : undefined,
      rebase: () => { visited.push('rebase-high'); return { error: 'high rebase error' }; },
    },
  ]);

  // Scope='part' skips assembly-high and short-circuits on part-high without invoking part-low.
  const matchedPart = registry.match({ doc, proposal }, 'part');
  assert.equal(matchedPart?.policy.id, 'part-high');
  assert.equal(matchedPart?.match.revision, 'rev-high');
  assert.deepEqual(visited, ['part-high']);

  // Scope='assembly' matches assembly-high directly.
  visited.length = 0;
  assert.equal(registry.modelReviewRevision(doc, proposal, 'assembly'), 'rev-assembly');
  assert.deepEqual(visited, ['assembly-high']);

  // Unscoped match follows priority order (assembly-high first).
  visited.length = 0;
  assert.equal(registry.modelReviewRevision(doc, proposal), 'rev-assembly');
  assert.deepEqual(visited, ['assembly-high']);

  // Refusals & rebase short-circuit on the highest-priority policy.
  visited.length = 0;
  assert.equal(registry.savedApprovalRefusal(proposal), 'high refusal');
  assert.equal(registry.acceptRefusal({ proposal, ops: proposal.ops, stage: 'pre-replay' }), undefined);
  assert.equal(registry.acceptRefusal({ proposal, ops: proposal.ops, stage: 'post-replay' }), 'post-replay block');
  assert.deepEqual(registry.rebase({ doc, proposal, reviewHistory: [] }), { error: 'high rebase error' });
  assert.deepEqual(visited, ['refusal-high', 'rebase-high']);
});

test('ProposalReviewRegistry aggregates approvalReasons, preservedRebaseApprovals and summaryDetails without duplicates', () => {
  const doc = rectanglePart(40, 20, 8);
  const ops = [
    { tool: 'op_a', args: {} },
    { tool: 'op_b', args: {} },
    { tool: 'op_c', args: {} },
  ];
  const proposal = makeProposal({
    ops,
    risk: { level: 'low', features_touched: 1, references_broken: 0, hard_requirements_changed: [], approval: ['kept-a', 'kept-b'] },
  });

  const registry = createProposalReviewRegistry([
    {
      id: 'p1',
      priority: 5,
      approvalReasons: () => ['alpha', 'shared'],
      preservedRebaseApprovals: ['kept-a', 'absent'],
      includeDidInSummary: op => op.tool === 'op_b',
      summaryDetails: () => ['note-from-p1'],
    },
    {
      id: 'p2',
      priority: 1,
      approvalReasons: () => ['shared', 'beta'],
      preservedRebaseApprovals: ['kept-a', 'kept-b'],
      includeDidInSummary: op => op.tool === 'op_a',
      summaryDetails: () => ['note-from-p2'],
    },
  ]);

  assert.deepEqual(registry.approvalReasons({ base: doc, candidate: doc, ops }), ['alpha', 'shared', 'beta']);
  assert.deepEqual(registry.preservedRebaseApprovals(proposal), ['kept-a', 'kept-b']);
  assert.deepEqual(
    registry.summaryDetails({ ops, executedResults: [{ did: 'did A' }, { did: 'did B' }, { did: 'did C' }] }),
    ['did A', 'did B', 'note-from-p1', 'note-from-p2'],
  );
});

test('ProposalReviewRegistry supports inline collectEvidence, standalone EvidenceProvider, failure fallbacks and dynamic labels', async () => {
  const doc = rectanglePart(40, 20, 8);
  const proposal = makeProposal();
  const baseCtx = { base: doc, baseBodies: [], candidate: doc, candidateBodies: [], proposal, evaluate };

  const provider: EvidenceProvider = {
    id: 'custom-provider',
    failureMessage: 'Provider verification failed.',
    collect: ({ match }) => match.revision === 'ok'
      ? { kind: 'part', brep: dummyBrep, geometry: { customMetric: 42 } }
      : undefined,
  };

  const registry = createProposalReviewRegistry([
    {
      id: 'with-provider',
      label: geometry => `Metric ${geometry.customMetric}`,
      match: ({ proposal: p }) => p.title === 'provider-ok' ? { revision: 'ok' }
        : p.title === 'provider-fail' ? { revision: 'fail' } : undefined,
      evidenceProvider: provider,
    },
    {
      id: 'inline-error',
      match: ({ proposal: p }) => p.title === 'inline-err' ? { revision: 'e' } : undefined,
      collectEvidence: () => ({ error: 'Explicit evidence error' }),
    },
    {
      id: 'default-fallback',
      match: ({ proposal: p }) => p.title === 'fallback' ? { revision: 'f' } : undefined,
      collectEvidence: () => undefined,
    },
  ]);

  const okMatch = registry.match({ doc, proposal: makeProposal({ title: 'provider-ok' }) }, 'part')!;
  const okOutcome = await registry.collectEvidence(okMatch, baseCtx);
  assert.equal(okOutcome.ok, true);
  assert.equal(okOutcome.label, 'Metric 42');
  assert.deepEqual(okOutcome.evidence.geometry, { customMetric: 42 });

  const failMatch = registry.match({ doc, proposal: makeProposal({ title: 'provider-fail' }) }, 'part')!;
  const failOutcome = await registry.collectEvidence(failMatch, baseCtx);
  assert.deepEqual(failOutcome, { ok: false, policy: failMatch.policy, error: 'Provider verification failed.' });

  const errMatch = registry.match({ doc, proposal: makeProposal({ title: 'inline-err' }) }, 'part')!;
  const errOutcome = await registry.collectEvidence(errMatch, baseCtx);
  assert.deepEqual(errOutcome, { ok: false, policy: errMatch.policy, error: 'Explicit evidence error' });

  const fallbackMatch = registry.match({ doc, proposal: makeProposal({ title: 'fallback' }) }, 'part')!;
  const fallbackOutcome = await registry.collectEvidence(fallbackMatch, baseCtx);
  assert.deepEqual(fallbackOutcome, { ok: false, policy: fallbackMatch.policy, error: DEFAULT_EVIDENCE_FAILURE });
});

test('custom policy registered into ProposalReviewRegistry integrates end-to-end with proposals pipeline', async () => {
  const initial = await stateOf(rectanglePart(40, 20, 8));
  const holeOp = { tool: 'run_command', args: { command: 'hole', faces: ['n1.top'], values: { d: 6, x: 10, y: 10 } } };
  const customPin = digestOf({ custom: 'pin-v1' });
  const customDirectPin = digestOf({ custom: 'direct-v1' });

  let verifyCalls = 0;
  const customPolicy: ProposalReviewPolicy = {
    id: 'custom-hole-policy',
    scope: 'part',
    priority: 100,
    preservedRebaseApprovals: ['custom rebased badge'],
    match: ({ proposal }) => proposal.ops.some(op => op.args?.command === 'hole') ? { revision: customPin } : undefined,
    directReviewRevision: proposal => proposal.ops.some(op => op.args?.command === 'hole') ? customDirectPin : undefined,
    approvalReasons: ({ ops }) => ops.some(op => op.args?.command === 'hole') ? ['custom hole policy'] : [],
    savedApprovalRefusal: proposal => proposal.ops.some(op => op.args?.command === 'hole')
      ? 'Custom hole policy requires Studio approval.' : undefined,
    partialDocRefusal: ({ leaveOut }) => leaveOut.length ? 'Custom policy forbids partial acceptance.' : undefined,
    summaryDetails: () => ['custom-policy-note'],
    rebase: ({ proposal }) => ({
      ops: proposal.ops,
      approval: ['custom rebased badge'],
      verify: () => { verifyCalls++; return undefined; },
    }),
  };

  const registry = createDefaultProposalReviewRegistry().register(customPolicy);
  const handlers = createProposalHandlers(registry);
  const dispatch: PartRun = (state, tool, input, ev) => dispatchTool(state, tool, input, ev);
  const callOptions = { responseFormat: 'auto' as const, because: '' };

  // 1. Propose attaches custom approval reason and summary detail.
  const proposed = await handlers.propose(initial, { title: 'Custom hole', ops: [holeOp] }, evaluate, callOptions, dispatch);
  assert.equal(proposed.isError, false, proposed.content);
  const [p1] = proposed.state.doc.proposals!;
  assert.ok(p1.risk.approval.includes('custom hole policy'));
  assert.match(p1.summary, /custom-policy-note/);

  // 2. list_proposals surfaces both modelReviewRevision and directReviewRevision from the custom policy.
  const listed = await handlers.list_proposals(proposed.state, {}, evaluate, callOptions, dispatch);
  assert.equal(listed.isError, false);
  const listedRow = JSON.parse(listed.content).proposals[0];
  assert.equal(listedRow.modelReviewRevision, customPin);
  assert.equal(listedRow.directReviewRevision, customDirectPin);

  // 3. Agent acceptance is blocked by savedApprovalRefusal even at L4; user acceptance still works.
  assert.equal(agentMayNotAccept(p1, 4, registry), 'Custom hole policy requires Studio approval.');
  const agentAccept = await acceptProposalWith(dispatch, proposed.state, 'P1', evaluate, { by: { agent: 'chat' } }, registry);
  assert.deepEqual(agentAccept, { error: 'Custom hole policy requires Studio approval.' });

  // 4. partialDoc enforces partialDocRefusal from the custom policy.
  const acceptedUser = await acceptProposalWith(dispatch, proposed.state, 'P1', evaluate, { by: { agent: 'user' } }, registry);
  assert.ok('state' in acceptedUser);
  const parts = proposalParts(proposed.state.doc, acceptedUser.state.doc);
  assert.deepEqual(partialDoc(proposed.state.doc, acceptedUser.state.doc, parts, ['n2'], p1, registry), {
    error: 'Custom policy forbids partial acceptance.',
  });

  // 5. Rebase runs custom policy rebase() + verify() and attaches preserved approval badge.
  const edited = await dispatchTool(proposed.state, 'edit_feature', { index: 1, values: { h: 10 } }, evaluate);
  assert.equal(edited.isError, false);
  const rebased = await rebaseProposalWith(dispatch, edited.state, 'P1', evaluate, { agent: 'user' }, [], registry);
  assert.ok('state' in rebased, JSON.stringify(rebased));
  assert.equal(verifyCalls, 1);
  assert.ok(rebased.state.doc.proposals![0].risk.approval.includes('custom rebased badge'));
});

test('defaultProposalReviewRegistry registers all built-in policies with unique IDs', () => {
  const ids = defaultProposalReviewRegistry.list().map(p => p.id);
  assert.equal(ids.length, BUILTIN_PROPOSAL_REVIEW_POLICIES.length);
  assert.equal(new Set(ids).size, ids.length);
  for (const required of ['placed-height', 'racetrack-bore', 'corner-batch', 'corner-shell-rebase', 'rectangular-duct', 'direct-review', 'direct-thicken']) {
    assert.ok(defaultProposalReviewRegistry.get(required), `missing built-in policy: ${required}`);
  }
});

test('guard: chat/part/proposals.ts, modelCandidate.ts and reviewRegistry.ts never import case-pinned review modules directly', () => {
  const chatPartDir = resolve(import.meta.dirname, '../src/chat/part');
  const forbiddenImportPatterns = [
    /ProposalReview/,
    /ProposalRebase/,
    /Evidence/,
    /directProposalReview/,
    /directThickenProposal/,
    /sweepPathEdit/,
    /sweepCavityWidthEdit/,
    /agentBoxVertexFootprint/,
  ];

  const extractSpecifiers = (source: string): string[] => {
    const out: string[] = [];
    for (const match of source.matchAll(/^\s*import\s+(?:type\s+)?[\s\S]*?\s+from\s+['"]([^'"]+)['"]/gm)) {
      out.push(match[1]);
    }
    return out;
  };

  for (const filename of ['proposals.ts', 'modelCandidate.ts', 'reviewRegistry.ts']) {
    const source = readFileSync(resolve(chatPartDir, filename), 'utf8');
    const specifiers = extractSpecifiers(source);
    const violations = specifiers.filter(spec => forbiddenImportPatterns.some(pattern => pattern.test(spec)));
    assert.deepEqual(violations, [], `${filename} must not import case-pinned review modules directly`);
  }
});
