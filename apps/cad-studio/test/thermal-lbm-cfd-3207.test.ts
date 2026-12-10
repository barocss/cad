import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateLbmCfd2D,
  evaluateThermal3D,
  LBM_CFD_DEFAULTS,
  LBM_OBSTACLE_PRESETS,
  THERMAL_3D_DEFAULTS,
  THERMAL_3D_PRESETS,
} from '../src/ui/thermalLbmCfdPanelModel';

test('3D Thermal Conduction FEA & 2D LBM CFD (#3207): solves steady heat, LBM wake & WGSL', () => {
  for (const preset of THERMAL_3D_PRESETS) {
    const res = evaluateThermal3D({
      ...THERMAL_3D_DEFAULTS,
      presetId: preset.id,
      material: preset.material,
      powerW: preset.defaultPowerW,
      convH: preset.defaultConvH,
      ambientC: preset.ambientC,
    });
    assert.equal(res.valid, true, `thermal preset ${preset.id} failed: ${res.error}`);
    assert.ok(res.result, 'thermal result missing');
    assert.ok(
      res.result.maxTempC > preset.ambientC + 1,
      `expected peak > ambient for ${preset.id}`,
    );
    assert.ok(res.thermalResistanceKPerW > 0, 'expected positive Rth');
    assert.ok(res.sliceSvg.includes('<svg'), 'expected thermal slice SVG');
  }

  for (const preset of LBM_OBSTACLE_PRESETS) {
    const cfd = evaluateLbmCfd2D({
      ...LBM_CFD_DEFAULTS,
      presetId: preset.id,
      inletVelocityLU: preset.defaultInletU,
      viscosityLU: preset.defaultViscosity,
      steps: 80,
      field: preset.id === 'fin-array' ? 'vorticity' : 'speed',
    });
    assert.equal(cfd.valid, true, `lbm preset ${preset.id} failed: ${cfd.error}`);
    assert.ok(cfd.result, 'lbm result missing');
    assert.ok(cfd.result.reynoldsNumber > 0, 'expected positive Re');
    assert.ok(cfd.result.maxSpeedLU > 0, 'expected positive max speed');
    assert.ok(cfd.fieldSvg.includes('<svg'), 'expected LBM field SVG');
    assert.ok(cfd.wgslChars > 200, 'expected WGSL compute kernel');
  }
});
