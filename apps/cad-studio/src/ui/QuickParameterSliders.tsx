// Auto-surfaced floating canvas parameter sliders (#929):
// Appears over the live WebGPU viewport whenever a Quickstart parametric template or an AI turn
// introduces top-level document parameters, enabling immediate tactile adjustment.
import { useEffect, useRef, useState } from 'react';
import { sliderBoundsForParameter, type ParameterSliderBounds } from '../app/quickstartTemplates';
import { Icon } from './atoms';
import './quickstart.css';

export interface QuickParameterSlidersProps {
  /** Top-level document parameters (`doc.parameters`). */
  parameters: Readonly<Record<string, number>>;
  /** Ordered list of parameter names to surface (capped at 6). */
  surfacedNames: readonly string[];
  busy?: boolean;
  onChangeParameter(name: string, value: number): void;
  onOpenAllParameters(): void;
  onOpenQuickFit?(): void;
  onDismiss(): void;
}

const MAX_SLIDERS = 6;

export function parameterUnit(name: string): string {
  const n = name.trim();
  if (/^(count|num|qty|teeth|holes|copies|ribs|fins|blades|slots|rows|cols|steps|segments|sides|turns|bolts)\b|_(count|num|qty|teeth|holes|copies|ribs|fins|blades|slots|rows|cols|steps|segments|sides|turns|bolts)$/i.test(n)) return '';
  if (/(^|_)(angle|deg|degrees|tilt|draft|twist|taper|sweep_angle)$/i.test(n)) return '°';
  if (/(^|_)(ratio|factor|scale)$/i.test(n)) return '×';
  return 'mm';
}

export function QuickParameterSliders({
  parameters,
  surfacedNames,
  busy = false,
  onChangeParameter,
  onOpenAllParameters,
  onOpenQuickFit,
  onDismiss,
}: QuickParameterSlidersProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, number>>({});
  const [lockedBounds, setLockedBounds] = useState<Record<string, ParameterSliderBounds>>({});
  const draggingNameRef = useRef<string | null>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const pendingCommitRef = useRef<{ name: string; value: number } | null>(null);

  const visible = surfacedNames
    .filter(name => typeof parameters[name] === 'number' && Number.isFinite(parameters[name]))
    .slice(0, MAX_SLIDERS);

  // Initialize stable slider bounds per parameter (only widening if external value exceeds range,
  // never shrinking or shifting the slider track while the user is dragging).
  useEffect(() => {
    setLockedBounds(prev => {
      let changed = false;
      const next = { ...prev };
      for (const name of visible) {
        const val = parameters[name];
        const existing = next[name];
        if (!existing) {
          next[name] = sliderBoundsForParameter(name, val);
          changed = true;
        } else if (val < existing.min || val > existing.max) {
          next[name] = {
            ...existing,
            min: Math.min(existing.min, val),
            max: Math.max(existing.max, val),
          };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [parameters, visible.join('|')]);

  // Clear local slider drafts ONLY for parameters not actively dragged or waiting for a queued commit,
  // so pointer drags never snap back mid-evaluation.
  useEffect(() => {
    setDrafts(prev => {
      const active = draggingNameRef.current;
      const pending = pendingCommitRef.current?.name ?? null;
      if (!active && !pending) return {};
      const kept: Record<string, number> = {};
      if (active && active in prev) kept[active] = prev[active];
      if (pending && pending in prev) kept[pending] = prev[pending];
      return kept;
    });
  }, [parameters]);

  // Flush any buffered slider value the instant worker evaluation becomes idle (`busy: true -> false`),
  // preventing "Wait for mass results" rejections and ensuring final geometry matches the exact thumb value.
  useEffect(() => {
    if (busy) return;
    const pending = pendingCommitRef.current;
    if (!pending) return;
    if (draggingNameRef.current === pending.name) return;
    pendingCommitRef.current = null;
    if (parameters[pending.name] !== pending.value) {
      onChangeParameter(pending.name, pending.value);
    } else {
      setDrafts(prev => {
        if (!(pending.name in prev)) return prev;
        const copy = { ...prev };
        delete copy[pending.name];
        return copy;
      });
    }
  }, [busy, parameters, onChangeParameter]);

  const flushCommit = (name: string, value: number) => {
    if (busyRef.current) {
      // Queue for immediate flush when `busy` clears so the final release value is never dropped.
      pendingCommitRef.current = { name, value };
      return;
    }
    pendingCommitRef.current = null;
    if (parameters[name] !== value) {
      onChangeParameter(name, value);
    }
  };

  if (!visible.length) return null;

  return (
    <aside className={'card quick-params' + (collapsed ? ' collapsed' : '')} aria-label="Live parameters">
      <div className="quick-params-head">
        <button
          type="button"
          className="quick-params-toggle"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(v => !v)}
        >
          <Icon name="tune" small />
          <span>Parameters ({visible.length})</span>
          <Icon name={collapsed ? 'expand_less' : 'expand_more'} small />
        </button>
        <div className="quick-params-actions">
          {onOpenQuickFit && (
            <button
              type="button"
              className="ghost tiny"
              aria-label="Open Quick-Fit Configure view"
              title="Open Quick-Fit Configure view"
              onClick={onOpenQuickFit}
            >
              Quick-Fit
            </button>
          )}
          <button
            type="button"
            className="ghost tiny"
            aria-label="Open full parameters panel"
            title="Open Parameters panel"
            onClick={onOpenAllParameters}
          >
            All
          </button>
          <button
            type="button"
            className="tool tiny"
            aria-label="Hide floating parameter sliders"
            title="Hide sliders"
            onClick={onDismiss}
          >
            <Icon name="close" small />
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="quick-params-list">
          {visible.map(name => {
            const committed = parameters[name];
            const current = drafts[name] ?? committed;
            const bounds = lockedBounds[name] ?? sliderBoundsForParameter(name, committed);
            const min = Math.min(bounds.min, current);
            const max = Math.max(bounds.max, current);
            const unit = parameterUnit(name);
            return (
              <label key={name} className="quick-param-row">
                <span className="quick-param-meta">
                  <span className="mono quick-param-name" title={name}>{name}</span>
                  <span className="mono quick-param-val">{Number(current.toFixed(2))}{unit ? ` ${unit}` : ''}</span>
                </span>
                <input
                  type="range"
                  aria-label={`Adjust ${name}`}
                  min={min}
                  max={max}
                  step={bounds.step}
                  value={current}
                  onPointerDown={() => { draggingNameRef.current = name; }}
                  onChange={e => {
                    const next = Number(e.currentTarget.value);
                    if (!Number.isFinite(next)) return;
                    setDrafts(d => ({ ...d, [name]: next }));
                    pendingCommitRef.current = { name, value: next };
                  }}
                  onPointerUp={e => {
                    draggingNameRef.current = null;
                    const next = Number(e.currentTarget.value);
                    if (Number.isFinite(next)) flushCommit(name, next);
                  }}
                  onTouchEnd={e => {
                    draggingNameRef.current = null;
                    const next = Number(e.currentTarget.value);
                    if (Number.isFinite(next)) flushCommit(name, next);
                  }}
                  onKeyUp={e => {
                    draggingNameRef.current = null;
                    const next = Number(e.currentTarget.value);
                    if (Number.isFinite(next)) flushCommit(name, next);
                  }}
                  onBlur={() => {
                    draggingNameRef.current = null;
                    const pending = pendingCommitRef.current;
                    if (pending && pending.name === name) flushCommit(pending.name, pending.value);
                  }}
                  onKeyDown={e => e.stopPropagation()}
                />
              </label>
            );
          })}
        </div>
      )}
    </aside>
  );
}
