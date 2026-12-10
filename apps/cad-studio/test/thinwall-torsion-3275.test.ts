import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateThinWallTorsionPanel,
  getThinWallPreset,
  THIN_WALL_DEFAULTS,
  THIN_WALL_PRESETS,
} from '../src/ui/thinWallTorsionPanelModel';

describe('thinWallTorsionPanelModel', () => {
  it('computes open-section shear center and multi-cell Bredt torsion for all presets', () => {
    for (const preset of THIN_WALL_PRESETS) {
      const res = evaluateThinWallTorsionPanel({
        presetId: preset.id,
        torqueKNm: preset.torqueKNm,
        wallThicknessMM: preset.wallThicknessMM,
        webHeightMM: preset.webHeightMM,
        lengthMM: preset.lengthMM,
      });
      assert.equal(res.valid, true);
      assert.ok(res.openSection);
      assert.ok(res.multiCell);
      assert.ok(res.openSection.shearCenterOffsetMM > 0);
      assert.ok(
        res.multiCell.effectiveTorsionalConstantJMM4 >
          res.openSection.openTorsionalConstantJMM4 * 10,
      );
      assert.ok(res.multiCell.cellShearFlowsNPerMM.length === 2);
      assert.ok(res.sectionSvg.includes('<svg'));
      assert.equal(/>[^<]*#\d+/.test(res.sectionSvg), false);
    }
  });

  it('reduces twist angle when wall thickness increases', () => {
    const thin = evaluateThinWallTorsionPanel({
      ...THIN_WALL_DEFAULTS,
      wallThicknessMM: 2.0,
    });
    const thick = evaluateThinWallTorsionPanel({
      ...THIN_WALL_DEFAULTS,
      wallThicknessMM: 5.0,
    });
    assert.ok(thick.multiCell!.totalTwistDeg! < thin.multiCell!.totalTwistDeg!);
    assert.equal(getThinWallPreset('slit-tube-compare').id, 'slit-tube-compare');
  });
});
