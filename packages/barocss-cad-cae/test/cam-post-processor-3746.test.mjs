import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  BUILTIN_POST_CONFIGS,
  CAM_POST_CONFIG_SCHEMA,
  createCustomPostConfig,
  createDefaultToolLibrary,
  deserializePostConfig,
  emitGCode,
  emitGatedGCode,
  generatePocketToolpath2D,
  getBuiltinPostConfig,
  postProcessFiveAxisRtcp,
  resolveLibraryTool,
  serializePostConfig,
  toCamToolSpec,
  validateGCodeRapidClearance,
  verifyGCodeReleaseBinding,
} from '../src/index.ts';

function makeSafeJob() {
  const lib = createDefaultToolLibrary();
  const flatEntry = resolveLibraryTool(lib, 'builtin-flat-6mm-3fl');
  const tool1 = toCamToolSpec(flatEntry);
  const tp = generatePocketToolpath2D(
    tool1,
    {
      spindleRpm: 12000,
      feedRateMMPerMin: 900,
      plungeRateMMPerMin: 250,
      stepdownMM: 1,
      stepoverRatio: 0.5,
      safeZMM: 12,
    },
    {
      boundary: [[10, 10], [40, 10], [40, 30], [10, 30]],
      topZMM: 0,
      bottomZMM: -2,
      finishPerimeter: true,
    },
  );
  const stock = {
    minX: 0,
    minY: 0,
    maxX: 60,
    maxY: 50,
    stockTopZMM: 0,
    stockBottomZMM: -10,
    nx: 40,
    ny: 40,
  };
  return { lib, flatEntry, tool1, tp, stock };
}

test('#3746: same job emits dialect-accurate Fanuc, GRBL, and LinuxCNC G-code and passes re-parse validation', () => {
  const { tool1, tp } = makeSafeJob();

  // Fanuc: % delimiters, O-word, T1 M06, M08/M09 coolant
  const fanucCode = emitGCode([tp], {
    programName: 'O4201',
    dialect: 'fanuc',
    coolant: 'flood',
  });
  assert.ok(fanucCode.startsWith('%\nO4201\n'));
  assert.ok(fanucCode.includes('T1 M06'));
  assert.ok(fanucCode.includes('M08'));
  assert.ok(fanucCode.includes('M09'));
  assert.ok(fanucCode.trimEnd().endsWith('%'));
  const fanucCheck = validateGCodeRapidClearance(fanucCode, tool1, { dialect: 'fanuc' });
  assert.equal(fanucCheck.ok, true, `Fanuc replay failed: ${fanucCheck.modalErrors.join('; ')}`);

  // GRBL: no %, no M6, explicit G94, M8/M9 coolant
  const grblCode = emitGCode([tp], {
    programName: 'PART_A',
    dialect: 'grbl',
    coolant: 'flood',
  });
  assert.ok(!grblCode.includes('%'));
  assert.ok(!grblCode.includes('M6') && !grblCode.includes('M06'));
  assert.ok(grblCode.includes('G90 G21 G17 G94'));
  assert.ok(grblCode.includes('M8'));
  assert.ok(grblCode.includes('M9'));
  const grblCheck = validateGCodeRapidClearance(grblCode, tool1, { dialect: 'grbl' });
  assert.equal(grblCheck.ok, true, `GRBL replay failed: ${grblCheck.modalErrors.join('; ')}`);

  // LinuxCNC: % delimiters, RS274NGC safe start (G40 G49 G54 G64 P0.05 G80 G94), T1 M6 + G43 H1, M7 mist support
  const linuxCncCode = emitGCode([tp], {
    programName: 'PART_A',
    dialect: 'linuxcnc',
    coolant: 'mist',
  });
  assert.ok(linuxCncCode.startsWith('%\n'));
  assert.ok(linuxCncCode.includes('G90 G21 G17 G40 G49 G54 G64 P0.05 G80 G94'));
  assert.ok(linuxCncCode.includes('T1 M6'));
  assert.ok(linuxCncCode.includes('G43 H1'));
  assert.ok(linuxCncCode.includes('M7'));
  assert.ok(linuxCncCode.includes('M9'));
  const linuxCheck = validateGCodeRapidClearance(linuxCncCode, tool1, { dialect: 'linuxcnc' });
  assert.equal(linuxCheck.ok, true, `LinuxCNC replay failed: ${linuxCheck.modalErrors.join('; ')}`);
});

test('#3746: multi-tool program succeeds on LinuxCNC/Fanuc and is rejected on stock GRBL', () => {
  const { lib, tp } = makeSafeJob();
  const tool2 = toCamToolSpec(resolveLibraryTool(lib, 'builtin-ball-4mm-2fl'));
  const tp2 = { ...tp, operation: 'finish_pocket', tool: tool2 };

  const linuxMulti = emitGCode([tp, tp2], {
    dialect: 'linuxcnc',
    coolantOverrides: { [tp.operation]: 'flood', finish_pocket: 'mist' },
  });
  assert.ok(linuxMulti.includes('T1 M6'));
  assert.ok(linuxMulti.includes('G43 H1'));
  assert.ok(linuxMulti.includes('T2 M6'));
  assert.ok(linuxMulti.includes('G43 H2'));
  assert.ok(linuxMulti.includes('M8'));
  assert.ok(linuxMulti.includes('M7'));
  const check = validateGCodeRapidClearance(linuxMulti, tp.tool, { dialect: 'linuxcnc' });
  assert.equal(check.ok, true, `LinuxCNC multi-tool replay failed: ${check.modalErrors.join('; ')}`);

  assert.throws(
    () => emitGCode([tp, tp2], { dialect: 'grbl' }),
    /one preinstalled tool/i,
  );
});

test('#3746: inch units (G20), coolant overrides, and config-aware re-parse validation', () => {
  const { tool1, tp } = makeSafeJob();
  const inchConfig = createCustomPostConfig('linuxcnc', {
    id: 'linuxcnc-inch',
    units: 'inch',
    decimals: 4,
    coolant: { defaultMode: 'flood' },
  });

  // Serialize/deserialize round-trip
  const restored = deserializePostConfig(serializePostConfig(inchConfig));
  assert.equal(restored.schema, CAM_POST_CONFIG_SCHEMA);
  assert.equal(restored.units, 'inch');
  assert.equal(restored.id, 'linuxcnc-inch');

  const inchCode = emitGCode([tp], { postConfig: restored });
  assert.ok(inchCode.includes('G20'), 'inch post must emit G20');
  assert.ok(!inchCode.includes('G21'), 'inch post must not emit G21');

  // Fixture at Z=[0, 8] mm is below safeZ=12mm (0.4724 in), so inch replay converted to mm passes
  const safeFixture = [{ id: 'clamp-side', min: [0, 0, 0], max: [8, 8, 8] }];
  const okReplay = validateGCodeRapidClearance(inchCode, tool1, {
    postConfig: restored,
    fixtures: safeFixture,
    startPosition: [0, 0, 12],
  });
  assert.equal(okReplay.ok, true, `Inch replay should pass: ${okReplay.modalErrors.join('; ')}`);

  // Unit mismatch detection (G20 program checked against mm postConfig)
  const mismatch = validateGCodeRapidClearance(inchCode, tool1, {
    postConfig: getBuiltinPostConfig('linuxcnc'),
    units: 'mm',
  });
  assert.equal(mismatch.ok, false);
  assert.ok(mismatch.modalErrors.some(e => e.includes('Unit mismatch')));

  // Unsupported mist coolant (M7) on stock GRBL is caught by re-parse validator
  const badGrblMist = 'G90 G21 G17 G94\nS10000 M3\nM7\nG0 Z10\nG1 X10 F500\nM9\nM5\nM30\n';
  const mistCheck = validateGCodeRapidClearance(badGrblMist, tool1, { dialect: 'grbl' });
  assert.equal(mistCheck.ok, false);
  assert.ok(mistCheck.modalErrors.some(e => e.includes('mist coolant')));

  // Unclosed coolant before M30 is caught
  const unclosedCoolant = 'G90 G21 G17 G94\nS10000 M3\nM8\nG0 Z10\nG1 X10 F500\nM5\nM30\n';
  const unclosedCheck = validateGCodeRapidClearance(unclosedCoolant, tool1, { dialect: 'linuxcnc' });
  assert.equal(unclosedCheck.ok, false);
  assert.ok(unclosedCheck.modalErrors.some(e => e.includes('coolant was still active')));
});

test('#3746 + #3742: header template receives jobHash and policyState from release gate', () => {
  const { tp, stock } = makeSafeJob();
  const customPost = createCustomPostConfig('linuxcnc', {
    id: 'shop-linuxcnc',
    headerTemplate: [
      '{programName} ({postId}/{dialect}/{units})',
      'GATE_STATE={policyState} JOB_HASH={jobHash}',
    ],
    coolant: { defaultMode: 'flood' },
  });

  const artifact = emitGatedGCode([tp], {
    programName: 'BRACKET_01',
    postConfig: customPost,
    mode: 'release',
    verification: {
      stock,
      clearance: { stock, startPosition: [0, 0, 12] },
      replay: { startPosition: [0, 0, 12] },
    },
  });

  assert.equal(artifact.dialect, 'linuxcnc');
  assert.equal(artifact.postId, 'shop-linuxcnc');
  assert.equal(artifact.policyState, 'releasable');
  assert.equal(artifact.notForProduction, false);
  assert.match(artifact.jobHash, /^[0-9a-f]{64}$/);
  assert.ok(artifact.gcode.includes(`GATE_STATE=releasable JOB_HASH=${artifact.jobHash}`));
  assert.ok(artifact.gcode.includes(`JOB SHA256: ${artifact.jobHash}`));
  assert.equal(verifyGCodeReleaseBinding(artifact).valid, true);
});

test('#3746 + #3745: 5-axis post-processor reads tool and spindle from tool library/options (no hardcoded literals)', () => {
  const lib = createDefaultToolLibrary();
  const ballTool = resolveLibraryTool(lib, 'builtin-ball-4mm-2fl');
  const waypoints = [
    { tipMM: [10, 20, 5], toolAxis: [0, 0, 1], aDeg: 0, cDeg: 0 },
    { tipMM: [12, 20, 4.5], toolAxis: [0.1, 0, 0.995], aDeg: 5.739, cDeg: 0 },
  ];

  const siemens = postProcessFiveAxisRtcp(waypoints, 'siemens-traori', 800, {
    tool: ballTool,
    spindleRpm: 16500,
    programComment: 'CUSTOM 5-AXIS JOB',
    coolant: 'mist',
    policyState: 'verified',
    jobHash: 'abc123',
  });
  assert.ok(siemens.includes(`T="${ballTool.name}" M6`));
  assert.ok(siemens.includes('S16500 M3'));
  assert.ok(siemens.includes('M7'));
  assert.ok(siemens.includes('M9'));
  assert.ok(siemens.some(l => l.includes('POLICY: VERIFIED | JOB: abc123')));
  assert.ok(!siemens.some(l => l.includes('BALL_R3_TAPER') || l.includes('S14000')));

  const fanuc = postProcessFiveAxisRtcp(waypoints, 'fanuc-g43.4', 800, {
    tool: ballTool,
    spindleRpm: 16500,
    programNumber: '7777',
    programComment: 'CUSTOM 5-AXIS JOB',
  });
  assert.ok(fanuc[0] === 'O7777 (CUSTOM 5-AXIS JOB)');
  assert.ok(fanuc.includes('T02 M06'));
  assert.ok(fanuc.includes('S16500 M03'));
  assert.ok(fanuc.includes('G43.4 H2'));
  assert.ok(!fanuc.some(l => l.includes('O5001') || l.includes('S14000')));
});

test('#3746: post-processor dialect guide exists and documents LinuxCNC vs GRBL', () => {
  assert.ok(BUILTIN_POST_CONFIGS.fanuc && BUILTIN_POST_CONFIGS.grbl && BUILTIN_POST_CONFIGS.linuxcnc);
  const guidePath = resolve(process.cwd(), '../../docs/cam-post-processor-guide.md');
  const content = readFileSync(guidePath, 'utf-8');
  assert.ok(content.includes('LinuxCNC'));
  assert.ok(content.includes('GRBL'));
  assert.ok(content.includes('G43 H'));
  assert.ok(content.includes('{jobHash}'));
  assert.ok(content.includes('{policyState}'));
});

test('#5449: Fanuc/GRBL/LinuxCNC emit active WCS (G54 default, G55-G59 configurable), Fanuc emits G43 Hn Z... & G49/G91 G28 Z0, and GRBL multi-tool safety works', () => {
  const { lib, tool1, tp } = makeSafeJob();
  const tool3 = { ...toCamToolSpec(resolveLibraryTool(lib, 'builtin-ball-4mm-2fl')), number: 3 };
  const tp2 = { ...tp, operation: 'finish_pocket', tool: tool3 };

  // 1. Default G54 across all 3 dialects + Fanuc G43 H1 Z... before G0 Z12 + G49 / G91 G28 Z0 footer
  const fanucSingle = emitGCode([tp], { programName: 'O25', dialect: 'fanuc' });
  assert.ok(fanucSingle.includes('G54'), 'Fanuc safe start must emit G54');
  const t1Idx = fanucSingle.indexOf('T1 M06');
  const g43Idx = fanucSingle.indexOf('G43 H1 Z12');
  const firstG0ZIdx = fanucSingle.indexOf('G0 Z12');
  assert.ok(t1Idx >= 0 && g43Idx > t1Idx, 'Fanuc must emit G43 H1 Z12 after T1 M06');
  assert.ok(firstG0ZIdx > g43Idx, 'Fanuc must emit G43 H1 Z12 before G0 Z12 approach');
  assert.ok(fanucSingle.includes('G49\nG91 G28 Z0\nG90\nM30'), 'Fanuc footer must cancel H offset (G49) and retract safely (G91 G28 Z0 -> G90)');

  const grblSingle = emitGCode([tp], { programName: 'PART_A', dialect: 'grbl' });
  assert.ok(grblSingle.includes('G90 G21 G17 G94 G54'), 'GRBL safe start must emit G54');

  // 2. Configurable WCS (G55..G59) and invalid WCS rejection
  const fanucG55 = emitGCode([tp], { dialect: 'fanuc', wcs: 'G55' });
  assert.ok(fanucG55.includes('G55') && !fanucG55.includes('G54'));
  const grblG59 = emitGCode([tp], { dialect: 'grbl', wcs: 'G59' });
  assert.ok(grblG59.includes('G59') && !grblG59.includes('G54'));
  assert.throws(() => createCustomPostConfig('fanuc', { wcs: 'G99' }), /PostConfig wcs must be one of/);

  // 3. Fanuc multi-tool: G49 + G91 G28 Z0 + G90 before T3 M06, then G43 H3 Z12 before Z approach
  const fanucMulti = emitGCode([tp, tp2], { dialect: 'fanuc' });
  const t3Idx = fanucMulti.indexOf('T3 M06');
  const g43H3Idx = fanucMulti.indexOf('G43 H3 Z12');
  assert.ok(t3Idx > g43Idx, 'T3 M06 must follow T1 operation');
  assert.ok(fanucMulti.slice(g43Idx, t3Idx).includes('G49\nG91 G28 Z0\nG90'), 'Fanuc must cancel H offset and retract safely before T3 M06');
  assert.ok(g43H3Idx > t3Idx, 'Fanuc must emit G43 H3 Z12 after T3 M06');
  const fanucMultiCheck = validateGCodeRapidClearance(fanucMulti, tool1, {
    dialect: 'fanuc',
    requireSafetyModals: true,
    toolTable: new Map([[1, tool1], [3, tool3]]),
  });
  assert.equal(fanucMultiCheck.ok, true, `Fanuc multi-tool replay failed: ${fanucMultiCheck.modalErrors.join('; ')}`);

  // 4. Custom GRBL with manual tool-change mode (requireSingleTool: false) emits safe M0 pause
  const grblManualPost = createCustomPostConfig('grbl', {
    id: 'grbl-manual-tc',
    toolChange: { requireSingleTool: false },
  });
  const grblManual = emitGCode([tp, tp2], { postConfig: grblManualPost });
  assert.ok(grblManual.includes('M5\nG0 Z12\n(MANUAL TOOL CHANGE: T3'), 'Manual GRBL tool change must stop spindle and retract to safeZ');
  assert.ok(grblManual.includes('\nM0\n'), 'Manual GRBL tool change must emit M0 pause');
  assert.doesNotMatch(grblManual, /\bM0?6\b/, 'Manual GRBL post must not emit unsupported M6/M06');
  const grblManualCheck = validateGCodeRapidClearance(grblManual, tool1, {
    postConfig: grblManualPost,
    requireSafetyModals: true,
    toolTable: new Map([[1, tool1], [3, tool3]]),
  });
  assert.equal(grblManualCheck.ok, true, `GRBL manual multi-tool replay failed: ${grblManualCheck.modalErrors.join('; ')}`);
});
