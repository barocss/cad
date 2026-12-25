import test from 'node:test';
import assert from 'node:assert/strict';

import {
  rainflowCountCycles,
  evaluateVariableAmplitudeFatigue,
  analyzeFractureAndParisGrowth,
} from '../src/index.ts';

test('ASTM E1049-85 Figure 6 Rainflow Benchmark & Palmgren-Miner Variable-Amplitude Fatigue', () => {
  // Official ASTM E1049-85 Section 5.4.4 / Figure 6 example sequence:
  const astmSignal = [-2, 1, -3, 5, -1, 3, -4, 4, -2];
  const rf = rainflowCountCycles(astmSignal);

  // Official ASTM E1049 exact result:
  // 1 full cycle of range 4 (mean 1: -1 <-> 3)
  // 6 half-cycles of ranges: 3, 4, 8, 9, 8, 6
  assert.equal(rf.fullCycleCount, 1);
  assert.equal(rf.halfCycleCount, 6);
  assert.equal(rf.maxRange, 9);

  const fullCycles = rf.cycles.filter(c => c.count === 1.0);
  assert.equal(fullCycles.length, 1);
  assert.equal(fullCycles[0].range, 4);
  assert.equal(fullCycles[0].mean, 1);

  const halfRangesSorted = rf.cycles.filter(c => c.count === 0.5).map(c => c.range).sort((a, b) => a - b);
  assert.deepEqual(halfRangesSorted, [3, 4, 6, 8, 8, 9]);

  // Variable-amplitude Miner fatigue: scaled to 50 MPa per unit -> tensile mean stress (Goodman)
  // must predict shorter life than zero-mean-correction ('none')!
  const stressHist = astmSignal.map(v => v * 50 + 80); // shifted up +80 MPa tensile mean
  const goodman = evaluateVariableAmplitudeFatigue({
    stressHistoryMPa: stressHist,
    ultimateStrengthMPa: 800,
    basquinStrengthCoeffMPa: 1100,
    basquinExponentB: -0.09,
    enduranceLimitMPa: 150,
    meanStressCorrection: 'goodman',
  });
  const uncorrected = evaluateVariableAmplitudeFatigue({
    stressHistoryMPa: stressHist,
    ultimateStrengthMPa: 800,
    basquinStrengthCoeffMPa: 1100,
    basquinExponentB: -0.09,
    enduranceLimitMPa: 150,
    meanStressCorrection: 'none',
  });
  assert.ok(goodman.damagePerBlock > uncorrected.damagePerBlock, 'tensile mean stress under Goodman must increase fatigue damage');
  assert.ok(goodman.blocksToFailure < uncorrected.blocksToFailure);
  assert.ok(goodman.blocksToFailure > 0 && Number.isFinite(goodman.blocksToFailure));
});

test('LEFM Fracture Toughness & Paris-Erdogan Crack Growth: matches exact closed-form analytical integral & threshold arrest', () => {
  // Infinite center-cracked plate (Y = 1.0, m = 3.0) has EXACT analytical Paris integral:
  // N_f = (2 / (C * (deltaSigma * sqrt(pi))^3)) * (1/sqrt(a0) - 1/sqrt(ac))
  const a0_mm = 2.0;
  const sMax = 150; // MPa
  const KIc = 50;   // MPa*sqrt(m)
  const C = 1.0e-11;
  const m = 3.0;

  const res = analyzeFractureAndParisGrowth({
    crackGeometry: 'infinite-center-crack',
    initialCrackLengthMM: a0_mm,
    maxStressMPa: sMax,
    minStressMPa: 0,
    fractureToughnessMPaSqrtM: KIc,
    parisC_MPerCycle: C,
    parisExponentM: m,
  });

  const expectedAcM = Math.pow(KIc / sMax, 2) / Math.PI;
  const expectedAcMM = expectedAcM * 1000;
  const a0_m = a0_mm * 1e-3;
  const expectedNf = (2 / (C * Math.pow(sMax * Math.sqrt(Math.PI), 3))) * (1 / Math.sqrt(a0_m) - 1 / Math.sqrt(expectedAcM));

  assert.equal(res.immediateFracture, false);
  assert.equal(res.crackArrestedBelowThreshold, false);
  assert.ok(Math.abs(res.criticalCrackLengthMM - expectedAcMM) < 1e-6);
  assert.ok(
    Math.abs(res.cyclesToFailure - expectedNf) / expectedNf < 1e-5,
    `expected exact Paris life ${expectedNf.toFixed(1)}, got ${res.cyclesToFailure.toFixed(1)}`,
  );
  assert.equal(res.growthCurve.length, 21);

  // Finite single-edge crack (higher Y > 1.12) must have shorter critical crack size & fewer cycles than infinite center crack
  const edge = analyzeFractureAndParisGrowth({
    crackGeometry: 'single-edge-crack',
    initialCrackLengthMM: a0_mm,
    plateWidthMM: 50,
    maxStressMPa: sMax,
    minStressMPa: 0,
    fractureToughnessMPaSqrtM: KIc,
    parisC_MPerCycle: C,
    parisExponentM: m,
  });
  assert.ok(edge.initialGeometryFactorY > 1.12);
  assert.ok(edge.criticalCrackLengthMM < res.criticalCrackLengthMM);
  assert.ok(edge.cyclesToFailure < res.cyclesToFailure);

  // Crack arrest below threshold deltaK_th
  const arrested = analyzeFractureAndParisGrowth({
    crackGeometry: 'infinite-center-crack',
    initialCrackLengthMM: 0.5,
    maxStressMPa: 60,
    minStressMPa: 0,
    fractureToughnessMPaSqrtM: 50,
    parisC_MPerCycle: 1e-11,
    parisExponentM: 3,
    thresholdDeltaK_MPaSqrtM: 5.0,
  });
  assert.equal(arrested.crackArrestedBelowThreshold, true);
  assert.equal(arrested.cyclesToFailure, Infinity);

  // #5198: Repeating-block fatigue must be phase-invariant via ASTM E1049-85 §5.4.3 peak-rotation
  const baseFatigue = {
    ultimateStrengthMPa: 800,
    basquinStrengthCoeffMPa: 1100,
    basquinExponentB: -0.09,
    enduranceLimitMPa: 0,
    meanStressCorrection: 'goodman',
  };
  const blockZeroStart = evaluateVariableAmplitudeFatigue({
    ...baseFatigue,
    stressHistoryMPa: [0, 200, 0, -200],
  });
  const blockPeakStart = evaluateVariableAmplitudeFatigue({
    ...baseFatigue,
    stressHistoryMPa: [200, -200, 200],
  });
  const blockValleyStart = evaluateVariableAmplitudeFatigue({
    ...baseFatigue,
    stressHistoryMPa: [-200, 0, 200, 0],
  });
  assert.ok(
    Math.abs(blockZeroStart.blocksToFailure - blockPeakStart.blocksToFailure) / blockPeakStart.blocksToFailure < 1e-12,
    `zero-start=${blockZeroStart.blocksToFailure} vs peak-start=${blockPeakStart.blocksToFailure}`,
  );
  assert.ok(
    Math.abs(blockValleyStart.blocksToFailure - blockPeakStart.blocksToFailure) / blockPeakStart.blocksToFailure < 1e-12,
    `valley-start=${blockValleyStart.blocksToFailure} vs peak-start=${blockPeakStart.blocksToFailure}`,
  );

  // #5198: Inverted Paris stress (minStressMPa > maxStressMPa) and non-finite stress must throw
  assert.throws(
    () =>
      analyzeFractureAndParisGrowth({
        crackGeometry: 'infinite-center-crack',
        initialCrackLengthMM: 2.0,
        maxStressMPa: 150,
        minStressMPa: 200,
        fractureToughnessMPaSqrtM: 50,
        parisC_MPerCycle: 1e-11,
        parisExponentM: 3.0,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      analyzeFractureAndParisGrowth({
        crackGeometry: 'infinite-center-crack',
        initialCrackLengthMM: 2.0,
        maxStressMPa: 150,
        minStressMPa: Number.NaN,
        fractureToughnessMPaSqrtM: 50,
        parisC_MPerCycle: 1e-11,
        parisExponentM: 3.0,
      }),
    Error,
  );
});
