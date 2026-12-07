// O17: the chat's turn logic on the AI SDK's useChat — what ChatPanel did around runServerTurn, unchanged: the
// conversation's session, said messages, image traces, row files and blobs; the live previews from each state; and, at
// the turn's end, the A7 merge onto edits made while it ran (O133), the design history, the commit or the selection,
// and the notices (stopped, not merged, failed) — written into the turn's own message as it ends. The messages are
// useChat's; StudioTransport sends each turn as the server has always taken it.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useChat } from '@ai-sdk/react';
import type { ChatTransport } from 'ai';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { receivePersonRowFiles, revokePersonRowFiles, pastedRowFile, type RowFileInput, type PersonRowFiles } from '@barocss/cad-model/engine/rowFiles';
import { diffLine, withHistory } from '@barocss/cad-model/chat/proposals';
import { treeDiff } from '@barocss/cad-model/chat/transactions';
import { latestPump, reshareNodes, type LatestPump } from '@barocss/cad-model/chat/pump';
import { modelHash } from '@barocss/cad-model/chat';
import { nextSerial } from '@barocss/cad-model/engine/ids';
import type { Merged, TurnOp } from '@barocss/cad-model/chat/merge';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { holdSweeps } from '@barocss/cad-model/engine/blobs';
import { newChatBlobs, runServerTurn, type ChatStatus } from './client';
import { useAiRuntime } from './useAiRuntime';
import { imageUrl, type ChatImage } from './images';
import { MAX_CONVERSATION_IMAGE_TRACES } from './imageLimits';
import { viewportSnapshotDataUrl, type ViewportSnapshot } from './viewportSnapshot';
import { StudioTransport, type StudioMessage, type TurnDone, type TurnInputs } from './transport';
import { scriptedChat, scriptedTransport, withTurnEnd } from './scripted';
import { turnMoved, versionsToMerge } from '../app/editInPlace';
import { AUTONOMY_MODES, DEFAULT_AUTONOMY_LEVEL, normalizeAutonomyLevel } from '../app/autonomyModes';
import type { TaskRunFindingSelection } from './taskRunOffer';
import type { ChatPanelProps } from '../ui/ChatPanel';

/** What each autonomy level lets the agent do (D41). */
export const AUTONOMY_TIPS = AUTONOMY_MODES.map(mode => mode.tooltip);
function readAutonomy(): number {
  try { return normalizeAutonomyLevel(localStorage.getItem('studio.autonomy')); } catch { return DEFAULT_AUTONOMY_LEVEL; }
}
/** A notice of its own (an attachment refused before any turn): an assistant message with only that part. */
const noticeMessage = (text: string): StudioMessage => ({ id: `notice-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, role: 'assistant', parts: [{ type: 'data-notice', data: { text } }] });

/** One turn in flight: what its end needs (its base, the previews, the calls that changed the part). */
interface Turn {
  inputs: TurnInputs; message: string; base: StudioDoc; shared: StudioDoc; built: StudioDoc | null; ops: TurnOp[]; previews: LatestPump<StudioDoc>;
  /** The turn's end done here, with the notices a stopped turn's message is given afterwards (a stopped stream is read no further). */
  ended: Promise<string[]>; end(stopped: string[]): void;
  /** The document it ran on (ChatPanelProps.scope). */
  scope: object | null;
  attachmentIsCurrent?: () => boolean;
  taskSourceKey?: string;
  versions?: ReturnType<NonNullable<ChatPanelProps['versions']>['turn']>;
}

export function useStudioChat(props: ChatPanelProps) {
  const latest = useRef(props); latest.current = props;
  const fallbackRuntime = useAiRuntime(!!props.runtime);
  const runtime = props.runtime ?? fallbackRuntime;
  const runtimeRef = useRef(runtime); runtimeRef.current = runtime;
  // Preserve legacy `status` shape (null while initial local probe runs if no browser runtime is ready).
  const status: ChatStatus | null = runtime.resolved.enabled
    ? {
        enabled: true,
        model: runtime.resolved.model,
        via: runtime.resolved.via,
        runtime: runtime.resolved.mode === 'local-mcp' ? runtime.localStatus?.runtime : 'direct',
        provider: runtime.resolved.provider,
      }
    : runtime.localStatus === null && runtime.probingLocal
      ? null
      : {
          enabled: false,
          model: runtime.resolved.model,
          ...(runtime.resolved.reason ? { reason: runtime.resolved.reason } : {}),
        };
  const [autonomy, setAutonomyState] = useState(readAutonomy);
  const [livePreviewBodies, setLivePreviewBodies] = useState<number | null>(null);
  const [lastDirectApply, setLastDirectApply] = useState<{ summary: string; bodies: number | null; undone: boolean } | null>(null);
  const suppliedRows = useRef<RowFileInput[]>([]);
  const rowAuthority = useRef<PersonRowFiles | undefined>(undefined);
  const replaceRowFiles = (next?: PersonRowFiles) => { revokePersonRowFiles(rowAuthority.current); rowAuthority.current = next; latest.current.onRowFiles?.(next); };
  /** The CLI conversation the next turn resumes. */
  const session = useRef<string | undefined>(undefined);
  const attachmentSessionContext = useRef<(() => boolean) | undefined>(undefined);
  // (What the user typed this conversation, as typed: the tools check a quote said to be theirs against it, A6.2.)
  const said = useRef<string[]>([]);
  /** The traces of every image attached in this conversation (image 1 first). */
  const traces = useRef<ChatImage['trace'][]>([]);
  /** The mesh blobs this conversation has sent the server (each once, D45). */
  const chatBlobs = useRef(newChatBlobs());
  const turn = useRef<Turn | null>(null);
  const statusRef = useRef(status); statusRef.current = status;

  /** The turn's end in the studio: today's post-turn code, its notices returned for the turn's message. */
  const after = async (done: TurnDone): Promise<string[]> => {
    const t = turn.current!; turn.current = null;
    t.previews.close();
    const notices: string[] = [], { ops, base } = t;
    if (done.ops) ops.push(...done.ops);
    if (done.session) session.current = done.session;
    // (CG6: the version log the turn moved, folded into the project's.)
    // An aborted turn keeps what it had built when it stopped.
    let doc = done.doc ? reshareNodes(t.shared, done.doc) : done.end === 'aborted' ? t.built : null;
    // (A part edited in place started or ended meanwhile: the turn's document is not the one open now, so none of it is applied.)
    let moved = turnMoved(t.scope, latest.current.scope) || t.attachmentIsCurrent?.() === false;
    const versions = versionsToMerge(moved, done.versions);
    const wanted = versionsToMerge(moved, done.versionsWanted);
    if (versions || wanted?.length) t.versions?.back(versions, wanted ?? []);
    if (moved) { if (doc) notices.push('The part being edited changed while the turn ran, so its changes were not applied.'); doc = null; ops.length = 0; }
    // (Edited during the turn: its calls merged onto the part as it is now, the conflicting ones a proposal, O133. Edited
    // again while merging: merged again, twice at most; then every call waits.)
    let merged: Merged | undefined, from = base;
    const model = statusRef.current?.model;
    if (doc && ops.length && !t.inputs.selectedFaceDiagnosis) {
      const { changedDuring, mergeTurn } = await import('./chatToolsRuntime');
      if (changedDuring(base, latest.current.base())) {
        const patch = { id: `${session.current ?? 'turn'}#${said.current.length}`, by: { agent: 'chat', ...(model ? { model } : {}) }, base: revisionOf(base), nextId: nextSerial(base), ops };
        try {
          for (let tries = 0; ; tries++) {
            const now = latest.current.base();
            merged = await mergeTurn(base, now, patch, latest.current.check, { rowFiles: rowAuthority.current, ...(tries < 3 ? {} : { deferAll: 'you kept editing the part while the turn was merged onto it' }) });
            from = now;
            if (tries === 3 || !changedDuring(now, latest.current.base())) break;
          }
          const repairDeferred = merged.deferred.some(conflict => ops[conflict.op]?.effect.proposals.some(proposal => proposal.follow_up_repair));
          if (repairDeferred) notices.push('The working revision changed. Attach the saved follow-up again to recheck the repair.');
          doc = repairDeferred && !merged.applied.length && !merged.proposal ? null : merged.doc;
        } catch (e) {
          notices.push(`The turn could not be merged with your edits: ${e instanceof Error ? e.message : String(e)}. Nothing of it was applied.`);
          doc = null; merged = undefined;
        }
      }
    }
    if (!moved && t.attachmentIsCurrent?.() === false) {
      moved = true;
      if (doc) notices.push('The document changed while the turn ran, so its changes were not applied.');
      doc = null;
    }
    // (The turn in the design history, saved with the part: the message capped, the model, what it changed.)
    if (doc) {
      const hash = modelHash(doc), line = [diffLine(treeDiff(from, doc)), merged ? `merged over your edits: ${merged.applied.length} of ${ops.length} applied${merged.proposal ? `, the rest ${merged.proposal}` : ''}` : ''].filter(Boolean).join('; ');
      doc = withHistory(doc, { kind: 'prompt', by: { agent: 'chat', ...(model ? { model } : {}) }, prompt: t.message, ...(line ? { summary: line } : {}), ...(hash !== modelHash(from) ? { model_hash: hash } : {}) });
    }
    if (done.end === 'error') notices.push(done.error ?? 'The chat request failed.');
    if (done.end === 'aborted') notices.push(doc ? 'Stopped. The changes made so far are kept (one undo removes them).' : 'Stopped.');
    latest.current.onPreview(null, null);
    setLivePreviewBodies(null);
    if (doc) {
      const openBefore = (base.proposals ?? []).filter(p => p.status === 'open').length;
      const openAfter = (doc.proposals ?? []).filter(p => p.status === 'open').length;
      const changedModel = modelHash(doc) !== modelHash(from);
      if (changedModel && openAfter <= openBefore) {
        const summary = diffLine(treeDiff(from, doc)) || 'Updated 3D model';
        setLastDirectApply({ summary, bodies: null, undone: false });
      }
      latest.current.onCommit(doc, done.selection, merged);
    }
    else if (done.selection && !moved) latest.current.onSelect(done.selection);
    // (Stopped: useChat reads the stream no further, so the notices are added to the turn's message once it has settled.)
    t.end(done.end === 'aborted' ? notices : []);
    return done.end === 'aborted' ? [] : notices;
  };
  const afterRef = useRef(after); afterRef.current = after;
  // (The server's turns, or — in DEV, when the flow has scripted the conversation — createChat's, with the same end, O17.)
  const transport = useMemo((): ChatTransport<StudioMessage> => {
    const server = new StudioTransport({
      inputs: () => turn.current!.inputs,
      taskSourceKey: () => turn.current?.taskSourceKey,
      runTurn: async turnOptions => {
        const active = runtimeRef.current;
        const resolved = active.resolved;
        if (resolved.mode === 'byok') {
          const { runBrowserByokTurn } = await import('./browserAiRunner');
          return runBrowserByokTurn({
            byok: active.settings.byok,
            text: turnOptions.text,
            doc: turnOptions.doc,
            autonomy: turnOptions.autonomy,
            turns: turnOptions.turns,
            images: turnOptions.images,
            studioContext: turnOptions.studioContext,
            viewportSnapshot: turnOptions.viewportSnapshot,
            evaluate: async doc => (await latest.current.check(doc)) ?? { ok: false, error: 'Evaluation unavailable' } as never,
            signal: turnOptions.signal,
            onEvent: turnOptions.onEvent,
          });
        }
        if (resolved.mode === 'trial' && resolved.trialEndpoint) {
          const done = await runServerTurn({ ...turnOptions, base: resolved.trialEndpoint });
          if (done.end === 'done') active.markTrialTurnUsed();
          return done;
        }
        return runServerTurn(turnOptions);
      },
      after: done => afterRef.current(done),
    }) as unknown as ChatTransport<StudioMessage>;
    return {
      sendMessages: async options => {
        const s = scriptedChat(); if (!s) return server.sendMessages(options);
        s.sent.push(turn.current!.inputs);
        return withTurnEnd(await scriptedTransport(s).sendMessages(options), done => afterRef.current(done), options.abortSignal);
      },
      reconnectToStream: async () => null,
    };
  }, []);
  const chat = useChat<StudioMessage>({
    transport,
    // (Each state the turn has built: the previews, one evaluation at a time; its calls that changed the part, O133.)
    onData: part => {
      const t = turn.current; if (!t || part.type !== 'data-state' || t.attachmentIsCurrent?.() === false) return;
      const e = part.data as Extract<StudioMessage['parts'][number], { type: 'data-state' }>['data'];
      if (e.ops) t.ops.push(...e.ops);
      t.built = t.shared = reshareNodes(t.shared, e.doc); t.previews.push(t.built);
    },
  });
  const running = chat.status === 'submitted' || chat.status === 'streaming';
  // A newly mounted panel starts a new conversation and refreshes local MCP status. Closing it keeps pending UI approval usable.
  useEffect(() => {
    latest.current.onRowFiles?.(undefined);
    if (latest.current.runtime) void latest.current.runtime.refreshLocalStatus();
  }, []);
  useEffect(() => () => { void chat.stop(); }, []);

  const notice = (text: string) => chat.setMessages(list => [...list, noticeMessage(text)]);
  const setAutonomy = (n: number) => { setAutonomyState(n); try { localStorage.setItem('studio.autonomy', String(n)); } catch { /* private mode */ } };

  const imageLimitNotice = (count: number) => traces.current.length + count > MAX_CONVERSATION_IMAGE_TRACES
    ? `A conversation can use up to ${MAX_CONVERSATION_IMAGE_TRACES} images. Remove pending images or start a new conversation.`
    : null;

  /** One turn: what was typed (or the studio's message), the attachments and the selection as context. */
  const send = async (said0: string, attached: ChatImage[], rowFiles: readonly { name: string; text: string }[], chips: readonly { kind: 'face' | 'edge' | 'body'; name: string }[],
    { taskFinding, approval, faceDiagnosis, includeViewport, onAdmitted }: {
      taskFinding?: TaskRunFindingSelection; approval?: ChatPanelProps['approvalAttachment']; faceDiagnosis?: ChatPanelProps['faceDiagnosis']; includeViewport?: boolean; onAdmitted?(): void;
    } = {}): Promise<boolean> => {
    if (running || turn.current || !statusRef.current?.enabled || latest.current.blocked) return false;
    if (!said0.trim() && !attached.length && !rowFiles.length && !includeViewport) return false;
    if (approval?.isCurrent() === false || faceDiagnosis?.isCurrent() === false) return false;
    const versions = latest.current.versions?.turn(approval?.versionIds), versionLog = versions?.log;
    if (approval && (!versionLog || approval.snapshots.some(snapshot => !Object.hasOwn(versionLog.snapshots, snapshot)))) {
      notice('The selected approval snapshots do not fit this chat turn.');
      return false;
    }
    let viewportSnapshot: ViewportSnapshot | undefined;
    if (includeViewport) {
      const captured = latest.current.captureViewport
        ? await latest.current.captureViewport()
        : { ok: false as const, reason: 'Live viewport capture is not connected.' };
      if (captured.ok) {
        viewportSnapshot = captured.snapshot;
      } else {
        notice(`Live viewport snapshot unavailable: ${captured.reason}`);
        if (!said0.trim() && !attached.length && !rowFiles.length) return false;
      }
      if (running || turn.current || latest.current.blocked) return false;
    }
    const studioContext = latest.current.studioContext?.();
    const n = said.current.length + 1;
    const incoming = rowFiles.map(file => ({ ...file, turn: n }));
    const pasted = pastedRowFile(said0, n);
    if (pasted) incoming.push(pasted);
    // The complete pasted bytes travel as a file; the existing quote history caps each entry at 20k.
    const recorded = pasted && said0.trim().length > 20000 ? `[Pasted JSON file ${pasted.name}; full content is in the conversation file input]` : said0.trim();
    const allRows = [...suppliedRows.current, ...incoming];
    try { replaceRowFiles(receivePersonRowFiles(chatBlobs.current.session, allRows, n)); }
    catch (e) { notice(e instanceof Error ? e.message : String(e)); return false; }
    const first = traces.current.length + 1;
    const note = attached.length ? `\n\n[Attached: ${attached.map((img, k) => `image ${first + k} (${img.name}, traced into ${img.trace.layers.length} layers: ${img.trace.layers.map(l => l.id).join(', ')})`).join('; ')}]` : '';
    // (The selection as context: names the tools take, A4.3.)
    const sel = chips.length ? `\n\n[Selected in the viewport: ${(['face', 'edge', 'body'] as const).flatMap(k => { const names = chips.filter(c => c.kind === k).map(c => c.name); return names.length ? [`${k}${names.length > 1 ? 's' : ''} ${names.join(', ')}`] : []; }).join('; ')}]` : '';
    const defaultPrompt = attached.length
      ? 'Model what the image shows.'
      : viewportSnapshot
        ? 'Inspect the current viewport.'
        : incoming.length
          ? 'Use the attached row files.'
          : '';
    const message = (said0.trim() || defaultPrompt) + (said0.trim() || attached.length || viewportSnapshot ? sel : '') + note;
    if (!message) return false;
    suppliedRows.current = allRows;
    traces.current = [...traces.current, ...attached.map(i => i.trace)];
    said.current = [...said.current, recorded || defaultPrompt];
    // (No blob sweep while the turn runs: its base, built and shared states and their meshes are held here, O135.)
    const release = holdSweeps(), base = faceDiagnosis?.doc ?? latest.current.base();
    if (attachmentSessionContext.current && !attachmentSessionContext.current()) {
      session.current = undefined;
      attachmentSessionContext.current = undefined;
    }
    const attachmentIsCurrent = approval || faceDiagnosis ? () =>
      approval?.documentIsCurrent() !== false && faceDiagnosis?.isCurrent() !== false : undefined;
    if (attachmentIsCurrent) attachmentSessionContext.current = attachmentIsCurrent;
    const previews = latestPump(
      (d: StudioDoc) => latest.current.evaluate(d).then(bodies => (bodies ? { doc: d, bodies } : null)),
      result => {
        if (turn.current?.previews === previews && result) {
          setLivePreviewBodies(result.bodies.length);
          latest.current.onPreview(result.bodies, result.doc);
        }
      },
    );
    setLivePreviewBodies(null);
    setLastDirectApply(null);
    let end!: (stopped: string[]) => void;
    const ended = new Promise<string[]>(resolve => { end = resolve; });
    turn.current = { message, base, shared: base, built: null, ops: [], previews, ended, end, scope: latest.current.scope ?? null,
      attachmentIsCurrent, taskSourceKey: latest.current.taskRun?.sourceKey(), versions,
      inputs: { text: message, turns: said.current, rowFiles: allRows, rowConversation: chatBlobs.current.session, images: attached, traces: traces.current, ...(studioContext ? { studioContext } : {}), ...(viewportSnapshot ? { viewportSnapshot } : {}), doc: base, autonomy, blobs: chatBlobs.current, session: session.current, ...(versionLog ? { versions: versionLog } : {}), ...(taskFinding ? { taskFinding } : {}), ...(approval ? { selectedApproval: approval.payload } : {}), selectedFaceDiagnosis: faceDiagnosis?.selection } };
    // (The message as shown: what was typed — or the row files' names — its images as file parts, its row files named.)
    const shown = said0.trim() || (incoming.length ? incoming.map(f => f.name).join(', ') : viewportSnapshot && !attached.length ? 'Inspect current viewport' : '');
    try {
      onAdmitted?.();
      await chat.sendMessage({ role: 'user', parts: [
        ...(shown ? [{ type: 'text' as const, text: shown }] : []),
        ...(viewportSnapshot ? [{ type: 'file' as const, mediaType: viewportSnapshot.media_type, filename: 'viewport-snapshot.png', url: viewportSnapshotDataUrl(viewportSnapshot) }] : []),
        ...attached.map(img => ({ type: 'file' as const, mediaType: img.media_type, filename: img.name, url: imageUrl(img) })),
        ...incoming.map(f => ({ type: 'data-rowfile' as const, data: { name: f.name } })),
      ] });
      const stopped = await ended;
      if (stopped.length) chat.setMessages(list => {
        const last = list[list.length - 1], parts = stopped.map(text => ({ type: 'data-notice' as const, data: { text } }));
        return last?.role === 'assistant' ? [...list.slice(0, -1), { ...last, parts: [...last.parts, ...parts] }] : [...list, ...stopped.map(noticeMessage)];
      });
    } finally { release(); if (turn.current?.previews === previews) { turn.current = null; previews.close(); end([]); } }
    return true;
  };

  /** A new conversation: a new CLI session, its quotes, rows, traces and blobs forgotten. */
  const reset = () => { session.current = undefined; attachmentSessionContext.current = undefined; said.current = []; suppliedRows.current = []; replaceRowFiles(); traces.current = []; chatBlobs.current = newChatBlobs(); chat.setMessages([]); };
  const markDirectApplyUndone = () => setLastDirectApply(prev => (prev ? { ...prev, undone: true } : null));
  return { status, runtime, autonomy, setAutonomy, messages: chat.messages, running, livePreviewBodies, lastDirectApply, markDirectApplyUndone, send, stop: () => void chat.stop(), reset, notice, imageLimitNotice };
}
