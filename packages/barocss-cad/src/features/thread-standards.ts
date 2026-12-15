// Standard screw/pipe thread designation parser, SSOT catalog, diameter checks & callout formatting (#3858).
// Layer 3 (features/): pure, dependency-free analytic thread math covering ISO Metric (ISO 261/262/68-1/965-1),
// Unified (ASME B1.1 UNC/UNF), and Pipe threads (ISO 228-1 BSPP/G, ISO 7-1 BSPT/R/Rc, ASME B1.20.1 NPT).
import type { Point } from '../types.js';

export type ThreadStandardSeries = 'iso-metric' | 'unc' | 'unf' | 'bspp' | 'bspt' | 'npt';
export type ThreadHand = 'right' | 'left';
export type ThreadMode = 'cosmetic' | 'modeled';
export type ThreadCalloutStandard = 'ISO' | 'ANSI';

export interface ThreadCatalogEntry {
  readonly id: string;
  readonly designation: string;
  readonly series: ThreadStandardSeries;
  readonly standardRef: string;
  readonly sizeLabel: string;
  /** Nominal major diameter in millimetres. */
  readonly majorDiameterMM: number;
  /** Thread pitch in millimetres (25.4 / TPI for inch-based series). */
  readonly pitchMM: number;
  /** Threads per inch for inch/pipe series (undefined for ISO metric). */
  readonly tpi?: number;
  /** Basic pitch diameter (d2 / D2) in millimetres. */
  readonly pitchDiameterMM: number;
  /** Basic minor diameter (internal thread minor d1) in millimetres. */
  readonly minorDiameterMM: number;
  /** External thread root minor diameter (d3) in millimetres. */
  readonly externalMinorDiameterMM: number;
  /** Recommended tap drill diameter in millimetres for internal threads. */
  readonly tapDrillMM: number;
  /** Thread flank angle in degrees (60° for ISO/UN/NPT, 55° for BSPP/BSPT). */
  readonly flankAngleDeg: number;
  /** True for tapered pipe threads (BSPT, NPT). */
  readonly tapered: boolean;
  /** True for metric fine pitch entries. */
  readonly fine?: boolean;
}

export interface ParsedThreadDesignation {
  readonly raw: string;
  readonly designation: string;
  readonly series: ThreadStandardSeries;
  readonly standardRef: string;
  readonly sizeLabel: string;
  readonly majorDiameterMM: number;
  readonly pitchMM: number;
  readonly tpi?: number;
  readonly pitchDiameterMM: number;
  readonly minorDiameterMM: number;
  readonly externalMinorDiameterMM: number;
  readonly tapDrillMM: number;
  readonly flankAngleDeg: number;
  readonly tapered: boolean;
  readonly hand: ThreadHand;
  readonly toleranceClass?: string;
  /** Inferred thread side when specified by tolerance class or pipe prefix (e.g. 6H/2B/Rc => true, 6g/2A/R => false). */
  readonly internalHint?: boolean;
  readonly fromCatalog: boolean;
}

export type ThreadDesignationParseResult =
  | { readonly ok: true; readonly spec: ParsedThreadDesignation }
  | { readonly ok: false; readonly code: 'THREAD_DESIGNATION_INVALID'; readonly message: string };

export type CosmeticThreadWarningCode =
  | 'COSMETIC_THREAD_DIAMETER_MISMATCH'
  | 'COSMETIC_THREAD_SIDE_MISMATCH';

export interface CosmeticThreadWarning {
  readonly code: CosmeticThreadWarningCode;
  readonly message: string;
  readonly measuredMM?: number;
  readonly expectedMM?: number;
}

export interface CadPartCosmeticThread {
  readonly featureId: string;
  readonly face: string;
  readonly designation: string;
  readonly standard: ThreadStandardSeries;
  readonly majorDiameterMM: number;
  readonly pitchMM: number;
  readonly pitchDiameterMM: number;
  readonly minorDiameterMM: number;
  readonly externalMinorDiameterMM: number;
  readonly tapDrillMM: number;
  readonly flankAngleDeg: number;
  readonly internal: boolean;
  readonly hand: ThreadHand;
  readonly tapered: boolean;
  readonly toleranceClass?: string;
  readonly effectiveDepthMM: number;
  readonly startOffsetMM: number;
  readonly end: '+' | '-';
  readonly fullLength: boolean;
  readonly axisOrigin: Point;
  readonly axisDirection: Point;
  readonly measuredDiameterMM: number;
  readonly tStart: number;
  readonly tEnd: number;
  readonly warnings: readonly CosmeticThreadWarning[];
}

const SQRT3_OVER_2 = Math.sqrt(3) / 2;
const INCH_MM = 25.4;

const round3 = (n: number): number => Math.round(n * 1000) / 1000;

/** ISO 68-1 / ASME B1.1 60° basic pitch diameter: d2 = d - 0.64951905·P. */
export function compute60DegPitchDiameterMM(majorDiameterMM: number, pitchMM: number): number {
  return round3(majorDiameterMM - (3 / 4) * SQRT3_OVER_2 * pitchMM);
}

/** ISO 68-1 / ASME B1.1 60° internal basic minor diameter: d1 = d - 1.08253175·P. */
export function compute60DegInternalMinorDiameterMM(majorDiameterMM: number, pitchMM: number): number {
  return round3(majorDiameterMM - (5 / 4) * SQRT3_OVER_2 * pitchMM);
}

/** ISO 68-1 60° external root minor diameter: d3 = d - 1.22686932·P. */
export function compute60DegExternalMinorDiameterMM(majorDiameterMM: number, pitchMM: number): number {
  return round3(majorDiameterMM - (17 / 12) * SQRT3_OVER_2 * pitchMM);
}

/** Whitworth 55° basic pitch diameter (ISO 228-1 / ISO 7-1): d2 = d - 0.640327·P. */
export function compute55DegPitchDiameterMM(majorDiameterMM: number, pitchMM: number): number {
  return round3(majorDiameterMM - 0.640327 * pitchMM);
}

/** Whitworth 55° basic minor diameter (ISO 228-1 / ISO 7-1): d1 = d - 1.280654·P. */
export function compute55DegMinorDiameterMM(majorDiameterMM: number, pitchMM: number): number {
  return round3(majorDiameterMM - 1.280654 * pitchMM);
}

function makeIsoEntry(d: number, pitch: number, tapDrillMM: number, fine = false): ThreadCatalogEntry {
  const pitchStr = Number.isInteger(pitch) ? `${pitch}.0` : String(pitch);
  const designation = `M${d}x${pitchStr}`;
  return Object.freeze({
    id: designation,
    designation,
    series: 'iso-metric',
    standardRef: fine ? 'ISO 261' : 'ISO 262',
    sizeLabel: `M${d}`,
    majorDiameterMM: d,
    pitchMM: pitch,
    pitchDiameterMM: compute60DegPitchDiameterMM(d, pitch),
    minorDiameterMM: compute60DegInternalMinorDiameterMM(d, pitch),
    externalMinorDiameterMM: compute60DegExternalMinorDiameterMM(d, pitch),
    tapDrillMM,
    flankAngleDeg: 60,
    tapered: false,
    ...(fine ? { fine: true } : {}),
  });
}

function makeUnifiedEntry(
  sizeLabel: string,
  majorInches: number,
  tpi: number,
  series: 'unc' | 'unf',
  tapDrillMM: number,
): ThreadCatalogEntry {
  const majorMM = round3(majorInches * INCH_MM);
  const pitchMM = round3(INCH_MM / tpi);
  const tag = series.toUpperCase();
  const designation = `${sizeLabel}-${tpi} ${tag}`;
  return Object.freeze({
    id: designation,
    designation,
    series,
    standardRef: 'ASME B1.1',
    sizeLabel,
    majorDiameterMM: majorMM,
    pitchMM,
    tpi,
    pitchDiameterMM: compute60DegPitchDiameterMM(majorMM, pitchMM),
    minorDiameterMM: compute60DegInternalMinorDiameterMM(majorMM, pitchMM),
    externalMinorDiameterMM: compute60DegExternalMinorDiameterMM(majorMM, pitchMM),
    tapDrillMM,
    flankAngleDeg: 60,
    tapered: false,
  });
}

function makeBspEntry(
  sizeLabel: string,
  majorMM: number,
  tpi: number,
  series: 'bspp' | 'bspt',
  tapDrillMM: number,
): ThreadCatalogEntry {
  const pitchMM = round3(INCH_MM / tpi);
  const prefix = series === 'bspp' ? 'G' : 'R';
  const designation = `${prefix}${sizeLabel}`;
  const minorMM = compute55DegMinorDiameterMM(majorMM, pitchMM);
  return Object.freeze({
    id: designation,
    designation,
    series,
    standardRef: series === 'bspp' ? 'ISO 228-1' : 'ISO 7-1',
    sizeLabel,
    majorDiameterMM: majorMM,
    pitchMM,
    tpi,
    pitchDiameterMM: compute55DegPitchDiameterMM(majorMM, pitchMM),
    minorDiameterMM: minorMM,
    externalMinorDiameterMM: minorMM,
    tapDrillMM,
    flankAngleDeg: 55,
    tapered: series === 'bspt',
  });
}

function makeNptEntry(sizeLabel: string, majorInches: number, tpi: number, tapDrillMM: number): ThreadCatalogEntry {
  const majorMM = round3(majorInches * INCH_MM);
  const pitchMM = round3(INCH_MM / tpi);
  const designation = `${sizeLabel}-${tpi} NPT`;
  // ASME B1.20.1 basic pitch diameter at hand-tight plane ≈ D - 0.8·P; minor ≈ D - 1.6·P
  const pitchDiameterMM = round3(majorMM - 0.8 * pitchMM);
  const minorMM = round3(majorMM - 1.6 * pitchMM);
  return Object.freeze({
    id: designation,
    designation,
    series: 'npt',
    standardRef: 'ASME B1.20.1',
    sizeLabel,
    majorDiameterMM: majorMM,
    pitchMM,
    tpi,
    pitchDiameterMM,
    minorDiameterMM: minorMM,
    externalMinorDiameterMM: minorMM,
    tapDrillMM,
    flankAngleDeg: 60,
    tapered: true,
  });
}

/**
 * SSOT standard screw & pipe thread catalog (ISO Metric coarse/fine, ASME UNC/UNF, ISO BSPP/BSPT, ASME NPT).
 * Values are nominal standard facts and derived ISO 68-1 / ASME B1.1 / ISO 228-1 geometric relations.
 */
export const THREAD_CATALOG: readonly ThreadCatalogEntry[] = Object.freeze([
  // ISO Metric Coarse (ISO 262)
  makeIsoEntry(1.6, 0.35, 1.25),
  makeIsoEntry(2, 0.4, 1.6),
  makeIsoEntry(2.5, 0.45, 2.05),
  makeIsoEntry(3, 0.5, 2.5),
  makeIsoEntry(3.5, 0.6, 2.9),
  makeIsoEntry(4, 0.7, 3.3),
  makeIsoEntry(5, 0.8, 4.2),
  makeIsoEntry(6, 1.0, 5.0),
  makeIsoEntry(7, 1.0, 6.0),
  makeIsoEntry(8, 1.25, 6.8),
  makeIsoEntry(10, 1.5, 8.5),
  makeIsoEntry(12, 1.75, 10.2),
  makeIsoEntry(14, 2.0, 12.0),
  makeIsoEntry(16, 2.0, 14.0),
  makeIsoEntry(18, 2.5, 15.5),
  makeIsoEntry(20, 2.5, 17.5),
  makeIsoEntry(22, 2.5, 19.5),
  makeIsoEntry(24, 3.0, 21.0),
  makeIsoEntry(27, 3.0, 24.0),
  makeIsoEntry(30, 3.5, 26.5),
  makeIsoEntry(36, 4.0, 32.0),
  // ISO Metric Fine (ISO 261)
  makeIsoEntry(6, 0.75, 5.25, true),
  makeIsoEntry(8, 1.0, 7.0, true),
  makeIsoEntry(10, 1.0, 9.0, true),
  makeIsoEntry(10, 1.25, 8.8, true),
  makeIsoEntry(12, 1.25, 10.8, true),
  makeIsoEntry(12, 1.5, 10.5, true),
  makeIsoEntry(14, 1.5, 12.5, true),
  makeIsoEntry(16, 1.5, 14.5, true),
  makeIsoEntry(18, 1.5, 16.5, true),
  makeIsoEntry(20, 1.5, 18.5, true),
  makeIsoEntry(24, 2.0, 22.0, true),
  // Unified Coarse (ASME B1.1 UNC)
  makeUnifiedEntry('#2', 0.086, 56, 'unc', 1.8),
  makeUnifiedEntry('#4', 0.112, 40, 'unc', 2.25),
  makeUnifiedEntry('#6', 0.138, 32, 'unc', 2.7),
  makeUnifiedEntry('#8', 0.164, 32, 'unc', 3.45),
  makeUnifiedEntry('#10', 0.19, 24, 'unc', 3.8),
  makeUnifiedEntry('1/4', 0.25, 20, 'unc', 5.1),
  makeUnifiedEntry('5/16', 0.3125, 18, 'unc', 6.5),
  makeUnifiedEntry('3/8', 0.375, 16, 'unc', 7.95),
  makeUnifiedEntry('7/16', 0.4375, 14, 'unc', 9.35),
  makeUnifiedEntry('1/2', 0.5, 13, 'unc', 10.8),
  makeUnifiedEntry('5/8', 0.625, 11, 'unc', 13.5),
  makeUnifiedEntry('3/4', 0.75, 10, 'unc', 16.5),
  makeUnifiedEntry('7/8', 0.875, 9, 'unc', 19.5),
  makeUnifiedEntry('1', 1.0, 8, 'unc', 22.25),
  // Unified Fine (ASME B1.1 UNF)
  makeUnifiedEntry('#4', 0.112, 48, 'unf', 2.35),
  makeUnifiedEntry('#6', 0.138, 40, 'unf', 2.85),
  makeUnifiedEntry('#8', 0.164, 36, 'unf', 3.5),
  makeUnifiedEntry('#10', 0.19, 32, 'unf', 4.05),
  makeUnifiedEntry('1/4', 0.25, 28, 'unf', 5.4),
  makeUnifiedEntry('5/16', 0.3125, 24, 'unf', 6.9),
  makeUnifiedEntry('3/8', 0.375, 24, 'unf', 8.45),
  makeUnifiedEntry('7/16', 0.4375, 20, 'unf', 9.9),
  makeUnifiedEntry('1/2', 0.5, 20, 'unf', 11.45),
  makeUnifiedEntry('5/8', 0.625, 18, 'unf', 14.5),
  makeUnifiedEntry('3/4', 0.75, 16, 'unf', 17.5),
  makeUnifiedEntry('1', 1.0, 12, 'unf', 23.25),
  // BSPP Parallel Pipe (ISO 228-1 G)
  makeBspEntry('1/8', 9.728, 28, 'bspp', 8.8),
  makeBspEntry('1/4', 13.157, 19, 'bspp', 11.8),
  makeBspEntry('3/8', 16.662, 19, 'bspp', 15.25),
  makeBspEntry('1/2', 20.955, 14, 'bspp', 19.0),
  makeBspEntry('3/4', 26.441, 14, 'bspp', 24.5),
  makeBspEntry('1', 33.249, 11, 'bspp', 30.75),
  makeBspEntry('1-1/4', 41.91, 11, 'bspp', 39.5),
  makeBspEntry('1-1/2', 47.803, 11, 'bspp', 45.25),
  makeBspEntry('2', 59.614, 11, 'bspp', 57.0),
  // BSPT Tapered Pipe (ISO 7-1 R/Rc)
  makeBspEntry('1/8', 9.728, 28, 'bspt', 8.6),
  makeBspEntry('1/4', 13.157, 19, 'bspt', 11.5),
  makeBspEntry('3/8', 16.662, 19, 'bspt', 15.0),
  makeBspEntry('1/2', 20.955, 14, 'bspt', 18.6),
  makeBspEntry('3/4', 26.441, 14, 'bspt', 24.1),
  makeBspEntry('1', 33.249, 11, 'bspt', 30.3),
  // NPT Tapered Pipe (ASME B1.20.1)
  makeNptEntry('1/8', 0.405, 27, 8.5),
  makeNptEntry('1/4', 0.54, 18, 11.1),
  makeNptEntry('3/8', 0.675, 18, 14.5),
  makeNptEntry('1/2', 0.84, 14, 18.0),
  makeNptEntry('3/4', 1.05, 14, 23.4),
  makeNptEntry('1', 1.315, 11.5, 29.4),
]);

const ISO_COARSE_BY_D = new Map<number, ThreadCatalogEntry>();
const ISO_BY_D_P = new Map<string, ThreadCatalogEntry>();
const UNIFIED_BY_KEY = new Map<string, ThreadCatalogEntry>();
const BSPP_BY_SIZE = new Map<string, ThreadCatalogEntry>();
const BSPT_BY_SIZE = new Map<string, ThreadCatalogEntry>();
const NPT_BY_SIZE = new Map<string, ThreadCatalogEntry>();

for (const entry of THREAD_CATALOG) {
  if (entry.series === 'iso-metric') {
    if (!entry.fine) ISO_COARSE_BY_D.set(entry.majorDiameterMM, entry);
    ISO_BY_D_P.set(`${entry.majorDiameterMM}|${entry.pitchMM}`, entry);
  } else if (entry.series === 'unc' || entry.series === 'unf') {
    UNIFIED_BY_KEY.set(`${entry.sizeLabel}|${entry.tpi}|${entry.series}`, entry);
    UNIFIED_BY_KEY.set(`${entry.sizeLabel}|${entry.tpi}`, entry);
  } else if (entry.series === 'bspp') {
    BSPP_BY_SIZE.set(entry.sizeLabel, entry);
  } else if (entry.series === 'bspt') {
    BSPT_BY_SIZE.set(entry.sizeLabel, entry);
  } else if (entry.series === 'npt') {
    NPT_BY_SIZE.set(entry.sizeLabel, entry);
  }
}

/** List thread catalog entries, optionally filtered by standard series. */
export function listThreadCatalog(series?: ThreadStandardSeries): readonly ThreadCatalogEntry[] {
  if (!series) return THREAD_CATALOG;
  return THREAD_CATALOG.filter(e => e.series === series);
}

const ISO_CLASS_RE = /^(?:[3-9][e-hE-H])(?:[3-9][e-hE-H])?$/;
const UNIFIED_CLASS_RE = /^[123][AB]$/i;

function formatPitchLabel(pitchMM: number): string {
  return Number.isInteger(pitchMM) ? `${pitchMM}.0` : String(round3(pitchMM));
}

function parseIsoToleranceSide(tolClass: string | undefined): boolean | undefined {
  if (!tolClass) return undefined;
  const letter = tolClass.match(/[a-zA-Z]/)?.[0];
  if (!letter) return undefined;
  if (letter === 'G' || letter === 'H') return true;
  if (letter === 'e' || letter === 'f' || letter === 'g' || letter === 'h') return false;
  return undefined;
}

/**
 * Parses standard ISO Metric, Unified (UNC/UNF), and Pipe (BSPP/G, BSPT/R/Rc, NPT) thread designations.
 * Examples: `"M8x1.25-6H"`, `"M6"`, `"M10×1.5-6g LH"`, `"1/4-20 UNC-2B"`, `"#10-32 UNF-2A"`, `"G1/4"`, `"Rc1/2"`, `"1/2-14 NPT"`.
 */
export function parseThreadDesignation(raw: string): ThreadDesignationParseResult {
  if (typeof raw !== 'string') {
    return { ok: false, code: 'THREAD_DESIGNATION_INVALID', message: 'Thread designation must be a non-empty string.' };
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) {
    return { ok: false, code: 'THREAD_DESIGNATION_INVALID', message: `Invalid thread designation ${JSON.stringify(raw)}.` };
  }

  // Normalize multiplication sign and collapse internal spaces
  let body = trimmed.replace(/×/g, 'x').replace(/\s+/g, ' ');
  let hand: ThreadHand = 'right';
  const handMatch = body.match(/(?:^|[\s-])(LH|RH)$/i);
  if (handMatch) {
    hand = handMatch[1].toUpperCase() === 'LH' ? 'left' : 'right';
    body = body.slice(0, handMatch.index).trim();
  }

  // 1. ISO Metric: M<d>[x<pitch>][-<class>]
  const isoMatch = body.match(/^M(\d+(?:\.\d+)?)(?:\s*[xX]\s*(\d+(?:\.\d+)?))?(?:(?:\s*-\s*|\s+)([3-9][e-hE-H](?:[3-9][e-hE-H])?))?$/);
  if (isoMatch) {
    const d = Number(isoMatch[1]);
    if (!Number.isFinite(d) || d <= 0 || d > 500) {
      return { ok: false, code: 'THREAD_DESIGNATION_INVALID', message: `Invalid ISO metric nominal diameter in "${raw}".` };
    }
    const tolClass = isoMatch[3];
    if (tolClass && !ISO_CLASS_RE.test(tolClass)) {
      return { ok: false, code: 'THREAD_DESIGNATION_INVALID', message: `Invalid ISO tolerance class "${tolClass}" in "${raw}".` };
    }
    let pitch: number;
    let catalogEntry: ThreadCatalogEntry | undefined;
    if (isoMatch[2] !== undefined) {
      pitch = Number(isoMatch[2]);
      if (!Number.isFinite(pitch) || pitch <= 0 || pitch >= d / 2) {
        return { ok: false, code: 'THREAD_DESIGNATION_INVALID', message: `Invalid ISO metric pitch "${isoMatch[2]}" for M${d} in "${raw}".` };
      }
      catalogEntry = ISO_BY_D_P.get(`${d}|${pitch}`);
    } else {
      catalogEntry = ISO_COARSE_BY_D.get(d);
      if (!catalogEntry) {
        return { ok: false, code: 'THREAD_DESIGNATION_INVALID', message: `Unknown ISO metric coarse size "M${d}"; specify explicit pitch (e.g. M${d}x1.5).` };
      }
      pitch = catalogEntry.pitchMM;
    }
    const baseDesig = `M${d}x${formatPitchLabel(pitch)}${tolClass ? `-${tolClass}` : ''}${hand === 'left' ? ' LH' : ''}`;
    const internalHint = parseIsoToleranceSide(tolClass);
    return {
      ok: true,
      spec: Object.freeze({
        raw: trimmed,
        designation: baseDesig,
        series: 'iso-metric',
        standardRef: catalogEntry?.standardRef ?? 'ISO 261',
        sizeLabel: `M${d}`,
        majorDiameterMM: d,
        pitchMM: pitch,
        pitchDiameterMM: catalogEntry?.pitchDiameterMM ?? compute60DegPitchDiameterMM(d, pitch),
        minorDiameterMM: catalogEntry?.minorDiameterMM ?? compute60DegInternalMinorDiameterMM(d, pitch),
        externalMinorDiameterMM: catalogEntry?.externalMinorDiameterMM ?? compute60DegExternalMinorDiameterMM(d, pitch),
        tapDrillMM: catalogEntry?.tapDrillMM ?? round3(d - pitch),
        flankAngleDeg: 60,
        tapered: false,
        hand,
        ...(tolClass ? { toleranceClass: tolClass } : {}),
        ...(internalHint !== undefined ? { internalHint } : {}),
        fromCatalog: catalogEntry !== undefined,
      }),
    };
  }

  // 2. NPT Pipe: <size>[-<tpi>] NPT | NPT <size>
  const nptMatch =
    body.match(/^(\d+(?:\/\d+)?)(?:-(\d+(?:\.\d+)?))?\s*NPT$/i) ??
    body.match(/^NPT\s*(\d+(?:\/\d+)?)(?:-(\d+(?:\.\d+)?))?$/i);
  if (nptMatch) {
    const size = nptMatch[1];
    const entry = NPT_BY_SIZE.get(size);
    if (!entry) {
      return { ok: false, code: 'THREAD_DESIGNATION_INVALID', message: `Unsupported NPT size "${size}" in "${raw}".` };
    }
    if (nptMatch[2] !== undefined && Math.abs(Number(nptMatch[2]) - (entry.tpi ?? 0)) > 1e-6) {
      return { ok: false, code: 'THREAD_DESIGNATION_INVALID', message: `NPT size ${size} expects ${entry.tpi} TPI, got ${nptMatch[2]} in "${raw}".` };
    }
    return {
      ok: true,
      spec: Object.freeze({
        raw: trimmed,
        designation: `${entry.designation}${hand === 'left' ? ' LH' : ''}`,
        series: 'npt',
        standardRef: entry.standardRef,
        sizeLabel: entry.sizeLabel,
        majorDiameterMM: entry.majorDiameterMM,
        pitchMM: entry.pitchMM,
        tpi: entry.tpi,
        pitchDiameterMM: entry.pitchDiameterMM,
        minorDiameterMM: entry.minorDiameterMM,
        externalMinorDiameterMM: entry.externalMinorDiameterMM,
        tapDrillMM: entry.tapDrillMM,
        flankAngleDeg: 60,
        tapered: true,
        hand,
        fromCatalog: true,
      }),
    };
  }

  // 3. BSPP (G / BSPP) & BSPT (R / Rc / Rp / BSPT)
  const bspMatch = body.match(/^(G|BSPP|Rc|Rp|R|BSPT)\s*(\d+(?:-\d+\/\d+|\/\d+)?)(?:\s*-?\s*([AB]))?$/i);
  if (bspMatch) {
    const prefix = bspMatch[1].toUpperCase();
    const size = bspMatch[2];
    const cls = bspMatch[3]?.toUpperCase();
    const isBspp = prefix === 'G' || prefix === 'BSPP';
    const entry = isBspp ? BSPP_BY_SIZE.get(size) : BSPT_BY_SIZE.get(size);
    if (!entry) {
      return { ok: false, code: 'THREAD_DESIGNATION_INVALID', message: `Unsupported ${isBspp ? 'BSPP' : 'BSPT'} pipe size "${size}" in "${raw}".` };
    }
    const internalHint = prefix === 'RC' || prefix === 'RP' ? true : prefix === 'R' ? false : undefined;
    const canonPrefix = isBspp ? 'G' : prefix === 'RC' ? 'Rc' : prefix === 'RP' ? 'Rp' : 'R';
    const designation = `${canonPrefix}${entry.sizeLabel}${cls ? cls : ''}${hand === 'left' ? ' LH' : ''}`;
    return {
      ok: true,
      spec: Object.freeze({
        raw: trimmed,
        designation,
        series: entry.series,
        standardRef: entry.standardRef,
        sizeLabel: entry.sizeLabel,
        majorDiameterMM: entry.majorDiameterMM,
        pitchMM: entry.pitchMM,
        tpi: entry.tpi,
        pitchDiameterMM: entry.pitchDiameterMM,
        minorDiameterMM: entry.minorDiameterMM,
        externalMinorDiameterMM: entry.externalMinorDiameterMM,
        tapDrillMM: entry.tapDrillMM,
        flankAngleDeg: 55,
        tapered: entry.tapered,
        hand,
        ...(cls ? { toleranceClass: cls } : {}),
        ...(internalHint !== undefined ? { internalHint } : {}),
        fromCatalog: true,
      }),
    };
  }

  // 4. Unified UNC / UNF: (#<n>|<frac>|<int>)-<tpi> [UNC|UNF][-1A|2A|3A|1B|2B|3B]
  const unMatch = body.match(/^(#\d+|\d+\/\d+|\d+)-(\d+)(?:\s*(UNC|UNF))?(?:\s*-\s*([123][AB]))?$/i);
  if (unMatch) {
    const sizeLabel = unMatch[1];
    const tpi = Number(unMatch[2]);
    const seriesTag = unMatch[3]?.toLowerCase() as 'unc' | 'unf' | undefined;
    const tolClass = unMatch[4]?.toUpperCase();
    if (tolClass && !UNIFIED_CLASS_RE.test(tolClass)) {
      return { ok: false, code: 'THREAD_DESIGNATION_INVALID', message: `Invalid Unified tolerance class "${tolClass}" in "${raw}".` };
    }
    const entry = seriesTag
      ? UNIFIED_BY_KEY.get(`${sizeLabel}|${tpi}|${seriesTag}`)
      : UNIFIED_BY_KEY.get(`${sizeLabel}|${tpi}`);
    if (!entry) {
      return { ok: false, code: 'THREAD_DESIGNATION_INVALID', message: `Unknown Unified thread size "${raw}".` };
    }
    const internalHint = tolClass ? tolClass.endsWith('B') : undefined;
    const designation = `${entry.designation}${tolClass ? `-${tolClass}` : ''}${hand === 'left' ? ' LH' : ''}`;
    return {
      ok: true,
      spec: Object.freeze({
        raw: trimmed,
        designation,
        series: entry.series,
        standardRef: entry.standardRef,
        sizeLabel: entry.sizeLabel,
        majorDiameterMM: entry.majorDiameterMM,
        pitchMM: entry.pitchMM,
        tpi: entry.tpi,
        pitchDiameterMM: entry.pitchDiameterMM,
        minorDiameterMM: entry.minorDiameterMM,
        externalMinorDiameterMM: entry.externalMinorDiameterMM,
        tapDrillMM: entry.tapDrillMM,
        flankAngleDeg: 60,
        tapered: false,
        hand,
        ...(tolClass ? { toleranceClass: tolClass } : {}),
        ...(internalHint !== undefined ? { internalHint } : {}),
        fromCatalog: true,
      }),
    };
  }

  return {
    ok: false,
    code: 'THREAD_DESIGNATION_INVALID',
    message: `Unrecognized thread designation "${raw}". Expected ISO Metric (e.g. M8x1.25-6H), Unified (e.g. 1/4-20 UNC-2B), BSPP/BSPT (e.g. G1/4, R1/4), or NPT (e.g. 1/2-14 NPT).`,
  };
}

/** Look up a catalog thread entry by designation string (e.g. "M8", "M8x1.25-6H", "1/4-20 UNC-2B", "G1/4"). */
export function lookupThreadCatalog(designation: string): ThreadCatalogEntry | undefined {
  const parsed = parseThreadDesignation(designation);
  if (!parsed.ok) return undefined;
  const s = parsed.spec;
  if (s.series === 'iso-metric') return ISO_BY_D_P.get(`${s.majorDiameterMM}|${s.pitchMM}`);
  if (s.series === 'unc' || s.series === 'unf') return UNIFIED_BY_KEY.get(`${s.sizeLabel}|${s.tpi}|${s.series}`);
  if (s.series === 'bspp') return BSPP_BY_SIZE.get(s.sizeLabel);
  if (s.series === 'bspt') return BSPT_BY_SIZE.get(s.sizeLabel);
  if (s.series === 'npt') return NPT_BY_SIZE.get(s.sizeLabel);
  return undefined;
}

/**
 * Checks whether a measured cylindrical face diameter matches a cosmetic thread designation.
 * Returns structured non-fatal warnings when bore/shaft diameter or tolerance-class side disagrees with the face.
 */
export function checkCosmeticThreadDiameter(
  spec: ParsedThreadDesignation,
  measuredDiameterMM: number,
  internal: boolean,
): readonly CosmeticThreadWarning[] {
  const warnings: CosmeticThreadWarning[] = [];
  if (!Number.isFinite(measuredDiameterMM) || measuredDiameterMM <= 0) return warnings;

  if (spec.internalHint !== undefined && spec.internalHint !== internal) {
    warnings.push(Object.freeze({
      code: 'COSMETIC_THREAD_SIDE_MISMATCH',
      message: `Thread designation "${spec.designation}" indicates an ${spec.internalHint ? 'internal' : 'external'} thread class, but the target cylindrical face is ${internal ? 'an internal bore' : 'an external shaft'}.`,
    }));
  }

  if (internal) {
    // Internal bore should match tap drill diameter (or at least lie strictly between minor and major diameters).
    const expected = spec.tapDrillMM;
    const tol = Math.max(0.35, 0.06 * spec.majorDiameterMM);
    if (measuredDiameterMM >= spec.majorDiameterMM - 1e-3 || measuredDiameterMM < spec.minorDiameterMM - 0.35 || Math.abs(measuredDiameterMM - expected) > tol) {
      warnings.push(Object.freeze({
        code: 'COSMETIC_THREAD_DIAMETER_MISMATCH',
        message: `Internal bore diameter Ø${round3(measuredDiameterMM)} mm does not match "${spec.designation}" recommended tap drill Ø${expected} mm (major Ø${spec.majorDiameterMM} mm, minor Ø${spec.minorDiameterMM} mm).`,
        measuredMM: round3(measuredDiameterMM),
        expectedMM: expected,
      }));
    }
  } else {
    // External shaft should match nominal major diameter.
    const expected = spec.majorDiameterMM;
    const tol = Math.max(0.25, 0.03 * spec.majorDiameterMM);
    if (Math.abs(measuredDiameterMM - expected) > tol) {
      warnings.push(Object.freeze({
        code: 'COSMETIC_THREAD_DIAMETER_MISMATCH',
        message: `External shaft diameter Ø${round3(measuredDiameterMM)} mm does not match "${spec.designation}" nominal major diameter Ø${expected} mm.`,
        measuredMM: round3(measuredDiameterMM),
        expectedMM: expected,
      }));
    }
  }

  return Object.freeze(warnings);
}

/** Formats a canonical ISO or ANSI drawing callout string for a cosmetic or tapped thread. */
export function formatThreadCallout(
  thread: {
    readonly designation: string;
    readonly effectiveDepthMM?: number;
    readonly fullLength?: boolean;
    readonly hand?: ThreadHand;
    readonly series?: ThreadStandardSeries;
  },
  standard: ThreadCalloutStandard = 'ISO',
): string {
  const base = standard === 'ISO'
    ? thread.designation.replace(/(\d)x(\d)/g, '$1×$2')
    : thread.designation.replace(/×/g, 'x');
  const withHand = thread.hand === 'left' && !/\bLH\b/i.test(base) ? `${base} LH` : base;
  if (thread.fullLength) {
    return `${withHand} THRU`;
  }
  if (thread.effectiveDepthMM !== undefined && Number.isFinite(thread.effectiveDepthMM) && thread.effectiveDepthMM > 0) {
    if (standard === 'ANSI' && (thread.series === 'unc' || thread.series === 'unf' || thread.series === 'npt')) {
      const inches = Math.round((thread.effectiveDepthMM / INCH_MM) * 1000) / 1000;
      return `${withHand} DEPTH ${inches.toFixed(3)}"`;
    }
    const depthStr = Number.isInteger(round3(thread.effectiveDepthMM))
      ? String(round3(thread.effectiveDepthMM))
      : String(round3(thread.effectiveDepthMM));
    return standard === 'ISO' ? `${withHand} ↧ ${depthStr}` : `${withHand} DEPTH ${depthStr} mm`;
  }
  return withHand;
}
