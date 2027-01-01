import type { LoftSection, ModelNode, Side } from '@barocss/cad-model/doc';
import {
  assertAllowedKvKeys,
  axisPlane,
  clamp,
  dot3,
  eulerXYZToMat3,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  parseAngleVec3,
  parseKvArgs,
  parseShellOpenTokens,
  parseVec3,
} from './parseHelpers.js';
import { formatRefCandidatesSuffix } from './edgeKeyMatching.js';
import { EDGE_FILTER_CANDIDATES, filterTargetEdges } from './edgeFilterClassification.js';
import { recordSkippedBlend } from './blendReporting.js';
import {
  buildChamferNode,
  parseChamferProfileOptions,
  resolveChamferAlongBatches,
  resolveFilletChamferEdges,
  type ChamferProfileSpec,
  type EdgeSetBinding,
} from './precisionEdgeSelectors.js';
import { applySelectiveEdgeFinishFallback } from './selectiveEdgeFinish.js';
import { buildVariableFilletBatches, parseFilletRadiusSpec, type FilletRadiusSpec, type FilletRadiusStation } from './variableFilletHelper.js';
import { buildOffsetAnalyticSectionSketch } from './sketchBuilders.js';
import {
  isGuaranteedSafeInteriorBoxHole,
  parseStrictBoolOption,
  tryComputeAnalyticTargetBounds,
  tryEmitThreadOrTextModifier,
} from './threadAndTextModifiers.js';
import {
  parseHoleAtList,
  parseHoleCountersinkOptions,
  resolveHoleDiameter,
  warnIfHoleMissedStock,
  warnIfSubtractMissedStock,
} from './versionAndParamOrder.js';
import { assertCommandSpecKeys } from './commandSpec.js';
import { compileShellMultiThickness, parseFaceThicknessOverrides } from './shellMultiThickness.js';
import {
  SHELL_OPEN_DIRS,
  VALID_CHAMFER_KEYS,
  VALID_CIRCULAR_PATTERN_KEYS,
  VALID_DRAFT_KEYS,
  VALID_FILLET_KEYS,
  VALID_LINEAR_PATTERN_KEYS,
  VALID_MIRROR_KEYS,
  VALID_TRANSFORM_KEYS,
  type BodyRecord,
  type GeometryScopeSpec,
  type SliceEvaluatorContext,
} from './types.js';

export { createSliceEvaluatorContext, evaluateBarocadDocCached } from './sliceEvalCache.js';

function requireActiveBody(
  localBodies: ReadonlyMap<string, BodyRecord>,
  targetId: string,
  op: string,
): BodyRecord {
  const rec = localBodies.get(targetId);
  if (!rec || rec.consumed) {
    const grp = rec?.splitGroup;
    if (grp) {
      throw new Error(
        `Unknown body "${targetId}" in ${op} (split keep=both created halves: ${grp.posId}, ${grp.negId}; candidates: ${grp.posId}, ${grp.negId})`,
      );
    }
    throw new Error(`Unknown body "${targetId}" in ${op}`);
  }
  return rec;
}

function transferDecalHost(
  localBodies: Map<string, BodyRecord>,
  scope: GeometryScopeSpec,
  fromLocalIds: readonly string[],
  toLocalId: string,
  newHostNodeIdx: number,
  invalidateFoldable: boolean,
): void {
  const fullFrom = new Set(fromLocalIds.map((id) => (scope.prefix ? `${scope.prefix}.${id}` : id)));
  const fullTo = scope.prefix ? `${scope.prefix}.${toLocalId}` : toLocalId;
  for (const [depId, depRec] of localBodies) {
    if (depId === toLocalId || !depRec.decalOf || !fullFrom.has(depRec.decalOf)) continue;
    localBodies.set(depId, {
      ...depRec,
      decalOf: fullTo,
      decalTargetNodeIdx: newHostNodeIdx,
      ...(invalidateFoldable ? { decalText: undefined, decalScaleTicks: undefined } : {}),
    });
  }
}

export function tryEmitBodyModifierStatement(
  lineNo: number,
  text: string,
  env: Readonly<Record<string, number>>,
  scope: GeometryScopeSpec,
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  indent = 0,
  edgeSetBindings: ReadonlyMap<string, EdgeSetBinding> = new Map(),
): boolean {
  const colNo = indent + 1;
  const draftMatch = text.match(/^draft\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (draftMatch) {
    const [, targetId, rest] = draftMatch;
    const target = requireActiveBody(localBodies, targetId, 'draft');
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_DRAFT_KEYS, 'draft');
    const angle = evalAngleExpr(kv.angle ?? '', env, 'draft angle');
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
    const slice = ctx.evaluateTargetSlice(target.nodeIdx, target.side);
    if (!slice.ok) {
      throw new Error(`Could not evaluate "${targetId}" for draft face selection: ${slice.errorMessage}`);
    }
    const targetBody = slice.body;
    const planarSideFaces: string[] = [];
    const allSideFaces: string[] = [];
    for (const face of targetBody.mesh.faces) {
      if (!face.name || !face.normal) continue;
      if (face.kind !== 'plane' && face.kind !== 'curved') continue;
      if (Math.abs(dot3(face.normal, pullVec)) < 0.15) {
        const nativeNames = face.kind === 'curved' && Array.isArray(face.nativeFaces) && face.nativeFaces.length >= 2
          ? face.nativeFaces.map((nf) => nf.name).filter((nm): nm is string => typeof nm === 'string' && nm.length > 0).sort()
          : [face.name];
        for (const nm of nativeNames) {
          if (!allSideFaces.includes(nm)) allSideFaces.push(nm);
        }
        if (face.kind === 'plane' && !planarSideFaces.includes(face.name)) planarSideFaces.push(face.name);
      }
    }
    if (allSideFaces.length === 0) {
      const hasCurvedFaces = targetBody.mesh.faces.some((f) => f.kind === 'curved');
      if (hasCurvedFaces) {
        throw new Error(
          `draft along ${axisRaw} is not supported on curved revolved side walls of "${targetId}" (bezier/arc revolve profiles); encode the taper angle directly in the revolve sketch profile instead`,
        );
      }
      throw new Error(`Could not find side faces on "${targetId}" for draft along ${axisRaw}`);
    }
    let chosenSideFaces = allSideFaces;
    if (allSideFaces.length > planarSideFaces.length && planarSideFaces.length > 0) {
      const probe = ctx.tryExtraNodeSlice({
        kind: 'draft',
        parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
        faces: allSideFaces,
        angle,
        pull: axisRaw,
      });
      if (!probe.ok) chosenSideFaces = planarSideFaces;
    }
    const draftIdx = ctx.pushNode({
      kind: 'draft',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      faces: chosenSideFaces,
      angle,
      pull: axisRaw,
    });
    localBodies.set(targetId, { ...target, nodeIdx: draftIdx, side: 'solid', loftMeta: undefined });
    return true;
  }

  const cloneMatch = text.match(/^clone\s+([A-Za-z_][A-Za-z0-9_]*)\s+from\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (cloneMatch) {
    const [, newId, srcId, rest] = cloneMatch;
    const src = requireActiveBody(localBodies, srcId, 'clone');
    if (newId === srcId || localBodies.has(newId)) {
      throw new Error(`Duplicate body identifier "${newId}" in the same scope`);
    }
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, new Set(['at', 'rot', 'color', 'material']), 'clone');
    const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'clone rot');
    const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'clone at');
    const look = kv.color || kv.material
      ? ctx.resolveAppearance(kv, scope)
      : { color: src.color, material: src.material };
    const origNodeIdx = src.nodeIdx;
    const origSide: Side = src.side ?? 'solid';
    // Branch both the preserved source and the new clone off origNodeIdx so the kernel evaluates
    // upstream geometry once while keeping both bodies live in evalRes.bodies (#6035).
    const keepSrcIdx = ctx.pushNode({ kind: 'translate', parent: { node: origNodeIdx, side: origSide }, offset: [0, 0, 0] });
    src.nodeIdx = keepSrcIdx;
    src.side = 'solid';
    transferDecalHost(localBodies, scope, [srcId], srcId, keepSrcIdx, false);
    const hasRot = Math.abs(rot[0]) > 1e-9 || Math.abs(rot[1]) > 1e-9 || Math.abs(rot[2]) > 1e-9;
    const finalIdx = hasRot
      ? ctx.applyTransforms(origNodeIdx, rot, at, origSide)
      : ctx.pushNode({ kind: 'translate', parent: { node: origNodeIdx, side: origSide }, offset: at });
    localBodies.set(newId, {
      nodeIdx: finalIdx,
      rootIdx: src.rootIdx,
      side: 'solid',
      color: look.color,
      material: look.material,
      ...(src.loftMeta ? { loftMeta: src.loftMeta } : {}),
      ...(src.shellThickness !== undefined ? { shellThickness: src.shellThickness } : {}),
    });
    return true;
  }

  const mirrorMatch = text.match(/^mirror\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:from\s+)?([A-Za-z_][A-Za-z0-9_]*)\s+(?:across|plane=)\s*(xy|xz|yz)\b(.*)$/i);
  if (mirrorMatch) {
    const [, id, targetId, planeRaw, rest] = mirrorMatch;
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in mirror`);
    if (id !== targetId && localBodies.has(id)) {
      throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    }
    const plane = planeRaw.toLowerCase() as 'xy' | 'xz' | 'yz';
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_MIRROR_KEYS, 'mirror');
    const keep = parseStrictBoolOption(kv.keep, 'keep', 'mirror') ?? true;
    const rawOffset = kv.offset !== undefined
      ? evalLengthExpr(kv.offset, env, 'mirror offset')
      : 0;
    if (!Number.isFinite(rawOffset)) {
      throw new Error(`mirror offset must be finite, got "${kv.offset}"`);
    }
    const offset = Object.is(rawOffset, -0) ? 0 : rawOffset;
    const mirrorPlane: 'xy' | 'xz' | 'yz' | { origin: [number, number, number]; normal: [number, number, number] } =
      offset === 0
        ? plane
        : plane === 'yz'
          ? { origin: [offset, 0, 0], normal: [1, 0, 0] }
          : plane === 'xz'
            ? { origin: [0, offset, 0], normal: [0, 1, 0] }
            : { origin: [0, 0, offset], normal: [0, 0, 1] };
    const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'mirror rot');
    const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'mirror at');
    const look = kv.color || kv.material ? ctx.resolveAppearance(kv, scope) : { color: target.color, material: target.material };
    if (target.partCount && target.partCount > 1 && (!target.side || target.side === 'solid')) {
      for (let k = 0; k < target.partCount; k++) {
        const partId = `${id}_${k + 1}`;
        if (localBodies.has(partId)) {
          throw new Error(`Duplicate body identifier "${partId}" in the same scope`);
        }
      }
      const srcNode = ctx.nodes[target.nodeIdx];
      let mirrorParentNodeIdx = target.nodeIdx;
      if (keep && srcNode && (srcNode.kind === 'linear-pattern' || srcNode.kind === 'circular-pattern' || srcNode.kind === 'curve-body-pattern')) {
        // Clone the multi-body pattern node so mirroring partK with keep=false never consumes the original parts.
        const clone = { ...srcNode } as Record<string, unknown>;
        delete clone.id;
        mirrorParentNodeIdx = ctx.pushNode(clone as unknown as ModelNode);
      }
      for (let k = 0; k < target.partCount; k++) {
        const mIdx = ctx.pushNode({
          kind: 'mirror',
          parent: { node: mirrorParentNodeIdx, side: `part${k}` as const },
          plane: mirrorPlane,
          keep: false,
        });
        const finalIdx = ctx.applyTransforms(mIdx, rot, at, 'solid');
        localBodies.set(`${id}_${k + 1}`, {
          nodeIdx: finalIdx,
          rootIdx: target.rootIdx,
          side: 'solid',
          color: look.color,
          material: look.material,
        });
      }
      target.consumed = !keep;
      return true;
    }
    const mirrorIdx = ctx.pushNode({
      kind: 'mirror',
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      plane: mirrorPlane,
      keep,
    });
    target.consumed = true;
    const finalIdx = ctx.applyTransforms(mirrorIdx, rot, at);
    localBodies.set(id, {
      nodeIdx: finalIdx,
      rootIdx: target.rootIdx,
      color: look.color,
      material: look.material,
      ...(target.shellThickness !== undefined ? { shellThickness: target.shellThickness } : {}),
    });
    transferDecalHost(localBodies, scope, [targetId], id, finalIdx, true);
    return true;
  }

  if (tryEmitThreadOrTextModifier(text, env, scope, ctx, localBodies)) {
    return true;
  }

  const boolMatch = text.match(/^(union|subtract|intersect)\s+([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?$/i);
  if (boolMatch) {
    const [, opRaw, aId, bId, asId] = boolMatch;
    const op = opRaw.toLowerCase();
    const a = requireActiveBody(localBodies, aId, op);
    const b = requireActiveBody(localBodies, bId, op);
    if (aId === bId || (a.nodeIdx === b.nodeIdx && (a.side ?? 'solid') === (b.side ?? 'solid'))) {
      throw new Error(`Cannot ${op} body "${aId}" with itself`);
    }
    if (asId && asId !== aId && asId !== bId && localBodies.has(asId)) {
      throw new Error(`Duplicate body identifier "${asId}" in the same scope`);
    }
    const nodeIdx = op === 'subtract' && (!a.side || a.side === 'solid') && (!b.side || b.side === 'solid')
      ? ctx.pushRobustDifferenceNode(a.nodeIdx, b.nodeIdx, bId)
      : op === 'subtract'
        ? ctx.pushNode({
            kind: 'difference',
            parent: { node: a.nodeIdx, side: a.side ?? 'solid' },
            tool: { node: b.nodeIdx, side: b.side ?? 'solid' },
          })
        : ctx.pushNode({
            kind: op === 'union' ? 'union' : 'intersect',
            left: { node: a.nodeIdx, side: a.side ?? 'solid' },
            right: { node: b.nodeIdx, side: b.side ?? 'solid' },
          });
    if (op === 'subtract') {
      warnIfSubtractMissedStock(ctx, lineNo, colNo, a.nodeIdx, a.side, aId, b.nodeIdx, b.side, bId, nodeIdx);
    }
    b.consumed = true;
    if (asId && asId !== aId) a.consumed = true;
    const outId = asId ?? aId;
    const partCount = op === 'subtract' && a.partCount && a.partCount > 1 && (!a.side || a.side === 'solid') ? a.partCount : undefined;
    localBodies.set(outId, { nodeIdx, rootIdx: a.rootIdx, side: 'solid', ...(partCount !== undefined ? { partCount } : {}), color: a.color, material: a.material });
    transferDecalHost(localBodies, scope, [aId, bId], outId, nodeIdx, true);
    return true;
  }

  const shellMatch = text.match(/^shell\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (shellMatch) {
    const [, targetId, rest] = shellMatch;
    const target = requireActiveBody(localBodies, targetId, 'shell');
    const kv = parseKvArgs(rest);
    assertCommandSpecKeys(kv, 'shell');
    const thickness = evalLengthExpr(kv.t ?? kv.thickness ?? '', env, 'shell thickness');
    if (!Number.isFinite(thickness) || thickness <= 0) throw new Error('shell requires positive t');
    if (kv.open !== undefined && /^\[\s*\]$/.test(kv.open.trim())) {
      ctx.warnings.push(
        `Line ${lineNo}: Empty shell open list [] treated as open=none (use open=none for a closed hollow shell)`,
      );
    }
    const openTokens = parseShellOpenTokens(kv.open);
    const faceOverrides = parseFaceThicknessOverrides(kv.face_thickness, env, kv.floor_t, kv.ceiling_t);
    if (faceOverrides) {
      compileShellMultiThickness(ctx, localBodies, targetId, target, thickness, openTokens, faceOverrides);
      return true;
    }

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
      localBodies.set(targetId, { ...target, nodeIdx: diffIdx, loftMeta: undefined, shellThickness: thickness });
      return true;
    }

    const openFaces: string[] = [];
    if (openTokens.length > 0) {
      const slice = ctx.evaluateTargetSlice(target.nodeIdx, target.side);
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
          const availDirs = (Object.entries(SHELL_OPEN_DIRS) as [string, readonly [number, number, number]][])
            .filter(([, d]) => targetBody.mesh.faces.some((f) => f.name && f.normal && dot3(f.normal, d) > 0.55))
            .map(([name]) => name);
          const candSuffix = availDirs.length > 0 ? ` (candidates: ${availDirs.join(', ')})` : '';
          throw new Error(`shell could not find face "${tok}" on "${targetId}"${candSuffix}`);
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
      parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
      thickness,
      open: openFaces,
    });
    localBodies.set(targetId, { ...target, nodeIdx: shellIdx, side: 'solid', loftMeta: undefined, shellThickness: thickness });
    return true;
  }

  const holeMatch = text.match(/^hole\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (holeMatch) {
    const [, targetId, rest] = holeMatch;
    const target = requireActiveBody(localBodies, targetId, 'hole');
    const kv = parseKvArgs(rest);
    assertCommandSpecKeys(kv, 'hole');
    const d = resolveHoleDiameter(kv, env);
    const radius = d / 2;
    const axisRaw = (kv.axis?.toLowerCase() ?? 'z') as 'x' | 'y' | 'z';
    if (axisRaw !== 'x' && axisRaw !== 'y' && axisRaw !== 'z') {
      throw new Error(`Invalid hole axis "${kv.axis}" (expected x | y | z)`);
    }
    const locations = parseHoleAtList(kv.at, axisRaw, env);
    const explicitThrough = parseStrictBoolOption(kv.through, 'through', 'hole');
    const depth = kv.depth !== undefined ? evalLengthExpr(kv.depth, env, 'hole depth') : undefined;
    if (explicitThrough === true && depth !== undefined) {
      throw new Error(`hole cannot specify both through=true and depth=${depth} mm`);
    }
    const through = explicitThrough === true || (explicitThrough === undefined && kv.depth === undefined);
    if (depth !== undefined && (!Number.isFinite(depth) || depth <= 0)) {
      throw new Error('hole requires positive depth');
    }
    if (!through && depth === undefined) {
      throw new Error('hole with through=false requires positive depth=<mm>');
    }
    const cbD = kv.cb_d !== undefined ? evalLengthExpr(kv.cb_d, env, 'hole cb_d') : undefined;
    const cbDepth = kv.cb_depth !== undefined ? evalLengthExpr(kv.cb_depth, env, 'hole cb_depth') : undefined;
    if ((cbD !== undefined) !== (cbDepth !== undefined)) {
      throw new Error('hole counterbore requires both cb_d and cb_depth');
    }
    if (cbD !== undefined && cbDepth !== undefined && (!Number.isFinite(cbD) || !Number.isFinite(cbDepth) || cbD <= d || cbDepth <= 0)) {
      throw new Error('hole counterbore requires cb_d > d and cb_depth > 0');
    }
    if (cbD !== undefined && cbDepth !== undefined && !through && depth !== undefined && cbDepth >= depth) {
      throw new Error(`hole counterbore cb_depth (${cbDepth} mm) must be < hole depth (${depth} mm)`);
    }
    const cs = parseHoleCountersinkOptions(kv, d, through, depth, cbD !== undefined, env);
    let side: 'min' | 'max' | undefined;
    if (kv.side !== undefined) {
      const sRaw = kv.side.replace(/^["']|["']$/g, '').trim().toLowerCase();
      if (sRaw !== 'min' && sRaw !== 'max') {
        throw new Error(`Invalid hole side "${kv.side}" (expected min | max)`);
      }
      side = sRaw;
    }
    let curTarget = target;
    for (const { at, center } of locations) {
      const holeNode: ModelNode = {
        kind: 'hole',
        parent: { node: curTarget.nodeIdx, side: curTarget.side ?? 'solid' },
        center,
        radius,
        axis: axisRaw,
        ...(side ? { side } : {}),
        ...(through ? { to: 'through' } : { depth }),
        ...(cbD !== undefined && cbDepth !== undefined ? { counterbore: { diameter: cbD, depth: cbDepth } } : {}),
        ...(cs.countersink !== undefined ? { countersink: cs.countersink } : {}),
        ...(cs.countersinkAngle !== undefined ? { countersinkAngle: cs.countersinkAngle } : {}),
      };

      const fastAabb = (!curTarget.side || curTarget.side === 'solid') ? tryComputeAnalyticTargetBounds(ctx.nodes, curTarget.nodeIdx) : null;
      const outerR = Math.max(radius, cbD !== undefined ? cbD / 2 : 0, cs.countersink !== undefined ? cs.countersink / 2 : 0);
      const seatDepth = cbDepth ?? cs.cskDepth;
      if (cs.countersink === undefined && isGuaranteedSafeInteriorBoxHole(fastAabb, axisRaw, center, outerR, through, depth, seatDepth)) {
        curTarget = { ...curTarget, nodeIdx: ctx.pushNode(holeNode), side: 'solid', loftMeta: undefined };
        continue;
      }

      const tryHoleRes = ctx.tryExtraNodeSlice(holeNode);
      if (tryHoleRes.ok) {
        curTarget = { ...curTarget, nodeIdx: ctx.pushNode(holeNode), side: 'solid', loftMeta: undefined };
      } else {
        const slice = ctx.evaluateTargetSlice(curTarget.nodeIdx, curTarget.side);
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
        let curIdx = ctx.pushRobustDifferenceNode(curTarget.nodeIdx, extIdx, `${targetId}_hole`);
        warnIfHoleMissedStock(ctx, lineNo, colNo, curTarget.nodeIdx, curTarget.side, targetId, extIdx, curIdx);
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
        curTarget = { ...curTarget, nodeIdx: curIdx, loftMeta: undefined };
      }
    }
    localBodies.set(targetId, curTarget);
    return true;
  }

  const patternMatch = text.match(/^pattern\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:from\s+)?([A-Za-z_][A-Za-z0-9_]*)\s+(linear|circular)\b(.*)$/i);
  if (patternMatch) {
    const [, id, targetId, modeRaw, rest] = patternMatch;
    const target = localBodies.get(targetId);
    if (!target) throw new Error(`Unknown body "${targetId}" in pattern`);
    if (id !== targetId && localBodies.has(id)) {
      throw new Error(`Duplicate body identifier "${id}" in the same scope`);
    }
    const kv = parseKvArgs(rest);
    const mode = modeRaw.toLowerCase() as 'linear' | 'circular';
    assertAllowedKvKeys(
      kv,
      mode === 'linear' ? VALID_LINEAR_PATTERN_KEYS : VALID_CIRCULAR_PATTERN_KEYS,
      `pattern ${mode}`,
    );
    const separate = parseStrictBoolOption(kv.separate, 'separate', `pattern ${mode}`) ?? false;
    const countRaw = evalScalarExpr(kv.count ?? '', env, 'pattern count');
    const count = Math.round(countRaw);
    if (!Number.isFinite(countRaw) || Math.abs(countRaw - count) > 1e-6 || count < 2 || count > 512) {
      throw new Error(
        `pattern requires integer count between 2 and 512 (requested ${countRaw}, limit 512; split into smaller patterns or reduce count)`,
      );
    }
    const localRot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'pattern rot');
    const localAt = parseVec3(kv.at, env, [0, 0, 0], 'length', 'pattern at');
    let patIdx: number;
    let partCount: number | undefined;
    if (mode === 'linear') {
      const step = parseVec3(kv.step, env, [0, 0, 0], 'length', 'pattern step');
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
        parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
        axis,
        ...(!(purePosX || purePosY || purePosZ)
          ? { direction: [step[0] / spacing, step[1] / spacing, step[2] / spacing] as [number, number, number] }
          : {}),
        spacing,
        count,
        ...(separate ? { result: 'separate' as const } : {}),
      });
      if (separate) partCount = (target.partCount ?? 1) * count;
    } else {
      const axisRaw = (kv.axis?.toLowerCase() ?? 'z') as 'x' | 'y' | 'z';
      if (axisRaw !== 'x' && axisRaw !== 'y' && axisRaw !== 'z') {
        throw new Error(`Invalid pattern circular axis "${kv.axis}" (expected x | y | z)`);
      }
      const span = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'pattern circular angle') : 360;
      if (!Number.isFinite(span) || Math.abs(span) <= 1e-6 || Math.abs(span) > 360) {
        throw new Error('pattern circular requires angle in (0, 360]');
      }
      const stepAngle = Math.round((Math.abs(span) >= 360 ? (span >= 0 ? 360 : -360) / count : span / (count - 1)) * 1e6) / 1e6;
      const pivot = kv.center ? parseVec3(kv.center, env, [0, 0, 0], 'length', 'pattern circular center') : undefined;
      patIdx = ctx.pushNode({
        kind: 'circular-pattern',
        parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
        axis: axisRaw,
        angle: stepAngle,
        count,
        ...(span > 0 ? { span } : {}),
        ...(pivot ? { pivot } : {}),
        ...(separate ? { result: 'separate' as const } : {}),
      });
      if (separate) partCount = (target.partCount ?? 1) * count;
    }
    target.consumed = true;
    const finalIdx = ctx.applyTransforms(patIdx, localRot, localAt);
    const look = kv.color || kv.material ? ctx.resolveAppearance(kv, scope) : { color: target.color, material: target.material };
    localBodies.set(id, {
      nodeIdx: finalIdx,
      rootIdx: target.rootIdx,
      color: look.color,
      material: look.material,
      ...(partCount ? { partCount } : {}),
    });
    transferDecalHost(localBodies, scope, [targetId], id, finalIdx, true);
    return true;
  }

  const transformMatch = text.match(/^(?:transform|move)\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (transformMatch) {
    const [, targetId, rest] = transformMatch;
    const target = requireActiveBody(localBodies, targetId, 'transform');
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_TRANSFORM_KEYS, 'transform');
    const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'transform rot');
    const at = parseVec3(kv.at, env, [0, 0, 0], 'length', 'transform at');
    const hasRot = Math.abs(rot[0]) > 1e-9 || Math.abs(rot[1]) > 1e-9 || Math.abs(rot[2]) > 1e-9;
    let pivot: [number, number, number] = [0, 0, 0];
    if (kv.pivot !== undefined) {
      const rawPivot = kv.pivot.trim().replace(/^["']|["']$/g, '');
      const pivotLower = rawPivot.toLowerCase();
      if (pivotLower === 'origin') {
        pivot = [0, 0, 0];
      } else if (pivotLower === 'center') {
        const slice = ctx.evaluateTargetSlice(target.nodeIdx, target.side);
        if (!slice.ok) {
          throw new Error(`transform pivot=center cannot inspect "${targetId}": ${slice.errorMessage}`);
        }
        const { min, max } = slice.body.mesh.bounds;
        pivot = [(min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5, (min[2] + max[2]) * 0.5];
      } else if (rawPivot.startsWith('[')) {
        pivot = parseVec3(rawPivot, env, [0, 0, 0], 'length', 'transform pivot');
      } else {
        throw new Error(`Invalid transform pivot "${kv.pivot}" (expected origin | center | [px,py,pz])`);
      }
    }
    const hasPivot = Math.abs(pivot[0]) > 1e-9 || Math.abs(pivot[1]) > 1e-9 || Math.abs(pivot[2]) > 1e-9;
    let effectiveAt: [number, number, number] = at;
    if (hasRot && hasPivot) {
      const m = eulerXYZToMat3(rot);
      const rpx = m[0] * pivot[0] + m[1] * pivot[1] + m[2] * pivot[2];
      const rpy = m[3] * pivot[0] + m[4] * pivot[1] + m[5] * pivot[2];
      const rpz = m[6] * pivot[0] + m[7] * pivot[1] + m[8] * pivot[2];
      effectiveAt = [at[0] + pivot[0] - rpx, at[1] + pivot[1] - rpy, at[2] + pivot[2] - rpz];
    }
    const nextIdx = ctx.applyTransforms(target.nodeIdx, rot, effectiveAt, target.side ?? 'solid');
    const nextSide = nextIdx !== target.nodeIdx ? 'solid' : target.side;
    const look = kv.color || kv.material ? ctx.resolveAppearance(kv, scope) : { color: target.color, material: target.material };
    localBodies.set(targetId, {
      ...target,
      nodeIdx: nextIdx,
      ...(nextSide ? { side: nextSide } : {}),
      color: look.color,
      material: look.material,
      ...(target.loftMeta
        ? {
            loftMeta: {
              ...target.loftMeta,
              transforms: [...target.loftMeta.transforms, { rot, at: effectiveAt }],
            },
          }
        : {}),
    });
    const fullTargetId = scope.prefix ? `${scope.prefix}.${targetId}` : targetId;
    const hasAt = Math.abs(effectiveAt[0]) > 1e-9 || Math.abs(effectiveAt[1]) > 1e-9 || Math.abs(effectiveAt[2]) > 1e-9;
    if (hasRot || hasAt) {
      for (const [depId, depRec] of localBodies) {
        if (depId === targetId || depRec.decalOf !== fullTargetId) continue;
        const depNextIdx = ctx.applyTransforms(depRec.nodeIdx, rot, effectiveAt, depRec.side ?? 'solid');
        const depNextSide = depNextIdx !== depRec.nodeIdx ? 'solid' : depRec.side;
        const nextScaleTicks = depRec.decalScaleTicks
          ? (hasRot && depRec.decalScaleTicks.face === 'planar'
              ? undefined
              : hasRot && depRec.decalScaleTicks.axis
                ? { ...depRec.decalScaleTicks, axis: undefined }
                : depRec.decalScaleTicks)
          : undefined;
        localBodies.set(depId, {
          ...depRec,
          nodeIdx: depNextIdx,
          ...(depNextSide ? { side: depNextSide } : {}),
          decalTargetNodeIdx: nextIdx,
          decalScaleTicks: nextScaleTicks,
          decalText: !hasRot ? depRec.decalText : undefined,
        });
      }
    }
    return true;
  }

  const edgeOpMatch = text.match(/^(fillet|chamfer)\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
  if (edgeOpMatch) {
    const [, opRaw, targetId, rest] = edgeOpMatch;
    const op = opRaw.toLowerCase() as 'fillet' | 'chamfer';
    const target = requireActiveBody(localBodies, targetId, op);
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, op === 'fillet' ? VALID_FILLET_KEYS : VALID_CHAMFER_KEYS, op);
    let val = 0;
    let filletSpec: FilletRadiusSpec | undefined;
    let chamferProfile: ChamferProfileSpec | undefined;
    if (op === 'fillet') {
      filletSpec = parseFilletRadiusSpec(kv, env);
      val = filletSpec.radius;
    } else {
      chamferProfile = parseChamferProfileOptions(kv, env);
      val = chamferProfile.distance;
    }
    const edgesColIdx = text.search(/\bedges\s*=/i);
    const colNo = indent + (edgesColIdx >= 0 ? edgesColIdx + 1 : 1);
    const slice = ctx.evaluateTargetSlice(target.nodeIdx, target.side);
    if (!slice.ok) {
      const rawFilter = kv.edges?.trim().replace(/^["']|["']$/g, '') || 'all';
      const shHint = recordSkippedBlend(ctx, { line: lineNo, op, bodyId: targetId, requestedValue: val, edgeFilter: rawFilter, status: 'skipped', appliedCount: 0, skippedCount: 0, totalCount: 0, reason: slice.errorMessage, shellThickness: target.shellThickness });
      ctx.warnings.push(`Line ${lineNo}: skipped ${op} on "${targetId}" (${slice.errorMessage}${shHint})`);
      return true;
    }
    const resolved = resolveFilletChamferEdges(
      kv.edges, op, targetId, lineNo, colNo, slice.body, env, localBodies, ctx, scope, edgeSetBindings,
    );
    const edgeNames = resolved.edges;
    const edgeFilter = resolved.edgeFilter;
    const explicitEdgeKeys = resolved.isExplicitKeys;
    const unresolvedEdges = resolved.unresolvedEdges;
    let continuity: 'tangent' | 'g1' | 'curvature' | 'g2' | undefined;
    let corner: 'ball' | 'g2' | undefined;
    let cornerSolution: 'hollow' | 'raised' | undefined;
    let setback: number | undefined;
    if (op === 'fillet') {
      if (kv.continuity !== undefined) {
        const c = kv.continuity.replace(/^["']|["']$/g, '').trim().toLowerCase();
        if (c !== 'tangent' && c !== 'g1' && c !== 'curvature' && c !== 'g2') {
          throw new Error(`Invalid fillet continuity "${kv.continuity}" (expected tangent | g1 | curvature | g2)`);
        }
        continuity = c;
      }
      if (kv.corner !== undefined) {
        const cr = kv.corner.replace(/^["']|["']$/g, '').trim().toLowerCase();
        if (cr === 'ball' || cr === 'rolling') corner = 'ball';
        else if (cr === 'g2') corner = 'g2';
        else throw new Error(`Invalid fillet corner "${kv.corner}" (expected ball | rolling | g2)`);
      }
      if (kv.corner_solution !== undefined) {
        const cs = kv.corner_solution.replace(/^["']|["']$/g, '').trim().toLowerCase();
        if (cs !== 'hollow' && cs !== 'raised') {
          throw new Error(`Invalid fillet corner_solution "${kv.corner_solution}" (expected hollow | raised)`);
        }
        cornerSolution = cs;
      }
      if (kv.setback !== undefined) {
        setback = evalLengthExpr(kv.setback, env, 'fillet setback');
        if (!Number.isFinite(setback) || setback <= 0) {
          throw new Error(`fillet setback must be a positive finite length (got "${kv.setback}")`);
        }
      }
    }
    const isStrictG2 = continuity === 'g2' || continuity === 'curvature' || corner === 'g2';
    if (isStrictG2 && unresolvedEdges.length > 0) {
      const u = unresolvedEdges[0];
      throw new Error(`fillet: could not find edge "${u.req}" on "${targetId}"${formatRefCandidatesSuffix(u.res)}`);
    }
    if (!isStrictG2 && unresolvedEdges.length > 0) {
      for (const u of unresolvedEdges) {
        const kindTag = u.res.reason === 'ambiguous' ? 'ambiguous' : 'missing';
        ctx.warnings.push(`Line ${lineNo}: skipped ${op} edge "${u.req}" on "${targetId}" (${kindTag} edge "${u.req}"${formatRefCandidatesSuffix(u.res)})`);
      }
    }
    if (edgeNames.length === 0) {
      if (isStrictG2) throw new Error(`fillet continuity/corner G2 on "${targetId}" matched 0 edges`);
      if (!explicitEdgeKeys || unresolvedEdges.length === 0) {
        let zeroMsg: string;
        if (explicitEdgeKeys) zeroMsg = 'explicit edges list matched 0 edges';
        else if (edgeFilter === 'all') zeroMsg = 'no edges found';
        else {
          const suggestions: string[] = [];
          for (const cand of EDGE_FILTER_CANDIDATES) {
            if (cand === edgeFilter) continue;
            const n = filterTargetEdges(slice.body.mesh, cand).length;
            if (n > 0) suggestions.push(`${cand} (${n})`);
          }
          zeroMsg = `edges=${edgeFilter} matched 0 edges${suggestions.length > 0 ? `; try edges=${suggestions.slice(0, 5).join(' | ')}` : ''}`;
        }
        recordSkippedBlend(ctx, { line: lineNo, op: op as 'fillet' | 'chamfer', bodyId: targetId, requestedValue: val, edgeFilter: explicitEdgeKeys ? 'explicit' : edgeFilter, status: 'skipped', appliedCount: 0, skippedCount: 0, totalCount: 0, reason: zeroMsg, shellThickness: target.shellThickness });
        ctx.warnings.push(`Line ${lineNo}: skipped ${op} on "${targetId}" (${zeroMsg})`);
      }
    } else {
      const varRes = op === 'fillet' && filletSpec?.mode === 'variable'
        ? buildVariableFilletBatches(slice.body.mesh, edgeNames, filletSpec.r1, filletSpec.r2) : undefined;
      if (varRes && !varRes.ok) throw new Error(varRes.reason);
      const batches: readonly { readonly edges: string[]; readonly flip?: boolean; readonly radii?: FilletRadiusStation[] }[] = varRes?.ok
        ? varRes.batches : op === 'chamfer' && chamferProfile?.along
          ? resolveChamferAlongBatches(chamferProfile, edgeNames, targetId, slice.body, localBodies, ctx, scope)
          : [{ edges: edgeNames, flip: chamferProfile?.flip }];
      let curNodeIdx = target.nodeIdx;
      let curSide: Side = target.side ?? 'solid';
      let anyCommitted = false;
      for (const batch of batches) {
        const makeEdgeNode = (parentNodeIdx: number, parentSide: Side, edges: string[]): ModelNode => (
          op === 'fillet'
            ? {
                kind: 'fillet',
                parent: { node: parentNodeIdx, side: parentSide },
                edges,
                radius: val,
                ...(batch.radii ? { radii: batch.radii } : {}),
                ...(continuity ? { continuity } : {}),
                ...(corner ? { corner } : {}),
                ...(cornerSolution ? { cornerSolution } : {}),
                ...(setback !== undefined ? { setback } : {}),
              }
            : buildChamferNode(parentNodeIdx, parentSide, edges, chamferProfile!, batch.flip)
        );
        let activeEdges = batch.edges;
        let edgeNode = makeEdgeNode(curNodeIdx, curSide, activeEdges);
        let tryRes = ctx.tryExtraNodeSlice(edgeNode);
        if (!tryRes.ok && !explicitEdgeKeys && !resolved.isPrecision && (edgeFilter === 'all' || edgeFilter === 'outer' || edgeFilter === 'vertical')) {
          let stripped = 0;
          while (!tryRes.ok && /\[TANGENT_FACES\]/i.test(tryRes.errorMessage) && activeEdges.length > 0 && stripped < batch.edges.length) {
            const tm = tryRes.errorMessage.match(/\[TANGENT_FACES\]\s+edge\s+([^\s:]+):/i);
            if (!tm) break;
            const badKey = tm[1].trim();
            const nextEdges = activeEdges.filter((e) => e !== badKey);
            if (nextEdges.length === activeEdges.length) break;
            activeEdges = nextEdges;
            stripped++;
            if (activeEdges.length === 0) break;
            edgeNode = makeEdgeNode(curNodeIdx, curSide, activeEdges);
            tryRes = ctx.tryExtraNodeSlice(edgeNode);
          }
        }
        const efLabel = explicitEdgeKeys ? 'explicit' : edgeFilter;
        if (activeEdges.length === 0) {
          const msg = `edges=${edgeFilter} matched only tangent seam edges`;
          recordSkippedBlend(ctx, { line: lineNo, op, bodyId: targetId, requestedValue: val, edgeFilter: efLabel, status: 'skipped', appliedCount: 0, skippedCount: batch.edges.length, totalCount: batch.edges.length, reason: msg, shellThickness: target.shellThickness });
          ctx.warnings.push(`Line ${lineNo}: skipped ${op} on "${targetId}" (${msg})`);
        } else if (tryRes.ok) {
          curNodeIdx = ctx.pushNode(edgeNode);
          curSide = 'solid';
          anyCommitted = true;
        } else if (isStrictG2) {
          throw new Error(`fillet G2 failed on "${targetId}": ${tryRes.errorMessage}`);
        } else if (
          !explicitEdgeKeys
          && activeEdges.length > 1
          && !(op === 'fillet' && edgeFilter === 'all' && /\[RADIUS_EXCEEDS_FACE\]/.test(tryRes.errorMessage))
        ) {
          const fallback = applySelectiveEdgeFinishFallback(
            ctx,
            curNodeIdx,
            curSide,
            slice.body.mesh,
            activeEdges,
            edgeFilter,
            makeEdgeNode,
          );
          if (fallback.committed) {
            curNodeIdx = fallback.nodeIdx;
            curSide = 'solid';
            anyCommitted = true;
            if (fallback.skippedCount > 0) {
              const detail = fallback.firstSkipError ?? tryRes.errorMessage;
              const shHint = recordSkippedBlend(ctx, { line: lineNo, op, bodyId: targetId, requestedValue: val, edgeFilter, status: 'partial', appliedCount: fallback.appliedCount, skippedCount: fallback.skippedCount, totalCount: activeEdges.length, reason: detail, shellThickness: target.shellThickness });
              ctx.warnings.push(`Line ${lineNo}: partially applied ${op} on "${targetId}" (${fallback.appliedCount}/${activeEdges.length} edges; skipped ${fallback.skippedCount}: ${detail}${shHint})`);
            }
          } else {
            const shHint = recordSkippedBlend(ctx, { line: lineNo, op, bodyId: targetId, requestedValue: val, edgeFilter, status: 'skipped', appliedCount: 0, skippedCount: activeEdges.length, totalCount: activeEdges.length, reason: tryRes.errorMessage, shellThickness: target.shellThickness });
            ctx.warnings.push(`Line ${lineNo}: skipped ${op} on "${targetId}" (${tryRes.errorMessage}${shHint})`);
          }
        } else {
          const shHint = recordSkippedBlend(ctx, { line: lineNo, op, bodyId: targetId, requestedValue: val, edgeFilter: efLabel, status: 'skipped', appliedCount: 0, skippedCount: activeEdges.length, totalCount: activeEdges.length, reason: tryRes.errorMessage, shellThickness: target.shellThickness });
          ctx.warnings.push(`Line ${lineNo}: skipped ${op} on "${targetId}" (${tryRes.errorMessage}${shHint})`);
        }
      }
      if (anyCommitted) {
        localBodies.set(targetId, { ...target, nodeIdx: curNodeIdx, side: 'solid', loftMeta: undefined });
      }
    }
    return true;
  }

  return false;
}
