import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeMineAirwayVentilation,
  analyzeTunnelJetFanSystem,
} from '../dist/index.js';

test('Atkinson mine airway resistance, NVP buoyancy assist, and main fan shaft power', () => {
  // 5 m x 4 m drift (A = 20 m^2, P = 18 m), L = 1200 m, shotcrete k = 0.012, Q = 80 m^3/s
  // 600 m shaft depth with 10 C downcast vs 25 C upcast provides natural ventilation assist
  const mine = analyzeMineAirwayVentilation({
    crossSectionAreaM2: 20,
    perimeterM: 18,
    lengthM: 1200,
    atkinsonK: 0.012,
    airflowM3PerS: 80,
    shaftDepthM: 600,
    downcastTempC: 10,
    upcastTempC: 25,
  });

  // R = 0.012 * 18 * 1200 / 20^3 = 0.0324 N*s^2/m^8 -> friction dP = 0.0324 * 6400 = 207.36 Pa
  assert.ok(Math.abs(mine.atkinsonResistanceNS2PerM8 - 0.0324) < 1e-9);
  assert.ok(Math.abs(mine.frictionPressureDropPa - 207.36) < 1e-6);
  // NVP ~ 9.80665 * 600 * 1.2 * (15 / 290.65) ≈ 364 Pa (exceeds airway loss -> assists strongly!)
  assert.ok(mine.naturalVentilationPressurePa > 320 && mine.naturalVentilationPressurePa < 400);
  assert.equal(mine.netFanPressureRequiredPa, 0);

  // Without NVP shaft assist, fan must supply full friction + shock drop (~221.8 Pa -> ~24.6 kW)
  const noNvp = analyzeMineAirwayVentilation({
    crossSectionAreaM2: 20,
    perimeterM: 18,
    lengthM: 1200,
    atkinsonK: 0.012,
    airflowM3PerS: 80,
  });
  assert.ok(noNvp.netFanPressureRequiredPa > 215 && noNvp.netFanPressureRequiredPa < 230);
  assert.ok(noNvp.fanShaftPowerKW > 22 && noNvp.fanShaftPowerKW < 28);
});

test('Highway tunnel longitudinal jet-fan momentum boost and required fan count', () => {
  // 2-lane 1500 m road tunnel: A = 60 m^2, P = 30 m (Dh = 8 m), target v = 3.0 m/s fire smoke control,
  // adverse portal wind = 25 Pa, D_jet = 1.12 m, v_jet = 34 m/s
  const tunnel = analyzeTunnelJetFanSystem({
    tunnelAreaM2: 60,
    tunnelPerimeterM: 30,
    tunnelLengthM: 1500,
    targetTunnelVelocityMPerS: 3.0,
    jetFanDiameterM: 1.12,
    jetFanDischargeVelocityMPerS: 34,
    adversePressurePa: 25,
  });

  assert.equal(tunnel.tunnelHydraulicDiameterM, 8.0);
  assert.equal(tunnel.tunnelAirflowM3PerS, 180);
  assert.ok(tunnel.singleFanStaticThrustN > 1200 && tunnel.singleFanStaticThrustN < 1500);
  assert.ok(tunnel.singleFanEffectivePressureRisePa > 14 && tunnel.singleFanEffectivePressureRisePa < 20);
  assert.ok(tunnel.requiredJetFanCount >= 3 && tunnel.requiredJetFanCount <= 6);
  assert.ok(tunnel.installedPressureCapacityPa >= tunnel.totalTunnelResistancePressurePa);
});
