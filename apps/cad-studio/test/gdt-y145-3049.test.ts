import assert from 'node:assert/strict';
import test from 'node:test';
import {
  runGdtFastenerAllocationCalc,
  runGdtVirtualConditionCalc,
} from '../src/ui/gdtY145PanelModel';

test('ASME Y14.5 Virtual Condition computes MMC/LMC/RFS boundaries & bonus tolerance (#3049)', () => {
  const holeMmc = runGdtVirtualConditionCalc({
    featureKind: 'internal',
    nominalSizeMM: 10,
    upperDevMM: 0.2,
    lowerDevMM: -0.05,
    geometricToleranceMM: 0.25,
    modifier: 'MMC',
  });
  // MMC of hole = 9.95, VC = 9.95 - 0.25 = 9.70, max bonus = 0.25
  assert.ok(Math.abs(holeMmc.mmcSizeMM - 9.95) < 1e-6);
  assert.ok(Math.abs(holeMmc.virtualConditionMM - 9.7) < 1e-6);
  assert.ok(Math.abs(holeMmc.maxBonusToleranceMM - 0.25) < 1e-6);

  const pinMmc = runGdtVirtualConditionCalc({
    featureKind: 'external',
    nominalSizeMM: 10,
    upperDevMM: 0,
    lowerDevMM: -0.1,
    geometricToleranceMM: 0.15,
    modifier: 'MMC',
  });
  // MMC of pin = 10.00, VC = 10.15
  assert.ok(Math.abs(pinMmc.virtualConditionMM - 10.15) < 1e-6);

  const rfs = runGdtVirtualConditionCalc({
    featureKind: 'internal',
    nominalSizeMM: 10,
    upperDevMM: 0.2,
    lowerDevMM: -0.05,
    geometricToleranceMM: 0.25,
    modifier: 'RFS',
  });
  assert.equal(rfs.maxBonusToleranceMM, 0);
});

test('ASME Y14.5 Floating vs Fixed Fastener allocation satisfies H_MMC - F_MMC budget (#3049)', () => {
  const floating = runGdtFastenerAllocationCalc({
    fastenerType: 'floating',
    clearanceHoleMmcMM: 9.0,
    fastenerMmcMM: 8.0,
    clearanceSharePct: 40,
  });
  assert.equal(floating.guaranteedNoInterference, true);
  assert.ok(Math.abs(floating.clearanceHolePositionTolAtMmcMM - 1.0) < 1e-6);
  assert.ok(Math.abs(floating.matingHolePositionTolAtMmcMM - 1.0) < 1e-6);

  const fixed = runGdtFastenerAllocationCalc({
    fastenerType: 'fixed',
    clearanceHoleMmcMM: 9.0,
    fastenerMmcMM: 8.0,
    clearanceSharePct: 40,
  });
  assert.equal(fixed.guaranteedNoInterference, true);
  assert.ok(Math.abs(fixed.clearanceHolePositionTolAtMmcMM - 0.4) < 1e-6);
  assert.ok(Math.abs(fixed.matingHolePositionTolAtMmcMM - 0.6) < 1e-6);
});
