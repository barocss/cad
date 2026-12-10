import {
  OPTICAL_BK7,
  OPTICAL_SF11,
  evaluateHalfWaveDipolePattern,
  simulateFdtdEmiShielding,
  simulateMbdSpringFriction,
  solveStructuralModalNvh,
  traceSpectralDispersion,
  type DipoleAntennaPatternSample,
  type FdtdShieldingResult,
  type FdtdShieldingSpec,
  type MbdSimulationResult,
  type MbdSpringDamperBody,
  type ModalAnalysisResult,
  type OpticalGlassMaterial,
  type SpectralPrismTraceResult,
} from '@barocss/cad-cae';

// ---------------------------------------------------------------------------
// Cauchy / Fresnel Spectral Dispersion Optics
// ---------------------------------------------------------------------------

export type SpectralGlassId = 'n-bk7' | 'n-sf11' | 'fused-silica';

export const SPECTRAL_GLASS_OPTIONS: readonly {
  readonly id: SpectralGlassId;
  readonly label: string;
  readonly material: OpticalGlassMaterial;
}[] = [
  { id: 'n-sf11', label: 'N-SF11 Dense Flint (High Dispersion)', material: OPTICAL_SF11 },
  { id: 'n-bk7', label: 'N-BK7 Borosilicate Crown', material: OPTICAL_BK7 },
  {
    id: 'fused-silica',
    label: 'UV Fused Silica (Low Dispersion)',
    material: { name: 'Fused Silica', cauchyA: 1.4484, cauchyB: 0.00354 },
  },
];

export const SPECTRAL_WAVELENGTHS_NM: readonly number[] = [420, 486, 550, 588, 656, 700];

export function getSpectralGlass(id: SpectralGlassId): OpticalGlassMaterial {
  return (SPECTRAL_GLASS_OPTIONS.find(g => g.id === id) ?? SPECTRAL_GLASS_OPTIONS[0]).material;
}

export function evaluateSpectralDispersionPanel(
  glassId: SpectralGlassId,
  incidentAngleDeg: number,
  slabThicknessMM: number,
): SpectralPrismTraceResult {
  return traceSpectralDispersion(
    getSpectralGlass(glassId),
    incidentAngleDeg,
    slabThicknessMM,
    SPECTRAL_WAVELENGTHS_NM,
  );
}

// ---------------------------------------------------------------------------
// 1D Yee-Grid FDTD EMI Shielding & Half-Wave Dipole Antenna Pattern
// ---------------------------------------------------------------------------

export type FdtdPresetId = 'conductive-abs-24ghz' | 'carbon-composite-5ghz' | 'al-foil-1ghz';

export interface FdtdPreset {
  readonly id: FdtdPresetId;
  readonly label: string;
  readonly spec: FdtdShieldingSpec;
}

export const FDTD_PRESETS: readonly FdtdPreset[] = [
  {
    id: 'conductive-abs-24ghz',
    label: 'Conductive ABS Housing (2.4 GHz Wi-Fi)',
    spec: {
      gridCells: 120,
      cellSizeMM: 1.0,
      steps: 260,
      shieldStartCell: 55,
      shieldEndCell: 60,
      shieldConductivitySPerM: 120,
      sourceFrequencyGHz: 2.4,
    },
  },
  {
    id: 'carbon-composite-5ghz',
    label: 'CFRP Avionics Bay Wall (5.8 GHz)',
    spec: {
      gridCells: 120,
      cellSizeMM: 0.8,
      steps: 260,
      shieldStartCell: 55,
      shieldEndCell: 60,
      shieldConductivitySPerM: 5000,
      sourceFrequencyGHz: 5.8,
    },
  },
  {
    id: 'al-foil-1ghz',
    label: 'EMI Copper/Al Gasket Wall (1.0 GHz)',
    spec: {
      gridCells: 120,
      cellSizeMM: 1.5,
      steps: 260,
      shieldStartCell: 55,
      shieldEndCell: 58,
      shieldConductivitySPerM: 50_000,
      sourceFrequencyGHz: 1.0,
    },
  },
];

export function getFdtdPreset(id: FdtdPresetId): FdtdPreset {
  return FDTD_PRESETS.find(p => p.id === id) ?? FDTD_PRESETS[0];
}

export const DIPOLE_ANTENNA_PATTERN: readonly DipoleAntennaPatternSample[] =
  evaluateHalfWaveDipolePattern(10);

export function evaluateFdtdPanel(spec: FdtdShieldingSpec): FdtdShieldingResult {
  return simulateFdtdEmiShielding(spec);
}

// ---------------------------------------------------------------------------
// Multi-Body Dynamics (RK4 Spring-Damper-Friction) & Modal NVH Acoustics
// ---------------------------------------------------------------------------

export type MbdNvhPresetId = 'robot-endstop-impact' | 'ev-motor-mount-nvh' | 'precision-stage-stickslip';

export interface MbdNvhPreset {
  readonly id: MbdNvhPresetId;
  readonly label: string;
  readonly body: MbdSpringDamperBody;
  readonly stiffnessK: readonly (readonly number[])[];
  readonly massDiagKg: readonly number[];
  readonly radiatingAreaM2: number;
}

export const MBD_NVH_PRESETS: readonly MbdNvhPreset[] = [
  {
    id: 'robot-endstop-impact',
    label: 'Robot Axis End-Stop & 3-DOF Frame NVH',
    body: {
      id: 'axis-carriage',
      massKg: 12,
      initialPosM: 0.04,
      initialVelMPerS: 0.8,
      stiffnessNPerM: 18_000,
      dampingNPerMPerS: 140,
      frictionMu: 0.12,
      driveForceN: 0,
      driveFreqHz: 0,
    },
    stiffnessK: [
      [420_000, -180_000, 0],
      [-180_000, 360_000, -180_000],
      [0, -180_000, 180_000],
    ],
    massDiagKg: [8, 6, 4],
    radiatingAreaM2: 0.12,
  },
  {
    id: 'ev-motor-mount-nvh',
    label: 'EV Traction Motor Mount & Housing NVH',
    body: {
      id: 'motor-subframe',
      massKg: 45,
      initialPosM: 0.015,
      initialVelMPerS: 0.25,
      stiffnessNPerM: 95_000,
      dampingNPerMPerS: 450,
      frictionMu: 0.08,
      driveForceN: 240,
      driveFreqHz: 14,
    },
    stiffnessK: [
      [1_800_000, -900_000, 0],
      [-900_000, 1_500_000, -600_000],
      [0, -600_000, 600_000],
    ],
    massDiagKg: [24, 15, 9],
    radiatingAreaM2: 0.22,
  },
  {
    id: 'precision-stage-stickslip',
    label: 'Linear Stage Friction Damping & Bed NVH',
    body: {
      id: 'linear-stage',
      massKg: 5,
      initialPosM: 0.02,
      initialVelMPerS: 0.0,
      stiffnessNPerM: 12_000,
      dampingNPerMPerS: 45,
      frictionMu: 0.18,
    },
    stiffnessK: [
      [650_000, -300_000, 0],
      [-300_000, 600_000, -300_000],
      [0, -300_000, 300_000],
    ],
    massDiagKg: [4.5, 3.2, 2.0],
    radiatingAreaM2: 0.08,
  },
];

export function getMbdNvhPreset(id: MbdNvhPresetId): MbdNvhPreset {
  return MBD_NVH_PRESETS.find(p => p.id === id) ?? MBD_NVH_PRESETS[0];
}

export interface MbdNvhEvaluation {
  readonly mbd: MbdSimulationResult;
  readonly nvh: ModalAnalysisResult;
}

export function evaluateMbdNvhPanel(
  body: MbdSpringDamperBody,
  stiffnessK: readonly (readonly number[])[],
  massDiagKg: readonly number[],
  radiatingAreaM2: number,
): MbdNvhEvaluation {
  return {
    mbd: simulateMbdSpringFriction(body, { durationS: 0.8, dtS: 0.002 }),
    nvh: solveStructuralModalNvh(stiffnessK, massDiagKg, { radiatingAreaM2 }),
  };
}
