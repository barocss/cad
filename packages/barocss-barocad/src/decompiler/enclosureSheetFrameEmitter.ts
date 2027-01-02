import { faceCentroidOfMesh as faceCentroid } from '../sharedHelpers.js';
import { type SharedDecompileContext as EnclosureSheetFrameDecompileContext } from './decompilerSharedHelpers.js';
import type { BodyRef, ModelNode, StudioDoc } from '@barocss/cad-model/doc';
import { dot3 } from '../compiler/parseHelpers.js';
import { pickSemanticSheetEdge, SHEET_DIR_VECTORS } from '../compiler/sheetEdgeFrame.js';
import {
  comparePlanarFaceCandidates,
  compareSheetSkinFaceCandidates,
  enclosureUVToSheetSkinUV,
  isSheetSkinFace,
} from '../compiler/sheetFormingHelpers.js';
import { evaluateNodeParentBodyCached } from '../compiler/sliceEvalCache.js';
import { emitSketchPrimitiveLines } from './sketchAndLoopDetectors.js';
import { detectPlaneSpec, fmtNum, fmtVec3, isZeroVec3, numDim, transformSuffix } from './transformFolding.js';

const SEMANTIC_DIRS: readonly (readonly [string, readonly [number, number, number]])[] = [
  ['top', SHEET_DIR_VECTORS.top],
  ['floor', SHEET_DIR_VECTORS.top],
  ['bottom', SHEET_DIR_VECTORS.bottom],
  ['front', SHEET_DIR_VECTORS.front],
  ['back', SHEET_DIR_VECTORS.back],
  ['left', SHEET_DIR_VECTORS.left],
  ['right', SHEET_DIR_VECTORS.right],
];

function fmt2D(pair: readonly [unknown, unknown], params: Readonly<Record<string, number>>): string {
  return `[${fmtNum(numDim(pair[0] as number, params, 0))}, ${fmtNum(numDim(pair[1] as number, params, 0))}]`;
}

function fmtEnclosureCenterAsSheetSkin2D(
  doc: StudioDoc,
  parent: BodyRef,
  rawFace: string,
  center: readonly [unknown, unknown],
  params: Readonly<Record<string, number>>,
): string {
  const eu = numDim(center[0] as number, params, 0);
  const ev = numDim(center[1] as number, params, 0);
  try {
    const body = evaluateNodeParentBodyCached(doc, parent);
    if (body) {
      const idx = body.mesh.faces.findIndex((f) => f.name === rawFace);
      if (idx >= 0) {
        const [su, sv] = enclosureUVToSheetSkinUV(body, idx, [eu, ev]);
        return `[${fmtNum(su)}, ${fmtNum(sv)}]`;
      }
    }
  } catch { /* Fall back to raw center pair. */ }
  return `[${fmtNum(eu)}, ${fmtNum(ev)}]`;
}

function fmtSemanticPlanarFace(doc: StudioDoc, parent: BodyRef, rawFace: string, sheetSkinOnly = false): string {
  try {
    const body = evaluateNodeParentBodyCached(doc, parent);
    if (body) {
      for (const [token, dirVec] of SEMANTIC_DIRS) {
        const preferInner = token === 'floor';
        const cands: { name: string; normal: readonly [number, number, number]; centroid: readonly [number, number, number]; proj: number; area: number; isSkin: boolean }[] = [];
        for (let idx = 0; idx < body.mesh.faces.length; idx++) {
          const f = body.mesh.faces[idx];
          if (f.kind !== 'plane' || !f.name || !f.normal) continue;
          if (dot3(f.normal, dirVec) < 0.85) continue;
          const c = f.centroid ?? faceCentroid(body, idx);
          cands.push({
            name: f.name,
            normal: f.normal,
            centroid: c,
            proj: dot3(c, dirVec),
            area: f.area ?? 0,
            isSkin: sheetSkinOnly ? isSheetSkinFace(body, idx) : false,
          });
        }
        const skinCands = sheetSkinOnly ? cands.filter((c) => c.isSkin) : [];
        const pool = skinCands.length > 0 ? skinCands : cands;
        if (pool.length === 0) continue;
        pool.sort((a, b) =>
          skinCands.length > 0
            ? compareSheetSkinFaceCandidates(a, b, preferInner)
            : comparePlanarFaceCandidates(a, b, preferInner),
        );
        if (pool[0].name === rawFace) return `face=${token}`;
      }
    }
  } catch { /* Fall back to raw face name. */ }
  return `face=${JSON.stringify(rawFace)}`;
}

function fmtSemanticSheetEdge(doc: StudioDoc, parent: BodyRef, rawEdge: string): string {
  try {
    const body = evaluateNodeParentBodyCached(doc, parent);
    if (body) {
      for (const dir of ['front', 'back', 'left', 'right'] as const) {
        const picked = pickSemanticSheetEdge(body, body.mesh.edges, dir);
        if (picked?.names?.includes(rawEdge)) return `edge=${dir}`;
      }
    }
  } catch { /* Fall back to raw edge name. */ }
  return `edge=${JSON.stringify(rawEdge)}`;
}

const CONNECTOR_OPENING_HANDLE_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

interface ConnectorOpeningDecompileState {
  readonly handleByNode: Map<number, string>;
  readonly usedHandles: Set<string>;
}

const connectorOpeningStateByScope = new WeakMap<Map<number, string>, ConnectorOpeningDecompileState>();

function getConnectorOpeningState(bodyIdOfNode: Map<number, string>): ConnectorOpeningDecompileState {
  let state = connectorOpeningStateByScope.get(bodyIdOfNode);
  if (!state) {
    state = { handleByNode: new Map(), usedHandles: new Set() };
    connectorOpeningStateByScope.set(bodyIdOfNode, state);
  }
  return state;
}

function hasInterveningModifierBeforeConnectorBody(nodes: readonly ModelNode[], openingIdx: number): boolean {
  let maxBodyIdx = -1;
  for (let j = openingIdx + 1; j < nodes.length; j++) {
    const n = nodes[j];
    if (n?.kind === 'connector-body' && n.opening === openingIdx && j > maxBodyIdx) {
      maxBodyIdx = j;
    }
  }
  if (maxBodyIdx < 0) return false;
  const derivedFromOpening = new Set<number>([openingIdx]);
  for (let k = openingIdx + 1; k < maxBodyIdx; k++) {
    const n = nodes[k];
    if (!n) continue;
    const pNode = 'parent' in n && n.parent && typeof n.parent === 'object' && 'node' in n.parent
      ? (n.parent as { node: number }).node
      : undefined;
    if (pNode !== undefined && derivedFromOpening.has(pNode)) {
      derivedFromOpening.add(k);
      if (n.kind !== 'translate' && n.kind !== 'rotate') return true;
    }
  }
  return false;
}

function fmtMemberArg(parent: BodyRef): string {
  if (typeof parent.side === 'string' && parent.side.startsWith('part')) {
    const n = Number(parent.side.slice(4));
    if (Number.isInteger(n) && n >= 0) return ` member=${n}`;
  }
  return '';
}

function emitEnclosureSketch(skNode: ModelNode, skId: string, params: Readonly<Record<string, number>>, lines: string[]): boolean {
  if (skNode.kind !== 'sketch') return false;
  const planeSpec = detectPlaneSpec(skNode.plane);
  const origin: [number, number, number] = skNode.plane
    ? [skNode.plane.origin[0], skNode.plane.origin[1], skNode.plane.origin[2]]
    : [0, 0, 0];
  const atArg = !isZeroVec3(origin) ? ` at=${fmtVec3(origin)}` : '';
  const rotArg = !isZeroVec3(planeSpec.rot) ? ` rot=${fmtVec3(planeSpec.rot)}` : '';
  const bodyLines: string[] = [];
  if (skNode.profile === 'rectangle') {
    const x0 = numDim(skNode.min[0], params, 0);
    const y0 = numDim(skNode.min[1], params, 0);
    const x1 = numDim(skNode.max[0], params, 0);
    const y1 = numDim(skNode.max[1], params, 0);
    const w = Math.abs(x1 - x0);
    const h = Math.abs(y1 - y0);
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const cArgs = (Math.abs(cx) > 1e-6 ? ` cx=${fmtNum(cx)}` : '') + (Math.abs(cy) > 1e-6 ? ` cy=${fmtNum(cy)}` : '');
    bodyLines.push(`  rect w=${fmtNum(w)} h=${fmtNum(h)}${cArgs}`);
  } else if (skNode.profile === 'circle') {
    const r = numDim(skNode.radius, params, 5);
    const cx = numDim(skNode.center[0], params, 0);
    const cy = numDim(skNode.center[1], params, 0);
    const cArgs = (Math.abs(cx) > 1e-6 ? ` cx=${fmtNum(cx)}` : '') + (Math.abs(cy) > 1e-6 ? ` cy=${fmtNum(cy)}` : '');
    bodyLines.push(`  circle r=${fmtNum(r)}${cArgs}`);
  } else if (skNode.profile === 'polygon' && skNode.points?.length) {
    const pts = skNode.points.map((p) => fmt2D(p, params));
    bodyLines.push(`  ${skNode.closed === false ? 'path' : 'polygon'} [${pts.join(', ')}]`);
  } else if (skNode.profile === 'loop' && skNode.segments?.length) {
    const emitted = emitSketchPrimitiveLines(skNode, params);
    if (emitted.length > 0) {
      bodyLines.push(...emitted);
    } else {
      const pts = skNode.segments.map((seg) => fmt2D(seg.start, params));
      bodyLines.push(`  polygon [${pts.join(', ')}]`);
    }
  } else if ((skNode as { profile?: string; points?: [number, number][] }).profile === 'path') {
    const pNode = skNode as { points?: [number, number][] };
    if (pNode.points?.length) {
      const pts = pNode.points.map((p) => fmt2D(p, params));
      bodyLines.push(`  path [${pts.join(', ')}]`);
    }
  }
  if (bodyLines.length === 0) return false;
  lines.push(`sketch ${skId} on ${planeSpec.planeName}${atArg}${rotArg}:`, ...bodyLines);
  return true;
}

/**
 * Emits BaroCAD enclosure, joinery, and sheet/frame DSL statements for native `@barocss/cad-model` enclosure, joinery,
 * sheet-metal forming/flange, T-slot frame, and frame attachment nodes.
 */
export function tryDecompileEnclosureSheetFrameNode(
  node: ModelNode,
  i: number,
  ctx: EnclosureSheetFrameDecompileContext,
  lines: string[],
): boolean {
  const { doc, nodes, params, bodyIdOfNode, foldTransformChain, lookSuffixFor, resolveBranchAlias, emitTrailingTransformIfNeeded, nextSketchId } = ctx;

  if (node.kind === 'cable-grommet') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [
      `cable_grommet ${parentId} bore=${fmtNum(numDim(node.boreDiameter, params))}`,
      node.style ? `style=${node.style}` : '',
      node.span !== undefined ? `span=${fmtNum(numDim(node.span, params))}` : '',
      node.flangeDiameter !== undefined ? `flange_d=${fmtNum(numDim(node.flangeDiameter, params))}` : '',
      node.flangeDepth !== undefined ? `flange_depth=${fmtNum(numDim(node.flangeDepth, params))}` : '',
      node.collarHeight !== undefined ? `collar_h=${fmtNum(numDim(node.collarHeight, params))}` : '',
      node.collarWall !== undefined ? `collar_wall=${fmtNum(numDim(node.collarWall, params))}` : '',
      node.depth !== undefined ? `depth=${fmtNum(numDim(node.depth, params))}` : '',
      node.angle !== undefined ? `angle=${fmtNum(node.angle)}` : '',
      `at=${fmt2D(node.center, params)}`,
      fmtSemanticPlanarFace(doc, node.parent, node.face),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'connector-opening') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const row = doc.connectors?.rows.find((r) => r.id === node.row);
    if (!row) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const connState = getConnectorOpeningState(bodyIdOfNode);
    let emitName = row.name;
    let emitRowId = row.id;
    const hasConsumerBody = ctx.nodes.some((n, j) => j > i && n?.kind === 'connector-body' && n.opening === i);
    if (row.name && CONNECTOR_OPENING_HANDLE_RE.test(row.name) && !connState.usedHandles.has(row.name)) {
      connState.handleByNode.set(i, row.name);
      connState.usedHandles.add(row.name);
    } else if (
      hasInterveningModifierBeforeConnectorBody(ctx.nodes, i) ||
      (hasConsumerBody && Boolean(row.name) && connState.usedHandles.has(row.name!))
    ) {
      let synth = `conn_op_${i}`;
      while (connState.usedHandles.has(synth)) synth = `${synth}_1`;
      connState.handleByNode.set(i, synth);
      connState.usedHandles.add(synth);
      emitName = synth;
      emitRowId = `${row.id}_${synth}`;
    }
    const parts = [
      `connector_opening ${parentId}`,
      `row=${JSON.stringify(emitRowId)}`,
      emitName ? `name=${JSON.stringify(emitName)}` : '',
      `shape=${row.opening.shape}`,
      `w=${fmtNum(row.opening.width)}`,
      `h=${fmtNum(row.opening.height)}`,
      `depth=${fmtNum(row.opening.depth)}`,
      row.opening.cornerRadius !== undefined ? `r=${fmtNum(row.opening.cornerRadius)}` : '',
      row.body ? `body_shape=${row.body.shape} body_w=${fmtNum(row.body.width)} body_h=${fmtNum(row.body.height)} body_len=${fmtNum(row.body.length)}` : '',
      row.body?.cornerRadius !== undefined ? `body_r=${fmtNum(row.body.cornerRadius)}` : '',
      row.keepOut ? `keepout_margin=${fmtNum(row.keepOut.margin)} keepout_depth=${fmtNum(row.keepOut.depth)}` : '',
      `at=${fmtVec3([numDim(node.center[0], params), numDim(node.center[1], params), numDim(node.center[2], params)])}`,
      node.rotation !== undefined ? `rot=${fmtNum(node.rotation)}` : '',
      fmtSemanticPlanarFace(doc, node.parent, node.face),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'connector-body') {
    const connState = getConnectorOpeningState(bodyIdOfNode);
    const openingId = connState.handleByNode.get(node.opening) ?? bodyIdOfNode.get(node.opening);
    if (!openingId) return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    lines.push(`connector_body ${id} opening=${openingId}${transformSuffix(rot, at)}${suffix}`);
    return true;
  }

  if (node.kind === 'panel-cutout') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [
      `panel_cutout ${parentId} d=${fmtNum(numDim(node.diameter, params))}`,
      node.style ? `style=${node.style}` : '',
      node.flatSpan !== undefined ? `flat=${fmtNum(numDim(node.flatSpan, params))}` : '',
      node.keyWidth !== undefined ? `key_w=${fmtNum(numDim(node.keyWidth, params))}` : '',
      node.keyDepth !== undefined ? `key_d=${fmtNum(numDim(node.keyDepth, params))}` : '',
      node.mountHoleDiameter !== undefined ? `mount_d=${fmtNum(numDim(node.mountHoleDiameter, params))}` : '',
      node.mountHoleSpacing !== undefined ? `mount_spacing=${fmtNum(numDim(node.mountHoleSpacing, params))}` : '',
      node.depth !== undefined ? `depth=${fmtNum(numDim(node.depth, params))}` : '',
      node.angle !== undefined ? `angle=${fmtNum(node.angle)}` : '',
      `at=${fmt2D(node.center, params)}`,
      fmtSemanticPlanarFace(doc, node.parent, node.face),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'keyhole-slot') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [
      `keyhole_slot ${parentId} head_d=${fmtNum(numDim(node.headDiameter, params))} neck_w=${fmtNum(numDim(node.neckWidth, params))} len=${fmtNum(numDim(node.slotLength, params))}`,
      node.style ? `style=${node.style}` : '',
      node.depth !== undefined ? `depth=${fmtNum(numDim(node.depth, params))}` : '',
      node.ledgeThickness !== undefined ? `ledge=${fmtNum(numDim(node.ledgeThickness, params))}` : '',
      node.angle !== undefined ? `angle=${fmtNum(node.angle)}` : '',
      `at=${fmt2D(node.center, params)}`,
      fmtSemanticPlanarFace(doc, node.parent, node.face),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'captive-nut-slot') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [
      `captive_nut_slot ${parentId} af=${fmtNum(numDim(node.acrossFlats, params))} nut_d=${fmtNum(numDim(node.nutDepth, params))}`,
      node.entry ? `entry=${node.entry}` : '',
      node.boltDiameter !== undefined ? `bolt_d=${fmtNum(numDim(node.boltDiameter, params))}` : '',
      node.seatDepth !== undefined ? `seat=${fmtNum(numDim(node.seatDepth, params))}` : '',
      node.slotLength !== undefined ? `len=${fmtNum(numDim(node.slotLength, params))}` : '',
      node.depth !== undefined ? `depth=${fmtNum(numDim(node.depth, params))}` : '',
      node.angle !== undefined ? `angle=${fmtNum(node.angle)}` : '',
      `at=${fmt2D(node.center, params)}`,
      fmtSemanticPlanarFace(doc, node.parent, node.face),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'living-hinge') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [
      `living_hinge ${parentId}`,
      node.pattern ? `pattern=${node.pattern}` : '',
      `len=${fmtNum(numDim(node.hingeLength, params))}`,
      `w=${fmtNum(numDim(node.hingeWidth, params))}`,
      `slit_w=${fmtNum(numDim(node.slitWidth, params))}`,
      `pitch=${fmtNum(numDim(node.slitPitch, params))}`,
      `bridge=${fmtNum(numDim(node.bridgeWidth, params))}`,
      node.depth !== undefined ? `depth=${fmtNum(numDim(node.depth, params))}` : '',
      node.angle !== undefined ? `angle=${fmtNum(node.angle)}` : '',
      `at=${fmt2D(node.center, params)}`,
      fmtSemanticPlanarFace(doc, node.parent, node.face),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'crush-rib') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [
      `crush_rib ${parentId}`,
      `face=${JSON.stringify(node.face)}`,
      node.count !== undefined ? `count=${node.count}` : '',
      node.profile ? `profile=${node.profile}` : '',
      node.height !== undefined ? `h=${fmtNum(numDim(node.height, params))}` : '',
      node.width !== undefined ? `w=${fmtNum(numDim(node.width, params))}` : '',
      node.leadIn !== undefined ? `lead_in=${fmtNum(numDim(node.leadIn, params))}` : '',
      node.length !== undefined ? `len=${fmtNum(numDim(node.length, params))}` : '',
      node.startOffset !== undefined ? `offset=${fmtNum(numDim(node.startOffset, params))}` : '',
      node.angle !== undefined ? `angle=${fmtNum(node.angle)}` : '',
      node.end ? `end=${node.end}` : '',
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'dogbone') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [
      `dogbone ${parentId} bit_d=${fmtNum(numDim(node.bitDiameter, params))}`,
      node.style ? `style=${node.style}` : '',
      node.edges?.length ? `edges=[${node.edges.map((e) => JSON.stringify(e)).join(', ')}]` : '',
      node.faces?.length ? `faces=[${node.faces.map((f) => JSON.stringify(f)).join(', ')}]` : '',
      node.flip !== undefined ? `flip=${node.flip}` : '',
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'finger-joint') {
    const aId = bodyIdOfNode.get(node.plateA.node);
    const bId = bodyIdOfNode.get(node.plateB.node);
    if (!aId || !bId) return false;
    const { outId, asArg } = resolveBranchAlias(node.plateA.node, i, aId);
    const parts = [
      `finger_joint ${aId} ${bId}`,
      node.fingerCount !== undefined ? `count=${node.fingerCount}` : '',
      node.fingerWidth !== undefined ? `w=${fmtNum(numDim(node.fingerWidth, params))}` : '',
      node.clearance !== undefined ? `clearance=${fmtNum(numDim(node.clearance, params))}` : '',
      node.startWithTab !== undefined ? `start_tab=${node.startWithTab}` : '',
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'tab-and-slot') {
    const aId = bodyIdOfNode.get(node.plateA.node);
    const bId = bodyIdOfNode.get(node.plateB.node);
    if (!aId || !bId) return false;
    const { outId, asArg } = resolveBranchAlias(node.plateA.node, i, aId);
    const parts = [
      `tab_and_slot ${aId} ${bId}`,
      `edge=${JSON.stringify(node.edges[0])}`,
      fmtSemanticPlanarFace(doc, node.plateB, node.faces[0]),
      `len=${fmtNum(numDim(node.length, params))}`,
      `h=${fmtNum(numDim(node.height, params))}`,
      node.count !== undefined ? `count=${node.count}` : '',
      node.pitch !== undefined ? `pitch=${fmtNum(numDim(node.pitch, params))}` : '',
      node.edgeOffset !== undefined ? `offset=${fmtNum(numDim(node.edgeOffset, params))}` : '',
      node.clearance !== undefined ? `clearance=${fmtNum(numDim(node.clearance, params))}` : '',
      node.through !== undefined ? `through=${node.through}` : '',
      node.slotDepth !== undefined ? `depth=${fmtNum(numDim(node.slotDepth, params))}` : '',
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'sheet-jog') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [
      `sheet_jog ${parentId}`,
      fmtSemanticSheetEdge(doc, node.parent, node.edges[0]),
      node.offset !== undefined ? `offset=${fmtNum(numDim(node.offset, params))}` : '',
      node.length !== undefined ? `len=${fmtNum(numDim(node.length, params))}` : '',
      node.angle !== undefined ? `angle=${fmtNum(node.angle)}` : '',
      node.bendRadius !== undefined ? `r=${fmtNum(numDim(node.bendRadius, params))}` : '',
      node.flip ? 'dir=down' : '',
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'sheet-dimple') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [
      `sheet_dimple ${parentId}`,
      node.shape ? `shape=${node.shape}` : '',
      `size=${fmtNum(numDim(node.size, params))}`,
      node.length !== undefined ? `len=${fmtNum(numDim(node.length, params))}` : '',
      `depth=${fmtNum(numDim(node.depth, params))}`,
      node.draftAngle !== undefined ? `draft=${fmtNum(node.draftAngle)}` : '',
      node.holeDiameter !== undefined ? `hole_d=${fmtNum(numDim(node.holeDiameter, params))}` : '',
      node.angle !== undefined ? `angle=${fmtNum(node.angle)}` : '',
      node.direction ? `dir=${node.direction}` : '',
      `at=${fmt2D(node.center, params)}`,
      fmtSemanticPlanarFace(doc, node.parent, node.face, true),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'sheet-bead') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    let srcArg = '';
    if (node.sketch !== undefined && nodes[node.sketch]) {
      const skId = nextSketchId();
      if (!emitEnclosureSketch(nodes[node.sketch], skId, params, lines)) return false;
      srcArg = `from=${skId}`;
    } else if (node.path?.length) {
      srcArg = `path=[${node.path.map((p) => fmt2D(p, params)).join(', ')}]`;
    } else {
      return false;
    }
    const parts = [
      `sheet_bead ${parentId}`,
      srcArg,
      node.closed !== undefined ? `closed=${node.closed}` : '',
      `w=${fmtNum(numDim(node.width, params))}`,
      `depth=${fmtNum(numDim(node.depth, params))}`,
      node.draftAngle !== undefined ? `draft=${fmtNum(node.draftAngle)}` : '',
      node.filletRadius !== undefined ? `fillet_r=${fmtNum(numDim(node.filletRadius, params))}` : '',
      node.endCondition ? `end=${node.endCondition}` : '',
      node.direction ? `dir=${node.direction}` : '',
      fmtSemanticPlanarFace(doc, node.parent, node.face, true),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'sheet-gusset') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [
      `sheet_gusset ${parentId} w=${fmtNum(numDim(node.width, params))} leg1=${fmtNum(numDim(node.leg1, params))}`,
      node.leg2 !== undefined ? `leg2=${fmtNum(numDim(node.leg2, params))}` : '',
      node.profile ? `profile=${node.profile}` : '',
      node.stamped !== undefined ? `stamped=${node.stamped}` : '',
      node.count !== undefined ? `count=${node.count}` : '',
      node.spacing !== undefined ? `spacing=${fmtNum(numDim(node.spacing, params))}` : '',
      node.offset !== undefined ? `offset=${fmtNum(numDim(node.offset, params))}` : '',
      `face=${JSON.stringify(node.face)}`,
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'sheet-extruded-hole') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [
      `sheet_extruded_hole ${parentId} d=${fmtNum(numDim(node.innerDiameter, params))} h=${fmtNum(numDim(node.height, params))}`,
      node.wallThickness !== undefined ? `wall=${fmtNum(numDim(node.wallThickness, params))}` : '',
      node.flare !== undefined ? `flare=${fmtNum(numDim(node.flare, params))}` : '',
      node.count !== undefined ? `count=${node.count}` : '',
      node.spacing !== undefined ? `spacing=${fmtNum(numDim(node.spacing, params))}` : '',
      node.angle !== undefined ? `angle=${fmtNum(node.angle)}` : '',
      node.direction ? `dir=${node.direction}` : '',
      `at=${fmt2D(node.center, params)}`,
      fmtSemanticPlanarFace(doc, node.parent, node.face, true),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'sheet-knockout') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [
      `sheet_knockout ${parentId} d=${fmtNum(numDim(node.diameter, params))}`,
      node.outerDiameter !== undefined ? `od=${fmtNum(numDim(node.outerDiameter, params))}` : '',
      node.kerfWidth !== undefined ? `kerf=${fmtNum(numDim(node.kerfWidth, params))}` : '',
      node.tabCount !== undefined ? `tabs=${node.tabCount}` : '',
      node.tabWidth !== undefined ? `tab_w=${fmtNum(numDim(node.tabWidth, params))}` : '',
      node.angle !== undefined ? `angle=${fmtNum(node.angle)}` : '',
      node.depth !== undefined ? `depth=${fmtNum(numDim(node.depth, params))}` : '',
      `at=${fmtEnclosureCenterAsSheetSkin2D(doc, node.parent, node.face, node.center, params)}`,
      fmtSemanticPlanarFace(doc, node.parent, node.face, true),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'sheet-lance-tab') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [
      `sheet_lance_tab ${parentId} len=${fmtNum(numDim(node.length, params))} w=${fmtNum(numDim(node.width, params))}`,
      node.bendAngle !== undefined ? `bend_angle=${fmtNum(node.bendAngle)}` : '',
      node.holeDiameter !== undefined ? `hole_d=${fmtNum(numDim(node.holeDiameter, params))}` : '',
      node.angle !== undefined ? `angle=${fmtNum(node.angle)}` : '',
      node.direction ? `dir=${node.direction}` : '',
      `at=${fmtEnclosureCenterAsSheetSkin2D(doc, node.parent, node.face, node.center, params)}`,
      fmtSemanticPlanarFace(doc, node.parent, node.face, true),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'sheet-bridge-lance') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    const parts = [
      `sheet_bridge_lance ${parentId} len=${fmtNum(numDim(node.length, params))} w=${fmtNum(numDim(node.width, params))} h=${fmtNum(numDim(node.height, params))}`,
      node.legAngle !== undefined ? `leg_angle=${fmtNum(node.legAngle)}` : '',
      node.count !== undefined ? `count=${node.count}` : '',
      node.spacing !== undefined ? `spacing=${fmtNum(numDim(node.spacing, params))}` : '',
      node.angle !== undefined ? `angle=${fmtNum(node.angle)}` : '',
      node.direction ? `dir=${node.direction}` : '',
      `at=${fmt2D(node.center, params)}`,
      fmtSemanticPlanarFace(doc, node.parent, node.face, true),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'sheet-perforate') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { outId, asArg } = resolveBranchAlias(node.parent.node, i, parentId);
    let boundaryArg = '';
    if (node.boundarySketch !== undefined && nodes[node.boundarySketch]) {
      const skId = nextSketchId();
      if (!emitEnclosureSketch(nodes[node.boundarySketch], skId, params, lines)) return false;
      boundaryArg = `boundary=${skId}`;
    }
    const ang = node.angle ?? node.angleDegrees;
    const parts = [
      `sheet_perforate ${parentId} pattern=${node.pattern} hole=${fmtNum(numDim(node.holeSize, params))} pitch=${fmtNum(numDim(node.pitch, params))}`,
      node.slotLength !== undefined ? `slot_len=${fmtNum(numDim(node.slotLength, params))}` : '',
      node.pitchY !== undefined ? `pitch_y=${fmtNum(numDim(node.pitchY, params))}` : '',
      node.margin !== undefined ? `margin=${fmtNum(numDim(node.margin, params))}` : '',
      node.bendMargin !== undefined ? `bend_margin=${fmtNum(numDim(node.bendMargin, params))}` : '',
      ang !== undefined ? `angle=${fmtNum(ang)}` : '',
      boundaryArg,
      fmtSemanticPlanarFace(doc, node.parent, node.face, true),
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${asArg}`);
    bodyIdOfNode.set(i, outId);
    emitTrailingTransformIfNeeded(outId, i, lines);
    return true;
  }

  if (node.kind === 'sheet-lofted-flange') {
    const skA = nodes[node.sketchA];
    const skB = nodes[node.sketchB];
    if (!skA || !skB) return false;
    const idA = nextSketchId();
    const idB = nextSketchId();
    if (!emitEnclosureSketch(skA, idA, params, lines) || !emitEnclosureSketch(skB, idB, params, lines)) return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `sheet_lofted_flange ${id} from [${idA}, ${idB}] t=${fmtNum(numDim(node.thickness, params))} r=${fmtNum(numDim(node.bendRadius, params))}`,
      node.kFactor !== undefined ? `k=${fmtNum(node.kFactor)}` : '',
      node.forming ? `forming=${node.forming}` : '',
      node.facetsPerQuarter !== undefined ? `facets=${node.facetsPerQuarter}` : '',
      node.side ? `side=${node.side}` : '',
      node.seamGap !== undefined ? `seam_gap=${fmtNum(numDim(node.seamGap, params))}` : '',
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${transformSuffix(rot, at)}${suffix}`);
    return true;
  }

  if (node.kind === 'sheet-path-flange' && !node.parent) {
    let srcArg = '';
    if (node.sketch !== undefined && nodes[node.sketch]) {
      const skId = nextSketchId();
      if (!emitEnclosureSketch(nodes[node.sketch], skId, params, lines)) return false;
      srcArg = `from=${skId}`;
    } else if (node.segments?.length) {
      const toNumPt = (p: readonly [unknown, unknown]): [number, number] => [
        numDim(p[0] as number, params, 0),
        numDim(p[1] as number, params, 0),
      ];
      const allLines = node.segments.every((s) => s.kind === 'line');
      if (allLines && !node.closed) {
        const pts: [number, number][] = [toNumPt(node.segments[0].start)];
        for (const s of node.segments) {
          if (s.end) pts.push(toNumPt(s.end));
        }
        if (!node.plane) {
          srcArg = `path=[${pts.map((p) => fmt2D(p, params)).join(', ')}]`;
        } else {
          const skId = nextSketchId();
          const polySk: Extract<ModelNode, { kind: 'sketch'; profile: 'polygon' }> = {
            kind: 'sketch',
            profile: 'polygon',
            closed: false,
            points: pts,
            plane: node.plane,
          };
          if (!emitEnclosureSketch(polySk, skId, params, lines)) return false;
          srcArg = `from=${skId}`;
        }
      } else {
        const lastSeg = node.segments[node.segments.length - 1];
        const synthSk: Extract<ModelNode, { kind: 'sketch'; profile: 'loop' }> = {
          kind: 'sketch',
          profile: 'loop',
          ...(node.closed ? {} : { closed: false as const }),
          segments: node.segments.map((s) =>
            s.kind === 'line'
              ? { kind: 'line' as const, start: toNumPt(s.start), ...(s.end ? { end: toNumPt(s.end) } : {}) }
              : {
                  kind: 'arc' as const,
                  start: toNumPt(s.start),
                  ...(s.end ? { end: toNumPt(s.end) } : {}),
                  center: toNumPt(s.center),
                  direction: s.direction,
                },
          ),
          ...(!node.closed && lastSeg.end ? { end: toNumPt(lastSeg.end) } : {}),
          ...(node.plane ? { plane: node.plane } : {}),
        };
        const skId = nextSketchId();
        if (!emitEnclosureSketch(synthSk, skId, params, lines)) return false;
        srcArg = `from=${skId}`;
      }
    } else if (node.path?.length) {
      srcArg = `path=[${node.path.map((p) => fmt2D(p, params)).join(', ')}]`;
    } else {
      return false;
    }
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const ang = node.angle ?? node.angleDegrees;
    const parts = [
      `sheet_path_flange ${id}`,
      srcArg,
      node.closed !== undefined ? `closed=${node.closed}` : '',
      node.side ? `side=${node.side}` : '',
      node.direction ? `dir=${node.direction}` : '',
      node.width !== undefined ? `width=${fmtNum(numDim(node.width, params))}` : '',
      node.length !== undefined ? `len=${fmtNum(numDim(node.length, params))}` : '',
      ang !== undefined ? `angle=${fmtNum(ang)}` : '',
      node.thickness !== undefined ? `t=${fmtNum(numDim(node.thickness, params))}` : '',
      node.bendRadius !== undefined ? `r=${fmtNum(numDim(node.bendRadius, params))}` : '',
      node.kFactor !== undefined ? `k=${fmtNum(node.kFactor)}` : '',
      node.measure ? `measure=${node.measure}` : '',
      node.position ? `position=${node.position}` : '',
    ].filter(Boolean);
    lines.push(`${parts.join(' ')}${transformSuffix(rot, at)}${suffix}`);
    return true;
  }

  if (node.kind === 'frame-clamp') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `frame_clamp ${id} on ${parentId}${fmtMemberArg(node.parent)}`,
      fmtSemanticPlanarFace(doc, node.parent, node.face),
      `center=${fmt2D(node.center, params)}`,
      node.style ? `style=${node.style}` : '',
      `tube_d=${fmtNum(numDim(node.tubeDiameter, params))}`,
      `band_w=${fmtNum(numDim(node.bandWidth, params))}`,
      `t=${fmtNum(numDim(node.thickness, params))}`,
      `ear_len=${fmtNum(numDim(node.earLength, params))}`,
      node.boltHoleDiameter !== undefined ? `bolt_d=${fmtNum(numDim(node.boltHoleDiameter, params))}` : '',
      node.standoff !== undefined ? `standoff=${fmtNum(numDim(node.standoff, params))}` : '',
      node.angle !== undefined ? `angle=${fmtNum(node.angle)}` : '',
      node.join !== undefined ? `join=${node.join}` : '',
    ].filter(Boolean);
    const tSuffix = transformSuffix(rot, at);
    lines.push(`${parts.join(' ')}${suffix}`);
    if (tSuffix) lines.push(`transform ${id}${tSuffix}`);
    return true;
  }

  if (node.kind === 'frame-lug') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `frame_lug ${id} on ${parentId}${fmtMemberArg(node.parent)}`,
      fmtSemanticPlanarFace(doc, node.parent, node.face),
      `center=${fmt2D(node.center, params)}`,
      node.style ? `style=${node.style}` : '',
      `w=${fmtNum(numDim(node.width, params))}`,
      `h=${fmtNum(numDim(node.height, params))}`,
      `t=${fmtNum(numDim(node.thickness, params))}`,
      `hole_d=${fmtNum(numDim(node.holeDiameter, params))}`,
      node.clevisGap !== undefined ? `clevis_gap=${fmtNum(numDim(node.clevisGap, params))}` : '',
      node.angle !== undefined ? `angle=${fmtNum(node.angle)}` : '',
      node.join !== undefined ? `join=${node.join}` : '',
    ].filter(Boolean);
    const tSuffix = transformSuffix(rot, at);
    lines.push(`${parts.join(' ')}${suffix}`);
    if (tSuffix) lines.push(`transform ${id}${tSuffix}`);
    return true;
  }

  if (node.kind === 'frame-splice') {
    const parentId = bodyIdOfNode.get(node.parent.node);
    if (!parentId) return false;
    const { terminalIdx, rot, at } = foldTransformChain(i);
    const { id, suffix } = lookSuffixFor(terminalIdx);
    bodyIdOfNode.set(i, id);
    bodyIdOfNode.set(terminalIdx, id);
    const parts = [
      `frame_splice ${id} on ${parentId}${fmtMemberArg(node.parent)}`,
      fmtSemanticPlanarFace(doc, node.parent, node.face),
      `center=${fmt2D(node.center, params)}`,
      `len=${fmtNum(numDim(node.length, params))}`,
      `w=${fmtNum(numDim(node.width, params))}`,
      `t=${fmtNum(numDim(node.thickness, params))}`,
      node.chamfer !== undefined ? `chamfer=${fmtNum(numDim(node.chamfer, params))}` : '',
      `bolt_d=${fmtNum(numDim(node.boltDiameter, params))}`,
      node.boltsPerSide !== undefined ? `bolts_per_side=${node.boltsPerSide}` : '',
      node.boltRows !== undefined ? `rows=${node.boltRows}` : '',
      node.seamSpan !== undefined ? `seam_span=${fmtNum(numDim(node.seamSpan, params))}` : '',
      node.boltPitch !== undefined ? `pitch=${fmtNum(numDim(node.boltPitch, params))}` : '',
      node.rowGauge !== undefined ? `row_gauge=${fmtNum(numDim(node.rowGauge, params))}` : '',
      node.angle !== undefined ? `angle=${fmtNum(node.angle)}` : '',
      node.join !== undefined ? `join=${node.join}` : '',
    ].filter(Boolean);
    const tSuffix = transformSuffix(rot, at);
    lines.push(`${parts.join(' ')}${suffix}`);
    if (tSuffix) lines.push(`transform ${id}${tSuffix}`);
    return true;
  }

  return false;
}
