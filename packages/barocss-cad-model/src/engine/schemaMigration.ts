// Backward-Compatible `.bcad` Schema Migration Pipeline + Automatic `.bcad.bak` Backup (#3480).
//
// Guarantees that user `.bcad` files from any legacy schema (v0/no-schema, v1, v2) upgrade
// deterministically to the current schema (v3 standard, v4 when explicit routeBundles are present)
// without file-open refusals, produces an automatic `.bcad.bak` safety snapshot before migrating,
// and emits a graceful forward-compatibility warning (instead of a hard refusal) when an older
// app opens a newer schema (v5+).
//
// Zero `node:*` or DOM globals: filesystem/storage persistence is injected via `onBackupCreated`
// so this pipeline works identically in browser, Electron, CLI, and headless workers.

import { prefixDoc } from '../doc/graph';
import { withIds } from '../doc/ids';
import type { StudioDoc } from '../doc/types';
import { isObj as sm_isObj } from '../util/guards';
import { readStudioDocValue } from './migrate';
import { upgradeLegacyShellCorners } from './shellCornerPolicy';

/** Standard native `.bcad` schema version (matching `SCHEMA` in `migrate.ts`). */
export const CURRENT_BCAD_SCHEMA = 3 as const;
/** Maximum `.bcad` schema version supported natively (v4 adds explicit `routeBundles`). */
export const MAX_BCAD_SCHEMA = 4 as const;
export const MIN_NATIVE_BCAD_SCHEMA = 3 as const;

export type BcadMigrationSeverity = 'info' | 'warning';

export interface BcadMigrationWarning {
  readonly code:
    | 'LEGACY_SCHEMA_MIGRATED'
    | 'NEWER_SCHEMA_DETECTED'
    | 'LEGACY_BODY_KEY_REMAPPED'
    | 'LEGACY_PARAMETER_SANITIZED'
    | 'MISSING_FIELD_DEFAULTED'
    | 'UNKNOWN_FUTURE_FEATURE_PRESERVED';
  readonly severity: BcadMigrationSeverity;
  readonly message: string;
  readonly path?: string;
}

export interface BcadMigrationStepRecord {
  readonly fromSchema: number;
  readonly toSchema: number;
  readonly summary: string;
  readonly changes: readonly string[];
}

export interface BcadBackupSnapshot {
  /** Suggested backup file path (e.g. `part.bcad.bak` or `part.v2.bcad.bak`). */
  readonly backupPath: string;
  /** Original file path if provided. */
  readonly originalPath?: string;
  /** Exact verbatim pre-migration `.bcad` JSON text. */
  readonly content: string;
  /** Byte length (UTF-8) of `content`. */
  readonly byteLength: number;
  /** Deterministic FNV-1a 64-bit hex digest of `content` for integrity verification. */
  readonly digest: string;
  /** Schema version detected in the original file prior to migration. */
  readonly fromSchema: number;
  /** Target schema version being migrated to. */
  readonly toSchema: number;
  /** ISO-8601 timestamp recorded when the backup snapshot was created. */
  readonly createdAt: string;
}

export interface MigrateStudioDocOptions {
  /** Target schema to migrate up to (defaults to v3, or v4 when `routeBundles` are present). */
  readonly targetSchema?: 3 | 4;
  /** Original file path used to derive the automatic `.bcad.bak` snapshot path. */
  readonly filePath?: string;
  /** Explicit ISO-8601 timestamp for deterministic backup snapshots in tests. */
  readonly timestamp?: string;
  /** Include schema version in backup filename (e.g. `model.v2.bcad.bak`). Defaults to `false` (`model.bcad.bak`). */
  readonly includeVersionInBackupName?: boolean;
  /** Optional sink called synchronously before migration completes to persist the `.bcad.bak` snapshot. */
  readonly onBackupCreated?: (backup: BcadBackupSnapshot) => void;
}

export interface StudioDocMigrationResult {
  readonly doc: StudioDoc;
  readonly fromSchema: number;
  readonly toSchema: number;
  readonly migrated: boolean;
  /** True when the input file had a schema newer than `MAX_BCAD_SCHEMA` and was opened in graceful compatibility mode. */
  readonly isNewerSchema: boolean;
  /** Graceful user-facing banner message when opening a file saved by a newer studio version. */
  readonly forwardCompatibilityWarning: string | null;
  /** Automatic `.bcad.bak` safety snapshot produced before migrating legacy schemas (null if no migration occurred). */
  readonly backup: BcadBackupSnapshot | null;
  /** Ordered deterministic migration steps applied (`v0->v1`, `v1->v2`, `v2->v3`, `v3->v4`). */
  readonly steps: readonly BcadMigrationStepRecord[];
  /** Human-readable migration notes. */
  readonly notes: readonly string[];
  /** Structured warnings for UI banners and diagnostics. */
  readonly warnings: readonly BcadMigrationWarning[];
}

export interface ReadStudioDocWithMigrationResult extends StudioDocMigrationResult {
  /** Whether the migrated document also passes strict `readStudioDocValue` validation. */
  readonly strictlyValid: boolean;
  /** Validation message if strict validation flagged a newer-schema feature or legacy anomaly. */
  readonly validationNote?: string;
}

// ---- Internal Top-Level Helpers (Zero Nested Named Closures) ------------------------------------------

function sm_cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const FNV1A_64_OFFSET = 0xcbf29ce484222325n;
const FNV1A_64_PRIME = 0x100000001b3n;
const FNV1A_64_MASK = 0xffffffffffffffffn;

function sm_fnv1a64UpdateByte(hash: bigint, byte: number): bigint {
  return ((hash ^ BigInt(byte & 0xff)) * FNV1A_64_PRIME) & FNV1A_64_MASK;
}

/** Standard 64-bit FNV-1a hex digest over exact UTF-8 bytes (zero Node/DOM globals). */
function sm_fnv1a64Hex(text: string): string {
  let hash = FNV1A_64_OFFSET;
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
        i += 1;
      }
    }
    if (cp < 0x80) {
      hash = sm_fnv1a64UpdateByte(hash, cp);
    } else if (cp < 0x800) {
      hash = sm_fnv1a64UpdateByte(hash, 0xc0 | (cp >> 6));
      hash = sm_fnv1a64UpdateByte(hash, 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      hash = sm_fnv1a64UpdateByte(hash, 0xe0 | (cp >> 12));
      hash = sm_fnv1a64UpdateByte(hash, 0x80 | ((cp >> 6) & 0x3f));
      hash = sm_fnv1a64UpdateByte(hash, 0x80 | (cp & 0x3f));
    } else {
      hash = sm_fnv1a64UpdateByte(hash, 0xf0 | (cp >> 18));
      hash = sm_fnv1a64UpdateByte(hash, 0x80 | ((cp >> 12) & 0x3f));
      hash = sm_fnv1a64UpdateByte(hash, 0x80 | ((cp >> 6) & 0x3f));
      hash = sm_fnv1a64UpdateByte(hash, 0x80 | (cp & 0x3f));
    }
  }
  return hash.toString(16).padStart(16, '0');
}

function sm_utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const cp = text.charCodeAt(i);
    if (cp < 0x80) bytes += 1;
    else if (cp < 0x800) bytes += 2;
    else if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else bytes += 3;
  }
  return bytes;
}

/** Computes the canonical `.bcad.bak` backup path for a source file path. */
export function bcadBackupPathOf(
  filePath?: string,
  fromSchema?: number,
  includeVersion = false,
): string {
  const base = filePath && filePath.trim().length > 0 ? filePath.trim() : 'untitled.bcad';
  if (includeVersion && fromSchema !== undefined) {
    if (base.endsWith('.bcad')) {
      return `${base.slice(0, -5)}.v${fromSchema}.bcad.bak`;
    }
    return `${base}.v${fromSchema}.bak`;
  }
  if (base.endsWith('.bcad.bak')) return base;
  return `${base}.bak`;
}

/**
 * Creates a deterministic `.bcad.bak` safety snapshot containing the exact pre-migration file
 * content, UTF-8 byte length, integrity digest, and schema transition metadata.
 */
export function createBcadBackupSnapshot(
  rawContent: string | Record<string, unknown>,
  fromSchema: number,
  toSchema: number,
  options?: {
    readonly filePath?: string;
    readonly timestamp?: string;
    readonly includeVersionInBackupName?: boolean;
  },
): BcadBackupSnapshot {
  const content = typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent, null, 2);
  const backupPath = bcadBackupPathOf(options?.filePath, fromSchema, options?.includeVersionInBackupName ?? false);
  return {
    backupPath,
    ...(options?.filePath ? { originalPath: options.filePath } : {}),
    content,
    byteLength: sm_utf8ByteLength(content),
    digest: sm_fnv1a64Hex(content),
    fromSchema,
    toSchema,
    createdAt: options?.timestamp ?? '1970-01-01T00:00:00.000Z',
  };
}

function sm_detectRawSchema(raw: Record<string, unknown>): number {
  if (raw.schema === undefined || raw.schema === null) return 0;
  const n = Number(raw.schema);
  if (!Number.isInteger(n) || n < 0) return 0;
  return n;
}

function sm_defaultTargetSchema(raw: unknown): 3 | 4 {
  if (!sm_isObj(raw)) return CURRENT_BCAD_SCHEMA;
  if (Array.isArray(raw.routeBundles) && raw.routeBundles.length > 0) return MAX_BCAD_SCHEMA;
  if (raw.schema === 4) return MAX_BCAD_SCHEMA;
  return CURRENT_BCAD_SCHEMA;
}

function sm_migrateV0ToV1(
  o: Record<string, unknown>,
  warnings: BcadMigrationWarning[],
): BcadMigrationStepRecord {
  const changes: string[] = [];
  if (o.format !== 'barocss-cad-model') {
    o.format = 'barocss-cad-model';
    changes.push('Set format to "barocss-cad-model"');
    warnings.push({
      code: 'MISSING_FIELD_DEFAULTED',
      severity: 'info',
      message: 'Legacy file was missing format header; defaulted to "barocss-cad-model".',
      path: 'format',
    });
  }
  if (o.units !== 'mm') {
    o.units = 'mm';
    changes.push('Normalized units to "mm"');
    warnings.push({
      code: 'MISSING_FIELD_DEFAULTED',
      severity: 'info',
      message: 'Legacy file was missing units; defaulted to millimetres ("mm").',
      path: 'units',
    });
  }
  if (!sm_isObj(o.parameters)) {
    o.parameters = {};
    changes.push('Initialized empty parameters map');
  }
  if (!Array.isArray(o.nodes)) {
    o.nodes = [];
    changes.push('Initialized empty nodes array');
  }
  if (!sm_isObj(o.outputs)) {
    o.outputs = {};
    changes.push('Initialized empty outputs map');
  }
  o.schema = 1;
  return {
    fromSchema: 0,
    toSchema: 1,
    summary: 'Normalized unversioned legacy document header to schema v1',
    changes,
  };
}

function sm_migrateV1ToV2(
  o: Record<string, unknown>,
  warnings: BcadMigrationWarning[],
): BcadMigrationStepRecord {
  const changes: string[] = [];
  const params = sm_isObj(o.parameters) ? (o.parameters as Record<string, unknown>) : {};
  const cleanParams: Record<string, number> = {};
  for (const [k, v] of Object.entries(params)) {
    const num = typeof v === 'number' ? v : Number(v);
    if (Number.isFinite(num)) {
      cleanParams[k] = num;
    } else {
      changes.push(`Sanitized non-finite legacy parameter "${k}" -> 0`);
      cleanParams[k] = 0;
      warnings.push({
        code: 'LEGACY_PARAMETER_SANITIZED',
        severity: 'warning',
        message: `Legacy parameter "${k}" had non-numeric value ${JSON.stringify(v)}; defaulted to 0 so the file can open safely.`,
        path: `parameters.${k}`,
      });
    }
  }
  o.parameters = cleanParams;

  const nodes = Array.isArray(o.nodes) ? (o.nodes as Record<string, unknown>[]) : [];
  let maxSerial = typeof o.nextId === 'number' && Number.isInteger(o.nextId) && o.nextId >= 0 ? o.nextId : 0;
  const usedIds = new Set<string>();
  const needsAssign: number[] = [];

  // Pass 1: collect all existing valid n<k> IDs and highest serial; flag missing/invalid/duplicate IDs
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!sm_isObj(node)) continue;
    if (typeof node.id === 'string' && /^n(\d+)$/.test(node.id)) {
      const serial = Number(node.id.slice(1));
      if (serial > maxSerial) maxSerial = serial;
      if (usedIds.has(node.id)) {
        needsAssign.push(i);
      } else {
        usedIds.add(node.id);
      }
    } else {
      needsAssign.push(i);
    }
  }

  // Pass 2: assign guaranteed collision-free n<k> IDs
  for (let k = 0; k < needsAssign.length; k++) {
    const node = nodes[needsAssign[k]];
    maxSerial += 1;
    const nextNodeId = `n${maxSerial}`;
    node.id = nextNodeId;
    usedIds.add(nextNodeId);
  }
  if (needsAssign.length > 0) {
    changes.push(`Assigned stable feature IDs to ${needsAssign.length} legacy node(s)`);
  }
  o.nextId = maxSerial;
  o.schema = 2;
  return {
    fromSchema: 1,
    toSchema: 2,
    summary: 'Sanitized legacy parameters and assigned deterministic feature IDs (v1 -> v2)',
    changes,
  };
}

function sm_remapLegacyBodyKey(
  key: string,
  nodes: readonly Record<string, unknown>[],
): string | null {
  const match = /^(?:body_?|#)?(\d+)$/.exec(key);
  if (!match) return null;
  const idx = Number(match[1]);
  if (!Number.isInteger(idx) || idx < 0 || idx >= nodes.length) return null;
  const node = nodes[idx];
  if (sm_isObj(node) && typeof node.id === 'string' && /^n(\d+)$/.test(node.id)) {
    return `b${node.id.slice(1)}`;
  }
  return `b${idx + 1}`;
}

function sm_migrateV2ToV3(
  o: Record<string, unknown>,
  warnings: BcadMigrationWarning[],
): BcadMigrationStepRecord {
  const changes: string[] = [];
  const nodes = Array.isArray(o.nodes) ? (o.nodes as Record<string, unknown>[]) : [];

  if (sm_isObj(o.bodies)) {
    const oldBodies = o.bodies as Record<string, unknown>;
    const newBodies: Record<string, unknown> = {};
    let remapped = 0;
    for (const [k, v] of Object.entries(oldBodies)) {
      const mapped = sm_remapLegacyBodyKey(k, nodes);
      if (mapped && mapped !== k && !Object.hasOwn(oldBodies, mapped)) {
        newBodies[mapped] = v;
        remapped += 1;
        warnings.push({
          code: 'LEGACY_BODY_KEY_REMAPPED',
          severity: 'info',
          message: `Remapped legacy body key "${k}" to stable feature-ID body key "${mapped}".`,
          path: `bodies.${k}`,
        });
      } else {
        newBodies[k] = v;
      }
    }
    if (remapped > 0) {
      o.bodies = newBodies;
      changes.push(`Remapped ${remapped} legacy index-based body key(s) to stable b<k> keys`);
    }
  }

  const shellNotes: string[] = [];
  const upgradedShell = upgradeLegacyShellCorners(o as unknown as StudioDoc, shellNotes);
  if (shellNotes.length > 0) {
    o.nodes = upgradedShell.nodes;
    for (let i = 0; i < shellNotes.length; i++) changes.push(shellNotes[i]);
  }

  o.schema = 3;
  return {
    fromSchema: 2,
    toSchema: 3,
    summary: 'Upgraded index-based body keys and legacy shell corners to schema v3',
    changes,
  };
}

function sm_migrateV3ToV4(
  o: Record<string, unknown>,
): BcadMigrationStepRecord {
  const changes: string[] = [];
  if (o.routeBundles !== undefined && !Array.isArray(o.routeBundles)) {
    o.routeBundles = [];
    changes.push('Normalized malformed routeBundles field to empty array');
  }
  o.schema = 4;
  return {
    fromSchema: 3,
    toSchema: 4,
    summary: 'Upgraded schema v3 document to schema v4 (explicit route bundle support)',
    changes,
  };
}

function sm_downgradeV4ToV3(
  o: Record<string, unknown>,
  warnings: BcadMigrationWarning[],
): BcadMigrationStepRecord {
  const changes: string[] = [];
  if (Object.hasOwn(o, 'routeBundles')) {
    const bundleCount = Array.isArray(o.routeBundles) ? o.routeBundles.length : 0;
    delete o.routeBundles;
    changes.push(
      bundleCount > 0
        ? `Removed ${bundleCount} routeBundle(s) unsupported in schema v3`
        : 'Removed routeBundles field for schema v3 compatibility',
    );
    warnings.push({
      code: 'LEGACY_SCHEMA_MIGRATED',
      severity: 'warning',
      message: bundleCount > 0
        ? `Downgraded schema v4 document to v3 and stripped ${bundleCount} routeBundle(s) unsupported in v3.`
        : 'Downgraded schema v4 document to v3 and removed routeBundles field.',
      path: 'routeBundles',
    });
  }
  o.schema = 3;
  return {
    fromSchema: 4,
    toSchema: 3,
    summary: 'Downgraded schema v4 document to schema v3 (removed routeBundles)',
    changes,
  };
}

function sm_migrateNestedDocs(
  o: Record<string, unknown>,
  warnings: BcadMigrationWarning[],
): boolean {
  let nestedMigrated = false;
  if (Array.isArray(o.instances)) {
    for (let i = 0; i < o.instances.length; i++) {
      const inst = o.instances[i];
      if (!sm_isObj(inst) || !sm_isObj(inst.doc)) continue;
      // Nested documents cannot carry route bundles (schema >= 4 is forbidden on nested docs).
      const sub = migrateStudioDoc(inst.doc, { targetSchema: 3 });
      inst.doc = sub.doc;
      if (sub.migrated) nestedMigrated = true;
      for (let w = 0; w < sub.warnings.length; w++) {
        const sw = sub.warnings[w];
        warnings.push({
          ...sw,
          path: sw.path ? `instances[${i}].doc.${sw.path}` : `instances[${i}].doc`,
        });
      }
    }
  }
  if (sm_isObj(o.pendingParts)) {
    for (const [id, pending] of Object.entries(o.pendingParts)) {
      if (!sm_isObj(pending) || !sm_isObj(pending.doc)) continue;
      const sub = migrateStudioDoc(pending.doc, { targetSchema: 3 });
      pending.doc = sub.doc;
      if (sub.migrated) nestedMigrated = true;
      for (let w = 0; w < sub.warnings.length; w++) {
        const sw = sub.warnings[w];
        warnings.push({
          ...sw,
          path: sw.path ? `pendingParts[${id}].doc.${sw.path}` : `pendingParts[${id}].doc`,
        });
      }
    }
  }
  return nestedMigrated;
}

// ---- Public Migration Pipeline APIs (#3480) -----------------------------------------------------------

/**
 * Deterministically migrates any raw `.bcad` / `StudioDoc` object across schema versions
 * (`v0/no-schema -> v1 -> v2 -> v3`, and `-> v4` when `routeBundles` are present or requested)
 * without refusing user files:
 * - Produces an automatic `.bcad.bak` safety snapshot before applying legacy migrations.
 * - Recurses into nested `instances[].doc` and `pendingParts[id].doc` sub-documents (target v3).
 * - When opening a file saved by a newer studio (`schema > 4`), opens it in graceful
 *   forward-compatibility mode with a clear warning banner instead of refusing.
 */
export function migrateStudioDoc(
  rawDoc: unknown,
  options: MigrateStudioDocOptions = {},
): StudioDocMigrationResult {
  const targetSchema: 3 | 4 = options.targetSchema ?? sm_defaultTargetSchema(rawDoc);
  const warnings: BcadMigrationWarning[] = [];
  const notes: string[] = [];
  const steps: BcadMigrationStepRecord[] = [];

  if (!sm_isObj(rawDoc)) {
    const empty: StudioDoc = {
      format: 'barocss-cad-model' as const,
      schema: targetSchema,
      units: 'mm' as const,
      parameters: {},
      nodes: [],
      outputs: {},
      nextId: 0,
    };
    warnings.push({
      code: 'MISSING_FIELD_DEFAULTED',
      severity: 'warning',
      message: 'Input was not an object; initialized an empty recovery document.',
    });
    return {
      doc: empty,
      fromSchema: 0,
      toSchema: targetSchema,
      migrated: true,
      isNewerSchema: false,
      forwardCompatibilityWarning: null,
      backup: null,
      steps,
      notes,
      warnings,
    };
  }

  const fromSchema = sm_detectRawSchema(rawDoc);
  const working = sm_cloneJson(rawDoc) as Record<string, unknown>;

  if (fromSchema > MAX_BCAD_SCHEMA) {
    const compatTarget: 3 | 4 = Array.isArray(working.routeBundles) && working.routeBundles.length > 0 ? 4 : 3;
    const forwardMsg =
      `This file was saved with a newer .bcad schema (v${fromSchema}; this app natively supports up to v${MAX_BCAD_SCHEMA}). ` +
      `Opened in compatibility mode — please update BaroCSS CAD Studio to edit newer features without data loss.`;
    warnings.push({
      code: 'NEWER_SCHEMA_DETECTED',
      severity: 'warning',
      message: forwardMsg,
      path: 'schema',
    });
    notes.push(`Opened newer schema v${fromSchema} in graceful compatibility mode (native max v${MAX_BCAD_SCHEMA}).`);

    if (working.format !== 'barocss-cad-model') working.format = 'barocss-cad-model';
    if (working.units !== 'mm') working.units = 'mm';
    if (!sm_isObj(working.parameters)) working.parameters = {};
    if (!Array.isArray(working.nodes)) working.nodes = [];
    if (!sm_isObj(working.outputs)) working.outputs = {};

    const compatDoc = withIds({
      ...(working as unknown as StudioDoc),
      format: 'barocss-cad-model' as const,
      schema: compatTarget,
      units: 'mm' as const,
      parameters: working.parameters as Record<string, number>,
    });

    return {
      doc: { ...compatDoc, outputs: prefixDoc(compatDoc, compatDoc.nodes.length).outputs },
      fromSchema,
      toSchema: compatTarget,
      migrated: false,
      isNewerSchema: true,
      forwardCompatibilityWarning: forwardMsg,
      backup: null,
      steps,
      notes,
      warnings,
    };
  }

  const needsUpgrade = fromSchema < targetSchema;
  const needsDowngrade = fromSchema === 4 && targetSchema === 3;

  let curSchema = fromSchema;
  if (curSchema === 0 && curSchema < targetSchema) {
    steps.push(sm_migrateV0ToV1(working, warnings));
    curSchema = 1;
  }
  if (curSchema === 1 && curSchema < targetSchema) {
    steps.push(sm_migrateV1ToV2(working, warnings));
    curSchema = 2;
  }
  if (curSchema === 2 && curSchema < targetSchema) {
    steps.push(sm_migrateV2ToV3(working, warnings));
    curSchema = 3;
  }
  if (curSchema === 3 && curSchema < targetSchema) {
    steps.push(sm_migrateV3ToV4(working));
    curSchema = 4;
  }
  if (curSchema === 4 && targetSchema === 3) {
    steps.push(sm_downgradeV4ToV3(working, warnings));
    curSchema = 3;
  }

  const nestedMigrated = sm_migrateNestedDocs(working, warnings);
  const didMigrate = needsUpgrade || needsDowngrade || nestedMigrated;

  let backup: BcadBackupSnapshot | null = null;
  if (didMigrate) {
    backup = createBcadBackupSnapshot(rawDoc, fromSchema, curSchema, {
      filePath: options.filePath,
      timestamp: options.timestamp,
      includeVersionInBackupName: options.includeVersionInBackupName,
    });
    if (options.onBackupCreated) options.onBackupCreated(backup);
  }

  if (needsUpgrade) {
    warnings.push({
      code: 'LEGACY_SCHEMA_MIGRATED',
      severity: 'info',
      message: `Upgraded .bcad schema from v${fromSchema} to v${curSchema} (backup snapshot prepared at ${backup!.backupPath}).`,
      path: 'schema',
    });
    notes.push(`Migrated schema v${fromSchema} -> v${curSchema} across ${steps.length} step(s).`);
  } else if (needsDowngrade) {
    notes.push(`Downgraded schema v${fromSchema} -> v${curSchema} (backup snapshot prepared at ${backup!.backupPath}).`);
  } else if (nestedMigrated) {
    notes.push(`Migrated nested sub-document(s) to schema v3 (backup snapshot prepared at ${backup!.backupPath}).`);
  }

  const finalSchema: 3 | 4 = curSchema === 4 ? 4 : 3;
  const normalized = withIds({
    ...(working as unknown as StudioDoc),
    format: 'barocss-cad-model' as const,
    schema: finalSchema,
    units: 'mm' as const,
    parameters: (sm_isObj(working.parameters) ? working.parameters : {}) as Record<string, number>,
  });
  const docWithOutputs: StudioDoc = {
    ...normalized,
    outputs: prefixDoc(normalized, normalized.nodes.length).outputs,
  };

  return {
    doc: docWithOutputs,
    fromSchema,
    toSchema: finalSchema,
    migrated: didMigrate,
    isNewerSchema: false,
    forwardCompatibilityWarning: null,
    backup,
    steps,
    notes,
    warnings,
  };
}

/**
 * Parses a raw `.bcad` JSON string with automatic backward-compatible schema migration,
 * pre-migration `.bcad.bak` backup snapshot generation, and graceful newer-schema warnings (#3480).
 * Only returns `{ error }` if the text is not valid JSON.
 */
export function readStudioDocWithMigration(
  text: string,
  options: MigrateStudioDocOptions = {},
): ReadStudioDocWithMigrationResult | { readonly error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { error: 'This is not a BaroCSS model file (it is not valid JSON).' };
  }

  const migrated = migrateStudioDoc(raw, {
    ...options,
    onBackupCreated: undefined,
  });

  let finalBackup: BcadBackupSnapshot | null = null;
  if (migrated.migrated) {
    finalBackup = createBcadBackupSnapshot(text, migrated.fromSchema, migrated.toSchema, {
      filePath: options.filePath,
      timestamp: options.timestamp,
      includeVersionInBackupName: options.includeVersionInBackupName,
    });
    if (options.onBackupCreated) {
      options.onBackupCreated(finalBackup);
    }
  }

  const validated = readStudioDocValue(migrated.doc);
  if ('error' in validated) {
    return {
      ...migrated,
      backup: finalBackup,
      strictlyValid: false,
      validationNote: validated.error,
    };
  }

  return {
    ...migrated,
    doc: validated.doc,
    backup: finalBackup,
    notes: [...migrated.notes, ...validated.notes],
    strictlyValid: true,
  };
}
