import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  emptyCadPart,
  evaluateCadPart,
  exportStep,
  importStep,
  outputOf,
} from '@barocss/cad';
import {
  bendAllowance,
  bendDeduction,
  buildSheetConvert,
  buildSheetRecognize,
  classifyBendDin6935,
  din6935EffectiveKFactor,
  flatPattern,
  flatPatternDxf,
  flatPatternOf,
  measureSheetBody,
  registerCadSheetOperations,
  resolveJogStepHeight,
  resolvePressBrakeUnfoldRule,
  sheetBendTable,
} from '../src/index.ts';
import { sheetJogOnFace } from '../src/sheet-advanced-flange-jog.ts';
import { sheetOperation } from '../src/part-sheet.ts';

registerCadSheetOperations();

function part(features) {
  return { ...emptyCadPart(), features };
}

function assertNear(actual, expected, tol, label) {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: actual=${actual}, expected=${expected}, diff=${Math.abs(actual - expected)} > tol=${tol}`,
  );
}

test('#3868 [1]: sheet-recognize & measureSheetBody handle uniform shells, STEP round-trip solids, DIN 6935 Bend/Roll (R/T >= 5 -> K=0.5), and refuse non-uniform thickness with conflicting values', () => {
  // 1. Build a uniform 2mm sheet bracket with BOTH a sharp bend (R=2 -> R/T=1 < 5 => 'bend')
  //    AND a wide rolled bend (R=12 -> R/T=6 >= 5 => 'roll'), export to STEP, and re-import as a raw solid!
  const sourceRes = evaluateCadPart(part([
    {
      id: 'c1',
      kind: 'sheet-contour',
      path: [[0, 0], [50, 0], [50, 40], [110, 40]],
      side: 'left',
      width: 30,
      thickness: 2,
      bendRadius: 2,
      kFactor: 0.35,
    },
  ]));
  const srcOut = outputOf(sourceRes, 'c1');
  assert.equal(checkBrep(srcOut.brep, { strict: true }).valid, true);

  // Round-trip through ISO 10303-21 STEP to erase all sheet-metal provenance (simulating external STEP import!)
  const stepText = exportStep(srcOut.brep, { name: 'imported_bracket' });
  const importedBrep = importStep(stepText);
  assert.equal(checkBrep(importedBrep, { strict: true }).valid, true);

  const measuredStep = measureSheetBody(importedBrep);
  assert.equal(measuredStep.uniform, true, `expected uniform STEP solid, got reason=${measuredStep.reason}`);
  assertNear(measuredStep.thickness, 2, 1e-3, 'STEP detected thickness');
  assert.deepEqual(measuredStep.conflictingThicknesses, []);
  assert.equal(measuredStep.bends.length, 2, 'STEP solid must recognize both 90° bends');
  assertNear(measuredStep.bendRadii[0], 2, 1e-3, 'STEP bend inner radius');
  assert.ok(measuredStep.suggestedRule !== null);

  const recStep = buildSheetRecognize({
    targetBrep: importedBrep,
    newRule: true,
    fail: (code, msg) => { throw new Error(`[${code}] ${msg}`); },
  });
  assert.equal(recStep.generatedRule, true);
  assertNear(recStep.detectedThickness, 2, 1e-3, 'recognized thickness');
  assert.equal(recStep.sheet.bends.length, 2);
  const flatStep = flatPattern(importedBrep, {
    thickness: recStep.sheet.thickness,
    kFactor: recStep.sheet.kFactor,
    fixedFace: recStep.sheet.fixedFace,
    din6935RollCorrection: recStep.sheet.din6935RollCorrection,
  });
  assert.equal(flatStep.bends.length, 2);

  // 2. DIN 6935 Bend vs Roll classification on a single solid containing R=2 (bend, R/T=1 < 5) and R=12 (roll, R/T=6 >= 5)!
  assert.equal(classifyBendDin6935(2, 2), 'bend');
  assert.equal(classifyBendDin6935(9.99, 2), 'bend');
  assert.equal(classifyBendDin6935(10, 2), 'roll');
  assert.equal(classifyBendDin6935(12, 2), 'roll');

  const mixedRadRes = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] },
    { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.35 },
    { id: 'flBend', kind: 'sheet-flange', target: 'base', edge: 'base.side0|base.top', length: 24, angle: 90, bendRadius: 2 },
    { id: 'flRoll', kind: 'sheet-flange', target: 'flBend', edge: 'base.side2|base.top', length: 30, angle: 90, bendRadius: 12 },
  ]));
  const mixedBrep = outputOf(mixedRadRes, 'flRoll').brep;
  assert.equal(checkBrep(mixedBrep, { strict: true }).valid, true);

  const mMixed = measureSheetBody(mixedBrep, { faceName: 'base.top' });
  assert.equal(mMixed.uniform, true);
  assertNear(mMixed.thickness, 2, 1e-3, 'mixed bend+roll thickness');
  assert.equal(mMixed.bends.length, 2);
  const bendEntry = mMixed.bends.find(b => Math.abs(b.radius - 2) < 1e-2);
  const rollEntry = mMixed.bends.find(b => Math.abs(b.radius - 12) < 1e-2);
  assert.ok(bendEntry && bendEntry.classification === 'bend', 'R=2 T=2 must classify as bend');
  assert.ok(rollEntry && rollEntry.classification === 'roll', 'R=12 T=2 must classify as roll');

  // Recognize with kFactor=0.35 + DIN 6935 enabled (default on sheet-recognize):
  // R=2 uses K=0.35 while R=12 automatically uses neutral-axis K=0.5!
  const recMixed = buildSheetRecognize({
    targetBrep: mixedBrep,
    faceName: 'base.top',
    rules: { kFactor: 0.35 },
    fail: (code, msg) => { throw new Error(`[${code}] ${msg}`); },
  });
  const recBend = recMixed.sheet.bends.find(b => Math.abs(b.radius - 2) < 1e-2);
  const recRoll = recMixed.sheet.bends.find(b => Math.abs(b.radius - 12) < 1e-2);
  assertNear(recBend.kFactor, 0.35, 1e-9, 'DIN 6935 bend K-factor');
  assertNear(recRoll.kFactor, 0.5, 1e-9, 'DIN 6935 roll neutral-axis K=0.5');

  const flatMixed = flatPattern(mixedBrep, {
    thickness: recMixed.sheet.thickness,
    kFactor: 0.35,
    fixedFace: 'base.top',
    din6935RollCorrection: true,
  });
  const fbBend = flatMixed.bends.find(b => Math.abs(b.radius - 2) < 1e-2);
  const fbRoll = flatMixed.bends.find(b => Math.abs(b.radius - 12) < 1e-2);
  assert.equal(fbBend.classification, 'bend');
  assertNear(fbBend.kFactor, 0.35, 1e-9, 'flat bend K');
  assert.equal(fbRoll.classification, 'roll');
  assertNear(fbRoll.kFactor, 0.5, 1e-9, 'flat roll K=0.5');
  assertNear(fbRoll.allowance, bendAllowance(Math.PI / 2, 12, 2, 0.5), 1e-4, 'DIN 6935 roll allowance');

  // 3. sheet-recognize via evaluateCadPart on an extruded uniform plate with `newRule: true`
  const recPartRes = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [70, 45] },
    { id: 'raw', kind: 'extrude', sketch: 'sk', height: 2.5 },
    { id: 'sm', kind: 'sheet-recognize', target: 'raw', face: 'raw.top', newRule: true },
    { id: 'fl', kind: 'sheet-flange', target: 'sm', edge: 'raw.side0|raw.top', length: 20, angle: 90 },
  ]));
  const smFlanged = outputOf(recPartRes, 'fl');
  assert.equal(checkBrep(smFlanged.brep, { strict: true }).valid, true);
  assertNear(smFlanged.sheet.thickness, 2.5, 1e-4, 'newRule detected thickness');
  assert.equal(flatPatternOf(smFlanged).bends.length, 1);

  // 4. Multi-thickness solids MUST be explicitly refused with [NON_UNIFORM_THICKNESS] listing conflicting thicknesses!
  // 4a. Stepped plate (2 mm half + 3 mm half)
  const steppedRes = evaluateCadPart(part([
    { id: 'skA', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
    { id: 'pA', kind: 'extrude', sketch: 'skA', height: 2 },
    { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [40, 0], max: [80, 40] },
    { id: 'pB', kind: 'extrude', sketch: 'skB', height: 3 },
    { id: 'stepped', kind: 'union', target: 'pA', tool: 'pB' },
  ]));
  const steppedBrep = outputOf(steppedRes, 'stepped').brep;
  const mStepped = measureSheetBody(steppedBrep, { faceName: 'pA.top' });
  assert.equal(mStepped.uniform, false);
  assert.equal(mStepped.conflictingThicknesses.length, 2);
  assertNear(mStepped.conflictingThicknesses[0], 2, 1e-3, 'stepped min thickness');
  assertNear(mStepped.conflictingThicknesses[1], 3, 1e-3, 'stepped max thickness');

  assert.throws(
    () => evaluateCadPart(part([
      { id: 'skA', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
      { id: 'pA', kind: 'extrude', sketch: 'skA', height: 2 },
      { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [40, 0], max: [80, 40] },
      { id: 'pB', kind: 'extrude', sketch: 'skB', height: 3 },
      { id: 'stepped', kind: 'union', target: 'pA', tool: 'pB' },
      { id: 'badRec', kind: 'sheet-recognize', target: 'stepped', face: 'pA.top', newRule: true },
    ])),
    err => /NON_UNIFORM_THICKNESS/.test(err.message) && /2\s*mm/.test(err.message) && /3\s*mm/.test(err.message),
    'stepped 2mm/3mm plate must refuse with NON_UNIFORM_THICKNESS citing 2 mm and 3 mm',
  );

  // 4b. Non-uniform shelled box (3 mm floor + 2 mm vertical side walls) via exact Boolean pocket
  const nonUniformShellRes = evaluateCadPart(part([
    { id: 'skBox', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 50] },
    { id: 'box', kind: 'extrude', sketch: 'skBox', height: 25 },
    { id: 'skCav', kind: 'sketch', profile: 'rectangle', min: [2, 2], max: [58, 48], plane: { origin: [0, 0, 3], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'cav', kind: 'extrude', sketch: 'skCav', height: 25 },
    { id: 'sh', kind: 'difference', target: 'box', tool: 'cav' },
  ]));
  const nonUniformShellBrep = outputOf(nonUniformShellRes, 'sh').brep;
  const mShell = measureSheetBody(nonUniformShellBrep, { faceName: 'box.bottom' });
  assert.equal(mShell.uniform, false, 'non-uniform shell (3mm floor + 2mm walls) must not be uniform');
  assert.ok(mShell.conflictingThicknesses.some(t => Math.abs(t - 2) < 1e-2), `expected 2 mm in ${JSON.stringify(mShell.conflictingThicknesses)}`);
  assert.ok(mShell.conflictingThicknesses.some(t => Math.abs(t - 3) < 1e-2), `expected 3 mm in ${JSON.stringify(mShell.conflictingThicknesses)}`);
  // 4c. Uniform 2 mm shelled box IS recognized as uniform thickness (2 mm)
  const uniformShellRes = evaluateCadPart(part([
    { id: 'skBox', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 50] },
    { id: 'box', kind: 'extrude', sketch: 'skBox', height: 25 },
    { id: 'skCav', kind: 'sketch', profile: 'rectangle', min: [2, 2], max: [58, 48], plane: { origin: [0, 0, 2], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'cav', kind: 'extrude', sketch: 'skCav', height: 25 },
    { id: 'sh', kind: 'difference', target: 'box', tool: 'cav' },
  ]));
  const mUniShell = measureSheetBody(outputOf(uniformShellRes, 'sh').brep, { faceName: 'box.bottom' });
  assert.equal(mUniShell.uniform, true, `expected uniform 2mm shell, got reason=${mUniShell.reason}`);
  assertNear(mUniShell.thickness, 2, 1e-3, 'uniform shell thickness');

  // 4d. Plate with raised boss (2 mm plate + 3 mm boss = 5 mm) refuses with conflicting thicknesses 2 mm vs 5 mm
  const bossRes = evaluateCadPart(part([
    { id: 'skP', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
    { id: 'plate', kind: 'extrude', sketch: 'skP', height: 2 },
    { id: 'skBoss', kind: 'sketch', profile: 'rectangle', min: [20, 15], max: [40, 35], plane: { origin: [0, 0, 2], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'boss', kind: 'extrude', sketch: 'skBoss', height: 3 },
    { id: 'merged', kind: 'union', target: 'plate', tool: 'boss' },
  ]));
  const mBoss = measureSheetBody(outputOf(bossRes, 'merged').brep, { faceName: 'plate.top' });
  assert.equal(mBoss.uniform, false);
  assert.ok(mBoss.conflictingThicknesses.some(t => Math.abs(t - 2) < 1e-2));
  assert.ok(mBoss.conflictingThicknesses.some(t => Math.abs(t - 5) < 1e-2));
});

test('#3868 [2]: sheet-jog single-feature interior sketch-line jog preserves developed flat length, honors measure/position/stays/angle, and refuses too-small offset with minimum feasible value', () => {
  // 1. Interior sketch-line jog (90°, measure='outside', offset=12 -> step H = 12 - 2 = 10 mm)
  const resOutside = evaluateCadPart(part([
    { id: 'skPlate', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 60] },
    { id: 'plate', kind: 'sheet-base', sketch: 'skPlate', thickness: 2, bendRadius: 2, kFactor: 0.44 },
    {
      id: 'jogLine',
      kind: 'sketch',
      profile: 'loop',
      closed: false,
      segments: [{ kind: 'line', start: [45, 0], end: [45, 60] }],
    },
    {
      id: 'jog1',
      kind: 'sheet-jog',
      target: 'plate',
      face: 'plate.top',
      sketch: 'jogLine',
      offset: 12,
      measure: 'outside',
      angle: 90,
      position: 'start',
      stays: 'left',
    },
  ]));
  const outOutside = outputOf(resOutside, 'jog1');
  assert.equal(checkBrep(outOutside.brep, { strict: true }).valid, true);
  assert.equal(outOutside.sheet.bends.length, 2, 'jog must create 2 opposite bends in one feature');

  // Verify overall Z height equals exact outside offset = 12 mm (plate bottom z=0 to return top z=12)
  const zsOutside = outOutside.brep.vertices.map(v => v.point[2]);
  const zHeightOutside = Math.max(...zsOutside) - Math.min(...zsOutside);
  assertNear(zHeightOutside, 12, 1e-4, 'outside measure overall height');

  // Verify developed flat length is CONSERVED identically to the 120 mm original blank!
  const flatOutside = flatPatternOf(outOutside);
  assert.equal(flatOutside.bends.length, 2);
  assert.deepEqual(flatOutside.bends.map(b => b.direction).sort(), ['down', 'up']);
  const flatWidthOutside = flatOutside.box.max[0] - flatOutside.box.min[0];
  const flatDepthOutside = flatOutside.box.max[1] - flatOutside.box.min[1];
  assertNear(flatWidthOutside, 120, 1e-4, 'interior jog conserved flat length');
  assertNear(flatDepthOutside, 60, 1e-4, 'interior jog conserved flat width');

  // 2. measure='inside' (inner gap = 8 mm -> step H = 8 + 2 = 10 mm -> overall Z = 12 mm) + position='middle' + 45° + stays point
  const resInside45 = evaluateCadPart(part([
    { id: 'skPlate', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 50] },
    { id: 'plate', kind: 'sheet-base', sketch: 'skPlate', thickness: 2, bendRadius: 2, kFactor: 0.44 },
    {
      id: 'jog2',
      kind: 'sheet-jog',
      target: 'plate',
      face: 'plate.top',
      line: [[50, 0], [50, 50]],
      offset: 8,
      measure: 'inside',
      angle: 45,
      position: 'middle',
      fixed: [10, 25],
    },
  ]));
  const outInside45 = outputOf(resInside45, 'jog2');
  assert.equal(checkBrep(outInside45.brep, { strict: true }).valid, true);
  const zsInside = outInside45.brep.vertices.map(v => v.point[2]);
  assertNear(Math.max(...zsInside) - Math.min(...zsInside), 12, 1e-4, 'inside=8 + 2*T=4 => overall 12mm');
  const flatInside45 = flatPatternOf(outInside45);
  assert.equal(flatInside45.bends.length, 2);
  assertNear(flatInside45.box.max[0] - flatInside45.box.min[0], 120, 1e-4, '45° middle jog conserved flat length');

  // 3. measure='faces' (step H = 10 mm -> overall Z = 12 mm) + position='end' + stays='right'
  const resFacesEnd = evaluateCadPart(part([
    { id: 'skPlate', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 50] },
    { id: 'plate', kind: 'sheet-base', sketch: 'skPlate', thickness: 2, bendRadius: 2, kFactor: 0.44 },
    {
      id: 'jog3',
      kind: 'sheet-jog',
      target: 'plate',
      face: 'plate.top',
      line: [[70, 0], [70, 50]],
      offset: 10,
      measure: 'faces',
      angle: 90,
      position: 'end',
      stays: 'right',
    },
  ]));
  const outFacesEnd = outputOf(resFacesEnd, 'jog3');
  assert.equal(checkBrep(outFacesEnd.brep, { strict: true }).valid, true);
  const flatFacesEnd = flatPatternOf(outFacesEnd);
  assertNear(flatFacesEnd.box.max[0] - flatFacesEnd.box.min[0], 120, 1e-4, 'end+right jog conserved flat length');

  // 3b. Flipped downward interior jog (flip: true) shifts -Z, remains strict B-Rep, and conserves flat length
  const resFlipped = evaluateCadPart(part([
    { id: 'skPlate', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 50] },
    { id: 'plate', kind: 'sheet-base', sketch: 'skPlate', thickness: 2, bendRadius: 2, kFactor: 0.44 },
    {
      id: 'jogFlip',
      kind: 'sheet-jog',
      target: 'plate',
      face: 'plate.top',
      line: [[45, 0], [45, 50]],
      offset: 12,
      measure: 'outside',
      angle: 90,
      position: 'start',
      stays: 'left',
      flip: true,
    },
  ]));
  const outFlipped = outputOf(resFlipped, 'jogFlip');
  assert.equal(checkBrep(outFlipped.brep, { strict: true }).valid, true);
  const zsFlipped = outFlipped.brep.vertices.map(v => v.point[2]);
  assertNear(Math.min(...zsFlipped), -10, 1e-4, 'flipped jog bottom reaches z = -10');
  assertNear(Math.max(...zsFlipped) - Math.min(...zsFlipped), 12, 1e-4, 'flipped jog overall outside height = 12');
  const flatFlipped = flatPatternOf(outFlipped);
  assertNear(flatFlipped.box.max[0] - flatFlipped.box.min[0], 120, 1e-4, 'flipped jog conserved flat length');

  // 4. Too-small offset refuses cleanly with [BEND_DOES_NOT_FIT] quoting minimum feasible offset!
  // For T=2, R=2, angle=90°: minStep = 2*2 + 2 = 6 mm => outside min > 8.05 mm; offset=7 mm must refuse!
  assert.throws(
    () => evaluateCadPart(part([
      { id: 'skPlate', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 50] },
      { id: 'plate', kind: 'sheet-base', sketch: 'skPlate', thickness: 2, bendRadius: 2, kFactor: 0.44 },
      {
        id: 'badJog',
        kind: 'sheet-jog',
        target: 'plate',
        face: 'plate.top',
        line: [[50, 0], [50, 50]],
        offset: 7,
        measure: 'outside',
        angle: 90,
      },
    ])),
    err => /BEND_DOES_NOT_FIT/.test(err.message) && /minimum feasible offset:\s*8\.05/.test(err.message),
    'jog offset below physical minimum must refuse with exact minimum feasible offset',
  );
});

test('#3868 [3]: press-brake chart unfoldMethod (deduction / allowance / k_factor) converts 90° BD/BA via K=(2*BA/pi-R)/T, refuses K outside [0,1], and exposes angleDeg + includedAngleDeg in bend table', () => {
  const T = 2, R = 2, targetK = 0.42;
  const ba90 = bendAllowance(Math.PI / 2, R, T, targetK);
  const bd90 = bendDeduction(Math.PI / 2, R, T, targetK);

  // 1. Exact analytical K = (2·BA/π − R) / T round-trip for allowance & deduction
  const rAllow = resolvePressBrakeUnfoldRule({ unfoldMethod: 'allowance', bendAllowance: ba90 }, T, R);
  assert.equal(rAllow.unfoldMethod, 'allowance');
  assertNear(rAllow.kFactor, targetK, 1e-12, 'allowance -> K');

  const rDeduct = resolvePressBrakeUnfoldRule({ unfoldMethod: 'deduction', bendDeduction: bd90 }, T, R);
  assert.equal(rDeduct.unfoldMethod, 'deduction');
  assertNear(rDeduct.kFactor, targetK, 1e-12, 'deduction -> K');

  // 2. Apply unfoldMethod='deduction' on sheet-base and unfold multi-angle flanges (90° & 45° & 120°)
  const resBD = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
    { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: T, bendRadius: R, unfoldMethod: 'deduction', bendDeduction: bd90 },
    { id: 'f90', kind: 'sheet-flange', target: 'base', edge: 'base.side0|base.top', length: 25, angle: 90 },
    { id: 'f45', kind: 'sheet-flange', target: 'f90', edge: 'base.side2|base.top', length: 20, angle: 45 },
    { id: 'f120', kind: 'sheet-flange', target: 'f45', edge: 'base.side1|base.top', length: 22, angle: 120 },
  ]));
  const outBD = outputOf(resBD, 'f120');
  assert.equal(checkBrep(outBD.brep, { strict: true }).valid, true);
  assert.equal(outBD.sheet.unfoldMethod, 'deduction');
  assertNear(outBD.sheet.kFactor, targetK, 1e-9, 'sheet derived K from BD');

  const flatBD = flatPatternOf(outBD);
  assert.equal(flatBD.bends.length, 3);
  const table = sheetBendTable(flatBD);
  assert.equal(table.length, 3);
  for (const row of table) {
    assertNear(row.kFactor, targetK, 1e-6, `${row.name} derived K`);
    assertNear(row.includedAngleDeg, 180 - row.angleDeg, 1e-6, `${row.name} includedAngleDeg = 180 - angleDeg`);
    assertNear(row.allowance, bendAllowance((row.angleDeg * Math.PI) / 180, R, T, targetK), 1e-4, `${row.name} BA`);
  }
  const angles = table.map(r => Math.round(r.angleDeg)).sort((a, b) => a - b);
  const includedAngles = table.map(r => Math.round(r.includedAngleDeg)).sort((a, b) => a - b);
  assert.deepEqual(angles, [45, 90, 120]);
  assert.deepEqual(includedAngles, [60, 90, 135]);

  // 3. Apply unfoldMethod='allowance' on sheet-base and verify identical flat area as deduction!
  const resBA = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
    { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: T, bendRadius: R, unfoldMethod: 'allowance', bendAllowance: ba90 },
    { id: 'f90', kind: 'sheet-flange', target: 'base', edge: 'base.side0|base.top', length: 25, angle: 90 },
    { id: 'f45', kind: 'sheet-flange', target: 'f90', edge: 'base.side2|base.top', length: 20, angle: 45 },
    { id: 'f120', kind: 'sheet-flange', target: 'f45', edge: 'base.side1|base.top', length: 22, angle: 120 },
  ]));
  const flatBA = flatPatternOf(outputOf(resBA, 'f120'));
  assertNear(flatBA.area, flatBD.area, 1e-4, 'BD and BA produce identical flat pattern area');

  // 4. Non-physical BD/BA yielding K < 0 or K > 1 MUST refuse with [UNFOLD_METHOD_OUT_OF_RANGE] and allowable range!
  // Physical 90° BA range for T=2, R=2: [pi, 2*pi] ≈ [3.1416, 6.2832]
  // Physical 90° BD range for T=2, R=2: [8 - 2*pi, 8 - pi] ≈ [1.7168, 4.8584]
  assert.throws(
    () => resolvePressBrakeUnfoldRule({ unfoldMethod: 'allowance', bendAllowance: 2.5 }, T, R),
    err => /UNFOLD_METHOD_OUT_OF_RANGE/.test(err.message) && /allowable bendAllowance range/.test(err.message),
    'BA yielding K < 0 must refuse with allowable range',
  );
  assert.throws(
    () => resolvePressBrakeUnfoldRule({ unfoldMethod: 'allowance', bendAllowance: 7.0 }, T, R),
    err => /UNFOLD_METHOD_OUT_OF_RANGE/.test(err.message) && /allowable bendAllowance range/.test(err.message),
    'BA yielding K > 1 must refuse with allowable range',
  );
  assert.throws(
    () => resolvePressBrakeUnfoldRule({ unfoldMethod: 'deduction', bendDeduction: 1.0 }, T, R),
    err => /UNFOLD_METHOD_OUT_OF_RANGE/.test(err.message) && /allowable bendDeduction range/.test(err.message),
    'BD yielding K > 1 must refuse with allowable range',
  );
  assert.throws(
    () => resolvePressBrakeUnfoldRule({ unfoldMethod: 'deduction', bendDeduction: 5.5 }, T, R),
    err => /UNFOLD_METHOD_OUT_OF_RANGE/.test(err.message) && /allowable bendDeduction range/.test(err.message),
    'BD yielding K < 0 must refuse with allowable range',
  );
  assert.throws(
    () => evaluateCadPart(part([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, unfoldMethod: 'deduction', bendDeduction: 9.0 },
    ])),
    /UNFOLD_METHOD_OUT_OF_RANGE/,
  );
});

test('#3868 [4]: segmented edge flange (`segments`) builds opposite-fold & multi-angle segments with automatic junction relief slits, strict B-Rep validity, and clean flat-pattern/DXF unfolding', () => {
  // 1. Two adjacent segments folding in OPPOSITE directions ([0, 0.5] UP, [0.5, 1.0] DOWN)
  const resOpp = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 50] },
    { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
    {
      id: 'segFl',
      kind: 'sheet-flange',
      target: 'base',
      edge: 'base.side0|base.top',
      segments: [
        { from: 0, to: 0.5, height: 22, angle: 90, flip: false },
        { from: 0.5, to: 1.0, height: 18, angle: 90, flip: true },
      ],
    },
  ]));
  const outOpp = outputOf(resOpp, 'segFl');
  const chkOpp = checkBrep(outOpp.brep, { strict: true });
  assert.equal(chkOpp.valid, true, `opposite-fold segmented flange failed checkBrep: ${chkOpp.issues.join('; ')}`);
  assert.equal(outOpp.sheet.bends.length, 2);

  // Unfold flat pattern & export DXF: MUST contain BOTH up & down bends and the junction cut notch in outer loop!
  const flatOpp = flatPatternOf(outOpp);
  assert.equal(flatOpp.bends.length, 2);
  assert.deepEqual(flatOpp.bends.map(b => b.direction).sort(), ['down', 'up']);
  const outerLoop = flatOpp.loops.find(l => l.outer);
  assert.ok(outerLoop && outerLoop.segments.length >= 8, `expected junction slit notch in flat outer loop, got ${outerLoop?.segments.length} segments`);
  const dxfOpp = flatPatternDxf(flatOpp, { profile: 'shop' });
  assert.ok(dxfOpp.entities.some(e => e.layer === 'BEND_UP'));
  assert.ok(dxfOpp.entities.some(e => e.layer === 'BEND_DOWN'));
  assert.ok(dxfOpp.entities.filter(e => e.layer === 'OUTER_CUT').length >= 8);

  // Verify 3D solid mass properties are strictly positive and valid
  assert.ok(brepMassProperties(outOpp.brep, 1).volume > 10000);

  // 2. Three segments with mixed angles (90° UP, 45° UP, 90° DOWN) causing differing setbacks + opposite fold
  const resMulti = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 60] },
    { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
    {
      id: 'seg3',
      kind: 'sheet-flange',
      target: 'base',
      edge: 'base.side0|base.top',
      segments: [
        { from: 0, to: 0.3, height: 20, angle: 90, flip: false },
        { from: 0.3, to: 0.65, height: 18, angle: 45, flip: false },
        { from: 0.65, to: 1.0, height: 24, angle: 90, flip: true },
      ],
    },
  ]));
  const outMulti = outputOf(resMulti, 'seg3');
  assert.equal(checkBrep(outMulti.brep, { strict: true }).valid, true);
  assert.equal(outMulti.sheet.bends.length, 3);
  const flatMulti = flatPatternOf(outMulti);
  assert.equal(flatMulti.bends.length, 3);
  const multiTable = sheetBendTable(flatMulti);
  assert.deepEqual(multiTable.map(r => Math.round(r.angleDeg)).sort((a, b) => a - b), [45, 90, 90]);
  assert.deepEqual(multiTable.map(r => Math.round(r.includedAngleDeg)).sort((a, b) => a - b), [90, 90, 135]);

  // 3. Invalid / overlapping / out-of-range segments refuse cleanly with [INVALID_SEGMENTS]
  for (const badSegs of [
    [],
    [{ from: 0.6, to: 0.4, height: 20 }],
    [{ from: -0.1, to: 0.5, height: 20 }],
    [{ from: 0, to: 0.6, height: 20 }, { from: 0.5, to: 1.0, height: 20 }],
    [{ from: Number.NaN, to: 0.5, height: 20 }],
  ]) {
    assert.throws(
      () => evaluateCadPart(part([
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 50] },
        { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
        { id: 'bad', kind: 'sheet-flange', target: 'base', edge: 'base.side0|base.top', segments: badSegs },
      ])),
      /INVALID_SEGMENTS/,
      `expected INVALID_SEGMENTS for ${JSON.stringify(badSegs)}`,
    );
  }
});

test('#3868 [5]: adversarial hardening — segmented plateDepth guards, sheet-recognize rule conflicts & bounds, sheet-jog explicit face guard, and helper domain guards', () => {
  // 1a. Height-differing adjacent same-direction segments whose junction slit exceeds plateDepth refuse with [BEND_DOES_NOT_FIT]
  assert.throws(
    () => evaluateCadPart(part([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 10] },
      { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
      {
        id: 'shallowSlit',
        kind: 'sheet-flange',
        target: 'base',
        edge: 'base.side0|base.top',
        junctionSlitDepth: 8,
        segments: [
          { from: 0, to: 0.5, height: 20, angle: 90, flip: false },
          { from: 0.5, to: 1.0, height: 30, angle: 90, flip: false },
        ],
      },
    ])),
    /BEND_DOES_NOT_FIT/,
    'height-differing junction slit exceeding plateDepth must refuse with BEND_DOES_NOT_FIT',
  );

  // 1b. Partial interior segment with explicit relief exceeding plateDepth refuses upfront with [BEND_DOES_NOT_FIT]
  assert.throws(
    () => evaluateCadPart(part([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 30] },
      { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
      {
        id: 'deepRelief',
        kind: 'sheet-flange',
        target: 'base',
        edge: 'base.side0|base.top',
        relief: { kind: 'rectangular', width: 2, depth: 50 },
        segments: [{ from: 0.2, to: 0.8, height: 20, angle: 90 }],
      },
    ])),
    /BEND_DOES_NOT_FIT/,
    'free-end relief exceeding plateDepth must refuse with BEND_DOES_NOT_FIT',
  );

  // 2a. sheet-recognize rejects non-positive newRule.rollRatioThreshold & out-of-range newRule.kFactor with CadPartError('PARAMETER')
  assert.throws(
    () => evaluateCadPart(part([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'raw', kind: 'extrude', sketch: 'sk', height: 2 },
      { id: 'badRec', kind: 'sheet-recognize', target: 'raw', newRule: { rollRatioThreshold: -2 } },
    ])),
    err => err.name === 'CadPartError' && err.code === 'PARAMETER',
    'negative newRule.rollRatioThreshold must throw CadPartError(PARAMETER), not RangeError',
  );
  assert.throws(
    () => evaluateCadPart(part([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'raw', kind: 'extrude', sketch: 'sk', height: 2 },
      { id: 'badRecK', kind: 'sheet-recognize', target: 'raw', newRule: { kFactor: 1.5 } },
    ])),
    err => err.name === 'CadPartError' && err.code === 'PARAMETER',
  );

  // 2b. sheet-recognize refuses conflicting bendTable + unfoldMethod/kFactor combinations upfront
  const dummyTable = { id: 't1', rows: [{ thickness: 2, radius: 2, angle: 90, kFactor: 0.4, estimate: true }] };
  assert.throws(
    () => evaluateCadPart(part([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'raw', kind: 'extrude', sketch: 'sk', height: 2 },
      { id: 'conflict', kind: 'sheet-recognize', target: 'raw', bendTable: dummyTable, unfoldMethod: 'deduction', bendDeduction: 3.4 },
    ])),
    err => err.name === 'CadPartError' && err.code === 'PARAMETER',
    'sheet-recognize conflicting bendTable + press-brake must refuse',
  );

  // 2c. sheet-jog rejects explicit non-string / empty `face` instead of silently falling back to sheet.fixedFace
  for (const badFace of [123, '', null]) {
    assert.throws(
      () => evaluateCadPart(part([
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 60] },
        { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
        { id: 'badJogFace', kind: 'sheet-jog', target: 'plate', face: badFace, line: [[45, 0], [45, 60]], offset: 12 },
      ])),
      err => err.name === 'CadPartError' && err.code === 'INPUT',
      `sheet-jog explicit face=${String(badFace)} must throw CadPartError(INPUT)`,
    );
  }

  // 3. Exported helpers enforce upfront finite/domain bounds
  for (const badK of [Number.NaN, Number.POSITIVE_INFINITY, -0.2, 1.5]) {
    assert.throws(() => din6935EffectiveKFactor(badK, 2, 2), /baseKFactor/);
  }
  assert.throws(() => resolveJogStepHeight(Number.NaN, 2, 2, Math.PI / 2, 'outside'), /offset/);
  assert.throws(() => resolveJogStepHeight(10, -2, 2, Math.PI / 2, 'outside'), /thickness/);
  assert.throws(() => resolveJogStepHeight(10, 2, -1, Math.PI / 2, 'outside'), /radius/);
  assert.throws(() => resolveJogStepHeight(10, 2, 2, 0, 'outside'), /angleRad/);
  assert.throws(() => resolveJogStepHeight(10, 2, 2, Math.PI / 2, 'bogus'), /measure/);
  assert.throws(() => sheetBendTable({ thickness: 0, bends: [] }), /thickness/);
  assert.throws(() => sheetBendTable({ thickness: Number.NaN, bends: [] }), /thickness/);
  assert.throws(() => sheetBendTable({ thickness: 2, bends: [] }, { din6935RollThreshold: -1 }), /din6935RollThreshold/);
});

test('#4015 [P1]: segmented flange flush-identical merge, narrow-gap relief clamping, press-brake conflict refusal, and 90° BD/BA metadata accuracy', () => {
  // 1A. Flush-touching identical segments (gap = 0) on 100 mm edge merge cleanly into one continuous flange with zero cross-relief intrusion
  const singleFull = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 50] },
    { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
    { id: 'fl', kind: 'sheet-flange', target: 'base', edge: 'base.side0|base.top', length: 20, angle: 90 },
  ])).outputs[0];
  const splitIdentical = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 50] },
    { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
    {
      id: 'fl',
      kind: 'sheet-flange',
      target: 'base',
      edge: 'base.side0|base.top',
      segments: [
        { from: 0, to: 0.5, height: 20, angle: 90 },
        { from: 0.5, to: 1.0, height: 20, angle: 90 },
      ],
    },
  ])).outputs[0];
  assert.equal(checkBrep(splitIdentical.brep, { strict: true }).valid, true);
  assertNear(
    brepMassProperties(splitIdentical.brep, 1).volume,
    brepMassProperties(singleFull.brep, 1).volume,
    1e-2,
    'flush-identical split segments must match continuous full flange volume (no spurious interior relief cut)',
  );
  const flatSingle = flatPatternOf(singleFull);
  const flatSplitIdentical = flatPatternOf(splitIdentical);
  assertNear(flatSplitIdentical.area, flatSingle.area, 1e-2, 'flush-identical flat area must match full flange');

  // 1B. Narrow gap (0 < gap = 2 mm < rW = 3 mm) on 100 mm edge clamps relief strictly to [48, 50] without intruding under adjacent attachments
  const narrowGap = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 50] },
    { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
    {
      id: 'fl',
      kind: 'sheet-flange',
      target: 'base',
      edge: 'base.side0|base.top',
      relief: { kind: 'rectangular', width: 3, depth: 2 },
      segments: [
        { from: 0.1, to: 0.48, height: 20, angle: 90 },
        { from: 0.50, to: 0.9, height: 20, angle: 90 },
      ],
    },
  ])).outputs[0];
  assert.equal(checkBrep(narrowGap.brep, { strict: true }).valid, true);
  assert.equal(narrowGap.sheet.bends.length, 2);
  // Analytical volume check proving the gap relief stayed strictly clamped to [48, 50] (0 intrusion into [10,48] or [50,90])
  const flangeSectionArea = (Math.PI / 4) * (4 ** 2 - 2 ** 2) + 2 * (20 - 4); // quarter annulus R=2..4 + straight leg 16*2
  const expectedNarrowVol =
    100 * 50 * 2
    - (38 + 40) * 4 * 2 // segment setbacks
    - (3 + 2 + 3) * 6 * 2 // reliefs: [7,10] (3mm) + clamped gap [48,50] (2mm) + [90,93] (3mm), depth 6mm
    + (38 + 40) * flangeSectionArea;
  assertNear(
    brepMassProperties(narrowGap.brep, 1).volume,
    expectedNarrowVol,
    1e-2,
    'narrow-gap volume must match exact clamped [48,50] relief with zero under-flange intrusion',
  );
  const flatNarrow = flatPatternOf(narrowGap);
  assert.ok(flatNarrow.bends.length >= 1 && flatNarrow.area > 0 && Number.isFinite(flatNarrow.area));

  // 1C. Narrow adjacent segment (width 1.5 mm < rW 3 mm across 2 mm gap) must NOT detach into [SHEET_IN_PIECES]
  const narrowNeighbor = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 50] },
    { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.44 },
    {
      id: 'fl',
      kind: 'sheet-flange',
      target: 'base',
      edge: 'base.side0|base.top',
      relief: { kind: 'rectangular', width: 3, depth: 2 },
      segments: [
        { from: 0.1, to: 0.48, height: 20, angle: 90 },
        { from: 0.50, to: 0.515, height: 20, angle: 90 },
      ],
    },
  ])).outputs[0];
  assert.equal(checkBrep(narrowNeighbor.brep, { strict: true }).valid, true);

  // 2A. Conflicting kFactor + bendDeduction / bendAllowance combinations are refused across all sheet features
  const conflictSpecs = [
    { kFactor: 0.4, unfoldMethod: 'deduction', bendDeduction: 3.4 },
    { kFactor: 0.4, unfoldMethod: 'k_factor', bendDeduction: 999 },
    { kFactor: 0.4, unfoldMethod: 'allowance', bendAllowance: 4.5 },
    { unfoldMethod: 'deduction', bendDeduction: 3.4, bendAllowance: 4.5 },
  ];
  for (const spec of conflictSpecs) {
    assert.throws(
      () => resolvePressBrakeUnfoldRule(spec, 2, 2),
      err => err.code === 'PARAMETER',
      `resolvePressBrakeUnfoldRule must refuse conflicting spec ${JSON.stringify(spec)}`,
    );
    assert.throws(
      () => evaluateCadPart(part([
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
        { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, ...spec },
      ])),
      err => err.name === 'CadPartError' && err.code === 'PARAMETER',
      `sheet-base must refuse conflicting spec ${JSON.stringify(spec)}`,
    );
    assert.throws(
      () => evaluateCadPart(part([
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
        { id: 'raw', kind: 'extrude', sketch: 'sk', height: 2 },
        { id: 'conv', kind: 'sheet-convert', target: 'raw', face: 'raw.top', bendRadius: 2, ...spec },
      ])),
      err => err.name === 'CadPartError' && err.code === 'PARAMETER',
      `sheet-convert must refuse conflicting spec ${JSON.stringify(spec)}`,
    );
  }
  // Also sheet-contour conflict refusal
  assert.throws(
    () => evaluateCadPart(part([
      { id: 'sk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [40, 0], [40, 20]], closed: false },
      { id: 'ct', kind: 'sheet-contour', sketch: 'sk', thickness: 2, bendRadius: 2, width: 30, kFactor: 0.4, unfoldMethod: 'deduction', bendDeduction: 3.4 },
    ])),
    err => err.name === 'CadPartError' && err.code === 'PARAMETER',
    'sheet-contour must refuse conflicting kFactor + bendDeduction',
  );

  // 2B. Non-90° referenceAngle=60 stores exact 90° converted BD/BA in sheet.bendDeduction90 / bendAllowance90
  const T = 2;
  const R = 2;
  const targetK = 0.42;
  const theta60 = (60 * Math.PI) / 180;
  const bd60 = bendDeduction(theta60, R, T, targetK);
  const ba60 = bendAllowance(theta60, R, T, targetK);
  const expectedBd90 = bendDeduction(Math.PI / 2, R, T, targetK);
  const expectedBa90 = bendAllowance(Math.PI / 2, R, T, targetK);
  assert.ok(Math.abs(bd60 - expectedBd90) > 0.5, '60° BD and 90° BD must differ significantly');

  const baseBd60 = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
    { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: T, bendRadius: R, unfoldMethod: 'deduction', bendDeduction: bd60, referenceAngle: 60 },
  ])).outputs[0];
  assertNear(baseBd60.sheet.kFactor, targetK, 1e-6, 'sheet-base 60° BD -> kFactor');
  assertNear(baseBd60.sheet.bendDeduction90, expectedBd90, 1e-6, 'sheet-base bendDeduction90 must store 90° equivalent, not 60° input');

  const baseBa60 = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
    { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: T, bendRadius: R, unfoldMethod: 'allowance', bendAllowance: ba60, referenceAngle: 60 },
  ])).outputs[0];
  assertNear(baseBa60.sheet.kFactor, targetK, 1e-6, 'sheet-base 60° BA -> kFactor');
  assertNear(baseBa60.sheet.bendAllowance90, expectedBa90, 1e-6, 'sheet-base bendAllowance90 must store 90° equivalent, not 60° input');

  const recBd60 = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
    { id: 'raw', kind: 'extrude', sketch: 'sk', height: T },
    { id: 'rec', kind: 'sheet-recognize', target: 'raw', bendRadius: R, unfoldMethod: 'deduction', bendDeduction: bd60, referenceAngle: 60 },
  ])).outputs[0];
  assertNear(recBd60.sheet.kFactor, targetK, 1e-6, 'sheet-recognize 60° BD -> kFactor');
  assertNear(recBd60.sheet.bendDeduction90, expectedBd90, 1e-6, 'sheet-recognize bendDeduction90 must store 90° equivalent');

  // Direct buildSheetRecognize with pressBrake.referenceAngleDeg=60 also stores exact 90° BD/BA
  const raw60 = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
    { id: 'raw', kind: 'extrude', sketch: 'sk', height: T },
  ])).outputs[0];
  const directRec = buildSheetRecognize({
    targetBrep: raw60.brep,
    bendRadius: R,
    pressBrake: { unfoldMethod: 'deduction', bendDeduction: bd60, referenceAngleDeg: 60 },
    fail: (code, msg) => { throw new Error(`${code}: ${msg}`); },
  });
  assertNear(directRec.sheet.bendDeduction90, expectedBd90, 1e-6, 'buildSheetRecognize bendDeduction90 must store 90° equivalent');
});

test('#4022 [7]: sheetBendTable honors explicit din6935RollThreshold & validates bend domains; sheet-recognize refuses rules/newRule conflicts & accepts newRule.referenceAngleDeg', () => {
  const T = 2;
  const R = 2;

  // 1A. sheetBendTable MUST recompute DIN 6935 classification when din6935RollThreshold is explicitly provided
  const preclassified = {
    thickness: T,
    bends: [
      { name: 'b0', angle: 90, radius: 2, kFactor: 0.35, allowance: 4.24, classification: 'bend' },  // R/T = 1.0
      { name: 'b1', angle: 90, radius: 12, kFactor: 0.5, allowance: 20.42, classification: 'roll' }, // R/T = 6.0
    ],
  };
  const defaultTbl = sheetBendTable(preclassified);
  assert.equal(defaultTbl[0].classification, 'bend');
  assert.equal(defaultTbl[1].classification, 'roll');

  const lowThreshTbl = sheetBendTable(preclassified, { din6935RollThreshold: 0.5 });
  assert.equal(lowThreshTbl[0].classification, 'roll', 'explicit threshold=0.5 must classify R/T=1 as roll despite precomputed bend');
  assert.equal(lowThreshTbl[1].classification, 'roll');

  const highThreshTbl = sheetBendTable(preclassified, { din6935RollThreshold: 10 });
  assert.equal(highThreshTbl[0].classification, 'bend');
  assert.equal(highThreshTbl[1].classification, 'bend', 'explicit threshold=10 must classify R/T=6 as bend despite precomputed roll');

  // 1B. sheetBendTable MUST reject non-finite / out-of-domain bend entries with PARAMETER error
  const invalidBends = [
    { name: 'hem180', angle: 180, radius: 2, kFactor: 0.4, allowance: 3 },
    { name: 'zeroAng', angle: 0, radius: 2, kFactor: 0.4, allowance: 3 },
    { name: 'nanAng', angle: Number.NaN, radius: 2, kFactor: 0.4, allowance: 3 },
    { name: 'negRad', angle: 90, radius: -1, kFactor: 0.4, allowance: 3 },
    { name: 'infRad', angle: 90, radius: Number.POSITIVE_INFINITY, kFactor: 0.4, allowance: 3 },
    { name: 'badK', angle: 90, radius: 2, kFactor: 1.2, allowance: 3 },
    { name: 'negAllow', angle: 90, radius: 2, kFactor: 0.4, allowance: -0.5 },
  ];
  for (const bad of invalidBends) {
    assert.throws(
      () => sheetBendTable({ thickness: T, bends: [bad] }),
      err => err.code === 'PARAMETER',
      `sheetBendTable must refuse invalid bend entry ${bad.name}`,
    );
  }

  // 2A. sheet-recognize & buildSheetRecognize MUST refuse conflicting top-level rules + newRule
  assert.throws(
    () => evaluateCadPart(part([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'raw', kind: 'extrude', sketch: 'sk', height: T },
      { id: 'rec', kind: 'sheet-recognize', target: 'raw', kFactor: 0.38, newRule: { kFactor: 0.45 } },
    ])),
    err => err.name === 'CadPartError' && err.code === 'PARAMETER',
    'sheet-recognize must refuse top-level kFactor combined with newRule',
  );
  assert.throws(
    () => evaluateCadPart(part([
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'raw', kind: 'extrude', sketch: 'sk', height: T },
      { id: 'rec', kind: 'sheet-recognize', target: 'raw', unfoldMethod: 'deduction', bendDeduction: 3.4, newRule: true },
    ])),
    err => err.name === 'CadPartError' && err.code === 'PARAMETER',
    'sheet-recognize must refuse top-level press-brake combined with newRule: true',
  );

  const rawOut = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
    { id: 'raw', kind: 'extrude', sketch: 'sk', height: T },
  ])).outputs[0];
  assert.throws(
    () => buildSheetRecognize({
      targetBrep: rawOut.brep,
      rules: { kFactor: 0.4 },
      newRule: { unfoldMethod: 'deduction', bendDeduction: 3.4 },
      fail: (code, msg) => { throw Object.assign(new Error(msg), { code }); },
    }),
    err => err.code === 'PARAMETER',
    'buildSheetRecognize must refuse conflicting rules + newRule',
  );

  // 2B. sheet-recognize newRule accepts referenceAngle (R7.7b CadPartFeature) and direct buildSheetRecognize accepts both referenceAngleDeg & referenceAngle (refusing conflicts)
  const targetK = 0.42;
  const theta60 = (60 * Math.PI) / 180;
  const bd60 = bendDeduction(theta60, R, T, targetK);
  const expectedBd90 = bendDeduction(Math.PI / 2, R, T, targetK);

  const recNewRuleFeat = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
    { id: 'raw', kind: 'extrude', sketch: 'sk', height: T },
    { id: 'rec', kind: 'sheet-recognize', target: 'raw', newRule: { bendRadius: R, unfoldMethod: 'deduction', bendDeduction: bd60, referenceAngle: 60 } },
  ])).outputs[0];
  assertNear(recNewRuleFeat.sheet.kFactor, targetK, 1e-6, 'sheet-recognize newRule.referenceAngle=60 -> kFactor');
  assertNear(recNewRuleFeat.sheet.bendDeduction90, expectedBd90, 1e-6, 'sheet-recognize newRule.referenceAngle=60 -> bendDeduction90');

  const directNewRuleDeg = buildSheetRecognize({
    targetBrep: rawOut.brep,
    newRule: { bendRadius: R, unfoldMethod: 'deduction', bendDeduction: bd60, referenceAngleDeg: 60 },
    fail: (code, msg) => { throw Object.assign(new Error(msg), { code }); },
  });
  assertNear(directNewRuleDeg.sheet.kFactor, targetK, 1e-6, 'buildSheetRecognize newRule.referenceAngleDeg=60 -> kFactor');
  assertNear(directNewRuleDeg.sheet.bendDeduction90, expectedBd90, 1e-6, 'buildSheetRecognize newRule.referenceAngleDeg=60 -> bendDeduction90');

  const directNewRuleAlias = buildSheetRecognize({
    targetBrep: rawOut.brep,
    newRule: { bendRadius: R, unfoldMethod: 'deduction', bendDeduction: bd60, referenceAngle: 60 },
    fail: (code, msg) => { throw Object.assign(new Error(msg), { code }); },
  });
  assertNear(directNewRuleAlias.sheet.kFactor, targetK, 1e-6, 'buildSheetRecognize newRule.referenceAngle=60 -> kFactor');
  assertNear(directNewRuleAlias.sheet.bendDeduction90, expectedBd90, 1e-6, 'buildSheetRecognize newRule.referenceAngle=60 -> bendDeduction90');

  assert.throws(
    () => buildSheetRecognize({
      targetBrep: rawOut.brep,
      newRule: { bendRadius: R, unfoldMethod: 'deduction', bendDeduction: bd60, referenceAngle: 60, referenceAngleDeg: 90 },
      fail: (code, msg) => { throw Object.assign(new Error(msg), { code }); },
    }),
    err => err.code === 'PARAMETER',
    'buildSheetRecognize newRule must refuse conflicting referenceAngle vs referenceAngleDeg',
  );
});

test('#4036 [P2]: buildSheetRecognize/buildSheetConvert validate thickness & rollRatioThreshold via fail(), sheetJogOnFace validates fixedSide & position, and top-level referenceAngle conflicts refuse', () => {
  const T = 2;
  const R = 2;
  const rawOut = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
    { id: 'raw', kind: 'extrude', sketch: 'sk', height: T },
  ])).outputs[0];

  const customFail = (code, msg) => { throw Object.assign(new Error(msg), { code, fromCustomFail: true }); };

  // 1. buildSheetRecognize & buildSheetConvert refuse NaN/Infinity/<=0 thickness and rollRatioThreshold via input.fail('PARAMETER')
  for (const badVal of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -2]) {
    assert.throws(
      () => buildSheetRecognize({ targetBrep: rawOut.brep, thickness: badVal, fail: customFail }),
      err => err.fromCustomFail === true && err.code === 'PARAMETER',
      `buildSheetRecognize must refuse thickness=${String(badVal)} via fail('PARAMETER')`,
    );
    assert.throws(
      () => buildSheetRecognize({ targetBrep: rawOut.brep, rollRatioThreshold: badVal, fail: customFail }),
      err => err.fromCustomFail === true && err.code === 'PARAMETER',
      `buildSheetRecognize must refuse rollRatioThreshold=${String(badVal)} via fail('PARAMETER')`,
    );
    assert.throws(
      () => buildSheetConvert({ targetBrep: rawOut.brep, faceName: 'raw.top', thickness: badVal, bendRadius: R, rules: { kFactor: 0.44 }, fail: customFail }),
      err => err.fromCustomFail === true && err.code === 'PARAMETER',
      `buildSheetConvert must refuse thickness=${String(badVal)} via fail('PARAMETER')`,
    );
    assert.throws(
      () => buildSheetConvert({ targetBrep: rawOut.brep, faceName: 'raw.top', bendRadius: R, rules: { kFactor: 0.44 }, rollRatioThreshold: badVal, fail: customFail }),
      err => err.fromCustomFail === true && err.code === 'PARAMETER',
      `buildSheetConvert must refuse rollRatioThreshold=${String(badVal)} via fail('PARAMETER')`,
    );
  }

  // 2. sheetJogOnFace refuses NaN/non-finite fixedSide 3D point and invalid position via fail('PARAMETER')
  const platePart = evaluateCadPart(part([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 50] },
    { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: T, bendRadius: R, kFactor: 0.44 },
  ])).outputs[0];
  const partEntry = { solid: { kind: 'brep', brep: platePart.brep }, sheet: platePart.sheet };

  for (const badFixed of [[Number.NaN, 0, 0], [10, Number.POSITIVE_INFINITY, 0], 'middle', [10, 20]]) {
    assert.throws(
      () => sheetJogOnFace({
        part: partEntry,
        sheet: platePart.sheet,
        at: 'jogBadFixed',
        faceName: 'plate.top',
        line: [[50, 0, T], [50, 50, T]],
        T,
        K: { kFactor: 0.44 },
        R,
        th: Math.PI / 2,
        offset: 12,
        measure: 'outside',
        position: 'start',
        fixedSide: badFixed,
        flip: false,
        fail: customFail,
      }),
      err => err.fromCustomFail === true && err.code === 'PARAMETER',
      `sheetJogOnFace must refuse fixedSide=${JSON.stringify(badFixed)}`,
    );
  }
  assert.throws(
    () => sheetJogOnFace({
      part: partEntry,
      sheet: platePart.sheet,
      at: 'jogBadPos',
      faceName: 'plate.top',
      line: [[50, 0, T], [50, 50, T]],
      T,
      K: { kFactor: 0.44 },
      R,
      th: Math.PI / 2,
      offset: 12,
      measure: 'outside',
      position: 'bogus',
      fixedSide: 'left',
      flip: false,
      fail: customFail,
    }),
    err => err.fromCustomFail === true && err.code === 'PARAMETER',
    'sheetJogOnFace must refuse unknown position',
  );

  // 3. Top-level referenceAngle vs referenceAngleDeg conflict refused across evaluateCadPart & direct sheetOperation (sheet-base / sheet-recognize)
  const bd90 = bendDeduction(Math.PI / 2, R, T, 0.42);
  for (const features of [
    [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: T, bendRadius: R, unfoldMethod: 'deduction', bendDeduction: bd90, referenceAngle: 60, referenceAngleDeg: 90 },
    ],
    [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'raw', kind: 'extrude', sketch: 'sk', height: T },
      { id: 'conv', kind: 'sheet-convert', target: 'raw', face: 'raw.top', bendRadius: R, unfoldMethod: 'deduction', bendDeduction: bd90, referenceAngle: 60, referenceAngleDeg: 90 },
    ],
    [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'raw', kind: 'extrude', sketch: 'sk', height: T },
      { id: 'rec', kind: 'sheet-recognize', target: 'raw', bendRadius: R, unfoldMethod: 'deduction', bendDeduction: bd90, referenceAngle: 60, referenceAngleDeg: 90 },
    ],
  ]) {
    assert.throws(
      () => evaluateCadPart(part(features)),
      err => err.name === 'CadPartError',
      'evaluateCadPart must refuse conflicting top-level referenceAngle vs referenceAngleDeg',
    );
  }
  // Direct sheetOperation invocation (bypassing admit) must reject top-level referenceAngle vs referenceAngleDeg with PARAMETER
  const fakeTools = {
    dim: v => v,
    xy: p => p,
    xyz: p => p,
    solids: () => [{ solid: { kind: 'brep', brep: rawOut.brep } }],
    ref: () => ({ result: { kind: 'sketch', outer: [] } }),
    fail: customFail,
    at: 'directOp',
  };
  const fakeHelpers = {
    isRecord: v => typeof v === 'object' && v !== null && !Array.isArray(v),
    CadPartLimits: { copies: 64 },
    frameOf: () => undefined,
    framed: (_f, p) => p,
    placed: (_f, fn) => fn,
  };
  assert.throws(
    () => sheetOperation(
      { id: 'b', kind: 'sheet-base', sketch: 'sk', thickness: T, bendRadius: R, unfoldMethod: 'deduction', bendDeduction: bd90, referenceAngle: 60, referenceAngleDeg: 90 },
      fakeTools,
      fakeHelpers,
    ),
    err => err.fromCustomFail === true && err.code === 'PARAMETER',
    'direct sheetOperation(sheet-base) must refuse conflicting referenceAngle vs referenceAngleDeg',
  );
  assert.throws(
    () => sheetOperation(
      { id: 'r', kind: 'sheet-recognize', target: 'raw', bendRadius: R, unfoldMethod: 'deduction', bendDeduction: bd90, referenceAngle: 60, referenceAngleDeg: 90 },
      fakeTools,
      fakeHelpers,
    ),
    err => err.fromCustomFail === true && err.code === 'PARAMETER',
    'direct sheetOperation(sheet-recognize) must refuse conflicting referenceAngle vs referenceAngleDeg',
  );
});
