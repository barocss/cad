import { registerCadFramesOperations } from '@barocss/cad-frames';
registerCadFramesOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Frames -> Connections -> Corner Bracket (twin-side 90° gusseted L-bracket)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'cb1',
        kind: 'frame-corner-bracket',
        gussetStyle: 'twin-side',
        legLength: 40,
        legHeight: 40,
        width: 36,
        wallThickness: 6,
        gussetThickness: 5,
        boltDiameter: 8.5,
        slotLength: 6,
        holesPerLeg: 1,
      },
    ],
  });
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for frame-corner-bracket');
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with frame-corner-bracket');
});
