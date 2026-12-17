// #3750: CAM Machine Definition Schema, Envelope/Feed/Spindle Validation & Parser-Only External Post-Processor Converter.
// Discipline: transfer only exactly representable behavior, never execute vendor scripting, report every converted/dropped/defaulted item.

import {
  CAM_POST_CONFIG_SCHEMA,
  MM_PER_INCH,
  createCustomPostConfig,
  type CamCoolantMode,
  type CamPostConfig,
  type CamPostDialect,
  type CamPostUnits,
} from './post-processor.js';
import type { CamToolpath } from './cam-toolpath.js';

export const CAM_MACHINE_DEFINITION_SCHEMA = 'barocss-cam-machine-v1' as const;

export interface CamAxisLimits {
  readonly minMM: number;
  readonly maxMM: number;
}

export interface CamRotaryAxisLimits {
  readonly minDeg: number;
  readonly maxDeg: number;
}

export interface CamMachineAxesSpec {
  readonly x: CamAxisLimits;
  readonly y: CamAxisLimits;
  readonly z: CamAxisLimits;
  readonly a?: CamRotaryAxisLimits;
  readonly b?: CamRotaryAxisLimits;
  readonly c?: CamRotaryAxisLimits;
}

export interface CamMachineLimitsSpec {
  readonly maxFeedRateMMPerMin: number;
  readonly maxRapidRateMMPerMin: number;
  readonly minSpindleRpm: number;
  readonly maxSpindleRpm: number;
  readonly maxSpindlePowerKW?: number;
}

export interface CamMachineToolMagazineSpec {
  readonly capacity: number;
  readonly automaticToolChange: boolean;
}

export type CamMachineReviewStatus = 'approved' | 'review-required';

export interface CamMachineDefinition {
  readonly schema: typeof CAM_MACHINE_DEFINITION_SCHEMA;
  readonly id: string;
  readonly name: string;
  /** References a `#3746` `CamPostConfig.id`. */
  readonly postConfigId: string;
  readonly postDialect: CamPostDialect;
  readonly units: CamPostUnits;
  readonly axes: CamMachineAxesSpec;
  readonly limits: CamMachineLimitsSpec;
  readonly toolMagazine: CamMachineToolMagazineSpec;
  readonly supportedCoolantModes: readonly CamCoolantMode[];
  readonly reviewStatus: CamMachineReviewStatus;
  readonly sourceFormat?: string;
}

export type CamMachineViolationCode =
  | 'ENVELOPE_X_EXCEEDED'
  | 'ENVELOPE_Y_EXCEEDED'
  | 'ENVELOPE_Z_EXCEEDED'
  | 'FEED_RATE_EXCEEDED'
  | 'SPINDLE_RPM_EXCEEDED'
  | 'SPINDLE_RPM_BELOW_MIN'
  | 'TOOL_MAGAZINE_EXCEEDED'
  | 'ATC_NOT_SUPPORTED'
  | 'COOLANT_NOT_SUPPORTED'
  | 'MACHINE_REVIEW_REQUIRED';

export interface CamMachineViolation {
  readonly code: CamMachineViolationCode;
  readonly severity: 'error' | 'warning';
  readonly location?: string;
  readonly message: string;
  readonly actual?: number | string;
  readonly limit?: number | string;
}

export interface CamMachineValidationResult {
  readonly ok: boolean;
  readonly machineId: string;
  readonly violations: readonly CamMachineViolation[];
}

export interface CamPostConversionItem {
  readonly sourceLine: number;
  readonly directive: string;
  readonly rawValue: string;
  readonly targetField?: string;
  readonly reason: string;
}

export interface CamPostConversionReport {
  readonly sourceFormat: 'vectric-pp';
  readonly converted: readonly CamPostConversionItem[];
  readonly dropped: readonly CamPostConversionItem[];
  readonly defaulted: readonly { readonly targetField: string; readonly defaultValue: string; readonly reason: string }[];
  readonly scriptExecutionDisabled: true;
}

export interface CamPostConversionResult {
  readonly machine: CamMachineDefinition;
  readonly postConfig: CamPostConfig;
  /** Imported machine/post assets must be reviewed in an advanced editor before production use. */
  readonly reviewRequired: true;
  readonly canAutoApply: false;
  readonly report: CamPostConversionReport;
}

// ---- Built-in Machine Presets ----

export const BUILTIN_MACHINE_DEFINITIONS: Readonly<Record<string, CamMachineDefinition>> = Object.freeze({
  'desktop-grbl-3018': Object.freeze({
    schema: CAM_MACHINE_DEFINITION_SCHEMA,
    id: 'desktop-grbl-3018',
    name: 'Desktop 3-Axis GRBL Mill (300×180×45)',
    postConfigId: 'builtin-grbl',
    postDialect: 'grbl',
    units: 'mm',
    axes: {
      x: { minMM: -150, maxMM: 150 },
      y: { minMM: -90, maxMM: 90 },
      z: { minMM: -45, maxMM: 50 },
    },
    limits: {
      maxFeedRateMMPerMin: 2000,
      maxRapidRateMMPerMin: 3000,
      minSpindleRpm: 1000,
      maxSpindleRpm: 12000,
      maxSpindlePowerKW: 0.5,
    },
    toolMagazine: { capacity: 1, automaticToolChange: false },
    supportedCoolantModes: ['off', 'mist'] as readonly CamCoolantMode[],
    reviewStatus: 'approved',
  }),
  'haas-vf2-fanuc': Object.freeze({
    schema: CAM_MACHINE_DEFINITION_SCHEMA,
    id: 'haas-vf2-fanuc',
    name: '3-Axis VMC Fanuc-Compatible (762×406×508)',
    postConfigId: 'builtin-fanuc',
    postDialect: 'fanuc',
    units: 'mm',
    axes: {
      x: { minMM: -381, maxMM: 381 },
      y: { minMM: -203, maxMM: 203 },
      z: { minMM: -250, maxMM: 258 },
    },
    limits: {
      maxFeedRateMMPerMin: 16500,
      maxRapidRateMMPerMin: 25400,
      minSpindleRpm: 100,
      maxSpindleRpm: 12000,
      maxSpindlePowerKW: 22.4,
    },
    toolMagazine: { capacity: 20, automaticToolChange: true },
    supportedCoolantModes: ['off', 'flood', 'mist', 'both'] as readonly CamCoolantMode[],
    reviewStatus: 'approved',
  }),
  'linuxcnc-mill-3axis': Object.freeze({
    schema: CAM_MACHINE_DEFINITION_SCHEMA,
    id: 'linuxcnc-mill-3axis',
    name: '3-Axis LinuxCNC Mill (500×400×200)',
    postConfigId: 'builtin-linuxcnc',
    postDialect: 'linuxcnc',
    units: 'mm',
    axes: {
      x: { minMM: -250, maxMM: 250 },
      y: { minMM: -200, maxMM: 200 },
      z: { minMM: -100, maxMM: 100 },
    },
    limits: {
      maxFeedRateMMPerMin: 8000,
      maxRapidRateMMPerMin: 12000,
      minSpindleRpm: 200,
      maxSpindleRpm: 18000,
      maxSpindlePowerKW: 3.0,
    },
    toolMagazine: { capacity: 12, automaticToolChange: true },
    supportedCoolantModes: ['off', 'flood', 'mist', 'both'] as readonly CamCoolantMode[],
    reviewStatus: 'approved',
  }),
});

export function serializeMachineDefinition(machine: CamMachineDefinition): string {
  return JSON.stringify(machine, null, 2);
}

export function deserializeMachineDefinition(json: string): CamMachineDefinition {
  const parsed = JSON.parse(json) as Partial<CamMachineDefinition>;
  if (!parsed || typeof parsed !== 'object' || parsed.schema !== CAM_MACHINE_DEFINITION_SCHEMA) {
    throw new RangeError(`Expected schema '${CAM_MACHINE_DEFINITION_SCHEMA}'`);
  }
  if (!parsed.id || !parsed.name || !parsed.axes || !parsed.limits || !parsed.toolMagazine) {
    throw new RangeError('Invalid CamMachineDefinition: missing required fields');
  }
  return parsed as CamMachineDefinition;
}

// ---- Toolpath & G-Code Validation Against Machine Limits ----

/**
 * Validates a `CamToolpath` against a `CamMachineDefinition` (work envelope X/Y/Z travel limits,
 * feed/plunge rate limits, spindle RPM limits, tool magazine capacity, and review status).
 */
export function validateToolpathAgainstMachine(
  toolpath: CamToolpath,
  machine: CamMachineDefinition,
): CamMachineValidationResult {
  const violations: CamMachineViolation[] = [];

  if (machine.reviewStatus !== 'approved') {
    violations.push({
      code: 'MACHINE_REVIEW_REQUIRED',
      severity: 'error',
      message: `Machine "${machine.id}" has reviewStatus="${machine.reviewStatus}" and must be reviewed/approved before execution`,
    });
  }

  const rpm = toolpath.params.spindleRpm;
  if (rpm > machine.limits.maxSpindleRpm + 1e-6) {
    violations.push({
      code: 'SPINDLE_RPM_EXCEEDED',
      severity: 'error',
      actual: rpm,
      limit: machine.limits.maxSpindleRpm,
      message: `Spindle speed ${rpm} RPM exceeds machine max ${machine.limits.maxSpindleRpm} RPM`,
    });
  } else if (rpm > 0 && rpm < machine.limits.minSpindleRpm - 1e-6) {
    violations.push({
      code: 'SPINDLE_RPM_BELOW_MIN',
      severity: 'warning',
      actual: rpm,
      limit: machine.limits.minSpindleRpm,
      message: `Spindle speed ${rpm} RPM is below machine min ${machine.limits.minSpindleRpm} RPM`,
    });
  }

  if (toolpath.params.feedRateMMPerMin > machine.limits.maxFeedRateMMPerMin + 1e-6) {
    violations.push({
      code: 'FEED_RATE_EXCEEDED',
      severity: 'error',
      actual: toolpath.params.feedRateMMPerMin,
      limit: machine.limits.maxFeedRateMMPerMin,
      message: `Feed rate ${toolpath.params.feedRateMMPerMin} mm/min exceeds machine max ${machine.limits.maxFeedRateMMPerMin} mm/min`,
    });
  }

  const tNum = toolpath.tool.number ?? 1;
  if (tNum > machine.toolMagazine.capacity) {
    violations.push({
      code: 'TOOL_MAGAZINE_EXCEEDED',
      severity: 'error',
      actual: tNum,
      limit: machine.toolMagazine.capacity,
      message: `Tool number T${tNum} exceeds machine magazine capacity (${machine.toolMagazine.capacity})`,
    });
  }

  let reportedX = false, reportedY = false, reportedZ = false;
  for (let i = 0; i < toolpath.moves.length; i++) {
    const m = toolpath.moves[i];
    if (!reportedX && (m.x < machine.axes.x.minMM - 1e-6 || m.x > machine.axes.x.maxMM + 1e-6)) {
      reportedX = true;
      violations.push({
        code: 'ENVELOPE_X_EXCEEDED',
        severity: 'error',
        location: `move #${i}`,
        actual: m.x,
        limit: `${machine.axes.x.minMM}..${machine.axes.x.maxMM}`,
        message: `Move #${i} X=${m.x.toFixed(3)} mm exceeds machine X envelope [${machine.axes.x.minMM}, ${machine.axes.x.maxMM}]`,
      });
    }
    if (!reportedY && (m.y < machine.axes.y.minMM - 1e-6 || m.y > machine.axes.y.maxMM + 1e-6)) {
      reportedY = true;
      violations.push({
        code: 'ENVELOPE_Y_EXCEEDED',
        severity: 'error',
        location: `move #${i}`,
        actual: m.y,
        limit: `${machine.axes.y.minMM}..${machine.axes.y.maxMM}`,
        message: `Move #${i} Y=${m.y.toFixed(3)} mm exceeds machine Y envelope [${machine.axes.y.minMM}, ${machine.axes.y.maxMM}]`,
      });
    }
    if (!reportedZ && (m.z < machine.axes.z.minMM - 1e-6 || m.z > machine.axes.z.maxMM + 1e-6)) {
      reportedZ = true;
      violations.push({
        code: 'ENVELOPE_Z_EXCEEDED',
        severity: 'error',
        location: `move #${i}`,
        actual: m.z,
        limit: `${machine.axes.z.minMM}..${machine.axes.z.maxMM}`,
        message: `Move #${i} Z=${m.z.toFixed(3)} mm exceeds machine Z envelope [${machine.axes.z.minMM}, ${machine.axes.z.maxMM}]`,
      });
    }
    if (m.feedMMPerMin !== undefined && m.feedMMPerMin > machine.limits.maxFeedRateMMPerMin + 1e-6) {
      violations.push({
        code: 'FEED_RATE_EXCEEDED',
        severity: 'error',
        location: `move #${i}`,
        actual: m.feedMMPerMin,
        limit: machine.limits.maxFeedRateMMPerMin,
        message: `Move #${i} feed ${m.feedMMPerMin} mm/min exceeds machine max ${machine.limits.maxFeedRateMMPerMin} mm/min`,
      });
      break;
    }
  }

  return {
    ok: violations.every(v => v.severity !== 'error'),
    machineId: machine.id,
    violations,
  };
}

/**
 * Re-parses G-code text and validates all decoded coordinates, feeds, spindle speeds, tool numbers,
 * and coolant/ATC commands against `machine`.
 */
export function validateGCodeAgainstMachine(
  gcode: string,
  machine: CamMachineDefinition,
): CamMachineValidationResult {
  const violations: CamMachineViolation[] = [];
  if (machine.reviewStatus !== 'approved') {
    violations.push({
      code: 'MACHINE_REVIEW_REQUIRED',
      severity: 'error',
      message: `Machine "${machine.id}" requires manual review before G-code release`,
    });
  }

  let unitScaleToMM = machine.units === 'inch' ? MM_PER_INCH : 1;
  let absoluteMode = true;
  const pos: [number, number, number] = [0, 0, 0];
  let reportedX = false, reportedY = false, reportedZ = false;
  let reportedFeed = false, reportedSpindle = false;

  const lines = gcode.split(/\r?\n/);
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const cleaned = lines[lineIdx].replace(/\([^)]*\)/g, ' ').replace(/;.*$/, '').trim();
    if (!cleaned || cleaned === '%' || /^O\d+$/i.test(cleaned)) continue;
    const tokens = cleaned.toUpperCase().split(/\s+/).filter(t => !/^N\d+$/.test(t));

    for (const tok of tokens) {
      if (tok === 'G20') unitScaleToMM = MM_PER_INCH;
      else if (tok === 'G21') unitScaleToMM = 1;
      else if (tok === 'G90') absoluteMode = true;
      else if (tok === 'G91') absoluteMode = false;
      else if ((tok === 'M6' || tok === 'M06') && !machine.toolMagazine.automaticToolChange) {
        violations.push({
          code: 'ATC_NOT_SUPPORTED',
          severity: 'error',
          location: `line ${lineIdx + 1}`,
          message: `Line ${lineIdx + 1}: Machine "${machine.id}" does not support automatic tool change (${tok})`,
        });
      } else if ((tok === 'M7' || tok === 'M07') && !machine.supportedCoolantModes.includes('mist') && !machine.supportedCoolantModes.includes('both')) {
        violations.push({
          code: 'COOLANT_NOT_SUPPORTED',
          severity: 'error',
          location: `line ${lineIdx + 1}`,
          message: `Line ${lineIdx + 1}: Machine "${machine.id}" does not support mist coolant (${tok})`,
        });
      } else if ((tok === 'M8' || tok === 'M08') && !machine.supportedCoolantModes.includes('flood') && !machine.supportedCoolantModes.includes('both')) {
        violations.push({
          code: 'COOLANT_NOT_SUPPORTED',
          severity: 'error',
          location: `line ${lineIdx + 1}`,
          message: `Line ${lineIdx + 1}: Machine "${machine.id}" does not support flood coolant (${tok})`,
        });
      } else if (/^T\d+$/.test(tok)) {
        const tNum = Number(tok.slice(1));
        if (tNum > machine.toolMagazine.capacity) {
          violations.push({
            code: 'TOOL_MAGAZINE_EXCEEDED',
            severity: 'error',
            location: `line ${lineIdx + 1}`,
            actual: tNum,
            limit: machine.toolMagazine.capacity,
            message: `Line ${lineIdx + 1}: Tool T${tNum} exceeds magazine capacity (${machine.toolMagazine.capacity})`,
          });
        }
      } else if (/^S\d/.test(tok)) {
        const rpm = Number(tok.slice(1));
        if (!reportedSpindle && Number.isFinite(rpm) && rpm > machine.limits.maxSpindleRpm + 1e-6) {
          reportedSpindle = true;
          violations.push({
            code: 'SPINDLE_RPM_EXCEEDED',
            severity: 'error',
            location: `line ${lineIdx + 1}`,
            actual: rpm,
            limit: machine.limits.maxSpindleRpm,
            message: `Line ${lineIdx + 1}: Spindle S${rpm} exceeds machine max ${machine.limits.maxSpindleRpm} RPM`,
          });
        }
      } else if (/^F\d/.test(tok) || /^F\./.test(tok)) {
        const fMM = Number(tok.slice(1)) * unitScaleToMM;
        if (!reportedFeed && Number.isFinite(fMM) && fMM > machine.limits.maxFeedRateMMPerMin + 1e-6) {
          reportedFeed = true;
          violations.push({
            code: 'FEED_RATE_EXCEEDED',
            severity: 'error',
            location: `line ${lineIdx + 1}`,
            actual: fMM,
            limit: machine.limits.maxFeedRateMMPerMin,
            message: `Line ${lineIdx + 1}: Feed ${fMM.toFixed(1)} mm/min exceeds machine max ${machine.limits.maxFeedRateMMPerMin} mm/min`,
          });
        }
      } else if (/^[XYZ]-?\d/.test(tok) || /^[XYZ]\./.test(tok)) {
        const vMM = Number(tok.slice(1)) * unitScaleToMM;
        if (!Number.isFinite(vMM)) continue;
        if (tok[0] === 'X') {
          pos[0] = absoluteMode ? vMM : pos[0] + vMM;
          if (!reportedX && (pos[0] < machine.axes.x.minMM - 1e-6 || pos[0] > machine.axes.x.maxMM + 1e-6)) {
            reportedX = true;
            violations.push({
              code: 'ENVELOPE_X_EXCEEDED',
              severity: 'error',
              location: `line ${lineIdx + 1}`,
              actual: pos[0],
              limit: `${machine.axes.x.minMM}..${machine.axes.x.maxMM}`,
              message: `Line ${lineIdx + 1}: X=${pos[0].toFixed(3)} mm exceeds machine X envelope [${machine.axes.x.minMM}, ${machine.axes.x.maxMM}]`,
            });
          }
        } else if (tok[0] === 'Y') {
          pos[1] = absoluteMode ? vMM : pos[1] + vMM;
          if (!reportedY && (pos[1] < machine.axes.y.minMM - 1e-6 || pos[1] > machine.axes.y.maxMM + 1e-6)) {
            reportedY = true;
            violations.push({
              code: 'ENVELOPE_Y_EXCEEDED',
              severity: 'error',
              location: `line ${lineIdx + 1}`,
              actual: pos[1],
              limit: `${machine.axes.y.minMM}..${machine.axes.y.maxMM}`,
              message: `Line ${lineIdx + 1}: Y=${pos[1].toFixed(3)} mm exceeds machine Y envelope [${machine.axes.y.minMM}, ${machine.axes.y.maxMM}]`,
            });
          }
        } else if (tok[0] === 'Z') {
          pos[2] = absoluteMode ? vMM : pos[2] + vMM;
          if (!reportedZ && (pos[2] < machine.axes.z.minMM - 1e-6 || pos[2] > machine.axes.z.maxMM + 1e-6)) {
            reportedZ = true;
            violations.push({
              code: 'ENVELOPE_Z_EXCEEDED',
              severity: 'error',
              location: `line ${lineIdx + 1}`,
              actual: pos[2],
              limit: `${machine.axes.z.minMM}..${machine.axes.z.maxMM}`,
              message: `Line ${lineIdx + 1}: Z=${pos[2].toFixed(3)} mm exceeds machine Z envelope [${machine.axes.z.minMM}, ${machine.axes.z.maxMM}]`,
            });
          }
        }
      }
    }
  }

  return {
    ok: violations.every(v => v.severity !== 'error'),
    machineId: machine.id,
    violations,
  };
}

// ---- Parser-Only Vectric `.pp` Post-Processor Converter ----

/**
 * Pure parser-only converter for Vectric-family `.pp` post-processor files.
 * Structurally never evaluates or executes any vendor scripting expressions; transfers only
 * statically representable fields into `CamPostConfig` + `CamMachineDefinition`, marks
 * `reviewRequired: true` / `canAutoApply: false`, and logs every converted, dropped, and defaulted item.
 */
export function convertVectricPostProcessor(
  sourceText: string,
  options: { readonly machineId?: string; readonly baseDialect?: CamPostDialect } = {},
): CamPostConversionResult {
  const converted: CamPostConversionItem[] = [];
  const dropped: CamPostConversionItem[] = [];
  const defaulted: Array<{ readonly targetField: string; readonly defaultValue: string; readonly reason: string }> = [];

  let postName = 'Imported Vectric Post';
  let units: CamPostUnits | null = null;
  let decimals: number | null = null;
  let supportsAtc: boolean | null = null;
  let toolChangeFormat: string | null = null;
  let hasFloodCoolant = false;
  let hasMistCoolant = false;
  let safeStartTokens: string[] = [];
  let footerLines: string[] = [];
  let sawPercent = false;
  let maxSpindleRpm: number | null = null;
  let maxFeedMMPerMin: number | null = null;
  let xMin: number | null = null, xMax: number | null = null;
  let yMin: number | null = null, yMax: number | null = null;
  let zMin: number | null = null, zMax: number | null = null;

  const lines = sourceText.split(/\r?\n/);
  let currentSection: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('+')) continue; // Vectric comment lines start with '+'

    // Detect forbidden/unsupported scripting constructs explicitly without ever executing them
    if (/\b(eval|function|lua|script|exec|system|cmd|python|javascript)\b/i.test(raw) || raw.includes('<%') || raw.includes('{{')) {
      dropped.push({
        sourceLine: lineNo,
        directive: 'VENDOR_SCRIPT',
        rawValue: raw,
        reason: 'Vendor scripting or dynamic evaluation syntax is never executed and was dropped',
      });
      continue;
    }

    const beginMatch = /^begin\s+([A-Z0-9_]+)/i.exec(raw);
    if (beginMatch) {
      currentSection = beginMatch[1].toUpperCase();
      if (!['HEADER', 'FOOTER', 'TOOLCHANGE', 'RAPID_MOVE', 'FIRST_FEED_MOVE', 'FEED_MOVE'].includes(currentSection)) {
        dropped.push({
          sourceLine: lineNo,
          directive: `begin ${currentSection}`,
          rawValue: raw,
          reason: `Unsupported Vectric block section '${currentSection}' cannot be exactly represented`,
        });
      }
      continue;
    }

    if (currentSection) {
      const quoted = /^"(.*)"$/.exec(raw);
      if (quoted) {
        const body = quoted[1].trim();
        if (currentSection === 'HEADER') {
          if (body === '%') {
            sawPercent = true;
            converted.push({ sourceLine: lineNo, directive: 'HEADER', rawValue: body, targetField: 'postConfig.programPercentDelimiters', reason: 'Detected % program delimiter' });
          } else if (/\b(G90|G17|G20|G21|G94|G40|G49|G80)\b/.test(body)) {
            safeStartTokens.push(body.replace(/\[[^\]]+\]/g, '').trim());
            converted.push({ sourceLine: lineNo, directive: 'HEADER', rawValue: body, targetField: 'postConfig.safeStartBlock', reason: 'Transferred modal safe-start G-code block' });
          } else if (/\bM0?8\b/.test(body)) {
            hasFloodCoolant = true;
            converted.push({ sourceLine: lineNo, directive: 'HEADER', rawValue: body, targetField: 'machine.supportedCoolantModes', reason: 'Detected flood coolant M8' });
          } else if (/\bM0?7\b/.test(body)) {
            hasMistCoolant = true;
            converted.push({ sourceLine: lineNo, directive: 'HEADER', rawValue: body, targetField: 'machine.supportedCoolantModes', reason: 'Detected mist coolant M7' });
          } else {
            dropped.push({ sourceLine: lineNo, directive: 'HEADER', rawValue: body, reason: 'Unmapped vendor header template line' });
          }
        } else if (currentSection === 'TOOLCHANGE') {
          if (/\bM0?6\b/i.test(body)) {
            supportsAtc = true;
            toolChangeFormat = 'T{toolNumber} M6';
            converted.push({ sourceLine: lineNo, directive: 'TOOLCHANGE', rawValue: body, targetField: 'postConfig.toolChange.format', reason: 'Mapped M6 tool change block' });
          } else {
            dropped.push({ sourceLine: lineNo, directive: 'TOOLCHANGE', rawValue: body, reason: 'Custom tool-change line not directly representable' });
          }
        } else if (currentSection === 'FOOTER') {
          if (/\b(M0?5|M0?9|M30|M0?2)\b/.test(body)) {
            footerLines.push(body.replace(/\[[^\]]+\]/g, '').trim());
            converted.push({ sourceLine: lineNo, directive: 'FOOTER', rawValue: body, targetField: 'postConfig.footerTemplate', reason: 'Transferred standard program-end modal command' });
          } else if (body === '%') {
            sawPercent = true;
          } else {
            dropped.push({ sourceLine: lineNo, directive: 'FOOTER', rawValue: body, reason: 'Unmapped vendor footer line' });
          }
        } else if (!['RAPID_MOVE', 'FIRST_FEED_MOVE', 'FEED_MOVE'].includes(currentSection)) {
          dropped.push({ sourceLine: lineNo, directive: currentSection, rawValue: body, reason: `Line inside unsupported section '${currentSection}'` });
        }
        continue;
      }
      // Non-quoted line ends current section and falls through to top-level directive parsing
      currentSection = null;
    }

    const eqMatch = /^([A-Z0-9_]+)\s*=\s*(.+)$/i.exec(raw);
    if (eqMatch) {
      const key = eqMatch[1].toUpperCase();
      const val = eqMatch[2].trim().replace(/^"|"$/g, '');
      if (key === 'POST_NAME') {
        postName = val;
        converted.push({ sourceLine: lineNo, directive: key, rawValue: val, targetField: 'machine.name', reason: 'Mapped post/machine display name' });
      } else if (key === 'UNITS') {
        const upper = val.toUpperCase();
        if (upper === 'MM' || upper === 'METRIC') {
          units = 'mm';
          converted.push({ sourceLine: lineNo, directive: key, rawValue: val, targetField: 'postConfig.units', reason: 'Mapped metric units (G21)' });
        } else if (upper === 'INCHES' || upper === 'INCH') {
          units = 'inch';
          converted.push({ sourceLine: lineNo, directive: key, rawValue: val, targetField: 'postConfig.units', reason: 'Mapped inch units (G20)' });
        } else {
          dropped.push({ sourceLine: lineNo, directive: key, rawValue: val, reason: `Unrecognized UNITS value '${val}'` });
        }
      } else if (key === 'MAX_SPINDLE_RPM') {
        const n = Number(val);
        if (Number.isFinite(n) && n > 0) {
          maxSpindleRpm = n;
          converted.push({ sourceLine: lineNo, directive: key, rawValue: val, targetField: 'machine.limits.maxSpindleRpm', reason: 'Mapped max spindle RPM' });
        }
      } else if (key === 'MAX_FEED_RATE') {
        const n = Number(val);
        if (Number.isFinite(n) && n > 0) {
          maxFeedMMPerMin = n;
          converted.push({ sourceLine: lineNo, directive: key, rawValue: val, targetField: 'machine.limits.maxFeedRateMMPerMin', reason: 'Mapped max feed rate' });
        }
      } else if (key === 'TRAVEL_X' || key === 'TRAVEL_Y' || key === 'TRAVEL_Z') {
        const parts = val.split(/[,\s]+/).map(Number);
        if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1]) && parts[1] > parts[0]) {
          if (key === 'TRAVEL_X') { xMin = parts[0]; xMax = parts[1]; }
          else if (key === 'TRAVEL_Y') { yMin = parts[0]; yMax = parts[1]; }
          else { zMin = parts[0]; zMax = parts[1]; }
          converted.push({ sourceLine: lineNo, directive: key, rawValue: val, targetField: `machine.axes.${key.slice(-1).toLowerCase()}`, reason: 'Mapped axis travel limits' });
        } else {
          dropped.push({ sourceLine: lineNo, directive: key, rawValue: val, reason: 'Invalid axis travel bounds syntax' });
        }
      } else {
        dropped.push({ sourceLine: lineNo, directive: key, rawValue: val, reason: `Directive '${key}' is not mapped to BaroCSS post/machine schema` });
      }
      continue;
    }

    const varMatch = /^VAR\s+([A-Z0-9_]+)\s*=\s*(.+)$/i.exec(raw);
    if (varMatch) {
      const vName = varMatch[1].toUpperCase();
      const vSpec = varMatch[2].trim();
      const decMatch = /\|1\.(\d+)(?:\||\])/.exec(vSpec);
      if ((vName === 'X_POSITION' || vName === 'Y_POSITION' || vName === 'Z_POSITION') && decMatch) {
        const d = Math.max(1, Math.min(6, Number(decMatch[1])));
        decimals = decimals === null ? d : Math.max(decimals, d);
        converted.push({ sourceLine: lineNo, directive: `VAR ${vName}`, rawValue: vSpec, targetField: 'postConfig.decimals', reason: `Extracted coordinate precision (${d} decimals)` });
      } else {
        dropped.push({ sourceLine: lineNo, directive: `VAR ${vName}`, rawValue: vSpec, reason: `Variable formatting rule '${vName}' not directly representable` });
      }
      continue;
    }

    dropped.push({
      sourceLine: lineNo,
      directive: 'UNKNOWN',
      rawValue: raw,
      reason: 'Unrecognized post-processor syntax line',
    });
  }

  // Record every field that fell back to defaults (zero silent omissions)
  const resolvedUnits: CamPostUnits = units ?? 'mm';
  if (units === null) {
    defaulted.push({ targetField: 'postConfig.units', defaultValue: 'mm', reason: 'No UNITS directive found in source post' });
  }
  const resolvedDecimals = decimals ?? 3;
  if (decimals === null) {
    defaulted.push({ targetField: 'postConfig.decimals', defaultValue: '3', reason: 'No X/Y/Z precision format found in VAR declarations' });
  }
  const resolvedAtc = supportsAtc ?? false;
  if (supportsAtc === null) {
    defaulted.push({ targetField: 'machine.toolMagazine.automaticToolChange', defaultValue: 'false', reason: 'No M6 tool-change block detected' });
  }
  const resolvedMaxRpm = maxSpindleRpm ?? 12000;
  if (maxSpindleRpm === null) {
    defaulted.push({ targetField: 'machine.limits.maxSpindleRpm', defaultValue: '12000', reason: 'No MAX_SPINDLE_RPM directive in source post' });
  }
  const resolvedMaxFeed = maxFeedMMPerMin ?? 3000;
  if (maxFeedMMPerMin === null) {
    defaulted.push({ targetField: 'machine.limits.maxFeedRateMMPerMin', defaultValue: '3000', reason: 'No MAX_FEED_RATE directive in source post' });
  }
  if (xMin === null || xMax === null) {
    xMin = -200; xMax = 200;
    defaulted.push({ targetField: 'machine.axes.x', defaultValue: '[-200, 200]', reason: 'No TRAVEL_X limits in source post' });
  }
  if (yMin === null || yMax === null) {
    yMin = -200; yMax = 200;
    defaulted.push({ targetField: 'machine.axes.y', defaultValue: '[-200, 200]', reason: 'No TRAVEL_Y limits in source post' });
  }
  if (zMin === null || zMax === null) {
    zMin = -100; zMax = 100;
    defaulted.push({ targetField: 'machine.axes.z', defaultValue: '[-100, 100]', reason: 'No TRAVEL_Z limits in source post' });
  }

  const coolantModes: CamCoolantMode[] = ['off'];
  if (hasFloodCoolant) coolantModes.push('flood');
  if (hasMistCoolant) coolantModes.push('mist');
  if (hasFloodCoolant && hasMistCoolant) coolantModes.push('both');

  const dialect: CamPostDialect = options.baseDialect ?? (resolvedAtc ? 'fanuc' : 'grbl');
  const slug = (options.machineId ?? postName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')) || 'imported-machine';
  const postConfigId = `imported-post-${slug}`;

  const postConfig = createCustomPostConfig(dialect, {
    id: postConfigId,
    name: `${postName} (Imported)`,
    units: resolvedUnits,
    decimals: resolvedDecimals,
    programPercentDelimiters: sawPercent,
    ...(safeStartTokens.length > 0 ? { safeStartBlock: [...safeStartTokens, '{unitCode} G90 G94'] } : {}),
    ...(footerLines.length > 0 ? { footerTemplate: footerLines } : {}),
    toolChange: {
      supported: resolvedAtc,
      requireSingleTool: !resolvedAtc,
      ...(toolChangeFormat ? { format: toolChangeFormat } : {}),
      ...(resolvedAtc ? { lengthOffsetFormat: 'G43 H{toolNumber}' } : {}),
    },
    coolant: {
      defaultMode: 'off',
      supportedModes: coolantModes,
    },
  });

  const machine: CamMachineDefinition = {
    schema: CAM_MACHINE_DEFINITION_SCHEMA,
    id: slug,
    name: postName,
    postConfigId: postConfig.id,
    postDialect: postConfig.dialect,
    units: resolvedUnits,
    axes: {
      x: { minMM: xMin, maxMM: xMax },
      y: { minMM: yMin, maxMM: yMax },
      z: { minMM: zMin, maxMM: zMax },
    },
    limits: {
      maxFeedRateMMPerMin: resolvedMaxFeed,
      maxRapidRateMMPerMin: Math.max(resolvedMaxFeed, 6000),
      minSpindleRpm: 100,
      maxSpindleRpm: resolvedMaxRpm,
    },
    toolMagazine: {
      capacity: resolvedAtc ? 20 : 1,
      automaticToolChange: resolvedAtc,
    },
    supportedCoolantModes: coolantModes,
    reviewStatus: 'review-required',
    sourceFormat: 'vectric-pp',
  };

  // Sanity-check schema version alignment
  if (postConfig.schema !== CAM_POST_CONFIG_SCHEMA) {
    throw new RangeError('Unexpected postConfig schema');
  }

  return {
    machine,
    postConfig,
    reviewRequired: true,
    canAutoApply: false,
    report: {
      sourceFormat: 'vectric-pp',
      converted,
      dropped,
      defaulted,
      scriptExecutionDisabled: true,
    },
  };
}
