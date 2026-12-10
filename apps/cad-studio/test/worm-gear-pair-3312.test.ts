import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateWormGearPairPanel,
  WORM_GEAR_PAIR_DEFAULTS,
} from '../src/ui/wormGearPairPanelModel';

describe('wormGearPairPanelModel', () => {
  it('verifies both throated ZA worm wheel and cylindrical ZI worm gear pairs cleanly', () => {
    const throated = evaluateWormGearPairPanel({
      ...WORM_GEAR_PAIR_DEFAULTS,
      mode: 'throated-za',
    });
    assert.equal(throated.valid, true, throated.error);
    assert.equal(throated.interference, false);
    assert.equal(throated.planeCount, 5);
    assert.ok(throated.centerDistanceMM > 30);
    assert.ok(throated.schematicSvg.includes('<svg'));
    assert.ok(!/#\d+/.test(throated.schematicSvg.replace(/#[0-9a-fA-F]{6}\b/g, '')));

    const cylindrical = evaluateWormGearPairPanel({
      ...WORM_GEAR_PAIR_DEFAULTS,
      mode: 'cylindrical-zi',
    });
    assert.equal(cylindrical.valid, true, cylindrical.error);
    assert.equal(cylindrical.planeCount, 3);
    assert.ok(cylindrical.centerDistanceMM > 30);
  });

  it('increases lead angle when worm starts increase from 1 to 2', () => {
    const s1 = evaluateWormGearPairPanel({
      ...WORM_GEAR_PAIR_DEFAULTS,
      wormStarts: 1,
    });
    const s2 = evaluateWormGearPairPanel({
      ...WORM_GEAR_PAIR_DEFAULTS,
      wormStarts: 2,
    });
    assert.equal(s1.valid, true);
    assert.equal(s2.valid, true);
    assert.ok(s2.leadAngleDeg > s1.leadAngleDeg);
  });
});
