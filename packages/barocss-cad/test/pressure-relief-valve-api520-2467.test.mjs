import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  sizeGasReliefValveApi520,
  sizeLiquidReliefValveApi520,
} from '../dist/index.js';

describe('Wave 35 Item 1 (#2467) — API 520 / API 526 Pressure Relief Valve Sizing', () => {
  it('sizes critical and subcritical gas/vapor relief valves and selects API 526 orifice letters', () => {
    // Methane/natural gas (M=18, k=1.28, Z=0.95) at 1000 kPaG set pressure, 10% overpressure, W=12000 kg/h
    const crit = sizeGasReliefValveApi520({
      massFlowKgPerH: 12000,
      setPressureKPaG: 1000,
      overpressurePct: 10,
      backPressureKPaG: 50,
      relievingTempC: 60,
      molarMassKgPerKmol: 18,
      specificHeatRatioK: 1.28,
      compressibilityZ: 0.95,
    });

    assert.equal(crit.flowRegime, 'critical');
    // For k = 1.28, API 520 SI C constant ~ 0.0262
    assert.ok(Math.abs(crit.apiConstantC - 0.0262) < 0.0005, `C=${crit.apiConstantC}`);
    assert.ok(crit.requiredAreaMM2 > 1400 && crit.requiredAreaMM2 < 1850, `A=${crit.requiredAreaMM2}`);
    assert.equal(crit.selectedOrifice, 'L');
    assert.ok(crit.orificeUtilizationPct > 75 && crit.orificeUtilizationPct <= 100);

    // High backpressure (850 kPaG -> P2/P1 = 0.79 > r_crit ~ 0.55) switches to subcritical & needs larger orifice!
    const sub = sizeGasReliefValveApi520({
      massFlowKgPerH: 12000,
      setPressureKPaG: 1000,
      overpressurePct: 10,
      backPressureKPaG: 850,
      relievingTempC: 60,
      molarMassKgPerKmol: 18,
      specificHeatRatioK: 1.28,
      compressibilityZ: 0.95,
    });
    assert.equal(sub.flowRegime, 'subcritical');
    assert.ok(sub.requiredAreaMM2 > crit.requiredAreaMM2 * 1.15);
  });

  it('sizes liquid PRV and applies API 520 viscosity derating K_v for heavy oil vs water', () => {
    const water = sizeLiquidReliefValveApi520({
      volumetricFlowLPerMin: 500,
      setPressureKPaG: 800,
      specificGravity: 1.0,
      viscosityCp: 1.0,
    });
    const heavyOil = sizeLiquidReliefValveApi520({
      volumetricFlowLPerMin: 500,
      setPressureKPaG: 800,
      specificGravity: 0.92,
      viscosityCp: 800, // high viscosity -> low Re -> K_v < 1
    });

    assert.ok(water.viscosityCorrectionKv > 0.98);
    assert.ok(heavyOil.viscosityCorrectionKv < 0.92, `Kv=${heavyOil.viscosityCorrectionKv}`);
    assert.ok(heavyOil.requiredAreaMM2 > water.requiredAreaMM2 * 1.08);
  });

  it('rejects backpressure >= relieving pressure', () => {
    assert.throws(
      () =>
        sizeGasReliefValveApi520({
          massFlowKgPerH: 1000,
          setPressureKPaG: 500,
          backPressureKPaG: 600,
          relievingTempC: 30,
          molarMassKgPerKmol: 28.97,
          specificHeatRatioK: 1.4,
        }),
      /backPressure/,
    );
  });
});
