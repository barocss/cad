/**
 * #3554: First-Class Sketch `RegionRef` & History Rematching.
 *
 * Regions are derived from the planar sketch graph, while a feature's region selection is a
 * first-class persistent object (`RegionRef = { sketchId, regionId?, seedPoint, boundarySignature, intent }`).
 *
 * Strict 3-tier rematching order on sketch re-extraction:
 *   1. Exact / lineage-exact boundary signature match (`exact-boundary` / `lineage-exact`,
 *      expanding `derivedFrom` split-segment lineage so splitting a boundary segment preserves
 *      exact identity without ever reusing retired segment IDs).
 *   2. Exact analytic `seedPoint` containment (`locateInRegion`) AND highest lineage-aware
 *      boundary overlap ratio `>= minBoundaryOverlapRatio` with a clear margin over any
 *      runner-up (`>= ambiguityMargin`) (`seed-and-overlap`).
 *   3. Clean degradation to `needs-reselection` with ranked candidate regions for explicit UI
 *      highlighting and ZERO silent substitution onto a sibling or parent region.
 *
 * All rematching thresholds are configurable per call and returned alongside measurable
 * calibration telemetry (`overlapRatio`, `refBoundaryCoverage`, `candidateBoundaryPurity`,
 * `seedContained`, `margin`, `areaDeltaRatio`) so empirical tuning is data-driven.
 */
import { locateInRegion, type CurveRegion2 } from '@barocss/cad';
import type { DetectedSketchRegion } from './autoRegions';
import type { P2 } from './profile';
import type { RegionIntent, SketchGraphRegionRef } from './sketchGraphMigration';
import type { SketchGraphState } from './sketchGraphOps';
import { detectVectorNetworkRegions } from './vectorNetwork';

// ---- Public Types & Configurable Defaults -------------------------------------------------------------

export type RegionRefIntent = RegionIntent;

export interface RegionRef {
  /** Owning sketch identifier in the document/history graph. */
  readonly sketchId: string;
  /** Last known extracted region ID (informational; never trusted blindly over boundary/seed). */
  readonly regionId?: string;
  /** User-picked interior point in 2D sketch coordinates (mm). */
  readonly seedPoint: P2;
  /** Sorted unique segment IDs bounding the selected region when picked or last matched. */
  readonly boundarySignature: readonly string[];
  /** Sorted unique segment IDs of the outer boundary loop only (excluding interior hole loops, #3650). */
  readonly outerBoundarySignature?: readonly string[];
  /** Optional per-hole sorted segment ID lists captured alongside `outerBoundarySignature` (#3650). */
  readonly holeBoundarySignatures?: readonly (readonly string[])[];
  /** Whether this region contributes solid material (`include`) or cuts a void/hole (`exclude`). */
  readonly intent: RegionIntent;
  /** Optional human-readable label (e.g. `'outer-plate'`, `'mount-hole-1'`). */
  readonly label?: string;
}

/**
 * Child segment ID -> parent segment ID(s) recorded when splitting or refining segments.
 * Supports multi-generation transitive ancestry (e.g. `e1 -> e1_a -> e1_a1`).
 */
export type SegmentLineageMap = Readonly<Record<string, string | readonly string[]>>;

/**
 * Append-only persistent ID lineage tracker ensuring retired vertex/segment IDs are never reused
 * and split children always retain `derivedFrom` ancestry.
 */
export interface SketchIdLineageTracker {
  readonly retiredVertexIds: readonly string[];
  readonly retiredSegmentIds: readonly string[];
  readonly derivedFrom: Readonly<Record<string, readonly string[]>>;
}

/**
 * Candidate region shape accepted by the rematching engine.
 * `DetectedSketchRegion` satisfies this interface directly.
 */
export interface RegionRematchCandidateInput {
  readonly id: string;
  readonly sourceEntityIds: readonly string[];
  /** Optional outer-loop source tags (`DetectedSketchRegion.outerSideTags` satisfies this directly). */
  readonly outerSideTags?: readonly string[];
  /** Optional per-hole source tags (`DetectedSketchRegion.holeSideTags` satisfies this directly). */
  readonly holeSideTags?: readonly (readonly string[])[];
  readonly area: number;
  readonly centroid: P2;
  readonly interiorPoint: P2;
  /** Exact analytic 2D curve region (Lines, Circular Arcs, Cubic Béziers, Holes). */
  readonly curveRegion?: CurveRegion2;
  /** Optional custom exact containment predicate when `curveRegion` is omitted. */
  readonly containsPoint?: (point: P2, toleranceMm: number) => 'in' | 'out' | 'boundary';
}

export interface RegionRematchThresholds {
  /** Minimum lineage-aware boundary Jaccard overlap `[0, 1]` required for Tier 2 matching. */
  readonly minBoundaryOverlapRatio: number;
  /** Minimum overlap margin over a competing candidate required to avoid ambiguity. */
  readonly ambiguityMargin: number;
  /** Exact analytic containment tolerance (mm) forwarded to `locateInRegion`. */
  readonly pointContainmentToleranceMm: number;
  /** Maximum ranked candidates returned for UI re-selection highlighting. */
  readonly maxCandidates: number;
}

export const DEFAULT_REGION_REMATCH_THRESHOLDS: Readonly<RegionRematchThresholds> = Object.freeze({
  minBoundaryOverlapRatio: 0.5,
  ambiguityMargin: 0.1,
  pointContainmentToleranceMm: 1e-4,
  maxCandidates: 5,
});

export interface RegionRematchOptions {
  readonly minBoundaryOverlapRatio?: number;
  readonly ambiguityMargin?: number;
  readonly pointContainmentToleranceMm?: number;
  readonly maxCandidates?: number;
  readonly segmentLineageMap?: SegmentLineageMap;
  readonly lineageTracker?: SketchIdLineageTracker;
  /** Optional previous region area (mm²) for measuring `areaDeltaRatio` telemetry. */
  readonly previousAreaMm2?: number;
  /**
   * Whether a `seedPoint` lying exactly on a candidate boundary counts as contained.
   * Defaults to `false` so a seed sitting on a shared divider edge cannot arbitrarily claim a sibling.
   */
  readonly allowBoundarySeed?: boolean;
}

export type RegionRematchStrategy =
  | 'exact-boundary'
  | 'lineage-exact'
  | 'seed-and-overlap'
  | 'needs-reselection';

export type RegionRematchStatus = 'matched' | 'needs-reselection';

export type RegionRematchDiagnosticCode =
  | 'MATCHED_EXACT_BOUNDARY'
  | 'MATCHED_LINEAGE_BOUNDARY'
  | 'MATCHED_SEED_AND_OVERLAP'
  | 'NO_CANDIDATE_REGIONS'
  | 'EMPTY_BOUNDARY_SIGNATURE'
  | 'SEED_OUTSIDE_ALL_REGIONS'
  | 'OVERLAP_BELOW_THRESHOLD'
  | 'AMBIGUOUS_CANDIDATES'
  | 'DUPLICATE_REGION_COLLISION';

export interface RegionRematchCandidateScore {
  readonly regionId: string;
  readonly seedLocation: 'in' | 'out' | 'boundary';
  readonly seedContained: boolean;
  readonly exactBoundaryMatch: boolean;
  readonly lineageExactMatch: boolean;
  readonly overlapRatio: number;
  readonly refBoundaryCoverage: number;
  readonly candidateBoundaryPurity: number;
  readonly matchedSignatureIds: readonly string[];
  readonly missingSignatureIds: readonly string[];
  readonly extraCandidateSegmentIds: readonly string[];
  readonly centroidDistanceMm: number;
  readonly areaMm2: number;
  readonly rankScore: number;
}

export interface RegionRematchTelemetry {
  readonly strategy: RegionRematchStrategy;
  readonly overlapRatio: number;
  readonly refBoundaryCoverage: number;
  readonly candidateBoundaryPurity: number;
  readonly seedContained: boolean;
  readonly seedLocation: 'in' | 'out' | 'boundary' | 'none';
  readonly margin: number;
  readonly candidateCount: number;
  readonly seedContainingCount: number;
  readonly thresholds: RegionRematchThresholds;
  readonly areaDeltaRatio: number | null;
}

export interface RegionRematchDiagnostic {
  readonly code: RegionRematchDiagnosticCode;
  readonly severity: 'info' | 'warning';
  readonly message: string;
  readonly intent: RegionIntent;
  readonly sketchId: string;
  readonly highlightCandidateRegionIds: readonly string[];
}

export interface RegionRematchResult {
  readonly status: RegionRematchStatus;
  readonly strategy: RegionRematchStrategy;
  readonly matchedRegionId: string | null;
  readonly matchedRegion: RegionRematchCandidateInput | null;
  readonly updatedRef: RegionRef;
  readonly candidates: readonly RegionRematchCandidateScore[];
  readonly telemetry: RegionRematchTelemetry;
  readonly diagnostic: RegionRematchDiagnostic;
}

export type FeatureRegionBindingStatus = 'valid' | 'needs-reselection';

export interface FeatureRegionRematchSummary {
  readonly featureId: string;
  readonly status: FeatureRegionBindingStatus;
  readonly valid: boolean;
  readonly results: readonly RegionRematchResult[];
  readonly includeRegionIds: readonly string[];
  readonly excludeRegionIds: readonly string[];
  readonly unresolvedRefs: readonly RegionRef[];
  readonly highlightCandidateRegionIds: readonly string[];
  readonly warnings: readonly RegionRematchDiagnostic[];
  readonly telemetry: {
    readonly totalRefs: number;
    readonly matchedCount: number;
    readonly exactMatchCount: number;
    readonly lineageExactCount: number;
    readonly seedOverlapCount: number;
    readonly needsReselectionCount: number;
    readonly minMatchedOverlapRatio: number | null;
    readonly minMatchedMargin: number | null;
  };
}

const EMPTY_STRING_ARRAY: readonly string[] = Object.freeze([]);
const EMPTY_CANDIDATES: readonly RegionRematchCandidateScore[] = Object.freeze([]);

// ---- Internal Pure Helpers (Top-Level, Zero Nested Named Closures) ------------------------------------

function rr_clampUnit(v: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function rr_positiveOr(v: number | undefined, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return fallback;
  return v;
}

function rr_resolveThresholds(options?: RegionRematchOptions): RegionRematchThresholds {
  return {
    minBoundaryOverlapRatio:
      options?.minBoundaryOverlapRatio !== undefined
        ? rr_clampUnit(options.minBoundaryOverlapRatio, DEFAULT_REGION_REMATCH_THRESHOLDS.minBoundaryOverlapRatio)
        : DEFAULT_REGION_REMATCH_THRESHOLDS.minBoundaryOverlapRatio,
    ambiguityMargin:
      options?.ambiguityMargin !== undefined
        ? rr_clampUnit(options.ambiguityMargin, DEFAULT_REGION_REMATCH_THRESHOLDS.ambiguityMargin)
        : DEFAULT_REGION_REMATCH_THRESHOLDS.ambiguityMargin,
    pointContainmentToleranceMm: rr_positiveOr(
      options?.pointContainmentToleranceMm,
      DEFAULT_REGION_REMATCH_THRESHOLDS.pointContainmentToleranceMm,
    ),
    maxCandidates:
      typeof options?.maxCandidates === 'number' && Number.isFinite(options.maxCandidates) && options.maxCandidates >= 0
        ? Math.floor(options.maxCandidates)
        : DEFAULT_REGION_REMATCH_THRESHOLDS.maxCandidates,
  };
}

function rr_mergeLineageMaps(
  mapA?: SegmentLineageMap,
  tracker?: SketchIdLineageTracker,
): Map<string, readonly string[]> {
  const merged = new Map<string, string[]>();
  const addEntry = (child: string, parents: string | readonly string[]): void => {
    const cleanChild = child.trim();
    if (!cleanChild) return;
    let list = merged.get(cleanChild);
    if (!list) {
      list = [];
      merged.set(cleanChild, list);
    }
    const items = typeof parents === 'string' ? [parents] : parents;
    for (let i = 0; i < items.length; i++) {
      const p = items[i].trim();
      if (p && p !== cleanChild && !list.includes(p)) {
        list.push(p);
      }
    }
  };
  if (tracker) {
    const keys = Object.keys(tracker.derivedFrom);
    for (let i = 0; i < keys.length; i++) {
      addEntry(keys[i], tracker.derivedFrom[keys[i]]);
    }
  }
  if (mapA) {
    const keys = Object.keys(mapA);
    for (let i = 0; i < keys.length; i++) {
      addEntry(keys[i], mapA[keys[i]]);
    }
  }
  return merged;
}

function rr_collectAncestors(id: string, lineage: Map<string, readonly string[]>): readonly string[] {
  const visited = new Set<string>([id]);
  const queue: string[] = [id];
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    const parents = lineage.get(current);
    if (!parents) continue;
    for (let i = 0; i < parents.length; i++) {
      const parent = parents[i];
      if (!visited.has(parent)) {
        visited.add(parent);
        queue.push(parent);
      }
    }
  }
  return queue;
}

function rr_locateSeed(
  seedPoint: P2,
  candidate: RegionRematchCandidateInput,
  tolMm: number,
): 'in' | 'out' | 'boundary' {
  if (candidate.curveRegion) {
    return locateInRegion(seedPoint, candidate.curveRegion, tolMm);
  }
  if (candidate.containsPoint) {
    return candidate.containsPoint(seedPoint, tolMm);
  }
  return 'out';
}

function rr_setsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function rr_candidateOuterSignature(candidate: RegionRematchCandidateInput): readonly string[] {
  if (candidate.outerSideTags && candidate.outerSideTags.length > 0) {
    const outerSig = normalizeBoundarySignature(candidate.outerSideTags);
    if (outerSig.length > 0) return outerSig;
  }
  if (candidate.curveRegion?.outer && candidate.curveRegion.outer.length > 0) {
    const tags: string[] = [];
    for (let i = 0; i < candidate.curveRegion.outer.length; i++) {
      const t = candidate.curveRegion.outer[i].tag;
      if (typeof t === 'string' && t.trim()) tags.push(t);
    }
    if (tags.length > 0) return normalizeBoundarySignature(tags);
  }
  return normalizeBoundarySignature(candidate.sourceEntityIds);
}

function rr_candidateHoleSignatures(candidate: RegionRematchCandidateInput): readonly (readonly string[])[] {
  if (candidate.holeSideTags && candidate.holeSideTags.length > 0) {
    const holes: (readonly string[])[] = [];
    for (let i = 0; i < candidate.holeSideTags.length; i++) {
      const sig = normalizeBoundarySignature(candidate.holeSideTags[i]);
      if (sig.length > 0) holes.push(sig);
    }
    return holes;
  }
  if (candidate.curveRegion?.holes && candidate.curveRegion.holes.length > 0) {
    const holes: (readonly string[])[] = [];
    for (let h = 0; h < candidate.curveRegion.holes.length; h++) {
      const loop = candidate.curveRegion.holes[h];
      const tags: string[] = [];
      for (let i = 0; i < loop.length; i++) {
        const t = loop[i].tag;
        if (typeof t === 'string' && t.trim()) tags.push(t);
      }
      const sig = normalizeBoundarySignature(tags);
      if (sig.length > 0) holes.push(sig);
    }
    return holes;
  }
  return [];
}

function rr_scoreCandidate(
  ref: RegionRef,
  refSignature: readonly string[],
  refSet: ReadonlySet<string>,
  refAncestorMap: ReadonlyMap<string, ReadonlySet<string>>,
  candidate: RegionRematchCandidateInput,
  lineage: Map<string, readonly string[]>,
  tolMm: number,
  allowBoundarySeed: boolean,
): RegionRematchCandidateScore {
  const candSignature = rr_candidateOuterSignature(candidate);
  const exactBoundaryMatch = refSignature.length > 0 && rr_setsEqual(refSignature, candSignature);

  const matchedRefTokens = new Set<string>();
  const extraCandidateSegments: string[] = [];

  for (let i = 0; i < candSignature.length; i++) {
    const candId = candSignature[i];
    if (refSet.has(candId)) {
      matchedRefTokens.add(candId);
      continue;
    }
    const candAncestors = rr_collectAncestors(candId, lineage);
    let matchedViaAncestor = false;
    for (let j = 1; j < candAncestors.length; j++) {
      const anc = candAncestors[j];
      if (refSet.has(anc)) {
        matchedRefTokens.add(anc);
        matchedViaAncestor = true;
      }
    }
    if (matchedViaAncestor) continue;

    // Symmetric check: if a reference segment was itself derived from `candId` (e.g. unsplit/merge back).
    let matchedViaRefAncestor = false;
    for (let r = 0; r < refSignature.length; r++) {
      const refId = refSignature[r];
      const refAnc = refAncestorMap.get(refId);
      if (refAnc && refAnc.has(candId)) {
        matchedRefTokens.add(refId);
        matchedViaRefAncestor = true;
      }
    }
    if (!matchedViaRefAncestor) {
      extraCandidateSegments.push(candId);
    }
  }

  const missingSignatureIds: string[] = [];
  for (let i = 0; i < refSignature.length; i++) {
    if (!matchedRefTokens.has(refSignature[i])) {
      missingSignatureIds.push(refSignature[i]);
    }
  }

  const matchedSignatureIds = Array.from(matchedRefTokens).sort();
  const lineageExactMatch =
    refSignature.length > 0 &&
    candSignature.length > 0 &&
    missingSignatureIds.length === 0 &&
    extraCandidateSegments.length === 0;

  const unionCount = refSignature.length + extraCandidateSegments.length;
  const overlapRatio = unionCount > 0 ? matchedSignatureIds.length / unionCount : 0;
  const refBoundaryCoverage = refSignature.length > 0 ? matchedSignatureIds.length / refSignature.length : 0;
  const projectedCandCount = matchedSignatureIds.length + extraCandidateSegments.length;
  const candidateBoundaryPurity = projectedCandCount > 0 ? matchedSignatureIds.length / projectedCandCount : 0;

  const seedLocation = rr_locateSeed(ref.seedPoint, candidate, tolMm);
  const seedContained = seedLocation === 'in' || (allowBoundarySeed && seedLocation === 'boundary');
  const centroidDistanceMm = Math.hypot(
    candidate.centroid[0] - ref.seedPoint[0],
    candidate.centroid[1] - ref.seedPoint[1],
  );

  // Composite rank for candidate ordering (UI highlighting on needs-reselection + deterministic tie-break).
  const distanceFactor = 1 / (1 + centroidDistanceMm);
  const rankScore =
    (exactBoundaryMatch ? 4 : lineageExactMatch ? 3 : 0) +
    (seedContained ? 2 : 0) +
    overlapRatio +
    0.05 * distanceFactor;

  return {
    regionId: candidate.id,
    seedLocation,
    seedContained,
    exactBoundaryMatch,
    lineageExactMatch,
    overlapRatio,
    refBoundaryCoverage,
    candidateBoundaryPurity,
    matchedSignatureIds,
    missingSignatureIds,
    extraCandidateSegmentIds: extraCandidateSegments,
    centroidDistanceMm,
    areaMm2: candidate.area,
    rankScore,
  };
}

function rr_compareCandidateScores(a: RegionRematchCandidateScore, b: RegionRematchCandidateScore): number {
  if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
  if (b.overlapRatio !== a.overlapRatio) return b.overlapRatio - a.overlapRatio;
  if (a.centroidDistanceMm !== b.centroidDistanceMm) return a.centroidDistanceMm - b.centroidDistanceMm;
  return a.regionId.localeCompare(b.regionId);
}

function rr_areaDeltaRatio(previousAreaMm2: number | undefined, matchedAreaMm2: number | null): number | null {
  if (
    typeof previousAreaMm2 !== 'number' ||
    !Number.isFinite(previousAreaMm2) ||
    previousAreaMm2 <= 0 ||
    matchedAreaMm2 === null ||
    !Number.isFinite(matchedAreaMm2)
  ) {
    return null;
  }
  return Math.abs(matchedAreaMm2 - previousAreaMm2) / previousAreaMm2;
}

// ---- Public Lineage & Signature Helpers ---------------------------------------------------------------

/** Normalize a boundary segment ID list into a sorted, deduplicated canonical signature. */
export function normalizeBoundarySignature(segmentIds: readonly string[]): readonly string[] {
  const unique = new Set<string>();
  for (let i = 0; i < segmentIds.length; i++) {
    const trimmed = segmentIds[i]?.trim();
    if (trimmed) unique.add(trimmed);
  }
  if (unique.size === 0) return EMPTY_STRING_ARRAY;
  return Array.from(unique).sort();
}

/** Create an append-only persistent ID lineage tracker (retired IDs are never reused). */
export function createSegmentLineageTracker(
  initial?: Partial<SketchIdLineageTracker>,
): SketchIdLineageTracker {
  const derivedFrom: Record<string, readonly string[]> = {};
  if (initial?.derivedFrom) {
    const keys = Object.keys(initial.derivedFrom);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i].trim();
      if (k) derivedFrom[k] = normalizeBoundarySignature(initial.derivedFrom[keys[i]]);
    }
  }
  return {
    retiredVertexIds: normalizeBoundarySignature(initial?.retiredVertexIds ?? EMPTY_STRING_ARRAY),
    retiredSegmentIds: normalizeBoundarySignature(initial?.retiredSegmentIds ?? EMPTY_STRING_ARRAY),
    derivedFrom,
  };
}

/**
 * Record a segment split in the lineage tracker:
 * - Retires `parentSegmentId` permanently so it is never reused.
 * - Records `derivedFrom[childId] = [parentSegmentId]` for each split child segment.
 * - Rejects reusing any already-retired segment ID as a new child ID.
 */
export function recordSegmentSplit(
  tracker: SketchIdLineageTracker,
  parentSegmentId: string,
  childSegmentIds: readonly string[],
): SketchIdLineageTracker {
  const parent = parentSegmentId.trim();
  if (!parent) {
    throw new Error('recordSegmentSplit requires a non-empty parentSegmentId');
  }
  const retiredSet = new Set<string>(tracker.retiredSegmentIds);
  const children = normalizeBoundarySignature(childSegmentIds);
  if (children.length === 0) {
    throw new Error(`recordSegmentSplit(${parent}) requires at least one child segment ID`);
  }
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child === parent) {
      throw new Error(`Segment split child ID "${child}" must not reuse parent ID "${parent}"`);
    }
    if (retiredSet.has(child)) {
      throw new Error(`Segment split child ID "${child}" reuses a permanently retired segment ID`);
    }
  }
  retiredSet.add(parent);
  const nextDerived: Record<string, readonly string[]> = { ...tracker.derivedFrom };
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const existing = nextDerived[child] ?? EMPTY_STRING_ARRAY;
    nextDerived[child] = normalizeBoundarySignature([...existing, parent]);
  }
  return {
    retiredVertexIds: tracker.retiredVertexIds,
    retiredSegmentIds: Array.from(retiredSet).sort(),
    derivedFrom: nextDerived,
  };
}

/** Permanently retire deleted vertex/segment IDs so future edits never alias old topology. */
export function recordEntityRetirement(
  tracker: SketchIdLineageTracker,
  retired: { readonly vertexIds?: readonly string[]; readonly segmentIds?: readonly string[] },
): SketchIdLineageTracker {
  return {
    retiredVertexIds: normalizeBoundarySignature([
      ...tracker.retiredVertexIds,
      ...(retired.vertexIds ?? EMPTY_STRING_ARRAY),
    ]),
    retiredSegmentIds: normalizeBoundarySignature([
      ...tracker.retiredSegmentIds,
      ...(retired.segmentIds ?? EMPTY_STRING_ARRAY),
    ]),
    derivedFrom: tracker.derivedFrom,
  };
}

/** Check whether a vertex or segment ID has been permanently retired and must not be reused. */
export function isEntityIdRetired(
  tracker: SketchIdLineageTracker,
  kind: 'vertex' | 'segment',
  id: string,
): boolean {
  const target = id.trim();
  if (!target) return false;
  const list = kind === 'vertex' ? tracker.retiredVertexIds : tracker.retiredSegmentIds;
  return list.includes(target);
}

/** Resolve `[segmentId, ...transitiveAncestors]` through a `SegmentLineageMap` (cycle-safe). */
export function resolveSegmentAncestors(
  segmentId: string,
  lineage?: SegmentLineageMap,
): readonly string[] {
  const clean = segmentId.trim();
  if (!clean) return EMPTY_STRING_ARRAY;
  return rr_collectAncestors(clean, rr_mergeLineageMaps(lineage));
}

// ---- First-Class RegionRef Builders -------------------------------------------------------------------

/** Create a first-class persistent `RegionRef` from an extracted sketch region. */
export function createRegionRefFromRegion(
  sketchId: string,
  region: RegionRematchCandidateInput,
  options?: {
    readonly intent?: RegionIntent;
    readonly seedPoint?: P2;
    readonly label?: string;
  },
): RegionRef {
  const seed = options?.seedPoint ?? region.interiorPoint;
  const outerBoundarySignature = rr_candidateOuterSignature(region);
  const holeBoundarySignatures = rr_candidateHoleSignatures(region);
  return {
    sketchId,
    regionId: region.id,
    seedPoint: [seed[0], seed[1]],
    boundarySignature: normalizeBoundarySignature(region.sourceEntityIds),
    outerBoundarySignature,
    ...(holeBoundarySignatures.length > 0 ? { holeBoundarySignatures } : {}),
    intent: options?.intent ?? 'include',
    ...(options?.label !== undefined ? { label: options.label } : {}),
  };
}

/** Convert a `#3556` migrated `SketchGraphRegionRef` into a first-class `#3554` `RegionRef`. */
export function regionRefFromSketchGraphRegionRef(
  sketchId: string,
  migratedRef: SketchGraphRegionRef,
  label?: string,
): RegionRef {
  return {
    sketchId,
    regionId: migratedRef.id,
    seedPoint: [migratedRef.seedPoint[0], migratedRef.seedPoint[1]],
    boundarySignature: normalizeBoundarySignature(migratedRef.boundarySegmentIds),
    intent: migratedRef.intent,
    ...(label !== undefined ? { label } : {}),
  };
}

// ---- Core 3-Tier Region Rematching Engine -------------------------------------------------------------

/**
 * Rematch a persistent `RegionRef` against newly extracted sketch regions using strict 3-tier logic:
 *   1. Exact or `derivedFrom` lineage-exact boundary signature match (`exact-boundary` / `lineage-exact`).
 *   2. Exact analytic `seedPoint` containment + highest boundary overlap ratio `>= minBoundaryOverlapRatio`
 *      with clear runner-up margin `>= ambiguityMargin` (`seed-and-overlap`).
 *   3. Degrade cleanly to `needs-reselection` with ranked candidate IDs — NEVER silently substitute!
 */
export function rematchRegionRef(
  ref: RegionRef,
  candidates: readonly RegionRematchCandidateInput[],
  options?: RegionRematchOptions,
): RegionRematchResult {
  const thresholds = rr_resolveThresholds(options);
  const allowBoundarySeed = options?.allowBoundarySeed === true;
  const refSignature = normalizeBoundarySignature(
    ref.outerBoundarySignature && ref.outerBoundarySignature.length > 0
      ? ref.outerBoundarySignature
      : ref.boundarySignature,
  );

  if (candidates.length === 0) {
    return {
      status: 'needs-reselection',
      strategy: 'needs-reselection',
      matchedRegionId: null,
      matchedRegion: null,
      updatedRef: ref,
      candidates: EMPTY_CANDIDATES,
      telemetry: {
        strategy: 'needs-reselection',
        overlapRatio: 0,
        refBoundaryCoverage: 0,
        candidateBoundaryPurity: 0,
        seedContained: false,
        seedLocation: 'none',
        margin: 0,
        candidateCount: 0,
        seedContainingCount: 0,
        thresholds,
        areaDeltaRatio: null,
      },
      diagnostic: {
        code: 'NO_CANDIDATE_REGIONS',
        severity: 'warning',
        message: `Sketch "${ref.sketchId}" has no closed regions for ${ref.intent} region selection; explicit re-selection required.`,
        intent: ref.intent,
        sketchId: ref.sketchId,
        highlightCandidateRegionIds: EMPTY_STRING_ARRAY,
      },
    };
  }

  if (refSignature.length === 0) {
    return {
      status: 'needs-reselection',
      strategy: 'needs-reselection',
      matchedRegionId: null,
      matchedRegion: null,
      updatedRef: ref,
      candidates: EMPTY_CANDIDATES,
      telemetry: {
        strategy: 'needs-reselection',
        overlapRatio: 0,
        refBoundaryCoverage: 0,
        candidateBoundaryPurity: 0,
        seedContained: false,
        seedLocation: 'none',
        margin: 0,
        candidateCount: candidates.length,
        seedContainingCount: 0,
        thresholds,
        areaDeltaRatio: null,
      },
      diagnostic: {
        code: 'EMPTY_BOUNDARY_SIGNATURE',
        severity: 'warning',
        message: `RegionRef on sketch "${ref.sketchId}" has an empty boundarySignature; refusing silent substitution.`,
        intent: ref.intent,
        sketchId: ref.sketchId,
        highlightCandidateRegionIds: candidates.slice(0, thresholds.maxCandidates).map(c => c.id),
      },
    };
  }

  const lineage = rr_mergeLineageMaps(options?.segmentLineageMap, options?.lineageTracker);
  const refSet = new Set<string>(refSignature);
  const refAncestorMap = new Map<string, ReadonlySet<string>>();
  for (let i = 0; i < refSignature.length; i++) {
    refAncestorMap.set(refSignature[i], new Set<string>(rr_collectAncestors(refSignature[i], lineage)));
  }

  const candidateById = new Map<string, RegionRematchCandidateInput>();
  const scored: RegionRematchCandidateScore[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    candidateById.set(candidate.id, candidate);
    scored.push(
      rr_scoreCandidate(
        ref,
        refSignature,
        refSet,
        refAncestorMap,
        candidate,
        lineage,
        thresholds.pointContainmentToleranceMm,
        allowBoundarySeed,
      ),
    );
  }
  scored.sort(rr_compareCandidateScores);

  const topCandidates = scored.slice(0, thresholds.maxCandidates);
  const seedContaining = scored.filter(c => c.seedContained);

  // ---- Tier 1a: Exact Boundary Signature Match --------------------------------------------------------
  const exactMatches = scored.filter(c => c.exactBoundaryMatch);
  let tier1Winner: RegionRematchCandidateScore | null = null;
  let tier1Strategy: 'exact-boundary' | 'lineage-exact' | null = null;

  if (exactMatches.length === 1) {
    tier1Winner = exactMatches[0];
    tier1Strategy = 'exact-boundary';
  } else if (exactMatches.length > 1) {
    const seedExact = exactMatches.filter(c => c.seedContained);
    if (seedExact.length === 1) {
      tier1Winner = seedExact[0];
      tier1Strategy = 'exact-boundary';
    }
  }

  // ---- Tier 1b: Lineage-Exact Boundary Signature Match (split edges via derivedFrom) ------------------
  const lineageMatches = exactMatches.length === 0 ? scored.filter(c => c.lineageExactMatch) : [];
  if (!tier1Winner && exactMatches.length === 0) {
    if (lineageMatches.length === 1) {
      tier1Winner = lineageMatches[0];
      tier1Strategy = 'lineage-exact';
    } else if (lineageMatches.length > 1) {
      const seedLineage = lineageMatches.filter(c => c.seedContained);
      if (seedLineage.length === 1) {
        tier1Winner = seedLineage[0];
        tier1Strategy = 'lineage-exact';
      }
    }
  }

  if (tier1Winner && tier1Strategy) {
    const matched = candidateById.get(tier1Winner.regionId)!;
    const runnerUpOverlap = scored.length > 1 ? scored[1].overlapRatio : 0;
    const margin = Math.max(0, tier1Winner.overlapRatio - runnerUpOverlap);
    const matchedOuter = rr_candidateOuterSignature(matched);
    const matchedHoles = rr_candidateHoleSignatures(matched);
    const updatedRef: RegionRef = {
      ...ref,
      regionId: matched.id,
      boundarySignature: normalizeBoundarySignature(matched.sourceEntityIds),
      outerBoundarySignature: matchedOuter,
      ...(matchedHoles.length > 0 ? { holeBoundarySignatures: matchedHoles } : {}),
      seedPoint: tier1Winner.seedContained ? ref.seedPoint : [matched.interiorPoint[0], matched.interiorPoint[1]],
    };
    return {
      status: 'matched',
      strategy: tier1Strategy,
      matchedRegionId: matched.id,
      matchedRegion: matched,
      updatedRef,
      candidates: topCandidates,
      telemetry: {
        strategy: tier1Strategy,
        overlapRatio: tier1Winner.overlapRatio,
        refBoundaryCoverage: tier1Winner.refBoundaryCoverage,
        candidateBoundaryPurity: tier1Winner.candidateBoundaryPurity,
        seedContained: tier1Winner.seedContained,
        seedLocation: tier1Winner.seedLocation,
        margin,
        candidateCount: candidates.length,
        seedContainingCount: seedContaining.length,
        thresholds,
        areaDeltaRatio: rr_areaDeltaRatio(options?.previousAreaMm2, matched.area),
      },
      diagnostic: {
        code: tier1Strategy === 'exact-boundary' ? 'MATCHED_EXACT_BOUNDARY' : 'MATCHED_LINEAGE_BOUNDARY',
        severity: 'info',
        message:
          tier1Strategy === 'exact-boundary'
            ? `Rematched ${ref.intent} region "${matched.id}" via exact boundary signature.`
            : `Rematched ${ref.intent} region "${matched.id}" via derivedFrom split-segment lineage.`,
        intent: ref.intent,
        sketchId: ref.sketchId,
        highlightCandidateRegionIds: [matched.id],
      },
    };
  }

  // ---- Tier 2: SeedPoint Containment + Max Boundary Overlap Above Threshold & Ambiguity Margin --------
  if (seedContaining.length > 0) {
    const bySeedOverlap = [...seedContaining].sort((a, b) => {
      if (b.overlapRatio !== a.overlapRatio) return b.overlapRatio - a.overlapRatio;
      if (b.refBoundaryCoverage !== a.refBoundaryCoverage) return b.refBoundaryCoverage - a.refBoundaryCoverage;
      if (a.centroidDistanceMm !== b.centroidDistanceMm) return a.centroidDistanceMm - b.centroidDistanceMm;
      return a.regionId.localeCompare(b.regionId);
    });
    const best = bySeedOverlap[0];
    const runnerUp = bySeedOverlap.length > 1 ? bySeedOverlap[1] : null;
    const margin = runnerUp ? best.overlapRatio - runnerUp.overlapRatio : best.overlapRatio;

    const passesOverlap = best.overlapRatio >= thresholds.minBoundaryOverlapRatio;
    const passesMargin = runnerUp === null ? best.overlapRatio >= thresholds.minBoundaryOverlapRatio : margin >= thresholds.ambiguityMargin;

    if (passesOverlap && passesMargin) {
      const matched = candidateById.get(best.regionId)!;
      const matchedOuter = rr_candidateOuterSignature(matched);
      const matchedHoles = rr_candidateHoleSignatures(matched);
      const updatedRef: RegionRef = {
        ...ref,
        regionId: matched.id,
        boundarySignature: normalizeBoundarySignature(matched.sourceEntityIds),
        outerBoundarySignature: matchedOuter,
        ...(matchedHoles.length > 0 ? { holeBoundarySignatures: matchedHoles } : {}),
      };
      return {
        status: 'matched',
        strategy: 'seed-and-overlap',
        matchedRegionId: matched.id,
        matchedRegion: matched,
        updatedRef,
        candidates: topCandidates,
        telemetry: {
          strategy: 'seed-and-overlap',
          overlapRatio: best.overlapRatio,
          refBoundaryCoverage: best.refBoundaryCoverage,
          candidateBoundaryPurity: best.candidateBoundaryPurity,
          seedContained: true,
          seedLocation: best.seedLocation,
          margin,
          candidateCount: candidates.length,
          seedContainingCount: seedContaining.length,
          thresholds,
          areaDeltaRatio: rr_areaDeltaRatio(options?.previousAreaMm2, matched.area),
        },
        diagnostic: {
          code: 'MATCHED_SEED_AND_OVERLAP',
          severity: 'info',
          message: `Rematched ${ref.intent} region "${matched.id}" via seedPoint containment + boundary overlap (${(best.overlapRatio * 100).toFixed(1)}%).`,
          intent: ref.intent,
          sketchId: ref.sketchId,
          highlightCandidateRegionIds: [matched.id],
        },
      };
    }

    const failCode: RegionRematchDiagnosticCode = !passesOverlap ? 'OVERLAP_BELOW_THRESHOLD' : 'AMBIGUOUS_CANDIDATES';
    const highlightIds = topCandidates.map(c => c.regionId);
    return {
      status: 'needs-reselection',
      strategy: 'needs-reselection',
      matchedRegionId: null,
      matchedRegion: null,
      updatedRef: ref,
      candidates: topCandidates,
      telemetry: {
        strategy: 'needs-reselection',
        overlapRatio: best.overlapRatio,
        refBoundaryCoverage: best.refBoundaryCoverage,
        candidateBoundaryPurity: best.candidateBoundaryPurity,
        seedContained: true,
        seedLocation: best.seedLocation,
        margin,
        candidateCount: candidates.length,
        seedContainingCount: seedContaining.length,
        thresholds,
        areaDeltaRatio: null,
      },
      diagnostic: {
        code: failCode,
        severity: 'warning',
        message:
          failCode === 'OVERLAP_BELOW_THRESHOLD'
            ? `Region rematch failed (${ref.intent}): seed-containing candidate "${best.regionId}" overlap ${(best.overlapRatio * 100).toFixed(1)}% is below threshold ${(thresholds.minBoundaryOverlapRatio * 100).toFixed(1)}%; refusing silent substitution.`
            : `Region rematch ambiguous (${ref.intent}): competing seed-containing candidates within margin ${(margin * 100).toFixed(1)}% (< ${(thresholds.ambiguityMargin * 100).toFixed(1)}%); explicit re-selection required.`,
        intent: ref.intent,
        sketchId: ref.sketchId,
        highlightCandidateRegionIds: highlightIds,
      },
    };
  }

  // ---- Tier 3: Seed Outside All Candidates (e.g. Region Deleted or Opened) -> NEVER Substitute! -------
  const topScored = topCandidates[0] ?? null;
  const highlightIds = topCandidates.map(c => c.regionId);
  const runnerUpOverlap = topCandidates.length > 1 ? topCandidates[1].overlapRatio : 0;
  return {
    status: 'needs-reselection',
    strategy: 'needs-reselection',
    matchedRegionId: null,
    matchedRegion: null,
    updatedRef: ref,
    candidates: topCandidates,
    telemetry: {
      strategy: 'needs-reselection',
      overlapRatio: topScored?.overlapRatio ?? 0,
      refBoundaryCoverage: topScored?.refBoundaryCoverage ?? 0,
      candidateBoundaryPurity: topScored?.candidateBoundaryPurity ?? 0,
      seedContained: false,
      seedLocation: topScored?.seedLocation ?? 'out',
      margin: topScored ? Math.max(0, topScored.overlapRatio - runnerUpOverlap) : 0,
      candidateCount: candidates.length,
      seedContainingCount: 0,
      thresholds,
      areaDeltaRatio: null,
    },
    diagnostic: {
      code: exactMatches.length > 1 || lineageMatches.length > 1 ? 'AMBIGUOUS_CANDIDATES' : 'SEED_OUTSIDE_ALL_REGIONS',
      severity: 'warning',
      message:
        exactMatches.length > 1 || lineageMatches.length > 1
          ? `Ambiguous ${ref.intent} region rematch on sketch "${ref.sketchId}": multiple candidates tie on boundary signature and none uniquely contains seedPoint; explicit re-selection required.`
          : `Original ${ref.intent} region on sketch "${ref.sketchId}" no longer matches (seedPoint outside all ${candidates.length} extracted regions); degraded to needs-reselection with ${highlightIds.length} highlighted candidate(s) and zero silent substitution.`,
      intent: ref.intent,
      sketchId: ref.sketchId,
      highlightCandidateRegionIds: highlightIds,
    },
  };
}

// ---- Batch Feature-Level RegionRef Rematching (Include + Exclude) -------------------------------------

/**
 * Rematch all `RegionRef`s owned by a downstream feature (e.g. Extrude with `include` boss regions
 * and `exclude` hole regions). If any ref fails to rematch — or if two distinct refs collide on the
 * same extracted region — the feature degrades cleanly to `needs-reselection` with zero silent
 * substitution.
 */
export function rematchFeatureRegionRefs(
  featureId: string,
  refs: readonly RegionRef[],
  candidates: readonly RegionRematchCandidateInput[],
  options?: RegionRematchOptions,
): FeatureRegionRematchSummary {
  const rawResults: RegionRematchResult[] = [];
  for (let i = 0; i < refs.length; i++) {
    rawResults.push(rematchRegionRef(refs[i], candidates, options));
  }

  // Guard against two distinct RegionRefs collapsing onto the exact same candidate region ID.
  const ownersByRegionId = new Map<string, number[]>();
  for (let i = 0; i < rawResults.length; i++) {
    const id = rawResults[i].matchedRegionId;
    if (!id) continue;
    let owners = ownersByRegionId.get(id);
    if (!owners) {
      owners = [];
      ownersByRegionId.set(id, owners);
    }
    owners.push(i);
  }

  const results: RegionRematchResult[] = [...rawResults];
  for (const [regionId, indices] of ownersByRegionId.entries()) {
    if (indices.length <= 1) continue;
    for (let k = 0; k < indices.length; k++) {
      const idx = indices[k];
      const prev = results[idx];
      const ref = refs[idx];
      const highlightIds = prev.candidates.map(c => c.regionId);
      results[idx] = {
        status: 'needs-reselection',
        strategy: 'needs-reselection',
        matchedRegionId: null,
        matchedRegion: null,
        updatedRef: ref,
        candidates: prev.candidates,
        telemetry: {
          ...prev.telemetry,
          strategy: 'needs-reselection',
        },
        diagnostic: {
          code: 'DUPLICATE_REGION_COLLISION',
          severity: 'warning',
          message: `Feature "${featureId}" has ${indices.length} distinct RegionRefs colliding on candidate "${regionId}"; degraded to needs-reselection to prevent silent region conflation.`,
          intent: ref.intent,
          sketchId: ref.sketchId,
          highlightCandidateRegionIds: highlightIds,
        },
      };
    }
  }

  const includeRegionIds: string[] = [];
  const excludeRegionIds: string[] = [];
  const unresolvedRefs: RegionRef[] = [];
  const highlightSet = new Set<string>();
  const warnings: RegionRematchDiagnostic[] = [];

  let exactMatchCount = 0;
  let lineageExactCount = 0;
  let seedOverlapCount = 0;
  let needsReselectionCount = 0;
  let minMatchedOverlapRatio: number | null = null;
  let minMatchedMargin: number | null = null;

  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const ref = refs[i];
    if (r.status === 'matched' && r.matchedRegionId) {
      if (ref.intent === 'exclude') {
        excludeRegionIds.push(r.matchedRegionId);
      } else {
        includeRegionIds.push(r.matchedRegionId);
      }
      if (r.strategy === 'exact-boundary') exactMatchCount += 1;
      else if (r.strategy === 'lineage-exact') lineageExactCount += 1;
      else if (r.strategy === 'seed-and-overlap') seedOverlapCount += 1;
      minMatchedOverlapRatio =
        minMatchedOverlapRatio === null
          ? r.telemetry.overlapRatio
          : Math.min(minMatchedOverlapRatio, r.telemetry.overlapRatio);
      minMatchedMargin =
        minMatchedMargin === null
          ? r.telemetry.margin
          : Math.min(minMatchedMargin, r.telemetry.margin);
    } else {
      needsReselectionCount += 1;
      unresolvedRefs.push(ref);
      warnings.push(r.diagnostic);
      for (let h = 0; h < r.diagnostic.highlightCandidateRegionIds.length; h++) {
        highlightSet.add(r.diagnostic.highlightCandidateRegionIds[h]);
      }
    }
  }

  const valid = needsReselectionCount === 0 && refs.length > 0;
  return {
    featureId,
    status: valid ? 'valid' : 'needs-reselection',
    valid,
    results,
    includeRegionIds,
    excludeRegionIds,
    unresolvedRefs,
    highlightCandidateRegionIds: Array.from(highlightSet),
    warnings,
    telemetry: {
      totalRefs: refs.length,
      matchedCount: results.length - needsReselectionCount,
      exactMatchCount,
      lineageExactCount,
      seedOverlapCount,
      needsReselectionCount,
      minMatchedOverlapRatio,
      minMatchedMargin,
    },
  };
}

/**
 * Convenience entry point: extracts exact analytic regions from a live `SketchGraphState` via
 * `detectVectorNetworkRegions` and rematches all feature `RegionRef`s in one call.
 */
export function rematchSketchGraphFeatureRefs(
  featureId: string,
  refs: readonly RegionRef[],
  graph: SketchGraphState,
  options?: RegionRematchOptions & { readonly regionTolerance?: number },
): {
  readonly regions: readonly DetectedSketchRegion[];
  readonly summary: FeatureRegionRematchSummary;
} {
  const regions = detectVectorNetworkRegions(
    { vertices: graph.vertices, edges: graph.edges },
    options?.regionTolerance,
  );
  const summary = rematchFeatureRegionRefs(featureId, refs, regions, options);
  return { regions, summary };
}
