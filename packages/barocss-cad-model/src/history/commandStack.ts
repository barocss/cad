// Document-level first-class immutable Undo/Redo CommandStack.
// Pure, kernel-free, UI-agnostic: shared identically by Studio UI, CLI, MCP, and headless tests.
import { emptyDoc, type StudioDoc } from '../doc/types';

export const DEFAULT_MAX_HISTORY_DEPTH = 100;
export const COMMAND_STACK_FORMAT_VERSION = 1 as const;

export type HistoryMeta = Readonly<Record<string, unknown>>;

/** A single immutable snapshot entry stored on the undo/redo stack. */
export interface HistoryEntry<T = StudioDoc> {
  readonly id: number;
  readonly label: string;
  readonly doc: T;
  readonly timestamp: number;
  readonly meta?: HistoryMeta;
}

/** A pure document command that produces the next document state without mutating the input. */
export interface DocumentCommand<T = StudioDoc> {
  readonly label: string;
  readonly apply: (doc: T) => T;
  readonly meta?: HistoryMeta;
}

/** Active transaction frame used to batch multiple edits into one atomic undoable step. */
export interface ActiveTransaction<T = StudioDoc> {
  readonly label: string;
  readonly baseDoc: T;
  readonly baseFuture: readonly HistoryEntry<T>[];
  readonly startedAt: number;
  readonly mutations: number;
  readonly meta?: HistoryMeta;
}

/** Options controlling stack depth, equality deduplication, and deterministic clocks. */
export interface CommandStackOptions<T = StudioDoc> {
  /** Maximum number of undo snapshots retained in `past` (default: 100). */
  readonly maxDepth?: number;
  /** Custom equality comparator used to skip no-op mutations (default: Object.is). */
  readonly equals?: (a: T, b: T) => boolean;
  /** Optional clock provider for deterministic tests (default: Date.now). */
  readonly now?: () => number;
}

/** Fully immutable command-stack state. Every operation returns a new state without mutating input. */
export interface CommandStackState<T = StudioDoc> {
  readonly present: T;
  readonly past: readonly HistoryEntry<T>[];
  readonly future: readonly HistoryEntry<T>[];
  readonly maxDepth: number;
  readonly revision: number;
  readonly nextEntryId: number;
  readonly transactions: readonly ActiveTransaction<T>[];
  readonly equals: (a: T, b: T) => boolean;
  readonly now: () => number;
}

/** JSON-serializable representation of a command stack (for crash-durable sessions). */
export interface SerializedCommandStack<T = StudioDoc> {
  readonly version: typeof COMMAND_STACK_FORMAT_VERSION;
  readonly maxDepth: number;
  readonly revision: number;
  readonly nextEntryId: number;
  readonly present: T;
  readonly past: readonly HistoryEntry<T>[];
  readonly future: readonly HistoryEntry<T>[];
}

export class CommandStackError extends Error {
  readonly code: 'INVALID_MAX_DEPTH' | 'TRANSACTION_OPEN' | 'NO_ACTIVE_TRANSACTION' | 'INVALID_SERIALIZED_STACK';
  constructor(
    code: 'INVALID_MAX_DEPTH' | 'TRANSACTION_OPEN' | 'NO_ACTIVE_TRANSACTION' | 'INVALID_SERIALIZED_STACK',
    message: string,
  ) {
    super(message);
    this.name = 'CommandStackError';
    this.code = code;
  }
}

function normalizeMaxDepth(maxDepth: number | undefined): number {
  const depth = maxDepth ?? DEFAULT_MAX_HISTORY_DEPTH;
  if (depth === Infinity) return Infinity;
  if (!Number.isInteger(depth) || depth < 0) {
    throw new CommandStackError('INVALID_MAX_DEPTH', `maxDepth must be a non-negative integer or Infinity (got ${depth}).`);
  }
  return depth;
}

function trimPast<T>(past: readonly HistoryEntry<T>[], maxDepth: number): readonly HistoryEntry<T>[] {
  if (maxDepth === 0) return [];
  if (past.length <= maxDepth) return past;
  return past.slice(past.length - maxDepth);
}

function trimFuture<T>(future: readonly HistoryEntry<T>[], maxDepth: number): readonly HistoryEntry<T>[] {
  if (maxDepth === 0) return [];
  if (future.length <= maxDepth) return future;
  return future.slice(0, maxDepth);
}

/** Create a fresh immutable CommandStackState initialized with `initial` (defaults to `emptyDoc()`). */
export function createCommandStack<T = StudioDoc>(
  initial: T = emptyDoc() as unknown as T,
  options: CommandStackOptions<T> = {},
): CommandStackState<T> {
  return {
    present: initial,
    past: [],
    future: [],
    maxDepth: normalizeMaxDepth(options.maxDepth),
    revision: 0,
    nextEntryId: 1,
    transactions: [],
    equals: options.equals ?? Object.is,
    now: options.now ?? Date.now,
  };
}

/** Current document snapshot at the head of the stack. */
export function currentDoc<T>(state: CommandStackState<T>): T {
  return state.present;
}

/** Whether a transaction batch is currently open. */
export function inTransaction<T>(state: CommandStackState<T>): boolean {
  return state.transactions.length > 0;
}

/** Whether undo is currently possible (false when `past` is empty or a transaction is open). */
export function canUndo<T>(state: CommandStackState<T>): boolean {
  return state.transactions.length === 0 && state.past.length > 0;
}

/** Whether redo is currently possible (false when `future` is empty or a transaction is open). */
export function canRedo<T>(state: CommandStackState<T>): boolean {
  return state.transactions.length === 0 && state.future.length > 0;
}

/** Label of the next operation that `undo()` would revert, or `undefined`. */
export function undoLabel<T>(state: CommandStackState<T>): string | undefined {
  return state.past.length > 0 ? state.past[state.past.length - 1].label : undefined;
}

/** Label of the next operation that `redo()` would reapply, or `undefined`. */
export function redoLabel<T>(state: CommandStackState<T>): string | undefined {
  return state.future.length > 0 ? state.future[0].label : undefined;
}

/** All undoable labels ordered from most-recent to oldest. */
export function undoLabels<T>(state: CommandStackState<T>): readonly string[] {
  return [...state.past].reverse().map(entry => entry.label);
}

/** All redoable labels ordered from next-redo to farthest. */
export function redoLabels<T>(state: CommandStackState<T>): readonly string[] {
  return state.future.map(entry => entry.label);
}

/** Current counts of undoable and redoable entries. */
export function stackDepth<T>(state: CommandStackState<T>): { readonly undo: number; readonly redo: number } {
  return { undo: state.past.length, redo: state.future.length };
}

/**
 * Push an already-computed next document snapshot onto the command stack.
 * - No-op transitions (per `state.equals`) return `state` unchanged.
 * - Outside a transaction, records the previous snapshot in `past`, clears `future`, and prunes to `maxDepth`.
 * - Inside a transaction, updates `present` without pushing intermediate undo entries until commit.
 */
export function pushSnapshot<T>(
  state: CommandStackState<T>,
  nextDoc: T,
  label: string,
  meta?: HistoryMeta,
): CommandStackState<T> {
  if (state.equals(state.present, nextDoc)) return state;
  if (state.transactions.length > 0) {
    const top = state.transactions[state.transactions.length - 1];
    const updatedTop: ActiveTransaction<T> = { ...top, mutations: top.mutations + 1 };
    return {
      ...state,
      present: nextDoc,
      revision: state.revision + 1,
      transactions: [...state.transactions.slice(0, -1), updatedTop],
    };
  }
  const entry: HistoryEntry<T> = {
    id: state.nextEntryId,
    label,
    doc: state.present,
    timestamp: state.now(),
    ...(meta !== undefined ? { meta } : {}),
  };
  const past = trimPast([...state.past, entry], state.maxDepth);
  return {
    ...state,
    present: nextDoc,
    past,
    future: [],
    revision: state.revision + 1,
    nextEntryId: state.nextEntryId + 1,
  };
}

/**
 * Apply a `DocumentCommand` or pure transform function to `state.present`.
 */
export function applyCommand<T>(
  state: CommandStackState<T>,
  command: DocumentCommand<T> | ((doc: T) => T),
  label?: string,
  meta?: HistoryMeta,
): CommandStackState<T> {
  if (typeof command === 'function') {
    const nextDoc = command(state.present);
    return pushSnapshot(state, nextDoc, label ?? 'Edit', meta);
  }
  const nextDoc = command.apply(state.present);
  return pushSnapshot(state, nextDoc, label ?? command.label, meta ?? command.meta);
}

/**
 * Undo the most recent committed command, moving the current snapshot onto `future`.
 * Returns `state` unchanged if `past` is empty; throws if a transaction is open.
 */
export function undo<T>(state: CommandStackState<T>): CommandStackState<T> {
  if (state.transactions.length > 0) {
    throw new CommandStackError('TRANSACTION_OPEN', 'Cannot undo while a transaction is active. Commit or rollback first.');
  }
  if (state.past.length === 0) return state;
  const previous = state.past[state.past.length - 1];
  const redoEntry: HistoryEntry<T> = {
    id: previous.id,
    label: previous.label,
    doc: state.present,
    timestamp: previous.timestamp,
    ...(previous.meta !== undefined ? { meta: previous.meta } : {}),
  };
  return {
    ...state,
    present: previous.doc,
    past: state.past.slice(0, -1),
    future: trimFuture([redoEntry, ...state.future], state.maxDepth),
    revision: state.revision + 1,
  };
}

/**
 * Redo the next undone command, moving the current snapshot back onto `past`.
 * Returns `state` unchanged if `future` is empty; throws if a transaction is open.
 */
export function redo<T>(state: CommandStackState<T>): CommandStackState<T> {
  if (state.transactions.length > 0) {
    throw new CommandStackError('TRANSACTION_OPEN', 'Cannot redo while a transaction is active. Commit or rollback first.');
  }
  if (state.future.length === 0) return state;
  const next = state.future[0];
  const undoEntry: HistoryEntry<T> = {
    id: next.id,
    label: next.label,
    doc: state.present,
    timestamp: next.timestamp,
    ...(next.meta !== undefined ? { meta: next.meta } : {}),
  };
  return {
    ...state,
    present: next.doc,
    past: trimPast([...state.past, undoEntry], state.maxDepth),
    future: state.future.slice(1),
    revision: state.revision + 1,
  };
}

/**
 * Jump multiple steps in history (`steps < 0` undoes `|steps|` times, `steps > 0` redoes `steps` times).
 */
export function jumpHistory<T>(state: CommandStackState<T>, steps: number): CommandStackState<T> {
  if (steps === 0) return state;
  let next = state;
  const count = Math.abs(steps);
  for (let i = 0; i < count; i++) {
    const stepped = steps < 0 ? undo(next) : redo(next);
    if (stepped === next) break;
    next = stepped;
  }
  return next;
}

/**
 * Begin a batched transaction. Nested transactions are supported; only the outermost
 * commit produces a single undoable entry.
 */
export function beginTransaction<T>(
  state: CommandStackState<T>,
  label: string,
  meta?: HistoryMeta,
): CommandStackState<T> {
  const frame: ActiveTransaction<T> = {
    label,
    baseDoc: state.present,
    baseFuture: state.future,
    startedAt: state.now(),
    mutations: 0,
    ...(meta !== undefined ? { meta } : {}),
  };
  return {
    ...state,
    transactions: [...state.transactions, frame],
  };
}

/**
 * Commit the innermost active transaction.
 * - For nested transactions, folds mutations into the parent transaction frame.
 * - For the outermost transaction, pushes a single labeled entry onto `past` (and clears `future`)
 *   only if the final document actually differs from `baseDoc`.
 */
export function commitTransaction<T>(
  state: CommandStackState<T>,
  labelOverride?: string,
  metaOverride?: HistoryMeta,
): CommandStackState<T> {
  if (state.transactions.length === 0) {
    throw new CommandStackError('NO_ACTIVE_TRANSACTION', 'No active transaction to commit.');
  }
  const top = state.transactions[state.transactions.length - 1];
  const rest = state.transactions.slice(0, -1);

  if (rest.length > 0) {
    const parent = rest[rest.length - 1];
    const updatedParent: ActiveTransaction<T> = {
      ...parent,
      mutations: parent.mutations + top.mutations,
    };
    return {
      ...state,
      transactions: [...rest.slice(0, -1), updatedParent],
    };
  }

  // Outermost commit: if nothing effectively changed, leave past/future untouched.
  if (state.equals(top.baseDoc, state.present)) {
    return {
      ...state,
      future: top.baseFuture,
      transactions: [],
    };
  }

  const label = labelOverride ?? top.label;
  const meta = metaOverride ?? top.meta;
  const entry: HistoryEntry<T> = {
    id: state.nextEntryId,
    label,
    doc: top.baseDoc,
    timestamp: state.now(),
    ...(meta !== undefined ? { meta } : {}),
  };
  return {
    ...state,
    past: trimPast([...state.past, entry], state.maxDepth),
    future: [],
    nextEntryId: state.nextEntryId + 1,
    transactions: [],
  };
}

/**
 * Roll back the innermost active transaction, restoring `present` to its `baseDoc`.
 */
export function rollbackTransaction<T>(state: CommandStackState<T>): CommandStackState<T> {
  if (state.transactions.length === 0) {
    throw new CommandStackError('NO_ACTIVE_TRANSACTION', 'No active transaction to roll back.');
  }
  const top = state.transactions[state.transactions.length - 1];
  const rest = state.transactions.slice(0, -1);
  return {
    ...state,
    present: top.baseDoc,
    future: rest.length === 0 ? top.baseFuture : state.future,
    transactions: rest,
  };
}

/**
 * Execute `fn` inside a transaction batch. Commits atomically if `fn` succeeds;
 * if `fn` throws, rethrows cleanly without mutating the caller's `state`.
 */
export function runTransaction<T>(
  state: CommandStackState<T>,
  label: string,
  fn: (txState: CommandStackState<T>) => CommandStackState<T>,
  meta?: HistoryMeta,
): CommandStackState<T> {
  const started = beginTransaction(state, label, meta);
  const after = fn(started);
  return commitTransaction(after);
}

/**
 * Prune `past` (and `future`) to at most `maxDepth` snapshots and update the stack's `maxDepth`.
 */
export function pruneHistory<T>(
  state: CommandStackState<T>,
  maxDepth: number = state.maxDepth,
): CommandStackState<T> {
  const normalized = normalizeMaxDepth(maxDepth);
  return {
    ...state,
    maxDepth: normalized,
    past: trimPast(state.past, normalized),
    future: trimFuture(state.future, normalized),
  };
}

/** Clear all undo/redo snapshots while preserving `present` and `maxDepth`. */
export function clearHistory<T>(state: CommandStackState<T>): CommandStackState<T> {
  if (state.transactions.length > 0) {
    throw new CommandStackError('TRANSACTION_OPEN', 'Cannot clear history while a transaction is active.');
  }
  return {
    ...state,
    past: [],
    future: [],
  };
}

/**
 * Serialize a command stack into a deterministic JSON-safe payload.
 * Refuses serialization while an uncommitted transaction is open.
 */
export function serializeCommandStack<T>(state: CommandStackState<T>): SerializedCommandStack<T> {
  if (state.transactions.length > 0) {
    throw new CommandStackError('TRANSACTION_OPEN', 'Cannot serialize CommandStack while a transaction is active.');
  }
  return {
    version: COMMAND_STACK_FORMAT_VERSION,
    maxDepth: Number.isFinite(state.maxDepth) ? state.maxDepth : -1,
    revision: state.revision,
    nextEntryId: state.nextEntryId,
    present: state.present,
    past: state.past,
    future: state.future,
  };
}

/** Restore a `CommandStackState` from a previously serialized payload. */
export function deserializeCommandStack<T>(
  raw: unknown,
  options: Omit<CommandStackOptions<T>, 'maxDepth'> & { readonly maxDepth?: number } = {},
): CommandStackState<T> {
  if (!raw || typeof raw !== 'object') {
    throw new CommandStackError('INVALID_SERIALIZED_STACK', 'Serialized CommandStack must be an object.');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.version !== COMMAND_STACK_FORMAT_VERSION) {
    throw new CommandStackError('INVALID_SERIALIZED_STACK', `Unsupported CommandStack version: ${String(obj.version)}.`);
  }
  if (!Array.isArray(obj.past) || !Array.isArray(obj.future) || !('present' in obj)) {
    throw new CommandStackError('INVALID_SERIALIZED_STACK', 'Serialized CommandStack is missing present, past, or future.');
  }
  const storedDepth = obj.maxDepth === -1 ? Infinity : typeof obj.maxDepth === 'number' ? obj.maxDepth : DEFAULT_MAX_HISTORY_DEPTH;
  const maxDepth = normalizeMaxDepth(options.maxDepth ?? storedDepth);
  const past = trimPast(obj.past as readonly HistoryEntry<T>[], maxDepth);
  const future = trimFuture(obj.future as readonly HistoryEntry<T>[], maxDepth);
  const revision = typeof obj.revision === 'number' && Number.isInteger(obj.revision) && obj.revision >= 0 ? obj.revision : 0;
  const maxId = [...past, ...future].reduce((acc, e) => Math.max(acc, typeof e?.id === 'number' ? e.id : 0), 0);
  const nextEntryId = typeof obj.nextEntryId === 'number' && Number.isInteger(obj.nextEntryId) && obj.nextEntryId > maxId
    ? obj.nextEntryId
    : maxId + 1;
  return {
    present: obj.present as T,
    past,
    future,
    maxDepth,
    revision,
    nextEntryId,
    transactions: [],
    equals: options.equals ?? Object.is,
    now: options.now ?? Date.now,
  };
}

/**
 * Ergonomic stateful controller backed 100% by the pure immutable `CommandStackState` functions.
 * Every mutation replaces `this._state` atomically, so snapshots grabbed via `.state` or `.doc`
 * remain strictly immutable.
 */
export class CommandStack<T = StudioDoc> {
  private _state: CommandStackState<T>;

  constructor(initial: T = emptyDoc() as unknown as T, options: CommandStackOptions<T> = {}) {
    this._state = createCommandStack(initial, options);
  }

  static fromState<T>(state: CommandStackState<T>): CommandStack<T> {
    const stack = new CommandStack<T>(state.present, { maxDepth: state.maxDepth, equals: state.equals, now: state.now });
    stack._state = state;
    return stack;
  }

  static fromSerialized<T>(raw: unknown, options: CommandStackOptions<T> = {}): CommandStack<T> {
    return CommandStack.fromState(deserializeCommandStack<T>(raw, options));
  }

  get state(): CommandStackState<T> { return this._state; }
  get doc(): T { return this._state.present; }
  get revision(): number { return this._state.revision; }
  get canUndo(): boolean { return canUndo(this._state); }
  get canRedo(): boolean { return canRedo(this._state); }
  get undoLabel(): string | undefined { return undoLabel(this._state); }
  get redoLabel(): string | undefined { return redoLabel(this._state); }
  get undoLabels(): readonly string[] { return undoLabels(this._state); }
  get redoLabels(): readonly string[] { return redoLabels(this._state); }
  get inTransaction(): boolean { return inTransaction(this._state); }
  get depth(): { readonly undo: number; readonly redo: number } { return stackDepth(this._state); }

  apply(command: DocumentCommand<T> | ((doc: T) => T), label?: string, meta?: HistoryMeta): T {
    this._state = applyCommand(this._state, command, label, meta);
    return this._state.present;
  }

  push(nextDoc: T, label: string, meta?: HistoryMeta): T {
    this._state = pushSnapshot(this._state, nextDoc, label, meta);
    return this._state.present;
  }

  undo(): T {
    this._state = undo(this._state);
    return this._state.present;
  }

  redo(): T {
    this._state = redo(this._state);
    return this._state.present;
  }

  jump(steps: number): T {
    this._state = jumpHistory(this._state, steps);
    return this._state.present;
  }

  beginTransaction(label: string, meta?: HistoryMeta): void {
    this._state = beginTransaction(this._state, label, meta);
  }

  commitTransaction(labelOverride?: string, metaOverride?: HistoryMeta): T {
    this._state = commitTransaction(this._state, labelOverride, metaOverride);
    return this._state.present;
  }

  rollbackTransaction(): T {
    this._state = rollbackTransaction(this._state);
    return this._state.present;
  }

  transaction<R = void>(label: string, fn: () => R, meta?: HistoryMeta): R {
    this.beginTransaction(label, meta);
    try {
      const result = fn();
      this.commitTransaction();
      return result;
    } catch (error) {
      this.rollbackTransaction();
      throw error;
    }
  }

  prune(maxDepth: number): void {
    this._state = pruneHistory(this._state, maxDepth);
  }

  clear(): void {
    this._state = clearHistory(this._state);
  }

  serialize(): SerializedCommandStack<T> {
    return serializeCommandStack(this._state);
  }
}
