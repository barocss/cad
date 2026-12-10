import {
  POLYMER_SNAP_MATERIALS,
  analyzeCantileverSnapFit,
  type CantileverSnapFitResult,
  type PolymerSnapMaterialId,
} from '@barocss/cad-cae/mechanical';

export interface PolymerSnapOption {
  readonly id: PolymerSnapMaterialId;
  readonly label: string;
}

export const POLYMER_SNAP_MATERIAL_OPTIONS: readonly PolymerSnapOption[] = [
  { id: 'abs', label: 'ABS Injection Grade (2.5% ε_all)' },
  { id: 'pc', label: 'Polycarbonate PC (3.5% ε_all)' },
  { id: 'pom-acetal', label: 'Acetal POM (4.0% ε_all)' },
  { id: 'pa66-dry', label: 'Nylon PA66 Dry (3.5% ε_all)' },
  { id: 'pa66-conditioned', label: 'Nylon PA66 50% RH (5.0% ε_all)' },
  { id: 'pp', label: 'Polypropylene PP (4.5% ε_all)' },
  { id: 'pbt', label: 'PBT Unfilled (3.0% ε_all)' },
  { id: 'peek', label: 'PEEK Unfilled (3.0% ε_all)' },
  { id: 'pa66-gf30', label: 'PA66 + 30% GF (1.2% ε_all)' },
] as const;

export interface SnapFitCalcInput {
  readonly material: PolymerSnapMaterialId;
  readonly lengthMM: number;
  readonly baseThicknessMM: number;
  readonly tipThicknessMM: number;
  readonly baseWidthMM: number;
  readonly undercutMM: number;
  readonly leadInAngleDeg: number;
  readonly returnAngleDeg: number;
  readonly rootFilletRadiusMM: number;
}

export function runSnapFitCalculation(input: SnapFitCalcInput): CantileverSnapFitResult {
  const h0 = Math.max(0.4, input.baseThicknessMM);
  const h1 = Math.max(0.25, Math.min(h0, input.tipThicknessMM));
  return analyzeCantileverSnapFit({
    material: input.material,
    lengthMM: Math.max(3, input.lengthMM),
    baseThicknessMM: h0,
    tipThicknessMM: h1,
    baseWidthMM: Math.max(1, input.baseWidthMM),
    undercutMM: Math.max(0.1, input.undercutMM),
    leadInAngleDeg: Math.max(10, Math.min(60, input.leadInAngleDeg)),
    returnAngleDeg: Math.max(20, Math.min(90, input.returnAngleDeg)),
    rootFilletRadiusMM: Math.max(0.1, input.rootFilletRadiusMM),
    includeWallFlexibilityQ: true,
  });
}

export function getPolymerSnapMeta(id: PolymerSnapMaterialId) {
  return POLYMER_SNAP_MATERIALS[id];
}

export function formatRetentionForce(result: CantileverSnapFitResult): string {
  if (result.isPermanentLock || !Number.isFinite(result.retentionPullOutForceN)) {
    return 'Permanent Lock';
  }
  return `${result.retentionPullOutForceN.toFixed(1)} N`;
}
