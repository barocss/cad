import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_MACHINE_DEFINITIONS,
  CAM_MACHINE_DEFINITION_SCHEMA,
  convertVectricPostProcessor,
  deserializeMachineDefinition,
  emitGCode,
  generateProfileToolpath2D,
  serializeMachineDefinition,
  validateCamToolpathClearance,
  validateGCodeAgainstMachine,
  validateGCodeRapidClearance,
  validateToolpathAgainstMachine,
} from '../src/index.ts';

const SAMPLE_VECTRIC_PP = `
+ Sample Vectric-family post-processor file
POST_NAME = "ShopMill 3Axis Metric ATC"
FILE_EXTENSION = "nc"
UNITS = "MM"
MAX_SPINDLE_RPM = 18000
MAX_FEED_RATE = 6000
TRAVEL_X = -250 250
TRAVEL_Y = -150 150
TRAVEL_Z = -100 100
VAR X_POSITION = [X|A|X|1.4]
VAR LASER_POWER = [S|C|S|1.0]
+ Vendor scripting line that must NEVER be executed
eval("globalThis.__BAROCSS_SCRIPT_EXECUTED = true")

begin HEADER
"%"
"G17 G40 G80"
"M08"
"G54 [TOOLPATH_NOTES]"

begin TOOLCHANGE
"T[T] M06"

begin ROTARY_WRAP
"G0 A[A]"

begin FOOTER
"M09"
"M05"
"M30"
"%"
`;

test('#3750: Vectric .pp converter produces machine + postConfig + complete report without executing scripts', () => {
  const res = convertVectricPostProcessor(SAMPLE_VECTRIC_PP);
  assert.equal(globalThis.__BAROCSS_SCRIPT_EXECUTED, undefined, 'Converter must never execute vendor scripts');
  assert.equal(res.reviewRequired, true);
  assert.equal(res.canAutoApply, false);
  assert.equal(res.report.scriptExecutionDisabled, true);

  assert.equal(res.machine.schema, CAM_MACHINE_DEFINITION_SCHEMA);
  assert.equal(res.machine.reviewStatus, 'review-required');
  assert.equal(res.machine.postConfigId, res.postConfig.id);
  assert.equal(res.machine.units, 'mm');
  assert.equal(res.postConfig.decimals, 4);
  assert.equal(res.machine.toolMagazine.automaticToolChange, true);
  assert.equal(res.machine.limits.maxSpindleRpm, 18000);
  assert.equal(res.machine.limits.maxFeedRateMMPerMin, 6000);
  assert.deepEqual(res.machine.axes.x, { minMM: -250, maxMM: 250 });

  // Non-empty converted and dropped reports (zero silent omissions)
  assert.ok(res.report.converted.length >= 6);
  assert.ok(res.report.dropped.length >= 3, 'Expected dropped items for script, ROTARY_WRAP, LASER_POWER, FILE_EXTENSION');
  assert.ok(res.report.dropped.some(d => d.directive === 'VENDOR_SCRIPT'));
  assert.ok(res.report.dropped.some(d => d.directive.includes('ROTARY_WRAP')));

  // JSON roundtrip
  const rt = deserializeMachineDefinition(serializeMachineDefinition(res.machine));
  assert.deepEqual(rt, res.machine);
});

test('#3750: machine definition rejects out-of-envelope toolpaths, excessive feeds/RPM, and unapproved imports', () => {
  const smallMachine = BUILTIN_MACHINE_DEFINITIONS['desktop-grbl-3018']; // X: [-150, 150], maxFeed: 2000, maxRpm: 12000
  const tool = { number: 1, kind: 'flat-endmill', diameterMM: 6 };

  // Toolpath exceeding X travel (+220 > 150) and feed (3500 > 2000) and RPM (18000 > 12000)
  const badTp = generateProfileToolpath2D(
    tool,
    { spindleRpm: 18000, feedRateMMPerMin: 3500, safeZMM: 15, stepdownMM: 2 },
    { contour: [[0, 0], [220, 0], [220, 40], [0, 40]], topZMM: 5, bottomZMM: 1, side: 'outside' },
  );

  const mRes = validateToolpathAgainstMachine(badTp, smallMachine);
  assert.equal(mRes.ok, false);
  const codes = new Set(mRes.violations.map(v => v.code));
  assert.ok(codes.has('ENVELOPE_X_EXCEEDED'));
  assert.ok(codes.has('FEED_RATE_EXCEEDED'));
  assert.ok(codes.has('SPINDLE_RPM_EXCEEDED'));

  // Integrated into validateCamToolpathClearance
  const clr = validateCamToolpathClearance(badTp, { machine: smallMachine });
  assert.equal(clr.ok, false);
  assert.ok((clr.machineViolations?.length ?? 0) >= 3);

  // Integrated into G-code replay validation
  const gcode = emitGCode([badTp], { dialect: 'grbl' });
  const gcMachine = validateGCodeAgainstMachine(gcode, smallMachine);
  assert.equal(gcMachine.ok, false);
  assert.ok(gcMachine.violations.some(v => v.code === 'ENVELOPE_X_EXCEEDED'));

  const replay = validateGCodeRapidClearance(gcode, tool, { dialect: 'grbl', machine: smallMachine });
  assert.equal(replay.ok, false);
  assert.ok((replay.machineViolations?.length ?? 0) >= 1);

  // Unreviewed imported machine cannot be auto-applied
  const imported = convertVectricPostProcessor('POST_NAME = "Unreviewed"\nUNITS = "MM"\n');
  const unreviewedCheck = validateToolpathAgainstMachine(badTp, imported.machine);
  assert.equal(unreviewedCheck.ok, false);
  assert.ok(unreviewedCheck.violations.some(v => v.code === 'MACHINE_REVIEW_REQUIRED'));
  assert.ok(imported.report.defaulted.length >= 4);
});
