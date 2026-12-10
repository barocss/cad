import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  BRAKE_PRESETS,
  CLUTCH_PRESETS,
  WORM_GEAR_PRESETS,
  buildWormGearMeshStudioDoc,
  evaluateBandBrakePanel,
  evaluateClutchPanel,
  evaluateDrumBrakePanel,
  evaluateWormGearPanel,
} from '../src/ui/brakesClutchesPanelModel';

test('Brakes & Clutches Lab (#3112): friction plate/cone clutches & band/capstan/drum brakes solve cleanly', () => {
  for (const preset of CLUTCH_PRESETS) {
    const res = evaluateClutchPanel(preset.input);
    assert.ok(res.torqueCapacityNm > 50, `${preset.id} torque should exceed 50 N·m`);
    assert.ok(res.maxLiningPressureMpa > 0.05);
    assert.equal(res.coneWedgingSelfLocking, false, `${preset.id} should not self-wedge`);
  }

  const band = evaluateBandBrakePanel(BRAKE_PRESETS[0].bandInput);
  assert.ok(band.tensionRatio > 3);
  assert.equal(band.selfLocking, false);
  assert.ok(Math.abs(band.brakingTorqueNm - 900) < 1e-6);

  const capstan = evaluateBandBrakePanel(BRAKE_PRESETS[1].bandInput);
  assert.ok(capstan.tensionRatio > 20, '2.5-turn capstan should multiply tension > 20x');

  const drum = evaluateDrumBrakePanel(BRAKE_PRESETS[2].drumInput);
  assert.equal(drum.selfLocking, false);
  assert.ok(drum.leadingShoeTorqueNm > drum.trailingShoeTorqueNm);
});

test('Brakes & Clutches Lab (#3112): AGMA 6034 worm gear presets solve & build live 3D worm+wheel assembly', () => {
  for (const preset of WORM_GEAR_PRESETS) {
    const res = evaluateWormGearPanel(preset.spec);
    assert.ok(res.forwardEfficiency > 0.45 && res.forwardEfficiency < 0.95);
    assert.ok(res.outputWheelTorqueNm > res.inputWormTorqueNm);
    assert.ok(res.wearSafetyFactor > 0.5);
  }

  // Self-locking single-start 30:1 vs 2-start 15:1
  const singleStart = evaluateWormGearPanel(WORM_GEAR_PRESETS[0].spec);
  assert.equal(singleStart.isStaticallySelfLocking, true);

  // Live 3D meshing ZA Worm + Throated Worm-Wheel evaluation in CAD kernel!
  const doc = buildWormGearMeshStudioDoc(WORM_GEAR_PRESETS[0].spec);
  const ev = evaluateDoc(doc, 0);
  assert.equal(ev.ok, true, `3D worm mesh failed: ${ev.ok ? '' : JSON.stringify(ev)}`);
  if (ev.ok) {
    assert.equal(ev.bodies.length, 2, 'Worm gear assembly should generate 2 solid bodies (wheel + worm)');
  }
});
