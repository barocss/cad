import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Plastic -> Enclosure -> Crush Rib boss bore', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: 10,
        holes: [[{ kind: 'arc', start: [6, 0], center: [0, 0], direction: 'ccw' }]],
      },
      { id: 'boss', kind: 'extrude', sketch: 'sk', height: 16 },
      {
        id: 'cr1',
        kind: 'crush-rib',
        target: 'boss',
        face: 'boss.hole0.side0',
        count: 3,
        profile: 'pointed',
        height: 0.6,
        width: 1.4,
        leadIn: 1.5,
      },
    ],
  });
  const out = res.outputs.find(o => o.id === 'cr1');
  assert.ok(out, 'expected cr1 output');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  const views = projectFourViews([out.brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 300, 'expected non-trivial 4-view SVG for crush rib bore');
});
