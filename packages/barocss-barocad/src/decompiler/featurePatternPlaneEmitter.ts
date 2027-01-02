import { type BodyRef, type DocPlane, type ModelNode, type PlanarFaceOrPlaneSource, type StudioDoc } from '@barocss/cad-model/doc';
import { collectBrepCylinderGroups, pickUnambiguousInnerCylinder, pickUnambiguousOuterCylinder } from '../compiler/semanticRefHelpers.js';
import { evaluateNodeParentBodyCached, getNodeParentBrepCached } from '../compiler/sliceEvalCache.js';
import { emitSketchPrimitiveLines } from './sketchAndLoopDetectors.js';
import { detectPlaneSpec, fmtNum, fmtVec3, isZeroVec3, numDim } from './transformFolding.js';

export interface FeaturePatternPlaneDecompileContext {
  readonly doc: StudioDoc;
  readonly nodes: readonly ModelNode[];
  readonly params: Readonly<Record<string, number>>;
  readonly bodyIdOfNode: Map<number, string>;
  readonly planeNameOfNode: Map<number, string>;
  readonly sketchIdOfNode: Map<number, string>;
  readonly usedIds: Set<string>;
  readonly nextSketchId: () => string;
  readonly resolveBranchAlias: (parentIdx: number, nodeIdx: number, parentId: string) => { outId: string; asArg: string };
  readonly consumeOrCloneRef?: (ref: { readonly node: number; readonly side?: string }, origId: string, consumerIdx: number, lines: string[]) => string;
  readonly emitTrailingTransformIfNeeded: (parentId: string, idx: number, lines: string[]) => void;
}

function uniquePlaneId(preferred: string | undefined, idx: number, usedIds: Set<string>): string {
  const clean = preferred && /^[A-Za-z_][A-Za-z0-9_]*$/.test(preferred) && !['xy', 'xz', 'yz'].includes(preferred.toLowerCase())
    ? preferred
    : `plane_${idx}`;
  let cand = clean;
  let n = 2;
  while (usedIds.has(cand)) cand = `${clean}_${n++}`;
  usedIds.add(cand);
  return cand;
}

function detectDatumPlaneName(plane: DocPlane): 'xy' | 'xz' | 'yz' | null {
  const spec = detectPlaneSpec(plane);
  if (!isZeroVec3(spec.rot) || !isZeroVec3(plane.origin)) return null;
  return spec.planeName;
}

export function formatSketchPlaneHeader(
  skId: string,
  skNode: Extract<ModelNode, { kind: 'sketch' }>,
  planeNameOfNode: ReadonlyMap<number, string>,
  originOverride?: readonly [number, number, number],
): string {
  if (skNode.planeRef !== undefined) {
    const pName = planeNameOfNode.get(skNode.planeRef);
    if (!pName) {
      throw new Error(`Cannot decompile sketch "${skId}": unresolved construction plane reference n${skNode.planeRef}`);
    }
    return `sketch ${skId} on ${pName}:`;
  }
  const plane = skNode.plane;
  const spec = detectPlaneSpec(plane);
  const origin: readonly [number, number, number] = originOverride ?? (plane ? plane.origin : [0, 0, 0]);
  const atArg = !isZeroVec3(origin) ? ` at=${fmtVec3(origin)}` : '';
  const rotArg = !isZeroVec3(spec.rot) ? ` rot=${fmtVec3(spec.rot)}` : '';
  return `sketch ${skId} on ${spec.planeName}${atArg}${rotArg}:`;
}

function resolveBodyId(nodeIdx: number, ctx: FeaturePatternPlaneDecompileContext): string | undefined {
  let cur = nodeIdx;
  const seen = new Set<number>();
  while (cur >= 0 && cur < ctx.nodes.length && !seen.has(cur)) {
    const hit = ctx.bodyIdOfNode.get(cur);
    if (hit) return hit;
    seen.add(cur);
    const n = ctx.nodes[cur];
    if (n && (n.kind === 'translate' || n.kind === 'rotate') && n.parent.side === 'solid') {
      cur = n.parent.node;
      continue;
    }
    break;
  }
  return undefined;
}

function semanticCurvedFaceToken(
  doc: StudioDoc,
  parentRef: { readonly node: number; readonly side: string },
  faceName: string,
): string {
  const ref = parentRef as BodyRef;
  const parentBody = evaluateNodeParentBodyCached(doc, ref);
  if (parentBody) {
    const curved = parentBody.mesh.faces.filter((f) => f.kind === 'curved' && Boolean(f.name));
    const reqBase = faceName.replace(/#\d+$/, '');
    const reqSuffix = faceName.replace(/\bn\d+\./g, '').replace(/#\d+$/, '');
    if (curved.length === 1) {
      const cf = curved[0];
      const cfSuffix = cf.name!.replace(/\bn\d+\./g, '').replace(/#\d+$/, '');
      const nativeMatch = cf.nativeFaces?.some(
        (nf) => nf.name === faceName || nf.name?.replace(/\bn\d+\./g, '').replace(/#\d+$/, '') === reqSuffix,
      );
      if (cf.name === faceName || cfSuffix === reqSuffix || nativeMatch) return 'curved';
    } else if (curved.length > 1) {
      const brep = getNodeParentBrepCached(doc, ref);
      if (brep) {
        const groups = collectBrepCylinderGroups(brep, parentBody);
        const matchesGroup = (g: { readonly name: string; readonly base: string }) =>
          g.name === faceName || g.base === reqBase || g.name.replace(/#\d+$/, '') === reqBase;
        const outerCyls = groups.filter((g) => g.outward === 1);
        const innerCyls = groups.filter((g) => g.outward === -1);
        if (outerCyls.length === 1 && matchesGroup(outerCyls[0])) return 'curved';
        const outerPick = pickUnambiguousOuterCylinder(outerCyls);
        if (outerPick.winner && matchesGroup(outerPick.winner)) return 'outer';
        const innerPick = pickUnambiguousInnerCylinder(innerCyls);
        if (innerPick.winner && matchesGroup(innerPick.winner)) return 'inner';
      }
    }
  }
  return JSON.stringify(faceName);
}

function ensureSketchEmitted(skIdx: number, ctx: FeaturePatternPlaneDecompileContext, lines: string[]): string | null {
  const existing = ctx.sketchIdOfNode.get(skIdx);
  if (existing) return existing;
  const skNode = ctx.nodes[skIdx];
  if (!skNode || skNode.kind !== 'sketch') return null;
  const skId = ctx.nextSketchId();
  lines.push(formatSketchPlaneHeader(skId, skNode, ctx.planeNameOfNode));
  lines.push(...emitSketchPrimitiveLines(skNode, ctx.params));
  ctx.sketchIdOfNode.set(skIdx, skId);
  return skId;
}

function formatPlanarSourceArgs(
  src: PlanarFaceOrPlaneSource,
  ctx: FeaturePatternPlaneDecompileContext,
  key: 'from' | 'ref' | 'parallel',
): string | null {
  if (src.kind === 'plane') {
    const name = detectDatumPlaneName(src.plane);
    return name ? `${key}=${name}` : null;
  }
  if (src.kind === 'plane-ref') {
    const pName = ctx.planeNameOfNode.get(src.planeRef);
    return pName ? `${key}=${pName}` : null;
  }
  const bodyId = resolveBodyId(src.parent.node, ctx);
  if (!bodyId || !src.faces[0]) return null;
  if (key === 'from') return `from=${bodyId} face=${JSON.stringify(src.faces[0])}`;
  if (key === 'ref') return `ref_body=${bodyId} ref_face=${JSON.stringify(src.faces[0])}`;
  return null;
}

function fmtPt2List(pts: readonly (readonly [number, number])[]): string {
  return `[${pts.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ')}]`;
}

function sourceArg(node: { source?: { node: number } }, ctx: FeaturePatternPlaneDecompileContext): string {
  if (!node.source) return '';
  const srcId = resolveBodyId(node.source.node, ctx);
  return srcId ? ` source=${srcId}` : '';
}

export function tryDecompileFeaturePatternPlaneNode(
  node: ModelNode,
  i: number,
  ctx: FeaturePatternPlaneDecompileContext,
  lines: string[],
): boolean {
  const { bodyIdOfNode, planeNameOfNode, params, resolveBranchAlias, emitTrailingTransformIfNeeded } = ctx;

  if (node.kind === 'linear-feature-pattern') {
    const parentId = resolveBodyId(node.parent.node, ctx);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    lines.push(`linear_feature_pattern ${parentId} axis=${node.axis} spacing=${fmtNum(numDim(node.spacing, params))} count=${node.count}${sourceArg(node, ctx)}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'rectangular-feature-pattern') {
    const parentId = resolveBodyId(node.parent.node, ctx);
    if (!parentId) return false;
    const { outId } = resolveBranchAlias(node.parent.node, i, parentId);
    const effParent = ctx.consumeOrCloneRef ? ctx.consumeOrCloneRef(node.parent, parentId, i, lines) : parentId;
    const effAsArg = outId !== effParent ? ` as ${outId}` : '';
    lines.push(
      `rectangular_feature_pattern ${effParent} axis=${node.axis} spacing=${fmtNum(numDim(node.spacing, params))} count=${node.count} axis2=${node.axis2} spacing2=${fmtNum(numDim(node.spacing2, params))} count2=${node.count2}${sourceArg(node, ctx)}${effAsArg}`,
    );
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'circular-feature-pattern') {
    const parentId = resolveBodyId(node.parent.node, ctx);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [`circular_feature_pattern ${parentId} count=${node.count}`];
    if (node.axisVector) parts.push(`axis_vec=${fmtVec3(node.axisVector)}`);
    else parts.push(`axis=${node.axis}`);
    if (node.pivot) parts.push(`pivot=${fmtVec3([numDim(node.pivot[0], params), numDim(node.pivot[1], params), numDim(node.pivot[2], params)])}`);
    if (node.span !== undefined) parts.push(`span=${fmtNum(numDim(node.span, params))}`);
    else if (node.full === true) parts.push('full=true');
    const src = sourceArg(node, ctx);
    lines.push(`${parts.join(' ')}${src}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'fill-feature-pattern') {
    const parentId = resolveBodyId(node.parent.node, ctx);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [
      `fill_feature_pattern ${parentId}`,
      `region=${fmtPt2List(node.region.points)}`,
      ...(node.region.holes?.length ? [`holes=[${node.region.holes.map(fmtPt2List).join(', ')}]`] : []),
      `anchor=[${fmtNum(node.anchor[0])}, ${fmtNum(node.anchor[1])}]`,
      `spacing=${fmtNum(numDim(node.spacing, params))}`,
      `count=${node.count}`,
      `spacing2=${fmtNum(numDim(node.spacing2, params))}`,
      `count2=${node.count2}`,
      ...(node.margin !== undefined ? [`margin=${fmtNum(numDim(node.margin, params))}`] : []),
    ];
    lines.push(`${parts.join(' ')}${sourceArg(node, ctx)}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'curve-feature-pattern') {
    const parentId = resolveBodyId(node.parent.node, ctx);
    if (!parentId || !('sketch' in node.path)) return false;
    const skId = ensureSketchEmitted(node.path.sketch, ctx, lines);
    if (!skId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    lines.push(`curve_feature_pattern ${parentId} path=${skId} spacing=${fmtNum(numDim(node.spacing, params))} count=${node.count}${sourceArg(node, ctx)}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'curve-body-pattern') {
    const parentId = resolveBodyId(node.parent.node, ctx);
    if (!parentId) return false;
    let pathArg = '';
    if ('sketch' in node.path) {
      const skId = ensureSketchEmitted(node.path.sketch, ctx, lines);
      if (!skId) return false;
      pathArg = `path=${skId}`;
    } else if ('body' in node.path && node.path.edges[0]) {
      const gId = resolveBodyId(node.path.body.node, ctx);
      if (!gId) return false;
      const fArg = node.path.face ? ` face=${JSON.stringify(node.path.face)}` : '';
      pathArg = `target=${gId} edge=${JSON.stringify(node.path.edges[0])}${fArg}`;
    } else {
      return false;
    }
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [`curve_body_pattern ${parentId}`, pathArg];
    if (node.spacingMode === 'count' && node.count !== undefined) parts.push(`count=${node.count}`);
    else if (node.spacingMode === 'spacing' && node.spacing !== undefined) parts.push(`spacing=${fmtNum(numDim(node.spacing, params))}`);
    else if (node.spacingMode === 'ratios' && node.ratios) parts.push(`ratios=[${node.ratios.map(fmtNum).join(', ')}]`);
    if (node.startOffset !== undefined) parts.push(`start_offset=${fmtNum(numDim(node.startOffset, params))}`);
    if (node.endOffset !== undefined) parts.push(`end_offset=${fmtNum(numDim(node.endOffset, params))}`);
    if (node.orientation !== 'follow-tangent') parts.push(`orientation=${node.orientation}`);
    if (node.bankDeg !== undefined) parts.push(`bank=${fmtNum(node.bankDeg)}`);
    if (node.anchor) parts.push(`anchor=${node.anchor}`);
    if (node.result === 'separate') parts.push('result=separate');
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'offset-plane') {
    const srcArg = formatPlanarSourceArgs(node.source, ctx, 'from');
    if (!srcArg) return false;
    const pId = uniquePlaneId(node.name, i, ctx.usedIds);
    const flipArg = node.flip ? ' flip=true' : '';
    lines.push(`offset_plane ${pId} ${srcArg} offset=${fmtNum(numDim(node.offset, params))}${flipArg}`);
    planeNameOfNode.set(i, pId);
    return true;
  }

  if (node.kind === 'plane-along-path') {
    let srcArg = '';
    if (node.source.kind === 'sketch') {
      const skId = ensureSketchEmitted(node.source.sketch, ctx, lines);
      if (!skId) return false;
      srcArg = node.source.segment !== undefined ? `path=${skId} seg=${node.source.segment}` : `path=${skId}`;
    } else if (node.source.kind === 'edge') {
      const bId = resolveBodyId(node.source.parent.node, ctx);
      if (!bId) return false;
      srcArg = `target=${bId} edge=${JSON.stringify(node.source.edge)}`;
    } else {
      return false;
    }
    const pId = uniquePlaneId(node.name, i, ctx.usedIds);
    const parts = [`plane_along_path ${pId}`, srcArg];
    if (node.distanceMm !== undefined) parts.push(`distance=${fmtNum(numDim(node.distanceMm, params))}`);
    else if (node.t !== undefined) parts.push(`t=${fmtNum(node.t)}`);
    if (node.fromEnd) parts.push('from_end=true');
    if (node.flip) parts.push('flip=true');
    lines.push(parts.join(' '));
    planeNameOfNode.set(i, pId);
    return true;
  }

  if (node.kind === 'plane-at-angle') {
    let axArg = '';
    if (node.axis.kind === 'datum') {
      axArg = `axis=${node.axis.axis}`;
    } else if (node.axis.kind === 'edge') {
      const bId = resolveBodyId(node.axis.parent.node, ctx);
      if (!bId) return false;
      axArg = `target=${bId} edge=${JSON.stringify(node.axis.edge)}`;
    } else if (node.axis.kind === 'line') {
      axArg = `origin=${fmtVec3([numDim(node.axis.origin[0], params), numDim(node.axis.origin[1], params), numDim(node.axis.origin[2], params)])} dir=${fmtVec3([numDim(node.axis.direction[0], params), numDim(node.axis.direction[1], params), numDim(node.axis.direction[2], params)])}`;
    } else if (node.axis.kind === 'sketch') {
      const skId = ensureSketchEmitted(node.axis.sketch, ctx, lines);
      if (!skId) return false;
      axArg = `path=${skId} seg=${node.axis.segment}`;
    } else {
      return false;
    }
    const refArg = node.referencePlane ? formatPlanarSourceArgs(node.referencePlane, ctx, 'ref') : null;
    if (node.referencePlane && !refArg) return false;
    const pId = uniquePlaneId(node.name, i, ctx.usedIds);
    const flipArg = node.flip ? ' flip=true' : '';
    lines.push(`plane_at_angle ${pId} ${axArg} angle=${fmtNum(numDim(node.angleDeg, params))}${refArg ? ` ${refArg}` : ''}${flipArg}`);
    planeNameOfNode.set(i, pId);
    return true;
  }

  if (node.kind === 'three-point-plane') {
    const pts: string[] = [];
    for (const p of node.points) {
      if (p.kind !== 'point') return false;
      pts.push(fmtVec3([numDim(p.point[0], params), numDim(p.point[1], params), numDim(p.point[2], params)]));
    }
    const pId = uniquePlaneId(node.name, i, ctx.usedIds);
    const flipArg = node.flip ? ' flip=true' : '';
    lines.push(`three_point_plane ${pId} p1=${pts[0]} p2=${pts[1]} p3=${pts[2]}${flipArg}`);
    planeNameOfNode.set(i, pId);
    return true;
  }

  if (node.kind === 'tangent-plane') {
    const bId = resolveBodyId(node.source.parent.node, ctx);
    if (!bId || !node.source.faces[0]) return false;
    const parArg = node.parallelPlane ? formatPlanarSourceArgs(node.parallelPlane, ctx, 'parallel') : null;
    if (node.parallelPlane && !parArg) return false;
    const pId = uniquePlaneId(node.name, i, ctx.usedIds);
    const faceTok = semanticCurvedFaceToken(ctx.doc, node.source.parent, node.source.faces[0]);
    const parts = [`tangent_plane ${pId}`, `on=${bId}`, `face=${faceTok}`];
    if (node.angleDeg !== undefined) parts.push(`angle=${fmtNum(numDim(node.angleDeg, params))}`);
    if (node.elevationDeg !== undefined) parts.push(`elevation=${fmtNum(numDim(node.elevationDeg, params))}`);
    if (parArg) parts.push(parArg);
    if (node.flip) parts.push('flip=true');
    lines.push(parts.join(' '));
    planeNameOfNode.set(i, pId);
    return true;
  }

  if (node.kind === 'face-knurl') {
    const parentId = resolveBodyId(node.parent.node, ctx);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const faceTok = semanticCurvedFaceToken(ctx.doc, node.parent, node.face);
    const parts = [`face_knurl ${parentId}`, `face=${faceTok}`];
    if (node.pattern) parts.push(`pattern=${node.pattern}`);
    if (node.mode) parts.push(`mode=${node.mode}`);
    if (node.count !== undefined) parts.push(`count=${node.count}`);
    if (node.depth !== undefined) parts.push(`depth=${fmtNum(numDim(node.depth, params))}`);
    if (node.helixAngle !== undefined) parts.push(`helix_angle=${fmtNum(node.helixAngle)}`);
    if (node.length !== undefined) parts.push(`len=${fmtNum(numDim(node.length, params))}`);
    if (node.startOffset !== undefined) parts.push(`start_offset=${fmtNum(numDim(node.startOffset, params))}`);
    if (node.end) parts.push(`end=${node.end}`);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'face-thread') {
    const parentId = resolveBodyId(node.parent.node, ctx);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const faceTok = semanticCurvedFaceToken(ctx.doc, node.parent, node.face);
    const parts = [`face_thread ${parentId}`, `face=${faceTok}`];
    if (node.mode) parts.push(`mode=${node.mode}`);
    if (node.designation) parts.push(`designation=${JSON.stringify(node.designation)}`);
    if (node.pitch !== undefined) parts.push(`pitch=${fmtNum(numDim(node.pitch, params))}`);
    if (node.diameter !== undefined) parts.push(`d=${fmtNum(numDim(node.diameter, params))}`);
    if (node.length !== undefined) parts.push(`len=${fmtNum(numDim(node.length, params))}`);
    if (node.end) parts.push(`end=${node.end}`);
    if (node.relief !== undefined) parts.push(`relief=${fmtNum(numDim(node.relief, params))}`);
    if (node.clearance !== undefined) parts.push(`clearance=${fmtNum(node.clearance)}`);
    if (node.hand) parts.push(`hand=${node.hand}`);
    if (node.flankAngle !== undefined) parts.push(`flank_angle=${fmtNum(numDim(node.flankAngle, params))}`);
    if (node.toleranceClass) parts.push(`tolerance_class=${JSON.stringify(node.toleranceClass)}`);
    if (node.startOffset !== undefined) parts.push(`start_offset=${fmtNum(numDim(node.startOffset, params))}`);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'surface-emboss' && node.text === undefined) {
    const parentId = resolveBodyId(node.parent.node, ctx);
    if (!parentId) return false;
    let skArg = '';
    if (node.sketch !== undefined) {
      const skId = ensureSketchEmitted(node.sketch, ctx, lines);
      if (!skId) return false;
      skArg = `sketch=${skId}`;
    } else if (node.sketches?.length) {
      const ids: string[] = [];
      for (const sIdx of node.sketches) {
        const skId = ensureSketchEmitted(sIdx, ctx, lines);
        if (!skId) return false;
        ids.push(skId);
      }
      skArg = `sketches=[${ids.join(', ')}]`;
    } else {
      return false;
    }
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const faceArg = node.faces.length === 1
      ? `face=${JSON.stringify(node.faces[0])}`
      : `faces=[${node.faces.map((f) => JSON.stringify(f)).join(', ')}]`;
    const parts = [`surface_emboss ${parentId}`, faceArg, skArg, `mode=${node.mode}`];
    if (node.depth !== undefined) parts.push(`depth=${fmtNum(numDim(node.depth, params))}`);
    if (node.projection) parts.push(`projection=${node.projection}`);
    if (node.direction) parts.push(`dir=${fmtVec3(node.direction)}`);
    if (node.tolerance !== undefined) parts.push(`tolerance=${fmtNum(node.tolerance)}`);
    if (node.tangentChain) parts.push('tangent_chain=true');
    if (node.offsetX) parts.push(`offset_x=${fmtNum(node.offsetX)}`);
    if (node.offsetY) parts.push(`offset_y=${fmtNum(node.offsetY)}`);
    if (node.rotationDeg) parts.push(`rot=${fmtNum(node.rotationDeg)}`);
    if (node.name) parts.push(`name=${JSON.stringify(node.name)}`);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  return false;
}
