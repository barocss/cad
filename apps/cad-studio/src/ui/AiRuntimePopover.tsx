// Compact AI Runtime status pill & 3-mode settings popover (Instant Trial / BYOK / Local MCP / Offline) (#929).
import { useEffect, useRef, useState } from 'react';
import {
  BYOK_PROVIDERS,
  byokProviderInfo,
  type AiRuntimePreference,
  type ByokProvider,
  type ResolvedAiRuntime,
  type StoredAiRuntimeSettings,
} from '../chat/aiRuntime';
import { START_CHAT_COMMAND } from '../chat/client';
import { AiModelRouterSection } from './AiModelRouterSection';
import { Icon } from './atoms';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import './quickstart.css';

import { NativeSelect } from '@/components/ui/native-select';

import { ToolIconButton } from '@/components/ui/tool-button';
export interface AiRuntimePopoverProps {
  settings: StoredAiRuntimeSettings;
  resolved: ResolvedAiRuntime;
  probingLocal?: boolean;
  /** Render popover aligned right (Chat header) or above (Quickstart overlay). */
  placement?: 'below-right' | 'above-right';
  /** Compact header mode (used inside the narrow Chat header) so the badge shows `shortLabel` without ellipsis clipping. */
  compact?: boolean;
  /** Optional controlled open signal (e.g. triggered from Chat setup button). */
  open?: boolean;
  onOpenChange?(open: boolean): void;
  onUpdateSettings(next: StoredAiRuntimeSettings): void;
  onRefreshLocal(): void;
}

const MODE_OPTIONS: readonly { id: AiRuntimePreference; label: string; hint: string }[] = [
  { id: 'auto', label: 'Auto', hint: 'Local MCP → BYOK → Cloud Trial' },
  { id: 'trial', label: 'Trial', hint: 'Hosted zero-setup turns' },
  { id: 'byok', label: 'BYOK', hint: 'Your browser API key' },
  { id: 'local-mcp', label: 'Local MCP', hint: 'Local chat server / CLI' },
  { id: 'offline', label: 'Offline', hint: 'Manual CAD only' },
];

export function AiRuntimePopover({
  settings,
  resolved,
  probingLocal = false,
  placement = 'below-right',
  compact = false,
  open: controlledOpen,
  onOpenChange,
  onUpdateSettings,
  onRefreshLocal,
}: AiRuntimePopoverProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const isOpen = controlledOpen !== undefined ? controlledOpen : internalOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [isOpen]);

  const providerInfo = byokProviderInfo(settings.byok.provider);

  const setPreference = (preference: AiRuntimePreference) => {
    onUpdateSettings({ ...settings, preference });
  };

  const patchByok = (patch: Partial<StoredAiRuntimeSettings['byok']>) => {
    onUpdateSettings({
      ...settings,
      byok: { ...settings.byok, ...patch },
    });
  };

  const handleProviderChange = (provider: ByokProvider) => {
    onUpdateSettings({
      ...settings,
      preference: settings.preference === 'offline' ? 'byok' : settings.preference,
      byok: {
        ...settings.byok,
        provider,
        model: undefined,
        baseUrl: provider === 'openai-compatible' ? (settings.byok.baseUrl ?? byokProviderInfo(provider).defaultBaseUrl) : undefined,
      },
    });
  };

  return (
    <div className="ai-runtime-root" ref={rootRef}>
      <button
        type="button"
        className={`ai-runtime-pill tone-${resolved.badgeTone}`}
        aria-label={`AI Runtime: ${resolved.label}`}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        title={`AI Runtime: ${resolved.label} — click to switch Trial, BYOK, or Local MCP`}
        onClick={() => setOpen(!isOpen)}
      >
        <span className={`ai-runtime-dot tone-${resolved.badgeTone}`} aria-hidden="true" />
        <span className="ai-runtime-label">{!compact && resolved.mode === 'local-mcp' && resolved.enabled ? 'Local MCP Connected' : resolved.shortLabel}</span>
        <Icon name={isOpen ? 'expand_less' : 'expand_more'} small />
      </button>

      {isOpen && (
        <div
          className={`card ai-runtime-popover placement-${placement}`}
          role="dialog"
          aria-label="AI Runtime settings"
          onKeyDown={e => e.stopPropagation()}
        >
          <div className="ai-runtime-head">
            <div>
              <div className="ai-runtime-title">AI Runtime</div>
              <div className="muted small">{resolved.label}{resolved.model ? ` · ${resolved.model}` : ''}</div>
            </div>
            <ToolIconButton type="button" size="tiny" aria-label="Close AI runtime settings" onClick={() => setOpen(false)}>
              <Icon name="close" small />
            </ToolIconButton>
          </div>

          <div className="ai-runtime-modes" role="radiogroup" aria-label="AI Runtime mode">
            {MODE_OPTIONS.map(opt => (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={settings.preference === opt.id}
                className={'ai-runtime-mode-btn' + (settings.preference === opt.id ? ' active' : '')}
                title={opt.hint}
                onClick={() => setPreference(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="ai-runtime-section">
            <div className="ai-runtime-section-head">
              <span>Bring Your Own Key (BYOK)</span>
              <span className="muted small">Browser-direct · zero CLI</span>
            </div>
            <div className="ai-runtime-row">
              <label className="sr" htmlFor="byok-provider">Provider</label>
              <NativeSelect
                id="byok-provider"
                className="ai-runtime-select"
                aria-label="BYOK provider"
                value={settings.byok.provider}
                onChange={e => handleProviderChange(e.currentTarget.value as ByokProvider)}
              >
                {BYOK_PROVIDERS.map(p => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </NativeSelect>
            </div>
            <div className="ai-runtime-row">
              <Input
                type={showKey ? 'text' : 'password'}
                aria-label="BYOK API key"
                placeholder={providerInfo.keyPlaceholder}
                value={settings.byok.apiKey}
                onChange={e => patchByok({ apiKey: e.currentTarget.value })}
                className="min-w-0 flex-1 mono"
              />
              <Button
                type="button"
                variant="ghost"
                size="xs"
                aria-label={showKey ? 'Hide API key' : 'Show API key'}
                onClick={() => setShowKey(v => !v)}
              >
                <Icon name={showKey ? 'visibility_off' : 'visibility'} small />
              </Button>
              {settings.byok.apiKey && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label="Clear API key"
                  onClick={() => patchByok({ apiKey: '' })}
                >
                  Clear
                </Button>
              )}
            </div>
            <div className="ai-runtime-row">
              <Input
                type="text"
                aria-label="BYOK model override"
                placeholder={`Model (${providerInfo.defaultModel})`}
                value={settings.byok.model ?? ''}
                onChange={e => patchByok({ model: e.currentTarget.value.trim() || undefined })}
                className="min-w-0 flex-1 mono"
              />
            </div>
            {settings.byok.provider === 'openai-compatible' && (
              <div className="ai-runtime-row">
                <Input
                  type="url"
                  aria-label="BYOK endpoint URL"
                  placeholder={providerInfo.defaultBaseUrl}
                  value={settings.byok.baseUrl ?? ''}
                  onChange={e => patchByok({ baseUrl: e.currentTarget.value.trim() || undefined })}
                  className="min-w-0 flex-1 mono"
                />
              </div>
            )}
            <div className="muted small">Stored locally in this browser only; never uploaded to BaroCSS servers.</div>
          </div>

          <AiModelRouterSection settings={settings} onUpdateSettings={onUpdateSettings} />

          <div className="ai-runtime-section">
            <div className="ai-runtime-section-head">
              <span>Instant Cloud Trial</span>
              <span className="muted small">
                {resolved.trialConfigured ? `${resolved.trialRemaining ?? 0}/${resolved.trialMax ?? 10} turns left` : 'Optional proxy'}
              </span>
            </div>
            <div className="ai-runtime-row">
              <Input
                type="url"
                aria-label="Cloud Trial proxy URL"
                placeholder="https://trial.barocss.dev/api/chat"
                value={settings.trialUrl ?? ''}
                onChange={e => onUpdateSettings({ ...settings, trialUrl: e.currentTarget.value.trim() || undefined })}
                className="min-w-0 flex-1 mono"
              />
            </div>
          </div>

          <div className="ai-runtime-section">
            <div className="ai-runtime-section-head">
              <span>Local CLI / MCP</span>
              <span className={resolved.localAvailable ? 'ai-runtime-ok small' : 'muted small'}>
                {probingLocal ? 'Checking…' : resolved.localAvailable ? 'Connected' : 'Not detected'}
              </span>
            </div>
            <div className="ai-runtime-row">
              <code className="ai-runtime-code">{START_CHAT_COMMAND}</code>
              <Button
                type="button"
                variant="outline"
                size="xs"
                aria-label="Recheck local MCP server"
                disabled={probingLocal}
                onClick={onRefreshLocal}
              >
                <Icon name="refresh" small />
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
