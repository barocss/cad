import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, type CadPartDocument } from '@barocss/cad';
import { projectGeometry, renderPng, renderSvg, type ProjectionItem } from '../src/index.js';

const CAMERA = { position: [90, -110, 95], target: [0, 0, 12], up: [0, 0, 1] } as const;

test('surface-emboss on sphere and loft projects cleanly to 2D SVG/PNG', async () => {
  const doc: CadPartDocument = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'c0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 22 },
      { id: 'c1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 28 },
      { id: 'c2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 18 },
      {
        id: 'housing',
        kind: 'loft',
        sections: [
          { sketch: 'c0', z: 0 },
          { sketch: 'c1', z: 20 },
          { sketch: 'c2', z: 40 },
        ],
        smooth: true,
      },
      {
        id: 'badgeSk',
        kind: 'sketch',
        profile: 'rectangle',
        min: [-7, 12],
        max: [7, 28],
        plane: { origin: [0, -40, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      },
      {
        id: 'emb',
        kind: 'surface-emboss',
        target: 'housing',
        faces: ['housing.side0', 'housing.side1', 'housing.side2', 'housing.side3'],
        sketch: 'badgeSk',
        mode: 'emboss',
        depth: 2.5,
        projection: 'along-direction',
        direction: [0, 1, 0],
      },
    ],
  };

  const snap = evaluateCadPart(doc);
  const embOut = snap.outputs.find(o => o.id === 'emb');
  assert.ok(embOut);
  assert.equal(checkBrep(embOut.brep, { strict: true }).valid, true);

  const items: ProjectionItem[] = [{ id: embOut.id, kind: 'brep', brep: embOut.brep }];
  const projected = projectGeometry(items, { camera: CAMERA, segmentsPerQuarter: 12 });
  assert.equal(projected.complete, true);
  assert.ok(projected.coverage.every(c => c.status === 'projected'));

  const renderOptions = { width: 640, height: 480, padding: 32, hiddenLines: false };
  const svg = renderSvg(projected, renderOptions);
  assert.ok(svg.includes('<svg') && svg.includes('</svg>'));
  const png = await renderPng(projected, renderOptions);
  assert.ok(png.byteLength > 200);
});
