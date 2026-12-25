import { indexById } from '../core/kernel-ssot-utils.js';
// #1563: Real-Time Multiplayer CAD Collaboration
// - Feature-graph Hybrid Logical Clock (HLC) LWW-Element-Set CRDT with deterministic merge
// - 3D geometry diff (added/removed/modified face/body regions + volume delta)
// - Face-anchored 3D review pins with threaded comments and TNP face resolution
// - #5002: Post-merge topological split rebinding, dangling reference detection, and cross-feature geometric invariant validation

export interface HlcTimestamp {
  readonly wallMs: number;
  readonly logical: number;
  readonly peerId: string;
}

export interface CrdtFeatureEntry {
  readonly id: string;
  readonly kind: string;
  readonly params: Readonly<Record<string, number | string | boolean>>;
  readonly orderKey: number;
  readonly deleted: boolean;
  readonly clock: HlcTimestamp;
}

export interface CrdtFeatureOp {
  readonly featureId: string;
  readonly kind: string;
  readonly params: Readonly<Record<string, number | string | boolean>>;
  readonly orderKey: number;
  readonly deleted: boolean;
  readonly clock: HlcTimestamp;
  /** Optional per-parameter HLC timestamps enabling field-level concurrent merge on the same feature. */
  readonly paramClocks?: Readonly<Record<string, HlcTimestamp>>;
}

export interface GeometryRegionSummary {
  readonly id: string;
  readonly volumeMM3: number;
  readonly centroid: readonly [number, number, number];
  readonly faceIds: readonly string[];
}

export interface GeometryDiffReport {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly modified: readonly string[];
  readonly unchanged: readonly string[];
  readonly totalVolumeDeltaMM3: number;
}

export interface ReviewPinComment {
  readonly id: string;
  readonly author: string;
  readonly text: string;
  readonly timestampMs: number;
}

export interface FaceAnchoredReviewPin {
  readonly id: string;
  readonly faceTnpId: string;
  readonly localUv: readonly [number, number];
  readonly worldPositionMM: readonly [number, number, number];
  readonly author: string;
  readonly resolved: boolean;
  readonly comments: readonly ReviewPinComment[];
}

export type TnpEntityKind = 'face' | 'edge' | 'vertex';

export type TnpRebindStatus =
  | 'unique'
  | 'rebound'
  | 'disambiguated'
  | 'ambiguous'
  | 'deleted'
  | 'unresolved';

export interface TnpRefResolutionContext {
  readonly featureId: string;
  readonly paramKey: string;
  readonly entityKind: TnpEntityKind;
}

export interface TnpRefResolutionResult {
  readonly status: TnpRebindStatus;
  readonly resolvedId?: string | null;
  readonly candidateIds?: readonly string[];
  readonly confidence?: number;
  readonly reason?: string;
}

export interface UnresolvedFeatureRef {
  readonly featureId: string;
  readonly paramKey: string;
  readonly originalRef: string;
  readonly refKind: 'feature' | TnpEntityKind;
  readonly status: 'deleted' | 'missing' | 'ambiguous' | 'unresolved';
  readonly candidateIds: readonly string[];
  readonly reason: string;
}

export interface SplitRebindCandidate {
  readonly featureId: string;
  readonly paramKey: string;
  readonly entityKind: TnpEntityKind;
  readonly originalRef: string;
  readonly status: 'rebound' | 'disambiguated' | 'ambiguous';
  readonly reboundId: string | null;
  readonly candidateIds: readonly string[];
  readonly confidence: number;
}

export type FeatureGraphInvariantReason =
  | 'non-finite-parameter'
  | 'non-positive-extent'
  | 'invalid-radial-bounds'
  | 'self-reference'
  | 'dependency-cycle'
  | 'causal-order-inversion'
  | 'cross-feature-dimension-conflict'
  | 'brep-rebuild-failed'
  | 'invalid-rebuilt-brep'
  | 'custom-invariant-violation';

export interface FeatureGraphInvariantViolation {
  readonly featureId: string;
  readonly relatedFeatureId?: string;
  readonly reason: FeatureGraphInvariantReason;
  readonly affectedParams: readonly string[];
  readonly message: string;
  readonly brepErrors?: readonly string[];
}

export interface BrepValidationSummary {
  readonly valid: boolean;
  readonly issues: readonly string[];
}

export interface ReconcileFeatureGraphOptions<TBrep = unknown> {
  /** Optional TNP reference resolver for topological split/rename/delete detection. */
  readonly resolveTnpRef?: (
    ref: string,
    context: TnpRefResolutionContext,
  ) => TnpRefResolutionResult | null | undefined;
  /** Optional additional parameter keys that reference upstream feature IDs. */
  readonly featureRefParamKeys?: readonly string[];
  /** Optional additional parameter keys that reference TNP faces, edges, or vertices. */
  readonly tnpRefParamKeys?: readonly { readonly key: string; readonly entityKind: TnpEntityKind }[];
  /** Optional custom domain invariant validator over the rebound active feature list. */
  readonly validateFeatureInvariants?: (
    reboundFeatures: readonly CrdtFeatureEntry[],
  ) => readonly FeatureGraphInvariantViolation[];
  /** Optional B-Rep rebuild callback validated via `checkBrep(rebuiltBrep, { strict: true })`. */
  readonly rebuildBrep?: (reboundFeatures: readonly CrdtFeatureEntry[]) => TBrep | null | undefined;
  /** Optional strict B-Rep validator callback (e.g. `checkBrep` from `@barocss/cad`). */
  readonly checkBrep?: (
    brep: TBrep,
    options: { readonly strict: true },
  ) => BrepValidationSummary;
}

export interface FeatureGraphReconciliationReport {
  readonly valid: boolean;
  readonly reboundFeatures: readonly CrdtFeatureEntry[];
  readonly unresolvedRefs: readonly UnresolvedFeatureRef[];
  readonly splitRebindCandidates: readonly SplitRebindCandidate[];
  readonly invariantViolations: readonly FeatureGraphInvariantViolation[];
  readonly brepCheck?: BrepValidationSummary;
}

export type ReviewPinResolutionStatus = 'unique' | 'disambiguated' | 'ambiguous' | 'deleted';

export interface ReviewPinLineageResolution {
  readonly status: ReviewPinResolutionStatus;
  readonly resolvedFaceTnpId?: string | null;
  readonly worldPositionMM?: readonly [number, number, number] | null;
  readonly candidateIds?: readonly string[];
  readonly confidence?: number;
}

export interface ResolvedReviewPinWithLineage {
  readonly pin: FaceAnchoredReviewPin;
  readonly attached: boolean;
  readonly status: ReviewPinResolutionStatus;
  readonly candidateIds: readonly string[];
  readonly confidence: number;
}

export function compareHlc(a: HlcTimestamp, b: HlcTimestamp): number {
  if (a.wallMs !== b.wallMs) return a.wallMs - b.wallMs;
  if (a.logical !== b.logical) return a.logical - b.logical;
  return a.peerId < b.peerId ? -1 : a.peerId > b.peerId ? 1 : 0;
}

/**
 * Conflict-free replicated feature graph using Hybrid Logical Clock (HLC) LWW-Element-Set semantics.
 * Merging operations in any order (commutative, associative, idempotent) converges to the exact same feature tree.
 */
export class FeatureGraphCrdt {
  readonly peerId: string;
  private wallMs = 0;
  private logical = 0;
  private readonly entries = new Map<string, CrdtFeatureEntry>();
  private readonly entryParamClocks = new Map<string, Record<string, HlcTimestamp>>();

  constructor(peerId: string) {
    this.peerId = peerId;
  }

  private tick(nowMs = Date.now()): HlcTimestamp {
    if (nowMs > this.wallMs) {
      this.wallMs = nowMs;
      this.logical = 0;
    } else {
      this.logical++;
    }
    return { wallMs: this.wallMs, logical: this.logical, peerId: this.peerId };
  }

  upsertFeature(
    featureId: string,
    kind: string,
    params: Readonly<Record<string, number | string | boolean>>,
    orderKey: number,
    nowMs = Date.now(),
  ): CrdtFeatureOp {
    const clock = this.tick(nowMs);
    const paramClocks: Record<string, HlcTimestamp> = {};
    for (const k of Object.keys(params)) paramClocks[k] = { ...clock };
    const op: CrdtFeatureOp = {
      featureId,
      kind,
      params: { ...params },
      orderKey,
      deleted: false,
      clock,
      paramClocks,
    };
    this.applyOp(op);
    return op;
  }

  /**
   * Fine-grained field-level CRDT update on a single parameter of an existing feature so concurrent
   * edits to distinct parameters of the same feature (e.g. width vs depth) merge without lost updates.
   */
  updateFeatureParam(
    featureId: string,
    paramKey: string,
    value: number | string | boolean,
    nowMs = Date.now(),
  ): CrdtFeatureOp {
    const existing = this.entries.get(featureId);
    const clock = this.tick(nowMs);
    const prevClocks = this.entryParamClocks.get(featureId) ?? {};
    const nextParams = { ...(existing?.params ?? {}), [paramKey]: value };
    const nextParamClocks: Record<string, HlcTimestamp> = {
      ...prevClocks,
      [paramKey]: { ...clock },
    };
    const op: CrdtFeatureOp = {
      featureId,
      kind: existing?.kind ?? 'unknown',
      params: nextParams,
      orderKey: existing?.orderKey ?? 0,
      deleted: false,
      clock,
      paramClocks: nextParamClocks,
    };
    this.applyOp(op);
    return op;
  }

  deleteFeature(featureId: string, nowMs = Date.now()): CrdtFeatureOp {
    const existing = this.entries.get(featureId);
    const op: CrdtFeatureOp = {
      featureId,
      kind: existing?.kind ?? 'unknown',
      params: existing?.params ?? {},
      orderKey: existing?.orderKey ?? 0,
      deleted: true,
      clock: this.tick(nowMs),
      paramClocks: { ...(this.entryParamClocks.get(featureId) ?? {}) },
    };
    this.applyOp(op);
    return op;
  }

  applyOp(op: CrdtFeatureOp): boolean {
    if (op.clock.wallMs > this.wallMs) {
      this.wallMs = op.clock.wallMs;
      this.logical = op.clock.logical + 1;
    } else if (op.clock.wallMs === this.wallMs && op.clock.logical >= this.logical) {
      this.logical = op.clock.logical + 1;
    }
    const prev = this.entries.get(op.featureId);
    const prevPClocks = this.entryParamClocks.get(op.featureId) ?? {};
    const incomingPClocks: Record<string, HlcTimestamp> = {};
    for (const k of Object.keys(op.params)) {
      incomingPClocks[k] = op.paramClocks?.[k] ? { ...op.paramClocks[k] } : { ...op.clock };
    }

    if (!prev) {
      this.entries.set(op.featureId, {
        id: op.featureId,
        kind: op.kind,
        params: { ...op.params },
        orderKey: op.orderKey,
        deleted: op.deleted,
        clock: { ...op.clock },
      });
      this.entryParamClocks.set(op.featureId, incomingPClocks);
      return true;
    }

    const opNewerFeature = compareHlc(op.clock, prev.clock) > 0;
    const mergedParams: Record<string, number | string | boolean> = { ...prev.params };
    const mergedClocks: Record<string, HlcTimestamp> = { ...prevPClocks };
    let paramChanged = false;

    for (const [k, val] of Object.entries(op.params)) {
      const incClock = incomingPClocks[k];
      const curClock = mergedClocks[k] ?? prev.clock;
      if (!(k in mergedParams) || compareHlc(incClock, curClock) > 0) {
        mergedParams[k] = val;
        mergedClocks[k] = { ...incClock };
        paramChanged = true;
      }
    }

    if (!opNewerFeature && !paramChanged) return false;

    this.entries.set(op.featureId, {
      id: op.featureId,
      kind: opNewerFeature ? op.kind : prev.kind,
      params: mergedParams,
      orderKey: opNewerFeature ? op.orderKey : prev.orderKey,
      deleted: opNewerFeature ? op.deleted : prev.deleted,
      clock: opNewerFeature ? { ...op.clock } : prev.clock,
    });
    this.entryParamClocks.set(op.featureId, mergedClocks);
    return true;
  }

  mergeState(ops: readonly CrdtFeatureOp[]): number {
    let applied = 0;
    for (const op of ops) {
      if (this.applyOp(op)) applied++;
    }
    return applied;
  }

  exportOps(): CrdtFeatureOp[] {
    return [...this.entries.values()].map(e => ({
      featureId: e.id,
      kind: e.kind,
      params: { ...e.params },
      orderKey: e.orderKey,
      deleted: e.deleted,
      clock: { ...e.clock },
      paramClocks: { ...(this.entryParamClocks.get(e.id) ?? {}) },
    }));
  }

  getActiveFeatures(): CrdtFeatureEntry[] {
    return [...this.entries.values()]
      .filter(e => !e.deleted)
      .sort((a, b) => a.orderKey - b.orderKey || (a.id < b.id ? -1 : 1));
  }

  /** Returns all tracked feature entries (including tombstoned `deleted: true` entries) in deterministic order. */
  getAllFeatures(): CrdtFeatureEntry[] {
    return [...this.entries.values()]
      .sort((a, b) => a.orderKey - b.orderKey || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /**
   * Runs deterministic post-merge reconciliation over the converged feature graph without mutating CRDT state
   * or breaking `applyOp` / `mergeState` commutativity, associativity, and idempotency.
   */
  reconcile<TBrep = unknown>(options: ReconcileFeatureGraphOptions<TBrep> = {}): FeatureGraphReconciliationReport {
    return reconcileMergedFeatureGraph(this.getAllFeatures(), options);
  }

  /** Deterministic canonical state digest (FNV-1a 64-bit hex) across active features & params. */
  stateDigest(): string {
    const canonical = this.getActiveFeatures().map(f => ({
      id: f.id,
      kind: f.kind,
      orderKey: f.orderKey,
      params: Object.fromEntries(Object.entries(f.params).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    }));
    const text = JSON.stringify(canonical);
    let h = 0xcbf29ce484222325n;
    const prime = 0x100000001b3n;
    const mask = 0xffffffffffffffffn;
    for (let i = 0; i < text.length; i++) {
      h ^= BigInt(text.charCodeAt(i));
      h = (h * prime) & mask;
    }
    return h.toString(16).padStart(16, '0');
  }
}

/**
 * Computes a 3D geometry region diff between two CAD revisions.
 */
export function computeGeometryDiff(
  before: readonly GeometryRegionSummary[],
  after: readonly GeometryRegionSummary[],
  tolMM = 1e-3,
): GeometryDiffReport {
  const bMap = indexById(before);
  const aMap = indexById(after);
  const added: string[] = [];
  const removed: string[] = [];
  const modified: string[] = [];
  const unchanged: string[] = [];
  let volBefore = 0;
  let volAfter = 0;
  for (const b of before) volBefore += b.volumeMM3;
  for (const a of after) volAfter += a.volumeMM3;

  for (const id of new Set([...bMap.keys(), ...aMap.keys()])) {
    const b = bMap.get(id);
    const a = aMap.get(id);
    if (!b && a) added.push(id);
    else if (b && !a) removed.push(id);
    else if (b && a) {
      const volDiff = Math.abs(a.volumeMM3 - b.volumeMM3);
      const cDiff = Math.hypot(
        a.centroid[0] - b.centroid[0],
        a.centroid[1] - b.centroid[1],
        a.centroid[2] - b.centroid[2],
      );
      if (volDiff > tolMM || cDiff > tolMM || b.faceIds.length !== a.faceIds.length) {
        modified.push(id);
      } else {
        unchanged.push(id);
      }
    }
  }
  return {
    added,
    removed,
    modified,
    unchanged,
    totalVolumeDeltaMM3: Math.round((volAfter - volBefore) * 1e3) / 1e3,
  };
}

/**
 * Re-anchors a face-attached review pin across a parametric rebuild using a TNP face resolver.
 */
export function resolveReviewPin(
  pin: FaceAnchoredReviewPin,
  resolveFaceCentroid: (faceTnpId: string, uv: readonly [number, number]) => readonly [number, number, number] | null,
): { readonly pin: FaceAnchoredReviewPin; readonly attached: boolean } {
  const nextPos = resolveFaceCentroid(pin.faceTnpId, pin.localUv);
  if (!nextPos) return { pin, attached: false };
  return {
    pin: { ...pin, worldPositionMM: [...nextPos] as [number, number, number] },
    attached: true,
  };
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedUniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter(v => typeof v === 'string' && v.length > 0))].sort(compareAscii);
}

function isFinitePoint3(p: readonly [number, number, number] | null | undefined): p is readonly [number, number, number] {
  return Boolean(
    p
    && p.length === 3
    && Number.isFinite(p[0])
    && Number.isFinite(p[1])
    && Number.isFinite(p[2]),
  );
}

function extractFeaturePrefix(tnpRef: string): string | null {
  const dotIdx = tnpRef.indexOf('.');
  const slashIdx = tnpRef.indexOf('/');
  const sep = dotIdx > 0 && slashIdx > 0
    ? Math.min(dotIdx, slashIdx)
    : dotIdx > 0
      ? dotIdx
      : slashIdx > 0
        ? slashIdx
        : -1;
  return sep > 0 ? tnpRef.slice(0, sep) : null;
}

function positiveFinite(value: number | string | boolean | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

const DEFAULT_FEATURE_REF_KEYS = new Set<string>([
  'parentId',
  'targetFeatureId',
  'baseFeatureId',
  'sourceFeatureId',
  'sketchId',
  'pathFeatureId',
  'toolFeatureId',
]);

const DEFAULT_TNP_REF_KEYS: ReadonlyMap<string, TnpEntityKind> = new Map<string, TnpEntityKind>([
  ['targetFace', 'face'],
  ['faceTnpId', 'face'],
  ['faceId', 'face'],
  ['referenceFace', 'face'],
  ['sketchFace', 'face'],
  ['targetEdge', 'edge'],
  ['edgeTnpId', 'edge'],
  ['edgeId', 'edge'],
  ['referenceEdge', 'edge'],
  ['targetVertex', 'vertex'],
  ['vertexTnpId', 'vertex'],
  ['vertexId', 'vertex'],
]);

const POSITIVE_EXTENT_KEYS = new Set<string>([
  'width',
  'height',
  'depth',
  'length',
  'thickness',
  'diameter',
  'radius',
  'outerRadius',
  'majorRadius',
  'minorRadius',
  'pitch',
  'wallThickness',
  'distance',
  'size',
  'filletRadius',
  'chamferDistance',
]);

const SUBTRACTIVE_FEATURE_KINDS = new Set<string>([
  'hole',
  'bore',
  'cut',
  'pocket',
  'slot',
  'counterbore',
  'countersink',
]);

function canonicalParamsCopy(
  params: Readonly<Record<string, number | string | boolean>>,
): Record<string, number | string | boolean> {
  const out: Record<string, number | string | boolean> = {};
  for (const key of Object.keys(params).sort(compareAscii)) {
    out[key] = params[key];
  }
  return out;
}

function isBrepValidationSummary(value: unknown): value is BrepValidationSummary {
  return Boolean(
    value
    && typeof value === 'object'
    && typeof (value as { valid?: unknown }).valid === 'boolean'
    && Array.isArray((value as { issues?: unknown }).issues),
  );
}

/**
 * Deterministic post-merge feature-graph reconciliation (#5002):
 * 1. Detects dangling upstream feature references (`deleted` / `missing`).
 * 2. Resolves topological split/rename events via TNP resolver, uniquely rebinding unambiguous
 *    matches and flagging ambiguous splits (with candidate IDs) or deleted references.
 * 3. Validates per-feature numeric finiteness/positivity, cross-feature dimensional invariants, and optional
 *    rebuilt B-Rep strict topology (`checkBrep(rebuiltBrep, { strict: true })`).
 */
export function reconcileMergedFeatureGraph<TBrep = unknown>(
  features: readonly CrdtFeatureEntry[],
  options: ReconcileFeatureGraphOptions<TBrep> = {},
): FeatureGraphReconciliationReport {
  if (!Array.isArray(features)) {
    throw new RangeError('reconcileMergedFeatureGraph: features must be an array');
  }
  const opts = options && typeof options === 'object' ? options : {};
  const deletedIds = new Set<string>();
  const activeEntries: CrdtFeatureEntry[] = [];
  for (const f of features) {
    if (!f || typeof f !== 'object' || typeof f.id !== 'string') {
      throw new RangeError('reconcileMergedFeatureGraph: every feature entry must be an object with a string id');
    }
    if (f.deleted) {
      deletedIds.add(f.id);
    } else {
      activeEntries.push(f);
    }
  }
  activeEntries.sort((a, b) => a.orderKey - b.orderKey || compareAscii(a.id, b.id));

  const activeById = new Map<string, CrdtFeatureEntry>();
  const orderIndexById = new Map<string, number>();
  for (let i = 0; i < activeEntries.length; i++) {
    const f = activeEntries[i];
    activeById.set(f.id, f);
    orderIndexById.set(f.id, i);
  }

  const featureRefKeys = new Set<string>(DEFAULT_FEATURE_REF_KEYS);
  if (opts.featureRefParamKeys) {
    for (const k of opts.featureRefParamKeys) featureRefKeys.add(k);
  }

  const tnpRefKeys = new Map<string, TnpEntityKind>(DEFAULT_TNP_REF_KEYS);
  if (opts.tnpRefParamKeys) {
    for (const entry of opts.tnpRefParamKeys) tnpRefKeys.set(entry.key, entry.entityKind);
  }

  const unresolvedRefs: UnresolvedFeatureRef[] = [];
  const splitRebindCandidates: SplitRebindCandidate[] = [];
  const invariantViolations: FeatureGraphInvariantViolation[] = [];
  const reboundFeatures: CrdtFeatureEntry[] = [];
  const depEdges = new Map<string, { readonly paramKey: string; readonly targetId: string }[]>();

  // Phase 1: Reference & topological split resolution + per-feature parameter validation.
  for (const feature of activeEntries) {
    const nextParams = canonicalParamsCopy(feature.params ?? {});
    const paramKeys = Object.keys(nextParams);

    for (const key of paramKeys) {
      const val = nextParams[key];

      // 1a. Numeric finiteness & positive extent checks
      if (typeof val === 'number') {
        if (!Number.isFinite(val)) {
          invariantViolations.push({
            featureId: feature.id,
            reason: 'non-finite-parameter',
            affectedParams: [key],
            message: `Feature "${feature.id}" parameter "${key}" must be finite (got ${String(val)})`,
          });
        } else if (POSITIVE_EXTENT_KEYS.has(key) && val <= 0) {
          invariantViolations.push({
            featureId: feature.id,
            reason: 'non-positive-extent',
            affectedParams: [key],
            message: `Feature "${feature.id}" extent parameter "${key}" must be > 0 (got ${val})`,
          });
        } else if (key === 'innerRadius' && val < 0) {
          invariantViolations.push({
            featureId: feature.id,
            reason: 'invalid-radial-bounds',
            affectedParams: ['innerRadius'],
            message: `Feature "${feature.id}" parameter "innerRadius" must be >= 0 (got ${val})`,
          });
        }
        continue;
      }

      if (typeof val !== 'string' || val.trim().length === 0) continue;

      // 1b. Upstream feature references
      if (featureRefKeys.has(key)) {
        if (val === feature.id) {
          invariantViolations.push({
            featureId: feature.id,
            reason: 'self-reference',
            affectedParams: [key],
            message: `Feature "${feature.id}" parameter "${key}" cannot reference itself`,
          });
        } else if (deletedIds.has(val)) {
          unresolvedRefs.push({
            featureId: feature.id,
            paramKey: key,
            originalRef: val,
            refKind: 'feature',
            status: 'deleted',
            candidateIds: [],
            reason: `Referenced upstream feature "${val}" was deleted`,
          });
        } else if (!activeById.has(val)) {
          unresolvedRefs.push({
            featureId: feature.id,
            paramKey: key,
            originalRef: val,
            refKind: 'feature',
            status: 'missing',
            candidateIds: [],
            reason: `Referenced upstream feature "${val}" does not exist in merged graph`,
          });
        } else {
          let list = depEdges.get(feature.id);
          if (!list) {
            list = [];
            depEdges.set(feature.id, list);
          }
          list.push({ paramKey: key, targetId: val });
          const srcIdx = orderIndexById.get(feature.id)!;
          const dstIdx = orderIndexById.get(val)!;
          if (dstIdx > srcIdx) {
            const targetEntry = activeById.get(val)!;
            invariantViolations.push({
              featureId: feature.id,
              relatedFeatureId: val,
              reason: 'causal-order-inversion',
              affectedParams: [key],
              message: `Feature "${feature.id}" (orderKey ${feature.orderKey}) references "${val}" (orderKey ${targetEntry.orderKey}) which is evaluated later`,
            });
          }
        }
        continue;
      }

      // 1c. Topological TNP references (face / edge / vertex)
      const entityKind = tnpRefKeys.get(key);
      if (!entityKind) continue;

      let resolution: TnpRefResolutionResult | null | undefined;
      if (opts.resolveTnpRef) {
        resolution = opts.resolveTnpRef(val, {
          featureId: feature.id,
          paramKey: key,
          entityKind,
        });
      }

      const prefix = extractFeaturePrefix(val);
      if (!resolution && prefix && deletedIds.has(prefix)) {
        resolution = {
          status: 'deleted',
          resolvedId: null,
          candidateIds: [],
          confidence: 0,
          reason: `Referenced ${entityKind} "${val}" belongs to deleted feature "${prefix}"`,
        };
      }

      if (!resolution) continue;

      if (resolution.status === 'unique') {
        const target = resolution.resolvedId;
        if (typeof target === 'string' && target.length > 0 && target !== val) {
          nextParams[key] = target;
          splitRebindCandidates.push({
            featureId: feature.id,
            paramKey: key,
            entityKind,
            originalRef: val,
            status: 'rebound',
            reboundId: target,
            candidateIds: sortedUniqueStrings([target, ...(resolution.candidateIds ?? [])]),
            confidence: Number.isFinite(resolution.confidence) ? (resolution.confidence as number) : 1,
          });
        }
      } else if (resolution.status === 'rebound' || resolution.status === 'disambiguated') {
        const target = resolution.resolvedId;
        if (typeof target === 'string' && target.length > 0) {
          nextParams[key] = target;
          splitRebindCandidates.push({
            featureId: feature.id,
            paramKey: key,
            entityKind,
            originalRef: val,
            status: resolution.status,
            reboundId: target,
            candidateIds: sortedUniqueStrings([target, ...(resolution.candidateIds ?? [])]),
            confidence: Number.isFinite(resolution.confidence) ? (resolution.confidence as number) : 1,
          });
        } else {
          unresolvedRefs.push({
            featureId: feature.id,
            paramKey: key,
            originalRef: val,
            refKind: entityKind,
            status: 'unresolved',
            candidateIds: sortedUniqueStrings(resolution.candidateIds ?? []),
            reason: resolution.reason ?? `Resolver returned "${resolution.status}" without a target ID for "${val}"`,
          });
        }
      } else if (resolution.status === 'ambiguous') {
        const candidates = sortedUniqueStrings(resolution.candidateIds ?? []);
        splitRebindCandidates.push({
          featureId: feature.id,
          paramKey: key,
          entityKind,
          originalRef: val,
          status: 'ambiguous',
          reboundId: null,
          candidateIds: candidates,
          confidence: Number.isFinite(resolution.confidence) ? (resolution.confidence as number) : 0,
        });
        unresolvedRefs.push({
          featureId: feature.id,
          paramKey: key,
          originalRef: val,
          refKind: entityKind,
          status: 'ambiguous',
          candidateIds: candidates,
          reason: resolution.reason ?? `Ambiguous topological split for "${val}" (${candidates.length} candidates)`,
        });
      } else {
        unresolvedRefs.push({
          featureId: feature.id,
          paramKey: key,
          originalRef: val,
          refKind: entityKind,
          status: resolution.status === 'deleted' ? 'deleted' : 'unresolved',
          candidateIds: sortedUniqueStrings(resolution.candidateIds ?? []),
          reason: resolution.reason ?? `Referenced ${entityKind} "${val}" is ${resolution.status}`,
        });
      }
    }

    // Same-feature radial bounds check
    const innerR = typeof nextParams.innerRadius === 'number' && Number.isFinite(nextParams.innerRadius)
      ? nextParams.innerRadius
      : null;
    const outerRKey = typeof nextParams.outerRadius === 'number'
      ? 'outerRadius'
      : typeof nextParams.radius === 'number'
        ? 'radius'
        : null;
    const outerR = outerRKey ? positiveFinite(nextParams[outerRKey]) : null;
    if (innerR !== null && outerR !== null && outerRKey && innerR >= outerR) {
      invariantViolations.push({
        featureId: feature.id,
        reason: 'invalid-radial-bounds',
        affectedParams: ['innerRadius', outerRKey].sort(compareAscii),
        message: `Feature "${feature.id}" innerRadius (${innerR}) must be < ${outerRKey} (${outerR})`,
      });
    }

    reboundFeatures.push({
      id: feature.id,
      kind: feature.kind,
      params: nextParams,
      orderKey: feature.orderKey,
      deleted: false,
      clock: feature.clock ? { ...feature.clock } : { wallMs: 0, logical: 0, peerId: '' },
    });
  }

  // Phase 1.5: 3-color DFS multi-node dependency cycle detection over active featureRefKeys edges (#5170).
  const dfsColor = new Map<string, 0 | 1 | 2>();
  const dfsStack: string[] = [];
  const reportedCycles = new Set<string>();
  const dfsVisit = (u: string): void => {
    dfsColor.set(u, 1);
    dfsStack.push(u);
    const outgoing = depEdges.get(u) ?? [];
    for (const edge of outgoing) {
      const v = edge.targetId;
      const color = dfsColor.get(v) ?? 0;
      if (color === 1) {
        const startIdx = dfsStack.indexOf(v);
        const cyclePath = startIdx >= 0 ? [...dfsStack.slice(startIdx), v] : [u, v];
        const sigKey = `${u}|${edge.paramKey}|${v}`;
        if (!reportedCycles.has(sigKey)) {
          reportedCycles.add(sigKey);
          invariantViolations.push({
            featureId: u,
            relatedFeatureId: v,
            reason: 'dependency-cycle',
            affectedParams: [edge.paramKey],
            message: `Feature "${u}" participates in dependency cycle: ${cyclePath.join(' -> ')}`,
          });
        }
      } else if (color === 0) {
        dfsVisit(v);
      }
    }
    dfsStack.pop();
    dfsColor.set(u, 2);
  };
  for (const f of activeEntries) {
    if ((dfsColor.get(f.id) ?? 0) === 0) {
      dfsVisit(f.id);
    }
  }

  // Phase 2: Cross-feature geometric / parametric invariants on rebound features.
  const reboundById = new Map<string, CrdtFeatureEntry>();
  for (const f of reboundFeatures) reboundById.set(f.id, f);

  for (const feature of reboundFeatures) {
    const parentIds = new Set<string>();
    for (const [key, val] of Object.entries(feature.params)) {
      if (typeof val !== 'string' || val.length === 0) continue;
      if (featureRefKeys.has(key) && val !== feature.id && reboundById.has(val)) {
        parentIds.add(val);
      } else if (tnpRefKeys.has(key)) {
        const prefix = extractFeaturePrefix(val);
        if (prefix && prefix !== feature.id && reboundById.has(prefix)) {
          parentIds.add(prefix);
        }
      }
    }

    const kindLower = feature.kind.toLowerCase();
    const sortedParents = [...parentIds].sort(compareAscii);
    for (const parentId of sortedParents) {
      const parent = reboundById.get(parentId)!;
      const parentWidth = positiveFinite(parent.params.width);
      const parentDepth = positiveFinite(parent.params.depth);
      const parentHeight = positiveFinite(parent.params.height);

      // Subtractive hole/bore/cut/pocket diameter or radius vs parent width/depth
      const childDiameter = positiveFinite(feature.params.diameter);
      const childRadius = positiveFinite(feature.params.radius);
      const isSubtractive = SUBTRACTIVE_FEATURE_KINDS.has(kindLower);
      if (isSubtractive || childDiameter !== null) {
        const span = childDiameter !== null ? childDiameter : childRadius !== null ? 2 * childRadius : null;
        const spanParam = childDiameter !== null ? 'diameter' : 'radius';
        if (span !== null) {
          if (parentWidth !== null && span >= parentWidth) {
            invariantViolations.push({
              featureId: feature.id,
              relatedFeatureId: parent.id,
              reason: 'cross-feature-dimension-conflict',
              affectedParams: [spanParam, `${parent.id}.width`].sort(compareAscii),
              message: `Feature "${feature.id}" ${spanParam} span (${span} mm) >= parent "${parent.id}" width (${parentWidth} mm)`,
            });
          }
          if (parentDepth !== null && span >= parentDepth) {
            invariantViolations.push({
              featureId: feature.id,
              relatedFeatureId: parent.id,
              reason: 'cross-feature-dimension-conflict',
              affectedParams: [spanParam, `${parent.id}.depth`].sort(compareAscii),
              message: `Feature "${feature.id}" ${spanParam} span (${span} mm) >= parent "${parent.id}" depth (${parentDepth} mm)`,
            });
          }
        }
      }

      // Blind cut depth vs parent height
      if (isSubtractive && (feature.params.through === false || feature.params.blind === true)) {
        const childDepth = positiveFinite(feature.params.depth);
        if (childDepth !== null && parentHeight !== null && childDepth > parentHeight) {
          invariantViolations.push({
            featureId: feature.id,
            relatedFeatureId: parent.id,
            reason: 'cross-feature-dimension-conflict',
            affectedParams: ['depth', `${parent.id}.height`].sort(compareAscii),
            message: `Blind feature "${feature.id}" depth (${childDepth} mm) exceeds parent "${parent.id}" height (${parentHeight} mm)`,
          });
        }
      }

      // Fillet / chamfer radius vs parent half-extent
      if (kindLower === 'fillet' || kindLower === 'chamfer') {
        const rParam = positiveFinite(feature.params.radius) !== null
          ? 'radius'
          : positiveFinite(feature.params.filletRadius) !== null
            ? 'filletRadius'
            : positiveFinite(feature.params.distance) !== null
              ? 'distance'
              : positiveFinite(feature.params.chamferDistance) !== null
                ? 'chamferDistance'
                : null;
        const rVal = rParam ? positiveFinite(feature.params[rParam]) : null;
        if (rVal !== null && rParam) {
          const parentDims: readonly (readonly [string, number | null])[] = [
            ['width', parentWidth],
            ['depth', parentDepth],
            ['height', parentHeight],
          ];
          for (const [dimKey, dimVal] of parentDims) {
            if (dimVal !== null && 2 * rVal >= dimVal) {
              invariantViolations.push({
                featureId: feature.id,
                relatedFeatureId: parent.id,
                reason: 'cross-feature-dimension-conflict',
                affectedParams: [rParam, `${parent.id}.${dimKey}`].sort(compareAscii),
                message: `Feature "${feature.id}" ${rParam} (2*${rVal} mm) >= parent "${parent.id}" ${dimKey} (${dimVal} mm)`,
              });
            }
          }
        }
      }

      // Shell thickness vs parent half-extent
      if (kindLower === 'shell') {
        const tParam = positiveFinite(feature.params.wallThickness) !== null
          ? 'wallThickness'
          : positiveFinite(feature.params.thickness) !== null
            ? 'thickness'
            : null;
        const tVal = tParam ? positiveFinite(feature.params[tParam]) : null;
        if (tVal !== null && tParam) {
          const parentDims: readonly (readonly [string, number | null])[] = [
            ['width', parentWidth],
            ['depth', parentDepth],
            ['height', parentHeight],
          ];
          for (const [dimKey, dimVal] of parentDims) {
            if (dimVal !== null && 2 * tVal >= dimVal) {
              invariantViolations.push({
                featureId: feature.id,
                relatedFeatureId: parent.id,
                reason: 'cross-feature-dimension-conflict',
                affectedParams: [tParam, `${parent.id}.${dimKey}`].sort(compareAscii),
                message: `Feature "${feature.id}" ${tParam} (2*${tVal} mm) >= parent "${parent.id}" ${dimKey} (${dimVal} mm)`,
              });
            }
          }
        }
      }
    }
  }

  // Phase 3: Optional custom invariant validator
  if (opts.validateFeatureInvariants) {
    const customViolations = opts.validateFeatureInvariants(reboundFeatures);
    for (const v of customViolations) {
      invariantViolations.push({
        ...v,
        affectedParams: sortedUniqueStrings(v.affectedParams),
        ...(v.brepErrors ? { brepErrors: [...v.brepErrors].sort(compareAscii) } : {}),
      });
    }
  }

  // Phase 4: Optional B-Rep rebuild + strict topology verification
  let brepCheck: BrepValidationSummary | undefined;
  if (opts.rebuildBrep) {
    let rebuilt: TBrep | null | undefined;
    try {
      rebuilt = opts.rebuildBrep(reboundFeatures);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      invariantViolations.push({
        featureId: '__graph__',
        reason: 'brep-rebuild-failed',
        affectedParams: [],
        message: `Post-merge B-Rep rebuild threw an error: ${msg}`,
        brepErrors: [msg],
      });
    }

    if (rebuilt !== null && rebuilt !== undefined) {
      try {
        if (opts.checkBrep) {
          brepCheck = opts.checkBrep(rebuilt, { strict: true });
        } else if (isBrepValidationSummary(rebuilt)) {
          brepCheck = rebuilt;
        }
        if (brepCheck && !brepCheck.valid) {
          const sortedIssues = [...brepCheck.issues].sort(compareAscii);
          invariantViolations.push({
            featureId: '__graph__',
            reason: 'invalid-rebuilt-brep',
            affectedParams: [],
            message: `Rebuilt B-Rep failed strict validation (${sortedIssues.length} issue${sortedIssues.length === 1 ? '' : 's'})`,
            brepErrors: sortedIssues,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        invariantViolations.push({
          featureId: '__graph__',
          reason: 'invalid-rebuilt-brep',
          affectedParams: [],
          message: `Strict checkBrep threw on rebuilt B-Rep: ${msg}`,
          brepErrors: [msg],
        });
      }
    }
  }

  // Deterministic canonical sorting of all diagnostic arrays
  unresolvedRefs.sort(
    (a, b) =>
      compareAscii(a.featureId, b.featureId)
      || compareAscii(a.paramKey, b.paramKey)
      || compareAscii(a.originalRef, b.originalRef)
      || compareAscii(a.status, b.status),
  );
  splitRebindCandidates.sort(
    (a, b) =>
      compareAscii(a.featureId, b.featureId)
      || compareAscii(a.paramKey, b.paramKey)
      || compareAscii(a.originalRef, b.originalRef)
      || compareAscii(a.status, b.status),
  );
  invariantViolations.sort(
    (a, b) =>
      compareAscii(a.featureId, b.featureId)
      || compareAscii(a.reason, b.reason)
      || compareAscii(a.affectedParams.join(','), b.affectedParams.join(','))
      || compareAscii(a.message, b.message),
  );

  return {
    valid: unresolvedRefs.length === 0 && invariantViolations.length === 0,
    reboundFeatures,
    unresolvedRefs,
    splitRebindCandidates,
    invariantViolations,
    ...(brepCheck ? { brepCheck } : {}),
  };
}

/**
 * Re-anchors a face-attached review pin across a parametric rebuild or CRDT merge with explicit TNP lineage status
 * (`'unique' | 'disambiguated' | 'ambiguous' | 'deleted'`) and deterministic split `candidateIds` (#5002).
 */
export function resolveReviewPinWithLineage(
  pin: FaceAnchoredReviewPin,
  resolveFaceLineage: (
    faceTnpId: string,
    uv: readonly [number, number],
  ) => ReviewPinLineageResolution | null | undefined,
): ResolvedReviewPinWithLineage {
  const res = resolveFaceLineage(pin.faceTnpId, pin.localUv);
  if (!res || res.status === 'deleted') {
    return {
      pin,
      attached: false,
      status: 'deleted',
      candidateIds: [],
      confidence: 0,
    };
  }
  const candidates = sortedUniqueStrings(res.candidateIds ?? []);
  const confidence = Number.isFinite(res.confidence) ? (res.confidence as number) : (res.status === 'unique' ? 1 : 0);
  if (res.status === 'ambiguous') {
    return {
      pin,
      attached: false,
      status: 'ambiguous',
      candidateIds: candidates,
      confidence,
    };
  }
  const nextFaceId = typeof res.resolvedFaceTnpId === 'string' && res.resolvedFaceTnpId.length > 0
    ? res.resolvedFaceTnpId
    : pin.faceTnpId;
  const nextPos = isFinitePoint3(res.worldPositionMM)
    ? ([res.worldPositionMM[0], res.worldPositionMM[1], res.worldPositionMM[2]] as const)
    : pin.worldPositionMM;
  return {
    pin: {
      ...pin,
      faceTnpId: nextFaceId,
      worldPositionMM: nextPos,
    },
    attached: true,
    status: res.status,
    candidateIds: sortedUniqueStrings([nextFaceId, ...candidates]),
    confidence,
  };
}
