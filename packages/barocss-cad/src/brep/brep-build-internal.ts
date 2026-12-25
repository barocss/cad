// B-rep builder, tolerance growth helpers, and merge helper.
import { CadNumericPolicy } from '../numeric-policy.js';
import type { Curve, FacetPatch, Point, Surface } from '../types.js';
import type { AnalyticSurfaceDescriptor } from './analytic-descriptor.js';
import { mergeLineageTables, type BrepLineageTable } from './brep-lineage.js';
import type { ToleranceGrowthRecord, ToleranceLedger } from '../exact-proof/certified-predicates.js';
import {
  BrepError,
  type Brep,
  type BrepBody,
  type BrepCoedge,
  type BrepEdge,
  type BrepFace,
  type BrepLoop,
  type BrepShell,
  type BrepVertex,
} from './brep-types-internal.js';
import { indexFieldById } from '../core/kernel-ssot-utils.js';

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
  for (const c of mutable) { const list = byEdge.get(c.edge); if (list) list.push(c); else byEdge.set(c.edge, [c]); }
  for (const uses of byEdge.values()) {
    if (uses.length === 2 && uses[0].sense !== uses[1].sense) {
      uses[0].twin = uses[1].id; uses[1].twin = uses[0].id;
    } else if (uses.length >= 4 && uses.length % 2 === 0) {
      const byShell = new Map<string, typeof mutable>();
      for (const u of uses) {
        const sh = loopToShell.get(u.loop) ?? '';
        const list = byShell.get(sh);
        if (list) list.push(u); else byShell.set(sh, [u]);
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
  if (!Number.isFinite(newTolMM) || newTolMM < vertex.tolerance) {
    throw new BrepError('INPUT', `growVertexTolerance(${vertex.id}): newTolMM (${newTolMM}) must be >= current tolerance (${vertex.tolerance})`);
  }
  if (!info.reason || info.reason.trim().length === 0) {
    throw new BrepError('INPUT', `growVertexTolerance(${vertex.id}): tolerance growth requires a non-empty recorded reason`);
  }
  const rec: ToleranceGrowthRecord = Object.freeze({
    entityKind: 'vertex',
    entityId: vertex.id,
    previousTolMM: vertex.tolerance,
    newTolMM,
    measuredGapMM: info.measuredGapMM,
    multiplier: vertex.tolerance > 0 ? newTolMM / vertex.tolerance : 1,
    reason: info.reason,
    dRecord: info.dRecord,
    fuzzCase: info.fuzzCase,
    predicate: info.predicate,
  });
  if (ledger) ledger.record(rec);
  return {
    ...vertex,
    tolerance: newTolMM,
    toleranceGrowth: [...(vertex.toleranceGrowth ?? []), rec],
  };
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
  if (!Number.isFinite(newTolMM) || newTolMM < edge.tolerance) {
    throw new BrepError('INPUT', `growEdgeTolerance(${edge.id}): newTolMM (${newTolMM}) must be >= current tolerance (${edge.tolerance})`);
  }
  if (!info.reason || info.reason.trim().length === 0) {
    throw new BrepError('INPUT', `growEdgeTolerance(${edge.id}): tolerance growth requires a non-empty recorded reason`);
  }
  const rec: ToleranceGrowthRecord = Object.freeze({
    entityKind: 'edge',
    entityId: edge.id,
    previousTolMM: edge.tolerance,
    newTolMM,
    measuredGapMM: info.measuredGapMM,
    multiplier: edge.tolerance > 0 ? newTolMM / edge.tolerance : 1,
    reason: info.reason,
    dRecord: info.dRecord,
    fuzzCase: info.fuzzCase,
    predicate: info.predicate,
  });
  if (ledger) ledger.record(rec);
  return {
    ...edge,
    tolerance: newTolMM,
    toleranceGrowth: [...(edge.toleranceGrowth ?? []), rec],
  };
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
