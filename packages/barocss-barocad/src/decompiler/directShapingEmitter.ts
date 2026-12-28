import { bodyKey, prefixDoc, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { formatCurveSpec3D } from '../compiler/sculptingHelpers.js';
import { evaluateBarocadDocCached } from '../compiler/sliceEvalCache.js';
import { SHELL_DIR_NAMES, composeEulerWithAxisRot, dot3, fmtNum, fmtVec3, isZeroVec3, numDim, rotateVec3, transformSuffix } from './transformFolding.js';

interface DirectShapingDecompileContext {
  readonly doc: StudioDoc;
  readonly params: Readonly<Record<string, number>>;
  readonly folded: Set<number>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly lookSuffixFor: (idx: number) => { id: string; suffix: string };
  readonly appearanceSuffixFor: (idx: number, side?: 'solid' | 'negative' | 'positive' | `part${number}`) => string;
  readonly resolveBranchAlias: (parentIdx: number, nodeIdx: number, parentId: string) => { outId: string; asArg: string };
  readonly emitTrailingTransformIfNeeded: (parentId: string, idx: number, lines: string[], side?: 'solid' | 'negative' | 'positive') => void;
}

function foldSplitSideChain(
  doc: StudioDoc,
  splitIdx: number,
  side: 'negative' | 'positive',
  params: Readonly<Record<string, number>>,
  folded: Set<number>,
): { terminalIdx: number; rot: [number, number, number]; at: [number, number, number] } | null {
  const nodes = doc.nodes ?? [];
  const firstIdx = nodes.findIndex((n) => {
    if (!n || (n.kind !== 'translate' && (n.kind !== 'rotate' || Boolean(n.axisVector)))) return false;
    return n.parent.node === splitIdx && n.parent.side === side;
  });
  if (firstIdx < 0) return null;
  let cur = firstIdx;
  let rot: [number, number, number] = [0, 0, 0];
  let at: [number, number, number] = [0, 0, 0];
  const stepChain = (nodeIdx: number): void => {
    const n = nodes[nodeIdx];
    if (!n) return;
    if (n.kind === 'translate') {
      at = [at[0] + numDim(n.offset[0], params), at[1] + numDim(n.offset[1], params), at[2] + numDim(n.offset[2], params)];
      folded.add(nodeIdx);
    } else if (n.kind === 'rotate' && !n.axisVector) {
      const pivot: [number, number, number] = n.pivot
        ? [numDim(n.pivot[0], params), numDim(n.pivot[1], params), numDim(n.pivot[2], params)]
        : [0, 0, 0];
      if (isZeroVec3(pivot)) {
        if (!isZeroVec3(at)) at = rotateVec3(at, n.axis, n.angle);
      } else {
        const s: [number, number, number] = [at[0] - pivot[0], at[1] - pivot[1], at[2] - pivot[2]];
        const rs = rotateVec3(s, n.axis, n.angle);
        at = [rs[0] + pivot[0], rs[1] + pivot[1], rs[2] + pivot[2]];
      }
      rot = composeEulerWithAxisRot(rot, n.axis, n.angle);
      folded.add(nodeIdx);
    }
  };
  stepChain(cur);
  while (true) {
    const nexts: number[] = [];
    for (let k = 0; k < nodes.length; k++) {
      const cand = nodes[k];
      if (cand && (cand.kind === 'translate' || (cand.kind === 'rotate' && !cand.axisVector)) && cand.parent.node === cur && cand.parent.side === 'solid') {
        nexts.push(k);
      }
    }
    if (nexts.length !== 1) break;
    cur = nexts[0];
    stepChain(cur);
  }
  return { terminalIdx: cur, rot, at };
}

function semanticFaceToken(doc: StudioDoc, parentRef: { node: number; side: string }, faceName: string): string | null {
  const probeDoc = prefixDoc(doc, parentRef.node + 1);
  const probeEval = evaluateBarocadDocCached(probeDoc);
  if (!probeEval.ok) return null;
  const parentKey = bodyKey(parentRef as { node: number; side: 'solid' }, probeDoc.nodes);
  const parentBody = probeEval.bodies.find((b) => b.key === parentKey);
  if (!parentBody) return null;
  const face = parentBody.mesh.faces.find((f) => f.name === faceName || f.name?.replace(/#\d+$/, '') === faceName);
  if (!face?.normal || !face.centroid || face.exact?.kind !== 'plane') return null;
  for (const [dirName, dirVec] of SHELL_DIR_NAMES) {
    if (dot3(face.normal, dirVec) <= 0.85) continue;
    let bestName: string | undefined;
    let bestProj = -Infinity;
    for (const cand of parentBody.mesh.faces) {
      if (!cand.name || !cand.normal || !cand.centroid) continue;
      if (dot3(cand.normal, dirVec) > 0.85) {
        const proj = dot3(cand.centroid, dirVec);
        if (proj > bestProj) {
          bestProj = proj;
          bestName = cand.name;
        }
      }
    }
    if (bestName === face.name) return dirName;
  }
  return null;
}

/**
 * Emits BaroCAD Wave-6C-2 statements for native `@barocss/cad-model` direct-shaping nodes
 * (`split`, `offset-face`, `delete-face`).
 */
export function tryDecompileDirectShapingNode(
  node: ModelNode,
  i: number,
  ctx: DirectShapingDecompileContext,
  lines: string[],
): boolean {
  const { doc, params, folded, bodyIdOfNode, lookSuffixFor, appearanceSuffixFor, resolveBranchAlias, emitTrailingTransformIfNeeded } = ctx;

  if (node.kind === 'split' && !node.toolSketch && !node.toolSurface) {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const at = numDim(node.at, params, 0);
    const keep = node.outputSide ?? 'both';
    const planeArg = node.normal
      ? `normal=${fmtVec3(node.normal)}`
      : node.axis === 'z'
        ? 'plane=xy'
        : node.axis === 'y'
          ? 'plane=xz'
          : 'plane=yz';
    const atArg = Math.abs(at) > 1e-6 ? ` at=${fmtNum(at)}` : '';
    if (keep === 'both') {
      const negChain = foldSplitSideChain(doc, i, 'negative', params, folded);
      const posChain = foldSplitSideChain(doc, i, 'positive', params, folded);
      const negKey = negChain
        ? bodyKey({ node: negChain.terminalIdx, side: 'solid' }, doc.nodes)
        : bodyKey({ node: i, side: 'negative' }, doc.nodes);
      const negName = doc.bodies?.[negKey]?.name;
      const rawBase = negName?.endsWith('_neg') ? negName.slice(0, -4) : parentId;
      const baseId = rawBase.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || parentId;
      const asArg = baseId !== parentId ? ` as ${baseId}` : '';
      lines.push(`split ${parentId} ${planeArg}${atArg} keep=both${asArg}`);
      const negId = `${baseId}_neg`;
      const posId = `${baseId}_pos`;
      if (negChain) {
        bodyIdOfNode.set(negChain.terminalIdx, negId);
        const tSuffix = transformSuffix(negChain.rot, negChain.at);
        const aSuffix = appearanceSuffixFor(negChain.terminalIdx);
        if (tSuffix || aSuffix) lines.push(`transform ${negId}${tSuffix}${aSuffix}`);
      } else {
        const aSuffix = appearanceSuffixFor(i, 'negative');
        if (aSuffix) lines.push(`transform ${negId}${aSuffix}`);
      }
      if (posChain) {
        bodyIdOfNode.set(posChain.terminalIdx, posId);
        const tSuffix = transformSuffix(posChain.rot, posChain.at);
        const aSuffix = appearanceSuffixFor(posChain.terminalIdx);
        if (tSuffix || aSuffix) lines.push(`transform ${posId}${tSuffix}${aSuffix}`);
      } else {
        const aSuffix = appearanceSuffixFor(i, 'positive');
        if (aSuffix) lines.push(`transform ${posId}${aSuffix}`);
      }
      bodyIdOfNode.set(i, posId);
      return true;
    }
    const sideKey = bodyKey({ node: i, side: keep }, doc.nodes);
    const sideName = doc.bodies?.[sideKey]?.name;
    const sanitizedSideName = sideName
      ? sideName.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '')
      : undefined;
    const outId = sanitizedSideName || resolveBranchAlias(node.parent.node, i, parentId).outId;
    const asArg = outId !== parentId ? ` as ${outId}` : '';
    lines.push(`split ${parentId} ${planeArg}${atArg} keep=${keep}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines, keep);
    void lookSuffixFor;
    return true;
  }

  if (node.kind === 'offset-face' && !node.target && typeof node.distance === 'number') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const faceName = node.faces[0];
    const semantic = semanticFaceToken(doc, node.parent, faceName);
    const faceArg = semantic ? `face=${semantic}` : `face=${JSON.stringify(faceName)}`;
    lines.push(`offset_face ${parentId} ${faceArg} d=${fmtNum(node.distance)}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'delete-face') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const faceArg = node.faces.length === 1
      ? `face=${JSON.stringify(node.faces[0])}`
      : `faces=[${node.faces.map((f) => JSON.stringify(f)).join(', ')}]`;
    const extra = [
      node.generalized ? 'generalized=true' : '',
      node.expandCoaxial ? 'expand_coaxial=true' : '',
    ].filter(Boolean).join(' ');
    lines.push(`delete_face ${parentId} ${faceArg}${extra ? ` ${extra}` : ''}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'project-curve') {
    const usedBySplitFace = (doc.nodes ?? []).some((cand) => cand?.kind === 'split-face' && cand.curveNode === i);
    if (usedBySplitFace) {
      folded.add(i);
      return true;
    }
    return false;
  }

  if (node.kind === 'split-face') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    let srcArg = '';
    if (node.pull) {
      srcArg = `pull=${fmtVec3(node.pull)}`;
    } else if (node.curveNode !== undefined) {
      const proj = doc.nodes?.[node.curveNode];
      if (!proj || proj.kind !== 'project-curve' || !proj.curves || proj.curves.length !== 1) return false;
      const dirArg = proj.direction ? ` dir=${fmtVec3(proj.direction)}` : '';
      srcArg = `curve=${formatCurveSpec3D(proj.curves[0])}${dirArg}`;
    } else if (node.curves?.length) {
      srcArg = `curves=[${node.curves.map((c) => formatCurveSpec3D(c)).join(', ')}]`;
    } else {
      return false;
    }
    const namesArg = node.names?.length
      ? ` names=[${node.names.map((nm) => JSON.stringify(nm)).join(', ')}]`
      : '';
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    lines.push(`split_face ${parentId} face=${JSON.stringify(node.face)} ${srcArg}${namesArg}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  return false;
}
