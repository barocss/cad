/**
 * Pure, zero-dependency machine-readable refusal diagnostics, Levenshtein
 * nearest-identifier suggestion, and structured remediation hints for `@barocss/barocad`.
 */

export type BarocadDiagnosticKind =
  | 'unknown_parameter'
  | 'unknown_reference'
  | 'invalid_params'
  | 'geometry_refused'
  | 'interference_detected'
  | 'coplanar_overlap'
  | 'motion_no_op'
  | 'geometry_clamped'
  | 'syntax_error'
  | 'unsupported'
  | 'info';

export interface BarocadCoplanarOverlapDiagnostic {
  readonly bodies: readonly [string, string];
  readonly plane: { readonly axis: 'x' | 'y' | 'z' | 'custom'; readonly offset: number };
  readonly areaMm2: number;
}

export type BarocadDiagnosticSeverity = 'error' | 'warning' | 'info';

export type BarocadBrokenRefKind =
  | 'face'
  | 'edge'
  | 'anchor'
  | 'body'
  | 'sketch'
  | 'material'
  | 'part'
  | 'subassembly'
  | 'plane'
  | 'identifier';

export interface BarocadBrokenReference {
  readonly refKind: BarocadBrokenRefKind;
  readonly missingRef: string;
  readonly featureKind?: string;
  readonly targetBody?: string;
  readonly candidates: readonly string[];
}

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
  readonly severity?: BarocadDiagnosticSeverity;
  readonly message: string;
  readonly line?: number;
  readonly statement?: string;
  readonly brokenRef?: BarocadBrokenReference;
  readonly coplanarOverlap?: BarocadCoplanarOverlapDiagnostic;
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
  const scored: { name: string; tier: number; dist: number; exactCase: boolean }[] = [];
  for (const raw of allowed) {
    if (typeof raw !== 'string' || raw.length === 0 || seen.has(raw)) continue;
    seen.add(raw);
    const lower = raw.toLowerCase();
    const dist = levenshteinDistance(needle, lower);
    const isPrefix = maxDist >= 1 && needle.length >= 3 && lower.startsWith(needle) && lower.length > needle.length;
    if (dist === 0) {
      scored.push({ name: raw, tier: 0, dist: 0, exactCase: raw === input.trim() });
    } else if (isPrefix) {
      scored.push({ name: raw, tier: 1, dist: lower.length - needle.length, exactCase: raw === input.trim() });
    } else if (dist <= maxDist) {
      scored.push({ name: raw, tier: 2, dist, exactCase: raw === input.trim() });
    }
  }
  scored.sort((a, b) =>
    (a.tier - b.tier)
    || (a.dist - b.dist)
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

function buildGeometryRefusedDiagnostic(
  msg: string,
  loc: { line?: number; statement?: string },
  severity: BarocadDiagnosticSeverity,
): BarocadDiagnostic {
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
    severity,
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

function parseInlineCandidates(msg: string): string[] {
  const m = msg.match(/\bcandidates:\s*([^;)]+)/i);
  if (!m) return [];
  return m[1].split(',').map((s) => s.trim()).filter(Boolean);
}

function parseCouldNotFindRef(msg: string): {
  featureKind: string;
  refKind: 'face' | 'edge';
  missingRef: string;
  targetBody: string;
  candidates: string[];
  suggestedReference?: string;
} | null {
  const m = msg.match(/^(?:Line\s+\d+:\s*)?([A-Za-z_][A-Za-z0-9_ -]*?)\s*:?\s+could not find (face|edge) "([^"]+)" on "([^"]+)"/i);
  if (!m) return null;
  const dymMatch = msg.match(/did you mean\s+"([^"]+)"/i);
  const inlineCands = parseInlineCandidates(msg);
  const suggestedReference = dymMatch?.[1];
  const candidates = inlineCands.length > 0 ? inlineCands : (suggestedReference ? [suggestedReference] : []);
  return {
    featureKind: m[1].trim(),
    refKind: m[2].toLowerCase() as 'face' | 'edge',
    missingRef: m[3],
    targetBody: m[4],
    candidates,
    ...(suggestedReference ? { suggestedReference } : {}),
  };
}

function parseSkippedBrokenRef(msg: string): {
  featureKind: string;
  refKind: 'face' | 'edge';
  missingRef: string;
  targetBody: string;
  candidates: string[];
  suggestedReference?: string;
  ambiguous: boolean;
} | null {
  const m = msg.match(/\bskipped\s+([A-Za-z_][A-Za-z0-9_-]*)\s+(?:(?:face|edge)\s+"[^"]+"\s+)?on\s+"([^"]+)"\s*\((missing|ambiguous)\s+(face|edge)\s+"([^"]+)"/i);
  if (!m) return null;
  const dymMatch = msg.match(/did you mean\s+"([^"]+)"/i);
  const inlineCands = parseInlineCandidates(msg);
  const suggestedReference = dymMatch?.[1];
  const candidates = inlineCands.length > 0 ? inlineCands : (suggestedReference ? [suggestedReference] : []);
  return {
    featureKind: m[1],
    targetBody: m[2],
    ambiguous: m[3].toLowerCase() === 'ambiguous',
    refKind: m[4].toLowerCase() as 'face' | 'edge',
    missingRef: m[5],
    candidates,
    ...(suggestedReference ? { suggestedReference } : {}),
  };
}

const INFO_NOTICE_RE = /^(?:Static (?:pairwise assembly|base)|Motion pairwise assembly) clearance skipped\b|^Motion sweep clean-stroke ratio\b/i;

/**
 * Classifies a non-fatal BaroCAD compiler or verifier warning without ever falling
 * back to `syntax_error` / `check_syntax`.
 */
export function classifyBarocadWarning(
  message: string,
  context?: BarocadErrorContext,
): BarocadDiagnostic {
  const msg = String(message ?? '');
  const loc = extractLineAndStatement(msg, context);

  // 1. Pure informational notices (skipped clearance checks, motion sweep ratio).
  if (INFO_NOTICE_RE.test(msg)) {
    return {
      kind: 'info',
      severity: 'info',
      message: msg,
      ...loc,
    };
  }

  // 1b. Same-facing coplanar overlap (z-fighting) warnings — check before generic interference/overlap rules.
  const coplanarMatch = msg.match(
    /^Coplanar overlap(?:\s*\(z-fighting\))?\s+between\s+"([^"]+)"\s+and\s+"([^"]+)"\s+on\s+plane\s+(x|y|z|custom)=([+-]?\d+(?:\.\d+)?)\s*\((\d+(?:\.\d+)?)\s*mm\^?2\)/i,
  );
  if (coplanarMatch) {
    const [, bodyA, bodyB, axisRaw, offRaw, areaRaw] = coplanarMatch;
    return {
      kind: 'coplanar_overlap',
      severity: 'warning',
      message: msg,
      ...loc,
      coplanarOverlap: {
        bodies: [bodyA, bodyB],
        plane: { axis: axisRaw.toLowerCase() as 'x' | 'y' | 'z' | 'custom', offset: Number(offRaw) },
        areaMm2: Number(areaRaw),
      },
      remediation: {
        action: 'adjust_value',
        hint: 'Union coplanar bodies or offset one face by >= 0.1 mm to eliminate z-fighting.',
      },
    };
  }

  // 2. Assembly clearance / motion interference warnings.
  if (/\b(?:Assembly clearance detected\b.*\boverlapping\b|interference\b)/i.test(msg)) {
    const pairsPart = msg.match(/mm\^?3:\s*(.+?)\.?$/i)?.[1]?.trim();
    return {
      kind: 'interference_detected',
      severity: 'warning',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        hint: pairsPart
          ? `Separate or union overlapping pair(s): ${pairsPart}.`
          : 'Separate overlapping parts or increase clearance between mating bodies.',
      },
    };
  }

  // 2b. Unbound / no-op motion sweep parameters or empty motion sweep.
  const noOpMatch = msg.match(/^Motion sweep for param "([^"]+)" produced zero geometric change/i);
  if (noOpMatch) {
    const param = noOpMatch[1];
    return {
      kind: 'motion_no_op',
      severity: 'warning',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: param,
        hint: `Bind param "${param}" to geometry or a mate, or remove it from the motion sweep.`,
      },
    };
  }
  if (/^Motion sweep found 0 sweepable parameters\b/i.test(msg)) {
    return {
      kind: 'motion_no_op',
      severity: 'warning',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        hint: 'Add a [min..max] range to a kinematic param or declare mate revolute|slider limits=[min, max].',
      },
    };
  }

  // 3. Auto-clamped geometry warnings (e.g. `pipe ... bend_r ... clamped to ...`).
  if (/\b(?:emboss|engrave)\s+text\s+"[^"]+".*(?:overflows|extends past)\b/i.test(msg)) {
    const sizeMatch = msg.match(/\bsize<=([0-9.]+)/i);
    return {
      kind: 'geometry_clamped',
      severity: 'warning',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'size',
        hint: sizeMatch
          ? `Reduce text size to <= ${sizeMatch[1]} mm, adjust at=[u,v], or target a wider face.`
          : 'Reduce text size, adjust at=[u,v], or target a wider face.',
      },
    };
  }
  if (/\b(?:clamped to|exceeds segment limit)\b/i.test(msg)) {
    const clampedParam = msg.match(/\b(bend_r|corner_r)\b/i)?.[1]?.toLowerCase();
    return {
      kind: 'geometry_clamped',
      severity: 'warning',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        ...(clampedParam ? { parameter: clampedParam } : {}),
        hint: 'Reduce the requested bend/corner radius or lengthen adjacent segments to avoid clamping.',
      },
    };
  }

  // 3b. Broken or ambiguous face/edge reference warnings from skipped modifiers.
  const skippedRef = parseSkippedBrokenRef(msg);
  if (skippedRef) {
    const hint = skippedRef.ambiguous
      ? `Disambiguate ${skippedRef.refKind} "${skippedRef.missingRef}" on "${skippedRef.targetBody}" using one of the surviving candidates.`
      : skippedRef.suggestedReference
        ? `Replace missing ${skippedRef.refKind} "${skippedRef.missingRef}" with "${skippedRef.suggestedReference}".`
        : `Update missing ${skippedRef.refKind} "${skippedRef.missingRef}" on "${skippedRef.targetBody}" using a surviving candidate.`;
    return {
      kind: 'unknown_reference',
      severity: 'warning',
      message: msg,
      ...loc,
      brokenRef: {
        refKind: skippedRef.refKind,
        missingRef: skippedRef.missingRef,
        featureKind: skippedRef.featureKind,
        targetBody: skippedRef.targetBody,
        candidates: skippedRef.candidates,
      },
      remediation: {
        action: 'replace_reference',
        ...(skippedRef.suggestedReference ? { suggestedReference: skippedRef.suggestedReference } : {}),
        ...(skippedRef.candidates.length > 0 ? { candidates: skippedRef.candidates } : {}),
        hint,
      },
    };
  }

  // 4. Known non-fatal geometry skip warnings (skipped fillet/chamfer/shell).
  if (/\bskipped\s+(?:fillet|chamfer|shell)\b/i.test(msg)) {
    return buildGeometryRefusedDiagnostic(msg, loc, 'warning');
  }

  // 5. Safe default for all other warnings: never emit syntax_error / check_syntax.
  return {
    kind: 'info',
    severity: 'warning',
    message: msg,
    ...loc,
  };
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

  // 0. Explicit unrecognized-statement syntax errors must never be shadowed by rules 1-4 (e.g. `subtract`, `NaN`, `unknown option`).
  if (/^(?:Line\s+\d+(?:,\s*Col\s+\d+)?:\s*)?Unrecognized statement\b/i.test(msg)) {
    const isArraySyntax = /Unterminated\s+[^\n]*(?:\[|array)|\bpolygon\b|\[/i.test(msg);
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
      severity: 'error',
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

  // 2. Unknown reference (anchor, body, sketch, material, part, subassembly, plane, identifier, or missing face/edge).
  const missingFaceOrEdge = parseCouldNotFindRef(msg);
  if (missingFaceOrEdge) {
    const hint = missingFaceOrEdge.suggestedReference
      ? `Replace missing ${missingFaceOrEdge.refKind} "${missingFaceOrEdge.missingRef}" with "${missingFaceOrEdge.suggestedReference}".`
      : `Update missing ${missingFaceOrEdge.refKind} "${missingFaceOrEdge.missingRef}" on "${missingFaceOrEdge.targetBody}" using a surviving candidate.`;
    return {
      kind: 'unknown_reference',
      severity: 'error',
      message: msg,
      ...loc,
      brokenRef: {
        refKind: missingFaceOrEdge.refKind,
        missingRef: missingFaceOrEdge.missingRef,
        featureKind: missingFaceOrEdge.featureKind,
        targetBody: missingFaceOrEdge.targetBody,
        candidates: missingFaceOrEdge.candidates,
      },
      remediation: {
        action: 'replace_reference',
        ...(missingFaceOrEdge.suggestedReference ? { suggestedReference: missingFaceOrEdge.suggestedReference } : {}),
        ...(missingFaceOrEdge.candidates.length > 0 ? { candidates: missingFaceOrEdge.candidates } : {}),
        hint,
      },
    };
  }
  const unkRefMatch = msg.match(
    /\bUnknown\s+(?:tank\s+)?(anchor|body|sketch|material|part|subassembly|plane|identifier)\s+"([^"]+)"/i,
  );
  if (unkRefMatch) {
    const refKind = unkRefMatch[1].toLowerCase() as BarocadBrokenRefKind;
    const badRef = unkRefMatch[2];
    const dymMatch = msg.match(/did you mean\s+"([^"]+)"/i);
    const inlineCands = parseInlineCandidates(msg);
    const pool = inlineCands.length > 0 ? inlineCands : (context?.candidates ?? []);
    const ranked = pool.length > 0 ? rankClosestIdentifiers(badRef, pool, 3, 3) : [];
    const suggestedReference = dymMatch?.[1] ?? ranked[0] ?? inlineCands[0];
    const candidates = inlineCands.length > 0
      ? inlineCands
      : (ranked.length > 0 ? ranked : (suggestedReference ? [suggestedReference] : []));
    const hint = suggestedReference
      ? `Replace unknown ${refKind} "${badRef}" with "${suggestedReference}"${inlineCands.length > 1 ? ` (available: ${inlineCands.join(', ')})` : ''}.`
      : `Define or correct the referenced ${refKind} "${badRef}" before using it.`;
    return {
      kind: 'unknown_reference',
      severity: 'error',
      message: msg,
      ...loc,
      brokenRef: {
        refKind,
        missingRef: badRef,
        candidates,
      },
      remediation: {
        action: 'replace_reference',
        ...(suggestedReference ? { suggestedReference } : {}),
        ...(candidates.length > 0 ? { candidates } : {}),
        hint,
      },
    };
  }

  // 3. Invalid parameter enum or value / range / sign / domain (checked before generic geometry terms so `Invalid chamfer edges filter "end"` and `cylinder c r=-5` classify accurately).
  const unkPresetMatch = msg.match(
    /\bUnknown\s+material\s+preset\s+"([^"]*)"\s*\(expected\s+one\s+of:\s*([^)]+)\)/i,
  );
  if (unkPresetMatch) {
    const badPreset = unkPresetMatch[1];
    const candidates = unkPresetMatch[2].split(',').map((s) => s.trim()).filter(Boolean);
    let suggested = badPreset ? suggestClosestIdentifier(badPreset, candidates, 3) : undefined;
    if (!suggested && badPreset) {
      const badLower = badPreset.toLowerCase();
      const badToks = new Set(badLower.split(/[_\s-]+/).filter((t) => t.length >= 2));
      let bestScore = 0;
      let bestDist = Infinity;
      for (const cand of candidates) {
        const cToks = cand.toLowerCase().split('_');
        let score = 0;
        for (const t of cToks) if (badToks.has(t)) score += t.length;
        if (score <= 0) continue;
        const dist = levenshteinDistance(badLower, cand.toLowerCase());
        if (score > bestScore || (score === bestScore && dist < bestDist)) {
          bestScore = score;
          bestDist = dist;
          suggested = cand;
        }
      }
    }
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'preset',
        ...(suggested ? { suggestedParameter: suggested } : {}),
        candidates,
        hint: suggested
          ? `Replace unknown material preset "${badPreset}" with "${suggested}" (allowed: ${candidates.join(', ')}).`
          : `Replace unknown material preset "${badPreset}" with one of: ${candidates.join(', ')}.`,
      },
    };
  }
  const invalidEnumMatch = msg.match(
    /\bInvalid\s+[A-Za-z_][A-Za-z0-9_]*\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+filter)?\s+"([^"]*)"\s*\(expected\s+([^)]+)\)/i,
  );
  if (invalidEnumMatch && !/expected\s+\[/i.test(invalidEnumMatch[0])) {
    const expectedRaw = invalidEnumMatch[3];
    const hasPipe = expectedRaw.includes('|');
    const rawTokens = hasPipe
      ? expectedRaw.split(/\s*\|\s*/).map((s) => s.trim()).filter(Boolean)
      : expectedRaw.includes(',')
        ? expectedRaw.split(/\s*,\s*/).map((s) => s.trim()).filter(Boolean)
        : [];
    const enumTokenRe = /^[A-Za-z0-9_+-]+$/;
    const candidates = rawTokens.filter((s) => enumTokenRe.test(s));
    const isCleanEnum = hasPipe
      ? candidates.length >= 2
      : rawTokens.length >= 2 && candidates.length === rawTokens.length;
    if (isCleanEnum) {
      const parameter = invalidEnumMatch[1].toLowerCase();
      const badVal = invalidEnumMatch[2];
      const badLower = badVal.toLowerCase();
      const enumMaxDist = badVal.length <= 3 ? 1 : 2;
      const isSingleTransposition = (a: string, b: string): boolean => {
        if (a.length !== b.length || a.length < 2) return false;
        const diffs: number[] = [];
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diffs.push(i);
        return diffs.length === 2 && diffs[1] === diffs[0] + 1 && a[diffs[0]] === b[diffs[1]] && a[diffs[1]] === b[diffs[0]];
      };
      const suggested = badVal
        ? (suggestClosestIdentifier(badVal, candidates, enumMaxDist)
          ?? candidates.find((c) => isSingleTransposition(badLower, c.toLowerCase())))
        : undefined;
      return {
        kind: 'invalid_params',
        severity: 'error',
        message: msg,
        ...loc,
        remediation: {
          action: 'adjust_value',
          parameter,
          ...(suggested ? { suggestedParameter: suggested } : {}),
          candidates,
          hint: suggested
            ? `Replace invalid ${parameter} value "${badVal}" with "${suggested}" (allowed: ${candidates.join(' | ')}).`
            : `Replace invalid ${parameter} value "${badVal}" with one of: ${candidates.join(' | ')}.`,
        },
      };
    }
  }
  if (
    /\b(must be (?:(?:an?\s+)?(?:positive|non-negative|finite|greater|less|between|integer))|Expected (?:finite|positive|integer|number|boolean)|out of range|Division by zero|Domain error|requires (?:positive|non-zero|integer|finite)|Invalid (?:boolean|number|length|angle|dimension|radius|thickness|count|maxTotalInstances)|not finite|NaN|Infinity)\b/i.test(msg)
  ) {
    const parameter = extractInvalidParamName(msg, loc.statement);
    return {
      kind: 'invalid_params',
      severity: 'error',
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
  const noOpErrMatch = msg.match(/^Motion sweep for param "([^"]+)" produced zero geometric change/i);
  if (noOpErrMatch) {
    const param = noOpErrMatch[1];
    return {
      kind: 'motion_no_op',
      severity: 'warning',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: param,
        hint: `Bind param "${param}" to geometry or a mate, or remove it from the motion sweep.`,
      },
    };
  }
  if (INFO_NOTICE_RE.test(msg)) {
    return {
      kind: 'info',
      severity: 'info',
      message: msg,
      ...loc,
    };
  }

  // 4. Geometry refusal (specific topological/sheet/surface refusals first, then generic fillet/chamfer/shell/etc.).
  if (/\bG2_FILLET_UNSUPPORTED_TOPOLOGY\b|G2 curvature continuity requires|G2 cross-section strips cannot be combined/i.test(msg)) {
    return {
      kind: 'geometry_refused',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'continuity',
        candidates: ['g1'],
        hint: 'Switch to continuity=g1 for curved or multi-face edges, or apply continuity=g2 only to straight edges between two planar faces.',
      },
    };
  }
  if (/\bU\/V curves do not intersect within tolerance\b|\bcurves do not intersect within tolerance\b/i.test(msg)) {
    return {
      kind: 'geometry_refused',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        hint: 'Align U/V curve endpoints and intersection coordinates so every U curve meets every V curve within tolerance.',
      },
    };
  }
  if (/\bscale_ticks\s+requires\s+an?\s+external\b/i.test(msg)) {
    return {
      kind: 'geometry_refused',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'face',
        hint: 'Target a body with an external curved or conical face (outer surface), or adjust face=curved|conical and axis=.',
      },
    };
  }
  if (/\[PATH_NOT_TANGENT\]|\bnot G1 tangent\b/i.test(msg)) {
    return {
      kind: 'geometry_refused',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'corner_r',
        hint: 'Round sharp path corners with corner_r=<mm> or use tangent arcs so consecutive segments are G1 continuous.',
      },
    };
  }
  if (/\[BEND_DOES_NOT_FIT\].*\barc radius\b.*\btoo tight\b/i.test(msg)) {
    return {
      kind: 'geometry_refused',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'width',
        hint: 'Increase path corner_r or reduce flange width so corner_r clears the swept flange cross-section.',
      },
    };
  }
  const geomRefused = (hint: string, parameter?: string): BarocadDiagnostic => ({
    kind: 'geometry_refused',
    severity: 'error',
    message: msg,
    ...loc,
    remediation: parameter ? { action: 'adjust_value', parameter, hint } : { action: 'adjust_value', hint },
  });
  const invalidParam = (hint: string, parameter?: string): BarocadDiagnostic => ({
    kind: 'invalid_params',
    severity: 'error',
    message: msg,
    ...loc,
    remediation: parameter ? { action: 'adjust_value', parameter, hint } : { action: 'adjust_value', hint },
  });
  if (/\[NOT_A_SHEET\]|\bcould not find opposing skin face\b/i.test(msg)) {
    return geomRefused('Target a planar sheet skin face with an opposing parallel skin at thickness T (not a thin edge face or non-sheet solid).', 'face');
  }
  if (/\bfootprint extends outside the selected sheet face\b|\[SHEET_BEND_CLEARANCE\]/i.test(msg)) {
    return geomRefused('Center the feature on the sheet face (omit at= or adjust at=[u,v]) or reduce feature size to clear edges and bends.', 'at');
  }
  if (/\[PLATES_DO_NOT_MATE\]|\[TABS_DO_NOT_FIT\]|\[TABS_OVERLAP\]|\[SLOTS_OVERLAP\]|\[SLOT_OUTSIDE_FACE\]|\[SLOT_TOO_DEEP\]|\[TAB_EXCEEDS_SLOT\]|\b(?:tab_and_slot|finger_joint)\s+failed\b/i.test(msg)) {
    return geomRefused('Verify plate A edge faces plate B mating face with matching overlap, or adjust edge=/face=, offset=, len=, count=, or clearance=.');
  }
  if (/\b(?:untrim_surface|unstitch_surface)\s+failed\b/i.test(msg)) {
    return geomRefused('Target a valid surface sheet or face with a trimmed loop, or adjust face=/mode=internal|all.', 'face');
  }
  if (/\b(bends too tightly|path bend radius|minimum bend radius)\b/i.test(msg)) {
    return geomRefused('Reduce the profile radius or increase corner_r/bend_r (or lengthen adjacent path segments).');
  }
  if (/\bcylindrical_wrap\b.*(?:requires a closed 2D sketch profile|exceeds cylinder circumference|meets or exceeds cylinder circumference|requires an outward cylindrical face|could not find an outward cylindrical face|degenerate dimensions|failed on)/i.test(msg)) {
    return geomRefused(
      /requires a closed 2D sketch profile/i.test(msg)
        ? 'Use a closed 2D sketch profile (rect, circle, slot, ellipse, polygon, or closed loop) for cylindrical_wrap sketch=.'
        : /circumference/i.test(msg)
          ? 'Reduce sketch width or increase wrap radius so width stays below cylinder circumference (2*pi*r).'
          : 'Target a body with an outward cylindrical face or specify explicit r=<mm> and compatible sketch dimensions.',
    );
  }
  if (/\brevolve:\s*the profile crosses the axis\b|\bcrosses the spin axis\b/i.test(msg)) {
    return geomRefused('Keep all profile radial coordinates >= 0 so the sketch does not cross the revolve axis.');
  }
  if (/\bOffset face:\s*the parent must be\b/i.test(msg)) {
    return geomRefused('Apply offset_face to a supported solid parent (box, drafted extrusion, straight polygon extrusion, through-hole plate, split/shell/boolean derived solid, or a previous offset_face).');
  }
  const missingOffsetSurfFace = msg.match(/\boffset surface:\s*face\s+"([^"]+)"\s+does not exist on source body\b/i);
  if (missingOffsetSurfFace) {
    return {
      kind: 'unknown_reference',
      severity: 'error',
      message: msg,
      ...loc,
      brokenRef: { refKind: 'face', missingRef: missingOffsetSurfFace[1], featureKind: 'offset_surface', candidates: [] },
      remediation: { action: 'replace_reference', hint: 'Select an existing native face name on the source surface body (or omit face=/faces= to offset all faces).' },
    };
  }
  if (/\bpath\s+[^:]+:\s*segment adjacent to vertex\s+\d+\s+is too short\b/i.test(msg)) {
    return geomRefused('Reduce bend_r/corner_r or lengthen the adjacent path segments so the bend fits without self-intersection.', 'bend_r');
  }
  if (/\bhollow_fill\b/i.test(msg)) {
    return geomRefused('Adjust hollow_fill tank geometry, wall/clearance inset, corner_r, or fill_ratio so a valid fluid cavity remains inside the tank.');
  }
  if (/\barc\s+r\s*\([^)]*\)\s*must be\s*>=/i.test(msg)) {
    return geomRefused('Increase arc radius r to at least half the chord length between start and end points.', 'r');
  }
  if (/\barc\s+(?:via=\s*(?:points are collinear|requires three distinct|circumcenter overflowed)|requires distinct start and end points|requires either r=|specify either r=)|\b(?:bezier segment is degenerate|line segment length must be|close requires at least one segment)\b/i.test(msg)) {
    return geomRefused('Adjust curve chain coordinates or arc parameters (distinct endpoints, non-collinear via= point, non-degenerate segment).');
  }
  if (/\bExtruded profile:\s*(?:The loop crosses itself|A loop needs 1\.\.64 segments)\b/i.test(msg)) {
    return geomRefused(/crosses itself/i.test(msg)
      ? 'Reorder or adjust sketch curve control points so the closed loop does not self-intersect.'
      : 'Simplify the sketch loop to between 1 and 64 analytic curve segments.');
  }
  if (/\b(?:extrude requires a closed sketch loop|Cannot (?:extrude|revolve|loft) open path sketch)\b/i.test(msg)) {
    return geomRefused('Add close at the end of the sketch curve chain for extrude/revolve/loft, or use thin_extrude / sweep / surface_revolve for open paths.');
  }
  if (/\ba section with curves other than lines and arcs\b/i.test(msg)) {
    return geomRefused('Shell this curved revolved profile with an open face (e.g. open=top) or replace non-circular curves with tangent lines/arcs.');
  }
  if (/\b(?:sweep|curve_feature_pattern)\s+path\s+"[^"]+"\s+must be\b/i.test(msg)) {
    return invalidParam('Provide an open path sketch (path [...], spline [...] closed=false, or open move/line/arc/bezier chain).', 'path');
  }
  if (/\bsegment \d+ must be a line or an arc with direction\b/i.test(msg)) {
    return invalidParam('Ensure each open loop segment is a valid line, arc (with direction ccw/cw), or cubic/quadratic nurbs curve.');
  }
  if (/\[OFF_SURFACE\]|\bsplit_face\s+(?:failed|curve projection failed)\b|\bface split:/i.test(msg)) {
    return geomRefused('Ensure the split curve and projection direction intersect the target face cleanly and span across its boundaries.');
  }
  if (/\bsegment\s+\d+\s+must be a line, an arc/i.test(msg)) {
    return geomRefused('Use valid line, arc (ccw/cw), or spline/nurbs segments in the sketch (or use path corner_r= / network_surface).');
  }
  if (/\bPath cut pattern:|(?:curve_feature_pattern|curve_body_pattern|rail_revolve|surface_revolve|surface_sweep)\s+failed\b/i.test(msg)) {
    return geomRefused('Check that the open curve/profile is continuous, non-degenerate, and long enough for the requested spacing, count, or sweep.');
  }
  if (/\bloft\b.*(?:must share the same (?:plane|orientation)|distinct offsets along the loft axis|require parallel section planes|sections with holes|cross or fold|folds back|coincident centroids|coplanar with zero separation|closed=true requires at least 3)/i.test(msg)) {
    return geomRefused('Place loft sections on separated non-crossing planes in progressive order along the loft path (or align planes when using guides/holes).');
  }
  if (
    /\[(?:SHELL_NO_HOLLOW|OFFSET_FOLDS|BEND_DOES_NOT_FIT|BEND_ANGLE|FLANGES_COLLIDE|EDGE_NOT_SHEET|RELIEF_REQUIRED|SHEET_IN_PIECES|NO_OPPOSING_SKIN|PERFORATE_[A-Z_]+|GUSSET_[A-Z_]+|FLAT_CUT_OUTSIDE_SHEET|PLATES_DO_NOT_MATE|TABS_DO_NOT_FIT|TABS_OVERLAP|SLOTS_OVERLAP|SLOT_OUTSIDE_FACE|SLOT_TOO_DEEP|TAB_EXCEEDS_SLOT)\]|\b(?:sheet_(?:path_flange|dimple|bead|gusset|jog|knockout|lance_tab|bridge_lance|extruded_hole|perforate|lofted_flange|convert)\s+failed|(?:tab_and_slot|finger_joint|untrim_surface|unstitch_surface)\s+failed|fillet|chamfer|shell|offset(?:_surface)?|vent|louver|loft|sweep|boolean|subtract|union|intersect|manifold|non-manifold|non-watertight|too large|insufficient slot width|wall thickness|self-intersect|degenerate solid|folds back|0 solid bodies|skipped (?:fillet|chamfer|shell))\b/i.test(msg)
  ) {
    return buildGeometryRefusedDiagnostic(msg, loc, 'error');
  }

  // 5. Unsupported feature / kernel limitation.
  if (/\b(not supported|unsupported|not implemented|engine gap|kernel limitation|cannot be combined)\b/i.test(msg)) {
    return {
      kind: 'unsupported',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'check_syntax',
        hint: 'Replace this unsupported construct or option combination with a supported alternative.',
      },
    };
  }

  // 6. Syntax / parse / structural error.
  const isArraySyntax = /Unterminated\s+[^\n]*(?:\[|array)|\bpolygon\b|\[/i.test(msg);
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
