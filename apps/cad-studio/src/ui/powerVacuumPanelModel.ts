import {
  analyzeBusbarShortCircuitIec60865,
  analyzeMosfetSwitchingThermal,
  analyzeVacuumChamberPumpdown,
  analyzeVacuumTubeConductance,
  type BusbarMaterial,
  type BusbarShortCircuitIecInput,
  type BusbarShortCircuitIecResult,
  type MosfetSwitchingThermalInput,
  type MosfetSwitchingThermalResult,
  type VacuumChamberPumpdownInput,
  type VacuumChamberPumpdownResult,
  type VacuumTubeConductanceInput,
  type VacuumTubeConductanceResult,
} from '@barocss/cad-cae/multiphysics';

export type MosfetPresetId = 'ev-800v-sic' | 'servo-400v-sic' | 'bldc-48v-si';
export type BusbarScPresetId = 'mv-switchgear-cu' | 'substation-al-tube' | 'ev-fastcharge-cu';
export type VacuumPresetId = 'uhv-sputter-chamber' | 'hv-coating-belljar' | 'roughing-loadlock';

export interface MosfetPreset {
  readonly id: MosfetPresetId;
  readonly label: string;
  readonly input: MosfetSwitchingThermalInput;
}

export interface BusbarScPreset {
  readonly id: BusbarScPresetId;
  readonly label: string;
  readonly input: BusbarShortCircuitIecInput;
}

export interface VacuumPreset {
  readonly id: VacuumPresetId;
  readonly label: string;
  readonly tube: VacuumTubeConductanceInput;
  readonly chamber: VacuumChamberPumpdownInput;
}

export interface VacuumEvalSummary {
  readonly tube: VacuumTubeConductanceResult;
  readonly chamber: VacuumChamberPumpdownResult;
}

export const MOSFET_PRESETS: readonly MosfetPreset[] = [
  {
    id: 'ev-800v-sic',
    label: '800V EV Traction Inverter (1200V SiC, 20 kHz)',
    input: {
      dcBusVoltageV: 800,
      rmsSwitchCurrentA: 65,
      switchingCurrentA: 80,
      switchingFrequencyKhz: 20,
      rdsOn25CMOhm: 16,
      rdsOnTempCoeffPerC: 0.0045,
      eOnRefMj: 1.4,
      eOffRefMj: 0.85,
      refTestVoltageV: 800,
      refTestCurrentA: 100,
      reverseRecoveryChargeNc: 180,
      totalGateChargeNc: 145,
      gateDriveVoltageSwingV: 22,
      rThetaJcCPerW: 0.24,
      rThetaCsCPerW: 0.12,
      rThetaSaCPerW: 0.35,
      ambientTempC: 55,
      maxJunctionTempC: 175,
    },
  },
  {
    id: 'servo-400v-sic',
    label: '400V CNC Servo Drive (650V SiC, 32 kHz)',
    input: {
      dcBusVoltageV: 400,
      rmsSwitchCurrentA: 28,
      switchingCurrentA: 35,
      switchingFrequencyKhz: 32,
      rdsOn25CMOhm: 32,
      rdsOnTempCoeffPerC: 0.0048,
      eOnRefMj: 0.42,
      eOffRefMj: 0.22,
      refTestVoltageV: 400,
      refTestCurrentA: 40,
      reverseRecoveryChargeNc: 90,
      totalGateChargeNc: 72,
      gateDriveVoltageSwingV: 20,
      rThetaJcCPerW: 0.45,
      rThetaCsCPerW: 0.2,
      rThetaSaCPerW: 0.9,
      ambientTempC: 45,
      maxJunctionTempC: 175,
    },
  },
  {
    id: 'bldc-48v-si',
    label: '48V Cobot BLDC Stage (100V Si, 40 kHz)',
    input: {
      dcBusVoltageV: 48,
      rmsSwitchCurrentA: 45,
      switchingCurrentA: 50,
      switchingFrequencyKhz: 40,
      rdsOn25CMOhm: 3.5,
      rdsOnTempCoeffPerC: 0.0075,
      eOnRefMj: 0.08,
      eOffRefMj: 0.06,
      refTestVoltageV: 50,
      refTestCurrentA: 50,
      reverseRecoveryChargeNc: 120,
      totalGateChargeNc: 95,
      gateDriveVoltageSwingV: 12,
      rThetaJcCPerW: 0.6,
      rThetaCsCPerW: 0.25,
      rThetaSaCPerW: 2.2,
      ambientTempC: 40,
      maxJunctionTempC: 150,
    },
  },
] as const;

export const BUSBAR_MATERIAL_OPTIONS: readonly { readonly value: BusbarMaterial; readonly label: string }[] = [
  { value: 'copper', label: 'Electrolytic Copper (Cu-ETP)' },
  { value: 'aluminum', label: 'Electrical Aluminum (6101-T6)' },
] as const;

export const BUSBAR_SC_PRESETS: readonly BusbarScPreset[] = [
  {
    id: 'mv-switchgear-cu',
    label: '12 kV Switchgear Cu Bus (25 kA, 10×80 mm)',
    input: {
      initialSymmetricalFaultKa: 25,
      peakFactorKappa: 1.8,
      faultDurationS: 1.0,
      systemFrequencyHz: 50,
      phaseSpacingM: 0.28,
      supportSpanM: 1.1,
      material: 'copper',
      sectionType: 'rectangular',
      rectThicknessMm: 10,
      rectHeightMm: 80,
      supportType: 'multi_span_continuous',
      insulatorRatedStrengthKn: 12,
      initialOperatingTempC: 65,
    },
  },
  {
    id: 'substation-al-tube',
    label: '132 kV Substation Al Tube (31.5 kA, Ø120×10)',
    input: {
      initialSymmetricalFaultKa: 31.5,
      peakFactorKappa: 1.85,
      faultDurationS: 1.0,
      systemFrequencyHz: 60,
      phaseSpacingM: 1.2,
      supportSpanM: 4.5,
      material: 'aluminum',
      sectionType: 'tubular',
      tubeOuterDiameterMm: 120,
      tubeWallThicknessMm: 10,
      supportType: 'multi_span_continuous',
      insulatorRatedStrengthKn: 16,
      initialOperatingTempC: 60,
    },
  },
  {
    id: 'ev-fastcharge-cu',
    label: 'LV Megawatt Cabinet Cu Bus (18 kA, 8×60 mm)',
    input: {
      initialSymmetricalFaultKa: 18,
      peakFactorKappa: 1.7,
      faultDurationS: 0.5,
      systemFrequencyHz: 60,
      phaseSpacingM: 0.22,
      supportSpanM: 0.9,
      material: 'copper',
      sectionType: 'rectangular',
      rectThicknessMm: 8,
      rectHeightMm: 60,
      supportType: 'single_span_fixed',
      insulatorRatedStrengthKn: 10,
      initialOperatingTempC: 70,
    },
  },
] as const;

export const VACUUM_PRESETS: readonly VacuumPreset[] = [
  {
    id: 'uhv-sputter-chamber',
    label: 'UHV Sputter Chamber (CF100, Baked SS, 400 L/s)',
    tube: { diameterM: 0.1, lengthM: 0.35, averagePressurePa: 1e-4, tempC: 20 },
    chamber: {
      chamberVolumeL: 120,
      chamberSurfaceAreaM2: 1.8,
      specificOutgassingPaM3sM2: 2e-8,
      pumpSpeedLs: 400,
      initialPressurePa: 1.0,
      targetPressurePa: 1e-5,
    },
  },
  {
    id: 'hv-coating-belljar',
    label: 'Optical Coater HV Belljar (KF50, 250 L/s)',
    tube: { diameterM: 0.05, lengthM: 0.25, averagePressurePa: 1e-2, tempC: 22 },
    chamber: {
      chamberVolumeL: 85,
      chamberSurfaceAreaM2: 1.4,
      specificOutgassingPaM3sM2: 1e-6,
      pumpSpeedLs: 250,
      initialPressurePa: 10,
      targetPressurePa: 5e-4,
    },
  },
  {
    id: 'roughing-loadlock',
    label: 'Load-Lock Roughing Line (KF40, Dry Pump 20 L/s)',
    tube: { diameterM: 0.04, lengthM: 1.2, averagePressurePa: 500, tempC: 20 },
    chamber: {
      chamberVolumeL: 40,
      chamberSurfaceAreaM2: 0.85,
      specificOutgassingPaM3sM2: 1e-5,
      pumpSpeedLs: 20,
      initialPressurePa: 101_325,
      targetPressurePa: 10,
    },
  },
] as const;

export function getMosfetPreset(id: MosfetPresetId): MosfetPreset {
  return MOSFET_PRESETS.find(p => p.id === id) ?? MOSFET_PRESETS[0];
}

export function getBusbarScPreset(id: BusbarScPresetId): BusbarScPreset {
  return BUSBAR_SC_PRESETS.find(p => p.id === id) ?? BUSBAR_SC_PRESETS[0];
}

export function getVacuumPreset(id: VacuumPresetId): VacuumPreset {
  return VACUUM_PRESETS.find(p => p.id === id) ?? VACUUM_PRESETS[0];
}

export function evaluateMosfetPanel(input: MosfetSwitchingThermalInput): MosfetSwitchingThermalResult {
  return analyzeMosfetSwitchingThermal(input);
}

export function evaluateBusbarScPanel(
  input: BusbarShortCircuitIecInput,
): BusbarShortCircuitIecResult {
  return analyzeBusbarShortCircuitIec60865(input);
}

export function evaluateVacuumPanel(
  tubeInput: VacuumTubeConductanceInput,
  chamberInput: Omit<VacuumChamberPumpdownInput, 'manifoldConductanceLs'>,
): VacuumEvalSummary {
  const tube = analyzeVacuumTubeConductance(tubeInput);
  const chamber = analyzeVacuumChamberPumpdown({
    ...chamberInput,
    manifoldConductanceLs: tube.totalConductanceLs,
  });
  return { tube, chamber };
}
