// Linked Sub-Assembly Occurrence Configuration Binding, (Digest, Config) Caching & Timeline-Safe Relink (#3870).
import type {
  InstanceMirror,
  InstancePattern,
  LinkedDesignBinding,
  LinkedDesignDefinition,
  PartFrameIsolation,
  PartInstance,
  StudioDoc,
} from '../doc/types';
import {
  hostOf,
  isOccurrencePathOrDescendant,
  rewriteOccurrencePathPrefix,
} from '../doc/occurrencePath';
import { canonical, nextRevision } from '../util/revision';
import { sha256Hex } from '../util/sha256';
import {
  applyConfigurationToDoc,
  findConfigurationRow,
  migrateLegacyConfigurations,
} from '../engine/configurations';
import { evaluateDoc, type EvalResult } from '../engine/evaluate';
import { syncParameterDrivenExpressions } from '../engine/parameterUsages';
import { refusal } from '../engine/refusal';
import { assertRouteBundleDocument } from '../engine/routeBundle';
import { fillPatternDocumentProblem } from '../engine/fillFeaturePattern';
import { curvePatternDocumentProblem } from '../engine/curveFeaturePattern';
import { checkPartEdit } from '../frames/skeleton';
import { assemblyCutTargetProblem, assemblyCutTrialProblem } from './cuts';
import { freshPartId, newerRevision, revisionOf } from './definitions';
import { solveDoc, type SolveProblem } from './edit';
import { faceTableOf, rememberFaceTable, tablesFor } from './faces';
import {
  assertPartFrameIsolation,
  isValidFrameIsolationValue,
  LOCAL_DATUM_MATE_PLANES,
  partFrameIsolationOf,
  siblingPartIdsOf,
} from './frameIsolation';
import { heldLooks } from './looks';
import type { FaceTable, Mate, MateFace, MateKind, Vec3 } from './mates';
import { drivenRefusal, expandPatterns } from './patterns';
import { patternProblem } from './patternCheck';
import { nextInstanceId } from './takenIds';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Deterministic content digest of a linked source document (ignores volatile display/direct fields). */
export function linkedDesignDigest(doc: StudioDoc): string {
  return sha256Hex(new TextEncoder().encode(canonical({ ...doc, render: undefined, direct: undefined })));
}

function normalizeParamOverrides(
  raw: Readonly<Record<string, number>> | undefined,
  field: string,
): Record<string, number> | undefined {
  if (raw === undefined) return undefined;
  const out: Record<string, number> = {};
  const keys = Object.keys(raw).sort();
  for (const k of keys) {
    if (!k.trim() || FORBIDDEN_KEYS.has(k)) {
      throw refusal('OCCURRENCE_CONFIG_INVALID', `${field}: invalid parameter override key ${JSON.stringify(k)}.`);
    }
    const v = raw[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw refusal('OCCURRENCE_CONFIG_INVALID', `${field}.${k} must be a finite number (got ${String(v)}).`);
    }
    out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function canonicalOverridesKey(overrides?: Readonly<Record<string, number>>): string {
  if (!overrides) return '';
  const keys = Object.keys(overrides).sort();
  if (!keys.length) return '';
  return keys.map(k => `${k}=${overrides[k]}`).join(',');
}

/** Builds the canonical cache key for a linked occurrence evaluation `(sourceDigest, configurationKey, parameterOverrides, frameIsolation)`. */
export function linkedOccurrenceCacheKey(
  sourceDigest: string,
  configurationKey?: string | null,
  parameterOverrides?: Readonly<Record<string, number>>,
  frameIsolation?: 'shared' | 'local-only',
): string {
  const isoSuffix = frameIsolation && frameIsolation !== 'shared' ? `|iso:${frameIsolation}` : '';
  return `${sourceDigest}|cfg:${configurationKey ?? ''}|ov:${canonicalOverridesKey(parameterOverrides)}${isoSuffix}`;
}

function assertLinkablePartDoc(part: StudioDoc, label: string, parentDoc?: StudioDoc): void {
  if (!part || typeof part !== 'object' || part.format !== 'barocss-cad-model' || !Array.isArray(part.nodes)) {
    throw refusal('LINKED_DESIGN_INVALID', `${label}: linked design must be a valid StudioDoc.`);
  }
  try {
    assertRouteBundleDocument({ schema: 3, instances: [{ doc: part }] });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    throw refusal('LINKED_DESIGN_INVALID', `${label}: ${message} Detach linked route bundles before linking this design.`);
  }
  const pathProblem = fillPatternDocumentProblem(part) ?? curvePatternDocumentProblem({ instances: [{ doc: part }] });
  if (pathProblem) throw refusal('LINKED_DESIGN_INVALID', `${label}: ${pathProblem}`);
  if (parentDoc && part === parentDoc) {
    throw refusal('LINKED_DESIGN_INVALID', `${label}: a document cannot link to itself.`);
  }
}

interface ResolvedConfigApplication {
  readonly doc: StudioDoc;
  readonly configurationRowId?: string;
  readonly configurationId?: string;
  readonly partNumber?: string;
  readonly parameterOverrides?: Record<string, number>;
}

/**
 * Materializes a configured occurrence `StudioDoc` cleanly from a canonical `sourceDoc`,
 * applying `configurationRowId` / `configurationId` and explicit `parameterOverrides` without cumulative drift.
 */
function materializeConfiguredDoc(
  sourceDoc: StudioDoc,
  options: {
    readonly configurationRowId?: string;
    readonly configurationId?: string;
    readonly parameterOverrides?: Readonly<Record<string, number>>;
    readonly label: string;
  },
): ResolvedConfigApplication {
  const overrides = normalizeParamOverrides(options.parameterOverrides, `${options.label}.parameterOverrides`);
  const hasTable = Boolean(sourceDoc.designTable?.rows.length || (sourceDoc.configurations && Object.keys(sourceDoc.configurations).length));
  const wantRowId = options.configurationRowId?.trim() || undefined;
  const wantConfigId = options.configurationId?.trim() || undefined;

  let baseDoc: StudioDoc = sourceDoc;
  let resolvedRowId: string | undefined;
  let resolvedConfigId: string | undefined;
  let resolvedPartNumber: string | undefined;

  if (wantRowId || wantConfigId) {
    if (!hasTable) {
      throw refusal(
        'OCCURRENCE_CONFIG_UNKNOWN',
        `${options.label}: requested configuration "${wantRowId ?? wantConfigId}", but the linked design defines no configurations.`,
      );
    }
    const table = migrateLegacyConfigurations(sourceDoc);
    const byRowId = wantRowId ? findConfigurationRow(table, wantRowId) : undefined;
    const byConfigId = wantConfigId ? findConfigurationRow(table, wantConfigId) : undefined;
    if (wantRowId && !byRowId) {
      throw refusal(
        'OCCURRENCE_CONFIG_UNKNOWN',
        `${options.label}: configuration rowId "${wantRowId}" was not found (available: ${table.rows.map(r => r.rowId ?? r.id).join(', ')}).`,
      );
    }
    if (wantConfigId && !byConfigId) {
      throw refusal(
        'OCCURRENCE_CONFIG_UNKNOWN',
        `${options.label}: configuration "${wantConfigId}" was not found (available: ${table.rows.map(r => r.id).join(', ')}).`,
      );
    }
    if (byRowId && byConfigId && byRowId !== byConfigId) {
      throw refusal(
        'OCCURRENCE_CONFIG_INVALID',
        `${options.label}: configurationRowId "${wantRowId}" (${byRowId.id}) conflicts with configurationId "${wantConfigId}" (${byConfigId.id}).`,
      );
    }
    const row = (byRowId ?? byConfigId)!;
    const applied = applyConfigurationToDoc(sourceDoc, row.rowId ?? row.id);
    baseDoc = applied.doc;
    resolvedRowId = applied.resolvedRow?.rowId;
    resolvedConfigId = applied.resolvedRow?.id;
    resolvedPartNumber = applied.resolvedRow?.partNumber;
  } else if (sourceDoc.designTable?.activeConfigurationId || sourceDoc.designTable?.defaultConfigurationId) {
    const selector = sourceDoc.designTable.activeConfigurationId ?? sourceDoc.designTable.defaultConfigurationId;
    if (selector) {
      const row = findConfigurationRow(sourceDoc.designTable, selector);
      if (row) {
        const applied = applyConfigurationToDoc(sourceDoc, row.rowId ?? row.id);
        baseDoc = applied.doc;
        resolvedRowId = applied.resolvedRow?.rowId;
        resolvedConfigId = applied.resolvedRow?.id;
        resolvedPartNumber = applied.resolvedRow?.partNumber;
      }
    }
  }

  if (overrides) {
    const mergedParams = { ...baseDoc.parameters, ...overrides };
    const nextDoc: StudioDoc = {
      ...baseDoc,
      parameters: mergedParams,
    };
    baseDoc = syncParameterDrivenExpressions(nextDoc);
  }

  return {
    doc: baseDoc,
    ...(resolvedRowId ? { configurationRowId: resolvedRowId } : {}),
    ...(resolvedConfigId ? { configurationId: resolvedConfigId } : {}),
    ...(resolvedPartNumber ? { partNumber: resolvedPartNumber } : {}),
    ...(overrides ? { parameterOverrides: overrides } : {}),
  };
}

// ---------------------------------------------------------------------------
// 1. (sourceDocumentDigest, configurationId) B-Rep & TopoKey Cache
// ---------------------------------------------------------------------------

export interface LinkedDesignCacheEntry {
  readonly key: string;
  readonly sourceDigest: string;
  readonly configurationRowId?: string;
  readonly configurationId?: string;
  readonly doc: StudioDoc;
  readonly evaluation: EvalResult;
  readonly faceTable: FaceTable;
}

export interface LinkedDesignCacheStats {
  readonly hits: number;
  readonly misses: number;
  readonly size: number;
}

/**
 * Deterministic cache keyed by `(sourceDocumentDigest, configurationId, parameterOverrides)`
 * so occurrences sharing the same linked design & configuration share one evaluated B-Rep & `FaceTable` (`TopoKey` map).
 */
export class LinkedDesignCache {
  private readonly entries = new Map<string, LinkedDesignCacheEntry>();
  private hits = 0;
  private misses = 0;

  constructor(private readonly maxEntries = 256) {}

  get(key: string): LinkedDesignCacheEntry | undefined {
    const found = this.entries.get(key);
    if (!found) return undefined;
    // LRU touch
    this.entries.delete(key);
    this.entries.set(key, found);
    this.hits++;
    return found;
  }

  getOrEvaluate(
    key: string,
    meta: {
      readonly sourceDigest: string;
      readonly configurationRowId?: string;
      readonly configurationId?: string;
      readonly doc: StudioDoc;
    },
    evaluate: (doc: StudioDoc) => EvalResult = d => evaluateDoc(d, 0),
  ): { readonly entry: LinkedDesignCacheEntry; readonly hit: boolean } {
    const existing = this.get(key);
    if (existing) return { entry: existing, hit: true };
    this.misses++;
    const evaluation = evaluate(meta.doc);
    const baseTable = faceTableOf(meta.doc);
    rememberFaceTable(meta.doc, baseTable);
    const faceTable: FaceTable = meta.doc.frameIsolation === 'local-only'
      ? { ...LOCAL_DATUM_MATE_PLANES, ...baseTable }
      : baseTable;
    const entry: LinkedDesignCacheEntry = {
      key,
      sourceDigest: meta.sourceDigest,
      ...(meta.configurationRowId ? { configurationRowId: meta.configurationRowId } : {}),
      ...(meta.configurationId ? { configurationId: meta.configurationId } : {}),
      doc: meta.doc,
      evaluation,
      faceTable,
    };
    this.entries.set(key, entry);
    if (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    return { entry, hit: false };
  }

  clear(): void {
    this.entries.clear();
    this.hits = 0;
    this.misses = 0;
  }

  getStats(): LinkedDesignCacheStats {
    return { hits: this.hits, misses: this.misses, size: this.entries.size };
  }
}

export interface LinkedOccurrenceEvaluation {
  readonly occurrenceId: string;
  readonly sourceId: string | null;
  readonly sourceDigest: string;
  readonly configurationRowId?: string;
  readonly configurationId?: string;
  readonly cacheKey: string;
  readonly cacheHit: boolean;
  readonly evaluation: EvalResult;
  readonly faceTable: FaceTable;
}

export interface EvaluateLinkedOccurrencesOptions {
  readonly cache?: LinkedDesignCache;
  readonly evaluate?: (doc: StudioDoc) => EvalResult;
  readonly includeHidden?: boolean;
}

/**
 * Evaluates all assembly occurrences through a `(sourceDocumentDigest, configurationId)` cache,
 * sharing evaluated B-Rep & `FaceTable` (`TopoKey`) entries across identically configured occurrences.
 */
export function evaluateLinkedOccurrences(
  doc: StudioDoc,
  options: EvaluateLinkedOccurrencesOptions = {},
): {
  readonly occurrences: Readonly<Record<string, LinkedOccurrenceEvaluation>>;
  readonly cache: LinkedDesignCache;
  readonly stats: LinkedDesignCacheStats;
} {
  const cache = options.cache ?? new LinkedDesignCache();
  const evaluate = options.evaluate ?? (d => evaluateDoc(d, 0));
  const occurrences: Record<string, LinkedOccurrenceEvaluation> = {};

  for (const inst of doc.instances ?? []) {
    if (inst.hidden && !options.includeHidden) continue;
    const binding = inst.linkedDesign;
    const sourceId = binding?.sourceId ?? inst.part?.id ?? null;
    const handedMirror = Boolean(inst.mirror && doc.instanceMirrors?.some(m => m.id === inst.mirror!.id && m.handed));
    const sourceDigest = handedMirror
      ? linkedDesignDigest(inst.doc)
      : (binding?.sourceDigest ?? linkedDesignDigest(inst.doc));
    const configRowId = binding?.configurationRowId ?? inst.configurationRowId;
    const configId = binding?.configurationId ?? inst.configuration;
    const configKey = configRowId ?? configId ?? null;
    const overrides = binding?.parameterOverrides ?? inst.parameterOverrides;
    const effectiveIso = partFrameIsolationOf(inst) ?? inst.doc.frameIsolation;
    const resolvedIso: 'shared' | 'local-only' = effectiveIso === 'local-only' ? 'local-only' : 'shared';
    const evalDoc: StudioDoc = effectiveIso !== undefined && inst.doc.frameIsolation !== effectiveIso
      ? { ...inst.doc, frameIsolation: effectiveIso }
      : inst.doc;
    const key = linkedOccurrenceCacheKey(sourceDigest, configKey, overrides, resolvedIso);

    const { entry, hit } = cache.getOrEvaluate(
      key,
      {
        sourceDigest,
        configurationRowId: configRowId,
        configurationId: configId,
        doc: evalDoc,
      },
      evaluate,
    );
    occurrences[inst.id] = {
      occurrenceId: inst.id,
      sourceId,
      sourceDigest,
      ...(configRowId ? { configurationRowId: configRowId } : {}),
      ...(configId ? { configurationId: configId } : {}),
      cacheKey: key,
      cacheHit: hit,
      evaluation: entry.evaluation,
      faceTable: entry.faceTable,
    };
  }

  return { occurrences, cache, stats: cache.getStats() };
}

// ---------------------------------------------------------------------------
// 2. Insert Linked Design & Per-Occurrence Configuration Binding
// ---------------------------------------------------------------------------

export interface InsertLinkedDesignOptions {
  /** External part/sub-assembly document to link. Omit only when reusing an already-registered `sourceId`. */
  readonly doc?: StudioDoc;
  /** Stable linked design ID (reuses an existing `doc.linkedDesigns[sourceId]` if present; auto-allocated when omitted). */
  readonly sourceId?: string;
  /** Optional external file path (stored for `refreshLinkedDesigns` lookup). */
  readonly sourcePath?: string;
  /** Display name for the new occurrence (defaults to linked design name or `sourceId`). */
  readonly name?: string;
  /** Optional revision string (defaults to `revisionOf(sourceDoc)`). */
  readonly rev?: string;
  /** Immutable configuration rowId to bind on this occurrence. */
  readonly configurationRowId?: string;
  /** Configuration ID or name to bind on this occurrence (e.g. `'short'`, `'tall'`). */
  readonly configurationId?: string;
  /** Explicit numeric parameter overrides layered on top of the bound configuration. */
  readonly parameterOverrides?: Readonly<Record<string, number>>;
  /** Placement translation in mm. */
  readonly position?: Vec3;
  /** Placement Euler XYZ rotation in degrees. */
  readonly rotation?: Vec3;
  readonly grounded?: boolean;
  readonly frameIsolation?: PartFrameIsolation;
}

export interface InsertLinkedDesignResult {
  readonly doc: StudioDoc;
  readonly occurrenceId: string;
  readonly sourceId: string;
  readonly sourceDigest: string;
  readonly configurationRowId?: string;
  readonly configurationId?: string;
  readonly partNumber?: string;
  readonly problems: readonly SolveProblem[];
}

/**
 * Inserts a linked external part/sub-assembly occurrence bound to a canonical `StudioDoc.linkedDesigns[sourceId]`
 * entry and an independent per-occurrence configuration (`configurationRowId` / `configurationId` + `parameterOverrides`).
 */
export function insertLinkedDesign(
  doc: StudioDoc,
  options: InsertLinkedDesignOptions,
): InsertLinkedDesignResult {
  const existingMap = doc.linkedDesigns ?? {};
  const requestedSourceId = options.sourceId?.trim() || undefined;
  if (requestedSourceId && FORBIDDEN_KEYS.has(requestedSourceId)) {
    throw refusal('LINKED_DESIGN_INVALID', `sourceId "${requestedSourceId}" is a reserved property name.`);
  }
  const existingDef = requestedSourceId && Object.hasOwn(existingMap, requestedSourceId)
    ? existingMap[requestedSourceId]
    : undefined;

  const sourceDoc = options.doc ?? existingDef?.doc;
  if (!sourceDoc) {
    throw refusal(
      'LINKED_DESIGN_UNKNOWN',
      requestedSourceId
        ? `No linked design "${requestedSourceId}" is registered in this document; supply a source doc.`
        : 'insertLinkedDesign requires either a source `doc` or an existing `sourceId`.',
    );
  }
  const sourceId = requestedSourceId ?? freshPartId(doc);
  const label = options.name?.trim() || existingDef?.name || sourceId;
  assertLinkablePartDoc(sourceDoc, label, doc);

  if (options.frameIsolation !== undefined && !isValidFrameIsolationValue(options.frameIsolation)) {
    throw refusal('VALUE', `${label}: "frameIsolation" must be "shared" or "local-only", not ${JSON.stringify(options.frameIsolation)}.`);
  }

  const canonicalSourceDoc: StudioDoc = { ...sourceDoc, render: undefined, direct: undefined };
  const digest = linkedDesignDigest(canonicalSourceDoc);
  // Prevent silent clobbering of an existing linked design entry when caller passes a conflicting doc under the same sourceId (#4035 review)
  if (existingDef && options.doc !== undefined && existingDef.digest !== digest) {
    throw refusal(
      'LINKED_DESIGN_INVALID',
      `Linked design "${sourceId}" is already registered with a different document (digest ${existingDef.digest.slice(0, 8)} vs ${digest.slice(0, 8)}). Use a distinct sourceId or call refreshLinkedDesigns to update existing occurrences.`,
    );
  }
  const rev = options.rev?.trim() || existingDef?.rev || revisionOf(canonicalSourceDoc);
  const sourcePath = options.sourcePath?.trim() || existingDef?.sourcePath;

  const materialized = materializeConfiguredDoc(canonicalSourceDoc, {
    configurationRowId: options.configurationRowId,
    configurationId: options.configurationId,
    parameterOverrides: options.parameterOverrides,
    label,
  });

  const effectiveIsolation = options.frameIsolation ?? materialized.doc.frameIsolation;
  const resolvedDoc: StudioDoc = effectiveIsolation !== undefined
    ? { ...materialized.doc, frameIsolation: effectiveIsolation }
    : materialized.doc;

  const occurrenceId = nextInstanceId(doc, 'p');
  assertPartFrameIsolation(resolvedDoc, {
    partId: occurrenceId,
    siblingPartIds: siblingPartIdsOf(doc, occurrenceId),
    publishedElements: doc.publishedElements,
    isolation: effectiveIsolation,
  });

  const defEntry: LinkedDesignDefinition = {
    id: sourceId,
    name: existingDef?.name ?? label,
    ...(sourcePath ? { sourcePath } : {}),
    rev,
    digest,
    doc: canonicalSourceDoc,
  };

  const binding: LinkedDesignBinding = {
    sourceId,
    ...(sourcePath ? { sourcePath } : {}),
    sourceDigest: digest,
    revision: rev,
    ...(materialized.configurationRowId ? { configurationRowId: materialized.configurationRowId } : {}),
    ...(materialized.configurationId ? { configurationId: materialized.configurationId } : {}),
    ...(materialized.parameterOverrides ? { parameterOverrides: materialized.parameterOverrides } : {}),
  };

  const inst: PartInstance = {
    id: occurrenceId,
    name: label,
    doc: resolvedDoc,
    position: options.position ? [options.position[0], options.position[1], options.position[2]] : [0, 0, 0],
    rotation: options.rotation ? [options.rotation[0], options.rotation[1], options.rotation[2]] : [0, 0, 0],
    ...(options.grounded ? { grounded: true } : {}),
    ...(effectiveIsolation !== undefined ? { frameIsolation: effectiveIsolation } : {}),
    part: { id: sourceId, rev, ...(sourcePath ? { source: sourcePath } : {}) },
    linkedDesign: binding,
    ...(materialized.configurationRowId ? { configurationRowId: materialized.configurationRowId } : {}),
    ...(materialized.configurationId ? { configuration: materialized.configurationId } : {}),
    ...(materialized.partNumber ? { partNumber: materialized.partNumber } : {}),
    ...(materialized.parameterOverrides ? { parameterOverrides: materialized.parameterOverrides } : {}),
  };

  const prevInstances = doc.instances ?? [];
  const nextDoc: StudioDoc = {
    ...doc,
    linkedDesigns: { ...existingMap, [sourceId]: defEntry },
    instances: [...prevInstances, inst],
  };
  const solved = solveDoc(nextDoc, prevInstances);

  return {
    doc: solved.doc,
    occurrenceId,
    sourceId,
    sourceDigest: digest,
    ...(materialized.configurationRowId ? { configurationRowId: materialized.configurationRowId } : {}),
    ...(materialized.configurationId ? { configurationId: materialized.configurationId } : {}),
    ...(materialized.partNumber ? { partNumber: materialized.partNumber } : {}),
    problems: solved.problems,
  };
}

export interface SetOccurrenceConfigurationOptions {
  /** Immutable configuration rowId to bind (pass `null` to clear explicit selection to default). */
  readonly configurationRowId?: string | null;
  /** Configuration ID or name to bind (pass `null` to clear explicit selection to default). */
  readonly configurationId?: string | null;
  /** Explicit numeric parameter overrides layered on top (pass `null` to clear overrides; omit to preserve existing). */
  readonly parameterOverrides?: Readonly<Record<string, number>> | null;
}

export interface SetOccurrenceConfigurationResult {
  readonly doc: StudioDoc;
  readonly occurrenceId: string;
  readonly configurationRowId?: string;
  readonly configurationId?: string;
  readonly partNumber?: string;
  readonly problems: readonly SolveProblem[];
}

/**
 * Rebinds a single occurrence (and its derived pattern/mirror copies) to a different configuration row
 * and/or parameter overrides, always re-evaluating from the canonical linked source template without cumulative drift.
 */
export function setOccurrenceConfiguration(
  doc: StudioDoc,
  occurrenceId: string,
  options: SetOccurrenceConfigurationOptions,
): SetOccurrenceConfigurationResult {
  const instances = doc.instances ?? [];
  const inst = instances.find(i => i.id === occurrenceId);
  if (!inst) {
    throw refusal('NO_PART', `No occurrence "${occurrenceId}" found in document.`);
  }
  const driven = drivenRefusal(doc, inst.id, 'change its seed occurrence configuration instead (derived copies follow it).');
  if (driven) throw driven;

  const sourceId = inst.linkedDesign?.sourceId ?? inst.part?.id;
  const linkedDef = sourceId && doc.linkedDesigns && Object.hasOwn(doc.linkedDesigns, sourceId)
    ? doc.linkedDesigns[sourceId]
    : undefined;
  const canonicalSource = linkedDef?.doc ?? inst.doc;

  const nextRowId = options.configurationRowId === null
    ? undefined
    : options.configurationRowId !== undefined
      ? options.configurationRowId
      : options.configurationId !== undefined
        ? undefined
        : inst.linkedDesign?.configurationRowId ?? inst.configurationRowId;
  const nextConfigId = options.configurationId === null
    ? undefined
    : options.configurationId !== undefined
      ? options.configurationId
      : options.configurationRowId !== undefined
        ? undefined
        : inst.linkedDesign?.configurationId ?? inst.configuration;
  const nextOverrides = options.parameterOverrides === null
    ? undefined
    : options.parameterOverrides !== undefined
      ? options.parameterOverrides
      : inst.linkedDesign?.parameterOverrides ?? inst.parameterOverrides;

  const materialized = materializeConfiguredDoc(canonicalSource, {
    configurationRowId: nextRowId,
    configurationId: nextConfigId,
    parameterOverrides: nextOverrides,
    label: `${inst.name} (${inst.id})`,
  });

  const iso = partFrameIsolationOf(inst);
  const resolvedDoc: StudioDoc = iso !== undefined
    ? { ...materialized.doc, frameIsolation: iso }
    : materialized.doc;

  const nextBinding: LinkedDesignBinding | undefined = inst.linkedDesign
    ? {
        sourceId: inst.linkedDesign.sourceId,
        ...(inst.linkedDesign.sourcePath ? { sourcePath: inst.linkedDesign.sourcePath } : {}),
        sourceDigest: linkedDef?.digest ?? inst.linkedDesign.sourceDigest,
        ...(linkedDef?.rev ?? inst.linkedDesign.revision ? { revision: linkedDef?.rev ?? inst.linkedDesign.revision } : {}),
        ...(materialized.configurationRowId ? { configurationRowId: materialized.configurationRowId } : {}),
        ...(materialized.configurationId ? { configurationId: materialized.configurationId } : {}),
        ...(materialized.parameterOverrides ? { parameterOverrides: materialized.parameterOverrides } : {}),
      }
    : undefined;

  const updatedInst: PartInstance = {
    ...inst,
    doc: resolvedDoc,
    ...(nextBinding ? { linkedDesign: nextBinding } : {}),
  };
  if (materialized.configurationRowId) updatedInst.configurationRowId = materialized.configurationRowId;
  else delete updatedInst.configurationRowId;
  if (materialized.configurationId) updatedInst.configuration = materialized.configurationId;
  else delete updatedInst.configuration;
  if (materialized.partNumber) updatedInst.partNumber = materialized.partNumber;
  else delete updatedInst.partNumber;
  if (materialized.parameterOverrides) updatedInst.parameterOverrides = materialized.parameterOverrides;
  else delete updatedInst.parameterOverrides;

  const nextInstances = instances.map(i => (i.id === inst.id ? updatedInst : i));
  const solved = solveDoc({ ...doc, instances: nextInstances }, instances);

  return {
    doc: solved.doc,
    occurrenceId: inst.id,
    ...(materialized.configurationRowId ? { configurationRowId: materialized.configurationRowId } : {}),
    ...(materialized.configurationId ? { configurationId: materialized.configurationId } : {}),
    ...(materialized.partNumber ? { partNumber: materialized.partNumber } : {}),
    problems: solved.problems,
  };
}

// ---------------------------------------------------------------------------
// 3. Geometric TopoKey Mate Rematching & Structured Relink Diagnostics
// ---------------------------------------------------------------------------

export type RelinkDiagnosticFeatureKind =
  | 'mate'
  | 'pattern'
  | 'mirror'
  | 'assembly-cut'
  | 'body-look'
  | 'frame'
  | 'configuration'
  | 'timeline';

export type RelinkDiagnosticSeverity = 'info' | 'warning' | 'error';
export type RelinkDiagnosticStatus = 'preserved' | 'retargeted' | 'broken';

export interface RelinkDiagnostic {
  readonly featureKind: RelinkDiagnosticFeatureKind;
  readonly featureId: string;
  readonly severity: RelinkDiagnosticSeverity;
  readonly status: RelinkDiagnosticStatus;
  readonly code: string;
  readonly oldPath: string;
  readonly newPath: string;
  readonly oldRef?: string;
  readonly newRef?: string;
  readonly message: string;
}

const dot3 = (a: readonly number[], b: readonly number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const dist3 = (a: readonly number[], b: readonly number[]): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Checks whether a `MateFace` kind is geometrically valid for a given `MateKind`. */
function isFaceKindAllowedForMate(face: MateFace, mateKind: MateKind): boolean {
  switch (mateKind) {
    case 'concentric':
    case 'cylindrical':
    case 'gear':
    case 'screw':
    case 'universal':
      return face.kind === 'cylinder' || face.kind === 'cone' || face.kind === 'circle' || face.kind === 'sphere';
    case 'angle':
    case 'distance':
      return face.kind === 'plane' || face.kind === 'cylinder' || face.kind === 'line' || face.kind === 'cone';
    case 'ball':
      return face.kind === 'sphere' || face.kind === 'plane' || face.kind === 'cylinder' || face.kind === 'circle';
    case 'coincident':
    case 'fastened':
    case 'tangent':
    case 'rack-pinion':
    case 'slot':
    case 'path':
    case 'cam':
      return true;
    default:
      return true;
  }
}

/**
 * Geometric similarity distance between two `MateFace` descriptors of the same kind.
 * Returns `Infinity` when incompatible (e.g. misaligned normal/axis or mismatched kind).
 */
function geometricFaceMatchScore(oldFace: MateFace, candidate: MateFace): number {
  if (oldFace.kind !== candidate.kind) return Infinity;
  switch (oldFace.kind) {
    case 'plane': {
      const c = candidate as Extract<MateFace, { kind: 'plane' }>;
      if (dot3(oldFace.normal, c.normal) < 0.999) return Infinity;
      const planeOffset = Math.abs(
        (c.point[0] - oldFace.point[0]) * oldFace.normal[0] +
        (c.point[1] - oldFace.point[1]) * oldFace.normal[1] +
        (c.point[2] - oldFace.point[2]) * oldFace.normal[2],
      );
      return planeOffset * 10 + dist3(oldFace.point, c.point) * 0.01;
    }
    case 'cylinder': {
      const c = candidate as Extract<MateFace, { kind: 'cylinder' }>;
      if (Math.abs(dot3(oldFace.axis, c.axis)) < 0.999) return Infinity;
      const d = [c.point[0] - oldFace.point[0], c.point[1] - oldFace.point[1], c.point[2] - oldFace.point[2]];
      const axial = dot3(d, oldFace.axis);
      const radialDist = Math.hypot(
        d[0] - axial * oldFace.axis[0],
        d[1] - axial * oldFace.axis[1],
        d[2] - axial * oldFace.axis[2],
      );
      const rDiff = Math.abs(oldFace.radius - c.radius);
      return radialDist * 5 + rDiff * 2 + Math.abs(axial) * 0.01;
    }
    case 'sphere': {
      const c = candidate as Extract<MateFace, { kind: 'sphere' }>;
      return dist3(oldFace.point, c.point) * 5 + Math.abs(oldFace.radius - c.radius);
    }
    case 'cone': {
      const c = candidate as Extract<MateFace, { kind: 'cone' }>;
      if (dot3(oldFace.axis, c.axis) < 0.999) return Infinity;
      return dist3(oldFace.point, c.point) + Math.abs(oldFace.half - c.half) * 100;
    }
    case 'line': {
      const c = candidate as Extract<MateFace, { kind: 'line' }>;
      if (Math.abs(dot3(oldFace.axis, c.axis)) < 0.999) return Infinity;
      return dist3(oldFace.point, c.point);
    }
    case 'circle': {
      const c = candidate as Extract<MateFace, { kind: 'circle' }>;
      if (Math.abs(dot3(oldFace.axis, c.axis)) < 0.999) return Infinity;
      return dist3(oldFace.point, c.point) * 5 + Math.abs(oldFace.radius - c.radius);
    }
    default:
      return Infinity;
  }
}

function collectAssemblyCutFaceKeys(table: FaceTable): ReadonlySet<string> {
  const cutFaces = new Set<MateFace>();
  const cutKeys = new Set<string>();
  for (const [key, face] of Object.entries(table)) {
    if (key.includes('assembly-cut:')) {
      cutKeys.add(key);
      cutFaces.add(face);
    }
  }
  if (cutFaces.size > 0) {
    for (const [key, face] of Object.entries(table)) {
      if (cutFaces.has(face)) cutKeys.add(key);
    }
  }
  return cutKeys;
}

function rematchFaceKey(
  oldFaceKey: string,
  oldTable: FaceTable,
  newTable: FaceTable,
  mateKind: MateKind,
): { readonly status: 'preserved' | 'retargeted' | 'broken'; readonly faceKey: string; readonly reason?: string } {
  const wantAssemblyCut = oldFaceKey.includes('assembly-cut:');
  const newCutKeys = wantAssemblyCut ? null : collectAssemblyCutFaceKeys(newTable);
  const rawExactNew = Object.prototype.hasOwnProperty.call(newTable, oldFaceKey) ? newTable[oldFaceKey] : undefined;
  const exactNew = rawExactNew && (!newCutKeys || !newCutKeys.has(oldFaceKey)) ? rawExactNew : undefined;
  if (exactNew) {
    if (!isFaceKindAllowedForMate(exactNew, mateKind)) {
      // Exact TopoKey exists but changed to an incompatible face kind for this mate
      const oldFace = oldTable[oldFaceKey];
      if (oldFace) {
        const alt = findBestFaceCandidate(oldFaceKey, oldFace, newTable, mateKind, newCutKeys);
        if (alt) return { status: 'retargeted', faceKey: alt };
      }
      return {
        status: 'broken',
        faceKey: oldFaceKey,
        reason: `Face "${oldFaceKey}" changed to incompatible geometry kind "${exactNew.kind}" for "${mateKind}" mate.`,
      };
    }
    return { status: 'preserved', faceKey: oldFaceKey };
  }

  const oldFace = Object.prototype.hasOwnProperty.call(oldTable, oldFaceKey) ? oldTable[oldFaceKey] : undefined;
  if (oldFace) {
    const bestKey = findBestFaceCandidate(oldFaceKey, oldFace, newTable, mateKind, newCutKeys);
    if (bestKey) {
      return { status: 'retargeted', faceKey: bestKey };
    }
    return {
      status: 'broken',
      faceKey: oldFaceKey,
      reason: `Face "${oldFaceKey}" (${oldFace.kind}) has no compatible TopoKey or geometric match in the relinked document.`,
    };
  }

  return {
    status: 'broken',
    faceKey: oldFaceKey,
    reason: `Face "${oldFaceKey}" is missing from the relinked document.`,
  };
}

function findBestFaceCandidate(
  oldFaceKey: string,
  oldFace: MateFace,
  newTable: FaceTable,
  mateKind: MateKind,
  excludedCutKeys?: ReadonlySet<string> | null,
): string | null {
  const wantDatum = oldFaceKey.startsWith('origin:') || oldFaceKey.startsWith('local:');
  let bestKey: string | null = null;
  let bestScore = Infinity;
  for (const [key, candidate] of Object.entries(newTable)) {
    if (!wantDatum && (key.startsWith('origin:') || key.startsWith('local:'))) continue;
    if (excludedCutKeys && excludedCutKeys.has(key)) continue;
    if (!isFaceKindAllowedForMate(candidate, mateKind)) continue;
    const score = geometricFaceMatchScore(oldFace, candidate);
    if (score < bestScore) {
      bestScore = score;
      bestKey = key;
    }
  }
  return Number.isFinite(bestScore) ? bestKey : null;
}

function safePartTableOf(lookup: (part: string) => FaceTable | undefined, part: string): FaceTable | undefined {
  try {
    return lookup(part);
  } catch {
    return undefined;
  }
}

/** Retargets mates touching `affectedIds` using per-path `tablesFor` (preserving nested sub-assembly paths & local-only datums). */
function retargetMatesForRelink(
  mates: readonly Mate[],
  seedId: string,
  affectedIds: ReadonlySet<string>,
  oldLookup: (part: string) => FaceTable | undefined,
  newLookup: (part: string) => FaceTable | undefined,
  oldSourceLabel: string,
  newSourceLabel: string,
  diagnostics: RelinkDiagnostic[],
): { readonly mates: Mate[]; readonly retargetedCount: number } {
  let retargetedCount = 0;
  const nextMates = mates.map((mate): Mate => {
    let changed = false;
    let nextA = mate.a;
    let nextB = mate.b;

    for (const side of ['a', 'b'] as const) {
      const ref = side === 'a' ? mate.a : mate.b;
      const host = hostOf(ref.part);
      if (!affectedIds.has(host)) continue;
      const oldPath = ref.part;
      const newPath = rewriteOccurrencePathPrefix(ref.part, seedId, seedId);
      const oldTable = safePartTableOf(oldLookup, oldPath) ?? {};
      const newTable = safePartTableOf(newLookup, newPath);
      if (newTable === undefined) {
        diagnostics.push({
          featureKind: 'mate',
          featureId: mate.id,
          severity: 'error',
          status: 'broken',
          code: 'RELINK_MATE_FACE_MISSING',
          oldPath,
          newPath,
          oldRef: ref.face,
          message: `Mate "${mate.id}" (${mate.kind}) on ${oldPath}: occurrence path "${newPath}" no longer exists after relink.`,
        });
        continue;
      }
      const match = rematchFaceKey(ref.face, oldTable, newTable, mate.kind);
      if (match.status === 'preserved') {
        retargetedCount++;
        diagnostics.push({
          featureKind: 'mate',
          featureId: mate.id,
          severity: 'info',
          status: 'preserved',
          code: 'RELINK_MATE_PRESERVED',
          oldPath,
          newPath,
          oldRef: ref.face,
          newRef: match.faceKey,
          message: `Mate "${mate.id}" (${mate.kind}) preserved TopoKey "${ref.face}" on ${oldPath} (${oldSourceLabel} -> ${newSourceLabel}).`,
        });
      } else if (match.status === 'retargeted') {
        retargetedCount++;
        changed = true;
        if (side === 'a') nextA = { ...mate.a, face: match.faceKey };
        else nextB = { ...mate.b, face: match.faceKey };
        diagnostics.push({
          featureKind: 'mate',
          featureId: mate.id,
          severity: 'info',
          status: 'retargeted',
          code: 'RELINK_MATE_RETARGETED',
          oldPath,
          newPath,
          oldRef: ref.face,
          newRef: match.faceKey,
          message: `Mate "${mate.id}" (${mate.kind}) rematched TopoKey "${ref.face}" -> "${match.faceKey}" on ${newPath}.`,
        });
      } else {
        diagnostics.push({
          featureKind: 'mate',
          featureId: mate.id,
          severity: 'error',
          status: 'broken',
          code: match.reason?.includes('incompatible') ? 'RELINK_MATE_INCOMPATIBLE' : 'RELINK_MATE_FACE_MISSING',
          oldPath,
          newPath,
          oldRef: ref.face,
          message: `Mate "${mate.id}" (${mate.kind}) on ${oldPath}: ${match.reason ?? 'face missing after relink.'}`,
        });
      }
    }

    return changed ? { ...mate, a: nextA, b: nextB } : mate;
  });

  return { mates: nextMates, retargetedCount };
}

// ---------------------------------------------------------------------------
// 4. Timeline-Safe Single-Occurrence Relink (`relinkOccurrence`)
// ---------------------------------------------------------------------------

export interface RelinkOccurrenceOptions {
  /** New external part/sub-assembly document to bind to this occurrence. */
  readonly doc: StudioDoc;
  /** Optional linked design ID for the new document (defaults to a fresh ID so siblings stay untouched). */
  readonly sourceId?: string;
  /** Optional source path for the new linked document. */
  readonly sourcePath?: string;
  /** Optional new display name for the occurrence (omitted keeps existing name). */
  readonly name?: string;
  /** Optional revision string (defaults to `revisionOf(doc)`). */
  readonly rev?: string;
  /** Optional configuration rowId to bind on the relinked document. */
  readonly configurationRowId?: string | null;
  /** Optional configuration ID to bind on the relinked document. */
  readonly configurationId?: string | null;
  /** Optional parameter overrides for the relinked occurrence. */
  readonly parameterOverrides?: Readonly<Record<string, number>> | null;
}

export interface RelinkOccurrenceResult {
  readonly doc: StudioDoc;
  readonly occurrenceId: string;
  readonly oldSourceId?: string;
  readonly newSourceId: string;
  readonly timelineOrderPreserved: boolean;
  readonly retargetedCounts: {
    readonly mates: number;
    readonly patterns: number;
    readonly mirrors: number;
    readonly assemblyCuts: number;
  };
  readonly relinkDiagnostics: readonly RelinkDiagnostic[];
  readonly problems: readonly SolveProblem[];
}

function pruneUnusedLinkedDesigns(
  linkedDesigns: Record<string, LinkedDesignDefinition>,
  instances: readonly PartInstance[],
): Record<string, LinkedDesignDefinition> {
  const referenced = new Set<string>();
  for (const i of instances) {
    if (i.pattern || i.mirror) continue;
    if (i.linkedDesign?.sourceId) referenced.add(i.linkedDesign.sourceId);
    if (i.part?.id) referenced.add(i.part.id);
  }
  const out: Record<string, LinkedDesignDefinition> = {};
  for (const [k, v] of Object.entries(linkedDesigns)) {
    if (referenced.has(k)) out[k] = v;
  }
  return out;
}

/**
 * Safely relinks a single occurrence (and its own derived pattern & mirror occurrences, WITHOUT modifying sibling
 * occurrences of the old linked design) to a new external document/version while preserving strict timeline order
 * (linked definition/seed strictly precedes all dependent patterns, mirrors, cuts, and mates) and returning
 * structured per-feature `relinkDiagnostics` whenever any downstream reference is retargeted or incompatible.
 */
export function relinkOccurrence(
  doc: StudioDoc,
  occurrenceId: string,
  options: RelinkOccurrenceOptions,
): RelinkOccurrenceResult {
  const prevInstances = doc.instances ?? [];
  const seedIdx = prevInstances.findIndex(i => i.id === occurrenceId);
  if (seedIdx < 0) {
    throw refusal('NO_PART', `No occurrence "${occurrenceId}" found to relink.`);
  }
  const prevInst = prevInstances[seedIdx];
  const driven = drivenRefusal(doc, prevInst.id, 'relink its seed occurrence instead (its pattern/mirror copies follow it).');
  if (driven) throw driven;

  const newLabel = options.name?.trim() || prevInst.name;
  assertLinkablePartDoc(options.doc, newLabel, doc);

  const canonicalNewSource: StudioDoc = { ...options.doc, render: undefined, direct: undefined };
  const newDigest = linkedDesignDigest(canonicalNewSource);
  const oldSourceId = prevInst.linkedDesign?.sourceId ?? prevInst.part?.id;
  const requestedNewSourceId = options.sourceId?.trim() || undefined;
  if (requestedNewSourceId && FORBIDDEN_KEYS.has(requestedNewSourceId)) {
    throw refusal('RELINK_INVALID', `sourceId "${requestedNewSourceId}" is a reserved property name.`);
  }

  // Isolate from siblings still using oldSourceId unless the caller explicitly passed a new or unshared sourceId
  const siblingsOnOld = oldSourceId
    ? prevInstances.filter(i => !i.pattern && !i.mirror && i.id !== prevInst.id && (i.linkedDesign?.sourceId === oldSourceId || i.part?.id === oldSourceId))
    : [];
  const newSourceId = requestedNewSourceId
    ? requestedNewSourceId
    : oldSourceId && siblingsOnOld.length === 0
      ? oldSourceId
      : freshPartId(doc);

  // Guard against silently clobbering an active sibling's linkedDesigns[newSourceId] with a different document
  const existingTargetDef = doc.linkedDesigns && Object.hasOwn(doc.linkedDesigns, newSourceId)
    ? doc.linkedDesigns[newSourceId]
    : undefined;
  if (existingTargetDef && existingTargetDef.digest !== newDigest) {
    const otherUsers = prevInstances.filter(
      i => !i.pattern && !i.mirror && i.id !== prevInst.id && (i.linkedDesign?.sourceId === newSourceId || i.part?.id === newSourceId),
    );
    if (otherUsers.length > 0) {
      throw refusal(
        'RELINK_INVALID',
        `Cannot relink "${prevInst.id}" using sourceId "${newSourceId}" with a different document while sibling occurrence(s) (${otherUsers.map(u => u.id).join(', ')}) still reference "${newSourceId}". Supply a fresh sourceId or call refreshLinkedDesigns.`,
      );
    }
  }

  const newRev = options.rev?.trim() || (
    oldSourceId === newSourceId && prevInst.part?.rev
      ? nextRevision(newerRevision(prevInst.part.rev, revisionOf(canonicalNewSource)))
      : revisionOf(canonicalNewSource)
  );
  const newSourcePath = options.sourcePath?.trim() || undefined;

  const diagnostics: RelinkDiagnostic[] = [];

  // Resolve configuration binding cleanly on the new document
  const wantRowId = options.configurationRowId === null
    ? undefined
    : options.configurationRowId !== undefined
      ? options.configurationRowId
      : options.configurationId !== undefined
        ? undefined
        : prevInst.linkedDesign?.configurationRowId ?? prevInst.configurationRowId;
  const wantConfigId = options.configurationId === null
    ? undefined
    : options.configurationId !== undefined
      ? options.configurationId
      : options.configurationRowId !== undefined
        ? undefined
        : prevInst.linkedDesign?.configurationId ?? prevInst.configuration;
  const wantOverrides = options.parameterOverrides === null
    ? undefined
    : options.parameterOverrides !== undefined
      ? options.parameterOverrides
      : prevInst.linkedDesign?.parameterOverrides ?? prevInst.parameterOverrides;

  let materialized: ResolvedConfigApplication;
  try {
    materialized = materializeConfiguredDoc(canonicalNewSource, {
      configurationRowId: wantRowId,
      configurationId: wantConfigId,
      parameterOverrides: wantOverrides,
      label: `${newLabel} (${prevInst.id})`,
    });
  } catch (err) {
    // If an inherited configuration from the old design doesn't exist in the new design and caller didn't explicitly request it, fall back to default with an explicit warning diagnostic
    if (options.configurationId === undefined && options.configurationRowId === undefined) {
      materialized = materializeConfiguredDoc(canonicalNewSource, {
        parameterOverrides: wantOverrides,
        label: `${newLabel} (${prevInst.id})`,
      });
      diagnostics.push({
        featureKind: 'configuration',
        featureId: prevInst.id,
        severity: 'warning',
        status: 'broken',
        code: 'RELINK_CONFIG_FALLBACK',
        oldPath: prevInst.id,
        newPath: prevInst.id,
        oldRef: wantRowId ?? wantConfigId,
        newRef: materialized.configurationRowId ?? materialized.configurationId,
        message: `Previous configuration "${wantRowId ?? wantConfigId}" does not exist in relinked design "${newSourceId}": ${err instanceof Error ? err.message : String(err)}.`,
      });
    } else {
      throw err;
    }
  }

  const effectiveIsolation = partFrameIsolationOf(prevInst) ?? materialized.doc.frameIsolation;
  const resolvedDoc: StudioDoc = effectiveIsolation !== undefined
    ? { ...materialized.doc, frameIsolation: effectiveIsolation }
    : materialized.doc;

  assertPartFrameIsolation(resolvedDoc, {
    partId: prevInst.id,
    siblingPartIds: siblingPartIdsOf(doc, prevInst.id),
    publishedElements: doc.publishedElements,
    isolation: effectiveIsolation,
  });

  // Collect all downstream dependent patterns, mirrors, and their derived occurrence IDs
  const dependentPatterns: InstancePattern[] = (doc.instancePatterns ?? []).filter(p => p.seed === prevInst.id);
  const dependentMirrors: InstanceMirror[] = (doc.instanceMirrors ?? []).filter(m => m.seed === prevInst.id);
  const affectedIds = new Set<string>([prevInst.id]);
  for (const i of prevInstances) {
    if (i.pattern && dependentPatterns.some(p => p.id === i.pattern!.id)) affectedIds.add(i.id);
    if (i.mirror && i.mirror.seed === prevInst.id) affectedIds.add(i.id);
  }

  // Build relinked seed instance, keeping exact timeline slot (never appended behind downstream dependents!)
  const newBinding: LinkedDesignBinding = {
    sourceId: newSourceId,
    ...(newSourcePath ? { sourcePath: newSourcePath } : {}),
    sourceDigest: newDigest,
    revision: newRev,
    ...(materialized.configurationRowId ? { configurationRowId: materialized.configurationRowId } : {}),
    ...(materialized.configurationId ? { configurationId: materialized.configurationId } : {}),
    ...(materialized.parameterOverrides ? { parameterOverrides: materialized.parameterOverrides } : {}),
  };

  const relinkedInst: PartInstance = {
    ...prevInst,
    name: newLabel,
    doc: resolvedDoc,
    ...(effectiveIsolation !== undefined ? { frameIsolation: effectiveIsolation } : {}),
    part: { id: newSourceId, rev: newRev, ...(newSourcePath ? { source: newSourcePath } : {}) },
    linkedDesign: newBinding,
  };
  if (materialized.configurationRowId) relinkedInst.configurationRowId = materialized.configurationRowId;
  else delete relinkedInst.configurationRowId;
  if (materialized.configurationId) relinkedInst.configuration = materialized.configurationId;
  else delete relinkedInst.configuration;
  if (materialized.partNumber) relinkedInst.partNumber = materialized.partNumber;
  else delete relinkedInst.partNumber;
  if (materialized.parameterOverrides) relinkedInst.parameterOverrides = materialized.parameterOverrides;
  else delete relinkedInst.parameterOverrides;

  // Replace in-place at seedIdx, preserving timeline position strictly ahead of derived pattern/mirror copies
  const rawNextInstances = prevInstances.map((i, idx) => (idx === seedIdx ? relinkedInst : i));
  const nextLinkedDesigns: Record<string, LinkedDesignDefinition> = {
    ...(doc.linkedDesigns ?? {}),
    [newSourceId]: {
      id: newSourceId,
      name: newLabel,
      ...(newSourcePath ? { sourcePath: newSourcePath } : {}),
      rev: newRev,
      digest: newDigest,
      doc: canonicalNewSource,
    },
  };

  // Expand patterns & mirrors first so derived copies reflect the relinked seed, THEN prune orphaned linkedDesigns (#4049)
  const expandedRaw: StudioDoc = expandPatterns({
    ...doc,
    linkedDesigns: nextLinkedDesigns,
    instances: rawNextInstances,
  });
  const expandedNewDoc: StudioDoc = {
    ...expandedRaw,
    linkedDesigns: pruneUnusedLinkedDesigns(nextLinkedDesigns, expandedRaw.instances ?? []),
  };

  // Retarget mates touching seed or any derived pattern/mirror occurrence (or nested sub-assembly paths like p1/child1)
  const mateRetarget = retargetMatesForRelink(
    doc.mates ?? [],
    prevInst.id,
    affectedIds,
    tablesFor(doc),
    tablesFor(expandedNewDoc),
    oldSourceId ?? prevInst.id,
    newSourceId,
    diagnostics,
  );

  const preSolveDoc: StudioDoc = {
    ...expandedNewDoc,
    ...(doc.mates ? { mates: mateRetarget.mates } : {}),
  };

  // Verify timeline order invariant: seed MUST strictly precede every derived pattern & mirror copy
  const finalSeedIdx = (preSolveDoc.instances ?? []).findIndex(i => i.id === prevInst.id);
  let timelineOrderPreserved = finalSeedIdx >= 0;
  for (const inst of preSolveDoc.instances ?? []) {
    const isDerivedOfSeed =
      (inst.pattern && dependentPatterns.some(p => p.id === inst.pattern!.id)) ||
      (inst.mirror && inst.mirror.seed === prevInst.id);
    if (isDerivedOfSeed) {
      const idx = preSolveDoc.instances!.indexOf(inst);
      if (idx <= finalSeedIdx) {
        timelineOrderPreserved = false;
        diagnostics.push({
          featureKind: 'timeline',
          featureId: inst.id,
          severity: 'error',
          status: 'broken',
          code: 'RELINK_TIMELINE_ORDER_VIOLATION',
          oldPath: prevInst.id,
          newPath: inst.id,
          message: `Derived occurrence "${inst.id}" appears at index ${idx} before seed "${prevInst.id}" (index ${finalSeedIdx}).`,
        });
      }
    }
  }

  // Validate dependent patterns & record diagnostics
  let retargetedPatterns = 0;
  for (const p of dependentPatterns) {
    const err = patternProblem(newLabel, p);
    const copies = (preSolveDoc.instances ?? []).filter(i => i.pattern?.id === p.id);
    if (err || copies.length === 0) {
      diagnostics.push({
        featureKind: 'pattern',
        featureId: p.id,
        severity: 'error',
        status: 'broken',
        code: 'RELINK_PATTERN_BROKEN',
        oldPath: prevInst.id,
        newPath: prevInst.id,
        message: err ?? `Pattern "${p.id}" produced no occurrences after relinking "${prevInst.id}".`,
      });
    } else {
      retargetedPatterns++;
      diagnostics.push({
        featureKind: 'pattern',
        featureId: p.id,
        severity: 'info',
        status: 'retargeted',
        code: 'RELINK_PATTERN_RETARGETED',
        oldPath: prevInst.id,
        newPath: prevInst.id,
        message: `Pattern "${p.id}" (${p.kind}, ${copies.length} derived copies) retargeted to relinked "${newLabel}".`,
      });
    }
  }

  // Validate dependent mirrors & record diagnostics
  let retargetedMirrors = 0;
  for (const m of dependentMirrors) {
    const copy = (preSolveDoc.instances ?? []).find(i => i.mirror?.id === m.id);
    if (!copy) {
      const handedSubAsm = Boolean(m.handed && resolvedDoc.instances?.length);
      diagnostics.push({
        featureKind: 'mirror',
        featureId: m.id,
        severity: 'error',
        status: 'broken',
        code: 'RELINK_MIRROR_BROKEN',
        oldPath: prevInst.id,
        newPath: prevInst.id,
        message: handedSubAsm
          ? `Mirror "${m.id}" uses handed: true (opposite-hand local reflection), which is incompatible with sub-assembly seed "${newLabel}".`
          : `Mirror "${m.id}" produced no mirrored occurrence after relinking "${prevInst.id}".`,
      });
    } else {
      retargetedMirrors++;
      diagnostics.push({
        featureKind: 'mirror',
        featureId: m.id,
        severity: 'info',
        status: 'retargeted',
        code: 'RELINK_MIRROR_RETARGETED',
        oldPath: prevInst.id,
        newPath: copy.id,
        message: `Mirror "${m.id}" (${copy.id}) retargeted to relinked "${newLabel}".`,
      });
    }
  }

  // Validate dependent assembly cuts & record diagnostics (never silently passing incompatible cuts!)
  let retargetedCuts = 0;
  for (const cut of preSolveDoc.assemblyCuts ?? []) {
    const matchingTargets = cut.targets.filter(t => affectedIds.has(t));
    if (!matchingTargets.length) continue;
    let cutBroken = false;
    for (const target of matchingTargets) {
      const targetErr = assemblyCutTargetProblem(preSolveDoc, cut, target);
      if (targetErr) {
        cutBroken = true;
        diagnostics.push({
          featureKind: 'assembly-cut',
          featureId: cut.id,
          severity: 'error',
          status: 'broken',
          code: 'RELINK_CUT_INCOMPATIBLE',
          oldPath: target,
          newPath: target,
          message: targetErr,
        });
      }
    }
    if (!cutBroken) {
      const trialErr = assemblyCutTrialProblem(preSolveDoc, cut);
      if (trialErr) {
        cutBroken = true;
        diagnostics.push({
          featureKind: 'assembly-cut',
          featureId: cut.id,
          severity: 'error',
          status: 'broken',
          code: 'RELINK_CUT_INCOMPATIBLE',
          oldPath: matchingTargets[0],
          newPath: matchingTargets[0],
          message: trialErr,
        });
      }
    }
    if (!cutBroken) {
      retargetedCuts++;
      diagnostics.push({
        featureKind: 'assembly-cut',
        featureId: cut.id,
        severity: 'info',
        status: 'retargeted',
        code: 'RELINK_CUT_RETARGETED',
        oldPath: matchingTargets[0],
        newPath: matchingTargets[0],
        message: `Assembly cut "${cut.id}" retargeted cleanly onto relinked "${newLabel}".`,
      });
    }
  }

  // Check frame-follows references (`checkPartEdit`)
  for (const frameProblem of checkPartEdit(doc, prevInst.id, resolvedDoc)) {
    diagnostics.push({
      featureKind: 'frame',
      featureId: frameProblem.where ?? prevInst.id,
      severity: 'error',
      status: 'broken',
      code: frameProblem.code,
      oldPath: prevInst.id,
      newPath: prevInst.id,
      message: frameProblem.message,
    });
  }

  // Solve mates and surface any unsolved mate problems as explicit broken diagnostics
  const solved = solveDoc(preSolveDoc, prevInstances);
  const brokenMateIds = new Set(
    diagnostics.filter(d => d.featureKind === 'mate' && d.status === 'broken').map(d => d.featureId),
  );
  for (const p of solved.problems) {
    const mate = (solved.doc.mates ?? []).find(m => m.id === p.mate);
    const touches = mate && (affectedIds.has(hostOf(mate.a.part)) || affectedIds.has(hostOf(mate.b.part)));
    if (touches && !brokenMateIds.has(p.mate)) {
      brokenMateIds.add(p.mate);
      const touchedRef = affectedIds.has(hostOf(mate.a.part)) ? mate.a : mate.b;
      diagnostics.push({
        featureKind: 'mate',
        featureId: p.mate,
        severity: 'error',
        status: 'broken',
        code: 'RELINK_MATE_UNSOLVED',
        oldPath: touchedRef.part,
        newPath: touchedRef.part,
        oldRef: touchedRef.face,
        message: `Mate "${p.mate}" could not be solved after relink: ${p.reason}`,
      });
    }
  }

  // Check held body looks whose body keys vanished after relink
  for (const held of heldLooks(solved.doc)) {
    if (affectedIds.has(held.part)) {
      diagnostics.push({
        featureKind: 'body-look',
        featureId: `${held.part}:${held.body}`,
        severity: 'warning',
        status: 'broken',
        code: 'RELINK_BODY_LOOK_HELD',
        oldPath: held.part,
        newPath: held.part,
        oldRef: held.body,
        message: `Body look override "${held.body}" on "${held.part}" is no longer matched in relinked design (retained as held).`,
      });
    }
  }

  return {
    doc: solved.doc,
    occurrenceId: prevInst.id,
    ...(oldSourceId ? { oldSourceId } : {}),
    newSourceId,
    timelineOrderPreserved,
    retargetedCounts: {
      mates: mateRetarget.retargetedCount,
      patterns: retargetedPatterns,
      mirrors: retargetedMirrors,
      assemblyCuts: retargetedCuts,
    },
    relinkDiagnostics: diagnostics,
    problems: solved.problems,
  };
}

// ---------------------------------------------------------------------------
// 5. Batch Linked Design Refresh (`refreshLinkedDesigns`)
// ---------------------------------------------------------------------------

export interface RefreshLinkedDesignSource {
  readonly sourceId?: string;
  readonly sourcePath?: string;
  readonly doc: StudioDoc;
  readonly name?: string;
  readonly rev?: string;
}

export interface RefreshLinkedDesignsResult {
  readonly doc: StudioDoc;
  readonly refreshedDesignIds: readonly string[];
  readonly updatedOccurrences: readonly string[];
  readonly relinkDiagnostics: readonly RelinkDiagnostic[];
  readonly problems: readonly SolveProblem[];
}

/**
 * Refreshes one or more linked external designs from updated source documents, re-instantiating every occurrence
 * with its own independent configuration binding (`configurationRowId`/`configurationId` + `parameterOverrides`),
 * re-expanding patterns & mirrors, rematching `TopoKey`-based mates, and re-solving the assembly.
 */
export function refreshLinkedDesigns(
  doc: StudioDoc,
  sources: Readonly<Record<string, StudioDoc>> | readonly RefreshLinkedDesignSource[],
): RefreshLinkedDesignsResult {
  const sourceList: RefreshLinkedDesignSource[] = Array.isArray(sources)
    ? [...sources]
    : Object.entries(sources).map(([sourceId, sourceDoc]) => ({ sourceId, doc: sourceDoc }));

  if (sourceList.length === 0) {
    return {
      doc,
      refreshedDesignIds: [],
      updatedOccurrences: [],
      relinkDiagnostics: [],
      problems: [],
    };
  }

  const existingLinked = { ...(doc.linkedDesigns ?? {}) };
  const prevInstances = doc.instances ?? [];
  const refreshedDesignIds: string[] = [];
  const updatedOccurrences: string[] = [];
  const diagnostics: RelinkDiagnostic[] = [];

  // Map each matched sourceId -> updated LinkedDesignDefinition
  const updatedDefs = new Map<string, LinkedDesignDefinition>();
  for (const src of sourceList) {
    const sid = src.sourceId?.trim() || undefined;
    const spath = src.sourcePath?.trim() || undefined;
    const matchedIds: string[] = [];

    if (sid && Object.hasOwn(existingLinked, sid)) {
      matchedIds.push(sid);
    } else if (spath) {
      for (const [id, def] of Object.entries(existingLinked)) {
        if (def.sourcePath === spath) matchedIds.push(id);
      }
      if (!matchedIds.length) {
        for (const inst of prevInstances) {
          if (inst.linkedDesign?.sourcePath === spath && !matchedIds.includes(inst.linkedDesign.sourceId)) {
            matchedIds.push(inst.linkedDesign.sourceId);
          } else if (inst.part?.source === spath && !matchedIds.includes(inst.part.id)) {
            matchedIds.push(inst.part.id);
          }
        }
      }
    } else if (sid) {
      // Check instances referencing sid via part.id even if linkedDesigns map was absent
      if (prevInstances.some(i => i.linkedDesign?.sourceId === sid || i.part?.id === sid)) {
        matchedIds.push(sid);
      }
    }

    if (!matchedIds.length) {
      throw refusal(
        'LINKED_DESIGN_UNKNOWN',
        `No linked design matched ${sid ? `sourceId "${sid}"` : `sourcePath "${spath ?? ''}"`}.`,
      );
    }

    for (const id of matchedIds) {
      const prevDef = Object.hasOwn(existingLinked, id) ? existingLinked[id] : undefined;
      const label = src.name?.trim() || prevDef?.name || id;
      assertLinkablePartDoc(src.doc, label, doc);
      const canonicalDoc: StudioDoc = { ...src.doc, render: undefined, direct: undefined };
      const digest = linkedDesignDigest(canonicalDoc);
      const nextRev = src.rev?.trim() || (
        prevDef
          ? (newerRevision(prevDef.rev, revisionOf(canonicalDoc)) !== prevDef.rev
              ? newerRevision(prevDef.rev, revisionOf(canonicalDoc))
              : nextRevision(prevDef.rev))
          : revisionOf(canonicalDoc)
      );
      const nextDef: LinkedDesignDefinition = {
        id,
        name: label,
        ...(spath ?? prevDef?.sourcePath ? { sourcePath: spath ?? prevDef?.sourcePath } : {}),
        rev: nextRev,
        digest,
        doc: canonicalDoc,
      };
      existingLinked[id] = nextDef;
      updatedDefs.set(id, nextDef);
      if (!refreshedDesignIds.includes(id)) refreshedDesignIds.push(id);
    }
  }

  const refreshedMeta: {
    readonly seedId: string;
    readonly sid: string;
    readonly rev: string;
    readonly label: string;
    readonly resolvedDoc: StudioDoc;
    readonly affectedIds: Set<string>;
  }[] = [];
  const allAffectedIds = new Set<string>();

  const nextInstances = prevInstances.map((inst): PartInstance => {
    if (inst.pattern || inst.mirror) return inst;
    const sid = inst.linkedDesign?.sourceId ?? inst.part?.id;
    if (!sid || !updatedDefs.has(sid)) return inst;
    const def = updatedDefs.get(sid)!;

    const wantRowId = inst.linkedDesign?.configurationRowId ?? inst.configurationRowId;
    const wantConfigId = inst.linkedDesign?.configurationId ?? inst.configuration;
    const wantOverrides = inst.linkedDesign?.parameterOverrides ?? inst.parameterOverrides;

    let materialized: ResolvedConfigApplication;
    try {
      materialized = materializeConfiguredDoc(def.doc, {
        configurationRowId: wantRowId,
        configurationId: wantConfigId,
        parameterOverrides: wantOverrides,
        label: `${inst.name} (${inst.id})`,
      });
    } catch (err) {
      materialized = materializeConfiguredDoc(def.doc, {
        parameterOverrides: wantOverrides,
        label: `${inst.name} (${inst.id})`,
      });
      diagnostics.push({
        featureKind: 'configuration',
        featureId: inst.id,
        severity: 'warning',
        status: 'broken',
        code: 'REFRESH_CONFIG_FALLBACK',
        oldPath: inst.id,
        newPath: inst.id,
        oldRef: wantRowId ?? wantConfigId,
        newRef: materialized.configurationRowId ?? materialized.configurationId,
        message: `Configuration "${wantRowId ?? wantConfigId}" missing after refresh of "${sid}": ${err instanceof Error ? err.message : String(err)}.`,
      });
    }

    const iso = partFrameIsolationOf(inst) ?? materialized.doc.frameIsolation;
    const resolvedDoc: StudioDoc = iso !== undefined
      ? { ...materialized.doc, frameIsolation: iso }
      : materialized.doc;

    assertPartFrameIsolation(resolvedDoc, {
      partId: inst.id,
      siblingPartIds: siblingPartIdsOf(doc, inst.id),
      publishedElements: doc.publishedElements,
      isolation: iso,
    });

    // Collect affected IDs for this occurrence (seed + all derived pattern/mirror copies)
    const affectedIds = new Set<string>([inst.id]);
    for (const other of prevInstances) {
      if (other.pattern && (doc.instancePatterns ?? []).some(p => p.id === other.pattern!.id && p.seed === inst.id)) {
        affectedIds.add(other.id);
      }
      if (other.mirror && other.mirror.seed === inst.id) {
        affectedIds.add(other.id);
      }
    }
    for (const id of affectedIds) allAffectedIds.add(id);
    updatedOccurrences.push(inst.id);
    refreshedMeta.push({
      seedId: inst.id,
      sid,
      rev: def.rev,
      label: inst.name,
      resolvedDoc,
      affectedIds,
    });

    const nextBinding: LinkedDesignBinding = {
      sourceId: sid,
      ...(def.sourcePath ? { sourcePath: def.sourcePath } : {}),
      sourceDigest: def.digest,
      revision: def.rev,
      ...(materialized.configurationRowId ? { configurationRowId: materialized.configurationRowId } : {}),
      ...(materialized.configurationId ? { configurationId: materialized.configurationId } : {}),
      ...(materialized.parameterOverrides ? { parameterOverrides: materialized.parameterOverrides } : {}),
    };

    const updated: PartInstance = {
      ...inst,
      doc: resolvedDoc,
      ...(iso !== undefined ? { frameIsolation: iso } : {}),
      part: { id: sid, rev: def.rev, ...(def.sourcePath ? { source: def.sourcePath } : {}) },
      linkedDesign: nextBinding,
    };
    if (materialized.configurationRowId) updated.configurationRowId = materialized.configurationRowId;
    else delete updated.configurationRowId;
    if (materialized.configurationId) updated.configuration = materialized.configurationId;
    else delete updated.configuration;
    if (materialized.partNumber) updated.partNumber = materialized.partNumber;
    else delete updated.partNumber;
    if (materialized.parameterOverrides) updated.parameterOverrides = materialized.parameterOverrides;
    else delete updated.parameterOverrides;
    return updated;
  });

  const expandedBase = expandPatterns({
    ...doc,
    linkedDesigns: existingLinked,
    instances: nextInstances,
  });

  // Retarget mates using per-path `tablesFor` (preserving nested sub-assembly paths & local-only datums)
  const oldLookup = tablesFor(doc);
  const newLookup = tablesFor(expandedBase);
  let curMates = [...(doc.mates ?? [])];
  for (const meta of refreshedMeta) {
    const retargeted = retargetMatesForRelink(
      curMates,
      meta.seedId,
      meta.affectedIds,
      oldLookup,
      newLookup,
      meta.sid,
      `${meta.sid}@${meta.rev}`,
      diagnostics,
    );
    curMates = retargeted.mates;
  }

  const expanded: StudioDoc = {
    ...expandedBase,
    ...(doc.mates ? { mates: curMates } : {}),
  };

  // Validate dependent assembly cuts & frame-follows across all refreshed occurrences (consistent with relinkOccurrence)
  for (const cut of expanded.assemblyCuts ?? []) {
    const matchingTargets = cut.targets.filter(t => allAffectedIds.has(t));
    if (!matchingTargets.length) continue;
    let cutBroken = false;
    for (const target of matchingTargets) {
      const targetErr = assemblyCutTargetProblem(expanded, cut, target);
      if (targetErr) {
        cutBroken = true;
        diagnostics.push({
          featureKind: 'assembly-cut',
          featureId: cut.id,
          severity: 'error',
          status: 'broken',
          code: 'RELINK_CUT_INCOMPATIBLE',
          oldPath: target,
          newPath: target,
          message: targetErr,
        });
      }
    }
    if (!cutBroken) {
      const trialErr = assemblyCutTrialProblem(expanded, cut);
      if (trialErr) {
        diagnostics.push({
          featureKind: 'assembly-cut',
          featureId: cut.id,
          severity: 'error',
          status: 'broken',
          code: 'RELINK_CUT_INCOMPATIBLE',
          oldPath: matchingTargets[0],
          newPath: matchingTargets[0],
          message: trialErr,
        });
      }
    }
  }
  for (const meta of refreshedMeta) {
    for (const m of (expanded.instanceMirrors ?? []).filter(mr => mr.seed === meta.seedId)) {
      const copy = (expanded.instances ?? []).find(i => i.mirror?.id === m.id);
      if (!copy) {
        const handedSubAsm = Boolean(m.handed && meta.resolvedDoc.instances?.length);
        diagnostics.push({
          featureKind: 'mirror',
          featureId: m.id,
          severity: 'error',
          status: 'broken',
          code: 'RELINK_MIRROR_BROKEN',
          oldPath: meta.seedId,
          newPath: meta.seedId,
          message: handedSubAsm
            ? `Mirror "${m.id}" uses handed: true (opposite-hand local reflection), which is incompatible with sub-assembly seed "${meta.label}".`
            : `Mirror "${m.id}" produced no mirrored occurrence after refreshing "${meta.seedId}".`,
        });
      }
    }
    for (const frameProblem of checkPartEdit(doc, meta.seedId, meta.resolvedDoc)) {
      diagnostics.push({
        featureKind: 'frame',
        featureId: frameProblem.where ?? meta.seedId,
        severity: 'error',
        status: 'broken',
        code: frameProblem.code,
        oldPath: meta.seedId,
        newPath: meta.seedId,
        message: frameProblem.message,
      });
    }
  }

  const solved = solveDoc(expanded, prevInstances);

  // Surface any remaining unsolved mate problems touching ANY refreshed seed OR derived pattern/mirror copy
  const brokenMateIds = new Set(
    diagnostics.filter(d => d.featureKind === 'mate' && d.status === 'broken').map(d => d.featureId),
  );
  for (const p of solved.problems) {
    const mate = (solved.doc.mates ?? []).find(m => m.id === p.mate);
    if (!mate) continue;
    const touches =
      allAffectedIds.has(hostOf(mate.a.part)) ||
      allAffectedIds.has(hostOf(mate.b.part)) ||
      [...allAffectedIds].some(id => isOccurrencePathOrDescendant(mate.a.part, id) || isOccurrencePathOrDescendant(mate.b.part, id));
    if (touches && !brokenMateIds.has(p.mate)) {
      brokenMateIds.add(p.mate);
      diagnostics.push({
        featureKind: 'mate',
        featureId: p.mate,
        severity: 'error',
        status: 'broken',
        code: 'REFRESH_MATE_UNSOLVED',
        oldPath: hostOf(mate.b.part),
        newPath: hostOf(mate.b.part),
        message: `Mate "${p.mate}" failed to solve after refreshing linked design: ${p.reason}`,
      });
    }
  }

  return {
    doc: solved.doc,
    refreshedDesignIds,
    updatedOccurrences,
    relinkDiagnostics: diagnostics,
    problems: solved.problems,
  };
}
