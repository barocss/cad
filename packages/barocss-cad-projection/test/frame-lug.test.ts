import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import { registerCadFramesOperations } from '@barocss/cad-frames';
registerCadFramesOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Frames -> Connections -> Mounting Lug (single ear & clevis)', () => {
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
        id: 'clevis',
        kind: 'frame-lug',
        target: 'col',
        face: 'col.end',
        center: [0, 0],
        style: 'clevis',
        width: 22,
        height: 18,
        thickness: 5,
        holeDiameter: 8,
        clevisGap: 12,
        join: false,
      },
    ],
  });
  const breps = res.outputs.map(o => o.brep);
  assert.equal(breps.length, 2);
  for (const b of breps) assert.equal(checkBrep(b, { strict: true }).valid, true);
  const views = projectFourViews(breps);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 500, 'expected non-trivial 4-view SVG with frame mounting lug');
});
