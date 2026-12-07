// Persistent Cloud ProjectStore, Share Links & Team Standard-Parts Library REST server (#1794 / P3-1).
// Implements 100% of `apps/cad-studio/src/storage/cloudStore.ts`'s REST contract over Node's built-in
// `node:http` with zero external runtime dependencies, content-addressed blob storage, atomic manifest
// writes, ETag optimistic concurrency (`If-Match` / `If-None-Match`), and optional Bearer token auth.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';
import { encodeStudioFile, rectanglePart, type StudioDoc } from '@barocss/cad-model/doc';
import type { EcoGateChecks, HlcTimestamp } from '@barocss/cad';
import type { CloudShareAccess, PublishTeamPartInput, TeamLibrary, TeamLibraryPart } from '../src/storage/cloudStore';
import { CollabRoomHub } from './collabRoomHub';
import { OAuth21Server } from './oauth21Server';
import { PersistentPlmVaultStore, type PlmCheckInInput } from './plmVaultStore';
import { RemoteMcpGateway } from './remoteMcpGateway';

export interface CloudPlmServerOptions {
  /** Directory on disk where projects, blobs, shares, and libraries are persisted. */
  readonly dataDir: string;
  /** Optional Bearer token required for all non-health requests. */
  readonly requiredToken?: string;
  /** Allowed CORS origin header value. Defaults to `*` for local/studio usage. */
  readonly corsOrigin?: string;
  /** Maximum request payload size in bytes (default 32 MiB). */
  readonly maxBodyBytes?: number;
  /** Whether to seed starter standard parts in Team Libraries when the catalog is empty. Default: true. */
  readonly seedStarterLibraries?: boolean;
  /** Require OAuth 2.1 PKCE Bearer access tokens on `/mcp`. Default: false (enable in production). */
  readonly requireOAuth?: boolean;
  /** Optional HMAC secret for signing OAuth 2.1 access tokens. */
  readonly oauthSecret?: string;
  /** Optional public origin override (e.g. `https://cad.example.com`) for OAuth metadata & Studio links. */
  readonly publicOrigin?: string;
  /** Optional Studio web app origin for "Open in BaroCSS CAD Studio" links. */
  readonly studioWebOrigin?: string;
}

export interface PersistedFileRecord {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
  readonly tag: string;
  readonly updatedAt: string;
}

interface ProjectManifest {
  readonly projectId: string;
  readonly files: Record<string, PersistedFileRecord>;
}

export interface PersistedShareRecord {
  readonly shareId: string;
  readonly projectId: string;
  readonly access: CloudShareAccess;
  readonly part?: string;
  readonly branch?: string;
  readonly versionId?: string;
  readonly createdAt: string;
}

interface LibraryCatalog {
  readonly libraries: Record<
    string,
    {
      id: string;
      name: string;
      description?: string;
      parts: Record<string, TeamLibraryPart>;
    }
  >;
}

export interface CloudPlmServerHandle {
  readonly server: Server;
  readonly port: number;
  readonly host: string;
  readonly baseUrl: string;
  readonly dataDir: string;
  close(): Promise<void>;
}

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function stripEtag(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.replace(/^W\//, '').replace(/^"(.*)"$/, '$1');
}

function safeId(raw: string): string | null {
  const value = raw.trim();
  if (!value || !SAFE_ID_RE.test(value) || value === '.' || value === '..') return null;
  return value;
}

function sanitizeRelPath(raw: string): string | null {
  if (!raw || raw.includes('\0') || raw.includes('\\')) return null;
  const normalized = raw.replace(/^\/+/, '');
  if (!normalized) return null;
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return null;
  }
  return segments.join('/');
}

function atomicWriteJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  renameSync(tmp, filePath);
}

function atomicWriteBytes(filePath: string, bytes: Uint8Array): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, filePath);
}

function readJsonOr<T>(filePath: string, fallback: T): T {
  if (!existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        reject(new Error(`Payload exceeds ${maxBytes} bytes limit`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}

function tokenMatches(actual: string | undefined, expected: string): boolean {
  if (!actual) return false;
  const m = actual.match(/^Bearer\s+(.+)$/i);
  if (!m) return false;
  const a = Buffer.from(m[1], 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.byteLength !== b.byteLength) return false;
  return timingSafeEqual(a, b);
}

function createStarterPartDoc(width: number, depth: number, height: number): StudioDoc {
  return rectanglePart(width, depth, height);
}

/**
 * Disk-backed persistent store backing the Cloud Project, Share, and Team Libraries REST API.
 */
export class PersistentCloudVault {
  readonly dataDir: string;
  private readonly sharesFile: string;
  private readonly librariesFile: string;
  private readonly blobsDir: string;
  private readonly projectsDir: string;

  constructor(dataDir: string, options: { seedStarterLibraries?: boolean } = {}) {
    this.dataDir = dataDir;
    this.sharesFile = join(dataDir, 'shares.json');
    this.librariesFile = join(dataDir, 'libraries', 'catalog.json');
    this.blobsDir = join(dataDir, 'blobs');
    this.projectsDir = join(dataDir, 'projects');
    mkdirSync(this.blobsDir, { recursive: true });
    mkdirSync(this.projectsDir, { recursive: true });

    if (options.seedStarterLibraries !== false && !existsSync(this.librariesFile)) {
      this.seedStarterStandardParts();
    }
  }

  private blobPath(sha256: string): string {
    return join(this.blobsDir, `${sha256}.bin`);
  }

  private writeBlob(bytes: Uint8Array): string {
    const sha256 = sha256Of(bytes);
    const target = this.blobPath(sha256);
    if (!existsSync(target)) {
      atomicWriteBytes(target, bytes);
    }
    return sha256;
  }

  private readBlob(sha256: string): Uint8Array | null {
    const target = this.blobPath(sha256);
    if (!existsSync(target)) return null;
    return new Uint8Array(readFileSync(target));
  }

  private projectManifestPath(projectId: string): string {
    return join(this.projectsDir, projectId, 'manifest.json');
  }

  private readProjectManifest(projectId: string): ProjectManifest {
    return readJsonOr<ProjectManifest>(this.projectManifestPath(projectId), {
      projectId,
      files: {},
    });
  }

  private writeProjectManifest(manifest: ProjectManifest): void {
    atomicWriteJson(this.projectManifestPath(manifest.projectId), manifest);
  }

  private readCatalog(): LibraryCatalog {
    return readJsonOr<LibraryCatalog>(this.librariesFile, { libraries: {} });
  }

  private writeCatalog(catalog: LibraryCatalog): void {
    atomicWriteJson(this.librariesFile, catalog);
  }

  private readShares(): Record<string, PersistedShareRecord> {
    return readJsonOr<Record<string, PersistedShareRecord>>(this.sharesFile, {});
  }

  private writeShares(shares: Record<string, PersistedShareRecord>): void {
    atomicWriteJson(this.sharesFile, shares);
  }

  private seedStarterStandardParts(): void {
    const starters: Array<{ libId: string; libName: string; libDesc: string; input: PublishTeamPartInput; doc: StudioDoc }> = [
      {
        libId: 'hardware-standard',
        libName: 'Standard Hardware & Mounts',
        libDesc: 'Shared mechanical mounting plates, standoffs, and brackets',
        input: {
          id: 'nema17-flange-plate',
          name: 'NEMA-17 Motor Flange Plate',
          category: 'Mounts',
          version: '1.0.0',
          tags: ['nema17', 'aluminum', 'cnc'],
          description: '42x42x6 mm precision stepper motor flange plate',
        },
        doc: createStarterPartDoc(42, 42, 6),
      },
      {
        libId: 'hardware-standard',
        libName: 'Standard Hardware & Mounts',
        libDesc: 'Shared mechanical mounting plates, standoffs, and brackets',
        input: {
          id: 'din-rail-clip-35mm',
          name: '35mm DIN Rail Adapter Block',
          category: 'Enclosures',
          version: '1.2.0',
          tags: ['din-rail', 'industrial'],
          description: '35x45x12 mm DIN rail mounting block',
        },
        doc: createStarterPartDoc(35, 45, 12),
      },
    ];
    for (const s of starters) {
      const bytes = encodeStudioFile(s.doc);
      this.publishLibraryPart(s.libId, s.input, bytes, {
        libraryName: s.libName,
        libraryDescription: s.libDesc,
      });
    }
  }

  listProjectFiles(projectId: string, dir?: string): PersistedFileRecord[] {
    const manifest = this.readProjectManifest(projectId);
    const prefix = dir ? `${dir.replace(/^\/+|\/+$/g, '')}/` : '';
    return Object.values(manifest.files)
      .filter(f => (!prefix ? true : f.path.startsWith(prefix)))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  readProjectFile(projectId: string, relPath: string): { record: PersistedFileRecord; bytes: Uint8Array } | null {
    const manifest = this.readProjectManifest(projectId);
    const record = manifest.files[relPath];
    if (!record) return null;
    const bytes = this.readBlob(record.sha256);
    if (!bytes) return null;
    return { record, bytes };
  }

  writeProjectFile(
    projectId: string,
    relPath: string,
    bytes: Uint8Array,
    precondition: { ifMatch?: string | null; ifNoneMatch?: string | null } = {},
  ): { ok: true; record: PersistedFileRecord } | { ok: false; status: 412; message: string } {
    const manifest = this.readProjectManifest(projectId);
    const existing = manifest.files[relPath];
    if (precondition.ifNoneMatch === '*' && existing) {
      return { ok: false, status: 412, message: `File ${relPath} already exists` };
    }
    if (precondition.ifMatch && (!existing || existing.tag !== precondition.ifMatch)) {
      return {
        ok: false,
        status: 412,
        message: `ETag mismatch for ${relPath} (expected ${precondition.ifMatch}, actual ${existing?.tag ?? 'none'})`,
      };
    }

    const sha256 = this.writeBlob(bytes);
    const tag = `${sha256.slice(0, 16)}-${Date.now().toString(36)}`;
    const record: PersistedFileRecord = {
      path: relPath,
      size: bytes.byteLength,
      sha256,
      tag,
      updatedAt: new Date().toISOString(),
    };
    const next: ProjectManifest = {
      projectId,
      files: { ...manifest.files, [relPath]: record },
    };
    this.writeProjectManifest(next);
    return { ok: true, record };
  }

  deleteProjectFile(
    projectId: string,
    relPath: string,
    precondition: { ifMatch?: string | null } = {},
  ): { ok: true; deleted: boolean } | { ok: false; status: 412; message: string } {
    const manifest = this.readProjectManifest(projectId);
    const existing = manifest.files[relPath];
    if (!existing) {
      if (precondition.ifMatch) {
        return { ok: false, status: 412, message: `File ${relPath} was already removed` };
      }
      return { ok: true, deleted: false };
    }
    if (precondition.ifMatch && existing.tag !== precondition.ifMatch) {
      return { ok: false, status: 412, message: `ETag mismatch while deleting ${relPath}` };
    }
    const files = { ...manifest.files };
    delete files[relPath];
    this.writeProjectManifest({ projectId, files });
    return { ok: true, deleted: true };
  }

  createShare(input: {
    projectId: string;
    access: CloudShareAccess;
    part?: string;
    branch?: string;
    versionId?: string;
  }): PersistedShareRecord {
    const shares = this.readShares();
    const shareId = `sh_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const record: PersistedShareRecord = {
      shareId,
      projectId: input.projectId,
      access: input.access,
      ...(input.part ? { part: input.part } : {}),
      ...(input.branch ? { branch: input.branch } : {}),
      ...(input.versionId ? { versionId: input.versionId } : {}),
      createdAt: new Date().toISOString(),
    };
    shares[shareId] = record;
    this.writeShares(shares);
    return record;
  }

  getShare(shareId: string): PersistedShareRecord | null {
    const shares = this.readShares();
    return shares[shareId] ?? null;
  }

  listLibraries(): TeamLibrary[] {
    const catalog = this.readCatalog();
    return Object.values(catalog.libraries).map(lib => ({
      id: lib.id,
      name: lib.name,
      ...(lib.description ? { description: lib.description } : {}),
      parts: Object.values(lib.parts).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    }));
  }

  readLibraryPart(libraryId: string, partId: string): { part: TeamLibraryPart; bytes: Uint8Array } | null {
    const catalog = this.readCatalog();
    const lib = catalog.libraries[libraryId];
    const part = lib?.parts[partId];
    if (!part) return null;
    const bytes = this.readBlob(part.sha256);
    if (!bytes) return null;
    return { part, bytes };
  }

  publishLibraryPart(
    libraryId: string,
    input: PublishTeamPartInput,
    bytes: Uint8Array,
    options: {
      ifMatch?: string | null;
      ifNoneMatch?: string | null;
      libraryName?: string;
      libraryDescription?: string;
    } = {},
  ): { ok: true; part: TeamLibraryPart } | { ok: false; status: 412; message: string } {
    const catalog = this.readCatalog();
    const existingLib = catalog.libraries[libraryId] ?? {
      id: libraryId,
      name: options.libraryName ?? libraryId,
      ...(options.libraryDescription ? { description: options.libraryDescription } : {}),
      parts: {},
    };
    const existingPart = existingLib.parts[input.id];
    if (options.ifNoneMatch === '*' && existingPart) {
      return { ok: false, status: 412, message: `Library part ${libraryId}/${input.id} already exists` };
    }
    if (options.ifMatch && (!existingPart || existingPart.tag !== options.ifMatch)) {
      return { ok: false, status: 412, message: `ETag mismatch for library part ${libraryId}/${input.id}` };
    }

    const sha256 = this.writeBlob(bytes);
    const tag = `${sha256.slice(0, 16)}-${Date.now().toString(36)}`;
    const part: TeamLibraryPart = {
      id: input.id,
      name: input.name,
      category: input.category,
      path: `${libraryId}/${input.id}.bcad`,
      version: input.version,
      sha256,
      tag,
      bytes: bytes.byteLength,
      ...(input.tags ? { tags: input.tags } : {}),
      ...(input.description ? { description: input.description } : {}),
      updatedAt: new Date().toISOString(),
    };
    const nextCatalog: LibraryCatalog = {
      libraries: {
        ...catalog.libraries,
        [libraryId]: {
          ...existingLib,
          parts: { ...existingLib.parts, [input.id]: part },
        },
      },
    };
    this.writeCatalog(nextCatalog);
    return { ok: true, part };
  }

  stats(): { libraryCount: number; shareCount: number } {
    const catalog = this.readCatalog();
    const shares = this.readShares();
    return {
      libraryCount: Object.keys(catalog.libraries).length,
      shareCount: Object.keys(shares).length,
    };
  }
}

/**
 * Creates a request handler implementing the BaroCSS Cloud ProjectStore, Share & Team Libraries REST API.
 */
export function createCloudPlmHandler(options: CloudPlmServerOptions) {
  const startedAt = Date.now();
  const vault = new PersistentCloudVault(options.dataDir, {
    seedStarterLibraries: options.seedStarterLibraries,
  });
  const collabHub = new CollabRoomHub(options.dataDir);
  const plmStore = new PersistentPlmVaultStore(options.dataDir, {
    seedStarterAssembly: options.seedStarterLibraries,
  });
  const oauth = new OAuth21Server({
    ...(options.oauthSecret ? { signingSecret: options.oauthSecret } : {}),
    ...(options.publicOrigin ? { publicOrigin: options.publicOrigin } : {}),
  });
  const remoteMcp = new RemoteMcpGateway({
    vault,
    plmStore,
    oauth,
    requireOAuth: options.requireOAuth ?? process.env.CAD_CLOUD_REQUIRE_OAUTH === '1',
    ...(options.studioWebOrigin ? { studioWebOrigin: options.studioWebOrigin } : {}),
  });
  const corsOrigin = options.corsOrigin ?? '*';
  const maxBodyBytes = options.maxBodyBytes ?? 32 * 1024 * 1024;

  const setCors = (res: ServerResponse) => {
    res.setHeader('Access-Control-Allow-Origin', corsOrigin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, If-Match, If-None-Match, X-Barocss-Part-Meta, Mcp-Session-Id');
    res.setHeader('Access-Control-Expose-Headers', 'ETag, X-Barocss-Tag, Mcp-Session-Id');
  };

  const sendJson = (res: ServerResponse, status: number, payload: unknown, extraHeaders: Record<string, string> = {}) => {
    setCors(res);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
    res.end(JSON.stringify(payload));
  };

  const sendText = (res: ServerResponse, status: number, text: string) => {
    setCors(res);
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(text);
  };

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    setCors(res);
    const method = (req.method ?? 'GET').toUpperCase();
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
    const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';

    // Public health check endpoint
    if (method === 'GET' && (pathname === '/api/v1/health' || pathname === '/health')) {
      const s = vault.stats();
      sendJson(res, 200, {
        ok: true,
        service: 'barocss-cloud-plm',
        version: 1,
        uptimeMs: Date.now() - startedAt,
        libraryCount: s.libraryCount,
        shareCount: s.shareCount,
        activeCollabRooms: collabHub.activeRoomCount(),
        plmRevisionCount: plmStore.revisionCount(),
        remoteMcpEndpoint: '/mcp',
        oauthDiscovery: '/.well-known/oauth-protected-resource',
        chatgptWidgetPreview: '/widgets/cad-preview',
      });
      return;
    }

    // OAuth 2.1 PKCE discovery & token endpoints (`/.well-known/oauth-*`, `/oauth/*`)
    if (pathname.startsWith('/.well-known/oauth-') || pathname.startsWith('/oauth/')) {
      if (await oauth.handleRequest(req, res, parsedUrl, pathname)) return;
    }

    // Remote Streamable HTTP MCP (`/mcp`) + ChatGPT Apps SDK interactive 3D widget (`/widgets/cad-preview`)
    if (pathname === '/mcp' || pathname === '/widgets/cad-preview' || pathname.startsWith('/widgets/cad-preview/')) {
      if (await remoteMcp.handleRequest(req, res, parsedUrl, pathname)) return;
    }

    // Optional Bearer Token authentication (supports `?token=` query param for browser EventSource SSE)
    const queryToken = parsedUrl.searchParams.get('token');
    const authHeader = req.headers.authorization ?? (queryToken ? `Bearer ${queryToken}` : undefined);
    if (options.requiredToken && !tokenMatches(authHeader, options.requiredToken)) {
      sendText(res, 401, 'Unauthorized: valid Bearer token required');
      return;
    }

    try {
      // 1. Project Files API: /api/v1/projects/:projectId/files[/*path]
      const filesListMatch = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/files$/);
      if (filesListMatch && method === 'GET') {
        const projectId = safeId(decodeURIComponent(filesListMatch[1]));
        if (!projectId) { sendText(res, 400, 'Invalid projectId'); return; }
        const dir = parsedUrl.searchParams.get('dir') ?? undefined;
        const entries = vault.listProjectFiles(projectId, dir).map(f => ({
          path: f.path,
          size: f.size,
          tag: f.tag,
        }));
        sendJson(res, 200, { entries });
        return;
      }

      const fileMatch = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/files\/(.+)$/);
      if (fileMatch) {
        const projectId = safeId(decodeURIComponent(fileMatch[1]));
        const relPath = sanitizeRelPath(fileMatch[2].split('/').map(decodeURIComponent).join('/'));
        if (!projectId || !relPath) { sendText(res, 400, 'Invalid project or file path'); return; }

        if (method === 'GET') {
          const found = vault.readProjectFile(projectId, relPath);
          if (!found) { sendText(res, 404, 'Not found'); return; }
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(found.bytes.byteLength),
            ETag: `"${found.record.tag}"`,
            'X-Barocss-Tag': found.record.tag,
          });
          res.end(found.bytes);
          return;
        }

        if (method === 'PUT') {
          const bytes = await readBody(req, maxBodyBytes);
          const result = vault.writeProjectFile(projectId, relPath, bytes, {
            ifMatch: stripEtag(req.headers['if-match'] as string | undefined),
            ifNoneMatch: stripEtag(req.headers['if-none-match'] as string | undefined),
          });
          if (!result.ok) { sendText(res, result.status, result.message); return; }
          sendJson(
            res,
            200,
            { tag: result.record.tag, sha256: result.record.sha256, size: result.record.size },
            { ETag: `"${result.record.tag}"`, 'X-Barocss-Tag': result.record.tag },
          );
          return;
        }

        if (method === 'DELETE') {
          const result = vault.deleteProjectFile(projectId, relPath, {
            ifMatch: stripEtag(req.headers['if-match'] as string | undefined),
          });
          if (!result.ok) { sendText(res, result.status, result.message); return; }
          res.writeHead(204);
          res.end();
          return;
        }
      }

      // 2. Persisted Share Links API: POST /api/v1/projects/:projectId/shares & GET /api/v1/shares/:shareId
      const shareCreateMatch = pathname.match(/^\/api\/v1\/projects\/([^/]+)\/shares$/);
      if (shareCreateMatch && method === 'POST') {
        const projectId = safeId(decodeURIComponent(shareCreateMatch[1]));
        if (!projectId) { sendText(res, 400, 'Invalid projectId'); return; }
        const raw = await readBody(req, 64 * 1024);
        const body = raw.byteLength ? (JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>) : {};
        const rawAccess = body.access;
        const access: CloudShareAccess = rawAccess === 'edit' || rawAccess === 'comment' ? rawAccess : 'view';
        const share = vault.createShare({
          projectId,
          access,
          part: typeof body.part === 'string' ? body.part : undefined,
          branch: typeof body.branch === 'string' ? body.branch : undefined,
          versionId: typeof body.versionId === 'string' ? body.versionId : undefined,
        });
        sendJson(res, 201, share);
        return;
      }

      const shareGetMatch = pathname.match(/^\/api\/v1\/shares\/([^/]+)$/);
      if (shareGetMatch && method === 'GET') {
        const shareId = safeId(decodeURIComponent(shareGetMatch[1]));
        if (!shareId) { sendText(res, 400, 'Invalid shareId'); return; }
        const found = vault.getShare(shareId);
        if (!found) { sendText(res, 404, 'Share link not found'); return; }
        sendJson(res, 200, found);
        return;
      }

      // 3. Shared Team Standard-Parts Libraries API: /api/v1/libraries
      if (pathname === '/api/v1/libraries' && method === 'GET') {
        sendJson(res, 200, { libraries: vault.listLibraries() });
        return;
      }

      const libPartMatch = pathname.match(/^\/api\/v1\/libraries\/([^/]+)\/parts\/([^/]+)$/);
      if (libPartMatch) {
        const libraryId = safeId(decodeURIComponent(libPartMatch[1]));
        const partId = safeId(decodeURIComponent(libPartMatch[2]));
        if (!libraryId || !partId) { sendText(res, 400, 'Invalid libraryId or partId'); return; }

        if (method === 'GET') {
          const found = vault.readLibraryPart(libraryId, partId);
          if (!found) { sendText(res, 404, 'Library part not found'); return; }
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(found.bytes.byteLength),
            ETag: `"${found.part.tag}"`,
            'X-Barocss-Tag': found.part.tag,
          });
          res.end(found.bytes);
          return;
        }

        if (method === 'PUT') {
          const bytes = await readBody(req, maxBodyBytes);
          const metaHeader = req.headers['x-barocss-part-meta'];
          const parsedMeta = typeof metaHeader === 'string'
            ? (JSON.parse(metaHeader) as Partial<PublishTeamPartInput & { sha256?: string }>)
            : {};
          const actualSha = sha256Of(bytes);
          if (parsedMeta.sha256 && parsedMeta.sha256 !== actualSha) {
            sendText(res, 400, 'SHA-256 digest mismatch on library part upload');
            return;
          }
          const result = vault.publishLibraryPart(
            libraryId,
            {
              id: partId,
              name: parsedMeta.name?.trim() || partId,
              category: parsedMeta.category?.trim() || 'General',
              version: parsedMeta.version?.trim() || '1.0.0',
              ...(parsedMeta.tags ? { tags: parsedMeta.tags } : {}),
              ...(parsedMeta.description ? { description: parsedMeta.description } : {}),
            },
            bytes,
            {
              ifMatch: stripEtag(req.headers['if-match'] as string | undefined),
              ifNoneMatch: stripEtag(req.headers['if-none-match'] as string | undefined),
            },
          );
          if (!result.ok) { sendText(res, result.status, result.message); return; }
          sendJson(
            res,
            200,
            { part: result.part, tag: result.part.tag, sha256: result.part.sha256 },
            { ETag: `"${result.part.tag}"`, 'X-Barocss-Tag': result.part.tag },
          );
          return;
        }
      }

      // 4. Real-Time Multi-User CRDT Collaboration Rooms API: /api/v1/collab/rooms/:roomId/...
      const roomStateMatch = pathname.match(/^\/api\/v1\/collab\/rooms\/([^/]+)\/state$/);
      if (roomStateMatch && method === 'GET') {
        const roomId = safeId(decodeURIComponent(roomStateMatch[1]));
        if (!roomId) { sendText(res, 400, 'Invalid roomId'); return; }
        sendJson(res, 200, collabHub.getSnapshot(roomId));
        return;
      }

      const roomStreamMatch = pathname.match(/^\/api\/v1\/collab\/rooms\/([^/]+)\/stream$/);
      if (roomStreamMatch && method === 'GET') {
        const roomId = safeId(decodeURIComponent(roomStreamMatch[1]));
        if (!roomId) { sendText(res, 400, 'Invalid roomId'); return; }
        const peerId = safeId(parsedUrl.searchParams.get('peerId') ?? '') ?? `peer_${randomUUID().slice(0, 8)}`;
        const userName = (parsedUrl.searchParams.get('userName') ?? 'Engineer').slice(0, 48);
        const color = (parsedUrl.searchParams.get('color') ?? '#38bdf8').slice(0, 24);
        const workspace = (parsedUrl.searchParams.get('workspace') ?? 'Design').slice(0, 32);
        collabHub.attachStream(roomId, req, res, { peerId, userName, color, workspace }, corsOrigin);
        return;
      }

      const roomPresenceMatch = pathname.match(/^\/api\/v1\/collab\/rooms\/([^/]+)\/presence$/);
      if (roomPresenceMatch && method === 'POST') {
        const roomId = safeId(decodeURIComponent(roomPresenceMatch[1]));
        if (!roomId) { sendText(res, 400, 'Invalid roomId'); return; }
        const body = JSON.parse(new TextDecoder().decode(await readBody(req, 32 * 1024))) as Record<string, unknown>;
        const peerId = safeId(String(body.peerId ?? ''));
        if (!peerId) { sendText(res, 400, 'Invalid peerId'); return; }
        const peers = collabHub.updatePresence(roomId, {
          peerId,
          userName: String(body.userName ?? 'Engineer').slice(0, 48),
          color: String(body.color ?? '#38bdf8').slice(0, 24),
          workspace: String(body.workspace ?? 'Design').slice(0, 32),
          ...(typeof body.selectedFaceId === 'string' ? { selectedFaceId: body.selectedFaceId } : {}),
        });
        sendJson(res, 200, { peers });
        return;
      }

      const roomOpsMatch = pathname.match(/^\/api\/v1\/collab\/rooms\/([^/]+)\/ops$/);
      if (roomOpsMatch && method === 'POST') {
        const roomId = safeId(decodeURIComponent(roomOpsMatch[1]));
        if (!roomId) { sendText(res, 400, 'Invalid roomId'); return; }
        const body = JSON.parse(new TextDecoder().decode(await readBody(req, 256 * 1024))) as {
          peerId?: string;
          userName?: string;
          hlc?: HlcTimestamp;
          kind?: 'set-parameter' | 'feature-note';
          paramName?: string;
          value?: number;
        };
        const paramName = typeof body.paramName === 'string' ? body.paramName.trim() : '';
        const value = Number(body.value);
        if (!paramName || !Number.isFinite(value)) {
          sendText(res, 400, 'Valid paramName and finite numeric value are required');
          return;
        }
        const hlc: HlcTimestamp = body.hlc && typeof body.hlc.wallMs === 'number'
          ? body.hlc
          : { wallMs: Date.now(), logical: 0, peerId: String(body.peerId ?? 'server') };
        const resOp = collabHub.applyOp(roomId, {
          peerId: String(body.peerId ?? 'anon'),
          userName: String(body.userName ?? 'Engineer').slice(0, 48),
          hlc,
          kind: body.kind ?? 'set-parameter',
          paramName,
          value,
        });
        sendJson(res, 200, resOp);
        return;
      }

      const roomPinsMatch = pathname.match(/^\/api\/v1\/collab\/rooms\/([^/]+)\/pins$/);
      if (roomPinsMatch && method === 'POST') {
        const roomId = safeId(decodeURIComponent(roomPinsMatch[1]));
        if (!roomId) { sendText(res, 400, 'Invalid roomId'); return; }
        const body = JSON.parse(new TextDecoder().decode(await readBody(req, 64 * 1024))) as {
          faceKey?: string;
          positionMM?: readonly [number, number, number];
          author?: string;
          authorColor?: string;
          text?: string;
        };
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) { sendText(res, 400, 'Pin text is required'); return; }
        const pos = Array.isArray(body.positionMM) && body.positionMM.length === 3
          ? ([Number(body.positionMM[0]), Number(body.positionMM[1]), Number(body.positionMM[2])] as const)
          : ([0, 0, 0] as const);
        const created = collabHub.createPin(roomId, {
          faceKey: typeof body.faceKey === 'string' && body.faceKey.trim() ? body.faceKey.trim() : 'n1.top',
          positionMM: pos,
          author: String(body.author ?? 'Engineer').slice(0, 48),
          authorColor: typeof body.authorColor === 'string' ? body.authorColor : '#38bdf8',
          text: text.slice(0, 500),
        });
        sendJson(res, 201, created);
        return;
      }

      const pinResolveMatch = pathname.match(/^\/api\/v1\/collab\/rooms\/([^/]+)\/pins\/([^/]+)\/resolve$/);
      if (pinResolveMatch && method === 'POST') {
        const roomId = safeId(decodeURIComponent(pinResolveMatch[1]));
        const pinId = safeId(decodeURIComponent(pinResolveMatch[2]));
        if (!roomId || !pinId) { sendText(res, 400, 'Invalid roomId or pinId'); return; }
        const raw = await readBody(req, 16 * 1024);
        const body = raw.byteLength ? (JSON.parse(new TextDecoder().decode(raw)) as { resolvedBy?: string }) : {};
        const resolved = collabHub.resolvePin(roomId, pinId, String(body.resolvedBy ?? 'Engineer').slice(0, 48));
        if (!resolved) { sendText(res, 404, 'Review pin not found'); return; }
        sendJson(res, 200, resolved);
        return;
      }

      // 5. Persistent PLM Vault, Revision Lifecycle, ECO Gate & ERP BOM API: /api/v1/plm/...
      if (pathname === '/api/v1/plm/vault' && method === 'GET') {
        sendJson(res, 200, plmStore.getSummary());
        return;
      }

      if (pathname === '/api/v1/plm/revisions' && method === 'POST') {
        const body = JSON.parse(new TextDecoder().decode(await readBody(req, 256 * 1024))) as Partial<PlmCheckInInput>;
        const partId = safeId(String(body.partId ?? ''));
        const revision = safeId(String(body.revision ?? ''));
        if (!partId || !revision || !body.name?.trim()) {
          sendText(res, 400, 'Valid partId, revision, and name are required');
          return;
        }
        try {
          const created = plmStore.checkInRevision({
            partId,
            revision,
            name: body.name.trim(),
            author: body.author?.trim() || 'engineer',
            ...(body.parentRevision ? { parentRevision: body.parentRevision } : {}),
            unitMassG: Number.isFinite(body.unitMassG) ? Number(body.unitMassG) : 10,
            unitCostUsd: Number.isFinite(body.unitCostUsd) ? Number(body.unitCostUsd) : 0,
            processCategory: body.processCategory ?? 'cnc',
            requiredApprovals: body.requiredApprovals ?? 1,
            children: body.children ?? [],
            linkedDrawingIds: body.linkedDrawingIds ?? [],
            linkedMateIds: body.linkedMateIds ?? [],
            linkedSimIds: body.linkedSimIds ?? [],
          });
          sendJson(res, 201, created);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          sendText(res, /Immutable RELEASED/i.test(msg) ? 409 : 400, msg);
        }
        return;
      }

      const plmSubmitMatch = pathname.match(/^\/api\/v1\/plm\/revisions\/([^/]+)\/([^/]+)\/submit$/);
      if (plmSubmitMatch && method === 'POST') {
        const partId = safeId(decodeURIComponent(plmSubmitMatch[1]));
        const revision = safeId(decodeURIComponent(plmSubmitMatch[2]));
        if (!partId || !revision) { sendText(res, 400, 'Invalid partId or revision'); return; }
        try {
          sendJson(res, 200, plmStore.submitForReview(partId, revision));
        } catch (err) {
          sendText(res, 409, err instanceof Error ? err.message : String(err));
        }
        return;
      }

      const plmApproveMatch = pathname.match(/^\/api\/v1\/plm\/revisions\/([^/]+)\/([^/]+)\/approve$/);
      if (plmApproveMatch && method === 'POST') {
        const partId = safeId(decodeURIComponent(plmApproveMatch[1]));
        const revision = safeId(decodeURIComponent(plmApproveMatch[2]));
        if (!partId || !revision) { sendText(res, 400, 'Invalid partId or revision'); return; }
        const raw = await readBody(req, 32 * 1024);
        const body = raw.byteLength
          ? (JSON.parse(new TextDecoder().decode(raw)) as { approver?: string; gateChecks?: Partial<EcoGateChecks> })
          : {};
        try {
          const result = plmStore.approveRevision(
            partId,
            revision,
            body.approver?.trim() || 'lead-eng',
            body.gateChecks,
          );
          if (!result.ok) {
            sendJson(res, 422, { error: 'ECO release gate blocked', blockingReasons: result.blockingReasons });
            return;
          }
          sendJson(res, 200, result.revision);
        } catch (err) {
          sendText(res, 409, err instanceof Error ? err.message : String(err));
        }
        return;
      }

      const plmBomMatch = pathname.match(/^\/api\/v1\/plm\/revisions\/([^/]+)\/([^/]+)\/bom$/);
      if (plmBomMatch && method === 'GET') {
        const partId = safeId(decodeURIComponent(plmBomMatch[1]));
        const revision = safeId(decodeURIComponent(plmBomMatch[2]));
        if (!partId || !revision) { sendText(res, 400, 'Invalid partId or revision'); return; }
        try {
          const bundle = plmStore.getBomBundle(partId, revision);
          const fmt = parsedUrl.searchParams.get('format');
          if (fmt === 'csv') {
            res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' });
            res.end(bundle.csv);
            return;
          }
          if (fmt === 'erp-json') {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(bundle.erpJson);
            return;
          }
          sendJson(res, 200, bundle);
        } catch (err) {
          sendText(res, 404, err instanceof Error ? err.message : String(err));
        }
        return;
      }

      const plmWhereUsedMatch = pathname.match(/^\/api\/v1\/plm\/where-used\/([^/]+)$/);
      if (plmWhereUsedMatch && method === 'GET') {
        const partId = safeId(decodeURIComponent(plmWhereUsedMatch[1]));
        if (!partId) { sendText(res, 400, 'Invalid partId'); return; }
        sendJson(res, 200, plmStore.getWhereUsed(partId));
        return;
      }

      if (pathname === '/api/v1/plm/eco' && method === 'POST') {
        const body = JSON.parse(new TextDecoder().decode(await readBody(req, 64 * 1024))) as {
          ecoId: string;
          targetPartId: string;
          fromRevision: string;
          toRevision: string;
          topAssemblyId: string;
          topAssemblyRevision: string;
          gateChecks: EcoGateChecks;
        };
        try {
          const pkg = plmStore.executeEco(body);
          sendJson(res, 201, pkg);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          sendText(res, /blocked by release gate/i.test(msg) ? 422 : 400, msg);
        }
        return;
      }

      sendText(res, 404, `Route not found: ${method} ${pathname}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendText(res, 500, `Cloud server error: ${msg}`);
    }
  };
}

/**
 * Boots the persistent Cloud ProjectStore & PLM REST server on `host:port` (`port: 0` for ephemeral test ports).
 */
export function startCloudPlmServer(
  options: CloudPlmServerOptions & { readonly host?: string; readonly port?: number },
): Promise<CloudPlmServerHandle> {
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? 52022;
  const handler = createCloudPlmHandler(options);
  const server = createServer((req, res) => {
    void handler(req, res);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, host, () => {
      server.off('error', reject);
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : requestedPort;
      resolve({
        server,
        port,
        host,
        baseUrl: `http://${host}:${port}/api/v1`,
        dataDir: options.dataDir,
        close: () =>
          new Promise<void>((resClose, rejClose) => {
            server.closeAllConnections?.();
            server.close(err => (err ? rejClose(err) : resClose()));
          }),
      });
    });
  });
}

/** Utility helper for tests cleaning up temporary data directories. */
export function removeCloudDataDir(dataDir: string): void {
  rmSync(dataDir, { recursive: true, force: true });
}
