/**
 * History-Edit Reference Survival Corpus & Measurement Harness (`barocss/cad#4825`):
 *
 * Evaluates a representative corpus of parametric parts, assemblies, and drawings under real
 * history-edit operations (dimension resize, feature add, feature delete, feature suppress,
 * feature reorder, sketch topology edit) through the live B-Rep kernel (`evaluateDoc`,
 * `captureSignatures`, `rematchNames`, `rematchAssemblyMatesV2`, `verifyReferences`).
 *
 * Classifies every tracked reference (`mate`, `dimension`, `drawing`, `feature`) as
 * `'survived'`, `'rematched'`, or `'broken'`, groups broken/degraded cases by failure-mode
 * taxonomy with minimal reproducible cases, and provides a locked baseline comparison gate.
 */

import { addMate, addPart } from '../assembly/edit';
import { tablesFor } from '../assembly/faces';
import { rematchAssemblyMatesV2 } from '../assembly/tnpMateRematch';
import { cylinderPart, rectanglePart, withNode } from '../doc/graph';
import { emptyDoc, type StudioDoc } from '../doc/types';
import { evaluateDoc, type BodyResult, type EvalResult } from '../engine/evaluate';
import { captureSignatures, referencesOf, refreshSignatures, verifyReferences } from '../engine/references';
import { rematchNames } from '../engine/rematch';

export const REFERENCE_SURVIVAL_SCHEMA = 'barocss.reference-survival-corpus.v1' as const;

export type ReferenceSurvivalKind = 'mate' | 'dimension' | 'drawing' | 'feature';

export type HistoryEditOperation =
  | 'dimension_resize'
  | 'feature_add'
  | 'feature_delete'
  | 'feature_suppress'
  | 'feature_reorder'
  | 'sketch_topology_edit';

export type ReferenceSurvivalOutcome = 'survived' | 'rematched' | 'broken';

export type ReferenceFailureMode =
  | 'sig_bypass'
  | 'both_sides_broken'
  | 'face_split'
  | 'face_consumed'
  | 'topology_id_drift'
  | 'ambiguous_candidate'
  | 'missing_entity';

export interface ReferenceSurvivalCaseSpec {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly editOp: HistoryEditOperation;
  readonly domain: 'part' | 'assembly' | 'drawing';
  readonly expectedKinds: readonly ReferenceSurvivalKind[];
  readonly buildBefore: () => StudioDoc;
  readonly applyEdit: (before: StudioDoc) => StudioDoc;
}

export interface ReferenceSurvivalMeasurement {
  readonly caseId: string;
  readonly editOp: HistoryEditOperation;
  readonly kind: ReferenceSurvivalKind;
  readonly where: string;
  readonly beforeRef: string;
  readonly afterRef: string | null;
  readonly outcome: ReferenceSurvivalOutcome;
  readonly failureMode?: ReferenceFailureMode;
  readonly sigRefreshed: boolean;
  readonly sigBypassed: boolean;
  readonly diagnostic?: string;
}

export interface SurvivalCounts {
  readonly total: number;
  readonly survived: number;
  readonly rematched: number;
  readonly broken: number;
  readonly survivalRate: number;
  readonly strictSurvivalRate: number;
}

export interface FailureModeRepro {
  readonly failureMode: ReferenceFailureMode;
  readonly priority: 'P0' | 'P1' | 'P2';
  readonly count: number;
  readonly caseIds: readonly string[];
  readonly minimalReproCaseId: string;
  readonly summary: string;
  readonly recommendedFix: string;
}

export interface MinimalReproDescriptor {
  readonly caseId: string;
  readonly title: string;
  readonly editOp: HistoryEditOperation;
  readonly failureModes: readonly ReferenceFailureMode[];
  readonly brokenCount: number;
  readonly rematchedCount: number;
  readonly survivedCount: number;
}

export interface ReferenceSurvivalCorpusReport {
  readonly schema: typeof REFERENCE_SURVIVAL_SCHEMA;
  readonly caseCount: number;
  readonly caseIds: readonly string[];
  readonly totalReferences: number;
  readonly survived: number;
  readonly rematched: number;
  readonly broken: number;
  readonly survivalRate: number;
  readonly strictSurvivalRate: number;
  readonly sigBypassCount: number;
  readonly byKind: Readonly<Record<ReferenceSurvivalKind, SurvivalCounts>>;
  readonly byEditOp: Readonly<Record<HistoryEditOperation, SurvivalCounts>>;
  readonly measurements: readonly ReferenceSurvivalMeasurement[];
  readonly failureModes: readonly FailureModeRepro[];
  readonly repros: readonly MinimalReproDescriptor[];
}

export interface ReferenceSurvivalBaseline {
  readonly schema: typeof REFERENCE_SURVIVAL_SCHEMA;
  readonly version: number;
  readonly minSurvivalRate: number;
  readonly minStrictSurvivalRate: number;
  readonly maxSigBypassCount: number;
  readonly expectedCaseIds: readonly string[];
  readonly perKindMinSurvivalRate: Readonly<Partial<Record<ReferenceSurvivalKind, number>>>;
  readonly perEditOpMinSurvivalRate: Readonly<Partial<Record<HistoryEditOperation, number>>>;
}

export interface ReferenceSurvivalBaselineComparison {
  readonly regressed: boolean;
  readonly deltaSurvivalRate: number;
  readonly deltaStrictSurvivalRate: number;
  readonly deltaSigBypass: number;
  readonly regressions: readonly string[];
  readonly improvements: readonly string[];
}

const ALL_KINDS: readonly ReferenceSurvivalKind[] = ['mate', 'dimension', 'drawing', 'feature'];
const ALL_KIND_SET: ReadonlySet<string> = new Set(ALL_KINDS);
const ALL_EDIT_OPS: readonly HistoryEditOperation[] = [
  'dimension_resize',
  'feature_add',
  'feature_delete',
  'feature_suppress',
  'feature_reorder',
  'sketch_topology_edit',
];
const ALL_EDIT_OP_SET: ReadonlySet<string> = new Set(ALL_EDIT_OPS);

function assertValidRate(label: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`[INVALID_SURVIVAL_RATE] ${label} must be a finite number in [0, 1], got ${String(value)}`);
  }
  return value;
}

function assertValidNonNegativeInt(label: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    throw new RangeError(`[INVALID_SURVIVAL_COUNT] ${label} must be a non-negative finite integer, got ${String(value)}`);
  }
  return value;
}

const FAILURE_MODE_META: Readonly<Record<ReferenceFailureMode, {
  readonly priority: 'P0' | 'P1' | 'P2';
  readonly summary: string;
  readonly recommendedFix: string;
}>> = Object.freeze({
  sig_bypass: {
    priority: 'P0',
    summary: 'Reference was preserved or retargeted without refreshing its stored geometric signature.',
    recommendedFix: 'Refresh stored `sig` atomically inside every mate/feature/drawing rematch commit path.',
  },
  both_sides_broken: {
    priority: 'P0',
    summary: 'Both mate endpoints broke simultaneously, removing live peer geometry for coplanar/coaxial anchoring.',
    recommendedFix: 'Emit explicit bothSidesBroken diagnostics and fall back to part-local TopoKey v2 prior signatures.',
  },
  face_split: {
    priority: 'P1',
    summary: 'An upstream edit split the referenced face or edge into multiple ambiguous fragments.',
    recommendedFix: 'Use B-Rep lineage split-fragment tracking and rank fragments by overlapping area/centroid.',
  },
  face_consumed: {
    priority: 'P1',
    summary: 'An upstream delete/suppress/cut consumed or removed the referenced topological entity.',
    recommendedFix: 'Hold dependent features/mates cleanly with explicit broken-reference recovery candidates.',
  },
  topology_id_drift: {
    priority: 'P1',
    summary: 'Feature reorder or sketch segment renumbering shifted persistent face/edge IDs.',
    recommendedFix: 'Rematch via B-Rep lineage + TopoKey v2 geometric invariants and confirm/refresh signatures.',
  },
  ambiguous_candidate: {
    priority: 'P2',
    summary: 'Multiple symmetric candidate faces/edges scored equally close after the history edit.',
    recommendedFix: 'Surface Top-3 ranked candidates for deterministic user confirmation instead of silent misbinding.',
  },
  missing_entity: {
    priority: 'P2',
    summary: 'Referenced entity could not be found in the post-edit body or face table.',
    recommendedFix: 'Report structured missing-entity diagnostics with surviving candidate suggestions.',
  },
});

const PRIORITY_ORDER: Readonly<Record<'P0' | 'P1' | 'P2', number>> = { P0: 0, P1: 1, P2: 2 };

function roundRate(v: number): number {
  return Math.round(v * 10_000) / 10_000;
}

function classifyWhereKind(where: string): ReferenceSurvivalKind {
  if (where.startsWith('mate ')) return 'mate';
  if (where.startsWith('dimension ')) return 'dimension';
  if (where.startsWith('feature ')) return 'feature';
  return 'drawing';
}

function makeEvalFn(): (doc: StudioDoc) => Promise<EvalResult | null> {
  return async (doc: StudioDoc) => evaluateDoc(doc, 1);
}

function bodiesOfEval(ev: EvalResult | null): readonly BodyResult[] {
  return ev && ev.ok ? ev.bodies : [];
}

function makePlateWithBossDoc(bossHeight = 12): StudioDoc {
  let doc = rectanglePart(60, 40, 10);
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [18, 10],
    max: [42, 30],
    plane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: bossHeight });
  doc = withNode(doc, {
    kind: 'union',
    left: { node: 1, side: 'solid' },
    right: { node: 3, side: 'solid' },
  });
  return doc;
}

function makePlateWithHoleDoc(plateHeight = 10, holeRadius = 5): StudioDoc {
  let doc = rectanglePart(50, 40, plateHeight);
  doc = withNode(doc, {
    kind: 'hole',
    parent: { node: 1, side: 'solid' },
    center: [25, 20],
    radius: holeRadius,
    to: 'through',
  });
  return doc;
}

function makePolygonExtrudeDoc(points: [number, number][], height = 20): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'polygon', points });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  return doc;
}

function firstMatchingEdge(body: BodyResult, predicate: (e: BodyResult['mesh']['edges'][number]) => boolean): string {
  const hit = body.mesh.edges.find(predicate);
  if (!hit || !hit.names[0]) {
    throw new Error(`Corpus fixture setup failed to locate matching edge on body "${body.key}"`);
  }
  return hit.names[0];
}

function makeLinearTopDimensionDoc(baseDoc: StudioDoc): StudioDoc {
  const ev = evaluateDoc(baseDoc, 1);
  if (!ev.ok || ev.bodies.length === 0) throw new Error('Failed to evaluate base fixture for drawing dimension');
  const b = ev.bodies[0];
  const minX = b.mesh.bounds.min[0];
  const maxX = b.mesh.bounds.max[0];
  const midY = (b.mesh.bounds.min[1] + b.mesh.bounds.max[1]) / 2;
  const maxZ = b.mesh.bounds.max[2];
  const leftTop = firstMatchingEdge(
    b,
    (e) => e.straight && Math.abs(e.a[2] - maxZ) < 1e-3 && Math.abs(e.b[2] - maxZ) < 1e-3 && Math.abs(e.a[0] - minX) < 1e-3 && Math.abs(e.b[0] - minX) < 1e-3,
  );
  const rightTop = firstMatchingEdge(
    b,
    (e) => e.straight && Math.abs(e.a[2] - maxZ) < 1e-3 && Math.abs(e.b[2] - maxZ) < 1e-3 && Math.abs(e.a[0] - maxX) < 1e-3 && Math.abs(e.b[0] - maxX) < 1e-3,
  );
  return {
    ...baseDoc,
    drawing: {
      sheet: 'A4',
      projection: 'third',
      hidden: true,
      dimensions: [
        {
          id: 'dim_width',
          view: 'top',
          kind: 'linear',
          a: { edge: leftTop, at: 'end', near: [minX, midY, maxZ] },
          b: { edge: rightTop, at: 'end', near: [maxX, midY, maxZ] },
          orient: 'horizontal',
          place: [(minX + maxX) / 2, b.mesh.bounds.max[1] + 12],
        },
      ],
    },
  };
}

/**
 * Representative 13-case live B-Rep corpus covering all 6 history-edit operations
 * (`dimension_resize`, `feature_add`, `feature_delete`, `feature_suppress`,
 * `feature_reorder`, `sketch_topology_edit`) across `mate`, `dimension`, `drawing`,
 * and `feature` references.
 */
const DEFAULT_CORPUS_CASES: ReferenceSurvivalCaseSpec[] = [
  // 1. Dimension resize on part with fillet + drawing linear dimension
  {
    id: 'resize-extrude-fillet-and-dim',
    title: 'Resize extrude height with top-edge fillet and linear drawing dimension',
    description: 'Increases box extrude height 20 mm -> 36 mm while tracking fillet edge and drawing linear dimension.',
    editOp: 'dimension_resize',
    domain: 'part',
    expectedKinds: ['feature', 'dimension'],
    buildBefore: () => {
      let doc = rectanglePart(40, 30, 20);
      const ev0 = evaluateDoc(doc, 1);
      if (!ev0.ok) throw new Error('resize-extrude-fillet-and-dim before eval failed');
      const frontTop = firstMatchingEdge(
        ev0.bodies[0],
        (e) => e.straight && Math.abs(e.a[2] - 20) < 1e-3 && Math.abs(e.b[2] - 20) < 1e-3 && Math.abs(e.a[1]) < 1e-3 && Math.abs(e.b[1]) < 1e-3,
      );
      doc = withNode(doc, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [frontTop], radius: 2 });
      return makeLinearTopDimensionDoc(doc);
    },
    applyEdit: (before) => ({
      ...before,
      nodes: before.nodes.map((n, i) => (i === 1 && n.kind === 'extrude' ? { ...n, height: 36 } : n)),
    }),
  },

  // 2. Dimension resize on assembly with coincident mate & captured sig (verifies zero sig_bypass)
  {
    id: 'resize-assembly-coincident-mate',
    title: 'Resize base height in coincident-mated assembly',
    description: 'Resizes base extrude height 20 mm -> 35 mm and verifies mate face preservation and signature refresh.',
    editOp: 'dimension_resize',
    domain: 'assembly',
    expectedKinds: ['mate'],
    buildBefore: () => {
      const doc = rectanglePart(50, 40, 20);
      const cap = addPart(doc, { name: 'Cap', doc: rectanglePart(30, 24, 10), position: [10, 8, 20] });
      return addMate(cap.doc, {
        kind: 'coincident',
        a: { part: 'base', face: 'n1.top' },
        b: { part: cap.id, face: 'n1.bottom' },
      }).doc;
    },
    applyEdit: (before) => ({
      ...before,
      nodes: before.nodes.map((n, i) => (i === 1 && n.kind === 'extrude' ? { ...n, height: 35 } : n)),
    }),
  },

  // 3. Feature add (hole) on mated plate with drawing linear dimension
  {
    id: 'feature-add-hole-on-mated-plate',
    title: 'Add through-hole on mated base plate',
    description: 'Adds a center through-hole to a mated plate and verifies mate and drawing dimension survival.',
    editOp: 'feature_add',
    domain: 'assembly',
    expectedKinds: ['mate', 'dimension'],
    buildBefore: () => {
      const doc = makeLinearTopDimensionDoc(rectanglePart(60, 40, 12));
      const cover = addPart(doc, { name: 'Cover', doc: rectanglePart(36, 26, 8), position: [12, 7, 12] });
      return addMate(cover.doc, {
        kind: 'coincident',
        a: { part: 'base', face: 'n1.top' },
        b: { part: cover.id, face: 'n1.bottom' },
      }).doc;
    },
    applyEdit: (before) =>
      withNode(before, {
        kind: 'hole',
        parent: { node: 1, side: 'solid' },
        center: [30, 20],
        radius: 4,
        to: 'through',
      }),
  },

  // 4. Feature add with drawing edgeCondition annotation (verifies unsigned() captureSignatures fix)
  {
    id: 'feature-add-with-drawing-edge-condition',
    title: 'Add through-hole with drawing edge-condition annotation and chamfer',
    description: 'Verifies drawing edgeConditions capture signatures cleanly and survive an upstream hole addition.',
    editOp: 'feature_add',
    domain: 'drawing',
    expectedKinds: ['feature', 'drawing'],
    buildBefore: () => {
      let doc = rectanglePart(48, 32, 14);
      const ev0 = evaluateDoc(doc, 1);
      if (!ev0.ok) throw new Error('feature-add-with-drawing-edge-condition eval failed');
      const topFront = firstMatchingEdge(
        ev0.bodies[0],
        (e) => e.straight && Math.abs(e.a[2] - 14) < 1e-3 && Math.abs(e.b[2] - 14) < 1e-3 && Math.abs(e.a[1]) < 1e-3 && Math.abs(e.b[1]) < 1e-3,
      );
      const topBack = firstMatchingEdge(
        ev0.bodies[0],
        (e) => e.straight && Math.abs(e.a[2] - 14) < 1e-3 && Math.abs(e.b[2] - 14) < 1e-3 && Math.abs(e.a[1] - 32) < 1e-3 && Math.abs(e.b[1] - 32) < 1e-3,
      );
      doc = withNode(doc, { kind: 'chamfer', parent: { node: 1, side: 'solid' }, edges: [topFront], distance: 1.5 });
      return {
        ...doc,
        drawing: {
          sheet: 'A4',
          projection: 'third',
          hidden: true,
          dimensions: [],
          edgeConditions: [
            {
              id: 'ec_1',
              view: 'top',
              edge: { edge: topBack, near: [24, 32, 14] },
              place: [24, 40],
              sign: '-',
              direction: 'any',
              lowerMm: 0.2,
              upperMm: 0.5,
            },
          ],
        },
      };
    },
    applyEdit: (before) =>
      withNode(before, {
        kind: 'hole',
        parent: { node: 2, side: 'solid' },
        center: [24, 16],
        radius: 3.5,
        to: 'through',
      }),
  },

  // 5. Feature add on concentric bore mate (plate thickness + offset hole)
  {
    id: 'feature-add-offset-hole-concentric-mate',
    title: 'Add second offset hole on plate with concentric pin mate',
    description: 'Adds a second through-hole away from the mated primary bore and verifies concentric mate survival.',
    editOp: 'feature_add',
    domain: 'assembly',
    expectedKinds: ['mate'],
    buildBefore: () => {
      const doc = makePlateWithHoleDoc(12, 5);
      const baseFaces = tablesFor(doc)('base') ?? {};
      const boreFace = Object.entries(baseFaces).find(([, f]) => f.kind === 'cylinder' && !f.outer)?.[0];
      if (!boreFace) throw new Error('Failed to locate bore face for concentric mate fixture');
      const pin = addPart(doc, { name: 'Pin', doc: cylinderPart(5, 24), position: [25, 20, -6] });
      return addMate(pin.doc, {
        kind: 'concentric',
        a: { part: 'base', face: boreFace },
        b: { part: pin.id, face: 'n1.side0' },
      }).doc;
    },
    applyEdit: (before) =>
      withNode(before, {
        kind: 'hole',
        parent: { node: 2, side: 'solid' },
        center: [40, 30],
        radius: 3,
        to: 'through',
      }),
  },

  // 6. Feature delete: deleting upstream boss breaks mate on boss top face (face_consumed repro)
  {
    id: 'feature-delete-boss-breaks-mate',
    title: 'Delete upstream boss pad referenced by assembly mate',
    description: 'Deletes the unioned boss pad whose top face anchors a cap mate, reproducing face_consumed.',
    editOp: 'feature_delete',
    domain: 'assembly',
    expectedKinds: ['mate'],
    buildBefore: () => {
      const doc = makePlateWithBossDoc(12);
      const baseFaces = tablesFor(doc)('base') ?? {};
      const bossTop = Object.entries(baseFaces).find(
        ([, f]) => f.kind === 'plane' && f.normal[2] > 0.9 && Math.abs(f.point[2] - 22) < 1e-3,
      )?.[0];
      if (!bossTop) throw new Error('Failed to find boss top face at z=22');
      const cap = addPart(doc, { name: 'BossCap', doc: rectanglePart(18, 14, 6), position: [21, 13, 22] });
      return addMate(cap.doc, {
        kind: 'coincident',
        a: { part: 'base', face: bossTop },
        b: { part: cap.id, face: 'n1.bottom' },
      }).doc;
    },
    applyEdit: (before) => ({
      ...before,
      nodes: before.nodes.slice(0, 2),
    }),
  },

  // 7. Feature delete: deleting through-hole on part A breaks single-sided concentric mate (face_consumed repro)
  {
    id: 'feature-delete-hole-breaks-concentric-mate',
    title: 'Delete mated through-hole on base plate while pin remains intact',
    description: 'Deletes the cylindrical bore on part A referenced by a concentric mate while part B pin survives, reproducing single-sided face_consumed.',
    editOp: 'feature_delete',
    domain: 'assembly',
    expectedKinds: ['mate'],
    buildBefore: () => {
      const doc = makePlateWithHoleDoc(12, 5);
      const baseFaces = tablesFor(doc)('base') ?? {};
      const boreFace = Object.entries(baseFaces).find(([, f]) => f.kind === 'cylinder' && !f.outer)?.[0];
      if (!boreFace) throw new Error('Failed to locate bore face for single-sided delete fixture');
      const pin = addPart(doc, { name: 'Pin', doc: cylinderPart(5, 24), position: [25, 20, -6] });
      return addMate(pin.doc, {
        kind: 'concentric',
        a: { part: 'base', face: boreFace },
        b: { part: pin.id, face: 'n1.side0' },
      }).doc;
    },
    applyEdit: (before) => ({
      ...before,
      nodes: before.nodes.slice(0, 2),
    }),
  },

  // 8. Feature delete: deleting through-hole breaks drawing diameter dimension (face_consumed repro)
  {
    id: 'feature-delete-hole-breaks-dim',
    title: 'Delete circular through-hole referenced by drawing diameter dimension',
    description: 'Deletes a through-hole whose circular rim is measured by a drawing diameter dimension.',
    editOp: 'feature_delete',
    domain: 'drawing',
    expectedKinds: ['dimension'],
    buildBefore: () => {
      const doc = makePlateWithHoleDoc(10, 6);
      const ev = evaluateDoc(doc, 1);
      if (!ev.ok) throw new Error('feature-delete-hole-breaks-dim eval failed');
      const rim = firstMatchingEdge(
        ev.bodies[0],
        (e) => !e.straight && e.nativeCircle !== undefined && Math.abs(e.nativeCircle.radius - 6) < 0.05 && Math.abs(e.nativeCircle.centre[2] - 10) < 0.05,
      );
      return {
        ...doc,
        drawing: {
          sheet: 'A4',
          projection: 'third',
          hidden: true,
          dimensions: [
            { id: 'dim_bore', view: 'top', kind: 'diameter', edge: rim, near: [31, 20, 10], place: [40, 34] },
          ],
        },
      };
    },
    applyEdit: (before) => ({
      ...before,
      nodes: before.nodes.slice(0, 2),
    }),
  },

  // 8. Feature suppress: suppressing hole breaks downstream fillet on hole rim (face_consumed repro)
  {
    id: 'feature-suppress-hole-breaks-fillet',
    title: 'Suppress hole referenced by downstream rim fillet',
    description: 'Suppresses a through-hole while a downstream fillet still references its top circular rim edge.',
    editOp: 'feature_suppress',
    domain: 'part',
    expectedKinds: ['feature'],
    buildBefore: () => {
      let doc = makePlateWithHoleDoc(10, 6);
      const ev = evaluateDoc(doc, 1);
      if (!ev.ok) throw new Error('feature-suppress-hole-breaks-fillet eval failed');
      const rim = firstMatchingEdge(
        ev.bodies[0],
        (e) => !e.straight && e.nativeCircle !== undefined && Math.abs(e.nativeCircle.radius - 6) < 0.05 && Math.abs(e.nativeCircle.centre[2] - 10) < 0.05,
      );
      doc = withNode(doc, { kind: 'fillet', parent: { node: 2, side: 'solid' }, edges: [rim], radius: 1 });
      return doc;
    },
    applyEdit: (before) => ({
      ...before,
      nodes: before.nodes.map((n, i) => (i === 2 ? { ...n, suppressed: true } : n)),
    }),
  },

  // 9. Feature reorder: swap hole before vertical-edge fillet while preserving linear dimension
  {
    id: 'feature-reorder-hole-before-fillet',
    title: 'Reorder center through-hole ahead of vertical corner fillet',
    description: 'Moves a through-hole before an outer-edge fillet in history and measures feature and dimension survival.',
    editOp: 'feature_reorder',
    domain: 'part',
    expectedKinds: ['feature', 'dimension'],
    buildBefore: () => {
      let doc = rectanglePart(44, 30, 14);
      const ev0 = evaluateDoc(doc, 1);
      if (!ev0.ok) throw new Error('feature-reorder-hole-before-fillet eval failed');
      const vertEdge = firstMatchingEdge(
        ev0.bodies[0],
        (e) => e.straight && Math.abs(e.a[0] - 44) < 1e-3 && Math.abs(e.b[0] - 44) < 1e-3 && Math.abs(e.a[1] - 30) < 1e-3 && Math.abs(e.b[1] - 30) < 1e-3,
      );
      doc = withNode(doc, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [vertEdge], radius: 3 });
      doc = withNode(doc, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [22, 15], radius: 4, to: 'through' });
      return makeLinearTopDimensionDoc(doc);
    },
    applyEdit: (before) => {
      const filletNode = before.nodes[2];
      const holeNode = before.nodes[3];
      if (filletNode.kind !== 'fillet' || holeNode.kind !== 'hole') return before;
      return {
        ...before,
        nodes: [
          before.nodes[0],
          before.nodes[1],
          { ...holeNode, parent: { node: 1, side: 'solid' } },
          { ...filletNode, parent: { node: 2, side: 'solid' } },
        ],
      };
    },
  },

  // 10. Sketch topology edit: 4-edge rectangle polygon -> 5-edge chamfered polygon with fillet & drawing dim
  {
    id: 'sketch-topology-edit-rect-to-pentagon-part',
    title: 'Insert chamfered corner vertex into polygon sketch with downstream fillet',
    description: 'Changes a 4-vertex polygon sketch to 5 vertices (renumbering side edges) and measures rematch survival.',
    editOp: 'sketch_topology_edit',
    domain: 'part',
    expectedKinds: ['feature', 'dimension'],
    buildBefore: () => {
      let doc = makePolygonExtrudeDoc([[-20, -15], [20, -15], [20, 15], [-20, 15]], 18);
      const ev0 = evaluateDoc(doc, 1);
      if (!ev0.ok) throw new Error('sketch-topology-edit-rect-to-pentagon-part eval failed');
      const rightVert = firstMatchingEdge(
        ev0.bodies[0],
        (e) => e.straight && Math.abs(e.a[0] - 20) < 1e-3 && Math.abs(e.b[0] - 20) < 1e-3 && Math.abs(e.a[1] - 15) < 1e-3 && Math.abs(e.b[1] - 15) < 1e-3,
      );
      doc = withNode(doc, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [rightVert], radius: 2 });
      return makeLinearTopDimensionDoc(doc);
    },
    applyEdit: (before) => ({
      ...before,
      nodes: before.nodes.map((n, i) =>
        i === 0 && n.kind === 'sketch' && n.profile === 'polygon'
          ? { ...n, points: [[-20, -10], [-14, -15], [20, -15], [20, 15], [-20, 15]] }
          : n,
      ),
    }),
  },

  // 11. Sketch topology edit on assembly mate (renumbers side faces; tests mate rematch + sig refresh!)
  {
    id: 'sketch-topology-edit-assembly-mate-renumber',
    title: 'Insert corner bevel in mated polygon base renumbering side faces',
    description: 'Renumbers side faces on a polygon base mated on +X side face; verifies TopoKey v2 mate rematch and sig refresh.',
    editOp: 'sketch_topology_edit',
    domain: 'assembly',
    expectedKinds: ['mate'],
    buildBefore: () => {
      const doc = makePolygonExtrudeDoc([[-20, -15], [20, -15], [20, 15], [-20, 15]], 20);
      const baseFaces = tablesFor(doc)('base') ?? {};
      const posXFace = Object.entries(baseFaces).find(
        ([, f]) => f.kind === 'plane' && f.normal[0] > 0.9 && Math.abs(f.point[0] - 20) < 1e-3,
      )?.[0];
      if (!posXFace) throw new Error('Failed to locate +X face on polygon base');
      const block = addPart(doc, { name: 'SideBlock', doc: rectanglePart(10, 20, 16), position: [20, -10, 2] });
      const blockFaces = tablesFor(block.doc)(block.id) ?? {};
      const negXFace = Object.entries(blockFaces).find(
        ([, f]) => f.kind === 'plane' && f.normal[0] < -0.9,
      )?.[0];
      if (!negXFace) throw new Error('Failed to locate -X face on side block');
      return addMate(block.doc, {
        kind: 'coincident',
        a: { part: 'base', face: posXFace },
        b: { part: block.id, face: negXFace },
      }).doc;
    },
    applyEdit: (before) => ({
      ...before,
      nodes: before.nodes.map((n, i) =>
        i === 0 && n.kind === 'sketch' && n.profile === 'polygon'
          ? { ...n, points: [[-20, -10], [-14, -15], [20, -15], [20, 15], [-20, 15]] }
          : n,
      ),
    }),
  },

  // 12. Both sides broken mate deadlock repro (deleting cylindrical bores on BOTH mated parts)
  {
    id: 'assembly-both-sides-broken-mate-deadlock',
    title: 'Delete mated cylindrical features on both assembly parts simultaneously',
    description: 'Removes the mated cylindrical bore on part A and cylindrical boss on part B simultaneously, reproducing both_sides_broken.',
    editOp: 'feature_delete',
    domain: 'assembly',
    expectedKinds: ['mate'],
    buildBefore: () => {
      const doc = makePlateWithHoleDoc(12, 5);
      const baseFaces = tablesFor(doc)('base') ?? {};
      const boreFace = Object.entries(baseFaces).find(([, f]) => f.kind === 'cylinder' && !f.outer)?.[0];
      if (!boreFace) throw new Error('Failed to locate base bore face for both-sides-broken fixture');

      // Part B: rectangular block with a unioned cylindrical peg
      let pegPart = rectanglePart(30, 30, 8);
      pegPart = withNode(pegPart, {
        kind: 'sketch',
        profile: 'circle',
        center: [15, 15],
        radius: 5,
        plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      });
      pegPart = withNode(pegPart, { kind: 'extrude', sketch: 2, height: 14 });
      pegPart = withNode(pegPart, {
        kind: 'union',
        left: { node: 1, side: 'solid' },
        right: { node: 3, side: 'solid' },
      });
      const added = addPart(doc, { name: 'PegBlock', doc: pegPart, position: [10, 5, 12] });
      const pegFaces = tablesFor(added.doc)(added.id) ?? {};
      const pegCyl = Object.entries(pegFaces).find(([, f]) => f.kind === 'cylinder' && f.outer)?.[0];
      if (!pegCyl) throw new Error('Failed to locate peg cylinder face');
      return addMate(added.doc, {
        kind: 'concentric',
        a: { part: 'base', face: boreFace },
        b: { part: added.id, face: pegCyl },
      }).doc;
    },
    applyEdit: (before) => ({
      ...before,
      nodes: before.nodes.slice(0, 2),
      instances: (before.instances ?? []).map((inst) => ({
        ...inst,
        doc: { ...inst.doc, nodes: inst.doc.nodes.slice(0, 2) },
      })),
    }),
  },
];

export const DEFAULT_REFERENCE_SURVIVAL_CORPUS: readonly ReferenceSurvivalCaseSpec[] = Object.freeze(DEFAULT_CORPUS_CASES);

function inferFailureMode(
  editOp: HistoryEditOperation,
  kind: ReferenceSurvivalKind,
  diagnostic: string | undefined,
  candidateCount: number,
  bothSidesBroken: boolean,
): ReferenceFailureMode {
  if (bothSidesBroken) return 'both_sides_broken';
  const msg = (diagnostic ?? '').toLowerCase();
  if (msg.includes('split') || msg.includes('fragment')) return 'face_split';
  if (candidateCount >= 2 || msg.includes('ambiguous') || msg.includes('one of')) return 'ambiguous_candidate';
  if (editOp === 'feature_delete' || editOp === 'feature_suppress') return 'face_consumed';
  if (editOp === 'feature_reorder' || editOp === 'sketch_topology_edit') return 'topology_id_drift';
  if (kind === 'mate' && msg.includes('missing')) return 'missing_entity';
  return 'missing_entity';
}

async function evaluateSingleCorpusCase(
  spec: ReferenceSurvivalCaseSpec,
): Promise<ReferenceSurvivalMeasurement[]> {
  const evaluate = makeEvalFn();
  const rawBefore = spec.buildBefore();
  const beforeEval = await evaluate(rawBefore);
  const beforeBodies = bodiesOfEval(beforeEval);
  const beforeSigned = await refreshSignatures(captureSignatures(rawBefore, beforeBodies), beforeBodies, evaluate);

  const beforeRefs = referencesOf(beforeSigned, true).refs;
  const editedRaw = spec.applyEdit(beforeSigned);

  const measurements: ReferenceSurvivalMeasurement[] = [];

  // 1. Evaluate assembly mates via rematchAssemblyMatesV2 + signature-bypass check
  const hasMates = (beforeSigned.mates?.length ?? 0) > 0;
  let workingDoc = editedRaw;
  if (hasMates) {
    const mateRes = rematchAssemblyMatesV2(beforeSigned, editedRaw);
    workingDoc = mateRes.doc;
    const afterTables = tablesFor(workingDoc);
    const brokenDiagByKey = new Map(
      mateRes.brokenDiagnostics.map((d) => [`${d.mateId}:${d.end}`, d]),
    );
    for (const rep of mateRes.reports) {
      const mateBefore = beforeSigned.mates?.find((m) => m.id === rep.mateId);
      const mateAfter = workingDoc.mates?.find((m) => m.id === rep.mateId);
      const refBefore = mateBefore ? (rep.end === 'a' ? mateBefore.a : mateBefore.b) : undefined;
      const refAfter = mateAfter ? (rep.end === 'a' ? mateAfter.a : mateAfter.b) : undefined;
      const liveFace = rep.newFaceKey ? afterTables(rep.partId)?.[rep.newFaceKey] : undefined;

      // Detect sig_bypass: stored sig existed before edit, reference survived/retargeted, and
      // live face geometry moved or face key changed, yet stored sig stayed stale!
      let sigBypassed = false;
      let sigRefreshed = false;
      if (rep.status !== 'broken' && refBefore?.sig && refAfter?.sig && liveFace) {
        const beforeSigJson = JSON.stringify(refBefore.sig);
        const afterSigJson = JSON.stringify(refAfter.sig);
        const liveAnchor: readonly [number, number, number] =
          liveFace.kind === 'slot'
            ? [(liveFace.point[0] + liveFace.end[0]) / 2, (liveFace.point[1] + liveFace.end[1]) / 2, (liveFace.point[2] + liveFace.end[2]) / 2]
            : liveFace.kind === 'line'
              ? [liveFace.point[0] + (liveFace.axis[0] * liveFace.length) / 2, liveFace.point[1] + (liveFace.axis[1] * liveFace.length) / 2, liveFace.point[2] + (liveFace.axis[2] * liveFace.length) / 2]
              : liveFace.point;
        const pointMoved = Math.hypot(
          liveAnchor[0] - refBefore.sig.p[0],
          liveAnchor[1] - refBefore.sig.p[1],
          liveAnchor[2] - refBefore.sig.p[2],
        ) > 1e-4;
        const afterStillStale = Math.hypot(
          liveAnchor[0] - refAfter.sig.p[0],
          liveAnchor[1] - refAfter.sig.p[1],
          liveAnchor[2] - refAfter.sig.p[2],
        ) > 1e-4;
        if (afterStillStale || (pointMoved && afterSigJson === beforeSigJson)) {
          sigBypassed = true;
        } else {
          sigRefreshed = true;
        }
      }

      const bDiag = brokenDiagByKey.get(`${rep.mateId}:${rep.end}`);
      const outcome: ReferenceSurvivalOutcome =
        rep.status === 'preserved' ? 'survived' : rep.status === 'retargeted' ? 'rematched' : 'broken';
      const failureMode: ReferenceFailureMode | undefined =
        sigBypassed
          ? 'sig_bypass'
          : outcome === 'broken'
            ? inferFailureMode(
                spec.editOp,
                'mate',
                bDiag?.reason ?? rep.diagnostic,
                rep.topCandidates.length,
                Boolean(bDiag?.bothSidesBroken),
              )
            : undefined;

      measurements.push({
        caseId: spec.id,
        editOp: spec.editOp,
        kind: 'mate',
        where: `mate ${rep.mateId}.${rep.end}`,
        beforeRef: `${rep.partId}:${rep.oldFaceKey}`,
        afterRef: rep.newFaceKey ? `${rep.partId}:${rep.newFaceKey}` : null,
        outcome,
        ...(failureMode ? { failureMode } : {}),
        sigRefreshed,
        sigBypassed,
        ...(bDiag?.reason ?? rep.diagnostic ? { diagnostic: bDiag?.reason ?? rep.diagnostic } : {}),
      });
    }
  }

  // 2. Evaluate non-mate references (feature, dimension, drawing) via rematchNames + verifyReferences
  const nonMateBefore = beforeRefs.filter((r) => !r.where.startsWith('mate '));
  if (nonMateBefore.length > 0) {
    const rematchRes = await rematchNames(beforeSigned, workingDoc, evaluate);
    let docAfterRematch = workingDoc;
    let rematchError: string | undefined;
    const rematchedByNodeAndFrom = new Map<string, string>();
    if ('error' in rematchRes) {
      rematchError = rematchRes.error;
    } else {
      docAfterRematch = rematchRes.doc;
      for (const ch of rematchRes.changes) {
        rematchedByNodeAndFrom.set(`${ch.node}|${ch.from}`, ch.to);
      }
    }

    const afterEval = await evaluate(docAfterRematch);
    const afterBodies = bodiesOfEval(afterEval);
    const verified = await verifyReferences(docAfterRematch, afterBodies, evaluate, undefined, { preserveAgentRematch: true });
    const verifiedRefs = referencesOf(verified.doc, true).refs;
    const problemByWhereAndName = new Map(
      verified.problems.map((p) => [`${p.where}|${p.name}`, p]),
    );
    const changeByWhereAndWas = new Map(
      verified.changes.map((c) => [`${c.where}|${c.was}`, c]),
    );

    for (const beforeRef of nonMateBefore) {
      const kind = classifyWhereKind(beforeRef.where);
      const rematchedTo = beforeRef.node !== null
        ? rematchedByNodeAndFrom.get(`${beforeRef.node}|${beforeRef.name}`)
        : undefined;
      const expectedAfterName = rematchedTo ?? beforeRef.name;

      // Match against post-verify references by kind/where/name (handling feature reorder node-index shift cleanly)
      const matchedVerifiedRef =
        verifiedRefs.find((r) => r.where === beforeRef.where && (r.name === expectedAfterName || r.was === beforeRef.name))
        ?? (spec.editOp === 'feature_reorder' && beforeRef.node !== null
          ? verifiedRefs.find((r) => r.node !== null && r.edge === beforeRef.edge && (r.name === expectedAfterName || r.was === beforeRef.name))
          : undefined);

      const prob =
        problemByWhereAndName.get(`${beforeRef.where}|${expectedAfterName}`)
        ?? (matchedVerifiedRef ? problemByWhereAndName.get(`${matchedVerifiedRef.where}|${matchedVerifiedRef.name}`) : undefined);
      const verChange =
        changeByWhereAndWas.get(`${beforeRef.where}|${expectedAfterName}`)
        ?? (matchedVerifiedRef ? changeByWhereAndWas.get(`${matchedVerifiedRef.where}|${beforeRef.name}`) : undefined);

      let outcome: ReferenceSurvivalOutcome;
      let afterRef: string | null;
      let diagnostic: string | undefined;
      let candidateCount = 0;

      if (prob) {
        outcome = 'broken';
        afterRef = null;
        candidateCount = prob.candidates.length;
        diagnostic = prob.candidates.length > 0
          ? `Ambiguous verification for "${prob.name}" (candidates: ${prob.candidates.join(', ')})`
          : `Missing reference "${prob.name}" at ${prob.where}`;
      } else if (rematchError && beforeRef.node !== null && rematchError.includes(`"${beforeRef.name}"`)) {
        outcome = 'broken';
        afterRef = null;
        diagnostic = rematchError;
      } else if (!matchedVerifiedRef) {
        outcome = 'broken';
        afterRef = null;
        diagnostic = `Reference "${beforeRef.name}" at ${beforeRef.where} disappeared after ${spec.editOp}`;
      } else if (rematchedTo || verChange || matchedVerifiedRef.rematched || matchedVerifiedRef.name !== beforeRef.name) {
        outcome = 'rematched';
        afterRef = verChange?.now ?? matchedVerifiedRef.name;
        diagnostic = `Rematched "${beforeRef.name}" -> "${afterRef}"`;
      } else {
        outcome = 'survived';
        afterRef = matchedVerifiedRef.name;
      }

      const sigBypassed = outcome !== 'broken' && (!beforeRef.sig || !matchedVerifiedRef?.sig);
      const sigRefreshed = outcome !== 'broken' && Boolean(matchedVerifiedRef?.sig);
      const failureMode: ReferenceFailureMode | undefined =
        sigBypassed
          ? 'sig_bypass'
          : outcome === 'broken'
            ? inferFailureMode(spec.editOp, kind, diagnostic, candidateCount, false)
            : undefined;

      measurements.push({
        caseId: spec.id,
        editOp: spec.editOp,
        kind,
        where: beforeRef.where,
        beforeRef: beforeRef.name,
        afterRef,
        outcome,
        ...(failureMode ? { failureMode } : {}),
        sigRefreshed,
        sigBypassed,
        ...(diagnostic ? { diagnostic } : {}),
      });
    }
  }

  return measurements;
}

function finalizeCounts(m: { total: number; survived: number; rematched: number; broken: number }): SurvivalCounts {
  return Object.freeze({
    total: m.total,
    survived: m.survived,
    rematched: m.rematched,
    broken: m.broken,
    survivalRate: m.total === 0 ? 1 : roundRate((m.survived + m.rematched) / m.total),
    strictSurvivalRate: m.total === 0 ? 1 : roundRate(m.survived / m.total),
  });
}

/**
 * Executes the live B-Rep history-edit reference survival corpus and returns exact survival
 * metrics across reference kinds, edit operations, failure-mode taxonomy, and minimal repros.
 */
export async function measureReferenceSurvivalCorpus(
  cases: readonly ReferenceSurvivalCaseSpec[] = DEFAULT_REFERENCE_SURVIVAL_CORPUS,
): Promise<ReferenceSurvivalCorpusReport> {
  const seenCaseIds = new Set<string>();
  const executedCaseIds: string[] = [];
  for (const spec of cases) {
    if (typeof spec.id !== 'string' || spec.id.trim().length === 0) {
      throw new RangeError('[INVALID_CORPUS_CASE] Corpus case id must be a non-empty string.');
    }
    if (seenCaseIds.has(spec.id)) {
      throw new RangeError(`[DUPLICATE_CORPUS_CASE] Duplicate corpus case id "${spec.id}".`);
    }
    if (!ALL_EDIT_OP_SET.has(spec.editOp)) {
      throw new RangeError(`[INVALID_EDIT_OP] Unknown editOp "${String(spec.editOp)}" on corpus case "${spec.id}".`);
    }
    seenCaseIds.add(spec.id);
    executedCaseIds.push(spec.id);
  }

  const measurements: ReferenceSurvivalMeasurement[] = [];
  for (const spec of cases) {
    const rows = await evaluateSingleCorpusCase(spec);
    measurements.push(...rows);
  }

  const kindRaw: Record<ReferenceSurvivalKind, { total: number; survived: number; rematched: number; broken: number }> = {
    mate: { total: 0, survived: 0, rematched: 0, broken: 0 },
    dimension: { total: 0, survived: 0, rematched: 0, broken: 0 },
    drawing: { total: 0, survived: 0, rematched: 0, broken: 0 },
    feature: { total: 0, survived: 0, rematched: 0, broken: 0 },
  };
  const opRaw: Record<HistoryEditOperation, { total: number; survived: number; rematched: number; broken: number }> = {
    dimension_resize: { total: 0, survived: 0, rematched: 0, broken: 0 },
    feature_add: { total: 0, survived: 0, rematched: 0, broken: 0 },
    feature_delete: { total: 0, survived: 0, rematched: 0, broken: 0 },
    feature_suppress: { total: 0, survived: 0, rematched: 0, broken: 0 },
    feature_reorder: { total: 0, survived: 0, rematched: 0, broken: 0 },
    sketch_topology_edit: { total: 0, survived: 0, rematched: 0, broken: 0 },
  };

  let survived = 0;
  let rematched = 0;
  let broken = 0;
  let sigBypassCount = 0;
  const fmMap = new Map<ReferenceFailureMode, Set<string>>();
  const fmCount = new Map<ReferenceFailureMode, number>();
  const caseStats = new Map<string, {
    title: string;
    editOp: HistoryEditOperation;
    failureModes: Set<ReferenceFailureMode>;
    broken: number;
    rematched: number;
    survived: number;
  }>();
  for (const c of cases) {
    caseStats.set(c.id, {
      title: c.title,
      editOp: c.editOp,
      failureModes: new Set(),
      broken: 0,
      rematched: 0,
      survived: 0,
    });
  }

  for (const m of measurements) {
    kindRaw[m.kind].total += 1;
    kindRaw[m.kind][m.outcome] += 1;
    opRaw[m.editOp].total += 1;
    opRaw[m.editOp][m.outcome] += 1;
    if (m.outcome === 'survived') survived += 1;
    else if (m.outcome === 'rematched') rematched += 1;
    else broken += 1;
    if (m.sigBypassed) sigBypassCount += 1;

    const cs = caseStats.get(m.caseId);
    if (cs) {
      cs[m.outcome] += 1;
      if (m.failureMode) cs.failureModes.add(m.failureMode);
    }
    if (m.failureMode) {
      fmCount.set(m.failureMode, (fmCount.get(m.failureMode) ?? 0) + 1);
      let s = fmMap.get(m.failureMode);
      if (!s) { s = new Set(); fmMap.set(m.failureMode, s); }
      s.add(m.caseId);
    }
  }

  const byKind = Object.freeze(
    Object.fromEntries(ALL_KINDS.map((k) => [k, finalizeCounts(kindRaw[k])])) as Record<ReferenceSurvivalKind, SurvivalCounts>,
  );
  const byEditOp = Object.freeze(
    Object.fromEntries(ALL_EDIT_OPS.map((op) => [op, finalizeCounts(opRaw[op])])) as Record<HistoryEditOperation, SurvivalCounts>,
  );

  const failureModes: FailureModeRepro[] = [...fmMap.entries()]
    .map(([failureMode, ids]) => {
      const sortedIds = [...ids].sort((a, b) => a.localeCompare(b));
      const meta = FAILURE_MODE_META[failureMode];
      return Object.freeze({
        failureMode,
        priority: meta.priority,
        count: fmCount.get(failureMode) ?? sortedIds.length,
        caseIds: Object.freeze(sortedIds),
        minimalReproCaseId: sortedIds[0],
        summary: meta.summary,
        recommendedFix: meta.recommendedFix,
      });
    })
    .sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || b.count - a.count || a.failureMode.localeCompare(b.failureMode));

  const repros: MinimalReproDescriptor[] = [...caseStats.entries()]
    .filter(([, st]) => st.broken > 0 || st.failureModes.size > 0)
    .map(([caseId, st]) => Object.freeze({
      caseId,
      title: st.title,
      editOp: st.editOp,
      failureModes: Object.freeze([...st.failureModes].sort((a, b) => a.localeCompare(b))),
      brokenCount: st.broken,
      rematchedCount: st.rematched,
      survivedCount: st.survived,
    }));

  const totalReferences = measurements.length;
  return Object.freeze({
    schema: REFERENCE_SURVIVAL_SCHEMA,
    caseCount: cases.length,
    caseIds: Object.freeze(executedCaseIds),
    totalReferences,
    survived,
    rematched,
    broken,
    survivalRate: totalReferences === 0 ? 1 : roundRate((survived + rematched) / totalReferences),
    strictSurvivalRate: totalReferences === 0 ? 1 : roundRate(survived / totalReferences),
    sigBypassCount,
    byKind,
    byEditOp,
    measurements: Object.freeze(measurements),
    failureModes: Object.freeze(failureModes),
    repros: Object.freeze(repros),
  });
}

/**
 * Locked deterministic release baseline for `DEFAULT_REFERENCE_SURVIVAL_CORPUS` (`#4825`).
 * Non-destructive history edits (`dimension_resize`, `feature_add`, `feature_reorder`,
 * `sketch_topology_edit`) must maintain 100% survival and zero `sig_bypass` regressions.
 */
export const REFERENCE_SURVIVAL_BASELINE_V1: ReferenceSurvivalBaseline = Object.freeze({
  schema: REFERENCE_SURVIVAL_SCHEMA,
  version: 1,
  minSurvivalRate: 0.82,
  minStrictSurvivalRate: 0.65,
  maxSigBypassCount: 0,
  expectedCaseIds: Object.freeze(DEFAULT_REFERENCE_SURVIVAL_CORPUS.map((c) => c.id)),
  perKindMinSurvivalRate: Object.freeze({
    mate: 0.78,
    dimension: 0.88,
    drawing: 1.0,
    feature: 0.80,
  }),
  perEditOpMinSurvivalRate: Object.freeze({
    dimension_resize: 1.0,
    feature_add: 1.0,
    feature_reorder: 1.0,
    sketch_topology_edit: 1.0,
  }),
});

/** Compares a live `ReferenceSurvivalCorpusReport` against a locked release baseline. */
export function compareReferenceSurvivalBaselines(
  baseline: ReferenceSurvivalBaseline,
  current: ReferenceSurvivalCorpusReport,
): ReferenceSurvivalBaselineComparison {
  const baseMinSurvival = assertValidRate('baseline.minSurvivalRate', baseline.minSurvivalRate);
  const baseMinStrict = assertValidRate('baseline.minStrictSurvivalRate', baseline.minStrictSurvivalRate);
  const baseMaxBypass = assertValidNonNegativeInt('baseline.maxSigBypassCount', baseline.maxSigBypassCount);

  const curSurvival = assertValidRate('current.survivalRate', current.survivalRate);
  const curStrict = assertValidRate('current.strictSurvivalRate', current.strictSurvivalRate);
  const curBypass = assertValidNonNegativeInt('current.sigBypassCount', current.sigBypassCount);

  const regressions: string[] = [];
  const improvements: string[] = [];

  const deltaSurvivalRate = roundRate(curSurvival - baseMinSurvival);
  const deltaStrictSurvivalRate = roundRate(curStrict - baseMinStrict);
  const deltaSigBypass = curBypass - baseMaxBypass;

  if (curSurvival < baseMinSurvival - 1e-6) {
    regressions.push(`Overall survivalRate ${curSurvival} < baseline ${baseMinSurvival}`);
  } else if (deltaSurvivalRate > 0.01) {
    improvements.push(`Overall survivalRate improved by +${deltaSurvivalRate} above baseline`);
  }

  if (curStrict < baseMinStrict - 1e-6) {
    regressions.push(`Overall strictSurvivalRate ${curStrict} < baseline ${baseMinStrict}`);
  }

  if (curBypass > baseMaxBypass) {
    regressions.push(`sigBypassCount ${curBypass} > max allowed ${baseMaxBypass}`);
  }

  const seenCases = new Set<string>(
    Array.isArray(current.caseIds)
      ? current.caseIds
      : current.measurements.map((m) => m.caseId),
  );
  for (const id of baseline.expectedCaseIds) {
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new RangeError('[INVALID_CORPUS_CASE] baseline.expectedCaseIds entries must be non-empty strings.');
    }
    if (!seenCases.has(id)) {
      regressions.push(`Missing baseline corpus case "${id}" in measurement report`);
    }
  }

  for (const [rawKind, minRate] of Object.entries(baseline.perKindMinSurvivalRate ?? {})) {
    if (!ALL_KIND_SET.has(rawKind)) {
      throw new RangeError(`[INVALID_SURVIVAL_KIND] Unknown or forbidden reference kind "${rawKind}" in baseline.perKindMinSurvivalRate.`);
    }
    if (minRate === undefined) continue;
    const validMin = assertValidRate(`baseline.perKindMinSurvivalRate["${rawKind}"]`, minRate);
    const kind = rawKind as ReferenceSurvivalKind;
    if (!Object.prototype.hasOwnProperty.call(current.byKind, kind)) {
      throw new RangeError(`[INVALID_SURVIVAL_KIND] Missing kind "${kind}" in current.byKind.`);
    }
    const actual = assertValidRate(`current.byKind["${kind}"].survivalRate`, current.byKind[kind].survivalRate);
    if (actual < validMin - 1e-6) {
      regressions.push(`Kind "${kind}" survivalRate ${actual} < baseline ${validMin}`);
    }
  }

  for (const [rawOp, minRate] of Object.entries(baseline.perEditOpMinSurvivalRate ?? {})) {
    if (!ALL_EDIT_OP_SET.has(rawOp)) {
      throw new RangeError(`[INVALID_EDIT_OP] Unknown or forbidden edit operation "${rawOp}" in baseline.perEditOpMinSurvivalRate.`);
    }
    if (minRate === undefined) continue;
    const validMin = assertValidRate(`baseline.perEditOpMinSurvivalRate["${rawOp}"]`, minRate);
    const op = rawOp as HistoryEditOperation;
    if (!Object.prototype.hasOwnProperty.call(current.byEditOp, op)) {
      throw new RangeError(`[INVALID_EDIT_OP] Missing edit operation "${op}" in current.byEditOp.`);
    }
    const actual = assertValidRate(`current.byEditOp["${op}"].survivalRate`, current.byEditOp[op].survivalRate);
    if (actual < validMin - 1e-6) {
      regressions.push(`EditOp "${op}" survivalRate ${actual} < baseline ${validMin}`);
    }
  }

  return Object.freeze({
    regressed: regressions.length > 0,
    deltaSurvivalRate,
    deltaStrictSurvivalRate,
    deltaSigBypass,
    regressions: Object.freeze(regressions),
    improvements: Object.freeze(improvements),
  });
}

/** Formats a deterministic human/CI-readable summary of a corpus measurement report. */
export function formatReferenceSurvivalReport(report: ReferenceSurvivalCorpusReport): string {
  const lines: string[] = [
    `Reference Survival Corpus (${report.schema}): ${report.caseCount} cases, ${report.totalReferences} refs`,
    `  survived=${report.survived} rematched=${report.rematched} broken=${report.broken} survivalRate=${(report.survivalRate * 100).toFixed(1)}% strict=${(report.strictSurvivalRate * 100).toFixed(1)}% sigBypass=${report.sigBypassCount}`,
  ];
  for (const kind of ALL_KINDS) {
    const b = report.byKind[kind];
    if (b.total === 0) continue;
    lines.push(`  kind[${kind}]: ${b.survived} survived, ${b.rematched} rematched, ${b.broken} broken (${(b.survivalRate * 100).toFixed(1)}%)`);
  }
  for (const fm of report.failureModes) {
    lines.push(`  failure[${fm.priority}/${fm.failureMode}]: count=${fm.count} repro=${fm.minimalReproCaseId} cases=[${fm.caseIds.join(', ')}]`);
  }
  return lines.join('\n');
}
