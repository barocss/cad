import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, emptyCadPart, checkBrep } from '@barocss/cad';
import {
  registerCadSheetOperations,
  flatPatternOf,
  flatPattern,
  applyFlatCutToFoldedSheet,
} from '../src/index.ts';

registerCadSheetOperations();

test('#4330: applyFlatCutToFoldedSheet across bend with circle and diamond cuts unfolds cleanly via flatPattern', () => {
  const out = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
      { id: 'p1', kind: 'sheet-base', sketch: 's1', thickness: 2, bendRadius: 2, kFactor: 0.44 },
      { id: 'fl1', kind: 'sheet-flange', target: 'p1', edge: 'p1.side1|p1.top', length: 40, angle: 90 },
    ],
  }).outputs[0];

  const fp = flatPatternOf(out);
  const b0 = fp.bends[0];
  const mid: [number, number] = [
    (b0.centre[0][0] + b0.centre[1][0]) / 2,
    (b0.centre[0][1] + b0.centre[1][1]) / 2,
  ];

  // 1. Circular cut crossing the bend line
  const cutCircle = applyFlatCutToFoldedSheet({
    brep: out.brep,
    sheet: out.sheet!,
    id: 'cut_circle',
    cut: { kind: 'circle', center: mid, radius: 8 },
  });
  assert.equal(cutCircle.valid, true);
  assert.equal(cutCircle.spansBend, true);
  assert.equal(checkBrep(cutCircle.brep, { strict: true }).valid, true);

  const fpCircle = flatPattern(cutCircle.brep, { thickness: 2, kFactor: 0.44 });
  assert.ok(fpCircle.area > 0 && fpCircle.area < fp.area);
  assert.ok(fpCircle.loops.some((l) => !l.outer), 'circular bend cut must produce an internal loop in flat pattern');

  // 2. Diamond polygon cut crossing the bend line
  const cutDiamond = applyFlatCutToFoldedSheet({
    brep: out.brep,
    sheet: out.sheet!,
    id: 'cut_diamond',
    cut: {
      kind: 'polygon',
      points: [
        [mid[0] - 8, mid[1]],
        [mid[0], mid[1] - 8],
        [mid[0] + 8, mid[1]],
        [mid[0], mid[1] + 8],
      ],
    },
  });
  assert.equal(cutDiamond.valid, true);
  assert.equal(cutDiamond.spansBend, true);
  assert.equal(checkBrep(cutDiamond.brep, { strict: true }).valid, true);

  const fpDiamond = flatPattern(cutDiamond.brep, { thickness: 2, kFactor: 0.44 });
  assert.ok(fpDiamond.area > 0 && fpDiamond.area < fp.area);
});
