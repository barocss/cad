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
): 'clear' | 'split' | 'blocked' {
  const crossed = new Set<number>();
  for (let i = 0; i < ring.length - 2; i++) {
    const a = ring[i], b = ring[i + 1], end = i === 0 ? ring.length - 1 : ring.length;
    for (let j = i + 2; j < end; j++) {
      const c = ring[j], d = ring[(j + 1) % ring.length];
      if (opposite(turn(a, b, c), turn(a, b, d)) && opposite(turn(c, d, a), turn(c, d, b))) {
        crossed.add(i);
        crossed.add(j);
      }
    }
  }
  if (!crossed.size) return 'clear';

  let offset = 0, scheduled = false;
  for (const coedge of boundary) {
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
  return scheduled ? 'split' : 'blocked';
}

/** Refine proper intra-ring and inter-ring chord crossings across outer + hole loops. */
export function requestMultiRingCrossingChordSplits(
  rings: readonly (readonly XY[])[], boundaries: readonly (readonly BrepCoedge[])[], edges: ReadonlyMap<string, BrepEdge>,
  parameters: ReadonlyMap<string, readonly number[]>, facetEdges: ReadonlySet<string>, splits: Map<string, Set<number>>,
): 'clear' | 'split' | 'blocked' {
  const crossedByRing = rings.map(() => new Set<number>());
  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri], crossed = crossedByRing[ri];
    for (let i = 0; i < ring.length - 2; i++) {
      const a = ring[i], b = ring[i + 1], end = i === 0 ? ring.length - 1 : ring.length;
      for (let j = i + 2; j < end; j++) {
        const c = ring[j], d = ring[(j + 1) % ring.length];
        if (opposite(turn(a, b, c), turn(a, b, d)) && opposite(turn(c, d, a), turn(c, d, b))) {
          crossed.add(i);
          crossed.add(j);
        }
      }
    }
    for (let rj = ri + 1; rj < rings.length; rj++) {
      const other = rings[rj], crossedOther = crossedByRing[rj];
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        for (let j = 0; j < other.length; j++) {
          const c = other[j], d = other[(j + 1) % other.length];
          if (opposite(turn(a, b, c), turn(a, b, d)) && opposite(turn(c, d, a), turn(c, d, b))) {
            crossed.add(i);
            crossedOther.add(j);
          }
        }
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
