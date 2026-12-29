// STEP (ISO 10303-21, AP214 automotive_design) exchange of B-rep solids and open/closed sheet
// surface models. Export writes solid bodies as MANIFOLD_SOLID_BREP (BREP_WITH_VOIDS for cavities)
// and sheet bodies as SHELL_BASED_SURFACE_MODEL (OPEN_SHELL / CLOSED_SHELL) of ADVANCED_FACEs:
// planes as PLANE, every other surface exactly as its (rational) B-spline, straight edges as LINE
// and the rest as (rational) B-spline curves, in millimetres with the product structure other systems
// expect. Face names travel as the faces' names. importStep (step-import.ts) reads these files back
// exactly, and the analytic entities other systems write.
import { writeSurfaceColours } from './step-colours.js';
import {
  cosmeticThreadsToStepPmi,
  writeCosmeticThreadPmi,
  writeFlatnessPmi,
  writeSemanticPmi,
  type StepDatumTarget,
  type StepDimensionPmiTarget,
  type StepFlatnessPmiSpec,
  type StepFlatnessPmiTarget,
  type StepGeometricToleranceTarget,
  type StepManufacturingCalloutTarget,
  type StepMaterialSpec,
  type StepSemanticPmiBundle,
  type StepThreadPmiTarget,
} from './step-pmi.js';
import type { CadPartCosmeticThread } from '../features/thread-standards.js';
import {
  DEFAULT_BAROCSS_STEP_UUID_NAMESPACE,
  deriveStepFacePersistentKey,
  isValidUuid,
  uuidv5,
  writeStepPersistentUuids,
  type StepFaceUuidTarget,
  type StepPersistentUuidEntry,
  type StepPersistentUuidReport,
} from './step-uuid.js';
import {
  writeNamedCoordinateSystems,
  type StepNamedCoordinateSystemSpec,
} from './step-ucs.js';
import { type Brep, brepInput } from '../brep/brep-core.js';
import {
  AP214,
  AP242,
  STEP_BASE_ACCURACY_MM,
  createStepEntityBuilder,
  estimateStepPointCap,
  prepareStepBreps,
  real,
  replaceNameControls,
  text,
  unicodeNameText,
  writeStepApplicationContext,
  writeValidationProperties,
} from './step-internal.js';

/**
 * Mesh bodies up to this many triangles are written as planar faces under 'auto': readable by every STEP reader,
 * and still small (measured: about 1 kB a triangle as planar faces against 0.05 kB tessellated — 194 MB against
 * 9.4 MB at 200k — so 5k triangles is some 5 MB planar); larger ones as AP242 tessellated faces.
 */
export const MESH_PLANAR_TRIANGLES = 5000;
/** Planar faces past this many triangles a body are refused: some 250 MB of text, near what one string can hold (1M is past it). */
export const MESH_PLANAR_LIMIT = 250_000;

// ---- export ------------------------------------------------------------------------------------------

/** Whether a name loses characters under the Unicode profile used by STEP product and exact topology names. */
export const stepProductNameHasLoss = (s: string): boolean => replaceNameControls(s) !== s;

export interface StepExportOptions {
  /** Explicit RGB on original exact bodies and faces in a single-part AP242 representation. */
  readonly surfaceColour?: (brep: Brep, face?: Brep['faces'][number]) => string | undefined;
  /** Supported AP242 semantic PMI: FLATNESS_TOLERANCE bound to exact exported ADVANCED_FACE entities. */
  readonly flatnessPmi?: readonly StepFlatnessPmiSpec[];
  /** Full ISO 10303-242 semantic PMI bundle: datums, GD&T tolerances, dimensional sizes, and material metadata. */
  readonly semanticPmi?: StepSemanticPmiBundle;
  /** Optional ISO 10303-242 material metadata (alias/override for `semanticPmi.material`). */
  readonly material?: StepMaterialSpec;
  /**
   * Optional ISO 10303-21 semantic named coordinate systems (UCS / plane datums) to include via
   * CONSTRUCTIVE_GEOMETRY_REPRESENTATION + AXIS2_PLACEMENT_3D (#205). Default off (omitted/empty).
   */
  readonly namedCoordinateSystems?: readonly StepNamedCoordinateSystemSpec[];
  /** The product's name (and the file name in the header). */
  readonly name?: string;
  /** ISO 8601 time stamp for the header (default: now). */
  readonly timestamp?: string;
  /** The header's FILE_DESCRIPTION entries (default: 'BaroCSS CAD part'); the studio adds its source revision (O9). */
  readonly description?: readonly string[];
  /**
   * CAx-IF geometric validation properties of the part (volume, surface area, centroid, and a bounding box):
   * written by default, so a reader can check what it imported; false leaves them out (no mass computed).
   */
  readonly validationProperties?: boolean;
  /** Optional STEP schema override (`'AP242'` forces AP242 + deterministic UUIDv5 IDs by default). */
  readonly schema?: 'AP214' | 'AP242';
  /** Custom RFC 4122 namespace UUID for deterministic AP242 feature/face UUIDv5 IDs. */
  readonly uuidNamespace?: string;
  /** Emit deterministic RFC 4122 UUIDv5 IDs on exported AP242 faces (default `true` for AP242, `false` for AP214). */
  readonly emitUuids?: boolean;
  /**
   * How a mesh body (facet faces) is written (R3.5, D48). 'tessellated': AP242 triangulated faces — compact, read by
   * current systems; 'planar': its triangles as planar B-rep faces (merged where flat) — read by any STEP reader,
   * but large; 'auto' (default): planar up to MESH_PLANAR_TRIANGLES triangles a body, tessellated above. An open
   * mesh (a sheet) is always tessellated: it has no planar solid.
   */
  readonly meshes?: 'auto' | 'tessellated' | 'planar';
}

function initStepContext(
  add_: (e: string) => string,
  schema: typeof AP214 | typeof AP242,
  name: string,
  given: readonly Brep[],
) {
  const appContext = writeStepApplicationContext(add_, schema);
  const productContext = add_(`PRODUCT_CONTEXT('',${appContext},'mechanical')`);
  const productLabel = unicodeNameText(name);
  const product = add_(`PRODUCT(${productLabel},${productLabel},'',(${productContext}))`);
  add_(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(${product}))`);
  const formation = add_(`PRODUCT_DEFINITION_FORMATION('','',${product})`);
  const definitionContext = add_(`PRODUCT_DEFINITION_CONTEXT('part definition',${appContext},'design')`);
  const definition = add_(`PRODUCT_DEFINITION('design','',${formation},${definitionContext})`);
  const shape = add_(`PRODUCT_DEFINITION_SHAPE('','',${definition})`);
  const mm = add_(`(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))`);
  const radian = add_(`(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))`);
  const steradian = add_(`(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())`);
  let accuracy = STEP_BASE_ACCURACY_MM;
  for (const br of given) for (const x of [...br.edges, ...br.vertices]) if (x.tolerance > accuracy) accuracy = x.tolerance;
  const uncertainty = add_(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(${accuracy === STEP_BASE_ACCURACY_MM ? '1.E-06' : real(accuracy)}),${mm},'distance_accuracy_value','confusion accuracy')`);
  const context = add_(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncertainty}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${mm},${radian},${steradian}))REPRESENTATION_CONTEXT('Context3D','3D Context with UNIT and UNCERTAINTY'))`);
  return { productLabel, definition, shape, mm, context };
}

function formatStepPart21(
  lines: readonly string[],
  schema: typeof AP214 | typeof AP242,
  name: string,
  stamp: string,
  descBase: readonly string[],
): string {
  const description = descBase.map(text).join(',');
  return [
    'ISO-10303-21;', 'HEADER;', `FILE_DESCRIPTION((${description}),'2;1');`,
    `FILE_NAME(${unicodeNameText(name + '.step')},${text(stamp)},(''),(''),'BaroCSS CAD','BaroCSS CAD','');`,
    `FILE_SCHEMA(('${schema}'));`, 'ENDSEC;', 'DATA;', ...lines, 'ENDSEC;', 'END-ISO-10303-21;', '',
  ].join('\n');
}
/** Tree-shakeable STEP exporter for `part().step(name)` (B-rep solids/sheets + cosmeticThreads PMI, without full GD&T/UCS/colour writers). */
export function exportPartStep(
  input: readonly Brep[] | { readonly id: string; readonly brep: Brep; readonly cosmeticThreads?: readonly CadPartCosmeticThread[] },
  explicitName?: string,
): string {
  const singleOutput = !Array.isArray(input) && 'brep' in input ? input : null;
  const autoThreads = singleOutput?.cosmeticThreads?.length
    ? cosmeticThreadsToStepPmi(singleOutput.cosmeticThreads)
    : undefined;
  const originals: readonly Brep[] = singleOutput ? [singleOutput.brep] : (input as readonly Brep[]);
  for (let i = 0; i < originals.length; i++) {
    const item = originals[i];
    if (!item || typeof item !== 'object' || !Array.isArray(item.bodies) || !Array.isArray(item.faces)) {
      brepInput(`STEP export: expected a valid B-rep at index ${i}`);
    }
  }
  const { given, breps, meshes } = prepareStepBreps(originals, 'auto', MESH_PLANAR_TRIANGLES, MESH_PLANAR_LIMIT);
  const name = explicitName ?? singleOutput?.id ?? given[0]?.source.id ?? 'part';
  const b = createStepEntityBuilder(estimateStepPointCap(breps));
  const { lines, add_, placement } = b;
  const hasThreads = (autoThreads?.length ?? 0) > 0;
  const schema = meshes.some(mesh => mesh.bodies.length > 0) || hasThreads ? AP242 : AP214;
  const { productLabel, shape, mm, context } = initStepContext(add_, schema, name, given);

  const solids: string[] = [];
  const surfaces: string[] = [];
  const generalLossNotes: string[] = [];
  const exportedFaces: { readonly brepIndex: number; readonly faceId: string; readonly faceName?: string; readonly stepRef: string; readonly isSurface: boolean }[] = [];
  for (let bi = 0; bi < breps.length; bi++) {
    const brep = breps[bi];
    const shapes = b.shapesOf(brep);
    if (shapes.lossNotes?.length) generalLossNotes.push(...shapes.lossNotes);
    const isSurfaceBody = shapes.solids.length === 0 && shapes.surfaces.length > 0;
    if (hasThreads) {
      for (const face of brep.faces) {
        const stepRef = shapes.faceIds.get(face.id);
        if (stepRef) {
          exportedFaces.push({ brepIndex: bi, faceId: face.id, ...(face.name ? { faceName: face.name } : {}), stepRef, isSurface: isSurfaceBody });
        }
      }
    }
    solids.push(...shapes.solids);
    surfaces.push(...shapes.surfaces);
  }
  const tessellated = meshes.flatMap(m => b.tessellatedOf(m));
  if (!solids.length && !surfaces.length && !tessellated.length) brepInput('STEP: the B-rep has no solid body');

  const origin = placement([0, 0, 0], [0, 0, 1], [1, 0, 0]);
  const advanced = solids.length ? add_(`ADVANCED_BREP_SHAPE_REPRESENTATION(${productLabel},(${[...solids, origin].join(',')}),${context})`) : null;
  const surfaceRep = surfaces.length ? add_(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION(${productLabel},(${[...surfaces, origin].join(',')}),${context})`) : null;
  const meshRep = tessellated.length ? add_(`TESSELLATED_SHAPE_REPRESENTATION(${productLabel},(${tessellated.join(',')}),${context})`) : null;
  const primaryRep = advanced ?? surfaceRep ?? meshRep!;
  add_(`SHAPE_DEFINITION_REPRESENTATION(${shape},${primaryRep})`);
  if (advanced && surfaceRep) add_(`SHAPE_REPRESENTATION_RELATIONSHIP('','surface bodies',${advanced},${surfaceRep})`);
  if (primaryRep !== meshRep && meshRep) add_(`SHAPE_REPRESENTATION_RELATIONSHIP('','tessellated bodies',${primaryRep},${meshRep})`);
  writeValidationProperties(given, add_, shape, context, mm, name);

  if (hasThreads && autoThreads) {
    const threadTargets: StepThreadPmiTarget[] = autoThreads.map(spec => {
      const targetFaceId = spec.targetFaceId;
      if (typeof targetFaceId !== 'string' || !targetFaceId.trim()) {
        brepInput(`STEP PMI: cosmetic thread "${spec.designation}" targetFaceId must be a non-empty string`);
      }
      const targetBase = targetFaceId.split('#')[0];
      const exact = exportedFaces.filter(
        f => (spec.brepIndex === undefined || f.brepIndex === spec.brepIndex)
          && (f.faceName === targetFaceId || f.faceId === targetFaceId),
      );
      const matched = exact.length > 0
        ? exact
        : exportedFaces.filter(
            f => (spec.brepIndex === undefined || f.brepIndex === spec.brepIndex)
              && Boolean(targetBase)
              && (f.faceName ?? '').split('#')[0] === targetBase,
          );
      if (matched.length === 0) {
        brepInput(`STEP PMI: cosmetic thread "${spec.designation}" target face "${targetFaceId}" was not found among exported ADVANCED_FACE entities`);
      }
      const repRef = matched[0].isSurface ? (surfaceRep ?? primaryRep) : (advanced ?? primaryRep);
      return { spec, faceRefs: matched.map(m => m.stepRef), representationRef: repRef };
    });
    writeCosmeticThreadPmi(add_, shape, context, threadTargets);
  }

  const descBase = ['BaroCSS CAD part', ...generalLossNotes];
  return formatStepPart21(lines, schema, name, new Date().toISOString().slice(0, 19), descBase);
}

/**
 * One STEP file of every solid and sheet of the given B-reps (a part's bodies), as one product. A part output
 * (`{ id, brep }`, R7.3b) is its B-rep, named by its id unless `name` is given.
 */
export function exportStep(
  input: Brep | readonly Brep[] | { readonly id: string; readonly brep: Brep; readonly cosmeticThreads?: readonly CadPartCosmeticThread[] },
  options: StepExportOptions = {},
): string {
  if (!input || typeof input !== 'object') {
    brepInput('STEP export: expected a B-rep, an array of B-reps, or a part output with { id, brep }');
  }
  if (!Array.isArray(input) && 'brep' in input && 'id' in input) {
    const autoThreads = input.cosmeticThreads?.length && options.semanticPmi?.threads === undefined
      ? cosmeticThreadsToStepPmi(input.cosmeticThreads)
      : undefined;
    const mergedOptions: StepExportOptions = autoThreads?.length
      ? { ...options, name: options.name ?? input.id, semanticPmi: { ...options.semanticPmi, threads: autoThreads } }
      : { ...options, name: options.name ?? input.id };
    return exportStep(input.brep, mergedOptions);
  }
  const originals: readonly Brep[] = Array.isArray(input) ? input : [input as Brep];
  for (let i = 0; i < originals.length; i++) {
    const item = originals[i];
    if (!item || typeof item !== 'object' || !Array.isArray(item.bodies) || !Array.isArray(item.faces)) {
      brepInput(`STEP export: expected a valid B-rep at index ${i}`);
    }
  }
  const mode = options.meshes ?? 'auto';
  const { given, breps, meshes } = prepareStepBreps(originals, mode, MESH_PLANAR_TRIANGLES, MESH_PLANAR_LIMIT);
  const name = options.name ?? given[0]?.source.id ?? 'part';
  const b = createStepEntityBuilder(estimateStepPointCap(breps));
  const { lines, add_, placement } = b;

  // Product structure, units and the representation context.
  const hasFlatnessPmi = (options.flatnessPmi?.length ?? 0) > 0;
  const semanticMaterial = options.material ?? options.semanticPmi?.material;
  const hasSemanticPmi =
    (options.semanticPmi?.datums?.length ?? 0) > 0 ||
    (options.semanticPmi?.tolerances?.length ?? 0) > 0 ||
    (options.semanticPmi?.dimensions?.length ?? 0) > 0 ||
    (options.semanticPmi?.threads?.length ?? 0) > 0 ||
    (options.semanticPmi?.manufacturingCallouts?.length ?? 0) > 0 ||
    semanticMaterial !== undefined;
  const needsFaceLookup = hasFlatnessPmi || hasSemanticPmi;
  if (options.schema === 'AP214' && options.emitUuids === true) {
    brepInput('STEP: emitUuids requires AP242 schema');
  }
  const schema =
    options.schema === 'AP242' ||
    options.emitUuids === true ||
    meshes.some(mesh => mesh.bodies.length > 0) ||
    hasFlatnessPmi ||
    hasSemanticPmi ||
    options.surfaceColour !== undefined
      ? AP242
      : AP214;
  const emitUuids = schema === AP242 ? (options.emitUuids ?? true) : false;
  if (options.uuidNamespace !== undefined && !isValidUuid(options.uuidNamespace)) {
    brepInput(`STEP UUID: invalid uuidNamespace "${options.uuidNamespace}"`);
  }
  const { productLabel, definition, shape, mm, context } = initStepContext(add_, schema, name, given);

  const solids: string[] = [];
  const surfaces: string[] = [];
  const generalLossNotes: string[] = [];
  const colours = new Map<string, string>();
  const exportedFaces: { readonly brepIndex: number; readonly faceId: string; readonly faceName?: string; readonly stepRef: string; readonly isSurface: boolean }[] = [];
  const uuidTargets: StepFaceUuidTarget[] = [];
  for (let bi = 0; bi < breps.length; bi++) {
    const brep = breps[bi];
    const shapes = b.shapesOf(brep);
    if (shapes.lossNotes?.length) generalLossNotes.push(...shapes.lossNotes);
    const isSurfaceBody = shapes.solids.length === 0 && shapes.surfaces.length > 0;
    const bodyId = brep.bodies[0]?.id ?? brep.source.id;
    if (needsFaceLookup || emitUuids) {
      for (const face of brep.faces) {
        const stepRef = shapes.faceIds.get(face.id);
        if (stepRef) {
          if (needsFaceLookup) exportedFaces.push({ brepIndex: bi, faceId: face.id, ...(face.name ? { faceName: face.name } : {}), stepRef, isSurface: isSurfaceBody });
          if (emitUuids) uuidTargets.push({ brepIndex: bi, bodyId, faceId: face.id, ...(face.name ? { faceName: face.name } : {}), stepRef });
        }
      }
    }
    if (schema === AP242 && options.surfaceColour) {
      const colour = options.surfaceColour(brep);
      if (colour) for (const item of [...shapes.solids, ...shapes.surfaces]) colours.set(item, colour);
      for (const face of brep.faces) {
        const override = options.surfaceColour(brep, face);
        if (override) colours.set(shapes.faceIds.get(face.id)!, override);
      }
    }
    solids.push(...shapes.solids);
    surfaces.push(...shapes.surfaces);
  }
  const tessellated = meshes.flatMap(m => b.tessellatedOf(m));
  if (!solids.length && !surfaces.length && !tessellated.length) brepInput('STEP: the B-rep has no solid body');

  const origin = placement([0, 0, 0], [0, 0, 1], [1, 0, 0]);
  // (B-rep solids in the advanced B-rep representation, sheet bodies in a manifold surface representation, and mesh
  // bodies in a tessellated one beside the primary representation, related to it.)
  const advanced = solids.length ? add_(`ADVANCED_BREP_SHAPE_REPRESENTATION(${productLabel},(${[...solids, origin].join(',')}),${context})`) : null;
  const surfaceRep = surfaces.length ? add_(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION(${productLabel},(${[...surfaces, origin].join(',')}),${context})`) : null;
  const meshRep = tessellated.length ? add_(`TESSELLATED_SHAPE_REPRESENTATION(${productLabel},(${tessellated.join(',')}),${context})`) : null;
  const primaryRep = advanced ?? surfaceRep ?? meshRep!;
  add_(`SHAPE_DEFINITION_REPRESENTATION(${shape},${primaryRep})`);
  if (advanced && surfaceRep) add_(`SHAPE_REPRESENTATION_RELATIONSHIP('','surface bodies',${advanced},${surfaceRep})`);
  if (primaryRep !== meshRep && meshRep) add_(`SHAPE_REPRESENTATION_RELATIONSHIP('','tessellated bodies',${primaryRep},${meshRep})`);
  // (The validation properties of every body, mesh bodies too, whichever way they were written.)
  if (options.validationProperties !== false) writeValidationProperties(given, add_, shape, context, mm, name);

  writeSurfaceColours(add_, context, colours);
  if (options.namedCoordinateSystems?.length) {
    writeNamedCoordinateSystems(add_, primaryRep, context, options.namedCoordinateSystems);
  }
  const matchFaces = (targetFaceId: string, brepIndex: number | undefined, contextLabel: string, allowBase: boolean) => {
    if (typeof targetFaceId !== 'string' || !targetFaceId.trim()) {
      brepInput(`STEP PMI: ${contextLabel} targetFaceId must be a non-empty string`);
    }
    const inBrep = (f: (typeof exportedFaces)[number]) => brepIndex === undefined || f.brepIndex === brepIndex;
    let matched = exportedFaces.filter(f => inBrep(f) && (f.faceName === targetFaceId || f.faceId === targetFaceId));
    if (allowBase && !matched.length) {
      const targetBase = targetFaceId.split('#')[0];
      if (targetBase) matched = exportedFaces.filter(f => inBrep(f) && (f.faceName ?? '').split('#')[0] === targetBase);
    }
    if (!matched.length) {
      brepInput(`STEP PMI: ${contextLabel} target face "${targetFaceId}" was not found among exported ADVANCED_FACE entities`);
    }
    return matched;
  };
  const repOf = (f: (typeof exportedFaces)[number]) => (f.isSurface ? (surfaceRep ?? primaryRep) : (advanced ?? primaryRep));
  const resolveExportedFaceTarget = (targetFaceId: string, brepIndex: number | undefined, contextLabel: string) => {
    const matched = matchFaces(targetFaceId, brepIndex, contextLabel, false);
    if (matched.length > 1) {
      brepInput(`STEP PMI: ${contextLabel} target face "${targetFaceId}" matched ${matched.length} faces; specify brepIndex or a unique face name`);
    }
    return { faceRef: matched[0].stepRef, representationRef: repOf(matched[0]) };
  };
  const resolveExportedFaceTargetsForThread = (targetFaceId: string, brepIndex: number | undefined, contextLabel: string) => {
    const matched = matchFaces(targetFaceId, brepIndex, contextLabel, true);
    return { faceRefs: matched.map(m => m.stepRef), representationRef: repOf(matched[0]) };
  };
  if (hasFlatnessPmi && options.flatnessPmi) {
    const pmiTargets: StepFlatnessPmiTarget[] = [];
    for (const spec of options.flatnessPmi) {
      const resolved = resolveExportedFaceTarget(spec.targetFaceId, spec.brepIndex, 'flatness');
      pmiTargets.push({ spec, ...resolved });
    }
    writeFlatnessPmi(add_, shape, mm, pmiTargets);
  }
  if (hasSemanticPmi) {
    const datumTargets: StepDatumTarget[] = (options.semanticPmi?.datums ?? []).map(spec => ({
      spec,
      ...resolveExportedFaceTarget(spec.targetFaceId, spec.brepIndex, `datum "${spec.label}"`),
    }));
    const toleranceTargets: StepGeometricToleranceTarget[] = (options.semanticPmi?.tolerances ?? []).map(spec => ({
      spec,
      ...resolveExportedFaceTarget(spec.targetFaceId, spec.brepIndex, `${spec.kind} tolerance "${spec.name}"`),
    }));
    const dimensionTargets: StepDimensionPmiTarget[] = (options.semanticPmi?.dimensions ?? []).map(spec => ({
      spec,
      ...resolveExportedFaceTarget(spec.targetFaceId, spec.brepIndex, `${spec.kind} dimension "${spec.name}"`),
    }));
    const threadTargets: StepThreadPmiTarget[] = (options.semanticPmi?.threads ?? []).map(spec => ({
      spec,
      ...resolveExportedFaceTargetsForThread(spec.targetFaceId, spec.brepIndex, `cosmetic thread "${spec.designation}"`),
    }));
    const mfgCalloutTargets: StepManufacturingCalloutTarget[] = (options.semanticPmi?.manufacturingCallouts ?? []).map(spec => ({
      spec,
      ...resolveExportedFaceTargetsForThread(spec.targetFaceId, spec.brepIndex, `manufacturing callout "${spec.label}"`),
    }));
    writeSemanticPmi(add_, definition, shape, context, mm, {
      datums: datumTargets,
      tolerances: toleranceTargets,
      dimensions: dimensionTargets,
      threads: threadTargets,
      manufacturingCallouts: mfgCalloutTargets,
      ...(semanticMaterial ? { material: semanticMaterial } : {}),
    });
  }
  if (emitUuids && uuidTargets.length > 0) {
    writeStepPersistentUuids(add_, shape, uuidTargets, name, breps.length, options.uuidNamespace ?? DEFAULT_BAROCSS_STEP_UUID_NAMESPACE);
  }
  const stamp = options.timestamp ?? new Date().toISOString().slice(0, 19);
  const descBase = options.description?.length ? [...options.description] : ['BaroCSS CAD part'];
  if (generalLossNotes.length) descBase.push(...generalLossNotes);
  return formatStepPart21(lines, schema, name, stamp, descBase);
}

export {
  DEFAULT_BAROCSS_STEP_UUID_NAMESPACE,
  deriveStepFacePersistentKey,
  isValidUuid,
  uuidv5,
  type StepFaceUuidTarget,
  type StepPersistentUuidEntry,
  type StepPersistentUuidReport,
};

export {
  importStep,
  importStepWithReport,
  inspectStepFlatnessPmi,
  inspectStepSemanticPmi,
  inspectStepPersistentUuids,
  inspectStepNamedCoordinateSystems,
  inspectStepPresentationLosses,
  verifyAp242FlatnessPmi,
  verifyAp242SemanticPmi,
  verifyAp242PersistentUuids,
  stepMeshes,
  stepTessellatedChars,
  stepValidationProperties,
  compareValidationProperties,
  type StepImportOptions,
  type StepPatchSplitProfile,
  type StepPatchSplitEntry,
  type StepPatchSplitReport,
  type StepOffsetApproximationEntry,
  type StepPresentationLossEntry,
  type StepPresentationLossSummary,
  type StepValidationProperties,
  type ValidationCheck,
} from './step-import.js';
export {
  STEP_SUPPORTED_PMI_TYPES,
  STEP_SEMANTIC_GDT_ENTITY_BY_KIND,
  cosmeticThreadsToStepPmi,
  type StepFlatnessPmiSpec,
  type StepFlatnessPmiRecord,
  type StepUnsupportedPmiEntry,
  type StepInvalidFlatnessPmiEntry,
  type StepPmiInspectionReport,
  type ExpectedFlatnessPmiBinding,
  type Ap242FlatnessVerificationResult,
  type StepGeometricToleranceKind,
  type StepMaterialCondition,
  type StepDimensionKind,
  type StepDatumSpec,
  type StepGeometricToleranceSpec,
  type StepDimensionPmiSpec,
  type StepThreadPmiSpec,
  type StepManufacturingCalloutKind,
  type StepManufacturingCalloutSpec,
  type StepMaterialSpec,
  type StepSemanticPmiBundle,
  type StepDatumRecord,
  type StepGeometricToleranceRecord,
  type StepDimensionPmiRecord,
  type StepThreadPmiRecord,
  type StepManufacturingCalloutRecord,
  type StepMaterialRecord,
  type StepInvalidSemanticPmiEntry,
  type StepSemanticPmiReport,
  type ExpectedSemanticPmiVerification,
  type Ap242SemanticPmiVerificationResult,
} from './step-pmi.js';
export {
  validateNamedCoordinateSystemSpec,
  transformLocalPointByNamedUcs,
  decodeStepPart21String,
  type StepNamedCoordinateSystemSpec,
  type StepNamedCoordinateSystemRecord,
  type StepInvalidNamedCoordinateSystemEntry,
  type StepNamedCoordinateSystemReport,
} from './step-ucs.js';
export {
  exportStepAssembly,
  importStepAssembly,
  importStepAssemblyAsync,
  isStepAssembly,
  composeStepPlacement,
  STEP_IDENTITY_PLACEMENT,
  type StepPlacement,
  type StepSchema,
  type StepAssemblyOccurrence,
  type StepAssemblyDefinition,
  type StepAssembly,
  type StepAssemblyInput,
  type StepAssemblyExportOptions,
  type StepAssemblyImportOptions,
} from './step-assembly.js';
