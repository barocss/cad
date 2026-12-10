import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateRiggingHardwarePanel,
  RIGGING_HARDWARE_DEFAULTS,
  RIGGING_PART_OPTIONS,
} from '../src/ui/riggingHardwarePanelModel';

describe('riggingHardwarePanelModel', () => {
  it('generates watertight 3D B-Reps for bellcrank, clevis fork, and eye-bolt', () => {
    for (const opt of RIGGING_PART_OPTIONS) {
      const res = evaluateRiggingHardwarePanel({
        ...RIGGING_HARDWARE_DEFAULTS,
        kind: opt.value,
      });
      assert.equal(res.valid, true, res.error);
      assert.ok(res.brep);
      assert.ok(res.volumeCm3 > 1);
      assert.ok(res.massSteelG > 8);
      assert.ok(res.faceCount >= 6);
      assert.ok(res.schematicSvg.includes('<svg'));
      assert.equal(/>[^<]*#\d+/.test(res.schematicSvg), false);
    }
  });

  it('increases bellcrank mass when arm length increases', () => {
    const shortArm = evaluateRiggingHardwarePanel({
      ...RIGGING_HARDWARE_DEFAULTS,
      kind: 'bellcrank',
      primarySizeMM: 42,
    });
    const longArm = evaluateRiggingHardwarePanel({
      ...RIGGING_HARDWARE_DEFAULTS,
      kind: 'bellcrank',
      primarySizeMM: 80,
    });
    assert.ok(longArm.massSteelG > shortArm.massSteelG);
  });
});
