import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BOLT_SPLINE_DEFAULTS,
  BOLT_SPLINE_PRESETS,
  evaluateBoltSplinePanel,
  getBoltSplinePreset,
} from '../src/ui/boltSplinePanelModel';

describe('boltSplinePanelModel', () => {
  it('evaluates eccentric bolt group shear and DIN 5480 involute spline for all presets', () => {
    for (const preset of BOLT_SPLINE_PRESETS) {
      const res = evaluateBoltSplinePanel({
        presetId: preset.id,
        shearLoadKN: Math.abs(preset.appliedForceY_N) / 1000,
        eccentricityMM: preset.eccentricityX_MM,
        splineTorqueNm: preset.splineTorqueNm,
        splineLengthMM: preset.splineLengthMM,
      });
      assert.equal(res.valid, true);
      assert.ok(res.boltGroup);
      assert.ok(res.spline);
      assert.ok(res.boltGroup.maxResultantForceN > 0);
      assert.ok(res.boltGroup.minShearYieldSafetyFactor > 0);
      assert.ok(
        Math.abs(
          res.spline.pitchDiameterMM -
            preset.splineModuleMM * preset.splineToothCount,
        ) < 1e-4,
      );
      assert.ok(res.diagramSvg.includes('<svg'));
      assert.equal(/>[^<]*#\d+/.test(res.diagramSvg), false);
    }
  });

  it('increases peak bolt shear force when load eccentricity increases', () => {
    const near = evaluateBoltSplinePanel({
      ...BOLT_SPLINE_DEFAULTS,
      eccentricityMM: 50,
    });
    const far = evaluateBoltSplinePanel({
      ...BOLT_SPLINE_DEFAULTS,
      eccentricityMM: 300,
    });
    assert.ok(
      far.boltGroup!.maxResultantForceN > near.boltGroup!.maxResultantForceN,
    );
    assert.equal(getBoltSplinePreset('gusset-8bolt-m25').id, 'gusset-8bolt-m25');
  });
});
