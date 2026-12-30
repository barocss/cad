// Vector Network Planar Graph Engine (#3513) — Internal Geometry & Welding Helpers.
import { bezierPoint } from '../bezier';
import { arcOf, bulgeThrough, type P2 } from '../profile';
import type { VectorNetwork, VectorNetworkEdge, VectorNetworkVertex } from './types';

export const VN_EPS = 1e-9;

export function vn_dist(a: readonly [number, number], b: readonly [number, number]): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

export function vn_nextId(prefix: string, existing: readonly { readonly id: string }[]): string {
  const used = new Set<string>();
  for (let i = 0; i < existing.length; i++) used.add(existing[i].id);
  let k = 1;
  while (used.has(`${prefix}${k}`)) k++;
  return `${prefix}${k}`;
}

export function vn_vertexMap(net: VectorNetwork): Map<string, VectorNetworkVertex> {
  const map = new Map<string, VectorNetworkVertex>();
  for (let i = 0; i < net.vertices.length; i++) map.set(net.vertices[i].id, net.vertices[i]);
  return map;
}

export function vn_vertexPt(v: VectorNetworkVertex): P2 {
  return [v.x, v.y];
}

export function vn_clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function vn_lerp2(a: P2, b: P2, t: number): P2 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

export function vn_subdivideCubicBezier(
  p0: P2,
  p1: P2,
  p2: P2,
  p3: P2,
  t: number,
): {
  readonly splitPoint: P2;
  readonly left: readonly [P2, P2, P2, P2];
  readonly right: readonly [P2, P2, P2, P2];
} {
  const q0 = vn_lerp2(p0, p1, t);
  const q1 = vn_lerp2(p1, p2, t);
  const q2 = vn_lerp2(p2, p3, t);
  const r0 = vn_lerp2(q0, q1, t);
  const r1 = vn_lerp2(q1, q2, t);
  const s = vn_lerp2(r0, r1, t);
  return {
    splitPoint: s,
    left: [p0, q0, r0, s],
    right: [s, r1, q2, p3],
  };
}

export function vn_closestTOnLine(a: P2, b: P2, p: P2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (!(len2 > 1e-18)) return 0.5;
  return vn_clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2, 1e-4, 1 - 1e-4);
}

export function vn_closestTOnArc(a: P2, b: P2, bulge: number, p: P2): number {
  const arc = arcOf(a, b, bulge);
  if (!Number.isFinite(arc.radius) || !(arc.radius > VN_EPS) || Math.abs(arc.sweep) <= 1e-12) {
    return vn_closestTOnLine(a, b, p);
  }
  const ang = Math.atan2(p[1] - arc.center[1], p[0] - arc.center[0]);
  let delta = ang - arc.start;
  if (arc.sweep > 0) {
    while (delta < -1e-9) delta += 2 * Math.PI;
    while (delta > 2 * Math.PI + 1e-9) delta -= 2 * Math.PI;
  } else {
    while (delta > 1e-9) delta -= 2 * Math.PI;
    while (delta < -2 * Math.PI - 1e-9) delta += 2 * Math.PI;
  }
  return vn_clamp(delta / arc.sweep, 1e-4, 1 - 1e-4);
}

export function vn_closestTOnBezier(poles: readonly P2[], p: P2): number {
  const samples = 64;
  let bestT = 0.5;
  let bestD = Infinity;
  for (let i = 1; i < samples; i++) {
    const t = i / samples;
    const q = bezierPoint(poles, t);
    const d = vn_dist(q, p);
    if (d < bestD) { bestD = d; bestT = t; }
  }
  let lo = Math.max(1e-4, bestT - 1 / samples);
  let hi = Math.min(1 - 1e-4, bestT + 1 / samples);
  for (let iter = 0; iter < 24; iter++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    const d1 = vn_dist(bezierPoint(poles, m1), p);
    const d2 = vn_dist(bezierPoint(poles, m2), p);
    if (d1 < d2) hi = m2;
    else lo = m1;
  }
  return 0.5 * (lo + hi);
}

export interface VnCornerFilletInfo {
  readonly vertexId: string;
  readonly edgeAId: string;
  readonly edgeBId: string;
  readonly trimA: P2;
  readonly trimB: P2;
  readonly center: P2;
  readonly radius: number;
  readonly startAngle: number;
  readonly sweep: number;
}

export function vn_computeCornerFillet(
  vertex: VectorNetworkVertex,
  edgeA: VectorNetworkEdge,
  edgeB: VectorNetworkEdge,
  vMap: ReadonlyMap<string, VectorNetworkVertex>,
): VnCornerFilletInfo | null {
  const reqR = vertex.cornerRadius ?? 0;
  if (!(reqR > VN_EPS) || edgeA.kind !== 'line' || edgeB.kind !== 'line') return null;
  const otherAId = edgeA.startVertexId === vertex.id ? edgeA.endVertexId : edgeA.startVertexId;
  const otherBId = edgeB.startVertexId === vertex.id ? edgeB.endVertexId : edgeB.startVertexId;
  const vA = vMap.get(otherAId);
  const vB = vMap.get(otherBId);
  if (!vA || !vB) return null;

  const p: P2 = [vertex.x, vertex.y];
  const dAx = vA.x - p[0], dAy = vA.y - p[1];
  const dBx = vB.x - p[0], dBy = vB.y - p[1];
  const lenA = Math.hypot(dAx, dAy);
  const lenB = Math.hypot(dBx, dBy);
  if (!(lenA > 1e-6) || !(lenB > 1e-6)) return null;

  const uAx = dAx / lenA, uAy = dAy / lenA;
  const uBx = dBx / lenB, uBy = dBy / lenB;
  const dot = vn_clamp(uAx * uBx + uAy * uBy, -1, 1);
  const theta = Math.acos(dot);
  if (!(theta > 1e-4) || !(theta < Math.PI - 1e-4)) return null;

  const tanHalf = Math.tan(theta / 2);
  const maxSetback = Math.min(lenA, lenB) * 0.45;
  const maxR = maxSetback * tanHalf;
  const r = Math.min(reqR, maxR);
  if (!(r > VN_EPS)) return null;
  const setback = r / tanHalf;

  const trimA: P2 = [p[0] + uAx * setback, p[1] + uAy * setback];
  const trimB: P2 = [p[0] + uBx * setback, p[1] + uBy * setback];
  const bisX = uAx + uBx;
  const bisY = uAy + uBy;
  const bisLen = Math.hypot(bisX, bisY);
  if (!(bisLen > 1e-9)) return null;
  const centerDist = r / Math.sin(theta / 2);
  const center: P2 = [p[0] + (bisX / bisLen) * centerDist, p[1] + (bisY / bisLen) * centerDist];

  const angA = Math.atan2(trimA[1] - center[1], trimA[0] - center[0]);
  const angB = Math.atan2(trimB[1] - center[1], trimB[0] - center[0]);
  let sweep = angB - angA;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  while (sweep < -Math.PI) sweep += 2 * Math.PI;
  if (Math.abs(sweep) <= 1e-9) return null;

  return {
    vertexId: vertex.id,
    edgeAId: edgeA.id,
    edgeBId: edgeB.id,
    trimA,
    trimB,
    center,
    radius: r,
    startAngle: angA,
    sweep,
  };
}

export function vn_bulgeForRadius(a: P2, b: P2, dragPoint: P2, radius: number): number {
  const chord = vn_dist(a, b);
  if (!(chord > VN_EPS)) return bulgeThrough(a, b, dragPoint);
  if (!Number.isFinite(radius) || radius <= 0) return bulgeThrough(a, b, dragPoint);
  // Clamp explicitly requested radius < chord/2 to the minimum geometrically feasible semicircle (r = chord/2)
  // rather than silently discarding the radius request in favor of dragPoint.
  const r = Math.max(radius, chord * 0.5);
  const cross = (b[0] - a[0]) * (dragPoint[1] - a[1]) - (b[1] - a[1]) * (dragPoint[0] - a[0]);
  const sign = cross < 0 ? 1 : -1;
  const halfSweep = Math.asin(vn_clamp(chord / (2 * r), 0, 1));
  return sign * Math.tan(halfSweep / 2);
}

export function vn_findOrCreateWeldedVertex(
  vertices: VectorNetworkVertex[],
  pt: readonly [number, number],
  weldTol: number,
): string {
  for (let i = 0; i < vertices.length; i++) {
    if (Math.hypot(vertices[i].x - pt[0], vertices[i].y - pt[1]) <= weldTol) {
      return vertices[i].id;
    }
  }
  const id = `v${vertices.length + 1}`;
  vertices.push({ id, x: pt[0], y: pt[1] });
  return id;
}
