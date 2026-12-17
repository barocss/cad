import test from 'node:test';
import assert from 'node:assert/strict';

import {
  diffFeatureDag,
  formatDagDiffSummary,
  mergeFeatureDag3Way,
} from '../src/dagDiffMerge.ts';

test('diffFeatureDag identifies added, removed, modified, and unchanged features', () => {
  const revA = {
    schemaVersion: '1',
    features: [
      { id: 'f1', type: 'extrude', params: { depth: 10, draft: 0 } },
      { id: 'f2', type: 'fillet', params: { radius: 2 }, dependsOn: ['f1'] },
      { id: 'f3', type: 'hole', params: { diameter: 5 }, dependsOn: ['f1'] },
    ],
  };
  const revB = {
    schemaVersion: '1',
    features: [
      { id: 'f1', type: 'extrude', params: { depth: 14, draft: 0 } },
      { id: 'f2', type: 'fillet', params: { radius: 2 }, dependsOn: ['f1'] },
      { id: 'f4', type: 'chamfer', params: { size: 1 }, dependsOn: ['f1'] },
    ],
  };

  const diff = diffFeatureDag(revA, revB);
  assert.equal(diff.added.length, 1);
  assert.equal(diff.added[0].id, 'f4');
  assert.equal(diff.removed.length, 1);
  assert.equal(diff.removed[0].id, 'f3');
  assert.equal(diff.modified.length, 1);
  assert.equal(diff.modified[0].id, 'f1');
  assert.equal(diff.modified[0].paramChanges[0].key, 'depth');
  assert.equal(diff.unchangedCount, 1);

  const summary = formatDagDiffSummary(diff);
  assert.match(summary, /\+ f4 \(chamfer\)/);
  assert.match(summary, /- f3 \(hole\)/);
  assert.match(summary, /~ f1 \(depth: 10 -> 14\)/);
});

test('mergeFeatureDag3Way merges disjoint parameter edits and additions without conflicts', () => {
  const base = {
    schemaVersion: '1',
    features: [
      { id: 'base', type: 'extrude', params: { depth: 10, width: 50 } },
    ],
  };
  const ours = {
    schemaVersion: '1',
    features: [
      { id: 'base', type: 'extrude', params: { depth: 15, width: 50 } },
      { id: 'holeA', type: 'hole', params: { diameter: 6 }, dependsOn: ['base'] },
    ],
  };
  const theirs = {
    schemaVersion: '1',
    features: [
      { id: 'base', type: 'extrude', params: { depth: 10, width: 65 } },
      { id: 'filletB', type: 'fillet', params: { radius: 3 }, dependsOn: ['base'] },
    ],
  };

  const res = mergeFeatureDag3Way(base, ours, theirs);
  assert.equal(res.ok, true);
  assert.equal(res.conflicts.length, 0);
  assert.equal(res.merged.features.length, 3);
  const baseNode = res.merged.features.find(f => f.id === 'base');
  assert.ok(baseNode);
  assert.deepEqual(baseNode.params, { depth: 15, width: 65 });
});

test('mergeFeatureDag3Way reports parameter and delete-vs-modify conflicts', () => {
  const base = {
    features: [
      { id: 'f1', type: 'extrude', params: { depth: 10 } },
      { id: 'f2', type: 'hole', params: { diameter: 5 } },
    ],
  };
  const ours = {
    features: [
      { id: 'f1', type: 'extrude', params: { depth: 12 } },
    ],
  };
  const theirs = {
    features: [
      { id: 'f1', type: 'extrude', params: { depth: 20 } },
      { id: 'f2', type: 'hole', params: { diameter: 8 } },
    ],
  };

  const res = mergeFeatureDag3Way(base, ours, theirs);
  assert.equal(res.ok, false);
  assert.ok(res.conflicts.some(c => c.featureId === 'f1' && c.field === 'params.depth'));
  assert.ok(res.conflicts.some(c => c.featureId === 'f2' && c.field === 'node'));
});

test('diffFeatureDag rejects duplicate feature ids', () => {
  assert.throws(
    () =>
      diffFeatureDag(
        {
          features: [
            { id: 'dup', type: 'extrude', params: {} },
            { id: 'dup', type: 'hole', params: {} },
          ],
        },
        { features: [] },
      ),
    RangeError,
  );
});
