import { type ModelNode, type StudioDoc } from '@barocss/cad-model/doc';
import { formatDecompiledFilletRadius } from './compiler/variableFilletHelper.js';
import { emitDecompiledDatums } from './compiler/datumBuilder.js';
import { emitDecompiledVariants, finalizeDecompiledVariants } from './compiler/variantBuilder.js';
import { tryDecompileMixedCurveSweepPath } from './decompiler/sketchChainEmitter.js';
import { buildEdgeNodeRankMap, canonicalEdgeKey, edgeRankStructuralKey } from './compiler/edgeKeyMatching.js';
import { EDGE_FILTER_CANDIDATES, filterTargetEdges } from './compiler/edgeFilterClassification.js';
import { evaluateNodeParentBodyCached } from './compiler/sliceEvalCache.js';
import { tryDetectDomeLoop, tryDetectSphereLoop, tryFormatArcCollar, tryFormatBellows, tryDecompileCurvedBellowsNode, tryDetectGearLoop, tryDetectInternalGearSketch, tryDetectRackPolygon, tryDetectStrutExtrude } from './decompiler/gearRackPipeStrutDetectors.js';
import { tryDecompileMechanicalNode } from './decompiler/mechanicalEmitter.js';
import { createDriveDecompileState, tryDecompileDriveOrSpringNode } from './decompiler/driveHardwareEmitter.js';
import { createLinkageDecompileState, tryDecompileLinkageOrSealNode } from './decompiler/linkageHardwareEmitter.js';
import { createRetainingHardwareDecompileState, tryDecompileRetainingHardwareNode } from './decompiler/retainingHardwareEmitter.js';
import { tryDecompileDirectShapingNode } from './decompiler/directShapingEmitter.js';
import { emitShellWallsLine } from './decompiler/shellWallsEmitter.js';
import { buildFlexPipeIndexMap, tryDecompileFlexPipeNode } from './decompiler/flexPipeEmitter.js';
import { tryDecompileInstancesSection } from './decompiler/instanceGroupingEmitter.js';
import type { BarocadFlexPipeSpec } from './types.js';
import { tryDecompilePlasticNode } from './decompiler/plasticEmitter.js';
import { tryDecompileEnclosureSheetFrameNode } from './decompiler/enclosureSheetFrameEmitter.js';
import { tryDecompileSheetMetalNode } from './decompiler/sheetMetalEmitter.js';
import { createFrameDecompileState, flushDeferredFrameTransforms, tryDecompileFrameNode } from './decompiler/frameEmitter.js';
import { tryDecompileClassASurfacingNode } from './decompiler/classASurfacingEmitter.js';
import { tryDecompileAdvancedSurfacingNode } from './decompiler/advancedSurfacingEmitter.js';
import { tryDecompileSurfaceOrSubdNode } from './decompiler/surfaceAndSubdEmitter.js';
import { formatSketchPlaneHeader, tryDecompileFeaturePatternPlaneNode } from './decompiler/featurePatternPlaneEmitter.js';
import { flushDecalScaleTicks, prepareDecompiledScaleTicks, tryEmitEngraveScaleTicks } from './decompiler/scaleTicksEmitter.js';
import {
  emitDecompiledChecks,
  emitDecompiledFacePaints,
  emitDecompiledMaterialsAndRender,
  emitDecompiledMates,
  emitDecompiledParams,
  emitDecompiledSimulationStudy,
  emitDecompiledSpecVersionHeader,
  emitDecompiledToursSection,
} from './decompiler/renderMatesEmitter.js';
import {
  emitSketchPrimitiveLines,
  tryDecompileFilletedPolylinePath,
  tryDecompileMultiRadiusFilletedPolylinePath,
  tryDecompileHelixSweepPath,
  tryDecompileOpenPlanarSplinePath,
  tryDetectConcentricHoleRadius,
} from './decompiler/sketchAndLoopDetectors.js';
import { formatExactNurbsCurveSpec } from './decompiler/sketchCurveEmitter.js';
import { SHELL_DIR_NAMES, createDecompileTransformContext, cross3, detectPlaneSpec, detectRevolveAxis, dot3, fmtNum, fmtVec3, isAxisAlignedNormal, isZeroVec3, numDim, rotateVec3, formatSketchOpTransformSuffix, transformSuffix, tryFoldMirroredMultiBody } from './decompiler/transformFolding.js';
import { emitDecompiledLetDecls, resolveDecompiledMirrorAcrossArg, restoreSymbolicCheckLines, tryFormatUniqueNearEdgeArg } from './decompiler/fixedPointDatumHelpers.js';

function formatExplicitEdgeListArg(edges: readonly string[]): string {
  return ` edges=[${edges.map((e) => JSON.stringify(e)).join(', ')}]`;
}

function inferDecompiledEdgeFilterArg(
  doc: StudioDoc,
  node: Extract<ModelNode, { kind: 'fillet' | 'chamfer' }>,
): string {
  if (!node.edges || node.edges.length === 0) return '';
  const parentBody = evaluateNodeParentBodyCached(doc, node.parent);
  if (!parentBody) return formatExplicitEdgeListArg(node.edges);
  const selected = new Set(node.edges.map(canonicalEdgeKey));
  for (const cand of EDGE_FILTER_CANDIDATES) {
    const candEdges = filterTargetEdges(parentBody.mesh, cand);
    if (candEdges.length === selected.size && candEdges.every((e) => selected.has(canonicalEdgeKey(e)))) {
      return cand === 'all' ? '' : ` edges=${cand}`;
    }
  }
  // Fallback: rank-normalized node prefixes survive global index shifts without collapsing concentric edges.
  const allEdges = filterTargetEdges(parentBody.mesh, 'all');
  const selRankMap = buildEdgeNodeRankMap(node.edges);
  const bodyRankMap = buildEdgeNodeRankMap(allEdges);
  if (selRankMap.size > 0 && selRankMap.size === bodyRankMap.size) {
    const selRanks = new Set(node.edges.map((e) => edgeRankStructuralKey(e, selRankMap)));
    for (const cand of EDGE_FILTER_CANDIDATES) {
      const candEdges = filterTargetEdges(parentBody.mesh, cand);
      if (candEdges.length === selRanks.size && candEdges.every((e) => selRanks.has(edgeRankStructuralKey(e, bodyRankMap)))) {
        return cand === 'all' ? '' : ` edges=${cand}`;
      }
    }
  }
  if (allEdges.length > 0 && selected.size >= allEdges.length) return '';
  const uniqueNearArg = tryFormatUniqueNearEdgeArg(parentBody.mesh, node.edges, fmtNum);
  if (uniqueNearArg) return uniqueNearArg;
  return formatExplicitEdgeListArg(node.edges);
}

/**
 * Decompiles a `StudioDoc` JSON document (sketches, extrude, revolve, loft, fillet, chamfer,
 * shell, hole, mirror, linear/circular pattern, booleans, transforms, body colors, and render
 * settings) into clean, compilable BaroCAD DSL source text.
 */
function resolveSplitAwareRefId(
  nodes: readonly ModelNode[],
  bodyIdOfNode: ReadonlyMap<number, string>,
  splitSideIds: ReadonlyMap<string, string>,
  ref: { readonly node: number; readonly side?: string },
): string | undefined {
  const sideId = ref.side ? splitSideIds.get(`${ref.node}:${ref.side}`) : undefined;
  if (sideId) return sideId;
  const id = bodyIdOfNode.get(ref.node);
  if (!id) return undefined;
  const refNode = nodes[ref.node];
  if (refNode?.kind === 'split' && (refNode.outputSide ?? 'both') === 'both' && (ref.side === 'negative' || ref.side === 'positive')) {
    return `${id.replace(/_(?:pos|neg)$/, '')}_${ref.side === 'negative' ? 'neg' : 'pos'}`;
  }
  return id;
}

export function decompileStudioDocToBarocad(
  doc: StudioDoc,
  options?: {
    readonly specVersion?: string;
    readonly flexPipes?: readonly BarocadFlexPipeSpec[];
    /** @internal */ readonly _forcedMaterialByKey?: ReadonlyMap<string, string>;
    /** @internal */ readonly _forcedFaceMaterialsByKey?: ReadonlyMap<string, ReadonlyMap<string, string>>;
  },
): string {
  const lines: string[] = [];
  const usedIds = new Set<string>();
  const flexPipeByNode = buildFlexPipeIndexMap(doc, options?.flexPipes);

  emitDecompiledSpecVersionHeader(doc, lines, options?.specVersion);
  const params = emitDecompiledParams(doc, lines);
  const emittedLetNames = !options?._forcedMaterialByKey ? emitDecompiledLetDecls(doc, lines) : new Set<string>();
  if (!options?._forcedMaterialByKey) { emitDecompiledDatums(doc, lines); emitDecompiledVariants(doc, lines); }
  const materialByKey = options?._forcedMaterialByKey
    ? new Map(options._forcedMaterialByKey)
    : emitDecompiledMaterialsAndRender(doc, lines);

  // 3. Build consumer graph & transform folding context
  const nodes = doc.nodes ?? [];
  const { ctx: scaleTicksCtx, doc: lookDoc, folded: preFolded } = prepareDecompiledScaleTicks(doc, materialByKey);
  const tf = createDecompileTransformContext(lookDoc, params, usedIds, materialByKey);
  const { folded, bodyIdOfNode, partPrefixToBodyId, partPrefixToBodyIds } = tf;
  for (const idx of preFolded) folded.add(idx);
  const frameState = createFrameDecompileState();
  const driveState = createDriveDecompileState(doc);
  const linkageState = createLinkageDecompileState();
  const retainingHardwareState = createRetainingHardwareDecompileState();
  const planeNameOfNode = new Map<number, string>();
  const sketchIdOfNode = new Map<number, string>();
  const splitSideIds = new Map<string, string>();
  const refId = (ref: { readonly node: number; readonly side?: string }): string | undefined =>
    resolveSplitAwareRefId(nodes, bodyIdOfNode, splitSideIds, ref);
  let sketchSeq = 1;

  // 3b. Reconstruct compiled part/subassembly/place instance hierarchy when registered (#5656)
  const instSection = tryDecompileInstancesSection(
    doc,
    (subDoc, forcedMaterials, forcedFaceMaterials) => decompileStudioDocToBarocad(subDoc, {
      _forcedMaterialByKey: forcedMaterials,
      _forcedFaceMaterialsByKey: forcedFaceMaterials,
    }),
    usedIds,
    partPrefixToBodyId,
    partPrefixToBodyIds,
    materialByKey,
    flexPipeByNode,
  );
  if (instSection) {
    lines.push(...instSection.lines);
    for (const idx of instSection.claimedNodes) folded.add(idx);
  }

  // 4. Walk nodes in topological order
  for (let i = 0; i < nodes.length; i++) {
    if (folded.has(i)) continue;
    const node = nodes[i];
    if (!node || node.kind === 'sketch' || node.suppressed) continue;

    if (tryDecompileMechanicalNode(node, i, { doc, params, bodyIdOfNode, foldTransformChain: (idx) => tf.foldTransformChain(idx), peekTransformChain: (idx) => tf.peekTransformChain(idx), lookSuffixFor: (idx) => tf.lookSuffixFor(idx) }, lines)) {
      continue;
    }
    if (tryDecompileDriveOrSpringNode(node, i, { doc, params, bodyIdOfNode, foldTransformChain: (idx) => tf.foldTransformChain(idx), lookSuffixFor: (idx) => tf.lookSuffixFor(idx), resolveBranchAlias: (pIdx, idx, pid) => tf.resolveBranchAlias(pIdx, idx, pid), emitTrailingTransformIfNeeded: (pid, idx, out) => tf.emitTrailingTransformIfNeeded(pid, idx, out), driveState }, lines)) {
      continue;
    }
    if (tryDecompileLinkageOrSealNode(node, i, { doc, params, bodyIdOfNode, foldTransformChain: (idx) => tf.foldTransformChain(idx), lookSuffixFor: (idx) => tf.lookSuffixFor(idx), resolveBranchAlias: (pIdx, idx, pid) => tf.resolveBranchAlias(pIdx, idx, pid), emitTrailingTransformIfNeeded: (pid, idx, out) => tf.emitTrailingTransformIfNeeded(pid, idx, out), linkageState }, lines)) {
      continue;
    }
    if (tryDecompileRetainingHardwareNode(node, i, { doc, params, bodyIdOfNode, foldTransformChain: (idx) => tf.foldTransformChain(idx), peekTransformChain: (idx) => tf.peekTransformChain(idx), lookSuffixFor: (idx) => tf.lookSuffixFor(idx), retainingHardwareState }, lines)) {
      continue;
    }
    if (tryDecompileDirectShapingNode(node, i, { doc, nodes, params, folded, bodyIdOfNode, planeNameOfNode, sketchIdOfNode, nextSketchId: () => `sk_${sketchSeq++}`, splitSideIds, lookSuffixFor: (idx) => tf.lookSuffixFor(idx), appearanceSuffixFor: (idx, side) => tf.appearanceSuffixFor(idx, side), resolveBranchAlias: (pIdx, idx, pid) => tf.resolveBranchAlias(pIdx, idx, pid), consumeOrCloneRef: (ref, origId, cIdx, out) => tf.consumeOrCloneRef(ref, origId, cIdx, out), emitTrailingTransformIfNeeded: (pid, idx, out, side) => tf.emitTrailingTransformIfNeeded(pid, idx, out, side) }, lines)) {
      continue;
    }
    if (tryDecompileEnclosureSheetFrameNode(node, i, { doc, nodes, params, bodyIdOfNode, foldTransformChain: (idx) => tf.foldTransformChain(idx), lookSuffixFor: (idx) => tf.lookSuffixFor(idx), resolveBranchAlias: (pIdx, idx, pid) => tf.resolveBranchAlias(pIdx, idx, pid), emitTrailingTransformIfNeeded: (pid, idx, out) => tf.emitTrailingTransformIfNeeded(pid, idx, out), nextSketchId: () => `sk_${sketchSeq++}` }, lines)) {
      continue;
    }
    if (tryDecompilePlasticNode(node, i, { doc, params, bodyIdOfNode, resolveBranchAlias: (pIdx, idx, pid) => tf.resolveBranchAlias(pIdx, idx, pid), emitTrailingTransformIfNeeded: (pid, idx, out) => tf.emitTrailingTransformIfNeeded(pid, idx, out) }, lines)) {
      continue;
    }
    if (tryDecompileSheetMetalNode(node, i, { doc, nodes, params, bodyIdOfNode, foldTransformChain: (idx) => tf.foldTransformChain(idx), lookSuffixFor: (idx) => tf.lookSuffixFor(idx), resolveBranchAlias: (pIdx, idx, pid) => tf.resolveBranchAlias(pIdx, idx, pid), emitTrailingTransformIfNeeded: (pid, idx, out) => tf.emitTrailingTransformIfNeeded(pid, idx, out), nextSketchId: () => `sk_${sketchSeq++}` }, lines)) {
      continue;
    }
    if (tryDecompileClassASurfacingNode(node, i, { params, bodyIdOfNode, foldTransformChain: (idx) => tf.foldTransformChain(idx), lookSuffixFor: (idx) => tf.lookSuffixFor(idx), resolveBranchAlias: (pIdx, idx, pid) => tf.resolveBranchAlias(pIdx, idx, pid), emitTrailingTransformIfNeeded: (pid, idx, out) => tf.emitTrailingTransformIfNeeded(pid, idx, out) }, lines)) {
      continue;
    }
    if (tryDecompileAdvancedSurfacingNode(node, i, { doc, nodes, params, bodyIdOfNode, foldTransformChain: (idx) => tf.foldTransformChain(idx), lookSuffixFor: (idx) => tf.lookSuffixFor(idx), resolveBranchAlias: (pIdx, idx, pid) => tf.resolveBranchAlias(pIdx, idx, pid), emitTrailingTransformIfNeeded: (pid, idx, out) => tf.emitTrailingTransformIfNeeded(pid, idx, out), nextSketchId: () => `sk_${sketchSeq++}` }, lines)) {
      continue;
    }
    if (tryDecompileSurfaceOrSubdNode(node, i, { nodes, params, bodyIdOfNode, foldTransformChain: (idx) => tf.foldTransformChain(idx), lookSuffixFor: (idx) => tf.lookSuffixFor(idx), emitTrailingTransformIfNeeded: (pid, idx, out) => tf.emitTrailingTransformIfNeeded(pid, idx, out), nextSketchId: () => `sk_${sketchSeq++}` }, lines)) {
      continue;
    }
    if (tryDecompileFeaturePatternPlaneNode(node, i, { doc, nodes, params, bodyIdOfNode, planeNameOfNode, sketchIdOfNode, usedIds, nextSketchId: () => `sk_${sketchSeq++}`, resolveBranchAlias: (pIdx, idx, pid) => tf.resolveBranchAlias(pIdx, idx, pid), consumeOrCloneRef: (ref, origId, cIdx, out) => tf.consumeOrCloneRef(ref, origId, cIdx, out), emitTrailingTransformIfNeeded: (pid, idx, out) => tf.emitTrailingTransformIfNeeded(pid, idx, out) }, lines)) {
      continue;
    }
    if (tryDecompileFrameNode(node, i, { doc, nodes, usedIds, partPrefixToBodyId, partPrefixToBodyIds, params, bodyIdOfNode, foldTransformChain: (idx) => tf.foldTransformChain(idx), peekTransformChain: (idx) => tf.peekTransformChain(idx), lookSuffixFor: (idx) => tf.lookSuffixFor(idx), appearanceSuffixFor: (idx, side) => tf.appearanceSuffixFor(idx, side), frameState }, lines)) {
      continue;
    }

    if (node.kind === 'extrude') {
      const skNode = nodes[node.sketch];
      if (!skNode || skNode.kind !== 'sketch') continue;
      const height = numDim(node.height, params, 10);
      const fromOffset = node.from !== undefined ? numDim(node.from, params, 0) : 0;
      const draft = node.draft ?? 0;
      const hasDraft = Math.abs(draft) > 1e-9;
      const { terminalIdx, rot, at } = tf.foldTransformChain(i);
      const { id, suffix } = tf.lookSuffixFor(terminalIdx);
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);

      const plane = skNode.plane;
      const origin: [number, number, number] = plane
        ? [plane.origin[0], plane.origin[1], plane.origin[2]]
        : [0, 0, 0];

      const strut = !hasDraft ? tryDetectStrutExtrude(skNode, node, height, rot, at, params) : null;
      if (strut) {
        const secArg = strut.r !== undefined
          ? ` r=${fmtNum(strut.r)}`
          : ` size=[${fmtNum(strut.size![0])}, ${fmtNum(strut.size![1])}]`;
        const wallArg = strut.wall !== undefined ? ` wall=${fmtNum(strut.wall)}` : '';
        lines.push(`strut ${id} from=${fmtVec3(strut.from)} to=${fmtVec3(strut.to)}${secArg}${wallArg}${suffix}`);
        if (strut.needsTrailingTransform) {
          const tSuffix = transformSuffix(rot, at);
          if (tSuffix) lines.push(`transform ${id}${tSuffix}`);
        }
        continue;
      }

      if (!hasDraft && skNode.planeRef === undefined && skNode.profile === 'circle' && !skNode.holes?.length && isAxisAlignedNormal(plane)) {
        const r = numDim(skNode.radius, params, 5);
        const cx = numDim(skNode.center[0], params, 0);
        const cy = numDim(skNode.center[1], params, 0);
        const rawN: [number, number, number] = plane
          ? [plane.normal[0], plane.normal[1], plane.normal[2]]
          : [0, 0, 1];
        const rawX: [number, number, number] = plane
          ? [plane.xAxis[0], plane.xAxis[1], plane.xAxis[2]]
          : [1, 0, 0];
        const nLen = Math.hypot(rawN[0], rawN[1], rawN[2]) || 1;
        const xLen = Math.hypot(rawX[0], rawX[1], rawX[2]) || 1;
        const nUnit: [number, number, number] = [rawN[0] / nLen, rawN[1] / nLen, rawN[2] / nLen];
        const xUnit: [number, number, number] = [rawX[0] / xLen, rawX[1] / xLen, rawX[2] / xLen];
        const yUnit = cross3(nUnit, xUnit);
        const [nx, ny, nz] = nUnit;
        const axis: 'x' | 'y' | 'z' =
          Math.abs(nx) >= Math.abs(ny) && Math.abs(nx) >= Math.abs(nz)
            ? 'x'
            : Math.abs(ny) >= Math.abs(nx) && Math.abs(ny) >= Math.abs(nz)
              ? 'y'
              : 'z';
        const localCenter: [number, number, number] = [
          origin[0] + cx * xUnit[0] + cy * yUnit[0] + (fromOffset + height / 2) * nx,
          origin[1] + cx * xUnit[1] + cy * yUnit[1] + (fromOffset + height / 2) * ny,
          origin[2] + cx * xUnit[2] + cy * yUnit[2] + (fromOffset + height / 2) * nz,
        ];
        let rotatedCenter = localCenter;
        if (Math.abs(rot[0]) > 1e-6) rotatedCenter = rotateVec3(rotatedCenter, 'x', rot[0]);
        if (Math.abs(rot[1]) > 1e-6) rotatedCenter = rotateVec3(rotatedCenter, 'y', rot[1]);
        if (Math.abs(rot[2]) > 1e-6) rotatedCenter = rotateVec3(rotatedCenter, 'z', rot[2]);
        const finalAt: [number, number, number] = [
          rotatedCenter[0] + at[0],
          rotatedCenter[1] + at[1],
          rotatedCenter[2] + at[2],
        ];
        lines.push(`cylinder ${id} r=${fmtNum(r)} h=${fmtNum(height)} axis=${axis}${transformSuffix(rot, finalAt)}${suffix}`);
        continue;
      }

      const planeSpec = detectPlaneSpec(plane);
      if (!hasDraft && planeSpec.planeName === 'xy' && isZeroVec3(planeSpec.rot)) {
        const internalGear = tryDetectInternalGearSketch(skNode, params);
        if (internalGear) {
          const nzDir = (plane ? plane.normal[2] : 1) >= 0 ? 1 : -1;
          let localCenter: [number, number, number] = [origin[0], origin[1], origin[2] + nzDir * (fromOffset + height / 2)];
          if (Math.abs(rot[0]) > 1e-6) localCenter = rotateVec3(localCenter, 'x', rot[0]);
          if (Math.abs(rot[1]) > 1e-6) localCenter = rotateVec3(localCenter, 'y', rot[1]);
          if (Math.abs(rot[2]) > 1e-6) localCenter = rotateVec3(localCenter, 'z', rot[2]);
          const finalAt: [number, number, number] = [
            localCenter[0] + at[0],
            localCenter[1] + at[1],
            localCenter[2] + at[2],
          ];
          const defaultRim = Math.max(2.5, 2.5 * internalGear.mod);
          const rimArg = Math.abs(internalGear.rim - defaultRim) > 1e-4
            ? ` rim=${fmtNum(internalGear.rim)}`
            : '';
          const paArg = Math.abs(internalGear.pressureAngleDeg - 20) > 1e-4
            ? ` pressure_angle=${fmtNum(internalGear.pressureAngleDeg)}`
            : '';
          const phaseArg = Math.abs(internalGear.phaseDeg) > 1e-4
            ? ` phase=${fmtNum(internalGear.phaseDeg)}`
            : '';
          const axisArg = Math.abs(rot[0] + 90) < 1e-6 && Math.abs(rot[1]) < 1e-6 && Math.abs(rot[2]) < 1e-6
            ? ' axis=y'
            : Math.abs(rot[0]) < 1e-6 && Math.abs(rot[1] - 90) < 1e-6 && Math.abs(rot[2]) < 1e-6
              ? ' axis=x'
              : '';
          const tfArg = axisArg ? transformSuffix([0, 0, 0], finalAt) : transformSuffix(rot, finalAt);
          lines.push(
            `gear ${id} teeth=${internalGear.teeth} module=${fmtNum(internalGear.mod)} h=${fmtNum(height)} internal=true${rimArg}${paArg}${phaseArg}${axisArg}${tfArg}${suffix}`,
          );
          continue;
        }

        const gear = tryDetectGearLoop(skNode, params);
        if (gear) {
          const nzDir = (plane ? plane.normal[2] : 1) >= 0 ? 1 : -1;
          let localCenter: [number, number, number] = [origin[0], origin[1], origin[2] + nzDir * (fromOffset + height / 2)];
          if (Math.abs(rot[0]) > 1e-6) localCenter = rotateVec3(localCenter, 'x', rot[0]);
          if (Math.abs(rot[1]) > 1e-6) localCenter = rotateVec3(localCenter, 'y', rot[1]);
          if (Math.abs(rot[2]) > 1e-6) localCenter = rotateVec3(localCenter, 'z', rot[2]);
          const finalAt: [number, number, number] = [
            localCenter[0] + at[0],
            localCenter[1] + at[1],
            localCenter[2] + at[2],
          ];
          const boreArg = gear.bore > 0 ? ` bore=${fmtNum(gear.bore)}` : '';
          const paArg = Math.abs(gear.pressureAngleDeg - 20) > 1e-4
            ? ` pressure_angle=${fmtNum(gear.pressureAngleDeg)}`
            : '';
          const phaseArg = Math.abs(gear.phaseDeg) > 1e-4
            ? ` phase=${fmtNum(gear.phaseDeg)}`
            : '';
          const axisArg = Math.abs(rot[0] + 90) < 1e-6 && Math.abs(rot[1]) < 1e-6 && Math.abs(rot[2]) < 1e-6
            ? ' axis=y'
            : Math.abs(rot[0]) < 1e-6 && Math.abs(rot[1] - 90) < 1e-6 && Math.abs(rot[2]) < 1e-6
              ? ' axis=x'
              : '';
          const tfArg = axisArg ? transformSuffix([0, 0, 0], finalAt) : transformSuffix(rot, finalAt);
          lines.push(
            `gear ${id} teeth=${gear.teeth} module=${fmtNum(gear.mod)} h=${fmtNum(height)}${boreArg}${paArg}${phaseArg}${axisArg}${tfArg}${suffix}`,
          );
          continue;
        }

        const rack = tryDetectRackPolygon(skNode, params);
        if (rack) {
          const nzDir = (plane ? plane.normal[2] : 1) >= 0 ? 1 : -1;
          let localCenter: [number, number, number] = [origin[0], origin[1], origin[2] + nzDir * (fromOffset + height / 2)];
          if (Math.abs(rot[0]) > 1e-6) localCenter = rotateVec3(localCenter, 'x', rot[0]);
          if (Math.abs(rot[1]) > 1e-6) localCenter = rotateVec3(localCenter, 'y', rot[1]);
          if (Math.abs(rot[2]) > 1e-6) localCenter = rotateVec3(localCenter, 'z', rot[2]);
          const finalAt: [number, number, number] = [
            localCenter[0] + at[0],
            localCenter[1] + at[1],
            localCenter[2] + at[2],
          ];
          const defaultBaseH = Math.max(2.0, 2.0 * rack.mod);
          const baseHArg = Math.abs(rack.baseH - defaultBaseH) > 1e-4
            ? ` base_h=${fmtNum(rack.baseH)}`
            : '';
          const paArg = Math.abs(rack.pressureAngleDeg - 20) > 1e-4
            ? ` pressure_angle=${fmtNum(rack.pressureAngleDeg)}`
            : '';
          const phaseArg = Math.abs(rack.phaseMm) > 1e-4
            ? ` phase=${fmtNum(rack.phaseMm)}`
            : '';
          lines.push(
            `rack ${id} teeth=${rack.teeth} module=${fmtNum(rack.mod)} h=${fmtNum(height)}${baseHArg}${paArg}${phaseArg}${transformSuffix(rot, finalAt)}${suffix}`,
          );
          continue;
        }
      }

      const rawN: [number, number, number] = plane
        ? [plane.normal[0], plane.normal[1], plane.normal[2]]
        : [0, 0, 1];
      const nLen = Math.hypot(rawN[0], rawN[1], rawN[2]) || 1;
      const nUnit: [number, number, number] = [rawN[0] / nLen, rawN[1] / nLen, rawN[2] / nLen];
      const skOrigin: [number, number, number] = Math.abs(fromOffset) > 1e-9
        ? [origin[0] + nUnit[0] * fromOffset, origin[1] + nUnit[1] * fromOffset, origin[2] + nUnit[2] * fromOffset]
        : origin;
      const skId = `sk_${sketchSeq++}`;
      lines.push(formatSketchPlaneHeader(skId, skNode, planeNameOfNode, skOrigin));
      lines.push(...emitSketchPrimitiveLines(skNode, params));
      const draftArg = hasDraft ? ` draft=${fmtNum(draft)}` : '';
      lines.push(`extrude ${id} from ${skId} depth=${fmtNum(height)}${draftArg}${formatSketchOpTransformSuffix(rot, at, skOrigin, skNode.planeRef !== undefined)}${suffix}`);
      continue;
    }

    if (node.kind === 'revolve') {
      const skNode = nodes[node.sketch];
      if (!skNode || skNode.kind !== 'sketch') continue;
      const angle = numDim(node.angle, params, 360);
      const { terminalIdx, rot, at } = tf.foldTransformChain(i);
      const { id, suffix } = tf.lookSuffixFor(terminalIdx);
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);

      const arcCollarLine = tryFormatArcCollar(node, id, rot, at, suffix);
      if (arcCollarLine) { lines.push(arcCollarLine); continue; }
      const bellowsLine = tryFormatBellows(node, id, rot, at, suffix);
      if (bellowsLine) { lines.push(bellowsLine); continue; }

      if (node.axis !== 'x') {
        if (Math.abs(angle - 360) < 1e-4) {
          const sphereR = tryDetectSphereLoop(skNode, params);
          if (sphereR !== null) {
            lines.push(`sphere ${id} r=${fmtNum(sphereR)}${transformSuffix(rot, at)}${suffix}`);
            continue;
          }
        }
        const dome = tryDetectDomeLoop(skNode, params);
        if (dome) {
          const hArg = dome.h !== undefined ? ` h=${fmtNum(dome.h)}` : '';
          const wallArg = dome.wall !== undefined ? ` wall=${fmtNum(dome.wall)}` : '';
          const angleArg = Math.abs(angle - 360) > 1e-4 ? ` angle=${fmtNum(angle)}` : '';
          lines.push(`dome ${id} r=${fmtNum(dome.r)}${hArg}${wallArg}${angleArg}${transformSuffix(rot, at)}${suffix}`);
          continue;
        }
      }

      if (skNode.profile === 'circle' && Math.abs(angle - 360) < 1e-4) {
        const majorR = numDim(skNode.center[0], params, 0);
        const cy = numDim(skNode.center[1], params, 0);
        const minorR = numDim(skNode.radius, params, 0);
        if (majorR > minorR && minorR > 0 && Math.abs(cy) < 1e-6) {
          const revAxis = detectRevolveAxis(skNode.plane);
          lines.push(`torus ${id} R=${fmtNum(majorR)} r=${fmtNum(minorR)} axis=${revAxis}${transformSuffix(rot, at)}${suffix}`);
          continue;
        }
      }

      const skId = `sk_${sketchSeq++}`;
      lines.push(formatSketchPlaneHeader(skId, skNode, planeNameOfNode));
      lines.push(...emitSketchPrimitiveLines(skNode, params));
      const axis = node.axis === 'x' ? 'x' : 'y';
      const revSkOrigin: [number, number, number] = skNode.plane ? [skNode.plane.origin[0], skNode.plane.origin[1], skNode.plane.origin[2]] : [0, 0, 0];
      lines.push(`revolve ${id} from ${skId} axis=${axis} angle=${fmtNum(angle)}${formatSketchOpTransformSuffix(rot, at, revSkOrigin, skNode.planeRef !== undefined)}${suffix}`);
      continue;
    }

    if (node.kind === 'loft') {
      const { terminalIdx, rot, at } = tf.foldTransformChain(i);
      const { id, suffix } = tf.lookSuffixFor(terminalIdx);
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);

      const sectionIds: string[] = [];
      for (const sec of node.sections) {
        const skNode = nodes[sec.sketch];
        if (!skNode || skNode.kind !== 'sketch') continue;
        const skId = `sk_${sketchSeq++}`;
        sectionIds.push(skId);
        if (!sec.frame && sec.z === undefined) {
          lines.push(formatSketchPlaneHeader(skId, skNode, planeNameOfNode));
        } else {
          const z = sec.frame ? sec.frame.origin[2] : numDim(sec.z, params, 0);
          const atArg = Math.abs(z) > 1e-6 ? ` at=[0, 0, ${fmtNum(z)}]` : '';
          lines.push(`sketch ${skId} on xy${atArg}:`);
        }
        lines.push(...emitSketchPrimitiveLines(skNode, params));
      }
      if (sectionIds.length >= 2) {
        const fmtExactScalar = (v: number) => (Object.is(v, -0) ? '0' : String(v));
        const fmtExactVec3 = (p: readonly [number, number, number]) =>
          `[${p.map(fmtExactScalar).join(', ')}]`;
        const formatLoftGuideSpec = (
          g: NonNullable<Extract<ModelNode, { kind: 'loft' }>['guide']> |
            NonNullable<Extract<ModelNode, { kind: 'loft' }>['guides']>[number],
        ): string => {
          const ptsStr = `[${g.controlPoints.map(fmtExactVec3).join(', ')}]`;
          if (g.kind !== 'nurbs') return ptsStr;
          const n = g.controlPoints.length;
          const defaultDeg = Math.min(3, n - 1);
          const interior = n - defaultDeg - 1;
          const defaultKnots: number[] = [];
          for (let k = 0; k <= defaultDeg; k++) defaultKnots.push(0);
          for (let k = 1; k <= interior; k++) defaultKnots.push(k / (interior + 1));
          for (let k = 0; k <= defaultDeg; k++) defaultKnots.push(1);
          const rawWeights = (g as { weights?: readonly number[] }).weights;
          const hasNonUnitWeights =
            Array.isArray(rawWeights) && rawWeights.some((w) => Math.abs(w - 1) > 1e-12);
          const matchesDefault =
            g.degree === defaultDeg &&
            g.knots.length === defaultKnots.length &&
            g.knots.every((k, idx) => Math.abs(k - defaultKnots[idx]) <= 1e-12) &&
            !hasNonUnitWeights;
          if (matchesDefault) return ptsStr;
          const knotsStr = `[${g.knots.map(fmtExactScalar).join(', ')}]`;
          const weightsArg = hasNonUnitWeights && rawWeights
            ? `, weights=[${rawWeights.map(fmtExactScalar).join(', ')}]`
            : '';
          return `nurbs(pts=${ptsStr}, knots=${knotsStr}, degree=${g.degree}${weightsArg})`;
        };
        const hasGuides = node.guide !== undefined || (Array.isArray(node.guides) && node.guides.length > 0);
        let smoothArg = '';
        if (hasGuides) {
          smoothArg = node.smooth === true ? ' smooth=true' : node.smooth === false ? ' smooth=false' : '';
        } else {
          smoothArg = node.smooth === true ? ' smooth=true' : ' smooth=false';
        }
        let guideArg = '';
        if (node.guide) {
          guideArg = ` guide=${formatLoftGuideSpec(node.guide)}`;
        } else if (Array.isArray(node.guides) && node.guides.length >= 2) {
          const rails = node.guides.map(formatLoftGuideSpec).join(', ');
          guideArg = ` guides=[${rails}]`;
        }
        const closedArg = node.closed ? ' closed=true' : '';
        const contArg = `${node.startContinuity ? ` start_continuity=${node.startContinuity}` : ''}${node.endContinuity ? ` end_continuity=${node.endContinuity}` : ''}`;
        lines.push(`loft ${id} from [${sectionIds.join(', ')}]${smoothArg}${closedArg}${contArg}${guideArg}${transformSuffix(rot, at)}${suffix}`);
      }
      continue;
    }

    if (node.kind === 'sweep-curve') {
      const { terminalIdx, rot, at } = tf.foldTransformChain(i);
      const { id, suffix } = tf.lookSuffixFor(terminalIdx);
      if (tryDecompileFlexPipeNode(node, i, terminalIdx, flexPipeByNode, id, suffix, lines)) {
        bodyIdOfNode.set(i, id);
        bodyIdOfNode.set(terminalIdx, id);
        continue;
      }
      if (node.corrugation && tryDecompileCurvedBellowsNode(node, id, `sk_${sketchSeq++}`, rot, at, suffix, params, lines)) {
        bodyIdOfNode.set(i, id);
        bodyIdOfNode.set(terminalIdx, id);
        continue;
      }
      const skNode = nodes[node.sketch];
      if (!skNode || skNode.kind !== 'sketch') continue;
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);

      const rawPts3 = node.path.controlPoints;
      const innerHoleR = skNode.profile === 'circle' ? tryDetectConcentricHoleRadius(skNode, params) : null;
      if (skNode.profile === 'circle' && innerHoleR === null && !skNode.holes?.length) {
        const cx = numDim(skNode.center[0], params);
        const cy = numDim(skNode.center[1], params);
        const wireR = numDim(skNode.radius, params);
        const profPlane = skNode.plane;
        const profPlaneSpec = detectPlaneSpec(profPlane);
        const profOrigin: [number, number, number] = profPlane
          ? [profPlane.origin[0], profPlane.origin[1], profPlane.origin[2]]
          : [0, 0, 0];
        if (
          Math.hypot(cx, cy) <= 1e-5 &&
          wireR > 0 &&
          profPlaneSpec.planeName === 'xy' &&
          isZeroVec3(profOrigin) &&
          isZeroVec3(profPlaneSpec.rot)
        ) {
          const helix = tryDecompileHelixSweepPath(node.path);
          if (helix && helix.majorR > wireR && helix.pitch > wireR * 2 * 1.02) {
            const leftArg = helix.left ? ' left=true' : '';
            lines.push(
              `helix ${id} r=${fmtNum(helix.majorR)} pitch=${fmtNum(helix.pitch)} turns=${fmtNum(helix.turns)} wire=${fmtNum(wireR)}${leftArg}${transformSuffix(rot, at)}${suffix}`,
            );
            continue;
          }
          const multiSolid = !tryDecompileFilletedPolylinePath(node.path)
            ? tryDecompileMultiRadiusFilletedPolylinePath(node.path)
            : null;
          if (multiSolid) {
            const ptsStr = multiSolid.points.map(([x, y, z]) => `[${fmtNum(x)}, ${fmtNum(y)}, ${fmtNum(z)}]`).join(', ');
            lines.push(
              `pipe ${id} path=[${ptsStr}] r=${fmtNum(wireR)} bend_r=${fmtNum(multiSolid.maxR)}${transformSuffix(rot, at)}${suffix}`,
            );
            continue;
          }
        }
      }
      if (skNode.profile === 'circle' && innerHoleR !== null && rawPts3.length >= 2) {
        const outerR = numDim(skNode.radius, params, 5);
        const wall = outerR - innerHoleR;
        if (wall > 0 && outerR > wall + 0.1 - 1e-5) {
          const filleted = tryDecompileFilletedPolylinePath(node.path);
          const multi = !filleted ? tryDecompileMultiRadiusFilletedPolylinePath(node.path) : null;
          const isSmoothCubic =
            !filleted &&
            !multi &&
            node.path.degree === 3 &&
            (rawPts3.length - 1) % 3 === 0 &&
            rawPts3.length >= 4 &&
            node.path.weights.every((w) => Math.abs(w - 1) < 1e-6);
          const pts3 = filleted
            ? filleted.points
            : multi
              ? multi.points
              : isSmoothCubic
                ? rawPts3.filter((_, idx) => idx % 3 === 0)
                : rawPts3;
          const pathOptArg = filleted
            ? ` corner_r=${fmtNum(filleted.cornerR)}`
            : multi
              ? ` bend_r=${fmtNum(multi.maxR)}`
              : isSmoothCubic
                ? ' smooth=true'
                : '';
          const ptsStr = pts3.map(([x, y, z]) => `[${fmtNum(x)}, ${fmtNum(y)}, ${fmtNum(z)}]`).join(', ');
          lines.push(
            `pipe ${id} path=[${ptsStr}] r=${fmtNum(outerR)} wall=${fmtNum(wall)}${pathOptArg}${transformSuffix(rot, at)}${suffix}`,
          );
          continue;
        }
      }

      const profId = `sk_${sketchSeq++}`;
      const profPlane = skNode.plane;
      const profPlaneSpec = detectPlaneSpec(profPlane);
      const profOrigin: [number, number, number] = profPlane
        ? [profPlane.origin[0], profPlane.origin[1], profPlane.origin[2]]
        : [0, 0, 0];
      const profAtArg = !isZeroVec3(profOrigin) ? ` at=${fmtVec3(profOrigin)}` : '';
      const profRotArg = !isZeroVec3(profPlaneSpec.rot) ? ` rot=${fmtVec3(profPlaneSpec.rot)}` : '';
      lines.push(`sketch ${profId} on ${profPlaneSpec.planeName}${profAtArg}${profRotArg}:`);
      lines.push(...emitSketchPrimitiveLines(skNode, params));

      if (rawPts3.length >= 2) {
        const pathId = `sk_${sketchSeq++}`;
        const filleted = tryDecompileFilletedPolylinePath(node.path);
        const mixedCurve = !filleted ? tryDecompileMixedCurveSweepPath(node.path) : null;
        const openSpline = !filleted && !mixedCurve ? tryDecompileOpenPlanarSplinePath(node.path) : null;
        if (mixedCurve) {
          const pathAtArg = !isZeroVec3(mixedCurve.origin) ? ` at=${fmtVec3(mixedCurve.origin)}` : '';
          const pathRotArg = !isZeroVec3(mixedCurve.rot) ? ` rot=${fmtVec3(mixedCurve.rot)}` : '';
          lines.push(`sketch ${pathId} on ${mixedCurve.planeName}${pathAtArg}${pathRotArg}:`);
          lines.push(...mixedCurve.lines);
        } else if (openSpline) {
          const pathAtArg = !isZeroVec3(openSpline.origin) ? ` at=${fmtVec3(openSpline.origin)}` : '';
          const pathRotArg = !isZeroVec3(openSpline.rot) ? ` rot=${fmtVec3(openSpline.rot)}` : '';
          lines.push(`sketch ${pathId} on ${openSpline.planeName}${pathAtArg}${pathRotArg}:`);
          lines.push(...emitSketchPrimitiveLines(openSpline.sketchNode, params));
        } else {
          const hasPiecewiseCubicKnots =
            node.path.degree === 3 &&
            (rawPts3.length - 1) % 3 === 0 &&
            rawPts3.length >= 4 &&
            node.path.weights.every((w) => Math.abs(w - 1) < 1e-6) &&
            node.path.knots.length === rawPts3.length + 4 &&
            node.path.knots.slice(4, -4).every((k, idx, arr) => idx % 3 !== 0 || (arr[idx + 1] === k && arr[idx + 2] === k));
          const isSmoothCubic = !filleted && hasPiecewiseCubicKnots;
          const isGeneralBSpline = Boolean(node.guide) || (!filleted && !isSmoothCubic && node.path.degree >= 2 && rawPts3.length >= 4);
          if (isGeneralBSpline) {
            lines.push(`sketch ${pathId} on xy:`);
            lines.push(`  path ${formatExactNurbsCurveSpec(node.path)}`);
          } else {
            const pts3 = filleted
              ? filleted.points
              : isSmoothCubic
                ? rawPts3.filter((_, idx) => idx % 3 === 0)
                : rawPts3;
            const spanX = Math.max(...pts3.map((p) => p[0])) - Math.min(...pts3.map((p) => p[0]));
            const spanY = Math.max(...pts3.map((p) => p[1])) - Math.min(...pts3.map((p) => p[1]));
            const spanZ = Math.max(...pts3.map((p) => p[2])) - Math.min(...pts3.map((p) => p[2]));
            const pathOptArg = filleted
              ? ` corner_r=${fmtNum(filleted.cornerR)}`
              : isSmoothCubic
                ? ' smooth=true'
                : '';
            if (Math.min(spanX, spanY, spanZ) > 1e-4) {
              lines.push(`sketch ${pathId} on xy:`);
              lines.push(`  path [${pts3.map(([x, y, z]) => `[${fmtNum(x)}, ${fmtNum(y)}, ${fmtNum(z)}]`).join(', ')}]${pathOptArg}`);
            } else {
              let pathPlane: 'xy' | 'xz' | 'yz' = 'xy';
              let pathOrigin: [number, number, number] = [0, 0, 0];
              let pts2: [number, number][];
              if (spanZ <= spanX && spanZ <= spanY) {
                pathPlane = 'xy';
                pathOrigin = [0, 0, pts3[0][2]];
                pts2 = pts3.map((p) => [p[0], p[1]]);
              } else if (spanY <= spanX && spanY <= spanZ) {
                pathPlane = 'xz';
                pathOrigin = [0, pts3[0][1], 0];
                pts2 = pts3.map((p) => [p[0], p[2]]);
              } else {
                pathPlane = 'yz';
                pathOrigin = [pts3[0][0], 0, 0];
                pts2 = pts3.map((p) => [p[1], p[2]]);
              }
              const pathAtArg = !isZeroVec3(pathOrigin) ? ` at=${fmtVec3(pathOrigin)}` : '';
              lines.push(`sketch ${pathId} on ${pathPlane}${pathAtArg}:`);
              lines.push(`  path [${pts2.map(([x, y]) => `[${fmtNum(x)}, ${fmtNum(y)}]`).join(', ')}]${pathOptArg}`);
            }
          }
        }
        const law = node.sectionLaw;
        const lawTwistArg = law && Math.abs(law.twist) > 1e-6 ? ` twist=${Object.is(law.twist, -0) ? '0' : String(law.twist)}` : '';
        const lawScaleArg = law && Math.abs(law.scale - 1) > 1e-6 ? ` scale=${Object.is(law.scale, -0) ? '0' : String(law.scale)}` : '';
        let guideArg = '';
        if (node.guide) {
          const guideId = `sk_${sketchSeq++}`;
          lines.push(`sketch ${guideId} on xy:`);
          lines.push(`  path ${formatExactNurbsCurveSpec(node.guide.path)}`);
          guideArg = ` guide=${guideId}`;
        }
        lines.push(`sweep ${id} profile=${profId} path=${pathId}${guideArg}${lawTwistArg}${lawScaleArg}${transformSuffix(rot, at)}${suffix}`);
      }
      continue;
    }

    if (node.kind === 'draft') {
      const parentId = refId(node.parent);
      if (!parentId) continue;
      const pullAxis = typeof node.pull === 'string'
        ? (node.pull.replace(/^-/, '') as 'x' | 'y' | 'z')
        : 'z';
      const axisArg = pullAxis !== 'z' ? ` axis=${pullAxis}` : '';
      lines.push(`draft ${parentId} angle=${fmtNum(node.angle)}${axisArg}`);
      bodyIdOfNode.set(i, parentId);
      tf.emitTrailingTransformIfNeeded(parentId, i, lines);
      continue;
    }

    if (node.kind === 'mirror') {
      const originIdx = tf.mirroredCloneOrigin.get(node.parent.node);
      const refForLookup = originIdx !== undefined ? { node: originIdx, side: node.parent.side } : node.parent;
      const parentId = refId(refForLookup);
      if (!parentId) continue;
      if (tryFoldMirroredMultiBody(doc, i, node, parentId, tf, lines)) continue;
      const { terminalIdx, rot, at } = tf.foldTransformChain(i);
      const { id, suffix } = tf.lookSuffixFor(terminalIdx);
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);
      const plane = resolveDecompiledMirrorAcrossArg(doc, node, fmtNum);
      const keepArg = node.keep === false ? ' keep=false' : '';
      lines.push(`mirror ${id} from ${parentId} across ${plane}${keepArg}${transformSuffix(rot, at)}${suffix}`);
      continue;
    }

    const threadSpec = tf.threadOpByBoolNodeIdx.get(i);
    if (threadSpec && (node.kind === 'union' || node.kind === 'difference')) {
      const parentNodeIdx = node.kind === 'difference' ? node.parent.node : node.left.node;
      const parentId = bodyIdOfNode.get(parentNodeIdx);
      if (parentId) {
        const internalArg = threadSpec.internal ? ' internal=true' : '';
        const axisArg = threadSpec.axis !== 'z' ? ` axis=${threadSpec.axis}` : '';
        const atArg = threadSpec.at ? ` at=${fmtVec3(threadSpec.at)}` : '';
        const specArg = threadSpec.spec ? ` spec=${JSON.stringify(threadSpec.spec)}` : '';
        lines.push(
          `thread ${parentId}${specArg} d=${fmtNum(threadSpec.d)} pitch=${fmtNum(threadSpec.pitch)} length=${fmtNum(threadSpec.length)}${internalArg}${axisArg}${atArg}`,
        );
        tf.emitTrailingTransformIfNeeded(parentId, i, lines);
        continue;
      }
    }

    if (tryEmitEngraveScaleTicks(i, node, scaleTicksCtx, bodyIdOfNode, tf, lines)) continue;
    if (node.kind === 'union' || node.kind === 'intersect') {
      const leftId = refId(node.left);
      const rightId = refId(node.right);
      if (!leftId || !rightId) continue;
      const effLeft = tf.consumeOrCloneRef(node.left, leftId, i, lines);
      const effRight = tf.consumeOrCloneRef(node.right, rightId, i, lines);
      const { terminalIdx, rot, at } = tf.foldTransformChain(i);
      const { id, suffix } = tf.lookSuffixFor(terminalIdx);
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);
      lines.push(`${node.kind} ${effLeft} ${effRight} as ${id}`);
      const tSuffix = transformSuffix(rot, at);
      if (tSuffix || suffix) lines.push(`transform ${id}${tSuffix}${suffix}`);
      continue;
    }

    if (node.kind === 'difference') {
      const parentId = refId(node.parent);
      const toolId = refId(node.tool);
      if (!parentId || !toolId) continue;
      const effParent = tf.consumeOrCloneRef(node.parent, parentId, i, lines);
      const rawTool = nodes[node.tool.node];
      const zeroCloneTool = rawTool?.kind === 'translate' && bodyIdOfNode.get(rawTool.parent.node) === toolId
        && isZeroVec3([numDim(rawTool.offset[0], params), numDim(rawTool.offset[1], params), numDim(rawTool.offset[2], params)]);
      let effTool = tf.consumeOrCloneRef(zeroCloneTool ? rawTool.parent : node.tool, toolId, i, lines);
      if (node.keepTool && effTool === toolId) {
        let cl = `cl_${toolId}`;
        for (let k = 2; usedIds.has(cl); k++) cl = `cl_${toolId}_${k}`;
        usedIds.add(cl);
        lines.push(`clone ${cl} from ${toolId}`);
        effTool = cl;
      }
      const { terminalIdx, rot, at } = tf.foldTransformChain(i);
      const { id, suffix } = tf.lookSuffixFor(terminalIdx);
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);
      lines.push(`subtract ${effParent} ${effTool} as ${id}`);
      const tSuffix = transformSuffix(rot, at);
      if (tSuffix || suffix) lines.push(`transform ${id}${tSuffix}${suffix}`);
      continue;
    }

    if (node.kind === 'fillet') {
      const parentId = refId(node.parent);
      if (!parentId) continue;
      const radArg = formatDecompiledFilletRadius(node.radii, node.radius, numDim as (dim: never, params: Record<string, number>, fallback?: number) => number, params, fmtNum);
      const edgesArg = inferDecompiledEdgeFilterArg(doc, node);
      const extras = [node.continuity ? `continuity=${node.continuity}` : '', node.corner ? `corner=${node.corner}` : '', node.cornerSolution ? `corner_solution=${node.cornerSolution}` : '', node.setback !== undefined ? `setback=${fmtNum(numDim(node.setback, params, 1))}` : ''].filter(Boolean).join(' ');
      lines.push(`fillet ${parentId} ${radArg}${edgesArg}${extras ? ` ${extras}` : ''}`);
      bodyIdOfNode.set(i, parentId);
      tf.emitTrailingTransformIfNeeded(parentId, i, lines);
      continue;
    }

    if (node.kind === 'chamfer') {
      const parentId = refId(node.parent);
      if (!parentId) continue;
      const d = numDim(node.distance, params, 1);
      const d2 = node.distance2 !== undefined ? numDim(node.distance2, params) : undefined;
      const prof = d2 !== undefined ? `d1=${fmtNum(d)} d2=${fmtNum(d2)}${node.flip ? ' flip=true' : ''}` : node.angle !== undefined ? `d=${fmtNum(d)} angle=${fmtNum(node.angle)}${node.flip ? ' flip=true' : ''}` : `d=${fmtNum(d)}`;
      lines.push(`chamfer ${parentId} ${prof}${inferDecompiledEdgeFilterArg(doc, node)}`);
      bodyIdOfNode.set(i, parentId);
      tf.emitTrailingTransformIfNeeded(parentId, i, lines);
      continue;
    }

    if (node.kind === 'shell-walls') { const pid = refId(node.parent); if (pid) { lines.push(emitShellWallsLine(node, pid, doc)); bodyIdOfNode.set(i, pid); tf.emitTrailingTransformIfNeeded(pid, i, lines); } continue; }
    if (node.kind === 'shell') {
      const parentId = refId(node.parent);
      if (!parentId) continue;
      const thickness = numDim(node.thickness, params, 1);
      const openDirs: string[] = [];
      if (node.open && node.open.length > 0) {
        const parentBody = evaluateNodeParentBodyCached(doc, node.parent);
        if (parentBody) {
          for (const faceName of node.open) {
            const face = parentBody.mesh.faces.find((f) => f.name === faceName);
            if (!face?.normal) continue;
            let bestDir: string | undefined;
            let bestDot = 0.55;
            for (const [dirName, dirVec] of SHELL_DIR_NAMES) {
              const d = dot3(face.normal, dirVec);
              if (d > bestDot) {
                bestDot = d;
                bestDir = dirName;
              }
            }
            if (bestDir && !openDirs.includes(bestDir)) openDirs.push(bestDir);
          }
        }
      }
      const openArg = openDirs.length === 0
        ? ' open=none'
        : openDirs.length === 1
          ? ` open=${openDirs[0]}`
          : ` open=[${openDirs.join(', ')}]`;
      lines.push(`shell ${parentId} t=${fmtNum(thickness)}${openArg}`);
      bodyIdOfNode.set(i, parentId);
      tf.emitTrailingTransformIfNeeded(parentId, i, lines);
      continue;
    }

    if (node.kind === 'hole') {
      const parentId = refId(node.parent);
      if (!parentId) continue;
      const r = numDim(node.radius, params, 2);
      const axis = node.axis ?? 'z';
      const c0 = numDim(node.center[0], params, 0);
      const c1 = numDim(node.center[1], params, 0);
      const at: [number, number, number] = axis === 'x' ? [0, c0, c1] : axis === 'y' ? [c0, 0, c1] : [c0, c1, 0];
      const parts = [
        `hole ${parentId} d=${fmtNum(r * 2)}`,
        node.to === 'through' || node.depth === undefined ? 'through=true' : `depth=${fmtNum(numDim(node.depth, params, 10))}`,
        `at=${fmtVec3(at)}`,
      ];
      if (axis !== 'z') parts.push(`axis=${axis}`);
      if (node.side) parts.push(`side=${node.side}`);
      if (node.counterbore) {
        parts.push(`cb_d=${fmtNum(numDim(node.counterbore.diameter, params, r * 3))}`, `cb_depth=${fmtNum(numDim(node.counterbore.depth, params, 2))}`);
      }
      if (node.countersink !== undefined) {
        parts.push(`countersink_d=${fmtNum(node.countersink)}`);
        if (node.countersinkAngle !== undefined && Math.abs(node.countersinkAngle - 90) > 1e-6) {
          parts.push(`countersink_angle=${fmtNum(node.countersinkAngle)}`);
        }
      }
      lines.push(parts.join(' '));
      bodyIdOfNode.set(i, parentId);
      tf.emitTrailingTransformIfNeeded(parentId, i, lines);
      continue;
    }

    if (node.kind === 'translate') {
      const parentId = refId(node.parent);
      if (!parentId) continue;
      if (tf.tryEmitSharedTransformClone(i, node, parentId, lines)) continue;
      const at: [number, number, number] = [
        numDim(node.offset[0], params),
        numDim(node.offset[1], params),
        numDim(node.offset[2], params),
      ];
      const aSuffix = tf.appearanceSuffixFor(i);
      if (!isZeroVec3(at) || aSuffix) {
        lines.push(`transform ${parentId}${transformSuffix([0, 0, 0], at)}${aSuffix}`);
      }
      bodyIdOfNode.set(i, parentId);
      continue;
    }

    if (node.kind === 'rotate' && !node.axisVector) {
      const parentId = refId(node.parent);
      if (!parentId) continue;
      if (tf.tryEmitSharedTransformClone(i, node, parentId, lines)) continue;
      const rot: [number, number, number] = [
        node.axis === 'x' ? node.angle : 0,
        node.axis === 'y' ? node.angle : 0,
        node.axis === 'z' ? node.angle : 0,
      ];
      const aSuffix = tf.appearanceSuffixFor(i);
      if (!isZeroVec3(rot) || aSuffix) {
        lines.push(`transform ${parentId}${transformSuffix(rot, [0, 0, 0])}${aSuffix}`);
      }
      bodyIdOfNode.set(i, parentId);
      continue;
    }

    if (node.kind === 'linear-pattern') {
      const parentId = refId(node.parent);
      if (!parentId) continue;
      const deferTf = tf.mirroredCloneSources.has(i);
      const { terminalIdx, rot, at } = deferTf ? { terminalIdx: tf.peekTransformChain(i).terminalIdx, rot: [0, 0, 0] as [number, number, number], at: [0, 0, 0] as [number, number, number] } : tf.foldTransformChain(i);
      const { id, suffix } = tf.lookSuffixFor(terminalIdx);
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);
      const spacing = numDim(node.spacing, params, 10);
      const dir: [number, number, number] = node.direction
        ? [node.direction[0], node.direction[1], node.direction[2]]
        : node.axis === 'x'
          ? [1, 0, 0]
          : node.axis === 'y'
            ? [0, 1, 0]
            : [0, 0, 1];
      const step: [number, number, number] = [dir[0] * spacing, dir[1] * spacing, dir[2] * spacing];
      const sepArg = node.result === 'separate' ? ' separate=true' : '';
      lines.push(`pattern ${id} from ${parentId} linear count=${node.count} step=${fmtVec3(step)}${sepArg}${deferTf ? '' : `${transformSuffix(rot, at)}${suffix}`}`);
      if (deferTf) tf.emitTrailingTransformIfNeeded(id, i, lines);
      continue;
    }

    if (node.kind === 'circular-pattern') {
      const parentId = refId(node.parent);
      if (!parentId) continue;
      const deferTf = tf.mirroredCloneSources.has(i);
      const { terminalIdx, rot, at } = deferTf ? { terminalIdx: tf.peekTransformChain(i).terminalIdx, rot: [0, 0, 0] as [number, number, number], at: [0, 0, 0] as [number, number, number] } : tf.foldTransformChain(i);
      const { id, suffix } = tf.lookSuffixFor(terminalIdx);
      bodyIdOfNode.set(i, id);
      bodyIdOfNode.set(terminalIdx, id);
      const axis = node.axis ?? 'z';
      const inferredSpan = node.span ?? Math.round(node.angle * node.count * 1e6) / 1e6;
      const span = Math.abs(inferredSpan - 360) < 1e-3 ? 360 : inferredSpan;
      const centerArg = node.pivot
        ? ` center=${fmtVec3([numDim(node.pivot[0], params), numDim(node.pivot[1], params), numDim(node.pivot[2], params)])}`
        : '';
      const sepArg = node.result === 'separate' ? ' separate=true' : '';
      lines.push(`pattern ${id} from ${parentId} circular count=${node.count} axis=${axis} angle=${fmtNum(span)}${centerArg}${sepArg}${deferTf ? '' : `${transformSuffix(rot, at)}${suffix}`}`);
      if (deferTf) tf.emitTrailingTransformIfNeeded(id, i, lines);
      continue;
    }
  }

  // Flush any deferred frame and mirrored-pattern transforms whose children did not emit inside the main loop.
  flushDeferredFrameTransforms(frameState, lines);
  tf.flushDeferredPatternTransforms(lines);
  flushDecalScaleTicks(scaleTicksCtx, bodyIdOfNode, lines);

  // 4b. Face-level colors / materials
  emitDecompiledFacePaints(doc, bodyIdOfNode, lines, options?._forcedFaceMaterialsByKey);

  // 5. Assembly mates, 6. Simulation studies, 7. Design checks, & 8. Tours
  emitDecompiledMates(doc, usedIds, partPrefixToBodyId, lines);
  emitDecompiledSimulationStudy(doc, lines);
  emitDecompiledChecks(doc, lines, usedIds, partPrefixToBodyId, partPrefixToBodyIds);
  restoreSymbolicCheckLines(doc, lines, emittedLetNames);
  emitDecompiledToursSection(doc, bodyIdOfNode, usedIds, partPrefixToBodyId, partPrefixToBodyIds, lines);

  return `${finalizeDecompiledVariants(lines).join('\n').trimEnd()}\n`;
}
