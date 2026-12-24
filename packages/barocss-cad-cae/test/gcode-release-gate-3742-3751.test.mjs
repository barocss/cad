import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  CNC_SAFETY_CONTRACT_DOC,
  GCODE_PREVIEW_BANNER,
  CNC_VERIFICATION_AID_NOTICE,
  CamGCodeReleaseGateError,
  emitGatedGCode,
  verifyGCodeReleaseBinding,
  validateGCodeRapidClearance,
  generatePocketToolpath2D,
  generateProfileToolpath2D,
} from '../src/index.ts';

const rectPoly = (x0, y0, x1, y1) => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

const makeCleanPocket = () => {
  const tool = { number: 1, kind: 'flat-endmill', diameterMM: 4, fluteLengthMM: 12 };
  const params = { spindleRpm: 12000, feedRateMMPerMin: 800, safeZMM: 6, stepdownMM: 2, stepoverRatio: 0.5 };
  const tp = generatePocketToolpath2D(tool, params, {
    boundary: rectPoly(4, 4, 24, 16),
    topZMM: 0,
    bottomZMM: -2,
    finishPerimeter: true,
  });
  const stock = {
    minX: 0,
    minY: 0,
    maxX: 30,
    maxY: 20,
    stockTopZMM: 0,
    stockBottomZMM: -5,
    nx: 40,
    ny: 30,
    referenceHeightFn: () => -2,
    gougeToleranceMM: 0.05,
  };
  return { tool, params, tp, stock };
};

test('#3742 unverified G-code forces preview watermark and is refused in release mode', () => {
  const { tp } = makeCleanPocket();

  const preview = emitGatedGCode([tp], { programName: 'NO_EVIDENCE', dialect: 'grbl' });
  assert.equal(preview.policyState, 'preview');
  assert.equal(preview.notForProduction, true);
  assert.equal(preview.banner, GCODE_PREVIEW_BANNER);
  assert.equal(preview.contractDoc, CNC_SAFETY_CONTRACT_DOC);
  assert.ok(preview.gcode.includes('NOT FOR PRODUCTION'));
  assert.ok(preview.gcode.includes('POLICY: PREVIEW'));
  assert.ok(preview.gcode.includes(CNC_SAFETY_CONTRACT_DOC));
  assert.equal(preview.verification.allPassed, false);
  assert.equal(preview.evidenceReport.gate.passed, false);
  assert.ok(preview.blockingReasons.length >= 3);
  assert.equal(verifyGCodeReleaseBinding(preview).valid, true);

  assert.throws(
    () => emitGatedGCode([tp], { programName: 'NO_EVIDENCE', dialect: 'grbl', mode: 'release' }),
    err => {
      assert.ok(err instanceof CamGCodeReleaseGateError);
      assert.equal(err.code, 'CAM_GCODE_RELEASE_REFUSED');
      assert.equal(err.policyState, 'preview');
      assert.ok(err.reasons.some(r => r.includes('Z-map')));
      assert.ok(err.reasons.some(r => r.includes('clearance')));
      assert.ok(err.reasons.some(r => r.includes('replay')));
      return true;
    },
  );
});

test('#3742 deliberately injected Z-map gouge is blocked in release mode and watermarked in preview mode', () => {
  const { tp, stock } = makeCleanPocket();
  // Reference target surface sits at Z = -0.5 mm while pocket cuts to Z = -2 mm -> intentional gouge.
  const gougingStock = {
    ...stock,
    referenceHeightFn: () => -0.5,
    gougeToleranceMM: 0.05,
  };

  const preview = emitGatedGCode([tp], {
    dialect: 'grbl',
    mode: 'preview',
    verification: { stock: gougingStock },
  });
  assert.equal(preview.policyState, 'preview');
  assert.equal(preview.notForProduction, true);
  assert.equal(preview.verification.zmap.executed, true);
  assert.equal(preview.verification.zmap.passed, false);
  assert.ok(preview.verification.zmap.gougeCount > 0);
  assert.ok(preview.gcode.includes('NOT FOR PRODUCTION'));

  assert.throws(
    () => emitGatedGCode([tp], {
      dialect: 'grbl',
      mode: 'release',
      verification: { stock: gougingStock },
    }),
    err => {
      assert.ok(err instanceof CamGCodeReleaseGateError);
      assert.equal(err.code, 'CAM_GCODE_RELEASE_REFUSED');
      assert.ok(err.verification.zmap.gougeCount > 0);
      assert.ok(err.reasons.some(r => /gouge/i.test(r)));
      return true;
    },
  );
});

test('#3742 deliberately injected rapid-in-stock collision and fixture collision are blocked by release gate', () => {
  const { tool, params, stock } = makeCleanPocket();
  // Synthetic toolpath with a lateral rapid move at Z = -1 mm (below stockTopZMM = 0) -> rapid-in-stock crash.
  const crashingToolpath = {
    operation: 'profile',
    tool,
    params,
    moves: [
      { kind: 'rapid', x: 5, y: 5, z: 6 },
      { kind: 'plunge', x: 5, y: 5, z: -1, feedMMPerMin: 200 },
      { kind: 'rapid', x: 25, y: 15, z: -1 },
      { kind: 'rapid', x: 25, y: 15, z: 6 },
    ],
    stats: {
      rapidLengthMM: 30,
      feedLengthMM: 7,
      plungeLengthMM: 7,
      totalLengthMM: 37,
      estimatedTimeMin: 0.1,
      chipLoadMM: 0.03,
      surfaceSpeedMPerMin: 150,
    },
  };

  assert.throws(
    () => emitGatedGCode([crashingToolpath], {
      dialect: 'grbl',
      mode: 'release',
      verification: { stock },
    }),
    err => {
      assert.ok(err instanceof CamGCodeReleaseGateError);
      assert.ok(err.verification.zmap.rapidCollisionCount > 0);
      assert.ok(err.reasons.some(r => /rapid/i.test(r)));
      return true;
    },
  );

  // Fixture box obstructing the rapid plane at Z = 6 mm -> clearance & replay fail.
  const { tp } = makeCleanPocket();
  const obstructingFixture = [{ id: 'clamp_1', min: [0, 0, 0], max: [30, 20, 10] }];
  assert.throws(
    () => emitGatedGCode([tp], {
      dialect: 'grbl',
      mode: 'release',
      verification: {
        stock,
        clearance: { fixtures: obstructingFixture, startPosition: [0, 0, 6] },
        replay: { fixtures: obstructingFixture, startPosition: [0, 0, 6] },
      },
    }),
    err => {
      assert.ok(err instanceof CamGCodeReleaseGateError);
      assert.equal(err.verification.clearance.passed, false);
      assert.equal(err.verification.replay.passed, false);
      return true;
    },
  );
});

test('#3742 verified clean toolpath promotes preview->verified and release->releasable with tamper-evident SHA-256 binding', () => {
  const { tp, stock } = makeCleanPocket();
  const verification = {
    stock,
    clearance: { startPosition: [0, 0, 6] },
    replay: { startPosition: [0, 0, 6] },
  };

  const verifiedPreview = emitGatedGCode([tp], {
    programName: 'CLEAN_POCKET',
    dialect: 'fanuc',
    mode: 'preview',
    verification,
  });
  assert.equal(verifiedPreview.policyState, 'verified');
  assert.equal(verifiedPreview.notForProduction, true);
  assert.equal(verifiedPreview.verification.allPassed, true);
  assert.equal(verifiedPreview.evidenceReport.gate.passed, true);
  assert.ok(verifiedPreview.gcode.startsWith('%\nO1000\n(POLICY: VERIFIED'));
  assert.ok(verifiedPreview.gcode.includes('NOT FOR PRODUCTION'));
  assert.equal(verifyGCodeReleaseBinding(verifiedPreview).valid, true);

  const releasable = emitGatedGCode([tp], {
    programName: 'CLEAN_POCKET',
    dialect: 'grbl',
    mode: 'release',
    verification,
  });
  assert.equal(releasable.policyState, 'releasable');
  assert.equal(releasable.notForProduction, false);
  assert.equal(releasable.banner, undefined);
  assert.equal(releasable.blockingReasons.length, 0);
  assert.equal(releasable.verification.allPassed, true);
  assert.ok(releasable.gcode.includes('POLICY: RELEASABLE'));
  assert.ok(releasable.gcode.includes(`EVIDENCE SHA256: ${releasable.evidenceSha256}`));
  assert.match(releasable.gcodeSha256, /^[0-9a-f]{64}$/);
  assert.match(releasable.evidenceSha256, /^[0-9a-f]{64}$/);
  assert.match(releasable.releaseBundleSha256, /^[0-9a-f]{64}$/);
  assert.equal(verifyGCodeReleaseBinding(releasable).valid, true);

  // Tampering with G-code bytes breaks hash binding immediately.
  const tampered = { ...releasable, gcode: releasable.gcode + 'G0 Z-10\n' };
  const tamperCheck = verifyGCodeReleaseBinding(tampered);
  assert.equal(tamperCheck.valid, false);
  assert.ok(tamperCheck.mismatches.some(m => m.includes('gcodeSha256')));
});

test('#3742 explicit policy bypass stays preview + notForProduction and records audit trail in header and metadata', () => {
  const tool = { number: 1, kind: 'flat-endmill', diameterMM: 6 };
  const params = { spindleRpm: 10000, feedRateMMPerMin: 600, safeZMM: 8, stepdownMM: 2 };
  const tp = generateProfileToolpath2D(tool, params, {
    contour: rectPoly(0, 0, 20, 20),
    topZMM: 0,
    bottomZMM: -2,
    side: 'outside',
  });

  assert.throws(
    () => emitGatedGCode([tp], { mode: 'release', bypass: { reason: '   ' } }),
    /bypass\.reason/,
  );

  const bypassed = emitGatedGCode([tp], {
    dialect: 'grbl',
    mode: 'release',
    bypass: {
      reason: 'Dry-run air-cut fixture inspection',
      actor: 'operator-1',
      timestampIso: '2026-12-17T00:00:00.000Z',
    },
  });
  assert.equal(bypassed.policyState, 'preview');
  assert.equal(bypassed.notForProduction, true);
  assert.equal(bypassed.bypass?.bypassed, true);
  assert.equal(bypassed.bypass?.reason, 'Dry-run air-cut fixture inspection');
  assert.equal(bypassed.bypass?.actor, 'operator-1');
  assert.ok(bypassed.gcode.includes('POLICY BYPASS: Dry-run air-cut fixture inspection'));
  assert.ok(bypassed.gcode.includes('NOT FOR PRODUCTION'));
  assert.equal(verifyGCodeReleaseBinding(bypassed).valid, true);
});

test('#3751 CNC safety contract doc exists, replaces legacy README §4 references, and avoids safety-guarantee wording', () => {
  const repoRoot = resolve(process.cwd(), '../..');
  const contractPath = resolve(repoRoot, CNC_SAFETY_CONTRACT_DOC);
  assert.equal(existsSync(contractPath), true);
  const contractText = readFileSync(contractPath, 'utf8');
  assert.ok(contractText.includes('NOT a guarantee'));
  assert.ok(contractText.includes('Operator Responsibility'));
  assert.ok(contractText.includes('Air-Cut'));
  assert.ok(contractText.includes('Contract Change Review Process'));
  assert.ok(contractText.includes('NOT FOR PRODUCTION'));

  const camModelSrc = readFileSync(resolve(repoRoot, 'packages/barocss-cad-model/src/machining/cam.ts'), 'utf8');
  const camPkgSrc = readFileSync(resolve(repoRoot, 'packages/barocss-cad-model/src/machining/camPackage.ts'), 'utf8');
  assert.ok(!camModelSrc.includes('README §4'));
  assert.ok(!camPkgSrc.includes('README §4'));
  assert.ok(camModelSrc.includes(CNC_SAFETY_CONTRACT_DOC));
  assert.ok(camPkgSrc.includes(CNC_SAFETY_CONTRACT_DOC));

  assert.ok(CNC_VERIFICATION_AID_NOTICE.includes('not a safety guarantee'));
});

test('emitGatedGCode switches active tool envelope on T{n} M6 during multi-tool G-code replay', () => {
  // T1 is a Ø2 mm spot drill (R = 1 mm); T2 is a Ø40 mm face mill (R = 20 mm)
  // T2 rapid at y=10, z=5 is 8 mm from CLAMP (y in [18, 45], z in [0, 20]) -> 12 mm interference for T2, 0 for T1.
  const tp1 = {
    operation: 'drill',
    tool: { number: 1, kind: 'drill', diameterMM: 2 },
    params: { spindleRpm: 6000, feedRateMMPerMin: 400, safeZMM: 25, stepdownMM: 5 },
    moves: [
      { kind: 'rapid', x: 0, y: 0, z: 25 },
      { kind: 'plunge', x: 0, y: 0, z: -5 },
      { kind: 'rapid', x: 0, y: 0, z: 25 },
    ],
    stats: { moveCount: 3, cuttingLengthMM: 30, rapidLengthMM: 30, estimatedTimeSec: 5, minZMM: -5, maxZMM: 25 },
  };
  const tp2 = {
    operation: 'face-2d',
    tool: { number: 2, kind: 'flat-endmill', diameterMM: 40 },
    params: { spindleRpm: 3000, feedRateMMPerMin: 800, safeZMM: 25, stepdownMM: 2 },
    moves: [
      { kind: 'rapid', x: 0, y: 10, z: 5 },
      { kind: 'rapid', x: 60, y: 10, z: 5 },
      { kind: 'rapid', x: 60, y: 10, z: 25 },
    ],
    stats: { moveCount: 3, cuttingLengthMM: 0, rapidLengthMM: 80, estimatedTimeSec: 2, minZMM: 5, maxZMM: 25 },
  };
  const fixtures = [{ id: 'CLAMP', min: [-20, 18, 0], max: [80, 45, 20] }];
  const gated = emitGatedGCode([tp1, tp2], {
    dialect: 'linuxcnc',
    mode: 'preview',
    verification: { clearance: { fixtures, startPosition: [0, 0, 25] } },
  });
  const directT1Only = validateGCodeRapidClearance(gated.gcode, tp1.tool, {
    dialect: 'linuxcnc',
    fixtures,
    startPosition: [0, 0, 25],
  });
  const directMultiTool = validateGCodeRapidClearance(gated.gcode, tp1.tool, {
    dialect: 'linuxcnc',
    fixtures,
    startPosition: [0, 0, 25],
    toolTable: new Map([
      [1, tp1.tool],
      [2, tp2.tool],
    ]),
  });
  assert.equal(directT1Only.collisions.length, 0, 'T1-only replay would miss T2 collisions');
  assert.equal(gated.verification.replay.executed, true);
  assert.equal(gated.verification.replay.passed, false);
  assert.ok(gated.verification.replay.collisionCount >= 3, `expected >= 3 T2 collisions, got ${gated.verification.replay.collisionCount}`);
  assert.equal(gated.verification.replay.collisionCount, directMultiTool.collisions.length);
});

test('#5289 emitGatedGCode blocks G1 fixture cuts, plunge holder-stock crashes, stock-bottom through-cuts, and G2/G3 arc collisions', () => {
  const tool = { number: 1, kind: 'flat-endmill', diameterMM: 6, fluteLengthMM: 12 };
  const holder = { diameterMM: 32, lengthMM: 45, fluteLengthMM: 12 };
  const stock = {
    minX: 0,
    minY: 0,
    maxX: 60,
    maxY: 60,
    stockTopZMM: 14,
    stockBottomZMM: 0,
    nx: 40,
    ny: 40,
    holder,
  };
  const fixtures = [
    { id: 'VISE_JAW', min: [0, 0, 0], max: [60, 5, 14] },
    { id: 'TABLE', min: [-10, -10, -20], max: [70, 70, -0.5] },
  ];

  // 1. Deep plunge Z=-46 mm on 14 mm stock -> hits holder-stock, stock-bottom, and TABLE fixture
  const deepPlungeTp = {
    operation: 'roughing',
    tool,
    params: { spindleRpm: 10000, feedRateMMPerMin: 600, safeZMM: 20, stepdownMM: 5 },
    moves: [
      { kind: 'rapid', x: 30, y: 30, z: 20 },
      { kind: 'plunge', x: 30, y: 30, z: -46 },
      { kind: 'rapid', x: 30, y: 30, z: 20 },
    ],
    stats: { moveCount: 3, cuttingLengthMM: 66, rapidLengthMM: 66, estimatedTimeSec: 8, minZMM: -46, maxZMM: 20 },
  };
  assert.throws(
    () => emitGatedGCode([deepPlungeTp], {
      mode: 'release',
      dialect: 'fanuc',
      verification: {
        stock: { ...stock, fixtures },
        clearance: { stock, fixtures, holder, startPosition: [0, 0, 20] },
      },
    }),
    CamGCodeReleaseGateError,
  );

  // 2. Cutting (G1) move straight through VISE_JAW (Y=2, Z=5)
  const viseCutTp = {
    operation: 'profile-2d',
    tool,
    params: { spindleRpm: 10000, feedRateMMPerMin: 600, safeZMM: 20, stepdownMM: 5 },
    moves: [
      { kind: 'rapid', x: 10, y: 20, z: 20 },
      { kind: 'plunge', x: 10, y: 20, z: 5 },
      { kind: 'cut', x: 10, y: 2, z: 5 },
      { kind: 'rapid', x: 10, y: 2, z: 20 },
    ],
    stats: { moveCount: 4, cuttingLengthMM: 33, rapidLengthMM: 15, estimatedTimeSec: 5, minZMM: 5, maxZMM: 20 },
  };
  assert.throws(
    () => emitGatedGCode([viseCutTp], {
      mode: 'release',
      dialect: 'fanuc',
      verification: {
        stock: { ...stock, fixtures },
        clearance: { stock, fixtures, holder, startPosition: [0, 0, 20] },
      },
    }),
    CamGCodeReleaseGateError,
  );

  // 3. validateGCodeRapidClearance parses G2/G3 modals: helical G2 after G0 is NOT a diagonal rapid descent,
  // and full-circle G2 I10 J0 (with X/Y/Z omitted) detects fixture collision along the swept arc bulge.
  const helicalArcGcode = [
    'G21 G90 G94 G17',
    'G0 Z20',
    'G0 X20 Y20',
    'G1 Z10 F600',
    'G2 X20 Y20 Z6 I5 J0',
    'G0 Z20',
    'M30',
  ].join('\n');
  const helicalCheck = validateGCodeRapidClearance(helicalArcGcode, tool, {
    dialect: 'fanuc',
    units: 'mm',
    startPosition: [0, 0, 20],
    fixtures: [{ id: 'VISE_JAW', min: [0, 0, 0], max: [60, 5, 14] }],
  });
  assert.equal(helicalCheck.ok, true, `helical G2 must not false-trigger diagonal rapid descent: ${JSON.stringify(helicalCheck)}`);
  assert.equal(helicalCheck.feedMovesChecked, 2);

  const fullCircleHitGcode = [
    'G21 G90 G94 G17',
    'G0 Z20',
    'G0 X20 Y12',
    'G1 Z5 F600',
    'G2 I0 J-10', // full circle centered at (20, 2) sweeps down to Y=-8 through VISE_JAW (Y: 0..5)
    'G0 Z20',
    'M30',
  ].join('\n');
  const arcHitCheck = validateGCodeRapidClearance(fullCircleHitGcode, tool, {
    dialect: 'fanuc',
    units: 'mm',
    startPosition: [0, 0, 20],
    fixtures: [{ id: 'VISE_JAW', min: [0, 0, 0], max: [60, 5, 14] }],
  });
  assert.equal(arcHitCheck.ok, false);
  assert.ok(arcHitCheck.collisions.some(c => c.target === 'fixture' && c.fixtureId === 'VISE_JAW'));

  // 4. G18 (XZ plane viewed from +Y, right-handed ZX):
  // From (0, 20, 0) to (20, 20, 0) with center (10, 20, 0):
  // - G3 (CCW from +Y) arcs through +Z (reaches Z = +10) -> hits UPPER_CLAMP (Z: 7..12), clears LOWER_TABLE (Z: -12..-7)
  // - G2 (CW from +Y) arcs through -Z (reaches Z = -10) -> hits LOWER_TABLE (Z: -12..-7), clears UPPER_CLAMP (Z: 7..12)
  const g18UpperClamp = [{ id: 'UPPER_CLAMP', min: [8, 15, 7], max: [12, 25, 12] }];
  const g18LowerTable = [{ id: 'LOWER_TABLE', min: [8, 15, -12], max: [12, 25, -7] }];
  const g18Opts = (fx) => ({
    dialect: 'fanuc',
    units: 'mm',
    startPosition: [0, 20, 20],
    fixtures: fx,
  });

  for (const arcSpec of ['I10 K0', 'R10']) {
    const g3Code = ['G21 G90 G94 G18', 'G0 X0 Y20', 'G1 Z0 F600', `G3 X20 Z0 ${arcSpec}`, 'G0 Z20', 'M30'].join('\n');
    const g2Code = ['G21 G90 G94 G18', 'G0 X0 Y20', 'G1 Z0 F600', `G2 X20 Z0 ${arcSpec}`, 'G0 Z20', 'M30'].join('\n');

    const g3Upper = validateGCodeRapidClearance(g3Code, tool, g18Opts(g18UpperClamp));
    const g3Lower = validateGCodeRapidClearance(g3Code, tool, g18Opts(g18LowerTable));
    assert.equal(g3Upper.ok, false, `G18 G3 (${arcSpec}) must arc through +Z and hit UPPER_CLAMP`);
    assert.ok(g3Upper.collisions.some(c => c.fixtureId === 'UPPER_CLAMP'));
    assert.equal(g3Lower.ok, true, `G18 G3 (${arcSpec}) must clear LOWER_TABLE: ${JSON.stringify(g3Lower)}`);

    const g2Lower = validateGCodeRapidClearance(g2Code, tool, g18Opts(g18LowerTable));
    const g2Upper = validateGCodeRapidClearance(g2Code, tool, g18Opts(g18UpperClamp));
    assert.equal(g2Lower.ok, false, `G18 G2 (${arcSpec}) must arc through -Z and hit LOWER_TABLE`);
    assert.ok(g2Lower.collisions.some(c => c.fixtureId === 'LOWER_TABLE'));
    assert.equal(g2Upper.ok, true, `G18 G2 (${arcSpec}) must clear UPPER_CLAMP: ${JSON.stringify(g2Upper)}`);
  }

  // Non-180° G18 R-mode arc (R=15, chord=20 -> bulge = 3.82 mm) exercises h > 0 center-side sign.
  // Tool flute extends [z, z + 12]: G3 (z=+3.82 -> flute [3.82, 15.82]) hits Z: 14..18 & clears Z: -5..-2;
  // G2 (z=-3.82 -> flute [-3.82, 8.18]) hits Z: -5..-2 & clears Z: 14..18.
  const g18UpperShallow = [{ id: 'UPPER_SHALLOW', min: [9, 15, 14], max: [11, 25, 18] }];
  const g18LowerShallow = [{ id: 'LOWER_SHALLOW', min: [9, 15, -5], max: [11, 25, -2] }];
  const g3R15 = ['G21 G90 G94 G18', 'G0 X0 Y20', 'G1 Z0 F600', 'G3 X20 Z0 R15', 'G0 Z20', 'M30'].join('\n');
  const g2R15 = ['G21 G90 G94 G18', 'G0 X0 Y20', 'G1 Z0 F600', 'G2 X20 Z0 R15', 'G0 Z20', 'M30'].join('\n');
  assert.equal(validateGCodeRapidClearance(g3R15, tool, g18Opts(g18UpperShallow)).ok, false);
  assert.equal(validateGCodeRapidClearance(g3R15, tool, g18Opts(g18LowerShallow)).ok, true);
  assert.equal(validateGCodeRapidClearance(g2R15, tool, g18Opts(g18LowerShallow)).ok, false);
  assert.equal(validateGCodeRapidClearance(g2R15, tool, g18Opts(g18UpperShallow)).ok, true);
});
