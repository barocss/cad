import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, type CadPartDocument } from '@barocss/cad';
import { projectGeometry, renderPng, renderSvg, type ProjectionItem } from '../src/index.js';

const CAMERA = { position: [140, -180, 120], target: [0, 0, 30], up: [0, 0, 1] } as const;

test('project-curve onto cylinder wall with associative sweep-curve projects cleanly to 2D SVG/PNG', async () => {
  const doc: CadPartDocument = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'c0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 25 },
      { id: 'cyl', kind: 'extrude', sketch: 'c0', height: 60 },
      {
        id: 'proj',
        kind: 'project-curve',
        target: 'cyl',
        faces: ['cyl.side0'],
        curves: [{
          degree: 3,
          knots: [0, 0, 0, 0, 1, 1, 1, 1],
          controlPoints: [[-16, -45, 10], [-6, -45, 42], [6, -45, 18], [16, -45, 50]],
          weights: [1, 1, 1, 1],
        }],
        mode: 'along-direction',
        direction: [0, 1, 0],
      },
      { id: 'p0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 2.2 },
      { id: 'pipe', kind: 'sweep-curve', sketch: 'p0', pathCurve: 'proj/0' },
    ],
  };

  const snap = evaluateCadPart(doc);
  assert.equal(snap.outputs.length, 2);
  assert.equal(snap.curves?.length, 1);
  assert.ok(snap.curves![0].report.maxSurfaceErrorMM <= 1e-4);

  const items: ProjectionItem[] = snap.outputs.map(output => {
    assert.equal(checkBrep(output.brep, { strict: true }).valid, true);
    return { id: output.id, kind: 'brep', brep: output.brep };
  });
  const projected = projectGeometry(items, { camera: CAMERA, segmentsPerQuarter: 12 });
  assert.equal(projected.complete, true);
  assert.ok(projected.coverage.every(c => c.status === 'projected'));

  const renderOptions = { width: 640, height: 480, padding: 32, hiddenLines: false };
  const svg = renderSvg(projected, renderOptions);
  assert.ok(svg.includes('<svg') && svg.includes('</svg>'));
  const png = await renderPng(projected, renderOptions);
  assert.ok(png.byteLength > 200);
});
