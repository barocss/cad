import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import { ToolIconButton } from '@/components/ui/tool-button';
import { Icon } from './atoms';

export interface BrowserSummaryControl {
  enabled: boolean;
  ready: boolean;
  failed: boolean;
  toggle(): void;
}

export interface BrowserProposalOption {
  kind: string;
  title: string;
  enabled: boolean;
  pending: boolean;
}

export interface BrowserProposalControl {
  options: readonly BrowserProposalOption[];
  ready: boolean;
  failed: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  toggle(kind: any): void;
}

export interface ChatIntegrationsPopoverProps {
  browserSummary?: BrowserSummaryControl;
  browserProposal?: BrowserProposalControl;
  defaultOpen?: boolean;
}

export function ChatIntegrationsPopover({
  browserSummary,
  browserProposal,
  defaultOpen = false,
}: ChatIntegrationsPopoverProps) {
  const [open, setOpen] = useState(defaultOpen);
  const anchor = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const proposalOptions = browserProposal?.options ?? [];
  const hasActiveGrant = Boolean(
    browserSummary?.enabled || proposalOptions.some(option => option.enabled),
  );
  const hasAnyIntegration = Boolean(browserSummary || proposalOptions.length);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !anchor.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    }
  };

  return (
    <span ref={anchor} className="chat-integrations-anchor">
      <button
        ref={trigger}
        type="button"
        className={'tool small chat-integrations-trigger' + (open ? ' open' : '') + (hasActiveGrant ? ' active' : '')}
        aria-label="Integrations"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-integrations-active={hasActiveGrant ? 'true' : 'false'}
        title={hasActiveGrant ? 'Integrations (browser tools active)' : 'Integrations'}
        onClick={() => setOpen(value => !value)}
      >
        <Icon name="settings" small />
        {hasActiveGrant && <span className="chat-integrations-dot" aria-hidden="true" />}
      </button>
      {open && (
        <div
          className="card chat-integrations-popover"
          role="dialog"
          aria-label="Chat integrations"
          onKeyDown={onKeyDown}
        >
          <div className="chat-integrations-head">
            <span className="card-title">INTEGRATIONS</span>
            <ToolIconButton
              size="tiny"
              aria-label="Close integrations"
              onClick={() => {
                setOpen(false);
                trigger.current?.focus({ preventScroll: true });
              }}
            >
              <Icon name="close" small />
            </ToolIconButton>
          </div>
          {!hasAnyIntegration ? (
            <div className="muted chat-integrations-empty">
              No browser tool integrations (WebMCP) are available in this browser.
            </div>
          ) : (
            <div className="chat-integrations-body">
              {browserSummary && (
                <div className="chat-integrations-section">
                  <div className="chat-integrations-row">
                    <div className="chat-integrations-copy">
                      <span className="chat-integrations-label">Browser tools (WebMCP)</span>
                      <span className="muted chat-integrations-desc">
                        Share read-only part summary and plane measurements
                      </span>
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant={browserSummary.enabled ? 'default' : 'outline'}
                      aria-label="Share part summary and plane measurements with browser tools"
                      title="Share this part's read-only summary and plane measurements with browser tools"
                      aria-pressed={browserSummary.enabled}
                      disabled={!browserSummary.ready && !browserSummary.enabled}
                      onClick={browserSummary.toggle}
                    >
                      WebMCP
                    </Button>
                  </div>
                </div>
              )}
              {proposalOptions.length > 0 && browserProposal && (
                <div className="chat-integrations-section">
                  <div className="chat-integrations-label">Browser proposals</div>
                  <div className="chat-integrations-grants">
                    {proposalOptions.map(option => (
                      <Button
                        key={option.kind}
                        type="button"
                        size="xs"
                        variant={option.enabled ? 'default' : 'outline'}
                        aria-label={`Allow one browser ${option.kind} proposal`}
                        title={option.pending ? 'Cancel this browser proposal evaluation' : option.title}
                        aria-pressed={option.enabled}
                        aria-busy={option.pending || undefined}
                        disabled={!browserProposal.ready && !option.enabled}
                        onClick={() => browserProposal.toggle(option.kind)}
                      >
                        {option.pending ? 'Evaluating…' : option.kind === 'Extrude' ? 'Propose' : option.kind}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </span>
  );
}
