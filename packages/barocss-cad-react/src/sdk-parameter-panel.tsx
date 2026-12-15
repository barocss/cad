/**
 * `<CadParameterPanel />` — Zero-kernel-dependency accessible parametric slider panel
 * bound to `useCadParameters`. Extracted into its own pure module so consumers importing
 * parameter controls never pull in the CAD kernel or WebGPU viewer (#3362).
 */
import * as React from 'react';
import type { CadParameterEntry, UseCadParametersResult } from './sdk-controls.js';

export interface CadParameterPanelProps {
  readonly parameters: UseCadParametersResult;
  readonly title?: string;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly style?: React.CSSProperties;
}

function formatParamDisplay(entry: CadParameterEntry): string {
  const safe = Number.isFinite(entry.value) ? entry.value : 0;
  const rounded = Number(safe.toFixed(2));
  const clean = Object.is(rounded, -0) ? '0' : String(rounded);
  return entry.unit ? `${clean} ${entry.unit}` : clean;
}

function resolveSliderRange(entry: CadParameterEntry): {
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
} {
  const value = Number.isFinite(entry.value) ? entry.value : 0;
  const step = entry.step !== undefined && Number.isFinite(entry.step) && entry.step > 0 ? entry.step : 1;
  let rawMin = entry.min !== undefined && Number.isFinite(entry.min) ? entry.min : undefined;
  let rawMax = entry.max !== undefined && Number.isFinite(entry.max) ? entry.max : undefined;
  if (rawMin !== undefined && rawMax !== undefined && rawMin > rawMax) {
    const tmp = rawMin;
    rawMin = rawMax;
    rawMax = tmp;
  }
  const min = rawMin !== undefined
    ? Math.min(rawMin, value)
    : (value < 0 ? Math.min(0, value * 2) : 0);
  let max = rawMax !== undefined
    ? Math.max(rawMax, value)
    : Math.max(100, value * 2);
  if (max <= min) {
    max = min + step;
  }
  return { value, min, max, step };
}

/**
 * Accessible, zero-CSS-dependency parametric slider panel bound to `useCadParameters`.
 */
export const CadParameterPanel: React.NamedExoticComponent<CadParameterPanelProps> = /*#__PURE__*/ React.memo(
  function CadParameterPanel({
    parameters,
    title = 'Parameters',
    disabled = false,
    className,
    style,
  }: CadParameterPanelProps): React.ReactElement | null {
    if (parameters.entries.length === 0) return null;

    return (
      <aside
        className={className}
        data-testid="cad-parameter-panel"
        aria-label={title}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          padding: 12,
          borderRadius: 10,
          border: '1px solid rgba(148, 163, 184, 0.25)',
          background: 'rgba(15, 23, 42, 0.92)',
          color: '#f8fafc',
          fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
          fontSize: 12,
          ...style,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <strong style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.02em' }}>
            {title} ({parameters.entries.length})
          </strong>
          {parameters.hasChanges && (
            <button
              type="button"
              data-testid="cad-param-reset-all"
              disabled={disabled}
              onClick={parameters.resetAll}
              style={{
                padding: '2px 8px',
                fontSize: 11,
                fontWeight: 600,
                borderRadius: 5,
                border: '1px solid rgba(56, 189, 248, 0.45)',
                background: 'rgba(56, 189, 248, 0.14)',
                color: '#7dd3fc',
                cursor: disabled ? 'not-allowed' : 'pointer',
              }}
            >
              Reset All
            </button>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
          {parameters.entries.map(entry => {
            const { value, min, max, step } = resolveSliderRange(entry);
            return (
              <label
                key={entry.name}
                data-cad-parameter={entry.name}
                data-dirty={entry.dirty ? 'true' : 'false'}
                style={{ display: 'flex', flexDirection: 'column', gap: 4 }}
              >
                <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, color: '#e2e8f0' }}>
                    <span>{entry.label}</span>
                    {entry.dirty && (
                      <span
                        style={{
                          fontSize: 9.5,
                          fontWeight: 700,
                          padding: '1px 5px',
                          borderRadius: 4,
                          background: 'rgba(245, 158, 11, 0.2)',
                          color: '#fcd34d',
                        }}
                      >
                        modified
                      </span>
                    )}
                  </span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <output
                      data-cad-parameter-value={entry.name}
                      style={{
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                        fontWeight: 700,
                        color: '#38bdf8',
                      }}
                    >
                      {formatParamDisplay(entry)}
                    </output>
                    {entry.dirty && (
                      <button
                        type="button"
                        aria-label={`Reset ${entry.label}`}
                        disabled={disabled}
                        onClick={() => parameters.reset(entry.name)}
                        style={{
                          padding: '0 5px',
                          fontSize: 10,
                          borderRadius: 4,
                          border: '1px solid rgba(148, 163, 184, 0.35)',
                          background: 'transparent',
                          color: '#cbd5e1',
                          cursor: disabled ? 'not-allowed' : 'pointer',
                        }}
                      >
                        ↺
                      </button>
                    )}
                  </span>
                </span>
                <input
                  type="range"
                  aria-label={`Adjust ${entry.label}`}
                  min={min}
                  max={max}
                  step={step}
                  value={value}
                  disabled={disabled}
                  onChange={event => {
                    const next = Number(event.currentTarget.value);
                    if (Number.isFinite(next)) {
                      parameters.set(entry.name, next);
                    }
                  }}
                  onKeyDown={event => event.stopPropagation()}
                  style={{ width: '100%', accentColor: '#38bdf8', cursor: disabled ? 'not-allowed' : 'pointer' }}
                />
              </label>
            );
          })}
        </div>
      </aside>
    );
  },
);
