/**
 * Persistent Async Headless Render Job Manager (`barocss/cad#3605`).
 *
 * Manages asynchronous headless PNG rendering jobs (`start`, `status`, `cancel`, `export`) with
 * atomic disk persistence so jobs remain queryable by `jobId` across CLI/MCP sessions, even after
 * process restart. Uses the deterministic CPU headless hidden-line + depth-buffer rasterizer
 * (`@barocss/cad-projection` via `renderViews`), explicitly reporting backend capabilities in
 * GPU-free CI/server environments.
 */
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { renderViews } from '@barocss/cad-model/chat/views';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, type EvalResult } from '@barocss/cad-model/engine/evaluate';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { writeAtomicBytes } from './refusal.ts';

export type RenderJobStatus = 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';

export interface HeadlessRendererCapability {
  readonly backend: 'cpu-headless-svg-raster';
  readonly gpuRequired: false;
  readonly deterministic: true;
  readonly supportsWebGpu: false;
  readonly fallbackActive: true;
  readonly resolutionPx: readonly [number, number];
  readonly layout: string;
  readonly description: string;
}

export const HEADLESS_RENDER_CAPABILITY: HeadlessRendererCapability = Object.freeze({
  backend: 'cpu-headless-svg-raster',
  gpuRequired: false,
  deterministic: true,
  supportsWebGpu: false,
  fallbackActive: true,
  resolutionPx: Object.freeze([1000, 1000] as const),
  layout: '2x2 orthographic + isometric 4-view inspection sheet (front, top, right, isometric)',
  description:
    'Deterministic CPU software hidden-line projection and depth-buffer PNG rasterizer. Runs reliably in GPU-free CI/servers as an explicit headless fallback to browser WebGPU PBR.',
});

export interface RenderJobRecord {
  readonly schema: 'barocss-cad-render-job';
  readonly schemaVersion: 1;
  readonly jobId: string;
  readonly status: RenderJobStatus;
  readonly progress: number;
  readonly backend: HeadlessRendererCapability['backend'];
  readonly fallbackActive: boolean;
  readonly rendererCapability: HeadlessRendererCapability;
  readonly docRevision: string;
  readonly labels: 'none' | 'faces' | 'edges' | 'both';
  readonly highlight: readonly string[];
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly elapsedMs: number | null;
  readonly pngPath: string | null;
  readonly bytes: number | null;
  readonly sha256: string | null;
  readonly views: Readonly<Record<string, unknown>> | null;
  readonly legend: Readonly<Record<string, string>> | null;
  readonly notes: readonly string[];
  readonly error: { readonly code: string; readonly message: string } | null;
}

export interface StartRenderJobOptions {
  /** Directory storing persistent job records & PNGs (defaults to `<os.tmpdir()>/barocss-cad-render-jobs`). */
  readonly jobDir?: string;
  readonly labels?: 'none' | 'faces' | 'edges' | 'both';
  readonly highlight?: readonly string[];
}

export interface RenderJobStoreOptions {
  readonly jobDir?: string;
}

export interface ExportRenderJobOptions extends RenderJobStoreOptions {
  /** Optional scoped destination PNG path. When set, inline base64 is omitted unless `includeInline: true`. */
  readonly out?: string;
  readonly includeInline?: boolean;
}

export interface ExportRenderJobResult {
  readonly ok: true;
  readonly jobId: string;
  readonly status: 'completed';
  readonly backend: HeadlessRendererCapability['backend'];
  readonly fallbackActive: boolean;
  readonly out: string | null;
  readonly bytes: number;
  readonly sha256: string;
  readonly views: Readonly<Record<string, unknown>> | null;
  readonly legend: Readonly<Record<string, string>> | null;
  readonly notes: readonly string[];
  readonly image?: string;
}

/** Maximum number of concurrent in-flight headless render jobs allowed per process. */
export const MAX_CONCURRENT_RENDER_JOBS = 4;

const JOB_ID_RE = /^rj_[a-f0-9]{16}$/;
const activePromises = new Map<string, Promise<RenderJobRecord>>();
const cancelledIds = new Set<string>();

function isInsideDir(rootReal: string, candidateReal: string): boolean {
  const rel = relative(rootReal, candidateReal);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function assertContainedRegularFile(dirReal: string, filePath: string, label: string): string {
  let st;
  try {
    st = lstatSync(filePath);
  } catch {
    throw new RangeError(`JOB_PATH_OUT_OF_BOUNDS: ${label} "${filePath}" does not exist.`);
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new RangeError(`JOB_PATH_OUT_OF_BOUNDS: ${label} "${filePath}" must be a regular non-symlink file.`);
  }
  const fileReal = realpathSync(filePath);
  if (!isInsideDir(dirReal, fileReal)) {
    throw new RangeError(`JOB_PATH_OUT_OF_BOUNDS: ${label} "${filePath}" resolves outside render job directory.`);
  }
  return fileReal;
}

export function defaultRenderJobDir(): string {
  const xdg = process.env.XDG_RUNTIME_DIR?.trim();
  if (xdg) {
    return join(resolve(xdg), 'barocss-cad', 'render-jobs');
  }
  const uidPart =
    typeof process.getuid === 'function'
      ? `uid-${process.getuid()}`
      : `user-${(userInfo().username || 'local').replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  return join(tmpdir(), `barocss-cad-render-jobs-${uidPart}`);
}

function resolveJobDir(jobDir?: string): string {
  const isDefaultDir = jobDir === undefined;
  const dir = resolve(jobDir ?? defaultRenderJobDir());
  try {
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new RangeError(`Render job directory "${dir}" must be a real directory, not a symlink.`);
    }
    if (isDefaultDir) {
      try { chmodSync(dir, 0o700); } catch { /* ignore on platforms without POSIX chmod */ }
    }
  } catch (err) {
    if (err instanceof RangeError) throw err;
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (isDefaultDir) {
      try { chmodSync(dir, 0o700); } catch { /* ignore on platforms without POSIX chmod */ }
    }
  }
  return realpathSync(dir);
}

function assertValidJobId(jobId: string): void {
  if (typeof jobId !== 'string' || !JOB_ID_RE.test(jobId)) {
    throw new RangeError(`Invalid render jobId "${String(jobId)}". Expected format "rj_<16 hex chars>".`);
  }
}

function jobMetaPath(dir: string, jobId: string): string {
  assertValidJobId(jobId);
  return join(dir, `${jobId}.json`);
}

function jobPngPath(dir: string, jobId: string): string {
  assertValidJobId(jobId);
  return join(dir, `${jobId}.png`);
}

function saveJobRecord(dir: string, record: RenderJobRecord): RenderJobRecord {
  writeAtomicBytes(jobMetaPath(dir, record.jobId), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

function loadJobRecord(dir: string, jobId: string): RenderJobRecord | null {
  assertValidJobId(jobId);
  const p = jobMetaPath(dir, jobId);
  try {
    lstatSync(p);
  } catch {
    return null;
  }
  const safePath = assertContainedRegularFile(dir, p, 'Render job metadata');
  return JSON.parse(readFileSync(safePath, 'utf8')) as RenderJobRecord;
}

/**
 * Start a persistent asynchronous headless render job and return its initial `queued` record immediately.
 * Rendering runs asynchronously via the CPU headless rasterizer and persists metadata + PNG to disk.
 */
export function startRenderJob(
  doc: StudioDoc,
  options: StartRenderJobOptions = {},
): RenderJobRecord {
  if (activePromises.size >= MAX_CONCURRENT_RENDER_JOBS) {
    const err = new RangeError(
      `Render job concurrency limit exceeded (${activePromises.size}/${MAX_CONCURRENT_RENDER_JOBS} active). Wait for an active render job to complete or cancel one before starting a new job.`,
    );
    (err as Error & { code?: string }).code = 'RENDER_JOB_LIMIT_EXCEEDED';
    throw err;
  }
  const dir = resolveJobDir(options.jobDir);
  const jobId = `rj_${randomBytes(8).toString('hex')}`;
  const labels = options.labels ?? 'faces';
  const highlight = [...(options.highlight ?? [])];
  const docClone = structuredClone(doc);
  const docRevision = revisionOf(docClone);
  const createdAt = new Date().toISOString();

  const initial: RenderJobRecord = {
    schema: 'barocss-cad-render-job',
    schemaVersion: 1,
    jobId,
    status: 'queued',
    progress: 0,
    backend: HEADLESS_RENDER_CAPABILITY.backend,
    fallbackActive: HEADLESS_RENDER_CAPABILITY.fallbackActive,
    rendererCapability: HEADLESS_RENDER_CAPABILITY,
    docRevision,
    labels,
    highlight,
    createdAt,
    startedAt: null,
    completedAt: null,
    elapsedMs: null,
    pngPath: null,
    bytes: null,
    sha256: null,
    views: null,
    legend: null,
    notes: [],
    error: null,
  };
  saveJobRecord(dir, initial);

  const work = new Promise<RenderJobRecord>(resolveJob => {
    setImmediate(async () => {
      const startMs = performance.now();
      let settled = false;
      const finish = (rec: RenderJobRecord): void => {
        if (settled) return;
        settled = true;
        resolveJob(rec);
      };
      try {
        if (cancelledIds.has(jobId)) {
          const cancelled: RenderJobRecord = {
            ...initial,
            status: 'cancelled',
            completedAt: new Date().toISOString(),
            elapsedMs: Number((performance.now() - startMs).toFixed(3)),
          };
          if (existsSync(dir)) {
            saveJobRecord(dir, cancelled);
          }
          finish(cancelled);
          return;
        }

        const running: RenderJobRecord = {
          ...initial,
          status: 'running',
          progress: 25,
          startedAt: new Date().toISOString(),
        };
        saveJobRecord(dir, running);

        try {
          const ev = evaluateDoc(docClone, 0, 8, false);
          if (!ev.ok) {
            const failed: RenderJobRecord = {
              ...running,
              status: 'failed',
              progress: 100,
              completedAt: new Date().toISOString(),
              elapsedMs: Number((performance.now() - startMs).toFixed(3)),
              error: {
                code: ev.error.code ?? 'EVALUATION_FAILED',
                message: ev.error.detail || ev.error.title || 'Document evaluation failed.',
              },
            };
            saveJobRecord(dir, failed);
            finish(failed);
            return;
          }
          if (ev.bodies.length === 0) {
            const failed: RenderJobRecord = {
              ...running,
              status: 'failed',
              progress: 100,
              completedAt: new Date().toISOString(),
              elapsedMs: Number((performance.now() - startMs).toFixed(3)),
              error: { code: 'NO_BODY', message: 'There is no solid body to render.' },
            };
            saveJobRecord(dir, failed);
            finish(failed);
            return;
          }

          if (cancelledIds.has(jobId)) {
            const cancelled: RenderJobRecord = {
              ...running,
              status: 'cancelled',
              completedAt: new Date().toISOString(),
              elapsedMs: Number((performance.now() - startMs).toFixed(3)),
            };
            if (existsSync(dir)) saveJobRecord(dir, cancelled);
            finish(cancelled);
            return;
          }

          const evalFn = async (d: StudioDoc): Promise<EvalResult | null> => evaluateDoc(d, 0, 8, false);
          const rendered = await renderViews(docClone, ev.bodies, evalFn, {
            labels,
            ...(highlight.length > 0 ? { highlight } : {}),
          });

          if (cancelledIds.has(jobId)) {
            const cancelled: RenderJobRecord = {
              ...running,
              status: 'cancelled',
              completedAt: new Date().toISOString(),
              elapsedMs: Number((performance.now() - startMs).toFixed(3)),
            };
            if (existsSync(dir)) saveJobRecord(dir, cancelled);
            finish(cancelled);
            return;
          }

          if (typeof rendered === 'string') {
            const failed: RenderJobRecord = {
              ...running,
              status: 'failed',
              progress: 100,
              completedAt: new Date().toISOString(),
              elapsedMs: Number((performance.now() - startMs).toFixed(3)),
              error: { code: 'RENDER_FAILED', message: rendered },
            };
            saveJobRecord(dir, failed);
            finish(failed);
            return;
          }

          const pngBytes = Buffer.from(rendered.image, 'base64');
          const sha256 = createHash('sha256').update(pngBytes).digest('hex');
          const writtenPng = writeAtomicBytes(jobPngPath(dir, jobId), pngBytes).path;

          const completed: RenderJobRecord = {
            ...running,
            status: 'completed',
            progress: 100,
            completedAt: new Date().toISOString(),
            elapsedMs: Number((performance.now() - startMs).toFixed(3)),
            pngPath: writtenPng,
            bytes: pngBytes.byteLength,
            sha256,
            views: rendered.views,
            legend: rendered.legend,
            notes: [...rendered.notes],
            error: null,
          };
          saveJobRecord(dir, completed);
          finish(completed);
        } catch (err) {
          const failed: RenderJobRecord = {
            ...running,
            status: 'failed',
            progress: 100,
            completedAt: new Date().toISOString(),
            elapsedMs: Number((performance.now() - startMs).toFixed(3)),
            error: {
              code: 'RENDER_ERROR',
              message: err instanceof Error ? err.message : String(err),
            },
          };
          if (existsSync(dir)) saveJobRecord(dir, failed);
          finish(failed);
        }
      } catch (err) {
        finish({
          ...initial,
          status: 'failed',
          progress: 100,
          completedAt: new Date().toISOString(),
          elapsedMs: Number((performance.now() - startMs).toFixed(3)),
          error: {
            code: 'RENDER_ERROR',
            message: err instanceof Error ? err.message : String(err),
          },
        });
      } finally {
        cancelledIds.delete(jobId);
        activePromises.delete(jobId);
      }
    });
  });

  activePromises.set(jobId, work);
  return initial;
}

/**
 * Query persistent status of a render job by `jobId` (works across sessions after restart).
 * Optionally awaits up to `waitMs` milliseconds for an in-flight job to complete.
 */
export async function getRenderJobStatus(
  jobId: string,
  options: RenderJobStoreOptions & { readonly waitMs?: number } = {},
): Promise<RenderJobRecord | null> {
  const dir = resolveJobDir(options.jobDir);
  const existing = loadJobRecord(dir, jobId);
  if (!existing) return null;

  const waitMs = typeof options.waitMs === 'number' && Number.isFinite(options.waitMs)
    ? Math.max(0, Math.min(30_000, options.waitMs))
    : 0;
  const inflight = activePromises.get(jobId);
  if (waitMs > 0 && inflight) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        inflight,
        new Promise<void>(resolveTimeout => {
          timer = setTimeout(resolveTimeout, waitMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    return loadJobRecord(dir, jobId);
  }
  return existing;
}

/** Cancel a queued or running render job. Terminal jobs (`completed`/`failed`/`cancelled`) remain unchanged. */
export function cancelRenderJob(
  jobId: string,
  options: RenderJobStoreOptions = {},
): RenderJobRecord | null {
  const dir = resolveJobDir(options.jobDir);
  const existing = loadJobRecord(dir, jobId);
  if (!existing) return null;
  if (existing.status === 'completed' || existing.status === 'failed' || existing.status === 'cancelled') {
    return existing;
  }
  if (activePromises.has(jobId)) {
    cancelledIds.add(jobId);
  }
  if (existing.status === 'queued') {
    activePromises.delete(jobId);
  }
  const cancelled: RenderJobRecord = {
    ...existing,
    status: 'cancelled',
    completedAt: new Date().toISOString(),
  };
  return saveJobRecord(dir, cancelled);
}

/**
 * Export PNG bytes of a completed render job. When `out` is provided, writes atomically via `writeAtomicBytes`
 * and omits inline base64 payload unless `includeInline: true`.
 */
export function exportRenderJobPng(
  jobId: string,
  options: ExportRenderJobOptions = {},
): ExportRenderJobResult | { readonly ok: false; readonly code: string; readonly message: string } {
  const dir = resolveJobDir(options.jobDir);
  const record = loadJobRecord(dir, jobId);
  if (!record) {
    return { ok: false, code: 'JOB_NOT_FOUND', message: `Render job "${jobId}" not found.` };
  }
  if (record.status !== 'completed' || !record.pngPath) {
    return {
      ok: false,
      code: 'JOB_NOT_READY',
      message: `Render job "${jobId}" is not completed (current status: ${record.status}).`,
    };
  }
  let safePngPath: string;
  try {
    safePngPath = assertContainedRegularFile(dir, resolve(record.pngPath), 'Render job PNG');
  } catch (err) {
    if (!existsSync(resolve(record.pngPath))) {
      return {
        ok: false,
        code: 'JOB_NOT_READY',
        message: `Render job "${jobId}" is not completed (current status: ${record.status}).`,
      };
    }
    return {
      ok: false,
      code: 'JOB_PATH_OUT_OF_BOUNDS',
      message: err instanceof Error ? err.message : String(err),
    };
  }
  const pngBytes = readFileSync(safePngPath);
  const sha256 = record.sha256 ?? createHash('sha256').update(pngBytes).digest('hex');

  let savedOut: string | null = null;
  if (typeof options.out === 'string' && options.out.trim()) {
    savedOut = writeAtomicBytes(options.out.trim(), pngBytes).path;
  }
  const includeInline = !savedOut || options.includeInline === true;
  return {
    ok: true,
    jobId: record.jobId,
    status: 'completed',
    backend: record.backend,
    fallbackActive: record.fallbackActive,
    out: savedOut,
    bytes: pngBytes.byteLength,
    sha256,
    views: record.views,
    legend: record.legend,
    notes: record.notes,
    ...(includeInline ? { image: pngBytes.toString('base64') } : {}),
  };
}
