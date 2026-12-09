import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { flattenVertices, subdBrep } from '../dist/index.js';

describe('SubD flattenVertices (#2502)', () => {
  it('flattens selected vertices to their mean coordinate or an explicit X/Y/Z plane', () => {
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

    // 1. Average Z of top 4 vertices: (12 + 24 + 18 + 14) / 4 = 17
    const avg = flattenVertices(cage, [4, 5, 6, 7], 'z');
    assert.equal(avg.coordinate, 17);
    assert.equal(avg.movedCount, 4);
    for (const v of [4, 5, 6, 7]) {
      assert.equal(avg.cage.positions[3 * v + 2], 17);
    }
    // Bottom vertices untouched
    assert.equal(avg.cage.positions[2], 0);
    // Exact SubD B-rep builds cleanly
    const brep = subdBrep(avg.cage);
    assert.ok(brep.faces.length > 0);

    // 2. Explicit coordinate X = 25 on right-side vertices [1, 2, 5, 6]
    const exp = flattenVertices(avg.cage, [1, 2, 5, 6], 'x', 25);
    assert.equal(exp.coordinate, 25);
    assert.equal(exp.movedCount, 4);
    for (const v of [1, 2, 5, 6]) {
      assert.equal(exp.cage.positions[3 * v], 25);
    }
  });
});
