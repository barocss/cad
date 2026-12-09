import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  INDUSTRIAL_GASES,
  sizeControlValveLiquid,
  sizeControlValveGas,
  analyzeHydraulicCylinder,
} from '../dist/index.js';

describe('Wave 14 Item 4 (#2336) — ISA-75.01 Control Valve Sizing & NFPA Hydraulic Cylinder Analyzer', () => {
  it('evaluates ANSI/ISA-75.01 liquid & gas control valve Cv/Kv sizing, cavitation/flashing, and Mach-1 sonic choking', () => {
    // 1. Liquid valve: 100 L/min (6 m^3/h) water, P1 = 6 bar abs, P2 = 4 bar abs -> dP = 2 bar (non-cavitating)
    const liq = sizeControlValveLiquid({
      flowRateLpm: 100,
      inletPressureBarAbs: 6,
      outletPressureBarAbs: 4,
      specificGravity: 1.0,
    });
    const expectedKv = 6 * Math.sqrt(1 / 2);
    assert.ok(Math.abs(liq.valveKv - expectedKv) < 1e-12);
    assert.ok(Math.abs(liq.valveCv - expectedKv / 0.865) < 1e-12);
    assert.equal(liq.isChoked, false);
    assert.equal(liq.regime, 'non-cavitating');

    // Forward/inverse round-trip: passing valveCv back reproduces exact 100 L/min
    const liqFwd = sizeControlValveLiquid({
      valveCv: liq.valveCv,
      inletPressureBarAbs: 6,
      outletPressureBarAbs: 4,
    });
    assert.ok(Math.abs(liqFwd.flowRateLpm - 100) < 1e-9);

    // Choked cavitating liquid flow when dP > FL^2*(P1 - FF*Pv)
    const cav = sizeControlValveLiquid({
      flowRateLpm: 100,
      inletPressureBarAbs: 10,
      outletPressureBarAbs: 0.5,
      pressureRecoveryFactorFl: 0.70,
    });
    assert.equal(cav.isChoked, true);
    assert.equal(cav.regime, 'choked-cavitating');
    assert.ok(cav.effectivePressureDropBar < cav.pressureDropBar);

    // Flashing when P2 <= Pv
    const flash = sizeControlValveLiquid({
      flowRateLpm: 50,
      inletPressureBarAbs: 5,
      outletPressureBarAbs: 0.2,
      vaporPressureBarAbs: 0.5,
    });
    assert.equal(flash.regime, 'flashing');

    // 2. Compressible gas valve sizing (subsonic vs choked sonic flow)
    assert.equal(INDUSTRIAL_GASES.air.gamma, 1.40);
    const subGas = sizeControlValveGas({
      gas: 'air',
      flowRateNm3PerH: 200,
      inletPressureBarAbs: 6,
      outletPressureBarAbs: 5, // x = 1/6 < 0.70 -> subsonic
      temperatureC: 20,
      pressureDropRatioFactorXt: 0.70,
    });
    assert.equal(subGas.isChokedSonic, false);
    assert.ok(subGas.expansionFactorY > 0.67 && subGas.expansionFactorY < 1.0);
    assert.ok(subGas.valveCv > 0 && subGas.flowRateScfm > 100);

    // Choked sonic gas flow: once x >= F_gamma * xT, lowering P2 further does NOT increase flow rate!
    const choked1 = sizeControlValveGas({
      gas: 'air',
      valveCv: 1.5,
      inletPressureBarAbs: 10,
      outletPressureBarAbs: 2.0, // x = 0.8 >= 0.7 -> choked!
      pressureDropRatioFactorXt: 0.70,
    });
    const choked2 = sizeControlValveGas({
      gas: 'air',
      valveCv: 1.5,
      inletPressureBarAbs: 10,
      outletPressureBarAbs: 1.0, // x = 0.9 >= 0.7 -> still choked at identical mass flow!
      pressureDropRatioFactorXt: 0.70,
    });
    assert.equal(choked1.isChokedSonic, true);
    assert.equal(choked2.isChokedSonic, true);
    assert.ok(Math.abs(choked1.expansionFactorY - 2 / 3) < 1e-12);
    assert.ok(Math.abs(choked1.flowRateNm3PerH - choked2.flowRateNm3PerH) < 1e-12);
  });

  it('evaluates NFPA hydraulic cylinder extend/retract forces, speeds, power, and Euler-Johnson rod buckling across mounting styles', () => {
    // 100 mm bore, 50 mm rod, 800 mm stroke, 160 bar (16 MPa), 30 L/min pump
    const cyl = analyzeHydraulicCylinder({
      boreDiameterMM: 100,
      rodDiameterMM: 50,
      strokeMM: 800,
      operatingPressureBar: 160,
      flowRateLpm: 30,
      mechanicalEfficiency: 0.92,
      mountingStyle: 'pinned-pinned',
    });
    const aBore = 0.25 * Math.PI * 100 ** 2;
    const aRod = 0.25 * Math.PI * 50 ** 2;
    const aAnn = aBore - aRod;
    assert.ok(Math.abs(cyl.boreAreaMM2 - aBore) < 1e-9);
    assert.ok(Math.abs(cyl.areaRatio - 4 / 3) < 1e-12);
    assert.ok(Math.abs(cyl.extendForceN - 0.92 * 16 * aBore) < 1e-6);
    assert.ok(Math.abs(cyl.retractForceN - 0.92 * 16 * aAnn) < 1e-6);
    assert.ok(cyl.extendForceN > cyl.retractForceN);
    // Retract is faster than extend by exact area ratio (4/3)
    assert.ok(Math.abs((cyl.retractSpeedMMPerSec ?? 0) / (cyl.extendSpeedMMPerSec ?? 1) - 4 / 3) < 1e-12);
    // Hydraulic input power = 160 * 30 / 600 = 8.0 kW
    assert.ok(Math.abs((cyl.hydraulicInputPowerKW ?? 0) - 8.0) < 1e-12);
    assert.ok(cyl.bucklingSafetyFactor > 1.5);

    // Long slender fixed-free (K = 2.0) rod enters Euler buckling regime with much lower critical load
    const slender = analyzeHydraulicCylinder({
      boreDiameterMM: 100,
      rodDiameterMM: 32,
      strokeMM: 1500,
      operatingPressureBar: 160,
      mountingStyle: 'fixed-free',
    });
    assert.equal(slender.bucklingRegime, 'euler');
    assert.ok(slender.effectiveColumnLengthMM === 3000);
    assert.ok(slender.criticalBucklingForceN < cyl.criticalBucklingForceN * 0.15);
    assert.ok(slender.bucklingSafetyFactor < 1.0, 'slender fixed-free 32mm rod buckles under 160 bar 100mm bore');
  });
});
