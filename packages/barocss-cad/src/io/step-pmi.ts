// ISO 10303-242 (AP242) semantic Flatness PMI writer, Part 21 / EXPRESS reader, and independent face-binding verifier (#1672, #806).
// Scope: FLATNESS_TOLERANCE bound to exact ADVANCED_FACE entities via SHAPE_ASPECT + GEOMETRIC_ITEM_SPECIFIC_USAGE
// + LENGTH_MEASURE_WITH_UNIT (or MEASURE_WITH_UNIT). Unsupported PMI types and malformed chains are reported explicitly.
import { BrepError } from '../brep/brep-core.js';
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

const UNSUPPORTED_PMI_TYPES = new Set([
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
