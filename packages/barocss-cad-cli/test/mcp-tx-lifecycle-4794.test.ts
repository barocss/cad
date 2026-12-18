import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createTransactionPreview,
  discardTransactionPreview,
  evaluateTransactionCommit,
} from '../src/mcpTransactionLifecycle.ts';

describe('mcpTransactionLifecycle (#4794)', () => {
  it('commits a pending additive preview when revision matches', () => {
    const preview = createTransactionPreview({
      id: 'tx_1',
      baseRevision: 4,
      diff: { addedIds: ['body_1'] },
    });
    assert.equal(preview.status, 'pending');
    assert.equal(preview.requiresApproval, false);

    const decision = evaluateTransactionCommit(preview, 4);
    assert.equal(decision.allowed, true);
    assert.equal(decision.reason, 'ok');
    assert.equal(decision.preview.status, 'committed');
  });

  it('rejects commit and marks preview stale when document revision changed', () => {
    const preview = createTransactionPreview({
      id: 'tx_2',
      baseRevision: 4,
      diff: { modifiedIds: ['feat_1'] },
    });

    const stale = evaluateTransactionCommit(preview, 5);
    assert.equal(stale.allowed, false);
    assert.equal(stale.reason, 'revision_mismatch');
    assert.equal(stale.preview.status, 'stale');

    const retry = evaluateTransactionCommit(stale.preview, 5);
    assert.equal(retry.allowed, false);
    assert.equal(retry.reason, 'not_pending');
  });

  it('requires explicit approval for destructive changes and supports discard', () => {
    const preview = createTransactionPreview({
      id: 'tx_3',
      baseRevision: 10,
      diff: { removedIds: ['body_2'], brokenRefs: ['mate_1'] },
    });
    assert.equal(preview.requiresApproval, true);

    const blocked = evaluateTransactionCommit(preview, 10);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.reason, 'approval_required');

    const approved = evaluateTransactionCommit(preview, 10, { approved: true });
    assert.equal(approved.allowed, true);
    assert.equal(approved.preview.status, 'committed');

    const discarded = discardTransactionPreview(preview);
    assert.equal(discarded.allowed, true);
    assert.equal(discarded.reason, 'discarded');
    assert.equal(discarded.preview.status, 'discarded');
  });
});
