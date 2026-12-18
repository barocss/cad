import test from 'node:test';
import assert from 'node:assert/strict';

import {
  boundaryFillSolid,
  brepFromPrismatic,
  checkBrep,
  prismaticFromProfile,
} from '../dist/index.js';

test('boundary-fill (#4782): inward cylindrical hole wall keeps valid orientation when sliced by Z planes', () => {
  const bracket = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [64, 0] },
        { kind: 'line', start: [64, 32] },
        { kind: 'line', start: [0, 32] },
      ],
      holes: [[
        { kind: 'arc', start: [20, 16], center: [16, 16], direction: 'ccw' },
        { kind: 'arc', start: [12, 16], center: [16, 16], direction: 'ccw' },
      ]],
      from: 0,
      height: 8,
      tag: 'bracket',
    }),
    { id: 'bracket' },
  );

  const expectedFull = 64 * 32 * 8 - Math.PI * 16 * 8;
  for (const [z, expected] of [
    [0, expectedFull],
    [4, expectedFull / 2],
    [8, expectedFull],
  ]) {
    const res = boundaryFillSolid(
      [
        { kind: 'brep', brep: bracket },
        { kind: 'plane', origin: [0, 0, z], normal: [0, 0, 1], name: `z${z}` },
      ],
      'largest',
      { id: `n4_z${z}` },
    );
    assert.equal(res.strictValid, true);
    assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
    assert.ok(
      Math.abs(res.volume - expected) / expected < 1e-3,
      `z=${z}: expected volume ~${expected.toFixed(2)}, got ${res.volume.toFixed(2)}`,
    );
  }
});
