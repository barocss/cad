import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, outputOf } from '@barocss/cad';
import {
  bendAllowance,
  buildSheetConvert,
  flatPattern,
  recognizeSheetBends,
  registerCadSheetOperations,
} from '../src/index.ts';

registerCadSheetOperations();

function buildMixedRadiusBracket() {
  // Base 2 mm plate (100 × 50 mm) with two 90° flanges using DIFFERENT inner bend radii:
  //   - Left flange (side3): R1 = 2.0 mm
  //   - Right flange (side1): R2 = 5.0 mm
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 50] },
      { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
      { id: 'fl_tight', kind: 'sheet-flange', target: 'base', edge: 'base.side3|base.top', length: 24, angle: 90, bendRadius: 2 },
      { id: 'fl_wide', kind: 'sheet-flange', target: 'fl_tight', edge: 'base.side1|base.top', length: 28, angle: 90, bendRadius: 5 },
    ],
  });
  const out = outputOf(res, 'fl_wide');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  return out;
}

test('recognizeSheetBends and buildSheetConvert preserve mixed per-bend inner radii from raw solid B-rep (#30717)', () => {
  const bracket = buildMixedRadiusBracket();
  assert.equal(bracket.sheet.bends.length, 2);

  // Strip existing sheet metadata to simulate converting an imported STEP / solid bracket
  // with a rule default bendRadius (3.5 mm) that differs from BOTH actual bends (2.0 mm & 5.0 mm)!
  const converted = buildSheetConvert({
    targetBrep: bracket.brep,
    existingSheet: undefined,
    faceName: 'base.top',
    bendRadius: 3.5,
    rules: { kFactor: 0.44 },
    fail: (code, msg) => {
      throw new Error(`[${code}] ${msg}`);
    },
  });

  assert.equal(converted.detectedThickness, 2);
  assert.equal(converted.sheet.bendRadius, 3.5);
  assert.equal(converted.sheet.bends.length, 2, 'must recognize both coaxial cylindrical bends');

  const radii = converted.sheet.bends.map(b => b.radius).sort((a, b) => a - b);
  assert.ok(Math.abs(radii[0] - 2.0) < 1e-4, `expected tight bend radius 2.0 mm preserved, got ${radii[0]}`);
  assert.ok(Math.abs(radii[1] - 5.0) < 1e-4, `expected wide bend radius 5.0 mm preserved, got ${radii[1]}`);

  for (const bend of converted.sheet.bends) {
    assert.ok(Math.abs(bend.angle - 90) < 1e-3, `expected 90° bend, got ${bend.angle}`);
    const expectedBa = bendAllowance(Math.PI / 2, bend.radius, 2, 0.44);
    assert.ok(Math.abs(bend.allowance - expectedBa) < 1e-4, `bend allowance must use bend's own radius ${bend.radius}`);
  }

  // Direct recognizeSheetBends agrees identically
  const direct = recognizeSheetBends(bracket.brep, 2, { kFactor: 0.44 });
  assert.deepEqual(
    direct.map(b => b.radius).sort((a, b) => a - b),
    radii,
  );

  // Flat pattern unfolds cleanly using each bend's preserved inner radius!
  const fp = flatPattern(bracket.brep, converted.sheet);
  assert.equal(fp.bends.length, 2);
  const fpRadii = fp.bends.map(b => b.radius).sort((a, b) => a - b);
  assert.ok(Math.abs(fpRadii[0] - 2.0) < 1e-4);
  assert.ok(Math.abs(fpRadii[1] - 5.0) < 1e-4);
});

test('sheet-convert re-converting an existing mixed-radius sheet preserves per-bend radii while updating K-factor (#30717)', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 50] },
      { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
      { id: 'fl1', kind: 'sheet-flange', target: 'base', edge: 'base.side3|base.top', length: 24, angle: 90, bendRadius: 2 },
      { id: 'fl2', kind: 'sheet-flange', target: 'fl1', edge: 'base.side1|base.top', length: 28, angle: 90, bendRadius: 5 },
      { id: 'reconv', kind: 'sheet-convert', target: 'fl2', face: 'base.top', bendRadius: 3.5, kFactor: 0.38 },
    ],
  });
  const out = outputOf(res, 'reconv');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  assert.equal(out.sheet.kFactor, 0.38);
  assert.equal(out.sheet.bendRadius, 3.5);
  const radii = out.sheet.bends.map(b => b.radius).sort((a, b) => a - b);
  assert.deepEqual(radii, [2, 5]);
  for (const bend of out.sheet.bends) {
    assert.equal(bend.kFactor, 0.38);
    const expectedBa = bendAllowance((bend.angle * Math.PI) / 180, bend.radius, 2, 0.38);
    assert.ok(Math.abs(bend.allowance - expectedBa) < 1e-5);
  }
});
