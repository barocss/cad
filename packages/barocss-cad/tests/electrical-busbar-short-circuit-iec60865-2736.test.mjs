import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBusbarShortCircuitIec60865 } from '../dist/index.js';

describe('Wave 79-3: IEC 60865-1 HV Rigid Busbar Short-Circuit Force & Thermal Withstand (#2736)', () => {
  const baseCuBusbar = {
    initialSymmetricalFaultKa: 25,
    peakFactorKappa: 1.8,
    faultDurationS: 1.0,
    systemFrequencyHz: 50,
    phaseSpacingM: 0.35,
    supportSpanM: 1.2,
    material: 'copper',
    sectionType: 'rectangular',
    rectThicknessMm: 12,
    rectHeightMm: 100,
    supportType: 'multi_span_continuous',
    insulatorRatedStrengthKn: 10,
  };

  it('computes exact 3-phase peak force F_m, bending stress, insulator force, and passes IEC 60865', () => {
    const res = analyzeBusbarShortCircuitIec60865(baseCuBusbar);

    const expectedIpKa = Math.SQRT2 * 1.8 * 25;
    assert.ok(Math.abs(res.peakShortCircuitCurrentKa - expectedIpKa) < 1e-9);
    const expectedFmKn =
      (2e-7 * (Math.sqrt(3) / 2) * (1.2 / 0.35) * Math.pow(expectedIpKa * 1000, 2)) / 1000;
    assert.ok(Math.abs(res.peakElectromagneticForceKn - expectedFmKn) < 1e-6);
    assert.equal(res.sectionAreaMm2, 1200);
    assert.ok(res.conductorBendingStressMpa < res.allowableConductorStressMpa);
    assert.ok(res.insulatorCantileverForceKn < 10);
    assert.ok(res.finalShortCircuitTempC > 65 && res.finalShortCircuitTempC < 120);
    assert.equal(res.allIec60865ChecksPass, true);
  });

  it('supports aluminum tubular HV busbars and flags mechanical/insulator overload at high fault currents', () => {
    const alTube = analyzeBusbarShortCircuitIec60865({
      initialSymmetricalFaultKa: 40,
      peakFactorKappa: 1.8,
      faultDurationS: 1.0,
      phaseSpacingM: 1.5,
      supportSpanM: 6.0,
      material: 'aluminum',
      sectionType: 'tubular',
      tubeOuterDiameterMm: 120,
      tubeWallThicknessMm: 10,
      supportType: 'single_span_pinned',
      insulatorRatedStrengthKn: 16,
    });
    const severeFault = analyzeBusbarShortCircuitIec60865({
      ...baseCuBusbar,
      initialSymmetricalFaultKa: 80,
      supportSpanM: 2.2,
      insulatorRatedStrengthKn: 6,
    });

    assert.ok(alTube.sectionAreaMm2 > 3000);
    assert.equal(alTube.allIec60865ChecksPass, true);
    assert.equal(severeFault.allIec60865ChecksPass, false);
    assert.ok(severeFault.conductorStressUtilization > 1.0);
    assert.ok(severeFault.insulatorUtilization > 1.0);

    assert.throws(() =>
      analyzeBusbarShortCircuitIec60865({
        ...baseCuBusbar,
        sectionType: 'tubular',
        tubeOuterDiameterMm: 50,
        tubeWallThicknessMm: 30,
      })
    );
  });
});
