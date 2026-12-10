import { useEffect, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';
import { LiveGpuDfmSection } from './LiveGpuDfmSection';
import { GpuProbeLbmSection } from './GpuProbeLbmSection';
import { GpuBvhInstancingSection } from './GpuBvhInstancingSection';
import { GpuMatFrustumSection } from './GpuMatFrustumSection';
import { GpuClothUvSection } from './GpuClothUvSection';

export interface GpuEngineShowcaseLabPanelProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

type GpuShowcaseTab = 'live-doc-dfm' | 'gpu-lbm' | 'bvh-instancing' | 'mat-frustum' | 'cloth-uv' | 'gpu-driven' | 'class-a-dfm' | 'multiphysics' | 'digital-twin' | 'xr-bim';
type MultiphysicsKind = 'fdtd' | 'lbm' | 'optics' | 'nvh';

interface GpuDrivenSnapshot {
  readonly totalParts: number;
  readonly visibleParts: number;
  readonly frustumCulled: number;
  readonly hiZOccluded: number;
  readonly subPixelCulled: number;
  readonly naiveDrawCalls: number;
  readonly indirectDrawCalls: number;
  readonly drawCallReductionPct: number;
  readonly cullTimeMs: number;
  readonly envCacheHitRatePct: number;
  readonly temporalTemporalAlpha: number;
}

interface ClassADfmSnapshot {
  readonly beforeG1Deg: number;
  readonly afterG1Deg: number;
  readonly beforeG2Gap: number;
  readonly afterG2Gap: number;
  readonly combSvgPoints: string;
  readonly combPeakK: number;
  readonly dfmBackend: string;
  readonly dfmStatus: string;
  readonly minWallMM: number;
  readonly maxWallMM: number;
  readonly thinCount: number;
  readonly undercutCount: number;
  readonly partingSegments: number;
  readonly dfmTotalMs: number;
}

interface MultiphysicsSnapshot {
  readonly kind: MultiphysicsKind;
  readonly headline: string;
  readonly backend: 'WEBGPU' | 'CPU';
  readonly computeTimeMs: number;
  readonly shaderValidated: boolean;
  readonly metrics: readonly { readonly label: string; readonly value: string }[];
  readonly svgMarkup: string;
}

let cachedComputeDevicePromise: Promise<import('@barocss/gpu').MultiphysicsGpuDevice | null> | null = null;
async function getComputeDevice(): Promise<import('@barocss/gpu').MultiphysicsGpuDevice | null> {
  if (!cachedComputeDevicePromise) {
    cachedComputeDevicePromise = import('@barocss/gpu').then(gpu => gpu.requestComputeGpuDevice());
  }
  return cachedComputeDevicePromise;
}

interface TwinSampleRow {
  readonly channelId: string;
  readonly label: string;
  readonly value: number;
  readonly unit: string;
  readonly severity: string;
  readonly colorHex: string;
}

interface DigitalTwinSnapshot {
  readonly packetsIngested: number;
  readonly channelCount: number;
  readonly avgBatchLatencyMs: number;
  readonly maxFrameLatencyMs: number;
  readonly anomalyCount: number;
  readonly tnpResolvedLabel: string;
  readonly minTs: number;
  readonly maxTs: number;
  readonly sparklinePoints: string;
  readonly replayFrames: readonly {
    readonly timestampMs: number;
    readonly channels: readonly TwinSampleRow[];
  }[];
}

interface XrBimSnapshot {
  readonly xrTotalTriangles: number;
  readonly xrRenderedPerEye: number;
  readonly xrFoveationSavingsPct: number;
  readonly xrFrameMs: number;
  readonly xrMeets90Fps: boolean;
  readonly xrSnapErrorMM: number;
  readonly bimObjectCount: number;
  readonly bimNaiveJitterMM: number;
  readonly bimRteJitterMM: number;
  readonly bimHardClashes: number;
  readonly bimSoftClashes: number;
  readonly bimElapsedMs: number;
  readonly bcfTopics: number;
}

function rgbToHex(rgb: readonly [number, number, number]): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
  return `#${c(rgb[0])}${c(rgb[1])}${c(rgb[2])}`;
}

function makeSimpleBoxMesh(w: number, d: number, h: number): { positions: Float32Array; indices: Uint32Array } {
  const hw = w / 2, hd = d / 2, hh = h / 2;
  const positions = new Float32Array([
    -hw, -hd, -hh,  hw, -hd, -hh,  hw,  hd, -hh, -hw,  hd, -hh,
    -hw, -hd,  hh,  hw, -hd,  hh,  hw,  hd,  hh, -hw,  hd,  hh,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6,
    1, 2, 6, 1, 6, 5,
    3, 0, 4, 3, 4, 7,
  ]);
  return { positions, indices };
}

function buildHeatmapSvg(
  grid: Float32Array,
  nx: number,
  ny: number,
  palette: (t: number) => string,
  title: string,
  mask?: Uint8Array,
): string {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < grid.length; i++) {
    const v = grid[i];
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const span = Math.max(1e-6, hi - lo);
  const cols = Math.min(48, nx);
  const rows = Math.min(24, ny);
  const cellW = 280 / cols;
  const cellH = 96 / rows;
  const rects: string[] = [];
  for (let r = 0; r < rows; r++) {
    const gy = Math.min(ny - 1, Math.floor((r / rows) * ny));
    for (let c = 0; c < cols; c++) {
      const gx = Math.min(nx - 1, Math.floor((c / cols) * nx));
      const idx = gy * nx + gx;
      const isSolid = mask && mask[idx] === 1;
      const t = Math.max(0, Math.min(1, (grid[idx] - lo) / span));
      const fill = isSolid ? '#94a3b8' : palette(t);
      rects.push(
        `<rect x="${(10 + c * cellW).toFixed(1)}" y="${(18 + r * cellH).toFixed(1)}" width="${(cellW + 0.4).toFixed(1)}" height="${(cellH + 0.4).toFixed(1)}" fill="${fill}" />`,
      );
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 124" width="300" height="124">
    <rect x="0" y="0" width="300" height="124" rx="4" fill="#0f172a" />
    <text x="10" y="12" fill="#cbd5e1" font-family="ui-monospace, monospace" font-size="9">${title}</text>
    ${rects.join('')}
  </svg>`;
}

function plasmaPalette(t: number): string {
  const r = Math.round(13 + 235 * Math.pow(t, 0.72));
  const g = Math.round(18 + 205 * Math.pow(Math.max(0, t - 0.15), 1.2));
  const b = Math.round(135 + 90 * Math.sin(t * Math.PI) - 110 * Math.pow(t, 1.8));
  return `rgb(${Math.max(0, Math.min(255, r))},${Math.max(0, Math.min(255, g))},${Math.max(0, Math.min(255, b))})`;
}

function thermalPalette(t: number): string {
  const r = Math.round(25 + 230 * Math.min(1, t * 1.45));
  const g = Math.round(40 + 190 * Math.sin(t * Math.PI));
  const b = Math.round(215 * (1 - t));
  return `rgb(${r},${g},${b})`;
}

async function runGpuDrivenShowcase(): Promise<GpuDrivenSnapshot> {
  const gpu = await import('@barocss/gpu');
  const renderer = new gpu.AssemblySceneRenderer({ enableHiZ: true, minScreenPixels: 1.0 });
  const parts: import('@barocss/gpu').AssemblyPartInstance[] = [];
  const totalParts = 10_000;
  const geomCount = 12;
  const matCount = 4;
  for (let i = 0; i < totalParts; i++) {
    const gx = (i % 50) - 25;
    const gy = (Math.floor(i / 50) % 20) - 10;
    const gz = Math.floor(i / 1000);
    const x = gx * 9;
    const y = gy * 9;
    const z = -95 - gz * 28;
    parts.push({
      id: `part-${i}`,
      geometryId: `geom-${i % geomCount}`,
      materialId: `mat-${i % matCount}`,
      indexCount: 360,
      worldBounds: [x - 3.5, y - 3.5, z - 3.5, x + 3.5, y + 3.5, z + 3.5],
      visible: true,
    });
  }
  renderer.setParts(parts);
  const depth = new Float32Array(64 * 64).fill(1.0);
  for (let y = 20; y < 44; y++) {
    for (let x = 20; x < 44; x++) depth[y * 64 + x] = 0.992;
  }
  renderer.updateDepthPyramid(depth, 64, 64, false);

  const aspect = 16 / 9;
  const f = 1 / Math.tan((45 * Math.PI) / 360);
  const near = 1;
  const far = 900;
  const viewProj: readonly number[] = [
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, far / (near - far), -1,
    0, 0, (far * near) / (near - far), 0,
  ];
  const frame = renderer.prepareFrame({
    viewProj,
    viewportWidth: 1280,
    viewportHeight: 720,
  });

  const envCache = new gpu.EnvImportanceCdfCache(8);
  const fakeEnv = new Uint8Array(32 * 16 * 4).fill(180);
  envCache.getOrBuild('studio-hdri-key', fakeEnv, 32, 16);
  for (let k = 0; k < 5; k++) {
    envCache.getOrBuild('studio-hdri-key', fakeEnv, 32, 16);
  }
  const cacheStats = envCache.stats();
  const hitRatePct = Number((cacheStats.hitRate * 100).toFixed(1));

  return {
    totalParts: frame.telemetry.totalParts,
    visibleParts: frame.telemetry.visibleParts,
    frustumCulled: frame.telemetry.frustumCulled,
    hiZOccluded: frame.telemetry.hiZOccluded,
    subPixelCulled: frame.telemetry.subPixelCulled,
    naiveDrawCalls: frame.telemetry.naiveDrawCalls,
    indirectDrawCalls: frame.telemetry.indirectDrawCalls,
    drawCallReductionPct: frame.telemetry.drawCallReductionPct,
    cullTimeMs: frame.telemetry.cullTimeMs,
    envCacheHitRatePct: hitRatePct,
    temporalTemporalAlpha: 0.15,
  };
}

async function runClassADfmShowcase(): Promise<ClassADfmSnapshot> {
  const gpu = await import('@barocss/gpu');
  const makePatch = (xOffset: number, crown: number): import('@barocss/gpu').ClassABezierPatch => {
    const controlPoints: [number, number, number][] = [];
    for (let i = 0; i < 4; i++) {
      const u = i / 3;
      for (let j = 0; j < 4; j++) {
        const v = j / 3;
        const x = xOffset + u * 60;
        const y = v * 60;
        const z = crown * Math.sin(Math.PI * (x / 120)) * (1 - 0.15 * (v - 0.5) * (v - 0.5));
        controlPoints.push([x, y, z]);
      }
    }
    return { id: xOffset === 0 ? 'hood-left' : 'hood-right', controlPoints };
  };
  const master = makePatch(0, 14);
  const slave = makePatch(60, 20);
  const matched = gpu.matchClassABoundary(master, slave, { order: 'G2' });
  const comb = gpu.buildCurvatureComb(matched.matchedSlave, 'u', 0.5, 29, 280);
  const maxK = Math.max(1e-6, comb.maxAbsCurvature);
  const combSvgPoints = comb.teeth
    .map((t, idx) => {
      const x = 12 + (idx / Math.max(1, comb.teeth.length - 1)) * 276;
      const y = 70 - Math.min(54, (Math.abs(t.curvature) / maxK) * 52);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const housing = makeSimpleBoxMesh(44, 28, 3.2);
  const dfm = await gpu.runDfmAnalysisPipeline(housing, {
    minWallThicknessMM: 1.5,
    maxWallThicknessMM: 8.0,
    pullDirection: [0, 0, 1],
    minDraftDeg: 2.0,
  });

  return {
    beforeG1Deg: Number(matched.before.maxTangentErrorDeg.toFixed(2)),
    afterG1Deg: Number(matched.after.maxTangentErrorDeg.toFixed(3)),
    beforeG2Gap: Number(matched.before.maxCurvatureError.toFixed(4)),
    afterG2Gap: Number(matched.after.maxCurvatureError.toFixed(4)),
    combSvgPoints,
    combPeakK: Number(comb.maxAbsCurvature.toFixed(4)),
    dfmBackend: dfm.backend.toUpperCase(),
    dfmStatus: dfm.status.toUpperCase(),
    minWallMM: Number(dfm.wallSummary.minMM.toFixed(2)),
    maxWallMM: Number(dfm.wallSummary.maxMM.toFixed(2)),
    thinCount: dfm.wallSummary.thinTriangleCount,
    undercutCount: dfm.moldSummary.undercutCount,
    partingSegments: dfm.moldSummary.partingLineSegments,
    dfmTotalMs: Number(dfm.timingsMs.totalMs.toFixed(2)),
  };
}

async function runMultiphysicsShowcase(kind: MultiphysicsKind): Promise<MultiphysicsSnapshot> {
  const gpu = await import('@barocss/gpu');
  const device = await getComputeDevice();
  if (kind === 'fdtd') {
    const emi = await gpu.runFdtdEmiWebGpu(device, { nx: 64, ny: 48, steps: 120, frequencyGHz: 2.45 });
    const ant = gpu.estimatePatchAntennaResonance({
      lengthMM: 28.8,
      widthMM: 37.2,
      substrateHeightMM: 1.6,
      permittivityEr: 4.4,
      targetFrequencyGHz: 2.45,
    });
    return {
      kind,
      headline: '2D-TMz FDTD Shielding & 2.45 GHz Patch Antenna',
      backend: emi.backend === 'webgpu' ? 'WEBGPU' : 'CPU',
      computeTimeMs: emi.computeTimeMs,
      shaderValidated: emi.shaderValidated,
      metrics: [
        { label: 'Shielding Eff.', value: `${emi.shieldingEffectivenessDb.toFixed(1)} dB (${emi.leakageHotspots.length} hotspots)` },
        { label: 'Patch Resonance', value: `${ant.resonantFrequencyGHz.toFixed(3)} GHz (err ${ant.frequencyErrorPct.toFixed(2)}%)` },
        { label: 'Return Loss S11', value: `${ant.minS11Db.toFixed(1)} dB · BW ${ant.bandwidth10dBMHz.toFixed(0)} MHz` },
      ],
      svgMarkup: buildHeatmapSvg(emi.ezRms, emi.nx, emi.ny, plasmaPalette, `FDTD RMS |Ez| (${emi.backend.toUpperCase()} · ${emi.computeTimeMs}ms)`, emi.pecMask),
    };
  }
  if (kind === 'lbm') {
    const lbm = await gpu.runLbmThermalCfdWebGpu(device, { nx: 64, ny: 32, steps: 120 });
    return {
      kind,
      headline: 'LBM Thermal-CFD Forced-Convection Heatsink',
      backend: lbm.backend === 'webgpu' ? 'WEBGPU' : 'CPU',
      computeTimeMs: lbm.computeTimeMs,
      shaderValidated: lbm.shaderValidated,
      metrics: [
        { label: 'Junction Temp', value: `${lbm.junctionTempC.toFixed(1)} °C (Rth ${lbm.thermalResistanceCPerW.toFixed(2)} °C/W)` },
        { label: 'Pressure Drop', value: `${lbm.pressureDropPa.toFixed(1)} Pa · Peak U ${lbm.maxSpeedMPerS.toFixed(2)} m/s` },
        { label: 'RK4 Streamlines', value: `${lbm.streamlines.length} paths · Validation ${lbm.meetsAccuracy10Pct ? 'PASS' : 'WARN'}` },
      ],
      svgMarkup: buildHeatmapSvg(lbm.tempC, lbm.nx, lbm.ny, thermalPalette, `LBM Thermal Field (${lbm.backend.toUpperCase()} · ${lbm.computeTimeMs}ms)`, lbm.solidMask),
    };
  }
  if (kind === 'optics') {
    const t0 = performance.now();
    const lens = gpu.traceOpticalSystem(
      [
        { vertexZMM: 10, radiusMM: 42, conicK: -0.6, semiApertureMM: 14, materialAfter: 'N-BK7' },
        { vertexZMM: 17, radiusMM: -55, conicK: 0, semiApertureMM: 14, materialAfter: 'Air' },
      ],
      {
        wavelengthsNm: [450, 550, 650],
        raysPerWavelength: 64,
        sensorZMM: 64,
        sensorSizeMM: 12,
        sensorResolution: 32,
      },
    );
    const guide = gpu.traceAcrylicLightGuide();
    return {
      kind,
      headline: 'Spectral Sellmeier Raytracer & TIR Light Guide',
      backend: 'CPU',
      computeTimeMs: Number((performance.now() - t0).toFixed(2)),
      shaderValidated: false,
      metrics: [
        { label: 'Chromatic Shift', value: `LCA ${lens.longitudinalChromaticAberrationMM.toFixed(3)} mm · RMS ${lens.polychromaticRmsSpotUM.toFixed(1)} µm` },
        { label: 'Snell Residual', value: `${lens.maxSnellErrorRad.toExponential(1)} rad (${lens.meetsSnellTolerance1e5Rad ? 'PASS' : 'WARN'})` },
        { label: 'TIR Light Guide', value: `${guide.outCouplingEfficiencyPct.toFixed(1)}% eff · ${guide.avgTirBouncesPerRay.toFixed(1)} bounces/ray` },
      ],
      svgMarkup: buildHeatmapSvg(lens.irradianceWm2, lens.sensorResolution, lens.sensorResolution, plasmaPalette, 'Sensor Caustic Irradiance (W/m² @ 450–650 nm)'),
    };
  }
  const modal = gpu.solveMotorHousingModalAnalysis({ modeCount: 6 });
  const frf = gpu.computeModalFrfAndResonance(modal, [
    { name: 'PWM Carrier 1.2 kHz', frequencyHz: modal.modes[0]?.frequencyHz ?? 800, forceN: 45 },
    { name: 'Rotor Pole Pass', frequencyHz: (modal.modes[1]?.frequencyHz ?? 1400) * 0.96, forceN: 28 },
  ], { fMinHz: 100, fMaxHz: 4000, bins: 64 });
  const rayleigh = await gpu.evaluateRayleighAcousticFieldWebGpu(device, modal, 1, { nx: 64, ny: 48, fieldExtentMM: 600 });
  return {
    kind,
    headline: 'NVH Modal Eigenvalues & Rayleigh Acoustic Radiation',
    backend: rayleigh.backend === 'webgpu' ? 'WEBGPU' : 'CPU',
    computeTimeMs: rayleigh.computeTimeMs,
    shaderValidated: rayleigh.shaderValidated,
    metrics: [
      { label: 'Mode 1 / Mode 2', value: `${modal.modes[0]?.frequencyHz.toFixed(1)} Hz / ${modal.modes[1]?.frequencyHz.toFixed(1)} Hz (err ${modal.maxFrequencyErrorPct.toFixed(2)}%)` },
      { label: 'FRF Resonance', value: `${frf.peakMagnitudeDB.toFixed(1)} dB @ ${frf.peakFrequencyHz.toFixed(0)} Hz (${frf.alerts.length} alerts)` },
      { label: 'Rayleigh SPL', value: `Peak ${rayleigh.peakSplDB.toFixed(1)} dB · 1 m ${rayleigh.splAt1MeterDB.toFixed(1)} dB` },
    ],
    svgMarkup: buildHeatmapSvg(rayleigh.splDB, rayleigh.nx, rayleigh.ny, plasmaPalette, `Rayleigh SPL (${rayleigh.backend.toUpperCase()} · ${rayleigh.computeTimeMs}ms)`),
  };
}

async function runDigitalTwinShowcase(): Promise<DigitalTwinSnapshot> {
  const gpu = await import('@barocss/gpu');
  const bench = gpu.benchmarkDigitalTwinThroughput(0.4);
  const bindings: import('@barocss/gpu').TwinTelemetryBinding[] = [
    {
      channelId: 'spindle-temp',
      topic: 'factory/cnc1/spindle/temp',
      protocol: 'mqtt',
      label: 'Spindle Bearing',
      unit: '°C',
      targetKind: 'thermal',
      targetId: 'face-bearing-01',
      minValue: 25,
      maxValue: 95,
      warningThreshold: 72,
      criticalThreshold: 84,
      anchor: {
        entityId: 'face-bearing-01',
        semanticKey: 'housing::bearing_bore_front',
        partId: 'spindle-housing',
        fallbackCentroid: [0, 0, 42],
        fallbackNormal: [0, 0, 1],
      },
    },
    {
      channelId: 'coolant-bar',
      topic: 'factory/cnc1/coolant/pressure',
      protocol: 'opcua',
      label: 'Coolant Manifold',
      unit: 'bar',
      targetKind: 'emissive',
      targetId: 'face-inlet-02',
      minValue: 0,
      maxValue: 12,
      warningThreshold: 9.5,
      criticalThreshold: 11,
      anchor: {
        entityId: 'face-inlet-02',
        semanticKey: 'manifold::inlet_port',
        partId: 'coolant-manifold',
        fallbackCentroid: [35, -18, 12],
        fallbackNormal: [1, 0, 0],
      },
    },
  ];
  const runtime = new gpu.DigitalTwinRuntime(bindings, { historyCapacity: 256 });
  const baseTs = 1_700_000_000_000;
  const packets: import('@barocss/gpu').TwinTelemetryPacket[] = [];
  for (let i = 0; i < 40; i++) {
    const ts = baseTs + i * 50;
    const temp = 42 + 44 * Math.pow(i / 39, 1.3) + Math.sin(i * 0.5) * 2.5;
    const press = 5.5 + 4.8 * Math.sin((i / 39) * Math.PI);
    packets.push(
      { topic: 'factory/cnc1/spindle/temp', value: Number(temp.toFixed(2)), timestampMs: ts },
      { topic: 'factory/cnc1/coolant/pressure', value: Number(press.toFixed(2)), timestampMs: ts },
    );
  }
  runtime.ingestBatch(packets);
  const range = runtime.getTimeRange();
  const anchorRes = gpu.resolveTwinAnchor(bindings[0].anchor!, [
    {
      entityId: 'rev2-face-14',
      semanticKey: 'housing::bearing_bore_front',
      partId: 'spindle-housing',
      centroid: [0.2, 0, 42.1],
      normal: [0, 0, 1],
    },
  ]);

  const replayFrames: { timestampMs: number; channels: TwinSampleRow[] }[] = [];
  const steps = 16;
  for (let s = 0; s <= steps; s++) {
    const ts = range.startMs + ((range.endMs - range.startMs) * s) / steps;
    const frame = runtime.sampleAtTimestamp(ts);
    replayFrames.push({
      timestampMs: ts,
      channels: frame.channels.map(ch => ({
        channelId: ch.channelId,
        label: ch.label,
        value: Number(ch.value.toFixed(1)),
        unit: ch.unit,
        severity: ch.severity,
        colorHex: rgbToHex(gpu.evaluateTwinThermalRgb(ch.normalized, ch.severity)),
      })),
    });
  }

  const spark = runtime.getSparkline('spindle-temp', 5000, range.endMs);
  const sparklinePoints = spark
    .map((pt, idx) => {
      const x = 8 + (idx / Math.max(1, spark.length - 1)) * 284;
      const t = Math.max(0, Math.min(1, (pt.value - 25) / 70));
      const y = 46 - t * 38;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  return {
    packetsIngested: bench.packetsIngested,
    channelCount: bench.channelCount,
    avgBatchLatencyMs: Number(bench.avgBatchLatencyMs.toFixed(3)),
    maxFrameLatencyMs: Number(bench.maxFrameLatencyMs.toFixed(3)),
    anomalyCount: bench.anomalyCount,
    tnpResolvedLabel: `${anchorRes.resolvedEntityId ?? 'fallback'} (${anchorRes.strategy})`,
    minTs: range.startMs,
    maxTs: range.endMs,
    sparklinePoints,
    replayFrames,
  };
}

async function runXrBimShowcase(): Promise<XrBimSnapshot> {
  const gpu = await import('@barocss/gpu');
  const xr = gpu.benchmarkWebXrChassisStereo90Fps();
  const bim = gpu.benchmarkBimFactory50kClashes(50_000, [350_000, 4_150_200, 18.5]);
  return {
    xrTotalTriangles: xr.totalTriangles,
    xrRenderedPerEye: xr.renderedTrianglesPerEye,
    xrFoveationSavingsPct: Number(xr.foveationSavingsPct.toFixed(1)),
    xrFrameMs: Number(xr.estimatedFrameMs.toFixed(2)),
    xrMeets90Fps: xr.meetsStereo90Fps,
    xrSnapErrorMM: Number(xr.boltHoleSnapErrorMM.toFixed(3)),
    bimObjectCount: bim.objectCount,
    bimNaiveJitterMM: Number(bim.jitterComparison.naiveFloat32MaxJitterMM.toFixed(2)),
    bimRteJitterMM: Number(bim.jitterComparison.rteDoubleSingleMaxJitterMM.toFixed(5)),
    bimHardClashes: bim.clashReport.hardClashCount,
    bimSoftClashes: bim.clashReport.softClashCount,
    bimElapsedMs: Number(bim.clashReport.elapsedMs.toFixed(1)),
    bcfTopics: bim.bcfBundle.topicCount,
  };
}

const TABS: readonly { readonly id: GpuShowcaseTab; readonly label: string }[] = [
  { id: 'live-doc-dfm', label: 'Live Doc DFM' },
  { id: 'gpu-lbm', label: 'GPU & LBM' },
  { id: 'bvh-instancing', label: 'BVH & Inst.' },
  { id: 'mat-frustum', label: 'Mat & Cull' },
  { id: 'cloth-uv', label: 'Cloth & UV' },
  { id: 'gpu-driven', label: '10k GPU-Driven' },
  { id: 'class-a-dfm', label: 'Class-A & DFM' },
  { id: 'multiphysics', label: 'Multiphysics' },
  { id: 'digital-twin', label: 'Digital Twin' },
  { id: 'xr-bim', label: 'WebXR & BIM' },
];

export function GpuEngineShowcaseLabPanel({ doc }: GpuEngineShowcaseLabPanelProps) {
  const [tab, setTab] = useState<GpuShowcaseTab>('live-doc-dfm');
  const [physicsKind, setPhysicsKind] = useState<MultiphysicsKind>('fdtd');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [gpuDriven, setGpuDriven] = useState<GpuDrivenSnapshot | null>(null);
  const [classADfm, setClassADfm] = useState<ClassADfmSnapshot | null>(null);
  const [multiphysics, setMultiphysics] = useState<MultiphysicsSnapshot | null>(null);
  const [parityBench, setParityBench] = useState<import('@barocss/gpu').WebGpuMultiphysicsBenchmarkResult | null>(null);
  const [parityBusy, setParityBusy] = useState(false);
  const [digitalTwin, setDigitalTwin] = useState<DigitalTwinSnapshot | null>(null);
  const [replayIndex, setReplayIndex] = useState(12);
  const [xrBim, setXrBim] = useState<XrBimSnapshot | null>(null);

  useEffect(() => {
    let live = true;
    setError(null);
    const run = async () => {
      if (tab === 'gpu-driven' && !gpuDriven) {
        setBusy(true);
        const snap = await runGpuDrivenShowcase();
        if (live) setGpuDriven(snap);
      } else if (tab === 'class-a-dfm' && !classADfm) {
        setBusy(true);
        const snap = await runClassADfmShowcase();
        if (live) setClassADfm(snap);
      } else if (tab === 'multiphysics' && multiphysics?.kind !== physicsKind) {
        setBusy(true);
        const snap = await runMultiphysicsShowcase(physicsKind);
        if (live) setMultiphysics(snap);
      } else if (tab === 'digital-twin' && !digitalTwin) {
        setBusy(true);
        const snap = await runDigitalTwinShowcase();
        if (live) setDigitalTwin(snap);
      } else if (tab === 'xr-bim' && !xrBim) {
        setBusy(true);
        const snap = await runXrBimShowcase();
        if (live) setXrBim(snap);
      }
    };
    run()
      .catch(e => { if (live) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [tab, physicsKind, gpuDriven, classADfm, multiphysics, digitalTwin, xrBim]);

  const activeReplay = digitalTwin?.replayFrames[Math.min(replayIndex, (digitalTwin?.replayFrames.length ?? 1) - 1)];

  return (
    <div className="block" data-gpu-engine-showcase-panel="true">
      <div className="block-title">WEBGPU ENGINE &amp; MULTIPHYSICS</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6, marginBottom: 8 }}>
        {TABS.map(item => (
          <Button
            key={item.id}
            type="button"
            size="xs"
            variant={tab === item.id ? 'secondary' : 'outline'}
            data-gpu-showcase-tab={item.id}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </Button>
        ))}
      </div>

      {busy && <div className="muted small">Running live WebGPU engine module…</div>}
      {error && <div role="alert" className="diag">{error}</div>}

      {tab === 'live-doc-dfm' && <LiveGpuDfmSection doc={doc} />}

      {tab === 'gpu-lbm' && <GpuProbeLbmSection />}

      {tab === 'bvh-instancing' && <GpuBvhInstancingSection />}
      {tab === 'mat-frustum' && <GpuMatFrustumSection />}
      {tab === 'cloth-uv' && <GpuClothUvSection />}

      {tab === 'gpu-driven' && gpuDriven && (
        <div data-gpu-showcase-view="gpu-driven">
          <div className="kv">
            <span>Assembly Scale</span>
            <span className="mono">{gpuDriven.totalParts.toLocaleString()} parts · {gpuDriven.cullTimeMs} ms cull</span>
          </div>
          <div className="kv">
            <span>Indirect Draws</span>
            <span className="mono">{gpuDriven.naiveDrawCalls.toLocaleString()} → {gpuDriven.indirectDrawCalls} (-{gpuDriven.drawCallReductionPct}%)</span>
          </div>
          <div className="kv">
            <span>Visibility / Cull</span>
            <span className="mono">Vis {gpuDriven.visibleParts} · Frust {gpuDriven.frustumCulled} · Hi-Z {gpuDriven.hiZOccluded}</span>
          </div>
          <div className="kv">
            <span>Temporal PathTrace</span>
            <span className="mono">HDRI CDF Hit {gpuDriven.envCacheHitRatePct}% · α {gpuDriven.temporalTemporalAlpha}</span>
          </div>
          <div style={{ marginTop: 8, background: '#0f172a', borderRadius: 4, padding: 6, border: '1px solid rgba(255,255,255,0.14)' }}>
            <svg viewBox="0 0 300 54" width="100%" height="54" aria-label="GPU-Driven cull breakdown bar">
              <text x="6" y="13" fill="#cbd5e1" fontFamily="ui-monospace, monospace" fontSize="9">
                10,000-Part GPU-Driven Frustum + Hi-Z Compaction
              </text>
              {(() => {
                const total = Math.max(1, gpuDriven.totalParts);
                const wVis = (gpuDriven.visibleParts / total) * 288;
                const wFrust = (gpuDriven.frustumCulled / total) * 288;
                const wHiz = (gpuDriven.hiZOccluded / total) * 288;
                const wSub = Math.max(0, 288 - wVis - wFrust - wHiz);
                return (
                  <>
                    <rect x="6" y="20" width={wVis} height="14" rx="2" fill="#22c55e" />
                    <rect x={6 + wVis} y="20" width={wFrust} height="14" fill="#3b82f6" />
                    <rect x={6 + wVis + wFrust} y="20" width={wHiz} height="14" fill="#f59e0b" />
                    <rect x={6 + wVis + wFrust + wHiz} y="20" width={wSub} height="14" fill="#64748b" />
                    <text x="6" y="47" fill="#94a3b8" fontFamily="ui-monospace, monospace" fontSize="8.2">
                      Vis {gpuDriven.visibleParts} (Green) · Frustum {gpuDriven.frustumCulled} (Blue) · Hi-Z {gpuDriven.hiZOccluded} (Amber)
                    </text>
                  </>
                );
              })()}
            </svg>
          </div>
        </div>
      )}

      {tab === 'class-a-dfm' && classADfm && (
        <div data-gpu-showcase-view="class-a-dfm">
          <div className="kv">
            <span>Class-A G1 Match</span>
            <span className="mono">{classADfm.beforeG1Deg}° → {classADfm.afterG1Deg}°</span>
          </div>
          <div className="kv">
            <span>Class-A G2 Δκ</span>
            <span className="mono">{classADfm.beforeG2Gap} → {classADfm.afterG2Gap} (Peak κ {classADfm.combPeakK})</span>
          </div>
          <div className="kv">
            <span>DFM Pipeline ({classADfm.dfmBackend})</span>
            <span className="mono">{classADfm.dfmStatus} · {classADfm.minWallMM}–{classADfm.maxWallMM} mm · {classADfm.dfmTotalMs} ms</span>
          </div>
          <div className="kv">
            <span>Mold / Thin Audit</span>
            <span className="mono">Thin {classADfm.thinCount} · Undercuts {classADfm.undercutCount} · Parting {classADfm.partingSegments} seg</span>
          </div>
          <div style={{ marginTop: 8, background: '#0f172a', borderRadius: 4, padding: 6, border: '1px solid rgba(255,255,255,0.14)' }}>
            <svg viewBox="0 0 300 84" width="100%" height="84" aria-label="Class-A curvature comb graph">
              <text x="10" y="12" fill="#cbd5e1" fontFamily="ui-monospace, monospace" fontSize="9">
                Class-A Bicubic Seam Curvature Comb (G2 Matched)
              </text>
              <line x1="12" y1="70" x2="288" y2="70" stroke="rgba(148,163,184,0.45)" strokeWidth="1" />
              <polyline fill="none" stroke="#38bdf8" strokeWidth="1.8" points={classADfm.combSvgPoints} />
            </svg>
          </div>
        </div>
      )}

      {tab === 'multiphysics' && (
        <div data-gpu-showcase-view="multiphysics">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 6 }}>
            {([
              ['fdtd', 'EM / EMI FDTD'],
              ['lbm', 'Thermal-CFD LBM'],
              ['optics', 'Spectral Optics'],
              ['nvh', 'NVH Acoustics'],
            ] as const).map(([id, label]) => (
              <Button
                key={id}
                type="button"
                size="xs"
                variant={physicsKind === id ? 'secondary' : 'outline'}
                data-gpu-physics-kind={id}
                onClick={() => setPhysicsKind(id)}
              >
                {label}
              </Button>
            ))}
          </div>
          {multiphysics && (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                <span className="muted small">{multiphysics.headline}</span>
                <span
                  className="mono"
                  data-multiphysics-backend={multiphysics.backend}
                  style={{
                    fontSize: 10,
                    padding: '1px 6px',
                    borderRadius: 99,
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                    background: multiphysics.backend === 'WEBGPU' ? 'rgba(34,197,94,0.18)' : 'rgba(148,163,184,0.18)',
                    color: multiphysics.backend === 'WEBGPU' ? '#4ade80' : '#cbd5e1',
                  }}
                >
                  {multiphysics.backend} · {multiphysics.computeTimeMs}ms
                </span>
              </div>
              {multiphysics.metrics.map(m => (
                <div className="kv" key={m.label}>
                  <span>{m.label}</span>
                  <span className="mono">{m.value}</span>
                </div>
              ))}
              <div style={{ marginTop: 8, background: '#0f172a', borderRadius: 4, padding: 4, border: '1px solid rgba(255,255,255,0.14)' }}>
                <img
                  src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(multiphysics.svgMarkup)}`}
                  alt={multiphysics.headline}
                  style={{ width: '100%', height: 'auto', display: 'block' }}
                />
              </div>
              <div style={{ marginTop: 8 }}>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={parityBusy}
                  data-run-webgpu-parity="true"
                  onClick={() => {
                    setParityBusy(true);
                    void (async () => {
                      try {
                        const gpu = await import('@barocss/gpu');
                        const dev = await getComputeDevice();
                        const res = await gpu.benchmarkWebGpuMultiphysicsParity(dev);
                        setParityBench(res);
                      } catch (e) {
                        setError(e instanceof Error ? e.message : String(e));
                      } finally {
                        setParityBusy(false);
                      }
                    })();
                  }}
                >
                  {parityBusy ? 'Benchmarking WGSL Shaders…' : 'Verify CPU ↔ WebGPU WGSL Parity (3 Shaders)'}
                </Button>
                {parityBench && (
                  <div style={{ marginTop: 6 }} data-webgpu-parity-results="true">
                    <div className="kv">
                      <span>WGSL Status</span>
                      <span className="mono" style={{ color: parityBench.allParityPassed ? '#4ade80' : '#f87171', whiteSpace: 'nowrap' }}>
                        {parityBench.webgpuAvailable ? 'WEBGPU LIVE' : 'CPU FALLBACK'} · {parityBench.allParityPassed ? '3/3 PASS' : 'CHECK'}
                      </span>
                    </div>
                    {parityBench.entries.map(row => (
                      <div
                        key={row.solver}
                        style={{
                          marginTop: 4,
                          padding: '5px 7px',
                          borderRadius: 6,
                          background: 'rgba(255,255,255,0.025)',
                          border: '1px solid rgba(255,255,255,0.08)',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontSize: 10.5 }}>
                          <span style={{ fontWeight: 600 }}>{row.label}</span>
                          <span className="mono" style={{ color: row.parityPassed ? '#4ade80' : '#f87171', whiteSpace: 'nowrap', flexShrink: 0 }}>
                            {row.backend.toUpperCase()} · {row.parityPassed ? 'PASS' : 'FAIL'}
                          </span>
                        </div>
                        <div className="muted mono" style={{ fontSize: 9.5, marginTop: 2 }}>
                          CPU {row.cpuTimeMs}ms vs GPU {row.gpuTimeMs}ms ({row.speedupX}×) · Δ {row.relErrorPct}%
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'digital-twin' && digitalTwin && (
        <div data-gpu-showcase-view="digital-twin">
          <div className="kv">
            <span>Telemetry Stream</span>
            <span className="mono">{digitalTwin.packetsIngested.toLocaleString()} pkts · {digitalTwin.channelCount} ch · {digitalTwin.avgBatchLatencyMs} ms</span>
          </div>
          <div className="kv">
            <span>TNP v3 Anchor</span>
            <span className="mono">{digitalTwin.tnpResolvedLabel}</span>
          </div>
          <div className="kv">
            <span>Alerts Logged</span>
            <span className="mono">{digitalTwin.anomalyCount} anomalies · Max {digitalTwin.maxFrameLatencyMs} ms</span>
          </div>
          <label className="analysis-row" style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="muted" style={{ fontSize: 11 }}>Replay</span>
            <input
              type="range"
              aria-label="Digital twin time-travel replay"
              min={0}
              max={Math.max(0, digitalTwin.replayFrames.length - 1)}
              step={1}
              value={replayIndex}
              onChange={e => setReplayIndex(Number(e.target.value))}
              style={{ flex: 1 }}
            />
            <span className="mono" style={{ fontSize: 11 }}>t+{replayIndex * 125}ms</span>
          </label>
          {activeReplay && activeReplay.channels.map(ch => (
            <div className="kv" key={ch.channelId}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 8, height: 8, borderRadius: 99, background: ch.colorHex, display: 'inline-block' }} />
                {ch.label}
              </span>
              <span className="mono">{ch.value} {ch.unit} ({ch.severity})</span>
            </div>
          ))}
          <div style={{ marginTop: 8, background: '#0f172a', borderRadius: 4, padding: 6, border: '1px solid rgba(255,255,255,0.14)' }}>
            <svg viewBox="0 0 300 54" width="100%" height="54" aria-label="Spindle temperature telemetry sparkline">
              <text x="8" y="10" fill="#cbd5e1" fontFamily="ui-monospace, monospace" fontSize="8.2">
                Spindle Bearing Thermal Trend (°C) · Replay Buffer
              </text>
              <polyline fill="none" stroke="#f97316" strokeWidth="1.8" points={digitalTwin.sparklinePoints} />
            </svg>
          </div>
        </div>
      )}

      {tab === 'xr-bim' && xrBim && (
        <div data-gpu-showcase-view="xr-bim">
          <div className="kv">
            <span>WebXR Stereo (90 fps)</span>
            <span className="mono">{xrBim.xrFrameMs} ms/f · {xrBim.xrMeets90Fps ? '90 FPS PASS' : 'WARN'}</span>
          </div>
          <div className="kv">
            <span>Foveated LOD</span>
            <span className="mono">{(xrBim.xrTotalTriangles / 1e6).toFixed(1)}M → {(xrBim.xrRenderedPerEye / 1e3).toFixed(0)}k tris/eye (-{xrBim.xrFoveationSavingsPct}%)</span>
          </div>
          <div className="kv">
            <span>Spatial Snap Error</span>
            <span className="mono">{xrBim.xrSnapErrorMM} mm (Bolt Hole CAD Snap)</span>
          </div>
          <div className="kv">
            <span>BIM RTE (500 km UTM)</span>
            <span className="mono">FP32 {xrBim.bimNaiveJitterMM} mm → RTE {xrBim.bimRteJitterMM} mm</span>
          </div>
          <div className="kv">
            <span>50k Clash &amp; BCF 2.1</span>
            <span className="mono">{xrBim.bimHardClashes} hard / {xrBim.bimSoftClashes} soft · {xrBim.bimElapsedMs} ms · {xrBim.bcfTopics} BCF</span>
          </div>
        </div>
      )}
    </div>
  );
}
