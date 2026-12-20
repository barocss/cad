// ISO 10303-242 (AP242) semantic Flatness PMI writer, Part 21 / EXPRESS reader, and independent face-binding verifier (#1672, #806).
// Scope: FLATNESS_TOLERANCE bound to exact ADVANCED_FACE entities via SHAPE_ASPECT + GEOMETRIC_ITEM_SPECIFIC_USAGE
// + LENGTH_MEASURE_WITH_UNIT (or MEASURE_WITH_UNIT). Unsupported PMI types and malformed chains are reported explicitly.
import { BrepError } from '../brep/brep-core.js';
import type { CadPartCosmeticThread, ThreadHand, ThreadStandardSeries } from '../features/thread-standards.js';
import { readSurfaceColours } from './step-colours.js';
import type { StepEntity, StepValue } from './step-import.js';
import { real, unicodeNameText } from './step-internal.js';

export const STEP_SUPPORTED_PMI_TYPES = ['FLATNESS_TOLERANCE'] as const;

export interface StepFlatnessPmiSpec {
  readonly id?: string;
  readonly name: string;
  readonly description?: string;
  /** Flatness tolerance magnitude in millimetres (finite, > 0). */
  readonly toleranceMM: number;
  /** Target face selector matching `face.name ?? face.id` or `face.id` on the exported B-rep. */
  readonly targetFaceId: string;
  /** Optional index into the exported `breps` array when multiple bodies share face names. */
  readonly brepIndex?: number;
}

export interface StepFlatnessPmiTarget {
  readonly spec: StepFlatnessPmiSpec;
  readonly faceRef: string;
  readonly representationRef: string;
}

export interface StepFlatnessPmiRecord {
  readonly entityId: number;
  readonly kind: 'flatness';
  readonly name: string;
  readonly description: string;
  readonly value: number;
  readonly unit: 'mm' | 'cm' | 'm' | 'in';
  readonly toleranceMM: number;
  readonly shapeAspectEntityId: number;
  readonly shapeAspectName: string;
  readonly targetStepFaceEntityIds: readonly number[];
  readonly targetFaceNames: readonly string[];
  readonly targetImportedFaceIds?: readonly string[];
}

export interface StepUnsupportedPmiEntry {
  readonly entityId: number;
  readonly type: string;
}

export interface StepInvalidFlatnessPmiEntry {
  readonly entityId: number;
  readonly reason: string;
}

export interface StepPmiInspectionReport {
  readonly schema: string | null;
  readonly isAp242: boolean;
  readonly supportedTypes: typeof STEP_SUPPORTED_PMI_TYPES;
  readonly flatness: readonly StepFlatnessPmiRecord[];
  readonly unsupportedPmi: readonly StepUnsupportedPmiEntry[];
  readonly invalidFlatness: readonly StepInvalidFlatnessPmiEntry[];
}

export interface ExpectedFlatnessPmiBinding {
  readonly targetFaceName: string;
  readonly toleranceMM: number;
  readonly name?: string;
  readonly description?: string;
}

export interface Ap242FlatnessVerificationResult {
  readonly verified: boolean;
  readonly report: StepPmiInspectionReport;
  readonly mismatches: readonly string[];
}

const UNSUPPORTED_PMI_TYPES = /* @__PURE__ */ new Set([
  'DIMENSIONAL_SIZE', 'DIMENSIONAL_SIZE_WITH_PATH', 'DIMENSIONAL_LOCATION', 'DIMENSIONAL_LOCATION_WITH_PATH',
  'ANGULAR_SIZE', 'ANGULAR_LOCATION', 'PLUS_MINUS_TOLERANCE',
  'ANGULARITY_TOLERANCE', 'CIRCULAR_RUNOUT_TOLERANCE', 'COAXIALITY_TOLERANCE', 'CONCENTRICITY_TOLERANCE',
  'CYLINDRICITY_TOLERANCE', 'LINE_PROFILE_TOLERANCE', 'PARALLELISM_TOLERANCE',
  'PERPENDICULARITY_TOLERANCE', 'POSITION_TOLERANCE', 'ROUNDNESS_TOLERANCE', 'STRAIGHTNESS_TOLERANCE',
  'SURFACE_PROFILE_TOLERANCE', 'SYMMETRY_TOLERANCE', 'TOTAL_RUNOUT_TOLERANCE',
  'DRAUGHTING_CALLOUT',
]);

/**
 * Writes ISO 10303-242 semantic FLATNESS_TOLERANCE records linked to exact ADVANCED_FACE targets via
 * SHAPE_ASPECT + GEOMETRIC_ITEM_SPECIFIC_USAGE + LENGTH_MEASURE_WITH_UNIT.
 */
export function writeFlatnessPmi(
  add: (entity: string) => string,
  productDefShape: string,
  mmUnit: string,
  targets: readonly StepFlatnessPmiTarget[],
): void {
  for (const { spec, faceRef, representationRef } of targets) {
    if (!Number.isFinite(spec.toleranceMM) || spec.toleranceMM <= 0) {
      throw new BrepError('INPUT', `STEP PMI: flatness tolerance "${spec.name}" must be a finite positive number (got ${spec.toleranceMM})`);
    }
    const aspectLabel = unicodeNameText(spec.id ?? spec.name);
    const tolName = unicodeNameText(spec.name);
    const tolDesc = unicodeNameText(spec.description ?? '');
    const sa = add(`SHAPE_ASPECT(${aspectLabel},'flatness target face',${productDefShape},.T.)`);
    add(`GEOMETRIC_ITEM_SPECIFIC_USAGE('','',${sa},${representationRef},${faceRef})`);
    const mag = add(`LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(${real(spec.toleranceMM)}),${mmUnit})`);
    add(`FLATNESS_TOLERANCE(${tolName},${tolDesc},${mag},${sa})`);
  }
}

function refIdOf(v: StepValue | undefined): number | null {
  return v && typeof v === 'object' && 'ref' in v ? v.ref : null;
}

function enumOf(v: StepValue | undefined): string | null {
  return v && typeof v === 'object' && 'enum' in v ? v.enum : null;
}

function resolveLengthUnitFactor(
  data: ReadonlyMap<number, StepEntity>,
  unitRef: number,
): { unit: 'mm' | 'cm' | 'm' | 'in'; toMM: number } | null {
  const u = data.get(unitRef);
  if (!u) return null;
  const parts = u.parts ?? [{ type: u.type, args: u.args }];
  const si = parts.find(p => p.type === 'SI_UNIT');
  if (si) {
    const unitName = enumOf(si.args[1]);
    if (unitName !== 'METRE') return null;
    const prefix = enumOf(si.args[0]);
    if (prefix === 'MILLI') return { unit: 'mm', toMM: 1 };
    if (prefix === 'CENTI') return { unit: 'cm', toMM: 10 };
    if (prefix === null && si.args[0] === null) return { unit: 'm', toMM: 1000 };
    return null;
  }
  const conv = parts.find(p => p.type === 'CONVERSION_BASED_UNIT');
  if (conv && typeof conv.args[0] === 'string' && conv.args[0].toUpperCase().includes('INCH')) {
    return { unit: 'in', toMM: 25.4 };
  }
  return null;
}

function extractLengthMeasure(
  data: ReadonlyMap<number, StepEntity>,
  magRef: number,
): { value: number; unit: 'mm' | 'cm' | 'm' | 'in'; toleranceMM: number } | null {
  const e = data.get(magRef);
  if (!e) return null;
  const parts = e.parts ?? [{ type: e.type, args: e.args }];
  const mwu = parts.find(p => p.type === 'LENGTH_MEASURE_WITH_UNIT' || p.type === 'MEASURE_WITH_UNIT');
  if (!mwu || mwu.args.length < 2) return null;

  const rawVal = mwu.args[0];
  let value: number | null = null;
  if (typeof rawVal === 'number') {
    value = rawVal;
  } else if (rawVal && typeof rawVal === 'object' && 'type' in rawVal && rawVal.type === 'LENGTH_MEASURE' && typeof rawVal.args[0] === 'number') {
    value = rawVal.args[0];
  }
  if (value === null || !Number.isFinite(value) || value <= 0) return null;

  const unitRef = refIdOf(mwu.args[1]);
  if (unitRef === null) return null;
  const unitInfo = resolveLengthUnitFactor(data, unitRef);
  if (!unitInfo) return null;

  return {
    value,
    unit: unitInfo.unit,
    toleranceMM: value * unitInfo.toMM,
  };
}

function collectFaceRefsForShapeAspect(
  data: ReadonlyMap<number, StepEntity>,
  shapeAspectId: number,
): number[] {
  const faceIds: number[] = [];
  const seen = new Set<number>();
  const recordIfFace = (v: StepValue | undefined) => {
    const id = refIdOf(v);
    if (id === null || seen.has(id)) return;
    const target = data.get(id);
    if (target && (target.type === 'ADVANCED_FACE' || target.type === 'FACE_SURFACE')) {
      seen.add(id);
      faceIds.push(id);
    }
  };
  for (const entity of data.values()) {
    if (entity.type !== 'GEOMETRIC_ITEM_SPECIFIC_USAGE' && entity.type !== 'ITEM_IDENTIFIED_REPRESENTATION_USAGE') continue;
    // Express signature: (name, description, definition=#SHAPE_ASPECT, used_representation, identified_item)
    if (refIdOf(entity.args[2]) !== shapeAspectId) continue;
    const item = entity.args[4];
    if (Array.isArray(item)) {
      for (const el of item) recordIfFace(el);
    } else {
      recordIfFace(item);
    }
  }
  return faceIds;
}

/** Extracts FILE_SCHEMA name from a STEP Part 21 HEADER section. */
export function extractStepSchema(source: string): string | null {
  const m = source.match(/FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'\s*\)\s*\)/i);
  return m ? m[1] : null;
}

/**
 * Independently reads ISO 10303-242 FLATNESS_TOLERANCE records and unsupported PMI records from
 * parsed Part 21 entities. Never guesses face linkage or counts string literals.
 */
export function readFlatnessPmiFromData(
  data: ReadonlyMap<number, StepEntity>,
  sourceSchema: string | null,
  importedFaceByStepEntityId?: ReadonlyMap<number, string>,
): StepPmiInspectionReport {
  const flatness: StepFlatnessPmiRecord[] = [];
  const unsupportedPmi: StepUnsupportedPmiEntry[] = [];
  const invalidFlatness: StepInvalidFlatnessPmiEntry[] = [];

  for (const [entityId, entity] of data) {
    const parts = entity.parts ?? [{ type: entity.type, args: entity.args }];
    const hasFlatness = parts.some(p => p.type === 'FLATNESS_TOLERANCE');
    if (hasFlatness) {
      // Support both external subtype mapping `FLATNESS_TOLERANCE(name, desc, mag, sa)` and
      // complex internal mapping `(FLATNESS_TOLERANCE()GEOMETRIC_TOLERANCE(name, desc, mag, sa))`.
      const flatPart = parts.find(p => p.type === 'FLATNESS_TOLERANCE')!;
      const gtPart = parts.find(p => p.type === 'GEOMETRIC_TOLERANCE');
      const args = flatPart.args.length >= 4 ? flatPart.args : (gtPart?.args ?? flatPart.args);

      if (args.length < 4) {
        invalidFlatness.push({ entityId, reason: `FLATNESS_TOLERANCE #${entityId} has fewer than 4 attributes.` });
        continue;
      }
      const name = typeof args[0] === 'string' ? args[0] : '';
      const description = typeof args[1] === 'string' ? args[1] : '';
      const magRef = refIdOf(args[2]);
      const saRef = refIdOf(args[3]);
      if (magRef === null) {
        invalidFlatness.push({ entityId, reason: `FLATNESS_TOLERANCE #${entityId} is missing a magnitude entity reference.` });
        continue;
      }
      const measure = extractLengthMeasure(data, magRef);
      if (!measure) {
        invalidFlatness.push({ entityId, reason: `FLATNESS_TOLERANCE #${entityId} magnitude #${magRef} is not a valid positive LENGTH_MEASURE_WITH_UNIT.` });
        continue;
      }
      if (saRef === null) {
        invalidFlatness.push({ entityId, reason: `FLATNESS_TOLERANCE #${entityId} is missing a SHAPE_ASPECT reference.` });
        continue;
      }
      const sa = data.get(saRef);
      if (!sa || sa.type !== 'SHAPE_ASPECT') {
        invalidFlatness.push({ entityId, reason: `FLATNESS_TOLERANCE #${entityId} target #${saRef} is not a SHAPE_ASPECT.` });
        continue;
      }
      const faceEntityIds = collectFaceRefsForShapeAspect(data, saRef);
      if (faceEntityIds.length === 0) {
        invalidFlatness.push({
          entityId,
          reason: `FLATNESS_TOLERANCE #${entityId} SHAPE_ASPECT #${saRef} is not linked to any ADVANCED_FACE via GEOMETRIC_ITEM_SPECIFIC_USAGE.`,
        });
        continue;
      }
      const targetFaceNames = faceEntityIds.map(fid => {
        const faceEnt = data.get(fid);
        return typeof faceEnt?.args[0] === 'string' ? faceEnt.args[0] : '';
      });
      const importedFaceIds = importedFaceByStepEntityId
        ? faceEntityIds.map(fid => importedFaceByStepEntityId.get(fid)).filter((x): x is string => x !== undefined)
        : undefined;

      flatness.push({
        entityId,
        kind: 'flatness',
        name,
        description,
        value: measure.value,
        unit: measure.unit,
        toleranceMM: measure.toleranceMM,
        shapeAspectEntityId: saRef,
        shapeAspectName: typeof sa.args[0] === 'string' ? sa.args[0] : '',
        targetStepFaceEntityIds: faceEntityIds,
        targetFaceNames,
        ...(importedFaceIds ? { targetImportedFaceIds: importedFaceIds } : {}),
      });
      continue;
    }

    const unsupported = parts.find(p => UNSUPPORTED_PMI_TYPES.has(p.type));
    if (unsupported) {
      unsupportedPmi.push({ entityId, type: unsupported.type });
    }
  }

  return {
    schema: sourceSchema,
    isAp242: !!sourceSchema && /AP242/i.test(sourceSchema),
    supportedTypes: STEP_SUPPORTED_PMI_TYPES,
    flatness,
    unsupportedPmi,
    invalidFlatness,
  };
}

/**
 * Independently verifies an AP242 STEP file's flatness PMI bindings against expected `(targetFaceName, toleranceMM)` pairs.
 * Fails closed on non-AP242 schema, malformed flatness entities, missing bindings, swapped faces, or tolerance/unit mismatches.
 */
export function verifyAp242FlatnessPmiBindings(
  report: StepPmiInspectionReport,
  expected: readonly ExpectedFlatnessPmiBinding[],
  options: { readonly allowUnsupportedPmi?: boolean; readonly toleranceEpsMM?: number } = {},
): Ap242FlatnessVerificationResult {
  const mismatches: string[] = [];
  const eps = options.toleranceEpsMM ?? 1e-9;

  if (!report.isAp242) {
    mismatches.push(`Expected AP242 FILE_SCHEMA, got "${report.schema ?? '(none)'}".`);
  }
  if (report.invalidFlatness.length > 0) {
    for (const inv of report.invalidFlatness) mismatches.push(inv.reason);
  }
  if (!options.allowUnsupportedPmi && report.unsupportedPmi.length > 0) {
    for (const u of report.unsupportedPmi) {
      mismatches.push(`Unsupported PMI entity #${u.entityId} (${u.type}) is not in supported scope [${report.supportedTypes.join(', ')}].`);
    }
  }
  if (expected.length === 0) {
    mismatches.push('Expected flatness PMI binding list must not be empty.');
  }

  const remaining = new Set(report.flatness.map((_, i) => i));
  for (const exp of expected) {
    let matchedIdx = -1;
    for (const idx of remaining) {
      const rec = report.flatness[idx];
      const faceMatches = rec.targetFaceNames.includes(exp.targetFaceName);
      const tolMatches = Math.abs(rec.toleranceMM - exp.toleranceMM) <= eps;
      const nameMatches = exp.name === undefined || rec.name === exp.name;
      const descMatches = exp.description === undefined || rec.description === exp.description;
      if (faceMatches && tolMatches && nameMatches && descMatches) {
        matchedIdx = idx;
        break;
      }
    }
    if (matchedIdx < 0) {
      const onFace = report.flatness.filter(r => r.targetFaceNames.includes(exp.targetFaceName));
      if (onFace.length > 0) {
        const foundTols = onFace.map(r => `${r.toleranceMM} mm ("${r.name}")`).join(', ');
        mismatches.push(`Face "${exp.targetFaceName}" expected flatness ${exp.toleranceMM} mm${exp.name !== undefined ? ` ("${exp.name}")` : ''}, but STEP binds: ${foundTols}.`);
      } else {
        mismatches.push(`Missing flatness PMI binding for face "${exp.targetFaceName}" (${exp.toleranceMM} mm).`);
      }
    } else {
      remaining.delete(matchedIdx);
    }
  }

  for (const extraIdx of remaining) {
    const r = report.flatness[extraIdx];
    mismatches.push(`Unexpected extra flatness PMI #${r.entityId} ("${r.name}", ${r.toleranceMM} mm on [${r.targetFaceNames.join(', ')}]).`);
  }

  return {
    verified: mismatches.length === 0,
    report,
    mismatches,
  };
}

// ============================================================================
// Extended ISO 10303-242 Semantic PMI / GD&T, Dimensions & Material Metadata
// ============================================================================

export type StepGeometricToleranceKind =
  | 'flatness'
  | 'perpendicularity'
  | 'position'
  | 'concentricity'
  | 'parallelism'
  | 'cylindricity'
  | 'roundness'
  | 'surface-profile';

export type StepMaterialCondition = 'RFS' | 'MMC' | 'LMC';
export type StepDimensionKind = 'linear' | 'diameter' | 'radius';

export const STEP_SEMANTIC_GDT_ENTITY_BY_KIND: Readonly<Record<StepGeometricToleranceKind, string>> = /* @__PURE__ */ Object.freeze({
  flatness: 'FLATNESS_TOLERANCE',
  perpendicularity: 'PERPENDICULARITY_TOLERANCE',
  position: 'POSITION_TOLERANCE',
  concentricity: 'CONCENTRICITY_TOLERANCE',
  parallelism: 'PARALLELISM_TOLERANCE',
  cylindricity: 'CYLINDRICITY_TOLERANCE',
  roundness: 'ROUNDNESS_TOLERANCE',
  'surface-profile': 'SURFACE_PROFILE_TOLERANCE',
});

const STEP_GDT_KIND_BY_ENTITY: Readonly<Record<string, StepGeometricToleranceKind>> = /* @__PURE__ */ Object.freeze({
  FLATNESS_TOLERANCE: 'flatness',
  PERPENDICULARITY_TOLERANCE: 'perpendicularity',
  POSITION_TOLERANCE: 'position',
  CONCENTRICITY_TOLERANCE: 'concentricity',
  COAXIALITY_TOLERANCE: 'concentricity',
  PARALLELISM_TOLERANCE: 'parallelism',
  CYLINDRICITY_TOLERANCE: 'cylindricity',
  ROUNDNESS_TOLERANCE: 'roundness',
  SURFACE_PROFILE_TOLERANCE: 'surface-profile',
});

export interface StepDatumSpec {
  /** Datum letter identifier (e.g. 'A', 'B', 'C'). */
  readonly label: string;
  readonly name?: string;
  readonly description?: string;
  /** Target face selector matching `face.name ?? face.id` or `face.id`. */
  readonly targetFaceId: string;
  readonly brepIndex?: number;
}

export interface StepGeometricToleranceSpec {
  readonly id?: string;
  readonly name: string;
  readonly description?: string;
  readonly kind: StepGeometricToleranceKind;
  /** Tolerance zone magnitude in millimetres (finite, > 0). */
  readonly toleranceMM: number;
  /** Target face selector matching `face.name ?? face.id` or `face.id`. */
  readonly targetFaceId: string;
  readonly brepIndex?: number;
  /** Ordered primary/secondary/tertiary datum labels (e.g. ['A', 'B']). */
  readonly datumRefs?: readonly string[];
  /** True when the tolerance zone is cylindrical (Ø prefix in feature control frame). */
  readonly diameterZone?: boolean;
  /** Material condition modifier ('RFS' default, 'MMC', or 'LMC'). */
  readonly materialCondition?: StepMaterialCondition;
}

export interface StepDimensionPmiSpec {
  readonly id?: string;
  readonly name: string;
  readonly description?: string;
  readonly kind: StepDimensionKind;
  /** Nominal dimension value in millimetres (finite, > 0). */
  readonly nominalMM: number;
  /** Upper (+) bilateral tolerance in mm (>= 0). */
  readonly plusToleranceMM?: number;
  /** Lower (-) bilateral tolerance magnitude in mm (stored as signed negative or magnitude; normalized to <= 0 on read). */
  readonly minusToleranceMM?: number;
  /** Target face selector matching `face.name ?? face.id` or `face.id`. */
  readonly targetFaceId: string;
  readonly brepIndex?: number;
}

export interface StepMaterialSpec {
  readonly name: string;
  readonly specification?: string;
  readonly densityKgPerM3?: number;
  readonly yieldStrengthMPa?: number;
  readonly youngsModulusMPa?: number;
}

export interface StepThreadPmiSpec {
  readonly id?: string;
  /** Canonical thread designation (e.g. "M8x1.25-6H", "1/4-20 UNC-2B", "G1/4", "1/2-14 NPT"). */
  readonly designation: string;
  readonly standard?: ThreadStandardSeries;
  readonly majorDiameterMM: number;
  readonly pitchMM: number;
  readonly minorDiameterMM?: number;
  /** Effective threaded axial depth in millimetres (finite, > 0). */
  readonly effectiveDepthMM: number;
  readonly startOffsetMM?: number;
  readonly fullLength?: boolean;
  readonly internal: boolean;
  readonly hand?: ThreadHand;
  readonly toleranceClass?: string;
  /** Target cylindrical face selector matching `face.name ?? face.id`, `face.id`, or base cylinder name before `#`. */
  readonly targetFaceId: string;
  readonly brepIndex?: number;
}

export type StepManufacturingCalloutKind =
  | 'surface-roughness'
  | 'kerf'
  | 'fit-tolerance'
  | 'thread-note'
  | 'draft-note'
  | 'weld-note'
  | 'process-note';

export interface StepManufacturingCalloutSpec {
  readonly id?: string;
  readonly kind: StepManufacturingCalloutKind;
  readonly label: string;
  readonly setupMode?: 'fdm' | 'laser' | 'cnc' | 'weld';
  readonly note?: string;
  readonly raUm?: number;
  readonly rzUm?: number;
  readonly machiningRequired?: boolean;
  readonly kerfMM?: number;
  readonly kerfSide?: 'outside' | 'inside' | 'center';
  readonly fitClass?: string;
  readonly nominalMM?: number;
  readonly plusToleranceMM?: number;
  readonly minusToleranceMM?: number;
  readonly threadDesignation?: string;
  readonly draftAngleDeg?: number;
  /** Target face selector matching `face.name ?? face.id`, `face.id`, or base face name before `#`. */
  readonly targetFaceId: string;
  readonly brepIndex?: number;
}

export interface StepManufacturingCalloutTarget {
  readonly spec: StepManufacturingCalloutSpec;
  readonly faceRefs: readonly string[];
  readonly representationRef: string;
}

export interface StepManufacturingCalloutRecord {
  readonly entityId: number;
  readonly kind: StepManufacturingCalloutKind;
  readonly label: string;
  readonly setupMode?: 'fdm' | 'laser' | 'cnc' | 'weld';
  readonly note?: string;
  readonly raUm?: number;
  readonly rzUm?: number;
  readonly machiningRequired?: boolean;
  readonly kerfMM?: number;
  readonly kerfSide?: 'outside' | 'inside' | 'center';
  readonly fitClass?: string;
  readonly nominalMM?: number;
  readonly plusToleranceMM?: number;
  readonly minusToleranceMM?: number;
  readonly threadDesignation?: string;
  readonly draftAngleDeg?: number;
  readonly shapeAspectEntityId: number;
  readonly targetStepFaceEntityIds: readonly number[];
  readonly targetFaceNames: readonly string[];
  readonly targetImportedFaceIds?: readonly string[];
}

export interface StepSemanticPmiBundle {
  readonly datums?: readonly StepDatumSpec[];
  readonly tolerances?: readonly StepGeometricToleranceSpec[];
  readonly dimensions?: readonly StepDimensionPmiSpec[];
  readonly threads?: readonly StepThreadPmiSpec[];
  readonly manufacturingCallouts?: readonly StepManufacturingCalloutSpec[];
  readonly material?: StepMaterialSpec;
}

export interface StepThreadPmiTarget {
  readonly spec: StepThreadPmiSpec;
  readonly faceRefs: readonly string[];
  readonly representationRef: string;
}

export interface StepThreadPmiRecord {
  readonly entityId: number;
  readonly designation: string;
  readonly standard?: ThreadStandardSeries;
  readonly majorDiameterMM: number;
  readonly pitchMM: number;
  readonly minorDiameterMM?: number;
  readonly effectiveDepthMM: number;
  readonly startOffsetMM?: number;
  readonly fullLength?: boolean;
  readonly internal: boolean;
  readonly hand: ThreadHand;
  readonly toleranceClass?: string;
  readonly shapeAspectEntityId: number;
  readonly targetStepFaceEntityIds: readonly number[];
  readonly targetFaceNames: readonly string[];
  readonly targetImportedFaceIds?: readonly string[];
}

export interface StepDatumTarget {
  readonly spec: StepDatumSpec;
  readonly faceRef: string;
  readonly representationRef: string;
}

export interface StepGeometricToleranceTarget {
  readonly spec: StepGeometricToleranceSpec;
  readonly faceRef: string;
  readonly representationRef: string;
}

export interface StepDimensionPmiTarget {
  readonly spec: StepDimensionPmiSpec;
  readonly faceRef: string;
  readonly representationRef: string;
}

export interface StepDatumRecord {
  readonly entityId: number;
  readonly label: string;
  readonly name: string;
  readonly description: string;
  readonly datumFeatureEntityId: number;
  readonly targetStepFaceEntityIds: readonly number[];
  readonly targetFaceNames: readonly string[];
  readonly targetImportedFaceIds?: readonly string[];
}

export interface StepGeometricToleranceRecord {
  readonly entityId: number;
  readonly kind: StepGeometricToleranceKind;
  readonly stepEntityType: string;
  readonly name: string;
  readonly description: string;
  readonly value: number;
  readonly unit: 'mm' | 'cm' | 'm' | 'in';
  readonly toleranceMM: number;
  readonly diameterZone: boolean;
  readonly materialCondition: StepMaterialCondition;
  readonly datumRefs: readonly string[];
  readonly shapeAspectEntityId: number;
  readonly shapeAspectName: string;
  readonly targetStepFaceEntityIds: readonly number[];
  readonly targetFaceNames: readonly string[];
  readonly targetImportedFaceIds?: readonly string[];
}

export interface StepDimensionPmiRecord {
  readonly entityId: number;
  readonly kind: StepDimensionKind;
  readonly name: string;
  readonly description: string;
  readonly nominalMM: number;
  readonly unit: 'mm' | 'cm' | 'm' | 'in';
  readonly plusToleranceMM?: number;
  readonly minusToleranceMM?: number;
  readonly shapeAspectEntityId: number;
  readonly targetStepFaceEntityIds: readonly number[];
  readonly targetFaceNames: readonly string[];
  readonly targetImportedFaceIds?: readonly string[];
}

export interface StepMaterialRecord {
  readonly entityId: number;
  readonly name: string;
  readonly specification?: string;
  readonly densityKgPerM3?: number;
  readonly yieldStrengthMPa?: number;
  readonly youngsModulusMPa?: number;
}

export interface StepInvalidSemanticPmiEntry {
  readonly entityId: number;
  readonly entityType: string;
  readonly reason: string;
}

export interface StepSemanticPmiReport {
  readonly schema: string | null;
  readonly isAp242: boolean;
  readonly datums: readonly StepDatumRecord[];
  readonly tolerances: readonly StepGeometricToleranceRecord[];
  readonly dimensions: readonly StepDimensionPmiRecord[];
  readonly threads: readonly StepThreadPmiRecord[];
  readonly manufacturingCallouts?: readonly StepManufacturingCalloutRecord[];
  readonly material: StepMaterialRecord | null;
  readonly faceColors: Readonly<Record<string, string>>;
  readonly bodyColors: readonly string[];
  readonly invalidEntries: readonly StepInvalidSemanticPmiEntry[];
}

export interface ExpectedSemanticPmiVerification {
  readonly datums?: readonly { readonly label: string; readonly targetFaceName: string }[];
  readonly tolerances?: readonly {
    readonly kind: StepGeometricToleranceKind;
    readonly targetFaceName: string;
    readonly toleranceMM: number;
    readonly datumRefs?: readonly string[];
    readonly diameterZone?: boolean;
    readonly materialCondition?: StepMaterialCondition;
    readonly name?: string;
  }[];
  readonly dimensions?: readonly {
    readonly kind: StepDimensionKind;
    readonly targetFaceName: string;
    readonly nominalMM: number;
    readonly plusToleranceMM?: number;
    readonly minusToleranceMM?: number;
    readonly name?: string;
  }[];
  readonly threads?: readonly {
    readonly targetFaceName: string;
    readonly designation: string;
    readonly effectiveDepthMM?: number;
    readonly internal?: boolean;
    readonly hand?: ThreadHand;
  }[];
  readonly manufacturingCallouts?: readonly {
    readonly targetFaceName: string;
    readonly kind: StepManufacturingCalloutKind;
    readonly label?: string;
    readonly raUm?: number;
    readonly kerfMM?: number;
    readonly fitClass?: string;
  }[];
  readonly materialName?: string;
  readonly materialDensityKgPerM3?: number;
  readonly faceColors?: Readonly<Record<string, string>>;
}

export interface Ap242SemanticPmiVerificationResult {
  readonly verified: boolean;
  readonly report: StepSemanticPmiReport;
  readonly mismatches: readonly string[];
}

/** Converts kernel `CadPartCosmeticThread` metadata into AP242 `StepThreadPmiSpec` records (#3858). */
export function cosmeticThreadsToStepPmi(
  cosmeticThreads: readonly CadPartCosmeticThread[],
  brepIndex?: number,
): StepThreadPmiSpec[] {
  return cosmeticThreads.map(ct => ({
    id: `${ct.featureId}:${ct.face}`,
    designation: ct.designation,
    standard: ct.standard,
    majorDiameterMM: ct.majorDiameterMM,
    pitchMM: ct.pitchMM,
    minorDiameterMM: ct.internal ? ct.minorDiameterMM : ct.externalMinorDiameterMM,
    effectiveDepthMM: ct.effectiveDepthMM,
    startOffsetMM: ct.startOffsetMM,
    fullLength: ct.fullLength,
    internal: ct.internal,
    hand: ct.hand,
    ...(ct.toleranceClass ? { toleranceClass: ct.toleranceClass } : {}),
    targetFaceId: ct.face,
    ...(brepIndex !== undefined ? { brepIndex } : {}),
  }));
}

/**
 * Writes ISO 10303-242 semantic datums, geometric tolerances (with datum references, diameter zone, and MMC/LMC),
 * dimensional size tolerances (nominal + bilateral +/-), cosmetic thread specifications, and material properties
 * linked to exact ADVANCED_FACE entities.
 */
export function writeSemanticPmi(
  add: (entity: string) => string,
  productDef: string,
  productDefShape: string,
  context: string,
  mmUnit: string,
  targets: {
    readonly datums?: readonly StepDatumTarget[];
    readonly tolerances?: readonly StepGeometricToleranceTarget[];
    readonly dimensions?: readonly StepDimensionPmiTarget[];
    readonly threads?: readonly StepThreadPmiTarget[];
    readonly manufacturingCallouts?: readonly StepManufacturingCalloutTarget[];
    readonly material?: StepMaterialSpec;
  },
): void {
  // 1. Datums (DATUM_FEATURE + GEOMETRIC_ITEM_SPECIFIC_USAGE + DATUM + SHAPE_ASPECT_RELATIONSHIP)
  const datumRefByLabel = new Map<string, string>();
  for (const { spec, faceRef, representationRef } of targets.datums ?? []) {
    const label = spec.label.trim().toUpperCase();
    if (!label) throw new BrepError('INPUT', 'STEP PMI: datum label must be non-empty');
    if (datumRefByLabel.has(label)) {
      throw new BrepError('INPUT', `STEP PMI: duplicate datum label "${label}"`);
    }
    const labelText = unicodeNameText(label);
    const nameText = unicodeNameText(spec.name ?? `Datum ${label}`);
    const descText = unicodeNameText(spec.description ?? 'datum feature');
    const df = add(`DATUM_FEATURE(${labelText},${descText},${productDefShape},.T.)`);
    add(`GEOMETRIC_ITEM_SPECIFIC_USAGE('','',${df},${representationRef},${faceRef})`);
    const datum = add(`DATUM(${nameText},${descText},${productDefShape},.F.,${labelText})`);
    add(`SHAPE_ASPECT_RELATIONSHIP('datum feature','',${df},${datum})`);
    datumRefByLabel.set(label, datum);
  }

  // 2. Geometric Tolerances
  for (const { spec, faceRef, representationRef } of targets.tolerances ?? []) {
    if (!Number.isFinite(spec.toleranceMM) || spec.toleranceMM <= 0) {
      throw new BrepError('INPUT', `STEP PMI: ${spec.kind} tolerance "${spec.name}" must be a finite positive number (got ${spec.toleranceMM})`);
    }
    const entityType = STEP_SEMANTIC_GDT_ENTITY_BY_KIND[spec.kind];
    const aspectLabel = unicodeNameText(spec.id ?? spec.name);
    const aspectDesc = unicodeNameText(`${spec.kind} target face`);
    const tolName = unicodeNameText(spec.name);
    const tolDesc = unicodeNameText(spec.description ?? '');
    const sa = add(`SHAPE_ASPECT(${aspectLabel},${aspectDesc},${productDefShape},.T.)`);
    add(`GEOMETRIC_ITEM_SPECIFIC_USAGE('','',${sa},${representationRef},${faceRef})`);
    const mag = add(`LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(${real(spec.toleranceMM)}),${mmUnit})`);

    const datumRefs = (spec.datumRefs ?? []).map(d => d.trim().toUpperCase()).filter(Boolean);
    const datumRefEntities: string[] = [];
    for (let i = 0; i < datumRefs.length; i++) {
      const label = datumRefs[i];
      const datumEntity = datumRefByLabel.get(label);
      if (!datumEntity) {
        throw new BrepError('INPUT', `STEP PMI: tolerance "${spec.name}" references undefined datum "${label}"`);
      }
      datumRefEntities.push(add(`DATUM_REFERENCE(${i + 1},${datumEntity})`));
    }

    const mc = spec.materialCondition ?? 'RFS';
    const needsComplex =
      datumRefEntities.length > 0 ||
      spec.diameterZone === true ||
      mc === 'MMC' ||
      mc === 'LMC';

    if (!needsComplex) {
      add(`${entityType}(${tolName},${tolDesc},${mag},${sa})`);
    } else {
      const parts: string[] = [
        `GEOMETRIC_TOLERANCE(${tolName},${tolDesc},${mag},${sa})`,
      ];
      if (datumRefEntities.length > 0) {
        parts.push(`GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE((${datumRefEntities.join(',')}))`);
      }
      if (spec.diameterZone) {
        parts.push('GEOMETRIC_TOLERANCE_WITH_MODIFIERS((.DIAMETER.))');
      }
      if (mc === 'MMC') {
        parts.push('MODIFIED_GEOMETRIC_TOLERANCE(.MAXIMUM_MATERIAL_CONDITION.)');
      } else if (mc === 'LMC') {
        parts.push('MODIFIED_GEOMETRIC_TOLERANCE(.LEAST_MATERIAL_CONDITION.)');
      }
      parts.push(`${entityType}()`);
      add(`(${parts.join('')})`);
    }
  }

  // 3. Semantic Dimensions (DIMENSIONAL_SIZE + SHAPE_DIMENSION_REPRESENTATION + PLUS_MINUS_TOLERANCE)
  for (const { spec, faceRef, representationRef } of targets.dimensions ?? []) {
    if (!Number.isFinite(spec.nominalMM) || spec.nominalMM <= 0) {
      throw new BrepError('INPUT', `STEP PMI: dimension "${spec.name}" nominalMM must be finite and > 0 (got ${spec.nominalMM})`);
    }
    const aspectLabel = unicodeNameText(spec.id ?? spec.name);
    const kindDesc = unicodeNameText(spec.kind);
    const dimName = unicodeNameText(spec.name);
    const sa = add(`SHAPE_ASPECT(${aspectLabel},${kindDesc},${productDefShape},.T.)`);
    add(`GEOMETRIC_ITEM_SPECIFIC_USAGE('','',${sa},${representationRef},${faceRef})`);
    const ds = add(`DIMENSIONAL_SIZE(${sa},${dimName})`);
    const mri = add(
      `(LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(${real(spec.nominalMM)}),${mmUnit})MEASURE_REPRESENTATION_ITEM()REPRESENTATION_ITEM(${kindDesc}))`,
    );
    const repItems: string[] = [mri];
    if (spec.description) {
      repItems.push(add(`DESCRIPTIVE_REPRESENTATION_ITEM('description',${unicodeNameText(spec.description)})`));
    }
    const sdr = add(`SHAPE_DIMENSION_REPRESENTATION(${dimName},(${repItems.join(',')}),${context})`);
    add(`DIMENSIONAL_CHARACTERISTIC_REPRESENTATION(${ds},${sdr})`);

    if (spec.plusToleranceMM !== undefined || spec.minusToleranceMM !== undefined) {
      const plus = Math.abs(spec.plusToleranceMM ?? 0);
      const minus = -Math.abs(spec.minusToleranceMM ?? plus);
      if (!Number.isFinite(plus) || !Number.isFinite(minus)) {
        throw new BrepError('INPUT', `STEP PMI: dimension "${spec.name}" tolerances must be finite`);
      }
      const lower = add(`LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(${real(minus)}),${mmUnit})`);
      const upper = add(`LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(${real(plus)}),${mmUnit})`);
      const tv = add(`TOLERANCE_VALUE(${lower},${upper})`);
      add(`PLUS_MINUS_TOLERANCE(${tv},${ds})`);
    }
  }

  // 4. Material Metadata (MATERIAL_DESIGNATION + PROPERTY_DEFINITION_REPRESENTATION)
  if (targets.material) {
    const mat = targets.material;
    if (!mat.name.trim()) {
      throw new BrepError('INPUT', 'STEP PMI: material name must be non-empty');
    }
    const matNameText = unicodeNameText(mat.name);
    const matSpecText = unicodeNameText(mat.specification ?? '');
    add(`MATERIAL_DESIGNATION(${matNameText},(${productDef}))`);
    const propItems: string[] = [];
    if (mat.specification) {
      propItems.push(add(`DESCRIPTIVE_REPRESENTATION_ITEM('specification',${matSpecText})`));
    }
    if (mat.densityKgPerM3 !== undefined && Number.isFinite(mat.densityKgPerM3) && mat.densityKgPerM3 > 0) {
      propItems.push(add(`VALUE_REPRESENTATION_ITEM('density_kg_m3',REAL_MEASURE(${real(mat.densityKgPerM3)}))`));
    }
    if (mat.yieldStrengthMPa !== undefined && Number.isFinite(mat.yieldStrengthMPa) && mat.yieldStrengthMPa > 0) {
      propItems.push(add(`VALUE_REPRESENTATION_ITEM('yield_strength_mpa',REAL_MEASURE(${real(mat.yieldStrengthMPa)}))`));
    }
    if (mat.youngsModulusMPa !== undefined && Number.isFinite(mat.youngsModulusMPa) && mat.youngsModulusMPa > 0) {
      propItems.push(add(`VALUE_REPRESENTATION_ITEM('youngs_modulus_mpa',REAL_MEASURE(${real(mat.youngsModulusMPa)}))`));
    }
    if (propItems.length > 0) {
      const pd = add(`PROPERTY_DEFINITION('material property',${matSpecText},${productDef})`);
      const rep = add(`REPRESENTATION('material properties',(${propItems.join(',')}),${context})`);
      add(`PROPERTY_DEFINITION_REPRESENTATION(${pd},${rep})`);
    }
  }

  // 5. Cosmetic Thread PMI (SHAPE_ASPECT + GEOMETRIC_ITEM_SPECIFIC_USAGE + PROPERTY_DEFINITION_REPRESENTATION)
  for (const { spec, faceRefs, representationRef } of targets.threads ?? []) {
    const desig = spec.designation.trim();
    if (!desig) throw new BrepError('INPUT', 'STEP PMI: cosmetic thread designation must be non-empty');
    if (!Number.isFinite(spec.majorDiameterMM) || spec.majorDiameterMM <= 0) {
      throw new BrepError('INPUT', `STEP PMI: cosmetic thread "${desig}" majorDiameterMM must be positive finite`);
    }
    if (!Number.isFinite(spec.pitchMM) || spec.pitchMM <= 0) {
      throw new BrepError('INPUT', `STEP PMI: cosmetic thread "${desig}" pitchMM must be positive finite`);
    }
    if (!Number.isFinite(spec.effectiveDepthMM) || spec.effectiveDepthMM <= 0) {
      throw new BrepError('INPUT', `STEP PMI: cosmetic thread "${desig}" effectiveDepthMM must be positive finite`);
    }
    const aspectLabel = unicodeNameText(spec.id ?? desig);
    const desigText = unicodeNameText(desig);
    const sa = add(`SHAPE_ASPECT(${aspectLabel},'cosmetic thread target face',${productDefShape},.T.)`);
    for (const faceRef of faceRefs) {
      add(`GEOMETRIC_ITEM_SPECIFIC_USAGE('','',${sa},${representationRef},${faceRef})`);
    }
    const items: string[] = [
      add(`DESCRIPTIVE_REPRESENTATION_ITEM('designation',${desigText})`),
      add(`DESCRIPTIVE_REPRESENTATION_ITEM('thread_side',${unicodeNameText(spec.internal ? 'internal' : 'external')})`),
      add(`DESCRIPTIVE_REPRESENTATION_ITEM('hand',${unicodeNameText(spec.hand ?? 'right')})`),
      add(`VALUE_REPRESENTATION_ITEM('major_diameter_mm',REAL_MEASURE(${real(spec.majorDiameterMM)}))`),
      add(`VALUE_REPRESENTATION_ITEM('pitch_mm',REAL_MEASURE(${real(spec.pitchMM)}))`),
      add(`VALUE_REPRESENTATION_ITEM('effective_depth_mm',REAL_MEASURE(${real(spec.effectiveDepthMM)}))`),
    ];
    if (spec.standard) {
      items.push(add(`DESCRIPTIVE_REPRESENTATION_ITEM('standard',${unicodeNameText(spec.standard)})`));
    }
    if (spec.toleranceClass) {
      items.push(add(`DESCRIPTIVE_REPRESENTATION_ITEM('tolerance_class',${unicodeNameText(spec.toleranceClass)})`));
    }
    if (spec.fullLength !== undefined) {
      items.push(add(`DESCRIPTIVE_REPRESENTATION_ITEM('full_length',${unicodeNameText(spec.fullLength ? 'true' : 'false')})`));
    }
    if (spec.minorDiameterMM !== undefined && Number.isFinite(spec.minorDiameterMM) && spec.minorDiameterMM > 0) {
      items.push(add(`VALUE_REPRESENTATION_ITEM('minor_diameter_mm',REAL_MEASURE(${real(spec.minorDiameterMM)}))`));
    }
    if (spec.startOffsetMM !== undefined && Number.isFinite(spec.startOffsetMM) && spec.startOffsetMM >= 0) {
      items.push(add(`VALUE_REPRESENTATION_ITEM('start_offset_mm',REAL_MEASURE(${real(spec.startOffsetMM)}))`));
    }
    const pd = add(`PROPERTY_DEFINITION('cosmetic_thread',${desigText},${sa})`);
    const rep = add(`REPRESENTATION('cosmetic thread specification',(${items.join(',')}),${context})`);
    add(`PROPERTY_DEFINITION_REPRESENTATION(${pd},${rep})`);
  }

  // 6. Manufacturing Process Callout PMI (SHAPE_ASPECT + GEOMETRIC_ITEM_SPECIFIC_USAGE + PROPERTY_DEFINITION_REPRESENTATION, #3901)
  for (const { spec, faceRefs, representationRef } of targets.manufacturingCallouts ?? []) {
    const label = spec.label.trim();
    if (!label) throw new BrepError('INPUT', 'STEP PMI: manufacturing callout label must be non-empty');
    const aspectLabel = unicodeNameText(spec.id ?? `${spec.kind}:${spec.targetFaceId}`);
    const labelText = unicodeNameText(label);
    const sa = add(`SHAPE_ASPECT(${aspectLabel},'manufacturing callout target face',${productDefShape},.T.)`);
    for (const faceRef of faceRefs) {
      add(`GEOMETRIC_ITEM_SPECIFIC_USAGE('','',${sa},${representationRef},${faceRef})`);
    }
    const items: string[] = [
      add(`DESCRIPTIVE_REPRESENTATION_ITEM('callout_kind',${unicodeNameText(spec.kind)})`),
      add(`DESCRIPTIVE_REPRESENTATION_ITEM('label',${labelText})`),
    ];
    if (spec.setupMode) {
      items.push(add(`DESCRIPTIVE_REPRESENTATION_ITEM('setup_mode',${unicodeNameText(spec.setupMode)})`));
    }
    if (spec.note) {
      items.push(add(`DESCRIPTIVE_REPRESENTATION_ITEM('note',${unicodeNameText(spec.note)})`));
    }
    if (spec.raUm !== undefined && Number.isFinite(spec.raUm) && spec.raUm > 0) {
      items.push(add(`VALUE_REPRESENTATION_ITEM('ra_um',REAL_MEASURE(${real(spec.raUm)}))`));
    }
    if (spec.rzUm !== undefined && Number.isFinite(spec.rzUm) && spec.rzUm > 0) {
      items.push(add(`VALUE_REPRESENTATION_ITEM('rz_um',REAL_MEASURE(${real(spec.rzUm)}))`));
    }
    if (spec.machiningRequired !== undefined) {
      items.push(add(`DESCRIPTIVE_REPRESENTATION_ITEM('machining_required',${unicodeNameText(spec.machiningRequired ? 'true' : 'false')})`));
    }
    if (spec.kerfMM !== undefined && Number.isFinite(spec.kerfMM) && spec.kerfMM >= 0) {
      items.push(add(`VALUE_REPRESENTATION_ITEM('kerf_mm',REAL_MEASURE(${real(spec.kerfMM)}))`));
    }
    if (spec.kerfSide) {
      items.push(add(`DESCRIPTIVE_REPRESENTATION_ITEM('kerf_side',${unicodeNameText(spec.kerfSide)})`));
    }
    if (spec.fitClass) {
      items.push(add(`DESCRIPTIVE_REPRESENTATION_ITEM('fit_class',${unicodeNameText(spec.fitClass)})`));
    }
    if (spec.nominalMM !== undefined && Number.isFinite(spec.nominalMM) && spec.nominalMM > 0) {
      items.push(add(`VALUE_REPRESENTATION_ITEM('nominal_mm',REAL_MEASURE(${real(spec.nominalMM)}))`));
    }
    if (spec.plusToleranceMM !== undefined && Number.isFinite(spec.plusToleranceMM)) {
      items.push(add(`VALUE_REPRESENTATION_ITEM('plus_tolerance_mm',REAL_MEASURE(${real(spec.plusToleranceMM)}))`));
    }
    if (spec.minusToleranceMM !== undefined && Number.isFinite(spec.minusToleranceMM)) {
      items.push(add(`VALUE_REPRESENTATION_ITEM('minus_tolerance_mm',REAL_MEASURE(${real(spec.minusToleranceMM)}))`));
    }
    if (spec.threadDesignation) {
      items.push(add(`DESCRIPTIVE_REPRESENTATION_ITEM('thread_designation',${unicodeNameText(spec.threadDesignation)})`));
    }
    if (spec.draftAngleDeg !== undefined && Number.isFinite(spec.draftAngleDeg) && spec.draftAngleDeg > 0) {
      items.push(add(`VALUE_REPRESENTATION_ITEM('draft_angle_deg',REAL_MEASURE(${real(spec.draftAngleDeg)}))`));
    }
    const pd = add(`PROPERTY_DEFINITION('manufacturing_callout',${labelText},${sa})`);
    const rep = add(`REPRESENTATION('manufacturing callout specification',(${items.join(',')}),${context})`);
    add(`PROPERTY_DEFINITION_REPRESENTATION(${pd},${rep})`);
  }
}

function extractSignedLengthMeasure(
  data: ReadonlyMap<number, StepEntity>,
  magRef: number,
): { value: number; unit: 'mm' | 'cm' | 'm' | 'in'; valueMM: number } | null {
  const e = data.get(magRef);
  if (!e) return null;
  const parts = e.parts ?? [{ type: e.type, args: e.args }];
  const mwu = parts.find(p => p.type === 'LENGTH_MEASURE_WITH_UNIT' || p.type === 'MEASURE_WITH_UNIT');
  if (!mwu || mwu.args.length < 2) return null;
  const rawVal = mwu.args[0];
  let value: number | null = null;
  if (typeof rawVal === 'number') {
    value = rawVal;
  } else if (rawVal && typeof rawVal === 'object' && 'type' in rawVal && rawVal.type === 'LENGTH_MEASURE' && typeof rawVal.args[0] === 'number') {
    value = rawVal.args[0];
  }
  if (value === null || !Number.isFinite(value)) return null;
  const unitRef = refIdOf(mwu.args[1]);
  if (unitRef === null) return null;
  const unitInfo = resolveLengthUnitFactor(data, unitRef);
  if (!unitInfo) return null;
  return { value, unit: unitInfo.unit, valueMM: value * unitInfo.toMM };
}

function extractRealMeasure(v: StepValue | undefined): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (v && typeof v === 'object' && 'args' in v && typeof v.args[0] === 'number' && Number.isFinite(v.args[0])) {
    return v.args[0];
  }
  return null;
}

/**
 * Independently reads full ISO 10303-242 Semantic PMI (Datums, GD&T tolerances, Dimensional Sizes,
 * Material metadata, and Surface Colours) from parsed Part 21 entities with strict EXPRESS link tracing.
 */
export function readSemanticPmiFromData(
  data: Map<number, StepEntity>,
  sourceSchema: string | null,
  importedFaceByStepEntityId?: ReadonlyMap<number, string>,
): StepSemanticPmiReport {
  const datums: StepDatumRecord[] = [];
  const tolerances: StepGeometricToleranceRecord[] = [];
  const dimensions: StepDimensionPmiRecord[] = [];
  const invalidEntries: StepInvalidSemanticPmiEntry[] = [];

  // Map DATUM entityId -> label and DATUM -> DATUM_FEATURE via SHAPE_ASPECT_RELATIONSHIP
  const datumLabelByEntityId = new Map<number, string>();
  const datumFeatureByDatumId = new Map<number, number>();
  for (const entity of data.values()) {
    if (entity.type === 'SHAPE_ASPECT_RELATIONSHIP') {
      const relatingId = refIdOf(entity.args[2]);
      const relatedId = refIdOf(entity.args[3]);
      if (relatingId !== null && relatedId !== null) {
        const relating = data.get(relatingId);
        const related = data.get(relatedId);
        if (relating?.type === 'DATUM_FEATURE' && related?.type === 'DATUM') {
          datumFeatureByDatumId.set(relatedId, relatingId);
        } else if (relating?.type === 'DATUM' && related?.type === 'DATUM_FEATURE') {
          datumFeatureByDatumId.set(relatingId, relatedId);
        }
      }
    }
  }

  // 1. Parse DATUM records
  for (const [entityId, entity] of data) {
    if (entity.type !== 'DATUM') continue;
    const name = typeof entity.args[0] === 'string' ? entity.args[0] : '';
    const description = typeof entity.args[1] === 'string' ? entity.args[1] : '';
    const label = typeof entity.args[4] === 'string' ? entity.args[4] : name;
    datumLabelByEntityId.set(entityId, label);

    const dfId = datumFeatureByDatumId.get(entityId);
    if (dfId === undefined) {
      invalidEntries.push({
        entityId,
        entityType: 'DATUM',
        reason: `DATUM #${entityId} ("${label}") is not linked to a DATUM_FEATURE via SHAPE_ASPECT_RELATIONSHIP.`,
      });
      continue;
    }
    const faceEntityIds = collectFaceRefsForShapeAspect(data, dfId);
    if (faceEntityIds.length === 0) {
      invalidEntries.push({
        entityId,
        entityType: 'DATUM',
        reason: `DATUM #${entityId} ("${label}") DATUM_FEATURE #${dfId} is not linked to any ADVANCED_FACE.`,
      });
      continue;
    }
    const targetFaceNames = faceEntityIds.map(fid => {
      const f = data.get(fid);
      return typeof f?.args[0] === 'string' ? f.args[0] : '';
    });
    const importedFaceIds = importedFaceByStepEntityId
      ? faceEntityIds.map(fid => importedFaceByStepEntityId.get(fid)).filter((x): x is string => x !== undefined)
      : undefined;

    datums.push({
      entityId,
      label,
      name,
      description,
      datumFeatureEntityId: dfId,
      targetStepFaceEntityIds: faceEntityIds,
      targetFaceNames,
      ...(importedFaceIds ? { targetImportedFaceIds: importedFaceIds } : {}),
    });
  }

  // 2. Parse Geometric Tolerances (all supported STEP_GDT_KIND_BY_ENTITY kinds)
  for (const [entityId, entity] of data) {
    const parts = entity.parts ?? [{ type: entity.type, args: entity.args }];
    const gdtPart = parts.find(p => p.type in STEP_GDT_KIND_BY_ENTITY);
    if (!gdtPart) continue;
    const kind = STEP_GDT_KIND_BY_ENTITY[gdtPart.type];
    const gtBase = parts.find(p => p.type === 'GEOMETRIC_TOLERANCE');
    const args = gdtPart.args.length >= 4 ? gdtPart.args : (gtBase?.args ?? gdtPart.args);

    if (args.length < 4) {
      invalidEntries.push({
        entityId,
        entityType: gdtPart.type,
        reason: `${gdtPart.type} #${entityId} has fewer than 4 attributes.`,
      });
      continue;
    }
    const name = typeof args[0] === 'string' ? args[0] : '';
    const description = typeof args[1] === 'string' ? args[1] : '';
    const magRef = refIdOf(args[2]);
    const saRef = refIdOf(args[3]);
    if (magRef === null) {
      invalidEntries.push({ entityId, entityType: gdtPart.type, reason: `${gdtPart.type} #${entityId} missing magnitude reference.` });
      continue;
    }
    const measure = extractLengthMeasure(data, magRef);
    if (!measure) {
      invalidEntries.push({ entityId, entityType: gdtPart.type, reason: `${gdtPart.type} #${entityId} magnitude #${magRef} invalid.` });
      continue;
    }
    if (saRef === null) {
      invalidEntries.push({ entityId, entityType: gdtPart.type, reason: `${gdtPart.type} #${entityId} missing SHAPE_ASPECT reference.` });
      continue;
    }
    const sa = data.get(saRef);
    if (!sa || (sa.type !== 'SHAPE_ASPECT' && sa.type !== 'DATUM_FEATURE')) {
      invalidEntries.push({ entityId, entityType: gdtPart.type, reason: `${gdtPart.type} #${entityId} target #${saRef} is not a SHAPE_ASPECT.` });
      continue;
    }
    const faceEntityIds = collectFaceRefsForShapeAspect(data, saRef);
    if (faceEntityIds.length === 0) {
      invalidEntries.push({
        entityId,
        entityType: gdtPart.type,
        reason: `${gdtPart.type} #${entityId} SHAPE_ASPECT #${saRef} is not linked to any ADVANCED_FACE.`,
      });
      continue;
    }

    // Extract datum references (sorted by precedence)
    const datumRefs: { precedence: number; label: string }[] = [];
    const withDatum = parts.find(p => p.type === 'GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE');
    const rawDatumList = withDatum?.args[0];
    if (Array.isArray(rawDatumList)) {
      for (let i = 0; i < rawDatumList.length; i++) {
        const drefId = refIdOf(rawDatumList[i]);
        if (drefId === null) continue;
        const drefEnt = data.get(drefId);
        if (!drefEnt) continue;
        if (drefEnt.type === 'DATUM_REFERENCE') {
          const prec = typeof drefEnt.args[0] === 'number' ? drefEnt.args[0] : i + 1;
          const datumId = refIdOf(drefEnt.args[1]);
          const label = datumId !== null ? datumLabelByEntityId.get(datumId) : undefined;
          if (label) datumRefs.push({ precedence: prec, label });
        } else if (drefEnt.type === 'DATUM') {
          const label = datumLabelByEntityId.get(drefId);
          if (label) datumRefs.push({ precedence: i + 1, label });
        }
      }
    }
    datumRefs.sort((a, b) => a.precedence - b.precedence);

    // Extract modifiers (diameter zone, MMC/LMC)
    let diameterZone = false;
    const modPart = parts.find(p => p.type === 'GEOMETRIC_TOLERANCE_WITH_MODIFIERS');
    if (modPart && Array.isArray(modPart.args[0])) {
      for (const item of modPart.args[0]) {
        const en = enumOf(item);
        if (en === 'DIAMETER' || en === 'CYLINDRICAL_ZONE') diameterZone = true;
      }
    }

    let materialCondition: StepMaterialCondition = 'RFS';
    const mcPart = parts.find(p => p.type === 'MODIFIED_GEOMETRIC_TOLERANCE');
    if (mcPart) {
      const mcEnum = enumOf(mcPart.args[0]);
      if (mcEnum === 'MAXIMUM_MATERIAL_CONDITION') materialCondition = 'MMC';
      else if (mcEnum === 'LEAST_MATERIAL_CONDITION') materialCondition = 'LMC';
    }

    const targetFaceNames = faceEntityIds.map(fid => {
      const f = data.get(fid);
      return typeof f?.args[0] === 'string' ? f.args[0] : '';
    });
    const importedFaceIds = importedFaceByStepEntityId
      ? faceEntityIds.map(fid => importedFaceByStepEntityId.get(fid)).filter((x): x is string => x !== undefined)
      : undefined;

    tolerances.push({
      entityId,
      kind,
      stepEntityType: gdtPart.type,
      name,
      description,
      value: measure.value,
      unit: measure.unit,
      toleranceMM: measure.toleranceMM,
      diameterZone,
      materialCondition,
      datumRefs: datumRefs.map(d => d.label),
      shapeAspectEntityId: saRef,
      shapeAspectName: typeof sa.args[0] === 'string' ? sa.args[0] : '',
      targetStepFaceEntityIds: faceEntityIds,
      targetFaceNames,
      ...(importedFaceIds ? { targetImportedFaceIds: importedFaceIds } : {}),
    });
  }

  // 3. Parse DIMENSIONAL_SIZE + DIMENSIONAL_CHARACTERISTIC_REPRESENTATION + PLUS_MINUS_TOLERANCE
  const repByDimSizeId = new Map<number, number>();
  const tolValByDimSizeId = new Map<number, number>();
  for (const entity of data.values()) {
    if (entity.type === 'DIMENSIONAL_CHARACTERISTIC_REPRESENTATION') {
      const dsId = refIdOf(entity.args[0]);
      const repId = refIdOf(entity.args[1]);
      if (dsId !== null && repId !== null) repByDimSizeId.set(dsId, repId);
    } else if (entity.type === 'PLUS_MINUS_TOLERANCE') {
      const tvId = refIdOf(entity.args[0]);
      const dsId = refIdOf(entity.args[1]);
      if (tvId !== null && dsId !== null) tolValByDimSizeId.set(dsId, tvId);
    }
  }

  for (const [entityId, entity] of data) {
    if (entity.type !== 'DIMENSIONAL_SIZE') continue;
    const saRef = refIdOf(entity.args[0]);
    const name = typeof entity.args[1] === 'string' ? entity.args[1] : '';
    if (saRef === null) {
      invalidEntries.push({ entityId, entityType: 'DIMENSIONAL_SIZE', reason: `DIMENSIONAL_SIZE #${entityId} missing SHAPE_ASPECT.` });
      continue;
    }
    const sa = data.get(saRef);
    const faceEntityIds = collectFaceRefsForShapeAspect(data, saRef);
    if (!sa || faceEntityIds.length === 0) {
      invalidEntries.push({
        entityId,
        entityType: 'DIMENSIONAL_SIZE',
        reason: `DIMENSIONAL_SIZE #${entityId} SHAPE_ASPECT #${saRef} is not linked to any ADVANCED_FACE.`,
      });
      continue;
    }

    const repId = repByDimSizeId.get(entityId);
    const repEnt = repId !== undefined ? data.get(repId) : undefined;
    const repArg = repEnt?.args[1];
    const repItems = Array.isArray(repArg) ? repArg : [];

    let nominalMeasure: { value: number; unit: 'mm' | 'cm' | 'm' | 'in'; toleranceMM: number } | null = null;
    let kind: StepDimensionKind = 'linear';
    let description = '';

    const saDesc = typeof sa.args[1] === 'string' ? sa.args[1].toLowerCase() : '';
    if (saDesc === 'diameter' || saDesc === 'radius' || saDesc === 'linear') {
      kind = saDesc;
    }

    for (const itemVal of repItems) {
      const itemId = refIdOf(itemVal);
      if (itemId === null) continue;
      const itemEnt = data.get(itemId);
      if (!itemEnt) continue;
      if (itemEnt.type === 'DESCRIPTIVE_REPRESENTATION_ITEM' && itemEnt.args[0] === 'description' && typeof itemEnt.args[1] === 'string') {
        description = itemEnt.args[1];
      }
      const m = extractLengthMeasure(data, itemId);
      if (m) {
        nominalMeasure = m;
        const itemParts = itemEnt.parts ?? [{ type: itemEnt.type, args: itemEnt.args }];
        const ri = itemParts.find(p => p.type === 'REPRESENTATION_ITEM');
        const riName = typeof ri?.args[0] === 'string' ? ri.args[0].toLowerCase() : '';
        if (riName === 'diameter' || riName === 'radius' || riName === 'linear') {
          kind = riName;
        }
      }
    }

    if (!nominalMeasure) {
      invalidEntries.push({
        entityId,
        entityType: 'DIMENSIONAL_SIZE',
        reason: `DIMENSIONAL_SIZE #${entityId} ("${name}") has no valid SHAPE_DIMENSION_REPRESENTATION nominal measure.`,
      });
      continue;
    }

    let plusToleranceMM: number | undefined;
    let minusToleranceMM: number | undefined;
    const tvId = tolValByDimSizeId.get(entityId);
    const tvEnt = tvId !== undefined ? data.get(tvId) : undefined;
    if (tvEnt?.type === 'TOLERANCE_VALUE') {
      const lowRef = refIdOf(tvEnt.args[0]);
      const highRef = refIdOf(tvEnt.args[1]);
      const lowM = lowRef !== null ? extractSignedLengthMeasure(data, lowRef) : null;
      const highM = highRef !== null ? extractSignedLengthMeasure(data, highRef) : null;
      if (highM) plusToleranceMM = highM.valueMM;
      if (lowM) minusToleranceMM = lowM.valueMM;
    }

    const targetFaceNames = faceEntityIds.map(fid => {
      const f = data.get(fid);
      return typeof f?.args[0] === 'string' ? f.args[0] : '';
    });
    const importedFaceIds = importedFaceByStepEntityId
      ? faceEntityIds.map(fid => importedFaceByStepEntityId.get(fid)).filter((x): x is string => x !== undefined)
      : undefined;

    dimensions.push({
      entityId,
      kind,
      name,
      description,
      nominalMM: nominalMeasure.toleranceMM,
      unit: nominalMeasure.unit,
      ...(plusToleranceMM !== undefined ? { plusToleranceMM } : {}),
      ...(minusToleranceMM !== undefined ? { minusToleranceMM } : {}),
      shapeAspectEntityId: saRef,
      targetStepFaceEntityIds: faceEntityIds,
      targetFaceNames,
      ...(importedFaceIds ? { targetImportedFaceIds: importedFaceIds } : {}),
    });
  }

  // 4. Parse MATERIAL_DESIGNATION + PROPERTY_DEFINITION_REPRESENTATION
  let material: StepMaterialRecord | null = null;
  for (const [entityId, entity] of data) {
    if (entity.type !== 'MATERIAL_DESIGNATION') continue;
    const matName = typeof entity.args[0] === 'string' ? entity.args[0] : '';
    if (!matName) continue;
    let specification: string | undefined;
    let densityKgPerM3: number | undefined;
    let yieldStrengthMPa: number | undefined;
    let youngsModulusMPa: number | undefined;

    for (const pdr of data.values()) {
      if (pdr.type !== 'PROPERTY_DEFINITION_REPRESENTATION') continue;
      const pdId = refIdOf(pdr.args[0]);
      const repId = refIdOf(pdr.args[1]);
      if (pdId === null || repId === null) continue;
      const pdEnt = data.get(pdId);
      const repEnt = data.get(repId);
      if (pdEnt?.type !== 'PROPERTY_DEFINITION' || pdEnt.args[0] !== 'material property') continue;
      if (typeof pdEnt.args[1] === 'string' && pdEnt.args[1]) specification = pdEnt.args[1];
      if (!repEnt || !Array.isArray(repEnt.args[1])) continue;
      for (const itemVal of repEnt.args[1]) {
        const itemId = refIdOf(itemVal);
        if (itemId === null) continue;
        const itemEnt = data.get(itemId);
        if (!itemEnt) continue;
        const key = typeof itemEnt.args[0] === 'string' ? itemEnt.args[0] : '';
        if (itemEnt.type === 'DESCRIPTIVE_REPRESENTATION_ITEM' && key === 'specification' && typeof itemEnt.args[1] === 'string') {
          specification = itemEnt.args[1];
        } else if (itemEnt.type === 'VALUE_REPRESENTATION_ITEM') {
          const val = extractRealMeasure(itemEnt.args[1]);
          if (val !== null) {
            if (key === 'density_kg_m3') densityKgPerM3 = val;
            else if (key === 'yield_strength_mpa') yieldStrengthMPa = val;
            else if (key === 'youngs_modulus_mpa') youngsModulusMPa = val;
          }
        }
      }
    }

    material = {
      entityId,
      name: matName,
      ...(specification ? { specification } : {}),
      ...(densityKgPerM3 !== undefined ? { densityKgPerM3 } : {}),
      ...(yieldStrengthMPa !== undefined ? { yieldStrengthMPa } : {}),
      ...(youngsModulusMPa !== undefined ? { youngsModulusMPa } : {}),
    };
    break;
  }

  // 5. Parse Cosmetic Thread PMI (PROPERTY_DEFINITION('cosmetic_thread', ...) -> SHAPE_ASPECT -> ADVANCED_FACE)
  const threads: StepThreadPmiRecord[] = [];
  for (const [pdrId, pdr] of data) {
    if (pdr.type !== 'PROPERTY_DEFINITION_REPRESENTATION') continue;
    const pdId = refIdOf(pdr.args[0]);
    const repId = refIdOf(pdr.args[1]);
    if (pdId === null || repId === null) continue;
    const pdEnt = data.get(pdId);
    const repEnt = data.get(repId);
    if (pdEnt?.type !== 'PROPERTY_DEFINITION' || pdEnt.args[0] !== 'cosmetic_thread') continue;
    const saRef = refIdOf(pdEnt.args[2]);
    if (saRef === null) {
      invalidEntries.push({ entityId: pdrId, entityType: 'PROPERTY_DEFINITION', reason: `cosmetic_thread #${pdId} missing SHAPE_ASPECT reference.` });
      continue;
    }
    const faceEntityIds = collectFaceRefsForShapeAspect(data, saRef);
    if (faceEntityIds.length === 0) {
      invalidEntries.push({ entityId: pdId, entityType: 'PROPERTY_DEFINITION', reason: `cosmetic_thread #${pdId} SHAPE_ASPECT #${saRef} is not linked to any ADVANCED_FACE.` });
      continue;
    }
    let designation = typeof pdEnt.args[1] === 'string' ? pdEnt.args[1] : '';
    let standard: ThreadStandardSeries | undefined;
    let toleranceClass: string | undefined;
    let internal = true;
    let hand: ThreadHand = 'right';
    let fullLength: boolean | undefined;
    let majorDiameterMM: number | undefined;
    let pitchMM: number | undefined;
    let minorDiameterMM: number | undefined;
    let effectiveDepthMM: number | undefined;
    let startOffsetMM: number | undefined;

    if (repEnt && Array.isArray(repEnt.args[1])) {
      for (const itemVal of repEnt.args[1]) {
        const itemId = refIdOf(itemVal);
        if (itemId === null) continue;
        const itemEnt = data.get(itemId);
        if (!itemEnt) continue;
        const key = typeof itemEnt.args[0] === 'string' ? itemEnt.args[0] : '';
        if (itemEnt.type === 'DESCRIPTIVE_REPRESENTATION_ITEM' && typeof itemEnt.args[1] === 'string') {
          const sv = itemEnt.args[1];
          if (key === 'designation') designation = sv;
          else if (key === 'standard') standard = sv as ThreadStandardSeries;
          else if (key === 'tolerance_class') toleranceClass = sv;
          else if (key === 'thread_side') internal = sv !== 'external';
          else if (key === 'hand') hand = sv === 'left' ? 'left' : 'right';
          else if (key === 'full_length') fullLength = sv === 'true';
        } else if (itemEnt.type === 'VALUE_REPRESENTATION_ITEM') {
          const val = extractRealMeasure(itemEnt.args[1]);
          if (val !== null) {
            if (key === 'major_diameter_mm') majorDiameterMM = val;
            else if (key === 'pitch_mm') pitchMM = val;
            else if (key === 'minor_diameter_mm') minorDiameterMM = val;
            else if (key === 'effective_depth_mm') effectiveDepthMM = val;
            else if (key === 'start_offset_mm') startOffsetMM = val;
          }
        }
      }
    }
    if (!designation || majorDiameterMM === undefined || pitchMM === undefined || effectiveDepthMM === undefined) {
      invalidEntries.push({ entityId: pdId, entityType: 'PROPERTY_DEFINITION', reason: `cosmetic_thread #${pdId} missing required designation/majorDiameterMM/pitchMM/effectiveDepthMM attributes.` });
      continue;
    }
    const targetFaceNames = faceEntityIds.map(fid => {
      const f = data.get(fid);
      return typeof f?.args[0] === 'string' ? f.args[0] : '';
    });
    const importedFaceIds = importedFaceByStepEntityId
      ? faceEntityIds.map(fid => importedFaceByStepEntityId.get(fid)).filter((x): x is string => x !== undefined)
      : undefined;
    threads.push({
      entityId: pdId,
      designation,
      ...(standard ? { standard } : {}),
      majorDiameterMM,
      pitchMM,
      ...(minorDiameterMM !== undefined ? { minorDiameterMM } : {}),
      effectiveDepthMM,
      ...(startOffsetMM !== undefined ? { startOffsetMM } : {}),
      ...(fullLength !== undefined ? { fullLength } : {}),
      internal,
      hand,
      ...(toleranceClass ? { toleranceClass } : {}),
      shapeAspectEntityId: saRef,
      targetStepFaceEntityIds: faceEntityIds,
      targetFaceNames,
      ...(importedFaceIds ? { targetImportedFaceIds: importedFaceIds } : {}),
    });
  }

  // 5b. Parse Manufacturing Callout PMI (PROPERTY_DEFINITION('manufacturing_callout', ...) -> SHAPE_ASPECT -> ADVANCED_FACE)
  const manufacturingCallouts: StepManufacturingCalloutRecord[] = [];
  for (const [pdrId, pdr] of data) {
    if (pdr.type !== 'PROPERTY_DEFINITION_REPRESENTATION') continue;
    const pdId = refIdOf(pdr.args[0]);
    const repId = refIdOf(pdr.args[1]);
    if (pdId === null || repId === null) continue;
    const pdEnt = data.get(pdId);
    const repEnt = data.get(repId);
    if (pdEnt?.type !== 'PROPERTY_DEFINITION' || pdEnt.args[0] !== 'manufacturing_callout') continue;
    const saRef = refIdOf(pdEnt.args[2]);
    if (saRef === null) {
      invalidEntries.push({ entityId: pdrId, entityType: 'PROPERTY_DEFINITION', reason: `manufacturing_callout #${pdId} missing SHAPE_ASPECT reference.` });
      continue;
    }
    const faceEntityIds = collectFaceRefsForShapeAspect(data, saRef);
    if (faceEntityIds.length === 0) {
      invalidEntries.push({ entityId: pdId, entityType: 'PROPERTY_DEFINITION', reason: `manufacturing_callout #${pdId} SHAPE_ASPECT #${saRef} is not linked to any ADVANCED_FACE.` });
      continue;
    }
    let kind: StepManufacturingCalloutKind = 'process-note';
    let label = typeof pdEnt.args[1] === 'string' ? pdEnt.args[1] : '';
    let setupMode: 'fdm' | 'laser' | 'cnc' | 'weld' | undefined;
    let note: string | undefined;
    let raUm: number | undefined;
    let rzUm: number | undefined;
    let machiningRequired: boolean | undefined;
    let kerfMM: number | undefined;
    let kerfSide: 'outside' | 'inside' | 'center' | undefined;
    let fitClass: string | undefined;
    let nominalMM: number | undefined;
    let plusToleranceMM: number | undefined;
    let minusToleranceMM: number | undefined;
    let threadDesignation: string | undefined;
    let draftAngleDeg: number | undefined;

    const validCalloutKinds = new Set<StepManufacturingCalloutKind>([
      'surface-roughness',
      'kerf',
      'fit-tolerance',
      'thread-note',
      'draft-note',
      'weld-note',
      'process-note',
    ]);
    const validSetupModes = new Set<'fdm' | 'laser' | 'cnc' | 'weld'>(['fdm', 'laser', 'cnc', 'weld']);
    const validKerfSides = new Set<'outside' | 'inside' | 'center'>(['outside', 'inside', 'center']);
    let hasInvalidEnum = false;

    if (repEnt && Array.isArray(repEnt.args[1])) {
      for (const itemVal of repEnt.args[1]) {
        const itemId = refIdOf(itemVal);
        if (itemId === null) continue;
        const itemEnt = data.get(itemId);
        if (!itemEnt) continue;
        const key = typeof itemEnt.args[0] === 'string' ? itemEnt.args[0] : '';
        if (itemEnt.type === 'DESCRIPTIVE_REPRESENTATION_ITEM' && typeof itemEnt.args[1] === 'string') {
          const sv = itemEnt.args[1];
          if (key === 'callout_kind') {
            if (validCalloutKinds.has(sv as StepManufacturingCalloutKind)) {
              kind = sv as StepManufacturingCalloutKind;
            } else {
              invalidEntries.push({ entityId: pdId, entityType: 'PROPERTY_DEFINITION', reason: `manufacturing_callout #${pdId} has unsupported callout_kind "${sv}".` });
              hasInvalidEnum = true;
            }
          } else if (key === 'label') {
            label = sv;
          } else if (key === 'setup_mode') {
            if (validSetupModes.has(sv as 'fdm' | 'laser' | 'cnc' | 'weld')) {
              setupMode = sv as 'fdm' | 'laser' | 'cnc' | 'weld';
            } else {
              invalidEntries.push({ entityId: pdId, entityType: 'PROPERTY_DEFINITION', reason: `manufacturing_callout #${pdId} has unsupported setup_mode "${sv}".` });
              hasInvalidEnum = true;
            }
          } else if (key === 'note') {
            note = sv;
          } else if (key === 'machining_required') {
            machiningRequired = sv === 'true';
          } else if (key === 'kerf_side') {
            if (validKerfSides.has(sv as 'outside' | 'inside' | 'center')) {
              kerfSide = sv as 'outside' | 'inside' | 'center';
            } else {
              invalidEntries.push({ entityId: pdId, entityType: 'PROPERTY_DEFINITION', reason: `manufacturing_callout #${pdId} has unsupported kerf_side "${sv}".` });
              hasInvalidEnum = true;
            }
          } else if (key === 'fit_class') {
            fitClass = sv;
          } else if (key === 'thread_designation') {
            threadDesignation = sv;
          }
        } else if (itemEnt.type === 'VALUE_REPRESENTATION_ITEM') {
          const val = extractRealMeasure(itemEnt.args[1]);
          if (val !== null) {
            if (key === 'ra_um') raUm = val;
            else if (key === 'rz_um') rzUm = val;
            else if (key === 'kerf_mm') kerfMM = val;
            else if (key === 'nominal_mm') nominalMM = val;
            else if (key === 'plus_tolerance_mm') plusToleranceMM = val;
            else if (key === 'minus_tolerance_mm') minusToleranceMM = val;
            else if (key === 'draft_angle_deg') draftAngleDeg = val;
          }
        }
      }
    }
    if (hasInvalidEnum) continue;
    if (!label) {
      invalidEntries.push({ entityId: pdId, entityType: 'PROPERTY_DEFINITION', reason: `manufacturing_callout #${pdId} missing label.` });
      continue;
    }
    const targetFaceNames = faceEntityIds.map(fid => {
      const f = data.get(fid);
      return typeof f?.args[0] === 'string' ? f.args[0] : '';
    });
    const importedFaceIds = importedFaceByStepEntityId
      ? faceEntityIds.map(fid => importedFaceByStepEntityId.get(fid)).filter((x): x is string => x !== undefined)
      : undefined;
    manufacturingCallouts.push({
      entityId: pdId,
      kind,
      label,
      ...(setupMode ? { setupMode } : {}),
      ...(note ? { note } : {}),
      ...(raUm !== undefined ? { raUm } : {}),
      ...(rzUm !== undefined ? { rzUm } : {}),
      ...(machiningRequired !== undefined ? { machiningRequired } : {}),
      ...(kerfMM !== undefined ? { kerfMM } : {}),
      ...(kerfSide ? { kerfSide } : {}),
      ...(fitClass ? { fitClass } : {}),
      ...(nominalMM !== undefined ? { nominalMM } : {}),
      ...(plusToleranceMM !== undefined ? { plusToleranceMM } : {}),
      ...(minusToleranceMM !== undefined ? { minusToleranceMM } : {}),
      ...(threadDesignation ? { threadDesignation } : {}),
      ...(draftAngleDeg !== undefined ? { draftAngleDeg } : {}),
      shapeAspectEntityId: saRef,
      targetStepFaceEntityIds: faceEntityIds,
      targetFaceNames,
      ...(importedFaceIds ? { targetImportedFaceIds: importedFaceIds } : {}),
    });
  }

  // 6. Resolve face & body colours
  const rawColours = readSurfaceColours(data);
  const faceColors: Record<string, string> = {};
  const bodyColors: string[] = [];
  for (const [targetId, hex] of rawColours) {
    const targetEnt = data.get(targetId);
    if (!targetEnt) continue;
    if (targetEnt.type === 'ADVANCED_FACE' || targetEnt.type === 'FACE_SURFACE') {
      const faceName = typeof targetEnt.args[0] === 'string' && targetEnt.args[0] ? targetEnt.args[0] : `#${targetId}`;
      faceColors[faceName] = hex;
    } else if (
      targetEnt.type === 'MANIFOLD_SOLID_BREP' ||
      targetEnt.type === 'BREP_WITH_VOIDS' ||
      targetEnt.type === 'SHELL_BASED_SURFACE_MODEL'
    ) {
      if (!bodyColors.includes(hex)) bodyColors.push(hex);
    }
  }

  return {
    schema: sourceSchema,
    isAp242: !!sourceSchema && /AP242/i.test(sourceSchema),
    datums,
    tolerances,
    dimensions,
    threads,
    ...(manufacturingCallouts.length > 0 ? { manufacturingCallouts } : {}),
    material,
    faceColors,
    bodyColors,
    invalidEntries,
  };
}

/**
 * Independently verifies full AP242 semantic PMI (datums, GD&T tolerances, dimensional sizes,
 * material metadata, and face colors) against expected bindings. Fails closed on any mismatch or broken link.
 */
export function verifyAp242SemanticPmiBindings(
  report: StepSemanticPmiReport,
  expected: ExpectedSemanticPmiVerification,
  options: { readonly toleranceEpsMM?: number } = {},
): Ap242SemanticPmiVerificationResult {
  const mismatches: string[] = [];
  const eps = options.toleranceEpsMM ?? 1e-9;

  if (!report.isAp242) {
    mismatches.push(`Expected AP242 FILE_SCHEMA, got "${report.schema ?? '(none)'}".`);
  }
  for (const inv of report.invalidEntries) {
    mismatches.push(inv.reason);
  }

  for (const expD of expected.datums ?? []) {
    const found = report.datums.find(
      d => d.label === expD.label.toUpperCase() && d.targetFaceNames.includes(expD.targetFaceName),
    );
    if (!found) {
      mismatches.push(`Missing datum "${expD.label}" bound to face "${expD.targetFaceName}".`);
    }
  }

  for (const expT of expected.tolerances ?? []) {
    const expRefs = (expT.datumRefs ?? []).map(r => r.toUpperCase());
    const found = report.tolerances.find(t => {
      if (t.kind !== expT.kind) return false;
      if (!t.targetFaceNames.includes(expT.targetFaceName)) return false;
      if (Math.abs(t.toleranceMM - expT.toleranceMM) > eps) return false;
      if (expT.diameterZone !== undefined && t.diameterZone !== expT.diameterZone) return false;
      if (expT.materialCondition !== undefined && t.materialCondition !== expT.materialCondition) return false;
      if (expT.name !== undefined && t.name !== expT.name) return false;
      if (expT.datumRefs !== undefined) {
        if (t.datumRefs.length !== expRefs.length) return false;
        for (let i = 0; i < expRefs.length; i++) {
          if (t.datumRefs[i] !== expRefs[i]) return false;
        }
      }
      return true;
    });
    if (!found) {
      mismatches.push(
        `Missing ${expT.kind} tolerance (${expT.toleranceMM} mm${expRefs.length ? ` | ${expRefs.join(' | ')}` : ''}) on face "${expT.targetFaceName}".`,
      );
    }
  }

  for (const expDim of expected.dimensions ?? []) {
    const found = report.dimensions.find(d => {
      if (d.kind !== expDim.kind) return false;
      if (!d.targetFaceNames.includes(expDim.targetFaceName)) return false;
      if (Math.abs(d.nominalMM - expDim.nominalMM) > eps) return false;
      if (expDim.plusToleranceMM !== undefined && Math.abs((d.plusToleranceMM ?? NaN) - expDim.plusToleranceMM) > eps) return false;
      if (expDim.minusToleranceMM !== undefined && Math.abs((d.minusToleranceMM ?? NaN) - expDim.minusToleranceMM) > eps) return false;
      if (expDim.name !== undefined && d.name !== expDim.name) return false;
      return true;
    });
    if (!found) {
      mismatches.push(`Missing ${expDim.kind} dimension (${expDim.nominalMM} mm) on face "${expDim.targetFaceName}".`);
    }
  }

  for (const expTh of expected.threads ?? []) {
    const found = report.threads.find(t => {
      const faceMatches = t.targetFaceNames.some(fn => fn === expTh.targetFaceName || fn.split('#')[0] === expTh.targetFaceName);
      if (!faceMatches) return false;
      if (t.designation !== expTh.designation) return false;
      if (expTh.effectiveDepthMM !== undefined && Math.abs(t.effectiveDepthMM - expTh.effectiveDepthMM) > Math.max(eps, 1e-4)) return false;
      if (expTh.internal !== undefined && t.internal !== expTh.internal) return false;
      if (expTh.hand !== undefined && t.hand !== expTh.hand) return false;
      return true;
    });
    if (!found) {
      mismatches.push(
        `Missing cosmetic thread "${expTh.designation}"${expTh.effectiveDepthMM !== undefined ? ` (depth ${expTh.effectiveDepthMM} mm)` : ''} on face "${expTh.targetFaceName}".`,
      );
    }
  }

  for (const expMc of expected.manufacturingCallouts ?? []) {
    const found = (report.manufacturingCallouts ?? []).find(mc => {
      const faceMatches = mc.targetFaceNames.some(fn => fn === expMc.targetFaceName || fn.split('#')[0] === expMc.targetFaceName);
      if (!faceMatches) return false;
      if (mc.kind !== expMc.kind) return false;
      if (expMc.label !== undefined && mc.label !== expMc.label) return false;
      if (expMc.raUm !== undefined && (mc.raUm === undefined || Math.abs(mc.raUm - expMc.raUm) > Math.max(eps, 1e-4))) return false;
      if (expMc.kerfMM !== undefined && (mc.kerfMM === undefined || Math.abs(mc.kerfMM - expMc.kerfMM) > Math.max(eps, 1e-4))) return false;
      if (expMc.fitClass !== undefined && mc.fitClass !== expMc.fitClass) return false;
      return true;
    });
    if (!found) {
      mismatches.push(
        `Missing manufacturing callout (${expMc.kind}${expMc.label ? ` "${expMc.label}"` : ''}) on face "${expMc.targetFaceName}".`,
      );
    }
  }

  if (expected.materialName !== undefined) {
    if (!report.material || report.material.name !== expected.materialName) {
      mismatches.push(`Expected material "${expected.materialName}", got "${report.material?.name ?? '(none)'}".`);
    }
  }
  if (expected.materialDensityKgPerM3 !== undefined) {
    const actual = report.material?.densityKgPerM3;
    if (actual === undefined || Math.abs(actual - expected.materialDensityKgPerM3) > 1e-6) {
      mismatches.push(`Expected material density ${expected.materialDensityKgPerM3} kg/m^3, got ${actual ?? '(none)'}.`);
    }
  }

  for (const [faceName, expHex] of Object.entries(expected.faceColors ?? {})) {
    const actual = report.faceColors[faceName];
    if (!actual || actual.toLowerCase() !== expHex.toLowerCase()) {
      mismatches.push(`Expected face "${faceName}" color ${expHex}, got ${actual ?? '(none)'}.`);
    }
  }

  return {
    verified: mismatches.length === 0,
    report,
    mismatches,
  };
}
