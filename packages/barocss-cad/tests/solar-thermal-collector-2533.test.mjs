import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SOLAR_COLLECTOR_PRESETS,
  computeCollectorStagnationTempC,
  analyzeSolarThermalCollector,
} from '../dist/index.js';

test('ISO 9806 flat-plate vs evacuated-tube efficiency at high deltaT, IAM & stagnation temp', () => {
  // Evacuated tube has much lower heat loss a1 than flat-plate -> higher stagnation temperature & cold-climate efficiency
  const stagFlat = computeCollectorStagnationTempC(SOLAR_COLLECTOR_PRESETS['glazed-flat-plate'], 1000, 30);
  const stagTube = computeCollectorStagnationTempC(SOLAR_COLLECTOR_PRESETS['evacuated-tube'], 1000, 30);
  assert.ok(stagFlat > 150 && stagFlat < 220);
  assert.ok(stagTube > 250 && stagTube < 350);
  assert.ok(stagTube > stagFlat + 70);

  // Cold winter day (Ta = 0 C, Tin = 60 C, G = 800 W/m^2): evacuated tube outperforms flat plate
  const flat = analyzeSolarThermalCollector({
    collector: 'glazed-flat-plate',
    apertureAreaM2: 20,
    irradianceWPerM2: 800,
    ambientTempC: 0,
    fluidInletTempC: 60,
    dailyThermalLoadKWh: 60,
  });
  const tube = analyzeSolarThermalCollector({
    collector: 'evacuated-tube',
    apertureAreaM2: 20,
    irradianceWPerM2: 800,
    ambientTempC: 0,
    fluidInletTempC: 60,
    dailyThermalLoadKWh: 60,
  });

  assert.ok(tube.instantaneousEfficiency > flat.instantaneousEfficiency + 0.12);
  assert.ok(tube.fluidOutletTempC > flat.fluidOutletTempC);
  assert.ok(tube.usefulThermalPowerW > 8000 && tube.usefulThermalPowerW < 11000);
  assert.ok(tube.recommendedStorageVolumeLiters > 1000 && tube.recommendedStorageVolumeLiters < 1600);
  assert.ok(tube.dailySolarFraction !== null && tube.dailySolarFraction > 0.7);
});
