// OPFS Crash-Safe Command Log WAL (barocss/cad#938, related to #914 & #794):
// Persists immutable `#914` CommandStack snapshots & incremental command frames into an
// OPFS-compatible Write-Ahead Log with per-frame SHA-256 integrity checks, atomic checkpoint
// compaction, and torn-write recovery for zero-loss crash resilience.
import {
  COMMAND_STACK_FORMAT_VERSION,
  CommandStack,
  canonical,
  createCommandStack,
  deserializeCommandStack,
  pushSnapshot,
  redo,
  serializeCommandStack,
  sha256Text,
  undo,
  clearHistory,
  type CommandStackOptions,
  type CommandStackState,
  type HistoryMeta,
  type SerializedCommandStack,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import { handleStore, type DirHandle, type FileHandle } from './handleStore';
import { META } from './project';
import type { ProjectStore } from './store';

export const COMMAND_WAL_FORMAT = 'barocss-command-wal' as const;
export const COMMAND_WAL_VERSION = 1 as const;
export const DEFAULT_WAL_COMPACT_EVERY = 20;

export type CommandWalOp = 'init' | 'push' | 'undo' | 'redo' | 'clear';

/** One append-only WAL record persisted as a single NDJSON line. */
export interface CommandWalFrame<T = StudioDoc> {
  readonly format: typeof COMMAND_WAL_FORMAT;
  readonly version: typeof COMMAND_WAL_VERSION;
  readonly seq: number;
  readonly ts: number;
  readonly op: CommandWalOp;
  readonly revision: number;
  readonly nextEntryId: number;
  readonly label?: string;
  readonly meta?: HistoryMeta;
  /** Document snapshot for `init` / `push` frames. */
  readonly doc?: T;
  readonly sha256: string;
}

/** Atomic full-stack checkpoint envelope written on compaction or explicit checkpoint(). */
export interface CommandWalCheckpoint<T = StudioDoc> {
  readonly format: 'barocss-command-wal-checkpoint';
  readonly version: typeof COMMAND_WAL_VERSION;
  readonly seq: number;
  readonly ts: number;
  readonly payload: SerializedCommandStack<T>;
  readonly sha256: string;
}

export interface CommandWalRecovery<T = StudioDoc> {
  readonly state: CommandStackState<T>;
  readonly stack: CommandStack<T>;
  readonly seq: number;
  readonly fromCheckpoint: boolean;
  readonly recoveredFrames: number;
  readonly discardedFrames: number;
  readonly warnings: readonly string[];
}

export interface CommandWalOptions {
  /** Compact journal into a fresh checkpoint after this many appended frames (default: 20). */
  readonly compactEvery?: number;
  /** Optional clock provider for deterministic tests (default: Date.now). */
  readonly now?: () => number;
}

export interface CommandWal<T = StudioDoc> {
  readonly docKey: string;
  readonly checkpointPath: string;
  readonly journalPath: string;
  /** Write a full verified checkpoint and reset the journal past its sequence number. */
  checkpoint(state: CommandStackState<T>): Promise<{ seq: number; sha256: string }>;
  /** Append a single checksummed WAL frame for a committed stack transition; auto-compacts when due. */
  append(
    state: CommandStackState<T>,
    event: { op: CommandWalOp; label?: string; meta?: HistoryMeta },
  ): Promise<{ seq: number; compacted: boolean }>;
  /** Recover the latest intact CommandStackState from checkpoint + valid WAL frames. */
  recover(options?: CommandStackOptions<T>): Promise<CommandWalRecovery<T> | null>;
  /** Remove checkpoint and journal after an explicit clean save or discard. */
  clear(): Promise<void>;
}

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: false });

function sanitizeDocKey(key: string): string {
  const cleaned = key.trim().replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+|\.+$/g, '');
  return cleaned || 'default';
}

function frameDigest<T>(frame: Omit<CommandWalFrame<T>, 'sha256'>): string {
  return sha256Text(canonical(frame));
}

function checkpointDigest<T>(cp: Omit<CommandWalCheckpoint<T>, 'sha256'>): string {
  return sha256Text(canonical(cp));
}

function isValidCheckpoint<T>(raw: unknown): raw is CommandWalCheckpoint<T> {
  if (!raw || typeof raw !== 'object') return false;
  const cp = raw as Record<string, unknown>;
  if (cp.format !== 'barocss-command-wal-checkpoint' || cp.version !== COMMAND_WAL_VERSION) return false;
  if (typeof cp.seq !== 'number' || !Number.isInteger(cp.seq) || cp.seq < 0) return false;
  if (typeof cp.ts !== 'number' || typeof cp.sha256 !== 'string') return false;
  if (!cp.payload || typeof cp.payload !== 'object') return false;
  const { sha256, ...unsigned } = cp;
  return checkpointDigest(unsigned as Omit<CommandWalCheckpoint<T>, 'sha256'>) === sha256;
}

function isValidFrame<T>(raw: unknown): raw is CommandWalFrame<T> {
  if (!raw || typeof raw !== 'object') return false;
  const f = raw as Record<string, unknown>;
  if (f.format !== COMMAND_WAL_FORMAT || f.version !== COMMAND_WAL_VERSION) return false;
  if (typeof f.seq !== 'number' || !Number.isInteger(f.seq) || f.seq < 1) return false;
  if (typeof f.ts !== 'number' || typeof f.sha256 !== 'string') return false;
  if (f.op !== 'init' && f.op !== 'push' && f.op !== 'undo' && f.op !== 'redo' && f.op !== 'clear') return false;
  const { sha256, ...unsigned } = f;
  return frameDigest(unsigned as Omit<CommandWalFrame<T>, 'sha256'>) === sha256;
}

/**
 * Create a crash-safe Command Log WAL backed by any `ProjectStore` (OPFS `handleStore`,
 * native folder, cloud store, or `memoryStore`).
 */
export function createCommandWal<T = StudioDoc>(
  store: ProjectStore,
  docKey: string,
  options: CommandWalOptions = {},
): CommandWal<T> {
  const safeKey = sanitizeDocKey(docKey);
  const compactEvery = Math.max(1, options.compactEvery ?? DEFAULT_WAL_COMPACT_EVERY);
  const now = options.now ?? Date.now;
  const baseDir = `${META}/wal/${safeKey}`;
  const checkpointPath = `${baseDir}/checkpoint.json`;
  const journalPath = `${baseDir}/journal.ndjson`;

  let nextSeq = 0;
  let framesSinceCompact = 0;
  let initialized = false;
  let queue: Promise<void> = Promise.resolve();

  const serialize = <R>(fn: () => Promise<R>): Promise<R> => {
    const run = queue.then(fn, fn);
    queue = run.then(() => undefined, () => undefined);
    return run;
  };

  const syncSeqFromDisk = async (): Promise<void> => {
    if (initialized) return;
    initialized = true;
    let maxSeq = 0;
    let journalCount = 0;
    const cpFile = await store.read(checkpointPath);
    if (cpFile?.bytes.length) {
      try {
        const parsed: unknown = JSON.parse(dec.decode(cpFile.bytes));
        if (isValidCheckpoint<T>(parsed)) maxSeq = Math.max(maxSeq, parsed.seq);
      } catch {
        /* ignore corrupt checkpoint during seq discovery */
      }
    }
    const jFile = await store.read(journalPath);
    if (jFile?.bytes.length) {
      for (const line of dec.decode(jFile.bytes).split('\n')) {
        if (!line.trim()) continue;
        try {
          const parsed: unknown = JSON.parse(line);
          if (isValidFrame<T>(parsed) && parsed.seq > maxSeq) {
            maxSeq = parsed.seq;
            journalCount++;
          }
        } catch {
          /* ignore trailing torn frame */
        }
      }
    }
    nextSeq = maxSeq;
    framesSinceCompact = journalCount;
  };

  const writeCheckpointUnlocked = async (state: CommandStackState<T>, seq: number): Promise<{ seq: number; sha256: string }> => {
    const payload = serializeCommandStack(state);
    const unsigned: Omit<CommandWalCheckpoint<T>, 'sha256'> = {
      format: 'barocss-command-wal-checkpoint',
      version: COMMAND_WAL_VERSION,
      seq,
      ts: now(),
      payload,
    };
    const sha256 = checkpointDigest(unsigned);
    const envelope: CommandWalCheckpoint<T> = { ...unsigned, sha256 };
    // Write new checkpoint first; only clear old journal lines after checkpoint commits cleanly.
    await store.write(checkpointPath, enc.encode(JSON.stringify(envelope) + '\n'));
    await store.write(journalPath, new Uint8Array(0));
    framesSinceCompact = 0;
    return { seq, sha256 };
  };

  return {
    docKey: safeKey,
    checkpointPath,
    journalPath,

    async checkpoint(state) {
      return serialize(async () => {
        await syncSeqFromDisk();
        nextSeq += 1;
        return writeCheckpointUnlocked(state, nextSeq);
      });
    },

    async append(state, event) {
      return serialize(async () => {
        await syncSeqFromDisk();
        nextSeq += 1;
        const seq = nextSeq;
        const unsigned: Omit<CommandWalFrame<T>, 'sha256'> = {
          format: COMMAND_WAL_FORMAT,
          version: COMMAND_WAL_VERSION,
          seq,
          ts: now(),
          op: event.op,
          revision: state.revision,
          nextEntryId: state.nextEntryId,
          ...(event.label !== undefined ? { label: event.label } : {}),
          ...(event.meta !== undefined ? { meta: event.meta } : {}),
          ...(event.op === 'init' || event.op === 'push' ? { doc: state.present } : {}),
        };
        const frame: CommandWalFrame<T> = { ...unsigned, sha256: frameDigest(unsigned) };
        const line = enc.encode(JSON.stringify(frame) + '\n');

        const existing = await store.read(journalPath);
        const prev = existing?.bytes ?? new Uint8Array(0);
        const combined = new Uint8Array(prev.byteLength + line.byteLength);
        combined.set(prev, 0);
        combined.set(line, prev.byteLength);
        await store.write(journalPath, combined);
        framesSinceCompact += 1;

        if (framesSinceCompact >= compactEvery && state.transactions.length === 0) {
          await writeCheckpointUnlocked(state, seq);
          return { seq, compacted: true };
        }
        return { seq, compacted: false };
      });
    },

    async recover(stackOptions: CommandStackOptions<T> = {}) {
      return serialize(async () => {
        const warnings: string[] = [];
        let state: CommandStackState<T> | null = null;
        let baseSeq = 0;
        let fromCheckpoint = false;

        const cpFile = await store.read(checkpointPath);
        if (cpFile?.bytes.length) {
          try {
            const parsed: unknown = JSON.parse(dec.decode(cpFile.bytes));
            if (isValidCheckpoint<T>(parsed) && parsed.payload.version === COMMAND_STACK_FORMAT_VERSION) {
              state = deserializeCommandStack<T>(parsed.payload, stackOptions);
              baseSeq = parsed.seq;
              fromCheckpoint = true;
            } else {
              warnings.push('WAL checkpoint failed SHA-256 verification and was ignored.');
            }
          } catch {
            warnings.push('WAL checkpoint was unreadable JSON and was ignored.');
          }
        }

        const jFile = await store.read(journalPath);
        let recoveredFrames = 0;
        let discardedFrames = 0;
        let lastSeq = baseSeq;

        if (jFile?.bytes.length) {
          const lines = dec.decode(jFile.bytes).split('\n').filter(line => line.trim().length > 0);
          const validFrames: CommandWalFrame<T>[] = [];
          for (const line of lines) {
            try {
              const parsed: unknown = JSON.parse(line);
              if (!isValidFrame<T>(parsed)) {
                discardedFrames += 1;
                warnings.push('Discarded a WAL frame with invalid SHA-256 checksum.');
                continue;
              }
              if (parsed.seq <= baseSeq) continue;
              validFrames.push(parsed);
            } catch {
              discardedFrames += 1;
              warnings.push('Discarded a torn/truncated trailing WAL frame.');
            }
          }

          validFrames.sort((a, b) => a.seq - b.seq);
          for (const frame of validFrames) {
            if (frame.op === 'init') {
              if (frame.doc === undefined) {
                discardedFrames += 1;
                warnings.push(`Discarded init WAL frame #${frame.seq} with missing document.`);
                continue;
              }
              state = createCommandStack<T>(frame.doc, {
                ...stackOptions,
                now: () => frame.ts,
              });
              state = { ...state, revision: frame.revision, nextEntryId: frame.nextEntryId, now: stackOptions.now ?? Date.now };
              recoveredFrames += 1;
              lastSeq = frame.seq;
              continue;
            }

            if (!state) {
              if (frame.op === 'push' && frame.doc !== undefined) {
                state = createCommandStack<T>(frame.doc, stackOptions);
                state = { ...state, revision: frame.revision, nextEntryId: frame.nextEntryId };
                recoveredFrames += 1;
                lastSeq = frame.seq;
              } else {
                discardedFrames += 1;
                warnings.push(`Skipped WAL frame #${frame.seq} (${frame.op}) because no base snapshot exists.`);
              }
              continue;
            }

            const replayState: CommandStackState<T> = { ...state, now: () => frame.ts };
            if (frame.op === 'push' && frame.doc !== undefined) {
              state = pushSnapshot(replayState, frame.doc, frame.label ?? 'Edit', frame.meta);
            } else if (frame.op === 'undo') {
              state = undo(replayState);
            } else if (frame.op === 'redo') {
              state = redo(replayState);
            } else if (frame.op === 'clear') {
              state = clearHistory(replayState);
            } else {
              discardedFrames += 1;
              continue;
            }
            state = {
              ...state,
              revision: Math.max(state.revision, frame.revision),
              nextEntryId: Math.max(state.nextEntryId, frame.nextEntryId),
              now: stackOptions.now ?? Date.now,
            };
            recoveredFrames += 1;
            lastSeq = frame.seq;
          }
        }

        nextSeq = Math.max(nextSeq, lastSeq);
        initialized = true;

        if (!state) return null;
        return {
          state,
          stack: CommandStack.fromState(state),
          seq: lastSeq,
          fromCheckpoint,
          recoveredFrames,
          discardedFrames,
          warnings,
        };
      });
    },

    async clear() {
      await serialize(async () => {
        await store.remove(checkpointPath).catch(() => {});
        await store.remove(journalPath).catch(() => {});
        nextSeq = 0;
        framesSinceCompact = 0;
        initialized = true;
      });
    },
  };
}

/**
 * In-memory stand-in for an OPFS `DirHandle` so OPFS WAL tests run identically in Node/headless
 * environments without relying on `navigator.storage.getDirectory()`.
 */
export function createMemoryOpfsDir(name = 'opfs-root'): DirHandle & {
  readonly children: Map<string, DirHandle | FileHandle>;
} {
  let clock = 1_000;
  const err = (errName: string) => Object.assign(new Error(errName), { name: errName });
  const makeFile = (fileName: string): FileHandle => {
    let bytes = new Uint8Array(0);
    let lastModified = clock++;
    return {
      kind: 'file',
      name: fileName,
      async getFile() {
        const snapshot = bytes;
        return {
          size: snapshot.byteLength,
          lastModified,
          arrayBuffer: async () => snapshot.slice().buffer,
        };
      },
      async createWritable() {
        let next = new Uint8Array(0);
        return {
          async write(data: Uint8Array) {
            next = data.slice();
          },
          async close() {
            bytes = next;
            lastModified = clock++;
          },
          async abort() {},
        };
      },
    };
  };
  const makeDir = (dirName: string): DirHandle & { readonly children: Map<string, DirHandle | FileHandle> } => {
    const children = new Map<string, DirHandle | FileHandle>();
    return {
      kind: 'directory',
      name: dirName,
      children,
      async getDirectoryHandle(childName, o) {
        const existing = children.get(childName);
        if (existing?.kind === 'directory') return existing;
        if (existing) throw err('TypeMismatchError');
        if (!o?.create) throw err('NotFoundError');
        const created = makeDir(childName);
        children.set(childName, created);
        return created;
      },
      async getFileHandle(childName, o) {
        const existing = children.get(childName);
        if (existing?.kind === 'file') return existing;
        if (existing) throw err('TypeMismatchError');
        if (!o?.create) throw err('NotFoundError');
        const created = makeFile(childName);
        children.set(childName, created);
        return created;
      },
      async removeEntry(childName) {
        if (!children.delete(childName)) throw err('NotFoundError');
      },
      async *entries() {
        yield* [...children];
      },
    };
  };
  return makeDir(name);
}

/**
 * Open an OPFS-backed Command Log WAL. Uses `navigator.storage.getDirectory()` in browsers or an
 * injected `DirHandle` / in-memory OPFS fallback when running in Node/headless tests.
 */
export async function openOpfsCommandWal<T = StudioDoc>(
  projectName: string,
  docKey: string,
  options: CommandWalOptions & { opfsRoot?: DirHandle } = {},
): Promise<{ wal: CommandWal<T>; store: ProjectStore }> {
  let root: DirHandle;
  if (options.opfsRoot) {
    root = options.opfsRoot;
  } else {
    const storage = typeof navigator !== 'undefined'
      ? (navigator.storage as unknown as { getDirectory?(): Promise<DirHandle> } | undefined)
      : undefined;
    root = storage?.getDirectory ? await storage.getDirectory() : createMemoryOpfsDir('opfs-fallback');
  }
  const projectsDir = await root.getDirectoryHandle('projects', { create: true });
  const projectDir = await projectsDir.getDirectoryHandle(sanitizeDocKey(projectName), { create: true });
  const hasLocks = typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function';
  const store = handleStore(
    projectDir,
    'browser',
    hasLocks && !options.opfsRoot ? { browserProject: sanitizeDocKey(projectName) } : undefined,
  );
  return { wal: createCommandWal<T>(store, docKey, options), store };
}
