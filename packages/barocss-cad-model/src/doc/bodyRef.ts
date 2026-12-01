// Pure document-level BodyRef extraction helper (no engine/app dependencies).
import type { BodyRef, Side } from './nodeTypes';

export interface KeyedBody {
  readonly key: string;
  readonly ref?: BodyRef;
}

/** A body's place in the history: the feature that made it and which side. */
export function refOf(body: KeyedBody): BodyRef {
  if (body.ref) return body.ref;
  const m = /^b(\d+)(?:_(.+))?$/.exec(body.key);
  return { node: Number(m?.[1] ?? 0), side: (m?.[2] ?? 'solid') as Side };
}
