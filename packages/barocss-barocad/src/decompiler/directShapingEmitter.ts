import { bodyKey, prefixDoc, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateBarocadDocCached } from '../compiler/sliceEvalCache.js';
import { SHELL_DIR_NAMES, dot3, fmtNum, fmtVec3, numDim } from './transformFolding.js';

interface DirectShapingDecompileContext {
  readonly doc: StudioDoc;
  readonly params: Readonly<Record<string, number>>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly lookSuffixFor: (idx: number) => { id: string; suffix: string };
  readonly resolveBranchAlias: (parentIdx: number, nodeIdx: number, parentId: string) => { outId: string; asArg: string };
  readonly emitTrailingTransformIfNeeded: (parentId: string, idx: number, lines: string[]) => void;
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
  const { doc, params, bodyIdOfNode, lookSuffixFor, resolveBranchAlias, emitTrailingTransformIfNeeded } = ctx;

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
      const negKey = bodyKey({ node: i, side: 'negative' }, doc.nodes);
      const negName = doc.bodies?.[negKey]?.name;
      const baseId = negName?.endsWith('_neg') ? negName.slice(0, -4) : parentId;
      const asArg = baseId !== parentId ? ` as ${baseId}` : '';
      lines.push(`split ${parentId} ${planeArg}${atArg} keep=both${asArg}`);
      bodyIdOfNode.set(i, `${baseId}_pos`);
      return true;
    }
    const sideKey = bodyKey({ node: i, side: keep }, doc.nodes);
    const sideName = doc.bodies?.[sideKey]?.name;
    const outId = sideName ? sideName : resolveBranchAlias(node.parent.node, i, parentId).outId;
    const asArg = outId !== parentId ? ` as ${outId}` : '';
    lines.push(`split ${parentId} ${planeArg}${atArg} keep=${keep}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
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

  return false;
}
