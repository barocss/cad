import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart } from '@barocss/cad';
import { registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

function partOf(features) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features,
  });
}

function sheetPlate(knockoutFeature) {
  return [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-40, -30], max: [40, 30] },
    { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.4 },
    knockoutFeature,
  ];
}

test('sheet-knockout cuts single M20 2-tab knockout preserving sheet report and strict B-Rep (#2790)', () => {
  const base = partOf([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-40, -30], max: [40, 30] },
    { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.4 },
  ]);
  const res = partOf(sheetPlate({
    id: 'ko',
    kind: 'sheet-knockout',
    target: 'plate',
    face: 'plate.top',
    center: [0, 0],
    diameter: 20,
    kerfWidth: 0.8,
    tabCount: 2,
    tabWidth: 2.5,
  }));
  assert.equal(res.outputs.length, 1);
  const out = res.outputs[0];
  assert.ok(out.sheet, 'sheet metadata must be preserved after knockout');
  const report = checkBrep(out.brep, { strict: true });
  assert.equal(report.valid, true, report.issues.join('; '));
  const baseVol = brepMassProperties(base.outputs[0].brep, 1).volume;
  const vol = brepMassProperties(out.brep, 1).volume;
  assert.ok(vol < baseVol - 50, `knockout kerf must remove measurable volume (got ${baseVol - vol})`);
  assert.ok(vol > baseVol * 0.9, 'micro-tabs must retain the knockout disc inside the panel');
});

test('sheet-knockout supports dual concentric M20/M25 staggered knockout & 3-tab scored cut (#2790)', () => {
  const dual = partOf(sheetPlate({
    id: 'ko',
    kind: 'sheet-knockout',
    target: 'plate',
    face: 'plate.top',
    center: [0, 0],
    diameter: 20,
    outerDiameter: 28,
    kerfWidth: 0.8,
    tabCount: 2,
    tabWidth: 2.5,
    angle: 30,
  }));
  assert.equal(checkBrep(dual.outputs[0].brep, { strict: true }).valid, true);
  assert.equal(dual.outputs[0].brep.bodies.length, 1);

  const tri = partOf(sheetPlate({
    id: 'ko',
    kind: 'sheet-knockout',
    target: 'plate',
    face: 'plate.top',
    center: [0, 0],
    diameter: 22,
    kerfWidth: 0.8,
    tabCount: 3,
    tabWidth: 2.2,
    depth: 0.9,
  }));
  assert.equal(checkBrep(tri.outputs[0].brep, { strict: true }).valid, true);
});

test('sheet-knockout rejects concentric outerDiameter too close to inner diameter (#2790)', () => {
  assert.throws(() => partOf(sheetPlate({
    id: 'ko',
    kind: 'sheet-knockout',
    target: 'plate',
    face: 'plate.top',
    center: [0, 0],
    diameter: 20,
    outerDiameter: 21,
    kerfWidth: 0.8,
    tabCount: 2,
    tabWidth: 2.5,
  })), /outerDiameter/);
});
