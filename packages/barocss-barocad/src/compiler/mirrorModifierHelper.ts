import type { ModelNode, Side } from '@barocss/cad-model/doc';
import { parseMirrorTail, type ParsedCommandHead } from './astDispatch.js';
import { assertCommandSpecKeys } from './commandSpec.js';
import { evalLengthExpr, parseAngleVec3, parseKvArgs, parseVec3 } from './parseHelpers.js';
import { computeAabbFromSliceBody } from './placeTransforms.js';
import { parseStrictBoolOption } from './threadAndTextModifiers.js';
import type { BodyRecord, GeometryScopeSpec, SliceEvaluatorContext } from './types.js';

function isTargetDisjointFromMirrorPlane(
  ctx: SliceEvaluatorContext,
  nodeIdx: number,
  side: Side,
  plane: 'xy' | 'xz' | 'yz',
  offset: number,
): boolean {
  const sliced = ctx.evaluateTargetSlice(nodeIdx, side);
  if (!sliced.ok) return true;
  const aabb = computeAabbFromSliceBody(sliced.body);
  if (!aabb) return true;
  const axisIdx = plane === 'yz' ? 0 : plane === 'xz' ? 1 : 2;
  return aabb.max[axisIdx] < offset - 1e-4 || aabb.min[axisIdx] > offset + 1e-4;
}

export type DecalHostTransferFn = (
  localBodies: Map<string, BodyRecord>,
  scope: GeometryScopeSpec,
  fromIds: readonly string[],
  toId: string,
  newHostNodeIdx: number,
  clearHighLevelMeta: boolean,
) => void;

function cloneMultiBodyMirrorChain(
  ctx: SliceEvaluatorContext,
  startIdx: number,
): number {
  const chain: number[] = [];
  let curIdx = startIdx;
  while (curIdx >= 0 && curIdx < ctx.nodes.length && chain.length < 32) {
    const curNode = ctx.nodes[curIdx];
    if (!curNode) break;
    chain.push(curIdx);
    if (
      curNode.kind === 'frame' ||
      curNode.kind === 'linear-pattern' ||
      curNode.kind === 'circular-pattern' ||
      curNode.kind === 'curve-body-pattern'
    ) {
      let prevCloneIdx = -1;
      for (let ci = chain.length - 1; ci >= 0; ci--) {
        const orig = ctx.nodes[chain[ci]];
        const clone = { ...orig } as Record<string, unknown>;
        delete clone.id;
        if (prevCloneIdx >= 0 && clone.parent && typeof clone.parent === 'object') {
          clone.parent = { ...(clone.parent as Record<string, unknown>), node: prevCloneIdx };
        }
        prevCloneIdx = ctx.pushNode(clone as unknown as ModelNode);
      }
      return prevCloneIdx;
    }
    if ((curNode.kind === 'translate' || curNode.kind === 'rotate') && curNode.parent.side === 'solid') {
      curIdx = curNode.parent.node;
      continue;
    }
    break;
  }
  return startIdx;
}

export function tryEmitMirrorModifier(
  head: ParsedCommandHead,
  env: Record<string, number>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  transferDecalHost: DecalHostTransferFn,
): boolean {
  const mirrorTail = head.verb === 'mirror' && head.id !== undefined ? parseMirrorTail(head.afterId ?? '') : null;
  if (!mirrorTail || head.id === undefined) return false;
  const id = head.id;
  const targetId = mirrorTail.targetId;
  const plane = mirrorTail.plane;
  const rest = mirrorTail.rest;
  const target = localBodies.get(targetId);
  if (!target) throw new Error(`Unknown body "${targetId}" in mirror`);
  if (id !== targetId && localBodies.has(id)) {
    throw new Error(`Duplicate body identifier "${id}" in the same scope`);
  }
  const kv = parseKvArgs(rest);
  assertCommandSpecKeys(kv, 'mirror');
  const explicitKeep = parseStrictBoolOption(kv.keep, 'keep', 'mirror');
  const keep = explicitKeep ?? true;
  const rawOffset = kv.offset !== undefined
    ? evalLengthExpr(kv.offset, env, 'mirror offset')
    : 0;
  if (!Number.isFinite(rawOffset)) {
    throw new Error(`mirror offset must be finite, got "${kv.offset}"`);
  }
  const offset = Object.is(rawOffset, -0) ? 0 : rawOffset;
  const mirrorPlane: 'xy' | 'xz' | 'yz' | { origin: [number, number, number]; normal: [number, number, number] } =
    offset === 0
      ? plane
      : plane === 'yz'
        ? { origin: [offset, 0, 0], normal: [1, 0, 0] }
        : plane === 'xz'
          ? { origin: [0, offset, 0], normal: [0, 1, 0] }
          : { origin: [0, 0, offset], normal: [0, 0, 1] };
  const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'mirror rot');
  const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'mirror at');
  const look = kv.color || kv.material ? ctx.resolveAppearance(kv, scope) : { color: target.color, material: target.material };
  if (target.partCount && target.partCount > 1 && (!target.side || target.side === 'solid')) {
    for (let k = 0; k < target.partCount; k++) {
      const partId = `${id}_${k + 1}`;
      if (localBodies.has(partId)) {
        throw new Error(`Duplicate body identifier "${partId}" in the same scope`);
      }
    }
    const mirrorParentNodeIdx = keep ? cloneMultiBodyMirrorChain(ctx, target.nodeIdx) : target.nodeIdx;
    for (let k = 0; k < target.partCount; k++) {
      const mIdx = ctx.pushNode({
        kind: 'mirror',
        parent: { node: mirrorParentNodeIdx, side: `part${k}` as const },
        plane: mirrorPlane,
        keep: false,
      });
      const finalIdx = ctx.applyTransforms(mIdx, rot, at, 'solid');
      localBodies.set(`${id}_${k + 1}`, {
        nodeIdx: finalIdx,
        rootIdx: target.rootIdx,
        side: 'solid',
        color: look.color,
        material: look.material,
      });
    }
    target.consumed = !keep;
    return true;
  }
  if (
    explicitKeep === true &&
    id !== targetId &&
    isTargetDisjointFromMirrorPlane(ctx, target.nodeIdx, target.side ?? 'solid', plane, offset)
  ) {
    const origNodeIdx = target.nodeIdx;
    const origSide: Side = target.side ?? 'solid';
    const keepSrcIdx = ctx.pushNode({ kind: 'translate', parent: { node: origNodeIdx, side: origSide }, offset: [0, 0, 0] });
    target.nodeIdx = keepSrcIdx;
    target.side = 'solid';
    transferDecalHost(localBodies, scope, [targetId], targetId, keepSrcIdx, false);
    const mirrorIdx = ctx.pushNode({
      kind: 'mirror',
      parent: { node: origNodeIdx, side: origSide },
      plane: mirrorPlane,
      keep: false,
    });
    const finalIdx = ctx.applyTransforms(mirrorIdx, rot, at, 'solid');
    localBodies.set(id, {
      nodeIdx: finalIdx,
      rootIdx: target.rootIdx,
      side: 'solid',
      color: look.color,
      material: look.material,
      ...(target.shellThickness !== undefined ? { shellThickness: target.shellThickness } : {}),
    });
    return true;
  }
  const mirrorIdx = ctx.pushNode({
    kind: 'mirror',
    parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
    plane: mirrorPlane,
    keep,
  });
  target.consumed = true;
  const finalIdx = ctx.applyTransforms(mirrorIdx, rot, at);
  localBodies.set(id, {
    nodeIdx: finalIdx,
    rootIdx: target.rootIdx,
    color: look.color,
    material: look.material,
    ...(target.shellThickness !== undefined ? { shellThickness: target.shellThickness } : {}),
  });
  transferDecalHost(localBodies, scope, [targetId], id, finalIdx, true);
  return true;
}
