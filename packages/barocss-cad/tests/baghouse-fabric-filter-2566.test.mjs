import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBaghouseFabricFilter } from '../dist/index.js';

test('pulse-jet baghouse compartment sizing, N-1 net A/C ratio, dust-cake cycle & fan power', () => {
  // 25 m^3/s (1500 m^3/min) flue gas, net A/C = 1.25 m/min => req net area = 1200 m^2
  // 4 compartments (1 offline) => 3 active compartments => 400 m^2/comp
  // 150 mm dia x 4.5 m long bags => single bag area = pi * 0.15 * 4.5 = 2.1206 m^2 => 189 bags/comp => 756 total bags
  const res = analyzeBaghouseFabricFilter({
    gasFlowRateM3PerS: 25,
    designAirToClothMPerMin: 1.25,
    bagDiameterMm: 150,
    bagLengthM: 4.5,
    numCompartments: 4,
    offlineCompartments: 1,
    inletDustLoadingGPerM3: 12.0,
    fabricResistanceK1PaPerMMin: 240,
    cakeResistanceK2: 2.0,
    maxPressureDropPa: 1500,
    housingStaticLossPa: 250,
    fanEfficiency: 0.72,
    collectionEfficiency: 0.9995,
  });

  assert.equal(res.requiredNetClothAreaM2, 1200);
  assert.equal(res.bagsPerCompartment, 189);
  assert.equal(res.totalBags, 756);
  assert.ok(res.netAirToClothMPerMin <= 1.25);
  assert.ok(res.grossAirToClothMPerMin < res.netAirToClothMPerMin);
  // Clean fabric dP ~ 240 * 1.25 = 300 Pa; cake allowance = 1200 Pa
  // Cake rate = 2.0 * 12 * 1.25^2 = 37.5 Pa/min => cleaning cycle ~ 32 min
  assert.ok(res.cleaningCycleIntervalMin > 28 && res.cleaningCycleIntervalMin < 38);
  assert.equal(res.passesPressureDropLimit, true);
  // Outlet emissions = 12000 * 0.0005 = 6.0 mg/m^3
  assert.ok(Math.abs(res.outletDustConcentrationMgPerM3 - 6.0) < 1e-6);
  // ID fan power ~ 25 * 1150 / (1000 * 0.72) ≈ 40 kW
  assert.ok(res.fanPowerKw > 30 && res.fanPowerKw < 55);
  // Dust collected = 25 * 3600 * 12 / 1000 * 0.9995 ≈ 1079.5 kg/h
  assert.ok(res.dustCollectedKgPerHr > 1070 && res.dustCollectedKgPerHr < 1085);
});

test('higher dust loading shortens pulse-jet cleaning interval proportionally', () => {
  const base = {
    gasFlowRateM3PerS: 10,
    designAirToClothMPerMin: 1.2,
    numCompartments: 4,
    offlineCompartments: 1,
  };
  const light = analyzeBaghouseFabricFilter({ ...base, inletDustLoadingGPerM3: 5 });
  const heavy = analyzeBaghouseFabricFilter({ ...base, inletDustLoadingGPerM3: 20 });
  assert.ok(Math.abs(light.cleaningCycleIntervalMin / heavy.cleaningCycleIntervalMin - 4.0) < 1e-9);
});
