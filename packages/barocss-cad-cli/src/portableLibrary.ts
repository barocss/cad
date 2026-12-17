import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const PORTABLE_LIBRARY_FORMAT = 'barocss-library/1' as const;
export const PORTABLE_LIBRARY_MANIFEST_SUFFIX = '.bcadlib.json' as const;
export const PORTABLE_LIBRARY_REMOVED_DIR = '.removed' as const;
export const LIBRARY_WRITE_PERMISSION_GROUP = 'file' as const;
export const PROVENANCE_ADVISORY_NOTICE =
  'Provenance metadata (license, author, sourceUrl) is informational only and is not a verified cryptographic signature.';

export type LibraryItemKind = 'material' | 'appearance';

export interface LibraryProvenance {
  license: string;
  author?: string;
  sourceUrl?: string;
}

export interface LibraryManifest {
  format: typeof PORTABLE_LIBRARY_FORMAT;
  id: string;
  name: string;
  description?: string;
  provenance: LibraryProvenance;
  createdAt?: string;
  updatedAt?: string;
}

export interface MaterialItemInput {
  kind: 'material';
  id: string;
  name: string;
  densityKgM3: number;
  youngsModulusPa?: number;
  poissonsRatio?: number;
  yieldStrengthPa?: number;
  thermalConductivityWmK?: number;
  provenance: LibraryProvenance;
  tags?: string[];
}

export interface AppearanceItemInput {
  kind: 'appearance';
  id: string;
  name: string;
  baseColorSrgb: [number, number, number];
  opacity: number;
  roughness: number;
  metallic?: number;
  provenance: LibraryProvenance;
  tags?: string[];
}

export type PortableLibraryItemInput = MaterialItemInput | AppearanceItemInput;

export interface MaterialDefinition extends MaterialItemInput {
  revision: string;
}

export interface AppearanceDefinition extends AppearanceItemInput {
  revision: string;
}

export type PortableLibraryItem = MaterialDefinition | AppearanceDefinition;

export interface PinnedLibraryReference {
  libraryId: string;
  kind: LibraryItemKind;
  itemId: string;
  revision: string;
  provenance: LibraryProvenance;
  provenanceNotice: string;
}

export interface ScanLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
}

export const DEFAULT_SCAN_LIMITS: Readonly<ScanLimits> = Object.freeze({
  maxFiles: 1000,
  maxFileBytes: 1024 * 1024,
  maxTotalBytes: 32 * 1024 * 1024,
});

export interface ScanStats {
  filesScanned: number;
  totalBytesScanned: number;
  skippedRemovedEntries: number;
}

export interface ScannedPortableLibrary {
  rootDir: string;
  manifestPath: string;
  manifest: LibraryManifest;
  materials: MaterialDefinition[];
  appearances: AppearanceDefinition[];
  stats: ScanStats;
  readOnly: boolean;
  provenanceNotice: string;
}

export type LibraryErrorCode =
  | 'INVALID_MANIFEST'
  | 'INVALID_ITEM'
  | 'INVALID_ID'
  | 'DUPLICATE_ITEM_ID'
  | 'REVISION_MISMATCH'
  | 'SYMLINK_REJECTED'
  | 'SCAN_LIMIT_EXCEEDED'
  | 'NETWORK_MOUNT_READ_ONLY'
  | 'PERMISSION_DENIED'
  | 'APPROVAL_REQUIRED'
  | 'NOT_FOUND';

export class PortableLibraryError extends Error {
  readonly code: LibraryErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: LibraryErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'PortableLibraryError';
    this.code = code;
    this.details = details;
  }
}

export type LibraryActorRole = 'app-settings' | 'user' | 'plugin' | 'ai-assistant';

export interface LibraryActorContext {
  actor: LibraryActorRole;
  userApprovedFileWrite?: boolean;
}

export type LibraryOperation =
  | 'read'
  | 'scan'
  | 'register_location'
  | 'change_location'
  | 'create_library'
  | 'write_item'
  | 'delete_item'
  | 'restore_item'
  | 'apply_item';

export interface LibraryPermissionDecision {
  allowed: true;
  operation: LibraryOperation;
  permissionGroup: 'read' | 'settings' | typeof LIBRARY_WRITE_PERMISSION_GROUP;
  requiresApproval: boolean;
}

const LOCATION_MUTATION_OPS = new Set<LibraryOperation>(['register_location', 'change_location']);
const WRITE_OPS = new Set<LibraryOperation>(['create_library', 'write_item', 'delete_item', 'restore_item']);
const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function assertLibraryOperationPermission(
  operation: LibraryOperation,
  context: LibraryActorContext,
): LibraryPermissionDecision {
  if (LOCATION_MUTATION_OPS.has(operation)) {
    if (context.actor !== 'app-settings') {
      throw new PortableLibraryError(
        'PERMISSION_DENIED',
        `Operation "${operation}" is restricted to app settings and cannot be performed by "${context.actor}".`,
        { operation, actor: context.actor, requiredActor: 'app-settings' },
      );
    }
    return {
      allowed: true,
      operation,
      permissionGroup: 'settings',
      requiresApproval: false,
    };
  }

  if (WRITE_OPS.has(operation)) {
    if (context.actor === 'ai-assistant' && context.userApprovedFileWrite !== true) {
      throw new PortableLibraryError(
        'APPROVAL_REQUIRED',
        `AI assistant write operation "${operation}" requires explicit user approval under the "${LIBRARY_WRITE_PERMISSION_GROUP}" permission group.`,
        { operation, actor: context.actor, permissionGroup: LIBRARY_WRITE_PERMISSION_GROUP },
      );
    }
    return {
      allowed: true,
      operation,
      permissionGroup: LIBRARY_WRITE_PERMISSION_GROUP,
      requiresApproval: context.actor === 'ai-assistant',
    };
  }

  return {
    allowed: true,
    operation,
    permissionGroup: 'read',
    requiresApproval: false,
  };
}

function assertSafeIdentifier(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || !SAFE_ID_PATTERN.test(value) || value.includes('..')) {
    throw new PortableLibraryError(
      'INVALID_ID',
      `Invalid ${fieldName}: expected a safe identifier matching ${SAFE_ID_PATTERN.source}.`,
      { fieldName, value },
    );
  }
  return value;
}

function assertNonEmptyString(value: unknown, fieldName: string, code: LibraryErrorCode): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new PortableLibraryError(code, `${fieldName} must be a non-empty string.`, { fieldName });
  }
  return value.trim();
}

function assertFinitePositive(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new PortableLibraryError('INVALID_ITEM', `${fieldName} must be a finite positive number.`, {
      fieldName,
      value,
    });
  }
  return value;
}

function assertUnitInterval(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new PortableLibraryError('INVALID_ITEM', `${fieldName} must be a finite number in [0, 1].`, {
      fieldName,
      value,
    });
  }
  return value;
}

export function validateProvenance(input: unknown, code: LibraryErrorCode = 'INVALID_ITEM'): LibraryProvenance {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new PortableLibraryError(code, 'provenance must be an object with a required license string.');
  }
  const raw = input as Record<string, unknown>;
  const license = assertNonEmptyString(raw.license, 'provenance.license', code);
  const result: LibraryProvenance = { license };

  if (raw.author !== undefined) {
    result.author = assertNonEmptyString(raw.author, 'provenance.author', code);
  }
  if (raw.sourceUrl !== undefined) {
    const sourceUrl = assertNonEmptyString(raw.sourceUrl, 'provenance.sourceUrl', code);
    if (!/^https?:\/\/\S+$/i.test(sourceUrl)) {
      throw new PortableLibraryError(code, 'provenance.sourceUrl must be an http(s) URL.', { sourceUrl });
    }
    result.sourceUrl = sourceUrl;
  }
  return result;
}

export function validateLibraryManifest(input: unknown): LibraryManifest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new PortableLibraryError('INVALID_MANIFEST', 'Library manifest must be a JSON object.');
  }
  const raw = input as Record<string, unknown>;
  if (raw.format !== PORTABLE_LIBRARY_FORMAT) {
    throw new PortableLibraryError(
      'INVALID_MANIFEST',
      `Unsupported library format "${String(raw.format)}"; expected "${PORTABLE_LIBRARY_FORMAT}".`,
      { format: raw.format },
    );
  }
  const id = assertSafeIdentifier(raw.id, 'manifest.id');
  const name = assertNonEmptyString(raw.name, 'manifest.name', 'INVALID_MANIFEST');
  const provenance = validateProvenance(raw.provenance, 'INVALID_MANIFEST');

  const manifest: LibraryManifest = {
    format: PORTABLE_LIBRARY_FORMAT,
    id,
    name,
    provenance,
  };
  if (raw.description !== undefined) {
    manifest.description = assertNonEmptyString(raw.description, 'manifest.description', 'INVALID_MANIFEST');
  }
  if (raw.createdAt !== undefined) {
    manifest.createdAt = assertNonEmptyString(raw.createdAt, 'manifest.createdAt', 'INVALID_MANIFEST');
  }
  if (raw.updatedAt !== undefined) {
    manifest.updatedAt = assertNonEmptyString(raw.updatedAt, 'manifest.updatedAt', 'INVALID_MANIFEST');
  }
  return manifest;
}

export function parsePortableLibraryManifest(rawJson: string): LibraryManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (error) {
    throw new PortableLibraryError('INVALID_MANIFEST', 'Failed to parse library manifest JSON.', {
      reason: error instanceof Error ? error.message : String(error),
    });
  }
  return validateLibraryManifest(parsed);
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        sorted[key] = canonicalizeValue(entry);
      }
    }
    return sorted;
  }
  return value;
}

export function serializeCanonicalJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

function validateTags(rawTags: unknown): string[] | undefined {
  if (rawTags === undefined) return undefined;
  if (!Array.isArray(rawTags)) {
    throw new PortableLibraryError('INVALID_ITEM', 'tags must be an array of strings.');
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const tag of rawTags) {
    const clean = assertNonEmptyString(tag, 'tags[]', 'INVALID_ITEM');
    if (!seen.has(clean)) {
      seen.add(clean);
      normalized.push(clean);
    }
  }
  return normalized.sort();
}

export function normalizePortableLibraryItemInput(input: unknown): PortableLibraryItemInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new PortableLibraryError('INVALID_ITEM', 'Library item must be a JSON object.');
  }
  const raw = input as Record<string, unknown>;
  const id = assertSafeIdentifier(raw.id, 'item.id');
  const name = assertNonEmptyString(raw.name, 'item.name', 'INVALID_ITEM');
  const provenance = validateProvenance(raw.provenance, 'INVALID_ITEM');
  const tags = validateTags(raw.tags);

  if (raw.kind === 'material') {
    const densityKgM3 = assertFinitePositive(raw.densityKgM3, 'densityKgM3');
    const item: MaterialItemInput = {
      kind: 'material',
      id,
      name,
      densityKgM3,
      provenance,
    };
    if (raw.youngsModulusPa !== undefined) {
      item.youngsModulusPa = assertFinitePositive(raw.youngsModulusPa, 'youngsModulusPa');
    }
    if (raw.poissonsRatio !== undefined) {
      const pr = raw.poissonsRatio;
      if (typeof pr !== 'number' || !Number.isFinite(pr) || pr < -1 || pr >= 0.5) {
        throw new PortableLibraryError('INVALID_ITEM', 'poissonsRatio must be a finite number in [-1, 0.5).', {
          value: pr,
        });
      }
      item.poissonsRatio = pr;
    }
    if (raw.yieldStrengthPa !== undefined) {
      item.yieldStrengthPa = assertFinitePositive(raw.yieldStrengthPa, 'yieldStrengthPa');
    }
    if (raw.thermalConductivityWmK !== undefined) {
      item.thermalConductivityWmK = assertFinitePositive(raw.thermalConductivityWmK, 'thermalConductivityWmK');
    }
    if (tags) item.tags = tags;
    return item;
  }

  if (raw.kind === 'appearance') {
    if (!Array.isArray(raw.baseColorSrgb) || raw.baseColorSrgb.length !== 3) {
      throw new PortableLibraryError('INVALID_ITEM', 'baseColorSrgb must be a 3-element [r, g, b] array.');
    }
    const baseColorSrgb: [number, number, number] = [
      assertUnitInterval(raw.baseColorSrgb[0], 'baseColorSrgb[0]'),
      assertUnitInterval(raw.baseColorSrgb[1], 'baseColorSrgb[1]'),
      assertUnitInterval(raw.baseColorSrgb[2], 'baseColorSrgb[2]'),
    ];
    const opacity = assertUnitInterval(raw.opacity, 'opacity');
    const roughness = assertUnitInterval(raw.roughness, 'roughness');
    const item: AppearanceItemInput = {
      kind: 'appearance',
      id,
      name,
      baseColorSrgb,
      opacity,
      roughness,
      provenance,
    };
    if (raw.metallic !== undefined) {
      item.metallic = assertUnitInterval(raw.metallic, 'metallic');
    }
    if (tags) item.tags = tags;
    return item;
  }

  throw new PortableLibraryError(
    'INVALID_ITEM',
    `Unsupported item kind "${String(raw.kind)}"; expected "material" or "appearance".`,
    { kind: raw.kind },
  );
}

export function computeItemRevision(input: PortableLibraryItemInput): string {
  const normalized = normalizePortableLibraryItemInput(input);
  const digest = createHash('sha256').update(serializeCanonicalJson(normalized)).digest('hex');
  return `sha256:${digest}`;
}

export function createPortableLibraryItem(input: PortableLibraryItemInput): PortableLibraryItem {
  const normalized = normalizePortableLibraryItemInput(input);
  const revision = computeItemRevision(normalized);
  return {
    ...normalized,
    revision,
  };
}

export function validatePortableLibraryItem(input: unknown, expectedKind?: LibraryItemKind): PortableLibraryItem {
  const normalized = normalizePortableLibraryItemInput(input);
  if (expectedKind && normalized.kind !== expectedKind) {
    throw new PortableLibraryError(
      'INVALID_ITEM',
      `Item kind "${normalized.kind}" does not match expected kind "${expectedKind}".`,
      { actualKind: normalized.kind, expectedKind },
    );
  }
  const computedRevision = computeItemRevision(normalized);
  const declaredRevision = (input as Record<string, unknown>).revision;
  if (typeof declaredRevision === 'string' && declaredRevision.length > 0 && declaredRevision !== computedRevision) {
    throw new PortableLibraryError(
      'REVISION_MISMATCH',
      `Item "${normalized.id}" revision mismatch: declared ${declaredRevision}, computed ${computedRevision}.`,
      { id: normalized.id, declaredRevision, computedRevision },
    );
  }
  return {
    ...normalized,
    revision: computedRevision,
  };
}

export function pinLibraryReference(libraryId: string, item: PortableLibraryItem): PinnedLibraryReference {
  const safeLibraryId = assertSafeIdentifier(libraryId, 'libraryId');
  const validated = validatePortableLibraryItem(item);
  return {
    libraryId: safeLibraryId,
    kind: validated.kind,
    itemId: validated.id,
    revision: validated.revision,
    provenance: { ...validated.provenance },
    provenanceNotice: PROVENANCE_ADVISORY_NOTICE,
  };
}

export function applyLibraryItemToDesign(
  existingRefs: readonly PinnedLibraryReference[],
  libraryId: string,
  item: PortableLibraryItem,
  options?: { replaceExisting?: boolean },
): PinnedLibraryReference[] {
  const ref = pinLibraryReference(libraryId, item);
  const next = [...existingRefs];
  const existingIndex = next.findIndex((entry) => entry.libraryId === ref.libraryId && entry.kind === ref.kind && entry.itemId === ref.itemId);
  if (existingIndex >= 0 && options?.replaceExisting) {
    next[existingIndex] = ref;
    return next;
  }
  if (existingIndex >= 0 && next[existingIndex].revision === ref.revision) {
    return next;
  }
  next.push(ref);
  return next;
}

export function isNetworkMountPath(dirPath: string): boolean {
  if (/^(\\\\|\/\/)/.test(dirPath)) return true;
  const normalized = dirPath.replace(/\\/g, '/');
  return /^\/(Volumes|mnt|net)\/(smb|nfs|cifs|nas)\b/i.test(normalized);
}

function assertNoSymlinkPathSync(targetPath: string, stopAtAncestor?: string): void {
  const resolvedTarget = resolve(targetPath);
  const resolvedStop = stopAtAncestor ? resolve(stopAtAncestor) : undefined;

  if (resolvedStop) {
    const rel = relative(resolvedStop, resolvedTarget);
    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw new PortableLibraryError('SYMLINK_REJECTED', `Path escapes library root: ${targetPath}`, {
        targetPath,
        rootDir: resolvedStop,
      });
    }
    if (existsSync(resolvedStop) && lstatSync(resolvedStop).isSymbolicLink()) {
      throw new PortableLibraryError('SYMLINK_REJECTED', `Symlink rejected at library root: ${resolvedStop}`, {
        targetPath: resolvedStop,
      });
    }
    let current = resolvedStop;
    const segments = rel ? rel.split(sep).filter(Boolean) : [];
    for (const seg of segments) {
      current = join(current, seg);
      if (!existsSync(current)) {
        try {
          if (lstatSync(current).isSymbolicLink()) {
            throw new PortableLibraryError('SYMLINK_REJECTED', `Dangling symlink rejected at path: ${current}`, {
              targetPath: current,
            });
          }
        } catch (error) {
          if (error instanceof PortableLibraryError) throw error;
          break;
        }
        break;
      }
      if (lstatSync(current).isSymbolicLink()) {
        throw new PortableLibraryError('SYMLINK_REJECTED', `Symlink rejected at path: ${current}`, {
          targetPath: current,
        });
      }
    }
    return;
  }

  let current = resolvedTarget;
  while (true) {
    try {
      if (lstatSync(current).isSymbolicLink()) {
        throw new PortableLibraryError('SYMLINK_REJECTED', `Symlink rejected at path: ${current}`, {
          targetPath: current,
        });
      }
    } catch (error) {
      if (error instanceof PortableLibraryError) throw error;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

export function atomicWriteFileSync(targetPath: string, content: string, rootDir?: string): void {
  const resolvedTarget = resolve(targetPath);
  assertNoSymlinkPathSync(resolvedTarget, rootDir);

  const dir = dirname(resolvedTarget);
  mkdirSync(dir, { recursive: true });
  assertNoSymlinkPathSync(dir, rootDir);

  const tempPath = join(dir, `.${basename(resolvedTarget)}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`);
  let fd: number | undefined;
  try {
    fd = openSync(tempPath, 'wx', 0o600);
    const buffer = Buffer.from(content, 'utf8');
    writeSync(fd, buffer, 0, buffer.length, 0);
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    assertNoSymlinkPathSync(resolvedTarget, rootDir);
    renameSync(tempPath, resolvedTarget);
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors during cleanup
      }
    }
    if (existsSync(tempPath)) {
      try {
        unlinkSync(tempPath);
      } catch {
        // Ignore unlink errors during cleanup
      }
    }
    throw error;
  }
}

function kindSubdir(kind: LibraryItemKind): string {
  return kind === 'material' ? 'materials' : 'appearances';
}

function pickCollisionSafeDest(dir: string, fileName: string): string {
  const candidate = join(dir, fileName);
  if (!existsSync(candidate)) return candidate;
  const ext = fileName.endsWith('.json') ? '.json' : '';
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  let suffix = 1;
  while (suffix < 10_000) {
    const suffixed = join(dir, `${stem}-${suffix}${ext}`);
    if (!existsSync(suffixed)) return suffixed;
    suffix += 1;
  }
  throw new PortableLibraryError('INVALID_ITEM', `Too many filename collisions in ${dir} for ${fileName}.`);
}

export interface PortableLibraryStoreOptions {
  isNetworkMount?: boolean;
  allowNetworkWrite?: boolean;
  scanLimits?: Partial<ScanLimits>;
}

export class PortableLibraryStore {
  readonly rootDir: string;
  readonly isNetworkMount: boolean;
  readonly allowNetworkWrite: boolean;
  readonly scanLimits: ScanLimits;

  constructor(rootDir: string, options?: PortableLibraryStoreOptions) {
    this.rootDir = resolve(rootDir);
    this.isNetworkMount = options?.isNetworkMount ?? isNetworkMountPath(rootDir);
    this.allowNetworkWrite = options?.allowNetworkWrite === true;
    this.scanLimits = {
      maxFiles: options?.scanLimits?.maxFiles ?? DEFAULT_SCAN_LIMITS.maxFiles,
      maxFileBytes: options?.scanLimits?.maxFileBytes ?? DEFAULT_SCAN_LIMITS.maxFileBytes,
      maxTotalBytes: options?.scanLimits?.maxTotalBytes ?? DEFAULT_SCAN_LIMITS.maxTotalBytes,
    };
  }

  get readOnly(): boolean {
    return this.isNetworkMount && !this.allowNetworkWrite;
  }

  private assertWritable(operation: LibraryOperation, context: LibraryActorContext): void {
    assertLibraryOperationPermission(operation, context);
    if (this.readOnly) {
      throw new PortableLibraryError(
        'NETWORK_MOUNT_READ_ONLY',
        `Network-mounted library "${this.rootDir}" is read-only unless allowNetworkWrite is explicitly enabled.`,
        { rootDir: this.rootDir, operation },
      );
    }
    assertNoSymlinkPathSync(this.rootDir);
  }

  manifestFilePath(libraryId: string): string {
    const safeId = assertSafeIdentifier(libraryId, 'manifest.id');
    return join(this.rootDir, `${safeId}${PORTABLE_LIBRARY_MANIFEST_SUFFIX}`);
  }

  itemFilePath(kind: LibraryItemKind, itemId: string): string {
    const safeId = assertSafeIdentifier(itemId, 'item.id');
    return join(this.rootDir, kindSubdir(kind), `${safeId}.json`);
  }

  initializeLibrary(
    manifestInput: Omit<LibraryManifest, 'format'> & { format?: typeof PORTABLE_LIBRARY_FORMAT },
    context: LibraryActorContext = { actor: 'user' },
  ): { manifestPath: string; manifest: LibraryManifest } {
    this.assertWritable('create_library', context);
    const manifest = validateLibraryManifest({
      ...manifestInput,
      format: manifestInput.format ?? PORTABLE_LIBRARY_FORMAT,
    });

    // Create directory layout first, then write the manifest atomically last so
    // interrupted initialization never exposes a broken manifest during scans.
    mkdirSync(this.rootDir, { recursive: true });
    assertNoSymlinkPathSync(this.rootDir);
    mkdirSync(join(this.rootDir, 'materials'), { recursive: true });
    mkdirSync(join(this.rootDir, 'appearances'), { recursive: true });
    assertNoSymlinkPathSync(join(this.rootDir, 'materials'), this.rootDir);
    assertNoSymlinkPathSync(join(this.rootDir, 'appearances'), this.rootDir);

    const manifestPath = this.manifestFilePath(manifest.id);
    atomicWriteFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, this.rootDir);
    return { manifestPath, manifest };
  }

  writeItem(
    input: PortableLibraryItemInput,
    context: LibraryActorContext = { actor: 'user' },
  ): { filePath: string; item: PortableLibraryItem } {
    this.assertWritable('write_item', context);
    const item = createPortableLibraryItem(input);
    const subdir = join(this.rootDir, kindSubdir(item.kind));
    mkdirSync(subdir, { recursive: true });
    const filePath = this.itemFilePath(item.kind, item.id);
    atomicWriteFileSync(filePath, `${JSON.stringify(item, null, 2)}\n`, this.rootDir);
    return { filePath, item };
  }

  deleteItem(
    kind: LibraryItemKind,
    itemId: string,
    context: LibraryActorContext = { actor: 'user' },
  ): { removedPath: string; fileName: string } {
    this.assertWritable('delete_item', context);
    const sourcePath = this.itemFilePath(kind, itemId);
    assertNoSymlinkPathSync(sourcePath, this.rootDir);
    if (!existsSync(sourcePath)) {
      throw new PortableLibraryError('NOT_FOUND', `Library ${kind} item "${itemId}" not found.`, {
        kind,
        itemId,
      });
    }

    const trashDir = join(this.rootDir, PORTABLE_LIBRARY_REMOVED_DIR, kindSubdir(kind));
    mkdirSync(trashDir, { recursive: true });
    assertNoSymlinkPathSync(trashDir, this.rootDir);
    const removedPath = pickCollisionSafeDest(trashDir, `${itemId}.json`);
    renameSync(sourcePath, removedPath);
    return { removedPath, fileName: basename(removedPath) };
  }

  restoreRemovedItem(
    kind: LibraryItemKind,
    removedFileName: string,
    context: LibraryActorContext = { actor: 'user' },
  ): { restoredPath: string; item: PortableLibraryItem } {
    this.assertWritable('restore_item', context);
    if (removedFileName.includes('/') || removedFileName.includes('\\') || removedFileName.includes('..')) {
      throw new PortableLibraryError('INVALID_ID', `Invalid removed filename: "${removedFileName}".`);
    }
    const trashPath = join(this.rootDir, PORTABLE_LIBRARY_REMOVED_DIR, kindSubdir(kind), removedFileName);
    assertNoSymlinkPathSync(trashPath, this.rootDir);
    if (!existsSync(trashPath)) {
      throw new PortableLibraryError('NOT_FOUND', `Removed ${kind} file "${removedFileName}" not found.`);
    }

    const raw = readFileSync(trashPath, 'utf8');
    const item = validatePortableLibraryItem(JSON.parse(raw), kind);
    const destPath = this.itemFilePath(kind, item.id);
    assertNoSymlinkPathSync(destPath, this.rootDir);
    mkdirSync(dirname(destPath), { recursive: true });
    renameSync(trashPath, destPath);
    return { restoredPath: destPath, item };
  }

  scanLibrary(context: LibraryActorContext = { actor: 'user' }): ScannedPortableLibrary {
    assertLibraryOperationPermission('scan', context);
    assertNoSymlinkPathSync(this.rootDir);

    if (!existsSync(this.rootDir)) {
      throw new PortableLibraryError('NOT_FOUND', `Library directory does not exist: ${this.rootDir}`);
    }

    const stats: ScanStats = {
      filesScanned: 0,
      totalBytesScanned: 0,
      skippedRemovedEntries: 0,
    };

    const chargeFile = (filePath: string): string => {
      assertNoSymlinkPathSync(filePath, this.rootDir);
      const st = lstatSync(filePath);
      if (st.isSymbolicLink()) {
        throw new PortableLibraryError('SYMLINK_REJECTED', `Symlink rejected during scan: ${filePath}`);
      }
      stats.filesScanned += 1;
      if (stats.filesScanned > this.scanLimits.maxFiles) {
        throw new PortableLibraryError(
          'SCAN_LIMIT_EXCEEDED',
          `Library scan exceeded maxFiles limit (${this.scanLimits.maxFiles}).`,
          { maxFiles: this.scanLimits.maxFiles },
        );
      }
      if (st.size > this.scanLimits.maxFileBytes) {
        throw new PortableLibraryError(
          'SCAN_LIMIT_EXCEEDED',
          `File "${basename(filePath)}" (${st.size} B) exceeds maxFileBytes limit (${this.scanLimits.maxFileBytes} B).`,
          { filePath, size: st.size, maxFileBytes: this.scanLimits.maxFileBytes },
        );
      }
      stats.totalBytesScanned += st.size;
      if (stats.totalBytesScanned > this.scanLimits.maxTotalBytes) {
        throw new PortableLibraryError(
          'SCAN_LIMIT_EXCEEDED',
          `Library scan exceeded maxTotalBytes limit (${this.scanLimits.maxTotalBytes} B).`,
          { maxTotalBytes: this.scanLimits.maxTotalBytes, totalBytesScanned: stats.totalBytesScanned },
        );
      }
      return readFileSync(filePath, 'utf8');
    };

    const rootEntries = readdirSync(this.rootDir, { withFileTypes: true });
    let manifestPath: string | undefined;
    for (const entry of rootEntries) {
      if (entry.name === PORTABLE_LIBRARY_REMOVED_DIR) {
        stats.skippedRemovedEntries += 1;
        continue;
      }
      const fullPath = join(this.rootDir, entry.name);
      if (entry.isSymbolicLink()) {
        throw new PortableLibraryError('SYMLINK_REJECTED', `Symlink rejected at library root: ${fullPath}`);
      }
      if (entry.isFile() && entry.name.endsWith(PORTABLE_LIBRARY_MANIFEST_SUFFIX)) {
        if (manifestPath) {
          throw new PortableLibraryError(
            'INVALID_MANIFEST',
            `Multiple manifest files found in library root: ${basename(manifestPath)} and ${entry.name}.`,
          );
        }
        manifestPath = fullPath;
      }
    }

    if (!manifestPath) {
      throw new PortableLibraryError(
        'INVALID_MANIFEST',
        `No *${PORTABLE_LIBRARY_MANIFEST_SUFFIX} manifest found in ${this.rootDir}.`,
      );
    }

    const manifest = parsePortableLibraryManifest(chargeFile(manifestPath));
    const materials: MaterialDefinition[] = [];
    const appearances: AppearanceDefinition[] = [];
    const seenIds = new Map<string, string>();

    const scanKindDir = (kind: LibraryItemKind): void => {
      const dir = join(this.rootDir, kindSubdir(kind));
      if (!existsSync(dir)) return;
      assertNoSymlinkPathSync(dir, this.rootDir);
      const entries = readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = join(dir, entry.name);
        if (entry.isSymbolicLink()) {
          throw new PortableLibraryError('SYMLINK_REJECTED', `Symlink rejected in ${kindSubdir(kind)}: ${fullPath}`);
        }
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const rawText = chargeFile(fullPath);
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawText);
        } catch (error) {
          throw new PortableLibraryError('INVALID_ITEM', `Failed to parse JSON in "${entry.name}".`, {
            filePath: fullPath,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
        const item = validatePortableLibraryItem(parsed, kind);
        const dupKey = `${kind}:${item.id}`;
        const existingPath = seenIds.get(dupKey);
        if (existingPath) {
          throw new PortableLibraryError(
            'DUPLICATE_ITEM_ID',
            `Duplicate ${kind} item id "${item.id}" found in "${basename(existingPath)}" and "${entry.name}".`,
            { kind, id: item.id, firstPath: existingPath, secondPath: fullPath },
          );
        }
        seenIds.set(dupKey, fullPath);
        if (item.kind === 'material') {
          materials.push(item);
        } else {
          appearances.push(item);
        }
      }
    };

    scanKindDir('material');
    scanKindDir('appearance');

    materials.sort((a, b) => a.id.localeCompare(b.id));
    appearances.sort((a, b) => a.id.localeCompare(b.id));

    return {
      rootDir: this.rootDir,
      manifestPath,
      manifest,
      materials,
      appearances,
      stats,
      readOnly: this.readOnly,
      provenanceNotice: PROVENANCE_ADVISORY_NOTICE,
    };
  }
}
