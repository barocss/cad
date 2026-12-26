import { ToleranceLedger, type ToleranceGrowthRecord, type TolerancePolicyMode } from '../exact-proof/certified-predicates.js';
import type { XY } from '../types.js';
import { type CurveSegment2, type CurveRegion2, regionRings, type CurveBooleanOperation, curvedArrangementError, TWO_PI, segStart, segEnd, segAt, GL8, polyline, samples, denseSamples, ringBox, outsideBy, surelyOff, CURVE_SAMPLES, DENSE_US, segArea, ringArea, sampleRing, polyBox, pointOutsidePolyBox, pointInPolygon, paramOf, pointWithinSeg, segDistance } from './curved-arrangement-primitives.js';
import { boxInto, boxS, halves } from './curved-arrangement-intersections.js';
import { arrange, BVH2_STACK, buildCycleBvh2D } from './curved-arrangement-faces.js';
import { clamp, dot2, cross2 } from '../core/vec3.js';
import { appendToMapArray } from '../core/kernel-ssot-utils.js';

export { type CurveEval2, type CurveSegment2, type CurveRegion2, regionRings, type CurveBooleanOperation, curvedArrangementError, isCurvedArrangementError, segStart, segEnd, segAt, segReverse, segIntegral, regionBox, outsideBy, segArea, ringArea, regionArea, sampleRing, pointInPolygon, paramOf, segDistance } from './curved-arrangement-primitives.js';
export { intersectSegments, segmentsApart, boxInto, curveTolerance } from './curved-arrangement-intersections.js';
export { curveArrangementVertices } from './curved-arrangement-faces.js';
export type { XY };

function pointInRingExact(p: XY, ring: readonly CurveSegment2[]): boolean {
  const xs = crossingsAt([ring], p[1]);
  let right = 0;
  for (let i = 0; i < xs.length; i++) if (xs[i] > p[0]) right++;
  return (right & 1) === 1;
}

function ringHasCurvedSeg(ring: readonly CurveSegment2[]): boolean {
  for (let i = 0; i < ring.length; i++) {
    if (ring[i].kind !== 'line') return true;
  }
  return false;
}

function regions(arr: ReturnType<typeof arrange>, polygonCount: number) {
  const { points, edges, half, cycles, segOfHalf } = arr;
  // Each edge's signed area is computed once; the reverse half-edge contributes its exact negation.
  const edgeArea = new Float64Array(edges.length);
  for (let i = 0; i < edges.length; i++) edgeArea[i] = segArea(edges[i].seg);
  const areas = new Array<number>(cycles.length);
  for (let i = 0; i < cycles.length; i++) {
    const c = cycles[i];
    let a = 0;
    for (let j = 0; j < c.length; j++) {
      const hh = half[c[j]], e = hh.edge;
      a += hh.from === edges[e].u ? edgeArea[e] : -edgeArea[e];
    }
    areas[i] = a;
  }
  const root = new Int32Array(points.length);
  for (let i = 0; i < points.length; i++) root[i] = i;
  const find = (v: number): number => { while (root[v] !== v) v = root[v] = root[root[v]]; return v; };
  for (let i = 0; i < edges.length; i++) root[find(edges[i].u)] = find(edges[i].v);
  const cycleComp = new Int32Array(cycles.length);
  const posCycles: number[] = [];
  // Each connected component of a planar graph has at most one unbounded outer cycle (the
  // cycle with the most-negative signed area). Any other non-positive cycle in the same
  // component is a numerically inverted interior sliver/needle and must remain an interior
  // face (faceOfCycle[i] = i) rather than being attached as a hole of an enclosing outer
  // component, which would create a non-planar shortcut and corrupt winding numbers (#5097).
  const compMinNeg = new Map<number, { idx: number; area: number }>();
  for (let i = 0; i < cycles.length; i++) {
    const comp = find(half[cycles[i][0]].from);
    cycleComp[i] = comp;
    if (areas[i] > 0) {
      posCycles.push(i);
    } else {
      const prev = compMinNeg.get(comp);
      if (!prev || areas[i] < prev.area) compMinNeg.set(comp, { idx: i, area: areas[i] });
    }
  }
  const isOuterNeg = new Uint8Array(cycles.length);
  let hasNeg = false;
  for (const entry of compMinNeg.values()) {
    isOuterNeg[entry.idx] = 1;
    hasNeg = true;
  }
  const faceOfCycle = new Array<number>(cycles.length);
  if (hasNeg) {
    // Ascending area order (stable on ties) returns the smallest enclosing positive cycle on first hit.
    posCycles.sort((a, b) => areas[a] - areas[b]);
    const posBoxes = new Array<readonly [number, number, number, number] | undefined>(cycles.length);
    const posPolys = new Array<{ ring: CurveSegment2[]; curved: boolean; poly?: XY[]; box?: readonly [number, number, number, number] } | undefined>(cycles.length);
    const pointInPosCycle = (p: XY, k: number): boolean => {
      let entry = posPolys[k];
      if (!entry) {
        const ring = cycles[k].map(segOfHalf);
        const curved = ringHasCurvedSeg(ring);
        if (curved) {
          entry = { ring, curved: true };
        } else {
          const poly = sampleRing(ring);
          entry = { ring, curved: false, poly, box: polyBox(poly) };
        }
        posPolys[k] = entry;
      }
      if (entry.curved) return pointInRingExact(p, entry.ring);
      return !pointOutsidePolyBox(p, entry.box!) && pointInPolygon(p, entry.poly!);
    };
    const boxOfPos = (k: number): readonly [number, number, number, number] => {
      let cb = posBoxes[k];
      if (!cb) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        const ck = cycles[k];
        for (let j = 0; j < ck.length; j++) {
          boxInto(edges[half[ck[j]].edge].seg, boxS);
          if (boxS[0] < x0) x0 = boxS[0];
          if (boxS[1] < y0) y0 = boxS[1];
          if (boxS[2] > x1) x1 = boxS[2];
          if (boxS[3] > y1) y1 = boxS[3];
        }
        cb = [x0, y0, x1, y1];
        posBoxes[k] = cb;
      }
      return cb;
    };
    if (posCycles.length >= 16) {
      const m = posCycles.length;
      const flatBoxes = new Float64Array(4 * m);
      for (let pi = 0; pi < m; pi++) {
        const cb = boxOfPos(posCycles[pi]), b = pi * 4;
        flatBoxes[b] = cb[0] - 1e-12 * (1 + Math.abs(cb[0]));
        flatBoxes[b + 1] = cb[1];
        flatBoxes[b + 2] = cb[2] + 1e-12 * (1 + Math.abs(cb[2]));
        flatBoxes[b + 3] = cb[3];
      }
      const bvh = buildCycleBvh2D(flatBoxes, m);
      const { order, nodeBox, nodeMinRank, nodeLeft, nodeRight } = bvh;
      for (let i = 0; i < cycles.length; i++) {
        if (!isOuterNeg[i]) { faceOfCycle[i] = i; continue; }
        const p = points[half[cycles[i][0]].from], px = p[0], py = p[1], mine = cycleComp[i];
        let bestRank = m, best = -1;
        let sp = 1;
        BVH2_STACK[0] = 0;
        while (sp > 0) {
          const ni = BVH2_STACK[--sp];
          if (nodeMinRank[ni] >= bestRank) continue;
          const nb = ni * 4;
          if (py < nodeBox[nb + 1] || py >= nodeBox[nb + 3] || px < nodeBox[nb] || px > nodeBox[nb + 2]) continue;
          const left = nodeLeft[ni];
          if (left < 0) {
            const start = -left - 1, end = nodeRight[ni];
            for (let oi = start; oi < end; oi++) {
              const rank = order[oi];
              if (rank >= bestRank) continue;
              const k = posCycles[rank];
              if (cycleComp[k] === mine) continue;
              const fb = rank * 4;
              if (py < flatBoxes[fb + 1] || py >= flatBoxes[fb + 3] || px < flatBoxes[fb] || px > flatBoxes[fb + 2]) continue;
              if (pointInPosCycle(p, k)) {
                bestRank = rank;
                best = k;
              }
            }
          } else {
            const right = nodeRight[ni];
            if (nodeMinRank[left] <= nodeMinRank[right]) {
              BVH2_STACK[sp++] = right;
              BVH2_STACK[sp++] = left;
            } else {
              BVH2_STACK[sp++] = left;
              BVH2_STACK[sp++] = right;
            }
          }
        }
        faceOfCycle[i] = best;
      }
    } else {
      for (let i = 0; i < cycles.length; i++) {
        if (!isOuterNeg[i]) { faceOfCycle[i] = i; continue; }
        const p = points[half[cycles[i][0]].from], mine = cycleComp[i];
        let best = -1;
        for (let pi = 0; pi < posCycles.length; pi++) {
          const k = posCycles[pi];
          if (cycleComp[k] === mine) continue;
          const cb = boxOfPos(k);
          if (pointOutsidePolyBox(p, cb)) continue;
          if (pointInPosCycle(p, k)) { best = k; break; }
        }
        faceOfCycle[i] = best;
      }
    }
  } else {
    for (let i = 0; i < cycles.length; i++) faceOfCycle[i] = i;
  }
  const faceOfHalf = new Array<number>(half.length);
  const halvesOf = new Map<number, number[]>();
  for (let h = 0; h < half.length; h++) {
    const f = faceOfCycle[half[h].face];
    faceOfHalf[h] = f;
    appendToMapArray(halvesOf, f, h);
  }
  const winding = new Map<number, number[]>([[-1, Array(polygonCount).fill(0)]]);
  const queue = [-1];
  for (let qi = 0; qi < queue.length; qi++) {
    const f = queue[qi], w = winding.get(f)!;
    const list = halvesOf.get(f);
    if (!list) continue;
    for (let hi = 0; hi < list.length; hi++) {
      const h = list[hi];
      const other = faceOfHalf[half[h].twin];
      if (winding.has(other)) continue;
      const e = edges[half[h].edge], sign = half[h].from === e.u ? 1 : -1;
      let nextW: number[];
      if (polygonCount === 1) {
        nextW = [w[0] - e.c0 * sign];
      } else if (polygonCount === 2) {
        nextW = [w[0] - e.c0 * sign, w[1] - e.c1 * sign];
      } else {
        nextW = new Array<number>(polygonCount);
        nextW[0] = w[0] - e.c0 * sign;
        nextW[1] = w[1] - e.c1 * sign;
        const ec = e.extraCount;
        for (let p = 2; p < polygonCount; p++) nextW[p] = w[p] - (ec?.get(p) ?? 0) * sign;
      }
      winding.set(other, nextW);
      queue.push(other);
    }
  }
  return { faceOfHalf, winding, faceOfCycle, areas };
}

/** Merges consecutive pieces of one line or one circle (same direction). */
function simplify(ring: CurveSegment2[], eps: number): CurveSegment2[] {
  const sameCarrier = (s: CurveSegment2, t: CurveSegment2) => {
    if (s.tag !== t.tag) return false;
    if (s.kind === 'line' && t.kind === 'line') { const d1 = [s.b[0] - s.a[0], s.b[1] - s.a[1]], d2 = [t.b[0] - t.a[0], t.b[1] - t.a[1]]; return Math.abs(cross2(d1, d2)) <= 1e-12 * Math.hypot(...d1) * Math.hypot(...d2) && dot2(d1, d2) > 0; }
    if (s.kind === 'arc' && t.kind === 'arc') return Math.hypot(s.c[0] - t.c[0], s.c[1] - t.c[1]) <= eps && Math.abs(s.r - t.r) <= eps && Math.sign(s.sweep) === Math.sign(t.sweep);
    if (s.kind === 'curve' && t.kind === 'curve') return s.f === t.f && s.t1 === t.t0 && Math.sign(s.t1 - s.t0) === Math.sign(t.t1 - t.t0);
    return false;
  };
  const out = [...ring];
  for (let changed = true; changed && out.length > 1;) {
    changed = false;
    for (let i = 0; i < out.length && out.length > 1; i++) {
      const s = out[i], t = out[(i + 1) % out.length];
      if (!sameCarrier(s, t)) continue;
      const merged: CurveSegment2 = s.kind === 'line' ? { ...s, b: (t as typeof s).b } : s.kind === 'curve' ? { ...s, t1: (t as typeof s).t1 } : { ...s, sweep: s.sweep + (t as typeof s).sweep };
      if (merged.kind === 'arc' && Math.abs(merged.sweep) > Math.PI + 1e-12) continue; // arcs stay within half a turn
      if (merged.kind === 'curve' && halves(merged).length > 1) continue; // no closed single pieces
      out.splice(i, 1, merged); out.splice((i + 1) % (out.length), 1); changed = true; break;
    }
  }
  return out;
}

/**
 * Boolean of two sets of closed rings (material left). Regions come back as outer + holes. `joinEnds`: rings closed to
 * within 10 tolerances, as `curveFaceRegions` leaves them where it joined a cut's loose end (`joinLooseEnds`), are
 * closed there.
 */
export function booleanCurveRegions(a: readonly (readonly CurveSegment2[])[], b: readonly (readonly CurveSegment2[])[], operation: CurveBooleanOperation, tolerance?: number, joinEnds = false): CurveRegion2[] {
  const rings = [...a.map(ring => ({ polygon: 0, ring })), ...b.map(ring => ({ polygon: 1, ring }))];
  if (!rings.length) return [];
  const arr = arrange(rings, tolerance, joinEnds), { faceOfHalf, winding } = regions(arr, 2), { half, cycles, segOfHalf, eps } = arr;
  const pick = (w: number[]) => { const x = w[0] !== 0, y = w[1] !== 0; return operation === 'union' ? x || y : operation === 'intersection' ? x && y : operation === 'difference' ? x && !y : x !== y; };
  const selected = new Uint8Array(cycles.length);
  for (const [f, w] of winding) if (f >= 0 && pick(w)) selected[f] = 1;
  const boundary = (h: number) => {
    const f = faceOfHalf[h];
    if (f < 0 || !selected[f]) return false;
    const tf = faceOfHalf[half[h].twin];
    return tf < 0 || !selected[tf];
  };
  const used = new Uint8Array(half.length), traced: CurveSegment2[][] = [];
  for (let h = 0; h < half.length; h++) {
    if (!boundary(h) || used[h]) continue;
    const ring: CurveSegment2[] = []; let g = h;
    do { used[g] = 1; ring.push(segOfHalf(g)); let n = half[g].next; while (!boundary(n)) n = half[half[n].twin].next; g = n; } while (g !== h && ring.length <= half.length);
    traced.push(simplify(ring, eps));
  }
  type OuterEntry = {
    outer: CurveSegment2[];
    area: number;
    holes: CurveSegment2[][];
    rbox?: readonly [number, number, number, number];
    sampled?: { poly: XY[]; box: readonly [number, number, number, number] };
  };
  const outers: OuterEntry[] = [];
  const holes: CurveSegment2[][] = [];
  for (let i = 0; i < traced.length; i++) {
    const r = traced[i], ar = ringArea(r);
    if (ar > 0) outers.push({ outer: r, area: ar, holes: [] });
    else holes.push(r);
  }
  if (holes.length) {
    // Ascending area order (stable on ties) guarantees first enclosing outer is the minimum-area match.
    const outerOrder = outers.map((_, i) => i).sort((x, y) => outers[x].area - outers[y].area);
    const checkOuter = (k: number, mid: XY, p0: XY, hole: CurveSegment2[], getProbe: () => XY[]): boolean => {
      const o = outers[k];
      if (ringHasCurvedSeg(o.outer)) {
        if (!pointInRingExact(mid, o.outer)) return false;
        if (pointInRingExact(p0, o.outer)) return true;
        const probe = getProbe();
        for (let pi = 0; pi < probe.length; pi++) {
          if (pointInRingExact(probe[pi], o.outer)) return true;
        }
        return false;
      }
      let sp = o.sampled;
      if (!sp) {
        const poly = sampleRing(o.outer);
        sp = { poly, box: polyBox(poly) };
        o.sampled = sp;
      }
      if (pointOutsidePolyBox(mid, sp.box) || !pointInPolygon(mid, sp.poly)) return false;
      // Fast path: p0 === sampleRing(hole)[0]; avoid sampling the full hole unless p0 misses.
      if (!pointOutsidePolyBox(p0, sp.box) && pointInPolygon(p0, sp.poly)) return true;
      const probe = getProbe();
      for (let pi = 0; pi < probe.length; pi++) {
        const p = probe[pi];
        if (!pointOutsidePolyBox(p, sp.box) && pointInPolygon(p, sp.poly)) return true;
      }
      return false;
    };
    if (outerOrder.length >= 16 && holes.length >= 16) {
      const m = outerOrder.length;
      const flatBoxes = new Float64Array(4 * m);
      for (let oi = 0; oi < m; oi++) {
        const o = outers[outerOrder[oi]];
        const rb = o.rbox ?? (o.rbox = ringBox(o.outer));
        const b = oi * 4;
        flatBoxes[b] = rb[0] - 1e-12 * (1 + Math.abs(rb[0]));
        flatBoxes[b + 1] = rb[1];
        flatBoxes[b + 2] = rb[2] + 1e-12 * (1 + Math.abs(rb[2]));
        flatBoxes[b + 3] = rb[3];
      }
      const bvh = buildCycleBvh2D(flatBoxes, m);
      const { order, nodeBox, nodeMinRank, nodeLeft, nodeRight } = bvh;
      for (let hi = 0; hi < holes.length; hi++) {
        const hole = holes[hi];
        const mid = segAt(hole[0], 0.5), px = mid[0], py = mid[1], p0 = segStart(hole[0]);
        let probe: XY[] | null = null;
        const getProbe = () => probe ?? (probe = sampleRing(hole));
        let bestRank = m, best = -1, sp = 1;
        BVH2_STACK[0] = 0;
        while (sp > 0) {
          const ni = BVH2_STACK[--sp];
          if (nodeMinRank[ni] >= bestRank) continue;
          const nb = ni * 4;
          if (py < nodeBox[nb + 1] || py >= nodeBox[nb + 3] || px < nodeBox[nb] || px > nodeBox[nb + 2]) continue;
          const left = nodeLeft[ni];
          if (left < 0) {
            const start = -left - 1, end = nodeRight[ni];
            for (let oi = start; oi < end; oi++) {
              const rank = order[oi];
              if (rank >= bestRank) continue;
              const fb = rank * 4;
              if (py < flatBoxes[fb + 1] || py >= flatBoxes[fb + 3] || px < flatBoxes[fb] || px > flatBoxes[fb + 2]) continue;
              const k = outerOrder[rank];
              if (checkOuter(k, mid, p0, hole, getProbe)) { bestRank = rank; best = k; }
            }
          } else {
            const right = nodeRight[ni];
            if (nodeMinRank[left] <= nodeMinRank[right]) {
              BVH2_STACK[sp++] = right;
              BVH2_STACK[sp++] = left;
            } else {
              BVH2_STACK[sp++] = left;
              BVH2_STACK[sp++] = right;
            }
          }
        }
        if (best < 0) throw curvedArrangementError('a result hole has no enclosing ring');
        outers[best].holes.push(hole);
      }
    } else {
      for (let hi = 0; hi < holes.length; hi++) {
        const hole = holes[hi];
        const mid = segAt(hole[0], 0.5), p0 = segStart(hole[0]);
        let probe: XY[] | null = null;
        const getProbe = () => probe ?? (probe = sampleRing(hole));
        let best = -1;
        for (let oi = 0; oi < outerOrder.length; oi++) {
          const k = outerOrder[oi], o = outers[k];
          const rb = o.rbox ?? (o.rbox = ringBox(o.outer));
          if (pointOutsidePolyBox(mid, rb)) continue;
          if (checkOuter(k, mid, p0, hole, getProbe)) { best = k; break; }
        }
        if (best < 0) throw curvedArrangementError('a result hole has no enclosing ring');
        outers[best].holes.push(hole);
      }
    }
  }
  return outers.map(o => ({ outer: o.outer, holes: o.holes }));
}

/**
 * Area moments of a region by Green's theorem: [∫dA, ∫x, ∫y, ∫x², ∫y², ∫xy]. Lines are integrated
 * exactly; arcs by Gauss–Legendre on pieces of at most 1/16 turn (error far below binary64 rounding).
 */
export function regionMoments(region: CurveRegion2): [number, number, number, number, number, number] {
  const m: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
  const add = (x: number, y: number, dx: number, dy: number, w: number) => {
    m[0] += w * (x * dy - y * dx) / 2; m[1] += w * x * x * dy / 2; m[2] -= w * y * y * dx / 2;
    m[3] += w * x * x * x * dy / 3; m[4] -= w * y * y * y * dx / 3; m[5] += w * x * x * y * dy / 2;
  };
  for (const ring of [region.outer, ...region.holes]) for (const s of ring) {
    if (s.kind === 'line') { const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1]; for (const [u, w] of GL8) add(s.a[0] + dx * u, s.a[1] + dy * u, dx, dy, w); continue; }
    if (s.kind === 'curve') { for (let k = 0; k < 16; k++) for (const [u, w] of GL8) { const x = (k + u) / 16, p = segAt(s, x), a = segAt(s, Math.max(0, x - 1e-6)), b = segAt(s, Math.min(1, x + 1e-6)), du = Math.min(1, x + 1e-6) - Math.max(0, x - 1e-6); add(p[0], p[1], (b[0] - a[0]) / du / 16, (b[1] - a[1]) / du / 16, w); } continue; }
    const pieces = Math.max(1, Math.ceil(Math.abs(s.sweep) / (Math.PI / 8)));
    for (let k = 0; k < pieces; k++) for (const [u, w] of GL8) {
      const t = s.t0 + s.sweep * (k + u) / pieces, dt = s.sweep / pieces;
      add(s.c[0] + s.r * Math.cos(t), s.c[1] + s.r * Math.sin(t), -s.r * Math.sin(t) * dt, s.r * Math.cos(t) * dt, w);
    }
  }
  return m;
}

/**
 * A region split by cut segments: the faces of the arrangement of its rings (polygon 0) and the cuts
 * (no winding) that lie inside it, each as outer ring + holes. Cuts outside the region are ignored.
 */
export function curveFaceRegions(rings: readonly (readonly CurveSegment2[])[], cuts: readonly CurveSegment2[], tolerance?: number): CurveRegion2[] {
  const arr = arrange([...rings.map(ring => ({ polygon: 0, ring })), ...cuts.map(c => ({ polygon: -1, ring: [c] }))], tolerance, true);
  const { winding, faceOfCycle, areas } = regions(arr, 1), { cycles, segOfHalf } = arr, out = new Map<number, CurveRegion2 & { holes: CurveSegment2[][] }>();
  cycles.forEach((c, i) => {
    const f = faceOfCycle[i]; if (f < 0 || !(winding.get(f)?.[0])) return;
    const ring = c.map(segOfHalf);
    if (areas[i] > 0 && f === i) out.set(f, { outer: ring, holes: [...(out.get(f)?.holes ?? [])] });
    else { const r = out.get(f) ?? { outer: [], holes: [] }; r.holes.push(ring); out.set(f, r); }
  });
  return [...out.values()].filter(r => r.outer.length);
}

/**
 * Policy-governed face-splitting arrangement (#8):
 * - Under `mode: 'refuse'`, any loose-end gap exceeding `eps` throws `TOLERANCE_GROWTH_REFUSED` instead of silently healing.
 * - Under `mode: 'grow-tolerance'`, records every loose-end tolerance jump (`D237`, `D255`, `D261`) into the returned `ToleranceLedger`.
 */
export function curveFaceRegionsAudited(
  rings: readonly (readonly CurveSegment2[])[],
  cuts: readonly CurveSegment2[],
  options: { readonly tolerance?: number; readonly mode?: TolerancePolicyMode; readonly ledger?: ToleranceLedger } = {},
): { readonly regions: CurveRegion2[]; readonly growthRecords: readonly ToleranceGrowthRecord[] } {
  const ledger = options.ledger ?? new ToleranceLedger();
  const mode = options.mode ?? 'grow-tolerance';
  const startCount = ledger.records.length;
  const arr = arrange(
    [...rings.map(ring => ({ polygon: 0, ring })), ...cuts.map(c => ({ polygon: -1, ring: [c] }))],
    options.tolerance,
    true,
    { mode, ledger },
  );
  const { winding, faceOfCycle, areas } = regions(arr, 1), { cycles, segOfHalf } = arr, out = new Map<number, CurveRegion2 & { holes: CurveSegment2[][] }>();
  cycles.forEach((c, i) => {
    const f = faceOfCycle[i]; if (f < 0 || !(winding.get(f)?.[0])) return;
    const ring = c.map(segOfHalf);
    if (areas[i] > 0 && f === i) out.set(f, { outer: ring, holes: [...(out.get(f)?.holes ?? [])] });
    else { const r = out.get(f) ?? { outer: [], holes: [] }; r.holes.push(ring); out.set(f, r); }
  });
  return {
    regions: [...out.values()].filter(r => r.outer.length),
    growthRecords: ledger.records.slice(startCount),
  };
}

/**
 * Extracts all minimal enclosed 2D elementary regions from an arbitrary set of intersecting open or
 * closed curve segments (lines, circular arcs, full circles, smooth curves) without requiring manual
 * trimming (#2173 Part 2).
 *
 * - Splits all pairwise intersections via the planar curve arrangement.
 * - Iteratively prunes dangling open spurs (degree < 2 vertices) and interior bridge edges.
 * - Preserves each segment's `tag` on every split boundary piece so downstream features keep
 *   persistent source-entity identity.
 */
export function extractMinimalCurveRegions(
  segments: readonly CurveSegment2[],
  tolerance?: number,
): CurveRegion2[] {
  if (segments.length === 0) return [];
  // Normalize full circles (|sweep| >= 2π) into two half-arcs so every piece has distinct endpoints.
  const normalized: CurveSegment2[] = [];
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (s.kind === 'line') {
      if (Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) <= 1e-12) continue;
      normalized.push(s);
    } else if (s.kind === 'arc') {
      if (!(s.r > 1e-12) || Math.abs(s.sweep) <= 1e-12) continue;
      if (Math.abs(s.sweep) >= TWO_PI - 1e-9) {
        const half = s.sweep >= 0 ? Math.PI : -Math.PI;
        normalized.push({ kind: 'arc', c: s.c, r: s.r, t0: s.t0, sweep: half, ...(s.tag !== undefined ? { tag: s.tag } : {}) });
        normalized.push({ kind: 'arc', c: s.c, r: s.r, t0: s.t0 + half, sweep: half, ...(s.tag !== undefined ? { tag: s.tag } : {}) });
      } else {
        normalized.push(s);
      }
    } else {
      normalized.push(s);
    }
  }
  if (normalized.length === 0) return [];

  let arr = arrange(normalized.map(s => ({ polygon: -1, ring: [s] })), tolerance, false);
  const edgeCount = arr.edges.length;
  if (edgeCount === 0) return [];

  // Iteratively prune dangling open spurs (vertices with incident degree < 2).
  const deg = new Int32Array(arr.points.length);
  const inc: number[][] = Array.from({ length: arr.points.length }, () => []);
  const alive = new Uint8Array(edgeCount);
  alive.fill(1);
  for (let i = 0; i < edgeCount; i++) {
    const e = arr.edges[i];
    if (e.u === e.v) {
      deg[e.u] += 2;
      inc[e.u].push(i);
    } else {
      deg[e.u]++;
      deg[e.v]++;
      inc[e.u].push(i);
      inc[e.v].push(i);
    }
  }
  const queue: number[] = [];
  for (let v = 0; v < deg.length; v++) {
    if (deg[v] === 1) queue.push(v);
  }
  let pruned = 0;
  for (let qi = 0; qi < queue.length; qi++) {
    const v = queue[qi];
    if (deg[v] !== 1) continue;
    const list = inc[v];
    for (let k = 0; k < list.length; k++) {
      const ei = list[k];
      if (!alive[ei]) continue;
      alive[ei] = 0;
      pruned++;
      const e = arr.edges[ei];
      const other = e.u === v ? e.v : e.u;
      deg[v]--;
      deg[other]--;
      if (deg[other] === 1) queue.push(other);
    }
  }
  if (pruned === edgeCount) return [];
  if (pruned > 0) {
    const surviving: CurveSegment2[] = [];
    for (let i = 0; i < edgeCount; i++) {
      if (alive[i]) surviving.push(arr.edges[i].seg);
    }
    arr = arrange(surviving.map(s => ({ polygon: -1, ring: [s] })), tolerance ?? arr.eps, false);
  }

  const { faceOfCycle, areas } = regions(arr, 0);
  const { cycles, half, segOfHalf, eps } = arr;
  const areaEps = Math.max(1e-10, eps * eps * 16);
  const out = new Map<number, { outer: CurveSegment2[]; holes: CurveSegment2[][] }>();

  for (let i = 0; i < cycles.length; i++) {
    const f = faceOfCycle[i];
    if (f < 0) continue;
    const rawCycle = cycles[i];
    const cleanCycle: number[] = [];
    for (let k = 0; k < rawCycle.length; k++) {
      const h = rawCycle[k];
      const twinFace = faceOfCycle[half[half[h].twin].face];
      if (twinFace === f) continue;
      cleanCycle.push(h);
    }
    if (cleanCycle.length === 0) continue;
    const ring = cleanCycle.map(segOfHalf);
    if (areas[i] > areaEps && f === i) {
      const existing = out.get(f);
      if (existing) existing.outer = ring;
      else out.set(f, { outer: ring, holes: [] });
    } else if (areas[i] < -areaEps) {
      const existing = out.get(f);
      if (existing) existing.holes.push(ring);
      else out.set(f, { outer: [], holes: [ring] });
    }
  }

  return [...out.values()].filter(r => r.outer.length > 0);
}

/**
 * Merges a selection of elementary `CurveRegion2` faces via exact 2D Boolean union, dissolving shared
 * interior dividing edges while retaining surviving outer boundary segment `tag`s (#2173 Part 2).
 */
export function mergeCurveRegions(
  regionList: readonly CurveRegion2[],
  tolerance?: number,
): CurveRegion2[] {
  if (regionList.length <= 1) return [...regionList];
  let acc: CurveRegion2[] = [regionList[0]];
  for (let i = 1; i < regionList.length; i++) {
    acc = booleanCurveRegions(acc.flatMap(regionRings), regionRings(regionList[i]), 'union', tolerance);
  }
  return acc;
}

/**
 * Horizontal-line crossings of a ring set at height y (half-open rule). A vertex shared by two
 * segments is read once (the previous segment's end), so both sides agree on which side of the
 * line it lies even when the two segments reach it through slightly different parameters.
 */
function crossingsAt(rings: readonly (readonly CurveSegment2[])[], y: number): number[] {
  const xs: number[] = [];
  const yAbove = y + 1e-12 * (1 + Math.abs(y));
  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri], len = ring.length;
    for (let si = 0; si < len; si++) {
      const g = ring[si], start = segEnd(ring[(si - 1 + len) % len]);
      if (g.kind === 'line') {
        const b = g.b, aAbove = start[1] > yAbove;
        if (aAbove !== b[1] > yAbove) xs.push(start[0] + (b[0] - start[0]) * (y - start[1]) / (b[1] - start[1]));
        continue;
      }
      // The segment as points at parameters, its first point replaced by the shared vertex.
      const us = g.kind === 'curve' ? DENSE_US : arcCuts(g);
      let dense: XY[] | null = null;
      if (g.kind === 'curve') {
        const ds = denseSamples(g);
        if ((yAbove < ds.minY && start[1] > yAbove) || (yAbove >= ds.maxY && start[1] <= yAbove)) continue;
        dense = ds.ps;
      }
      for (let k = 0; k + 1 < us.length; k++) {
        let lo = us[k], hi = us[k + 1]; const a = lo === 0 ? start : dense ? dense[k] : segAt(g, lo), b = hi === 0 ? start : dense ? dense[k + 1] : segAt(g, hi);
        const aAbove = a[1] > yAbove;
        if (aAbove === b[1] > yAbove) continue;
        if (g.kind === 'arc') {
          const cy = g.c[1], r = g.r, t0 = g.t0, sweep = g.sweep, dy = yAbove - cy;
          if (Math.abs(dy) <= r) {
            const dx = Math.sqrt(Math.max(0, r * r - dy * dy));
            xs.push(Math.cos(t0 + sweep * ((lo + hi) * 0.5)) >= 0 ? g.c[0] + dx : g.c[0] - dx);
          } else {
            for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if ((cy + r * Math.sin(t0 + sweep * m) > yAbove) === aAbove) lo = m; else hi = m; }
            xs.push(g.c[0] + r * Math.cos(t0 + sweep * ((lo + hi) / 2)));
          }
          continue;
        }
        let ya = a[1] - yAbove, yb = b[1] - yAbove, side = 0, xm = (a[0] + b[0]) * 0.5;
        for (let i = 0; i < 60; i++) {
          const spanU = hi - lo;
          if (spanU <= 1e-15 * (1 + Math.abs(lo))) break;
          let m = (lo + hi) * 0.5;
          const denom = yb - ya;
          if (denom !== 0 && Number.isFinite(denom)) {
            const sec = lo - ya * spanU / denom;
            if (sec > lo + 1e-15 * spanU && sec < hi - 1e-15 * spanU) m = sec;
          }
          const q = segAt(g, m), ym = q[1] - yAbove;
          xm = q[0];
          if (ym === 0) { lo = hi = m; break; }
          if ((q[1] > yAbove) === aAbove) {
            lo = m; ya = ym;
            if (side === -1) yb *= 0.5;
            side = -1;
          } else {
            hi = m; yb = ym;
            if (side === 1) ya *= 0.5;
            side = 1;
          }
        }
        xs.push(xm);
      }
    }
  }
  return xs;
}
/** An arc's parameters at its ends and where it turns in y (its top and bottom): y-monotone pieces (cached per arc). */
const arcCutCache = new WeakMap<Extract<CurveSegment2, { kind: 'arc' }>, readonly number[]>();
function arcCuts(g: Extract<CurveSegment2, { kind: 'arc' }>): readonly number[] {
  let cuts = arcCutCache.get(g);
  if (!cuts) {
    const list = [0, 1];
    for (const t of [Math.PI / 2, -Math.PI / 2]) { const u = paramOf(g, [g.c[0] + g.r * Math.cos(t), g.c[1] + g.r * Math.sin(t)]); if (u > 0 && u < 1) list.push(u); }
    list.sort((a, b) => a - b);
    cuts = list;
    arcCutCache.set(g, cuts);
  }
  return cuts;
}
/** Whether p is inside the region (boundary points: `boundary`, decided by tolerance). */
export function locateInRegion(p: XY, region: CurveRegion2, tolerance: number): 'in' | 'out' | 'boundary' {
  // (Only the rings whose box holds p, within the tolerance: any other is on no side of it that changes the answer — see
  // ringBox. A face with many holes is not every hole at every point.)
  const px = p[0], py = p[1];
  const tolPad = tolerance * (1 + 1e-9) + 1e-12 * (Math.abs(px) + Math.abs(py));
  const rings: (readonly CurveSegment2[])[] = [];
  if (!outsideBy(ringBox(region.outer), p, tolerance)) rings.push(region.outer);
  for (let i = 0; i < region.holes.length; i++) {
    const h = region.holes[i];
    if (!outsideBy(ringBox(h), p, tolerance)) rings.push(h);
  }
  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri];
    for (let gi = 0; gi < ring.length; gi++) {
      const g = ring[gi];
      if (g.kind === 'line') {
        const ax = g.a[0], bx = g.b[0];
        if ((ax > px + tolPad && bx > px + tolPad) || (ax < px - tolPad && bx < px - tolPad)) continue;
        const ay = g.a[1], by = g.b[1];
        if ((ay > py + tolPad && by > py + tolPad) || (ay < py - tolPad && by < py - tolPad)) continue;
      } else if (g.kind === 'arc') {
        const dx = px - g.c[0], dy = py - g.c[1], r = g.r;
        const pad = tolPad + 1e-12 * r, outer = r + pad;
        const d2 = dx * dx + dy * dy;
        if (d2 > outer * outer) continue;
        if (r > pad) { const inner = r - pad; if (d2 < inner * inner) continue; }
      } else if (surelyOff(g, p, tolerance)) {
        continue;
      }
      if (pointWithinSeg(g, p, tolerance)) return 'boundary';
    }
  }
  const xs = crossingsAt(rings, py);
  let right = 0;
  for (let i = 0; i < xs.length; i++) if (xs[i] > px) right++;
  return (right & 1) === 1 ? 'in' : 'out';
}
const INTERIOR_SCAN_FS: readonly number[] = [0.5, 0.3819660112501051, 0.6180339887498949, 0.2360679774997897, 0.7639320225002103, 0.1458980337503155, 0.8541019662496845, 0.0901699437494742, 0.9098300562505258];
const ringYRanges = new WeakMap<readonly CurveSegment2[], { len: number; first: CurveSegment2 | undefined; last: CurveSegment2 | undefined; y0: number; y1: number }>();
function ringYRange(ring: readonly CurveSegment2[]): { readonly y0: number; readonly y1: number } {
  const n = ring.length;
  if (n === 0) return { y0: Infinity, y1: -Infinity };
  const first = ring[0], last = ring[n - 1];
  const hit = ringYRanges.get(ring);
  if (hit && hit.len === n && hit.first === first && hit.last === last) return hit;
  let y0 = Infinity, y1 = -Infinity;
  for (let gi = 0; gi < n; gi++) {
    const g = ring[gi];
    if (g.kind === 'line') {
      const ay = g.a[1], by = g.b[1];
      if (ay < y0) y0 = ay; if (ay > y1) y1 = ay;
      if (by < y0) y0 = by; if (by > y1) y1 = by;
    } else if (g.kind === 'curve') {
      const ps = polyline(g, CURVE_SAMPLES);
      for (let k = 0; k < ps.length; k++) { const yk = ps[k][1]; if (yk < y0) y0 = yk; if (yk > y1) y1 = yk; }
    } else {
      const cy = g.c[1], r = g.r, t0 = g.t0, t1 = t0 + g.sweep;
      const sy0 = cy + r * Math.sin(t0), sy1 = cy + r * Math.sin(t1);
      if (sy0 < y0) y0 = sy0; if (sy0 > y1) y1 = sy0;
      if (sy1 < y0) y0 = sy1; if (sy1 > y1) y1 = sy1;
      const uBot = paramOf(g, [g.c[0], cy - r]);
      if (uBot >= 0 && uBot <= 1) { if (cy - r < y0) y0 = cy - r; if (cy - r > y1) y1 = cy - r; }
      const uTop = paramOf(g, [g.c[0], cy + r]);
      if (uTop >= 0 && uTop <= 1) { if (cy + r < y0) y0 = cy + r; if (cy + r > y1) y1 = cy + r; }
    }
  }
  const entry = { len: n, first, last, y0, y1 };
  ringYRanges.set(ring, entry);
  return entry;
}

/**
 * A point strictly inside a region: on a few horizontal lines through it, the exact crossings with
 * its lines and arcs (no sampling, so tangent cusps cannot fold the boundary), and the middle of the
 * widest inside interval.
 */
export function regionInteriorPoint(region: CurveRegion2): XY | null {
  const rings: readonly (readonly CurveSegment2[])[] = region.holes.length === 0 ? [region.outer] : [region.outer, ...region.holes];
  const ringCount = rings.length;
  let y0 = Infinity, y1 = -Infinity;
  for (let ri = 0; ri < ringCount; ri++) {
    const yr = ringYRange(rings[ri]);
    if (yr.y0 < y0) y0 = yr.y0;
    if (yr.y1 > y1) y1 = yr.y1;
  }
  // Candidates: the middles of the inside intervals on several lines; the one farthest from the boundary
  // wins (a line along an edge or through a vertex gives a candidate on the boundary, never chosen).
  const ringBoxesList = new Array<readonly [number, number, number, number]>(ringCount);
  for (let ri = 0; ri < ringCount; ri++) ringBoxesList[ri] = ringBox(rings[ri]);
  const activeRings: (readonly CurveSegment2[])[] = [];
  let best: XY | null = null, clearance = -1;
  for (let fi = 0; fi < INTERIOR_SCAN_FS.length; fi++) {
    const y = y0 + (y1 - y0) * INTERIOR_SCAN_FS[fi];
    const yAbove = y + 1e-12 * (1 + Math.abs(y));
    activeRings.length = 0;
    for (let ri = 0; ri < ringCount; ri++) {
      const rb = ringBoxesList[ri];
      if (yAbove >= rb[1] && yAbove < rb[3]) activeRings.push(rings[ri]);
    }
    const xs = crossingsAt(activeRings, y).sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const hw = (xs[k + 1] - xs[k]) * 0.5;
      // Only let a later scanline replace the current best if its clearance strictly exceeds
      // floating-point tie noise, so constant-width strips keep their canonical center scanline (0.5).
      const target = clearance < 0 ? clearance : clearance + 1e-9 * (1 + clearance);
      // The horizontal interval half-width bounds the true clearance from above (plus crossing tolerance slack).
      const bound = hw + (yAbove - y) + 1e-6 * (1 + Math.abs(y) + hw);
      if (bound <= target) continue;
      const px = (xs[k] + xs[k + 1]) * 0.5;
      let p: XY | null = null;
      // (A candidate no farther from the boundary than the best so far is dropped at once; a ring or segment
      // whose box/annulus is no nearer than the nearest bound so far is not measured.)
      let d = Infinity;
      let lim = bound;
      scan: for (let ri = 0; ri < ringCount; ri++) {
        const rb = ringBoxesList[ri];
        const rx = rb[0] > px ? rb[0] - px : px > rb[2] ? px - rb[2] : 0;
        const ry = rb[1] > y ? rb[1] - y : y > rb[3] ? y - rb[3] : 0;
        if (rx * rx + ry * ry >= lim * lim) continue;
        const ring = rings[ri];
        for (let gi = 0; gi < ring.length; gi++) {
          const g = ring[gi];
          let sd: number;
          if (g.kind === 'line') {
            const ax = g.a[0], bx = g.b[0];
            if ((ax > px + lim && bx > px + lim) || (ax < px - lim && bx < px - lim)) continue;
            const ay = g.a[1], by = g.b[1];
            if ((ay > y + lim && by > y + lim) || (ay < y - lim && by < y - lim)) continue;
            const dx = bx - ax, dy = by - ay;
            const u = clamp(((px - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy), 0, 1);
            const ex = ax + dx * u - px, ey = ay + dy * u - y;
            if (Math.abs(ex) >= lim || Math.abs(ey) >= lim) continue;
            if (lim < 1e100 && ex * ex + ey * ey > lim * lim * 1.0000000001) continue;
            sd = Math.hypot(ex, ey);
          } else if (g.kind === 'arc') {
            const dx = px - g.c[0], dy = y - g.c[1], r = g.r;
            const outer = r + lim, d2 = dx * dx + dy * dy;
            if (d2 > outer * outer) continue;
            if (r > lim) { const inner = r - lim; if (d2 < inner * inner) continue; }
            if (p === null) p = [px, y];
            sd = segDistance(g, p);
          } else {
            const { lo, hi } = samples(g);
            const gx = lo[0] > px ? lo[0] - px : px > hi[0] ? px - hi[0] : 0;
            const gy = lo[1] > y ? lo[1] - y : y > hi[1] ? y - hi[1] : 0;
            if (gx * gx + gy * gy >= lim * lim) continue;
            if (p === null) p = [px, y];
            sd = segDistance(g, p);
          }
          if (sd < d) {
            d = sd;
            if (d <= target) break scan;
            if (d < lim) lim = d;
          }
        }
      }
      if (d > target) { clearance = d; best = p ?? [px, y]; }
    }
  }
  return best;
}
