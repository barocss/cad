// Generative Variant Explorer overlay (#937):
// Compact 2–4 card visual comparison gallery rendered over the live WebGPU viewport.
// Clicking any card promotes it immediately to the viewport as a previewable Proposal
// with Accept / Customize / Compare controls.
import type { VariantCandidateResult, VariantDfmSummary, VariantSpecSummary, VariantThumbnail } from '@barocss/cad-worker/variantPool';
import type { VariantExplorerController } from '../state/useVariantExplorer';
import { useExclusivePopover } from '../app/popoverBus';
import { Icon } from './atoms';
import './variantExplorer.css';

import { ToolIconButton } from '@/components/ui/tool-button';
export interface VariantExplorerOverlayProps {
  controller: Pick<
    VariantExplorerController,
    | 'open'
    | 'evaluating'
    | 'expectedCount'
    | 'candidates'
    | 'activeId'
    | 'effectiveCandidate'
    | 'compareMode'
    | 'scrubberOpen'
    | 'scrubbing'
    | 'committing'
    | 'canProposeDiff'
    | 'error'
    | 'openExplorer'
    | 'closeExplorer'
    | 'regenerate'
    | 'selectCandidate'
    | 'toggleCompare'
    | 'openCustomize'
    | 'acceptActive'
    | 'stageActiveAsProposal'
  >;
  /** Hide the closed-state launcher trigger when another modal/workspace is active. */
  showLauncher?: boolean;
}

export function formatMassGrams(massG: number | null): string {
  if (massG === null || !Number.isFinite(massG)) return '— g';
  return massG >= 100 ? `${Math.round(massG)} g` : `${Number(massG.toFixed(1))} g`;
}

export function formatDeltaPct(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return '0%';
  const rounded = Math.round(pct);
  if (rounded === 0) return '0%';
  return `${rounded > 0 ? '+' : ''}${rounded}%`;
}

export function formatVolumeDelta(deltaMm3: number | null): string {
  if (deltaMm3 === null || !Number.isFinite(deltaMm3)) return '0 cm³';
  const cm3 = deltaMm3 / 1000;
  if (Math.abs(cm3) < 0.05) return '0 cm³';
  const sign = cm3 > 0 ? '+' : '';
  return `${sign}${cm3.toFixed(1)} cm³`;
}

const SPEC_NONE_BADGE = { label: 'Spec —', tone: 'muted' } as const;
const DFM_PASS_BADGE = { label: 'DFM PASS', tone: 'ok' } as const;
const DFM_NONE_BADGE = { label: 'DFM —', tone: 'muted' } as const;

export function specBadgeInfo(spec: VariantSpecSummary): { readonly label: string; readonly tone: 'ok' | 'fail' | 'warn' | 'muted' } {
  if (spec.status === 'none' || spec.total === 0) return SPEC_NONE_BADGE;
  if (spec.status === 'pass') return { label: `Spec ${spec.pass}/${spec.total}`, tone: 'ok' };
  if (spec.status === 'fail') {
    return {
      label: spec.hardFailing > 0 ? `Hard ${spec.hardFailing} fail` : `Spec ${spec.fail} fail`,
      tone: 'fail',
    };
  }
  return { label: `Spec ${spec.pass}/${spec.total}`, tone: 'warn' };
}

export function dfmBadgeInfo(dfm: VariantDfmSummary): { readonly label: string; readonly tone: 'ok' | 'fail' | 'warn' | 'muted' } {
  if (dfm.status === 'pass') return DFM_PASS_BADGE;
  if (dfm.status === 'fail') return { label: `DFM ${dfm.fail} fail`, tone: 'fail' };
  if (dfm.status === 'warn') return { label: `DFM ${dfm.warn} warn`, tone: 'warn' };
  return DFM_NONE_BADGE;
}

function VariantThumbnailSvg({ thumbnail, label }: { thumbnail: VariantThumbnail | null; label: string }) {
  if (!thumbnail || !thumbnail.segments.length) {
    return <Icon name="view_in_ar" small />;
  }
  return (
    <svg
      className="variant-thumb-svg"
      viewBox={`0 0 ${thumbnail.width} ${thumbnail.height}`}
      role="img"
      aria-label={`${label} isometric preview`}
    >
      {thumbnail.segments.map((seg, idx) => (
        <line
          key={idx}
          className="variant-thumb-line"
          x1={seg.x1}
          y1={seg.y1}
          x2={seg.x2}
          y2={seg.y2}
        />
      ))}
    </svg>
  );
}

function VariantCard({
  candidate,
  active,
  compareMode,
  onSelect,
}: {
  candidate: VariantCandidateResult;
  active: boolean;
  compareMode: 'after' | 'before';
  onSelect(id: string): void;
}) {
  const specBadge = specBadgeInfo(candidate.spec);
  const dfmBadge = dfmBadgeInfo(candidate.dfm);
  const topDiffs = (candidate.paramDiffs ?? []).slice(0, 2);
  const deltaClass = candidate.massDeltaPct === null || Math.abs(candidate.massDeltaPct) < 0.5
    ? 'neutral'
    : candidate.massDeltaPct < 0
      ? 'lighter'
      : 'heavier';

  return (
    <button
      type="button"
      className="variant-card"
      data-variant-id={candidate.id}
      data-active={active ? 'true' : undefined}
      data-failed={!candidate.ok ? 'true' : undefined}
      aria-pressed={active}
      disabled={!candidate.ok}
      onClick={() => onSelect(candidate.id)}
    >
      <div className="variant-card-top">
        <span className="variant-card-label" title={candidate.label}>{candidate.label}</span>
        {candidate.tag && <span className="variant-explorer-chip tone-muted">{candidate.tag}</span>}
      </div>

      <div className="variant-thumb-box">
        <VariantThumbnailSvg thumbnail={candidate.thumbnail} label={candidate.label} />
        {active && (
          <span className="variant-thumb-badge">
            {compareMode === 'before' ? 'Before' : 'Live'}
          </span>
        )}
      </div>

      {candidate.ok ? (
        <>
          <div className="variant-metrics-row">
            <span className={`variant-delta ${deltaClass}`}>
              {formatDeltaPct(candidate.massDeltaPct)} · <strong className="variant-mass">{formatMassGrams(candidate.massG)}</strong>
            </span>
            <span className="variant-vol-delta" title="Volume change relative to baseline">Δ {formatVolumeDelta(candidate.volumeDeltaMm3)}</span>
          </div>

          {topDiffs.length > 0 && (
            <div className="variant-param-diffs" aria-label="Key parameter changes">
              {topDiffs.map(diff => (
                <span
                  key={diff.name}
                  className="variant-param-diff"
                  title={`${diff.name}: ${diff.before}${diff.unit} → ${diff.after}${diff.unit}`}
                >
                  <span className="variant-param-diff-name">{diff.label}</span>
                  <span className="variant-param-diff-val">{diff.before}→{diff.after}{diff.unit}</span>
                </span>
              ))}
            </div>
          )}

          <div className="variant-badges-row">
            <span className={`variant-explorer-chip tone-${dfmBadge.tone}`}>{dfmBadge.label}</span>
            {candidate.spec.total > 0 && (
              <span className={`variant-explorer-chip tone-${specBadge.tone}`}>{specBadge.label}</span>
            )}
            {candidate.physics.minWallMm !== null && (
              <span className="variant-explorer-chip tone-muted">{candidate.physics.minWallMm}mm wall</span>
            )}
          </div>
        </>
      ) : (
        <div className="variant-badges-row">
          <span className="variant-explorer-chip tone-fail" title={candidate.error}>Build failed</span>
        </div>
      )}
    </button>
  );
}

export function VariantExplorerOverlay({ controller, showLauncher = true }: VariantExplorerOverlayProps) {
  const {
    open,
    evaluating,
    expectedCount,
    candidates,
    activeId,
    effectiveCandidate,
    compareMode,
    scrubberOpen,
    scrubbing,
    committing,
    canProposeDiff,
    error,
    openExplorer,
    closeExplorer,
    regenerate,
    selectCandidate,
    toggleCompare,
    openCustomize,
    acceptActive,
    stageActiveAsProposal,
  } = controller;

  useExclusivePopover('variants', open, closeExplorer);

  if (!open) {
    if (!showLauncher) return null;
    return (
      <button
        type="button"
        className="variant-launcher"
        aria-label="Open Generative Variant Explorer"
        title="Compare parametric design variants in parallel (Alt+V)"
        onClick={() => openExplorer()}
      >
        <Icon name="widgets" small />
        <span>Variants</span>
        <span className="variant-launcher-kbd">⌥V</span>
      </button>
    );
  }

  const pendingSlots = evaluating ? Math.max(0, expectedCount - candidates.length) : 0;

  return (
    <div className="variant-explorer-layer">
      <section className="variant-explorer-panel" role="region" aria-label="Generative Variant Explorer">
        <div className="variant-explorer-head">
          <div className="variant-explorer-title-wrap">
            <Icon name="widgets" small />
            <span className="variant-explorer-title">Variants</span>
            <span className={`variant-explorer-chip ${evaluating ? 'tone-accent' : 'tone-muted'}`}>
              {evaluating ? `${candidates.length}/${expectedCount} lanes` : `${candidates.length} ready`}
            </span>
            {error && <span className="variant-explorer-chip tone-fail">{error}</span>}
          </div>
          <div className="variant-explorer-head-actions">
            <ToolIconButton
              type="button"
              size="tiny"
              aria-label="Regenerate variants"
              title="Re-evaluate variants"
              disabled={evaluating || committing}
              onClick={regenerate}
            >
              <Icon name="refresh" small />
            </ToolIconButton>
            <ToolIconButton
              type="button"
              size="tiny"
              aria-label="Close Variant Explorer"
              title="Close (Alt+V)"
              onClick={closeExplorer}
            >
              <Icon name="close" small />
            </ToolIconButton>
          </div>
        </div>

        <div className="variant-grid" role="list" aria-label="Design variant cards">
          {candidates.map(candidate => (
            <VariantCard
              key={candidate.id}
              candidate={candidate}
              active={candidate.id === activeId}
              compareMode={compareMode}
              onSelect={selectCandidate}
            />
          ))}
          {Array.from({ length: pendingSlots }, (_, idx) => (
            <div key={`pending-${idx}`} className="variant-card variant-card-skeleton" aria-busy="true">
              <span>Lane {candidates.length + idx + 1}…</span>
            </div>
          ))}
        </div>

        {effectiveCandidate && effectiveCandidate.ok && (
          <div className="variant-action-bar" aria-label="Active variant actions">
            <div className="variant-action-summary">
              <span className="variant-card-label">{effectiveCandidate.label}</span>
              <span className="variant-explorer-chip tone-accent">{formatMassGrams(effectiveCandidate.massG)}</span>
              <span className="variant-explorer-chip tone-muted">{formatDeltaPct(effectiveCandidate.massDeltaPct)}</span>
              {scrubbing && <span className="variant-explorer-chip tone-accent">Updating…</span>}
            </div>
            <div className="variant-action-buttons">
              <button
                type="button"
                className={`variant-btn-ghost${scrubberOpen ? ' on' : ''}`}
                aria-pressed={scrubberOpen}
                onClick={() => openCustomize()}
              >
                <Icon name="tune" small />
                <span>Customize</span>
              </button>
              <button
                type="button"
                className={`variant-btn-ghost${compareMode === 'before' ? ' on' : ''}`}
                aria-pressed={compareMode === 'before'}
                onClick={toggleCompare}
              >
                <Icon name="swap_horiz" small />
                <span>{compareMode === 'before' ? 'Before' : 'Compare'}</span>
              </button>
              {canProposeDiff && (
                <button
                  type="button"
                  className="variant-btn-ghost"
                  disabled={committing || scrubbing}
                  title="Stage as an open Proposal with 3D boolean diff"
                  onClick={() => void stageActiveAsProposal()}
                >
                  <span>Diff</span>
                </button>
              )}
              <button
                type="button"
                className="variant-btn-primary"
                title="Apply selected variant (reverts in 1 Undo step)"
                disabled={committing || scrubbing}
                onClick={() => void acceptActive()}
              >
                <Icon name="check" small />
                <span>{committing ? 'Applying…' : 'Accept'}</span>
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
