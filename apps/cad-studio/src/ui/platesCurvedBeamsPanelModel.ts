import {
  analyzeCurvedBeamWinklerBach,
  analyzeFlatPlateBending,
  analyzeSingleCellBredtTorsion,
  type CurvedBeamWinklerBachResult,
  type CurvedBeamWinklerBachSpec,
  type FlatPlateResult,
  type FlatPlateSpec,
  type PlateSupportKind,
  type SingleCellBredtResult,
  type SingleCellBredtSpec,
} from '@barocss/cad-cae/structural';

export type FlatPlatePresetId = 'pressure-bulkhead-circ' | 'vacuum-lid-rect' | 'diaphragm-clamped';
export type CurvedBeamPresetId = 'crane-hook-trap' | 'c-clamp-tsec' | 'press-frame-rect';
export type BredtTorsionPresetId = 'wing-box-al' | 'chassis-tube-steel' | 'robot-boom-cfrp';

export interface FlatPlatePreset {
  readonly id: FlatPlatePresetId;
  readonly label: string;
  readonly spec: FlatPlateSpec;
}

export interface CurvedBeamPreset {
  readonly id: CurvedBeamPresetId;
  readonly label: string;
  readonly spec: CurvedBeamWinklerBachSpec;
}

export interface BredtTorsionPreset {
  readonly id: BredtTorsionPresetId;
  readonly label: string;
  readonly boxWidthMM: number;
  readonly boxHeightMM: number;
  readonly wallThicknessMM: number;
  readonly torqueNm: number;
  readonly lengthMM: number;
  readonly shearModulusMPa: number;
  readonly shearYieldMPa: number;
}

export const FLAT_PLATE_PRESETS: readonly FlatPlatePreset[] = [
  {
    id: 'pressure-bulkhead-circ',
    label: 'Circular Bulkhead Ø300 × 8 mm (0.4 MPa)',
    spec: {
      shape: 'circular',
      support: 'clamped',
      radiusMM: 150,
      thicknessMM: 8,
      pressureMPa: 0.4,
      elasticModulusMPa: 207_000,
      poissonsRatio: 0.3,
      yieldStrengthMPa: 250,
    },
  },
  {
    id: 'vacuum-lid-rect',
    label: 'Vacuum Chamber Lid 400×250 × 10 mm (0.1 MPa)',
    spec: {
      shape: 'rectangular',
      support: 'clamped',
      widthMM: 250,
      lengthMM: 400,
      thicknessMM: 10,
      pressureMPa: 0.101,
      elasticModulusMPa: 69_000,
      poissonsRatio: 0.33,
      yieldStrengthMPa: 276,
    },
  },
  {
    id: 'diaphragm-clamped',
    label: 'Pressure Sensor Diaphragm Ø40 × 1.2 mm',
    spec: {
      shape: 'circular',
      support: 'simply-supported',
      radiusMM: 20,
      thicknessMM: 1.2,
      pressureMPa: 0.35,
      elasticModulusMPa: 193_000,
      poissonsRatio: 0.29,
      yieldStrengthMPa: 290,
    },
  },
] as const;

export const CURVED_BEAM_PRESETS: readonly CurvedBeamPreset[] = [
  {
    id: 'crane-hook-trap',
    label: '5-Tonne Crane Hook (Trapezoidal, ri=55 mm)',
    spec: {
      innerRadiusMM: 55,
      section: {
        kind: 'trapezoidal',
        innerWidthMM: 52,
        outerWidthMM: 26,
        heightMM: 75,
      },
      bendingMomentNmm: 3_600_000,
      axialForceN: 49_000,
      yieldStrengthMPa: 550,
    },
  },
  {
    id: 'c-clamp-tsec',
    label: 'Hydraulic C-Frame Press (T-Section, ri=90 mm)',
    spec: {
      innerRadiusMM: 90,
      section: {
        kind: 't-section',
        innerFlangeWidthMM: 90,
        innerFlangeThicknessMM: 22,
        webThicknessMM: 24,
        webHeightMM: 95,
      },
      bendingMomentNmm: 18_000_000,
      axialForceN: 80_000,
      yieldStrengthMPa: 355,
    },
  },
  {
    id: 'press-frame-rect',
    label: 'Forged Chain Link / Shackle (Rect 28×44 mm)',
    spec: {
      innerRadiusMM: 32,
      section: {
        kind: 'rectangular',
        widthMM: 28,
        heightMM: 44,
      },
      bendingMomentNmm: 1_250_000,
      axialForceN: 22_000,
      yieldStrengthMPa: 480,
    },
  },
] as const;

export const BREDT_TORSION_PRESETS: readonly BredtTorsionPreset[] = [
  {
    id: 'wing-box-al',
    label: 'Al 7075 Wing Box Spar (180×90 × 2.5 mm)',
    boxWidthMM: 180,
    boxHeightMM: 90,
    wallThicknessMM: 2.5,
    torqueNm: 2400,
    lengthMM: 1600,
    shearModulusMPa: 26_900,
    shearYieldMPa: 290,
  },
  {
    id: 'chassis-tube-steel',
    label: 'Steel Frame Rail Tube (80×60 × 3.0 mm)',
    boxWidthMM: 80,
    boxHeightMM: 60,
    wallThicknessMM: 3.0,
    torqueNm: 1400,
    lengthMM: 1200,
    shearModulusMPa: 79_300,
    shearYieldMPa: 210,
  },
  {
    id: 'robot-boom-cfrp',
    label: 'Hollow Boom Tube (110×110 × 2.0 mm)',
    boxWidthMM: 110,
    boxHeightMM: 110,
    wallThicknessMM: 2.0,
    torqueNm: 1100,
    lengthMM: 1000,
    shearModulusMPa: 26_000,
    shearYieldMPa: 180,
  },
] as const;

export function getFlatPlatePreset(id: FlatPlatePresetId): FlatPlatePreset {
  return FLAT_PLATE_PRESETS.find(p => p.id === id) ?? FLAT_PLATE_PRESETS[0];
}

export function getCurvedBeamPreset(id: CurvedBeamPresetId): CurvedBeamPreset {
  return CURVED_BEAM_PRESETS.find(p => p.id === id) ?? CURVED_BEAM_PRESETS[0];
}

export function getBredtTorsionPreset(id: BredtTorsionPresetId): BredtTorsionPreset {
  return BREDT_TORSION_PRESETS.find(p => p.id === id) ?? BREDT_TORSION_PRESETS[0];
}

export function evaluateFlatPlatePanel(
  presetId: FlatPlatePresetId,
  support: PlateSupportKind,
  thicknessMM: number,
  pressureMPa: number,
): FlatPlateResult {
  const base = getFlatPlatePreset(presetId).spec;
  return analyzeFlatPlateBending({
    ...base,
    support,
    thicknessMM,
    pressureMPa,
  });
}

export function evaluateCurvedBeamPanel(
  presetId: CurvedBeamPresetId,
  innerRadiusMM: number,
  bendingMomentNm: number,
  axialForceKN: number,
): CurvedBeamWinklerBachResult {
  const base = getCurvedBeamPreset(presetId).spec;
  return analyzeCurvedBeamWinklerBach({
    ...base,
    innerRadiusMM,
    bendingMomentNmm: bendingMomentNm * 1000,
    axialForceN: axialForceKN * 1000,
  });
}

export function evaluateBredtTorsionPanel(
  preset: BredtTorsionPreset,
  wallThicknessMM: number,
  torqueNm: number,
  lengthMM: number,
): SingleCellBredtResult {
  const hw = preset.boxWidthMM * 0.5;
  const hh = preset.boxHeightMM * 0.5;
  const spec: SingleCellBredtSpec = {
    vertices: [
      [-hw, -hh],
      [hw, -hh],
      [hw, hh],
      [-hw, hh],
    ],
    uniformThicknessMM: wallThicknessMM,
    torqueNmm: torqueNm * 1000,
    shearModulusMPa: preset.shearModulusMPa,
    lengthMM,
    shearYieldMPa: preset.shearYieldMPa,
  };
  return analyzeSingleCellBredtTorsion(spec);
}
