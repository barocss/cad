import { evaluateNurbs2D2 } from '../nurbs/curves/nurbs-subcurve-2d.js';
import type { XY } from '../types.js';
import { type CurveSegment2, TWO_PI, segStart, segEnd, segAt, segReverse, segPart, samples, paramOf, hypotWithin, pointWithinSeg } from './curved-arrangement-primitives.js';
import { intersectSegments, type Piece, type Edge, type Half, halves, curveTolerance, type LooseEndAuditPolicy, joinLooseEnds, tangentOrder } from './curved-arrangement-intersections.js';
import { clamp } from '../core/vec3.js';
export function arrange(rings: readonly { polygon: number; ring: readonly CurveSegment2[] }[], tolerance?: number, joinEnds = false, audit?: LooseEndAuditPolicy) {
  const pieces: Piece[] = [];
  for (const { polygon, ring } of rings) for (const seg of ring) for (const h of halves(seg)) pieces.push({ seg: h, polygon });
  const eps = tolerance ?? curveTolerance(rings.map(r => r.ring));
  // Vertices with a tolerance grid: pure 31-bit SMI keys in the common ±16384 range and inline single-vertex
  // values (>= 0) avoid HeapNumber + single-element Array allocations in hot lookups; multi-vertex cells spill
  // into `overflow` indexed by `-(raw + 1)`.
  const points: XY[] = [];
  const smiGrid = new Map<number, number>();
  const bigGrid = new Map<number, number>();
  const fallbackGrid = new Map<string, number>();
  const overflow: number[][] = [];
  const cell = eps * 64;
  const SMI_BIAS = 16384;
  const GRID_BIAS = 33554432, GRID_STRIDE = 67108864;
  const inIntGrid = (cx: number, cy: number) => cx >= -GRID_BIAS && cx < GRID_BIAS && cy >= -GRID_BIAS && cy < GRID_BIAS;
  const findInCell = (raw: number | undefined, px: number, py: number): number => {
    if (raw === undefined) return -1;
    if (raw >= 0) {
      const q = points[raw];
      return hypotWithin(q[0] - px, q[1] - py, eps) ? raw : -1;
    }
    const g = overflow[-raw - 1];
    for (let k = 0; k < g.length; k++) {
      const v = g[k], q = points[v];
      if (hypotWithin(q[0] - px, q[1] - py, eps)) return v;
    }
    return -1;
  };
  const insertSmi = (key: number, v: number): void => {
    const prev = smiGrid.get(key);
    if (prev === undefined) { smiGrid.set(key, v); return; }
    if (prev >= 0) { smiGrid.set(key, -(overflow.length + 1)); overflow.push([prev, v]); }
    else overflow[-prev - 1].push(v);
  };
  const insertBig = (key: number, v: number): void => {
    const prev = bigGrid.get(key);
    if (prev === undefined) { bigGrid.set(key, v); return; }
    if (prev >= 0) { bigGrid.set(key, -(overflow.length + 1)); overflow.push([prev, v]); }
    else overflow[-prev - 1].push(v);
  };
  const insertFallback = (key: string, v: number): void => {
    const prev = fallbackGrid.get(key);
    if (prev === undefined) { fallbackGrid.set(key, v); return; }
    if (prev >= 0) { fallbackGrid.set(key, -(overflow.length + 1)); overflow.push([prev, v]); }
    else overflow[-prev - 1].push(v);
  };
  const vid = (p: XY) => {
    // (Neighbour cells only where p lies within 2 eps of their side: a cell is 64 eps wide, the rest hold no point within
    // eps. The same first point as a look at all nine.)
    const px = p[0], py = p[1], gx = Math.floor(px / cell), gy = Math.floor(py / cell), r = 2 * eps;
    const x0 = px - gx * cell <= r ? -1 : 0, x1 = (gx + 1) * cell - px <= r ? 1 : 0, y0 = py - gy * cell <= r ? -1 : 0, y1 = (gy + 1) * cell - py <= r ? 1 : 0;
    if (x0 === 0 && x1 === 0 && y0 === 0 && y1 === 0 && gx >= -SMI_BIAS && gx < SMI_BIAS && gy >= -SMI_BIAS && gy < SMI_BIAS) {
      const key = ((gx + SMI_BIAS) << 15) | (gy + SMI_BIAS);
      const raw = smiGrid.get(key);
      if (raw !== undefined) {
        const hit = findInCell(raw, px, py);
        if (hit >= 0) return hit;
        const v = points.length; points.push(p);
        if (raw >= 0) { smiGrid.set(key, -(overflow.length + 1)); overflow.push([raw, v]); }
        else overflow[-raw - 1].push(v);
        return v;
      }
      const v = points.length; points.push(p); smiGrid.set(key, v); return v;
    }
    if (gx + x0 >= -SMI_BIAS && gx + x1 < SMI_BIAS && gy + y0 >= -SMI_BIAS && gy + y1 < SMI_BIAS) {
      for (let i = x0; i <= x1; i++) {
        const bx = (gx + i + SMI_BIAS) << 15;
        for (let j = y0; j <= y1; j++) {
          const hit = findInCell(smiGrid.get(bx | (gy + j + SMI_BIAS)), px, py);
          if (hit >= 0) return hit;
        }
      }
      const v = points.length; points.push(p);
      insertSmi(((gx + SMI_BIAS) << 15) | (gy + SMI_BIAS), v);
      return v;
    }
    for (let i = x0; i <= x1; i++) {
      const cx = gx + i;
      for (let j = y0; j <= y1; j++) {
        const cy = gy + j;
        const raw = (cx >= -SMI_BIAS && cx < SMI_BIAS && cy >= -SMI_BIAS && cy < SMI_BIAS)
          ? smiGrid.get(((cx + SMI_BIAS) << 15) | (cy + SMI_BIAS))
          : inIntGrid(cx, cy) ? bigGrid.get((cx + GRID_BIAS) * GRID_STRIDE + (cy + GRID_BIAS)) : fallbackGrid.get(cx + ',' + cy);
        const hit = findInCell(raw, px, py);
        if (hit >= 0) return hit;
      }
    }
    const v = points.length; points.push(p);
    if (gx >= -SMI_BIAS && gx < SMI_BIAS && gy >= -SMI_BIAS && gy < SMI_BIAS) {
      insertSmi(((gx + SMI_BIAS) << 15) | (gy + SMI_BIAS), v);
    } else if (inIntGrid(gx, gy)) {
      insertBig((gx + GRID_BIAS) * GRID_STRIDE + (gy + GRID_BIAS), v);
    } else {
      insertFallback(gx + ',' + gy, v);
    }
    return v;
  };
  const cuts = pieces.map(p => [segStart(p.seg), segEnd(p.seg)]);
  // (A general curve's box is its samples' padded by its longest chord: the samples' own box missed a cut that ends on
  // the curve where it bulges between two samples, 3 µm past them, and the crossing was never looked for. L4 fuzz 173,
  // D207.)
  const n = pieces.length;
  const minX = new Float64Array(n), minY = new Float64Array(n), maxX = new Float64Array(n), maxY = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const s = pieces[i].seg;
    if (s.kind === 'line') {
      const ax = s.a[0], ay = s.a[1], bx = s.b[0], by = s.b[1];
      minX[i] = (ax < bx ? ax : bx) - eps;
      minY[i] = (ay < by ? ay : by) - eps;
      maxX[i] = (ax > bx ? ax : bx) + eps;
      maxY[i] = (ay > by ? ay : by) + eps;
    } else if (s.kind === 'arc') {
      const r = Math.abs(s.r);
      minX[i] = s.c[0] - r - eps;
      minY[i] = s.c[1] - r - eps;
      maxX[i] = s.c[0] + r + eps;
      maxY[i] = s.c[1] + r + eps;
    } else {
      const { lo, hi } = samples(s);
      minX[i] = lo[0] - eps;
      minY[i] = lo[1] - eps;
      maxX[i] = hi[0] + eps;
      maxY[i] = hi[1] + eps;
    }
  }
  if (n <= 24) {
    for (let i = 0; i < n; i++) {
      const ax0 = minX[i], ay0 = minY[i], ax1 = maxX[i], ay1 = maxY[i];
      for (let j = i + 1; j < n; j++) {
        if (ax1 < minX[j] || maxX[j] < ax0 || ay1 < minY[j] || maxY[j] < ay0) continue;
        const pts = intersectSegments(pieces[i].seg, pieces[j].seg, eps);
        for (let k = 0; k < pts.length; k++) { cuts[i].push(pts[k]); cuts[j].push(pts[k]); }
      }
    }
  } else {
    const order = new Int32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    order.sort((a, b) => minX[a] - minX[b] || a - b);
    // Sweep on minX and process overlapping pairs in canonical (lo, hi) order so vertex registration is bit-identical.
    const pairs: number[] = [];
    for (let ai = 0; ai < n; ai++) {
      const i = order[ai], ax1 = maxX[i], ay0 = minY[i], ay1 = maxY[i];
      for (let bi = ai + 1; bi < n; bi++) {
        const j = order[bi];
        if (minX[j] > ax1) break;
        if (ay1 < minY[j] || maxY[j] < ay0) continue;
        const lo = i < j ? i : j, hi = i < j ? j : i;
        pairs.push(lo * n + hi);
      }
    }
    pairs.sort((a, b) => a - b);
    for (let p = 0; p < pairs.length; p++) {
      const code = pairs[p], lo = Math.floor(code / n), hi = code - lo * n;
      const pts = intersectSegments(pieces[lo].seg, pieces[hi].seg, eps);
      for (let k = 0; k < pts.length; k++) { cuts[lo].push(pts[k]); cuts[hi].push(pts[k]); }
    }
  }
  // Coincident pieces share endpoints and a midpoint (within tolerance).
  const edges: Edge[] = [], edgesBetween = new Map<number, number[]>();
  const eps4 = 4 * eps;
  const addSubEdge = (pc: Piece, u0: number, v0: number, u1: number, v1: number) => {
    const seg = segPart(pc.seg, u0, u1, points[v0], points[v1]);
    const forward = v0 < v1, lo = forward ? v0 : v1, hi = forward ? v1 : v0;
    const key = lo * 67108864 + hi;
    let list = edgesBetween.get(key);
    let e = -1;
    if (list !== undefined) {
      let mid: XY | undefined;
      for (let li = 0; li < list.length; li++) {
        const k = list[li], ekSeg = edges[k].seg;
        if (seg.kind === 'line' && ekSeg.kind === 'line') { e = k; break; }
        if (mid === undefined) mid = segAt(seg, 0.5);
        if (pointWithinSeg(ekSeg, mid, eps4)) { e = k; break; }
      }
    }
    if (e < 0) {
      e = edges.length;
      edges.push({ u: lo, v: hi, seg: forward ? seg : segReverse(seg), c0: 0, c1: 0, extraCount: null });
      if (list !== undefined) list.push(e);
      else { list = [e]; edgesBetween.set(key, list); }
    }
    if (pc.polygon >= 0) {
      const delta = forward ? 1 : -1, edge = edges[e];
      if (pc.polygon === 0) edge.c0 += delta;
      else if (pc.polygon === 1) edge.c1 += delta;
      else {
        let c = edge.extraCount;
        if (!c) { c = new Map(); edge.extraCount = c; }
        c.set(pc.polygon, (c.get(pc.polygon) ?? 0) + delta);
      }
    }
  };
  for (let i = 0; i < n; i++) {
    const pc = pieces[i], ci = cuts[i], m = ci.length;
    if (m === 2) {
      const p0 = ci[0], p1 = ci[1];
      let u0: number, u1: number;
      if (pc.seg.kind === 'line' && (pc.seg.b[0] !== pc.seg.a[0] || pc.seg.b[1] !== pc.seg.a[1])) {
        u0 = 0; u1 = 1;
      } else {
        u0 = clamp(paramOf(pc.seg, p0), 0, 1);
        u1 = clamp(paramOf(pc.seg, p1), 0, 1);
      }
      const v0 = vid(p0), v1 = vid(p1);
      if (v0 !== v1) {
        if (u0 <= u1) { if (u1 - u0 > 0) addSubEdge(pc, u0, v0, u1, v1); }
        else { if (u0 - u1 > 0) addSubEdge(pc, u1, v1, u0, v0); }
      }
      continue;
    }
    const params = new Array<{ u: number; v: number }>(m);
    for (let k = 0; k < m; k++) {
      const p = ci[k];
      params[k] = { u: clamp(paramOf(pc.seg, p), 0, 1), v: vid(p) };
    }
    params.sort((x, y) => x.u - y.u);
    let prevU = params[0].u, prevV = params[0].v;
    for (let k = 1; k < m; k++) {
      const st = params[k];
      if (st.v === prevV) continue;
      if (st.u - prevU > 0) addSubEdge(pc, prevU, prevV, st.u, st.v);
      prevU = st.u; prevV = st.v;
    }
  }
  if (joinEnds) joinLooseEnds(points, edges, eps, audit);
  // Half-edges ordered by leaving tangent, then curvature (the more leftward-curving one later).
  const edgeCount = edges.length, halfCount = edgeCount * 2;
  const half = new Array<Half>(halfCount);
  const halfAngle = new Float64Array(halfCount);
  const halfCurv = new Float64Array(halfCount);
  const outgoing: number[][] = new Array(points.length);
  for (let i = 0; i < points.length; i++) outgoing[i] = [];
  for (let i = 0; i < edgeCount; i++) {
    const e = edges[i], u = e.u, v = e.v, h0 = 2 * i, h1 = h0 + 1;
    half[h0] = { from: u, to: v, edge: i, twin: h1, next: -1, face: -1 };
    half[h1] = { from: v, to: u, edge: i, twin: h0, next: -1, face: -1 };
    outgoing[u].push(h0);
    outgoing[v].push(h1);
    const s = e.seg;
    if (s.kind === 'line') {
      const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1];
      let a0 = Math.atan2(dy, dx); if (a0 <= -Math.PI + 1e-12) a0 += TWO_PI;
      let a1 = Math.atan2(-dy, -dx); if (a1 <= -Math.PI + 1e-12) a1 += TWO_PI;
      halfAngle[h0] = a0; halfCurv[h0] = 0;
      halfAngle[h1] = a1; halfCurv[h1] = 0;
    } else if (s.kind === 'arc') {
      const t0 = s.t0, dir0 = Math.sign(s.sweep);
      let a0 = Math.atan2(Math.cos(t0) * dir0, -Math.sin(t0) * dir0); if (a0 <= -Math.PI + 1e-12) a0 += TWO_PI;
      halfAngle[h0] = a0; halfCurv[h0] = dir0 / s.r;
      const t1 = t0 + s.sweep, dir1 = -dir0;
      let a1 = Math.atan2(Math.cos(t1) * dir1, -Math.sin(t1) * dir1); if (a1 <= -Math.PI + 1e-12) a1 += TWO_PI;
      halfAngle[h1] = a1; halfCurv[h1] = dir1 / s.r;
    } else if (s.nurbs) {
      // Analytic 1st and 2nd derivatives for NURBS curve segments (#1543).
      const dt = s.t1 - s.t0;
      const d0 = evaluateNurbs2D2(s.nurbs, s.t0);
      const vx0 = d0.d1[0] * dt, vy0 = d0.d1[1] * dt;
      const sp0 = Math.hypot(vx0, vy0);
      if (sp0 > 1e-12) {
        const ax0 = d0.d2[0] * dt * dt, ay0 = d0.d2[1] * dt * dt;
        let a0 = Math.atan2(vy0, vx0); if (a0 <= -Math.PI + 1e-12) a0 += TWO_PI;
        halfAngle[h0] = a0; halfCurv[h0] = (vx0 * ay0 - vy0 * ax0) / (sp0 * sp0 * sp0);
      } else {
        const d = 1e-4;
        const p0 = segAt(s, 0), p1 = segAt(s, d), p2 = segAt(s, 2 * d);
        const vx = (p1[0] - p0[0]) / d, vy = (p1[1] - p0[1]) / d;
        const ax = (p2[0] - 2 * p1[0] + p0[0]) / (d * d), ay = (p2[1] - 2 * p1[1] + p0[1]) / (d * d);
        let a0 = Math.atan2(vy, vx); if (a0 <= -Math.PI + 1e-12) a0 += TWO_PI;
        halfAngle[h0] = a0; halfCurv[h0] = (vx * ay - vy * ax) / Math.hypot(vx, vy) ** 3;
      }
      const d1 = evaluateNurbs2D2(s.nurbs, s.t1);
      const vx1 = -d1.d1[0] * dt, vy1 = -d1.d1[1] * dt;
      const sp1 = Math.hypot(vx1, vy1);
      if (sp1 > 1e-12) {
        const ax1 = d1.d2[0] * dt * dt, ay1 = d1.d2[1] * dt * dt;
        let a1 = Math.atan2(vy1, vx1); if (a1 <= -Math.PI + 1e-12) a1 += TWO_PI;
        halfAngle[h1] = a1; halfCurv[h1] = (vx1 * ay1 - vy1 * ax1) / (sp1 * sp1 * sp1);
      } else {
        const d = 1e-4, sr = segReverse(s);
        const p0 = segAt(sr, 0), p1 = segAt(sr, d), p2 = segAt(sr, 2 * d);
        const vx = (p1[0] - p0[0]) / d, vy = (p1[1] - p0[1]) / d;
        const ax = (p2[0] - 2 * p1[0] + p0[0]) / (d * d), ay = (p2[1] - 2 * p1[1] + p0[1]) / (d * d);
        let a1 = Math.atan2(vy, vx); if (a1 <= -Math.PI + 1e-12) a1 += TWO_PI;
        halfAngle[h1] = a1; halfCurv[h1] = (vx * ay - vy * ax) / Math.hypot(vx, vy) ** 3;
      }
    } else {
      const d = 1e-4;
      let p0 = segAt(s, 0), p1 = segAt(s, d), p2 = segAt(s, 2 * d);
      let vx = (p1[0] - p0[0]) / d, vy = (p1[1] - p0[1]) / d;
      let ax = (p2[0] - 2 * p1[0] + p0[0]) / (d * d), ay = (p2[1] - 2 * p1[1] + p0[1]) / (d * d);
      let a0 = Math.atan2(vy, vx); if (a0 <= -Math.PI + 1e-12) a0 += TWO_PI;
      halfAngle[h0] = a0; halfCurv[h0] = (vx * ay - vy * ax) / Math.hypot(vx, vy) ** 3;
      const sr = segReverse(s);
      p0 = segAt(sr, 0); p1 = segAt(sr, d); p2 = segAt(sr, 2 * d);
      vx = (p1[0] - p0[0]) / d; vy = (p1[1] - p0[1]) / d;
      ax = (p2[0] - 2 * p1[0] + p0[0]) / (d * d); ay = (p2[1] - 2 * p1[1] + p0[1]) / (d * d);
      let a1 = Math.atan2(vy, vx); if (a1 <= -Math.PI + 1e-12) a1 += TWO_PI;
      halfAngle[h1] = a1; halfCurv[h1] = (vx * ay - vy * ax) / Math.hypot(vx, vy) ** 3;
    }
  }
  // (Leaving along one tangent to within the data's rounding — a fillet's arc and the line it is tangent to, their
  // shared vertex moved by the vertex tolerance, the arc's tangent then off the line's by eps / r — they are ordered as
  // they lie a little way out, at δ = 10³ eps: by the chord's direction there, angle + κ δ / 2. R10.B, D99.)
  // (Angles are read from the middle of the widest gap between a vertex's directions, not from −π: a direction along
  // −x off by rounding to either side of ±π would otherwise jump to the other end of the order.)
  const delta = 1e3 * eps, rel = new Float64Array(halfCount), segLeaving = (h: number) => half[h].from === edges[half[h].edge].u ? edges[half[h].edge].seg : segReverse(edges[half[h].edge].seg);
  const scratchAngles: number[] = [];
  for (let oi = 0; oi < outgoing.length; oi++) {
    const list = outgoing[oi], len = list.length;
    if (len <= 1) continue;
    if (len === 2) {
      const h0 = list[0], h1 = list[1], a0 = halfAngle[h0], a1 = halfAngle[h1];
      const loA = a0 <= a1 ? a0 : a1, hiA = a0 <= a1 ? a1 : a0;
      const g0 = hiA - loA, g1 = loA + TWO_PI - hiA;
      const from = g1 > g0 ? hiA + g1 / 2 : loA + g0 / 2;
      const r0 = ((a0 - from) % TWO_PI + TWO_PI) % TWO_PI;
      const r1 = ((a1 - from) % TWO_PI + TWO_PI) % TWO_PI;
      const d = r0 - r1;
      const cmp = Math.abs(d) > 1e-4 ? d : tangentOrder(segLeaving(h0), segLeaving(h1), r0, r1, from, d, halfCurv[h0], halfCurv[h1], delta);
      if (cmp > 0) { list[0] = h1; list[1] = h0; }
      continue;
    }
    scratchAngles.length = len;
    for (let i = 0; i < len; i++) scratchAngles[i] = halfAngle[list[i]];
    scratchAngles.sort((x, y) => x - y);
    let from = -Math.PI, gap = -1;
    for (let i = 0; i < len; i++) { const g = (i + 1 < len ? scratchAngles[i + 1] : scratchAngles[0] + TWO_PI) - scratchAngles[i]; if (g > gap) { gap = g; from = scratchAngles[i] + g / 2; } }
    const origin = from;
    for (let i = 0; i < len; i++) { const h = list[i]; rel[h] = ((halfAngle[h] - origin) % TWO_PI + TWO_PI) % TWO_PI; }
    list.sort((x, y) => { const d = rel[x] - rel[y]; return Math.abs(d) > 1e-4 ? d : tangentOrder(segLeaving(x), segLeaving(y), rel[x], rel[y], origin, d, halfCurv[x], halfCurv[y], delta); });
  }
  const pos = new Int32Array(halfCount);
  for (let i = 0; i < outgoing.length; i++) {
    const list = outgoing[i];
    for (let k = 0; k < list.length; k++) pos[list[k]] = k;
  }
  for (let i = 0; i < halfCount; i++) { const h = half[i], list = outgoing[h.to], k = pos[h.twin]; h.next = list[(k - 1 + list.length) % list.length]; }
  const cycles: number[][] = [];
  for (let i = 0; i < halfCount; i++) {
    if (half[i].face >= 0) continue;
    const c: number[] = [];
    let g = i;
    do { half[g].face = cycles.length; c.push(g); g = half[g].next; } while (g !== i && c.length <= halfCount);
    cycles.push(c);
  }
  const segOfHalf = (h: number) => half[h].from === edges[half[h].edge].u ? edges[half[h].edge].seg : segReverse(edges[half[h].edge].seg);
  return { points, edges, half, cycles, segOfHalf, eps };
}

/** Every vertex of the arrangement of the rings (crossings, tangencies, touches, ring vertices). */
export function curveArrangementVertices(rings: readonly (readonly CurveSegment2[])[], tolerance?: number): XY[] {
  return rings.length ? arrange(rings.map(ring => ({ polygon: 0, ring })), tolerance).points : [];
}

const BVH2_LEAF_SIZE = 8;
export const BVH2_STACK = new Int32Array(128);

interface CycleBvh2D {
  readonly order: Int32Array;
  readonly nodeBox: Float64Array;
  readonly nodeMinRank: Int32Array;
  readonly nodeLeft: Int32Array;
  readonly nodeRight: Int32Array;
}

/**
 * Flat 2D bounding-volume hierarchy over `m` boxes ordered by ascending rank `0..m-1`.
 * Each internal/leaf node tracks `minRank`, so point queries visit lowest-rank subtrees first
 * and prune any branch whose `minRank >= bestRank` — guaranteeing the exact same minimum-rank
 * match as an ascending linear scan in O(log M) time.
 */
export function buildCycleBvh2D(boxes: Float64Array, m: number): CycleBvh2D {
  const order = new Int32Array(m);
  for (let i = 0; i < m; i++) order[i] = i;
  const maxNodes = Math.max(1, 2 * m);
  const nodeBox = new Float64Array(4 * maxNodes);
  const nodeMinRank = new Int32Array(maxNodes);
  const nodeLeft = new Int32Array(maxNodes);
  const nodeRight = new Int32Array(maxNodes);
  let nodeCount = 0;

  const build = (start: number, end: number): number => {
    const ni = nodeCount++;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    let cx0 = Infinity, cy0 = Infinity, cx1 = -Infinity, cy1 = -Infinity;
    let minRank = 0x7fffffff;
    for (let i = start; i < end; i++) {
      const idx = order[i], b = idx * 4;
      const bx0 = boxes[b], by0 = boxes[b + 1], bx1 = boxes[b + 2], by1 = boxes[b + 3];
      if (bx0 < x0) x0 = bx0;
      if (by0 < y0) y0 = by0;
      if (bx1 > x1) x1 = bx1;
      if (by1 > y1) y1 = by1;
      const cx = (bx0 + bx1) * 0.5, cy = (by0 + by1) * 0.5;
      if (cx < cx0) cx0 = cx;
      if (cx > cx1) cx1 = cx;
      if (cy < cy0) cy0 = cy;
      if (cy > cy1) cy1 = cy;
      if (idx < minRank) minRank = idx;
    }
    const nb = ni * 4;
    nodeBox[nb] = x0; nodeBox[nb + 1] = y0; nodeBox[nb + 2] = x1; nodeBox[nb + 3] = y1;
    nodeMinRank[ni] = minRank;
    if (end - start <= BVH2_LEAF_SIZE) {
      nodeLeft[ni] = -(start + 1);
      nodeRight[ni] = end;
      return ni;
    }
    const useX = (cx1 - cx0) >= (cy1 - cy0);
    const split = useX ? (cx0 + cx1) * 0.5 : (cy0 + cy1) * 0.5;
    let lo = start, hi = end - 1;
    while (lo <= hi) {
      const b = order[lo] * 4;
      const c = useX ? (boxes[b] + boxes[b + 2]) * 0.5 : (boxes[b + 1] + boxes[b + 3]) * 0.5;
      if (c < split) { lo++; }
      else { const tmp = order[lo]; order[lo] = order[hi]; order[hi] = tmp; hi--; }
    }
    const mid = (lo > start && lo < end) ? lo : (start + end) >> 1;
    const left = build(start, mid);
    const right = build(mid, end);
    nodeLeft[ni] = left;
    nodeRight[ni] = right;
    return ni;
  };
  build(0, m);
  return { order, nodeBox, nodeMinRank, nodeLeft, nodeRight };
}
