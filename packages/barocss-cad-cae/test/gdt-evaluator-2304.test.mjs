import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeFeatureVirtualCondition,
  evaluateTruePositionPattern,
  allocateFastenerPositionTolerance,
} from '../src/index.ts';

test('ASME Y14.5-2018 Virtual Condition, Resultant Condition & Floating/Fixed Fastener Allocation', () => {
  // Internal hole Ø10.0 +0.2/-0.1 with ⊕ Ø0.25 (M)
  const holeVC = computeFeatureVirtualCondition({
    featureKind: 'internal',
    nominalSizeMM: 10.0,
    upperDevMM: 0.2,
    lowerDevMM: -0.1,
    geometricToleranceMM: 0.25,
    modifier: 'MMC',
  });
  assert.ok(Math.abs(holeVC.mmcSizeMM - 9.9) < 1e-9);
  assert.ok(Math.abs(holeVC.lmcSizeMM - 10.2) < 1e-9);
  assert.ok(Math.abs(holeVC.virtualConditionMM - 9.65) < 1e-9);
  assert.ok(Math.abs(holeVC.resultantConditionMM - 10.75) < 1e-9);
  assert.ok(Math.abs(holeVC.maxBonusToleranceMM - 0.30) < 1e-9);

  // Mating external pin Ø9.5 +0.0/-0.1 with ⊕ Ø0.15 (M) -> exact matching VC = 9.65 mm
  const pinVC = computeFeatureVirtualCondition({
    featureKind: 'external',
    nominalSizeMM: 9.5,
    upperDevMM: 0.0,
    lowerDevMM: -0.1,
    geometricToleranceMM: 0.15,
    modifier: 'MMC',
  });
  assert.ok(Math.abs(pinVC.virtualConditionMM - 9.65) < 1e-9);
  assert.ok(pinVC.virtualConditionMM <= holeVC.virtualConditionMM + 1e-9, 'mating pin VC must fit inside hole VC');

  // Floating vs Fixed fastener formulas for M10 (H_MMC = 11.0, F_MMC = 10.0)
  const floating = allocateFastenerPositionTolerance({
    fastenerType: 'floating',
    clearanceHoleMmcMM: 11.0,
    fastenerMmcMM: 10.0,
  });
  assert.equal(floating.guaranteedNoInterference, true);
  assert.ok(Math.abs(floating.clearanceHolePositionTolAtMmcMM - 1.0) < 1e-9);
  assert.ok(Math.abs(floating.matingHolePositionTolAtMmcMM - 1.0) < 1e-9);

  const fixed = allocateFastenerPositionTolerance({
    fastenerType: 'fixed',
    clearanceHoleMmcMM: 11.0,
    fastenerMmcMM: 10.0,
    clearanceShareFraction: 0.4,
  });
  assert.ok(Math.abs(fixed.clearanceHolePositionTolAtMmcMM - 0.4) < 1e-9);
  assert.ok(Math.abs(fixed.matingHolePositionTolAtMmcMM - 0.6) < 1e-9);
});

test('Composite Position (PLTZF + FRTZF Kabsch 2D Best-Fit) & Dynamic MMC Bonus Tolerance', () => {
  // 4-hole square pattern at (+-25, +-25) mm, shifted rigidly by (+0.22, -0.14) mm and rotated +0.25 deg
  const nom = [
    [-25, -25],
    [25, -25],
    [25, 25],
    [-25, 25],
  ];
  const txTrue = 0.22;
  const tyTrue = -0.14;
  const rotDegTrue = 0.25;
  const rad = (rotDegTrue * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const jitter = [[0.01, -0.01], [-0.01, 0.01], [0.01, 0.01], [-0.01, -0.01]];

  const measuredFeatures = nom.map(([x, y], i) => ({
    id: `H${i + 1}`,
    nominalXY: [x, y],
    measuredXY: [
      c * x - s * y + txTrue + jitter[i][0],
      s * x + c * y + tyTrue + jitter[i][1],
    ],
    measuredDiameterMM: 10.10, // +0.20 mm departure from MMC=9.90 -> +0.20 mm bonus!
  }));

  // Composite FCF: Upper PLTZF Ø0.80 (M) | A | B | C, Lower FRTZF Ø0.06 (M) | A
  const composite = evaluateTruePositionPattern({
    featureKind: 'internal',
    nominalSizeMM: 10.0,
    upperDevMM: 0.20,
    lowerDevMM: -0.10,
    upperToleranceMM: 0.80,
    upperModifier: 'MMC',
    lowerCompositeToleranceMM: 0.06,
    lowerCompositeModifier: 'RFS',
    frtzfAllowRotation: true,
    features: measuredFeatures,
  });

  assert.equal(composite.allSizesInSpec, true);
  assert.equal(composite.upperPltzfPasses, true);
  assert.equal(composite.lowerFrtzfPasses, true);
  assert.equal(composite.overallPasses, true);

  // Kabsch + minimax FRTZF must recover the rigid shift & rotation accurately
  assert.ok(composite.frtzfAlignment);
  assert.ok(Math.abs(composite.frtzfAlignment.translateXMM - txTrue) < 0.02);
  assert.ok(Math.abs(composite.frtzfAlignment.translateYMM - tyTrue) < 0.02);
  assert.ok(Math.abs(composite.frtzfAlignment.rotationDeg - rotDegTrue) < 0.05);

  // RFS vs MMC bonus test: hole with true-position error = 0.32 mm (dx = 0.16 mm)
  // Stated Ø0.25 fails RFS, but passes MMC when hole diameter = 10.05 (MMC=9.90 -> bonus=+0.15 -> allowed=0.40)
  const singleHole = [{ id: 'H1', nominalXY: [0, 0], measuredXY: [0.16, 0], measuredDiameterMM: 10.05 }];
  const rfsCheck = evaluateTruePositionPattern({
    featureKind: 'internal',
    nominalSizeMM: 10.0,
    upperDevMM: 0.20,
    lowerDevMM: -0.10,
    upperToleranceMM: 0.25,
    upperModifier: 'RFS',
    features: singleHole,
  });
  const mmcCheck = evaluateTruePositionPattern({
    featureKind: 'internal',
    nominalSizeMM: 10.0,
    upperDevMM: 0.20,
    lowerDevMM: -0.10,
    upperToleranceMM: 0.25,
    upperModifier: 'MMC',
    features: singleHole,
  });
  assert.equal(rfsCheck.overallPasses, false);
  assert.equal(mmcCheck.overallPasses, true);
  assert.ok(Math.abs(mmcCheck.features[0].upperBonusMM - 0.15) < 1e-9);
  assert.ok(Math.abs(mmcCheck.features[0].upperAllowedToleranceMM - 0.40) < 1e-9);
});

test('#5189 evaluateTruePositionPattern clamps MMC/LMC bonus tolerance to |LMC - MMC| for out-of-spec features', () => {
  // Oversized Ø13.00 mm hole on Ø10.0 +0.20/-0.10 (MMC=9.90, LMC=10.20, max legal bonus = 0.30 mm)
  const tp = evaluateTruePositionPattern({
    featureKind: 'internal',
    nominalSizeMM: 10.0,
    upperDevMM: 0.20,
    lowerDevMM: -0.10,
    upperToleranceMM: 0.20,
    upperModifier: 'MMC',
    lowerCompositeToleranceMM: 0.10,
    lowerCompositeModifier: 'MMC',
    features: [
      { id: 'H1_OVERSIZE', nominalXY: [0, 0], measuredXY: [1.20, 0], measuredDiameterMM: 13.00 },
      { id: 'H2', nominalXY: [50, 0], measuredXY: [50.02, 0], measuredDiameterMM: 10.00 },
    ],
  });
  const h1 = tp.features[0];
  assert.equal(h1.sizeInSpec, false);
  assert.ok(Math.abs(h1.upperBonusMM - 0.30) < 1e-9, `expected capped upperBonusMM=0.30, got ${h1.upperBonusMM}`);
  assert.ok(Math.abs(h1.upperAllowedToleranceMM - 0.50) < 1e-9);
  assert.ok(Math.abs(h1.upperMarginMM - (0.50 - 2.40)) < 1e-9, `expected negative margin -1.90, got ${h1.upperMarginMM}`);
  assert.equal(h1.upperPasses, false);
  assert.ok(Math.abs((h1.lowerBonusMM ?? -1) - 0.30) < 1e-9, `expected capped lowerBonusMM=0.30, got ${h1.lowerBonusMM}`);
  assert.ok((h1.lowerMarginMM ?? 1) < 0, `expected negative lowerMarginMM, got ${h1.lowerMarginMM}`);
  assert.equal(tp.overallPasses, false);

  // External pin undersized at MMC (Ø10.0 +0.0/-0.20 -> MMC=10.0, LMC=9.80, max bonus = 0.20 mm)
  const extMmc = evaluateTruePositionPattern({
    featureKind: 'external',
    nominalSizeMM: 10.0,
    upperDevMM: 0.0,
    lowerDevMM: -0.20,
    upperToleranceMM: 0.15,
    upperModifier: 'MMC',
    features: [{ id: 'P1_UNDER', nominalXY: [0, 0], measuredXY: [0.50, 0], measuredDiameterMM: 8.00 }],
  });
  assert.ok(Math.abs(extMmc.features[0].upperBonusMM - 0.20) < 1e-9);
  assert.ok(extMmc.features[0].upperMarginMM < 0);

  // Internal hole undersized at LMC (max bonus = 0.30 mm)
  const intLmc = evaluateTruePositionPattern({
    featureKind: 'internal',
    nominalSizeMM: 10.0,
    upperDevMM: 0.20,
    lowerDevMM: -0.10,
    upperToleranceMM: 0.20,
    upperModifier: 'LMC',
    features: [{ id: 'H1_UNDER', nominalXY: [0, 0], measuredXY: [0.50, 0], measuredDiameterMM: 8.00 }],
  });
  assert.ok(Math.abs(intLmc.features[0].upperBonusMM - 0.30) < 1e-9);
  assert.ok(intLmc.features[0].upperMarginMM < 0);
});
