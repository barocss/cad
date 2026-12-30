import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, importStep } from '@barocss/cad';
import {
  SOFT_JAW_BREP_SCHEMA,
  SOFT_JAW_SETUP_SHEET_SCHEMA,
  STANDARD_6IN_VISE_BLANK,
  buildSoftJawBrepSolids,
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

test('buildSoftJawBrepSolids builds watertight B-Rep jaws with analytic dogbone cylinders and AP242 STEP round-trip', () => {
  const pkg = buildSoftJawSetupPackage({
    partName: 'Bracket-A1',
    workpieceContourMM: rectContour,
    pocketStepDepthMM: 10,
    radialClearanceMM: 0.05,
    cornerReliefRadiusMM: 3.175,
    includeBrepStep: true,
  });

  assert.ok(pkg.brepPackage, 'expected brepPackage when includeBrepStep=true');
  const bp = pkg.brepPackage;
  assert.equal(bp.schema, SOFT_JAW_BREP_SCHEMA);
  assert.equal(bp.valid, true);
  assert.ok(bp.dogboneReliefCount >= 4);

  for (const jaw of [bp.stationaryJaw, bp.movableJaw]) {
    assert.equal(jaw.valid, true);
    const strictCheck = checkBrep(jaw.brep, { strict: true });
    assert.equal(strictCheck.valid, true, `strict check failed for ${jaw.jawId}: ${JSON.stringify(strictCheck.issues)}`);
    assert.ok(jaw.cylinderFaceCount >= 2, `expected analytic cylinder faces for dogbone reliefs on ${jaw.jawId}, got ${jaw.cylinderFaceCount}`);
    assert.ok(jaw.removedVolumeMM3 > 1000, `expected meaningful cavity+relief removal on ${jaw.jawId}, got ${jaw.removedVolumeMM3}`);
    assert.ok(jaw.machinedVolumeMM3 > 0 && jaw.machinedVolumeMM3 < jaw.blankVolumeMM3);
    assert.ok(Math.abs((jaw.machinedVolumeMM3 + jaw.removedVolumeMM3) - jaw.blankVolumeMM3) < 0.02);
    assert.ok(jaw.stepText.includes('ISO-10303-21;'));
    assert.ok(jaw.stepText.includes('AP242') || jaw.stepText.includes('MANAGED_MODEL_BASED_3D_ENGINEERING'));
    assert.ok(jaw.stepText.includes('MANIFOLD_SOLID_BREP'));
    assert.ok(jaw.stepText.includes('CLOSED_SHELL'));
    assert.ok(
      jaw.stepText.includes('CYLINDRICAL_SURFACE') || jaw.stepText.includes('RATIONAL_B_SPLINE_SURFACE'),
      `expected exact cylindrical or rational NURBS surfaces in STEP for ${jaw.jawId}`,
    );
  }

  // Combined STEP AP242 round-trip must import 2 watertight jaw bodies matching machined volumes
  assert.ok(bp.combinedStepText.includes('ISO-10303-21;'));
  assert.ok(bp.combinedStepText.includes('MANIFOLD_SOLID_BREP'));
  const reimported = importStep(bp.combinedStepText);
  assert.equal(reimported.bodies.length, 2, `expected 2 jaw bodies after STEP round-trip, got ${reimported.bodies.length}`);
  const chk = checkBrep(reimported, { strict: true });
  assert.equal(chk.valid, true, `reimported jaw B-Rep failed strict check: ${JSON.stringify(chk.issues)}`);
  const expectedVolSum = bp.stationaryJaw.machinedVolumeMM3 + bp.movableJaw.machinedVolumeMM3;
  const importedVolSum = brepMassProperties(reimported, 1).volume;
  assert.ok(
    Math.abs(importedVolSum - expectedVolSum) / expectedVolSum < 1e-4,
    `STEP round-trip volume mismatch: imported=${importedVolSum}, expected=${expectedVolSum}`,
  );
});

test('buildSoftJawBrepSolids handles non-convex L-shape, CW winding reversal, non-star U-channel, and refuses invalid depths', () => {
  // Non-convex L-shape (centroid outside polygon) + explicit CW reversal parity
  const lShapeCcw = [
    [-35, -25],
    [35, -25],
    [35, -5],
    [-10, -5],
    [-10, 25],
    [-35, 25],
  ];
  const lShapeCw = [...lShapeCcw].reverse();
  const bpCcw = buildSoftJawBrepSolids({ partName: 'LBracket', workpieceContourMM: lShapeCcw, pocketStepDepthMM: 8 });
  const bpCw = buildSoftJawBrepSolids({ partName: 'LBracket', workpieceContourMM: lShapeCw, pocketStepDepthMM: 8 });
  assert.equal(bpCcw.valid, true);
  assert.equal(bpCw.valid, true);
  assert.ok(Math.abs(bpCcw.stationaryJaw.machinedVolumeMM3 - bpCw.stationaryJaw.machinedVolumeMM3) < 0.05);
  assert.ok(Math.abs(bpCcw.movableJaw.machinedVolumeMM3 - bpCw.movableJaw.machinedVolumeMM3) < 0.05);

  // Non-star U-channel contour
  const uChannel = [
    [-40, -25],
    [40, -25],
    [40, 25],
    [22, 25],
    [22, -8],
    [-22, -8],
    [-22, 25],
    [-40, 25],
  ];
  const bpU = buildSoftJawBrepSolids({ partName: 'UChannel', workpieceContourMM: uChannel, pocketStepDepthMM: 12 });
  assert.equal(bpU.valid, true);
  assert.equal(checkBrep(bpU.stationaryJaw.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(bpU.movableJaw.brep, { strict: true }).valid, true);

  // Refuses pocketStepDepthMM >= blank heightMM (50.8 mm)
  assert.throws(
    () => buildSoftJawBrepSolids({ partName: 'TooDeep', workpieceContourMM: rectContour, pocketStepDepthMM: 50.8 }),
    RangeError,
  );
  assert.throws(
    () => buildSoftJawBrepSolids({ partName: 'TooDeep2', workpieceContourMM: rectContour, pocketStepDepthMM: 60 }),
    RangeError,
  );
});
