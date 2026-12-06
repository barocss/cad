import { useEffect, useRef, useState, type ReactNode } from 'react';
import { boundsOf, fmt, type StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { buildFullStudioUrl, type EmbedChrome } from '../app/embedMode';
import { isNamedQuickFitPreset, QUICK_FIT_PRESETS, type QuickFitPresetId } from '../app/quickFitMode';
import { sliderBoundsForParameter, type ParameterSliderBounds } from '../app/quickstartTemplates';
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
  onCopyShareLink(): boolean | void;
  onExportStep(): void;
  onExportStl(): void;
  onExportThreeMf(): void;
  onExportBcad?: () => void;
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
  onExportBcad,
  onAskAi,
  onExitQuickFit,
}: QuickFitModeViewProps) {
  const [drafts, setDrafts] = useState<Record<string, number>>({});
  const [lockedBounds, setLockedBounds] = useState<Record<string, ParameterSliderBounds>>({});
  const [aiInput, setAiInput] = useState('');
  const [copied, setCopied] = useState(false);
  const draggingNameRef = useRef<string | null>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const pendingCommitRef = useRef<{ name: string; value: number } | null>(null);

  const paramEntries = Object.entries(doc.parameters).filter(([, v]) => typeof v === 'number' && Number.isFinite(v));

  useEffect(() => {
    setLockedBounds(prev => {
      let changed = false;
      const next = { ...prev };
      for (const [name, val] of paramEntries) {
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
  }, [doc.parameters]);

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
  }, [doc.parameters]);

  useEffect(() => {
    if (busy) return;
    const pending = pendingCommitRef.current;
    if (!pending || draggingNameRef.current === pending.name) return;
    pendingCommitRef.current = null;
    if (doc.parameters[pending.name] !== pending.value) {
      onChangeParameter(pending.name, pending.value);
    }
  }, [busy, doc.parameters, onChangeParameter]);

  const flushCommit = (name: string, value: number) => {
    if (busyRef.current) {
      pendingCommitRef.current = { name, value };
      return;
    }
    pendingCommitRef.current = null;
    if (doc.parameters[name] !== value) {
      onChangeParameter(name, value);
    }
  };

  useEffect(() => {
    setCopied(false);
    setLockedBounds({});
  }, [preset]);

  const configNames = Object.keys(doc.configurations ?? {});
  const box = fresh && bodies.length ? boundsOf([...bodies]) : null;
  const dimsLabel = box
    ? [0, 1, 2].map(k => fmt(Math.round((box.max[k] - box.min[k]) * 10) / 10)).join(' × ') + ' mm'
    : busy ? 'Updating…' : 'Ready';

  const canShare = isNamedQuickFitPreset(preset);
  const handleCopy = () => {
    const result = onCopyShareLink();
    if (!canShare || result === false) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const openInStudioHref = embed && typeof window !== 'undefined' && canShare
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
            {preset === 'current' && (
              <span className="quickfit-current-badge" data-quickfit-current>
                Current part
              </span>
            )}
          </div>

          <div className="grow" />

          <div className="quickfit-actions">
            <Button
              size="sm"
              variant="ghost"
              disabled={!canShare}
              onClick={onReset}
              title={canShare ? 'Reset parameters' : 'Reset available for built-in presets'}
            >
              <Icon name="restart_alt" small /> Reset
            </Button>
            <Button
              size="sm"
              variant={canShare ? 'outline' : 'ghost'}
              className={canShare ? undefined : 'quickfit-share-unavailable'}
              aria-disabled={!canShare || undefined}
              data-quickfit-share={canShare ? 'preset' : 'unavailable'}
              onClick={handleCopy}
              title={canShare ? 'Copy shareable Quick-Fit URL' : 'Preset links only — export .bcad or STEP'}
            >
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
                const bounds = lockedBounds[name] ?? sliderBoundsForParameter(name, committed);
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
                            flushCommit(name, next);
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
                      onPointerDown={() => { draggingNameRef.current = name; }}
                      onChange={event => {
                        const next = Number(event.currentTarget.value);
                        if (!Number.isFinite(next)) return;
                        setDrafts(prev => ({ ...prev, [name]: next }));
                        pendingCommitRef.current = { name, value: next };
                      }}
                      onPointerUp={event => {
                        draggingNameRef.current = null;
                        const next = Number(event.currentTarget.value);
                        if (Number.isFinite(next)) flushCommit(name, next);
                      }}
                      onTouchEnd={event => {
                        draggingNameRef.current = null;
                        const next = Number(event.currentTarget.value);
                        if (Number.isFinite(next)) flushCommit(name, next);
                      }}
                      onKeyUp={event => {
                        draggingNameRef.current = null;
                        const next = Number(event.currentTarget.value);
                        if (Number.isFinite(next)) flushCommit(name, next);
                      }}
                      onBlur={() => {
                        draggingNameRef.current = null;
                        const pending = pendingCommitRef.current;
                        if (pending && pending.name === name) flushCommit(pending.name, pending.value);
                      }}
                    />
                  </div>
                );
              })
            )}
          </div>

          <div className="quickfit-footer">
            {!canShare && (
              <div className="quickfit-handoff-note" data-quickfit-handoff-note>
                Current part · Share via .bcad or STEP
              </div>
            )}
            <div className="quickfit-export-row">
              <Button size="sm" variant="default" onClick={onExportStep}>STEP</Button>
              <Button size="sm" variant="outline" onClick={onExportThreeMf}>3MF</Button>
              <Button size="sm" variant="outline" onClick={onExportStl}>STL</Button>
              {onExportBcad && (
                <Button size="sm" variant="outline" onClick={onExportBcad} title="Download .bcad copy">
                  .bcad
                </Button>
              )}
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
