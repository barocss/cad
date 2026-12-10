import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkBrep, emptyCadPart, evaluateCadPart } from '@barocss/cad';
import { flatPatternOf, registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

function evalPart(features) {
  return evaluateCadPart({ ...emptyCadPart(), features });
}

describe('sheet-bend (#2411)', () => {
  it('folds a flat sheet plate at an interior bend line while preserving exact original flat-pattern blank length (Up & Down)', () => {
    const baseFeatures = [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
      { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.4 },
    ];
    // 1. Bend UP at 90°, distance = 25 mm from +X edge (plate.side1|plate.top)
    const upRes = evalPart([
      ...baseFeatures,
      { id: 'b1', kind: 'sheet-bend', target: 'plate', edge: 'plate.side1|plate.top', distance: 25, angle: 90 },
    ]);
    const upOut = upRes.outputs[0];
    assert.equal(checkBrep(upOut.brep, { strict: true }).valid, true);
    assert.equal(upOut.sheet?.bends.length, 1);
    assert.equal(upOut.sheet?.bends[0].angle, 90);

    const upFlat = flatPatternOf(upOut);
    assert.equal(upFlat.bends.length, 1);
    assert.equal(upFlat.bends[0].direction, 'up');
    const flatW = upFlat.box.max[0] - upFlat.box.min[0];
    const flatH = upFlat.box.max[1] - upFlat.box.min[1];
    const dims = [flatW, flatH].sort((a, b) => a - b);
    assert.ok(Math.abs(dims[0] - 50) < 1e-6, `flat width should remain 50 mm (got ${dims[0]})`);
    assert.ok(Math.abs(dims[1] - 80) < 1e-6, `flat length should remain EXACTLY 80 mm (got ${dims[1]})`);

    // 2. Bend DOWN (flip: true) at 60°, distance = 30 mm
    const dnRes = evalPart([
      ...baseFeatures,
      { id: 'b2', kind: 'sheet-bend', target: 'plate', edge: 'plate.side1|plate.top', distance: 30, angle: 60, flip: true },
    ]);
    const dnOut = dnRes.outputs[0];
    assert.equal(checkBrep(dnOut.brep, { strict: true }).valid, true);
    const dnFlat = flatPatternOf(dnOut);
    assert.equal(dnFlat.bends.length, 1);
    assert.equal(dnFlat.bends[0].direction, 'down');
    assert.ok(Math.abs(dnFlat.bends[0].angle - 60) < 1e-6);
    const dnDims = [dnFlat.box.max[0] - dnFlat.box.min[0], dnFlat.box.max[1] - dnFlat.box.min[1]].sort((a, b) => a - b);
    assert.ok(Math.abs(dnDims[0] - 50) < 1e-6);
    assert.ok(Math.abs(dnDims[1] - 80) < 1e-6);
  });

  it('preserves holes on the fixed side of the plate cleanly', () => {
    const res = evalPart([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
      { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.4 },
      { id: 'h1', kind: 'hole', target: 'plate', face: 'plate.top', center: [20, 25], radius: 5 },
      { id: 'b1', kind: 'sheet-bend', target: 'h1', edge: 'plate.side1|plate.top', distance: 25, angle: 90 },
    ]);
    const out = res.outputs[0];
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    const flat = flatPatternOf(out);
    assert.equal(flat.bends.length, 1);
    assert.equal(flat.loops.length, 2, 'flat pattern should preserve the circular hole on the fixed side');
  });

  it('refuses distance smaller than bend allowance or reaching past the plate', () => {
    const baseFeatures = [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
      { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.4 },
    ];
    assert.throws(() => evalPart([
      ...baseFeatures,
      { id: 'bShort', kind: 'sheet-bend', target: 'plate', edge: 'plate.side1|plate.top', distance: 3, angle: 90 },
    ]), /BEND_DOES_NOT_FIT/);
    assert.throws(() => evalPart([
      ...baseFeatures,
      { id: 'bPast', kind: 'sheet-bend', target: 'plate', edge: 'plate.side1|plate.top', distance: 85, angle: 90 },
    ]), /BEND_DOES_NOT_FIT/);
  });
});
