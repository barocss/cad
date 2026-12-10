import {
  analyzeKinematicDrapingShear,
  buildCompositePlyDropOffSchedule,
  evaluateCompositeLaminateClt,
  exportPlyFlatPatternsDxf,
  renderCompositeDrapingHeatmapSvg,
  simulatePinJointedDraping,
  type CompositeFlatPatternDxf,
  type CompositePlySpec,
  type CompositePlyZoneSpec,
  type DrapingWrinkleReport,
  type LaminateStiffnessSummary,
  type PinJointedDrapingResult,
} from '@barocss/cad-cae';

export type CfrpLayupPresetId = 'quasi-iso-8' | 'cross-ply-8' | 'bias-heavy-8';

export interface CfrpLayupPreset {
  readonly id: CfrpLayupPresetId;
  readonly label: string;
  readonly anglesDeg: readonly number[];
  readonly plyThicknessMM: number;
}

export const CFRP_LAYUP_PRESETS: readonly CfrpLayupPreset[] = [
  {
    id: 'quasi-iso-8',
    label: 'Quasi-Iso [0/45/-45/90]s',
    anglesDeg: [0, 45, -45, 90, 90, -45, 45, 0],
    plyThicknessMM: 0.2,
  },
  {
    id: 'cross-ply-8',
    label: 'Cross-Ply [0/90/0/90]s',
    anglesDeg: [0, 90, 0, 90, 90, 0, 90, 0],
    plyThicknessMM: 0.22,
  },
  {
    id: 'bias-heavy-8',
    label: 'Torsion [45/-45/0/45]s',
    anglesDeg: [45, -45, 0, 45, 45, 0, -45, 45],
    plyThicknessMM: 0.18,
  },
];

export interface CfrpKinematicDxfInput {
  readonly layupId: CfrpLayupPresetId;
  readonly domeHeightMM: number;
  readonly rosetteAngleDeg: number;
  readonly lockAngleDeg: number;
  readonly dartReliefEnabled: boolean;
}

export const CFRP_KINEMATIC_DEFAULTS: CfrpKinematicDxfInput = {
  layupId: CFRP_LAYUP_PRESETS[0].id,
  domeHeightMM: 115,
  rosetteAngleDeg: 0,
  lockAngleDeg: 35,
  dartReliefEnabled: true,
};

export interface CfrpKinematicDxfSummary {
  readonly valid: boolean;
  readonly error?: string;
  readonly clt: LaminateStiffnessSummary | null;
  readonly zones: readonly CompositePlyZoneSpec[];
  readonly holonomyReport: DrapingWrinkleReport | null;
  readonly drape: PinJointedDrapingResult | null;
  readonly dxf: CompositeFlatPatternDxf | null;
  readonly heatmapSvg: string;
}

export function getCfrpLayupPreset(id: CfrpLayupPresetId): CfrpLayupPreset {
  return CFRP_LAYUP_PRESETS.find((p) => p.id === id) ?? CFRP_LAYUP_PRESETS[0];
}

export function evaluateCfrpKinematicDxfPanel(
  input: CfrpKinematicDxfInput,
): CfrpKinematicDxfSummary {
  try {
    const preset = getCfrpLayupPreset(input.layupId);
    const plies: CompositePlySpec[] = preset.anglesDeg.map((angleDeg, idx) => ({
      plyId: `P${idx + 1}`,
      angleDeg,
      thicknessMM: preset.plyThicknessMM,
      zoneId: 'ROOT',
    }));

    const clt = evaluateCompositeLaminateClt(plies);
    const zones = buildCompositePlyDropOffSchedule([
      {
        zoneId: 'ROOT',
        label: 'Root Flange',
        anglesDeg: preset.anglesDeg,
        plyThicknessMM: preset.plyThicknessMM,
        rampLengthMM: 0,
      },
      {
        zoneId: 'MID',
        label: 'Mid Fairing',
        anglesDeg: preset.anglesDeg.slice(0, 6),
        plyThicknessMM: preset.plyThicknessMM,
        rampLengthMM: 12,
      },
      {
        zoneId: 'TIP',
        label: 'Nose Crown',
        anglesDeg: preset.anglesDeg.slice(0, 4),
        plyThicknessMM: preset.plyThicknessMM,
        rampLengthMM: 12,
      },
    ]);

    const domeH = Math.max(40, Math.min(180, input.domeHeightMM));
    const lockDeg = Math.max(15, Math.min(55, input.lockAngleDeg));
    const drape = simulatePinJointedDraping({
      halfLengthMM: 160,
      halfWidthMM: 120,
      domeHeightMM: domeH,
      gridHalfSteps: 6,
      stepLengthMM: 22,
      rosetteAngleDeg: input.rosetteAngleDeg,
      lockAngleDeg: lockDeg,
      dartReliefEnabled: input.dartReliefEnabled,
    });

    const curvatureK = (domeH / (160 * 120)) * 0.015;
    const holonomyReport = analyzeKinematicDrapingShear(
      [curvatureK * 0.5, curvatureK * 0.85, curvatureK * 1.15, curvatureK * 1.4],
      22 * 22,
      lockDeg,
    );

    const dxf = exportPlyFlatPatternsDxf(
      plies.slice(0, 4).map((p) => ({
        plyId: p.plyId,
        angleDeg: p.angleDeg,
        boundary2D: drape.flatBoundary2D,
      })),
    );

    const heatmapSvg = renderCompositeDrapingHeatmapSvg(drape, {
      width: 320,
      height: 156,
      title: `CFRP DRAPE · ${input.rosetteAngleDeg}° · ${input.dartReliefEnabled ? 'DART ON' : 'RAW'}`,
    });

    return {
      valid: true,
      clt,
      zones,
      holonomyReport,
      drape,
      dxf,
      heatmapSvg,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      clt: null,
      zones: [],
      holonomyReport: null,
      drape: null,
      dxf: null,
      heatmapSvg: '',
    };
  }
}
