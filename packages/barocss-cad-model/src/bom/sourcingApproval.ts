/**
 * BOM Sourcing Records & Substitute Part Approval Gate (#4913).
 *
 * Pure, deterministic procurement provenance layer:
 * - Multiple candidate vendor listings per BOM purchase row (vendor, URL/spec source,
 *   pack size, pack price, currency, optional FX rate + asOf date, stated specs,
 *   captured date, recorder role, SHA-256 provenance digest).
 * - Pack-unit cost calculation (`ceil(qty / packSize) * packPrice`) separated from
 *   prorated unit cost (`(packPrice / packSize) * qty`), with explicit surplus quantity.
 * - Structured attribute-by-attribute spec comparison where missing/blank listing specs
 *   are reported as `unspecified` and NEVER counted as a match.
 * - User-only substitute approval gate (`pending_approval` -> `approved` | `rejected`):
 *   unapproved substitutes are strictly excluded from committed totals, budget checks,
 *   and purchase exports until explicitly approved by a human user.
 */
import { digestOf } from '../util/digest';
import { purchaseCell } from './csvCell';

export const BOM_SOURCING_LEDGER_SCHEMA = 'barocss-bom-sourcing-ledger-v1' as const;
export const BOM_SOURCING_ROLLUP_SCHEMA = 'barocss-bom-sourcing-rollup-v1' as const;
export const DEFAULT_SOURCING_STALE_DAYS = 30;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_RECORDED_BY = new Set(['user', 'agent', 'catalog']);
const CURRENCY_RE = /^[A-Z]{3,6}$/;
const MS_PER_DAY = 86_400_000;

export type SourcingRecordedBy = 'user' | 'agent' | 'catalog';
export type SourcingApprovalStatus = 'not_required' | 'pending_approval' | 'approved' | 'rejected';
export type SourcingApprovalPolicy = 'user_only';
export type SourcingSpecValue = string | number | boolean;
export type SpecComparisonStatus = 'match' | 'mismatch' | 'unspecified';

export type SourcingErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_PRICE'
  | 'INVALID_PACK_SIZE'
  | 'INVALID_QUANTITY'
  | 'INVALID_LEAD_TIME'
  | 'INVALID_DATE'
  | 'FUTURE_CAPTURED_DATE'
  | 'INVALID_FX_RATE'
  | 'UNSAFE_KEY'
  | 'INVALID_RECORDED_BY'
  | 'AGENT_APPROVAL_FORBIDDEN'
  | 'NOT_PENDING_APPROVAL'
  | 'ALREADY_APPROVED'
  | 'CANNOT_APPROVE_REJECTED'
  | 'ALREADY_REJECTED'
  | 'DUPLICATE_RECORD_ID'
  | 'RECORD_NOT_FOUND';

export class SourcingApprovalError extends Error {
  readonly code: SourcingErrorCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(code: SourcingErrorCode, message: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = 'SourcingApprovalError';
    this.code = code;
    if (details) this.details = details;
  }
}

export interface SourcingFxRate {
  readonly rate: number;
  readonly toCurrency: string;
  readonly asOf: string;
}

export interface SpecComparisonItem {
  readonly key: string;
  readonly required: SourcingSpecValue;
  readonly stated: SourcingSpecValue | null;
  readonly status: SpecComparisonStatus;
}

export interface SpecComparisonResult {
  readonly items: readonly SpecComparisonItem[];
  readonly matchedKeys: readonly string[];
  readonly mismatchedKeys: readonly string[];
  readonly unspecifiedKeys: readonly string[];
  readonly extraStatedKeys: readonly string[];
  readonly hasSpecGap: boolean;
  readonly compatible: boolean;
}

export interface PackCostBreakdown {
  readonly requiredQty: number;
  readonly packSize: number;
  readonly packPrice: number;
  readonly unitPrice: number;
  readonly packsRequired: number;
  readonly purchasedQty: number;
  readonly surplusQty: number;
  readonly actualPurchaseCost: number;
  readonly proratedUnitCost: number;
}

export interface SourcingFreshnessReport {
  readonly capturedAt: string;
  readonly ageDays: number;
  readonly staleAfterDays: number;
  readonly stale: boolean;
  readonly warning: string | null;
}

export interface SubstituteApprovalDecision {
  readonly status: 'approved' | 'rejected';
  readonly actor: string;
  readonly actorRole: 'user';
  readonly reason: string;
  readonly decidedAt: string;
  readonly digest: string;
}

export interface SourcingRecord {
  readonly id: string;
  readonly partId: string;
  readonly vendor: string;
  readonly mpn?: string;
  readonly sku?: string;
  readonly listingUrl?: string;
  readonly specSource?: string;
  readonly packSize: number;
  readonly packPrice: number;
  readonly unitPrice: number;
  readonly currency: string;
  readonly fxRate?: SourcingFxRate;
  readonly leadTimeDays?: number;
  readonly statedSpecs: Readonly<Record<string, SourcingSpecValue>>;
  readonly specComparison: SpecComparisonResult;
  readonly capturedAt: string;
  readonly recordedBy: SourcingRecordedBy;
  readonly isSubstitute: boolean;
  readonly approvalStatus: SourcingApprovalStatus;
  readonly approvalPolicy: SourcingApprovalPolicy;
  readonly approvalDecision?: SubstituteApprovalDecision;
  readonly notes?: string;
  readonly digest: string;
}

export interface SourcingAuditEntry {
  readonly seq: number;
  readonly action: 'attached' | 'substitute_proposed' | 'substitute_approved' | 'substitute_rejected';
  readonly recordId: string;
  readonly partId: string;
  readonly actor: string;
  readonly actorRole: SourcingRecordedBy;
  readonly at: string;
  readonly reason?: string;
  readonly digest: string;
}

export interface SourcingLedger {
  readonly schema: typeof BOM_SOURCING_LEDGER_SCHEMA;
  readonly version: 1;
  readonly approvalPolicy: SourcingApprovalPolicy;
  readonly records: readonly SourcingRecord[];
  readonly auditLog: readonly SourcingAuditEntry[];
}

export interface CreateSourcingRecordInput {
  readonly id?: string;
  readonly partId: string;
  readonly vendor: string;
  readonly mpn?: string;
  readonly sku?: string;
  readonly listingUrl?: string;
  readonly specSource?: string;
  readonly packSize: number;
  readonly packPrice: number;
  readonly currency: string;
  readonly fxRate?: SourcingFxRate;
  readonly leadTimeDays?: number;
  readonly statedSpecs?: Readonly<Record<string, SourcingSpecValue>>;
  readonly requiredSpecs?: Readonly<Record<string, SourcingSpecValue>>;
  readonly capturedAt: string;
  readonly recordedBy?: SourcingRecordedBy;
  readonly isSubstitute?: boolean;
  readonly notes?: string;
}

export interface SourcingTimeOptions {
  readonly now?: string | Date;
  readonly staleAfterDays?: number;
}

export interface ApproveSubstituteInput {
  readonly recordId: string;
  readonly actor: string;
  readonly actorRole?: 'user' | 'agent';
  readonly reason: string;
  readonly approvedAt: string;
  readonly requiredSpecs?: Readonly<Record<string, SourcingSpecValue>>;
}

export interface RejectSubstituteInput {
  readonly recordId: string;
  readonly actor: string;
  readonly actorRole?: 'user' | 'agent';
  readonly reason: string;
  readonly rejectedAt: string;
  readonly requiredSpecs?: Readonly<Record<string, SourcingSpecValue>>;
}

export interface BomSourcingLineInput {
  readonly partId: string;
  readonly item?: string;
  readonly qty: number;
  readonly currency?: string;
  readonly requiredSpecs?: Readonly<Record<string, SourcingSpecValue>>;
  readonly selectedRecordId?: string;
}

export interface RollupSourcingOptions extends SourcingTimeOptions {
  readonly targetCurrency?: string;
  readonly budgetLimit?: {
    readonly amount: number;
    readonly currency: string;
  };
}

export interface CurrencySourcingTotal {
  readonly currency: string;
  readonly actualPurchaseTotal: number;
  readonly proratedUnitTotal: number;
  readonly committedLineCount: number;
  readonly totalSurplusUnits: number;
}

export interface PendingSubstituteSummary {
  readonly recordId: string;
  readonly partId: string;
  readonly vendor: string;
  readonly mpn?: string;
  readonly sku?: string;
  readonly listingUrl?: string;
  readonly specSource?: string;
  readonly packSize: number;
  readonly packPrice: number;
  readonly unitPrice: number;
  readonly currency: string;
  readonly approvalStatus: 'pending_approval';
  readonly approvalPolicy: SourcingApprovalPolicy;
  readonly specComparison: SpecComparisonResult;
  readonly candidatePackCost: PackCostBreakdown;
  readonly digest: string;
}

export interface UnconvertedForeignLine {
  readonly partId: string;
  readonly recordId: string;
  readonly listingCurrency: string;
  readonly expectedCurrency: string;
  readonly actualPurchaseCost: number;
  readonly proratedUnitCost: number;
  readonly reason: 'MISSING_FX_RATE_OR_DATE';
}

export interface LineFreshnessWarning {
  readonly partId: string;
  readonly recordId: string;
  readonly vendor: string;
  readonly capturedAt: string;
  readonly ageDays: number;
  readonly staleAfterDays: number;
  readonly warning: string;
}

export type LinePricingStatus =
  | 'priced_primary'
  | 'priced_substitute_approved'
  | 'pending_approval'
  | 'unpriced';

export interface BomSourcingLineRollup {
  readonly partId: string;
  readonly item: string;
  readonly requiredQty: number;
  readonly pricingStatus: LinePricingStatus;
  readonly excludedFromTotal: boolean;
  readonly activeRecordId: string | null;
  readonly activeRecord: SourcingRecord | null;
  readonly effectiveCurrency: string | null;
  readonly packCost: PackCostBreakdown | null;
  readonly convertedPackCost: {
    readonly currency: string;
    readonly actualPurchaseCost: number;
    readonly proratedUnitCost: number;
    readonly fxRate: number;
    readonly fxAsOf: string;
  } | null;
  readonly specComparison: SpecComparisonResult | null;
  readonly pendingSubstitutes: readonly PendingSubstituteSummary[];
  readonly rejectedRecordIds: readonly string[];
  readonly freshnessWarnings: readonly LineFreshnessWarning[];
}

export interface BudgetEvaluation {
  readonly limitAmount: number;
  readonly currency: string;
  readonly committedActualTotal: number;
  readonly committedProratedTotal: number;
  readonly withinBudget: boolean;
  readonly overageAmount: number;
  readonly excludedPendingCount: number;
  readonly unconvertedForeignCount: number;
}

export interface BomSourcingRollupReport {
  readonly schema: typeof BOM_SOURCING_ROLLUP_SCHEMA;
  readonly version: 1;
  readonly approvalPolicy: SourcingApprovalPolicy;
  readonly approvalNotice: string;
  readonly targetCurrency: string | null;
  readonly lines: readonly BomSourcingLineRollup[];
  readonly totalsByCurrency: Readonly<Record<string, CurrencySourcingTotal>>;
  readonly committedLineCount: number;
  readonly pendingApprovalLineCount: number;
  readonly unpricedLineCount: number;
  readonly pendingSubstitutes: readonly PendingSubstituteSummary[];
  readonly excludedUnapprovedCount: number;
  readonly excludedPendingCount: number;
  readonly excludedRejectedCount: number;
  readonly unconvertedForeignLines: readonly UnconvertedForeignLine[];
  readonly mixedCurrencyDetected: boolean;
  readonly freshnessWarnings: readonly LineFreshnessWarning[];
  readonly budget?: BudgetEvaluation;
  readonly digest: string;
}

const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;
const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;
const round2 = (v: number): number => Math.round(v * 1e2) / 1e2;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertSafeObjectKeys(obj: unknown, label: string): Record<string, unknown> {
  if (!isPlainRecord(obj)) {
    throw new SourcingApprovalError('INVALID_INPUT', `${label} must be a plain object.`);
  }
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new SourcingApprovalError('UNSAFE_KEY', `${label} contains forbidden property key "${key}".`, { key, label });
    }
  }
  return obj;
}

function requireNonBlankString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new SourcingApprovalError('INVALID_INPUT', `${field} must be a non-empty string.`, { field });
  }
  const trimmed = value.trim();
  if (FORBIDDEN_KEYS.has(trimmed)) {
    throw new SourcingApprovalError('UNSAFE_KEY', `${field} cannot use reserved identifier "${trimmed}".`, { field, value: trimmed });
  }
  return trimmed;
}

function optionalTrimmedString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new SourcingApprovalError('INVALID_INPUT', `${field} must be a string when provided.`, { field });
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeCurrency(value: unknown, field = 'currency'): string {
  const raw = requireNonBlankString(value, field).toUpperCase();
  if (!CURRENCY_RE.test(raw)) {
    throw new SourcingApprovalError('INVALID_INPUT', `${field} must be a 3-6 letter currency code (e.g. USD, KRW, EUR).`, { field, value: raw });
  }
  return raw;
}

function parseIsoDateMs(value: unknown, field: string): { iso: string; ms: number } {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new SourcingApprovalError('INVALID_DATE', `${field} must be a valid ISO-8601 date string.`, { field });
  }
  const raw = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(raw)) {
    throw new SourcingApprovalError('INVALID_DATE', `${field} "${raw}" is not a valid ISO-8601 date.`, { field, value: raw });
  }
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    throw new SourcingApprovalError('INVALID_DATE', `${field} "${raw}" cannot be parsed as a valid date.`, { field, value: raw });
  }
  // Reject calendar rollover dates such as 2026-02-31
  const datePrefix = raw.slice(0, 10);
  const check = new Date(Date.parse(`${datePrefix}T00:00:00.000Z`));
  if (check.toISOString().slice(0, 10) !== datePrefix) {
    throw new SourcingApprovalError('INVALID_DATE', `${field} "${raw}" is not a real calendar date.`, { field, value: raw });
  }
  return { iso: raw, ms };
}

function resolveNowMs(now?: string | Date): number {
  if (now === undefined) return Date.now();
  if (now instanceof Date) {
    const ms = now.getTime();
    if (!Number.isFinite(ms)) {
      throw new SourcingApprovalError('INVALID_DATE', 'options.now must be a valid Date.');
    }
    return ms;
  }
  return parseIsoDateMs(now, 'options.now').ms;
}

function resolveStaleAfterDays(staleAfterDays?: number): number {
  if (staleAfterDays === undefined) return DEFAULT_SOURCING_STALE_DAYS;
  if (typeof staleAfterDays !== 'number' || !Number.isFinite(staleAfterDays) || staleAfterDays <= 0) {
    throw new SourcingApprovalError('INVALID_INPUT', 'staleAfterDays must be a positive finite number.', { staleAfterDays });
  }
  return staleAfterDays;
}

function sanitizeSpecMap(
  input: Readonly<Record<string, SourcingSpecValue>> | undefined,
  label: string,
): Readonly<Record<string, SourcingSpecValue>> {
  if (input === undefined) return Object.freeze({});
  const raw = assertSafeObjectKeys(input, label);
  const out: Record<string, SourcingSpecValue> = Object.create(null);
  for (const key of Object.keys(raw).sort()) {
    const v = raw[key];
    if (v === undefined || v === null) continue;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) {
        throw new SourcingApprovalError('INVALID_INPUT', `${label}.${key} must be a finite number.`, { label, key });
      }
      out[key] = Object.is(v, -0) ? 0 : v;
    } else if (typeof v === 'boolean') {
      out[key] = v;
    } else if (typeof v === 'string') {
      const trimmed = v.trim();
      if (trimmed.length > 0) out[key] = trimmed;
    } else {
      throw new SourcingApprovalError('INVALID_INPUT', `${label}.${key} must be a string, finite number, or boolean.`, { label, key });
    }
  }
  // Convert null-prototype dict into a clean plain object for JSON/spread ergonomics
  const plain: Record<string, SourcingSpecValue> = {};
  for (const key of Object.keys(out)) plain[key] = out[key];
  return Object.freeze(plain);
}

function validateFxRate(
  fx: SourcingFxRate | undefined,
  sourceCurrency: string,
  nowMs: number,
): SourcingFxRate | undefined {
  if (fx === undefined) return undefined;
  assertSafeObjectKeys(fx, 'fxRate');
  if (typeof fx.rate !== 'number' || !Number.isFinite(fx.rate) || fx.rate <= 0) {
    throw new SourcingApprovalError('INVALID_FX_RATE', 'fxRate.rate must be a positive finite number.', { rate: fx.rate });
  }
  const toCurrency = normalizeCurrency(fx.toCurrency, 'fxRate.toCurrency');
  if (toCurrency === sourceCurrency) {
    throw new SourcingApprovalError('INVALID_FX_RATE', `fxRate.toCurrency (${toCurrency}) must differ from listing currency.`, {
      sourceCurrency,
      toCurrency,
    });
  }
  const parsed = parseIsoDateMs(fx.asOf, 'fxRate.asOf');
  if (parsed.ms > nowMs) {
    throw new SourcingApprovalError('FUTURE_CAPTURED_DATE', `fxRate.asOf (${parsed.iso}) cannot be in the future.`, {
      asOf: parsed.iso,
    });
  }
  return Object.freeze({ rate: fx.rate, toCurrency, asOf: parsed.iso });
}

function specValuesEqual(a: SourcingSpecValue, b: SourcingSpecValue): boolean {
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b) <= 1e-9;
  }
  if (typeof a === 'boolean' && typeof b === 'boolean') {
    return a === b;
  }
  if (typeof a === 'string' && typeof b === 'string') {
    return a.trim().toLowerCase() === b.trim().toLowerCase();
  }
  return false;
}

/**
 * Compare required BOM row specifications against a candidate listing's stated specifications.
 * Missing or blank attributes on the listing are classified as `unspecified` and NEVER treated as a match.
 */
export function compareSourcingSpecs(
  requiredSpecs: Readonly<Record<string, SourcingSpecValue>> | undefined,
  statedSpecs: Readonly<Record<string, SourcingSpecValue>> | undefined,
): SpecComparisonResult {
  const req = sanitizeSpecMap(requiredSpecs, 'requiredSpecs');
  const stated = sanitizeSpecMap(statedSpecs, 'statedSpecs');
  const items: SpecComparisonItem[] = [];
  const matchedKeys: string[] = [];
  const mismatchedKeys: string[] = [];
  const unspecifiedKeys: string[] = [];

  for (const key of Object.keys(req).sort()) {
    const expected = req[key];
    if (!Object.hasOwn(stated, key)) {
      items.push({ key, required: expected, stated: null, status: 'unspecified' });
      unspecifiedKeys.push(key);
      continue;
    }
    const actual = stated[key];
    if (specValuesEqual(expected, actual)) {
      items.push({ key, required: expected, stated: actual, status: 'match' });
      matchedKeys.push(key);
    } else {
      items.push({ key, required: expected, stated: actual, status: 'mismatch' });
      mismatchedKeys.push(key);
    }
  }

  const extraStatedKeys = Object.keys(stated)
    .filter(k => !Object.hasOwn(req, k))
    .sort();
  const hasSpecGap = mismatchedKeys.length > 0 || unspecifiedKeys.length > 0;

  return Object.freeze({
    items: Object.freeze(items),
    matchedKeys: Object.freeze(matchedKeys),
    mismatchedKeys: Object.freeze(mismatchedKeys),
    unspecifiedKeys: Object.freeze(unspecifiedKeys),
    extraStatedKeys: Object.freeze(extraStatedKeys),
    hasSpecGap,
    compatible: !hasSpecGap,
  });
}

/**
 * Compute pack-rounded actual purchase cost, prorated unit cost, and surplus units.
 */
export function computePackCost(requiredQty: number, packSize: number, packPrice: number): PackCostBreakdown {
  if (typeof requiredQty !== 'number' || !Number.isInteger(requiredQty) || requiredQty < 1) {
    throw new SourcingApprovalError('INVALID_QUANTITY', 'requiredQty must be a positive integer (>= 1).', { requiredQty });
  }
  if (typeof packSize !== 'number' || !Number.isInteger(packSize) || packSize < 1) {
    throw new SourcingApprovalError('INVALID_PACK_SIZE', 'packSize must be a positive integer (>= 1).', { packSize });
  }
  if (typeof packPrice !== 'number' || !Number.isFinite(packPrice) || packPrice < 0) {
    throw new SourcingApprovalError('INVALID_PRICE', 'packPrice must be a non-negative finite number.', { packPrice });
  }
  const packsRequired = Math.ceil(requiredQty / packSize);
  const purchasedQty = packsRequired * packSize;
  const surplusQty = purchasedQty - requiredQty;
  const unitPrice = round6(packPrice / packSize);
  const actualPurchaseCost = round4(packsRequired * packPrice);
  const proratedUnitCost = round4((packPrice / packSize) * requiredQty);
  return Object.freeze({
    requiredQty,
    packSize,
    packPrice,
    unitPrice,
    packsRequired,
    purchasedQty,
    surplusQty,
    actualPurchaseCost,
    proratedUnitCost,
  });
}

/**
 * Check sourcing record freshness relative to `options.now` (rejecting future dates and flagging stale listings).
 */
export function evaluateSourcingFreshness(
  capturedAt: string,
  options: SourcingTimeOptions = {},
): SourcingFreshnessReport {
  const parsed = parseIsoDateMs(capturedAt, 'capturedAt');
  const nowMs = resolveNowMs(options.now);
  if (parsed.ms > nowMs) {
    throw new SourcingApprovalError('FUTURE_CAPTURED_DATE', `capturedAt (${parsed.iso}) cannot be in the future.`, {
      capturedAt: parsed.iso,
    });
  }
  const staleAfterDays = resolveStaleAfterDays(options.staleAfterDays);
  const ageDays = round2(Math.max(0, (nowMs - parsed.ms) / MS_PER_DAY));
  const stale = ageDays > staleAfterDays;
  return Object.freeze({
    capturedAt: parsed.iso,
    ageDays,
    staleAfterDays,
    stale,
    warning: stale
      ? `Sourcing listing captured ${ageDays} days ago (${parsed.iso}) exceeds ${staleAfterDays}-day freshness threshold.`
      : null,
  });
}

/**
 * Construct a validated, immutable BOM sourcing record with derived unit price,
 * spec comparison, initial approval gate status, and SHA-256 provenance digest.
 */
export function createSourcingRecord(
  input: CreateSourcingRecordInput,
  options: SourcingTimeOptions = {},
): SourcingRecord {
  assertSafeObjectKeys(input, 'sourcingRecord');
  const partId = requireNonBlankString(input.partId, 'partId');
  const vendor = requireNonBlankString(input.vendor, 'vendor');
  const mpn = optionalTrimmedString(input.mpn, 'mpn');
  const sku = optionalTrimmedString(input.sku, 'sku');
  const listingUrl = optionalTrimmedString(input.listingUrl, 'listingUrl');
  const specSource = optionalTrimmedString(input.specSource, 'specSource');
  if (!listingUrl && !specSource) {
    throw new SourcingApprovalError('INVALID_INPUT', 'Either listingUrl or specSource must be a non-empty string.', { partId, vendor });
  }
  if (typeof input.packSize !== 'number' || !Number.isInteger(input.packSize) || input.packSize < 1) {
    throw new SourcingApprovalError('INVALID_PACK_SIZE', 'packSize must be a positive integer (>= 1).', { packSize: input.packSize });
  }
  if (typeof input.packPrice !== 'number' || !Number.isFinite(input.packPrice) || input.packPrice < 0) {
    throw new SourcingApprovalError('INVALID_PRICE', 'packPrice must be a non-negative finite number.', { packPrice: input.packPrice });
  }
  const currency = normalizeCurrency(input.currency, 'currency');
  const nowMs = resolveNowMs(options.now);
  const captured = parseIsoDateMs(input.capturedAt, 'capturedAt');
  if (captured.ms > nowMs) {
    throw new SourcingApprovalError('FUTURE_CAPTURED_DATE', `capturedAt (${captured.iso}) cannot be in the future.`, {
      capturedAt: captured.iso,
    });
  }
  const fxRate = validateFxRate(input.fxRate, currency, nowMs);
  let leadTimeDays: number | undefined;
  if (input.leadTimeDays !== undefined) {
    if (typeof input.leadTimeDays !== 'number' || !Number.isFinite(input.leadTimeDays) || input.leadTimeDays < 0) {
      throw new SourcingApprovalError('INVALID_LEAD_TIME', 'leadTimeDays must be a non-negative finite number.', {
        leadTimeDays: input.leadTimeDays,
      });
    }
    leadTimeDays = Object.is(input.leadTimeDays, -0) ? 0 : input.leadTimeDays;
  }

  const recordedBy: SourcingRecordedBy = input.recordedBy ?? 'agent';
  if (!VALID_RECORDED_BY.has(recordedBy)) {
    throw new SourcingApprovalError('INVALID_RECORDED_BY', `recordedBy must be "user", "agent", or "catalog".`, { recordedBy });
  }

  const statedSpecs = sanitizeSpecMap(input.statedSpecs, 'statedSpecs');
  const specComparison = compareSourcingSpecs(input.requiredSpecs, statedSpecs);
  const isSubstitute = input.isSubstitute === true || specComparison.hasSpecGap;
  // Substitutes and any spec-gapped listing ALWAYS start in pending_approval (never auto-approved).
  const approvalStatus: SourcingApprovalStatus = isSubstitute ? 'pending_approval' : 'not_required';
  const unitPrice = round6(input.packPrice / input.packSize);
  const notes = optionalTrimmedString(input.notes, 'notes');

  const provenanceCore = {
    partId,
    vendor,
    ...(mpn ? { mpn } : {}),
    ...(sku ? { sku } : {}),
    ...(listingUrl ? { listingUrl } : {}),
    ...(specSource ? { specSource } : {}),
    packSize: input.packSize,
    packPrice: Object.is(input.packPrice, -0) ? 0 : input.packPrice,
    unitPrice,
    currency,
    ...(fxRate ? { fxRate } : {}),
    ...(leadTimeDays !== undefined ? { leadTimeDays } : {}),
    statedSpecs,
    capturedAt: captured.iso,
    recordedBy,
    isSubstitute,
    ...(notes ? { notes } : {}),
  };
  const digest = digestOf(provenanceCore);
  const id = input.id !== undefined ? requireNonBlankString(input.id, 'id') : `src_${digest.slice(0, 12)}`;

  return Object.freeze({
    id,
    ...provenanceCore,
    specComparison,
    approvalStatus,
    approvalPolicy: 'user_only' as const,
    digest,
  });
}

/**
 * Create a new empty (or pre-seeded) immutable BOM sourcing ledger.
 */
export function createSourcingLedger(initialRecords: readonly SourcingRecord[] = []): SourcingLedger {
  const seen = new Set<string>();
  const records: SourcingRecord[] = [];
  for (const r of initialRecords) {
    assertSafeObjectKeys(r, 'initialRecord');
    if (seen.has(r.id)) {
      throw new SourcingApprovalError('DUPLICATE_RECORD_ID', `Duplicate sourcing record id "${r.id}".`, { id: r.id });
    }
    seen.add(r.id);
    records.push(r);
  }
  return Object.freeze({
    schema: BOM_SOURCING_LEDGER_SCHEMA,
    version: 1,
    approvalPolicy: 'user_only' as const,
    records: Object.freeze(records),
    auditLog: Object.freeze([]),
  });
}

function assertValidLedger(ledger: SourcingLedger): void {
  if (!ledger || typeof ledger !== 'object' || !Array.isArray(ledger.records) || !Array.isArray(ledger.auditLog)) {
    throw new SourcingApprovalError('INVALID_INPUT', 'Expected a valid SourcingLedger object.');
  }
}

function recomputeRecordDigest(record: SourcingRecord): string {
  return digestOf({
    partId: record.partId,
    vendor: record.vendor,
    ...(record.mpn ? { mpn: record.mpn } : {}),
    ...(record.sku ? { sku: record.sku } : {}),
    ...(record.listingUrl ? { listingUrl: record.listingUrl } : {}),
    ...(record.specSource ? { specSource: record.specSource } : {}),
    packSize: record.packSize,
    packPrice: Object.is(record.packPrice, -0) ? 0 : record.packPrice,
    unitPrice: record.unitPrice,
    currency: record.currency,
    ...(record.fxRate ? { fxRate: record.fxRate } : {}),
    ...(record.leadTimeDays !== undefined ? { leadTimeDays: record.leadTimeDays } : {}),
    statedSpecs: record.statedSpecs,
    capturedAt: record.capturedAt,
    recordedBy: record.recordedBy,
    isSubstitute: record.isSubstitute,
    ...(record.notes ? { notes: record.notes } : {}),
  });
}

/**
 * Verify a SourcingRecord's provenance digest and approval decision integrity
 * so tampered or forged pre-approved records cannot bypass the approval gate.
 */
export function verifySourcingRecordIntegrity(record: SourcingRecord): void {
  assertSafeObjectKeys(record, 'sourcingRecord');
  const expectedDigest = recomputeRecordDigest(record);
  if (record.digest !== expectedDigest) {
    throw new SourcingApprovalError(
      'INVALID_INPUT',
      `Sourcing record "${record.id}" failed SHA-256 provenance integrity check.`,
      { recordId: record.id },
    );
  }
  if (record.approvalStatus === 'approved' || record.approvalStatus === 'rejected') {
    const dec = record.approvalDecision;
    if (!dec || dec.status !== record.approvalStatus || dec.actorRole !== 'user') {
      throw new SourcingApprovalError(
        'INVALID_INPUT',
        `Sourcing record "${record.id}" has status "${record.approvalStatus}" without a valid user approval decision.`,
        { recordId: record.id, approvalStatus: record.approvalStatus },
      );
    }
    const expectedDecDigest = digestOf({
      status: dec.status,
      actor: dec.actor,
      actorRole: 'user' as const,
      reason: dec.reason,
      decidedAt: dec.decidedAt,
      recordId: record.id,
      recordDigest: record.digest,
    });
    if (dec.digest !== expectedDecDigest) {
      throw new SourcingApprovalError(
        'INVALID_INPUT',
        `Sourcing record "${record.id}" failed approval decision SHA-256 integrity check.`,
        { recordId: record.id },
      );
    }
  }
}

function isSourcingRecord(value: SourcingRecord | CreateSourcingRecordInput): value is SourcingRecord {
  return (
    isPlainRecord(value)
    && typeof value.digest === 'string'
    && /^[a-f0-9]{64}$/.test(value.digest)
    && typeof value.approvalStatus === 'string'
    && typeof value.unitPrice === 'number'
  );
}

/**
 * Attach a validated sourcing record (or raw input) to a ledger immutably.
 */
export function attachSourcingRecord(
  ledger: SourcingLedger,
  recordOrInput: SourcingRecord | CreateSourcingRecordInput,
  options: SourcingTimeOptions = {},
): { readonly ledger: SourcingLedger; readonly record: SourcingRecord } {
  assertValidLedger(ledger);
  let record: SourcingRecord;
  if (isSourcingRecord(recordOrInput)) {
    verifySourcingRecordIntegrity(recordOrInput);
    record = recordOrInput;
  } else {
    record = createSourcingRecord(recordOrInput, options);
  }

  if (ledger.records.some(r => r.id === record.id)) {
    throw new SourcingApprovalError('DUPLICATE_RECORD_ID', `Sourcing record "${record.id}" already exists in ledger.`, {
      recordId: record.id,
    });
  }

  const auditPayload = {
    seq: ledger.auditLog.length + 1,
    action: (record.isSubstitute ? 'substitute_proposed' : 'attached') as SourcingAuditEntry['action'],
    recordId: record.id,
    partId: record.partId,
    actor: record.recordedBy,
    actorRole: record.recordedBy,
    at: record.capturedAt,
  };
  const auditEntry: SourcingAuditEntry = Object.freeze({
    ...auditPayload,
    digest: digestOf({ ...auditPayload, recordDigest: record.digest }),
  });

  const nextLedger: SourcingLedger = Object.freeze({
    ...ledger,
    records: Object.freeze([...ledger.records, record]),
    auditLog: Object.freeze([...ledger.auditLog, auditEntry]),
  });

  return Object.freeze({ ledger: nextLedger, record });
}

/**
 * Explicitly propose a substitute vendor listing for a BOM part.
 * Always forces `isSubstitute: true` and `approvalStatus: 'pending_approval'` (NEVER auto-approved).
 */
export function proposeSubstitutePart(
  ledger: SourcingLedger,
  input: Omit<CreateSourcingRecordInput, 'isSubstitute'>,
  options: SourcingTimeOptions = {},
): { readonly ledger: SourcingLedger; readonly record: SourcingRecord } {
  assertValidLedger(ledger);
  const record = createSourcingRecord({ ...input, isSubstitute: true }, options);
  return attachSourcingRecord(ledger, record, options);
}

function assertUserApprovalActor(actor: unknown, actorRole: unknown): string {
  if (actorRole !== undefined && actorRole !== 'user') {
    throw new SourcingApprovalError(
      'AGENT_APPROVAL_FORBIDDEN',
      'Substitute part approval and rejection are user-only actions; agents may propose listings and query status, never self-approve.',
      { actorRole },
    );
  }
  return requireNonBlankString(actor, 'actor');
}

/**
 * Explicitly approve a pending substitute part proposal (user-only action).
 * Transitions `pending_approval` -> `approved`, records an immutable audit trail entry + SHA-256 digest.
 */
export function approveSubstitutePart(
  ledger: SourcingLedger,
  input: ApproveSubstituteInput,
  options: SourcingTimeOptions = {},
): { readonly ledger: SourcingLedger; readonly record: SourcingRecord; readonly decision: SubstituteApprovalDecision } {
  assertValidLedger(ledger);
  assertSafeObjectKeys(input, 'approveSubstituteInput');
  const recordId = requireNonBlankString(input.recordId, 'recordId');
  const actor = assertUserApprovalActor(input.actor, input.actorRole);
  const reason = requireNonBlankString(input.reason, 'reason');
  const nowMs = resolveNowMs(options.now);
  const parsed = parseIsoDateMs(input.approvedAt, 'approvedAt');
  if (parsed.ms > nowMs) {
    throw new SourcingApprovalError('FUTURE_CAPTURED_DATE', `approvedAt (${parsed.iso}) cannot be in the future.`, {
      approvedAt: parsed.iso,
    });
  }

  const idx = ledger.records.findIndex(r => r.id === recordId);
  if (idx < 0) {
    throw new SourcingApprovalError('RECORD_NOT_FOUND', `Sourcing record "${recordId}" was not found.`, { recordId });
  }
  const existing = ledger.records[idx];
  verifySourcingRecordIntegrity(existing);
  const effectiveSpec = input.requiredSpecs !== undefined
    ? compareSourcingSpecs(input.requiredSpecs, existing.statedSpecs)
    : existing.specComparison;
  if (existing.approvalStatus === 'approved') {
    throw new SourcingApprovalError('ALREADY_APPROVED', `Sourcing record "${recordId}" is already approved.`, { recordId });
  }
  if (existing.approvalStatus === 'rejected') {
    throw new SourcingApprovalError(
      'CANNOT_APPROVE_REJECTED',
      `Sourcing record "${recordId}" was rejected and cannot be re-approved; submit a new substitute proposal instead.`,
      { recordId },
    );
  }
  const canApproveFromSpecGap = existing.approvalStatus === 'not_required' && effectiveSpec.hasSpecGap;
  if (existing.approvalStatus !== 'pending_approval' && !canApproveFromSpecGap) {
    throw new SourcingApprovalError(
      'NOT_PENDING_APPROVAL',
      `Sourcing record "${recordId}" is not pending approval (status: ${existing.approvalStatus}).`,
      { recordId, status: existing.approvalStatus },
    );
  }

  const baseRecord: SourcingRecord = canApproveFromSpecGap
    ? Object.freeze({
        ...existing,
        isSubstitute: true,
        specComparison: effectiveSpec,
        digest: recomputeRecordDigest({ ...existing, isSubstitute: true }),
      })
    : existing;

  const decisionCore = {
    status: 'approved' as const,
    actor,
    actorRole: 'user' as const,
    reason,
    decidedAt: parsed.iso,
    recordId: baseRecord.id,
    recordDigest: baseRecord.digest,
  };
  const decision: SubstituteApprovalDecision = Object.freeze({
    status: 'approved',
    actor,
    actorRole: 'user',
    reason,
    decidedAt: parsed.iso,
    digest: digestOf(decisionCore),
  });

  const updatedRecord: SourcingRecord = Object.freeze({
    ...baseRecord,
    specComparison: effectiveSpec,
    approvalStatus: 'approved',
    approvalDecision: decision,
  });

  const nextRecords = ledger.records.slice();
  nextRecords[idx] = updatedRecord;

  const auditEntry: SourcingAuditEntry = Object.freeze({
    seq: ledger.auditLog.length + 1,
    action: 'substitute_approved',
    recordId: updatedRecord.id,
    partId: updatedRecord.partId,
    actor,
    actorRole: 'user',
    at: parsed.iso,
    reason,
    digest: decision.digest,
  });

  const nextLedger: SourcingLedger = Object.freeze({
    ...ledger,
    records: Object.freeze(nextRecords),
    auditLog: Object.freeze([...ledger.auditLog, auditEntry]),
  });

  return Object.freeze({ ledger: nextLedger, record: updatedRecord, decision });
}

/**
 * Explicitly reject a pending substitute part proposal (user-only action).
 * Transitions `pending_approval` -> `rejected`. Rejected records remain excluded from totals
 * and cannot be silently re-approved.
 */
export function rejectSubstitutePart(
  ledger: SourcingLedger,
  input: RejectSubstituteInput,
  options: SourcingTimeOptions = {},
): { readonly ledger: SourcingLedger; readonly record: SourcingRecord; readonly decision: SubstituteApprovalDecision } {
  assertValidLedger(ledger);
  assertSafeObjectKeys(input, 'rejectSubstituteInput');
  const recordId = requireNonBlankString(input.recordId, 'recordId');
  const actor = assertUserApprovalActor(input.actor, input.actorRole);
  const reason = requireNonBlankString(input.reason, 'reason');
  const nowMs = resolveNowMs(options.now);
  const parsed = parseIsoDateMs(input.rejectedAt, 'rejectedAt');
  if (parsed.ms > nowMs) {
    throw new SourcingApprovalError('FUTURE_CAPTURED_DATE', `rejectedAt (${parsed.iso}) cannot be in the future.`, {
      rejectedAt: parsed.iso,
    });
  }

  const idx = ledger.records.findIndex(r => r.id === recordId);
  if (idx < 0) {
    throw new SourcingApprovalError('RECORD_NOT_FOUND', `Sourcing record "${recordId}" was not found.`, { recordId });
  }
  const existing = ledger.records[idx];
  verifySourcingRecordIntegrity(existing);
  const effectiveSpec = input.requiredSpecs !== undefined
    ? compareSourcingSpecs(input.requiredSpecs, existing.statedSpecs)
    : existing.specComparison;
  if (existing.approvalStatus === 'rejected') {
    throw new SourcingApprovalError('ALREADY_REJECTED', `Sourcing record "${recordId}" is already rejected.`, { recordId });
  }
  const canRejectFromSpecGap = existing.approvalStatus === 'not_required' && effectiveSpec.hasSpecGap;
  if (existing.approvalStatus !== 'pending_approval' && !canRejectFromSpecGap) {
    throw new SourcingApprovalError(
      'NOT_PENDING_APPROVAL',
      `Sourcing record "${recordId}" is not pending approval (status: ${existing.approvalStatus}).`,
      { recordId, status: existing.approvalStatus },
    );
  }

  const baseRecord: SourcingRecord = canRejectFromSpecGap
    ? Object.freeze({
        ...existing,
        isSubstitute: true,
        specComparison: effectiveSpec,
        digest: recomputeRecordDigest({ ...existing, isSubstitute: true }),
      })
    : existing;

  const decisionCore = {
    status: 'rejected' as const,
    actor,
    actorRole: 'user' as const,
    reason,
    decidedAt: parsed.iso,
    recordId: baseRecord.id,
    recordDigest: baseRecord.digest,
  };
  const decision: SubstituteApprovalDecision = Object.freeze({
    status: 'rejected',
    actor,
    actorRole: 'user',
    reason,
    decidedAt: parsed.iso,
    digest: digestOf(decisionCore),
  });

  const updatedRecord: SourcingRecord = Object.freeze({
    ...baseRecord,
    specComparison: effectiveSpec,
    approvalStatus: 'rejected',
    approvalDecision: decision,
  });

  const nextRecords = ledger.records.slice();
  nextRecords[idx] = updatedRecord;

  const auditEntry: SourcingAuditEntry = Object.freeze({
    seq: ledger.auditLog.length + 1,
    action: 'substitute_rejected',
    recordId: updatedRecord.id,
    partId: updatedRecord.partId,
    actor,
    actorRole: 'user',
    at: parsed.iso,
    reason,
    digest: decision.digest,
  });

  const nextLedger: SourcingLedger = Object.freeze({
    ...ledger,
    records: Object.freeze(nextRecords),
    auditLog: Object.freeze([...ledger.auditLog, auditEntry]),
  });

  return Object.freeze({ ledger: nextLedger, record: updatedRecord, decision });
}

/**
 * Roll up committed BOM sourcing totals across purchase lines.
 *
 * Non-negotiable invariants:
 * 1. Unapproved substitutes (`pending_approval` and `rejected`, as well as any unapproved
 *    record whose stated specs have a mismatch or unspecified gap against `line.requiredSpecs`)
 *    are STRICTLY EXCLUDED from committed totals and budget evaluation.
 * 2. Pack-unit purchase cost (`ceil(qty / packSize) * packPrice`) is always computed
 *    separately from prorated unit cost, together with surplus quantity.
 * 3. Cross-currency listings are converted ONLY when an explicit FX rate + non-future `asOf`
 *    date matching the target currency are recorded; otherwise currencies are reported separately.
 */
export function rollupApprovedSourcingTotals(
  lines: readonly BomSourcingLineInput[],
  ledgerOrRecords: SourcingLedger | readonly SourcingRecord[],
  options: RollupSourcingOptions = {},
): BomSourcingRollupReport {
  if (!Array.isArray(lines)) {
    throw new SourcingApprovalError('INVALID_INPUT', 'lines must be an array of BOM sourcing line inputs.');
  }
  let records: readonly SourcingRecord[];
  if (Array.isArray(ledgerOrRecords)) {
    records = ledgerOrRecords;
  } else {
    const ledger = ledgerOrRecords as SourcingLedger;
    assertValidLedger(ledger);
    records = ledger.records;
  }

  const nowMs = resolveNowMs(options.now);
  const staleAfterDays = resolveStaleAfterDays(options.staleAfterDays);
  const targetCurrency = options.targetCurrency !== undefined
    ? normalizeCurrency(options.targetCurrency, 'options.targetCurrency')
    : null;

  let budgetSpec: { amount: number; currency: string } | undefined;
  if (options.budgetLimit !== undefined) {
    assertSafeObjectKeys(options.budgetLimit, 'options.budgetLimit');
    if (typeof options.budgetLimit.amount !== 'number' || !Number.isFinite(options.budgetLimit.amount) || options.budgetLimit.amount < 0) {
      throw new SourcingApprovalError('INVALID_PRICE', 'options.budgetLimit.amount must be a non-negative finite number.', {
        amount: options.budgetLimit.amount,
      });
    }
    budgetSpec = {
      amount: options.budgetLimit.amount,
      currency: normalizeCurrency(options.budgetLimit.currency, 'options.budgetLimit.currency'),
    };
  }

  const byPart = new Map<string, SourcingRecord[]>();
  for (const r of records) {
    verifySourcingRecordIntegrity(r);
    const list = byPart.get(r.partId);
    if (list) list.push(r);
    else byPart.set(r.partId, [r]);
  }

  const lineRollups: BomSourcingLineRollup[] = [];
  const totalsMutable = new Map<string, { actualPurchaseTotal: number; proratedUnitTotal: number; committedLineCount: number; totalSurplusUnits: number }>();
  const allPending: PendingSubstituteSummary[] = [];
  const unconvertedForeignLines: UnconvertedForeignLine[] = [];
  const allFreshnessWarnings: LineFreshnessWarning[] = [];

  let committedLineCount = 0;
  let pendingApprovalLineCount = 0;
  let unpricedLineCount = 0;
  let excludedPendingCount = 0;
  let excludedRejectedCount = 0;

  for (const line of lines) {
    assertSafeObjectKeys(line, 'bomLine');
    const partId = requireNonBlankString(line.partId, 'line.partId');
    const item = optionalTrimmedString(line.item, 'line.item') ?? partId;
    if (typeof line.qty !== 'number' || !Number.isInteger(line.qty) || line.qty < 1) {
      throw new SourcingApprovalError('INVALID_QUANTITY', `BOM line "${partId}" qty must be a positive integer (>= 1).`, {
        partId,
        qty: line.qty,
      });
    }
    const lineCurrency = line.currency !== undefined ? normalizeCurrency(line.currency, 'line.currency') : null;
    const expectedCurrency = targetCurrency ?? lineCurrency;
    const candidates = byPart.get(partId) ?? [];

    const eligible: Array<{ record: SourcingRecord; spec: SpecComparisonResult; index: number }> = [];
    const linePending: PendingSubstituteSummary[] = [];
    const lineRejectedIds: string[] = [];
    const lineFreshness: LineFreshnessWarning[] = [];

    for (let i = 0; i < candidates.length; i++) {
      const rec = candidates[i];
      const freshness = evaluateSourcingFreshness(rec.capturedAt, { now: new Date(nowMs), staleAfterDays });
      if (freshness.stale && freshness.warning) {
        const fw: LineFreshnessWarning = Object.freeze({
          partId,
          recordId: rec.id,
          vendor: rec.vendor,
          capturedAt: rec.capturedAt,
          ageDays: freshness.ageDays,
          staleAfterDays: freshness.staleAfterDays,
          warning: freshness.warning,
        });
        lineFreshness.push(fw);
        allFreshnessWarnings.push(fw);
      }

      const effectiveSpec = line.requiredSpecs !== undefined
        ? compareSourcingSpecs(line.requiredSpecs, rec.statedSpecs)
        : rec.specComparison;

      if (rec.approvalStatus === 'rejected') {
        lineRejectedIds.push(rec.id);
        excludedRejectedCount += 1;
        continue;
      }

      // Guard: even if record was created before line.requiredSpecs existed, any spec gap without approval
      // is gated as pending_approval and excluded from committed totals.
      const needsApproval =
        rec.approvalStatus === 'pending_approval'
        || (rec.approvalStatus !== 'approved' && (rec.isSubstitute || effectiveSpec.hasSpecGap));

      if (needsApproval) {
        const pendingSummary: PendingSubstituteSummary = Object.freeze({
          recordId: rec.id,
          partId,
          vendor: rec.vendor,
          ...(rec.mpn ? { mpn: rec.mpn } : {}),
          ...(rec.sku ? { sku: rec.sku } : {}),
          ...(rec.listingUrl ? { listingUrl: rec.listingUrl } : {}),
          ...(rec.specSource ? { specSource: rec.specSource } : {}),
          packSize: rec.packSize,
          packPrice: rec.packPrice,
          unitPrice: rec.unitPrice,
          currency: rec.currency,
          approvalStatus: 'pending_approval',
          approvalPolicy: 'user_only',
          specComparison: effectiveSpec,
          candidatePackCost: computePackCost(line.qty, rec.packSize, rec.packPrice),
          digest: rec.digest,
        });
        linePending.push(pendingSummary);
        allPending.push(pendingSummary);
        excludedPendingCount += 1;
        continue;
      }

      eligible.push({ record: rec, spec: effectiveSpec, index: i });
    }

    // Select active price source strictly from eligible (approved or spec-matched primary) records
    let chosen: { record: SourcingRecord; spec: SpecComparisonResult; index: number } | null = null;
    if (line.selectedRecordId !== undefined) {
      const selId = requireNonBlankString(line.selectedRecordId, 'line.selectedRecordId');
      chosen = eligible.find(e => e.record.id === selId) ?? null;
    } else if (eligible.length > 0) {
      const approvedSubs = eligible.filter(e => e.record.approvalStatus === 'approved');
      if (approvedSubs.length > 0) {
        approvedSubs.sort((a, b) => {
          const tA = a.record.approvalDecision ? Date.parse(a.record.approvalDecision.decidedAt) : 0;
          const tB = b.record.approvalDecision ? Date.parse(b.record.approvalDecision.decidedAt) : 0;
          if (tB !== tA) return tB - tA;
          return b.index - a.index;
        });
        chosen = approvedSubs[0];
      } else {
        // Spec-matched primary listings: prefer matching currency, then lowest actual pack purchase cost
        const ranked = eligible.slice().sort((a, b) => {
          const matchA = expectedCurrency && a.record.currency === expectedCurrency ? 0 : 1;
          const matchB = expectedCurrency && b.record.currency === expectedCurrency ? 0 : 1;
          if (matchA !== matchB) return matchA - matchB;
          const costA = computePackCost(line.qty, a.record.packSize, a.record.packPrice).actualPurchaseCost;
          const costB = computePackCost(line.qty, b.record.packSize, b.record.packPrice).actualPurchaseCost;
          if (costA !== costB) return costA - costB;
          return a.record.id.localeCompare(b.record.id);
        });
        chosen = ranked[0];
      }
    }

    if (!chosen) {
      const pricingStatus: LinePricingStatus = linePending.length > 0 ? 'pending_approval' : 'unpriced';
      if (pricingStatus === 'pending_approval') pendingApprovalLineCount += 1;
      else unpricedLineCount += 1;

      lineRollups.push(Object.freeze({
        partId,
        item,
        requiredQty: line.qty,
        pricingStatus,
        excludedFromTotal: true,
        activeRecordId: null,
        activeRecord: null,
        effectiveCurrency: expectedCurrency,
        packCost: null,
        convertedPackCost: null,
        specComparison: linePending[0]?.specComparison ?? null,
        pendingSubstitutes: Object.freeze(linePending),
        rejectedRecordIds: Object.freeze(lineRejectedIds),
        freshnessWarnings: Object.freeze(lineFreshness),
      }));
      continue;
    }

    committedLineCount += 1;
    const active = chosen.record;
    const packCost = computePackCost(line.qty, active.packSize, active.packPrice);

    let effectiveCurrency = active.currency;
    let committedActual = packCost.actualPurchaseCost;
    let committedProrated = packCost.proratedUnitCost;
    let convertedPackCost: BomSourcingLineRollup['convertedPackCost'] = null;

    if (expectedCurrency && active.currency !== expectedCurrency) {
      if (active.fxRate && active.fxRate.toCurrency === expectedCurrency) {
        // Re-validate FX asOf is not in future against rollup now
        const fxAsOf = parseIsoDateMs(active.fxRate.asOf, 'fxRate.asOf');
        if (fxAsOf.ms > nowMs) {
          throw new SourcingApprovalError('FUTURE_CAPTURED_DATE', `fxRate.asOf (${fxAsOf.iso}) cannot be in the future.`, {
            asOf: fxAsOf.iso,
          });
        }
        effectiveCurrency = expectedCurrency;
        committedActual = round4(packCost.actualPurchaseCost * active.fxRate.rate);
        committedProrated = round4(packCost.proratedUnitCost * active.fxRate.rate);
        convertedPackCost = Object.freeze({
          currency: expectedCurrency,
          actualPurchaseCost: committedActual,
          proratedUnitCost: committedProrated,
          fxRate: active.fxRate.rate,
          fxAsOf: active.fxRate.asOf,
        });
      } else {
        unconvertedForeignLines.push(Object.freeze({
          partId,
          recordId: active.id,
          listingCurrency: active.currency,
          expectedCurrency,
          actualPurchaseCost: packCost.actualPurchaseCost,
          proratedUnitCost: packCost.proratedUnitCost,
          reason: 'MISSING_FX_RATE_OR_DATE',
        }));
      }
    }

    const bucket = totalsMutable.get(effectiveCurrency) ?? {
      actualPurchaseTotal: 0,
      proratedUnitTotal: 0,
      committedLineCount: 0,
      totalSurplusUnits: 0,
    };
    bucket.actualPurchaseTotal = round4(bucket.actualPurchaseTotal + committedActual);
    bucket.proratedUnitTotal = round4(bucket.proratedUnitTotal + committedProrated);
    bucket.committedLineCount += 1;
    bucket.totalSurplusUnits += packCost.surplusQty;
    totalsMutable.set(effectiveCurrency, bucket);

    lineRollups.push(Object.freeze({
      partId,
      item,
      requiredQty: line.qty,
      pricingStatus: active.approvalStatus === 'approved' ? 'priced_substitute_approved' : 'priced_primary',
      excludedFromTotal: false,
      activeRecordId: active.id,
      activeRecord: active,
      effectiveCurrency,
      packCost,
      convertedPackCost,
      specComparison: chosen.spec,
      pendingSubstitutes: Object.freeze(linePending),
      rejectedRecordIds: Object.freeze(lineRejectedIds),
      freshnessWarnings: Object.freeze(lineFreshness),
    }));
  }

  const totalsByCurrency: Record<string, CurrencySourcingTotal> = {};
  for (const currency of [...totalsMutable.keys()].sort()) {
    const b = totalsMutable.get(currency)!;
    totalsByCurrency[currency] = Object.freeze({
      currency,
      actualPurchaseTotal: b.actualPurchaseTotal,
      proratedUnitTotal: b.proratedUnitTotal,
      committedLineCount: b.committedLineCount,
      totalSurplusUnits: b.totalSurplusUnits,
    });
  }

  let budget: BudgetEvaluation | undefined;
  if (budgetSpec) {
    const inCurrency = totalsByCurrency[budgetSpec.currency];
    const committedActualTotal = inCurrency?.actualPurchaseTotal ?? 0;
    const committedProratedTotal = inCurrency?.proratedUnitTotal ?? 0;
    const overageAmount = round4(Math.max(0, committedActualTotal - budgetSpec.amount));
    const unconvertedCount = Object.keys(totalsByCurrency)
      .filter(c => c !== budgetSpec.currency)
      .reduce((n, c) => n + totalsByCurrency[c].committedLineCount, 0);
    budget = Object.freeze({
      limitAmount: budgetSpec.amount,
      currency: budgetSpec.currency,
      committedActualTotal,
      committedProratedTotal,
      withinBudget: committedActualTotal <= budgetSpec.amount && unconvertedCount === 0,
      overageAmount,
      excludedPendingCount,
      unconvertedForeignCount: unconvertedCount,
    });
  }

  const reportCore = {
    schema: BOM_SOURCING_ROLLUP_SCHEMA,
    version: 1 as const,
    approvalPolicy: 'user_only' as const,
    approvalNotice: 'Substitute part approval is a user-only action. Unapproved substitutes are excluded from committed totals and budget evaluations until approved by a user.',
    targetCurrency,
    lines: Object.freeze(lineRollups),
    totalsByCurrency: Object.freeze(totalsByCurrency),
    committedLineCount,
    pendingApprovalLineCount,
    unpricedLineCount,
    pendingSubstitutes: Object.freeze(allPending),
    excludedUnapprovedCount: excludedPendingCount + excludedRejectedCount,
    excludedPendingCount,
    excludedRejectedCount,
    unconvertedForeignLines: Object.freeze(unconvertedForeignLines),
    mixedCurrencyDetected: Object.keys(totalsByCurrency).length > 1,
    freshnessWarnings: Object.freeze(allFreshnessWarnings),
    ...(budget ? { budget } : {}),
  };

  return Object.freeze({
    ...reportCore,
    digest: digestOf(reportCore),
  });
}

/**
 * Export purchase list CSV directly from a rollup report so exported rows, committed costs,
 * pack surplus quantities, and pending-approval exclusions match agent/API queries identically.
 */
export function exportSourcingPurchaseCsv(rollup: BomSourcingRollupReport): string {
  const header = [
    'part_id',
    'item',
    'required_qty',
    'pricing_status',
    'approval_status',
    'excluded_from_total',
    'vendor',
    'mpn_sku',
    'listing_source',
    'currency',
    'pack_size',
    'pack_price',
    'unit_price',
    'packs_required',
    'purchased_qty',
    'surplus_qty',
    'actual_purchase_cost',
    'prorated_unit_cost',
    'fx_rate',
    'fx_as_of',
    'pending_substitutes',
    'spec_mismatches',
    'spec_unspecified',
    'stale_warning',
  ];
  const rows: (string | number | null)[][] = [header];

  for (const line of rollup.lines) {
    const rec = line.activeRecord;
    const cost = line.packCost;
    const conv = line.convertedPackCost;
    const mpnSku = rec ? [rec.mpn, rec.sku].filter(Boolean).join(' / ') : '';
    const source = rec ? (rec.listingUrl ?? rec.specSource ?? '') : '';
    const actualCost = conv ? conv.actualPurchaseCost : (cost ? cost.actualPurchaseCost : '');
    const proratedCost = conv ? conv.proratedUnitCost : (cost ? cost.proratedUnitCost : '');
    const staleWarn = line.freshnessWarnings.length > 0 ? line.freshnessWarnings.map(w => w.warning).join('; ') : '';

    rows.push([
      line.partId,
      line.item,
      line.requiredQty,
      line.pricingStatus,
      rec ? rec.approvalStatus : (line.pricingStatus === 'pending_approval' ? 'pending_approval' : 'none'),
      line.excludedFromTotal ? 'true' : 'false',
      rec ? rec.vendor : '',
      mpnSku,
      source,
      line.effectiveCurrency ?? '',
      cost ? cost.packSize : '',
      cost ? cost.packPrice : '',
      cost ? cost.unitPrice : '',
      cost ? cost.packsRequired : '',
      cost ? cost.purchasedQty : '',
      cost ? cost.surplusQty : '',
      actualCost,
      proratedCost,
      conv ? conv.fxRate : '',
      conv ? conv.fxAsOf : '',
      line.pendingSubstitutes.length,
      line.specComparison ? line.specComparison.mismatchedKeys.join(';') : '',
      line.specComparison ? line.specComparison.unspecifiedKeys.join(';') : '',
      staleWarn,
    ]);
  }

  return rows.map(row => row.map(purchaseCell).join(',')).join('\n') + '\n';
}
