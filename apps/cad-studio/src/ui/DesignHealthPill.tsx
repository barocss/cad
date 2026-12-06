import { useEffect, useRef, useState, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react';
import { Button } from '@/components/ui/button';
import { ToolIconButton } from '@/components/ui/tool-button';
import {
  buildDesignHealthFixPrompt,
  type DesignHealthReport,
  type HealthCheckItem,
  type HealthItemCategory,
} from '../app/designHealth';
import { Icon } from './atoms';
import { useExclusivePopover } from '../app/popoverBus';

export interface DesignHealthPillProps {
  report: DesignHealthReport;
  onSelectEntities?(item: HealthCheckItem): void;
  onApplyQuickFix?(item: HealthCheckItem): void;
  onFixWithAi?(prompt: string, item?: HealthCheckItem): void;
  state?: { open: boolean; setOpen: Dispatch<SetStateAction<boolean>> };
  defaultOpen?: boolean;
}

const CATEGORY_LABELS: Record<HealthItemCategory, string> = {
  spec: 'Spec',
  interference: 'Interference',
  dfm: 'DFM',
  evaluation: 'Model',
  reference: 'Reference',
  assembly: 'Assembly',
  stability: 'Stability',
};

function summaryCaption(report: DesignHealthReport): string {
  const { counts } = report;
  const parts: string[] = [];
  if (counts.specTotal > 0) parts.push(`Spec ${counts.specPass}/${counts.specTotal}`);
  if (counts.failTotal > 0) parts.push(`${counts.failTotal} fail`);
  if (counts.warnTotal > 0) parts.push(`${counts.warnTotal} warn`);
  if (parts.length) return parts.join(' · ');
  return report.status === 'ok' ? 'All checks clear' : 'No active checks';
}

export function DesignHealthPill({ report, onSelectEntities, onApplyQuickFix, onFixWithAi, state, defaultOpen = false }: DesignHealthPillProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const open = state ? state.open : internalOpen;
  const setOpen = state ? state.setOpen : setInternalOpen;
  const anchor = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useExclusivePopover('checks', open, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !anchor.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open, setOpen]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    }
  };

  const canHighlight = (item: HealthCheckItem) =>
    Boolean(onSelectEntities && (item.entities?.length || item.bodyIndices?.length));

  const fixItem = (item: HealthCheckItem) => {
    if (!onFixWithAi) return;
    const prompt = buildDesignHealthFixPrompt(report, item);
    setOpen(false);
    onFixWithAi(prompt, item);
  };

  const fixAll = () => {
    if (!onFixWithAi) return;
    const prompt = buildDesignHealthFixPrompt(report);
    setOpen(false);
    onFixWithAi(prompt);
  };

  return (
    <span ref={anchor} className="health-anchor">
      <button
        ref={trigger}
        type="button"
        className={`health-pill ${report.status}${open ? ' open' : ''}`}
        aria-label={`Design health: ${report.badgeText}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-health-status={report.status}
        data-tip="Design health"
        data-tip-desc={summaryCaption(report)}
        onClick={() => setOpen(value => !value)}
      >
        <span className="health-pill-text">{report.badgeText}</span>
      </button>
      {open && (
        <div
          className="card health-drawer"
          role="dialog"
          aria-label="Design health checks"
          onKeyDown={handleKeyDown}
        >
          <div className="health-head">
            <div className="health-head-copy">
              <span className="card-title">DESIGN HEALTH</span>
              <span className="muted health-summary">{summaryCaption(report)}</span>
            </div>
            <ToolIconButton
              size="tiny"
              aria-label="Close design health"
              onClick={() => {
                setOpen(false);
                trigger.current?.focus({ preventScroll: true });
              }}
            >
              <Icon name="close" small />
            </ToolIconButton>
          </div>

          {report.items.length === 0 ? (
            <div className="health-empty">
              <Icon name={report.status === 'ok' ? 'check_circle' : 'info'} small />
              <span>
                {report.status === 'ok'
                  ? 'All active design checks are passing.'
                  : 'No failing requirements, clashes, or DFM warnings.'}
              </span>
            </div>
          ) : (
            <ul className="health-list" aria-label="Design health issues">
              {report.items.map(item => {
                const highlightable = canHighlight(item);
                return (
                  <li key={item.id} className={`health-item ${item.severity}`} data-health-category={item.category}>
                    <div className="health-item-row">
                      {highlightable ? (
                        <button
                          type="button"
                          className="health-item-main clickable"
                          aria-label={`Highlight ${item.label}`}
                          onClick={() => onSelectEntities?.(item)}
                        >
                          <Icon name={item.severity === 'fail' ? 'error' : 'warning'} small />
                          <span className="health-item-copy">
                            <span className="health-item-top">
                              <span className="health-cat">{CATEGORY_LABELS[item.category]}</span>
                              <span className="health-item-label">{item.label}</span>
                            </span>
                            <span className="health-item-detail">{item.detail}</span>
                          </span>
                        </button>
                      ) : (
                        <div className="health-item-main">
                          <Icon name={item.severity === 'fail' ? 'error' : 'warning'} small />
                          <span className="health-item-copy">
                            <span className="health-item-top">
                              <span className="health-cat">{CATEGORY_LABELS[item.category]}</span>
                              <span className="health-item-label">{item.label}</span>
                            </span>
                            <span className="health-item-detail">{item.detail}</span>
                          </span>
                        </div>
                      )}
                      <div className="health-item-actions">
                        {highlightable && (
                          <Button
                            size="xs"
                            variant="ghost"
                            aria-label={`Locate ${item.label}`}
                            onClick={() => onSelectEntities?.(item)}
                          >
                            <Icon name="my_location" small />Locate
                          </Button>
                        )}
                        {onApplyQuickFix && item.quickFix && (
                          <Button
                            size="xs"
                            variant="default"
                            aria-label={`Quick fix: ${item.quickFix.label}`}
                            title={item.quickFix.label}
                            onClick={() => { setOpen(false); onApplyQuickFix(item); }}
                          >
                            <Icon name="build" small />Quick fix
                          </Button>
                        )}
                        {onFixWithAi && (
                          <Button
                            size="xs"
                            variant="secondary"
                            aria-label={`Fix with AI: ${item.label}`}
                            onClick={() => fixItem(item)}
                          >
                            <Icon name="chat" small />Fix with AI
                          </Button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {report.items.length > 1 && onFixWithAi && (
            <div className="health-footer">
              <Button size="sm" variant="default" aria-label="Fix all with AI" onClick={fixAll}>
                <Icon name="chat" small />Fix all with AI ({report.items.length})
              </Button>
            </div>
          )}
        </div>
      )}
    </span>
  );
}
