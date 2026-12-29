// #3746: Data-Driven CAM Post-Processor Configuration System.
// Separates dialect rules, header/footer templates, tool-change formatting, coolant modes,
// unit selection (G20/G21), precision, and safe-start blocks into serializable data configs.
// First additional dialect verified beyond Fanuc & GRBL: LinuxCNC (RS274NGC).
// See docs/cam-post-processor-guide.md for dialect comparison and extension workflow.

import {
  MAX_EXTENDED_WCS_P,
  VALID_STANDARD_WCS_CODES,
  isValidWcsCode,
  normalizeWcsCode,
  type CamStandardWcsCode,
  type CamWcsCode,
} from './cam-offset-tables.js';

export const CAM_POST_CONFIG_SCHEMA = 'barocss-cam-post-config-v1' as const;

export const MM_PER_INCH = 25.4 as const;

export type CamPostDialect = 'fanuc' | 'grbl' | 'linuxcnc';
export type CamPostUnits = 'mm' | 'inch';
export type CamWorkCoordinateSystem = CamWcsCode;
export type CamCoolantMode = 'off' | 'flood' | 'mist' | 'both';
export type CamCommentStyle = 'parentheses' | 'semicolon';

export const VALID_WCS_CODES: readonly CamStandardWcsCode[] = VALID_STANDARD_WCS_CODES;

export interface CamPostToolChangeConfig {
  /** Whether the controller supports automatic / programmed tool-change blocks (M6/M06). */
  readonly supported: boolean;
  /** If true, multi-tool programs are rejected and must be split per tool (e.g. stock GRBL). */
  readonly requireSingleTool: boolean;
  /** Template for tool-change block, supporting `{toolNumber}` and `{toolName}`. */
  readonly format: string;
  /** Optional tool length offset block emitted after tool change, e.g. `G43 H{toolNumber} Z{clearanceZ}`. */
  readonly lengthOffsetFormat?: string;
  /** Optional tool length offset cancel code emitted before tool change / program end (e.g. `G49`). */
  readonly cancelLengthOffsetCode?: string;
  /** Optional safe Z home retract block emitted before tool change / program end (e.g. `G91 G28 Z0`). */
  readonly safeRetractBlock?: string;
  /** Optional manual tool-change pause code when `supported: false` and `requireSingleTool: false` (default `M0`). */
  readonly manualPauseCode?: string;
}

export interface CamPostCoolantConfig {
  /** Default coolant mode for operations without an explicit override. */
  readonly defaultMode: CamCoolantMode;
  /** Coolant modes supported by this controller/post configuration. */
  readonly supportedModes: readonly CamCoolantMode[];
  /** G/M-code for flood coolant (e.g. `M08` or `M8`). */
  readonly floodCode: string;
  /** G/M-code for mist coolant (e.g. `M07` or `M7`). */
  readonly mistCode: string;
  /** G/M-code to turn coolant off (e.g. `M09` or `M9`). */
  readonly offCode: string;
  /** Optional per-operation coolant overrides keyed by operation name (e.g. `'pocket'`, `'drill'`). */
  readonly operationOverrides?: Readonly<Record<string, CamCoolantMode>>;
}

export interface CamPostSpindleConfig {
  readonly cwCode: string;
  readonly ccwCode: string;
  readonly stopCode: string;
}

export interface CamPostConfig {
  readonly schema: typeof CAM_POST_CONFIG_SCHEMA;
  readonly id: string;
  readonly name: string;
  readonly dialect: CamPostDialect;
  readonly units: CamPostUnits;
  /** Active work coordinate system modal (`G54`..`G59`, default `G54`). */
  readonly wcs: CamWorkCoordinateSystem;
  readonly decimals: number;
  readonly commentStyle: CamCommentStyle;
  readonly programPercentDelimiters: boolean;
  readonly programNumberPrefix: string | null;
  readonly defaultProgramNumber: string;
  /** Safe-start modal blocks; `{unitCode}` resolves to `G21` (mm) or `G20` (inch). */
  readonly safeStartBlock: readonly string[];
  /** Header comment/template lines rendered after program delimiters. Empty rendered lines are omitted. */
  readonly headerTemplate: readonly string[];
  /** Footer command template lines rendered at program end before closing `%`. */
  readonly footerTemplate: readonly string[];
  readonly toolChange: CamPostToolChangeConfig;
  readonly coolant: CamPostCoolantConfig;
  readonly spindle: CamPostSpindleConfig;
  /** If true, re-parse validation requires explicit `G94` feed-per-minute mode before G1 moves. */
  readonly requireFeedModePerMin: boolean;
}

export interface CamPostConfigOverride {
  readonly id?: string;
  readonly name?: string;
  readonly dialect?: CamPostDialect;
  readonly units?: CamPostUnits;
  readonly wcs?: CamWorkCoordinateSystem;
  readonly decimals?: number;
  readonly commentStyle?: CamCommentStyle;
  readonly programPercentDelimiters?: boolean;
  readonly programNumberPrefix?: string | null;
  readonly defaultProgramNumber?: string;
  readonly safeStartBlock?: readonly string[];
  readonly headerTemplate?: readonly string[];
  readonly footerTemplate?: readonly string[];
  readonly toolChange?: Partial<CamPostToolChangeConfig>;
  readonly coolant?: Partial<CamPostCoolantConfig>;
  readonly spindle?: Partial<CamPostSpindleConfig>;
  readonly requireFeedModePerMin?: boolean;
}

export interface CamPostTemplateContext {
  readonly programName?: string;
  readonly dialect: string;
  readonly postId: string;
  readonly units: CamPostUnits;
  readonly unitCode: 'G21' | 'G20';
  readonly wcsCode?: CamWorkCoordinateSystem;
  readonly clearanceZ?: string;
  readonly policyState?: string;
  readonly jobHash?: string;
  readonly evidenceHash?: string;
  readonly notForProduction?: boolean;
  readonly toolNumber?: number;
  readonly toolName?: string;
  readonly lengthOffsetRegister?: number;
  readonly diameterOffsetRegister?: number;
  readonly coolantOff?: string;
  readonly spindleStop?: string;
}

const FANUC_POST_CONFIG: CamPostConfig = Object.freeze({
  schema: CAM_POST_CONFIG_SCHEMA,
  id: 'fanuc',
  name: 'Fanuc ISO 3-Axis Mill',
  dialect: 'fanuc',
  units: 'mm',
  wcs: 'G54',
  decimals: 3,
  commentStyle: 'parentheses',
  programPercentDelimiters: true,
  programNumberPrefix: 'O',
  defaultProgramNumber: '1000',
  safeStartBlock: Object.freeze(['G90 {unitCode} G17 G40 G49 G80 {wcsCode}']),
  headerTemplate: Object.freeze([
    '{programName} - {dialect}',
  ]),
  footerTemplate: Object.freeze([
    '{spindleStop}',
    'G49',
    'G91 G28 Z0',
    'G90',
    'M30',
  ]),
  toolChange: Object.freeze({
    supported: true,
    requireSingleTool: false,
    format: 'T{toolNumber} M06',
    lengthOffsetFormat: 'G43 H{lengthOffsetRegister} Z{clearanceZ}',
    cancelLengthOffsetCode: 'G49',
    safeRetractBlock: 'G91 G28 Z0',
  }),
  coolant: Object.freeze({
    defaultMode: 'off',
    supportedModes: Object.freeze(['off', 'flood', 'mist', 'both'] as const),
    floodCode: 'M08',
    mistCode: 'M07',
    offCode: 'M09',
  }),
  spindle: Object.freeze({
    cwCode: 'M3',
    ccwCode: 'M4',
    stopCode: 'M5',
  }),
  requireFeedModePerMin: false,
});

const GRBL_POST_CONFIG: CamPostConfig = Object.freeze({
  schema: CAM_POST_CONFIG_SCHEMA,
  id: 'grbl',
  name: 'GRBL 1.1 Hobby / Desktop CNC',
  dialect: 'grbl',
  units: 'mm',
  wcs: 'G54',
  decimals: 3,
  commentStyle: 'parentheses',
  programPercentDelimiters: false,
  programNumberPrefix: null,
  defaultProgramNumber: '1000',
  safeStartBlock: Object.freeze(['G90 {unitCode} G17 G94 {wcsCode}']),
  headerTemplate: Object.freeze([
    '{programName} - {dialect}',
  ]),
  footerTemplate: Object.freeze([
    '{spindleStop}',
    'M30',
  ]),
  toolChange: Object.freeze({
    supported: false,
    requireSingleTool: true,
    format: '',
    manualPauseCode: 'M0',
  }),
  coolant: Object.freeze({
    defaultMode: 'off',
    supportedModes: Object.freeze(['off', 'flood'] as const),
    floodCode: 'M8',
    mistCode: 'M7',
    offCode: 'M9',
  }),
  spindle: Object.freeze({
    cwCode: 'M3',
    ccwCode: 'M4',
    stopCode: 'M5',
  }),
  requireFeedModePerMin: true,
});

/**
 * LinuxCNC (RS274NGC) preset (#3746).
 * Key differences vs. stock GRBL:
 * - Supports automatic/manual tool change (`T{n} M6`) and tool length compensation (`G43 H{n}`).
 * - Uses `%` program delimiters and full RS274NGC safe-start (`G40 G49 G54 G64 P0.05 G80 G94`).
 * - Supports both flood (`M8`) and mist (`M7`) coolant natively with `M9` shutoff.
 */
const LINUXCNC_POST_CONFIG: CamPostConfig = Object.freeze({
  schema: CAM_POST_CONFIG_SCHEMA,
  id: 'linuxcnc',
  name: 'LinuxCNC RS274NGC 3-Axis Mill',
  dialect: 'linuxcnc',
  units: 'mm',
  wcs: 'G54',
  decimals: 3,
  commentStyle: 'parentheses',
  programPercentDelimiters: true,
  programNumberPrefix: null,
  defaultProgramNumber: '1000',
  safeStartBlock: Object.freeze(['G90 {unitCode} G17 G40 G49 {wcsCode} G64 P0.05 G80 G94']),
  headerTemplate: Object.freeze([
    '{programName} - {dialect}',
  ]),
  footerTemplate: Object.freeze([
    '{spindleStop}',
    'M30',
  ]),
  toolChange: Object.freeze({
    supported: true,
    requireSingleTool: false,
    format: 'T{toolNumber} M6',
    lengthOffsetFormat: 'G43 H{lengthOffsetRegister}',
    cancelLengthOffsetCode: 'G49',
  }),
  coolant: Object.freeze({
    defaultMode: 'off',
    supportedModes: Object.freeze(['off', 'flood', 'mist', 'both'] as const),
    floodCode: 'M8',
    mistCode: 'M7',
    offCode: 'M9',
  }),
  spindle: Object.freeze({
    cwCode: 'M3',
    ccwCode: 'M4',
    stopCode: 'M5',
  }),
  requireFeedModePerMin: true,
});

export const BUILTIN_POST_CONFIGS: Readonly<Record<CamPostDialect, CamPostConfig>> = Object.freeze({
  fanuc: FANUC_POST_CONFIG,
  grbl: GRBL_POST_CONFIG,
  linuxcnc: LINUXCNC_POST_CONFIG,
});

/** Returns the built-in post-processor configuration for a supported dialect. */
export function getBuiltinPostConfig(dialect: CamPostDialect): CamPostConfig {
  const preset = BUILTIN_POST_CONFIGS[dialect];
  if (!preset) {
    throw new RangeError(`Unknown CAM post dialect "${String(dialect)}" (supported: fanuc, grbl, linuxcnc)`);
  }
  return preset;
}

/** Sanitizes comment text to prevent line breaks or nested parentheses in G-code comments. */
export function sanitizePostComment(raw: string): string {
  return String(raw).replace(/[\r\n\0()]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Formats a comment line according to the post configuration's comment style. */
export function formatPostComment(raw: string, style: CamCommentStyle = 'parentheses'): string {
  const clean = sanitizePostComment(raw);
  return style === 'semicolon' ? `; ${clean}` : `(${clean})`;
}

/** Renders a post-processor template string by substituting `{key}` placeholders. */
export function renderPostTemplate(template: string, context: CamPostTemplateContext): string {
  const replacements: Record<string, string> = {
    programName: context.programName ?? 'BAROCSS_CAM',
    dialect: context.dialect.toUpperCase(),
    postId: context.postId,
    units: context.units,
    unitCode: context.unitCode,
    wcsCode: context.wcsCode ?? 'G54',
    clearanceZ: context.clearanceZ ?? '',
    policyState: context.policyState ?? '',
    jobHash: context.jobHash ?? '',
    evidenceHash: context.evidenceHash ?? '',
    notForProduction: context.notForProduction ? 'NOT_FOR_PRODUCTION' : 'VERIFIED',
    toolNumber: context.toolNumber !== undefined ? String(Math.round(context.toolNumber)) : '1',
    toolName: context.toolName ?? '',
    lengthOffsetRegister: context.lengthOffsetRegister !== undefined
      ? String(Math.round(context.lengthOffsetRegister))
      : (context.toolNumber !== undefined ? String(Math.round(context.toolNumber)) : '1'),
    diameterOffsetRegister: context.diameterOffsetRegister !== undefined
      ? String(Math.round(context.diameterOffsetRegister))
      : (context.toolNumber !== undefined ? String(Math.round(context.toolNumber)) : '1'),
    coolantOff: context.coolantOff ?? 'M9',
    spindleStop: context.spindleStop ?? 'M5',
  };
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key: string) =>
    Object.prototype.hasOwnProperty.call(replacements, key) ? replacements[key] : '',
  );
}

/**
 * Resolves a complete `CamPostConfig` from a dialect name or partial override object.
 * Validates numeric precision and coolant mode compatibility.
 */
export function resolvePostConfig(
  input?: CamPostDialect | CamPostConfig | CamPostConfigOverride,
): CamPostConfig {
  if (!input) return GRBL_POST_CONFIG;
  if (typeof input === 'string') return getBuiltinPostConfig(input);

  const baseDialect: CamPostDialect = input.dialect ?? 'grbl';
  const base = getBuiltinPostConfig(baseDialect);

  const decimalsRaw = input.decimals ?? base.decimals;
  if (!Number.isFinite(decimalsRaw) || decimalsRaw < 1 || decimalsRaw > 6) {
    throw new RangeError(`PostConfig decimals must be between 1 and 6 (got ${String(decimalsRaw)})`);
  }
  const decimals = Math.floor(decimalsRaw);

  const units: CamPostUnits = input.units ?? base.units;
  if (units !== 'mm' && units !== 'inch') {
    throw new RangeError(`PostConfig units must be "mm" or "inch" (got ${String(units)})`);
  }

  const wcsRaw = input.wcs ?? base.wcs;
  if (typeof wcsRaw !== 'string' || !isValidWcsCode(wcsRaw)) {
    throw new RangeError(
      `PostConfig wcs must be one of ${VALID_WCS_CODES.join(', ')} or G54.1 P1..P${MAX_EXTENDED_WCS_P} (got ${String(wcsRaw)})`,
    );
  }
  const wcs: CamWorkCoordinateSystem = normalizeWcsCode(wcsRaw);

  const toolChange: CamPostToolChangeConfig = {
    supported: input.toolChange?.supported ?? base.toolChange.supported,
    requireSingleTool: input.toolChange?.requireSingleTool ?? base.toolChange.requireSingleTool,
    format: input.toolChange?.format ?? base.toolChange.format,
    ...(input.toolChange?.lengthOffsetFormat !== undefined
      ? { lengthOffsetFormat: input.toolChange.lengthOffsetFormat }
      : base.toolChange.lengthOffsetFormat !== undefined
        ? { lengthOffsetFormat: base.toolChange.lengthOffsetFormat }
        : {}),
    ...(input.toolChange?.cancelLengthOffsetCode !== undefined
      ? { cancelLengthOffsetCode: input.toolChange.cancelLengthOffsetCode }
      : base.toolChange.cancelLengthOffsetCode !== undefined
        ? { cancelLengthOffsetCode: base.toolChange.cancelLengthOffsetCode }
        : {}),
    ...(input.toolChange?.safeRetractBlock !== undefined
      ? { safeRetractBlock: input.toolChange.safeRetractBlock }
      : base.toolChange.safeRetractBlock !== undefined
        ? { safeRetractBlock: base.toolChange.safeRetractBlock }
        : {}),
    ...(input.toolChange?.manualPauseCode !== undefined
      ? { manualPauseCode: input.toolChange.manualPauseCode }
      : base.toolChange.manualPauseCode !== undefined
        ? { manualPauseCode: base.toolChange.manualPauseCode }
        : {}),
  };

  const supportedModes = input.coolant?.supportedModes ?? base.coolant.supportedModes;
  const defaultMode = input.coolant?.defaultMode ?? base.coolant.defaultMode;
  if (!supportedModes.includes(defaultMode)) {
    throw new RangeError(
      `PostConfig coolant.defaultMode "${defaultMode}" is not in supportedModes [${supportedModes.join(', ')}]`,
    );
  }
  const operationOverrides = input.coolant?.operationOverrides ?? base.coolant.operationOverrides;
  if (operationOverrides) {
    for (const [op, mode] of Object.entries(operationOverrides)) {
      if (!supportedModes.includes(mode)) {
        throw new RangeError(
          `PostConfig coolant.operationOverrides["${op}"] = "${mode}" is not supported by dialect "${baseDialect}"`,
        );
      }
    }
  }

  const coolant: CamPostCoolantConfig = {
    defaultMode,
    supportedModes: [...supportedModes],
    floodCode: input.coolant?.floodCode ?? base.coolant.floodCode,
    mistCode: input.coolant?.mistCode ?? base.coolant.mistCode,
    offCode: input.coolant?.offCode ?? base.coolant.offCode,
    ...(operationOverrides ? { operationOverrides: { ...operationOverrides } } : {}),
  };

  const spindle: CamPostSpindleConfig = {
    cwCode: input.spindle?.cwCode ?? base.spindle.cwCode,
    ccwCode: input.spindle?.ccwCode ?? base.spindle.ccwCode,
    stopCode: input.spindle?.stopCode ?? base.spindle.stopCode,
  };

  return {
    schema: CAM_POST_CONFIG_SCHEMA,
    id: input.id ?? base.id,
    name: input.name ?? base.name,
    dialect: baseDialect,
    units,
    wcs,
    decimals,
    commentStyle: input.commentStyle ?? base.commentStyle,
    programPercentDelimiters: input.programPercentDelimiters ?? base.programPercentDelimiters,
    programNumberPrefix: input.programNumberPrefix !== undefined ? input.programNumberPrefix : base.programNumberPrefix,
    defaultProgramNumber: input.defaultProgramNumber ?? base.defaultProgramNumber,
    safeStartBlock: input.safeStartBlock ? [...input.safeStartBlock] : [...base.safeStartBlock],
    headerTemplate: input.headerTemplate ? [...input.headerTemplate] : [...base.headerTemplate],
    footerTemplate: input.footerTemplate ? [...input.footerTemplate] : [...base.footerTemplate],
    toolChange,
    coolant,
    spindle,
    requireFeedModePerMin: input.requireFeedModePerMin ?? base.requireFeedModePerMin,
  };
}

/** Creates a custom post-processor configuration derived from a built-in dialect preset. */
export function createCustomPostConfig(
  baseDialect: CamPostDialect,
  overrides: Omit<CamPostConfigOverride, 'dialect'> = {},
): CamPostConfig {
  return resolvePostConfig({ ...overrides, dialect: baseDialect });
}

/** Resolves the effective coolant mode for a given operation against post config and caller overrides. */
export function resolveOperationCoolant(
  config: CamPostConfig,
  operation: string,
  callerOverride?: CamCoolantMode,
  callerOperationOverrides?: Readonly<Record<string, CamCoolantMode>>,
): CamCoolantMode {
  const mode =
    callerOperationOverrides?.[operation]
    ?? config.coolant.operationOverrides?.[operation]
    ?? callerOverride
    ?? config.coolant.defaultMode;
  if (!config.coolant.supportedModes.includes(mode)) {
    throw new RangeError(
      `Coolant mode "${mode}" for operation "${operation}" is not supported by post "${config.id}" (supported: ${config.coolant.supportedModes.join(', ')})`,
    );
  }
  return mode;
}

/** Serializes a post-processor configuration to deterministic formatted JSON. */
export function serializePostConfig(config: CamPostConfig): string {
  return JSON.stringify(resolvePostConfig(config), null, 2);
}

/** Deserializes and validates a post-processor configuration from JSON. */
export function deserializePostConfig(json: string): CamPostConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    throw new RangeError(`Invalid post config JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new RangeError('Post config JSON must be an object');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== undefined && obj.schema !== CAM_POST_CONFIG_SCHEMA) {
    throw new RangeError(`Unsupported post config schema "${String(obj.schema)}"`);
  }
  return resolvePostConfig(obj as unknown as CamPostConfigOverride);
}
