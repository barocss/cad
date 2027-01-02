import { type SharedDecompileContext as AdvancedSurfacingDecompileContext } from './decompilerSharedHelpers.js';
import { bodyKey, type ModelNode } from '@barocss/cad-model/doc';
import { getUpstreamNodeRefs } from '../compiler/pathAndSweepBuilders.js';
import { formatCurveSpec3D } from '../compiler/sculptingHelpers.js';
import { emitSketchPrimitiveLines } from './sketchAndLoopDetectors.js';
import { emitPlanarCubicCurveOrSplineLines } from './sketchChainEmitter.js';
import { detectPlaneSpec, fmtNum, fmtVec3, isZeroVec3, numDim, transformSuffix } from './transformFolding.js';

function fmtStrList(items: readonly string[]): string {
  return `[${items.map((item) => JSON.stringify(item)).join(', ')}]`;
}

function nodeConsumesUnstitchSide(cand: ModelNode | undefined, unstitchIdx: number, side: string): boolean {
  if (!cand || typeof cand !== 'object') return false;
  const obj = cand as unknown as Record<string, unknown>;
  for (const field of ['parent', 'left', 'right', 'tool', 'sheet'] as const) {
    const ref = obj[field] as { node?: unknown; side?: unknown } | undefined;
    if (ref && ref.node === unstitchIdx && ref.side === side) return true;
  }
  if (Array.isArray(obj.targets)) {
    for (const ref of obj.targets as { node?: unknown; side?: unknown }[]) {
      if (ref && ref.node === unstitchIdx && ref.side === side) return true;
    }
  }
  return false;
}

function emitSketchIfValid(
  skNode: ModelNode | undefined,
  params: Readonly<Record<string, number>>,
  nextSketchId: () => string,
  lines: string[],
): string | null {
  if (!skNode || skNode.kind !== 'sketch' || !skNode.plane) return null;
  const spec = detectPlaneSpec(skNode.plane);
  if (!spec) return null;
  const skId = nextSketchId();
  const origin: [number, number, number] = [
    numDim(skNode.plane.origin[0], params),
    numDim(skNode.plane.origin[1], params),
    numDim(skNode.plane.origin[2], params),
  ];
  const atArg = !isZeroVec3(origin) ? ` at=${fmtVec3(origin)}` : '';
  const rotArg = !isZeroVec3(spec.rot) ? ` rot=${fmtVec3(spec.rot)}` : '';
  if (skNode.profile === 'polygon' && skNode.closed === false && skNode.points.length >= 2) {
    const ptsStr = skNode.points.map(([x, y]) => `[${fmtNum(numDim(x, params))}, ${fmtNum(numDim(y, params))}]`).join(', ');
    lines.push(`sketch ${skId} on ${spec.planeName}${atArg}${rotArg}:`);
    lines.push(`  path [${ptsStr}]`);
    return skId;
  }
  if (skNode.profile === 'loop' && skNode.closed === false && skNode.segments.length >= 1 && skNode.segments.every((s) => s.kind === 'line')) {
    const pts: [number, number][] = skNode.segments.map((s) => [numDim(s.start[0], params), numDim(s.start[1], params)]);
    const lastSeg = skNode.segments[skNode.segments.length - 1];
    const endPt = lastSeg.end ?? skNode.end;
    if (endPt) pts.push([numDim(endPt[0], params), numDim(endPt[1], params)]);
    if (pts.length >= 2) {
      lines.push(`sketch ${skId} on ${spec.planeName}${atArg}${rotArg}:`);
      lines.push(`  path [${pts.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ')}]`);
      return skId;
    }
  }
  if (
    skNode.profile === 'curve' &&
    skNode.closed !== true &&
    skNode.curves.length >= 1 &&
    skNode.curves.every((c) => c.degree === 3 && c.controlPoints.length === 4 && (!c.weights || c.weights.every((w) => Math.abs(w - 1) <= 1e-5)) && c.controlPoints.every((p) => Math.abs(Number(p[2])) <= 1e-6))
  ) {
    const spans = skNode.curves.map((c) => ({
      p0: [numDim(c.controlPoints[0][0], params), numDim(c.controlPoints[0][1], params)] as [number, number],
      c1: [numDim(c.controlPoints[1][0], params), numDim(c.controlPoints[1][1], params)] as [number, number],
      c2: [numDim(c.controlPoints[2][0], params), numDim(c.controlPoints[2][1], params)] as [number, number],
      p3: [numDim(c.controlPoints[3][0], params), numDim(c.controlPoints[3][1], params)] as [number, number],
    }));
    lines.push(`sketch ${skId} on ${spec.planeName}${atArg}${rotArg}:`);
    lines.push(...emitPlanarCubicCurveOrSplineLines(spans, false, params));
    return skId;
  }
  const bodyLines = emitSketchPrimitiveLines(skNode, params);
  if (!bodyLines || bodyLines.length === 0) return null;
  lines.push(`sketch ${skId} on ${spec.planeName}${atArg}${rotArg}:`);
  lines.push(...bodyLines);
  return skId;
}

/**
 * Emits BaroCAD advanced surfacing & direct-shaping statements for native
 * `@barocss/cad-model` nodes.
 */
export function tryDecompileAdvancedSurfacingNode(
  node: ModelNode,
  i: number,
  ctx: AdvancedSurfacingDecompileContext,
  lines: string[],
): boolean {
  const {
    doc,
    nodes,
    params,
    bodyIdOfNode,
    foldTransformChain,
    lookSuffixFor,
    resolveBranchAlias,
    emitTrailingTransformIfNeeded,
    nextSketchId,
  } = ctx;

  if (node.kind === 'ruled-surface') {
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    const parts = [`ruled_surface ${id}`];
    if (node.parent && node.edges?.length) {
      const pid = bodyIdOfNode.get(node.parent.node);
      if (!pid) return false;
      parts.push(`from ${pid}`, `edges=${fmtStrList(node.edges)}`);
      if (node.referenceFace) parts.push(`ref_face=${JSON.stringify(node.referenceFace)}`);
    } else if (node.curves?.length) {
      parts.push(`curves=[${node.curves.map((c) => formatCurveSpec3D(c)).join(', ')}]`);
      if (node.referenceNormal) parts.push(`ref_normal=${fmtVec3(node.referenceNormal)}`);
    } else {
      return false;
    }
    parts.push(`length=${fmtNum(numDim(node.length, params, 10))}`);
    if (node.directionMode) parts.push(`mode=${node.directionMode}`);
    if (node.draftAngle !== undefined && Math.abs(node.draftAngle) > 1e-6) parts.push(`draft=${fmtNum(node.draftAngle)}`);
    if (node.direction) parts.push(`dir=${fmtVec3(node.direction)}`);
    if (node.flip) parts.push('flip=true');
    if (node.cornerMode) parts.push(`corner=${node.cornerMode}`);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    lines.push(`${parts.join(' ')}${transformSuffix(rot, at)}${suffix}`);
    return true;
  }

  if (node.kind === 'extend-surface') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [`extend_surface ${parentId}`, `d=${fmtNum(numDim(node.distance, params, 10))}`];
    if (node.edges?.length) parts.push(`edges=${fmtStrList(node.edges)}`);
    if (node.side) parts.push(`side=${node.side}`);
    if (node.mode) parts.push(`mode=${node.mode}`);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'replace-face' && node.sheet) {
    const parentId = bodyIdOfNode.get(node.parent.node);
    const sheetId = bodyIdOfNode.get(node.sheet.node);
    if (!parentId || !sheetId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const sheetKey = bodyKey({ node: node.sheet.node, side: node.sheet.side ?? 'solid' }, nodes);
    let reusedLater = false;
    for (let k = i + 1; k < nodes.length; k++) {
      if (getUpstreamNodeRefs(nodes[k]).includes(node.sheet.node)) {
        reusedLater = true;
        break;
      }
    }
    const hasDocBodies = Boolean(doc.bodies && Object.keys(doc.bodies).length > 0);
    const keepSheet = node.consume === true
      ? false
      : node.consume === false
        ? true
        : (!hasDocBodies || Boolean(doc.bodies?.[sheetKey]) || reusedLater);
    lines.push(`replace_face ${parentId} face=${JSON.stringify(node.faces[0])} sheet=${sheetId}${keepSheet ? ' consume=false' : ''}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'untrim-surface') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = node.keepParent
      ? { outId: lookSuffixFor(i).id, asArg: '' }
      : resolveBranchAlias(node.parent.node, i, parentId);
    const effAs = node.keepParent ? ` as ${outId}` : asArg;
    const parts = [`untrim_surface ${parentId}`];
    if (node.faces?.length === 1) parts.push(`face=${JSON.stringify(node.faces[0])}`);
    else if (node.faces?.length) parts.push(`faces=${fmtStrList(node.faces)}`);
    if (node.mode) parts.push(`mode=${node.mode}`);
    if (node.keepParent) parts.push('keep_parent=true');
    lines.push(`${parts.join(' ')}${effAs}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'unstitch-surface') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const p0Key = bodyKey({ node: i, side: 'part0' }, nodes);
    const detachedSide = node.faces?.length === 1 && (node.pieces ?? 0) >= 2
      ? (`part${(node.pieces ?? 2) - 1}` as const)
      : undefined;
    const detachedConsumerIdx = detachedSide && doc.bodies?.[p0Key]
      ? nodes.findIndex((cand, idx) => idx > i && nodeConsumesUnstitchSide(cand, i, detachedSide))
      : -1;
    if (detachedConsumerIdx >= 0) {
      const { id: detachedId } = lookSuffixFor(detachedConsumerIdx);
      const parts = [`unstitch_surface ${parentId}`];
      if (node.faces?.length === 1) parts.push(`face=${JSON.stringify(node.faces[0])}`);
      lines.push(`${parts.join(' ')} as ${detachedId}`);
      bodyIdOfNode.set(i, detachedId);
      return true;
    }
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [`unstitch_surface ${parentId}`];
    if (node.faces?.length === 1) parts.push(`face=${JSON.stringify(node.faces[0])}`);
    else if (node.faces?.length) parts.push(`faces=${fmtStrList(node.faces)}`);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'reverse-surface') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    lines.push(`reverse_surface ${parentId}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'boundary-fill') {
    const toolTokens: string[] = [];
    for (const tool of node.tools) {
      if (tool.kind === 'body') {
        const tid = bodyIdOfNode.get(tool.target.node);
        if (!tid) return false;
        toolTokens.push(tid);
      } else {
        const origArg = !isZeroVec3(tool.origin) ? ` origin=${fmtVec3(tool.origin)}` : '';
        toolTokens.push(`plane(normal=${fmtVec3(tool.normal)}${origArg})`);
      }
    }
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    const parts = [`boundary_fill ${id}`, `tools=[${toolTokens.join(', ')}]`];
    if (typeof node.select === 'string') {
      parts.push(`select=${node.select}`);
    } else if (node.select && 'indices' in node.select) {
      parts.push(`indices=[${node.select.indices.join(', ')}]`);
    } else if (node.select && 'seedPoints' in node.select) {
      parts.push(`seeds=[${node.select.seedPoints.map((p) => fmtVec3(p)).join(', ')}]`);
    }
    if (node.consume) parts.push('consume=true');
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    lines.push(`${parts.join(' ')}${transformSuffix(rot, at)}${suffix}`);
    return true;
  }

  if (node.kind === 'face-dome') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [`face_dome ${parentId}`, `face=${JSON.stringify(node.face)}`, `h=${fmtNum(numDim(node.height, params, 5))}`];
    if (node.shape) parts.push(`shape=${node.shape}`);
    if (node.direction) parts.push(`dir=${node.direction}`);
    if (node.inset !== undefined) parts.push(`inset=${fmtNum(numDim(node.inset, params, 0))}`);
    if (node.continuous === false) parts.push('continuous=false');
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'face-fillet') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    lines.push(`face_fillet ${parentId} faces=${fmtStrList(node.faces)} r=${fmtNum(numDim(node.radius, params, 2))}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'full-round') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const alongArg = node.along ? ` along=${node.along}` : '';
    lines.push(`full_round ${parentId} faces=${fmtStrList(node.faces)}${alongArg}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'transform-face') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [`transform_face ${parentId}`];
    if (node.faces.length === 1) parts.push(`face=${JSON.stringify(node.faces[0])}`);
    else parts.push(`faces=${fmtStrList(node.faces)}`);
    parts.push(`mode=${node.mode}`);
    if (node.distance !== undefined) parts.push(`d=${fmtNum(numDim(node.distance, params, 0))}`);
    if (node.offset) {
      parts.push(`offset=${fmtVec3([numDim(node.offset[0], params), numDim(node.offset[1], params), numDim(node.offset[2], params)])}`);
    }
    if (node.pivot) {
      parts.push(`pivot=${fmtVec3([numDim(node.pivot[0], params), numDim(node.pivot[1], params), numDim(node.pivot[2], params)])}`);
    }
    if (node.axis !== undefined) {
      parts.push(Array.isArray(node.axis)
        ? `axis=${fmtVec3([numDim(node.axis[0], params), numDim(node.axis[1], params), numDim(node.axis[2], params)])}`
        : `axis=${node.axis}`);
    }
    if (node.angle !== undefined) parts.push(`angle=${fmtNum(numDim(node.angle, params, 0))}`);
    if (node.radius !== undefined) parts.push(`r=${fmtNum(numDim(node.radius, params, 0))}`);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'thin-extrude' && node.sketch !== undefined && !node.op) {
    const skId = emitSketchIfValid(nodes[node.sketch], params, nextSketchId, lines);
    if (!skId) return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    const parts = [
      `thin_extrude ${id} from ${skId}`,
      `t=${fmtNum(numDim(node.wallThickness, params, 2))}`,
      `depth=${fmtNum(numDim(node.height, params, 10))}`,
    ];
    if (node.wallSide) parts.push(`wall_side=${node.wallSide}`);
    if (node.endCap) parts.push(`end_cap=${node.endCap}`);
    if (node.extent && node.extent !== 'blind') parts.push(`extent=${node.extent}`);
    if (node.height2 !== undefined) parts.push(`depth2=${fmtNum(numDim(node.height2, params, 10))}`);
    if (node.from !== undefined && Math.abs(numDim(node.from, params, 0)) > 1e-6) parts.push(`offset=${fmtNum(numDim(node.from, params, 0))}`);
    if (node.draft !== undefined && Math.abs(node.draft) > 1e-6) parts.push(`draft=${fmtNum(node.draft)}`);
    if (node.draft2 !== undefined && Math.abs(node.draft2) > 1e-6) parts.push(`draft2=${fmtNum(node.draft2)}`);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    lines.push(`${parts.join(' ')}${transformSuffix(rot, at)}${suffix}`);
    return true;
  }

  if (node.kind === 'rail-revolve') {
    const profId = emitSketchIfValid(nodes[node.profile], params, nextSketchId, lines);
    const railId = emitSketchIfValid(nodes[node.rail], params, nextSketchId, lines);
    if (!profId || !railId) return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    const parts = [`rail_revolve ${id}`, `profile=${profId}`, `rail=${railId}`];
    if (node.axis) {
      if (Array.isArray(node.axis.direction)) {
        parts.push('axis=z');
        const o3: [number, number, number] = [
          numDim(node.axis.origin[0], params),
          numDim(node.axis.origin[1], params),
          numDim((node.axis.origin as [typeof node.axis.origin[0], typeof node.axis.origin[1], typeof node.axis.origin[0]])[2], params),
        ];
        if (!isZeroVec3(o3)) parts.push(`origin=${fmtVec3(o3)}`);
      } else if (node.axis.direction === 'x' || node.axis.direction === 'y') {
        parts.push(`axis=${node.axis.direction}`);
        const o2: [number, number] = [numDim(node.axis.origin[0], params), numDim(node.axis.origin[1], params)];
        if (Math.abs(o2[0]) > 1e-6 || Math.abs(o2[1]) > 1e-6) parts.push(`origin=[${fmtNum(o2[0])}, ${fmtNum(o2[1])}]`);
      }
    }
    if (node.scaleMode) parts.push(`scale_mode=${node.scaleMode}`);
    if (node.referenceRadius !== undefined) parts.push(`ref_r=${fmtNum(numDim(node.referenceRadius, params, 10))}`);
    if (node.capEnds === false) parts.push('cap_ends=false');
    if (node.solid === false) parts.push('solid=false');
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    lines.push(`${parts.join(' ')}${transformSuffix(rot, at)}${suffix}`);
    return true;
  }

  if (node.kind === 'cylindrical-wrap') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    lines.push(
      `cylindrical_wrap ${parentId} face=${JSON.stringify(node.faces[0])} u=[${fmtNum(node.rectangle.u[0])}, ${fmtNum(node.rectangle.u[1])}] v=[${fmtNum(node.rectangle.v[0])}, ${fmtNum(node.rectangle.v[1])}] h=${fmtNum(numDim(node.height, params, 5))}${asArg}`,
    );
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  return false;
}
