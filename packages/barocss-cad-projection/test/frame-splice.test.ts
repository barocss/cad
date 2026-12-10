import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import { registerCadFramesOperations } from '@barocss/cad-frames';
registerCadFramesOperations();
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkBrep,
  evaluateCadPart,
  type CadPartDocument,
  type CadPartFeature,
} from '@barocss/cad';
import { projectGeometry, projectGeometryFourViews, renderPng, renderSvg } from '../src/index.js';

const CAMERA = { position: [240, -300, 220], target: [0, 0, 35], up: [0, 0, 1] } as const;

function doc(features: CadPartFeature[]): CadPartDocument {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features };
}

test('frame-splice projects cleanly to SVG, PNG, and four views', async () => {
  const evaluated = evaluateCadPart(doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-100, -25], max: [100, 25] },
    { id: 'beam', kind: 'extrude', sketch: 'sk', height: 50 },
    {
      id: 'sp',
      kind: 'frame-splice',
      target: 'beam',
      face: 'beam.top',
      center: [0, 0],
      length: 120,
      width: 44,
      thickness: 6,
      chamfer: 4,
      boltDiameter: 8.4,
      boltsPerSide: 2,
      boltRows: 2,
      seamSpan: 32,
      boltPitch: 24,
      rowGauge: 24,
      join: false,
    },
  ]));
  assert.equal(evaluated.outputs.length, 2);
  const items = evaluated.outputs.map(out => {
    const check = checkBrep(out.brep, { strict: true });
    assert.equal(check.valid, true, `${out.id}: ${check.issues.join('; ')}`);
    return { id: out.id, kind: 'brep' as const, brep: out.brep };
  });

  const single = projectGeometry(items, {
    camera: CAMERA,
    segmentsPerQuarter: 8,
    fills: items.map(item => ({ item: item.id, color: '#dbeafe' })),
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
