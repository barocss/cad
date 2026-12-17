// MCP surface adapters for fatigue, modal, and linear buckling analyses (#3732).
// Wraps the existing @barocss/cad-cae solvers directly so MCP results match package calls 1:1.

import {
  solveLinearBuckling,
  solveStructuralModal,
  type LinearBucklingInput,
  type LinearBucklingResult,
  type StructuralModalInput,
  type StructuralModalResult,
} from './analysis/modal-buckling-fea.js';
import {
  evaluateVariableAmplitudeFatigue,
  type MeanStressCorrectionKind,
  type VariableAmplitudeFatigueResult,
  type VariableAmplitudeFatigueSpec,
} from './structural/fracture-fatigue.js';

export const CAE_MCP_REPORT_SCHEMA = 'barocss-cae-mcp-report' as const;
export const CAE_MCP_REPORT_VERSION = '1.0' as const;

export const CAE_MCP_TOOL_NAMES = [
  'analyze_fatigue',
  'analyze_modal',
  'analyze_buckling',
] as const;

export type CaeMcpToolName = (typeof CAE_MCP_TOOL_NAMES)[number];

export const CAE_MCP_REFUSAL_CODES = {
  UNKNOWN_TOOL: 'CAE_MCP_UNKNOWN_TOOL',
  EMPTY_STRESS_HISTORY: 'CAE_FATIGUE_EMPTY_STRESS_HISTORY',
  INVALID_STRESS_HISTORY: 'CAE_FATIGUE_INVALID_STRESS_HISTORY',
  INVALID_FATIGUE_PARAMS: 'CAE_FATIGUE_INVALID_PARAMS',
  INVALID_MODAL_INPUT: 'CAE_MODAL_INVALID_INPUT',
  INVALID_BUCKLING_INPUT: 'CAE_BUCKLING_INVALID_INPUT',
  SOLVER_FAILED: 'CAE_SOLVER_FAILED',
} as const;

export type CaeMcpRefusalCode =
  (typeof CAE_MCP_REFUSAL_CODES)[keyof typeof CAE_MCP_REFUSAL_CODES];

export interface CaeMcpRefusal {
  readonly code: CaeMcpRefusalCode;
  readonly message: string;
  readonly details?: Record<string, unknown>;
  readonly hint?: string;
}

export interface CaeMcpToolDescriptor {
  readonly name: CaeMcpToolName;
  readonly description: string;
  readonly whenToUse: string;
  readonly inputSchema: {
    readonly type: 'object';
    readonly required: readonly string[];
    readonly properties: Readonly<Record<string, unknown>>;
  };
}

export const CAE_MCP_TOOLS: readonly CaeMcpToolDescriptor[] = [
  {
    name: 'analyze_fatigue',
    description:
      'Run ASTM E1049 rainflow cycle counting, mean-stress correction, Basquin S-N life estimation, and Palmgren-Miner cumulative damage.',
    whenToUse:
      'Use after static stress analysis when cyclic or time-varying loads are present and fatigue life or Miner damage (D < 1.0) must be verified.',
    inputSchema: {
      type: 'object',
      required: ['stressHistoryMPa', 'ultimateStrengthMPa', 'basquinStrengthCoeffMPa', 'basquinExponentB'],
      properties: {
        stressHistoryMPa: { type: 'array', description: 'Non-empty uniaxial stress time-history in MPa.' },
        ultimateStrengthMPa: { type: 'number', description: 'Ultimate tensile strength Sut in MPa (> 0 for Goodman/Gerber).' },
        basquinStrengthCoeffMPa: { type: 'number', description: 'Basquin strength coefficient sigma_f\' in MPa (> 0).' },
        basquinExponentB: { type: 'number', description: 'Basquin exponent b (< 0).' },
        enduranceLimitMPa: { type: 'number', description: 'Optional endurance limit Se in MPa (>= 0).' },
        meanStressCorrection: {
          type: 'string',
          enum: ['goodman', 'gerber', 'morrow', 'none'],
          description: 'Mean stress correction model (default: goodman).',
        },
      },
    },
  },
  {
    name: 'analyze_modal',
    description:
      'Compute lowest natural frequencies, mass-normalized mode shapes, and effective mass participation ratios.',
    whenToUse:
      'Use when structural resonance, excitation frequency clearance, or vibration stiffness must be checked.',
    inputSchema: {
      type: 'object',
      required: ['mesh', 'material', 'fixedConstraints'],
      properties: {
        mesh: { type: 'object', description: 'FeaMesh3D volume mesh.' },
        material: { type: 'string', description: 'Material ID or FeaMaterialSpec object.' },
        fixedConstraints: { type: 'array', description: 'Fixed boundary constraints.' },
        modeCount: { type: 'number', description: 'Number of lowest modes to extract (positive integer, default 6).' },
        massFormulation: { type: 'string', enum: ['consistent', 'lumped'] },
      },
    },
  },
  {
    name: 'analyze_buckling',
    description:
      'Compute linear critical buckling load multipliers (lambda_cr) and buckling mode shapes under reference loads.',
    whenToUse:
      'Use for slender columns, thin walls, or compressive load cases where elastic instability may precede yielding.',
    inputSchema: {
      type: 'object',
      required: ['mesh', 'material', 'fixedConstraints', 'referenceLoads'],
      properties: {
        mesh: { type: 'object', description: 'FeaMesh3D volume mesh.' },
        material: { type: 'string', description: 'Material ID or FeaMaterialSpec object.' },
        fixedConstraints: { type: 'array', description: 'Fixed boundary constraints.' },
        referenceLoads: { type: 'array', description: 'Reference nodal load vectors.' },
        modeCount: { type: 'number', description: 'Number of lowest positive buckling modes (default 4).' },
      },
    },
  },
];

export type CaeMcpReport<T = unknown> =
  | {
      readonly schema: typeof CAE_MCP_REPORT_SCHEMA;
      readonly version: typeof CAE_MCP_REPORT_VERSION;
      readonly ok: true;
      readonly tool: CaeMcpToolName;
      readonly result: T;
      readonly warnings: readonly string[];
    }
  | {
      readonly schema: typeof CAE_MCP_REPORT_SCHEMA;
      readonly version: typeof CAE_MCP_REPORT_VERSION;
      readonly ok: false;
      readonly tool: string;
      readonly refusal: CaeMcpRefusal;
    };

function okReport<T>(tool: CaeMcpToolName, result: T, warnings: readonly string[] = []): CaeMcpReport<T> {
  return {
    schema: CAE_MCP_REPORT_SCHEMA,
    version: CAE_MCP_REPORT_VERSION,
    ok: true,
    tool,
    result,
    warnings,
  };
}

function refusalReport(
  tool: string,
  code: CaeMcpRefusalCode,
  message: string,
  options?: { details?: Record<string, unknown>; hint?: string },
): CaeMcpReport<never> {
  return {
    schema: CAE_MCP_REPORT_SCHEMA,
    version: CAE_MCP_REPORT_VERSION,
    ok: false,
    tool,
    refusal: {
      code,
      message,
      ...(options?.details ? { details: options.details } : {}),
      ...(options?.hint ? { hint: options.hint } : {}),
    },
  };
}

const MEAN_STRESS_METHODS: ReadonlySet<string> = new Set(['goodman', 'gerber', 'morrow', 'none']);

function runAnalyzeFatigue(rawArgs: Record<string, unknown>): CaeMcpReport<VariableAmplitudeFatigueResult> {
  const history = rawArgs.stressHistoryMPa;
  if (!Array.isArray(history) || history.length === 0) {
    return refusalReport(
      'analyze_fatigue',
      CAE_MCP_REFUSAL_CODES.EMPTY_STRESS_HISTORY,
      'stressHistoryMPa must be a non-empty array of finite numbers.',
      { hint: 'Provide at least 2 stress samples (e.g. [0, 120, -40, 80, 0]).' },
    );
  }
  for (let i = 0; i < history.length; i++) {
    if (typeof history[i] !== 'number' || !Number.isFinite(history[i])) {
      return refusalReport(
        'analyze_fatigue',
        CAE_MCP_REFUSAL_CODES.INVALID_STRESS_HISTORY,
        `stressHistoryMPa[${i}] must be a finite number.`,
        { details: { index: i, value: history[i] } },
      );
    }
  }
  const basquinCoeff = rawArgs.basquinStrengthCoeffMPa;
  const basquinB = rawArgs.basquinExponentB;
  if (typeof basquinCoeff !== 'number' || !Number.isFinite(basquinCoeff) || !(basquinCoeff > 0)) {
    return refusalReport(
      'analyze_fatigue',
      CAE_MCP_REFUSAL_CODES.INVALID_FATIGUE_PARAMS,
      'basquinStrengthCoeffMPa must be a finite positive number.',
      { details: { basquinStrengthCoeffMPa: basquinCoeff } },
    );
  }
  if (typeof basquinB !== 'number' || !Number.isFinite(basquinB) || !(basquinB < 0)) {
    return refusalReport(
      'analyze_fatigue',
      CAE_MCP_REFUSAL_CODES.INVALID_FATIGUE_PARAMS,
      'basquinExponentB must be a finite negative number.',
      { details: { basquinExponentB: basquinB } },
    );
  }
  const methodRaw = rawArgs.meanStressCorrection ?? 'goodman';
  if (typeof methodRaw !== 'string' || !MEAN_STRESS_METHODS.has(methodRaw)) {
    return refusalReport(
      'analyze_fatigue',
      CAE_MCP_REFUSAL_CODES.INVALID_FATIGUE_PARAMS,
      `Unsupported meanStressCorrection "${String(methodRaw)}".`,
      { hint: 'Use one of: goodman, gerber, morrow, none.' },
    );
  }
  const method = methodRaw as MeanStressCorrectionKind;
  const sut = rawArgs.ultimateStrengthMPa;
  if ((method === 'goodman' || method === 'gerber') && (typeof sut !== 'number' || !Number.isFinite(sut) || !(sut > 0))) {
    return refusalReport(
      'analyze_fatigue',
      CAE_MCP_REFUSAL_CODES.INVALID_FATIGUE_PARAMS,
      `Mean-stress correction "${method}" requires finite ultimateStrengthMPa > 0.`,
      { details: { ultimateStrengthMPa: sut, meanStressCorrection: method } },
    );
  }
  const endurance = rawArgs.enduranceLimitMPa;
  if (endurance !== undefined && (typeof endurance !== 'number' || !Number.isFinite(endurance) || endurance < 0)) {
    return refusalReport(
      'analyze_fatigue',
      CAE_MCP_REFUSAL_CODES.INVALID_FATIGUE_PARAMS,
      'enduranceLimitMPa must be a finite non-negative number when provided.',
      { details: { enduranceLimitMPa: endurance } },
    );
  }

  const spec: VariableAmplitudeFatigueSpec = {
    stressHistoryMPa: history as number[],
    ultimateStrengthMPa: typeof sut === 'number' ? sut : 0,
    basquinStrengthCoeffMPa: basquinCoeff,
    basquinExponentB: basquinB,
    ...(endurance !== undefined ? { enduranceLimitMPa: endurance } : {}),
    meanStressCorrection: method,
  };
  try {
    const result = evaluateVariableAmplitudeFatigue(spec);
    const warnings: string[] = [];
    if (result.damagePerBlock >= 1) {
      warnings.push(`Palmgren-Miner cumulative damage D=${result.damagePerBlock.toFixed(4)} >= 1.0 indicates fatigue failure within one load block.`);
    }
    return okReport('analyze_fatigue', result, warnings);
  } catch (error) {
    return refusalReport(
      'analyze_fatigue',
      CAE_MCP_REFUSAL_CODES.SOLVER_FAILED,
      error instanceof Error ? error.message : String(error),
    );
  }
}

function validateModeCount(raw: unknown): boolean {
  return raw === undefined || (typeof raw === 'number' && Number.isInteger(raw) && raw > 0);
}

function runAnalyzeModal(rawArgs: Record<string, unknown>): CaeMcpReport<StructuralModalResult> {
  if (!rawArgs.mesh || typeof rawArgs.mesh !== 'object') {
    return refusalReport(
      'analyze_modal',
      CAE_MCP_REFUSAL_CODES.INVALID_MODAL_INPUT,
      'Missing required "mesh" object for modal analysis.',
    );
  }
  if (!rawArgs.material) {
    return refusalReport(
      'analyze_modal',
      CAE_MCP_REFUSAL_CODES.INVALID_MODAL_INPUT,
      'Missing required "material" identifier or specification.',
    );
  }
  if (!Array.isArray(rawArgs.fixedConstraints) || rawArgs.fixedConstraints.length === 0) {
    return refusalReport(
      'analyze_modal',
      CAE_MCP_REFUSAL_CODES.INVALID_MODAL_INPUT,
      'fixedConstraints must be a non-empty array.',
    );
  }
  if (!validateModeCount(rawArgs.modeCount)) {
    return refusalReport(
      'analyze_modal',
      CAE_MCP_REFUSAL_CODES.INVALID_MODAL_INPUT,
      'modeCount must be a positive integer.',
      { details: { modeCount: rawArgs.modeCount } },
    );
  }
  try {
    const result = solveStructuralModal(rawArgs as unknown as StructuralModalInput);
    const warnings: string[] = [];
    if (!result.converged) {
      warnings.push(`Modal eigensolver did not reach tolerance after ${result.iterations} iterations (maxRelativeResidual=${result.maxRelativeResidual}).`);
    }
    return okReport('analyze_modal', result, warnings);
  } catch (error) {
    return refusalReport(
      'analyze_modal',
      CAE_MCP_REFUSAL_CODES.SOLVER_FAILED,
      error instanceof Error ? error.message : String(error),
    );
  }
}

function runAnalyzeBuckling(rawArgs: Record<string, unknown>): CaeMcpReport<LinearBucklingResult> {
  if (!rawArgs.mesh || typeof rawArgs.mesh !== 'object') {
    return refusalReport(
      'analyze_buckling',
      CAE_MCP_REFUSAL_CODES.INVALID_BUCKLING_INPUT,
      'Missing required "mesh" object for buckling analysis.',
    );
  }
  if (!rawArgs.material) {
    return refusalReport(
      'analyze_buckling',
      CAE_MCP_REFUSAL_CODES.INVALID_BUCKLING_INPUT,
      'Missing required "material" identifier or specification.',
    );
  }
  if (!Array.isArray(rawArgs.fixedConstraints) || rawArgs.fixedConstraints.length === 0) {
    return refusalReport(
      'analyze_buckling',
      CAE_MCP_REFUSAL_CODES.INVALID_BUCKLING_INPUT,
      'fixedConstraints must be a non-empty array.',
    );
  }
  if (!Array.isArray(rawArgs.referenceLoads) || rawArgs.referenceLoads.length === 0) {
    return refusalReport(
      'analyze_buckling',
      CAE_MCP_REFUSAL_CODES.INVALID_BUCKLING_INPUT,
      'referenceLoads must be a non-empty array.',
    );
  }
  if (!validateModeCount(rawArgs.modeCount)) {
    return refusalReport(
      'analyze_buckling',
      CAE_MCP_REFUSAL_CODES.INVALID_BUCKLING_INPUT,
      'modeCount must be a positive integer.',
      { details: { modeCount: rawArgs.modeCount } },
    );
  }
  try {
    const result = solveLinearBuckling(rawArgs as unknown as LinearBucklingInput);
    const warnings: string[] = [];
    if (!result.converged) {
      warnings.push(`Buckling eigensolver did not converge after ${result.iterations} iterations.`);
    }
    if (result.criticalLoadFactor < 1) {
      warnings.push(`Critical buckling load factor lambda_cr=${result.criticalLoadFactor.toFixed(4)} < 1.0 indicates buckling under reference load.`);
    }
    return okReport('analyze_buckling', result, warnings);
  } catch (error) {
    return refusalReport(
      'analyze_buckling',
      CAE_MCP_REFUSAL_CODES.SOLVER_FAILED,
      error instanceof Error ? error.message : String(error),
    );
  }
}

export function handleCaeAnalysisMcpTool(
  toolName: string,
  rawArgs: Record<string, unknown>,
): CaeMcpReport {
  switch (toolName) {
    case 'analyze_fatigue':
      return runAnalyzeFatigue(rawArgs);
    case 'analyze_modal':
      return runAnalyzeModal(rawArgs);
    case 'analyze_buckling':
      return runAnalyzeBuckling(rawArgs);
    default:
      return refusalReport(
        toolName,
        CAE_MCP_REFUSAL_CODES.UNKNOWN_TOOL,
        `Unknown CAE MCP analysis tool "${toolName}".`,
        { hint: `Use one of: ${CAE_MCP_TOOL_NAMES.join(', ')}.` },
      );
  }
}
