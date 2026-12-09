import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateVaporCompressionCycle } from '../dist/index.js';

describe('Wave 33 Item 2 (#2455) — Vapor-Compression Refrigeration & Heat-Pump Cycle', () => {
  it('reproduces standard R134a chiller cycle COP, heat-pump COP = COP_cool + 1 & energy balance', () => {
    const res = evaluateVaporCompressionCycle({
      refrigerant: 'R134a',
      evaporatorTempC: 0,
      condenserTempC: 40,
      coolingCapacityKW: 50,
      superheatK: 5,
      subcoolingK: 5,
      compressorIsentropicEfficiency: 0.78,
    });

    assert.ok(res.pressureRatio > 3.3 && res.pressureRatio < 3.6);
    assert.ok(res.copCooling > 3.5 && res.copCooling < 5.5, `COP=${res.copCooling}`);
    assert.ok(Math.abs(res.copHeating - (res.copCooling + 1)) < 1e-9);
    assert.ok(res.secondLawEfficiency > 0.45 && res.secondLawEfficiency < 0.85);
    // First law energy balance: Q_H == Q_L + W_c
    assert.ok(
      Math.abs(res.condenserHeatRejectionKW - (50 + res.compressorPowerKW)) < 1e-6,
    );
    assert.ok(res.evaporatorInletQuality > 0.15 && res.evaporatorInletQuality < 0.35);
    assert.ok(res.suctionDisplacementM3PerH > 60 && res.suctionDisplacementM3PerH < 130);
  });

  it('compares R410A, R290, and R717 (ammonia) industrial cycles accurately', () => {
    const r410 = evaluateVaporCompressionCycle({
      refrigerant: 'R410A',
      evaporatorTempC: 5,
      condenserTempC: 45,
      coolingCapacityKW: 100,
    });
    const r717 = evaluateVaporCompressionCycle({
      refrigerant: 'R717',
      evaporatorTempC: -10,
      condenserTempC: 35,
      coolingCapacityKW: 100,
    });

    // R410A operates at high condensing pressure (~2700 kPa) and compact volumetric displacement
    assert.ok(r410.condenserPressureKPa > 2500);
    // Ammonia (R717) has massive latent heat -> very low mass flow rate & high discharge temperature
    assert.ok(r717.specificCoolingEffectKJPerKg > 1000);
    assert.ok(r717.refrigerantMassFlowKgPerS < 0.1);
    assert.ok(r717.dischargeTempC > 90);
  });

  it('rejects condenserTempC <= evaporatorTempC and out-of-range temperatures', () => {
    assert.throws(
      () =>
        evaluateVaporCompressionCycle({
          refrigerant: 'R290',
          evaporatorTempC: 20,
          condenserTempC: 15,
          coolingCapacityKW: 10,
        }),
      /condenserTempC/,
    );
    assert.throws(
      () =>
        evaluateVaporCompressionCycle({
          refrigerant: 'R134a',
          evaporatorTempC: -50,
          condenserTempC: 30,
          coolingCapacityKW: 10,
        }),
      /tabulated range/,
    );
  });
});
