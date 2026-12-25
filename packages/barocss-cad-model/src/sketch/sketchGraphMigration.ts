/**
 * #3556: Lossless Legacy Loop Sketch → Sketch Graph Migration with Automatic Area & Extrude
 * Volume Equivalence Verification, Schema Versioning (`schemaVersion: 2`), Coexistence Reader,
 * and Bit-Exact Original Snapshot Revert.
 *
 * Pure, framework-free analytic geometry in `@barocss/cad-model`:
 * - Zero polyline approximation for circular arcs, circles, slots, or cubic Béziers.
 * - Treats 2-vertex curved loops (e.g. half-moons, split circles) as valid closed regions.
 * - Maps outer loops to `regionRef.intent = 'include'` and nested hole loops to `intent = 'exclude'`.
 * - Remaps existing constraints & driving dimensions via `entityIdMap` without silent loss.
 * - Verifies exact pre-vs-post region area & extruded B-Rep solid volume within `maxRelError`
 *   (default `1e-4`); aborts cleanly with structured `diagnostic` on any mismatch.
 * - Preserves `legacySnapshot` so `revertSketchGraphMigration()` restores the bit-exact original.
 */
import {
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  locateInRegion,
  prismaticFromProfile,
  regionMoments,
  type CurveRegion2,
  type ProfileSegmentInput,
} from '@barocss/cad';
import type { LoopSegment as DocLoopSegment } from '../doc/nodeTypes';
import {
  curveRegionsToSketchNode,
  detectCurveRegions,
  sketchShapesToCurveSegments,
  type DetectedSketchRegion,
} from './autoRegions';
import { wellFormedBezier, wellFormedBezierSegment } from './bezier';
import { derivedPatternCircles } from './linearPattern';
import { slotSegments, type P2 } from './profile';
import {
  applySketchGraphOps,
  createSketchGraph,
  type SketchGraphConstraint,
  type SketchGraphState,
} from './sketchGraphOps';
import type { SketchShape } from './types';
import {
  detectVectorNetworkRegions,
  evaluateSketchBoolean2D,
  type VectorNetworkEdge,
  type VectorNetworkRegionBinding,
  type VectorNetworkVertex,
} from './vectorNetwork';

// ---- Schema Constants & Public Types ------------------------------------------------------------------

export const SKETCH_SCHEMA_VERSION_LEGACY = 1 as const;
export const SKETCH_SCHEMA_VERSION_GRAPH = 2 as const;

export type SketchSchemaVersion = typeof SKETCH_SCHEMA_VERSION_LEGACY | typeof SKETCH_SCHEMA_VERSION_GRAPH;

export type RegionIntent = 'include' | 'exclude';

export interface SketchGraphRegionRef {
  readonly id: string;
  readonly seedPoint: P2;
  readonly boundarySegmentIds: readonly string[];
  readonly intent: RegionIntent;
  readonly areaMm2: number;
  readonly sourceShapeIndex: number;
}

export interface LegacySketchDocument {
  readonly schemaVersion?: typeof SKETCH_SCHEMA_VERSION_LEGACY;
  readonly shapes: readonly SketchShape[];
  readonly selectedRegionIds?: readonly string[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export type LegacySketchInput = SketchShape | readonly SketchShape[] | LegacySketchDocument;

export interface LegacySketchSnapshot {
  readonly schemaVersion: typeof SKETCH_SCHEMA_VERSION_LEGACY;
  readonly shapes: readonly SketchShape[];
  readonly selectedRegionIds?: readonly string[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface SketchMigrationEntityIdMap {
  /** Legacy `"shapeIndex:pointIndex"` -> migrated graph vertex ID. */
  readonly vertices: Readonly<Record<string, string>>;
  /** Legacy `"shapeIndex:segIndex"` (and legacy side ID if present) -> migrated graph segment ID. */
  readonly segments: Readonly<Record<string, string>>;
  /** Legacy constraint/dimension key -> migrated graph constraint ID. */
  readonly constraints: Readonly<Record<string, string>>;
  /** Legacy region/loop key -> migrated graph region ID. */
  readonly regions: Readonly<Record<string, string>>;
}

export interface SketchMigrationVerificationReport {
  readonly passed: boolean;
  readonly depthMm: number;
  readonly maxRelError: number;
  readonly hasClosedGeometry: boolean;
  readonly beforeRegionCount: number;
  readonly afterRegionCount: number;
  readonly beforeAreaMm2: number;
  readonly afterAreaMm2: number;
  readonly areaRelError: number;
  readonly beforeVolumeMm3: number;
  readonly afterVolumeMm3: number;
  readonly volumeRelError: number;
  readonly extrudeValid: boolean;
  readonly solverConverged: boolean;
  readonly remappedConstraintCount: number;
  readonly skippedConstraintKeys: readonly string[];
  readonly warnings: readonly string[];
}

export type SketchMigrationErrorCode =
  | 'MIGRATION_AREA_MISMATCH'
  | 'MIGRATION_VOLUME_MISMATCH'
  | 'MIGRATION_EXTRUDE_INVALID'
  | 'MIGRATION_SOLVER_FAILED'
  | 'MIGRATION_INVALID_INPUT';

export interface SketchMigrationDiagnostic {
  readonly code: SketchMigrationErrorCode;
  readonly beforeAreaMm2: number;
  readonly afterAreaMm2: number;
  readonly areaRelError: number;
  readonly beforeVolumeMm3: number;
  readonly afterVolumeMm3: number;
  readonly volumeRelError: number;
  readonly tolerance: number;
  readonly message: string;
}

export interface MigratedSketchDocument {
  readonly schemaVersion: typeof SKETCH_SCHEMA_VERSION_GRAPH;
  readonly graph: SketchGraphState;
  readonly regionRefs: readonly SketchGraphRegionRef[];
  readonly entityIdMap: SketchMigrationEntityIdMap;
  readonly legacySnapshot: LegacySketchSnapshot;
  readonly verification: SketchMigrationVerificationReport;
}

export interface MigrateLegacySketchOptions {
  /** Vertex weld tolerance in mm (default: `1e-5`). */
  readonly weldToleranceMm?: number;
  /** Test extrude depth in mm used to verify 3D B-Rep solid volume equivalence (default: `10`). */
  readonly verifyExtrudeDepthMm?: number;
  /** Maximum allowed relative error for area and extrude volume verification (default: `1e-4`). */
  readonly maxRelError?: number;
  /** Skip 3D extrude verification when migrating pure open/construction sketches (default: `true`). */
  readonly allowOpenOnly?: boolean;
  /** Pin the first vertex of migrated closed primitives (`rectangle`, `polygon` without explicit fix) to anchor driving dimension edits (default: `true`). */
  readonly anchorPrimitives?: boolean;
  /** Optional hook executed on the converted graph right before verification (for audit/negative testing). */
  readonly beforeVerifyHook?: (graph: SketchGraphState) => SketchGraphState;
}

export interface MigrateLegacySketchResult {
  readonly ok: boolean;
  readonly migrated: MigratedSketchDocument | null;
  readonly report: SketchMigrationVerificationReport;
  readonly diagnostic: SketchMigrationDiagnostic | null;
}

export interface OpenSketchForEditingOptions {
  /** Automatically migrate `schemaVersion: 1` legacy sketches on open while keeping `legacySnapshot` (default: `true`). */
  readonly autoMigrateLegacy?: boolean;
  /** Feature flag: newly created sketches start directly in `schemaVersion: 2` graph format (default: `true`). */
  readonly newSketchesUseGraph?: boolean;
  /** Options forwarded to `migrateLegacySketchToGraph` when auto-migrating. */
  readonly migrationOptions?: MigrateLegacySketchOptions;
}

export type OpenedSketchForEditing =
  | {
      readonly mode: 'graph';
      readonly schemaVersion: typeof SKETCH_SCHEMA_VERSION_GRAPH;
      readonly document: MigratedSketchDocument;
      readonly autoMigrated: boolean;
      readonly canRevertToLegacy: boolean;
    }
  | {
      readonly mode: 'legacy';
      readonly schemaVersion: typeof SKETCH_SCHEMA_VERSION_LEGACY;
      readonly document: LegacySketchSnapshot;
      readonly autoMigrated: false;
      readonly canRevertToLegacy: false;
      readonly migrationDiagnostic?: SketchMigrationDiagnostic | null;
    };

// ---- Internal Helpers ---------------------------------------------------------------------------------

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type SketchGraphConstraintInput = DistributiveOmit<SketchGraphConstraint, 'id'>;

const GEOM_EPS = 1e-7;
const DEFAULT_WELD_MM = 1e-5;
const DEFAULT_VERIFY_DEPTH_MM = 10;
const DEFAULT_MAX_REL_ERROR = 1e-4;

function deepClone<T>(value: T): T {
  return structuredClone(value);
}

function isFinitePoint2(pt: readonly number[] | undefined): pt is P2 {
  return Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1]);
}

function validateLegacyShapeFinite(s: SketchShape, idx: number): string | null {
  if (!s || typeof s !== 'object') return `Shape #${idx} is invalid.`;
  switch (s.kind) {
    case 'rectangle':
      if (!isFinitePoint2(s.a) || !isFinitePoint2(s.b)) {
        return `Shape #${idx} (rectangle) contains non-finite coordinates.`;
      }
      return null;
    case 'circle':
      if (!isFinitePoint2(s.c) || !Number.isFinite(s.r)) {
        return `Shape #${idx} (circle) contains non-finite coordinates or radius.`;
      }
      return null;
    case 'slot':
      if (!isFinitePoint2(s.a) || !isFinitePoint2(s.b) || !Number.isFinite(s.r)) {
        return `Shape #${idx} (slot) contains non-finite coordinates or radius.`;
      }
      return null;
    case 'bezier':
      if (!Array.isArray(s.poles) || s.poles.some(p => !isFinitePoint2(p))) {
        return `Shape #${idx} (bezier) contains non-finite pole coordinates.`;
      }
      return null;
    case 'polygon':
      if (!Array.isArray(s.points) || s.points.some(p => !isFinitePoint2(p))) {
        return `Shape #${idx} (polygon) contains non-finite vertex coordinates.`;
      }
      if (s.bulges && s.bulges.some(b => !Number.isFinite(b))) {
        return `Shape #${idx} (polygon) contains non-finite bulge values.`;
      }
      if (s.beziers && s.beziers.some(bz => bz !== null && (!isFinitePoint2(bz.cp1) || !isFinitePoint2(bz.cp2)))) {
        return `Shape #${idx} (polygon) contains non-finite Bézier control points.`;
      }
      if (s.circles && s.circles.some(c => !isFinitePoint2(c.c) || !Number.isFinite(c.r))) {
        return `Shape #${idx} (polygon) contains an attached circle with non-finite coordinates or radius.`;
      }
      return null;
    default:
      return null;
  }
}

function normalizeLegacyInput(input: LegacySketchInput): LegacySketchSnapshot {
  if (Array.isArray(input)) {
    return {
      schemaVersion: SKETCH_SCHEMA_VERSION_LEGACY,
      shapes: deepClone(input),
    };
  }
  if (input && typeof input === 'object' && 'shapes' in input && Array.isArray((input as LegacySketchDocument).shapes)) {
    const doc = input as LegacySketchDocument;
    return {
      schemaVersion: SKETCH_SCHEMA_VERSION_LEGACY,
      shapes: deepClone(doc.shapes),
      ...(doc.selectedRegionIds ? { selectedRegionIds: [...doc.selectedRegionIds] } : {}),
      ...(doc.metadata ? { metadata: deepClone(doc.metadata) } : {}),
    };
  }
  return {
    schemaVersion: SKETCH_SCHEMA_VERSION_LEGACY,
    shapes: deepClone([input as SketchShape]),
  };
}

function findOrCreateVertex(
  vertices: VectorNetworkVertex[],
  pt: P2,
  weldTol: number,
): string {
  const tolSq = weldTol * weldTol;
  for (let i = 0; i < vertices.length; i++) {
    const v = vertices[i];
    const dx = v.x - pt[0], dy = v.y - pt[1];
    if (dx * dx + dy * dy <= tolSq) return v.id;
  }
  const id = `v${vertices.length}`;
  vertices.push({ id, x: pt[0], y: pt[1] });
  return id;
}

function docLoopToProfileSegments(loop: readonly DocLoopSegment[]): ProfileSegmentInput[] {
  const out: ProfileSegmentInput[] = [];
  for (const seg of loop) {
    const start: P2 = [Number(seg.start[0]), Number(seg.start[1])];
    if (seg.kind === 'line') {
      out.push({ kind: 'line', start });
    } else if (seg.kind === 'arc') {
      out.push({
        kind: 'arc',
        start,
        center: [Number(seg.center[0]), Number(seg.center[1])],
        direction: seg.direction,
      });
    } else if (seg.kind === 'nurbs') {
      out.push({
        kind: 'nurbs',
        start,
        degree: seg.degree,
        knots: seg.knots,
        controlPoints: seg.controlPoints.map(pt => [Number(pt[0]), Number(pt[1])] as P2),
        ...(seg.weights ? { weights: seg.weights } : {}),
      });
    }
  }
  return out;
}

/**
 * Classifies detected regions by even-odd topological containment depth using hole-free
 * outer rings so planar annulus faces properly classify enclosed inner holes:
 * depth 0, 2, ... => `'include'` (solid boss/outer loop); depth 1, 3, ... => `'exclude'` (hole).
 */
function classifyRegionsByContainment(
  regions: readonly DetectedSketchRegion[],
  tolerance = 1e-6,
): { readonly intentById: ReadonlyMap<string, RegionIntent>; readonly depthById: ReadonlyMap<string, number> } {
  const intentById = new Map<string, RegionIntent>();
  const depthById = new Map<string, number>();
  const filledOuters: readonly { readonly region: CurveRegion2; readonly outerArea: number }[] = regions.map(r => {
    const filled: CurveRegion2 = { outer: r.curveRegion.outer, holes: [] };
    return { region: filled, outerArea: regionMoments(filled)[0] };
  });
  for (let i = 0; i < regions.length; i++) {
    const r = regions[i];
    const rOuterArea = filledOuters[i].outerArea;
    let depth = 0;
    for (let j = 0; j < regions.length; j++) {
      if (i === j) continue;
      if (filledOuters[j].outerArea <= rOuterArea + tolerance) continue;
      if (locateInRegion(r.interiorPoint, filledOuters[j].region, tolerance) === 'in') {
        depth++;
      }
    }
    depthById.set(r.id, depth);
    intentById.set(r.id, depth % 2 === 0 ? 'include' : 'exclude');
  }
  return { intentById, depthById };
}

/**
 * Reconciles legacy `selectedRegionIds` onto migrated regions via direct ID match first,
 * falling back to closest centroid + area match (within 1e-3 mm / 1% relative area).
 */
function reconcileSelectedRegionIntents(
  legacyDetected: readonly DetectedSketchRegion[],
  targetDetected: readonly DetectedSketchRegion[],
  selectedRegionIds: readonly string[],
): ReadonlyMap<string, RegionIntent> {
  const selectedLegacy = new Set(selectedRegionIds);
  const matchedLegacy = legacyDetected.filter(r => selectedLegacy.has(r.id));
  const targetIncluded = new Set<string>();
  for (const tr of targetDetected) {
    if (selectedLegacy.has(tr.id)) {
      targetIncluded.add(tr.id);
      continue;
    }
    for (const lr of matchedLegacy) {
      const d = Math.hypot(tr.centroid[0] - lr.centroid[0], tr.centroid[1] - lr.centroid[1]);
      const aErr = Math.abs(tr.area - lr.area) / Math.max(lr.area, 1e-9);
      if (d <= 1e-3 && aErr <= 1e-2) {
        targetIncluded.add(tr.id);
        break;
      }
    }
  }
  const intentById = new Map<string, RegionIntent>();
  for (const tr of targetDetected) {
    intentById.set(tr.id, targetIncluded.has(tr.id) ? 'include' : 'exclude');
  }
  return intentById;
}

function measureLegacyReferenceGeometry(
  shapes: readonly SketchShape[],
  depthMm: number,
  tolerance = 1e-5,
  selectedRegionIds?: readonly string[],
): {
  readonly detected: readonly DetectedSketchRegion[];
  readonly regionCount: number;
  readonly netAreaMm2: number;
  readonly volumeMm3: number;
  readonly extrudeValid: boolean;
} {
  const segs = sketchShapesToCurveSegments(shapes);
  const detected = detectCurveRegions(segs, tolerance);
  if (detected.length === 0) {
    return { detected, regionCount: 0, netAreaMm2: 0, volumeMm3: 0, extrudeValid: true };
  }

  const intentById = selectedRegionIds && selectedRegionIds.length > 0
    ? reconcileSelectedRegionIntents(detected, detected, selectedRegionIds)
    : classifyRegionsByContainment(detected, tolerance).intentById;
  const activeRegions = detected.filter(r => intentById.get(r.id) === 'include');
  const holeRegions = detected.filter(r => intentById.get(r.id) === 'exclude');

  let netAreaMm2 = 0;
  let totalVolumeMm3 = 0;
  let allValid = activeRegions.length > 0;

  for (let i = 0; i < activeRegions.length; i++) {
    const r = activeRegions[i];
    const nestedHoles: CurveRegion2[] = [];
    for (const hr of holeRegions) {
      if (locateInRegion(hr.interiorPoint, r.curveRegion, tolerance) === 'in') {
        nestedHoles.push(hr.curveRegion);
      }
    }

    let finalRegions: readonly CurveRegion2[] = [r.curveRegion];
    if (nestedHoles.length > 0) {
      const cut = evaluateSketchBoolean2D(
        [
          { id: r.id, kind: 'regions', regions: [r.curveRegion] },
          { id: '__legacy_holes', kind: 'regions', regions: nestedHoles },
        ],
        'subtract',
        tolerance,
      );
      finalRegions = cut.regions.map(cr => cr.curveRegion);
    }

    for (const fr of finalRegions) {
      netAreaMm2 += regionMoments(fr)[0];
    }

    const node = curveRegionsToSketchNode(finalRegions);
    if (!node || node.profile !== 'loop' || !node.segments || node.segments.length === 0) {
      allValid = false;
      continue;
    }
    try {
      const outer = docLoopToProfileSegments(node.segments);
      const holes = node.holes?.map(h => docLoopToProfileSegments(h));
      const prismatic = prismaticFromProfile({
        outer,
        ...(holes && holes.length > 0 ? { holes } : {}),
        from: 0,
        height: depthMm,
        tag: `leg_ext_${i}`,
      });
      const brep = brepFromPrismatic(prismatic, { id: `leg_ext_${i}` });
      const chk = checkBrep(brep, { strict: true });
      if (!chk.valid) {
        allValid = false;
        continue;
      }
      totalVolumeMm3 += brepMassProperties(brep, 1).volume;
    } catch {
      allValid = false;
    }
  }

  return {
    detected,
    regionCount: detected.length,
    netAreaMm2,
    volumeMm3: totalVolumeMm3,
    extrudeValid: allValid,
  };
}

// ---- Core Migration Function --------------------------------------------------------------------------

/**
 * Losslessly converts a legacy loop sketch (`Rectangle`, `Circle`, `Slot`, `Polygon`,
 * `2-Vertex Curved Loop`, `Holed Multi-Loop`, `Arc`, `Cubic Bézier`, `Construction`) into a
 * `schemaVersion: 2` Sketch Graph (`SketchGraphState`) with `regionRefs`, remapped constraints,
 * automatic area + extrude volume verification, and preserved `legacySnapshot` for bit-exact revert.
 */
export function migrateLegacySketchToGraph(
  input: LegacySketchInput,
  options: MigrateLegacySketchOptions = {},
): MigrateLegacySketchResult {
  const weldTol = options.weldToleranceMm ?? DEFAULT_WELD_MM;
  const depthMm = options.verifyExtrudeDepthMm ?? DEFAULT_VERIFY_DEPTH_MM;
  const maxRelError = options.maxRelError ?? DEFAULT_MAX_REL_ERROR;
  const allowOpenOnly = options.allowOpenOnly ?? true;
  const anchorPrimitives = options.anchorPrimitives ?? true;

  const legacySnapshot = normalizeLegacyInput(input);
  const shapes = legacySnapshot.shapes;

  for (let si = 0; si < shapes.length; si++) {
    const invalidReason = validateLegacyShapeFinite(shapes[si], si);
    if (invalidReason) {
      const report: SketchMigrationVerificationReport = {
        passed: false,
        depthMm,
        maxRelError,
        hasClosedGeometry: false,
        beforeRegionCount: 0,
        afterRegionCount: 0,
        beforeAreaMm2: 0,
        afterAreaMm2: 0,
        areaRelError: 0,
        beforeVolumeMm3: 0,
        afterVolumeMm3: 0,
        volumeRelError: 0,
        extrudeValid: false,
        solverConverged: false,
        remappedConstraintCount: 0,
        skippedConstraintKeys: [],
        warnings: [invalidReason],
      };
      return {
        ok: false,
        migrated: null,
        report,
        diagnostic: {
          code: 'MIGRATION_INVALID_INPUT',
          beforeAreaMm2: 0,
          afterAreaMm2: 0,
          areaRelError: 0,
          beforeVolumeMm3: 0,
          afterVolumeMm3: 0,
          volumeRelError: 0,
          tolerance: maxRelError,
          message: `Migration aborted: ${invalidReason}`,
        },
      };
    }
  }

  const vertices: VectorNetworkVertex[] = [];
  const edges: VectorNetworkEdge[] = [];
  const constraints: SketchGraphConstraint[] = [];
  const vertexIdMap: Record<string, string> = {};
  const segmentIdMap: Record<string, string> = {};
  const constraintIdMap: Record<string, string> = {};
  const regionIdMap: Record<string, string> = {};
  const skippedConstraintKeys: string[] = [];
  const warnings: string[] = [];

  const edgeShapeIndex = new Map<string, number>();

  const pushEdge = (
    shapeIndex: number,
    segIndex: number,
    legacySideId: string | undefined,
    edge: Omit<VectorNetworkEdge, 'id'>,
  ): string => {
    const id = `e${edges.length}`;
    edges.push({ id, ...edge });
    segmentIdMap[`${shapeIndex}:${segIndex}`] = id;
    if (legacySideId) segmentIdMap[legacySideId] = id;
    edgeShapeIndex.set(id, shapeIndex);
    return id;
  };

  const pushConstraint = (legacyKey: string, c: SketchGraphConstraintInput): string => {
    const id = `c${constraints.length}`;
    constraints.push({ id, ...c } as SketchGraphConstraint);
    constraintIdMap[legacyKey] = id;
    return id;
  };

  for (let si = 0; si < shapes.length; si++) {
    const s = shapes[si];
    const isConstruction = Boolean(s.construction);
    if (s.kind === 'text' || s.kind === 'equation-curve') {
      warnings.push(`Shape #${si} (${s.kind}) is a procedural generator and was skipped during graph migration.`);
      continue;
    }

    if (s.kind === 'rectangle') {
      const x0 = Math.min(s.a[0], s.b[0]), x1 = Math.max(s.a[0], s.b[0]);
      const y0 = Math.min(s.a[1], s.b[1]), y1 = Math.max(s.a[1], s.b[1]);
      const w = x1 - x0, h = y1 - y0;
      if (!(w > GEOM_EPS && h > GEOM_EPS)) continue;
      const corners: P2[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      const vIds = corners.map((pt, pi) => {
        const vid = findOrCreateVertex(vertices, pt, weldTol);
        vertexIdMap[`${si}:${pi}`] = vid;
        return vid;
      });
      const eBot = pushEdge(si, 0, s.ids?.[0], { startVertexId: vIds[0], endVertexId: vIds[1], kind: 'line', ...(isConstruction ? { construction: true } : {}) });
      const eRight = pushEdge(si, 1, s.ids?.[1], { startVertexId: vIds[1], endVertexId: vIds[2], kind: 'line', ...(isConstruction ? { construction: true } : {}) });
      const eTop = pushEdge(si, 2, s.ids?.[2], { startVertexId: vIds[2], endVertexId: vIds[3], kind: 'line', ...(isConstruction ? { construction: true } : {}) });
      const eLeft = pushEdge(si, 3, s.ids?.[3], { startVertexId: vIds[3], endVertexId: vIds[0], kind: 'line', ...(isConstruction ? { construction: true } : {}) });
      if (!isConstruction) {
        if (anchorPrimitives) {
          pushConstraint(`${si}:rect:fix0`, { kind: 'fixed', vertexId: vIds[0], x: x0, y: y0 });
        }
        pushConstraint(`${si}:rect:h0`, { kind: 'horizontal', segmentId: eBot });
        pushConstraint(`${si}:rect:h2`, { kind: 'horizontal', segmentId: eTop });
        pushConstraint(`${si}:rect:v1`, { kind: 'vertical', segmentId: eRight });
        pushConstraint(`${si}:rect:v3`, { kind: 'vertical', segmentId: eLeft });
        pushConstraint(`${si}:rect:width`, { kind: 'length', segmentId: eBot, value: w });
        pushConstraint(`${si}:rect:height`, { kind: 'length', segmentId: eRight, value: h });
      }
      continue;
    }

    if (s.kind === 'circle') {
      if (!(s.r > GEOM_EPS)) continue;
      const v0 = findOrCreateVertex(vertices, [s.c[0] + s.r, s.c[1]], weldTol);
      const v1 = findOrCreateVertex(vertices, [s.c[0] - s.r, s.c[1]], weldTol);
      vertexIdMap[`${si}:0`] = v0;
      vertexIdMap[`${si}:1`] = v1;
      const e0 = pushEdge(si, 0, s.ids?.[0], { startVertexId: v0, endVertexId: v1, kind: 'arc', bulge: 1, ...(isConstruction ? { construction: true } : {}) });
      pushEdge(si, 1, s.ids?.[0] ? `${s.ids[0]}#2` : undefined, { startVertexId: v1, endVertexId: v0, kind: 'arc', bulge: 1, ...(isConstruction ? { construction: true } : {}) });
      if (!isConstruction) {
        if (anchorPrimitives) {
          // Anchor the circle by its center (rather than perimeter vertex v0) so editing
          // `circle:radius` keeps center (cx, cy) invariant (#3657).
          pushConstraint(`${si}:circle:fix_center`, { kind: 'fixed', segmentId: e0, x: s.c[0], y: s.c[1] });
          pushConstraint(`${si}:circle:h`, { kind: 'horizontal', aVertexId: v0, bVertexId: v1 });
        }
        pushConstraint(`${si}:circle:radius`, { kind: 'radius', segmentId: e0, value: s.r });
      }
      continue;
    }

    if (s.kind === 'slot') {
      const segLen = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
      if (!(s.r > GEOM_EPS) || !(segLen > GEOM_EPS)) continue;
      const segs = slotSegments(s.a, s.b, s.r);
      for (let i = 0; i < segs.length; i++) {
        const cur = segs[i];
        const next = segs[(i + 1) % segs.length];
        const vA = findOrCreateVertex(vertices, cur.start, weldTol);
        const vB = findOrCreateVertex(vertices, next.start, weldTol);
        vertexIdMap[`${si}:${i}`] = vA;
        if (vA === vB) continue;
        if (cur.kind === 'line') {
          pushEdge(si, i, s.ids?.[i], { startVertexId: vA, endVertexId: vB, kind: 'line', ...(isConstruction ? { construction: true } : {}) });
        } else if (cur.kind === 'arc') {
          pushEdge(si, i, s.ids?.[i], {
            startVertexId: vA,
            endVertexId: vB,
            kind: 'arc',
            bulge: cur.direction === 'ccw' ? 1 : -1,
            ...(isConstruction ? { construction: true } : {}),
          });
        }
      }
      continue;
    }

    if (s.kind === 'bezier') {
      if (!wellFormedBezier(s)) continue;
      const p0 = s.poles[0], pEnd = s.poles[s.poles.length - 1];
      let cp1: P2, cp2: P2;
      if (s.poles.length === 4) {
        cp1 = [s.poles[1][0], s.poles[1][1]];
        cp2 = [s.poles[2][0], s.poles[2][1]];
      } else {
        const q1 = s.poles[1];
        cp1 = [(p0[0] + 2 * q1[0]) / 3, (p0[1] + 2 * q1[1]) / 3];
        cp2 = [(pEnd[0] + 2 * q1[0]) / 3, (pEnd[1] + 2 * q1[1]) / 3];
      }
      const vA = findOrCreateVertex(vertices, p0, weldTol);
      const vB = findOrCreateVertex(vertices, pEnd, weldTol);
      vertexIdMap[`${si}:0`] = vA;
      vertexIdMap[`${si}:1`] = vB;
      pushEdge(si, 0, s.ids?.[0], { startVertexId: vA, endVertexId: vB, kind: 'bezier', cp1, cp2, ...(isConstruction ? { construction: true } : {}) });
      continue;
    }

    if (s.kind === 'polygon') {
      const pts = s.points;
      const n = pts.length;
      if (n < 2) continue;
      const polyVerts: string[] = [];
      for (let pi = 0; pi < n; pi++) {
        const vid = findOrCreateVertex(vertices, pts[pi], weldTol);
        polyVerts.push(vid);
        vertexIdMap[`${si}:${pi}`] = vid;
      }
      const segCount = s.closed ? n : n - 1;
      const polyEdges: (string | null)[] = [];
      const edgeKinds: (VectorNetworkEdge['kind'] | null)[] = [];
      for (let ei = 0; ei < segCount; ei++) {
        const vA = polyVerts[ei];
        const vB = polyVerts[(ei + 1) % n];
        const bez = s.beziers?.[ei];
        if (bez && wellFormedBezierSegment(bez)) {
          const eid = pushEdge(si, ei, s.ids?.[ei], {
            startVertexId: vA,
            endVertexId: vB,
            kind: 'bezier',
            cp1: [bez.cp1[0], bez.cp1[1]],
            cp2: [bez.cp2[0], bez.cp2[1]],
            ...(isConstruction ? { construction: true } : {}),
          });
          polyEdges.push(eid);
          edgeKinds.push('bezier');
          continue;
        }
        if (vA === vB) {
          polyEdges.push(null);
          edgeKinds.push(null);
          continue;
        }
        const bulge = s.bulges?.[ei] ?? 0;
        if (Math.abs(bulge) > 1e-12) {
          const eid = pushEdge(si, ei, s.ids?.[ei], {
            startVertexId: vA,
            endVertexId: vB,
            kind: 'arc',
            bulge,
            ...(isConstruction ? { construction: true } : {}),
          });
          polyEdges.push(eid);
          edgeKinds.push('arc');
        } else {
          const eid = pushEdge(si, ei, s.ids?.[ei], {
            startVertexId: vA,
            endVertexId: vB,
            kind: 'line',
            ...(isConstruction ? { construction: true } : {}),
          });
          polyEdges.push(eid);
          edgeKinds.push('line');
        }
      }

      // Attached circles + derived pattern circles (nested bores/bosses inside closed polygon)
      const circleEdgeIds: (string | null)[] = [];
      if (s.closed) {
        const directCircles = s.circles ?? [];
        for (let ci = 0; ci < directCircles.length; ci++) {
          const circ = directCircles[ci];
          if (!(circ.r > GEOM_EPS)) {
            circleEdgeIds.push(null);
            continue;
          }
          const v0 = findOrCreateVertex(vertices, [circ.c[0] + circ.r, circ.c[1]], weldTol);
          const v1 = findOrCreateVertex(vertices, [circ.c[0] - circ.r, circ.c[1]], weldTol);
          vertexIdMap[`${si}:c${ci}:0`] = v0;
          vertexIdMap[`${si}:c${ci}:1`] = v1;
          const baseCid = s.circleIds?.[ci];
          const ce0 = pushEdge(si, segCount + ci * 2, baseCid, { startVertexId: v0, endVertexId: v1, kind: 'arc', bulge: 1, ...(isConstruction ? { construction: true } : {}) });
          pushEdge(si, segCount + ci * 2 + 1, baseCid ? `${baseCid}#2` : undefined, { startVertexId: v1, endVertexId: v0, kind: 'arc', bulge: 1, ...(isConstruction ? { construction: true } : {}) });
          circleEdgeIds.push(ce0);
        }
        const patternCircles = derivedPatternCircles(s);
        for (let pi = 0; pi < patternCircles.length; pi++) {
          const circ = patternCircles[pi];
          if (!(circ.r > GEOM_EPS)) continue;
          const v0 = findOrCreateVertex(vertices, [circ.c[0] + circ.r, circ.c[1]], weldTol);
          const v1 = findOrCreateVertex(vertices, [circ.c[0] - circ.r, circ.c[1]], weldTol);
          const baseIdx = segCount + (directCircles.length + pi) * 2;
          vertexIdMap[`${si}:pc${pi}:0`] = v0;
          vertexIdMap[`${si}:pc${pi}:1`] = v1;
          pushEdge(si, baseIdx, circ.sideId, { startVertexId: v0, endVertexId: v1, kind: 'arc', bulge: 1, ...(isConstruction ? { construction: true } : {}) });
          pushEdge(si, baseIdx + 1, circ.sideId ? `${circ.sideId}#2` : undefined, { startVertexId: v1, endVertexId: v0, kind: 'arc', bulge: 1, ...(isConstruction ? { construction: true } : {}) });
        }
      }

      // Remap legacy polygon constraints & driving dimensions via stable migrated IDs.
      const hasExplicitFix = (s.rules ?? []).some(r => r.kind === 'fix');
      const hasAnyConstraints = Boolean(
        (s.lengths && Object.keys(s.lengths).length > 0)
        || (s.radii && Object.keys(s.radii).length > 0)
        || (s.hv && (s.hv.h.length > 0 || s.hv.v.length > 0))
        || (s.rules && s.rules.length > 0)
        || (s.tangents && s.tangents.length > 0)
        || (s.equalRadii && s.equalRadii.length > 0)
        || (s.concentric && s.concentric.length > 0),
      );
      if (!isConstruction && anchorPrimitives && hasAnyConstraints && !hasExplicitFix && polyVerts.length > 0) {
        pushConstraint(`${si}:poly:fix0`, { kind: 'fixed', vertexId: polyVerts[0], x: pts[0][0], y: pts[0][1] });
      }
      if (s.hv) {
        for (const hIdx of s.hv.h) {
          const eid = polyEdges[hIdx];
          if (eid && edgeKinds[hIdx] === 'line') pushConstraint(`${si}:hv:h:${hIdx}`, { kind: 'horizontal', segmentId: eid });
        }
        for (const vIdx of s.hv.v) {
          const eid = polyEdges[vIdx];
          if (eid && edgeKinds[vIdx] === 'line') pushConstraint(`${si}:hv:v:${vIdx}`, { kind: 'vertical', segmentId: eid });
        }
      }
      if (s.lengths) {
        for (const [k, val] of Object.entries(s.lengths)) {
          const idx = Number(k);
          const eid = polyEdges[idx];
          if (eid && edgeKinds[idx] === 'line' && Number.isFinite(val) && val > 0) {
            pushConstraint(`${si}:len:${idx}`, { kind: 'length', segmentId: eid, value: val });
          }
        }
      }
      if (s.radii) {
        for (const [k, val] of Object.entries(s.radii)) {
          const idx = Number(k);
          const eid = polyEdges[idx];
          if (eid && edgeKinds[idx] === 'arc' && Number.isFinite(val) && val > 0) {
            pushConstraint(`${si}:rad:${idx}`, { kind: 'radius', segmentId: eid, value: val });
          }
        }
      }
      if (s.tangents) {
        for (const ptIdx of s.tangents) {
          const prevIdx = (ptIdx - 1 + n) % n;
          const ea = polyEdges[prevIdx], eb = polyEdges[ptIdx];
          if (ea && eb && (edgeKinds[prevIdx] !== 'line' || edgeKinds[ptIdx] !== 'line')) {
            pushConstraint(`${si}:tan:${ptIdx}`, { kind: 'tangent', segmentAId: ea, segmentBId: eb });
          }
        }
      }
      if (s.equalRadii) {
        for (let eqi = 0; eqi < s.equalRadii.length; eqi++) {
          const eqPair: readonly [number, number] | undefined = s.equalRadii[eqi];
          const key = `${si}:eqr:${eqi}`;
          const a = eqPair?.[0];
          const b = eqPair?.[1];
          const ea = typeof a === 'number' && Number.isInteger(a) ? polyEdges[a] : null;
          const eb = typeof b === 'number' && Number.isInteger(b) ? polyEdges[b] : null;
          if (ea && eb && a !== b && edgeKinds[a] === 'arc' && edgeKinds[b] === 'arc') {
            pushConstraint(key, { kind: 'equal_radius', segmentAId: ea, segmentBId: eb });
          } else {
            skippedConstraintKeys.push(`${key}:equalRadii`);
          }
        }
      }
      if (s.concentric) {
        for (let ci = 0; ci < s.concentric.length; ci++) {
          const concPair: readonly [number, number] | undefined = s.concentric[ci];
          const key = `${si}:conc:${ci}`;
          const a = concPair?.[0];
          const b = concPair?.[1];
          const ea = typeof a === 'number' && Number.isInteger(a) ? polyEdges[a] : null;
          const eb = typeof b === 'number' && Number.isInteger(b) ? polyEdges[b] : null;
          if (ea && eb && a !== b && edgeKinds[a] === 'arc' && edgeKinds[b] === 'arc') {
            pushConstraint(key, { kind: 'concentric', segmentAId: ea, segmentBId: eb });
          } else {
            skippedConstraintKeys.push(`${key}:concentric`);
          }
        }
      }
      if (s.rules) {
        for (let ri = 0; ri < s.rules.length; ri++) {
          const r = s.rules[ri];
          const key = `${si}:rule:${ri}`;
          if (r.kind === 'fix' && polyVerts[r.point] && Number.isFinite(r.at[0]) && Number.isFinite(r.at[1])) {
            pushConstraint(key, { kind: 'fixed', vertexId: polyVerts[r.point], x: r.at[0], y: r.at[1] });
          } else if (r.kind === 'parallel' && polyEdges[r.a] && polyEdges[r.b] && edgeKinds[r.a] === 'line' && edgeKinds[r.b] === 'line') {
            pushConstraint(key, { kind: 'parallel', segmentAId: polyEdges[r.a]!, segmentBId: polyEdges[r.b]! });
          } else if (r.kind === 'perpendicular' && polyEdges[r.a] && polyEdges[r.b] && edgeKinds[r.a] === 'line' && edgeKinds[r.b] === 'line') {
            pushConstraint(key, { kind: 'perpendicular', segmentAId: polyEdges[r.a]!, segmentBId: polyEdges[r.b]! });
          } else if (r.kind === 'equal' && polyEdges[r.a] && polyEdges[r.b] && edgeKinds[r.a] === 'line' && edgeKinds[r.b] === 'line') {
            pushConstraint(key, { kind: 'equal_length', segmentAId: polyEdges[r.a]!, segmentBId: polyEdges[r.b]! });
          } else if (r.kind === 'equal' && polyEdges[r.a] && polyEdges[r.b] && edgeKinds[r.a] === 'arc' && edgeKinds[r.b] === 'arc') {
            pushConstraint(key, { kind: 'equal_radius', segmentAId: polyEdges[r.a]!, segmentBId: polyEdges[r.b]! });
          } else if (r.kind === 'distance' && polyVerts[r.a] && polyVerts[r.b] && Number.isFinite(r.value) && r.value > 0) {
            pushConstraint(key, { kind: 'distance', aVertexId: polyVerts[r.a], bVertexId: polyVerts[r.b], value: r.value });
          } else if (r.kind === 'angle' && polyEdges[r.a] && polyEdges[r.b] && edgeKinds[r.a] === 'line' && edgeKinds[r.b] === 'line' && Number.isFinite(r.value)) {
            pushConstraint(key, { kind: 'angle', segmentAId: polyEdges[r.a]!, segmentBId: polyEdges[r.b]!, value: r.value });
          } else if (r.kind === 'symmetric' && polyVerts[r.a] && polyVerts[r.b] && polyEdges[r.line] && edgeKinds[r.line] === 'line') {
            pushConstraint(key, { kind: 'symmetric', aVertexId: polyVerts[r.a], bVertexId: polyVerts[r.b], axisSegmentId: polyEdges[r.line]! });
          } else if (r.kind === 'cconc' && circleEdgeIds[r.a] && circleEdgeIds[r.b] && r.a !== r.b) {
            pushConstraint(key, { kind: 'concentric', segmentAId: circleEdgeIds[r.a]!, segmentBId: circleEdgeIds[r.b]! });
          } else if (r.kind === 'carcconc' && polyEdges[r.arc] && edgeKinds[r.arc] === 'arc' && circleEdgeIds[r.circle]) {
            pushConstraint(key, { kind: 'concentric', segmentAId: polyEdges[r.arc]!, segmentBId: circleEdgeIds[r.circle]! });
          } else if (r.kind === 'ctan' && polyEdges[r.edge] && edgeKinds[r.edge] === 'line' && circleEdgeIds[r.circle]) {
            pushConstraint(key, { kind: 'tangent', segmentAId: polyEdges[r.edge]!, segmentBId: circleEdgeIds[r.circle]! });
          } else if (r.kind === 'actan' && polyEdges[r.arc] && edgeKinds[r.arc] === 'arc' && circleEdgeIds[r.circle]) {
            pushConstraint(key, { kind: 'tangent', segmentAId: polyEdges[r.arc]!, segmentBId: circleEdgeIds[r.circle]! });
          } else if (r.kind === 'cctan' && circleEdgeIds[r.a] && circleEdgeIds[r.b] && r.a !== r.b) {
            pushConstraint(key, { kind: 'tangent', segmentAId: circleEdgeIds[r.a]!, segmentBId: circleEdgeIds[r.b]! });
          } else {
            skippedConstraintKeys.push(`${key}:${r.kind}`);
          }
        }
      }
    }
  }

  // Measure legacy reference geometry & detect migrated regions with automatic include/exclude parity.
  const beforeRef = measureLegacyReferenceGeometry(shapes, depthMm, weldTol, legacySnapshot.selectedRegionIds);
  const baseGraph = createSketchGraph({ vertices, edges, constraints });
  const detectedAfter = detectVectorNetworkRegions({ vertices: baseGraph.vertices, edges: baseGraph.edges }, weldTol);
  const intentById = legacySnapshot.selectedRegionIds && legacySnapshot.selectedRegionIds.length > 0
    ? reconcileSelectedRegionIntents(beforeRef.detected, detectedAfter, legacySnapshot.selectedRegionIds)
    : classifyRegionsByContainment(detectedAfter, weldTol).intentById;

  const regionRefs: SketchGraphRegionRef[] = [];
  const regionBindings: VectorNetworkRegionBinding[] = [];
  for (let i = 0; i < detectedAfter.length; i++) {
    const r = detectedAfter[i];
    const intent: RegionIntent = intentById.get(r.id) ?? 'include';
    const firstSrcEdge = r.sourceEntityIds[0];
    const srcIdx = firstSrcEdge !== undefined ? (edgeShapeIndex.get(firstSrcEdge) ?? 0) : 0;
    regionRefs.push({
      id: r.id,
      seedPoint: r.interiorPoint,
      boundarySegmentIds: r.sourceEntityIds,
      intent,
      areaMm2: r.area,
      sourceShapeIndex: srcIdx,
    });
    regionBindings.push({
      regionId: r.id,
      role: intent === 'exclude' ? 'hole' : 'active',
      operation: intent === 'exclude' ? 'cut' : 'extrude',
      depth: depthMm,
      direction: 'positive',
    });
    regionIdMap[`loop:${i}`] = r.id;
  }

  let migratedGraph: SketchGraphState = {
    ...baseGraph,
    regionBindings,
  };
  if (options.beforeVerifyHook) {
    migratedGraph = options.beforeVerifyHook(migratedGraph);
  }

  // Automatic Pre-vs-Post Area & Extrude Volume Verification Gate!
  const hasClosedGeometry = beforeRef.regionCount > 0 || detectedAfter.length > 0;

  const evalGraph = applySketchGraphOps(
    migratedGraph,
    [],
    hasClosedGeometry ? { validateExtrude: { depthMm }, regionToleranceMm: weldTol } : { regionToleranceMm: weldTol },
  );

  // Compute exact net active area after migration via the same boolean subtract semantics as
  // measureLegacyReferenceGeometry, avoiding double-subtracting depth>=3 concentric holes (#3657).
  let afterAreaMm2 = 0;
  const evalActive = evalGraph.regions.filter(r => r.role === 'active');
  const evalHoles = evalGraph.regions.filter(r => r.role === 'hole');
  const postDetected = detectVectorNetworkRegions({ vertices: evalGraph.sketch.vertices, edges: evalGraph.sketch.edges }, weldTol);
  const postById = new Map(postDetected.map(r => [r.id, r]));
  for (const ar of evalActive) {
    const arFull = postById.get(ar.id);
    if (!arFull) {
      afterAreaMm2 += Math.max(0, ar.area);
      continue;
    }
    const nestedHoles: CurveRegion2[] = [];
    for (const hr of evalHoles) {
      const hrFull = postById.get(hr.id);
      if (hrFull && locateInRegion(hr.interiorPoint, arFull.curveRegion, weldTol) === 'in') {
        nestedHoles.push(hrFull.curveRegion);
      }
    }
    if (nestedHoles.length > 0) {
      const cut = evaluateSketchBoolean2D(
        [
          { id: ar.id, kind: 'regions', regions: [arFull.curveRegion] },
          { id: '__migrated_holes', kind: 'regions', regions: nestedHoles },
        ],
        'subtract',
        weldTol,
      );
      for (const cr of cut.regions) {
        afterAreaMm2 += regionMoments(cr.curveRegion)[0];
      }
    } else {
      afterAreaMm2 += Math.max(0, ar.area);
    }
  }

  const afterVolumeMm3 = hasClosedGeometry ? (evalGraph.extrudeValidation?.totalVolumeMm3 ?? 0) : 0;
  const extrudeValid = hasClosedGeometry ? Boolean(evalGraph.extrudeValidation?.valid) : allowOpenOnly;
  const areaRelError = hasClosedGeometry
    ? Math.abs(afterAreaMm2 - beforeRef.netAreaMm2) / Math.max(beforeRef.netAreaMm2, 1e-9)
    : 0;
  const volumeRelError = hasClosedGeometry
    ? Math.abs(afterVolumeMm3 - beforeRef.volumeMm3) / Math.max(beforeRef.volumeMm3, 1e-9)
    : 0;

  if (skippedConstraintKeys.length > 0) {
    warnings.push(`Skipped ${skippedConstraintKeys.length} legacy constraint(s) without direct graph equivalent: ${skippedConstraintKeys.join(', ')}.`);
  }

  const areaOk = !hasClosedGeometry || areaRelError <= maxRelError;
  const volumeOk = !hasClosedGeometry || volumeRelError <= maxRelError;
  const passed = evalGraph.solved && extrudeValid && areaOk && volumeOk;

  const report: SketchMigrationVerificationReport = {
    passed,
    depthMm,
    maxRelError,
    hasClosedGeometry,
    beforeRegionCount: beforeRef.regionCount,
    afterRegionCount: evalGraph.regions.length,
    beforeAreaMm2: beforeRef.netAreaMm2,
    afterAreaMm2,
    areaRelError,
    beforeVolumeMm3: beforeRef.volumeMm3,
    afterVolumeMm3,
    volumeRelError,
    extrudeValid,
    solverConverged: evalGraph.solved,
    remappedConstraintCount: constraints.length,
    skippedConstraintKeys,
    warnings,
  };

  if (!passed) {
    let code: SketchMigrationErrorCode = 'MIGRATION_AREA_MISMATCH';
    let message = '';
    if (!evalGraph.solved) {
      code = 'MIGRATION_SOLVER_FAILED';
      message = `Migration aborted: migrated constraint graph failed to converge (${evalGraph.conflicts.map(c => c.message).join('; ') || 'solver failed'}).`;
    } else if (!extrudeValid) {
      code = 'MIGRATION_EXTRUDE_INVALID';
      message = `Migration aborted: post-migration extrude B-Rep validation failed (${evalGraph.extrudeValidation?.issues.join('; ') ?? 'invalid extrude'}).`;
    } else if (!areaOk) {
      code = 'MIGRATION_AREA_MISMATCH';
      message = `Migration aborted: region area mismatch (${beforeRef.netAreaMm2.toFixed(6)} mm² -> ${afterAreaMm2.toFixed(6)} mm², relErr=${areaRelError.toExponential(2)} > ${maxRelError}).`;
    } else {
      code = 'MIGRATION_VOLUME_MISMATCH';
      message = `Migration aborted: extruded solid volume mismatch (${beforeRef.volumeMm3.toFixed(6)} mm³ -> ${afterVolumeMm3.toFixed(6)} mm³, relErr=${volumeRelError.toExponential(2)} > ${maxRelError}).`;
    }
    return {
      ok: false,
      migrated: null,
      report,
      diagnostic: {
        code,
        beforeAreaMm2: beforeRef.netAreaMm2,
        afterAreaMm2,
        areaRelError,
        beforeVolumeMm3: beforeRef.volumeMm3,
        afterVolumeMm3,
        volumeRelError,
        tolerance: maxRelError,
        message,
      },
    };
  }

  return {
    ok: true,
    migrated: {
      schemaVersion: SKETCH_SCHEMA_VERSION_GRAPH,
      graph: evalGraph.sketch,
      regionRefs,
      entityIdMap: {
        vertices: vertexIdMap,
        segments: segmentIdMap,
        constraints: constraintIdMap,
        regions: regionIdMap,
      },
      legacySnapshot,
      verification: report,
    },
    report,
    diagnostic: null,
  };
}

/**
 * Restores the bit-exact original `schemaVersion: 1` legacy sketch preserved in `legacySnapshot`.
 */
export function revertSketchGraphMigration(migrated: MigratedSketchDocument): LegacySketchSnapshot {
  return deepClone(migrated.legacySnapshot);
}

/**
 * Coexistence reader for v1 (legacy loop) and v2 (Sketch Graph) sketch documents.
 * Supports staged rollout (`autoMigrateLegacy`, `newSketchesUseGraph`) and falls back safely
 * to the legacy snapshot without data loss if automatic migration verification fails.
 */
export function openSketchForEditing(
  doc: LegacySketchDocument | MigratedSketchDocument | null,
  options: OpenSketchForEditingOptions = {},
): OpenedSketchForEditing {
  const autoMigrateLegacy = options.autoMigrateLegacy ?? true;
  const newSketchesUseGraph = options.newSketchesUseGraph ?? true;

  if (!doc) {
    if (newSketchesUseGraph) {
      const emptyLegacy: LegacySketchSnapshot = { schemaVersion: SKETCH_SCHEMA_VERSION_LEGACY, shapes: [] };
      const emptyGraph = createSketchGraph();
      return {
        mode: 'graph',
        schemaVersion: SKETCH_SCHEMA_VERSION_GRAPH,
        document: {
          schemaVersion: SKETCH_SCHEMA_VERSION_GRAPH,
          graph: emptyGraph,
          regionRefs: [],
          entityIdMap: { vertices: {}, segments: {}, constraints: {}, regions: {} },
          legacySnapshot: emptyLegacy,
          verification: {
            passed: true,
            depthMm: DEFAULT_VERIFY_DEPTH_MM,
            maxRelError: DEFAULT_MAX_REL_ERROR,
            hasClosedGeometry: false,
            beforeRegionCount: 0,
            afterRegionCount: 0,
            beforeAreaMm2: 0,
            afterAreaMm2: 0,
            areaRelError: 0,
            beforeVolumeMm3: 0,
            afterVolumeMm3: 0,
            volumeRelError: 0,
            extrudeValid: true,
            solverConverged: true,
            remappedConstraintCount: 0,
            skippedConstraintKeys: [],
            warnings: [],
          },
        },
        autoMigrated: false,
        canRevertToLegacy: false,
      };
    }
    return {
      mode: 'legacy',
      schemaVersion: SKETCH_SCHEMA_VERSION_LEGACY,
      document: { schemaVersion: SKETCH_SCHEMA_VERSION_LEGACY, shapes: [] },
      autoMigrated: false,
      canRevertToLegacy: false,
    };
  }

  if (doc.schemaVersion === SKETCH_SCHEMA_VERSION_GRAPH && 'graph' in doc) {
    return {
      mode: 'graph',
      schemaVersion: SKETCH_SCHEMA_VERSION_GRAPH,
      document: doc,
      autoMigrated: false,
      canRevertToLegacy: Boolean(doc.legacySnapshot),
    };
  }

  const legacySnap = normalizeLegacyInput(doc as LegacySketchDocument);
  if (!autoMigrateLegacy) {
    return {
      mode: 'legacy',
      schemaVersion: SKETCH_SCHEMA_VERSION_LEGACY,
      document: legacySnap,
      autoMigrated: false,
      canRevertToLegacy: false,
    };
  }

  const mig = migrateLegacySketchToGraph(legacySnap, options.migrationOptions);
  if (mig.ok && mig.migrated) {
    return {
      mode: 'graph',
      schemaVersion: SKETCH_SCHEMA_VERSION_GRAPH,
      document: mig.migrated,
      autoMigrated: true,
      canRevertToLegacy: true,
    };
  }

  return {
    mode: 'legacy',
    schemaVersion: SKETCH_SCHEMA_VERSION_LEGACY,
    document: legacySnap,
    autoMigrated: false,
    canRevertToLegacy: false,
    migrationDiagnostic: mig.diagnostic,
  };
}
