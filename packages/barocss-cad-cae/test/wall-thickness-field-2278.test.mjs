import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeWallThicknessField } from '../src/index.ts';
import { evaluateCadPart, outputOf } from '@barocss/cad';

test('Wall Thickness Field (Ray & Rolling-Sphere): exact 2.5 mm slab, exact 3.0 mm hollow pipe & thin-web / thick-boss detection', () => {
  // 1. Uniform 60 x 40 x 2.5 mm plate
  const slabSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'p', kind: 'extrude', sketch: 's', height: 2.5 },
    ],
  });
  const slab = outputOf(slabSnap, 'p').brep;
  // 1a. Ray-casting method on 60 x 40 x 2.5 mm plate: exact 2.5 mm minimum everywhere (no corner shrinkage)
  const slabRay = analyzeWallThicknessField(slab, { method: 'ray', minWallMM: 2.0 });
  assert.ok(Math.abs(slabRay.globalMinThicknessMM - 2.5) < 0.05, `expected ray min 2.5 mm, got ${slabRay.globalMinThicknessMM}`);
  assert.ok(Math.abs(slabRay.p50ThicknessMM - 2.5) < 0.05);
  assert.equal(slabRay.passedMinWall, true);

  // 1b. Rolling-sphere method: exact 2.5 mm median on broad faces, max <= 2.5 mm (never overestimates like ray on sides!)
  const slabSphere = analyzeWallThicknessField(slab, { method: 'both', minWallMM: 2.0, maxWallMM: 3.0 });
  assert.ok(Math.abs(slabSphere.p50ThicknessMM - 2.5) < 0.05, `expected slab median ~2.5 mm, got ${slabSphere.p50ThicknessMM}`);
  assert.equal(slabSphere.passedMaxWall, true);
  for (const s of slabSphere.samples) {
    assert.ok(s.sphereThicknessMM <= s.rayThicknessMM + 1e-3, 'rolling-sphere diameter must never exceed ray thickness');
  }

  // Tightening minWallMM to 3.0 flags the 2.5 mm slab as thin (>80% thin area)!
  const slabTooThin = analyzeWallThicknessField(slab, { method: 'both', minWallMM: 3.0 });
  assert.equal(slabTooThin.passedMinWall, false);
  assert.ok(slabTooThin.thinAreaPct > 80);

  // 2. Hollow cylindrical pipe: OD = 24 (R=12), ID = 18 (R=9) => exact radial wall = 3.0 mm
  const pipeSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sOut', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 },
      { id: 'out', kind: 'extrude', sketch: 'sOut', height: 30 },
      {
        id: 'sIn',
        kind: 'sketch',
        profile: 'circle',
        plane: { origin: [0, 0, -2], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        center: [0, 0],
        radius: 9,
      },
      { id: 'inn', kind: 'extrude', sketch: 'sIn', height: 34 },
      { id: 'pipe', kind: 'difference', target: 'out', tool: 'inn' },
    ],
  });
  const pipe = outputOf(pipeSnap, 'pipe').brep;
  const pipeReport = analyzeWallThicknessField(pipe, { method: 'both', minWallMM: 2.5, maxWallMM: 3.5 });
  assert.ok(
    Math.abs(pipeReport.p50ThicknessMM - 3.0) < 0.15,
    `hollow pipe median wall should be ~3.0 mm, got ${pipeReport.p50ThicknessMM}`,
  );
  assert.equal(pipeReport.passedMaxWall, true);
  assert.ok(pipeReport.thinAreaPct < 15, `expected low edge-only thin area %, got ${pipeReport.thinAreaPct}`);
  const pipeRay = analyzeWallThicknessField(pipe, { method: 'ray', minWallMM: 2.5 });
  assert.equal(pipeRay.passedMinWall, true);

  // 3. Stepped plate with BOTH a 1.0 mm thin pocket web AND a 12.0 mm thick solid section!
  const stepSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sBase', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 30] },
      { id: 'base', kind: 'extrude', sketch: 'sBase', height: 12 },
      {
        id: 'sPocket',
        kind: 'sketch',
        profile: 'rectangle',
        plane: { origin: [0, 0, 1], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        min: [4, 4],
        max: [24, 26],
      },
      { id: 'pTool', kind: 'extrude', sketch: 'sPocket', height: 15 },
      { id: 'part', kind: 'difference', target: 'base', tool: 'pTool' },
    ],
  });
  const stepped = outputOf(stepSnap, 'part').brep;
  const stepReport = analyzeWallThicknessField(stepped, {
    method: 'rolling-sphere',
    minWallMM: 1.5,
    maxWallMM: 6.0,
  });
  assert.equal(stepReport.passedMinWall, false, '1.0 mm pocket floor must fail minWallMM=1.5');
  assert.equal(stepReport.passedMaxWall, false, '12.0 mm thick block must fail maxWallMM=6.0');
  assert.ok(Math.abs(stepReport.globalMinThicknessMM - 1.0) < 0.1, `expected min ~1.0 mm, got ${stepReport.globalMinThicknessMM}`);
  assert.ok(stepReport.globalMaxThicknessMM >= 11.5, `expected max ~12.0 mm, got ${stepReport.globalMaxThicknessMM}`);
  assert.ok(stepReport.thinnestPoint !== null && stepReport.thickestPoint !== null);
});
