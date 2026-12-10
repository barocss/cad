import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeParabolicAntennaGainDbi,
  analyzeSatelliteLinkBudget,
} from '../dist/index.js';

test('Parabolic dish gain scales by +6.02 dB when doubling diameter or carrier frequency', () => {
  const g1 = computeParabolicAntennaGainDbi(1.0, 12.0, 0.6);
  const g2 = computeParabolicAntennaGainDbi(2.0, 12.0, 0.6);
  const g3 = computeParabolicAntennaGainDbi(1.0, 24.0, 0.6);
  assert.ok(Math.abs(g2.gainDbi - g1.gainDbi - 20 * Math.log10(2)) < 1e-9);
  assert.ok(Math.abs(g3.gainDbi - g1.gainDbi - 20 * Math.log10(2)) < 1e-9);
  assert.ok(Math.abs(g1.halfPowerBeamwidthDeg / g2.halfPowerBeamwidthDeg - 2.0) < 1e-9);
});

test('GEO Ku-band 12 GHz downlink closes with positive margin and obeys Friis FSPL & Shannon capacity bound', () => {
  const res = analyzeSatelliteLinkBudget({
    carrierFrequencyGhz: 12.0,
    slantRangeKm: 38000,
    transmitPowerWatts: 100,
    txAntennaDiameterM: 1.5,
    txAntennaEfficiency: 0.6,
    txLineLossDb: 1.2,
    rxAntennaDiameterM: 2.4,
    rxAntennaEfficiency: 0.65,
    rxSystemNoiseTempK: 160,
    atmosphericLossDb: 2.0,
    pointingAndMiscLossDb: 0.8,
    dataRateMbps: 20,
    requiredEbNoDb: 5.0,
    channelBandwidthMhz: 15,
  });

  // 12 GHz at 38,000 km -> FSPL = 20*log10(4*pi*3.8e7 / 0.02498) = 205.63 dB
  assert.ok(res.freeSpacePathLossDb > 205.2 && res.freeSpacePathLossDb < 206.0);
  // EIRP = 20 dBW + ~43.3 dBi - 1.2 dB ~ 62.1 dBW
  assert.ok(res.eirpDbw > 60 && res.eirpDbw < 64);
  assert.equal(res.linkClosed, true);
  assert.ok(res.linkMarginDb > 3);
  assert.ok(res.shannonCapacityMbps > 20);
  // Doubling data rate reduces Eb/N0 by exactly 3.0103 dB
  const doubleRate = analyzeSatelliteLinkBudget({
    carrierFrequencyGhz: 12.0,
    slantRangeKm: 38000,
    transmitPowerWatts: 100,
    txAntennaDiameterM: 1.5,
    txAntennaEfficiency: 0.6,
    txLineLossDb: 1.2,
    rxAntennaDiameterM: 2.4,
    rxAntennaEfficiency: 0.65,
    rxSystemNoiseTempK: 160,
    atmosphericLossDb: 2.0,
    pointingAndMiscLossDb: 0.8,
    dataRateMbps: 40,
    requiredEbNoDb: 5.0,
    channelBandwidthMhz: 15,
  });
  assert.ok(Math.abs(res.achievedEbNoDb - doubleRate.achievedEbNoDb - 10 * Math.log10(2)) < 1e-9);
});
