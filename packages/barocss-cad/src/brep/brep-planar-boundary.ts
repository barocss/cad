import type { BrepCoedge, BrepEdge } from './brep-core.js';
import type { XY } from '../types.js';

import { isForward } from './brep-core.js';

export type Triangle = [number, number, number];
export const turn = (o: XY, a: XY, b: XY) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

const opposite = (a: number, b: number) => a < 0 && b > 0 || a > 0 && b < 0;

/** Refine proper chord crossings with the original edge parameters shared by the incident faces. */
export function requestCrossingChordSplits(
  ring: readonly XY[], boundary: readonly BrepCoedge[], edges: ReadonlyMap<string, BrepEdge>,
  parameters: ReadonlyMap<string, readonly number[]>, facetEdges: ReadonlySet<string>, splits: Map<string, Set<number>>,
  budget?: { remaining: number },
): 'clear' | 'split' | 'blocked' {
  return requestMultiRingCrossingChordSplits([ring], [boundary], edges, parameters, facetEdges, splits, budget);
}

/** Refine proper intra-ring and inter-ring chord crossings across outer + hole loops via X-sorted sweep. */
export function requestMultiRingCrossingChordSplits(
  rings: readonly (readonly XY[])[], boundaries: readonly (readonly BrepCoedge[])[], edges: ReadonlyMap<string, BrepEdge>,
  parameters: ReadonlyMap<string, readonly number[]>, facetEdges: ReadonlySet<string>, splits: Map<string, Set<number>>,
  budget?: { remaining: number },
): 'clear' | 'split' | 'blocked' {
  const crossedByRing = rings.map(() => new Set<number>());
  const segs: { ri: number; i: number; n: number; a: XY; b: XY; x0: number; x1: number; y0: number; y1: number }[] = [];
  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri], n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i], b = ring[(i + 1) % n];
      segs.push({
        ri, i, n, a, b,
        x0: a[0] < b[0] ? a[0] : b[0], x1: a[0] > b[0] ? a[0] : b[0],
        y0: a[1] < b[1] ? a[1] : b[1], y1: a[1] > b[1] ? a[1] : b[1],
      });
    }
  }
  segs.sort((p, q) => p.x0 - q.x0);
  for (let p = 0; p < segs.length; p++) {
    const s = segs[p];
    for (let q = p + 1; q < segs.length; q++) {
      const t = segs[q];
      if (t.x0 > s.x1) break;
      if (t.y0 > s.y1 || t.y1 < s.y0) continue;
      if (s.ri === t.ri && (t.i === (s.i + 1) % s.n || s.i === (t.i + 1) % s.n)) continue;
      if (budget && --budget.remaining < 0) return 'blocked';
      if (opposite(turn(s.a, s.b, t.a), turn(s.a, s.b, t.b)) && opposite(turn(t.a, t.b, s.a), turn(t.a, t.b, s.b))) {
        crossedByRing[s.ri].add(s.i);
        crossedByRing[t.ri].add(t.i);
      }
    }
  }
  if (crossedByRing.every(c => !c.size)) return 'clear';

  let scheduled = false;
  for (let ri = 0; ri < rings.length; ri++) {
    const crossed = crossedByRing[ri];
    if (!crossed.size) continue;
    let offset = 0;
    for (const coedge of boundaries[ri]) {
      const id = coedge.edge, ts = parameters.get(id)!, count = ts.length - 1;
      if (edges.get(id)!.curve.degree > 1 && !facetEdges.has(id)) {
        for (let i = 0; i < count; i++) {
          if (!crossed.has(offset + i)) continue;
          const j = isForward(coedge) ? i : count - 1 - i;
          const midpoint = (ts[j] + ts[j + 1]) / 2;
          if (!(midpoint > ts[j] && midpoint < ts[j + 1])) continue;
          (splits.get(id) ?? splits.set(id, new Set()).get(id)!).add(j);
          scheduled = true;
        }
      }
      offset += count;
    }
  }
  return scheduled ? 'split' : 'blocked';
}

/** A retry must use every original ring segment once and each interior segment twice in opposite directions. */
export function matchesMultiRingPolygonBoundary(outer: readonly XY[], holes: readonly (readonly XY[])[], tris: readonly Triangle[]): boolean {
  const points: XY[] = [...outer];
  const boundary = new Set<string>();
  const addRing = (first: number, length: number) => {
    for (let i = 0; i < length; i++) boundary.add(`${first + i}:${first + (i + 1) % length}`);
  };
  addRing(0, outer.length);
  for (const hole of holes) {
    if (!hole.length) continue;
    const first = points.length;
    points.push(...hole);
    addRing(first, hole.length);
  }
  const edges = new Set<string>();
  for (const [a, b, c] of tris) {
    if (turn(points[a], points[b], points[c]) < 0) return false;
    for (const [from, to] of [[a, b], [b, c], [c, a]]) {
      const edge = `${from}:${to}`;
      if (edges.has(edge)) return false;
      edges.add(edge);
    }
  }
  for (const edge of boundary) if (!edges.delete(edge)) return false;
  for (const edge of edges) {
    const [a, b] = edge.split(':');
    if (!edges.has(`${b}:${a}`)) return false;
  }
  return true;
}

/** A retry must use every original segment once and each interior segment twice in opposite directions. */
export function matchesPolygonBoundary(outer: readonly XY[], hole: readonly XY[], tris: readonly Triangle[]): boolean {
  return matchesMultiRingPolygonBoundary(outer, hole.length ? [hole] : [], tris);
}
