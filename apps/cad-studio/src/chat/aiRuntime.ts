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
export type ByokProvider = 'anthropic' | 'google' | 'openai' | 'openrouter' | 'openai-compatible';

export interface ByokConfig {
  provider: ByokProvider;
  apiKey: string;
  model?: string;
  baseUrl?: string;
}

export interface ModelRoutingProfile {
  /** Primary planning & complex assembly architecture model. */
  planningModel?: string;
  /** Fast interactive parametric / fillet / dimension tweak model. */
  fastEditModel?: string;
  /** Multimodal vision QA model for multi-view preview inspection. */
  visionQaModel?: string;
}

export interface StoredAiRuntimeSettings {
  preference: AiRuntimePreference;
  byok: ByokConfig;
  routing?: ModelRoutingProfile;
  trialUrl?: string;
}

export interface DiscoveredLocalModel {
  id: string;
  ownedBy?: string;
}

export interface WebGpuCapabilityReport {
  supported: boolean;
  backend: 'webgpu' | 'webgl2' | 'unavailable';
  label: string;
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

export const BYOK_PROVIDERS: readonly {
  id: ByokProvider;
  label: string;
  defaultModel: string;
  recommendedModels: readonly string[];
  defaultBaseUrl: string;
  keyPlaceholder: string;
}[] = [
  {
    id: 'anthropic',
    label: 'Anthropic',
    defaultModel: 'claude-sonnet-4-5',
    recommendedModels: ['claude-sonnet-4-5', 'claude-opus-4-6', 'claude-haiku-4-5'],
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    keyPlaceholder: 'sk-ant-…',
  },
  {
    id: 'google',
    label: 'Google Gemini',
    defaultModel: 'gemini-2.5-pro',
    recommendedModels: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    keyPlaceholder: 'AIza…',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    defaultModel: 'gpt-4.1',
    recommendedModels: ['gpt-4.1', 'o4-mini', 'gpt-4.1-mini'],
    defaultBaseUrl: 'https://api.openai.com/v1',
    keyPlaceholder: 'sk-…',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    defaultModel: 'anthropic/claude-sonnet-4.5',
    recommendedModels: ['anthropic/claude-sonnet-4.5', 'google/gemini-2.5-pro', 'openai/gpt-4.1'],
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    keyPlaceholder: 'sk-or-v1-…',
  },
  {
    id: 'openai-compatible',
    label: 'Ollama / Local OpenAI-compatible',
    defaultModel: 'qwen2.5-coder:32b',
    recommendedModels: ['qwen2.5-coder:32b', 'llama3.3:70b', 'deepseek-r1:32b'],
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    keyPlaceholder: 'Optional API key (blank for Ollama)',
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
  return (
    value === 'anthropic' ||
    value === 'google' ||
    value === 'openai' ||
    value === 'openrouter' ||
    value === 'openai-compatible'
  );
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
    const routingRaw = parsed && typeof parsed.routing === 'object' && parsed.routing ? parsed.routing as Record<string, unknown> : null;
    const routing: ModelRoutingProfile | undefined = routingRaw
      ? {
          ...(typeof routingRaw.planningModel === 'string' && routingRaw.planningModel.trim()
            ? { planningModel: routingRaw.planningModel.trim() }
            : {}),
          ...(typeof routingRaw.fastEditModel === 'string' && routingRaw.fastEditModel.trim()
            ? { fastEditModel: routingRaw.fastEditModel.trim() }
            : {}),
          ...(typeof routingRaw.visionQaModel === 'string' && routingRaw.visionQaModel.trim()
            ? { visionQaModel: routingRaw.visionQaModel.trim() }
            : {}),
        }
      : undefined;
    const provider = isByokProvider(byokRaw.provider) ? byokRaw.provider : fallback.byok.provider;
    return {
      preference: isRuntimePreference(parsed.preference) ? parsed.preference : 'auto',
      byok: {
        provider,
        apiKey: typeof byokRaw.apiKey === 'string' ? byokRaw.apiKey : '',
        ...(typeof byokRaw.model === 'string' && byokRaw.model.trim() ? { model: byokRaw.model.trim() } : {}),
        ...(typeof byokRaw.baseUrl === 'string' && byokRaw.baseUrl.trim() ? { baseUrl: byokRaw.baseUrl.trim() } : {}),
      },
      ...(routing && Object.keys(routing).length ? { routing } : {}),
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

/** Resolves the effective model ID for a given agent role (`planning`, `fastEdit`, or `visionQa`). */
export function resolveRoleModel(
  settings: StoredAiRuntimeSettings,
  role: 'planning' | 'fastEdit' | 'visionQa',
): string {
  const routing = settings.routing;
  if (role === 'planning' && routing?.planningModel?.trim()) return routing.planningModel.trim();
  if (role === 'fastEdit' && routing?.fastEditModel?.trim()) return routing.fastEditModel.trim();
  if (role === 'visionQa' && routing?.visionQaModel?.trim()) return routing.visionQaModel.trim();
  return effectiveByokModel(settings.byok);
}

const EMPTY_BASE_URL_DISCOVERY = { ok: false, models: [] as DiscoveredLocalModel[], error: 'Base URL is required.' };
const WEBGPU_READY_REPORT: WebGpuCapabilityReport = { supported: true, backend: 'webgpu', label: 'WebGPU Ready' };
const WEBGL2_FALLBACK_REPORT: WebGpuCapabilityReport = { supported: false, backend: 'webgl2', label: 'WebGL2 Fallback' };
const SOFTWARE_FALLBACK_REPORT: WebGpuCapabilityReport = { supported: false, backend: 'unavailable', label: 'Software Fallback' };

/** Queries an OpenAI-compatible `/v1/models` endpoint (Ollama, LM Studio, vLLM, or Desktop AI proxy). */
export async function discoverOpenAiCompatibleModels(
  baseUrl: string,
  apiKey?: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ ok: boolean; models: DiscoveredLocalModel[]; error?: string }> {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  if (!cleanBase) return EMPTY_BASE_URL_DISCOVERY;
  const url = cleanBase.endsWith('/models') ? cleanBase : `${cleanBase}/models`;
  try {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (apiKey?.trim()) headers.authorization = `Bearer ${apiKey.trim()}`;
    const res = await fetchImpl(url, { headers });
    if (!res.ok) {
      return { ok: false, models: [], error: `HTTP ${res.status} from ${url}` };
    }
    const body = (await res.json()) as {
      data?: Array<{ id?: string; owned_by?: string }>;
      models?: Array<{ id?: string; name?: string }>;
    };
    const models: DiscoveredLocalModel[] = Array.isArray(body.data)
      ? body.data
          .filter(m => typeof m?.id === 'string' && m.id.length > 0)
          .map(m => ({ id: m.id!, ...(m.owned_by ? { ownedBy: m.owned_by } : {}) }))
      : Array.isArray(body.models)
        ? body.models
            .filter(m => typeof (m?.id ?? m?.name) === 'string')
            .map(m => ({ id: (m.id ?? m.name)!, ownedBy: 'ollama' }))
        : [];
    return { ok: true, models };
  } catch (error) {
    return {
      ok: false,
      models: [],
      error: error instanceof Error ? error.message : 'Unable to reach model endpoint.',
    };
  }
}

/** Reports WebGPU vs WebGL2 graphics capability for desktop/browser preflight status. */
export function detectWebGpuCapability(
  nav: { gpu?: unknown } | undefined = typeof navigator !== 'undefined' ? (navigator as { gpu?: unknown }) : undefined,
): WebGpuCapabilityReport {
  if (nav && typeof nav.gpu === 'object' && nav.gpu !== null) {
    return WEBGPU_READY_REPORT;
  }
  if (typeof document !== 'undefined') {
    try {
      const canvas = document.createElement('canvas');
      if (canvas.getContext('webgl2')) {
        return WEBGL2_FALLBACK_REPORT;
      }
    } catch {
      // Headless / test environment
    }
  }
  return SOFTWARE_FALLBACK_REPORT;
}

/** Generates copy-pasteable Claude Code JSON and Codex TOML MCP configs for external AI clients. */
export function buildExternalMcpConfigSnippets(options: {
  workspaceDir?: string;
  bridgeUrl?: string;
  command?: string;
} = {}): { claudeJson: string; codexToml: string; initCli: string } {
  const cmd = options.command?.trim() || 'barocss-cad';
  const args = ['mcp', '--structured'];
  if (options.workspaceDir?.trim()) args.push('--workspace', options.workspaceDir.trim());
  if (options.bridgeUrl?.trim()) args.push('--bridge-url', options.bridgeUrl.trim());

  const claudeJson = JSON.stringify(
    {
      mcpServers: {
        'barocss-cad': {
          type: 'stdio',
          command: cmd,
          args,
        },
      },
    },
    null,
    2,
  );

  const codexToml = [
    '[mcp_servers.barocss_cad]',
    `command = "${cmd}"`,
    `args = [${args.map(a => `"${a}"`).join(', ')}]`,
  ].join('\n');

  const initCli = `barocss-cad init --client claude,codex`;
  return { claudeJson, codexToml, initCli };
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
