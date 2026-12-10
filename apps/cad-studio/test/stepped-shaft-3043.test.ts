import assert from 'node:assert/strict';
import test from 'node:test';
import {
  STEPPED_SHAFT_PRESETS,
  formatShaftSf,
  runSteppedShaftCalculation,
} from '../src/ui/steppedShaftPanelModel';

test('Stepped Shaft evaluates all 3 shaft presets with near-zero static equilibrium residual (#3043)', () => {
  for (const preset of STEPPED_SHAFT_PRESETS) {
    const { result, diagram } = runSteppedShaftCalculation({
      presetId: preset.id,
      material: 'aisi-4140-qt',
      surfaceFinish: 'ground',
      operatingRpm: preset.defaultRpm,
      torqueNm: preset.defaultTorqueNm,
      radialLoadN: preset.defaultRadialLoadN,
      centerDiameterMM: preset.defaultCenterDiaMM,
      shoulderFilletMM: preset.defaultFilletMM,
    });
    assert.ok(result.maxDeflectionMM > 0, `${preset.id} deflection must be positive`);
    assert.ok(result.firstCriticalSpeedRpm > preset.defaultRpm, `${preset.id} critical speed should exceed operating RPM`);
    assert.ok(result.minFatigueSafetyFactor > 0.5);
    assert.ok(
      result.equilibriumResidual.forceN < 1e-2,
      `${preset.id} force residual too large: ${result.equilibriumResidual.forceN}`,
    );
    assert.ok(diagram.segmentRects.length >= 4);
    assert.ok(diagram.deflectionPoints.length > 10);
  }
});

test('Larger shaft diameter reduces deflection and raises critical whirling speed (#3043)', () => {
  const slim = runSteppedShaftCalculation({
    presetId: 'gearbox-countershaft',
    material: 'aisi-4140-qt',
    surfaceFinish: 'ground',
    operatingRpm: 1800,
    torqueNm: 180,
    radialLoadN: 3200,
    centerDiameterMM: 34,
    shoulderFilletMM: 2.5,
  });
  const thick = runSteppedShaftCalculation({
    presetId: 'gearbox-countershaft',
    material: 'aisi-4140-qt',
    surfaceFinish: 'ground',
    operatingRpm: 1800,
    torqueNm: 180,
    radialLoadN: 3200,
    centerDiameterMM: 50,
    shoulderFilletMM: 2.5,
  });
  assert.ok(thick.result.maxDeflectionMM < slim.result.maxDeflectionMM);
  assert.ok(thick.result.firstCriticalSpeedRpm > slim.result.firstCriticalSpeedRpm);
  assert.equal(formatShaftSf(150), '>99×');
  assert.equal(formatShaftSf(3.1415), '3.14×');
});
