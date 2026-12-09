import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  TURNING_WORKPIECE_MATERIALS,
  analyzeTurningOperation,
} from '../dist/index.js';

describe('Wave 19 Item 3 (#2368) — CNC Turning Kienzle Forces, Finish & Taylor/Gilbert Economics', () => {
  it('computes exact Kienzle turning forces, spindle torque/power, MRR, and kinematic nose-radius Ra/Rmax finish', () => {
    const mat = TURNING_WORKPIECE_MATERIALS['aisi-1045-steel'];
    const res = analyzeTurningOperation({
      material: 'aisi-1045-steel',
      workpieceDiameterMM: 60,
      cutLengthMM: 120,
      cuttingSpeedMPerMin: 200,
      feedPerRevMM: 0.25,
      depthOfCutMM: 2.0,
      toolNoseRadiusMM: 0.8,
      leadAngleDeg: 90,
      machineEfficiency: 0.85,
    });
    const expectedRpm = (1000 * 200) / (Math.PI * 60);
    const expectedKc = mat.kienzleKc11MPa * Math.pow(0.25, -mat.kienzleExponentMc);
    const expectedFc = expectedKc * 2.0 * 0.25;
    assert.ok(Math.abs(res.spindleRPM - expectedRpm) < 1e-9);
    assert.ok(Math.abs(res.specificCuttingForceKcMPa - expectedKc) < 1e-9);
    assert.ok(Math.abs(res.tangentialForceFcN - expectedFc) < 1e-9);
    assert.ok(Math.abs(res.mrrCm3PerMin - 200 * 2.0 * 0.25) < 1e-12); // 100 cm^3/min
    // Exact Ra = f^2 / (32 * r_e) * 1000 = 0.0625 / 25.6 * 1000 = 2.4414 um
    assert.ok(Math.abs(res.theoreticalRoughnessRaUM - 2.44140625) < 1e-9);
    assert.ok(Math.abs(res.theoreticalRoughnessRmaxUM - 4 * res.theoreticalRoughnessRaUM) < 1e-9);
    assert.ok(res.requiredMotorPowerKW > res.netCuttingPowerKW);
    assert.ok(res.taylorToolLifeMin > 10);
  });

  it('verifies Gilbert exact optimality: V_min_cost strictly minimizes costPerPart and V_max_prod strictly minimizes cycleTimePerPartMin', () => {
    const base = {
      material: 'aisi-1045-steel',
      workpieceDiameterMM: 50,
      cutLengthMM: 150,
      feedPerRevMM: 0.20,
      depthOfCutMM: 1.5,
      economics: {
        machineRatePerMin: 1.50,
        toolEdgeCost: 4.50,
        toolChangeTimeMin: 2.0,
        handlingTimeMin: 1.0,
      },
    };

    const probe = analyzeTurningOperation({ ...base, cuttingSpeedMPerMin: 200 });
    const vMinCost = probe.minCostCuttingSpeedMPerMin ?? 0;
    const vMaxProd = probe.maxProdCuttingSpeedMPerMin ?? 0;
    // Maximum-production speed always exceeds minimum-cost speed (V_max_prod > V_min_cost)!
    assert.ok(vMaxProd > vMinCost);

    // Evaluate costPerPart at V_min_cost vs +/- 10% perturbations -> V_min_cost is the true global minimum!
    const atMinCost = analyzeTurningOperation({ ...base, cuttingSpeedMPerMin: vMinCost });
    const costLo = analyzeTurningOperation({ ...base, cuttingSpeedMPerMin: vMinCost * 0.9 });
    const costHi = analyzeTurningOperation({ ...base, cuttingSpeedMPerMin: vMinCost * 1.1 });
    assert.ok((atMinCost.costPerPart ?? Infinity) < (costLo.costPerPart ?? 0));
    assert.ok((atMinCost.costPerPart ?? Infinity) < (costHi.costPerPart ?? 0));

    // Evaluate cycleTimePerPartMin at V_max_prod vs +/- 10% perturbations -> V_max_prod is the true global minimum!
    const atMaxProd = analyzeTurningOperation({ ...base, cuttingSpeedMPerMin: vMaxProd });
    const timeLo = analyzeTurningOperation({ ...base, cuttingSpeedMPerMin: vMaxProd * 0.9 });
    const timeHi = analyzeTurningOperation({ ...base, cuttingSpeedMPerMin: vMaxProd * 1.1 });
    assert.ok((atMaxProd.cycleTimePerPartMin ?? Infinity) < (timeLo.cycleTimePerPartMin ?? 0));
    assert.ok((atMaxProd.cycleTimePerPartMin ?? Infinity) < (timeHi.cycleTimePerPartMin ?? 0));
  });
});
