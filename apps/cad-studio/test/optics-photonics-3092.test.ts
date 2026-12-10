import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COATING_PRESETS,
  LENS_SYSTEM_PRESETS,
  evaluateCoatingPanel,
  evaluateLensSystemPanel,
} from '../src/ui/opticsPhotonicsPanelModel';

test('evaluates all Paraxial ABCD optical lens system presets with ray diagram SVG (#3092)', () => {
  for (const preset of LENS_SYSTEM_PRESETS) {
    const summary = evaluateLensSystemPanel(
      preset.id,
      preset.surfaces[0].radiusMm ?? 50,
      preset.surfaces[0].thicknessToNextMm,
      preset.entrancePupilDiameterMm,
      preset.objectDistanceMm,
    );
    assert.ok(summary.result.effectiveFocalLengthMm > 30);
    assert.ok(summary.result.backFocalLengthMm > 20);
    assert.ok(Math.abs(summary.result.systemMatrix.determinant - 1.0) < 1e-6);
    assert.ok(summary.result.fNumber > 1 && summary.result.fNumber < 10);
    assert.ok(summary.result.numericalAperture > 0 && summary.result.numericalAperture < 1);
    assert.ok(summary.rayDiagramSvg.includes('<polyline'));
  }
});

test('evaluates AR single-layer, V-coat, and DBR Bragg mirror thin-film stacks with R+T=1 (#3092)', () => {
  for (const preset of COATING_PRESETS) {
    const summary = evaluateCoatingPanel(
      preset.id,
      preset.designWavelengthNm,
      preset.incidenceAngleDeg,
      preset.dbrPairs,
    );
    assert.ok(
      Math.abs(
        summary.atDesign.reflectanceUnpolarized + summary.atDesign.transmittanceUnpolarized - 1.0,
      ) < 1e-9,
    );
    assert.ok(summary.spectrum.points.length >= 40);
    assert.ok(summary.spectrumSvg.includes('<polyline'));
  }

  // MgF2 AR coating reduces BK7 bare ~4.2% reflectance down to ~1.3%
  const ar = evaluateCoatingPanel('mgf2-ar-bk7', 550, 0, 1);
  assert.ok(ar.atDesign.reflectanceUnpolarized < 0.02);

  // 6-pair TiO2/SiO2 DBR mirror achieves >99% reflectance at 633 nm
  const dbr = evaluateCoatingPanel('dbr-tio2-sio2', 633, 0, 6);
  assert.ok(dbr.atDesign.reflectanceUnpolarized > 0.99);
});
