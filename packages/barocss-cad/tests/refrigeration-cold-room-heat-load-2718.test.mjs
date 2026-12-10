import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeColdRoomHeatLoad } from '../dist/index.js';

test('-20 C frozen storage warehouse verifies transmission, latent product freezing, Gosney-Olama infiltration & compressor RT', () => {
  const freezer = analyzeColdRoomHeatLoad({
    roomLengthM: 12,
    roomWidthM: 8,
    roomHeightM: 4,
    roomTempC: -20,
    ambientTempC: 32,
    groundTempC: 15,
    insulationThicknessMm: 150,
    dailyProductTurnoverKg: 4000,
    productEnteringTempC: 5,
    productFreezingPointC: -1.5,
    doorAreaM2: 4.0,
    doorHeightM: 2.5,
    doorOpenHoursPerDay: 1.5,
    stripCurtainEffectiveness: 0.6,
    internalFanLightingKw: 2.0,
    compressorRunHoursPerDay: 18,
    safetyFactor: 1.1,
  });

  // U ~ 1 / (1/23 + 0.15/0.023 + 1/8) = 0.1495 W/(m2*K)
  assert.ok(freezer.panelUValueWPerM2K > 0.14 && freezer.panelUValueWPerM2K < 0.16);
  // Latent + sensible freezing of 4000 kg/day from +5 to -20 C: 4000*(3.5*6.5 + 250 + 1.8*18.5)/86400 = 14.17 kW
  assert.ok(freezer.productPullDownLoadKw > 13.5 && freezer.productPullDownLoadKw < 15.0);
  assert.equal(freezer.productRespirationLoadKw, 0);
  assert.ok(freezer.peakOpenDoorInfiltrationKw > 40);
  assert.ok(freezer.doorwayInfiltrationLoadKw > 1.0 && freezer.doorwayInfiltrationLoadKw < 6.0);
  assert.ok(freezer.requiredCompressorCapacityKw > freezer.total24HrAverageLoadKw);
  assert.ok(
    Math.abs(freezer.requiredCompressorCapacityRt - freezer.requiredCompressorCapacityKw / 3.51685) < 1e-6
  );
});

test('Chilled produce cold-room includes fresh respiration heat and avoids latent freezing load', () => {
  const produceChiller = analyzeColdRoomHeatLoad({
    roomLengthM: 10,
    roomWidthM: 8,
    roomHeightM: 3.5,
    roomTempC: 2,
    insulationThicknessMm: 100,
    dailyProductTurnoverKg: 3000,
    productEnteringTempC: 18,
    productRespirationWPerTonne: 25,
    totalStoredProductTonnes: 40,
  });
  assert.equal(produceChiller.productRespirationLoadKw, 1.0);
  assert.ok(produceChiller.productPullDownLoadKw > 1.5 && produceChiller.productPullDownLoadKw < 2.5);
});
