import {
  analyzeBusbarAmpacity,
  analyzePcbTraceAmpacity,
  type BusbarAmpacityResult,
  type BusbarConductorId,
  type PcbTraceAmpacityResult,
} from '@barocss/cad-cae/multiphysics';

export interface EcadChoiceOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export const PCB_LAYER_OPTIONS: readonly EcadChoiceOption<'external' | 'internal'>[] = [
  { value: 'external', label: 'External Layer (Top/Bottom)' },
  { value: 'internal', label: 'Internal Plane Layer' },
] as const;

export const PCB_COPPER_OZ_PRESETS: readonly number[] = [0.5, 1, 2, 3, 4] as const;

export const BUSBAR_CONDUCTOR_OPTIONS: readonly EcadChoiceOption<BusbarConductorId>[] = [
  { value: 'copper-c110', label: 'Copper C110 (100% IACS)' },
  { value: 'aluminum-6101', label: 'Aluminum 6101 (61% IACS)' },
] as const;

export const BUSBAR_FREQ_OPTIONS: readonly { readonly value: number; readonly label: string }[] = [
  { value: 0, label: 'DC (0 Hz)' },
  { value: 50, label: 'AC 50 Hz' },
  { value: 60, label: 'AC 60 Hz' },
  { value: 400, label: 'Aero AC 400 Hz' },
] as const;

export interface PcbTraceCalcInput {
  readonly layer: 'external' | 'internal';
  readonly copperWeightOz: number;
  readonly traceWidthMM: number;
  readonly currentA: number;
  readonly traceLengthMM: number;
  readonly maxTempRiseC: number;
}

export interface BusbarCalcInput {
  readonly conductor: BusbarConductorId;
  readonly widthMM: number;
  readonly thicknessMM: number;
  readonly lengthM: number;
  readonly currentA: number;
  readonly frequencyHz: number;
  readonly ambientTempC: number;
  readonly parallelSpacingMM: number;
  readonly peakFaultCurrentKA: number;
}

export function runPcbTraceAmpacityCalc(input: PcbTraceCalcInput): PcbTraceAmpacityResult {
  return analyzePcbTraceAmpacity({
    layer: input.layer,
    copperWeightOz: Math.max(0.25, input.copperWeightOz),
    traceWidthMM: Math.max(0.08, input.traceWidthMM),
    currentA: Math.max(0.05, input.currentA),
    traceLengthMM: Math.max(1, input.traceLengthMM),
    maxTempRiseC: Math.max(1, input.maxTempRiseC),
  });
}

export function runBusbarAmpacityCalc(input: BusbarCalcInput): BusbarAmpacityResult {
  return analyzeBusbarAmpacity({
    conductor: input.conductor,
    widthMM: Math.max(5, input.widthMM),
    thicknessMM: Math.max(1, input.thicknessMM),
    lengthM: Math.max(0.05, input.lengthM),
    currentA: Math.max(1, input.currentA),
    frequencyHz: Math.max(0, input.frequencyHz),
    ambientTempC: input.ambientTempC,
    parallelSpacingMM: Math.max(5, input.parallelSpacingMM),
    peakFaultCurrentKA: Math.max(0.1, input.peakFaultCurrentKA),
  });
}

export function formatSkinDepth(deltaMM: number): string {
  if (!Number.isFinite(deltaMM)) return '∞ (DC)';
  return `${deltaMM.toFixed(2)} mm`;
}
