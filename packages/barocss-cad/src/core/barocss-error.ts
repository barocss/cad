import { isFiniteNum } from './kernel-ssot-utils.js';
// R7.3a (api-conventions.md §6): the kernel's one refusal shape — a stable code, the person-readable `[CODE] …`
// message, where it came from, and details. The facades (`@barocss/cad/api`, cad-model's) re-export this class;
// every error class of the kernel is one of these (KernelError below), so `instanceof BarocssError` catches any
// refusal of the package. Validators return `Problem[]` and never throw.
export type RefusalWhere = 'facade' | 'evaluate' | 'export';

/** Unit for numeric bounds carried by a structured `KernelDiagnostic`. */
export type KernelDiagnosticUnit = 'mm' | 'deg' | 'count' | 'ratio';

/**
 * Structured diagnostic payload carried on `BarocssError.details` / `KernelError.details` so downstream layers
 * (`cad-model` friendly error formatting, AI tool self-repair) can act on typed bounds, entity IDs, locations,
 * and recovery hints without parsing English error prose.
 */
export interface KernelDiagnostic {
  readonly diagnosticCode: string;
  readonly entityIds?: readonly string[];
  readonly measured?: number;
  readonly limit?: number;
  readonly unit?: KernelDiagnosticUnit;
  readonly location?: readonly [number, number, number];
  readonly recoveryHint?: string;
  readonly context?: Readonly<Record<string, unknown>>;
}

export type KernelErrorDetails = Record<string, unknown> & {
  readonly diagnostic?: KernelDiagnostic;
};

/** Structured diagnostic attached whenever an exact B-rep operation rejects faceted mesh faces (#30632). */
export const MESH_FACE_CONVERT_DIAGNOSTIC: KernelDiagnostic = Object.freeze({
  diagnosticCode: 'FACETED_MESH_FACE',
  recoveryHint: 'Convert the faceted mesh body to an exact B-rep with convert-mesh-to-cad before applying exact modeling operations.',
});

/** Runtime type guard for a structured `KernelDiagnostic` payload. */
export function isKernelDiagnostic(value: unknown): value is KernelDiagnostic {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const d = value as Record<string, unknown>;
  if (typeof d.diagnosticCode !== 'string' || !d.diagnosticCode) return false;
  if (d.entityIds !== undefined && (!Array.isArray(d.entityIds) || !d.entityIds.every(x => typeof x === 'string'))) return false;
  if (d.measured !== undefined && (typeof d.measured !== 'number' || !Number.isFinite(d.measured))) return false;
  if (d.limit !== undefined && (typeof d.limit !== 'number' || !Number.isFinite(d.limit))) return false;
  if (d.unit !== undefined && d.unit !== 'mm' && d.unit !== 'deg' && d.unit !== 'count' && d.unit !== 'ratio') return false;
  if (d.location !== undefined && (!Array.isArray(d.location) || d.location.length !== 3 || !d.location.every(x => isFiniteNum(x)))) return false;
  if (d.recoveryHint !== undefined && typeof d.recoveryHint !== 'string') return false;
  if (d.context !== undefined && (typeof d.context !== 'object' || d.context === null || Array.isArray(d.context))) return false;
  return true;
}

/** Extract a structured `KernelDiagnostic` from an error, a `details` record, or a diagnostic object directly. */
export function kernelDiagnosticOf(source: unknown): KernelDiagnostic | undefined {
  if (typeof source !== 'object' || source === null) return undefined;
  const details = source instanceof Error ? (source as { details?: unknown }).details : source;
  if (typeof details !== 'object' || details === null) return undefined;
  const nested = (details as { diagnostic?: unknown }).diagnostic;
  if (isKernelDiagnostic(nested)) return nested;
  return isKernelDiagnostic(details) ? details : undefined;
}

export class BarocssError extends Error {
  readonly code: string;
  readonly where?: string;
  /** What else the refusal carries: the core's own words, the feature it named, or a structured `diagnostic`. */
  readonly details?: KernelErrorDetails;
  constructor(code: string, message: string, where?: RefusalWhere, details?: KernelErrorDetails) {
    // (A core message that already carries its code, `n3: [TANGENT_FACES] edge …`, keeps its words once: the prefix is the code's place.)
    super(`[${code}] ${message.replace(`[${code}] `, '')}`);
    this.name = 'BarocssError'; this.code = code;
    if (where) this.where = where;
    if (details) this.details = details;
  }
}

/** A validator's finding: its code, the "[CODE] …" sentence, and where in the input (a field or a path), when it says. */
export interface Problem { readonly code: string; readonly message: string; readonly where?: string }

/**
 * The base of the kernel's own error classes (R7.3a, batch 1): a BarocssError with Error's constructor, so each class
 * keeps its name, its code and its message as written before (the fingerprint records them byte for byte). Each
 * class sets its `code` (and `name`), or passes it here with its details (the classes that had none take one named for the class); one
 * that sets no name stays an `Error` by name, as before. Batch 2 folds the classes into codes.
 */
export class KernelError extends BarocssError {
  constructor(message?: string, options?: { readonly cause?: unknown; readonly code?: string; readonly details?: KernelErrorDetails }) {
    super(options?.code ?? '', '', undefined, options?.details);
    this.name = 'Error'; this.message = message ?? '';
    // (No own `where`, nor `details` while unset: the class's own keys stay as they were.)
    Reflect.deleteProperty(this, 'where'); if (!options?.details) Reflect.deleteProperty(this, 'details');
    if (options && 'cause' in options) Object.defineProperty(this, 'cause', { value: options.cause, writable: true, configurable: true, enumerable: false });
  }
}

/**
 * A refusal of one kernel module (R7.3a batch 2: the per-module classes folded, D279): a BarocssError by name, its code,
 * its message as the module writes it, and `details.source` naming the module, which `isFrom` tells apart where codes
 * of two modules share a name.
 */
export function kernelRefusal(source: string, code: string, message: string, cause?: unknown, diagnostic?: KernelDiagnostic): KernelError {
  const details: KernelErrorDetails = diagnostic ? { source, diagnostic } : { source };
  const e = new KernelError(message, cause === undefined ? { code, details } : { code, details, cause });
  e.name = 'BarocssError';
  return e;
}
/** Whether something thrown is a refusal of the module named `source` (with its codes typed as `C`). */
export const isFrom = <C extends string>(e: unknown, source: string): e is KernelError & { readonly code: C } => e instanceof KernelError && e.details?.source === source;

/** Construct a structured `KernelDiagnostic` omitting undefined optional fields. */
export function makeDiagnostic(
  diagnosticCode: string,
  entityIds?: readonly string[],
  recoveryHint?: string,
  measured?: number,
  limit?: number,
  unit?: KernelDiagnosticUnit,
  location?: readonly [number, number, number],
  context?: Readonly<Record<string, unknown>>,
): KernelDiagnostic {
  return {
    diagnosticCode,
    ...(entityIds !== undefined ? { entityIds } : {}),
    ...(measured !== undefined ? { measured } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(unit !== undefined ? { unit } : {}),
    ...(location !== undefined ? { location } : {}),
    ...(recoveryHint !== undefined ? { recoveryHint } : {}),
    ...(context !== undefined ? { context } : {}),
  };
}
