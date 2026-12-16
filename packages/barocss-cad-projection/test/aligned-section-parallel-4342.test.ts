import test from 'node:test';
import assert from 'node:assert/strict';
import { subdBrep } from '@barocss/cad';
import { createAlignedSectionView } from '../src/index.ts';

test('#4342: createAlignedSectionView rejects parallel/overlapping cutting arms (0-degree bend angle)', () => {
  const x = 50, y = 10, z = 5;
  const bar = subdBrep({
    positions: [-x, -y, -z, x, -y, -z, x, y, -z, -x, y, -z, -x, -y, z, x, -y, z, x, y, z, -x, y, z],
    faces: [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [0, 4, 7, 3], [1, 2, 6, 5]],
    creases: [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]],
  });

  assert.throws(
    () => createAlignedSectionView([bar], { pivot: [0, 0], armA: [50, 0], armB: [50, 0] }),
    err => /parallel|overlapping|0-degree|ALIGNED_SECTION_DEGENERATE_ARM/i.test(err?.message ?? ''),
  );
  assert.throws(
    () => createAlignedSectionView([bar], { pivot: [0, 0], armA: [30, 0], armB: [80, 0] }),
    err => /parallel|overlapping|0-degree|ALIGNED_SECTION_DEGENERATE_ARM/i.test(err?.message ?? ''),
  );

  // Opposite arms (180° straight cut) and bent arms (e.g. 135°) must still succeed
  const ok135 = createAlignedSectionView([bar], { pivot: [0, 0], armA: [-50, 0], armB: [35, 35] });
  assert.ok(ok135.view.projection.edges.length > 0);
});
