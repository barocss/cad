// #1563: Real-Time Multiplayer CAD Collaboration
// - Feature-graph Hybrid Logical Clock (HLC) LWW-Element-Set CRDT with deterministic merge
// - 3D geometry diff (added/removed/modified face/body regions + volume delta)
// - Face-anchored 3D review pins with threaded comments and TNP face resolution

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
  const bMap = new Map(before.map(r => [r.id, r]));
  const aMap = new Map(after.map(r => [r.id, r]));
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
