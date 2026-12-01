// Compact `ⓘ` trigger that surfaces brief guidance on hover or keyboard focus via the app's TooltipLayer,
// replacing always-visible muted explanation paragraphs.
import { Icon } from './atoms';
import { cadContractAttrs, type CadAuditKind } from './cadContract';

export interface InfoTipProps {
  /** Short title shown in the tooltip header. */
  title: string;
  /** Concise 1-line description (target <= 60 chars). */
  desc: string;
  /** Optional shortcut badge shown next to the title. */
  shortcut?: string;
  /** Accessible button label; defaults to `title`. */
  ariaLabel?: string;
  /** Optional semantic audit identifier for tests. */
  auditId?: string;
  /** Optional semantic audit category. */
  auditKind?: CadAuditKind;
  className?: string;
}

export function InfoTip({
  title,
  desc,
  shortcut,
  ariaLabel,
  auditId,
  auditKind = 'scope',
  className,
}: InfoTipProps) {
  return (
    <button
      type="button"
      className={className ? `cad-info-tip ${className}` : 'cad-info-tip'}
      aria-label={ariaLabel ?? title}
      data-tip={title}
      data-tip-desc={desc}
      data-tip-key={shortcut || undefined}
      data-tip-focus=""
      {...cadContractAttrs({ auditId, auditKind })}
    >
      <Icon name="info" small />
    </button>
  );
}
