import type { BrepProjection, ProjectedCurve, ProjectedEdge, ProjectedXY } from '@barocss/cad';
import { curvePoints, validateCurve } from './curves.js';

export type FaceGuideStyle = 'illustration' | 'continuous';
type XY = ProjectedXY;
interface Fragment { edge: ProjectedEdge; curve: ProjectedCurve; points: XY[]; length: number; body: number; pair: string; start: number; end: number }
interface Node { point: XY; body: number; links: Set<number> }
interface Span { fragment: Fragment; reverse: boolean }
interface Chain { spans: Span[]; start: number; end: number; length: number }
const JOIN_PX = .75, MIN_CHAIN_PX = 4;
const lengthOf = (points: readonly XY[], scale: number) => points.slice(1).reduce((sum, point, i) => sum + Math.hypot(point[0] - points[i][0], point[1] - points[i][1]) * scale, 0);
const segmentDistance = (p: XY, a: XY, b: XY) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], length2 = dx * dx + dy * dy;
  const t = length2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
};
/** Clip a range within one original visible fragment. No segment is created between fragments. */
function clip(fragment: Fragment, from: number, to: number, scale: number): ProjectedCurve | null {
  const points: [number, number][] = []; let along = 0;
  for (let i = 1; i < fragment.points.length; i++) {
    const a = fragment.points[i - 1], b = fragment.points[i], length = Math.hypot(b[0] - a[0], b[1] - a[1]) * scale;
    const lo = Math.max(from, along), hi = Math.min(to, along + length);
    if (length > 0 && hi > lo) {
      const first: [number, number] = [a[0] + (b[0] - a[0]) * (lo - along) / length, a[1] + (b[1] - a[1]) * (lo - along) / length];
      const last: [number, number] = [a[0] + (b[0] - a[0]) * (hi - along) / length, a[1] + (b[1] - a[1]) * (hi - along) / length];
      if (!points.length) points.push(first);
      points.push(last);
    }
    along += length;
  }
  if (points.length < 2) return null;
  return fragment.curve.kind === 'line' ? { kind: 'line', a: points[0], b: points[points.length - 1] } : { kind: 'polyline', points };
}
/** Shared SVG/PNG stroke plan. Ordinary edges and source projection data are never changed. */
export function faceGuideStrokes(projection: BrepProjection, scale: number, style: FaceGuideStyle = 'illustration'): ReadonlyMap<ProjectedEdge, readonly ProjectedCurve[]> {
  if (style !== 'illustration' && style !== 'continuous') throw new Error('faceGuideStyle must be illustration or continuous.');
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0) {
    throw new RangeError(`faceGuideStrokes scale must be a finite positive number (received ${String(scale)}).`);
  }
  const selected = new Map<ProjectedEdge, ProjectedCurve[]>(), fragments: Fragment[] = [];
  for (const edge of projection.edges) {
    if (!edge.faceGuide) continue;
    const pieces = edge.pieces.filter(piece => piece.ink !== false && piece.visible);
    if (style === 'continuous' || edge.guideSource?.kind !== 'normal-region-guide') {
      for (const piece of pieces) validateCurve(piece.curve);
      selected.set(edge, pieces.map(piece => piece.curve)); continue;
    }
    const source = edge.guideSource;
    if (!source.directions.every(direction => direction.reduce((sum, n, i) => sum + n * projection.toward[i], 0) > 0)) continue;
    const pair = source.directions.map(direction => direction.map(n => Math.round(n * 1e6) / 1e6).join(',')).sort().join('|');
    for (const piece of pieces) {
      const points = curvePoints(piece.curve), length = lengthOf(points, scale);
      if (length > 0) fragments.push({ edge, curve: piece.curve, points, length, body: source.bodyIndex, pair, start: -1, end: -1 });
    }
  }
  if (!fragments.length) return selected;
  const nodes: Node[] = [], buckets = new Map<string, number[]>(), epsilon = Math.min(1e-3, JOIN_PX / scale);
  const nodeAt = (point: XY, body: number) => {
    const x = Math.floor(point[0] / epsilon), y = Math.floor(point[1] / epsilon);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const index of buckets.get(`${body}:${x + dx}:${y + dy}`) ?? []) {
      const p = nodes[index].point;
      if (Math.hypot(point[0] - p[0], point[1] - p[1]) <= epsilon) return index;
    }
    const index = nodes.length, key = `${body}:${x}:${y}`, bucket = buckets.get(key) ?? [];
    nodes.push({ point, body, links: new Set() }); bucket.push(index); buckets.set(key, bucket); return index;
  };
  fragments.forEach((fragment, index) => {
    fragment.start = nodeAt(fragment.points[0], fragment.body); fragment.end = nodeAt(fragment.points[fragment.points.length - 1], fragment.body);
    if (fragment.start !== fragment.end) { nodes[fragment.start].links.add(index); nodes[fragment.end].links.add(index); }
  });
  const through = (node: number, pair: string) => nodes[node].links.size === 2 && [...nodes[node].links].every(index => fragments[index].pair === pair);
  const junction = (node: number) => nodes[node].links.size >= 3 && new Set([...nodes[node].links].map(index => fragments[index].pair)).size >= 3;
  const used = new Set(fragments.flatMap((fragment, index) => fragment.start === fragment.end ? [index] : [])), chains: Chain[] = [];
  const walk = (first: number, start: number) => {
    const chain: Chain = { spans: [], start, end: start, length: 0 }; let index = first, node = start;
    while (!used.has(index)) {
      used.add(index); const fragment = fragments[index], reverse = fragment.end === node;
      chain.spans.push({ fragment, reverse }); chain.length += fragment.length; node = reverse ? fragment.start : fragment.end; chain.end = node;
      if (!through(node, fragment.pair)) break;
      const next = [...nodes[node].links].find(candidate => !used.has(candidate));
      if (next === undefined) break;
      index = next;
    }
    chains.push(chain);
  };
  fragments.forEach((fragment, index) => {
    if (used.has(index)) return;
    if (!through(fragment.start, fragment.pair)) walk(index, fragment.start);
    else if (!through(fragment.end, fragment.pair)) walk(index, fragment.end);
  });
  fragments.forEach((fragment, index) => { if (!used.has(index)) walk(index, fragment.start); });
  const outlines = projection.edges.filter(edge => !edge.faceGuide).flatMap(edge => edge.pieces.filter(piece => piece.ink !== false && piece.visible).map(piece => curvePoints(piece.curve)));
  const outlineEnd = (node: number) => nodes[node].links.size === 1 && outlines.some(points => points.some((p, i) => i > 0 && segmentDistance(nodes[node].point, points[i - 1], p) * scale <= 2.5));
  for (const chain of chains) {
    if (chain.length < MIN_CHAIN_PX || chain.start === chain.end) continue;
    const ranges: [number, number][] = [];
    if (junction(chain.start)) ranges.push([0, Math.min(48, .18 * chain.length)]);
    else if (outlineEnd(chain.start)) ranges.push([0, Math.min(28, .10 * chain.length)]);
    if (junction(chain.end)) ranges.push([Math.max(0, chain.length - Math.min(48, .18 * chain.length)), chain.length]);
    else if (outlineEnd(chain.end)) ranges.push([Math.max(0, chain.length - Math.min(28, .10 * chain.length)), chain.length]);
    ranges.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const range of ranges) { const last = merged[merged.length - 1]; if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]); else merged.push([...range]); }
    let along = 0;
    for (const { fragment, reverse } of chain.spans) {
      for (const [from, to] of merged) {
        const lo = Math.max(from, along), hi = Math.min(to, along + fragment.length);
        if (hi <= lo) continue;
        const a = lo - along, b = hi - along;
        const curve = clip(fragment, reverse ? fragment.length - b : a, reverse ? fragment.length - a : b, scale);
        if (curve) { const curves = selected.get(fragment.edge) ?? []; curves.push(curve); selected.set(fragment.edge, curves); }
      }
      along += fragment.length;
    }
  }
  return selected;
}
