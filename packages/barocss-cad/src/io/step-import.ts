import {
  extractStepSchema,
  readFlatnessPmiFromData,
  readSemanticPmiFromData,
  verifyAp242FlatnessPmiBindings,
  verifyAp242SemanticPmiBindings,
  type Ap242FlatnessVerificationResult,
  type Ap242SemanticPmiVerificationResult,
  type ExpectedFlatnessPmiBinding,
  type ExpectedSemanticPmiVerification,
  type StepFlatnessPmiRecord,
  type StepPmiInspectionReport,
  type StepSemanticPmiReport,
} from './step-pmi.js';
import {
  readNamedCoordinateSystemsFromData,
  type StepNamedCoordinateSystemReport,
} from './step-ucs.js';
import {
  readStepPersistentUuidsFromData,
  type StepPersistentUuidReport,
} from './step-uuid.js';
import { healBrep, type HealBrepOptions, type HealBrepResult } from '../brep/brep-heal.js';
import { checkBrep, mergeBreps, type Brep } from '../brep/brep-core.js';
import { kernelRefusal, makeDiagnostic, type KernelDiagnostic } from '../core/barocss-error.js';
import { transformBrep } from '../brep/brep-transform.js';
import { reportStageProgress, throwIfCancelled, withOperationCancel, type CadAbortSignal, type CadOperationProgress } from '../core/cancel.js';
import { CadNurbsLimits } from '../numeric-policy.js';
import type { Point } from '../types.js';
import { buildStepBrepCheckDiagnostic, extractFailingEdgeIndices } from './step-cavity-internal.js';
import { composeStepPlacement, hasStepAssemblyStructure, resolveStepAssemblyGraph, STEP_IDENTITY_PLACEMENT, type StepPlacement } from './step-assembly-graph-internal.js';
import { prefixBrepIds, renumberDuplicateNames, stepFrameOf } from './step-geom-internal.js';
import { resolveStepLengthScaleToMM, scaleStepDataToMillimetres } from './step-length-unit-internal.js';
import { parseStepData, stepGeometryRecipeKey, stepRefuse, type StepEntity, type StepValue } from './step-parse-internal.js';
import {
  importStepSolidsCore,
  importStepSolidsFromData,
  type ResolvedPatchSplitProfile,
  type SplitCollector,
  type StepOffsetApproximationEntry,
  type StepPatchSplitEntry,
  type StepPatchSplitProfile,
  type StepPatchSplitReport,
} from './step-solids-internal.js';
import { tessellatedMeshes } from './step-tessellated-internal.js';
import { dist } from '../core/vec3.js';

export {
  buildStepBrepCheckDiagnostic,
  extractFailingEdgeIndices,
  importStepSolidsFromData,
  parseStepData,
  stepFrameOf,
  stepGeometryRecipeKey,
  stepRefuse,
  type StepEntity,
  type StepOffsetApproximationEntry,
  type StepPatchSplitEntry,
  type StepPatchSplitProfile,
  type StepPatchSplitReport,
  type StepValue,
};

export interface StepPresentationLossEntry {
  readonly kind: 'presentation-layer' | 'semantic-pmi';
  readonly entity: number;
  readonly type: string;
}

// Disclose only explicit metadata record families, never infer PMI from an entity name string or a
// SHAPE_ASPECT (also used for non-PMI geometry). This is not a validation or exhaustive loss inventory.
const STEP_PMI_LOSS_TYPES = /* @__PURE__ */ new Set([
  'DIMENSIONAL_SIZE', 'DIMENSIONAL_SIZE_WITH_PATH', 'DIMENSIONAL_LOCATION', 'DIMENSIONAL_LOCATION_WITH_PATH',
  'ANGULAR_SIZE', 'ANGULAR_LOCATION', 'GEOMETRIC_TOLERANCE', 'PLUS_MINUS_TOLERANCE',
  'ANGULARITY_TOLERANCE', 'CIRCULAR_RUNOUT_TOLERANCE', 'COAXIALITY_TOLERANCE', 'CONCENTRICITY_TOLERANCE',
  'CYLINDRICITY_TOLERANCE', 'FLATNESS_TOLERANCE', 'LINE_PROFILE_TOLERANCE', 'PARALLELISM_TOLERANCE',
  'PERPENDICULARITY_TOLERANCE', 'POSITION_TOLERANCE', 'ROUNDNESS_TOLERANCE', 'STRAIGHTNESS_TOLERANCE',
  'SURFACE_PROFILE_TOLERANCE', 'SYMMETRY_TOLERANCE', 'TOTAL_RUNOUT_TOLERANCE',
]);

function stepPresentationLosses(data: Map<number, StepEntity>): StepPresentationLossEntry[] {
  const losses: StepPresentationLossEntry[] = [];
  for (const [id, entity] of data) {
    const type = entity.parts?.find(part => part.type === 'PRESENTATION_LAYER_ASSIGNMENT' ||
      STEP_PMI_LOSS_TYPES.has(part.type))?.type ?? entity.type;
    if (type === 'PRESENTATION_LAYER_ASSIGNMENT') losses.push({ kind: 'presentation-layer', entity: id, type });
    else if (STEP_PMI_LOSS_TYPES.has(type)) losses.push({ kind: 'semantic-pmi', entity: id, type });
  }
  return losses;
}

export interface StepPresentationLossSummary {
  readonly layers: number;
  readonly semanticPmi: number;
}

const stepPresentationCandidates = /* @__PURE__ */ (() => new RegExp(
  `\\b(?:PRESENTATION_LAYER_ASSIGNMENT|${[...STEP_PMI_LOSS_TYPES].join('|')})\\s*(?:\\(|/\\*)`, 'i',
))();

/** Scan explicit unapplied metadata without evaluating geometry. Counts are records, not numbers of features. */
export function inspectStepPresentationLosses(source: string): StepPresentationLossSummary {
  let layers = 0, semanticPmi = 0;
  // A Part 21 comment can separate the name from its arguments. The screen stays permissive;
  // only parsed entity types count.
  if (stepPresentationCandidates.test(source)) for (const entry of stepPresentationLosses(parseStepData(source))) {
    if (entry.kind === 'presentation-layer') layers++;
    else semanticPmi++;
  }
  return { layers, semanticPmi };
}

/** Independently inspects ISO 10303-242 FLATNESS_TOLERANCE entities and face links via Part 21 parsing. */
export function inspectStepFlatnessPmi(source: string): StepPmiInspectionReport {
  return readFlatnessPmiFromData(parseStepData(source), extractStepSchema(source));
}

/** Independently inspects full ISO 10303-242 Semantic PMI (datums, GD&T tolerances, dimensions, material, colors). */
export function inspectStepSemanticPmi(source: string): StepSemanticPmiReport {
  return readSemanticPmiFromData(parseStepData(source), extractStepSchema(source));
}

/** Independently inspects semantic named coordinate systems (UCS) from CONSTRUCTIVE_GEOMETRY_REPRESENTATION entities (#205). */
export function inspectStepNamedCoordinateSystems(source: string): StepNamedCoordinateSystemReport {
  return readNamedCoordinateSystemsFromData(parseStepData(source));
}

/** Independently inspects and validates AP242 deterministic UUIDv5 face metadata from STEP Part 21 entities (#6081). */
export function inspectStepPersistentUuids(source: string): StepPersistentUuidReport {
  return readStepPersistentUuidsFromData(parseStepData(source), extractStepSchema(source));
}

/** Independently verifies AP242 deterministic UUIDv5 identifiers, optionally asserting an expected namespace UUID (#6081). */
export function verifyAp242PersistentUuids(
  source: string,
  options: { readonly uuidNamespace?: string; readonly minEntries?: number } = {},
): { readonly verified: boolean; readonly report: StepPersistentUuidReport; readonly mismatches: readonly string[] } {
  const report = inspectStepPersistentUuids(source);
  const mismatches = [...report.mismatches];
  if (!report.isAp242) mismatches.push(`Expected AP242 FILE_SCHEMA, got "${report.schema ?? '(none)'}".`);
  if (options.uuidNamespace !== undefined && report.namespace?.toLowerCase() !== options.uuidNamespace.toLowerCase()) {
    mismatches.push(`Expected uuidNamespace "${options.uuidNamespace}", got "${report.namespace ?? '(none)'}".`);
  }
  const minEntries = options.minEntries ?? 1;
  if (report.entries.length < minEntries) {
    mismatches.push(`Expected at least ${minEntries} UUIDv5 face entries, found ${report.entries.length}.`);
  }
  return { verified: mismatches.length === 0, report, mismatches };
}

/** Independently verifies expected AP242 flatness tolerances and face bindings against parsed Part 21 entities. */
export function verifyAp242FlatnessPmi(
  source: string,
  expected: readonly ExpectedFlatnessPmiBinding[],
  options?: { readonly allowUnsupportedPmi?: boolean; readonly toleranceEpsMM?: number },
): Ap242FlatnessVerificationResult {
  return verifyAp242FlatnessPmiBindings(inspectStepFlatnessPmi(source), expected, options);
}

/** Independently verifies expected AP242 semantic PMI (datums, GD&T tolerances, dimensions, material, face colors). */
export function verifyAp242SemanticPmi(
  source: string,
  expected: ExpectedSemanticPmiVerification,
  options?: { readonly toleranceEpsMM?: number },
): Ap242SemanticPmiVerificationResult {
  return verifyAp242SemanticPmiBindings(inspectStepSemanticPmi(source), expected, options);
}

export interface StepImportOptions {
  readonly id?: string;
  readonly signal?: CadAbortSignal;
  readonly onProgress?: (progress: CadOperationProgress) => void;
  readonly splitPatches?: 'gpu' | 'viewer' | StepPatchSplitProfile;
  readonly onPatchSplit?: (split: StepPatchSplitEntry) => void;
  readonly onPatchSplitReport?: (report: StepPatchSplitReport) => void;
  /** Maximum STEP input byte length accepted (default: 128 MiB — the part layer's tessellated cap, D49, #30836). */
  readonly maxBytes?: number;
  /** Maximum Part 21 entity instances accepted (default: 2,000,000 — room for a 32 MiB B-rep file, D49, #30836). */
  readonly maxEntities?: number;
  /** Optional automated B-Rep healing & analytic surface simplification pass on import (#3494). */
  readonly autoHeal?: boolean | HealBrepOptions;
}
// The importer's own ceilings must never be stricter than the part layer's owner caps (CadPartLimits, D49): a mesh
// file reads up to `stepTessellatedBytes` (128 MiB), a B-rep file up to `stepBytes` (32 MiB) of ~17+ byte entities.
const DEFAULT_STEP_MAX_BYTES = 128 * 1024 * 1024;
const DEFAULT_STEP_MAX_ENTITIES = 2_000_000;

function resolveSplitProfile(option: NonNullable<StepImportOptions['splitPatches']>): ResolvedPatchSplitProfile {
  const { minDegree, maxDegree, minPoles, maxAxisPoles, maxCurvePoles, maxSurfacePoles } = CadNurbsLimits;
  const profile: 'gpu' | 'viewer' | 'custom' = option === 'gpu' || option === 'viewer' ? option : 'custom';
  const raw: StepPatchSplitProfile =
    option === 'gpu'
      ? { maxDegree: 5, maxPolesPerDirection: 16, maxCurvePoles: 64, maxSurfacePoles: 256 }
      : option === 'viewer'
        ? { maxDegree, maxPolesPerDirection: 16, maxCurvePoles: 64, maxSurfacePoles: 256 }
        : option;
  const degree = raw.maxDegree ?? maxDegree;
  const perDir = raw.maxPolesPerDirection ?? 16;
  const curvePoles = raw.maxCurvePoles ?? 64;
  const surfacePoles = raw.maxSurfacePoles ?? 256;
  if (!Number.isInteger(degree) || degree < minDegree || degree > maxDegree) {
    stepRefuse(`splitPatches maxDegree must be an integer in ${minDegree}..${maxDegree}`);
  }
  if (!Number.isInteger(perDir) || perDir < minPoles || perDir > maxAxisPoles) {
    stepRefuse(`splitPatches maxPolesPerDirection must be an integer in ${minPoles}..${maxAxisPoles}`);
  }
  if (!Number.isInteger(curvePoles) || curvePoles < minPoles || curvePoles > maxCurvePoles) {
    stepRefuse(`splitPatches maxCurvePoles must be an integer in ${minPoles}..${maxCurvePoles}`);
  }
  if (!Number.isInteger(surfacePoles) || surfacePoles < 4 || surfacePoles > maxSurfacePoles) {
    stepRefuse(`splitPatches maxSurfacePoles must be an integer in 4..${maxSurfacePoles}`);
  }
  return { profile, maxDegree: degree, maxPolesPerDirection: perDir, maxCurvePoles: curvePoles, maxSurfacePoles: surfacePoles };
}

function importStepGeometryCore(
  source: string,
  options: StepImportOptions,
  trackFaceMap: boolean,
): {
  readonly finalBrep: Brep;
  readonly data: Map<number, StepEntity>;
  readonly faceIdByStepEntity: Map<number, string>;
  readonly splitReport: StepPatchSplitReport | null;
  readonly offsetApproximations: StepOffsetApproximationEntry[];
  readonly healReport: HealBrepResult | null;
} {
  if (typeof source !== 'string') {
    stepRefuse('expected a STEP string source');
  }
  if (!options || typeof options !== 'object') {
    stepRefuse('options must be an object');
  }
  const maxBytes = options.maxBytes ?? DEFAULT_STEP_MAX_BYTES;
  const maxEntities = options.maxEntities ?? DEFAULT_STEP_MAX_ENTITIES;
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw kernelRefusal('step-import', 'BUDGET', `STEP maxBytes must be a positive integer (got ${maxBytes}).`, undefined, makeDiagnostic('STEP_BUDGET_EXCEEDED', undefined, 'Pass a positive integer maxBytes option to importStep / importStepWithReport.', undefined, 1, 'count', undefined, { howToRaise: 'Pass { maxBytes: <bytes> } in StepImportOptions.' }));
  }
  if (!Number.isInteger(maxEntities) || maxEntities < 1) {
    throw kernelRefusal('step-import', 'BUDGET', `STEP maxEntities must be a positive integer (got ${maxEntities}).`, undefined, makeDiagnostic('STEP_BUDGET_EXCEEDED', undefined, 'Pass a positive integer maxEntities option to importStep / importStepWithReport.', undefined, 1, 'count', undefined, { howToRaise: 'Pass { maxEntities: <count> } in StepImportOptions.' }));
  }
  const sourceBytes = typeof source === 'string' ? source.length : 0;
  if (sourceBytes > maxBytes) {
    throw kernelRefusal('step-import', 'BUDGET', `STEP input size ${sourceBytes} bytes exceeds limit ${maxBytes} bytes.`, undefined, makeDiagnostic('STEP_BUDGET_EXCEEDED', undefined, `Reduce STEP payload size or raise maxBytes above ${sourceBytes}.`, sourceBytes, maxBytes, 'count', undefined, { howToRaise: `Pass { maxBytes: ${sourceBytes} } in StepImportOptions.` }));
  }
  const resolved = options.splitPatches !== undefined ? resolveSplitProfile(options.splitPatches) : undefined;
  const splits: StepPatchSplitEntry[] = [];
  const offsetApproximations: StepOffsetApproximationEntry[] = [];
  const faceIdByStepEntity = new Map<number, string>();
  const faceMapArg = trackFaceMap ? faceIdByStepEntity : undefined;
  const collector: SplitCollector | undefined = resolved ? { profile: resolved, splits, onPatchSplit: options.onPatchSplit } : undefined;
  let scaledData = new Map<number, StepEntity>();
  const brep = withOperationCancel({ signal: options.signal, onProgress: options.onProgress }, () => {
    const rawData = parseStepData(source), id = options.id ?? 'step';
    if (rawData.size > maxEntities) {
      throw kernelRefusal('step-import', 'BUDGET', `STEP entity count ${rawData.size} exceeds limit ${maxEntities}.`, undefined, makeDiagnostic('STEP_BUDGET_EXCEEDED', undefined, `Reduce STEP entity count or raise maxEntities above ${rawData.size}.`, rawData.size, maxEntities, 'count', undefined, { howToRaise: `Pass { maxEntities: ${rawData.size} } in StepImportOptions.` }));
    }
    const data = scaleStepDataToMillimetres(rawData, resolveStepLengthScaleToMM(rawData));
    scaledData = data;
    if (hasStepAssemblyStructure(data)) {
      const graph = resolveStepAssemblyGraph(data, v => stepFrameOf(data, v), stepRefuse);
      const cache = new Map<number, { brep: Brep; approx: StepOffsetApproximationEntry[] } | null>();
      const defBrep = (key: number): { brep: Brep; approx: StepOffsetApproximationEntry[] } | null => {
        throwIfCancelled();
        if (cache.has(key)) return cache.get(key)!;
        const node = graph.nodes.get(key)!;
        if (!node.solidRefs.length && !node.meshRefs.length) { cache.set(key, null); return null; }
        const approx: StepOffsetApproximationEntry[] = [];
        const b = importStepSolidsFromData(data, `${id}_d${key}`, { solids: new Set(node.solidRefs), meshes: new Set(node.meshRefs) }, collector, approx, faceMapArg);
        const entry = { brep: b, approx };
        cache.set(key, entry);
        return entry;
      };
      const placed: Brep[] = [];
      let occIndex = 0;
      const totalDefs = Math.max(1, graph.order.length);
      let visited = 0;
      const visit = (key: number, world: StepPlacement) => {
        throwIfCancelled();
        reportStageProgress('Importing STEP assembly', visited++, totalDefs);
        const node = graph.nodes.get(key)!;
        const own = defBrep(key);
        if (own) {
          const suffix = occIndex++;
          const moved = transformBrep(own.brep, { matrix: world.matrix, offset: world.offset });
          if (suffix === 0) {
            placed.push(moved);
            offsetApproximations.push(...own.approx);
          } else {
            const pfx = `i${suffix}_`;
            placed.push(prefixBrepIds(moved, pfx));
            for (const item of own.approx) offsetApproximations.push({ ...item, faceId: `${pfx}${item.faceId}` });
          }
        }
        for (const occ of node.occurrences) visit(occ.childKey, composeStepPlacement(world, occ.placement));
      };
      visit(graph.rootKey, STEP_IDENTITY_PLACEMENT);
      if (!placed.length) stepRefuse('no solid (MANIFOLD_SOLID_BREP, TESSELLATED_SOLID) in the file');
      reportStageProgress('Complete', totalDefs, totalDefs);
      return placed.length === 1 ? placed[0] : renumberDuplicateNames(mergeBreps(placed, { family: 'step', id }));
    }
    const result = importStepSolidsFromData(data, id, undefined, collector, offsetApproximations, faceMapArg);
    reportStageProgress('Complete', 1, 1);
    return result;
  });
  const splitReport: StepPatchSplitReport | null = resolved ? { ...resolved, splits: [...splits] } : null;
  if (splitReport) options.onPatchSplitReport?.(splitReport);
  const healReport: HealBrepResult | null = options.autoHeal
    ? healBrep(brep, options.autoHeal === true ? {} : options.autoHeal)
    : null;
  const finalBrep = healReport ? healReport.brep : brep;
  return { finalBrep, data: scaledData, faceIdByStepEntity, splitReport, offsetApproximations, healReport };
}

/** Tree-shakeable raw STEP geometry importer for `CadPartDocument` (`import` feature) without `autoHeal` or `splitPatches`. */
export function importStepRaw(source: string, id = 'step'): Brep {
  if (typeof source !== 'string') {
    stepRefuse('expected a STEP string source');
  }
  if (source.length > DEFAULT_STEP_MAX_BYTES) {
    throw kernelRefusal('step-import', 'BUDGET', `STEP input size ${source.length} bytes exceeds limit ${DEFAULT_STEP_MAX_BYTES} bytes.`, undefined, makeDiagnostic('STEP_BUDGET_EXCEEDED', undefined, `Reduce STEP payload size or raise maxBytes above ${source.length}.`, source.length, DEFAULT_STEP_MAX_BYTES, 'count', undefined, { howToRaise: `Pass { maxBytes: ${source.length} } in StepImportOptions.` }));
  }
  return withOperationCancel({}, () => {
    const rawData = parseStepData(source);
    if (rawData.size > DEFAULT_STEP_MAX_ENTITIES) {
      throw kernelRefusal('step-import', 'BUDGET', `STEP entity count ${rawData.size} exceeds limit ${DEFAULT_STEP_MAX_ENTITIES}.`, undefined, makeDiagnostic('STEP_BUDGET_EXCEEDED', undefined, `Reduce STEP entity count or raise maxEntities above ${rawData.size}.`, rawData.size, DEFAULT_STEP_MAX_ENTITIES, 'count', undefined, { howToRaise: `Pass { maxEntities: ${rawData.size} } in StepImportOptions.` }));
    }
    const data = scaleStepDataToMillimetres(rawData, resolveStepLengthScaleToMM(rawData));
    if (hasStepAssemblyStructure(data)) {
      const graph = resolveStepAssemblyGraph(data, v => stepFrameOf(data, v), stepRefuse);
      const cache = new Map<number, Brep | null>();
      const defBrep = (key: number): Brep | null => {
        throwIfCancelled();
        if (cache.has(key)) return cache.get(key)!;
        const node = graph.nodes.get(key)!;
        if (!node.solidRefs.length && !node.meshRefs.length) { cache.set(key, null); return null; }
        const b = importStepSolidsCore(data, `${id}_d${key}`, { solids: new Set(node.solidRefs), meshes: new Set(node.meshRefs) });
        cache.set(key, b);
        return b;
      };
      const placed: Brep[] = [];
      let occIndex = 0;
      const totalDefs = Math.max(1, graph.order.length);
      let visited = 0;
      const visit = (key: number, world: StepPlacement) => {
        throwIfCancelled();
        reportStageProgress('Importing STEP assembly', visited++, totalDefs);
        const node = graph.nodes.get(key)!;
        const own = defBrep(key);
        if (own) {
          const suffix = occIndex++;
          const moved = transformBrep(own, { matrix: world.matrix, offset: world.offset });
          placed.push(suffix === 0 ? moved : prefixBrepIds(moved, `i${suffix}_`));
        }
        for (const occ of node.occurrences) visit(occ.childKey, composeStepPlacement(world, occ.placement));
      };
      visit(graph.rootKey, STEP_IDENTITY_PLACEMENT);
      if (!placed.length) stepRefuse('no solid (MANIFOLD_SOLID_BREP, TESSELLATED_SOLID) in the file');
      reportStageProgress('Complete', totalDefs, totalDefs);
      return placed.length === 1 ? placed[0] : renumberDuplicateNames(mergeBreps(placed, { family: 'step', id }));
    }
    const result = importStepSolidsCore(data, id);
    reportStageProgress('Complete', 1, 1);
    return result;
  });
}

/** Reads the solids of a STEP file as one B-rep. */
export function importStep(
  source: string,
  options: StepImportOptions = {},
): Brep {
  return importStepGeometryCore(source, options, false).finalBrep;
}

export interface StepImportValidationReport {
  readonly valid: boolean;
  readonly issues: readonly string[];
  readonly failingEdgeIndices: readonly number[];
  readonly diagnostic: KernelDiagnostic | null;
}


/** Reads the solids of a STEP file together with optional knot-insertion patch splits, offset approximations, and scoped unapplied presentation metadata. */
export function importStepWithReport(
  source: string,
  options: StepImportOptions = {},
): {
  readonly brep: Brep;
  readonly splitReport: StepPatchSplitReport | null;
  readonly offsetApproximations: readonly StepOffsetApproximationEntry[];
  readonly presentationLosses: readonly StepPresentationLossEntry[];
  readonly flatnessPmi: readonly StepFlatnessPmiRecord[];
  readonly pmiReport: StepPmiInspectionReport;
  readonly semanticPmi: StepSemanticPmiReport;
  readonly persistentUuids: StepPersistentUuidReport;
  readonly validation: StepImportValidationReport;
  readonly healReport: HealBrepResult | null;
} {
  const { finalBrep, data, faceIdByStepEntity, splitReport, offsetApproximations, healReport } =
    importStepGeometryCore(source, options, true);
  const extractedSchema = extractStepSchema(source);
  const presentationLosses = stepPresentationLosses(data);
  const pmiReport = readFlatnessPmiFromData(data, extractedSchema, faceIdByStepEntity);
  const semanticPmi = readSemanticPmiFromData(data, extractedSchema, faceIdByStepEntity);
  const persistentUuids = readStepPersistentUuidsFromData(data, extractedSchema, faceIdByStepEntity);
  const checkReport = healReport ? healReport.checkReport : checkBrep(finalBrep);
  const failingEdgeIndices = extractFailingEdgeIndices(finalBrep, checkReport, 8);
  const validation: StepImportValidationReport = {
    valid: checkReport.valid,
    issues: checkReport.issues,
    failingEdgeIndices,
    diagnostic: buildStepBrepCheckDiagnostic(finalBrep, checkReport),
  };
  return { brep: finalBrep, splitReport, offsetApproximations, presentationLosses, flatnessPmi: pmiReport.flatness, pmiReport, semanticPmi, persistentUuids, validation, healReport };
}

/**
 * A STEP file's tessellated meshes — every one when the file holds nothing else (no B-rep solid), else null — for the
 * studio to check and repair as a mesh (M3) before it becomes a part.
 */
export function stepMeshes(
  source: string,
  options: { readonly signal?: CadAbortSignal; readonly onProgress?: (progress: CadOperationProgress) => void } = {},
): { name: string; positions: Float64Array; indices: Uint32Array }[] | null {
  return withOperationCancel({ signal: options.signal, onProgress: options.onProgress }, () => {
    const rawData = parseStepData(source);
    const data = scaleStepDataToMillimetres(rawData, resolveStepLengthScaleToMM(rawData));
    for (const e of data.values()) if (e.type === 'MANIFOLD_SOLID_BREP' || e.type === 'BREP_WITH_VOIDS' || e.type === 'SHELL_BASED_SURFACE_MODEL') return null;
    throwIfCancelled();
    const meshes = tessellatedMeshes(data, 'step');
    reportStageProgress('Importing STEP mesh', 1, 1);
    return meshes.length ? meshes.map(m => ({ name: m.name, positions: m.positions, indices: m.indices })) : null;
  });
}
const TESSELLATED_RECORDS = ['COORDINATES_LIST(', 'TRIANGULATED_FACE('];
/**
 * How many of a STEP file's characters hold tessellated geometry (its COORDINATES_LIST and TRIANGULATED_FACE records,
 * COMPLEX_TRIANGULATED_FACE alike), found by a scan without parsing: the import's size caps tell a mesh file from a
 * B-rep one by it (D49). A record runs from its keyword to the next ';' — a ';' in a quoted name ends it early, so
 * it is counted short, never long.
 */
export function stepTessellatedChars(source: string): number {
  let total = 0;
  for (const word of TESSELLATED_RECORDS) {
    for (let at = source.indexOf(word); at >= 0; at = source.indexOf(word, at)) {
      const end = source.indexOf(';', at);
      if (end < 0) { total += source.length - at; break; }
      total += end - at; at = end;
    }
  }
  return total;
}


/** A STEP file's geometric validation properties (CAx-IF), as written for its part; each may be missing. */
export interface StepValidationProperties {
  readonly volume?: number; readonly area?: number; readonly centroid?: Point;
  readonly box?: { readonly min: Point; readonly max: Point };
}
/**
 * The validation properties a STEP file carries: PROPERTY_DEFINITIONs named 'geometric validation property'
 * whose representations are 'volume', 'surface area', 'centroid' or 'bounding box' (values in mm).
 */
export function stepValidationProperties(source: string): StepValidationProperties {
  const data = parseStepData(source), out: { volume?: number; area?: number; centroid?: Point; box?: { min: Point; max: Point } } = {};
  const ref = (v: StepValue) => (v && typeof v === 'object' && 'ref' in v ? (v as { ref: number }).ref : -1);
  const gvp = new Set<number>();
  for (const [k, e] of data) if (e.type === 'PROPERTY_DEFINITION' && e.args[0] === 'geometric validation property') gvp.add(k);
  for (const e of data.values()) {
    if (e.type !== 'PROPERTY_DEFINITION_REPRESENTATION' || !gvp.has(ref(e.args[0]))) continue;
    const rep = data.get(ref(e.args[1])); if (!rep || !Array.isArray(rep.args[1])) continue;
    const items = (rep.args[1] as StepValue[]).map(v => data.get(ref(v))).filter((x): x is StepEntity => !!x);
    const measure = () => { const m = items.find(x => x.type === 'MEASURE_REPRESENTATION_ITEM')?.args[1]; return m && typeof m === 'object' && 'args' in m ? Number((m as { args: StepValue[] }).args[0]) : undefined; };
    const pointNamed = (name?: string) => { const p = items.find(x => x.type === 'CARTESIAN_POINT' && (name === undefined || x.args[0] === name)); return p ? (p.args[1] as StepValue[]).map(Number) as Point : undefined; };
    if (rep.args[0] === 'volume') out.volume = measure();
    else if (rep.args[0] === 'surface area') out.area = measure();
    else if (rep.args[0] === 'centroid') out.centroid = pointNamed();
    else if (rep.args[0] === 'bounding box') { const min = pointNamed('minimum point'), max = pointNamed('maximum point'); if (min && max) out.box = { min, max }; }
  }
  return out;
}

/** One property compared: the file's value, the model's, and the difference measured against its limit. */
export interface ValidationCheck { readonly expected: number | Point; readonly actual: number | Point; readonly difference: number; readonly limit: number; readonly ok: boolean }
/**
 * The file's validation properties against the model read from it (its volume, area and centroid as measured
 * here). Limits are CAx-IF's: volume and area within 1 %, the centroid within 0.1 % of the box's diagonal.
 */
export function compareValidationProperties(expected: StepValidationProperties, actual: { readonly volume: number; readonly area: number; readonly centroid: Point; readonly box: { readonly min: Point; readonly max: Point } }): { readonly volume?: ValidationCheck; readonly area?: ValidationCheck; readonly centroid?: ValidationCheck; readonly ok: boolean } {
  const rel = (e: number, a: number): ValidationCheck => ({ expected: e, actual: a, difference: Math.abs(a - e) / Math.max(Math.abs(e), 1e-300), limit: 0.01, ok: Math.abs(a - e) <= 0.01 * Math.abs(e) });
  const box = expected.box ?? actual.box, diagonal = dist(box.max, box.min);
  const volume = expected.volume === undefined ? undefined : rel(expected.volume, actual.volume);
  const area = expected.area === undefined ? undefined : rel(expected.area, actual.area);
  const centroid = expected.centroid === undefined ? undefined : (() => { const d = Math.hypot(...[0, 1, 2].map(k => actual.centroid[k] - expected.centroid![k])); return { expected: expected.centroid!, actual: actual.centroid, difference: d, limit: 1e-3 * diagonal, ok: d <= 1e-3 * diagonal }; })();
  return { ...(volume ? { volume } : {}), ...(area ? { area } : {}), ...(centroid ? { centroid } : {}), ok: [volume, area, centroid].every(c => !c || c.ok) };
}
