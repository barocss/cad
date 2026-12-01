import type { StudioDoc } from '@barocss/cad-model/doc';
import { evaluationKey, type BodyResult } from '@barocss/cad-model/engine';

const MAX_STAGED = 4;
const stagedByKey = new Map<string, readonly BodyResult[]>();

/** Stage decoded display bodies for immediate first-frame display while background rebuild runs. */
export function stageInstantOpenBodies(doc: StudioDoc, bodies: readonly BodyResult[]): void {
  if (!bodies.length) return;
  const key = evaluationKey(doc);
  if (stagedByKey.size >= MAX_STAGED) {
    const oldest = stagedByKey.keys().next().value;
    if (oldest !== undefined) stagedByKey.delete(oldest);
  }
  stagedByKey.set(key, bodies);
}

/** Consume staged instant-open display bodies matching `evaluationKey(doc)`. */
export function consumeInstantOpenBodies(doc: StudioDoc): BodyResult[] | null {
  const key = evaluationKey(doc);
  const hit = stagedByKey.get(key);
  if (!hit) return null;
  stagedByKey.delete(key);
  return hit as BodyResult[];
}
