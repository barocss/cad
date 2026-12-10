import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BRAKE_ENCLOSURE_PRESETS,
  evaluatePressBrakePanel,
} from '../src/ui/pressBrakeSeqPanelModel';

test('Press Brake Bend Sequence & K-Factor Simulator (#3170): detects punch clashes & computes variable K-factor', () => {
  for (const p of BRAKE_ENCLOSURE_PRESETS) {
    const res = evaluatePressBrakePanel({
      presetId: p.id,
      orderId: 'short-first',
      material: p.material,
      process: p.process,
      thicknessMM: p.thicknessMM,
      bendRadiusMM: p.bendRadiusMM,
      bendAngleDeg: p.bendAngleDeg,
      punchHeightMM: p.tooling.punchHeightMM,
      punchBodyWidthMM: p.tooling.punchBodyWidthMM,
      gooseneckReliefMM: p.tooling.gooseneckReliefMM,
    });
    assert.ok(res.kLookup.kFactor > 0.25 && res.kLookup.kFactor <= 0.5);
    assert.ok(res.kLookup.bendAllowanceMM > 0);
    assert.ok(res.kLookup.bendDeductionMM > 0);
    assert.equal(res.simulation.steps.length, 4);
    assert.equal(res.simulation.recommendedOrder.length, 4);
  }

  // Narrow rail channel with wide straight punch (0 relief) traps opposing wall -> collision detected!
  const narrow = BRAKE_ENCLOSURE_PRESETS[1];
  const clash = evaluatePressBrakePanel({
    presetId: narrow.id,
    orderId: 'long-first',
    material: narrow.material,
    process: narrow.process,
    thicknessMM: narrow.thicknessMM,
    bendRadiusMM: narrow.bendRadiusMM,
    bendAngleDeg: narrow.bendAngleDeg,
    punchHeightMM: narrow.tooling.punchHeightMM,
    punchBodyWidthMM: 55,
    gooseneckReliefMM: 0,
  });
  assert.equal(clash.simulation.collisionFree, false);
  assert.ok(clash.simulation.minClearanceMM < 0);
});
