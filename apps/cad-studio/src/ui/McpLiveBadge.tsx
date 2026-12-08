import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import { ToolIconButton } from '@/components/ui/tool-button';
import { formatMcpSyncTime, type McpLiveBridgeState } from '../app/useMcpLiveBridge';
import { useExclusivePopover } from '../app/popoverBus';
import { Icon } from './atoms';
import './mcpLiveBadge.css';

export type McpLiveBadgeProps = Pick<
  McpLiveBridgeState,
  | 'active'
  | 'ready'
  | 'fileName'
  | 'paused'
  | 'syncing'
  | 'pendingUpdate'
  | 'lastSyncAt'
  | 'sse'
  | 'togglePause'
  | 'syncNow'
> & {
  defaultOpen?: boolean;
};

export function McpLiveBadge({
  active,
  ready,
  fileName,
  paused,
  syncing,
  pendingUpdate,
  lastSyncAt,
  sse,
  togglePause,
  syncNow,
  defaultOpen = false,
}: McpLiveBadgeProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [now, setNow] = useState(() => Date.now());
  const anchor = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useExclusivePopover('mcp-live', open && active, () => setOpen(false));

  useEffect(() => {
    if (!open || !active) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 5000);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !anchor.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      clearInterval(tick);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, active]);

  if (!active) return null;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    }
  };

  const stateKey = paused ? 'paused' : syncing ? 'syncing' : 'live';
  const chipLabel = paused ? 'MCP Paused' : 'MCP Live';
  const syncLabel = formatMcpSyncTime(lastSyncAt, now);

  return (
    <span ref={anchor} className="mcp-live-anchor">
      <button
        ref={trigger}
        type="button"
        className={`mcp-live-chip state-${stateKey}${open ? ' open' : ''}`}
        aria-label={`${chipLabel}${fileName ? `: ${fileName}` : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-mcp-live-badge
        data-mcp-live-state={stateKey}
        data-tip={chipLabel}
        data-tip-desc={fileName ? `Live bridge: ${fileName}` : 'Live MCP document bridge'}
        onClick={() => setOpen(prev => !prev)}
      >
        <span className="mcp-live-dot" aria-hidden="true" />
        <span className="mcp-live-label">{chipLabel}</span>
        {pendingUpdate && paused && <span className="mcp-live-pending" aria-label="Update waiting" />}
      </button>

      {open && (
        <div
          className="card mcp-live-popover"
          role="dialog"
          aria-label="MCP Live Sync"
          data-mcp-live-popover
          onKeyDown={handleKeyDown}
        >
          <div className="mcp-live-head">
            <div className="mcp-live-head-title">
              <span className={`mcp-live-dot state-${stateKey}`} aria-hidden="true" />
              <span className="card-title">MCP LIVE</span>
              <span className="mcp-live-mode-tag">
                {paused ? 'Paused' : sse ? 'SSE' : 'Polling'}
              </span>
            </div>
            <ToolIconButton
              size="tiny"
              aria-label="Close MCP Live status"
              onClick={() => {
                setOpen(false);
                trigger.current?.focus({ preventScroll: true });
              }}
            >
              <Icon name="close" small />
            </ToolIconButton>
          </div>

          <div className="mcp-live-rows">
            <div className="mcp-live-row">
              <span className="mcp-live-key">File</span>
              <span className="mcp-live-val" title={fileName ?? undefined} data-mcp-live-file>
                {fileName || 'Waiting for .bcad'}
              </span>
            </div>
            <div className="mcp-live-row">
              <span className="mcp-live-key">Last sync</span>
              <span className="mcp-live-val" data-mcp-live-sync-time>
                {syncing ? 'Syncing…' : syncLabel}
              </span>
            </div>
            {paused && pendingUpdate && (
              <div className="mcp-live-notice" role="status">
                New MCP update waiting — resume or click Sync now.
              </div>
            )}
          </div>

          <div className="mcp-live-actions">
            <Button
              type="button"
              size="sm"
              variant={paused ? 'default' : 'secondary'}
              data-mcp-action="toggle-pause"
              onClick={togglePause}
            >
              <Icon name={paused ? 'play_arrow' : 'pause'} small />
              <span>{paused ? 'Resume' : 'Pause'}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-mcp-action="sync-now"
              disabled={syncing || !ready}
              onClick={() => { void syncNow(); }}
            >
              <Icon name="refresh" small />
              <span>{syncing ? 'Syncing…' : 'Sync now'}</span>
            </Button>
          </div>
        </div>
      )}
    </span>
  );
}
