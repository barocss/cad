/**
 * BOM Unit Price, Subtotal & Budget Rollup (#4911):
 * Deterministically combines purchased/COTS rows (unitPrice * qty or pack-rounded pricing)
 * and fabricated/DFM should-cost rows (unitPrice * qty + optional setupCost) into
 * currency-safe totals, explicit unpriced-item separation, budget cap evaluation,
 * subassembly/category breakdowns, top cost drivers, CSV export, and SHA-256 integrity digest.
 *
 * Pure TypeScript, zero mutation of caller inputs, zero Node-only APIs.
 */
import { sha256Text } from '../util/digest';
import type { Bom } from './core';
import { purchaseCell } from './csvCell';

export const BOM_BUDGET_ROLLUP_SCHEMA = 'barocss.bom-budget-rollup/v1' as const;

export const BOM_COST_KINDS = ['purchased', 'fabricated'] as const;
export type BomCostKind = (typeof BOM_COST_KINDS)[number];

export const BOM_PRICE_SOURCES = ['catalog', 'manual', 'estimate'] as const;
export type BomPriceSource = (typeof BOM_PRICE_SOURCES)[number];

export type BomPricingCompleteness = 'complete' | 'partial' | 'unpriced';

export type BomBudgetStatus = 'within_budget' | 'over_budget' | 'incomplete_pricing';

export type BomFabricationProcess =
  | 'cnc'
  | 'sheet_metal'
  | 'injection_molding'
  | 'additive'
  | 'casting'
  | 'welding'
  | 'custom';

export interface BomFabricationSpec {
  readonly process: BomFabricationProcess | (string & {});
  /** Assumed production batch quantity (>= 1 integer). */
  readonly batchQty?: number;
  /** Optional one-time setup/NRE cost allocated to this line (>= 0) in the line's currency. */
  readonly setupCost?: number;
  readonly material?: string;
}

export interface BomCostLineInput {
  readonly id: string;
  readonly name: string;
  readonly partNumber?: string;
  readonly kind: BomCostKind;
  /** Positive integer quantity (>= 1). */
  readonly quantity: number;
  /** Optional subassembly name/path (default: 'root'). */
  readonly subassembly?: string;
  /** Optional category label (default: kind). */
  readonly category?: string;
  /** Unit price (>= 0). Omit or pass `null` when unpriced (NEVER coerced to 0). */
  readonly unitPrice?: number | null;
  /** Optional COTS pack size (positive integer >= 1) for pack-rounded purchasing. */
  readonly packSize?: number;
  /** Optional price per pack (>= 0). If omitted while `packSize` + `unitPrice` are set, pack price = `unitPrice * packSize`. */
  readonly packPrice?: number | null;
  /** ISO 4217 3-letter currency code (e.g. 'USD', 'KRW', 'EUR'). Required for priced items. */
  readonly currency?: string;
  readonly priceSource?: BomPriceSource;
  readonly priceDate?: string;
  readonly supplier?: string;
  readonly fabrication?: BomFabricationSpec;
}

export interface BomBudgetCapSpec {
  /** Budget ceiling (>= 0) in `currency`. */
  readonly limit: number;
  /** ISO 4217 3-letter currency code. */
  readonly currency: string;
  readonly label?: string;
}

export interface BomBudgetRollupOptions {
  /** Optional target reporting currency (ISO 4217 3-letter code). */
  readonly targetCurrency?: string;
  /**
   * Explicit exchange rates into `targetCurrency` (or `budget.currency`):
   * `exchangeRates[FROM] = rate` means `1 FROM = rate TARGET`. Every rate must be finite > 0.
   */
  readonly exchangeRates?: Readonly<Record<string, number>>;
  /** Optional explicit budget cap to evaluate against design grand total. */
  readonly budget?: BomBudgetCapSpec;
  /** Maximum number of top cost drivers to return (default: 10, must be positive integer). */
  readonly topDriversLimit?: number;
}

export interface ResolvedBomCostLine {
  readonly id: string;
  readonly name: string;
  readonly partNumber?: string;
  readonly kind: BomCostKind;
  readonly quantity: number;
  readonly subassembly: string;
  readonly category: string;
  readonly priced: boolean;
  readonly currency: string | null;
  readonly unitPrice: number | null;
  readonly effectiveUnitPrice: number | null;
  readonly packSize: number | null;
  readonly packPrice: number | null;
  readonly packsOrdered: number | null;
  readonly setupCost: number;
  readonly lineSubtotal: number | null;
  readonly convertedCurrency: string | null;
  readonly convertedSubtotal: number | null;
  readonly priceSource: BomPriceSource | null;
  readonly priceDate: string | null;
  readonly supplier: string | null;
  readonly fabrication: {
    readonly process: string;
    readonly batchQty: number | null;
    readonly setupCost: number;
    readonly material: string | null;
  } | null;
}

export interface UnpricedBomItem {
  readonly id: string;
  readonly name: string;
  readonly partNumber?: string;
  readonly kind: BomCostKind;
  readonly quantity: number;
  readonly subassembly: string;
  readonly category: string;
  readonly reason: string;
}

export interface CurrencyCostTotals {
  readonly currency: string;
  readonly purchasedSubtotal: number;
  readonly fabricatedSubtotal: number;
  readonly grandTotal: number;
  readonly pricedLineCount: number;
  readonly purchasedLineCount: number;
  readonly fabricatedLineCount: number;
}

export interface ConvertedCostSummary extends CurrencyCostTotals {
  readonly exchangeRatesUsed: Readonly<Record<string, number>>;
}

export interface BudgetEvaluationReport {
  readonly currency: string;
  readonly budgetLimit: number;
  readonly label?: string;
  readonly status: BomBudgetStatus;
  /** `true` if complete pricing & within cap; `false` if known spend exceeds cap; `null` if unpriced items prevent certification. */
  readonly withinBudget: boolean | null;
  readonly grandTotal: number;
  readonly remainingBudget: number;
  readonly overageAmount: number;
  /** `grandTotal / budgetLimit`, or `null` when `budgetLimit === 0` and `grandTotal > 0`. */
  readonly utilizationRatio: number | null;
  readonly unpricedCount: number;
  readonly topOverageContributors: readonly BomCostDriver[];
}

export interface BomGroupBreakdown {
  readonly key: string;
  readonly lineCount: number;
  readonly pricedLineCount: number;
  readonly unpricedCount: number;
  readonly totalsByCurrency: Readonly<Record<string, CurrencyCostTotals>>;
  readonly convertedCurrency: string | null;
  readonly convertedTotal: number | null;
  readonly shareOfTotal: number | null;
}

export interface BomCostDriver {
  readonly id: string;
  readonly name: string;
  readonly partNumber?: string;
  readonly kind: BomCostKind;
  readonly quantity: number;
  readonly subassembly: string;
  readonly category: string;
  readonly currency: string;
  readonly lineSubtotal: number;
  readonly convertedCurrency: string | null;
  readonly convertedSubtotal: number | null;
  readonly shareOfGrandTotal: number | null;
  readonly priceSource: BomPriceSource | null;
}

export interface BomBudgetRollupBody {
  readonly schema: typeof BOM_BUDGET_ROLLUP_SCHEMA;
  readonly totalLineCount: number;
  readonly pricedCount: number;
  readonly unpricedCount: number;
  readonly pricingCompleteness: BomPricingCompleteness;
  readonly currencies: readonly string[];
  readonly mixedCurrenciesWithoutRates: boolean;
  readonly totalsByCurrency: Readonly<Record<string, CurrencyCostTotals>>;
  readonly convertedSummary: ConvertedCostSummary | null;
  readonly budget: BudgetEvaluationReport | null;
  readonly lines: readonly ResolvedBomCostLine[];
  readonly unpricedItems: readonly UnpricedBomItem[];
  readonly bySubassembly: readonly BomGroupBreakdown[];
  readonly byCategory: readonly BomGroupBreakdown[];
  readonly topCostDrivers: readonly BomCostDriver[];
}

export interface BomBudgetRollupReport extends BomBudgetRollupBody {
  readonly digest: string;
}

export interface BomPricingLookupEntry {
  readonly kind?: BomCostKind;
  readonly unitPrice?: number | null;
  readonly packSize?: number;
  readonly packPrice?: number | null;
  readonly currency?: string;
  readonly priceSource?: BomPriceSource;
  readonly priceDate?: string;
  readonly supplier?: string;
  readonly subassembly?: string;
  readonly category?: string;
  readonly fabrication?: BomFabricationSpec;
}

// ---- Strict Input Validation & Type-Tagged Canonical Serialization ----

const CURRENCY_RE = /^[A-Za-z]{3}$/;
const KIND_SET: ReadonlySet<string> = new Set(BOM_COST_KINDS);
const SOURCE_SET: ReadonlySet<string> = new Set(BOM_PRICE_SOURCES);
const RESERVED_PROTO_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'tostring',
  'valueof',
  'hasownproperty',
  'isprototypeof',
  'propertyisenumerable',
  'tolocalestring',
  '__definegetter__',
  '__definesetter__',
  '__lookupgetter__',
  '__lookupsetter__',
]);

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 1_000_000) / 1_000_000;
}

function roundRatio(n: number): number {
  return Math.round((n + Number.EPSILON) * 1_000_000) / 1_000_000;
}

function assertSafeIdentifier(raw: unknown, label: string): string {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new RangeError(`bom budget rollup: ${label} must be a non-empty string`);
  }
  const trimmed = raw.trim();
  if (RESERVED_PROTO_KEYS.has(trimmed.toLowerCase())) {
    throw new RangeError(`bom budget rollup: ${label} "${trimmed}" is a reserved prototype key`);
  }
  return trimmed;
}

function readOptionalTrimmedString(raw: unknown, label: string): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new RangeError(`bom budget rollup: ${label} must be a string`);
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readOptionalSafeIdentifier(raw: unknown, label: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new RangeError(`bom budget rollup: ${label} must be a string`);
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  return assertSafeIdentifier(trimmed, label);
}

function normalizeCurrency(raw: unknown, label: string): string {
  const trimmed = assertSafeIdentifier(raw, label);
  if (!CURRENCY_RE.test(trimmed)) {
    throw new RangeError(
      `bom budget rollup: ${label} "${trimmed}" must be a 3-letter ISO 4217 currency code (e.g. USD, KRW, EUR)`,
    );
  }
  return trimmed.toUpperCase();
}

function assertPositiveInt(raw: unknown, label: string): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) {
    throw new RangeError(`bom budget rollup: ${label} must be a positive integer`);
  }
  return raw;
}

function assertNonNegativeFinite(raw: unknown, label: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    throw new RangeError(`bom budget rollup: ${label} must be a non-negative finite number`);
  }
  return raw;
}

function assertPositiveFinite(raw: unknown, label: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    throw new RangeError(`bom budget rollup: ${label} must be a positive finite number`);
  }
  return raw;
}

function canonicalizeRollupValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undef';
  const kind = typeof value;
  if (kind === 'boolean') return value ? 'bool:true' : 'bool:false';
  if (kind === 'number') {
    const n = value as number;
    if (Number.isNaN(n)) return 'num:NaN';
    if (n === Infinity) return 'num:+Infinity';
    if (n === -Infinity) return 'num:-Infinity';
    if (Object.is(n, -0)) return 'num:0';
    return `num:${String(n)}`;
  }
  if (kind === 'string') return `str:${JSON.stringify(value)}`;
  if (Array.isArray(value)) {
    return `arr:[${value.map((v) => canonicalizeRollupValue(v)).join(',')}]`;
  }
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `obj:{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeRollupValue(rec[k])}`).join(',')}}`;
}

function computeRollupDigest(body: BomBudgetRollupBody): string {
  return sha256Text(canonicalizeRollupValue(body));
}

function buildSortedCurrencyRecord(
  map: ReadonlyMap<string, {
    purchasedSubtotal: number;
    fabricatedSubtotal: number;
    pricedLineCount: number;
    purchasedLineCount: number;
    fabricatedLineCount: number;
  }>,
): Record<string, CurrencyCostTotals> {
  const out: Record<string, CurrencyCostTotals> = {};
  for (const currency of [...map.keys()].sort((a, b) => a.localeCompare(b))) {
    const entry = map.get(currency)!;
    const purchasedSubtotal = roundMoney(entry.purchasedSubtotal);
    const fabricatedSubtotal = roundMoney(entry.fabricatedSubtotal);
    out[currency] = {
      currency,
      purchasedSubtotal,
      fabricatedSubtotal,
      grandTotal: roundMoney(purchasedSubtotal + fabricatedSubtotal),
      pricedLineCount: entry.pricedLineCount,
      purchasedLineCount: entry.purchasedLineCount,
      fabricatedLineCount: entry.fabricatedLineCount,
    };
  }
  return out;
}

// ---- Core BOM Budget Rollup Evaluator ----

/**
 * Deterministically rolls up purchased/COTS rows and fabricated/DFM estimate rows into
 * per-currency totals, optional exchange-rate-converted totals, explicit unpriced item tracking,
 * budget cap evaluation, subassembly/category breakdowns, top cost drivers, and SHA-256 digest.
 */
export function evaluateBomBudgetRollup(
  items: readonly BomCostLineInput[],
  options: BomBudgetRollupOptions = {},
): BomBudgetRollupReport {
  if (!Array.isArray(items)) {
    throw new RangeError('bom budget rollup: items must be an array');
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new RangeError('bom budget rollup: options must be an object');
  }

  const topDriversLimit =
    options.topDriversLimit !== undefined
      ? assertPositiveInt(options.topDriversLimit, 'options.topDriversLimit')
      : 10;

  let budgetSpec: { readonly limit: number; readonly currency: string; readonly label?: string } | null = null;
  if (options.budget !== undefined) {
    if (!options.budget || typeof options.budget !== 'object' || Array.isArray(options.budget)) {
      throw new RangeError('bom budget rollup: options.budget must be an object');
    }
    const limit = assertNonNegativeFinite(options.budget.limit, 'options.budget.limit');
    const currency = normalizeCurrency(options.budget.currency, 'options.budget.currency');
    const label =
      options.budget.label !== undefined
        ? assertSafeIdentifier(options.budget.label, 'options.budget.label')
        : undefined;
    budgetSpec = { limit: roundMoney(limit), currency, ...(label ? { label } : {}) };
  }

  const explicitTargetCurrency =
    options.targetCurrency !== undefined
      ? normalizeCurrency(options.targetCurrency, 'options.targetCurrency')
      : null;

  if (budgetSpec && explicitTargetCurrency && budgetSpec.currency !== explicitTargetCurrency) {
    throw new RangeError(
      `bom budget rollup: options.targetCurrency (${explicitTargetCurrency}) must match options.budget.currency (${budgetSpec.currency})`,
    );
  }

  // Validate and normalize exchange rates map (rejecting reserved keys and non-positive/non-finite rates)
  const exchangeRatesMap = new Map<string, number>();
  if (options.exchangeRates !== undefined) {
    if (!options.exchangeRates || typeof options.exchangeRates !== 'object' || Array.isArray(options.exchangeRates)) {
      throw new RangeError('bom budget rollup: options.exchangeRates must be an object');
    }
    for (const rawKey of Object.keys(options.exchangeRates)) {
      const fromCurrency = normalizeCurrency(rawKey, `options.exchangeRates["${rawKey}"]`);
      const rate = assertPositiveFinite(
        (options.exchangeRates as Record<string, unknown>)[rawKey],
        `options.exchangeRates["${rawKey}"]`,
      );
      if (exchangeRatesMap.has(fromCurrency)) {
        throw new RangeError(`bom budget rollup: duplicate exchange rate currency "${fromCurrency}"`);
      }
      exchangeRatesMap.set(fromCurrency, rate);
    }
  }

  // 1. Validate & resolve each BOM cost line (immutably!)
  const seenIds = new Set<string>();
  const intermediateLines: Array<{
    readonly id: string;
    readonly name: string;
    readonly partNumber?: string;
    readonly kind: BomCostKind;
    readonly quantity: number;
    readonly subassembly: string;
    readonly category: string;
    readonly priced: boolean;
    readonly currency: string | null;
    readonly unitPrice: number | null;
    readonly effectiveUnitPrice: number | null;
    readonly packSize: number | null;
    readonly packPrice: number | null;
    readonly packsOrdered: number | null;
    readonly setupCost: number;
    readonly lineSubtotal: number | null;
    readonly priceSource: BomPriceSource | null;
    readonly priceDate: string | null;
    readonly supplier: string | null;
    readonly fabrication: ResolvedBomCostLine['fabrication'];
  }> = [];

  const unpricedItems: UnpricedBomItem[] = [];
  const currenciesSeen = new Set<string>();

  for (let i = 0; i < items.length; i++) {
    const raw = items[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new RangeError(`bom budget rollup: items[${i}] must be an object`);
    }
    const id = assertSafeIdentifier(raw.id, `items[${i}].id`);
    if (seenIds.has(id)) {
      throw new RangeError(`bom budget rollup: duplicate item id "${id}"`);
    }
    seenIds.add(id);

    const name = assertSafeIdentifier(raw.name, `items[${i}].name`);
    const partNumber = readOptionalSafeIdentifier(raw.partNumber, `items[${i}].partNumber`);
    if (!KIND_SET.has(raw.kind)) {
      throw new RangeError(`bom budget rollup: items[${i}].kind must be "purchased" or "fabricated"`);
    }
    const quantity = assertPositiveInt(raw.quantity, `items[${i}].quantity`);
    const subassembly = readOptionalSafeIdentifier(raw.subassembly, `items[${i}].subassembly`) ?? 'root';
    const category = readOptionalSafeIdentifier(raw.category, `items[${i}].category`) ?? raw.kind;

    const unitPrice =
      raw.unitPrice === undefined || raw.unitPrice === null
        ? null
        : assertNonNegativeFinite(raw.unitPrice, `items[${i}].unitPrice`);
    const packSize =
      raw.packSize === undefined ? null : assertPositiveInt(raw.packSize, `items[${i}].packSize`);
    const packPrice =
      raw.packPrice === undefined || raw.packPrice === null
        ? null
        : assertNonNegativeFinite(raw.packPrice, `items[${i}].packPrice`);

    if (packPrice !== null && packSize === null) {
      throw new RangeError(`bom budget rollup: items[${i}].packPrice requires packSize`);
    }

    let priceSource: BomPriceSource | null = null;
    if (raw.priceSource !== undefined) {
      if (!SOURCE_SET.has(raw.priceSource)) {
        throw new RangeError(
          `bom budget rollup: items[${i}].priceSource must be one of ${BOM_PRICE_SOURCES.join(', ')}`,
        );
      }
      priceSource = raw.priceSource;
    }

    const priceDate = readOptionalTrimmedString(raw.priceDate, `items[${i}].priceDate`);
    const supplier = readOptionalTrimmedString(raw.supplier, `items[${i}].supplier`);

    let fabrication: ResolvedBomCostLine['fabrication'] = null;
    let setupCost = 0;
    if (raw.fabrication !== undefined) {
      if (!raw.fabrication || typeof raw.fabrication !== 'object' || Array.isArray(raw.fabrication)) {
        throw new RangeError(`bom budget rollup: items[${i}].fabrication must be an object`);
      }
      const process = assertSafeIdentifier(raw.fabrication.process, `items[${i}].fabrication.process`);
      const batchQty =
        raw.fabrication.batchQty !== undefined
          ? assertPositiveInt(raw.fabrication.batchQty, `items[${i}].fabrication.batchQty`)
          : null;
      setupCost =
        raw.fabrication.setupCost !== undefined
          ? assertNonNegativeFinite(raw.fabrication.setupCost, `items[${i}].fabrication.setupCost`)
          : 0;
      const material = readOptionalTrimmedString(raw.fabrication.material, `items[${i}].fabrication.material`);
      fabrication = { process, batchQty, setupCost: roundMoney(setupCost), material };
    }

    const hasPrice = unitPrice !== null || packPrice !== null;
    let currency: string | null = null;
    const rawCurrencyStr = readOptionalTrimmedString(raw.currency, `items[${i}].currency`);
    if (rawCurrencyStr !== null) {
      currency = normalizeCurrency(rawCurrencyStr, `items[${i}].currency`);
    } else if (hasPrice) {
      throw new RangeError(`bom budget rollup: priced item "${id}" requires an ISO 4217 currency`);
    }

    if (!hasPrice) {
      unpricedItems.push({
        id,
        name,
        ...(partNumber ? { partNumber } : {}),
        kind: raw.kind,
        quantity,
        subassembly,
        category,
        reason:
          raw.kind === 'fabricated'
            ? 'Missing fabrication unit cost estimate (unpriced; never coerced to 0).'
            : 'Missing purchased unit/pack price (unpriced; never coerced to 0).',
      });
      intermediateLines.push({
        id,
        name,
        ...(partNumber ? { partNumber } : {}),
        kind: raw.kind,
        quantity,
        subassembly,
        category,
        priced: false,
        currency,
        unitPrice: null,
        effectiveUnitPrice: null,
        packSize,
        packPrice: null,
        packsOrdered: null,
        setupCost: roundMoney(setupCost),
        lineSubtotal: null,
        priceSource,
        priceDate,
        supplier,
        fabrication,
      });
      continue;
    }

    currenciesSeen.add(currency!);
    let packsOrdered: number | null = null;
    let resolvedPackPrice: number | null = packPrice;
    let rawSubtotal: number;
    if (packSize !== null) {
      packsOrdered = Math.ceil(quantity / packSize);
      if (resolvedPackPrice === null) {
        resolvedPackPrice = roundMoney(unitPrice! * packSize);
      }
      rawSubtotal = packsOrdered * resolvedPackPrice + setupCost;
    } else {
      rawSubtotal = unitPrice! * quantity + setupCost;
    }

    const lineSubtotal = roundMoney(rawSubtotal);
    const effectiveUnitPrice = roundMoney(lineSubtotal / quantity);

    intermediateLines.push({
      id,
      name,
      ...(partNumber ? { partNumber } : {}),
      kind: raw.kind,
      quantity,
      subassembly,
      category,
      priced: true,
      currency: currency!,
      unitPrice: unitPrice !== null ? roundMoney(unitPrice) : null,
      effectiveUnitPrice,
      packSize,
      packPrice: resolvedPackPrice !== null ? roundMoney(resolvedPackPrice) : null,
      packsOrdered,
      setupCost: roundMoney(setupCost),
      lineSubtotal,
      priceSource: priceSource ?? (raw.kind === 'fabricated' ? 'estimate' : 'manual'),
      priceDate,
      supplier,
      fabrication,
    });
  }

  const currencies = [...currenciesSeen].sort((a, b) => a.localeCompare(b));

  // 2. Determine conversion target & validate exchange rates (NEVER silently add mixed currencies!)
  const effectiveTargetCurrency =
    explicitTargetCurrency
    ?? budgetSpec?.currency
    ?? (currencies.length === 1 ? currencies[0] : null);

  const ratesUsed: Record<string, number> = {};
  let canConvertAll = false;
  if (effectiveTargetCurrency !== null) {
    const explicitSelfRate = exchangeRatesMap.get(effectiveTargetCurrency);
    if (explicitSelfRate !== undefined && Math.abs(explicitSelfRate - 1) > 1e-12) {
      throw new RangeError(
        `bom budget rollup: exchange rate for target currency ${effectiveTargetCurrency} must equal 1 (got ${explicitSelfRate})`,
      );
    }
    ratesUsed[effectiveTargetCurrency] = 1;
    const missingCurrencies: string[] = [];
    for (const c of currencies) {
      if (c === effectiveTargetCurrency) continue;
      const rate = exchangeRatesMap.get(c);
      if (rate === undefined) {
        missingCurrencies.push(c);
      } else {
        ratesUsed[c] = rate;
      }
    }
    if (missingCurrencies.length > 0) {
      throw new RangeError(
        `bom budget rollup: missing exchange rate(s) to ${effectiveTargetCurrency} for currency [${missingCurrencies.join(', ')}]; refusing silent cross-currency addition`,
      );
    }
    canConvertAll = currencies.length > 0 || budgetSpec !== null || explicitTargetCurrency !== null;
  }

  const convertAmount = (amount: number, fromCurrency: string): number => {
    const rate = ratesUsed[fromCurrency];
    return roundMoney(amount * rate);
  };

  // 3. Roll up totals per currency, converted summary, subassembly, and category
  const currencyBuckets = new Map<
    string,
    {
      purchasedSubtotal: number;
      fabricatedSubtotal: number;
      pricedLineCount: number;
      purchasedLineCount: number;
      fabricatedLineCount: number;
    }
  >();
  const ensureCurrencyBucket = (
    map: typeof currencyBuckets,
    currency: string,
  ) => {
    let b = map.get(currency);
    if (!b) {
      b = {
        purchasedSubtotal: 0,
        fabricatedSubtotal: 0,
        pricedLineCount: 0,
        purchasedLineCount: 0,
        fabricatedLineCount: 0,
      };
      map.set(currency, b);
    }
    return b;
  };

  const subassemblyMap = new Map<
    string,
    {
      lineCount: number;
      pricedLineCount: number;
      unpricedCount: number;
      currencies: typeof currencyBuckets;
      convertedTotal: number;
    }
  >();
  const categoryMap = new Map<
    string,
    {
      lineCount: number;
      pricedLineCount: number;
      unpricedCount: number;
      currencies: typeof currencyBuckets;
      convertedTotal: number;
    }
  >();

  const ensureGroup = (map: typeof subassemblyMap, key: string) => {
    let g = map.get(key);
    if (!g) {
      g = {
        lineCount: 0,
        pricedLineCount: 0,
        unpricedCount: 0,
        currencies: new Map(),
        convertedTotal: 0,
      };
      map.set(key, g);
    }
    return g;
  };

  let convPurchased = 0;
  let convFabricated = 0;
  let pricedCount = 0;
  let purchasedPricedCount = 0;
  let fabricatedPricedCount = 0;

  const resolvedLines: ResolvedBomCostLine[] = [];

  for (const line of intermediateLines) {
    const subGroup = ensureGroup(subassemblyMap, line.subassembly);
    const catGroup = ensureGroup(categoryMap, line.category);
    subGroup.lineCount += 1;
    catGroup.lineCount += 1;

    if (!line.priced || line.lineSubtotal === null || line.currency === null) {
      subGroup.unpricedCount += 1;
      catGroup.unpricedCount += 1;
      resolvedLines.push({
        ...line,
        convertedCurrency: canConvertAll ? effectiveTargetCurrency : null,
        convertedSubtotal: null,
      });
      continue;
    }

    pricedCount += 1;
    subGroup.pricedLineCount += 1;
    catGroup.pricedLineCount += 1;

    const cb = ensureCurrencyBucket(currencyBuckets, line.currency);
    const sb = ensureCurrencyBucket(subGroup.currencies, line.currency);
    const kb = ensureCurrencyBucket(catGroup.currencies, line.currency);
    cb.pricedLineCount += 1;
    sb.pricedLineCount += 1;
    kb.pricedLineCount += 1;

    if (line.kind === 'purchased') {
      cb.purchasedSubtotal += line.lineSubtotal;
      cb.purchasedLineCount += 1;
      sb.purchasedSubtotal += line.lineSubtotal;
      sb.purchasedLineCount += 1;
      kb.purchasedSubtotal += line.lineSubtotal;
      kb.purchasedLineCount += 1;
      purchasedPricedCount += 1;
    } else {
      cb.fabricatedSubtotal += line.lineSubtotal;
      cb.fabricatedLineCount += 1;
      sb.fabricatedSubtotal += line.lineSubtotal;
      sb.fabricatedLineCount += 1;
      kb.fabricatedSubtotal += line.lineSubtotal;
      kb.fabricatedLineCount += 1;
      fabricatedPricedCount += 1;
    }

    let convertedSubtotal: number | null = null;
    if (canConvertAll && effectiveTargetCurrency !== null) {
      convertedSubtotal = convertAmount(line.lineSubtotal, line.currency);
      if (line.kind === 'purchased') convPurchased += convertedSubtotal;
      else convFabricated += convertedSubtotal;
      subGroup.convertedTotal += convertedSubtotal;
      catGroup.convertedTotal += convertedSubtotal;
    }

    resolvedLines.push({
      ...line,
      convertedCurrency: canConvertAll ? effectiveTargetCurrency : null,
      convertedSubtotal,
    });
  }

  const totalsByCurrency = buildSortedCurrencyRecord(currencyBuckets);
  const mixedCurrenciesWithoutRates = currencies.length > 1 && !canConvertAll;

  let convertedSummary: ConvertedCostSummary | null = null;
  if (canConvertAll && effectiveTargetCurrency !== null) {
    const purchasedSubtotal = roundMoney(convPurchased);
    const fabricatedSubtotal = roundMoney(convFabricated);
    const grandTotal = roundMoney(purchasedSubtotal + fabricatedSubtotal);
    const sortedRates: Record<string, number> = {};
    for (const key of Object.keys(ratesUsed).sort((a, b) => a.localeCompare(b))) {
      sortedRates[key] = ratesUsed[key];
    }
    convertedSummary = {
      currency: effectiveTargetCurrency,
      purchasedSubtotal,
      fabricatedSubtotal,
      grandTotal,
      pricedLineCount: pricedCount,
      purchasedLineCount: purchasedPricedCount,
      fabricatedLineCount: fabricatedPricedCount,
      exchangeRatesUsed: sortedRates,
    };
  }

  const grandTotalForShares =
    convertedSummary !== null && convertedSummary.grandTotal > 0
      ? convertedSummary.grandTotal
      : null;

  const finalizeGroups = (map: typeof subassemblyMap): BomGroupBreakdown[] =>
    [...map.entries()]
      .map(([key, g]) => {
        const convertedTotal = canConvertAll ? roundMoney(g.convertedTotal) : null;
        const shareOfTotal =
          convertedTotal !== null && grandTotalForShares !== null
            ? roundRatio(convertedTotal / grandTotalForShares)
            : null;
        return {
          key,
          lineCount: g.lineCount,
          pricedLineCount: g.pricedLineCount,
          unpricedCount: g.unpricedCount,
          totalsByCurrency: buildSortedCurrencyRecord(g.currencies),
          convertedCurrency: canConvertAll ? effectiveTargetCurrency : null,
          convertedTotal,
          shareOfTotal,
        };
      })
      .sort((a, b) => {
        const da = a.convertedTotal ?? -1;
        const db = b.convertedTotal ?? -1;
        if (db !== da) return db - da;
        return a.key.localeCompare(b.key);
      });

  const bySubassembly = finalizeGroups(subassemblyMap);
  const byCategory = finalizeGroups(categoryMap);

  const topCostDrivers: BomCostDriver[] = resolvedLines
    .filter((l): l is ResolvedBomCostLine & { readonly lineSubtotal: number; readonly currency: string } =>
      l.priced && l.lineSubtotal !== null && l.currency !== null,
    )
    .map((l) => ({
      id: l.id,
      name: l.name,
      ...(l.partNumber ? { partNumber: l.partNumber } : {}),
      kind: l.kind,
      quantity: l.quantity,
      subassembly: l.subassembly,
      category: l.category,
      currency: l.currency,
      lineSubtotal: l.lineSubtotal,
      convertedCurrency: l.convertedCurrency,
      convertedSubtotal: l.convertedSubtotal,
      shareOfGrandTotal:
        l.convertedSubtotal !== null && grandTotalForShares !== null
          ? roundRatio(l.convertedSubtotal / grandTotalForShares)
          : null,
      priceSource: l.priceSource,
    }))
    .sort((a, b) => {
      const va = a.convertedSubtotal ?? a.lineSubtotal;
      const vb = b.convertedSubtotal ?? b.lineSubtotal;
      if (vb !== va) return vb - va;
      return a.id.localeCompare(b.id);
    })
    .slice(0, topDriversLimit);

  // 4. Pricing completeness & budget cap evaluation
  const unpricedCount = unpricedItems.length;
  const pricingCompleteness: BomPricingCompleteness =
    items.length === 0 || pricedCount === 0
      ? 'unpriced'
      : unpricedCount === 0
        ? 'complete'
        : 'partial';

  let budgetReport: BudgetEvaluationReport | null = null;
  if (budgetSpec !== null && convertedSummary !== null) {
    const knownTotal = convertedSummary.grandTotal;
    const over = knownTotal > budgetSpec.limit + 1e-9;
    const overageAmount = over ? roundMoney(knownTotal - budgetSpec.limit) : 0;
    const remainingBudget = over ? 0 : roundMoney(budgetSpec.limit - knownTotal);
    const utilizationRatio =
      budgetSpec.limit > 0
        ? roundRatio(knownTotal / budgetSpec.limit)
        : knownTotal === 0
          ? 0
          : null;

    let status: BomBudgetStatus;
    let withinBudget: boolean | null;
    if (over) {
      status = 'over_budget';
      withinBudget = false;
    } else if (unpricedCount > 0) {
      status = 'incomplete_pricing';
      withinBudget = null;
    } else {
      status = 'within_budget';
      withinBudget = true;
    }

    budgetReport = {
      currency: budgetSpec.currency,
      budgetLimit: budgetSpec.limit,
      ...(budgetSpec.label ? { label: budgetSpec.label } : {}),
      status,
      withinBudget,
      grandTotal: knownTotal,
      remainingBudget,
      overageAmount,
      utilizationRatio,
      unpricedCount,
      topOverageContributors: over ? topCostDrivers.slice(0, Math.min(5, topCostDrivers.length)) : [],
    };
  }

  const body: BomBudgetRollupBody = {
    schema: BOM_BUDGET_ROLLUP_SCHEMA,
    totalLineCount: items.length,
    pricedCount,
    unpricedCount,
    pricingCompleteness,
    currencies,
    mixedCurrenciesWithoutRates,
    totalsByCurrency,
    convertedSummary,
    budget: budgetReport,
    lines: resolvedLines,
    unpricedItems,
    bySubassembly,
    byCategory,
    topCostDrivers,
  };

  return {
    ...body,
    digest: computeRollupDigest(body),
  };
}

/** Verify the deterministic SHA-256 digest of a `BomBudgetRollupReport`. */
export function verifyBomBudgetRollupDigest(report: BomBudgetRollupReport): {
  readonly valid: boolean;
  readonly expectedDigest: string;
  readonly actualDigest: string;
} {
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    return { valid: false, expectedDigest: '', actualDigest: '' };
  }
  const { digest: actualDigest, ...body } = report;
  const expectedDigest = computeRollupDigest(body);
  return {
    valid: expectedDigest === actualDigest,
    expectedDigest,
    actualDigest: typeof actualDigest === 'string' ? actualDigest : '',
  };
}

/**
 * Bridge existing `@barocss/cad-model` `Bom` lines (`deriveBom` / `bomPanelData`) into
 * `BomCostLineInput[]` by attaching unit/pack/DFM pricing metadata by line item or catalogue key.
 */
export function bomToCostLineInputs(
  bom: Pick<Bom, 'lines'>,
  pricingByKey: Readonly<Record<string, BomPricingLookupEntry>> | ReadonlyMap<string, BomPricingLookupEntry>,
): BomCostLineInput[] {
  const lookup = (keys: readonly (string | null | undefined)[]): BomPricingLookupEntry | undefined => {
    for (const k of keys) {
      if (!k) continue;
      if (pricingByKey instanceof Map) {
        const hit = pricingByKey.get(k);
        if (hit) return hit;
      } else if (hasOwn(pricingByKey, k)) {
        const hit = (pricingByKey as Readonly<Record<string, BomPricingLookupEntry>>)[k];
        if (hit) return hit;
      }
    }
    return undefined;
  };

  return bom.lines.map((line, index) => {
    const isBought = line.kind !== undefined || line.source !== null;
    const matched = lookup([line.partNumber, line.catalogue, line.row, line.item]);
    const id = `bom_${index + 1}`;
    const kind: BomCostKind = matched?.kind ?? (isBought ? 'purchased' : 'fabricated');
    return {
      id,
      name: line.item,
      ...(line.partNumber ? { partNumber: line.partNumber } : {}),
      kind,
      quantity: line.qty,
      subassembly: matched?.subassembly ?? (line.parent ?? 'root'),
      category: matched?.category ?? (line.kind ?? (line.plate ? line.plate.kind : kind)),
      ...(matched?.unitPrice !== undefined ? { unitPrice: matched.unitPrice } : {}),
      ...(matched?.packSize !== undefined ? { packSize: matched.packSize } : {}),
      ...(matched?.packPrice !== undefined ? { packPrice: matched.packPrice } : {}),
      ...(matched?.currency !== undefined ? { currency: matched.currency } : {}),
      ...(matched?.priceSource !== undefined ? { priceSource: matched.priceSource } : {}),
      ...(matched?.priceDate !== undefined ? { priceDate: matched.priceDate } : {}),
      ...(matched?.supplier !== undefined ? { supplier: matched.supplier } : {}),
      ...(matched?.fabrication !== undefined ? { fabrication: matched.fabrication } : {}),
    };
  });
}

/**
 * Format a `BomBudgetRollupReport` as a formula-injection-safe CSV string matching
 * the exact JSON/agent line subtotals, currency subtotals, grand total, unpriced separation,
 * and budget status.
 */
export function formatBomBudgetCsv(report: BomBudgetRollupReport): string {
  const rows: Array<Array<string | number | null>> = [
    [
      'id',
      'name',
      'part_number',
      'kind',
      'subassembly',
      'category',
      'qty',
      'pricing_status',
      'unit_price',
      'pack_size',
      'packs_ordered',
      'setup_cost',
      'line_subtotal',
      'currency',
      'price_source',
      'price_date',
      'supplier',
      'fabrication_process',
      'fabrication_batch_qty',
    ],
  ];

  for (const line of report.lines) {
    rows.push([
      line.id,
      line.name,
      line.partNumber ?? '',
      line.kind,
      line.subassembly,
      line.category,
      line.quantity,
      line.priced ? 'priced' : 'unpriced',
      line.unitPrice !== null ? line.unitPrice : '',
      line.packSize !== null ? line.packSize : '',
      line.packsOrdered !== null ? line.packsOrdered : '',
      line.setupCost > 0 ? line.setupCost : '',
      line.lineSubtotal !== null ? line.lineSubtotal : '',
      line.currency ?? '',
      line.priceSource ?? '',
      line.priceDate ?? '',
      line.supplier ?? '',
      line.fabrication?.process ?? '',
      line.fabrication?.batchQty ?? '',
    ]);
  }

  for (const currency of report.currencies) {
    const tot = report.totalsByCurrency[currency];
    rows.push([
      'SUMMARY',
      `PURCHASED_SUBTOTAL (${currency})`,
      '',
      'purchased',
      '',
      '',
      tot.purchasedLineCount,
      'priced',
      '',
      '',
      '',
      '',
      tot.purchasedSubtotal,
      currency,
      '',
      '',
      '',
      '',
      '',
    ]);
    rows.push([
      'SUMMARY',
      `FABRICATED_SUBTOTAL (${currency})`,
      '',
      'fabricated',
      '',
      '',
      tot.fabricatedLineCount,
      'priced',
      '',
      '',
      '',
      '',
      tot.fabricatedSubtotal,
      currency,
      '',
      '',
      '',
      '',
      '',
    ]);
    rows.push([
      'SUMMARY',
      `GRAND_TOTAL (${currency})`,
      '',
      '',
      '',
      '',
      tot.pricedLineCount,
      report.pricingCompleteness,
      '',
      '',
      '',
      '',
      tot.grandTotal,
      currency,
      '',
      '',
      '',
      '',
      '',
    ]);
  }

  if (report.convertedSummary && report.currencies.length > 1) {
    rows.push([
      'SUMMARY',
      `CONVERTED_GRAND_TOTAL (${report.convertedSummary.currency})`,
      '',
      '',
      '',
      '',
      report.convertedSummary.pricedLineCount,
      report.pricingCompleteness,
      '',
      '',
      '',
      '',
      report.convertedSummary.grandTotal,
      report.convertedSummary.currency,
      '',
      '',
      '',
      '',
      '',
    ]);
  }

  rows.push([
    'SUMMARY',
    'UNPRICED_ITEMS',
    '',
    '',
    '',
    '',
    report.unpricedCount,
    report.pricingCompleteness,
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
  ]);

  if (report.budget) {
    rows.push([
      'SUMMARY',
      `BUDGET (${report.budget.status})`,
      '',
      '',
      '',
      '',
      '',
      report.budget.status,
      '',
      '',
      '',
      '',
      report.budget.budgetLimit,
      report.budget.currency,
      '',
      '',
      '',
      '',
      '',
    ]);
  }

  return rows.map((r) => r.map(purchaseCell).join(',')).join('\n') + '\n';
}
