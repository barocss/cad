// Multi-level STEP (ISO 10303-21, AP214 / AP242) assembly exchange preserving shared product definitions,
// occurrence identities, ordered placements and rigid transforms without flattening.
import { BrepError, type Brep } from '../brep/brep-core.js';
import { transformBrep } from '../brep/brep-transform.js';
import { brepMassProperties, brepSurfaceArea } from '../brep/solid-mass.js';
import { stepValidationBounds } from '../brep/brep-bounds.js';
import type { Point } from '../types.js';
import {
  AP214,
  AP242,
  createStepEntityBuilder,
  prepareStepBreps,
  real,
  solidMassSubset,
  STEP_BASE_ACCURACY_MM,
  text,
  unicodeNameText,
  writeValidationProperties,
  writeValidationPropertyValues,
} from './step-internal.js';
import {
  composeStepPlacement,
  hasStepAssemblyStructure,
  readStepSchema,
  resolveStepAssemblyGraph,
  STEP_IDENTITY_PLACEMENT,
  type StepPlacement,
  type StepSchema,
} from './step-assembly-graph-internal.js';
import { importStepSolidsFromData, parseStepData, stepFrameOf, stepRefuse } from './step-import.js';
import type { StepExportOptions } from './step.js';
import { reportStageProgress, runCancelableStepsAsync, throwIfCancelled, withOperationCancel, type CadAbortSignal, type CadOperationProgress } from '../core/cancel.js';

export { composeStepPlacement, STEP_IDENTITY_PLACEMENT, type StepPlacement, type StepSchema };

/** One child occurrence inside a STEP assembly product definition, in declared order. */
export interface StepAssemblyOccurrence {
  /** Occurrence identifier (NEXT_ASSEMBLY_USAGE_OCCURRENCE.id). */
  readonly id: string;
  /** Occurrence display name (NEXT_ASSEMBLY_USAGE_OCCURRENCE.name). */
  readonly name: string;
  /** Target product definition id in `definitions`. */
  readonly definitionId: string;
  /** Rigid placement of the child definition in this parent's coordinate frame. */
  readonly placement: StepPlacement;
  /** Optional reference designator (NEXT_ASSEMBLY_USAGE_OCCURRENCE.reference_designator). */
  readonly referenceDesignator?: string;
}

/** One reusable STEP product definition (part or sub-assembly). */
export interface StepAssemblyDefinition {
  /** Stable product identifier (PRODUCT.id). */
  readonly id: string;
  /** Product display name (PRODUCT.name). */
  readonly name: string;
  /** Optional revision/version identifier (PRODUCT_DEFINITION_FORMATION.id). */
  readonly revision?: string;
  /** Own solid/mesh B-reps belonging directly to this product (empty for a pure assembly). */
  readonly breps: readonly Brep[];
  /** Ordered child occurrences (empty for a leaf part). */
  readonly occurrences: readonly StepAssemblyOccurrence[];
}

/** A STEP assembly DAG of shared product definitions and ordered placed occurrences. */
export interface StepAssembly {
  /** Declared or supported STEP schema (`AP214` or `AP242`). */
  readonly schema: StepSchema;
  /** Root product definition id in `definitions`. */
  readonly rootId: string;
  /** Product definitions in deterministic order (each shared definition appears once). */
  readonly definitions: readonly StepAssemblyDefinition[];
}

export interface StepAssemblyInput {
  readonly schema?: StepSchema;
  readonly rootId: string;
  readonly definitions: readonly StepAssemblyDefinition[];
}

export interface StepAssemblyExportOptions extends StepExportOptions {
  /** Explicit STEP schema (`AP214` default for exact B-rep; `AP242` automatically used if any definition contains tessellated meshes). */
  readonly schema?: StepSchema;
}

export interface StepAssemblyImportOptions {
  /** Base id prefix for imported B-rep topology ids (default: 'step'). */
  readonly id?: string;
  readonly signal?: CadAbortSignal;
  readonly onProgress?: (progress: CadOperationProgress) => void;
}

const ORIGIN_PT: Point = [0, 0, 0];
const Z_DIR: Point = [0, 0, 1];
const X_DIR: Point = [1, 0, 0];

function validatePlacement(p: StepPlacement, label: string): void {
  const m = p.matrix, t = p.offset;
  if (m.length !== 9 || t.length !== 3 || !m.every(Number.isFinite) || !t.every(Number.isFinite)) {
    throw new BrepError('INPUT', `STEP: placement for "${label}" must have finite 3×3 matrix and 3D offset`);
  }
  const c0: Point = [m[0], m[3], m[6]], c1: Point = [m[1], m[4], m[7]], c2: Point = [m[2], m[5], m[8]];
  const dot3 = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const det = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
  const orthoErr = Math.max(
    Math.abs(dot3(c0, c0) - 1), Math.abs(dot3(c1, c1) - 1), Math.abs(dot3(c2, c2) - 1),
    Math.abs(dot3(c0, c1)), Math.abs(dot3(c0, c2)), Math.abs(dot3(c1, c2)),
    Math.abs(det - 1),
  );
  if (orthoErr > 1e-6) {
    throw new BrepError('INPUT', `STEP: placement for "${label}" must be a right-handed orthonormal rigid transform`);
  }
}

/**
 * Write a multi-level STEP (AP214 / AP242) assembly preserving shared product definitions, occurrence identities,
 * ordered child lists, and rigid placements via NEXT_ASSEMBLY_USAGE_OCCURRENCE, ITEM_DEFINED_TRANSFORMATION, and
 * CONTEXT_DEPENDENT_SHAPE_REPRESENTATION without flattening.
 */
export function exportStepAssembly(assembly: StepAssemblyInput, options: StepAssemblyExportOptions = {}): string {
  const byId = new Map<string, StepAssemblyDefinition>();
  for (const def of assembly.definitions) {
    if (!def.id) throw new BrepError('INPUT', 'STEP: every assembly definition requires a non-empty id');
    if (byId.has(def.id)) throw new BrepError('INPUT', `STEP: duplicate assembly definition id "${def.id}"`);
    byId.set(def.id, def);
  }
  const rootDef = byId.get(assembly.rootId);
  if (!rootDef) throw new BrepError('INPUT', `STEP: root definition "${assembly.rootId}" is not in definitions`);

  // Validate DAG (no cycles, all targets exist, all placements valid) and collect reachable definitions.
  const visiting = new Set<string>(), visited = new Set<string>();
  const dfs = (id: string) => {
    if (visiting.has(id)) throw new BrepError('INPUT', `STEP: cyclic assembly definition "${id}"`);
    if (visited.has(id)) return;
    visiting.add(id);
    const def = byId.get(id);
    if (!def) throw new BrepError('INPUT', `STEP: unknown assembly definition "${id}"`);
    for (const occ of def.occurrences) {
      if (!byId.has(occ.definitionId)) throw new BrepError('INPUT', `STEP: occurrence "${occ.id}" references unknown definition "${occ.definitionId}"`);
      validatePlacement(occ.placement, occ.id);
      dfs(occ.definitionId);
    }
    visiting.delete(id);
    visited.add(id);
  };
  dfs(assembly.rootId);

  const reachableDefs = assembly.definitions.filter(d => visited.has(d.id));
  const mode = options.meshes ?? 'auto';
  const prepared = new Map<string, ReturnType<typeof prepareStepBreps>>();
  let hasMeshes = false, totalGeometryCount = 0;
  let accuracy = STEP_BASE_ACCURACY_MM;
  for (const def of reachableDefs) {
    const prep = prepareStepBreps(def.breps, mode);
    prepared.set(def.id, prep);
    if (prep.meshes.length > 0) hasMeshes = true;
    for (const b of prep.given) {
      for (const x of [...b.edges, ...b.vertices]) if (x.tolerance > accuracy) accuracy = x.tolerance;
    }
    totalGeometryCount += prep.breps.reduce((n, b) => n + b.bodies.filter(x => x.kind === 'solid' || x.kind === 'sheet').length, 0) + prep.meshes.length;
  }
  if (totalGeometryCount === 0) throw new BrepError('INPUT', 'STEP: the assembly has no solid body');

  const schema: StepSchema = hasMeshes || options.schema === 'AP242' || assembly.schema === 'AP242' ? 'AP242' : 'AP214';
  const b = createStepEntityBuilder();
  const { add_, placement } = b;

  // Shared application, product, and geometric representation context.
  const appContext = schema === 'AP242'
    ? add_(`APPLICATION_CONTEXT('managed model based 3d engineering')`)
    : add_(`APPLICATION_CONTEXT('core data for automotive mechanical design processes')`);
  if (schema === 'AP242') {
    add_(`APPLICATION_PROTOCOL_DEFINITION('international standard','ap242_managed_model_based_3d_engineering',2014,${appContext})`);
  } else {
    add_(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${appContext})`);
  }
  const productContext = add_(`PRODUCT_CONTEXT('',${appContext},'mechanical')`);
  const definitionContext = add_(`PRODUCT_DEFINITION_CONTEXT('part definition',${appContext},'design')`);
  const mm = add_(`(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))`);
  const radian = add_(`(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.))`);
  const steradian = add_(`(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT())`);
  const uncertainty = add_(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(${accuracy === STEP_BASE_ACCURACY_MM ? '1.E-06' : real(accuracy)}),${mm},'distance_accuracy_value','confusion accuracy')`);
  const context = add_(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncertainty}))GLOBAL_UNIT_ASSIGNED_CONTEXT((${mm},${radian},${steradian}))REPRESENTATION_CONTEXT('Context3D','3D Context with UNIT and UNCERTAINTY'))`);

  interface WrittenDef {
    readonly def: StepAssemblyDefinition;
    readonly product: string;
    readonly pd: string;
    readonly pds: string;
    readonly origin: string;
    readonly primaryRep: string;
    readonly childPlacements: readonly string[];
  }
  const written = new Map<string, WrittenDef>();
  const allProducts: string[] = [];

  for (const def of reachableDefs) {
    const idLabel = unicodeNameText(def.id);
    const nameLabel = unicodeNameText(def.name);
    const revLabel = unicodeNameText(def.revision ?? '');
    const product = add_(`PRODUCT(${idLabel},${nameLabel},'',(${productContext}))`);
    allProducts.push(product);
    const formation = add_(`PRODUCT_DEFINITION_FORMATION(${revLabel},'',${product})`);
    const pd = add_(`PRODUCT_DEFINITION('design','',${formation},${definitionContext})`);
    const pds = add_(`PRODUCT_DEFINITION_SHAPE('','',${pd})`);
    const origin = placement(ORIGIN_PT, Z_DIR, X_DIR);

    const prep = prepared.get(def.id)!;
    const solids: string[] = [];
    const surfaces: string[] = [];
    for (const brep of prep.breps) {
      const shapes = b.shapesOf(brep);
      solids.push(...shapes.solids);
      surfaces.push(...shapes.surfaces);
    }
    const tessellated = prep.meshes.flatMap(m => b.tessellatedOf(m));

    let primaryRep: string;
    const childPlacements: string[] = [];

    if (def.occurrences.length > 0) {
      for (const occ of def.occurrences) {
        const m = occ.placement.matrix, t = occ.placement.offset;
        const zAxis: Point = [m[2], m[5], m[8]];
        const xAxis: Point = [m[0], m[3], m[6]];
        childPlacements.push(placement([t[0], t[1], t[2]], zAxis, xAxis, occ.name));
      }
      const asmRep = add_(`SHAPE_REPRESENTATION(${nameLabel},(${[origin, ...childPlacements].join(',')}),${context})`);
      add_(`SHAPE_DEFINITION_REPRESENTATION(${pds},${asmRep})`);
      if (solids.length) {
        const ownAdv = add_(`ADVANCED_BREP_SHAPE_REPRESENTATION(${nameLabel},(${[...solids, placement(ORIGIN_PT, Z_DIR, X_DIR)].join(',')}),${context})`);
        add_(`SHAPE_REPRESENTATION_RELATIONSHIP('','own solids',${asmRep},${ownAdv})`);
      }
      if (surfaces.length) {
        const ownSurface = add_(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION(${nameLabel},(${[...surfaces, placement(ORIGIN_PT, Z_DIR, X_DIR)].join(',')}),${context})`);
        add_(`SHAPE_REPRESENTATION_RELATIONSHIP('','own surfaces',${asmRep},${ownSurface})`);
      }
      if (tessellated.length) {
        const ownMesh = add_(`TESSELLATED_SHAPE_REPRESENTATION(${nameLabel},(${tessellated.join(',')}),${context})`);
        add_(`SHAPE_REPRESENTATION_RELATIONSHIP('','tessellated bodies',${asmRep},${ownMesh})`);
      }
      primaryRep = asmRep;
    } else {
      const advRep = solids.length ? add_(`ADVANCED_BREP_SHAPE_REPRESENTATION(${nameLabel},(${[...solids, origin].join(',')}),${context})`) : null;
      const surfaceRep = surfaces.length ? add_(`MANIFOLD_SURFACE_SHAPE_REPRESENTATION(${nameLabel},(${[...surfaces, origin].join(',')}),${context})`) : null;
      const meshRep = tessellated.length ? add_(`TESSELLATED_SHAPE_REPRESENTATION(${nameLabel},(${tessellated.join(',')}),${context})`) : null;
      primaryRep = advRep ?? surfaceRep ?? meshRep ?? add_(`SHAPE_REPRESENTATION(${nameLabel},(${origin}),${context})`);
      add_(`SHAPE_DEFINITION_REPRESENTATION(${pds},${primaryRep})`);
      if (advRep && surfaceRep) add_(`SHAPE_REPRESENTATION_RELATIONSHIP('','surface bodies',${advRep},${surfaceRep})`);
      if (primaryRep !== meshRep && meshRep) add_(`SHAPE_REPRESENTATION_RELATIONSHIP('','tessellated bodies',${primaryRep},${meshRep})`);
    }

    written.set(def.id, { def, product, pd, pds, origin, primaryRep, childPlacements });
  }

  add_(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(${allProducts.join(',')}))`);

  // Emit ordered NEXT_ASSEMBLY_USAGE_OCCURRENCE + ITEM_DEFINED_TRANSFORMATION + CONTEXT_DEPENDENT_SHAPE_REPRESENTATION.
  for (const def of reachableDefs) {
    if (!def.occurrences.length) continue;
    const parentW = written.get(def.id)!;
    def.occurrences.forEach((occ, idx) => {
      const childW = written.get(occ.definitionId)!;
      const occIdText = unicodeNameText(occ.id);
      const occNameText = unicodeNameText(occ.name);
      const refDes = occ.referenceDesignator !== undefined ? unicodeNameText(occ.referenceDesignator) : '$';
      const nauo = add_(`NEXT_ASSEMBLY_USAGE_OCCURRENCE(${occIdText},${occNameText},'',${parentW.pd},${childW.pd},${refDes})`);
      const nauoPds = add_(`PRODUCT_DEFINITION_SHAPE('','',${nauo})`);
      const idt = add_(`ITEM_DEFINED_TRANSFORMATION(${occIdText},'',${childW.origin},${parentW.childPlacements[idx]})`);
      const rrwt = add_(`(REPRESENTATION_RELATIONSHIP('','',${childW.primaryRep},${parentW.primaryRep})REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(${idt})SHAPE_REPRESENTATION_RELATIONSHIP())`);
      add_(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(${rrwt},${nauoPds})`);
    });
  }

  // CAx-IF geometric validation properties: per leaf definition first, then aggregate root assembly last
  // (so stepValidationProperties(text) returns the aggregate root assembly properties).
  if (options.validationProperties !== false) {
    for (const def of reachableDefs) {
      if (def.id === assembly.rootId) continue;
      const prep = prepared.get(def.id)!;
      if (prep.given.length) writeValidationProperties(prep.given, add_, written.get(def.id)!.pds, context, mm, def.name);
    }
    // Aggregate root assembly validation properties across all placed leaf solids.
    const rootW = written.get(assembly.rootId)!;
    const ownMass = new Map<string, { volume: number; area: number; centroid: Point }>();
    const massOfDef = (defId: string) => {
      let cached = ownMass.get(defId);
      if (cached) return cached;
      const prep = prepared.get(defId)!;
      let vol = 0, area = 0; const mom = [0, 0, 0];
      for (const br of prep.given) {
        const solidSubset = solidMassSubset(br);
        const hasSheet = br.bodies.some(x => x.kind === 'sheet');
        if (!solidSubset && !hasSheet) continue;
        if (solidSubset) {
          const m = brepMassProperties(solidSubset, 1);
          vol += m.volume;
          for (let k = 0; k < 3; k++) mom[k] += m.volume * m.centroid[k];
        }
        area += brepSurfaceArea(br);
      }
      cached = { volume: vol, area, centroid: vol > 0 ? [mom[0] / vol, mom[1] / vol, mom[2] / vol] : [0, 0, 0] };
      ownMass.set(defId, cached);
      return cached;
    };
    let totalVol = 0, totalArea = 0;
    const totalMoment = [0, 0, 0];
    const lo: Point = [Infinity, Infinity, Infinity], hi: Point = [-Infinity, -Infinity, -Infinity];
    let qualifiedBox = true;
    const walkMass = (defId: string, world: StepPlacement) => {
      const def = byId.get(defId)!;
      const prep = prepared.get(defId)!;
      if (prep.given.length) {
        const m = massOfDef(defId);
        if (m.area > 0) totalArea += m.area;
        if (m.volume > 0) {
          totalVol += m.volume;
          const R = world.matrix, t = world.offset, c = m.centroid;
          const wc: Point = [
            R[0] * c[0] + R[1] * c[1] + R[2] * c[2] + t[0],
            R[3] * c[0] + R[4] * c[1] + R[5] * c[2] + t[1],
            R[6] * c[0] + R[7] * c[1] + R[8] * c[2] + t[2],
          ];
          for (let k = 0; k < 3; k++) totalMoment[k] += m.volume * wc[k];
        }
        for (const br of prep.given) {
          if (!br.bodies.some(x => x.kind === 'solid' || x.kind === 'sheet')) continue;
          const placed = transformBrep(br, { matrix: world.matrix, offset: world.offset });
          const box = stepValidationBounds(placed);
          if (box) {
            for (let k = 0; k < 3; k++) { if (box.min[k] < lo[k]) lo[k] = box.min[k]; if (box.max[k] > hi[k]) hi[k] = box.max[k]; }
          } else qualifiedBox = false;
        }
      }
      for (const occ of def.occurrences) walkMass(occ.definitionId, composeStepPlacement(world, occ.placement));
    };
    walkMass(assembly.rootId, STEP_IDENTITY_PLACEMENT);
    if (totalVol > 0 || totalArea > 0) {
      const centroid: Point | undefined = totalVol > 0 ? [totalMoment[0] / totalVol, totalMoment[1] / totalVol, totalMoment[2] / totalVol] : undefined;
      writeValidationPropertyValues(
        { ...(totalVol > 0 ? { volume: totalVol, centroid } : {}), area: totalArea, ...(qualifiedBox ? { box: { min: lo, max: hi } } : {}) },
        add_, rootW.pds, context, mm, options.name ?? rootDef.name,
      );
    }
  }

  const fileName = options.name ?? rootDef.name;
  const stamp = options.timestamp ?? new Date().toISOString().slice(0, 19);
  const description = (options.description?.length ? options.description : ['BaroCSS CAD assembly']).map(text).join(',');
  return [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION((${description}),'2;1');`,
    `FILE_NAME(${unicodeNameText(fileName + '.step')},${text(stamp)},(''),(''),'BaroCSS CAD','BaroCSS CAD','');`,
    `FILE_SCHEMA(('${schema === 'AP242' ? AP242 : AP214}'));`,
    'ENDSEC;',
    'DATA;',
    ...b.lines,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}

/** Whether a STEP file contains assembly structure (NEXT_ASSEMBLY_USAGE_OCCURRENCE or MAPPED_ITEM). */
export function isStepAssembly(source: string): boolean {
  if (!source.includes('NEXT_ASSEMBLY_USAGE_OCCURRENCE') && !source.includes('MAPPED_ITEM')) return false;
  try {
    return hasStepAssemblyStructure(parseStepData(source));
  } catch {
    return false;
  }
}

function* importStepAssemblySteps(source: string, options: StepAssemblyImportOptions = {}): Generator<void, StepAssembly, void> {
  const id = options.id ?? 'step';
  const schema = readStepSchema(source);
  const data = parseStepData(source);

  if (!hasStepAssemblyStructure(data)) {
    const brep = importStepSolidsFromData(data, id);
    let prodId = id, prodName = id, revision: string | undefined;
    for (const e of data.values()) {
      if (e.type === 'PRODUCT') {
        const pid = typeof e.args[0] === 'string' && e.args[0] ? e.args[0] : '';
        const pname = typeof e.args[1] === 'string' && e.args[1] ? e.args[1] : '';
        prodId = pid || pname || id;
        prodName = pname || pid || id;
        break;
      }
    }
    for (const e of data.values()) {
      if (e.type === 'PRODUCT_DEFINITION_FORMATION' && typeof e.args[0] === 'string' && e.args[0]) {
        revision = e.args[0];
        break;
      }
    }
    reportStageProgress('Complete', 1, 1);
    return {
      schema,
      rootId: prodId,
      definitions: [{
        id: prodId,
        name: prodName,
        ...(revision !== undefined ? { revision } : {}),
        breps: [brep],
        occurrences: [],
      }],
    };
  }

  const graph = resolveStepAssemblyGraph(data, v => stepFrameOf(data, v), stepRefuse);
  const definitions: StepAssemblyDefinition[] = [];
  let hasAnyGeometry = false;
  const totalDefs = Math.max(1, graph.order.length);

  for (let idx = 0; idx < graph.order.length; idx++) {
    throwIfCancelled();
    const key = graph.order[idx];
    const node = graph.nodes.get(key)!;
    reportStageProgress('Importing STEP assembly', idx, totalDefs, node.name);
    yield;
    throwIfCancelled();
    const breps: Brep[] = [];
    if (node.solidRefs.length > 0 || node.meshRefs.length > 0) {
      const defBrep = importStepSolidsFromData(data, `${id}_d${key}`, {
        solids: new Set(node.solidRefs),
        meshes: new Set(node.meshRefs),
      });
      breps.push(defBrep);
      hasAnyGeometry = true;
    }
    const occurrences: StepAssemblyOccurrence[] = node.occurrences.map(occ => ({
      id: occ.id,
      name: occ.name,
      definitionId: graph.nodes.get(occ.childKey)!.id,
      placement: occ.placement,
      ...(occ.referenceDesignator !== undefined ? { referenceDesignator: occ.referenceDesignator } : {}),
    }));
    definitions.push({
      id: node.id,
      name: node.name,
      ...(node.revision !== undefined ? { revision: node.revision } : {}),
      breps,
      occurrences,
    });
  }

  if (!hasAnyGeometry) stepRefuse('no solid (MANIFOLD_SOLID_BREP, TESSELLATED_SOLID) in the file');
  reportStageProgress('Complete', totalDefs, totalDefs);
  const rootId = graph.nodes.get(graph.rootKey)!.id;
  return { schema, rootId, definitions };
}

/**
 * Import a STEP file preserving multi-level product definitions, shared definitions, occurrence identities,
 * ordered child lists, and rigid placements without flattening. Single-part STEP files return a 1-definition tree.
 */
export function importStepAssembly(source: string, options: StepAssemblyImportOptions = {}): StepAssembly {
  return withOperationCancel({ signal: options.signal, onProgress: options.onProgress }, () => {
    const steps = importStepAssemblySteps(source, options);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  });
}

/**
 * Asynchronous counterpart to `importStepAssembly` that yields between assembly definition steps via `yieldTick`.
 */
export function importStepAssemblyAsync(
  source: string,
  options: StepAssemblyImportOptions = {},
  yieldTick: () => Promise<void> = () => Promise.resolve(),
): Promise<StepAssembly> {
  return runCancelableStepsAsync(
    { signal: options.signal, onProgress: options.onProgress },
    () => importStepAssemblySteps(source, options),
    yieldTick,
  );
}
