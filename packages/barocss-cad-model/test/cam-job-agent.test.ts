import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CAM_JOB_MCP_PROFILE,
  CAM_JOB_MCP_TOOL_NAMES,
  CAM_JOB_MCP_TOOLS,
  CAM_JOB_SCHEMA,
  CAM_JOB_VERSION,
  addCamJobOperation,
  camJobInputHash,
  createCamJob,
  emitCamJobGcode,
  handleCamJobMcpTool,
  parseCamJob,
  serializeCamJob,
  validateCamJob,
} from '../src/machining/camJobAgent.ts';

function sampleJob(releaseMode: 'preview-only' | 'gated-release' = 'gated-release') {
  const base = createCamJob({
    jobId: 'job-sample-01',
    name: 'Pocket and Drill Plate',
    releaseMode,
    stock: { minX: 0, minY: 0, maxX: 80, maxY: 60, topZMM: 20, bottomZMM: 0 },
    tools: [
      { id: 'em-6', number: 1, kind: 'flat-endmill', diameterMM: 6, flutes: 3 },
      { id: 'dr-5', number: 2, kind: 'drill', diameterMM: 5, flutes: 2 },
    ],
  });
  const withPocket = addCamJobOperation(base, {
    id: 'op-pocket-1',
    kind: 'pocket',
    featureRef: 'pocket_1',
    toolId: 'em-6',
    topZMM: 20,
    bottomZMM: 14,
    stepdownMM: 3,
    safeZMM: 30,
    feedRateMMPerMin: 900,
    spindleRpm: 12000,
    coolant: 'flood',
    widthMM: 20,
    center: [40, 30],
  });
  return addCamJobOperation(withPocket, {
    id: 'op-drill-1',
    kind: 'drill',
    featureRef: 'hole_1',
    toolId: 'dr-5',
    topZMM: 20,
    bottomZMM: 0,
    stepdownMM: 5,
    safeZMM: 30,
    feedRateMMPerMin: 350,
    spindleRpm: 6000,
    coolant: 'mist',
    diameterMM: 5,
    center: [15, 15],
  });
}

test('CAM job MCP tools expose canonical manufacturing profile definitions', () => {
  assert.deepEqual(
    CAM_JOB_MCP_TOOLS.map(t => t.name),
    [...CAM_JOB_MCP_TOOL_NAMES],
  );
  for (const tool of CAM_JOB_MCP_TOOLS) {
    assert.equal(tool.profile, CAM_JOB_MCP_PROFILE);
    assert.equal(tool.inputSchema.type, 'object');
  }
});

test('immutable chaining and JSON round-trip produce deterministic inputHash and gcodeHash', () => {
  const job = sampleJob('gated-release');
  assert.equal(job.schema, CAM_JOB_SCHEMA);
  assert.equal(job.version, CAM_JOB_VERSION);
  assert.equal(job.operations.length, 2);

  const json = serializeCamJob(job);
  const parsed = parseCamJob(json);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.equal(camJobInputHash(parsed.job), camJobInputHash(job));
  const first = emitCamJobGcode(job);
  const second = emitCamJobGcode(parsed.job);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(first.gcodeHash, second.gcodeHash);
  assert.equal(first.gcode, second.gcode);
  assert.match(first.gcode ?? '', /OP op-pocket-1 \| POCKET/);
  assert.match(first.gcode ?? '', /OP op-drill-1 \| DRILL/);
});

test('preview-only mode blocks G-code emission with RELEASE_GATE_BLOCKED', () => {
  const job = sampleJob('preview-only');
  const res = emitCamJobGcode(job);
  assert.equal(res.ok, false);
  assert.equal(res.refusals[0]?.code, 'RELEASE_GATE_BLOCKED');
});

test('invalid operations return typed refusals and skipped feature refs', () => {
  const base = createCamJob({
    jobId: 'job-bad-01',
    name: 'Refusal Check',
    stock: { minX: 0, minY: 0, maxX: 50, maxY: 50, topZMM: 10, bottomZMM: 0 },
    tools: [
      { id: 'em-10', number: 1, kind: 'flat-endmill', diameterMM: 10, flutes: 3 },
      { id: 'dr-4', number: 2, kind: 'drill', diameterMM: 4, flutes: 2 },
    ],
  });
  let job = addCamJobOperation(base, {
    id: 'op-narrow',
    kind: 'pocket',
    featureRef: 'narrow_pocket',
    toolId: 'em-10',
    topZMM: 10,
    bottomZMM: 5,
    stepdownMM: 2,
    safeZMM: 20,
    feedRateMMPerMin: 800,
    spindleRpm: 10000,
    coolant: 'none',
    widthMM: 8,
  });
  job = addCamJobOperation(job, {
    id: 'op-mismatch',
    kind: 'drill',
    featureRef: 'wrong_hole',
    toolId: 'dr-4',
    topZMM: 10,
    bottomZMM: 0,
    stepdownMM: 2,
    safeZMM: 20,
    feedRateMMPerMin: 300,
    spindleRpm: 5000,
    coolant: 'none',
    diameterMM: 6,
  });
  job = addCamJobOperation(job, {
    id: 'op-deep',
    kind: 'profile',
    featureRef: 'deep_step',
    toolId: 'dr-4',
    topZMM: 10,
    bottomZMM: 0,
    stepdownMM: 6,
    safeZMM: 20,
    feedRateMMPerMin: 300,
    spindleRpm: 5000,
    coolant: 'none',
  });

  const report = validateCamJob(job);
  assert.equal(report.ok, false);
  assert.deepEqual(
    report.refusals.map(r => r.code),
    ['TOOL_WIDER_THAN_POCKET', 'DRILL_DIAMETER_MISMATCH', 'STEPDOWN_EXCEEDS_TOOL'],
  );
  assert.deepEqual(report.skippedFeatures, ['narrow_pocket', 'wrong_hole', 'deep_step']);
});

test('MCP handler runs create, add_operation, validate, emit_gcode, and rejects unknown tool', () => {
  const created = handleCamJobMcpTool('cam_create_job', {
    jobId: 'job-mcp-01',
    name: 'MCP Job',
    releaseMode: 'gated-release',
    stock: { minX: 0, minY: 0, maxX: 40, maxY: 40, topZMM: 15, bottomZMM: 0 },
    tools: [{ id: 'em-6', number: 1, kind: 'flat-endmill', diameterMM: 6, flutes: 3 }],
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const createdData = created.data as { job: ReturnType<typeof sampleJob> };

  const added = handleCamJobMcpTool('cam_add_operation', {
    job: createdData.job,
    operation: {
      id: 'op-1',
      kind: 'profile',
      featureRef: 'outer_profile',
      toolId: 'em-6',
      topZMM: 15,
      bottomZMM: 10,
      stepdownMM: 2.5,
      safeZMM: 25,
      feedRateMMPerMin: 700,
      spindleRpm: 11000,
      coolant: 'flood',
    },
  });
  assert.equal(added.ok, true);
  if (!added.ok) return;
  const addedData = added.data as { job: ReturnType<typeof sampleJob> };

  const emitted = handleCamJobMcpTool('cam_emit_gcode', { job: addedData.job });
  assert.equal(emitted.ok, true);

  const unknown = handleCamJobMcpTool('cam_does_not_exist', {});
  assert.equal(unknown.ok, false);
  if (!unknown.ok) {
    assert.equal(unknown.refusals[0]?.code, 'UNKNOWN_MCP_TOOL');
  }
});
