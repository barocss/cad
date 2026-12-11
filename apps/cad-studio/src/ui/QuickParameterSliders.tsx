// Auto-surfaced floating canvas parameter sliders:
// Appears over the live WebGPU viewport whenever a Quickstart parametric template or an AI turn
// introduces top-level document parameters, enabling immediate tactile adjustment, direct numeric
// typing, one-click reset to initial values, and optional fast-part live preview.
import { useEffect, useRef, useState } from 'react';
import { parameterUnit, sliderBoundsForParameter, type ParameterSliderBounds } from '../app/quickstartTemplates';
import { Icon } from './atoms';
import {
  canUseSmartLivePreview,
  collectModifiedParameters,
  isParameterModified,
  parseDirectParameterValue,
} from './quickParamHelpers';
import './quickstart.css';

import { Button } from '@/components/ui/button';
import { ToolIconButton } from '@/components/ui/tool-button';
export { parameterUnit };

export interface QuickParameterSlidersProps {
  /** Top-level document parameters (`doc.parameters`). */
  parameters: Readonly<Record<string, number>>;
  /** Ordered list of parameter names to surface (capped at 6). */
  surfacedNames: readonly string[];
  busy?: boolean;
  /** Most recent worker evaluation duration in milliseconds (gates smart Live drag preview). */
  lastMs?: number | null;
  /** Monotonic key (e.g. `docGeneration`) that resets initial baseline snapshot when a new part loads. */
  resetScopeKey?: number | string;
  onChangeParameter(name: string, value: number): void;
  /** Optional atomic batch reset callback when resetting multiple modified parameters at once. */
  onResetParameters?(values: Readonly<Record<string, number>>): void;
  onOpenAllParameters(): void;
  onOpenQuickFit?(): void;
  onDismiss(): void;
}

const MAX_SLIDERS = 6;
const LIVE_PREVIEW_INTERVAL_MS = 90;

export function QuickParameterSliders({
  parameters,
  surfacedNames,
  busy = false,
  lastMs = null,
  resetScopeKey = 0,
  onChangeParameter,
  onResetParameters,
  onOpenAllParameters,
  onOpenQuickFit,
  onDismiss,
}: QuickParameterSlidersProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, number>>({});
  const [lockedBounds, setLockedBounds] = useState<Record<string, ParameterSliderBounds>>({});
  const [initialSnapshot, setInitialSnapshot] = useState<Record<string, number>>({});
  const [editingName, setEditingName] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [livePreview, setLivePreview] = useState(false);

  const draggingNameRef = useRef<string | null>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const lastMsRef = useRef(lastMs);
  lastMsRef.current = lastMs;
  const lastLiveDispatchAtRef = useRef(0);
  const pendingCommitRef = useRef<{ name: string; value: number } | null>(null);
  const lastScopeKeyRef = useRef<number | string>(resetScopeKey);

  const visible = surfacedNames
    .filter(name => typeof parameters[name] === 'number' && Number.isFinite(parameters[name]))
    .slice(0, MAX_SLIDERS);
  const visibleSig = visible.join('|');

  // Capture initial parameter values whenever a new document scope loads or a brand-new parameter appears.
  useEffect(() => {
    const scopeChanged = lastScopeKeyRef.current !== resetScopeKey;
    if (scopeChanged) lastScopeKeyRef.current = resetScopeKey;
    setInitialSnapshot(prev => {
      const next: Record<string, number> = scopeChanged ? {} : { ...prev };
      let changed = scopeChanged;
      for (const name of visible) {
        if (!(name in next)) {
          next[name] = parameters[name];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    if (scopeChanged) {
      setLockedBounds({});
      setEditingName(null);
      setDrafts({});
      pendingCommitRef.current = null;
    }
  }, [resetScopeKey, visibleSig, parameters]);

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
  }, [parameters, visibleSig]);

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
  // preventing worker-busy rejections and ensuring final geometry matches the exact thumb value.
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
      pendingCommitRef.current = { name, value };
      return;
    }
    pendingCommitRef.current = null;
    if (parameters[name] !== value) {
      onChangeParameter(name, value);
    } else {
      setDrafts(prev => {
        if (!(name in prev)) return prev;
        const copy = { ...prev };
        delete copy[name];
        return copy;
      });
    }
  };

  const commitDirectEdit = (name: string, rawText: string) => {
    setEditingName(null);
    const parsed = parseDirectParameterValue(rawText);
    if (parsed === null) return;
    setDrafts(d => ({ ...d, [name]: parsed }));
    flushCommit(name, parsed);
  };

  const resetSingle = (name: string) => {
    const initial = initialSnapshot[name];
    if (typeof initial !== 'number' || !Number.isFinite(initial)) return;
    setEditingName(prev => (prev === name ? null : prev));
    setDrafts(d => ({ ...d, [name]: initial }));
    flushCommit(name, initial);
  };

  const effectiveCurrentMap: Record<string, number> = {};
  for (const name of visible) {
    effectiveCurrentMap[name] = drafts[name] ?? parameters[name];
  }
  const modifiedNames = collectModifiedParameters(visible, effectiveCurrentMap, initialSnapshot);

  const resetAll = () => {
    if (!modifiedNames.length) return;
    setEditingName(null);
    pendingCommitRef.current = null;
    const restored: Record<string, number> = {};
    for (const name of modifiedNames) {
      const initial = initialSnapshot[name];
      if (typeof initial === 'number' && Number.isFinite(initial)) {
        restored[name] = initial;
      }
    }
    const keys = Object.keys(restored);
    if (!keys.length) return;
    setDrafts(prev => ({ ...prev, ...restored }));
    if (onResetParameters) {
      onResetParameters(restored);
    } else {
      for (const key of keys) {
        onChangeParameter(key, restored[key]);
      }
    }
  };

  const liveFastReady = typeof lastMs === 'number' && Number.isFinite(lastMs) && lastMs < 40;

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
          {modifiedNames.length > 0 && (
            <Button
              type="button"
              variant="outline" size="xs"
              aria-label="Reset all parameters"
              title="Reset all surfaced parameters to their initial values"
              onClick={resetAll}
            >
              Reset
            </Button>
          )}
          <button
            type="button"
            className={'ghost tiny quick-params-live-btn' + (livePreview ? ' active' : '')}
            aria-label="Toggle live preview while dragging"
            aria-pressed={livePreview}
            title={liveFastReady
              ? `Live drag preview (last rebuild ${Math.round(lastMs ?? 0)} ms)`
              : 'Live drag preview (activates automatically on fast parts < 40 ms)'}
            onClick={() => setLivePreview(v => !v)}
          >
            Live
          </button>
          {onOpenQuickFit && (
            <Button
              type="button"
              variant="outline" size="xs"
              aria-label="Open Quick-Fit Configure view"
              title="Open Quick-Fit Configure view"
              onClick={onOpenQuickFit}
            >
              Quick-Fit
            </Button>
          )}
          <Button
            type="button"
            variant="outline" size="xs"
            aria-label="Open full parameters panel"
            title="Open Parameters panel"
            onClick={onOpenAllParameters}
          >
            All
          </Button>
          <ToolIconButton
            type="button"
            size="tiny"
            aria-label="Hide floating parameter sliders"
            title="Hide sliders"
            onClick={onDismiss}
          >
            <Icon name="close" small />
          </ToolIconButton>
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
            const modified = isParameterModified(current, initialSnapshot[name]);
            const isEditing = editingName === name;

            return (
              <div key={name} className="quick-param-row">
                <div className="quick-param-meta">
                  <span className="mono quick-param-name" title={name}>{name}</span>
                  <div className="quick-param-val-group">
                    {modified && (
                      <button
                        type="button"
                        className="quick-param-reset-btn"
                        aria-label={`Reset ${name}`}
                        title={`Reset ${name} to ${Number((initialSnapshot[name] ?? committed).toFixed(2))}${unit ? ` ${unit}` : ''}`}
                        onClick={() => resetSingle(name)}
                      >
                        <Icon name="undo" small />
                      </button>
                    )}
                    {isEditing ? (
                      <span className="quick-param-inline-wrap">
                        <input
                          type="number"
                          step="any"
                          autoFocus
                          className="mono quick-param-inline-input"
                          aria-label={`Direct input for ${name}`}
                          value={editingText}
                          onChange={e => setEditingText(e.currentTarget.value)}
                          onBlur={() => commitDirectEdit(name, editingText)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitDirectEdit(name, editingText);
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              setEditingName(null);
                            }
                            e.stopPropagation();
                          }}
                        />
                        {unit && <span className="mono quick-param-unit">{unit}</span>}
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="mono quick-param-val-btn"
                        aria-label={`Edit value of ${name}`}
                        title="Click to type an exact value"
                        onClick={() => {
                          setEditingName(name);
                          setEditingText(String(Number(current.toFixed(2))));
                        }}
                      >
                        {Number(current.toFixed(2))}{unit ? ` ${unit}` : ''}
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="range"
                  aria-label={`Adjust ${name}`}
                  min={min}
                  max={max}
                  step={bounds.step}
                  value={current}
                  onPointerDown={() => {
                    draggingNameRef.current = name;
                    setEditingName(null);
                  }}
                  onChange={e => {
                    const next = Number(e.currentTarget.value);
                    if (!Number.isFinite(next)) return;
                    setDrafts(d => ({ ...d, [name]: next }));
                    pendingCommitRef.current = { name, value: next };
                    if (canUseSmartLivePreview(livePreview, lastMsRef.current, busyRef.current)) {
                      const now = Date.now();
                      if (now - lastLiveDispatchAtRef.current >= LIVE_PREVIEW_INTERVAL_MS) {
                        lastLiveDispatchAtRef.current = now;
                        onChangeParameter(name, next);
                      }
                    }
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
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
}
