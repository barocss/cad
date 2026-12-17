import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { bracketedCode } from '@barocss/cad/api';
import { readStudioFile, validateSafeSave, validateSafeSaveSync, type EncodeStudioFileOptions, type SafeSaveReport } from '@barocss/cad-model/engine/container';
import type { BcadMigrationWarning, StudioDocMigrationResult } from '@barocss/cad-model/engine/schemaMigration';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { isRefusal } from '@barocss/cad-model/engine/refusal';
import { sha256Hex } from '@barocss/cad-model/util/digest';

/** Typed deterministic refusal emitted by barocss-cad CLI and structured MCP tools. */
export interface CliRefusal {
  code: string;
  message: string;
  details?: Record<string, unknown>;
  hint?: string;
}

/** Deterministic CLI/MCP result error wrapper carrying a typed refusal. */
export class CliRefusalError extends Error {
  readonly refusal: CliRefusal;

  constructor(refusal: CliRefusal) {
    super(`[${refusal.code}] ${refusal.message}`);
    this.name = 'CliRefusalError';
    this.refusal = refusal;
  }
}

/** Rounds a floating-point number deterministically and normalizes `-0` to `0`. */
export function roundNum(value: number, digits = 6): number {
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Rounds a 3D numeric tuple deterministically. */
export function roundVec3(vec: readonly number[], digits = 6): [number, number, number] {
  return [roundNum(vec[0] ?? 0, digits), roundNum(vec[1] ?? 0, digits), roundNum(vec[2] ?? 0, digits)];
}

/** Strips an optional leading `[CODE] ` prefix from a refusal message. */
export function stripCodePrefix(message: string): string {
  return message.replace(/^\[[A-Z0-9_]+\]\s*/, '').trim();
}

/** Normalizes any thrown value or friendly error into a typed `CliRefusal`. */
export function toCliRefusal(error: unknown, fallbackCode = 'CLI_ERROR'): CliRefusal {
  if (error instanceof CliRefusalError) return error.refusal;
  if (isRefusal(error)) {
    return {
      code: error.code,
      message: stripCodePrefix(error.message),
      ...(error.details ? { details: error.details } : {}),
    };
  }
  if (error && typeof error === 'object' && 'code' in error && 'title' in error) {
    const f = error as { code?: string; title?: string; detail?: string; hint?: string; feature?: string };
    const title = typeof f.title === 'string' ? f.title : fallbackCode;
    return {
      code: typeof f.code === 'string' && f.code ? f.code : fallbackCode,
      message: typeof f.detail === 'string' && f.detail ? `${title}: ${f.detail}` : title,
      ...(typeof f.hint === 'string' && f.hint ? { hint: f.hint } : {}),
      ...(typeof f.feature === 'string' && f.feature ? { details: { feature: f.feature } } : {}),
    };
  }
  if (error instanceof Error) {
    const code = bracketedCode(error.message) ?? fallbackCode;
    return {
      code,
      message: stripCodePrefix(error.message),
    };
  }
  const text = String(error);
  const code = bracketedCode(text) ?? fallbackCode;
  return {
    code,
    message: stripCodePrefix(text),
  };
}

export interface LoadBcadDocumentOptions {
  /** Write automatic `.bcad.bak` backup to disk when migrating legacy v0-v2 files (default: `true`). */
  readonly writeBackupOnMigrate?: boolean;
  /** Include source schema version in `.bak` filename (e.g. `part.v2.bcad.bak`). */
  readonly includeVersionInBackupName?: boolean;
}

export interface LoadedBcadDocument {
  ok: true;
  path: string;
  doc: StudioDoc;
  notes: string[];
  backupPath?: string;
  migration?: StudioDocMigrationResult;
  warnings?: readonly BcadMigrationWarning[];
  forwardCompatibilityWarning?: string;
}

/** Loads and validates (or migrates legacy v0-v2 with `.bak` backup) a `.bcad` or JSON Studio document from disk. */
export async function loadBcadDocument(
  filePath: string,
  options: LoadBcadDocumentOptions = {},
): Promise<LoadedBcadDocument | { ok: false; refusal: CliRefusal }> {
  const abs = resolve(filePath);
  if (!existsSync(abs)) {
    return {
      ok: false,
      refusal: {
        code: 'DOCUMENT_NOT_FOUND',
        message: `Document file does not exist: ${filePath}`,
        details: { path: abs },
      },
    };
  }
  try {
    const bytes = readFileSync(abs);
    let writtenBackupPath: string | undefined;
    const shouldWriteBackup = options.writeBackupOnMigrate !== false;
    const loaded = await readStudioFile(bytes, {
      filePath: abs,
      includeVersionInBackupName: options.includeVersionInBackupName,
      onBackupCreated: (snapshot) => {
        if (shouldWriteBackup) {
          const written = writeAtomicBytes(snapshot.backupPath, snapshot.content);
          writtenBackupPath = written.path;
        }
      },
    });
    if ('error' in loaded) {
      return {
        ok: false,
        refusal: {
          code: 'INVALID_DOCUMENT',
          message: loaded.error,
          details: { path: abs },
        },
      };
    }
    return {
      ok: true,
      path: abs,
      doc: loaded.doc,
      notes: loaded.notes ?? [],
      ...(writtenBackupPath ? { backupPath: writtenBackupPath } : {}),
      ...(loaded.migration ? { migration: loaded.migration } : {}),
      ...(loaded.warnings ? { warnings: loaded.warnings } : {}),
      ...(loaded.forwardCompatibilityWarning ? { forwardCompatibilityWarning: loaded.forwardCompatibilityWarning } : {}),
    };
  } catch (error) {
    return {
      ok: false,
      refusal: toCliRefusal(error, 'INVALID_DOCUMENT'),
    };
  }
}

/** Atomically writes bytes or UTF-8 text to disk via an exclusive CSPRNG temp file in the destination folder, refusing symlink targets. */
export function writeAtomicBytes(filePath: string, data: Uint8Array | string): { path: string; bytes: number; sha256: string } {
  const abs = resolve(filePath);
  try {
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) {
      throw new CliRefusalError({
        code: 'SYMLINK_WRITE_DENIED',
        message: `Refusing to atomically overwrite symbolic link target: ${abs}`,
        details: { path: abs },
      });
    }
  } catch (err) {
    if (err instanceof CliRefusalError) throw err;
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
  }
  const dir = dirname(abs);
  mkdirSync(dir, { recursive: true });
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const tmp = join(dir, `.barocss-cad-${process.pid}-${randomUUID()}.tmp`);
  let fd: number | null = null;
  try {
    fd = openSync(tmp, 'wx', 0o600);
    writeFileSync(fd, bytes);
    closeSync(fd);
    fd = null;
    renameSync(tmp, abs);
  } catch (error) {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore fd close errors */ }
    }
    try { unlinkSync(tmp); } catch { /* ignore cleanup errors */ }
    throw error;
  }
  return {
    path: abs,
    bytes: bytes.byteLength,
    sha256: sha256Hex(bytes),
  };
}

export interface SavedBcadDocument {
  path: string;
  bytes: number;
  sha256: string;
  safeSave: SafeSaveReport;
}

function buildSafeSaveRefusalError(
  filePath: string,
  failure: Extract<Awaited<ReturnType<typeof validateSafeSave>>, { ok: false }>,
): CliRefusalError {
  return new CliRefusalError({
    code: 'SAFE_SAVE_FAILED',
    message: failure.reason,
    hint: 'Fix or roll back the invalid document state before saving; no bytes were written and any existing file on disk is unchanged.',
    details: {
      safeSave: true,
      stage: failure.stage,
      format: failure.format,
      reason: failure.reason,
      sourceCode: failure.code,
      ...(failure.details ?? {}),
      filePath: resolve(filePath),
    },
  });
}

/** Validates round-trip integrity synchronously and atomically writes a `StudioDoc` to `.bcad` format. */
export function saveBcadDocument(filePath: string, doc: StudioDoc, options?: EncodeStudioFileOptions): SavedBcadDocument {
  const checked = validateSafeSaveSync(doc, options);
  if (!checked.ok) throw buildSafeSaveRefusalError(filePath, checked);
  const written = writeAtomicBytes(filePath, checked.bytes);
  return { ...written, safeSave: checked.report };
}

/** Validates full async round-trip integrity (including SHA-256 blob hashes) before atomically writing `.bcad`. */
export async function saveBcadDocumentSafe(filePath: string, doc: StudioDoc, options?: EncodeStudioFileOptions): Promise<SavedBcadDocument> {
  const checked = await validateSafeSave(doc, options);
  if (!checked.ok) throw buildSafeSaveRefusalError(filePath, checked);
  const written = writeAtomicBytes(filePath, checked.bytes);
  return {
    ...written,
    safeSave: {
      ok: true,
      format: checked.format,
      byteLength: checked.byteLength,
      chunks: checked.chunks,
      blobs: checked.blobs,
      notes: checked.notes,
    },
  };
}
