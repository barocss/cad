import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { brepEnclosingBounds, checkBrep, emptyCadPart, evaluateCadPart } from '../dist/index.js';

function evalPart(features) {
  return evaluateCadPart({ ...emptyCadPart(), features }).outputs;
}

describe('reverse-surface (#2438)', () => {
  it('flips face sense on an open sheet and reverses Thicken (Normal) growth direction', () => {
    const base = [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
      { id: 'cyl', kind: 'surface-extrude', sketch: 'sk', distance: 20 },
    ];
    const [origSheet] = evalPart(base);
    const [flipSheet] = evalPart([...base, { id: 'fl', kind: 'reverse-surface', target: 'cyl' }]);

    assert.equal(checkBrep(flipSheet.brep, { strict: true }).valid, true);
    assert.equal(flipSheet.brep.bodies[0].kind, 'sheet');
    assert.equal(flipSheet.reverseSurface?.flippedFaceCount, origSheet.brep.faces.length);
    for (let i = 0; i < origSheet.brep.faces.length; i++) {
      assert.notEqual(flipSheet.brep.faces[i].sense, origSheet.brep.faces[i].sense);
    }

    // Thickening along normal before vs after flip shifts outer radius in opposite directions (outward vs inward)
    const [thOrig] = evalPart([...base, { id: 'th', kind: 'thicken', target: 'cyl', thickness: 2 }]);
    const [thFlip] = evalPart([
      ...base,
      { id: 'fl', kind: 'reverse-surface', target: 'cyl' },
      { id: 'th', kind: 'thicken', target: 'fl', thickness: 2 },
    ]);
    const bOrig = brepEnclosingBounds(thOrig.brep);
    const bFlip = brepEnclosingBounds(thFlip.brep);
    const spanOrig = bOrig.max[0] - bOrig.min[0];
    const spanFlip = bFlip.max[0] - bFlip.min[0];
    assert.ok(
      Math.abs(spanOrig - spanFlip) > 1.5,
      `Thicken after reverse-surface should grow to opposite side (spans ${spanOrig.toFixed(2)} vs ${spanFlip.toFixed(2)})`,
    );
  });

  it('refuses closed solids cleanly', () => {
    assert.throws(() => evalPart([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 10 },
      { id: 'bad', kind: 'reverse-surface', target: 'box' },
    ]), /open sheet surfaces/i);
  });
});
