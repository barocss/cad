// Canvas-native live parameter scrubber (#937):
// Surfaces the active variant's key parametric variables with safe-bound track indicators
// and debounced worker preview, committing cleanly through Proposal / Undo history.
import { isWithinSafeBounds, type VariantParameterBounds } from '@barocss/cad-worker/variantPool';
import type { VariantExplorerController } from '../state/useVariantExplorer';
import { formatDeltaPct, formatMassGrams, dfmBadgeInfo, specBadgeInfo } from './VariantExplorerOverlay';
import { Icon } from './atoms';
import './variantExplorer.css';

import { ToolIconButton } from '@/components/ui/tool-button';
export interface VariantParameterScrubberProps {
  controller: Pick<
    VariantExplorerController,
    | 'open'
    | 'scrubberOpen'
    | 'effectiveCandidate'
    | 'scrubEntries'
    | 'scrubbing'
    | 'scrubDirty'
    | 'committing'
    | 'scrubParameter'
    | 'resetScrub'
    | 'closeCustomize'
    | 'acceptActive'
  >;
}

/** Computes normalized percentage offsets for rendering the safe-bound highlight band on a slider track. */
export function safeBandPercent(bounds: VariantParameterBounds): { leftPct: number; widthPct: number } {
  const span = Math.max(1e-6, bounds.max - bounds.min);
  const left = Math.max(0, Math.min(100, ((bounds.safeMin - bounds.min) / span) * 100));
  const right = Math.max(left, Math.min(100, ((bounds.safeMax - bounds.min) / span) * 100));
  return {
    leftPct: Number(left.toFixed(2)),
    widthPct: Number(Math.max(2, right - left).toFixed(2)),
  };
}

export function VariantParameterScrubber({ controller }: VariantParameterScrubberProps) {
  const {
    open,
    scrubberOpen,
    effectiveCandidate,
    scrubEntries,
    scrubbing,
    scrubDirty,
    committing,
    scrubParameter,
    resetScrub,
    closeCustomize,
    acceptActive,
  } = controller;

  if (!open || !scrubberOpen || !effectiveCandidate || !scrubEntries.length) return null;

  const specBadge = specBadgeInfo(effectiveCandidate.spec);
  const dfmBadge = dfmBadgeInfo(effectiveCandidate.dfm);

  return (
    <aside className="variant-scrubber" role="region" aria-label="Variant parameter scrubber">
      <div className="variant-scrubber-head">
        <span className="variant-scrubber-title">
          <Icon name="tune" small />
          <span className="truncate">{effectiveCandidate.label}</span>
        </span>
        <div className="variant-explorer-head-actions">
          {scrubDirty && (
            <ToolIconButton
              type="button"
              size="tiny"
              aria-label="Reset variant parameters"
              title="Reset to variant preset"
              onClick={resetScrub}
            >
              <Icon name="restart_alt" small />
            </ToolIconButton>
          )}
          <ToolIconButton
            type="button"
            size="tiny"
            aria-label="Close parameter scrubber"
            title="Hide sliders"
            onClick={closeCustomize}
          >
            <Icon name="close" small />
          </ToolIconButton>
        </div>
      </div>

      <div className="variant-scrubber-metrics">
        <span className="variant-explorer-chip tone-accent">{formatMassGrams(effectiveCandidate.massG)}</span>
        <span className="variant-explorer-chip tone-muted">{formatDeltaPct(effectiveCandidate.massDeltaPct)}</span>
        <span className={`variant-explorer-chip tone-${specBadge.tone}`}>{specBadge.label}</span>
        <span className={`variant-explorer-chip tone-${dfmBadge.tone}`}>{dfmBadge.label}</span>
        {scrubbing && <span className="variant-explorer-chip tone-accent">Live…</span>}
      </div>

      <div className="variant-scrubber-list">
        {scrubEntries.map(entry => {
          const safe = isWithinSafeBounds(entry.value, entry.bounds);
          const band = safeBandPercent(entry.bounds);
          return (
            <label key={entry.name} className="variant-slider-row">
              <span className="variant-slider-meta">
                <span className="mono variant-slider-name" title={entry.name}>{entry.name}</span>
                <span className="variant-slider-val-group">
                  <span className={`mono variant-slider-val${safe ? '' : ' out-of-bounds'}`}>
                    {Number(entry.value.toFixed(2))} {entry.bounds.unit}
                  </span>
                  <span
                    className={`variant-explorer-chip ${safe ? 'tone-ok' : 'tone-warn'}`}
                    title={`${entry.bounds.source}: ${entry.bounds.safeMin}–${entry.bounds.safeMax} ${entry.bounds.unit}`}
                  >
                    {safe ? 'Safe' : 'Limit'}
                  </span>
                </span>
              </span>
              <span className="variant-slider-track-wrap">
                <span
                  className="variant-safe-band"
                  aria-hidden="true"
                  style={{ left: `${band.leftPct}%`, width: `${band.widthPct}%` }}
                />
                <input
                  type="range"
                  aria-label={`Scrub ${entry.name}`}
                  min={entry.bounds.min}
                  max={entry.bounds.max}
                  step={entry.bounds.step}
                  value={entry.value}
                  onChange={e => {
                    const next = Number(e.currentTarget.value);
                    if (Number.isFinite(next)) scrubParameter(entry.name, next);
                  }}
                  onKeyDown={e => e.stopPropagation()}
                />
              </span>
              <span className="variant-slider-bounds">
                <span>{entry.bounds.min}</span>
                <span className="variant-slider-safe-label" title={entry.bounds.source}>
                  [{entry.bounds.safeMin}–{entry.bounds.safeMax}]
                </span>
                <span>{entry.bounds.max}</span>
              </span>
            </label>
          );
        })}
      </div>

      <div className="variant-scrubber-footer">
        <button
          type="button"
          className="variant-btn-ghost"
          disabled={!scrubDirty || committing}
          onClick={resetScrub}
        >
          Reset
        </button>
        <button
          type="button"
          className="variant-btn-primary"
          disabled={committing || scrubbing}
          onClick={() => void acceptActive()}
        >
          <Icon name="check" small />
          <span>{committing ? 'Applying…' : 'Apply'}</span>
        </button>
      </div>
    </aside>
  );
}
