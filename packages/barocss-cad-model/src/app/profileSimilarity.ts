/**
 * Studio local closed 2D profile similarity retrieval & provenance-preserving reuse (#215).
 *
 * - Read-only search (`searchStudioProfileSimilarity`) inspects the active document's closed 2D
 *   line/arc sketch profiles against an explicit local corpus without mutating `doc`, `doc.history`,
 *   or selection.
 * - Explicit copy reuse (`insertSimilarPartCopy`) adds a placed `PartInstance` with preserved
 *   provenance (`id`, `rev`, `source` including origin/license/confirmation/recipe) in one
 *   revision-guarded commit that survives Undo/Redo and `.bcad` Save/fresh Open.
 */
import { EXTENSION_KEYS, getExtension } from '../util/extensions';
import type { LoopSegment } from '../sketch/profile';
import type { PartInstance, SketchNode, StudioDoc } from '../doc/types';
import { revisionOf } from '../util/revision';
import { nextInstanceId } from '../assembly/takenIds';


const PROFILE_SIMILARITY_DESCRIPTOR_VERSION = 'profile-sim-v1';
const PROFILE_SIMILARITY_MANUFACTURING_NOTICE =
  'NOT FOR PRODUCTION — profile similarity ranks local geometric candidates only and does not certify part interchangeability, drawing accuracy, or manufacturing sign-off.';

export type ProfileSimilarityPoint2 = readonly [number, number];

export type ProfileSimilaritySegment =
  | { readonly kind: 'line'; readonly start: ProfileSimilarityPoint2; readonly end?: ProfileSimilarityPoint2 }
  | {
      readonly kind: 'arc';
      readonly start: ProfileSimilarityPoint2;
      readonly end?: ProfileSimilarityPoint2;
      readonly center: ProfileSimilarityPoint2;
      readonly direction: 'ccw' | 'cw';
    }
  | { readonly kind: string; readonly start?: ProfileSimilarityPoint2; readonly [key: string]: unknown };

export type ProfileSimilarityMode = 'original-size' | 'shape-only';

export type ProfileSimilarityRejectionCode =
  | 'UNKNOWN_UNITS'
  | 'UNSUPPORTED_GEOMETRY'
  | 'OPEN_PROFILE'
  | 'DEGENERATE_PROFILE'
  | 'SELF_INTERSECTING'
  | 'INVALID_HOLE';

export type ProfileSimilarityCandidateReason =
  | 'SIZE_MISMATCH'
  | 'MIRROR_ASYMMETRIC'
  | 'HOLE_COUNT_MISMATCH'
  | 'HOLE_POSITION_MISMATCH'
  | 'OUTLINE_SHAPE_MISMATCH'
  | 'NATIVE_UNVERIFIED';

export interface ProfileSimilarityInput {
  readonly docId: string;
  readonly profileId: string;
  readonly name: string;
  readonly sourceRevision: string;
  readonly units?: string;
  readonly outer: readonly ProfileSimilaritySegment[];
  readonly holes?: readonly (readonly ProfileSimilaritySegment[])[];
  readonly closed?: boolean;
  readonly license?: string | null;
  readonly origin?: 'local-doc' | 'local-library' | 'workspace-fixture';
  readonly confirmed?: boolean;
  readonly recipe?: string;
  readonly manufacturingStatus?: 'NOT_FOR_PRODUCTION' | 'HOLD';
}

export interface ProfileSimilarityExclusion {
  readonly docId: string;
  readonly profileId: string;
  readonly name: string;
  readonly sourceRevision: string;
  readonly code: ProfileSimilarityRejectionCode;
  readonly reason: string;
}

export interface ProfileSimilarityIndex {
  readonly descriptorVersion: string;
  readonly builtAtMs: number;
  readonly entries: readonly unknown[];
  readonly excluded: readonly ProfileSimilarityExclusion[];
  readonly metrics: {
    readonly buildMs: number;
    readonly totalInputCount: number;
    readonly indexedCount: number;
    readonly excludedCount: number;
  };
}

export interface ProfileSimilarityStaleEntry {
  readonly key: string;
  readonly docId: string;
  readonly profileId: string;
  readonly name: string;
  readonly indexedRevision: string;
  readonly currentRevision: string | null;
  readonly reason: 'DELETED' | 'REVISION_CHANGED';
}

export interface ProfileSimilarityAlignment {
  readonly rotationDeg: number;
  readonly translationMM: readonly [number, number];
  readonly scaleFactor: number;
}

export interface ProfileSimilarityCandidate {
  readonly key: string;
  readonly docId: string;
  readonly profileId: string;
  readonly name: string;
  readonly sourceRevision: string;
  readonly units: 'mm' | 'in';
  readonly license: string | null;
  readonly origin: 'local-doc' | 'local-library' | 'workspace-fixture';
  readonly confirmed: boolean;
  readonly recipe?: string;
  readonly manufacturingStatus: 'NOT_FOR_PRODUCTION' | 'HOLD';
  readonly coarseScore: number;
  readonly score: number;
  readonly verificationStatus: 'verified-match' | 'verified-non-match' | 'unverified';
  readonly unverifiedReason?: string;
  readonly rejectionReasons: readonly ProfileSimilarityCandidateReason[];
  readonly mirrorDetected: boolean;
  readonly mirrorScore: number;
  readonly alignment: ProfileSimilarityAlignment;
  readonly diff: Record<string, unknown>;
}

export interface ProfileSimilarityQueryOptions {
  readonly mode?: ProfileSimilarityMode;
  readonly threshold?: number;
  readonly maxResults?: number;
  readonly maxAllowedSamplingErrorMM?: number;
  readonly expectedDescriptorVersion?: string;
  readonly currentCorpusRevisions?: Readonly<Record<string, string | null>>;
  readonly currentQueryRevision?: string;
  readonly querySequence?: number;
  readonly latestQuerySequence?: number;
  readonly signal?: { readonly aborted: boolean };
  readonly forceNativeVerificationError?: string;
}

export interface ProfileSimilarityQueryResult {
  readonly status: 'ok' | 'stale-index' | 'stale-query' | 'cancelled' | 'invalid-query' | 'descriptor-mismatch';
  readonly statusCode?: string;
  readonly statusReason?: string;
  readonly mode: ProfileSimilarityMode;
  readonly threshold: number;
  readonly descriptorVersion: string;
  readonly querySequence: number;
  readonly manufacturingNotice: string;
  readonly queryProvenance: {
    readonly docId: string;
    readonly profileId: string;
    readonly name: string;
    readonly sourceRevision: string;
    readonly units?: string;
    readonly areaMM2?: number;
    readonly netAreaMM2?: number;
    readonly perimeterMM?: number;
    readonly holeCount?: number;
    readonly samplingErrorMM?: number;
  };
  readonly matches: readonly ProfileSimilarityCandidate[];
  readonly rejectedCandidates: readonly ProfileSimilarityCandidate[];
  readonly staleEntries: readonly ProfileSimilarityStaleEntry[];
  readonly excludedEntries: readonly ProfileSimilarityExclusion[];
  readonly metrics: {
    readonly coarseMs: number;
    readonly verifyMs: number;
    readonly totalMs: number;
    readonly evaluatedCount: number;
    readonly coarseCandidateCount: number;
    readonly verifiedCount?: number;
    readonly unverifiedCount?: number;
  };
}

export interface AiDiffProfileSimilarityExtension {
  readonly buildProfileSimilarityIndex?: (inputs: readonly ProfileSimilarityInput[]) => ProfileSimilarityIndex;
  readonly queryProfileSimilarity?: (
    index: ProfileSimilarityIndex,
    query: ProfileSimilarityInput,
    options?: ProfileSimilarityQueryOptions,
  ) => ProfileSimilarityQueryResult;
}

function requireProfileSimilarityExtension(): Required<AiDiffProfileSimilarityExtension> {
  const ext = getExtension<AiDiffProfileSimilarityExtension>(EXTENSION_KEYS.aiDiff);
  if (!ext?.buildProfileSimilarityIndex || !ext?.queryProfileSimilarity) {
    throw new Error(
      `Extension "${EXTENSION_KEYS.aiDiff}" is not registered with profile similarity methods. Call registerExtension("${EXTENSION_KEYS.aiDiff}", impl) first.`,
    );
  }
  return ext as Required<AiDiffProfileSimilarityExtension>;
}

export interface StudioSimilarityCorpusItem {
  readonly docId: string;
  readonly name: string;
  readonly doc?: StudioDoc;
  readonly units: 'mm' | 'in' | string;
  readonly license: string | null;
  readonly origin: 'local-doc' | 'local-library' | 'workspace-fixture';
  readonly confirmed: boolean;
  readonly recipe?: string;
  readonly manufacturingStatus?: 'NOT_FOR_PRODUCTION' | 'HOLD';
  /** Optional explicit profile override (used for inch fixtures or intentionally invalid/open profiles). */
  readonly explicitProfiles?: readonly ProfileSimilarityInput[];
  readonly deleted?: boolean;
}

export interface StudioProfileChoice {
  readonly profileId: string;
  readonly nodeIndex: number;
  readonly name: string;
  readonly segmentCount: number;
  readonly holeCount: number;
  readonly closed: boolean;
}

export interface StudioInsertSimilarResult {
  readonly ok: true;
  readonly doc: StudioDoc;
  readonly instance: PartInstance;
  readonly sourceRevision: string;
}

export interface StudioInsertSimilarError {
  readonly ok: false;
  readonly code: 'SIMILARITY_STALE_REVISION' | 'SIMILARITY_NO_SOURCE_DOC' | 'SIMILARITY_UNVERIFIED_CANDIDATE';
  readonly reason: string;
}

function makeSolidBracketDoc(
  outer: LoopSegment[],
  holes: LoopSegment[][] | undefined,
  thickness: number,
  _label: string,
): StudioDoc {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 2,
    units: 'mm',
    parameters: {},
    nodes: [
      {
        id: 'n0',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        profile: 'loop',
        segments: outer,
        ...(holes && holes.length > 0 ? { holes } : {}),
      },
      {
        id: 'n1',
        kind: 'extrude',
        sketch: 0,
        height: thickness,
      },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
  };
}

function transformPt(
  [x, y]: readonly [number, number],
  opts: { dx?: number; dy?: number; deg?: number; scale?: number; mirrorX?: boolean } = {},
): [number, number] {
  const { dx = 0, dy = 0, deg = 0, scale = 1, mirrorX = false } = opts;
  const rad = (deg * Math.PI) / 180;
  const sx = (mirrorX ? -x : x) * scale;
  const sy = y * scale;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [sx * c - sy * s + dx, sx * s + sy * c + dy];
}

function transformLoop(
  loop: readonly LoopSegment[],
  opts: { dx?: number; dy?: number; deg?: number; scale?: number; mirrorX?: boolean } = {},
): LoopSegment[] {
  const { mirrorX = false } = opts;
  return loop.map((seg): LoopSegment => {
    const start = transformPt(seg.start, opts);
    if (seg.kind === 'nurbs') {
      return {
        kind: 'nurbs',
        start,
        degree: seg.degree,
        knots: [...seg.knots],
        controlPoints: seg.controlPoints.map(p => transformPt(p, opts)),
        ...(seg.weights ? { weights: [...seg.weights] } : {}),
      };
    }
    const end = seg.end ? transformPt(seg.end, opts) : undefined;
    if (seg.kind === 'line') {
      return end ? { kind: 'line', start, end } : { kind: 'line', start };
    }
    const center = transformPt(seg.center, opts);
    const direction = mirrorX ? (seg.direction === 'ccw' ? 'cw' : 'ccw') : seg.direction;
    return end ? { kind: 'arc', start, end, center, direction } : { kind: 'arc', start, center, direction };
  });
}

function shiftLoop(loop: readonly LoopSegment[], shift: number): LoopSegment[] {
  const n = loop.length;
  const s = ((shift % n) + n) % n;
  return loop.map((_, i) => loop[(i + s) % n]);
}

function reverseLoop(loop: readonly LoopSegment[]): LoopSegment[] {
  const n = loop.length;
  const out: LoopSegment[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const seg = loop[i];
    if (seg.kind === 'nurbs') {
      const k0 = seg.knots[0] ?? 0, k1 = seg.knots[seg.knots.length - 1] ?? 1;
      const revCps = [...seg.controlPoints].reverse();
      out.push({
        kind: 'nurbs',
        start: revCps[0] ?? loop[(i + 1) % n].start,
        degree: seg.degree,
        knots: [...seg.knots].reverse().map(k => k0 + k1 - k),
        controlPoints: revCps,
        ...(seg.weights ? { weights: [...seg.weights].reverse() } : {}),
      });
      continue;
    }
    const nextStart = seg.end ?? loop[(i + 1) % n].start;
    if (seg.kind === 'line') {
      out.push({ kind: 'line', start: nextStart });
    } else {
      out.push({
        kind: 'arc',
        start: nextStart,
        center: seg.center,
        direction: seg.direction === 'ccw' ? 'cw' : 'ccw',
      });
    }
  }
  return out;
}

function circleHoleLoop(cx: number, cy: number, r: number): LoopSegment[] {
  return [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }];
}

/** Canonical asymmetric filleted CNC L-bracket outline (60x40 mm, R8 fillet, Ø8 off-center hole). */
export function defaultAsymmetricBracketOutline(): { outer: LoopSegment[]; holes: LoopSegment[][] } {
  return {
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'arc', start: [52, 0], center: [52, 8], direction: 'ccw' },
      { kind: 'line', start: [60, 8] },
      { kind: 'line', start: [60, 20] },
      { kind: 'line', start: [28, 20] },
      { kind: 'line', start: [28, 40] },
      { kind: 'line', start: [0, 40] },
    ],
    holes: [circleHoleLoop(16, 12, 4)],
  };
}

/** Creates a realistic active 3D extruded L-bracket StudioDoc for similarity search. */
export function buildActiveBracketSimilarityDoc(): StudioDoc {
  const { outer, holes } = defaultAsymmetricBracketOutline();
  return makeSolidBracketDoc(outer, holes, 12, 'Active CNC L-Bracket');
}

/**
 * Deterministic bounded local corpus of real 3D extruded parts + explicit negative controls
 * (rigid transform + start shift + reversal, imperial inch match, 1.5x scaled shape-only match,
 * mirrored LH non-match, shifted hole non-match, 2-hole non-match, equal-area/perimeter decoy,
 * open contour exclusion, and unknown-unit exclusion).
 */
export function buildBuiltInProfileSimilarityCorpus(): StudioSimilarityCorpusItem[] {
  const { outer, holes } = defaultAsymmetricBracketOutline();

  const rigidOuter = reverseLoop(shiftLoop(transformLoop(outer, { dx: 120, dy: -65, deg: 52.5 }), 3));
  const rigidHoles = holes.map(h => reverseLoop(transformLoop(h, { dx: 120, dy: -65, deg: 52.5 })));

  const inchOuter = transformLoop(outer, { dx: 1.5, dy: -0.75, deg: -28, scale: 1 / 25.4 });
  const inchHoles = holes.map(h => transformLoop(h, { dx: 1.5, dy: -0.75, deg: -28, scale: 1 / 25.4 }));

  const scaledOuter = transformLoop(outer, { dx: -20, dy: 15, deg: 95, scale: 1.5 });
  const scaledHoles = holes.map(h => transformLoop(h, { dx: -20, dy: 15, deg: 95, scale: 1.5 }));

  const mirrorOuter = transformLoop(outer, { dx: 10, dy: 5, deg: 15, mirrorX: true });
  const mirrorHoles = holes.map(h => transformLoop(h, { dx: 10, dy: 5, deg: 15, mirrorX: true }));

  const shiftedHoles = [circleHoleLoop(26, 12, 4)];
  const twoHoles = [circleHoleLoop(16, 12, 4), circleHoleLoop(42, 10, 3)];

  // Z-stepped bracket with distinct outline
  const zDecoyOuter: LoopSegment[] = [
    { kind: 'line', start: [15, 0] },
    { kind: 'line', start: [60, 0] },
    { kind: 'line', start: [60, 20] },
    { kind: 'line', start: [45, 20] },
    { kind: 'line', start: [45, 40] },
    { kind: 'line', start: [0, 40] },
    { kind: 'line', start: [0, 20] },
    { kind: 'line', start: [15, 20] },
  ];

  const inchDoc = makeSolidBracketDoc(outer, holes, 12, 'LIB-02 Imperial Bracket (12 mm)');

  return [
    {
      docId: 'lib-bracket-rigid',
      name: 'LIB-01 CNC L-Bracket (Rotated/Reversed)',
      doc: makeSolidBracketDoc(rigidOuter, rigidHoles, 12, 'LIB-01 CNC L-Bracket'),
      units: 'mm',
      license: 'Apache-2.0',
      origin: 'local-library',
      confirmed: true,
      recipe: 'bracket-l-fillet-r8-m8',
      manufacturingStatus: 'NOT_FOR_PRODUCTION',
    },
    {
      docId: 'lib-bracket-inch',
      name: 'LIB-02 CNC L-Bracket (Imperial Inches)',
      doc: inchDoc,
      units: 'in',
      license: 'MIT',
      origin: 'local-library',
      confirmed: true,
      recipe: 'bracket-l-fillet-imperial',
      manufacturingStatus: 'NOT_FOR_PRODUCTION',
      explicitProfiles: [
        {
          docId: 'lib-bracket-inch',
          profileId: 'n0',
          name: 'LIB-02 CNC L-Bracket (Imperial Inches)',
          sourceRevision: revisionOf(inchDoc),
          units: 'in',
          outer: inchOuter as readonly ProfileSimilaritySegment[],
          holes: inchHoles as readonly (readonly ProfileSimilaritySegment[])[],
          license: 'MIT',
          origin: 'local-library',
          confirmed: true,
          recipe: 'bracket-l-fillet-imperial',
          manufacturingStatus: 'NOT_FOR_PRODUCTION',
        },
      ],
    },
    {
      docId: 'lib-bracket-scaled-150',
      name: 'LIB-03 Heavy L-Bracket (1.5x Scaled)',
      doc: makeSolidBracketDoc(scaledOuter, scaledHoles, 15, 'LIB-03 Heavy L-Bracket 1.5x'),
      units: 'mm',
      license: 'Apache-2.0',
      origin: 'local-library',
      confirmed: true,
      recipe: 'bracket-l-fillet-150pct',
      manufacturingStatus: 'NOT_FOR_PRODUCTION',
    },
    {
      docId: 'doc-bracket-mirror-lh',
      name: 'DOC-04 Left-Hand Mirrored Bracket',
      doc: makeSolidBracketDoc(mirrorOuter, mirrorHoles, 12, 'DOC-04 Mirrored LH Bracket'),
      units: 'mm',
      license: 'Apache-2.0',
      origin: 'local-doc',
      confirmed: true,
      recipe: 'bracket-l-fillet-lh',
      manufacturingStatus: 'NOT_FOR_PRODUCTION',
    },
    {
      docId: 'doc-bracket-hole-shifted',
      name: 'DOC-05 Bracket (Hole Shifted +10mm)',
      doc: makeSolidBracketDoc(outer, shiftedHoles, 12, 'DOC-05 Hole-Shifted Bracket'),
      units: 'mm',
      license: 'Apache-2.0',
      origin: 'local-doc',
      confirmed: true,
      manufacturingStatus: 'NOT_FOR_PRODUCTION',
    },
    {
      docId: 'doc-bracket-two-holes',
      name: 'DOC-06 Bracket (Two Mounting Holes)',
      doc: makeSolidBracketDoc(outer, twoHoles, 12, 'DOC-06 Two-Hole Bracket'),
      units: 'mm',
      license: 'Apache-2.0',
      origin: 'local-doc',
      confirmed: true,
      manufacturingStatus: 'NOT_FOR_PRODUCTION',
    },
    {
      docId: 'doc-z-stepped-decoy',
      name: 'DOC-07 Z-Stepped Plate (Distinct Outline)',
      doc: makeSolidBracketDoc(zDecoyOuter, [circleHoleLoop(30, 20, 4)], 12, 'DOC-07 Z-Stepped Plate'),
      units: 'mm',
      license: 'MIT',
      origin: 'local-doc',
      confirmed: true,
      manufacturingStatus: 'NOT_FOR_PRODUCTION',
    },
    {
      docId: 'bad-open-contour',
      name: 'RAW-08 Open Sketch Contour (Excluded)',
      units: 'mm',
      license: null,
      origin: 'workspace-fixture',
      confirmed: false,
      explicitProfiles: [
        {
          docId: 'bad-open-contour',
          profileId: 'open-0',
          name: 'RAW-08 Open Sketch Contour (Excluded)',
          sourceRevision: 'raw-rev-8',
          units: 'mm',
          closed: false,
          outer: [
            { kind: 'line', start: [0, 0], end: [40, 0] },
            { kind: 'line', start: [40, 0], end: [40, 20] },
          ],
        },
      ],
    },
    {
      docId: 'bad-unknown-units',
      name: 'RAW-09 Unknown Units Sketch (Excluded)',
      units: 'cm',
      license: null,
      origin: 'workspace-fixture',
      confirmed: false,
      explicitProfiles: [
        {
          docId: 'bad-unknown-units',
          profileId: 'cm-0',
          name: 'RAW-09 Unknown Units Sketch (Excluded)',
          sourceRevision: 'raw-rev-9',
          units: 'cm',
          outer: outer as readonly ProfileSimilaritySegment[],
        },
      ],
    },
  ];
}

function dimNumber(d: unknown, params: Record<string, number>): number | null {
  if (typeof d === 'number' && Number.isFinite(d)) return d;
  if (typeof d === 'string' && typeof params[d] === 'number' && Number.isFinite(params[d])) return params[d];
  return null;
}

function sketchNodeToProfileSegments(
  sk: SketchNode,
  params: Record<string, number>,
): { outer: readonly ProfileSimilaritySegment[]; closed: boolean } {
  if (sk.profile === 'loop') {
    return {
      outer: sk.segments as readonly ProfileSimilaritySegment[],
      closed: sk.closed !== false,
    };
  }
  if (sk.profile === 'rectangle') {
    const x0 = dimNumber(sk.min[0], params);
    const y0 = dimNumber(sk.min[1], params);
    const x1 = dimNumber(sk.max[0], params);
    const y1 = dimNumber(sk.max[1], params);
    if (x0 === null || y0 === null || x1 === null || y1 === null) {
      return { outer: [{ kind: 'unresolved-dim' }], closed: true };
    }
    return {
      outer: [
        { kind: 'line', start: [x0, y0] },
        { kind: 'line', start: [x1, y0] },
        { kind: 'line', start: [x1, y1] },
        { kind: 'line', start: [x0, y1] },
      ],
      closed: true,
    };
  }
  if (sk.profile === 'circle') {
    const cx = dimNumber(sk.center[0], params);
    const cy = dimNumber(sk.center[1], params);
    const r = dimNumber(sk.radius, params);
    if (cx === null || cy === null || r === null) {
      return { outer: [{ kind: 'unresolved-dim' }], closed: true };
    }
    return {
      outer: [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }],
      closed: true,
    };
  }
  if (sk.profile === 'polygon') {
    const segs: ProfileSimilaritySegment[] = [];
    for (const pt of sk.points) {
      const x = dimNumber(pt[0], params);
      const y = dimNumber(pt[1], params);
      if (x === null || y === null) return { outer: [{ kind: 'unresolved-dim' }], closed: sk.closed !== false };
      segs.push({ kind: 'line', start: [x, y] });
    }
    return { outer: segs, closed: sk.closed !== false };
  }
  // curve, equation-curve, band, text -> explicitly surfaced as unsupported geometry
  return { outer: [{ kind: sk.profile }], closed: false };
}

/** Lists selectable sketch profiles on a `StudioDoc` (read-only). */
export function listStudioDocProfiles(doc: StudioDoc): StudioProfileChoice[] {
  const choices: StudioProfileChoice[] = [];
  for (let i = 0; i < doc.nodes.length; i++) {
    const node = doc.nodes[i];
    if (node.kind !== 'sketch') continue;
    const sk = node as SketchNode & { id?: string; label?: string };
    const converted = sketchNodeToProfileSegments(sk, doc.parameters);
    choices.push({
      profileId: sk.id ?? `n${i}`,
      nodeIndex: i,
      name: sk.label ?? `Sketch ${i + 1}`,
      segmentCount: converted.outer.length,
      holeCount: sk.holes?.length ?? 0,
      closed: converted.closed,
    });
  }
  return choices;
}

/** Extracts `ProfileSimilarityInput` records from a `StudioDoc`'s sketch nodes. */
export function extractStudioDocClosedProfiles(
  doc: StudioDoc,
  meta: {
    docId: string;
    name?: string;
    units?: string;
    license?: string | null;
    origin?: 'local-doc' | 'local-library' | 'workspace-fixture';
    confirmed?: boolean;
    recipe?: string;
    manufacturingStatus?: 'NOT_FOR_PRODUCTION' | 'HOLD';
  },
): ProfileSimilarityInput[] {
  const rev = revisionOf(doc);
  const out: ProfileSimilarityInput[] = [];
  for (let i = 0; i < doc.nodes.length; i++) {
    const node = doc.nodes[i];
    if (node.kind !== 'sketch') continue;
    const sk = node as SketchNode & { id?: string; label?: string };
    const profileId = sk.id ?? `n${i}`;
    const converted = sketchNodeToProfileSegments(sk, doc.parameters);
    out.push({
      docId: meta.docId,
      profileId,
      name: meta.name ?? sk.label ?? `Sketch ${i + 1}`,
      sourceRevision: rev,
      units: meta.units ?? doc.units,
      outer: converted.outer,
      holes: sk.holes as readonly (readonly ProfileSimilaritySegment[])[] | undefined,
      closed: converted.closed,
      license: meta.license ?? null,
      origin: meta.origin ?? 'local-doc',
      confirmed: meta.confirmed ?? true,
      ...(meta.recipe ? { recipe: meta.recipe } : {}),
      manufacturingStatus: meta.manufacturingStatus ?? 'NOT_FOR_PRODUCTION',
    });
  }
  return out;
}

/** Builds a regenerable derived index from an explicit local Studio corpus. */
export function buildStudioCorpusSimilarityIndex(
  corpus: readonly StudioSimilarityCorpusItem[],
): { index: ProfileSimilarityIndex; revisions: Record<string, string | null> } {
  const inputs: ProfileSimilarityInput[] = [];
  const revisions: Record<string, string | null> = {};

  for (const item of corpus) {
    if (item.deleted) {
      revisions[item.docId] = null;
      continue;
    }
    if (item.explicitProfiles && item.explicitProfiles.length > 0) {
      for (const p of item.explicitProfiles) {
        inputs.push(p);
        revisions[item.docId] = p.sourceRevision;
      }
      continue;
    }
    if (item.doc) {
      const extracted = extractStudioDocClosedProfiles(item.doc, {
        docId: item.docId,
        name: item.name,
        units: item.units,
        license: item.license,
        origin: item.origin,
        confirmed: item.confirmed,
        recipe: item.recipe,
        manufacturingStatus: item.manufacturingStatus,
      });
      inputs.push(...extracted);
      revisions[item.docId] = revisionOf(item.doc);
    }
  }

  return {
    index: requireProfileSimilarityExtension().buildProfileSimilarityIndex(inputs),
    revisions,
  };
}

/**
 * Strictly read-only search of the selected (or first) closed 2D sketch profile on `doc`
 * against the explicit local corpus. Never mutates `doc`, `doc.history`, or selection.
 */
export function searchStudioProfileSimilarity(
  doc: StudioDoc,
  corpus: readonly StudioSimilarityCorpusItem[],
  options: {
    profileId?: string;
    mode?: ProfileSimilarityMode;
    threshold?: number;
    existingIndex?: ProfileSimilarityIndex;
    currentCorpusRevisions?: Readonly<Record<string, string | null>>;
    queryOptions?: Omit<ProfileSimilarityQueryOptions, 'mode' | 'threshold' | 'currentCorpusRevisions'>;
  } = {},
): {
  result: ProfileSimilarityQueryResult;
  index: ProfileSimilarityIndex;
  activeProfileId: string | null;
  activeDocRevision: string;
  corpusRevisions: Record<string, string | null>;
} {
  const profiles = extractStudioDocClosedProfiles(doc, {
    docId: 'active-studio-doc',
    origin: 'local-doc',
    confirmed: true,
  });
  const selected =
    (options.profileId ? profiles.find(p => p.profileId === options.profileId) : undefined) ?? profiles[0] ?? null;

  const built = options.existingIndex
    ? { index: options.existingIndex, revisions: { ...(options.currentCorpusRevisions ?? {}) } }
    : buildStudioCorpusSimilarityIndex(corpus);

  const liveRevisions: Record<string, string | null> = options.currentCorpusRevisions
    ? { ...options.currentCorpusRevisions }
    : built.revisions;

  const queryInput: ProfileSimilarityInput = selected ?? {
    docId: 'active-studio-doc',
    profileId: options.profileId ?? 'none',
    name: 'No Closed Sketch Profile',
    sourceRevision: revisionOf(doc),
    units: doc.units,
    outer: [],
    closed: false,
  };

  const result = requireProfileSimilarityExtension().queryProfileSimilarity(built.index, queryInput, {
    ...(options.queryOptions ?? {}),
    mode: options.mode ?? 'original-size',
    threshold: options.threshold ?? 0.85,
    currentCorpusRevisions: liveRevisions,
    currentQueryRevision: options.queryOptions?.currentQueryRevision ?? revisionOf(doc),
  });

  return {
    result,
    index: built.index,
    activeProfileId: selected?.profileId ?? null,
    activeDocRevision: revisionOf(doc),
    corpusRevisions: liveRevisions,
  };
}

/**
 * Explicitly inserts a placed 3D copy of a matched local corpus part into `doc.instances`,
 * preserving source identity, revision, origin, license, confirmation, and recipe provenance
 * in one revision-guarded Undoable document update.
 */
export function insertSimilarPartCopy(
  doc: StudioDoc,
  corpusItem: StudioSimilarityCorpusItem,
  candidate: ProfileSimilarityCandidate,
  options: {
    expectedDocRevision?: string;
    offsetMM?: readonly [number, number, number];
  } = {},
): StudioInsertSimilarResult | StudioInsertSimilarError {
  const currentRev = revisionOf(doc);
  if (options.expectedDocRevision && options.expectedDocRevision !== currentRev) {
    return {
      ok: false,
      code: 'SIMILARITY_STALE_REVISION',
      reason: `Document revision changed (${options.expectedDocRevision} -> ${currentRev}); re-run similarity search before inserting`,
    };
  }
  if (candidate.verificationStatus === 'unverified') {
    return {
      ok: false,
      code: 'SIMILARITY_UNVERIFIED_CANDIDATE',
      reason: `Candidate "${candidate.name}" is unverified (${candidate.unverifiedReason ?? 'native verification incomplete'})`,
    };
  }
  if (!corpusItem.doc) {
    return {
      ok: false,
      code: 'SIMILARITY_NO_SOURCE_DOC',
      reason: `Corpus item "${corpusItem.docId}" has no native StudioDoc available to insert`,
    };
  }

  const id = nextInstanceId(doc, 'sim');
  const existingCount = (doc.instances ?? []).length;
  const offset = options.offsetMM ?? [90 + existingCount * 75, 0, 0];

  const provenanceSource = [
    `origin=${corpusItem.origin}`,
    `license=${corpusItem.license ?? 'unlicensed'}`,
    `confirmed=${corpusItem.confirmed ? 'yes' : 'no'}`,
    ...(corpusItem.recipe ? [`recipe=${corpusItem.recipe}`] : []),
    `descriptor=${PROFILE_SIMILARITY_DESCRIPTOR_VERSION}`,
    `mfg=${corpusItem.manufacturingStatus ?? 'NOT_FOR_PRODUCTION'}`,
  ].join('; ');

  // Deep-clone corpus doc so inserted copy never mutates the corpus original
  const clonedDoc: StudioDoc = JSON.parse(JSON.stringify(corpusItem.doc));

  const instance: PartInstance = {
    id,
    name: `${corpusItem.name} (Copy)`,
    doc: clonedDoc,
    position: [offset[0], offset[1], offset[2]],
    rotation: [0, 0, 0],
    part: {
      id: corpusItem.docId,
      rev: candidate.sourceRevision,
      source: provenanceSource,
    },
  };

  return {
    ok: true,
    doc: {
      ...doc,
      instances: [...(doc.instances ?? []), instance],
    },
    instance,
    sourceRevision: candidate.sourceRevision,
  };
}

export {
  PROFILE_SIMILARITY_DESCRIPTOR_VERSION,
  PROFILE_SIMILARITY_MANUFACTURING_NOTICE,
  type ProfileSimilarityCandidate,
  type ProfileSimilarityIndex,
  type ProfileSimilarityMode,
  type ProfileSimilarityQueryResult,
};
