import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BREDT_TORSION_PRESETS,
  CURVED_BEAM_PRESETS,
  FLAT_PLATE_PRESETS,
  evaluateBredtTorsionPanel,
  evaluateCurvedBeamPanel,
  evaluateFlatPlatePanel,
  getFlatPlatePreset,
} from '../src/ui/platesCurvedBeamsPanelModel';

test('evaluates all Roark flat plate presets (circular & rectangular, clamped vs simply supported) (#3098)', () => {
  for (const preset of FLAT_PLATE_PRESETS) {
    const res = evaluateFlatPlatePanel(
      preset.id,
      preset.spec.support,
      preset.spec.thicknessMM,
      preset.spec.pressureMPa ?? 0.2,
    );
    assert.ok(res.maxDeflectionMM > 0);
    assert.ok(res.maxBendingStressMPa > 10);
    assert.ok(res.yieldSafetyFactor > 1.0);
  }

  const bulk = getFlatPlatePreset('pressure-bulkhead-circ');
  const clamped = evaluateFlatPlatePanel(bulk.id, 'clamped', 8, 0.4);
  const ss = evaluateFlatPlatePanel(bulk.id, 'simply-supported', 8, 0.4);
  assert.ok(ss.maxDeflectionMM > clamped.maxDeflectionMM * 3);
});

test('evaluates Winkler-Bach curved beams and Bredt-Batho closed-cell torsion presets (#3098)', () => {
  for (const preset of CURVED_BEAM_PRESETS) {
    const res = evaluateCurvedBeamPanel(
      preset.id,
      preset.spec.innerRadiusMM,
      preset.spec.bendingMomentNmm / 1000,
      (preset.spec.axialForceN ?? 0) / 1000,
    );
    assert.ok(res.innerStressFactorKi > 1.15);
    assert.ok(res.eccentricityMM > 0);
    assert.ok(res.innerFiberStressMPa > res.straightBeamInnerBendingMPa);
    assert.ok(res.yieldSafetyFactor > 1.2);
  }

  for (const preset of BREDT_TORSION_PRESETS) {
    const res = evaluateBredtTorsionPanel(
      preset,
      preset.wallThicknessMM,
      preset.torqueNm,
      preset.lengthMM,
    );
    assert.ok(res.torsionalConstantJMM4 > 1e5);
    assert.ok((res.totalTwistDeg ?? 0) > 0);
    assert.ok(res.shearSafetyFactor > 1.5);
  }
});
