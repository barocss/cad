/**
 * Sandboxed WebAssembly Plugin Runtime with Content-Hash Approval & Fuel/Memory/Stack Caps (#3873).
 *
 * Pure TypeScript, zero external runtime dependencies (Node, browser, and Web Worker safe):
 * - Bounded `.zip` archive inspection (`inspectWasmPluginArchive`) that NEVER compiles or runs code
 *   and returns exact SHA-256 `approvalHash` (manifest + module) and `archiveHash` (full zip).
 * - Zero-permission-by-default approval store (`WasmPluginApprovalStore`): omitted approval or
 *   manually copied packages start at permission 0; runtime execution re-verifies exact byte hashes
 *   before every call (1-byte tamper -> `hash_mismatch`).
 * - Fresh `WebAssembly.Instance` per invocation (non-persistent guest memory), zero WASI/network
 *   imports (`net` permission unconditionally refused), bytecode-instrumented fuel/stack/memory caps
 *   enforced under host hard ceilings (`MAX_APPROVED_FUEL`, `MAX_APPROVED_MEMORY_MIB`, etc.).
 * - Poisoned-transaction invariant: any denied host command poisons the transaction even if guest
 *   code catches/ignores the failure return code.
 */
import { sha256Hex } from './sha256.js';
import {
  ALLOWED_HOST_IMPORT_MODULE,
  INTERNAL_METER_IMPORT_MODULE,
  WASM_BULK_FUEL_BYTES_PER_UNIT,
  WASM_PAGE_BYTES,
  WasmPluginError,
  concatBytes,
  encodeI32,
  encodeName,
  encodeSection,
  encodeU32,
  inspectWasmModuleStatic,
  instrumentWasmModule,
  type WasmPluginErrorCode,
  type WasmStaticSummary,
} from './wasm-bytecode.js';

// ── Host Hard Ceilings ──

export const WASM_PLUGIN_MANIFEST_SCHEMA = 'barocss-wasm-plugin-manifest' as const;
export const WASM_PLUGIN_MANIFEST_VERSION = 1 as const;

export const MAX_APPROVED_FUEL = 10_000_000;
export const MAX_APPROVED_MEMORY_MIB = 64;
export const MAX_APPROVED_STACK_DEPTH = 256;
export const MAX_APPROVED_COMMAND_CALLS = 500;
export const MAX_APPROVED_ARCHIVE_BYTES = 4 * 1024 * 1024;
export const MAX_APPROVED_MANIFEST_BYTES = 128 * 1024;
export const MAX_APPROVED_MODULE_BYTES = 2 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 64;
export const MAX_HOST_PAYLOAD_BYTES = 256 * 1024;
export const MAX_PLUGIN_LOG_ENTRIES = 128;

export const DEFAULT_WASM_PLUGIN_BUDGET: Readonly<WasmPluginBudget> = Object.freeze({
  fuel: 250_000,
  memoryMiB: 16,
  stackDepth: 64,
  maxCommandCalls: 64,
});

export const ALLOWED_WASM_COMMAND_GROUPS: ReadonlySet<string> = new Set([
  'param',
  'sketch',
  'feature',
  'boolean',
  'query',
  'inspect',
  'file:read',
]);

const FORBIDDEN_NET_PREFIXES = ['net', 'http', 'https', 'ws', 'wss', 'socket', 'tcp', 'udp', 'dns', 'fetch'];
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const ENTRY_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const EXPORT_NAME_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

// ── Manifest & UI Slot Types ──

export interface WasmPluginBudget {
  readonly fuel: number;
  readonly memoryMiB: number;
  readonly stackDepth: number;
  readonly maxCommandCalls: number;
}

export interface WasmPluginPermissions {
  readonly commandGroups: readonly string[];
  readonly allowedDirs?: readonly string[];
  readonly net?: false;
}

export interface WasmPluginJsonSchemaProperty {
  readonly type: 'number' | 'integer' | 'string' | 'boolean';
  readonly title?: string;
  readonly description?: string;
  readonly default?: number | string | boolean;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly enum?: readonly (number | string | boolean)[];
}

export interface WasmPluginInputSchema {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, WasmPluginJsonSchemaProperty>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
}

export interface WasmPluginEntrySpec {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly exportName: string;
  readonly inputSchema: WasmPluginInputSchema;
}

export interface WasmPluginRibbonGroupSpec {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly entryIds: readonly string[];
}

export interface WasmPluginTestCaseSpec {
  readonly name: string;
  readonly entryId: string;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly expectError?: string;
  readonly expectMinBodies?: number;
  readonly expectAddedNodes?: number;
  readonly expectOutput?: Readonly<Record<string, unknown>>;
}

export interface WasmPluginManifest {
  readonly schema: typeof WASM_PLUGIN_MANIFEST_SCHEMA;
  readonly version: typeof WASM_PLUGIN_MANIFEST_VERSION;
  readonly id: string;
  readonly pluginVersion: string;
  readonly name: string;
  readonly description?: string;
  readonly entry: string;
  readonly permissions: WasmPluginPermissions;
  readonly budget: WasmPluginBudget;
  readonly entries: readonly WasmPluginEntrySpec[];
  readonly ribbonGroups?: readonly WasmPluginRibbonGroupSpec[];
  readonly tests?: readonly WasmPluginTestCaseSpec[];
}

export interface WasmPluginUiSlots {
  readonly entries: readonly WasmPluginEntrySpec[];
  readonly ribbonGroups: readonly WasmPluginRibbonGroupSpec[];
}

export interface WasmPluginInspectionReport {
  readonly pluginId: string;
  readonly pluginVersion: string;
  readonly name: string;
  readonly manifest: WasmPluginManifest;
  readonly requestedPermissions: WasmPluginPermissions;
  readonly requestedBudget: WasmPluginBudget;
  readonly uiSlots: WasmPluginUiSlots;
  readonly wasmSummary: WasmStaticSummary;
  readonly archiveBytes: number;
  readonly manifestBytes: number;
  readonly moduleBytes: number;
  readonly approvalHash: string;
  readonly archiveHash: string;
}

export interface WasmPluginApprovalRecord {
  readonly pluginId: string;
  readonly pluginVersion: string;
  readonly name: string;
  readonly approved: boolean;
  readonly approvalHash: string;
  readonly archiveHash: string;
  readonly grantedCommandGroups: readonly string[];
  readonly grantedDirs: readonly string[];
  readonly approvedBudget: WasmPluginBudget;
  readonly manifest: WasmPluginManifest;
  readonly uiSlots: WasmPluginUiSlots;
  readonly installedAt: number;
}

export interface WasmPluginInstallOptions {
  /** Inspect and return hashes without storing or approving (`dryRun` or `dry_run`). */
  readonly dryRun?: boolean;
  readonly dry_run?: boolean;
  /** Explicit user approval matching the inspected `approvalHash` and `archiveHash`. */
  readonly approve?: {
    readonly approvalHash: string;
    readonly archiveHash: string;
  };
  /** Optional subset of command groups to grant (intersected with manifest requests; defaults to manifest requests when approved). */
  readonly grantedCommandGroups?: readonly string[];
  /** Optional subset of allowed directories to grant (defaults to manifest allowedDirs when approved). */
  readonly grantedDirs?: readonly string[];
  /** Optional tightened budget overrides (always clamped to host hard ceilings). */
  readonly approvedBudget?: Partial<WasmPluginBudget>;
  readonly now?: () => number;
}

export interface WasmPluginInstallResult {
  readonly dryRun: boolean;
  readonly installed: boolean;
  readonly approved: boolean;
  readonly inspection: WasmPluginInspectionReport;
  readonly record?: WasmPluginApprovalRecord;
}

export interface WasmHostCommandResult {
  readonly ok: boolean;
  readonly data?: unknown;
  readonly refusal?: {
    readonly code: string;
    readonly message: string;
  };
}

export interface WasmHostCommandContext {
  readonly grantedCommandGroups: ReadonlySet<string>;
}

export type WasmHostCommandDispatcher = (
  command: string,
  args: Readonly<Record<string, unknown>>,
  context?: WasmHostCommandContext,
) => WasmHostCommandResult;

export interface WasmPluginAuditEntry {
  readonly command: string;
  readonly group: string;
  readonly allowed: boolean;
  readonly ok: boolean;
  readonly reason?: string;
}

export interface WasmPluginExecutionMetrics {
  readonly fuelUsed: number;
  readonly fuelLimit: number;
  readonly commandCalls: number;
  readonly commandCallLimit: number;
  readonly maxCallDepth: number;
  readonly stackDepthLimit: number;
  readonly peakMemoryPages: number;
  readonly memoryPageLimit: number;
  readonly deniedMemoryGrows: number;
  readonly durationMs: number;
}

export interface WasmPluginExecutionResult {
  readonly ok: true;
  readonly pluginId: string;
  readonly entryId: string;
  readonly exitCode: number;
  readonly output: unknown;
  readonly logs: readonly string[];
  readonly auditLog: readonly WasmPluginAuditEntry[];
  readonly metrics: WasmPluginExecutionMetrics;
  readonly approvalHash: string;
  readonly archiveHash: string;
}

export interface ExecuteWasmPluginRequest {
  readonly pluginId: string;
  readonly entryId: string;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly archiveBytes: Uint8Array;
  readonly runCommand: WasmHostCommandDispatcher;
  readonly commandGroupOf?: (command: string) => string | null;
  /**
   * Controls how out-of-budget `memory.grow` probes behave:
   * - `'trap'` (default): fail-fast with `WasmPluginError('memory_exceeded')`.
   * - `'return_neg1'`: let Wasm's clamped linear memory return `-1` per spec so guest allocators
   *   (`dlmalloc`, `wee_alloc`, Rust `std::alloc`) can fall back to free lists without aborting.
   */
  readonly memoryGrowPolicy?: 'trap' | 'return_neg1';
}

// ── Pure-TS Bounded ZIP Reader & Deterministic Packer ──

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const UTF8_ENCODER = new TextEncoder();

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Bytes(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function normalizeZipEntryPath(rawPath: string): string {
  if (!rawPath || rawPath.includes('\0') || rawPath.includes('\\') || rawPath.startsWith('/')) {
    throw new WasmPluginError('invalid_archive', `Unsafe ZIP entry path "${rawPath}"`);
  }
  const parts = rawPath.split('/');
  const clean: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      throw new WasmPluginError('invalid_archive', `ZIP path traversal is forbidden ("${rawPath}")`);
    }
    clean.push(part);
  }
  if (clean.length === 0) {
    throw new WasmPluginError('invalid_archive', `Empty normalized ZIP entry path ("${rawPath}")`);
  }
  return clean.join('/');
}

async function inflateRawBounded(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new WasmPluginError('invalid_archive', 'DecompressionStream is unavailable in this runtime for deflated ZIP entries');
  }
  const copy = new Uint8Array(compressed);
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const writeDone = writer.write(copy).then(() => writer.close()).catch(() => undefined);
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.byteLength > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new WasmPluginError(
          'invalid_archive',
          `Decompressed ZIP entry exceeds maximum size (${maxBytes} bytes)`,
          { maxBytes },
        );
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    await writeDone;
    if (err instanceof WasmPluginError) throw err;
    throw new WasmPluginError(
      'invalid_archive',
      `Corrupt deflate stream in plugin archive: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  await writeDone;
  return concatBytes(chunks);
}

/**
 * Deterministic stored ZIP archive builder (fixed DOS epoch `1980-01-01 00:00:00`, sorted entry paths)
 * so identical manifests and WASM modules always produce byte-identical `archiveHash`.
 */
export function packWasmPluginArchive(
  manifest: WasmPluginManifest | string | Uint8Array,
  wasmBytes: Uint8Array,
  extraFiles: Readonly<Record<string, Uint8Array | string>> = {},
): Uint8Array {
  let manifestBytes: Uint8Array;
  let entryPath = 'plugin.wasm';
  if (manifest instanceof Uint8Array) {
    manifestBytes = manifest;
    try {
      const parsed = JSON.parse(UTF8_DECODER.decode(manifestBytes)) as { entry?: unknown };
      if (typeof parsed.entry === 'string' && parsed.entry.trim()) entryPath = normalizeZipEntryPath(parsed.entry.trim());
    } catch {
      // Allow malformed manifest packing for negative tests.
    }
  } else if (typeof manifest === 'string') {
    manifestBytes = UTF8_ENCODER.encode(manifest);
    try {
      const parsed = JSON.parse(manifest) as { entry?: unknown };
      if (typeof parsed.entry === 'string' && parsed.entry.trim()) entryPath = normalizeZipEntryPath(parsed.entry.trim());
    } catch {
      // Allow malformed manifest packing for negative tests.
    }
  } else {
    manifestBytes = UTF8_ENCODER.encode(JSON.stringify(manifest, null, 2));
    entryPath = normalizeZipEntryPath(manifest.entry);
  }

  const entriesMap = new Map<string, Uint8Array>();
  entriesMap.set('plugin.json', manifestBytes);
  entriesMap.set(entryPath, wasmBytes);
  for (const [rawName, val] of Object.entries(extraFiles)) {
    const norm = normalizeZipEntryPath(rawName);
    entriesMap.set(norm, val instanceof Uint8Array ? val : UTF8_ENCODER.encode(val));
  }

  const sortedNames = Array.from(entriesMap.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const FIXED_DOS_TIME = 0x0000;
  const FIXED_DOS_DAY = 0x0021;

  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const name of sortedNames) {
    const data = entriesMap.get(name)!;
    const nameBytes = UTF8_ENCODER.encode(name);
    const crc = crc32Bytes(data);

    const local = new Uint8Array(30 + nameBytes.byteLength);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true); // stored
    lv.setUint16(10, FIXED_DOS_TIME, true);
    lv.setUint16(12, FIXED_DOS_DAY, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.byteLength, true);
    lv.setUint32(22, data.byteLength, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    const cd = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, FIXED_DOS_TIME, true);
    cv.setUint16(14, FIXED_DOS_DAY, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.byteLength, true);
    cv.setUint32(24, data.byteLength, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);

    localParts.push(local, data);
    centralParts.push(cd);
    offset += local.byteLength + data.byteLength;
  }

  let cdSize = 0;
  for (const c of centralParts) cdSize += c.byteLength;
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, sortedNames.length, true);
  ev.setUint16(10, sortedNames.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  return concatBytes([...localParts, ...centralParts, eocd]);
}

/**
 * Reads a bounded `.zip` plugin archive without executing anything, validating EOCD,
 * central directory, CRC-32, path safety, and byte ceilings.
 */
export async function readBoundedWasmPluginZip(
  archiveBytes: Uint8Array,
  limits: {
    readonly maxArchiveBytes?: number;
    readonly maxEntries?: number;
    readonly maxEntryBytes?: number;
  } = {},
): Promise<ReadonlyMap<string, Uint8Array>> {
  const maxArchiveBytes = limits.maxArchiveBytes ?? MAX_APPROVED_ARCHIVE_BYTES;
  const maxEntries = limits.maxEntries ?? MAX_ZIP_ENTRIES;
  const maxEntryBytes = limits.maxEntryBytes ?? MAX_APPROVED_MODULE_BYTES;

  if (!(archiveBytes instanceof Uint8Array) || archiveBytes.byteLength < 22) {
    throw new WasmPluginError('invalid_archive', 'Plugin archive is not a valid ZIP container (too short)');
  }
  if (archiveBytes.byteLength > maxArchiveBytes) {
    throw new WasmPluginError(
      'budget_exceeded',
      `Plugin archive size (${archiveBytes.byteLength} bytes) exceeds hard ceiling (${maxArchiveBytes} bytes)`,
      { archiveBytes: archiveBytes.byteLength, maxArchiveBytes },
    );
  }
  if (archiveBytes[0] !== 0x50 || archiveBytes[1] !== 0x4b || archiveBytes[2] !== 0x03 || archiveBytes[3] !== 0x04) {
    throw new WasmPluginError('invalid_archive', 'Plugin archive does not begin with a valid ZIP local header');
  }

  const view = new DataView(archiveBytes.buffer, archiveBytes.byteOffset, archiveBytes.byteLength);
  const minEocdPos = Math.max(0, archiveBytes.byteLength - 65_557);
  let eocdPos = -1;
  for (let p = archiveBytes.byteLength - 22; p >= minEocdPos; p--) {
    if (view.getUint32(p, true) === 0x06054b50) {
      const commentLen = view.getUint16(p + 20, true);
      if (p + 22 + commentLen === archiveBytes.byteLength) {
        eocdPos = p;
        break;
      }
    }
  }
  if (eocdPos < 0) {
    throw new WasmPluginError('invalid_archive', 'Missing or corrupt ZIP end-of-central-directory record');
  }

  const entryCount = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  if (entryCount > maxEntries) {
    throw new WasmPluginError(
      'invalid_archive',
      `Plugin archive has ${entryCount} entries (max ${maxEntries})`,
      { entryCount, maxEntries },
    );
  }
  if (cdOffset + cdSize > eocdPos) {
    throw new WasmPluginError('invalid_archive', 'ZIP central directory exceeds archive bounds');
  }

  const files = new Map<string, Uint8Array>();
  let totalUncompressed = 0;
  let cursor = cdOffset;

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new WasmPluginError('invalid_archive', 'Truncated ZIP central directory header');
    }
    if (view.getUint32(cursor, true) !== 0x02014b50) {
      throw new WasmPluginError('invalid_archive', 'Invalid ZIP central directory signature');
    }
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compSize = view.getUint32(cursor + 20, true);
    const uncompSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);

    if (cursor + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      throw new WasmPluginError('invalid_archive', 'ZIP central directory entry out of bounds');
    }
    let rawName: string;
    try {
      rawName = UTF8_DECODER.decode(archiveBytes.subarray(cursor + 46, cursor + 46 + nameLen));
    } catch {
      throw new WasmPluginError('invalid_archive', 'Invalid UTF-8 filename in plugin archive');
    }
    cursor += 46 + nameLen + extraLen + commentLen;

    if (rawName.endsWith('/')) continue; // skip directory entry
    const normName = normalizeZipEntryPath(rawName);
    if (files.has(normName)) {
      throw new WasmPluginError('invalid_archive', `Duplicate ZIP entry "${normName}"`);
    }
    if (uncompSize > maxEntryBytes) {
      throw new WasmPluginError(
        'budget_exceeded',
        `Archive entry "${normName}" size (${uncompSize} bytes) exceeds limit (${maxEntryBytes} bytes)`,
        { entry: normName, uncompSize, maxEntryBytes },
      );
    }

    if (localOffset + 30 > cdOffset) {
      throw new WasmPluginError('invalid_archive', `ZIP local header for "${normName}" out of bounds`);
    }
    if (view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new WasmPluginError('invalid_archive', `Invalid ZIP local header signature for "${normName}"`);
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > cdOffset) {
      throw new WasmPluginError('invalid_archive', `ZIP compressed payload for "${normName}" out of bounds`);
    }
    const rawSlice = archiveBytes.subarray(dataStart, dataStart + compSize);

    let data: Uint8Array;
    if (method === 0) {
      if (compSize !== uncompSize) {
        throw new WasmPluginError('invalid_archive', `Stored ZIP entry "${normName}" size mismatch`);
      }
      data = new Uint8Array(rawSlice);
    } else if (method === 8) {
      if (compSize === 0 && uncompSize > 0) {
        throw new WasmPluginError('invalid_archive', `Corrupt deflated ZIP entry "${normName}" (zero compressed bytes)`);
      }
      if (uncompSize > 65_536 && compSize > 0 && uncompSize / compSize > 100) {
        throw new WasmPluginError(
          'budget_exceeded',
          `Archive entry "${normName}" exceeds maximum decompression ratio (potential ZIP bomb)`,
          { entry: normName, compSize, uncompSize, maxRatio: 100 },
        );
      }
      data = await inflateRawBounded(rawSlice, maxEntryBytes);
      if (data.byteLength !== uncompSize) {
        throw new WasmPluginError('invalid_archive', `Deflated ZIP entry "${normName}" length mismatch`);
      }
    } else {
      throw new WasmPluginError('invalid_archive', `Unsupported ZIP compression method ${method} for "${normName}"`);
    }

    const actualCrc = crc32Bytes(data);
    if (actualCrc !== expectedCrc) {
      throw new WasmPluginError('invalid_archive', `CRC-32 mismatch for archive entry "${normName}"`);
    }

    totalUncompressed += data.byteLength;
    if (totalUncompressed > maxArchiveBytes * 2) {
      throw new WasmPluginError('budget_exceeded', 'Total uncompressed archive payload exceeds hard safety ceiling');
    }
    files.set(normName, data);
  }

  return files;
}

// ── Manifest & Permission Validation ──

function isForbiddenNetToken(token: string): boolean {
  const lower = token.trim().toLowerCase();
  if (!lower) return false;
  for (const prefix of FORBIDDEN_NET_PREFIXES) {
    if (lower === prefix || lower.startsWith(`${prefix}:`) || lower.startsWith(`${prefix}.`) || lower.startsWith(`${prefix}_`)) {
      return true;
    }
  }
  return false;
}

function normalizeAllowedDir(raw: string): string {
  if (typeof raw !== 'string') {
    throw new WasmPluginError('invalid_manifest', `Invalid allowedDirs entry "${String(raw)}"`);
  }
  const trimmed = raw.trim().replace(/\\/g, '/');
  if (!trimmed || trimmed.includes('\0')) {
    throw new WasmPluginError('invalid_manifest', `Invalid allowedDirs entry "${raw}"`);
  }
  if (trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed)) {
    throw new WasmPluginError('invalid_manifest', `Absolute path is forbidden in allowedDirs ("${raw}")`);
  }
  const parts: string[] = [];
  let sawDot = false;
  for (const p of trimmed.split('/')) {
    if (!p) continue;
    if (p === '.') {
      sawDot = true;
      continue;
    }
    if (p === '..') {
      throw new WasmPluginError('invalid_manifest', `Path traversal is forbidden in allowedDirs ("${raw}")`);
    }
    parts.push(p);
  }
  if (parts.length === 0) {
    if (sawDot) return '.';
    throw new WasmPluginError('invalid_manifest', `Invalid allowedDirs entry "${raw}"`);
  }
  return parts.join('/');
}

function validateInputSchema(raw: unknown, entryId: string): WasmPluginInputSchema {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new WasmPluginError('invalid_manifest', `Entry "${entryId}" inputSchema must be a JSON Schema object`);
  }
  const obj = raw as Record<string, unknown>;
  if (obj.type !== 'object') {
    throw new WasmPluginError('invalid_manifest', `Entry "${entryId}" inputSchema.type must be "object"`);
  }
  if (!obj.properties || typeof obj.properties !== 'object' || Array.isArray(obj.properties)) {
    throw new WasmPluginError('invalid_manifest', `Entry "${entryId}" inputSchema.properties must be an object`);
  }
  const propsOut: Record<string, WasmPluginJsonSchemaProperty> = {};
  const allowedTypes = new Set(['number', 'integer', 'string', 'boolean']);
  for (const [k, v] of Object.entries(obj.properties as Record<string, unknown>)) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
      throw new WasmPluginError('invalid_manifest', `Entry "${entryId}" property "${k}" must be an object`);
    }
    const p = v as Record<string, unknown>;
    if (typeof p.type !== 'string' || !allowedTypes.has(p.type)) {
      throw new WasmPluginError(
        'invalid_manifest',
        `Entry "${entryId}" property "${k}" has unsupported JSON Schema type "${String(p.type)}"`,
      );
    }
    propsOut[k] = Object.freeze({
      type: p.type as WasmPluginJsonSchemaProperty['type'],
      ...(typeof p.title === 'string' ? { title: p.title } : {}),
      ...(typeof p.description === 'string' ? { description: p.description } : {}),
      ...(p.default !== undefined ? { default: p.default as number | string | boolean } : {}),
      ...(typeof p.minimum === 'number' && Number.isFinite(p.minimum) ? { minimum: p.minimum } : {}),
      ...(typeof p.maximum === 'number' && Number.isFinite(p.maximum) ? { maximum: p.maximum } : {}),
      ...(typeof p.minLength === 'number' && Number.isInteger(p.minLength) ? { minLength: p.minLength } : {}),
      ...(typeof p.maxLength === 'number' && Number.isInteger(p.maxLength) ? { maxLength: p.maxLength } : {}),
      ...(Array.isArray(p.enum) ? { enum: Object.freeze([...p.enum]) as readonly (number | string | boolean)[] } : {}),
    });
  }
  let required: readonly string[] | undefined;
  if (obj.required !== undefined) {
    if (!Array.isArray(obj.required) || !obj.required.every(x => typeof x === 'string' && x in propsOut)) {
      throw new WasmPluginError(
        'invalid_manifest',
        `Entry "${entryId}" inputSchema.required must reference declared properties`,
      );
    }
    required = Object.freeze([...obj.required]);
  }
  return Object.freeze({
    type: 'object',
    properties: Object.freeze(propsOut),
    ...(required ? { required } : {}),
    ...(typeof obj.additionalProperties === 'boolean' ? { additionalProperties: obj.additionalProperties } : {}),
  });
}

export function validateWasmPluginManifest(raw: unknown): WasmPluginManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new WasmPluginError('invalid_manifest', 'plugin.json must be a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schema !== WASM_PLUGIN_MANIFEST_SCHEMA) {
    throw new WasmPluginError(
      'invalid_manifest',
      `plugin.json schema must be "${WASM_PLUGIN_MANIFEST_SCHEMA}"`,
    );
  }
  if (obj.version !== WASM_PLUGIN_MANIFEST_VERSION) {
    throw new WasmPluginError(
      'invalid_manifest',
      `plugin.json version must be ${WASM_PLUGIN_MANIFEST_VERSION}`,
    );
  }
  if (typeof obj.id !== 'string' || !PLUGIN_ID_RE.test(obj.id.trim())) {
    throw new WasmPluginError('invalid_manifest', 'plugin.json id must be a valid lowercase identifier (2..64 chars)');
  }
  const id = obj.id.trim();
  if (typeof obj.pluginVersion !== 'string' || !SEMVER_RE.test(obj.pluginVersion.trim())) {
    throw new WasmPluginError('invalid_manifest', 'plugin.json pluginVersion must be valid semver');
  }
  const pluginVersion = obj.pluginVersion.trim();
  if (typeof obj.name !== 'string' || !obj.name.trim()) {
    throw new WasmPluginError('invalid_manifest', 'plugin.json name must be a non-empty string');
  }
  const name = obj.name.trim();
  if (typeof obj.entry !== 'string' || !obj.entry.trim().endsWith('.wasm')) {
    throw new WasmPluginError('invalid_manifest', 'plugin.json entry must point to a relative .wasm file');
  }
  const entry = normalizeZipEntryPath(obj.entry.trim());

  // Permissions — unconditionally refuse `net` requests!
  if (!obj.permissions || typeof obj.permissions !== 'object' || Array.isArray(obj.permissions)) {
    throw new WasmPluginError('invalid_manifest', 'plugin.json permissions must be an object');
  }
  const rawPerm = obj.permissions as Record<string, unknown>;
  if (rawPerm.net !== undefined && rawPerm.net !== false) {
    throw new WasmPluginError(
      'forbidden_permission',
      'Network permission (`permissions.net`) is strictly forbidden in sandboxed WASM plugins',
      { permission: 'net' },
    );
  }
  for (const extraKey of Object.keys(rawPerm)) {
    if (isForbiddenNetToken(extraKey) && extraKey !== 'net') {
      throw new WasmPluginError(
        'forbidden_permission',
        `Network/socket permission "${extraKey}" is strictly forbidden in sandboxed WASM plugins`,
        { permission: extraKey },
      );
    }
  }
  const rawCommandGroups = rawPerm.commandGroups ?? rawPerm.command_groups;
  if (!Array.isArray(rawCommandGroups)) {
    throw new WasmPluginError('invalid_manifest', 'plugin.json permissions.commandGroups must be an array of strings');
  }
  const groupSet = new Set<string>();
  for (const g of rawCommandGroups) {
    if (typeof g !== 'string' || !g.trim()) {
      throw new WasmPluginError('invalid_manifest', 'permissions.commandGroups entries must be non-empty strings');
    }
    const clean = g.trim();
    if (isForbiddenNetToken(clean)) {
      throw new WasmPluginError(
        'forbidden_permission',
        `Network permission "${clean}" is strictly forbidden in sandboxed WASM plugins`,
        { permission: clean },
      );
    }
    if (!ALLOWED_WASM_COMMAND_GROUPS.has(clean)) {
      throw new WasmPluginError(
        'invalid_manifest',
        `Unknown command group "${clean}". Allowed: ${Array.from(ALLOWED_WASM_COMMAND_GROUPS).join(', ')}`,
      );
    }
    groupSet.add(clean);
  }

  let allowedDirs: readonly string[] | undefined;
  const rawAllowedDirs = rawPerm.allowedDirs ?? rawPerm.allowed_dirs;
  if (rawAllowedDirs !== undefined) {
    if (!Array.isArray(rawAllowedDirs) || !rawAllowedDirs.every(d => typeof d === 'string')) {
      throw new WasmPluginError('invalid_manifest', 'permissions.allowedDirs must be an array of relative folder strings');
    }
    allowedDirs = Object.freeze(Array.from(new Set(rawAllowedDirs.map(normalizeAllowedDir))).sort());
  }

  // Budget — validate positive finite bounds and enforce host hard ceilings.
  const rawBudget = (obj.budget ?? {}) as Record<string, unknown>;
  if (typeof rawBudget !== 'object' || rawBudget === null || Array.isArray(rawBudget)) {
    throw new WasmPluginError('invalid_manifest', 'plugin.json budget must be an object');
  }
  const fuel = rawBudget.fuel === undefined ? DEFAULT_WASM_PLUGIN_BUDGET.fuel : Number(rawBudget.fuel);
  const memoryMiB = rawBudget.memoryMiB === undefined ? DEFAULT_WASM_PLUGIN_BUDGET.memoryMiB : Number(rawBudget.memoryMiB);
  const stackDepth = rawBudget.stackDepth === undefined ? DEFAULT_WASM_PLUGIN_BUDGET.stackDepth : Number(rawBudget.stackDepth);
  const maxCommandCalls = rawBudget.maxCommandCalls === undefined
    ? DEFAULT_WASM_PLUGIN_BUDGET.maxCommandCalls
    : Number(rawBudget.maxCommandCalls);

  if (!Number.isInteger(fuel) || fuel < 1 || fuel > MAX_APPROVED_FUEL) {
    throw new WasmPluginError(
      'budget_exceeded',
      `Requested fuel (${String(rawBudget.fuel)}) must be an integer in [1, ${MAX_APPROVED_FUEL}]`,
      { fuel, maxApprovedFuel: MAX_APPROVED_FUEL },
    );
  }
  if (!Number.isFinite(memoryMiB) || memoryMiB < 0.0625 || memoryMiB > MAX_APPROVED_MEMORY_MIB) {
    throw new WasmPluginError(
      'budget_exceeded',
      `Requested memoryMiB (${String(rawBudget.memoryMiB)}) must be in [0.0625, ${MAX_APPROVED_MEMORY_MIB}]`,
      { memoryMiB, maxApprovedMemoryMiB: MAX_APPROVED_MEMORY_MIB },
    );
  }
  if (!Number.isInteger(stackDepth) || stackDepth < 1 || stackDepth > MAX_APPROVED_STACK_DEPTH) {
    throw new WasmPluginError(
      'budget_exceeded',
      `Requested stackDepth (${String(rawBudget.stackDepth)}) must be an integer in [1, ${MAX_APPROVED_STACK_DEPTH}]`,
      { stackDepth, maxApprovedStackDepth: MAX_APPROVED_STACK_DEPTH },
    );
  }
  if (!Number.isInteger(maxCommandCalls) || maxCommandCalls < 0 || maxCommandCalls > MAX_APPROVED_COMMAND_CALLS) {
    throw new WasmPluginError(
      'budget_exceeded',
      `Requested maxCommandCalls (${String(rawBudget.maxCommandCalls)}) must be an integer in [0, ${MAX_APPROVED_COMMAND_CALLS}]`,
      { maxCommandCalls, maxApprovedCommandCalls: MAX_APPROVED_COMMAND_CALLS },
    );
  }

  // Declarative UI slots: entries + optional ribbonGroups (never executable UI code!).
  if (!Array.isArray(obj.entries) || obj.entries.length === 0) {
    throw new WasmPluginError('invalid_manifest', 'plugin.json entries must be a non-empty array');
  }
  const entryIds = new Set<string>();
  const entries: WasmPluginEntrySpec[] = [];
  for (const rawEntry of obj.entries) {
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      throw new WasmPluginError('invalid_manifest', 'Each entry in plugin.json entries must be an object');
    }
    const e = rawEntry as Record<string, unknown>;
    if (typeof e.id !== 'string' || !ENTRY_ID_RE.test(e.id.trim())) {
      throw new WasmPluginError('invalid_manifest', `Invalid plugin entry id "${String(e.id)}"`);
    }
    const eid = e.id.trim();
    if (entryIds.has(eid)) {
      throw new WasmPluginError('invalid_manifest', `Duplicate plugin entry id "${eid}"`);
    }
    entryIds.add(eid);
    if (typeof e.title !== 'string' || !e.title.trim()) {
      throw new WasmPluginError('invalid_manifest', `Entry "${eid}" title must be a non-empty string`);
    }
    const rawExportName = e.exportName ?? e.export_name;
    if (typeof rawExportName !== 'string' || !EXPORT_NAME_RE.test(rawExportName.trim())) {
      throw new WasmPluginError('invalid_manifest', `Entry "${eid}" exportName must be a valid WASM export identifier`);
    }
    const inputSchema = validateInputSchema(e.inputSchema ?? e.input_schema ?? { type: 'object', properties: {} }, eid);
    entries.push(Object.freeze({
      id: eid,
      title: e.title.trim(),
      ...(typeof e.description === 'string' ? { description: e.description } : {}),
      exportName: rawExportName.trim(),
      inputSchema,
    }));
  }

  let ribbonGroups: readonly WasmPluginRibbonGroupSpec[] | undefined;
  const rawRibbonGroups = obj.ribbonGroups ?? obj.ribbon_groups;
  if (rawRibbonGroups !== undefined) {
    if (!Array.isArray(rawRibbonGroups)) {
      throw new WasmPluginError('invalid_manifest', 'plugin.json ribbonGroups must be an array');
    }
    const groups: WasmPluginRibbonGroupSpec[] = [];
    for (const rawGrp of rawRibbonGroups) {
      if (!rawGrp || typeof rawGrp !== 'object' || Array.isArray(rawGrp)) {
        throw new WasmPluginError('invalid_manifest', 'Each ribbonGroup must be an object');
      }
      const g = rawGrp as Record<string, unknown>;
      if (typeof g.id !== 'string' || !ENTRY_ID_RE.test(g.id.trim())) {
        throw new WasmPluginError('invalid_manifest', `Invalid ribbonGroup id "${String(g.id)}"`);
      }
      if (typeof g.label !== 'string' || !g.label.trim()) {
        throw new WasmPluginError('invalid_manifest', `ribbonGroup "${g.id}" label must be non-empty`);
      }
      const rawEntryIds = g.entryIds ?? g.entry_ids;
      if (!Array.isArray(rawEntryIds) || rawEntryIds.length === 0) {
        throw new WasmPluginError('invalid_manifest', `ribbonGroup "${g.id}" entryIds must be non-empty`);
      }
      const ids: string[] = [];
      for (const refId of rawEntryIds) {
        if (typeof refId !== 'string' || !entryIds.has(refId)) {
          throw new WasmPluginError(
            'invalid_manifest',
            `ribbonGroup "${g.id}" references undeclared entryId "${String(refId)}"`,
          );
        }
        ids.push(refId);
      }
      groups.push(Object.freeze({
        id: g.id.trim(),
        label: g.label.trim(),
        ...(typeof g.icon === 'string' && g.icon.trim() ? { icon: g.icon.trim() } : {}),
        entryIds: Object.freeze(ids),
      }));
    }
    ribbonGroups = Object.freeze(groups);
  }

  let tests: readonly WasmPluginTestCaseSpec[] | undefined;
  if (obj.tests !== undefined) {
    if (!Array.isArray(obj.tests)) {
      throw new WasmPluginError('invalid_manifest', 'plugin.json tests must be an array');
    }
    const parsedTests: WasmPluginTestCaseSpec[] = [];
    for (const rawTest of obj.tests) {
      if (!rawTest || typeof rawTest !== 'object' || Array.isArray(rawTest)) {
        throw new WasmPluginError('invalid_manifest', 'Each manifest test case must be an object');
      }
      const t = rawTest as Record<string, unknown>;
      if (typeof t.name !== 'string' || !t.name.trim()) {
        throw new WasmPluginError('invalid_manifest', 'Manifest test case name must be a non-empty string');
      }
      if (typeof t.entryId !== 'string' || !entryIds.has(t.entryId)) {
        throw new WasmPluginError('invalid_manifest', `Manifest test "${t.name}" references unknown entryId "${String(t.entryId)}"`);
      }
      parsedTests.push(Object.freeze({
        name: t.name.trim(),
        entryId: t.entryId,
        ...(t.input && typeof t.input === 'object' && !Array.isArray(t.input)
          ? { input: Object.freeze({ ...(t.input as Record<string, unknown>) }) }
          : {}),
        ...(typeof t.expectError === 'string' ? { expectError: t.expectError } : {}),
        ...(typeof t.expectMinBodies === 'number' && Number.isInteger(t.expectMinBodies)
          ? { expectMinBodies: t.expectMinBodies }
          : {}),
        ...(typeof t.expectAddedNodes === 'number' && Number.isInteger(t.expectAddedNodes)
          ? { expectAddedNodes: t.expectAddedNodes }
          : {}),
        ...(t.expectOutput && typeof t.expectOutput === 'object' && !Array.isArray(t.expectOutput)
          ? { expectOutput: Object.freeze({ ...(t.expectOutput as Record<string, unknown>) }) }
          : {}),
      }));
    }
    tests = Object.freeze(parsedTests);
  }

  return Object.freeze({
    schema: WASM_PLUGIN_MANIFEST_SCHEMA,
    version: WASM_PLUGIN_MANIFEST_VERSION,
    id,
    pluginVersion,
    name,
    ...(typeof obj.description === 'string' ? { description: obj.description } : {}),
    entry,
    permissions: Object.freeze({
      commandGroups: Object.freeze(Array.from(groupSet).sort()),
      ...(allowedDirs ? { allowedDirs } : {}),
      net: false as const,
    }),
    budget: Object.freeze({
      fuel,
      memoryMiB,
      stackDepth,
      maxCommandCalls,
    }),
    entries: Object.freeze(entries),
    ...(ribbonGroups ? { ribbonGroups } : {}),
    ...(tests ? { tests } : {}),
  });
}

// ── Content Hashes & Non-Executing Inspection ──

export function computeApprovalHash(manifestBytes: Uint8Array, moduleBytes: Uint8Array): string {
  const payload = new Uint8Array(manifestBytes.byteLength + 1 + moduleBytes.byteLength);
  payload.set(manifestBytes, 0);
  payload[manifestBytes.byteLength] = 0x00;
  payload.set(moduleBytes, manifestBytes.byteLength + 1);
  return sha256Hex(payload);
}

/**
 * Bounded read-only inspection of a `.zip` WASM plugin archive.
 * NEVER compiles or executes WASM code.
 */
export async function inspectWasmPluginArchive(
  archiveBytes: Uint8Array,
): Promise<WasmPluginInspectionReport> {
  const files = await readBoundedWasmPluginZip(archiveBytes, {
    maxArchiveBytes: MAX_APPROVED_ARCHIVE_BYTES,
    maxEntries: MAX_ZIP_ENTRIES,
    maxEntryBytes: MAX_APPROVED_MODULE_BYTES,
  });

  const manifestBytes = files.get('plugin.json');
  if (!manifestBytes) {
    throw new WasmPluginError('invalid_manifest', 'Plugin archive is missing required "plugin.json" manifest');
  }
  if (manifestBytes.byteLength > MAX_APPROVED_MANIFEST_BYTES) {
    throw new WasmPluginError(
      'budget_exceeded',
      `plugin.json size (${manifestBytes.byteLength} bytes) exceeds limit (${MAX_APPROVED_MANIFEST_BYTES} bytes)`,
    );
  }

  let parsedManifest: unknown;
  try {
    parsedManifest = JSON.parse(UTF8_DECODER.decode(manifestBytes));
  } catch (err) {
    throw new WasmPluginError(
      'invalid_manifest',
      `plugin.json is not valid UTF-8 JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const manifest = validateWasmPluginManifest(parsedManifest);

  const moduleBytes = files.get(manifest.entry);
  if (!moduleBytes) {
    throw new WasmPluginError(
      'invalid_archive',
      `Plugin archive is missing declared WASM entry "${manifest.entry}"`,
      { entry: manifest.entry },
    );
  }

  const maxMemoryPages = Math.max(1, Math.floor((manifest.budget.memoryMiB * 1024 * 1024) / WASM_PAGE_BYTES));
  const wasmSummary = inspectWasmModuleStatic(moduleBytes, {
    maxMemoryPages,
    maxModuleBytes: MAX_APPROVED_MODULE_BYTES,
  });

  const exportedFuncs = new Set(wasmSummary.exports.filter(e => e.kind === 'func').map(e => e.name));
  for (const entry of manifest.entries) {
    if (!exportedFuncs.has(entry.exportName)) {
      throw new WasmPluginError(
        'invalid_wasm',
        `Manifest entry "${entry.id}" declares export "${entry.exportName}" which is not exported by "${manifest.entry}"`,
        { entryId: entry.id, exportName: entry.exportName },
      );
    }
  }

  const archiveHash = sha256Hex(archiveBytes);
  const approvalHash = computeApprovalHash(manifestBytes, moduleBytes);

  return Object.freeze({
    pluginId: manifest.id,
    pluginVersion: manifest.pluginVersion,
    name: manifest.name,
    manifest,
    requestedPermissions: manifest.permissions,
    requestedBudget: manifest.budget,
    uiSlots: Object.freeze({
      entries: manifest.entries,
      ribbonGroups: manifest.ribbonGroups ?? Object.freeze([]),
    }),
    wasmSummary,
    archiveBytes: archiveBytes.byteLength,
    manifestBytes: manifestBytes.byteLength,
    moduleBytes: moduleBytes.byteLength,
    approvalHash,
    archiveHash,
  });
}

// ── Content-Hash Approval Store (Permission 0 by Default) ──

function clampBudgetToCeiling(requested: WasmPluginBudget, overrides?: Partial<WasmPluginBudget>): WasmPluginBudget {
  const fuel = Math.min(MAX_APPROVED_FUEL, Math.max(1, Math.floor(overrides?.fuel ?? requested.fuel)));
  const memoryMiB = Math.min(MAX_APPROVED_MEMORY_MIB, Math.max(0.0625, overrides?.memoryMiB ?? requested.memoryMiB));
  const stackDepth = Math.min(MAX_APPROVED_STACK_DEPTH, Math.max(1, Math.floor(overrides?.stackDepth ?? requested.stackDepth)));
  const maxCommandCalls = Math.min(
    MAX_APPROVED_COMMAND_CALLS,
    Math.max(0, Math.floor(overrides?.maxCommandCalls ?? requested.maxCommandCalls)),
  );
  return Object.freeze({ fuel, memoryMiB, stackDepth, maxCommandCalls });
}

export class WasmPluginApprovalStore {
  private readonly records = new Map<string, WasmPluginApprovalRecord>();

  get(pluginId: string): WasmPluginApprovalRecord | undefined {
    return this.records.get(pluginId);
  }

  list(): readonly WasmPluginApprovalRecord[] {
    return Object.freeze(Array.from(this.records.values()).sort((a, b) => a.pluginId.localeCompare(b.pluginId)));
  }

  remove(pluginId: string): boolean {
    return this.records.delete(pluginId);
  }

  /**
   * Inspect, optionally dry-run, or install a WASM plugin archive.
   * - `dryRun: true`: never persists or executes; returns hashes and inspection report.
   * - Omitted `approve`: installs with **permission 0** (`approved: false`, zero granted groups/dirs).
   * - Provided `approve`: requires exact match on BOTH `approvalHash` AND `archiveHash`.
   */
  async install(
    archiveBytes: Uint8Array,
    options: WasmPluginInstallOptions = {},
  ): Promise<WasmPluginInstallResult> {
    const inspection = await inspectWasmPluginArchive(archiveBytes);

    if (options.dryRun === true || options.dry_run === true) {
      return Object.freeze({
        dryRun: true,
        installed: false,
        approved: false,
        inspection,
      });
    }

    const now = options.now ? options.now() : Date.now();
    if (!options.approve) {
      // Unapproved install / manually copied package starts at permission 0.
      const unapproved: WasmPluginApprovalRecord = Object.freeze({
        pluginId: inspection.pluginId,
        pluginVersion: inspection.pluginVersion,
        name: inspection.name,
        approved: false,
        approvalHash: inspection.approvalHash,
        archiveHash: inspection.archiveHash,
        grantedCommandGroups: Object.freeze([]),
        grantedDirs: Object.freeze([]),
        approvedBudget: clampBudgetToCeiling(inspection.requestedBudget, options.approvedBudget),
        manifest: inspection.manifest,
        uiSlots: inspection.uiSlots,
        installedAt: now,
      });
      this.records.set(unapproved.pluginId, unapproved);
      return Object.freeze({
        dryRun: false,
        installed: true,
        approved: false,
        inspection,
        record: unapproved,
      });
    }

    const expectedApproval = options.approve.approvalHash.trim().toLowerCase();
    const expectedArchive = options.approve.archiveHash.trim().toLowerCase();
    if (expectedApproval !== inspection.approvalHash || expectedArchive !== inspection.archiveHash) {
      throw new WasmPluginError(
        'hash_mismatch',
        `Plugin approval hash mismatch for "${inspection.pluginId}": archive or module bytes changed after inspection`,
        {
          pluginId: inspection.pluginId,
          expectedApprovalHash: expectedApproval,
          actualApprovalHash: inspection.approvalHash,
          expectedArchiveHash: expectedArchive,
          actualArchiveHash: inspection.archiveHash,
        },
      );
    }

    const requestedGroups = new Set(inspection.requestedPermissions.commandGroups);
    const grantedGroups = options.grantedCommandGroups
      ? options.grantedCommandGroups.filter(g => requestedGroups.has(g) && !isForbiddenNetToken(g))
      : [...inspection.requestedPermissions.commandGroups];

    const requestedDirs = new Set(inspection.requestedPermissions.allowedDirs ?? []);
    const grantedDirs = options.grantedDirs
      ? options.grantedDirs.map(normalizeAllowedDir).filter(d => requestedDirs.has(d))
      : [...(inspection.requestedPermissions.allowedDirs ?? [])];

    const approvedRecord: WasmPluginApprovalRecord = Object.freeze({
      pluginId: inspection.pluginId,
      pluginVersion: inspection.pluginVersion,
      name: inspection.name,
      approved: true,
      approvalHash: inspection.approvalHash,
      archiveHash: inspection.archiveHash,
      grantedCommandGroups: Object.freeze(Array.from(new Set(grantedGroups)).sort()),
      grantedDirs: Object.freeze(Array.from(new Set(grantedDirs)).sort()),
      approvedBudget: clampBudgetToCeiling(inspection.requestedBudget, options.approvedBudget),
      manifest: inspection.manifest,
      uiSlots: inspection.uiSlots,
      installedAt: now,
    });
    this.records.set(approvedRecord.pluginId, approvedRecord);
    return Object.freeze({
      dryRun: false,
      installed: true,
      approved: true,
      inspection,
      record: approvedRecord,
    });
  }

  /**
   * Re-verifies exact runtime archive & manifest+module hashes before every execution.
   */
  async verifyForExecution(
    pluginId: string,
    liveArchiveBytes: Uint8Array,
  ): Promise<{ readonly record: WasmPluginApprovalRecord; readonly manifestBytes: Uint8Array; readonly moduleBytes: Uint8Array }> {
    const record = this.records.get(pluginId);
    if (!record || !record.approved) {
      throw new WasmPluginError(
        'approval_required',
        `Plugin "${pluginId}" has not been explicitly approved with matching content hashes (permission level 0)`,
        { pluginId },
      );
    }

    const liveArchiveHash = sha256Hex(liveArchiveBytes);
    if (liveArchiveHash !== record.archiveHash) {
      throw new WasmPluginError(
        'hash_mismatch',
        `Runtime archiveHash mismatch for plugin "${pluginId}": package bytes were modified after approval`,
        { pluginId, expectedArchiveHash: record.archiveHash, actualArchiveHash: liveArchiveHash },
      );
    }

    const files = await readBoundedWasmPluginZip(liveArchiveBytes);
    const manifestBytes = files.get('plugin.json');
    const moduleBytes = files.get(record.manifest.entry);
    if (!manifestBytes || !moduleBytes) {
      throw new WasmPluginError('hash_mismatch', `Runtime archive for "${pluginId}" is missing manifest or WASM module`);
    }

    const liveApprovalHash = computeApprovalHash(manifestBytes, moduleBytes);
    if (liveApprovalHash !== record.approvalHash) {
      throw new WasmPluginError(
        'hash_mismatch',
        `Runtime approvalHash mismatch for plugin "${pluginId}": manifest or WASM bytes changed after approval`,
        { pluginId, expectedApprovalHash: record.approvalHash, actualApprovalHash: liveApprovalHash },
      );
    }

    return { record, manifestBytes, moduleBytes };
  }
}

// ── Input Validation & Path Containment ──

function validateEntryInput(
  schema: WasmPluginInputSchema,
  rawInput: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  const input = rawInput ?? {};
  const out: Record<string, unknown> = {};

  for (const [key, prop] of Object.entries(schema.properties)) {
    const val = input[key] === undefined ? prop.default : input[key];
    if (val === undefined) continue;

    if (prop.type === 'number') {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new WasmPluginError('input_invalid', `Input "${key}" must be a finite number`);
      }
      if (prop.minimum !== undefined && val < prop.minimum) {
        throw new WasmPluginError('input_invalid', `Input "${key}" (${val}) is below minimum ${prop.minimum}`);
      }
      if (prop.maximum !== undefined && val > prop.maximum) {
        throw new WasmPluginError('input_invalid', `Input "${key}" (${val}) exceeds maximum ${prop.maximum}`);
      }
    } else if (prop.type === 'integer') {
      if (typeof val !== 'number' || !Number.isInteger(val)) {
        throw new WasmPluginError('input_invalid', `Input "${key}" must be an integer`);
      }
      if (prop.minimum !== undefined && val < prop.minimum) {
        throw new WasmPluginError('input_invalid', `Input "${key}" (${val}) is below minimum ${prop.minimum}`);
      }
      if (prop.maximum !== undefined && val > prop.maximum) {
        throw new WasmPluginError('input_invalid', `Input "${key}" (${val}) exceeds maximum ${prop.maximum}`);
      }
    } else if (prop.type === 'string') {
      if (typeof val !== 'string') {
        throw new WasmPluginError('input_invalid', `Input "${key}" must be a string`);
      }
      if (prop.minLength !== undefined && val.length < prop.minLength) {
        throw new WasmPluginError('input_invalid', `Input "${key}" length is below minLength ${prop.minLength}`);
      }
      if (prop.maxLength !== undefined && val.length > prop.maxLength) {
        throw new WasmPluginError('input_invalid', `Input "${key}" length exceeds maxLength ${prop.maxLength}`);
      }
    } else if (prop.type === 'boolean') {
      if (typeof val !== 'boolean') {
        throw new WasmPluginError('input_invalid', `Input "${key}" must be a boolean`);
      }
    }
    if (prop.enum && !prop.enum.includes(val as number | string | boolean)) {
      throw new WasmPluginError('input_invalid', `Input "${key}" must be one of: ${prop.enum.join(', ')}`);
    }
    out[key] = val;
  }

  for (const req of schema.required ?? []) {
    if (out[req] === undefined) {
      throw new WasmPluginError('input_invalid', `Missing required plugin input "${req}"`);
    }
  }
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(input)) {
      if (!(key in schema.properties)) {
        throw new WasmPluginError('input_invalid', `Unexpected plugin input property "${key}"`);
      }
    }
  }
  return out;
}

export function isRelativePathWithinAllowedDirs(
  rawPath: string,
  allowedDirs: readonly string[],
): boolean {
  if (!rawPath || typeof rawPath !== 'string' || rawPath.includes('\0')) return false;
  const trimmed = rawPath.trim();
  if (!trimmed) return false;
  const slashNorm = trimmed.replace(/\\/g, '/');
  if (slashNorm.startsWith('/') || /^[A-Za-z]:/.test(slashNorm)) return false;
  const segments = slashNorm.split('/');
  const clean: string[] = [];
  for (const seg of segments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') return false;
    clean.push(seg);
  }
  if (clean.length === 0) return false;
  const canonical = clean.join('/');
  for (const rawDir of allowedDirs) {
    let dir: string;
    try {
      dir = normalizeAllowedDir(rawDir);
    } catch {
      continue;
    }
    if (dir === '.') return true;
    if (canonical === dir || canonical.startsWith(`${dir}/`)) return true;
  }
  return false;
}

export function defaultCommandGroupOf(command: string): string | null {
  const c = command.trim();
  if (c === 'set_param' || c === 'delete_param') return 'param';
  if (c === 'add_sketch') return 'sketch';
  if (
    c === 'add_extrude' ||
    c === 'add_revolve' ||
    c === 'add_fillet' ||
    c === 'add_chamfer' ||
    c === 'add_shell' ||
    c === 'add_hole' ||
    c === 'add_translate' ||
    c === 'add_rotate' ||
    c === 'add_node' ||
    c === 'update_node' ||
    c === 'suppress_node'
  ) {
    return 'feature';
  }
  if (c === 'add_union' || c === 'add_difference' || c === 'add_intersect') return 'boolean';
  if (c === 'list_nodes' || c === 'get_params') return 'query';
  if (c === 'inspect_bodies') return 'inspect';
  if (c === 'read_file') return 'file:read';
  return null;
}

// ── Internal Metering Trap Signals ──

class FuelExceededSignal extends Error {
  constructor(readonly fuelUsed: number, readonly fuelLimit: number) {
    super(`WASM plugin exceeded fuel budget (${fuelUsed} > ${fuelLimit})`);
  }
}

class StackExceededSignal extends Error {
  constructor(readonly depth: number, readonly limit: number) {
    super(`WASM plugin exceeded call stack depth (${depth} > ${limit})`);
  }
}

class MemoryExceededSignal extends Error {
  constructor(readonly requestedPages: number, readonly maxPages: number) {
    super(`WASM plugin exceeded memory ceiling (${requestedPages} pages > ${maxPages} pages)`);
  }
}

// ── Sandboxed Fresh-Instance Execution ──

/**
 * Executes an approved WASM plugin entry in a brand-new sandboxed `WebAssembly.Instance`
 * (non-persistent guest memory) with strict content-hash re-verification, fuel/memory/stack caps,
 * capability-gated `barocss_host.commands_run`, and poisoned-transaction enforcement.
 */
export async function executeWasmPlugin(
  store: WasmPluginApprovalStore,
  request: ExecuteWasmPluginRequest,
): Promise<WasmPluginExecutionResult> {
  const t0 = Date.now();
  const { record, moduleBytes } = await store.verifyForExecution(request.pluginId, request.archiveBytes);

  const entrySpec = record.manifest.entries.find(e => e.id === request.entryId);
  if (!entrySpec) {
    throw new WasmPluginError('input_invalid', `Plugin "${record.pluginId}" has no declared entry "${request.entryId}"`);
  }
  const validatedInput = validateEntryInput(entrySpec.inputSchema, request.input);
  const inputBytes = UTF8_ENCODER.encode(JSON.stringify(validatedInput));
  if (inputBytes.byteLength > MAX_HOST_PAYLOAD_BYTES) {
    throw new WasmPluginError('budget_exceeded', `Serialized plugin input exceeds ${MAX_HOST_PAYLOAD_BYTES} bytes`);
  }

  const budget = record.approvedBudget;
  const maxMemoryPages = Math.max(1, Math.floor((budget.memoryMiB * 1024 * 1024) / WASM_PAGE_BYTES));
  const instrumentedBytes = instrumentWasmModule(moduleBytes, {
    maxMemoryPages,
    maxModuleBytes: MAX_APPROVED_MODULE_BYTES,
  });

  const grantedGroupSet = new Set(record.grantedCommandGroups);
  const commandContext: WasmHostCommandContext = Object.freeze({
    grantedCommandGroups: new Set(record.grantedCommandGroups),
  });
  const commandGroupOf = request.commandGroupOf ?? defaultCommandGroupOf;

  let fuelUsed = 0;
  let callDepth = 0;
  let maxCallDepth = 0;
  let commandCalls = 0;
  let peakMemoryPages = 0;
  let deniedMemoryGrows = 0;
  const memoryGrowPolicy = request.memoryGrowPolicy ?? 'trap';
  let guestMemory: WebAssembly.Memory | null = null;
  let guestOutput: unknown = null;
  const logs: string[] = [];
  const auditLog: WasmPluginAuditEntry[] = [];
  let poisonError: WasmPluginError | null = null;

  const poison = (err: WasmPluginError): void => {
    if (!poisonError) poisonError = err;
  };

  const getMemoryView = (): Uint8Array => {
    if (!guestMemory) {
      throw new WasmPluginError('invalid_wasm', 'WASM plugin attempted host memory I/O without exporting linear "memory"');
    }
    const pages = Math.floor(guestMemory.buffer.byteLength / WASM_PAGE_BYTES);
    if (pages > peakMemoryPages) peakMemoryPages = pages;
    return new Uint8Array(guestMemory.buffer);
  };

  const readGuestSlice = (ptr: number, len: number): Uint8Array => {
    const p = ptr >>> 0;
    const n = len >>> 0;
    if (n > MAX_HOST_PAYLOAD_BYTES) {
      throw new WasmPluginError('budget_exceeded', `Host I/O buffer length (${n}) exceeds ${MAX_HOST_PAYLOAD_BYTES} bytes`);
    }
    const mem = getMemoryView();
    if (p + n > mem.byteLength) {
      throw new WasmPluginError('wasm_trap', `Guest memory slice [${p}, ${p + n}) out of bounds (${mem.byteLength})`);
    }
    return mem.slice(p, p + n);
  };

  const writeGuestSlice = (ptr: number, cap: number, payload: Uint8Array): number => {
    const p = ptr >>> 0;
    const c = cap >>> 0;
    const mem = getMemoryView();
    if (p + c > mem.byteLength) {
      throw new WasmPluginError('wasm_trap', `Guest destination slice [${p}, ${p + c}) out of bounds (${mem.byteLength})`);
    }
    if (payload.byteLength > c) {
      return -2; // caller buffer too small
    }
    mem.set(payload, p);
    return payload.byteLength;
  };

  const importObject: WebAssembly.Imports = {
    [INTERNAL_METER_IMPORT_MODULE]: {
      tick(cost: number): void {
        const delta = Math.max(1, cost | 0);
        fuelUsed += delta;
        if (fuelUsed > budget.fuel) {
          throw new FuelExceededSignal(fuelUsed, budget.fuel);
        }
      },
      enter(): void {
        callDepth++;
        if (callDepth > maxCallDepth) maxCallDepth = callDepth;
        if (callDepth > budget.stackDepth) {
          throw new StackExceededSignal(callDepth, budget.stackDepth);
        }
      },
      exit(): void {
        if (callDepth > 0) callDepth--;
      },
      check_grow(deltaPages: number, currentPages: number): number {
        const delta = deltaPages >>> 0;
        const current = currentPages >>> 0;
        const target = current + delta;
        if (delta > maxMemoryPages || target > maxMemoryPages) {
          deniedMemoryGrows++;
          if (memoryGrowPolicy === 'return_neg1') {
            return deltaPages;
          }
          throw new MemoryExceededSignal(target, maxMemoryPages);
        }
        if (target > peakMemoryPages) peakMemoryPages = target;
        return deltaPages;
      },
      check_bulk(length: number): number {
        const n = length >>> 0;
        const cost = Math.max(1, Math.ceil(n / WASM_BULK_FUEL_BYTES_PER_UNIT));
        fuelUsed += cost;
        if (fuelUsed > budget.fuel) {
          throw new FuelExceededSignal(fuelUsed, budget.fuel);
        }
        return length;
      },
    },
    [ALLOWED_HOST_IMPORT_MODULE]: {
      read_input(dstPtr: number, dstCap: number): number {
        return writeGuestSlice(dstPtr, dstCap, inputBytes);
      },
      write_output(srcPtr: number, srcLen: number): number {
        const raw = readGuestSlice(srcPtr, srcLen);
        try {
          guestOutput = JSON.parse(UTF8_DECODER.decode(raw));
          return raw.byteLength;
        } catch {
          poison(new WasmPluginError('invalid_wasm', 'Plugin write_output payload must be valid UTF-8 JSON'));
          return -1;
        }
      },
      log(srcPtr: number, srcLen: number): void {
        if (logs.length >= MAX_PLUGIN_LOG_ENTRIES) return;
        const raw = readGuestSlice(srcPtr, Math.min(srcLen >>> 0, 4096));
        try {
          logs.push(UTF8_DECODER.decode(raw));
        } catch {
          logs.push('[invalid utf-8 log]');
        }
      },
      commands_run(reqPtr: number, reqLen: number, respPtr: number, respCap: number): number {
        commandCalls++;
        if (commandCalls > budget.maxCommandCalls) {
          const err = new WasmPluginError(
            'command_limit_exceeded',
            `Plugin "${record.pluginId}" exceeded maxCommandCalls (${budget.maxCommandCalls})`,
            { commandCalls, maxCommandCalls: budget.maxCommandCalls },
          );
          poison(err);
          const errBytes = UTF8_ENCODER.encode(JSON.stringify({ ok: false, error: err.toJSON() }));
          if (respCap > 0) writeGuestSlice(respPtr, respCap, errBytes);
          return -1;
        }

        let parsed: { command?: unknown; args?: unknown };
        try {
          const reqBytes = readGuestSlice(reqPtr, reqLen);
          parsed = JSON.parse(UTF8_DECODER.decode(reqBytes)) as { command?: unknown; args?: unknown };
        } catch {
          const err = new WasmPluginError('input_invalid', 'commands_run payload must be valid UTF-8 JSON');
          poison(err);
          return -1;
        }

        const command = typeof parsed.command === 'string' ? parsed.command.trim() : '';
        const args = (parsed.args && typeof parsed.args === 'object' && !Array.isArray(parsed.args))
          ? (parsed.args as Record<string, unknown>)
          : {};

        if (!command) {
          const err = new WasmPluginError('input_invalid', 'commands_run requires a non-empty `command` string');
          poison(err);
          return -1;
        }

        if (isForbiddenNetToken(command)) {
          const err = new WasmPluginError(
            'forbidden_permission',
            `Network command "${command}" is unconditionally blocked in sandboxed WASM plugins`,
            { command },
          );
          auditLog.push(Object.freeze({ command, group: 'net', allowed: false, ok: false, reason: err.code }));
          poison(err);
          const errBytes = UTF8_ENCODER.encode(JSON.stringify({ ok: false, error: err.toJSON() }));
          if (respCap > 0) writeGuestSlice(respPtr, respCap, errBytes);
          return -1;
        }

        const group = commandGroupOf(command);
        if (!group || !grantedGroupSet.has(group)) {
          const err = new WasmPluginError(
            'missing_permission',
            `Plugin "${record.pluginId}" lacks required permission group "${group ?? 'unknown'}" for command "${command}"`,
            { pluginId: record.pluginId, command, requiredGroup: group ?? 'unknown' },
          );
          auditLog.push(Object.freeze({ command, group: group ?? 'unknown', allowed: false, ok: false, reason: err.code }));
          poison(err);
          const errBytes = UTF8_ENCODER.encode(JSON.stringify({ ok: false, error: err.toJSON() }));
          if (respCap > 0) writeGuestSlice(respPtr, respCap, errBytes);
          return -1;
        }

        if (group === 'file:read') {
          const targetPath = typeof args.path === 'string' ? args.path.trim() : '';
          if (!isRelativePathWithinAllowedDirs(targetPath, record.grantedDirs)) {
            const err = new WasmPluginError(
              'path_denied',
              `File access "${targetPath}" is outside approved plugin allowedDirs`,
              { pluginId: record.pluginId, path: targetPath, allowedDirs: record.grantedDirs },
            );
            auditLog.push(Object.freeze({ command, group, allowed: false, ok: false, reason: err.code }));
            poison(err);
            const errBytes = UTF8_ENCODER.encode(JSON.stringify({ ok: false, error: err.toJSON() }));
            if (respCap > 0) writeGuestSlice(respPtr, respCap, errBytes);
            return -1;
          }
        }

        const result = request.runCommand(command, args, commandContext);
        if (!result.ok) {
          const errCode: WasmPluginErrorCode =
            result.refusal?.code === 'PATH_DENIED' || result.refusal?.code === 'path_denied'
              ? 'path_denied'
              : result.refusal?.code === 'MISSING_PERMISSION' || result.refusal?.code === 'missing_permission'
                ? 'missing_permission'
                : 'transaction_poisoned';
          const err = new WasmPluginError(
            errCode,
            `Host command "${command}" refused: ${result.refusal?.message ?? 'command failed'}`,
            { command, refusal: result.refusal },
          );
          auditLog.push(Object.freeze({ command, group, allowed: true, ok: false, reason: result.refusal?.code ?? 'refused' }));
          poison(err);
          const errBytes = UTF8_ENCODER.encode(JSON.stringify({ ok: false, refusal: result.refusal }));
          if (respCap > 0) writeGuestSlice(respPtr, respCap, errBytes);
          return -1;
        }

        auditLog.push(Object.freeze({ command, group, allowed: true, ok: true }));
        const respBytes = UTF8_ENCODER.encode(JSON.stringify({ ok: true, data: result.data ?? null }));
        return respCap > 0 ? writeGuestSlice(respPtr, respCap, respBytes) : respBytes.byteLength;
      },
    },
  };

  let instance: WebAssembly.Instance;
  try {
    const compiled = new WebAssembly.Module(instrumentedBytes as BufferSource);
    instance = new WebAssembly.Instance(compiled, importObject);
  } catch (err) {
    if (err instanceof WasmPluginError) throw err;
    throw new WasmPluginError(
      'invalid_wasm',
      `Failed to compile/instantiate sandboxed WASM module: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const exportedMemory = instance.exports.memory;
  if (exportedMemory instanceof WebAssembly.Memory) {
    guestMemory = exportedMemory;
    peakMemoryPages = Math.max(peakMemoryPages, Math.floor(exportedMemory.buffer.byteLength / WASM_PAGE_BYTES));
  }

  const entryFn = instance.exports[entrySpec.exportName];
  if (typeof entryFn !== 'function') {
    throw new WasmPluginError(
      'invalid_wasm',
      `WASM export "${entrySpec.exportName}" is not a callable function`,
    );
  }

  let exitCode = 0;
  try {
    const rawRet = (entryFn as () => unknown)();
    exitCode = typeof rawRet === 'number' ? rawRet : 0;
  } catch (err) {
    if (err instanceof FuelExceededSignal) {
      throw new WasmPluginError('fuel_exceeded', err.message, {
        fuelUsed: err.fuelUsed,
        fuelLimit: err.fuelLimit,
      });
    }
    if (err instanceof StackExceededSignal) {
      throw new WasmPluginError('stack_exceeded', err.message, {
        stackDepth: err.depth,
        stackDepthLimit: err.limit,
      });
    }
    if (err instanceof MemoryExceededSignal) {
      throw new WasmPluginError('memory_exceeded', err.message, {
        requestedPages: err.requestedPages,
        memoryPageLimit: err.maxPages,
      });
    }
    if (err instanceof WasmPluginError) {
      throw err;
    }
    throw new WasmPluginError(
      'wasm_trap',
      `WASM plugin trapped during "${entrySpec.exportName}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // CRITICAL POISON CHECK: even if guest caught/ignored a denied host call and returned 0, refuse!
  if (poisonError !== null) {
    const root: WasmPluginError = poisonError;
    throw new WasmPluginError(
      root.code === 'missing_permission' ||
      root.code === 'forbidden_permission' ||
      root.code === 'path_denied' ||
      root.code === 'command_limit_exceeded'
        ? root.code
        : 'transaction_poisoned',
      `Transaction poisoned by denied host call (${root.code}): ${root.message}`,
      {
        poisoned: true,
        rootCode: root.code,
        ...(root.details ? { rootDetails: root.details } : {}),
      },
      { cause: root },
    );
  }

  if (exitCode !== 0) {
    throw new WasmPluginError(
      'wasm_trap',
      `WASM plugin entry "${entrySpec.id}" exited with non-zero status ${exitCode}`,
      { exitCode },
    );
  }

  return Object.freeze({
    ok: true as const,
    pluginId: record.pluginId,
    entryId: entrySpec.id,
    exitCode,
    output: guestOutput,
    logs: Object.freeze(logs),
    auditLog: Object.freeze(auditLog),
    metrics: Object.freeze({
      fuelUsed,
      fuelLimit: budget.fuel,
      commandCalls,
      commandCallLimit: budget.maxCommandCalls,
      maxCallDepth,
      stackDepthLimit: budget.stackDepth,
      peakMemoryPages,
      memoryPageLimit: maxMemoryPages,
      deniedMemoryGrows,
      durationMs: Math.max(0, Date.now() - t0),
    }),
    approvalHash: record.approvalHash,
    archiveHash: record.archiveHash,
  });
}

// ── Zero-Dependency Minimal WASM Module Builder (for Tests & Fixtures) ──

export interface CommandRunnerWasmModuleSpec {
  /** Exported function name (default: `'run'`). */
  readonly exportName?: string;
  /** Initial linear memory pages (default: `1`). */
  readonly initialPages?: number;
  /** Optional declared max memory pages. */
  readonly maxPages?: number;
  /** Sequence of JSON command requests to invoke via `barocss_host.commands_run`. */
  readonly commands: readonly { readonly command: string; readonly args?: Readonly<Record<string, unknown>> }[];
  /** Optional JSON output to write via `barocss_host.write_output`. */
  readonly output?: unknown;
  /** If true, ignores `-1` return codes from `commands_run` and still returns `0` (tests poison enforcement!). */
  readonly swallowErrors?: boolean;
}

/**
 * Pure-TS builder that emits a genuine, valid WebAssembly v1 binary module which calls
 * `barocss_host.commands_run` for each command in `spec.commands` and optionally emits JSON output.
 */
export function buildCommandRunnerWasmModule(spec: CommandRunnerWasmModuleSpec): Uint8Array {
  const exportName = spec.exportName ?? 'run';
  const initialPages = spec.initialPages ?? 1;
  const maxPages = spec.maxPages;
  const swallowErrors = spec.swallowErrors === true;

  const hasOutput = spec.output !== undefined;

  // Pack all request payloads + output payload into linear memory starting at offset 1024.
  // Response scratch buffer lives at offset 0..1023.
  const dataBlobs: Array<{ offset: number; bytes: Uint8Array }> = [];
  let cursor = 1024;
  const cmdSlices: Array<{ offset: number; len: number }> = [];
  for (const cmd of spec.commands) {
    const bytes = UTF8_ENCODER.encode(JSON.stringify({ command: cmd.command, args: cmd.args ?? {} }));
    dataBlobs.push({ offset: cursor, bytes });
    cmdSlices.push({ offset: cursor, len: bytes.byteLength });
    cursor += bytes.byteLength + 8;
  }
  let outputSlice: { offset: number; len: number } | null = null;
  if (hasOutput) {
    const outBytes = UTF8_ENCODER.encode(JSON.stringify(spec.output));
    dataBlobs.push({ offset: cursor, bytes: outBytes });
    outputSlice = { offset: cursor, len: outBytes.byteLength };
    cursor += outBytes.byteLength + 8;
  }

  const neededPages = Math.max(initialPages, Math.ceil((cursor + 1024) / WASM_PAGE_BYTES));

  // Types:
  // 0: (i32, i32, i32, i32) -> (i32)  [commands_run]
  // 1: (i32, i32) -> (i32)            [write_output]
  // 2: () -> (i32)                    [run]
  const typeSection = encodeSection(
    1,
    concatBytes([
      encodeU32(3),
      new Uint8Array([0x60, 0x04, 0x7f, 0x7f, 0x7f, 0x7f, 0x01, 0x7f]),
      new Uint8Array([0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f]),
      new Uint8Array([0x60, 0x00, 0x01, 0x7f]),
    ]),
  );

  // Imports:
  // func 0: barocss_host.commands_run (type 0)
  // func 1: barocss_host.write_output (type 1) [if hasOutput]
  const importChunks: Uint8Array[] = [
    encodeU32(hasOutput ? 2 : 1),
    encodeName(ALLOWED_HOST_IMPORT_MODULE), encodeName('commands_run'), new Uint8Array([0x00]), encodeU32(0),
  ];
  if (hasOutput) {
    importChunks.push(
      encodeName(ALLOWED_HOST_IMPORT_MODULE), encodeName('write_output'), new Uint8Array([0x00]), encodeU32(1),
    );
  }
  const importSection = encodeSection(2, concatBytes(importChunks));

  // Function section: 1 defined function (type 2) at index (hasOutput ? 2 : 1).
  const runFuncIdx = hasOutput ? 2 : 1;
  const funcSection = encodeSection(3, concatBytes([encodeU32(1), encodeU32(2)]));

  // Memory section
  const memLimits = maxPages !== undefined
    ? concatBytes([new Uint8Array([0x01]), encodeU32(neededPages), encodeU32(Math.max(neededPages, maxPages))])
    : concatBytes([new Uint8Array([0x00]), encodeU32(neededPages)]);
  const memorySection = encodeSection(5, concatBytes([encodeU32(1), memLimits]));

  // Export section: memory (0) + exportName (runFuncIdx)
  const exportSection = encodeSection(
    7,
    concatBytes([
      encodeU32(2),
      encodeName('memory'), new Uint8Array([0x02]), encodeU32(0),
      encodeName(exportName), new Uint8Array([0x00]), encodeU32(runFuncIdx),
    ]),
  );

  // Code section for run():
  // For each command: call commands_run(off, len, 0, 1024); if !swallowErrors && result < 0 -> return 1; else drop.
  const bodyChunks: Uint8Array[] = [encodeU32(0)]; // 0 locals
  for (const s of cmdSlices) {
    bodyChunks.push(
      new Uint8Array([0x41]), encodeI32(s.offset),
      new Uint8Array([0x41]), encodeI32(s.len),
      new Uint8Array([0x41]), encodeI32(0),
      new Uint8Array([0x41]), encodeI32(1024),
      new Uint8Array([0x10]), encodeU32(0), // call commands_run
    );
    if (swallowErrors) {
      bodyChunks.push(new Uint8Array([0x1a])); // drop (intentionally swallows error!)
    } else {
      bodyChunks.push(
        new Uint8Array([0x41]), encodeI32(0),
        new Uint8Array([0x48]),             // i32.lt_s
        new Uint8Array([0x04, 0x40]),       // if void
        new Uint8Array([0x41]), encodeI32(1),
        new Uint8Array([0x0f]),             // return 1
        new Uint8Array([0x0b]),             // end if
      );
    }
  }
  if (outputSlice) {
    bodyChunks.push(
      new Uint8Array([0x41]), encodeI32(outputSlice.offset),
      new Uint8Array([0x41]), encodeI32(outputSlice.len),
      new Uint8Array([0x10]), encodeU32(1), // call write_output
      new Uint8Array([0x1a]),               // drop
    );
  }
  bodyChunks.push(
    new Uint8Array([0x41]), encodeI32(0), // return 0
    new Uint8Array([0x0b]),               // end func
  );
  const funcBody = concatBytes(bodyChunks);
  const codeSection = encodeSection(10, concatBytes([encodeU32(1), encodeU32(funcBody.byteLength), funcBody]));

  // Data section
  const dataChunks: Uint8Array[] = [encodeU32(dataBlobs.length)];
  for (const blob of dataBlobs) {
    dataChunks.push(
      encodeU32(0), // active segment mem 0
      new Uint8Array([0x41]), encodeI32(blob.offset), new Uint8Array([0x0b]),
      encodeU32(blob.bytes.byteLength),
      blob.bytes,
    );
  }
  const dataSection = encodeSection(11, concatBytes(dataChunks));

  return concatBytes([
    new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
    typeSection,
    importSection,
    funcSection,
    memorySection,
    exportSection,
    codeSection,
    dataSection,
  ]);
}

/**
 * Pure-TS builder for hostile/adversarial WASM modules used by headless tests & verification:
 * - `'infinite-loop'`: `(loop (br 0))` -> triggers `fuel_exceeded`
 * - `'memory-grow'`: grows memory by `growPages` -> triggers `memory_exceeded`
 * - `'stack-overflow'`: direct self-recursion -> triggers `stack_exceeded`
 * - `'wasi-import'`: imports `wasi_snapshot_preview1.fd_write` -> triggers `forbidden_import`
 * - `'start-section'`: defines a WASM start section -> triggers `invalid_wasm`
 * - `'huge-table'`: declares a table exceeding `MAX_WASM_TABLE_ELEMENTS` -> triggers `memory_exceeded`
 * - `'bulk-memory-fill'`: executes `memory.fill` over `bulkBytes` (looped by default) -> triggers `fuel_exceeded`
 * - `'bulk-memory-copy'`: executes `memory.copy` over `bulkBytes` (looped by default) -> triggers `fuel_exceeded`
 */
export function buildAdversarialWasmModule(
  kind:
    | 'infinite-loop'
    | 'memory-grow'
    | 'stack-overflow'
    | 'wasi-import'
    | 'start-section'
    | 'huge-table'
    | 'bulk-memory-fill'
    | 'bulk-memory-copy',
  options: {
    readonly exportName?: string;
    readonly growPages?: number;
    readonly initialPages?: number;
    readonly tableElements?: number;
    readonly bulkBytes?: number;
    readonly loop?: boolean;
  } = {},
): Uint8Array {
  const exportName = options.exportName ?? 'run';
  const header = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const typeVoidToI32 = new Uint8Array([0x60, 0x00, 0x01, 0x7f]);
  const typeVoid = new Uint8Array([0x60, 0x00, 0x00]);

  if (kind === 'huge-table') {
    const tableSize = options.tableElements ?? 100_000_000;
    const typeSec = encodeSection(1, concatBytes([encodeU32(1), typeVoidToI32]));
    const funcSec = encodeSection(3, concatBytes([encodeU32(1), encodeU32(0)]));
    const tableSec = encodeSection(4, concatBytes([encodeU32(1), new Uint8Array([0x70, 0x00]), encodeU32(tableSize)]));
    const expSec = encodeSection(7, concatBytes([encodeU32(1), encodeName(exportName), new Uint8Array([0x00]), encodeU32(0)]));
    const body = concatBytes([encodeU32(0), new Uint8Array([0x41, 0x00, 0x0b])]);
    const codeSec = encodeSection(10, concatBytes([encodeU32(1), encodeU32(body.byteLength), body]));
    return concatBytes([header, typeSec, funcSec, tableSec, expSec, codeSec]);
  }

  if (kind === 'wasi-import') {
    const typeSec = encodeSection(1, concatBytes([encodeU32(2), new Uint8Array([0x60, 0x04, 0x7f, 0x7f, 0x7f, 0x7f, 0x01, 0x7f]), typeVoidToI32]));
    const impSec = encodeSection(2, concatBytes([
      encodeU32(1),
      encodeName('wasi_snapshot_preview1'), encodeName('fd_write'), new Uint8Array([0x00]), encodeU32(0),
    ]));
    const funcSec = encodeSection(3, concatBytes([encodeU32(1), encodeU32(1)]));
    const expSec = encodeSection(7, concatBytes([encodeU32(1), encodeName(exportName), new Uint8Array([0x00]), encodeU32(1)]));
    const body = concatBytes([encodeU32(0), new Uint8Array([0x41, 0x00, 0x0b])]);
    const codeSec = encodeSection(10, concatBytes([encodeU32(1), encodeU32(body.byteLength), body]));
    return concatBytes([header, typeSec, impSec, funcSec, expSec, codeSec]);
  }

  if (kind === 'start-section') {
    const typeSec = encodeSection(1, concatBytes([encodeU32(2), typeVoid, typeVoidToI32]));
    const funcSec = encodeSection(3, concatBytes([encodeU32(2), encodeU32(0), encodeU32(1)]));
    const expSec = encodeSection(7, concatBytes([encodeU32(1), encodeName(exportName), new Uint8Array([0x00]), encodeU32(1)]));
    const startSec = encodeSection(8, encodeU32(0));
    const b0 = concatBytes([encodeU32(0), new Uint8Array([0x0b])]);
    const b1 = concatBytes([encodeU32(0), new Uint8Array([0x41, 0x00, 0x0b])]);
    const codeSec = encodeSection(10, concatBytes([encodeU32(2), encodeU32(b0.byteLength), b0, encodeU32(b1.byteLength), b1]));
    return concatBytes([header, typeSec, funcSec, expSec, startSec, codeSec]);
  }

  const typeSec = encodeSection(1, concatBytes([encodeU32(1), typeVoidToI32]));
  const funcSec = encodeSection(3, concatBytes([encodeU32(1), encodeU32(0)]));
  const bulkBytes = options.bulkBytes ?? 16 * 1024 * 1024;
  const defaultInitialPages =
    kind === 'bulk-memory-fill' || kind === 'bulk-memory-copy'
      ? Math.max(1, Math.ceil(bulkBytes / WASM_PAGE_BYTES))
      : 1;
  const initialPages = options.initialPages ?? defaultInitialPages;
  const memSec = encodeSection(5, concatBytes([encodeU32(1), new Uint8Array([0x00]), encodeU32(initialPages)]));
  const expSec = encodeSection(7, concatBytes([
    encodeU32(2),
    encodeName('memory'), new Uint8Array([0x02]), encodeU32(0),
    encodeName(exportName), new Uint8Array([0x00]), encodeU32(0),
  ]));

  let body: Uint8Array;
  if (kind === 'infinite-loop') {
    // (loop (br 0)) (i32.const 0)
    body = concatBytes([
      encodeU32(0),
      new Uint8Array([0x03, 0x40, 0x0c, 0x00, 0x0b, 0x41, 0x00, 0x0b]),
    ]);
  } else if (kind === 'memory-grow') {
    const growPages = options.growPages ?? 512;
    body = concatBytes([
      encodeU32(0),
      new Uint8Array([0x41]), encodeI32(growPages),
      new Uint8Array([0x40, 0x00, 0x1a, 0x41, 0x00, 0x0b]),
    ]);
  } else if (kind === 'bulk-memory-fill') {
    const loop = options.loop ?? true;
    const fillOp = concatBytes([
      new Uint8Array([0x41, 0x00]), // dst = 0
      new Uint8Array([0x41]), encodeI32(0xaa), // val = 0xaa
      new Uint8Array([0x41]), encodeI32(bulkBytes), // len = bulkBytes
      new Uint8Array([0xfc, 0x0b, 0x00]), // memory.fill mem 0
    ]);
    body = concatBytes(
      loop
        ? [encodeU32(0), new Uint8Array([0x03, 0x40]), fillOp, new Uint8Array([0x0c, 0x00, 0x0b, 0x41, 0x00, 0x0b])]
        : [encodeU32(0), fillOp, new Uint8Array([0x41, 0x00, 0x0b])],
    );
  } else if (kind === 'bulk-memory-copy') {
    const loop = options.loop ?? true;
    const copyOp = concatBytes([
      new Uint8Array([0x41, 0x00]), // dst = 0
      new Uint8Array([0x41, 0x00]), // src = 0
      new Uint8Array([0x41]), encodeI32(bulkBytes), // len = bulkBytes
      new Uint8Array([0xfc, 0x0a, 0x00, 0x00]), // memory.copy dst=0 src=0
    ]);
    body = concatBytes(
      loop
        ? [encodeU32(0), new Uint8Array([0x03, 0x40]), copyOp, new Uint8Array([0x0c, 0x00, 0x0b, 0x41, 0x00, 0x0b])]
        : [encodeU32(0), copyOp, new Uint8Array([0x41, 0x00, 0x0b])],
    );
  } else {
    // stack-overflow: call self (func 0) unconditionally
    body = concatBytes([
      encodeU32(0),
      new Uint8Array([0x10, 0x00, 0x0b]),
    ]);
  }
  const codeSec = encodeSection(10, concatBytes([encodeU32(1), encodeU32(body.byteLength), body]));
  return concatBytes([header, typeSec, funcSec, memSec, expSec, codeSec]);
}
