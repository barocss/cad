import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateCadPart,
  type CadPartDocument,
  type CadPartFeature,
} from '@barocss/cad';
import { projectGeometry, projectGeometryFourViews, renderSvg } from '../src/index.js';

const CAMERA = { position: [140, -180, 120], target: [20, 15, 8], up: [0, 0, 1] } as const;

function doc(features: CadPartFeature[]): CadPartDocument {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features };
}

test('defeature, dome, and split-line project cleanly to four views', () => {
  const cases: readonly { readonly name: string; readonly features: CadPartFeature[] }[] = [
    {
      name: 'defeature',
      features: [
        { id: 'baseSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
        { id: 'block', kind: 'extrude', sketch: 'baseSk', height: 12 },
        { id: 'h', kind: 'hole', target: 'block', face: 'block.top', center: [20, 15], radius: 2, through: true },
        { id: 'df', kind: 'defeature', target: 'h', removeHoles: { maxDiameter: 6 } },
      ],
    },
    {
      name: 'dome',
      features: [
        { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
        { id: 'cyl', kind: 'extrude', sketch: 'c', height: 16 },
        { id: 'd', kind: 'dome', target: 'cyl', face: 'cyl.top', height: 5, shape: 'elliptical', direction: 'convex' },
      ],
    },
    {
      name: 'split-line',
      features: [
        { id: 'baseSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
        { id: 'block', kind: 'extrude', sketch: 'baseSk', height: 12 },
        {
          id: 'sl',
          kind: 'split-line',
          target: 'block',
          faces: ['block.top'],
          mode: 'intersection',
          plane: { origin: [20, 0, 0], normal: [1, 0, 0] },
        },
      ],
    },
  ];

  for (const tc of cases) {
    const evaluated = evaluateCadPart(doc(tc.features));
    assert.equal(evaluated.outputs.length, 1, `${tc.name}: expected 1 output`);
    const out = evaluated.outputs[0];
    const items = [{ id: out.id, kind: 'brep' as const, brep: out.brep }];
    const single = projectGeometry(items, { camera: CAMERA, segmentsPerQuarter: 8 });
    assert.equal(single.complete, true, `${tc.name}: single projection incomplete`);
    const svg = renderSvg(single, { width: 320, height: 240, padding: 16, hiddenLines: false });
    assert.match(svg, /<path /, `${tc.name}: expected SVG path output`);
    const four = projectGeometryFourViews(items, { segmentsPerQuarter: 6 });
    assert.equal(four.complete, true, `${tc.name}: four-view projection incomplete`);
    assert.equal(four.views.length, 4, `${tc.name}: expected 4 views`);
  }
});
