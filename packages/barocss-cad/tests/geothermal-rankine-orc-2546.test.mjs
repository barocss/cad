import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeOrcSaturationPressureBar,
  computeOrcLatentHeatKjPerKg,
  analyzeOrganicRankineCycle,
} from '../dist/index.js';

test('Antoine saturation pressure and Watson latent heat match organic fluid benchmarks', () => {
  // R245fa normal boiling point is ~15.14 C (P_sat ≈ 1.0 bar); at 100 C ~ 12.6 bar
  const pNbp = computeOrcSaturationPressureBar('r245fa', 15.14);
  const p100 = computeOrcSaturationPressureBar('r245fa', 100);
  assert.ok(pNbp > 0.9 && pNbp < 1.15);
  assert.ok(p100 > 10 && p100 < 15);

  // Latent heat decreases as temperature approaches critical point
  const hfg30 = computeOrcLatentHeatKjPerKg('r245fa', 30);
  const hfg120 = computeOrcLatentHeatKjPerKg('r245fa', 120);
  assert.ok(hfg30 > 180 && hfg30 < 200);
  assert.ok(hfg120 > 90 && hfg120 < hfg30);
});

test('geothermal brine R245fa ORC cycle pinch point, power output & thermal efficiency', () => {
  // 150 C geothermal brine, 25 kg/s, R245fa evaporating at 105 C, condensing at 35 C
  const res = analyzeOrganicRankineCycle({
    workingFluid: 'r245fa',
    heatSourceInletTempC: 150,
    heatSourceMassFlowKgPerS: 25,
    heatSourceCpKjPerKgK: 4.18,
    evaporatingTempC: 105,
    condensingTempC: 35,
    superheatK: 5,
    evaporatorPinchK: 10,
    turbineIsentropicEfficiency: 0.82,
    pumpIsentropicEfficiency: 0.75,
    recuperatorEffectiveness: 0.75,
    generatorEfficiency: 0.95,
  });

  assert.equal(res.isSubcriticalValid, true);
  assert.ok(res.pressureRatio > 4 && res.pressureRatio < 10);
  // Typical geothermal 150 C ORC net thermal efficiency is 9%–16%
  assert.ok(res.netThermalEfficiency > 0.08 && res.netThermalEfficiency < 0.18);
  assert.ok(res.netThermalEfficiency < res.carnotEfficiency);
  assert.ok(res.secondLawEfficiency > 0.25 && res.secondLawEfficiency < 0.65);
  // Back-work ratio for liquid-pumped Rankine cycles is very small (< 10%)
  assert.ok(res.backWorkRatio > 0.01 && res.backWorkRatio < 0.12);
  // Electrical output for 25 kg/s 150 C brine ~ 400–1200 kWe
  assert.ok(res.netElectricalPowerKw > 350 && res.netElectricalPowerKw < 1300);
  // Brine leaves cooler than inlet and above condensing temp
  assert.ok(res.heatSourceOutletTempC > 50 && res.heatSourceOutletTempC < 115);
});

test('internal recuperator (IHX) improves net thermal efficiency for dry organic fluids', () => {
  const base = {
    workingFluid: 'isopentane',
    heatSourceInletTempC: 180,
    heatSourceMassFlowKgPerS: 20,
    evaporatingTempC: 130,
    condensingTempC: 35,
  };
  const noRec = analyzeOrganicRankineCycle({ ...base, recuperatorEffectiveness: 0 });
  const withRec = analyzeOrganicRankineCycle({ ...base, recuperatorEffectiveness: 0.8 });

  assert.equal(noRec.recuperatorHeatRecoveredKw, 0);
  assert.ok(withRec.recuperatorHeatRecoveredKw > 100);
  assert.ok(withRec.netThermalEfficiency > noRec.netThermalEfficiency);
});
