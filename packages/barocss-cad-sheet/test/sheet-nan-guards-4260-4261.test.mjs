import assert from 'node:assert/strict';
import test from 'node:test';
import * as cad from '@barocss/cad';
import {
  buildSheetBendTree,
  exportNestedSheetDxf,
  exportNestedSheetSvg,
  mapFlatPointToFolded,
  mapFoldedPointToFlat,
  registerCadSheetOperations,
} from '../src/index.ts';

registerCadSheetOperations();

test('#4260 & #4261: sheet mapping returns null on NaN coords and nested sheet DXF/SVG reject non-finite dimensions', () => {
  const ev = cad.evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
      { id: 'n1', kind: 'sheet-base', sketch: 'n0', thickness: 2, bendRadius: 2, kFactor: 0.44 },
      { id: 'n2', kind: 'sheet-flange', target: 'n1', edge: 'n1.side0|n1.top', length: 30 },
    ],
  });
  const out = ev.outputs[ev.outputs.length - 1];
  const tree = buildSheetBendTree(out.brep, out.sheet);
  assert.equal(mapFlatPointToFolded(tree, [Number.NaN, 0]), null);
  assert.equal(mapFoldedPointToFlat(tree, 'n1.top', [Number.NaN, 0, 0]), null);
  assert.equal(mapFoldedPointToFlat(tree, 'n2.bend.inner', [0, Number.POSITIVE_INFINITY, 0]), null);

  const badSheet = {
    sheetIndex: 0,
    widthMM: Number.NaN,
    heightMM: 500,
    placedCount: 0,
    utilization: 0,
    totalPierces: 0,
    placements: [],
  };
  assert.throws(() => exportNestedSheetDxf(badSheet), RangeError);
  assert.throws(() => exportNestedSheetSvg(badSheet), RangeError);
});
