import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BELLEVILLE_PRESETS,
  HERTZ_PRESETS,
  TORSION_PRESETS,
  evaluateBellevillePanel,
  evaluateHertzPanel,
  evaluateTorsionPanel,
  getBellevillePreset,
  getHertzPreset,
  getTorsionPreset,
} from '../src/ui/contactSpringsPanelModel';

test('evaluates all Hertzian 3D contact presets across sphere, line, and crossed-cylinder regimes (#3081)', () => {
  for (const preset of HERTZ_PRESETS) {
    const res = evaluateHertzPanel(preset.spec);
    assert.ok(res.maxContactPressureMPa > 200);
    assert.ok(res.maxSubsurfaceShearMPa > 50);
    assert.ok(res.maxShearDepthMM > 0);
    assert.ok(res.contactAreaMM2 > 0);
    assert.ok(res.elasticApproachMM > 0);
  }

  const ball = getHertzPreset('ball-raceway');
  const lo = evaluateHertzPanel({ ...ball.spec, normalLoadN: 500 });
  const hi = evaluateHertzPanel({ ...ball.spec, normalLoadN: 4000 });
  // For spherical point contact p0 ~ F^(1/3), so 8x load doubles p0
  assert.ok(Math.abs(hi.maxContactPressureMPa / lo.maxContactPressureMPa - 2) < 0.02);
});

test('evaluates DIN 2092 Belleville stacks (including nonlinear SVG) and helical torsion springs (#3081)', () => {
  for (const preset of BELLEVILLE_PRESETS) {
    const summary = evaluateBellevillePanel(preset.spec);
    assert.ok(summary.result.idealForceN > 0);
    assert.ok(summary.result.loadingForceWithFrictionN >= summary.result.idealForceN);
    assert.ok(summary.result.unloadingForceWithFrictionN <= summary.result.idealForceN);
    assert.ok(summary.curveSvg.includes('<polyline'));
    assert.ok(summary.regimeBadge.length > 0);
  }

  const snap = evaluateBellevillePanel(getBellevillePreset('snap-bistable').spec);
  assert.equal(snap.regimeBadge, 'BISTABLE');

  for (const preset of TORSION_PRESETS) {
    const res = evaluateTorsionPanel(preset.spec);
    assert.ok(res.torqueNmm > 100);
    assert.ok(res.wahlBendingFactorKi > 1.0);
    assert.equal(res.clearsArbor, true);
    assert.ok(res.woundInnerDiameterMM < res.unloadedInnerDiameterMM);
  }

  const hinge = getTorsionPreset('hinge-return');
  const a45 = evaluateTorsionPanel({ ...hinge.spec, deflectionAngleDeg: 45 });
  const a90 = evaluateTorsionPanel({ ...hinge.spec, deflectionAngleDeg: 90 });
  assert.ok(Math.abs(a90.torqueNmm - a45.torqueNmm * 2) < 1e-6);
});
