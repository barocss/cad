import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzePcbTraceAmpacity,
  analyzeBusbarAmpacity,
} from '../dist/index.js';

describe('Wave 19 Item 4 (#2368) — IPC-2221 PCB Copper Trace & AC/DC Busbar Ampacity', () => {
  it('evaluates IPC-2221 external vs internal PCB trace sizing, resistance, voltage drop, and Joule heating', () => {
    // 1. Auto-size external 1 oz copper trace for 3 A at max 10 C temperature rise
    const ext = analyzePcbTraceAmpacity({
      layer: 'external',
      copperWeightOz: 1.0,
      currentA: 3.0,
      traceLengthMM: 100,
      ambientTempC: 25,
      maxTempRiseC: 10,
    });
    assert.ok(ext.minRequiredWidthMM > 1.2 && ext.minRequiredWidthMM < 1.6);
    assert.ok(Math.abs(ext.predictedTempRiseC - 10.0) < 1e-6);
    assert.ok(Math.abs(ext.allowableCurrentA - 3.0) < 1e-6);
    assert.equal(ext.passesTempRiseLimit, true);
    assert.ok(ext.resistanceOhm > 0.02 && ext.voltageDropV > 0.05 && ext.powerDissipationW > 0.15);

    // 2. Internal layer (k = 0.024 vs 0.048) requires strictly wider trace (2^(1/0.725) ~= 2.60x wider!)
    const intLayer = analyzePcbTraceAmpacity({
      layer: 'internal',
      copperWeightOz: 1.0,
      currentA: 3.0,
      maxTempRiseC: 10,
    });
    assert.ok(Math.abs(intLayer.minRequiredWidthMM / ext.minRequiredWidthMM - Math.pow(2, 1 / 0.725)) < 1e-6);

    // 3. Undersized trace flags temperature-rise limit failure
    const thin = analyzePcbTraceAmpacity({
      layer: 'external',
      copperWeightOz: 1.0,
      traceWidthMM: 0.5,
      currentA: 5.0,
      maxTempRiseC: 15,
    });
    assert.equal(thin.passesTempRiseLimit, false);
    assert.ok(thin.predictedTempRiseC > 40);
  });

  it('evaluates solid copper/aluminum busbar DC vs AC skin depth, coupled thermal equilibrium, and short-circuit Lorentz force', () => {
    // 1. Copper 50 x 10 mm busbar carrying 600 A DC vs 400 Hz AC (aerospace/inverter)
    const dcCu = analyzeBusbarAmpacity({
      conductor: 'copper-c110',
      widthMM: 50,
      thicknessMM: 10,
      lengthM: 2.0,
      currentA: 600,
      frequencyHz: 0,
      ambientTempC: 35,
      parallelSpacingMM: 50,
      peakFaultCurrentKA: 20, // 20 kA peak short-circuit fault
    });
    assert.equal(dcCu.skinDepthMM, Infinity);
    assert.equal(dcCu.acResistanceFactor, 1.0);
    assert.ok(dcCu.temperatureRiseC > 5 && dcCu.temperatureRiseC < 50);
    // Exact parallel-busbar Lorentz force: mu0 * (20000)^2 / (2*pi*0.05) = 2e-7 * 4e8 / 0.05 = 1600 N/m!
    assert.ok(Math.abs((dcCu.shortCircuitForceNPerM ?? 0) - 1600) < 1e-6);

    // 2. 400 Hz AC causes shallow skin depth (~3.5 mm < 10 mm bar) -> higher AC resistance & higher steady temperature!
    const ac400 = analyzeBusbarAmpacity({
      conductor: 'copper-c110',
      widthMM: 50,
      thicknessMM: 10,
      lengthM: 2.0,
      currentA: 600,
      frequencyHz: 400,
      ambientTempC: 35,
    });
    assert.ok(ac400.skinDepthMM < 4.5);
    assert.ok(ac400.acResistanceFactor > 1.3);
    assert.ok(ac400.temperatureRiseC > dcCu.temperatureRiseC * 1.25);

    // 3. Aluminum 6101 busbar of identical dimensions has higher resistance & higher temperature rise than copper
    const dcAl = analyzeBusbarAmpacity({
      conductor: 'aluminum-6101',
      widthMM: 50,
      thicknessMM: 10,
      lengthM: 2.0,
      currentA: 600,
      frequencyHz: 0,
      ambientTempC: 35,
    });
    assert.ok(dcAl.dcResistanceOhm > dcCu.dcResistanceOhm * 1.5);
    assert.ok(dcAl.temperatureRiseC > dcCu.temperatureRiseC * 1.4);
  });
});
