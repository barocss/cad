// Machine-readable script API reference generator derived from command registries (#4795).
// Pure TypeScript, zero heavy runtime imports.
import {
  KERNEL_LIMITS_REGISTRY,
  queryKernelLimits,
  type KernelLimitDomain,
  type KernelLimitEntry,
  type KernelLimitStatus,
  type QueryKernelLimitsInput,
  type QueryKernelLimitsReport,
} from './kernelLimits.ts';

export {
  KERNEL_LIMITS_REGISTRY,
  queryKernelLimits,
  type KernelLimitDomain,
  type KernelLimitEntry,
  type KernelLimitStatus,
  type QueryKernelLimitsInput,
  type QueryKernelLimitsReport,
};

export interface ScriptCommandParamSpec {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  readonly description?: string;
}

export interface ScriptCommandSpec {
  readonly id: string;
  readonly domain: string;
  readonly summary: string;
  readonly params: readonly ScriptCommandParamSpec[];
  readonly returnsHandle?: string;
  readonly example?: string;
}

export interface ScriptHandleRule {
  readonly prefix: string;
  readonly kind: string;
  readonly description: string;
}

export interface ScriptApiReference {
  readonly version: string;
  readonly syntax: readonly string[];
  readonly builtins: readonly string[];
  readonly handleRules: readonly ScriptHandleRule[];
  readonly commands: readonly ScriptCommandSpec[];
  readonly domains: readonly string[];
}

export interface BuildScriptApiReferenceOptions {
  readonly version?: string;
  readonly syntax?: readonly string[];
  readonly builtins?: readonly string[];
  readonly handleRules?: readonly ScriptHandleRule[];
}

export interface ScriptApiAlignmentReport {
  readonly aligned: boolean;
  readonly missingFromReference: readonly string[];
  readonly staleInReference: readonly string[];
}

export const DEFAULT_SCRIPT_SYNTAX: readonly string[] = Object.freeze([
  'Each statement invokes a registered command with a named parameter object.',
  'Statements execute sequentially in a single undoable transaction.',
  'Handles returned by earlier commands may be passed into downstream arguments.',
]);

export const DEFAULT_SCRIPT_BUILTINS: readonly string[] = Object.freeze([
  'measure',
  'select',
  'assert',
  'return',
]);

export const DEFAULT_SCRIPT_HANDLE_RULES: readonly ScriptHandleRule[] = Object.freeze([
  { prefix: 'sk_', kind: 'sketch', description: '2D sketch entity or profile handle.' },
  { prefix: 'body_', kind: 'solid', description: '3D B-Rep solid or surface body handle.' },
  { prefix: 'feat_', kind: 'feature', description: 'Parametric timeline feature handle.' },
  { prefix: 'inst_', kind: 'instance', description: 'Assembly component instance handle.' },
]);

export function buildScriptApiReference(
  commands: readonly ScriptCommandSpec[],
  options: BuildScriptApiReferenceOptions = {},
): ScriptApiReference {
  const seen = new Set<string>();
  const normalized: ScriptCommandSpec[] = [];

  for (const cmd of commands) {
    if (!cmd.id || typeof cmd.id !== 'string') {
      throw new RangeError('Script command id must be a non-empty string');
    }
    if (seen.has(cmd.id)) {
      throw new RangeError(`Duplicate script command id: ${cmd.id}`);
    }
    seen.add(cmd.id);
    normalized.push({
      id: cmd.id,
      domain: cmd.domain,
      summary: cmd.summary,
      params: [...cmd.params],
      ...(cmd.returnsHandle ? { returnsHandle: cmd.returnsHandle } : {}),
      ...(cmd.example ? { example: cmd.example } : {}),
    });
  }

  normalized.sort((a, b) => a.id.localeCompare(b.id));
  const domains = [...new Set(normalized.map((cmd) => cmd.domain))].sort((a, b) =>
    a.localeCompare(b),
  );

  return {
    version: options.version ?? '1.0.0',
    syntax: [...(options.syntax ?? DEFAULT_SCRIPT_SYNTAX)],
    builtins: [...(options.builtins ?? DEFAULT_SCRIPT_BUILTINS)],
    handleRules: [...(options.handleRules ?? DEFAULT_SCRIPT_HANDLE_RULES)],
    commands: normalized,
    domains,
  };
}

export function lookupScriptCommand(
  reference: ScriptApiReference,
  commandId: string,
): ScriptCommandSpec | null {
  for (const cmd of reference.commands) {
    if (cmd.id === commandId) return cmd;
  }
  return null;
}

export function verifyScriptApiReferenceAlignment(
  reference: ScriptApiReference,
  registeredIds: readonly string[],
): ScriptApiAlignmentReport {
  const refSet = new Set(reference.commands.map((cmd) => cmd.id));
  const regSet = new Set(registeredIds);

  const missingFromReference = [...regSet]
    .filter((id) => !refSet.has(id))
    .sort((a, b) => a.localeCompare(b));
  const staleInReference = [...refSet]
    .filter((id) => !regSet.has(id))
    .sort((a, b) => a.localeCompare(b));

  return {
    aligned: missingFromReference.length === 0 && staleInReference.length === 0,
    missingFromReference,
    staleInReference,
  };
}
