// B-rep builder, tolerance growth helpers, and merge helper.
import { CadNumericPolicy } from '../numeric-policy.js';
import type { Curve, FacetPatch, Point, Surface } from '../types.js';
import type { AnalyticSurfaceDescriptor } from './analytic-descriptor.js';
import { mergeLineageTables, type BrepLineageTable } from './brep-lineage.js';
import type { ToleranceGrowthRecord, ToleranceLedger } from '../exact-proof/certified-predicates.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import { neg } from '../core/vec3.js';
import {
  BrepError,
  type Brep,
  type BrepBody,
  type BrepCheckReport,
  type BrepCoedge,
  type BrepEdge,
  type BrepErrorReason,
  type BrepFace,
  type BrepLoop,
  type BrepShell,
  type BrepVertex,
} from './brep-types-internal.js';
import { appendToMapArray, indexById, indexFieldById } from '../core/kernel-ssot-utils.js';

// ---- Builder ---------------------------------------------------------------------------------
// Adapters describe faces as loops of directed edge uses; the builder assigns ids, links next/prev,
// pairs twins by edge and fills tolerances.

export interface BrepLoopInput { readonly kind: 'outer' | 'inner'; readonly uses: readonly { readonly edge: string; readonly sense: 'forward' | 'reversed'; readonly pcurve?: Curve | null }[] }
export interface BrepFaceInput { readonly color?: string; readonly id: string; readonly surface: Surface | FacetPatch; readonly sense: 'forward' | 'reversed'; readonly loops: readonly BrepLoopInput[]; readonly name?: string; readonly analytic?: AnalyticSurfaceDescriptor }
export interface BrepShellInput { readonly id: string; readonly faces: readonly BrepFaceInput[]; readonly closed: boolean }
export interface BrepBuildInput {
  readonly source: Brep['source'];
  /** (`tolerance` on a vertex or an edge: its own, for one that is tolerant — a fitted offset's, D110; else the B-rep's.) */
  readonly vertices: readonly { readonly id: string; readonly point: Point; readonly tolerance?: number; readonly toleranceGrowth?: readonly ToleranceGrowthRecord[] }[];
  readonly edges: readonly { readonly id: string; readonly curve: Curve; readonly vertices: readonly [string, string]; readonly name?: string; readonly tolerance?: number; readonly toleranceGrowth?: readonly ToleranceGrowthRecord[] }[];
  readonly bodies: readonly { readonly id: string; readonly color?: string; readonly kind: 'solid' | 'sheet' | 'general'; readonly shells: readonly BrepShellInput[] }[];
  /** Entity tolerance; defaults to CadNumericPolicy.linearTolerance at the geometry's scale. */
  readonly tolerance?: number;
  readonly lineage?: BrepLineageTable;
  readonly toleranceLedger?: readonly ToleranceGrowthRecord[];
}

export function buildBrep(input: BrepBuildInput): Brep {
  let scale = 0;
  for (const v of input.vertices) for (const x of v.point) scale = Math.max(scale, Math.abs(x));
  // (A facet body has few vertices: its patches' extent counts too.)
  for (const b of input.bodies) for (const s of b.shells) for (const f of s.faces) if (f.surface.kind === 'facets') for (const x of f.surface.bounds) scale = Math.max(scale, Math.abs(x));
  const tol = input.tolerance ?? Math.max(CadNumericPolicy.linearTolerance, CadNumericPolicy.relativeLinearTolerance * scale);
  const bodies: BrepBody[] = [], shells: BrepShell[] = [], faces: BrepFace[] = [], loops: BrepLoop[] = [], coedges: BrepCoedge[] = [];
  const mutable: { -readonly [K in keyof BrepCoedge]: BrepCoedge[K] }[] = [];
  for (const b of input.bodies) {
    const shellIds: string[] = [];
    for (const s of b.shells) {
      const shellId = `${b.id}/${s.id}`; shellIds.push(shellId); const faceIds: string[] = [];
      for (const f of s.faces) {
        const faceId = `${shellId}/${f.id}`; faceIds.push(faceId); const loopIds: string[] = [];
        f.loops.forEach((l, li) => {
          const loopId = `${faceId}/l${li}`; loopIds.push(loopId);
          const ids = l.uses.map((_, ci) => `${loopId}/c${ci}`);
          l.uses.forEach((u, ci) => mutable.push({ id: ids[ci], edge: u.edge, sense: u.sense, loop: loopId, next: ids[(ci + 1) % ids.length], prev: ids[(ci - 1 + ids.length) % ids.length], twin: null, pcurve: u.pcurve ?? null }));
          loops.push({ id: loopId, face: faceId, kind: l.kind, coedges: ids });
        });
        faces.push({ ...(f.color ? { color: f.color } : {}), id: faceId, shell: shellId, surface: f.surface, sense: f.sense, loops: loopIds, ...(f.name === undefined ? {} : { name: f.name }), ...(f.analytic === undefined ? {} : { analytic: f.analytic }) });
      }
      shells.push({ id: shellId, body: b.id, faces: faceIds, closed: s.closed });
    }
    bodies.push({ ...(b.color ? { color: b.color } : {}), id: b.id, kind: b.kind, shells: shellIds });
  }
  // Twins: the two uses of each edge (or per-shell opposite-sense pairs for 2k-use edges in general bodies).
  const loopToShell = new Map<string, string>();
  const faceToShell = indexFieldById(faces, 'shell');
  for (const lp of loops) loopToShell.set(lp.id, faceToShell.get(lp.face) ?? '');
  const byEdge = new Map<string, typeof mutable>();
  for (const c of mutable) { appendToMapArray(byEdge, c.edge, c); }
  for (const uses of byEdge.values()) {
    if (uses.length === 2 && uses[0].sense !== uses[1].sense) {
      uses[0].twin = uses[1].id; uses[1].twin = uses[0].id;
    } else if (uses.length >= 4 && uses.length % 2 === 0) {
      const byShell = new Map<string, typeof mutable>();
      for (const u of uses) {
        const sh = loopToShell.get(u.loop) ?? '';
        appendToMapArray(byShell, sh, u);
      }
      for (const shUses of byShell.values()) {
        if (shUses.length === 2 && shUses[0].sense !== shUses[1].sense) {
          shUses[0].twin = shUses[1].id; shUses[1].twin = shUses[0].id;
        }
      }
    }
  }
  // (One at a time: a spread of a large solid's coedges overflows a worker's call stack.)
  for (const c of mutable) coedges.push(c);
  return {
    format: 'barocss-brep', version: 0, lengthUnit: 'mm', source: input.source, bodies, shells, faces, loops, coedges,
    edges: input.edges.map(e => ({ id: e.id, curve: e.curve, vertices: [e.vertices[0], e.vertices[1]] as const, tolerance: Math.max(tol, e.tolerance ?? 0), ...(e.name === undefined ? {} : { name: e.name }), ...(e.toleranceGrowth === undefined ? {} : { toleranceGrowth: e.toleranceGrowth }) })),
    vertices: input.vertices.map(v => ({ id: v.id, point: [v.point[0], v.point[1], v.point[2]] as Point, tolerance: Math.max(tol, v.tolerance ?? 0), ...(v.toleranceGrowth === undefined ? {} : { toleranceGrowth: v.toleranceGrowth }) })),
    ...(input.lineage === undefined ? {} : { lineage: input.lineage }),
    ...(input.toleranceLedger === undefined ? {} : { toleranceLedger: input.toleranceLedger }),
  };
}

function growEntityTolerance<T extends { readonly id: string; readonly tolerance: number; readonly toleranceGrowth?: readonly ToleranceGrowthRecord[] }>(
  entity: T,
  entityKind: 'vertex' | 'edge',
  fnName: string,
  newTolMM: number,
  info: { readonly measuredGapMM: number; readonly reason: string; readonly dRecord?: string; readonly fuzzCase?: string; readonly predicate?: string },
  ledger?: ToleranceLedger,
): T {
  if (!Number.isFinite(newTolMM) || newTolMM < entity.tolerance) {
    throw new BrepError('INPUT', `${fnName}(${entity.id}): newTolMM (${newTolMM}) must be >= current tolerance (${entity.tolerance})`);
  }
  if (!info.reason || info.reason.trim().length === 0) {
    throw new BrepError('INPUT', `${fnName}(${entity.id}): tolerance growth requires a non-empty recorded reason`);
  }
  const rec: ToleranceGrowthRecord = Object.freeze({
    entityKind,
    entityId: entity.id,
    previousTolMM: entity.tolerance,
    newTolMM,
    measuredGapMM: info.measuredGapMM,
    multiplier: entity.tolerance > 0 ? newTolMM / entity.tolerance : 1,
    reason: info.reason,
    dRecord: info.dRecord,
    fuzzCase: info.fuzzCase,
    predicate: info.predicate,
  });
  if (ledger) ledger.record(rec);
  return {
    ...entity,
    tolerance: newTolMM,
    toleranceGrowth: [...(entity.toleranceGrowth ?? []), rec],
  };
}

/**
 * Grow a B-rep vertex's tolerance ONLY with a recorded reason (#8).
 * Throws BrepError('INPUT', ...) if the reason is empty or the growth is non-monotonic.
 */
export function growVertexTolerance(
  vertex: BrepVertex,
  newTolMM: number,
  info: { readonly measuredGapMM: number; readonly reason: string; readonly dRecord?: string; readonly fuzzCase?: string; readonly predicate?: string },
  ledger?: ToleranceLedger,
): BrepVertex {
  return growEntityTolerance(vertex, 'vertex', 'growVertexTolerance', newTolMM, info, ledger);
}

/**
 * Grow a B-rep edge's tolerance ONLY with a recorded reason (#8).
 * Throws BrepError('INPUT', ...) if the reason is empty or the growth is non-monotonic.
 */
export function growEdgeTolerance(
  edge: BrepEdge,
  newTolMM: number,
  info: { readonly measuredGapMM: number; readonly reason: string; readonly dRecord?: string; readonly fuzzCase?: string; readonly predicate?: string },
  ledger?: ToleranceLedger,
): BrepEdge {
  return growEntityTolerance(edge, 'edge', 'growEdgeTolerance', newTolMM, info, ledger);
}

/** A straight edge curve between two points, domain [0, 1]. */
export const lineCurve = (id: string, a: Point, b: Point): Curve => ({ kind: 'curve', id, degree: 1, knots: [0, 0, 1, 1], controlPoints: [[...a] as Point, [...b] as Point], weights: [1, 1] });

function brepHasAnySeenId(b: Brep, seen: ReadonlySet<string>): boolean {
  for (let i = 0; i < b.bodies.length; i++) if (seen.has(b.bodies[i].id)) return true;
  for (let i = 0; i < b.shells.length; i++) if (seen.has(b.shells[i].id)) return true;
  for (let i = 0; i < b.faces.length; i++) if (seen.has(b.faces[i].id)) return true;
  for (let i = 0; i < b.loops.length; i++) if (seen.has(b.loops[i].id)) return true;
  for (let i = 0; i < b.coedges.length; i++) if (seen.has(b.coedges[i].id)) return true;
  for (let i = 0; i < b.edges.length; i++) if (seen.has(b.edges[i].id)) return true;
  for (let i = 0; i < b.vertices.length; i++) if (seen.has(b.vertices[i].id)) return true;
  return false;
}

function registerBrepIds(b: Brep, seen: Set<string>): void {
  for (let i = 0; i < b.bodies.length; i++) seen.add(b.bodies[i].id);
  for (let i = 0; i < b.shells.length; i++) seen.add(b.shells[i].id);
  for (let i = 0; i < b.faces.length; i++) seen.add(b.faces[i].id);
  for (let i = 0; i < b.loops.length; i++) seen.add(b.loops[i].id);
  for (let i = 0; i < b.coedges.length; i++) seen.add(b.coedges[i].id);
  for (let i = 0; i < b.edges.length; i++) seen.add(b.edges[i].id);
  for (let i = 0; i < b.vertices.length; i++) seen.add(b.vertices[i].id);
}

function prefixCollidingBrepIds(b: Brep, prefix: string): Brep {
  const ownIds = new Set<string>();
  registerBrepIds(b, ownIds);
  const mapRef = (id: string): string => (ownIds.has(id) ? prefix + id : id);
  const lineage: BrepLineageTable | undefined = b.lineage
    ? {
        ...b.lineage,
        entries: b.lineage.entries.map(e => ({
          ...e,
          sourceEntityIds: e.sourceEntityIds.map(mapRef),
          targetEntityIds: e.targetEntityIds.map(mapRef),
        })),
      }
    : undefined;
  return {
    ...b,
    bodies: b.bodies.map(bd => ({ ...bd, id: prefix + bd.id, shells: bd.shells.map(s => prefix + s) })),
    shells: b.shells.map(sh => ({ ...sh, id: prefix + sh.id, body: prefix + sh.body, faces: sh.faces.map(f => prefix + f) })),
    faces: b.faces.map(fc => ({ ...fc, id: prefix + fc.id, shell: prefix + fc.shell, loops: fc.loops.map(l => prefix + l) })),
    loops: b.loops.map(lp => ({ ...lp, id: prefix + lp.id, face: prefix + lp.face, coedges: lp.coedges.map(c => prefix + c) })),
    coedges: b.coedges.map(ce => ({
      ...ce,
      id: prefix + ce.id,
      edge: prefix + ce.edge,
      loop: prefix + ce.loop,
      next: prefix + ce.next,
      prev: prefix + ce.prev,
      twin: ce.twin === null ? null : prefix + ce.twin,
    })),
    edges: b.edges.map(ed => ({ ...ed, id: prefix + ed.id, vertices: [prefix + ed.vertices[0], prefix + ed.vertices[1]] as const })),
    vertices: b.vertices.map(vx => ({ ...vx, id: prefix + vx.id })),
    ...(lineage ? { lineage } : {}),
  };
}

/**
 * Several B-reps merged into one B-rep holding all of their bodies.
 * Automatically re-namespaces colliding topology IDs (while preserving semantic `.name` labels and
 * allocating fresh `BrepFace` records so WeakMap caches such as `frozenFaceCache` never alias across inputs).
 */
export function mergeBreps(breps: readonly Brep[], source: Brep['source']): Brep {
  let normalized: readonly Brep[] = breps;
  if (breps.length > 1) {
    const seen = new Set<string>();
    const baseTag = typeof source === 'object' && source !== null && 'id' in source && typeof source.id === 'string' && source.id.length > 0
      ? source.id
      : 'merged';
    let cloned: Brep[] | null = null;
    for (let bi = 0; bi < breps.length; bi++) {
      const cur = breps[bi];
      if (bi > 0 && brepHasAnySeenId(cur, seen)) {
        if (!cloned) cloned = breps.slice(0, bi);
        let attempt = 0;
        let pfx = `${baseTag}_m${bi}:`;
        while (
          (cur.bodies.length > 0 && seen.has(pfx + cur.bodies[0].id)) ||
          (cur.faces.length > 0 && seen.has(pfx + cur.faces[0].id)) ||
          (cur.vertices.length > 0 && seen.has(pfx + cur.vertices[0].id))
        ) {
          attempt++;
          pfx = `${baseTag}_m${bi}_${attempt}:`;
        }
        const renamed = prefixCollidingBrepIds(cur, pfx);
        registerBrepIds(renamed, seen);
        cloned.push(renamed);
      } else {
        registerBrepIds(cur, seen);
        if (cloned) cloned.push(cur);
      }
    }
    if (cloned) normalized = cloned;
  }
  const lineage = mergeLineageTables(...normalized.map(b => b.lineage));
  return { format: 'barocss-brep', version: 0, lengthUnit: 'mm', source,
    bodies: normalized.flatMap(b => b.bodies), shells: normalized.flatMap(b => b.shells), faces: normalized.flatMap(b => b.faces), loops: normalized.flatMap(b => b.loops),
    coedges: normalized.flatMap(b => b.coedges), edges: normalized.flatMap(b => b.edges), vertices: normalized.flatMap(b => b.vertices),
    ...(lineage ? { lineage } : {}) };
}

/** Assert that `brep` has the required B-rep container shape, throwing `BrepError('INPUT', errMsg)` otherwise. */
export function assertBrepShape(brep: unknown, errMsg: string): asserts brep is Brep {
  const b = brep as Partial<Brep> | null | undefined;
  if (
    !b
    || typeof b !== 'object'
    || !Array.isArray(b.bodies)
    || !Array.isArray(b.shells)
    || !Array.isArray(b.faces)
    || !Array.isArray(b.loops)
    || !Array.isArray(b.coedges)
    || !Array.isArray(b.edges)
    || !Array.isArray(b.vertices)
  ) {
    throw new BrepError('INPUT', errMsg);
  }
}

/** Flip topological sense `'forward' <-> 'reversed'`. */
export const flipSense = (s: 'forward' | 'reversed'): 'forward' | 'reversed' =>
  s === 'forward' ? 'reversed' : 'forward';

/** True when `c` is a degree-1 2-pole straight line segment curve. */
export const isLineCurve = (c: Curve): boolean => c.degree === 1 && c.controlPoints.length === 2;

/** Construct a degree-(1,1) clamped bilinear NURBS surface from 4 corner points. */
export const bilinearSurface = (id: string, p00: Point, p01: Point, p10: Point, p11: Point): Surface => ({
  kind: 'surface',
  id,
  degreeU: 1,
  degreeV: 1,
  knotsU: [0, 0, 1, 1],
  knotsV: [0, 0, 1, 1],
  controlPoints: [[p00, p01], [p10, p11]],
  weights: [[1, 1], [1, 1]],
});

/** Build `{ loops, coedges, edges }` id lookup maps for a B-rep. */
export const brepEdgeMaps = (brep: Brep) => ({
  loops: indexById(brep.loops),
  coedges: indexById(brep.coedges),
  edges: indexById(brep.edges),
});

/** Visit every coedge on `face` using pre-indexed `loops` and `coedges` maps. */
export function forEachFaceCoedge(
  face: BrepFace,
  loops: ReadonlyMap<string, BrepLoop>,
  coedges: ReadonlyMap<string, BrepCoedge>,
  fn: (coedge: BrepCoedge, loop: BrepLoop) => void,
): void {
  for (const lid of face.loops) {
    const lp = loops.get(lid);
    if (!lp) continue;
    for (const cid of lp.coedges) {
      const ce = coedges.get(cid);
      if (ce) fn(ce, lp);
    }
  }
}

/** True when `brep` is a single closed solid body with one closed shell. */
export const isSingleClosedSolid = (brep: Brep): boolean =>
  brep.bodies.length === 1 && brep.bodies[0].kind === 'solid' && brep.shells.length === 1 && brep.shells[0].closed;

/** Build `{ faces, loops, coedges, edges, vertices }` id lookup maps for a B-rep. */
export const brepMaps = (brep: Brep) => ({
  faces: indexById(brep.faces),
  loops: indexById(brep.loops),
  coedges: indexById(brep.coedges),
  edges: indexById(brep.edges),
  vertices: indexById(brep.vertices),
});

/** Signed orientation multiplier (`1` for `'forward'`, `-1` for `'reversed'`). */
export const senseSign = (s: 'forward' | 'reversed'): 1 | -1 => (s === 'forward' ? 1 : -1);

/** Orient vector `v` according to topological sense (`v` when `'forward'`, `-v` when `'reversed'`). */
export const orientSense = (v: Point, s: 'forward' | 'reversed'): Point => (s === 'forward' ? v : neg(v));

/** Start vertex id of a directed coedge on `edge`. */
export const coedgeStartVertex = (ce: { readonly sense: 'forward' | 'reversed' }, edge: { readonly vertices: readonly [string, string] }): string =>
  ce.sense === 'forward' ? edge.vertices[0] : edge.vertices[1];

/** End vertex id of a directed coedge on `edge`. */
export const coedgeEndVertex = (ce: { readonly sense: 'forward' | 'reversed' }, edge: { readonly vertices: readonly [string, string] }): string =>
  ce.sense === 'forward' ? edge.vertices[1] : edge.vertices[0];

/** Throw a typed `BrepError('INPUT', ...)` refusal. */
export function brepInput(detail: string, report?: BrepCheckReport, reason?: BrepErrorReason, diagnostic?: KernelDiagnostic): never {
  throw new BrepError('INPUT', detail, report, reason, diagnostic);
}

/** Throw a typed `BrepError('GEOMETRY', ...)` refusal. */
export function brepGeometry(detail: string, report?: BrepCheckReport, reason?: BrepErrorReason, diagnostic?: KernelDiagnostic): never {
  throw new BrepError('GEOMETRY', detail, report, reason, diagnostic);
}

/** Type guard: true when `face` carries a parametric NURBS `Surface` (not a `FacetPatch`). */
export const isNurbsFace = <T extends { readonly surface: Surface | FacetPatch }>(face: T): face is T & { readonly surface: Surface } =>
  face.surface.kind === 'surface';

/** True when a topological entity has `'forward'` sense. */
export const isForward = (entity: { readonly sense: string }): boolean =>
  entity.sense === 'forward';

/** Map every loop id in `brep` to its owning `BrepFace`. */
export function brepLoopToFace(brep: Brep): Map<string, BrepFace> {
  const map = new Map<string, BrepFace>();
  for (const f of brep.faces) for (const lid of f.loops) map.set(lid, f);
  return map;
}

/** Group all coedges in `brep` by their `edge` id. */
export function brepEdgeCoedges(brep: Brep): Map<string, BrepCoedge[]> {
  const map = new Map<string, BrepCoedge[]>();
  for (const ce of brep.coedges) appendToMapArray(map, ce.edge, ce);
  return map;
}

/** Axis-aligned bounding box of all vertices in `brep`. */
export function brepVertexBounds(brep: Brep): { min: Point; max: Point } {
  const min: Point = [Infinity, Infinity, Infinity];
  const max: Point = [-Infinity, -Infinity, -Infinity];
  for (const v of brep.vertices) {
    const p = v.point;
    if (p[0] < min[0]) min[0] = p[0];
    if (p[1] < min[1]) min[1] = p[1];
    if (p[2] < min[2]) min[2] = p[2];
    if (p[0] > max[0]) max[0] = p[0];
    if (p[1] > max[1]) max[1] = p[1];
    if (p[2] > max[2]) max[2] = p[2];
  }
  return { min, max };
}

/** Construct a `BrepLoopInput` outer loop preserving the exact `uses` array type. */
export const brepOuterLoop = <U>(uses: U): { kind: 'outer'; uses: U } => ({ kind: 'outer', uses });

/** Construct a `BrepLoopInput` inner loop preserving the exact `uses` array type. */
export const brepInnerLoop = <U>(uses: U): { kind: 'inner'; uses: U } => ({ kind: 'inner', uses });

/** Construct a `BrepLoopInput` coedge use entry preserving exact `edge`/`sense`/`pcurve` types. */
export function brepUse<E, S extends 'forward' | 'reversed'>(edge: E, sense: S): { edge: E; sense: S };
export function brepUse<E, S extends 'forward' | 'reversed', P>(edge: E, sense: S, pcurve: P): { edge: E; sense: S; pcurve: P };
export function brepUse<E, S extends 'forward' | 'reversed', P>(edge: E, sense: S, pcurve?: P) {
  return pcurve === undefined ? { edge, sense } : { edge, sense, pcurve };
}

/** Construct a solid `BrepBuildInput` body entry. */
export const brepSolidBody = <S>(id: string, shells: S): { id: string; kind: 'solid'; shells: S } =>
  ({ id, kind: 'solid', shells });

export { appendToMapArray };
