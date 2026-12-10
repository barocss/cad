import {
  generateIndustrialFlangeScanCloud,
  reconstructFlangeBrepFromScanCloud,
  renderScanDeviationHeatmapSvg,
  type ScanToBrepReconstructionResult,
} from '@barocss/cad-cae';
import type { StudioDoc } from '../doc/types';

export type ReverseScanPresetId = 'machined-flange-1m' | 'worn-housing-250k';

export interface ReverseScanPreset {
  readonly id: ReverseScanPresetId;
  readonly label: string;
  readonly pointCount: number;
  readonly outerRadiusMM: number;
  readonly boreRadiusMM: number;
  readonly boltCircleRadiusMM: number;
  readonly boltHoleRadiusMM: number;
  readonly heightMM: number;
  readonly noiseSigmaMM: number;
  readonly outlierRatio: number;
}

export const REVERSE_SCAN_PRESETS: readonly ReverseScanPreset[] = [
  {
    id: 'machined-flange-1m',
    label: '1M-Pt Machined Flange Scan',
    pointCount: 1_000_000,
    outerRadiusMM: 46,
    boreRadiusMM: 16,
    boltCircleRadiusMM: 31,
    boltHoleRadiusMM: 4.5,
    heightMM: 20,
    noiseSigmaMM: 0.014,
    outlierRatio: 0.015,
  },
  {
    id: 'worn-housing-250k',
    label: '250k-Pt Bearing Housing Scan',
    pointCount: 250_000,
    outerRadiusMM: 38,
    boreRadiusMM: 12,
    boltCircleRadiusMM: 25,
    boltHoleRadiusMM: 3.4,
    heightMM: 16,
    noiseSigmaMM: 0.018,
    outlierRatio: 0.02,
  },
];

export interface ReverseEngineeringLiveSummary {
  readonly preset: ReverseScanPreset;
  readonly reconstruction: ScanToBrepReconstructionResult;
  readonly heatmapSvg: string;
}

const liveCache = new Map<ReverseScanPresetId, ReverseEngineeringLiveSummary>();

export function evaluateReverseScanPresetLive(
  preset: ReverseScanPreset = REVERSE_SCAN_PRESETS[0],
): ReverseEngineeringLiveSummary {
  const hit = liveCache.get(preset.id);
  if (hit) return hit;

  const cloud = generateIndustrialFlangeScanCloud({
    pointCount: preset.pointCount,
    outerRadiusMM: preset.outerRadiusMM,
    boreRadiusMM: preset.boreRadiusMM,
    boltCircleRadiusMM: preset.boltCircleRadiusMM,
    boltHoleRadiusMM: preset.boltHoleRadiusMM,
    heightMM: preset.heightMM,
    noiseSigmaMM: preset.noiseSigmaMM,
    outlierRatio: preset.outlierRatio,
  });
  const reconstruction = reconstructFlangeBrepFromScanCloud(cloud, 0.05);
  const heatmapSvg = renderScanDeviationHeatmapSvg(reconstruction);
  const summary: ReverseEngineeringLiveSummary = { preset, reconstruction, heatmapSvg };
  liveCache.set(preset.id, summary);
  return summary;
}

export function buildReverseEngineeringStudioDoc(
  preset: ReverseScanPreset = REVERSE_SCAN_PRESETS[0],
): StudioDoc {
  const live = evaluateReverseScanPresetLive(preset);
  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 1,
    units: 'mm',
    parameters: {},
    nodes: [
      {
        kind: 'base-feature',
        id: 'n0',
        name: `Scan B-Rep (${preset.label})`,
        brep: live.reconstruction.brep,
        units: 'mm',
      },
    ],
    outputs: {
      reconstructedPart: { node: 0, side: 'solid' },
    },
  };
}

export interface ReverseEngineeringStressReport {
  readonly qualified: boolean;
  readonly pointCount: number;
  readonly brepValid: boolean;
  readonly rmsDeviationMM: number;
  readonly inTolerancePct: number;
  readonly elapsedMs: number;
  readonly boltHolesRecovered: number;
  readonly negativeControlsPassed: number;
  readonly negativeControlsTotal: number;
  readonly summary: string;
}

export function runReverseEngineeringStressSuite(): ReverseEngineeringStressReport {
  const mainRun = evaluateReverseScanPresetLive(REVERSE_SCAN_PRESETS[0]);
  const r = mainRun.reconstruction;

  let negPassed = 0;
  const negTotal = 2;

  // Neg 1: Too few points (< 40) refused explicitly
  try {
    reconstructFlangeBrepFromScanCloud(new Float32Array(30), 0.05);
  } catch {
    negPassed += 1;
  }

  // Neg 2: Severely warped/corrupted scan (noise sigma 0.14 mm >> 0.05 mm tol) fails RMS/in-tolerance gate
  const noisyCloud = generateIndustrialFlangeScanCloud({
    pointCount: 15_000,
    noiseSigmaMM: 0.14,
    outlierRatio: 0.0,
    seed: 0xbad5ca1,
  });
  const noisyRecon = reconstructFlangeBrepFromScanCloud(noisyCloud, 0.05);
  if (noisyRecon.rmsDeviationMM > 0.05 && noisyRecon.inToleranceRatio < 0.7) {
    negPassed += 1;
  }

  const inTolerancePct = +(r.inToleranceRatio * 100).toFixed(1);
  const qualified =
    r.pointCount >= 1_000_000
    && r.brepCheck.valid
    && r.rmsDeviationMM < 0.05
    && r.elapsedMs < 10_000
    && r.boltHoles.length === 4
    && r.inToleranceRatio >= 0.95
    && negPassed === negTotal;

  return {
    qualified,
    pointCount: r.pointCount,
    brepValid: r.brepCheck.valid,
    rmsDeviationMM: r.rmsDeviationMM,
    inTolerancePct,
    elapsedMs: r.elapsedMs,
    boltHolesRecovered: r.boltHoles.length,
    negativeControlsPassed: negPassed,
    negativeControlsTotal: negTotal,
    summary: `1.00M-pt Scan -> Valid B-Rep (${r.brep.faces.length} faces, ${r.boltHoles.length} bolt holes) · RMS ${r.rmsDeviationMM} mm (<0.05) · ${inTolerancePct}% in ±0.05mm · ${r.elapsedMs} ms (<10s) · ${negPassed}/${negTotal} refusals`,
  };
}
