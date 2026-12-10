import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BELT_POWER_PRESETS,
  TAPERED_BEARING_PRESETS,
  evaluateBeltBallscrewPanel,
  evaluateTaperedBearingPanel,
} from '../src/ui/taperedBeltPanelModel';

test('Engineering Calculators (#3123): paired tapered roller bearings (O & X arrangement)', () => {
  const oRes = evaluateTaperedBearingPanel(TAPERED_BEARING_PRESETS[0].input);
  const xRes = evaluateTaperedBearingPanel(TAPERED_BEARING_PRESETS[1].input);
  assert.ok(oRes.effectiveLoadCenterSpreadMM > TAPERED_BEARING_PRESETS[0].input.centerSpacingMM);
  assert.ok(xRes.effectiveLoadCenterSpreadMM < TAPERED_BEARING_PRESETS[1].input.centerSpacingMM);
  assert.ok(oRes.systemL10hHours > 1000);
  assert.ok(xRes.minStaticSafetyFactor > 2);
});

test('Engineering Calculators (#3123): V-belt / flat-belt traction & ballscrew buckling', () => {
  for (const preset of BELT_POWER_PRESETS) {
    const res = evaluateBeltBallscrewPanel(preset.belt, preset.ballscrew);
    assert.ok(res.belt.beltLengthMM > preset.belt.centerDistanceMM * 2);
    assert.ok(res.belt.slipSafetyFactor >= 1.0, `${preset.id} belt should not slip`);
    assert.ok(res.ballscrew.bucklingSafetyFactor > 1.5, `${preset.id} screw should pass buckling`);
  }
  const ball = evaluateBeltBallscrewPanel(
    BELT_POWER_PRESETS[0].belt,
    BELT_POWER_PRESETS[0].ballscrew,
  );
  assert.ok(ball.ballscrew.overallEfficiency > 0.85, 'Ballscrew efficiency should exceed 85%');
});
