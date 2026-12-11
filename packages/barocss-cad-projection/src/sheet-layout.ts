import type { BrepProjection, ProjectedCurve } from '@barocss/cad';
import type { ProjectedFill } from './fill-visibility.js';
import type { ProjectionDocument, ProjectionView } from './project.js';

export type SheetSizeName =
  | 'A4'
  | 'A3'
  | 'A2'
  | 'A1'
  | 'A0'
  | 'ANSI-A'
  | 'ANSI-B'
  | 'ANSI-C'
  | 'ANSI-D';

export interface CustomSheetSize {
  readonly widthMm: number;
  readonly heightMm: number;
}

export type SheetSize = SheetSizeName | CustomSheetSize;
export type SheetOrientation = 'landscape' | 'portrait';
export type DrawingProjectionAngle = 'third-angle' | 'first-angle';
export type DrawingDisplayUnit = 'mm' | 'in';

export const MM_PER_INCH = 25.4;
export const GRAMS_PER_POUND = 453.59237;
/** Default ISO 3098 dimension text height on engineering drawings (mm). */
export const DEFAULT_DIMENSION_TEXT_HEIGHT_MM = 3.5;
/** Minimum supported dimension text height (mm). */
export const MIN_DIMENSION_TEXT_HEIGHT_MM = 1;
/** Maximum supported dimension text height (mm). */
export const MAX_DIMENSION_TEXT_HEIGHT_MM = 50;

/**
 * Resolves effective drawing dimension text height in mm, honoring an optional per-dimension
 * override first, then the sheet default, falling back to `3.5 mm`, and clamping to `[1, 50]`.
 */
export function resolveDimensionTextHeightMm(overrideMm?: number, sheetDefaultMm?: number): number {
  const candidate =
    typeof overrideMm === 'number' && Number.isFinite(overrideMm)
      ? overrideMm
      : typeof sheetDefaultMm === 'number' && Number.isFinite(sheetDefaultMm)
        ? sheetDefaultMm
        : DEFAULT_DIMENSION_TEXT_HEIGHT_MM;
  return Math.min(MAX_DIMENSION_TEXT_HEIGHT_MM, Math.max(MIN_DIMENSION_TEXT_HEIGHT_MM, candidate));
}

export interface DrawingTitleBlockCustomField {
  readonly label: string;
  readonly value: string;
}

/** Convert canonical kernel length (mm) to presentation-layer display unit (`mm` or `in`). */
export function convertLengthFromMm(mm: number, unit: DrawingDisplayUnit): number {
  return unit === 'in' ? mm / MM_PER_INCH : mm;
}

/** Format canonical kernel length (mm) into clean presentation-layer dimension text (`mm` or `in`). */
export function formatDisplayLength(mm: number, unit: DrawingDisplayUnit, decimals?: number): string {
  const value = convertLengthFromMm(mm, unit);
  const precision = decimals ?? (unit === 'in' ? 3 : 2);
  const clean = Math.abs(value) < 1e-9 ? 0 : value;
  const formatted = clean.toFixed(precision).replace(/\.?0+$/, '');
  return formatted === '-0' ? '0' : formatted;
}

/** Format canonical mass (grams) for title blocks & reports (`g` in metric, `lb` in imperial). */
export function formatDisplayMass(massGrams: number, unit: DrawingDisplayUnit): string {
  if (unit === 'in') {
    return `${(massGrams / GRAMS_PER_POUND).toFixed(3)} lb`;
  }
  return `${massGrams.toFixed(1)} g`;
}

/** Normalize optional custom title-block fields into up to 2 rows (max 4 fields per row). */
export function partitionTitleBlockCustomFields(
  customFields?: readonly DrawingTitleBlockCustomField[],
): readonly (readonly DrawingTitleBlockCustomField[])[] {
  if (!customFields || customFields.length === 0) return [];
  const valid = customFields
    .map(f => ({ label: f.label.trim(), value: f.value.trim() }))
    .filter(f => f.label.length > 0 || f.value.length > 0)
    .slice(0, 8);
  if (valid.length === 0) return [];
  if (valid.length <= 4) return [valid];
  const split = Math.ceil(valid.length / 2);
  return [valid.slice(0, split), valid.slice(split)];
}

export interface SheetDimensionsMm {
  readonly widthMm: number;
  readonly heightMm: number;
}

/** Standard ISO A-series and ANSI drawing sheet dimensions in landscape orientation (mm). */
export const SHEET_SIZES_MM: Readonly<Record<SheetSizeName, SheetDimensionsMm>> = Object.freeze({
  A4: Object.freeze({ widthMm: 297, heightMm: 210 }),
  A3: Object.freeze({ widthMm: 420, heightMm: 297 }),
  A2: Object.freeze({ widthMm: 594, heightMm: 420 }),
  A1: Object.freeze({ widthMm: 841, heightMm: 594 }),
  A0: Object.freeze({ widthMm: 1189, heightMm: 841 }),
  'ANSI-A': Object.freeze({ widthMm: 279.4, heightMm: 215.9 }),
  'ANSI-B': Object.freeze({ widthMm: 431.8, heightMm: 279.4 }),
  'ANSI-C': Object.freeze({ widthMm: 558.8, heightMm: 431.8 }),
  'ANSI-D': Object.freeze({ widthMm: 863.6, heightMm: 558.8 }),
});

/** ISO 5455 preferred engineering drawing scales (descending). */
export const STANDARD_SCALES: readonly number[] = Object.freeze([
  50, 20, 10, 5, 2, 1, 0.5, 0.25, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002, 0.001,
]);

export const DEFAULT_SHEET_VIEW_LABELS: Readonly<Record<string, string>> = Object.freeze({
  front: 'FRONT',
  back: 'BACK',
  top: 'TOP',
  bottom: 'BOTTOM',
  right: 'RIGHT',
  left: 'LEFT',
  iso: 'ISOMETRIC',
  dimetric: 'DIMETRIC',
  trimetric: 'TRIMETRIC',
  camera: 'CAMERA',
  custom: 'CUSTOM',
});

const THIRD_ANGLE_FOUR_IDS: readonly string[] = Object.freeze(['top', 'iso', 'front', 'right']);
const FIRST_ANGLE_FOUR_IDS: readonly string[] = Object.freeze(['front', 'right', 'top', 'iso']);
const FOUR_VIEW_KEY_SET: ReadonlySet<string> = new Set(['front', 'top', 'right', 'iso']);

export interface DrawingTitleBlockFieldToggles {
  readonly partNumber?: boolean;
  readonly material?: boolean;
  readonly mass?: boolean;
  readonly author?: boolean;
  readonly organization?: boolean;
  readonly scale?: boolean;
  readonly projection?: boolean;
  readonly date?: boolean;
  readonly revision?: boolean;
}

export interface DrawingTitleBlock {
  readonly title?: string;
  readonly partNumber?: string;
  readonly revision?: string;
  readonly author?: string;
  readonly date?: string;
  readonly material?: string;
  /** Formatted mass string (e.g. `"82.4 g"`) or numeric grams via `massGrams`. */
  readonly mass?: string;
  readonly massGrams?: number;
  readonly units?: string;
  readonly scaleLabel?: string;
  readonly sheet?: string;
  /** Organization / company name rendered in the title block header. */
  readonly organization?: string;
  /** Alias for `organization`. */
  readonly company?: string;
  readonly notes?: string;
  readonly projectionAngle?: DrawingProjectionAngle;
  /** Toggle individual metadata cells on/off (all default to `true`). */
  readonly fields?: DrawingTitleBlockFieldToggles;
  /** Additional user-defined title-block metadata cells (up to 8 fields arranged in 1-2 rows). */
  readonly customFields?: readonly DrawingTitleBlockCustomField[];
}

export type DrawingDimension =
  | {
      readonly kind: 'linear';
      readonly viewId?: string;
      readonly p1: readonly [number, number];
      readonly p2: readonly [number, number];
      /** Signed perpendicular offset of the dimension line from the measured segment (view model mm). */
      readonly offset?: number;
      readonly axis?: 'aligned' | 'horizontal' | 'vertical';
      readonly label?: string;
      /** Per-dimension text height override in sheet mm (clamped `[1, 50]`; default inherits sheet `dimensionTextHeightMm`). */
      readonly textHeightMm?: number;
    }
  | {
      readonly kind: 'diameter' | 'radius';
      readonly viewId?: string;
      readonly center: readonly [number, number];
      readonly radius: number;
      /** Leader angle in degrees (default: 45). */
      readonly angleDeg?: number;
      readonly label?: string;
      /** Per-dimension text height override in sheet mm (clamped `[1, 50]`). */
      readonly textHeightMm?: number;
    }
  | {
      /** Perpendicular distance from a 2D point to a reference line segment (SolidCraft #30739). */
      readonly kind: 'point-to-line';
      readonly viewId?: string;
      readonly point: readonly [number, number];
      readonly lineStart: readonly [number, number];
      readonly lineEnd: readonly [number, number];
      /** Signed offset along the reference line direction (view model mm, default: 10). */
      readonly offset?: number;
      readonly label?: string;
      /** Per-dimension text height override in sheet mm (clamped `[1, 50]`). */
      readonly textHeightMm?: number;
    }
  | {
      /** Center-to-center (or min/max rim) distance between two circles/holes (SolidCraft #30739). */
      readonly kind: 'circle-to-circle';
      readonly viewId?: string;
      readonly c1: readonly [number, number];
      readonly c2: readonly [number, number];
      /** Optional circle radii (model mm) for drawing center-mark crosshairs and min/max rim offsets. */
      readonly r1?: number;
      readonly r2?: number;
      /** Signed perpendicular offset of the dimension line (view model mm, default: 10). */
      readonly offset?: number;
      readonly axis?: 'aligned' | 'horizontal' | 'vertical';
      /** Measure `'center'` (default center-to-center), `'min'` (nearest rims), or `'max'` (outermost rims). */
      readonly mode?: 'center' | 'min' | 'max';
      readonly label?: string;
      /** Per-dimension text height override in sheet mm (clamped `[1, 50]`). */
      readonly textHeightMm?: number;
    };

export interface ResolvedLinearDimension {
  readonly p1: readonly [number, number];
  readonly p2: readonly [number, number];
  readonly axis: 'aligned' | 'horizontal' | 'vertical';
  readonly offset: number;
  readonly measuredModel: number;
  readonly label?: string;
  readonly textHeightMm?: number;
  /** Optional thin extension from nearest reference line endpoint to off-segment orthogonal foot (`point-to-line`). */
  readonly referenceExtension?: readonly [readonly [number, number], readonly [number, number]];
  /** Optional circle center marks `[center, radius]` (`circle-to-circle`). */
  readonly centerMarks?: readonly { readonly center: readonly [number, number]; readonly radius: number }[];
}

/**
 * Resolves `'linear'`, `'point-to-line'`, or `'circle-to-circle'` `DrawingDimension` into exact
 * normalized measurement endpoints, model-space distance (mm), optional reference extension, and center marks.
 * Returns `null` for `'diameter'`/`'radius'` or degenerate inputs.
 */
export function resolveLinearDrawingDimension(dim: DrawingDimension): ResolvedLinearDimension | null {
  if (dim.kind === 'linear') {
    const axis = dim.axis ?? 'aligned';
    const measuredModel =
      axis === 'horizontal'
        ? Math.abs(dim.p2[0] - dim.p1[0])
        : axis === 'vertical'
          ? Math.abs(dim.p2[1] - dim.p1[1])
          : Math.hypot(dim.p2[0] - dim.p1[0], dim.p2[1] - dim.p1[1]);
    return {
      p1: dim.p1,
      p2: dim.p2,
      axis,
      offset: dim.offset ?? 10,
      measuredModel,
      ...(dim.label !== undefined ? { label: dim.label } : {}),
      ...(dim.textHeightMm !== undefined ? { textHeightMm: dim.textHeightMm } : {}),
    };
  }

  if (dim.kind === 'point-to-line') {
    const ldx = dim.lineEnd[0] - dim.lineStart[0];
    const ldy = dim.lineEnd[1] - dim.lineStart[1];
    const lenSq = ldx * ldx + ldy * ldy;
    if (!(lenSq > 1e-12)) return null;
    const t = ((dim.point[0] - dim.lineStart[0]) * ldx + (dim.point[1] - dim.lineStart[1]) * ldy) / lenSq;
    const foot: readonly [number, number] = [dim.lineStart[0] + t * ldx, dim.lineStart[1] + t * ldy];
    const measuredModel = Math.hypot(dim.point[0] - foot[0], dim.point[1] - foot[1]);
    const referenceExtension: readonly [readonly [number, number], readonly [number, number]] | undefined =
      t < -1e-6 ? [dim.lineStart, foot] : t > 1 + 1e-6 ? [dim.lineEnd, foot] : undefined;
    return {
      p1: foot,
      p2: dim.point,
      axis: 'aligned',
      offset: dim.offset ?? 10,
      measuredModel,
      ...(dim.label !== undefined ? { label: dim.label } : {}),
      ...(dim.textHeightMm !== undefined ? { textHeightMm: dim.textHeightMm } : {}),
      ...(referenceExtension ? { referenceExtension } : {}),
    };
  }

  if (dim.kind === 'circle-to-circle') {
    const axis = dim.axis ?? 'aligned';
    const mode = dim.mode ?? 'center';
    const r1 = Math.max(0, dim.r1 ?? 0);
    const r2 = Math.max(0, dim.r2 ?? 0);
    const dx = dim.c2[0] - dim.c1[0];
    const dy = dim.c2[1] - dim.c1[1];
    const centerDist = Math.hypot(dx, dy);

    let p1: readonly [number, number] = dim.c1;
    let p2: readonly [number, number] = dim.c2;
    if (mode !== 'center') {
      let ux = 0;
      let uy = 0;
      if (axis === 'horizontal') {
        ux = dx >= 0 ? 1 : -1;
      } else if (axis === 'vertical') {
        uy = dy >= 0 ? 1 : -1;
      } else if (centerDist > 1e-9) {
        ux = dx / centerDist;
        uy = dy / centerDist;
      }
      const s = mode === 'min' ? 1 : -1;
      p1 = [dim.c1[0] + s * r1 * ux, dim.c1[1] + s * r1 * uy];
      p2 = [dim.c2[0] - s * r2 * ux, dim.c2[1] - s * r2 * uy];
    }

    const rawDist =
      axis === 'horizontal'
        ? Math.abs(p2[0] - p1[0])
        : axis === 'vertical'
          ? Math.abs(p2[1] - p1[1])
          : Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const measuredModel =
      mode === 'min' && axis === 'aligned'
        ? Math.max(0, centerDist - r1 - r2)
        : mode === 'max' && axis === 'aligned'
          ? centerDist + r1 + r2
          : rawDist;

    return {
      p1,
      p2,
      axis,
      offset: dim.offset ?? 10,
      measuredModel,
      ...(dim.label !== undefined ? { label: dim.label } : {}),
      ...(dim.textHeightMm !== undefined ? { textHeightMm: dim.textHeightMm } : {}),
      centerMarks: [
        { center: dim.c1, radius: r1 },
        { center: dim.c2, radius: r2 },
      ],
    };
  }

  return null;
}

export interface DrawingCenterline {
  readonly viewId?: string;
  readonly a: readonly [number, number];
  readonly b: readonly [number, number];
}

export interface DrawingSectionHatch {
  readonly viewId?: string;
  readonly loops: readonly (readonly (readonly [number, number])[])[];
  /** Hatch line angle in degrees (default: 45). */
  readonly angleDeg?: number;
  /** Hatch line spacing in sheet mm (default: 2.5). */
  readonly spacingMm?: number;
}

export interface DrawingBomRow {
  readonly item: number | string;
  readonly partNumber: string;
  readonly description: string;
  readonly material?: string;
  readonly quantity: number;
  readonly massGrams?: number;
}

export type DrawingGdtKind =
  | 'flatness'
  | 'perpendicularity'
  | 'position'
  | 'concentricity'
  | 'parallelism'
  | 'cylindricity'
  | 'roundness'
  | 'surface-profile';

export type DrawingPmiAnnotation =
  | {
      readonly kind: 'datum';
      readonly label: string;
      readonly targetFace?: string;
      readonly viewId?: string;
      /** Optional 2D model-space anchor coordinate inside `viewId` for drawing an on-view datum triangle. */
      readonly anchor?: readonly [number, number];
      /** Optional leader offset in sheet mm from the anchor to the datum box. */
      readonly leaderOffset?: readonly [number, number];
    }
  | {
      readonly kind: 'gdt';
      readonly gdtKind: DrawingGdtKind;
      readonly toleranceMM: number;
      readonly diameterZone?: boolean;
      readonly materialCondition?: 'RFS' | 'MMC' | 'LMC';
      readonly datumRefs?: readonly string[];
      readonly name?: string;
      readonly targetFace?: string;
      readonly viewId?: string;
      readonly anchor?: readonly [number, number];
      readonly leaderOffset?: readonly [number, number];
    }
  | {
      readonly kind: 'dimension';
      readonly dimKind: 'linear' | 'diameter' | 'radius';
      readonly nominalMM: number;
      readonly plusToleranceMM?: number;
      readonly minusToleranceMM?: number;
      readonly name?: string;
      readonly targetFace?: string;
      readonly viewId?: string;
      readonly anchor?: readonly [number, number];
      readonly leaderOffset?: readonly [number, number];
    };

/** Structural view of `@barocss/cad` `StepSemanticPmiReport` so STEP AP242 PMI converts directly to drawing annotations. */
export interface StepSemanticPmiLike {
  readonly datums?: readonly {
    readonly label: string;
    readonly targetFaceNames: readonly string[];
  }[];
  readonly tolerances?: readonly {
    readonly kind: DrawingGdtKind;
    readonly name: string;
    readonly toleranceMM: number;
    readonly diameterZone?: boolean;
    readonly materialCondition?: 'RFS' | 'MMC' | 'LMC';
    readonly datumRefs?: readonly string[];
    readonly targetFaceNames: readonly string[];
  }[];
  readonly dimensions?: readonly {
    readonly kind: 'linear' | 'diameter' | 'radius';
    readonly name: string;
    readonly nominalMM: number;
    readonly plusToleranceMM?: number;
    readonly minusToleranceMM?: number;
    readonly targetFaceNames: readonly string[];
  }[];
}

/** Converts a STEP AP242 `StepSemanticPmiReport` into `DrawingPmiAnnotation[]` for PDF drawing sheets. */
export function drawingPmiFromStepSemanticReport(report: StepSemanticPmiLike): DrawingPmiAnnotation[] {
  const out: DrawingPmiAnnotation[] = [];
  for (const d of report.datums ?? []) {
    out.push({
      kind: 'datum',
      label: d.label,
      ...(d.targetFaceNames[0] ? { targetFace: d.targetFaceNames[0] } : {}),
    });
  }
  for (const t of report.tolerances ?? []) {
    out.push({
      kind: 'gdt',
      gdtKind: t.kind,
      toleranceMM: t.toleranceMM,
      ...(t.diameterZone ? { diameterZone: true } : {}),
      ...(t.materialCondition && t.materialCondition !== 'RFS' ? { materialCondition: t.materialCondition } : {}),
      ...(t.datumRefs && t.datumRefs.length > 0 ? { datumRefs: [...t.datumRefs] } : {}),
      ...(t.name ? { name: t.name } : {}),
      ...(t.targetFaceNames[0] ? { targetFace: t.targetFaceNames[0] } : {}),
    });
  }
  for (const dim of report.dimensions ?? []) {
    out.push({
      kind: 'dimension',
      dimKind: dim.kind,
      nominalMM: dim.nominalMM,
      ...(dim.plusToleranceMM !== undefined ? { plusToleranceMM: dim.plusToleranceMM } : {}),
      ...(dim.minusToleranceMM !== undefined ? { minusToleranceMM: dim.minusToleranceMM } : {}),
      ...(dim.name ? { name: dim.name } : {}),
      ...(dim.targetFaceNames[0] ? { targetFace: dim.targetFaceNames[0] } : {}),
    });
  }
  return out;
}

/** Optional enriched drawing sheet input bundling a `ProjectionDocument` with engineering annotations. */
export interface DrawingSheetInput {
  readonly projection: ProjectionDocument;
  readonly titleBlock?: DrawingTitleBlock;
  readonly dimensions?: readonly DrawingDimension[];
  readonly centerlines?: readonly DrawingCenterline[];
  readonly sectionHatches?: readonly DrawingSectionHatch[];
  readonly bom?: readonly DrawingBomRow[];
  /** Optional semantic PMI / GD&T annotations (datums, feature control frames, dimensional tolerances). */
  readonly pmi?: readonly DrawingPmiAnnotation[];
  /** Presentation-layer display unit (`'mm'` default, or `'in'` for imperial dimensions/title block). */
  readonly displayUnit?: DrawingDisplayUnit;
  /** Default dimension text height in sheet mm (clamped `[1, 50]`, default `3.5`). */
  readonly dimensionTextHeightMm?: number;
}

export interface SheetLayoutOptions {
  /** Standard ISO/ANSI sheet name or custom `{ widthMm, heightMm }`. Default: `'A3'`. */
  readonly sheet?: SheetSize;
  /** Default: `'landscape'`. */
  readonly orientation?: SheetOrientation;
  /** Outer page margin in mm. Default: `10`. */
  readonly marginMm?: number;
  /** Uniform scale override (e.g. `1`, `0.5`, `2`) or `'auto'` to pick the largest standard scale. Default: `'auto'`. */
  readonly scale?: number | 'auto';
  /** Projection convention for view ordering and ISO 128 symbol. Default: `'third-angle'`. */
  readonly projectionAngle?: DrawingProjectionAngle;
  /** Presentation-layer display unit (`'mm'` default, or `'in'` for imperial formatting). */
  readonly displayUnit?: DrawingDisplayUnit;
  /** Default dimension text height in sheet mm (clamped `[1, 50]`, default `3.5`). */
  readonly dimensionTextHeightMm?: number;
  /** Draw sheet border frame. Default: `true`. */
  readonly border?: boolean;
  /** Draw ISO/ANSI title block in bottom-right corner. Default: `true`. */
  readonly titleBlock?: DrawingTitleBlock | boolean;
  /** Optional custom title-block metadata rows merged into the title block. */
  readonly customFields?: readonly DrawingTitleBlockCustomField[];
  /** Optional BOM rows rendered above the title block. */
  readonly bom?: readonly DrawingBomRow[];
  /** Optional semantic PMI / GD&T annotations rendered as a bottom-left PMI table and/or on-view FCF callouts. */
  readonly pmi?: readonly DrawingPmiAnnotation[];
  /** Draw view title captions under each view cell. Default: `true`. */
  readonly viewLabels?: boolean;
  /** Draw thin cell frame dividers between views. Default: `false`. */
  readonly frameCells?: boolean;
}

export interface SheetRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SheetViewPlacement {
  readonly id: string;
  readonly label: string;
  readonly cell: SheetRect;
  readonly scale: number;
  /** Sheet X (mm) corresponding to model X = 0. */
  readonly originX: number;
  /** Sheet Y (mm) corresponding to model Y = 0. */
  readonly originY: number;
  readonly projection: BrepProjection;
  readonly fills?: readonly ProjectedFill[];
}

export interface SheetLayout {
  readonly sheetWidthMm: number;
  readonly sheetHeightMm: number;
  readonly marginMm: number;
  readonly borderRect: SheetRect;
  readonly titleBlockRect: SheetRect | null;
  readonly bomRect: SheetRect | null;
  readonly pmiTableRect: SheetRect | null;
  readonly drawingRect: SheetRect;
  readonly scale: number;
  readonly scaleLabel: string;
  readonly projectionAngle: DrawingProjectionAngle;
  readonly displayUnit: DrawingDisplayUnit;
  readonly views: readonly SheetViewPlacement[];
}

export interface ResolvedSheetInput {
  readonly projection: ProjectionDocument;
  readonly titleBlock: DrawingTitleBlock | null;
  readonly dimensions: readonly DrawingDimension[];
  readonly centerlines: readonly DrawingCenterline[];
  readonly sectionHatches: readonly DrawingSectionHatch[];
  readonly bom: readonly DrawingBomRow[];
  readonly pmi: readonly DrawingPmiAnnotation[];
  readonly displayUnit: DrawingDisplayUnit;
  readonly dimensionTextHeightMm: number;
}

export function isDrawingSheetInput(
  input: ProjectionDocument | DrawingSheetInput,
): input is DrawingSheetInput {
  return 'projection' in input && input.projection !== undefined;
}

export function resolveSheetInput(
  input: ProjectionDocument | DrawingSheetInput,
  options?: {
    readonly titleBlock?: DrawingTitleBlock | boolean;
    readonly customFields?: readonly DrawingTitleBlockCustomField[];
    readonly displayUnit?: DrawingDisplayUnit;
    readonly dimensionTextHeightMm?: number;
    readonly dimensions?: readonly DrawingDimension[];
    readonly centerlines?: readonly DrawingCenterline[];
    readonly sectionHatches?: readonly DrawingSectionHatch[];
    readonly bom?: readonly DrawingBomRow[];
    readonly pmi?: readonly DrawingPmiAnnotation[];
    readonly projectionAngle?: DrawingProjectionAngle;
  },
): ResolvedSheetInput {
  const baseDoc = isDrawingSheetInput(input) ? input.projection : input;
  const displayUnit: DrawingDisplayUnit =
    options?.displayUnit ?? (isDrawingSheetInput(input) ? input.displayUnit : undefined) ?? 'mm';
  const dimensionTextHeightMm = resolveDimensionTextHeightMm(
    options?.dimensionTextHeightMm,
    isDrawingSheetInput(input) ? input.dimensionTextHeightMm : undefined,
  );
  const inputTb = isDrawingSheetInput(input) ? input.titleBlock : undefined;
  const optTb = options?.titleBlock;
  let titleBlock: DrawingTitleBlock | null;
  if (optTb === false) {
    titleBlock = null;
  } else {
    const optTbObj = typeof optTb === 'object' && optTb !== null ? optTb : undefined;
    const mergedCustomFields = [
      ...(inputTb?.customFields ?? []),
      ...(optTbObj?.customFields ?? []),
      ...(options?.customFields ?? []),
    ];
    const merged: DrawingTitleBlock = {
      ...(inputTb ?? {}),
      ...(optTbObj ?? {}),
      ...(options?.projectionAngle !== undefined ? { projectionAngle: options.projectionAngle } : {}),
      ...(mergedCustomFields.length > 0 ? { customFields: mergedCustomFields } : {}),
    };
    titleBlock = merged;
  }
  const dimensions = [
    ...(isDrawingSheetInput(input) && input.dimensions ? input.dimensions : []),
    ...(options?.dimensions ?? []),
  ];
  const centerlines = [
    ...(isDrawingSheetInput(input) && input.centerlines ? input.centerlines : []),
    ...(options?.centerlines ?? []),
  ];
  const sectionHatches = [
    ...(isDrawingSheetInput(input) && input.sectionHatches ? input.sectionHatches : []),
    ...(options?.sectionHatches ?? []),
  ];
  const bom = [
    ...(isDrawingSheetInput(input) && input.bom ? input.bom : []),
    ...(options?.bom ?? []),
  ];
  const pmi = [
    ...(isDrawingSheetInput(input) && input.pmi ? input.pmi : []),
    ...(options?.pmi ?? []),
  ];
  return { projection: baseDoc, titleBlock, dimensions, centerlines, sectionHatches, bom, pmi, displayUnit, dimensionTextHeightMm };
}

export function resolveSheetSizeMm(
  sheet: SheetSize = 'A3',
  orientation: SheetOrientation = 'landscape',
): SheetDimensionsMm {
  let w: number;
  let h: number;
  if (typeof sheet === 'string') {
    const preset = SHEET_SIZES_MM[sheet];
    if (!preset) {
      throw new Error(`Unknown sheet size "${sheet}".`);
    }
    w = preset.widthMm;
    h = preset.heightMm;
  } else {
    w = sheet.widthMm;
    h = sheet.heightMm;
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 50 || h < 50 || w > 5000 || h > 5000) {
      throw new Error(`Custom sheet dimensions must be finite numbers in [50, 5000] mm (got ${w} x ${h}).`);
    }
  }
  if (orientation === 'portrait' && w > h) return { widthMm: h, heightMm: w };
  if (orientation === 'landscape' && h > w) return { widthMm: h, heightMm: w };
  return { widthMm: w, heightMm: h };
}

export function formatScaleLabel(scale: number): string {
  if (!Number.isFinite(scale) || scale <= 0) return '1:1';
  if (scale >= 1) {
    const rounded = Math.round(scale * 100) / 100;
    return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(2).replace(/\.?0+$/, '')}:1`;
  }
  const inv = 1 / scale;
  const rounded = Math.round(inv * 100) / 100;
  return `1:${Number.isInteger(rounded) ? rounded : rounded.toFixed(2).replace(/\.?0+$/, '')}`;
}

function orderViewsForSheet(
  views: readonly ProjectionView[],
  projectionAngle: DrawingProjectionAngle,
): readonly ProjectionView[] {
  if (views.length !== 4) return views;
  if (!views.every(v => FOUR_VIEW_KEY_SET.has(v.id))) return views;
  const byId = new Map(views.map(v => [v.id, v]));
  const order = projectionAngle === 'first-angle' ? FIRST_ANGLE_FOUR_IDS : THIRD_ANGLE_FOUR_IDS;
  return order.map(id => byId.get(id)!);
}

function pickStandardScale(rawScale: number): number {
  if (!Number.isFinite(rawScale) || rawScale <= 0) return 1;
  for (const s of STANDARD_SCALES) {
    if (s <= rawScale * 1.0001) return s;
  }
  return rawScale;
}

/**
 * Compute deterministic, Y-up (bottom-left origin, mm) multi-view drawing sheet placements shared
 * identically by both `/pdf` and `/dxf` exporters.
 */
export function computeSheetLayout(
  doc: ProjectionDocument,
  options: SheetLayoutOptions = {},
): SheetLayout {
  if (!doc.views.length || doc.views.length > 6) {
    throw new Error('Drawing sheet supports 1 to 6 projected views.');
  }
  const { widthMm: sheetWidthMm, heightMm: sheetHeightMm } = resolveSheetSizeMm(
    options.sheet ?? 'A3',
    options.orientation ?? 'landscape',
  );
  const marginMm = options.marginMm ?? 10;
  if (!Number.isFinite(marginMm) || marginMm < 0 || marginMm * 2 >= Math.min(sheetWidthMm, sheetHeightMm) - 20) {
    throw new Error(`Invalid sheet margin ${marginMm} mm for ${sheetWidthMm} x ${sheetHeightMm} mm sheet.`);
  }
  const borderRect: SheetRect = {
    x: marginMm,
    y: marginMm,
    width: sheetWidthMm - 2 * marginMm,
    height: sheetHeightMm - 2 * marginMm,
  };

  const hasTitleBlock = options.titleBlock !== false;
  const customFieldList = [
    ...(typeof options.titleBlock === 'object' && options.titleBlock !== null ? (options.titleBlock.customFields ?? []) : []),
    ...(options.customFields ?? []),
  ];
  const customRowCount = hasTitleBlock ? partitionTitleBlockCustomFields(customFieldList).length : 0;
  const tbWidth = Math.min(140, borderRect.width * 0.55);
  const tbHeight = Math.min(34 + customRowCount * 8.5, borderRect.height * (customRowCount > 0 ? 0.36 : 0.22));
  const titleBlockRect: SheetRect | null = hasTitleBlock
    ? {
        x: borderRect.x + borderRect.width - tbWidth,
        y: borderRect.y,
        width: tbWidth,
        height: tbHeight,
      }
    : null;

  const bomRows = options.bom ?? [];
  const bomRowH = 5.5;
  const bomHeaderH = 6.5;
  const bomHeight = bomRows.length > 0 ? bomHeaderH + bomRows.length * bomRowH : 0;
  const bomRect: SheetRect | null =
    bomRows.length > 0
      ? {
          x: borderRect.x + borderRect.width - tbWidth,
          y: (titleBlockRect ? titleBlockRect.y + titleBlockRect.height : borderRect.y) + 2,
          width: tbWidth,
          height: bomHeight,
        }
      : null;

  const pmiList = options.pmi ?? [];
  const pmiRowH = 5.5;
  const pmiHeaderH = 6.5;
  const pmiVisibleRows = Math.min(pmiList.length, 8);
  const pmiAvailW = titleBlockRect ? borderRect.width - tbWidth - 6 : borderRect.width;
  const pmiTableWidth = Math.min(185, Math.max(90, pmiAvailW));
  const pmiTableHeight = pmiVisibleRows > 0 ? pmiHeaderH + pmiVisibleRows * pmiRowH : 0;
  const pmiTableRect: SheetRect | null =
    pmiVisibleRows > 0 && pmiAvailW >= 70
      ? {
          x: borderRect.x,
          y: borderRect.y,
          width: Math.min(pmiTableWidth, pmiAvailW),
          height: pmiTableHeight,
        }
      : null;

  const rightReserve =
    (titleBlockRect ? titleBlockRect.height + 4 : 4) + (bomRect ? bomRect.height + 4 : 0);
  const leftReserve = pmiTableRect ? pmiTableRect.height + 4 : 4;
  const bottomReserve = Math.max(rightReserve, leftReserve);
  const aboveDrawingRect: SheetRect = {
    x: borderRect.x + 6,
    y: borderRect.y + bottomReserve,
    width: borderRect.width - 12,
    height: Math.max(20, borderRect.height - bottomReserve - 6),
  };

  const projectionAngle: DrawingProjectionAngle =
    options.projectionAngle ??
    (typeof options.titleBlock === 'object' && options.titleBlock !== null
      ? options.titleBlock.projectionAngle
      : undefined) ??
    'third-angle';

  const ordered = orderViewsForSheet(doc.views, projectionAngle);
  const labelReserve = options.viewLabels === false ? 3 : 9;

  for (const v of ordered) {
    const { min, max } = v.projection;
    if (![min[0], min[1], max[0], max[1]].every(Number.isFinite) || max[0] < min[0] || max[1] < min[1]) {
      throw new Error(`View "${v.id}" has invalid projection bounds.`);
    }
  }

  const computeMaxFitForRect = (rect: SheetRect, colCount: number, rowCount: number): number => {
    const gap = 6;
    const cellW = (rect.width - (colCount - 1) * gap) / colCount;
    const cellH = (rect.height - (rowCount - 1) * gap) / rowCount;
    const cellPad = Math.min(8, Math.min(cellW, cellH) * 0.08);
    const uW = Math.max(10, cellW - 2 * cellPad);
    const uH = Math.max(10, cellH - cellPad - labelReserve);
    let fit = Infinity;
    for (const v of ordered) {
      const dx = Math.max(1e-6, v.projection.max[0] - v.projection.min[0]);
      const dy = Math.max(1e-6, v.projection.max[1] - v.projection.min[1]);
      const f = Math.min(uW / dx, uH / dy);
      if (f < fit) fit = f;
    }
    return fit;
  };

  const cols = ordered.length === 1 ? 1 : ordered.length <= 4 ? 2 : 3;
  const rows = Math.ceil(ordered.length / cols);

  // Single-view beside-title-block auto-scale optimization (SolidCraft #30741):
  // When placing a single view with no PMI table occupying the bottom-left zone, compare the
  // full-width rect above the title block against the full-height rect to the left of the title block
  // and choose beside-title-block whenever it unlocks a strictly larger standard scale (e.g. A4 1:1 vs 1:2/1:4).
  let drawingRect: SheetRect = aboveDrawingRect;
  let maxFittingScale = computeMaxFitForRect(aboveDrawingRect, cols, rows);

  if (ordered.length === 1 && pmiTableRect === null && titleBlockRect !== null) {
    const rightEdgeX = bomRect ? Math.min(titleBlockRect.x, bomRect.x) : titleBlockRect.x;
    const besideW = rightEdgeX - borderRect.x - 12;
    const besideH = borderRect.height - 12;
    if (besideW >= 30 && besideH >= 30) {
      const besideRect: SheetRect = {
        x: borderRect.x + 6,
        y: borderRect.y + 6,
        width: besideW,
        height: besideH,
      };
      const besideFit = computeMaxFitForRect(besideRect, 1, 1);
      if (typeof options.scale === 'number') {
        if (maxFittingScale < options.scale && besideFit >= options.scale) {
          drawingRect = besideRect;
          maxFittingScale = besideFit;
        }
      } else if (pickStandardScale(besideFit) > pickStandardScale(maxFittingScale)) {
        drawingRect = besideRect;
        maxFittingScale = besideFit;
      }
    }
  }

  const cellGap = 6;
  const cw = (drawingRect.width - (cols - 1) * cellGap) / cols;
  const ch = (drawingRect.height - (rows - 1) * cellGap) / rows;
  const pad = Math.min(8, Math.min(cw, ch) * 0.08);
  const usableW = Math.max(10, cw - 2 * pad);

  let scale: number;
  if (typeof options.scale === 'number') {
    if (!Number.isFinite(options.scale) || options.scale <= 0) {
      throw new Error(`Drawing scale must be a finite positive number (got ${options.scale}).`);
    }
    scale = options.scale;
  } else {
    scale = pickStandardScale(maxFittingScale);
  }

  const views: SheetViewPlacement[] = ordered.map((v, i) => {
    const col = i % cols;
    const rowFromTop = Math.floor(i / cols);
    const cellX = drawingRect.x + col * (cw + cellGap);
    // Top row has highest Y in bottom-left Y-up coordinates
    const cellY = drawingRect.y + (rows - 1 - rowFromTop) * (ch + cellGap);
    const { min, max } = v.projection;
    const dx = max[0] - min[0];
    const dy = max[1] - min[1];
    const contentY = cellY + labelReserve;
    const contentH = ch - labelReserve - pad;
    const originX = cellX + pad + (usableW - dx * scale) / 2 - min[0] * scale;
    const originY = contentY + (contentH - dy * scale) / 2 - min[1] * scale;
    const label = DEFAULT_SHEET_VIEW_LABELS[v.id] ?? v.id.toUpperCase();
    return {
      id: v.id,
      label,
      cell: { x: cellX, y: cellY, width: cw, height: ch },
      scale,
      originX,
      originY,
      projection: v.projection,
      ...(v.fills !== undefined ? { fills: v.fills } : {}),
    };
  });

  const explicitLabel =
    typeof options.titleBlock === 'object' && options.titleBlock?.scaleLabel
      ? options.titleBlock.scaleLabel
      : undefined;

  const displayUnit: DrawingDisplayUnit = options.displayUnit ?? 'mm';

  return {
    sheetWidthMm,
    sheetHeightMm,
    marginMm,
    borderRect,
    titleBlockRect,
    bomRect,
    pmiTableRect,
    drawingRect,
    scale,
    scaleLabel: explicitLabel ?? formatScaleLabel(scale),
    projectionAngle,
    displayUnit,
    views,
  };
}

/** Transform a 2D point from view model coordinates (mm) into sheet coordinates (mm, Y-up). */
export function transformViewPoint(
  view: SheetViewPlacement,
  p: readonly [number, number],
): [number, number] {
  return [view.originX + p[0] * view.scale, view.originY + p[1] * view.scale];
}

/**
 * Automatically detect full or near-circular projected arcs in a view and emit orthogonal
 * crosshair centerlines extending 15% beyond the circle radius (model space coordinates).
 */
export function detectAutoCenterlines(projection: BrepProjection): DrawingCenterline[] {
  const seen: { cx: number; cy: number; r: number }[] = [];
  const out: DrawingCenterline[] = [];

  const considerArc = (c: ProjectedCurve) => {
    if (c.kind !== 'arc') return;
    const ru = Math.hypot(c.u[0], c.u[1]);
    const rv = Math.hypot(c.v[0], c.v[1]);
    if (!(ru > 1e-4 && rv > 1e-4)) return;
    // Only true circular holes/bosses in orthographic views (u and v perpendicular & equal length)
    const dotUV = Math.abs(c.u[0] * c.v[0] + c.u[1] * c.v[1]);
    if (Math.abs(ru - rv) > 1e-3 * Math.max(ru, rv) || dotUV > 1e-3 * ru * rv) return;
    if (Math.abs(c.t1 - c.t0) < Math.PI * 0.45) return;
    const r = 0.5 * (ru + rv);
    const cx = c.center[0];
    const cy = c.center[1];
    for (const prev of seen) {
      if (Math.hypot(prev.cx - cx, prev.cy - cy) <= Math.max(0.25, 0.05 * Math.min(prev.r, r))) {
        if (r > prev.r) prev.r = r;
        return;
      }
    }
    seen.push({ cx, cy, r });
  };

  for (const edge of projection.edges) {
    for (const piece of edge.pieces) {
      if (piece.ink !== false && piece.visible) considerArc(piece.curve);
    }
  }

  for (const { cx, cy, r } of seen) {
    const ext = r * 1.2;
    out.push({ a: [cx - ext, cy], b: [cx + ext, cy] });
    out.push({ a: [cx, cy - ext], b: [cx, cy + ext] });
  }
  return out;
}

export interface ProjectionSymbolGeometry {
  readonly trapezoid: readonly (readonly [number, number])[];
  readonly outerCircle: { readonly cx: number; readonly cy: number; readonly r: number };
  readonly innerCircle: { readonly cx: number; readonly cy: number; readonly r: number };
  readonly centerlines: readonly (readonly [readonly [number, number], readonly [number, number]])[];
}

/**
 * Exact ISO 128-30 projection angle symbol primitives placed inside `rect` (mm, Y-up).
 * Third-angle: concentric circles on the left, truncated cone on the right.
 * First-angle: truncated cone on the left, concentric circles on the right.
 */
export function projectionSymbolGeometry(
  rect: SheetRect,
  angle: DrawingProjectionAngle,
): ProjectionSymbolGeometry {
  const cy = rect.y + rect.height / 2;
  const rOuter = Math.min(rect.height * 0.34, rect.width * 0.14);
  const rInner = rOuter * 0.52;
  const trapLen = rOuter * 2.1;
  const gap = rOuter * 0.85;
  const totalW = 2 * rOuter + gap + trapLen;
  const startX = rect.x + (rect.width - totalW) / 2;

  const isThird = angle === 'third-angle';
  const circleCx = isThird ? startX + rOuter : startX + trapLen + gap + rOuter;
  const trapLeftX = isThird ? startX + 2 * rOuter + gap : startX;
  const trapRightX = trapLeftX + trapLen;
  // Smaller end faces the circle (ISO 128-30)
  const leftHalfH = isThird ? rInner : rOuter;
  const rightHalfH = isThird ? rOuter : rInner;

  const trapezoid: readonly (readonly [number, number])[] = [
    [trapLeftX, cy - leftHalfH],
    [trapRightX, cy - rightHalfH],
    [trapRightX, cy + rightHalfH],
    [trapLeftX, cy + leftHalfH],
  ];

  const cExt = rOuter * 1.3;
  const centerlines: readonly (readonly [readonly [number, number], readonly [number, number]])[] = [
    [
      [startX - rOuter * 0.25, cy],
      [startX + totalW + rOuter * 0.25, cy],
    ],
    [
      [circleCx, cy - cExt],
      [circleCx, cy + cExt],
    ],
  ];

  return {
    trapezoid,
    outerCircle: { cx: circleCx, cy, r: rOuter },
    innerCircle: { cx: circleCx, cy, r: rInner },
    centerlines,
  };
}

export interface SilhouetteExtremum {
  readonly point: readonly [number, number];
  readonly edgeName: string;
  readonly kind: BrepProjection['edges'][number]['kind'];
  readonly isCurved: boolean;
}

export interface SilhouetteExtremaReport {
  readonly top: SilhouetteExtremum;
  readonly bottom: SilhouetteExtremum;
  readonly left: SilhouetteExtremum;
  readonly right: SilhouetteExtremum;
  /** Distinct local vertical/horizontal curved-edge or silhouette apex snap points (e.g. dome & sphere poles). */
  readonly curvedApexes: readonly SilhouetteExtremum[];
}

function refineParabolicPeak(
  prev: readonly [number, number],
  curr: readonly [number, number],
  next: readonly [number, number],
  axis: 0 | 1,
): [number, number] {
  const cross: 0 | 1 = axis === 0 ? 1 : 0;
  const x0 = prev[cross];
  const x1 = curr[cross];
  const x2 = next[cross];
  const y0 = prev[axis];
  const y1 = curr[axis];
  const y2 = next[axis];
  const denom = (x0 - x1) * (x0 - x2) * (x1 - x2);
  if (Math.abs(denom) <= 1e-12) return [curr[0], curr[1]];
  const a = (x2 * (y1 - y0) + x1 * (y0 - y2) + x0 * (y2 - y1)) / denom;
  const b = (x2 * x2 * (y0 - y1) + x1 * x1 * (y2 - y0) + x0 * x0 * (y1 - y2)) / denom;
  if (Math.abs(a) <= 1e-12) return [curr[0], curr[1]];
  const xPeak = -b / (2 * a);
  const lo = Math.min(x0, x2);
  const hi = Math.max(x0, x2);
  if (xPeak < lo - 1e-9 || xPeak > hi + 1e-9) return [curr[0], curr[1]];
  const c = y1 - a * x1 * x1 - b * x1;
  const yPeak = a * xPeak * xPeak + b * xPeak + c;
  if (!Number.isFinite(xPeak) || !Number.isFinite(yPeak)) return [curr[0], curr[1]];
  return axis === 0 ? [yPeak, xPeak] : [xPeak, yPeak];
}

/**
 * Extracts exact 2D silhouette and curve extrema (`top`, `bottom`, `left`, `right`, and local
 * `curvedApexes`) from a `BrepProjection` (#30807), using closed-form harmonic extrema for
 * circular/elliptical arcs and 3-point parabolic apex refinement on curved silhouette polylines
 * so overall height dimensions snap cleanly to true sphere and dome apexes.
 */
export function detectSilhouetteExtrema(projection: BrepProjection): SilhouetteExtremaReport | null {
  let top: SilhouetteExtremum | null = null;
  let bottom: SilhouetteExtremum | null = null;
  let left: SilhouetteExtremum | null = null;
  let right: SilhouetteExtremum | null = null;
  const curvedApexes: SilhouetteExtremum[] = [];

  const recordApex = (cand: SilhouetteExtremum) => {
    for (const existing of curvedApexes) {
      if (Math.hypot(existing.point[0] - cand.point[0], existing.point[1] - cand.point[1]) <= 1e-3) return;
    }
    curvedApexes.push(cand);
  };

  const consider = (
    point: readonly [number, number],
    edgeName: string,
    kind: BrepProjection['edges'][number]['kind'],
    isCurved: boolean,
  ) => {
    const [x, y] = point;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const ext: SilhouetteExtremum = { point: [x, y], edgeName, kind, isCurved };
    if (!top || y > top.point[1] + 1e-9 || (Math.abs(y - top.point[1]) <= 1e-9 && isCurved && !top.isCurved)) top = ext;
    if (!bottom || y < bottom.point[1] - 1e-9 || (Math.abs(y - bottom.point[1]) <= 1e-9 && isCurved && !bottom.isCurved)) bottom = ext;
    if (!left || x < left.point[0] - 1e-9 || (Math.abs(x - left.point[0]) <= 1e-9 && isCurved && !left.isCurved)) left = ext;
    if (!right || x > right.point[0] + 1e-9 || (Math.abs(x - right.point[0]) <= 1e-9 && isCurved && !right.isCurved)) right = ext;
  };

  for (const edge of projection.edges) {
    if (edge.faceGuide) continue;
    for (const piece of edge.pieces) {
      if (!piece.visible || piece.ink === false) continue;
      const curve = piece.curve;
      if (curve.kind === 'line') {
        consider(curve.a, edge.name, edge.kind, false);
        consider(curve.b, edge.name, edge.kind, false);
      } else if (curve.kind === 'arc') {
        const { center, u, v, t0, t1 } = curve;
        const evalArc = (t: number): [number, number] => [
          center[0] + u[0] * Math.cos(t) + v[0] * Math.sin(t),
          center[1] + u[1] * Math.cos(t) + v[1] * Math.sin(t),
        ];
        consider(evalArc(t0), edge.name, edge.kind, true);
        consider(evalArc(t1), edge.name, edge.kind, true);
        const lo = Math.min(t0, t1);
        const hi = Math.max(t0, t1);
        for (const axis of [0, 1] as const) {
          const theta = Math.atan2(v[axis], u[axis]);
          const k0 = Math.floor((lo - theta) / Math.PI) - 1;
          const k1 = Math.ceil((hi - theta) / Math.PI) + 1;
          for (let k = k0; k <= k1; k++) {
            const t = theta + k * Math.PI;
            if (t >= lo - 1e-9 && t <= hi + 1e-9) {
              const pt = evalArc(Math.max(lo, Math.min(hi, t)));
              consider(pt, edge.name, edge.kind, true);
              recordApex({ point: pt, edgeName: edge.name, kind: edge.kind, isCurved: true });
            }
          }
        }
      } else {
        const pts = curve.points;
        const isCurved = edge.kind === 'silhouette' || edge.kind === 'curve' || edge.kind === 'circle';
        for (let i = 0; i < pts.length; i++) {
          consider(pts[i], edge.name, edge.kind, isCurved);
          if (isCurved && i > 0 && i + 1 < pts.length) {
            const prev = pts[i - 1];
            const curr = pts[i];
            const next = pts[i + 1];
            for (const axis of [0, 1] as const) {
              const isLocalMax = curr[axis] >= prev[axis] && curr[axis] >= next[axis] && (curr[axis] > prev[axis] + 1e-9 || curr[axis] > next[axis] + 1e-9);
              const isLocalMin = curr[axis] <= prev[axis] && curr[axis] <= next[axis] && (curr[axis] < prev[axis] - 1e-9 || curr[axis] < next[axis] - 1e-9);
              if (isLocalMax || isLocalMin) {
                const refined = refineParabolicPeak(prev, curr, next, axis);
                consider(refined, edge.name, edge.kind, true);
                recordApex({ point: refined, edgeName: edge.name, kind: edge.kind, isCurved: true });
              }
            }
          }
        }
      }
    }
  }

  if (!top || !bottom || !left || !right) return null;
  return { top, bottom, left, right, curvedApexes };
}

/**
 * Creates a vertical overall-height `DrawingDimension` snapped cleanly from the projected
 * bottom extremum to the true top extremum (including sphere and dome silhouette apexes).
 */
export function overallHeightDimensionForProjection(
  projection: BrepProjection,
  options: {
    readonly viewId?: string;
    readonly offset?: number;
    readonly label?: string;
    readonly textHeightMm?: number;
  } = {},
): DrawingDimension | null {
  const extrema = detectSilhouetteExtrema(projection);
  if (!extrema) return null;
  const h = extrema.top.point[1] - extrema.bottom.point[1];
  if (!(h > 1e-6)) return null;
  const clearance = options.offset ?? Math.max(8, (projection.max[0] - projection.min[0]) * 0.22);
  const refX = Math.max(extrema.bottom.point[0], extrema.top.point[0]);
  const externalOffset = Math.max(0, projection.max[0] - refX) + clearance;
  return {
    kind: 'linear',
    ...(options.viewId !== undefined ? { viewId: options.viewId } : {}),
    p1: extrema.bottom.point,
    p2: extrema.top.point,
    axis: 'vertical',
    offset: externalOffset,
    ...(options.label !== undefined ? { label: options.label } : {}),
    ...(options.textHeightMm !== undefined ? { textHeightMm: options.textHeightMm } : {}),
  };
}
