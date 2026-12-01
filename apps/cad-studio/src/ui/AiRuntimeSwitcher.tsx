// 3-mode AI Runtime Switcher (Instant Trial / BYOK / Local MCP) for Studio Chat (#929).
// Renders either as a compact status pill + popover in the Chat header (`variant="pill"`)
// or as an inline guided setup card when no runtime is active yet (`variant="card"`).
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { START_CHAT_COMMAND, type ChatStatus } from '../chat/client';
import {
  BYOK_PROVIDERS,
  byokProviderSpec,
  maskApiKey,
  type AiRuntimeMode,
  type AiRuntimePreference,
  type ByokConfig,
  type ByokProvider,
  type ResolvedAiRuntime,
} from '../chat/runtimeConfig';
import { Icon } from './atoms';

export interface AiRuntimeSwitcherProps {
  variant: 'pill' | 'card';
  status: ChatStatus | null;
  preference: AiRuntimePreference;
  resolved: ResolvedAiRuntime;
  refreshing?: boolean;
  disabled?: boolean;
  defaultOpen?: boolean;
  onSelectMode(mode: AiRuntimeMode): void;
  onUpdateByok(patch: Partial<ByokConfig>): void;
  onClearKey(): void;
  onRefreshStatus(): void;
}

const MODE_TABS: readonly { id: AiRuntimeMode; label: string; title: string }[] = [
  { id: 'trial', label: 'Trial', title: 'Server-managed Instant Trial runtime' },
  { id: 'byok', label: 'BYOK', title: 'Bring Your Own API Key (Anthropic, Gemini, OpenAI, or Local endpoint)' },
  { id: 'local', label: 'Local MCP', title: 'Local Claude CLI + stdio MCP server' },
];

function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(() => true, () => false);
  }
  return Promise.resolve(false);
}

interface SwitcherBodyProps {
  status: ChatStatus | null;
  preference: AiRuntimePreference;
  resolved: ResolvedAiRuntime;
  refreshing?: boolean;
  disabled?: boolean;
  onSelectMode(mode: AiRuntimeMode): void;
  onUpdateByok(patch: Partial<ByokConfig>): void;
  onClearKey(): void;
  onRefreshStatus(): void;
}

function AiRuntimeSwitcherBody({
  status,
  preference,
  resolved,
  refreshing = false,
  disabled = false,
  onSelectMode,
  onUpdateByok,
  onClearKey,
  onRefreshStatus,
}: SwitcherBodyProps) {
  const [revealKey, setRevealKey] = useState(false);
  const [copied, setCopied] = useState(false);
  const keyInputId = useId();
  const providerId = useId();
  const modelId = useId();
  const baseUrlId = useId();
  const activeMode = resolved.mode;
  const spec = byokProviderSpec(preference.byok.provider);
  const modelInPreset = spec.models.includes(preference.byok.model);

  const handleProviderChange = (provider: ByokProvider) => {
    const nextSpec = byokProviderSpec(provider);
    onUpdateByok({
      provider,
      model: nextSpec.defaultModel,
      baseUrl: nextSpec.defaultBaseUrl ?? '',
    });
  };

  const handleCopyCommand = () => {
    void copyText(START_CHAT_COMMAND).then(ok => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div className="runtime-switcher-body">
      <div className="runtime-mode-tabs" role="tablist" aria-label="AI runtime mode">
        {MODE_TABS.map(tab => {
          const selected = activeMode === tab.id;
          const tabReady = tab.id === 'trial'
            ? resolved.trialAvailable
            : tab.id === 'byok'
              ? resolved.byokReady && resolved.serverReachable
              : resolved.localMcpConnected;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              title={tab.title}
              disabled={disabled}
              className={'runtime-mode-tab' + (selected ? ' active' : '')}
              data-runtime-tab={tab.id}
              onClick={() => onSelectMode(tab.id)}
            >
              <span className={'runtime-dot ' + (tabReady ? 'ready' : 'idle')} aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {activeMode === 'trial' && (
        <div className="runtime-pane" data-runtime-pane="trial">
          {resolved.trialAvailable ? (
            <div className="runtime-status-row ready">
              <Icon name="check_circle" small />
              <span>Instant Trial active · <code className="mono">{resolved.activeModel}</code></span>
            </div>
          ) : (
            <div className="runtime-pane-copy">
              <b>Instant Trial is not configured on this server.</b>
              <span className="muted">
                {resolved.localMcpConnected
                  ? 'Local MCP is already running — switch to Local MCP, or bring your own API key in BYOK.'
                  : 'Switch to BYOK to paste an Anthropic, Gemini, or OpenAI key with zero CLI setup.'}
              </span>
              <div className="runtime-pane-actions">
                <Button type="button" size="xs" variant="default" disabled={disabled} onClick={() => onSelectMode('byok')}>
                  Use BYOK key
                </Button>
                <Button type="button" size="xs" variant="outline" disabled={disabled} onClick={() => onSelectMode('local')}>
                  {resolved.localMcpConnected ? 'Use Local MCP' : 'Local MCP setup'}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {activeMode === 'byok' && (
        <div className="runtime-pane" data-runtime-pane="byok">
          <div className="runtime-field">
            <label htmlFor={providerId}>Provider</label>
            <select
              id={providerId}
              className="runtime-select"
              aria-label="BYOK provider"
              value={preference.byok.provider}
              disabled={disabled}
              onChange={e => handleProviderChange(e.currentTarget.value as ByokProvider)}
            >
              {BYOK_PROVIDERS.map(provider => (
                <option key={provider.id} value={provider.id}>{provider.label}</option>
              ))}
            </select>
          </div>

          <div className="runtime-field">
            <label htmlFor={modelId}>Model</label>
            {preference.byok.provider === 'openai-compatible' ? (
              <Input
                id={modelId}
                aria-label="BYOK model"
                value={preference.byok.model}
                placeholder={spec.defaultModel}
                disabled={disabled}
                onChange={e => onUpdateByok({ model: e.currentTarget.value })}
                onKeyDown={e => e.stopPropagation()}
              />
            ) : (
              <select
                id={modelId}
                className="runtime-select"
                aria-label="BYOK model"
                value={modelInPreset ? preference.byok.model : spec.defaultModel}
                disabled={disabled}
                onChange={e => onUpdateByok({ model: e.currentTarget.value })}
              >
                {spec.models.map(model => (
                  <option key={model} value={model}>{model}</option>
                ))}
              </select>
            )}
          </div>

          {preference.byok.provider === 'openai-compatible' && (
            <div className="runtime-field">
              <label htmlFor={baseUrlId}>Endpoint URL</label>
              <Input
                id={baseUrlId}
                aria-label="BYOK endpoint URL"
                value={preference.byok.baseUrl ?? spec.defaultBaseUrl ?? ''}
                placeholder={spec.defaultBaseUrl}
                disabled={disabled}
                onChange={e => onUpdateByok({ baseUrl: e.currentTarget.value })}
                onKeyDown={e => e.stopPropagation()}
              />
            </div>
          )}

          <div className="runtime-field">
            <label htmlFor={keyInputId}>
              API Key
              {preference.byok.apiKey.trim() && (
                <span className="muted mono runtime-key-mask">{maskApiKey(preference.byok.apiKey)}</span>
              )}
            </label>
            <div className="runtime-key-row">
              <Input
                id={keyInputId}
                type={revealKey ? 'text' : 'password'}
                aria-label="API key"
                autoComplete="off"
                spellCheck={false}
                value={preference.byok.apiKey}
                placeholder={spec.keyPlaceholder}
                disabled={disabled}
                onChange={e => onUpdateByok({ apiKey: e.currentTarget.value })}
                onKeyDown={e => e.stopPropagation()}
              />
              <button
                type="button"
                className="tool small"
                aria-label={revealKey ? 'Hide API key' : 'Show API key'}
                title={revealKey ? 'Hide API key' : 'Show API key'}
                disabled={disabled}
                onClick={() => setRevealKey(v => !v)}
              >
                <Icon name={revealKey ? 'visibility_off' : 'visibility'} small />
              </button>
              {preference.byok.apiKey.trim() && (
                <button
                  type="button"
                  className="tool small"
                  aria-label="Clear API key"
                  title="Clear saved API key"
                  disabled={disabled}
                  onClick={onClearKey}
                >
                  <Icon name="delete" small />
                </button>
              )}
            </div>
          </div>

          <label className="runtime-persist-toggle">
            <input
              type="checkbox"
              checked={preference.byok.persistLocal}
              disabled={disabled}
              onChange={e => onUpdateByok({ persistLocal: e.currentTarget.checked })}
            />
            <span>Remember key in this browser (localStorage)</span>
          </label>

          <div className="runtime-security-note muted">
            <Icon name="lock" small />
            <span>
              {preference.byok.persistLocal
                ? 'Stored in browser localStorage. Sent only to same-origin Studio turns and never logged.'
                : 'Kept in sessionStorage only (cleared when this tab closes). Never logged.'}
            </span>
          </div>

          {!resolved.serverReachable && resolved.byokReady && (
            <div className="runtime-status-row warn">
              <Icon name="warning" small />
              <span>Key ready, waiting for local Studio backend.</span>
              <button
                type="button"
                className="tool tiny"
                aria-label="Check connection"
                title="Check chat backend connection"
                disabled={refreshing}
                onClick={onRefreshStatus}
              >
                <Icon name="refresh" small />
              </button>
            </div>
          )}
        </div>
      )}

      {activeMode === 'local' && (
        <div className="runtime-pane" data-runtime-pane="local">
          {resolved.localMcpConnected ? (
            <div className="runtime-status-row ready">
              <Icon name="check_circle" small />
              <span>Local MCP Connected{status?.via ? ` · ${status.via}` : ''}</span>
            </div>
          ) : (
            <div className="runtime-pane-copy">
              <b>Chat is off.</b>
              {status?.reason ? (
                <span>{status.reason}</span>
              ) : (
                <>
                  <span>Start the local Chat server from a terminal, or switch to BYOK above.</span>
                  <div className="runtime-cmd-row">
                    <code>{START_CHAT_COMMAND}</code>
                    <button
                      type="button"
                      className="tool tiny"
                      aria-label={copied ? 'Copied command' : 'Copy start command'}
                      title={copied ? 'Copied!' : 'Copy start command'}
                      onClick={handleCopyCommand}
                    >
                      <Icon name={copied ? 'check' : 'file_copy'} small />
                    </button>
                  </div>
                </>
              )}
              <div className="runtime-pane-actions">
                <Button type="button" size="xs" variant="default" disabled={disabled} onClick={() => onSelectMode('byok')}>
                  Use BYOK key
                </Button>
                <Button type="button" size="xs" variant="outline" disabled={refreshing} onClick={onRefreshStatus}>
                  <Icon name="refresh" small />
                  <span>{refreshing ? 'Checking…' : 'Retry'}</span>
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function AiRuntimeSwitcher(props: AiRuntimeSwitcherProps) {
  const { variant, resolved, disabled = false, defaultOpen = false } = props;
  const [open, setOpen] = useState(defaultOpen);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (variant !== 'pill' || !open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !anchorRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [variant, open]);

  const onPopoverKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    }
  };

  if (variant === 'card') {
    return (
      <div
        className="chat-setup runtime-switcher runtime-switcher-card"
        role="note"
        aria-label="AI runtime setup"
        data-runtime-mode={resolved.mode}
        data-runtime-state={resolved.state}
      >
        <div className="runtime-card-head">
          <span className={'runtime-dot ' + resolved.state} aria-hidden="true" />
          <span className="runtime-card-title">AI Runtime</span>
          <span className="muted runtime-card-badge">{resolved.badgeLabel}</span>
        </div>
        <AiRuntimeSwitcherBody {...props} />
      </div>
    );
  }

  return (
    <span ref={anchorRef} className="runtime-switcher runtime-switcher-anchor">
      <button
        ref={triggerRef}
        type="button"
        className={'runtime-pill ' + resolved.state + (open ? ' open' : '')}
        aria-label={`AI runtime: ${resolved.badgeLabel}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-runtime-mode={resolved.mode}
        data-runtime-state={resolved.state}
        title={resolved.hint ?? `${resolved.badgeLabel}${resolved.activeModel ? ` · ${resolved.activeModel}` : ''}`}
        disabled={disabled}
        onClick={() => setOpen(v => !v)}
      >
        <span className={'runtime-dot ' + resolved.state} aria-hidden="true" />
        <span className="runtime-pill-label">{resolved.badgeLabel}</span>
        <Icon name={open ? 'expand_less' : 'expand_more'} small />
      </button>
      {open && (
        <div
          className="card runtime-switcher-popover"
          role="dialog"
          aria-label="AI runtime settings"
          onKeyDown={onPopoverKeyDown}
        >
          <div className="runtime-popover-head">
            <span className="card-title">AI RUNTIME</span>
            <button
              type="button"
              className="tool tiny"
              aria-label="Close AI runtime settings"
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus({ preventScroll: true });
              }}
            >
              <Icon name="close" small />
            </button>
          </div>
          <AiRuntimeSwitcherBody {...props} />
        </div>
      )}
    </span>
  );
}
