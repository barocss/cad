import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import { registerCadFramesOperations } from '@barocss/cad-frames';
registerCadFramesOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Frames -> Connections -> Tube Clamp (bolted U-strap saddle bracket)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-50, -30], max: [50, 30] },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: 6 },
      {
        id: 'clamp',
        kind: 'frame-clamp',
        target: 'plate',
        face: 'plate.top',
        center: [0, 0],
        style: 'u-strap',
        tubeDiameter: 20,
        bandWidth: 16,
        thickness: 3,
        earLength: 14,
        boltHoleDiameter: 5.5,
        standoff: 0,
        angle: 0,
        join: true,
      },
    ],
  });
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for frame-clamp');
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with frame tube clamp');
});
