import { useEffect, useState, type ReactNode } from 'react';
import { boundsOf, fmt, type StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { buildFullStudioUrl, type EmbedChrome } from '../app/embedMode';
import { QUICK_FIT_PRESETS, type QuickFitPresetId } from '../app/quickFitMode';
import { sliderBoundsForParameter } from '../app/quickstartTemplates';
import { Icon } from './atoms';

export interface QuickFitModeViewProps {
  fileName: string;
  doc: StudioDoc;
  bodies: readonly BodyResult[];
  fresh: boolean;
  busy: boolean;
  preset: QuickFitPresetId | null;
  viewport: ReactNode;
  embed?: boolean;
  embedChrome?: EmbedChrome;
  onSelectPreset(preset: Exclude<QuickFitPresetId, 'current'>): void;
  onChangeParameter(name: string, value: number): void;
  onApplyConfiguration(name: string): void;
  onReset(): void;
  onCopyShareLink(): void;
  onExportStep(): void;
  onExportStl(): void;
  onExportThreeMf(): void;
  onAskAi(prompt: string): void;
  onExitQuickFit(): void;
}

/**
 * Quick-Fit Configure View (`?mode=quickfit`, #934):
 * Absorbs `casual-studio`'s fit-to-dimensions configurator workflow into `cad-studio`
 * backed by `@barocss/cad-worker` + live WebGPU/WebGL2 viewport + AI Copilot.
 */
export function QuickFitModeView({
  fileName,
  doc,
  bodies,
  fresh,
  busy,
  preset,
  viewport,
  embed = false,
  embedChrome = 'none',
  onSelectPreset,
  onChangeParameter,
  onApplyConfiguration,
  onReset,
  onCopyShareLink,
  onExportStep,
  onExportStl,
  onExportThreeMf,
  onAskAi,
  onExitQuickFit,
}: QuickFitModeViewProps) {
  const [drafts, setDrafts] = useState<Record<string, number>>({});
  const [aiInput, setAiInput] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setDrafts({});
  }, [doc.parameters]);

  const paramEntries = Object.entries(doc.parameters).filter(([, v]) => typeof v === 'number' && Number.isFinite(v));
  const configNames = Object.keys(doc.configurations ?? {});
  const box = fresh && bodies.length ? boundsOf([...bodies]) : null;
  const dimsLabel = box
    ? [0, 1, 2].map(k => fmt(Math.round((box.max[k] - box.min[k]) * 10) / 10)).join(' × ') + ' mm'
    : busy ? 'Updating…' : 'Ready';

  const handleCopy = () => {
    onCopyShareLink();
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const openInStudioHref = embed && typeof window !== 'undefined'
    ? buildFullStudioUrl(window.location.href, preset, doc.parameters)
    : null;
  const showTopbar = !embed;
  const showSidebar = !embed || embedChrome === 'minimal';

  return (
    <div className="quickfit-shell" data-quickfit-mode data-embed-mode={embed ? embedChrome : undefined}>
      {showTopbar && (
        <header className="quickfit-topbar">
          <span className="brand">
            <Icon name="deployed_code" className="accent" />
            barocss
            <span className="quickfit-pill">Quick-Fit</span>
          </span>

          <div className="quickfit-presets" role="group" aria-label="Quick-Fit presets">
            {QUICK_FIT_PRESETS.map(item => (
              <Button
                key={item.id}
                size="sm"
                variant={preset === item.id ? 'default' : 'ghost'}
                onClick={() => onSelectPreset(item.id)}
              >
                {item.title}
              </Button>
            ))}
          </div>

          <div className="grow" />

          <div className="quickfit-actions">
            <Button size="sm" variant="ghost" onClick={onReset} title="Reset parameters">
              <Icon name="restart_alt" small /> Reset
            </Button>
            <Button size="sm" variant="outline" onClick={handleCopy} title="Copy shareable Quick-Fit URL">
              <Icon name="link" small /> {copied ? 'Copied' : 'Share'}
            </Button>
            <Button size="sm" variant="default" onClick={onExitQuickFit}>
              <Icon name="deployed_code" small /> Open Studio
            </Button>
          </div>
        </header>
      )}

      <div className="quickfit-body">
        <main className="quickfit-stage">
          {viewport}
          <div className="quickfit-readout mono">
            <span>{fileName}</span>
            <span className="muted">·</span>
            <span>{dimsLabel}</span>
          </div>
          {openInStudioHref && (
            <a
              className="quickfit-embed-open"
              href={openInStudioHref}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open in Studio ↗
            </a>
          )}
        </main>

        {showSidebar && (
        <aside className="quickfit-sidebar" aria-label="Quick-Fit parameters">
          <div className="quickfit-side-head">
            <span className="card-title">CONFIGURE</span>
            <span className="mono muted">{paramEntries.length} params</span>
          </div>

          {configNames.length > 0 && (
            <div className="quickfit-configs">
              {configNames.map(name => (
                <Button key={name} size="sm" variant="outline" onClick={() => onApplyConfiguration(name)}>
                  {name}
                </Button>
              ))}
            </div>
          )}

          <div className="quickfit-sliders">
            {paramEntries.length === 0 ? (
              <div className="empty">No named parameters on this part. Pick a preset or ask AI to add parameters.</div>
            ) : (
              paramEntries.map(([name, committed]) => {
                const current = drafts[name] ?? committed;
                const bounds = sliderBoundsForParameter(name, committed);
                const min = Math.min(bounds.min, current);
                const max = Math.max(bounds.max, current);
                return (
                  <div key={name} className="quickfit-param">
                    <div className="quickfit-param-top">
                      <span className="mono quickfit-param-name">{name}</span>
                      <div className="quickfit-param-num">
                        <Input
                          type="number"
                          step={bounds.step}
                          aria-label={`${name} value`}
                          value={String(Number(current.toFixed(2)))}
                          disabled={busy}
                          onChange={event => {
                            const next = Number(event.currentTarget.value);
                            if (!Number.isFinite(next)) return;
                            setDrafts(prev => ({ ...prev, [name]: next }));
                            onChangeParameter(name, next);
                          }}
                        />
                        <span className="muted mono">mm</span>
                      </div>
                    </div>
                    <input
                      type="range"
                      aria-label={`Adjust ${name}`}
                      min={min}
                      max={max}
                      step={bounds.step}
                      value={current}
                      disabled={busy}
                      onChange={event => {
                        const next = Number(event.currentTarget.value);
                        if (!Number.isFinite(next)) return;
                        setDrafts(prev => ({ ...prev, [name]: next }));
                        onChangeParameter(name, next);
                      }}
                    />
                  </div>
                );
              })
            )}
          </div>

          <div className="quickfit-footer">
            <div className="quickfit-export-row">
              <Button size="sm" variant="default" onClick={onExportStep}>STEP</Button>
              <Button size="sm" variant="outline" onClick={onExportThreeMf}>3MF</Button>
              <Button size="sm" variant="outline" onClick={onExportStl}>STL</Button>
            </div>

            <form
              className="quickfit-ai-form"
              onSubmit={event => {
                event.preventDefault();
                const trimmed = aiInput.trim();
                if (!trimmed) return;
                setAiInput('');
                onAskAi(trimmed);
              }}
            >
              <Input
                aria-label="Ask AI to customize"
                placeholder="Ask AI to customize…"
                value={aiInput}
                onChange={event => setAiInput(event.currentTarget.value)}
              />
              <Button type="submit" size="sm" variant="outline" aria-label="Send to AI">
                <Icon name="chat" small />
              </Button>
            </form>
          </div>
        </aside>
        )}
      </div>
    </div>
  );
}
