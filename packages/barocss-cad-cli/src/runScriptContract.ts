export type RunScriptProfile = 'core' | 'full';

export type RunScriptQueryName =
  | 'measure_distance'
  | 'measure_angle'
  | 'volume'
  | 'mass'
  | 'bbox'
  | 'requirements_check'
  | 'feature_props'
  | 'face_props';

export type RunScriptRejectionCode =
  | 'empty_script'
  | 'source_too_large'
  | 'call_limit_exceeded'
  | 'iteration_limit_exceeded'
  | 'forbidden_construct'
  | 'assembly_scope_disabled'
  | 'revision_mismatch'
  | 'profile_restricted';

export interface RunScriptLimits {
  readonly maxChars: number;
  readonly maxCalls: number;
  readonly maxIterations: number;
}

export interface RunScriptRequest {
  readonly source: string;
  readonly dryRun?: boolean;
  readonly expectedRevision?: number | string;
  readonly profile?: RunScriptProfile;
  readonly allowAssembly?: boolean;
}

export interface RunScriptRejection {
  readonly code: RunScriptRejectionCode;
  readonly message: string;
  readonly line: number | null;
  readonly atomic: true;
  readonly applied: false;
}

export interface RunScriptValidationResult {
  readonly ok: boolean;
  readonly dryRun: boolean;
  readonly profile: RunScriptProfile;
  readonly allowAssembly: boolean;
  readonly limits: RunScriptLimits;
  readonly charCount: number;
  readonly rejection: RunScriptRejection | null;
  readonly queriesUsed: readonly RunScriptQueryName[];
}

export const DEFAULT_RUN_SCRIPT_LIMITS: RunScriptLimits = {
  maxChars: 20_000,
  maxCalls: 200,
  maxIterations: 2_000,
};

export const RUN_SCRIPT_READONLY_QUERIES: readonly RunScriptQueryName[] = [
  'measure_distance',
  'measure_angle',
  'volume',
  'mass',
  'bbox',
  'requirements_check',
  'feature_props',
  'face_props',
];

const FORBIDDEN_PATTERNS: readonly { readonly pattern: RegExp; readonly label: string }[] = [
  { pattern: /\beval\s*\(/, label: 'raw eval()' },
  { pattern: /\bnew\s+Function\b/, label: 'Function constructor' },
  { pattern: /\b(?:require|import)\s*\(/, label: 'dynamic module loading' },
  { pattern: /\b(?:fetch|XMLHttpRequest|WebSocket)\b/, label: 'direct network access' },
  { pattern: /\b(?:fs|child_process|process)\s*\./, label: 'host runtime/filesystem access' },
];

const ASSEMBLY_CALL_PATTERN =
  /(?:\bassembly\s*\.|\b(?:add_part|place_part|add_mate|lock_part|pattern_part|cut_parts|add_assembly_step)\b)/;

function reject(
  code: RunScriptRejectionCode,
  message: string,
  line: number | null,
): RunScriptRejection {
  return { code, message, line, atomic: true, applied: false };
}

function stripLineCommentAndStrings(line: string): string {
  let inSingle = false;
  let inDouble = false;
  let out = '';
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '\\' && (inSingle || inDouble)) {
      out += '  ';
      i += 1;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      out += ch;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      out += ch;
      continue;
    }
    if (ch === '/' && line[i + 1] === '/' && !inSingle && !inDouble) {
      return out;
    }
    out += inSingle || inDouble ? ' ' : ch;
  }
  return out;
}

function findPatternLine(lines: readonly string[], pattern: RegExp): number | null {
  for (let i = 0; i < lines.length; i += 1) {
    if (pattern.test(stripLineCommentAndStrings(lines[i]))) return i + 1;
  }
  return null;
}

/**
 * Returns whether the structured `run_script` MCP tool is exposed for the given profile.
 * Under `core` profile, `run_script` is restricted to keep the default surface minimal;
 * under `full` profile it is enabled.
 */
export function isRunScriptExposed(profile: RunScriptProfile): boolean {
  return profile === 'full';
}

/**
 * Returns whether a query identifier belongs to the read-only query whitelist
 * that scripts may store in variables and branch on.
 */
export function isReadOnlyScriptQuery(name: string): name is RunScriptQueryName {
  return (RUN_SCRIPT_READONLY_QUERIES as readonly string[]).includes(name);
}

/**
 * Validates a structured MCP `run_script` request against profile exposure,
 * revision pinning, execution limits, and permission boundaries before dispatch.
 */
export function validateRunScriptRequest(
  request: RunScriptRequest,
  currentRevision: number | string,
  limits: RunScriptLimits = DEFAULT_RUN_SCRIPT_LIMITS,
): RunScriptValidationResult {
  const dryRun = request.dryRun ?? false;
  const profile: RunScriptProfile = request.profile ?? 'full';
  const allowAssembly = request.allowAssembly ?? false;
  const source = request.source;
  const charCount = source.length;
  const lines = source.split(/\r?\n/);

  const baseResult = (rejection: RunScriptRejection | null, queriesUsed: readonly RunScriptQueryName[]): RunScriptValidationResult => ({
    ok: rejection === null,
    dryRun,
    profile,
    allowAssembly,
    limits,
    charCount,
    rejection,
    queriesUsed,
  });

  if (!isRunScriptExposed(profile)) {
    return baseResult(
      reject('profile_restricted', `run_script is not exposed in profile "${profile}"`, null),
      [],
    );
  }

  if (request.expectedRevision !== undefined && request.expectedRevision !== currentRevision) {
    return baseResult(
      reject(
        'revision_mismatch',
        `expected revision ${request.expectedRevision} does not match current revision ${currentRevision}`,
        null,
      ),
      [],
    );
  }

  if (source.trim().length === 0) {
    return baseResult(reject('empty_script', 'script source cannot be empty', 1), []);
  }

  if (charCount > limits.maxChars) {
    return baseResult(
      reject(
        'source_too_large',
        `script length ${charCount} exceeds limit ${limits.maxChars}`,
        null,
      ),
      [],
    );
  }

  for (const rule of FORBIDDEN_PATTERNS) {
    const hitLine = findPatternLine(lines, rule.pattern);
    if (hitLine !== null) {
      return baseResult(
        reject('forbidden_construct', `forbidden construct: ${rule.label}`, hitLine),
        [],
      );
    }
  }

  if (!allowAssembly) {
    const asmLine = findPatternLine(lines, ASSEMBLY_CALL_PATTERN);
    if (asmLine !== null) {
      return baseResult(
        reject(
          'assembly_scope_disabled',
          'assembly scope commands are disabled for this run_script call',
          asmLine,
        ),
        [],
      );
    }
  }

  const queriesUsed: RunScriptQueryName[] = [];
  const seenQueries = new Set<RunScriptQueryName>();
  for (const queryName of RUN_SCRIPT_READONLY_QUERIES) {
    const qPattern = new RegExp(`\\b${queryName}\\s*\\(`);
    if (qPattern.test(source) && !seenQueries.has(queryName)) {
      seenQueries.add(queryName);
      queriesUsed.push(queryName);
    }
  }

  return baseResult(null, queriesUsed);
}

/**
 * Checks runtime call and loop iteration counters against `limits`
 * and returns a structured all-or-nothing rejection when exceeded.
 */
export function checkRunScriptBudget(
  callsUsed: number,
  iterationsUsed: number,
  line: number,
  limits: RunScriptLimits = DEFAULT_RUN_SCRIPT_LIMITS,
): RunScriptRejection | null {
  if (callsUsed > limits.maxCalls) {
    return reject(
      'call_limit_exceeded',
      `script call count ${callsUsed} exceeds limit ${limits.maxCalls}`,
      line,
    );
  }
  if (iterationsUsed > limits.maxIterations) {
    return reject(
      'iteration_limit_exceeded',
      `script iteration count ${iterationsUsed} exceeds limit ${limits.maxIterations}`,
      line,
    );
  }
  return null;
}
