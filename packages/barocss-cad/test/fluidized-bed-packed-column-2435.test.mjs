import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePackedFluidizedBed } from '../dist/index.js';

describe('Wave 30 Item 1 (#2435) — Packed-Bed & Fluidized-Bed Column Hydraulics', () => {
  const sandAirBase = {
    particleDiameterMM: 0.5, // 500 um Geldart B sand
    sphericity: 0.86,
    particleDensityKgM3: 2650,
    fluidDensityKgM3: 1.2,
    fluidViscosityPaS: 1.8e-5,
    bedVoidage: 0.42,
    bedHeightM: 1.0,
    columnDiameterM: 0.5,
  };

  it('predicts Ergun packed-bed drop, Wen-Yu U_mf, and Haider-Levenspiel U_t for 500 um sand in air', () => {
    const packed = evaluatePackedFluidizedBed({
      ...sandAirBase,
      superficialVelocityMPerS: 0.1,
    });
    assert.equal(packed.regime, 'packed-bed');
    // For 500 um silica sand in ambient air: U_mf ~ 0.18-0.24 m/s, U_t ~ 3.2-4.5 m/s
    assert.ok(
      packed.minimumFluidizationVelocityMPerS > 0.15 &&
        packed.minimumFluidizationVelocityMPerS < 0.28,
      `U_mf=${packed.minimumFluidizationVelocityMPerS}`,
    );
    assert.ok(
      packed.terminalVelocityMPerS > 2.5 && packed.terminalVelocityMPerS < 5.0,
      `U_t=${packed.terminalVelocityMPerS}`,
    );
    assert.equal(packed.operatingPressureDropPa, packed.ergunPackedPressureDropPa);
    assert.ok(packed.operatingWindowRatio > 10);
  });

  it('transitions from packed-bed to fluidized-bed to pneumatic-transport cleanly', () => {
    const fluidized = evaluatePackedFluidizedBed({
      ...sandAirBase,
      superficialVelocityMPerS: 0.6,
    });
    assert.equal(fluidized.regime, 'fluidized-bed');
    assert.equal(fluidized.operatingPressureDropPa, fluidized.fluidizedBedWeightPressureDropPa);
    // Expected bed weight pressure drop: (1 - 0.42) * (2650 - 1.2) * 9.80665 * 1.0 = 15066 Pa
    assert.ok(Math.abs(fluidized.fluidizedBedWeightPressureDropPa - 15066) < 20);
    assert.ok(fluidized.hydraulicPowerW > 1500 && fluidized.hydraulicPowerW < 2200);

    const carryover = evaluatePackedFluidizedBed({
      ...sandAirBase,
      superficialVelocityMPerS: 6.0,
    });
    assert.equal(carryover.regime, 'pneumatic-transport');
  });

  it('rejects non-buoyant particle density <= fluid density and invalid voidage', () => {
    assert.throws(
      () =>
        evaluatePackedFluidizedBed({
          ...sandAirBase,
          particleDensityKgM3: 1.0,
          superficialVelocityMPerS: 0.1,
        }),
      /particleDensityKgM3/,
    );
    assert.throws(
      () =>
        evaluatePackedFluidizedBed({
          ...sandAirBase,
          bedVoidage: 1.0,
          superficialVelocityMPerS: 0.1,
        }),
      /bedVoidage/,
    );
  });
});
