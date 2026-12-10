import test from 'node:test';
import assert from 'node:assert/strict';
import {
  lookupIeee519TddLimitPct,
  analyzePassiveHarmonicFilter,
} from '../dist/index.js';

test('IEEE 519-2022 TDD limits step cleanly by I_sc / I_L short-circuit ratio', () => {
  assert.equal(lookupIeee519TddLimitPct(15), 5.0);
  assert.equal(lookupIeee519TddLimitPct(35), 8.0);
  assert.equal(lookupIeee519TddLimitPct(80), 12.0);
  assert.equal(lookupIeee519TddLimitPct(500), 15.0);
  assert.equal(lookupIeee519TddLimitPct(1500), 20.0);
});

test('5th-harmonic detuned passive RLC filter (h=4.85) suppresses 6-pulse VFD TDD into IEEE 519 compliance', () => {
  // 480 V industrial bus, S_sc = 25 MVA (I_sc = 30.07 kA), I_L = 1000 A => I_sc/I_L = 30.1 => TDD limit = 8%
  // Mixed plant load (~50% 6-pulse VFD share): I_5 = 120 A, I_7 = 55 A, I_11 = 30 A, I_13 = 20 A => pre-TDD = 13.7%
  const res = analyzePassiveHarmonicFilter({
    systemVoltageLLV: 480,
    fundamentalFreqHz: 60,
    shortCircuitMva: 25,
    sourceXrRatio: 8,
    maxDemandCurrentA: 1000,
    filterNetKvar: 300,
    tunedHarmonicOrder: 4.85,
    reactorQualityFactorQ: 50,
    harmonics: [
      { order: 5, currentA: 120 },
      { order: 7, currentA: 55 },
      { order: 11, currentA: 30 },
      { order: 13, currentA: 20 },
    ],
  });

  // Capacitor voltage elevation = 4.85^2 / (4.85^2 - 1) = 23.5225 / 22.5225 = 1.0444
  assert.ok(Math.abs(res.capacitorVoltageElevationFactor - 23.5225 / 22.5225) < 1e-6);
  assert.ok(res.capacitorOperatingVoltageLLV > 498 && res.capacitorOperatingVoltageLLV < 506);
  assert.equal(res.ieee519TddLimitPct, 8.0);
  assert.ok(res.preFilterTddPct > 13);
  // Filter absorbs > 75% of 5th harmonic and drops total utility TDD below 8% limit
  assert.ok(res.harmonicEvaluations[0].attenuationFactor < 0.25);
  assert.ok(res.postFilterTddPct < res.ieee519TddLimitPct);
  assert.equal(res.passesIeee519TddLimit, true);
  // Parallel resonance sits safely below tuned order 4.85
  assert.ok(res.parallelResonanceOrder > 3.2 && res.parallelResonanceOrder < 4.8);
});
