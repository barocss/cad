import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeHammerschmidtDepressionC,
  analyzeGasHydrateHammerschmidt,
} from '../dist/index.js';

describe('Wave 81-3: Oil & Gas Natural Gas Hydrate Formation & Hammerschmidt Inhibitor (#2747)', () => {
  it('reproduces GPSA Ch. 20 Hammerschmidt depressions and sizes subsea MEG vs Methanol injection', () => {
    // GPSA check: 30 wt% MeOH -> ~17.3 C; 50 wt% MEG -> ~35.8 C
    assert.ok(Math.abs(computeHammerschmidtDepressionC(30, 'methanol') - 17.34) < 0.2);
    assert.ok(Math.abs(computeHammerschmidtDepressionC(50, 'MEG') - 35.8) < 0.2);

    const meoh = analyzeGasHydrateHammerschmidt({
      operatingPressureBar: 80,
      operatingTempC: 4,
      gasSpecificGravity: 0.65,
      safetyMarginC: 2.0,
      inhibitorType: 'methanol',
      waterCondensationRateKgPerHr: 120,
      gasFlowRateMmscmd: 2.5,
    });
    const meg = analyzeGasHydrateHammerschmidt({
      operatingPressureBar: 80,
      operatingTempC: 4,
      gasSpecificGravity: 0.65,
      safetyMarginC: 2.0,
      inhibitorType: 'MEG',
      waterCondensationRateKgPerHr: 120,
      gasFlowRateMmscmd: 2.5,
    });

    assert.equal(meoh.isInHydrateRegion, true);
    assert.ok(meoh.hydrateFormationTempC > 18 && meoh.hydrateFormationTempC < 23);
    assert.ok(meoh.requiredInhibitorWtPercent > 25 && meoh.requiredInhibitorWtPercent < 45);
    assert.ok(meoh.vaporPhaseLossKgPerHr > 20);
    assert.equal(meg.vaporPhaseLossKgPerHr, 0);
    assert.equal(meoh.isWithinPracticalConcentrationLimit, true);
    assert.equal(meg.isWithinPracticalConcentrationLimit, true);

    // Round-trip verification: plugging required wt% back into Hammerschmidt reproduces Delta_T
    const dtCheck = computeHammerschmidtDepressionC(meg.requiredInhibitorWtPercent, 'MEG');
    assert.ok(Math.abs(dtCheck - meg.requiredDepressionC) < 1e-9);
  });

  it('requires zero injection when operating temperature is safely above hydrate locus', () => {
    const warmLine = analyzeGasHydrateHammerschmidt({
      operatingPressureBar: 30,
      operatingTempC: 40,
      gasSpecificGravity: 0.6,
      safetyMarginC: 2.0,
      inhibitorType: 'MEG',
      waterCondensationRateKgPerHr: 100,
    });

    assert.equal(warmLine.isInHydrateRegion, false);
    assert.equal(warmLine.requiredDepressionC, 0);
    assert.equal(warmLine.totalInjectionRateLPerHr, 0);

    assert.throws(() =>
      analyzeGasHydrateHammerschmidt({
        operatingPressureBar: 0.5,
        operatingTempC: 5,
        inhibitorType: 'methanol',
        waterCondensationRateKgPerHr: 50,
      })
    );
  });
});
