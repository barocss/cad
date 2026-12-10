import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import { registerCadSheetOperations } from '@barocss/cad-sheet';
registerCadSheetOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Sheet -> Bend -> Lofted Flange square-to-round transition', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'skBase',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        profile: 'rectangle',
        min: [-30, -30],
        max: [30, 30],
      },
      {
        id: 'skTop',
        kind: 'sketch',
        plane: { origin: [0, 0, 45], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        profile: 'circle',
        center: [0, 0],
        radius: 18,
      },
      {
        id: 'hopper',
        kind: 'sheet-lofted-flange',
        sketchA: 'skBase',
        sketchB: 'skTop',
        thickness: 2,
        bendRadius: 2,
        kFactor: 0.44,
        forming: 'bent',
        facetsPerQuarter: 3,
        side: 'outside',
        seamGap: 1.5,
      },
    ],
  });
  const out = res.outputs.find(o => o.id === 'hopper');
  assert.ok(out, 'expected hopper output');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  const views = projectFourViews([out.brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 300, 'expected non-trivial 4-view SVG for sheet lofted flange');
});
