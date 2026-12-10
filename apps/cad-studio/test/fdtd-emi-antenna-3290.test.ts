import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateFdtd2dAntennaPanel,
  FDTD_2D_DEFAULTS,
  FDTD_2D_PRESETS,
  getFdtd2dPreset,
} from '../src/ui/fdtd2dAntennaPanelModel';

describe('fdtd2dAntennaPanelModel', () => {
  it('runs 2D Yee-FDTD enclosure shielding and 3D patch radiation for all presets', () => {
    for (const preset of FDTD_2D_PRESETS) {
      const res = evaluateFdtd2dAntennaPanel({
        presetId: preset.id,
        frequencyGHz: preset.frequencyGHz,
        slotLengthMM: preset.slotLengthMM,
        gasketSplits: preset.gasketSplits,
        permittivityEr: preset.permittivityEr,
      });
      assert.equal(res.valid, true);
      assert.ok(res.fdtd);
      assert.ok(res.antenna);
      assert.equal(res.fdtd.stable, true);
      assert.ok(res.antenna.peakGainDbi > 0);
      assert.ok(res.antenna.samples.length > 50);
      assert.ok(res.polarSvg.includes('<svg'));
      assert.equal(/>[^<]*#\d+/.test(res.polarSvg), false);
    }
  });

  it('reduces effective sub-slot length when EMI gasket splits are added', () => {
    const open = evaluateFdtd2dAntennaPanel({
      ...FDTD_2D_DEFAULTS,
      slotLengthMM: 48,
      gasketSplits: 0,
    });
    const split = evaluateFdtd2dAntennaPanel({
      ...FDTD_2D_DEFAULTS,
      slotLengthMM: 48,
      gasketSplits: 3,
    });
    assert.ok(
      split.fdtd!.leakageHotspots[0].effectiveSubSlotMM <
        open.fdtd!.leakageHotspots[0].effectiveSubSlotMM,
    );
    assert.equal(getFdtd2dPreset('ism-580-rogers').id, 'ism-580-rogers');
  });
});
