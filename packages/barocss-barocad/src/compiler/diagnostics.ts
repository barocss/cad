/**
 * Pure, zero-dependency machine-readable refusal diagnostics, Levenshtein
 * nearest-identifier suggestion, and structured remediation hints for `@barocss/barocad`.
 */

export type BarocadDiagnosticKind =
  | 'unknown_parameter'
  | 'unknown_reference'
  | 'invalid_params'
  | 'geometry_refused'
  | 'syntax_error'
  | 'unsupported'
  | 'info';

export type BarocadRemediationAction =
  | 'replace_parameter'
  | 'replace_reference'
  | 'reduce_50'
  | 'adjust_value'
  | 'check_syntax';

export interface BarocadRemediation {
  readonly action: BarocadRemediationAction;
  readonly parameter?: string;
  readonly suggestedParameter?: string;
  readonly suggestedReference?: string;
  readonly suggestedValue?: number;
  readonly candidates?: readonly string[];
  readonly hint: string;
}

export interface BarocadDiagnostic {
  readonly kind: BarocadDiagnosticKind;
  readonly message: string;
  readonly line?: number;
  readonly statement?: string;
  readonly remediation?: BarocadRemediation;
}

export interface BarocadErrorContext {
  readonly source?: string;
  readonly line?: number;
  readonly statement?: string;
  readonly allowedKeys?: readonly string[];
  readonly candidates?: readonly string[];
}

function lexicalCmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Deterministic Levenshtein edit distance between two strings. */
export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const prev = new Int32Array(b.length + 1);
  const curr = new Int32Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      curr[j] = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

/**
 * Returns up to `limit` closest unique candidate identifiers within `maxDist`
 * edit distance (case-insensitive distance, deterministic lexical tie-break).
 */
export function rankClosestIdentifiers(
  input: string,
  allowed: Iterable<string>,
  maxDist = 3,
  limit = 3,
): string[] {
  const needle = input.trim().toLowerCase();
  if (!needle || !(maxDist >= 0) || limit <= 0) return [];
  const seen = new Set<string>();
  const scored: { name: string; dist: number; exactCase: boolean }[] = [];
  for (const raw of allowed) {
    if (typeof raw !== 'string' || raw.length === 0 || seen.has(raw)) continue;
    seen.add(raw);
    const lower = raw.toLowerCase();
    const dist = levenshteinDistance(needle, lower);
    if (dist <= maxDist) {
      scored.push({ name: raw, dist, exactCase: raw === input.trim() });
    }
  }
  scored.sort((a, b) =>
    (a.dist - b.dist)
    || (a.exactCase === b.exactCase ? 0 : a.exactCase ? -1 : 1)
    || lexicalCmp(a.name, b.name));
  return scored.slice(0, limit).map((s) => s.name);
}

/**
 * Suggests the single closest matching identifier from `allowed` within `maxDist`
 * edits, or `undefined` when no candidate is close enough.
 */
export function suggestClosestIdentifier(
  input: string,
  allowed: Iterable<string>,
  maxDist = 3,
): string | undefined {
  return rankClosestIdentifiers(input, allowed, maxDist, 1)[0];
}

function extractLineAndStatement(
  message: string,
  context?: BarocadErrorContext,
): { line?: number; statement?: string } {
  let line = context?.line;
  if (line === undefined) {
    const m = message.match(/\bLine\s+(\d+)\b/i);
    if (m) {
      const parsed = Number(m[1]);
      if (Number.isInteger(parsed) && parsed >= 1) line = parsed;
    }
  }
  let statement = context?.statement;
  if (statement === undefined && line !== undefined && context?.source) {
    const lines = context.source.split(/\r?\n/);
    if (line >= 1 && line <= lines.length) {
      const text = lines[line - 1].trim();
      if (text.length > 0) statement = text;
    }
  }
  return {
    ...(line !== undefined ? { line } : {}),
    ...(statement !== undefined ? { statement } : {}),
  };
}

const REDUCE_PARAM_ORDER: readonly string[] = [
  'r', 'radius', 'd', 'distance', 't', 'thickness', 'depth', 'wall', 'slot_w', 'collar_h', 'collar_wall', 'bore', 'count',
];

function parsePositiveParam(text: string): { parameter: string; value: number } | undefined {
  for (const param of REDUCE_PARAM_ORDER) {
    const re = new RegExp(
      `(?:^|[\\s,(])${param}\\s*=\\s*(\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)(?=$|[\\s,;)]|(?:mm|cm|in)(?=$|[\\s,;)]))`,
      'i',
    );
    const m = text.match(re);
    if (!m) continue;
    const val = Number(m[1]);
    if (Number.isFinite(val) && val > 0) {
      return { parameter: param, value: val };
    }
  }
  return undefined;
}

function computeReducedValue(parameter: string, value: number): number | undefined {
  if (parameter.toLowerCase() === 'count') {
    if (value <= 1) return undefined;
    return Math.max(1, Math.floor(value * 0.5));
  }
  const half = value * 0.5;
  if (!Number.isFinite(half) || !(half > 0)) return undefined;
  return half < 1e-3 ? half : half < 0.1 ? Number(half.toPrecision(6)) : Number(half.toFixed(4));
}

function extractInvalidParamName(message: string, statement?: string): string | undefined {
  const fromMsg = message.match(/\b(?:requires positive|Invalid|parameter|option)\s+(?:[a-z]+\s+)?([a-z_][a-z0-9_]*)\b/i);
  if (fromMsg && REDUCE_PARAM_ORDER.includes(fromMsg[1].toLowerCase())) {
    return fromMsg[1].toLowerCase();
  }
  if (statement) {
    const neg = statement.match(/(?:^|[\s,(])([a-z_][a-z0-9_]*)\s*=\s*-\d+(?:\.\d+)?/i);
    if (neg) return neg[1];
  }
  return undefined;
}

/**
 * Classifies a BaroCAD compiler, verifier, or kernel refusal message into a
 * machine-readable `BarocadDiagnostic` with an actionable remediation hint.
 */
export function classifyBarocadError(
  message: string,
  context?: BarocadErrorContext,
): BarocadDiagnostic {
  const msg = String(message ?? '');
  const loc = extractLineAndStatement(msg, context);

  // 1. Unknown parameter / option key (e.g. typo `materal=steel`, `raduis=5`).
  const unkParamMatch = msg.match(
    /\bUnknown\s+(?:option|key|parameter|argument|attribute)\s+"([^"]+)"/i,
  );
  if (unkParamMatch || /\bunknown option\b/i.test(msg)) {
    const badKey = unkParamMatch?.[1];
    const allowedMatch = msg.match(/\(allowed:\s*([^)]+)\)/i);
    const dymMatch = msg.match(/did you mean\s+"([^"]+)"/i);
    const allowedFromMsg = allowedMatch
      ? allowedMatch[1].split(',').map((s) => s.trim()).filter(Boolean)
      : [];
    const allowed = allowedFromMsg.length > 0 ? allowedFromMsg : (context?.allowedKeys ?? []);
    const explicitSuggested = dymMatch?.[1];
    const candidates = badKey && allowed.length > 0
      ? rankClosestIdentifiers(badKey, allowed, 3, 3)
      : (explicitSuggested ? [explicitSuggested] : []);
    const suggestedParameter = explicitSuggested ?? candidates[0];
    const hint = suggestedParameter
      ? `Replace unknown parameter "${badKey ?? ''}" with "${suggestedParameter}".`
      : badKey
        ? `Remove or rename unknown parameter "${badKey}"${allowed.length > 0 ? ` (allowed: ${allowed.join(', ')})` : ''}.`
        : 'Replace or remove the unknown option key.';
    return {
      kind: 'unknown_parameter',
      message: msg,
      ...loc,
      remediation: {
        action: 'replace_parameter',
        ...(badKey ? { parameter: badKey } : {}),
        ...(suggestedParameter ? { suggestedParameter } : {}),
        ...(candidates.length > 0 ? { candidates } : {}),
        hint,
      },
    };
  }

  // 2. Unknown reference (anchor, body, sketch, material, part, subassembly, plane, identifier).
  const unkRefMatch = msg.match(
    /\bUnknown\s+(anchor|body|sketch|material|part|subassembly|plane|identifier)\s+"([^"]+)"/i,
  );
  if (unkRefMatch) {
    const refKind = unkRefMatch[1].toLowerCase();
    const badRef = unkRefMatch[2];
    const dymMatch = msg.match(/did you mean\s+"([^"]+)"/i);
    const pool = context?.candidates ?? [];
    const ranked = pool.length > 0 ? rankClosestIdentifiers(badRef, pool, 3, 3) : [];
    const suggestedReference = dymMatch?.[1] ?? ranked[0];
    const candidates = ranked.length > 0 ? ranked : (suggestedReference ? [suggestedReference] : []);
    const hint = suggestedReference
      ? `Replace unknown ${refKind} "${badRef}" with "${suggestedReference}".`
      : `Define or correct the referenced ${refKind} "${badRef}" before using it.`;
    return {
      kind: 'unknown_reference',
      message: msg,
      ...loc,
      remediation: {
        action: 'replace_reference',
        ...(suggestedReference ? { suggestedReference } : {}),
        ...(candidates.length > 0 ? { candidates } : {}),
        hint,
      },
    };
  }

  // 3. Invalid parameter value / range / sign / domain (checked before generic geometry terms so `cylinder c r=-5` classifies accurately).
  if (
    /\b(must be (?:positive|non-negative|finite|greater|less|between|an? (?:integer|positive))|Expected (?:finite|positive|integer|number|boolean)|out of range|Division by zero|Domain error|requires (?:positive|non-zero|integer|finite)|Invalid (?:boolean|number|length|angle|dimension|radius|thickness|count|maxTotalInstances)|not finite|NaN|Infinity)\b/i.test(msg)
  ) {
    const parameter = extractInvalidParamName(msg, loc.statement);
    return {
      kind: 'invalid_params',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        ...(parameter ? { parameter } : {}),
        hint: parameter
          ? `Adjust "${parameter}" to satisfy its valid positive/finite range.`
          : 'Adjust the numeric parameter value to satisfy its valid domain/range.',
      },
    };
  }

  // 3b. Informational notices (e.g. skipped clearance checks, motion sweep ratio) must be checked
  // before geometry_refused (which matches `\bsweep\b`) and must not become syntax_error.
  if (/^(?:Static (?:pairwise assembly|base)|Motion pairwise assembly) clearance skipped\b|^Motion sweep clean-stroke ratio\b/i.test(msg)) {
    return {
      kind: 'info',
      message: msg,
      ...loc,
    };
  }

  // 4. Geometry refusal (fillet, chamfer, shell, offset, vent, louver, loft, sweep, boolean, manifold, slot width, wall thickness).
  if (
    /\b(fillet|chamfer|shell|offset(?:_surface)?|vent|louver|loft|sweep|boolean|subtract|union|intersect|manifold|non-manifold|non-watertight|too large|insufficient slot width|wall thickness|self-intersect|degenerate solid|folds back|0 solid bodies|skipped (?:fillet|chamfer|shell))\b/i.test(msg)
  ) {
    const extracted = parsePositiveParam(msg) ?? (loc.statement ? parsePositiveParam(loc.statement) : undefined);
    const suggestedValue = extracted ? computeReducedValue(extracted.parameter, extracted.value) : undefined;
    const isMissingEdges = /matched 0 edges|no edges found/i.test(msg);
    const isCountAtMin = extracted?.parameter.toLowerCase() === 'count' && extracted.value <= 1;
    const hint = isMissingEdges
      ? 'Verify the edges= filter or explicit edge key list matches an edge on the target solid.'
      : isCountAtMin
        ? 'Adjust count or slot dimensions and retry.'
        : extracted && suggestedValue !== undefined
          ? `Reduce ${extracted.parameter} from ${extracted.value} to ${suggestedValue} (50%) and retry.`
          : 'Reduce feature radius/distance/thickness by 50% or increase local clearance/wall thickness.';
    return {
      kind: 'geometry_refused',
      message: msg,
      ...loc,
      remediation: {
        action: isMissingEdges ? 'check_syntax' : 'reduce_50',
        ...(extracted ? { parameter: extracted.parameter } : {}),
        ...(suggestedValue !== undefined && !isMissingEdges ? { suggestedValue } : {}),
        hint,
      },
    };
  }

  // 5. Unsupported feature / kernel limitation.
  if (/\b(not supported|unsupported|not implemented|engine gap|kernel limitation|cannot be combined)\b/i.test(msg)) {
    return {
      kind: 'unsupported',
      message: msg,
      ...loc,
      remediation: {
        action: 'check_syntax',
        hint: 'Replace this unsupported construct or option combination with a supported alternative.',
      },
    };
  }

  // 6. Syntax / parse / structural error.
  return {
    kind: 'syntax_error',
    message: msg,
    ...loc,
    remediation: {
      action: 'check_syntax',
      hint: 'Check statement syntax, required arguments, quotes, and bracket balance on this line.',
    },
  };
}
