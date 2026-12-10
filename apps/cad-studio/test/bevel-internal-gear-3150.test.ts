import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  BEVEL_PAIR_PRESETS,
  INTERNAL_RING_PRESETS,
  buildBevelPairStudioDoc,
  buildInternalRingStudioDoc,
  evaluateBevelPairPanel,
  evaluateInternalRingPanel,
} from '../src/ui/bevelInternalGearPanelModel';

test('Bevel & Internal Ring Gear Pairs (#3150): validates mesh geometry and builds watertight 2-body 3D meshing assemblies', () => {
  assert.equal(BEVEL_PAIR_PRESETS.length, 3);
  assert.equal(INTERNAL_RING_PRESETS.length, 3);

  // 1. 90° Bevel Gear Pair presets + 3D meshing assembly (preset 0)
  for (const preset of BEVEL_PAIR_PRESETS) {
    const res = evaluateBevelPairPanel(preset.input);
    assert.equal(res.valid, true, `${preset.id} bevel pair should be valid`);
    assert.ok(res.check.usableContactRatio >= 1.1);
  }
  const bevelDoc = buildBevelPairStudioDoc(BEVEL_PAIR_PRESETS[0].input);
  const bevelEv = evaluateDoc(bevelDoc, 0);
  assert.equal(bevelEv.ok, true, `bevel 3D pair failed: ${bevelEv.ok ? '' : JSON.stringify(bevelEv)}`);
  if (bevelEv.ok) {
    assert.equal(bevelEv.bodies.length, 2, 'bevel pair should produce 2 meshing 3D bodies');
  }

  // 2. Internal Ring Gear + Pinion presets + 3D meshing assembly (preset 0)
  for (const preset of INTERNAL_RING_PRESETS) {
    const res = evaluateInternalRingPanel(preset.input);
    assert.equal(res.valid, true, `${preset.id} internal ring pair should be valid`);
    assert.ok(res.centerDistanceMM > 10);
  }
  const ringDoc = buildInternalRingStudioDoc(INTERNAL_RING_PRESETS[0].input);
  const ringEv = evaluateDoc(ringDoc, 0);
  assert.equal(ringEv.ok, true, `internal ring 3D pair failed: ${ringEv.ok ? '' : JSON.stringify(ringEv)}`);
  if (ringEv.ok) {
    assert.equal(ringEv.bodies.length, 2, 'internal ring pair should produce 2 meshing 3D bodies');
  }
});
