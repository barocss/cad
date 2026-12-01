import { receivePersonRowFiles, type RowFileInput } from '@barocss/cad-model/engine/rowFiles';
// The chat's local server: delegates each turn to a provider-agnostic AgentTurnRunner — either the
// local `claude` CLI + stdio MCP adapter (`cliRunner.ts`) or the in-process Direct AI SDK adapter
// (`directAiRunner.ts`) — streaming unified server-sent events back to the browser:
//   text {delta} · reasoning {delta} · tool {name, input, summary, isError} · state {doc} · done {doc?, selection?, session, end, error?}
// Start it with `pnpm chat`.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { loadCadLibrary } from '@barocss/cad';
import { checkLibraryForSharing, sharingRefusal } from '@barocss/cad-model/library/sharing';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { isWorkspaceMode, type WorkspaceMode } from '@barocss/cad-model/chat/dynamicToolset';
import type { StateFile } from './cadMcp';
import type { BlobType, WireBlobs } from '@barocss/cad-model/engine/blobs';
import { createHash } from 'node:crypto';
import { MAX_CONVERSATION_IMAGE_TRACES } from '../src/chat/imageLimits';
import { isLocalTaskRunHost, isTaskRunFindingSelection, type TaskRunLaunch } from '../src/chat/taskRunOffer';
import { MAX_TASK_RUN_HANDOFF_BYTES } from '../src/files/taskRunHandoff';
import { createLocalTaskRuns, LocalRunRequestError, readLocalTaskApproval, readLocalTaskBaseline, readLocalTaskReview, readLocalTaskCandidateRender, readLocalTaskCheckpoint, readLocalTaskRunStatus } from './taskRun/localService';
import { readSelectedApprovalForTurn } from './selectedApprovalEvidence';
import { faceDiagnosisMatchesDocument, isFaceDiagnosisSelection } from '../src/chat/faceDiagnosis';
import { turnAutonomy } from './turnAutonomy';
import {
  checkStudioTurnContext,
  formatStudioContextPrompt,
  studioContextRequiresProposalOnly,
  type StudioTurnContext,
} from '../src/chat/studioTurnContext';
import {
  checkViewportSnapshot,
  formatViewportSnapshotNote,
  type ViewportSnapshot,
} from '../src/chat/viewportSnapshot';
import { summarize, type AgentRuntimeMode, type AgentTurnRunner, type ByokProvider, type ByokTurnOverride, type ChatServerEvent, type TurnImage, type TurnUsage } from './agentRunner';
import { claudeArgs, createCliRunner, DEFAULT_MODEL, MAX_TURNS, userMessage, type CliSpawn } from './cliRunner';
import { createDirectAiRunner, type DirectAiRunnerOptions } from './directAiRunner';

export { DEFAULT_MODEL, MAX_TURNS, claudeArgs, userMessage, summarize };
export type { AgentRuntimeMode, AgentTurnRunner, ByokProvider, ByokTurnOverride, ChatServerEvent, TurnImage, TurnUsage };

const MAX_BODY = 32 * 1024 * 1024;
/** Images a turn may carry (base64; the browser scales them down first). */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export const MAX_IMAGES = 4;
const MAX_IMAGE_BASE64 = 6 * 1024 * 1024;

export interface ChatServerOptions {
  /** The `claude` executable (default: `claude` on PATH, or CAD_STUDIO_CLAUDE). */
  claude?: string;
  /** The bundled MCP server script run with Node. */
  mcpScript: string;
  model?: string;
  spawn?: CliSpawn;
  /** Where turns run (sessions resume from the same directory). */
  workDir?: string;
  /** Origins allowed to use the server (default: the studio's dev and preview servers, plus CAD_STUDIO_CHAT_ORIGINS). */
  origins?: string[];
  /** The team's library folder (LIB4, D64; default CAD_STUDIO_TEAM_LIBRARIES; none: no team libraries). */
  teamLibraries?: string;
  /** Private root for local task runs, set by the server operator. */
  taskRunDir?: string;
  /** Explicit runtime selection ('cli' | 'direct'); defaults to CAD_STUDIO_AI_RUNTIME or 'cli'. */
  runtime?: AgentRuntimeMode;
  /** Options forwarded to the Direct AI SDK runner when `runtime === 'direct'`. */
  direct?: DirectAiRunnerOptions;
  /** Optional pre-built provider-agnostic runner instance (overrides `runtime`). */
  runner?: AgentTurnRunner;
  /** Optional default workspace mode for dynamic tool schemas. */
  workspaceMode?: WorkspaceMode;
}

/** The studio's own origins: the Vite dev server (52020) and preview server (4173), on 127.0.0.1 and localhost. */
export const DEFAULT_ORIGINS = ['52020', '4173'].flatMap(port => [`http://127.0.0.1:${port}`, `http://localhost:${port}`]);

/**
 * Whether a request comes from the studio itself. Any web page in the user's browser can reach a
 * localhost server, and a text/plain POST needs no preflight, so a turn (which runs claude on the user's
 * account) is refused unless its Origin is one of the studio's; without an Origin (same-origin GETs
 * through the dev server's proxy) the Host must be the studio's, which also defeats DNS rebinding.
 */
export function fromStudio(req: IncomingMessage, origins: readonly string[]): boolean {
  const origin = req.headers.origin;
  if (origin !== undefined) return origins.includes(origin);
  const host = req.headers.host;
  return !!host && origins.some(o => o.replace(/^https?:\/\//, '') === host);
}

const BYOK_PROVIDERS = new Set<ByokProvider>(['anthropic', 'google', 'openai', 'openai-compatible']);

/** Validates an optional per-turn BYOK override without ever echoing credentials in error messages. */
export function checkByokOverride(raw: unknown): { value?: ByokTurnOverride; error?: string } {
  if (raw === undefined) return {};
  if (typeof raw !== 'object' || !raw || Array.isArray(raw)) {
    return { error: '"byok" must be an object with {provider, model?, apiKey?, baseUrl?}.' };
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.provider !== 'string' || !BYOK_PROVIDERS.has(obj.provider as ByokProvider)) {
    return { error: '"byok.provider" must be one of anthropic, google, openai, openai-compatible.' };
  }
  const provider = obj.provider as ByokProvider;
  let model: string | undefined;
  if (obj.model !== undefined) {
    if (typeof obj.model !== 'string' || !obj.model.trim() || obj.model.trim().length > 128) {
      return { error: '"byok.model" must be a non-empty string (at most 128 characters).' };
    }
    model = obj.model.trim();
  }
  let apiKey: string | undefined;
  if (obj.apiKey !== undefined && obj.apiKey !== '') {
    if (typeof obj.apiKey !== 'string' || !obj.apiKey.trim() || obj.apiKey.length > 512) {
      return { error: '"byok.apiKey" must be a non-empty string.' };
    }
    apiKey = obj.apiKey.trim();
  }
  if (provider !== 'openai-compatible' && !apiKey) {
    return { error: `An API key is required for BYOK provider "${provider}".` };
  }
  let baseUrl: string | undefined;
  if (obj.baseUrl !== undefined && obj.baseUrl !== '') {
    if (typeof obj.baseUrl !== 'string' || obj.baseUrl.trim().length > 256) {
      return { error: '"byok.baseUrl" must be a valid HTTP(S) URL.' };
    }
    const trimmed = obj.baseUrl.trim();
    const parsed = URL.parse(trimmed);
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      return { error: '"byok.baseUrl" must use http:// or https://.' };
    }
    baseUrl = trimmed.replace(/\/+$/, '');
  }
  return {
    value: {
      provider,
      ...(model ? { model } : {}),
      ...(apiKey ? { apiKey } : {}),
      ...(baseUrl ? { baseUrl } : {}),
    },
  };
}

/** Why the images cannot be sent, or null. */
export function checkImages(images: unknown): string | null {
  if (images === undefined) return null;
  if (!Array.isArray(images)) return '"images" is a list of {media_type, data}.';
  if (images.length > MAX_IMAGES) return `At most ${MAX_IMAGES} images per message.`;
  for (const i of images) {
    if (typeof i !== 'object' || !i || !IMAGE_TYPES.includes((i as TurnImage).media_type)) return `Images are ${IMAGE_TYPES.map(t => t.slice(6).toUpperCase()).join(', ')}.`;
    const d = (i as TurnImage).data;
    if (typeof d !== 'string' || !d || !/^[A-Za-z0-9+/]+=*$/.test(d)) return 'Image data is base64 (no data: prefix).';
    if (d.length > MAX_IMAGE_BASE64) return 'An image is too large; send it scaled down.';
  }
  return null;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { size += c.length; if (size > MAX_BODY) { reject(new Error('Request too large.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function readTaskRunBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = Number(req.headers['content-length'] ?? 0) > limit ? limit + 1 : 0;
    const oversized = () => reject(new LocalRunRequestError(413, 'The task run request is too large.'));
    if (size > limit) oversized();
    req.on('data', (chunk: Buffer) => {
      if (size > limit) return;
      size += chunk.length;
      if (size > limit) { chunks.length = 0; oversized(); }
      else chunks.push(chunk);
    });
    req.on('end', () => { if (size <= limit) resolve(Buffer.concat(chunks, size)); });
    req.on('error', reject);
  });
}

const sendJson = (res: ServerResponse, status: number, body: unknown) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); };

export function createChatServer(options: ChatServerOptions) {
  const workDir = options.workDir ?? join(tmpdir(), 'cad-studio-chat');
  mkdirSync(workDir, { recursive: true });
  const runtime: AgentRuntimeMode = options.runtime
    ?? (process.env.CAD_STUDIO_AI_RUNTIME?.trim().toLowerCase() === 'direct' ? 'direct' : 'cli');
  const runner: AgentTurnRunner = options.runner ?? (runtime === 'direct'
    ? createDirectAiRunner({
        ...(options.model ? { model: options.model } : {}),
        ...(options.workspaceMode ? { workspaceMode: options.workspaceMode } : {}),
        ...options.direct,
      })
    : createCliRunner({
        claude: options.claude,
        mcpScript: options.mcpScript,
        model: options.model,
        spawn: options.spawn,
        workDir,
      }));
  let byokRunner: AgentTurnRunner | null = runner.runtime === 'direct' ? runner : null;
  const getByokRunner = (): AgentTurnRunner => (byokRunner ??= createDirectAiRunner({
    ...(options.workspaceMode ? { workspaceMode: options.workspaceMode } : {}),
    ...options.direct,
  }));

  // Conversations' mesh blobs on disk (D45): the last four conversations, an hour unused at most.
  const blobSessions = new Map<string, { dir: string; at: number; have: Map<string, { dtype: BlobType; path: string }> }>();
  const blobSessionOf = (id: string) => {
    const now = Date.now();
    for (const [k, s] of blobSessions) if (now - s.at > 3600_000) { rmSync(s.dir, { recursive: true, force: true }); blobSessions.delete(k); }
    let s = blobSessions.get(id);
    if (!s) {
      while (blobSessions.size >= 4) { const [k, old] = [...blobSessions].sort((a, b) => a[1].at - b[1].at)[0]; rmSync(old.dir, { recursive: true, force: true }); blobSessions.delete(k); }
      const dir = join(workDir, `blobs-${id}`); mkdirSync(dir, { recursive: true });
      s = { dir, at: now, have: new Map() }; blobSessions.set(id, s);
    }
    s.at = now; return s;
  };
  const teamDir = options.teamLibraries ?? process.env.CAD_STUDIO_TEAM_LIBRARIES ?? null;
  const taskRunDir = options.taskRunDir ?? process.env.CAD_STUDIO_TASK_RUN_DIR ?? join(homedir(), '.barocss', 'cad-task-runs');
  const localRuns = createLocalTaskRuns(taskRunDir);
  const origins = options.origins ?? [...DEFAULT_ORIGINS, ...(process.env.CAD_STUDIO_CHAT_ORIGINS ?? '').split(',').map(o => o.trim()).filter(Boolean)];
  return async (req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? '').split('?')[0].replace(/^\/api\/chat/, '') || '/';
    if (!fromStudio(req, origins)) return sendJson(res, 403, { error: 'Only the studio may use the chat server (set CAD_STUDIO_CHAT_ORIGINS to allow another origin).' });
    if (req.method === 'POST' && (path === '/task-runs/start' || path === '/task-runs/stop' || path === '/task-runs/reopen' || path === '/task-runs/rebuild' || path === '/task-runs/review' || path === '/task-runs/render-candidate' || path === '/task-runs/approve' || path === '/task-runs/reject' || path === '/task-runs/status' || path === '/task-runs/checkpoint' || path === '/task-runs/baseline' || path === '/task-runs/history')) {
      const action = path.slice('/task-runs/'.length), handoff = action === 'start' || action === 'reopen';
      const origin = req.headers.origin && URL.parse(req.headers.origin);
      if (!origin || !isLocalTaskRunHost(origin.hostname) || origin.host !== req.headers.host
        || req.headers['x-barocss-task-run'] !== action)
        return sendJson(res, 403, { error: 'Use the local task run from Studio.' });
      const contentType = handoff ? 'application/octet-stream' : 'application/json';
      if (req.headers['content-type'] !== contentType)
        return sendJson(res, 415, { error: handoff ? 'Expected a binary task run handoff.' : 'Expected a JSON task run request.' });
      res.setHeader('cache-control', 'no-store');
      try {
        const bytes = await readTaskRunBody(req, handoff ? MAX_TASK_RUN_HANDOFF_BYTES : action === 'review' ? 4096 : 1024);
        if (handoff || action === 'rebuild') {
          const showProgress = action === 'start' && req.headers['x-barocss-task-run-progress'] === '1';
          const onAdmitted = showProgress ? (run: TaskRunLaunch) => {
            if (res.destroyed || res.writableEnded) return;
            res.statusCode = 200;
            res.setHeader('content-type', 'application/json');
            res.setHeader('x-barocss-task-run-admitted', encodeURIComponent(JSON.stringify(run)));
            // The proxy forwards the headers with the first body chunk. JSON permits leading whitespace.
            res.write('\n');
          } : undefined;
          const run = await localRuns.run(bytes, action, onAdmitted);
          if (res.destroyed || res.writableEnded) return;
          return res.headersSent ? res.end(JSON.stringify(run)) : sendJson(res, 200, run);
        }
        let request: unknown;
        try { request = JSON.parse(bytes.toString('utf8')); }
        catch { throw new LocalRunRequestError(400, 'The task run request is invalid JSON.'); }
        if (action === 'approve' || action === 'reject') return sendJson(res, 200, await localRuns.decide(request, action));
        if (action === 'stop') return sendJson(res, 200, await localRuns.stop(request));
        if (action === 'baseline' || action === 'checkpoint' || action === 'history') {
          let model: Uint8Array;
          if (action === 'baseline') {
            const baseline = readLocalTaskBaseline(taskRunDir, request);
            model = baseline.bytes;
            res.setHeader('x-barocss-native-sha256', baseline.sha256);
          } else {
            model = (action === 'history' ? readLocalTaskApproval : readLocalTaskCheckpoint)(taskRunDir, request);
          }
          res.statusCode = 200;
          res.setHeader('content-type', 'application/octet-stream');
          res.setHeader('content-length', model.byteLength);
          return res.end(model);
        }
        if (action === 'render-candidate') return sendJson(res, 200, await readLocalTaskCandidateRender(taskRunDir, request));
        if (action === 'status') return sendJson(res, 200, readLocalTaskRunStatus(taskRunDir, request));
        return sendJson(res, 200, readLocalTaskReview(taskRunDir, request));
      } catch (error) {
        if (res.destroyed || res.writableEnded) return;
        const problem = error instanceof LocalRunRequestError ? error
          : new LocalRunRequestError(500, 'Could not read the request or access the local task run directory.');
        if (res.headersSent) return res.end(JSON.stringify({ error: problem.message }));
        if (problem.status === 413) res.setHeader('connection', 'close');
        return sendJson(res, problem.status, { error: problem.message, ...(problem.reviewRequired && { reviewRequired: true }) });
      }
    }
    if (req.method === 'GET' && path === '/status') {
      return sendJson(res, 200, await runner.status());
    }
    // The team's libraries (LIB4, D64): each `<id>.json` with its sharing check `<id>.check.json` beside it. Shared only
    // when this server's own run of the check passes, the library is licensed, and an agent's has been confirmed.
    if (path === '/libraries') {
      if (!teamDir) return sendJson(res, req.method === 'GET' ? 200 : 404, req.method === 'GET' ? { libraries: [], note: 'No team library folder (set CAD_STUDIO_TEAM_LIBRARIES).' } : { error: 'No team library folder (set CAD_STUDIO_TEAM_LIBRARIES).' });
      if (req.method === 'GET') {
        const out: unknown[] = [];
        for (const name of readdirSync(teamDir).filter(n => n.endsWith('.json') && !n.endsWith('.check.json')).sort()) {
          try { const library = JSON.parse(readFileSync(join(teamDir, name), 'utf8')), checkPath = join(teamDir, name.replace(/\.json$/, '.check.json')); out.push({ library, ...(existsSync(checkPath) ? { check: JSON.parse(readFileSync(checkPath, 'utf8')) } : {}) }); }
          catch { out.push({ file: name, error: 'not readable JSON' }); }
        }
        return sendJson(res, 200, { libraries: out });
      }
      if (req.method !== 'POST') return sendJson(res, 404, { error: 'Not found.' });
      if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) return sendJson(res, 415, { error: 'Send the library as application/json.' });
      let body: { library?: unknown; authoredBy?: unknown; confirmed?: unknown };
      try { body = JSON.parse(await readBody(req)); } catch (e) { return sendJson(res, 400, { error: e instanceof Error ? e.message : 'Invalid JSON.' }); }
      const check = checkLibraryForSharing(body.library);
      if (check.library === '?') return sendJson(res, 400, { error: check.problems[0], check });
      const why = sharingRefusal(loadCadLibrary(body.library), { authoredBy: body.authoredBy === 'agent' ? 'agent' : 'person', confirmed: body.confirmed === true }, check);
      if (why) return sendJson(res, 422, { error: why, check });
      writeFileSync(join(teamDir, `${check.library}.json`), JSON.stringify(body.library, null, 1));
      writeFileSync(join(teamDir, `${check.library}.check.json`), JSON.stringify(check, null, 1));
      return sendJson(res, 200, { shared: check.library, check });
    }
    if (req.method !== 'POST' || path !== '/turn') return sendJson(res, 404, { error: 'Not found.' });
    // JSON only: a cross-site page cannot send it without a CORS preflight, which this server never answers.
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) return sendJson(res, 415, { error: 'Send the turn as application/json.' });
    let body: { rowFiles?: unknown; rowConversation?: unknown; text?: unknown; doc?: unknown; turns?: unknown; session?: unknown; images?: unknown; traces?: unknown; studioContext?: unknown; viewportSnapshot?: unknown; autonomy?: unknown; mode?: unknown; byok?: unknown; blobs?: unknown; blobSession?: unknown; blobRefs?: unknown; versions?: unknown; taskFinding?: unknown; selectedApproval?: unknown; selectedFaceDiagnosis?: unknown };
    try { body = JSON.parse(await readBody(req)); } catch (e) { return sendJson(res, 400, { error: e instanceof Error ? e.message : 'Invalid JSON.' }); }
    if (typeof body.text !== 'string' || !body.text.trim() || typeof body.doc !== 'object' || !body.doc) return sendJson(res, 400, { error: 'Expected {text, doc, session?, images?}.' });
    const byokChecked = checkByokOverride(body.byok);
    if (byokChecked.error) return sendJson(res, 400, { error: byokChecked.error });
    const byok = byokChecked.value;
    const { taskFinding, selectedFaceDiagnosis } = body;
    if (taskFinding !== undefined || body.selectedApproval !== undefined || selectedFaceDiagnosis !== undefined) {
      const origin = req.headers.origin && URL.parse(req.headers.origin);
      if (!origin || !isLocalTaskRunHost(origin.hostname) || origin.host !== req.headers.host)
        return sendJson(res, 403, { error: selectedFaceDiagnosis !== undefined ? 'Select the face diagnosis from local Studio.'
          : body.selectedApproval === undefined ? 'Select the failed check from local Studio.' : 'Select approval evidence from local Studio.' });
    }
    if (taskFinding !== undefined && !isTaskRunFindingSelection(taskFinding)) return sendJson(res, 400, { error: 'Invalid selected native check.' });
    if (selectedFaceDiagnosis !== undefined) {
      if (!isFaceDiagnosisSelection(selectedFaceDiagnosis)) return sendJson(res, 400, { error: 'Invalid selected face diagnosis.' });
      if (!faceDiagnosisMatchesDocument(body.doc as StudioDoc, selectedFaceDiagnosis))
        return sendJson(res, 422, { error: 'The selected face diagnosis does not match the current occurrence and revision.' });
    }
    const imageError = checkImages(body.images);
    if (imageError) return sendJson(res, 400, { error: imageError });
    const contextError = checkStudioTurnContext(body.studioContext);
    if (contextError) return sendJson(res, 400, { error: contextError });
    const snapshotError = checkViewportSnapshot(body.viewportSnapshot);
    if (snapshotError) return sendJson(res, 400, { error: snapshotError });
    const images = (body.images ?? []) as TurnImage[];
    const studioContext = body.studioContext as StudioTurnContext | undefined;
    const viewportSnapshot = body.viewportSnapshot as ViewportSnapshot | undefined;
    // (What the user typed this conversation, A6.2: the tools check a quote said to be theirs against it.)
    if (body.turns !== undefined && (!Array.isArray(body.turns) || body.turns.length > 500 || body.turns.some(t => typeof t !== 'string' || t.length > 20000))) return sendJson(res, 400, { error: '"turns" is a list of the user\'s messages (at most 500, each at most 20 000 characters).' });
    if (body.traces !== undefined && (!Array.isArray(body.traces) || body.traces.length > MAX_CONVERSATION_IMAGE_TRACES || body.traces.some(t => typeof t !== 'object' || !t || !Array.isArray((t as { layers?: unknown }).layers)))) return sendJson(res, 400, { error: '"traces" is a list of image traces.' });

    // The document's mesh blobs (D45): kept per conversation on disk, each received once; a turn names them, and
    // one naming blobs this server does not have is answered 409 with their hashes (the studio sends them then).
    let blobFiles: StateFile['blobFiles'];
    if (body.blobRefs !== undefined) {
      const refs = body.blobRefs, session = body.blobSession;
      if (!Array.isArray(refs) || !refs.every(h => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h)) || typeof session !== 'string' || !/^[0-9a-f]{8,64}$/.test(session)) return sendJson(res, 400, { error: '"blobRefs" are SHA-256 hashes with a "blobSession".' });
      if (body.blobs !== undefined && !isBlobs(body.blobs)) return sendJson(res, 400, { error: '"blobs" are hash → {dtype, base64}.' });
      const kept = blobSessionOf(session);
      for (const [h, b] of Object.entries((body.blobs ?? {}) as WireBlobs)) {
        const bytes = Buffer.from(b.base64, 'base64');
        if (createHash('sha256').update(bytes).digest('hex') !== h) return sendJson(res, 400, { error: `A mesh blob does not match its hash (${h.slice(0, 12)}…).` });
        const path = join(kept.dir, `${h}.${b.dtype}`); writeFileSync(path, bytes); kept.have.set(h, { dtype: b.dtype, path });
      }
      const missing = (refs as string[]).filter(h => !kept.have.has(h));
      if (missing.length) return sendJson(res, 409, { error: 'The chat server does not have this mesh data yet.', missing });
      blobFiles = (refs as string[]).map(h => ({ hash: h, ...kept.have.get(h)! }));
    }
    let rowInputs: RowFileInput[] | undefined, rowConversation: string | undefined, rowNote = '';
    if (body.rowFiles !== undefined) {
      try {
        rowConversation = typeof body.rowConversation === 'string' ? body.rowConversation : '';
        const files = receivePersonRowFiles(rowConversation, body.rowFiles as RowFileInput[], Array.isArray(body.turns) ? body.turns.length : 0);
        rowInputs = body.rowFiles as RowFileInput[];
        rowNote = '\n\n[Files supplied by the person in this conversation; features.load_rows takes file by id:\n' + files.files.map(f => `${f.id}: ${JSON.stringify(f.source.filename)} (user turn ${f.source.turn}, SHA256 ${f.source.sha256})`).join('\n') + ']';
      } catch (e) { return sendJson(res, 400, { error: e instanceof Error ? e.message : 'Invalid conversation row files.' }); }
    }
    // (CG6: a version log as a turn carries it — the index, some documents; the tools check what they read.)
    const v = body.versions as { format?: unknown; versions?: unknown; branches?: unknown; snapshots?: unknown } | undefined;
    if (v !== undefined && (!v || v.format !== 'barocss-versions' || !Array.isArray(v.versions) || !Array.isArray(v.branches) || !v.snapshots || typeof v.snapshots !== 'object')) return sendJson(res, 400, { error: 'versions: not a version log.' });
    const selected = await readSelectedApprovalForTurn(body.selectedApproval, v as StateFile['versions']);
    if (body.selectedApproval !== undefined && !selected) return sendJson(res, 400, { error: 'Selected approval evidence does not match the saved versions.' });
    const selectedApproval = selected?.payload;
    const dir = mkdtempSync(join(workDir, 'turn-'));
    const statePath = join(dir, 'state.json');
    writeFileSync(statePath, JSON.stringify({ doc: body.doc as StudioDoc, changed: false, ...(taskFinding ? { taskFinding } : {}), ...(selectedApproval ? { selectedApproval } : {}), selectedFaceDiagnosis, ...(studioContext ? { studioContext } : {}), ...(rowInputs ? { rowFiles: rowInputs, rowConversation } : {}), ...(body.traces ? { images: body.traces as StateFile['images'] } : {}), ...(blobFiles ? { blobFiles } : {}), ...(body.turns ? { turns: body.turns as string[] } : {}), ...(body.versions ? { versions: body.versions as StateFile['versions'] } : {}) } satisfies StateFile));
    // The current user's instruction can tighten this turn's authority. Use the authored text before the
    // browser appended selection and attachment context. The MCP process enforces the same level as the prompt.
    const authoredText = (body.turns as string[] | undefined)?.at(-1) ?? body.text;
    const { level: requestedLevel, approvalRequested } = turnAutonomy(body.autonomy, authoredText);
    const modeProposalOnly = studioContextRequiresProposalOnly(studioContext);
    const level = modeProposalOnly ? 1 : requestedLevel;
    const findingNote = taskFinding ? '\n\n[The person selected one local native check. Use read_selected_native_check to read it for this turn.]' : '';
    const approvalNote = !selectedApproval ? '' : 'kind' in selectedApproval
      ? '\n\n[The person attached a saved face repair review. Use read_selected_approval_evidence. The unresolved face and the approved replacement describe the pinned saved versions.]'
      : '\n\n[The person attached one saved approval review. Use read_selected_approval_evidence to read it for this turn.]';
    const repairNote = selected?.repair ? '\n\n[For a requested repair, read requirements.evidence for the selected occurrence. Pass its current revision as working_revision to propose_selected_follow_up_repair. A saved failure alone is not a current result.]' : '';
    const faceNote = selectedFaceDiagnosis ? '\n\n[The person attached a current face diagnosis. Use read_selected_face_diagnosis. Report an unresolved reference or unsupported repair as such.]' : '';
    const approvalPolicyNote = approvalRequested ? '\n[The person requires approval before applying model changes in this turn.]' : '';
    const contextBlock = studioContext ? `\n\n${formatStudioContextPrompt(studioContext)}` : '';
    const snapshotNote = viewportSnapshot ? formatViewportSnapshotNote(viewportSnapshot) : '';
    const turnImages: TurnImage[] = viewportSnapshot
      ? [{ media_type: viewportSnapshot.media_type, data: viewportSnapshot.data }, ...images]
      : images;
    const prompt = `${stateNote(body.doc as StudioDoc, level)}${approvalPolicyNote}${contextBlock}\n\n${body.text}${rowNote}${findingNote}${approvalNote}${repairNote}${faceNote}${snapshotNote}`;
    const workspaceMode = isWorkspaceMode(body.mode)
      ? body.mode
      : isWorkspaceMode(studioContext?.mode)
        ? studioContext.mode
        : options.workspaceMode;

    res.statusCode = 200; res.setHeader('content-type', 'text/event-stream'); res.setHeader('cache-control', 'no-cache');
    const emit = (e: ChatServerEvent) => { if (!res.writableEnded) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`); };
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableFinished) controller.abort(); });
    if ((res.destroyed || res.socket?.destroyed) && !res.writableFinished) controller.abort();

    const activeRunner = byok ? getByokRunner() : runner;
    try {
      await activeRunner.runTurn({
        statePath,
        workDir,
        prompt,
        rawText: body.text,
        authoredText,
        doc: body.doc as StudioDoc,
        images: turnImages,
        ...(typeof body.session === 'string' ? { session: body.session } : {}),
        autonomyLevel: level,
        approvalRequested: approvalRequested || modeProposalOnly,
        ...(workspaceMode ? { workspaceMode } : {}),
        selectedTools: {
          nativeCheck: !!taskFinding,
          approval: !!selectedApproval,
          followUpRepair: !!selected?.repair,
          faceDiagnosis: !!selectedFaceDiagnosis,
        },
        taskRunDir,
        teamDir,
        ...(byok ? { byok } : options.model ? { model: options.model } : {}),
        maxTurns: MAX_TURNS,
      }, { emit, signal: controller.signal });
    } finally {
      res.end();
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** A short line of the part's state for the model, sent with each user message. */
/** A turn's mesh blobs (M1): hash → {dtype, base64}. */
const isBlobs = (v: unknown): v is WireBlobs => !!v && typeof v === 'object' && Object.values(v).every(b => !!b && typeof b === 'object' && (b.dtype === 'f64' || b.dtype === 'f32' || b.dtype === 'u32') && typeof b.base64 === 'string');
export function stateNote(doc: StudioDoc, level = 2): string {
  const open = (doc.proposals ?? []).filter(p => p.status === 'open').length;
  return `[Current part: ${doc.nodes.length} feature${doc.nodes.length === 1 ? '' : 's'}. The user may have edited it since your last turn; call get_part_summary when you need its faces and edges. Autonomy L${level}: ${AUTONOMY[level]}${open ? ` ${open} open proposal${open > 1 ? 's' : ''}: list_proposals.` : ''}]`;
}
/** What each autonomy level lets the agent do (D41), as told to it each turn. */
const AUTONOMY: Record<number, string> = {
  1: 'propose every change (propose); the user accepts it.',
  2: 'change values of one feature or of parameters directly (every hard requirement still passing); propose anything more in this turn (several features, adding, deleting or moving features, what a feature is built on); the user accepts proposals. On an empty part, build it directly (the first build).',
  3: 'change the part, and accept your own proposals of low or medium risk that change no hard requirement.',
  4: 'change the part, and accept proposals that break no hard requirement.',
};
