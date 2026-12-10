import {
  analyzeCastingGatingFill,
  analyzeCastingSolidificationAndRiser,
  type CastingAlloyPreset,
  type CastingGatingFillResult,
  type CastingSolidificationRiserResult,
  type GatingMode,
  type RiserConfiguration,
} from '@barocss/cad-cae/manufacturing';

export interface SelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface CastingScenarioPreset {
  readonly id: string;
  readonly label: string;
  readonly alloy: CastingAlloyPreset;
  readonly riserConfiguration: RiserConfiguration;
  readonly gatingMode: GatingMode;
  readonly castingVolumeCm3: number;
  readonly castingSurfaceAreaCm2: number;
  readonly sprueHeadHeightMm: number;
  readonly cavityHeightAboveGateMm: number;
  readonly ingateAreaMm2: number;
}

export const CASTING_ALLOY_OPTIONS: readonly SelectOption<CastingAlloyPreset>[] = [
  { value: 'a356-aluminum', label: 'A356-T6 Aluminum (0.50 m/s limit)' },
  { value: 'carbon-steel', label: 'Carbon Steel WCB (0.80 m/s limit)' },
  { value: 'gray-iron', label: 'Gray Cast Iron G30 (0.90 m/s limit)' },
  { value: 'ductile-iron', label: 'Ductile Iron 65-45-12 (0.75 m/s limit)' },
  { value: 'bronze-c932', label: 'Bearing Bronze C932 (0.60 m/s limit)' },
];

export const RISER_CONFIG_OPTIONS: readonly SelectOption<RiserConfiguration>[] = [
  { value: 'top-open', label: 'Top Open Sand Riser (14% feed)' },
  { value: 'top-insulated', label: 'Top Insulated Sleeve (45% feed)' },
  { value: 'side-blind', label: 'Side Blind Riser (14% feed)' },
];

export const GATING_MODE_OPTIONS: readonly SelectOption<GatingMode>[] = [
  { value: 'bottom-gated', label: 'Bottom-Gated (Low Turbulence)' },
  { value: 'top-gated', label: 'Top-Gated (Gravity Drop)' },
];

export const CASTING_SCENARIO_PRESETS: readonly CastingScenarioPreset[] = [
  {
    id: 'al-housing',
    label: 'A356 Gearbox Housing (Bottom-Gated)',
    alloy: 'a356-aluminum',
    riserConfiguration: 'top-insulated',
    gatingMode: 'bottom-gated',
    castingVolumeCm3: 850,
    castingSurfaceAreaCm2: 720,
    sprueHeadHeightMm: 180,
    cavityHeightAboveGateMm: 110,
    ingateAreaMm2: 240,
  },
  {
    id: 'steel-valve-body',
    label: 'Carbon Steel Valve Body (Sand Riser)',
    alloy: 'carbon-steel',
    riserConfiguration: 'top-open',
    gatingMode: 'bottom-gated',
    castingVolumeCm3: 1600,
    castingSurfaceAreaCm2: 940,
    sprueHeadHeightMm: 260,
    cavityHeightAboveGateMm: 160,
    ingateAreaMm2: 320,
  },
  {
    id: 'iron-bearing-cap',
    label: 'Ductile Iron Bearing Cap (Side Blind)',
    alloy: 'ductile-iron',
    riserConfiguration: 'side-blind',
    gatingMode: 'top-gated',
    castingVolumeCm3: 480,
    castingSurfaceAreaCm2: 430,
    sprueHeadHeightMm: 140,
    cavityHeightAboveGateMm: 70,
    ingateAreaMm2: 180,
  },
];

export interface CastingAnalysisInput {
  readonly alloy: CastingAlloyPreset;
  readonly riserConfiguration: RiserConfiguration;
  readonly gatingMode: GatingMode;
  readonly castingVolumeCm3: number;
  readonly castingSurfaceAreaCm2: number;
  readonly sprueHeadHeightMm: number;
  readonly cavityHeightAboveGateMm: number;
  readonly ingateAreaMm2: number;
}

export interface CastingAnalysisReport {
  readonly riser: CastingSolidificationRiserResult;
  readonly gating: CastingGatingFillResult;
}

export function runCastingSolidificationAndGating(
  input: CastingAnalysisInput,
): CastingAnalysisReport {
  const safeVol = Math.max(10, input.castingVolumeCm3);
  const safeArea = Math.max(10, input.castingSurfaceAreaCm2);
  const safeHead = Math.max(20, input.sprueHeadHeightMm);
  const safeCavityH = Math.min(safeHead - 5, Math.max(5, input.cavityHeightAboveGateMm));

  const riser = analyzeCastingSolidificationAndRiser({
    alloy: input.alloy,
    castingVolumeCm3: safeVol,
    castingSurfaceAreaCm2: safeArea,
    riserConfiguration: input.riserConfiguration,
  });

  const gating = analyzeCastingGatingFill({
    alloy: input.alloy,
    gatingMode: input.gatingMode,
    castingVolumeCm3: safeVol,
    sprueHeadHeightMm: safeHead,
    cavityHeightAboveGateMm: input.gatingMode === 'bottom-gated' ? safeCavityH : undefined,
    ingateAreaMm2: Math.max(20, input.ingateAreaMm2),
  });

  return { riser, gating };
}

export function formatDurationSeconds(seconds: number): string {
  if (seconds >= 120) return `${(seconds / 60).toFixed(1)} min`;
  return `${seconds.toFixed(1)} s`;
}
