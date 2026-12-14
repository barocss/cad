import test from 'node:test';
import assert from 'node:assert/strict';

import { brepMassProperties, checkBrep } from '@barocss/cad';
import { createAnchoredShaft } from '../src/index.ts';

test('#3802 [1]: createAnchoredShaft rejects axialEndBore that penetrates narrower inner step (start & end)', () => {
  // Exact #3802 reproduction: Ø30 x 10 mm end step + Ø15 x 40 mm inner step (total length 50 mm).
  const steppedSpecStart = {
    steps: [
      { diameter: 30, length: 10 },
      { diameter: 15, length: 40 },
    ],
  };

  // Ø20 x 25 bore enters Ø15 step [10, 50] -> must throw RangeError!
  assert.throws(
    () => createAnchoredShaft(steppedSpecStart, {
      id: 'bad_bore_inner_step',
      axialEndBore: { end: 'start', diameter: 20, depth: 25 },
    }),
    RangeError,
  );

  // Ø20 x 10 bore reaches shoulder at z=10 where Ø15 step begins (would sever Ø15 step!) -> must throw RangeError!
  assert.throws(
    () => createAnchoredShaft(steppedSpecStart, {
      id: 'bad_bore_shoulder_sever',
      axialEndBore: { end: 'start', diameter: 20, depth: 10 },
    }),
    RangeError,
  );

  // Mirror on 'end': Ø15 x 40 mm + Ø30 x 10 mm with Ø20 x 25 bore from 'end' -> must throw RangeError!
  const steppedSpecEnd = {
    steps: [
      { diameter: 15, length: 40 },
      { diameter: 30, length: 10 },
    ],
  };
  assert.throws(
    () => createAnchoredShaft(steppedSpecEnd, {
      id: 'bad_bore_end_inner_step',
      axialEndBore: { end: 'end', diameter: 20, depth: 25 },
    }),
    RangeError,
  );
});

test('#3802 [2]: createAnchoredShaft rejects axialEndBore whose depth >= total shaft length', () => {
  const shaftSpec = {
    steps: [
      { diameter: 30, length: 20 },
      { diameter: 24, length: 30 },
    ],
  };
  // Total length = 50 mm: blind bore depth === 50 or depth === 60 must be rejected!
  assert.throws(
    () => createAnchoredShaft(shaftSpec, {
      id: 'bad_bore_equal_len',
      axialEndBore: { end: 'start', diameter: 10, depth: 50 },
    }),
    RangeError,
  );
  assert.throws(
    () => createAnchoredShaft(shaftSpec, {
      id: 'bad_bore_exceed_len',
      axialEndBore: { end: 'end', diameter: 10, depth: 60 },
    }),
    RangeError,
  );
});

test('#3802 [3]: createAnchoredShaft accepts safe multi-step deep bores and shallow wide end bores with exact volume', () => {
  const steppedSpec = {
    steps: [
      { diameter: 30, length: 10 },
      { diameter: 15, length: 40 },
    ],
  };
  const baseVol = Math.PI * (15 * 15 * 10 + 7.5 * 7.5 * 40);

  // 3a. Safe deep bore (Ø10 x 25) penetrating both Ø30 and Ø15 steps (wall >= 2.5 mm on Ø15 step)
  const deepOk = createAnchoredShaft(steppedSpec, {
    id: 'ok_deep_bore',
    axialEndBore: { end: 'start', diameter: 10, depth: 25 },
  });
  assert.equal(checkBrep(deepOk.brep, { strict: true }).valid, true);
  const deepVol = brepMassProperties(deepOk.brep, 1).volume;
  const expectedDeepVol = baseVol - Math.PI * 5 * 5 * 25;
  assert.ok(Math.abs(deepVol - expectedDeepVol) < 1e-2, `deep bore vol=${deepVol} vs ${expectedDeepVol}`);

  // 3b. Safe shallow wide bore (Ø20 x 8) staying strictly inside Ø30 x 10 mm end step (2 mm before Ø15 shoulder)
  const shallowOk = createAnchoredShaft(steppedSpec, {
    id: 'ok_shallow_wide_bore',
    axialEndBore: { end: 'start', diameter: 20, depth: 8 },
  });
  assert.equal(checkBrep(shallowOk.brep, { strict: true }).valid, true);
  const shallowVol = brepMassProperties(shallowOk.brep, 1).volume;
  const expectedShallowVol = baseVol - Math.PI * 10 * 10 * 8;
  assert.ok(Math.abs(shallowVol - expectedShallowVol) < 1e-2, `shallow bore vol=${shallowVol} vs ${expectedShallowVol}`);
});
