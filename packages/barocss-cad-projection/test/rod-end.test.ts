import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkBrep,
  evaluateCadPart,
  type CadPartDocument,
  type CadPartFeature,
} from '@barocss/cad';
import { projectGeometry, projectGeometryFourViews, renderPng, renderSvg } from '../src/index.js';

const CAMERA = { position: [140, -180, 120], target: [16, 0, 6], up: [0, 0, 1] } as const;

function doc(features: CadPartFeature[]): CadPartDocument {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features };
}

test('2D projection renders Parts -> Mechanisms -> Rod End (ISO 12240-4 Heim joint)', async () => {
  const evaluated = evaluateCadPart(doc([
    {
      id: 're',
      kind: 'rod-end',
      shankStyle: 'male',
      boreDiameter: 8,
      ballWidth: 12,
      headDiameter: 22,
      headThickness: 9,
      centerToEnd: 42,
      shankDiameter: 8,
      wrenchFlat: 12,
    },
  ]));
  assert.equal(evaluated.outputs.length, 1);
  const out = evaluated.outputs[0];
  const check = checkBrep(out.brep, { strict: true });
  assert.equal(check.valid, true, check.issues.join('; '));

  const items = [{ id: out.id, kind: 'brep' as const, brep: out.brep }];
  const single = projectGeometry(items, {
    camera: CAMERA,
    segmentsPerQuarter: 8,
    fills: [{ item: out.id, color: '#dbeafe' }],
  });
  assert.equal(single.complete, true, 'single projection incomplete');
  const svg = renderSvg(single, { width: 400, height: 320, padding: 20, hiddenLines: false });
  assert.match(svg, /<path /);
  const png = await renderPng(single, { width: 400, height: 320, padding: 20, hiddenLines: false });
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  assert.deepEqual([dv.getUint32(16), dv.getUint32(20)], [400, 320]);

  const four = projectGeometryFourViews(items, { segmentsPerQuarter: 6 });
  assert.equal(four.complete, true, 'four-view projection incomplete');
  assert.equal(four.views.length, 4);
});
