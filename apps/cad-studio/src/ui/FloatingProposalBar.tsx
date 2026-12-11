import { useEffect, useRef, useState } from 'react';
import { fmt, type StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { useProposalPreview } from '../state/useProposalPreview';
import { Icon, Kbd } from './atoms';
import { ProposalDrawingCallouts } from './ProposalDrawingCallouts';
import { computeProposalDelta } from './proposalDelta';

import { Button } from '@/components/ui/button';
export type FloatingProposalController = Pick<
  ReturnType<typeof useProposalPreview>,
  | 'ghost'
  | 'proposalOverlay'
  | 'drawingCallouts'
  | 'screwChangesAvailable'
  | 'toggleScrewChanges'
  | 'proposalBusy'
  | 'reviewBlocked'
  | 'isStale'
  | 'showProposal'
  | 'rebaseIt'
  | 'tickPart'
  | 'flipGhost'
  | 'acceptIt'
  | 'rejectIt'
>;

export interface FloatingProposalBarProps {
  controller: FloatingProposalController;
  doc: StudioDoc;
  bodies: readonly BodyResult[];
  fresh: boolean;
  massReady: boolean;
  placedPreviewEnabled: boolean;
  reviewRecovery?: string;
  shortcutsDisabled?: boolean;
  defaultPartsOpen?: boolean;
  defaultCalloutsOpen?: boolean;
}

export interface FloatingProposalKeyOptions {
  disabled?: boolean;
  stale: boolean;
  proposalBusy: boolean;
  reviewBlocked: boolean;
  partsOpen: boolean;
  calloutsOpen: boolean;
  onClosePopovers(): void;
  onFlip(): void;
  onAccept(): void;
}

export function isInteractiveKeyTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const tag = 'tagName' in target && typeof target.tagName === 'string'
    ? target.tagName.toUpperCase()
    : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return true;
  if ('isContentEditable' in target && Boolean((target as { isContentEditable?: unknown }).isContentEditable)) {
    return true;
  }
  if ('closest' in target && typeof (target as { closest?: unknown }).closest === 'function') {
    const match = (target as { closest(selector: string): unknown }).closest(
      'input, textarea, select, button, summary, [role="button"], [role="menuitem"]',
    );
    if (match) return true;
  }
  return false;
}

export function handleFloatingProposalKeyDown(
  event: Pick<
    KeyboardEvent,
    | 'key'
    | 'metaKey'
    | 'ctrlKey'
    | 'altKey'
    | 'shiftKey'
    | 'defaultPrevented'
    | 'isComposing'
    | 'target'
    | 'preventDefault'
    | 'stopPropagation'
  >,
  options: FloatingProposalKeyOptions,
): boolean {
  if (options.disabled || event.defaultPrevented || event.isComposing) return false;
  if (event.key === 'Escape' && (options.partsOpen || options.calloutsOpen)) {
    event.preventDefault();
    event.stopPropagation();
    options.onClosePopovers();
    return true;
  }
  const interactive = isInteractiveKeyTarget(event.target);
  if (event.key === ' ' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && !interactive) {
    event.preventDefault();
    event.stopPropagation();
    options.onFlip();
    return true;
  }
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && !interactive) {
    if (options.stale || options.proposalBusy || options.reviewBlocked) return false;
    event.preventDefault();
    event.stopPropagation();
    options.onAccept();
    return true;
  }
  return false;
}

export function FloatingProposalBar({
  controller,
  doc,
  bodies,
  fresh,
  massReady,
  placedPreviewEnabled,
  reviewRecovery,
  shortcutsDisabled = false,
  defaultPartsOpen = false,
  defaultCalloutsOpen = false,
}: FloatingProposalBarProps) {
  const {
    ghost,
    proposalOverlay,
    drawingCallouts,
    screwChangesAvailable,
    toggleScrewChanges,
    proposalBusy,
    reviewBlocked,
    isStale,
    showProposal,
    rebaseIt,
    tickPart,
    flipGhost,
    acceptIt,
    rejectIt,
  } = controller;

  const [partsOpen, setPartsOpen] = useState(defaultPartsOpen);
  const [calloutsOpen, setCalloutsOpen] = useState(defaultCalloutsOpen);
  const barRef = useRef<HTMLElement>(null);

  const proposal = ghost
    ? (doc.proposals?.find(item => item.id === ghost.id && item.status === 'open')
      ?? (ghost.proposal.status === 'open' ? ghost.proposal : undefined))
    : undefined;

  const stale = proposal ? isStale(proposal) : false;

  useEffect(() => {
    setPartsOpen(false);
    setCalloutsOpen(false);
  }, [ghost?.id]);

  useEffect(() => {
    if (!partsOpen && !calloutsOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !barRef.current?.contains(target)) {
        setPartsOpen(false);
        setCalloutsOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [partsOpen, calloutsOpen]);

  const keyState = useRef({
    proposal,
    stale,
    proposalBusy,
    reviewBlocked,
    shortcutsDisabled,
    partsOpen,
    calloutsOpen,
    flipGhost,
    acceptIt,
  });
  keyState.current = {
    proposal,
    stale,
    proposalBusy,
    reviewBlocked,
    shortcutsDisabled,
    partsOpen,
    calloutsOpen,
    flipGhost,
    acceptIt,
  };

  useEffect(() => {
    if (!ghost || !proposal) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const current = keyState.current;
      if (!current.proposal) return;
      handleFloatingProposalKeyDown(event, {
        disabled: current.shortcutsDisabled,
        stale: current.stale,
        proposalBusy: current.proposalBusy,
        reviewBlocked: current.reviewBlocked,
        partsOpen: current.partsOpen,
        calloutsOpen: current.calloutsOpen,
        onClosePopovers: () => {
          setPartsOpen(false);
          setCalloutsOpen(false);
        },
        onFlip: () => current.flipGhost(),
        onAccept: () => {
          if (current.proposal) void current.acceptIt(current.proposal);
        },
      });
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [Boolean(ghost && proposal)]);

  if (!ghost || !proposal) return null;

  const delta = computeProposalDelta({
    ghost,
    doc,
    bodies,
    massReady,
    placedPreviewEnabled,
    stale,
    reviewBlocked,
    proposalOverlay,
  });

  const canSelectParts = !ghost.atomic && ghost.parts.length > 1;
  const keptCount = ghost.parts.length - ghost.leaveOut.length;
  const calloutError = drawingCallouts && 'error' in drawingCallouts ? drawingCallouts.error : null;
  const calloutChanges = drawingCallouts && !('error' in drawingCallouts) ? drawingCallouts.changes : [];
  const hasCalloutBadge = Boolean(calloutError || calloutChanges.length > 0);
  const anyFitChanged = calloutChanges.some(change => change.fitChanged);
  const blockedId = reviewBlocked && reviewRecovery ? `floating-proposal-blocked-${proposal.id}` : undefined;

  return (
    <section
      ref={barRef}
      className={`card floating-proposal-bar risk-${proposal.risk.level}`}
      role="region"
      aria-label={`Floating proposal review ${proposal.id}`}
    >
      <div className="floating-proposal-meta">
        <span className="floating-proposal-id mono">{proposal.id}</span>
        <span className="floating-proposal-title" title={proposal.title}>{proposal.title}</span>
        <span
          className={`risk-badge ${proposal.risk.level}`}
          title={`${proposal.risk.features_touched} features touched · ${proposal.risk.references_broken} references broken`}
        >
          {proposal.risk.level} risk
        </span>
        {stale && <span className="floating-proposal-stale">stale</span>}

        {fresh && !delta.sheetOnly && (
          <span className="floating-proposal-metrics mono">
            {delta.problem ? (
              <span className="muted">{delta.problem}</span>
            ) : delta.distanceMate ? (
              <span aria-label="Mate distance preview">
                Mate {fmt(ghost.after ? delta.distanceMate.after : delta.distanceMate.before)} mm
              </span>
            ) : (
              <>
                {delta.stockRemoved !== undefined && (
                  <span className="floating-proposal-metric" aria-label="Stock removed">
                    Stock −{fmt(delta.stockRemoved)} mm³
                  </span>
                )}
                <span className="floating-proposal-metric" aria-label={delta.volumeLabel}>
                  {delta.volumeValue}
                </span>
              </>
            )}
          </span>
        )}

        {hasCalloutBadge && (
          <span className="floating-proposal-popover-anchor">
            <button
              type="button"
              className={'floating-proposal-callout-badge' + (anyFitChanged ? ' warn' : '') + (calloutsOpen ? ' open' : '')}
              aria-label={calloutError ? 'Drawing callouts unavailable' : `${calloutChanges.length} drawing callout${calloutChanges.length > 1 ? 's' : ''}`}
              aria-expanded={calloutsOpen}
              aria-haspopup="dialog"
              onClick={() => {
                setPartsOpen(false);
                setCalloutsOpen(value => !value);
              }}
            >
              <Icon name="draw" small />
              {calloutError
                ? 'Callouts'
                : `${calloutChanges.length} callout${calloutChanges.length > 1 ? 's' : ''}${anyFitChanged ? ' · fit' : ''}`}
            </button>
            {calloutsOpen && drawingCallouts && (
              <div className="card floating-proposal-popover" role="dialog" aria-label={`${proposal.id} drawing callouts`}>
                <ProposalDrawingCallouts result={drawingCallouts} />
              </div>
            )}
          </span>
        )}
      </div>

      <div className="floating-proposal-controls">
        <button
          type="button"
          className={'ghost small floating-proposal-toggle' + (ghost.after ? ' is-after' : ' is-before')}
          aria-label={ghost.after ? 'Show before' : 'Show after'}
          aria-pressed={ghost.after}
          title="Toggle Before / After (Space)"
          onClick={flipGhost}
        >
          <span className={!ghost.after ? 'active' : 'muted'}>Before</span>
          <span className="muted">/</span>
          <span className={ghost.after ? 'active' : 'muted'}>After</span>
          <Kbd>Space</Kbd>
        </button>

        {screwChangesAvailable && (
          <Button
            type="button"
            variant="outline" size="xs"
            aria-label={ghost.changesShown ? 'Show shape' : 'Show changes'}
            onClick={toggleScrewChanges}
          >
            {ghost.changesShown ? 'Shape' : 'Changes'}
          </Button>
        )}

        {canSelectParts && (
          <span className="floating-proposal-popover-anchor">
            <button
              type="button"
              className={'ghost small' + (partsOpen ? ' on' : '')}
              aria-label={`Select features for ${proposal.id}`}
              aria-expanded={partsOpen}
              aria-haspopup="dialog"
              onClick={() => {
                setCalloutsOpen(false);
                setPartsOpen(value => !value);
              }}
            >
              <Icon name="list" small />
              Parts ({keptCount}/{ghost.parts.length})
            </button>
            {partsOpen && (
              <div
                className="card floating-proposal-popover floating-proposal-parts-popover"
                role="dialog"
                aria-label={`${proposal.id} features`}
              >
                <div className="card-title">
                  <span>FEATURES ({keptCount}/{ghost.parts.length})</span>
                </div>
                <div className="proposal-parts" role="group" aria-label={`${proposal.id} feature toggles`}>
                  {ghost.parts.map(part => (
                    <label key={part.id} className={`proposal-part ${part.kind}`}>
                      <input
                        type="checkbox"
                        aria-label={`Keep ${part.id}`}
                        disabled={part.kind === 'deleted' || proposalBusy}
                        checked={!ghost.leaveOut.includes(part.id)}
                        onChange={event => void tickPart(part.id, event.currentTarget.checked)}
                      />
                      <span className="mono">{part.id}</span>
                      <span>{part.kind === 'added' ? '+' : part.kind === 'changed' ? '~' : '−'}</span>
                      <span>{part.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </span>
        )}

        <span className="floating-proposal-sep" aria-hidden="true" />

        <Button
          type="button"
          variant="outline" size="xs"
          disabled={proposalBusy || stale}
          onClick={() => void showProposal(proposal)}
        >
          Hide
        </Button>
        <Button
          type="button"
          variant="outline" size="xs"
          disabled={proposalBusy}
          onClick={() => rejectIt(proposal)}
        >
          Reject
        </Button>

        {stale && proposal.follow_up_repair ? (
          <span className="muted floating-proposal-note">Attach saved follow-up to recheck.</span>
        ) : stale ? (
          <Button
            type="button"
            variant="default" size="xs" className="primary"
            disabled={proposalBusy || reviewBlocked}
            aria-describedby={blockedId}
            onClick={() => void rebaseIt(proposal)}
          >
            Rebase &amp; preview
          </Button>
        ) : (
          <button
            type="button"
            className="primary small floating-proposal-accept"
            disabled={proposalBusy || reviewBlocked}
            aria-describedby={blockedId}
            title="Accept proposal (⌘Enter / Ctrl+Enter)"
            onClick={() => void acceptIt(proposal)}
          >
            <span>
              {ghost.leaveOut.length ? `Accept ${keptCount} of ${ghost.parts.length}` : 'Accept'}
            </span>
            <Kbd>⌘↵</Kbd>
          </button>
        )}
      </div>

      {reviewBlocked && reviewRecovery && (
        <div id={blockedId} className="muted floating-proposal-recovery" role="status">
          {reviewRecovery}
        </div>
      )}
    </section>
  );
}
