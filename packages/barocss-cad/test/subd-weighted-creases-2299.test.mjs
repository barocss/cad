import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, emptyCadPart, checkBrep, massPropertiesOf } from '../dist/index.js';

function makeBoxCage(w, d, h) {
  return {
    positions: [
      0, 0, 0, w, 0, 0, w, d, 0, 0, d, 0,
      0, 0, h, w, 0, h, w, d, h, 0, d, h,
    ],
    faces: [
      [0, 3, 2, 1], [4, 5, 6, 7],
      [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7],
    ],
  };
}

describe('SubD weighted semi-sharp creases in evaluateCadPart (#2299)', () => {
  it('evaluates smooth (0%), semi-sharp (50%), and full sharp (100%) SubD boxes with progressive volume increase', () => {
    const base = makeBoxCage(20, 20, 20);
    const topEdges = [[4, 5], [5, 6], [6, 7], [7, 4]];

    const evalWith = (cage) => {
      const snap = evaluateCadPart({
        ...emptyCadPart(),
        features: [{ id: 's1', kind: 'subd', cage }],
      });
      assert.equal(snap.outputs.length, 1);
      const out = snap.outputs[0];
      assert.equal(checkBrep(out.brep).valid, true);
      return massPropertiesOf(out).volume;
    };

    const smoothVol = evalWith(base);
    const semiVol = evalWith({
      ...base,
      weightedCreases: topEdges.map(edge => ({ edge, sharpness: 1.0 })),
    });
    const sharpVol = evalWith({
      ...base,
      creases: topEdges,
    });

    assert.ok(semiVol > smoothVol + 50, `Semi-sharp volume (${semiVol}) should exceed smooth (${smoothVol})`);
    assert.ok(sharpVol > semiVol + 20, `Sharp volume (${sharpVol}) should exceed semi-sharp (${semiVol})`);
  });

  it('rejects negative or malformed weightedCreases', () => {
    const base = makeBoxCage(20, 20, 20);
    assert.throws(() => evaluateCadPart({
      ...emptyCadPart(),
      features: [{
        id: 's1',
        kind: 'subd',
        cage: { ...base, weightedCreases: [{ edge: [0, 1], sharpness: -1 }] },
      }],
    }));
  });
});
