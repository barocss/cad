/**
 * External fit-case schema, validation, window DFM evaluation, and reference-solid interface.
 *
 * Policy: The CAD engine keeps no built-in fastener/fit lookup tables. Callers must load
 * explicit, source-attributed fit-case rows (for example from a user dataset or the
 * non-built-in sample rows in `createExampleFitCaseDataset`).
 */

export const FIT_CASE_SCHEMA = 'barocss-fit-case-dataset' as const;
export const FIT_CASE_VERSION = 1 as const;
export const BUILT_IN_FIT_TABLE_POLICY = 'none' as const;

export type FitType = 'clearance' | 'interference' | 'press' | 'position' | 'transition';

export interface FitWindowMm {
  readonly minMm: number;
  readonly maxMm: number;
}

export interface FitReferenceSolidSpec {
  readonly kind: 'bearing' | 'nut' | 'insert' | 'extrusion_profile' | 'fastener';
  readonly outerDiameterMm?: number;
  readonly innerDiameterMm?: number;
  readonly heightMm?: number;
  readonly widthMm?: number;
}

export interface FitCaseEntry {
  readonly id: string;
  readonly family: string;
  /** Mandatory provenance string (standard edition, datasheet, or empirical test ref). */
  readonly source: string;
  readonly nominalMm: number;
  readonly window: FitWindowMm;
  readonly fitType: FitType;
  readonly referenceDims: Readonly<Record<string, number>>;
  readonly referenceSolid?: FitReferenceSolidSpec;
}

export interface FitCaseDataset {
  readonly schema: typeof FIT_CASE_SCHEMA;
  readonly version: typeof FIT_CASE_VERSION;
  readonly builtInTable: false;
  readonly entries: readonly FitCaseEntry[];
}

export interface FitCaseValidationError {
  readonly index: number;
  readonly id?: string;
  readonly code:
    | 'MISSING_ID'
    | 'DUPLICATE_ID'
    | 'MISSING_FAMILY'
    | 'MISSING_SOURCE'
    | 'INVALID_NOMINAL'
    | 'INVALID_WINDOW'
    | 'INVALID_FIT_TYPE'
    | 'INVALID_REFERENCE_DIMS';
  readonly message: string;
}

export interface FitCaseValidationResult {
  readonly ok: boolean;
  readonly errors: readonly FitCaseValidationError[];
}

export interface FitMeasurement {
  readonly featureId: string;
  readonly fitCaseId: string;
  readonly measuredMm: number;
}

export interface FitCheckFinding {
  readonly featureId: string;
  readonly fitCaseId: string;
  readonly family: string;
  readonly fitType: FitType;
  readonly measuredMm: number;
  readonly window: FitWindowMm;
  readonly targetMidpointMm: number;
  readonly deviationMm: number;
  readonly withinWindow: boolean;
  readonly source: string;
}

export interface FitDfmReport {
  readonly ok: boolean;
  readonly builtInTablePolicy: typeof BUILT_IN_FIT_TABLE_POLICY;
  readonly fastenerFamilyCount: number;
  readonly checkedCount: number;
  readonly outOfWindowCount: number;
  readonly missingCaseIds: readonly string[];
  readonly findings: readonly FitCheckFinding[];
}

export interface ReferenceSolidGenerator {
  generate(spec: FitReferenceSolidSpec, fitCaseId: string): {
    readonly ok: boolean;
    readonly fitCaseId: string;
    readonly kind: FitReferenceSolidSpec['kind'];
    readonly boundingBoxMm: readonly [number, number, number];
  };
}

const VALID_FIT_TYPES = new Set<FitType>([
  'clearance',
  'interference',
  'press',
  'position',
  'transition',
]);

/** Return the midpoint design target inside a fit window. */
export function fitWindowMidpointMm(window: FitWindowMm): number {
  return (window.minMm + window.maxMm) / 2;
}

/** Validate a user-loaded list of fit-case entries, refusing entries without provenance. */
export function validateFitCases(entries: readonly FitCaseEntry[]): FitCaseValidationResult {
  const errors: FitCaseValidationError[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry || typeof entry.id !== 'string' || !entry.id.trim()) {
      errors.push({ index: i, code: 'MISSING_ID', message: 'Fit-case entry requires a non-empty id.' });
      continue;
    }
    if (seen.has(entry.id)) {
      errors.push({ index: i, id: entry.id, code: 'DUPLICATE_ID', message: `Duplicate fit-case id "${entry.id}".` });
    } else {
      seen.add(entry.id);
    }

    if (typeof entry.family !== 'string' || !entry.family.trim()) {
      errors.push({ index: i, id: entry.id, code: 'MISSING_FAMILY', message: `Fit-case "${entry.id}" requires a non-empty family.` });
    }
    if (typeof entry.source !== 'string' || !entry.source.trim()) {
      errors.push({
        index: i,
        id: entry.id,
        code: 'MISSING_SOURCE',
        message: `Fit-case "${entry.id}" is missing mandatory source provenance.`,
      });
    }
    if (typeof entry.nominalMm !== 'number' || !Number.isFinite(entry.nominalMm) || entry.nominalMm <= 0) {
      errors.push({
        index: i,
        id: entry.id,
        code: 'INVALID_NOMINAL',
        message: `Fit-case "${entry.id}" requires a positive finite nominalMm.`,
      });
    }
    if (
      !entry.window ||
      typeof entry.window.minMm !== 'number' ||
      typeof entry.window.maxMm !== 'number' ||
      !Number.isFinite(entry.window.minMm) ||
      !Number.isFinite(entry.window.maxMm) ||
      entry.window.minMm > entry.window.maxMm
    ) {
      errors.push({
        index: i,
        id: entry.id,
        code: 'INVALID_WINDOW',
        message: `Fit-case "${entry.id}" requires a finite window with minMm <= maxMm.`,
      });
    }
    if (!VALID_FIT_TYPES.has(entry.fitType)) {
      errors.push({
        index: i,
        id: entry.id,
        code: 'INVALID_FIT_TYPE',
        message: `Fit-case "${entry.id}" has unsupported fitType "${String(entry.fitType)}".`,
      });
    }
    if (
      !entry.referenceDims ||
      typeof entry.referenceDims !== 'object' ||
      Object.values(entry.referenceDims).some(v => typeof v !== 'number' || !Number.isFinite(v) || v <= 0)
    ) {
      errors.push({
        index: i,
        id: entry.id,
        code: 'INVALID_REFERENCE_DIMS',
        message: `Fit-case "${entry.id}" referenceDims must contain positive finite numbers.`,
      });
    }
  }

  return { ok: errors.length === 0, errors };
}

/** Load and validate a fit-case dataset, throwing if any entry lacks valid schema or source. */
export function loadFitCaseDataset(entries: readonly FitCaseEntry[]): FitCaseDataset {
  const validation = validateFitCases(entries);
  if (!validation.ok) {
    const details = validation.errors.map(e => `[${e.code}] ${e.message}`).join(' ');
    throw new Error(`Invalid fit-case dataset: ${details}`);
  }
  return {
    schema: FIT_CASE_SCHEMA,
    version: FIT_CASE_VERSION,
    builtInTable: false,
    entries: entries.map(e => ({ ...e })),
  };
}

/** Evaluate measured feature dimensions against loaded fit-case windows for DFM reporting. */
export function evaluateFitDfmReport(
  dataset: FitCaseDataset,
  measurements: readonly FitMeasurement[],
): FitDfmReport {
  const byId = new Map(dataset.entries.map(e => [e.id, e]));
  const findings: FitCheckFinding[] = [];
  const missingCaseIds: string[] = [];
  const families = new Set<string>();
  let outOfWindowCount = 0;

  for (const m of measurements) {
    const entry = byId.get(m.fitCaseId);
    if (!entry) {
      missingCaseIds.push(m.fitCaseId);
      continue;
    }
    families.add(entry.family);
    const withinWindow = m.measuredMm >= entry.window.minMm && m.measuredMm <= entry.window.maxMm;
    const targetMidpointMm = fitWindowMidpointMm(entry.window);
    const deviationMm = m.measuredMm - targetMidpointMm;
    if (!withinWindow) outOfWindowCount += 1;

    findings.push({
      featureId: m.featureId,
      fitCaseId: entry.id,
      family: entry.family,
      fitType: entry.fitType,
      measuredMm: m.measuredMm,
      window: entry.window,
      targetMidpointMm,
      deviationMm,
      withinWindow,
      source: entry.source,
    });
  }

  return {
    ok: outOfWindowCount === 0 && missingCaseIds.length === 0,
    builtInTablePolicy: BUILT_IN_FIT_TABLE_POLICY,
    fastenerFamilyCount: families.size,
    checkedCount: findings.length,
    outOfWindowCount,
    missingCaseIds,
    findings,
  };
}

/**
 * Non-built-in example dataset illustrating user-loaded ISO/bearing/insert rows.
 * These rows are NOT active unless explicitly loaded by the caller.
 */
export function createExampleFitCaseDataset(): FitCaseDataset {
  return loadFitCaseDataset([
    {
      id: 'iso273-m4-medium-clearance',
      family: 'M4-clearance-hole',
      source: 'ISO 273:1979 medium series example (user-loaded, not built-in)',
      nominalMm: 4.5,
      window: { minMm: 4.3, maxMm: 4.8 },
      fitType: 'clearance',
      referenceDims: { boltDiameterMm: 4.0 },
      referenceSolid: { kind: 'fastener', outerDiameterMm: 4.0, heightMm: 12.0 },
    },
    {
      id: 'iso4032-m4-hex-nut-pocket',
      family: 'M4-hex-nut',
      source: 'ISO 4032:2012 width-across-flats example (user-loaded, not built-in)',
      nominalMm: 7.2,
      window: { minMm: 7.05, maxMm: 7.35 },
      fitType: 'position',
      referenceDims: { acrossFlatsMm: 7.0, thicknessMm: 3.2 },
      referenceSolid: { kind: 'nut', widthMm: 7.0, heightMm: 3.2 },
    },
    {
      id: 'iso4762-m4-shcs-cbore',
      family: 'M4-shcs-counterbore',
      source: 'ISO 4762:2004 head clearance example (user-loaded, not built-in)',
      nominalMm: 7.6,
      window: { minMm: 7.4, maxMm: 8.0 },
      fitType: 'clearance',
      referenceDims: { headDiameterMm: 7.0, headHeightMm: 4.0 },
      referenceSolid: { kind: 'fastener', outerDiameterMm: 7.0, heightMm: 4.0 },
    },
    {
      id: 'bearing-608-housing-bore',
      family: '608-bearing',
      source: '608 series catalog nominal 22mm example (user-loaded, not built-in)',
      nominalMm: 22.0,
      window: { minMm: 21.97, maxMm: 22.03 },
      fitType: 'transition',
      referenceDims: { outerDiameterMm: 22.0, innerDiameterMm: 8.0, widthMm: 7.0 },
      referenceSolid: { kind: 'bearing', outerDiameterMm: 22.0, innerDiameterMm: 8.0, heightMm: 7.0 },
    },
    {
      id: 'm3-heat-set-insert-bore',
      family: 'M3-heat-set-insert',
      source: 'Generic M3 brass insert datasheet example (user-loaded, not built-in)',
      nominalMm: 4.0,
      window: { minMm: 3.9, maxMm: 4.1 },
      fitType: 'press',
      referenceDims: { outerDiameterMm: 4.6, lengthMm: 5.7 },
      referenceSolid: { kind: 'insert', outerDiameterMm: 4.6, heightMm: 5.7 },
    },
  ]);
}
