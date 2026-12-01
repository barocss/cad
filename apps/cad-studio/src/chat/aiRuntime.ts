// 3-mode AI runtime auto-negotiation & persistence (#929):
//   1. Local CLI / MCP Auto-Detect (`local-mcp`) — seamlessly detects running local `chatServer` / `cad-mcp.mjs`
//      and displays a `Local MCP Connected` badge, preserving 100% of local power-user workflows.
//   2. BYOK (Bring Your Own Key) (`byok`) — in-browser provider/key settings for Anthropic, Google Gemini,
//      OpenAI, and OpenAI-compatible endpoints (zero CLI/terminal required).
//   3. Instant Cloud Trial (`trial`) — zero-setup free trial turns via a hosted Direct AI SDK proxy endpoint.
//   4. Offline Manual CAD (`offline`) — full manual CAD modeling with zero AI dependency.
import type { ChatStatus } from './client';

export type AiRuntimeMode = 'trial' | 'byok' | 'local-mcp' | 'offline';
export type AiRuntimePreference = 'auto' | AiRuntimeMode;
export type ByokProvider = 'anthropic' | 'google' | 'openai' | 'openai-compatible';

export interface ByokConfig {
  provider: ByokProvider;
  apiKey: string;
  model?: string;
  baseUrl?: string;
}

export interface StoredAiRuntimeSettings {
  preference: AiRuntimePreference;
  byok: ByokConfig;
  trialUrl?: string;
}

export interface TrialRuntimeConfig {
  endpointUrl: string;
  maxTurns: number;
  usedTurns: number;
}

export interface ResolvedAiRuntime {
  mode: AiRuntimeMode;
  preference: AiRuntimePreference;
  enabled: boolean;
  label: string;
  shortLabel: string;
  badgeTone: 'ok' | 'accent' | 'info' | 'muted';
  model?: string;
  provider?: ByokProvider;
  via?: string;
  reason?: string;
  trialRemaining?: number;
  trialMax?: number;
  trialEndpoint?: string;
  localAvailable: boolean;
  byokConfigured: boolean;
  trialConfigured: boolean;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export const AI_RUNTIME_STORAGE_KEY = 'studio.aiRuntime';
export const TRIAL_USAGE_STORAGE_KEY = 'studio.aiTrialTurns';
export const DEFAULT_TRIAL_MAX_TURNS = 10;

export const BYOK_PROVIDERS: readonly { id: ByokProvider; label: string; defaultModel: string; defaultBaseUrl: string; keyPlaceholder: string }[] = [
  {
    id: 'anthropic',
    label: 'Anthropic',
    defaultModel: 'claude-sonnet-4-5',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    keyPlaceholder: 'sk-ant-…',
  },
  {
    id: 'google',
    label: 'Google Gemini',
    defaultModel: 'gemini-2.5-pro',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    keyPlaceholder: 'AIza…',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    defaultModel: 'gpt-4.1',
    defaultBaseUrl: 'https://api.openai.com/v1',
    keyPlaceholder: 'sk-…',
  },
  {
    id: 'openai-compatible',
    label: 'OpenAI-compatible',
    defaultModel: 'local-model',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    keyPlaceholder: 'Optional API key',
  },
];

export function byokProviderInfo(provider: ByokProvider) {
  return BYOK_PROVIDERS.find(entry => entry.id === provider) ?? BYOK_PROVIDERS[0];
}

export function defaultAiRuntimeSettings(): StoredAiRuntimeSettings {
  return {
    preference: 'auto',
    byok: {
      provider: 'anthropic',
      apiKey: '',
    },
  };
}

function browserStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
}

function isByokProvider(value: unknown): value is ByokProvider {
  return value === 'anthropic' || value === 'google' || value === 'openai' || value === 'openai-compatible';
}

function isRuntimePreference(value: unknown): value is AiRuntimePreference {
  return value === 'auto' || value === 'trial' || value === 'byok' || value === 'local-mcp' || value === 'offline';
}

/** Reads persisted AI runtime settings safely (never throws in SSR or private browsing). */
export function readAiRuntimeSettings(storage?: StorageLike | null): StoredAiRuntimeSettings {
  const fallback = defaultAiRuntimeSettings();
  const store = browserStorage(storage);
  if (!store) return fallback;
  try {
    const raw = store.getItem(AI_RUNTIME_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const byokRaw = parsed && typeof parsed.byok === 'object' && parsed.byok ? parsed.byok as Record<string, unknown> : {};
    const provider = isByokProvider(byokRaw.provider) ? byokRaw.provider : fallback.byok.provider;
    return {
      preference: isRuntimePreference(parsed.preference) ? parsed.preference : 'auto',
      byok: {
        provider,
        apiKey: typeof byokRaw.apiKey === 'string' ? byokRaw.apiKey : '',
        ...(typeof byokRaw.model === 'string' && byokRaw.model.trim() ? { model: byokRaw.model.trim() } : {}),
        ...(typeof byokRaw.baseUrl === 'string' && byokRaw.baseUrl.trim() ? { baseUrl: byokRaw.baseUrl.trim() } : {}),
      },
      ...(typeof parsed.trialUrl === 'string' && parsed.trialUrl.trim() ? { trialUrl: parsed.trialUrl.trim() } : {}),
    };
  } catch {
    return fallback;
  }
}

/** Persists AI runtime settings to localStorage (or injected StorageLike). */
export function writeAiRuntimeSettings(settings: StoredAiRuntimeSettings, storage?: StorageLike | null): boolean {
  const store = browserStorage(storage);
  if (!store) return false;
  try {
    store.setItem(AI_RUNTIME_STORAGE_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

/** Reads the hosted Instant Cloud Trial proxy URL configured by build env or host global. */
export function readDefaultTrialUrl(): string {
  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const fromEnv = typeof metaEnv?.VITE_BAROCSS_TRIAL_URL === 'string' ? metaEnv.VITE_BAROCSS_TRIAL_URL.trim() : '';
  if (fromEnv) return fromEnv;
  const hostGlobal = (globalThis as { __BAROCSS_TRIAL_URL__?: unknown }).__BAROCSS_TRIAL_URL__;
  return typeof hostGlobal === 'string' ? hostGlobal.trim() : '';
}

export function readTrialUsedTurns(storage?: StorageLike | null): number {
  const store = browserStorage(storage);
  if (!store) return 0;
  try {
    const raw = Number(store.getItem(TRIAL_USAGE_STORAGE_KEY) ?? '0');
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  } catch {
    return 0;
  }
}

export function recordTrialTurnUsed(storage?: StorageLike | null): number {
  const next = readTrialUsedTurns(storage) + 1;
  const store = browserStorage(storage);
  if (store) {
    try { store.setItem(TRIAL_USAGE_STORAGE_KEY, String(next)); } catch { /* private mode */ }
  }
  return next;
}

export function effectiveTrialEndpoint(settings: StoredAiRuntimeSettings, defaultTrialUrl = readDefaultTrialUrl()): string {
  return (settings.trialUrl?.trim() || defaultTrialUrl.trim()).replace(/\/+$/, '');
}

export function isByokConfigured(byok: ByokConfig): boolean {
  if (byok.apiKey.trim().length > 0) return true;
  return byok.provider === 'openai-compatible' && !!byok.baseUrl?.trim();
}

export function effectiveByokModel(byok: ByokConfig): string {
  return byok.model?.trim() || byokProviderInfo(byok.provider).defaultModel;
}

export function effectiveByokBaseUrl(byok: ByokConfig): string {
  return (byok.baseUrl?.trim() || byokProviderInfo(byok.provider).defaultBaseUrl).replace(/\/+$/, '');
}

/**
 * Pure 3-mode AI runtime negotiator (#929).
 *
 * Auto-negotiation priority:
 *   1. Local CLI / MCP server (`local-mcp`) when running & enabled — preserves 100% of power-user workflows.
 *   2. BYOK (`byok`) when the user has configured an in-browser provider key / compatible endpoint.
 *   3. Instant Cloud Trial (`trial`) when a hosted proxy endpoint is configured and trial turns remain.
 *   4. Offline Manual CAD (`offline`) — manual CAD remains 100% functional without any CLI or API key.
 */
export function negotiateAiRuntime(input: {
  settings: StoredAiRuntimeSettings;
  localStatus: ChatStatus | null;
  defaultTrialUrl?: string;
  trialUsedTurns?: number;
  trialMaxTurns?: number;
}): ResolvedAiRuntime {
  const { settings, localStatus } = input;
  const trialEndpoint = effectiveTrialEndpoint(settings, input.defaultTrialUrl ?? readDefaultTrialUrl());
  const trialMax = input.trialMaxTurns ?? DEFAULT_TRIAL_MAX_TURNS;
  const trialUsed = Math.max(0, input.trialUsedTurns ?? 0);
  const trialRemaining = Math.max(0, trialMax - trialUsed);

  const localAvailable = !!localStatus?.enabled;
  const byokConfigured = isByokConfigured(settings.byok);
  const trialConfigured = trialEndpoint.length > 0;
  const trialAvailable = trialConfigured && trialRemaining > 0;

  const baseFlags = {
    preference: settings.preference,
    localAvailable,
    byokConfigured,
    trialConfigured,
    ...(trialConfigured ? { trialEndpoint, trialRemaining, trialMax } : {}),
  };

  const makeLocal = (): ResolvedAiRuntime => localAvailable
    ? {
        ...baseFlags,
        mode: 'local-mcp',
        enabled: true,
        label: 'Local MCP Connected',
        shortLabel: 'Local MCP',
        badgeTone: 'ok',
        model: localStatus?.model,
        via: localStatus?.via ?? localStatus?.runtime ?? 'local-mcp',
      }
    : {
        ...baseFlags,
        mode: 'local-mcp',
        enabled: false,
        label: 'Local MCP Offline',
        shortLabel: 'Local MCP',
        badgeTone: 'muted',
        model: localStatus?.model,
        reason: localStatus?.reason,
      };

  const makeByok = (): ResolvedAiRuntime => {
    const info = byokProviderInfo(settings.byok.provider);
    const model = effectiveByokModel(settings.byok);
    return byokConfigured
      ? {
          ...baseFlags,
          mode: 'byok',
          enabled: true,
          label: `BYOK · ${info.label}`,
          shortLabel: info.label,
          badgeTone: 'info',
          provider: settings.byok.provider,
          model,
          via: `BYOK (${info.label})`,
        }
      : {
          ...baseFlags,
          mode: 'byok',
          enabled: false,
          label: 'BYOK · Key Needed',
          shortLabel: 'BYOK',
          badgeTone: 'muted',
          provider: settings.byok.provider,
          model,
          reason: `Add your ${info.label} API key in AI Runtime settings to enable browser-direct chat.`,
        };
  };

  const makeTrial = (): ResolvedAiRuntime => {
    if (!trialConfigured) {
      return {
        ...baseFlags,
        mode: 'trial',
        enabled: false,
        label: 'Cloud Trial Unavailable',
        shortLabel: 'Trial',
        badgeTone: 'muted',
        reason: 'No hosted Cloud Trial endpoint is configured. Switch to BYOK or Local MCP.',
      };
    }
    if (trialRemaining <= 0) {
      return {
        ...baseFlags,
        mode: 'trial',
        enabled: false,
        label: 'Cloud Trial Exhausted',
        shortLabel: 'Trial (0)',
        badgeTone: 'muted',
        reason: 'Free trial turns are used up. Add your own API key (BYOK) or connect Local MCP to continue.',
      };
    }
    return {
      ...baseFlags,
      mode: 'trial',
      enabled: true,
      label: `Instant Trial · ${trialRemaining} left`,
      shortLabel: `Trial · ${trialRemaining}`,
      badgeTone: 'accent',
      model: 'cloud-trial',
      via: 'Instant Cloud Trial',
    };
  };

  const makeOffline = (): ResolvedAiRuntime => ({
    ...baseFlags,
    mode: 'offline',
    enabled: false,
    label: 'Offline CAD',
    shortLabel: 'Offline',
    badgeTone: 'muted',
    model: localStatus?.model,
    reason: settings.preference === 'offline'
      ? 'Offline manual CAD mode is active. Switch to Trial, BYOK, or Local MCP in AI Runtime settings.'
      : localStatus?.reason,
  });

  if (settings.preference === 'local-mcp') return makeLocal();
  if (settings.preference === 'byok') return makeByok();
  if (settings.preference === 'trial') return makeTrial();
  if (settings.preference === 'offline') return makeOffline();

  // Auto-negotiation: Local MCP -> BYOK -> Instant Cloud Trial -> Offline manual CAD
  if (localAvailable) return makeLocal();
  if (byokConfigured) return makeByok();
  if (trialAvailable) return makeTrial();
  return makeOffline();
}
