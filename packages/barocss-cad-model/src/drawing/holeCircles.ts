import type { ProjectedEdge } from '@barocss/cad';
import { roundIn } from './dimensions';
import type { DimPoint, DrawingViews, ViewId, XY } from './types';

const SAME = 1e-6;
const ORTHO = ['top', 'front', 'right'] as const;
const r6 = (v: number) => Math.round(v / SAME) * SAME;

export interface Hole { view: ViewId; at: XY; radius: number; ref: DimPoint; edge: ProjectedEdge; callout: string | null }

/** A circle's arcs (by their 3D centre and radius) adding up to a whole turn: one round outline (a hole's rim, a boss). */
interface Circle { c: readonly number[]; r: number; n: readonly number[]; edge: ProjectedEdge; owner?: string; sweep: number }
const keyOf = (c: readonly number[], r: number) => [c[0], c[1], c[2], r].map(r6).join(',');
/** The distance between two centres square to an axis (rims of one hole: 0). */
function across(a: readonly number[], b: readonly number[], n: readonly number[]): number {
  const d0 = a[0] - b[0], d1 = a[1] - b[1], d2 = a[2] - b[2], t = d0 * n[0] + d1 * n[1] + d2 * n[2];
  return Math.hypot(d0 - n[0] * t, d1 - n[1] * t, d2 - n[2] * t);
}

const holesOfCache = new WeakMap<DrawingViews, {
  front: DrawingViews['front'];
  top: DrawingViews['top'];
  right: DrawingViews['right'];
  fLen: number;
  tLen: number;
  rLen: number;
  callout: (edge: string) => string | null;
  locationOwner?: (edge: string) => string | null;
  holes: Hole[];
}>();

/** The holes of every orthographic view: whole circles that show round, each in the first view it does (by its 3D centre). */
export function holesOf(views: DrawingViews, callout: (edge: string) => string | null, locationOwner?: (edge: string) => string | null): Hole[] {
  const cached = holesOfCache.get(views);
  if (cached && cached.front === views.front && cached.top === views.top && cached.right === views.right
    && cached.fLen === views.front.edges.length && cached.tLen === views.top.edges.length && cached.rLen === views.right.edges.length
    && cached.callout === callout && cached.locationOwner === locationOwner) {
    return cached.holes.slice();
  }
  const out: Hole[] = [];
  type SeenView = { toward: readonly number[]; list: Circle[] };
  const seenViews: SeenView[] = [];
  const cellKey = (x: number, y: number) => ((x + 32768) & 0xffff) * 65536 + ((y + 32768) & 0xffff);
  for (const id of ORTHO) {
    const pr = views[id], circles = new Map<string, Circle>();
    let maxCoord = 1;
    for (const e of pr.edges) {
      if (!e.circle || e.circle.exteriorSilhouette || !roundIn(pr, e)) continue;
      const owner = locationOwner?.(e.name) ?? undefined;
      const cc = e.circle.center;
      const absMax = Math.max(Math.abs(cc[0]), Math.abs(cc[1]), Math.abs(cc[2]));
      if (absMax > maxCoord) maxCoord = absMax;
      const k = keyOf(cc, e.circle.radius) + (owner ?? ''), had = circles.get(k);
      if (had) had.sweep += e.circle.sweep;
      else circles.set(k, { c: cc, r: e.circle.radius, n: e.circle.normal, edge: e, owner, sweep: e.circle.full ? 2 * Math.PI : e.circle.sweep });
    }
    const parallelSeen: Circle[] = [];
    for (const sv of seenViews) {
      const d = sv.toward[0] * pr.toward[0] + sv.toward[1] * pr.toward[1] + sv.toward[2] * pr.toward[2];
      if (Math.abs(d) >= 1 - 1e-3) {
        for (const s of sv.list) {
          parallelSeen.push(s);
          const absMax = Math.max(Math.abs(s.c[0]), Math.abs(s.c[1]), Math.abs(s.c[2]));
          if (absMax > maxCoord) maxCoord = absMax;
        }
      }
    }
    const cell = Math.max(1, 0.01 * maxCoord);
    const grid = new Map<number, Circle[]>();
    const insert = (c: Circle, u: number, v: number) => {
      const k = cellKey(Math.floor(u / cell), Math.floor(v / cell)), bucket = grid.get(k);
      if (bucket) bucket.push(c); else grid.set(k, [c]);
    };
    const dot3 = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    for (const s of parallelSeen) insert(s, dot3(s.c, pr.right), dot3(s.c, pr.up));
    const added: Circle[] = [];
    for (const c of circles.values()) {
      if (c.sweep < 2 * Math.PI - 1e-6) continue;
      const u = dot3(c.c, pr.right), v = dot3(c.c, pr.up);
      const cx = Math.floor(u / cell), cy = Math.floor(v / cell);
      let dup = false;
      for (let dx = -1; dx <= 1 && !dup; dx++) for (let dy = -1; dy <= 1 && !dup; dy++) {
        const bucket = grid.get(cellKey(cx + dx, cy + dy));
        if (!bucket) continue;
        for (const s of bucket) {
          if (s.owner === c.owner && Math.abs(s.r - c.r) <= SAME
            && Math.abs(s.n[0] * c.n[0] + s.n[1] * c.n[1] + s.n[2] * c.n[2]) >= 1 - SAME
            && across(c.c, s.c, c.n) <= SAME) { dup = true; break; }
        }
      }
      if (dup) continue;
      insert(c, u, v);
      added.push(c);
      out.push({ view: id, at: [u, v], radius: c.r, edge: c.edge, ref: { edge: c.edge.name, at: 'center', near: [c.c[0], c.c[1], c.c[2]] }, callout: callout(c.edge.name) });
    }
    if (added.length) seenViews.push({ toward: pr.toward, list: added });
  }
  holesOfCache.set(views, {
    front: views.front,
    top: views.top,
    right: views.right,
    fLen: views.front.edges.length,
    tLen: views.top.edges.length,
    rLen: views.right.edges.length,
    callout,
    locationOwner,
    holes: out,
  });
  return out.slice();
}

export function holeCalloutKey(callout: string | null, radius: number): string {
  return (callout ?? `Ø${r6(2 * radius)}`).replace(/^\d+× /, '');
}

export function holeCalloutGroups(holes: readonly Hole[], locationOwner?: (edge: string) => string | null, holeKind?: (edge: string) => string | null): Map<string, Hole[]> {
  const kinds = new Map<string, Hole[]>();
  let cboreByCell: Map<string, Hole[]> | null = null;
  for (const h of holes) {
    if (h.callout && /CBORE|CSK/.test(h.callout)) {
      if (!cboreByCell) cboreByCell = new Map();
      const k = `${h.view}|${Math.floor(h.at[0] * 10)}|${Math.floor(h.at[1] * 10)}`;
      const bucket = cboreByCell.get(k);
      if (bucket) bucket.push(h); else cboreByCell.set(k, [h]);
    }
  }
  for (const h of holes) {
    if (cboreByCell) {
      const owner = locationOwner?.(h.edge.name);
      const cx = Math.floor(h.at[0] * 10), cy = Math.floor(h.at[1] * 10);
      let hasInner = false;
      for (let dx = -1; dx <= 1 && !hasInner; dx++) for (let dy = -1; dy <= 1 && !hasInner; dy++) {
        const bucket = cboreByCell.get(`${h.view}|${cx + dx}|${cy + dy}`);
        if (!bucket) continue;
        for (const other of bucket) {
          if (other.radius < h.radius - SAME && Math.abs(other.at[0] - h.at[0]) <= SAME && Math.abs(other.at[1] - h.at[1]) <= SAME && (owner ? owner === locationOwner?.(other.edge.name) : true)) {
            hasInner = true; break;
          }
        }
      }
      if (hasInner) continue;
    }
    const key = holeCalloutKey(holeKind?.(h.edge.name) ?? h.callout, h.radius);
    const group = kinds.get(key);
    if (group) group.push(h);
    else kinds.set(key, [h]);
  }
  return kinds;
}
