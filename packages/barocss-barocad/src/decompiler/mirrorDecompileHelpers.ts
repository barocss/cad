import { bodyKey, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import {
  mirrorPlanesEqual,
  resolveDecompiledMirrorAcrossArg,
  type MirrorPlaneSpec,
} from './fixedPointDatumHelpers.js';
import {
  fmtNum,
  transformSuffix,
  vec3Near,
  type DecompileTransformContext,
} from './transformFolding.js';

function computeChainedSeparatePartCount(
  nodes: readonly ModelNode[],
  startIdx: number,
  depth = 0,
): number | null {
  if (depth > 32 || startIdx < 0 || startIdx >= nodes.length) return null;
  let cur = startIdx;
  const seen = new Set<number>();
  while (cur >= 0 && cur < nodes.length) {
    if (seen.has(cur)) return null;
    seen.add(cur);
    const n = nodes[cur];
    if (!n) return null;
    if (n.kind === 'translate' || n.kind === 'rotate') {
      if (n.parent.side !== 'solid') return 1;
      cur = n.parent.node;
      continue;
    }
    if (n.kind === 'frame') {
      return n.segments.length;
    }
    if ((n.kind === 'linear-pattern' || n.kind === 'circular-pattern') && n.result === 'separate') {
      const base = n.parent.side === 'solid' ? computeChainedSeparatePartCount(nodes, n.parent.node, depth + 1) : 1;
      return base === null ? null : base * n.count;
    }
    if (n.kind === 'curve-body-pattern' && n.result === 'separate') {
      const own = n.spacingMode === 'count' && typeof n.count === 'number'
        ? n.count
        : n.spacingMode === 'ratios' && Array.isArray(n.ratios)
          ? n.ratios.length
          : null;
      if (own === null) return null;
      const base = n.parent.side === 'solid' ? computeChainedSeparatePartCount(nodes, n.parent.node, depth + 1) : 1;
      return base === null ? null : base * own;
    }
    return 1;
  }
  return null;
}

function resolveMultiBodyBaseNode(nodes: readonly ModelNode[], startIdx: number): ModelNode | null {
  let cur = startIdx;
  const seen = new Set<number>();
  while (cur >= 0 && cur < nodes.length && !seen.has(cur)) {
    seen.add(cur);
    const n = nodes[cur];
    if (!n) return null;
    if ((n.kind === 'translate' || n.kind === 'rotate') && n.parent.side === 'solid') {
      cur = n.parent.node;
      continue;
    }
    return n;
  }
  return null;
}

export function tryFoldMirroredMultiBody(
  doc: StudioDoc,
  nodeIdx: number,
  node: Extract<ModelNode, { kind: 'mirror' }>,
  parentId: string,
  tf: DecompileTransformContext,
  lines: string[],
): boolean {
  const nodes = doc.nodes ?? [];
  const sideMatch = /^part(\d+)$/.exec(node.parent.side);
  if (!sideMatch || node.keep !== false) return false;
  if (sideMatch[1] !== '0') return tf.folded.has(nodeIdx);
  const baseNode = resolveMultiBodyBaseNode(nodes, node.parent.node);
  const isMultiBodyBase = Boolean(
    baseNode &&
    (baseNode.kind === 'frame' ||
      ((baseNode.kind === 'linear-pattern' || baseNode.kind === 'circular-pattern' || baseNode.kind === 'curve-body-pattern') &&
        baseNode.result === 'separate')),
  );
  if (!isMultiBodyBase) return false;
  let expectedCount: number;
  const chainedCount = computeChainedSeparatePartCount(nodes, node.parent.node);
  if (chainedCount !== null && chainedCount > 0) {
    expectedCount = chainedCount;
  } else {
    expectedCount = 0;
    while (
      nodes.some((cand) =>
        cand && cand.kind === 'mirror' &&
        cand.parent.node === node.parent.node &&
        cand.parent.side === `part${expectedCount}` &&
        mirrorPlanesEqual(cand.plane as MirrorPlaneSpec, node.plane as MirrorPlaneSpec) &&
        cand.keep === false,
      )
    ) {
      expectedCount++;
    }
    if (expectedCount === 0) return false;
  }
  const origNodeIdx = tf.mirroredCloneOrigin.get(node.parent.node);
  if (origNodeIdx !== undefined) {
    const origTermIdx = tf.peekTransformChain(origNodeIdx).terminalIdx;
    let liveCount = 0;
    while (doc.bodies?.[bodyKey({ node: origTermIdx, side: `part${liveCount}` }, nodes)]) liveCount++;
    if (liveCount !== expectedCount) return false;
  }
  const firstChain = tf.peekTransformChain(nodeIdx);
  const firstSuffix = tf.appearanceSuffixFor(firstChain.terminalIdx);
  const matched: { idx: number; terminalIdx: number }[] = [];
  for (let k = 0; k < expectedCount; k++) {
    const side = `part${k}`;
    const sibIdx = nodes.findIndex((cand) =>
      cand && cand.kind === 'mirror' &&
      cand.parent.node === node.parent.node &&
      cand.parent.side === side &&
      mirrorPlanesEqual(cand.plane as MirrorPlaneSpec, node.plane as MirrorPlaneSpec) &&
      cand.keep === false,
    );
    if (sibIdx < 0) return false;
    const ch = tf.peekTransformChain(sibIdx);
    if (!vec3Near(ch.rot, firstChain.rot) || !vec3Near(ch.at, firstChain.at)) return false;
    if (tf.appearanceSuffixFor(ch.terminalIdx) !== firstSuffix) return false;
    matched.push({ idx: sibIdx, terminalIdx: ch.terminalIdx });
  }
  const firstMeta = doc.bodies?.[bodyKey({ node: firstChain.terminalIdx, side: 'solid' }, nodes)];
  const baseName = firstMeta?.name?.endsWith('_1') ? firstMeta.name.slice(0, -2) : undefined;
  const outId = baseName && /^[A-Za-z_][A-Za-z0-9_]*$/.test(baseName)
    ? baseName
    : tf.lookSuffixFor(firstChain.terminalIdx).id.replace(/_1$/, '');
  const hasKeptOriginal = tf.mirroredCloneOrigin.has(node.parent.node) ||
    Boolean(doc.bodies?.[bodyKey({ node: tf.peekTransformChain(node.parent.node).terminalIdx, side: 'part0' }, nodes)]);
  for (const m of matched) {
    tf.foldTransformChain(m.idx);
    tf.folded.add(m.idx);
    tf.bodyIdOfNode.set(m.idx, outId);
    tf.bodyIdOfNode.set(m.terminalIdx, outId);
  }
  const keepArg = hasKeptOriginal ? ' keep=true' : ' keep=false';
  const acrossArg = resolveDecompiledMirrorAcrossArg(doc, node, fmtNum);
  lines.push(`mirror ${outId} from ${parentId} across ${acrossArg}${keepArg}${transformSuffix(firstChain.rot, firstChain.at)}${firstSuffix}`);
  return true;
}

export function emitDecompiledMirrorNode(
  doc: StudioDoc,
  nodeIdx: number,
  node: Extract<ModelNode, { kind: 'mirror' }>,
  refId: (ref: { readonly node: number; readonly side?: string }) => string | undefined,
  tf: DecompileTransformContext,
  lines: string[],
): void {
  const originIdx = tf.mirroredCloneOrigin.get(node.parent.node);
  const refForLookup = originIdx !== undefined ? { node: originIdx, side: node.parent.side } : node.parent;
  const parentId = refId(refForLookup);
  if (!parentId) return;
  if (tryFoldMirroredMultiBody(doc, nodeIdx, node, parentId, tf, lines)) return;
  const preserveParent = tf.needsPreserveParent(refForLookup.node, nodeIdx, refForLookup.side ?? 'solid');
  const { terminalIdx, rot, at } = tf.foldTransformChain(nodeIdx);
  const { id, suffix } = tf.lookSuffixFor(terminalIdx);
  tf.bodyIdOfNode.set(nodeIdx, id);
  tf.bodyIdOfNode.set(terminalIdx, id);
  const plane = resolveDecompiledMirrorAcrossArg(doc, node, fmtNum);
  if (node.keep === false) {
    const keepArg = preserveParent ? ' keep=true' : ' keep=false';
    lines.push(`mirror ${id} from ${parentId} across ${plane}${keepArg}${transformSuffix(rot, at)}${suffix}`);
    return;
  }
  const effParent = preserveParent
    ? tf.consumeOrCloneRef(refForLookup, parentId, nodeIdx, lines)
    : parentId;
  lines.push(`mirror ${id} from ${effParent} across ${plane}${transformSuffix(rot, at)}${suffix}`);
}
