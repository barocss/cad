import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, emptyCadPart, checkBrep } from '@barocss/cad';
import { flatPatternOf, bendAllowance, registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

function makePlateWithHem(hemProps) {
  const snap = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'p1', kind: 'sheet-base', sketch: 's1', thickness: 1.5, bendRadius: 1.5, kFactor: 0.5 },
      { id: 'h1', kind: 'sheet-hem', target: 'p1', edge: 'p1.side1|p1.top', ...hemProps },
    ],
  });
  assert.equal(snap.outputs.length, 1);
  return snap.outputs[0];
}

describe('Sheet Metal Hem (Open, Closed, Teardrop, Rolled) + Flat Pattern (#2306)', () => {
  it('builds Open 180° hem and unfolds exact flat pattern length with K-factor bend allowance', () => {
    const out = makePlateWithHem({ hemType: 'open', length: 10, gap: 2 });
    assert.equal(checkBrep(out.brep).valid, true);
    assert.equal(out.sheet.bends.length, 1);
    assert.equal(Math.round(out.sheet.bends[0].angle), 180);

    const flat = flatPatternOf(out);
    const expectedBA = bendAllowance(Math.PI, 1.0, 1.5, 0.5);
    const expectedWidth = 60 + expectedBA + 10;
    const flatW = Math.max(flat.box.max[0], flat.box.max[1]);
    assert.ok(Math.abs(flatW - expectedWidth) < 0.05, `Expected flat width ${expectedWidth.toFixed(3)}, got ${flatW.toFixed(3)}`);
    assert.equal(flat.bends.length, 1);
    assert.ok(Math.abs(flat.bends[0].angle - 180) < 0.1, `Expected flat bend angle 180°, got ${flat.bends[0].angle}`);
  });

  it('builds Closed tight 180° hem and unfolds cleanly', () => {
    const out = makePlateWithHem({ hemType: 'closed', length: 8 });
    assert.equal(checkBrep(out.brep).valid, true);
    const flat = flatPatternOf(out);
    assert.equal(flat.bends.length, 1);
    assert.ok(Math.abs(flat.bends[0].angle - 180) < 0.1);
  });

  it('builds Teardrop 220° hem and unfolds cleanly', () => {
    const out = makePlateWithHem({ hemType: 'teardrop', radius: 2, angle: 220, length: 2 });
    assert.equal(checkBrep(out.brep).valid, true);
    const flat = flatPatternOf(out);
    assert.equal(flat.bends.length, 1);
    assert.ok(Math.abs(flat.bends[0].angle - 220) < 0.1, `Expected 220° flat bend, got ${flat.bends[0].angle}`);
  });

  it('builds Rolled 250° hem and unfolds cleanly', () => {
    const out = makePlateWithHem({ hemType: 'rolled', radius: 2.5, angle: 250 });
    assert.equal(checkBrep(out.brep).valid, true);
    const flat = flatPatternOf(out);
    assert.equal(flat.bends.length, 1);
    assert.ok(Math.abs(flat.bends[0].angle - 250) < 0.1, `Expected 250° flat bend, got ${flat.bends[0].angle}`);
  });
});
