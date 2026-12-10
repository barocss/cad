import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extrudeProfileWithHoles } from '@barocss/cad';
import {
  BREP_OVERHANG_DEFAULTS,
  BUILD_ORIENTATION_PRESETS,
  evaluateBrepOverhangFromBrep,
} from '../src/ui/brepOverhangPanelModel';

function makeRectBrep(w: number, d: number, h: number) {
  return extrudeProfileWithHoles({
    outer: [
      { kind: 'line', start: [0, 0], end: [w, 0] },
      { kind: 'line', start: [w, 0], end: [w, d] },
      { kind: 'line', start: [w, d], end: [0, d] },
      { kind: 'line', start: [0, d], end: [0, 0] },
    ],
    holes: [],
    height: h,
  });
}

describe('brepOverhangPanelModel', () => {
  it('extracts live B-Rep manufacturing profile and overhang metrics across build orientations', () => {
    const brep = makeRectBrep(64, 32, 12);

    for (const preset of BUILD_ORIENTATION_PRESETS) {
      const res = evaluateBrepOverhangFromBrep(brep, 'live-block', {
        ...BREP_OVERHANG_DEFAULTS,
        orientationId: preset.id,
      });
      assert.equal(res.valid, true);
      assert.ok(res.profile);
      assert.ok(res.overhang);
      assert.ok(res.profile.volumeMM3 > 20000);
      assert.ok(res.profile.buyToFlyRatio >= 1);
      assert.ok(res.overhang.buildHeightMM > 10);
      assert.ok(res.triangleCount >= 12);
      assert.ok(res.diagramSvg.includes('<svg'));
      assert.equal(/>[^<]*#\d+/.test(res.diagramSvg), false);
    }
  });

  it('increases buy-to-fly ratio when billet stock allowance increases', () => {
    const brep = makeRectBrep(40, 20, 10);
    const tight = evaluateBrepOverhangFromBrep(brep, 'part', {
      ...BREP_OVERHANG_DEFAULTS,
      stockAllowanceMM: 1,
    });
    const generous = evaluateBrepOverhangFromBrep(brep, 'part', {
      ...BREP_OVERHANG_DEFAULTS,
      stockAllowanceMM: 6,
    });
    assert.ok(generous.profile!.buyToFlyRatio > tight.profile!.buyToFlyRatio);
  });
});
