import { bodyKey, prefixDoc, type BodyRef, type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { partBreps } from '@barocss/cad-model/engine';
import { cross3, dot3, normalize3 } from '../compiler/parseHelpers.js';
import {
  pickSemanticSheetEdge,
  rankSheetCornerEdgeCandidates,
  SHEET_CORNER_SIGNS,
  SHEET_DIR_VECTORS,
} from '../compiler/sheetEdgeFrame.js';
import { resolveSheetThickness } from '../compiler/sheetMetalBuilders.js';
import { evaluateBarocadDocCached } from '../compiler/sliceEvalCache.js';
import type { SliceBody } from '../compiler/types.js';
import { emitSketchPrimitiveLines } from './sketchAndLoopDetectors.js';
import {
  detectPlaneSpec,
  fmtNum,
  fmtVec3,
  isZeroVec3,
  numDim,
  transformSuffix,
} from './transformFolding.js';

interface SheetMetalDecompileContext {
  readonly doc: StudioDoc;
  readonly nodes: readonly ModelNode[];
  readonly params: Readonly<Record<string, number>>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly foldTransformChain: (idx: number) => { terminalIdx: number; rot: [number, number, number]; at: [number, number, number] };
  readonly lookSuffixFor: (idx: number) => { id: string; suffix: string };
  readonly resolveBranchAlias: (parentIdx: number, nodeIdx: number, parentId: string) => { outId: string; asArg: string };
  readonly emitTrailingTransformIfNeeded: (parentId: string, idx: number, lines: string[]) => void;
  readonly nextSketchId: () => string;
}

function sheetFaceCentroid(body: SliceBody, faceIdx: number): [number, number, number] {
  const pos = body.mesh.positions;
  const fids = body.mesh.faceOfVertex;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let count = 0;
  for (let v = 0; v < fids.length; v++) {
    if (fids[v] !== faceIdx) continue;
    sx += pos[v * 3];
    sy += pos[v * 3 + 1];
    sz += pos[v * 3 + 2];
    count++;
  }
  return count === 0 ? [0, 0, 0] : [sx / count, sy / count, sz / count];
}

function sheetFaceArea(body: SliceBody, faceIdx: number): number {
  const pos = body.mesh.positions;
  const fids = body.mesh.faceOfVertex;
  const idx = body.mesh.indices;
  let area = 0;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = idx[t];
    if (fids[a] !== faceIdx) continue;
    const b = idx[t + 1];
    const c = idx[t + 2];
    const abx = pos[b * 3] - pos[a * 3];
    const aby = pos[b * 3 + 1] - pos[a * 3 + 1];
    const abz = pos[b * 3 + 2] - pos[a * 3 + 2];
    const acx = pos[c * 3] - pos[a * 3];
    const acy = pos[c * 3 + 1] - pos[a * 3 + 1];
    const acz = pos[c * 3 + 2] - pos[a * 3 + 2];
    area += 0.5 * Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx);
  }
  return area;
}

function formatSemanticSheetFaceArg(
  doc: StudioDoc,
  parent: BodyRef,
  rawFace: string,
  worldAt?: readonly [number, number, number],
): string {
  try {
    const subDoc = prefixDoc(doc, parent.node + 1);
    const ev = evaluateBarocadDocCached(subDoc);
    if (ev.ok) {
      const targetKey = bodyKey(parent, subDoc.nodes);
      const body = ev.bodies.find((b) => b.key === targetKey);
      if (body) {
        for (const token of ['top', 'bottom', 'front', 'back', 'left', 'right'] as const) {
          const dirVec = SHEET_DIR_VECTORS[token];
          const cands: { name: string; proj: number; area: number }[] = [];
          for (let idx = 0; idx < body.mesh.faces.length; idx++) {
            const f = body.mesh.faces[idx];
            if (f.kind !== 'plane' || !f.name || !f.normal) continue;
            if (dot3(f.normal, dirVec) < 0.99) continue;
            const c = sheetFaceCentroid(body, idx);
            cands.push({ name: f.name, proj: dot3(c, dirVec), area: sheetFaceArea(body, idx) });
          }
          if (cands.length === 0) continue;
          if (worldAt && cands.length > 1) {
            const tp = dot3(worldAt, dirVec);
            cands.sort((a, b) => Math.abs(a.proj - tp) - Math.abs(b.proj - tp) || b.area - a.area);
          } else {
            cands.sort((a, b) => b.area - a.area || b.proj - a.proj);
          }
          if (cands[0].name === rawFace) return `face=${token}`;
        }
      }
    }
  } catch { /* Fall back to raw face ref. */ }
  return `face=${JSON.stringify(rawFace)}`;
}

function resolveSemanticSheetEdge(
  doc: StudioDoc,
  parent: BodyRef,
  rawEdgeKey: string,
  mode: 'edge' | 'corner',
): string | null {
  try {
    const subDoc = prefixDoc(doc, parent.node + 1);
    const targetKey = bodyKey(parent, subDoc.nodes);
    const ev = evaluateBarocadDocCached(subDoc);
    if (!ev.ok) return null;
    const body = ev.bodies.find((b) => b.key === targetKey);
    if (!body) return null;
    const edges = body.mesh.edges.filter((e) => e.straight && e.names && e.names.length > 0 && e.faces.length >= 2);
    if (mode === 'corner') {
      const sheetT = resolveSheetThickness(doc.nodes, parent.node);
      for (const [token, signs] of Object.entries(SHEET_CORNER_SIGNS)) {
        const ranked = rankSheetCornerEdgeCandidates(body, sheetT, signs, 3);
        const top = ranked[0];
        if (!top) continue;
        const edgeObj = edges.find((e) => e.names?.[0] === top.name);
        if (edgeObj?.names?.includes(rawEdgeKey)) return token;
      }
      return null;
    }

    for (const token of ['front', 'back', 'left', 'right', 'top'] as const) {
      const bestEdge = pickSemanticSheetEdge(body, edges, token);
      if (bestEdge?.names?.includes(rawEdgeKey)) return token;
    }
  } catch { /* Fall back to raw edge key. */ }
  return null;
}

/**
 * Emits BaroCAD Wave-3 sheet-metal statements for native `@barocss/cad-model` nodes
 * (`sheet-base`, `sheet-convert`, `sheet-flange`, `sheet-hem`, `sheet-louver`, `sheet-corner-relief`).
 */
export function tryDecompileSheetMetalNode(
  node: ModelNode,
  i: number,
  ctx: SheetMetalDecompileContext,
  lines: string[],
): boolean {
  const { doc, nodes, params, bodyIdOfNode, foldTransformChain, lookSuffixFor, resolveBranchAlias, emitTrailingTransformIfNeeded, nextSketchId } = ctx;

  if (node.kind === 'sheet-base') {
    const skNode = nodes[node.sketch];
    if (!skNode || skNode.kind !== 'sketch') return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const skId = nextSketchId();
    const planeSpec = detectPlaneSpec(skNode.plane);
    const origin: [number, number, number] = skNode.plane
      ? [skNode.plane.origin[0], skNode.plane.origin[1], skNode.plane.origin[2]]
      : [0, 0, 0];
    const atArg = !isZeroVec3(origin) ? ` at=${fmtVec3(origin)}` : '';
    const rotArg = !isZeroVec3(planeSpec.rot) ? ` rot=${fmtVec3(planeSpec.rot)}` : '';
    lines.push(`sketch ${skId} on ${planeSpec.planeName}${atArg}${rotArg}:`);
    lines.push(...emitSketchPrimitiveLines(skNode, params));
    const kArg = node.kFactor !== undefined ? ` k=${fmtNum(node.kFactor)}` : '';
    const revArg = node.reverse ? ' reverse=true' : '';
    lines.push(
      `sheet ${id} from ${skId} t=${fmtNum(numDim(node.thickness, params, 2))} r=${fmtNum(numDim(node.bendRadius, params, 2))}${kArg}${revArg}${transformSuffix(rot, at)}${suffix}`,
    );
    return true;
  }

  if (node.kind === 'sheet-convert') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [
      `sheet_convert ${parentId}`,
      `r=${fmtNum(numDim(node.bendRadius, params, 2))}`,
      formatSemanticSheetFaceArg(doc, node.parent, node.face),
    ];
    if (node.thickness !== undefined) parts.push(`t=${fmtNum(numDim(node.thickness, params, 2))}`);
    if (node.kFactor !== undefined) parts.push(`k=${fmtNum(node.kFactor)}`);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'sheet-flange') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const angle = node.angle ?? node.angleDegrees ?? 90;
    const semEdge = resolveSemanticSheetEdge(doc, node.parent, node.edges[0], 'edge');
    const edgeArg = semEdge ? `edge=${semEdge}` : `edge="${node.edges[0]}"`;
    const parts = [
      `flange ${parentId} ${edgeArg}`,
      `len=${fmtNum(numDim(node.length, params, 10))}`,
      `angle=${fmtNum(angle)}`,
    ];
    if (node.bendRadius !== undefined) parts.push(`r=${fmtNum(numDim(node.bendRadius, params, 2))}`);
    if (node.position) parts.push(`position=${node.position}`);
    if (node.measure) parts.push(`measure=${node.measure}`);
    if (node.cornerOverlap) parts.push(`corner=${node.cornerOverlap}`);
    if (node.cornerGap !== undefined) parts.push(`gap=${fmtNum(numDim(node.cornerGap, params, 0))}`);
    if (node.flip) parts.push('dir=down');
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'sheet-hem') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const semEdge = resolveSemanticSheetEdge(doc, node.parent, node.edges[0], 'edge');
    const edgeArg = semEdge ? `edge=${semEdge}` : `edge="${node.edges[0]}"`;
    const parts = [
      `hem ${parentId} ${edgeArg}`,
      `type=${node.hemType ?? 'open'}`,
    ];
    if (node.length !== undefined) parts.push(`len=${fmtNum(numDim(node.length, params, 8))}`);
    if (node.gap !== undefined) parts.push(`gap=${fmtNum(numDim(node.gap, params, 2))}`);
    if (node.radius !== undefined) parts.push(`r=${fmtNum(numDim(node.radius, params, 2))}`);
    if (node.angle !== undefined) parts.push(`angle=${fmtNum(node.angle)}`);
    if (node.flip) parts.push('dir=down');
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'sheet-louver') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const u = numDim(node.center[0], params, 0);
    const v = numDim(node.center[1], params, 0);
    let atVec: [number, number, number] = [u, v, 0];
    let hasZ = false;
    try {
      const subDoc = prefixDoc(doc, node.parent.node + 1);
      const targetKey = bodyKey(node.parent, subDoc.nodes);
      const breps = partBreps(subDoc);
      const entry = breps.find((e) => e.key === targetKey) ?? breps[0];
      const bf = entry?.brep.faces.find((f) => f.name === node.face);
      const surf = bf?.surface as {
        kind?: string;
        origin?: readonly [number, number, number];
        normal?: readonly [number, number, number];
        controlPoints?: readonly (readonly (readonly [number, number, number])[])[];
      } | undefined;
      const cp = surf?.controlPoints;
      const o = surf?.origin ?? cp?.[0]?.[0];
      let fn = surf?.normal;
      if (!fn && cp && cp.length >= 2 && cp[0].length >= 2) {
        const p00 = cp[0][0];
        const p10 = cp[cp.length - 1][0];
        const p01 = cp[0][cp[0].length - 1];
        const du: [number, number, number] = [p10[0] - p00[0], p10[1] - p00[1], p10[2] - p00[2]];
        const dv: [number, number, number] = [p01[0] - p00[0], p01[1] - p00[1], p01[2] - p00[2]];
        const cr = cross3(du, dv);
        if (Math.hypot(cr[0], cr[1], cr[2]) > 1e-9) {
          fn = bf?.sense === 'reversed' ? [-cr[0], -cr[1], -cr[2]] : cr;
        }
      }
      if (o && fn) {
        const n = normalize3([fn[0], fn[1], fn[2]]);
        const seed: [number, number, number] = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
        const nds = dot3(seed, n);
        const xAxis = normalize3([seed[0] - n[0] * nds, seed[1] - n[1] * nds, seed[2] - n[2] * nds]);
        const yAxis = normalize3(cross3(n, xAxis));
        atVec = [
          o[0] + u * xAxis[0] + v * yAxis[0],
          o[1] + u * xAxis[1] + v * yAxis[1],
          o[2] + u * xAxis[2] + v * yAxis[2],
        ];
        hasZ = Math.abs(n[2]) < 0.99;
      }
    } catch { /* Fall back to raw [u, v]. */ }
    const atArg = hasZ
      ? `at=[${fmtNum(atVec[0])}, ${fmtNum(atVec[1])}, ${fmtNum(atVec[2])}]`
      : `at=[${fmtNum(atVec[0])}, ${fmtNum(atVec[1])}]`;
    const parts = [
      `louver ${parentId}`,
      `w=${fmtNum(numDim(node.length, params, 20))}`,
      `h=${fmtNum(numDim(node.width, params, 5))}`,
      `depth=${fmtNum(numDim(node.height, params, 3.5))}`,
      atArg,
      formatSemanticSheetFaceArg(doc, node.parent, node.face, hasZ ? atVec : undefined),
    ];
    if (node.count !== undefined && node.count > 1) parts.push(`count=${node.count}`);
    if (node.spacing !== undefined && (node.count ?? 1) > 1) parts.push(`spacing=${fmtNum(numDim(node.spacing, params, 6))}`);
    if (node.angle !== undefined && Math.abs(node.angle) > 1e-4) parts.push(`angle=${fmtNum(node.angle)}`);
    if (node.direction === 'down') parts.push('dir=down');
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'sheet-corner-relief') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const semCorner = resolveSemanticSheetEdge(doc, node.parent, node.edges[0], 'corner');
    const edgeArg = semCorner ? `edge=${semCorner}` : `edge="${node.edges[0]}"`;
    lines.push(
      `corner_relief ${parentId} type=${node.shape} size=${fmtNum(numDim(node.size, params, 2))} ${edgeArg}${asArg}`,
    );
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  return false;
}
