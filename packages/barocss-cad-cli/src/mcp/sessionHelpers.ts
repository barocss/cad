import { appendFileSync, lstatSync, mkdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative } from 'node:path';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { CommandStackState } from '@barocss/cad-model/history/commandStack';
import type { Vec3 } from '@barocss/cad-model/doc/refTypes';
import type { BodyRef } from '@barocss/cad-model/doc/types';
import { evaluateDoc, type BodyResult, type EvalResult } from '@barocss/cad-model/engine/evaluate';
import { resolveShopTree } from '@barocss/cad-model/engine/shopRows';
import type { ChatState } from '@barocss/cad-agent/tools';
import type { Transactions } from '@barocss/cad-model/chat';
import { digestOf } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { defaultTrustedCacheStoreDir } from '../cacheStore.ts';
import { STRUCTURED_MCP_TOOLS } from '../schemas.ts';
import {
  CliRefusalError,
  loadBcadDocument,
  saveBcadDocument,
  toCliRefusal,
  type CliRefusal,
} from '../refusal.ts';
import type { DefinedCadPlugin } from '@barocss/cad/spi';
import { WasmPluginApprovalStore } from '@barocss/plugin-runtime';
import {
  resolveScopedFilePath,
  type McpFileScopePolicy,
  type McpParamCheckMode,
  type McpToolExposureTier,
} from '../mcpHardening.ts';
import type { OutcomeLedgerRecord } from '@barocss/cad-model/analysis/outcomeLedger';
import type { OptimizationMetricProvider } from '../optimizationLifecycle.ts';

export interface McpOptions {
  structured?: boolean;
  docPath?: string;
  workspaceDir?: string;
  bridgeUrl?: string;
  /** Optional path to a JSONL file appending 1 structured audit entry per MCP tool call (#29050). */
  stepLogPath?: string;
  /** Optional plugin paths or package specifiers to load & register (`--plugin`). */
  pluginSpecifiers?: readonly string[];
  /** Optional programmatic `@barocss/cad/spi` v2 definitions to register on startup. */
  plugins?: readonly DefinedCadPlugin[];
  /** Whether to also load specifiers from `BAROCSS_CAD_PLUGINS` env var (default `true`). */
  loadEnvPlugins?: boolean;
  /** Tool catalog exposure tier (`'core'` default exposes 10 essential tools + plugins; `'full'` exposes all built-ins, `#3606`). */
  toolExposure?: McpToolExposureTier;
  /** Emit compacted JSON summaries for snapshot/body/sketch outputs (`--compact`, `#3606`). */
  compact?: boolean;
  /** Parameter schema validation mode (`'off' | 'warn' | 'strict'`, default `'warn'`, `#3606`). */
  paramCheck?: McpParamCheckMode;
  /** Explicit allowlisted directories for file reads/writes/exports (`--allow-dir`, `#3606`). Defaults to `[workspaceDir]` when `workspaceDir` is passed. */
  allowedDirs?: readonly string[];
  /** Reject hidden path segments (`.env`, `.git`, etc., default `true`, `#3606`). */
  denyHidden?: boolean;
  /** Optional directory for persistent async render job records and PNG artifacts (`#3605`). */
  renderJobDir?: string;
  /** Server-configured autonomy level (`1`–`4`) governing proposal self-commit gates (`#4794`). Defaults to `CAD_AUTONOMY` env or `3`. */
  autonomyLevel?: 1 | 2 | 3 | 4;
  /** Optional custom `OptimizationMetricProvider` instances (FEA, thermal, aero, CFD, etc.) for optimization tools (`#4787`). */
  metricProviders?: readonly OptimizationMetricProvider[];
}

export interface McpStepLogEntry {
  readonly ts: string;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly revBefore: string;
  readonly revAfter: string;
  readonly ok: boolean;
  readonly refusalCode: string | null;
  readonly elapsedMs: number;
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export interface McpSession {
  doc: StudioDoc;
  docPath: string | null;
  workspaceDir: string | null;
  bridgeUrl: string | null;
  chatState: ChatState;
  localPlugins: Map<string, DefinedCadPlugin>;
  wasmPluginStore: WasmPluginApprovalStore;
  wasmPluginPaths: Map<string, string>;
  history: CommandStackState<StudioDoc>;
  toolExposure: McpToolExposureTier;
  compact: boolean;
  paramCheck: McpParamCheckMode;
  fileScope: McpFileScopePolicy;
  renderJobDir: string | undefined;
  inBatch: boolean;
  tx: Transactions;
  autonomyLevel: 1 | 2 | 3 | 4;
  metricProviders: readonly OptimizationMetricProvider[];
  outcomeLedger: OutcomeLedgerRecord[];
}

export const MAX_SESSION_CHECKPOINTS = 16;

export function resolveServerAutonomyLevel(explicit?: 1 | 2 | 3 | 4): 1 | 2 | 3 | 4 {
  if (explicit === 1 || explicit === 2 || explicit === 3 || explicit === 4) return explicit;
  const envVal = typeof process !== 'undefined' ? Number(process.env?.CAD_AUTONOMY) : NaN;
  if (envVal === 1 || envVal === 2 || envVal === 3 || envVal === 4) return envVal;
  return 3;
}

export function summarizeBodiesVolume(bodies: readonly BodyResult[]): { bodyCount: number; volumeMm3: number | null } {
  let sum = 0;
  let found = false;
  for (const b of bodies) {
    if (typeof b.volume === 'number' && Number.isFinite(b.volume)) {
      sum += b.volume;
      found = true;
    }
  }
  return {
    bodyCount: bodies.length,
    volumeMm3: found ? Math.round(sum * 1e6) / 1e6 : null,
  };
}

export const SUPPORTED_VERSIONS = new Set(['2025-03-26', '2024-11-05']);
export const BUILTIN_TOOL_NAMES: ReadonlySet<string> = new Set(STRUCTURED_MCP_TOOLS.map(t => t.name));

export interface DiskFileMeta {
  readonly path: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
}

export function statDiskMeta(filePath: string | null | undefined): DiskFileMeta | undefined {
  if (!filePath) return undefined;
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return undefined;
    return {
      path: filePath,
      sizeBytes: st.size,
      mtimeMs: st.mtimeMs,
    };
  } catch {
    return undefined;
  }
}

export function makeChatState(doc: StudioDoc, bodies: readonly BodyResult[] = []): ChatState {
  return {
    doc,
    bodies: [...bodies],
    turns: [],
    turnBase: doc,
  };
}

export interface CommitSessionOptions {
  /**
   * Target path behavior:
   * - `undefined`: preserve `session.docPath` and persist to it if bound
   * - `string`: bind to this path and persist to it (unless `persist === false`)
   * - `null`: unbind `session.docPath` (in-memory only; no disk write)
   */
  docPath?: string | null;
  /** Whether to write to disk when the resolved path is non-null (default: true). */
  persist?: boolean;
  /** Optional pre-evaluated bodies for `doc` to avoid duplicate evaluation. */
  bodies?: readonly BodyResult[];
}

export interface CommittedSession {
  path: string | null;
  bodies: readonly BodyResult[];
  revision: string;
  digest: string;
  saved?: { path: string; bytes: number; sha256: string };
}

/**
 * Transactionally prepares, validates, and (when applicable) persists a document
 * before replacing the active session's document, bound path, and chat state.
 */
export function commitSessionDoc(
  session: McpSession,
  doc: StudioDoc,
  options: CommitSessionOptions = {},
): CommittedSession {
  const bodies = options.bodies ?? (() => {
    const ev = evaluateDoc(doc, 0, 8, false);
    return ev.ok ? ev.bodies : [];
  })();
  const nextChatState = makeChatState(doc, bodies);
  const revision = revisionOf(doc);
  const digest = digestOf(doc);
  const targetPath = options.docPath !== undefined ? options.docPath : session.docPath;
  const shouldPersist = options.persist !== false && !session.inBatch;
  const saved = targetPath && shouldPersist ? saveBcadDocument(targetPath, doc) : undefined;
  const nextPath = saved ? saved.path : targetPath;

  session.doc = doc;
  session.docPath = nextPath;
  session.chatState = nextChatState;

  return {
    path: nextPath,
    bodies,
    revision,
    digest,
    ...(saved ? { saved } : {}),
  };
}

/** Commits `doc` when modified or projects the unchanged session state for tool replies. */
export function finalizeSessionDoc(session: McpSession, doc: StudioDoc, changed: boolean): CommittedSession {
  if (changed) {
    return commitSessionDoc(session, doc);
  }
  const bodies = doc === session.doc
    ? session.chatState.bodies
    : (() => {
        const ev = evaluateDoc(doc, 0, 8, false);
        return ev.ok ? ev.bodies : [];
      })();
  return {
    path: session.docPath,
    bodies,
    revision: revisionOf(doc),
    digest: digestOf(doc),
  };
}

export function evalForSession(): (d: StudioDoc) => Promise<EvalResult | null> {
  return async (d: StudioDoc) => evaluateDoc(d, 0, 8, false);
}

export function makeSessionBaseState(session: McpSession): ChatState {
  const currentEv = evaluateDoc(session.doc, 0, 8, false);
  return makeChatState(session.doc, currentEv.ok ? currentEv.bodies : []);
}

export type McpContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export function toolOk(
  structured: Record<string, unknown>,
  options?: { textSummary?: Record<string, unknown>; images?: readonly { data: string; mimeType?: string }[] },
) {
  const textPayload = options?.textSummary ?? structured;
  const content: McpContentBlock[] = [{ type: 'text', text: JSON.stringify(textPayload) }];
  for (const img of options?.images ?? []) {
    if (img.data) {
      content.push({ type: 'image', data: img.data, mimeType: img.mimeType ?? 'image/png' });
    }
  }
  return {
    content,
    structuredContent: structured,
    isError: false,
  };
}

export function toolRefusal(refusal: CliRefusal): McpToolCallResult {
  const structured = { ok: false, refusal };
  return {
    content: [{ type: 'text', text: JSON.stringify(structured) }],
    structuredContent: structured,
    isError: true,
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readOptionalVec3(value: unknown, name: string): Vec3 | undefined {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value)
    || value.length !== 3
    || value.some(v => typeof v !== 'number' || !Number.isFinite(v))
  ) {
    throw new CliRefusalError({ code: 'VALUE', message: `${name} must be a finite [x, y, z] array.` });
  }
  return [value[0] as number, value[1] as number, value[2] as number];
}

export function readOptionalBodyRef(value: unknown): BodyRef | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || typeof value.node !== 'number' || !Number.isInteger(value.node) || value.node < 0) {
    throw new CliRefusalError({ code: 'VALUE', message: 'body must be { node: <non-negative integer>, side?: string }.' });
  }
  const side = value.side === undefined ? 'solid' : value.side;
  if (typeof side !== 'string' || !side.trim()) {
    throw new CliRefusalError({ code: 'VALUE', message: 'body.side must be a non-empty string (e.g. "solid").' });
  }
  return { node: value.node, side: side.trim() as BodyRef['side'] };
}

export function applyScopedPartDoc(rootDoc: StudioDoc, partId: string | undefined, nextPartDoc: StudioDoc): StudioDoc {
  if (!partId) return nextPartDoc;
  return {
    ...rootDoc,
    instances: (rootDoc.instances ?? []).map(inst => (inst.id === partId ? { ...inst, doc: nextPartDoc } : inst)),
  };
}

export function firstBodyVolume(bodies: readonly BodyResult[]): number | null {
  const solid = bodies.find(b => typeof b.volume === 'number' && Number.isFinite(b.volume));
  return solid?.volume ?? null;
}

export const DIRECT_REVISION_COMMANDS = new Set(['direct-ruled', 'direct-guided-fill', 'direct-thicken']);
export const MODEL_REVISION_RE = /^[a-f0-9]{16}$/;

export function resolvePartScope(
  doc: StudioDoc,
  partArg: unknown,
): { doc: StudioDoc; part?: string } | { refusal: CliRefusal } {
  if (partArg === undefined || partArg === 'base') {
    return { doc };
  }
  if (typeof partArg !== 'string') {
    return {
      refusal: {
        code: 'VALUE',
        message: '`part` must be a string instance id (or "base").',
      },
    };
  }
  const inst = doc.instances?.find(i => i.id === partArg);
  if (!inst) {
    const available = ['base', ...(doc.instances ?? []).map(i => i.id)].join(', ');
    return {
      refusal: {
        code: 'NO_PART',
        message: `No part "${partArg}"; parts: ${available}.`,
        details: { part: partArg },
      },
    };
  }
  return {
    doc: resolveShopTree(inst.doc, doc, inst.id),
    part: inst.id,
  };
}

export function checkExpectedRevision(
  targetDoc: StudioDoc,
  expectedRevision: unknown,
  action: 'COMMAND' | 'EDIT',
  part?: string,
): CliRefusal | null {
  if (expectedRevision === undefined) return null;
  const currentRevision = revisionOf(targetDoc);
  if (typeof expectedRevision !== 'string' || !MODEL_REVISION_RE.test(expectedRevision)) {
    return {
      code: `${action}_INPUT`,
      message: 'Set expectedRevision to the 16-digit revision from the current document or part.',
      details: {
        expectedRevision,
        currentRevision,
        ...(part ? { part } : {}),
      },
    };
  }
  if (expectedRevision !== currentRevision) {
    return {
      code: `${action}_STALE`,
      message: action === 'COMMAND'
        ? 'The part changed since the requested revision. Review the current part again before adding features.'
        : 'The part changed since the requested revision. Review the current part again before editing.',
      details: {
        expectedRevision,
        currentRevision,
        ...(part ? { part } : {}),
      },
    };
  }
  return null;
}

export function toOutcomeRefusal(
  parsed: Record<string, unknown>,
  fallbackCode: string,
  fallbackMessage: string,
  extraDetails?: Record<string, unknown>,
): CliRefusal {
  const msg = typeof parsed.error === 'string' ? parsed.error : fallbackMessage;
  const code = typeof parsed.code === 'string' && parsed.code ? parsed.code : fallbackCode;
  const base = toCliRefusal(new Error(msg), code);
  const details: Record<string, unknown> = { ...(base.details ?? {}), ...(extraDetails ?? {}) };
  if (Object.hasOwn(parsed, 'expectedRevision') && parsed.expectedRevision !== undefined) {
    details.expectedRevision = parsed.expectedRevision;
  }
  if (typeof parsed.revision === 'string') {
    details.currentRevision = parsed.revision;
  }
  if (typeof parsed.part === 'string') {
    details.part = parsed.part;
  }
  if (typeof parsed.detail === 'string' && parsed.detail) {
    details.detail = parsed.detail;
  }
  return Object.keys(details).length > 0 ? { ...base, details } : base;
}

export const LOOPBACK_BRIDGE_HOSTNAMES: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isAllowedLoopbackBridgeUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:') return false;
    if (parsed.username !== '' || parsed.password !== '') return false;
    if (parsed.search !== '' || parsed.hash !== '') return false;
    return LOOPBACK_BRIDGE_HOSTNAMES.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isInsideRootDir(rootReal: string, candidateReal: string): boolean {
  const rel = relative(rootReal, candidateReal);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export const MAX_MCP_PLUGIN_ENTRY_BYTES = 16 * 1024 * 1024; // 16 MiB per entry (#4073)
export const MAX_MCP_PLUGIN_BASE64_CHARS = Math.ceil(MAX_MCP_PLUGIN_ENTRY_BYTES / 3) * 4;
export const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function scopePath(session: McpSession, rawPath: string): string {
  return resolveScopedFilePath(rawPath, session.fileScope, session.workspaceDir);
}

/**
 * Resolve trusted geometry cache store directory for an MCP session (#4074):
 * - Explicit `cacheDir` is validated & scoped through `scopePath`.
 * - Omitted `cacheDir` stays strictly inside `--workspace` / `allowedDirs` whenever the session is
 *   scoped (never escaping to host `~/.barocss-cad/cache`), falling back to `defaultTrustedCacheStoreDir()`
 *   only for completely unscoped local sessions.
 */
export function resolveSessionCacheDir(session: McpSession, rawCacheDir: unknown): string {
  if (rawCacheDir !== undefined) {
    if (typeof rawCacheDir !== 'string' || !rawCacheDir.trim()) {
      throw new CliRefusalError({
        code: 'VALUE',
        message: '`cacheDir` must be a non-empty string when provided.',
      });
    }
    return scopePath(session, rawCacheDir.trim());
  }
  const allowedDirs = (session.fileScope?.allowedDirs ?? []).map(d => d.trim()).filter(Boolean);
  if (session.workspaceDir || allowedDirs.length > 0) {
    return scopePath(session, 'barocss-cad-cache');
  }
  return defaultTrustedCacheStoreDir();
}

export function decodeStrictPluginBase64(raw: string): Uint8Array | { readonly error: string } {
  // Fast upfront guard before allocating a whitespace-stripped copy for adversarial huge payloads.
  if (raw.length > MAX_MCP_PLUGIN_BASE64_CHARS * 2) {
    return {
      error: `plugin_namespace_data base64 payload exceeds maximum size of ${MAX_MCP_PLUGIN_ENTRY_BYTES} bytes.`,
    };
  }
  const cleaned = raw.replace(/[\r\n\t ]+/g, '');
  if (cleaned.length > MAX_MCP_PLUGIN_BASE64_CHARS) {
    return {
      error: `plugin_namespace_data base64 payload exceeds maximum size of ${MAX_MCP_PLUGIN_ENTRY_BYTES} bytes.`,
    };
  }
  if (!STRICT_BASE64_RE.test(cleaned)) {
    return {
      error: 'plugin_namespace_data `base64` must be valid standard RFC 4648 Base64.',
    };
  }
  const decoded = new Uint8Array(Buffer.from(cleaned, 'base64'));
  if (decoded.byteLength > MAX_MCP_PLUGIN_ENTRY_BYTES) {
    return {
      error: `plugin_namespace_data decoded payload exceeds maximum size of ${MAX_MCP_PLUGIN_ENTRY_BYTES} bytes (got ${decoded.byteLength}).`,
    };
  }
  return decoded;
}

export async function resolveTargetDoc(session: McpSession, pathArg: unknown): Promise<{ doc: StudioDoc; path?: string }> {
  if (typeof pathArg === 'string' && pathArg.length > 0) {
    const safePath = scopePath(session, pathArg);
    const loaded = await loadBcadDocument(safePath);
    if (!loaded.ok) throw new CliRefusalError(loaded.refusal);
    return { doc: loaded.doc, path: loaded.path };
  }
  return { doc: session.doc, ...(session.docPath ? { path: session.docPath } : {}) };
}
export interface McpToolCallResult {
  content: McpContentBlock[];
  structuredContent: Record<string, unknown>;
  isError?: boolean;
}

export type McpInnerToolDispatcher = (
  session: McpSession,
  name: string,
  rawArgs: unknown,
) => Promise<McpToolCallResult>;

export function createStepLogAppender(stepLogPath: string | null): (entry: McpStepLogEntry) => void {
  let stepLogDirReady = false;
  return (entry: McpStepLogEntry): void => {
    if (!stepLogPath) return;
    try {
      const st = lstatSync(stepLogPath);
      if (st.isSymbolicLink()) {
        throw new CliRefusalError({
          code: 'SYMLINK_WRITE_DENIED',
          message: `Refusing to append step log to symbolic link target: ${stepLogPath}`,
          details: { path: stepLogPath },
        });
      }
    } catch (err) {
      if (err instanceof CliRefusalError) throw err;
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
    }
    if (!stepLogDirReady) {
      mkdirSync(dirname(stepLogPath), { recursive: true });
      stepLogDirReady = true;
    }
    appendFileSync(stepLogPath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
  };
}

