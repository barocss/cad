import test from 'node:test';
import assert from 'node:assert/strict';
import { booleanAnalytic, evaluateCadPart, exportStep } from '../dist/index.js';
import {
  evaluateSdfSmoothBlendRescue,
  sdfAxisAlignedBox,
  sdfPolynomialSmoothMin,
} from '../dist/blend/sdf-smooth-blend-rescue.js';

function makeBox(id, minX, minY, maxX, maxY, z0, h) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'rectangle', min: [minX, minY], max: [maxX, maxY] },
      { id, kind: 'extrude', sketch: `${id}_sk`, from: z0, height: h },
    ],
  }).outputs[0].brep;
}

test('SDF smooth-blend rescue prototype evaluates cross-junction limit-ratio refusal metrics (#4603)', () => {
  const barA = makeBox('a', -15, -5, 15, 5, 0, 10);
  const barB = makeBox('b', -5, -15, 5, 15, 0, 10);
  const crossBrep = booleanAnalytic(barA, barB, 'union');

  const dA = sdfAxisAlignedBox([-15, -5, 0], [15, 5, 10]);
  const dB = sdfAxisAlignedBox([-5, -15, 0], [5, 15, 10]);

  const result = evaluateSdfSmoothBlendRescue({
    caseId: 'cross-junction-mixed-v4',
    sourceBrep: crossBrep,
    refusalCode: 'PARAMETER',
    radiusMm: 2.5,
    blendSdf: (x, y, z) => sdfPolynomialSmoothMin(dA(x, y, z), dB(x, y, z), 2.5),
    bounds: { min: [-18, -18, -3], max: [18, 18, 13] },
    cellSizeMm: 2.0,
    exportStep: (brep, name) => exportStep([brep], { name, validationProperties: false }),
  });

  assert.equal(result.caseId, 'cross-junction-mixed-v4');
  assert.equal(result.refusalCode, 'PARAMETER');
  assert.equal(result.ok, true);
  assert.equal(result.metrics.strictValid, true);
  assert.equal(result.metrics.strictIssueCount, 0);
  assert.equal(result.metrics.stepExportOk, true);
  assert.ok(result.metrics.restoredFaceCount !== null && result.metrics.restoredFaceCount > 100);
  assert.ok(result.metrics.maxSdfZeroErrorMm > 0.1 && result.metrics.maxSdfZeroErrorMm < 2.0);
  assert.ok(result.metrics.meanNormalErrorDeg > 1.0);
});
