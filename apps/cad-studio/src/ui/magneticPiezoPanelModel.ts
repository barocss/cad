import {
  analyzeActiveMagneticBearing,
  analyzeMagneticCoupling,
  analyzeMechanicalFaceSeal,
  type ActiveMagneticBearingInput,
  type ActiveMagneticBearingResult,
  type ContainmentShroudMaterial,
  type MagneticCouplingInput,
  type MagneticCouplingResult,
  type MechanicalFaceSealInput,
  type MechanicalFaceSealResult,
} from '@barocss/cad-cae/mechanical';
import {
  analyzePiezoelectricStackActuator,
  type PiezoStackInput,
  type PiezoStackResult,
} from '@barocss/cad-cae/multiphysics';

// ---------------------------------------------------------------------------
// Synchronous Magnetic Coupling & Containment Shroud Eddy Loss
// ---------------------------------------------------------------------------

export type MagCouplingPresetId =
  | 'chem-pump-hastelloy'
  | 'ultra-clean-ceramic'
  | 'high-torque-smco';

export interface MagCouplingPreset {
  readonly id: MagCouplingPresetId;
  readonly label: string;
  readonly input: MagneticCouplingInput;
}

export const SHROUD_MATERIAL_OPTIONS: readonly {
  readonly value: ContainmentShroudMaterial;
  readonly label: string;
}[] = [
  { value: 'hastelloy-c276', label: 'Hastelloy C-276 (1.25 µΩ·m)' },
  { value: 'titanium-gr5', label: 'Ti-6Al-4V Gr5 (1.70 µΩ·m)' },
  { value: 'ss316l', label: 'SS 316L (0.74 µΩ·m)' },
  { value: 'ceramic-peek', label: 'ZrO₂ / PEEK (Zero Eddy)' },
];

export const MAG_COUPLING_PRESETS: readonly MagCouplingPreset[] = [
  {
    id: 'chem-pump-hastelloy',
    label: 'Chemical Mag-Drive Pump (Hastelloy C-276)',
    input: {
      polePairs: 6,
      airGapMeanRadiusM: 0.055,
      magnetAxialLengthM: 0.08,
      magnetThicknessM: 0.008,
      radialAirGapM: 0.004,
      magnetRemanenceT: 1.22,
      speedRpm: 1750,
      loadTorqueNm: 35,
      shroudMaterial: 'hastelloy-c276',
      shroudThicknessM: 0.0015,
    },
  },
  {
    id: 'ultra-clean-ceramic',
    label: 'Zero-Loss Semiconductor Pump (Ceramic Can)',
    input: {
      polePairs: 4,
      airGapMeanRadiusM: 0.042,
      magnetAxialLengthM: 0.06,
      magnetThicknessM: 0.007,
      radialAirGapM: 0.0035,
      magnetRemanenceT: 1.25,
      speedRpm: 3000,
      loadTorqueNm: 16,
      shroudMaterial: 'ceramic-peek',
      shroudThicknessM: 0.002,
    },
  },
  {
    id: 'high-torque-smco',
    label: 'High-Temp SmCo Autoclave Mixer (Ti Gr5)',
    input: {
      polePairs: 8,
      airGapMeanRadiusM: 0.075,
      magnetAxialLengthM: 0.11,
      magnetThicknessM: 0.01,
      radialAirGapM: 0.0045,
      magnetRemanenceT: 1.05,
      speedRpm: 900,
      loadTorqueNm: 85,
      shroudMaterial: 'titanium-gr5',
      shroudThicknessM: 0.002,
    },
  },
];

export function getMagCouplingPreset(id: MagCouplingPresetId): MagCouplingPreset {
  return MAG_COUPLING_PRESETS.find(p => p.id === id) ?? MAG_COUPLING_PRESETS[0];
}

export function evaluateMagCouplingPanel(
  input: MagneticCouplingInput,
): MagneticCouplingResult {
  return analyzeMagneticCoupling(input);
}

// ---------------------------------------------------------------------------
// Active Magnetic Bearing (AMB) Radial Actuator
// ---------------------------------------------------------------------------

export type AmbPresetId = 'turbo-compressor-amb' | 'high-speed-spindle-amb' | 'flywheel-ups-amb';

export interface AmbPreset {
  readonly id: AmbPresetId;
  readonly label: string;
  readonly input: ActiveMagneticBearingInput;
}

export const AMB_PRESETS: readonly AmbPreset[] = [
  {
    id: 'turbo-compressor-amb',
    label: 'Centrifugal Turbo-Compressor 8-Pole AMB',
    input: {
      poleFaceAreaMm2: 1200,
      turnsPerPolePair: 90,
      nominalAirgapMm: 0.5,
      poleHalfAngleDeg: 22.5,
      biasCurrentA: 4.5,
      controlCurrentA: 1.8,
      rotorDisplacementMm: 0.04,
      saturationFluxDensityT: 1.5,
      coilResistanceOhm: 0.45,
    },
  },
  {
    id: 'high-speed-spindle-amb',
    label: '60k RPM CNC Grinding Spindle AMB',
    input: {
      poleFaceAreaMm2: 420,
      turnsPerPolePair: 60,
      nominalAirgapMm: 0.35,
      poleHalfAngleDeg: 22.5,
      biasCurrentA: 3.0,
      controlCurrentA: 1.2,
      rotorDisplacementMm: 0.02,
      saturationFluxDensityT: 1.5,
      coilResistanceOhm: 0.35,
    },
  },
  {
    id: 'flywheel-ups-amb',
    label: 'Vacuum Flywheel Energy Storage AMB',
    input: {
      poleFaceAreaMm2: 1800,
      turnsPerPolePair: 110,
      nominalAirgapMm: 0.65,
      poleHalfAngleDeg: 22.5,
      biasCurrentA: 5.0,
      controlCurrentA: 2.0,
      rotorDisplacementMm: 0.05,
      saturationFluxDensityT: 1.55,
      coilResistanceOhm: 0.55,
    },
  },
];

export function getAmbPreset(id: AmbPresetId): AmbPreset {
  return AMB_PRESETS.find(p => p.id === id) ?? AMB_PRESETS[0];
}

export function evaluateAmbPanel(
  input: ActiveMagneticBearingInput,
): ActiveMagneticBearingResult {
  return analyzeActiveMagneticBearing(input);
}

// ---------------------------------------------------------------------------
// Multilayer Piezoelectric Ceramic Stack Actuator
// ---------------------------------------------------------------------------

export type PiezoPresetId =
  | 'nanopositioner-pzt'
  | 'diesel-injector-stack'
  | 'fast-mirror-tip-tilt';

export interface PiezoPreset {
  readonly id: PiezoPresetId;
  readonly label: string;
  readonly input: PiezoStackInput;
}

export const PIEZO_PRESETS: readonly PiezoPreset[] = [
  {
    id: 'nanopositioner-pzt',
    label: 'Wafer Stage Flexure Nanopositioner (10×10)',
    input: {
      layerCount: 300,
      layerThicknessUm: 100,
      crossSectionAreaMm2: 100,
      driveVoltageV: 150,
      d33PcPerN: 550,
      youngsModulusGPa: 48,
      externalSpringStiffnessNPerUm: 40,
      payloadMassG: 120,
      driveFrequencyHz: 100,
    },
  },
  {
    id: 'diesel-injector-stack',
    label: 'High-Force Fuel Injector PZT Stack (7×7)',
    input: {
      layerCount: 360,
      layerThicknessUm: 85,
      crossSectionAreaMm2: 49,
      driveVoltageV: 160,
      d33PcPerN: 520,
      youngsModulusGPa: 52,
      externalSpringStiffnessNPerUm: 60,
      payloadMassG: 15,
      driveFrequencyHz: 250,
    },
  },
  {
    id: 'fast-mirror-tip-tilt',
    label: 'Optical Fast-Steering Mirror Stack (5×5)',
    input: {
      layerCount: 180,
      layerThicknessUm: 100,
      crossSectionAreaMm2: 25,
      driveVoltageV: 120,
      d33PcPerN: 580,
      youngsModulusGPa: 48,
      externalSpringStiffnessNPerUm: 15,
      payloadMassG: 35,
      driveFrequencyHz: 400,
    },
  },
];

export function getPiezoPreset(id: PiezoPresetId): PiezoPreset {
  return PIEZO_PRESETS.find(p => p.id === id) ?? PIEZO_PRESETS[0];
}

export function evaluatePiezoPanel(input: PiezoStackInput): PiezoStackResult {
  return analyzePiezoelectricStackActuator(input);
}

// ---------------------------------------------------------------------------
// API 682 Mechanical Face Seal (Balance Ratio, PV Wear & Flush)
// ---------------------------------------------------------------------------

export type FaceSealPresetId =
  | 'api682-balanced-pump'
  | 'boiler-feed-high-p'
  | 'unbalanced-utility';

export interface FaceSealPreset {
  readonly id: FaceSealPresetId;
  readonly label: string;
  readonly input: MechanicalFaceSealInput;
}

export const FACE_SEAL_PRESETS: readonly FaceSealPreset[] = [
  {
    id: 'api682-balanced-pump',
    label: 'API 682 Balanced Process Pump (B=0.72)',
    input: {
      faceOuterDiameterMm: 74,
      faceInnerDiameterMm: 62,
      balanceDiameterMm: 65.5,
      sealedPressureMpa: 2.5,
      springPressureMpa: 0.18,
      speedRpm: 2950,
      frictionCoeff: 0.06,
      allowablePvMpaMs: 17.5,
      filmThicknessUm: 0.5,
    },
  },
  {
    id: 'boiler-feed-high-p',
    label: 'High-Pressure Boiler Feed Seal (4.5 MPa)',
    input: {
      faceOuterDiameterMm: 88,
      faceInnerDiameterMm: 74,
      balanceDiameterMm: 78.2,
      sealedPressureMpa: 4.5,
      springPressureMpa: 0.22,
      speedRpm: 3550,
      frictionCoeff: 0.05,
      allowablePvMpaMs: 30,
      filmThicknessUm: 0.45,
    },
  },
  {
    id: 'unbalanced-utility',
    label: 'Unbalanced Utility Water Seal (B=1.00)',
    input: {
      faceOuterDiameterMm: 54,
      faceInnerDiameterMm: 44,
      balanceDiameterMm: 44,
      sealedPressureMpa: 0.8,
      springPressureMpa: 0.16,
      speedRpm: 1750,
      frictionCoeff: 0.07,
      allowablePvMpaMs: 12,
      filmThicknessUm: 0.6,
    },
  },
];

export function getFaceSealPreset(id: FaceSealPresetId): FaceSealPreset {
  return FACE_SEAL_PRESETS.find(p => p.id === id) ?? FACE_SEAL_PRESETS[0];
}

export function evaluateFaceSealPanel(
  input: MechanicalFaceSealInput,
): MechanicalFaceSealResult {
  return analyzeMechanicalFaceSeal(input);
}
