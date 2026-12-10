import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Plastic -> Openings -> Panel Cutout (Double-D + twin mounting holes)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 36] },
      { id: 'e1', kind: 'extrude', sketch: 's1', height: 6 },
      {
        id: 'pc1',
        kind: 'panel-cutout',
        target: 'e1',
        face: 'e1.top',
        center: [32, 18],
        style: 'double-d',
        diameter: 16,
        flatSpan: 13.5,
        mountHoleDiameter: 3.2,
        mountHoleSpacing: 26,
      },
    ],
  });
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for panel-cutout');
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with panel-cutout');
});
