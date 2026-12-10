import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Solid -> Modify -> Knurl diamond knurled knob', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 },
      { id: 'knob', kind: 'extrude', sketch: 'sk', height: 16 },
      {
        id: 'kn1',
        kind: 'face-knurl',
        target: 'knob',
        face: 'knob.side0',
        pattern: 'diamond',
        mode: 'raised',
        count: 16,
        depth: 0.65,
        startOffset: 1.5,
      },
    ],
  });
  const out = res.outputs.find(o => o.id === 'kn1');
  assert.ok(out, 'expected kn1 output');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  const views = projectFourViews([out.brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 300, 'expected non-trivial 4-view SVG for knurled cylinder');
});
