import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import { buildMedialAxisVCarve } from '../src/index.ts';

test('#4352: buildMedialAxisVCarve partitions disconnected multi-letter contours into connected shells passing strict checkBrep', () => {
  const vc = buildMedialAxisVCarve({
    contours: [
      [[-18, -6], [-6, -6], [-6, 6], [-18, 6]],
      [[-15, -3], [-15, 3], [-9, 3], [-9, -3]],
      [[4, -6], [10, -6], [10, 6], [4, 6]],
    ],
    vBitAngleDeg: 60,
    maxDepthMM: 3,
  });

  const brep = vc.troughBrep ?? vc.brep;
  assert.ok(brep, 'expected v-carve B-rep');
  assert.ok(brep.shells.length >= 2, `expected >= 2 disconnected shells, got ${brep.shells.length}`);
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `strict check failed: ${chk.issues.map(i => i.message).join('; ')}`);
});
