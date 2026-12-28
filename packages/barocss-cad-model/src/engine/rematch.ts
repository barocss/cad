// Re-matching stored face and edge names after an edit (A1.3). A fillet's edges, a chamfer's, a shell's open
// faces and a draft's faces are stored by persistent name; an edit upstream (a sketch given another corner) can
// renumber the faces those names come from, so a name goes missing or, worse, names another face.
//
// When the edit leaves the parent body's names as they were (each name there, of the same kind and facing the
// same way — a dimension changed), every name is trusted. Otherwise each stored name is matched again by its
// geometry before the edit (its signature): among the new faces (edges) of the same kind facing the same way
// (within 1°), the nearest (centroid, midpoint), when it is clearly the nearest (the next is at least twice as
// far, measured against the body's size). A substitution is kept on the node (`rematched`, new name → old) until
// confirmed; none, or several as near, refuses the edit with the candidates.
import {
  healSemanticSignatureAgainstCandidates,
  TOPOKEY_V2_HEAL_DEFAULTS,
  type KernelDiagnostic,
  type Point,
  type SemanticEntityInvariantSignature,
  type SemanticTnpHealOptions,
  type SemanticTnpHealReceipt,
} from '@barocss/cad';
import { bodyKeyFor, featureId, nodeIndexOf } from '../doc/ids';
import { prefixDoc } from '../doc/graph';
import { getNamedRefSpec } from '../doc/featureNodeRegistry';
import type { ModelNode, StudioDoc } from '../doc/types';
import type { BodyResult, EvalResult } from './evaluate';
import type { Signature, Vec3 } from '../doc/refTypes';
export type { Signature };
import { splitShellFaceChecker } from './splitShellFace';
import { isShellNode } from './shellCornerPolicy';
import { hasUntaggedSketchSegmentCountChange, resolveRematchViaLineage, toStoredSig, type StoredSig } from './lineageResolve';
import { evaluationKey } from './evalMemo';

export type RematchEvalLane = 'prev' | 'next';

export interface Rematch { node: number; from: string; to: string }

/** Structured TNP healing / review receipt emitted by live `rematchNames` for Studio 1-click review (#3576). */
export interface TnpRematchReviewItem {
  readonly node: number;
  readonly featureKind?: ModelNode['kind'];
  readonly kind: 'face' | 'edge';
  readonly originalRef: string;
  readonly status: 'auto-healed' | 'needs-review' | 'unrecoverable';
  readonly resolvedRef: string | null;
  readonly layer: 'L1-lineage' | 'L2-semantic-tnp' | 'L3-topokey-v2' | 'legacy-sig';
  readonly confidence: number;
  readonly margin: number;
  readonly candidates: readonly string[];
  readonly reason: string;
  readonly diagnostic?: KernelDiagnostic;
}

/** Cosine of the largest angle between directions taken as the same (1°). */
export const SAME_DIRECTION = Math.cos(Math.PI / 180);
/** Cosine of max valid rotation for draft-derived faces/edges across draft angle edits (60°, #5415). */
const DRAFT_SAME_DIRECTION = Math.cos(Math.PI / 3);
const isDraftedEntityName = (name: string): boolean => /(?:^|[|+])[^|+]*\.draft(?:\.|#|$)/.test(name);
/** Maximum angular tilt (degrees) accepted by TopoKey v2 semantic rematch (15°, #3576). */
export const TOPOKEY_V2_MAX_TILT_DEG = TOPOKEY_V2_HEAL_DEFAULTS.maxTiltDeg;
/** Cosine of TopoKey v2 maximum compatible tilt (15°). */
export const TOPOKEY_V2_SAME_DIRECTION = Math.cos((TOPOKEY_V2_MAX_TILT_DEG * Math.PI) / 180);
/** How much nearer the chosen match must be than the next (as near as half the next, or nearer). */
export const CLEARLY_NEARER = 2;

const isShellWallsV2 = (n: ModelNode): n is Extract<ModelNode, { kind: 'shell-walls'; version: 2 }> =>
  n.kind === 'shell-walls' && 'version' in n && n.version === 2;

const named = (n: ModelNode): { key: 'edges' | 'open' | 'faces'; edge: boolean } | null => {
  const spec = getNamedRefSpec(n);
  return spec ? { key: spec.key, edge: spec.edge } : null;
};

/** Face and edge signatures by name. The planar mode keeps only unmerged native faces. */
export function signaturesOf(body: BodyResult, nativeFaces: boolean | 'plane' | 'individual' = false): { faces: Map<string, Signature>; edges: Map<string, Signature> } {
  const faces = new Map<string, Signature>(), edges = new Map<string, Signature>();
  for (const f of body.mesh.faces) {
    if (nativeFaces === 'plane') {
      if (f.nativePlaneName && f.exact?.kind === 'plane') {
        faces.set(f.nativePlaneName, { kind: 'plane', at: f.centroid, dir: f.exact.n, size: f.area });
      }
      continue;
    }
    for (const member of nativeFaces ? f.nativeFaces ?? [] : []) faces.set(member.name, { kind: member.kind, at: member.centroid, dir: member.kind === 'plane' ? member.normal : null, size: member.area, ...(member.radius ? { radius: member.radius } : {}) });
    if (nativeFaces === 'individual' && (f.nativeFaces?.length || f.name.includes('+'))) continue;
    const names = f.name.split('+'), sig: Signature = { kind: f.kind, at: f.centroid, dir: f.kind === 'plane' ? f.normal : null, size: f.area, ...(f.radius ? { radius: f.radius } : {}), ...(names.length > 1 ? { shared: names.length } : {}) };
    for (const name of names) faces.set(name, sig);
  }
  for (const e of body.mesh.edges) {
    const d: Vec3 = [e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]], l = Math.hypot(...d);
    const sig: Signature = { kind: e.straight ? 'line' : 'curve', at: [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, (e.a[2] + e.b[2]) / 2], dir: e.straight && l > 0 ? [d[0] / l, d[1] / l, d[2] / l] : null, size: l, ...(e.names.length > 1 ? { shared: e.names.length } : {}) };
    for (const name of e.names) edges.set(name, sig);
  }
  return { faces, edges };
}

/** Radii taken as the same (relative). */
export const SAME_RADIUS = 1e-6;
/** Same kind, the same radius where there is one, and the same direction where there is one (an edge's either way). */
function alike(a: Signature, b: Signature, edge: boolean, draftTolerant = false): boolean {
  if (a.kind !== b.kind) return false;
  if ((a.radius === undefined) !== (b.radius === undefined) || (a.radius !== undefined && Math.abs(a.radius - b.radius!) > SAME_RADIUS * Math.max(1, a.radius))) return false;
  if (!a.dir || !b.dir) return !a.dir && !b.dir;
  const c = a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1] + a.dir[2] * b.dir[2];
  return (edge ? Math.abs(c) : c) >= (draftTolerant ? DRAFT_SAME_DIRECTION : SAME_DIRECTION);
}

/** A generated Split cap has a specific output role. A nearby stock face cannot replace it. */
export function isSplitCapFace(nodes: readonly ModelNode[], name: string): boolean {
  const match = /^(n\d+)\.cut\.(?:side\d+|top|bottom)(?:#\d+)?$/.exec(name);
  return !!match && nodes[nodeIndexOf(nodes, match[1])]?.kind === 'split';
}

/** Count distinct display faces for a direct Shell opening. Native evaluation checks the actual B-rep members. */
export function hasSplitShellCapAmbiguity(nodes: readonly ModelNode[], node: ModelNode, body: BodyResult, name: string): boolean {
  if (!isShellNode(node) || (node.parent.side !== 'negative' && node.parent.side !== 'positive') ||
      !isSplitCapFace(nodes, name) || !/\.cut\.(?:side[0-3]|top|bottom)$/.test(name) ||
      !name.startsWith(featureId(nodes, node.parent.node) + '.cut.')) return false;
  return body.mesh.faces.filter(face => face.name.split('+').some(member => member.replace(/#\d+$/, '') === name)).length > 1;
}

/** The names among `candidates` alike `old`, nearest first. */
export function rankAlike(old: Signature, candidates: ReadonlyMap<string, Signature>, edge: boolean): string[] {
  return [...candidates].filter(([, s]) => alike(old, s, edge)).map(([name, s]) => ({ name, d: Math.hypot(s.at[0] - old.at[0], s.at[1] - old.at[1], s.at[2] - old.at[2]) })).sort((x, y) => x.d - y.d).map(x => x.name);
}

/**
 * The name among `candidates` that `old` became: the nearest alike one, when clearly the nearest; or the
 * candidates when that cannot be told (none alike: an empty list).
 */
export function matchSignature(
  old: Signature,
  candidates: ReadonlyMap<string, Signature>,
  edge: boolean,
  maxSingleDistanceMM?: number,
): string | string[] {
  // (Names sharing one signature are one face or edge — the pieces of a display edge, a general fillet's patches,
  // D90: the first of them by name stands for it.)
  const seen = new Set<string>(), key = (s: Signature) => JSON.stringify([s.kind, s.at, s.dir, s.size, s.radius]);
  const near = [...candidates].filter(([, s]) => alike(old, s, edge)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .filter(([, s]) => { const k = key(s); if (seen.has(k)) return false; seen.add(k); return true; })
    .map(([name, s]) => ({ name, d: Math.hypot(s.at[0] - old.at[0], s.at[1] - old.at[1], s.at[2] - old.at[2]) })).sort((x, y) => x.d - y.d);
  if (!near.length) return [];
  if (maxSingleDistanceMM !== undefined && near[0].d > maxSingleDistanceMM) {
    return near.filter(x => x.d <= CLEARLY_NEARER * near[0].d).map(x => x.name);
  }
  if (near.length === 1) return near[0].name;
  if (near[1].d >= CLEARLY_NEARER * near[0].d && near[1].d > 0) return near[0].name;
  return near.filter(x => x.d <= CLEARLY_NEARER * near[0].d).map(x => x.name);
}

/** Whether two bodies' names are the same, each of the same kind and facing the same way. */
function sameNames(a: Map<string, Signature>, b: Map<string, Signature>, edge: boolean): boolean {
  if (a.size !== b.size) return false;
  for (const [name, s] of a) { const t = b.get(name); if (!t || !alike(s, t, edge, isDraftedEntityName(name))) return false; }
  return true;
}

function normToBox(p: readonly [number, number, number], min: Vec3, max: Vec3): Point {
  const dx = Math.max(max[0] - min[0], 1e-6);
  const dy = Math.max(max[1] - min[1], 1e-6);
  const dz = Math.max(max[2] - min[2], 1e-6);
  return [(p[0] - min[0]) / dx, (p[1] - min[1]) / dy, (p[2] - min[2]) / dz];
}

function unitVec3(v: readonly [number, number, number]): Point | undefined {
  const l = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(l) || l <= 1e-12) return undefined;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/**
 * Extracts `SemanticEntityInvariantSignature` entries from a `BodyResult`'s display mesh
 * (normalized BBox centroid, exact plane/cylinder axis & origin, radius, outward orientation,
 * and incident face neighbor kinds/normals) for TopoKey v2 semantic matching (#3576).
 */
export function buildTopoKeyV2Signatures(
  body: BodyResult,
  edge: boolean,
  nativeFaces: boolean | 'plane' | 'individual' = false,
): { readonly byName: Map<string, SemanticEntityInvariantSignature>; readonly all: SemanticEntityInvariantSignature[]; readonly scaleMM: number } {
  const { min, max } = body.mesh.bounds;
  const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  const scaleMM = Math.max(diag * 0.25, 1.0);
  const byName = new Map<string, SemanticEntityInvariantSignature>();
  const all: SemanticEntityInvariantSignature[] = [];

  if (!edge) {
    const faceAdj = new Map<number, Set<number>>();
    for (let i = 0; i < body.mesh.edges.length; i++) {
      const [fa, fb] = body.mesh.edges[i].faces;
      if (fa < 0 || fb < 0 || fa === fb) continue;
      let sa = faceAdj.get(fa);
      if (!sa) { sa = new Set<number>(); faceAdj.set(fa, sa); }
      sa.add(fb);
      let sb = faceAdj.get(fb);
      if (!sb) { sb = new Set<number>(); faceAdj.set(fb, sb); }
      sb.add(fa);
    }

    const faceKindOf = (f: BodyResult['mesh']['faces'][number]): string => {
      if (f.exact) return f.exact.kind;
      if (f.kind === 'plane') return 'plane';
      if (f.radius !== undefined) return 'cylinder';
      return f.facet ? 'facet' : 'curved';
    };

    const faceDirOf = (f: BodyResult['mesh']['faces'][number]): Point | undefined => {
      if (f.exact?.kind === 'plane') return unitVec3(f.exact.n);
      if (f.exact?.kind === 'cylinder') return unitVec3(f.exact.a);
      if (f.kind === 'plane') return unitVec3(f.normal);
      if (f.revolutionAxis) return unitVec3(f.revolutionAxis.a);
      if (f.rulingAxis) return unitVec3(f.rulingAxis);
      return undefined;
    };

    for (let fi = 0; fi < body.mesh.faces.length; fi++) {
      const f = body.mesh.faces[fi];
      const adj = faceAdj.get(fi);
      const neighborKinds: string[] = [];
      const neighborNormals: Point[] = [];
      const adjacentEntityIds: string[] = [];
      if (adj) {
        for (const nIdx of adj) {
          const nf = body.mesh.faces[nIdx];
          if (!nf) continue;
          neighborKinds.push(faceKindOf(nf));
          const nd = faceDirOf(nf);
          if (nd) neighborNormals.push(nd);
          adjacentEntityIds.push(nf.name || nf.id);
        }
      }
      neighborKinds.sort();

      if (nativeFaces === 'plane') {
        if (f.nativePlaneName && f.exact?.kind === 'plane') {
          const centroid: Point = [f.centroid[0], f.centroid[1], f.centroid[2]];
          const sig: SemanticEntityInvariantSignature = {
            kind: 'face',
            entityId: f.nativePlaneName,
            entityName: f.nativePlaneName,
            centroid,
            relativeCentroid: normToBox(centroid, min, max),
            normalOrAxis: unitVec3(f.exact.n),
            surfaceKind: 'plane',
            areaOrLengthMM: f.area,
            neighborKinds,
            neighborNormals,
            adjacentEntityIds,
          };
          byName.set(f.nativePlaneName, sig);
          all.push(sig);
        }
        continue;
      }

      if (nativeFaces && f.nativeFaces?.length) {
        for (const member of f.nativeFaces) {
          const centroid: Point = [member.centroid[0], member.centroid[1], member.centroid[2]];
          const surfaceKind = member.kind === 'plane' ? 'plane' : (member.radius !== undefined || f.exact?.kind === 'cylinder' ? 'cylinder' : 'curved');
          let axisOrigin: Point | undefined;
          let normalOrAxis = member.kind === 'plane' ? unitVec3(member.normal) : faceDirOf(f);
          if (f.exact?.kind === 'cylinder') {
            const ax = unitVec3(f.exact.a);
            if (ax) {
              normalOrAxis = ax;
              const t = (centroid[0] - f.exact.c[0]) * ax[0] + (centroid[1] - f.exact.c[1]) * ax[1] + (centroid[2] - f.exact.c[2]) * ax[2];
              axisOrigin = [f.exact.c[0] + ax[0] * t, f.exact.c[1] + ax[1] * t, f.exact.c[2] + ax[2] * t];
            }
          }
          const sig: SemanticEntityInvariantSignature = {
            kind: 'face',
            entityId: member.name,
            entityName: member.name,
            centroid,
            relativeCentroid: normToBox(centroid, min, max),
            normalOrAxis,
            ...(axisOrigin ? { axisOrigin, relativeAxisOrigin: normToBox(axisOrigin, min, max) } : {}),
            surfaceKind,
            areaOrLengthMM: member.area,
            ...(member.radius !== undefined ? { radiusMM: member.radius } : f.exact?.kind === 'cylinder' ? { radiusMM: f.exact.r } : {}),
            ...(f.exact?.kind === 'cylinder' && f.exact.out !== undefined ? { outward: f.exact.out } : {}),
            neighborKinds,
            neighborNormals,
            adjacentEntityIds,
          };
          byName.set(member.name, sig);
          all.push(sig);
        }
      }
      if (nativeFaces === 'individual' && (f.nativeFaces?.length || f.name.includes('+'))) continue;

      const names = f.name.split('+').filter(Boolean);
      const primaryName = names[0] ?? f.id;
      const centroid: Point = [f.centroid[0], f.centroid[1], f.centroid[2]];
      const surfaceKind = faceKindOf(f);
      const normalOrAxis = faceDirOf(f);
      let axisOrigin: Point | undefined;
      if (f.exact?.kind === 'cylinder' && normalOrAxis) {
        const t = (centroid[0] - f.exact.c[0]) * normalOrAxis[0] + (centroid[1] - f.exact.c[1]) * normalOrAxis[1] + (centroid[2] - f.exact.c[2]) * normalOrAxis[2];
        axisOrigin = [f.exact.c[0] + normalOrAxis[0] * t, f.exact.c[1] + normalOrAxis[1] * t, f.exact.c[2] + normalOrAxis[2] * t];
      }
      const sig: SemanticEntityInvariantSignature = {
        kind: 'face',
        entityId: primaryName,
        entityName: primaryName,
        centroid,
        relativeCentroid: normToBox(centroid, min, max),
        normalOrAxis,
        ...(axisOrigin ? { axisOrigin, relativeAxisOrigin: normToBox(axisOrigin, min, max) } : {}),
        surfaceKind,
        areaOrLengthMM: f.area,
        ...(f.radius !== undefined ? { radiusMM: f.radius } : f.exact?.kind === 'cylinder' ? { radiusMM: f.exact.r } : {}),
        ...(f.exact?.kind === 'cylinder' && f.exact.out !== undefined ? { outward: f.exact.out } : {}),
        neighborKinds,
        neighborNormals,
        adjacentEntityIds,
      };
      all.push(sig);
      for (const n of names) byName.set(n, sig);
    }
    return { byName, all, scaleMM };
  }

  for (let ei = 0; ei < body.mesh.edges.length; ei++) {
    const e = body.mesh.edges[ei];
    if (!e.names.length) continue;
    const primaryName = [...e.names].sort()[0];
    const mid: Point = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2, (e.a[2] + e.b[2]) / 2];
    const d: Vec3 = [e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]];
    const lengthMM = typeof e.nativeLength === 'number' && e.nativeLength > 0 ? e.nativeLength : Math.hypot(d[0], d[1], d[2]);
    const chordDir = e.straight ? unitVec3(d) : (e.nativeCircle ? unitVec3(e.nativeCircle.normal) : undefined);
    const axisOrigin: Point | undefined = !e.straight && e.nativeCircle
      ? [e.nativeCircle.centre[0], e.nativeCircle.centre[1], e.nativeCircle.centre[2]]
      : undefined;
    const neighborKinds: string[] = [];
    const neighborNormals: Point[] = [];
    const adjacentEntityIds: string[] = [];
    for (const fi of e.faces) {
      if (fi < 0) continue;
      const nf = body.mesh.faces[fi];
      if (!nf) continue;
      neighborKinds.push(nf.exact ? nf.exact.kind : nf.kind === 'plane' ? 'plane' : nf.radius !== undefined ? 'cylinder' : 'curved');
      const nd = nf.exact?.kind === 'plane' ? unitVec3(nf.exact.n) : nf.exact?.kind === 'cylinder' ? unitVec3(nf.exact.a) : nf.kind === 'plane' ? unitVec3(nf.normal) : undefined;
      if (nd) neighborNormals.push(nd);
      adjacentEntityIds.push(nf.name || nf.id);
    }
    neighborKinds.sort();
    const sig: SemanticEntityInvariantSignature = {
      kind: 'edge',
      entityId: primaryName,
      entityName: primaryName,
      centroid: mid,
      relativeCentroid: normToBox(mid, min, max),
      normalOrAxis: chordDir,
      ...(axisOrigin ? { axisOrigin, relativeAxisOrigin: normToBox(axisOrigin, min, max) } : {}),
      surfaceKind: e.straight ? 'line' : 'curve',
      areaOrLengthMM: lengthMM,
      ...(e.nativeCircle?.radius !== undefined ? { radiusMM: e.nativeCircle.radius } : {}),
      neighborKinds,
      neighborNormals,
      adjacentEntityIds,
    };
    all.push(sig);
    for (const n of e.names) byName.set(n, sig);
  }
  return { byName, all, scaleMM };
}

type TopoKeyV2Table = ReturnType<typeof buildTopoKeyV2Signatures>;

function resolveTopoKeyV2WithTables(
  beforeTable: TopoKeyV2Table,
  afterTable: TopoKeyV2Table,
  name: string,
  options: SemanticTnpHealOptions = {},
): SemanticTnpHealReceipt | null {
  const expected = beforeTable.byName.get(name);
  if (!expected) return null;
  // Strip entityId/entityName so positional name collisions (e.g. renumbered side0..sideN) never bypass geometric scoring.
  const querySig: SemanticEntityInvariantSignature = {
    ...expected,
    entityId: '__topokey_v2_query__',
    entityName: undefined,
  };
  return healSemanticSignatureAgainstCandidates(querySig, afterTable.all, {
    autoAcceptConfidence: TOPOKEY_V2_HEAL_DEFAULTS.autoAcceptConfidence,
    reviewConfidence: TOPOKEY_V2_HEAL_DEFAULTS.reviewConfidence,
    minMargin: TOPOKEY_V2_HEAL_DEFAULTS.minMargin,
    maxTiltDeg: TOPOKEY_V2_HEAL_DEFAULTS.maxTiltDeg,
    coaxialSeamEquivalence: TOPOKEY_V2_HEAL_DEFAULTS.coaxialSeamEquivalence,
    scaleMM: afterTable.scaleMM,
    ...options,
  });
}

/**
 * Runs TopoKey v2 semantic matching (L2 Calibrated Semantic-TNP + L3 Relative BBox + Coaxial Seam Equivalence
 * + 15° tilt window) directly on `BodyResult` display meshes without name-collision bias (#3576).
 */
export function resolveTopoKeyV2OnBodies(
  before: BodyResult,
  after: BodyResult,
  name: string,
  edge: boolean,
  nativeFaces: boolean | 'plane' | 'individual' = false,
  options: SemanticTnpHealOptions = {},
): SemanticTnpHealReceipt | null {
  const beforeTable = buildTopoKeyV2Signatures(before, edge, nativeFaces);
  if (!beforeTable.byName.has(name)) return null;
  const afterTable = buildTopoKeyV2Signatures(after, edge, nativeFaces);
  return resolveTopoKeyV2WithTables(beforeTable, afterTable, name, options);
}

/**
 * `next` (an edit of `prev`) with its stored names re-matched where the edit renumbered their faces, the
 * substitutions made, or why it cannot be told. `evaluate` evaluates a document (a prefix: the named feature's
 * parent body as it stands, before and after the edit).
 */
export async function rematchNames(
  prev: StudioDoc,
  next: StudioDoc,
  evaluate: (doc: StudioDoc, lane?: RematchEvalLane) => Promise<EvalResult | null>,
): Promise<{ doc: StudioDoc; changes: Rematch[]; tnpReviewQueue?: TnpRematchReviewItem[] } | { error: string; tnpReviewQueue?: TnpRematchReviewItem[] }> {
  // From the first node the edit changed on: names before it cannot have moved.
  // When parameters changed, every downstream feature could have resized so scan from node 0.
  let first = 0;
  if (JSON.stringify(prev.parameters) === JSON.stringify(next.parameters)) {
    while (first < next.nodes.length && first < prev.nodes.length && JSON.stringify(next.nodes[first]) === JSON.stringify(prev.nodes[first])) first++;
  }
  const changes: Rematch[] = [], nodes = [...next.nodes];
  const tnpReviewQueue: TnpRematchReviewItem[] = [];
  let anyUpdated = false;
  const checkSplitShellFace = splitShellFaceChecker();

  // Two-phase monotonic prefix evaluation (#5098):
  // `prev` is immutable during rematching. Pre-evaluating all required unique `prev` prefixes in ascending
  // `was` order on the `'prev'` lane before marching ascending `k` on the `'next'` lane eliminates
  // prev/next snapshot cache ping-pong even for legacy 1-arg single-slot evaluators, reducing O(M * N)
  // repeated feature rebuilds to <= 2 * N incremental evaluations.
  const evalMemo = new Map<string, EvalResult | null>();
  const evalPrefix = async (lane: RematchEvalLane, prefixIndex: number, doc: StudioDoc): Promise<EvalResult | null> => {
    const key = `${lane}:${prefixIndex}:${evaluationKey(doc)}`;
    if (evalMemo.has(key)) return evalMemo.get(key) ?? null;
    const res = await evaluate(doc, lane);
    evalMemo.set(key, res);
    return res;
  };

  const neededPrevIndices = new Set<number>();
  for (let k = first; k < nodes.length; k++) {
    const node = nodes[k], what = named(node), was = node.id ? nodeIndexOf(prev.nodes, node.id) : -1;
    if (node.kind === 'band-surface' && was >= first && prev.nodes[was]?.kind === 'band-surface') {
      neededPrevIndices.add(was);
      continue;
    }
    if (!what || was < 0 || was < first || !('parent' in node) || !node.parent) continue;
    neededPrevIndices.add(was);
  }

  const prevPrefixResults = new Map<number, EvalResult | null>();
  const sortedPrevIndices = [...neededPrevIndices].sort((a, b) => a - b);
  for (const was of sortedPrevIndices) {
    prevPrefixResults.set(was, await evalPrefix('prev', was, prefixDoc(prev, was)));
  }

  for (let k = first; k < nodes.length; k++) {
    const node = nodes[k], what = named(node), was = node.id ? nodeIndexOf(prev.nodes, node.id) : -1;
    // A band surface's names are strict (B2, D-c) as the wrap's: each side is matched on its own parent body, and a name that is
    // gone, ambiguous or now another edge refuses the edit — a band's name is never re-matched or substituted here.
    if (node.kind === 'band-surface' && was >= first && prev.nodes[was]?.kind === 'band-surface') {
      const old = prev.nodes[was] as Extract<ModelNode, { kind: 'band-surface' }>;
      const pa = prevPrefixResults.get(was) ?? null;
      if (!pa?.ok) continue;
      const pb = await evalPrefix('next', k, prefixDoc({ ...next, nodes }, k));
      if (!pb?.ok) continue;
      for (const side of ['a', 'b'] as const) {
        const before = pa.bodies.find(x => x.key === bodyKeyFor(prev.nodes, old[side].parent.node, old[side].parent.side)), after = pb.bodies.find(x => x.key === bodyKeyFor(nodes, node[side].parent.node, node[side].parent.side));
        if (!before || !after) continue;
        const oldEdges = signaturesOf(before).edges, nowEdges = signaturesOf(after).edges;
        if (sameNames(oldEdges, nowEdges, true)) continue;
        for (const name of node[side].edges) {
          const sig = oldEdges.get(name);
          if (!sig) continue;
          const m = matchSignature(sig, nowEdges, true);
          if (m === name) continue;
          return { error: typeof m !== 'string' ? (m.length ? `Feature ${k}: the edge "${name}" is now one of ${m.join(', ')}; name the one you mean.` : `Feature ${k}: the edge "${name}" is gone after this edit (nothing like it is left on its body).`) : `[BAD_REFERENCE] Band surface: the edge "${name}" moved to "${m}" and a band never follows it silently. Pick the band's edges again.` };
        }
      }
      continue;
    }
    if (!what || was < 0 || was < first || !('parent' in node)) continue;
    const nodeParent = node.parent;
    if (!nodeParent) continue;
    const parentBefore = (prev.nodes[was] as { parent: { node: number; side: string } }).parent;
    const a = prevPrefixResults.get(was) ?? null;
    if (!a?.ok) continue;
    const b = await evalPrefix('next', k, prefixDoc({ ...next, nodes }, k));
    if (!b?.ok) continue;
    const before = a.bodies.find(x => x.key === bodyKeyFor(prev.nodes, parentBefore.node, parentBefore.side)), after = b.bodies.find(x => x.key === bodyKeyFor(nodes, nodeParent.node, nodeParent.side));
    if (!before || !after) continue;
    const nativeFaces = node.kind === 'replace-face' || node.kind === 'draft' && node.hingeEdge !== undefined ? 'plane'
      : node.kind === 'offset-face' ? node.sigs?.[node.faces[0]]?.k === 'curved' ? 'individual' : 'plane'
      : node.kind === 'delete-face' || node.kind === 'transform-face' ? node.sigs?.[node.faces[0]]?.k === 'plane' ? 'plane' : 'individual'
      : node.kind === 'cylindrical-wrap';
    const sa = signaturesOf(before, nativeFaces), sb = signaturesOf(after, nativeFaces);
    if (node.kind === 'draft' && node.hingeEdge !== undefined) {
      const edgeBefore = sa.edges.get(node.hingeEdge), edgeAfter = sb.edges.get(node.hingeEdge);
      const faceBefore = sa.faces.get(node.faces[0]), faceAfter = sb.faces.get(node.faces[0]);
      if (!edgeBefore || !edgeAfter || !alike(edgeBefore, edgeAfter, true) || !faceBefore || !faceAfter || !alike(faceBefore, faceAfter, false))
        return { error: '[BAD_REFERENCE] Pivot face needs its original planar face and straight edge.' };
      continue;
    }
    const old = what.edge ? sa.edges : sa.faces, now = what.edge ? sb.edges : sb.faces;
    const stableNames = sameNames(old, now, what.edge);
    const untaggedSketchRenumbered = hasUntaggedSketchSegmentCountChange(prev, next, k);
    const list = (node as Record<string, unknown>)[what.key] as string[], out: string[] = [];
    const existingRematched = (node as { rematched?: Record<string, string> }).rematched;
    const rematched: Record<string, string> = { ...existingRematched };
    const existingSigs = (node as { sigs?: Record<string, StoredSig> }).sigs;
    const nextSigs: Record<string, StoredSig> | undefined = existingSigs ? { ...existingSigs } : undefined;
    let listChanged = false;
    let sigsChanged = false;
    let rematchedChanged = false;
    // Lazily cache TopoKey v2 signature tables once per node `k` (#3670) instead of rebuilding 2-4x per edge.
    let cachedBeforeTopoTable: TopoKeyV2Table | null = null;
    let cachedAfterTopoTable: TopoKeyV2Table | null = null;
    const getTopoTables = (): { readonly beforeTable: TopoKeyV2Table; readonly afterTable: TopoKeyV2Table } => {
      if (!cachedBeforeTopoTable) cachedBeforeTopoTable = buildTopoKeyV2Signatures(before, what.edge, nativeFaces);
      if (!cachedAfterTopoTable) cachedAfterTopoTable = buildTopoKeyV2Signatures(after, what.edge, nativeFaces);
      return { beforeTable: cachedBeforeTopoTable, afterTable: cachedAfterTopoTable };
    };
    const resolveOneName = (name: string): { resolved: string } | { error: string; tnpReviewQueue?: TnpRematchReviewItem[] } => {
      const authored = rematched[name] ?? name;
      const splitOpening = checkSplitShellFace(next, node, authored);
      if (splitOpening !== undefined) {
        if (!splitOpening || !now.has(authored))
          return { error: `[BAD_REFERENCE] Shell: the original face "${authored}" is unavailable on the selected Split output.` };
        if (name !== authored)
          return { error: `[BAD_REFERENCE] Shell: confirm the opening on the original face "${authored}" before editing the Split.` };
        if (nextSigs && nextSigs[name] && !rematched[name]) {
          const live = now.get(name);
          if (live) { nextSigs[name] = toStoredSig(live); sigsChanged = true; }
        }
        return { resolved: name };
      }
      if (node.kind === 'offset-face' || node.kind === 'replace-face' || node.kind === 'delete-face') {
        const sig = old.get(name);
        if (!sig || matchSignature(sig, now, false) !== name) {
          const label = node.kind === 'offset-face' ? 'Offset face' : node.kind === 'replace-face' ? 'Replace face' : 'Delete face';
          const cands = sig ? rankAlike(sig, now, false).slice(0, 5) : [];
          const reason = `[BAD_REFERENCE] ${label}: the original selected face ${name} is no longer available. Select it again.`;
          tnpReviewQueue.push({
            node: k,
            featureKind: node.kind,
            kind: 'face',
            originalRef: name,
            status: 'unrecoverable',
            resolvedRef: null,
            layer: 'legacy-sig',
            confidence: 0,
            margin: 0,
            candidates: cands,
            reason,
          });
          return { error: reason, tnpReviewQueue };
        }
        return { resolved: name };
      }
      if (!what.edge && isSplitCapFace(prev.nodes, name)) {
        if (hasSplitShellCapAmbiguity(nodes, node, after, name)) return { error: `[BAD_REFERENCE] Feature ${k}: the Split cap "${name}" is ambiguous on its body after this edit.` };
        if (!now.has(name)) return { error: `[BAD_REFERENCE] Feature ${k}: the Split cap "${name}" is gone from its body after this edit.` };
        if (nextSigs && nextSigs[name] && !rematched[name]) {
          const live = now.get(name);
          if (live) { nextSigs[name] = toStoredSig(live); sigsChanged = true; }
        }
        return { resolved: name };
      }
      const sig = old.get(name);
      // 1st priority: kernel B-Rep topology lineage (TNP v2 + merge aliases + split neighborhood qualification).
      const lineageHit = sig
        ? resolveRematchViaLineage(before.lineage, after.lineage, name, sig, now, what.edge, untaggedSketchRenumbered, matchSignature, { beforeBody: before, afterBody: after })
        : null;
      if (lineageHit) {
        if (lineageHit.kind === 'deleted') {
          const cands = sig ? rankAlike(sig, now, what.edge).slice(0, 5) : [];
          const reason = `Feature ${k}: the ${what.edge ? 'edge' : 'face'} "${name}" is gone after this edit (nothing like it is left on its body).`;
          tnpReviewQueue.push({
            node: k,
            featureKind: node.kind,
            kind: what.edge ? 'edge' : 'face',
            originalRef: name,
            status: 'unrecoverable',
            resolvedRef: null,
            layer: 'L1-lineage',
            confidence: 0,
            margin: 0,
            candidates: cands,
            reason,
          });
          return { error: reason, tnpReviewQueue };
        }
        if (lineageHit.kind === 'ambiguous') {
          const reason = `Feature ${k}: the ${what.edge ? 'edge' : 'face'} "${name}" is now one of ${lineageHit.candidates.join(', ')}; name the one you mean.`;
          tnpReviewQueue.push({
            node: k,
            featureKind: node.kind,
            kind: what.edge ? 'edge' : 'face',
            originalRef: name,
            status: 'needs-review',
            resolvedRef: null,
            layer: 'L1-lineage',
            confidence: 0,
            margin: 0,
            candidates: lineageHit.candidates.slice(0, 5),
            reason,
          });
          return { error: reason, tnpReviewQueue };
        }
        const m = lineageHit.match;
        if (node.kind === 'cylindrical-wrap' && m !== name) {
          const reason = `[BAD_REFERENCE] Cylindrical wrap: the original selected wall ${name} is no longer available. Select it again.`;
          tnpReviewQueue.push({
            node: k, featureKind: node.kind, kind: 'face', originalRef: name, status: 'needs-review',
            resolvedRef: m, layer: 'L1-lineage', confidence: 0, margin: 0, candidates: [m], reason,
          });
          return { error: reason, tnpReviewQueue };
        }
        if (node.kind === 'fillet' && node.radii?.some(point => point.fraction !== undefined) && m !== name) {
          const reason = `[BAD_REFERENCE] Fillet: the original straight edge ${name} is no longer available. Select it again.`;
          tnpReviewQueue.push({
            node: k, featureKind: node.kind, kind: 'edge', originalRef: name, status: 'needs-review',
            resolvedRef: m, layer: 'L1-lineage', confidence: 0, margin: 0, candidates: [m], reason,
          });
          return { error: reason, tnpReviewQueue };
        }
        if (m !== name) {
          changes.push({ node: k, from: name, to: m });
          if (rematched[name]) {
            rematched[m] = rematched[name];
            delete rematched[name];
            rematchedChanged = true;
          }
        }
        if (nextSigs) {
          const oldStored = nextSigs[name];
          if (m !== name) delete nextSigs[name];
          if (rematched[m]) {
            if (oldStored) { nextSigs[m] = oldStored; sigsChanged = true; }
          } else {
            const live = now.get(m);
            if (live && (oldStored || m !== name)) { nextSigs[m] = toStoredSig(live); sigsChanged = true; }
          }
        }
        return { resolved: m };
      }
      if (stableNames) {
        if (nextSigs && nextSigs[name] && !rematched[name]) {
          const live = now.get(name);
          if (live) { nextSigs[name] = toStoredSig(live); sigsChanged = true; }
        }
        return { resolved: name };
      }
      if (!sig) return { resolved: name };
      // Exact 1:1 topological match for a draft-derived face/edge whose slope rotated within ±60° (#5415).
      if (isDraftedEntityName(name)) {
        const liveDraft = now.get(name);
        if (liveDraft && alike(sig, liveDraft, what.edge, true)) {
          if (nextSigs && nextSigs[name] && !rematched[name]) {
            nextSigs[name] = toStoredSig(liveDraft);
            sigsChanged = true;
          }
          return { resolved: name };
        }
      }
      // Fallback: legacy geometric signature matching (`CLEARLY_NEARER = 2`), escalated to
      // TopoKey v2 (L2 Calibrated Semantic-TNP #3462 + L3 Relative BBox + Coaxial Seam Equivalence + 15° tilt)
      // when rigid 1°/radius/absolute-distance matching returns empty, ambiguous, or exceeds single-candidate distance cap (#3600).
      const afterDiag = Math.hypot(
        after.mesh.bounds.max[0] - after.mesh.bounds.min[0],
        after.mesh.bounds.max[1] - after.mesh.bounds.min[1],
        after.mesh.bounds.max[2] - after.mesh.bounds.min[2],
      );
      const maxSingleDistMM = Math.max(afterDiag * 0.25, 1.0);
      const legacyMatch = matchSignature(sig, now, what.edge, maxSingleDistMM);
      let m: string | string[] = legacyMatch;
      let topoReceipt: SemanticTnpHealReceipt | null = null;
      // For edges, verify that a single legacy distance match actually preserves incident-face normals
      // (a large translation/stretch can otherwise make an opposite parallel edge closer in raw Euclidean mm!) (#3588).
      let legacyEdgeFaceMismatch = false;
      if (what.edge && typeof legacyMatch === 'string') {
        const { beforeTable: bTable, afterTable: aTable } = getTopoTables();
        const expEdge = bTable.byName.get(name);
        const candEdge = aTable.byName.get(legacyMatch);
        if (expEdge && candEdge && expEdge.neighborNormals.length === 2 && candEdge.neighborNormals.length === 2) {
          const [u0, u1] = expEdge.neighborNormals;
          const [v0, v1] = candEdge.neighborNormals;
          const d00 = u0[0] * v0[0] + u0[1] * v0[1] + u0[2] * v0[2];
          const d11 = u1[0] * v1[0] + u1[1] * v1[1] + u1[2] * v1[2];
          const d01 = u0[0] * v1[0] + u0[1] * v1[1] + u0[2] * v1[2];
          const d10 = u1[0] * v0[0] + u1[1] * v0[1] + u1[2] * v0[2];
          const directOk = d00 >= TOPOKEY_V2_SAME_DIRECTION && d11 >= TOPOKEY_V2_SAME_DIRECTION;
          const swappedOk = d01 >= TOPOKEY_V2_SAME_DIRECTION && d10 >= TOPOKEY_V2_SAME_DIRECTION;
          if (!directOk && !swappedOk) {
            legacyEdgeFaceMismatch = true;
          }
        }
      }
      // Sibling-ownership guard (#3621): if a candidate already matches a DIFFERENT unmoved sibling
      // in `old` (relative-BBox distance <= 0.02 while our deleted entity is far away > 0.08 & > 1 mm),
      // never silently steal that surviving sibling (e.g. deleting Hole A in a 3-hole plate must NOT
      // silently rebind to surviving Hole B, even when Hole C is > 2x farther away!).
      const isOwnedByOtherSibling = (candName: string): boolean => {
        const candSig = now.get(candName);
        if (!candSig) return false;
        const selfRel = normToBox(sig.at, before.mesh.bounds.min, before.mesh.bounds.max);
        const candRel = normToBox(candSig.at, after.mesh.bounds.min, after.mesh.bounds.max);
        const selfRelDist = Math.hypot(selfRel[0] - candRel[0], selfRel[1] - candRel[1], selfRel[2] - candRel[2]);
        const selfMetricDist = Math.hypot(sig.at[0] - candSig.at[0], sig.at[1] - candSig.at[1], sig.at[2] - candSig.at[2]);
        if (selfRelDist <= 0.08 || selfMetricDist <= 1.0) return false;
        for (const [otherName, otherSig] of old) {
          if (otherName === name) continue;
          if (!alike(otherSig, candSig, what.edge)) continue;
          const sameAsSelf = Math.hypot(otherSig.at[0] - sig.at[0], otherSig.at[1] - sig.at[1], otherSig.at[2] - sig.at[2]) <= 1e-3;
          if (sameAsSelf) continue;
          const otherRel = normToBox(otherSig.at, before.mesh.bounds.min, before.mesh.bounds.max);
          const otherRelDist = Math.hypot(otherRel[0] - candRel[0], otherRel[1] - candRel[1], otherRel[2] - candRel[2]);
          if (otherRelDist <= 0.02 && otherRelDist < 0.25 * selfRelDist) {
            return true;
          }
        }
        return false;
      };

      const legacySiblingStolen = typeof legacyMatch === 'string' && isOwnedByOtherSibling(legacyMatch);
      if (legacySiblingStolen) {
        m = [legacyMatch];
      }
      if (typeof legacyMatch !== 'string' || legacyEdgeFaceMismatch || legacySiblingStolen) {
        // When legacy matching already found 2+ equally-near alike candidates right on top of the
        // original location (not shifted by a large resize/translation and not coaxial seam-split
        // cylinders/arcs), preserve the genuine ambiguity refusal and emit a `needs-review` receipt.
        const diag = Math.hypot(
          after.mesh.bounds.max[0] - after.mesh.bounds.min[0],
          after.mesh.bounds.max[1] - after.mesh.bounds.min[1],
          after.mesh.bounds.max[2] - after.mesh.bounds.min[2],
        );
        const legacyList = Array.isArray(legacyMatch)
          ? legacyMatch
          : legacySiblingStolen
            ? [legacyMatch]
            : [];
        const minLegacyDist = legacyList.length
          ? Math.min(...legacyList.map(cname => {
            const cs = now.get(cname);
            return cs ? Math.hypot(cs.at[0] - sig.at[0], cs.at[1] - sig.at[1], cs.at[2] - sig.at[2]) : Infinity;
          }))
          : Infinity;
        const tightLocalAmbiguity = legacyList.length >= 2 && (sig.kind === 'plane' || sig.kind === 'line') && minLegacyDist <= Math.max(0.05, diag * 1e-2);
        const { beforeTable, afterTable } = getTopoTables();
        topoReceipt = resolveTopoKeyV2WithTables(beforeTable, afterTable, name);
        const topoTargetStolen = Boolean(
          topoReceipt?.reboundEntityName && isOwnedByOtherSibling(topoReceipt.reboundEntityName),
        );
        if (
          !tightLocalAmbiguity
          && !topoTargetStolen
          && topoReceipt
          && (topoReceipt.status === 'auto-healed' || topoReceipt.status === 'exact-match')
          && topoReceipt.reboundEntityName
          && now.has(topoReceipt.reboundEntityName)
        ) {
          m = topoReceipt.reboundEntityName;
          tnpReviewQueue.push({
            node: k,
            featureKind: node.kind,
            kind: what.edge ? 'edge' : 'face',
            originalRef: name,
            status: 'auto-healed',
            resolvedRef: m,
            layer: 'L2-semantic-tnp',
            confidence: topoReceipt.confidence,
            margin: topoReceipt.margin,
            candidates: topoReceipt.topCandidates.map(c => c.entityName ?? c.entityId),
            reason: topoReceipt.diagnostic.recoveryHint ?? `Auto-healed ${name} to ${m}`,
            diagnostic: topoReceipt.diagnostic,
          });
        } else if (topoReceipt) {
          const candNames = legacyList.length
            ? legacyList
            : topoReceipt.topCandidates.map(c => c.entityName ?? c.entityId);
          const forceReview = tightLocalAmbiguity || topoTargetStolen || topoReceipt.status === 'needs-review';
          // Never allow a rejected legacy string match (e.g. legacyEdgeFaceMismatch) to survive silently (#3670).
          if (typeof m === 'string') {
            m = forceReview ? candNames : [];
          }
          tnpReviewQueue.push({
            node: k,
            featureKind: node.kind,
            kind: what.edge ? 'edge' : 'face',
            originalRef: name,
            status: forceReview ? 'needs-review' : 'unrecoverable',
            resolvedRef: topoReceipt.reboundEntityName,
            layer: 'L3-topokey-v2',
            confidence: topoReceipt.confidence,
            margin: tightLocalAmbiguity || topoTargetStolen ? 0 : topoReceipt.margin,
            candidates: candNames,
            reason: topoTargetStolen
              ? `Candidate "${topoReceipt.reboundEntityName}" belongs to an existing unmoved sibling; confirm or re-pick "${name}" manually.`
              : (topoReceipt.diagnostic.recoveryHint ?? `Needs review for ${name}`),
            diagnostic: topoReceipt.diagnostic,
          });
        } else if (legacyEdgeFaceMismatch || legacySiblingStolen) {
          // TopoKey v2 returned null after legacy match was already rejected — refuse silently rebinding (#3670).
          m = [];
        }
      }
      if (node.kind === 'cylindrical-wrap' && m !== name) {
        const cands = (typeof m === 'string' ? [m] : m).slice(0, 5);
        const reason = `[BAD_REFERENCE] Cylindrical wrap: the original selected wall ${name} is no longer available. Select it again.`;
        if (!tnpReviewQueue.some(item => item.node === k && item.originalRef === name)) {
          tnpReviewQueue.push({
            node: k, featureKind: node.kind, kind: 'face', originalRef: name,
            status: cands.length ? 'needs-review' : 'unrecoverable', resolvedRef: typeof m === 'string' ? m : null,
            layer: 'legacy-sig', confidence: 0, margin: 0, candidates: cands, reason,
          });
        }
        return { error: reason, tnpReviewQueue };
      }
      if (node.kind === 'fillet' && node.radii?.some(point => point.fraction !== undefined) && m !== name) {
        const cands = (typeof m === 'string' ? [m] : m).slice(0, 5);
        const reason = `[BAD_REFERENCE] Fillet: the original straight edge ${name} is no longer available. Select it again.`;
        if (!tnpReviewQueue.some(item => item.node === k && item.originalRef === name)) {
          tnpReviewQueue.push({
            node: k, featureKind: node.kind, kind: 'edge', originalRef: name,
            status: cands.length ? 'needs-review' : 'unrecoverable', resolvedRef: typeof m === 'string' ? m : null,
            layer: 'legacy-sig', confidence: 0, margin: 0, candidates: cands, reason,
          });
        }
        return { error: reason, tnpReviewQueue };
      }
      if (typeof m !== 'string') {
        const reason = m.length
          ? `Feature ${k}: the ${what.edge ? 'edge' : 'face'} "${name}" is now one of ${m.join(', ')}; name the one you mean.`
          : `Feature ${k}: the ${what.edge ? 'edge' : 'face'} "${name}" is gone after this edit (nothing like it is left on its body).`;
        if (!tnpReviewQueue.some(item => item.node === k && item.originalRef === name)) {
          tnpReviewQueue.push({
            node: k,
            featureKind: node.kind,
            kind: what.edge ? 'edge' : 'face',
            originalRef: name,
            status: m.length ? 'needs-review' : 'unrecoverable',
            resolvedRef: null,
            layer: 'legacy-sig',
            confidence: 0,
            margin: 0,
            candidates: m.length ? m.slice(0, 5) : rankAlike(sig, now, what.edge).slice(0, 5),
            reason,
          });
        }
        return {
          error: reason,
          tnpReviewQueue,
        };
      }
      if (m !== name) {
        changes.push({ node: k, from: name, to: m });
        rematched[m] = rematched[name] ?? name;
        delete rematched[name];
        rematchedChanged = true;
        if (nextSigs && nextSigs[name]) {
          nextSigs[m] = nextSigs[name];
          delete nextSigs[name];
          sigsChanged = true;
        }
      } else if (nextSigs && nextSigs[name] && !rematched[name]) {
        const live = now.get(name);
        if (live) { nextSigs[name] = toStoredSig(live); sigsChanged = true; }
      }
      return { resolved: m };
    };

    for (const name of list) {
      const step = resolveOneName(name);
      if ('error' in step) return step;
      if (step.resolved !== name) listChanged = true;
      out.push(step.resolved);
    }

    let nextWalls: Record<string, number> | undefined;
    let wallsChanged = false;
    if (isShellWallsV2(node)) {
      nextWalls = {};
      for (const [wallName, thickness] of Object.entries(node.walls)) {
        const step = resolveOneName(wallName);
        if ('error' in step) return step;
        if (step.resolved !== wallName) wallsChanged = true;
        nextWalls[step.resolved] = thickness;
      }
    }

    if (listChanged || wallsChanged || sigsChanged || rematchedChanged) {
      const updated = {
        ...node,
        [what.key]: out,
        ...(nextWalls ? { walls: nextWalls } : {}),
      } as ModelNode & { rematched?: Record<string, string>; sigs?: Record<string, StoredSig> };
      if (Object.keys(rematched).length) updated.rematched = rematched;
      else if (rematchedChanged) delete updated.rematched;
      if (nextSigs && sigsChanged) updated.sigs = nextSigs;
      nodes[k] = updated;
      anyUpdated = true;
    }
  }
  return {
    doc: anyUpdated ? prefixDoc({ ...next, nodes }, nodes.length) : next,
    changes,
    ...(tnpReviewQueue.length ? { tnpReviewQueue } : {}),
  };
}
