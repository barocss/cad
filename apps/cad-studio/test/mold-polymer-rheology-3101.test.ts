import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXTRUSION_DIE_PRESETS,
  evaluateExtrusionDiePanel,
  getExtrusionDiePreset,
} from '../src/ui/moldPolymerRheologyModel';

test('evaluates all capillary, slit, and annular polymer extrusion die presets (#3101)', () => {
  for (const preset of EXTRUSION_DIE_PRESETS) {
    const res = evaluateExtrusionDiePanel(
      preset.id,
      preset.input.meltTempC,
      preset.input.volumetricFlowCm3PerS,
      preset.input.bagleyEntranceCorrection ?? 0,
    );
    assert.ok(res.totalPressureDropMPa > 0.5 && res.totalPressureDropMPa < 60);
    assert.ok(res.rabinowitschFactor > 1.0);
    assert.ok(res.trueWallShearRatePerS > res.apparentWallShearRatePerS);
    assert.ok(res.adiabaticTempRiseC > 0 && res.adiabaticTempRiseC < 30);
    assert.equal(res.sharkskinRisk, false);
  }

  // Raising melt temperature reduces consistency K(T) and lowers die pressure drop
  const pipe = getExtrusionDiePreset('hdpe-pipe-annular');
  const cold = evaluateExtrusionDiePanel(pipe.id, 195, pipe.input.volumetricFlowCm3PerS, 2.0);
  const hot = evaluateExtrusionDiePanel(pipe.id, 230, pipe.input.volumetricFlowCm3PerS, 2.0);
  assert.ok(hot.totalPressureDropMPa < cold.totalPressureDropMPa);
});
