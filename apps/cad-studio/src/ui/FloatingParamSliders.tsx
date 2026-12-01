// Canvas-anchored Floating Parameter Sliders (#929):
// Appears over `.stage` whenever the active document exposes top-level numeric `doc.parameters`,
// allowing instant tactile slider adjustment committed through `parameterActions.submit`.
import { useEffect, useRef, useState } from 'react';
import { fmt, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { withParameters } from '@barocss/cad-model/engine/parameters';
import { QUICKSTART_PARAM_BOUNDS } from '../app/quickstartPresets';
import { Icon } from './atoms';

export interface ParameterSliderBounds {
  min: number;
  max: number;
  step: number;
  label: string;
}

export interface FloatingParamSlidersProps {
  doc: StudioDoc;
  busy?: boolean;
  defaultCollapsed?: boolean;
  onChange(next: Pick<StudioDoc, 'parameters' | 'nodes' | 'configurations'>): void;
  onOpenPanel?(): void;
}

/** Formats a snake_case or camelCase parameter name into a readable slider label. */
export function formatParameterLabel(name: string): string {
  const known = QUICKSTART_PARAM_BOUNDS[name]?.label;
  if (known) return known;
  const spaced = name
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim();
  return spaced ? spaced[0].toUpperCase() + spaced.slice(1) : name;
}

/** Derives intuitive min/max/step slider bounds for any numeric CAD parameter, ensuring `value` fits in range. */
export function sliderBoundsForParameter(name: string, value: number): ParameterSliderBounds {
  const known = QUICKSTART_PARAM_BOUNDS[name];
  const label = formatParameterLabel(name);
  if (known) {
    return {
      min: Math.min(known.min, value),
      max: Math.max(known.max, value),
      step: known.step,
      label,
    };
  }
  const lower = name.toLowerCase();
  let min: number;
  let max: number;
  let step: number;
  if (value <= 0) {
    min = Math.min(-50, Math.floor(value * 2 - 10));
    max = Math.max(50, Math.ceil(Math.abs(value) * 2 + 10));
    step = 1;
  } else if (/wall|thick/.test(lower)) {
    min = Math.min(1, value * 0.5);
    max = Math.max(20, Math.ceil(value * 3));
    step = 0.5;
  } else if (/radius|fillet|chamfer/.test(lower)) {
    min = Math.min(1, value * 0.25);
    max = Math.max(20, Math.ceil(value * 2.5));
    step = 0.5;
  } else if (/diam/.test(lower)) {
    min = Math.min(2, value * 0.25);
    max = Math.max(40, Math.ceil(value * 2.5));
    step = 0.5;
  } else if (/width|depth|height|length|span/.test(lower)) {
    min = Math.max(2, Math.floor(value * 0.4));
    max = Math.max(120, Math.ceil(value * 2.5));
    step = 1;
  } else {
    min = value > 1 ? Math.max(0.5, Math.floor(value * 0.25)) : 0.1;
    max = Math.max(value * 2.5, value + 10);
    step = value <= 5 ? 0.5 : 1;
  }
  return {
    min: Math.min(min, value),
    max: Math.max(max, value),
    step,
    label,
  };
}

export function FloatingParamSliders({
  doc,
  busy = false,
  defaultCollapsed = false,
  onChange,
  onOpenPanel,
}: FloatingParamSlidersProps) {
  const entries = Object.entries(doc.parameters).filter(([, value]) => typeof value === 'number' && Number.isFinite(value));
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [draft, setDraft] = useState<Record<string, number>>({});
  const pendingRef = useRef<Record<string, number> | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestRef = useRef({ doc, busy, onChange });
  latestRef.current = { doc, busy, onChange };

  // Drop stale drafts when the underlying document parameters update.
  const paramSignature = entries.map(([k, v]) => `${k}=${v}`).join('|');
  useEffect(() => {
    setDraft(current => {
      const next: Record<string, number> = {};
      for (const [key, val] of Object.entries(current)) {
        if (Object.hasOwn(doc.parameters, key) && pendingRef.current && Object.hasOwn(pendingRef.current, key)) {
          next[key] = val;
        }
      }
      return Object.keys(next).length ? next : {};
    });
  }, [paramSignature]);

  const flushPending = () => {
    const pending = pendingRef.current;
    if (!pending) return;
    const { doc: currentDoc, busy: isBusy, onChange: commit } = latestRef.current;
    if (isBusy) return;
    const validEdits: Record<string, number> = {};
    for (const [k, v] of Object.entries(pending)) {
      if (Object.hasOwn(currentDoc.parameters, k) && Number.isFinite(v) && currentDoc.parameters[k] !== v) {
        validEdits[k] = v;
      }
    }
    pendingRef.current = null;
    if (Object.keys(validEdits).length === 0) return;
    commit({
      parameters: withParameters(currentDoc, validEdits).parameters,
      nodes: currentDoc.nodes,
      configurations: currentDoc.configurations,
    });
  };

  useEffect(() => {
    if (!busy && pendingRef.current) flushPending();
  }, [busy]);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  if (entries.length === 0) return null;

  const scheduleCommit = (name: string, nextValue: number, immediate = false) => {
    setDraft(prev => ({ ...prev, [name]: nextValue }));
    pendingRef.current = { ...(pendingRef.current ?? {}), [name]: nextValue };
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (immediate) {
      flushPending();
      return;
    }
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      flushPending();
    }, 80);
  };

  return (
    <aside
      className={'card floating-param-sliders' + (collapsed ? ' collapsed' : '')}
      aria-label="Quick parameter sliders"
      data-param-count={entries.length}
    >
      <div className="floating-param-head">
        <button
          type="button"
          className="floating-param-toggle"
          aria-expanded={!collapsed}
          aria-label={collapsed ? 'Expand parameter sliders' : 'Collapse parameter sliders'}
          onClick={() => setCollapsed(v => !v)}
        >
          <Icon name="tune" small className="accent" />
          <span className="floating-param-title">Parameters</span>
          <span className="floating-param-count mono">{entries.length}</span>
          <Icon name={collapsed ? 'expand_more' : 'expand_less'} small />
        </button>
        {onOpenPanel && (
          <button
            type="button"
            className="tool tiny"
            aria-label="Open Parameters panel"
            title="Edit names, add parameters, or save configurations"
            onClick={onOpenPanel}
          >
            <Icon name="function" small />
          </button>
        )}
      </div>

      {!collapsed && (
        <div className="floating-param-list">
          {entries.map(([name, committed]) => {
            const current = draft[name] ?? committed;
            const bounds = sliderBoundsForParameter(name, committed);
            return (
              <div key={name} className="floating-param-row" data-param-name={name}>
                <div className="floating-param-row-top">
                  <span className="floating-param-label" title={name}>{bounds.label}</span>
                  <span className="floating-param-value mono">{fmt(current)} mm</span>
                </div>
                <input
                  type="range"
                  className="floating-param-range"
                  aria-label={`${bounds.label} (${name})`}
                  min={bounds.min}
                  max={bounds.max}
                  step={bounds.step}
                  value={current}
                  onChange={e => {
                    const value = Number(e.currentTarget.value);
                    if (Number.isFinite(value)) scheduleCommit(name, value, false);
                  }}
                  onPointerUp={() => flushPending()}
                  onKeyUp={() => flushPending()}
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
