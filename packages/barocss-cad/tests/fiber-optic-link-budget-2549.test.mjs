import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OPTICAL_FIBER_PRESETS,
  analyzeFiberOpticLink,
} from '../dist/index.js';

test('10 Gbps 40 km SMF-28 1550 nm ER link passes power & dispersion budgets', () => {
  // 10GBASE-ER: 1550 nm, DFB laser (0.05 nm linewidth), Ptx = +1 dBm, Prx_sens = -18 dBm
  const res = analyzeFiberOpticLink({
    fiberType: 'smf-1550',
    linkLengthKm: 40,
    bitRateGbps: 10,
    modulation: 'nrz',
    txLaunchPowerDbm: 1.0,
    rxSensitivityDbm: -18.0,
    txSpectralWidthNm: 0.05,
    txRiseTimePs: 22,
    rxRiseTimePs: 25,
    connectorPairs: 2,
    lossPerConnectorDb: 0.5,
    spliceCount: 20,
    lossPerSpliceDb: 0.1,
    systemPenaltyDb: 1.0,
    requiredSafetyMarginDb: 3.0,
  });

  // Fiber loss = 0.2 * 40 = 8.0 dB; connectors = 1.0 dB; splices = 2.0 dB => total = 11.0 dB
  assert.ok(Math.abs(res.fiberAttenuationLossDb - 8.0) < 1e-9);
  assert.ok(Math.abs(res.totalLinkLossDb - 11.0) < 1e-9);
  // Prx = 1 - 11 = -10 dBm; margin = -10 - (-18) - 1 = 7.0 dB (>= 3.0 dB)
  assert.ok(Math.abs(res.receivedPowerDbm - -10.0) < 1e-9);
  assert.ok(Math.abs(res.powerMarginDb - 7.0) < 1e-9);
  // Chromatic spread = 17 * 0.05 * 40 = 34 ps; total rise time ~ 47.6 ps <= 70 ps NRZ limit
  assert.ok(Math.abs(res.chromaticDispersionSpreadPs - 34.0) < 1e-9);
  assert.equal(res.maxAllowedRiseTimePs, 70);
  assert.equal(res.passesLinkDesign, true);
  assert.equal(res.isReceiverOverloaded, false);
});

test('OM3 multimode 10 Gbps link is dispersion-limited past 300 m', () => {
  // 10GBASE-SR over OM3 @ 850 nm at 0.5 km (500 m exceeds 300 m IEEE spec)
  const res = analyzeFiberOpticLink({
    fiberType: 'om3-850',
    linkLengthKm: 0.5,
    bitRateGbps: 10,
    txLaunchPowerDbm: -2.0,
    rxSensitivityDbm: -11.1,
    txSpectralWidthNm: 0.45,
    txRiseTimePs: 25,
    rxRiseTimePs: 25,
  });

  // Power loss at 0.5 km is tiny (~2.5 dB), so power budget passes, but modal dispersion = 110 ps > 70 ps
  assert.equal(res.passesPowerBudget, true);
  assert.equal(res.passesRiseTimeBudget, false);
  assert.equal(res.governingLimit, 'dispersion');
  assert.ok(res.dispersionLimitedReachKm > 0.2 && res.dispersionLimitedReachKm < 0.35);
});

test('short high-power link flags receiver overload protection', () => {
  assert.equal(OPTICAL_FIBER_PRESETS['smf-1310'].wavelengthNm, 1310);
  const res = analyzeFiberOpticLink({
    fiberType: 'smf-1310',
    linkLengthKm: 0.5,
    bitRateGbps: 1,
    txLaunchPowerDbm: 4.0,
    rxSensitivityDbm: -20.0,
    rxOverloadDbm: 0.0,
    txSpectralWidthNm: 0.2,
    connectorPairs: 1,
    spliceCount: 0,
  });

  // Received power ~ +3.3 dBm > 0 dBm overload
  assert.equal(res.isReceiverOverloaded, true);
  assert.equal(res.passesPowerBudget, false);
  assert.equal(res.passesLinkDesign, false);
});
