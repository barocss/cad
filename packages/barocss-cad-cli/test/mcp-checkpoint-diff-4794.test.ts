import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createMcpCheckpoint,
  diffMcpCheckpoints,
  evaluateMcpRestore,
} from '../src/mcpCheckpointDiff.ts';

describe('MCP checkpoint/restore/diff contract (#4794)', () => {
  it('computes deterministic sorted added, modified, removed, and unchanged counts', () => {
    const base = createMcpCheckpoint('cp-1', 'initial', 1, [
      ['b', 'hash-b-1'],
      ['a', 'hash-a-1'],
      ['c', 'hash-c-1'],
    ]);
    const next = createMcpCheckpoint('cp-2', 'after-fillet', 2, [
      ['a', 'hash-a-1'],
      ['b', 'hash-b-2'],
      ['e', 'hash-e-1'],
      ['d', 'hash-d-1'],
    ]);

    const diff = diffMcpCheckpoints(base, next);
    assert.deepEqual(diff.addedIds, ['d', 'e']);
    assert.deepEqual(diff.modifiedIds, ['b']);
    assert.deepEqual(diff.removedIds, ['c']);
    assert.equal(diff.unchangedCount, 1);
    assert.equal(diff.fromRevision, 1);
    assert.equal(diff.toRevision, 2);
  });

  it('guards restore against missing checkpoints and revision mismatch', () => {
    const cp1 = createMcpCheckpoint('cp-1', 'base', 3, [['box', 'h1']]);
    const cp2 = createMcpCheckpoint('cp-2', 'edited', 4, [
      ['box', 'h2'],
      ['hole', 'h3'],
    ]);

    const stale = evaluateMcpRestore([cp1, cp2], 'cp-1', cp2, 3);
    assert.equal(stale.allowed, false);
    assert.equal(stale.reason, 'revision_mismatch');

    const missing = evaluateMcpRestore([cp1, cp2], 'cp-999', cp2, 4);
    assert.equal(missing.allowed, false);
    assert.equal(missing.reason, 'not_found');

    const ok = evaluateMcpRestore([cp1, cp2], 'cp-1', cp2, 4);
    assert.equal(ok.allowed, true);
    assert.equal(ok.reason, 'ok');
    assert.deepEqual(ok.diff?.removedIds, ['hole']);
    assert.deepEqual(ok.diff?.modifiedIds, ['box']);
  });
});
