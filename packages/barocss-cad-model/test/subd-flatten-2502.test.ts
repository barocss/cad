import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { flattenCageSelection, startSession, undoSession } from '../src/subd/cageEdit';

describe('SubD Cage Editor Flatten session (#2502)', () => {
  it('aligns picked vertices to average, origin 0 mm, or custom coordinate with mirror safety and undo', () => {
    const cage = {
      positions: [
        0, 0, 0, 20, 0, 0, 20, 20, 0, 0, 20, 0,
        0, 0, 12, 20, 0, 24, 20, 20, 18, 0, 20, 14,
      ],
      faces: [
        [0, 3, 2, 1],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [1, 2, 6, 5],
        [2, 3, 7, 6],
        [3, 0, 4, 7],
      ],
    };
    const s0 = {
      ...startSession(0, cage),
      mode: 'face' as const,
      sel: { vertices: [], edges: [], faces: [1] },
    };

    // Average Z -> 17
    const sAvg = flattenCageSelection(s0, 'z', 'average');
    for (const v of [4, 5, 6, 7]) assert.equal(sAvg.cage.positions[3 * v + 2], 17);
    assert.equal(sAvg.undo.length, 1);

    // Custom Z = 30
    const sCustom = flattenCageSelection(sAvg, 'z', 'custom', 30);
    for (const v of [4, 5, 6, 7]) assert.equal(sCustom.cage.positions[3 * v + 2], 30);

    // Undo restores Z = 17
    const sUndo = undoSession(sCustom);
    for (const v of [4, 5, 6, 7]) assert.equal(sUndo.cage.positions[3 * v + 2], 17);

    // Origin 0 mm on single vertex selection
    const sSingle = {
      ...startSession(0, cage),
      mode: 'vertex' as const,
      sel: { vertices: [5], edges: [], faces: [] },
    };
    const sZero = flattenCageSelection(sSingle, 'z', 'zero');
    assert.equal(sZero.cage.positions[3 * 5 + 2], 0);
    assert.throws(() => flattenCageSelection(sSingle, 'z', 'average'), /at least 2 vertices/i);

    // Mirror plane refusal across negative X when Mirror X is active
    const sMirrored = {
      ...startSession(0, cage, 'x'),
      mode: 'vertex' as const,
      sel: { vertices: [1, 5], edges: [], faces: [] },
    };
    assert.throws(() => flattenCageSelection(sMirrored, 'x', 'custom', -5), /mirror plane/i);
  });
});
