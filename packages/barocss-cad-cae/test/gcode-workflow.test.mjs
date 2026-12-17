import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generatePocketToolpath2D,
} from '../src/cam/cam-toolpath.ts';
import {
  listBuiltinCamMachines,
  runCamGCodeWorkflow,
} from '../src/cam/gcode-workflow.ts';
import { BUILTIN_MACHINE_DEFINITIONS } from '../src/cam/machine-definition.ts';

const makeCleanPocket = (opts = {}) => {
  const tool = { number: 1, kind: 'flat-endmill', diameterMM: 4, fluteLengthMM: 12 };
  const params = {
    spindleRpm: opts.spindleRpm ?? 10000,
    feedRateMMPerMin: opts.feedRateMMPerMin ?? 800,
    safeZMM: 6,
    stepdownMM: 2,
    stepoverRatio: 0.5,
  };
  const tp = generatePocketToolpath2D(tool, params, {
    boundary: opts.boundary ?? [[4, 4], [24, 4], [24, 16], [4, 16]],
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
  return { tp, stock };
};

test('runCamGCodeWorkflow returns preview artifact with machine default post dialect', () => {
  const machines = listBuiltinCamMachines();
  assert.ok(machines.length >= 3);

  const { tp } = makeCleanPocket();
  const res = runCamGCodeWorkflow([tp], {
    machine: 'haas-vf2-fanuc',
    programName: 'WF_PREVIEW',
  });
  assert.equal(res.ok, true);
  assert.equal(res.machineId, 'haas-vf2-fanuc');
  assert.equal(res.dialect, 'fanuc');
  assert.equal(res.policyState, 'preview');
  assert.equal(res.notForProduction, true);
  assert.ok(res.artifact.gcode.includes('NOT FOR PRODUCTION'));
});

test('runCamGCodeWorkflow rejects unknown machine id with MACHINE_NOT_FOUND', () => {
  const { tp } = makeCleanPocket();
  const res = runCamGCodeWorkflow([tp], { machine: 'no-such-machine' });
  assert.equal(res.ok, false);
  assert.equal(res.stage, 'machine');
  assert.equal(res.code, 'MACHINE_NOT_FOUND');
  assert.ok(res.reasons.length >= 1);
});

test('runCamGCodeWorkflow refuses release mode on machine travel violation', () => {
  const { tp } = makeCleanPocket({
    boundary: [[200, 4], [220, 4], [220, 16], [200, 16]], // exceeds desktop-grbl-3018 maxX=150
  });
  const res = runCamGCodeWorkflow([tp], {
    machine: 'desktop-grbl-3018',
    mode: 'release',
  });
  assert.equal(res.ok, false);
  assert.equal(res.stage, 'machine');
  assert.equal(res.code, 'MACHINE_LIMIT_VIOLATION');
  assert.ok(res.reasons.length >= 1);
  assert.ok((res.violations ?? []).some(v => v.severity === 'error'));
});

test('runCamGCodeWorkflow refuses release mode when verification evidence is missing', () => {
  const { tp } = makeCleanPocket();
  const res = runCamGCodeWorkflow([tp], {
    machine: 'linuxcnc-mill-3axis',
    mode: 'release',
  });
  assert.equal(res.ok, false);
  assert.equal(res.stage, 'release-gate');
  assert.equal(res.code, 'CAM_GCODE_RELEASE_REFUSED');
  assert.equal(res.policyState, 'preview');
  assert.ok(res.reasons.length >= 3);
});

test('runCamGCodeWorkflow allows release mode when machine limits and all gate checks pass', () => {
  const { tp, stock } = makeCleanPocket();
  const res = runCamGCodeWorkflow([tp], {
    machine: BUILTIN_MACHINE_DEFINITIONS['desktop-grbl-3018'],
    dialect: 'grbl',
    mode: 'release',
    programName: 'WF_RELEASE',
    verification: {
      stock,
      clearance: { stockTopZMM: 0, safeZMM: 6 },
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.machineId, 'desktop-grbl-3018');
  assert.equal(res.dialect, 'grbl');
  assert.equal(res.notForProduction, false);
  assert.ok(res.policyState === 'verified' || res.policyState === 'releasable');
  assert.equal(res.artifact.verification.allPassed, true);
});
