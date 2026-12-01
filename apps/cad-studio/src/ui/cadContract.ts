// Semantic DOM contract (`data-cad-*`) & UI copy density limits.
// Separates machine-readable verification/test state from user-facing visual copy so UI copy can stay
// concise without breaking browser tests or losing engineering traceability.

export type CadStatus = 'ready' | 'busy' | 'invalid' | 'stale' | 'empty';

export type CadAuditKind =
  | 'compat'
  | 'disclaimer'
  | 'provenance'
  | 'approximation'
  | 'scope'
  | 'evidence';

export interface CadContractInput {
  status?: CadStatus;
  errorCode?: string;
  severity?: 'error' | 'warning' | 'info';
  scope?: string;
  auditId?: string;
  auditKind?: CadAuditKind;
  compatIds?: readonly string[];
  count?: number;
}

export type CadContractAttributes = {
  'data-cad-status'?: CadStatus;
  'data-cad-error-code'?: string;
  'data-cad-severity'?: 'error' | 'warning' | 'info';
  'data-cad-scope'?: string;
  'data-cad-audit-id'?: string;
  'data-cad-audit-kind'?: CadAuditKind;
  'data-cad-compat'?: string;
  'data-cad-count'?: string;
};

/** Build standardized `data-cad-*` attributes for semantic UI state and test assertions. */
export function cadContractAttrs(input: CadContractInput): CadContractAttributes {
  const attrs: CadContractAttributes = {};
  if (input.status !== undefined) attrs['data-cad-status'] = input.status;
  if (input.errorCode) attrs['data-cad-error-code'] = input.errorCode;
  if (input.severity) attrs['data-cad-severity'] = input.severity;
  if (input.scope) attrs['data-cad-scope'] = input.scope;
  if (input.auditId) attrs['data-cad-audit-id'] = input.auditId;
  if (input.auditKind) attrs['data-cad-audit-kind'] = input.auditKind;
  if (input.compatIds !== undefined) {
    attrs['data-cad-compat'] = [...new Set(input.compatIds.filter(Boolean))].sort().join(',');
  }
  if (input.count !== undefined) attrs['data-cad-count'] = String(input.count);
  return attrs;
}

/** True when `?audit=1` is present in the page URL, expanding AuditDisclosure panels by default. */
export function isAuditMode(search?: string): boolean {
  const query = search ?? (typeof window !== 'undefined' ? window.location?.search ?? '' : '');
  if (!query) return false;
  try {
    return new URLSearchParams(query).get('audit') === '1';
  } catch {
    return false;
  }
}

/** Parse a `data-cad-compat` attribute string into sorted, unique IDs. */
export function parseCadCompat(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(',').map(s => s.trim()).filter(Boolean))].sort();
}

/** Copy-length budgets from the CAD Studio "Show, Don't Tell" UI Density Constitution. */
export const UI_COPY_LIMITS = {
  tooltipDescMaxChars: 60,
  errorHintMaxChars: 75,
  inlineNoteMaxChars: 80,
  emptyStateMaxChars: 40,
} as const;

/** Internal verification/kernel terms that should be translated or quarantined into AuditDisclosure. */
export const BANNED_PRIMARY_UI_JARGON = [
  'refused',
  'refusal',
  'admitted',
  'admission',
  'provenance',
  'receipt',
  'authoritative',
  'declaration',
] as const;
