import type { ModelNode } from '@barocss/cad-model/doc';
import { formatCurveSpec3D } from '../compiler/sculptingHelpers.js';
import { fmtNum, fmtVec3, isZeroVec3, numDim, transformSuffix } from './transformFolding.js';

interface ClassASurfacingDecompileContext {
  readonly params: Readonly<Record<string, number>>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly foldTransformChain: (idx: number) => {
    terminalIdx: number;
    rot: [number, number, number];
    at: [number, number, number];
  };
  readonly lookSuffixFor: (idx: number) => { id: string; suffix: string };
  readonly resolveBranchAlias: (parentIdx: number, nodeIdx: number, parentId: string) => { outId: string; asArg: string };
  readonly emitTrailingTransformIfNeeded: (parentId: string, idx: number, lines: string[]) => void;
}

function fmtTrimPlaneArgs(origin: readonly [number, number, number], normal: readonly [number, number, number]): string {
  const nLen = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const nx = normal[0] / nLen;
  const ny = normal[1] / nLen;
  const nz = normal[2] / nLen;
  if (Math.abs(nx) < 1e-6 && Math.abs(ny) < 1e-6 && Math.abs(nz - 1) < 1e-6) {
    const at = origin[2];
    return `plane=xy${Math.abs(at) > 1e-6 ? ` at=${fmtNum(at)}` : ''}`;
  }
  if (Math.abs(nx) < 1e-6 && Math.abs(ny - 1) < 1e-6 && Math.abs(nz) < 1e-6) {
    const at = origin[1];
    return `plane=xz${Math.abs(at) > 1e-6 ? ` at=${fmtNum(at)}` : ''}`;
  }
  if (Math.abs(nx - 1) < 1e-6 && Math.abs(ny) < 1e-6 && Math.abs(nz) < 1e-6) {
    const at = origin[0];
    return `plane=yz${Math.abs(at) > 1e-6 ? ` at=${fmtNum(at)}` : ''}`;
  }
  const origArg = !isZeroVec3(origin) ? ` origin=${fmtVec3(origin)}` : '';
  return `normal=${fmtVec3(normal)}${origArg}`;
}

/**
 * Emits BaroCAD Wave-6D-2 Class-A surfacing statements for native `@barocss/cad-model` nodes:
 * `sew`, `offset-surface`, `trim-surface`, `blend-surface`, `network-surface`.
 */
export function tryDecompileClassASurfacingNode(
  node: ModelNode,
  i: number,
  ctx: ClassASurfacingDecompileContext,
  lines: string[],
): boolean {
  const { params, bodyIdOfNode, foldTransformChain, lookSuffixFor, resolveBranchAlias, emitTrailingTransformIfNeeded } = ctx;

  if (node.kind === 'sew' && node.targets && node.targets.length >= 2) {
    const targetIds: string[] = [];
    for (const ref of node.targets) {
      const tid = bodyIdOfNode.get(ref.node);
      if (!tid) return false;
      targetIds.push(tid);
    }
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const tolArg = node.tolerance !== undefined ? ` tol=${fmtNum(node.tolerance)}` : '';
    const openArg = node.allowOpenShell ? ' open=true' : '';
    lines.push(`sew ${id} from [${targetIds.join(', ')}]${tolArg}${openArg}${transformSuffix(rot, at)}${suffix}`);
    return true;
  }

  if (node.kind === 'offset-surface') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId: resolvedOutId } = resolveBranchAlias(node.parent.node, i, parentId);
    const outId = resolvedOutId !== parentId ? resolvedOutId : `${parentId}_offset`;
    const d = numDim(node.distance, params, 0);
    const facesArg = node.faces.length === 1
      ? `face=${JSON.stringify(node.faces[0])}`
      : `faces=[${node.faces.map((f) => JSON.stringify(f)).join(', ')}]`;
    const flipArg = node.flip ? ' flip=true' : '';
    lines.push(`offset_surface ${parentId} d=${fmtNum(d)} ${facesArg}${flipArg} as ${outId}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'trim-surface' && node.tool.kind !== 'curves') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    let toolArg: string;
    if (node.tool.kind === 'plane') {
      toolArg = fmtTrimPlaneArgs(node.tool.origin, node.tool.normal);
    } else {
      const toolId = bodyIdOfNode.get(node.tool.target.node);
      if (!toolId) return false;
      toolArg = `tool=${toolId}`;
    }
    const keepStr = typeof node.keep === 'string' && node.keep !== 'positive' ? ` keep=${node.keep}` : '';
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    lines.push(`trim_surface ${parentId} ${toolArg}${keepStr}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'blend-surface') {
    const idA = bodyIdOfNode.get(node.a.parent.node);
    const idB = bodyIdOfNode.get(node.b.parent.node);
    if (!idA || !idB) return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `blend_surface ${id}`,
      `a=${idA} edges_a=[${node.a.edges.map((e) => JSON.stringify(e)).join(', ')}]`,
      `b=${idB} edges_b=[${node.b.edges.map((e) => JSON.stringify(e)).join(', ')}]`,
      node.continuity && node.continuity !== 'g1' ? `continuity=${node.continuity}` : '',
      node.bulge1 !== undefined && Math.abs(node.bulge1 - 1) > 1e-6 ? `bulge1=${fmtNum(node.bulge1)}` : '',
      node.bulge2 !== undefined && Math.abs(node.bulge2 - 1) > 1e-6 ? `bulge2=${fmtNum(node.bulge2)}` : '',
      node.flipA ? 'flip_a=true' : '',
      node.flipB ? 'flip_b=true' : '',
      node.reverse ? 'reverse=true' : '',
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${transformSuffix(rot, at)}${suffix}`);
    return true;
  }

  if (node.kind === 'network-surface') {
    if (node.origin || node.xAxis || node.normal) {
      return false;
    }
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    const parts = [`network_surface ${id}`];
    if (node.uCurves?.length || node.vCurves?.length) {
      if (!node.uCurves || node.uCurves.length < 2 || !node.vCurves || node.vCurves.length < 2) {
        return false;
      }
      parts.push(
        `u_curves=[${node.uCurves.map((c) => formatCurveSpec3D(c)).join(', ')}]`,
        `v_curves=[${node.vCurves.map((c) => formatCurveSpec3D(c)).join(', ')}]`,
      );
      if (node.intersectionTolerance !== undefined) {
        parts.push(`tol=${fmtNum(node.intersectionTolerance)}`);
      }
    } else if (node.uSides?.length || node.vSides?.length) {
      const uList: string[] = [];
      for (const s of node.uSides ?? []) {
        const sid = bodyIdOfNode.get(s.parent.node);
        if (!sid) return false;
        for (const en of s.edges) uList.push(`${sid}:${JSON.stringify(en)}`);
      }
      const vList: string[] = [];
      for (const s of node.vSides ?? []) {
        const sid = bodyIdOfNode.get(s.parent.node);
        if (!sid) return false;
        for (const en of s.edges) vList.push(`${sid}:${JSON.stringify(en)}`);
      }
      if (uList.length < 2 || vList.length < 2) return false;
      parts.push(`u_sides=[${uList.join(', ')}]`, `v_sides=[${vList.join(', ')}]`);
      if (node.intersectionTolerance !== undefined) {
        parts.push(`tol=${fmtNum(node.intersectionTolerance)}`);
      }
    } else {
      if (node.width !== undefined) parts.push(`width=${fmtNum(numDim(node.width, params, 80))}`);
      if (node.depth !== undefined) parts.push(`depth=${fmtNum(numDim(node.depth, params, 60))}`);
      if (node.uCrown !== undefined) parts.push(`u_crown=${fmtNum(numDim(node.uCrown, params, 12))}`);
      if (node.vCrown !== undefined) parts.push(`v_crown=${fmtNum(numDim(node.vCrown, params, 8))}`);
      if (node.centerHeight !== undefined) parts.push(`center_h=${fmtNum(numDim(node.centerHeight, params, 16))}`);
      if (node.twist !== undefined && Math.abs(node.twist) > 1e-6) parts.push(`twist=${fmtNum(node.twist)}`);
    }
    if (node.mode && node.mode !== 'smooth') parts.push(`mode=${node.mode}`);
    if (node.uSamples !== undefined) parts.push(`u_samples=${node.uSamples}`);
    if (node.vSamples !== undefined) parts.push(`v_samples=${node.vSamples}`);
    if (node.flip) parts.push('flip=true');
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    lines.push(`${parts.join(' ')}${transformSuffix(rot, at)}${suffix}`);
    return true;
  }

  return false;
}
