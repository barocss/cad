import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAsce7DampingCoefficientBM,
  evaluateIsolatorHysteresis,
  designLeadRubberBearing,
  analyzeSeismicBaseIsolation,
} from '../dist/index.js';

test('ASCE 7 Table 17.5-1 damping coefficient B_M interpolation', () => {
  assert.equal(computeAsce7DampingCoefficientBM(0.02), 0.8);
  assert.equal(computeAsce7DampingCoefficientBM(0.05), 1.0);
  assert.equal(computeAsce7DampingCoefficientBM(0.10), 1.2);
  assert.equal(computeAsce7DampingCoefficientBM(0.20), 1.5);
  assert.ok(Math.abs(computeAsce7DampingCoefficientBM(0.15) - 1.35) < 1e-12);
  assert.equal(computeAsce7DampingCoefficientBM(0.60), 2.0);
});

test('Bilinear isolator hysteresis and Lead-Rubber Bearing (LRB) buckling geometry', () => {
  const lrb = designLeadRubberBearing({
    outerDiameterMM: 700,
    leadCoreDiameterMM: 140,
    rubberLayerThicknessMM: 10,
    numRubberLayers: 20,
    rubberShearModulusMPa: 0.6,
    leadYieldShearMPa: 9.5,
    axialLoadKN: 2500,
    lateralDisplacementMM: 250,
  });

  // Total rubber thickness = 200 mm -> shear strain = 250 / 200 = 1.25 (<= 2.5 acceptable)
  assert.equal(lrb.totalRubberThicknessMM, 200);
  assert.ok(Math.abs(lrb.shearStrainRatio - 1.25) < 1e-9);
  assert.equal(lrb.shearStrainAcceptable, true);

  // S1 = (700^2 - 140^2) / (4 * 700 * 10) = 16.8, S2 = 700 / 200 = 3.5
  assert.ok(Math.abs(lrb.firstShapeFactorS1 - 16.8) < 1e-6);
  assert.ok(Math.abs(lrb.secondShapeFactorS2 - 3.5) < 1e-9);
  assert.ok(lrb.characteristicStrengthKN > 140 && lrb.characteristicStrengthKN < 155);
  assert.ok(lrb.overlapAreaRatio > 0.5 && lrb.overlapAreaRatio < 0.65);
  assert.ok(lrb.displacedBucklingLoadKN < lrb.zeroDispBucklingLoadKN);
  assert.equal(lrb.stableAgainstBuckling, true);

  // Hysteresis check at 0.25 m displacement
  const hyst = evaluateIsolatorHysteresis(
    {
      initialStiffnessNPerM: lrb.initialStiffnessKNPerMM * 1e6,
      postYieldStiffnessNPerM: lrb.postYieldStiffnessKNPerMM * 1e6,
      characteristicStrengthN: lrb.characteristicStrengthKN * 1000,
    },
    0.25,
  );
  assert.equal(hyst.yielded, true);
  assert.ok(hyst.effectiveDampingRatio > 0.15 && hyst.effectiveDampingRatio < 0.35);
  assert.ok(hyst.energyDissipatedPerCycleJ > 100000);
});

test('ASCE 7 Chapter 17 iterative base-isolation solver converges and cuts base shear dramatically', () => {
  // 50,000 kN building on 20 LRB isolators, S_M1 = 0.8 g, S_MS = 1.2 g, fixed-base T = 0.5 s
  const iso = analyzeSeismicBaseIsolation({
    seismicWeightKN: 50000,
    isolatorCount: 20,
    isolator: {
      initialStiffnessNPerM: 11.0e6,
      postYieldStiffnessNPerM: 1.1e6,
      characteristicStrengthN: 145e3,
    },
    spectralAccelSM1G: 0.8,
    spectralAccelSMSG: 1.2,
    fixedBasePeriodS: 0.5,
    maxAllowedDisplacementMM: 450,
  });

  assert.equal(iso.converged, true);
  assert.ok(iso.effectivePeriodS > 2.2 && iso.effectivePeriodS < 3.5);
  assert.ok(iso.effectiveDampingRatio > 0.12 && iso.effectiveDampingRatio < 0.35);
  assert.ok(iso.dampingCoefficientBM > 1.2 && iso.dampingCoefficientBM < 1.8);
  assert.ok(iso.designDisplacementMM > 200 && iso.designDisplacementMM < 450);
  assert.equal(iso.withinDisplacementLimit, true);

  // Base isolation should reduce base shear by > 65% relative to fixed-base structure
  assert.ok(iso.fixedBaseShearKN !== null && iso.fixedBaseShearKN > 50000);
  assert.ok(iso.baseShearReductionRatio !== null && iso.baseShearReductionRatio < 0.35);
});
