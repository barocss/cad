import { bodyKey, prefixDoc, type Dim, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateBarocadDocCached } from '../compiler/sliceEvalCache.js';
import { dot3, fmtNum, fmtVec3, numDim, transformSuffix } from './transformFolding.js';

export interface LinkageDecompileState {
  readonly emittedOringRows: Set<string>;
}

export function createLinkageDecompileState(): LinkageDecompileState {
  return { emittedOringRows: new Set<string>() };
}

interface LinkageDecompileContext {
  readonly doc: StudioDoc;
  readonly params: Readonly<Record<string, number>>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly foldTransformChain: (idx: number) => { terminalIdx: number; rot: [number, number, number]; at: [number, number, number] };
  readonly lookSuffixFor: (idx: number) => { id: string; suffix: string };
  readonly resolveBranchAlias: (parentIdx: number, nodeIdx: number, parentId: string) => { outId: string; asArg: string };
  readonly emitTrailingTransformIfNeeded: (parentId: string, idx: number, lines: string[]) => void;
  readonly linkageState: LinkageDecompileState;
}

function optDimArg(key: string, val: Dim | undefined, params: Readonly<Record<string, number>>): string {
  return val !== undefined ? `${key}=${fmtNum(numDim(val, params, 0))}` : '';
}

function placementSuffix(
  center: readonly [Dim, Dim] | undefined,
  from: Dim | undefined,
  rotation: number | undefined,
  rot: [number, number, number],
  at: [number, number, number],
  params: Readonly<Record<string, number>>,
): string {
  const baseAt: [number, number, number] = [
    (center ? numDim(center[0], params, 0) : 0) + at[0],
    (center ? numDim(center[1], params, 0) : 0) + at[1],
    (from !== undefined ? numDim(from, params, 0) : 0) + at[2],
  ];
  const baseRot: [number, number, number] = [rot[0], rot[1], (rotation ?? 0) + rot[2]];
  return transformSuffix(baseRot, baseAt);
}

function isUniqueOringFace(doc: StudioDoc, node: Extract<ModelNode, { kind: 'oring-gland' }>): boolean {
  const probeDoc = prefixDoc(doc, node.parent.node + 1);
  const probeEval = evaluateBarocadDocCached(probeDoc);
  if (!probeEval.ok) return false;
  const parentKey = bodyKey(node.parent, probeDoc.nodes);
  const parentBody = probeEval.bodies.find((b) => b.key === parentKey);
  if (!parentBody) return false;
  const baseName = node.face.replace(/#\d+$/, '');
  if (node.gland === 'face') {
    if (!node.center) return false;
    const c = node.center;
    const matching = parentBody.mesh.faces.filter((f) => {
      if (f.exact?.kind !== 'plane' || !f.name) return false;
      const pl = f.exact;
      return Math.abs(dot3([c[0] - pl.o[0], c[1] - pl.o[1], c[2] - pl.o[2]], pl.n)) <= 1e-4;
    });
    return matching.length === 1 && matching[0].name!.replace(/#\d+$/, '') === baseName;
  }
  const wantOut = node.gland === 'piston' ? 1 : -1;
  const bases = new Set<string>();
  for (const f of parentBody.mesh.faces) {
    if (f.exact?.kind === 'cylinder' && f.exact.out === wantOut && f.name) {
      bases.add(f.name.replace(/#\d+$/, ''));
    }
  }
  if (!bases.has(baseName)) return false;
  if (bases.size === 1) return true;
  if (node.gland === 'rod') {
    const namedBores = [...bases].filter((b) => /\.bore$/.test(b));
    return namedBores.length === 1 && namedBores[0] === baseName;
  }
  return false;
}

/**
 * Emits BaroCAD Wave-6C-1 statements for native `@barocss/cad-model` linkage & seal nodes
 * (`clevis-fork`, `rod-end`, `bellcrank`, `turnbuckle`, `oring-gland`).
 */
export function tryDecompileLinkageOrSealNode(
  node: ModelNode,
  i: number,
  ctx: LinkageDecompileContext,
  lines: string[],
): boolean {
  const { doc, params, bodyIdOfNode, foldTransformChain, lookSuffixFor, resolveBranchAlias, emitTrailingTransformIfNeeded, linkageState } = ctx;

  if (node.kind === 'clevis-fork') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `clevis_fork ${id}`,
      optDimArg('len', node.forkLength, params),
      optDimArg('w', node.forkWidth, params),
      optDimArg('h', node.forkHeight, params),
      optDimArg('slot_w', node.slotWidth, params),
      optDimArg('slot_d', node.slotDepth, params),
      optDimArg('pin_d', node.pinBoreDiameter, params),
      optDimArg('shank_d', node.shankDiameter, params),
      optDimArg('shank_len', node.shankLength, params),
      optDimArg('rod_d', node.rodBoreDiameter, params),
      optDimArg('rod_depth', node.rodBoreDepth, params),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${placementSuffix(node.center, node.from, node.rotation, rot, at, params)}${suffix}`);
    return true;
  }

  if (node.kind === 'rod-end') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `rod_end ${id}`,
      node.shankStyle && node.shankStyle !== 'male' ? `style=${node.shankStyle}` : '',
      optDimArg('bore', node.boreDiameter, params),
      optDimArg('ball_w', node.ballWidth, params),
      optDimArg('head_d', node.headDiameter, params),
      optDimArg('head_t', node.headThickness, params),
      optDimArg('len', node.centerToEnd, params),
      optDimArg('shank_d', node.shankDiameter, params),
      optDimArg('shank_bore', node.shankBoreDiameter, params),
      optDimArg('shank_depth', node.shankBoreDepth, params),
      optDimArg('wrench', node.wrenchFlat, params),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${placementSuffix(node.center, node.from, node.rotation, rot, at, params)}${suffix}`);
    return true;
  }

  if (node.kind === 'bellcrank') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `bellcrank ${id}`,
      node.armAngle !== undefined && Math.abs(node.armAngle - 90) > 1e-4 ? `angle=${fmtNum(node.armAngle)}` : '',
      optDimArg('arm1', node.arm1Length, params),
      optDimArg('arm2', node.arm2Length, params),
      optDimArg('t', node.thickness, params),
      optDimArg('pivot_od', node.pivotOuterDiameter, params),
      optDimArg('pivot_id', node.pivotBoreDiameter, params),
      optDimArg('end_od', node.endOuterDiameter, params),
      optDimArg('end_id', node.endBoreDiameter, params),
      optDimArg('hub_h', node.hubHeight, params),
      optDimArg('slot_len', node.slotLength, params),
      optDimArg('slot_w', node.slotWidth, params),
      optDimArg('kw_w', node.keywayWidth, params),
      optDimArg('kw_d', node.keywayDepth, params),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${placementSuffix(node.center, node.from, node.rotation, rot, at, params)}${suffix}`);
    return true;
  }

  if (node.kind === 'turnbuckle') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `turnbuckle ${id}`,
      node.style && node.style !== 'open-body' ? `style=${node.style}` : '',
      optDimArg('len', node.bodyLength, params),
      optDimArg('w', node.bodyWidth, params),
      optDimArg('h', node.bodyHeight, params),
      optDimArg('win_len', node.windowLength, params),
      optDimArg('win_w', node.windowWidth, params),
      optDimArg('boss_d', node.bossDiameter, params),
      optDimArg('boss_len', node.bossLength, params),
      optDimArg('bore', node.boreDiameter, params),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${placementSuffix(node.center, node.from, node.rotation, rot, at, params)}${suffix}`);
    return true;
  }

  if (node.kind === 'oring-gland') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const row = doc.orings?.rows.find((r) => r.id === node.ring);
    const q = (s: string) => JSON.stringify(s);
    let ringArgs = `ring=${q(node.ring)}`;
    if (row && !linkageState.emittedOringRows.has(row.id)) {
      linkageState.emittedOringRows.add(row.id);
      const extras = [
        row.dash ? `dash=${q(row.dash)}` : '',
        row.source ? `source=${q(row.source)}` : '',
      ].filter(Boolean).join(' ');
      ringArgs = `ring=${q(row.id)} ring_id=${fmtNum(row.insideDiameter)} ring_cs=${fmtNum(row.crossSection)}${extras ? ` ${extras}` : ''}`;
    }
    const faceArg = isUniqueOringFace(doc, node) ? '' : `face=${q(node.face)}`;
    const parts = [
      `oring_gland ${parentId} type=${node.gland}`,
      ringArgs,
      `d=${fmtNum(node.diameter)} w=${fmtNum(node.width)}`,
      node.at !== undefined ? `at=${fmtNum(node.at)}` : '',
      node.depth !== undefined ? `depth=${fmtNum(node.depth)}` : '',
      node.center ? `center=${fmtVec3(node.center)}` : '',
      node.seal !== undefined ? `seal=${fmtNum(node.seal)}` : '',
      node.sealClass ? `seal_class=${q(node.sealClass)}` : '',
      node.grooveClass ? `groove_class=${q(node.grooveClass)}` : '',
      faceArg,
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  return false;
}
