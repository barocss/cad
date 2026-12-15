// Assembly Contact Sets management API (`StudioDoc.contactSets`, #3862).
// Pure immutable helpers to enable/disable contact sets, manage explicit occurrence pairs,
// and resolve active physical contact pairs (explicit pairs vs allComponents).
import {
  canonicalContactPair,
  canonicalContactPairKey,
  defaultContactSetsConfig,
  validateDocumentContactSets,
} from '../doc/contactSets';
import type { ContactSetPair, ContactSetsConfig, StudioDoc } from '../doc/types';

export interface EnableContactSetsOptions {
  /** Enable or disable physical contact enforcement (default: `true`). */
  readonly enabled?: boolean;
  /** When `true`, every unordered pair of distinct non-hidden occurrences participates. */
  readonly allComponents?: boolean;
  /** Optional minimum clearance margin in mm (>= 0). */
  readonly clearanceMm?: number;
  /** Optional Coulomb friction coefficient mu (>= 0). */
  readonly frictionCoefficient?: number;
}

export interface ContactSetsSummary {
  readonly enabled: boolean;
  readonly allComponents: boolean;
  readonly pairs: readonly ContactSetPair[];
  readonly resolvedPairs: readonly ContactSetPair[];
  readonly clearanceMm: number;
  readonly frictionCoefficient: number;
}

export type ContactPairMutationResult =
  | {
      readonly ok: true;
      readonly doc: StudioDoc;
      readonly pair: ContactSetPair;
      readonly added?: boolean;
      readonly removed?: boolean;
      readonly summary: ContactSetsSummary;
    }
  | {
      readonly ok: false;
      readonly doc: StudioDoc;
      readonly code: string;
      readonly message: string;
    };

const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);

function collectAssemblyOccurrenceIds(
  doc: StudioDoc,
  extraOccurrenceIds?: readonly string[],
): string[] {
  const ids = new Set<string>();
  if (doc.nodes.length > 0 && (doc.instances?.length ?? 0) > 0) {
    ids.add('base');
  }
  for (const inst of doc.instances ?? []) {
    if (!inst.hidden && inst.id.trim().length > 0) {
      ids.add(inst.id.trim());
    }
  }
  for (const pat of doc.instancePatterns ?? []) {
    const skip = new Set<number>(pat.skip ?? []);
    for (let k = 1; k < pat.count; k++) {
      if (!skip.has(k)) ids.add(`${pat.id}-${k}`);
    }
  }
  for (const extra of extraOccurrenceIds ?? []) {
    const trimmed = extra.trim();
    if (trimmed.length > 0 && !FORBIDDEN_IDS.has(trimmed)) ids.add(trimmed);
  }
  return Array.from(ids).sort();
}

/**
 * Resolve all active unordered contact pairs for `doc` according to `doc.contactSets`:
 * - When `enabled !== true`: returns `[]`.
 * - When `allComponents === true`: returns every unordered pair of distinct non-hidden occurrences.
 * - Otherwise: returns deduplicated canonical pairs from `contactSets.pairs`.
 */
export function resolveActiveContactPairs(
  doc: StudioDoc,
  extraOccurrenceIds?: readonly string[],
): readonly ContactSetPair[] {
  const cfg = doc.contactSets;
  if (!cfg || !cfg.enabled) return [];

  if (cfg.allComponents) {
    const ids = collectAssemblyOccurrenceIds(doc, extraOccurrenceIds);
    const allPairs: ContactSetPair[] = [];
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        allPairs.push([ids[i], ids[j]]);
      }
    }
    return allPairs;
  }

  const seen = new Set<string>();
  const out: ContactSetPair[] = [];
  for (const pair of cfg.pairs) {
    const a = pair[0]?.trim();
    const b = pair[1]?.trim();
    if (!a || !b || a === b || FORBIDDEN_IDS.has(a) || FORBIDDEN_IDS.has(b)) continue;
    const key = canonicalContactPairKey(a, b);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(canonicalContactPair(a, b));
  }
  return out;
}

/** Return a structured summary of `doc.contactSets`, including active resolved pairs. */
export function listContactSets(
  doc: StudioDoc,
  extraOccurrenceIds?: readonly string[],
): ContactSetsSummary {
  const cfg = doc.contactSets ?? defaultContactSetsConfig();
  return {
    enabled: cfg.enabled === true,
    allComponents: cfg.allComponents === true,
    pairs: cfg.pairs.map(([a, b]) => [a, b] as const),
    resolvedPairs: resolveActiveContactPairs(doc, extraOccurrenceIds),
    clearanceMm: typeof cfg.clearanceMm === 'number' && Number.isFinite(cfg.clearanceMm) && cfg.clearanceMm >= 0 ? cfg.clearanceMm : 0,
    frictionCoefficient:
      typeof cfg.frictionCoefficient === 'number' && Number.isFinite(cfg.frictionCoefficient) && cfg.frictionCoefficient >= 0
        ? cfg.frictionCoefficient
        : 0,
  };
}

/**
 * Enable or configure Contact Sets on `doc` immutably.
 * Returns a deterministic structured error if `clearanceMm` or `frictionCoefficient` is non-finite/negative.
 */
export function enableContactSets(
  doc: StudioDoc,
  options: EnableContactSetsOptions = {},
): { readonly ok: true; readonly doc: StudioDoc; readonly summary: ContactSetsSummary } | { readonly ok: false; readonly doc: StudioDoc; readonly code: string; readonly message: string } {
  if (options.clearanceMm !== undefined && (!Number.isFinite(options.clearanceMm) || options.clearanceMm < 0)) {
    return {
      ok: false,
      doc,
      code: 'CONTACT_SET_INVALID',
      message: 'clearanceMm must be a finite number >= 0.',
    };
  }
  if (
    options.frictionCoefficient !== undefined
    && (!Number.isFinite(options.frictionCoefficient) || options.frictionCoefficient < 0)
  ) {
    return {
      ok: false,
      doc,
      code: 'CONTACT_SET_INVALID',
      message: 'frictionCoefficient must be a finite number >= 0.',
    };
  }
  const prev = doc.contactSets ?? defaultContactSetsConfig();
  const nextCfg: ContactSetsConfig = {
    enabled: options.enabled ?? true,
    ...(options.allComponents !== undefined
      ? { allComponents: options.allComponents }
      : prev.allComponents !== undefined
        ? { allComponents: prev.allComponents }
        : {}),
    pairs: [...prev.pairs],
    ...(options.clearanceMm !== undefined
      ? { clearanceMm: options.clearanceMm }
      : prev.clearanceMm !== undefined
        ? { clearanceMm: prev.clearanceMm }
        : {}),
    ...(options.frictionCoefficient !== undefined
      ? { frictionCoefficient: options.frictionCoefficient }
      : prev.frictionCoefficient !== undefined
        ? { frictionCoefficient: prev.frictionCoefficient }
        : {}),
  };
  const nextDoc: StudioDoc = { ...doc, contactSets: nextCfg };
  const [finding] = validateDocumentContactSets(nextDoc);
  if (finding) {
    return { ok: false, doc, code: finding.code, message: finding.reason };
  }
  return { ok: true, doc: nextDoc, summary: listContactSets(nextDoc) };
}

/** Disable Contact Sets on `doc` while preserving configured pairs (never blocked by stale pairs). */
export function disableContactSets(doc: StudioDoc): StudioDoc {
  const prev = doc.contactSets ?? defaultContactSetsConfig();
  return {
    ...doc,
    contactSets: {
      ...prev,
      enabled: false,
      pairs: [...prev.pairs],
    },
  };
}

/**
 * Add an unordered physical contact pair `[occurrenceA, occurrenceB]` to `doc.contactSets`.
 * Deduplicates symmetrically (`[A, B]` == `[B, A]`), rejects self-pairs/invalid IDs,
 * and validates occurrence existence when `doc.instances` is non-empty.
 */
export function addContactPair(
  doc: StudioDoc,
  occurrenceA: string,
  occurrenceB: string,
): ContactPairMutationResult {
  const a = typeof occurrenceA === 'string' ? occurrenceA.trim() : '';
  const b = typeof occurrenceB === 'string' ? occurrenceB.trim() : '';
  if (!a || !b || FORBIDDEN_IDS.has(a) || FORBIDDEN_IDS.has(b)) {
    return {
      ok: false,
      doc,
      code: 'CONTACT_SET_INVALID',
      message: 'Contact pair requires two valid non-empty occurrence IDs.',
    };
  }
  if (a === b) {
    return {
      ok: false,
      doc,
      code: 'CONTACT_SET_SELF_PAIR',
      message: `Cannot add self-contact pair ["${a}", "${b}"].`,
    };
  }

  const pair = canonicalContactPair(a, b);
  const pairKey = canonicalContactPairKey(a, b);
  const prev = doc.contactSets ?? { enabled: true, pairs: [] };
  const alreadyPresent = prev.pairs.some(([pa, pb]) => canonicalContactPairKey(pa, pb) === pairKey);
  const nextPairs = alreadyPresent ? [...prev.pairs] : [...prev.pairs, pair];
  const nextDoc: StudioDoc = {
    ...doc,
    contactSets: {
      ...prev,
      pairs: nextPairs,
    },
  };

  const [finding] = validateDocumentContactSets(nextDoc);
  if (finding) {
    return { ok: false, doc, code: finding.code, message: finding.reason };
  }
  return {
    ok: true,
    doc: nextDoc,
    pair,
    added: !alreadyPresent,
    summary: listContactSets(nextDoc),
  };
}

/** Remove an unordered contact pair `[occurrenceA, occurrenceB]` from `doc.contactSets`. */
export function removeContactPair(
  doc: StudioDoc,
  occurrenceA: string,
  occurrenceB: string,
): ContactPairMutationResult {
  const a = typeof occurrenceA === 'string' ? occurrenceA.trim() : '';
  const b = typeof occurrenceB === 'string' ? occurrenceB.trim() : '';
  if (!a || !b || FORBIDDEN_IDS.has(a) || FORBIDDEN_IDS.has(b)) {
    return {
      ok: false,
      doc,
      code: 'CONTACT_SET_INVALID',
      message: 'Contact pair removal requires two valid non-empty occurrence IDs.',
    };
  }
  const pair = canonicalContactPair(a, b);
  const pairKey = canonicalContactPairKey(a, b);
  const prev = doc.contactSets ?? defaultContactSetsConfig();
  const nextPairs = prev.pairs.filter(([pa, pb]) => canonicalContactPairKey(pa, pb) !== pairKey);
  const removed = nextPairs.length !== prev.pairs.length;
  const nextDoc: StudioDoc = {
    ...doc,
    contactSets: {
      ...prev,
      pairs: nextPairs,
    },
  };
  return {
    ok: true,
    doc: nextDoc,
    pair,
    removed,
    summary: listContactSets(nextDoc),
  };
}
