import {
  allocateFastenerPositionTolerance,
  computeFeatureVirtualCondition,
  type FastenerToleranceAllocationResult,
  type GdtFeatureKind,
  type GdtMaterialModifier,
  type GdtVirtualConditionResult,
} from '@barocss/cad-cae/mechanical';

export interface GdtOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export const GDT_FEATURE_KIND_OPTIONS: readonly GdtOption<GdtFeatureKind>[] = [
  { value: 'internal', label: 'Internal Hole / Slot' },
  { value: 'external', label: 'External Pin / Shaft' },
] as const;

export const GDT_MODIFIER_OPTIONS: readonly GdtOption<GdtMaterialModifier>[] = [
  { value: 'MMC', label: 'MMC Ⓜ (Max Material)' },
  { value: 'LMC', label: 'LMC Ⓛ (Least Material)' },
  { value: 'RFS', label: 'RFS (Regardless of Size)' },
] as const;

export const GDT_FASTENER_TYPE_OPTIONS: readonly GdtOption<'floating' | 'fixed'>[] = [
  { value: 'floating', label: 'Floating Fastener (Thru Bolts)' },
  { value: 'fixed', label: 'Fixed Fastener (Tapped / Stud)' },
] as const;

export interface GdtVirtualConditionInput {
  readonly featureKind: GdtFeatureKind;
  readonly nominalSizeMM: number;
  readonly upperDevMM: number;
  readonly lowerDevMM: number;
  readonly geometricToleranceMM: number;
  readonly modifier: GdtMaterialModifier;
}

export interface GdtFastenerAllocInput {
  readonly fastenerType: 'floating' | 'fixed';
  readonly clearanceHoleMmcMM: number;
  readonly fastenerMmcMM: number;
  readonly clearanceSharePct: number;
}

export function runGdtVirtualConditionCalc(
  input: GdtVirtualConditionInput,
): GdtVirtualConditionResult {
  const nominal = Math.max(0.5, input.nominalSizeMM);
  const lo = Math.min(input.lowerDevMM, input.upperDevMM);
  const hi = Math.max(input.lowerDevMM, input.upperDevMM);
  return computeFeatureVirtualCondition({
    featureKind: input.featureKind,
    nominalSizeMM: nominal,
    upperDevMM: hi,
    lowerDevMM: lo,
    geometricToleranceMM: Math.max(0, input.geometricToleranceMM),
    modifier: input.modifier,
  });
}

export function runGdtFastenerAllocationCalc(
  input: GdtFastenerAllocInput,
): FastenerToleranceAllocationResult {
  return allocateFastenerPositionTolerance({
    fastenerType: input.fastenerType,
    clearanceHoleMmcMM: Math.max(0.5, input.clearanceHoleMmcMM),
    fastenerMmcMM: Math.max(0.5, input.fastenerMmcMM),
    clearanceShareFraction: Math.min(0.95, Math.max(0.05, input.clearanceSharePct / 100)),
  });
}
