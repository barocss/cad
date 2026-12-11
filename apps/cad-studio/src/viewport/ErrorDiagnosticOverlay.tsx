// 3D offending-entity pulsing highlight overlay and anchored canvas diagnostic callout (#930).
// Projects #907 `KernelDiagnostic` entities/locations onto the live WebGPU viewport with
// 1-click deterministic safe-limit repair and 1-click AI Chat handoff.
import type { CSSProperties } from 'react';
import type { Vec3 } from '@barocss/cad-model/engine/mesh';
import {
  formatDiagnosticValue,
  diagnosticMetricLabels,
  type ResolvedDiagnosticEntity,
  type ResolvedFeatureDiagnostic,
  type SafeLimitRepair,
} from '../app/featureDiagnostic';
import { Icon } from '../ui/atoms';

import { ToolIconButton } from '@/components/ui/tool-button';
export interface ErrorDiagnosticActions {
  onApplySafeRepair?(repair: SafeLimitRepair, resolved: ResolvedFeatureDiagnostic): void;
  onAskAi?(resolved: ResolvedFeatureDiagnostic): void;
  onFocusEntity?(entity: ResolvedDiagnosticEntity, resolved: ResolvedFeatureDiagnostic): void;
  onDismiss?(): void;
}

export interface ErrorDiagnosticSvgProps {
  resolved: ResolvedFeatureDiagnostic;
  projectSegment(a: Vec3, b: Vec3): readonly [readonly [number, number], readonly [number, number]] | null;
  projectPoint(point: Vec3): readonly [number, number] | null;
  calloutAnchor?: readonly [number, number] | null;
}

/**
 * SVG overlay rendered inside `Viewport`'s `<svg className="vp-overlay">`:
 * highlights offending 3D faces/edges with a pulsing amber/red halo and marks the 3D anchor location.
 */
export function ErrorDiagnosticSvgOverlay({
  resolved,
  projectSegment,
  projectPoint,
  calloutAnchor,
}: ErrorDiagnosticSvgProps) {
  const anchor = resolved.anchorPoint
    ? projectPoint([resolved.anchorPoint[0], resolved.anchorPoint[1], resolved.anchorPoint[2]])
    : null;

  return (
    <g
      className="error-diag-svg"
      data-error-diagnostic-code={resolved.diagnostic.diagnosticCode}
      data-error-diagnostic-family={resolved.family}
      aria-label={`Diagnostic highlight ${resolved.diagnostic.diagnosticCode}`}
      pointerEvents="none"
    >
      {resolved.entities.map(entity => (
        <g key={entity.id} data-error-entity={entity.id} data-error-entity-kind={entity.kind}>
          {(entity.segments ?? []).map(([a, b], idx) => {
            const seg = projectSegment(a, b);
            if (!seg) return null;
            return (
              <g key={idx}>
                <line
                  x1={seg[0][0]}
                  y1={seg[0][1]}
                  x2={seg[1][0]}
                  y2={seg[1][1]}
                  className="error-diag-edge-halo"
                />
                <line
                  x1={seg[0][0]}
                  y1={seg[0][1]}
                  x2={seg[1][0]}
                  y2={seg[1][1]}
                  className="error-diag-edge-stroke"
                />
              </g>
            );
          })}
          {entity.centroid && (() => {
            const pt = projectPoint([entity.centroid[0], entity.centroid[1], entity.centroid[2]]);
            if (!pt) return null;
            return (
              <circle
                cx={pt[0]}
                cy={pt[1]}
                r={5}
                className="error-diag-entity-dot"
              />
            );
          })()}
        </g>
      ))}

      {anchor && calloutAnchor && (
        <line
          x1={anchor[0]}
          y1={anchor[1]}
          x2={calloutAnchor[0]}
          y2={calloutAnchor[1]}
          className="error-diag-leader"
        />
      )}

      {anchor && (
        <g
          data-error-diagnostic-anchor={resolved.anchorPoint?.join(',')}
          transform={`translate(${anchor[0].toFixed(1)}, ${anchor[1].toFixed(1)})`}
        >
          <circle r={13} className="error-diag-beacon-pulse" />
          <circle r={7} className="error-diag-beacon-ring" />
          <circle r={3} className="error-diag-beacon-core" />
        </g>
      )}
    </g>
  );
}

export interface CalloutSafeInsets {
  readonly top?: number;
  readonly left?: number;
  readonly right?: number;
  readonly bottom?: number;
}

/** Computes a viewport-clamped anchor position for the floating diagnostic callout card. */
export function computeCalloutPosition(
  projectedAnchor: readonly [number, number] | null,
  viewportWidth: number,
  viewportHeight: number,
  insets?: CalloutSafeInsets,
): { left: number; top: number; leaderTarget: readonly [number, number] } {
  const cardW = 310;
  const cardH = 148;
  const pad = 16;
  const minLeft = Math.max(pad, Math.ceil(insets?.left ?? pad));
  const maxRight = Math.min(viewportWidth - pad, Math.floor(insets?.right ?? viewportWidth - pad));
  const maxLeft = Math.max(minLeft, maxRight - cardW);
  const minTop = Math.max(56, Math.ceil(insets?.top ?? 56));
  const maxBottom = Math.min(viewportHeight - pad, Math.floor(insets?.bottom ?? viewportHeight - pad));
  const maxTop = Math.max(minTop, maxBottom - cardH);

  if (!projectedAnchor || !projectedAnchor.every(Number.isFinite)) {
    const centerLeft = (minLeft + maxRight) / 2 - cardW / 2;
    const left = Math.max(minLeft, Math.min(maxLeft, centerLeft));
    const defaultTop = insets?.top !== undefined ? minTop : 84;
    const top = Math.max(minTop, Math.min(maxTop, defaultTop));
    return { left, top, leaderTarget: [left + cardW / 2, top + cardH / 2] };
  }

  const preferRight = projectedAnchor[0] + 28 + cardW <= maxRight;
  const rawLeft = preferRight ? projectedAnchor[0] + 28 : projectedAnchor[0] - 28 - cardW;
  const left = Math.max(minLeft, Math.min(maxLeft, rawLeft));
  const top = Math.max(minTop, Math.min(maxTop, projectedAnchor[1] - 24));
  const leaderTarget: readonly [number, number] = [
    preferRight ? left : left + cardW,
    Math.max(top + 18, Math.min(top + cardH - 18, projectedAnchor[1])),
  ];
  return { left, top, leaderTarget };
}

export interface ErrorDiagnosticCalloutProps extends ErrorDiagnosticActions {
  resolved: ResolvedFeatureDiagnostic;
  position?: { left: number; top: number };
}

/**
 * Anchored on-canvas diagnostic callout card showing measured vs. limit values, offending entities,
 * 1-click deterministic safe-limit repair, and 1-click AI redesign handoff.
 */
export function ErrorDiagnosticCallout({
  resolved,
  position,
  onApplySafeRepair,
  onAskAi,
  onFocusEntity,
  onDismiss,
}: ErrorDiagnosticCalloutProps) {
  const { diagnostic, failure, safeRepair, entities, summary } = resolved;
  const metricLabels = diagnosticMetricLabels(diagnostic, 'Requested');
  const unit = diagnostic.unit ?? (resolved.family === 'draft' ? 'deg' : 'mm');

  const style: CSSProperties | undefined = position
    ? { left: Math.round(position.left), top: Math.round(position.top) }
    : undefined;

  return (
    <section
      className="card error-diag-callout"
      style={style}
      role="status"
      aria-label={`3D feature diagnostic: ${failure.title}`}
      data-error-diagnostic-callout={diagnostic.diagnosticCode}
      onPointerDown={e => e.stopPropagation()}
      onKeyDown={e => {
        if (e.key === 'Escape' && onDismiss) {
          e.preventDefault();
          e.stopPropagation();
          onDismiss();
        }
      }}
    >
      <div className="error-diag-head">
        <span className="error-diag-badge">
          <Icon name="warning" small />
          <span className="mono">{diagnostic.diagnosticCode}</span>
        </span>
        {failure.failedFeature && (
          <span className="error-diag-feature mono" title={failure.failedFeature}>
            {failure.failedFeature}
          </span>
        )}
        <span className="grow" />
        {onDismiss && (
          <ToolIconButton
            type="button"
            size="tiny"
            aria-label="Dismiss 3D diagnostic callout"
            title="Dismiss (Esc)"
            onClick={onDismiss}
          >
            <Icon name="close" small />
          </ToolIconButton>
        )}
      </div>

      <div className="error-diag-summary">{summary}</div>

      {(diagnostic.measured !== undefined || diagnostic.limit !== undefined || diagnostic.location) && (
        <div className="error-diag-metrics mono">
          {diagnostic.measured !== undefined && (
            <span className="error-diag-metric measured">
              {metricLabels.measured}: {formatDiagnosticValue(diagnostic.measured, unit)}
            </span>
          )}
          {diagnostic.limit !== undefined && (
            <span className="error-diag-metric limit">
              {metricLabels.limit}: {formatDiagnosticValue(diagnostic.limit, unit)}
            </span>
          )}
          {diagnostic.location && (
            <span className="error-diag-metric location">
              @ ({diagnostic.location.map(n => Number(n.toFixed(1))).join(', ')}) mm
            </span>
          )}
        </div>
      )}

      {entities.length > 0 && (
        <div className="error-diag-entities" role="group" aria-label="Offending entities">
          {entities.slice(0, 4).map(entity => (
            <button
              key={entity.id}
              type="button"
              className="error-diag-entity-chip mono"
              title={`Focus offending ${entity.kind} ${entity.id}`}
              onClick={() => onFocusEntity?.(entity, resolved)}
            >
              {entity.id}
            </button>
          ))}
        </div>
      )}

      <div className="error-diag-actions">
        {safeRepair && onApplySafeRepair && (
          <button
            type="button"
            className="primary small error-diag-apply"
            data-action="apply-safe-limit"
            onClick={() => onApplySafeRepair(safeRepair, resolved)}
          >
            {safeRepair.label}
          </button>
        )}
        {onAskAi && (
          <button
            type="button"
            className={(safeRepair && onApplySafeRepair ? 'ghost' : 'primary') + ' small error-diag-ai'}
            data-action="ask-ai-fix"
            onClick={() => onAskAi(resolved)}
          >
            <Icon name="chat" small />
            Ask AI to fix
          </button>
        )}
      </div>

      {failure.detail && (
        <details className="error-diag-detail">
          <summary onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}>
            Kernel detail
          </summary>
          <code>{failure.detail}</code>
        </details>
      )}
    </section>
  );
}
