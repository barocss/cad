import { classifyBarocadError, classifyBarocadWarning } from './compiler/diagnostics.js';
import { emptyDoc, prefixDoc, type ModelNode } from '@barocss/cad-model/doc';
import {
  detectSubassemblyCycles,
  instantiateAssemblyAndRepeats,
  partitionBarocadSourceLines,
} from './compiler/assemblyAndRepeat.js';
import { anchorsMapToRecord } from './compiler/anchorHelpers.js';
import { precomputePlacedAnchors } from './compiler/anchorPrecompute.js';
import { createSliceEvaluatorContext, evaluateBarocadDocCached } from './compiler/sliceEvalCache.js';
import { buildCompiledGearsList, solveGearAndRackPhases } from './compiler/gearRackPhaseSolver.js';
import { resolveCompiledFlexPipes } from './compiler/flexPipeBuilders.js';
import { registerCompiledFlexPipes } from './decompiler/flexPipeEmitter.js';
import { registerCompiledInstances } from './decompiler/instanceGroupingEmitter.js';
import { registerCompiledLetVars } from './decompiler/renderMatesEmitter.js';
import {
  evaluateDeferredAssemblyChecks,
  type DeferredAssemblyCheckSpec,
} from './assemblyClearance.js';
import { emitGeometryLines, type GeometryEmitterState } from './compiler/geometryScopeEmitter.js';
import type { EdgeSetBinding } from './compiler/precisionEdgeSelectors.js';
import type { BarocadBearingRow } from './compiler/mechanicalElementBuilders.js';
import type { BarocadDriveRow } from './compiler/driveHardwareBuilders.js';
import type { BarocadOringRow } from './compiler/linkageHardwareBuilders.js';
import type { BarocadRingRow } from './compiler/wave7bMechanicalBuilders.js';
import type { BarocadConnectorRow } from './compiler/enclosureJoineryBuilders.js';
import {
  buildBarocadDownloadFilename,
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
import { hoistAndEvaluateTopLevelParams, registerCompiledSpecVersion } from './compiler/versionAndParamOrder.js';
import type { BodyRecord, PendingGearPrim, PendingRackPrim } from './compiler/types.js';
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
export function compileBarocad(
  source: string,
  _baseDocName?: string,
  options?: BarocadCompileOptions,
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
  const partitioned = partitionBarocadSourceLines(source, errors);

  const emitterState: GeometryEmitterState = {
    topEnv,
    paramEnv,
    declaredTopVars,
    topEdgeSets,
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
  };

  // Detect any cyclic subassembly references upfront, hoist top-level params (supporting
  // forward references & flexible declaration order, #6080), and pre-resolve template anchors.
  detectSubassemblyCycles(partitioned.subassemblyTemplates, partitioned.subassemblyOrder, errors);
  if (errors.length > 0) return { ok: false, errors, kernelErrors, diagnostic: classifyBarocadError(errors[0], { source }) };
  const hoistedParamLines = hoistAndEvaluateTopLevelParams(partitioned.topLevelLines, emitterState);
  emitterState.hoistedParamLines = hoistedParamLines;
  precomputePlacedAnchors(partitioned, topEnv, anchorsMap, maxTotalInstances);

  // Pass 2: Evaluate top-level params/lets/materials/checks/flat geometry first.
  emitGeometryLines(partitioned.topLevelLines, { instanceAt: [0, 0, 0], instanceRot: [0, 0, 0] }, emitterState);

  // Parse `render:` block after params are evaluated.
  const initialRenderSpec = parseRenderSpec(partitioned.renderLines, topEnv, warnings, errors);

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
    { anchorsOut: anchorsMap, validateSubassemblyAnchors: true },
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

  // Validate assembly mates, simulation study blocks, and guided tour storyboards.
  const matesList = parseMateSpecs(partitioned.rawMateLines, partsList, emittedBodies, gearNetwork, topEnv, errors, warnings, anchorsMap);
  const studiesList = parseStudySpecs(partitioned.studyBlocks, topEnv, errors);
  const toursList = parseTourSpecs(partitioned.tourBlocks, topEnv, params, emittedBodies, partsList, anchorsMap, errors);

  if (errors.length > 0) return { ok: false, errors, kernelErrors, diagnostic: classifyBarocadError(errors[0], { source }) };
  if (nodes.length === 0) {
    const msg = 'BaroCAD script produced no 3D geometry nodes.';
    return { ok: false, errors: [msg], kernelErrors: [msg], diagnostic: classifyBarocadError(msg, { source }) };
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
  const doc = prefixDoc(base, nodes.length);

  const { expectedBodyCount, renderSpec } = attachBodiesRenderAndMatesToDoc(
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
  attachToursToDoc(doc, toursList);
  const gearsList = buildCompiledGearsList(gearNetwork, emittedBodies, doc.nodes);
  const resolvedFlexPipes = resolveCompiledFlexPipes(flexPipesList, emittedBodies, doc.nodes);
  registerCompiledFlexPipes(doc, resolvedFlexPipes);

  const evalRes = evaluateBarocadDocCached(doc);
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
    return { ok: false, errors: [evalErr], kernelErrors, diagnostic: classifyBarocadError(evalErr, { source }) };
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
  const instances: BarocadInstanceSpec[] = rawInstances.map((inst) => {
    const prefix = `${inst.instanceName}.`;
    const bodyIds = emittedKeys.filter((k) => k === inst.instanceName || k.startsWith(prefix));
    return { ...inst, bodyIds };
  });
  const hasStructuredPlace =
    partitioned.placementEntries.some((e) => e.kind === 'place' && Boolean(e.mirror || e.pattern)) ||
    partitioned.subassemblyOrder.some((s) =>
      s.entries.some((e) => e.kind === 'place' && Boolean(e.mirror || e.pattern)),
    );
  registerCompiledInstances(doc, instances, hasStructuredPlace);
  const letVars: Record<string, number> = {};
  for (const [k, v] of Object.entries(topEnv)) {
    if (!Object.hasOwn(paramEnv, k) && Number.isFinite(v)) letVars[k] = v;
  }
  registerCompiledLetVars(doc, letVars);
  registerCompiledSpecVersion(doc, partitioned.specVersion);
  return {
    ok: true,
    ...(partitioned.specVersion ? { specVersion: partitioned.specVersion } : {}),
    doc,
    params,
    parts: finalParts,
    instances,
    ...(anchorsMap.size > 0 ? { anchors: anchorsMapToRecord(anchorsMap) } : {}),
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
