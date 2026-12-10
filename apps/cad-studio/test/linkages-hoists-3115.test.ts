import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  CARDAN_PRESETS,
  FOUR_BAR_PRESETS,
  HOIST_PRESETS,
  SCREW_GENEVA_PRESETS,
  buildGenevaWheelStudioDoc,
  evaluateCardanPanel,
  evaluateFourBarPanel,
  evaluateHoistPanel,
  evaluateScrewGenevaPanel,
} from '../src/ui/linkagesHoistsPanelModel';

test('Linkages & Hoists Lab (#3115): Grashof 4-bar linkage & Cardan driveline presets', () => {
  for (const preset of FOUR_BAR_PRESETS) {
    const res = evaluateFourBarPanel(preset.spec);
    assert.equal(res.grashof.isGrashof, true, `${preset.id} should be Grashof`);
    assert.equal(res.grashof.inputFullRotation, true, `${preset.id} should allow full crank rotation`);
    assert.ok(res.poses.every(p => p.assembled), `${preset.id} all crank poses should assemble`);
  }

  const phased = evaluateCardanPanel(CARDAN_PRESETS[0].single, CARDAN_PRESETS[0].driveline);
  assert.equal(phased.driveline.constantVelocityAchieved, true);
  assert.equal(phased.driveline.safeWhirlMargin, true);

  const misphased = evaluateCardanPanel(CARDAN_PRESETS[2].single, CARDAN_PRESETS[2].driveline);
  assert.equal(misphased.driveline.constantVelocityAchieved, false);
  assert.ok(misphased.driveline.equivalentTorsionalAngleDeg > 5);
});

test('Linkages & Hoists Lab (#3115): power screw, 3D Geneva wheel B-rep & ISO 4308 wire-rope hoist presets', () => {
  for (const preset of SCREW_GENEVA_PRESETS) {
    const res = evaluateScrewGenevaPanel(preset.screw, preset.geneva);
    assert.ok(res.screw.totalRaisingTorqueNm > 0);
    assert.ok(res.geneva.centerDistanceMm > preset.geneva.crankRadiusMm);
    assert.ok(res.geneva.dwellFraction > 0.4);
  }

  // Live 3D External Geneva Indexing Wheel B-rep evaluation
  const p0 = SCREW_GENEVA_PRESETS[0];
  const r0 = evaluateScrewGenevaPanel(p0.screw, p0.geneva);
  const doc = buildGenevaWheelStudioDoc(p0.geneva, r0.geneva);
  const ev = evaluateDoc(doc, 0);
  assert.equal(ev.ok, true, `3D Geneva wheel failed: ${ev.ok ? '' : JSON.stringify(ev)}`);
  if (ev.ok) {
    assert.ok(ev.bodies.length >= 1, 'Geneva wheel should produce a 3D solid body');
  }

  for (const preset of HOIST_PRESETS) {
    const res = evaluateHoistPanel(preset.input);
    assert.equal(res.overallPass, true, `${preset.id} hoist preset should pass ISO 4308 checks`);
    assert.ok(res.hoistPowerKw > 1);
  }
});
