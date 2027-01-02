import type { Dim, ModelNode } from '@barocss/cad-model/doc';

function numDimLocal(d: Dim | undefined, params: Record<string, number> | undefined): number {
  if (typeof d === 'number') return d;
  if (d && typeof d === 'object' && 'parameter' in d && params) {
    return params[d.parameter] ?? 0;
  }
  return 0;
}

function isZeroOffset(offset: readonly [Dim, Dim, Dim], params: Record<string, number> | undefined): boolean {
  return (
    Math.abs(numDimLocal(offset[0], params)) < 1e-6 &&
    Math.abs(numDimLocal(offset[1], params)) < 1e-6 &&
    Math.abs(numDimLocal(offset[2], params)) < 1e-6
  );
}

/**
 * Finds the preserved-original zero-translate branch when `parentNodeIdx` is shared
 * with a `mirror(..., keep: false)` sibling (#6724).
 */
export function findKeptMirrorOriginalNode(
  nodes: readonly ModelNode[],
  consumers: ReadonlyMap<number, readonly number[]>,
  params: Record<string, number> | undefined,
  parentNodeIdx: number,
  side: string,
): number | undefined {
  const cons = consumers.get(parentNodeIdx);
  if (!cons || cons.length < 2) return undefined;
  let hasReflectedMirror = false;
  let keepBranchIdx: number | undefined;
  for (const cIdx of cons) {
    const cn = nodes[cIdx];
    if (!cn) continue;
    if (cn.kind === 'mirror' && cn.keep === false && cn.parent.node === parentNodeIdx && cn.parent.side === side) {
      hasReflectedMirror = true;
    } else if (
      cn.kind === 'translate' &&
      cn.parent.node === parentNodeIdx &&
      cn.parent.side === side &&
      isZeroOffset(cn.offset, params)
    ) {
      keepBranchIdx = cIdx;
    }
  }
  return hasReflectedMirror ? keepBranchIdx : undefined;
}

export function findKeptMirrorOriginalTerminalNode(
  nodes: readonly ModelNode[],
  consumers: ReadonlyMap<number, readonly number[]>,
  params: Record<string, number> | undefined,
  startIdx: number,
): number | undefined {
  let cur = startIdx;
  let found: number | undefined;
  const seen = new Set<number>();
  while (!seen.has(cur)) {
    seen.add(cur);
    const next = findKeptMirrorOriginalNode(nodes, consumers, params, cur, 'solid');
    if (next === undefined) break;
    found = next;
    cur = next;
  }
  return found;
}

export function computeChainedSeparatePartCount(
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

