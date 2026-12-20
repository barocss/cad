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
  writeStepApplicationContext,
  writeValidationProperties,
  writeValidationPropertyValues,
} from './step-internal.js';
import { readStepSchema, resolveStepAssemblyGraph, composeStepPlacement, hasStepAssemblyStructure, STEP_IDENTITY_PLACEMENT, type StepPlacement, type StepSchema } from './step-assembly-graph-internal.js';
import { writeSurfaceColours } from './step-colours.js';
import { importStepSolidsFromData, parseStepData, stepFrameOf, stepRefuse } from './step-import.js';
import { resolveStepLengthScaleToMM, scaleStepDataToMillimetres } from './step-length-unit-internal.js';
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

  // Validate DAG iteratively (no cycles, all targets exist, all placements valid) and collect reachable definitions in post-order (#4523).
  const state = new Map<string, 1 | 2>();
  const visited = new Set<string>();
  const postOrder: string[] = [];
  state.set(assembly.rootId, 1);
  const dfsStack: Array<{ id: string; def: StepAssemblyDefinition; index: number }> = [
    { id: assembly.rootId, def: rootDef, index: 0 },
  ];
  while (dfsStack.length > 0) {
    const frame = dfsStack[dfsStack.length - 1];
    let pushed = false;
    while (frame.index < frame.def.occurrences.length) {
      const occ = frame.def.occurrences[frame.index++];
      const childDef = byId.get(occ.definitionId);
      if (!childDef) throw new BrepError('INPUT', `STEP: occurrence "${occ.id}" references unknown definition "${occ.definitionId}"`);
      validatePlacement(occ.placement, occ.id);
      const s = state.get(occ.definitionId);
      if (s === 1) throw new BrepError('INPUT', `STEP: cyclic assembly definition "${occ.definitionId}"`);
      if (s === 2) continue;
      state.set(occ.definitionId, 1);
      dfsStack.push({ id: occ.definitionId, def: childDef, index: 0 });
      pushed = true;
      break;
    }
    if (!pushed) {
      state.set(frame.id, 2);
      visited.add(frame.id);
      postOrder.push(frame.id);
      dfsStack.pop();
    }
  }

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

  const schema = hasMeshes || options.schema === 'AP242' || assembly.schema === 'AP242' ? AP242 : AP214;
  const b = createStepEntityBuilder();
  const { add_, placement } = b;

  // Shared application, product, and geometric representation context.
  const appContext = writeStepApplicationContext(add_, schema);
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
  const colours = new Map<string, string>();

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
      const bodyHex = options.surfaceColour ? options.surfaceColour(brep) : brep.bodies[0]?.color;
      if (bodyHex) for (const item of [...shapes.solids, ...shapes.surfaces]) colours.set(item, bodyHex);
      for (const face of brep.faces) {
        const faceHex = options.surfaceColour ? options.surfaceColour(brep, face) : face.color;
        const stepRef = shapes.faceIds.get(face.id);
        if (faceHex && stepRef) colours.set(stepRef, faceHex);
      }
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
  writeSurfaceColours(add_, context, colours);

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
    // Aggregate root assembly validation properties across the DAG in O(|V| + |E|) via bottom-up
    // memoization so shared-definition hierarchies (e.g. 2^22 binary DAGs) never explode (#4453).
    const rootW = written.get(assembly.rootId)!;
    interface SubtreeMass {
      readonly volume: number;
      readonly area: number;
      readonly moment: Point;
      readonly box: { readonly min: Point; readonly max: Point } | null;
      readonly qualifiedBox: boolean;
      readonly instanceCount: number;
      readonly hasObliqueRotation: boolean;
    }
    const isAxisAlignedMatrix = (R: readonly number[]): boolean => {
      for (let i = 0; i < 9; i++) {
        const a = Math.abs(R[i]);
        if (a > 1e-12 && Math.abs(a - 1) > 1e-12) return false;
      }
      return true;
    };
    const expandBoxWithTransformed = (
      lo: Point,
      hi: Point,
      box: { readonly min: Point; readonly max: Point },
      world: StepPlacement,
    ) => {
      const R = world.matrix, t = world.offset;
      const xs = [box.min[0], box.max[0]];
      const ys = [box.min[1], box.max[1]];
      const zs = [box.min[2], box.max[2]];
      for (const x of xs) {
        for (const y of ys) {
          for (const z of zs) {
            const wx = R[0] * x + R[1] * y + R[2] * z + t[0];
            const wy = R[3] * x + R[4] * y + R[5] * z + t[1];
            const wz = R[6] * x + R[7] * y + R[8] * z + t[2];
            if (wx < lo[0]) lo[0] = wx;
            if (wx > hi[0]) hi[0] = wx;
            if (wy < lo[1]) lo[1] = wy;
            if (wy > hi[1]) hi[1] = wy;
            if (wz < lo[2]) lo[2] = wz;
            if (wz > hi[2]) hi[2] = wz;
          }
        }
      }
    };
    const subtreeCache = new Map<string, SubtreeMass>();
    // Compute subtree mass & bounds iteratively in topological post-order (#4523).
    for (const defId of postOrder) {
      const def = byId.get(defId)!;
      const prep = prepared.get(defId)!;
      let volume = 0;
      let area = 0;
      const moment: [number, number, number] = [0, 0, 0];
      const lo: [number, number, number] = [Infinity, Infinity, Infinity];
      const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
      let hasBox = false;
      let qualifiedBox = true;
      let instanceCount = prep.given.length > 0 ? 1 : 0;
      let hasObliqueRotation = false;

      for (const br of prep.given) {
        const solidSubset = solidMassSubset(br);
        const hasSheet = br.bodies.some(x => x.kind === 'sheet');
        if (solidSubset) {
          const m = brepMassProperties(solidSubset, 1);
          volume += m.volume;
          for (let k = 0; k < 3; k++) moment[k] += m.volume * m.centroid[k];
        }
        if (solidSubset || hasSheet) {
          area += brepSurfaceArea(br);
        }
        if (br.bodies.some(x => x.kind === 'solid' || x.kind === 'sheet')) {
          const box = stepValidationBounds(br);
          if (box) {
            hasBox = true;
            for (let k = 0; k < 3; k++) {
              if (box.min[k] < lo[k]) lo[k] = box.min[k];
              if (box.max[k] > hi[k]) hi[k] = box.max[k];
            }
          } else {
            qualifiedBox = false;
          }
        }
      }

      for (const occ of def.occurrences) {
        const child = subtreeCache.get(occ.definitionId)!;
        const R = occ.placement.matrix, t = occ.placement.offset;
        if (!isAxisAlignedMatrix(R)) hasObliqueRotation = true;
        if (child.hasObliqueRotation) hasObliqueRotation = true;
        instanceCount = Math.min(1_000_000, instanceCount + child.instanceCount);
        area += child.area;
        if (child.volume > 0) {
          volume += child.volume;
          const cm = child.moment;
          moment[0] += R[0] * cm[0] + R[1] * cm[1] + R[2] * cm[2] + child.volume * t[0];
          moment[1] += R[3] * cm[0] + R[4] * cm[1] + R[5] * cm[2] + child.volume * t[1];
          moment[2] += R[6] * cm[0] + R[7] * cm[1] + R[8] * cm[2] + child.volume * t[2];
        }
        if (!child.qualifiedBox) {
          qualifiedBox = false;
        } else if (child.box) {
          hasBox = true;
          expandBoxWithTransformed(lo, hi, child.box, occ.placement);
        }
      }

      subtreeCache.set(defId, {
        volume,
        area,
        moment,
        box: hasBox ? { min: lo, max: hi } : null,
        qualifiedBox: qualifiedBox && hasBox,
        instanceCount,
        hasObliqueRotation,
      });
    }

    const rootAgg = subtreeCache.get(assembly.rootId)!;
    let finalBox = rootAgg.box;
    let qualifiedBox = rootAgg.qualifiedBox;
    // For small assemblies (<= 256 expanded leaves) with oblique rotations, compute tight placed bounds directly
    // so curved solids rotated at oblique angles preserve exact STEP validation AABB tightness.
    if (qualifiedBox && rootAgg.hasObliqueRotation && rootAgg.instanceCount <= 256) {
      const exactLo: [number, number, number] = [Infinity, Infinity, Infinity];
      const exactHi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
      let exactOk = true;
      const boundsStack: Array<{ defId: string; world: StepPlacement }> = [
        { defId: assembly.rootId, world: STEP_IDENTITY_PLACEMENT },
      ];
      while (boundsStack.length > 0) {
        const { defId, world } = boundsStack.pop()!;
        const def = byId.get(defId)!;
        const prep = prepared.get(defId)!;
        for (const br of prep.given) {
          if (!br.bodies.some(x => x.kind === 'solid' || x.kind === 'sheet')) continue;
          const placed = transformBrep(br, { matrix: world.matrix, offset: world.offset });
          const box = stepValidationBounds(placed);
          if (box) {
            for (let k = 0; k < 3; k++) {
              if (box.min[k] < exactLo[k]) exactLo[k] = box.min[k];
              if (box.max[k] > exactHi[k]) exactHi[k] = box.max[k];
            }
          } else {
            exactOk = false;
          }
        }
        for (let i = def.occurrences.length - 1; i >= 0; i--) {
          const occ = def.occurrences[i];
          boundsStack.push({ defId: occ.definitionId, world: composeStepPlacement(world, occ.placement) });
        }
      }
      if (exactOk && Number.isFinite(exactLo[0])) {
        finalBox = { min: exactLo, max: exactHi };
      } else {
        qualifiedBox = false;
      }
    }

    if (rootAgg.volume > 0 || rootAgg.area > 0) {
      const centroid: Point | undefined = rootAgg.volume > 0
        ? [rootAgg.moment[0] / rootAgg.volume, rootAgg.moment[1] / rootAgg.volume, rootAgg.moment[2] / rootAgg.volume]
        : undefined;
      writeValidationPropertyValues(
        {
          ...(rootAgg.volume > 0 ? { volume: rootAgg.volume, centroid } : {}),
          area: rootAgg.area,
          ...(qualifiedBox && finalBox ? { box: finalBox } : {}),
        },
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
    `FILE_SCHEMA(('${schema}'));`,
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
  const rawData = parseStepData(source);
  // Normalize STEP entities to mm before resolving assembly placements so breps and offsets share one unit (#4691).
  const data = scaleStepDataToMillimetres(rawData, resolveStepLengthScaleToMM(rawData));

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
