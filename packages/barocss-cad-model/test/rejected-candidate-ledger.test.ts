import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { evaluatePart } from '../src/engine/evaluate';
import { rectanglePart, type StudioDoc } from '../src/engine/doc';
import { readStudioDoc } from '../src/engine/migrate';
import { documentRevision, digestOf, requirementEvidenceRevision } from '../src/util/digest';
import { revisionOf } from '../src/util/revision';
import { recordOutcomeLedgerEntry } from '../src/analysis/outcomeLedger';
import { runBoardScenario, type BoardScenario } from '../src/team/boardScenario';
import {
  CandidateBoard,
  REJECTED_CANDIDATE_LEDGER_SCHEMA,
  candidateFingerprintOf,
  computeRejectedCandidateEvidenceHash,
  createRejectedCandidateRecord,
  findAllPriorRejections,
  findPriorRejection,
  listRejectedCandidates,
  recordRejectedCandidate,
  verifyRejectedCandidateRecord,
} from '../src/team/candidates';
import { proposalIsStale, rejectProposal } from '../src/chat/proposals';
import { runTool, type ChatState } from '../src/chat/tools';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

async function stateOf(doc: StudioDoc): Promise<ChatState> {
  const r = await evaluate(doc);
  assert.ok(r.ok, r.ok ? '' : r.error.detail);
  return { doc, bodies: r.bodies, turnBase: doc };
}

const BIG_EXTEND_OP = {
  tool: 'edit_feature',
  args: { index: 1, values: { h: 20 } },
};

const HOLE_OP = {
  tool: 'run_command',
  args: { command: 'hole', faces: ['n1.top'], values: { d: 6, x: 10, y: 10 } },
};

const MAX_VOL_REQ = {
  id: 'R_MAX_VOL',
  source: 'volume must stay at most 8000 mm^3',
  hard: true,
  check: { op: '<=' as const, query: { fn: 'volume' as const }, value: 8000 },
};

test('gate-rejected candidate persists across CandidateBoard save/open and JSON reload with full findings & SHA-256 integrity', async () => {
  const baseDoc: StudioDoc = { ...rectanglePart(40, 20, 8), requirements: [MAX_VOL_REQ] };
  const baseRev = revisionOf(baseDoc);
  const baseDocDigest = documentRevision(baseDoc);
  const baseEvidenceRev = requirementEvidenceRevision(baseDoc);

  const board = new CandidateBoard(await stateOf(baseDoc), evaluate);
  const started = board.start({
    operationId: 'op-start-overvol',
    candidate: 'cand_oversized',
    patch: { ops: [BIG_EXTEND_OP] },
  });
  assert.equal(started.ok, true);

  const built = await board.run('op-run-overvol', 'cand_oversized');
  assert.equal(built.ok, true);

  const accepted = await board.accept('op-accept-overvol', 'cand_oversized');
  assert.equal(accepted.ok, false);
  assert.equal(accepted.code, 'GATE_FAILED');

  // Accepted geometry and document revision must remain strictly unchanged.
  assert.equal(board.state.revision, baseRev);
  assert.equal(documentRevision(board.state.doc), baseDocDigest);
  assert.equal(requirementEvidenceRevision(board.state.doc), baseEvidenceRev);
  assert.equal(board.state.doc.nodes.length, baseDoc.nodes.length);

  // Persisted rejected candidate ledger entry exists immediately on the board's document.
  const entries = board.rejectedCandidates();
  assert.equal(entries.length, 1);
  const rec = entries[0];
  assert.equal(rec.schema, REJECTED_CANDIDATE_LEDGER_SCHEMA);
  assert.equal(rec.candidateId, 'cand_oversized');
  assert.equal(rec.baseRevision, baseRev);
  assert.equal(rec.rejectionReason, 'gate_failed');
  assert.equal(rec.gateVerdict, 'fail');
  assert.ok(rec.findings.some(f => f.code === 'HARD_FAILED' && f.message.includes('R_MAX_VOL')));
  assert.ok(rec.gates && rec.gates.length > 0);
  assert.equal(rec.fingerprint, candidateFingerprintOf({ ops: [BIG_EXTEND_OP] }));
  assert.match(rec.evidenceHash, /^[a-f0-9]{64}$/);
  assert.match(rec.digest, /^[a-f0-9]{64}$/);
  assert.equal(verifyRejectedCandidateRecord(rec).valid, true);

  // Persist through Studio binary/JSON file round-trip (fresh session reload).
  const savedBytes = board.save();
  const reopened = await CandidateBoard.open(savedBytes, evaluate);
  assert.ok(!('code' in reopened), 'code' in reopened ? reopened.message : '');
  if ('code' in reopened) return;

  const afterReload = reopened.rejectedCandidates();
  assert.equal(afterReload.length, 1);
  assert.deepEqual(afterReload[0], rec);
  assert.equal(verifyRejectedCandidateRecord(afterReload[0]).valid, true);

  // Also verify JSON serialize -> readStudioDoc round-trip.
  const parsedJson = readStudioDoc(JSON.stringify(board.state.doc));
  assert.ok('doc' in parsedJson, 'error' in parsedJson ? parsedJson.error : '');
  if ('doc' in parsedJson) {
    assert.deepEqual(listRejectedCandidates(parsedJson.doc), [rec]);
  }

  // Re-proposing the exact same candidate (even under a new candidate ID) in the fresh session surfaces priorRejection.
  const reproposed = reopened.start({
    operationId: 'op-start-retry',
    candidate: 'cand_retry_same_ops',
    patch: { ops: [BIG_EXTEND_OP] },
  });
  assert.equal(reproposed.ok, true);
  assert.ok(reproposed.priorRejection, 'expected priorRejection reminder on identical re-proposed candidate');
  assert.equal(reproposed.priorRejection.candidateId, 'cand_oversized');
  assert.equal(reproposed.priorRejection.rejectionReason, 'gate_failed');
  assert.equal(reproposed.priorRejection.fingerprint, rec.fingerprint);
});

test('user-rejected board candidate and Studio/Chat proposal persist with reason, note, and re-proposal reminder', async () => {
  // 1. CandidateBoard.reject() path + superseded replacement + monotonic survival across accept/undo/redo
  const baseDoc = rectanglePart(40, 20, 8);
  const board = new CandidateBoard(await stateOf(baseDoc), evaluate);

  assert.equal(board.start({ operationId: 'op-s1', candidate: 'cand_a', patch: { ops: [HOLE_OP] } }).ok, true);
  assert.equal((await board.run('op-r1', 'cand_a')).ok, true);
  const rejOut = board.reject('op-rej1', 'cand_a', 'Hole weakens mounting tab', 'reviewer-1');
  assert.equal(rejOut.ok, true);
  assert.equal(board.statusOf('cand_a'), 'refused');
  // Calling reject() again on an already-refused candidate is refused and must not duplicate ledger entries.
  const dupRej = board.reject('op-rej1-dup', 'cand_a', 'Second click', 'reviewer-1');
  assert.equal(dupRej.ok, false);
  assert.equal(dupRej.code, 'NOT_BUILT');

  const userRejected = board.rejectedCandidates({ rejectionReason: 'user_rejected' });
  assert.equal(userRejected.length, 1);
  assert.equal(userRejected[0].candidateId, 'cand_a');
  assert.equal(userRejected[0].rejectedBy, 'reviewer-1');
  assert.equal(userRejected[0].note, 'Hole weakens mounting tab');
  assert.equal(verifyRejectedCandidateRecord(userRejected[0]).valid, true);

  // Superseded candidate when replaced before acceptance:
  // 1) Replacing cand_b with a brand-new op must NOT falsely surface the just-superseded record as priorRejection.
  const FRESH_OP = { tool: 'edit_feature', args: { index: 1, values: { h: 12 } } };
  assert.equal(board.start({ operationId: 'op-s2', candidate: 'cand_b', patch: { ops: [BIG_EXTEND_OP] } }).ok, true);
  const replacedFresh = board.start({ operationId: 'op-s2-fresh', candidate: 'cand_b', patch: { ops: [FRESH_OP] } });
  assert.equal(replacedFresh.ok, true);
  assert.equal(replacedFresh.priorRejection, undefined, 'brand-new op replacing a slot must not report its own superseded entry');
  // 2) Replacing cand_b with previously user_rejected HOLE_OP must surface the user_rejected record (not superseded).
  const replacedWithPrior = board.start({ operationId: 'op-s3', candidate: 'cand_b', patch: { ops: [HOLE_OP] } });
  assert.equal(replacedWithPrior.ok, true);
  assert.equal(replacedWithPrior.priorRejection?.rejectionReason, 'user_rejected');
  assert.equal(replacedWithPrior.priorRejection?.candidateId, 'cand_a');
  assert.equal(board.rejectedCandidates({ rejectionReason: 'superseded' }).length, 2);

  // Accept a different candidate, then undo & redo: rejected ledger stays intact across all snapshots.
  assert.equal((await board.run('op-r3', 'cand_b')).ok, true);
  assert.equal((await board.accept('op-a3', 'cand_b')).ok, true);
  assert.equal(board.rejectedCandidates().length, 3);
  assert.equal(board.undo('op-u1').ok, true);
  assert.equal(board.rejectedCandidates().length, 3);
  assert.equal(board.redo('op-rd1').ok, true);
  assert.equal(board.rejectedCandidates().length, 3);

  // 2. Chat/Studio proposal rejectProposal() + propose() re-proposal reminder + list_proposals(all: true) query
  const initial = await stateOf(rectanglePart(40, 20, 8));
  const proposed1 = await runTool(initial, 'propose', { title: 'Center mounting hole', ops: [HOLE_OP] }, evaluate);
  assert.equal(proposed1.isError, false, proposed1.content);
  const p1Id = JSON.parse(proposed1.content).proposal as string;

  const rejectedDoc = rejectProposal(proposed1.state.doc, p1Id, 'Conflicts with PCB keepout', 'lead-eng');
  assert.ok(!('error' in rejectedDoc), 'error' in rejectedDoc ? rejectedDoc.error : '');
  if ('error' in rejectedDoc) return;

  const ledgerAfterReject = listRejectedCandidates(rejectedDoc);
  assert.equal(ledgerAfterReject.length, 1);
  assert.equal(ledgerAfterReject[0].candidateId, p1Id);
  assert.equal(ledgerAfterReject[0].rejectionReason, 'user_rejected');
  assert.equal(ledgerAfterReject[0].rejectedBy, 'lead-eng');
  assert.equal(ledgerAfterReject[0].note, 'Conflicts with PCB keepout');
  assert.equal(verifyRejectedCandidateRecord(ledgerAfterReject[0]).valid, true);

  // Re-proposing identical ops via agent `propose` tool surfaces `prior_rejection`.
  const stateAfterReject: ChatState = { ...proposed1.state, doc: rejectedDoc };
  const proposed2 = await runTool(stateAfterReject, 'propose', { title: 'Retry hole', ops: [HOLE_OP] }, evaluate);
  assert.equal(proposed2.isError, false, proposed2.content);
  const payload2 = JSON.parse(proposed2.content) as Record<string, unknown>;
  const prior = payload2.prior_rejection as Record<string, unknown> | undefined;
  assert.ok(prior, 'expected prior_rejection in propose tool output when repeating rejected ops');
  assert.equal(prior.candidateId, p1Id);
  assert.equal(prior.rejectionReason, 'user_rejected');
  assert.equal(prior.note, 'Conflicts with PCB keepout');

  // Agent query via `list_proposals` with `all: true` exposes persisted `rejected_candidates`.
  const listed = await runTool(proposed2.state, 'list_proposals', { all: true }, evaluate);
  assert.equal(listed.isError, false, listed.content);
  const listedPayload = JSON.parse(listed.content) as Record<string, unknown>;
  const listedRejected = listedPayload.rejected_candidates as unknown[];
  assert.ok(Array.isArray(listedRejected) && listedRejected.length === 1);
});

test('rejected candidate ledger is strictly isolated from active design state and matches outcomeLedger SHA-256 hash convention', async () => {
  const baseDoc = rectanglePart(40, 20, 8);
  const openState = await runTool(await stateOf(baseDoc), 'propose', { title: 'Open candidate', ops: [HOLE_OP] }, evaluate);
  assert.equal(openState.isError, false);
  const docWithOpen = openState.state.doc;

  const revBefore = revisionOf(docWithOpen);
  const docDigestBefore = documentRevision(docWithOpen);
  const evRevBefore = requirementEvidenceRevision(docWithOpen);
  const nodesBefore = structuredClone(docWithOpen.nodes);

  // Construct an outcome-ledger-compatible SHA-256 evidenceHash via digestOf and verify parity.
  const sharedEvidence = computeRejectedCandidateEvidenceHash({ gate: 'dfm', minWallMm: 0.4, limitMm: 1.2 });
  assert.equal(sharedEvidence, digestOf({ gate: 'dfm', minWallMm: 0.4, limitMm: 1.2 }));
  const outcomeEntry = recordOutcomeLedgerEntry({
    actor: { kind: 'agent', id: 'cad-agent' },
    operation: 'thin-wall-check',
    baseline: { revision: revBefore, metrics: { minWallMm: 1.5 } },
    result: { revision: revBefore, metrics: { minWallMm: 1.5 } },
    evidenceHash: sharedEvidence,
    recordedAt: '2026-12-29T00:00:00.000Z',
  });
  assert.equal(outcomeEntry.evidenceHash, sharedEvidence);

  const { doc: nextDoc, record } = recordRejectedCandidate(docWithOpen, {
    candidateId: 'cand_thin_wall',
    ops: [BIG_EXTEND_OP],
    baseRevision: revBefore,
    gateVerdict: 'fail',
    findings: [{ code: 'DFM_FAILED', message: 'Wall thickness 0.4 mm below 1.2 mm limit', gate: 'dfm' }],
    rejectionReason: 'gate_failed',
    evidenceHash: sharedEvidence,
    rejectedAt: '2026-12-29T00:00:01.000Z',
  });

  // Input document was not mutated; active geometry & revision hashes are 100% invariant; open proposal is NOT stale.
  assert.equal(docWithOpen.rejectedCandidates, undefined);
  assert.deepEqual(nextDoc.nodes, nodesBefore);
  assert.equal(revisionOf(nextDoc), revBefore);
  assert.equal(documentRevision(nextDoc), docDigestBefore);
  assert.equal(requirementEvidenceRevision(nextDoc), evRevBefore);
  assert.equal(proposalIsStale(nextDoc.proposals![0], requirementEvidenceRevision(nextDoc)), false);

  // Hash format parity & tamper detection (including schema tampering).
  assert.equal(record.evidenceHash, outcomeEntry.evidenceHash);
  assert.equal(verifyRejectedCandidateRecord(record).valid, true);
  assert.equal(verifyRejectedCandidateRecord({ ...record, note: 'tampered' }).valid, false);
  assert.equal(verifyRejectedCandidateRecord({ ...record, evidenceHash: 'not-a-sha256' }).valid, false);
  assert.equal(
    verifyRejectedCandidateRecord({ ...record, schema: 'evil.schema/v99' as unknown as typeof record.schema }).valid,
    false,
  );

  // Filtering, limit=0 edge case, cloning immutability, and findPriorRejection / findAllPriorRejections.
  const { doc: doc2 } = recordRejectedCandidate(nextDoc, {
    candidateId: 'cand_thin_wall_v2',
    ops: [BIG_EXTEND_OP],
    baseRevision: revBefore,
    rejectionReason: 'user_rejected',
    note: 'Still too thin',
    rejectedAt: '2026-12-29T00:00:02.000Z',
  });
  const allMatches = findAllPriorRejections(doc2, { ops: [BIG_EXTEND_OP] });
  assert.equal(allMatches.length, 2);
  const latest = findPriorRejection(doc2, { ops: [BIG_EXTEND_OP] });
  assert.equal(latest?.candidateId, 'cand_thin_wall_v2');
  assert.equal(latest?.note, 'Still too thin');

  assert.deepEqual(listRejectedCandidates(doc2, { limit: 0 }), []);
  const limited = listRejectedCandidates(doc2, { limit: 1 });
  assert.equal(limited.length, 1);
  assert.equal(limited[0].candidateId, 'cand_thin_wall_v2');
  (limited[0] as { note?: string }).note = 'mutated-clone';
  assert.equal(listRejectedCandidates(doc2)[1].note, 'Still too thin');

  // Strict input validation guards.
  assert.throws(() => createRejectedCandidateRecord({
    candidateId: '',
    ops: [HOLE_OP],
    baseRevision: revBefore,
    rejectionReason: 'gate_failed',
  }), /candidateId/);
  assert.throws(() => createRejectedCandidateRecord({
    candidateId: 'c1',
    baseRevision: revBefore,
    rejectionReason: 'gate_failed',
  }), /fingerprint or ops/);
  assert.throws(() => createRejectedCandidateRecord({
    candidateId: 'c1',
    ops: [HOLE_OP],
    baseRevision: revBefore,
    rejectionReason: 'gate_failed',
    evidenceHash: 'bad-hash',
  }), /64-char lowercase hex SHA-256/);
  assert.throws(() => listRejectedCandidates(doc2, { limit: -1 }), /non-negative integer/);
});

test('A7.5 candidates-nine-steps conformance scenario passes deterministically with rejected ledger active', async () => {
  const scPath = resolve(process.cwd(), '../barocss-cad/conformance/a7/candidates/candidates-nine-steps.json');
  const sc = JSON.parse(readFileSync(scPath, 'utf8')) as BoardScenario;
  const run1 = await runBoardScenario(sc, evaluate);
  assert.deepEqual(run1.steps, sc.expect);
  const run2 = await runBoardScenario(sc, evaluate);
  assert.deepEqual(run2.outcomes, run1.outcomes);
});
