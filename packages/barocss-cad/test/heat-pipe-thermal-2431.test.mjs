import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getHeatPipeFluidProperties,
  evaluateHeatPipeThermal,
} from '../dist/index.js';

describe('Wave 29 Item 1 (#2431) — Heat Pipe Transport Limits & Thermal Network', () => {
  it('interpolates water fluid properties and shows water has higher liquid merit than methanol', () => {
    const water70 = getHeatPipeFluidProperties('water', 70);
    assert.ok(water70.vaporPressurePa > 25000 && water70.vaporPressurePa < 35000);
    assert.ok(water70.latentHeatJPerKg > 2.3e6 && water70.latentHeatJPerKg < 2.37e6);
    assert.ok(water70.liquidMeritNumberWPerM2 > 3e11);

    const meth70 = getHeatPipeFluidProperties('methanol', 70);
    assert.ok(water70.liquidMeritNumberWPerM2 > meth70.liquidMeritNumberWPerM2 * 4);
  });

  it('evaluates copper-water sintered heat pipe limits and adverse vs gravity-assisted tilt', () => {
    const base = {
      fluid: 'water',
      operatingTempC: 70,
      appliedHeatLoadW: 45,
      outerDiameterMM: 10,
      wallThicknessMM: 0.5,
      wallConductivityWPerMK: 390,
      evaporatorLengthMM: 50,
      adiabaticLengthMM: 150,
      condenserLengthMM: 50,
      wickThicknessMM: 0.75,
      wickType: 'sintered-powder',
      wickPorosity: 0.5,
      wickParticleOrWireDiameterMM: 0.15,
      wickSolidConductivityWPerMK: 390,
    };

    const horiz = evaluateHeatPipeThermal({ ...base, tiltAngleDeg: 0 });
    const adverse = evaluateHeatPipeThermal({ ...base, tiltAngleDeg: 60 });
    const assist = evaluateHeatPipeThermal({ ...base, tiltAngleDeg: -60 });

    assert.ok(Math.abs(horiz.effectiveLengthMM - 200) < 1e-9);
    assert.equal(horiz.governingLimit, 'capillary');
    assert.ok(horiz.capillaryLimitW > 50, `capillaryLimitW=${horiz.capillaryLimitW}`);
    assert.equal(horiz.withinTransportLimits, true);
    assert.ok(horiz.effectiveAxialConductivityWPerMK > 5000);

    // Adverse gravity reduces capillary limit; gravity-assist increases it
    assert.ok(adverse.capillaryLimitW < horiz.capillaryLimitW);
    assert.ok(assist.capillaryLimitW > horiz.capillaryLimitW);
    assert.ok(adverse.gravityPressureDropPa > 0);
    assert.ok(assist.gravityPressureDropPa < 0);
  });

  it('rejects out-of-range temperature and invalid pipe wall/wick thickness', () => {
    assert.throws(() => getHeatPipeFluidProperties('water', 250), /out of tabulated range/i);
    assert.throws(
      () =>
        evaluateHeatPipeThermal({
          fluid: 'ammonia',
          operatingTempC: 20,
          appliedHeatLoadW: 10,
          outerDiameterMM: 6,
          wallThicknessMM: 2,
          wallConductivityWPerMK: 167,
          evaporatorLengthMM: 40,
          adiabaticLengthMM: 100,
          condenserLengthMM: 40,
          wickThicknessMM: 1.5,
          wickType: 'wrapped-screen',
          wickPorosity: 0.6,
          wickParticleOrWireDiameterMM: 0.1,
          wickSolidConductivityWPerMK: 16,
        }),
      /vapor core radius/i,
    );
  });
});
