import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DIGITAL_TWIN_OVERLAY_WGSL,
  TWIN_OVERLAY_FLOATS_PER_CHANNEL,
  TWIN_OVERLAY_BYTES_PER_CHANNEL,
  evaluateTwinThermalRgb,
  resolveTwinAnchor,
  packTwinOverlayUniforms,
  DigitalTwinRuntime,
  benchmarkDigitalTwinThroughput,
} from '../dist/viewer/index.js';

test('DIGITAL_TWIN_OVERLAY_WGSL defines thermal heatmap & Fresnel anomaly glow shader and packs 32-byte records', () => {
  assert.match(DIGITAL_TWIN_OVERLAY_WGSL, /@fragment\s+fn fs_digital_twin_overlay/);
  assert.match(DIGITAL_TWIN_OVERLAY_WGSL, /severityCode >= 1\.5/);
  assert.equal(TWIN_OVERLAY_FLOATS_PER_CHANNEL, 8);
  assert.equal(TWIN_OVERLAY_BYTES_PER_CHANNEL, 32);

  const [rNorm, gNorm, bNorm] = evaluateTwinThermalRgb(0.25, 'normal');
  const [rCrit, gCrit, bCrit] = evaluateTwinThermalRgb(0.95, 'critical');
  assert.ok(bNorm > rNorm, 'cool normal bearing should tint blue-cyan');
  assert.ok(rCrit > 0.9 && gCrit < 0.3 && bCrit < 0.35, 'critical anomaly should tint crimson');
});

test('resolveTwinAnchor survives CAD revision B-rep re-indexing via semanticKey and geometric signature', () => {
  const anchor = {
    entityId: 'face-rev1-42',
    semanticKey: 'housing.bearing_bore.outer_ring',
    partId: 'gearbox_housing',
    fallbackCentroid: [120, 45, 80],
    fallbackNormal: [0, 0, 1],
    fallbackAreaMM2: 640,
  };

  // Revision 2 renumbered entityId -> semantic key still resolves with 0.96 confidence
  const rev2 = resolveTwinAnchor(anchor, [
    {
      entityId: 'face-rev2-109',
      semanticKey: 'housing.bearing_bore.outer_ring',
      partId: 'gearbox_housing',
      centroid: [121.2, 45.0, 80.5],
      normal: [0, 0, 1],
      areaMM2: 645,
    },
  ]);
  assert.equal(rev2.matched, true);
  assert.equal(rev2.strategy, 'semantic-key');
  assert.equal(rev2.resolvedEntityId, 'face-rev2-109');
  assert.ok(rev2.confidence >= 0.95);

  // Revision 3 dropped semanticKey -> geometric centroid/normal/area signature still resolves
  const rev3 = resolveTwinAnchor(anchor, [
    {
      entityId: 'face-rev3-88',
      partId: 'gearbox_housing',
      centroid: [122.0, 44.5, 80.2],
      normal: [0.02, -0.01, 0.9997],
      areaMM2: 632,
    },
  ]);
  assert.equal(rev3.matched, true);
  assert.equal(rev3.strategy, 'geometric-signature');
  assert.equal(rev3.resolvedEntityId, 'face-rev3-88');
  assert.ok(rev3.confidence > 0.85);
});

test('DigitalTwinRuntime supports live ingestion, anomaly detection, Time-Travel Replay, and WebGPU uniform packing', () => {
  const runtime = new DigitalTwinRuntime([
    {
      channelId: 'j1',
      label: 'Shoulder Joint J1',
      protocol: 'opcua',
      topic: 'cell/robot/j1',
      unit: 'deg',
      targetKind: 'joint',
      targetId: 'joint_j1',
      minValue: -90,
      maxValue: 90,
    },
    {
      channelId: 'bearing_t',
      label: 'Spindle Bearing Temp',
      protocol: 'mqtt',
      topic: 'cell/spindle/bearing_temp',
      unit: '°C',
      targetKind: 'thermal',
      targetId: 'part_spindle_bearing',
      minValue: 25,
      maxValue: 110,
      warningThreshold: 75,
      criticalThreshold: 90,
    },
  ]);

  runtime.ingestBatch([
    { topic: 'cell/robot/j1', timestampMs: 1000, value: 0 },
    { topic: 'cell/spindle/bearing_temp', timestampMs: 1000, value: 48 },
    { topic: 'cell/robot/j1', timestampMs: 2000, value: 40 },
    { topic: 'cell/spindle/bearing_temp', timestampMs: 2000, value: 82 }, // warning
    { topic: 'cell/robot/j1', timestampMs: 3000, value: 80 },
    { topic: 'cell/spindle/bearing_temp', timestampMs: 3000, value: 98 }, // critical
  ]);

  // Midpoint Time-Travel Replay at t = 1500ms interpolates J1 = 20° and temp = 65°C (normal)
  const replayMid = runtime.sampleAtTimestamp(1500);
  assert.ok(Math.abs(replayMid.jointValues.joint_j1 - 20) < 1e-6);
  assert.equal(replayMid.maxSeverity, 'normal');

  // Time-Travel Replay at t = 2500ms interpolates temp = 90°C (critical!)
  const replayCrit = runtime.sampleAtTimestamp(2500);
  assert.ok(Math.abs(replayCrit.jointValues.joint_j1 - 60) < 1e-6);
  assert.equal(replayCrit.maxSeverity, 'critical');
  assert.equal(replayCrit.activeAnomalies.length, 1);

  // Sparkline retrieval & WebGPU uniform packing
  const spark = runtime.getSparkline('bearing_t', 2500, 3000);
  assert.equal(spark.length, 3);
  assert.equal(spark[2].severity, 'critical');

  const packed = packTwinOverlayUniforms(replayCrit.channels, 2500);
  assert.equal(packed.channelCount, 2);
  assert.equal(packed.byteLength, 2 * TWIN_OVERLAY_BYTES_PER_CHANNEL);
  assert.equal(packed.data[1 * TWIN_OVERLAY_FLOATS_PER_CHANNEL + 1], 2); // severityCode = critical
});

test('benchmarkDigitalTwinThroughput sustains 100Hz joints + 50 sensor channels well under 50ms budget', () => {
  const res = benchmarkDigitalTwinThroughput(2.0);
  assert.equal(res.channelCount, 56);
  assert.equal(res.packetsIngested, 200 * 56);
  assert.equal(res.meetsLatencyBudget50ms, true, `max frame latency ${res.maxFrameLatencyMs}ms exceeded 50ms`);
  assert.ok(res.avgBatchLatencyMs < 5, `avg batch latency should be < 5ms, got ${res.avgBatchLatencyMs}ms`);
  assert.ok(res.anomalyCount >= 1, 'injected bearing overheat should register anomaly event');
});
