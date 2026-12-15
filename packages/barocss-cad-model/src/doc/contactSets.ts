// Layer-0 validation for assembly Contact Sets (`StudioDoc.contactSets`, #3862).
// Pure schema/integrity checks with zero imports from `engine` or `assembly`.
import type { ContactSetPair, ContactSetsConfig, StudioDoc } from './types';

export type ContactSetValidationCode =
  | 'CONTACT_SET_INVALID'
  | 'CONTACT_SET_SELF_PAIR'
  | 'CONTACT_SET_DUPLICATE_PAIR'
  | 'CONTACT_SET_UNKNOWN_OCCURRENCE';

export interface ContactSetValidationFinding {
  readonly code: ContactSetValidationCode;
  readonly reason: string;
  readonly message: string;
  readonly pairIndex?: number;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ALLOWED_CONTACT_SET_KEYS = new Set(['enabled', 'allComponents', 'pairs', 'clearanceMm', 'frictionCoefficient']);
/** Upper bound matching `PATTERN_MAX` in `assembly/patternCheck.ts` to prevent untrusted `.bcad` CPU/OOM DoS (#4041). */
const MAX_INSTANCE_PATTERN_COUNT = 64;

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isValidOccurrenceId(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0 && !FORBIDDEN_KEYS.has(v.trim());
}

/** Canonical lexicographical ordering key for an unordered occurrence pair. */
export function canonicalContactPairKey(a: string, b: string): string {
  const ta = a.trim();
  const tb = b.trim();
  return ta <= tb ? `${ta}\0${tb}` : `${tb}\0${ta}`;
}

/** Canonicalize an unordered pair of occurrence IDs into sorted `[first, second]` form. */
export function canonicalContactPair(a: string, b: string): ContactSetPair {
  const ta = a.trim();
  const tb = b.trim();
  return ta <= tb ? [ta, tb] : [tb, ta];
}

function collectKnownOccurrenceIds(
  doc: Record<string, unknown>,
  findings: ContactSetValidationFinding[],
): Set<string> | null {
  const instances = doc.instances;
  if (!Array.isArray(instances) || instances.length === 0) return null;
  const known = new Set<string>();
  const nodes = doc.nodes;
  if (Array.isArray(nodes) && nodes.length > 0) known.add('base');
  for (const inst of instances) {
    if (isPlainRecord(inst) && typeof inst.id === 'string') {
      const trimmed = inst.id.trim();
      if (trimmed.length > 0 && !FORBIDDEN_KEYS.has(trimmed)) {
        known.add(trimmed);
      }
    }
  }
  const patterns = doc.instancePatterns;
  if (Array.isArray(patterns)) {
    for (let idx = 0; idx < patterns.length; idx++) {
      const pat = patterns[idx];
      if (!isPlainRecord(pat) || typeof pat.id !== 'string') continue;
      const patId = pat.id.trim();
      if (!patId || FORBIDDEN_KEYS.has(patId)) continue;
      if (
        typeof pat.count !== 'number'
        || !Number.isSafeInteger(pat.count)
        || pat.count < 1
        || pat.count > MAX_INSTANCE_PATTERN_COUNT
      ) {
        const reason = `instancePatterns[${idx}].count must be a safe integer in [1, ${MAX_INSTANCE_PATTERN_COUNT}] (got ${String(pat.count)}).`;
        findings.push({ code: 'CONTACT_SET_INVALID', reason, message: `CONTACT_SET_INVALID: ${reason}` });
        continue;
      }
      const skip = new Set<number>(Array.isArray(pat.skip) ? pat.skip.filter((s): s is number => typeof s === 'number') : []);
      for (let k = 1; k < pat.count; k++) {
        if (!skip.has(k)) known.add(`${patId}-${k}`);
      }
    }
  }
  return known;
}

function validateDocRecursive(
  doc: unknown,
  visited: WeakSet<object>,
  findings: ContactSetValidationFinding[],
): void {
  if (!isPlainRecord(doc)) return;
  if (visited.has(doc)) return;
  visited.add(doc);
  const raw = doc.contactSets;

  if (raw !== undefined) {
    if (!isPlainRecord(raw)) {
      findings.push({
        code: 'CONTACT_SET_INVALID',
        reason: 'contactSets must be an object.',
        message: 'CONTACT_SET_INVALID: contactSets must be an object.',
      });
      return;
    }

    for (const key of Object.keys(raw)) {
      if (FORBIDDEN_KEYS.has(key) || !ALLOWED_CONTACT_SET_KEYS.has(key)) {
        const reason = `contactSets contains unknown or forbidden field "${key}".`;
        findings.push({ code: 'CONTACT_SET_INVALID', reason, message: `CONTACT_SET_INVALID: ${reason}` });
      }
    }

    if (typeof raw.enabled !== 'boolean') {
      const reason = 'contactSets.enabled must be a boolean.';
      findings.push({ code: 'CONTACT_SET_INVALID', reason, message: `CONTACT_SET_INVALID: ${reason}` });
    }
    if (raw.allComponents !== undefined && typeof raw.allComponents !== 'boolean') {
      const reason = 'contactSets.allComponents must be a boolean.';
      findings.push({ code: 'CONTACT_SET_INVALID', reason, message: `CONTACT_SET_INVALID: ${reason}` });
    }
    if (raw.clearanceMm !== undefined && (typeof raw.clearanceMm !== 'number' || !Number.isFinite(raw.clearanceMm) || raw.clearanceMm < 0)) {
      const reason = 'contactSets.clearanceMm must be a finite number >= 0.';
      findings.push({ code: 'CONTACT_SET_INVALID', reason, message: `CONTACT_SET_INVALID: ${reason}` });
    }
    if (
      raw.frictionCoefficient !== undefined
      && (typeof raw.frictionCoefficient !== 'number' || !Number.isFinite(raw.frictionCoefficient) || raw.frictionCoefficient < 0)
    ) {
      const reason = 'contactSets.frictionCoefficient must be a finite number >= 0.';
      findings.push({ code: 'CONTACT_SET_INVALID', reason, message: `CONTACT_SET_INVALID: ${reason}` });
    }

    if (!Array.isArray(raw.pairs)) {
      const reason = 'contactSets.pairs must be an array of [occurrenceA, occurrenceB] tuples.';
      findings.push({ code: 'CONTACT_SET_INVALID', reason, message: `CONTACT_SET_INVALID: ${reason}` });
    } else {
      const knownIds = collectKnownOccurrenceIds(doc, findings);
      const seen = new Set<string>();
      for (let i = 0; i < raw.pairs.length; i++) {
        const pair = raw.pairs[i];
        if (!Array.isArray(pair) || pair.length !== 2 || !isValidOccurrenceId(pair[0]) || !isValidOccurrenceId(pair[1])) {
          const reason = `contactSets.pairs[${i}] must be a [occurrenceA, occurrenceB] tuple of non-empty occurrence IDs.`;
          findings.push({ code: 'CONTACT_SET_INVALID', reason, message: `CONTACT_SET_INVALID: ${reason}`, pairIndex: i });
          continue;
        }
        const a = pair[0].trim();
        const b = pair[1].trim();
        if (a === b) {
          const reason = `contactSets.pairs[${i}] cannot pair occurrence "${a}" with itself.`;
          findings.push({ code: 'CONTACT_SET_SELF_PAIR', reason, message: `CONTACT_SET_SELF_PAIR: ${reason}`, pairIndex: i });
          continue;
        }
        const key = canonicalContactPairKey(a, b);
        if (seen.has(key)) {
          const reason = `contactSets.pairs[${i}] duplicates existing contact pair ["${a}", "${b}"].`;
          findings.push({ code: 'CONTACT_SET_DUPLICATE_PAIR', reason, message: `CONTACT_SET_DUPLICATE_PAIR: ${reason}`, pairIndex: i });
          continue;
        }
        seen.add(key);

        if (knownIds) {
          if (!knownIds.has(a)) {
            const reason = `contactSets.pairs[${i}] references unknown occurrence "${a}".`;
            findings.push({ code: 'CONTACT_SET_UNKNOWN_OCCURRENCE', reason, message: `CONTACT_SET_UNKNOWN_OCCURRENCE: ${reason}`, pairIndex: i });
          }
          if (!knownIds.has(b)) {
            const reason = `contactSets.pairs[${i}] references unknown occurrence "${b}".`;
            findings.push({ code: 'CONTACT_SET_UNKNOWN_OCCURRENCE', reason, message: `CONTACT_SET_UNKNOWN_OCCURRENCE: ${reason}`, pairIndex: i });
          }
        }
      }
    }
  }

  // Validate nested sub-assembly instances as well (cycle-safe via WeakSet).
  if (Array.isArray(doc.instances)) {
    for (const inst of doc.instances) {
      if (isPlainRecord(inst) && isPlainRecord(inst.doc)) {
        validateDocRecursive(inst.doc, visited, findings);
      }
    }
  }
}

/**
 * Validate `doc.contactSets` (recursively across nested sub-assembly instances) for structural,
 * numeric, prototype-safety, duplicate-pair, self-pair, and occurrence-reference integrity.
 */
export function validateDocumentContactSets(doc: unknown): readonly ContactSetValidationFinding[] {
  const findings: ContactSetValidationFinding[] = [];
  validateDocRecursive(doc, new WeakSet<object>(), findings);
  return findings;
}

/** First validation problem for `doc.contactSets`, or `null` if valid. */
export function contactSetsDocumentProblem(doc: unknown): string | null {
  const [first] = validateDocumentContactSets(doc);
  return first ? first.message : null;
}

/** Normalized default ContactSetsConfig when omitted on a document. */
export function defaultContactSetsConfig(): ContactSetsConfig {
  return {
    enabled: false,
    allComponents: false,
    pairs: [],
  };
}

/** Check whether a document currently has physical Contact Sets enabled. */
export function isContactSetsEnabled(doc: Pick<StudioDoc, 'contactSets'> | null | undefined): boolean {
  return doc?.contactSets?.enabled === true;
}
