import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Plastic -> Openings -> Cable Grommet (recessed flange + raised collar)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [-35, -25], max: [35, 25] },
      { id: 'plate', kind: 'extrude', sketch: 's1', height: 6 },
      {
        id: 'cg1',
        kind: 'cable-grommet',
        target: 'plate',
        face: 'plate.top',
        center: [0, 0],
        style: 'round',
        boreDiameter: 10,
        flangeDiameter: 20,
        flangeDepth: 1.5,
        collarHeight: 6,
        collarWall: 2.2,
      },
    ],
  });
  const brep = res.outputs[0]?.brep;
  assert.ok(brep, 'expected exact B-Rep for cable-grommet');
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  const views = projectFourViews([brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with cable-grommet');
});
