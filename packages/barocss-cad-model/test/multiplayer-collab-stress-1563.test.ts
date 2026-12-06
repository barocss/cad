import assert from 'node:assert/strict';
import test from 'node:test';
import {
  COLLAB_REVISION_VIEWS,
  buildCollabStudioDoc,
  getCollabRevisionSummary,
  runMultiplayerCollabStressSuite,
} from '../src/app/multiplayerCollabStress';
import { evaluateDoc } from '../src/engine/evaluate';

test('#1563 Multiplayer CRDT 3-peer Strong Eventual Consistency, TNP v3 B-Rep 3D Diff & >=98% Review Pin Rebinding', () => {
  for (const v of COLLAB_REVISION_VIEWS) {
    const s = getCollabRevisionSummary(v.id);
    assert.equal(s.peerHashesMatch, true);
    assert.ok(s.diffSvg.startsWith('<svg') && s.diffSvg.includes('3D B-REP DIFF'));
    const doc = buildCollabStudioDoc(v.id);
    const evalRes = evaluateDoc(doc, 1, 8, false);
    assert.equal(evalRes.ok, true, `StudioDoc ${v.id} failed evaluation`);
  }

  const report = runMultiplayerCollabStressSuite();
  assert.equal(report.qualified, true, report.summary);
  assert.equal(report.peerConvergence100Pct, true);
  assert.equal(report.permutationsTested, 6);
  assert.ok(report.pinRetentionPct >= 98.0, `pin retention ${report.pinRetentionPct}% < 98%`);
  assert.equal(report.negativeControlsPassed, report.negativeControlsTotal);
});
