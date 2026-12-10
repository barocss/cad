import {
  analyzeCentrifugalPumpSystem,
  analyzeDuctBranchPressureLoss,
  type CentrifugalPumpSystemResult,
  type DuctBranchPressureResult,
  type DuctSectionSpec,
  type PumpImpellerClass,
} from '@barocss/cad-cae/multiphysics';

export interface PumpSystemPreset {
  readonly id: string;
  readonly label: string;
  readonly flowRateLpm: number;
  readonly speedRpm: number;
  readonly suctionElevationM: number;
  readonly dischargeElevationM: number;
  readonly suctionPipeDiameterMM: number;
  readonly dischargePipeDiameterMM: number;
  readonly dischargePipeLengthM: number;
  readonly npshRequiredM: number;
}

export interface DuctPreset {
  readonly id: string;
  readonly label: string;
  readonly shape: 'rectangular' | 'round';
  readonly widthMM: number;
  readonly heightMM: number;
  readonly diameterMM: number;
  readonly airflowCfm: number;
  readonly lengthM: number;
  readonly sumLocalLossK: number;
}

export const PUMP_SYSTEM_PRESETS: readonly PumpSystemPreset[] = [
  {
    id: 'chilled-water-flooded',
    label: 'Chilled-Water Booster (Flooded Suction)',
    flowRateLpm: 600,
    speedRpm: 1750,
    suctionElevationM: 2.0,
    dischargeElevationM: 18.0,
    suctionPipeDiameterMM: 100,
    dischargePipeDiameterMM: 80,
    dischargePipeLengthM: 45,
    npshRequiredM: 3.2,
  },
  {
    id: 'sump-suction-lift',
    label: 'Sump Transfer Pump (3.5 m Suction Lift)',
    flowRateLpm: 420,
    speedRpm: 2900,
    suctionElevationM: -3.5,
    dischargeElevationM: 14.0,
    suctionPipeDiameterMM: 80,
    dischargePipeDiameterMM: 65,
    dischargePipeLengthM: 30,
    npshRequiredM: 4.5,
  },
  {
    id: 'process-high-head',
    label: 'High-Head Boiler Feed (2-Stage Equivalent)',
    flowRateLpm: 300,
    speedRpm: 3500,
    suctionElevationM: 3.0,
    dischargeElevationM: 42.0,
    suctionPipeDiameterMM: 75,
    dischargePipeDiameterMM: 60,
    dischargePipeLengthM: 60,
    npshRequiredM: 4.0,
  },
];

export const DUCT_BRANCH_PRESETS: readonly DuctPreset[] = [
  {
    id: 'main-supply-rect',
    label: 'Main Supply Trunk (600×350 mm Rect)',
    shape: 'rectangular',
    widthMM: 600,
    heightMM: 350,
    diameterMM: 500,
    airflowCfm: 3200,
    lengthM: 24,
    sumLocalLossK: 2.4,
  },
  {
    id: 'cleanroom-round',
    label: 'Cleanroom Spiral Round (Ø315 mm)',
    shape: 'round',
    widthMM: 350,
    heightMM: 300,
    diameterMM: 315,
    airflowCfm: 1450,
    lengthM: 18,
    sumLocalLossK: 1.8,
  },
  {
    id: 'high-vel-exhaust',
    label: 'High-Velocity Exhaust (300×200 mm)',
    shape: 'rectangular',
    widthMM: 300,
    heightMM: 200,
    diameterMM: 250,
    airflowCfm: 1600,
    lengthM: 15,
    sumLocalLossK: 3.1,
  },
];

export const DUCT_SHAPE_OPTIONS: readonly { readonly value: 'rectangular' | 'round'; readonly label: string }[] = [
  { value: 'rectangular', label: 'Rectangular Duct (Huebscher De)' },
  { value: 'round', label: 'Round Spiral Duct' },
];

export const IMPELLER_CLASS_LABELS: Readonly<Record<PumpImpellerClass, string>> = {
  'radial-vane': 'Radial Vane',
  'francis-vane': 'Francis Vane',
  'mixed-flow': 'Mixed Flow',
  'axial-flow': 'Axial Flow',
};

export interface PumpCalcInput {
  readonly flowRateLpm: number;
  readonly speedRpm: number;
  readonly suctionElevationM: number;
  readonly dischargeElevationM: number;
  readonly suctionPipeDiameterMM: number;
  readonly dischargePipeDiameterMM: number;
  readonly dischargePipeLengthM: number;
  readonly npshRequiredM: number;
}

export function runCentrifugalPumpCalc(input: PumpCalcInput): CentrifugalPumpSystemResult {
  const flowRateM3s = Math.max(1, input.flowRateLpm) / 60000;
  return analyzeCentrifugalPumpSystem({
    flowRateM3s,
    speedRpm: Math.max(300, input.speedRpm),
    suctionElevationM: input.suctionElevationM,
    dischargeElevationM: input.dischargeElevationM,
    suctionPipe: {
      lengthM: 6,
      diameterM: Math.max(15, input.suctionPipeDiameterMM) / 1000,
      minorLossK: 2.2,
    },
    dischargePipe: {
      lengthM: Math.max(1, input.dischargePipeLengthM),
      diameterM: Math.max(15, input.dischargePipeDiameterMM) / 1000,
      minorLossK: 4.5,
    },
    npshRequiredM: Math.max(0.2, input.npshRequiredM),
  });
}

export interface DuctCalcInput {
  readonly shape: 'rectangular' | 'round';
  readonly widthMM: number;
  readonly heightMM: number;
  readonly diameterMM: number;
  readonly airflowCfm: number;
  readonly lengthM: number;
  readonly sumLocalLossK: number;
}

export function runHvacDuctCalc(input: DuctCalcInput): DuctBranchPressureResult {
  const section: DuctSectionSpec =
    input.shape === 'round'
      ? { kind: 'round', diameterMM: Math.max(50, input.diameterMM) }
      : {
          kind: 'rectangular',
          widthMM: Math.max(50, input.widthMM),
          heightMM: Math.max(50, input.heightMM),
        };
  return analyzeDuctBranchPressureLoss({
    section,
    airflowCfm: Math.max(20, input.airflowCfm),
    lengthM: Math.max(0.5, input.lengthM),
    sumLocalLossK: Math.max(0, input.sumLocalLossK),
  });
}
