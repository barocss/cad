import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeIec60287ThermalResistances,
  analyzeUndergroundCableAmpacity,
} from '../dist/index.js';

test('IEC 60287 Kennelly thermal resistance includes mutual heating for 3-phase trefoil vs single cable', () => {
  const single = computeIec60287ThermalResistances({
    conductorDiameterMm: 30,
    insulationOuterDiameterMm: 66,
    cableOuterDiameterMm: 82,
    burialDepthM: 1.2,
    formation: 'single',
  });
  const trefoil = computeIec60287ThermalResistances({
    conductorDiameterMm: 30,
    insulationOuterDiameterMm: 66,
    cableOuterDiameterMm: 82,
    burialDepthM: 1.2,
    formation: 'trefoil',
  });

  assert.equal(single.t4MutualSoilKmPerW, 0);
  assert.ok(trefoil.t4MutualSoilKmPerW > single.t4SelfSoilKmPerW * 1.4);
  assert.ok(trefoil.t4TotalSoilKmPerW > single.t4TotalSoilKmPerW * 2.2);
});

test('132 kV 630 mm^2 buried XLPE copper cable produces realistic IEC 60287 ampacity & soil derating', () => {
  // Standard 132 kV 630 mm^2 Cu XLPE touching trefoil buried 1.2 m in 1.0 K*m/W soil at 20 C
  const normalSoil = analyzeUndergroundCableAmpacity({
    conductorAreaMm2: 630,
    conductorMaterial: 'copper',
    conductorDiameterMm: 30.0,
    insulationOuterDiameterMm: 66.0,
    cableOuterDiameterMm: 82.0,
    systemVoltageKV: 132,
    frequencyHz: 50,
    formation: 'trefoil',
    burialDepthM: 1.2,
    maxConductorTempC: 90,
    ambientSoilTempC: 20,
    soilThermalResistivityKmPerW: 1.0,
    sheathLossFactor: 0.05,
  });

  // Textbook 132 kV 630 mm^2 Cu XLPE trefoil rating in 1.0 K*m/W soil is ~700 - 900 A (~160 - 205 MVA)
  assert.ok(normalSoil.continuousAmpacityA > 650 && normalSoil.continuousAmpacityA < 950);
  assert.ok(normalSoil.threePhaseCapacityMva > 150 && normalSoil.threePhaseCapacityMva < 220);
  assert.ok(normalSoil.acResistanceOhmPerKm > normalSoil.dcResistanceOhmPerKm);
  assert.ok(normalSoil.dielectricLossWPerM > 0.5 && normalSoil.dielectricLossWPerM < 4.0);

  // Dry high-resistivity soil (2.0 K*m/W) significantly derates steady-state ampacity
  const drySoil = analyzeUndergroundCableAmpacity({
    conductorAreaMm2: 630,
    conductorMaterial: 'copper',
    conductorDiameterMm: 30.0,
    insulationOuterDiameterMm: 66.0,
    cableOuterDiameterMm: 82.0,
    systemVoltageKV: 132,
    frequencyHz: 50,
    formation: 'trefoil',
    burialDepthM: 1.2,
    soilThermalResistivityKmPerW: 2.0,
  });
  assert.ok(drySoil.continuousAmpacityA < normalSoil.continuousAmpacityA * 0.8);
});
