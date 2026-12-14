import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CLASS_A_ZEBRA_WGSL,
  evaluateBicubicPatch,
  measureBoundaryContinuity,
  matchClassABoundary,
  sculptPatchControlPoints,
  evaluateZebraStripeIntensity,
  buildCurvatureComb,
  evaluateTwinThermalRgb,
  resolveTwinAnchor,
  packTwinOverlayUniforms,
  DigitalTwinRuntime,
  benchmarkDigitalTwinThroughput,
  WEBXR_STEREO_FOVEATED_WGSL,
  runFdtdEmiSimulation,
  estimatePatchAntennaResonance,
  computeAntennaRadiationPattern,
  traceLbmStreamlinesRk4,
  runLbmThermalCfdSimulation,
  solveMotorHousingModalAnalysis,
  computeModalFrfAndResonance,
  evaluateRayleighAcousticField,
  traceOpticalSystem,
  traceAcrylicLightGuide,
  runFdtdEmiWebGpu,
  runLbmThermalCfdWebGpu,
  evaluateRayleighAcousticFieldWebGpu,
  buildHiZPyramid,
  computeAdaptivePatchTessellation,
  buildHiZDownsampleWgsl,
  buildGpuDrivenCullWgsl,
  buildAdaptiveTessellationWgsl,
  benchmarkLargeAssemblyGpuDrivenLod,
  wallThicknessColorRgb,
  runDfmAnalysisPipeline,
} from '../dist/index.js';
import { runCompute } from '../dist/compute/dispatch.js';
import { buildPmlDamping, rasterizeEnclosurePec } from '../dist/compute/fdtd-emi.js';

function makeFlatPatch(x0 = 0, id = 'patch') {
  const controlPoints = [];
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      controlPoints.push([x0 + i * 10, j * 10, 0]);
    }
  }
  return { id, controlPoints };
}

const BAD_COUNTS = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 0, 1e9];
const BAD_POSITIVE_SCALARS = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 0];

test('#3947 class-a-surface rejects non-finite CVs, unbounded sampleCount, invalid options, and guards WGSL smoothstep', () => {
  const master = makeFlatPatch(0, 'master');
  const slave = makeFlatPatch(30, 'slave');

  // Non-finite control point rejected
  const badPatch = makeFlatPatch(0, 'bad');
  badPatch.controlPoints[7] = [10, Number.NaN, 0];
  assert.throws(() => evaluateBicubicPatch(badPatch, 0.5, 0.5), RangeError);
  assert.throws(() => measureBoundaryContinuity(badPatch, slave, 9), RangeError);

  // Non-finite u/v rejected
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => evaluateBicubicPatch(master, bad, 0.5), RangeError);
    assert.throws(() => evaluateBicubicPatch(master, 0.5, bad), RangeError);
  }

  // Unbounded/non-integer/NaN sampleCount rejected (blocks infinite loop & NaN false-positive passesG2)
  for (const bad of [...BAD_COUNTS, 2, 17.5, 4097]) {
    assert.throws(() => measureBoundaryContinuity(master, slave, bad), RangeError);
    assert.throws(() => buildCurvatureComb(master, 'u', 0.5, bad, 100), RangeError);
    assert.throws(() => matchClassABoundary(master, slave, { verifySamples: bad }), RangeError);
  }

  // matchClassABoundary invalid order / tangentScale
  assert.throws(() => matchClassABoundary(master, slave, { order: 'G9' }), RangeError);
  for (const badScale of [0, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => matchClassABoundary(master, slave, { tangentScale: badScale }), RangeError);
  }

  // sculptPatchControlPoints guards
  assert.throws(() => sculptPatchControlPoints(master, { targetU: Number.NaN, targetV: 1, delta: [0, 0, 1] }), RangeError);
  assert.throws(() => sculptPatchControlPoints(master, { targetU: 1, targetV: 1, delta: [0, Number.POSITIVE_INFINITY, 0] }), RangeError);
  assert.throws(() => sculptPatchControlPoints(master, { targetU: 1, targetV: 1, delta: [0, 0, 1], falloffRadius: -1 }), RangeError);
  assert.throws(() => sculptPatchControlPoints(master, { targetU: 1, targetV: 1, delta: [0, 0, 1], lockRowsU: 5 }), RangeError);
  assert.throws(() => sculptPatchControlPoints(master, { targetU: 1, targetV: 1, delta: [0, 0, 1], fairingWeight: 0.9 }), RangeError);
  assert.throws(() => sculptPatchControlPoints(master, { targetU: 1, targetV: 1, delta: [0, 0, 1], mirrorAxis: 'w' }), RangeError);

  // evaluateZebraStripeIntensity guards
  assert.throws(() => evaluateZebraStripeIntensity([Number.NaN, 0, 1], [0, 0, 1]), RangeError);
  assert.throws(() => evaluateZebraStripeIntensity([0, 0, 1], [0, Number.POSITIVE_INFINITY, 1]), RangeError);
  assert.throws(() => evaluateZebraStripeIntensity([0, 0, 1], [0, 0, 1], { stripeCount: 0 }), RangeError);
  assert.throws(() => evaluateZebraStripeIntensity([0, 0, 1], [0, 0, 1], { sharpness: -2 }), RangeError);
  assert.throws(() => evaluateZebraStripeIntensity([0, 0, 1], [0, 0, 1], { stripeAngleRad: Number.NaN }), RangeError);
  assert.throws(() => evaluateZebraStripeIntensity([0, 0, 1], [0, 0, 1], { mode: 'invalid' }), RangeError);

  // buildCurvatureComb guards
  assert.throws(() => buildCurvatureComb(master, 'w', 0.5, 17, 100), RangeError);
  assert.throws(() => buildCurvatureComb(master, 'u', Number.NaN, 17, 100), RangeError);
  assert.throws(() => buildCurvatureComb(master, 'u', 0.5, 17, Number.POSITIVE_INFINITY), RangeError);

  // WGSL smoothstep divisor guard prevents low >= high UB when sharpness <= 0
  assert.ok(CLASS_A_ZEBRA_WGSL.includes('max(1.0, params.sharpness)'));
  assert.ok(CLASS_A_ZEBRA_WGSL.includes('smoothstep(-invSharp, invSharp, wave)'));
});

test('#3948 digital-twin blocks NaN propagation, out-of-order ring corruption, unbounded logs, and runaway benchmarks', () => {
  // Thermal RGB sanitizes non-finite heat
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const rgb = evaluateTwinThermalRgb(bad, 'normal');
    assert.equal(rgb.length, 3);
    for (const c of rgb) {
      assert.ok(Number.isFinite(c) && c >= 0 && c <= 1, `expected finite RGB in [0,1], got ${c}`);
    }
  }

  // resolveTwinAnchor rejects invalid anchor / maxDistanceMM and skips corrupt candidates
  const validAnchor = {
    entityId: 'face_1',
    semanticKey: 'housing:top',
    partId: 'part_1',
    fallbackCentroid: [0, 0, 0],
    fallbackNormal: [0, 0, 1],
    fallbackAreaMM2: 100,
  };
  assert.throws(() => resolveTwinAnchor({ ...validAnchor, fallbackCentroid: [Number.NaN, 0, 0] }, []), RangeError);
  assert.throws(() => resolveTwinAnchor(validAnchor, [], 0), RangeError);
  assert.throws(() => resolveTwinAnchor(validAnchor, [], Number.NaN), RangeError);

  const resolved = resolveTwinAnchor(validAnchor, [
    { entityId: 'face_1', partId: 'part_1', centroid: [Number.NaN, 0, 0], normal: [0, 0, 1], areaMM2: 100 },
    { entityId: 'face_2', partId: 'part_1', centroid: [1, 0, 0], normal: [0, 0, 1], areaMM2: Number.NaN },
  ], 25);
  assert.equal(resolved.matched, true);
  assert.equal(resolved.resolvedEntityId, 'face_2');
  assert.ok(resolved.anchorPoint.every(Number.isFinite));
  assert.ok(resolved.anchorNormal.every(Number.isFinite));

  // packTwinOverlayUniforms sanitizes NaN normalized and rejects bad timestamps/pulse
  assert.throws(() => packTwinOverlayUniforms([], Number.NaN), RangeError);
  assert.throws(() => packTwinOverlayUniforms([], 1000, -1), RangeError);
  const packed = packTwinOverlayUniforms(
    [
      {
        channelId: 'c1',
        label: 'Temp',
        topic: 't/1',
        unit: 'C',
        targetKind: 'thermal',
        targetId: 'part_1',
        value: Number.NaN,
        normalized: Number.NaN,
        severity: 'normal',
        timestampMs: 1000,
        sampleCount: 1,
      },
    ],
    1000,
  );
  for (let i = 0; i < packed.data.length; i++) {
    assert.ok(Number.isFinite(packed.data[i]), `uniform float[${i}] must be finite`);
  }

  // DigitalTwinRuntime constructor validation
  const baseBinding = {
    channelId: 'ch_1',
    label: 'Temp',
    protocol: 'mqtt',
    topic: 'factory/temp',
    unit: 'C',
    targetKind: 'thermal',
    targetId: 'p1',
    minValue: 0,
    maxValue: 100,
    warningThreshold: 70,
    criticalThreshold: 90,
  };
  for (const badCap of [...BAD_COUNTS, 8, 16.5]) {
    assert.throws(() => new DigitalTwinRuntime([baseBinding], { historyCapacity: badCap }), RangeError);
  }
  assert.throws(() => new DigitalTwinRuntime([baseBinding], { anomalyPulseHz: -1 }), RangeError);
  assert.throws(() => new DigitalTwinRuntime([baseBinding, { ...baseBinding }]), RangeError);
  assert.throws(() => new DigitalTwinRuntime([{ ...baseBinding, minValue: Number.NaN }]), RangeError);
  assert.throws(() => new DigitalTwinRuntime([{ ...baseBinding, scale: Number.POSITIVE_INFINITY }]), RangeError);

  // Ingest non-finite timestamp/value rejection, monotonic ring order, and bounded anomaly log
  const rt = new DigitalTwinRuntime([baseBinding], { historyCapacity: 64 });
  assert.equal(rt.ingest({ topic: 'factory/temp', value: Number.NaN, timestampMs: 100 }), 0);
  assert.equal(rt.ingest({ topic: 'factory/temp', value: 50, timestampMs: Number.NaN }), 0);
  assert.equal(rt.ingest({ topic: 'factory/temp', value: 50, timestampMs: Number.POSITIVE_INFINITY }), 0);
  assert.equal(rt.ingest({ topic: 'factory/temp', value: 20, timestampMs: 100 }), 1);
  assert.equal(rt.ingest({ topic: 'factory/temp', value: 60, timestampMs: 200 }), 1);
  // Out-of-order stale timestamp rejected so binary search stays monotonic
  assert.equal(rt.ingest({ topic: 'factory/temp', value: 99, timestampMs: 150 }), 0);
  const mid = rt.sampleAtTimestamp(150);
  assert.ok(Math.abs(mid.channels[0].value - 40) < 1e-6);

  // Bounded anomalyLog (<= 4096 even after 4500 threshold crossings)
  let ts = 300;
  for (let i = 0; i < 4500; i++) {
    rt.ingest({ topic: 'factory/temp', value: 95, timestampMs: ts++ });
    rt.ingest({ topic: 'factory/temp', value: 30, timestampMs: ts++ });
  }
  assert.ok(rt.getAnomalyHistory().length <= 4096);

  // sampleAtTimestamp / getSparkline guards
  assert.throws(() => rt.sampleAtTimestamp(Number.NaN), RangeError);
  assert.throws(() => rt.getSparkline('ch_1', 0, ts), RangeError);
  assert.throws(() => rt.getSparkline('ch_1', 1000, Number.NaN), RangeError);

  // benchmarkDigitalTwinThroughput bounds
  for (const badDur of [...BAD_COUNTS, 61]) {
    assert.throws(() => benchmarkDigitalTwinThroughput(badDur), RangeError);
  }
});

test('webxr-spatial WGSL smoothstep avoids low > high undefined behavior', () => {
  assert.ok(
    WEBXR_STEREO_FOVEATED_WGSL.includes('1.0 - smoothstep(xr.foveationParams.x, xr.foveationParams.x + 0.18, rNdc)'),
    'expected monotonic low < high smoothstep in WEBXR_STEREO_FOVEATED_WGSL',
  );
  assert.equal(
    WEBXR_STEREO_FOVEATED_WGSL.includes('smoothstep(xr.foveationParams.x + 0.18, xr.foveationParams.x'),
    false,
  );
});

test('compute/dispatch runCompute validates inputs, evicts rejected pipelines, and isolates unmap/destroy faults', async () => {
  const mkJob = (overrides = {}) => ({
    code: '@compute @workgroup_size(64) fn main() {}',
    label: 'test',
    inputs: [new Float32Array([1, 2, 3, 4])],
    params: new ArrayBuffer(16),
    outputs: [16, 16],
    invocations: 4,
    ...overrides,
  });

  // 1. Invalid invocations / outputs rejected before GPU calls
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5]) {
    await assert.rejects(() => runCompute({}, mkJob({ invocations: bad })), RangeError);
    await assert.rejects(() => runCompute({}, mkJob({ outputs: [bad] })), RangeError);
  }

  // 2. Rejected pipeline promise evicted so retry succeeds
  let compileAttempts = 0;
  let unmappedCount = 0;
  let destroyedCount = 0;
  let bufSeq = 0;
  const mockDevice = {
    queue: { writeBuffer() {}, submit() {} },
    createShaderModule() { return {}; },
    async createComputePipelineAsync() {
      compileAttempts++;
      if (compileAttempts === 1) throw new Error('transient shader compile failure');
      return { getBindGroupLayout() { return {}; } };
    },
    createBuffer() {
      const id = bufSeq++;
      return {
        async mapAsync() {},
        getMappedRange() { return new ArrayBuffer(16); },
        unmap() {
          unmappedCount++;
          if (id === 2) throw new Error('simulated unmap fault on read buffer #0');
        },
        destroy() {
          destroyedCount++;
          if (id === 0) throw new Error('simulated destroy fault on buffer #0');
        },
      };
    },
    createBindGroup() { return {}; },
    createCommandEncoder() {
      return {
        beginComputePass() {
          return { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} };
        },
        copyBufferToBuffer() {},
        finish() { return {}; },
      };
    },
  };

  await assert.rejects(() => runCompute(mockDevice, mkJob()), /transient shader compile failure/);
  const outputs = await runCompute(mockDevice, mkJob());
  assert.equal(compileAttempts, 2, 'rejected pipeline must be evicted and re-attempted');
  assert.equal(outputs.length, 2);
  assert.equal(unmappedCount, 2, 'all mapped read buffers must be unmapped even if first unmap throws');
  // 1 input + 2*(out+read) + 1 uniform = 6 owned buffers
  assert.equal(destroyedCount, 6, 'all owned GPU buffers must be destroyed even if first destroy throws');
});

test('package-wide boundary fuzz sweep across compute & engine exports completes fast with zero hangs or NaN leaks', async () => {
  const t0 = performance.now();

  // FDTD EMI
  for (const bad of BAD_COUNTS) {
    assert.throws(() => buildPmlDamping(bad, 32, 4), RangeError);
    assert.throws(() => buildPmlDamping(32, 32, bad), RangeError);
    assert.throws(() => rasterizeEnclosurePec(bad, 32, 2, undefined), RangeError);
    assert.throws(() => runFdtdEmiSimulation({ nx: bad }), RangeError);
    assert.throws(() => runFdtdEmiSimulation({ steps: bad }), RangeError);
    await assert.rejects(() => runFdtdEmiWebGpu(null, { nx: bad }), RangeError);
  }
  for (const bad of BAD_POSITIVE_SCALARS) {
    assert.throws(() => runFdtdEmiSimulation({ frequencyGHz: bad }), RangeError);
    assert.throws(() => runFdtdEmiSimulation({ cellSizeMM: bad }), RangeError);
  }
  assert.throws(
    () => rasterizeEnclosurePec(32, 32, 2, {
      centerXMM: 32, centerYMM: 32, widthMM: 20, heightMM: 20, wallThicknessMM: 2,
      slots: [{ wall: 'north', centerOffsetMM: 0, lengthMM: 10, gasketSplits: Number.POSITIVE_INFINITY }],
    }),
    RangeError,
  );
  const validPatch = { lengthMM: 28, widthMM: 36, substrateHeightMM: 1.6, permittivityEr: 4.4 };
  assert.throws(() => estimatePatchAntennaResonance({ ...validPatch, lengthMM: Number.POSITIVE_INFINITY }), RangeError);
  assert.throws(() => estimatePatchAntennaResonance({ ...validPatch, targetFrequencyGHz: Number.NaN }), RangeError);
  for (const badSteps of [...BAD_COUNTS, 1]) {
    assert.throws(() => computeAntennaRadiationPattern(validPatch, badSteps, 16), RangeError);
    assert.throws(() => computeAntennaRadiationPattern(validPatch, 10, badSteps), RangeError);
  }

  // LBM Thermal-CFD
  for (const bad of BAD_COUNTS) {
    assert.throws(() => runLbmThermalCfdSimulation({ nx: bad }), RangeError);
    assert.throws(() => runLbmThermalCfdSimulation({ steps: bad }), RangeError);
    assert.throws(() => runLbmThermalCfdSimulation({ finCount: bad }), RangeError);
    await assert.rejects(() => runLbmThermalCfdWebGpu(null, { steps: bad }), RangeError);
    assert.throws(
      () => traceLbmStreamlinesRk4(new Float32Array(16), new Float32Array(16), new Float32Array(16), new Uint8Array(16), 4, 4, bad, 10),
      RangeError,
    );
  }
  for (const bad of BAD_POSITIVE_SCALARS) {
    assert.throws(() => runLbmThermalCfdSimulation({ ductLengthMM: bad }), RangeError);
    assert.throws(() => runLbmThermalCfdSimulation({ inletVelocityMPerS: bad }), RangeError);
  }

  // NVH Modal Acoustics
  const validModal = solveMotorHousingModalAnalysis({ modeCount: 4 });
  for (const bad of BAD_COUNTS) {
    assert.throws(() => solveMotorHousingModalAnalysis({ modeCount: bad }), RangeError);
    assert.throws(() => computeModalFrfAndResonance(validModal, [], { bins: bad }), RangeError);
    assert.throws(() => evaluateRayleighAcousticField(validModal, 1, { nx: bad }), RangeError);
    await assert.rejects(() => evaluateRayleighAcousticFieldWebGpu(null, validModal, 1, { ny: bad }), RangeError);
  }
  for (const bad of BAD_POSITIVE_SCALARS) {
    assert.throws(() => solveMotorHousingModalAnalysis({ radiusMM: bad }), RangeError);
    assert.throws(() => evaluateRayleighAcousticField(validModal, 1, { fieldExtentMM: bad }), RangeError);
  }
  assert.throws(() => solveMotorHousingModalAnalysis({ poissonRatio: 0.5 }), RangeError);
  assert.throws(() => computeModalFrfAndResonance(validModal, [], { fMinHz: 2000, fMaxHz: 1000 }), RangeError);

  // Spectral Optics
  for (const bad of BAD_COUNTS) {
    assert.throws(() => traceOpticalSystem([], { sensorZMM: 100, sensorResolution: bad }), RangeError);
    assert.throws(() => traceOpticalSystem([], { sensorZMM: 100, raysPerWavelength: bad }), RangeError);
    assert.throws(() => traceAcrylicLightGuide({ rayCount: bad }), RangeError);
  }
  for (const bad of BAD_POSITIVE_SCALARS) {
    assert.throws(() => traceAcrylicLightGuide({ lengthMM: bad }), RangeError);
    assert.throws(() => traceOpticalSystem([], { sensorZMM: 100, sensorSizeMM: bad }), RangeError);
  }
  assert.throws(() => traceOpticalSystem([], { sensorZMM: Number.NaN }), RangeError);
  assert.throws(() => traceAcrylicLightGuide({ ledHalfAngleDeg: 90 }), RangeError);

  // GPU-Driven Rendering & WGSL builders
  for (const bad of BAD_COUNTS) {
    assert.throws(() => buildHiZPyramid(new Float32Array(16), bad, 4), RangeError);
    assert.throws(() => buildHiZDownsampleWgsl({ workgroupSizeX: bad }), RangeError);
    assert.throws(() => buildGpuDrivenCullWgsl({ workgroupSize: bad }), RangeError);
    assert.throws(() => buildAdaptiveTessellationWgsl({ workgroupSize: bad }), RangeError);
    assert.throws(() => benchmarkLargeAssemblyGpuDrivenLod(bad), RangeError);
  }
  const flatPatch = makeFlatPatch(0);
  const dummyCam = {
    viewProj: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    viewportWidth: 1280,
    viewportHeight: 720,
    cameraPosition: [0, 0, 100],
  };
  assert.throws(() => computeAdaptivePatchTessellation(flatPatch, dummyCam, { targetPixelError: Number.NaN }), RangeError);
  assert.throws(() => computeAdaptivePatchTessellation(flatPatch, dummyCam, { minTessLevel: Number.POSITIVE_INFINITY }), RangeError);

  // DFM Pipeline
  const safeRgb = wallThicknessColorRgb(2.0, Number.NaN, 8.0);
  assert.ok(safeRgb.every(Number.isFinite));
  const emptyMesh = { positions: new Float32Array(0), indices: new Uint32Array(0) };
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, 0]) {
    await assert.rejects(() => runDfmAnalysisPipeline(emptyMesh, { minWallThicknessMM: bad }), RangeError);
  }
  await assert.rejects(() => runDfmAnalysisPipeline(emptyMesh, { maxUndercutPins: Number.POSITIVE_INFINITY }), RangeError);
  await assert.rejects(() => runDfmAnalysisPipeline(emptyMesh, { minDraftDeg: 95 }), RangeError);

  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 1000, `boundary fuzz sweep should complete in < 1000ms (took ${elapsedMs.toFixed(1)}ms)`);
});
