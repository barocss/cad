import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePowerTransformer } from '../dist/index.js';

describe('Wave 37 Item 1 (#2481) — Power Transformer Core Area-Product & Winding Loss', () => {
  it('designs a 1 kVA 60 Hz 240 V -> 24 V M6 silicon-steel isolation transformer', () => {
    const res = evaluatePowerTransformer({
      ratedPowerVA: 1000,
      frequencyHz: 60,
      primaryVoltageV: 240,
      secondaryVoltageV: 24,
      coreMaterial: 'silicon-steel-m6',
      targetFluxDensityT: 1.4,
      coreAreaCm2: 18,
      windowAreaCm2: 24,
      coreMassKg: 4.5,
      meanTurnLengthCm: 28,
      currentDensityAMm2: 3.0,
    });

    // Faraday: N1 = 240 / (4.44288 * 60 * 1.4 * 18e-4) = 357 turns, N2 = 36 turns
    assert.ok(Math.abs(res.primaryTurns - 357) <= 2, `N1=${res.primaryTurns}`);
    assert.ok(Math.abs(res.secondaryTurns - 36) <= 1, `N2=${res.secondaryTurns}`);
    assert.equal(res.magneticallySafe, true);
    assert.equal(res.windowFits, true);
    assert.ok(res.efficiencyPct > 93 && res.efficiencyPct < 99.5, `eta=${res.efficiencyPct}`);
    assert.ok(res.coreLossW > 2 && res.coreLossW < 15, `Pc=${res.coreLossW}`);
    assert.ok(res.copperLossW > 40 && res.copperLossW < 65, `Pcu=${res.copperLossW}`);
  });

  it('shows amorphous core has much lower core loss than M6 steel and flags ferrite saturation', () => {
    const common = {
      ratedPowerVA: 500,
      frequencyHz: 60,
      primaryVoltageV: 120,
      secondaryVoltageV: 12,
      targetFluxDensityT: 1.2,
      coreAreaCm2: 12,
      windowAreaCm2: 18,
      coreMassKg: 2.5,
      meanTurnLengthCm: 22,
    };
    const m6 = evaluatePowerTransformer({ ...common, coreMaterial: 'silicon-steel-m6' });
    const amorph = evaluatePowerTransformer({ ...common, coreMaterial: 'amorphous-2605' });
    assert.ok(amorph.coreLossW < m6.coreLossW * 0.5);

    const satFerrite = evaluatePowerTransformer({
      ...common,
      frequencyHz: 50000,
      coreMaterial: 'ferrite-3c90',
      targetFluxDensityT: 0.42, // exceeds 0.9 * 0.38 T!
      coreAreaCm2: 2,
      windowAreaCm2: 3,
      coreMassKg: 0.1,
      meanTurnLengthCm: 8,
    });
    assert.equal(satFerrite.magneticallySafe, false);
  });

  it('rejects non-positive voltages, power, or core dimensions', () => {
    assert.throws(
      () =>
        evaluatePowerTransformer({
          ratedPowerVA: 0,
          frequencyHz: 60,
          primaryVoltageV: 120,
          secondaryVoltageV: 12,
          coreMaterial: 'silicon-steel-m6',
          targetFluxDensityT: 1.2,
          coreAreaCm2: 10,
          windowAreaCm2: 15,
          coreMassKg: 2,
          meanTurnLengthCm: 20,
        }),
      /positive/,
    );
  });
});
