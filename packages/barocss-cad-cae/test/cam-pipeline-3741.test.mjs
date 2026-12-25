import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_MACHINE_DEFINITIONS,
  CAM_PIPELINE_JOB_SCHEMA,
  buildCamJobFromFeatures,
  validateContourForOffset,
} from '../src/index.ts';

const MILL_6 = { number: 1, kind: 'flat-endmill', diameterMM: 6, flutes: 3 };
const DRILL_4 = { number: 2, kind: 'drill', diameterMM: 4, flutes: 2 };
const PARAMS = {
  spindleRpm: 10000,
  feedRateMMPerMin: 1000,
  plungeRateMMPerMin: 350,
  safeZMM: 20,
  retractZMM: 12,
  stepdownMM: 2,
  stepoverRatio: 0.4,
};

test('#3741: single pipeline converts pocket + drill + helix hole + skips open step & too-narrow pocket deterministically', () => {
  const input = {
    jobName: 'BRACKET_PIPELINE_3741',
    stock: { minX: 0, minY: 0, maxX: 100, maxY: 60, stockTopZMM: 10, stockBottomZMM: 0, nx: 40, ny: 40 },
    millTool: MILL_6,
    drillTool: DRILL_4,
    params: PARAMS,
    machine: BUILTIN_MACHINE_DEFINITIONS['haas-vf2-fanuc'],
    simulateZMap: true,
    features: [
      {
        id: 'pocket-main',
        kind: 'pocket',
        setup: '+Z',
        topZMM: 10,
        bottomZMM: 5,
        contour: [[10, 10], [50, 10], [50, 40], [10, 40]],
      },
      {
        id: 'hole-mount-4',
        kind: 'hole',
        setup: '+Z',
        topZMM: 10,
        bottomZMM: 0,
        center: [70, 20],
        diameterMM: 4,
      },
      {
        id: 'hole-bore-12',
        kind: 'hole',
        setup: '+Z',
        topZMM: 10,
        bottomZMM: 2,
        center: [75, 42],
        diameterMM: 12,
      },
      {
        id: 'step-open-1',
        kind: 'step',
        setup: '+Z',
        topZMM: 10,
        bottomZMM: 6,
        openBoundary: true,
      },
      {
        id: 'pocket-too-narrow',
        kind: 'pocket',
        setup: '+Z',
        topZMM: 10,
        bottomZMM: 6,
        contour: [[85, 5], [89, 5], [89, 15], [85, 15]], // width 4mm < tool 6mm
      },
    ],
  };

  const job1 = buildCamJobFromFeatures(input);
  const job2 = buildCamJobFromFeatures(input);

  assert.equal(job1.schema, CAM_PIPELINE_JOB_SCHEMA);
  assert.equal(job1.canonicalEngine, '@barocss/cad-cae/cam');
  assert.equal(job1.jobHash, job2.jobHash, 'Pipeline jobHash must be deterministic');
  assert.equal(job1.operations.length, 3);
  assert.deepEqual(
    job1.operations.map(o => [o.featureId, o.toolpath.operation]),
    [
      ['pocket-main', 'pocket-2d'],
      ['hole-mount-4', 'drill'],
      ['hole-bore-12', 'helix-bore'],
    ],
  );
  assert.equal(job1.skipped.length, 2);
  assert.ok(job1.skipped.some(s => s.featureId === 'step-open-1' && s.code === 'UNSUPPORTED_OPEN_FEATURE'));
  assert.ok(job1.skipped.some(s => s.featureId === 'pocket-too-narrow' && s.code === 'TOOL_TOO_LARGE'));
  assert.equal(job1.validation.ok, true);
  assert.equal(job1.validation.allClearanceOk, true);
  assert.equal(job1.validation.allMachineLimitsOk, true);
});

test('#3741: offset robustness corpus rejects self-intersecting, degenerate, and too-narrow contours with typed errors', () => {
  // 1. Bowtie self-intersecting polygon
  const bowtie = validateContourForOffset([[0, 0], [20, 20], [20, 0], [0, 20]], 3);
  assert.equal(bowtie.ok, false);
  assert.equal(bowtie.code, 'SELF_INTERSECTING_OFFSET');

  // 2. Collinear zero-area sliver
  const sliver = validateContourForOffset([[0, 0], [10, 0], [20, 0]], 2);
  assert.equal(sliver.ok, false);
  assert.equal(sliver.code, 'INVALID_GEOMETRY');

  // 3. Narrow channel < 2 * offset
  const narrow = validateContourForOffset([[0, 0], [5, 0], [5, 30], [0, 30]], 3);
  assert.equal(narrow.ok, false);
  assert.equal(narrow.code, 'TOOL_TOO_LARGE');

  // 4. Valid CCW rectangle passes
  const valid = validateContourForOffset([[0, 0], [30, 0], [30, 20], [0, 20]], 3);
  assert.equal(valid.ok, true);
  assert.ok(Math.abs(valid.areaMM2 - 600) < 1e-6);
});

test('#5449: pipeline refuses zero-clearance endmill plunge into equal-diameter internal hole while allowing matching drill', () => {
  const mill16 = { number: 1, kind: 'flat-endmill', diameterMM: 16, flutes: 3 };
  const drill16 = { number: 2, kind: 'drill', diameterMM: 16, flutes: 2 };
  const hole16 = {
    id: 'center-hole-16',
    kind: 'hole',
    setup: '+Z',
    topZMM: 25,
    bottomZMM: 0,
    center: [40, 30],
    diameterMM: 16,
  };

  // Without matching drill, a Ø16 flat-endmill must NOT plunge-drill a Ø16 hole (0 mm radial clearance)
  const skippedJob = buildCamJobFromFeatures({
    jobName: 'ZERO_CLEARANCE_HOLE',
    millTool: mill16,
    params: { ...PARAMS, safeZMM: 37, retractZMM: 27, stepdownMM: 10 },
    features: [hole16],
  });
  assert.equal(skippedJob.operations.length, 0);
  assert.equal(skippedJob.skipped.length, 1);
  assert.equal(skippedJob.skipped[0].code, 'TOOL_TOO_LARGE');
  assert.match(skippedJob.skipped[0].reason, /zero\/insufficient radial clearance/i);

  // With a matching Ø16 drill tool, the hole is drilled safely
  const drilledJob = buildCamJobFromFeatures({
    jobName: 'MATCHING_DRILL_HOLE',
    millTool: mill16,
    drillTool: drill16,
    params: { ...PARAMS, safeZMM: 37, retractZMM: 27, stepdownMM: 10 },
    features: [hole16],
  });
  assert.equal(drilledJob.operations.length, 1);
  assert.equal(drilledJob.operations[0].toolpath.operation, 'drill');
  assert.equal(drilledJob.skipped.length, 0);
});
