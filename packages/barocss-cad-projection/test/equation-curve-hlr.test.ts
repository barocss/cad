import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, type CadPartDocument } from '@barocss/cad';
import { projectGeometry, renderSvg, type ProjectionItem } from '../src/index.js';

const CAMERA = { position: [120, -140, 110], target: [0, 0, 5], up: [0, 0, 1] } as const;

test('extruded equation-curve profile solid projects cleanly through HLR with visible curved edges', () => {
  const doc: CadPartDocument = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'cam',
        kind: 'sketch',
        profile: 'equation-curve',
        mode: 'parametric',
        xExpr: '20 * cos(t) + 3 * cos(3 * t)',
        yExpr: '20 * sin(t) + 3 * sin(3 * t)',
        tMin: 0,
        tMax: 2 * Math.PI,
        rangeUnit: 'rad',
        samples: 48,
        close: 'none',
      },
      { id: 'pad', kind: 'extrude', sketch: 'cam', height: 10 },
    ],
  };

  const snap = evaluateCadPart(doc);
  assert.equal(snap.outputs.length, 1);
  assert.equal(checkBrep(snap.outputs[0].brep).valid, true);

  const items: ProjectionItem[] = [{ id: snap.outputs[0].id, kind: 'brep', brep: snap.outputs[0].brep }];
  const projected = projectGeometry(items, { camera: CAMERA, segmentsPerQuarter: 12 });
  assert.equal(projected.complete, true);
  assert.ok(projected.coverage.every(c => c.status === 'projected'));

  const svg = renderSvg(projected, { width: 640, height: 480, padding: 32, hiddenLines: true });
  assert.ok(svg.includes('<svg') && svg.includes('<path'));
});
