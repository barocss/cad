import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BUSHING_ANNULAR_DEFAULTS,
  BUSHING_ANNULAR_PRESETS,
  evaluateBushingAnnularPanel,
  getBushingAnnularPreset,
} from '../src/ui/bushingAnnularPanelModel';

describe('bushingAnnularPanelModel', () => {
  it('computes Shore-A elastomer moduli, bushing stiffness, and annular snap-fit for all presets', () => {
    for (const preset of BUSHING_ANNULAR_PRESETS) {
      const res = evaluateBushingAnnularPanel({
        presetId: preset.id,
        shoreA: preset.shoreA,
        outerRadiusMm: preset.outerRadiusMm,
        radialUndercutMM: preset.radialUndercutMM,
        leadInAngleDeg: preset.leadInAngleDeg,
      });
      assert.equal(res.valid, true);
      assert.ok(res.moduli);
      assert.ok(res.bushing);
      assert.ok(res.annularSnap);
      assert.ok(
        res.bushing.radialStiffnessNPerMm > res.bushing.axialStiffnessNPerMm,
      );
      assert.equal(res.annularSnap.passesStrainCheck, true);
      assert.ok(res.schematicSvg.includes('<svg'));
      assert.equal(/>[^<]*#\d+/.test(res.schematicSvg), false);
    }
  });

  it('increases radial stiffness at higher Shore-A durometer', () => {
    const soft = evaluateBushingAnnularPanel({
      ...BUSHING_ANNULAR_DEFAULTS,
      shoreA: 45,
    });
    const stiff = evaluateBushingAnnularPanel({
      ...BUSHING_ANNULAR_DEFAULTS,
      shoreA: 75,
    });
    assert.ok(
      stiff.bushing!.radialStiffnessNPerMm >
        soft.bushing!.radialStiffnessNPerMm,
    );
    assert.equal(getBushingAnnularPreset('acoustic-abs').id, 'acoustic-abs');
  });
});
