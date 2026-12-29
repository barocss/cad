// Pure document-level procurement tracking & manifest schema types (#4915).

export const PROCUREMENT_MANIFEST_SCHEMA = 'barocss-procurement-manifest' as const;
export const PROCUREMENT_MANIFEST_VERSION = 1 as const;

/** Canonical procurement progress status for a BOM line or manual entry. */
export const PROCUREMENT_STATUSES = [
  'to_buy',
  'ordered',
  'on_hand',
  'backordered',
  'not_needed',
  'cancelled',
] as const;
export type ProcurementStatus = typeof PROCUREMENT_STATUSES[number];

/** Sourcing record approval status used to separate approved spend from pending estimates. */
export const PROCUREMENT_SOURCING_APPROVALS = [
  'approved',
  'pending',
  'rejected',
] as const;
export type ProcurementSourcingApproval = typeof PROCUREMENT_SOURCING_APPROVALS[number];

/** Origin category of a procurement manifest row. */
export const PROCUREMENT_ROW_CATEGORIES = [
  'bought',
  'made',
  'manual',
] as const;
export type ProcurementRowCategory = typeof PROCUREMENT_ROW_CATEGORIES[number];

/** Supported human-editable plain-text manifest formats. */
export type ProcurementManifestFormat = 'json' | 'csv' | 'markdown';

/** Persisted procurement metadata for one BOM line identity or manual consumable on `StudioDoc`. */
export interface ProcurementItemRecord {
  readonly partId: string;
  readonly item?: string;
  readonly category?: ProcurementRowCategory;
  readonly sku?: string;
  readonly mpn?: string;
  readonly status: ProcurementStatus;
  /** Last confirmed fulfilled/ordered quantity so BOM quantity growth computes exact shortfall. */
  readonly quantityFulfilled?: number;
  /** Last observed BOM required quantity snapshot (also serves as required qty for manual rows). */
  readonly quantityRequiredSnapshot?: number;
  readonly vendor?: string;
  readonly orderRef?: string;
  readonly unitPrice?: number | null;
  readonly currency?: string;
  readonly sourcingApproval?: ProcurementSourcingApproval;
  readonly sourcingRef?: string;
  readonly notes?: string;
  readonly updatedAt?: string;
}

/** Document-level persisted procurement state (`StudioDoc.procurement`). */
export interface ProcurementDocState {
  readonly version: 1;
  readonly defaultCurrency?: string;
  readonly items: readonly ProcurementItemRecord[];
  readonly lastSyncedManifestDigest?: string;
}

const STATUS_SET = new Set<string>(PROCUREMENT_STATUSES);
const APPROVAL_SET = new Set<string>(PROCUREMENT_SOURCING_APPROVALS);
const CATEGORY_SET = new Set<string>(PROCUREMENT_ROW_CATEGORIES);
const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);
const ISO_DATE_OR_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))?$/;
const CURRENCY_RE = /^[A-Za-z]{3}$/;

const isPlainObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Validate an ISO-8601 date (`YYYY-MM-DD`) or timestamp (`YYYY-MM-DDTHH:mm:ssZ`). */
export function isValidProcurementTimestamp(value: string): boolean {
  if (!ISO_DATE_OR_TIMESTAMP_RE.test(value)) return false;
  const datePart = value.slice(0, 10);
  const [yStr, mStr, dStr] = datePart.split('-');
  const y = Number(yStr), m = Number(mStr), d = Number(dStr);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return false;
  return !Number.isNaN(Date.parse(value));
}

/** Validate a persisted `StudioDoc.procurement` value on document load (returns problem text or `null`). */
export function procurementStateProblem(raw: unknown): string | null {
  if (raw === undefined) return null;
  if (!isPlainObj(raw)) return 'Procurement state must be an object.';
  for (const k of Object.getOwnPropertyNames(raw)) {
    if (FORBIDDEN_KEYS.has(k)) return `Procurement state contains forbidden property "${k}".`;
  }
  if (raw.version !== 1) return 'Procurement state version must be 1.';
  if (raw.defaultCurrency !== undefined) {
    if (typeof raw.defaultCurrency !== 'string' || !CURRENCY_RE.test(raw.defaultCurrency.trim())) {
      return 'Procurement defaultCurrency must be a 3-letter currency code.';
    }
  }
  if (raw.lastSyncedManifestDigest !== undefined) {
    if (typeof raw.lastSyncedManifestDigest !== 'string' || !/^[a-f0-9]{64}$/.test(raw.lastSyncedManifestDigest)) {
      return 'Procurement lastSyncedManifestDigest must be a 64-character lowercase SHA-256 hex string.';
    }
  }
  if (!Array.isArray(raw.items)) return 'Procurement state items must be an array.';
  const seen = new Set<string>();
  for (let i = 0; i < raw.items.length; i++) {
    const entry = raw.items[i];
    if (!isPlainObj(entry)) return `Procurement item[${i}] must be an object.`;
    for (const k of Object.getOwnPropertyNames(entry)) {
      if (FORBIDDEN_KEYS.has(k)) return `Procurement item[${i}] contains forbidden property "${k}".`;
    }
    if (typeof entry.partId !== 'string' || entry.partId.trim().length === 0 || entry.partId.length > 256 || /[\0\r\n]/.test(entry.partId)) {
      return `Procurement item[${i}].partId must be a non-empty single-line string (<= 256 chars).`;
    }
    const partId = entry.partId.trim();
    if (FORBIDDEN_KEYS.has(partId)) return `Procurement item[${i}].partId "${partId}" is forbidden.`;
    if (seen.has(partId)) return `Procurement state has duplicate partId "${partId}".`;
    seen.add(partId);
    if (typeof entry.status !== 'string' || !STATUS_SET.has(entry.status)) {
      return `Procurement item "${partId}" has invalid status "${String(entry.status)}".`;
    }
    if (entry.category !== undefined && (typeof entry.category !== 'string' || !CATEGORY_SET.has(entry.category))) {
      return `Procurement item "${partId}" has invalid category "${String(entry.category)}".`;
    }
    if (entry.quantityFulfilled !== undefined && (typeof entry.quantityFulfilled !== 'number' || !Number.isInteger(entry.quantityFulfilled) || entry.quantityFulfilled < 0)) {
      return `Procurement item "${partId}" has invalid quantityFulfilled "${String(entry.quantityFulfilled)}".`;
    }
    if (entry.quantityRequiredSnapshot !== undefined && (typeof entry.quantityRequiredSnapshot !== 'number' || !Number.isInteger(entry.quantityRequiredSnapshot) || entry.quantityRequiredSnapshot < 0)) {
      return `Procurement item "${partId}" has invalid quantityRequiredSnapshot "${String(entry.quantityRequiredSnapshot)}".`;
    }
    if (entry.unitPrice !== undefined && entry.unitPrice !== null && (typeof entry.unitPrice !== 'number' || !Number.isFinite(entry.unitPrice) || entry.unitPrice < 0)) {
      return `Procurement item "${partId}" has invalid unitPrice "${String(entry.unitPrice)}".`;
    }
    if (entry.currency !== undefined && (typeof entry.currency !== 'string' || !CURRENCY_RE.test(entry.currency.trim()))) {
      return `Procurement item "${partId}" has invalid currency "${String(entry.currency)}".`;
    }
    if (entry.sourcingApproval !== undefined && (typeof entry.sourcingApproval !== 'string' || !APPROVAL_SET.has(entry.sourcingApproval))) {
      return `Procurement item "${partId}" has invalid sourcingApproval "${String(entry.sourcingApproval)}".`;
    }
    if (entry.updatedAt !== undefined && (typeof entry.updatedAt !== 'string' || !isValidProcurementTimestamp(entry.updatedAt.trim()))) {
      return `Procurement item "${partId}" has invalid updatedAt "${String(entry.updatedAt)}".`;
    }
    for (const field of ['item', 'sku', 'mpn', 'vendor', 'orderRef', 'sourcingRef', 'notes'] as const) {
      if (entry[field] !== undefined && typeof entry[field] !== 'string') {
        return `Procurement item "${partId}".${field} must be a string.`;
      }
    }
  }
  return null;
}
