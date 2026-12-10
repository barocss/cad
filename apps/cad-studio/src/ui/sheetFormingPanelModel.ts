import {
  SHEET_FORMING_MATERIALS,
  analyzeDeepDrawingCup,
  analyzeSheetBendSpringback,
  type DeepDrawingCupResult,
  type SheetBendSpringbackResult,
  type SheetFormingMaterialId,
} from '@barocss/cad-cae/manufacturing';

export interface SheetFormingMaterialOption {
  readonly id: SheetFormingMaterialId;
  readonly label: string;
}

export const SHEET_FORMING_MATERIAL_OPTIONS: readonly SheetFormingMaterialOption[] = [
  { id: 'dc04-mild-steel', label: 'DC04 Mild Steel (185 MPa Yld)' },
  { id: 'ss304-stainless', label: 'AISI 304 Stainless (260 MPa Yld)' },
  { id: 'al5052-o', label: 'Al 5052-O Forming (90 MPa Yld)' },
  { id: 'al6061-t6', label: 'Al 6061-T6 Structural (276 MPa Yld)' },
  { id: 'c260-brass', label: 'C260 Brass (110 MPa Yld)' },
  { id: 'ti6al4v-annealed', label: 'Ti-6Al-4V Grade 5 (880 MPa Yld)' },
] as const;

export interface SheetSpringbackInput {
  readonly material: SheetFormingMaterialId;
  readonly thicknessMM: number;
  readonly insideRadiusMM: number;
  readonly targetBendAngleDeg: number;
  readonly bendLengthMM: number;
  readonly vDieFactor: number;
}

export interface SheetDeepDrawInput {
  readonly material: SheetFormingMaterialId;
  readonly cupDiameterMM: number;
  readonly cupHeightMM: number;
  readonly thicknessMM: number;
  readonly bottomCornerRadiusMM: number;
  readonly flangeDiameterMM: number;
}

export function runSheetSpringbackCalculation(
  input: SheetSpringbackInput,
): SheetBendSpringbackResult {
  const t = Math.max(0.2, input.thicknessMM);
  const vDieOpeningMM = Math.max(4 * t, Math.max(4, input.vDieFactor) * t);
  return analyzeSheetBendSpringback({
    material: input.material,
    thicknessMM: t,
    insideRadiusMM: Math.max(0.1, input.insideRadiusMM),
    targetBendAngleDeg: Math.min(180, Math.max(5, input.targetBendAngleDeg)),
    bendLengthMM: Math.max(5, input.bendLengthMM),
    vDieOpeningMM,
  });
}

export function runSheetDeepDrawCalculation(input: SheetDeepDrawInput): DeepDrawingCupResult {
  const d = Math.max(8, input.cupDiameterMM);
  const h = Math.max(4, input.cupHeightMM);
  const t = Math.max(0.2, input.thicknessMM);
  const maxRc = Math.min(0.45 * d, h * 0.9);
  const rc = Math.min(maxRc, Math.max(0.5, input.bottomCornerRadiusMM));
  const df = Math.max(d, input.flangeDiameterMM);
  return analyzeDeepDrawingCup({
    material: input.material,
    cupDiameterMM: d,
    cupHeightMM: h,
    thicknessMM: t,
    bottomCornerRadiusMM: rc,
    flangeDiameterMM: df,
  });
}

export function getSheetFormingMaterialMeta(id: SheetFormingMaterialId) {
  return SHEET_FORMING_MATERIALS[id];
}
