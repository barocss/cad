// Edge chains and per-edge blend bottleneck diagnostics:
// - G1 tangent edge chaining (`edgeChain`, `expandTangentEdgeSelection`) across straight and curved B-Rep edges.
// - Ordered multi-segment display polyline extraction (`extractDisplayEdgePolyline`, `polylineMidpoint`).
// - Per-edge geometric radius/distance ceiling analysis (`diagnoseEdgeRadiusBottlenecks`) to isolate bottleneck edges.
import type { DisplayEdge, DisplayMesh, Vec3 } from '../engine/mesh';
import { add, cross, dot, len, scale, sub, unit } from '../engine/vec3';

export const DEFAULT_TANGENT_CHAIN_MAX_TURN_DEG = 15;

export type EdgeBottleneckReason =
  | 'arc-curvature'
  | 'adjacent-face-width'
  | 'face-curvature';

export interface EdgeRadiusBottleneck {
  /** Display edge index in `mesh.edges`. */
  edge: number;
  /** Persistent B-Rep edge names (`mesh.edges[edge].names`). */
  names: readonly string[];
  /** Estimated local upper bound (mm) before self-intersection or adjacent boundary collision. */
  maxSafeMm: number;
  /** Conservative 1-click safe value (`<= maxSafeMm`, rounded down to 0.01 mm). */
  recommendedSafeMm: number;
  /** Primary geometric mechanism limiting this edge. */
  reason: EdgeBottleneckReason;
}

function meshEndpointTol(mesh: DisplayMesh): number {
  const coords = [
    ...mesh.bounds.max.map(Math.abs),
    ...mesh.bounds.min.map(Math.abs),
  ].filter(Number.isFinite);
  return 1e-4 * Math.max(1, ...coords);
}

function rawSegmentsByEdge(mesh: DisplayMesh): Map<number, [Vec3, Vec3][]> {
  const segs = new Map<number, [Vec3, Vec3][]>();
  const L = mesh.edgeLines;
  for (let s = 0; s * 6 + 5 < L.length; s++) {
    const e = mesh.edgeOfSegment[2 * s];
    const list = segs.get(e) ?? [];
    list.push([
      [L[6 * s], L[6 * s + 1], L[6 * s + 2]],
      [L[6 * s + 3], L[6 * s + 4], L[6 * s + 5]],
    ]);
    segs.set(e, list);
  }
  return segs;
}

function chainEdgeSegmentList(
  rawList: readonly [Vec3, Vec3][],
  startHint: Vec3 | undefined,
  nearTol: number,
): { points: Vec3[]; segments: [Vec3, Vec3][] } {
  const list = [...rawList];
  if (!list.length) return { points: [], segments: [] };
  const near = (p: Vec3, q: Vec3) => Math.hypot(...sub(p, q)) <= nearTol;
  const orderedSegments: [Vec3, Vec3][] = [];
  let primaryPoints: Vec3[] = [];

  while (list.length) {
    let start = 0;
    if (orderedSegments.length === 0 && startHint) {
      const idx = list.findIndex(([p, q]) => near(p, startHint) || near(q, startHint));
      if (idx >= 0) start = idx;
    }
    let [p, q] = list.splice(start, 1)[0];
    if (orderedSegments.length === 0 && startHint && !near(p, startHint) && near(q, startHint)) {
      [p, q] = [q, p];
    }
    const pts: Vec3[] = [p, q];
    orderedSegments.push([p, q]);
    while (list.length) {
      const tail = pts[pts.length - 1];
      const k = list.findIndex(([x, y]) => near(x, tail) || near(y, tail));
      if (k < 0) break;
      const [x, y] = list.splice(k, 1)[0];
      const next = near(x, tail) ? y : x;
      orderedSegments.push([tail, next]);
      pts.push(next);
    }
    if (!primaryPoints.length) primaryPoints = pts;
  }
  return { points: primaryPoints, segments: orderedSegments };
}

/** Each edge's primary polyline, ordered from its `a` end to its `b` end. */
function polylines(mesh: DisplayMesh): Map<number, Vec3[]> {
  const segs = rawSegmentsByEdge(mesh);
  const tol = meshEndpointTol(mesh);
  const segTol = Math.max(1e-5, tol * 0.5);
  const out = new Map<number, Vec3[]>();
  for (const e of mesh.edges) {
    const raw = segs.get(e.index);
    if (raw && raw.length > 0) {
      const { points } = chainEdgeSegmentList(raw, e.a, segTol);
      if (points.length >= 2) out.set(e.index, points);
    } else if (Math.hypot(...sub(e.b, e.a)) > 1e-9) {
      out.set(e.index, [e.a, e.b]);
    }
  }
  return out;
}

/**
 * Extract ordered 3D display segments `[p, q][]` for a single display edge,
 * preserving curved arcs and closed circular loops (with straight `[a, b]` fallback).
 */
export function extractDisplayEdgePolyline(mesh: DisplayMesh, edgeIndex: number): [Vec3, Vec3][] {
  const edge = mesh.edges[edgeIndex];
  const tol = meshEndpointTol(mesh);
  const segTol = Math.max(1e-5, tol * 0.5);
  const L = mesh.edgeLines;
  const raw: [Vec3, Vec3][] = [];
  for (let s = 0; s * 6 + 5 < L.length; s++) {
    if (mesh.edgeOfSegment[2 * s] !== edgeIndex) continue;
    raw.push([
      [L[6 * s], L[6 * s + 1], L[6 * s + 2]],
      [L[6 * s + 3], L[6 * s + 4], L[6 * s + 5]],
    ]);
  }
  if (raw.length > 0) {
    return chainEdgeSegmentList(raw, edge?.a, segTol).segments;
  }
  if (edge && Math.hypot(...sub(edge.b, edge.a)) > 1e-9) {
    return [[edge.a, edge.b]];
  }
  return [];
}

/** Point at 50% cumulative arc length along `segments` (for curved/circular edge labels & callouts). */
export function polylineMidpoint(segments: readonly [Vec3, Vec3][], fallback: Vec3 = [0, 0, 0]): Vec3 {
  if (!segments.length) return fallback;
  const lengths = segments.map(([a, b]) => Math.hypot(...sub(b, a)));
  const total = lengths.reduce((acc, d) => acc + d, 0);
  if (!(total > 1e-9)) return segments[0][0];
  let rem = total * 0.5;
  for (let i = 0; i < segments.length; i++) {
    const d = lengths[i];
    if (rem <= d || i === segments.length - 1) {
      const t = d > 1e-9 ? Math.max(0, Math.min(1, rem / d)) : 0.5;
      return add(segments[i][0], scale(sub(segments[i][1], segments[i][0]), t));
    }
    rem -= d;
  }
  return segments[0][0];
}

function endpointOutDirection(edge: DisplayEdge | undefined, at: Vec3, intoPoint: Vec3): Vec3 {
  const chordOut = unit(sub(at, intoPoint));
  const circle = edge?.nativeCircle;
  if (circle && circle.radius > 1e-9) {
    const radial = sub(at, circle.centre);
    const rawTan = cross(circle.normal, radial);
    if (len(rawTan) > 1e-9) {
      const analytic = unit(rawTan);
      return dot(analytic, chordOut) >= 0 ? analytic : scale(analytic, -1);
    }
  }
  return chordOut;
}

/** The edges chained to `edge` (it included) across G1 tangent joints within `maxTurnDeg`. */
export function edgeChain(mesh: DisplayMesh, edge: number, maxTurnDeg = 10): number[] {
  const lines = polylines(mesh);
  const cos = Math.cos((maxTurnDeg * Math.PI) / 180);
  const tol = meshEndpointTol(mesh);
  const ends = (e: number): { at: Vec3; out: Vec3 }[] => {
    const p = lines.get(e);
    if (!p || p.length < 2) return [];
    if (Math.hypot(...sub(p[0], p[p.length - 1])) < tol) return []; // closed loop: a chain of its own
    const meta = mesh.edges[e];
    return [
      { at: p[0], out: endpointOutDirection(meta, p[0], p[1]) },
      { at: p[p.length - 1], out: endpointOutDirection(meta, p[p.length - 1], p[p.length - 2]) },
    ];
  };
  const seen = new Set([edge]);
  const queue = [edge];
  while (queue.length) {
    const e = queue.pop()!;
    for (const end of ends(e)) {
      for (const other of mesh.edges) {
        if (seen.has(other.index)) continue;
        for (const o of ends(other.index)) {
          if (Math.hypot(...sub(o.at, end.at)) < tol && dot(o.out, end.out) <= -cos) {
            seen.add(other.index);
            queue.push(other.index);
            break;
          }
        }
      }
    }
  }
  return [...seen];
}

/** Expand a multi-body edge selection across G1 tangent chains while deduplicating `(body, edge)` pairs. */
export function expandTangentEdgeSelection(
  bodies: readonly { readonly mesh: DisplayMesh }[],
  edges: readonly { readonly body: number; readonly edge: number }[],
  maxTurnDeg = DEFAULT_TANGENT_CHAIN_MAX_TURN_DEG,
): { body: number; edge: number }[] {
  const seen = new Set<string>();
  const out: { body: number; edge: number }[] = [];
  for (const seed of edges) {
    const body = bodies[seed.body];
    const chain = body?.mesh ? edgeChain(body.mesh, seed.edge, maxTurnDeg) : [seed.edge];
    for (const idx of chain) {
      const key = `${seed.body}:${idx}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ body: seed.body, edge: idx });
    }
  }
  return out;
}

function orthogonalAcrossDistance(
  segsA: readonly [Vec3, Vec3][],
  segsB: readonly [Vec3, Vec3][],
  tol: number,
): number {
  let best = Infinity;
  const probe = (fromSegs: readonly [Vec3, Vec3][], ontoSegs: readonly [Vec3, Vec3][]) => {
    for (const [p0, p1] of fromSegs) {
      const samples: Vec3[] = [p0, add(scale(p0, 0.5), scale(p1, 0.5)), p1];
      for (const q of samples) {
        for (const [a, b] of ontoSegs) {
          const ab = sub(b, a);
          const L2 = dot(ab, ab);
          if (!(L2 > tol * tol)) continue;
          const u = dot(sub(q, a), ab) / L2;
          if (u < -0.02 || u > 1.02) continue;
          const clamped = Math.max(0, Math.min(1, u));
          const foot = add(a, scale(ab, clamped));
          const diff = sub(q, foot);
          const dist = len(diff);
          if (dist <= tol || dist >= best) continue;
          const dir = scale(ab, 1 / Math.sqrt(L2));
          const transverse = len(cross(scale(diff, 1 / dist), dir));
          if (transverse > 0.5) best = dist;
        }
      }
    }
  };
  probe(segsA, segsB);
  probe(segsB, segsA);
  return best;
}

function edgesShareOpenEndpoint(a: DisplayEdge, b: DisplayEdge, tol: number): boolean {
  const aClosed = Math.hypot(...sub(a.b, a.a)) <= tol;
  const bClosed = Math.hypot(...sub(b.b, b.a)) <= tol;
  if (aClosed || bClosed) return false;
  const ptsA: Vec3[] = [a.a, a.b];
  const ptsB: Vec3[] = [b.a, b.b];
  for (const pa of ptsA) {
    for (const pb of ptsB) {
      if (Math.hypot(...sub(pa, pb)) <= tol * 2) return true;
    }
  }
  return false;
}

function discreteSmoothMinRadius(pts: readonly Vec3[], tol: number): number {
  if (pts.length < 3) return Infinity;
  let minR = Infinity;
  for (let i = 1; i + 1 < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const u = sub(b, a), v = sub(c, b), w = sub(c, a);
    const lu = len(u), lv = len(v), lw = len(w);
    if (lu <= tol || lv <= tol || lw <= tol) continue;
    const cosTurn = dot(u, v) / (lu * lv);
    if (cosTurn < Math.cos((45 * Math.PI) / 180)) continue; // ignore sharp corner vertices
    const area2 = len(cross(u, w));
    if (area2 <= 1e-9) continue;
    const R = (lu * lv * lw) / (2 * area2);
    if (R > tol && R < minR) minR = R;
  }
  return minR;
}

function roundSafeMm(maxSafeMm: number): number {
  const conservative = Math.floor(maxSafeMm * 0.9 * 100) / 100;
  if (conservative >= 0.05) return conservative;
  return Math.max(0.01, Math.floor(maxSafeMm * 0.8 * 100) / 100);
}

/**
 * Diagnose which selected display edges act as geometric bottlenecks for a requested
 * fillet radius or chamfer distance `requestedSizeMm`.
 *
 * Returns bottleneck edges sorted tightest-first (`maxSafeMm` ascending).
 */
export function diagnoseEdgeRadiusBottlenecks(
  mesh: DisplayMesh,
  edgeIndices: readonly number[],
  requestedSizeMm: number,
): EdgeRadiusBottleneck[] {
  if (!(Number.isFinite(requestedSizeMm) && requestedSizeMm > 0)) return [];
  const uniqueIndices = [...new Set(edgeIndices.filter(i => i >= 0 && i < mesh.edges.length))];
  if (!uniqueIndices.length) return [];

  const tol = meshEndpointTol(mesh);
  const selectedSet = new Set(uniqueIndices);
  const segCache = new Map<number, [Vec3, Vec3][]>();
  const getSegs = (idx: number): [Vec3, Vec3][] => {
    let s = segCache.get(idx);
    if (!s) {
      s = extractDisplayEdgePolyline(mesh, idx);
      segCache.set(idx, s);
    }
    return s;
  };
  const lines = polylines(mesh);

  const facesToEdges = new Map<number, DisplayEdge[]>();
  for (const e of mesh.edges) {
    for (const fi of e.faces) {
      if (fi < 0) continue;
      const list = facesToEdges.get(fi) ?? [];
      list.push(e);
      facesToEdges.set(fi, list);
    }
  }

  const evaluated: {
    edge: number;
    names: readonly string[];
    maxSafeMm: number;
    reason: EdgeBottleneckReason;
  }[] = [];

  for (const idx of uniqueIndices) {
    const e = mesh.edges[idx];
    if (!e) continue;
    let limitMm = Infinity;
    let reason: EdgeBottleneckReason = 'adjacent-face-width';

    const f0 = mesh.faces[e.faces[0]];
    const f1 = mesh.faces[e.faces[1]];
    const incidentFaces = [f0, f1].filter((f): f is NonNullable<typeof f> => Boolean(f));

    // 1. Arc / curve curvature bound on non-straight edges
    if (!e.straight) {
      if (e.nativeCircle && e.nativeCircle.radius > 0) {
        const r = e.nativeCircle.radius;
        const isOpenArc = Math.hypot(...sub(e.b, e.a)) > tol * 2;
        const hasConcaveBoreWall = incidentFaces.some(
          f => f.exact?.kind === 'cylinder' && f.exact.out === -1,
        );
        const hasBoundedCapDisc = incidentFaces.some(
          f => f.kind === 'plane' && f.area > 0 && f.area <= Math.PI * r * r * 1.08,
        );
        const isConvexCylinderWall = incidentFaces.some(
          f => f.exact?.kind === 'cylinder' && f.exact.out !== -1,
        );
        // Convex corner arcs, boss rims, and pocket floor discs all collapse when offset >= r.
        // Wide-plate hole rims (closed circle on a concave bore wall with large exterior plate area) are exempt.
        if (isConvexCylinderWall || hasBoundedCapDisc || (isOpenArc && !hasConcaveBoreWall)) {
          if (r < limitMm) {
            limitMm = r;
            reason = 'arc-curvature';
          }
        }
      } else {
        const pts = lines.get(idx);
        const hasConcaveBoreWall = incidentFaces.some(
          f => f.exact?.kind === 'cylinder' && f.exact.out === -1,
        );
        if (pts && !hasConcaveBoreWall) {
          const minR = discreteSmoothMinRadius(pts, tol);
          if (minR < limitMm) {
            limitMm = minR;
            reason = 'arc-curvature';
          }
        }
      }
    }

    // 2. Transverse perpendicular clearance across each incident face
    const eSegs = getSegs(idx);
    if (eSegs.length > 0) {
      for (const fi of e.faces) {
        const siblings = facesToEdges.get(fi);
        if (!siblings) continue;
        for (const oe of siblings) {
          if (oe.index === idx) continue;
          if (edgesShareOpenEndpoint(e, oe, tol)) continue;
          const of0 = mesh.faces[oe.faces[0]];
          const of1 = mesh.faces[oe.faces[1]];
          if (of0?.freeform && of1?.freeform && dot(of0.normal, of1.normal) > 0.96) continue;
          const across = orthogonalAcrossDistance(eSegs, getSegs(oe.index), tol);
          if (!Number.isFinite(across)) continue;
          const room = selectedSet.has(oe.index) ? across * 0.5 : across;
          if (room < limitMm) {
            limitMm = room;
            reason = 'adjacent-face-width';
          }
        }
      }
    }

    // 3. Incident curved face radius (for non-rim edges running along a curved face)
    for (const f of incidentFaces) {
      if (f.kind === 'curved' && typeof f.radius === 'number' && f.radius > 0) {
        if (e.nativeCircle && Math.abs(e.nativeCircle.radius - f.radius) <= 1e-2 * Math.max(1, f.radius)) {
          continue;
        }
        if (f.radius < limitMm) {
          limitMm = f.radius;
          reason = 'face-curvature';
        }
      }
    }

    if (Number.isFinite(limitMm) && limitMm > 0) {
      evaluated.push({ edge: idx, names: e.names, maxSafeMm: limitMm, reason });
    }
  }

  if (!evaluated.length) return [];
  evaluated.sort((a, b) => a.maxSafeMm - b.maxSafeMm);

  const directViolations = evaluated.filter(item => item.maxSafeMm < requestedSizeMm * 1.02);
  if (directViolations.length > 0) {
    return directViolations.map(item => ({
      ...item,
      recommendedSafeMm: roundSafeMm(item.maxSafeMm),
    }));
  }

  // Secondary miter/corner pinch: tightest subset near requestedSizeMm when significantly tighter than peers.
  const tightest = evaluated[0].maxSafeMm;
  const loosest = evaluated[evaluated.length - 1].maxSafeMm;
  if (tightest < requestedSizeMm * 1.35 && loosest > tightest * 1.25) {
    return evaluated
      .filter(item => item.maxSafeMm <= tightest * 1.15)
      .map(item => ({
        ...item,
        recommendedSafeMm: roundSafeMm(item.maxSafeMm),
      }));
  }

  return [];
}
