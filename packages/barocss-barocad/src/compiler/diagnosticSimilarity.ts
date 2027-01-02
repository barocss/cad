/**
 * Pure, zero-dependency string similarity, deterministic typo matching, and
 * diagnostic message line/reference extraction helpers shared across compiler
 * diagnostics and parser auto-repair.
 */
import type { BarocadErrorContext } from './diagnosticTypes.js';

export const INFO_NOTICE_RE =
  /^(?:Static (?:pairwise assembly|base)|Motion pairwise assembly) clearance skipped\b|^Motion sweep clean-stroke ratio\b|^cut import ".*" keeping stock body intact$|^import ".*" produced 0 solid bodies$/i;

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

/** Returns `true` when `a` and `b` differ by exactly one adjacent character swap. */
export function isSingleTransposition(a: string, b: string): boolean {
  if (a.length !== b.length || a.length < 2) return false;
  const diffs: number[] = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) diffs.push(i);
  }
  return (
    diffs.length === 2 &&
    diffs[1] === diffs[0] + 1 &&
    a[diffs[0]] === b[diffs[1]] &&
    a[diffs[1]] === b[diffs[0]]
  );
}

function isUnsafeSemanticSubstitution(a: string, b: string): boolean {
  // Never silently mutate numeric grades/indices or 2nd-axis suffixes
  // (e.g. `m12` -> `m2`, `g10` -> `g1`, `count2` -> `count`, `rad1` -> `rad2`).
  if (a.replace(/[0-9]/g, '') === b.replace(/[0-9]/g, '')) {
    return true;
  }
  if (a.length !== b.length) return false;
  const diffIndices: number[] = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) diffIndices.push(i);
  }
  if (diffIndices.length === 0) return false;
  // Never silently mutate a single-character suffix after `_` (`size_z` -> `size_x`)
  // or a single-character axis prefix before `_` (`x_ground` -> `z_ground`).
  if (
    diffIndices.length === 1 &&
    ((diffIndices[0] === a.length - 1 && a.length >= 2 && a[a.length - 2] === '_') ||
      (diffIndices[0] === 0 && a.length >= 2 && a[1] === '_'))
  ) {
    return true;
  }
  return false;
}

/**
 * Returns the single, unambiguous closest schema match for `input` from `allowed`,
 * or `undefined` when the match is ambiguous, too far, too short, or semantically unsafe.
 *
 * When `canonicalize` is provided, candidates that resolve to the same canonical key
 * (e.g. a canonical key and its alias) do not count as a tie against each other.
 */
export function findUniqueClosestMatch(
  input: string,
  allowed: Iterable<string>,
  maxDist = 2,
  canonicalize?: (candidate: string) => string,
): string | undefined {
  const trimmed = input.trim();
  const needle = trimmed.toLowerCase();
  if (!needle || !(maxDist >= 0)) return undefined;

  // Conservative length-scaled edit cap:
  // - len <= 2: case-only exact match (never rewrite `z` -> `x` or `r1` -> `r2`)
  // - len === 3: single edit or adjacent transposition
  // - len >= 4: up to min(maxDist, 2)
  const effectiveMax = needle.length <= 2 ? 0 : needle.length === 3 ? Math.min(maxDist, 1) : Math.min(maxDist, 2);

  const seen = new Set<string>();
  let bestDist = Infinity;
  let bestMatches: { readonly raw: string; readonly canonical: string }[] = [];

  for (const raw of allowed) {
    if (typeof raw !== 'string' || raw.length === 0 || seen.has(raw)) continue;
    seen.add(raw);
    const candLower = raw.toLowerCase();
    let dist = levenshteinDistance(needle, candLower);
    if (dist === 2 && isSingleTransposition(needle, candLower)) {
      dist = 1;
    }
    if (dist > effectiveMax) continue;
    if (dist > 0 && isUnsafeSemanticSubstitution(needle, candLower)) continue;

    const canonical = canonicalize ? canonicalize(raw) : raw.toLowerCase();
    if (dist < bestDist) {
      bestDist = dist;
      bestMatches = [{ raw, canonical }];
    } else if (dist === bestDist) {
      bestMatches.push({ raw, canonical });
    }
  }

  if (bestMatches.length === 0) return undefined;

  // Deduplicate by canonical identity so a key and its alias don't falsely tie.
  const distinctCanonicals = new Set<string>();
  for (const m of bestMatches) distinctCanonicals.add(m.canonical);
  if (distinctCanonicals.size !== 1) return undefined;

  if (bestMatches.length === 1) return bestMatches[0].raw;
  // Multiple spellings of the same canonical key tied at equal distance: prefer canonical spelling,
  // falling back to deterministic lexical order so results never depend on Set/Iterable order.
  const canonicalTarget = bestMatches[0].canonical;
  const exactCanonical = bestMatches.find(
    (m) => m.raw === canonicalTarget || m.raw.toLowerCase() === canonicalTarget.toLowerCase(),
  );
  if (exactCanonical) return exactCanonical.raw;
  bestMatches.sort((a, b) => lexicalCmp(a.raw, b.raw));
  return bestMatches[0].raw;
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
  scored.sort(
    (a, b) =>
      a.tier - b.tier ||
      a.dist - b.dist ||
      (a.exactCase === b.exactCase ? 0 : a.exactCase ? -1 : 1) ||
      lexicalCmp(a.name, b.name),
  );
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

export function extractLineAndStatement(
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

export function parseInlineCandidates(msg: string): string[] {
  const m = msg.match(/\bcandidates:\s*([^;)]+)/i);
  return m ? m[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
}

export function parseCouldNotFindRef(msg: string): {
  featureKind: string;
  refKind: 'face' | 'edge';
  missingRef: string;
  targetBody: string;
  candidates: string[];
  suggestedReference?: string;
} | null {
  const m = msg.match(
    /^(?:Line\s+\d+:\s*)?([A-Za-z_][A-Za-z0-9_ -]*?)\s*:?\s+could not find (?:(?:cylindrical\s+)?(?:bore\s+or\s+shaft\s+|bore\s+|shaft\s+)?)?(face|edge) "([^"]+)" on "([^"]+)"/i,
  );
  if (!m) return null;
  const dymMatch = msg.match(/did you mean\s+"([^"]+)"/i);
  const inlineCands = parseInlineCandidates(msg);
  const suggestedReference = dymMatch?.[1];
  const candidates = inlineCands.length > 0 ? inlineCands : suggestedReference ? [suggestedReference] : [];
  return {
    featureKind: m[1].trim(),
    refKind: m[2].toLowerCase() as 'face' | 'edge',
    missingRef: m[3],
    targetBody: m[4],
    candidates,
    ...(suggestedReference ? { suggestedReference } : {}),
  };
}

export function parseSkippedBrokenRef(msg: string): {
  featureKind: string;
  refKind: 'face' | 'edge';
  missingRef: string;
  targetBody: string;
  candidates: string[];
  suggestedReference?: string;
  ambiguous: boolean;
} | null {
  const m = msg.match(
    /\bskipped\s+([A-Za-z_][A-Za-z0-9_-]*)\s+(?:(?:face|edge)\s+"[^"]+"\s+)?on\s+"([^"]+)"\s*\((missing|ambiguous)\s+(face|edge)\s+"([^"]+)"/i,
  );
  if (!m) return null;
  const dymMatch = msg.match(/did you mean\s+"([^"]+)"/i);
  const inlineCands = parseInlineCandidates(msg);
  const suggestedReference = dymMatch?.[1];
  const candidates = inlineCands.length > 0 ? inlineCands : suggestedReference ? [suggestedReference] : [];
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
