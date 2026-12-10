import assert from 'node:assert/strict';
import test from 'node:test';

import {
  solveSlabWaveguideModes,
  analyzePhotonicSlabWaveguide,
} from '../dist/index.js';

test('Silicon-on-insulator (SOI) 220 nm slab waveguide at 1550 nm is single-mode with n_eff > 2.8', () => {
  // Standard 220 nm Silicon photonics slab (n1=3.476 Si, n2=n3=1.444 SiO2) at lambda0 = 1.55 um
  const soi = analyzePhotonicSlabWaveguide({
    coreIndex: 3.476,
    substrateIndex: 1.444,
    claddingIndex: 1.444,
    coreThicknessUm: 0.22,
    wavelengthUm: 1.55,
  });

  // Single-mode TE1 cutoff for symmetric Si/SiO2 at 1.55 um: d_SM = 1.55 / (2*sqrt(3.476^2 - 1.444^2)) = 0.245 um
  assert.ok(Math.abs(soi.singleModeMaxThicknessUm - 0.2451) < 0.002);
  assert.equal(soi.isSingleModeTe, true);
  assert.equal(soi.teModes.length, 1);
  assert.equal(soi.tmModes.length, 1);

  // Textbook 220 nm SOI slab effective indices at 1.55 um: TE0 ~ 2.847, TM0 ~ 2.054 (TE0 > TM0!)
  assert.ok(Math.abs(soi.teModes[0].effectiveIndex - 2.847) < 0.015);
  assert.ok(Math.abs(soi.tmModes[0].effectiveIndex - 2.054) < 0.02);
  assert.ok(soi.teModes[0].effectiveIndex > soi.tmModes[0].effectiveIndex);
  assert.ok(soi.teModes[0].coreConfinementFactor > 0.7 && soi.teModes[0].coreConfinementFactor < 0.95);
});

test('Thick asymmetric waveguide supports multiple ordered modes with strictly decreasing n_eff', () => {
  const multi = solveSlabWaveguideModes(
    {
      coreIndex: 2.0,
      substrateIndex: 1.45,
      claddingIndex: 1.0,
      coreThicknessUm: 1.5,
      wavelengthUm: 1.55,
    },
    'TE',
  );

  assert.ok(multi.length >= 2);
  for (let i = 1; i < multi.length; i++) {
    assert.ok(multi[i].effectiveIndex < multi[i - 1].effectiveIndex);
    assert.ok(multi[i].effectiveIndex > 1.45 && multi[i].effectiveIndex < 2.0);
  }
});
