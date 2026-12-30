/**
 * Pure, zero-dependency syntax-error and boolean-parameter diagnostic rules
 * extracted from `diagnostics.ts` to keep `diagnostics.ts` lean and cycle-free.
 */

type DiagnosticLoc = { readonly line?: number; readonly statement?: string };

export interface SyntaxOrBooleanDiagnostic {
  readonly kind: 'syntax_error' | 'invalid_params';
  readonly severity: 'error';
  readonly message: string;
  readonly line?: number;
  readonly statement?: string;
  readonly remediation: {
    readonly action: 'check_syntax' | 'adjust_value';
    readonly parameter?: string;
    readonly suggestedParameter?: string;
    readonly candidates?: readonly string[];
    readonly hint: string;
  };
}

const LINE_COL_PREFIX_RE = /^(?:Line\s+\d+(?:,\s*Col\s+\d+)?:\s*)?(?:Col\s+\d+:\s*)?/i;
const ARRAY_SYNTAX_RE = /Unterminated\s+[^\n]*(?:\[|array)|\bpolygon\b|\[/i;
const BOOLEAN_CANDIDATES: readonly string[] = ['true', 'false'];

function isSingleTransposition(a: string, b: string): boolean {
  if (a.length !== b.length || a.length < 2) return false;
  const diffs: number[] = [];
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diffs.push(i);
  return diffs.length === 2 && diffs[1] === diffs[0] + 1 && a[diffs[0]] === b[diffs[1]] && a[diffs[1]] === b[diffs[0]];
}

/**
 * Matches pure lexer/parser syntax errors (unrecognized statements, invalid identifiers,
 * missing identifiers, duplicate `as` aliases, invalid statement syntax, unterminated tokens)
 * BEFORE semantic/geometry refusal rules so syntax errors never degrade to `geometry_refused`.
 */
export function matchSyntaxDiagnostic(
  msg: string,
  loc: DiagnosticLoc,
): SyntaxOrBooleanDiagnostic | null {
  const stripped = msg.replace(LINE_COL_PREFIX_RE, '');

  if (/^Unrecognized statement\b/i.test(stripped)) {
    const isArraySyntax = ARRAY_SYNTAX_RE.test(msg);
    return {
      kind: 'syntax_error',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'check_syntax',
        hint: isArraySyntax
          ? 'Check statement syntax, keyword spelling, quotes, and bracket balance, and keep arrays on a single line.'
          : 'Check statement syntax, keyword spelling, required arguments, quotes, and bracket balance on this line.',
      },
    };
  }

  if (/\bInvalid\s+identifier\b/i.test(msg)) {
    const stmtMatch = msg.match(/\bInvalid\s+identifier\s+"[^"]*"\s+in\s+([A-Za-z_][A-Za-z0-9_-]*)/i);
    const stmt = stmtMatch?.[1]?.toLowerCase();
    const expectedPattern = msg.match(/\(expected\s+([^)]+)\)/i)?.[1]?.trim();
    let hint: string;
    if (stmt === 'subtract' || stmt === 'union' || stmt === 'intersect') {
      hint = `Use valid identifier syntax: "${stmt} <a> <b> [as <out>]" (do not use infix operators like "-", "+", or "&"; identifiers must match [A-Za-z_][A-Za-z0-9_]*).`;
    } else if (stmt === 'place') {
      hint = 'Use valid identifier syntax: "place <partOrSubasm> [as <alias>] ..." or "place <partOrSubasm> ... [as <alias>]" (identifiers must match [A-Za-z_][A-Za-z0-9_]*).';
    } else if (stmt === 'loft' || stmt === 'surface_loft') {
      hint = `Use valid identifier syntax in ${stmt} (section and body identifiers must match [A-Za-z_][A-Za-z0-9_]*).`;
    } else if (stmt) {
      hint = `Use a valid identifier in ${stmt} (identifiers must match ${expectedPattern ?? '[A-Za-z_][A-Za-z0-9_]*'}).`;
    } else {
      hint = `Use a valid identifier (must match ${expectedPattern ?? '[A-Za-z_][A-Za-z0-9_-]*'}).`;
    }
    return {
      kind: 'syntax_error',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'check_syntax',
        hint,
      },
    };
  }

  const missingIdMatch = stripped.match(
    /^Missing\s+(alias\s+)?identifier\b(?:\s+after\s+"as")?\s+in\s+([A-Za-z_][A-Za-z0-9_-]*)/i,
  );
  if (missingIdMatch) {
    const isAlias = Boolean(missingIdMatch[1]);
    const stmt = missingIdMatch[2].toLowerCase();
    const hint = isAlias && stmt === 'place'
      ? 'Provide a valid alias identifier after "as" in place (expected [A-Za-z_][A-Za-z0-9_]*).'
      : `Provide a valid identifier for the "${stmt}" statement (expected [A-Za-z_][A-Za-z0-9_]*).`;
    return {
      kind: 'syntax_error',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'check_syntax',
        hint,
      },
    };
  }

  if (/^Duplicate\s+"as"\s+alias\b/i.test(stripped)) {
    return {
      kind: 'syntax_error',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'check_syntax',
        hint: 'Specify "as <alias>" at most once on a place statement (either right after <partOrSubasm> or at the end of the line).',
      },
    };
  }

  if (
    /^(?:Invalid\s+[A-Za-z_][A-Za-z0-9_]*\s+syntax\b|Syntax\s+error:|Unexpected\s+(?:extra|token|character|end|quote|",")|Unterminated\s+)/i.test(stripped)
  ) {
    const isArraySyntax = ARRAY_SYNTAX_RE.test(msg);
    return {
      kind: 'syntax_error',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'check_syntax',
        hint: isArraySyntax
          ? 'Check statement syntax, required arguments, quotes, and bracket balance, and keep arrays on a single line.'
          : 'Check statement syntax, required arguments, quotes, and bracket balance on this line.',
      },
    };
  }

  return null;
}

/**
 * Classifies `Invalid boolean ...` and `Expected boolean ...` errors with boolean-specific
 * remediation (`true` / `false`) instead of misleading numeric-range hints.
 * Multi-token values (e.g. `"true as bracket_pair"` leaked from trailing syntax) classify as
 * `syntax_error` (`check_syntax`); single-token invalid booleans classify as `invalid_params`.
 */
export function matchInvalidBooleanDiagnostic(
  msg: string,
  loc: DiagnosticLoc,
  suggestClosest: (input: string, allowed: Iterable<string>, maxDist?: number) => string | undefined,
): SyntaxOrBooleanDiagnostic | null {
  let parameter: string | undefined;
  let badVal: string | undefined;

  const kvBoolMatch = msg.match(/\bInvalid\s+boolean\s+([A-Za-z_][A-Za-z0-9_ ]*?)\s*=\s*"([^"]*)"/i);
  if (kvBoolMatch) {
    const paramParts = kvBoolMatch[1].trim().split(/\s+/);
    parameter = paramParts[paramParts.length - 1]?.toLowerCase();
    badVal = kvBoolMatch[2];
  } else {
    const forBoolMatch = msg.match(/\bInvalid\s+boolean\s+"([^"]*)"\s+for\s+(?:[A-Za-z_][A-Za-z0-9_]*\s+)?([A-Za-z_][A-Za-z0-9_]*)/i);
    if (forBoolMatch) {
      badVal = forBoolMatch[1];
      parameter = forBoolMatch[2].toLowerCase();
    } else if (!/\b(?:Invalid|Expected)\s+boolean\b/i.test(msg)) {
      return null;
    }
  }

  const trimmedBad = badVal?.trim() ?? '';
  if (badVal !== undefined && /\s/.test(trimmedBad)) {
    return {
      kind: 'syntax_error',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'check_syntax',
        ...(parameter ? { parameter } : {}),
        candidates: BOOLEAN_CANDIDATES,
        hint: parameter
          ? `Check boolean syntax for "${parameter}": expected "true" or "false" (got "${badVal}").`
          : `Check boolean syntax: expected "true" or "false" (got "${badVal}").`,
      },
    };
  }

  const badLower = trimmedBad.toLowerCase();
  const maxDist = trimmedBad.length <= 2 ? 1 : 2;
  const suggested = trimmedBad
    ? (suggestClosest(trimmedBad, BOOLEAN_CANDIDATES, maxDist)
      ?? BOOLEAN_CANDIDATES.find((c) => isSingleTransposition(badLower, c)))
    : undefined;

  const paramPrefix = parameter ? `"${parameter}" ` : '';
  const hint = badVal !== undefined
    ? suggested
      ? `Replace invalid boolean ${paramPrefix}value "${badVal}" with "${suggested}" (expected "true" or "false").`
      : `Replace invalid boolean ${paramPrefix}value "${badVal}" with "true" or "false".`
    : `Use a valid boolean value ("true" or "false")${parameter ? ` for "${parameter}"` : ''}.`;

  return {
    kind: 'invalid_params',
    severity: 'error',
    message: msg,
    ...loc,
    remediation: {
      action: 'adjust_value',
      ...(parameter ? { parameter } : {}),
      ...(suggested ? { suggestedParameter: suggested } : {}),
      candidates: BOOLEAN_CANDIDATES,
      hint,
    },
  };
}
