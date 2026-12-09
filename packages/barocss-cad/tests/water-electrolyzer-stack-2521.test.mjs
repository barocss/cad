import test from 'node:test';
import assert from 'node:assert/strict';
import {
  waterVaporPressureBar,
  analyzeWaterElectrolyzerStack,
} from '../dist/index.js';

test('PEM 1 MW class water electrolyzer stack voltage, Faraday H2 yield, SEC (kWh/kg) and cooling duty', () => {
  // Water vapor pressure at 100 C ≈ 1.013 bar
  assert.ok(Math.abs(waterVaporPressureBar(100) - 1.01325) < 0.02);

  // 250-cell PEM electrolyzer, 1200 cm^2 active area, 1.8 A/cm^2 (2160 A), 65 C, 30 bar H2 / 1 bar O2
  const pem = analyzeWaterElectrolyzerStack({
    technology: 'pem',
    cellCount: 250,
    activeAreaCm2: 1200,
    currentDensityACm2: 1.8,
    temperatureC: 65,
    hydrogenPressureBar: 30,
    oxygenPressureBar: 1.5,
  });

  // Typical industrial PEM cell voltage at 1.8 A/cm^2 is ~1.80 - 2.15 V
  assert.ok(pem.cellVoltageV > 1.75 && pem.cellVoltageV < 2.20);
  assert.equal(pem.stackCurrentA, 2160);
  assert.ok(pem.stackDcPowerKW > 950 && pem.stackDcPowerKW < 1200);

  // Mass conservation: 1 kg H2 requires ~8.937 kg H2O and produces ~7.937 kg O2
  assert.ok(Math.abs(pem.waterConsumptionKgPerHr / pem.hydrogenProductionKgPerHr - 18.01528 / 2.01588) < 1e-4);
  assert.ok(Math.abs(pem.oxygenProductionKgPerHr / pem.hydrogenProductionKgPerHr - 15.9994 / 2.01588) < 1e-4);

  // Typical industrial PEM system SEC is ~48 - 62 kWh/kg H2
  assert.ok(pem.systemSpecificEnergyKWhPerKgH2 > 48 && pem.systemSpecificEnergyKWhPerKgH2 < 65);
  assert.ok(pem.systemEfficiencyHhv > 0.60 && pem.systemEfficiencyHhv < 0.80);
  assert.ok(pem.systemEfficiencyLhv < pem.systemEfficiencyHhv);
  // Exothermic operation above thermoneutral voltage (~1.47 V) requires active cooling
  assert.ok(pem.coolingHeatDutyKW > 150);
});

test('Alkaline water electrolyzer operates at lower current density with higher ASR', () => {
  const alk = analyzeWaterElectrolyzerStack({
    technology: 'alkaline',
    cellCount: 180,
    activeAreaCm2: 5000,
    currentDensityACm2: 0.4,
    temperatureC: 75,
    hydrogenPressureBar: 10,
    oxygenPressureBar: 10,
  });

  assert.equal(alk.stackCurrentA, 2000);
  assert.ok(alk.cellVoltageV > 1.75 && alk.cellVoltageV < 2.10);
  assert.ok(alk.hydrogenProductionNm3PerHr > 130 && alk.hydrogenProductionNm3PerHr < 170);
});
