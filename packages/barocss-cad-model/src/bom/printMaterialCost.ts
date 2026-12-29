/**
 * #4917 — Printed-part material usage estimation, explicit assumption provenance,
 * slicer-actual overrides, material unit pricing with strict unpriced separation,
 * BOM fabrication-row attachment, formula-safe CSV export, and agent query helpers.
 *
 * Layering: `bom` (tier 2) -> imports only `doc` (0), `util` (0), `engine` (1),
 * `assembly` (2), and sibling `bom` (2) modules (zero upward edges, zero cycles).
 */
import type { PartInstance, StudioDoc } from '../doc/types';
import { materialData } from '../doc/materials';
import type { BodyResult, EvalResult } from '../engine/evaluate';
import type { Evaluate } from '../engine/evalMemo';
import { madeBodies } from '../engine/elements';
import { refusal } from '../engine/refusal';
import { resolveShopTree } from '../engine/shopRows';
import { r6 } from '../util/round';
import { cutDocOf } from '../assembly/cuts';
import { evaluateTree } from '../assembly/instances';
import { bomPanelDataOf, isBoughtLine, type BomPanelData } from './bom';
import { bomBodies, cacheBomEvaluation, type Bom, type BomLine } from './core';
import { purchaseCell } from './csvCell';

/** Default FDM print material estimation assumptions (explicitly emitted on every result). */
export const DEFAULT_PRINT_MATERIAL_ASSUMPTIONS = Object.freeze({
  infillRatio: 0.2,
  wallThicknessMm: 1.2,
  includeSupports: false,
  supportOverheadRatioWhenEnabled: 0.15,
} as const);

const ADDITIVE_PROCESSES = new Set(['fdm', 'sla', 'sls', 'mjf']);
const CURRENCY_RE = /^[A-Z]{3}$/;
const ISO_DATE_PREFIX_RE = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/;

/** Caller-supplied print assumptions for material usage estimation. */
export interface PrintMaterialAssumptionsInput {
  /** Infill fraction in `[0, 1]` (default `0.20`). */
  readonly infillRatio?: number;
  /** Shell / perimeter wall thickness in mm (`>= 0`, default `1.2`). */
  readonly wallThicknessMm?: number;
  /** Whether sacrificial support structures are included (default `false`). */
  readonly includeSupports?: boolean;
  /**
   * Support overhead fraction relative to printed part volume (`>= 0`).
   * Defaults to `0.15` when `includeSupports` is `true`, and `0` when `false`.
   */
  readonly supportOverheadRatio?: number;
  /** Explicit material density in g/cm³ (`> 0`). Overrides material-table density when given. */
  readonly materialDensityGPerCm3?: number;
}

export type PrintDensitySource =
  | 'explicit_override'
  | 'material_density_table'
  | 'builtin_material'
  | 'default_override'
  | 'slicer_actual_only';

export type ShellVolumeMethod =
  | 'surface_area_hydraulic'
  | 'equivalent_sphere'
  | 'zero_volume';

/** Fully resolved assumptions explicitly attached to every usage estimate and BOM row. */
export interface ResolvedPrintMaterialAssumptions {
  readonly infillRatio: number;
  readonly wallThicknessMm: number;
  readonly includeSupports: boolean;
  readonly supportOverheadRatio: number;
  readonly materialDensityGPerCm3: number | null;
  readonly densitySource: PrintDensitySource;
  readonly shellVolumeMethod: ShellVolumeMethod;
  readonly solidVolumeMm3: number;
  readonly surfaceAreaMm2: number | null;
  readonly shellVolumeMm3: number;
  readonly coreVolumeMm3: number;
  readonly effectivePartVolumeMm3: number;
  readonly supportVolumeMm3: number;
  readonly totalMaterialVolumeMm3: number;
}

/** External slicer actual usage measurement (takes precedence over geometry estimate). */
export interface SlicerActualUsage {
  /** Authoritative total filament/resin mass reported by the slicer in grams (`>= 0`). */
  readonly actualGrams: number;
  /** Optional slicer name (e.g. `'barocss-slicer'`, `'external-fdm-slicer'`). */
  readonly slicerName?: string;
  /** Optional print profile name. */
  readonly profileName?: string;
  /** Optional ISO date/timestamp when the slicer measurement was recorded. */
  readonly recordedAt?: string;
  /** Optional note or job reference. */
  readonly sourceNote?: string;
}

export type MaterialUsageSource = 'estimated' | 'slicer_actual';

export interface EstimatePrintedPartMaterialUsageInput {
  /** Solid part volume in mm³ (`>= 0`). */
  readonly volumeMm3: number;
  /** Optional outer surface area in mm² (`>= 0`; must be `> 0` when `volumeMm3 > 0`). */
  readonly surfaceAreaMm2?: number;
  /** Optional material ID (e.g. `'pla'`, `'petg'`, `'abs'`, `'pa12'`, `'resin'`, or custom ID). */
  readonly materialId?: string | null;
  /** Explicit print assumptions (merged over `DEFAULT_PRINT_MATERIAL_ASSUMPTIONS`). */
  readonly assumptions?: PrintMaterialAssumptionsInput;
  /** Optional custom material density table (g/cm³) keyed by material ID. */
  readonly materialDensities?: Readonly<Record<string, number>>;
  /** Shorthand external slicer actual mass in grams (`>= 0`). Takes precedence over estimation. */
  readonly actualGrams?: number;
  /** Rich external slicer actual record. Takes precedence over estimation. */
  readonly slicerActual?: SlicerActualUsage;
}

export interface PrintedPartMaterialUsage {
  /** Authoritative material mass per single part (g): `actualGrams` when `source === 'slicer_actual'`, else `estimatedMassGrams`. */
  readonly massGrams: number;
  /** Formula-estimated mass per part (g) from geometry + assumptions (`null` only if slicer actual was supplied with no resolvable density). */
  readonly estimatedMassGrams: number | null;
  /** External slicer actual mass (g) when supplied, else `null`. */
  readonly actualMassGrams: number | null;
  /** Difference `actualMassGrams - estimatedMassGrams` when both are known, else `null`. */
  readonly actualVsEstimatedDeltaGrams: number | null;
  readonly source: MaterialUsageSource;
  readonly slicerActual: SlicerActualUsage | null;
  readonly materialId: string | null;
  readonly assumptions: ResolvedPrintMaterialAssumptions;
  /** Concise human-readable summary of assumptions & provenance for BOM, CSV, and agent views. */
  readonly assumptionSummary: string;
}

/** Caller-declared material unit price entry. */
export interface MaterialUnitPriceInput {
  /** Material ID (required when passing an array table; optional in record form where key supplies it). */
  readonly materialId?: string;
  /** Unit price per kilogram (`>= 0`). Provide `pricePerKg` or `pricePerGram` (or both if consistent). */
  readonly pricePerKg?: number;
  /** Unit price per gram (`>= 0`). Provide `pricePerKg` or `pricePerGram` (or both if consistent). */
  readonly pricePerGram?: number;
  /** 3-letter ISO currency code (e.g. `'USD'`, `'KRW'`, `'EUR'`). */
  readonly currency: string;
  /** Declared source of the unit price (e.g. `'vendor-catalog'`, `'spool-invoice'`). */
  readonly source: string;
  /** Effective date (`YYYY-MM-DD` or ISO-8601 timestamp). */
  readonly asOfDate: string;
}

export interface ResolvedMaterialUnitPrice {
  readonly materialId: string;
  readonly pricePerKg: number;
  readonly pricePerGram: number;
  readonly currency: string;
  readonly source: string;
  readonly asOfDate: string;
}

export type MaterialPriceTableInput =
  | Readonly<Record<string, MaterialUnitPriceInput>>
  | readonly (MaterialUnitPriceInput & { readonly materialId: string })[];

export type BomPrintLineKind =
  | 'bought'
  | 'assembly'
  | 'printed_fabrication'
  | 'non_printed_fabrication';

export type PrintMaterialPricingStatus = 'priced' | 'unpriced' | 'not_applicable';

export interface BomPartGeometryMeasure {
  readonly volumeMm3: number;
  readonly surfaceAreaMm2?: number;
}

export interface BomPrintMaterialCostOptions {
  /** Material unit prices (`Record<materialId, MaterialUnitPriceInput>` or array). */
  readonly materialPrices?: MaterialPriceTableInput;
  /** Default print assumptions applied to all printed fabrication rows unless overridden per part. */
  readonly defaultAssumptions?: PrintMaterialAssumptionsInput;
  /** Per-part assumption overrides keyed by occurrence ID, item name, partNumber, or componentId. */
  readonly partAssumptions?: Readonly<Record<string, PrintMaterialAssumptionsInput>>;
  /** Custom material densities (g/cm³) keyed by material ID. */
  readonly materialDensities?: Readonly<Record<string, number>>;
  /** External slicer actual usage overrides keyed by occurrence ID, item name, partNumber, or componentId. */
  readonly slicerActuals?: Readonly<Record<string, number | SlicerActualUsage>>;
  /**
   * Which non-bought, non-assembly-container fabrication lines to evaluate as printed parts:
   * - `'all_made'` (default): all non-bought fabrication lines.
   * - `'additive_only'`: only lines whose material supports an additive process (`fdm`/`sla`/`sls`/`mjf`),
   *   or that have explicit `partAssumptions` or `slicerActuals`.
   */
  readonly processScope?: 'all_made' | 'additive_only';
  /** Optional enforced 3-letter ISO currency code for all priced fabrication rows. */
  readonly targetCurrency?: string;
}

export interface BomPrintMaterialLine extends BomLine {
  readonly itemNo: number;
  readonly lineKind: BomPrintLineKind;
  readonly usage: PrintedPartMaterialUsage | null;
  readonly usageSource: MaterialUsageSource | null;
  readonly unitMassGrams: number | null;
  readonly totalMassGrams: number | null;
  readonly pricingStatus: PrintMaterialPricingStatus;
  readonly unitPrice: ResolvedMaterialUnitPrice | null;
  readonly unitMaterialCost: number | null;
  readonly totalMaterialCost: number | null;
  readonly currency: string | null;
  readonly assumptionSummary: string | null;
  readonly unpricedReason: string | null;
}

export interface UnpricedPrintMaterialPart {
  readonly itemNo: number;
  readonly item: string;
  readonly parts: readonly string[];
  readonly qty: number;
  readonly materialId: string | null;
  readonly usageSource: MaterialUsageSource;
  readonly unitMassGrams: number;
  readonly totalMassGrams: number;
  readonly assumptionSummary: string;
  readonly reason: string;
}

export interface BomPrintMaterialCostSummary {
  /** Sum of `totalMaterialCost` across priced fabrication rows (`null` when zero rows are priced — never `0` for all-unpriced BOMs). */
  readonly fabricationMaterialSubtotal: number | null;
  readonly currency: string | null;
  readonly hasUnpricedParts: boolean;
  readonly subtotalComplete: boolean;
  readonly printedLineCount: number;
  readonly printedTotalQty: number;
  readonly boughtLineCount: number;
  readonly pricedLineCount: number;
  readonly pricedTotalQty: number;
  readonly unpricedLineCount: number;
  readonly unpricedTotalQty: number;
  readonly totalMaterialGrams: number;
  readonly totalPricedMaterialGrams: number;
  readonly totalUnpricedMaterialGrams: number;
  readonly totalEstimatedGrams: number;
  readonly totalSlicerActualGrams: number;
  readonly estimatedLineCount: number;
  readonly slicerActualLineCount: number;
}

export interface BomWithPrintMaterialCosts extends Omit<Bom, 'lines'> {
  readonly lines: readonly BomPrintMaterialLine[];
  readonly printMaterialSummary: BomPrintMaterialCostSummary;
  readonly unpricedParts: readonly UnpricedPrintMaterialPart[];
}

export interface BomPrintMaterialCostReport {
  readonly bom: BomWithPrintMaterialCosts;
  readonly lines: readonly BomPrintMaterialLine[];
  readonly fabricationLines: readonly BomPrintMaterialLine[];
  readonly boughtLines: readonly BomPrintMaterialLine[];
  readonly unpricedParts: readonly UnpricedPrintMaterialPart[];
  readonly summary: BomPrintMaterialCostSummary;
  readonly priceTable: readonly ResolvedMaterialUnitPrice[];
  readonly defaultAssumptions: {
    readonly infillRatio: number;
    readonly wallThicknessMm: number;
    readonly includeSupports: boolean;
    readonly supportOverheadRatio: number;
  };
  readonly made: BomPanelData['made'];
}

export interface BomPrintMaterialCsvOptions {
  /** Include bought lines in the CSV (default: `true`). */
  readonly includeBought?: boolean;
  /** Include made/fabrication lines in the CSV (default: `true`). */
  readonly includeMade?: boolean;
}

export interface BomPrintMaterialQueryFilter {
  readonly pricingStatus?: 'priced' | 'unpriced';
  readonly usageSource?: MaterialUsageSource;
  readonly materialId?: string;
  readonly item?: string;
  readonly includeBought?: boolean;
}

export interface BomPrintMaterialQueryRow {
  readonly itemNo: number;
  readonly item: string;
  readonly parts: readonly string[];
  readonly qty: number;
  readonly lineKind: BomPrintLineKind;
  readonly materialId: string | null;
  readonly usageSource: MaterialUsageSource | null;
  readonly unitMassGrams: number | null;
  readonly totalMassGrams: number | null;
  readonly pricingStatus: PrintMaterialPricingStatus;
  readonly currency: string | null;
  readonly unitMaterialCost: number | null;
  readonly totalMaterialCost: number | null;
  readonly priceSource: string | null;
  readonly priceAsOfDate: string | null;
  readonly assumptionSummary: string | null;
  readonly assumptions: ResolvedPrintMaterialAssumptions | null;
  readonly unpricedReason: string | null;
}

export interface BomPrintMaterialQueryResult {
  readonly fabricationMaterialSubtotal: number | null;
  readonly currency: string | null;
  readonly hasUnpricedParts: boolean;
  readonly subtotalComplete: boolean;
  readonly totalMaterialGrams: number;
  readonly totalPricedMaterialGrams: number;
  readonly totalUnpricedMaterialGrams: number;
  readonly totalEstimatedGrams: number;
  readonly totalSlicerActualGrams: number;
  readonly rows: readonly BomPrintMaterialQueryRow[];
  readonly unpricedParts: readonly UnpricedPrintMaterialPart[];
}

// --- Validation helpers ---

function normalizeId(raw: string): string {
  return raw.trim().toLowerCase();
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function assertRecord(
  v: unknown,
  message: string,
  code: 'PRINT_COST_INVALID_INPUT' | 'PRINT_COST_INVALID_PRICE' | 'PRINT_COST_INVALID_DENSITY' = 'PRINT_COST_INVALID_INPUT',
  field?: string,
): void {
  if (!isRecord(v)) {
    throw refusal(code, message, field ? { field } : undefined);
  }
}

function validateNonNegativeFinite(value: unknown, field: string, code: 'PRINT_COST_INVALID_INPUT' | 'PRINT_COST_INVALID_PRICE' = 'PRINT_COST_INVALID_INPUT'): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw refusal(code, `${field} must be a finite number >= 0 (got ${String(value)}).`, { field, value });
  }
  return value;
}

function validatePositiveDensity(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw refusal('PRINT_COST_INVALID_DENSITY', `${field} must be a finite density > 0 g/cm³ (got ${String(value)}).`, { field, value });
  }
  return value;
}

function validateInfillRatio(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw refusal('PRINT_COST_INVALID_INFILL', `${field} must be a finite number in [0, 1] (got ${String(value)}).`, { field, value });
  }
  return value;
}

function validateCurrency(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw refusal('PRINT_COST_INVALID_PRICE', `${field} must be a 3-letter ISO currency code string.`, { field, value });
  }
  const normalized = value.trim().toUpperCase();
  if (!CURRENCY_RE.test(normalized)) {
    throw refusal('PRINT_COST_INVALID_PRICE', `${field} must be a 3-letter ISO currency code (e.g. "USD", "KRW"; got "${value}").`, { field, value });
  }
  return normalized;
}

function validateNonEmptyString(value: unknown, field: string, code: 'PRINT_COST_INVALID_INPUT' | 'PRINT_COST_INVALID_PRICE'): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw refusal(code, `${field} must be a non-empty string.`, { field, value });
  }
  return value.trim();
}

function validateIsoDate(value: unknown, field: string): string {
  const trimmed = validateNonEmptyString(value, field, 'PRINT_COST_INVALID_PRICE');
  const match = ISO_DATE_PREFIX_RE.exec(trimmed);
  if (!match) {
    throw refusal('PRINT_COST_INVALID_PRICE', `${field} must be an ISO date (YYYY-MM-DD or ISO-8601 timestamp; got "${trimmed}").`, { field, value });
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year
    || check.getUTCMonth() !== month - 1
    || check.getUTCDate() !== day
  ) {
    throw refusal('PRINT_COST_INVALID_PRICE', `${field} is not a valid calendar date ("${trimmed}").`, { field, value });
  }
  if (trimmed.length > 10 && Number.isNaN(Date.parse(trimmed))) {
    throw refusal('PRINT_COST_INVALID_PRICE', `${field} is not a valid ISO-8601 timestamp ("${trimmed}").`, { field, value });
  }
  return trimmed;
}

function validateAssumptionsPatch(input: PrintMaterialAssumptionsInput | undefined, prefix: string): {
  infillRatio?: number;
  wallThicknessMm?: number;
  includeSupports?: boolean;
  supportOverheadRatio?: number;
  materialDensityGPerCm3?: number;
} {
  if (input === undefined) return {};
  assertRecord(input, `${prefix} must be an object.`, 'PRINT_COST_INVALID_INPUT', prefix);
  const out: {
    infillRatio?: number;
    wallThicknessMm?: number;
    includeSupports?: boolean;
    supportOverheadRatio?: number;
    materialDensityGPerCm3?: number;
  } = {};
  if (input.infillRatio !== undefined) {
    out.infillRatio = validateInfillRatio(input.infillRatio, `${prefix}.infillRatio`);
  }
  if (input.wallThicknessMm !== undefined) {
    out.wallThicknessMm = validateNonNegativeFinite(input.wallThicknessMm, `${prefix}.wallThicknessMm`);
  }
  if (input.includeSupports !== undefined) {
    if (typeof input.includeSupports !== 'boolean') {
      throw refusal('PRINT_COST_INVALID_INPUT', `${prefix}.includeSupports must be boolean (got ${String(input.includeSupports)}).`, { field: `${prefix}.includeSupports`, value: input.includeSupports });
    }
    out.includeSupports = input.includeSupports;
  }
  if (input.supportOverheadRatio !== undefined) {
    out.supportOverheadRatio = validateNonNegativeFinite(input.supportOverheadRatio, `${prefix}.supportOverheadRatio`);
  }
  if (input.materialDensityGPerCm3 !== undefined) {
    out.materialDensityGPerCm3 = validatePositiveDensity(input.materialDensityGPerCm3, `${prefix}.materialDensityGPerCm3`);
  }
  return out;
}

function validateDensityTable(table: Readonly<Record<string, number>> | undefined): Map<string, number> {
  const map = new Map<string, number>();
  if (table === undefined) return map;
  assertRecord(table, 'materialDensities must be an object mapping materialId to density (g/cm³).', 'PRINT_COST_INVALID_DENSITY');
  for (const [rawKey, rawVal] of Object.entries(table)) {
    const key = normalizeId(rawKey);
    if (!key) {
      throw refusal('PRINT_COST_INVALID_DENSITY', 'materialDensities contains an empty materialId key.');
    }
    const density = validatePositiveDensity(rawVal, `materialDensities["${rawKey}"]`);
    if (map.has(key)) {
      throw refusal('PRINT_COST_INVALID_DENSITY', `materialDensities contains duplicate materialId "${rawKey}" after normalization.`);
    }
    map.set(key, density);
  }
  return map;
}

function normalizeSlicerActual(
  rawActualGrams: number | undefined,
  rawSlicerActual: SlicerActualUsage | number | undefined,
  prefix: string,
): SlicerActualUsage | null {
  let normalizedRecord: SlicerActualUsage | null = null;
  if (rawSlicerActual !== undefined) {
    if (typeof rawSlicerActual === 'number') {
      const actualGrams = validateNonNegativeFinite(rawSlicerActual, prefix);
      normalizedRecord = { actualGrams: r6(actualGrams) };
    } else if (isRecord(rawSlicerActual)) {
      const rec = rawSlicerActual as SlicerActualUsage;
      const actualGrams = validateNonNegativeFinite(rec.actualGrams, `${prefix}.actualGrams`);
      const slicerName = rec.slicerName !== undefined
        ? validateNonEmptyString(rec.slicerName, `${prefix}.slicerName`, 'PRINT_COST_INVALID_INPUT')
        : undefined;
      const profileName = rec.profileName !== undefined
        ? validateNonEmptyString(rec.profileName, `${prefix}.profileName`, 'PRINT_COST_INVALID_INPUT')
        : undefined;
      const recordedAt = rec.recordedAt !== undefined
        ? validateNonEmptyString(rec.recordedAt, `${prefix}.recordedAt`, 'PRINT_COST_INVALID_INPUT')
        : undefined;
      const sourceNote = rec.sourceNote !== undefined
        ? validateNonEmptyString(rec.sourceNote, `${prefix}.sourceNote`, 'PRINT_COST_INVALID_INPUT')
        : undefined;
      normalizedRecord = {
        actualGrams: r6(actualGrams),
        ...(slicerName ? { slicerName } : {}),
        ...(profileName ? { profileName } : {}),
        ...(recordedAt ? { recordedAt } : {}),
        ...(sourceNote ? { sourceNote } : {}),
      };
    } else {
      throw refusal('PRINT_COST_INVALID_INPUT', `${prefix} must be a finite number >= 0 or a SlicerActualUsage object.`);
    }
  }
  if (rawActualGrams !== undefined) {
    const g = validateNonNegativeFinite(rawActualGrams, `${prefix}.actualGrams`);
    if (normalizedRecord && Math.abs(normalizedRecord.actualGrams - g) > 1e-6) {
      throw refusal('PRINT_COST_INVALID_INPUT', `${prefix}: conflicting actualGrams (${g}) and slicerActual.actualGrams (${normalizedRecord.actualGrams}).`);
    }
    if (!normalizedRecord) {
      normalizedRecord = { actualGrams: r6(g) };
    }
  }
  return normalizedRecord;
}

/**
 * Normalize and strictly validate a material unit price table.
 * Rejects negative/NaN/Infinity prices, conflicting per-kg vs per-gram prices,
 * missing/invalid currency, source, asOfDate, or duplicate normalized material IDs.
 */
export function normalizeMaterialPriceTable(
  input: MaterialPriceTableInput | undefined,
): Map<string, ResolvedMaterialUnitPrice> {
  const map = new Map<string, ResolvedMaterialUnitPrice>();
  if (input === undefined) return map;

  const entries: { rawId: string; item: MaterialUnitPriceInput; field: string }[] = [];
  if (Array.isArray(input)) {
    input.forEach((item, idx) => {
      assertRecord(item, `materialPrices[${idx}] must be an object.`, 'PRINT_COST_INVALID_PRICE');
      const rawId = validateNonEmptyString(item.materialId, `materialPrices[${idx}].materialId`, 'PRINT_COST_INVALID_PRICE');
      entries.push({ rawId, item, field: `materialPrices[${idx}]` });
    });
  } else if (isRecord(input)) {
    for (const [key, item] of Object.entries(input as Readonly<Record<string, MaterialUnitPriceInput>>)) {
      assertRecord(item, `materialPrices["${key}"] must be an object.`, 'PRINT_COST_INVALID_PRICE');
      const trimmedKey = validateNonEmptyString(key, `materialPrices key`, 'PRINT_COST_INVALID_PRICE');
      if (item.materialId !== undefined) {
        const declared = validateNonEmptyString(item.materialId, `materialPrices["${key}"].materialId`, 'PRINT_COST_INVALID_PRICE');
        if (normalizeId(declared) !== normalizeId(trimmedKey)) {
          throw refusal('PRINT_COST_INVALID_PRICE', `materialPrices["${key}"].materialId ("${declared}") does not match key "${key}".`);
        }
      }
      entries.push({ rawId: trimmedKey, item, field: `materialPrices["${key}"]` });
    }
  } else {
    throw refusal('PRINT_COST_INVALID_PRICE', 'materialPrices must be a record or array of MaterialUnitPriceInput.');
  }

  for (const { rawId, item, field } of entries) {
    const key = normalizeId(rawId);
    if (map.has(key)) {
      throw refusal('PRINT_COST_INVALID_PRICE', `${field}: duplicate material price entry for "${rawId}".`, { materialId: rawId });
    }
    const hasKg = item.pricePerKg !== undefined;
    const hasGram = item.pricePerGram !== undefined;
    if (!hasKg && !hasGram) {
      throw refusal('PRINT_COST_INVALID_PRICE', `${field}: must specify pricePerKg or pricePerGram.`, { materialId: rawId });
    }
    const kg = hasKg ? validateNonNegativeFinite(item.pricePerKg, `${field}.pricePerKg`, 'PRINT_COST_INVALID_PRICE') : undefined;
    const gram = hasGram ? validateNonNegativeFinite(item.pricePerGram, `${field}.pricePerGram`, 'PRINT_COST_INVALID_PRICE') : undefined;
    if (kg !== undefined && gram !== undefined) {
      const expectedKg = gram * 1000;
      const tol = Math.max(1e-9, Math.abs(kg) * 1e-9);
      if (Math.abs(kg - expectedKg) > tol) {
        throw refusal('PRINT_COST_INVALID_PRICE', `${field}: conflicting pricePerKg (${kg}) and pricePerGram (${gram}; expected ${expectedKg}/kg).`, { materialId: rawId, pricePerKg: kg, pricePerGram: gram });
      }
    }
    const pricePerKg = kg !== undefined ? kg : gram! * 1000;
    const pricePerGram = gram !== undefined ? gram : kg! / 1000;
    const currency = validateCurrency(item.currency, `${field}.currency`);
    const source = validateNonEmptyString(item.source, `${field}.source`, 'PRINT_COST_INVALID_PRICE');
    const asOfDate = validateIsoDate(item.asOfDate, `${field}.asOfDate`);

    map.set(key, {
      materialId: rawId.trim(),
      pricePerKg: r6(pricePerKg),
      pricePerGram,
      currency,
      source,
      asOfDate,
    });
  }
  return map;
}

function formatPct(ratio: number): string {
  return `${Number((ratio * 100).toFixed(2))}%`;
}

function formatAssumptionSummary(
  source: MaterialUsageSource,
  assumptions: ResolvedPrintMaterialAssumptions,
  slicerActual: SlicerActualUsage | null,
): string {
  const parts: string[] = [];
  if (source === 'slicer_actual' && slicerActual) {
    const label = [slicerActual.slicerName, slicerActual.profileName].filter(Boolean).join(' / ');
    parts.push(`slicer actual ${slicerActual.actualGrams}g${label ? ` (${label})` : ''}`);
  }
  parts.push(`infill ${formatPct(assumptions.infillRatio)}`);
  parts.push(`wall ${assumptions.wallThicknessMm}mm`);
  parts.push(
    assumptions.includeSupports
      ? `supports yes (+${formatPct(assumptions.supportOverheadRatio)})`
      : 'supports no',
  );
  if (assumptions.materialDensityGPerCm3 !== null) {
    parts.push(`density ${assumptions.materialDensityGPerCm3}g/cm³`);
  }
  return parts.join(', ');
}

function resolveDensity(
  materialId: string | null,
  explicitDensity: number | undefined,
  defaultDensity: number | undefined,
  densityTable: ReadonlyMap<string, number>,
): { density: number | null; source: PrintDensitySource } {
  if (explicitDensity !== undefined) {
    return { density: explicitDensity, source: 'explicit_override' };
  }
  if (materialId !== null) {
    const norm = normalizeId(materialId);
    const fromTable = densityTable.get(norm);
    if (fromTable !== undefined) {
      return { density: fromTable, source: 'material_density_table' };
    }
    const builtin = materialData(materialId) ?? materialData(norm);
    if (builtin && Number.isFinite(builtin.density) && builtin.density > 0) {
      return { density: builtin.density, source: 'builtin_material' };
    }
  }
  if (defaultDensity !== undefined) {
    return { density: defaultDensity, source: 'default_override' };
  }
  return { density: null, source: 'slicer_actual_only' };
}

function computeShellAndCoreVolumes(
  volumeMm3: number,
  surfaceAreaMm2: number | null,
  wallThicknessMm: number,
): { shellVolumeMm3: number; coreVolumeMm3: number; method: ShellVolumeMethod } {
  if (volumeMm3 === 0) {
    return { shellVolumeMm3: 0, coreVolumeMm3: 0, method: 'zero_volume' };
  }
  if (surfaceAreaMm2 !== null && surfaceAreaMm2 > 0) {
    // Hydraulic half-thickness r_h = 3V / A (exact for cubes of side L -> L/2 and spheres of radius R -> R).
    const rHydraulic = (3 * volumeMm3) / surfaceAreaMm2;
    const coreFraction = wallThicknessMm >= rHydraulic ? 0 : Math.pow(1 - wallThicknessMm / rHydraulic, 3);
    const coreVolumeMm3 = volumeMm3 * coreFraction;
    const shellVolumeMm3 = volumeMm3 - coreVolumeMm3;
    return { shellVolumeMm3, coreVolumeMm3, method: 'surface_area_hydraulic' };
  }
  // Sphere-equivalent characteristic radius r_eq = (3V / (4π))^(1/3).
  const rEq = Math.cbrt((3 * volumeMm3) / (4 * Math.PI));
  const coreFraction = wallThicknessMm >= rEq ? 0 : Math.pow(1 - wallThicknessMm / rEq, 3);
  const coreVolumeMm3 = volumeMm3 * coreFraction;
  const shellVolumeMm3 = volumeMm3 - coreVolumeMm3;
  return { shellVolumeMm3, coreVolumeMm3, method: 'equivalent_sphere' };
}

/**
 * Estimate 3D-printed part material usage (g) from solid volume (mm³) and explicit print assumptions,
 * or apply an external slicer actual override (`source: 'slicer_actual'`) while preserving full provenance.
 */
export function estimatePrintedPartMaterialUsage(
  input: EstimatePrintedPartMaterialUsageInput,
  internalDefaults?: {
    readonly defaultDensityGPerCm3?: number;
    readonly densityTable?: ReadonlyMap<string, number>;
  },
): PrintedPartMaterialUsage {
  assertRecord(input, 'estimatePrintedPartMaterialUsage input must be an object.');
  const volumeMm3 = validateNonNegativeFinite(input.volumeMm3, 'volumeMm3');
  let surfaceAreaMm2: number | null = null;
  if (input.surfaceAreaMm2 !== undefined) {
    const area = validateNonNegativeFinite(input.surfaceAreaMm2, 'surfaceAreaMm2');
    if (volumeMm3 > 0 && area === 0) {
      throw refusal('PRINT_COST_INVALID_INPUT', 'surfaceAreaMm2 cannot be 0 when volumeMm3 > 0.', { volumeMm3, surfaceAreaMm2: area });
    }
    surfaceAreaMm2 = area;
  }

  const patch = validateAssumptionsPatch(input.assumptions, 'assumptions');
  const densityTable = internalDefaults?.densityTable ?? validateDensityTable(input.materialDensities);
  const slicerActual = normalizeSlicerActual(input.actualGrams, input.slicerActual, 'slicerActual');

  const infillRatio = patch.infillRatio ?? DEFAULT_PRINT_MATERIAL_ASSUMPTIONS.infillRatio;
  const wallThicknessMm = patch.wallThicknessMm ?? DEFAULT_PRINT_MATERIAL_ASSUMPTIONS.wallThicknessMm;
  const includeSupports = patch.includeSupports ?? DEFAULT_PRINT_MATERIAL_ASSUMPTIONS.includeSupports;
  const supportOverheadRatio = includeSupports
    ? (patch.supportOverheadRatio ?? DEFAULT_PRINT_MATERIAL_ASSUMPTIONS.supportOverheadRatioWhenEnabled)
    : 0;

  const materialId = typeof input.materialId === 'string' && input.materialId.trim().length > 0
    ? input.materialId.trim()
    : null;

  const { density, source: densitySource } = resolveDensity(
    materialId,
    patch.materialDensityGPerCm3,
    internalDefaults?.defaultDensityGPerCm3,
    densityTable,
  );

  if (density === null && slicerActual === null) {
    throw refusal(
      'PRINT_COST_DENSITY_MISSING',
      materialId
        ? `Cannot estimate material usage for "${materialId}": unknown material density. Provide assumptions.materialDensityGPerCm3 or materialDensities["${materialId}"].`
        : 'Cannot estimate material usage: no materialId or explicit materialDensityGPerCm3 provided.',
      { materialId },
    );
  }

  const { shellVolumeMm3, coreVolumeMm3, method } = computeShellAndCoreVolumes(
    volumeMm3,
    surfaceAreaMm2,
    wallThicknessMm,
  );
  const effectivePartVolumeMm3 = shellVolumeMm3 + coreVolumeMm3 * infillRatio;
  const supportVolumeMm3 = includeSupports ? effectivePartVolumeMm3 * supportOverheadRatio : 0;
  const totalMaterialVolumeMm3 = effectivePartVolumeMm3 + supportVolumeMm3;

  const estimatedMassGrams = density !== null ? r6(totalMaterialVolumeMm3 * density * 1e-3) : null;
  const actualMassGrams = slicerActual !== null ? slicerActual.actualGrams : null;
  const source: MaterialUsageSource = slicerActual !== null ? 'slicer_actual' : 'estimated';
  const massGrams = source === 'slicer_actual' ? actualMassGrams! : estimatedMassGrams!;
  const actualVsEstimatedDeltaGrams = actualMassGrams !== null && estimatedMassGrams !== null
    ? r6(actualMassGrams - estimatedMassGrams)
    : null;

  const resolvedAssumptions: ResolvedPrintMaterialAssumptions = {
    infillRatio: r6(infillRatio),
    wallThicknessMm: r6(wallThicknessMm),
    includeSupports,
    supportOverheadRatio: r6(supportOverheadRatio),
    materialDensityGPerCm3: density !== null ? r6(density) : null,
    densitySource,
    shellVolumeMethod: method,
    solidVolumeMm3: r6(volumeMm3),
    surfaceAreaMm2: surfaceAreaMm2 !== null ? r6(surfaceAreaMm2) : null,
    shellVolumeMm3: r6(shellVolumeMm3),
    coreVolumeMm3: r6(coreVolumeMm3),
    effectivePartVolumeMm3: r6(effectivePartVolumeMm3),
    supportVolumeMm3: r6(supportVolumeMm3),
    totalMaterialVolumeMm3: r6(totalMaterialVolumeMm3),
  };

  return {
    massGrams,
    estimatedMassGrams,
    actualMassGrams,
    actualVsEstimatedDeltaGrams,
    source,
    slicerActual,
    materialId,
    assumptions: resolvedAssumptions,
    assumptionSummary: formatAssumptionSummary(source, resolvedAssumptions, slicerActual),
  };
}

// --- BOM geometry collection & per-line override lookup ---

function meshTriangleVolumeAndArea(positions: ArrayLike<number>, indices: ArrayLike<number>): { volumeMm3: number; surfaceAreaMm2: number } {
  let signedVol6 = 0;
  let area2 = 0;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const ia = indices[i] * 3;
    const ib = indices[i + 1] * 3;
    const ic = indices[i + 2] * 3;
    const ax = positions[ia], ay = positions[ia + 1], az = positions[ia + 2];
    const bx = positions[ib], by = positions[ib + 1], bz = positions[ib + 2];
    const cx = positions[ic], cy = positions[ic + 1], cz = positions[ic + 2];
    signedVol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    area2 += Math.hypot(nx, ny, nz);
  }
  return {
    volumeMm3: Math.abs(signedVol6) / 6,
    surfaceAreaMm2: area2 / 2,
  };
}

function measureBodies(bodies: readonly BodyResult[], scope: string): BomPartGeometryMeasure {
  let totalVolume = 0;
  let totalArea = 0;
  let allHaveArea = bodies.length > 0;
  for (const b of bodies) {
    if (typeof b.volume === 'number' && Number.isFinite(b.volume) && b.volume >= 0) {
      totalVolume += b.volume;
      if (typeof b.area === 'number' && Number.isFinite(b.area) && b.area >= 0) {
        totalArea += b.area;
      } else {
        allHaveArea = false;
      }
    } else if (b.mesh && b.mesh.positions.length >= 9 && b.mesh.indices.length >= 3) {
      const m = meshTriangleVolumeAndArea(b.mesh.positions, b.mesh.indices);
      totalVolume += m.volumeMm3;
      totalArea += m.surfaceAreaMm2;
    } else {
      throw refusal('PRINT_COST_INVALID_INPUT', `Body "${b.key}" in ${scope} has no measurable solid volume.`);
    }
  }
  return {
    volumeMm3: r6(totalVolume),
    ...(allHaveArea && totalArea > 0 ? { surfaceAreaMm2: r6(totalArea) } : {}),
  };
}

function collectOccurrenceMeasures(
  doc: StudioDoc,
  read: (d: StudioDoc) => EvalResult | null,
): Map<string, BomPartGeometryMeasure> {
  const measures = new Map<string, BomPartGeometryMeasure>();
  const baseBodies = bomBodies(read(doc), 'base');
  const baseMade = madeBodies(doc.nodes, baseBodies);
  measures.set('base', measureBodies(baseMade, 'base'));
  for (const b of baseMade) {
    measures.set(`base:${b.key}`, measureBodies([b], `base:${b.key}`));
  }

  const visit = (instances: readonly PartInstance[] | undefined, container: StudioDoc, prefix: string): void => {
    for (const inst of instances ?? []) {
      if (inst.hidden && prefix) continue;
      const id = prefix ? `${prefix}/${inst.id}` : inst.id;
      const effectiveDoc = cutDocOf(inst, container);
      const bodies = bomBodies(read(effectiveDoc), `base/${id}`, effectiveDoc !== inst.doc ? 'cut' : 'original');
      const made = madeBodies(effectiveDoc.nodes, bodies);
      measures.set(id, measureBodies(made, `base/${id}`));
      if (inst.doc.instances?.length) {
        visit(inst.doc.instances, inst.doc, id);
      }
    }
  };
  visit(doc.instances, doc, '');
  return measures;
}

function resolveLineOverride<T>(
  line: BomLine,
  table: ReadonlyMap<string, T>,
  tableName: string,
  areEqual: (a: T, b: T) => boolean,
): T | undefined {
  if (table.size === 0) return undefined;

  // 1. Check occurrence IDs in `line.parts`.
  const matchedParts: { id: string; value: T }[] = [];
  for (const partId of line.parts) {
    const val = table.get(partId);
    if (val !== undefined) matchedParts.push({ id: partId, value: val });
  }
  if (matchedParts.length > 0) {
    if (matchedParts.length !== line.parts.length) {
      throw refusal(
        'PRINT_COST_INVALID_INPUT',
        `Grouped BOM line "${line.item}" merges occurrences [${line.parts.join(', ')}], but ${tableName} only matched [${matchedParts.map(m => m.id).join(', ')}]. Provide matching overrides for all grouped occurrences or key by item name "${line.item}".`,
        { item: line.item, parts: line.parts, matched: matchedParts.map(m => m.id), tableName },
      );
    }
    const first = matchedParts[0].value;
    for (let i = 1; i < matchedParts.length; i++) {
      if (!areEqual(first, matchedParts[i].value)) {
        throw refusal(
          'PRINT_COST_INVALID_INPUT',
          `Grouped BOM line "${line.item}" has conflicting ${tableName} entries across merged occurrences [${line.parts.join(', ')}].`,
          { item: line.item, parts: line.parts, tableName },
        );
      }
    }
    return first;
  }

  // 2. Fallback to line-level keys: partNumber -> componentId -> item name.
  const candidates = [line.partNumber, line.componentId, line.item].filter((k): k is string => typeof k === 'string' && k.length > 0);
  for (const key of candidates) {
    const val = table.get(key);
    if (val !== undefined) return val;
  }
  return undefined;
}

function isAdditiveMaterial(materialId: string | null): boolean {
  if (!materialId) return false;
  const data = materialData(materialId) ?? materialData(normalizeId(materialId));
  if (!data?.processes) return false;
  return data.processes.some(p => ADDITIVE_PROCESSES.has(p));
}

function resolveLineGeometry(
  line: BomLine,
  geometryByKey: ReadonlyMap<string, BomPartGeometryMeasure>,
): BomPartGeometryMeasure {
  if (line.plate) {
    return {
      volumeMm3: validateNonNegativeFinite(line.plate.volume, `line "${line.item}".plate.volume`),
      ...(line.plate.area > 0 ? { surfaceAreaMm2: validateNonNegativeFinite(line.plate.area, `line "${line.item}".plate.area`) } : {}),
    };
  }
  // Base frame member lines list multiple pieces (`base:k1`, `base:k2`, ...) for qty = pieces.length -> per-unit is average/first piece.
  if (line.member && line.parts.length > 0) {
    const first = geometryByKey.get(line.parts[0]);
    if (first) return first;
  }
  const matchedGeos: { id: string; geo: BomPartGeometryMeasure }[] = [];
  for (const partId of line.parts) {
    const found = geometryByKey.get(partId);
    if (found) matchedGeos.push({ id: partId, geo: found });
  }
  if (matchedGeos.length > 0) {
    const first = matchedGeos[0].geo;
    for (let i = 1; i < matchedGeos.length; i++) {
      const other = matchedGeos[i].geo;
      if (Math.abs(first.volumeMm3 - other.volumeMm3) > 1e-3) {
        throw refusal(
          'PRINT_COST_INVALID_INPUT',
          `Grouped BOM line "${line.item}" has conflicting solid volumes across occurrences (${matchedGeos[0].id}: ${first.volumeMm3} mm³ vs ${matchedGeos[i].id}: ${other.volumeMm3} mm³).`,
          { item: line.item, parts: line.parts },
        );
      }
    }
    return first;
  }
  const byKeys = [line.partNumber, line.componentId, line.item].filter((k): k is string => typeof k === 'string' && k.length > 0);
  for (const key of byKeys) {
    const found = geometryByKey.get(key);
    if (found) return found;
  }
  throw refusal(
    'PRINT_COST_INVALID_INPUT',
    `No solid geometry volume found for BOM fabrication line "${line.item}" (parts: [${line.parts.join(', ')}]).`,
    { item: line.item, parts: line.parts },
  );
}

/**
 * Attach printed-part material usage, explicit assumptions, slicer-actual provenance,
 * and unit-priced material costs onto an existing `BomPanelData` given per-part solid volumes.
 */
export function attachPrintMaterialCostsToBom(
  panelData: BomPanelData,
  geometryByPart: Readonly<Record<string, BomPartGeometryMeasure>> | ReadonlyMap<string, BomPartGeometryMeasure>,
  options: BomPrintMaterialCostOptions = {},
): BomPrintMaterialCostReport {
  if (!isRecord(panelData) || !panelData.bom || !Array.isArray(panelData.bom.lines)) {
    throw refusal('PRINT_COST_INVALID_INPUT', 'panelData must be a valid BomPanelData object.');
  }
  assertRecord(options, 'options must be an object.');

  const processScope = options.processScope ?? 'all_made';
  if (processScope !== 'all_made' && processScope !== 'additive_only') {
    throw refusal('PRINT_COST_INVALID_INPUT', `processScope must be "all_made" or "additive_only" (got ${String(processScope)}).`);
  }
  const targetCurrency = options.targetCurrency !== undefined
    ? validateCurrency(options.targetCurrency, 'options.targetCurrency')
    : null;

  // Eagerly validate ALL supplied configuration tables upfront.
  const priceMap = normalizeMaterialPriceTable(options.materialPrices);
  const densityTable = validateDensityTable(options.materialDensities);
  const defaultPatch = validateAssumptionsPatch(options.defaultAssumptions, 'defaultAssumptions');

  const partAssumptionsMap = new Map<string, ReturnType<typeof validateAssumptionsPatch>>();
  if (options.partAssumptions !== undefined) {
    assertRecord(options.partAssumptions, 'partAssumptions must be an object.');
    for (const [key, patch] of Object.entries(options.partAssumptions)) {
      partAssumptionsMap.set(key, validateAssumptionsPatch(patch, `partAssumptions["${key}"]`));
    }
  }

  const slicerActualsMap = new Map<string, SlicerActualUsage>();
  if (options.slicerActuals !== undefined) {
    assertRecord(options.slicerActuals, 'slicerActuals must be an object.');
    for (const [key, raw] of Object.entries(options.slicerActuals)) {
      const normalized = normalizeSlicerActual(undefined, raw, `slicerActuals["${key}"]`);
      if (normalized) slicerActualsMap.set(key, normalized);
    }
  }

  // Normalize geometry map and validate all provided geometry measures.
  const geoMap = new Map<string, BomPartGeometryMeasure>();
  const rawGeoEntries: [string, BomPartGeometryMeasure][] = geometryByPart instanceof Map
    ? [...geometryByPart.entries()]
    : isRecord(geometryByPart)
      ? Object.entries(geometryByPart as Readonly<Record<string, BomPartGeometryMeasure>>)
      : (() => { throw refusal('PRINT_COST_INVALID_INPUT', 'geometryByPart must be a Map or plain object.'); })();
  for (const [k, m] of rawGeoEntries) {
    assertRecord(m, `geometryByPart["${k}"] must be an object.`);
    const vol = validateNonNegativeFinite(m.volumeMm3, `geometryByPart["${k}"].volumeMm3`);
    const area = m.surfaceAreaMm2 !== undefined
      ? validateNonNegativeFinite(m.surfaceAreaMm2, `geometryByPart["${k}"].surfaceAreaMm2`)
      : undefined;
    if (vol > 0 && area === 0) {
      throw refusal('PRINT_COST_INVALID_INPUT', `geometryByPart["${k}"].surfaceAreaMm2 cannot be 0 when volumeMm3 > 0.`);
    }
    geoMap.set(k, { volumeMm3: vol, ...(area !== undefined ? { surfaceAreaMm2: area } : {}) });
  }

  const resolvedDefaultInfill = defaultPatch.infillRatio ?? DEFAULT_PRINT_MATERIAL_ASSUMPTIONS.infillRatio;
  const resolvedDefaultWall = defaultPatch.wallThicknessMm ?? DEFAULT_PRINT_MATERIAL_ASSUMPTIONS.wallThicknessMm;
  const resolvedDefaultSupports = defaultPatch.includeSupports ?? DEFAULT_PRINT_MATERIAL_ASSUMPTIONS.includeSupports;
  const resolvedDefaultSupportRatio = resolvedDefaultSupports
    ? (defaultPatch.supportOverheadRatio ?? DEFAULT_PRINT_MATERIAL_ASSUMPTIONS.supportOverheadRatioWhenEnabled)
    : 0;

  const enrichedLines: BomPrintMaterialLine[] = [];
  const unpricedParts: UnpricedPrintMaterialPart[] = [];
  let activeCurrency: string | null = targetCurrency;
  let subtotalSum = 0;
  let boughtLineCount = 0;
  let printedLineCount = 0;
  let printedTotalQty = 0;
  let pricedLineCount = 0;
  let pricedTotalQty = 0;
  let unpricedLineCount = 0;
  let unpricedTotalQty = 0;
  let totalMaterialGrams = 0;
  let totalPricedMaterialGrams = 0;
  let totalUnpricedMaterialGrams = 0;
  let totalEstimatedGrams = 0;
  let totalSlicerActualGrams = 0;
  let estimatedLineCount = 0;
  let slicerActualLineCount = 0;

  for (const [index, line] of panelData.bom.lines.entries()) {
    const itemNo = index + 1;
    if (!Number.isInteger(line.qty) || line.qty < 1) {
      throw refusal('PRINT_COST_INVALID_INPUT', `BOM line ${itemNo} ("${line.item}") has invalid qty ${String(line.qty)}; must be an integer >= 1.`, { itemNo, item: line.item, qty: line.qty });
    }

    const baseEmpty = {
      ...line,
      itemNo,
      usage: null,
      usageSource: null,
      unitMassGrams: null,
      totalMassGrams: null,
      pricingStatus: 'not_applicable' as const,
      unitPrice: null,
      unitMaterialCost: null,
      totalMaterialCost: null,
      currency: null,
      assumptionSummary: null,
      unpricedReason: null,
    };

    if (isBoughtLine(line)) {
      boughtLineCount++;
      enrichedLines.push({ ...baseEmpty, lineKind: 'bought' });
      continue;
    }

    if (line.assembly) {
      // Sub-assembly container row: children lines carry individual leaf parts; avoid double-counting.
      const ownGeo = line.parts.length > 0 ? geoMap.get(line.parts[0]) : undefined;
      if (!ownGeo || ownGeo.volumeMm3 === 0) {
        enrichedLines.push({ ...baseEmpty, lineKind: 'assembly' });
        continue;
      }
    }

    const partPatch = resolveLineOverride(
      line,
      partAssumptionsMap,
      'partAssumptions',
      (a, b) => JSON.stringify(a) === JSON.stringify(b),
    );
    const slicerActual = resolveLineOverride(
      line,
      slicerActualsMap,
      'slicerActuals',
      (a, b) => JSON.stringify(a) === JSON.stringify(b),
    );

    if (processScope === 'additive_only' && !isAdditiveMaterial(line.material) && !partPatch && !slicerActual) {
      enrichedLines.push({ ...baseEmpty, lineKind: 'non_printed_fabrication' });
      continue;
    }

    const geo = resolveLineGeometry(line, geoMap);
    const mergedIncludeSupports = partPatch?.includeSupports ?? resolvedDefaultSupports;
    const mergedSupportRatio = mergedIncludeSupports
      ? (partPatch?.supportOverheadRatio ?? defaultPatch.supportOverheadRatio ?? DEFAULT_PRINT_MATERIAL_ASSUMPTIONS.supportOverheadRatioWhenEnabled)
      : 0;

    const usage = estimatePrintedPartMaterialUsage(
      {
        volumeMm3: geo.volumeMm3,
        ...(geo.surfaceAreaMm2 !== undefined ? { surfaceAreaMm2: geo.surfaceAreaMm2 } : {}),
        materialId: line.material,
        assumptions: {
          infillRatio: partPatch?.infillRatio ?? resolvedDefaultInfill,
          wallThicknessMm: partPatch?.wallThicknessMm ?? resolvedDefaultWall,
          includeSupports: mergedIncludeSupports,
          supportOverheadRatio: mergedSupportRatio,
          ...(partPatch?.materialDensityGPerCm3 !== undefined
            ? { materialDensityGPerCm3: partPatch.materialDensityGPerCm3 }
            : {}),
        },
        ...(slicerActual ? { slicerActual } : {}),
      },
      {
        defaultDensityGPerCm3: defaultPatch.materialDensityGPerCm3,
        densityTable,
      },
    );

    const unitMassGrams = usage.massGrams;
    const totalMassGrams = r6(unitMassGrams * line.qty);
    printedLineCount++;
    printedTotalQty += line.qty;
    totalMaterialGrams += totalMassGrams;
    if (usage.source === 'slicer_actual') {
      slicerActualLineCount++;
      totalSlicerActualGrams += totalMassGrams;
    } else {
      estimatedLineCount++;
      totalEstimatedGrams += totalMassGrams;
    }

    const materialKey = line.material ? normalizeId(line.material) : null;
    const unitPrice = materialKey ? (priceMap.get(materialKey) ?? null) : null;

    if (unitPrice !== null) {
      if (activeCurrency !== null && activeCurrency !== unitPrice.currency) {
        throw refusal(
          'PRINT_COST_CURRENCY_MISMATCH',
          `Cannot sum fabrication material costs across mixed currencies: expected "${activeCurrency}" but BOM line ${itemNo} ("${line.item}", material "${line.material}") is priced in "${unitPrice.currency}".`,
          { expectedCurrency: activeCurrency, actualCurrency: unitPrice.currency, itemNo, item: line.item, materialId: line.material },
        );
      }
      activeCurrency = unitPrice.currency;
      const unitMaterialCost = r6(unitMassGrams * unitPrice.pricePerGram);
      const totalMaterialCost = r6(totalMassGrams * unitPrice.pricePerGram);
      subtotalSum += totalMaterialCost;
      pricedLineCount++;
      pricedTotalQty += line.qty;
      totalPricedMaterialGrams += totalMassGrams;

      enrichedLines.push({
        ...line,
        itemNo,
        lineKind: 'printed_fabrication',
        usage,
        usageSource: usage.source,
        unitMassGrams,
        totalMassGrams,
        pricingStatus: 'priced',
        unitPrice,
        unitMaterialCost,
        totalMaterialCost,
        currency: unitPrice.currency,
        assumptionSummary: usage.assumptionSummary,
        unpricedReason: null,
      });
    } else {
      const reason = line.material === null
        ? 'Part has no assigned material ID; cannot look up unit price.'
        : `No unit price declared for material "${line.material}".`;
      unpricedLineCount++;
      unpricedTotalQty += line.qty;
      totalUnpricedMaterialGrams += totalMassGrams;

      unpricedParts.push({
        itemNo,
        item: line.item,
        parts: [...line.parts],
        qty: line.qty,
        materialId: line.material,
        usageSource: usage.source,
        unitMassGrams,
        totalMassGrams,
        assumptionSummary: usage.assumptionSummary,
        reason,
      });

      enrichedLines.push({
        ...line,
        itemNo,
        lineKind: 'printed_fabrication',
        usage,
        usageSource: usage.source,
        unitMassGrams,
        totalMassGrams,
        pricingStatus: 'unpriced',
        unitPrice: null,
        unitMaterialCost: null,
        totalMaterialCost: null,
        currency: null,
        assumptionSummary: usage.assumptionSummary,
        unpricedReason: reason,
      });
    }
  }

  const summary: BomPrintMaterialCostSummary = {
    fabricationMaterialSubtotal: pricedLineCount > 0 ? r6(subtotalSum) : null,
    currency: pricedLineCount > 0 ? activeCurrency : null,
    hasUnpricedParts: unpricedLineCount > 0,
    subtotalComplete: printedLineCount > 0 && unpricedLineCount === 0,
    printedLineCount,
    printedTotalQty,
    boughtLineCount,
    pricedLineCount,
    pricedTotalQty,
    unpricedLineCount,
    unpricedTotalQty,
    totalMaterialGrams: r6(totalMaterialGrams),
    totalPricedMaterialGrams: r6(totalPricedMaterialGrams),
    totalUnpricedMaterialGrams: r6(totalUnpricedMaterialGrams),
    totalEstimatedGrams: r6(totalEstimatedGrams),
    totalSlicerActualGrams: r6(totalSlicerActualGrams),
    estimatedLineCount,
    slicerActualLineCount,
  };

  const bom: BomWithPrintMaterialCosts = {
    ...panelData.bom,
    lines: enrichedLines,
    printMaterialSummary: summary,
    unpricedParts,
  };

  return {
    bom,
    lines: enrichedLines,
    fabricationLines: enrichedLines.filter(l => l.lineKind === 'printed_fabrication'),
    boughtLines: enrichedLines.filter(l => l.lineKind === 'bought'),
    unpricedParts,
    summary,
    priceTable: [...priceMap.values()],
    defaultAssumptions: {
      infillRatio: r6(resolvedDefaultInfill),
      wallThicknessMm: r6(resolvedDefaultWall),
      includeSupports: resolvedDefaultSupports,
      supportOverheadRatio: r6(resolvedDefaultSupportRatio),
    },
    made: panelData.made,
  };
}

/**
 * Synchronous end-to-end BOM + printed-part material cost computation directly from a `StudioDoc`.
 */
export function computeBomPrintMaterialCostsOf(
  doc: StudioDoc,
  evaluate: (doc: StudioDoc) => EvalResult | null,
  options: BomPrintMaterialCostOptions = {},
  name = 'this part',
): BomPrintMaterialCostReport {
  const resolved = resolveShopTree(doc);
  const read = cacheBomEvaluation(evaluate);
  const panelData = bomPanelDataOf(resolved, read, name);
  const measures = collectOccurrenceMeasures(resolved, read);
  return attachPrintMaterialCostsToBom(panelData, measures, options);
}

/**
 * Async end-to-end BOM + printed-part material cost computation directly from a `StudioDoc`.
 */
export async function computeBomPrintMaterialCosts(
  doc: StudioDoc,
  evaluate: Evaluate,
  options: BomPrintMaterialCostOptions = {},
  name = 'this part',
): Promise<BomPrintMaterialCostReport> {
  const resolved = resolveShopTree(doc);
  const results = await evaluateTree(resolved, evaluate);
  return computeBomPrintMaterialCostsOf(resolved, d => results.get(d) ?? null, options, name);
}

const sizeCell = (l: BomLine) => (l.lumps ? `${l.size ? `${l.size}; ` : ''}${l.lumps} lumps` : l.size ?? '');

/**
 * Export purchase list + fabrication material usage, cost, provenance, and assumption summary as CSV.
 * Uses `purchaseCell` formula-injection escaping on every cell.
 * Unpriced rows emit `'unpriced'` with empty cost cells (never `0`).
 */
export function purchaseCsvWithPrintMaterialCosts(
  report: BomPrintMaterialCostReport,
  options: BomPrintMaterialCsvOptions = {},
): string {
  const includeBought = options.includeBought !== false;
  const includeMade = options.includeMade !== false;

  const rows: (string | number | null)[][] = [[
    'item no.',
    'item',
    'qty',
    'kind',
    'size',
    'row',
    'catalogue',
    'source',
    'estimate',
    'material',
    'usage source',
    'unit mass (g)',
    'total mass (g)',
    'pricing status',
    'currency',
    'unit material cost',
    'total material cost',
    'price source',
    'price as-of date',
    'assumption summary',
  ]];

  if (includeBought) {
    // Preserve the same nested bought-item quantity merge as `purchaseCsv`.
    const bought = new Map<string, (string | number | null)[]>();
    const nestedKey = new Set<string>();
    for (const l of report.lines) {
      if (l.lineKind !== 'bought') continue;
      const row: (string | number | null)[] = [
        l.itemNo,
        l.item,
        l.qty,
        l.kind ?? 'part',
        sizeCell(l),
        l.row ?? '',
        l.catalogue ?? '',
        l.source ?? '',
        l.estimate ? 'estimate' : '',
        l.material ?? '',
        '',
        '',
        '',
        'not_applicable',
        '',
        '',
        '',
        '',
        '',
        '',
      ];
      const key = JSON.stringify([row[1], row[3], row[4], row[5], row[6], row[7], row[8]]);
      const same = bought.get(key);
      if (same && (l.level || nestedKey.has(key))) {
        same[2] = (same[2] as number) + l.qty;
      } else {
        if (l.level) nestedKey.add(key);
        bought.set(same ? `${key}#${l.itemNo}` : key, row);
      }
    }
    for (const row of bought.values()) rows.push(row);
  }

  if (includeMade) {
    for (const l of report.lines) {
      if (l.lineKind === 'bought') continue;
      const kind = l.assembly ? 'assembly' : l.plate ? l.plate.kind : 'part';
      rows.push([
        l.itemNo,
        l.item,
        l.qty,
        kind,
        sizeCell(l),
        '',
        '',
        '',
        l.usageSource === 'estimated' ? 'estimate' : '',
        l.material ?? '',
        l.usageSource ?? '',
        l.unitMassGrams ?? '',
        l.totalMassGrams ?? '',
        l.pricingStatus,
        l.currency ?? '',
        l.unitMaterialCost ?? '',
        l.totalMaterialCost ?? '',
        l.unitPrice?.source ?? '',
        l.unitPrice?.asOfDate ?? '',
        l.assumptionSummary ?? '',
      ]);
    }
    report.made.forEach((m, k) => {
      rows.push([
        report.lines.length + k + 1,
        m.item,
        m.qty,
        m.kind,
        m.size,
        m.row ?? '',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        'not_applicable',
        '',
        '',
        '',
        '',
        '',
        '',
      ]);
    });
  }

  return rows.map(r => r.map(purchaseCell).join(',')).join('\n') + '\n';
}

/** Alias for `purchaseCsvWithPrintMaterialCosts`. */
export const formatBomPrintMaterialCostCsv = purchaseCsvWithPrintMaterialCosts;

/**
 * Structured agent-surface query view over `BomPrintMaterialCostReport`,
 * guaranteed to expose identical usage, cost, assumption, provenance, and unpriced values
 * as the BOM rows and CSV export.
 */
export function queryBomPrintMaterialCosts(
  report: BomPrintMaterialCostReport,
  filter: BomPrintMaterialQueryFilter = {},
): BomPrintMaterialQueryResult {
  const includeBought = filter.includeBought === true;
  const normMaterial = filter.materialId !== undefined ? normalizeId(filter.materialId) : null;
  const normItem = filter.item !== undefined ? filter.item.trim().toLowerCase() : null;

  const matchedLines = report.lines.filter(l => {
    if (!includeBought && l.lineKind === 'bought') return false;
    if (filter.pricingStatus !== undefined && l.pricingStatus !== filter.pricingStatus) return false;
    if (filter.usageSource !== undefined && l.usageSource !== filter.usageSource) return false;
    if (normMaterial !== null && (l.material === null || normalizeId(l.material) !== normMaterial)) return false;
    if (normItem !== null && l.item.trim().toLowerCase() !== normItem) return false;
    return true;
  });

  const rows: BomPrintMaterialQueryRow[] = matchedLines.map(l => ({
    itemNo: l.itemNo,
    item: l.item,
    parts: [...l.parts],
    qty: l.qty,
    lineKind: l.lineKind,
    materialId: l.material,
    usageSource: l.usageSource,
    unitMassGrams: l.unitMassGrams,
    totalMassGrams: l.totalMassGrams,
    pricingStatus: l.pricingStatus,
    currency: l.currency,
    unitMaterialCost: l.unitMaterialCost,
    totalMaterialCost: l.totalMaterialCost,
    priceSource: l.unitPrice?.source ?? null,
    priceAsOfDate: l.unitPrice?.asOfDate ?? null,
    assumptionSummary: l.assumptionSummary,
    assumptions: l.usage?.assumptions ?? null,
    unpricedReason: l.unpricedReason,
  }));

  const unpricedParts = report.unpricedParts.filter(u => {
    if (filter.pricingStatus === 'priced') return false;
    if (filter.usageSource !== undefined && u.usageSource !== filter.usageSource) return false;
    if (normMaterial !== null && (u.materialId === null || normalizeId(u.materialId) !== normMaterial)) return false;
    if (normItem !== null && u.item.trim().toLowerCase() !== normItem) return false;
    return true;
  });

  return {
    fabricationMaterialSubtotal: report.summary.fabricationMaterialSubtotal,
    currency: report.summary.currency,
    hasUnpricedParts: report.summary.hasUnpricedParts,
    subtotalComplete: report.summary.subtotalComplete,
    totalMaterialGrams: report.summary.totalMaterialGrams,
    totalPricedMaterialGrams: report.summary.totalPricedMaterialGrams,
    totalUnpricedMaterialGrams: report.summary.totalUnpricedMaterialGrams,
    totalEstimatedGrams: report.summary.totalEstimatedGrams,
    totalSlicerActualGrams: report.summary.totalSlicerActualGrams,
    rows,
    unpricedParts,
  };
}
