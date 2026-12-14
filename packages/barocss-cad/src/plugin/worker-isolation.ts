/**
 * Plugin Worker Isolation & Capability Enforcement Contract (`@barocss/cad/plugin`, #3601).
 *
 * Pure, zero-`node:*` protocol and runtime hardening helpers shared across `@barocss/cad-cli`
 * and browser hosts (`cad-studio`).
 *
 * Security boundary principle:
 * - Static regex source scans are **heuristic lint only** and MUST NEVER be treated as a
 *   security guarantee (obfuscation, bracket property lookups, or `constructor` chains bypass regex).
 * - Actual isolation is enforced at **runtime** by executing untrusted plugin bundles inside a
 *   dedicated Web Worker (or isolated child process) with shadowed host/network/storage globals
 *   and an explicit capability message bridge gated by `manifest.permissions` and mandatory
 *   `sha384-...` Subresource Integrity (SRI).
 */
import { BarocssError } from '../core/barocss-error.js';
import type { PluginPermission } from './v2.js';

export const PLUGIN_WORKER_PROTOCOL_VERSION = 1 as const;

export const PLUGIN_STATIC_SCAN_MODE = 'heuristic-lint' as const;

export const PLUGIN_STATIC_SCAN_DISCLAIMER =
  'Static source scanning is heuristic lint only and is NOT a security boundary; actual isolation requires runtime sandboxing (dedicated Worker / isolated process + capability bridge + mandatory SHA-384 SRI).';

/**
 * Host, network, storage, and realm-spawning globals shadowed/locked down inside an isolated
 * plugin Worker or child process before untrusted plugin code is evaluated.
 */
export const PLUGIN_WORKER_SHADOWED_GLOBALS: readonly string[] = Object.freeze([
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'importScripts',
  'indexedDB',
  'caches',
  'localStorage',
  'sessionStorage',
  'window',
  'document',
  'BroadcastChannel',
  'Worker',
  'SharedWorker',
  'FileSystemSyncAccessHandle',
]);

const SRI_SHA384_RE = /^sha384-([A-Za-z0-9+/]{64})$/;
const HOSTNAME_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

// ── Worker Protocol Message Types ──

export interface PluginWorkerInitRequest {
  readonly protocolVersion: typeof PLUGIN_WORKER_PROTOCOL_VERSION;
  readonly requestId: string;
  readonly type: 'init';
  readonly pluginId: string;
  readonly moduleSource: string;
  readonly sha384?: string;
  readonly permissions: readonly PluginPermission[];
}

export interface PluginWorkerInvokeOperationRequest {
  readonly protocolVersion: typeof PLUGIN_WORKER_PROTOCOL_VERSION;
  readonly requestId: string;
  readonly type: 'invoke-operation';
  readonly operationKind: string;
  readonly params: Readonly<Record<string, unknown>>;
}

export interface PluginWorkerDisposeRequest {
  readonly protocolVersion: typeof PLUGIN_WORKER_PROTOCOL_VERSION;
  readonly requestId: string;
  readonly type: 'dispose';
}

export interface PluginWorkerCapabilityResponse {
  readonly protocolVersion: typeof PLUGIN_WORKER_PROTOCOL_VERSION;
  readonly requestId: string;
  readonly type: 'capability-result';
  readonly ok: boolean;
  readonly data?: unknown;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export type PluginWorkerHostMessage =
  | PluginWorkerInitRequest
  | PluginWorkerInvokeOperationRequest
  | PluginWorkerDisposeRequest
  | PluginWorkerCapabilityResponse;

export interface PluginWorkerReadyResponse {
  readonly protocolVersion: typeof PLUGIN_WORKER_PROTOCOL_VERSION;
  readonly requestId: string;
  readonly type: 'ready';
  readonly pluginId: string;
  readonly spiVersion: number;
  readonly operationKinds: readonly string[];
  readonly mcpToolNames: readonly string[];
}

export interface PluginWorkerOperationResultResponse {
  readonly protocolVersion: typeof PLUGIN_WORKER_PROTOCOL_VERSION;
  readonly requestId: string;
  readonly type: 'operation-result';
  readonly ok: boolean;
  readonly payload?: unknown;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export interface PluginWorkerCapabilityRequest {
  readonly protocolVersion: typeof PLUGIN_WORKER_PROTOCOL_VERSION;
  readonly requestId: string;
  readonly type: 'capability-call';
  readonly capability: PluginPermission;
  readonly targetUrl?: string;
  readonly payload?: unknown;
}

export interface PluginWorkerErrorResponse {
  readonly protocolVersion: typeof PLUGIN_WORKER_PROTOCOL_VERSION;
  readonly requestId: string;
  readonly type: 'error';
  readonly code: string;
  readonly message: string;
}

export type PluginWorkerChildMessage =
  | PluginWorkerReadyResponse
  | PluginWorkerOperationResultResponse
  | PluginWorkerCapabilityRequest
  | PluginWorkerErrorResponse;

// ── SRI Validation Helpers ──

export interface SriValidationResult {
  readonly ok: boolean;
  readonly normalizedExpected: string | null;
  readonly reason?: string;
}

/** Parse and validate a `sha384-<64-char-base64>` SRI digest string. */
export function parseSriSha384(sri: string | undefined | null): string | null {
  if (typeof sri !== 'string') return null;
  const trimmed = sri.trim();
  return SRI_SHA384_RE.test(trimmed) ? trimmed : null;
}

/** Validate an expected `sha384-...` SRI digest against an actual computed digest. */
export function validateSriSha384(
  expectedSri: string | undefined | null,
  actualSri: string | undefined | null,
): SriValidationResult {
  const normExpected = parseSriSha384(expectedSri);
  if (!normExpected) {
    return {
      ok: false,
      normalizedExpected: null,
      reason: 'Missing or malformed mandatory SHA-384 SRI digest (expected "sha384-<64 base64 chars>")',
    };
  }
  const normActual = parseSriSha384(actualSri);
  if (!normActual) {
    return {
      ok: false,
      normalizedExpected: normExpected,
      reason: 'Computed bundle SHA-384 digest is invalid',
    };
  }
  if (normExpected !== normActual) {
    return {
      ok: false,
      normalizedExpected: normExpected,
      reason: `SHA-384 SRI mismatch: expected ${normExpected}, got ${normActual}`,
    };
  }
  return { ok: true, normalizedExpected: normExpected };
}

// ── Capability Enforcement ──

export interface CapabilityAuditEntry {
  readonly capability: string;
  readonly targetUrl?: string;
  readonly allowed: boolean;
  readonly reason?: string;
}

export interface PluginCapabilityEnforcer {
  readonly pluginId: string;
  readonly grantedPermissions: ReadonlySet<string>;
  readonly allowedFetchOrigins: readonly string[];
  readonly auditLog: readonly CapabilityAuditEntry[];
  readonly hasCapability: (capability: PluginPermission) => boolean;
  readonly assertCapability: (capability: PluginPermission) => void;
  readonly canFetchUrl: (rawUrl: string) => { readonly allowed: boolean; readonly origin?: string; readonly reason?: string };
  readonly assertFetchUrl: (rawUrl: string) => string;
}

/** Extract normalized exact `https://<hostname>` origins from `catalog:fetch:*` permissions. */
export function extractAllowedFetchOrigins(permissions: readonly string[]): readonly string[] {
  const origins = new Set<string>();
  for (const perm of permissions) {
    if (!perm.startsWith('catalog:fetch:')) continue;
    const rawTarget = perm.slice('catalog:fetch:'.length).trim();
    if (!rawTarget || rawTarget.includes('*')) continue;
    let parsed: URL;
    try {
      parsed = new URL(rawTarget.startsWith('https://') ? rawTarget : `https://${rawTarget}`);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:') continue;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.localhost') ||
      IPV4_RE.test(host) ||
      host.includes(':') ||
      !HOSTNAME_RE.test(host)
    ) {
      continue;
    }
    origins.add(parsed.origin.toLowerCase());
  }
  return Object.freeze(Array.from(origins).sort());
}

/**
 * Create a runtime capability enforcer for a plugin's declared `manifest.permissions`.
 * Enforces `brep:read`, `brep:write`, `catalog:read`, `dfm:evaluate`, `drawing:template`,
 * and exact-origin HTTPS `catalog:fetch:<domain>` checks with structured `BarocssError` refusals.
 */
export function createPluginCapabilityEnforcer(
  pluginId: string,
  permissions: readonly string[] = [],
): PluginCapabilityEnforcer {
  const grantedPermissions = new Set<string>(permissions);
  const allowedFetchOrigins = extractAllowedFetchOrigins(permissions);
  const allowedOriginSet = new Set<string>(allowedFetchOrigins);
  const auditLog: CapabilityAuditEntry[] = [];

  const hasCapability = (capability: PluginPermission): boolean => grantedPermissions.has(capability);

  const assertCapability = (capability: PluginPermission): void => {
    if (grantedPermissions.has(capability)) {
      auditLog.push({ capability, allowed: true });
      return;
    }
    const reason = `Plugin "${pluginId}" attempted "${capability}" without declaring it in manifest.permissions`;
    auditLog.push({ capability, allowed: false, reason });
    throw new BarocssError('PLUGIN_CAPABILITY_DENIED', reason, 'facade', {
      source: 'plugin-worker-isolation',
      diagnostic: {
        diagnosticCode: 'PLUGIN_CAPABILITY_DENIED',
        entityIds: [pluginId],
        recoveryHint: `Declare "${capability}" in barocss-plugin.json permissions and re-verify the plugin.`,
      },
    });
  };

  const canFetchUrl = (
    rawUrl: string,
  ): { readonly allowed: boolean; readonly origin?: string; readonly reason?: string } => {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { allowed: false, reason: `Malformed URL "${rawUrl}"` };
    }
    if (parsed.protocol !== 'https:') {
      return { allowed: false, reason: `Only https:// requests are permitted (got "${parsed.protocol}")` };
    }
    const origin = parsed.origin.toLowerCase();
    if (!allowedOriginSet.has(origin)) {
      return {
        allowed: false,
        origin,
        reason: `Origin "${origin}" is not declared in catalog:fetch:* manifest.permissions`,
      };
    }
    return { allowed: true, origin };
  };

  const assertFetchUrl = (rawUrl: string): string => {
    const check = canFetchUrl(rawUrl);
    if (check.allowed && check.origin) {
      auditLog.push({ capability: `catalog:fetch:${check.origin}`, targetUrl: rawUrl, allowed: true });
      return check.origin;
    }
    const reason = `Plugin "${pluginId}" network access blocked for "${rawUrl}": ${check.reason ?? 'origin not permitted'}`;
    auditLog.push({ capability: 'catalog:fetch', targetUrl: rawUrl, allowed: false, reason });
    throw new BarocssError('PLUGIN_CAPABILITY_DENIED', reason, 'facade', {
      source: 'plugin-worker-isolation',
      diagnostic: {
        diagnosticCode: 'PLUGIN_CAPABILITY_DENIED',
        entityIds: [pluginId],
        recoveryHint: 'Declare an explicit exact-domain catalog:fetch:https://<domain> permission in barocss-plugin.json.',
      },
    });
  };

  return Object.freeze({
    pluginId,
    grantedPermissions,
    allowedFetchOrigins,
    auditLog,
    hasCapability,
    assertCapability,
    canFetchUrl,
    assertFetchUrl,
  });
}

// ── Worker / Child-Process Realm Hardening Prelude ──

export interface WorkerRealmHardeningOptions {
  /** Plugin identifier included in capability refusal messages. */
  readonly pluginId?: string;
  /** Exact allowed `https://<host>` origins for `fetch()`. Empty = block all network calls. */
  readonly allowedFetchOrigins?: readonly string[];
  /** Also shadow Node's `globalThis.process` (use in isolated Node child runners after capturing stdout). */
  readonly shadowNodeProcess?: boolean;
}

/**
 * Generate a self-contained JS realm-hardening prelude executed inside a dedicated Web Worker
 * or isolated Node child process BEFORE any untrusted plugin module is dynamically imported.
 *
 * Defends against regex-evading payloads (`globalThis['local'+'Storage']`, `g['fe'+'tch']`,
 * `self.XMLHttpRequest`, `WebSocket`, `indexedDB`, `importScripts`, etc.) by defining
 * non-configurable, non-writable capability-denying traps on `globalThis`.
 */
export function createWorkerRealmHardeningPrelude(options: WorkerRealmHardeningOptions = {}): string {
  const pluginId = options.pluginId ?? 'untrusted-plugin';
  const allowedOrigins = Array.from(new Set((options.allowedFetchOrigins ?? []).map((o) => o.toLowerCase())));
  const shadowProcess = options.shadowNodeProcess === true;

  return `(() => {
  const __pluginId = ${JSON.stringify(pluginId)};
  const __allowedOrigins = new Set(${JSON.stringify(allowedOrigins)});
  const __origFetch = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;

  const __deny = (cap, detail) => {
    const err = new Error(\`PLUGIN_CAPABILITY_DENIED: Plugin "\${__pluginId}" blocked from "\${cap}": \${detail}\`);
    err.code = 'PLUGIN_CAPABILITY_DENIED';
    throw err;
  };

  const __lockProperty = (name, getter) => {
    try {
      Object.defineProperty(globalThis, name, {
        configurable: false,
        enumerable: false,
        get: getter,
        set() {
          __deny(name, 'cannot overwrite sandboxed host global');
        },
      });
    } catch {
      // Some non-configurable host properties cannot be redefined in every JS engine; try value shadow.
      try {
        globalThis[name] = undefined;
      } catch {
        // ignore
      }
    }
  };

  const __gatedFetch = function barocssSandboxedFetch(input, init) {
    if (__allowedOrigins.size === 0 || !__origFetch) {
      __deny('fetch', 'network access is disabled in isolated plugin runtime');
    }
    const rawUrl = typeof input === 'string'
      ? input
      : (input && typeof input === 'object' && 'url' in input ? String(input.url) : String(input));
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      __deny('fetch', \`invalid URL "\${rawUrl}"\`);
    }
    if (parsed.protocol !== 'https:' || !__allowedOrigins.has(parsed.origin.toLowerCase())) {
      __deny('fetch', \`origin "\${parsed.origin}" is not in allowed catalog:fetch:* permissions\`);
    }
    return __origFetch(rawUrl, { ...(init || {}), redirect: 'error', credentials: 'omit' });
  };
  Object.freeze(__gatedFetch);
  __lockProperty('fetch', () => __gatedFetch);

  const __blockedNames = ${JSON.stringify(
    PLUGIN_WORKER_SHADOWED_GLOBALS.filter((n) => n !== 'fetch').concat(shadowProcess ? ['process'] : []),
  )};
  for (const __name of __blockedNames) {
    __lockProperty(__name, () => {
      __deny(__name, 'host/network/storage global is blocked in isolated plugin runtime');
    });
  }
})();`;
}
