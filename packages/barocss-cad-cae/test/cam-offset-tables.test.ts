import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAM_OFFSET_DECLARATION_SCHEMA,
  GCODE_BACKPLOTTER_SCHEMA,
  SOFT_JAW_SETUP_SHEET_SCHEMA,
  auditGCodeSafetyModals,
  backplotGCodeProgram,
  buildSoftJawSetupPackage,
  createCamOffsetDeclaration,
  createToolOffsetTable,
  createWorkOffsetTable,
  deserializeCamOffsetDeclaration,
  emitGCodeWithOffsets,
  emitGatedGCode,
  generateProfileToolpath2D,
  getBuiltinPostConfig,
  getEffectiveToolDiameterOffsetMM,
  getEffectiveToolLengthOffsetMM,
  inspectCamOffsetUsage,
  isValidWcsCode,
  normalizeWcsCode,
  resolveToolOffsetByDiameterRegister,
  resolveToolOffsetByLengthRegister,
  resolveToolOffsetByToolNumber,
  resolveWorkOffset,
  serializeCamOffsetDeclaration,
  validateGCodeRapidClearance,
  type CamToolSpec,
} from '../src/index.ts';

const RECT_CONTOUR: readonly (readonly [number, number])[] = [
  [0, 0],
  [40, 0],
  [40, 25],
  [0, 25],
];

test('cam-offset-tables: validates standard & extended WCS, preserves explicit undeclared state without zero defaults, and round-trips JSON', () => {
  assert.equal(normalizeWcsCode(' g54 '), 'G54');
  assert.equal(normalizeWcsCode('g59'), 'G59');
  assert.equal(normalizeWcsCode('g54.1   p03'), 'G54.1 P3');
  assert.equal(normalizeWcsCode('G54.1 P48'), 'G54.1 P48');
  assert.equal(isValidWcsCode('G54.1 P1'), true);
  assert.equal(isValidWcsCode('G54.1 P0'), false);
  assert.equal(isValidWcsCode('G54.1 P49'), false);
  assert.equal(isValidWcsCode('G99'), false);

  const decl = createCamOffsetDeclaration({
    activeWcs: 'g54.1  p03',
    workOffsets: [
      { wcs: 'G54' }, // explicitly undeclared -> originMM must stay undefined!
      { wcs: 'G54.1 P3', label: 'Vise #2 Left', originMM: [120.5, -45.25, 30], rotaryDeg: { a: 15, c: 90 } },
    ],
    toolOffsets: [
      { toolNumber: 1, lengthOffsetRegister: 11, diameterOffsetRegister: 21, lengthOffsetMM: 85.25, lengthWearMM: 0.02, diameterOffsetMM: 6.0, diameterWearMM: -0.04, description: '6mm 3F Carbide' },
      { toolNumber: 2, lengthOffsetRegister: 12, diameterOffsetRegister: 22 }, // explicitly undeclared!
    ],
  });

  assert.equal(decl.schema, CAM_OFFSET_DECLARATION_SCHEMA);
  assert.equal(decl.workOffsets.activeWcs, 'G54.1 P3');

  const g54 = resolveWorkOffset(decl, 'G54');
  assert.ok(g54);
  assert.equal(g54.declared, false);
  assert.equal(g54.originMM, undefined, 'undeclared WCS must NOT default to [0,0,0]');

  const ext3 = resolveWorkOffset(decl, 'G54.1 P3');
  assert.ok(ext3);
  assert.equal(ext3.declared, true);
  assert.deepEqual(ext3.originMM, [120.5, -45.25, 30]);
  assert.deepEqual(ext3.rotaryDeg, { a: 15, c: 90 });

  const t1 = resolveToolOffsetByToolNumber(decl, 1);
  assert.ok(t1);
  assert.equal(t1.lengthDeclared, true);
  assert.equal(t1.diameterDeclared, true);
  assert.ok(Math.abs((getEffectiveToolLengthOffsetMM(t1) ?? 0) - 85.27) < 1e-9);
  assert.ok(Math.abs((getEffectiveToolDiameterOffsetMM(t1) ?? 0) - 5.96) < 1e-9);
  assert.equal(resolveToolOffsetByLengthRegister(decl, 11)?.toolNumber, 1);
  assert.equal(resolveToolOffsetByDiameterRegister(decl, 21)?.toolNumber, 1);

  const t2 = resolveToolOffsetByToolNumber(decl, 2);
  assert.ok(t2);
  assert.equal(t2.lengthDeclared, false);
  assert.equal(t2.diameterDeclared, false);
  assert.equal(t2.lengthOffsetMM, undefined, 'undeclared length offset must NOT default to 0');
  assert.equal(t2.diameterOffsetMM, undefined, 'undeclared diameter offset must NOT default to 0');
  assert.equal(getEffectiveToolLengthOffsetMM(t2), undefined);
  assert.equal(getEffectiveToolDiameterOffsetMM(t2), undefined);

  // JSON round-trip preserves exact declared & undeclared fields
  const json = serializeCamOffsetDeclaration(decl);
  const restored = deserializeCamOffsetDeclaration(json);
  assert.deepEqual(restored, decl);

  // Inspection reports undeclared T2 without hiding it
  const insp = inspectCamOffsetUsage(decl, {
    activeWcs: 'G54.1 P3',
    tools: [
      { toolNumber: 1, usesLengthComp: true, usesDiameterComp: true },
      { toolNumber: 2, usesLengthComp: true, usesDiameterComp: true },
    ],
  });
  assert.equal(insp.wcsDeclared, true);
  assert.equal(insp.complete, false);
  assert.equal(insp.undeclaredAssumptions.length, 2);
  assert.ok(insp.undeclaredAssumptions.some(a => a.kind === 'UNDECLARED_TOOL_LENGTH_OFFSET' && a.register === 'H12'));
  assert.ok(insp.undeclaredAssumptions.some(a => a.kind === 'UNDECLARED_TOOL_DIAMETER_OFFSET' && a.register === 'D22'));
});

test('cam-offset-tables: guards non-finite, duplicate, out-of-range, and contradictory inputs', () => {
  // Invalid WCS codes
  for (const bad of ['', 'G53', 'G60', 'G99', 'G54.1', 'G54.1 P0', 'G54.1 P49', 'G54.1 P1.5', 'G54.1 P-1']) {
    assert.throws(() => normalizeWcsCode(bad), RangeError, `expected reject for WCS "${bad}"`);
  }

  // Non-finite / malformed work offsets
  assert.throws(() => createWorkOffsetTable([{ wcs: 'G54', originMM: [Number.NaN, 0, 0] }]), RangeError);
  assert.throws(() => createWorkOffsetTable([{ wcs: 'G54', originMM: [0, Number.POSITIVE_INFINITY, 0] }]), RangeError);
  assert.throws(() => createWorkOffsetTable([{ wcs: 'G54', originMM: [0, 0, 0], rotaryDeg: { a: Number.NEGATIVE_INFINITY } }]), RangeError);
  assert.throws(() => createWorkOffsetTable([{ wcs: 'G54', declared: true }]), RangeError);
  assert.throws(() => createWorkOffsetTable([{ wcs: 'G54', declared: false, originMM: [1, 2, 3] }]), RangeError);
  assert.throws(
    () => createWorkOffsetTable([
      { wcs: 'G54.1 P2', originMM: [1, 2, 3] },
      { wcs: 'g54.1  p02', originMM: [4, 5, 6] },
    ]),
    /duplicate WCS/i,
  );

  // Invalid tool registers, duplicates, non-finite & contradictory declarations
  assert.throws(() => createToolOffsetTable([{ toolNumber: 0, lengthOffsetMM: 50 }]), RangeError);
  assert.throws(() => createToolOffsetTable([{ toolNumber: -1, lengthOffsetMM: 50 }]), RangeError);
  assert.throws(() => createToolOffsetTable([{ toolNumber: 1.5, lengthOffsetMM: 50 }]), RangeError);
  assert.throws(() => createToolOffsetTable([{ toolNumber: 1, lengthOffsetRegister: 0, lengthOffsetMM: 50 }]), RangeError);
  assert.throws(() => createToolOffsetTable([{ toolNumber: 1, diameterOffsetRegister: -3, diameterOffsetMM: 6 }]), RangeError);
  assert.throws(() => createToolOffsetTable([{ toolNumber: 1, lengthOffsetMM: Number.NaN }]), RangeError);
  assert.throws(() => createToolOffsetTable([{ toolNumber: 1, lengthOffsetMM: 50, lengthWearMM: Number.POSITIVE_INFINITY }]), RangeError);
  assert.throws(() => createToolOffsetTable([{ toolNumber: 1, diameterOffsetMM: -0.1 }]), RangeError);
  assert.throws(() => createToolOffsetTable([{ toolNumber: 1, lengthDeclared: true }]), RangeError);
  assert.throws(() => createToolOffsetTable([{ toolNumber: 1, lengthDeclared: false, lengthOffsetMM: 10 }]), RangeError);
  assert.throws(() => createToolOffsetTable([{ toolNumber: 1, lengthWearMM: 0.01 }]), RangeError);
  assert.throws(() => createToolOffsetTable([{ toolNumber: 1, diameterDeclared: true }]), RangeError);
  assert.throws(() => createToolOffsetTable([{ toolNumber: 1, diameterWearMM: 0.01 }]), RangeError);
  assert.throws(
    () => createToolOffsetTable([
      { toolNumber: 1, lengthOffsetRegister: 5, lengthOffsetMM: 50 },
      { toolNumber: 2, lengthOffsetRegister: 5, lengthOffsetMM: 60 },
    ]),
    /duplicate lengthOffsetRegister/i,
  );
  assert.throws(
    () => createToolOffsetTable([
      { toolNumber: 1, diameterOffsetRegister: 9, diameterOffsetMM: 6 },
      { toolNumber: 2, diameterOffsetRegister: 9, diameterOffsetMM: 8 },
    ]),
    /duplicate diameterOffsetRegister/i,
  );
  assert.throws(
    () => createToolOffsetTable([
      { toolNumber: 3, lengthOffsetMM: 50 },
      { toolNumber: 3, lengthOffsetMM: 60 },
    ]),
    /duplicate toolNumber/i,
  );
  assert.throws(() => deserializeCamOffsetDeclaration('{not-json'), RangeError);
  assert.throws(() => deserializeCamOffsetDeclaration(JSON.stringify({ schema: 'wrong-v9' })), RangeError);
});

test('cam-offset-tables: single source of truth across post-processor, backplotter, replay validator, release gate, and setup sheet', () => {
  const decl = createCamOffsetDeclaration({
    activeWcs: 'G54.1 P3',
    workOffsets: [
      { wcs: 'G54.1 P3', label: 'Fixture #3', originMM: [100, 50, 20], rotaryDeg: { a: 0, c: 90 } },
    ],
    toolOffsets: [
      {
        toolNumber: 1,
        description: '6mm Flat Endmill',
        lengthOffsetRegister: 11,
        diameterOffsetRegister: 21,
        lengthOffsetMM: 80.0,
        lengthWearMM: 0.5,
        diameterOffsetMM: 6.0,
        diameterWearMM: -0.02,
      },
      {
        toolNumber: 2,
        description: '10mm Flat Endmill',
        lengthOffsetRegister: 12,
        diameterOffsetRegister: 22,
        lengthOffsetMM: 95.0,
        lengthWearMM: -0.1,
        diameterOffsetMM: 10.0,
        diameterWearMM: 0.0,
      },
    ],
  });

  const t1: CamToolSpec = { number: 1, kind: 'flat-endmill', diameterMM: 6, flutes: 3, fluteLengthMM: 18 };
  const t2: CamToolSpec = { number: 2, kind: 'flat-endmill', diameterMM: 10, flutes: 4, fluteLengthMM: 25 };
  const params = { spindleRpm: 10000, feedRateMMPerMin: 1200, plungeRateMMPerMin: 300, safeZMM: 12, stepdownMM: 4 };

  const tp1 = generateProfileToolpath2D(t1, params, { contour: RECT_CONTOUR, topZMM: 0, bottomZMM: -4, side: 'outside' });
  const tp2 = generateProfileToolpath2D(t2, params, { contour: RECT_CONTOUR, topZMM: 0, bottomZMM: -4, side: 'outside' });

  // 1) Post-processor consumes declared WCS & custom H11/D21 and H12/D22 registers
  const emitted = emitGCodeWithOffsets([tp1, tp2], {
    programName: 'O4945',
    dialect: 'fanuc',
    offsets: decl,
    cutterComp: 'left',
  });
  assert.equal(emitted.activeWcs, 'G54.1 P3');
  assert.equal(emitted.offsetInspection.complete, true);
  assert.equal(emitted.undeclaredAssumptions.length, 0);
  assert.ok(emitted.gcode.includes('G90 G21 G17 G40 G49 G80 G54.1 P3'));
  assert.ok(emitted.gcode.includes('G43 H11 Z12'));
  assert.ok(emitted.gcode.includes('G41 D21'));
  assert.ok(emitted.gcode.includes('G43 H12 Z12'));
  assert.ok(emitted.gcode.includes('G41 D22'));
  assert.ok(emitted.gcode.includes('WCS G54.1 P3 ORIGIN: X100 Y50 Z20 MM ROT A0 C90 DEG [DECLARED]'));
  assert.ok(emitted.gcode.includes('TOOL OFFSET T1: H11=80MM WEAR=0.5MM [DECLARED], D21=6MM WEAR=-0.02MM [DECLARED]'));
  assert.equal(emitted.gcode.includes('ASSUMPTION'), false);

  // 2) Backplotter consumes the SAME declaration and computes exact machine-space coordinates
  const bp = backplotGCodeProgram(emitted.gcode, { offsets: decl });
  assert.equal(bp.schema, GCODE_BACKPLOTTER_SCHEMA);
  assert.equal(bp.ok, true, `backplot violations: ${bp.violations.map(v => v.message).join('; ')}`);
  assert.equal(bp.modalMismatchCount, 0);
  assert.equal(bp.undeclaredAssumptions.length, 0);
  assert.ok(bp.machineBoundsMM !== null);
  const t1CutMove = bp.moves.find(m => m.toolNumber === 1 && m.motion === 'linear' && Math.abs(m.to[2] - (-4)) < 1e-3);
  assert.ok(t1CutMove);
  assert.equal(t1CutMove.activeWcs, 'G54.1 P3');
  assert.equal(t1CutMove.activeHRegister, 11);
  assert.equal(t1CutMove.activeDRegister, 21);
  assert.equal(t1CutMove.appliedLengthOffsetMM, 80.5);
  assert.ok(Math.abs((t1CutMove.appliedDiameterOffsetMM ?? 0) - 5.98) < 1e-6);
  // Machine Z = Wz (20) + Z_prog (-4) + H_eff (80.5) = 96.5 mm
  assert.ok(t1CutMove.machineTo !== undefined);
  assert.ok(Math.abs(t1CutMove.machineTo[2] - 96.5) < 1e-3, `expected machine Z=96.5, got ${t1CutMove.machineTo[2]}`);

  const t2CutMove = bp.moves.find(m => m.toolNumber === 2 && m.motion === 'linear' && Math.abs(m.to[2] - (-4)) < 1e-3);
  assert.ok(t2CutMove);
  assert.equal(t2CutMove.activeHRegister, 12);
  assert.equal(t2CutMove.appliedLengthOffsetMM, 94.9);
  // Machine Z = Wz (20) + Z_prog (-4) + H_eff (94.9) = 110.9 mm
  assert.ok(t2CutMove.machineTo !== undefined);
  assert.ok(Math.abs(t2CutMove.machineTo[2] - 110.9) < 1e-3, `expected machine Z=110.9, got ${t2CutMove.machineTo[2]}`);

  // 3) Replay validator + release gate consume the SAME declaration with 0 modal errors
  const replay = validateGCodeRapidClearance(emitted.gcode, t1, {
    dialect: 'fanuc',
    offsets: decl,
    toolTable: { 1: t1, 2: t2 },
    requireSafetyModals: true,
  });
  assert.equal(replay.ok, true, `replay modal errors: ${replay.modalErrors.join('; ')}`);
  assert.equal(replay.modalErrors.length, 0);
  assert.equal(replay.undeclaredAssumptions?.length, 0);
  assert.ok(replay.machineBoundsMM !== null && replay.machineBoundsMM !== undefined);
  assert.ok(replay.machineBoundsMM.max[2] >= 126.9 - 1e-3); // Wz(20) + Z(12) + H12(94.9) = 126.9

  const stock = { minX: -10, maxX: 50, minY: -10, maxY: 35, stockTopZMM: 0, stockBottomZMM: -10, nx: 40, ny: 40 };
  const gated = emitGatedGCode([tp1, tp2], {
    programName: 'O4945',
    dialect: 'fanuc',
    offsets: decl,
    cutterComp: 'left',
    mode: 'release',
    verification: { stock },
  });
  assert.equal(gated.policyState, 'releasable');
  assert.equal(gated.offsetInspection.complete, true);
  assert.equal(gated.undeclaredAssumptions.length, 0);

  // 4) Setup sheet displays the EXACT same declared WCS origin, rotary, and H/D offsets
  const pkg = buildSoftJawSetupPackage({
    partName: 'Housing-4945',
    workpieceContourMM: RECT_CONTOUR,
    offsets: decl,
    postDialect: 'fanuc',
    tools: [
      { number: 1, description: '6mm Flat Endmill', diameterMM: 6, spindleRpm: 10000, feedRateMMPerMin: 1200 },
      { number: 2, description: '10mm Flat Endmill', diameterMM: 10, spindleRpm: 10000, feedRateMMPerMin: 1200 },
    ],
  });
  assert.equal(pkg.setupSheet.schema, SOFT_JAW_SETUP_SHEET_SCHEMA);
  assert.equal(pkg.setupSheet.wcsCode, 'G54.1 P3');
  assert.equal(pkg.setupSheet.wcsDeclared, true);
  assert.deepEqual(pkg.setupSheet.wcsOriginMM, [100, 50, 20]);
  assert.deepEqual(pkg.setupSheet.wcsRotaryOffsetsDeg, { a: 0, c: 90 });
  assert.equal(pkg.setupSheet.undeclaredAssumptions.length, 0);
  assert.equal(pkg.setupSheet.tools[0].lengthOffsetRegister, 11);
  assert.equal(pkg.setupSheet.tools[0].lengthOffsetMM, 80.0);
  assert.equal(pkg.setupSheet.tools[0].lengthWearMM, 0.5);
  assert.equal(pkg.setupSheet.tools[0].diameterOffsetRegister, 21);
  assert.equal(pkg.setupSheet.tools[0].diameterOffsetMM, 6.0);
  assert.equal(pkg.setupSheet.tools[0].diameterWearMM, -0.02);
  assert.ok(pkg.setupSheetHtml.includes('WCS Origin (G54.1 P3)'));
  assert.ok(pkg.setupSheetHtml.includes('(100.000, 50.000, 20.000) mm'));
  assert.ok(pkg.setupSheetHtml.includes('H11: 80.000 mm (wear +0.500 mm)'));
  assert.ok(pkg.setupSheetHtml.includes('D21: 6.000 mm (wear -0.020 mm)'));
  assert.equal(pkg.setupSheetHtml.includes('Undeclared Offset Assumptions'), false);

  // Conflicting wcsOriginMM vs declared offset throws RangeError
  assert.throws(
    () => buildSoftJawSetupPackage({
      partName: 'Conflict',
      workpieceContourMM: RECT_CONTOUR,
      wcsOriginMM: [0, 0, 0],
      offsets: decl,
    }),
    /conflicts with declared G54\.1 P3/i,
  );
});

test('cam-offset-tables: removing declarations surfaces explicit undeclared assumptions across post, gate, and setup sheet without fake zeros', () => {
  const tool: CamToolSpec = { number: 1, kind: 'flat-endmill', diameterMM: 6, flutes: 3 };
  const params = { spindleRpm: 10000, feedRateMMPerMin: 1000, safeZMM: 10, stepdownMM: 2 };
  const tp = generateProfileToolpath2D(tool, params, { contour: RECT_CONTOUR, topZMM: 0, bottomZMM: -2, side: 'outside' });

  const emitted = emitGCodeWithOffsets([tp], { dialect: 'fanuc', programName: 'O1001', cutterComp: 'left' });
  assert.equal(emitted.offsetInspection.complete, false);
  assert.equal(emitted.offsetInspection.wcsDeclared, false);
  assert.equal(emitted.undeclaredAssumptions.length, 3); // WCS + H1 + D1
  assert.ok(emitted.gcode.includes('ASSUMPTION UNDECLARED_WCS: G54'));
  assert.ok(emitted.gcode.includes('ASSUMPTION UNDECLARED_TOOL_LENGTH_OFFSET: T1 H1'));
  assert.ok(emitted.gcode.includes('ASSUMPTION UNDECLARED_TOOL_DIAMETER_OFFSET: T1 D1'));

  const gated = emitGatedGCode([tp], { dialect: 'fanuc', mode: 'preview' });
  assert.equal(gated.offsetInspection.complete, false);
  assert.ok(gated.undeclaredAssumptions.some(a => a.kind === 'UNDECLARED_WCS'));
  assert.ok(gated.undeclaredAssumptions.some(a => a.kind === 'UNDECLARED_TOOL_LENGTH_OFFSET'));

  const pkg = buildSoftJawSetupPackage({
    partName: 'Undeclared-Part',
    workpieceContourMM: RECT_CONTOUR,
    tools: [{ number: 1, description: '6mm Endmill', diameterMM: 6 }],
  });
  assert.equal(pkg.setupSheet.wcsDeclared, false);
  assert.equal(pkg.setupSheet.wcsOriginMM, undefined, 'setup sheet must leave wcsOriginMM undefined when undeclared');
  assert.equal(pkg.setupSheet.tools[0].lengthOffsetMM, undefined);
  assert.equal(pkg.setupSheet.tools[0].diameterOffsetMM, undefined);
  assert.ok(pkg.setupSheet.undeclaredAssumptions.some(a => a.kind === 'UNDECLARED_WCS'));
  assert.ok(pkg.setupSheet.undeclaredAssumptions.some(a => a.kind === 'UNDECLARED_TOOL_LENGTH_OFFSET'));
  assert.ok(pkg.setupSheet.undeclaredAssumptions.some(a => a.kind === 'UNDECLARED_TOOL_DIAMETER_OFFSET'));
  assert.ok(pkg.setupSheetHtml.includes('UNDECLARED (must be probed/set on controller'));
  assert.ok(pkg.setupSheetHtml.includes('H1: UNDECLARED'));
  assert.ok(pkg.setupSheetHtml.includes('D1: UNDECLARED'));
  assert.ok(pkg.setupSheetHtml.includes('Undeclared Offset Assumptions'));
});

test('cam-offset-tables: backplotter, replay validator, and safety modal audit report modal mismatches, G44/G49 signs, and G41/G42 XY shift', () => {
  const decl = createCamOffsetDeclaration({
    activeWcs: 'G55',
    workOffsets: [
      { wcs: 'G55', originMM: [100, 50, 10] },
      { wcs: 'G56' }, // explicitly undeclared
    ],
    toolOffsets: [
      {
        toolNumber: 1,
        lengthOffsetRegister: 11,
        diameterOffsetRegister: 21,
        lengthOffsetMM: 80.0,
        lengthWearMM: 0.5,
        diameterOffsetMM: 10.0,
        diameterWearMM: -0.2,
      },
      {
        toolNumber: 2,
        lengthOffsetRegister: 12,
        diameterOffsetRegister: 22,
        // both undeclared
      },
    ],
  });
  const tool1: CamToolSpec = { number: 1, kind: 'flat-endmill', diameterMM: 10 };
  const fanucCfg = getBuiltinPostConfig('fanuc');

  // 1) Exact linear XY compensation (G41 left) + G43 (+) / G44 (-) / G49 (0) math
  const mathNc = [
    'G90 G21 G17 G55',
    'T1 M06',
    'G43 H11 Z5',
    'G0 X0 Y0',
    'G41 D21',
    'G1 X20 Y0 Z-2 F800', // travel +X => left normal +Y, R_eff = (10 - 0.2)/2 = 4.9 => Y_mach = 50 + 4.9 = 54.9, Z_mach = 10 - 2 + 80.5 = 88.5
    'G40',
    'G44 H11 Z-2',        // negative length comp: Z_mach = 10 - 2 - 80.5 = -72.5
    'G49',
    'G0 Z15',             // canceled length comp: Z_mach = 10 + 15 = 25.0
    'M30',
  ].join('\n');
  const bpMath = backplotGCodeProgram(mathNc, { offsets: decl });
  assert.equal(bpMath.ok, true, bpMath.violations.map(v => v.message).join('; '));
  const cutMove = bpMath.moves.find(m => m.motion === 'linear' && m.to[0] === 20);
  assert.ok(cutMove?.machineTo);
  assert.deepEqual(cutMove.machineTo, [120, 54.9, 88.5]);
  const g44Move = bpMath.moves.find(m => m.lineNumber === 8);
  assert.ok(g44Move?.machineTo);
  assert.equal(g44Move.machineTo[2], -72.5);
  const g49Move = bpMath.moves.find(m => m.lineNumber === 10);
  assert.ok(g49Move?.machineTo);
  assert.equal(g49Move.machineTo[2], 25);

  // Machine-space fixture collision check hits at machine coordinates [110, 54.9, 88.5]
  const bpMachHit = backplotGCodeProgram(mathNc, {
    offsets: decl,
    fixtureCoordinateSpace: 'machine',
    fixtureZones: [{ id: 'mach-clamp', minX: 108, maxX: 112, minY: 50, maxY: 60, minZ: 80, maxZ: 95 }],
  });
  assert.equal(bpMachHit.ok, false);
  assert.equal(bpMachHit.fixtureCollisionCount, 1);

  // 2) WCS mismatch (G54 in code vs declared G55)
  const wrongWcsNc = 'G90 G21 G17 G54\nT1 M06\nG43 H11 Z10\nG0 X10 Y10\nM30\n';
  const bpWrongWcs = backplotGCodeProgram(wrongWcsNc, { offsets: decl });
  assert.equal(bpWrongWcs.ok, false);
  assert.ok(bpWrongWcs.violations.some(v => v.code === 'OFFSET_MODAL_MISMATCH' && /G54.*G55/.test(v.message)));
  const repWrongWcs = validateGCodeRapidClearance(wrongWcsNc, tool1, { dialect: 'fanuc', offsets: decl });
  assert.equal(repWrongWcs.ok, false);
  assert.ok(repWrongWcs.modalErrors.some(e => /G54.*G55/.test(e)));
  const auditWrongWcs = auditGCodeSafetyModals(wrongWcsNc, fanucCfg, decl);
  assert.equal(auditWrongWcs.ok, false);
  assert.ok(auditWrongWcs.errors.some(e => /G54.*G55/.test(e)));

  // 3) Undeclared WCS (G56 has declared: false)
  const undeclWcsNc = 'G90 G21 G17 G56\nT1 M06\nG43 H11 Z10\nG0 X10 Y10\nM30\n';
  const bpUndeclWcs = backplotGCodeProgram(undeclWcsNc, { offsets: decl });
  assert.equal(bpUndeclWcs.ok, false);
  assert.ok(bpUndeclWcs.violations.some(v => v.code === 'OFFSET_MODAL_MISMATCH' && /undeclared/i.test(v.message)));

  // 4) H-register mismatch (G43 H1 when T1 declared H11)
  const wrongHNc = 'G90 G21 G17 G55\nT1 M06\nG43 H1 Z10\nG0 X10 Y10\nM30\n';
  const bpWrongH = backplotGCodeProgram(wrongHNc, { offsets: decl });
  assert.equal(bpWrongH.ok, false);
  assert.ok(bpWrongH.violations.some(v => v.code === 'OFFSET_MODAL_MISMATCH' && /H1.*H11/.test(v.message)));
  const repWrongH = validateGCodeRapidClearance(wrongHNc, tool1, { dialect: 'fanuc', offsets: decl, requireSafetyModals: true });
  assert.equal(repWrongH.ok, false);
  assert.ok(repWrongH.modalErrors.some(e => /H1.*H11/.test(e)));

  // 5) Undeclared H-register (T2 has lengthDeclared: false)
  const undeclHNc = 'G90 G21 G17 G55\nT2 M06\nG43 H12 Z10\nG0 X10 Y10\nM30\n';
  const bpUndeclH = backplotGCodeProgram(undeclHNc, { offsets: decl });
  assert.equal(bpUndeclH.ok, false);
  assert.ok(bpUndeclH.violations.some(v => v.code === 'OFFSET_MODAL_MISMATCH' && /H12.*undeclared/i.test(v.message)));
  const repUndeclH = validateGCodeRapidClearance(undeclHNc, tool1, { dialect: 'fanuc', offsets: decl });
  assert.equal(repUndeclH.ok, false);
  assert.ok(repUndeclH.modalErrors.some(e => /H12.*undeclared/i.test(e)));

  // 6) D-register mismatch (G41 D1 when T1 declared D21) & undeclared D12 (T2 -> D22 undeclared)
  const wrongDNc = 'G90 G21 G17 G55\nT1 M06\nG43 H11 Z10\nG41 D1\nG1 X10 Y10 F500\nG40\nM30\n';
  const bpWrongD = backplotGCodeProgram(wrongDNc, { offsets: decl });
  assert.equal(bpWrongD.ok, false);
  assert.ok(bpWrongD.violations.some(v => v.code === 'OFFSET_MODAL_MISMATCH' && /D1.*D21/.test(v.message)));
  const repWrongD = validateGCodeRapidClearance(wrongDNc, tool1, { dialect: 'fanuc', offsets: decl });
  assert.equal(repWrongD.ok, false);
  assert.ok(repWrongD.modalErrors.some(e => /D1.*D21/.test(e)));

  // 7) Malformed extended WCS (G54.1 without P) & motion before activating declared WCS (reported once)
  const badExtNc = 'G90 G21 G17 G54.1\nG0 X10 Y10 Z10\nG0 X20 Y20 Z10\nM30\n';
  const bpBadExt = backplotGCodeProgram(badExtNc, { offsets: decl });
  assert.equal(bpBadExt.ok, false);
  assert.ok(bpBadExt.violations.some(v => v.code === 'OFFSET_MODAL_MISMATCH' && /G54\.1/.test(v.message)));
  assert.equal(
    bpBadExt.violations.filter(v => /before activating declared WCS/.test(v.message)).length,
    1,
    'missing WCS warning should be reported once, not per move',
  );
  const repBadExt = validateGCodeRapidClearance(badExtNc, tool1, { dialect: 'fanuc', offsets: decl });
  assert.equal(repBadExt.ok, false);
  assert.equal(
    repBadExt.modalErrors.filter(e => /without activating declared WCS/.test(e)).length,
    1,
  );
});

test('cam-offset-tables R2 regressions: malformed deserialization, negative effective diameter, setup-sheet consistency, fractional H/D, omitted activeWcs, Fanuc ATC pre-staging, GRBL D-only, and packed G54.1P12', () => {
  // 1a) deserializeCamOffsetDeclaration rejects non-object/array/null/primitive workOffsets & toolOffsets
  for (const malformed of [
    JSON.stringify({ workOffsets: [] }),
    JSON.stringify({ workOffsets: null }),
    JSON.stringify({ workOffsets: 'G54' }),
    JSON.stringify({ workOffsets: { entries: null } }),
    JSON.stringify({ toolOffsets: [] }),
    JSON.stringify({ toolOffsets: null }),
    JSON.stringify({ toolOffsets: 42 }),
    JSON.stringify({ toolOffsets: { entries: 'bad' } }),
  ]) {
    assert.throws(() => deserializeCamOffsetDeclaration(malformed), RangeError, `expected reject for ${malformed}`);
  }

  // 1b) Negative effective diameter (diameterOffsetMM + diameterWearMM < 0) rejected
  assert.throws(
    () => createToolOffsetTable([{ toolNumber: 1, diameterOffsetMM: 10, diameterWearMM: -15 }]),
    /effective diameter/i,
  );
  assert.throws(
    () => createToolOffsetTable([{ toolNumber: 1, diameterOffsetMM: 0, diameterWearMM: -0.05 }]),
    /effective diameter/i,
  );

  // 2a) Setup sheet: hybrid undeclared offsets WCS + explicit wcsOriginMM must not contradict
  const undeclWcsDecl = createCamOffsetDeclaration({
    activeWcs: 'G55',
    workOffsets: [{ wcs: 'G55', declared: false }],
    toolOffsets: [{ toolNumber: 1, lengthOffsetRegister: 11, lengthOffsetMM: 84.5, diameterOffsetRegister: 21 }],
  });
  const hybridPkg = buildSoftJawSetupPackage({
    partName: 'Hybrid-WCS',
    workpieceContourMM: RECT_CONTOUR,
    offsets: undeclWcsDecl,
    wcsOriginMM: [10, 20, 30],
  });
  assert.equal(hybridPkg.setupSheet.wcsCode, 'G55');
  assert.equal(hybridPkg.setupSheet.wcsDeclared, true);
  assert.deepEqual(hybridPkg.setupSheet.wcsOriginMM, [10, 20, 30]);
  assert.equal(
    hybridPkg.setupSheet.undeclaredAssumptions.some(a => a.kind === 'UNDECLARED_WCS'),
    false,
    'hybrid declared wcsOriginMM must not emit contradictory UNDECLARED_WCS assumption',
  );
  // Polish: synthesized tool without diameterDeclared must render UNDECLARED, not 0.00 mm
  assert.equal(hybridPkg.setupSheet.tools[0].diameterMM, undefined);
  assert.equal(hybridPkg.setupSheetHtml.includes('<td>0.00 mm</td>'), false);
  assert.ok(hybridPkg.setupSheetHtml.includes('<td>UNDECLARED</td>'));

  // 2b) Setup sheet: omitted offsets & wcsOriginMM with pre-declared tool keeps tool declaration
  const toolOnlyPkg = buildSoftJawSetupPackage({
    partName: 'Tool-Only-Declared',
    workpieceContourMM: RECT_CONTOUR,
    tools: [{
      number: 1,
      description: '8mm Endmill',
      diameterMM: 8,
      lengthOffsetDeclared: true,
      lengthOffsetMM: 84.5,
    }],
  });
  assert.equal(toolOnlyPkg.setupSheet.wcsDeclared, false);
  assert.ok(toolOnlyPkg.setupSheet.undeclaredAssumptions.some(a => a.kind === 'UNDECLARED_WCS'));
  assert.equal(
    toolOnlyPkg.setupSheet.undeclaredAssumptions.some(a => a.kind === 'UNDECLARED_TOOL_LENGTH_OFFSET'),
    false,
    'declared tool length offset on input.tools must not be dropped when WCS is undeclared',
  );

  // 3a) Backplotter rejects fractional H/D registers (G43 H13.4, G41 D23.2)
  const atcDecl = createCamOffsetDeclaration({
    activeWcs: 'G54',
    workOffsets: [{ wcs: 'G54', originMM: [10, 20, 30] }],
    toolOffsets: [
      { toolNumber: 3, lengthOffsetRegister: 13, diameterOffsetRegister: 23, lengthOffsetMM: 75, diameterOffsetMM: 8 },
      { toolNumber: 4, lengthOffsetRegister: 14, diameterOffsetRegister: 24, lengthOffsetMM: 90, diameterOffsetMM: 12 },
    ],
  });
  const fracHNc = 'G90 G21 G17 G54\nT3 M06\nG43 H13.4 Z15\nG1 X10 Y0 F500\nM30\n';
  const bpFracH = backplotGCodeProgram(fracHNc, { offsets: atcDecl });
  assert.equal(bpFracH.ok, false);
  assert.ok(bpFracH.violations.some(v => v.code === 'OFFSET_MODAL_MISMATCH' && /integer H-register/i.test(v.message)));

  const fracDNc = 'G90 G21 G17 G54\nT3 M06\nG43 H13 Z15\nG41 D23.2\nG1 X10 Y0 F500\nG40\nM30\n';
  const bpFracD = backplotGCodeProgram(fracDNc, { offsets: atcDecl });
  assert.equal(bpFracD.ok, false);
  assert.ok(bpFracD.violations.some(v => v.code === 'OFFSET_MODAL_MISMATCH' && /integer D-register/i.test(v.message)));

  // 3b) Motion without any WCS modal fails when WorkOffsetTable has entries even if activeWcs is omitted
  const noActiveWcsDecl = createCamOffsetDeclaration({
    workOffsets: [{ wcs: 'G54', originMM: [10, 20, 30] }],
  });
  const noWcsNc = 'G90 G21 G17\nG1 X10 Y0 Z-1 F300\nM30\n';
  const bpNoWcs = backplotGCodeProgram(noWcsNc, { offsets: noActiveWcsDecl });
  assert.equal(bpNoWcs.ok, false);
  assert.equal(bpNoWcs.modalMismatchCount, 1);
  const repNoWcs = validateGCodeRapidClearance(noWcsNc, { number: 1, kind: 'flat-endmill', diameterMM: 6 }, {
    dialect: 'fanuc',
    offsets: noActiveWcsDecl,
  });
  assert.equal(repNoWcs.ok, false);
  assert.equal(repNoWcs.modalErrors.length, 1);

  // 3c) Fanuc ATC pre-staging (T3 M06 -> T4 pre-stage -> G43 H13 Z15) checks against active spindle tool T3
  const preStageNc = [
    'G90 G21 G17 G54',
    'T3 M06',
    'T4', // pre-stage next tool in ATC carousel while T3 is in spindle
    'G43 H13 Z15',
    'G1 X20 Y0 Z-2 F600',
    'G49',
    'M06', // execute tool change to pre-staged T4
    'G43 H14 Z15',
    'G1 X30 Y0 Z-2 F600',
    'M30',
  ].join('\n');
  const bpPreStage = backplotGCodeProgram(preStageNc, { offsets: atcDecl });
  assert.equal(bpPreStage.ok, true, `Fanuc ATC pre-staging failed: ${bpPreStage.violations.map(v => v.message).join('; ')}`);
  assert.equal(bpPreStage.modalMismatchCount, 0);
  const t3Move = bpPreStage.moves.find(m => m.lineNumber === 5);
  assert.equal(t3Move?.toolNumber, 3);
  assert.equal(t3Move?.appliedLengthOffsetMM, 75);
  assert.equal(t3Move?.machineTo?.[2], 30 - 2 + 75); // 103
  const t4Move = bpPreStage.moves.find(m => m.lineNumber === 9);
  assert.equal(t4Move?.toolNumber, 4);
  assert.equal(t4Move?.appliedLengthOffsetMM, 90);
  assert.equal(t4Move?.machineTo?.[2], 30 - 2 + 90); // 118

  // 4a) GRBL post with D-only tool entry does not falsely emit UNDECLARED_TOOL_LENGTH_OFFSET
  const dOnlyDecl = createCamOffsetDeclaration({
    activeWcs: 'G54',
    workOffsets: [{ wcs: 'G54', originMM: [0, 0, 0] }],
    toolOffsets: [{ toolNumber: 1, diameterOffsetMM: 6.0 }],
  });
  const t1: CamToolSpec = { number: 1, kind: 'flat-endmill', diameterMM: 6, flutes: 3 };
  const tp = generateProfileToolpath2D(t1, { spindleRpm: 10000, feedRateMMPerMin: 800, safeZMM: 10, stepdownMM: 2 }, {
    contour: RECT_CONTOUR, topZMM: 0, bottomZMM: -2, side: 'outside',
  });
  const grblEmit = emitGCodeWithOffsets([tp], { dialect: 'grbl', offsets: dOnlyDecl });
  assert.equal(grblEmit.offsetInspection.complete, true);
  assert.equal(grblEmit.undeclaredAssumptions.length, 0);

  // 4b) Packed RS-274 G54.1P12 parsed identically by auditGCodeSafetyModals, validateGCodeRapidClearance, and backplotGCodeProgram
  const packedDecl = createCamOffsetDeclaration({
    activeWcs: 'G54.1 P12',
    workOffsets: [{ wcs: 'G54.1 P12', originMM: [5, 10, 15] }],
    toolOffsets: [{ toolNumber: 1, lengthOffsetMM: 50 }],
  });
  const packedNc = 'G90 G21 G17 G54.1P12\nT1 M06\nG43 H1 Z10\nG1 X10 Y0 Z-1 F500\nM30\n';
  const fanucCfg = getBuiltinPostConfig('fanuc');
  const auditPacked = auditGCodeSafetyModals(packedNc, fanucCfg, packedDecl);
  assert.equal(auditPacked.ok, true, auditPacked.errors.join('; '));
  assert.equal(auditPacked.modals.wcs, 'G54.1 P12');
  const repPacked = validateGCodeRapidClearance(packedNc, t1, { dialect: 'fanuc', offsets: packedDecl, requireSafetyModals: true });
  assert.equal(repPacked.ok, true, repPacked.modalErrors.join('; '));
  const bpPacked = backplotGCodeProgram(packedNc, { offsets: packedDecl });
  assert.equal(bpPacked.ok, true, bpPacked.violations.map(v => v.message).join('; '));
  assert.equal(bpPacked.moves[0].activeWcs, 'G54.1 P12');
});
