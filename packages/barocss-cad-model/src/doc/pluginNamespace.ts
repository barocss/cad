// Layer-0 isolated plugin namespace container payload helpers (`plugins/<plugin-id>/`, #3869).
// Uses an enumerable own Symbol on `StudioDoc` so:
//   - Immutable `{ ...doc, ... }` edits preserve all opaque plugin payloads automatically
//     even when the owning plugin is disabled or not installed;
//   - `Object.keys(doc)`, `JSON.stringify(doc)`, and `canonical(doc)` ignore the Symbol,
//     guaranteeing ZERO core document JSON schema pollution.
import { sha256Hex } from '../util/sha256';
import type { StudioDoc } from './types';

export const PLUGIN_NAMESPACE_SYMBOL: unique symbol = Symbol.for('barocss.cad.pluginNamespaces') as never;

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype', '.', '..']);
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const SAFE_PATH_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const TEXT_ENCODER = new TextEncoder();
const MAX_PLUGIN_ENTRY_BYTES = 16 * 1024 * 1024; // 16 MiB per entry (#4073)
const MAX_PLUGIN_ENTRIES_PER_DOC = 256; // 256 entries per document (#4073)
const MAX_PLUGIN_TOTAL_BYTES_PER_DOC = 64 * 1024 * 1024; // 64 MiB total per document (#4073)

/** Immutable byte payload stored inside a `.bcad` container under `plugins/<pluginId>/<relativePath>`. */
export interface PluginNamespaceEntry {
  readonly pluginId: string;
  readonly relativePath: string;
  readonly fullPath: string;
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

/** Lightweight metadata summary of a stored plugin namespace entry (without copying payload bytes). */
export interface PluginNamespaceEntrySummary {
  readonly pluginId: string;
  readonly relativePath: string;
  readonly fullPath: string;
  readonly byteLength: number;
  readonly sha256: string;
}

interface DocWithPluginNamespaces {
  [PLUGIN_NAMESPACE_SYMBOL]?: readonly PluginNamespaceEntry[];
}

/** Validate a plugin namespace identifier (`^[a-z0-9][a-z0-9._-]{0,63}$`, no prototype keys or path separators). */
export function isValidPluginNamespaceId(pluginId: unknown): pluginId is string {
  if (typeof pluginId !== 'string') return false;
  const trimmed = pluginId.trim();
  if (!trimmed || trimmed !== pluginId) return false;
  if (FORBIDDEN_SEGMENTS.has(trimmed)) return false;
  return PLUGIN_ID_RE.test(trimmed);
}

/**
 * Validate and normalize a POSIX relative path under `plugins/<plugin-id>/`.
 * Returns normalized `a/b/c` or `null` if invalid (rejects empty paths, leading `/`, `\\`, `..`, null bytes, prototype segments).
 */
export function normalizePluginRelativePath(relativePath: unknown): string | null {
  if (typeof relativePath !== 'string') return null;
  if (!relativePath || relativePath.includes('\0') || relativePath.includes('\\') || relativePath.startsWith('/') || relativePath.endsWith('/')) {
    return null;
  }
  const parts = relativePath.split('/');
  if (parts.length === 0 || parts.length > 16) return null;
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (!seg || FORBIDDEN_SEGMENTS.has(seg) || !SAFE_PATH_SEGMENT_RE.test(seg)) {
      return null;
    }
  }
  return parts.join('/');
}

/** Build canonical container path `plugins/<pluginId>/<relativePath>`, or `null` if invalid. */
export function buildPluginNamespacePath(pluginId: string, relativePath: string): string | null {
  if (!isValidPluginNamespaceId(pluginId)) return null;
  const rel = normalizePluginRelativePath(relativePath);
  if (!rel) return null;
  return `plugins/${pluginId}/${rel}`;
}

/** Parse and strictly validate a container path `plugins/<pluginId>/<relativePath>`. */
export function parsePluginNamespacePath(
  fullPath: string,
): { readonly pluginId: string; readonly relativePath: string; readonly fullPath: string } | null {
  if (typeof fullPath !== 'string' || !fullPath.startsWith('plugins/')) return null;
  const rest = fullPath.slice('plugins/'.length);
  const slash = rest.indexOf('/');
  if (slash <= 0) return null;
  const pluginId = rest.slice(0, slash);
  const relRaw = rest.slice(slash + 1);
  if (!isValidPluginNamespaceId(pluginId)) return null;
  const relativePath = normalizePluginRelativePath(relRaw);
  if (!relativePath) return null;
  return { pluginId, relativePath, fullPath: `plugins/${pluginId}/${relativePath}` };
}

function compareEntries(a: PluginNamespaceEntry, b: PluginNamespaceEntry): number {
  return a.fullPath < b.fullPath ? -1 : a.fullPath > b.fullPath ? 1 : 0;
}

/** Construct a validated, cloned `PluginNamespaceEntry` with computed SHA-256 digest. */
export function createPluginNamespaceEntry(
  pluginId: string,
  relativePath: string,
  data: Uint8Array | string,
): PluginNamespaceEntry {
  const fullPath = buildPluginNamespacePath(pluginId, relativePath);
  if (!fullPath) {
    throw new Error(`[VALUE] Invalid plugin namespace path: plugins/${String(pluginId)}/${String(relativePath)}`);
  }
  const rel = normalizePluginRelativePath(relativePath)!;
  if (typeof data === 'string') {
    if (data.length > MAX_PLUGIN_ENTRY_BYTES) {
      throw new Error(`[VALUE] Plugin namespace entry "${fullPath}" exceeds maximum size of ${MAX_PLUGIN_ENTRY_BYTES} bytes.`);
    }
  } else if (data.byteLength > MAX_PLUGIN_ENTRY_BYTES) {
    throw new Error(
      `[VALUE] Plugin namespace entry "${fullPath}" exceeds maximum size of ${MAX_PLUGIN_ENTRY_BYTES} bytes (got ${data.byteLength}).`,
    );
  }
  const bytes = typeof data === 'string' ? TEXT_ENCODER.encode(data) : new Uint8Array(data);
  if (bytes.byteLength > MAX_PLUGIN_ENTRY_BYTES) {
    throw new Error(
      `[VALUE] Plugin namespace entry "${fullPath}" exceeds maximum size of ${MAX_PLUGIN_ENTRY_BYTES} bytes (got ${bytes.byteLength}).`,
    );
  }
  return Object.freeze({
    pluginId,
    relativePath: rel,
    fullPath,
    bytes,
    sha256: sha256Hex(bytes),
  });
}

/** Read all preserved `plugins/<plugin-id>/` entries attached to `doc` in canonical sorted path order. */
export function getPluginNamespaceEntries(doc: StudioDoc | null | undefined): readonly PluginNamespaceEntry[] {
  if (!doc || typeof doc !== 'object') return [];
  const raw = (doc as unknown as DocWithPluginNamespaces)[PLUGIN_NAMESPACE_SYMBOL];
  if (!Array.isArray(raw) || raw.length === 0) return [];
  return raw;
}

/** Read a single `plugins/<pluginId>/<relativePath>` entry attached to `doc`, if present. */
export function getPluginNamespaceEntry(
  doc: StudioDoc | null | undefined,
  pluginId: string,
  relativePath: string,
): PluginNamespaceEntry | undefined {
  const fullPath = buildPluginNamespacePath(pluginId, relativePath);
  if (!fullPath) return undefined;
  return getPluginNamespaceEntries(doc).find(e => e.fullPath === fullPath);
}

/** List metadata summaries of all preserved plugin namespace entries (optionally filtered to one `pluginId`). */
export function listPluginNamespaceEntries(
  doc: StudioDoc | null | undefined,
  pluginId?: string,
): readonly PluginNamespaceEntrySummary[] {
  const all = getPluginNamespaceEntries(doc);
  const filtered = pluginId !== undefined ? all.filter(e => e.pluginId === pluginId) : all;
  return filtered.map(e => ({
    pluginId: e.pluginId,
    relativePath: e.relativePath,
    fullPath: e.fullPath,
    byteLength: e.bytes.byteLength,
    sha256: e.sha256,
  }));
}

/** Merge two lists of plugin namespace entries (entries in `override` replace matching `fullPath`), canonically sorted. */
export function mergePluginNamespaceEntries(
  base: readonly PluginNamespaceEntry[],
  override?: readonly PluginNamespaceEntry[],
): readonly PluginNamespaceEntry[] {
  if ((!base || base.length === 0) && (!override || override.length === 0)) return [];
  // Pass 1: validate paths & enforce entry-size / entry-count / total-byte caps BEFORE copying or hashing bytes (#4073).
  const pending = new Map<
    string,
    { readonly pluginId: string; readonly relativePath: string; readonly fullPath: string; readonly rawBytes: Uint8Array }
  >();
  for (const e of base) {
    const parsed = parsePluginNamespacePath(e.fullPath);
    if (!parsed) continue;
    if (e.bytes.byteLength > MAX_PLUGIN_ENTRY_BYTES) {
      throw new Error(
        `[VALUE] Plugin namespace entry "${parsed.fullPath}" exceeds maximum size of ${MAX_PLUGIN_ENTRY_BYTES} bytes (got ${e.bytes.byteLength}).`,
      );
    }
    if (!pending.has(parsed.fullPath) && pending.size >= MAX_PLUGIN_ENTRIES_PER_DOC) {
      throw new Error(
        `[VALUE] Document exceeds maximum of ${MAX_PLUGIN_ENTRIES_PER_DOC} plugin namespace entries.`,
      );
    }
    pending.set(parsed.fullPath, {
      pluginId: parsed.pluginId,
      relativePath: parsed.relativePath,
      fullPath: parsed.fullPath,
      rawBytes: e.bytes,
    });
  }
  for (const e of override ?? []) {
    const parsed = parsePluginNamespacePath(e.fullPath);
    if (!parsed) {
      throw new Error(`[VALUE] Invalid plugin namespace path: "${e.fullPath}"`);
    }
    if (e.bytes.byteLength > MAX_PLUGIN_ENTRY_BYTES) {
      throw new Error(
        `[VALUE] Plugin namespace entry "${parsed.fullPath}" exceeds maximum size of ${MAX_PLUGIN_ENTRY_BYTES} bytes (got ${e.bytes.byteLength}).`,
      );
    }
    if (!pending.has(parsed.fullPath) && pending.size >= MAX_PLUGIN_ENTRIES_PER_DOC) {
      throw new Error(
        `[VALUE] Document exceeds maximum of ${MAX_PLUGIN_ENTRIES_PER_DOC} plugin namespace entries.`,
      );
    }
    pending.set(parsed.fullPath, {
      pluginId: parsed.pluginId,
      relativePath: parsed.relativePath,
      fullPath: parsed.fullPath,
      rawBytes: e.bytes,
    });
  }
  let totalBytes = 0;
  for (const item of pending.values()) {
    totalBytes += item.rawBytes.byteLength;
    if (totalBytes > MAX_PLUGIN_TOTAL_BYTES_PER_DOC) {
      throw new Error(
        `[VALUE] Document exceeds maximum total plugin namespace size of ${MAX_PLUGIN_TOTAL_BYTES_PER_DOC} bytes.`,
      );
    }
  }
  // Pass 2: clone & digest only after all bounds pass.
  const entries: PluginNamespaceEntry[] = [];
  for (const item of pending.values()) {
    const bytes = new Uint8Array(item.rawBytes);
    entries.push(Object.freeze({
      pluginId: item.pluginId,
      relativePath: item.relativePath,
      fullPath: item.fullPath,
      bytes,
      sha256: sha256Hex(bytes),
    }));
  }
  return Object.freeze(entries.sort(compareEntries));
}

/** Return a shallow copy of `doc` carrying the given canonically sorted plugin namespace entries without polluting JSON keys. */
export function withPluginNamespaceEntries(
  doc: StudioDoc,
  entries: readonly PluginNamespaceEntry[],
): StudioDoc {
  const normalized = mergePluginNamespaceEntries([], entries);
  const copy = { ...doc } as StudioDoc & DocWithPluginNamespaces;
  if (normalized.length > 0) {
    copy[PLUGIN_NAMESPACE_SYMBOL] = normalized;
  } else {
    delete copy[PLUGIN_NAMESPACE_SYMBOL];
  }
  return copy;
}

/** Immutably set (create or replace) an opaque payload under `plugins/<pluginId>/<relativePath>` on `doc`. */
export function setPluginNamespaceEntry(
  doc: StudioDoc,
  pluginId: string,
  relativePath: string,
  data: Uint8Array | string,
): StudioDoc {
  const entry = createPluginNamespaceEntry(pluginId, relativePath, data);
  const merged = mergePluginNamespaceEntries(getPluginNamespaceEntries(doc), [entry]);
  return withPluginNamespaceEntries(doc, merged);
}

/** Immutably remove an entry under `plugins/<pluginId>/<relativePath>` from `doc`. */
export function deletePluginNamespaceEntry(
  doc: StudioDoc,
  pluginId: string,
  relativePath: string,
): StudioDoc {
  const fullPath = buildPluginNamespacePath(pluginId, relativePath);
  if (!fullPath) return doc;
  const existing = getPluginNamespaceEntries(doc);
  if (!existing.some(e => e.fullPath === fullPath)) return doc;
  return withPluginNamespaceEntries(doc, existing.filter(e => e.fullPath !== fullPath));
}
