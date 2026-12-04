import type { FeatureFailure } from '../app/failedFeature';
import {
  formatDiagnosticValue,
  isIndeterminateSewCorner,
  resolveFeatureDiagnostic,
  type ResolvedDiagnosticEntity,
  type ResolvedFeatureDiagnostic,
  type SafeLimitRepair,
} from '../app/featureDiagnostic';
import { Icon } from './atoms';

export interface FeatureFailureNoticeProps {
  error: FeatureFailure;
  id?: string;
  /** Optional pre-resolved 3D diagnostic (computed automatically from `error` if omitted). */
  diagnostic?: ResolvedFeatureDiagnostic | null;
  /** 1-click deterministic safe-limit repair handler (zero LLM tokens). */
  onApplySafeRepair?(repair: SafeLimitRepair, resolved: ResolvedFeatureDiagnostic): void;
  /** 1-click AI Chat repair handoff with structured `KernelDiagnostic` context (#908). */
  onAskAi?(resolved: ResolvedFeatureDiagnostic): void;
  /** Focus/select an offending entity chip in the 3D viewport. */
  onFocusEntity?(entity: ResolvedDiagnosticEntity, resolved: ResolvedFeatureDiagnostic): void;
}

export function FeatureFailureNotice({
  error,
  id,
  diagnostic,
  onApplySafeRepair,
  onAskAi,
  onFocusEntity,
}: FeatureFailureNoticeProps) {
  const resolved = diagnostic ?? resolveFeatureDiagnostic({ error, bodies: [] });
  const { diagnostic: kd, safeRepair, entities } = resolved;
  const unit = kd.unit ?? (resolved.family === 'draft' ? 'deg' : 'mm');
  const indeterminate = isIndeterminateSewCorner(kd);
  const hasActions = Boolean((safeRepair && onApplySafeRepair) || onAskAi);

  return (
    <div id={id} className="hud-error" role="status" data-diagnostic-code={kd.diagnosticCode}>
      <div className="hud-error-head">
        <div className="hud-error-title">{error.title}</div>
        {kd.diagnosticCode && (
          <span className="hud-error-code mono">{kd.diagnosticCode}</span>
        )}
      </div>
      <div>{error.hint}</div>
      {error.failedFeature && <div className="hud-error-feature">Failed feature · {error.failedFeature}</div>}

      {(kd.measured !== undefined || kd.limit !== undefined || entities.length > 0) && (
        <div className="hud-error-meta mono">
          {kd.measured !== undefined && (
            <span>{indeterminate ? 'Estimated gap' : 'Measured'}: {formatDiagnosticValue(kd.measured, unit)}</span>
          )}
          {kd.limit !== undefined && (
            <span>{indeterminate ? 'Weld tolerance' : 'Safe max'}: {formatDiagnosticValue(kd.limit, unit)}</span>
          )}
          {entities.slice(0, 3).map(entity => (
            <button
              key={entity.id}
              type="button"
              className="error-diag-entity-chip mono"
              onClick={() => onFocusEntity?.(entity, resolved)}
              disabled={!onFocusEntity}
            >
              {entity.id}
            </button>
          ))}
        </div>
      )}

      {hasActions && (
        <div className="hud-error-actions">
          {safeRepair && onApplySafeRepair && (
            <button
              type="button"
              className="primary small error-diag-apply"
              data-action="apply-safe-limit"
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}
              onClick={() => onApplySafeRepair(safeRepair, resolved)}
            >
              {safeRepair.label}
            </button>
          )}
          {onAskAi && (
            <button
              type="button"
              className="ghost small error-diag-ai"
              data-action="ask-ai-fix"
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}
              onClick={() => onAskAi(resolved)}
            >
              <Icon name="chat" small />
              Ask AI to fix
            </button>
          )}
        </div>
      )}

      {error.detail && (
        <details>
          <summary onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}>
            Kernel detail
          </summary>
          <code>{error.detail}</code>
        </details>
      )}
    </div>
  );
}
