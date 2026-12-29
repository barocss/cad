// Deterministic procurement tracking & plain-text manifest round-trip (JSON / CSV / Markdown, #4915).
import type { StudioDoc } from '../doc/types';
import {
  PROCUREMENT_MANIFEST_SCHEMA,
  PROCUREMENT_MANIFEST_VERSION,
  PROCUREMENT_ROW_CATEGORIES,
  PROCUREMENT_SOURCING_APPROVALS,
  PROCUREMENT_STATUSES,
  isValidProcurementTimestamp,
  type ProcurementDocState,
  type ProcurementItemRecord,
  type ProcurementManifestFormat,
  type ProcurementRowCategory,
  type ProcurementSourcingApproval,
  type ProcurementStatus,
} from '../doc/procurementTypes';
import { refusal } from '../engine/refusal';
import { documentRevision, sha256Text } from '../util/digest';
import { canonical } from '../util/revision';
import { r6 } from '../util/round';
import { isBoughtLine, type BomPanelData, type MadeLine } from './bom';
import type { Bom, BomLine } from './core';
import { purchaseCell } from './csvCell';

export {
  PROCUREMENT_MANIFEST_SCHEMA,
  PROCUREMENT_MANIFEST_VERSION,
  PROCUREMENT_ROW_CATEGORIES,
  PROCUREMENT_SOURCING_APPROVALS,
  PROCUREMENT_STATUSES,
  isValidProcurementTimestamp,
  type ProcurementDocState,
  type ProcurementItemRecord,
  type ProcurementManifestFormat,
  type ProcurementRowCategory,
  type ProcurementSourcingApproval,
  type ProcurementStatus,
} from '../doc/procurementTypes';

const STATUS_SET = new Set<string>(PROCUREMENT_STATUSES);
const APPROVAL_SET = new Set<string>(PROCUREMENT_SOURCING_APPROVALS);
const CATEGORY_SET = new Set<string>(PROCUREMENT_ROW_CATEGORIES);
const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);
const CURRENCY_RE = /^[A-Za-z]{3}$/;
const STRICT_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const MAX_JSON_DEPTH = 32;

const MANIFEST_COLUMNS = [
  'partId',
  'item',
  'category',
  'sku',
  'mpn',
  'quantityRequired',
  'quantityFulfilled',
  'status',
  'vendor',
  'orderRef',
  'unitPrice',
  'currency',
  'sourcingApproval',
  'sourcingRef',
  'notes',
  'updatedAt',
] as const;

export interface ProcurementManifestItem {
  readonly partId: string;
  readonly item: string;
  readonly category: ProcurementRowCategory;
  readonly kind?: string;
  readonly size?: string;
  readonly row?: string | null;
  readonly material?: string | null;
  readonly sku?: string;
  readonly mpn?: string;
  readonly quantityRequired: number;
  readonly quantityFulfilled?: number;
  readonly shortfall?: number;
  readonly status: ProcurementStatus;
  readonly vendor?: string;
  readonly orderRef?: string;
  readonly unitPrice?: number | null;
  readonly currency?: string;
  readonly sourcingApproval?: ProcurementSourcingApproval;
  readonly sourcingRef?: string;
  readonly estimate?: boolean;
  readonly notes?: string;
  readonly updatedAt?: string;
  readonly orphaned?: boolean;
}

export interface ProcurementStatusCount {
  readonly rows: number;
  readonly quantityRequired: number;
  readonly remainingToBuyQty: number;
}

export interface ProcurementCurrencySummary {
  readonly currency: string;
  readonly totalAmount: number;
  readonly approvedTotalAmount: number;
  readonly pendingApprovalAmount: number;
  readonly remainingToBuyAmount: number;
  readonly approvedRemainingToBuyAmount: number;
  readonly pendingApprovalRemainingAmount: number;
  readonly byStatusAmount: Readonly<Record<ProcurementStatus, number>>;
}

export interface ProcurementSummary {
  readonly totalRows: number;
  readonly boughtRows: number;
  readonly madeRows: number;
  readonly manualRows: number;
  readonly orphanedRows: number;
  readonly byStatus: Readonly<Record<ProcurementStatus, ProcurementStatusCount>>;
  readonly remainingToBuyRows: number;
  readonly remainingToBuyQty: number;
  readonly shortfallRows: number;
  readonly shortfallQty: number;
  readonly unpricedRows: number;
  readonly unpricedRowIds: readonly string[];
  readonly pendingApprovalRows: number;
  readonly pendingApprovalRowIds: readonly string[];
  readonly rejectedSourcingRows: number;
  readonly currencies: readonly string[];
  readonly mixedCurrencies: boolean;
  readonly totalsByCurrency: readonly ProcurementCurrencySummary[];
}

export interface ProcurementManifestBody {
  readonly schema: typeof PROCUREMENT_MANIFEST_SCHEMA;
  readonly version: typeof PROCUREMENT_MANIFEST_VERSION;
  readonly documentRevision?: string;
  readonly defaultCurrency?: string;
  readonly items: readonly ProcurementManifestItem[];
  readonly summary: ProcurementSummary;
}

export interface ProcurementManifest extends ProcurementManifestBody {
  readonly sha256: string;
}

export interface ProcurementSourceInput {
  readonly doc?: StudioDoc;
  readonly bom: Bom;
  readonly made?: readonly MadeLine[];
  readonly procurement?: ProcurementDocState;
}

export interface ExportProcurementManifestOptions {
  readonly format?: ProcurementManifestFormat;
  readonly includeMade?: boolean;
  readonly includeOrphaned?: boolean;
  readonly defaultCurrency?: string;
  /** When exporting CSV for spreadsheet apps, prefix formula-like cells (`=`, `+`, `-`, `@`). */
  readonly protectFormulas?: boolean;
}

export interface ExportedProcurementManifest {
  readonly format: ProcurementManifestFormat;
  readonly mimeType: 'application/json' | 'text/csv' | 'text/markdown';
  readonly filename: string;
  readonly text: string;
  readonly manifest: ProcurementManifest;
  readonly sha256: string;
  readonly textSha256: string;
}

export interface ParseProcurementManifestOptions {
  readonly format?: ProcurementManifestFormat;
  readonly defaultCurrency?: string;
  /** Reject manifests whose embedded `sha256` does not match the recomputed canonical body digest. */
  readonly verifyDigest?: boolean;
}

export interface ParsedProcurementManifest {
  readonly format: ProcurementManifestFormat;
  readonly manifest: ProcurementManifest;
  readonly declaredDigest: string | null;
  readonly computedDigest: string;
  readonly digestMatches: boolean | null;
}

export interface ProcurementItemPatch {
  readonly status?: ProcurementStatus;
  readonly item?: string;
  readonly category?: ProcurementRowCategory;
  readonly sku?: string | null;
  readonly mpn?: string | null;
  readonly quantityFulfilled?: number | null;
  readonly quantityRequiredSnapshot?: number | null;
  readonly vendor?: string | null;
  readonly orderRef?: string | null;
  readonly unitPrice?: number | null;
  readonly currency?: string | null;
  readonly sourcingApproval?: ProcurementSourcingApproval | null;
  readonly sourcingRef?: string | null;
  readonly notes?: string | null;
  readonly updatedAt?: string | null;
}

export interface ProcurementFieldChange {
  readonly field: string;
  readonly before: unknown;
  readonly after: unknown;
}

export interface ProcurementItemChange {
  readonly partId: string;
  readonly item: string;
  readonly changes: readonly ProcurementFieldChange[];
}

export interface ProcurementAddedItem {
  readonly partId: string;
  readonly item: string;
  readonly kind: 'new_item' | 'manual_item';
  readonly category: ProcurementRowCategory;
  readonly quantityRequired: number;
  readonly status: ProcurementStatus;
}

export interface ProcurementOrphanedItem {
  readonly partId: string;
  readonly item: string;
  readonly status: ProcurementStatus;
  readonly vendor?: string;
  readonly orderRef?: string;
  readonly notes?: string;
  readonly reason: 'removed_from_bom';
}

export interface ProcurementQuantityChange {
  readonly partId: string;
  readonly item: string;
  readonly manifestQty: number;
  readonly bomQty: number;
  readonly delta: number;
  readonly quantityFulfilled?: number;
  readonly shortfall: number;
  readonly status: ProcurementStatus;
}

export interface ProcurementShortfall {
  readonly partId: string;
  readonly item: string;
  readonly quantityRequired: number;
  readonly quantityFulfilled: number;
  readonly shortfall: number;
  readonly status: ProcurementStatus;
  readonly estimatedCost: number | null;
  readonly currency?: string;
}

export type ProcurementConflictKind =
  | 'quantity_mismatch'
  | 'bom_field_mismatch'
  | 'concurrent_edit'
  | 'stale_manifest_edit';

export interface ProcurementSyncConflict {
  readonly kind: ProcurementConflictKind;
  readonly partId: string;
  readonly field: string;
  readonly manifestValue: unknown;
  readonly documentValue: unknown;
  readonly resolution: 'kept_document_bom' | 'kept_document_bom_with_shortfall' | 'kept_document';
  readonly message: string;
}

export interface ProcurementSyncReceipt {
  readonly manifestDigest: string;
  readonly syncedDigest: string;
  readonly hasChanges: boolean;
  readonly hasConflicts: boolean;
  readonly updatedItems: readonly ProcurementItemChange[];
  readonly unchangedCount: number;
  readonly addedItems: readonly ProcurementAddedItem[];
  readonly orphanedItems: readonly ProcurementOrphanedItem[];
  readonly quantityChanges: readonly ProcurementQuantityChange[];
  readonly shortfalls: readonly ProcurementShortfall[];
  readonly conflicts: readonly ProcurementSyncConflict[];
  readonly summary: ProcurementSummary;
}

export interface SyncProcurementManifestOptions {
  readonly format?: ProcurementManifestFormat;
  readonly includeMade?: boolean;
  readonly defaultCurrency?: string;
  /** Require incoming manifest `sha256` to match before applying. */
  readonly verifyDigest?: boolean;
  /** Optional common ancestor manifest for 3-way concurrent-edit conflict detection. */
  readonly baseManifest?: ProcurementManifest;
  /** When `true`, allow manifest edits with an older `updatedAt` to overwrite newer doc edits. */
  readonly overwriteNewer?: boolean;
  /** When `true`, drop orphaned rows from `doc.procurement` instead of preserving them. */
  readonly pruneOrphaned?: boolean;
}

export interface ProcurementSyncResult {
  readonly ok: true;
  readonly doc: StudioDoc;
  readonly manifest: ProcurementManifest;
  readonly summary: ProcurementSummary;
  readonly receipt: ProcurementSyncReceipt;
}

// ---------------------------------------------------------------------------
// Deterministic primitives & strict validation guards
// ---------------------------------------------------------------------------

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const normalizeZero = (n: number): number => (Object.is(n, -0) ? 0 : n);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function assertNoForbiddenKeys(value: unknown, path = 'manifest', depth = 0): void {
  if (depth > MAX_JSON_DEPTH) {
    throw refusal('PROCUREMENT_MANIFEST_MALFORMED', `${path}: nesting depth exceeds ${MAX_JSON_DEPTH}.`);
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoForbiddenKeys(value[i], `${path}[${i}]`, depth + 1);
    }
    return;
  }
  if (!isPlainObject(value)) return;
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw refusal('PROCUREMENT_PROTOTYPE_POLLUTION', `${path}: forbidden property "${key}" is not allowed.`);
    }
    assertNoForbiddenKeys(value[key], `${path}.${key}`, depth + 1);
  }
}

function validatePartId(raw: unknown, where: string): string {
  if (typeof raw !== 'string') {
    throw refusal('PROCUREMENT_INVALID', `${where}: partId must be a non-empty string.`);
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 256 || /[\0\r\n]/.test(trimmed)) {
    throw refusal('PROCUREMENT_INVALID', `${where}: partId must be a single-line non-empty string (<= 256 chars).`);
  }
  if (FORBIDDEN_KEYS.has(trimmed)) {
    throw refusal('PROCUREMENT_PROTOTYPE_POLLUTION', `${where}: partId "${trimmed}" is forbidden.`);
  }
  return trimmed;
}

function validateStatus(raw: unknown, where: string): ProcurementStatus {
  if (typeof raw !== 'string' || !STATUS_SET.has(raw)) {
    throw refusal(
      'PROCUREMENT_STATUS_INVALID',
      `${where}: invalid procurement status "${String(raw)}" (expected one of: ${PROCUREMENT_STATUSES.join(', ')}).`,
    );
  }
  return raw as ProcurementStatus;
}

function validateCategory(raw: unknown, where: string): ProcurementRowCategory {
  if (typeof raw !== 'string' || !CATEGORY_SET.has(raw)) {
    throw refusal(
      'PROCUREMENT_INVALID',
      `${where}: invalid category "${String(raw)}" (expected one of: ${PROCUREMENT_ROW_CATEGORIES.join(', ')}).`,
    );
  }
  return raw as ProcurementRowCategory;
}

function validateSourcingApproval(raw: unknown, where: string): ProcurementSourcingApproval {
  if (typeof raw !== 'string' || !APPROVAL_SET.has(raw)) {
    throw refusal(
      'PROCUREMENT_INVALID',
      `${where}: invalid sourcingApproval "${String(raw)}" (expected one of: ${PROCUREMENT_SOURCING_APPROVALS.join(', ')}).`,
    );
  }
  return raw as ProcurementSourcingApproval;
}

function validateNonNegInt(raw: unknown, field: string, where: string): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
    throw refusal('PROCUREMENT_QUANTITY_INVALID', `${where}: ${field} must be a non-negative integer, received ${String(raw)}.`);
  }
  return normalizeZero(raw);
}

function validateOptionalUnitPrice(raw: unknown, where: string): number | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    throw refusal('PROCUREMENT_PRICE_INVALID', `${where}: unitPrice must be a finite non-negative number, received ${String(raw)}.`);
  }
  return normalizeZero(r6(raw));
}

function validateOptionalCurrency(raw: unknown, where: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw refusal('PROCUREMENT_INVALID', `${where}: currency must be a 3-letter code.`);
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (!CURRENCY_RE.test(trimmed)) {
    throw refusal('PROCUREMENT_INVALID', `${where}: invalid currency "${raw}" (expected 3-letter ISO code such as USD, KRW, EUR).`);
  }
  return trimmed.toUpperCase();
}

function validateOptionalTimestamp(raw: unknown, where: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw refusal('PROCUREMENT_INVALID', `${where}: updatedAt must be an ISO-8601 date or timestamp string.`);
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (!isValidProcurementTimestamp(trimmed)) {
    throw refusal('PROCUREMENT_INVALID', `${where}: invalid updatedAt "${raw}" (expected YYYY-MM-DD or ISO-8601 timestamp).`);
  }
  return trimmed;
}

function validateOptionalText(raw: unknown, field: string, where: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw refusal('PROCUREMENT_INVALID', `${where}: ${field} must be a string.`);
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseStrictNumericCell(raw: string, field: string, where: string): number {
  const trimmed = raw.trim();
  if (!STRICT_NUMBER_RE.test(trimmed)) {
    throw refusal(
      field === 'unitPrice' ? 'PROCUREMENT_PRICE_INVALID' : 'PROCUREMENT_QUANTITY_INVALID',
      `${where}: ${field} must be a valid finite number, received "${raw}".`,
    );
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    throw refusal(
      field === 'unitPrice' ? 'PROCUREMENT_PRICE_INVALID' : 'PROCUREMENT_QUANTITY_INVALID',
      `${where}: ${field} must be finite, received "${raw}".`,
    );
  }
  return normalizeZero(value);
}

// ---------------------------------------------------------------------------
// Deterministic BOM line identity keys (quantity-independent)
// ---------------------------------------------------------------------------

/**
 * Deterministic, quantity-independent procurement key for a `BomLine`.
 * Preserves row identity across BOM recalculations and quantity changes.
 */
export function bomLineProcurementKey(line: BomLine): string {
  const partNumber = line.partNumber?.trim();
  if (partNumber) return partNumber;
  if (line.kind !== undefined) {
    const spec = (line.size ?? line.item).trim();
    return `element:${line.kind}:${spec}${line.row ? `:${line.row}` : ''}`;
  }
  if (line.member) {
    return `member:${line.member.section}:${r6(line.member.length)}`;
  }
  if (line.plate) {
    return `plate:${line.plate.kind}:${r6(line.plate.thickness)}:${r6(line.plate.area)}`;
  }
  if (line.componentId) {
    const cfg = line.configurationRowId ?? line.configurationId;
    return `component:${line.componentId}${cfg ? `:${cfg}` : ''}`;
  }
  if (line.source) {
    return `library:${line.source}:${line.item.trim()}`;
  }
  return `part:${line.item.trim()}${line.material ? `:${line.material}` : ''}`;
}

/** Deterministic procurement key for a `MadeLine` (in-house machine element). */
export function madeLineProcurementKey(line: MadeLine): string {
  return `made:${line.kind}:${line.size.trim()}${line.row ? `:${line.row}` : ''}`;
}

// ---------------------------------------------------------------------------
// Shortfall & remaining-purchase math (shared across panel, agent, manifest)
// ---------------------------------------------------------------------------

function computeRemainingAndShortfall(
  item: Pick<ProcurementManifestItem, 'status' | 'quantityRequired' | 'quantityFulfilled' | 'orphaned'>,
): { remainingToBuyQty: number; shortfall: number } {
  if (item.orphaned || item.status === 'not_needed' || item.status === 'cancelled') {
    return { remainingToBuyQty: 0, shortfall: 0 };
  }
  const req = Math.max(0, item.quantityRequired);
  if (item.status === 'on_hand' || item.status === 'ordered') {
    const covered = item.quantityFulfilled !== undefined ? item.quantityFulfilled : req;
    const shortfall = Math.max(0, req - covered);
    return { remainingToBuyQty: shortfall, shortfall };
  }
  // 'to_buy' or 'backordered'
  const covered = item.quantityFulfilled !== undefined ? Math.min(req, item.quantityFulfilled) : 0;
  const remainingToBuyQty = Math.max(0, req - covered);
  const shortfall = item.quantityFulfilled !== undefined && item.quantityFulfilled > 0
    ? remainingToBuyQty
    : 0;
  return { remainingToBuyQty, shortfall };
}

function emptyStatusCounts(): Record<ProcurementStatus, { rows: number; quantityRequired: number; remainingToBuyQty: number }> {
  return {
    to_buy: { rows: 0, quantityRequired: 0, remainingToBuyQty: 0 },
    ordered: { rows: 0, quantityRequired: 0, remainingToBuyQty: 0 },
    on_hand: { rows: 0, quantityRequired: 0, remainingToBuyQty: 0 },
    backordered: { rows: 0, quantityRequired: 0, remainingToBuyQty: 0 },
    not_needed: { rows: 0, quantityRequired: 0, remainingToBuyQty: 0 },
    cancelled: { rows: 0, quantityRequired: 0, remainingToBuyQty: 0 },
  };
}

function emptyStatusAmounts(): Record<ProcurementStatus, number> {
  return {
    to_buy: 0,
    ordered: 0,
    on_hand: 0,
    backordered: 0,
    not_needed: 0,
    cancelled: 0,
  };
}

function isBomPanelData(v: Bom | BomPanelData): v is BomPanelData {
  return 'bom' in v && 'view' in v;
}

/**
 * Compute remaining procurement summary (counts & amounts by status, approved vs pending approval,
 * unpriced separation, currency buckets, and shortfalls) identically for UI, agent, and manifests.
 */
export function summarizeProcurement(
  source: ProcurementSourceInput | ProcurementManifest | readonly ProcurementManifestItem[],
  options: { readonly defaultCurrency?: string } = {},
): ProcurementSummary {
  const items: readonly ProcurementManifestItem[] = Array.isArray(source)
    ? source
    : 'schema' in source && source.schema === PROCUREMENT_MANIFEST_SCHEMA
      ? source.items
      : buildManifestItems(source as ProcurementSourceInput, {
        includeMade: true,
        includeOrphaned: true,
        defaultCurrency: options.defaultCurrency,
      });

  const fallbackCurrency = validateOptionalCurrency(
    options.defaultCurrency ?? (!Array.isArray(source) && 'defaultCurrency' in source ? source.defaultCurrency : undefined),
    'summarizeProcurement.defaultCurrency',
  );

  const byStatus = emptyStatusCounts();
  let boughtRows = 0;
  let madeRows = 0;
  let manualRows = 0;
  let orphanedRows = 0;
  let remainingToBuyRows = 0;
  let remainingToBuyQty = 0;
  let shortfallRows = 0;
  let shortfallQty = 0;
  const unpricedRowIds: string[] = [];
  const pendingApprovalRowIds: string[] = [];
  let rejectedSourcingRows = 0;

  interface CurrencyAcc {
    totalAmount: number;
    approvedTotalAmount: number;
    pendingApprovalAmount: number;
    remainingToBuyAmount: number;
    approvedRemainingToBuyAmount: number;
    pendingApprovalRemainingAmount: number;
    byStatusAmount: Record<ProcurementStatus, number>;
  }
  const currencyMap = new Map<string, CurrencyAcc>();
  const getCurrencyAcc = (code: string): CurrencyAcc => {
    let acc = currencyMap.get(code);
    if (!acc) {
      acc = {
        totalAmount: 0,
        approvedTotalAmount: 0,
        pendingApprovalAmount: 0,
        remainingToBuyAmount: 0,
        approvedRemainingToBuyAmount: 0,
        pendingApprovalRemainingAmount: 0,
        byStatusAmount: emptyStatusAmounts(),
      };
      currencyMap.set(code, acc);
    }
    return acc;
  };

  for (const item of items) {
    if (item.category === 'bought') boughtRows++;
    else if (item.category === 'made') madeRows++;
    else manualRows++;
    if (item.orphaned) orphanedRows++;

    const { remainingToBuyQty: remQty, shortfall } = computeRemainingAndShortfall(item);
    const bucket = byStatus[item.status];
    bucket.rows += 1;
    bucket.quantityRequired += item.quantityRequired;
    bucket.remainingToBuyQty += remQty;

    if (remQty > 0) {
      remainingToBuyRows += 1;
      remainingToBuyQty += remQty;
    }
    if (shortfall > 0) {
      shortfallRows += 1;
      shortfallQty += shortfall;
    }

    const active = !item.orphaned && item.status !== 'not_needed' && item.status !== 'cancelled';
    if (!active) continue;

    const approval: ProcurementSourcingApproval = item.sourcingApproval ?? 'approved';
    if (approval === 'pending') pendingApprovalRowIds.push(item.partId);
    else if (approval === 'rejected') rejectedSourcingRows += 1;

    if (item.unitPrice === undefined || item.unitPrice === null) {
      unpricedRowIds.push(item.partId);
      continue;
    }

    if (approval === 'rejected') continue;

    const code = item.currency ?? fallbackCurrency ?? 'UNSPECIFIED';
    const acc = getCurrencyAcc(code);
    const lineTotal = item.unitPrice * item.quantityRequired;
    const remTotal = item.unitPrice * remQty;

    acc.totalAmount += lineTotal;
    acc.remainingToBuyAmount += remTotal;
    if (approval === 'approved') {
      acc.approvedTotalAmount += lineTotal;
      acc.approvedRemainingToBuyAmount += remTotal;
      acc.byStatusAmount[item.status] += lineTotal;
    } else {
      acc.pendingApprovalAmount += lineTotal;
      acc.pendingApprovalRemainingAmount += remTotal;
    }
  }

  unpricedRowIds.sort(compareAscii);
  pendingApprovalRowIds.sort(compareAscii);

  const currencies = [...currencyMap.keys()].sort(compareAscii);
  const totalsByCurrency: ProcurementCurrencySummary[] = currencies.map((currency) => {
    const acc = currencyMap.get(currency)!;
    const byStatusAmount: Record<ProcurementStatus, number> = {
      to_buy: r6(acc.byStatusAmount.to_buy),
      ordered: r6(acc.byStatusAmount.ordered),
      on_hand: r6(acc.byStatusAmount.on_hand),
      backordered: r6(acc.byStatusAmount.backordered),
      not_needed: r6(acc.byStatusAmount.not_needed),
      cancelled: r6(acc.byStatusAmount.cancelled),
    };
    return {
      currency,
      totalAmount: r6(acc.totalAmount),
      approvedTotalAmount: r6(acc.approvedTotalAmount),
      pendingApprovalAmount: r6(acc.pendingApprovalAmount),
      remainingToBuyAmount: r6(acc.remainingToBuyAmount),
      approvedRemainingToBuyAmount: r6(acc.approvedRemainingToBuyAmount),
      pendingApprovalRemainingAmount: r6(acc.pendingApprovalRemainingAmount),
      byStatusAmount,
    };
  });

  return {
    totalRows: items.length,
    boughtRows,
    madeRows,
    manualRows,
    orphanedRows,
    byStatus,
    remainingToBuyRows,
    remainingToBuyQty,
    shortfallRows,
    shortfallQty,
    unpricedRows: unpricedRowIds.length,
    unpricedRowIds,
    pendingApprovalRows: pendingApprovalRowIds.length,
    pendingApprovalRowIds,
    rejectedSourcingRows,
    currencies,
    mixedCurrencies: currencies.length > 1,
    totalsByCurrency,
  };
}

// ---------------------------------------------------------------------------
// Digest & BOM row assembly
// ---------------------------------------------------------------------------

/** Compute the canonical SHA-256 hex digest of a manifest body (excluding `sha256`). */
export function computeProcurementManifestDigest(body: ProcurementManifestBody): string {
  return sha256Text(canonical(body));
}

interface LiveBomRow {
  readonly partId: string;
  readonly item: string;
  readonly category: 'bought' | 'made';
  readonly kind?: string;
  readonly size?: string;
  readonly row?: string | null;
  readonly material?: string | null;
  readonly sku?: string;
  readonly mpn?: string;
  readonly quantityRequired: number;
  readonly estimate?: boolean;
  readonly sourcingRef?: string;
}

function collectLiveBomRows(
  bom: Bom,
  made: readonly MadeLine[] | undefined,
  includeMade: boolean,
): Map<string, LiveBomRow> {
  const rows = new Map<string, LiveBomRow>();
  const nestedBoughtKeys = new Set<string>();
  const keyCounts = new Map<string, number>();

  for (const line of bom.lines) {
    const bought = isBoughtLine(line);
    if (!bought && !includeMade) continue;

    const baseKey = bomLineProcurementKey(line);
    const existing = rows.get(baseKey);
    if (bought && existing && (line.level || nestedBoughtKeys.has(baseKey))) {
      rows.set(baseKey, {
        ...existing,
        quantityRequired: existing.quantityRequired + line.qty,
        estimate: existing.estimate || line.estimate || undefined,
      });
      if (line.level) nestedBoughtKeys.add(baseKey);
      continue;
    }

    let partId = baseKey;
    if (existing) {
      const nextCount = (keyCounts.get(baseKey) ?? 1) + 1;
      keyCounts.set(baseKey, nextCount);
      partId = `${baseKey}#${nextCount}`;
    } else {
      keyCounts.set(baseKey, 1);
      if (bought && line.level) nestedBoughtKeys.add(baseKey);
    }

    const category: 'bought' | 'made' = bought ? 'bought' : 'made';
    rows.set(partId, {
      partId,
      item: line.item,
      category,
      ...(line.kind !== undefined ? { kind: line.kind } : {}),
      ...(line.size !== undefined ? { size: line.size } : {}),
      ...(line.row !== undefined ? { row: line.row } : {}),
      ...(line.material !== undefined ? { material: line.material } : {}),
      ...(line.partNumber ? { sku: line.partNumber, mpn: line.partNumber } : {}),
      quantityRequired: line.qty,
      ...(line.estimate ? { estimate: true } : {}),
      ...(line.source ? { sourcingRef: line.source } : line.catalogue ? { sourcingRef: line.catalogue } : {}),
    });
  }

  if (includeMade && made) {
    for (const m of made) {
      const baseKey = madeLineProcurementKey(m);
      let partId = baseKey;
      if (rows.has(partId)) {
        const nextCount = (keyCounts.get(baseKey) ?? 1) + 1;
        keyCounts.set(baseKey, nextCount);
        partId = `${baseKey}#${nextCount}`;
      } else {
        keyCounts.set(baseKey, 1);
      }
      rows.set(partId, {
        partId,
        item: m.item,
        category: 'made',
        kind: m.kind,
        size: m.size,
        row: m.row,
        quantityRequired: m.qty,
      });
    }
  }

  return rows;
}

function validateDocProcurementItems(state: ProcurementDocState | undefined): Map<string, ProcurementItemRecord> {
  const map = new Map<string, ProcurementItemRecord>();
  if (!state) return map;
  assertNoForbiddenKeys(state, 'doc.procurement');
  if (state.version !== 1) {
    throw refusal('PROCUREMENT_INVALID', `doc.procurement.version must be 1, received ${String(state.version)}.`);
  }
  for (let i = 0; i < state.items.length; i++) {
    const rec = state.items[i];
    const where = `doc.procurement.items[${i}]`;
    const partId = validatePartId(rec.partId, where);
    if (map.has(partId)) {
      throw refusal('PROCUREMENT_DUPLICATE_KEY', `${where}: duplicate partId "${partId}".`);
    }
    const status = validateStatus(rec.status, `${where} (${partId})`);
    const category = rec.category !== undefined ? validateCategory(rec.category, `${where} (${partId})`) : undefined;
    const quantityFulfilled = rec.quantityFulfilled !== undefined
      ? validateNonNegInt(rec.quantityFulfilled, 'quantityFulfilled', `${where} (${partId})`)
      : undefined;
    const quantityRequiredSnapshot = rec.quantityRequiredSnapshot !== undefined
      ? validateNonNegInt(rec.quantityRequiredSnapshot, 'quantityRequiredSnapshot', `${where} (${partId})`)
      : undefined;
    const unitPrice = validateOptionalUnitPrice(rec.unitPrice, `${where} (${partId})`);
    const currency = validateOptionalCurrency(rec.currency, `${where} (${partId})`);
    const sourcingApproval = rec.sourcingApproval !== undefined
      ? validateSourcingApproval(rec.sourcingApproval, `${where} (${partId})`)
      : undefined;
    const updatedAt = validateOptionalTimestamp(rec.updatedAt, `${where} (${partId})`);
    map.set(partId, {
      partId,
      ...(validateOptionalText(rec.item, 'item', where) ? { item: rec.item!.trim() } : {}),
      ...(category ? { category } : {}),
      ...(validateOptionalText(rec.sku, 'sku', where) ? { sku: rec.sku!.trim() } : {}),
      ...(validateOptionalText(rec.mpn, 'mpn', where) ? { mpn: rec.mpn!.trim() } : {}),
      status,
      ...(quantityFulfilled !== undefined ? { quantityFulfilled } : {}),
      ...(quantityRequiredSnapshot !== undefined ? { quantityRequiredSnapshot } : {}),
      ...(validateOptionalText(rec.vendor, 'vendor', where) ? { vendor: rec.vendor!.trim() } : {}),
      ...(validateOptionalText(rec.orderRef, 'orderRef', where) ? { orderRef: rec.orderRef!.trim() } : {}),
      ...(unitPrice !== undefined ? { unitPrice } : {}),
      ...(currency ? { currency } : {}),
      ...(sourcingApproval ? { sourcingApproval } : {}),
      ...(validateOptionalText(rec.sourcingRef, 'sourcingRef', where) ? { sourcingRef: rec.sourcingRef!.trim() } : {}),
      ...(validateOptionalText(rec.notes, 'notes', where) ? { notes: rec.notes!.trim() } : {}),
      ...(updatedAt ? { updatedAt } : {}),
    });
  }
  return map;
}

function buildManifestItems(
  source: ProcurementSourceInput,
  options: { readonly includeMade: boolean; readonly includeOrphaned: boolean; readonly defaultCurrency?: string },
): ProcurementManifestItem[] {
  const procState = source.procurement ?? source.doc?.procurement;
  const stored = validateDocProcurementItems(procState);
  const liveRows = collectLiveBomRows(source.bom, source.made, options.includeMade);
  const defaultCurrency = validateOptionalCurrency(
    options.defaultCurrency ?? procState?.defaultCurrency,
    'procurement.defaultCurrency',
  );

  const items: ProcurementManifestItem[] = [];
  const consumed = new Set<string>();

  for (const live of liveRows.values()) {
    const rec = stored.get(live.partId);
    if (rec) consumed.add(live.partId);

    const status: ProcurementStatus = rec?.status ?? (live.category === 'bought' ? 'to_buy' : 'not_needed');
    const quantityFulfilled = rec?.quantityFulfilled !== undefined
      ? rec.quantityFulfilled
      : (status === 'on_hand' || status === 'ordered') && rec?.quantityRequiredSnapshot !== undefined
        ? rec.quantityRequiredSnapshot
        : undefined;
    const { shortfall } = computeRemainingAndShortfall({
      status,
      quantityRequired: live.quantityRequired,
      quantityFulfilled,
      orphaned: false,
    });
    const unitPrice = rec?.unitPrice !== undefined ? rec.unitPrice : undefined;
    const currency = rec?.currency ?? (unitPrice !== undefined && unitPrice !== null ? defaultCurrency : undefined);

    items.push({
      partId: live.partId,
      item: live.item,
      category: live.category,
      ...(live.kind !== undefined ? { kind: live.kind } : {}),
      ...(live.size !== undefined ? { size: live.size } : {}),
      ...(live.row !== undefined ? { row: live.row } : {}),
      ...(live.material !== undefined ? { material: live.material } : {}),
      ...(rec?.sku ?? live.sku ? { sku: rec?.sku ?? live.sku } : {}),
      ...(rec?.mpn ?? live.mpn ? { mpn: rec?.mpn ?? live.mpn } : {}),
      quantityRequired: live.quantityRequired,
      ...(quantityFulfilled !== undefined ? { quantityFulfilled } : {}),
      ...(shortfall > 0 ? { shortfall } : {}),
      status,
      ...(rec?.vendor ? { vendor: rec.vendor } : {}),
      ...(rec?.orderRef ? { orderRef: rec.orderRef } : {}),
      ...(unitPrice !== undefined ? { unitPrice } : {}),
      ...(currency ? { currency } : {}),
      ...(rec?.sourcingApproval ? { sourcingApproval: rec.sourcingApproval } : {}),
      ...(rec?.sourcingRef ?? live.sourcingRef ? { sourcingRef: rec?.sourcingRef ?? live.sourcingRef } : {}),
      ...(live.estimate ? { estimate: true } : {}),
      ...(rec?.notes ? { notes: rec.notes } : {}),
      ...(rec?.updatedAt ? { updatedAt: rec.updatedAt } : {}),
    });
  }

  for (const [partId, rec] of stored.entries()) {
    if (consumed.has(partId)) continue;
    const isManual = rec.category === 'manual';
    if (!isManual && !options.includeOrphaned) continue;

    const quantityRequired = isManual ? (rec.quantityRequiredSnapshot ?? 1) : 0;
    const quantityFulfilled = rec.quantityFulfilled;
    const { shortfall } = computeRemainingAndShortfall({
      status: rec.status,
      quantityRequired,
      quantityFulfilled,
      orphaned: !isManual,
    });
    const currency = rec.currency ?? (rec.unitPrice !== undefined && rec.unitPrice !== null ? defaultCurrency : undefined);

    items.push({
      partId,
      item: rec.item ?? partId,
      category: isManual ? 'manual' : (rec.category ?? 'bought'),
      ...(rec.sku ? { sku: rec.sku } : {}),
      ...(rec.mpn ? { mpn: rec.mpn } : {}),
      quantityRequired,
      ...(quantityFulfilled !== undefined ? { quantityFulfilled } : {}),
      ...(shortfall > 0 ? { shortfall } : {}),
      status: rec.status,
      ...(rec.vendor ? { vendor: rec.vendor } : {}),
      ...(rec.orderRef ? { orderRef: rec.orderRef } : {}),
      ...(rec.unitPrice !== undefined ? { unitPrice: rec.unitPrice } : {}),
      ...(currency ? { currency } : {}),
      ...(rec.sourcingApproval ? { sourcingApproval: rec.sourcingApproval } : {}),
      ...(rec.sourcingRef ? { sourcingRef: rec.sourcingRef } : {}),
      ...(rec.notes ? { notes: rec.notes } : {}),
      ...(rec.updatedAt ? { updatedAt: rec.updatedAt } : {}),
      ...(!isManual ? { orphaned: true } : {}),
    });
  }

  items.sort((a, b) => compareAscii(a.partId, b.partId));
  return items;
}

function finalizeManifest(
  items: readonly ProcurementManifestItem[],
  meta: { readonly documentRevision?: string; readonly defaultCurrency?: string },
): ProcurementManifest {
  const sorted = [...items].sort((a, b) => compareAscii(a.partId, b.partId));
  const summary = summarizeProcurement(sorted, { defaultCurrency: meta.defaultCurrency });
  const body: ProcurementManifestBody = {
    schema: PROCUREMENT_MANIFEST_SCHEMA,
    version: PROCUREMENT_MANIFEST_VERSION,
    ...(meta.documentRevision ? { documentRevision: meta.documentRevision } : {}),
    ...(meta.defaultCurrency ? { defaultCurrency: meta.defaultCurrency } : {}),
    items: sorted,
    summary,
  };
  return { ...body, sha256: computeProcurementManifestDigest(body) };
}

// ---------------------------------------------------------------------------
// Document-level procurement status mutation (pure)
// ---------------------------------------------------------------------------

/**
 * Purely update or declare procurement status, notes, pricing, and sourcing fields for one `partId`
 * on `StudioDoc.procurement` without mutating the input document.
 */
export function setProcurementItemStatus(
  doc: StudioDoc,
  partId: string,
  patch: ProcurementItemPatch,
): StudioDoc {
  assertNoForbiddenKeys(patch, 'setProcurementItemStatus.patch');
  const key = validatePartId(partId, 'setProcurementItemStatus');
  const existingMap = validateDocProcurementItems(doc.procurement);
  const prev = existingMap.get(key);

  const status = patch.status !== undefined
    ? validateStatus(patch.status, `setProcurementItemStatus(${key})`)
    : prev?.status ?? 'to_buy';
  const category = patch.category !== undefined
    ? validateCategory(patch.category, `setProcurementItemStatus(${key})`)
    : prev?.category;
  const quantityFulfilled = patch.quantityFulfilled === null
    ? undefined
    : patch.quantityFulfilled !== undefined
      ? validateNonNegInt(patch.quantityFulfilled, 'quantityFulfilled', `setProcurementItemStatus(${key})`)
      : prev?.quantityFulfilled;
  const quantityRequiredSnapshot = patch.quantityRequiredSnapshot === null
    ? undefined
    : patch.quantityRequiredSnapshot !== undefined
      ? validateNonNegInt(patch.quantityRequiredSnapshot, 'quantityRequiredSnapshot', `setProcurementItemStatus(${key})`)
      : prev?.quantityRequiredSnapshot;
  const unitPrice = patch.unitPrice === null
    ? null
    : patch.unitPrice !== undefined
      ? validateOptionalUnitPrice(patch.unitPrice, `setProcurementItemStatus(${key})`)
      : prev?.unitPrice;
  const currency = patch.currency === null
    ? undefined
    : patch.currency !== undefined
      ? validateOptionalCurrency(patch.currency, `setProcurementItemStatus(${key})`)
      : prev?.currency;
  const sourcingApproval = patch.sourcingApproval === null
    ? undefined
    : patch.sourcingApproval !== undefined
      ? validateSourcingApproval(patch.sourcingApproval, `setProcurementItemStatus(${key})`)
      : prev?.sourcingApproval;
  const updatedAt = patch.updatedAt === null
    ? undefined
    : patch.updatedAt !== undefined
      ? validateOptionalTimestamp(patch.updatedAt, `setProcurementItemStatus(${key})`)
      : prev?.updatedAt;

  const pickStr = (
    next: string | null | undefined,
    prior: string | undefined,
    field: string,
  ): string | undefined => {
    if (next === null) return undefined;
    if (next !== undefined) return validateOptionalText(next, field, `setProcurementItemStatus(${key})`);
    return prior;
  };

  const nextRecord: ProcurementItemRecord = {
    partId: key,
    ...(pickStr(patch.item, prev?.item, 'item') ? { item: pickStr(patch.item, prev?.item, 'item') } : {}),
    ...(category ? { category } : {}),
    ...(pickStr(patch.sku, prev?.sku, 'sku') ? { sku: pickStr(patch.sku, prev?.sku, 'sku') } : {}),
    ...(pickStr(patch.mpn, prev?.mpn, 'mpn') ? { mpn: pickStr(patch.mpn, prev?.mpn, 'mpn') } : {}),
    status,
    ...(quantityFulfilled !== undefined ? { quantityFulfilled } : {}),
    ...(quantityRequiredSnapshot !== undefined ? { quantityRequiredSnapshot } : {}),
    ...(pickStr(patch.vendor, prev?.vendor, 'vendor') ? { vendor: pickStr(patch.vendor, prev?.vendor, 'vendor') } : {}),
    ...(pickStr(patch.orderRef, prev?.orderRef, 'orderRef') ? { orderRef: pickStr(patch.orderRef, prev?.orderRef, 'orderRef') } : {}),
    ...(unitPrice !== undefined ? { unitPrice } : {}),
    ...(currency ? { currency } : {}),
    ...(sourcingApproval ? { sourcingApproval } : {}),
    ...(pickStr(patch.sourcingRef, prev?.sourcingRef, 'sourcingRef') ? { sourcingRef: pickStr(patch.sourcingRef, prev?.sourcingRef, 'sourcingRef') } : {}),
    ...(pickStr(patch.notes, prev?.notes, 'notes') ? { notes: pickStr(patch.notes, prev?.notes, 'notes') } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };

  existingMap.set(key, nextRecord);
  const items = [...existingMap.values()].sort((a, b) => compareAscii(a.partId, b.partId));
  const nextProcurement: ProcurementDocState = {
    version: 1,
    ...(doc.procurement?.defaultCurrency ? { defaultCurrency: doc.procurement.defaultCurrency } : {}),
    items,
    ...(doc.procurement?.lastSyncedManifestDigest ? { lastSyncedManifestDigest: doc.procurement.lastSyncedManifestDigest } : {}),
  };
  return { ...doc, procurement: nextProcurement };
}

// ---------------------------------------------------------------------------
// Serialization (JSON / CSV / Markdown) — deterministic output
// ---------------------------------------------------------------------------

function escapeRfc4180(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function formatCsvCell(value: string, protectFormulas: boolean): string {
  return protectFormulas ? purchaseCell(value) : escapeRfc4180(value);
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '\\n');
}

function unescapeMarkdownCell(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '\\' && i + 1 < value.length) {
      const next = value[i + 1];
      if (next === '|' || next === '\\') {
        out += next;
        i++;
        continue;
      }
      if (next === 'n') {
        out += '\n';
        i++;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function rowToColumnStrings(item: ProcurementManifestItem): string[] {
  return [
    item.partId,
    item.item,
    item.category,
    item.sku ?? '',
    item.mpn ?? '',
    String(item.quantityRequired),
    item.quantityFulfilled !== undefined ? String(item.quantityFulfilled) : '',
    item.status,
    item.vendor ?? '',
    item.orderRef ?? '',
    item.unitPrice !== undefined && item.unitPrice !== null ? String(item.unitPrice) : '',
    item.currency ?? '',
    item.sourcingApproval ?? '',
    item.sourcingRef ?? '',
    item.notes ?? '',
    item.updatedAt ?? '',
  ];
}

function serializeCsv(manifest: ProcurementManifest, protectFormulas: boolean): string {
  const lines: string[] = [MANIFEST_COLUMNS.join(',')];
  for (const item of manifest.items) {
    lines.push(rowToColumnStrings(item).map((cell) => formatCsvCell(cell, protectFormulas)).join(','));
  }
  return `${lines.join('\n')}\n`;
}

function projectItemToTabular(
  item: ProcurementManifestItem,
  defaultCurrency?: string,
): ProcurementManifestItem {
  const unitPrice = item.unitPrice !== undefined && item.unitPrice !== null ? item.unitPrice : undefined;
  const currency = item.currency ?? (unitPrice !== undefined ? defaultCurrency : undefined);
  const { shortfall } = computeRemainingAndShortfall({
    status: item.status,
    quantityRequired: item.quantityRequired,
    quantityFulfilled: item.quantityFulfilled,
    orphaned: false,
  });
  return {
    partId: item.partId,
    item: item.item.trim() || item.partId,
    category: item.category,
    ...(item.sku ? { sku: item.sku } : {}),
    ...(item.mpn ? { mpn: item.mpn } : {}),
    quantityRequired: item.quantityRequired,
    ...(item.quantityFulfilled !== undefined ? { quantityFulfilled: item.quantityFulfilled } : {}),
    ...(shortfall > 0 ? { shortfall } : {}),
    status: item.status,
    ...(item.vendor ? { vendor: item.vendor } : {}),
    ...(item.orderRef ? { orderRef: item.orderRef } : {}),
    ...(unitPrice !== undefined ? { unitPrice } : {}),
    ...(currency ? { currency } : {}),
    ...(item.sourcingApproval ? { sourcingApproval: item.sourcingApproval } : {}),
    ...(item.sourcingRef ? { sourcingRef: item.sourcingRef } : {}),
    ...(item.notes ? { notes: item.notes } : {}),
    ...(item.updatedAt ? { updatedAt: item.updatedAt } : {}),
  };
}

function serializeMarkdown(manifest: ProcurementManifest): { text: string; sha256: string } {
  const tabularManifest = finalizeManifest(
    manifest.items.map((item) => projectItemToTabular(item, manifest.defaultCurrency)),
    {
      ...(manifest.documentRevision ? { documentRevision: manifest.documentRevision } : {}),
      ...(manifest.defaultCurrency ? { defaultCurrency: manifest.defaultCurrency } : {}),
    },
  );
  const metaTokens = [`v${manifest.version}`, `sha256:${tabularManifest.sha256}`];
  if (manifest.defaultCurrency) metaTokens.push(`defaultCurrency:${manifest.defaultCurrency}`);
  if (manifest.documentRevision) metaTokens.push(`documentRevision:${manifest.documentRevision}`);

  const lines: string[] = [
    `<!-- ${PROCUREMENT_MANIFEST_SCHEMA} ${metaTokens.join(' ')} -->`,
    `# Procurement Manifest`,
    '',
    `| ${MANIFEST_COLUMNS.join(' | ')} |`,
    `| ${MANIFEST_COLUMNS.map((c) => (c === 'quantityRequired' || c === 'quantityFulfilled' || c === 'unitPrice' ? '---:' : '---')).join(' | ')} |`,
  ];
  for (const item of manifest.items) {
    const cells = rowToColumnStrings(item).map(escapeMarkdownCell);
    lines.push(`| ${cells.join(' | ')} |`);
  }
  lines.push('');
  const s = manifest.summary;
  lines.push(`## Summary`);
  lines.push(`- Rows: ${s.totalRows} (bought: ${s.boughtRows}, made: ${s.madeRows}, manual: ${s.manualRows}, orphaned: ${s.orphanedRows})`);
  lines.push(`- Remaining to buy: ${s.remainingToBuyRows} rows, ${s.remainingToBuyQty} qty (shortfalls: ${s.shortfallRows} rows / ${s.shortfallQty} qty)`);
  lines.push(`- Unpriced active rows: ${s.unpricedRows}; pending sourcing approval: ${s.pendingApprovalRows}`);
  for (const cur of s.totalsByCurrency) {
    lines.push(`- ${cur.currency}: total=${cur.totalAmount} (approved=${cur.approvedTotalAmount}, pending=${cur.pendingApprovalAmount}), remaining=${cur.remainingToBuyAmount} (approved=${cur.approvedRemainingToBuyAmount})`);
  }
  return { text: `${lines.join('\n')}\n`, sha256: tabularManifest.sha256 };
}

/**
 * Export BOM + procurement progress to a deterministic, version-control-friendly plain-text manifest
 * (`json`, `csv`, or `markdown`) along with its canonical SHA-256 digest.
 */
export function exportProcurementManifest(
  source: ProcurementSourceInput,
  options: ExportProcurementManifestOptions = {},
): ExportedProcurementManifest {
  const format: ProcurementManifestFormat = options.format ?? 'json';
  const includeMade = options.includeMade ?? true;
  const includeOrphaned = options.includeOrphaned ?? true;
  const procState = source.procurement ?? source.doc?.procurement;
  const defaultCurrency = validateOptionalCurrency(
    options.defaultCurrency ?? procState?.defaultCurrency,
    'exportProcurementManifest.defaultCurrency',
  );
  const items = buildManifestItems(source, { includeMade, includeOrphaned, defaultCurrency });
  const docRev = source.doc ? documentRevision(source.doc) : undefined;
  const manifest = finalizeManifest(items, {
    ...(docRev ? { documentRevision: docRev } : {}),
    ...(defaultCurrency ? { defaultCurrency } : {}),
  });

  if (format === 'json') {
    const text = `${JSON.stringify(manifest, null, 2)}\n`;
    return {
      format,
      mimeType: 'application/json',
      filename: 'procurement-manifest.json',
      text,
      manifest,
      sha256: manifest.sha256,
      textSha256: sha256Text(text),
    };
  }
  if (format === 'csv') {
    const text = serializeCsv(manifest, options.protectFormulas === true);
    return {
      format,
      mimeType: 'text/csv',
      filename: 'procurement-manifest.csv',
      text,
      manifest,
      sha256: manifest.sha256,
      textSha256: sha256Text(text),
    };
  }
  if (format === 'markdown') {
    const { text, sha256 } = serializeMarkdown(manifest);
    return {
      format,
      mimeType: 'text/markdown',
      filename: 'procurement-manifest.md',
      text,
      manifest,
      sha256,
      textSha256: sha256Text(text),
    };
  }
  throw refusal('PROCUREMENT_INVALID', `Unsupported manifest format "${String(format)}".`);
}

// ---------------------------------------------------------------------------
// Strict parsers (JSON, RFC 4180 CSV, Markdown table)
// ---------------------------------------------------------------------------

function detectManifestFormat(raw: string): ProcurementManifestFormat {
  const trimmed = raw.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'json';
  if (trimmed.startsWith(`<!-- ${PROCUREMENT_MANIFEST_SCHEMA}`) || trimmed.startsWith('#') || trimmed.startsWith('|')) {
    return 'markdown';
  }
  return 'csv';
}

function parseRfc4180Csv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let fieldStart = true;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
          // After closing quote, only delimiter, CR/LF, or EOF is valid.
          const next = i + 1 < text.length ? text[i + 1] : '';
          if (next !== '' && next !== ',' && next !== '\n' && next !== '\r') {
            throw refusal('PROCUREMENT_MANIFEST_MALFORMED', `Malformed CSV: unexpected character "${next}" after closing quote.`);
          }
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (fieldStart && ch === '"') {
      inQuotes = true;
      fieldStart = false;
      continue;
    }
    if (ch === '"') {
      throw refusal('PROCUREMENT_MANIFEST_MALFORMED', 'Malformed CSV: unescaped quote inside unquoted field.');
    }
    if (ch === ',') {
      row.push(cell);
      cell = '';
      fieldStart = true;
      continue;
    }
    if (ch === '\r') {
      if (i + 1 < text.length && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      fieldStart = true;
      continue;
    }
    if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      fieldStart = true;
      continue;
    }
    cell += ch;
    fieldStart = false;
  }

  if (inQuotes) {
    throw refusal('PROCUREMENT_MANIFEST_MALFORMED', 'Malformed CSV: unclosed quoted field.');
  }
  if (!fieldStart || row.length > 0 || cell.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ''));
}

function splitMarkdownRow(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) {
    throw refusal('PROCUREMENT_MANIFEST_MALFORMED', `Malformed Markdown table row: "${trimmed}".`);
  }
  const inner = trimmed.slice(1, -1);
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '\\' && i + 1 < inner.length) {
      current += ch + inner[i + 1];
      i++;
      continue;
    }
    if (ch === '|') {
      cells.push(unescapeMarkdownCell(current.trim()));
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(unescapeMarkdownCell(current.trim()));
  return cells;
}

function parseTabularRows(
  headers: readonly string[],
  dataRows: readonly (readonly string[])[],
  sourceLabel: string,
  defaultCurrency?: string,
): ProcurementManifestItem[] {
  if (headers.length === 0) {
    throw refusal('PROCUREMENT_MANIFEST_MALFORMED', `${sourceLabel}: missing header row.`);
  }
  const colIndex = new Map<string, number>();
  for (let c = 0; c < headers.length; c++) {
    const h = headers[c].trim();
    if (!h) {
      throw refusal('PROCUREMENT_MANIFEST_MALFORMED', `${sourceLabel}: empty header column at index ${c}.`);
    }
    if (FORBIDDEN_KEYS.has(h)) {
      throw refusal('PROCUREMENT_PROTOTYPE_POLLUTION', `${sourceLabel}: forbidden column header "${h}".`);
    }
    if (colIndex.has(h)) {
      throw refusal('PROCUREMENT_MANIFEST_MALFORMED', `${sourceLabel}: duplicate column header "${h}".`);
    }
    colIndex.set(h, c);
  }
  for (const required of ['partId', 'quantityRequired', 'status'] as const) {
    if (!colIndex.has(required)) {
      throw refusal('PROCUREMENT_MANIFEST_MALFORMED', `${sourceLabel}: missing required column "${required}".`);
    }
  }

  const seenIds = new Set<string>();
  const items: ProcurementManifestItem[] = [];

  for (let r = 0; r < dataRows.length; r++) {
    const cells = dataRows[r];
    const where = `${sourceLabel} row ${r + 1}`;
    if (cells.length !== headers.length) {
      throw refusal(
        'PROCUREMENT_MANIFEST_MALFORMED',
        `${where}: expected ${headers.length} columns, received ${cells.length}.`,
      );
    }
    const get = (name: string): string => {
      const idx = colIndex.get(name);
      return idx === undefined ? '' : cells[idx].trim();
    };

    const partId = validatePartId(get('partId'), where);
    if (seenIds.has(partId)) {
      throw refusal('PROCUREMENT_DUPLICATE_KEY', `${where}: duplicate partId "${partId}".`);
    }
    seenIds.add(partId);

    const qtyNum = parseStrictNumericCell(get('quantityRequired'), 'quantityRequired', where);
    const quantityRequired = validateNonNegInt(qtyNum, 'quantityRequired', where);
    const fulfilledRaw = get('quantityFulfilled');
    const quantityFulfilled = fulfilledRaw !== ''
      ? validateNonNegInt(parseStrictNumericCell(fulfilledRaw, 'quantityFulfilled', where), 'quantityFulfilled', where)
      : undefined;
    const status = validateStatus(get('status'), `${where} (${partId})`);
    const categoryRaw = get('category');
    const category: ProcurementRowCategory = categoryRaw !== '' ? validateCategory(categoryRaw, `${where} (${partId})`) : 'bought';
    const priceRaw = get('unitPrice');
    const unitPrice = priceRaw !== ''
      ? validateOptionalUnitPrice(parseStrictNumericCell(priceRaw, 'unitPrice', where), `${where} (${partId})`)
      : undefined;
    const currencyRaw = get('currency');
    const currency = validateOptionalCurrency(currencyRaw, `${where} (${partId})`)
      ?? (unitPrice !== undefined && unitPrice !== null ? defaultCurrency : undefined);
    const approvalRaw = get('sourcingApproval');
    const sourcingApproval = approvalRaw !== ''
      ? validateSourcingApproval(approvalRaw, `${where} (${partId})`)
      : undefined;
    const updatedAt = validateOptionalTimestamp(get('updatedAt'), `${where} (${partId})`);
    const itemLabel = get('item') || partId;
    const sku = get('sku') || undefined;
    const mpn = get('mpn') || undefined;
    const vendor = get('vendor') || undefined;
    const orderRef = get('orderRef') || undefined;
    const sourcingRef = get('sourcingRef') || undefined;
    const notes = get('notes') || undefined;

    const { shortfall } = computeRemainingAndShortfall({
      status,
      quantityRequired,
      quantityFulfilled,
      orphaned: false,
    });

    items.push({
      partId,
      item: itemLabel,
      category,
      ...(sku ? { sku } : {}),
      ...(mpn ? { mpn } : {}),
      quantityRequired,
      ...(quantityFulfilled !== undefined ? { quantityFulfilled } : {}),
      ...(shortfall > 0 ? { shortfall } : {}),
      status,
      ...(vendor ? { vendor } : {}),
      ...(orderRef ? { orderRef } : {}),
      ...(unitPrice !== undefined ? { unitPrice } : {}),
      ...(currency ? { currency } : {}),
      ...(sourcingApproval ? { sourcingApproval } : {}),
      ...(sourcingRef ? { sourcingRef } : {}),
      ...(notes ? { notes } : {}),
      ...(updatedAt ? { updatedAt } : {}),
    });
  }

  return items;
}

function validateJsonItem(raw: unknown, index: number, defaultCurrency?: string): ProcurementManifestItem {
  const where = `manifest.items[${index}]`;
  if (!isPlainObject(raw)) {
    throw refusal('PROCUREMENT_MANIFEST_MALFORMED', `${where}: item must be an object.`);
  }
  const partId = validatePartId(raw.partId, where);
  const status = validateStatus(raw.status, `${where} (${partId})`);
  const quantityRequired = validateNonNegInt(raw.quantityRequired, 'quantityRequired', `${where} (${partId})`);
  const quantityFulfilled = raw.quantityFulfilled !== undefined
    ? validateNonNegInt(raw.quantityFulfilled, 'quantityFulfilled', `${where} (${partId})`)
    : undefined;
  const category: ProcurementRowCategory = raw.category !== undefined
    ? validateCategory(raw.category, `${where} (${partId})`)
    : 'bought';
  const unitPrice = validateOptionalUnitPrice(raw.unitPrice, `${where} (${partId})`);
  const currency = validateOptionalCurrency(raw.currency, `${where} (${partId})`)
    ?? (unitPrice !== undefined && unitPrice !== null ? defaultCurrency : undefined);
  const sourcingApproval = raw.sourcingApproval !== undefined
    ? validateSourcingApproval(raw.sourcingApproval, `${where} (${partId})`)
    : undefined;
  const updatedAt = validateOptionalTimestamp(raw.updatedAt, `${where} (${partId})`);
  const item = validateOptionalText(raw.item, 'item', `${where} (${partId})`) ?? partId;
  const sku = validateOptionalText(raw.sku, 'sku', `${where} (${partId})`);
  const mpn = validateOptionalText(raw.mpn, 'mpn', `${where} (${partId})`);
  const vendor = validateOptionalText(raw.vendor, 'vendor', `${where} (${partId})`);
  const orderRef = validateOptionalText(raw.orderRef, 'orderRef', `${where} (${partId})`);
  const sourcingRef = validateOptionalText(raw.sourcingRef, 'sourcingRef', `${where} (${partId})`);
  const notes = validateOptionalText(raw.notes, 'notes', `${where} (${partId})`);
  const kind = validateOptionalText(raw.kind, 'kind', `${where} (${partId})`);
  const size = validateOptionalText(raw.size, 'size', `${where} (${partId})`);
  const row = raw.row === null ? null : validateOptionalText(raw.row, 'row', `${where} (${partId})`);
  const material = raw.material === null ? null : validateOptionalText(raw.material, 'material', `${where} (${partId})`);
  if (raw.estimate !== undefined && typeof raw.estimate !== 'boolean') {
    throw refusal('PROCUREMENT_INVALID', `${where} (${partId}): estimate must be boolean.`);
  }
  if (raw.orphaned !== undefined && typeof raw.orphaned !== 'boolean') {
    throw refusal('PROCUREMENT_INVALID', `${where} (${partId}): orphaned must be boolean.`);
  }
  const orphaned = raw.orphaned === true ? true : undefined;

  const { shortfall } = computeRemainingAndShortfall({
    status,
    quantityRequired,
    quantityFulfilled,
    orphaned,
  });

  return {
    partId,
    item,
    category,
    ...(kind !== undefined ? { kind } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(row !== undefined ? { row } : {}),
    ...(material !== undefined ? { material } : {}),
    ...(sku ? { sku } : {}),
    ...(mpn ? { mpn } : {}),
    quantityRequired,
    ...(quantityFulfilled !== undefined ? { quantityFulfilled } : {}),
    ...(shortfall > 0 ? { shortfall } : {}),
    status,
    ...(vendor ? { vendor } : {}),
    ...(orderRef ? { orderRef } : {}),
    ...(unitPrice !== undefined ? { unitPrice } : {}),
    ...(currency ? { currency } : {}),
    ...(sourcingApproval ? { sourcingApproval } : {}),
    ...(sourcingRef ? { sourcingRef } : {}),
    ...(raw.estimate === true ? { estimate: true } : {}),
    ...(notes ? { notes } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(orphaned ? { orphaned: true } : {}),
  };
}

/**
 * Strictly parse and validate a procurement manifest from JSON, CSV, or Markdown text (or JSON object).
 * Refuses invalid statuses, negative/NaN/Infinity numbers, duplicate keys, malformed syntax, and
 * prototype-pollution keys with zero partial state.
 */
export function parseProcurementManifest(
  raw: string | unknown,
  options: ParseProcurementManifestOptions = {},
): ParsedProcurementManifest {
  const optDefaultCurrency = validateOptionalCurrency(options.defaultCurrency, 'parseProcurementManifest.defaultCurrency');

  if (typeof raw !== 'string') {
    assertNoForbiddenKeys(raw, 'manifest');
    if (!isPlainObject(raw)) {
      throw refusal('PROCUREMENT_MANIFEST_MALFORMED', 'Procurement manifest must be a JSON string, CSV/Markdown text, or manifest object.');
    }
    return parseJsonManifestObject(raw, optDefaultCurrency, options.verifyDigest === true);
  }

  if (raw.trim().length === 0) {
    throw refusal('PROCUREMENT_MANIFEST_MALFORMED', 'Procurement manifest text is empty.');
  }

  const format = options.format ?? detectManifestFormat(raw);
  if (format === 'json') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw refusal(
        'PROCUREMENT_MANIFEST_MALFORMED',
        `Malformed JSON procurement manifest: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    assertNoForbiddenKeys(parsed, 'manifest');
    if (!isPlainObject(parsed)) {
      throw refusal('PROCUREMENT_MANIFEST_MALFORMED', 'JSON procurement manifest root must be an object.');
    }
    return parseJsonManifestObject(parsed, optDefaultCurrency, options.verifyDigest === true);
  }

  if (format === 'csv') {
    const rows = parseRfc4180Csv(raw);
    if (rows.length < 1) {
      throw refusal('PROCUREMENT_MANIFEST_MALFORMED', 'CSV procurement manifest has no header row.');
    }
    const [headers, ...dataRows] = rows;
    const items = parseTabularRows(headers, dataRows, 'CSV manifest', optDefaultCurrency);
    const manifest = finalizeManifest(items, { ...(optDefaultCurrency ? { defaultCurrency: optDefaultCurrency } : {}) });
    if (options.verifyDigest) {
      throw refusal('PROCUREMENT_MANIFEST_DIGEST_MISMATCH', 'CSV manifest does not embed a sha256 digest to verify.');
    }
    return {
      format: 'csv',
      manifest,
      declaredDigest: null,
      computedDigest: manifest.sha256,
      digestMatches: null,
    };
  }

  if (format === 'markdown') {
    const rawLines = raw.split(/\r?\n/);
    let declaredDigest: string | null = null;
    let metaCurrency = optDefaultCurrency;
    let docRev: string | undefined;

    for (const line of rawLines) {
      const m = line.match(/<!--\s*barocss-procurement-manifest\s+([^>]+?)\s*-->/);
      if (m) {
        const tokens = m[1].trim().split(/\s+/);
        for (const token of tokens) {
          if (token.startsWith('sha256:')) declaredDigest = token.slice('sha256:'.length);
          else if (token.startsWith('defaultCurrency:') && !metaCurrency) {
            metaCurrency = validateOptionalCurrency(token.slice('defaultCurrency:'.length), 'Markdown manifest defaultCurrency');
          } else if (token.startsWith('documentRevision:')) {
            docRev = token.slice('documentRevision:'.length);
          }
        }
        break;
      }
    }

    const headerIdx = rawLines.findIndex((l) => l.trim().startsWith('|') && l.trim().endsWith('|'));
    if (headerIdx < 0 || headerIdx + 1 >= rawLines.length) {
      throw refusal('PROCUREMENT_MANIFEST_MALFORMED', 'Markdown procurement manifest is missing a table header.');
    }
    const headers = splitMarkdownRow(rawLines[headerIdx]);
    const sepCells = splitMarkdownRow(rawLines[headerIdx + 1]);
    if (sepCells.length !== headers.length || !sepCells.every((c) => /^:?-{3,}:?$/.test(c))) {
      throw refusal('PROCUREMENT_MANIFEST_MALFORMED', 'Markdown procurement manifest has an invalid table separator row.');
    }

    const dataRows: string[][] = [];
    for (let i = headerIdx + 2; i < rawLines.length; i++) {
      const trimmed = rawLines[i].trim();
      if (!trimmed.startsWith('|')) break;
      dataRows.push(splitMarkdownRow(trimmed));
    }

    const items = parseTabularRows(headers, dataRows, 'Markdown manifest', metaCurrency);
    const manifest = finalizeManifest(items, {
      ...(docRev ? { documentRevision: docRev } : {}),
      ...(metaCurrency ? { defaultCurrency: metaCurrency } : {}),
    });
    const digestMatches = declaredDigest !== null ? declaredDigest === manifest.sha256 : null;
    if (options.verifyDigest && digestMatches !== true) {
      throw refusal(
        'PROCUREMENT_MANIFEST_DIGEST_MISMATCH',
        `Manifest SHA-256 digest mismatch (declared=${declaredDigest ?? 'none'}, computed=${manifest.sha256}).`,
      );
    }
    return {
      format: 'markdown',
      manifest,
      declaredDigest,
      computedDigest: manifest.sha256,
      digestMatches,
    };
  }

  throw refusal('PROCUREMENT_INVALID', `Unsupported manifest format "${String(format)}".`);
}

function parseJsonManifestObject(
  obj: Record<string, unknown>,
  optDefaultCurrency: string | undefined,
  verifyDigest: boolean,
): ParsedProcurementManifest {
  if (obj.schema !== PROCUREMENT_MANIFEST_SCHEMA) {
    throw refusal(
      'PROCUREMENT_MANIFEST_MALFORMED',
      `Invalid manifest schema "${String(obj.schema)}" (expected "${PROCUREMENT_MANIFEST_SCHEMA}").`,
    );
  }
  if (obj.version !== PROCUREMENT_MANIFEST_VERSION) {
    throw refusal(
      'PROCUREMENT_MANIFEST_MALFORMED',
      `Unsupported manifest version "${String(obj.version)}" (expected ${PROCUREMENT_MANIFEST_VERSION}).`,
    );
  }
  if (!Array.isArray(obj.items)) {
    throw refusal('PROCUREMENT_MANIFEST_MALFORMED', 'Manifest items must be an array.');
  }
  const defaultCurrency = validateOptionalCurrency(obj.defaultCurrency, 'manifest.defaultCurrency') ?? optDefaultCurrency;
  const documentRevisionStr = validateOptionalText(obj.documentRevision, 'documentRevision', 'manifest');
  const declaredDigest = obj.sha256 === undefined
    ? null
    : typeof obj.sha256 === 'string' && /^[a-f0-9]{64}$/.test(obj.sha256)
      ? obj.sha256
      : (() => {
        throw refusal('PROCUREMENT_MANIFEST_MALFORMED', 'manifest.sha256 must be a 64-character lowercase hex string.');
      })();

  const seenIds = new Set<string>();
  const items: ProcurementManifestItem[] = [];
  for (let i = 0; i < obj.items.length; i++) {
    const validated = validateJsonItem(obj.items[i], i, defaultCurrency);
    if (seenIds.has(validated.partId)) {
      throw refusal('PROCUREMENT_DUPLICATE_KEY', `manifest.items[${i}]: duplicate partId "${validated.partId}".`);
    }
    seenIds.add(validated.partId);
    items.push(validated);
  }

  const manifest = finalizeManifest(items, {
    ...(documentRevisionStr ? { documentRevision: documentRevisionStr } : {}),
    ...(defaultCurrency ? { defaultCurrency } : {}),
  });
  const digestMatches = declaredDigest !== null ? declaredDigest === manifest.sha256 : null;
  if (verifyDigest && digestMatches !== true) {
    throw refusal(
      'PROCUREMENT_MANIFEST_DIGEST_MISMATCH',
      `Manifest SHA-256 digest mismatch (declared=${declaredDigest ?? 'none'}, computed=${manifest.sha256}).`,
    );
  }
  return {
    format: 'json',
    manifest,
    declaredDigest,
    computedDigest: manifest.sha256,
    digestMatches,
  };
}

// ---------------------------------------------------------------------------
// Deterministic conflict-aware sync back into StudioDoc
// ---------------------------------------------------------------------------

const HUMAN_EDITABLE_FIELDS = [
  'status',
  'sku',
  'mpn',
  'vendor',
  'orderRef',
  'unitPrice',
  'currency',
  'sourcingApproval',
  'sourcingRef',
  'notes',
  'updatedAt',
] as const;

type HumanField = typeof HUMAN_EDITABLE_FIELDS[number];

function fieldEquals(a: unknown, b: unknown): boolean {
  const na = a === undefined ? null : a;
  const nb = b === undefined ? null : b;
  return na === nb;
}

function timestampMs(ts: string | undefined): number | null {
  if (!ts) return null;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : null;
}

function toDocRecord(item: ProcurementManifestItem): ProcurementItemRecord {
  return {
    partId: item.partId,
    item: item.item,
    category: item.category,
    ...(item.sku ? { sku: item.sku } : {}),
    ...(item.mpn ? { mpn: item.mpn } : {}),
    status: item.status,
    ...(item.quantityFulfilled !== undefined ? { quantityFulfilled: item.quantityFulfilled } : {}),
    quantityRequiredSnapshot: item.quantityRequired,
    ...(item.vendor ? { vendor: item.vendor } : {}),
    ...(item.orderRef ? { orderRef: item.orderRef } : {}),
    ...(item.unitPrice !== undefined ? { unitPrice: item.unitPrice } : {}),
    ...(item.currency ? { currency: item.currency } : {}),
    ...(item.sourcingApproval ? { sourcingApproval: item.sourcingApproval } : {}),
    ...(item.sourcingRef ? { sourcingRef: item.sourcingRef } : {}),
    ...(item.notes ? { notes: item.notes } : {}),
    ...(item.updatedAt ? { updatedAt: item.updatedAt } : {}),
  };
}

function resolveIncomingManifest(
  input: string | ProcurementManifest | ParsedProcurementManifest,
  options: SyncProcurementManifestOptions,
): ParsedProcurementManifest {
  if (typeof input === 'string') {
    return parseProcurementManifest(input, {
      format: options.format,
      defaultCurrency: options.defaultCurrency,
      verifyDigest: options.verifyDigest,
    });
  }
  if ('computedDigest' in input && 'manifest' in input) {
    // Re-validate defensively so untrusted caller-assembled objects cannot bypass guards.
    return parseProcurementManifest(input.manifest, {
      defaultCurrency: options.defaultCurrency,
      verifyDigest: options.verifyDigest,
    });
  }
  return parseProcurementManifest(input, {
    defaultCurrency: options.defaultCurrency,
    verifyDigest: options.verifyDigest,
  });
}

/**
 * Deterministically synchronize an edited procurement manifest back into a `StudioDoc` + live BOM.
 *
 * Guarantees:
 * - Pure & atomic: validates the entire manifest first; never mutates the input `doc` or leaves partial state.
 * - Design quantity changes (e.g. 4 -> 6 while 4 are `on_hand`) compute exact `shortfall` without overwriting human status/notes.
 * - Removed BOM rows are reported as `orphaned` (preserved unless `pruneOrphaned: true`), never silently deleted.
 * - New BOM rows are added as `new_item` (`to_buy` for bought, `not_needed` for made); manual entries are preserved.
 * - Structural BOM mismatches, stale manifest timestamps, and 3-way concurrent edits are reported in `receipt.conflicts` without silently overwriting document truth.
 */
export function syncProcurementManifest(
  doc: StudioDoc,
  bomOrPanel: Bom | BomPanelData,
  manifestInput: string | ProcurementManifest | ParsedProcurementManifest,
  options: SyncProcurementManifestOptions = {},
): ProcurementSyncResult {
  const parsed = resolveIncomingManifest(manifestInput, options);
  const incomingManifest = parsed.manifest;
  const includeMade = options.includeMade ?? true;
  const bom = isBomPanelData(bomOrPanel) ? bomOrPanel.bom : bomOrPanel;
  const made = isBomPanelData(bomOrPanel) ? bomOrPanel.made : undefined;

  const existingMap = validateDocProcurementItems(doc.procurement);
  const liveRows = collectLiveBomRows(bom, made, includeMade);
  const defaultCurrency = validateOptionalCurrency(
    options.defaultCurrency ?? incomingManifest.defaultCurrency ?? doc.procurement?.defaultCurrency,
    'syncProcurementManifest.defaultCurrency',
  );

  const incomingMap = new Map<string, ProcurementManifestItem>();
  for (const item of incomingManifest.items) {
    incomingMap.set(item.partId, item);
  }

  const baseMap = new Map<string, ProcurementManifestItem>();
  if (options.baseManifest) {
    const validatedBase = parseProcurementManifest(options.baseManifest, { defaultCurrency });
    for (const item of validatedBase.manifest.items) {
      baseMap.set(item.partId, item);
    }
  }

  const updatedItems: ProcurementItemChange[] = [];
  const addedItems: ProcurementAddedItem[] = [];
  const orphanedItems: ProcurementOrphanedItem[] = [];
  const quantityChanges: ProcurementQuantityChange[] = [];
  const shortfalls: ProcurementShortfall[] = [];
  const conflicts: ProcurementSyncConflict[] = [];
  let unchangedCount = 0;

  const nextRecords = new Map<string, ProcurementItemRecord>();

  // 1. Reconcile every live BOM row
  for (const live of liveRows.values()) {
    const partId = live.partId;
    const prev = existingMap.get(partId);
    const inc = incomingMap.get(partId);
    const base = baseMap.get(partId);

    if (!inc) {
      // Newly added BOM part (absent from manifest)
      if (!prev) {
        const defaultStatus: ProcurementStatus = live.category === 'bought' ? 'to_buy' : 'not_needed';
        const rec: ProcurementItemRecord = {
          partId,
          item: live.item,
          category: live.category,
          ...(live.sku ? { sku: live.sku } : {}),
          ...(live.mpn ? { mpn: live.mpn } : {}),
          status: defaultStatus,
          quantityRequiredSnapshot: live.quantityRequired,
          ...(live.sourcingRef ? { sourcingRef: live.sourcingRef } : {}),
        };
        nextRecords.set(partId, rec);
        addedItems.push({
          partId,
          item: live.item,
          kind: 'new_item',
          category: live.category,
          quantityRequired: live.quantityRequired,
          status: defaultStatus,
        });
      } else {
        // Already existed in doc.procurement; check if BOM qty grew beyond fulfilled qty
        const quantityFulfilled = prev.quantityFulfilled !== undefined
          ? prev.quantityFulfilled
          : (prev.status === 'on_hand' || prev.status === 'ordered') && prev.quantityRequiredSnapshot !== undefined
            ? prev.quantityRequiredSnapshot
            : undefined;
        const nextRec: ProcurementItemRecord = {
          ...prev,
          item: live.item,
          category: live.category,
          ...(quantityFulfilled !== undefined ? { quantityFulfilled } : {}),
          quantityRequiredSnapshot: live.quantityRequired,
        };
        nextRecords.set(partId, nextRec);
        const { shortfall } = computeRemainingAndShortfall({
          status: nextRec.status,
          quantityRequired: live.quantityRequired,
          quantityFulfilled,
          orphaned: false,
        });
        if (shortfall > 0) {
          shortfalls.push({
            partId,
            item: live.item,
            quantityRequired: live.quantityRequired,
            quantityFulfilled: quantityFulfilled ?? 0,
            shortfall,
            status: nextRec.status,
            estimatedCost: nextRec.unitPrice !== undefined && nextRec.unitPrice !== null ? r6(nextRec.unitPrice * shortfall) : null,
            ...(nextRec.currency ?? defaultCurrency ? { currency: nextRec.currency ?? defaultCurrency } : {}),
          });
        }
        unchangedCount += 1;
      }
      continue;
    }

    // Structural BOM field mismatches (item label / category): live BOM truth wins, report conflict!
    if (inc.item && inc.item !== live.item) {
      conflicts.push({
        kind: 'bom_field_mismatch',
        partId,
        field: 'item',
        manifestValue: inc.item,
        documentValue: live.item,
        resolution: 'kept_document_bom',
        message: `Manifest item label "${inc.item}" disagrees with live BOM "${live.item}"; kept live BOM label.`,
      });
    }
    if (inc.category !== 'manual' && inc.category !== live.category) {
      conflicts.push({
        kind: 'bom_field_mismatch',
        partId,
        field: 'category',
        manifestValue: inc.category,
        documentValue: live.category,
        resolution: 'kept_document_bom',
        message: `Manifest category "${inc.category}" disagrees with live BOM "${live.category}"; kept live BOM category.`,
      });
    }

    // Merge human-editable fields with 3-way and timestamp conflict checks
    const prevStatus: ProcurementStatus = prev?.status ?? (live.category === 'bought' ? 'to_buy' : 'not_needed');
    const prevView: Record<HumanField, unknown> = {
      status: prevStatus,
      sku: prev?.sku ?? live.sku,
      mpn: prev?.mpn ?? live.mpn,
      vendor: prev?.vendor,
      orderRef: prev?.orderRef,
      unitPrice: prev?.unitPrice,
      currency: prev?.currency,
      sourcingApproval: prev?.sourcingApproval,
      sourcingRef: prev?.sourcingRef ?? live.sourcingRef,
      notes: prev?.notes,
      updatedAt: prev?.updatedAt,
    };
    const incView: Record<HumanField, unknown> = {
      status: inc.status,
      sku: inc.sku ?? live.sku,
      mpn: inc.mpn ?? live.mpn,
      vendor: inc.vendor,
      orderRef: inc.orderRef,
      unitPrice: inc.unitPrice,
      currency: inc.currency,
      sourcingApproval: inc.sourcingApproval,
      sourcingRef: inc.sourcingRef ?? live.sourcingRef,
      notes: inc.notes,
      updatedAt: inc.updatedAt,
    };

    const prevTs = timestampMs(prev?.updatedAt);
    const incTs = timestampMs(inc.updatedAt);
    const isStaleEdit = !options.overwriteNewer && prev !== undefined && prevTs !== null && incTs !== null && incTs < prevTs;

    const mergedHuman: Record<HumanField, unknown> = { ...prevView };
    const fieldChanges: ProcurementFieldChange[] = [];

    for (const field of HUMAN_EDITABLE_FIELDS) {
      const beforeVal = prevView[field];
      const incomingVal = incView[field];
      if (fieldEquals(beforeVal, incomingVal)) continue;

      // 3-way concurrent edit check when baseManifest is provided
      if (base && prev) {
        const baseVal = (base as unknown as Record<string, unknown>)[field];
        const docChanged = !fieldEquals(baseVal, beforeVal);
        const manifestChanged = !fieldEquals(baseVal, incomingVal);
        if (docChanged && manifestChanged) {
          conflicts.push({
            kind: 'concurrent_edit',
            partId,
            field,
            manifestValue: incomingVal ?? null,
            documentValue: beforeVal ?? null,
            resolution: 'kept_document',
            message: `Both document and manifest modified "${field}" on "${partId}" since base manifest; kept document value.`,
          });
          continue;
        }
      }

      // Stale manifest timestamp check (never clobber newer doc edit unless overwriteNewer is true)
      if (isStaleEdit && field !== 'updatedAt') {
        conflicts.push({
          kind: 'stale_manifest_edit',
          partId,
          field,
          manifestValue: incomingVal ?? null,
          documentValue: beforeVal ?? null,
          resolution: 'kept_document',
          message: `Manifest edit for "${field}" on "${partId}" (${inc.updatedAt}) is older than document state (${prev!.updatedAt}); kept document value.`,
        });
        continue;
      }
      if (isStaleEdit && field === 'updatedAt') {
        continue;
      }

      mergedHuman[field] = incomingVal;
      fieldChanges.push({
        field,
        before: beforeVal ?? null,
        after: incomingVal ?? null,
      });
    }

    const finalStatus = mergedHuman.status as ProcurementStatus;
    const qtyMismatch = inc.quantityRequired !== live.quantityRequired;

    // Anchor quantityFulfilled cleanly across design quantity changes
    let quantityFulfilled: number | undefined;
    if (inc.quantityFulfilled !== undefined) {
      if (isStaleEdit && prev?.quantityFulfilled !== undefined && prev.quantityFulfilled !== inc.quantityFulfilled) {
        quantityFulfilled = prev.quantityFulfilled;
        conflicts.push({
          kind: 'stale_manifest_edit',
          partId,
          field: 'quantityFulfilled',
          manifestValue: inc.quantityFulfilled,
          documentValue: prev.quantityFulfilled,
          resolution: 'kept_document',
          message: `Manifest edit for "quantityFulfilled" on "${partId}" (${inc.updatedAt}) is older than document state (${prev.updatedAt}); kept document value.`,
        });
      } else if (
        base && prev
        && !fieldEquals(base.quantityFulfilled, prev.quantityFulfilled)
        && !fieldEquals(base.quantityFulfilled, inc.quantityFulfilled)
        && !fieldEquals(prev.quantityFulfilled, inc.quantityFulfilled)
      ) {
        quantityFulfilled = prev.quantityFulfilled;
        conflicts.push({
          kind: 'concurrent_edit',
          partId,
          field: 'quantityFulfilled',
          manifestValue: inc.quantityFulfilled,
          documentValue: prev.quantityFulfilled ?? null,
          resolution: 'kept_document',
          message: `Both document and manifest modified "quantityFulfilled" on "${partId}" since base manifest; kept document value.`,
        });
      } else {
        quantityFulfilled = inc.quantityFulfilled;
      }
    } else if (finalStatus === 'on_hand' || finalStatus === 'ordered') {
      if (qtyMismatch) {
        // Manifest declared e.g. 4 on_hand/ordered, while live BOM changed to 6 -> preserve 4 fulfilled!
        quantityFulfilled = inc.quantityRequired;
      } else if (prev?.quantityFulfilled !== undefined && finalStatus === prev.status) {
        quantityFulfilled = prev.quantityFulfilled;
      } else {
        quantityFulfilled = live.quantityRequired;
      }
    } else if (prev?.quantityFulfilled !== undefined && finalStatus === prev.status) {
      quantityFulfilled = prev.quantityFulfilled;
    }

    if (prev && !fieldEquals(prev.quantityFulfilled, quantityFulfilled)) {
      fieldChanges.push({
        field: 'quantityFulfilled',
        before: prev.quantityFulfilled ?? null,
        after: quantityFulfilled ?? null,
      });
    }

    const { shortfall } = computeRemainingAndShortfall({
      status: finalStatus,
      quantityRequired: live.quantityRequired,
      quantityFulfilled,
      orphaned: false,
    });

    if (qtyMismatch) {
      const delta = live.quantityRequired - inc.quantityRequired;
      quantityChanges.push({
        partId,
        item: live.item,
        manifestQty: inc.quantityRequired,
        bomQty: live.quantityRequired,
        delta,
        ...(quantityFulfilled !== undefined ? { quantityFulfilled } : {}),
        shortfall,
        status: finalStatus,
      });
      conflicts.push({
        kind: 'quantity_mismatch',
        partId,
        field: 'quantityRequired',
        manifestValue: inc.quantityRequired,
        documentValue: live.quantityRequired,
        resolution: shortfall > 0 ? 'kept_document_bom_with_shortfall' : 'kept_document_bom',
        message: shortfall > 0
          ? `BOM quantity for "${partId}" changed (${inc.quantityRequired} -> ${live.quantityRequired}) while ${quantityFulfilled ?? 0} are ${finalStatus}; preserved human status with shortfall=${shortfall}.`
          : `BOM quantity for "${partId}" differs from manifest (${inc.quantityRequired} -> ${live.quantityRequired}); kept live BOM quantity.`,
      });
    }

    if (shortfall > 0) {
      const price = mergedHuman.unitPrice as number | null | undefined;
      const cur = (mergedHuman.currency as string | undefined) ?? defaultCurrency;
      shortfalls.push({
        partId,
        item: live.item,
        quantityRequired: live.quantityRequired,
        quantityFulfilled: quantityFulfilled ?? 0,
        shortfall,
        status: finalStatus,
        estimatedCost: price !== undefined && price !== null ? r6(price * shortfall) : null,
        ...(cur ? { currency: cur } : {}),
      });
    }

    const nextRec: ProcurementItemRecord = {
      partId,
      item: live.item,
      category: live.category,
      ...(mergedHuman.sku ? { sku: mergedHuman.sku as string } : {}),
      ...(mergedHuman.mpn ? { mpn: mergedHuman.mpn as string } : {}),
      status: finalStatus,
      ...(quantityFulfilled !== undefined ? { quantityFulfilled } : {}),
      quantityRequiredSnapshot: live.quantityRequired,
      ...(mergedHuman.vendor ? { vendor: mergedHuman.vendor as string } : {}),
      ...(mergedHuman.orderRef ? { orderRef: mergedHuman.orderRef as string } : {}),
      ...(mergedHuman.unitPrice !== undefined ? { unitPrice: mergedHuman.unitPrice as number | null } : {}),
      ...(mergedHuman.currency ? { currency: mergedHuman.currency as string } : {}),
      ...(mergedHuman.sourcingApproval ? { sourcingApproval: mergedHuman.sourcingApproval as ProcurementSourcingApproval } : {}),
      ...(mergedHuman.sourcingRef ? { sourcingRef: mergedHuman.sourcingRef as string } : {}),
      ...(mergedHuman.notes ? { notes: mergedHuman.notes as string } : {}),
      ...(mergedHuman.updatedAt ? { updatedAt: mergedHuman.updatedAt as string } : {}),
    };
    nextRecords.set(partId, nextRec);

    if (fieldChanges.length > 0) {
      updatedItems.push({ partId, item: live.item, changes: fieldChanges });
    } else {
      unchangedCount += 1;
    }
  }

  // 2. Process manual rows and orphaned rows from incoming manifest & existing doc state
  const extraIds = new Set<string>([...incomingMap.keys(), ...existingMap.keys()]);
  for (const partId of [...extraIds].sort(compareAscii)) {
    if (liveRows.has(partId)) continue;
    const inc = incomingMap.get(partId);
    const prev = existingMap.get(partId);

    const isManual = inc ? inc.category === 'manual' : prev?.category === 'manual';
    if (isManual) {
      if (inc) {
        const nextRec = toDocRecord(inc);
        nextRecords.set(partId, nextRec);
        if (!prev) {
          addedItems.push({
            partId,
            item: inc.item,
            kind: 'manual_item',
            category: 'manual',
            quantityRequired: inc.quantityRequired,
            status: inc.status,
          });
        } else {
          const changes: ProcurementFieldChange[] = [];
          for (const field of HUMAN_EDITABLE_FIELDS) {
            const b = (prev as unknown as Record<string, unknown>)[field];
            const a = (nextRec as unknown as Record<string, unknown>)[field];
            if (!fieldEquals(b, a)) changes.push({ field, before: b ?? null, after: a ?? null });
          }
          if (changes.length > 0) updatedItems.push({ partId, item: inc.item, changes });
          else unchangedCount += 1;
        }
      } else if (prev) {
        nextRecords.set(partId, prev);
        unchangedCount += 1;
      }
      continue;
    }

    // Non-manual item no longer present in live BOM -> orphaned!
    const sourceRec: ProcurementItemRecord = inc ? toDocRecord({ ...inc, quantityRequired: 0, orphaned: true }) : prev!;
    orphanedItems.push({
      partId,
      item: sourceRec.item ?? partId,
      status: sourceRec.status,
      ...(sourceRec.vendor ? { vendor: sourceRec.vendor } : {}),
      ...(sourceRec.orderRef ? { orderRef: sourceRec.orderRef } : {}),
      ...(sourceRec.notes ? { notes: sourceRec.notes } : {}),
      reason: 'removed_from_bom',
    });
    if (!options.pruneOrphaned) {
      nextRecords.set(partId, { ...sourceRec, quantityRequiredSnapshot: 0 });
    }
  }

  updatedItems.sort((a, b) => compareAscii(a.partId, b.partId));
  addedItems.sort((a, b) => compareAscii(a.partId, b.partId));
  orphanedItems.sort((a, b) => compareAscii(a.partId, b.partId));
  quantityChanges.sort((a, b) => compareAscii(a.partId, b.partId));
  shortfalls.sort((a, b) => compareAscii(a.partId, b.partId));
  conflicts.sort((a, b) => compareAscii(a.partId, b.partId) || compareAscii(a.field, b.field));

  const sortedRecords = [...nextRecords.values()].sort((a, b) => compareAscii(a.partId, b.partId));
  const preliminaryProcurement: ProcurementDocState = {
    version: 1,
    ...(defaultCurrency ? { defaultCurrency } : {}),
    items: sortedRecords,
  };
  const preliminaryDoc: StudioDoc = { ...doc, procurement: preliminaryProcurement };
  const exported = exportProcurementManifest(
    { doc: preliminaryDoc, bom, made, procurement: preliminaryProcurement },
    { format: 'json', includeMade, includeOrphaned: !options.pruneOrphaned, defaultCurrency },
  );
  const finalProcurement: ProcurementDocState = {
    ...preliminaryProcurement,
    lastSyncedManifestDigest: exported.sha256,
  };
  const syncedDoc: StudioDoc = { ...doc, procurement: finalProcurement };
  const hasChanges = updatedItems.length > 0 || addedItems.length > 0 || quantityChanges.length > 0
    || (options.pruneOrphaned === true && orphanedItems.length > 0);

  const receipt: ProcurementSyncReceipt = {
    manifestDigest: parsed.computedDigest,
    syncedDigest: exported.sha256,
    hasChanges,
    hasConflicts: conflicts.length > 0,
    updatedItems,
    unchangedCount,
    addedItems,
    orphanedItems,
    quantityChanges,
    shortfalls,
    conflicts,
    summary: exported.manifest.summary,
  };

  return {
    ok: true,
    doc: syncedDoc,
    manifest: exported.manifest,
    summary: exported.manifest.summary,
    receipt,
  };
}
