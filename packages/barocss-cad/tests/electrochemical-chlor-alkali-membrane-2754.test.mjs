import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeChlorAlkaliMembrane } from '../dist/index.js';

describe('Wave 82-2: Industrial Chlor-Alkali Membrane Electrolyzer Cell (#2754)', () => {
  it('reproduces industrial 3.0 V zero-gap cell voltage, ~2100 kWh/t NaOH SEC, and Faraday stoichiometry', () => {
    const res = analyzeChlorAlkaliMembrane({
      currentDensityKaPerM2: 4.0,
      cellActiveAreaM2: 2.7,
      numberOfCells: 120,
      operatingTempC: 88,
      membraneAsrOhmCm2: 1.4,
      currentEfficiency: 0.96,
    });

    assert.ok(Math.abs(res.cellCurrentKa - 10.8) < 1e-9);
    assert.ok(res.totalCellVoltageV > 2.85 && res.totalCellVoltageV < 3.15);
    assert.ok(res.dcSpecificEnergyKwhPerTonneNaoh > 1950 && res.dcSpecificEnergyKwhPerTonneNaoh < 2250);
    assert.ok(res.acSpecificEnergyKwhPerTonneNaoh > res.dcSpecificEnergyKwhPerTonneNaoh);

    // Exact stoichiometric mass ratios: Cl2 / NaOH = 70.906 / (2 * 39.997) = 0.88639
    const cl2ToNaoh = res.cl2ProductionTonnesPerDay / res.naohProductionTonnesPerDay;
    assert.ok(Math.abs(cl2ToNaoh - 70.906 / (2 * 39.997)) < 1e-4);
    assert.ok(res.naohProductionTonnesPerDay > 40 && res.naohProductionTonnesPerDay < 55);
    assert.ok(res.h2ProductionKgPerDay > 1000);
  });

  it('increases cell voltage and SEC at higher current density while scaling production linearly', () => {
    const lowJ = analyzeChlorAlkaliMembrane({ currentDensityKaPerM2: 3.0 });
    const highJ = analyzeChlorAlkaliMembrane({ currentDensityKaPerM2: 6.0 });

    assert.ok(highJ.totalCellVoltageV > lowJ.totalCellVoltageV + 0.35);
    assert.ok(highJ.dcSpecificEnergyKwhPerTonneNaoh > lowJ.dcSpecificEnergyKwhPerTonneNaoh + 200);
    assert.ok(Math.abs(highJ.naohProductionTonnesPerDay - 2 * lowJ.naohProductionTonnesPerDay) < 1e-6);

    assert.throws(() =>
      analyzeChlorAlkaliMembrane({ currentDensityKaPerM2: 4, numberOfCells: 10.5 })
    );
  });
});
