import { bodyKey, type BodyRef, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { formatCurveSpec3D } from '../compiler/sculptingHelpers.js';
import { resolveSemanticCurvedOrFilletFaces } from '../compiler/semanticRefHelpers.js';
import { evaluateNodeParentBodyCached } from '../compiler/sliceEvalCache.js';
import { emitSketchPrimitiveLines } from './sketchAndLoopDetectors.js';
import { SHELL_DIR_NAMES, composeEulerWithAxisRot, dot3, fmtNum, fmtVec3, isZeroVec3, numDim, rotateVec3, transformSuffix } from './transformFolding.js';
import { formatSketchPlaneHeader } from './featurePatternPlaneEmitter.js';

interface DirectShapingDecompileContext {
  readonly doc: StudioDoc;
  readonly nodes?: readonly ModelNode[];
  readonly params: Readonly<Record<string, number>>;
  readonly folded: Set<number>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly planeNameOfNode?: Map<number, string>;
  readonly sketchIdOfNode?: Map<number, string>;
  readonly nextSketchId?: () => string;
  readonly splitSideIds: Map<string, string>;
  readonly lookSuffixFor: (idx: number) => { id: string; suffix: string };
  readonly appearanceSuffixFor: (idx: number, side?: 'solid' | 'negative' | 'positive' | `part${number}`) => string;
  readonly resolveBranchAlias: (parentIdx: number, nodeIdx: number, parentId: string) => { outId: string; asArg: string };
  readonly consumeOrCloneRef: (ref: { readonly node: number; readonly side?: string }, origId: string, consumerIdx: number, lines: string[]) => string;
  readonly emitTrailingTransformIfNeeded: (parentId: string, idx: number, lines: string[], side?: 'solid' | 'negative' | 'positive') => void;
}

function findTerminalSideKey(doc: StudioDoc, splitIdx: number, side: 'negative' | 'positive'): string {
  const nodes = doc.nodes ?? [];
  let curNode = splitIdx;
  let curSide: 'solid' | 'negative' | 'positive' = side;
  const visited = new Set<number>();
  while (!visited.has(curNode)) {
    visited.add(curNode);
    const key = bodyKey({ node: curNode, side: curSide }, nodes);
    if (doc.bodies?.[key]?.name) return key;
    const nexts: number[] = [];
    for (let k = 0; k < nodes.length; k++) {
      const n = nodes[k];
      if (!n || !('parent' in n) || !n.parent) continue;
      if (n.parent.node === curNode && (n.parent.side ?? 'solid') === curSide) {
        if (n.kind === 'fillet' || n.kind === 'chamfer' || n.kind === 'shell' || n.kind === 'shell-walls' || n.kind === 'hole'
          || n.kind === 'draft' || n.kind === 'offset-face' || n.kind === 'delete-face' || n.kind === 'defeature'
          || n.kind === 'split-line' || n.kind === 'translate' || n.kind === 'rotate' || n.kind === 'scale') {
          nexts.push(k);
        }
      }
    }
    if (nexts.length !== 1) break;
    curNode = nexts[0];
    curSide = 'solid';
  }
  return bodyKey({ node: curNode, side: curSide }, nodes);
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
  const parentBody = evaluateNodeParentBodyCached(doc, parentRef as BodyRef);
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
 * Emits BaroCAD direct-shaping statements for native `@barocss/cad-model` direct-shaping nodes
 * (`split`, `offset-face`, `delete-face`).
 */
function resolveSemanticKeepFaceToken(
  doc: StudioDoc,
  parentRef: { readonly node: number; readonly side: string },
  faceName: string,
): string {
  const planar = semanticFaceToken(doc, parentRef as { node: number; side: string }, faceName);
  if (planar) return planar;
  const parentBody = evaluateNodeParentBodyCached(doc, parentRef as BodyRef);
  if (parentBody) {
    const face = parentBody.mesh.faces.find((f) => f.name === faceName || f.name?.replace(/#\d+$/, '') === faceName);
    if (face?.name && face.kind === 'curved') {
      for (const cand of ['curved', 'outer', 'inner', 'fillet'] as const) {
        try {
          const res = resolveSemanticCurvedOrFilletFaces(parentBody, cand, '', 'defeature');
          if (res.matched && res.names[0] === face.name) return cand;
        } catch {
          // try next semantic candidate
        }
      }
    }
  }
  return JSON.stringify(faceName);
}

function formatSplitLineFaceArg(
  doc: StudioDoc,
  parentRef: { readonly node: number; readonly side: string },
  faces: readonly string[],
): string {
  const parentBody = evaluateNodeParentBodyCached(doc, parentRef as BodyRef);
  const faceSet = new Set(faces);
  const tokens: string[] = [];
  const consumedNative = new Set<string>();
  if (parentBody) {
    for (const mf of parentBody.mesh.faces) {
      if (!mf.name || mf.kind !== 'curved') continue;
      const nativeNames = mf.brepFaceNames?.length
        ? mf.brepFaceNames
        : mf.nativeFaces?.length
          ? mf.nativeFaces.map((nf) => nf.name?.replace(/#\d+$/, '')).filter((n): n is string => Boolean(n))
          : [];
      if (nativeNames.length > 0 && nativeNames.every((n) => faceSet.has(n))) {
        const tok = resolveSemanticKeepFaceToken(doc, parentRef, mf.name);
        if (!tok.startsWith('"')) {
          if (!tokens.includes(tok)) tokens.push(tok);
          for (const n of nativeNames) consumedNative.add(n);
        }
      }
    }
  }
  for (const f of faces) {
    if (consumedNative.has(f)) continue;
    const tok = resolveSemanticKeepFaceToken(doc, parentRef, f);
    if (!tokens.includes(tok)) tokens.push(tok);
  }
  return tokens.length === 1 ? `face=${tokens[0]}` : `faces=[${tokens.join(', ')}]`;
}

function ensureDirectShapingSketchEmitted(
  skIdx: number,
  ctx: DirectShapingDecompileContext,
  lines: string[],
): string | null {
  if (!ctx.sketchIdOfNode || !ctx.nextSketchId || !ctx.planeNameOfNode) return null;
  const existing = ctx.sketchIdOfNode.get(skIdx);
  if (existing) return existing;
  const nodes = ctx.nodes ?? ctx.doc.nodes ?? [];
  const skNode = nodes[skIdx];
  if (!skNode || skNode.kind !== 'sketch') return null;
  const skId = ctx.nextSketchId();
  lines.push(formatSketchPlaneHeader(skId, skNode, ctx.planeNameOfNode));
  lines.push(...emitSketchPrimitiveLines(skNode, ctx.params));
  ctx.sketchIdOfNode.set(skIdx, skId);
  return skId;
}

function formatDefeatureFilter(
  key: string,
  val: boolean | { maxDiameter?: number; maxRadius?: number; maxWidth?: number; maxDepth?: number } | undefined,
): string | undefined {
  if (val === undefined) return undefined;
  if (typeof val === 'boolean') return `${key}=${val ? 'true' : 'false'}`;
  const lim = val.maxDiameter ?? val.maxRadius ?? val.maxWidth ?? val.maxDepth;
  return lim !== undefined ? `${key}=${fmtNum(lim)}` : `${key}=true`;
}

export function tryDecompileDirectShapingNode(
  node: ModelNode,
  i: number,
  ctx: DirectShapingDecompileContext,
  lines: string[],
): boolean {
  const { doc, params, folded, bodyIdOfNode, splitSideIds, lookSuffixFor, appearanceSuffixFor, resolveBranchAlias, emitTrailingTransformIfNeeded } = ctx;
  const resolveParent = (ref: { readonly node: number; readonly side?: string }): string | undefined =>
    (ref.side ? splitSideIds.get(`${ref.node}:${ref.side}`) : undefined) ?? bodyIdOfNode.get(ref.node);

  if (node.kind === 'split' && !node.toolSketch && !node.toolSurface) {
    const parentId = resolveParent(node.parent);
    if (!parentId) return false;
    const at = numDim(node.at, params, 0);
    const keep = node.outputSide ?? 'both';
    const fmtSplitPrecise = (n: number): string => {
      if (!Number.isFinite(n) || Math.abs(n) < 1e-12) return '0';
      const rounded = Number(n.toPrecision(15));
      return Object.is(rounded, -0) ? '0' : String(rounded);
    };
    const planeArg = node.normal
      ? `normal=[${fmtSplitPrecise(node.normal[0])}, ${fmtSplitPrecise(node.normal[1])}, ${fmtSplitPrecise(node.normal[2])}]`
      : node.axis === 'z'
        ? 'plane=xy'
        : node.axis === 'y'
          ? 'plane=xz'
          : 'plane=yz';
    const atArg = Math.abs(at) > 1e-6 ? ` at=${node.normal ? fmtSplitPrecise(at) : fmtNum(at)}` : '';
    if (keep === 'both') {
      const negChain = foldSplitSideChain(doc, i, 'negative', params, folded);
      const posChain = foldSplitSideChain(doc, i, 'positive', params, folded);
      const negKey = negChain
        ? bodyKey({ node: negChain.terminalIdx, side: 'solid' }, doc.nodes)
        : findTerminalSideKey(doc, i, 'negative');
      const posKey = posChain
        ? bodyKey({ node: posChain.terminalIdx, side: 'solid' }, doc.nodes)
        : findTerminalSideKey(doc, i, 'positive');
      const sanitizeId = (raw: string | undefined): string | undefined => {
        if (!raw) return undefined;
        const clean = raw.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
        return clean || undefined;
      };
      const negSan = sanitizeId(doc.bodies?.[negKey]?.name);
      const posSan = sanitizeId(doc.bodies?.[posKey]?.name);
      const negBase = negSan?.endsWith('_neg') ? negSan.slice(0, -4) : undefined;
      const posBase = posSan?.endsWith('_pos') ? posSan.slice(0, -4) : undefined;
      let negId: string;
      let posId: string;
      let asArg: string;
      if (posSan && negSan && posSan !== negSan && (!negBase || !posBase || negBase !== posBase)) {
        posId = posSan;
        negId = negSan;
        asArg = ` as [${posId}, ${negId}]`;
      } else {
        const baseId = negBase ?? posBase ?? parentId;
        asArg = baseId !== parentId ? ` as ${baseId}` : '';
        negId = `${baseId}_neg`;
        posId = `${baseId}_pos`;
      }
      lines.push(`split ${parentId} ${planeArg}${atArg} keep=both${asArg}`);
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
      splitSideIds.set(`${i}:positive`, posId);
      splitSideIds.set(`${i}:negative`, negId);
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
    const parentId = resolveParent(node.parent);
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
    const parentId = resolveParent(node.parent);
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
    const parentId = resolveParent(node.parent);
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

  if (node.kind === 'scale') {
    const parentId = resolveParent(node.parent);
    if (!parentId) return false;
    const { outId } = resolveBranchAlias(node.parent.node, i, parentId);
    const effParent = ctx.consumeOrCloneRef(node.parent, parentId, i, lines);
    const effAsArg = outId !== effParent ? ` as ${outId}` : '';
    const hasAxis = node.scaleX !== undefined || node.scaleY !== undefined || node.scaleZ !== undefined;
    const parts: string[] = [];
    if (!hasAxis || Math.abs(node.factor - 1) > 1e-9) parts.push(`factor=${fmtNum(node.factor)}`);
    if (node.scaleX !== undefined) parts.push(`x=${fmtNum(node.scaleX)}`);
    if (node.scaleY !== undefined) parts.push(`y=${fmtNum(node.scaleY)}`);
    if (node.scaleZ !== undefined) parts.push(`z=${fmtNum(node.scaleZ)}`);
    if (node.pivot) {
      const pv: [number, number, number] = [
        numDim(node.pivot[0], params),
        numDim(node.pivot[1], params),
        numDim(node.pivot[2], params),
      ];
      if (!isZeroVec3(pv)) parts.push(`pivot=${fmtVec3(pv)}`);
    }
    lines.push(`scale ${effParent} ${parts.join(' ')}${effAsArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'defeature') {
    const hasEnabled = [
      node.removeHoles,
      node.removeFillets,
      node.removeChamfers,
      node.removePockets,
      node.removeBosses,
    ].some((v) => v !== undefined && v !== false);
    if (!hasEnabled) return false;
    const parentId = resolveParent(node.parent);
    if (!parentId) return false;
    const { outId } = resolveBranchAlias(node.parent.node, i, parentId);
    const effParent = ctx.consumeOrCloneRef(node.parent, parentId, i, lines);
    const effAsArg = outId !== effParent ? ` as ${outId}` : '';
    const parts: string[] = [];
    for (const [key, val] of [
      ['holes', node.removeHoles],
      ['fillets', node.removeFillets],
      ['chamfers', node.removeChamfers],
      ['pockets', node.removePockets],
      ['bosses', node.removeBosses],
    ] as const) {
      const f = formatDefeatureFilter(key, val);
      if (f) parts.push(f);
    }
    if (node.keepFaces?.length) {
      parts.push(`keep_faces=[${node.keepFaces.map((f) => resolveSemanticKeepFaceToken(doc, node.parent, f)).join(', ')}]`);
    }
    lines.push(`defeature ${effParent} ${parts.join(' ')}${effAsArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'split-line') {
    if (!node.faces?.length) return false;
    const parentId = resolveParent(node.parent);
    if (!parentId) return false;
    let skArg = '';
    if (node.mode === 'projection') {
      if (node.sketch === undefined) return false;
      const skId = ensureDirectShapingSketchEmitted(node.sketch, ctx, lines);
      if (!skId) return false;
      skArg = `sketch=${skId}`;
    }
    const { outId } = resolveBranchAlias(node.parent.node, i, parentId);
    const effParent = ctx.consumeOrCloneRef(node.parent, parentId, i, lines);
    const effAsArg = outId !== effParent ? ` as ${outId}` : '';
    const faceArg = formatSplitLineFaceArg(doc, node.parent, node.faces);
    const parts = [`split_line ${effParent}`, faceArg, `mode=${node.mode}`];
    if (node.mode === 'intersection') {
      parts.push(`axis=${node.planeAxis ?? 'x'}`);
      const off = numDim(node.planeOffset, params, 0);
      if (Math.abs(off) > 1e-9) parts.push(`offset=${fmtNum(off)}`);
    } else if (node.mode === 'silhouette') {
      parts.push(`pull=${node.pullAxis ?? 'z'}`);
    } else {
      parts.push(skArg);
      if (node.pullAxis) parts.push(`pull=${node.pullAxis}`);
    }
    lines.push(`${parts.join(' ')}${effAsArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  return false;
}
