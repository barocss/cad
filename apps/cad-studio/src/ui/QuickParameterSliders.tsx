// Auto-surfaced floating canvas parameter sliders (#929):
// Appears over the live WebGPU viewport whenever a Quickstart parametric template or an AI turn
// introduces top-level document parameters, enabling immediate tactile adjustment.
import { useEffect, useState } from 'react';
import { sliderBoundsForParameter } from '../app/quickstartTemplates';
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

  const visible = surfacedNames
    .filter(name => typeof parameters[name] === 'number' && Number.isFinite(parameters[name]))
    .slice(0, MAX_SLIDERS);

  // Clear local slider drafts whenever the committed document parameters change externally.
  useEffect(() => {
    setDrafts({});
  }, [parameters]);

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
            const bounds = sliderBoundsForParameter(name, committed);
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
                  disabled={busy}
                  onChange={e => {
                    const next = Number(e.currentTarget.value);
                    if (!Number.isFinite(next)) return;
                    setDrafts(d => ({ ...d, [name]: next }));
                    onChangeParameter(name, next);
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
