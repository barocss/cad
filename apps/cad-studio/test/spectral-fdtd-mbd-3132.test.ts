import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DIPOLE_ANTENNA_PATTERN,
  FDTD_PRESETS,
  MBD_NVH_PRESETS,
  evaluateFdtdPanel,
  evaluateMbdNvhPanel,
  evaluateSpectralDispersionPanel,
} from '../src/ui/spectralFdtdMbdPanelModel';

test('Domain Analysis Labs (#3132): spectral dispersion, FDTD EMI/dipole & MBD/NVH modal acoustics', () => {
  const sf11 = evaluateSpectralDispersionPanel('n-sf11', 42, 25);
  const bk7 = evaluateSpectralDispersionPanel('n-bk7', 42, 25);
  assert.ok(sf11.chromaticSpreadMM > bk7.chromaticSpreadMM, 'N-SF11 flint disperses more than N-BK7');
  assert.ok(sf11.peakIrradiance > 0.7 && sf11.peakIrradiance < 1.0);

  for (const preset of FDTD_PRESETS) {
    const res = evaluateFdtdPanel(preset.spec);
    assert.ok(res.shieldingEffectivenessDb > 5, `${preset.id} should attenuate incident EM wave`);
    assert.ok(res.timeStepPs > 0);
  }
  const broadside = DIPOLE_ANTENNA_PATTERN.find(p => p.thetaDeg === 90);
  assert.ok(broadside && Math.abs(broadside.gainDbi - 2.15) < 0.05);

  for (const preset of MBD_NVH_PRESETS) {
    const res = evaluateMbdNvhPanel(
      preset.body,
      preset.stiffnessK,
      preset.massDiagKg,
      preset.radiatingAreaM2,
    );
    assert.ok(res.mbd.samples.length >= 20);
    assert.ok(res.mbd.peakDynamicForceN > 100);
    assert.equal(res.nvh.modes.length, 3);
    assert.ok(res.nvh.fundamentalHz > 5);
  }
});
