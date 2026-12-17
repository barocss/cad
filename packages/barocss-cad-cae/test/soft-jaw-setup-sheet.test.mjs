import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SOFT_JAW_SETUP_SHEET_SCHEMA,
  STANDARD_6IN_VISE_BLANK,
  buildSoftJawSetupPackage,
} from '../src/cam/soft-jaw-setup-sheet.ts';

const rectContour = [
  [-30, -18],
  [30, -18],
  [30, 18],
  [-30, 18],
];

test('buildSoftJawSetupPackage synthesizes 6-inch vise soft jaws with reliefs and stop pin', () => {
  const pkg = buildSoftJawSetupPackage({
    partName: 'Bracket-A1',
    workpieceContourMM: rectContour,
    wcsOriginMM: [0, 0, 10],
    machineId: 'haas-vf2-fanuc',
    postDialect: 'fanuc',
    viseGripForceN: 15_000,
    stopPinSide: 'left',
    tools: [
      { number: 1, description: '10mm Flat Endmill', diameterMM: 10, spindleRpm: 8000, feedRateMMPerMin: 1200 },
    ],
  });

  assert.equal(pkg.setupSheet.schema, SOFT_JAW_SETUP_SHEET_SCHEMA);
  assert.equal(pkg.setupSheet.blankSpec.widthMM, STANDARD_6IN_VISE_BLANK.widthMM);
  assert.equal(pkg.setupSheet.clampingForceN, 15_000);
  assert.ok(pkg.setupSheet.jawContactPressureMPa > 0);
  assert.equal(pkg.setupSheet.stopPin.side, 'left');
  assert.ok(pkg.setupSheet.dogboneReliefs.length >= 4);
  assert.equal(pkg.setupSheet.tools.length, 1);
  assert.ok(pkg.setupSheetHtml.includes('Bracket-A1'));
  assert.ok(pkg.setupSheetHtml.includes('15000 N'));
  assert.ok(pkg.setupSheetHtml.includes('T1'));
});

test('buildSoftJawSetupPackage escapes HTML special characters in setup sheet', () => {
  const pkg = buildSoftJawSetupPackage({
    partName: '<script>alert(1)</script>',
    workpieceContourMM: rectContour,
  });
  assert.equal(pkg.setupSheetHtml.includes('<script>'), false);
  assert.ok(pkg.setupSheetHtml.includes('&lt;script&gt;'));
});

test('buildSoftJawSetupPackage rejects invalid contour and non-positive parameters', () => {
  assert.throws(
    () => buildSoftJawSetupPackage({ partName: 'Bad', workpieceContourMM: [[0, 0], [10, 0]] }),
    RangeError,
  );
  assert.throws(
    () => buildSoftJawSetupPackage({ partName: 'Bad', workpieceContourMM: rectContour, viseGripForceN: 0 }),
    RangeError,
  );
  assert.throws(
    () => buildSoftJawSetupPackage({ partName: 'Bad', workpieceContourMM: rectContour, cornerReliefRadiusMM: -1 }),
    RangeError,
  );
});
