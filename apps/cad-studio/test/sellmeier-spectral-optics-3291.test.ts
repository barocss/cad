import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateSellmeierSpectralPanel,
  SELLMEIER_MATERIALS,
  SELLMEIER_SPECTRAL_DEFAULTS,
} from '../src/ui/sellmeierSpectralPanelModel';

describe('sellmeierSpectralPanelModel', () => {
  it('computes Sellmeier IOR, Abbe number, linear RGB, and exact Snell refraction for all glasses', () => {
    for (const mat of SELLMEIER_MATERIALS) {
      const res = evaluateSellmeierSpectralPanel({
        ...SELLMEIER_SPECTRAL_DEFAULTS,
        material: mat.value,
      });
      assert.equal(res.valid, true);
      assert.ok(res.nF_486 > res.nD_588 && res.nD_588 > res.nC_656);
      assert.ok(res.abbeVd > 20 && res.abbeVd < 80);
      assert.ok(res.refraction);
      assert.equal(res.refraction.isTir, false);
      assert.ok(res.refraction.snellErrorRad < 1e-6);
      assert.ok(res.refractedAngleDeg < SELLMEIER_SPECTRAL_DEFAULTS.incidentAngleDeg);
      assert.ok(res.spectrumSvg.includes('<svg'));
      assert.equal(/>[^<]*#\d+/.test(res.spectrumSvg), false);
    }
  });

  it('shows stronger chromatic dispersion in N-SF11 flint than FusedSilica', () => {
    const flint = evaluateSellmeierSpectralPanel({
      ...SELLMEIER_SPECTRAL_DEFAULTS,
      material: 'N-SF11',
    });
    const silica = evaluateSellmeierSpectralPanel({
      ...SELLMEIER_SPECTRAL_DEFAULTS,
      material: 'FusedSilica',
    });
    assert.ok(flint.abbeVd < silica.abbeVd);
  });
});
