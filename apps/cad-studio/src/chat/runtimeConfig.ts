// 3-mode AI runtime configuration for Studio Chat (#929):
//   - trial: server-managed Direct AI SDK runtime when available
//   - byok:  Bring Your Own Key (Anthropic, Gemini, OpenAI, OpenAI-Compatible)
//   - local: Local CLI / MCP server (`claude` CLI + `cad-mcp.mjs`)
//
// Security: BYOK API keys default to sessionStorage only (cleared when the tab closes).
// Persisting to localStorage requires explicit opt-in (`persistLocal: true`), and keys
// are never logged or serialized into documents.
import type { ChatStatus } from './client';

export type AiRuntimeMode = 'trial' | 'byok' | 'local';
export type ByokProvider = 'anthropic' | 'google' | 'openai' | 'openai-compatible';

export interface ByokProviderSpec {
  readonly id: ByokProvider;
  readonly label: string;
  readonly shortLabel: string;
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly keyPlaceholder: string;
  readonly requiresKey: boolean;
  readonly defaultBaseUrl?: string;
}

export const BYOK_PROVIDERS: readonly ByokProviderSpec[] = [
  {
    id: 'anthropic',
    label: 'Anthropic',
    shortLabel: 'Claude',
    defaultModel: 'claude-sonnet-4-5',
    models: ['claude-sonnet-4-5', 'claude-haiku-4-5', 'claude-opus-4-1'],
    keyPlaceholder: 'sk-ant-…',
    requiresKey: true,
  },
  {
    id: 'google',
    label: 'Gemini',
    shortLabel: 'Gemini',
    defaultModel: 'gemini-2.5-pro',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    keyPlaceholder: 'AIza…',
    requiresKey: true,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    shortLabel: 'OpenAI',
    defaultModel: 'gpt-4.1',
    models: ['gpt-4.1', 'gpt-4.1-mini', 'o4-mini'],
    keyPlaceholder: 'sk-…',
    requiresKey: true,
  },
  {
    id: 'openai-compatible',
    label: 'OpenAI-Compatible',
    shortLabel: 'Local/Custom',
    defaultModel: 'local-model',
    models: ['local-model', 'qwen2.5-coder:32b', 'llama3.3:70b'],
    keyPlaceholder: 'Optional API key',
    requiresKey: false,
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
  },
];

export function byokProviderSpec(provider: ByokProvider): ByokProviderSpec {
  return BYOK_PROVIDERS.find(spec => spec.id === provider) ?? BYOK_PROVIDERS[0];
}

export interface ByokConfig {
  provider: ByokProvider;
  model: string;
  apiKey: string;
  baseUrl?: string;
  /** Default false: API key is kept only in sessionStorage unless the user opts in. */
  persistLocal: boolean;
}

export interface AiRuntimePreference {
  mode: AiRuntimeMode;
  /** True once the user explicitly chooses a mode; otherwise auto-detect picks the best active runtime. */
  modeExplicit: boolean;
  byok: ByokConfig;
}

export interface ByokTurnPayload {
  provider: ByokProvider;
  model: string;
  apiKey?: string;
  baseUrl?: string;
}

export interface ResolvedAiRuntime {
  mode: AiRuntimeMode;
  state: 'ready' | 'needs-key' | 'offline';
  canSend: boolean;
  badgeLabel: string;
  activeModel: string;
  serverKind: 'direct' | 'local-mcp' | 'offline';
  serverReachable: boolean;
  localMcpConnected: boolean;
  trialAvailable: boolean;
  byokReady: boolean;
  hint?: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface RuntimeStoragePair {
  session?: StorageLike | null;
  local?: StorageLike | null;
}

export const RUNTIME_PREF_STORAGE_KEY = 'studio.ai.runtime.v1';
export const BYOK_KEY_STORAGE_KEY = 'studio.ai.byok.key.v1';
const RUNTIME_EVENT = 'studio:ai-runtime-change';

export function defaultByokConfig(): ByokConfig {
  const spec = BYOK_PROVIDERS[0];
  return {
    provider: spec.id,
    model: spec.defaultModel,
    apiKey: '',
    persistLocal: false,
  };
}

export function defaultRuntimePreference(): AiRuntimePreference {
  return {
    mode: 'trial',
    modeExplicit: false,
    byok: defaultByokConfig(),
  };
}

function defaultStorages(): RuntimeStoragePair {
  let session: StorageLike | null = null;
  let local: StorageLike | null = null;
  try { session = typeof window !== 'undefined' ? window.sessionStorage : null; } catch { session = null; }
  try { local = typeof window !== 'undefined' ? window.localStorage : null; } catch { local = null; }
  return { session, local };
}

function isRuntimeMode(value: unknown): value is AiRuntimeMode {
  return value === 'trial' || value === 'byok' || value === 'local';
}

function isByokProvider(value: unknown): value is ByokProvider {
  return value === 'anthropic' || value === 'google' || value === 'openai' || value === 'openai-compatible';
}

export function isValidHttpUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Masks an API key for safe display without revealing secret characters. */
export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

/** Returns a log-safe copy of BYOK config with apiKey redacted. */
export function redactByokForLog(config: ByokConfig): Omit<ByokConfig, 'apiKey'> & { apiKey: string } {
  return {
    provider: config.provider,
    model: config.model,
    ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
    persistLocal: config.persistLocal,
    apiKey: config.apiKey.trim() ? '[REDACTED]' : '',
  };
}

/** Reads persisted runtime mode and BYOK settings (secret key from sessionStorage, or localStorage only if opted in). */
export function readRuntimePreference(storages?: RuntimeStoragePair): AiRuntimePreference {
  const { session, local } = storages ?? defaultStorages();
  const base = defaultRuntimePreference();
  try {
    const raw = local?.getItem(RUNTIME_PREF_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (isRuntimeMode(parsed.mode)) base.mode = parsed.mode;
      if (typeof parsed.modeExplicit === 'boolean') base.modeExplicit = parsed.modeExplicit;
      const byok = parsed.byok;
      if (byok && typeof byok === 'object' && !Array.isArray(byok)) {
        const record = byok as Record<string, unknown>;
        const provider = isByokProvider(record.provider) ? record.provider : base.byok.provider;
        const spec = byokProviderSpec(provider);
        const model = typeof record.model === 'string' && record.model.trim() ? record.model.trim() : spec.defaultModel;
        const baseUrl = typeof record.baseUrl === 'string' && record.baseUrl.trim() ? record.baseUrl.trim() : spec.defaultBaseUrl;
        const persistLocal = record.persistLocal === true;
        base.byok = {
          provider,
          model,
          apiKey: '',
          ...(baseUrl ? { baseUrl } : {}),
          persistLocal,
        };
      }
    }
  } catch {
    // Ignore malformed or blocked storage.
  }

  let key = '';
  try {
    const sessionKey = session?.getItem(BYOK_KEY_STORAGE_KEY);
    if (sessionKey && sessionKey.trim()) key = sessionKey.trim();
    else if (base.byok.persistLocal) {
      const localKey = local?.getItem(BYOK_KEY_STORAGE_KEY);
      if (localKey && localKey.trim()) key = localKey.trim();
    }
  } catch {
    // Ignore blocked storage.
  }
  base.byok.apiKey = key;
  return base;
}

/** Persists runtime preference; secret key goes to sessionStorage by default, and localStorage only if `persistLocal === true`. */
export function writeRuntimePreference(pref: AiRuntimePreference, storages?: RuntimeStoragePair): void {
  const { session, local } = storages ?? defaultStorages();
  const nonSecret = {
    mode: pref.mode,
    modeExplicit: pref.modeExplicit,
    byok: {
      provider: pref.byok.provider,
      model: pref.byok.model.trim() || byokProviderSpec(pref.byok.provider).defaultModel,
      ...(pref.byok.baseUrl?.trim() ? { baseUrl: pref.byok.baseUrl.trim() } : {}),
      persistLocal: pref.byok.persistLocal,
    },
  };
  try { local?.setItem(RUNTIME_PREF_STORAGE_KEY, JSON.stringify(nonSecret)); } catch { /* private mode */ }

  const key = pref.byok.apiKey.trim();
  try {
    if (key) session?.setItem(BYOK_KEY_STORAGE_KEY, key);
    else session?.removeItem(BYOK_KEY_STORAGE_KEY);
  } catch { /* private mode */ }

  try {
    if (key && pref.byok.persistLocal) local?.setItem(BYOK_KEY_STORAGE_KEY, key);
    else local?.removeItem(BYOK_KEY_STORAGE_KEY);
  } catch { /* private mode */ }

  if (!storages && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(RUNTIME_EVENT));
  }
}

/** Clears the stored BYOK API key from both sessionStorage and localStorage. */
export function clearByokApiKey(pref: AiRuntimePreference, storages?: RuntimeStoragePair): AiRuntimePreference {
  const next: AiRuntimePreference = {
    ...pref,
    byok: { ...pref.byok, apiKey: '', persistLocal: false },
  };
  writeRuntimePreference(next, storages);
  return next;
}

/** Subscribes to in-tab runtime preference changes so Quickstart and Chat stay synchronized. */
export function subscribeRuntimePreference(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(RUNTIME_EVENT, listener);
  return () => window.removeEventListener(RUNTIME_EVENT, listener);
}

/** Checks whether the BYOK configuration has all fields required to issue a turn. */
export function isByokConfigReady(byok: ByokConfig): boolean {
  const spec = byokProviderSpec(byok.provider);
  if (!byok.model.trim()) return false;
  if (spec.requiresKey && !byok.apiKey.trim()) return false;
  if (byok.provider === 'openai-compatible') {
    const url = (byok.baseUrl ?? spec.defaultBaseUrl ?? '').trim();
    if (!isValidHttpUrl(url)) return false;
  } else if (byok.baseUrl?.trim() && !isValidHttpUrl(byok.baseUrl)) {
    return false;
  }
  return true;
}

/** Converts BYOK config into the per-turn request payload, or undefined if not ready. */
export function toByokTurnPayload(byok: ByokConfig): ByokTurnPayload | undefined {
  if (!isByokConfigReady(byok)) return undefined;
  const spec = byokProviderSpec(byok.provider);
  const key = byok.apiKey.trim();
  const baseUrl = (byok.baseUrl ?? (byok.provider === 'openai-compatible' ? spec.defaultBaseUrl : undefined))?.trim();
  return {
    provider: byok.provider,
    model: byok.model.trim(),
    ...(key ? { apiKey: key } : {}),
    ...(baseUrl ? { baseUrl } : {}),
  };
}

/** Classifies `/api/chat/status` into managed Direct AI SDK, Local CLI/MCP, or offline. */
export function classifyServerStatus(status: ChatStatus | null): {
  serverKind: 'direct' | 'local-mcp' | 'offline';
  serverReachable: boolean;
  trialAvailable: boolean;
  localMcpConnected: boolean;
} {
  if (!status) {
    return { serverKind: 'offline', serverReachable: false, trialAvailable: false, localMcpConnected: false };
  }
  const isDirect = status.runtime === 'direct' || Boolean(status.via && /^ai-sdk\b/i.test(status.via));
  const isLocalCli = !isDirect && (status.runtime === 'cli' || Boolean(status.via) || Boolean(status.reason && /claude/i.test(status.reason)));
  const serverReachable = status.reachable !== undefined
    ? status.reachable
    : Boolean(status.enabled || status.reason || status.model || status.via || status.runtime);

  if (isDirect) {
    return {
      serverKind: 'direct',
      serverReachable,
      trialAvailable: status.enabled,
      localMcpConnected: false,
    };
  }
  if (status.enabled || isLocalCli) {
    return {
      serverKind: status.enabled ? 'local-mcp' : 'offline',
      serverReachable,
      trialAvailable: false,
      localMcpConnected: status.enabled,
    };
  }
  return {
    serverKind: 'offline',
    serverReachable,
    trialAvailable: false,
    localMcpConnected: false,
  };
}

/** Resolves the effective runtime mode, readiness, status badge, and actionable hint. */
export function resolveAiRuntime(pref: AiRuntimePreference, status: ChatStatus | null): ResolvedAiRuntime {
  const server = classifyServerStatus(status);
  const byokReady = isByokConfigReady(pref.byok);
  const spec = byokProviderSpec(pref.byok.provider);

  let mode: AiRuntimeMode = pref.mode;
  if (!pref.modeExplicit) {
    if (server.trialAvailable) mode = 'trial';
    else if (server.localMcpConnected) mode = 'local';
    else if (byokReady) mode = 'byok';
    else if (status?.reason && /claude/i.test(status.reason)) mode = 'local';
    else mode = 'local';
  }

  if (mode === 'trial') {
    if (server.trialAvailable) {
      const model = status?.model ?? 'managed';
      return {
        mode,
        state: 'ready',
        canSend: true,
        badgeLabel: 'Instant Trial',
        activeModel: model,
        ...server,
        byokReady,
      };
    }
    return {
      mode,
      state: 'offline',
      canSend: false,
      badgeLabel: 'Trial Unavailable',
      activeModel: status?.model ?? '',
      ...server,
      byokReady,
      hint: server.localMcpConnected
        ? 'Local MCP is connected — switch to Local MCP or enter an API key in BYOK.'
        : 'Managed Trial server is not active. Switch to BYOK to paste your API key, or connect Local MCP.',
    };
  }

  if (mode === 'byok') {
    const model = pref.byok.model.trim() || spec.defaultModel;
    if (!byokReady) {
      return {
        mode,
        state: 'needs-key',
        canSend: false,
        badgeLabel: `BYOK · ${spec.shortLabel}`,
        activeModel: model,
        ...server,
        byokReady,
        hint: pref.byok.provider === 'openai-compatible'
          ? 'Enter a valid HTTP(S) endpoint URL and model name.'
          : `Enter your ${spec.label} API key to enable AI modeling.`,
      };
    }
    if (!server.serverReachable) {
      return {
        mode,
        state: 'offline',
        canSend: false,
        badgeLabel: `BYOK · ${spec.shortLabel}`,
        activeModel: model,
        ...server,
        byokReady,
        hint: 'API key saved. Start the Studio chat backend to stream BYOK turns.',
      };
    }
    return {
      mode,
      state: 'ready',
      canSend: true,
      badgeLabel: `BYOK · ${spec.shortLabel}`,
      activeModel: model,
      ...server,
      byokReady,
    };
  }

  // mode === 'local'
  if (server.localMcpConnected) {
    return {
      mode,
      state: 'ready',
      canSend: true,
      badgeLabel: 'Local MCP Connected',
      activeModel: status?.model ?? '',
      ...server,
      byokReady,
    };
  }
  return {
    mode,
    state: 'offline',
    canSend: false,
    badgeLabel: 'Local MCP Offline',
    activeModel: status?.model ?? '',
    ...server,
    byokReady,
    hint: status?.reason ?? 'Start the local Chat server or switch to BYOK to use an API key directly.',
  };
}
