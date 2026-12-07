import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyDoc } from '../src/doc/types';
import { withNode } from '../src/doc/graph';
import { evaluatePart, snapshotOf, snapshotOfAsync } from '../src/engine/evaluate';

describe('#1892 snapshot cache hit with onProgress callback', () => {
  it('reuses cached snapshot in snapshotOf and snapshotOfAsync even when onProgress is passed', async () => {
    let doc = emptyDoc();
    doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30] });
    doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 15 });

    const first = evaluatePart(doc, 1);
    assert.equal(first.ok, true, first.ok ? '' : first.error.detail);

    const cachedSync = snapshotOf(doc, { onProgress: () => {} });
    const cachedAgain = snapshotOf(doc, { onProgress: () => {} });
    assert.equal(cachedSync, cachedAgain, 'snapshotOf must hit partSnapshotCache even with onProgress');

    const cachedAsync = await snapshotOfAsync(doc, { onProgress: () => {} });
    assert.equal(cachedAsync, cachedSync, 'snapshotOfAsync must hit partSnapshotCache even with onProgress');
  });
});
