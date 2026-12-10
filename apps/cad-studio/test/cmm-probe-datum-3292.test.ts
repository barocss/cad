import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CMM_INSPECTION_DEFAULTS,
  CMM_PRESETS,
  evaluateCmmInspectionPanel,
  getCmmPreset,
} from '../src/ui/cmmInspectionPanelModel';

describe('cmmInspectionPanelModel', () => {
  it('plans collision-free 5-axis CMM paths and aligns Datum ABC across all presets', () => {
    for (const preset of CMM_PRESETS) {
      const res = evaluateCmmInspectionPanel({
        ...CMM_INSPECTION_DEFAULTS,
        presetId: preset.id,
      });
      assert.equal(res.valid, true);
      assert.ok(res.pathPlan);
      assert.ok(res.alignment);
      assert.ok(res.angledIndex);
      assert.equal(res.pathPlan.collisionCount, 0);
      assert.ok(res.pathPlan.totalTouchPoints >= 8);
      assert.ok(res.pathPlan.dmisProgram.length > 50);
      assert.ok(res.alignment.residualPlanarityMM < 0.05);
      assert.ok(res.pathSvg.includes('<svg'));
      assert.equal(/>[^<]*#\d+/.test(res.pathSvg), false);
    }
  });

  it('increases travel distance when clearance Z height increases', () => {
    const low = evaluateCmmInspectionPanel({
      ...CMM_INSPECTION_DEFAULTS,
      clearanceZMM: 70,
    });
    const high = evaluateCmmInspectionPanel({
      ...CMM_INSPECTION_DEFAULTS,
      clearanceZMM: 160,
    });
    assert.ok(high.pathPlan!.totalTravelMM > low.pathPlan!.totalTravelMM);
    assert.equal(getCmmPreset('aero-bracket').id, 'aero-bracket');
  });
});
