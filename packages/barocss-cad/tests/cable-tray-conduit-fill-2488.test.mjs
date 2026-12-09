import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NEC_CONDUIT_SIZES,
  necMaxFillPercent,
  analyzeConduitFill,
  selectMinimumConduitTradeSize,
  analyzeCablePulling,
  computeCircuitVoltageDrop,
} from '../dist/index.js';

test('NEC Chapter 9 conduit fill thresholds (53%/31%/40%) and 3-cable jam ratio', () => {
  assert.equal(necMaxFillPercent(1), 53);
  assert.equal(necMaxFillPercent(2), 31);
  assert.equal(necMaxFillPercent(3), 40);
  assert.equal(necMaxFillPercent(6), 40);

  // 3 equal 18.0 mm OD cables in 2" EMT (ID = 52.5 mm):
  // Jam ratio J = 1.05 * 52.5 / 18.0 = 3.0625 -> falls right inside [2.8, 3.2] high-jam-zone!
  const jamCheck = analyzeConduitFill({
    conduitInternalDiameterMM: 52.5,
    cables: [{ outerDiameterMM: 18.0, count: 3, weightKgPerM: 0.45 }],
  });
  assert.equal(jamCheck.totalCableCount, 3);
  assert.equal(jamCheck.maxAllowedFillPercent, 40);
  assert.equal(jamCheck.necCompliant, true);
  assert.ok(jamCheck.jamRatio !== null && Math.abs(jamCheck.jamRatio - (1.05 * 52.5) / 18.0) < 1e-9);
  assert.equal(jamCheck.jamRisk, 'high-jam-zone');
  assert.ok(jamCheck.weightCorrectionFactor > 1.0 && jamCheck.weightCorrectionFactor < 1.5);

  // Trade size selector avoiding jam zone should step up from 2" EMT to 2-1/2" EMT (ID = 69.4 mm)
  const chosenSafe = selectMinimumConduitTradeSize(
    'EMT',
    [{ outerDiameterMM: 18.0, count: 3 }],
    { avoidJamZone: true },
  );
  assert.ok(chosenSafe !== null);
  assert.equal(chosenSafe.tradeSize.tradeSizeInch, '2-1/2');
  assert.equal(chosenSafe.analysis.jamRisk, 'none');
  assert.ok(NEC_CONDUIT_SIZES.PVC40.length >= 9);
});

test('Multi-segment cable pulling tension, capstan bend exponential, SWBP, and reverse-pull optimization', () => {
  // Pull a 3-cable feeder (total 2.4 kg/m, wc = 1.2, mu = 0.35):
  // 50 m straight -> 90 deg bend (R = 0.6 m) -> 10 m straight
  // Pulling from the long straight into the bend multiplies the high tension by e^(mu*wc*pi/2),
  // whereas pulling in reverse pulls only 10 m through the bend first -> much lower peak tension!
  const pull = analyzeCablePulling({
    segments: [
      { kind: 'straight', lengthM: 50, inclineDeg: 0 },
      { kind: 'bend', bendAngleDeg: 90, bendRadiusM: 0.6 },
      { kind: 'straight', lengthM: 10, inclineDeg: 0 },
    ],
    totalCableWeightKgPerM: 2.4,
    frictionCoeff: 0.35,
    weightCorrectionFactor: 1.2,
    maxAllowedTensionN: 3000,
    maxAllowedSwbpNPerM: 7300,
  });

  // Analytical forward checks:
  // Seg 0: T1 = 2.4 * 9.80665 * 50 * 0.35 * 1.2 = 494.255 N
  const expectedT1 = 2.4 * 9.80665 * 50 * 0.35 * 1.2;
  const expectedT2 = expectedT1 * Math.exp(0.35 * 1.2 * (Math.PI / 2));
  const expectedT3 = expectedT2 + 2.4 * 9.80665 * 10 * 0.35 * 1.2;

  assert.ok(Math.abs(pull.segments[0].tensionOutN - expectedT1) < 1e-6);
  assert.ok(Math.abs(pull.segments[1].tensionOutN - expectedT2) < 1e-6);
  assert.ok(Math.abs(pull.finalTensionN - expectedT3) < 1e-6);
  assert.ok(Math.abs(pull.peakSwbpNPerM - (1.2 * expectedT2) / 0.6) < 1e-6);

  // Reverse direction should yield significantly lower final tension
  assert.ok(pull.reverseFinalTensionN < pull.finalTensionN * 0.75);
  assert.equal(pull.recommendedDirection, 'reverse');
  assert.equal(pull.feasible, true);
});

test('3-phase AC and DC circuit voltage drop with temperature compensation', () => {
  // 480 V 3-phase feeder, 100 A, 120 m one-way, 35 mm^2 copper at 75 C, pf = 0.85
  const acDrop = computeCircuitVoltageDrop({
    phase: 'three-phase',
    conductorMaterial: 'copper',
    conductorAreaMM2: 35,
    oneWayLengthM: 120,
    loadCurrentA: 100,
    systemVoltageV: 480,
    powerFactor: 0.85,
    reactanceOhmPerKm: 0.14,
    operatingTempC: 75,
  });

  // rho(75C) = 0.017241 * (1 + 0.00393 * 55) = 0.0209676 Ohm*mm^2/m -> R = 0.59907 Ohm/km
  assert.ok(acDrop.dcResistanceOhmPerKm > 0.58 && acDrop.dcResistanceOhmPerKm < 0.62);
  assert.ok(acDrop.voltageDropV > 11 && acDrop.voltageDropV < 14);
  assert.ok(acDrop.voltageDropPercent > 2.3 && acDrop.voltageDropPercent < 2.9);
  assert.equal(acDrop.compliant, true);
  assert.ok(acDrop.powerLossW > 2000 && acDrop.powerLossW < 2300);

  // Doubling parallel sets must halve voltage drop and ohmic power loss
  const acParallel = computeCircuitVoltageDrop({
    phase: 'three-phase',
    conductorMaterial: 'copper',
    conductorAreaMM2: 35,
    oneWayLengthM: 120,
    loadCurrentA: 100,
    systemVoltageV: 480,
    powerFactor: 0.85,
    reactanceOhmPerKm: 0.14,
    operatingTempC: 75,
    parallelSets: 2,
  });
  assert.ok(Math.abs(acParallel.voltageDropV - acDrop.voltageDropV / 2) < 1e-9);
  assert.ok(Math.abs(acParallel.powerLossW - acDrop.powerLossW / 2) < 1e-9);
});
