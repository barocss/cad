import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMosfetSwitchingThermal } from '../dist/index.js';

test('800 V SiC MOSFET inverter leg satisfies exact electro-thermal fixed-point equilibrium T_j = T_a + R_thJA * P_die(T_j)', () => {
  const res = analyzeMosfetSwitchingThermal({
    dcBusVoltageV: 800,
    rmsSwitchCurrentA: 60,
    switchingCurrentA: 70,
    switchingFrequencyKhz: 20,
    rdsOn25CMOhm: 16,
    rdsOnTempCoeffPerC: 0.005,
    eOnRefMj: 1.4,
    eOffRefMj: 0.6,
    refTestVoltageV: 800,
    refTestCurrentA: 100,
    reverseRecoveryChargeNc: 180,
    totalGateChargeNc: 140,
    gateDriveVoltageSwingV: 22,
    rThetaJcCPerW: 0.35,
    rThetaCsCPerW: 0.15,
    rThetaSaCPerW: 0.4,
    ambientTempC: 45,
    maxJunctionTempC: 175,
  });

  assert.equal(res.thermalRunaway, false);
  assert.equal(res.withinThermalLimit, true);
  // Exact self-consistency check: T_j == T_a + R_th,JA * (P_cond(T_j) + P_sw + P_rr)
  const tjVerify = 45 + res.totalRThetaJaCPerW * res.totalDieThermalLossW;
  assert.ok(Math.abs(res.junctionTempC - tjVerify) < 1e-9);
  assert.ok(res.junctionTempC > 130 && res.junctionTempC < 175);
  assert.ok(res.effectiveRdsOnMOhm > 16);
  assert.ok(res.maxAllowableHeatsinkRThetaSaCPerW >= 0.4);
});

test('Excessive thermal resistance with high positive tempco triggers electro-thermal runaway detection', () => {
  const runaway = analyzeMosfetSwitchingThermal({
    dcBusVoltageV: 800,
    rmsSwitchCurrentA: 100,
    switchingCurrentA: 100,
    switchingFrequencyKhz: 20,
    rdsOn25CMOhm: 30,
    rdsOnTempCoeffPerC: 0.008,
    eOnRefMj: 1.5,
    eOffRefMj: 0.8,
    refTestVoltageV: 800,
    refTestCurrentA: 100,
    rThetaJcCPerW: 0.4,
    rThetaCsCPerW: 0.2,
    rThetaSaCPerW: 0.5,
  });
  // g_th = 100^2 * 0.030 * 0.008 * 1.1 = 2.64 >= 1.0 -> runaway!
  assert.equal(runaway.thermalRunaway, true);
  assert.equal(runaway.withinThermalLimit, false);
});
