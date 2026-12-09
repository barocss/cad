import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  PIPE_ALLOY_MATERIALS,
  analyzeThermalPipeExpansion,
} from '../dist/index.js';

describe('Wave 18 Item 2 (#2362) — ASME B31.3 Thermal Pipe Expansion Loop & Elbow SIF Analyzer', () => {
  it('computes exact thermal growth, rigid anchor thrust, ASME B31.3 SA & elbow SIF, and guided-cantilever leg sizing', () => {
    // 6" Sch 40 A106 Gr. B steam line: Do = 168.3 mm, t = 7.11 mm, L = 40 m, 20 C -> 220 C (dT = 200 C)
    const res = analyzeThermalPipeExpansion({
      material: 'a106-grb-carbon-steel',
      pipeOuterDiameterMM: 168.3,
      wallThicknessMM: 7.11,
      straightRunLengthM: 40,
      installTempC: 20,
      operatingTempC: 220,
      loopGeometry: 'l-bend',
    });
    const mat = PIPE_ALLOY_MATERIALS['a106-grb-carbon-steel'];
    const expectedDeltaL = mat.thermalExpansionPerK * 40000 * 200; // 96.8 mm
    assert.ok(Math.abs(res.freeThermalExpansionMM - expectedDeltaL) < 1e-9);
    assert.ok(res.rigidAnchorThrustN > 1.5e6, 'rigidly anchored 6" steam pipe generates > 1.5 MN thrust!');
    assert.ok(Math.abs(res.allowableStressRangeSaMPa - 1.5 * 138) < 1e-9);
    assert.ok(res.elbowInPlaneSifI > 1.5 && res.elbowFlexibilityFactorK > 3.0);
    assert.ok(res.minRequiredLegLengthM > 3.0 && res.minRequiredLegLengthM < 12.0);
    assert.equal(res.passesAsmeB313Code, true);
    assert.ok(Math.abs(res.intensifiedBendingStressMPa - res.allowableStressRangeSaMPa) < 1e-6);
    // Flexible L-bend cuts anchor thrust by > 50x compared to rigid anchor!
    assert.ok(res.flexibleAnchorForceN < res.rigidAnchorThrustN * 0.02);
  });

  it('verifies U-loop leg reduction by sqrt(2), high-cycle fatigue factor f < 1, and undersized leg code failure', () => {
    const base = {
      material: 'ss304-stainless',
      pipeOuterDiameterMM: 114.3,
      wallThicknessMM: 6.02,
      straightRunLengthM: 30,
      installTempC: 20,
      operatingTempC: 180,
    };
    const lBend = analyzeThermalPipeExpansion({ ...base, loopGeometry: 'l-bend' });
    const uLoop = analyzeThermalPipeExpansion({ ...base, loopGeometry: 'u-loop' });
    // U-loop splits expansion 50/50 across two legs -> each leg is shorter by exact 1/sqrt(2)
    assert.ok(Math.abs(lBend.minRequiredLegLengthM / uLoop.minRequiredLegLengthM - Math.SQRT2) < 1e-9);

    // High cycle count (100,000 cycles) lowers ASME B31.3 fatigue factor f < 1 -> lowers SA & lengthens required leg
    const highCycle = analyzeThermalPipeExpansion({ ...base, thermalCycleCount: 100000 });
    assert.ok(highCycle.stressRangeFactorF < 0.65);
    assert.ok(highCycle.allowableStressRangeSaMPa < lBend.allowableStressRangeSaMPa);
    assert.ok(highCycle.minRequiredLegLengthM > lBend.minRequiredLegLengthM);

    // Undersized provided leg fails ASME B31.3 stress range check
    const undersized = analyzeThermalPipeExpansion({
      ...base,
      loopGeometry: 'l-bend',
      providedLegLengthM: lBend.minRequiredLegLengthM * 0.5,
    });
    assert.equal(undersized.passesAsmeB313Code, false);
    assert.ok(Math.abs(undersized.stressSafetyFactor - 0.25) < 1e-9);
  });
});
