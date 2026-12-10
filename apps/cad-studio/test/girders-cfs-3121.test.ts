import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CFS_PRESETS,
  CRANE_GIRDER_PRESETS,
  PLATE_SHEAR_PRESETS,
  WEB_CRIPPLING_PRESETS,
  evaluateCfsPanel,
  evaluateCraneGirderPanel,
  evaluatePlateShearPanel,
  evaluateWebCripplingPanel,
} from '../src/ui/girdersCfsPanelModel';

test('Girders & CFS Lab (#3121): crane runway girder & plate girder tension-field shear presets', () => {
  for (const preset of CRANE_GIRDER_PRESETS) {
    const res = evaluateCraneGirderPanel(preset.input);
    assert.equal(res.overallCompliant, true, `${preset.id} crane runway should comply`);
    assert.ok(res.totalMomentXKNM > 50);
    assert.ok(res.verticalDeflectionSpanRatio >= res.requiredVerticalSpanRatio);
  }

  for (const preset of PLATE_SHEAR_PRESETS) {
    const res = evaluatePlateShearPanel(preset.input);
    assert.equal(res.passesAllChecks, true, `${preset.id} plate girder shear should pass`);
    assert.ok(res.designShearPhiVnKn > 500);
  }
  const bridge = evaluatePlateShearPanel(PLATE_SHEAR_PRESETS[0].input);
  assert.ok(bridge.tensionFieldContributionKn > 0, 'Stiffened slender bridge web gains TFA shear');
});

test('Girders & CFS Lab (#3121): AISC J10 web crippling & AISI S100 cold-formed C-section presets', () => {
  const seat = evaluateWebCripplingPanel(WEB_CRIPPLING_PRESETS[0].input);
  assert.equal(seat.stiffenerRequired, false);
  assert.ok(seat.governingCapacityKn > 680);

  const opposed = evaluateWebCripplingPanel(WEB_CRIPPLING_PRESETS[2].input);
  assert.ok(opposed.phiRnWebBucklingKn != null && opposed.phiRnWebBucklingKn > 0);

  for (const preset of CFS_PRESETS) {
    const res = evaluateCfsPanel(preset.input);
    assert.equal(res.passesDesign, true, `${preset.id} CFS C-section should pass combined check`);
    assert.ok(res.effectiveAreaMm2 <= res.grossAreaMm2 + 1e-6);
    assert.ok(res.designMomentPhiMnKnM > 1);
  }
});
