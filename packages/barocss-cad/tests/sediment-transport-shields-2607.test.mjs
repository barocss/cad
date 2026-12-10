import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeCriticalShieldsParameter,
  analyzeSedimentTransportShields,
} from '../dist/index.js';

test('Soulsby-Whitehouse analytical Shields curve matches sand minimum (~0.032) and gravel limit (0.055)', () => {
  const tauMediumSand = computeCriticalShieldsParameter(10); // D* ~ 10 (0.4 mm sand)
  const tauCoarseGravel = computeCriticalShieldsParameter(500); // D* >> 100 (20 mm gravel)

  assert.ok(tauMediumSand > 0.03 && tauMediumSand < 0.038);
  assert.ok(Math.abs(tauCoarseGravel - 0.055) < 0.001);
});

test('Open-channel fluvial solver distinguishes immobile cobbles vs active gravel bed-load vs suspended sand', () => {
  // Mountain river flood: h = 2.0 m, S0 = 0.002 -> tau_0 = 1000 * 9.80665 * 2 * 0.002 = 39.23 Pa
  const cobbleBed = analyzeSedimentTransportShields({
    flowDepthM: 2.0,
    bedSlope: 0.002,
    medianGrainDiameterMm: 80, // 80 mm cobbles (stable riprap ~ 44 mm -> immobile!)
    channelWidthM: 25,
  });
  assert.equal(cobbleBed.transportRegime, 'immobile');
  assert.equal(cobbleBed.mpmDimensionlessBedLoad, 0);
  assert.equal(cobbleBed.totalBedLoadTonnesPerDay, 0);
  assert.ok(cobbleBed.stableRiprapDiameterMm > 40 && cobbleBed.stableRiprapDiameterMm < 50);

  // Active 12 mm gravel bed-load transport
  const gravelBed = analyzeSedimentTransportShields({
    flowDepthM: 2.0,
    bedSlope: 0.002,
    medianGrainDiameterMm: 12,
    channelWidthM: 25,
  });
  assert.equal(gravelBed.transportRegime, 'bed-load');
  assert.ok(gravelBed.mobilityRatio > 2.5);
  assert.ok(gravelBed.rouseNumber > 2.5);
  assert.ok(gravelBed.totalBedLoadTonnesPerDay > 500);

  // Fine 0.25 mm sand under same flood shear is strongly suspended (low Rouse number)
  const fineSand = analyzeSedimentTransportShields({
    flowDepthM: 2.0,
    bedSlope: 0.002,
    medianGrainDiameterMm: 0.25,
    channelWidthM: 25,
  });
  assert.equal(fineSand.transportRegime, 'suspended-load');
  assert.ok(fineSand.rouseNumber < 1.0);
});
