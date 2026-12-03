// Cloud ProjectStore adapter (barocss/cad#938): conforms to ProjectStore (`kind: 'cloud'`) with
// optimistic ETag concurrency (`If-Match` / `If-None-Match` -> `STORAGE_CHANGED`), shareable URL
// payloads, 3-way branch sync helpers, and team standard-parts libraries (`teamLibraries`).
// Transport (`fetch`) is cleanly injectable so all tests run deterministically without external servers.
import { BarocssError } from '@barocss/cad/api';
import {
  emptyDoc,
  encodeStudioFile,
  readStudioFile,
  revisionOf,
  sha256Hex,
  withNode,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import {
  ancestorsOf,
  branchOf,
  findBase,
  keep,
  mergeDocs,
  readVersion,
  versionOf,
  type Conflict,
  type Version,
  type VersionLog,
} from '@barocss/cad-model/versions';
import { readVersions, writeVersions } from './project';
import { checkPath, isUnder, refusal, type ProjectStore, type StoreEntry, type StoreFile } from './store';

export type CloudFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface CloudStoreOptions {
  /** Base REST endpoint (e.g. `https://cloud.barocss.dev/api/v1`). */
  baseUrl: string;
  /** Cloud project identifier. */
  projectId: string;
  /** Display name shown in the Studio UI. Defaults to `projectId`. */
  name?: string;
  /** Optional Bearer token attached to every request. */
  token?: string;
  /** Optional static headers merged into every request. */
  headers?: Readonly<Record<string, string>>;
  /** Optional default app origin used when constructing shareable URLs. */
  appOrigin?: string;
  /** Injectable fetch implementation (defaults to `globalThis.fetch`). */
  fetch?: CloudFetch;
}

export type CloudShareAccess = 'view' | 'comment' | 'edit';

export interface CloudShareOptions {
  part?: string;
  branch?: string;
  versionId?: string;
  access?: CloudShareAccess;
  appOrigin?: string;
}

export interface CloudSharePayload {
  url: string;
  shareId?: string;
  projectId: string;
  baseUrl: string;
  part?: string;
  branch?: string;
  versionId?: string;
  access: CloudShareAccess;
  createdAt: string;
}

export interface CloudShareTarget {
  baseUrl: string;
  projectId: string;
  part?: string;
  branch?: string;
  versionId?: string;
  access: CloudShareAccess;
  shareId?: string;
}

export interface TeamLibraryPart {
  id: string;
  name: string;
  category: string;
  path: string;
  version: string;
  sha256: string;
  tag: string;
  bytes: number;
  tags?: readonly string[];
  description?: string;
  updatedAt: string;
}

export interface TeamLibrary {
  id: string;
  name: string;
  description?: string;
  parts: TeamLibraryPart[];
}

export interface PublishTeamPartInput {
  id: string;
  name: string;
  category: string;
  version: string;
  tags?: readonly string[];
  description?: string;
}

export interface TeamLibrariesClient {
  list(): Promise<TeamLibrary[]>;
  readPart(libraryId: string, partId: string): Promise<{
    part: TeamLibraryPart;
    doc: StudioDoc;
    bytes: Uint8Array;
    sha256: string;
    tag: string;
  }>;
  publishPart(
    libraryId: string,
    input: PublishTeamPartInput,
    doc: StudioDoc,
    options?: { expect?: string | null },
  ): Promise<{ part: TeamLibraryPart; tag: string; sha256: string }>;
}

export type BranchSyncResult =
  | { status: 'up-to-date'; branch: string; head: string; log: VersionLog; tag: string }
  | { status: 'pushed'; branch: string; head: string; log: VersionLog; tag: string }
  | { status: 'fast-forward-pulled'; branch: string; head: string; log: VersionLog; tag: string }
  | { status: 'fast-forward-pushed'; branch: string; head: string; log: VersionLog; tag: string }
  | { status: 'merged'; branch: string; head: string; log: VersionLog; doc: StudioDoc; version: Version; tag: string }
  | {
      status: 'diverged';
      branch: string;
      baseId: string | null;
      localHead: string;
      remoteHead: string;
      conflicts: Conflict[];
      mergedPreview?: StudioDoc;
      remoteLog: VersionLog;
      remoteTag: string;
    };

export interface CloudProjectStore extends ProjectStore {
  readonly kind: 'cloud';
  readonly projectId: string;
  readonly baseUrl: string;
  createShareUrl(options?: CloudShareOptions): Promise<CloudSharePayload>;
  syncBranch(
    part: string,
    localLog: VersionLog,
    options?: { branch?: string; by?: string; at?: string; autoMerge?: boolean },
  ): Promise<BranchSyncResult>;
  readonly teamLibraries: TeamLibrariesClient;
}

const trimSlashes = (url: string) => url.replace(/\/+$/, '');
const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');
const stripQuotes = (etag: string) => etag.trim().replace(/^W\//, '').replace(/^"(.*)"$/, '$1');

function normalizeAccess(value: string | null): CloudShareAccess {
  return value === 'edit' || value === 'comment' ? value : 'view';
}

function buildShareUrlString(
  origin: string,
  payload: Omit<CloudSharePayload, 'url' | 'createdAt'>,
): string {
  const url = new URL(origin);
  url.searchParams.set('cloudBase', payload.baseUrl);
  url.searchParams.set('cloudProject', payload.projectId);
  url.searchParams.set('access', payload.access);
  if (payload.part) url.searchParams.set('part', payload.part);
  if (payload.branch) url.searchParams.set('branch', payload.branch);
  if (payload.versionId) url.searchParams.set('version', payload.versionId);
  if (payload.shareId) url.searchParams.set('share', payload.shareId);
  return url.toString();
}

/** Parse a shareable Cloud Project URL created by `cloudStore.createShareUrl`. */
export function parseCloudShareUrl(rawUrl: string): CloudShareTarget | null {
  try {
    const parsed = new URL(rawUrl);
    const params = parsed.searchParams;
    const baseUrl = params.get('cloudBase');
    const projectId = params.get('cloudProject');
    if (!baseUrl || !projectId) return null;
    const part = params.get('part') ?? undefined;
    const branch = params.get('branch') ?? undefined;
    const versionId = params.get('version') ?? undefined;
    const shareId = params.get('share') ?? undefined;
    return {
      baseUrl: trimSlashes(baseUrl),
      projectId,
      ...(part ? { part } : {}),
      ...(branch ? { branch } : {}),
      ...(versionId ? { versionId } : {}),
      ...(shareId ? { shareId } : {}),
      access: normalizeAccess(params.get('access')),
    };
  } catch {
    return null;
  }
}

/** Merge two VersionLogs' versions & snapshots without duplicating entries, preserving `branch`'s new head. */
function unionLogs(primary: VersionLog, secondary: VersionLog, branch: string, head: string): VersionLog {
  const versionsById = new Map<string, Version>();
  for (const v of primary.versions) versionsById.set(v.id, v);
  for (const v of secondary.versions) if (!versionsById.has(v.id)) versionsById.set(v.id, v);
  const snapshots: Record<string, StudioDoc> = { ...secondary.snapshots, ...primary.snapshots };
  const branchesMap = new Map(primary.branches.map(b => [b.name, b]));
  for (const b of secondary.branches) if (!branchesMap.has(b.name)) branchesMap.set(b.name, b);
  const existingBranch = branchesMap.get(branch) ?? primary.branches[0];
  branchesMap.set(branch, { ...existingBranch, name: branch, head });
  return {
    format: primary.format,
    schema: primary.schema,
    versions: [...versionsById.values()],
    branches: [...branchesMap.values()],
    current: primary.current,
    snapshots,
  };
}

function mapHttpError(status: number, what: string, bodyText?: string): BarocssError {
  const detail = bodyText?.trim() ? ` (${bodyText.trim()})` : '';
  if (status === 401 || status === 403) {
    return refusal('STORAGE_DENIED', `cloud access denied while ${what}${detail}`);
  }
  if (status === 409 || status === 412) {
    return refusal('STORAGE_CHANGED', `${what} changed on the cloud server since it was read${detail}`);
  }
  if (status === 404) {
    return refusal('STORAGE_MISSING', `${what} was not found on the cloud server${detail}`);
  }
  return refusal('STORAGE_UNAVAILABLE', `cloud storage error ${status} while ${what}${detail}`);
}

/** Create a Cloud `ProjectStore` backed by an injectable REST transport. */
export function createCloudStore(options: CloudStoreOptions): CloudProjectStore {
  const baseUrl = trimSlashes(options.baseUrl);
  const projectId = options.projectId.trim();
  if (!baseUrl) throw refusal('STORAGE_PATH', 'cloud store requires a non-empty baseUrl');
  if (!projectId) throw refusal('STORAGE_PATH', 'cloud store requires a non-empty projectId');
  const name = options.name?.trim() || projectId;
  const appOrigin = options.appOrigin ?? (typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://studio.barocss.dev');

  const transport: CloudFetch = (url, init) => {
    const fn = options.fetch ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined);
    if (!fn) {
      return Promise.reject(refusal('STORAGE_UNAVAILABLE', 'fetch is not available for cloud project storage'));
    }
    return fn(url, init);
  };

  const authHeaders = (extra?: Record<string, string>): Record<string, string> => ({
    ...(options.headers ?? {}),
    ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    ...(extra ?? {}),
  });

  const request = async (url: string, init: RequestInit, what: string): Promise<Response> => {
    try {
      return await transport(url, {
        ...init,
        headers: authHeaders(init.headers as Record<string, string> | undefined),
      });
    } catch (error) {
      if (error instanceof BarocssError) throw error;
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      throw refusal('STORAGE_UNAVAILABLE', `cloud request failed while ${what}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const filesBase = `${baseUrl}/projects/${encodeURIComponent(projectId)}/files`;

  const store: CloudProjectStore = {
    kind: 'cloud',
    name,
    projectId,
    baseUrl,

    async list(dir?: string): Promise<StoreEntry[]> {
      const qs = dir ? `?dir=${encodeURIComponent(dir)}` : '';
      const res = await request(`${filesBase}${qs}`, { method: 'GET' }, 'listing project files');
      if (!res.ok) throw mapHttpError(res.status, 'listing project files', await res.text().catch(() => ''));
      const data = (await res.json()) as { entries?: StoreEntry[] } | StoreEntry[];
      const entries = Array.isArray(data) ? data : (data.entries ?? []);
      return entries
        .filter(entry => isUnder(entry.path, dir))
        .map(entry => ({ path: entry.path, size: entry.size, tag: stripQuotes(entry.tag) }))
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    },

    async read(path: string): Promise<StoreFile | null> {
      checkPath(path);
      const res = await request(`${filesBase}/${encodePath(path)}`, { method: 'GET' }, `reading ${path}`);
      if (res.status === 404) return null;
      if (!res.ok) throw mapHttpError(res.status, `reading ${path}`, await res.text().catch(() => ''));
      const rawTag = res.headers.get('etag') ?? res.headers.get('x-barocss-tag');
      const bytes = new Uint8Array(await res.arrayBuffer());
      const sha256 = sha256Hex(bytes);
      const tag = rawTag ? stripQuotes(rawTag) : sha256;
      return { bytes, tag, sha256 };
    },

    async write(
      path: string,
      bytes: Uint8Array,
      o: { expect?: string | null; expectSha256?: string | null; isCurrent?(): boolean } = {},
    ): Promise<{ tag: string; sha256?: string }> {
      checkPath(path);
      if (o.isCurrent && !o.isCurrent()) {
        throw new DOMException('The cloud write was superseded.', 'AbortError');
      }
      const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' };
      if (o.expect === null) headers['If-None-Match'] = '*';
      else if (typeof o.expect === 'string') headers['If-Match'] = o.expect;

      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const res = await request(
        `${filesBase}/${encodePath(path)}`,
        { method: 'PUT', headers, body: copy },
        path,
      );
      if (!res.ok) throw mapHttpError(res.status, path, await res.text().catch(() => ''));
      const sha256 = sha256Hex(bytes);
      const headerTag = res.headers.get('etag') ?? res.headers.get('x-barocss-tag');
      if (headerTag) return { tag: stripQuotes(headerTag), sha256 };
      const body = (await res.json().catch(() => null)) as { tag?: string } | null;
      return { tag: body?.tag ? stripQuotes(body.tag) : sha256, sha256 };
    },

    async remove(path: string, o: { expect?: string; expectSha256?: string } = {}): Promise<void> {
      checkPath(path);
      const headers: Record<string, string> = {};
      if (o.expect !== undefined) headers['If-Match'] = o.expect;
      const res = await request(
        `${filesBase}/${encodePath(path)}`,
        { method: 'DELETE', headers },
        path,
      );
      if (res.status === 404 && o.expect === undefined) return;
      if (res.status === 404 && o.expect !== undefined) {
        throw refusal('STORAGE_CHANGED', `${path} was removed before delete precondition`);
      }
      if (!res.ok) throw mapHttpError(res.status, `removing ${path}`, await res.text().catch(() => ''));
    },

    async createShareUrl(shareOptions: CloudShareOptions = {}): Promise<CloudSharePayload> {
      const access = shareOptions.access ?? 'view';
      const origin = shareOptions.appOrigin ?? appOrigin;
      const body = {
        part: shareOptions.part,
        branch: shareOptions.branch,
        versionId: shareOptions.versionId,
        access,
      };
      let shareId: string | undefined;
      let createdAt = new Date().toISOString();
      try {
        const res = await request(
          `${baseUrl}/projects/${encodeURIComponent(projectId)}/shares`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          },
          'creating share link',
        );
        if (res.ok) {
          const reply = (await res.json()) as { shareId?: string; url?: string; createdAt?: string };
          shareId = reply.shareId;
          if (reply.createdAt) createdAt = reply.createdAt;
          if (reply.url) {
            return {
              url: reply.url,
              shareId,
              projectId,
              baseUrl,
              part: shareOptions.part,
              branch: shareOptions.branch,
              versionId: shareOptions.versionId,
              access,
              createdAt,
            };
          }
        } else if (res.status === 401 || res.status === 403) {
          throw mapHttpError(res.status, 'creating share link', await res.text().catch(() => ''));
        }
      } catch (error) {
        if (error instanceof BarocssError && error.code === 'STORAGE_DENIED') throw error;
      }

      const url = buildShareUrlString(origin, {
        projectId,
        baseUrl,
        part: shareOptions.part,
        branch: shareOptions.branch,
        versionId: shareOptions.versionId,
        access,
        shareId,
      });
      return {
        url,
        shareId,
        projectId,
        baseUrl,
        part: shareOptions.part,
        branch: shareOptions.branch,
        versionId: shareOptions.versionId,
        access,
        createdAt,
      };
    },

    async syncBranch(
      part: string,
      localLog: VersionLog,
      syncOptions: { branch?: string; by?: string; at?: string; autoMerge?: boolean } = {},
    ): Promise<BranchSyncResult> {
      const branchName = syncOptions.branch ?? localLog.current;
      const localBranch = branchOf(localLog, branchName);
      const remote = await readVersions(store, part);
      if (remote && 'error' in remote) {
        throw refusal('STORAGE_UNAVAILABLE', `remote version log is invalid: ${remote.error}`);
      }
      if (!remote) {
        const written = await writeVersions(store, part, localLog, { expect: null });
        return { status: 'pushed', branch: branchName, head: localBranch.head, log: localLog, tag: written.tag };
      }

      const remoteLog = remote.log;
      const remoteTag = remote.tag;
      const remoteBranch = remoteLog.branches.find(b => b.name === branchName);
      if (!remoteBranch) {
        const combined = unionLogs(localLog, remoteLog, branchName, localBranch.head);
        const written = await writeVersions(store, part, combined, { expect: remoteTag });
        return { status: 'fast-forward-pushed', branch: branchName, head: localBranch.head, log: combined, tag: written.tag };
      }

      if (remoteBranch.head === localBranch.head) {
        return { status: 'up-to-date', branch: branchName, head: remoteBranch.head, log: remoteLog, tag: remoteTag };
      }

      const remoteAncestors = ancestorsOf(remoteLog, remoteBranch.head);
      if (remoteAncestors.has(localBranch.head)) {
        const pulled = unionLogs(remoteLog, localLog, branchName, remoteBranch.head);
        return { status: 'fast-forward-pulled', branch: branchName, head: remoteBranch.head, log: pulled, tag: remoteTag };
      }

      const localAncestors = ancestorsOf(localLog, localBranch.head);
      if (localAncestors.has(remoteBranch.head)) {
        const combined = unionLogs(localLog, remoteLog, branchName, localBranch.head);
        const written = await writeVersions(store, part, combined, { expect: remoteTag });
        return { status: 'fast-forward-pushed', branch: branchName, head: localBranch.head, log: combined, tag: written.tag };
      }

      // Branches diverged — combine version graphs to find common ancestor & run 3-way semantic merge.
      const combined = unionLogs(localLog, remoteLog, branchName, localBranch.head);
      const baseId = findBase(combined, localBranch.head, remoteBranch.head);
      if (!baseId) {
        return {
          status: 'diverged',
          branch: branchName,
          baseId: null,
          localHead: localBranch.head,
          remoteHead: remoteBranch.head,
          conflicts: [],
          remoteLog,
          remoteTag,
        };
      }

      const baseDoc = readVersion(combined, baseId);
      const localDoc = readVersion(combined, localBranch.head);
      const remoteDoc = readVersion(combined, remoteBranch.head);
      const merged = mergeDocs(baseDoc, localDoc, remoteDoc);
      if ('conflicts' in merged) {
        return {
          status: 'diverged',
          branch: branchName,
          baseId,
          localHead: localBranch.head,
          remoteHead: remoteBranch.head,
          conflicts: merged.conflicts,
          remoteLog,
          remoteTag,
        };
      }

      if (!syncOptions.autoMerge) {
        return {
          status: 'diverged',
          branch: branchName,
          baseId,
          localHead: localBranch.head,
          remoteHead: remoteBranch.head,
          conflicts: [],
          mergedPreview: merged.doc,
          remoteLog,
          remoteTag,
        };
      }

      const { snapshots, key } = keep(combined.snapshots, merged.doc);
      const mergeVer = versionOf({
        parents: [localBranch.head, remoteBranch.head],
        snapshot: key,
        revision: revisionOf(merged.doc),
        branch: branchName,
        note: `synced branch ${branchName}`,
        ...(syncOptions.by ? { by: syncOptions.by } : {}),
        at: syncOptions.at ?? new Date().toISOString(),
      });
      const finalLog: VersionLog = {
        ...combined,
        versions: [...combined.versions, mergeVer],
        branches: combined.branches.map(b => (b.name === branchName ? { ...b, head: mergeVer.id } : b)),
        snapshots,
      };
      const written = await writeVersions(store, part, finalLog, { expect: remoteTag });
      return {
        status: 'merged',
        branch: branchName,
        head: mergeVer.id,
        log: finalLog,
        doc: merged.doc,
        version: mergeVer,
        tag: written.tag,
      };
    },

    teamLibraries: {
      async list(): Promise<TeamLibrary[]> {
        const res = await request(`${baseUrl}/libraries`, { method: 'GET' }, 'listing team libraries');
        if (!res.ok) throw mapHttpError(res.status, 'listing team libraries', await res.text().catch(() => ''));
        const data = (await res.json()) as { libraries?: TeamLibrary[] } | TeamLibrary[];
        return Array.isArray(data) ? data : (data.libraries ?? []);
      },

      async readPart(libraryId: string, partId: string) {
        const libs = await store.teamLibraries.list();
        const lib = libs.find(l => l.id === libraryId);
        const catalogPart = lib?.parts.find(p => p.id === partId);
        if (!catalogPart) {
          throw refusal('STORAGE_MISSING', `team library part ${libraryId}/${partId} was not found`);
        }
        const res = await request(
          `${baseUrl}/libraries/${encodeURIComponent(libraryId)}/parts/${encodeURIComponent(partId)}`,
          { method: 'GET' },
          `reading team library part ${libraryId}/${partId}`,
        );
        if (!res.ok) throw mapHttpError(res.status, `team library part ${libraryId}/${partId}`, await res.text().catch(() => ''));
        const bytes = new Uint8Array(await res.arrayBuffer());
        const actualSha = sha256Hex(bytes);
        if (catalogPart.sha256 && actualSha !== catalogPart.sha256) {
          throw refusal(
            'STORAGE_CHANGED',
            `team library part ${libraryId}/${partId} SHA-256 mismatch (expected ${catalogPart.sha256}, got ${actualSha})`,
          );
        }
        const decoded = await readStudioFile(bytes);
        if ('error' in decoded) {
          throw refusal('STORAGE_UNAVAILABLE', `team library part ${libraryId}/${partId} is unreadable: ${decoded.error}`);
        }
        const tag = stripQuotes(res.headers.get('etag') ?? catalogPart.tag);
        return { part: catalogPart, doc: decoded.doc, bytes, sha256: actualSha, tag };
      },

      async publishPart(
        libraryId: string,
        input: PublishTeamPartInput,
        doc: StudioDoc,
        publishOptions: { expect?: string | null } = {},
      ) {
        const bytes = encodeStudioFile(doc);
        const sha256 = sha256Hex(bytes);
        const headers: Record<string, string> = {
          'Content-Type': 'application/octet-stream',
          'X-Barocss-Part-Meta': JSON.stringify({ ...input, sha256 }),
        };
        if (publishOptions.expect === null) headers['If-None-Match'] = '*';
        else if (typeof publishOptions.expect === 'string') headers['If-Match'] = publishOptions.expect;

        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const res = await request(
          `${baseUrl}/libraries/${encodeURIComponent(libraryId)}/parts/${encodeURIComponent(input.id)}`,
          { method: 'PUT', headers, body: copy },
          `publishing team library part ${libraryId}/${input.id}`,
        );
        if (!res.ok) throw mapHttpError(res.status, `publishing team library part ${libraryId}/${input.id}`, await res.text().catch(() => ''));
        const reply = (await res.json()) as { part: TeamLibraryPart; tag?: string };
        const tag = stripQuotes(res.headers.get('etag') ?? reply.tag ?? reply.part.tag);
        return { part: { ...reply.part, tag }, tag, sha256 };
      },
    },
  };

  return store;
}

// ——— Deterministic in-memory Cloud REST transport (for unit/integration tests and offline demos) ———

export interface MemoryCloudBackendOptions {
  /** Optional Bearer token required for all requests (returns 401 when mismatched). */
  requiredToken?: string;
  /** Initial team libraries seeded on the mock cloud server. */
  libraries?: Array<{
    id: string;
    name: string;
    description?: string;
    parts?: Array<{ meta: PublishTeamPartInput; doc: StudioDoc }>;
  }>;
  /** Optional deterministic clock for timestamps. */
  now?: () => string;
}

export interface MemoryCloudBackend {
  fetch: CloudFetch;
  /** Direct inspection of stored files per project (for assertions or simulating concurrent remote edits). */
  projects: Map<string, Map<string, { bytes: Uint8Array; tag: string }>>;
  /** Direct inspection of team library bytes (for simulating tamper tests). */
  libraryBlobs: Map<string, { part: TeamLibraryPart; bytes: Uint8Array }>;
}

function headerValue(headers: HeadersInit | undefined, name: string): string | null {
  if (!headers) return null;
  const target = name.toLowerCase();
  if (headers instanceof Headers) return headers.get(name);
  if (Array.isArray(headers)) {
    const found = headers.find(([k]) => k.toLowerCase() === target);
    return found ? found[1] : null;
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return null;
}

async function bodyToBytes(body: BodyInit | null | undefined): Promise<Uint8Array> {
  if (!body) return new Uint8Array(0);
  if (typeof body === 'string') return new TextEncoder().encode(body);
  if (body instanceof Uint8Array) return new Uint8Array(body);
  if (body instanceof ArrayBuffer) return new Uint8Array(body.slice(0));
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength));
  if (typeof Blob !== 'undefined' && body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  return new Uint8Array(0);
}

/** Deterministic in-memory HTTP transport implementing the full Cloud ProjectStore REST protocol. */
export function createMemoryCloudTransport(options: MemoryCloudBackendOptions = {}): MemoryCloudBackend {
  const projects = new Map<string, Map<string, { bytes: Uint8Array; tag: string }>>();
  const libraries = new Map<string, { id: string; name: string; description?: string }>();
  const libraryBlobs = new Map<string, { part: TeamLibraryPart; bytes: Uint8Array }>();
  let serial = 0;
  let shareSerial = 0;
  const now = options.now ?? (() => new Date().toISOString());

  const nextTag = (bytes: Uint8Array) => `c${++serial}-${sha256Hex(bytes).slice(0, 12)}`;
  const libKey = (libId: string, partId: string) => `${libId}/${partId}`;

  for (const lib of options.libraries ?? []) {
    libraries.set(lib.id, { id: lib.id, name: lib.name, description: lib.description });
    for (const seed of lib.parts ?? []) {
      const bytes = encodeStudioFile(seed.doc);
      const tag = nextTag(bytes);
      const part: TeamLibraryPart = {
        ...seed.meta,
        path: `${lib.id}/${seed.meta.id}.bcad`,
        sha256: sha256Hex(bytes),
        tag,
        bytes: bytes.byteLength,
        updatedAt: now(),
      };
      libraryBlobs.set(libKey(lib.id, seed.meta.id), { part, bytes });
    }
  }

  const projectBucket = (projectId: string) => {
    let bucket = projects.get(projectId);
    if (!bucket) {
      bucket = new Map();
      projects.set(projectId, bucket);
    }
    return bucket;
  };

  const fetchImpl: CloudFetch = async (input, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    if (options.requiredToken) {
      const auth = headerValue(init.headers, 'authorization');
      if (auth !== `Bearer ${options.requiredToken}`) {
        return new Response('Unauthorized', { status: 401 });
      }
    }

    const url = new URL(input);
    const pathname = url.pathname;

    // 1. Project file listing: GET .../projects/:id/files
    const listMatch = pathname.match(/\/projects\/([^/]+)\/files\/?$/);
    if (listMatch && method === 'GET') {
      const projectId = decodeURIComponent(listMatch[1]);
      const dir = url.searchParams.get('dir') ?? undefined;
      const bucket = projectBucket(projectId);
      const entries: StoreEntry[] = [];
      for (const [path, file] of bucket) {
        if (isUnder(path, dir)) entries.push({ path, size: file.bytes.byteLength, tag: file.tag });
      }
      entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      return new Response(JSON.stringify({ entries }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // 2. Project file CRUD: GET/PUT/DELETE .../projects/:id/files/:path+
    const fileMatch = pathname.match(/\/projects\/([^/]+)\/files\/(.+)$/);
    if (fileMatch) {
      const projectId = decodeURIComponent(fileMatch[1]);
      const filePath = fileMatch[2].split('/').map(decodeURIComponent).join('/');
      const bucket = projectBucket(projectId);
      const existing = bucket.get(filePath);

      if (method === 'GET') {
        if (!existing) return new Response('Not found', { status: 404 });
        const copy = new Uint8Array(existing.bytes.byteLength);
        copy.set(existing.bytes);
        return new Response(copy, {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            ETag: `"${existing.tag}"`,
          },
        });
      }

      if (method === 'PUT') {
        const ifMatch = headerValue(init.headers, 'if-match');
        const ifNoneMatch = headerValue(init.headers, 'if-none-match');
        if (ifNoneMatch === '*' && existing) {
          return new Response('Precondition Failed: file already exists', { status: 412 });
        }
        if (ifMatch !== null) {
          const expected = stripQuotes(ifMatch);
          if (!existing || existing.tag !== expected) {
            return new Response('Precondition Failed: ETag mismatch', { status: 412 });
          }
        }
        const bytes = await bodyToBytes(init.body);
        const tag = nextTag(bytes);
        bucket.set(filePath, { bytes, tag });
        return new Response(JSON.stringify({ tag }), {
          status: existing ? 200 : 201,
          headers: {
            'Content-Type': 'application/json',
            ETag: `"${tag}"`,
          },
        });
      }

      if (method === 'DELETE') {
        const ifMatch = headerValue(init.headers, 'if-match');
        if (ifMatch !== null) {
          const expected = stripQuotes(ifMatch);
          if (!existing || existing.tag !== expected) {
            return new Response('Precondition Failed: ETag mismatch', { status: 412 });
          }
        }
        if (!existing) return new Response('Not found', { status: 404 });
        bucket.delete(filePath);
        return new Response(null, { status: 204 });
      }
    }

    // 3. Share link creation: POST .../projects/:id/shares
    const shareMatch = pathname.match(/\/projects\/([^/]+)\/shares\/?$/);
    if (shareMatch && method === 'POST') {
      const shareId = `shr_${++shareSerial}`;
      return new Response(JSON.stringify({ shareId, createdAt: now() }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // 4. Team libraries list: GET .../libraries
    if (/\/libraries\/?$/.test(pathname) && method === 'GET') {
      const out: TeamLibrary[] = [];
      for (const lib of libraries.values()) {
        const parts: TeamLibraryPart[] = [];
        for (const [key, entry] of libraryBlobs) {
          if (key.startsWith(`${lib.id}/`)) parts.push(entry.part);
        }
        parts.sort((a, b) => a.id.localeCompare(b.id));
        out.push({ ...lib, parts });
      }
      out.sort((a, b) => a.id.localeCompare(b.id));
      return new Response(JSON.stringify({ libraries: out }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // 5. Team library part read / publish: GET/PUT .../libraries/:libId/parts/:partId
    const libPartMatch = pathname.match(/\/libraries\/([^/]+)\/parts\/([^/]+)$/);
    if (libPartMatch) {
      const libraryId = decodeURIComponent(libPartMatch[1]);
      const partId = decodeURIComponent(libPartMatch[2]);
      const key = libKey(libraryId, partId);
      const existing = libraryBlobs.get(key);

      if (method === 'GET') {
        if (!existing) return new Response('Not found', { status: 404 });
        const copy = new Uint8Array(existing.bytes.byteLength);
        copy.set(existing.bytes);
        return new Response(copy, {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            ETag: `"${existing.part.tag}"`,
            'X-Barocss-Sha256': existing.part.sha256,
          },
        });
      }

      if (method === 'PUT') {
        const ifMatch = headerValue(init.headers, 'if-match');
        const ifNoneMatch = headerValue(init.headers, 'if-none-match');
        if (ifNoneMatch === '*' && existing) {
          return new Response('Precondition Failed: part already exists', { status: 412 });
        }
        if (ifMatch !== null) {
          const expected = stripQuotes(ifMatch);
          if (!existing || existing.part.tag !== expected) {
            return new Response('Precondition Failed: ETag mismatch', { status: 412 });
          }
        }
        if (!libraries.has(libraryId)) {
          libraries.set(libraryId, { id: libraryId, name: libraryId });
        }
        const metaRaw = headerValue(init.headers, 'x-barocss-part-meta');
        const meta = metaRaw ? (JSON.parse(metaRaw) as PublishTeamPartInput) : { id: partId, name: partId, category: 'general', version: '1.0.0' };
        const bytes = await bodyToBytes(init.body);
        const tag = nextTag(bytes);
        const part: TeamLibraryPart = {
          id: partId,
          name: meta.name,
          category: meta.category,
          version: meta.version,
          tags: meta.tags,
          description: meta.description,
          path: `${libraryId}/${partId}.bcad`,
          sha256: sha256Hex(bytes),
          tag,
          bytes: bytes.byteLength,
          updatedAt: now(),
        };
        libraryBlobs.set(key, { part, bytes });
        return new Response(JSON.stringify({ part, tag }), {
          status: existing ? 200 : 201,
          headers: {
            'Content-Type': 'application/json',
            ETag: `"${tag}"`,
          },
        });
      }
    }

    return new Response(`Unhandled cloud route: ${method} ${pathname}`, { status: 404 });
  };

  return { fetch: fetchImpl, projects, libraryBlobs };
}

/**
 * Create a self-contained local Cloud ProjectStore sandbox backed by `createMemoryCloudTransport`
 * with a seeded team standard-parts library for offline collaboration previews and demos.
 */
export function createLocalCloudDemoStore(projectId = 'hardware-team-demo'): CloudProjectStore {
  const spacer = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 }),
    { kind: 'extrude', sketch: 0, height: 10 },
  );
  const plate = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 25] }),
    { kind: 'extrude', sketch: 0, height: 4 },
  );
  const backend = createMemoryCloudTransport({
    libraries: [
      {
        id: 'std-hardware',
        name: 'Team Standard Hardware',
        description: 'Approved fasteners, spacers, and mounting plates',
        parts: [
          {
            meta: { id: 'spacer-m6-10', name: 'M6 Standoff Spacer (10 mm)', category: 'spacers', version: '1.2.0', tags: ['m6', 'aluminum'] },
            doc: spacer,
          },
          {
            meta: { id: 'mount-plate-40x25', name: 'Mounting Plate 40×25×4', category: 'brackets', version: '2.0.1', tags: ['bracket', 'steel'] },
            doc: plate,
          },
        ],
      },
    ],
  });
  return createCloudStore({
    baseUrl: 'https://cloud.barocss.dev/api/v1',
    projectId,
    name: projectId,
    fetch: backend.fetch,
  });
}
