// Unified collapsible disclosure for compatibility caveats, scope rules, disclaimers, and verification evidence.
// Collapsed by default in normal modeling sessions (or open automatically when `?audit=1` is set) while
// exposing structured `data-cad-*` attributes on the wrapper for deterministic test assertions.
import type { ReactNode } from 'react';
import { cadContractAttrs, isAuditMode, type CadAuditKind } from './cadContract';

export interface AuditDisclosureProps {
  /** Stable identifier for `data-cad-audit-id` and `flow-helper.openAudit(id)`. */
  auditId: string;
  /** Classification of the quarantined metadata. */
  kind: CadAuditKind;
  /** Concise 1-line summary shown while collapsed. */
  summary: ReactNode;
  /** Optional compact numeric badge (e.g. number of active compatibility caveats). */
  count?: number;
  /** Machine-readable compatibility or caveat identifiers emitted on `data-cad-compat`. */
  compatIds?: readonly string[];
  /** Optional accessible label on the `<details>` element. */
  ariaLabel?: string;
  /** Override default open state; defaults to `isAuditMode()` (`?audit=1`). */
  defaultOpen?: boolean;
  className?: string;
  children?: ReactNode;
}

export function AuditDisclosure({
  auditId,
  kind,
  summary,
  count,
  compatIds,
  ariaLabel,
  defaultOpen,
  className,
  children,
}: AuditDisclosureProps) {
  const openByDefault = defaultOpen ?? isAuditMode();
  return (
    <details
      className={className ? `cad-audit-disclosure ${className}` : 'cad-audit-disclosure'}
      aria-label={ariaLabel}
      open={openByDefault || undefined}
      {...cadContractAttrs({ auditId, auditKind: kind, compatIds, count })}
    >
      <summary className="cad-audit-summary">
        <span className="cad-audit-summary-label">{summary}</span>
        {typeof count === 'number' && count > 0 && (
          <span className="cad-audit-count" aria-label={`${count} active`}>
            {count}
          </span>
        )}
      </summary>
      <div className="cad-audit-body">{children}</div>
    </details>
  );
}
