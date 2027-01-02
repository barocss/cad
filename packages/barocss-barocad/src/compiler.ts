import { classifyBarocadError, classifyBarocadWarning } from './compiler/diagnostics.js';
import { bodyNodeOf, emptyDoc, prefixDoc, type ModelNode } from '@barocss/cad-model/doc';
import {
  detectSubassemblyCycles,
  instantiateAssemblyAndRepeats,
  partitionBarocadSourceLines,
  type DeferredTopLevelBlock,
} from './compiler/assemblyAndRepeat.js';
import { parseCommandHead } from './compiler/astDispatch.js';
import { measureEmittedTargetAabb } from './compiler/placeTransforms.js';
import { measureEmittedCoaxialAxis } from './compiler/placeCoaxialHelper.js';
import { anchorsMapToRecord } from './compiler/anchorHelpers.js';
import { precomputePlacedAnchors } from './compiler/anchorPrecompute.js';
import { createSliceEvaluatorContext, evaluateBarocadDocCached } from './compiler/sliceEvalCache.js';
import { buildCompiledGearsList, solveGearAndRackPhases } from './compiler/gearRackPhaseSolver.js';
import { resolveCompiledFlexPipes } from './compiler/flexPipeBuilders.js';
import { registerCompiledFlexPipes } from './decompiler/flexPipeEmitter.js';
import { registerCompiledInstances } from './decompiler/instanceGroupingEmitter.js';
import { registerCompiledLetVars } from './decompiler/renderMatesEmitter.js';
import {
  getEnvLetDecls,
  registerCompiledLetDecls,
  registerCompiledRawChecks,
} from './decompiler/fixedPointDatumHelpers.js';
import {
  evaluateDeferredAssemblyChecks,
  type DeferredAssemblyCheckSpec,
} from './assemblyClearance.js';
import { emitGeometryLines, type GeometryEmitterState } from './compiler/geometryScopeEmitter.js';
import type { EdgeSetBinding } from './compiler/precisionEdgeSelectors.js';
import type { BarocadBearingRow } from './compiler/mechanicalElementBuilders.js';
import type { BarocadDriveRow } from './compiler/driveHardwareBuilders.js';
import type { BarocadOringRow } from './compiler/linkageHardwareBuilders.js';
import type { BarocadRingRow } from './compiler/retainingHardwareBuilders.js';
import type { BarocadConnectorRow, ConnectorOpeningHandle } from './compiler/enclosureJoineryBuilders.js';
import {
  buildBarocadDownloadFilename,
  collectPlacedPartNames,
  extractBarocadBlock,
  formatKernelEvalError,
  stripBarocadBlock,
  updateBarocadParam,
} from './compiler/parseHelpers.js';
import {
  attachBodiesRenderAndMatesToDoc,
  attachSimulationStudiesToDoc,
  parseMateSpecs,
  parseRenderSpec,
  parseStudySpecs,
} from './compiler/renderMatesStudies.js';
import { attachToursToDoc, parseTourSpecs } from './compiler/tourBuilder.js';
import {
  applyCutawayDirectives,
  extractCutawayLines,
  parseCutawayDirectives,
} from './compiler/cutawayBuilder.js';
import {
  datumsMapToRecord,
  extractDatumLines,
  parseDatumDeclarations,
  registerCompiledDatums,
  rewriteCutawayDatumRefs,
  rewriteMateAxisDatumRefs,
  rewriteMirrorDatumRefs,
  rewriteRenderSectionDatumRefs,
  rewriteSketchDatumRefs,
  rewriteTourSectionDatumRefs,
} from './compiler/datumBuilder.js';
import { applyExplodeDirective, extractExplodeLines, parseExplodeDirective } from './compiler/explodeBuilder.js';
import { applyVariantOverrides, extractVariantBlocks, registerCompiledVariants } from './compiler/variantBuilder.js';
import { hoistAndEvaluateTopLevelParams, registerCompiledSpecVersion } from './compiler/versionAndParamOrder.js';
import { desugarWithBlocks } from './compiler/withBlockHelper.js';
import {
  DEFAULT_MAX_IMPORT_DEPTH,
  DEFAULT_MAX_IMPORT_READS,
  normalizeImportPath,
  type CachedSubpartBuild,
  type SubpartImportSession,
} from './compiler/subpartImport.js';
import type { BodyRecord, PendingGearPrim, PendingRackPrim, PlaneRecord, SketchRecord, SourceLine } from './compiler/types.js';
import type {
  BarocadAnchorSpec,
  BarocadCalloutSpec,
  BarocadCheckResult,
  BarocadCompileOptions,
  BarocadCompileResult,
  BarocadFlexPipeSpec,
  BarocadInstanceSpec,
  BarocadMaterialDef,
  BarocadParam,
  BarocadSkippedBlend,
} from './types.js';

export {
  buildBarocadDownloadFilename,
  extractBarocadBlock,
  formatKernelEvalError,
  stripBarocadBlock,
  updateBarocadParam,
};

/**
 * Compiles a BaroCAD v10 DSL script (`gear` external + `internal=true`, `rack`, `spline`, `strut`,
 * multi-open `shell`, `let`, `pipe`, `dome`, rounded-corner `polygon`, `repeat`, `material`,
 * `render:`, `part`/`subassembly`/`place`, `helix`, `thread`, `emboss`/`engrave`, `sweep`,
 * `draft`, `ellipse`, `mate`, `study:`, `loft`, `mirror`) into a verified `StudioDoc`.
 */
interface SubpartCompileCapture {
  emittedBodies?: ReadonlyMap<string, BodyRecord>;
  bearingRows?: readonly BarocadBearingRow[];
  driveRows?: readonly BarocadDriveRow[];
  oringRows?: readonly BarocadOringRow[];
  ringRows?: readonly BarocadRingRow[];
  connectorRows?: readonly BarocadConnectorRow[];
  rawFlexPipes?: readonly BarocadFlexPipeSpec[];
}

const PRE_ASSEMBLY_DECL_VERBS: ReadonlySet<string> = new Set([
  'param', 'let', 'fn', 'material', 'anchor', 'check', 'callout',
]);

function splitTopLevelForAssemblyOrder(
  topLevelLines: readonly SourceLine[],
  earliestAssemblyLine: number,
): { preAssemblyTopLines: SourceLine[]; deferredTopBlocks: DeferredTopLevelBlock[] } {
  if (!Number.isFinite(earliestAssemblyLine) || topLevelLines.length === 0) {
    return { preAssemblyTopLines: [...topLevelLines], deferredTopBlocks: [] };
  }
  const blocks: DeferredTopLevelBlock[] = [];
  let current: SourceLine[] | null = null;
  for (const line of topLevelLines) {
    if (line.indent === 0 || current === null) {
      if (current) blocks.push({ lineNo: current[0].lineNo, lines: current });
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current) blocks.push({ lineNo: current[0].lineNo, lines: current });

  const preAssemblyTopLines: SourceLine[] = [];
  const deferredTopBlocks: DeferredTopLevelBlock[] = [];
  for (const block of blocks) {
    const verb = parseCommandHead(block.lines[0].text).verb;
    if (PRE_ASSEMBLY_DECL_VERBS.has(verb) || block.lineNo < earliestAssemblyLine) {
      preAssemblyTopLines.push(...block.lines);
    } else {
      deferredTopBlocks.push(block);
    }
  }
  return { preAssemblyTopLines, deferredTopBlocks };
}

export function compileBarocad(
  source: string,
  _baseDocName?: string,
  options?: BarocadCompileOptions,
): BarocadCompileResult {
  return compileBarocadInternal(source, _baseDocName, options, undefined);
}

function compileBarocadInternal(
  source: string,
  _baseDocName: string | undefined,
  options: BarocadCompileOptions | undefined,
  parentSession: SubpartImportSession | undefined,
  subCapture?: SubpartCompileCapture,
): BarocadCompileResult {
  const errors: string[] = [];
  const kernelErrors: string[] = [];
  const maxTotalInstances = options?.maxTotalInstances;
  if (
    maxTotalInstances !== undefined &&
    (!Number.isFinite(maxTotalInstances) || !Number.isInteger(maxTotalInstances) || maxTotalInstances < 1)
  ) {
    const msg = `Invalid maxTotalInstances option (${String(maxTotalInstances)}): expected a positive finite integer.`;
    return { ok: false, errors: [msg], kernelErrors: [msg], diagnostic: classifyBarocadError(msg, { source }) };
  }
  const maxImportDepth = options?.maxImportDepth ?? parentSession?.maxImportDepth ?? DEFAULT_MAX_IMPORT_DEPTH;
  if (!Number.isFinite(maxImportDepth) || !Number.isInteger(maxImportDepth) || maxImportDepth < 1) {
    const msg = `Invalid maxImportDepth option (${String(maxImportDepth)}): expected a positive finite integer.`;
    return { ok: false, errors: [msg], kernelErrors: [msg], diagnostic: classifyBarocadError(msg, { source }) };
  }
  const maxImportReads = options?.maxImportReads ?? parentSession?.maxImportReads ?? DEFAULT_MAX_IMPORT_READS;
  if (!Number.isFinite(maxImportReads) || !Number.isInteger(maxImportReads) || maxImportReads < 1) {
    const msg = `Invalid maxImportReads option (${String(maxImportReads)}): expected a positive finite integer.`;
    return { ok: false, errors: [msg], kernelErrors: [msg], diagnostic: classifyBarocadError(msg, { source }) };
  }
  const compileSubSource = (subSrc: string, subPath: string, sess: SubpartImportSession): CachedSubpartBuild => {
    const childSession: SubpartImportSession = { ...sess, sourcePath: subPath };
    const subPartitioned = partitionBarocadSourceLines(subSrc, []);
    const hasAnyNonComment =
      subPartitioned.topLevelLines.length > 0
      || subPartitioned.partOrder.length > 0
      || subPartitioned.subassemblyOrder.length > 0
      || subPartitioned.placementEntries.length > 0;
    if (!hasAnyNonComment) return { nodes: [], bodies: [] };
    const capture: SubpartCompileCapture = {};
    const subRes = compileBarocadInternal(
      subSrc,
      subPath,
      { ...options, sourcePath: subPath, variant: undefined },
      childSession,
      capture,
    );
    if (!subRes.ok) {
      if (subRes.errors.length === 1 && subRes.errors[0] === 'BaroCAD script produced no 3D geometry nodes.') {
        return { nodes: [], bodies: [] };
      }
      throw new Error(`Failed compiling imported "${subPath}": ${subRes.errors[0]}`);
    }
    const subBodies: CachedSubpartBuild['bodies'] = Object.entries(subRes.doc.bodies ?? {}).map(([k, meta]) => {
      const ref = bodyNodeOf(subRes.doc.nodes, k);
      const nodeIdx = ref?.node ?? 0;
      const side = (ref?.side as BodyRecord['side']) ?? 'solid';
      const bodyName = meta.name || `body_${nodeIdx}`;
      const capturedRec = capture.emittedBodies?.get(bodyName);
      return {
        name: bodyName,
        nodeIdx,
        side,
        ...(meta.color ? { color: meta.color } : capturedRec?.color ? { color: capturedRec.color } : {}),
        ...(capturedRec?.material ? { material: capturedRec.material } : {}),
        ...(capturedRec?.faceColors ? { faceColors: { ...capturedRec.faceColors } } : {}),
        ...(capturedRec?.faceMaterials ? { faceMaterials: { ...capturedRec.faceMaterials } } : {}),
        ...(capturedRec?.partCount ? { partCount: capturedRec.partCount } : {}),
        ...(capturedRec?.decalOf ? { decalOf: capturedRec.decalOf } : {}),
        ...(capturedRec?.decalScaleTicks ? { decalScaleTicks: capturedRec.decalScaleTicks } : {}),
        ...(capturedRec?.decalText ? { decalText: capturedRec.decalText } : {}),
      };
    });
    return {
      nodes: subRes.doc.nodes,
      bodies: subBodies,
      ...(capture.bearingRows && capture.bearingRows.length > 0 ? { bearingRows: capture.bearingRows } : {}),
      ...(capture.driveRows && capture.driveRows.length > 0 ? { driveRows: capture.driveRows } : {}),
      ...(capture.oringRows && capture.oringRows.length > 0 ? { oringRows: capture.oringRows } : {}),
      ...(capture.ringRows && capture.ringRows.length > 0 ? { ringRows: capture.ringRows } : {}),
      ...(capture.connectorRows && capture.connectorRows.length > 0 ? { connectorRows: capture.connectorRows } : {}),
      ...(capture.rawFlexPipes && capture.rawFlexPipes.length > 0 ? { rawFlexPipes: capture.rawFlexPipes } : {}),
    };
  };
  const entryPath = options?.sourcePath ? normalizeImportPath(options.sourcePath) : undefined;
  const importSession: SubpartImportSession = parentSession
    ? { ...parentSession, ...(entryPath ? { sourcePath: entryPath } : {}) }
    : {
        resolveImport: options?.resolveImport,
        files: options?.files,
        sourcePath: entryPath,
        maxImportDepth,
        maxImportReads,
        importStack: entryPath ? [entryPath] : [],
        counters: { totalReads: 0 },
        cache: new Map(),
        compileSubSource,
      };
  const warnings: string[] = [];
  const skippedBlends: BarocadSkippedBlend[] = [];
  const params: BarocadParam[] = [];
  const checks: BarocadCheckResult[] = [];
  const deferredAssemblyChecks: DeferredAssemblyCheckSpec[] = [];
  const materialsMap = new Map<string, BarocadMaterialDef>();
  const materialLineByName = new Map<string, number>();
  const materialsList: BarocadMaterialDef[] = [];
  const topEnv: Record<string, number> = {};
  const paramEnv: Record<string, number> = {};
  const declaredTopVars = new Set<string>();
  const topEdgeSets = new Map<string, EdgeSetBinding>();
  const topSketches = new Map<string, SketchRecord>();
  const topFailedSketches = new Set<string>();
  const topPlanes = new Map<string, PlaneRecord>();
  const topLocalBodies = new Map<string, BodyRecord>();
  const topConnectorOpeningHandles = new Map<string, ConnectorOpeningHandle>();
  const nodes: ModelNode[] = [];
  const emittedBodies = new Map<string, BodyRecord>();
  const pendingGearsByExtrudeIdx = new Map<number, PendingGearPrim>();
  const pendingRacksByExtrudeIdx = new Map<number, PendingRackPrim>();
  const bearingRowsMap = new Map<string, BarocadBearingRow>();
  const driveRowsMap = new Map<string, BarocadDriveRow>();
  const oringRowsMap = new Map<string, BarocadOringRow>();
  const ringRowsMap = new Map<string, BarocadRingRow>();
  const connectorRowsMap = new Map<string, BarocadConnectorRow>();
  const flexPipesList: BarocadFlexPipeSpec[] = [];
  const anchorsMap = new Map<string, BarocadAnchorSpec>();
  const calloutsList: BarocadCalloutSpec[] = [];
  const rawInstances: BarocadInstanceSpec[] = [];
  const partsList: string[] = [];

  const sliceCtx = createSliceEvaluatorContext(nodes, paramEnv, warnings, materialsMap, bearingRowsMap, driveRowsMap, oringRowsMap, ringRowsMap, connectorRowsMap, skippedBlends);

  // Pass 1: Partition top-level statements, render/study blocks, parts, subassemblies, repeats, mates, and places.
  const partitioned = partitionBarocadSourceLines(desugarWithBlocks(source, errors), errors);

  const emitterState: GeometryEmitterState = {
    topEnv,
    paramEnv,
    declaredTopVars,
    topEdgeSets,
    topSketches,
    topFailedSketches,
    topPlanes,
    topLocalBodies,
    topConnectorOpeningHandles,
    params,
    checks,
    deferredAssemblyChecks,
    materialsMap,
    materialLineByName,
    materialsList,
    emittedBodies,
    pendingGearsByExtrudeIdx,
    pendingRacksByExtrudeIdx,
    bearingRowsMap,
    driveRowsMap,
    oringRowsMap,
    ringRowsMap,
    connectorRowsMap,
    flexPipesList,
    anchorsMap,
    calloutsList,
    errors,
    sliceCtx,
    importSession,
  };

  // Detect any cyclic subassembly references upfront, hoist top-level params (supporting
  // forward references & flexible declaration order, #6080), and pre-resolve template anchors.
  detectSubassemblyCycles(partitioned.subassemblyTemplates, partitioned.subassemblyOrder, errors);
  if (errors.length > 0) return { ok: false, errors, kernelErrors, diagnostic: classifyBarocadError(errors[0], { source }) };
  const { cutawayLines, remainingLines: topLevelLinesWithoutCutaway } = extractCutawayLines(partitioned.topLevelLines);
  const { explodeLines, remainingLines: topLevelLinesWithoutExplode } = extractExplodeLines(topLevelLinesWithoutCutaway);
  const {
    variants: variantBlocks,
    variantNames,
    remainingLines: topLevelLinesBeforeVariant,
  } = extractVariantBlocks(topLevelLinesWithoutExplode, errors);
  const topLevelLinesBeforeDatum = applyVariantOverrides(
    topLevelLinesBeforeVariant,
    variantBlocks,
    variantNames,
    options?.variant,
    errors,
    partitioned,
  );
  const { datumLines, remainingLines: topLevelLinesAfterDatum } = extractDatumLines(topLevelLinesBeforeDatum, errors);
  if (errors.length > 0) return { ok: false, errors, kernelErrors, diagnostic: classifyBarocadError(errors[0], { source }) };
  const hoistedParamLines = hoistAndEvaluateTopLevelParams(topLevelLinesAfterDatum, emitterState);
  emitterState.hoistedParamLines = hoistedParamLines;
  const datums = parseDatumDeclarations(datumLines, topEnv, errors);
  const topLevelLines = datums.size > 0
    ? rewriteMirrorDatumRefs(rewriteSketchDatumRefs(topLevelLinesAfterDatum, datums, errors), datums, errors)
    : topLevelLinesAfterDatum;
  const resolvedCutawayLines = datums.size > 0
    ? rewriteCutawayDatumRefs(cutawayLines, datums, errors)
    : cutawayLines;
  const resolvedRenderLines = datums.size > 0
    ? rewriteRenderSectionDatumRefs(partitioned.renderLines, datums, errors)
    : partitioned.renderLines;
  const resolvedRawMateLines = datums.size > 0
    ? rewriteMateAxisDatumRefs(partitioned.rawMateLines, datums, errors)
    : partitioned.rawMateLines;
  const resolvedTourBlocks = datums.size > 0
    ? rewriteTourSectionDatumRefs(partitioned.tourBlocks, datums, errors)
    : partitioned.tourBlocks;
  if (datums.size > 0) {
    for (const tpl of partitioned.partOrder) {
      const rewrittenBody = rewriteMirrorDatumRefs(rewriteSketchDatumRefs(tpl.bodyLines, datums, errors), datums, errors);
      tpl.bodyLines.splice(0, tpl.bodyLines.length, ...rewrittenBody);
    }
  }
  if (errors.length > 0) return { ok: false, errors, kernelErrors, diagnostic: classifyBarocadError(errors[0], { source }) };
  precomputePlacedAnchors(partitioned, topEnv, anchorsMap, maxTotalInstances);

  // Pass 2: Evaluate top-level params/lets/materials/checks/pre-assembly geometry first,
  // deferring post-assembly top-level geometry/sketch blocks to interleave in source order (#6704).
  const placedNamesForOrder = new Set<string>(collectPlacedPartNames(partitioned.placementEntries).map((p) => p.partName));
  for (const sub of partitioned.subassemblyOrder) {
    for (const pl of collectPlacedPartNames(sub.entries)) placedNamesForOrder.add(pl.partName);
  }
  let earliestAssemblyLine = Infinity;
  for (const entry of partitioned.placementEntries) {
    if (entry.lineNo < earliestAssemblyLine) earliestAssemblyLine = entry.lineNo;
  }
  for (const part of partitioned.partOrder) {
    if (!placedNamesForOrder.has(part.name) && part.lineNo < earliestAssemblyLine) earliestAssemblyLine = part.lineNo;
  }
  for (const sub of partitioned.subassemblyOrder) {
    if (!placedNamesForOrder.has(sub.name) && sub.lineNo < earliestAssemblyLine) earliestAssemblyLine = sub.lineNo;
  }
  const { preAssemblyTopLines, deferredTopBlocks } = splitTopLevelForAssemblyOrder(topLevelLines, earliestAssemblyLine);
  emitGeometryLines(preAssemblyTopLines, { instanceAt: [0, 0, 0], instanceRot: [0, 0, 0] }, emitterState);

  // Parse `render:` block after params are evaluated.
  const initialRenderSpec = parseRenderSpec(resolvedRenderLines, topEnv, warnings, errors);

  // Measure a template's exact rotated AABB in a scratch emitter so `place ... on <target>.<face>`
  // emits only the final seated translate node into the real document (clean round-trip & zero extra nodes).
  const measureTemplateRotatedAabb = (
    targetName: string,
    rot: readonly [number, number, number],
    mirror?: 'xy' | 'xz' | 'yz',
  ) => {
    const scratchNodes: ModelNode[] = [...nodes];
    const scratchBodies = new Map<string, BodyRecord>(emittedBodies);
    const scratchBearingRows = new Map(bearingRowsMap);
    const scratchDriveRows = new Map(driveRowsMap);
    const scratchOringRows = new Map(oringRowsMap);
    const scratchRingRows = new Map(ringRowsMap);
    const scratchConnectorRows = new Map(connectorRowsMap);
    const scratchSliceCtx = createSliceEvaluatorContext(
      scratchNodes, paramEnv, [], materialsMap,
      scratchBearingRows, scratchDriveRows, scratchOringRows, scratchRingRows, scratchConnectorRows, [],
    );
    const scratchState: GeometryEmitterState = {
      topEnv,
      paramEnv,
      declaredTopVars: new Set(declaredTopVars),
      topEdgeSets: new Map(topEdgeSets),
      topSketches: new Map(topSketches),
      topFailedSketches: new Set(topFailedSketches),
      topPlanes: new Map(topPlanes),
      topLocalBodies: new Map(topLocalBodies),
      topConnectorOpeningHandles: new Map(topConnectorOpeningHandles),
      params: [],
      checks: [],
      deferredAssemblyChecks: [],
      materialsMap,
      materialLineByName,
      materialsList: [],
      emittedBodies: scratchBodies,
      pendingGearsByExtrudeIdx: new Map(),
      pendingRacksByExtrudeIdx: new Map(),
      bearingRowsMap: scratchBearingRows,
      driveRowsMap: scratchDriveRows,
      oringRowsMap: scratchOringRows,
      ringRowsMap: scratchRingRows,
      connectorRowsMap: scratchConnectorRows,
      flexPipesList: [],
      anchorsMap: new Map(anchorsMap),
      calloutsList: [],
      errors: [],
      sliceCtx: scratchSliceCtx,
      importSession,
      hoistedParamLines,
    };
    const scratchPart = partitioned.partTemplates.get(targetName);
    const scratchSub = partitioned.subassemblyTemplates.get(targetName);
    if (!scratchPart && !scratchSub) return null;
    const scratchPartitioned = {
      ...partitioned,
      partOrder: [],
      subassemblyOrder: [],
      rawMateLines: [],
      placementEntries: [
        {
          kind: 'place' as const,
          lineNo: 0,
          partName: targetName,
          alias: '__seat_probe__',
          rotRaw: `[${rot[0]}, ${rot[1]}, ${rot[2]}]`,
          ...(mirror ? { mirror, mirrorKeep: false } : {}),
        },
      ],
    };
    instantiateAssemblyAndRepeats(
      scratchPartitioned,
      topEnv,
      materialsMap,
      [],
      scratchState.errors,
      (lines, scope) => emitGeometryLines(lines, scope, scratchState),
      undefined,
      maxTotalInstances,
      { anchorsOut: scratchState.anchorsMap, ignoreMissingMaterials: true },
    );
    const measured = measureEmittedTargetAabb(scratchBodies, scratchSliceCtx, '__seat_probe__');
    if (!measured) {
      if (scratchState.errors.length > 0) {
        throw new Error(scratchState.errors[0].replace(/^Line\s+\d+(?:,\s*Col\s+\d+)?:\s*/i, ''));
      }
      for (const [k, probeRec] of scratchBodies) {
        if (probeRec.consumed) continue;
        if (k !== '__seat_probe__' && !k.startsWith('__seat_probe__.')) continue;
        const probeSlice = scratchSliceCtx.evaluateTargetSlice(probeRec.nodeIdx, probeRec.side ?? 'solid');
        if (!probeSlice.ok && probeSlice.errorMessage) {
          throw new Error(`in "${targetName}": ${probeSlice.errorMessage}`);
        }
      }
    }
    return measured;
  };

  // Instantiate unplaced parts/subassemblies and unroll top-level `place` & `repeat` blocks.
  instantiateAssemblyAndRepeats(
    partitioned,
    topEnv,
    materialsMap,
    partsList,
    errors,
    (lines, scope) => emitGeometryLines(lines, scope, emitterState),
    rawInstances,
    maxTotalInstances,
    {
      anchorsOut: anchorsMap,
      validateSubassemblyAnchors: true,
      ...(deferredTopBlocks.length > 0 ? { deferredTopBlocks } : {}),
      measureTargetWorldAabb: (prefix) => measureEmittedTargetAabb(emittedBodies, sliceCtx, prefix),
      measureTargetCoaxialAxis: (prefix, ref, preferredAxis) =>
        measureEmittedCoaxialAxis(
          emittedBodies,
          sliceCtx,
          prefix,
          ref,
          preferredAxis,
          (targetPrefix) => measureEmittedTargetAabb(emittedBodies, sliceCtx, targetPrefix),
        ),
      measureTemplateRotatedAabb,
    },
  );

  // Solve unified spanning-tree tooth phase alignment across all meshing gears & racks.
  const gearNetwork = solveGearAndRackPhases(
    sliceCtx,
    emittedBodies,
    pendingGearsByExtrudeIdx,
    pendingRacksByExtrudeIdx,
    errors,
    warnings,
  );

  // Validate assembly mates, simulation study blocks, guided tour storyboards, and explode directive.
  const matesList = parseMateSpecs(resolvedRawMateLines, partsList, emittedBodies, gearNetwork, topEnv, errors, warnings, anchorsMap);
  const studiesList = parseStudySpecs(partitioned.studyBlocks, topEnv, errors);
  const toursList = parseTourSpecs(resolvedTourBlocks, topEnv, params, emittedBodies, partsList, anchorsMap, errors);
  const cutawaySpecs = parseCutawayDirectives(resolvedCutawayLines, topEnv, errors);
  const explodeDirective = parseExplodeDirective(explodeLines, topEnv, errors);

  if (errors.length > 0) return { ok: false, errors, kernelErrors, diagnostic: classifyBarocadError(errors[0], { source }) };
  if (nodes.length === 0) {
    const msg = 'BaroCAD script produced no 3D geometry nodes.';
    return { ok: false, errors: [msg], kernelErrors: [msg], diagnostic: classifyBarocadError(msg, { source }) };
  }

  if (cutawaySpecs.length > 0) {
    applyCutawayDirectives(cutawaySpecs, emittedBodies, sliceCtx, warnings, rawInstances);
  }

  const base = emptyDoc();
  base.parameters = { ...paramEnv };
  base.nodes = nodes;
  if (bearingRowsMap.size > 0) {
    base.bearings = { version: 1, rows: [...bearingRowsMap.values()] };
  }
  if (driveRowsMap.size > 0) {
    base.drives = { version: 1, rows: [...driveRowsMap.values()] };
  }
  if (oringRowsMap.size > 0) {
    base.orings = { version: 1, rows: [...oringRowsMap.values()] };
  }
  if (ringRowsMap.size > 0) {
    base.rings = { version: 1, rows: [...ringRowsMap.values()] };
  }
  if (connectorRowsMap.size > 0) {
    base.connectors = { version: 1, rows: [...connectorRowsMap.values()] };
  }
  let doc = prefixDoc(base, nodes.length);

  const { expectedBodyCount, renderSpec: initialAttachedRenderSpec } = attachBodiesRenderAndMatesToDoc(
    doc,
    emittedBodies,
    initialRenderSpec,
    matesList,
    checks,
    params,
    materialsMap,
    calloutsList,
    warnings,
  );
  let renderSpec = initialAttachedRenderSpec;
  attachToursToDoc(doc, toursList);
  const gearsList = buildCompiledGearsList(gearNetwork, emittedBodies, doc.nodes);
  let resolvedFlexPipes = resolveCompiledFlexPipes(flexPipesList, emittedBodies, doc.nodes);
  registerCompiledFlexPipes(doc, resolvedFlexPipes);

  let evalRes = evaluateBarocadDocCached(doc);
  if (!evalRes.ok || evalRes.bodies.length === 0) {
    let evalErr: string;
    if (!evalRes.ok) {
      const rawMsg = formatKernelEvalError(evalRes.error);
      const featRaw = typeof (evalRes.error as { feature?: unknown })?.feature === 'string'
        ? (evalRes.error as { feature: string }).feature.trim()
        : undefined;
      const featMatch = featRaw?.match(/^n(\d+)$/) ?? rawMsg.match(/^\[n(\d+)\]\s*/);
      const origin = featMatch ? sliceCtx.nodeOrigins?.get(Number(featMatch[1])) : undefined;
      if (origin) {
        const stripped = rawMsg.replace(/^\[n\d+\]\s*/, '');
        const target = origin.bodyId ? `${origin.command} "${origin.bodyId}"` : origin.command;
        evalErr = `Line ${origin.lineNo}: ${target}: ${stripped}`;
      } else {
        evalErr = rawMsg;
      }
    } else {
      evalErr = 'Script evaluated to 0 solid bodies';
    }
    kernelErrors.push(evalErr);
    return {
      ok: false,
      errors: [evalErr],
      kernelErrors,
      diagnostic: classifyBarocadError(evalErr, { source, kernelError: !evalRes.ok ? evalRes.error : undefined }),
    };
  }

  let explodeBodyShifts: ReadonlyMap<string, readonly [number, number, number]> | undefined;
  if (explodeDirective) {
    const explodeOut = applyExplodeDirective(explodeDirective, doc, evalRes, emittedBodies, errors, renderSpec);
    if (errors.length > 0) return { ok: false, errors, kernelErrors, diagnostic: classifyBarocadError(errors[0], { source }) };
    if (explodeOut.changed) {
      doc = explodeOut.doc;
      renderSpec = explodeOut.renderSpec;
      explodeBodyShifts = explodeOut.bodyShifts;
      resolvedFlexPipes = resolveCompiledFlexPipes(flexPipesList, emittedBodies, doc.nodes);
      registerCompiledFlexPipes(doc, resolvedFlexPipes);
      evalRes = evaluateBarocadDocCached(doc);
      if (!evalRes.ok || evalRes.bodies.length === 0) {
        const evalErr = !evalRes.ok ? formatKernelEvalError(evalRes.error) : 'Explode evaluated to 0 solid bodies';
        kernelErrors.push(evalErr);
        return {
          ok: false,
          errors: [evalErr],
          kernelErrors,
          diagnostic: classifyBarocadError(evalErr, { source, kernelError: !evalRes.ok ? evalRes.error : undefined }),
        };
      }
    }
  }

  if (deferredAssemblyChecks.length > 0) {
    const beforeCount = checks.length;
    evaluateDeferredAssemblyChecks(deferredAssemblyChecks, doc, emittedBodies, evalRes, checks, errors, warnings);
    if (errors.length > 0) return { ok: false, errors, kernelErrors, diagnostic: classifyBarocadError(errors[0], { source }) };
    if (checks.length > beforeCount) {
      doc.checks = checks.map((c) => ({
        expr: c.expr,
        passed: c.passed,
        lhs: c.lhs,
        rhs: c.rhs,
      }));
    }
  }

  for (const chk of checks) {
    if (!chk.passed) {
      const noteSuffix = chk.note ? ` — ${chk.note}` : '';
      warnings.push(`Check failed: ${chk.expr} (actual lhs=${chk.lhs}, rhs=${chk.rhs})${noteSuffix}`);
    }
  }

  attachSimulationStudiesToDoc(doc, studiesList, evalRes.bodies[0].key);

  for (const body of evalRes.bodies) {
    if (!body.mesh || body.mesh.positions.length === 0) {
      kernelErrors.push(`Body "${body.key}" produced an empty tessellated mesh.`);
    } else if (typeof body.volume === 'number' && (!Number.isFinite(body.volume) || body.volume <= 0)) {
      kernelErrors.push(`Body "${body.key}" has non-positive volume (${body.volume}).`);
    }
  }

  if (evalRes.bodies.length < expectedBodyCount) {
    const missing = expectedBodyCount - evalRes.bodies.length;
    const msg = `Expected ${expectedBodyCount} solid bodies but B-Rep kernel produced ${evalRes.bodies.length} (${missing} missing).`;
    kernelErrors.push(msg);
    warnings.push(msg);
  }

  const finalParts = partsList.length > 0 ? partsList : [...emittedBodies.keys()];
  const emittedKeys = [...emittedBodies.keys()];
  let hasNonUniformExplodeInstance = false;
  const instances: BarocadInstanceSpec[] = rawInstances.map((inst) => {
    const prefix = `${inst.instanceName}.`;
    const bodyIds = emittedKeys.filter((k) => k === inst.instanceName || k.startsWith(prefix));
    if (explodeBodyShifts && bodyIds.length > 0) {
      const s0 = explodeBodyShifts.get(bodyIds[0]);
      if (
        s0 &&
        bodyIds.every((id) => {
          const s = explodeBodyShifts.get(id);
          return (
            s !== undefined &&
            Math.abs(s[0] - s0[0]) <= 1e-9 &&
            Math.abs(s[1] - s0[1]) <= 1e-9 &&
            Math.abs(s[2] - s0[2]) <= 1e-9
          );
        })
      ) {
        return {
          ...inst,
          at: [inst.at[0] + s0[0], inst.at[1] + s0[1], inst.at[2] + s0[2]],
          bodyIds,
        };
      }
      hasNonUniformExplodeInstance = true;
    }
    return { ...inst, bodyIds };
  });
  const hasStructuredPlace =
    partitioned.placementEntries.some((e) => e.kind === 'place' && Boolean(e.mirror || e.pattern)) ||
    partitioned.subassemblyOrder.some((s) =>
      s.entries.some((e) => e.kind === 'place' && Boolean(e.mirror || e.pattern)),
    );
  if (!hasNonUniformExplodeInstance) {
    registerCompiledInstances(doc, instances, hasStructuredPlace);
  }
  const letVars: Record<string, number> = {};
  for (const [k, v] of Object.entries(topEnv)) {
    if (!Object.hasOwn(paramEnv, k) && Number.isFinite(v)) letVars[k] = v;
  }
  registerCompiledLetVars(doc, letVars);
  registerCompiledLetDecls(doc, getEnvLetDecls(topEnv));
  registerCompiledRawChecks(
    doc,
    checks.map((c) => ({ expr: c.expr, lhs: c.lhs, rhs: c.rhs })),
  );
  registerCompiledSpecVersion(doc, partitioned.specVersion);
  registerCompiledDatums(doc, datums);
  registerCompiledVariants(doc, variantBlocks);
  if (subCapture) {
    subCapture.emittedBodies = emittedBodies;
    subCapture.bearingRows = [...bearingRowsMap.values()];
    subCapture.driveRows = [...driveRowsMap.values()];
    subCapture.oringRows = [...oringRowsMap.values()];
    subCapture.ringRows = [...ringRowsMap.values()];
    subCapture.connectorRows = [...connectorRowsMap.values()];
    subCapture.rawFlexPipes = flexPipesList;
  }
  return {
    ok: true,
    ...(partitioned.specVersion ? { specVersion: partitioned.specVersion } : {}),
    doc,
    params,
    ...(variantNames.length > 0 ? { variants: variantNames } : {}),
    parts: finalParts,
    instances,
    ...(anchorsMap.size > 0 ? { anchors: anchorsMapToRecord(anchorsMap) } : {}),
    ...(datums.size > 0 ? { datums: datumsMapToRecord(datums) } : {}),
    ...(calloutsList.length > 0 ? { callouts: calloutsList } : {}),
    checks,
    materials: materialsList,
    mates: matesList,
    gears: gearsList,
    flexPipes: resolvedFlexPipes,
    studies: studiesList,
    ...(toursList.length > 0 ? { tours: toursList } : {}),
    ...(renderSpec ? { render: renderSpec } : {}),
    nodeCount: doc.nodes.length,
    evaluatedBodyCount: evalRes.bodies.length,
    evalResult: evalRes,
    warnings,
    ...(warnings.length > 0
      ? { warningDiagnostics: warnings.map((w) => classifyBarocadWarning(w, { source })) }
      : {}),
    ...(skippedBlends.length > 0 ? { skippedBlends, skippedBlendCount: skippedBlends.length } : {}),
    kernelErrors,
  };
}
