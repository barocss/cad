/**
 * Pure, zero-dependency machine-readable refusal diagnostics, Levenshtein
 * nearest-identifier suggestion, and structured remediation hints for `@barocss/barocad`.
 */
import { CAD_ERROR_CODES } from '@barocss/cad-model/engine';
import { matchSpecificGeometryRefusal } from './diagnosticsGeometryRules.js';
import { buildGeometryRefusedDiagnostic, REDUCE_PARAM_ORDER } from './diagnosticGeometryRefusal.js';
import { matchInvalidBooleanDiagnostic, matchSyntaxDiagnostic } from './diagnosticsSyntaxRules.js';

const KNOWN_REFUSAL_CODE_SET: ReadonlySet<string> = new Set<string>([...CAD_ERROR_CODES, 'BAD_VALUE']);

const FACE_EDIT_PREFIX_RE = /\b(?:Offset|Replace|Delete|Transform)\s+face:/i;
const FAILED_OP_NAME_RE = /\b([a-z_]+)\s+failed\b/gi;
const FAILED_GEOMETRY_OPS: ReadonlySet<string> = new Set([
  'sheet_path_flange', 'sheet_dimple', 'sheet_bead', 'sheet_gusset', 'sheet_jog',
  'sheet_knockout', 'sheet_lance_tab', 'sheet_bridge_lance', 'sheet_extruded_hole',
  'sheet_perforate', 'sheet_lofted_flange', 'sheet_convert',
  'tab_and_slot', 'finger_joint', 'untrim_surface', 'unstitch_surface',
]);
const GEOMETRY_REFUSAL_PROSE_RE =
  /\b(?:fillet|chamfer|shell|offset(?:_surface)?|vent|louver|loft|sweep|boolean|subtract|union|intersect|manifold|non-manifold|non-watertight|too large|insufficient slot width|wall thickness|self-intersect|degenerate solid|folds back|0 solid bodies|skipped (?:fillet|chamfer|shell))\b/i;

function hasKnownRefusalCode(msg: string): boolean {
  for (const m of msg.matchAll(/\[([A-Z][A-Z0-9_]+)\]/g)) {
    if (KNOWN_REFUSAL_CODE_SET.has(m[1])) return true;
  }
  return false;
}

function isGeometryRefusalProse(msg: string): boolean {
  if (FACE_EDIT_PREFIX_RE.test(msg)) return true;
  for (const m of msg.matchAll(FAILED_OP_NAME_RE)) {
    if (FAILED_GEOMETRY_OPS.has(m[1].toLowerCase())) return true;
  }
  return GEOMETRY_REFUSAL_PROSE_RE.test(msg);
}

export type BarocadDiagnosticKind =
  | 'unknown_parameter'
  | 'unknown_reference'
  | 'invalid_params'
  | 'geometry_refused'
  | 'interference_detected'
  | 'coplanar_overlap'
  | 'motion_no_op'
  | 'geometry_clamped'
  | 'check_failed'
  | 'roundtrip_mismatch'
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

function extractInvalidParamName(message: string, statement?: string): string | undefined {
  const fromMsg = message.match(/\b(?:requires positive|Invalid|parameter|option)\s+(?:[a-z]+\s+)?([a-z_][a-z0-9_]*)\b/i);
  if (fromMsg && REDUCE_PARAM_ORDER.includes(fromMsg[1].toLowerCase())) return fromMsg[1].toLowerCase();
  const neg = statement?.match(/(?:^|[\s,(])([a-z_][a-z0-9_]*)\s*=\s*-\d+(?:\.\d+)?/i);
  return neg ? neg[1] : undefined;
}

function parseInlineCandidates(msg: string): string[] {
  const m = msg.match(/\bcandidates:\s*([^;)]+)/i);
  return m ? m[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
}

function parseCouldNotFindRef(msg: string): {
  featureKind: string;
  refKind: 'face' | 'edge';
  missingRef: string;
  targetBody: string;
  candidates: string[];
  suggestedReference?: string;
} | null {
  const m = msg.match(/^(?:Line\s+\d+:\s*)?([A-Za-z_][A-Za-z0-9_ -]*?)\s*:?\s+could not find (?:(?:cylindrical\s+)?(?:bore\s+or\s+shaft\s+|bore\s+|shaft\s+)?)?(face|edge) "([^"]+)" on "([^"]+)"/i);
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

const INFO_NOTICE_RE = /^(?:Static (?:pairwise assembly|base)|Motion pairwise assembly) clearance skipped\b|^Motion sweep clean-stroke ratio\b|^cut import ".*" keeping stock body intact$|^import ".*" produced 0 solid bodies$/i;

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
    /^Coplanar overlap(?:\s*\(z-fighting\))?\s+between\s+"([^"]+)"\s+and\s+"([^"]+)"\s+on\s+plane\s+(x|y|z|custom)=([+-]?\d+(?:\.\d+)?)\s*\((\d+(?:\.\d+)?)\s*mm\^?2(?:,\s*\d+\s*facets?)?\)/i,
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
    const pairsPart = msg.match(/(?:mm\^?3(?:\s*\([^:]+\))?):\s*(.+?)\.?$/i)?.[1]?.trim();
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
  if (/\b(?:emboss|engrave)\s+text\s+"[^"]+".*(?:overflows|extends past|targets a non-planar surface)\b/i.test(msg)) {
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
  if (/\brecovered straight edge\s+"[^"]+"\s+via linear overrun\b/i.test(msg)) {
    const midMatch = msg.match(/recommended midpoint\s+\[([^\]]+)\]/i);
    return {
      kind: 'geometry_clamped',
      severity: 'warning',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'edges',
        hint: midMatch
          ? `Update edges=near(...) coordinate to the recommended edge midpoint [${midMatch[1]}].`
          : 'Update edges=near(...) coordinate to lie directly on the target edge.',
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

  // 3a. Unknown or ambiguous `render: isolate` body target (#6000).
  const isolateMissing = msg.match(/^render:\s*isolate target\s+"([^"]+)"\s+(matched no body|is ambiguous)/i);
  if (isolateMissing) {
    const missingRef = isolateMissing[1];
    const candMatch = msg.match(/\(candidates:\s*([^)]+)\)/i);
    const candidates = candMatch
      ? candMatch[1].split(',').map((s) => s.trim()).filter(Boolean)
      : [];
    return {
      kind: 'unknown_reference',
      severity: 'warning',
      message: msg,
      ...loc,
      remediation: {
        action: 'replace_reference',
        ...(candidates.length > 0 ? { candidates } : {}),
        hint: candidates.length > 0
          ? `Replace render: isolate "${missingRef}" with an existing body or part ID (e.g. ${candidates[0]}).`
          : `Check that render: isolate "${missingRef}" matches an emitted body or part ID.`,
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

  // 3c. Failed design `check` constraint warnings (#5922) & quantitative cut-miss warnings (#6080).
  if (/^Check failed:\s*/i.test(msg)) {
    return { kind: 'check_failed', severity: 'warning', message: msg, ...loc, remediation: { action: 'adjust_value', hint: 'Adjust part dimensions or placement so the design check constraint passes.' } };
  }
  if (/\bCut miss warning:/i.test(msg)) {
    return { kind: 'geometry_clamped', severity: 'warning', message: msg, ...loc, remediation: { action: 'adjust_value', hint: 'Shift the cutting tool or hole coordinates by the reported bbox delta so it intersects the stock body.' } };
  }

  // 4. Known non-fatal geometry skip / partial-application warnings (fillet/chamfer/shell).
  if (/\b(?:skipped|partially applied)\s+(?:fillet|chamfer|shell)\b|\[TANGENT_FACES\]|\bmeet tangentially\b/i.test(msg)) {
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

  // 0. Pure lexer/parser syntax errors (unrecognized statements, invalid/missing identifiers, duplicate `as`, invalid syntax, unterminated tokens) must never be shadowed by rules 1-4 (e.g. `subtract`, `union`, `NaN`, `fillet`).
  const syntaxDiag = matchSyntaxDiagnostic(msg, loc);
  if (syntaxDiag) return syntaxDiag;

  // 0b. Decompile/recompile round-trip topology/volume/metadata mismatch (#5924, #6024), failed design check (#5922),
  // spec version / circular param / arc radius mismatch diagnostics (#6080).
  if (/^Round-trip\b.*\b(?:mismatch|diverged|failed)\b/i.test(msg)) {
    return {
      kind: 'roundtrip_mismatch',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        hint: 'Decompile/recompile round-trip diverged; inspect emitted curve segments, topology, mates, checks, studies, or appearances.',
      },
    };
  }
  if (/^Check failed:\s*/i.test(msg)) {
    return { kind: 'check_failed', severity: 'error', message: msg, ...loc, remediation: { action: 'adjust_value', hint: 'Adjust part dimensions or placement so the design check constraint passes.' } };
  }
  if (/\bUnsupported BaroCAD spec version\b/i.test(msg)) {
    return { kind: 'unsupported', severity: 'error', message: msg, ...loc, remediation: { action: 'adjust_value', parameter: 'version', hint: 'Use a supported BaroCAD version header (1.0 or 1.1) or upgrade the compiler.' } };
  }
  if (/\bCircular param dependency:/i.test(msg)) {
    return { kind: 'invalid_params', severity: 'error', message: msg, ...loc, remediation: { action: 'adjust_value', hint: 'Break the circular parameter dependency cycle by replacing one default expression with a non-cyclic value.' } };
  }
  if (/\bArc radius mismatch:/i.test(msg)) {
    return { kind: 'geometry_refused', severity: 'error', message: msg, ...loc, remediation: { action: 'adjust_value', parameter: 'r', hint: 'Adjust arc center, endpoint, or radius so start and end radii match within tolerance.' } };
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

  // 1b. Unknown tour step directive (#6033).
  const unkTourDir = msg.match(/\bUnknown\s+tour\s+step\s+directive\s+"([^"]+)"/i);
  if (unkTourDir) {
    const badDir = unkTourDir[1];
    const allowedDirs = ['view', 'camera', 'caption', 'duration', 'section', 'isolate', 'floor', 'callout', 'param'];
    const candidates = rankClosestIdentifiers(badDir, allowedDirs, 3, 3);
    const suggestedParameter = candidates[0];
    return {
      kind: 'unknown_parameter',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'replace_parameter',
        parameter: badDir,
        ...(suggestedParameter ? { suggestedParameter } : {}),
        candidates: candidates.length > 0 ? candidates : allowedDirs,
        hint: suggestedParameter
          ? `Replace unknown tour step directive "${badDir}" with "${suggestedParameter}" (allowed: ${allowedDirs.join(', ')}).`
          : `Replace unknown tour step directive "${badDir}" with one of: ${allowedDirs.join(', ')}.`,
      },
    };
  }

  // 1c. Unsupported option with explicit replacement (e.g. `vent pattern=honeycomb does not support count; use slot_w instead`, #5867).
  const replaceOptMatch = msg.match(
    /\bdoes not support\s+([a-z_][a-z0-9_]*)\s*;\s*use\s+([a-z_][a-z0-9_]*)\s+instead\b/i,
  );
  if (replaceOptMatch) {
    const badParam = replaceOptMatch[1];
    const goodParam = replaceOptMatch[2];
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'replace_parameter',
        parameter: badParam,
        suggestedParameter: goodParam,
        candidates: [goodParam],
        hint: `Replace "${badParam}" with "${goodParam}".`,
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
    /\bUnknown\s+(?:tank\s+)?(anchor|body(?:\s+or\s+part)?|sketch|material|part|subassembly|plane|identifier|import|isolate\s+target)\s+"([^"]+)"/i,
  );
  if (unkRefMatch) {
    const rawKind = unkRefMatch[1].toLowerCase();
    const refKind = (rawKind.startsWith('isolate') || rawKind.startsWith('body') ? 'body' : rawKind === 'import' ? 'identifier' : rawKind) as BarocadBrokenRefKind;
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

  if (/\bCircular import detected:/i.test(msg)) {
    return { kind: 'invalid_params', severity: 'error', message: msg, ...loc, remediation: { action: 'replace_reference', hint: 'Break the circular import cycle so sub-part dependencies form a DAG.' } };
  }
  const impBudget = /\bImport nesting depth exceeded\b/i.test(msg)
    ? ['maxImportDepth', 'Flatten nested sub-part imports or increase maxImportDepth.'] as const
    : /\bImport read budget exceeded\b/i.test(msg)
      ? ['maxImportReads', 'Reduce total sibling import references or increase maxImportReads.'] as const
      : null;
  if (impBudget) {
    return { kind: 'invalid_params', severity: 'error', message: msg, ...loc, remediation: { action: 'adjust_value', parameter: impBudget[0], hint: impBudget[1] } };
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
  // 3a. Unknown tour step view/camera preset (#6033) & unknown sketch hole shape (#6001) — never syntax_error or reduce_50.
  const unkTourView = msg.match(/\bUnknown\s+tour\s+step\s+(view|camera\s+preset)\s+"([^"]*)"/i);
  if (unkTourView) {
    const parameter = unkTourView[1].toLowerCase().startsWith('camera') ? 'camera' : 'view';
    const badVal = unkTourView[2];
    const candidates = ['iso', 'front', 'back', 'left', 'right', 'top', 'bottom', 'side', 'hero-low'];
    const suggested = badVal ? suggestClosestIdentifier(badVal, candidates, 3) : undefined;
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
          ? `Replace unknown tour step ${parameter} "${badVal}" with "${suggested}" (expected: ${candidates.join(' | ')}).`
          : `Replace unknown tour step ${parameter} "${badVal}" with one of: ${candidates.join(' | ')}.`,
      },
    };
  }
  const unkHoleShape = msg.match(/\bUnknown\s+hole\s+shape\s+"([^"]*)"\s*\(expected\s+([^)]+)\)/i);
  if (unkHoleShape) {
    const badShape = unkHoleShape[1];
    const candidates = unkHoleShape[2].split(/\s*\|\s*/).map((s) => s.trim()).filter(Boolean);
    const suggested = badShape ? suggestClosestIdentifier(badShape, candidates, 3) : undefined;
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'hole',
        ...(suggested ? { suggestedParameter: suggested } : {}),
        candidates,
        hint: suggested
          ? `Replace unknown hole shape "${badShape}" with "${suggested}" (expected: ${candidates.join(' | ')}).`
          : `Replace unknown hole shape "${badShape}" with one of: ${candidates.join(' | ')} (for text cutouts, use a separate sketch text + extrude + subtract).`,
      },
    };
  }
  // 3a-bis. Missing required named parameter (`pipe_flange bcd is required`, etc.), flex_pipe zero chord, and split gap options (#6056, #6067).
  const reqParamMatch = msg.match(/\b[A-Za-z_][A-Za-z0-9_]*\s+([a-z_][a-z0-9_]*)\s+is\s+required\b/i);
  if (reqParamMatch) {
    const parameter = reqParamMatch[1].toLowerCase();
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter,
        hint: `Specify required parameter "${parameter}=<value>" on this statement.`,
      },
    };
  }
  if (/\bchord\s+distance\s+must\s+be\b/i.test(msg)) {
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'to',
        hint: 'Separate from= and to= endpoints so chord distance is strictly positive (>= 0.001 mm).',
      },
    };
  }
  if (/\bsplit\s+gap=\s*(?:requires\s+keep=both|is\s+only\s+supported)|Invalid\s+split\s+gap\b/i.test(msg)) {
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter: 'gap',
        hint: 'Use a finite non-negative gap=<mm> together with keep=both on split.',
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
    const parameter = invalidEnumMatch[1].toLowerCase();
    return {
      kind: 'invalid_params',
      severity: 'error',
      message: msg,
      ...loc,
      remediation: {
        action: 'adjust_value',
        parameter,
        hint: `Adjust ${parameter} value "${invalidEnumMatch[2]}" to satisfy expected ${expectedRaw.trim()}.`,
      },
    };
  }
  const boolDiag = matchInvalidBooleanDiagnostic(msg, loc, suggestClosestIdentifier);
  if (boolDiag) return boolDiag;
  if (
    /\b(must be (?:(?:an?\s+)?(?:positive|non-negative|finite|greater|less|between|integer))|Expected (?:finite|positive|integer|number)|out of range|outside declared range|Division by zero|Domain error|requires (?:positive|non-zero|integer|finite|labels=deg)|is supported only with mode=decal|Invalid (?:number|length|angle|dimension|radius|thickness|count|maxTotalInstances|maxImportDepth|maxImportReads)|not finite|NaN|Infinity)\b|\(expected\s+[+-]?\d+(?:\.\d+)?\.\.[+-]?\d+(?:\.\d+)?\)/i.test(msg)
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

  // 4. Geometry refusal (specific topological/sheet/surface/sketch/powertrain refusals first, then generic fillet/chamfer/shell/etc.).
  const specific = matchSpecificGeometryRefusal(msg, loc);
  if (specific) return specific;
  if (hasKnownRefusalCode(msg) || isGeometryRefusalProse(msg)) {
    return buildGeometryRefusedDiagnostic(msg, loc, 'error');
  }

  // 5. Unsupported feature / kernel limitation.
  if (/\b(not supported|does not support|unsupported|not implemented|engine gap|kernel limitation|cannot be combined)\b/i.test(msg)) {
    return { kind: 'unsupported', severity: 'error', message: msg, ...loc, remediation: { action: 'check_syntax', hint: 'Replace this unsupported construct or option combination with a supported alternative.' } };
  }

  // 5b. COTS / domain parameter clearance & range refusals (evaluated after geometry_refused).
  if (
    /\b(must be (?:at least|at most)|must (?:leave|exceed|stay|extend)(?:\s+\S+)?\s+at least|must (?:not exceed|clear|lie between|stay clear of|stay within|reach past|be narrower than|exceed)\b|leaves (?:less than|too little|insufficient)\b|leave less than\b|exceeds (?:safe|available|clear span|base length)\b|breaks through\b)/i.test(msg)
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
