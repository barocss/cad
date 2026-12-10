import type { ChatImage } from './images';

export interface QueuedChatTurn {
  readonly id: string;
  readonly text: string;
  readonly images: readonly ChatImage[];
  readonly rowFiles: readonly { name: string; text: string }[];
  readonly chips: readonly { kind: 'face' | 'edge' | 'body'; name: string }[];
  readonly includeViewport: boolean;
}

export function createQueuedTurn(
  input: Omit<QueuedChatTurn, 'id'>,
  id = `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
): QueuedChatTurn {
  return {
    id,
    text: input.text,
    images: [...input.images],
    rowFiles: [...input.rowFiles],
    chips: [...input.chips],
    includeViewport: input.includeViewport,
  };
}

/** Appends a follow-up turn to the end of the pending queue (FIFO). */
export function enqueueTurn(queue: readonly QueuedChatTurn[], item: QueuedChatTurn): QueuedChatTurn[] {
  return [...queue, item];
}

/** Moves or inserts a steer turn to the front so it runs immediately once the active turn stops. */
export function prependSteerTurn(queue: readonly QueuedChatTurn[], item: QueuedChatTurn): QueuedChatTurn[] {
  return [item, ...queue.filter(existing => existing.id !== item.id)];
}

/** Removes a queued turn by id. */
export function removeQueuedTurn(queue: readonly QueuedChatTurn[], id: string): QueuedChatTurn[] {
  return queue.filter(item => item.id !== id);
}

const EMPTY_POPPED_TURN: { next: QueuedChatTurn | null; rest: QueuedChatTurn[] } = { next: null, rest: [] };

/** Pops the next queued turn (FIFO) without mutating the input array. */
export function popNextQueuedTurn(queue: readonly QueuedChatTurn[]): {
  next: QueuedChatTurn | null;
  rest: QueuedChatTurn[];
} {
  if (!queue.length) return EMPTY_POPPED_TURN;
  const [next, ...rest] = queue;
  return { next, rest };
}

/** Concise 1-line label for a queued turn chip. */
export function formatQueueSummary(item: Pick<QueuedChatTurn, 'text' | 'images' | 'rowFiles' | 'includeViewport'>): string {
  const trimmed = item.text.trim().replace(/\s+/g, ' ');
  const badges: string[] = [];
  if (item.images.length) badges.push(`${item.images.length} img`);
  if (item.rowFiles.length) badges.push(`${item.rowFiles.length} file`);
  if (item.includeViewport) badges.push('viewport');
  const suffix = badges.length ? ` (${badges.join(', ')})` : '';
  if (!trimmed) return badges.length ? `[${badges.join(', ')}]` : '(empty)';
  const clipped = trimmed.length > 72 ? `${trimmed.slice(0, 69)}…` : trimmed;
  return `${clipped}${suffix}`;
}
