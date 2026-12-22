// In the engine worker: the part's standard and axonometric views by the kernel's hidden-line projection.
import { projectBrepHiddenLines, type Brep, type BrepProjection } from '@barocss/cad';
import { allViewsFor, type Orientation } from './views';
import { ALL_VIEW_IDS, VIEW_IDS, type DrawingViews, type NativeTopEdge, type SheetViewId } from './types';

import type { SectionCut } from './section';

/** `sections` (O148 X1): the sections asked for, each cut (one can fail on its own: the views still come). */
/** `empty`: the part has no body yet (nothing is wrong with it). */
export type DrawingResult = { ok: true; views: DrawingViews; ms: number; sections?: SectionCut[] } | { ok: false; error: string; empty?: true };

const EMPTY_PROJECT_OPTIONS: { tangentEdges?: boolean; orientation?: Orientation; views?: readonly SheetViewId[] } = {};
const NO_BODY_TO_DRAW: DrawingResult = { ok: false, error: 'There is no body to draw.', empty: true };

let nextBrepProjectionId = 1;
const brepProjectionIds = new WeakMap<Brep, number>();
function brepProjectionId(b: Brep): number {
  let id = brepProjectionIds.get(b);
  if (id === undefined) {
    id = nextBrepProjectionId++;
    brepProjectionIds.set(b, id);
  }
  return id;
}

const PROJECT_VIEW_CACHE_LIMIT = 32;
const projectViewCache = new Map<string, BrepProjection>();

/** `orientation` (R14.3b): the side the front view looks from (default −Y). */
export function projectViews(breps: readonly Brep[], prefixes?: readonly string[], options: { tangentEdges?: boolean; orientation?: Orientation; views?: readonly SheetViewId[] } = EMPTY_PROJECT_OPTIONS): DrawingResult {
  const t0 = performance.now();
  if (!breps.length) return NO_BODY_TO_DRAW;
  try {
    const views = {} as DrawingViews, defs = allViewsFor(options.orientation);
    const targetIds = options.views ? [...new Set([...VIEW_IDS, ...options.views])] : ALL_VIEW_IDS;
    const brepKey = breps.map((b, i) => `${brepProjectionId(b)}:${prefixes?.[i] ?? ''}`).join(',');
    const orientKey = options.orientation ?? 'y-';
    const tangentKey = options.tangentEdges ? '1' : '0';
    for (const id of targetIds) {
      const cacheKey = `${id}|${orientKey}|${tangentKey}|${brepKey}`;
      let projected = projectViewCache.get(cacheKey);
      if (projected) {
        projectViewCache.delete(cacheKey);
        projectViewCache.set(cacheKey, projected);
      } else {
        projected = projectBrepHiddenLines(breps, defs[id], { ...(prefixes ? { prefixes } : {}), ...(options.tangentEdges ? { tangentEdges: true } : {}) });
        projectViewCache.set(cacheKey, projected);
        if (projectViewCache.size > PROJECT_VIEW_CACHE_LIMIT) projectViewCache.delete(projectViewCache.keys().next().value!);
      }
      views[id] = projected;
    }
    // DR-6b: exact face names and boundary vertices, before projection. No surface sampling or aliasing.
    views.faces = breps.flatMap((b, bi) => {
      const loops = new Map(b.loops.map(l => [l.id, l])), uses = new Map(b.coedges.map(c => [c.id, c])), edges = new Map(b.edges.map(e => [e.id, e])), vertices = new Map(b.vertices.map(v => [v.id, v]));
      return b.faces.map(f => {
        const ids = new Set<string>();
        for (const lid of f.loops) for (const cid of loops.get(lid)?.coedges ?? []) { const edge = edges.get(uses.get(cid)?.edge ?? ''); if (edge) for (const id of edge.vertices) ids.add(id); }
        return { name: (prefixes?.[bi] ?? '') + (f.name ?? f.id), points: [...ids].flatMap(id => { const v = vertices.get(id); return v ? [[v.point[0], v.point[1], v.point[2]] as [number, number, number]] : []; }) };
      });
    });
    // Reflex corners require actual shared vertex IDs, never projected or spatial coincidence.
    const [body] = breps;
    if (breps.length === 1 && body.bodies.length === 1 && body.bodies[0].kind === 'solid'
      && body.shells.every(shell => shell.closed)
      && body.faces.every(face => face.surface.kind === 'surface' && !/\.facet\d+$/.test(face.name ?? ''))) {
      const vertices = new Map(body.vertices.map(vertex => [vertex.id, vertex.point]));
      const edges: NativeTopEdge[] = [];
      for (const edge of body.edges) {
        if (edge.curve.degree !== 1 || edge.curve.controlPoints.length !== 2) continue;
        const a = vertices.get(edge.vertices[0]), b = vertices.get(edge.vertices[1]);
        if (a && b) edges.push({ name: (prefixes?.[0] ?? '') + (edge.name ?? edge.id), id: edge.id,
          vertices: [edge.vertices[0], edge.vertices[1]], ends: [[...a], [...b]] });
      }
      views.nativeTop = { edges };
    }
    return { ok: true, views, ms: performance.now() - t0 };
  } catch (cause) { return { ok: false, error: cause instanceof Error ? cause.message : String(cause) }; }
}
