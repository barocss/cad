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

const CAMERA = { position: [140, -180, 120], target: [0, 0, 12], up: [0, 0, 1] } as const;

function doc(features: CadPartFeature[]): CadPartDocument {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features };
}

test('face-dome projects cleanly to SVG, PNG, and four views', async () => {
  const evaluated = evaluateCadPart(doc([
    { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
    { id: 'cyl', kind: 'extrude', sketch: 'c', height: 16 },
    { id: 'd', kind: 'face-dome', target: 'cyl', face: 'cyl.top', height: 6, shape: 'elliptical', direction: 'convex' },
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
