import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ADHESIVE_PRESETS,
  PARALLEL_KEY_PRESETS,
  buildVolkersenShearLagSvg,
  runAdhesiveLapJointCalc,
  runParallelKeyCalc,
} from '../src/ui/toleranceAdhesiveKeyModel';

test('Adhesive lap joint evaluates Volkersen shear-lag SCF, peel & Hart-Smith capacity (#3078)', () => {
  const single = runAdhesiveLapJointCalc(ADHESIVE_PRESETS[0]);
  assert.ok(single.shearConcentrationFactor > 1.2);
  assert.ok(single.peakPeelStressMPa > 0, 'single-lap develops Goland-Reissner edge peel');
  assert.ok(single.hartSmithUltimateLoadN > ADHESIVE_PRESETS[0].appliedLoadN);
  const svg = buildVolkersenShearLagSvg(single);
  assert.ok(svg.includes('<svg') && svg.includes('Volkersen'));

  const dbl = runAdhesiveLapJointCalc(ADHESIVE_PRESETS[1]);
  assert.equal(dbl.peakPeelStressMPa, 0, 'symmetric double-lap eliminates eccentric peel');
});

test('DIN 6885/6892 parallel key joint evaluates key shear, crushing & required length (#3078)', () => {
  for (const preset of PARALLEL_KEY_PRESETS) {
    const res = runParallelKeyCalc(preset);
    assert.ok(res.widthMM >= 5 && res.heightMM >= 5);
    assert.ok(res.governingSafetyFactor > 1.2);
    assert.ok(res.minRequiredLengthMM > 5);
  }
});
