import {
  bodyKey,
  emptyDoc,
  prefixDoc,
  type LoftSection,
  type ModelNode,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { evaluateBarocadExpr } from '../expr.js';
import { layoutVectorTextStrokes } from '../glyphs.js';
import type { BarocadFaceDirection, BarocadMaterialDef } from '../types.js';
import {
  assertAllowedKvKeys,
  axisPlane,
  buildFacePlane,
  clamp,
  dot3,
  formatKernelEvalError,
  parseColor,
  parseIdent,
  parseKvArgs,
  parseQuotedString,
  parseShellOpenTokens,
  parseVec2,
  parseVec3,
  rotateEulerXYZ,
} from './parseHelpers.js';
import {
  buildHelixSweepCurvePath,
  filterTargetEdges,
  getUpstreamNodeRefs,
  remapNodeRefs,
} from './pathAndSweepBuilders.js';
import { buildOffsetAnalyticSectionSketch } from './sketchBuilders.js';
import {
  GRAZING_MICRO_SHIFTS_MM,
  GRAZING_SUBTRACT_ERROR_RE,
  SHELL_OPEN_DIRS,
  VALID_EDGE_FILTERS,
  VALID_FACE_DIRECTIONS,
  VALID_SHELL_KEYS,
  type BarocadEdgeFilter,
  type BodyRecord,
  type GeometryScopeSpec,
  type SliceBody,
  type SliceEvaluatorContext,
  type SliceResult,
} from './types.js';

export function createSliceEvaluatorContext(
  nodes: ModelNode[],
  paramEnv: Record<string, number>,
  warnings: string[],
  materialsMap: Map<string, BarocadMaterialDef>,
): SliceEvaluatorContext {
  const pushNode = (node: ModelNode): number => {
    nodes.push(node);
    return nodes.length - 1;
  };

  const sliceCache = new Map<number, SliceResult>();

  const buildNodeSliceDoc = (
    rootIndices: readonly number[],
    extraNode?: ModelNode,
  ): { subDoc: StudioDoc; targetIdx: number; targetKey: string } => {
    const visited = new Set<number>();
    const stack: number[] = [...rootIndices];
    if (extraNode) {
      for (const ref of getUpstreamNodeRefs(extraNode)) stack.push(ref);
    }
    while (stack.length > 0) {
      const idx = stack.pop()!;
      if (idx < 0 || idx >= nodes.length || visited.has(idx)) continue;
      visited.add(idx);
      for (const ref of getUpstreamNodeRefs(nodes[idx])) {
        if (!visited.has(ref)) stack.push(ref);
      }
    }
    const sorted = [...visited].sort((a, b) => a - b);
    const oldToNew = new Map<number, number>();
    const subNodes: ModelNode[] = [];
    for (const oldIdx of sorted) {
      oldToNew.set(oldIdx, subNodes.length);
      const remapped = remapNodeRefs(nodes[oldIdx], oldToNew);
      const id = (nodes[oldIdx] as { id?: string }).id ?? `n${oldIdx}`;
      subNodes.push({ ...(remapped as Record<string, unknown>), id } as ModelNode);
    }
    let targetIdx: number;
    if (extraNode) {
      const remappedExtra = remapNodeRefs(extraNode, oldToNew);
      const id = (extraNode as { id?: string }).id ?? `n${nodes.length}`;
      subNodes.push({ ...(remappedExtra as Record<string, unknown>), id } as ModelNode);
      targetIdx = subNodes.length - 1;
    } else {
      targetIdx = oldToNew.get(rootIndices[0])!;
    }
    const subDoc = prefixDoc({ ...emptyDoc(), parameters: { ...paramEnv }, nodes: subNodes }, subNodes.length);
    const targetKey = bodyKey({ node: targetIdx, side: 'solid' }, subDoc.nodes);
    return { subDoc, targetIdx, targetKey };
  };

  const evaluateTargetSlice = (targetNodeIdx: number): SliceResult => {
    const cached = sliceCache.get(targetNodeIdx);
    if (cached) return cached;
    const { subDoc, targetKey } = buildNodeSliceDoc([targetNodeIdx]);
    const probeEval = evaluateDoc(subDoc, 1);
    let result: SliceResult;
    if (!probeEval.ok) {
      result = { ok: false, errorMessage: formatKernelEvalError(probeEval.error) };
    } else {
      const targetBody =
        probeEval.bodies.find((b) => b.key === targetKey) ??
        (probeEval.bodies.length === 1 ? probeEval.bodies[0] : undefined);
      result = targetBody
        ? { ok: true, body: targetBody }
        : { ok: false, errorMessage: 'Target body produced 0 solid bodies' };
    }
    sliceCache.set(targetNodeIdx, result);
    return result;
  };

  const tryExtraNodeSlice = (extraNode: ModelNode): SliceResult => {
    const { subDoc, targetKey } = buildNodeSliceDoc([], extraNode);
    const probeEval = evaluateDoc(subDoc, 1);
    if (!probeEval.ok) {
      return { ok: false, errorMessage: formatKernelEvalError(probeEval.error) };
    }
    if (probeEval.bodies.length === 0) {
      return { ok: false, errorMessage: 'Operation produced 0 solid bodies' };
    }
    const targetBody = probeEval.bodies.find((b) => b.key === targetKey) ?? probeEval.bodies[0];
    return { ok: true, body: targetBody };
  };

  const isWatertightSliceBody = (body: SliceBody): boolean =>
    Boolean(
      body.mesh &&
        body.mesh.positions.length > 0 &&
        (body.volume === null || (Number.isFinite(body.volume) && body.volume > 0)) &&
        body.mesh.edges.every((e) => !e.boundary),
    );

  const pushRobustDifferenceNode = (
    parentNodeIdx: number,
    toolNodeIdx: number,
    toolId: string,
  ): number => {
    const baseDiffNode: ModelNode = {
      kind: 'difference',
      parent: { node: parentNodeIdx, side: 'solid' },
      tool: { node: toolNodeIdx, side: 'solid' },
    };
    const baseProbe = tryExtraNodeSlice(baseDiffNode);
    if (baseProbe.ok && isWatertightSliceBody(baseProbe.body)) {
      const diffIdx = pushNode(baseDiffNode);
      sliceCache.set(diffIdx, { ok: true, body: baseProbe.body });
      return diffIdx;
    }
    if (!baseProbe.ok && GRAZING_SUBTRACT_ERROR_RE.test(baseProbe.errorMessage)) {
      const parentSlice = evaluateTargetSlice(parentNodeIdx);
      if (parentSlice.ok) {
        for (const delta of GRAZING_MICRO_SHIFTS_MM) {
          const shiftedToolIdx = pushNode({
            kind: 'translate',
            parent: { node: toolNodeIdx, side: 'solid' },
            offset: [delta[0], delta[1], delta[2]],
          });
          const shiftedDiffNode: ModelNode = {
            kind: 'difference',
            parent: { node: parentNodeIdx, side: 'solid' },
            tool: { node: shiftedToolIdx, side: 'solid' },
          };
          const shiftedProbe = tryExtraNodeSlice(shiftedDiffNode);
          if (shiftedProbe.ok && isWatertightSliceBody(shiftedProbe.body)) {
            const diffIdx = pushNode(shiftedDiffNode);
            sliceCache.set(diffIdx, { ok: true, body: shiftedProbe.body });
            warnings.push(
              `Auto-shifted grazing subtract tool "${toolId}" by 0.025 mm to resolve tangent boundary contact`,
            );
            return diffIdx;
          }
          nodes.pop();
        }
      }
    }
    return pushNode(baseDiffNode);
  };

  const applyTransforms = (startIdx: number, rot: [number, number, number], at: [number, number, number]): number => {
    let cur = startIdx;
    const axes: readonly ['x' | 'y' | 'z', number][] = [['x', rot[0]], ['y', rot[1]], ['z', rot[2]]];
    for (const [axis, angle] of axes) {
      if (Math.abs(angle) > 1e-6) {
        cur = pushNode({ kind: 'rotate', parent: { node: cur, side: 'solid' }, axis, angle, pivot: [0, 0, 0] });
      }
    }
    if (Math.abs(at[0]) > 1e-6 || Math.abs(at[1]) > 1e-6 || Math.abs(at[2]) > 1e-6) {
      cur = pushNode({ kind: 'translate', parent: { node: cur, side: 'solid' }, offset: at });
    }
    return cur;
  };

  const resolveAppearance = (
    kv: Record<string, string>,
    scope: { defaultColor?: string; defaultMaterial?: BarocadMaterialDef },
  ): { color?: string; material?: BarocadMaterialDef } => {
    const matName = parseIdent(kv.material);
    const mat = matName ? materialsMap.get(matName) : undefined;
    if (matName && !mat) {
      throw new Error(`Unknown material "${matName}"`);
    }
    const explicitColor = parseColor(kv.color);
    const resolvedMat = mat ?? scope.defaultMaterial;
    const color = explicitColor ?? resolvedMat?.base ?? scope.defaultColor;
    return { color, material: resolvedMat };
  };

  return {
    nodes,
    paramEnv,
    warnings,
    materialsMap,
    pushNode,
    buildNodeSliceDoc,
    evaluateTargetSlice,
    tryExtraNodeSlice,
    pushRobustDifferenceNode,
    applyTransforms,
    resolveAppearance,
  };
}

export function tryEmitBodyModifierStatement(
  lineNo: number,
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
): boolean {
  const draftMatch = text.match(/^draft\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (draftMatch) {
    const [, targetId, rest] = draftMatch;
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in draft`);
    const kv = parseKvArgs(rest);
    const angle = evaluateBarocadExpr(kv.angle ?? '', env);
    if (!Number.isFinite(angle) || Math.abs(angle) <= 1e-6 || angle < -45 || angle > 45) {
      throw new Error('draft requires non-zero angle in [-45, 45] degrees');
    }
    const axisRaw = (kv.axis?.toLowerCase() ?? 'z') as 'x' | 'y' | 'z';
    if (axisRaw !== 'x' && axisRaw !== 'y' && axisRaw !== 'z') {
      throw new Error(`Invalid draft axis "${kv.axis}" (expected x | y | z)`);
    }
    const pullVec: readonly [number, number, number] = axisRaw === 'x'
      ? [1, 0, 0]
      : axisRaw === 'y'
        ? [0, 1, 0]
        : [0, 0, 1];
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) {
      throw new Error(`Could not evaluate "${targetId}" for draft face selection: ${slice.errorMessage}`);
    }
    const targetBody = slice.body;
    const sideFaces: string[] = [];
    for (const face of targetBody.mesh.faces) {
      if (!face.name || !face.normal) continue;
      if (face.kind !== 'plane') continue;
      if (Math.abs(dot3(face.normal, pullVec)) < 0.15) {
        if (!sideFaces.includes(face.name)) sideFaces.push(face.name);
      }
    }
    if (sideFaces.length === 0) {
      throw new Error(`Could not find side faces on "${targetId}" for draft along ${axisRaw}`);
    }
    const draftIdx = ctx.pushNode({
      kind: 'draft',
      parent: { node: target.nodeIdx, side: 'solid' },
      faces: sideFaces,
      angle,
      pull: axisRaw,
    });
    localBodies.set(targetId, { ...target, nodeIdx: draftIdx, loftMeta: undefined });
    return true;
  }

  const mirrorMatch = text.match(/^mirror\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:from\s+)?([A-Za-z_][A-Za-z0-9_]*)\s+(?:across|plane=)\s*(xy|xz|yz)\b(.*)$/i);
  if (mirrorMatch) {
    const [, id, targetId, planeRaw, rest] = mirrorMatch;
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in mirror`);
    const plane = planeRaw.toLowerCase() as 'xy' | 'xz' | 'yz';
    const kv = parseKvArgs(rest);
    const mirrorIdx = ctx.pushNode({
      kind: 'mirror',
      parent: { node: target.nodeIdx, side: 'solid' },
      plane,
      keep: true,
    });
    target.consumed = true;
    const finalIdx = ctx.applyTransforms(mirrorIdx, parseVec3(kv.rot, env, [0, 0, 0]), parseVec3(kv.at, env, [0, 0, 0]));
    const look = kv.color || kv.material ? ctx.resolveAppearance(kv, scope) : { color: target.color, material: target.material };
    localBodies.set(id, { nodeIdx: finalIdx, rootIdx: target.rootIdx, color: look.color, material: look.material });
    return true;
  }

  const threadMatch = text.match(/^thread\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (threadMatch) {
    const [, targetId, rest] = threadMatch;
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in thread`);
    const kv = parseKvArgs(rest);
    const d = evaluateBarocadExpr(kv.d ?? kv.diameter ?? '', env);
    const pitch = evaluateBarocadExpr(kv.pitch ?? kv.p ?? '', env);
    const length = evaluateBarocadExpr(kv.length ?? kv.len ?? kv.l ?? '', env);
    if (!Number.isFinite(d) || !Number.isFinite(pitch) || !Number.isFinite(length)) {
      throw new Error('thread requires finite d, pitch, and length');
    }
    if (d <= 0 || pitch <= 0 || length <= 0) {
      throw new Error('thread requires positive d, pitch, and length');
    }
    if (pitch >= d * 0.5) {
      throw new Error(`thread pitch (${pitch}) must be strictly less than d * 0.5 (${d * 0.5})`);
    }
    if (length < pitch) {
      throw new Error(`thread length (${length}) must be at least one full pitch (${pitch})`);
    }
    const turns = length / pitch;
    if (turns > 40) {
      throw new Error('thread length / pitch must not exceed 40 turns');
    }
    let internal = false;
    if (kv.internal !== undefined) {
      const iv = kv.internal.replace(/^["']|["']$/g, '').trim().toLowerCase();
      if (iv !== 'true' && iv !== 'false') {
        throw new Error(`Invalid thread internal="${kv.internal}" (expected true | false)`);
      }
      internal = iv === 'true';
    }
    const axisRaw = (kv.axis?.toLowerCase() ?? 'z') as 'x' | 'y' | 'z';
    if (axisRaw !== 'x' && axisRaw !== 'y' && axisRaw !== 'z') {
      throw new Error(`Invalid thread axis "${kv.axis}" (expected x | y | z)`);
    }
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) {
      throw new Error(`Could not evaluate "${targetId}" for thread placement: ${slice.errorMessage}`);
    }
    const b = slice.body.mesh.bounds;
    const at: [number, number, number] = kv.at !== undefined
      ? parseVec3(kv.at, env, [0, 0, 0])
      : [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
    const halfX = axisRaw === 'x' ? length / 2 : d / 2;
    const halfY = axisRaw === 'y' ? length / 2 : d / 2;
    const halfZ = axisRaw === 'z' ? length / 2 : d / 2;
    const overlapsTarget =
      at[0] + halfX > b.min[0] + 1e-6 &&
      at[0] - halfX < b.max[0] - 1e-6 &&
      at[1] + halfY > b.min[1] + 1e-6 &&
      at[1] - halfY < b.max[1] - 1e-6 &&
      at[2] + halfZ > b.min[2] + 1e-6 &&
      at[2] - halfZ < b.max[2] - 1e-6;
    if (!overlapsTarget) {
      throw new Error(`thread on "${targetId}" does not intersect target body bounds`);
    }
    const axisRot: [number, number, number] =
      axisRaw === 'x' ? [0, 90, 0] : axisRaw === 'y' ? [-90, 0, 0] : [0, 0, 0];

    let nextIdx: number;
    if (internal) {
      const threadNodeIdx = ctx.pushNode({
        kind: 'thread',
        diameter: d,
        pitch,
        center: [0, 0],
        seat: length / 2,
        length,
        form: 'helical',
      });
      const orientedThreadIdx = ctx.applyTransforms(threadNodeIdx, axisRot, at);
      nextIdx = ctx.pushNode({
        kind: 'difference',
        parent: { node: target.nodeIdx, side: 'solid' },
        tool: { node: orientedThreadIdx, side: 'solid' },
      });
    } else {
      const majorR = d / 2;
      const wireR = Math.min(pitch * 0.28, majorR * 0.45);
      const ridgePath = buildHelixSweepCurvePath(majorR, pitch, turns, false, 4);
      const skIdx = ctx.pushNode({
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: wireR,
        plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      });
      const ridgeIdx = ctx.pushNode({
        kind: 'sweep-curve',
        sketch: skIdx,
        name: `${targetId}_thread`,
        path: ridgePath,
      });
      const orientedRidgeIdx = ctx.applyTransforms(ridgeIdx, axisRot, at);
      nextIdx = ctx.pushNode({
        kind: 'union',
        left: { node: target.nodeIdx, side: 'solid' },
        right: { node: orientedRidgeIdx, side: 'solid' },
      });
    }
    localBodies.set(targetId, { ...target, nodeIdx: nextIdx, loftMeta: undefined });
    return true;
  }

  const textOpMatch = text.match(/^(emboss|engrave)\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (textOpMatch) {
    const [, opRaw, targetId, rest] = textOpMatch;
    const op = opRaw.toLowerCase() as 'emboss' | 'engrave';
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in ${op}`);
    const kv = parseKvArgs(rest);
    const label = parseQuotedString(kv.text);
    if (!label || label.trim().length === 0) {
      throw new Error(`${op} requires non-empty text="..."`);
    }
    const depth = evaluateBarocadExpr(kv.depth ?? kv.d ?? '', env);
    if (!Number.isFinite(depth) || depth <= 0) {
      throw new Error(`${op} requires positive finite depth`);
    }
    const size = kv.size !== undefined ? evaluateBarocadExpr(kv.size, env) : 6;
    if (!Number.isFinite(size) || size <= 0) {
      throw new Error(`${op} requires positive finite size`);
    }
    const faceRaw = (kv.face ? kv.face.replace(/^["']|["']$/g, '').trim().toLowerCase() : 'top') as BarocadFaceDirection;
    if (!VALID_FACE_DIRECTIONS.has(faceRaw)) {
      throw new Error(`Invalid ${op} face "${kv.face}" (expected top | bottom | front | back | left | right)`);
    }
    const offset2D: [number, number] = kv.at !== undefined ? parseVec2(kv.at, env) : [0, 0];
    const strokes = layoutVectorTextStrokes(label, size, offset2D);
    if (strokes.length === 0) {
      throw new Error(`${op} text "${label}" produced no drawable strokes`);
    }
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) {
      throw new Error(`Could not evaluate "${targetId}" for ${op} face placement: ${slice.errorMessage}`);
    }
    const bounds = slice.body.mesh.bounds;
    const normalAxisIdx: 0 | 1 | 2 =
      faceRaw === 'front' || faceRaw === 'back' ? 0 : faceRaw === 'left' || faceRaw === 'right' ? 1 : 2;
    const faceSpan = Math.max(1e-6, bounds.max[normalAxisIdx] - bounds.min[normalAxisIdx]);
    const baseMargin = Math.min(0.2, Math.max(0.05, depth * 0.5));
    const margin = op === 'emboss' ? Math.min(baseMargin, faceSpan * 0.45) : baseMargin;
    const plane = op === 'emboss'
      ? buildFacePlane(bounds, faceRaw, -margin)
      : buildFacePlane(bounds, faceRaw, -depth);
    const extHeight = depth + margin;

    let curIdx = target.nodeIdx;
    for (const stroke of strokes) {
      const skNode: Extract<ModelNode, { kind: 'sketch' }> =
        stroke.kind === 'rect'
          ? {
              kind: 'sketch',
              profile: 'rectangle',
              min: [stroke.min[0], stroke.min[1]],
              max: [stroke.max[0], stroke.max[1]],
              plane,
            }
          : {
              kind: 'sketch',
              profile: 'polygon',
              points: stroke.points.map((p) => [p[0], p[1]] as [number, number]),
              plane,
            };
      const skIdx = ctx.pushNode(skNode);
      const extIdx = ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: extHeight });
      curIdx = op === 'emboss'
        ? ctx.pushNode({ kind: 'union', left: { node: curIdx, side: 'solid' }, right: { node: extIdx, side: 'solid' } })
        : ctx.pushNode({ kind: 'difference', parent: { node: curIdx, side: 'solid' }, tool: { node: extIdx, side: 'solid' } });
    }
    localBodies.set(targetId, { ...target, nodeIdx: curIdx, loftMeta: undefined });
    return true;
  }

  const boolMatch = text.match(/^(union|subtract|intersect)\s+([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?$/i);
  if (boolMatch) {
    const [, opRaw, aId, bId, asId] = boolMatch;
    const a = localBodies.get(aId);
    const b = localBodies.get(bId);
    if (!a) throw new Error(`Unknown body "${aId}"`);
    if (!b) throw new Error(`Unknown body "${bId}"`);
    const op = opRaw.toLowerCase();
    const nodeIdx = op === 'subtract'
      ? ctx.pushRobustDifferenceNode(a.nodeIdx, b.nodeIdx, bId)
      : ctx.pushNode({
          kind: op === 'union' ? 'union' : 'intersect',
          left: { node: a.nodeIdx, side: 'solid' },
          right: { node: b.nodeIdx, side: 'solid' },
        });
    b.consumed = true;
    if (asId && asId !== aId) a.consumed = true;
    localBodies.set(asId ?? aId, { nodeIdx, rootIdx: a.rootIdx, color: a.color, material: a.material });
    return true;
  }

  const shellMatch = text.match(/^shell\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (shellMatch) {
    const [, targetId, rest] = shellMatch;
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in shell`);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_SHELL_KEYS, 'shell');
    const thickness = evaluateBarocadExpr(kv.t ?? kv.thickness ?? '', env);
    if (!Number.isFinite(thickness) || thickness <= 0) throw new Error('shell requires positive t');
    const openTokens = parseShellOpenTokens(kv.open);

    const canUseLoftShellFastPath =
      openTokens.length > 0 &&
      target.loftMeta !== undefined &&
      target.loftMeta.planeName === 'xy' &&
      target.loftMeta.transforms.every((tr) => Math.abs(tr.rot[0]) <= 1e-6 && Math.abs(tr.rot[1]) <= 1e-6) &&
      openTokens.every((tok) => tok === 'top' || tok === 'bottom');
    if (canUseLoftShellFastPath && target.loftMeta) {
      const lm = target.loftMeta;
      const sorted = [...lm.sections].sort((a, b) => a.z - b.z);
      const openTop = openTokens.includes('top');
      const openBottom = openTokens.includes('bottom');
      const innerBottomZ = openBottom ? sorted[0].z - 0.5 : sorted[0].z + thickness;
      const innerTopZ = openTop ? sorted[sorted.length - 1].z + 0.5 : sorted[sorted.length - 1].z - thickness;
      if (!(innerTopZ - innerBottomZ > 0.5)) {
        throw new Error(`shell thickness ${thickness} mm exceeds loft height`);
      }
      const innerLoftSections: LoftSection[] = [];
      for (let si = 0; si < sorted.length; si++) {
        const sec = sorted[si];
        let z = sec.z;
        if (si === 0) {
          z = innerBottomZ;
        } else if (si === sorted.length - 1) {
          z = innerTopZ;
        } else {
          const minAllowed = innerBottomZ + 0.25 * si;
          const maxAllowed = innerTopZ - 0.25 * (sorted.length - 1 - si);
          z = clamp(z, minAllowed, maxAllowed);
        }
        const skNode = buildOffsetAnalyticSectionSketch(sec, thickness);
        const skIdx = ctx.pushNode(skNode);
        innerLoftSections.push({ sketch: skIdx, z });
      }
      const innerLoftIdx = ctx.pushNode({
        kind: 'loft',
        sections: innerLoftSections,
        ...(lm.smooth ? { smooth: true } : {}),
      });
      let innerOrientedIdx = innerLoftIdx;
      if (lm.planeName === 'xz') {
        innerOrientedIdx = ctx.applyTransforms(innerLoftIdx, [90, 0, 0], [0, 0, 0]);
      } else if (lm.planeName === 'yz') {
        innerOrientedIdx = ctx.applyTransforms(innerLoftIdx, [90, 0, 90], [0, 0, 0]);
      }
      let innerFinalIdx = innerOrientedIdx;
      for (const tr of lm.transforms) {
        innerFinalIdx = ctx.applyTransforms(innerFinalIdx, tr.rot, tr.at);
      }
      const diffIdx = ctx.pushNode({
        kind: 'difference',
        parent: { node: target.nodeIdx, side: 'solid' },
        tool: { node: innerFinalIdx, side: 'solid' },
      });
      localBodies.set(targetId, { ...target, nodeIdx: diffIdx, loftMeta: undefined });
      return true;
    }

    const openFaces: string[] = [];
    if (openTokens.length > 0) {
      const slice = ctx.evaluateTargetSlice(target.nodeIdx);
      if (!slice.ok) {
        throw new Error(`Could not evaluate "${targetId}" for shell face selection: ${slice.errorMessage}`);
      }
      const targetBody = slice.body;
      const distinctBodyFaceNames = new Set<string>();
      for (const face of targetBody.mesh.faces) {
        if (face.name) distinctBodyFaceNames.add(face.name);
      }
      for (const tok of openTokens) {
        const dir = SHELL_OPEN_DIRS[tok];
        let bestFaceName: string | undefined;
        let bestProj = -Infinity;
        for (const face of targetBody.mesh.faces) {
          if (!face.name || !face.normal || !face.centroid) continue;
          if (dot3(face.normal, dir) > 0.85) {
            const proj = dot3(face.centroid, dir);
            if (proj > bestProj) {
              bestProj = proj;
              bestFaceName = face.name;
            }
          }
        }
        if (!bestFaceName) {
          let bestFallScore = -Infinity;
          for (const face of targetBody.mesh.faces) {
            if (!face.name || !face.normal || !face.centroid) continue;
            const nd = dot3(face.normal, dir);
            if (nd > 0.55) {
              const score = nd * 1e4 + dot3(face.centroid, dir);
              if (score > bestFallScore) {
                bestFallScore = score;
                bestFaceName = face.name;
              }
            }
          }
        }
        if (!bestFaceName) {
          throw new Error(`Could not find "${tok}" face on "${targetId}" for shell`);
        }
        if (openFaces.includes(bestFaceName)) {
          throw new Error(
            `shell open face "${tok}" resolved to already-selected face "${bestFaceName}" on "${targetId}"`,
          );
        }
        openFaces.push(bestFaceName);
      }
      if (distinctBodyFaceNames.size > 0 && openFaces.length >= distinctBodyFaceNames.size) {
        throw new Error(
          `shell cannot open all ${distinctBodyFaceNames.size} faces of "${targetId}"`,
        );
      }
    }
    const shellIdx = ctx.pushNode({
      kind: 'shell',
      parent: { node: target.nodeIdx, side: 'solid' },
      thickness,
      open: openFaces,
    });
    localBodies.set(targetId, { ...target, nodeIdx: shellIdx, loftMeta: undefined });
    return true;
  }

  const holeMatch = text.match(/^hole\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (holeMatch) {
    const [, targetId, rest] = holeMatch;
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in hole`);
    const kv = parseKvArgs(rest);
    const d = kv.d ?? kv.diameter
      ? evaluateBarocadExpr(kv.d ?? kv.diameter, env)
      : kv.r ?? kv.radius
        ? evaluateBarocadExpr(kv.r ?? kv.radius, env) * 2
        : NaN;
    if (!Number.isFinite(d) || d <= 0) throw new Error('hole requires positive d');
    const radius = d / 2;
    const axisRaw = (kv.axis?.toLowerCase() ?? 'z') as 'x' | 'y' | 'z';
    if (axisRaw !== 'x' && axisRaw !== 'y' && axisRaw !== 'z') {
      throw new Error(`Invalid hole axis "${kv.axis}" (expected x | y | z)`);
    }
    const at = parseVec3(kv.at, env, [0, 0, 0]);
    const through = kv.through === 'true' || kv.depth === undefined;
    const depth = kv.depth !== undefined ? evaluateBarocadExpr(kv.depth, env) : undefined;
    if (depth !== undefined && (!Number.isFinite(depth) || depth <= 0)) {
      throw new Error('hole requires positive depth');
    }
    const cbD = kv.cb_d !== undefined ? evaluateBarocadExpr(kv.cb_d, env) : undefined;
    const cbDepth = kv.cb_depth !== undefined ? evaluateBarocadExpr(kv.cb_depth, env) : undefined;
    if ((cbD !== undefined) !== (cbDepth !== undefined)) {
      throw new Error('hole counterbore requires both cb_d and cb_depth');
    }
    if (cbD !== undefined && cbDepth !== undefined && (cbD <= d || cbDepth <= 0)) {
      throw new Error('hole counterbore requires cb_d > d and cb_depth > 0');
    }
    const center: [number, number] = axisRaw === 'x'
      ? [at[1], at[2]]
      : axisRaw === 'y'
        ? [at[0], at[2]]
        : [at[0], at[1]];
    const side = kv.side === 'min' || kv.side === 'max' ? kv.side : undefined;
    const holeNode: ModelNode = {
      kind: 'hole',
      parent: { node: target.nodeIdx, side: 'solid' },
      center,
      radius,
      axis: axisRaw,
      ...(side ? { side } : {}),
      ...(through ? { to: 'through' } : { depth }),
      ...(cbD !== undefined && cbDepth !== undefined ? { counterbore: { diameter: cbD, depth: cbDepth } } : {}),
    };
    const tryHoleRes = ctx.tryExtraNodeSlice(holeNode);
    if (tryHoleRes.ok) {
      localBodies.set(targetId, { ...target, nodeIdx: ctx.pushNode(holeNode), loftMeta: undefined });
    } else {
      const slice = ctx.evaluateTargetSlice(target.nodeIdx);
      const bounds = slice.ok ? slice.body.mesh.bounds : undefined;
      const axisIdx = axisRaw === 'x' ? 0 : axisRaw === 'y' ? 1 : 2;
      const minBound = bounds ? bounds.min[axisIdx] : at[axisIdx] - 50;
      const maxBound = bounds ? bounds.max[axisIdx] : at[axisIdx] + 50;
      const span = Math.max(1, maxBound - minBound);
      const margin = 2;
      const startCoord = through
        ? minBound - margin
        : side === 'min'
          ? minBound - margin
          : maxBound - (depth ?? span);
      const cylHeight = through ? span + margin * 2 : (depth ?? span) + margin;
      const cylOrigin: [number, number, number] = axisRaw === 'x'
        ? [startCoord, at[1], at[2]]
        : axisRaw === 'y'
          ? [at[0], startCoord, at[2]]
          : [at[0], at[1], startCoord];
      const skIdx = ctx.pushNode({
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius,
        plane: axisPlane(axisRaw, cylOrigin),
      });
      const extIdx = ctx.pushNode({ kind: 'extrude', sketch: skIdx, height: cylHeight });
      let curIdx = ctx.pushRobustDifferenceNode(target.nodeIdx, extIdx, `${targetId}_hole`);
      if (cbD !== undefined && cbDepth !== undefined) {
        const cbStart = side === 'min' ? minBound - margin : maxBound - cbDepth;
        const cbOrigin: [number, number, number] = axisRaw === 'x'
          ? [cbStart, at[1], at[2]]
          : axisRaw === 'y'
            ? [at[0], cbStart, at[2]]
            : [at[0], at[1], cbStart];
        const cbSkIdx = ctx.pushNode({
          kind: 'sketch',
          profile: 'circle',
          center: [0, 0],
          radius: cbD / 2,
          plane: axisPlane(axisRaw, cbOrigin),
        });
        const cbExtIdx = ctx.pushNode({ kind: 'extrude', sketch: cbSkIdx, height: cbDepth + margin });
        curIdx = ctx.pushNode({
          kind: 'difference',
          parent: { node: curIdx, side: 'solid' },
          tool: { node: cbExtIdx, side: 'solid' },
        });
      }
      localBodies.set(targetId, { ...target, nodeIdx: curIdx, loftMeta: undefined });
    }
    return true;
  }

  const patternMatch = text.match(/^pattern\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:from\s+)?([A-Za-z_][A-Za-z0-9_]*)\s+(linear|circular)\b(.*)$/i);
  if (patternMatch) {
    const [, id, targetId, modeRaw, rest] = patternMatch;
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in pattern`);
    const kv = parseKvArgs(rest);
    const mode = modeRaw.toLowerCase() as 'linear' | 'circular';
    const countRaw = evaluateBarocadExpr(kv.count ?? '', env);
    const count = Math.round(countRaw);
    if (!Number.isFinite(countRaw) || Math.abs(countRaw - count) > 1e-6 || count < 2 || count > 64) {
      throw new Error('pattern requires integer count between 2 and 64');
    }
    const localRot = parseVec3(kv.rot, env, [0, 0, 0]);
    const localAt = parseVec3(kv.at, env, [0, 0, 0]);
    let patIdx: number;
    let partCount: number | undefined;
    let instanceTransformed = false;
    if (mode === 'linear') {
      const rawStep = parseVec3(kv.step, env, [0, 0, 0]);
      const separate = kv.separate === 'true';
      let seedNodeIdx = target.nodeIdx;
      let step = rawStep;
      if (separate) {
        seedNodeIdx = ctx.applyTransforms(seedNodeIdx, localRot, localAt);
        step = rotateEulerXYZ(step, localRot);
        seedNodeIdx = ctx.applyTransforms(seedNodeIdx, scope.instanceRot, scope.instanceAt);
        step = rotateEulerXYZ(step, scope.instanceRot);
        instanceTransformed = true;
      }
      const spacing = Math.hypot(step[0], step[1], step[2]);
      if (!(spacing > 1e-6)) throw new Error('pattern linear requires non-zero step=[dx,dy,dz]');
      const ax = Math.abs(step[0]);
      const ay = Math.abs(step[1]);
      const az = Math.abs(step[2]);
      const axis: 'x' | 'y' | 'z' = ax >= ay && ax >= az ? 'x' : ay >= az ? 'y' : 'z';
      const purePosX = axis === 'x' && step[0] > 0 && ay < 1e-9 && az < 1e-9;
      const purePosY = axis === 'y' && step[1] > 0 && ax < 1e-9 && az < 1e-9;
      const purePosZ = axis === 'z' && step[2] > 0 && ax < 1e-9 && ay < 1e-9;
      patIdx = ctx.pushNode({
        kind: 'linear-pattern',
        parent: { node: seedNodeIdx, side: 'solid' },
        axis,
        ...(!(purePosX || purePosY || purePosZ)
          ? { direction: [step[0] / spacing, step[1] / spacing, step[2] / spacing] as [number, number, number] }
          : {}),
        spacing,
        count,
        ...(separate ? { result: 'separate' as const } : {}),
      });
      if (separate) partCount = count;
    } else {
      const axisRaw = (kv.axis?.toLowerCase() ?? 'z') as 'x' | 'y' | 'z';
      if (axisRaw !== 'x' && axisRaw !== 'y' && axisRaw !== 'z') {
        throw new Error(`Invalid pattern circular axis "${kv.axis}" (expected x | y | z)`);
      }
      const span = kv.angle !== undefined ? evaluateBarocadExpr(kv.angle, env) : 360;
      if (!Number.isFinite(span) || Math.abs(span) <= 1e-6 || Math.abs(span) > 360) {
        throw new Error('pattern circular requires angle in (0, 360]');
      }
      const stepAngle = Math.round((Math.abs(span) >= 360 ? (span >= 0 ? 360 : -360) / count : span / (count - 1)) * 1e6) / 1e6;
      const pivot = kv.center ? parseVec3(kv.center, env, [0, 0, 0]) : undefined;
      patIdx = ctx.pushNode({
        kind: 'circular-pattern',
        parent: { node: target.nodeIdx, side: 'solid' },
        axis: axisRaw,
        angle: stepAngle,
        count,
        ...(span > 0 ? { span } : {}),
        ...(pivot ? { pivot } : {}),
      });
    }
    target.consumed = true;
    const finalIdx = instanceTransformed ? patIdx : ctx.applyTransforms(patIdx, localRot, localAt);
    const look = kv.color || kv.material ? ctx.resolveAppearance(kv, scope) : { color: target.color, material: target.material };
    localBodies.set(id, {
      nodeIdx: finalIdx,
      rootIdx: target.rootIdx,
      color: look.color,
      material: look.material,
      ...(partCount ? { partCount } : {}),
      ...(instanceTransformed ? { instanceTransformed: true } : {}),
    });
    return true;
  }

  const transformMatch = text.match(/^(?:transform|move)\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (transformMatch) {
    const [, targetId, rest] = transformMatch;
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in transform`);
    const kv = parseKvArgs(rest);
    const rot = parseVec3(kv.rot, env, [0, 0, 0]);
    const at = parseVec3(kv.at, env, [0, 0, 0]);
    const nextIdx = ctx.applyTransforms(target.nodeIdx, rot, at);
    const look = kv.color || kv.material ? ctx.resolveAppearance(kv, scope) : { color: target.color, material: target.material };
    localBodies.set(targetId, {
      ...target,
      nodeIdx: nextIdx,
      color: look.color,
      material: look.material,
      ...(target.loftMeta
        ? {
            loftMeta: {
              ...target.loftMeta,
              transforms: [...target.loftMeta.transforms, { rot, at }],
            },
          }
        : {}),
    });
    return true;
  }

  const edgeOpMatch = text.match(/^(fillet|chamfer)\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (edgeOpMatch) {
    const [, opRaw, targetId, rest] = edgeOpMatch;
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}"`);
    const kv = parseKvArgs(rest);
    const op = opRaw.toLowerCase();
    const val = evaluateBarocadExpr(op === 'fillet' ? (kv.r ?? kv.radius ?? '') : (kv.d ?? kv.distance ?? ''), env);
    if (val <= 0) throw new Error(`${op} requires positive ${op === 'fillet' ? 'r' : 'd'}`);
    let edgeFilter: BarocadEdgeFilter = 'all';
    if (kv.edges !== undefined) {
      const rawFilter = kv.edges.replace(/^["']|["']$/g, '').trim().toLowerCase() as BarocadEdgeFilter;
      if (!VALID_EDGE_FILTERS.has(rawFilter)) {
        throw new Error(`Invalid ${op} edges filter "${kv.edges}" (expected all | top | bottom | vertical | outer)`);
      }
      edgeFilter = rawFilter;
    }
    const slice = ctx.evaluateTargetSlice(target.nodeIdx);
    if (!slice.ok) {
      ctx.warnings.push(`Line ${lineNo}: skipped ${op} on "${targetId}" (${slice.errorMessage})`);
      return true;
    }
    const edgeNames = filterTargetEdges(slice.body.mesh, edgeFilter);
    if (edgeNames.length === 0) {
      ctx.warnings.push(
        edgeFilter === 'all'
          ? `Line ${lineNo}: skipped ${op} on "${targetId}" (no edges found)`
          : `Line ${lineNo}: skipped ${op} on "${targetId}" (edges=${edgeFilter} matched 0 edges)`,
      );
    } else {
      const edgeNode: ModelNode = op === 'fillet'
        ? { kind: 'fillet', parent: { node: target.nodeIdx, side: 'solid' }, edges: edgeNames, radius: val }
        : { kind: 'chamfer', parent: { node: target.nodeIdx, side: 'solid' }, edges: edgeNames, distance: val };
      const tryRes = ctx.tryExtraNodeSlice(edgeNode);
      if (tryRes.ok) {
        localBodies.set(targetId, { ...target, nodeIdx: ctx.pushNode(edgeNode), loftMeta: undefined });
      } else {
        ctx.warnings.push(`Line ${lineNo}: skipped ${op} on "${targetId}" (${tryRes.errorMessage})`);
      }
    }
    return true;
  }

  return false;
}
