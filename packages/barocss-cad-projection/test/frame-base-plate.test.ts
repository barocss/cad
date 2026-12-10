import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import { registerCadFramesOperations } from '@barocss/cad-frames';
registerCadFramesOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Frames -> Connections -> Base Plate bolted structural foot', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'col',
        kind: 'frame-member',
        start: [0, 0, 0],
        end: [0, 0, 120],
        section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 4 },
      },
      {
        id: 'foot',
        kind: 'frame-base-plate',
        target: 'col',
        face: 'col.start',
        center: [0, 0],
        width: 90,
        length: 90,
        thickness: 8,
        cornerRadius: 6,
        boltPattern: '4-bolt',
        boltHoleDiameter: 10,
        boltMargin: 14,
        join: false,
      },
    ],
  });
  assert.equal(res.outputs.length, 2);
  for (const o of res.outputs) {
    assert.equal(checkBrep(o.brep, { strict: true }).valid, true);
  }
  const views = projectFourViews(res.outputs.map(o => o.brep));
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with structural base plate');
});
