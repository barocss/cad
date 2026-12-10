import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CENTRIFUGAL_THERMAL_DEFAULTS,
  CENTRIFUGAL_THERMAL_PRESETS,
  evaluateCentrifugalThermalPanel,
  getCentrifugalThermalPreset,
} from '../src/ui/centrifugalClutchPanelModel';

describe('centrifugalClutchPanelModel', () => {
  it('evaluates centrifugal shoe clutch and disc brake thermal energy for all presets', () => {
    for (const preset of CENTRIFUGAL_THERMAL_PRESETS) {
      const res = evaluateCentrifugalThermalPanel({
        presetId: preset.id,
        operatingRpm: preset.operatingRpm,
        targetEngagementRpm: preset.targetEngagementRpm,
        shoeMassKg: preset.shoeMassKg,
        clampForceN: preset.clampForceN,
      });
      assert.equal(res.valid, true);
      assert.ok(res.clutch);
      assert.ok(res.thermal);
      assert.equal(res.clutch.engaged, true);
      assert.ok(res.clutch.torqueCapacityNm > 0);
      assert.ok(res.thermal.kineticEnergyDissipatedJ > 0);
      assert.ok(res.thermal.adiabaticTempRiseC > 0);
      assert.ok(res.curveSvg.includes('<svg'));
      assert.equal(/>[^<]*#\d+/.test(res.curveSvg), false);
    }
  });

  it('disengages clutch when operating RPM drops below engagement RPM', () => {
    const disengaged = evaluateCentrifugalThermalPanel({
      ...CENTRIFUGAL_THERMAL_DEFAULTS,
      operatingRpm: 1000,
      targetEngagementRpm: 1800,
    });
    assert.equal(disengaged.clutch!.engaged, false);
    assert.equal(disengaged.clutch!.torqueCapacityNm, 0);
    assert.equal(
      getCentrifugalThermalPreset('chainsaw-3shoe').id,
      'chainsaw-3shoe',
    );
  });
});
