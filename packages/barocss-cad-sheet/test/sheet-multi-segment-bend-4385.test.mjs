import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, emptyCadPart, checkBrep } from '@barocss/cad';
import { registerCadSheetOperations, flatPatternOf, flatPatternDxf } from '../src/index.ts';

registerCadSheetOperations();

test('#4385 [P1]: flatPatternOf keeps multi-segment coaxial flanges with distinct angles/gaps as separate bends', () => {
  const sheetRes = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 's0', kind: 'sketch', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [0, 0], max: [100, 60] },
      { id: 'base', kind: 'sheet-base', sketch: 's0', thickness: 2, bendRadius: 2, kFactor: 0.44 },
      {
        id: 'fl1',
        kind: 'sheet-flange',
        target: 'base',
        edge: 'base.top|base.side0',
        position: 'bend-outside',
        segments: [
          { from: 0.1, to: 0.4, length: 20, angle: 90 },
          { from: 0.6, to: 0.9, length: 20, angle: 45 },
        ],
      },
    ],
  });

  const out = sheetRes.outputs[0];
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  assert.equal(out.sheet?.bends?.length, 2);

  const fp = flatPatternOf(out);
  assert.equal(fp.bends.length, 2, `expected 2 separate bends, got ${fp.bends.length}`);
  const angles = fp.bends.map(b => Math.round(b.angleDeg)).sort((a, b) => a - b);
  assert.deepEqual(angles, [45, 90]);

  // Neither bend centre line should span across the empty [40, 60] notch
  for (const b of fp.bends) {
    const xs = [b.centre[0][0], b.centre[1][0]].sort((a, c) => a - c);
    assert.ok(xs[1] - xs[0] <= 35, `bend ${b.name} span ${xs[0]}..${xs[1]} should not bridge the empty notch`);
  }

  const dxf = flatPatternDxf(fp);
  assert.ok(dxf.entities.filter(e => /bend/i.test(e.layer ?? '')).length >= 2);
});
