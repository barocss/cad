import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CAM_JOB_MCP_REFUSAL_CODES,
  CAM_JOB_MCP_REPORT_SCHEMA,
  CAM_JOB_MCP_TOOLS,
  CAM_JOB_MCP_TOOL_NAMES,
  CAM_JOB_SPEC_SCHEMA,
  handleCamJobMcpTool,
  parseCamJobSpec,
  serializeCamJobSpec,
} from '../src/cam/cam-job-mcp.ts';

function makeSampleJobArgs() {
  return {
    jobName: 'bracket-pocket-drill',
    setup: 'Setup1',
    stock: {
      minX: -10,
      minY: -10,
      maxX: 90,
      maxY: 70,
      stockTopZMM: 10,
      stockBottomZMM: 0,
      nx: 20,
      ny: 20,
    },
    millTool: { number: 1, kind: 'flat-endmill', diameterMM: 6 },
    drillTool: { number: 2, kind: 'drill', diameterMM: 5 },
    params: {
      spindleRpm: 12000,
      feedRateMMPerMin: 800,
      plungeRateMMPerMin: 250,
      safeZMM: 20,
      stepdownMM: 2,
      stepoverRatio: 0.4,
    },
    coolant: 'flood',
    postDialect: 'fanuc',
    operations: [],
  };
}

describe('cam-job-mcp (#3743)', () => {
  it('exposes manufacturing offline MCP tool descriptors', () => {
    assert.equal(CAM_JOB_MCP_TOOLS.length, CAM_JOB_MCP_TOOL_NAMES.length);
    for (const tool of CAM_JOB_MCP_TOOLS) {
      assert.equal(tool.profile, 'manufacturing');
      assert.equal(tool.dataExport, 'offline');
      assert.equal(tool.inputSchema.additionalProperties, false);
    }
  });

  it('builds a pocket+hole job immutably, round-trips JSON, and yields deterministic jobHash', () => {
    const created = handleCamJobMcpTool('cam_job_create', makeSampleJobArgs());
    assert.equal(created.ok, true);
    assert.equal(created.schema, CAM_JOB_MCP_REPORT_SCHEMA);
    assert.equal(created.result.schema, CAM_JOB_SPEC_SCHEMA);

    const withPocket = handleCamJobMcpTool('cam_job_add_operation', {
      job: created.result,
      operation: {
        id: 'pocket-1',
        kind: 'pocket',
        setup: 'Setup1',
        topZMM: 10,
        bottomZMM: 6,
        contour: [
          [10, 10],
          [50, 10],
          [50, 40],
          [10, 40],
        ],
      },
    });
    assert.equal(withPocket.ok, true);
    assert.equal(created.result.operations.length, 0);

    const withHole = handleCamJobMcpTool('cam_job_add_operation', {
      job: withPocket.result,
      operation: {
        id: 'hole-1',
        kind: 'hole',
        setup: 'Setup1',
        topZMM: 10,
        bottomZMM: 0,
        center: [70, 30],
        diameterMM: 5,
      },
    });
    assert.equal(withHole.ok, true);
    assert.equal(withHole.result.operations.length, 2);

    const reloaded = parseCamJobSpec(serializeCamJobSpec(withHole.result));
    const runA = handleCamJobMcpTool('cam_job_generate_toolpaths', { job: withHole.result });
    const runB = handleCamJobMcpTool('cam_job_generate_toolpaths', { job: reloaded });
    assert.equal(runA.ok, true);
    assert.equal(runB.ok, true);
    assert.equal(runA.result.operationCount, 2);
    assert.equal(runA.result.skipped.length, 0);
    assert.equal(runA.result.jobHash, runB.result.jobHash);

    const preview = handleCamJobMcpTool('cam_job_emit_gcode', {
      job: reloaded,
      mode: 'preview',
    });
    assert.equal(preview.ok, true);
    assert.equal(preview.result.jobHash, runA.result.jobHash);
    assert.ok(preview.result.artifact.gcode.length > 0);
    assert.equal(preview.result.artifact.policyState, 'verified');

    const released = handleCamJobMcpTool('cam_job_emit_gcode', { job: reloaded, mode: 'release' });
    assert.equal(released.ok, true);
    assert.equal(released.result.artifact.policyState, 'releasable');
    assert.ok(released.result.artifact.gcode.length > 0);
  });

  it('returns structured skipped features for too-narrow pockets and typed refusals for bad calls', () => {
    const created = handleCamJobMcpTool('cam_job_create', makeSampleJobArgs());
    assert.equal(created.ok, true);

    const narrow = handleCamJobMcpTool('cam_job_add_operation', {
      job: created.result,
      operation: {
        id: 'tiny-pocket',
        kind: 'pocket',
        setup: 'Setup1',
        topZMM: 10,
        bottomZMM: 8,
        contour: [
          [0, 0],
          [4, 0],
          [4, 4],
          [0, 4],
        ],
      },
    });
    assert.equal(narrow.ok, true);

    const generated = handleCamJobMcpTool('cam_job_generate_toolpaths', {
      job: narrow.result,
    });
    assert.equal(generated.ok, true);
    assert.equal(generated.result.operationCount, 0);
    assert.equal(generated.result.skipped.length, 1);
    assert.equal(generated.result.skipped[0].featureId, 'tiny-pocket');

    const unknown = handleCamJobMcpTool('cam_nonexistent', {});
    assert.equal(unknown.ok, false);
    assert.equal(unknown.refusal.code, CAM_JOB_MCP_REFUSAL_CODES.UNKNOWN_TOOL);

    const emptyEmit = handleCamJobMcpTool('cam_job_emit_gcode', {
      job: created.result,
    });
    assert.equal(emptyEmit.ok, false);
    assert.equal(emptyEmit.refusal.code, CAM_JOB_MCP_REFUSAL_CODES.NO_OPERATIONS);
  });
});
