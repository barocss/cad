import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRadarRangeEquation } from '../dist/index.js';

test('S-band surveillance pulsed radar range equation, SNR, pulse integration & unambiguous limits', () => {
  // 50 kW peak S-band (3 GHz, lambda = 0.1 m) radar, G = 34 dBi, RCS = 2 m^2 at R = 80 km
  const single = analyzeRadarRangeEquation({
    peakTransmitPowerW: 50000,
    carrierFrequencyGhz: 3.0,
    antennaGainDbi: 34,
    targetRcsM2: 2.0,
    targetRangeKm: 80,
    receiverBandwidthMhz: 1.0,
    noiseFigureDb: 4.0,
    systemLossDb: 6.0,
    atmosphericLossDbPerKm: 0.01,
    integratedPulses: 1,
    minDetectableSnrDb: 13.0,
    prfHz: 1000,
  });

  // lambda = 299792458 / 3e9 ≈ 0.09993 m
  assert.ok(Math.abs(single.wavelengthM - 0.09993) < 0.001);
  // Range resolution = c / (2 * 1 MHz) = 149.9 m
  assert.ok(Math.abs(single.rangeResolutionM - 149.896) < 0.1);
  // Unambiguous range = c / (2 * 1000 Hz) = 149.9 km
  assert.ok(Math.abs(single.unambiguousRangeKm - 149.896) < 0.1);
  // Unambiguous velocity = lambda * PRF / 4 ≈ 24.98 m/s
  assert.ok(Math.abs(single.unambiguousVelocityMPerS - 24.98) < 0.1);
  // Thermal noise floor = -174 dBm/Hz + 60 dB (1 MHz) + 4 dB NF = -110 dBm
  assert.ok(Math.abs(single.thermalNoiseFloorDbm - -110) < 0.1);

  // Coherently integrating 16 pulses adds exactly +12.04 dB SNR and doubles free-space R_max (~1.8–2.0x with atm)
  const coherent = analyzeRadarRangeEquation({
    peakTransmitPowerW: 50000,
    carrierFrequencyGhz: 3.0,
    antennaGainDbi: 34,
    targetRcsM2: 2.0,
    targetRangeKm: 80,
    receiverBandwidthMhz: 1.0,
    noiseFigureDb: 4.0,
    systemLossDb: 6.0,
    atmosphericLossDbPerKm: 0.01,
    integratedPulses: 16,
    integrationMode: 'coherent',
    minDetectableSnrDb: 13.0,
    prfHz: 1000,
  });

  assert.ok(Math.abs(coherent.integrationGainDb - 10 * Math.log10(16)) < 1e-9);
  assert.ok(Math.abs(coherent.integratedSnrDb - (single.singlePulseSnrDb + coherent.integrationGainDb)) < 1e-9);
  assert.ok(coherent.maxDetectionRangeKm > single.maxDetectionRangeKm * 1.7);
  assert.equal(coherent.isTargetDetected, true);
});

test('doubling target range drops received radar power by 12 dB (R^-4 free-space law)', () => {
  const base = {
    peakTransmitPowerW: 10000,
    carrierFrequencyGhz: 9.5,
    antennaGainDbi: 30,
    targetRcsM2: 1.0,
    atmosphericLossDbPerKm: 0,
  };
  const r20 = analyzeRadarRangeEquation({ ...base, targetRangeKm: 20 });
  const r40 = analyzeRadarRangeEquation({ ...base, targetRangeKm: 40 });
  // 10 * log10(2^4) = 12.0412 dB
  assert.ok(Math.abs(r20.receivedPowerDbm - r40.receivedPowerDbm - 12.0412) < 1e-3);
});
