import { bodyName, withLook } from '@barocss/cad-model/app';
import {
  instanceLookByKey,
  lookPathKey,
  lookTargetsOf,
  setInstanceLook,
  type InstanceLookPatch,
} from '@barocss/cad-model/assembly';
import { placedBase, type PartInstance, type StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';
import { placedLooksOf } from '../state/useInstanceLooks';
import type { HiddenCursorHit } from '../viewport/hiddenUnderCursor';

export type HiddenTargetRestorePlan =
  | { kind: 'body'; doc: StudioDoc; title: string; hint: string }
  | { kind: 'instance'; doc: StudioDoc; title: string; hint: string }
  | { kind: 'unavailable'; title: string; hint: string };

function resolveInstanceLookTargetKey(
  inst: PartInstance,
  doc: StudioDoc,
  hit: Extract<HiddenCursorHit, { kind: 'instance-body' }>,
  candidateBodies?: readonly BodyResult[],
): string {
  if (candidateBodies?.length) {
    const bodyIndex = candidateBodies[hit.bodyIndex]?.key === hit.bodyKey
      ? hit.bodyIndex
      : candidateBodies.findIndex(body => body.key === hit.bodyKey);
    if (bodyIndex >= 0) {
      const target = placedLooksOf(inst, doc, candidateBodies).targets[bodyIndex];
      if (target) return lookPathKey(target.path, target.key);
    }
  }
  try {
    const placed = placedBase(inst, doc);
    const ref = placed.outputs?.[hit.bodyKey];
    const [target] = lookTargetsOf(inst, placed.nodes, [{ key: hit.bodyKey, ...(ref ? { ref } : {}) } as BodyResult]);
    if (target) return lookPathKey(target.path, target.key);
  } catch {
    // Fall back to the hit's own body key when the instance cannot be folded.
  }
  return hit.bodyKey;
}

/**
 * Plan a Peek/Alt+H restore for a root body or placed occurrence body.
 * Resolves effective looks (including inherited definition looks) and writes explicit
 * occurrence-local overrides (`false`) instead of clearing to `null` when inherited flags remain active.
 */
export function planHiddenTargetRestore(input: {
  doc: StudioDoc;
  hit: HiddenCursorHit;
  shownBodies?: readonly BodyResult[];
  candidateInstanceBodies?: readonly BodyResult[];
}): HiddenTargetRestorePlan {
  const { doc, hit, shownBodies = [], candidateInstanceBodies } = input;
  if (hit.kind === 'body') {
    const body = shownBodies[hit.bodyIndex];
    if (!body) {
      return {
        kind: 'unavailable',
        title: 'Body unavailable to restore',
        hint: 'Wait for the current model evaluation to finish and try again.',
      };
    }
    return {
      kind: 'body',
      doc: withLook(doc, body, { hidden: false, ghost: false }),
      title: `Restored ${bodyName(doc, body)}`,
      hint: hit.state === 'hidden' ? 'Body visible in the model again.' : 'Body opaque and pickable again.',
    };
  }

  const inst = (doc.instances ?? []).find(i => i.id === hit.instanceId);
  if (!inst) {
    return {
      kind: 'unavailable',
      title: 'Part unavailable to restore',
      hint: 'The targeted part instance is no longer in the current assembly.',
    };
  }
  if (inst.pattern) {
    return {
      kind: 'unavailable',
      title: 'Restore on pattern seed',
      hint: `${inst.name} follows its pattern.`,
    };
  }

  const targetKey = resolveInstanceLookTargetKey(inst, doc, hit, candidateInstanceBodies);
  let nextDoc = doc;
  if (inst.hidden || inst.ghost) {
    nextDoc = {
      ...nextDoc,
      instances: (nextDoc.instances ?? []).map(i => {
        if (i.id !== inst.id) return i;
        const next = { ...i };
        delete next.hidden;
        delete next.ghost;
        return next;
      }),
    };
  }

  const nextInst = nextDoc.instances!.find(i => i.id === inst.id)!;
  const rawLook = nextInst.looks?.[targetKey];
  const effective = instanceLookByKey(nextInst, targetKey);
  // Measure what the definition / nested layers supply if this occurrence drops its own look override.
  const inherited = instanceLookByKey({ ...nextInst, looks: undefined }, targetKey);

  const patch: InstanceLookPatch = {};
  if (effective.hidden || rawLook?.hidden === true) {
    patch.hidden = inherited.hidden ? false : null;
  }
  if (effective.ghost || rawLook?.ghost === true) {
    patch.ghost = inherited.ghost ? false : null;
  }

  if (Object.keys(patch).length > 0) {
    try {
      nextDoc = setInstanceLook(nextDoc, { part: inst.id, body: targetKey, patch }).doc;
    } catch (error) {
      return {
        kind: 'unavailable',
        title: `Could not restore ${inst.name}`,
        hint: error instanceof Error ? error.message : String(error),
      };
    }
  }

  if (nextDoc === doc) {
    return {
      kind: 'unavailable',
      title: `Nothing to restore on ${inst.name}`,
      hint: 'This part is hidden or faded by a temporary view state rather than a saved part look.',
    };
  }

  return {
    kind: 'instance',
    doc: nextDoc,
    title: `Restored ${inst.name}`,
    hint: hit.state === 'hidden' ? 'Instance visible in the model again.' : 'Instance opaque and pickable again.',
  };
}
