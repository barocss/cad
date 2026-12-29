// #4945: Declarative Work Coordinate System (WCS) & Tool Offset Table Model.
// Single source of truth consumed identically by the G-code post-processor,
// backplotter / replay verifier, and CNC setup sheet.
// Undeclared offsets remain explicitly undeclared — never silently filled with zeros.

export const CAM_OFFSET_DECLARATION_SCHEMA = 'barocss-cam-offset-declaration-v1' as const;

export type CamStandardWcsCode = 'G54' | 'G55' | 'G56' | 'G57' | 'G58' | 'G59';
export type CamExtendedWcsCode = `G54.1 P${number}`;
export type CamWcsCode = CamStandardWcsCode | CamExtendedWcsCode;

export const VALID_STANDARD_WCS_CODES: readonly CamStandardWcsCode[] = Object.freeze([
  'G54', 'G55', 'G56', 'G57', 'G58', 'G59',
]);

export const MAX_EXTENDED_WCS_P = 48 as const;

export type CamOffsetVec3 = readonly [number, number, number];

export interface CamRotaryOffsetsDeg {
  readonly a?: number;
  readonly b?: number;
  readonly c?: number;
}

export interface WorkOffsetEntryInput {
  readonly wcs: CamWcsCode | string;
  readonly label?: string;
  /** Declared machine-space origin offset [x, y, z] in mm. Omit or set `declared: false` for undeclared. */
  readonly originMM?: CamOffsetVec3;
  /** Optional rotary axis offsets (degrees). Only valid when declared. */
  readonly rotaryDeg?: CamRotaryOffsetsDeg;
  /** Explicit declaration flag. Defaults to `true` when `originMM` is supplied, `false` otherwise. */
  readonly declared?: boolean;
  readonly notes?: string;
}

export interface WorkOffsetEntry {
  readonly wcs: CamWcsCode;
  readonly label?: string;
  /** Explicitly tracks whether this WCS origin has been declared. Never silently defaulted to [0,0,0]. */
  readonly declared: boolean;
  /** Machine-space WCS origin [x, y, z] in mm. Present ONLY when `declared === true`. */
  readonly originMM?: CamOffsetVec3;
  /** Optional rotary axis offsets in degrees. Present ONLY when `declared === true` and supplied. */
  readonly rotaryDeg?: CamRotaryOffsetsDeg;
  readonly notes?: string;
}

export interface WorkOffsetTable {
  readonly activeWcs?: CamWcsCode;
  readonly entries: readonly WorkOffsetEntry[];
}

export interface ToolOffsetEntryInput {
  /** Positive integer tool number (`T#`, >= 1). */
  readonly toolNumber: number;
  readonly description?: string;
  /** Tool length offset register (`H#`, >= 1). Defaults to `toolNumber`. */
  readonly lengthOffsetRegister?: number;
  /** Tool diameter/radius compensation register (`D#`, >= 1). Defaults to `toolNumber`. */
  readonly diameterOffsetRegister?: number;
  /** Declared tool length geometry offset (mm). Omit or set `lengthDeclared: false` for undeclared. */
  readonly lengthOffsetMM?: number;
  /** Declared tool length wear offset (mm). Requires declared `lengthOffsetMM`. */
  readonly lengthWearMM?: number;
  /** Declared tool diameter geometry offset (mm, >= 0). Omit or set `diameterDeclared: false` for undeclared. */
  readonly diameterOffsetMM?: number;
  /** Declared tool diameter wear offset (mm). Requires declared `diameterOffsetMM`. */
  readonly diameterWearMM?: number;
  readonly lengthDeclared?: boolean;
  readonly diameterDeclared?: boolean;
  readonly notes?: string;
}

export interface ToolOffsetEntry {
  readonly toolNumber: number;
  readonly description?: string;
  readonly lengthOffsetRegister: number;
  readonly diameterOffsetRegister: number;
  readonly lengthDeclared: boolean;
  readonly diameterDeclared: boolean;
  /** Present ONLY when `lengthDeclared === true`. */
  readonly lengthOffsetMM?: number;
  /** Present ONLY when `lengthDeclared === true` and supplied. */
  readonly lengthWearMM?: number;
  /** Present ONLY when `diameterDeclared === true`. */
  readonly diameterOffsetMM?: number;
  /** Present ONLY when `diameterDeclared === true` and supplied. */
  readonly diameterWearMM?: number;
  readonly notes?: string;
}

export interface ToolOffsetTable {
  readonly entries: readonly ToolOffsetEntry[];
}

export interface CamOffsetDeclarationInput {
  readonly activeWcs?: CamWcsCode | string;
  readonly workOffsets?: readonly WorkOffsetEntryInput[];
  readonly toolOffsets?: readonly ToolOffsetEntryInput[];
}

export interface CamOffsetDeclaration {
  readonly schema: typeof CAM_OFFSET_DECLARATION_SCHEMA;
  readonly workOffsets: WorkOffsetTable;
  readonly toolOffsets: ToolOffsetTable;
}

export type CamOffsetAssumptionKind =
  | 'UNDECLARED_WCS'
  | 'UNDECLARED_TOOL_LENGTH_OFFSET'
  | 'UNDECLARED_TOOL_DIAMETER_OFFSET';

export interface CamOffsetAssumption {
  readonly kind: CamOffsetAssumptionKind;
  readonly wcs?: CamWcsCode;
  readonly toolNumber?: number;
  readonly register?: string;
  readonly assumedValueDescription: string;
  readonly message: string;
}

export interface CamOffsetToolUsageSpec {
  readonly toolNumber: number;
  readonly usesLengthComp?: boolean;
  readonly usesDiameterComp?: boolean;
}

export interface CamOffsetUsageInput {
  readonly activeWcs: CamWcsCode | string;
  readonly tools: readonly CamOffsetToolUsageSpec[];
}

export interface CamOffsetResolvedToolSummary {
  readonly toolNumber: number;
  readonly lengthOffsetRegister: number;
  readonly diameterOffsetRegister: number;
  readonly lengthDeclared: boolean;
  readonly diameterDeclared: boolean;
  readonly lengthOffsetMM?: number;
  readonly lengthWearMM?: number;
  readonly effectiveLengthOffsetMM?: number;
  readonly diameterOffsetMM?: number;
  readonly diameterWearMM?: number;
  readonly effectiveDiameterOffsetMM?: number;
}

export interface CamOffsetInspectionReport {
  readonly activeWcs: CamWcsCode;
  readonly wcsDeclared: boolean;
  readonly wcsEntry?: WorkOffsetEntry;
  readonly toolEntries: readonly CamOffsetResolvedToolSummary[];
  readonly undeclaredAssumptions: readonly CamOffsetAssumption[];
  readonly complete: boolean;
}

const STANDARD_WCS_SET = new Set<string>(VALID_STANDARD_WCS_CODES);

function assertPositiveIntRegister(val: unknown, label: string): number {
  if (typeof val !== 'number' || !Number.isFinite(val) || !Number.isInteger(val) || val < 1) {
    throw new RangeError(`${label} must be a positive finite integer >= 1 (got ${String(val)})`);
  }
  return val;
}

function assertFiniteNumber(val: unknown, label: string): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new RangeError(`${label} must be a finite number (got ${String(val)})`);
  }
  return val;
}

function validateOriginVec3(raw: unknown, label: string): CamOffsetVec3 {
  if (!Array.isArray(raw) || raw.length !== 3) {
    throw new RangeError(`${label} must be a 3-element [x, y, z] finite vector`);
  }
  const x = assertFiniteNumber(raw[0], `${label}[0]`);
  const y = assertFiniteNumber(raw[1], `${label}[1]`);
  const z = assertFiniteNumber(raw[2], `${label}[2]`);
  return Object.freeze([x, y, z] as const);
}

function validateRotaryOffsets(raw: unknown, label: string): CamRotaryOffsetsDeg {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new RangeError(`${label} must be an object with optional finite a/b/c degree values`);
  }
  const obj = raw as Record<string, unknown>;
  const out: { a?: number; b?: number; c?: number } = {};
  if (obj.a !== undefined) out.a = assertFiniteNumber(obj.a, `${label}.a`);
  if (obj.b !== undefined) out.b = assertFiniteNumber(obj.b, `${label}.b`);
  if (obj.c !== undefined) out.c = assertFiniteNumber(obj.c, `${label}.c`);
  return Object.freeze(out);
}

/**
 * Parses and canonicalizes a CNC Work Coordinate System code (`G54`..`G59` or extended `G54.1 P1`..`G54.1 P48`).
 * Throws `RangeError` on invalid codes, out-of-range P numbers, or non-integer P values.
 */
export function normalizeWcsCode(raw: string): CamWcsCode {
  if (typeof raw !== 'string') {
    throw new RangeError(`WCS code must be a string (got ${String(raw)})`);
  }
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, ' ');
  if (STANDARD_WCS_SET.has(cleaned)) {
    return cleaned as CamStandardWcsCode;
  }
  const extMatch = cleaned.match(/^G54\.1\s+P(\d+)$/);
  if (extMatch) {
    const pNum = Number(extMatch[1]);
    if (Number.isInteger(pNum) && pNum >= 1 && pNum <= MAX_EXTENDED_WCS_P) {
      return `G54.1 P${pNum}` as CamExtendedWcsCode;
    }
    throw new RangeError(
      `Extended WCS P-number must be an integer in 1..${MAX_EXTENDED_WCS_P} (got "${raw}")`,
    );
  }
  throw new RangeError(
    `Invalid WCS code "${raw}" (expected G54..G59 or G54.1 P1..P${MAX_EXTENDED_WCS_P})`,
  );
}

/** Returns true if `raw` is a valid standard (`G54..G59`) or extended (`G54.1 P1..P48`) WCS code. */
export function isValidWcsCode(raw: string): raw is CamWcsCode {
  try {
    normalizeWcsCode(raw);
    return true;
  } catch {
    return false;
  }
}

/**
 * Constructs a validated `WorkOffsetTable`.
 * Undeclared entries remain explicitly `{ declared: false }` with `originMM: undefined`.
 */
export function createWorkOffsetTable(
  entries: readonly WorkOffsetEntryInput[] = [],
  activeWcs?: CamWcsCode | string,
): WorkOffsetTable {
  if (!Array.isArray(entries)) {
    throw new RangeError('WorkOffsetTable: entries must be an array');
  }
  const seen = new Set<CamWcsCode>();
  const normalized: WorkOffsetEntry[] = [];

  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    if (!item || typeof item !== 'object') {
      throw new RangeError(`WorkOffsetTable: entries[${i}] must be an object`);
    }
    const wcs = normalizeWcsCode(item.wcs);
    if (seen.has(wcs)) {
      throw new RangeError(`WorkOffsetTable: duplicate WCS entry "${wcs}"`);
    }
    seen.add(wcs);

    const hasOrigin = item.originMM !== undefined;
    const hasRotary = item.rotaryDeg !== undefined;
    const declared = item.declared ?? hasOrigin;

    if (declared && !hasOrigin) {
      throw new RangeError(`WorkOffsetTable: declared entry "${wcs}" requires finite originMM [x, y, z]`);
    }
    if (!declared && (hasOrigin || hasRotary)) {
      throw new RangeError(
        `WorkOffsetTable: entry "${wcs}" marked declared=false cannot specify originMM or rotaryDeg`,
      );
    }

    const originMM = declared ? validateOriginVec3(item.originMM, `WorkOffsetTable[${wcs}].originMM`) : undefined;
    const rotaryDeg = declared && hasRotary
      ? validateRotaryOffsets(item.rotaryDeg, `WorkOffsetTable[${wcs}].rotaryDeg`)
      : undefined;

    normalized.push(Object.freeze({
      wcs,
      ...(item.label !== undefined ? { label: String(item.label).trim() } : {}),
      declared,
      ...(originMM ? { originMM } : {}),
      ...(rotaryDeg && (rotaryDeg.a !== undefined || rotaryDeg.b !== undefined || rotaryDeg.c !== undefined)
        ? { rotaryDeg }
        : {}),
      ...(item.notes !== undefined ? { notes: String(item.notes) } : {}),
    }));
  }

  const normalizedActive = activeWcs !== undefined ? normalizeWcsCode(activeWcs) : undefined;
  return Object.freeze({
    ...(normalizedActive !== undefined ? { activeWcs: normalizedActive } : {}),
    entries: Object.freeze(normalized),
  });
}

/**
 * Constructs a validated `ToolOffsetTable` keyed by unique tool numbers and unique H/D registers.
 * Undeclared length or diameter offsets remain explicitly undeclared (`undefined`, never defaulted to 0).
 */
export function createToolOffsetTable(
  entries: readonly ToolOffsetEntryInput[] = [],
): ToolOffsetTable {
  if (!Array.isArray(entries)) {
    throw new RangeError('ToolOffsetTable: entries must be an array');
  }
  const seenTools = new Set<number>();
  const seenH = new Set<number>();
  const seenD = new Set<number>();
  const normalized: ToolOffsetEntry[] = [];

  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    if (!item || typeof item !== 'object') {
      throw new RangeError(`ToolOffsetTable: entries[${i}] must be an object`);
    }
    const toolNumber = assertPositiveIntRegister(item.toolNumber, `ToolOffsetTable[${i}].toolNumber`);
    const lengthOffsetRegister = item.lengthOffsetRegister !== undefined
      ? assertPositiveIntRegister(item.lengthOffsetRegister, `ToolOffsetTable[T${toolNumber}].lengthOffsetRegister`)
      : toolNumber;
    const diameterOffsetRegister = item.diameterOffsetRegister !== undefined
      ? assertPositiveIntRegister(item.diameterOffsetRegister, `ToolOffsetTable[T${toolNumber}].diameterOffsetRegister`)
      : toolNumber;

    if (seenTools.has(toolNumber)) {
      throw new RangeError(`ToolOffsetTable: duplicate toolNumber T${toolNumber}`);
    }
    if (seenH.has(lengthOffsetRegister)) {
      throw new RangeError(`ToolOffsetTable: duplicate lengthOffsetRegister H${lengthOffsetRegister}`);
    }
    if (seenD.has(diameterOffsetRegister)) {
      throw new RangeError(`ToolOffsetTable: duplicate diameterOffsetRegister D${diameterOffsetRegister}`);
    }
    seenTools.add(toolNumber);
    seenH.add(lengthOffsetRegister);
    seenD.add(diameterOffsetRegister);

    const hasLength = item.lengthOffsetMM !== undefined;
    const hasLengthWear = item.lengthWearMM !== undefined;
    const lengthDeclared = item.lengthDeclared ?? hasLength;
    if (lengthDeclared && !hasLength) {
      throw new RangeError(`ToolOffsetTable: T${toolNumber} lengthDeclared=true requires finite lengthOffsetMM`);
    }
    if (!lengthDeclared && (hasLength || hasLengthWear)) {
      throw new RangeError(
        `ToolOffsetTable: T${toolNumber} cannot supply lengthOffsetMM/lengthWearMM when length offset is undeclared`,
      );
    }
    const lengthOffsetMM = lengthDeclared
      ? assertFiniteNumber(item.lengthOffsetMM, `ToolOffsetTable[T${toolNumber}].lengthOffsetMM`)
      : undefined;
    const lengthWearMM = lengthDeclared && hasLengthWear
      ? assertFiniteNumber(item.lengthWearMM, `ToolOffsetTable[T${toolNumber}].lengthWearMM`)
      : undefined;

    const hasDiameter = item.diameterOffsetMM !== undefined;
    const hasDiameterWear = item.diameterWearMM !== undefined;
    const diameterDeclared = item.diameterDeclared ?? hasDiameter;
    if (diameterDeclared && !hasDiameter) {
      throw new RangeError(`ToolOffsetTable: T${toolNumber} diameterDeclared=true requires finite diameterOffsetMM`);
    }
    if (!diameterDeclared && (hasDiameter || hasDiameterWear)) {
      throw new RangeError(
        `ToolOffsetTable: T${toolNumber} cannot supply diameterOffsetMM/diameterWearMM when diameter offset is undeclared`,
      );
    }
    const diameterOffsetMM = diameterDeclared
      ? assertFiniteNumber(item.diameterOffsetMM, `ToolOffsetTable[T${toolNumber}].diameterOffsetMM`)
      : undefined;
    if (diameterOffsetMM !== undefined && diameterOffsetMM < 0) {
      throw new RangeError(
        `ToolOffsetTable: T${toolNumber}.diameterOffsetMM must be >= 0 (got ${diameterOffsetMM})`,
      );
    }
    const diameterWearMM = diameterDeclared && hasDiameterWear
      ? assertFiniteNumber(item.diameterWearMM, `ToolOffsetTable[T${toolNumber}].diameterWearMM`)
      : undefined;
    if (diameterOffsetMM !== undefined && diameterOffsetMM + (diameterWearMM ?? 0) < 0) {
      throw new RangeError(
        `ToolOffsetTable: T${toolNumber} effective diameter (diameterOffsetMM + diameterWearMM = ${diameterOffsetMM + (diameterWearMM ?? 0)}) must be >= 0`,
      );
    }

    normalized.push(Object.freeze({
      toolNumber,
      ...(item.description !== undefined ? { description: String(item.description).trim() } : {}),
      lengthOffsetRegister,
      diameterOffsetRegister,
      lengthDeclared,
      diameterDeclared,
      ...(lengthOffsetMM !== undefined ? { lengthOffsetMM } : {}),
      ...(lengthWearMM !== undefined ? { lengthWearMM } : {}),
      ...(diameterOffsetMM !== undefined ? { diameterOffsetMM } : {}),
      ...(diameterWearMM !== undefined ? { diameterWearMM } : {}),
      ...(item.notes !== undefined ? { notes: String(item.notes) } : {}),
    }));
  }

  return Object.freeze({
    entries: Object.freeze(normalized),
  });
}

/** Creates a validated, immutable `CamOffsetDeclaration` pairing WCS and Tool offset tables. */
export function createCamOffsetDeclaration(
  input: CamOffsetDeclarationInput = {},
): CamOffsetDeclaration {
  const workOffsets = createWorkOffsetTable(input.workOffsets ?? [], input.activeWcs);
  const toolOffsets = createToolOffsetTable(input.toolOffsets ?? []);
  return Object.freeze({
    schema: CAM_OFFSET_DECLARATION_SCHEMA,
    workOffsets,
    toolOffsets,
  });
}

/** Resolves a `WorkOffsetEntry` by canonical WCS code (`G54..G59` or `G54.1 P1..P48`). */
export function resolveWorkOffset(
  declaration: CamOffsetDeclaration | undefined,
  wcs: CamWcsCode | string,
): WorkOffsetEntry | undefined {
  if (!declaration) return undefined;
  const canonical = normalizeWcsCode(wcs);
  return declaration.workOffsets.entries.find(e => e.wcs === canonical);
}

/** Resolves a `ToolOffsetEntry` by tool number (`T#`). */
export function resolveToolOffsetByToolNumber(
  declaration: CamOffsetDeclaration | undefined,
  toolNumber: number,
): ToolOffsetEntry | undefined {
  if (!declaration || !Number.isFinite(toolNumber)) return undefined;
  const n = Math.round(toolNumber);
  return declaration.toolOffsets.entries.find(e => e.toolNumber === n);
}

/** Resolves a `ToolOffsetEntry` by length offset register (`H#`). */
export function resolveToolOffsetByLengthRegister(
  declaration: CamOffsetDeclaration | undefined,
  hRegister: number,
): ToolOffsetEntry | undefined {
  if (!declaration || !Number.isFinite(hRegister)) return undefined;
  const n = Math.round(hRegister);
  return declaration.toolOffsets.entries.find(e => e.lengthOffsetRegister === n);
}

/** Resolves a `ToolOffsetEntry` by diameter offset register (`D#`). */
export function resolveToolOffsetByDiameterRegister(
  declaration: CamOffsetDeclaration | undefined,
  dRegister: number,
): ToolOffsetEntry | undefined {
  if (!declaration || !Number.isFinite(dRegister)) return undefined;
  const n = Math.round(dRegister);
  return declaration.toolOffsets.entries.find(e => e.diameterOffsetRegister === n);
}

/** Returns effective tool length offset (`lengthOffsetMM + (lengthWearMM ?? 0)`) or `undefined` if undeclared. */
export function getEffectiveToolLengthOffsetMM(entry: ToolOffsetEntry | undefined): number | undefined {
  if (!entry || !entry.lengthDeclared || entry.lengthOffsetMM === undefined) return undefined;
  return entry.lengthOffsetMM + (entry.lengthWearMM ?? 0);
}

/** Returns effective tool diameter offset (`diameterOffsetMM + (diameterWearMM ?? 0)`) or `undefined` if undeclared. */
export function getEffectiveToolDiameterOffsetMM(entry: ToolOffsetEntry | undefined): number | undefined {
  if (!entry || !entry.diameterDeclared || entry.diameterOffsetMM === undefined) return undefined;
  return entry.diameterOffsetMM + (entry.diameterWearMM ?? 0);
}

/**
 * Inspects a CAM program's WCS and tool usage against a `CamOffsetDeclaration`,
 * producing a complete list of resolved values and explicit `undeclaredAssumptions`.
 */
export function inspectCamOffsetUsage(
  declaration: CamOffsetDeclaration | undefined,
  usage: CamOffsetUsageInput,
): CamOffsetInspectionReport {
  const activeWcs = normalizeWcsCode(usage.activeWcs);
  const wcsEntry = resolveWorkOffset(declaration, activeWcs);
  const wcsDeclared = Boolean(wcsEntry?.declared && wcsEntry.originMM);
  const undeclaredAssumptions: CamOffsetAssumption[] = [];

  if (!wcsDeclared) {
    undeclaredAssumptions.push(Object.freeze({
      kind: 'UNDECLARED_WCS',
      wcs: activeWcs,
      assumedValueDescription: `${activeWcs} originMM undeclared (controller table assumed)`,
      message: `Work offset ${activeWcs} is undeclared; emitted coordinates assume controller ${activeWcs} table is set on machine`,
    }));
  }

  const seenTools = new Set<number>();
  const toolEntries: CamOffsetResolvedToolSummary[] = [];

  for (const t of usage.tools) {
    const tNum = Math.round(t.toolNumber);
    if (!Number.isFinite(tNum) || tNum < 1 || seenTools.has(tNum)) continue;
    seenTools.add(tNum);

    const entry = resolveToolOffsetByToolNumber(declaration, tNum);
    const lengthOffsetRegister = entry?.lengthOffsetRegister ?? tNum;
    const diameterOffsetRegister = entry?.diameterOffsetRegister ?? tNum;
    const lengthDeclared = Boolean(entry?.lengthDeclared && entry.lengthOffsetMM !== undefined);
    const diameterDeclared = Boolean(entry?.diameterDeclared && entry.diameterOffsetMM !== undefined);
    const effectiveLengthOffsetMM = getEffectiveToolLengthOffsetMM(entry);
    const effectiveDiameterOffsetMM = getEffectiveToolDiameterOffsetMM(entry);

    if (t.usesLengthComp !== false && !lengthDeclared) {
      undeclaredAssumptions.push(Object.freeze({
        kind: 'UNDECLARED_TOOL_LENGTH_OFFSET',
        toolNumber: tNum,
        register: `H${lengthOffsetRegister}`,
        assumedValueDescription: `T${tNum} H${lengthOffsetRegister} length offset undeclared (controller table assumed)`,
        message: `Tool T${tNum} length offset H${lengthOffsetRegister} is undeclared; machine H${lengthOffsetRegister} register is assumed`,
      }));
    }
    if (t.usesDiameterComp && !diameterDeclared) {
      undeclaredAssumptions.push(Object.freeze({
        kind: 'UNDECLARED_TOOL_DIAMETER_OFFSET',
        toolNumber: tNum,
        register: `D${diameterOffsetRegister}`,
        assumedValueDescription: `T${tNum} D${diameterOffsetRegister} diameter offset undeclared (controller table assumed)`,
        message: `Tool T${tNum} diameter offset D${diameterOffsetRegister} is undeclared; machine D${diameterOffsetRegister} register is assumed`,
      }));
    }

    toolEntries.push(Object.freeze({
      toolNumber: tNum,
      lengthOffsetRegister,
      diameterOffsetRegister,
      lengthDeclared,
      diameterDeclared,
      ...(entry?.lengthOffsetMM !== undefined ? { lengthOffsetMM: entry.lengthOffsetMM } : {}),
      ...(entry?.lengthWearMM !== undefined ? { lengthWearMM: entry.lengthWearMM } : {}),
      ...(effectiveLengthOffsetMM !== undefined ? { effectiveLengthOffsetMM } : {}),
      ...(entry?.diameterOffsetMM !== undefined ? { diameterOffsetMM: entry.diameterOffsetMM } : {}),
      ...(entry?.diameterWearMM !== undefined ? { diameterWearMM: entry.diameterWearMM } : {}),
      ...(effectiveDiameterOffsetMM !== undefined ? { effectiveDiameterOffsetMM } : {}),
    }));
  }

  return Object.freeze({
    activeWcs,
    wcsDeclared,
    ...(wcsEntry ? { wcsEntry } : {}),
    toolEntries: Object.freeze(toolEntries),
    undeclaredAssumptions: Object.freeze(undeclaredAssumptions),
    complete: undeclaredAssumptions.length === 0,
  });
}

function fmtOffsetNum(v: number): string {
  return Number(v.toFixed(4)).toFixed(4).replace(/\.?0+$/, '') || '0';
}

/**
 * Formats deterministic, machine-readable comment lines describing declared WCS/tool offsets
 * and any explicit undeclared assumptions for G-code post-processor output headers.
 */
export function formatOffsetHeaderComments(report: CamOffsetInspectionReport): readonly string[] {
  const lines: string[] = [];
  if (report.wcsDeclared && report.wcsEntry?.originMM) {
    const [x, y, z] = report.wcsEntry.originMM;
    const rot = report.wcsEntry.rotaryDeg;
    const rotParts: string[] = [];
    if (rot?.a !== undefined) rotParts.push(`A${fmtOffsetNum(rot.a)}`);
    if (rot?.b !== undefined) rotParts.push(`B${fmtOffsetNum(rot.b)}`);
    if (rot?.c !== undefined) rotParts.push(`C${fmtOffsetNum(rot.c)}`);
    const rotSuffix = rotParts.length > 0 ? ` ROT ${rotParts.join(' ')} DEG` : '';
    lines.push(
      `WCS ${report.activeWcs} ORIGIN: X${fmtOffsetNum(x)} Y${fmtOffsetNum(y)} Z${fmtOffsetNum(z)} MM${rotSuffix} [DECLARED]`,
    );
  } else {
    lines.push(`ASSUMPTION UNDECLARED_WCS: ${report.activeWcs} origin not declared; controller table assumed`);
  }

  for (const t of report.toolEntries) {
    const hDesc = t.lengthDeclared && t.lengthOffsetMM !== undefined
      ? `H${t.lengthOffsetRegister}=${fmtOffsetNum(t.lengthOffsetMM)}MM${t.lengthWearMM !== undefined ? ` WEAR=${fmtOffsetNum(t.lengthWearMM)}MM` : ''} [DECLARED]`
      : `H${t.lengthOffsetRegister}=UNDECLARED`;
    const dDesc = t.diameterDeclared && t.diameterOffsetMM !== undefined
      ? `D${t.diameterOffsetRegister}=${fmtOffsetNum(t.diameterOffsetMM)}MM${t.diameterWearMM !== undefined ? ` WEAR=${fmtOffsetNum(t.diameterWearMM)}MM` : ''} [DECLARED]`
      : `D${t.diameterOffsetRegister}=UNDECLARED`;
    lines.push(`TOOL OFFSET T${t.toolNumber}: ${hDesc}, ${dDesc}`);
  }

  for (const assumption of report.undeclaredAssumptions) {
    if (assumption.kind !== 'UNDECLARED_WCS') {
      lines.push(`ASSUMPTION ${assumption.kind}: ${assumption.assumedValueDescription}`);
    }
  }
  return lines;
}

/** Serializes a `CamOffsetDeclaration` to deterministic formatted JSON. */
export function serializeCamOffsetDeclaration(declaration: CamOffsetDeclaration): string {
  const validated = createCamOffsetDeclaration({
    activeWcs: declaration.workOffsets.activeWcs,
    workOffsets: declaration.workOffsets.entries,
    toolOffsets: declaration.toolOffsets.entries,
  });
  return JSON.stringify(validated, null, 2);
}

/** Deserializes and validates a `CamOffsetDeclaration` from JSON. */
export function deserializeCamOffsetDeclaration(json: string): CamOffsetDeclaration {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    throw new RangeError(`Invalid offset declaration JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new RangeError('Offset declaration JSON must be an object');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== undefined && obj.schema !== CAM_OFFSET_DECLARATION_SCHEMA) {
    throw new RangeError(`Unsupported offset declaration schema "${String(obj.schema)}"`);
  }
  if (
    obj.workOffsets !== undefined
    && (!obj.workOffsets || typeof obj.workOffsets !== 'object' || Array.isArray(obj.workOffsets))
  ) {
    throw new RangeError('Offset declaration workOffsets must be an object');
  }
  if (
    obj.toolOffsets !== undefined
    && (!obj.toolOffsets || typeof obj.toolOffsets !== 'object' || Array.isArray(obj.toolOffsets))
  ) {
    throw new RangeError('Offset declaration toolOffsets must be an object');
  }
  const workOffsetsObj = (obj.workOffsets ?? {}) as Record<string, unknown>;
  const toolOffsetsObj = (obj.toolOffsets ?? {}) as Record<string, unknown>;
  if (workOffsetsObj.entries !== undefined && !Array.isArray(workOffsetsObj.entries)) {
    throw new RangeError('Offset declaration workOffsets.entries must be an array');
  }
  if (toolOffsetsObj.entries !== undefined && !Array.isArray(toolOffsetsObj.entries)) {
    throw new RangeError('Offset declaration toolOffsets.entries must be an array');
  }
  return createCamOffsetDeclaration({
    activeWcs: workOffsetsObj.activeWcs as CamWcsCode | undefined,
    workOffsets: (workOffsetsObj.entries ?? []) as readonly WorkOffsetEntryInput[],
    toolOffsets: (toolOffsetsObj.entries ?? []) as readonly ToolOffsetEntryInput[],
  });
}
