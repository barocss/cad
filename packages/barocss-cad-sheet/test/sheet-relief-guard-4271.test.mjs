import test from 'node:test';
import assert from 'node:assert/strict';
import { recommendedCornerReliefSize } from '../src/index.ts';

test('#4271: recommendedCornerReliefSize rejects negative/zero thicknessMM and negative bendRadiusMM', () => {
  assert.throws(() => recommendedCornerReliefSize(-2, 2), RangeError);
  assert.throws(() => recommendedCornerReliefSize(0, 2), RangeError);
  assert.throws(() => recommendedCornerReliefSize(2, -1), RangeError);
  assert.throws(() => recommendedCornerReliefSize(NaN, 2), RangeError);
  assert.ok(recommendedCornerReliefSize(2, 2) >= 2);
  assert.ok(recommendedCornerReliefSize(2, 0) >= 2);
});
